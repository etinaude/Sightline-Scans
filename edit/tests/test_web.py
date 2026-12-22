"""Tests for how the server hands out the built interface (web/build-editor).
Run: scripts/test.sh -k web"""

import errno
import json
import os
import sys
import time

import pytest

import server
import steps
from serving import raw, request, running, wait

PAGE = '<html><meta name="token" content="__TOKEN__" /><body>app</body></html>'


@pytest.fixture
def site(tmp_path, monkeypatch):
    """A server whose interface is a small fake build."""
    build = tmp_path / 'build-editor'
    (build / '_app' / 'immutable').mkdir(parents=True)
    (build / 'index.html').write_text(PAGE)
    (build / '_app' / 'immutable' / 'start.abc123.js').write_text('console.log(1)')
    (build / 'favicon.png').write_bytes(b'\x89PNG')
    (tmp_path / 'secret.txt').write_text('not yours')
    monkeypatch.setattr(server, 'WEB', str(build))
    with running(tmp_path / 'out') as app:
        yield app, build


def get(app, path, host=None):
    status, headers, body = request(app, path, headers={'Host': host} if host else None,
                                    timeout=10)
    return status, headers, body.decode(errors='replace')


def test_page_carries_this_runs_token(site):
    app, _ = site
    for path in ('/', '/index.html'):
        status, headers, body = get(app, path)
        assert status == 200 and headers['Content-Type'].startswith('text/html')
        assert app.token in body and '__TOKEN__' not in body
        assert headers['Cache-Control'] == 'no-store'


def test_app_paths_fall_back_to_the_page(site):
    app, _ = site
    status, _, body = get(app, '/library/some-cave')
    assert status == 200 and app.token in body


def test_assets_and_their_caching(site):
    app, _ = site
    status, headers, body = get(app, '/_app/immutable/start.abc123.js')
    assert status == 200 and body == 'console.log(1)'
    assert headers['Content-Type'].startswith('text/javascript')
    assert 'immutable' in headers['Cache-Control']
    status, headers, _ = get(app, '/favicon.png')
    assert status == 200 and headers['Content-Type'] == 'image/png'
    assert headers['Cache-Control'] == 'no-store'


def test_missing_asset_is_not_found(site):
    app, _ = site
    status, _, _ = get(app, '/_app/immutable/gone.js')
    assert status == 404


def test_nothing_outside_the_build(site):
    app, _ = site
    for path in ('/../secret.txt', '/%2E%2E/secret.txt', '/_app/%2E%2E/%2E%2E/secret.txt'):
        status, _, body = get(app, path)
        assert 'not yours' not in body
        assert status in (404, 200)  # 200 only for the page itself
        if status == 200:
            assert app.token in body


def test_wrong_host_is_refused(site):
    app, _ = site
    status, _, _ = get(app, '/', host=f'evil.example:{app.port}')
    assert status == 403


def test_api_still_needs_the_token(site):
    app, _ = site
    for query in ('', '?t=wrong', '?t=%E2%82%AC'):
        assert get(app, f'/api/jobs/x{query}')[0] == 403, query


def test_unbuilt_interface_says_how_to_build_it(site):
    app, build = site
    (build / 'index.html').unlink()
    status, _, body = get(app, '/')
    assert status == 503 and 'run.sh edit' in body


def test_save_levelling_is_checked():
    assert server._level(None) is None
    assert server._level({'up': [0, 0, 2]}) == {'up': [0.0, 0.0, 1.0], 'from': 'points'}
    for bad in ({'up': [0, 0]}, {'up': [0, 0, 0]}, {'up': ['x', 1, 1]},
                {'up': [float('nan'), 0, 1]}, {'nope': 1}, 'up'):
        with pytest.raises(server.HttpError):
            server._level(bad)


def send(app, path, method, body=b'', label=None):
    headers = {'X-Token': app.token, **({'X-Label': label} if label else {})}
    status, _, out = request(app, f'/api/{path}', method, body, headers, timeout=10)
    return status, json.loads(out or b'{}')


def test_a_scans_path_file_goes_beside_it(site):
    """map.pcd dropped with its map.path.csv: the path is sent after the cloud, and kept as
    the cloud's name with .path.csv, where the merge looks for it."""
    app, _ = site
    job = send(app, 'jobs', 'POST')[1]['id']
    assert send(app, f'jobs/{job}/files/f1/path', 'PUT', b'time,x,y,z\n')[0] == 409
    assert send(app, f'jobs/{job}/files/f1', 'PUT', b'pcd', 'trip%2Fmap.pcd')[0] == 200
    status, _ = send(app, f'jobs/{job}/files/f1/path', 'PUT', b'time,x,y,z\n0.1,0,0,0\n')
    assert status == 200
    cloud = app.job(job).files['f1']['path']
    with open(os.path.splitext(cloud)[0] + '.path.csv') as f:
        assert f.read() == 'time,x,y,z\n0.1,0,0,0\n'


def test_an_upload_that_fails_leaves_nothing(site, monkeypatch):
    app, _ = site
    job = send(app, 'jobs', 'POST')[1]['id']
    path = f'jobs/{job}/files/f1'
    assert raw(app, 'PUT', path, {'Content-Length': 100, 'X-Label': 'map.pcd'}, b'cut short') == 400

    def full(read, length, f):
        f.write(read(length))
        raise OSError(errno.ENOSPC, 'No space left on device')
    monkeypatch.setattr(server.scaninfo, 'receive', full)
    status, body = send(app, path, 'PUT', b'pcd', 'map.pcd')
    assert status == 500 and 'No space left' in body['error']
    assert app.job(job).files == {} and os.listdir(os.path.join(app.job(job).dir, 'inputs')) == []


def test_a_long_file_name_is_taken(site):
    """Longer than a disk's 255 bytes, once .path.csv is added."""
    app, _ = site
    job = send(app, 'jobs', 'POST')[1]['id']
    label = 'trip/' * 60 + 'x' * 250 + '.pcd'
    assert send(app, f'jobs/{job}/files/f1', 'PUT', b'pcd', label)[0] == 200
    assert send(app, f'jobs/{job}/files/f1/path', 'PUT', b'time,x,y,z\n')[0] == 200


def test_files_wait_for_the_step_running(site):
    """Named by the step running, not always the merge."""
    app, _ = site
    job = send(app, 'jobs', 'POST')[1]['id']
    with app.job(job).lock:
        app.job(job).state, app.job(job).task = 'running', 'walls'
    for path, method in (('files/f1', 'PUT'), ('files/f1/path', 'PUT'), ('files/f1', 'DELETE'),
                         ('run', 'POST')):
        status, body = send(app, f'jobs/{job}/{path}', method, b'{}', 'map.pcd')
        assert (status, body['error']) == (409, 'Wait for the walls to finish, or cancel it')


def test_a_malformed_request_gets_an_answer(site):
    app, _ = site
    job = send(app, 'jobs', 'POST')[1]['id']
    # A negative length would have the server wait for a body until the client hangs up.
    assert raw(app, 'POST', f'jobs/{job}/find', {'Content-Length': -1}, end=False, timeout=5) == 400
    assert raw(app, 'POST', f'jobs/{job}/find', {'Content-Length': 'many'}) == 411
    assert send(app, f'jobs/{job}?since=x', 'GET')[0] == 400


def test_ghost_level_is_a_whole_number(site):
    """finish.py reads the level as an integer: anything else would fail there, after the page
    was told it had started."""
    app, _ = site
    job = app.job(send(app, 'jobs', 'POST')[1]['id'])
    job.found = {'what': 'ghosts', 'dir': 'unused'}
    for bad in (True, 2.5, 0, 256, '3', [1]):
        with pytest.raises(server.HttpError) as e:
            app.drop(job, bad)
        assert e.value.code == 400, bad


def test_closing_stops_every_step(tmp_path, monkeypatch):
    """A step that doesn't stop when asked (one deep in an Open3D call) is killed, not left
    running after the editor has stopped."""
    monkeypatch.setattr(steps, 'GRACE', 0.5)
    app = server.App(str(tmp_path / 'out'), str(tmp_path / 'cache' / 'views'))
    job = app.new_job()
    stubborn = ('import signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); '
                'print("ready", flush=True); time.sleep(60)')
    job.begin('walls', [sys.executable, '-c', stubborn])
    try:
        assert job.proc.stdout.readline() == 'ready\n'
        app.close()
        job.proc.wait(timeout=2)  # killed already, so gone at once
    finally:
        job.proc.kill()
        job.proc.wait()
        job.proc.stdout.close()


def test_closing_starts_nothing_that_was_waiting(tmp_path):
    """Else the build after the one stopped would run on with no server to follow it."""
    app = server.App(str(tmp_path / 'out'), str(tmp_path / 'cache' / 'views'))
    for name in ('first', 'second'):
        command = f'open({str(tmp_path / name)!r}, "w").close(); import time; time.sleep(60)'
        with app.lock:
            app._queue(server.Build(name, [sys.executable, '-c', command],
                                    str(tmp_path / f'{name}.part'), str(tmp_path / 'made'), 0))
    first, second = app.builds.values()
    while not (tmp_path / 'first').exists():
        time.sleep(0.05)
    app.close()
    wait(first.status, timeout=10)
    app.builder.join(0.5)  # it waits for more to build: time enough to start the second
    assert second.proc is None and not (tmp_path / 'second').exists()


def test_merges_started_together_get_folders_of_their_own(tmp_path):
    """A merge's folder is only made when it gets that far: two started in the same second
    mustn't be given the same one."""
    app = server.App(str(tmp_path / 'out'), str(tmp_path / 'cache' / 'views'))
    try:
        assert app.next_out_dir() != app.next_out_dir()
    finally:
        app.close()


def test_a_step_that_cant_start_is_not_left_running(tmp_path):
    app = server.App(str(tmp_path / 'out'), str(tmp_path / 'cache' / 'views'))
    job = app.new_job()
    try:
        with job.lock, pytest.raises(FileNotFoundError):
            app._launch(job, 'walls', [str(tmp_path / 'gone')], 'unused', None)
        assert job.status()['state'] == 'idle'
    finally:
        app.close()


def test_a_result_that_cant_be_used_fails_the_step(tmp_path):
    """Not left showing as running for ever."""
    app = server.App(str(tmp_path / 'out'), str(tmp_path / 'cache' / 'views'))
    job = app.new_job()

    def unusable(done):
        raise server.HttpError(409, 'This scan has no point cloud to show')
    try:
        with job.lock:
            app._launch(job, 'save', [sys.executable, '-c', 'print(\'{"done": {}}\')'], 'unused',
                        unusable)
        state = wait(job.status, ('running',), 10, what='save')
        assert state['state'] == 'failed' and 'no point cloud' in state['error']
    finally:
        app.close()


@pytest.mark.parametrize('ended', ['failed', 'cancelled'])
def test_a_step_that_doesnt_finish_leaves_nothing(tmp_path, ended):
    """A clean-up cut short may have written gigabytes of the map."""
    app = server.App(str(tmp_path / 'out'), str(tmp_path / 'cache' / 'views'))
    job = app.new_job()
    out = job.next_dir('stage')
    step = f'import os, time; os.mkdir({out!r}); ' + (
        'time.sleep(60)' if ended == 'cancelled' else 'exit(1)')
    try:
        with job.lock:
            app._launch(job, 'cut', [sys.executable, '-c', step], out, None)
        if ended == 'cancelled':
            wait(lambda: {'state': os.path.isdir(out)}, (False,), 10, 0.05)
            app.cancel(job)
        assert wait(job.status, ('running',), 10)['state'] == ended
        wait(lambda: {'state': os.path.isdir(out)}, (True,), 10, 0.05)
    finally:
        app.close()


def test_serve_opens_localhost(monkeypatch, tmp_path, capsys):
    """Firebase sign-in allows localhost, not 127.0.0.1."""
    def stop(self):
        raise KeyboardInterrupt  # as Ctrl-C would
    monkeypatch.setattr(server.ThreadingHTTPServer, 'serve_forever', stop)
    monkeypatch.setattr(server.signal, 'signal', lambda *args: None)  # leave pytest's alone
    server.serve(str(tmp_path / 'maps'), 0, False)
    out = capsys.readouterr().out
    assert 'http://localhost:' in out and '127.0.0.1' not in out
