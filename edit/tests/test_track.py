"""Where the scanner went (track.py): from a processed session's map.path.csv, through the merge, a trim and a
save, to the view. Run: scripts/test.sh -k track"""

import json
import os
import shutil
import warnings as python_warnings

import numpy as np
import pytest

import cloudio
import finish
import main
import merge
import track
import viewdata
from synthetic import Cave, apply, random_transform, walk, write_pcd, write_session

CAVE = Cave(1)


@pytest.fixture(scope='module')
def sessions(tmp_path_factory):
    """Two sessions of one passage, overlapping 10 m: a in the cave's frame, b moved."""
    d = tmp_path_factory.mktemp('sessions')
    out = {}
    T = random_transform(np.random.default_rng(5))
    for name, (start, end), seed, move in (('a', (0, 30), 1, None), ('b', (20, 50), 2, T)):
        points, times, path_t, path_xyz = walk(CAVE, start, end, seed=seed)
        if move is not None:
            points, path_xyz = apply(move, points), apply(move, path_xyz)
        os.makedirs(d / name)
        write_session(str(d / name), points, times, path_t, path_xyz)
        out[name] = {'cloud': str(d / name / 'map.pcd'), 'times': times, 'path_t': path_t,
                     'start': start, 'T': move}
    return out


def test_a_session_has_times_and_a_path(sessions, tmp_path):
    a = sessions['a']
    xyz, _, times = cloudio.read_cloud(a['cloud'], with_time=True)
    assert np.array_equal(times, a['times'].astype(np.float32))
    route = track.read(a['cloud'])
    assert np.allclose(route.time, a['path_t'], atol=1e-4) and set(route.segment) == {0}
    assert np.allclose(route.xyz[0], CAVE.centre[15], atol=1e-3)  # 0.3 s at 0.5 m/s: 0.15 m in
    # Without its path file, the curvature field isn't taken for times.
    shutil.copy(a['cloud'], tmp_path / 'map.pcd')
    assert cloudio.read_cloud(str(tmp_path / 'map.pcd'), with_time=True)[2] is None
    assert track.read(str(tmp_path / 'map.pcd')) is None


def test_path_files(tmp_path):
    cloud = str(tmp_path / 'scan.ply')
    route = track.Path(np.array([0.5, 1.0, 1.5]), np.arange(9.0).reshape(3, 3),
                       np.array([0, 0, 1], np.int32))
    assert track.write(cloud, route) == 'scan.path.csv'
    back = track.read(cloud)
    assert np.allclose(back.time, route.time) and np.allclose(back.xyz, route.xyz)
    assert back.segment.tolist() == [0, 0, 1]

    warnings = []
    with open(tmp_path / 'scan.path.csv', 'w') as f:
        f.write('t,x,y\n1,2,3\n')
    assert track.read(cloud, warnings.append) is None
    assert 'scan.path.csv' in warnings[0] and 'no time, z column' in warnings[0]
    with open(tmp_path / 'scan.path.csv', 'w') as f:
        f.write('time,x,y,z\n1,2,3,oops\n')
    assert track.read(cloud, warnings.append) is None and len(warnings) == 2

    # Cut off by a power cut as FAST-LIO wrote it: an unfinished last line, or zeros after it.
    for tail in ('2,5,6,7.2', '2,5,6,7\n\0\0\0\0'):
        with open(tmp_path / 'scan.path.csv', 'w') as f:
            f.write('time,x,y,z\n1,2,3,4\n' + tail)
        back = track.read(cloud, warnings.append)
        assert len(warnings) == 2 and back.time.tolist() == [1, 2][:1 + tail.endswith('\0')]

    # One with no rows is no path, without a warning (numpy's would show in the editor's log).
    for rows in ('', 'nan,5,6,7\n'):
        with open(tmp_path / 'scan.path.csv', 'w') as f:
            f.write('time,x,y,z\n' + rows)
        with python_warnings.catch_warnings(action='error'):
            assert track.read(cloud, warnings.append) is None and len(warnings) == 2

    # Turned, shifted, delayed, segments renumbered in order.
    rot = np.array([[0, -1, 0], [1, 0, 0], [0, 0, 1.0]])
    moved = route.moved(rot, [10, 0, 0], delay=100, first_segment=4)
    assert np.allclose(moved.xyz[1], [10 - 4, 3, 5]) and np.allclose(moved.time, route.time + 100)
    assert moved.segment.tolist() == [4, 4, 5]


def test_written_clouds_keep_their_times(tmp_path):
    xyz = np.random.default_rng(0).uniform(-1, 1, (50, 3))
    times = np.linspace(0, 9, 50).astype(np.float32)
    times[10:20] = np.nan  # a merged scan without a path
    for name, writer in (('t.pcd', cloudio.write_pcd), ('t.ply', cloudio.write_ply)):
        cloud = str(tmp_path / name)
        writer(cloud, xyz, np.zeros(50, np.float32), np.zeros(50, np.uint8), times)
        assert cloudio.read_cloud(cloud, with_time=True)[2] is None  # no path file yet
        track.write(cloud, track.Path(np.array([0.0]), np.zeros((1, 3)), np.zeros(1, np.int32)))
        back = cloudio.read_cloud(cloud, with_source=True, with_time=True)[3]
        assert np.array_equal(np.isnan(back), np.isnan(times))
        assert np.allclose(back[~np.isnan(back)], times[~np.isnan(times)])
        os.remove(track.file_for(cloud))


def test_timeline_lays_scans_end_to_end():
    """Scans' times and paths after each other, in the order given; one without a path has no
    times (NaN) and takes no time."""
    def scan(n, times, route):
        s = merge.Scan('s', 's', np.zeros((n, 3)), None, '', n)
        s.time, s.route = times, route
        return s
    a = scan(3, np.array([1.0, 2.0, 2.0], np.float32),
             track.Path(np.array([1.0, 2.5]), np.zeros((2, 3)), np.zeros(2, np.int32)))
    b = scan(2, None, None)
    c = scan(2, np.array([0.5, 4.0], np.float32),
             track.Path(np.array([0.5, 3.0]), np.ones((2, 3)), np.array([2, 7], np.int32)))
    shift = np.eye(4)
    shift[:3, 3] = [0, 0, 10]
    times, route = merge.timeline([a, b, c], [np.eye(4), np.eye(4), shift])
    assert np.array_equal(times[:3], [1, 2, 2]) and np.isnan(times[3:5]).all()
    assert np.allclose(times[5:], [3.0, 6.5])  # after a's end: its path ended at 2.5
    assert np.allclose(route.time, [1, 2.5, 3.0, 5.5])
    assert route.segment.tolist() == [0, 0, 1, 2] and np.allclose(route.xyz[2], [1, 1, 11])
    assert merge.timeline([b], [np.eye(4)]) == (None, None)


@pytest.mark.slow
def test_merge_brings_the_paths(sessions, tmp_path):
    a, b = sessions['a'], sessions['b']
    result = merge.merge([a['cloud'], b['cloud']], ['a', 'b'])
    na = int(np.sum(result.source == 0))
    assert np.all(np.diff(result.time[:na]) >= 0) and result.time[:na].max() < 60
    end_a = result.path.time[result.path.segment == 0].max()
    assert np.isclose(end_a, a['path_t'][-1], atol=1e-3)
    assert result.time[na:].min() > end_a - 1e-3  # b after a
    # b's path, put back into a's frame (the cave's) by the fit: the passage's centre line.
    pb = result.path.xyz[result.path.segment == 1]
    truth = CAVE.centre[np.round((20 + 0.5 * b['path_t']) / CAVE.ds).astype(int)]
    err = np.linalg.norm(pb - truth, axis=1)
    assert np.median(err) < 0.05 and err.max() < 0.15, (np.median(err), err.max())

    main.write_outputs(str(tmp_path), result, merge.Options())
    merged = str(tmp_path / 'merged.pcd')
    xyz, _, src, times = cloudio.read_cloud(merged, with_source=True, with_time=True)
    assert np.allclose(times, result.time) and len(xyz) == len(result.xyz)
    assert len(track.read(merged)) == len(result.path)


def test_the_view_has_the_path(sessions):
    a = sessions['a']
    xyz, inten, times = cloudio.read_cloud(a['cloud'], with_time=True)
    route = track.read(a['cloud'])
    header, data = viewdata.build(xyz, inten, None, ['map.pcd'], max_points=20_000, time=times,
                                  path=route)
    p = header['path']
    assert p['offset'] % 4 == 0 and p['breaks'] == []
    assert len(data) == p['offset'] + 20 * p['count']
    k = p['count']
    rows = np.frombuffer(data, '<f4', 3 * k, p['offset']).reshape(k, 3)
    t = np.frombuffer(data, '<f4', k, p['offset'] + 12 * k)
    counts = np.frombuffer(data, '<u4', k, p['offset'] + 16 * k)
    # Thinned to one row per 10 cm walked (0.5 m/s: every 0.2-0.3 s), with the first and last.
    assert len(route) // 4 < k < len(route) // 1.5
    assert np.isclose(t[0], route.time[0]) and np.isclose(t[-1], route.time[-1])
    assert np.allclose(rows[0] + header['centre'], route.xyz[0], atol=1e-3)
    # How many of the points shown had been scanned at each row: all of them by the end.
    assert np.all(np.diff(counts.astype(int)) >= 0) and counts[-1] == header['shown'] == 20_000
    assert 0 < counts[0] < counts[len(counts) // 2] < 20_000
    # Without times there's no path.
    assert viewdata.build(xyz, inten, None, ['x'], path=route)[0]['path'] is None


def test_filled_times():
    t = np.array([np.nan, 1, np.nan, np.nan, 3, np.nan], np.float32)
    assert track.filled(t).tolist() == [-np.inf, 1, 1, 1, 3, 3]


def test_a_clean_up_and_level_keep_the_path(sessions, tmp_path, capsys):
    a = sessions['a']
    d = str(tmp_path)
    xyz, inten, times = cloudio.read_cloud(a['cloud'], with_time=True)
    viewdata.write(f'{d}/view0', xyz, inten, None, ['map.pcd'])

    def run(args):
        code = finish.main(args + ['--json'])
        events = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
        assert code == 0, events[-1]
        return events[-1]['done']
    run(['find', a['cloud'], f'{d}/f1', '--what', 'strays', '--view', f'{d}/view0'])
    run(['drop', a['cloud'], f'{d}/s1', '--found', f'{d}/f1', '--level', 'light',
         '--base-view', f'{d}/view0'])
    kept, _, _, kept_times = cloudio.read_cloud(f'{d}/s1/points.pcd', with_source=True,
                                                with_time=True)
    assert len(kept_times) == len(kept) and np.all(np.diff(kept_times) >= 0)
    assert len(track.read(f'{d}/s1/points.pcd')) == len(track.read(a['cloud']))
    assert json.load(open(f'{d}/s1/view.json'))['path']['count'] > 0

    tilt = np.radians(10)
    up = [np.sin(tilt), 0.0, np.cos(tilt)]
    done = run(['save', f'{d}/s1/points.pcd', f'{d}/final', '--name', 'cave',
                '--up', ','.join(map(str, up))])
    assert done['files'] == ['cave.pcd', 'cave.ply', 'cave.path.csv', 'report.json']
    rot = finish.level_rotation(up)
    saved = track.read(f'{d}/final/cave.pcd')
    assert np.allclose(saved.xyz, track.read(a['cloud']).xyz @ rot.T, atol=1e-3)
    assert cloudio.read_cloud(f'{d}/final/cave.ply', with_time=True)[2] is not None


def test_a_cut_keeps_a_stretch_of_time_and_its_path(sessions, tmp_path, capsys):
    a = sessions['a']
    d = str(tmp_path)
    xyz, inten, _ = cloudio.read_cloud(a['cloud'], with_time=True)
    viewdata.write(f'{d}/view0', xyz, inten, None, ['map.pcd'])
    route = track.read(a['cloud'])
    t0, t1 = route.time.min(), route.time.max()
    for name, args, lo, hi in (('end', ['--to', '0.75'], t0, t0 + 0.75 * (t1 - t0)),
                               ('start', ['--from', '0.25'], t0 + 0.25 * (t1 - t0), t1)):
        code = finish.main(['cut', a['cloud'], f'{d}/{name}', '--base-view', f'{d}/view0',
                            '--json'] + args)
        info = json.loads(capsys.readouterr().out.splitlines()[-1])['done']
        assert code == 0 and info['by'] == 'time'
        _, _, _, times = cloudio.read_cloud(f'{d}/{name}/points.pcd', with_source=True,
                                            with_time=True)
        slack = track.TIME_SLACK + 1e-4
        assert len(times) == info['kept'] and times.min() >= lo - slack
        assert times.max() <= hi + slack
        # About a quarter of the walk goes, and the path with it.
        assert 0.15 < info['removed'] / info['points'] < 0.35
        kept = track.read(f'{d}/{name}/points.pcd')
        assert kept.time.min() >= lo - slack and kept.time.max() <= hi + slack
        assert json.load(open(f'{d}/{name}/view.json'))['path']['count'] > 0
    assert info['from_s'] == round(0.25 * (t1 - t0), 1) and info['to_s'] is None


def test_a_cut_at_both_ends_keeps_the_middle(sessions, tmp_path):
    a = sessions['a']
    d = str(tmp_path)
    xyz, inten = cloudio.read_cloud(a['cloud'])
    viewdata.write(f'{d}/view0', xyz, inten, None, ['map.pcd'])
    assert finish.main(['cut', a['cloud'], f'{d}/mid', '--from', '0.25', '--to', '0.5',
                        '--base-view', f'{d}/view0']) == 0
    route = track.read(a['cloud'])
    t0, length = route.time.min(), np.ptp(route.time)
    lo, hi = t0 + 0.25 * length - 0.01, t0 + 0.5 * length + 0.01
    kept, _, times = cloudio.read_cloud(f'{d}/mid/points.pcd', with_time=True)
    assert len(kept) == np.count_nonzero((a['times'] >= lo) & (a['times'] <= hi)) > 0
    assert times.min() >= lo and times.max() <= hi
    kept_route = track.read(f'{d}/mid/points.pcd')
    assert len(kept_route) == np.count_nonzero((route.time >= lo) & (route.time <= hi)) > 0


def test_a_cut_to_where_the_path_has_no_rows_leaves_none(tmp_path):
    """Not the path of the parts cut away."""
    d = str(tmp_path)
    xyz = CAVE.sample(0, 3)
    none = np.zeros(len(xyz), np.uint8)
    cloudio.write_pcd(f'{d}/map.pcd', xyz, none, none, np.linspace(0, 100, len(xyz)))
    track.write(f'{d}/map.pcd', track.Path(np.array([0.0, 100.0]), xyz[[0, -1]],
                                           np.zeros(2, np.int32)))
    viewdata.write(f'{d}/view0', xyz, None, None, ['map.pcd'])
    assert finish.main(['cut', f'{d}/map.pcd', f'{d}/mid', '--from', '0.4', '--to', '0.6',
                        '--base-view', f'{d}/view0']) == 0
    assert not track.has_path(f'{d}/mid/points.pcd')
    with open(f'{d}/mid/view.json') as f:
        assert json.load(f)['path'] is None


def test_a_cloud_without_a_path_is_as_before(tmp_path):
    cloud = str(tmp_path / 'plain.pcd')
    write_pcd(cloud, CAVE.sample(0, 3))
    assert cloudio.read_cloud(cloud, with_time=True)[2] is None
    scans = merge.load([cloud], ['plain'], merge.Options())
    assert scans[0].route is None and scans[0].time is None
