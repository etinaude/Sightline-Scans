"""Tests for finding ghosts, on a made-up passage walked there and back. Run: scripts/test.sh"""

import os

import numpy as np
import pytest

import cloudio
import finish
import ghosts
import track
import viewdata
from synthetic import Cave, walk

CAVE = Cave(7, length=24)
SHIFT = np.array([0.0, 0.0, 0.25])
OUT, BACK = 1000, 2000   # seconds the walks start at


def person(where, rng):
    """The near side of someone standing there: 600 points."""
    turn = rng.uniform(0, np.pi, 600)
    return where + np.c_[0.2 * np.cos(turn), 0.2 * np.sin(turn), rng.uniform(-0.5, 0.5, 600)]


@pytest.fixture(scope='module')
def walks():
    """The same passage twice, the second time (when it's the thinner) drifted by SHIFT or not:
    walks(drifted) -> points, times, path, and which points are the drifted copy's."""
    first = walk(CAVE, 2, 20, per_scan=4000, seed=1)
    second = walk(CAVE, 2, 20, per_scan=2500, seed=2)

    def both(drifted):
        shift = SHIFT if drifted else 0
        points = np.vstack([first[0], second[0] + shift])
        times = np.r_[first[1] + OUT, second[1] + BACK]
        path = track.Path(np.r_[first[2] + OUT, second[2] + BACK],
                          np.vstack([first[3], second[3] + shift]),
                          np.repeat([0, 1], [len(first[2]), len(second[2])]))
        return points, times, path, times >= BACK
    return both


# How sure the interface asks to be, to begin with (cleanup.svelte.ts).
SURE = 0.3


def test_a_passage_walked_twice_has_no_ghosts(walks):
    points, times, path, _ = walks(drifted=False)
    assert np.mean(ghosts.score(points, times, path) > SURE) < 0.001


def test_people_are_ghosts_and_the_walls_they_passed_stay(walks):
    points, times, path, _ = walks(drifted=False)
    rng = np.random.default_rng(3)
    when = np.arange(6, 30, 4.0) + OUT
    people = [person(ghosts.origins(np.array([t + 4]), path)[0], rng) for t in when]
    score = ghosts.score(np.vstack([points, *people]), np.r_[times, np.repeat(when, 600)], path)
    n = len(points)
    assert np.mean(score[n:] > SURE) > 0.8
    assert np.mean(score[:n] > SURE) < 0.001


def test_of_a_wall_drawn_twice_the_better_copy_stays(walks):
    points, times, path, copy = walks(drifted=True)
    score = ghosts.score(points, times, path)
    # Where the passage faces up or down, so SHIFT moved its surface off itself.
    middle = ghosts.origins(times, path)
    up = np.abs(points - middle)
    apart = up[:, 2] > 1.5 * np.hypot(up[:, 0], up[:, 1])
    assert np.mean(score[copy & apart] > SURE) > 0.8
    assert np.mean(score[~copy] > SURE) < 0.005


def test_a_merged_scan_with_no_path_makes_no_ghosts(tmp_path):
    """Its points have no times, so nothing says where they were seen from: they aren't judged,
    and no beam to them goes through the walls of the scan that has a path."""
    first = walk(CAVE, 2, 14, per_scan=4000, seed=1)
    beyond = CAVE.sample(16, 23, points_per_m=6000, seed=3)
    xyz = np.vstack([beyond, first[0]])
    times = np.r_[np.full(len(beyond), np.nan), first[1]].astype(np.float32)
    path = track.Path(first[2], first[3], np.zeros(len(first[2]), np.int32))
    cloud = str(tmp_path / 'merged.pcd')
    none = np.zeros(len(xyz), np.uint8)
    cloudio.write_pcd(cloud, xyz, none, none, times)
    track.write(cloud, path)
    view, out = str(tmp_path / 'view'), str(tmp_path / 'found')
    viewdata.write(view, xyz, None, None, ['merged'])
    assert finish.main(['find', cloud, out, '--what', 'ghosts', '--view', view]) == 0
    found = np.load(os.path.join(out, 'found.npy'))
    assert np.mean(found > SURE * 255) < 0.001
