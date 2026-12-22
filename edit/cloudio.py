"""Point-cloud files: reading through Open3D, writing PCD and PLY with the merge's extra fields."""

import contextlib
import errno
import os
import shutil
from typing import NamedTuple

import numpy as np

import track

EXTENSIONS = ('.pcd', '.ply', '.xyz', '.xyzn', '.xyzrgb', '.pts')


class CloudError(Exception):
    """A file that can't be used, explained for the user."""


PART = '.part-'  # in a hidden folder's name: a scan being written (staged)


@contextlib.contextmanager
def staged(dest, into_existing=False, last='report.json'):
    """A folder to write dest's files in, moved into place once they're all written, so a crash,
    a kill or a power cut midway leaves no half-written scan where the library lists one: only a
    hidden folder beside it, which remove_parts clears. A dest that's there already is an error
    (another save got there first), unless into_existing: then the files go into it, `last` (what
    says the scan is whole) after the others."""
    dest = os.path.realpath(dest)  # beside a link's folder, not the link: renames stay on one disk
    part = os.path.join(os.path.dirname(dest), f'.{os.path.basename(dest)}{PART}{os.getpid()}')
    shutil.rmtree(part, ignore_errors=True)
    os.makedirs(part)
    try:
        yield part
        for here, _, files in os.walk(part):  # on the disk before it has its name
            for name in files:
                _fsync(os.path.join(here, name))
            _fsync_folder(here)
        with contextlib.suppress(FileNotFoundError):
            if into_existing and os.listdir(dest):
                for name in sorted(os.listdir(part), key=lambda n: n == last):
                    os.replace(os.path.join(part, name), os.path.join(dest, name))
                _fsync_folder(dest)
                os.rmdir(part)
                return
            try:
                os.rmdir(dest)  # an empty folder made for it; a full one refuses
            except OSError as e:
                if e.errno in (errno.ENOTEMPTY, errno.EEXIST):
                    raise FileExistsError(f'{dest} already exists; choose another name.') from e
                raise
        os.rename(part, dest)
        # Else a power cut could undo the rename, and remove_parts would then clear the save away.
        _fsync_folder(os.path.dirname(dest))
    except BaseException:
        shutil.rmtree(part, ignore_errors=True)
        raise


def _fsync(path):
    """Wait until a file's content is on the disk."""
    fd = os.open(path, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def _fsync_folder(path):
    """Wait until the names in a folder (new files, renames) are on the disk."""
    try:
        _fsync(path)
    except OSError as e:
        if e.errno != errno.EINVAL:  # a network share (CIFS) can't
            raise


def remove_parts(root):
    """Remove the hidden folders in root that staged() left when its process died."""
    with contextlib.suppress(OSError):
        for entry in os.scandir(root):
            pid = entry.name.rpartition(PART)[2]
            if entry.name.startswith('.') and PART in entry.name and pid.isdigit() \
                    and not running(int(pid)):
                shutil.rmtree(entry.path, ignore_errors=True)


def running(pid):
    """Whether process pid is still running."""
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        pass  # someone else's
    return True


class Points(NamedTuple):
    """A cloud's points, with None for what its file doesn't have."""
    xyz: np.ndarray                 # float64 (N, 3), metres
    intensity: np.ndarray | None    # float32 (N,)
    source: np.ndarray | None       # uint8 (N,): which file of a merge each point came from
    times: np.ndarray | None        # float32 (N,): when it was scanned (s), NaN if unknown
    route: track.Path | None        # where the scanner went

    def at(self, which):
        """The points at `which` (a mask or indices), with the whole route."""
        def pick(values):
            return None if values is None else values[which]
        return Points(self.xyz[which], pick(self.intensity), pick(self.source), pick(self.times),
                      self.route)


def read_cloud(path, label=None, warn=None):
    """A file's Points, without the invalid ones. times (from the `time` field, or FAST-LIO's
    curvature) and route (from the path file, track.py) are only given together: neither is of
    use alone. warn(message): why the path file there is can't be read."""
    label = label or os.path.basename(path)
    ext = os.path.splitext(path)[1].lower()
    if ext not in EXTENSIONS:
        raise CloudError(f"{label}: can't read {ext or 'files without an extension'}; "
                         f"use {', '.join(e[1:].upper() for e in EXTENSIONS)}")
    if not os.path.isfile(path):
        raise CloudError(f'{label}: file not found')
    if os.path.getsize(path) == 0:
        raise CloudError(f'{label} is empty')
    try:
        pc = o3d().t.io.read_point_cloud(path)
    except RuntimeError as e:
        raise CloudError(f"{label}: couldn't read it ({e})") from e
    if 'positions' not in pc.point or pc.point.positions.shape[0] == 0:
        raise CloudError(f'{label}: no points in it. It may be damaged, or not a point cloud.')
    xyz = pc.point.positions.numpy().astype(np.float64)
    # Drivers write points with no return as (0, 0, 0).
    valid = np.isfinite(xyz).all(1) & np.any(xyz != 0, axis=1)
    intensity = source = times = None
    if 'intensity' in pc.point:
        intensity = pc.point['intensity'].numpy().reshape(-1).astype(np.float32)
        valid &= np.isfinite(intensity)
    if 'source' in pc.point:
        source = pc.point['source'].numpy().reshape(-1)
        source = np.clip(np.nan_to_num(source), 0, 255).astype(np.uint8)
    if track.has_path(path):
        field = 'time' if 'time' in pc.point else 'curvature' if 'curvature' in pc.point else None
        if field:
            times = pc.point[field].numpy().reshape(-1).astype(np.float32)
    if not valid.any():
        raise CloudError(f'{label}: none of its points are valid')
    route = None if times is None else track.read(path, warn)
    return Points(xyz, intensity, source, None if route is None else times, route).at(valid)


def o3d():
    """Open3D, quiet but for errors. Imported only when needed: the server imports this module,
    and Open3D takes about a second to load."""
    import open3d
    open3d.utility.set_verbosity_level(open3d.utility.VerbosityLevel.Error)
    return open3d


def cloud(points):
    o = o3d()
    return o.geometry.PointCloud(o.utility.Vector3dVector(np.asarray(points, np.float64)))


def transformed(xyz, T):
    """Points moved by a 4x4 rigid transform."""
    return xyz @ T[:3, :3].T + T[:3, 3]


def knn(points, queries, k, chunk=500_000):
    """Indices (int32, (len(queries), k)) and squared distances (float32) of the k nearest of
    `points` to each query, searched in chunks to bound memory. float32 inside: pass coordinates
    near the origin (relative to the map's centre) for millimetre precision."""
    o = o3d()
    nns = o.core.nns.NearestNeighborSearch(o.core.Tensor(np.asarray(points, np.float32)))
    nns.knn_index()
    queries = np.asarray(queries, np.float32)
    idx = np.empty((len(queries), k), np.int32)
    d2 = np.empty((len(queries), k), np.float32)
    for i in range(0, len(queries), chunk):
        a, b = nns.knn_search(o.core.Tensor(queries[i:i + chunk]), k)
        idx[i:i + chunk] = a.numpy()
        d2[i:i + chunk] = b.numpy()
    return idx, d2


def cells(xyz, size):
    """Each point's cube of side `size`, as int64 (N, 3) counted from 0, and how many cubes span
    each axis."""
    c = np.floor(xyz / size).astype(np.int64)
    c -= c.min(0)
    return c, c.max(0) + 1


def cell_keys(c, span):
    """One int64 per cube of cells(): unique while the product of span stays below 2**63."""
    return (c[:, 0] * span[1] + c[:, 1]) * span[2] + c[:, 2]


def thin(xyz, resolution):
    """Indices that keep one point (the first) per cube of side `resolution`, in input order."""
    if resolution <= 0 or len(xyz) == 0:
        return np.arange(len(xyz))
    c, span = cells(xyz, resolution)
    if np.prod(span.astype(np.float64)) < 2.0 ** 62:
        _, first = np.unique(cell_keys(c, span), return_index=True)
    else:
        _, first = np.unique(c, axis=0, return_index=True)
    return np.sort(first)


def _records(xyz, intensity, source, time, extra=()):
    """The points as records of x y z intensity source (0 for None), the `extra` fields (left for
    the caller to fill), then time if given."""
    fields = [('x', '<f4'), ('y', '<f4'), ('z', '<f4'), ('intensity', '<f4'), ('source', 'u1'),
              *extra] + ([('time', '<f4')] if time is not None else [])
    rec = np.empty(len(xyz), fields)
    rec['x'], rec['y'], rec['z'] = xyz[:, 0], xyz[:, 1], xyz[:, 2]
    rec['intensity'] = 0 if intensity is None else intensity
    rec['source'] = 0 if source is None else source
    if time is not None:
        rec['time'] = time
    return rec


def write_pcd(path, xyz, intensity, source, time=None):
    """Binary PCD with fields x y z intensity source (the input file each point came from), and
    time (when it was scanned, s; track.py) if given."""
    rec = _records(xyz, intensity, source, time)
    types = [rec.dtype[name] for name in rec.dtype.names]
    header = ('# .PCD v0.7 - Point Cloud Data file format\nVERSION 0.7\n'
              f'FIELDS {" ".join(rec.dtype.names)}\n'
              f'SIZE {" ".join(str(t.itemsize) for t in types)}\n'
              f'TYPE {" ".join(t.kind.upper() for t in types)}\n'
              f'COUNT {" ".join("1" for _ in types)}\n'
              f'WIDTH {len(xyz)}\nHEIGHT 1\nVIEWPOINT 0 0 0 1 0 0 0\nPOINTS {len(xyz)}\n'
              'DATA binary\n')
    with open(path, 'wb') as f:
        f.write(header.encode('ascii'))
        f.write(rec.tobytes())


def write_ply(path, xyz, intensity, source, time=None):
    """Binary PLY with x y z intensity source (and time, if given), coloured by height for viewers
    that want colour."""
    rec = _records(xyz, intensity, source, time, [('red', 'u1'), ('green', 'u1'), ('blue', 'u1')])
    rgb = height_colours(xyz[:, 2])
    rec['red'], rec['green'], rec['blue'] = rgb[:, 0], rgb[:, 1], rgb[:, 2]
    kinds = {'f': 'float', 'u': 'uchar'}
    properties = ''.join(f'property {kinds[rec.dtype[name].kind]} {name}\n'
                         for name in rec.dtype.names)
    header = ('ply\nformat binary_little_endian 1.0\ncomment merged by cave-mapping map_merge\n'
              f'element vertex {len(xyz)}\n{properties}end_header\n')
    with open(path, 'wb') as f:
        f.write(header.encode('ascii'))
        f.write(rec.tobytes())


def height_colours(z):
    """uint8 RGB from blue (low) through green to red (high), over the 2nd-98th percentile."""
    if len(z) == 0:
        return np.zeros((0, 3), np.uint8)
    lo, hi = np.percentile(z, [2, 98])
    t = np.clip((z - lo) / max(hi - lo, 1e-9), 0, 1)
    # Piecewise-linear blue -> cyan -> green -> yellow -> red: the viewer's too (colours.ts RAMP).
    stops = np.array([[0.19, 0.07, 0.99], [0.07, 0.75, 0.93], [0.25, 0.85, 0.35],
                      [0.98, 0.83, 0.12], [0.85, 0.15, 0.10]])
    x = t * (len(stops) - 1)
    i = np.minimum(x.astype(int), len(stops) - 2)
    f = (x - i)[:, None]
    return np.round(255 * (stops[i] * (1 - f) + stops[i + 1] * f)).astype(np.uint8)
