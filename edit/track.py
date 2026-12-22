"""Where the scanner went: a cloud's path file, and when its points were scanned.

process/glim.py export saves map.path.csv beside map.pcd: where the lidar was at each scan (10 a
second), with columns time,x,y,z,qx,qy,qz,qw,segment (seconds since the first scan, metres, the
lidar's orientation, and which session). map.pcd's `time` field holds when each point was scanned.
Maps from the older FAST-LIO pipeline have no segment column, and the time in the curvature field.

The merge, a trim and a save write the same beside their clouds (merged.path.csv,
points.path.csv, <name>.path.csv: the cloud's name with .path.csv for its extension), with columns
time,x,y,z,segment, and the points' times in a `time` field (NaN where a merged scan had none). A
merge lays its scans' times end to end, in its order; the line joins rows of one segment only, so
it breaks between scans.

A cloud's times are only read when it has a path file: they're only of use with one, and a time
field alone may be something else (raw sensor frames have one, from the start of the frame).
"""

import os
from dataclasses import dataclass

import numpy as np

SUFFIX = '.path.csv'
COLUMNS = ('time', 'x', 'y', 'z')
VIEW_STEP = 0.1     # metres: the view keeps a path row when the scanner has moved this far...
VIEW_EVERY = 2.0    # ...or this many seconds have gone by
TIME_SLACK = 0.005  # seconds
HANDOVER_HEADINGS = 24


@dataclass
class Path:
    time: np.ndarray        # float64 (K,): seconds
    xyz: np.ndarray         # float64 (K, 3): metres, in the cloud's frame
    segment: np.ndarray     # int32 (K,): rows of one segment are joined by the line

    def __len__(self):
        return len(self.time)

    @property
    def end(self):
        return float(self.time.max())

    def moved(self, rot=None, shift=None, delay=0.0, first_segment=0):
        """The path turned by rot (3x3), then shifted, its times delayed by `delay` and its
        segments renumbered from first_segment, in their order."""
        xyz = self.xyz if rot is None else self.xyz @ np.asarray(rot)[:3, :3].T
        if shift is not None:
            xyz = xyz + np.asarray(shift)
        _, seg = np.unique(self.segment, return_inverse=True)
        return Path(self.time + delay, xyz, (seg.reshape(-1) + first_segment).astype(np.int32))


def file_for(cloud):
    """The path file of a cloud file: its name with .path.csv for its extension."""
    return os.path.splitext(cloud)[0] + SUFFIX


def has_path(cloud):
    return os.path.isfile(file_for(cloud))


def read(cloud, warn=None):
    """cloud's path, or None if it has none, or an empty one (or, after warn(message), one that
    can't be read)."""
    name = file_for(cloud)
    if not os.path.isfile(name):
        return None
    try:
        with open(name, encoding='utf-8') as f:
            header = [h.strip().lower() for h in f.readline().split(',')]
            missing = [c for c in COLUMNS if c not in header]
            if missing:
                raise ValueError(f"it has no {', '.join(missing)} column")
            cols = [header.index(c) for c in COLUMNS]
            seg_col = header.index('segment') if 'segment' in header else None
            use = cols + ([seg_col] if seg_col is not None else [])
            # FAST-LIO writes it as it goes, so a power cut can leave its last line unfinished,
            # or zeros after it: read the whole lines.
            rows = f.read().split('\0', 1)[0]
            rows = rows[:rows.rfind('\n') + 1].splitlines()
            data = (np.loadtxt(rows, delimiter=',', usecols=use, ndmin=2, dtype=np.float64)
                    if rows else np.empty((0, len(use))))
    except (OSError, ValueError, UnicodeDecodeError) as e:
        if warn:
            warn(f"{os.path.basename(name)} can't be read ({e}), so the scan has no path")
        return None
    data = data[np.isfinite(data).all(1)]
    if len(data) == 0:
        return None
    seg = data[:, 4].astype(np.int32) if seg_col is not None else np.zeros(len(data), np.int32)
    return Path(data[:, 0].copy(), data[:, 1:4].copy(), seg)


def write(cloud, path):
    """Write path beside cloud (as file_for(cloud)); returns the file's name."""
    name = file_for(cloud)
    rows = np.column_stack([path.time, path.xyz, path.segment])
    np.savetxt(name, rows, fmt=['%.4f', '%.4f', '%.4f', '%.4f', '%d'], delimiter=',',
               header='time,x,y,z,segment', comments='')
    return os.path.basename(name)


def join(parts):
    """One path of several, already moved and renumbered."""
    return Path(np.concatenate([p.time for p in parts]), np.vstack([p.xyz for p in parts]),
                np.concatenate([p.segment for p in parts]).astype(np.int32))


def rotation(x, y, z, w):
    """The 3x3 rotation matrix of a unit quaternion."""
    return np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
                     [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
                     [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)]])


def handover_guesses(here, there):
    """Where to try a session that started about where another ended, or the other way about: 4x4
    transforms that put `here`, in its map, on `there`, in the other's. Sessions start facing any
    way, so HANDOVER_HEADINGS of them; maps from GLIM, or levelled at the start, share "up"."""
    for k in range(HANDOVER_HEADINGS):
        heading = 2 * np.pi * k / HANDOVER_HEADINGS
        c, s = np.cos(heading), np.sin(heading)
        T = np.eye(4)
        T[:2, :2] = [[c, -s], [s, c]]
        T[:3, 3] = there - T[:3, :3] @ here
        yield T


def filled(times):
    """Point times with the unknown (NaN) ones given the time of the point before them (-inf
    before the first known): points are in the order they were scanned."""
    t = np.asarray(times, np.float64)
    ok = np.isfinite(t)
    if ok.all():
        return t
    last = np.maximum.accumulate(np.where(ok, np.arange(len(t)), -1))
    out = np.full(len(t), -np.inf)
    out[last >= 0] = t[last[last >= 0]]
    return out


def for_view(path, times, centre):
    """The path as the viewer draws it: rows thinned to one per VIEW_STEP moved or VIEW_EVERY
    seconds (and each segment's first and last), relative to centre, and for each row how many
    of the points (in order, with these times) had been scanned by then. (header, bytes) or
    None: float32 x y z per row, float32 time, uint32 count; header {count, breaks: rows where a
    segment starts, start, end: seconds}."""
    if path is None or times is None:
        return None
    t = filled(times)
    if not np.isfinite(t).any():
        return None
    keep = _thin(path)
    p = Path(path.time[keep], path.xyz[keep], path.segment[keep])
    # Points keep their times as float32 and path files to 0.1 ms: a scan's points are counted at
    # its row with TIME_SLACK to spare (scans are 0.1 s apart).
    counts = np.searchsorted(np.sort(t), p.time + TIME_SLACK, side='right').astype('<u4')
    breaks = (np.flatnonzero(np.diff(p.segment) != 0) + 1).tolist()
    data = ((p.xyz - np.asarray(centre)).astype('<f4').tobytes()
            + p.time.astype('<f4').tobytes() + counts.tobytes())
    header = {'count': int(len(p)), 'breaks': breaks, 'start': float(p.time.min()),
              'end': float(p.time.max())}
    return header, data


def _thin(path):
    """Indices of the rows kept for the view, in order."""
    keep = []
    last_xyz, last_t, last_seg = None, None, None
    n = len(path)
    for i in range(n):
        seg = path.segment[i]
        new_seg = seg != last_seg
        ends_seg = i == n - 1 or path.segment[i + 1] != seg
        if (new_seg or ends_seg or path.time[i] - last_t >= VIEW_EVERY
                or np.sum((path.xyz[i] - last_xyz) ** 2) >= VIEW_STEP ** 2):
            keep.append(i)
            last_xyz, last_t, last_seg = path.xyz[i], path.time[i], seg
    return np.asarray(keep, np.int64)
