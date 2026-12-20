"""Tests for publishing: publish.py's two copies of a scan, and the server routes that make and
serve them without writing in out_root.
Run: scripts/test.sh -k publish"""

import argparse
import base64
import gzip
import hashlib
import io
import json
import os
import subprocess
import sys

import numpy as np

import cloudio
import finish
import library
import progress
import publish
import server
from serving import api, wait
from test_library import listing, scans, site  # noqa: F401 (fixtures)

HERE = os.path.dirname(os.path.abspath(__file__))


def tunnel(n, seed=0, offset=(1000.0, 2000.0, 300.0), scans=3):
    """n points on the wall of a rough 30 m tunnel, far from the origin like a real map, with
    fractional intensities and the scan each came from."""
    rng = np.random.default_rng(seed)
    s, theta = rng.uniform(0, 30, n), rng.uniform(0, 2 * np.pi, n)
    r = 2 + 0.2 * np.sin(3 * theta) * np.cos(s) + rng.normal(scale=0.005, size=n)
    xyz = np.column_stack([s, r * np.cos(theta), r * np.sin(theta)]) + offset
    intensity = rng.uniform(0, 154, n).astype(np.float32)
    source = np.minimum(s // (30 / scans), scans - 1).astype(np.uint8)
    return xyz, intensity, source


def prepare(tmp_path, xyz, intensity, source, labels=None, walls=None, spacing=5, name='cave'):
    """publish.py prepare on a PCD of these points; (out folder, the points as read back)."""
    cloud = str(tmp_path / 'in.pcd')
    cloudio.write_pcd(cloud, xyz, intensity, source)
    out = str(tmp_path / 'out')
    args = argparse.Namespace(cloud=cloud, out=out, walls=walls, label=labels, spacing=spacing,
                              name=name)
    publish.run_prepare(args, progress.quiet)
    return out, cloudio.read_cloud(cloud, with_source=True)


def read_small(path):
    """small.laz, checked to be the small copy's format: (las, xyz)."""
    import laspy
    las = laspy.read(path)
    assert str(las.header.version) == '1.4' and las.header.point_format.id == 6
    assert np.all(las.header.scales == 0.001)
    assert list(las.point_format.extra_dimension_names) == []  # no intensity_f
    return las, np.column_stack([las.x, las.y, las.z])


def test_raw_laz_keeps_every_point(tmp_path):
    import laspy
    xyz, intensity, source = tunnel(20_000)
    out, (xyz, intensity, source) = prepare(tmp_path, xyz, intensity, source,
                                            labels=['a', 'b', 'c'], name='Big room')
    las = laspy.read(os.path.join(out, 'raw.laz'))
    assert str(las.header.version) == '1.4' and las.header.point_format.id == 6
    assert las.header.point_count == len(xyz)
    assert np.all(las.header.scales == 0.0001)
    assert np.all(las.header.offsets <= xyz.min(0)) and np.all(las.header.offsets > xyz.min(0) - 1)
    got = np.column_stack([las.x, las.y, las.z])
    assert np.abs(got - xyz).max() < 1e-4  # 0.1 mm
    assert np.array_equal(np.asarray(las.point_source_id), source)
    assert np.array_equal(np.asarray(las.intensity_f), intensity)  # exactly
    assert np.array_equal(np.asarray(las.intensity), np.round(intensity).astype(np.uint16))
    vlr = next(v for v in las.header.vlrs if v.user_id == 'cave-mapping' and v.record_id == 1)
    assert json.loads(vlr.record_data.decode('utf-8')) == {'name': 'Big room',
                                                           'labels': ['a', 'b', 'c']}


def test_raw_laz_without_intensity_or_source(tmp_path):
    import laspy
    xyz = tunnel(2000)[0]
    cloud = str(tmp_path / 'plain.ply')
    o3d = cloudio.o3d()
    o3d.io.write_point_cloud(cloud, o3d.geometry.PointCloud(o3d.utility.Vector3dVector(xyz)))
    args = argparse.Namespace(cloud=cloud, out=str(tmp_path / 'out'), walls=None, label=None,
                              spacing=1, name=None)
    publish.run_prepare(args, progress.quiet)
    las = laspy.read(str(tmp_path / 'out' / 'raw.laz'))
    assert np.all(np.asarray(las.point_source_id) == 0) and np.all(np.asarray(las.intensity) == 0)
    vlr = next(v for v in las.header.vlrs if v.user_id == 'cave-mapping')
    assert json.loads(vlr.record_data) == {'name': 'plain', 'labels': ['plain.ply']}
    small, small_xyz = read_small(str(tmp_path / 'out' / 'small.laz'))
    keep = cloudio.thin(xyz, 0.01)
    assert len(small_xyz) == len(keep) and np.abs(small_xyz - xyz[keep]).max() < 0.0006
    assert np.all(np.asarray(small.point_source_id) == 0)
    assert np.all(np.asarray(small.intensity) == 0)


def cubes(xyz, spacing):
    """The cube of side `spacing` (m) each point is in, as cloudio.thin sees them."""
    return [tuple(c) for c in np.floor(xyz / spacing).astype(np.int64)]


def test_small_copy_keeps_one_point_per_cube():
    """The merge's thinning: the first point in each cube of side spacing, every cube kept."""
    xyz = tunnel(60_000, seed=4)[0]
    spacing, keep, options = publish.small_copy(xyz, 5)
    assert spacing == 5 and np.array_equal(keep, cloudio.thin(xyz, 0.05))
    assert np.all(np.diff(keep) > 0) and keep[-1] < len(xyz)  # each point once, in order
    kept = cubes(xyz[keep], 0.05)
    assert len(set(kept)) == len(keep)  # one in each cube
    assert set(kept) == set(cubes(xyz, 0.05))  # and none left out
    first = {}
    for i, c in enumerate(cubes(xyz, 0.05)):
        first.setdefault(c, i)
    assert sorted(first.values()) == keep.tolist()  # the first point there
    # The same every time, and the count for each spacing offered.
    again = publish.small_copy(xyz, 5)
    assert again[0] == 5 and np.array_equal(again[1], keep) and again[2] == options
    assert [o['spacing'] for o in options] == list(publish.SPACINGS)
    assert options == [{'spacing': cm, 'points': len(cloudio.thin(xyz, cm / 100))}
                       for cm in publish.SPACINGS]
    assert options[publish.SPACINGS.index(5)]['points'] == len(keep)
    assert all(a['points'] > b['points'] for a, b in zip(options, options[1:]))


def test_the_same_spacing_shows_the_same_detail_whatever_the_size():
    """A percentage kept a share of the points, so a long passage was shown coarser than a short
    one; a spacing keeps about as many points per metre on both."""
    rng = np.random.default_rng(1)
    short, long = [np.column_stack([rng.uniform(0, length, int(4000 * length)),
                                    *rng.uniform(-1, 1, (2, int(4000 * length)))])
                   for length in (10, 40)]
    short[:, 2] = long[:, 2] = 0  # a floor: points on a surface, as a scan's are
    per_metre = [len(publish.small_copy(xyz, 3)[1]) / length
                 for xyz, length in ((short, 10), (long, 40))]
    assert abs(per_metre[0] / per_metre[1] - 1) < 0.05, per_metre


def test_too_many_points_take_the_next_spacing(monkeypatch):
    """A spacing keeping more than SMALL_MAX points gives way to the next one that doesn't, and
    the options say which are too many."""
    xyz = tunnel(60_000, seed=5)[0]
    counts = {cm: len(cloudio.thin(xyz, cm / 100)) for cm in publish.SPACINGS}
    monkeypatch.setattr(publish, 'SMALL_MAX', (counts[3] + counts[5]) // 2)
    spacing, keep, options = publish.small_copy(xyz, 2)
    assert spacing == 5 and np.array_equal(keep, cloudio.thin(xyz, 0.05))
    assert [o['spacing'] for o in options if o['points'] > publish.SMALL_MAX] == [2, 3]
    # Asking for one that fits gives it.
    assert publish.small_copy(xyz, 8)[0] == 8


def test_past_the_last_spacing_it_takes_the_whole_centimetre_that_fits(monkeypatch):
    xyz = tunnel(60_000, seed=6)[0]
    last = publish.SPACINGS[-1]
    monkeypatch.setattr(publish, 'SMALL_MAX', len(cloudio.thin(xyz, last / 100)) // 3)
    spacing, keep, options = publish.small_copy(xyz, 3)
    assert spacing > last and isinstance(spacing, int)
    assert len(keep) <= publish.SMALL_MAX
    assert np.array_equal(keep, cloudio.thin(xyz, spacing / 100))
    assert all(o['points'] > publish.SMALL_MAX for o in options)


def test_small_copy_is_real_points_and_the_view_matches(tmp_path):
    xyz, intensity, source = tunnel(60_000)
    out, (xyz, intensity, source) = prepare(tmp_path, xyz, intensity, source, spacing=8,
                                            labels=['a', 'b', 'c'], name='Big room')
    small, small_xyz = read_small(os.path.join(out, 'small.laz'))
    n = len(small_xyz)
    assert n == len(cloudio.thin(xyz, 0.08)) and n < 0.7 * 60_000
    # Real points, each once, in 1 mm steps, with their rounded intensity and their scan.
    near, d2 = cloudio.knn(xyz, small_xyz, 1)
    near = near[:, 0]
    assert np.sqrt(d2.max()) < 0.0009 and len(np.unique(near)) == n
    assert np.all(np.diff(near) > 0)  # in the cloud's order
    assert np.array_equal(np.asarray(small.intensity), np.round(intensity[near]).astype(np.uint16))
    assert np.array_equal(np.asarray(small.point_source_id), source[near])
    assert np.all(small.header.offsets <= small_xyz.min(0))
    vlr = next(v for v in small.header.vlrs if v.user_id == 'cave-mapping' and v.record_id == 1)
    assert json.loads(vlr.record_data) == {'name': 'Big room', 'labels': ['a', 'b', 'c']}
    view = json.load(open(os.path.join(out, 'view.json')))
    assert view['total'] == 60_000 and view['shown'] == n
    assert view['labels'] == ['a', 'b', 'c'] and view['fit'] is not None
    data = gzip.decompress(open(os.path.join(out, 'view.bin.gz'), 'rb').read())
    assert len(data) == view['shown'] * 15  # xyz, intensity, source and fit bytes
    pos = np.frombuffer(data, '<f4', view['shown'] * 3).reshape(-1, 3) + view['centre']
    assert np.abs(pos - small_xyz).max() < 1e-3
    assert np.array_equal(np.frombuffer(data, np.uint8, n, n * 13), source[near])


def test_small_copy_is_a_third_of_a_ply(tmp_path):
    """About 5 bytes a point, where the float PLY it replaced took 17."""
    out = prepare(tmp_path, *tunnel(100_000), spacing=5)[0]
    manifest = json.load(open(os.path.join(out, 'manifest.json')))
    per_point = manifest['files']['small']['size'] / manifest['smallPoints']
    assert per_point < 17 / 2, per_point


def test_walls_are_decimated_to_the_cap(tmp_path, monkeypatch):
    o3d = cloudio.o3d()
    sphere = o3d.geometry.TriangleMesh.create_sphere(radius=2, resolution=40)
    sphere.translate([1015.0, 2000.0, 300.0])
    walls = str(tmp_path / 'walls.ply')
    finish.write_mesh(walls, np.asarray(sphere.vertices), np.asarray(sphere.triangles))
    assert len(sphere.triangles) > 3000
    monkeypatch.setattr(publish, 'MESH_MAX', 1000)
    out = prepare(tmp_path, *tunnel(5000), walls=walls)[0]
    mesh = json.load(open(os.path.join(out, 'mesh.json')))
    assert 500 < mesh['triangles'] <= 1000
    data = gzip.decompress(open(os.path.join(out, 'mesh.bin.gz'), 'rb').read())
    assert len(data) == mesh['vertices'] * 14 + mesh['triangles'] * 12
    assert not os.path.exists(os.path.join(out, 'mesh.bin'))
    # Under the cap, the walls are kept as they are.
    monkeypatch.setattr(publish, 'MESH_MAX', 400_000)
    os.rename(out, str(tmp_path / 'first'))
    out = prepare(tmp_path, *tunnel(5000), walls=walls)[0]
    assert json.load(open(os.path.join(out, 'mesh.json')))['triangles'] == len(sphere.triangles)


def test_manifest_describes_the_files(tmp_path):
    out, (xyz, _, _) = prepare(tmp_path, *tunnel(5000), spacing=4)
    manifest = json.load(open(os.path.join(out, 'manifest.json')))
    assert manifest['format'] == publish.FORMAT == 3 and manifest['spacing'] == 4
    small = len(cloudio.thin(xyz, 0.04))
    assert manifest['points'] == 5000 and manifest['smallPoints'] == small < 5000
    assert manifest['smallMax'] == publish.SMALL_MAX == 2_000_000
    assert manifest['options'] == [{'spacing': cm, 'points': len(cloudio.thin(xyz, cm / 100))}
                                   for cm in (2, 3, 4, 5, 8, 10)]  # and the one asked for
    assert 'percent' not in manifest
    assert manifest['view'] == json.load(open(os.path.join(out, 'view.json')))
    assert manifest['mesh'] is None and manifest['files']['mesh'] is None
    assert sorted(os.listdir(out)) == ['manifest.json', 'raw.laz', 'small.laz', 'thumb.png',
                                       'view.bin.gz', 'view.json']
    assert manifest['files']['small']['name'] == 'small.laz'
    types = {'raw': 'application/vnd.laszip', 'small': 'application/vnd.laszip',
             'view': 'application/gzip', 'thumb': 'image/png'}
    for key, ctype in types.items():
        f = manifest['files'][key]
        assert f['size'] == os.path.getsize(os.path.join(out, f['name']))
        assert f['contentType'] == ctype
    assert manifest['files']['raw']['points'] == 5000
    assert manifest['files']['small']['points'] == small
    # As Firebase Storage's md5Hash, so the page can tell which files are online already.
    raw = open(os.path.join(out, 'raw.laz'), 'rb').read()
    assert manifest['files']['raw']['md5'] == base64.b64encode(hashlib.md5(raw).digest()).decode()


def test_copies_made_before_md5s_get_them(tmp_path):
    out, _ = prepare(tmp_path, *tunnel(2000), spacing=4)
    path = os.path.join(out, 'manifest.json')
    made = json.load(open(path))
    older = json.loads(json.dumps(made))
    for f in older['files'].values():
        if f:
            del f['md5']
    assert publish.with_md5(out, older) == made
    assert json.load(open(path)) == made  # written back, so worked out once


def test_command_line_reports_progress_as_json(tmp_path):
    cloud = str(tmp_path / 'in.pcd')
    cloudio.write_pcd(cloud, *tunnel(3000))
    script = os.path.join(os.path.dirname(HERE), 'publish.py')
    run = subprocess.run([sys.executable, script, 'prepare', '--json', '--spacing=1', cloud,
                          str(tmp_path / 'out')], capture_output=True, text=True, timeout=120)
    assert run.returncode == 0, run.stdout + run.stderr
    events = [json.loads(line) for line in run.stdout.splitlines()]
    assert all('log' in e or 'done' in e for e in events) and any('progress' in e for e in events)
    small = len(cloudio.thin(cloudio.read_cloud(cloud)[0], 0.01))
    assert events[-1] == {'done': {'points': 3000, 'smallPoints': small, 'spacing': 1}}
    for i, bad in enumerate(('0', '0.4', '101', '2.55', '-3', 'x', '\u00b3', '\u0665', '1e1')):
        run = subprocess.run([sys.executable, script, 'prepare', f'--spacing={bad}', cloud,
                              str(tmp_path / f'bad{i}')], capture_output=True, text=True,
                             timeout=60)
        assert run.returncode == 2 and not os.path.exists(tmp_path / f'bad{i}'), bad
        assert 'centimetres from 0.5 to 100' in run.stderr
    missing = subprocess.run([sys.executable, script, 'prepare', '--json', cloud + '.no',
                              str(tmp_path / 'out3')], capture_output=True, text=True, timeout=60)
    assert missing.returncode == 1 and 'error' in json.loads(missing.stdout.splitlines()[-1])


def test_spacing_is_centimetres_to_the_millimetre():
    """From the page (a number) or the query string and command line (text): a whole number
    comes back as an int, so 5, 5.0 and '5' name the same copies."""
    p = publish.parse_spacing
    assert p(5) == p(5.0) == p('5') == p('5.0') == 5 and isinstance(p('5.0'), int)
    assert p(2.5) == p('2.5') == 2.5 and p(0.5) == 0.5 and p(100) == 100 and p('12.3') == 12.3
    for bad in (0, 0.4, 100.1, 2.55, -3, True, None, 'x', '', ' 5', '5 ', '\u0665',
                float('nan'), float('inf'), [5]):
        assert p(bad) is None, bad


def test_a_spacing_between_the_counted_ones_is_counted_too():
    xyz = tunnel(20_000, seed=7)[0]
    spacing, keep, options = publish.small_copy(xyz, 2.5)
    assert spacing == 2.5 and np.array_equal(keep, cloudio.thin(xyz, 0.025))
    assert [o['spacing'] for o in options] == [2, 2.5, 3, 5, 8, 10]
    assert options[1]['points'] == len(keep)


def test_raw_from_reuses_every_point(tmp_path):
    """--raw-from links (or copies) another spacing's raw.laz rather than writing it again."""
    out, _ = prepare(tmp_path, *tunnel(5000), spacing=5)
    raw = os.path.join(out, 'raw.laz')
    other = str(tmp_path / 'other')
    args = argparse.Namespace(cloud=str(tmp_path / 'in.pcd'), out=other, walls=None, label=None,
                              spacing=2.5, name='cave', raw_from=raw)
    publish.run_prepare(args, progress.quiet)
    with open(raw, 'rb') as a, open(os.path.join(other, 'raw.laz'), 'rb') as b:
        assert a.read() == b.read()
    with open(os.path.join(other, 'manifest.json')) as f:
        assert json.load(f)['spacing'] == 2.5
    # Gone (pruned meanwhile): written again.
    args.out, args.raw_from = str(tmp_path / 'third'), str(tmp_path / 'gone.laz')
    publish.run_prepare(args, progress.quiet)
    assert os.path.getsize(os.path.join(args.out, 'raw.laz')) == os.path.getsize(raw)


def test_prune_keeps_the_newest_within_the_limit(tmp_path):
    for i, name in enumerate(['old', 'mid', 'new', 'x.part1']):
        d = tmp_path / name
        d.mkdir()
        (d / 'f').write_bytes(b'.' * 1000)
        os.utime(d, (1000 + i, 1000 + i))
    (tmp_path / 'y.part999999999').mkdir()  # a killed server's build: removed
    library.prune(str(tmp_path), 3000, keep={'old'})
    assert sorted(os.listdir(tmp_path)) == ['new', 'old', 'x.part1']


def wait_published(app, scan_id, spacing, timeout=120):
    return wait(lambda: json.loads(api(app, f'library/{scan_id}/publish?spacing={spacing}')[2]),
                timeout=timeout, what='publishing')


def test_publish_cache_is_beside_the_views(tmp_path, monkeypatch):
    monkeypatch.setenv('XDG_CACHE_HOME', str(tmp_path / 'xdg'))
    app = server.App(str(tmp_path / 'maps'))
    app.close()
    assert app.library.cache == str(tmp_path / 'xdg' / 'cave-mapping' / 'views')
    assert app.publish_cache == str(tmp_path / 'xdg' / 'cave-mapping' / 'publish')


def test_server_prepares_and_serves_the_copies(site, scans):
    root = scans[0]
    big = listing(site)['big_room']
    base = f'library/{big["id"]}/publish'
    assert json.loads(api(site, f'{base}?spacing=3')[2]) == {'state': 'none'}
    status, _, body = api(site, base, 'POST', {'spacing': 3})
    assert status == 200 and json.loads(body)['state'] in ('queued', 'running', 'done')
    state = wait_published(site, big['id'], 3)
    assert state['state'] == 'done', state
    manifest = state['manifest']
    assert manifest['spacing'] == 3 and manifest['points'] == 3000
    assert 0 < manifest['smallPoints'] <= 3000
    assert manifest['view']['labels'] == ['a.pcd', 'b.pcd'] and manifest['mesh']['triangles'] == 4
    types = {'raw.laz': 'application/vnd.laszip', 'small.laz': 'application/vnd.laszip',
             'view.json': 'application/json', 'view.bin.gz': 'application/gzip',
             'mesh.json': 'application/json', 'mesh.bin.gz': 'application/gzip',
             'thumb.png': 'image/png', 'manifest.json': 'application/json'}
    got = {}
    for name, ctype in types.items():
        status, headers, data = api(site, f'{base}/{name}?spacing=3')
        assert status == 200 and headers['Content-Type'] == ctype, name
        assert headers['Cache-Control'] == 'no-store'
        got[name] = data
    assert json.loads(got['manifest.json']) == manifest
    for f in manifest['files'].values():
        assert len(got[f['name']]) == f['size']
    import laspy
    las = laspy.read(io.BytesIO(got['raw.laz']))
    assert las.header.point_count == 3000
    vlr = next(v for v in las.header.vlrs if v.user_id == 'cave-mapping')
    assert json.loads(vlr.record_data) == {'name': 'Migovec', 'labels': ['a.pcd', 'b.pcd']}
    small = laspy.read(io.BytesIO(got['small.laz']))
    assert small.header.point_count == manifest['smallPoints']
    assert np.all(small.header.scales == 0.001)
    assert api(site, f'{base}/small.ply?spacing=3')[0] == 404  # the old format's, not made
    # Asked again, it's ready at once; the copies are outside out_root.
    again = json.loads(api(site, base, 'POST', {'spacing': 3})[2])
    assert again['state'] == 'done' and again['manifest'] == manifest
    assert not os.path.realpath(site.publish_cache).startswith(os.path.realpath(root))
    assert os.path.dirname(site.publish_cache) == os.path.dirname(site.library.cache)
    # Another spacing is another set of copies, not made yet.
    assert json.loads(api(site, f'{base}?spacing=8')[2]) == {'state': 'none'}
    assert api(site, f'{base}/raw.laz?spacing=8')[0] == 404
    assert api(site, f'{base}/cancel?spacing=8', 'POST')[0] == 200
    # One to the millimetre: made reusing the raw.laz above (the same points); 2.50 is 2.5.
    assert json.loads(api(site, base, 'POST', {'spacing': 2.5})[2])['state'] in (
        'queued', 'running', 'done')
    state = wait_published(site, big['id'], '2.50')
    assert state['state'] == 'done' and state['manifest']['spacing'] == 2.5, state
    assert api(site, f'{base}/raw.laz?spacing=2.5')[2] == got['raw.laz']
    scan = site.library.get(big['id'])
    linked = [os.stat(os.path.join(site._publish_folder(scan, cm), 'raw.laz')).st_ino
              for cm in (3, 2.5)]
    assert linked[0] == linked[1]
    for bad in ('2.55', '0.4', '101', 'x'):
        status, _, body = api(site, f'{base}?spacing={bad}')
        assert status == 400 and 'to the millimetre' in json.loads(body)['error'], bad


def test_server_publish_without_walls(site):
    merge = listing(site)['merged_20261201_100000']
    base = f'library/{merge["id"]}/publish'
    assert json.loads(api(site, base, 'POST', {})[2])['state'] in ('queued', 'running')
    state = wait_published(site, merge['id'], publish.SPACING)  # the default
    assert state['state'] == 'done' and state['manifest']['mesh'] is None
    assert state['manifest']['spacing'] == publish.SPACING == 5
    assert state['manifest']['files']['mesh'] is None
    status, _, body = api(site, f'{base}/mesh.json')
    assert status == 404 and json.loads(body)['error'] == 'No walls to publish'
    assert api(site, f'{base}/view.bin.gz?spacing=5')[0] == 200


def test_old_copies_are_made_again(site):
    """Copies made by an older publish.py (small.ply, manifest format 1; a percentage, format 2)
    aren't served as current: the next publish makes them again."""
    merge = listing(site)['merged_20261201_100000']
    scan = site.library.get(merge['id'])
    older = [os.path.join(site.publish_cache, f'{scan.key}-p3'),  # the names before format 2
             os.path.join(site.publish_cache, f'{scan.key}-f2-p3')]  # and before format 3
    current = site._publish_folder(scan, 3)
    assert current.endswith(f'-f{publish.FORMAT}-s3') and current not in older
    for folder in older + [current]:  # current: as if publish.py's format moved on alone
        os.makedirs(folder)
        with open(os.path.join(folder, 'manifest.json'), 'w') as f:
            json.dump({'format': 1, 'files': {'small': {'name': 'small.ply'}}}, f)
        with open(os.path.join(folder, 'small.ply'), 'wb') as f:
            f.write(b'ply\n')
    base = f'library/{merge["id"]}/publish'
    assert json.loads(api(site, f'{base}?spacing=3')[2]) == {'state': 'none'}
    assert api(site, f'{base}/small.ply?spacing=3')[0] == 404
    assert api(site, f'{base}/manifest.json?spacing=3')[0] == 404
    assert json.loads(api(site, base, 'POST', {'spacing': 3})[2])['state'] in ('queued',
                                                                              'running')
    state = wait_published(site, merge['id'], 3)
    assert state['state'] == 'done' and state['manifest']['format'] == publish.FORMAT
    assert state['manifest']['files']['small']['name'] == 'small.laz'
    assert sorted(os.listdir(current)) == ['manifest.json', 'raw.laz', 'small.laz', 'thumb.png',
                                           'view.bin.gz', 'view.json']
    assert api(site, f'{base}/small.laz?spacing=3')[0] == 200
    for folder in older:  # left for the cache's pruning
        assert os.path.isfile(os.path.join(folder, 'small.ply'))


def test_server_refuses_bad_requests(site):
    big = listing(site)['big_room']
    base = f'library/{big["id"]}/publish'
    for spacing in (0, 0.4, 101, '3', 2.55, True, None, [3]):
        status, _, body = api(site, base, 'POST', {'spacing': spacing})
        assert status == 400, spacing
        assert json.loads(body)['error'] == ('Spacing must be a number of centimetres from 0.5 '
                                             'to 100, to the millimetre')
    for query in ('spacing=abc', 'spacing=0', 'spacing=-1', 'spacing=3.05', 'spacing=101',
                  'spacing=%C2%B3', 'spacing=1e1'):
        assert api(site, f'{base}?{query}')[0] == 400, query
    for name in ('secret.txt', '..%2Fview.json', 'mesh.bin', 'view.bin'):
        status, _, body = api(site, f'{base}/{name}?spacing=3')
        assert status == 404 and json.loads(body)['error'], name
    assert api(site, f'{base}/raw.laz?spacing=3')[0] == 404  # not made
    assert api(site, base, token=False)[0] == 403
    assert api(site, base, 'PUT')[0] == 404
    fake = library.make_id('../elsewhere')
    assert api(site, f'library/{fake}/publish', 'POST', {'spacing': 3})[0] == 404


def test_serve_opens_localhost(monkeypatch, tmp_path, capsys):
    """Firebase sign-in allows localhost, not 127.0.0.1."""
    def stop(self):
        raise KeyboardInterrupt  # as Ctrl-C would
    monkeypatch.setattr(server.ThreadingHTTPServer, 'serve_forever', stop)
    monkeypatch.setattr(server.signal, 'signal', lambda *args: None)  # leave pytest's alone
    server.serve(str(tmp_path / 'maps'), 0, False)
    out = capsys.readouterr().out
    assert 'http://localhost:' in out and '127.0.0.1' not in out
