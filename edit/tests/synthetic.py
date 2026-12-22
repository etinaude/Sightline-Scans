"""A made-up cave for testing the merge: a winding tunnel with an uneven cross-section, a floor,
boulders and rough walls. Pieces of it, each sampled with its own noise and moved by a random rigid
transform, stand in for maps from separate SLAM sessions."""

import numpy as np

import track


class Cave:
    def __init__(self, seed, length=80.0):
        rng = np.random.default_rng(seed)
        self.length = length
        self.ds = 0.01
        s = np.arange(0.0, length + self.ds, self.ds)

        def wiggle(amplitude, wavelengths):
            return sum(amplitude * np.sin(2 * np.pi * s / w + rng.uniform(0, 2 * np.pi))
                       for w in wavelengths)

        yaw = wiggle(0.5, rng.uniform(8, 30, 3))
        pitch = wiggle(0.08, rng.uniform(10, 40, 2))
        d = np.stack([np.cos(pitch) * np.cos(yaw), np.cos(pitch) * np.sin(yaw), np.sin(pitch)], 1)
        self.centre = np.cumsum(d * self.ds, 0)
        side = np.cross([0.0, 0.0, 1.0], d)
        self.side = side / np.linalg.norm(side, axis=1, keepdims=True)
        self.up = np.cross(d, self.side)

        self.radius = 1.6 + wiggle(0.35, rng.uniform(5, 20, 3))
        self.floor = 0.7 * self.radius + wiggle(0.15, rng.uniform(4, 12, 2))
        # Lumps on the cross-section: (harmonic, amplitude, phase that drifts along the passage).
        self.lobes = [(k, rng.uniform(0.05, 0.25) / k, wiggle(1.0, rng.uniform(6, 25, 2)))
                      for k in (2, 3, 4, 5)]
        self.rough = [(rng.uniform(2.0, 6.0), rng.integers(5, 15), rng.uniform(0, 2 * np.pi),
                       rng.uniform(0.01, 0.04)) for _ in range(6)]
        n_boulders = int(length / 3)
        self.boulders = np.stack([rng.uniform(0, length, n_boulders),
                                  rng.uniform(0, 2 * np.pi, n_boulders),
                                  rng.uniform(0.15, 0.45, n_boulders),
                                  rng.uniform(0.3, 0.9, n_boulders)], 1)

    def index(self, s):
        """The row of centre, side, up, radius and floor nearest arc length s."""
        return np.clip(np.round(s / self.ds).astype(int), 0, len(self.centre) - 1)

    def wall(self, s, theta):
        """Points on the wall at arc length s and angle theta (0 = left, pi/2 = up)."""
        i = self.index(s)
        r = self.radius[i].copy()
        for k, amp, phase in self.lobes:
            r += amp * self.radius[i] * np.cos(k * theta + phase[i])
        for freq, k, phase, amp in self.rough:
            r += amp * np.sin(2 * np.pi * freq * s / 3 + k * theta + phase)
        for bs, bt, height, size in self.boulders:
            dist2 = (s - bs) ** 2 + (self.radius[i] * np.angle(np.exp(1j * (theta - bt)))) ** 2
            r -= height * np.exp(-dist2 / size ** 2)
        down = -np.sin(theta)
        flat = down > 0.2
        r[flat] = np.minimum(r[flat], self.floor[i][flat] / down[flat])
        return (self.centre[i] + r[:, None] * (np.cos(theta)[:, None] * self.side[i]
                                               + np.sin(theta)[:, None] * self.up[i]))

    def sample(self, start, end, points_per_m=1500, noise=0.01, seed=0):
        """Wall points between arc lengths start and end, in the cave's own frame."""
        rng = np.random.default_rng(seed)
        n = int(points_per_m * (end - start))
        p = self.wall(rng.uniform(start, end, n), rng.uniform(0, 2 * np.pi, n))
        return p + rng.normal(0, noise, p.shape)


def strays(cave, wall, length, seed, dust_per_point=1 / 3000):
    """Lidar junk for a passage sampled between arc lengths 1 and 1 + length: dust in the air
    near the middle, six floating blobs (a person, a bat colony), and streaks of ghost points
    trailing off the wall. Returns (dust, blobs, streaks)."""
    rng = np.random.default_rng(seed)
    n_dust = max(1, int(len(wall) * dust_per_point))
    dust = (cave.centre[(rng.uniform(1, length + 1, n_dust) / cave.ds).astype(int)]
            + rng.normal(0, 0.5, (n_dust, 3)))
    blobs = np.vstack([cave.centre[int(rng.uniform(2, length) / cave.ds)] + rng.normal(0, 0.3, 3)
                       + rng.normal(0, 0.12, (300, 3)) for _ in range(6)])
    start = wall[rng.choice(len(wall), 150)]
    near = np.argmin(((cave.centre[None, ::10] - start[:, None]) ** 2).sum(2), axis=1) * 10
    toward = cave.centre[near] - start
    streaks = (start[:, None, :] + rng.uniform(0.1, 1.0, (150, 8, 1)) * toward[:, None, :])
    return dust, blobs, streaks.reshape(-1, 3)


def room(size, furniture, seed, n=40000, noise=0.01):
    """Walls, floor and ceiling of a box room of `size`, plus box furniture [(lo, hi), ...]."""
    rng = np.random.default_rng(seed)

    def box(lo, hi, m):
        lo, hi = np.asarray(lo, float), np.asarray(hi, float)
        d = hi - lo
        areas = np.tile([d[1] * d[2], d[0] * d[2], d[0] * d[1]], 2)
        face = rng.choice(6, m, p=areas / areas.sum())
        p = rng.uniform(lo, hi, (m, 3))
        axis = face % 3
        p[np.arange(m), axis] = np.where(face < 3, lo[axis], hi[axis])
        return p

    p = np.vstack([box([0, 0, 0], size, n)] + [box(lo, hi, n // 8) for lo, hi in furniture])
    return p + rng.normal(0, noise, p.shape)


def random_transform(rng, max_shift=30.0):
    """A random rotation (any axis) and shift, as a 4x4 matrix."""
    q = rng.normal(size=4)
    w, x, y, z = q / np.linalg.norm(q)
    T = np.eye(4)
    T[:3, :3] = track.rotation(x, y, z, w)
    T[:3, 3] = rng.uniform(-max_shift, max_shift, 3)
    return T


def turn(degrees, shift=(0.0, 0.0, 0.0)):
    """A turn about the vertical, then a shift, as a 4x4 matrix."""
    T = np.eye(4)
    c, s = np.cos(np.radians(degrees)), np.sin(np.radians(degrees))
    T[:2, :2] = [[c, -s], [s, c]]
    T[:3, 3] = shift
    return T


def apply(T, p):
    return p @ T[:3, :3].T + T[:3, 3]


def pose_error(T_est, T_true):
    """Rotation error (degrees) and translation error (m) between two 4x4 transforms."""
    D = np.linalg.inv(T_true) @ T_est
    angle = np.degrees(np.arccos(np.clip((np.trace(D[:3, :3]) - 1) / 2, -1, 1)))
    return angle, float(np.linalg.norm(D[:3, 3]))


def _write_float_pcd(path, rec):
    """A binary PCD of rec, whose fields are all float32."""
    n, fields = len(rec), rec.dtype.names
    each = len(fields)
    with open(path, 'wb') as f:
        f.write((f'# .PCD v0.7 - Point Cloud Data file format\nVERSION 0.7\n'
                 f'FIELDS {" ".join(fields)}\nSIZE {" ".join("4" * each)}\n'
                 f'TYPE {" ".join("F" * each)}\nCOUNT {" ".join("1" * each)}\n'
                 f'WIDTH {n}\nHEIGHT 1\nVIEWPOINT 0 0 0 1 0 0 0\nPOINTS {n}\nDATA binary\n')
                .encode())
        f.write(rec.tobytes())


def write_pcd(path, p, intensity=None):
    """A minimal binary PCD, as FAST-LIO writes them (x y z intensity)."""
    if intensity is None:
        intensity = np.zeros(len(p), np.float32)
    rec = np.empty(len(p), [('x', '<f4'), ('y', '<f4'), ('z', '<f4'), ('intensity', '<f4')])
    rec['x'], rec['y'], rec['z'] = p[:, 0], p[:, 1], p[:, 2]
    rec['intensity'] = intensity
    _write_float_pcd(path, rec)


def walk(cave, start, end, speed=0.5, ahead=6.0, behind=1.5, per_scan=1500, noise=0.01, seed=0):
    """Walking the passage from arc length start to end as a session's map would have it, in the
    cave's frame: (points, times, path times, path positions). Every second the map gains the
    walls near the rig, stamped with that time (s since the first scan); the path has the rig's
    position ten times a second."""
    rng = np.random.default_rng(seed)
    duration = (end - start) / speed
    pts, times = [], []
    for t in np.arange(0.3, duration, 1.0):
        s = start + speed * t
        lo, hi = max(start, s - behind), min(end, s + ahead)
        p = cave.wall(rng.uniform(lo, hi, per_scan), rng.uniform(0, 2 * np.pi, per_scan))
        pts.append(p + rng.normal(0, noise, p.shape))
        times.append(np.full(per_scan, t))
    path_t = np.arange(0.3, duration, 0.1)
    return (np.vstack(pts), np.concatenate(times), path_t,
            cave.centre[cave.index(start + speed * path_t)])


def write_session(folder, points, times, path_t, path_xyz):
    """map.pcd and map.path.csv as the FAST-LIO mapping that came before GLIM saved them, as older
    sessions still are: its point type, the time in curvature."""
    n = len(points)
    rec = np.zeros(n, [(f, '<f4') for f in ('x', 'y', 'z', 'normal_x', 'normal_y', 'normal_z',
                                            'intensity', 'curvature')])
    rec['x'], rec['y'], rec['z'] = points[:, 0], points[:, 1], points[:, 2]
    rec['intensity'] = 50
    rec['curvature'] = times
    _write_float_pcd(f'{folder}/map.pcd', rec)
    with open(f'{folder}/map.path.csv', 'w') as f:
        f.write('time,x,y,z,qx,qy,qz,qw\n')
        for t, (x, y, z) in zip(path_t, path_xyz):
            f.write(f'{t:.4f},{x:.4f},{y:.4f},{z:.4f},0.000000,0.000000,0.000000,1.000000\n')
