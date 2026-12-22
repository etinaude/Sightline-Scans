"""The data the browser explorer loads: a map's points as view.json (a description) and view.bin,
and its walls as mesh.json and mesh.bin (build_mesh).

view.bin holds, for `shown` points: float32 x y z (relative to `centre`), then uint8 intensity
(scaled over the 1st-99th percentile), then uint8 source (index into `labels`), then, for a
merge of two or more scans, uint8 fit: how far the point lies from the other scans' surfaces,
0-254 for 0-10 cm on a square-root scale, 255 where no other scan is near enough to compare.
view.json's `fit` sums it up per scan, with the worst spot.

For a cloud with a path (track.py), view.json's `path` is {count, breaks, start, end, offset}
and view.bin holds from `offset` (a multiple of 4) the path as track.for_view makes it: where the
scanner went, with how many of the shown points (in order) it had scanned at each row.

Run as `viewdata.py build CLOUD OUT [--walls WALLS.ply] [--label L]...`, it makes everything the
Scans page shows of a saved scan into OUT: view.json and view.bin, mesh.json and mesh.bin for
its walls, and thumb.png, a picture from above.
"""

import argparse
import json
import os
import struct
import sys
import zlib

import numpy as np

import cloudio
import progress
import track

FORMAT = 2          # the view files': bump when they change, so library.py makes cached ones again
THUMB = 256         # pixels across
FIT_MAX = 0.10      # metres at the top of the fit byte's scale
FIT_REACH = 0.25    # metres: points with no other scan's point this close aren't checked
FIT_FACING = 0.5    # |cos| between surfaces that may be compared (60 degrees): not opposite
                    # sides of a thin flake
WORST_CELL = 1.0    # metres: the worst spot is the cell (with enough points) of highest median
WORST_MIN = 20      # points checked in a cell for it to count

MAX_POINTS = 4_000_000


def spacing(xyz, sample=1_000_000):
    """Typical distance between neighbouring points (m), from how many points share a cell."""
    n = len(xyz)
    if n < 10:
        return 0.05
    if n > sample:
        xyz = xyz[np.random.default_rng(1).choice(n, sample, replace=False)]
    cell = 0.1
    for _ in range(12):
        per_cell = len(xyz) / len(cloudio.thin(xyz, cell))
        if per_cell >= 4:
            # Points on surfaces: per_cell ~ (cell / s)^2. Undo the subsampling at the end.
            return float(cell / np.sqrt(per_cell) * np.sqrt(len(xyz) / n))
        cell *= 2
    return float(cell)


def scale_intensity(values, reference):
    """values as uint8, 0-255 over the 1st-99th percentile of reference (all zeros if none)."""
    if values is None or reference is None or not np.any(reference):
        return np.zeros(0 if values is None else len(values), np.uint8)
    a, b = np.percentile(reference, [1, 99])
    return np.clip((values - a) / max(b - a, 1e-9) * 255, 0, 255).astype(np.uint8)


def fit_distances(pos, source, n_scans, log=progress.quiet):
    """How far each point lies from the other scans' surfaces (metres, NaN where none is close
    enough to compare): along the nearest other point's normal, so a 2 cm grid doesn't add its own
    centimetre everywhere. Each scan's normals come from its own points."""
    o3d = cloudio.o3d()
    pos = np.asarray(pos, np.float64)
    present = [i for i in range(n_scans) if np.any(source == i)]
    normals = np.zeros_like(pos)
    for i in present:
        mine = source == i
        pc = o3d.geometry.PointCloud(o3d.utility.Vector3dVector(pos[mine]))
        pc.estimate_normals(o3d.geometry.KDTreeSearchParamKNN(16))
        normals[mine] = np.asarray(pc.normals)
    dist = np.full(len(pos), np.nan, np.float32)
    for k, i in enumerate(present):
        log(f'Checking where the scans disagree: {k + 1} of {len(present)}')
        mine, others = np.flatnonzero(source == i), np.flatnonzero(source != i)
        idx, d2 = cloudio.knn(pos[others], pos[mine], 1)
        near = others[idx[:, 0]]
        along = np.abs(np.einsum('ij,ij->i', pos[mine] - pos[near], normals[near]))
        facing = np.abs(np.einsum('ij,ij->i', normals[mine], normals[near])) >= FIT_FACING
        ok = (d2[:, 0] <= FIT_REACH ** 2) & facing
        dist[mine[ok]] = along[ok]
    return dist


def fit_bytes(dist):
    out = np.full(len(dist), 255, np.uint8)
    ok = ~np.isnan(dist)
    out[ok] = np.round(np.sqrt(np.minimum(dist[ok], FIT_MAX) / FIT_MAX) * 254)
    return out


def fit_summary(pos, source, dist, n_scans, centre):
    """Per scan, the median and 95th percentile (cm) of its checked points, and the worst spot:
    the middle of the 1 m cell with the highest median (map coordinates)."""
    ok = ~np.isnan(dist)
    scans = []
    for i in range(n_scans):
        v = dist[ok & (source == i)]
        scans.append({'median_cm': round(float(np.median(v)) * 100, 2) if len(v) else None,
                      'p95_cm': round(float(np.percentile(v, 95)) * 100, 2) if len(v) else None,
                      'checked': int(len(v))})
    worst = worst_cm = None
    if ok.sum() >= WORST_MIN:
        p, v = np.asarray(pos, np.float64)[ok], dist[ok]
        cell = np.floor(p / WORST_CELL).astype(np.int64)
        cell -= cell.min(0)
        span = cell.max(0) + 1
        keys = cell[:, 0] + span[0] * (cell[:, 1] + span[1] * cell[:, 2])
        _, inv, counts = np.unique(keys, return_inverse=True, return_counts=True)
        order = np.lexsort((v, inv))
        starts = np.concatenate([[0], np.cumsum(counts)[:-1]])
        median = np.where(counts >= WORST_MIN, v[order][starts + counts // 2], -1)
        c = int(np.argmax(median))
        if median[c] >= 0:
            worst = (p[inv == c].mean(0) + centre).round(3).tolist()
            worst_cm = round(float(median[c]) * 100, 1)
    return {'scans': scans, 'worst': worst, 'worst_cm': worst_cm}


def shown(n, max_points=MAX_POINTS):
    """Which of a map's n points its view shows, in order: an index into them."""
    if n <= max_points:
        return slice(None)
    return np.sort(np.random.default_rng(0).choice(n, max_points, replace=False))


def build(xyz, intensity, source, labels, max_points=MAX_POINTS, centre=None, log=progress.quiet,
          time=None, path=None):
    """centre: keep an earlier view's, so the camera stays put when the map is trimmed. time and
    path: when each point was scanned and where the scanner went (track.py), if known."""
    n = len(xyz)
    if intensity is None:
        intensity = np.zeros(n, np.float32)
    if source is None:
        source = np.zeros(n, np.uint8)
    if n > max_points:
        idx = shown(n, max_points)
        xyz, intensity, source = xyz[idx], intensity[idx], source[idx]
        time = None if time is None else time[idx]
    lo, hi = xyz.min(0), xyz.max(0)
    centre = np.round((lo + hi) / 2, 1) if centre is None else np.asarray(centre, np.float64)
    pos = (xyz - centre).astype('<f4')
    has_intensity = bool(np.any(intensity))
    inten = scale_intensity(intensity, intensity)
    source = source.astype(np.uint8)
    header = {
        'total': int(n), 'shown': int(len(xyz)), 'centre': centre.tolist(),
        'min': (lo - centre).tolist(), 'max': (hi - centre).tolist(),
        'labels': list(labels), 'intensity': has_intensity, 'spacing': spacing(xyz), 'fit': None,
        'path': None,
    }
    data = pos.tobytes() + inten.tobytes() + source.tobytes()
    # Computed on the points shown (all of them, up to MAX_POINTS), which is plenty to see where.
    if len(labels) > 1 and len(np.unique(source)) > 1:
        dist = fit_distances(pos, source, len(labels), log)
        header['fit'] = fit_summary(pos, source, dist, len(labels), centre)
        data += fit_bytes(dist).tobytes()
    route = track.for_view(path, time, centre)
    if route:
        data += b'\0' * (-len(data) % 4)
        header['path'] = {**route[0], 'offset': len(data)}
        data += route[1]
    return header, data


def write(directory, xyz, intensity, source, labels, centre=None, log=progress.quiet, time=None,
          path=None):
    header, data = build(xyz, intensity, source, labels, centre=centre, log=log, time=time,
                         path=path)
    os.makedirs(directory, exist_ok=True)
    with open(os.path.join(directory, 'view.bin'), 'wb') as f:
        f.write(data)
    with open(os.path.join(directory, 'view.json'), 'w') as f:
        json.dump(header, f)
    return header


def build_mesh(vertices, triangles, xyz, intensity, source, centre):
    """The walls as the explorer loads them, (header, bytes): float32 vertex positions (relative to
    centre), uint32 triangle corners, then uint8 intensity and source per vertex (its nearest
    point's of xyz)."""
    near = cloudio.knn(xyz, vertices, 1)[0][:, 0]
    none = np.zeros(len(vertices), np.uint8)
    inten = none if intensity is None else scale_intensity(intensity[near], intensity)
    src = none if source is None else source[near].astype(np.uint8)
    data = ((vertices - np.asarray(centre)).astype('<f4').tobytes()
            + triangles.astype('<u4').tobytes() + inten.tobytes() + src.tobytes())
    return {'vertices': int(len(vertices)), 'triangles': int(len(triangles)),
            'centre': list(map(float, centre))}, data


def write_mesh(directory, vertices, triangles, xyz, intensity, source, centre):
    header, data = build_mesh(vertices, triangles, xyz, intensity, source, centre)
    with open(os.path.join(directory, 'mesh.bin'), 'wb') as f:
        f.write(data)
    with open(os.path.join(directory, 'mesh.json'), 'w') as f:
        json.dump(header, f)


def thumbnail(xyz, size=THUMB, sample=2_000_000):
    """RGBA picture from above (looking down z): the highest point in each pixel, coloured by
    height like merged.ply, centred on a transparent square."""
    if len(xyz) > sample:
        xyz = xyz[np.random.default_rng(2).choice(len(xyz), sample, replace=False)]
    # Framed on all but the farthest stray points, which would shrink the scan to a speck.
    lo, hi = np.percentile(xyz[:, :2], [0.5, 99.5], axis=0)
    pad = (hi - lo) * 0.03
    lo, hi = lo - pad, hi + pad
    xyz = xyz[np.all((xyz[:, :2] >= lo) & (xyz[:, :2] <= hi), axis=1)]
    scale = (size - 3) / max(float((hi - lo).max()), 1e-6)
    offset = (size - (hi - lo) * scale) / 2
    col, row = np.floor((xyz[:, :2] - lo) * scale + offset).astype(int).T
    row = size - 1 - row
    order = np.argsort(xyz[:, 2], kind='stable')  # the highest is drawn last, so it shows
    img = np.zeros((size, size, 4), np.uint8)
    img[row[order], col[order], :3] = cloudio.height_colours(xyz[:, 2])[order]
    img[row[order], col[order], 3] = 255
    # Fill single-pixel gaps from a neighbour, so sparse scans read as surfaces.
    for dr, dc in ((0, 1), (1, 0), (0, -1), (-1, 0)):
        empty = img[..., 3] == 0
        shifted = np.roll(img, (dr, dc), axis=(0, 1))
        img[empty] = shifted[empty]
    return img


def write_png(path, rgba):
    """An 8-bit RGBA PNG, with only zlib (no image library needed)."""
    h, w = rgba.shape[:2]
    raw = np.hstack([np.zeros((h, 1), np.uint8), rgba.reshape(h, w * 4)]).tobytes()

    def chunk(kind, data):
        return (struct.pack('>I', len(data)) + kind + data
                + struct.pack('>I', zlib.crc32(kind + data) & 0xFFFFFFFF))
    with open(path, 'wb') as f:
        f.write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0))
                + chunk(b'IDAT', zlib.compress(raw, 6)) + chunk(b'IEND', b''))


def scan_labels(cloud, labels, source):
    """The source scans' names: those given (else the cloud's file name), then 'scan N' for any
    more that the cloud's source field numbers."""
    labels = list(labels or []) or [os.path.basename(cloud)]
    if source is not None and len(source) and int(source.max()) >= len(labels):
        labels += [f'scan {i + 1}' for i in range(len(labels), int(source.max()) + 1)]
    return labels


def scan_arguments(parser):
    """The arguments of `viewdata.py build` and `publish.py prepare`: a saved scan's files."""
    parser.add_argument('cloud')
    parser.add_argument('out')
    parser.add_argument('--walls', help='its walls mesh (PLY)')
    parser.add_argument('--label', action='append', help='source scan names, in order')


def run_build(args, log):
    """Everything the Scans page needs of one saved scan, into args.out."""
    log(f'Reading {os.path.basename(args.cloud)}', 0.02)
    xyz, intensity, source, times = cloudio.read_cloud(args.cloud, with_source=True,
                                                       with_time=True)
    log(f'Read {len(xyz):,} points', 0.4)
    path = track.read(args.cloud, log) if times is not None else None
    labels = scan_labels(args.cloud, args.label, source)
    header = write(args.out, xyz, intensity, source, labels, log=lambda m, p=None: log(m, 0.45),
                   time=times, path=path)
    log('Drawing the picture from above', 0.6)
    write_png(os.path.join(args.out, 'thumb.png'), thumbnail(xyz))
    if args.walls:
        log('Reading the walls', 0.7)
        mesh = cloudio.o3d().io.read_triangle_mesh(args.walls)
        vertices, triangles = np.asarray(mesh.vertices), np.asarray(mesh.triangles)
        if len(triangles):
            write_mesh(args.out, vertices, triangles, xyz, intensity, source, header['centre'])
    log('Ready', 0.99)
    return {'points': header['total'], 'shown': header['shown']}


def main(argv=None):
    p = argparse.ArgumentParser(prog='viewdata.py', description=__doc__.split('\n\n')[0])
    sub = p.add_subparsers(dest='step', required=True)
    b = sub.add_parser('build', help="make a saved scan's view files")
    scan_arguments(b)
    b.add_argument('--json', action='store_true', help='progress as JSON lines')
    return progress.run(run_build, p.parse_args(argv), (cloudio.CloudError, OSError))


if __name__ == '__main__':
    sys.exit(main())
