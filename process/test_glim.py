"""Tests for closing loops and joining sessions in GLIM's results (glim.py export).
Run: scripts/test.sh -k glim"""

import sys
from pathlib import Path

import numpy as np
import pytest

import glim

EDIT = Path(__file__).resolve().parent.parent / 'edit'
sys.path[:0] = [str(EDIT), str(EDIT / 'tests')]
from synthetic import Cave  # noqa: E402

CAVE = Cave(1)
STEP = 5.0  # m of passage between submaps


def turn(degrees, shift=(0.0, 0.0, 0.0)):
    T = np.eye(4)
    c, s = np.cos(np.radians(degrees)), np.sin(np.radians(degrees))
    T[:2, :2] = [[c, -s], [s, c]]
    T[:3, 3] = shift
    return T


def write_dump(dump, arcs, poses, t0, seed):
    """A GLIM dump: a submap at each arc length (its walls from 3 m behind to 5 m ahead, in a
    frame at the passage centre), GLIM's guess at its pose, and one pose a submap in the path."""
    rows = []
    for k, (s, T) in enumerate(zip(arcs, poses)):
        folder = dump / f'{k:06d}'
        folder.mkdir(parents=True)
        centre = CAVE.centre[int(round(s / CAVE.ds))]
        walls = CAVE.sample(max(0.0, s - 3), min(CAVE.length, s + 5), 800, seed=seed + k)
        (walls - centre).astype('<f4').tofile(folder / 'points_compact.bin')
        stamp = t0 + 10 * k
        matrix = '\n'.join(' '.join(f'{v:.9f}' for v in row) for row in T)
        (folder / 'data.txt').write_text(f'id: {k}\nT_world_origin:\n{matrix}\n'
                                         f'frame_0\nstamp: {stamp:.6f}\n')
        rows.append([stamp, *T[:3, 3], *glim._quat(T[:3, :3])])
    np.savetxt(dump / 'traj_lidar.txt', rows)


def test_a_drifting_session_is_joined_where_the_last_ended_and_bent_onto_it(tmp_path):
    arcs = np.arange(5.0, 41.0, STEP)
    truth = [turn(0, CAVE.centre[int(round(s / CAVE.ds))]) for s in arcs]
    write_dump(tmp_path / 'a', arcs, truth, 1000.0, 0)
    # b walks back out from where a ended, in its own frame, its heading and position drifting.
    back = arcs[::-1]
    frame = turn(100, (7.0, -3.0, 0.5))
    drifted = [frame @ turn(0.7 * k, (0.12 * k, 0, 0)) @ np.linalg.inv(truth[-1])
               @ turn(0, CAVE.centre[int(round(s / CAVE.ds))]) for k, s in enumerate(back)]
    write_dump(tmp_path / 'b', back, drifted, 5000.0, 100)

    glim.export([tmp_path / 'a', tmp_path / 'b'], tmp_path / 'out')

    path = np.loadtxt(tmp_path / 'out' / 'map.path.csv', delimiter=',', skiprows=1)
    a, b = path[path[:, 8] == 0], path[path[:, 8] == 1]
    assert np.all(np.diff(path[:, 0]) >= 0)  # b's times follow a's, as merge.timeline lays them
    # Placed rigidly where a ended, b would pass each place up to a metre from where a did...
    rigid = [truth[-1] @ np.linalg.inv(drifted[0]) @ T for T in drifted]
    assert max(np.linalg.norm(T[:3, 3] - a_T[:3, 3]) for T, a_T in zip(rigid, truth[::-1])) > 1.0
    # ...bent onto a, both pass each place together, so its walls aren't doubled. (Out and back
    # along one passage, nothing tells which walk drifted: they meet, not the truth.)
    assert np.linalg.norm(b[:, 1:4] - a[::-1, 1:4], axis=1).max() < 0.1


def test_a_map_cut_off_midway_is_not_taken_as_done(tmp_path, monkeypatch):
    """process.sh takes a map.pcd as done, so it comes after all that goes with it."""
    import recordings
    from test_recordings import bag
    bag(tmp_path / 's1' / 'bag')
    session = tmp_path / 's1_glim'
    write_dump(session / 'dump', [5.0], [turn(0, CAVE.centre[500])], 1000.0, 0)

    def cut_off(*_):
        raise KeyboardInterrupt
    monkeypatch.setattr(recordings, 'write_links', cut_off)
    with pytest.raises(KeyboardInterrupt):
        glim.export([session / 'dump'], session)
    assert [p.name for p in session.iterdir()] == ['dump']


def test_a_map_names_the_recordings_it_was_made_from(tmp_path):
    """Where process.sh puts them: one session mapped beside its bag in <session>_glim, one
    mapped in its own folder."""
    import json
    from test_recordings import START, bag
    bag(tmp_path / 's1' / 'bag')
    bag(tmp_path / 's2' / 'bag', START + 1)
    arcs = np.arange(5.0, 21.0, STEP)
    poses = [turn(0, CAVE.centre[int(round(s / CAVE.ds))]) for s in arcs]
    write_dump(tmp_path / 's1_glim' / 'dump', arcs, poses, 1000.0, 0)
    write_dump(tmp_path / 's2' / 'dump', arcs[::-1], poses[::-1], 5000.0, 100)  # back out

    glim.export([tmp_path / 's1_glim' / 'dump', tmp_path / 's2' / 'dump'], tmp_path / 'out')

    links = json.loads((tmp_path / 'out' / 'recordings.json').read_text())
    assert links == {'recordings': [str(START), str(START + 1)]}
