"""Finding ghosts in a map: what was there once but not for good. People walking by, and walls
drawn twice because the tracking drifted between two visits.

The map is judged as patches of surface, one per small cube and visit: a map's path and times
(track.py) say when each point was seen and from where, so two visits' copies of a wall stay
apart however close they lie. Two things make a patch a ghost:

  - Beams of other moments go squarely through it (_gone). Every point is also a beam: nothing
    solid lay between it and the scanner. Passing near a surface is no evidence, as beams graze
    floors and go by the edges of furniture all the time, so a beam counts only where it crosses
    the patch's own plane, at a fair angle, and a patch only if they cross all over it. And only
    beams from before the surface was first seen or after it was last: railings, stairs and
    leaves let beams through all the while they're being seen, where a ghost isn't seen again.

  - The same wall, facing the same way, was drawn just in front of it or behind it at another
    moment that is trusted more (_twins). The better copy of the two always stays.
"""

import numpy as np

import cloudio
import progress

CELL = 0.10          # metres: the cubes patches are cut to
VISIT_S = 20.0       # seconds without a point in a cube: what comes after is another visit's
AROUND = 0.30        # metres: patches this near are judged together (half as far is half as long
                     # apart as a visit: see _Patches)
NEIGHBOURS = 24
FLAT = 0.15          # a surface's thickness (variance) over its width, at most
ON_PLANE = 0.04      # metres off a patch's plane that its surface still carries on
APART_S = 4.0        # seconds before a surface was first seen, or after it was last, that a beam
                     # is of another moment
SQUARE = 0.35        # |cos| of beam to normal: shallower ones (under 20 degrees) graze it
CROSS = 0.06         # metres from a patch's middle, in its plane, that a beam may cross it
ONE_SIDE = 0.55      # the mean crossing may be this share of CROSS off the middle
BEHIND = 0.35        # metres: a beam ending nearer behind than this may have hit the same thing,
                     # drifted: that's for _twins to say
DOUBLE = 0.60        # metres: two copies of one wall are at most this far apart
NEAREST = 0.06       # metres: and at least this far: less is how thick walls come out
FACING = 0.85        # cos between the normals of two copies of one wall
MOMENT_S = 10.0      # the scan's moments, trusted or not as a whole
REACH = 25.0         # metres along a beam looked at; past it, poses are too rough
MAX_BEAMS = 3_000_000
MAX_VISITS = 6       # patches looked at in one cube
EVEN = 6             # rounds of evening out over the patches around
LEAST = 4            # beams through a patch (its neighbours' included) to say anything


def origins(times, path):
    """Where the scanner was at each time (N, 3)."""
    order = np.argsort(path.time, kind='stable')
    t = path.time[order]
    return np.column_stack([np.interp(times, t, path.xyz[order, k]) for k in range(3)])


def _dot(a, b):
    return np.einsum('...i,...i->...', a, b)


class _Patches:
    """The map as patches of surface: the points of one visit in one CELL cube each."""

    def __init__(self, xyz, times, origin):
        self._low = xyz.min(0) - CELL
        self._dims = np.ceil((xyz.max(0) + CELL - self._low) / CELL).astype(np.int64) + 1
        key = self._key(xyz)
        order = np.lexsort((times, key))
        k, t = key[order], times[order]
        new = np.r_[True, (np.diff(k) != 0) | (np.diff(t) > VISIT_S)]
        self.of = np.empty(len(xyz), np.int64)       # each point's patch
        self.of[order] = np.cumsum(new) - 1
        starts = np.flatnonzero(new)
        self.first, self.last = t[starts], t[np.r_[starts[1:], len(t)] - 1]
        self._cubes, self._at, self._visits = np.unique(k[starts], return_index=True,
                                                        return_counts=True)
        self.count = np.bincount(self.of)
        self.middle = self._mean(xyz)
        self.time = self._mean(times[:, None])[:, 0]

        # Neighbours in space and time at once, a visit's length counting as far as AROUND.
        spot = np.column_stack([self.middle, self.time * (AROUND / VISIT_S)])
        k = min(NEIGHBOURS, len(self))
        self.near, d2 = cloudio.knn(spot, spot, k)
        self.close = d2 < AROUND ** 2
        self._surface(xyz, self._mean(origin))
        # The surface's neighbours of any visit, for when else it was seen.
        near, d2 = cloudio.knn(self.middle, self.middle, k)
        off = np.abs(_dot(self.middle[near] - self.middle[:, None], self.normal[:, None]))
        same = (off < ON_PLANE) & (d2 < AROUND ** 2) & (
            np.abs(_dot(self.normal[near], self.normal[:, None])) > FACING)  # or its far side
        same[:, 0] = True
        self.since = np.where(same, self.first[near], np.inf).min(1) - APART_S
        self.until = np.where(same, self.last[near], -np.inf).max(1) + APART_S

    def _surface(self, xyz, origin):
        """The patches' normals, facing the scanner, and which are flat enough to have one: from
        the points of each and of its neighbours."""
        d = xyz - self.middle[self.of]
        pairs = [(0, 0), (0, 1), (0, 2), (1, 1), (1, 2), (2, 2)]
        scatter = np.empty((len(self), 3, 3))
        for a, b in pairs:
            scatter[:, a, b] = scatter[:, b, a] = np.bincount(self.of, d[:, a] * d[:, b])
        w = self.count[self.near] * self.close
        mean = _dot(w[..., None].swapaxes(1, 2), self.middle[self.near].swapaxes(1, 2)) \
            / w.sum(1)[:, None]
        d = self.middle[self.near] - mean[:, None]
        around = np.einsum('ij,ijk,ijl->ikl', w, d, d, optimize=True) \
            + np.einsum('ij,ijkl->ikl', self.close, scatter[self.near], optimize=True)
        value, vector = np.linalg.eigh(around)
        normal = vector[:, :, 0]
        self.normal = normal * np.where(_dot(normal, origin - self.middle) < 0, -1, 1)[:, None]
        self.flat = value[:, 0] < FLAT * value[:, 1]

    def __len__(self):
        return len(self.first)

    def _mean(self, values):
        return np.column_stack([np.bincount(self.of, v) for v in values.T]) / self.count[:, None]

    def _key(self, xyz):
        c = np.floor((xyz - self._low) / CELL).astype(np.int64)
        return (c[:, 0] * self._dims[1] + c[:, 1]) * self._dims[2] + c[:, 2]

    def at(self, xyz, cube_before=None):
        """The patches at positions, as (position's index, patch) pairs, and each position's cube
        (-1: empty). Positions still in the cube they were in before are left out."""
        key = self._key(xyz)
        cube = np.minimum(np.searchsorted(self._cubes, key), len(self._cubes) - 1)
        cube[self._cubes[cube] != key] = -1
        hit = cube >= 0
        if cube_before is not None:
            hit &= cube != cube_before
        i = np.flatnonzero(hit)
        c = cube[i]
        visits = np.minimum(self._visits[c], MAX_VISITS)
        nth = np.arange(visits.sum()) - np.repeat(np.cumsum(visits) - visits, visits)
        return np.repeat(i, visits), np.repeat(self._at[c], visits) + nth, cube

    def shared(self, values, together):
        """Each patch's values averaged with those of the neighbours it goes together with."""
        return (values[self.near] * together).sum(1) / np.maximum(together.sum(1), 1)


def score(xyz, times, path, log=progress.quiet):
    """How surely each point is a ghost, 0 (not at all) to 1. times: seconds, one per point; path:
    where the scanner went (track.Path). Points with no time (NaN: a merged scan had no path) are
    left out, as nothing says where they were seen from: they score 0 and cast no beams. Some
    must have one."""
    timed = np.isfinite(times)
    out = np.zeros(len(xyz))
    out[timed] = _score(xyz[timed], np.asarray(times[timed], np.float64), path, log)
    return out


def _score(xyz, times, path, log):
    origin = origins(times, path)
    log('Finding the surfaces', 0.1)
    p = _Patches(xyz, times, origin)
    gone = _gone(p, _beams_through(p, xyz, times, origin, log))
    log('Looking for walls drawn twice', 0.85)
    twice, better = _twins(p)
    return np.where(better, 0.0, np.maximum(gone, twice))[p.of]


def _beams_through(p, xyz, times, origin, log):
    """How many beams of other moments went squarely through each patch, all over it."""
    beams = np.arange(len(xyz))
    if len(beams) > MAX_BEAMS:
        beams = np.sort(np.random.default_rng(0).choice(len(xyz), MAX_BEAMS, replace=False))
    through = np.zeros(len(p))
    off = np.zeros((len(p), 3))        # the sum of where they crossed, from the patch's middle
    step, chunk = 0.6 * CELL, 250_000
    for i in range(0, len(beams), chunk):
        log('Looking along the beams', 0.25 + 0.6 * i / len(beams))
        b = beams[i:i + chunk]
        o, t = origin[b], times[b]
        ray = xyz[b] - o
        length = np.linalg.norm(ray, axis=1)
        ray /= np.maximum(length, 1e-9)[:, None]
        cube = np.full(len(b), -1)
        for k in range(3, int(min(length.max(), REACH) / step)):
            far = np.flatnonzero(length > k * step)
            if not len(far):
                break
            n, j, cube[far] = p.at(o[far] + ray[far] * (k * step), cube[far])
            on = far[n]
            other = (t[on] < p.since[j]) | (t[on] > p.until[j])
            on, j = on[other], j[other]
            cos = _dot(ray[on], p.normal[j])
            ok = np.abs(cos) > SQUARE
            on, j, cos = on[ok], j[ok], cos[ok]
            middle = p.middle[j] - o[on]
            reach = _dot(middle, p.normal[j]) / cos
            crossing = ray[on] * reach[:, None] - middle
            ok = ((_dot(crossing, crossing) < CROSS ** 2)
                  & ((length[on] - reach) * np.abs(cos) > BEHIND))
            np.add.at(through, j[ok], 1)
            np.add.at(off, j[ok], crossing[ok])
    one_side = np.linalg.norm(off, axis=1) > ONE_SIDE * CROSS * np.maximum(through, 1)
    return np.where(one_side, 0, through)


def _gone(p, through):
    """How surely each patch is something that moved away: the beams through it and its
    neighbours, against the points on them. 0 to 1."""
    together = p.close & (_dot(p.normal[p.near], p.normal[:, None]) > 0.5)
    against = (through[p.near] * together).sum(1)
    points = (p.count[p.near] * together).sum(1)
    # One patch with beams through it is chance; a ghost has them all over.
    spread = p.shared(through > 0, together)
    sure = np.where(against >= LEAST, spread * against / np.maximum(against + points, 1), 0.0)
    # Evened out, so a thing goes or stays whole, and a wall isn't peppered with holes.
    for _ in range(EVEN):
        sure = p.shared(sure, together)
    return sure


def _twins(p):
    """(how much of the surface around each patch was drawn a second time just in front of it or
    behind it, at another moment that is trusted more: 0 to 1; which patches are such a better
    copy, so must stay)."""
    pairs = [np.empty((0, 2), np.int64)]
    for d in np.arange(0, DOUBLE, 0.5 * CELL):
        for side in (-d, d) if d else (d,):
            i, j, _ = p.at(p.middle + side * p.normal)
            offset = p.middle[j] - p.middle[i]
            along = _dot(offset, p.normal[i])
            fits = (p.flat[i] & p.flat[j] & (np.abs(along) > NEAREST)
                    & (_dot(offset, offset) - along ** 2 < CELL ** 2)
                    & (_dot(p.normal[i], p.normal[j]) > FACING)
                    & ((p.last[j] < p.since[i]) | (p.first[j] > p.until[i])))
            pairs.append(np.column_stack([i[fits], j[fits]]))
    i, j = np.unique(np.vstack(pairs), axis=0).T
    ghost, better = np.zeros(len(p), bool), np.zeros(len(p), bool)
    if not len(i):
        return np.zeros(len(p)), better

    # Drift moves everything seen at one moment together, so moments are trusted, not patches: by
    # how much better supported their copies are. One order for them all means that of any stack
    # of copies the most trusted always stays, and a ghost never takes its original with it.
    surface = p.close & (
        np.abs(_dot(p.middle[p.near] - p.middle[:, None], p.normal[:, None])) < ON_PLANE)
    support = (p.count[p.near] * surface).sum(1).astype(np.float64)
    moment = ((p.time - p.first.min()) / MOMENT_S).astype(np.int64)
    lead = (support[i] - support[j]) / (support[i] + support[j])
    n = moment.max() + 1
    three = np.ones(3)                 # smoothed, as drift comes and goes slowly
    total = np.convolve(np.bincount(moment[i], lead, n), three)[1:-1]
    many = np.convolve(np.bincount(moment[i], minlength=n), three)[1:-1]
    trust = (total / np.maximum(many, 1))[moment]
    worse = (trust[i] < trust[j]) | ((trust[i] == trust[j]) & (i < j))
    ghost[i[worse]] = True
    better[j[worse]] = True
    better &= ~ghost
    share = p.shared(ghost, surface)
    return np.where(ghost | (share > 0.5), share, 0.0), better
