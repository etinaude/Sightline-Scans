"""Tests for a scan's Info (the Info tab) and markers (the Publish tab): info.json, the entrance
and cover photos, markers.json and the markers' photos in the scan's own folder, the one thing the
editor writes there, through /api/library/{id}/info, /markers and /photos.
Run: scripts/test.sh -k info"""

import json
import os
import stat

import numpy as np
import pytest

import info as scaninfo
import library
from serving import api, raw, request
from synthetic import write_pcd
from test_edit import finished, prepared, root, site  # noqa: F401 (fixtures)
from test_library import snapshot

WEBP = b'RIFF\x24\x00\x00\x00WEBPVP8 ' + bytes(28)
JPEG = b'\xff\xd8\xff\xe0' + bytes(60)
INFO = {'description': ' Shakehole by the wall, then a crawl. ', 'tags': ['wet', 'squeeze'],
        'entrance': {'lat': 51.2345678912, 'lon': -2.3456, 'alt': 312.04},
        'entrance_online': 'exact'}


def send(app, path, method='GET', body=None, raw=None, ctype=None):
    """(status, the answer's JSON, or (its content type, its body) if it isn't JSON)."""
    status, headers, out = api(app, path, method, body, raw=raw, ctype=ctype)
    kind = headers['Content-Type']
    return status, json.loads(out) if kind == 'application/json' else (kind, out)


sid = library.make_id


def test_info_round_trip(site, root):
    folder = root / 'big_room'
    when = os.stat(folder).st_mtime_ns
    status, body = send(site, f'library/{sid("big_room")}/info')
    assert status == 200
    assert body == {'info': None, 'info_photo': None, 'info_cover': None, 'info_files': [],
                    'info_problem': None,
                    'info_writable': True, 'name': 'Migovec', 'cave': 'Migovec', 'notes': None,
                    'tags': []}
    detail = send(site, f'library/{sid("big_room")}')[1]
    assert (detail['info'], detail['info_writable'], detail['tags']) == (None, True, [])
    assert detail['saved_name'] == 'big_room' and detail['info_files'] == []

    status, body = send(site, f'library/{sid("big_room")}/info', 'PUT', INFO)
    assert status == 200, body
    assert body['info'] == {
        'cave': None, 'notes': None,
        'description': 'Shakehole by the wall, then a crawl.', 'tags': ['wet', 'squeeze'],
        'entrance': {'lat': 51.2345679, 'lon': -2.3456, 'alt': 312.0}, 'photo': None,
        'entrance_online': 'exact', 'cover': None}
    assert body['tags'] == ['wet', 'squeeze']
    on_disk = json.loads((folder / 'info.json').read_text())
    assert on_disk == {k: v for k, v in body['info'].items()
                       if v is not None or k in ('photo', 'cover')}
    assert os.stat(folder).st_mtime_ns == when  # the folder still dates from its save
    assert not [n for n in os.listdir(folder) if n.endswith('.part')]

    scans = {s['folder']: s for s in send(site, 'library')[1]['scans']}
    assert scans['big_room']['tags'] == ['wet', 'squeeze']
    assert scans['big_room']['description'] == 'Shakehole by the wall, then a crawl.'  # searched
    assert scans['big_room']['kind'] == 'final'
    assert send(site, f'library/{sid("big_room")}')[1]['info'] == body['info']

    # Keys a later version adds are kept; the defaults fill what's missing.
    (folder / 'info.json').write_text(json.dumps({'tags': ['bats'], 'zip': {'v': 2}}))
    assert send(site, f'library/{sid("big_room")}/info')[1]['info'] == {
        'cave': None, 'notes': None, 'description': '', 'tags': ['bats'],
        'entrance': None, 'photo': None, 'entrance_online': 'approximate', 'cover': None}
    status, body = send(site, f'library/{sid("big_room")}/info', 'PUT',
                        {'description': 'x', 'tags': [], 'entrance': None})
    assert status == 200 and body['info']['entrance_online'] == 'approximate'
    assert json.loads((folder / 'info.json').read_text())['zip'] == {'v': 2}


def test_info_is_checked(site, root):
    before = snapshot(root)
    for bad in ({**INFO, 'entrance': {'lat': 91, 'lon': 0}},
                {**INFO, 'entrance': {'lat': 1, 'lon': 'east'}},
                {**INFO, 'entrance': {'lat': 1, 'lon': 2, 'alt': 'high'}},
                {**INFO, 'tags': ['Wet']},
                {**INFO, 'tags': ['ok'] * 33},
                {**INFO, 'tags': 'wet'},
                {**INFO, 'description': 5},
                {**INFO, 'description': 'x' * 5001},
                {**INFO, 'entrance_online': 'public'},
                {**INFO, 'cave': ['Migovec']},
                {**INFO, 'cave': 'x' * 201},
                {**INFO, 'notes': 'x' * 5001}):
        status, body = send(site, f'library/{sid("big_room")}/info', 'PUT', bad)
        assert status == 400, (bad, body)
    assert send(site, f'library/{sid("big_room")}/info', 'POST', INFO)[0] == 404
    assert snapshot(root) == before


def test_the_entrance_photo(site, root):
    folder = root / 'Migovec' / 'trip4'  # a session: its folder's time is its date
    scan = sid('Migovec/trip4')
    modified = {s['folder']: s for s in send(site, 'library')[1]['scans']}['Migovec/trip4'][
        'modified']
    status, body = send(site, f'library/{scan}/info/photo', 'PUT', raw=WEBP, ctype='image/webp')
    assert status == 200, body
    assert body['info']['photo'] == 'entrance.webp' and body['info']['tags'] == []
    assert body['info_photo']['name'] == 'entrance.webp'
    assert body['info_photo']['size'] == len(WEBP)
    assert send(site, f'library/{scan}/info/photo')[1] == ('image/webp', WEBP)

    send(site, f'library/{scan}/info', 'PUT', INFO)  # the photo stays
    status, body = send(site, f'library/{scan}/info/photo', 'PUT', raw=JPEG, ctype='image/jpeg')
    assert body['info']['photo'] == 'entrance.jpg' and body['info']['tags'] == ['wet', 'squeeze']
    assert not (folder / 'entrance.webp').exists()
    assert send(site, f'library/{scan}/info/photo')[1] == ('image/jpeg', JPEG)

    assert send(site, f'library/{scan}/info/photo', 'PUT', raw=b'<svg/>')[0] == 415
    try:
        scaninfo.write_photo(scaninfo.Place(folder), WEBP + bytes(scaninfo.PHOTO_MAX), 'photo')
        raise AssertionError('took a photo too big')
    except scaninfo.HttpError as e:
        assert e.code == 413
    status, body = send(site, f'library/{scan}/info/photo', 'DELETE')
    assert status == 200 and body['info']['photo'] is None and body['info_photo'] is None
    assert not (folder / 'entrance.jpg').exists()
    assert send(site, f'library/{scan}/info/photo')[0] == 404
    assert sorted(os.listdir(folder)) == ['info.json', 'map.pcd']
    scans = {s['folder']: s for s in send(site, 'library')[1]['scans']}
    assert scans['Migovec/trip4']['modified'] == modified  # still dated as recorded


def test_info_serves_nothing_from_outside_out_root(site, root, tmp_path):
    """A link in a scan's folder (put there by hand, or a folder copied with its links) to a
    file elsewhere."""
    secret = tmp_path / 'secret.jpg'
    secret.write_bytes(JPEG)
    folder = root / 'Migovec' / 'trip4'
    scan = sid('Migovec/trip4')
    assert send(site, f'library/{scan}/info/photo', 'PUT', raw=JPEG)[0] == 200
    (folder / 'entrance.jpg').unlink()
    (folder / 'entrance.jpg').symlink_to(secret)
    (folder / scaninfo.FILES).mkdir()
    (folder / scaninfo.FILES / 'plan.jpg').symlink_to(secret)
    assert send(site, f'library/{scan}/info/photo')[0] == 404
    assert send(site, f'library/{scan}/info/files/plan.jpg')[0] == 404


def test_the_cover_photo_is_kept_apart_from_the_entrance_photo(site, root):
    folder = root / 'Migovec' / 'trip4'
    scan = sid('Migovec/trip4')
    send(site, f'library/{scan}/info/photo', 'PUT', raw=WEBP)
    status, body = send(site, f'library/{scan}/info/cover', 'PUT', raw=JPEG)
    assert status == 200, body
    assert (body['info']['cover'], body['info']['photo']) == ('cover.jpg', 'entrance.webp')
    assert body['info_cover']['name'] == 'cover.jpg' and body['info_cover']['size'] == len(JPEG)
    assert send(site, f'library/{scan}/info/cover')[1] == ('image/jpeg', JPEG)

    send(site, f'library/{scan}/info', 'PUT', INFO)  # the photos stay
    body = send(site, f'library/{scan}/info/cover', 'PUT', raw=WEBP)[1]
    assert body['info']['cover'] == 'cover.webp' and body['info']['tags'] == ['wet', 'squeeze']
    assert not (folder / 'cover.jpg').exists()

    status, body = send(site, f'library/{scan}/info/cover', 'DELETE')
    assert status == 200 and body['info']['cover'] is None and body['info_cover'] is None
    assert body['info']['photo'] == 'entrance.webp'
    assert send(site, f'library/{scan}/info/cover')[0] == 404
    assert sorted(os.listdir(folder)) == ['entrance.webp', 'info.json', 'map.pcd']


def test_a_photo_cut_short_is_not_kept(site, root):
    """A photo whose upload stops part way (the connection dropped) changes nothing."""
    folder = root / 'Migovec' / 'trip4'
    scan = sid('Migovec/trip4')
    send(site, f'library/{scan}/info/photo', 'PUT', raw=WEBP)
    before = snapshot(folder)
    for method, path in (('PUT', 'info/photo'), ('PUT', 'info/cover'), ('POST', 'photos')):
        status = raw(site, method, f'library/{scan}/{path}', {'Content-Length': len(JPEG)},
                     JPEG[:20])
        assert status == 400, path
    assert snapshot(folder) == before


def test_a_read_only_folder_says_so_and_stays_as_it_is(site, root):
    folder = root / 'merged_20261201_100000'
    os.chmod(folder, stat.S_IREAD | stat.S_IEXEC)
    try:
        before = snapshot(root)
        scan = sid('merged_20261201_100000')
        assert send(site, f'library/{scan}/info')[1]['info_writable'] is False
        status, body = send(site, f'library/{scan}/info', 'PUT', INFO)
        assert status == 409 and 'read-only' in body['error'], body
        status, body = send(site, f'library/{scan}/info/photo', 'PUT', raw=WEBP)
        assert status == 409 and 'read-only' in body['error'], body
        status, body = send(site, f'library/{scan}/markers', 'PUT', {'markers': [{'p': [0, 0, 0]}]})
        assert status == 409 and 'read-only' in body['error'], body
        assert send(site, f'library/{scan}/photos', 'POST', raw=WEBP)[0] == 409
        assert snapshot(root) == before
    finally:
        os.chmod(folder, stat.S_IRWXU)


def test_a_loose_cloud_keeps_its_info_beside_it(site, root, tmp_path):
    """A loose cloud shares its folder, so its Info is kept beside it under its file name: each
    cloud there has its own, none of it is listed as a scan, and a new scan saved from it takes
    it into a folder of its own."""
    demo = root / 'demo'
    write_pcd(str(demo / 'other.pcd'), np.random.default_rng(0).uniform(0, 1, (200, 3)))
    send(site, 'library')
    scan, other = sid('demo/my scan (1).pcd'), sid('demo/other.pcd')
    before = os.stat(demo).st_mtime_ns
    state = send(site, f'library/{scan}/info')[1]
    assert state['info_writable'] is True and state['info_problem'] is None
    assert state['info'] is None and state['name'] == 'my scan (1)'

    status, body = send(site, f'library/{scan}/info', 'PUT', {**INFO, 'cave': 'Xitu'})
    assert status == 200 and body['cave'] == 'Xitu' and body['tags'] == ['wet', 'squeeze']
    assert send(site, f'library/{scan}/info/photo', 'PUT', raw=WEBP)[1]['info']['photo'] == \
        'entrance.webp'
    assert send(site, f'library/{scan}/info/files/survey.pdf', 'PUT', raw=b'%PDF')[0] == 200
    assert sorted(os.listdir(demo)) == [
        'my scan (1).pcd', 'my scan (1).pcd.attachments', 'my scan (1).pcd.entrance.webp',
        'my scan (1).pcd.info.json', 'other.pcd']
    assert os.listdir(demo / 'my scan (1).pcd.attachments') == ['survey.pdf']
    assert os.stat(demo).st_mtime_ns == before
    assert send(site, f'library/{scan}/info/photo')[1] == ('image/webp', WEBP)
    assert send(site, f'library/{scan}/info/files/survey.pdf')[1][1] == b'%PDF'

    mine = send(site, f'library/{other}/info')[1]
    assert mine['info'] is None and mine['info_files'] == [] and mine['cave'] is None
    lib = library.Library(str(root), str(tmp_path / 'c'))
    found = {s.rel: s.summary(lib.cache) for s in lib.refresh()}
    assert sorted(f for f in found if f.startswith('demo/')) == ['demo/my scan (1).pcd',
                                                                  'demo/other.pcd']
    assert found['demo/my scan (1).pcd']['cave'] == 'Xitu'
    assert found['demo/my scan (1).pcd']['tags'] == ['wet', 'squeeze']

    new = root / 'from_loose'
    new.mkdir()
    scaninfo.copy(scaninfo.Place(demo, 'my scan (1).pcd.'), scaninfo.Place(new))
    assert json.loads((new / 'info.json').read_text())['cave'] == 'Xitu'
    assert (new / 'entrance.webp').read_bytes() == WEBP
    assert (new / 'attachments' / 'survey.pdf').read_bytes() == b'%PDF'

    assert send(site, f'library/{scan}/info/files/survey.pdf', 'DELETE')[0] == 200
    assert send(site, f'library/{scan}/info/photo', 'DELETE')[0] == 200
    assert sorted(os.listdir(demo)) == ['my scan (1).pcd', 'my scan (1).pcd.info.json',
                                        'other.pcd']


def test_markers_are_checked():
    assert scaninfo.validate_markers([]) == []
    assert scaninfo.validate_markers([{'name': ' Sump ', 'p': [1, 2, 3]}]) == [
        {'name': 'Sump', 'note': '', 'p': [1.0, 2.0, 3.0]}]
    assert scaninfo.validate_markers([{'name': '', 'p': [0, 0, 0]}])[0]['name'] == 'Marker'
    assert scaninfo.validate_markers(
        [{'p': [0, 0, 0], 'photos': ['a1.webp', 'b2.jpg', 'a1.webp']}])[0]['photos'] == [
        'a1.webp', 'b2.jpg']
    # None: a body without markers mustn't read as "take them all off".
    for bad in (None, {}, [{'p': [1, 2]}], [{'name': 'x'}], 'x', [{'p': [1, 2, float('inf')]}],
                [3], [{'p': [0, 0, 0], 'photos': ['../x.webp']}],
                [{'p': [0, 0, 0], 'photos': 'a.webp'}], [{'p': [0, 0, 0], 'photos': ['a.png']}],
                [{'p': [0, 0, 0], 'photos': [f'{i}.webp' for i in range(51)]}]):
        try:
            scaninfo.validate_markers(bad)
            raise AssertionError(f'took {bad!r}')
        except scaninfo.HttpError as e:
            assert e.code == 400


def test_markers_are_kept_in_the_scans_folder(site, root):
    """Markers placed on the Publish page, and the photos added to them, are kept in the scan's
    folder, which stays dated as it was. A photo is shown as soon as it's added; one taken off its
    marker is deleted; markers with a photo that isn't there change nothing."""
    folder = root / 'Migovec' / 'trip4'  # a session: its folder's time is its date
    scan = sid('Migovec/trip4')
    modified = os.stat(folder).st_mtime_ns
    status, body = send(site, f'library/{scan}/photos', 'POST', raw=WEBP)
    assert status == 200 and scaninfo.MARKER_PHOTO.match(body['name']), body
    a = body['name']
    b = send(site, f'library/{scan}/photos', 'POST', raw=JPEG)[1]['name']
    assert a.endswith('.webp') and b.endswith('.jpg')
    assert send(site, f'library/{scan}/photos/{a}')[1] == ('image/webp', WEBP)

    markers = [{'name': 'Sump', 'note': 'wet', 'p': [1, 2, 3], 'photos': [a, b]},
               {'name': 'Pitch', 'p': [0, 0, 1]}]
    status, body = send(site, f'library/{scan}/markers', 'PUT', {'markers': markers})
    assert status == 200, body
    assert [m['photos'] for m in body['markers_list']] == [[a, b], []]
    assert body['marker_photos'] == [{'name': a, 'size': len(WEBP)}, {'name': b, 'size': len(JPEG)}]
    assert (folder / 'markers.csv').read_text().splitlines()[1] == \
        f'Sump,1.0,2.0,3.0,wet,photos/{a};photos/{b}'
    detail = send(site, f'library/{scan}')[1]
    assert detail['markers'] == 2 and detail['markers_list'] == body['markers_list']

    markers[0]['photos'] = [b]
    assert send(site, f'library/{scan}/markers', 'PUT', {'markers': markers})[0] == 200
    assert os.listdir(folder / 'photos') == [b]
    assert os.stat(folder).st_mtime_ns == modified

    before = snapshot(folder)
    status, body = send(site, f'library/{scan}/markers', 'PUT',
                        {'markers': [{'p': [0, 0, 0], 'photos': ['gone12345678.webp']}]})
    assert status == 409 and 'photo' in body['error']
    for body in ({'markers': 'x'}, {}):  # {}: not "take them all off", with their photos
        assert send(site, f'library/{scan}/markers', 'PUT', body)[0] == 400
    assert send(site, f'library/{scan}/photos', 'POST', raw=b'<svg/>')[0] == 415
    for bad in ('nope.webp', '..%2Fx.webp', 'a.png', 'map.pcd'):
        assert send(site, f'library/{scan}/photos/{bad}')[0] == 404
    assert snapshot(folder) == before


def test_a_loose_cloud_keeps_its_markers_beside_it(site, root, tmp_path):
    demo = root / 'demo'
    scan = sid('demo/my scan (1).pcd')
    name = send(site, f'library/{scan}/photos', 'POST', raw=WEBP)[1]['name']
    status, body = send(site, f'library/{scan}/markers', 'PUT',
                        {'markers': [{'name': 'Sump', 'p': [1, 2, 3], 'photos': [name]}]})
    assert status == 200 and body['markers_list'][0]['photos'] == [name], body
    assert sorted(os.listdir(demo)) == ['my scan (1).pcd', 'my scan (1).pcd.markers.csv',
                                        'my scan (1).pcd.markers.json', 'my scan (1).pcd.photos']
    assert f'my scan (1).pcd.photos/{name}' in (demo / 'my scan (1).pcd.markers.csv').read_text()
    assert send(site, f'library/{scan}/photos/{name}')[1] == ('image/webp', WEBP)
    lib = library.Library(str(root), str(tmp_path / 'c'))
    found = {s.rel: s.summary(lib.cache) for s in lib.refresh()}
    assert found['demo/my scan (1).pcd']['markers'] == 1


def test_save_as_a_new_scan_carries_the_info_over(site, root):
    scan = prepared(site, 'big_room')
    send(site, f'library/{scan}/info', 'PUT', {**INFO, 'cave': 'Xitu'})
    send(site, f'library/{scan}/info/photo', 'PUT', raw=WEBP)
    send(site, f'library/{scan}/info/files/survey.pdf', 'PUT', raw=b'%PDF')
    job = send(site, f'library/{scan}/edit', 'POST', {})[1]['id']
    # Changed after the edit began: the save takes the info as it is then.
    send(site, f'library/{scan}/info', 'PUT', {**INFO, 'tags': ['starter']})
    assert send(site, f'jobs/{job}/save', 'POST', {'name': 'big_room_2'})[0] == 200
    finished(site, job)
    new = root / 'big_room_2'
    saved = json.loads((new / 'info.json').read_text())
    assert saved['tags'] == ['starter'] and saved['cave'] == 'Xitu'
    assert (new / 'entrance.webp').read_bytes() == WEBP
    assert (new / 'attachments' / 'survey.pdf').read_bytes() == b'%PDF'
    detail = send(site, f'library/{sid("big_room_2")}')[1]
    assert detail['info']['photo'] == 'entrance.webp' and detail['tags'] == ['starter']
    assert detail['name'] == 'Xitu' and detail['cave'] == 'Xitu'  # named by its cave
    assert [f['name'] for f in detail['info_files']] == ['survey.pdf']
    assert {'info.json', 'entrance.webp'} <= {f['name'] for f in detail['files']}


def test_the_details_are_the_scans_own(site, root):
    """Cave and notes set in Info are the scan's, in place of its save's, and it's named by its
    cave; a cave cleared there is none, and it's then named as saved."""
    report = root / 'big_room' / 'report.json'
    data = json.loads(report.read_text())
    report.write_text(json.dumps({**data, 'cave': 'Migovec', 'notes': 'From the save'}))
    scan = sid('big_room')

    def listed():
        s = {s['folder']: s for s in send(site, 'library')[1]['scans']}['big_room']
        return s['name'], s['cave'], s['notes']

    assert listed() == ('Migovec', 'Migovec', 'From the save')
    status, body = send(site, f'library/{scan}/info', 'PUT',
                        {**INFO, 'cave': ' Vrtiglavica ', 'notes': 'Trip 3'})
    assert status == 200, body
    assert (body['name'], body['cave'], body['notes']) == ('Vrtiglavica', 'Vrtiglavica', 'Trip 3')
    assert 'name' not in body['info']
    assert listed() == ('Vrtiglavica', 'Vrtiglavica', 'Trip 3')
    detail = send(site, f'library/{scan}')[1]
    assert detail['name'] == 'Vrtiglavica' and detail['saved_name'] == 'big_room'

    # A save from an older page (no details) keeps them.
    send(site, f'library/{scan}/info', 'PUT', INFO)
    assert listed()[1] == 'Vrtiglavica'
    body = send(site, f'library/{scan}/info', 'PUT',
                {**INFO, 'cave': '', 'notes': None})[1]
    assert (body['name'], body['cave'], body['notes']) == ('big_room', None, None)
    assert listed() == ('big_room', None, None)
    assert json.loads(report.read_text())['cave'] == 'Migovec'  # the save's is as it was


def test_files_added_to_the_info(site, root):
    folder = root / 'big_room'
    when = os.stat(folder).st_mtime_ns
    scan = sid('big_room')
    url = f'library/{scan}/info/files'
    survey = bytes(range(256)) * 3000
    status, body = send(site, f'{url}/Survey%20%C3%A9t%C3%A9.pdf', 'PUT', raw=survey)
    assert status == 200, body
    assert [f['name'] for f in body['info_files']] == ['Survey été.pdf']
    assert body['info_files'][0]['size'] == len(survey)
    assert (folder / 'attachments' / 'Survey été.pdf').read_bytes() == survey
    send(site, f'{url}/notes.txt', 'PUT', raw=b'hello')
    send(site, f'{url}/a.TXT', 'PUT', raw=b'')
    state = send(site, f'library/{scan}/info')[1]
    assert [f['name'] for f in state['info_files']] == ['a.TXT', 'notes.txt', 'Survey été.pdf']
    assert state['info'] is None  # files need no info.json
    assert send(site, f'library/{scan}')[1]['info_files'] == state['info_files']
    # A file put there by hand, with a name the page could give, is listed; others aren't.
    (folder / 'attachments' / '.hidden').write_bytes(b'x')
    (folder / 'attachments' / 'sub').mkdir()
    assert len(send(site, f'library/{scan}/info')[1]['info_files']) == 3
    (folder / 'attachments' / 'sub').rmdir()
    (folder / 'attachments' / '.hidden').unlink()

    status, headers, body = request(site, f'/api/{url}/Survey%20%C3%A9t%C3%A9.pdf',
                                    headers={'X-Token': site.token})
    assert status == 200 and body == survey
    assert headers['Content-Disposition'] == (
        "attachment; filename=\"Survey _t_.pdf\"; "
        "filename*=UTF-8''Survey%20%C3%A9t%C3%A9.pdf")
    # The same name again replaces it.
    send(site, f'{url}/notes.txt', 'PUT', raw=b'hello again')
    assert send(site, f'{url}/notes.txt')[1][1] == b'hello again'
    for bad in ('.env', '..', 'a%2Fb', 'a%5Cb', 'con.txt', 'x%20', 'a%3Fb', 'x' * 121):
        status, body = send(site, f'{url}/{bad}', 'PUT', raw=b'x')
        assert status in (400, 404), (bad, status)
    assert send(site, f'{url}/missing.txt')[0] == 404
    assert send(site, f'{url}/missing.txt', 'DELETE')[0] == 404
    assert os.stat(folder).st_mtime_ns == when  # the folder still dates from its save
    assert not [n for n in os.listdir(folder / 'attachments') if n.endswith('.part')]
    # Not among the scan's own files (it's a folder), nor taken for a scan.
    detail = send(site, f'library/{scan}')[1]
    assert 'attachments' not in {f['name'] for f in detail['files']}
    assert sum(s['folder'].startswith('big_room') for s in send(site, 'library')[1]['scans']) == 1

    for name in ('a.TXT', 'notes.txt', 'Survey%20%C3%A9t%C3%A9.pdf'):
        status, body = send(site, f'{url}/{name}', 'DELETE')
        assert status == 200, body
    assert body['info_files'] == [] and not (folder / 'attachments').exists()
    assert os.stat(folder).st_mtime_ns == when


def test_files_are_checked(root, monkeypatch):
    folder = root / 'big_room'
    where = scaninfo.Place(folder)
    monkeypatch.setattr(scaninfo, 'MAX_FILES', 2)
    for name in ('a', 'b'):
        scaninfo.write_file(where, name, 1, lambda n: b'x')
    for name, length, code in (('c', 1, 409), ('a', scaninfo.FILE_MAX + 1, 413),
                               ('a', 10, 400)):  # 400: the upload stopped, so nothing changes
        try:
            scaninfo.write_file(where, name, length, lambda n: b'')
            raise AssertionError('took it')
        except scaninfo.HttpError as e:
            assert e.code == code, (name, e)
    with open(scaninfo.file_path(where, 'a'), 'rb') as f:
        assert f.read() == b'x'
    assert sorted(os.listdir(folder / 'attachments')) == ['a', 'b']
    assert not scaninfo.file_name('a/b') and not scaninfo.file_name('e\u0301')  # not NFC
    assert scaninfo.file_name('Cueva Pozu del Xitu – survey (2019).pdf')


def test_a_first_file_cut_short_leaves_no_folder_for_it(root):
    where = scaninfo.Place(root / 'big_room')
    before = snapshot(root)
    with pytest.raises(scaninfo.HttpError):
        scaninfo.write_file(where, 'plan.pdf', 10, lambda n: b'')
    assert snapshot(root) == before


def test_what_a_killed_editor_was_writing_is_removed(root):
    """At the next change to the scan's Info: a file being added is up to 500 MB. Not what
    another tab is still sending, nor a file of the user's with a name like it."""
    folder = root / 'big_room'
    where = scaninfo.Place(folder)
    scaninfo.write_file(where, 'plan.pdf', 1, lambda n: b'x')
    files = folder / 'attachments'
    left = [folder / '.info.json.0123abcd.part', files / '.survey.pdf.0123abcd.part']
    kept = [files / '.photo.jpg.89abcdef.part', folder / 'map.part', folder / '.big.pcd.part']
    for path in left + kept:
        path.write_bytes(b'half')
    for path in left + kept[1:]:
        os.utime(path, (1, 1))
    when = os.stat(folder).st_mtime_ns
    scaninfo.write(where, INFO)
    assert not any(path.exists() for path in left) and all(path.exists() for path in kept)
    assert os.stat(folder).st_mtime_ns == when


def test_files_in_a_read_only_folder(site, root):
    folder = root / 'merged_20261201_100000'
    scan = sid('merged_20261201_100000')
    assert send(site, f'library/{scan}/info/files/b.txt', 'PUT', raw=b'x')[0] == 200
    os.chmod(folder, stat.S_IREAD | stat.S_IEXEC)
    try:
        before = snapshot(root)
        status, body = send(site, f'library/{scan}/info/files/a.txt', 'PUT', raw=b'x')
        assert status == 409 and 'read-only' in body['error'], body
        # Its files' folder can still be written, but the page shows the Info as read-only.
        status, body = send(site, f'library/{scan}/info/files/b.txt', 'DELETE')
        assert status == 409 and 'read-only' in body['error'], body
        assert snapshot(root) == before
    finally:
        os.chmod(folder, stat.S_IRWXU)
