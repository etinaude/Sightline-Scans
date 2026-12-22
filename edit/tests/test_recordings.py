"""Tests for the raw recordings: finding each session's bag in out_root (recordings.py), knowing
which a scan was made from, and compressing one to publish (publish.py recording, and the server
routes that do it outside out_root).
Run: scripts/test.sh -k recording"""

import json
import os

import zstandard

import cloudio
import publish
import recordings
from serving import api, running, wait
from test_library import blob

START = 1797027586467716554


def bag(folder, start=START, lidar=recordings.RIG_LIDAR, data=b'\x89MCAP0\r\n' + bytes(5000)):
    """A closed ROS 2 bag in folder, as the rig records it (metadata.yaml cut to what's read)."""
    os.makedirs(folder)
    with open(os.path.join(folder, 'metadata.yaml'), 'w') as f:
        f.write(f"""rosbag2_bagfile_information:
  version: 9
  storage_identifier: mcap
  duration:
    nanoseconds: 1959961360869
  starting_time:
    nanoseconds_since_epoch: {start}
  message_count: 3
  topics_with_message_count:
    - topic_metadata:
        name: /livox/lidar
        type: {lidar}
  files:
    - path: bag_0.mcap
      starting_time:
        nanoseconds_since_epoch: {start + 5}
      duration:
        nanoseconds: 7
""")
    with open(os.path.join(folder, 'bag_0.mcap'), 'wb') as f:
        f.write(data)
    return folder


def test_finds_each_recording_once_by_when_it_started(tmp_path):
    root = tmp_path / 'cave_maps'
    bag(root / 'trip1' / 'bag')
    bag(root / 'Migovec' / 'trip2' / 'bag', START + 1)
    bag(root / 'trip1_glim' / 'pointcloud2', lidar='sensor_msgs/msg/PointCloud2')  # a copy
    bag(root / 'a' / 'b' / 'c' / 'bag', START + 2)  # too deep to look
    os.makedirs(root / 'trip3' / 'bag')  # still recording: no metadata.yaml
    (root / 'trip3' / 'bag' / 'bag_0.mcap').write_bytes(b'x')
    found = recordings.find(root)
    assert [(r['id'], r['folder'], r['name']) for r in found] == [
        (str(START), 'trip1', 'trip1'), (str(START + 1), 'Migovec/trip2', 'trip2')]
    assert found[0]['duration_s'] == 1960.0 and found[0]['rig']
    assert found[0]['files'] == [{'name': 'bag_0.mcap', 'size': 5008}]


def test_a_scan_knows_the_recordings_it_was_made_from(tmp_path):
    root = tmp_path / 'cave_maps'
    bag(root / 'trip1' / 'bag')
    bag(root / 'trip2' / 'bag', START + 1)
    os.makedirs(root / 'trip1_glim')
    os.makedirs(root / 'joined')
    recordings.write_links(root / 'joined', [str(START), str(START + 1)])
    os.makedirs(root / 'trimmed')
    made = recordings.made_from
    assert made(root, root / 'trip1') == [str(START)]
    assert made(root, root / 'trip1_glim') == [str(START)]  # process.sh's map of trip1
    assert made(root, root / 'joined') == [str(START), str(START + 1)]
    # A saved edit: what its save noted, else back through what it was edited from.
    assert made(root, root / 'trimmed', {'recordings': [str(START + 1)]}) == [str(START + 1)]
    assert made(root, root / 'trimmed', {'edited_from': 'joined'}) == [str(START),
                                                                        str(START + 1)]
    assert made(root, root / 'trimmed', {'edited_from': 'trimmed'}) == []  # no loop
    assert made(root, root / 'trimmed', {'edited_from': '../../etc'}) == []  # not outside
    assert made(root, root / 'trimmed', {'recordings': ['1; rm', None, '']}) == []


def test_recording_compresses_to_the_very_bytes_recorded(tmp_path):
    data = os.urandom(3000) + bytes(40 << 20)  # past one progress block
    src = bag(tmp_path / 'bag', data=data)
    out = tmp_path / 'out'
    events = []
    publish.run_recording(type('A', (), {'bag': src, 'out': str(out)}),
                          lambda m, p=None: events.append(p))
    manifest = json.loads((out / 'manifest.json').read_text())
    assert manifest['format'] == publish.FORMAT
    assert manifest['files'] == [
        {'name': 'metadata.yaml', 'size': os.path.getsize(src / 'metadata.yaml'),
         'contentType': 'application/yaml'},
        {'name': 'bag_0.mcap.zst', 'size': os.path.getsize(out / 'bag_0.mcap.zst'),
         'contentType': 'application/zstd'}]
    assert (out / 'metadata.yaml').read_bytes() == (src / 'metadata.yaml').read_bytes()
    packed = (out / 'bag_0.mcap.zst').read_bytes()
    assert len(packed) < len(data) / 10
    assert zstandard.ZstdDecompressor().decompress(packed) == data
    assert len(events) == 3 and events == sorted(events)


def test_recording_refuses_an_unfinished_bag(tmp_path):
    os.makedirs(tmp_path / 'bag')
    (tmp_path / 'bag' / 'bag_0.mcap').write_bytes(b'x')
    assert publish.main(['recording', str(tmp_path / 'bag'), str(tmp_path / 'out')]) == 1


def test_server_lists_compresses_and_serves_recordings(tmp_path):
    root = tmp_path / 'cave_maps'
    bag(root / 'trip1' / 'bag', data=b'ros' * 1000)
    bag(root / 'trip2' / 'bag', START + 1)
    cloudio.write_pcd(str(root / 'trip1' / 'map.pcd'), *blob(300))
    with running(root, tmp_path / 'cache' / 'views') as app:
        scans = json.loads(api(app, 'library')[2])['scans']
        trip1 = next(s for s in scans if s['folder'] == 'trip1')
        listed = json.loads(api(app, f'library/{trip1["id"]}/recordings')[2])
        assert [r['folder'] for r in listed['recordings']] == ['trip1', 'trip2']
        assert listed['linked'] == [str(START)]
        assert set(listed['recordings'][0]) == {'id', 'name', 'folder', 'duration_s', 'files'}

        base = f'recordings/{START}'
        assert json.loads(api(app, base)[2]) == {'state': 'none'}
        assert api(app, f'{base}/bag_0.mcap.zst')[0] == 404  # not compressed yet
        assert json.loads(api(app, base, 'POST')[2])['state'] in ('queued', 'running', 'done')
        state = wait(lambda: json.loads(api(app, base)[2]))
        assert state['state'] == 'done', state
        names = [f['name'] for f in state['manifest']['files']]
        assert names == ['metadata.yaml', 'bag_0.mcap.zst']
        status, headers, body = api(app, f'{base}/bag_0.mcap.zst')
        assert status == 200 and headers['Content-Type'] == 'application/zstd'
        assert zstandard.ZstdDecompressor().decompress(body) == b'ros' * 1000
        # In the publish cache, never in out_root.
        assert sorted(os.listdir(root / 'trip1' / 'bag')) == ['bag_0.mcap', 'metadata.yaml']
        assert not os.path.realpath(app.builds.publish_cache).startswith(os.path.realpath(root))
        # Only the manifest's files, and only listed recordings.
        for name in ('manifest.json', '..%2F..%2Ftrip1%2Fmap.pcd', 'bag_0.mcap'):
            assert api(app, f'{base}/{name}')[0] == 404, name
        assert api(app, 'recordings/123/x')[0] == 404
        assert api(app, 'recordings/..%2F..', 'POST')[0] == 404
        assert api(app, base, token=False)[0] == 403
        assert api(app, f'{base}/cancel', 'POST')[0] == 200


def test_an_edited_save_keeps_the_recordings(tmp_path):
    """Saved from a scan opened in the library, a scan notes its recordings in report.json, so it
    keeps them when either folder is renamed."""
    import server
    root = tmp_path / 'cave_maps'
    bag(root / 'trip1' / 'bag')
    cloudio.write_pcd(str(root / 'trip1' / 'map.pcd'), *blob(300))
    app = server.App(str(root), str(tmp_path / 'views'))
    try:
        scan = next(s for s in app.library.refresh() if s.rel == 'trip1')
        app.library.view_file = lambda s, name: str(tmp_path / 'views' / 'x' / name)
        job, _ = app.edit(scan)
        assert job.prior['recordings'] == [str(START)]
    finally:
        app.close()
