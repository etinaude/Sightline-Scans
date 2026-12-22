"""Tests for the Finish tools: trimming, walls, saving, and their part of the web interface.
Run: scripts/test.sh"""

import json
import os

import numpy as np
import pytest

import cloudio
import finish
import viewdata
import serving
from synthetic import Cave, room, strays, write_pcd

CAVE = Cave(7, length=24)


def passage(length=20, per_m=12000, seed=1):
    """A dense, 2 cm thinned stretch of CAVE, like a merged map."""
    p = CAVE.sample(1, 1 + length, points_per_m=per_m, noise=0.01, seed=seed)
    return p[cloudio.thin(p, 0.02)]


@pytest.fixture(scope='module')
def wall():
    return passage()


def test_pieces_join_touching_points_only():
    line = np.c_[np.arange(0, 50, 0.01), np.zeros(5000), np.zeros(5000)]   # 50 m, many hops
    far = line[:100] + [0, 1.0, 0]                                         # 1 m to the side
    label = finish.pieces(np.vstack([line, far]), 0.05)
    assert len(set(label[:5000])) == 1
    assert len(set(label[5000:])) == 1
    assert label[0] != label[-1]


# strength: (wall kept, dust caught, streaks caught, blobs this far clear of the wall all caught).
# Blobs touching the wall stay: they could be rock.
TRIM_EXPECT = {'normal': (0.9999, 0.7, 0.5, 0.75), 'strong': (0.9995, 0.85, 0.8, 0.3)}


@pytest.mark.parametrize('strength', sorted(TRIM_EXPECT))
def test_trim_removes_strays_and_keeps_walls(wall, strength):
    kept, dust_caught, streaks_caught, clear = TRIM_EXPECT[strength]
    dust, blobs, streaks = strays(CAVE, wall, 20, seed=5)
    keep, info = finish.trim(np.vstack([wall, dust, blobs, streaks]), strength)
    n, nd, nb = len(wall), len(dust), len(blobs)
    assert np.mean(keep[:n]) >= kept
    assert np.mean(~keep[n:n + nd]) >= dust_caught
    assert np.mean(~keep[n + nd + nb:]) >= streaks_caught
    for i in range(0, nb, 300):
        blob = blobs[i:i + 300]
        if np.sqrt(cloudio.knn(wall, blob, 1)[1].min()) >= clear:
            assert np.mean(~keep[n + nd + i:n + nd + i + 300]) > 0.95
    assert info['kept'] == keep.sum()
    assert info['points'] - info['kept'] == (info['alone'] + info['off_surface']
                                             + info['clump_points'])


def test_trim_strengths_go_in_order(wall):
    junk = np.vstack(strays(CAVE, wall, 20, seed=6))
    xyz = np.vstack([wall, junk])
    removed = [len(xyz) - finish.trim(xyz, s)[1]['kept'] for s in finish.STRENGTHS]
    assert removed == sorted(removed)
    assert removed[0] < removed[-1]


def test_trim_keeps_a_sparse_surface():
    """A floor far from the lidar is sparse; its points are no stray however few they are."""
    rng = np.random.default_rng(2)
    dense = np.c_[rng.uniform(0, 4, 60000), rng.uniform(0, 4, 60000), rng.normal(0, 0.005, 60000)]
    g = np.arange(0, 4, 0.1)
    sparse = np.stack(np.meshgrid(g + 5, g, [0.0]), -1).reshape(-1, 3)    # 10 cm apart
    sparse += rng.normal(0, 0.005, sparse.shape)
    keep, _ = finish.trim(np.vstack([dense, sparse]), 'strong')
    assert np.mean(keep[len(dense):]) > 0.99


def test_trim_bunched_raw_map_like_a_thinned_one(wall):
    """Raw lidar maps bunch points along scan lines; that mustn't look like strays."""
    rng = np.random.default_rng(4)
    bunched = np.repeat(wall, 4, axis=0) + rng.normal(0, 0.002, (4 * len(wall), 3))
    keep, _ = finish.trim(bunched, 'normal')
    assert np.mean(keep) > 0.999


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
def test_walls_face_the_passage_and_fit_it(wall):
    v, tri, info = finish.walls(wall, 'normal')
    inward, err, covered = _facing_and_fit(v, tri, CAVE, 1, 21, info['spacing_m'])
    assert inward > 0.98
    assert err < 0.02
    assert covered > 0.97
    assert info['oriented_by_test'] > 0.9


@pytest.mark.slow
def test_walls_of_a_room_face_into_it():
    size = np.array([5.0, 4.0, 2.6])
    p = room(size, [([1, 1, 0], [2, 1.6, 0.8])], seed=3, n=80000)
    v, tri, _ = finish.walls(p, 'normal')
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
    v, _, _ = finish.walls(p[cloudio.thin(p, 0.02)], 'coarse')
    # Where along the passage each vertex is: none in the middle of the gap.
    along = cloudio.knn(CAVE.centre, v, 1)[0][:, 0] * CAVE.ds
    assert np.any(along < 8) and np.any(along > 11)
    assert not np.any((along > 8.6) & (along < 10.4))


@pytest.fixture(scope='module')
def mapdir(tmp_path_factory, wall):
    d = tmp_path_factory.mktemp('finish')
    junk = np.vstack(strays(CAVE, wall, 20, seed=7))
    xyz = np.vstack([wall, junk])
    source = (np.arange(len(xyz)) % 2).astype(np.uint8)
    intensity = np.random.default_rng(1).uniform(0, 100, len(xyz)).astype(np.float32)
    cloudio.write_pcd(str(d / 'merged.pcd'), xyz, intensity, source)
    viewdata.write(str(d / 'view0'), xyz, intensity, source, ['a.pcd', 'b.pcd'])
    return d


def run(args, capsys):
    code = finish.main(args + ['--json'])
    events = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    return code, events


def test_steps_strays_walls_save(mapdir, capsys):
    d = str(mapdir)
    code, ev = run(['find', f'{d}/merged.pcd', f'{d}/f1', '--what', 'strays', '--view',
                    f'{d}/view0'], capsys)
    assert code == 0
    found = np.fromfile(f'{d}/f1/found.bin', np.uint8)
    whole, _ = cloudio.read_cloud(f'{d}/merged.pcd')
    for i, strength in enumerate(finish.STRENGTHS):
        assert np.array_equal(found >> i & 1 == 0, finish.trim(whole, strength)[0])
    code, ev = run(['drop', f'{d}/merged.pcd', f'{d}/s1', '--found', f'{d}/f1', '--level',
                    'normal', '--base-view', f'{d}/view0'], capsys)
    assert code == 0
    info = ev[-1]['done']
    assert info['strength'] == 'normal' and info['removed'] == np.count_nonzero(found & 2) > 0
    xyz, inten, src = cloudio.read_cloud(f'{d}/s1/points.pcd', with_source=True)
    assert len(xyz) == info['kept'] and set(src.tolist()) == {0, 1} and inten.any()
    view = json.load(open(f'{d}/s1/view.json'))
    assert view['centre'] == json.load(open(f'{d}/view0/view.json'))['centre']
    assert view['total'] == info['kept']

    code, ev = run(['walls', f'{d}/s1/points.pcd', f'{d}/w1', '--detail', 'coarse',
                    '--base-view', f'{d}/view0'], capsys)
    assert code == 0
    w = ev[-1]['done']
    mesh = json.load(open(f'{d}/w1/mesh.json'))
    assert (mesh['vertices'], mesh['triangles']) == (w['vertices'], w['triangles'])
    assert os.path.getsize(f'{d}/w1/mesh.bin') == 14 * w['vertices'] + 12 * w['triangles']

    with open(f'{d}/rep.json', 'w') as f:
        json.dump({'name': 'cave'}, f)
    code, ev = run(['save', f'{d}/s1/points.pcd', f'{d}/final', '--name', 'cave',
                    '--walls', f'{d}/w1/walls.ply', '--report', f'{d}/rep.json'], capsys)
    assert code == 0
    files = ev[-1]['done']['files']
    assert files == ['cave.pcd', 'cave.ply', 'cave_walls.ply', 'cave_walls.obj', 'report.json']
    saved, _, src = cloudio.read_cloud(f'{d}/final/cave.pcd', with_source=True)
    assert len(saved) == info['kept'] and set(src.tolist()) == {0, 1}
    m = cloudio.o3d().io.read_triangle_mesh(f'{d}/final/cave_walls.ply')
    assert len(m.triangles) == w['triangles'] and m.has_vertex_colors()
    obj = open(f'{d}/final/cave_walls.obj').read().splitlines()
    assert sum(line.startswith('f ') for line in obj) == w['triangles']
    assert sum(line.startswith('v ') for line in obj) == w['vertices']
    assert json.load(open(f'{d}/final/report.json'))['name'] == 'cave'

    # The folder is taken now; and a failed save leaves nothing behind.
    code, ev = run(['save', f'{d}/s1/points.pcd', f'{d}/final', '--name', 'cave'], capsys)
    assert code == 1 and 'already exists' in ev[-1]['error']
    code, ev = run(['save', f'{d}/missing.pcd', f'{d}/final2', '--name', 'x'], capsys)
    assert code == 1 and 'not found' in ev[-1]['error'] and not os.path.exists(f'{d}/final2')


def test_what_cant_be_done_is_explained(tmp_path, capsys):
    d = str(tmp_path)
    write_pcd(f'{d}/few.pcd', CAVE.sample(1, 1.02))   # 30 points
    code, ev = run(['walls', f'{d}/few.pcd', f'{d}/w', '--base-view', d], capsys)
    assert code == 1 and ev[-1] == {'error': 'Too few points to make walls from'}
    os.makedirs(f'{d}/f')
    np.save(f'{d}/f/found.npy', np.zeros(30, np.uint8))
    with open(f'{d}/f/found.json', 'w') as f:
        json.dump({'what': 'ghosts', 'infos': {}}, f)
    for level in ('0', '256', '1.5', 'strong'):
        code, ev = run(['drop', f'{d}/few.pcd', f'{d}/s', '--found', f'{d}/f', '--level', level,
                        '--base-view', d], capsys)
        assert code == 1 and 'from 1 to 255' in ev[-1]['error']
    for up in ('0,0,0', '0,1', '0,0,up', 'nan,0,1'):
        with pytest.raises(SystemExit):
            finish.main(['save', f'{d}/few.pcd', f'{d}/out', '--name', 'x', '--up', up])
        assert '--up: a direction as X,Y,Z' in capsys.readouterr().err


LEFT_HALF = {'op': 'add', 'matrix': np.eye(4).ravel().tolist(), 'planes': [], 'shades': [0, 1],
             'shown': None, 'polygon': [[-1, -1], [0, -1], [0, 1], [-1, 1]]}


def test_an_outline_takes_only_what_was_shown():
    rng = np.random.default_rng(4)
    xyz = rng.uniform(-0.99, 0.99, (5000, 3)).astype(np.float32)
    shade = rng.integers(0, 256, 5000).astype(np.uint8)
    order = np.arange(5000)

    def chosen(*outlines):
        return finish.inside(xyz, shade, order, outlines)
    left = xyz[:, 0] < 0
    assert np.array_equal(chosen(LEFT_HALF), left)
    # A height slice, an intensity filter and a replay part of the way each leave the rest alone.
    above = {**LEFT_HALF, 'planes': [[0, 0, 1, 0]]}
    assert np.array_equal(chosen(above), left & (xyz[:, 2] >= 0))
    assert np.array_equal(chosen({**LEFT_HALF, 'shades': [0.5, 1]}), left & (shade >= 127.5))
    assert np.array_equal(chosen({**LEFT_HALF, 'shown': 1000}), left & (order < 1000))
    # Taken away again, and turned about.
    assert np.array_equal(chosen(LEFT_HALF, {**above, 'op': 'take'}), left & (xyz[:, 2] < 0))
    invert = {'op': 'invert', 'planes': [], 'shades': [0, 1], 'shown': None}
    assert np.array_equal(chosen(LEFT_HALF, invert), ~left)
    # A shape with a bite out of it.
    bite = {**LEFT_HALF, 'polygon': [[-1, -1], [1, -1], [1, 1], [0, 0], [-1, 1]]}
    assert np.array_equal(chosen(bite), xyz[:, 1] < np.abs(xyz[:, 0]))


def test_level_rotation_is_the_smallest_turn_to_up():
    tilt = np.radians(20)
    up = np.array([np.sin(tilt), 0, np.cos(tilt)])
    r = finish.level_rotation(up)
    assert np.allclose(r @ up, [0, 0, 1])
    assert np.allclose(r @ r.T, np.eye(3)) and np.isclose(np.linalg.det(r), 1)
    assert np.allclose(r @ [0, 1, 0], [0, 1, 0])  # the axis it turns about stays put
    assert np.allclose(finish.level_rotation([0, 0, 1]), np.eye(3))
    assert np.allclose(finish.level_rotation([0, 0, -1]) @ [0, 0, -1], [0, 0, 1])


def test_save_levelled_with_markers(mapdir, capsys):
    """A save with up and markers: the points, walls and markers are turned so up is +z, and the
    report says how."""
    d = str(mapdir)
    tilt = np.radians(15)
    up = [0.0, -np.sin(tilt), np.cos(tilt)]
    with open(f'{d}/markers.json', 'w') as f:
        json.dump([{'name': 'Sump', 'note': 'wet', 'p': up}], f)
    code, ev = run(['save', f'{d}/merged.pcd', f'{d}/lev', '--name', 'cave',
                    '--up', ','.join(map(str, up)), '--markers', f'{d}/markers.json'], capsys)
    assert code == 0
    assert ev[-1]['done']['files'] == ['cave.pcd', 'cave.ply', 'markers.json', 'markers.csv',
                                       'report.json']
    before = cloudio.read_cloud(f'{d}/merged.pcd')[0]
    after = cloudio.read_cloud(f'{d}/lev/cave.pcd')[0]
    rot = finish.level_rotation(up)
    assert np.allclose(after, before @ rot.T, atol=1e-3)
    report = json.load(open(f'{d}/lev/report.json'))
    assert np.allclose(report['levelled']['rotation'], rot)
    assert report['levelled']['from'] == 'points'
    marker = json.load(open(f'{d}/lev/markers.json'))['markers'][0]
    assert marker['name'] == 'Sump' and np.allclose(marker['p'], [0, 0, 1], atol=1e-4)
    assert open(f'{d}/lev/markers.csv').read().splitlines()[1].startswith('Sump,')


def test_save_copies_the_markers_photos(mapdir, capsys):
    """Each marker's photos go in the scan's photos/ folder, named in markers.json and .csv; a
    photo that isn't there stops the save before anything is written."""
    d = str(mapdir)
    os.makedirs(f'{d}/pics', exist_ok=True)
    for n in ('a1.webp', 'b2.jpg'):
        with open(f'{d}/pics/{n}', 'wb') as f:
            f.write(n.encode())
    markers = [{'name': 'Sump', 'note': '', 'p': [0, 0, 0], 'photos': ['a1.webp', 'b2.jpg']},
               {'name': 'Pitch', 'note': '', 'p': [1, 0, 0]},
               {'name': 'Again', 'note': '', 'p': [2, 0, 0], 'photos': ['a1.webp']}]
    with open(f'{d}/pm.json', 'w') as f:
        json.dump(markers, f)
    code, ev = run(['save', f'{d}/merged.pcd', f'{d}/pic', '--name', 'cave', '--markers',
                    f'{d}/pm.json', '--photos', f'{d}/pics'], capsys)
    assert code == 0
    assert ev[-1]['done']['files'][-3:] == ['photos/a1.webp', 'photos/b2.jpg', 'report.json']
    assert sorted(os.listdir(f'{d}/pic/photos')) == ['a1.webp', 'b2.jpg']
    assert open(f'{d}/pic/photos/b2.jpg', 'rb').read() == b'b2.jpg'
    saved = json.load(open(f'{d}/pic/markers.json'))['markers']
    assert [m.get('photos') for m in saved] == [['a1.webp', 'b2.jpg'], None, ['a1.webp']]
    rows = open(f'{d}/pic/markers.csv').read().splitlines()
    assert rows[0] == 'name,x,y,z,note,photos'
    assert rows[1].endswith(',photos/a1.webp;photos/b2.jpg') and rows[2].endswith(',')
    markers[1]['photos'] = ['gone.webp']
    with open(f'{d}/pm.json', 'w') as f:
        json.dump(markers, f)
    code, ev = run(['save', f'{d}/merged.pcd', f'{d}/pic2', '--name', 'cave', '--markers',
                    f'{d}/pm.json', '--photos', f'{d}/pics'], capsys)
    assert code == 1 and 'gone.webp' in ev[-1]['error'] and not os.path.exists(f'{d}/pic2')


class Client:
    def __init__(self, app):
        self.app = app

    def call(self, path, method='GET', json_body=None):
        return serving.decoded(*serving.api(
            self.app, path, method, json_body,
            ctype='application/json' if json_body is not None else None))

    def wait(self, job, timeout=240):
        return serving.wait(lambda: self.call(f'jobs/{job}')[1], ('running',), timeout, 0.3,
                            f'job {job}')


@pytest.fixture
def server(tmp_path):
    with serving.running(tmp_path / 'out') as app:
        yield Client(app), tmp_path / 'out'


def test_interface_finish_flow(server, tmp_path):
    api, out_root = server
    p = CAVE.sample(1, 13, points_per_m=6000, seed=3)
    write_pcd(str(tmp_path / 'one.pcd'), p)
    _, j = api.call('jobs', 'POST')
    job = j['id']
    status, _ = api.call(f'jobs/{job}/find', 'POST', {'what': 'strays'})
    assert status == 409                                      # nothing merged yet
    with open(tmp_path / 'one.pcd', 'rb') as f:
        assert serving.request(api.app, f'/api/jobs/{job}/files/f1', 'PUT', f.read(),
                               {'X-Token': api.app.token, 'X-Label': 'one.pcd'})[0] == 200
    assert api.call(f'jobs/{job}/run', 'POST', {'order': ['f1']})[0] == 200
    s = api.wait(job)
    assert s['state'] == 'done' and len(s['stages']) == 1
    assert api.call(f'jobs/{job}/found.bin')[0] == 404
    assert api.call(f'jobs/{job}/drop', 'POST', {'level': 'normal'})[0] == 409
    assert api.call(f'jobs/{job}/mesh.json')[0] == 404
    assert api.call(f'jobs/{job}/undo', 'POST')[0] == 409
    assert api.call(f'jobs/{job}/find', 'POST', {'what': 'people'})[0] == 400
    assert api.call(f'jobs/{job}/walls', 'POST', {'detail': 'huge'})[0] == 400

    # A scan with no path has no ghosts to find, and says why.
    assert api.call(f'jobs/{job}/find', 'POST', {'what': 'ghosts'})[0] == 200
    s = api.wait(job)
    assert s['state'] == 'failed' and 'path' in s['error'] and len(s['stages']) == 1

    assert api.call(f'jobs/{job}/find', 'POST', {'what': 'strays'})[0] == 200
    s = api.wait(job)
    assert s['state'] == 'done' and len(s['stages']) == 1     # only looked for
    found = np.frombuffer(api.call(f'jobs/{job}/found.bin')[1], np.uint8)
    assert len(found) == api.call(f'jobs/{job}/view.json')[1]['shown']
    assert api.call(f'jobs/{job}/drop', 'POST', {'level': 'max'})[0] == 400
    assert api.call(f'jobs/{job}/drop', 'POST', {'level': 'strong'})[0] == 200
    s = api.wait(job)
    assert s['state'] == 'done' and s['stages'][1]['kind'] == 'strays'
    assert s['stages'][1]['info']['removed'] >= np.count_nonzero(found & 4) > 0
    assert api.call(f'jobs/{job}/found.bin')[0] == 404        # they were the last stage's

    assert api.call(f'jobs/{job}/walls', 'POST', {'detail': 'coarse'})[0] == 200
    s = api.wait(job)
    assert s['state'] == 'done' and s['stages'][1]['walls']
    mesh = api.call(f'jobs/{job}/mesh.json')[1]
    mesh_bin = api.call(f'jobs/{job}/mesh.bin')[1]
    assert len(mesh_bin) == 14 * mesh['vertices'] + 12 * mesh['triangles']

    assert api.call(f'jobs/{job}/undo', 'POST')[0] == 200     # the walls
    _, s = api.call(f'jobs/{job}')
    assert len(s['stages']) == 2 and not s['stages'][1]['walls']
    assert api.call(f'jobs/{job}/undo', 'POST')[0] == 200     # the strays
    _, s = api.call(f'jobs/{job}')
    assert len(s['stages']) == 1

    # Cut at a share of the timeline: with no path, of the points in the order they came.
    assert api.call(f'jobs/{job}/cut', 'POST', {'from': 0.5, 'to': 0.5})[0] == 400
    assert api.call(f'jobs/{job}/cut', 'POST', {'to': 2})[0] == 400
    assert api.call(f'jobs/{job}/cut', 'POST', {})[0] == 400
    assert api.call(f'jobs/{job}/cut', 'POST', {'to': 0.5})[0] == 200
    s = api.wait(job)
    assert s['state'] == 'done' and s['task'] == 'cut' and s['stages'][1]['kind'] == 'cut'
    cut = s['stages'][1]['info']
    assert cut['by'] == 'order' and abs(cut['kept'] - cut['points'] / 2) <= 1

    # Delete what an outline takes in: the left half of clip space, where x is the map's own.
    view = api.call(f'jobs/{job}/view.json')[1]
    half = {**LEFT_HALF, 'matrix': (np.diag([0.01, 0.01, 0.01, 1])).ravel().tolist()}
    assert api.call(f'jobs/{job}/area', 'POST', {'outlines': []})[0] == 400
    assert api.call(f'jobs/{job}/area', 'POST',
                    {'outlines': [{**half, 'matrix': [1, 2]}]})[0] == 400
    assert api.call(f'jobs/{job}/area', 'POST', {'outlines': [half]})[0] == 200
    s = api.wait(job)
    assert s['state'] == 'done' and s['stages'][2]['kind'] == 'area'
    area = s['stages'][2]['info']
    left = api.call(f'jobs/{job}/view.json')[1]
    assert left['min'][0] >= 0 > view['min'][0] and left['total'] == area['kept']

    assert api.call(f'jobs/{job}/save', 'POST', {'name': '../escape'})[0] == 400
    assert api.call(f'jobs/{job}/save', 'POST', {'name': 'cave_1'})[0] == 200
    s = api.wait(job)
    assert s['state'] == 'done' and s['saved']['dir'] == str(out_root / 'cave_1')
    assert sorted(os.listdir(out_root / 'cave_1')) == ['cave_1.pcd', 'cave_1.ply', 'report.json']
    report = json.load(open(out_root / 'cave_1' / 'report.json'))
    assert report['scans'] == ['one.pcd'] and report['trims'] == [] and report['walls'] is None
    assert report['edits'] == [{'kind': 'cut', **cut}, {'kind': 'area', **area}]
    assert report['points'] == area['kept']
    assert api.call(f'jobs/{job}/save', 'POST', {'name': 'cave_1'})[0] == 409
