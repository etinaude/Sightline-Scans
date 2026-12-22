"""The editor's server: a small web server on 127.0.0.1 (opened as localhost, the name Firebase
sign-in allows) with the interface, the editor build of the Svelte app in web/, and its API. This
module is the requests, and what they may say; the work is in

- jobs.py: a merge of the dropped files, or a scan opened to edit, and the finishing steps on it;
- library.py: the scans saved in out_root, listed and opened;
- builds.py: what's made in the cache: view files, and what a scan is published as;
- info.py: a scan's Info and markers, the only things written in a saved scan's folder.

Anything slow or heavy is a subprocess (steps.py), so it can be cancelled, and a crash can't take
the server down. Publishing is only prepared here: the page uploads to Firebase itself.

Only this computer can reach the server. API calls need the token embedded in the page, and the
Host header must be this server's own address, so other web pages can't drive it.
"""

import contextlib
import json
import math
import os
import re
import secrets
import shutil
import signal
import subprocess
import tempfile
import threading
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, unquote, urlsplit

import cloudio
import info as scaninfo
import publish
import recordings
import steps
from builds import Builds
from info import HttpError
from jobs import Job, suggest_name
from library import VIEW_FILES, Library
from walls import DETAILS as WALL_DETAILS

WEB = os.path.join(steps.HERE, 'web', 'build-editor')  # the editor's build (web/, by edit.sh)
MIME = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
        '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
        **scaninfo.PHOTO_TYPES, **publish.TYPES}
NOT_BUILT = ("The interface isn't built. Start it with ./run.sh edit, which builds it (with "
             "Bun) the first time.")
BINARY = 'application/octet-stream'
ID = re.compile(r'^[A-Za-z0-9_-]{1,40}\Z')
PATH_MAX = 64 << 20  # bytes in an uploaded path file: 10 h of FAST-LIO's is about 20 MB
PUBLISH_FILES = ('raw.laz', 'small.laz', 'view.json', 'view.bin.gz', 'mesh.json', 'mesh.bin.gz',
                 'thumb.png', 'manifest.json')
FOREVER = 'private, max-age=31536000, immutable'  # for a file whose address changes when it does


class App:
    def __init__(self, out_root, cache=None):
        self.out_root = os.path.expanduser(out_root or '~/cave_maps')
        self.token = secrets.token_urlsafe(24)
        self.jobs = {}
        self.lock = threading.Lock()
        self.port = None
        self.library = Library(self.out_root, cache)
        self.tmp = _work_dir(os.path.join(os.path.dirname(self.library.cache), 'work'))
        cloudio.remove_parts(self.out_root)  # saves and merges cut off by a crash
        self.builds = Builds(self.library, self.jobs)
        self.out_dirs = set()     # merge folders handed out, made only once a merge gets there

    def new_job(self):
        job = Job(self.tmp)
        with self.lock:
            self.jobs[job.id] = job
        return job

    def job(self, job_id):
        job = self.jobs.get(job_id)
        if job is None:
            raise HttpError(404, 'No such merge; reload the page')
        return job

    def next_out_dir(self):
        base = os.path.join(self.out_root, time.strftime('merged_%Y%m%d_%H%M%S'))
        path, n = base, 1
        with self.lock:
            while os.path.exists(path) or path in self.out_dirs:
                n += 1
                path = f'{base}_{n}'
            self.out_dirs.add(path)
        return path

    def edit(self, scan):
        """A job that starts from a library scan, shown from its prepared view files."""
        if not scan.cloud:
            raise HttpError(409, 'This scan has no point cloud to edit')
        if scan.kind == 'saving':
            raise HttpError(409, "This scan is still being saved; open it when it's done")
        build = self.builds.view(scan)
        view = self.library.view_file(scan, 'view.json')
        if view is None:
            raise HttpError(409, 'Its view is still being prepared; edit it when it opens'
                            if build and build.under_way
                            else "Its view isn't prepared yet: prepare it, then edit it")
        job = self.new_job()
        job.open_scan(scan, os.path.dirname(view),
                      recordings.made_from(self.out_root, scan.dir, scan.report))
        return job

    def prepare_saved(self, name):
        """The view files of a scan just saved, so it opens at once from the Scans page."""
        scan = next((s for s in self.library.refresh() if s.rel == name), None)
        if scan and scan.key:
            self.builds.prepare(scan, background=True)

    def close(self):
        self.builds.close()
        builds = self.builds.latest.values()
        steps.close([*self.jobs.values(), *builds])
        for build in builds:  # half-made: GBs for a publish
            shutil.rmtree(build.tmp, ignore_errors=True)
        shutil.rmtree(self.tmp, ignore_errors=True)


def _work_dir(root):
    """A folder for this server's merges: dropped files, and a copy of the map per clean-up
    step, so many GB. On the disk, not in /tmp, which is often in memory. Folders left by a
    server that's no longer running (killed, or a power cut) are removed."""
    os.makedirs(root, exist_ok=True)
    for entry in os.scandir(root):
        pid = entry.name.split('-', 1)[0]
        if pid.isdigit() and not cloudio.running(int(pid)):
            shutil.rmtree(entry.path, ignore_errors=True)
    return tempfile.mkdtemp(prefix=f'{os.getpid()}-', dir=root)


def _reveal(folder):
    """Open folder in the desktop's file manager."""
    subprocess.Popen(['xdg-open', folder], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                     stderr=subprocess.DEVNULL, start_new_session=True)


def _level(value):
    """The levelling the page sends ({up: [x, y, z], from}), checked; None for none."""
    if value is None:
        return None
    try:
        up = [float(v) for v in value['up']]
        length = math.sqrt(sum(v * v for v in up))
    except (TypeError, KeyError, ValueError):
        raise HttpError(400, 'Bad levelling')
    if len(up) != 3 or not math.isfinite(length) or length < 1e-6:
        raise HttpError(400, 'Bad levelling')
    source = value.get('from')
    return {'up': [v / length for v in up],
            'from': source if source in ('points', 'saved') else 'points'}


def _share(value):
    """A share of a scan's timeline from the page (0-1), or None if not given."""
    if value is None:
        return None
    if not _between(value, 0, 1):
        raise HttpError(400, 'Where to cut must be a share of the scan, from 0 to 1')
    return float(value)


def _between(value, low, high):
    return (isinstance(value, (int, float)) and not isinstance(value, bool)
            and low <= value <= high)


def _numbers(value, count):
    """Whether value is a list of `count` finite numbers."""
    return isinstance(value, list) and len(value) == count and all(
        _between(v, -1e12, 1e12) for v in value)


def _outlines(value):
    """Outlines drawn on the view, from the page (see finish.inside)."""
    if not isinstance(value, list) or not 1 <= len(value) <= 500:
        raise HttpError(400, 'Draw round something first')
    for o in value:
        good = (isinstance(o, dict) and o.get('op') in ('add', 'take', 'invert')
                and isinstance(o.get('planes'), list) and len(o['planes']) <= 8
                and all(_numbers(p, 4) for p in o['planes']) and _numbers(o.get('shades'), 2)
                and (o.get('shown') is None or _between(o['shown'], 0, 1e12)))
        if good and o['op'] != 'invert':
            polygon = o.get('polygon')
            good = (_numbers(o.get('matrix'), 16) and isinstance(polygon, list)
                    and 3 <= len(polygon) <= 2000 and all(_numbers(c, 2) for c in polygon))
        if not good:
            raise HttpError(400, 'Bad outline')
    return value


def _spacing(value, text=False):
    """The small copy's point spacing: centimetres from 0.5 to 100, to the millimetre (the page
    sends a JSON number, the query string text)."""
    spacing = publish.parse_spacing(value) if text or not isinstance(value, str) else None
    if spacing is None:
        raise HttpError(400, 'Spacing must be a number of centimetres from 0.5 to 100, to the '
                             'millimetre')
    return spacing


def _check_changeable(scan):
    """A 409 if the scan's Info and markers can't be changed (Scan.info_problem)."""
    if scan.info_problem:
        raise HttpError(409, scan.info_problem)


def _attachment(name):
    """Content-Disposition to save a file as name: an ASCII name for old browsers, and the real
    one (RFC 6266), so any name fits in a header."""
    plain = re.sub(r'[^\x20-\x7e]|["\\]', '_', name)
    return f"attachment; filename=\"{plain}\"; filename*=UTF-8''{quote(name, safe='')}"


def _found(path, missing):
    if path is None:
        raise HttpError(404, missing)
    return path


def _text(value, most):
    """A free-text field from the page: a string, trimmed and capped."""
    return value.strip()[:most] if isinstance(value, str) else ''


class Handler(BaseHTTPRequestHandler):
    server_version = 'map_merge'
    protocol_version = 'HTTP/1.1'
    app = None  # set by make_server()

    def log_message(self, fmt, *args):
        pass

    def _handle(self):
        self.answered = False
        try:
            self._route()
        except ConnectionError:
            self.close_connection = True
        except Exception as e:  # report it rather than drop the connection
            self.close_connection = True  # an unread request body must not be parsed as a request
            if self.answered:  # part way through a file: an error here would be saved as part of it
                return
            code, msg = ((e.code, str(e)) if isinstance(e, HttpError) else
                         (500, f'{type(e).__name__}: {e}'))
            with contextlib.suppress(ConnectionError):  # the client has gone
                self._send({'error': msg}, code=code)

    do_GET = do_HEAD = do_POST = do_PUT = do_DELETE = _handle

    def _head(self, code, ctype, length, cache, headers=()):
        self.answered = True
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(length))
        self.send_header('Cache-Control', cache)
        self.send_header('X-Content-Type-Options', 'nosniff')
        for k, v in headers:
            self.send_header(k, v)
        self.end_headers()

    def _send(self, body, ctype='application/json', code=200):
        data = (body if isinstance(body, str) else json.dumps(body)).encode()
        self._head(code, ctype, len(data), 'no-store')
        if self.command != 'HEAD':
            self.wfile.write(data)

    def _send_file(self, path, ctype=None, save_as=None, cache='no-store'):
        """A file, of the type its name says unless given; save_as: to download, by this name."""
        with open(path, 'rb') as f:
            self._head(200, ctype or MIME.get(os.path.splitext(path)[1], BINARY),
                       os.fstat(f.fileno()).st_size, cache,
                       [('Content-Disposition', _attachment(save_as))] if save_as else ())
            if self.command != 'HEAD':
                shutil.copyfileobj(f, self.wfile, 1 << 20)

    def _route(self):
        app = self.app
        if self.headers.get('Host', '') not in (f'127.0.0.1:{app.port}', f'localhost:{app.port}'):
            raise HttpError(403, 'Wrong host')
        url = urlsplit(self.path)
        parts = [unquote(p) for p in url.path.split('/') if p]
        query = {name: values[0] for name, values in parse_qs(url.query).items()}
        method = 'GET' if self.command == 'HEAD' else self.command

        if parts[:1] != ['api']:
            if method != 'GET':
                raise HttpError(404, 'Not found')
            return self._web(parts)

        token = self.headers.get('X-Token') or (query.get('t', '') if method == 'GET' else '')
        if not secrets.compare_digest(token.encode(), app.token.encode()):  # a str must be ASCII
            raise HttpError(403, 'Bad token; reload the page')
        match (method, *parts[1:]):
            case 'POST', 'jobs':
                return self._send({'id': app.new_job().id})
            case _, 'jobs', job_id, *rest:
                return self._job(app.job(job_id), method, rest, query)
            case 'GET', 'library':
                return self._list_scans()
            case _, 'library', scan_id, *rest if scan := app.library.get(scan_id):
                return self._scan(scan, method, rest, query)
            case _, 'library', *_:
                raise HttpError(404, 'No such scan: it may have been moved or deleted')
            case _, 'recordings', rid, *rest:
                return self._recording(rid, method, rest)
        raise HttpError(404, 'Not found')

    def _web(self, parts):
        """The interface's files. Any other path is one of the app's own pages, which all start
        from index.html (with this run's token in it)."""
        root = os.path.realpath(WEB)
        if parts and parts != ['index.html']:
            path = os.path.realpath(os.path.join(root, *parts))
            if path.startswith(root + os.sep) and os.path.isfile(path):
                # Names under _app/immutable change whenever their contents do.
                immutable = parts[:2] == ['_app', 'immutable']
                return self._send_file(path, cache=FOREVER if immutable else 'no-store')
            if '.' in parts[-1]:
                raise HttpError(404, 'Not found')
        try:
            with open(os.path.join(root, 'index.html'), encoding='utf-8') as f:
                page = f.read().replace('__TOKEN__', self.app.token)
        except FileNotFoundError:
            return self._send(NOT_BUILT, MIME['.txt'], 503)
        return self._send(page, MIME['.html'])

    def _job(self, job, method, parts, query):
        """A merge, or a scan opened to edit, and the finishing steps on it."""
        match (method, *parts):
            case ('GET',):
                try:
                    since = int(query.get('since', 0))
                except ValueError:
                    raise HttpError(400, 'since must be a whole number')
                return self._send({**job.status(max(since, 0)), 'out_root': self.app.out_root})
            case 'PUT', 'files', fid if ID.match(fid):
                length = self._length()
                label = unquote(self.headers.get('X-Label', '')).strip() or 'scan'
                added = job.add_file(fid, label, length, self.rfile.read)
                return self._send({'id': fid, 'label': added['label'], 'size': added['size']})
            case 'PUT', 'files', fid, 'path' if ID.match(fid):
                length = self._length()
                if length > PATH_MAX:
                    raise HttpError(413, 'That path file is too big')
                job.add_path(fid, self._read(length, 'Path'))
            case 'DELETE', 'files', fid if ID.match(fid):
                job.remove_file(fid)
            case 'POST', 'run':
                self._merge(job)
            case 'POST', 'cancel':
                job.cancel()
            case 'POST', 'find':
                what = self._json_body().get('what')
                if what not in ('strays', 'ghosts'):
                    raise HttpError(400, 'Look for strays or ghosts')
                job.find(what)
            case 'POST', 'drop':
                job.drop(self._json_body().get('level'))
            case 'POST', 'area':
                job.area(_outlines(self._json_body().get('outlines')))
            case 'POST', 'cut':
                body = self._json_body()
                start, end = _share(body.get('from')), _share(body.get('to'))
                if (start is None and end is None) or (1 if end is None else end) <= (start or 0):
                    raise HttpError(400, 'Cut the start or the end, leaving some of the scan')
                job.cut(start, end)
            case 'POST', 'walls':
                detail = self._json_body().get('detail', 'normal')
                if detail not in WALL_DETAILS:
                    raise HttpError(400, f"Detail must be {', '.join(WALL_DETAILS)}")
                job.walls(detail)
            case 'POST', 'undo':
                job.undo()
            case 'POST', 'save':
                body = self._json_body()
                name = body.get('name')
                job.save(self.app.out_root, name if isinstance(name, str) else '',
                         _level(body.get('level')),
                         _text(body.get('cave'), scaninfo.TEXTS['cave']),
                         _text(body.get('notes'), scaninfo.TEXTS['notes']),
                         lambda: self.app.prepare_saved(name))
            case 'POST', 'reveal':
                folder = (job.saved_dir if self._json_body().get('what') == 'final'
                          else job.merged_dir)
                if not folder or not os.path.isdir(folder):
                    raise HttpError(404, 'No output folder')
                _reveal(folder)
            case 'GET', ('view.json' | 'view.bin' | 'found.bin' | 'mesh.json' | 'mesh.bin') as name:
                return self._send_file(job.file(name))
            case 'GET', 'download', ('merged.pcd' | 'merged.ply' | 'report.json') as name:
                path = job.merged_dir and os.path.join(job.merged_dir, name)
                if not path or not os.path.isfile(path):
                    raise HttpError(404, 'No merged file to download')
                return self._send_file(path, save_as=name)
            case _:
                raise HttpError(404, 'Not found')
        return self._send({'ok': True})

    def _merge(self, job):
        opts = self._json_body()
        try:
            voxel = float(opts.get('voxel') or 0)
            min_overlap = float(opts.get('min_overlap', 5))
            resolution = float(opts.get('resolution', 0.02))
        except (TypeError, ValueError):
            raise HttpError(400, 'Settings must be numbers')
        if not (0 <= voxel <= 5 and 0 <= min_overlap <= 100 and 0 <= resolution <= 1):
            raise HttpError(400, 'Settings out of range')
        order = opts.get('order') or []
        if not isinstance(order, list) or not all(isinstance(f, str) for f in order):
            raise HttpError(400, 'Bad file order')
        job.merge(order, voxel, min_overlap, resolution, self.app.next_out_dir)

    def _list_scans(self):
        library, builds = self.app.library, self.app.builds
        scans = []
        for scan in library.refresh():
            s = scan.summary(library.cache)
            if s['viewable'] and not s['ready']:
                try:  # one scan that can't be read (vanished, a dead link) isn't the list's
                    build = builds.prepare(scan, background=True)
                except (HttpError, OSError):
                    build = None
                s['building'] = build.state if build else None
            scans.append(s)
        return self._send({'root': self.app.out_root, 'scans': scans})

    def _scan(self, scan, method, parts, query):
        """A scan in the library. Nothing here writes in its folder but its Info and markers."""
        app, library = self.app, self.app.library
        match (method, *parts):
            case ('GET',):
                build = app.builds.view(scan)
                return self._send({**scan.details(library.cache),
                                   'build': build.status() if build else None})
            case 'POST', 'prepare':
                build = app.builds.prepare(scan)
                return self._send(build.status() if build else {'state': 'done'})
            case 'GET', 'build':
                if build := app.builds.view(scan):
                    return self._send(build.status())
                ready = library.view_file(scan, 'view.json') is not None
                return self._send({'state': 'done' if ready else 'none'})
            case 'POST', 'cancel':
                app.builds.cancel_view(scan)
            case 'POST', 'edit':
                job = app.edit(scan)
                return self._send({'id': job.id, 'suggested': suggest_name(app.out_root, scan)})
            case 'POST', 'reveal':
                _reveal(scan.dir)
            case 'GET', name if name in VIEW_FILES:
                path = _found(library.view_file(scan, name),
                              'No walls' if name == 'mesh.json' else 'Not prepared yet')
                # A thumbnail asked for by its cache key never changes.
                same = name == 'thumb.png' and query.get('k', '') == scan.key
                return self._send_file(path, cache=FOREVER if same else 'no-store')
            case 'GET', 'file', name:
                path = _found(library.scan_file(scan, name), 'No such file in this scan')
                return self._send_file(path, BINARY, name)
            case 'GET', 'photos', name:
                path = _found(library.photo(scan, name), 'No such photo in this scan')
                return self._send_file(path, cache=FOREVER)  # a new photo gets a new name
            case 'POST', 'photos':  # on no marker until the markers are put
                data = self._photo()
                _check_changeable(scan)
                return self._send({'name': scaninfo.add_marker_photo(scan.place, data)})
            case 'PUT', 'markers':
                body = self._json_body()
                _check_changeable(scan)
                scan.markers = scaninfo.set_markers(scan.place, body.get('markers'))
                return self._send(scan.marker_details())
            case _, 'info', *rest:
                return self._info(scan, method, rest)
            case _, 'publish', *rest:
                return self._publish(scan, method, rest, query)
            case 'GET', 'recordings':
                return self._send(app.builds.list_recordings(scan))
            case _:
                raise HttpError(404, 'Not found')
        return self._send({'ok': True})

    def _info(self, scan, method, parts):
        """The Info tab's info.json, photos (the entrance's, and the Publish tab's cover) and
        files (info.py). The answer to a change is the Info as it now is."""
        library, where = self.app.library, scan.place
        match (method, *parts):
            case ('GET',):
                pass
            case 'GET', key if key in scaninfo.PHOTO_STEMS:
                return self._send_file(_found(library.info_photo(scan, key), 'No photo'))
            case 'GET', 'files', name:
                path = _found(library.info_file(scan, name), 'No such file')
                return self._send_file(path, BINARY, name)
            case ('PUT',):
                body = self._json_body()
                _check_changeable(scan)
                scaninfo.write(where, body)
            case 'PUT', key if key in scaninfo.PHOTO_STEMS:
                data = self._photo()
                _check_changeable(scan)
                scaninfo.write_photo(where, data, key)
            case 'DELETE', key if key in scaninfo.PHOTO_STEMS:
                _check_changeable(scan)
                scaninfo.remove_photo(where, key)
            case 'PUT', 'files', name:
                _check_changeable(scan)
                scaninfo.write_file(where, name, self._length(), self.rfile.read)
            case 'DELETE', 'files', name:
                _check_changeable(scan)
                scaninfo.remove_file(where, name)
            case _:
                raise HttpError(404, 'Not found')
        state = scan.info_state()
        scan.set_info(state['info'])
        return self._send({**state, 'name': scan.name(), 'cave': scan.detail('cave'),
                           'notes': scan.detail('notes'), 'tags': scan.tags})

    def _publish(self, scan, method, parts, query):
        """A scan's copies for the online library, which the page uploads."""
        builds = self.app.builds
        if (method, *parts) == ('POST',):
            spacing = _spacing(self._json_body().get('spacing', publish.SPACING))
            builds.publish(scan, spacing)
            return self._send(builds.publish_state(scan, spacing))
        spacing = _spacing(query.get('spacing', str(publish.SPACING)), text=True)
        match (method, *parts):
            case ('GET',):
                return self._send(builds.publish_state(scan, spacing))
            case 'POST', 'cancel':
                builds.cancel_publish(scan, spacing)
                return self._send({'ok': True})
            case 'GET', name:
                if name not in PUBLISH_FILES:
                    raise HttpError(404, 'No such file to publish')
                return self._send_file(_found(
                    builds.publish_file(scan, spacing, name),
                    'No walls to publish' if name.startswith('mesh.') else 'Not prepared yet'))
        raise HttpError(404, 'Not found')

    def _recording(self, rid, method, parts):
        """A raw recording to publish, compressed; rid is from the latest list of a scan's."""
        builds = self.app.builds
        match (method, *parts):
            case ('POST',):
                builds.compress(rid)
                return self._send(builds.recording_state(rid))
            case ('GET',):
                return self._send(builds.recording_state(rid))
            case 'POST', 'cancel':
                builds.cancel_recording(rid)
                return self._send({'ok': True})
            case 'GET', name:
                return self._send_file(_found(builds.recording_file(rid, name),
                                              'Not compressed yet'))
        raise HttpError(404, 'Not found')

    def _length(self):
        """The Content-Length an upload must have."""
        try:
            length = int(self.headers.get('Content-Length', ''))
        except ValueError:
            raise HttpError(411, 'Content-Length required')
        if length < 0:  # rfile.read would wait for the client to close
            raise HttpError(400, 'Bad Content-Length')
        return length

    def _read(self, length, what):
        """The request's body, which must be length bytes."""
        data = self.rfile.read(length)
        if len(data) < length:
            raise HttpError(400, f'{what} upload interrupted')
        return data

    def _photo(self):
        length = self._length()
        scaninfo.check_photo_size(length)
        return self._read(length, 'Photo')

    def _json_body(self):
        length = self._length() if self.headers.get('Content-Length') else 0
        if length > 1 << 20:
            raise HttpError(413, 'Request too large')
        try:
            body = json.loads(self.rfile.read(length) or b'{}')
        except ValueError:
            raise HttpError(400, 'Bad JSON')
        if not isinstance(body, dict):
            raise HttpError(400, 'Bad JSON')
        return body


def make_server(out_root, port, cache=None):
    """The HTTP server and its App, on port (or any free port if that one is busy)."""
    app = App(out_root, cache)
    handler = type('BoundHandler', (Handler,), {'app': app})
    httpd = None
    for p in (port, 0):
        try:
            httpd = ThreadingHTTPServer(('127.0.0.1', p), handler)
            break
        except OSError as e:
            if p == 0:
                raise
            print(f'Port {p} is busy ({e.strerror}), so using another one.')
    httpd.daemon_threads = True
    app.port = httpd.server_address[1]
    return httpd, app


def serve(out_root, port, open_browser):
    """Run the interface until Ctrl-C."""
    httpd, app = make_server(out_root, port)
    # localhost, not 127.0.0.1: Firebase's Google sign-in allows only localhost by default. The
    # server still listens on 127.0.0.1 only, and accepts either name.
    url = f'http://localhost:{app.port}/'
    print(f'\nThe editor: {url}\nPress Ctrl-C here to stop it.', flush=True)
    if open_browser:
        threading.Thread(target=webbrowser.open, args=(url,), daemon=True).start()

    # Closing the terminal or `kill` should clean up like Ctrl-C does.
    def stop(signum, frame):
        raise KeyboardInterrupt
    signal.signal(signal.SIGINT, signal.default_int_handler)
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGHUP, stop)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print('\nStopped.')
    finally:
        httpd.server_close()
        app.close()
    return 0
