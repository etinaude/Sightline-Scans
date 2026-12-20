"""Publishing a saved scan: the two copies the online library keeps of it, made into one folder.

Run as `publish.py prepare CLOUD OUT [--walls WALLS.ply] [--label L]... [--spacing CM] [--name N]
[--raw-from RAW.laz]`. It writes into OUT (only there):
- raw.laz: every point. LAS 1.4, point format 6, 0.1 mm steps from an offset near the cloud's
  minimum. The intensity is rounded into the standard field, with an exact float copy in the
  extra-bytes field intensity_f; point_source_id is the scan each point came from (0 if the cloud
  doesn't say). A VLR (user_id cave-mapping, record 1) holds JSON {name, labels}. With --raw-from,
  that file (the same scan's raw.laz, made for another spacing) is linked or copied instead, as
  every point is the same whatever the spacing: trying spacings is then quick.
- small.laz: the small copy, to download. Thinned as the merge thins (its output point spacing):
  one real point kept per cube of side CM centimetres (5 by default; 0.5 to 100, to the
  millimetre), so every scan shows the same detail. If that would keep more than 2 000 000 points,
  the next coarser of SPACINGS that doesn't is used (past the last, the whole centimetre that
  fits). LAZ as raw.laz, but in 1 mm steps and with only the rounded intensity (no intensity_f):
  about 5 bytes a point.
- view.json and view.bin.gz: what the website's viewer shows: viewdata's format, made from the
  small copy (all of it, with the fit colours for a merge, and the scanner's path if the scan has
  one), gzipped. total is the raw count, shown the small one.
- mesh.json and mesh.bin.gz, with --walls: the walls, at most 400 000 triangles, viewdata's mesh
  format, gzipped.
- thumb.png: the picture from above.
- manifest.json: the format (FORMAT), the spacing used, counts, how many points each of SPACINGS
  and the spacing asked for would keep (options, for the page to estimate others from) and the
  most allowed (smallMax), view.json, mesh.json and each file's name, size and content type.

Run as `publish.py recording BAG OUT` for a raw recording (a ROS 2 bag folder, recordings.py), to
publish with the scan made from it: OUT gets its metadata.yaml as it is and each .mcap
zstd-compressed (`zstd -d` gives back the very bytes recorded; level 3 halves a Mid-360S bag at
hundreds of MB/s, and higher levels save only a few percent more for minutes of work), and a
manifest.json with the format and those files' name, size and content type.

Why these formats, in bytes per point on a real Mid-360S map and a synthetic 5-million-point
passage: raw.laz takes 8.4 and 7.6, against 16-17 for binary PCD or PLY, 15 for LZF PCD, 12 for
xz -9 of the PCD and 34 for plain LAS. It is effectively lossless (positions within 0.05 mm,
against ~2 cm of lidar noise) and opens in CloudCompare, PDAL, QGIS and LAStools. view.bin.gz
(12 a point) goes straight into the GPU's buffers; LAZ would be smaller (5.1) but needs a 250 kB
WebAssembly decoder and is several times slower to unpack. At 5 cm a passage's walls keep their
few-centimetre ridges, which 8 cm loses; 3 cm is sharper but 2.5 times the download (a 100 m
passage: 9.8 MB at 5 cm, 25 MB at 3 cm).
"""

import argparse
import base64
import contextlib
import gzip
import hashlib
import json
import math
import os
import re
import secrets
import shutil
import sys

import numpy as np

import cloudio
import progress
import track
import viewdata

SPACINGS = (2, 3, 5, 8, 10)  # the small copy's point spacings counted for the page (cm)
SPACING = 5             # the default (cm)
SPACING_RANGE = (0.5, 100)  # cm, to the millimetre
SMALL_MAX = 2_000_000   # points in the small copy at most: about 30 MB in the browser
MESH_MAX = 400_000      # triangles in the published walls
CHUNK = 2_000_000       # points written to a LAZ file at a time
SCALE = 0.0001          # metres per step in raw.laz
SMALL_SCALE = 0.001     # metres per step in small.laz
FORMAT = 3              # the manifest's format: bump when the files change (2: small.laz, was
                        # small.ply; 3: thinned by spacing, was by share), so the server makes
                        # cached copies again
VLR_USER = 'cave-mapping'
TYPES = {'.laz': 'application/vnd.laszip', '.gz': 'application/gzip', '.png': 'image/png',
         '.zst': 'application/zstd', '.yaml': 'application/yaml'}
ZSTD_LEVEL = 3
BLOCK = 16 << 20        # bytes of a recording compressed between progress reports


def md5_base64(path):
    """A file's MD5 digest in base64, as Firebase Storage gives it (md5Hash): the page compares
    it with the copy already online, to upload only the files that changed."""
    h = hashlib.md5()
    with open(path, 'rb') as f:
        for block in iter(lambda: f.read(1 << 20), b''):
            h.update(block)
    return base64.b64encode(h.digest()).decode()


def with_md5(folder, manifest):
    """The manifest with each file's md5, worked out and written back for copies made before
    it had them. Those are the copies already online, so they're told apart without remaking
    them (a remade LAZ or gzip isn't the same bytes)."""
    files = [f for f in manifest['files'].values() if f and 'md5' not in f]
    if not files:
        return manifest
    for f in files:
        f['md5'] = md5_base64(os.path.join(folder, f['name']))
    path = os.path.join(folder, 'manifest.json')
    # A name of its own: two requests can fill in the same manifest at once.
    tmp = f'{path}.{secrets.token_hex(4)}.part'
    with open(tmp, 'w') as out:
        json.dump(manifest, out)
    os.replace(tmp, path)
    return manifest


class PublishError(Exception):
    """Something that stops the copies being made, explained for the user."""


def parse_spacing(value):
    """A point spacing in centimetres, from the page (a number) or the command line (text): 0.5
    to 100, to the millimetre. A whole number comes back as an int (5, not 5.0), so it names the
    same copies however it was written. None if it isn't one."""
    if isinstance(value, str):
        if not re.fullmatch(r'[0-9]{1,3}(\.[0-9]{1,6})?', value):
            return None
        value = float(value)
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return None
    mm = round(value * 10)
    low, high = SPACING_RANGE
    if abs(value * 10 - mm) > 1e-6 or not low * 10 <= mm <= high * 10:
        return None
    return mm // 10 if mm % 10 == 0 else mm / 10


def small_copy(xyz, spacing, log=progress.quiet):
    """The small copy, thinned as the merge thins: (spacing used in cm, indices kept, options).
    One real point (the first) is kept per cube of side `spacing` cm, so it's the same for the
    same points every time. If that keeps more than SMALL_MAX points, the next coarser of
    SPACINGS that doesn't is used, and past the last, the whole centimetre that fits. options
    says how many points each of SPACINGS and the spacing asked for keep, so the page can tell
    which are too many and estimate the rest."""
    counts = {}
    asked = spacing

    def thin(cm, what='Thinning'):
        keep = cloudio.thin(xyz, cm / 100)
        counts[cm] = len(keep)
        log(f'{what}: {len(keep):,} points at {cm} cm')
        return keep

    keep = thin(spacing)
    while len(keep) > SMALL_MAX:
        coarser = [cm for cm in SPACINGS if cm > spacing]
        # On surfaces the count goes as 1 / spacing², so past the options go where that says.
        spacing = coarser[0] if coarser else max(
            spacing + 1, math.ceil(spacing * math.sqrt(len(keep) / SMALL_MAX)))
        keep = thin(spacing)
    options = [{'spacing': cm,
                'points': int(counts[cm] if cm in counts else len(thin(cm, 'Counting')))}
               for cm in sorted({*SPACINGS, asked})]
    return spacing, keep, options


def write_laz(path, xyz, intensity, source, name, labels, scale=SCALE, exact_intensity=True,
              log=progress.quiet):
    """The points as LAZ (LAS 1.4, point format 6) in steps of `scale` metres, written a chunk at
    a time so a big map needs little more memory. The intensity is rounded into the standard
    field, and with exact_intensity also kept as float32 in the extra-bytes field intensity_f;
    point_source_id is the source scan; a VLR holds {name, labels}."""
    try:
        import laspy
    except ImportError as e:
        raise PublishError("laspy isn't installed: edit/edit.sh installs it on its next "
                           "run") from e
    n = len(xyz)
    what = os.path.basename(path)
    header = laspy.LasHeader(point_format=6, version='1.4')
    header.scales = np.full(3, scale)
    header.offsets = np.floor(xyz.min(0))
    if exact_intensity:
        header.add_extra_dim(laspy.ExtraBytesParams(name='intensity_f', type=np.float32,
                                                    description='Exact intensity'))
    header.vlrs.append(laspy.VLR(user_id=VLR_USER, record_id=1, description='Name and labels',
                                 record_data=json.dumps({'name': name, 'labels': labels})
                                 .encode('utf-8')))
    if intensity is None:
        intensity = np.zeros(n, np.float32)
    try:
        with laspy.open(path, mode='w', header=header, do_compress=True) as out:
            for a in range(0, n, CHUNK):
                b = min(a + CHUNK, n)
                rec = laspy.ScaleAwarePointRecord.zeros(b - a, header=header)
                rec.x, rec.y, rec.z = xyz[a:b, 0], xyz[a:b, 1], xyz[a:b, 2]
                rec.intensity = np.clip(np.round(intensity[a:b]), 0, 65535).astype(np.uint16)
                if exact_intensity:
                    rec['intensity_f'] = intensity[a:b].astype(np.float32)
                if source is not None:
                    rec.point_source_id = source[a:b].astype(np.uint16)
                out.write_points(rec)
                log(f'Writing {what}: {b:,} of {n:,} points', b / n)
    except laspy.LaspyException as e:
        raise PublishError(f"Couldn't write {what}: {e}") from e


def reuse(src, dest):
    """src (a raw.laz made for another spacing) as dest: linked, or copied where it can't be.
    False if neither worked (it may have just been pruned): then it's written again."""
    try:
        try:
            os.link(src, dest)
        except OSError:
            shutil.copyfile(src, dest)
        return True
    except OSError:
        with contextlib.suppress(OSError):
            os.remove(dest)
        return False


def write_gz(path, data):
    with open(path, 'wb') as f:
        f.write(gzip.compress(data, compresslevel=6, mtime=0))


def walls_mesh(path, log=progress.quiet):
    """The walls' vertices and triangles, decimated to MESH_MAX triangles if there are more."""
    mesh = cloudio.o3d().io.read_triangle_mesh(path)
    if len(mesh.triangles) > MESH_MAX:
        log(f'Simplifying the walls: {len(mesh.triangles):,} triangles to {MESH_MAX:,}')
        mesh = mesh.simplify_quadric_decimation(MESH_MAX)
        mesh.remove_unreferenced_vertices()
    return np.asarray(mesh.vertices), np.asarray(mesh.triangles)


def run_prepare(args, log):
    """Both copies of one saved scan, into args.out."""
    out = args.out
    log(f'Reading {os.path.basename(args.cloud)}', 0.02)
    xyz, intensity, source, times = cloudio.read_cloud(args.cloud, with_source=True,
                                                       with_time=True)
    n = len(xyz)
    log(f'Read {n:,} points', 0.2)
    route = track.read(args.cloud, log) if times is not None else None
    labels = viewdata.scan_labels(args.cloud, args.label, source)
    name = args.name or os.path.splitext(os.path.basename(args.cloud))[0]
    os.makedirs(out, exist_ok=True)

    raw = os.path.join(out, 'raw.laz')
    if getattr(args, 'raw_from', None) and reuse(args.raw_from, raw):
        log('Every point: as made for another spacing', 0.55)
    else:
        write_laz(raw, xyz, intensity, source, name, labels,
                  log=lambda m, p=None: log(m, 0.2 + 0.35 * (p or 0)))

    log(f'Thinning to one point per {args.spacing} cm', 0.55)
    spacing, keep, options = small_copy(xyz, args.spacing, log=lambda m, p=None: log(m, 0.6))
    s_xyz = xyz[keep]
    s_inten = None if intensity is None else intensity[keep]
    s_source = None if source is None else source[keep]
    log(f'Kept {len(keep):,} points, one per {spacing} cm', 0.65)
    write_laz(os.path.join(out, 'small.laz'), s_xyz, s_inten, s_source, name, labels,
              scale=SMALL_SCALE, exact_intensity=False,
              log=lambda m, p=None: log(m, 0.65 + 0.05 * (p or 0)))

    view, data = viewdata.build(s_xyz, s_inten, s_source, labels, max_points=len(s_xyz),
                                log=lambda m, p=None: log(m, 0.7),
                                time=times[keep] if route else None, path=route)
    view['total'] = n
    with open(os.path.join(out, 'view.json'), 'w') as f:
        json.dump(view, f)
    write_gz(os.path.join(out, 'view.bin.gz'), data)

    mesh = None
    if args.walls:
        log('Reading the walls', 0.85)
        vertices, triangles = walls_mesh(args.walls, lambda m, p=None: log(m, 0.87))
        if len(triangles):
            import finish  # it imports viewdata; only needed for walls
            # The vertices take their colours from the small copy, so they match the points.
            finish.mesh_view(out, vertices, triangles, s_xyz, s_inten, s_source, view['centre'])
            bin_path = os.path.join(out, 'mesh.bin')
            with open(bin_path, 'rb') as f:
                write_gz(os.path.join(out, 'mesh.bin.gz'), f.read())
            os.remove(bin_path)
            with open(os.path.join(out, 'mesh.json')) as f:
                mesh = json.load(f)

    log('Drawing the picture from above', 0.95)
    viewdata.write_png(os.path.join(out, 'thumb.png'), viewdata.thumbnail(xyz))

    def entry(name, **extra):
        path = os.path.join(out, name)
        return {'name': name, 'size': os.path.getsize(path),
                'contentType': TYPES[os.path.splitext(name)[1]], 'md5': md5_base64(path), **extra}
    manifest = {
        'format': FORMAT, 'spacing': spacing, 'points': n, 'smallPoints': int(len(keep)),
        'smallMax': SMALL_MAX, 'options': options, 'view': view, 'mesh': mesh,
        'files': {'raw': entry('raw.laz', points=n), 'small': entry('small.laz',
                                                                    points=int(len(keep))),
                  'view': entry('view.bin.gz'), 'mesh': entry('mesh.bin.gz') if mesh else None,
                  'thumb': entry('thumb.png')},
    }
    with open(os.path.join(out, 'manifest.json'), 'w') as f:
        json.dump(manifest, f)
    log('Ready', 0.99)
    return {'points': n, 'smallPoints': int(len(keep)), 'spacing': spacing}


def run_recording(args, log):
    """A raw recording, its .mcap files compressed, into args.out."""
    import zstandard  # only needed here
    bag, out = args.bag, args.out
    try:
        names = sorted(n for n in os.listdir(bag) if n.endswith('.mcap'))
    except OSError as e:
        raise PublishError(f"Can't read the recording {bag}: {e.strerror}") from e
    if not names or not os.path.isfile(os.path.join(bag, 'metadata.yaml')):
        raise PublishError(f'{bag} is not a finished ROS 2 bag (metadata.yaml and .mcap files): '
                           'process it once, which repairs one cut off by a power cut')
    os.makedirs(out, exist_ok=True)
    shutil.copyfile(os.path.join(bag, 'metadata.yaml'), os.path.join(out, 'metadata.yaml'))
    total = sum(os.path.getsize(os.path.join(bag, n)) for n in names) or 1
    done = 0
    zstd = zstandard.ZstdCompressor(level=ZSTD_LEVEL, threads=-1, write_checksum=True)
    for n in names:
        src = os.path.join(bag, n)
        with open(src, 'rb') as fin, open(os.path.join(out, n + '.zst'), 'wb') as fout, \
                zstd.stream_writer(fout, size=os.path.getsize(src), closefd=False) as z:
            for block in iter(lambda: fin.read(BLOCK), b''):
                z.write(block)
                done += len(block)
                log(f'Compressing {n}: {done / total:.0%}', done / total * 0.99)
    files = [{'name': name, 'size': os.path.getsize(os.path.join(out, name)),
              'contentType': TYPES[os.path.splitext(name)[1]]}
             for name in ['metadata.yaml', *(n + '.zst' for n in names)]]
    with open(os.path.join(out, 'manifest.json'), 'w') as f:
        json.dump({'format': FORMAT, 'files': files}, f)
    return {'bytes': sum(f['size'] for f in files)}


def spacing_cm(text):
    """--spacing: centimetres from 0.5 to 100, to the millimetre."""
    value = parse_spacing(text)
    if value is None:
        raise argparse.ArgumentTypeError('centimetres from 0.5 to 100, to the millimetre')
    return value


def main(argv=None):
    p = argparse.ArgumentParser(prog='publish.py', description=__doc__.split('\n\n')[0])
    sub = p.add_subparsers(dest='step', required=True)
    b = sub.add_parser('prepare', help="make a saved scan's copies for the online library")
    viewdata.scan_arguments(b)
    b.add_argument('--spacing', type=spacing_cm, default=SPACING, metavar='CM',
                   help=f"the small copy's point spacing, cm 0.5-100 to the mm (default {SPACING})")
    b.add_argument('--raw-from', metavar='RAW.laz',
                   help='raw.laz made for another spacing of the same cloud, to reuse')
    b.add_argument('--name', help="the scan's name, kept in raw.laz and small.laz")
    b.add_argument('--json', action='store_true', help='progress as JSON lines')
    r = sub.add_parser('recording', help='compress a raw recording (a ROS 2 bag) to publish')
    r.add_argument('bag', help='the bag folder (metadata.yaml and .mcap files)')
    r.add_argument('out')
    r.add_argument('--json', action='store_true', help='progress as JSON lines')
    args = p.parse_args(argv)
    step = run_recording if args.step == 'recording' else run_prepare
    return progress.run(step, args, (cloudio.CloudError, OSError, PublishError))


if __name__ == '__main__':
    sys.exit(main())
