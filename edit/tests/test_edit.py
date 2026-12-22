"""Tests for opening a library scan to edit: POST /api/library/{id}/edit makes a job whose one
stage is the scan as saved, finished with the merge page's tools and saved as a new scan.
Run: scripts/test.sh -k edit"""

import json
import os
import time

import numpy as np
import pytest

import builds
import cloudio
import jobs
import library
import server
from serving import api, decoded, request, running, wait
from synthetic import Cave, strays, write_pcd
from test_library import snapshot
from walls import write_ply

CAVE = Cave(7, length=24)
MERGE = {'tool': 'cave-mapping map_merge',
         'files': [{'label': 'a.pcd', 'fit': None},
                   {'label': 'b.pcd', 'fit': {'overlap': 0.4, 'rms_m': 0.03}}]}
TRIMS = [{'strength': 'light', 'kept': 25000, 'removed': 12}]
WALLS = {'detail': 'coarse', 'spacing_m': 0.1, 'vertices': 4, 'triangles': 4}


@pytest.fixture
def root(tmp_path):
    """A writable out_root: a final scan with walls and a trim behind it (its cloud with junk
    still to trim), a merge, a session in a cave's folder, a loose cloud and a scan still saving."""
    root = tmp_path / 'cave_maps'
    final = root / 'big_room'
    final.mkdir(parents=True)
    wall = CAVE.sample(1, 7, points_per_m=4000, noise=0.01, seed=1)
    wall = wall[cloudio.thin(wall, 0.02)]
    xyz = np.vstack([wall, *strays(CAVE, wall, 6, seed=7)])
    rng = np.random.default_rng(1)
    cloudio.write_pcd(str(final / 'big_room.pcd'), xyz,
                      rng.uniform(0, 100, len(xyz)).astype(np.float32),
                      (np.arange(len(xyz)) % 2).astype(np.uint8))
    v = xyz[:4] + [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]]
    write_ply(str(final / 'big_room_walls.ply'), v,
              np.array([[0, 1, 2], [0, 1, 3], [0, 2, 3], [1, 2, 3]]))
    (final / 'report.json').write_text(json.dumps({
        'name': 'big_room', 'saved': '2026-12-01 10:00:00', 'points': len(xyz),
        'scans': ['a.pcd', 'b.pcd'], 'merged_folder': '/maps/merged_20261130_090000',
        'merge': MERGE, 'trims': TRIMS, 'walls': WALLS, 'cave': 'Migovec', 'notes': None,
        'levelled': None, 'markers': [],
        'files': ['big_room.pcd', 'big_room_walls.ply', 'report.json']}))
    merge = root / 'merged_20261201_100000'
    merge.mkdir()
    write_pcd(str(merge / 'merged.pcd'), wall[:3000])
    (merge / 'report.json').write_text(json.dumps({**MERGE, 'points': 3000}))
    trip = root / 'Migovec' / 'trip4'
    trip.mkdir(parents=True)
    write_pcd(str(trip / 'map.pcd'), wall[3000:6000])
    loose = root / 'demo'
    loose.mkdir()
    write_pcd(str(loose / 'my scan (1).pcd'), wall[:500])
    saving = root / 'half_saved'
    saving.mkdir()
    write_pcd(str(saving / 'half_saved.pcd'), wall[:500])
    return root


@pytest.fixture
def site(root, tmp_path):
    with running(root, tmp_path / 'cache' / 'views') as app:
        yield app


def call(app, path, method='GET', body=None):
    """(status, the answer's JSON, or its body if it isn't JSON)."""
    return decoded(*api(app, path, method, body))


scan_id = library.make_id


def prepared(app, rel, timeout=120):
    """The scan's view files made (as the page asks before editing)."""
    sid = scan_id(rel)
    assert call(app, f'library/{sid}/prepare', 'POST')[0] == 200
    state = wait(lambda: call(app, f'library/{sid}/build')[1], timeout=timeout)
    assert state['state'] == 'done', state
    return sid


def finished(app, job, timeout=240):
    s = wait(lambda: call(app, f'jobs/{job}')[1], ('running',), timeout, 0.3, f'job {job}')
    assert s['state'] == 'done', s
    return s


def test_edit_needs_a_prepared_view(site, root):
    before = snapshot(root)
    status, body = call(site, f'library/{scan_id("big_room")}/edit', 'POST')
    assert status == 409 and "isn't prepared yet" in body['error']
    status, body = call(site, f'library/{scan_id("half_saved")}/edit', 'POST')
    assert status == 409 and 'still being saved' in body['error']
    assert call(site, f'library/{library.make_id("../elsewhere")}/edit', 'POST')[0] == 404
    assert call(site, f'library/{scan_id("big_room")}/edit')[0] == 404  # POST only
    assert site.jobs == {} and snapshot(root) == before


def test_edit_a_final_scan_and_save_it_twice(site, root):
    sid = prepared(site, 'big_room')
    before, original = snapshot(root), snapshot(root / 'big_room')
    status, body = call(site, f'library/{sid}/edit', 'POST')
    assert status == 200 and body['suggested'] == 'Migovec_2' and server.ID.match(body['id'])
    assert snapshot(root) == before  # opening it wrote nothing in out_root
    job = body['id']

    s = call(site, f'jobs/{job}')[1]
    assert s['source'] == {'id': sid, 'name': 'Migovec', 'kind': 'final'}  # named by its cave
    assert (s['state'], s['task'], s['progress'], s['view'], s['saved']) == (
        'done', 'merge', 1.0, True, None)
    assert s['result'] == {'out_dir': None, 'report': MERGE, 'labels': ['a.pcd', 'b.pcd'],
                           'warnings': []}
    assert s['stages'] == [{'kind': 'merge', 'info': None, 'walls': [WALLS]}]
    head = call(site, f'jobs/{job}/view.json')[1]
    assert head['total'] == json.load(open(root / 'big_room' / 'report.json'))['points']
    assert len(call(site, f'jobs/{job}/view.bin')[1]) >= head['shown'] * 14
    mesh = call(site, f'jobs/{job}/mesh.json')[1]
    assert mesh['triangles'] == 4 and mesh['centre'] == head['centre']
    assert len(call(site, f'jobs/{job}/mesh.bin')[1]) == 4 * 14 + 4 * 12
    assert call(site, f'jobs/{job}/found.bin')[0] == 404

    # Saved as it stands: a new folder, with its walls and its history.
    assert call(site, f'jobs/{job}/save', 'POST', {'name': 'big_room'})[0] == 409
    notes = 'tidied' + ', and more' * 300  # as long as the Info tab takes
    assert call(site, f'jobs/{job}/save', 'POST',
                {'name': 'big_room_2', 'cave': 'Migovec', 'notes': notes})[0] == 200
    s = finished(site, job)
    assert s['saved']['dir'] == str(root / 'big_room_2')
    assert sorted(os.listdir(root / 'big_room_2')) == [
        'big_room_2.pcd', 'big_room_2.ply', 'big_room_2_walls.obj', 'big_room_2_walls.ply',
        'report.json']
    walls = cloudio.o3d().io.read_triangle_mesh(
        str(root / 'big_room_2' / 'big_room_2_walls.ply'))
    assert len(walls.triangles) == 4
    report = json.load(open(root / 'big_room_2' / 'report.json'))
    assert report['trims'] == TRIMS and report['walls'] == WALLS and report['merge'] == MERGE
    assert report['scans'] == ['a.pcd', 'b.pcd'] and report['edited_from'] == 'big_room'
    assert report['merged_folder'] == '/maps/merged_20261130_090000'
    assert (report['cave'], report['notes']) == ('Migovec', notes)

    # Trimmed, then saved again: the scan's trims, then this one; its walls stay behind with the
    # untrimmed points.
    assert call(site, f'jobs/{job}/find', 'POST', {'what': 'strays'})[0] == 200
    finished(site, job)
    assert call(site, f'jobs/{job}/drop', 'POST', {'level': 'normal'})[0] == 200
    s = finished(site, job)
    assert len(s['stages']) == 2 and s['stages'][1]['walls'] == []
    trim = s['stages'][1]['info']
    assert trim['removed'] > 0
    assert call(site, f'jobs/{job}/save', 'POST', {'name': 'big_room_3'})[0] == 200
    finished(site, job)
    report = json.load(open(root / 'big_room_3' / 'report.json'))
    assert report['trims'] == TRIMS + [trim] and report['walls'] is None
    assert report['points'] == trim['kept']
    assert len(cloudio.read_cloud(str(root / 'big_room_3' / 'big_room_3.pcd'))[0]) == trim['kept']

    assert snapshot(root / 'big_room') == original  # the scan edited is as it was
    kinds = {s.rel: s.kind for s in site.library.refresh()}
    assert kinds['big_room_2'] == kinds['big_room_3'] == 'final'
    # Opened again, the next free name after its cave's.
    assert call(site, f'library/{sid}/edit', 'POST')[1]['suggested'] == 'Migovec_2'


def test_edit_a_merge_and_a_session(site, root):
    sid = prepared(site, 'merged_20261201_100000')
    status, body = call(site, f'library/{sid}/edit', 'POST')
    assert status == 200
    assert body['suggested'] == 'merged_20261201_100000_2'  # its own name is its folder's
    s = call(site, f'jobs/{body["id"]}')[1]
    assert s['source'] == {'id': sid, 'name': 'merged_20261201_100000', 'kind': 'merge'}
    assert s['result']['out_dir'] == str(root / 'merged_20261201_100000')
    assert s['result']['report'] == {**MERGE, 'points': 3000}
    assert s['result']['labels'] == ['a.pcd', 'b.pcd'] and s['stages'][0]['walls'] == []
    assert call(site, f'jobs/{body["id"]}/download/merged.pcd')[0] == 200

    sid = prepared(site, 'Migovec/trip4')
    status, body = call(site, f'library/{sid}/edit', 'POST')
    assert status == 200 and body['suggested'] == 'trip4'
    s = call(site, f'jobs/{body["id"]}')[1]
    assert s['source']['kind'] == 'session' and s['result']['out_dir'] is None
    assert s['result']['report'] is None and s['result']['labels'] == ['map.pcd']
    assert call(site, f'jobs/{body["id"]}/save', 'POST', {'name': body['suggested']})[0] == 200
    finished(site, body['id'])
    report = json.load(open(root / 'trip4' / 'report.json'))
    assert report['trims'] == [] and report['edited_from'] == 'Migovec/trip4'
    assert report['merged_folder'] is None and report['merge'] is None


def drop_file(app, tmp_path, xyz):
    """A job with one file dropped, one.pcd of these points: its id."""
    write_pcd(str(tmp_path / 'one.pcd'), xyz)
    job = call(app, 'jobs', 'POST')[1]['id']
    assert request(app, f'/api/jobs/{job}/files/f1', 'PUT', (tmp_path / 'one.pcd').read_bytes(),
                   {'X-Token': app.token, 'X-Label': 'one.pcd'})[0] == 200
    return job


def test_what_is_taken_back_leaves_the_disk(site, root):
    """Each clean-up is a copy of the map, so one undone mustn't stay until the editor stops. The
    view a library scan came with is the cache's, not the edit's."""
    sid = prepared(site, 'big_room')
    job = call(site, f'library/{sid}/edit', 'POST')[1]['id']
    folder = site.job(job).dir
    view = site.job(job).view
    assert call(site, f'jobs/{job}/cut', 'POST', {'to': 0.5})[0] == 200
    finished(site, job)
    assert sorted(os.listdir(folder)) == ['inputs', 'stage1']
    assert call(site, f'jobs/{job}/undo', 'POST')[0] == 200
    assert os.listdir(folder) == ['inputs']
    assert call(site, f'jobs/{job}/undo', 'POST')[0] == 200  # the walls it came with
    assert os.path.isfile(os.path.join(view, 'mesh.json'))


def test_a_new_merge_replaces_the_last_ones_files(site, tmp_path):
    job = drop_file(site, tmp_path, np.random.default_rng(0).uniform(0, 1, (500, 3)))
    for run in (1, 2):
        assert call(site, f'jobs/{job}/run', 'POST', {'order': ['f1']})[0] == 200
        finished(site, job)
        assert sorted(os.listdir(site.job(job).dir)) == ['inputs', f'view{run}']


def test_one_file_is_saved_with_the_points_it_has(site, root, tmp_path):
    """Its view is thinned as a merge's is, so the view's count isn't the saved scan's."""
    xyz = np.random.default_rng(0).uniform(0, 1, (20_000, 3)) * [1, 1, 0.001]
    job = drop_file(site, tmp_path, xyz)
    assert call(site, f'jobs/{job}/run', 'POST', {'order': ['f1']})[0] == 200
    finished(site, job)
    assert call(site, f'jobs/{job}/view.json')[1]['total'] < 20_000
    assert call(site, f'jobs/{job}/save', 'POST', {'name': 'one'})[0] == 200
    finished(site, job)
    assert json.load(open(root / 'one' / 'report.json'))['points'] == 20_000


def test_a_saved_scans_view_is_made_when_out_root_is_a_link(root, tmp_path):
    """~/cave_maps may be a link to a folder on another disk."""
    (tmp_path / 'maps').symlink_to(root)
    with running(tmp_path / 'maps', tmp_path / 'cache' / 'views') as app:
        sid = prepared(app, 'Migovec/trip4')
        job = call(app, f'library/{sid}/edit', 'POST')[1]['id']
        assert call(app, f'jobs/{job}/save', 'POST', {'name': 'saved'})[0] == 200
        finished(app, job)
        assert app.builds.view(app.library.get(scan_id('saved')))


def test_a_saved_edit_takes_the_scans_markers_as_they_are_then(site, root):
    """Markers are changed on the Publish page, not in an edit: a new scan saved from the edit
    takes the scan's markers and their photos as they are when it's saved, and the scan itself is
    left as it was."""
    merge = root / 'merged_20261201_100000'
    (merge / 'photos').mkdir()
    (merge / 'photos' / 'a1b2c3d4e5f6.webp').write_bytes(b'RIFF....WEBP')
    (merge / 'markers.json').write_text(json.dumps({'levelled': False, 'markers': [
        {'name': 'Sump', 'note': '', 'p': [0, 0, 0], 'photos': ['a1b2c3d4e5f6.webp']}]}))
    sid = prepared(site, 'merged_20261201_100000')
    status, body = call(site, f'library/{sid}/edit', 'POST')
    assert status == 200
    job = body['id']
    markers = call(site, f'library/{sid}')[1]['markers_list']
    markers.append({'name': 'Pitch', 'note': '', 'p': [1, 0, 0]})
    assert call(site, f'library/{sid}/markers', 'PUT', {'markers': markers})[0] == 200
    before = snapshot(merge)
    assert call(site, f'jobs/{job}/save', 'POST', {'name': 'with_photos'})[0] == 200
    finished(site, job)
    saved = root / 'with_photos'
    assert os.listdir(saved / 'photos') == ['a1b2c3d4e5f6.webp']
    kept = json.load(open(saved / 'markers.json'))['markers']
    assert [(m['name'], m['photos']) for m in kept] == [
        ('Sump', ['a1b2c3d4e5f6.webp']), ('Pitch', [])]
    new = call(site, f'library/{scan_id("with_photos")}')[1]
    assert new['marker_photos'] == [{'name': 'a1b2c3d4e5f6.webp', 'size': 12}]
    assert call(site, f'library/{new["id"]}/photos/a1b2c3d4e5f6.webp')[1] == b'RIFF....WEBP'
    assert snapshot(merge) == before


def test_suggested_names_fit_the_save_rules(site, root):
    lib = site.library
    loose = lib.get(scan_id('demo/my scan (1).pcd'))
    assert jobs.suggest_name(root, loose) == 'my_scan__1_'
    long = library.Scan(str(root), str(root / 'big_room'), 'final')
    long.report = {'name': 'x' * 80}
    (root / ('x' * 78 + '_2')).mkdir()
    for name in (jobs.suggest_name(root, loose), jobs.suggest_name(root, long)):
        assert jobs.NAME.match(name)
    assert jobs.suggest_name(root, long) == 'x' * 78 + '_3'
    odd = library.Scan(str(root), str(root / 'big_room'), 'final')
    odd.report = {'name': '..§§'}
    assert jobs.suggest_name(root, odd) == 'scan_2'
    for bad in ('', '.hidden', '../up', 'a/b', 'x' * 81, 'big_room_2\n'):
        assert not jobs.NAME.match(bad), bad


def test_pruning_keeps_the_view_an_edit_shows(site, root, monkeypatch):
    sid = prepared(site, 'big_room')
    job = call(site, f'library/{sid}/edit', 'POST')[1]['id']
    shown = site.jobs[job].view
    prepared(site, 'Migovec/trip4')
    other = os.path.join(site.library.cache, site.library.get(scan_id('Migovec/trip4')).key)
    assert os.path.isdir(shown) and os.path.isdir(other)
    monkeypatch.setattr(builds, 'VIEWS_LIMIT', 0)  # the next build prunes all it may
    prepared(site, 'merged_20261201_100000')
    end = time.time() + 20
    while os.path.isdir(other) and time.time() < end:
        time.sleep(0.1)
    assert not os.path.isdir(other)  # pruned
    assert os.path.isfile(os.path.join(shown, 'view.json'))  # kept: the edit still shows it
    assert call(site, f'jobs/{job}/view.json')[0] == 200
