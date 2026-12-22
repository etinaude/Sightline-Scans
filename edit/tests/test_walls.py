"""Tests for making walls (walls.py). Run: scripts/test.sh -k walls"""

import numpy as np
import pytest

import cloudio
import walls
from synthetic import Cave, room

CAVE = Cave(7, length=24)


def _facing_and_fit(v, tri, cave, start, end, spacing):
    a, b, c = v[tri[:, 0]], v[tri[:, 1]], v[tri[:, 2]]
    centre = (a + b + c) / 3
    axis = cave.centre[::5]
    near = cloudio.knn(axis, centre, 1)[0][:, 0]
    inward = np.mean(np.einsum('ij,ij->i', np.cross(b - a, c - a), axis[near] - centre) > 0)
    truth = cave.sample(start, end, points_per_m=40000, noise=0.0, seed=9)
    err = np.sqrt(cloudio.knn(truth, v, 1)[1][:, 0])
    covered = np.mean(np.sqrt(cloudio.knn(v, truth[::10], 1)[1][:, 0]) < 2 * spacing)
    return inward, float(np.median(err)), covered


@pytest.mark.slow
def test_walls_face_the_passage_and_fit_it():
    p = CAVE.sample(1, 21, points_per_m=12000, seed=1)
    v, tri, info = walls.make(p[cloudio.thin(p, 0.02)], 'normal')
    inward, err, covered = _facing_and_fit(v, tri, CAVE, 1, 21, info['spacing_m'])
    assert inward > 0.98
    assert err < 0.02
    assert covered > 0.97
    assert info['oriented_by_test'] > 0.9


@pytest.mark.slow
def test_walls_of_a_room_face_into_it():
    size = np.array([5.0, 4.0, 2.6])
    p = room(size, [([1, 1, 0], [2, 1.6, 0.8])], seed=3, n=80000)
    v, tri, _ = walls.make(p, 'normal')
    a, b, c = v[tri[:, 0]], v[tri[:, 1]], v[tri[:, 2]]
    centre = (a + b + c) / 3
    n = np.cross(b - a, c - a)
    # Room walls (not the furniture, whose faces point out into the room anyway).
    on_shell = np.any((np.abs(centre) < 0.05) | (np.abs(centre - size) < 0.05), axis=1)
    inward = np.einsum('ij,ij->i', n[on_shell], size / 2 - centre[on_shell]) > 0
    assert np.mean(inward) > 0.95


@pytest.mark.slow
def test_walls_leave_unscanned_gaps_open():
    """Two stretches of passage with 3 m unscanned between: no wall invented across the gap."""
    p = np.vstack([CAVE.sample(1, 8, points_per_m=8000, seed=1),
                   CAVE.sample(11, 18, points_per_m=8000, seed=2)])
    v, _, _ = walls.make(p[cloudio.thin(p, 0.02)], 'coarse')
    # Where along the passage each vertex is: none in the middle of the gap.
    along = cloudio.knn(CAVE.centre, v, 1)[0][:, 0] * CAVE.ds
    assert np.any(along < 8) and np.any(along > 11)
    assert not np.any((along > 8.6) & (along < 10.4))
