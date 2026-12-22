"""The scan library: the scans in out_root (~/cave_maps), listed for the Scans page and opened
view-only, or by the server to edit (a job whose save is a new scan, never this one).

Nothing here writes inside out_root (the one exception, a scan's Info, is info.py's, and only
when the page asks). What the viewer needs (view.bin, mesh.bin, a thumbnail) is made by
`viewdata.py build` into a cache folder outside it (~/.cache/cave-mapping/views), named by a hash
of the files it was made from, so a changed file gets a new view and a read-only scan folder (a
USB drive) works. The copies made to publish a scan (publish.py) go beside it, in
~/.cache/cave-mapping/publish.

Each scan gets an opaque id from its path relative to out_root. The server resolves only ids from
its own listing, and only paths whose realpath stays inside out_root: the browser never names a
file.

Only small reads: report.json, markers.json, info.json and the first 4 KB of a cloud's header.
Point clouds are read by the cache build, never to list. A scan's markers may have photos (in its
photos/ folder: info.py), which are only served, never read here.
"""

import base64
import contextlib
import hashlib
import os
import re
import shutil
import threading
import time

import cloudio
import info as scaninfo
import track
import viewdata

SAVING_FOR = 120        # seconds a folder with <name>.pcd but no report.json is still being saved
CACHE_LIMIT = 5 << 30   # bytes of view caches kept, least recently opened go first
BACKGROUND_MAX = 1 << 30  # clouds bigger than this are only prepared when opened
VIEW_FILES = ('view.json', 'view.bin', 'mesh.json', 'mesh.bin', 'thumb.png')


def cache_root():
    base = os.environ.get('XDG_CACHE_HOME') or os.path.expanduser('~/.cache')
    return os.path.join(base, 'cave-mapping', 'views')


def make_id(rel):
    return base64.urlsafe_b64encode(rel.encode()).decode().rstrip('=')


def header_points(path):
    """The point count in a PCD or PLY header (the first 4 KB), or None."""
    try:
        with open(path, 'rb') as f:
            head = f.read(4096).decode('ascii', 'replace')
    except OSError:
        return None
    m = re.search(r'^POINTS (\d+)', head, re.M) or re.search(r'^element vertex (\d+)', head, re.M)
    return int(m.group(1)) if m else None


def _stamp(path):
    st = os.stat(path)
    return f'{os.path.realpath(path)}\0{st.st_size}\0{st.st_mtime_ns}'


class Scan:
    """One entry in the library: a folder (a final scan, a merge or a session), or a loose cloud
    file in a folder that is none of those."""

    def __init__(self, root, path, kind):
        self.path = path                       # the folder, or the loose cloud file
        self.rel = os.path.relpath(path, root)
        self.id = make_id(self.rel)
        self.kind = kind                       # final, merge, session, cloud or saving
        self.dir = path if os.path.isdir(path) else os.path.dirname(path)
        self.cloud = None
        self.walls = None
        self.report = None
        self.markers = []
        self.problem = None
        self.info = None                       # the Info tab's info.json (info.py), if any
        self.tags = []

    @property
    def place(self):
        """Where its Info and markers are kept."""
        if self.kind == 'cloud':
            return scaninfo.Place(self.dir, os.path.basename(self.path) + '.')
        return scaninfo.Place(self.dir)

    @property
    def info_problem(self):
        """Why its Info and markers can't be changed, or None."""
        return "It's still being saved." if self.kind == 'saving' else None

    def info_state(self):
        """What its page needs to show and edit its Info."""
        return {**scaninfo.state(self.place), 'info_problem': self.info_problem,
                'info_writable': self.info_problem is None and os.access(self.dir, os.W_OK)}

    def set_info(self, info):
        self.info = info
        self.tags = (info or {}).get('tags', [])

    @property
    def key(self):
        """The view cache's folder name: changes whenever the cloud, walls or path file does."""
        if not self.cloud:
            return None
        path = track.file_for(self.cloud)
        try:
            parts = [str(viewdata.FORMAT), _stamp(self.cloud)]
            if self.walls:
                parts.append(_stamp(self.walls))
            if os.path.isfile(path):
                parts.append(_stamp(path))
        except OSError:
            return None
        return hashlib.sha1('\0'.join(parts).encode()).hexdigest()[:24]

    def saved_name(self):
        """The name it was saved as (report.json's), or its folder's or file's."""
        r = self.report or {}
        name = os.path.basename(self.path)
        if self.kind == 'cloud':
            name = os.path.splitext(name)[0]
        return str(r.get('name') or name)

    def name(self):
        """It's named by its place (`cave`: the Info tab's, or the save's), else as it was saved."""
        return self.detail('cave') or self.saved_name()

    def detail(self, key):
        """Its cave (the place) or notes: the Info tab's once set there (if only to nothing), else
        the save's (report.json)."""
        mine = (self.info or {}).get(key)
        if mine is not None:
            return mine or None
        return str((self.report or {}).get(key) or '').strip() or None

    def labels(self):
        """The source scans' names, in the order of the cloud's `source` field."""
        r = self.report or {}
        if isinstance(r.get('scans'), list):
            return [str(s) for s in r['scans']]
        files = r.get('files')
        if isinstance(files, list) and files and isinstance(files[0], dict):
            return [str(f.get('label', f'scan {i + 1}')) for i, f in enumerate(files)]
        return [os.path.basename(self.cloud)] if self.cloud else []

    def files(self):
        """The files a scan's page offers to download: a folder's own files, or the loose cloud."""
        names = [os.path.basename(self.path)] if self.kind == 'cloud' else sorted(
            n for n in os.listdir(self.dir) if os.path.isfile(os.path.join(self.dir, n)))
        out = []
        for n in names:
            with contextlib.suppress(OSError):
                out.append({'name': n, 'size': os.path.getsize(os.path.join(self.dir, n))})
        return out

    def summary(self, cache):
        """What the Scans page shows of it."""
        try:
            return self._summary(cache)
        except (AttributeError, TypeError):  # edited by hand, or another program's report.json
            self.report = None
            self.problem = "report.json can't be used: showing the cloud only"
            return self._summary(cache)

    def _summary(self, cache):
        r = self.report or {}
        merge = r.get('merge') if self.kind == 'final' else r
        fits = [f['fit'] for f in (merge or {}).get('files') or []
                if isinstance(f, dict) and isinstance(f.get('fit'), dict)]
        points = r.get('points') if isinstance(r.get('points'), int) else None
        if points is None and self.cloud:
            points = header_points(self.cloud)
        size = 0
        try:
            size = sum(f['size'] for f in self.files())
            modified = os.path.getmtime(self.path)
        except OSError:
            modified = None
        key = self.key
        ready = bool(key) and os.path.isfile(os.path.join(cache, key, 'view.json'))
        extent = None
        if ready:
            view = scaninfo.read_json(os.path.join(cache, key, 'view.json')) or {}
            if view.get('min') and view.get('max'):
                extent = [round(b - a, 1) for a, b in zip(view['min'], view['max'])]
        labels = self.labels()
        return {
            'id': self.id, 'kind': self.kind, 'folder': self.rel, 'name': self.name(),
            'cave': self.detail('cave'), 'notes': self.detail('notes'),
            'saved': r.get('saved') or r.get('created'), 'modified': modified,
            'points': points, 'size': size, 'scans': len(labels) if self.report else None,
            'walls': bool(self.walls), 'levelled': bool(r.get('levelled')),
            'markers': len(self.markers), 'trims': len(r.get('trims') or []),
            'fit': {'overlap': min(f.get('overlap', 1) for f in fits),
                    'rms_m': max(f.get('rms_m', 0) for f in fits)} if fits else None,
            'problem': self.problem, 'viewable': bool(self.cloud) and self.kind != 'saving',
            'ready': ready, 'key': key if ready else None, 'extent': extent,
            'tags': self.tags, 'description': (self.info or {}).get('description', ''),
        }

    def marker_details(self):
        """Its markers, each with those of its photos that are there, and those photos' sizes."""
        markers, sizes = scaninfo.photos_there(self.place, self.markers)
        return {'markers_list': markers,
                'marker_photos': [{'name': n, 'size': b} for n, b in sizes.items()]}

    def details(self, cache):
        return {**self.summary(cache), 'saved_name': self.saved_name(), 'path': self.path,
                'report': self.report, 'labels': self.labels(), **self.marker_details(),
                'files': self.files(),
                'level': {'up': [0, 0, 1], 'from': 'saved'} if (self.report or {}).get('levelled')
                else None, **self.info_state()}


def _clouds(names):
    """Cloud files among names, one per stem (PCD before PLY), walls meshes left out."""
    best = {}
    for n in sorted(names):
        stem, ext = os.path.splitext(n)
        if ext.lower() not in cloudio.EXTENSIONS or stem.endswith('_walls') or n.startswith('.'):
            continue
        if stem not in best or cloudio.EXTENSIONS.index(ext.lower()) < cloudio.EXTENSIONS.index(
                os.path.splitext(best[stem])[1].lower()):
            best[stem] = n
    return sorted(best.values())


def classify(root, folder):
    """The scans in one folder: [Scan], or [] when there's nothing to show (a session still
    recording, an empty folder). From what's in it, not its name: users rename folders."""
    try:
        names = os.listdir(folder)
    except OSError:
        return []
    has = set(names)
    report = (scaninfo.read_json(os.path.join(folder, 'report.json')) if 'report.json' in has
              else None)
    base = os.path.basename(folder)
    walls = [n for n in names if n.endswith('_walls.ply')]

    def made(kind, cloud):
        scan = Scan(root, folder, kind)
        scan.cloud = os.path.join(folder, cloud) if cloud else None
        scan.report = report
        if walls and kind == 'final':
            scan.walls = os.path.join(folder, sorted(walls)[0])
        if scaninfo.MARKERS in has:
            scan.markers = scaninfo.read_markers(scan.place)
        if scaninfo.FILE in has:
            scan.set_info(scaninfo.read(scan.place))
        return scan

    # A final scan (finish.py save): report.json with its name, and <name>.pcd.
    if report and 'saved' in report:
        listed = report.get('files') if isinstance(report.get('files'), list) else []
        cloud = next((f for f in listed if isinstance(f, str) and f.endswith('.pcd') and f in has),
                     None) or next(iter(_clouds(names)), None)
        scan = made('final', cloud)
        if not cloud:
            scan.problem = 'Its point cloud is missing'
        return [scan]
    if 'merged.pcd' in has or 'merged.ply' in has:
        scan = made('merge', 'merged.pcd' if 'merged.pcd' in has else 'merged.ply')
        if not report:
            scan.problem = 'report.json is missing: showing the cloud only'
        return [scan]
    if 'map.pcd' in has:
        return [made('session', 'map.pcd')]
    if base + '.pcd' in has:
        # A final scan being copied here (from a USB drive, say) can have its cloud before its
        # report.json.
        try:
            recent = time.time() - os.path.getmtime(folder) < SAVING_FOR
        except OSError:
            recent = False
        scan = made('saving' if recent else 'final', base + '.pcd')
        scan.problem = ('Still saving…' if recent
                        else 'report.json is missing: showing the cloud only')
        return [scan]
    # Anything else: its loose clouds, each on its own.
    out = []
    for n in _clouds(names):
        scan = Scan(root, os.path.join(folder, n), 'cloud')
        scan.cloud = scan.path
        if n + '.' + scaninfo.FILE in has:  # its Info, beside it (info.py's Place)
            scan.set_info(scaninfo.read(scan.place))
        if n + '.' + scaninfo.MARKERS in has:
            scan.markers = scaninfo.read_markers(scan.place)
        out.append(scan)
    return out


class Library:
    def __init__(self, root, cache=None):
        self.root = os.path.realpath(os.path.expanduser(root))
        self.cache = cache or cache_root()
        self.scans = {}  # id -> Scan, from the latest listing
        self.lock = threading.Lock()

    def inside(self, path):
        """Whether path, links followed, is in out_root: a link in a scan's folder mustn't
        serve a file from elsewhere."""
        return os.path.realpath(path).startswith(self.root + os.sep)

    def refresh(self):
        """List out_root again: its folders, and the folders in those that hold no scan
        themselves (a folder per cave, say). Never deeper, so a slow disk stays quick."""
        found = []
        try:
            top = sorted(os.scandir(self.root), key=lambda e: e.name)
        except OSError:
            top = []
        for entry in top:
            if entry.name.startswith('.') or not entry.is_dir() or not self.inside(entry.path):
                continue
            scans = classify(self.root, entry.path)
            if not scans:
                try:
                    subs = sorted(os.scandir(entry.path), key=lambda e: e.name)
                except OSError:
                    subs = []
                for sub in subs:
                    if (not sub.name.startswith('.') and sub.is_dir() and self.inside(sub.path)
                            and sub.name.split('.')[-1] != scaninfo.FILES):  # an Info's added files
                        scans += classify(self.root, sub.path)
            found += [s for s in scans if not s.cloud or self.inside(s.cloud)]
        with self.lock:
            self.scans = {s.id: s for s in found}
        return found

    def get(self, scan_id):
        """The scan with this id, from the server's own listing (listed again if it's new, or was
        still being saved)."""
        with self.lock:
            scan = self.scans.get(scan_id)
        if scan is None or scan.kind == 'saving':
            self.refresh()
            with self.lock:
                scan = self.scans.get(scan_id)
        return scan

    def view_file(self, scan, name):
        """A file of the scan's view cache, if it has been made; touched, so the cache keeps the
        scans opened most recently."""
        key = scan.key
        if name not in VIEW_FILES or not key:
            return None
        folder = os.path.join(self.cache, key)
        path = os.path.join(folder, name)
        if not os.path.isfile(path):
            return None
        if name == 'view.json':
            with contextlib.suppress(OSError):
                os.utime(folder)
        return path

    def scan_file(self, scan, name):
        """One of the scan's own files, to download (read only)."""
        if name not in {f['name'] for f in scan.files()}:
            return None
        path = os.path.join(scan.dir, name)
        return path if self.inside(path) and os.path.isfile(path) else None

    def photo(self, scan, name):
        """One of its markers' photos, to show: its path, or None."""
        path = scaninfo.marker_photo(scan.place, name)
        return path if path and self.inside(path) else None


def prune(cache, limit, keep=()):
    """Remove the least recently used folders in cache (by their modified time) past limit
    bytes, except those named in keep and builds in progress."""
    try:
        entries = [e for e in os.scandir(cache) if e.is_dir()]
    except OSError:
        return
    sized = []
    for e in entries:
        build = e.name.rpartition('.part')
        if build[1] and build[2].isdigit() and not cloudio.running(int(build[2])):
            shutil.rmtree(e.path, ignore_errors=True)  # left by a server that was killed
            continue
        try:  # a build being moved into place, or another server pruning
            size = sum(f.stat().st_size for f in os.scandir(e.path) if f.is_file())
            sized.append((e.stat().st_mtime, size, e))
        except OSError:
            continue
    total = sum(s for _, s, _ in sized)
    for _, size, e in sorted(sized, key=lambda x: x[0]):
        if total <= limit:
            break
        if e.name in keep or '.part' in e.name:
            continue
        shutil.rmtree(e.path, ignore_errors=True)
        total -= size
