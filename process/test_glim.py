"""Tests for GLIM's side of process.sh: the lidar's own messages, GLIM's settings, and closing
loops and joining sessions in its results (glim.py). Run: scripts/test.sh -k glim"""

import json
import sys
from pathlib import Path

import numpy as np
import pytest

import glim

EDIT = Path(__file__).resolve().parent.parent / 'edit'
sys.path[:0] = [str(EDIT), str(EDIT / 'tests')]
import cloudio  # noqa: E402
from synthetic import Cave, turn  # noqa: E402

CAVE = Cave(1)
STEP = 5.0  # m of passage between submaps


# A livox_ros_driver2/CustomMsg as rclpy serialized it: frame "ab" (so its strings need padding), 3
# points 10 ns apart at x = 0, 1.5, 3, y = -2, z = 3, reflectivity 9, tag 0x10, line 3.
CUSTOM_MSG = bytes.fromhex(
    '0001000007000000000000000300000061620079141a99be1c0000000300000005000000'
    '030000000000000000000000000000c000004040091003000a0000000000c03f000000c0'
    '00004040091003001400000000004040000000c000004040091003')


def pose(s):
    """Where a submap at arc length s goes: its frame is the cave's, at the passage's centre."""
    return turn(0, CAVE.centre[CAVE.index(s)])


def write_dump(dump, arcs, poses, t0, seed):
    """A GLIM dump: a submap at each arc length (its walls from 3 m behind to 5 m ahead, in a
    frame at the passage centre), GLIM's guess at its pose, and one pose a submap in the path."""
    rows = []
    for k, (s, T) in enumerate(zip(arcs, poses)):
        folder = dump / f'{k:06d}'
        folder.mkdir(parents=True)
        walls = CAVE.sample(max(0.0, s - 3), min(CAVE.length, s + 5), 800, seed=seed + k)
        (walls - pose(s)[:3, 3]).astype('<f4').tofile(folder / 'points_compact.bin')
        np.full(len(walls), k, '<f4').tofile(folder / 'intensities_compact.bin')
        stamp = t0 + 10 * k
        matrix = '\n'.join(' '.join(f'{v:.9f}' for v in row) for row in T)
        (folder / 'data.txt').write_text(f'id: {k}\nT_world_origin:\n{matrix}\n'
                                         f'frame_0\nstamp: {stamp:.6f}\n')
        rows.append([stamp, *T[:3, 3], *glim._quat(T[:3, :3])])
    np.savetxt(dump / 'traj_lidar.txt', rows)


def test_a_livox_message_is_read_from_its_bytes():
    timebase, frame, points = glim.read_custom_msg(CUSTOM_MSG)
    assert timebase == 123_456_789_012 and frame == 'ab'
    assert points['offset_time'].tolist() == [0, 10, 20]
    assert points['x'].tolist() == [0, 1.5, 3]
    assert set(points['y']) == {-2} and set(points['z']) == {3}
    assert set(points['reflectivity']) == {9} and set(points['tag']) == {0x10}


def test_our_settings_go_over_glims_own(tmp_path):
    """GLIM's files have comments, which JSON hasn't; a setting of ours it doesn't have (renamed
    in a new version, say) is an error, as GLIM would ignore it."""
    ours = json.loads((Path(glim.__file__).parent / 'glim_mid360s.json').read_text())
    del ours['//']
    installed, out = tmp_path / 'installed', tmp_path / 'out'
    installed.mkdir()
    for name, sections in ours.items():
        own = {section: {**dict.fromkeys(values), 'url': 'http://a//b'}
               for section, values in sections.items()}
        (installed / name).write_text('/* GLIM\n */ ' + json.dumps(own, indent=1) + ' // end\n')
    (installed / 'config_viewer.json').write_text('{"viewer": {"size": 1 /* px */}}')
    glim.config(out, installed)
    written = {p.name: json.loads(p.read_text()) for p in out.iterdir()}
    assert written.pop('config_viewer.json') == {'viewer': {'size': 1}}
    assert written == {name: {section: {**values, 'url': 'http://a//b'}
                              for section, values in sections.items()}
                       for name, sections in ours.items()}

    (installed / 'config_ros.json').write_text('{"glim_ros": {"imu_topic": ""}}')
    with pytest.raises(SystemExit, match='config_ros.json glim_ros/points_topic'):
        glim.config(out, installed)


def test_a_drifting_session_is_joined_where_the_last_ended_and_bent_onto_it(tmp_path):
    arcs = np.arange(5.0, 41.0, STEP)
    truth = [pose(s) for s in arcs]
    write_dump(tmp_path / 'a', arcs, truth, 1000.0, 0)
    # b walks back out from where a ended, in its own frame, its heading and position drifting.
    back = arcs[::-1]
    frame = turn(100, (7.0, -3.0, 0.5))
    drifted = [frame @ turn(0.7 * k, (0.12 * k, 0, 0)) @ np.linalg.inv(truth[-1])
               @ pose(s) for k, s in enumerate(back)]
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

    # Each point says which session and when: each submap's have its number for intensity.
    points = cloudio.read_cloud(str(tmp_path / 'out' / 'map.pcd'))
    first = points.source == 0
    assert np.allclose(points.times[first], 10 * points.intensity[first])
    assert np.allclose(points.times[~first], a[-1, 0] + 10 * points.intensity[~first])
    assert set(points.intensity[first]) == set(points.intensity[~first]) == set(range(len(arcs)))


def test_a_map_cut_off_midway_is_not_taken_as_done(tmp_path, monkeypatch):
    """process.sh takes a map.pcd as done, so it comes after all that goes with it."""
    import recordings
    from test_recordings import bag
    bag(tmp_path / 's1' / 'bag')
    session = tmp_path / 's1_glim'
    write_dump(session / 'dump', [5.0], [pose(5.0)], 1000.0, 0)

    def cut_off(*_):
        raise KeyboardInterrupt
    monkeypatch.setattr(recordings, 'write_links', cut_off)
    with pytest.raises(KeyboardInterrupt):
        glim.export([session / 'dump'], session)
    assert [p.name for p in session.iterdir()] == ['dump']


def test_a_map_names_the_recordings_it_was_made_from(tmp_path):
    """Where process.sh puts them: one session mapped beside its bag in <session>_glim, one
    mapped in its own folder."""
    from test_recordings import START, bag
    bag(tmp_path / 's1' / 'bag')
    bag(tmp_path / 's2' / 'bag', START + 1)
    arcs = np.arange(5.0, 21.0, STEP)
    poses = [pose(s) for s in arcs]
    write_dump(tmp_path / 's1_glim' / 'dump', arcs, poses, 1000.0, 0)
    write_dump(tmp_path / 's2' / 'dump', arcs[::-1], poses[::-1], 5000.0, 100)  # back out

    glim.export([tmp_path / 's1_glim' / 'dump', tmp_path / 's2' / 'dump'], tmp_path / 'out')

    links = json.loads((tmp_path / 'out' / 'recordings.json').read_text())
    assert links == {'recordings': [str(START), str(START + 1)]}
