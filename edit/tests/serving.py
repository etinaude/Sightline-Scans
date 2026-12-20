"""The editor's server in a test (server.py, on a free port), and requests to it."""

import contextlib
import json
import threading
import time
import urllib.error
import urllib.request

import server


@contextlib.contextmanager
def running(root, cache=None):
    """The server for out_root `root` (and view cache `cache`), running: its App."""
    httpd, app = server.make_server(str(root), 0, cache=None if cache is None else str(cache))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    try:
        yield app
    finally:
        httpd.shutdown()
        httpd.server_close()
        app.close()


def request(app, path, method='GET', data=None, headers=None, timeout=60):
    """(status, headers, body) of a request for path, error statuses included."""
    req = urllib.request.Request(f'http://127.0.0.1:{app.port}{path}', data=data, method=method,
                                 headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.headers, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.headers, e.read()


def api(app, path, method='GET', body=None, token=True, raw=None, ctype=None):
    """(status, headers, body) of /api/path: body sent as JSON, or raw as it is; a POST with
    neither sends {}."""
    data = json.dumps(body).encode() if body is not None else raw
    if data is None and method == 'POST':
        data = b'{}'
    headers = {'X-Token': app.token} if token else {}
    if ctype:
        headers['Content-Type'] = ctype
    return request(app, f'/api/{path}', method, data, headers)


def decoded(status, headers, body):
    """A response's JSON, parsed, or its body as it is."""
    return status, (json.loads(body) if headers['Content-Type'] == 'application/json' else body)


def wait(state, busy=('queued', 'running'), timeout=120, every=0.2, what='build'):
    """state() once its 'state' is no longer one of busy."""
    end = time.time() + timeout
    while time.time() < end:
        s = state()
        if s['state'] not in busy:
            return s
        time.sleep(every)
    raise AssertionError(f'{what} did not finish')
