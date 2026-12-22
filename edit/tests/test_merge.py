"""Tests for the scan merge. Run: scripts/test.sh -k merge"""

import json
import os
import shutil

import numpy as np
import pytest

import cloudio
import main
import merge
from synthetic import (Cave, apply, pose_error, random_transform, room, walk, write_pcd,
                       write_session)

CAVE = Cave(1)
ROOM_A = room([5, 4, 2.6], [([1, 1, 0], [2, 1.6, 0.8]), ([3.5, 0.2, 0], [4.8, 1, 1.9])], 1)
ROOM_B = room([6, 3.5, 2.5], [([0.5, 2, 0], [1.5, 3.4, 0.75]), ([4, 2, 0], [5, 2.6, 1.2])], 2)


def moved(points, path, rng):
    """Write points moved by a random transform, as another SLAM session would have them."""
    T = random_transform(rng)
    write_pcd(path, apply(T, points), rng.uniform(0, 100, len(points)).astype(np.float32))
    return T


@pytest.fixture(scope='module')
def pieces(tmp_path_factory):
    """Three pieces of one cave: a and b overlap 10 m, b and c 10 m; a and c not at all."""
    d = tmp_path_factory.mktemp('pieces')
    rng = np.random.default_rng(3)
    out = {}
    for name, (start, end), seed in (('a', (0, 30), 1), ('b', (20, 50), 2), ('c', (40, 70), 3)):
        path = str(d / f'{name}.pcd')
        out[name] = (path, moved(CAVE.sample(start, end, seed=seed), path, rng))
    return out


def test_thin_keeps_one_point_per_cell():
    xyz = np.array([[0.001, 0, 0], [0.009, 0.005, 0], [0.011, 0, 0], [5, 5, 5]])
    assert cloudio.thin(xyz, 0.01).tolist() == [0, 2, 3]
    assert cloudio.thin(xyz, 0).tolist() == [0, 1, 2, 3]


def test_pcd_and_ply_round_trip(tmp_path):
    rng = np.random.default_rng(0)
    xyz = rng.uniform(-50, 50, (1000, 3))
    intensity = rng.uniform(0, 200, 1000).astype(np.float32)
    source = rng.integers(0, 3, 1000).astype(np.uint8)
    for writer, name in ((cloudio.write_pcd, 'm.pcd'), (cloudio.write_ply, 'm.ply')):
        path = str(tmp_path / name)
        writer(path, xyz, intensity, source)
        back = cloudio.read_cloud(path)
        assert np.allclose(back.xyz, xyz, atol=1e-4)
        assert np.allclose(back.intensity, intensity) and np.array_equal(back.source, source)


@pytest.mark.slow
def test_merge_recovers_the_true_poses(pieces):
    # Given in an order where c can only be placed once b is: c overlaps only b.
    order = ['c', 'a', 'b']
    result = merge.merge([pieces[n][0] for n in order])
    assert [s.label for s in result.scans] == ['c.pcd', 'a.pcd', 'b.pcd']
    T_c = pieces['c'][1]
    for name, T_est in zip(order, result.transforms):
        # File coordinates of `name` -> file coordinates of c (the output frame).
        T_true = T_c @ np.linalg.inv(pieces[name][1])
        rot, shift = pose_error(T_est, T_true)
        assert rot < 0.3 and shift < 0.05, (name, rot, shift)
    assert len(result.xyz) == sum(len(s.xyz) for s in result.scans)
    assert set(np.unique(result.source)) == {0, 1, 2}


@pytest.mark.slow
def test_a_different_cave_is_refused(pieces, tmp_path):
    other = str(tmp_path / 'other.pcd')
    moved(Cave(2).sample(0, 30, seed=4), other, np.random.default_rng(4))
    with pytest.raises(merge.MergeError, match="other.pcd doesn't fit onto"):
        merge.merge([pieces['a'][0], other])


@pytest.mark.slow
def test_pieces_that_dont_overlap_are_refused(tmp_path):
    rng = np.random.default_rng(5)
    near, far = str(tmp_path / 'near.pcd'), str(tmp_path / 'far.pcd')
    moved(CAVE.sample(0, 30, seed=1), near, rng)
    moved(CAVE.sample(36, 66, seed=2), far, rng)  # 6 m of passage between them
    with pytest.raises(merge.MergeError, match="doesn't fit onto"):
        merge.merge([near, far])


@pytest.mark.slow
def test_different_rooms_are_refused(tmp_path):
    # Box rooms line up at a corner and agree there; only the free-space check catches it.
    rng = np.random.default_rng(6)
    a, b = str(tmp_path / 'room_a.pcd'), str(tmp_path / 'room_b.pcd')
    moved(ROOM_A, a, rng)
    moved(ROOM_B, b, rng)
    with pytest.raises(merge.MergeError):
        merge.merge([a, b])


@pytest.mark.slow
def test_the_same_room_twice_merges(tmp_path):
    rng = np.random.default_rng(7)
    a, b = str(tmp_path / 'first.pcd'), str(tmp_path / 'second.pcd')
    second = room([5, 4, 2.6], [([1, 1, 0], [2, 1.6, 0.8]), ([3.5, 0.2, 0], [4.8, 1, 1.9])], 8)
    T_a = moved(ROOM_A, a, rng)
    T_b = moved(second, b, rng)
    result = merge.merge([a, b])
    rot, shift = pose_error(result.transforms[1], T_a @ np.linalg.inv(T_b))
    assert rot < 0.5 and shift < 0.05, (rot, shift)


@pytest.mark.slow
def test_bad_files_are_named(tmp_path):
    good = str(tmp_path / 'good.pcd')
    write_pcd(good, CAVE.sample(0, 5, seed=1))
    cases = {'empty.pcd': b'', 'junk.pcd': b'this is not a point cloud\n' * 20,
             'notes.txt': b'hello'}
    for name, content in cases.items():
        path = tmp_path / name
        path.write_bytes(content)
        with pytest.raises(merge.MergeError, match=name.replace('.', r'\.')):
            merge.merge([good, str(path)])
    with pytest.raises(merge.MergeError, match='missing.pcd'):
        merge.merge([good, str(tmp_path / 'missing.pcd')])


@pytest.mark.slow
def test_the_same_file_twice_is_left_out(pieces, tmp_path):
    copy = str(tmp_path / 'copy.pcd')
    shutil.copy(pieces['a'][0], copy)
    result = merge.merge([pieces['a'][0], copy])
    assert len(result.scans) == 1
    assert 'same file' in result.warnings[0]


@pytest.mark.slow
def test_command_line_writes_outputs_and_wont_overwrite(pieces, tmp_path):
    out = str(tmp_path / 'merged')
    assert main.main([pieces['a'][0], pieces['b'][0], '-o', out]) == 0
    for name in ('merged.pcd', 'merged.ply', 'report.json'):
        assert os.path.getsize(os.path.join(out, name)) > 0
    report = json.load(open(os.path.join(out, 'report.json')))
    assert [f['label'] for f in report['files']] == ['a.pcd', 'b.pcd']
    merged = cloudio.read_cloud(os.path.join(out, 'merged.pcd'))
    assert len(merged.xyz) == report['points'] and merged.intensity.max() > 0
    with pytest.raises(SystemExit):
        main.main([pieces['a'][0], pieces['b'][0], '-o', out])


@pytest.mark.slow
def test_command_line_fails_cleanly(pieces, tmp_path):
    other = str(tmp_path / 'other.pcd')
    moved(Cave(2).sample(0, 30, seed=4), other, np.random.default_rng(8))
    out = str(tmp_path / 'merged')
    assert main.main([pieces['a'][0], other, '-o', out]) == 1
    assert not os.path.exists(out)


def test_a_disk_error_is_explained(tmp_path, capsys):
    """A folder that can't be written to (or a full disk) is told as such, not as a traceback."""
    scan, copy = str(tmp_path / 'scan.pcd'), str(tmp_path / 'copy.pcd')
    write_pcd(scan, CAVE.sample(0, 1))
    shutil.copy(scan, copy)
    full = tmp_path / 'full'
    full.mkdir(mode=0o500)
    assert main.main(['--json', scan, '--view-cache', f'{full}/view']) == 1
    error = json.loads(capsys.readouterr().out.splitlines()[-1])['error']
    assert 'Permission denied' in error
    assert main.main([scan, copy, '--view-cache', f'{full}/view']) == 1
    assert 'Permission denied' in capsys.readouterr().err


@pytest.mark.slow
def test_a_merged_map_can_be_merged_again(pieces, tmp_path):
    out = str(tmp_path / 'ab')
    assert main.main([pieces['a'][0], pieces['b'][0], '-o', out]) == 0
    result = merge.merge([os.path.join(out, 'merged.pcd'), pieces['c'][0]])
    T_true = pieces['a'][1] @ np.linalg.inv(pieces['c'][1])  # merged.pcd is in a's frame
    rot, shift = pose_error(result.transforms[1], T_true)
    assert rot < 0.3 and shift < 0.05, (rot, shift)


def test_labels_tell_repeated_names_apart():
    assert main.labels_for(['/x/s1/map.pcd', '/x/s2/map.pcd', '/y/b.pcd']) == \
        ['s1/map.pcd', 's2/map.pcd', 'b.pcd']
    # The same session's map dropped three times: numbered, none the same.
    assert main.labels_for(['/a/trip/map.pcd', '/b/trip/map.pcd', '/c/trip/map.pcd']) == \
        ['trip/map.pcd (1)', 'trip/map.pcd (2)', 'trip/map.pcd (3)']


def test_coverage_tells_a_patch_on_a_wall_from_the_same_surface():
    rng = np.random.default_rng(9)

    def tube():  # a 2 m radius passage, 6 m long
        s, theta = rng.uniform(0, 6, 20000), rng.uniform(0, 2 * np.pi, 20000)
        return np.stack([s, 2 * np.cos(theta), 2 * np.sin(theta)], 1)

    flat = np.stack([rng.uniform(2, 3, 600), rng.uniform(-0.5, 0.5, 600), np.full(600, -2.0)], 1)
    v = 0.1
    down = {k: merge._features(cloudio.cloud(p), v)[0] for k, p in
            (('tube', tube()), ('flat', flat), ('again', tube()))}
    eye = np.eye(4)
    assert merge.coverage(down['again'], down['tube'], eye, v) > 0.9
    # The flat patch touches the floor of the tube, but the curving walls nearby have no match.
    assert merge.coverage(down['flat'], down['tube'], eye, v) < merge.MIN_COVERAGE


@pytest.mark.slow
def test_a_small_room_is_not_laid_on_a_cave_wall(pieces, tmp_path):
    desk = str(tmp_path / 'desk.pcd')
    moved(room([3, 2, 1.8], [([0.2, 0.2, 0], [1.4, 0.9, 0.75])], 10, n=15000), desk,
          np.random.default_rng(10))
    with pytest.raises(merge.MergeError):
        merge.merge([desk, pieces['a'][0]])


@pytest.mark.slow
def test_a_session_started_where_the_last_ended_is_placed_there(tmp_path):
    # b walks back along a, from where a ended, in its own frame: turned and shifted, up shared.
    a_pts, a_t, a_pt, a_xyz = walk(CAVE, 0, 30, seed=1)
    b_pts, b_t, b_pt, b_xyz = walk(CAVE, 0, 30, seed=2)
    duration = b_pt[-1] + 0.3
    T = np.eye(4)
    c, s = np.cos(np.radians(130)), np.sin(np.radians(130))
    T[:2, :2] = [[c, -s], [s, c]]
    T[:3, 3] = [12.0, -7.0, 0.4]
    for name, args in (('a', (a_pts, a_t, a_pt, a_xyz)),
                       ('b', (apply(T, b_pts), duration - b_t, (duration - b_pt)[::-1],
                              apply(T, b_xyz)[::-1]))):
        os.makedirs(tmp_path / name)
        write_session(str(tmp_path / name), *args)
    result = merge.merge([str(tmp_path / 'a/map.pcd'), str(tmp_path / 'b/map.pcd')])
    assert [s.fit.proposal for s in result.scans if s.fit] == ['hand-over']
    rot, shift = pose_error(result.transforms[1], np.linalg.inv(T))
    assert rot < 0.3 and shift < 0.05, (rot, shift)
