"""Merge point-cloud maps of the same place into one cloud.

Each map (say the map.pcd of a processed session) has its own origin: wherever that session
started, facing whichever way the rig faced. So the maps are lined up from their shapes alone:

1. Each map is thinned to `resolution`, and a coarser copy (one point per `voxel`) gets surface
   normals and FPFH shape descriptors.
2. Where both maps have paths, a session is first tried where the other ended (or began), at
   any heading: sessions are started where the last one ended. If that passes the checks below,
   nothing else is tried. Otherwise global registration: RANSAC over matching descriptors
   proposes where a map sits on the others, for the whole map and for local parts of it
   (sessions often share only a stretch of passage). Not moving it is tried too, for maps that
   already share a frame.
3. Robust point-to-plane ICP refines each proposal. The best is the one with the most points
   lying on the other maps' surfaces, less those near them but off them.
4. The fit is checked, and a map that fails is an error: the tool never writes a merge it can't
   vouch for. Enough of the map must lie on the others (overlap) and on their surfaces, not just
   near them (agreement). Those surfaces must pin the fit down (not a flat floor or a smooth pipe
   that could slide), and no other placement may fit about as well. Where the maps meet, the
   others' surfaces must be matched by this map too (coverage), and no part of either map may
   sit in space the other session saw as empty.
   If nothing fits at the first voxel size, the maps are tried again at half the size before
   giving up.

Maps are added best fit first, starting from the one with the most points, and each is fitted to
everything placed so far. The result is in the frame of the first file given.

Maps with a path file (track.py) bring their paths and their points' times along: moved with
their maps, and laid end to end in the order the files were given.
"""

import hashlib
import os
import time
from dataclasses import dataclass, field

import numpy as np

import cloudio
import progress
import track

# A point of a map "overlaps" the others if one of their points is within NEAR voxels of it, and
# "agrees" if it is within AGREE voxels of their surface (the local plane through that point)...
NEAR = 1.5
AGREE = 0.3
# ...but never tighter than this, the noise of a FAST-LIO map from a Mid-360S (m).
AGREE_MIN = 0.03
# The fit checks, calibrated on synthetic caves and real Mid-360S maps (see tests/):
MIN_AGREEMENT = 0.6         # true fits: 0.9-0.98; wrong ones: 0.3
MIN_AGREEING_POINTS = 150   # so a sliver of overlap can't pass
MIN_CONSTRAINT = 0.015      # true fits: 0.05-0.22; a smooth stretch sliding along: 0.003
AMBIGUOUS = 0.85            # another placement scoring this close to the best is a tie
MAX_CONFLICT = 0.04         # true fits: 0; two different box rooms: 0.14
MIN_COVERAGE = 0.45         # true fits: 0.62-1; a desk map laid on a cave wall: 0.25-0.31
COVERAGE_REACH = 10         # voxels
MIN_VOXEL = 0.05
RANSAC_SEEDS = (1, 2, 3)
MAX_PARTS = 12
# Sessions are started where the last one ended (to within about 1 m), facing any way, so one
# map's path end is tried on the other's start at this many headings, fitted on what both saw
# within HANDOVER_REACH of there. Maps from GLIM, or levelled at the start, share "up".
HANDOVER_HEADINGS = 24
HANDOVER_REACH = 20.0  # m


class MergeError(Exception):
    """The inputs can't be merged, explained for the user."""


@dataclass
class Options:
    voxel: float = 0.0          # registration voxel (m); 0 picks one from the maps
    min_overlap: float = 0.05   # fraction of each map that must lie on the others
    resolution: float = 0.02    # output point spacing (m); 0 keeps every point


@dataclass
class Fit:
    T: np.ndarray               # moves the map into the frame it was fitted to
    overlap: float              # fraction of its points near the others
    agreement: float            # fraction of those on the others' surfaces
    rms: float                  # RMS distance of the overlapping points to those surfaces (m)
    agreeing: int               # number of agreeing points
    disagreeing: int            # overlapping points that don't agree
    constraint: float           # how firmly the agreeing surfaces pin the fit (0 = they slide)
    proposal: str = ''          # 'identity', 'ransac N', 'part K' or 'hand-over'
    voxel: float = 0.0
    ambiguous: bool = False
    conflict: float | None = None  # fraction in the other map's empty space (if checked)
    coverage: float | None = None  # fraction of the other map near it that lies on it

    @property
    def score(self):
        return self.agreeing - self.disagreeing


@dataclass
class Scan:
    label: str
    path: str
    xyz: np.ndarray
    intensity: np.ndarray | None
    sha256: str
    points_in_file: int
    features: dict = field(default_factory=dict)  # voxel -> (downsampled cloud, FPFH)
    fit: Fit | None = None
    fitted_to: list = field(default_factory=list)
    time: np.ndarray | None = None      # when each point was scanned (s), with a route
    route: track.Path | None = None     # where the scanner went, in this map's frame


@dataclass
class Result:
    scans: list
    transforms: list            # 4x4, each scan into the output frame (the first scan's)
    voxel: float
    xyz: np.ndarray
    intensity: np.ndarray
    source: np.ndarray          # index into scans of each point
    warnings: list
    seconds: float
    time: np.ndarray | None = None      # float32 s, NaN for a map without a path; None if none has
    path: track.Path | None = None      # the maps' paths, in the output frame, end to end


def _sha256(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for block in iter(lambda: f.read(1 << 20), b''):
            h.update(block)
    return h.hexdigest()


def load(paths, labels, opts, log=progress.text, warnings=None):
    """Read, de-duplicate and thin the input files."""
    scans, seen = [], {}

    def warn(msg):
        log('  ' + msg)
        if warnings is not None:
            warnings.append(msg)

    for i, path in enumerate(paths):
        label = labels[i]
        log(f'Reading {label}', 0.1 * i / len(paths))
        try:
            digest = _sha256(path)
        except OSError as e:
            raise MergeError(f"{label}: can't open it ({e.strerror})") from e
        if digest in seen:
            warn(f'{label} is the same file as {seen[digest]}, so it was left out')
            continue
        seen[digest] = label
        try:
            xyz, intensity, times = cloudio.read_cloud(path, label, with_time=True)
        except cloudio.CloudError as e:
            raise MergeError(str(e)) from e
        route = track.read(path, warn) if times is not None else None
        keep = cloudio.thin(xyz, opts.resolution)
        scans.append(Scan(label, path, xyz[keep],
                          None if intensity is None else intensity[keep], digest, len(xyz),
                          time=times[keep] if route else None, route=route or None))
        log(f'  {len(xyz):,} points' + (f', {len(keep):,} after thinning to '
                                         f'{opts.resolution * 100:g} cm' if opts.resolution else '')
            + (f'; its path: {route.end:.0f} s' if route else ''))
    return scans


def choose_voxel(scans):
    """A registration voxel that leaves the smallest map ~8000 points, within 5-25 cm."""
    smallest = cloudio.cloud(min(scans, key=lambda s: len(s.xyz)).xyz)
    for v in (0.25, 0.2, 0.15, 0.12, 0.1, 0.08, 0.06):
        if len(smallest.voxel_down_sample(v).points) >= 8000:
            return v
    return MIN_VOXEL


def _features(pc, v):
    o3d = cloudio.o3d()
    down = pc.voxel_down_sample(v)
    down.estimate_normals(o3d.geometry.KDTreeSearchParamHybrid(radius=2.5 * v, max_nn=30))
    fpfh = o3d.pipelines.registration.compute_fpfh_feature(
        down, o3d.geometry.KDTreeSearchParamHybrid(radius=5 * v, max_nn=100))
    return down, fpfh


def features(scan, v):
    """The scan downsampled to voxel v, with normals and FPFH descriptors (cached)."""
    if v not in scan.features:
        scan.features[v] = _features(cloudio.cloud(scan.xyz), v)
    return scan.features[v]


def agree_distance(v):
    return max(AGREE * v, AGREE_MIN)


def _constraint(p, n):
    """Smallest over largest eigenvalue of the point-to-plane information matrix: near 0 when
    the surfaces could slide over each other (a flat floor, a smooth pipe), so the fit is
    unreliable however well they agree."""
    if len(p) < 6:
        return 0.0
    c = p - p.mean(0)
    c /= np.sqrt(np.mean(np.sum(c ** 2, 1))) or 1.0
    A = np.hstack([np.cross(c, n), n])
    w = np.linalg.eigvalsh(A.T @ A / len(A))
    return float(max(w[0], 0.0) / w[-1])


def evaluate(src, tgt, T, v):
    """How well src, moved by T, lies on tgt (both downsampled, tgt with normals)."""
    reg = cloudio.o3d().pipelines.registration
    corr = np.asarray(reg.evaluate_registration(src, tgt, NEAR * v, T).correspondence_set)
    if len(corr) == 0:
        return Fit(T, 0.0, 0.0, float('inf'), 0, 0, 0.0, voxel=v)
    p = np.asarray(src.points)[corr[:, 0]] @ T[:3, :3].T + T[:3, 3]
    q = np.asarray(tgt.points)[corr[:, 1]]
    n = np.asarray(tgt.normals)[corr[:, 1]]
    d = np.abs(np.einsum('ij,ij->i', p - q, n))
    good = d < agree_distance(v)
    agreeing = int(np.count_nonzero(good))
    return Fit(T, len(corr) / len(src.points), agreeing / len(corr),
               float(np.sqrt(np.mean(d ** 2))), agreeing, len(corr) - agreeing,
               _constraint(p[good], n[good]), voxel=v)


_DIRS = np.array([(x, y, z) for x in (-1, 0, 1) for y in (-1, 0, 1) for z in (-1, 0, 1)
                  if (x, y, z) != (0, 0, 0)], float)
_DIRS /= np.linalg.norm(_DIRS, axis=1, keepdims=True)


def _enclosed(points, walls, v, max_range=20.0):
    """Which of `points` have `walls` around them in nearly every direction (25 of 26 rays hit
    within max_range). Such a point is in the empty space the walls' map was made from."""
    cell = 2 * v
    lo = walls.min(0) - cell
    dims = np.ceil((walls.max(0) + cell - lo) / cell).astype(np.int64) + 1

    def keys(p):
        c = np.floor((p - lo) / cell).astype(np.int64)
        inside = np.all((c >= 0) & (c < dims), axis=1)
        k = (c[:, 0] * dims[1] + c[:, 1]) * dims[2] + c[:, 2]
        return np.where(inside, k, -1)

    occupied = np.unique(keys(walls))
    steps = np.arange(v, max_range, v)
    hits = np.zeros(len(points), int)
    for d in _DIRS:
        k = keys((points[:, None, :] + steps[None, :, None] * d).reshape(-1, 3))
        i = np.clip(np.searchsorted(occupied, k), 0, len(occupied) - 1)
        hits += ((occupied[i] == k) & (k >= 0)).reshape(len(points), len(steps)).any(1)
    return hits >= len(_DIRS) - 1


def free_space_conflict(src, tgt, T, v, sample=3000):
    """Points of either map lying well clear of the other map's surfaces but enclosed by them,
    as a fraction of src's points. If the maps are of the same place that can't happen: one
    session saw a wall where the other saw through. It catches look-alikes such as two
    different box rooms, whose walls line up at one corner and agree there."""
    a = np.asarray(src.points) @ T[:3, :3].T + T[:3, 3]
    b = np.asarray(tgt.points)
    margin = max(5 * v, 0.5)
    rng = np.random.default_rng(0)
    count = 0.0
    for p, q in ((a, b), (b, a)):
        lo, hi = q.min(0) - margin, q.max(0) + margin
        p = p[np.all((p > lo) & (p < hi), axis=1)]  # only points near the other map matter
        if len(p) == 0:
            continue
        dist = np.asarray(cloudio.cloud(p).compute_point_cloud_distance(cloudio.cloud(q)))
        clear = p[dist > margin]
        if len(clear) == 0:
            continue
        pick = clear if len(clear) <= sample else clear[rng.choice(len(clear), sample, False)]
        count += _enclosed(pick, q, v).mean() * len(clear)
    return count / len(a)


def coverage(src, tgt, T, v):
    """Of tgt's points within COVERAGE_REACH voxels of src (moved by T), the fraction that lie
    on src (within NEAR voxels). Where two maps of one place meet, each has the other's surfaces
    around it. A wrong fit can still lay part of one map snugly on a surface of the other (a
    desk on a cave wall), but then the other map's surfaces nearby have no counterpart."""
    a = np.asarray(src.points) @ T[:3, :3].T + T[:3, 3]
    b = np.asarray(tgt.points)
    reach = COVERAGE_REACH * v
    b = b[np.all((b > a.min(0) - reach) & (b < a.max(0) + reach), axis=1)]
    if len(b) == 0:
        return 0.0
    d = np.asarray(cloudio.cloud(b).compute_point_cloud_distance(cloudio.cloud(a)))
    close = d < reach
    return float(np.mean(d[close] < NEAR * v)) if close.any() else 0.0


def refine(src, tgt, T, v):
    """Coarse-to-fine robust point-to-plane ICP."""
    reg = cloudio.o3d().pipelines.registration
    for dist in (4 * v, 2 * v, v):
        T = reg.registration_icp(
            src, tgt, dist, T,
            reg.TransformationEstimationPointToPlane(reg.TukeyLoss(k=dist)),
            reg.ICPConvergenceCriteria(1e-7, 1e-7, 60)).transformation
    return T


def _distinct(A, B, v):
    """Whether two transforms put a map in clearly different places."""
    D = np.linalg.inv(A) @ B
    angle = np.degrees(np.arccos(np.clip((np.trace(D[:3, :3]) - 1) / 2, -1, 1)))
    return angle > 5 or np.linalg.norm(D[:3, 3]) > 5 * v


def _parts(pts, v):
    """Overlapping local parts of a cloud (index arrays). Maps from separate sessions often share
    only a stretch of passage; matching a part that lies in that stretch is far likelier to find
    the fit than matching the whole map, most of which has no counterpart."""
    extent = np.linalg.norm(pts.max(0) - pts.min(0))
    spacing = max(extent / 8, 20 * v)
    if extent < 2.5 * spacing:
        return []
    # Farthest-point sampling of part centres.
    seeds = [int(np.argmax(np.linalg.norm(pts - pts.mean(0), axis=1)))]
    dist = np.linalg.norm(pts - pts[seeds[0]], axis=1)
    while len(seeds) < MAX_PARTS and dist.max() > spacing:
        seeds.append(int(np.argmax(dist)))
        dist = np.minimum(dist, np.linalg.norm(pts - pts[seeds[-1]], axis=1))
    parts = [np.flatnonzero(np.linalg.norm(pts - pts[s], axis=1) < spacing) for s in seeds]
    return [p for p in parts if len(p) >= 300]


def _ransac(src, src_fpfh, tgt, tgt_fpfh, v, seed):
    o3d = cloudio.o3d()
    reg = o3d.pipelines.registration
    o3d.utility.random.seed(seed)
    return reg.registration_ransac_based_on_feature_matching(
        src, tgt, src_fpfh, tgt_fpfh, True, 1.5 * v,
        reg.TransformationEstimationPointToPoint(False), 3,
        [reg.CorrespondenceCheckerBasedOnEdgeLength(0.9),
         reg.CorrespondenceCheckerBasedOnDistance(1.5 * v)],
        reg.RANSACConvergenceCriteria(200000, 0.9995)).transformation


def register(src, src_fpfh, tgt, tgt_fpfh, v, tick=lambda done, total: None):
    """The best fit of src onto tgt (downsampled clouds with features)."""
    o3d = cloudio.o3d()
    pts = np.asarray(src.points)
    parts = _parts(pts, v)
    total = 1 + len(RANSAC_SEEDS) + len(parts)

    def proposals():
        yield 'identity', np.eye(4)
        for seed in RANSAC_SEEDS:
            yield f'ransac {seed}', _ransac(src, src_fpfh, tgt, tgt_fpfh, v, seed)
        for k, idx in enumerate(parts):
            part_fpfh = o3d.pipelines.registration.Feature()
            part_fpfh.data = np.asarray(src_fpfh.data)[:, idx]
            yield f'part {k + 1}', _ransac(src.select_by_index(idx), part_fpfh, tgt, tgt_fpfh,
                                           v, 1)

    fits = []
    for name, T in proposals():
        fit = evaluate(src, tgt, refine(src, tgt, T, v), v)
        fit.proposal = name
        fits.append(fit)
        tick(len(fits), total)
    best = max(fits, key=lambda f: f.score)
    best.ambiguous = best.score > 0 and any(
        f.score >= AMBIGUOUS * best.score and _distinct(f.T, best.T, v)
        for f in fits if f is not best)
    return best


def _path_ends(scan, T):
    """Where scan's path starts and ends, moved by T; None if it has no path."""
    if scan.route is None or not len(scan.route):
        return None
    order = np.argsort(scan.route.time, kind='stable')
    ends = scan.route.xyz[[order[0], order[-1]]]
    return ends @ T[:3, :3].T + T[:3, 3]


def handovers(scan, scans, placed):
    """(point of scan, where it would go) pairs: its path's start on a placed map's path end,
    and its end on a placed map's start, for whichever order the sessions were scanned in."""
    own = _path_ends(scan, np.eye(4))
    if own is None:
        return []
    pairs = []
    for j, T in placed.items():
        other = _path_ends(scans[j], T)
        if other is not None:
            pairs += [(own[0], other[1]), (own[1], other[0])]
    return pairs


def register_handover(src, tgt, pairs, v):
    """The best fit of src onto tgt with one of the handovers() pairs as a starting point, or
    None if at no pair do both maps have enough points."""
    o3d = cloudio.o3d()
    src_pts, tgt_pts = np.asarray(src.points), np.asarray(tgt.points)
    local = []
    for here, there in pairs:
        near_src = src.select_by_index(
            np.flatnonzero(np.linalg.norm(src_pts - here, axis=1) < HANDOVER_REACH))
        near_tgt = tgt.select_by_index(
            np.flatnonzero(np.linalg.norm(tgt_pts - there, axis=1) < HANDOVER_REACH))
        if min(len(near_src.points), len(near_tgt.points)) < MIN_AGREEING_POINTS:
            continue
        for k in range(HANDOVER_HEADINGS):
            T = np.eye(4)
            T[:3, :3] = o3d.geometry.get_rotation_matrix_from_axis_angle(
                [0, 0, 2 * np.pi * k / HANDOVER_HEADINGS])
            T[:3, 3] = there - T[:3, :3] @ here
            # Coarse first: half a step off in heading puts walls metres from where they go.
            T = refine(near_src, near_tgt, refine(near_src, near_tgt, T, 4 * v), v)
            local.append(evaluate(near_src, near_tgt, T, v))
    if not local:
        return None
    best = max(local, key=lambda f: f.score)
    ambiguous = best.score > 0 and any(
        f.score >= AMBIGUOUS * best.score and _distinct(f.T, best.T, v)
        for f in local if f is not best)
    # The whole maps may bend apart away from the hand-over (drift): keep whichever of the
    # local fit and its whole-map refinement lies better on the whole map.
    fit = max((evaluate(src, tgt, T, v) for T in (best.T, refine(src, tgt, best.T, v))),
              key=lambda f: f.score)
    fit.proposal, fit.ambiguous = 'hand-over', ambiguous
    return fit


def problems(fit, opts, onto='the map'):
    """Why a fit can't be trusted, in words; empty if it can."""
    if fit.agreeing == 0:
        return [f'no part of it lines up with {onto}']
    why = []
    if fit.overlap < opts.min_overlap:
        why.append(f'only {fit.overlap:.0%} of it lands on {onto} '
                   f'(needs {opts.min_overlap:.0%})')
    if fit.agreement < MIN_AGREEMENT:
        why.append(f'where it lands, only {fit.agreement:.0%} of it lies on the surfaces of '
                   f'{onto} to within {agree_distance(fit.voxel) * 100:.0f} cm (needs '
                   f'{MIN_AGREEMENT:.0%})')
    if fit.agreeing < MIN_AGREEING_POINTS:
        why.append(f'only {fit.agreeing} of its points line up (needs {MIN_AGREEING_POINTS})')
    if fit.constraint < MIN_CONSTRAINT:
        why.append('what lines up is too plain (flat or smooth) to pin down where it goes')
    if fit.ambiguous:
        why.append('it fits about as well in another place')
    if fit.coverage is not None and fit.coverage < MIN_COVERAGE:
        why.append(f'where they meet, only {fit.coverage:.0%} of the surfaces of {onto} are '
                   f'matched by it (needs {MIN_COVERAGE:.0%})')
    if fit.conflict is not None and fit.conflict > MAX_CONFLICT:
        why.append(f'{fit.conflict:.0%} of the points would sit in open space, where the other '
                   f'session saw no wall')
    return why


def _map_features(scans, placed, v):
    """The placed scans as one downsampled cloud with features, in the anchor's frame."""
    pts = [np.asarray(features(scans[i], v)[0].points) @ T[:3, :3].T + T[:3, 3]
           for i, T in placed.items()]
    return _features(cloudio.cloud(np.vstack(pts)), v)


def merge(paths, labels=None, opts=None, log=progress.text):
    t0 = time.time()
    opts = opts or Options()
    labels = list(labels or [os.path.basename(p) for p in paths])
    if not paths:
        raise MergeError('No files given')
    if len(paths) > 255:  # merged.pcd numbers the files in one byte
        raise MergeError(f'{len(paths)} files is too many; merge at most 255 at once')
    warnings = []
    scans = load(paths, labels, opts, log, warnings)
    if len(scans) > 1:
        for s in scans:
            if len(s.xyz) < 100:
                raise MergeError(f'{s.label} has only {len(s.xyz)} points, too few to fit')

    v = opts.voxel or (choose_voxel(scans) if len(scans) > 1 else 0.1)
    voxels = [v] + ([v / 2] if v / 2 >= MIN_VOXEL - 1e-9 else [])
    placed = {0: np.eye(4)}
    if len(scans) > 1:
        log(f'Registration voxel: {v * 100:g} cm', 0.12)
        for i, s in enumerate(scans):
            log(f'Describing the shape of {s.label}', 0.12 + 0.1 * i / len(scans))
            features(s, v)
        # Start from the map with the most points; fit the rest to it, then to the growing map.
        anchor = max(range(len(scans)), key=lambda i: len(features(scans[i], v)[0].points))
        placed = {anchor: np.eye(4)}
        remaining = [i for i in range(len(scans)) if i != anchor]
        work = [0, len(remaining)]  # fits done, fits expected (grows with retries)
        while remaining:
            placed_labels = [scans[i].label for i in placed]
            names = ', '.join(placed_labels)
            onto = names if len(placed) <= 2 else 'the merged map'
            fits, why = {}, {}
            # Only when nothing fits at the usual voxel, look harder at a finer one.
            for vv in voxels:
                if vv != v:
                    log(f'Nothing more fits at {v * 100:g} cm; looking harder, at '
                        f'{vv * 100:g} cm')
                    work[1] += len(remaining)
                tgt, tgt_fpfh = _map_features(scans, placed, vv)
                for i in remaining:
                    down, fpfh = features(scans[i], vv)

                    def checked(fit):
                        reasons = problems(fit, opts, onto)
                        if not reasons:  # the costlier checks, for a fit that passed the rest
                            fit.coverage = coverage(down, tgt, fit.T, vv)
                            fit.conflict = free_space_conflict(down, tgt, fit.T, vv)
                            reasons = problems(fit, opts, onto)
                        return reasons

                    def tick(k, n):
                        log(None, 0.22 + 0.7 * (work[0] + k / n) / work[1])

                    pairs = handovers(scans[i], scans, placed) if vv == v else []
                    fit = None
                    if pairs:
                        log(f'Fitting {scans[i].label} to {names} where one session ended '
                            'and the other began')
                        fit = register_handover(down, tgt, pairs, vv)
                        reasons = checked(fit) if fit else ['nothing scanned there']
                        if reasons:
                            log(f"  not there ({'; '.join(reasons)}): searching everywhere")
                            fit = None
                    if fit is None:
                        log(f'Fitting {scans[i].label} to {names}')
                        fit = register(down, fpfh, tgt, tgt_fpfh, vv, tick)
                        reasons = checked(fit)
                    work[0] += 1
                    log('  ' + ('no fit found' if fit.agreeing == 0 else
                                f'overlap {fit.overlap:.0%}, agreement {fit.agreement:.0%}, '
                                f'RMS {fit.rms * 100:.1f} cm: '
                                + ('OK' if not reasons else '; '.join(reasons))))
                    fits[i], why[i] = fit, reasons
                ok = [i for i in remaining if not why[i]]
                if ok:
                    break
            if not ok:
                if len(scans) == 2:
                    i = remaining[0]
                    raise MergeError(
                        f"{scans[i].label} doesn't fit onto {scans[anchor].label}: "
                        f"{'; '.join(why[i])}. They may be from different places, or overlap "
                        f"too little.")
                bad = [f"{scans[i].label}: {'; '.join(why[i])}" for i in remaining]
                raise MergeError(
                    f"These files don't fit onto {names}:\n  " + '\n  '.join(bad)
                    + '\nThey may be from a different place, or overlap too little with the '
                    'rest.')
            for i in ok:
                placed[i] = fits[i].T
                scans[i].fit = fits[i]
                scans[i].fitted_to = placed_labels
                remaining.remove(i)
            work[1] += len(remaining)  # those left are fitted again, to the bigger map

    to_first = np.linalg.inv(placed[0])
    transforms = [to_first @ placed[i] for i in range(len(scans))]
    log('Combining', 0.93)
    xyz = np.vstack([s.xyz @ T[:3, :3].T + T[:3, 3] for s, T in zip(scans, transforms)])
    intensity = np.concatenate([
        s.intensity if s.intensity is not None else np.zeros(len(s.xyz), np.float32)
        for s in scans])
    if any(s.intensity is None for s in scans) and any(s.intensity is not None for s in scans):
        warnings.append('Some files have no intensity; their points have intensity 0')
    source = np.concatenate([np.full(len(s.xyz), i, np.uint8) for i, s in enumerate(scans)])
    times, path = timeline(scans, transforms)
    return Result(scans, transforms, v, xyz, intensity, source, warnings, time.time() - t0,
                  times, path)


def timeline(scans, transforms):
    """The scans' point times and paths as one: each scan's after the one before it, in the
    order given, the paths moved into the output frame. (None, None) if no scan has a path."""
    if not any(s.route is not None for s in scans):
        return None, None
    times, parts, start, segments = [], [], 0.0, 0
    for s, T in zip(scans, transforms):
        if s.route is None:
            times.append(np.full(len(s.xyz), np.nan, np.float32))
            continue
        times.append((s.time.astype(np.float64) + start).astype(np.float32))
        part = s.route.moved(T[:3, :3], T[:3, 3], delay=start, first_segment=segments)
        parts.append(part)
        segments = int(part.segment.max()) + 1
        known = s.time[np.isfinite(s.time)]
        start = max(part.end, start + (float(known.max()) if len(known) else 0.0))
    return np.concatenate(times), track.join(parts)


def report(result, opts):
    """A JSON-ready summary of the merge."""
    files = []
    for i, (s, T) in enumerate(zip(result.scans, result.transforms)):
        entry = {
            'index': i, 'label': s.label, 'sha256': s.sha256,
            'points_in_file': s.points_in_file, 'points_used': len(s.xyz),
            'transform': np.round(T, 6).tolist(),
        }
        if s.fit is not None:
            f = s.fit
            entry['fit'] = {
                'fitted_to': s.fitted_to, 'voxel_m': f.voxel,
                'overlap': round(f.overlap, 4), 'agreement': round(f.agreement, 4),
                'rms_m': round(f.rms, 4), 'matching_points': f.agreeing,
                'constraint': round(f.constraint, 4),
                'coverage': None if f.coverage is None else round(f.coverage, 4),
                'free_space_conflict': None if f.conflict is None else round(f.conflict, 4),
                'proposal': f.proposal,
            }
        files.append(entry)
    return {
        'tool': 'cave-mapping map_merge',
        'created': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
        'frame': f'the frame of {result.scans[0].label}',
        'points': int(len(result.xyz)),
        'options': {'voxel_m': result.voxel, 'min_overlap': opts.min_overlap,
                    'resolution_m': opts.resolution},
        'checks': {'near_voxels': NEAR, 'agree_voxels': AGREE, 'agree_min_m': AGREE_MIN,
                   'min_agreement': MIN_AGREEMENT, 'min_matching_points': MIN_AGREEING_POINTS,
                   'min_constraint': MIN_CONSTRAINT, 'ambiguous_ratio': AMBIGUOUS,
                   'min_coverage': MIN_COVERAGE, 'coverage_reach_voxels': COVERAGE_REACH,
                   'max_free_space_conflict': MAX_CONFLICT},
        'files': files,
        'warnings': result.warnings,
        'seconds': round(result.seconds, 1),
    }
