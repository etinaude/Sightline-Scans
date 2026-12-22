"""The drop-files interface: a small web server on 127.0.0.1 (opened as localhost, the name
Firebase sign-in allows) that takes the dropped scan files, runs each merge as a `main.py --json`
subprocess (so it can be cancelled, and a crash can't take the server down), and serves the result
to the 3D explorer: the editor build of the Svelte app in web/, built into web/build-editor by
edit.sh (with Bun). (The same app's website build is the public library, on Cloudflare
Pages; it has no server of ours.)

After a merge, the Finish tools work on it in steps, each a `finish.py --json` subprocess: clean
it up, by taking out strays, ghosts, an area or an end of the recording (each a new stage of the
map, which Undo drops), make walls (a mesh on the current stage), and save the current stage, with
its walls, as the final scan in a named folder. Strays and ghosts are looked for first (find), for
the page to show, then dropped.

The Scans page lists the scans saved in out_root and opens them view-only (library.py): nothing
it asks for writes there, but for a scan's Info and markers (info.json, markers.json, their
photos and files, or a loose cloud's beside it: info.py). Markers are placed on the Publish page,
their photos sent here as they're added (made small by the page).
Their view files are made in a cache folder by `viewdata.py build` subprocesses, one at a time
and at low priority. A scan can also be opened to edit: a job like a merge's, whose one stage is
the scan as saved (shown from its view files), finished with the same tools and saved, like any
other, as a new scan in a new folder (its Info copied over).

To publish a scan to the online library, `publish.py prepare` makes its two copies (raw.laz with
every point, and small.laz, a thinned copy, with the view files the website shows made from it) in
a cache folder beside the views, named with publish.FORMAT so older copies are made again, in the
same queue but first. The page previews them and uploads them to Firebase itself. With them, if
asked, go the raw recordings the scan was made from (recordings.py), each compressed by
`publish.py recording` into the same cache.

Only this computer can reach it. API calls need the token embedded in the page, and the Host
header must be this server's own address, so other web pages can't drive it.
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
import library
import publish
import recordings
import steps
from builds import Builds
from info import HttpError
from jobs import Job, suggest_name
from walls import DETAILS as WALL_DETAILS

WEB = os.path.join(steps.HERE, 'web', 'build-editor')  # the editor's build (web/, by edit.sh)
MIME = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
        '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
        **scaninfo.PHOTO_TYPES, **publish.TYPES}
NOT_BUILT = ("The interface isn't built. Start it with ./run.sh edit, which builds it (with "
             "Bun) the first time.")
BINARY = 'application/octet-stream'
DOWNLOADS = {'merged.pcd': BINARY, 'merged.ply': BINARY, 'report.json': 'application/json'}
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
        self.library = library.Library(self.out_root, cache)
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


def _text(value, most):
    """A free-text field from the page: a string, trimmed and capped."""
    return value.strip()[:most] if isinstance(value, str) else ''


class Handler(BaseHTTPRequestHandler):
    server_version = 'map_merge'
    protocol_version = 'HTTP/1.1'
    app = None  # set by serve()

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
                self._send(code, {'error': msg})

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

    def _send(self, code, body, ctype='application/json'):
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode()
        elif isinstance(body, str):
            body = body.encode()
        self._head(code, ctype, len(body), 'no-store')
        if self.command != 'HEAD':
            self.wfile.write(body)

    def _send_file(self, path, ctype=None, save_as=None, cache='no-store'):
        """A file, of the type its name says unless given; save_as: to download, by this name."""
        with open(path, 'rb') as f:
            self._head(200, ctype or MIME.get(os.path.splitext(path)[1], BINARY),
                       os.fstat(f.fileno()).st_size, cache,
                       [('Content-Disposition', _attachment(save_as))] if save_as else ())
            if self.command != 'HEAD':
                shutil.copyfileobj(f, self.wfile, 1 << 20)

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
            return self._send(503, NOT_BUILT, MIME['.txt'])
        return self._send(200, page, MIME['.html'])

    def _route(self):
        app = self.app
        if self.headers.get('Host', '') not in (f'127.0.0.1:{app.port}', f'localhost:{app.port}'):
            raise HttpError(403, 'Wrong host')
        url = urlsplit(self.path)
        parts = [unquote(p) for p in url.path.split('/') if p]
        query = parse_qs(url.query)
        get = self.command in ('GET', 'HEAD')

        if get and (not parts or parts[0] != 'api'):
            return self._web(parts)
        if not parts or parts[0] != 'api':
            raise HttpError(404, 'Not found')

        token = self.headers.get('X-Token') or (query.get('t', [''])[0] if get else '')
        if not secrets.compare_digest(token.encode(), app.token.encode()):  # a str must be ASCII
            raise HttpError(403, 'Bad token; reload the page')
        api = parts[1:]

        if api == ['jobs'] and self.command == 'POST':
            return self._send(200, {'id': app.new_job().id})
        if api and api[0] == 'library':
            return self._library(api[1:], query, get)
        if len(api) >= 2 and api[0] == 'recordings':
            return self._recordings(api[1], api[2:], get)
        if len(api) < 2 or api[0] != 'jobs':
            raise HttpError(404, 'Not found')
        job = app.job(api[1])
        rest = api[2:]

        if rest == [] and get:
            try:
                since = int(query.get('since', ['0'])[0] or 0)
            except ValueError:
                raise HttpError(400, 'since must be a whole number')
            return self._send(200, {**job.status(max(since, 0)), 'out_root': app.out_root})
        if len(rest) == 2 and rest[0] == 'files' and ID.match(rest[1]):
            if self.command == 'PUT':
                return self._upload(job, rest[1])
            if self.command == 'DELETE':
                return self._remove(job, rest[1])
        if (len(rest) == 3 and rest[0] == 'files' and ID.match(rest[1]) and rest[2] == 'path'
                and self.command == 'PUT'):
            return self._upload_path(job, rest[1])
        if rest == ['run'] and self.command == 'POST':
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
            job.merge(order, voxel, min_overlap, resolution, app.next_out_dir)
            return self._send(200, {'ok': True})
        if rest == ['cancel'] and self.command == 'POST':
            job.cancel()
            return self._send(200, {'ok': True})
        if rest == ['find'] and self.command == 'POST':
            what = self._json_body().get('what')
            if what not in ('strays', 'ghosts'):
                raise HttpError(400, 'Look for strays or ghosts')
            job.find(what)
            return self._send(200, {'ok': True})
        if rest == ['drop'] and self.command == 'POST':
            job.drop(self._json_body().get('level'))
            return self._send(200, {'ok': True})
        if rest == ['area'] and self.command == 'POST':
            job.area(_outlines(self._json_body().get('outlines')))
            return self._send(200, {'ok': True})
        if rest == ['cut'] and self.command == 'POST':
            body = self._json_body()
            start, end = _share(body.get('from')), _share(body.get('to'))
            if (start is None and end is None) or (end if end is not None else 1) <= (start or 0):
                raise HttpError(400, 'Cut the start or the end, leaving some of the scan')
            job.cut(start, end)
            return self._send(200, {'ok': True})
        if rest == ['walls'] and self.command == 'POST':
            detail = self._json_body().get('detail', 'normal')
            if detail not in WALL_DETAILS:
                raise HttpError(400, f"Detail must be {', '.join(WALL_DETAILS)}")
            job.walls(detail)
            return self._send(200, {'ok': True})
        if rest == ['undo'] and self.command == 'POST':
            job.undo()
            return self._send(200, {'ok': True})
        if rest == ['save'] and self.command == 'POST':
            body = self._json_body()
            name = body.get('name')
            job.save(app.out_root, name if isinstance(name, str) else '',
                     _level(body.get('level')), _text(body.get('cave'), scaninfo.TEXTS['cave']),
                     _text(body.get('notes'), scaninfo.TEXTS['notes']),
                     lambda: app.prepare_saved(name))
            return self._send(200, {'ok': True})
        if rest in (['view.json'], ['view.bin']) and get:
            with job.lock:
                view = job.view
            if view is None:
                raise HttpError(404, 'Nothing to show yet')
            return self._send_file(os.path.join(view, rest[0]))
        if rest == ['found.bin'] and get:
            with job.lock:
                found = job.found
            if found is None:
                raise HttpError(404, 'Nothing looked for')
            return self._send_file(os.path.join(found['dir'], 'found.bin'))
        if rest in (['mesh.json'], ['mesh.bin']) and get:
            with job.lock:
                walls = job.stage().walls
                folder = walls[-1].dir if walls else None
            if folder is None:
                raise HttpError(404, 'No walls made')
            return self._send_file(os.path.join(folder, rest[0]))
        if len(rest) == 2 and rest[0] == 'download' and rest[1] in DOWNLOADS and get:
            with job.lock:
                out_dir = (job.result or {}).get('out_dir')
            if not out_dir or not os.path.isfile(os.path.join(out_dir, rest[1])):
                raise HttpError(404, 'No merged file to download')
            return self._send_file(os.path.join(out_dir, rest[1]), DOWNLOADS[rest[1]], rest[1])
        if rest == ['reveal'] and self.command == 'POST':
            what = self._json_body().get('what', 'merge')
            with job.lock:
                out_dir = ((job.saved or {}) if what == 'final' else (job.result or {})).get(
                    'dir' if what == 'final' else 'out_dir')
            if not out_dir or not os.path.isdir(out_dir):
                raise HttpError(404, 'No output folder')
            _reveal(out_dir)
            return self._send(200, {'ok': True})
        raise HttpError(404, 'Not found')

    def _library(self, rest, query, get):
        """The Scans page. Nothing here writes inside out_root but a scan's Info (_info): prepare
        writes only to the view cache, and edit makes a job (in the server's temporary folder)
        whose save is a new scan."""
        app = self.app
        lib = app.library
        if rest == [] and get:
            scans = []
            for scan in lib.refresh():
                s = scan.summary(lib.cache)
                if s['viewable'] and not s['ready']:
                    try:  # one scan that can't be read (vanished, a dead link) isn't the list's
                        build = app.builds.prepare(scan, background=True)
                    except (HttpError, OSError):
                        build = None
                    s['building'] = build.state if build else None
                scans.append(s)
            return self._send(200, {'root': app.out_root, 'scans': scans})
        scan = lib.get(rest[0]) if rest else None
        if scan is None:
            raise HttpError(404, 'No such scan: it may have been moved or deleted')
        rest = rest[1:]
        if rest == [] and get:
            build = app.builds.view(scan)
            return self._send(200, {**scan.details(lib.cache),
                                    'build': build.status() if build else None})
        if rest == ['prepare'] and self.command == 'POST':
            build = app.builds.prepare(scan)
            return self._send(200, build.status() if build else {'state': 'done'})
        if rest == ['build'] and get:
            build = app.builds.view(scan)
            if build is None:
                ready = lib.view_file(scan, 'view.json') is not None
                return self._send(200, {'state': 'done' if ready else 'none'})
            return self._send(200, build.status())
        if rest == ['cancel'] and self.command == 'POST':
            app.builds.cancel_view(scan)
            return self._send(200, {'ok': True})
        if rest == ['edit'] and self.command == 'POST':
            job = app.edit(scan)
            return self._send(200, {'id': job.id, 'suggested': suggest_name(app.out_root, scan)})
        if len(rest) == 1 and rest[0] in library.VIEW_FILES and get:
            path = lib.view_file(scan, rest[0])
            if path is None:
                raise HttpError(404, 'Not prepared yet' if rest[0] != 'mesh.json'
                                else 'No walls')
            # A thumbnail asked for by its cache key never changes.
            same = rest[0] == 'thumb.png' and query.get('k', [''])[0] == scan.key
            return self._send_file(path, cache=FOREVER if same else 'no-store')
        if len(rest) == 2 and rest[0] == 'file' and get:
            path = lib.scan_file(scan, rest[1])
            if path is None:
                raise HttpError(404, 'No such file in this scan')
            return self._send_file(path, BINARY, rest[1])
        if len(rest) == 2 and rest[0] == 'photos' and get:
            path = lib.photo(scan, rest[1])
            if path is None:
                raise HttpError(404, 'No such photo in this scan')
            return self._send_file(path, cache=FOREVER)  # a new photo gets a new name
        if rest == ['photos'] and self.command == 'POST':
            return self._add_photo(scan)
        if rest == ['markers'] and self.command == 'PUT':
            return self._put_markers(scan)
        if rest[:1] == ['publish']:
            return self._publish(scan, rest[1:], query, get)
        if rest == ['recordings'] and get:
            return self._send(200, app.builds.list_recordings(scan))
        if rest[:1] == ['info']:
            return self._info(scan, rest[1:], get)
        if rest == ['reveal'] and self.command == 'POST':
            _reveal(scan.dir)
            return self._send(200, {'ok': True})
        raise HttpError(404, 'Not found')

    def _publish(self, scan, rest, query, get):
        """Making a scan's copies for the online library, in the publish cache (not out_root)."""
        builds = self.app.builds
        if rest == [] and self.command == 'POST':
            spacing = _spacing(self._json_body().get('spacing', publish.SPACING))
            builds.publish(scan, spacing)
            return self._send(200, builds.publish_state(scan, spacing))
        spacing = _spacing(query.get('spacing', [str(publish.SPACING)])[0], text=True)
        if rest == [] and get:
            return self._send(200, builds.publish_state(scan, spacing))
        if rest == ['cancel'] and self.command == 'POST':
            builds.cancel_publish(scan, spacing)
            return self._send(200, {'ok': True})
        if len(rest) == 1 and get:
            if rest[0] not in PUBLISH_FILES:
                raise HttpError(404, 'No such file to publish')
            path = builds.publish_file(scan, spacing, rest[0])
            if path is None:
                raise HttpError(404, 'No walls to publish' if rest[0].startswith('mesh.')
                                else 'Not prepared yet')
            return self._send_file(path)
        raise HttpError(404, 'Not found')

    def _recordings(self, rid, rest, get):
        """Compressing a raw recording to publish (by its id from the latest listing), in the
        publish cache."""
        builds = self.app.builds
        if rest == [] and self.command == 'POST':
            builds.compress(rid)
            return self._send(200, builds.recording_state(rid))
        if rest == [] and get:
            return self._send(200, builds.recording_state(rid))
        if rest == ['cancel'] and self.command == 'POST':
            builds.cancel_recording(rid)
            return self._send(200, {'ok': True})
        if len(rest) == 1 and get:
            path = builds.recording_file(rid, rest[0])
            if path is None:
                raise HttpError(404, 'Not compressed yet')
            return self._send_file(path)
        raise HttpError(404, 'Not found')

    def _info(self, scan, rest, get):
        """The Info tab's info.json, photos (the entrance's, and the Publish tab's cover) and
        files, in the scan's own folder or, for a loose cloud, beside it (info.py). The page
        offers changing them only to whoever can edit (signed in, as for Edit). Each answer is the Info as it now is, with the scan's name,
        cave, notes and tags that it sets."""
        where = scan.place

        def answer():
            state = scan.info_state()
            scan.set_info(state['info'])
            return self._send(200, {**state, 'name': scan.name(),
                                    'cave': scan.detail('cave'), 'notes': scan.detail('notes'),
                                    'tags': scan.tags})
        if rest == [] and get:
            return answer()
        if len(rest) == 2 and rest[0] == 'files':
            return self._info_file(scan, where, rest[1], answer)
        if rest == [] and self.command == 'PUT':
            body = self._json_body()
            _check_changeable(scan)
            scaninfo.write(where, body)
            return answer()
        key = rest[0] if len(rest) == 1 and rest[0] in scaninfo.PHOTO_STEMS else None
        if key and get:
            path = scaninfo.photo_path(where, key)
            if path is None or not self.app.library.inside(path):
                raise HttpError(404, 'No photo')
            return self._send_file(path)
        if key and self.command == 'PUT':
            length = self._length()
            scaninfo.check_photo_size(length)
            data = self._read(length, 'Photo')
            _check_changeable(scan)
            scaninfo.write_photo(where, data, key)
            return answer()
        if key and self.command == 'DELETE':
            _check_changeable(scan)
            scaninfo.remove_photo(where, key)
            return answer()
        raise HttpError(404, 'Not found')

    def _info_file(self, scan, where, name, answer):
        """One of the files added to the Info: downloaded, added (or replaced), or taken away."""
        if self.command in ('GET', 'HEAD'):
            path = scaninfo.file_path(where, name)
            if path is None or not self.app.library.inside(path):
                raise HttpError(404, 'No such file')
            return self._send_file(path, BINARY, name)
        _check_changeable(scan)
        if self.command == 'PUT':
            scaninfo.write_file(where, name, self._length(), self.rfile.read)
            return answer()
        if self.command == 'DELETE':
            scaninfo.remove_file(where, name)
            return answer()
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

    def _upload(self, job, fid):
        length = self._length()
        label = unquote(self.headers.get('X-Label', '')).strip() or 'scan'
        added = job.add_file(fid, label, length, self.rfile.read)
        return self._send(200, {'id': fid, 'label': added['label'], 'size': added['size']})

    def _add_photo(self, scan):
        """A photo for one of the scan's markers (made small by the page), kept in its folder
        under a new name, which the answer gives. It's on no marker until the markers are put."""
        length = self._length()
        scaninfo.check_photo_size(length)
        data = self._read(length, 'Photo')
        _check_changeable(scan)
        return self._send(200, {'name': scaninfo.add_marker_photo(scan.place, data)})

    def _put_markers(self, scan):
        """The scan's markers, as placed on the Publish page, in place of its own. The answer is
        them as they now are, with their photos (as the scan's details have them)."""
        body = self._json_body()
        _check_changeable(scan)
        scan.markers = scaninfo.set_markers(scan.place, body.get('markers'))
        return self._send(200, scan.marker_details())

    def _upload_path(self, job, fid):
        length = self._length()
        if length > PATH_MAX:
            raise HttpError(413, 'That path file is too big')
        job.add_path(fid, self._read(length, 'Path'))
        return self._send(200, {'ok': True})

    def _remove(self, job, fid):
        job.remove_file(fid)
        return self._send(200, {'ok': True})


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
