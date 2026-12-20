"""Tests for the Scans page's server side: listing out_root, and opening scans view-only.
Run: scripts/test.sh -k library"""

import base64
import json
import os
import stat

import numpy as np
import pytest

import cloudio
import finish
import library
import viewdata
from serving import api, running, wait


def blob(n, seed=0, offset=(0, 0, 0)):
    rng = np.random.default_rng(seed)
    xyz = rng.normal(size=(n, 3)) * [4, 1, 0.5] + offset
    return xyz, rng.uniform(0, 100, n).astype(np.float32), (np.arange(n) % 2).astype(np.uint8)


def snapshot(root):
    """Every path under root with its size and modified time."""
    out = {}
    for d, dirs, files in os.walk(root):
        for n in dirs + files:
            p = os.path.join(d, n)
            st = os.lstat(p)
            out[os.path.relpath(p, root)] = (st.st_size, st.st_mtime_ns)
    return out


@pytest.fixture
def scans(tmp_path):
    """An out_root with one of each kind of folder, made read-only."""
    root = tmp_path / 'cave_maps'
    final = root / 'big_room'
    final.mkdir(parents=True)
    xyz, inten, src = blob(3000)
    cloudio.write_pcd(str(final / 'big_room.pcd'), xyz, inten, src)
    cloudio.write_ply(str(final / 'big_room.ply'), xyz, inten, src)
    v = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]], float)
    finish.write_mesh(str(final / 'big_room_walls.ply'), v, np.array([[0, 1, 2], [0, 1, 3],
                                                                     [0, 2, 3], [1, 2, 3]]))
    (final / 'markers.json').write_text(json.dumps(
        {'levelled': True, 'markers': [{'name': 'Sump', 'note': '', 'p': [1, 2, 3]}]}))
    (final / 'report.json').write_text(json.dumps({
        'name': 'big_room', 'saved': '2026-12-01 10:00:00', 'points': 3000,
        'scans': ['a.pcd', 'b.pcd'], 'cave': 'Migovec', 'notes': 'Survey trip 3',
        'merge': {'files': [{'label': 'a.pcd', 'fit': None},
                            {'label': 'b.pcd', 'fit': {'overlap': 0.4, 'rms_m': 0.03}}]},
        'trims': [{'kept': 2990}], 'levelled': {'from': 'points'},
        'files': ['big_room.pcd', 'big_room.ply', 'big_room_walls.ply', 'report.json']}))
    merge = root / 'merged_20261201_100000'
    merge.mkdir()
    cloudio.write_pcd(str(merge / 'merged.pcd'), *blob(500, 1))
    (merge / 'report.json').write_text(json.dumps({'tool': 'cave-mapping map_merge',
                                                   'files': [{'label': 'x'}], 'points': 500}))
    session = root / 'livox_20261201_090000'
    (session / 'bag').mkdir(parents=True)
    cloudio.write_pcd(str(session / 'map.pcd'), *blob(800, 2))
    loose = root / 'demo'
    loose.mkdir()
    cloudio.write_pcd(str(loose / 'one.pcd'), *blob(300, 3))
    cloudio.write_ply(str(loose / 'one.ply'), *blob(300, 3))
    cloudio.write_pcd(str(loose / 'two.pcd'), *blob(300, 4))
    (loose / 'README.txt').write_text('demo')
    nested = root / 'Migovec' / 'trip4'
    nested.mkdir(parents=True)
    cloudio.write_pcd(str(nested / 'map.pcd'), *blob(400, 5))
    saving = root / 'half_saved'
    saving.mkdir()
    cloudio.write_pcd(str(saving / 'half_saved.pcd'), *blob(100, 6))
    (root / 'empty').mkdir()
    (root / 'recording' / 'bag').mkdir(parents=True)
    outside = tmp_path / 'elsewhere'
    outside.mkdir()
    cloudio.write_pcd(str(outside / 'map.pcd'), *blob(100, 7))
    (root / 'link_out').symlink_to(outside)
    for d, dirs, files in os.walk(root):
        for n in files:
            os.chmod(os.path.join(d, n), stat.S_IREAD)
    for d, dirs, files in sorted(os.walk(root), reverse=True):
        os.chmod(d, stat.S_IREAD | stat.S_IEXEC)
    before = snapshot(root)
    yield root, tmp_path / 'cache'
    after = snapshot(root)
    for d, dirs, files in os.walk(root):
        os.chmod(d, stat.S_IRWXU)
    assert after == before, 'the library changed something in out_root'


@pytest.fixture
def site(scans):
    root, cache = scans
    with running(root, cache) as app:
        yield app


def listing(app):
    status, _, body = api(app, 'library')
    assert status == 200
    return {s['folder']: s for s in json.loads(body)['scans']}


def wait_built(app, scan_id, timeout=120):
    return wait(lambda: json.loads(api(app, f'library/{scan_id}/build')[2]), timeout=timeout)


def test_lists_each_kind_from_its_contents(scans):
    root, cache = scans
    lib = library.Library(str(root), str(cache))
    found = {s['folder']: s for s in lib.list()}
    assert set(found) == {'big_room', 'merged_20261201_100000', 'livox_20261201_090000',
                          'demo/one.pcd', 'demo/two.pcd', 'Migovec/trip4', 'half_saved'}
    big = found['big_room']
    assert big['kind'] == 'final' and big['cave'] == 'Migovec' and big['notes'] == 'Survey trip 3'
    assert big['points'] == 3000 and big['scans'] == 2 and big['walls'] and big['levelled']
    assert big['markers'] == 1 and big['trims'] == 1 and big['fit'] == {'overlap': 0.4,
                                                                         'rms_m': 0.03}
    assert found['merged_20261201_100000']['kind'] == 'merge'
    assert found['livox_20261201_090000']['kind'] == 'session'
    assert found['livox_20261201_090000']['points'] == 800  # from the PCD header
    assert found['demo/one.pcd']['kind'] == 'cloud' and found['demo/one.pcd']['name'] == 'one'
    assert found['half_saved']['kind'] == 'saving' and not found['half_saved']['viewable']
    assert all(not s['ready'] for s in found.values())


def test_ids_are_resolved_only_from_the_listing(site):
    listing(site)
    for rel in ('../elsewhere', 'link_out', 'empty', '/etc', 'big_room/../..'):
        fake = base64.urlsafe_b64encode(rel.encode()).decode().rstrip('=')
        assert api(site, f'library/{fake}')[0] == 404
    assert api(site, 'library', token=False)[0] == 403


def test_a_scan_is_prepared_once_then_served(site, scans):
    root, cache = scans
    big = listing(site)['big_room']
    status, _, body = api(site, f'library/{big["id"]}/prepare', 'POST')
    assert status == 200 and json.loads(body)['state'] in ('queued', 'running', 'done')
    assert wait_built(site, big['id'])['state'] == 'done'
    detail = json.loads(api(site, f'library/{big["id"]}')[2])
    assert detail['ready'] and detail['level'] == {'up': [0, 0, 1], 'from': 'saved'}
    assert detail['labels'] == ['a.pcd', 'b.pcd'] and detail['markers_list'][0]['name'] == 'Sump'
    assert {f['name'] for f in detail['files']} >= {'big_room.pcd', 'report.json'}
    head = json.loads(api(site, f'library/{big["id"]}/view.json')[2])
    assert head['total'] == 3000 and head['labels'] == ['a.pcd', 'b.pcd']
    data = api(site, f'library/{big["id"]}/view.bin')[2]
    assert len(data) == head['shown'] * 14 + (head['shown'] if head.get('fit') else 0)
    mesh = json.loads(api(site, f'library/{big["id"]}/mesh.json')[2])
    assert mesh['triangles'] == 4
    status, headers, png = api(site, f'library/{big["id"]}/thumb.png?k={detail["key"]}')
    assert status == 200 and png.startswith(b'\x89PNG') and 'immutable' in headers['Cache-Control']
    # The cache is outside out_root, and the listing now knows it's ready.
    assert os.path.isdir(cache) and listing(site)['big_room']['ready']
    # Asking again doesn't build again.
    assert json.loads(api(site, f'library/{big["id"]}/prepare', 'POST')[2])['state'] == 'done'


def test_listing_prepares_thumbnails_in_the_background(site):
    first = listing(site)
    assert first['demo/two.pcd']['building'] in ('queued', 'running')
    assert first['half_saved'].get('building') is None
    for s in first.values():
        if s['viewable']:
            wait_built(site, s['id'])
    assert all(s['ready'] for s in listing(site).values() if s['viewable'])


def test_downloads_only_the_scans_own_files(site):
    scans = listing(site)
    big, one = scans['big_room'], scans['demo/one.pcd']
    status, headers, body = api(site, f'library/{big["id"]}/file/report.json')
    assert status == 200 and 'attachment' in headers['Content-Disposition']
    assert json.loads(body)['name'] == 'big_room'
    assert api(site, f'library/{big["id"]}/file/..%2Fdemo%2Ftwo.pcd')[0] == 404
    assert api(site, f'library/{one["id"]}/file/one.pcd')[0] == 200
    assert api(site, f'library/{one["id"]}/file/two.pcd')[0] == 404  # not this scan's
    assert api(site, f'library/{one["id"]}/file/README.txt')[0] == 404


def test_markers_photos_are_listed_and_served(tmp_path):
    """A marker's photos (in photos/) that are there go in its details, with their sizes, and a
    name that couldn't be one is dropped when read. Any photo there is served, as one just added
    is shown before the markers with it are kept, but nothing else."""
    final = tmp_path / 'root' / 'pics'
    (final / 'photos').mkdir(parents=True)
    cloudio.write_pcd(str(final / 'pics.pcd'), *blob(50))
    (final / 'report.json').write_text(json.dumps({'name': 'pics', 'saved': '2026-12-08 10:00:00',
                                                   'files': ['pics.pcd', 'report.json']}))
    (final / 'markers.json').write_text(json.dumps({'levelled': False, 'markers': [
        {'name': 'Sump', 'note': '', 'p': [1, 2, 3],
         'photos': ['a1.webp', 'gone99.jpg', '../x.webp', 7]},
        {'name': 'Pitch', 'note': '', 'p': [0, 0, 0]}]}))
    (final / 'photos' / 'a1.webp').write_bytes(b'12345')
    (final / 'photos' / 'stray.webp').write_bytes(b'1')  # in the folder, on no marker
    lib = library.Library(str(tmp_path / 'root'), cache=str(tmp_path / 'cache'))
    scan = lib.refresh()[0]
    detail = scan.details(lib.cache)
    assert [m['photos'] for m in detail['markers_list']] == [['a1.webp'], []]
    assert detail['marker_photos'] == [{'name': 'a1.webp', 'size': 5}]
    assert lib.photo(scan, 'a1.webp') == str(final / 'photos' / 'a1.webp')
    assert lib.photo(scan, 'stray.webp') == str(final / 'photos' / 'stray.webp')
    for name in ('gone99.jpg', '../x.webp', 'pics.pcd'):
        assert lib.photo(scan, name) is None


def test_nothing_writes_to_a_scan(site):
    big = listing(site)['big_room']
    for method, path in (('DELETE', ''), ('PUT', '/file/report.json'), ('POST', '/save'),
                         ('POST', '/trim'), ('DELETE', '/file/big_room.pcd')):
        assert api(site, f'library/{big["id"]}{path}', method)[0] == 404


def test_thumbnail_is_a_png_of_the_scan_from_above(tmp_path):
    xyz = np.array([[x, y, x * 0.1] for x in range(20) for y in range(3)], float)
    path = tmp_path / 't.png'
    viewdata.write_png(str(path), viewdata.thumbnail(xyz, size=64))
    data = path.read_bytes()
    assert data[:8] == b'\x89PNG\r\n\x1a\n' and data[12:16] == b'IHDR'
    img = viewdata.thumbnail(xyz, size=64)
    covered = img[..., 3] > 0
    assert covered.any() and not covered.all()
    # A long thin scan fills the width, not the height.
    cols, rows = np.where(covered.any(0))[0], np.where(covered.any(1))[0]
    assert np.ptp(cols) > 3 * np.ptp(rows)


def plane(x0, x1, seed, bend=0.0, start=5.0):
    """Points on z=0 over x0..x1 by 0..2 m (2 cm apart, with lidar-like noise); bent upwards by
    `bend` metres at x1, starting at x=start."""
    rng = np.random.default_rng(seed)
    x, y = np.meshgrid(np.arange(x0, x1, 0.02), np.arange(0, 2, 0.02))
    xyz = np.column_stack([x.ravel(), y.ravel(), np.zeros(x.size)])
    xyz += rng.normal(scale=0.003, size=xyz.shape)
    xyz[:, 2] += np.clip(xyz[:, 0] - start, 0, None) / (x1 - start) * bend
    return xyz


def fit_of(a, b):
    xyz = np.vstack([a, b])
    source = np.repeat([0, 1], [len(a), len(b)]).astype(np.uint8)
    header, data = viewdata.build(xyz, None, source, ['a', 'b'])
    n = header['shown']
    return header, np.frombuffer(data, np.uint8, n, n * 14), xyz


def test_fit_lights_up_where_a_scan_is_bent():
    straight, _, _ = fit_of(plane(0, 10, 1), plane(0, 10, 2))
    bent, codes, xyz = fit_of(plane(0, 10, 1), plane(0, 10, 2, bend=0.06))
    assert straight['fit']['scans'][1]['p95_cm'] < 1.0
    assert bent['fit']['scans'][1]['p95_cm'] > 3.0
    assert bent['fit']['scans'][0]['median_cm'] < bent['fit']['scans'][1]['p95_cm']
    assert bent['fit']['worst'][0] > 8.5 and bent['fit']['worst_cm'] > 4.0
    cm = (codes / 254.0) ** 2 * 10
    assert np.median(cm[xyz[:, 0] < 4]) < 1.0 and np.median(cm[xyz[:, 0] > 9]) > 4.0


def test_fit_leaves_what_only_one_scan_saw_unchecked():
    header, codes, xyz = fit_of(plane(0, 10, 1), plane(5, 15, 2))
    alone = (xyz[:, 0] < 4.5) | (xyz[:, 0] > 10.5)
    assert np.all(codes[alone] == 255) and np.mean(codes[~alone] < 255) > 0.95
    assert header['fit']['scans'][0]['checked'] < np.sum(xyz[:, 0] < 10)


def test_no_fit_for_one_scan():
    header, data = viewdata.build(plane(0, 2, 1), None, None, ['only'])
    assert header['fit'] is None and len(data) == header['shown'] * 14


def test_staged_writes_appear_whole_or_not_at_all(tmp_path):
    dest = tmp_path / 'cave'
    with pytest.raises(KeyboardInterrupt):
        with cloudio.staged(dest) as out:
            (tmp_path / out / 'cave.pcd').write_text('half')
            raise KeyboardInterrupt  # a cancel midway
    assert os.listdir(tmp_path) == []
    with cloudio.staged(dest) as out:
        (tmp_path / out / 'cave.pcd').write_text('whole')
    assert os.listdir(dest) == ['cave.pcd']
    with pytest.raises(OSError):  # a second save to the name doesn't mix into the first
        with cloudio.staged(dest) as out:
            (tmp_path / out / 'other.pcd').write_text('x')
    assert os.listdir(dest) == ['cave.pcd'] and os.listdir(tmp_path) == ['cave']


def test_remove_parts_leaves_running_saves(tmp_path):
    dead, alive = tmp_path / f'.a{cloudio.PART}999999999', tmp_path / f'.b{cloudio.PART}{os.getpid()}'
    dead.mkdir()
    alive.mkdir()
    cloudio.remove_parts(tmp_path)
    assert sorted(os.listdir(tmp_path)) == [alive.name]
