"""What the server makes in its cache, outside out_root: a scan's view files (viewdata.py build),
its copies to publish (publish.py prepare), and the raw recordings to publish with them, compressed
(publish.py recording). Each is a folder named by what it was made from, so a changed scan's are
made again, and the least recently used go once a cache is over its limit.

One is made at a time, at low priority: what someone is waiting for first, then the thumbnails for
the Scans page, which wait for any merge or finishing step too."""

import contextlib
import itertools
import os
import queue
import shutil
import threading
import time

import cloudio
import info as scaninfo
import publish
import recordings
from info import HttpError
from steps import Step, command

VIEWS_LIMIT = 5 << 30     # bytes of view files kept
PUBLISH_LIMIT = 10 << 30  # and of copies to publish
BACKGROUND_MAX = 1 << 30  # bytes in a cloud: a bigger one is only prepared when it's opened
WANTED, BACKGROUND = 0, 1  # priorities: someone is waiting for it, or it's for the list


class Build(Step):
    """Making one of the cache's folders."""

    def __init__(self, task, folder, cmd, priority):
        super().__init__('queued', task)
        self.folder = folder
        self.tmp = f'{folder}.part{os.getpid()}'  # renamed to folder once it's all there
        self.made = 'view.json' if task == 'prepare' else 'manifest.json'  # there once it is
        self.cmd = [*cmd, self.tmp]
        self.priority = priority

    @property
    def under_way(self):
        return self.state in ('queued', 'running')

    def status(self):
        with self.lock:
            return {'state': self.state, 'progress': self.progress, 'error': self.error,
                    'log': self.log[-1] if self.log else None}

    def place(self, done):
        """Move what it made into place (another server may have made the same)."""
        try:
            os.rename(self.tmp, self.folder)
        except OSError:
            if not os.path.isfile(os.path.join(self.folder, self.made)):
                raise
            shutil.rmtree(self.tmp, ignore_errors=True)


class Builds:
    def __init__(self, library, jobs):
        """jobs (id -> Job): thumbnails wait for those running, and the views they show are kept."""
        self.library = library
        self.jobs = jobs
        self.publish_cache = os.path.join(os.path.dirname(library.cache), 'publish')
        self.latest = {}      # cache folder -> its latest Build
        self.recordings = {}  # id -> recording (recordings.find), from the latest listing
        self.lock = threading.Lock()
        self.queue = queue.PriorityQueue()  # (priority, turn, Build)
        self.turns = itertools.count()
        self.thread = None

    def view(self, scan):
        """The latest build of scan's view files, or None."""
        return self.latest.get(self.library.view_folder(scan))

    def prepare(self, scan, background=False):
        """Queue making scan's view files, or join the build already queued. None when they're
        made already (or, in the background, when the scan is too big to do unasked)."""
        folder = self.library.view_folder(scan)
        if folder is None:
            raise HttpError(409, 'This scan has no point cloud to show')
        priority = BACKGROUND if background else WANTED
        with self.lock:
            build = self.latest.get(folder)
            if build and build.under_way:
                if priority < build.priority:
                    build.priority = priority
                    self._put(build)
                return build
            if os.path.isfile(os.path.join(folder, 'view.json')):
                return None
            if background and (build or os.path.getsize(scan.cloud) > BACKGROUND_MAX):
                return build  # a failed one isn't tried again unasked
            return self._add('prepare', folder,
                             command('viewdata.py', 'build', '--json', *_scan_args(scan), '--',
                                     scan.cloud), priority)

    def cancel_view(self, scan):
        self._cancel(self.library.view_folder(scan))

    def publish(self, scan, spacing):
        """Queue making scan's copies to publish, ahead of the thumbnails, unless they're made or
        queued already."""
        folder = self.publish_folder(scan, spacing)
        with self.lock:
            if self._needed(folder):
                raw = self._raw_made(folder)
                self._add('publish', folder,
                          command('publish.py', 'prepare', '--json', f'--spacing={spacing}',
                                  *_scan_args(scan), *([f'--raw-from={raw}'] if raw else []),
                                  '--', scan.cloud))

    def publish_folder(self, scan, spacing):
        """The copies' cache folder: named by the scan's view key, publish.py's format (so copies
        made by an older publish.py are made again, not served) and the spacing asked for (the
        manifest says the one used, coarser if that kept too many points)."""
        key = scan.key
        if not key:
            raise HttpError(409, 'This scan has no point cloud to publish')
        return os.path.join(self.publish_cache, f'{key}-f{publish.FORMAT}-s{spacing}')

    def _raw_made(self, folder):
        """raw.laz made already for another spacing of the scan whose copies go in folder (the
        same cloud, so every point is the same), for publish.py to reuse; None if there's none."""
        prefix = os.path.basename(folder).rsplit('-s', 1)[0] + '-s'
        try:
            names = sorted(os.listdir(self.publish_cache))
        except OSError:
            return None
        for name in names:
            other = os.path.join(self.publish_cache, name)
            raw = os.path.join(other, 'raw.laz')
            if (name.startswith(prefix) and '.part' not in name and other != folder
                    and os.path.isfile(raw) and _manifest(other) is not None):
                return raw
        return None

    def publish_state(self, scan, spacing):
        """How making the copies is going (_state)."""
        folder = self.publish_folder(scan, spacing)
        state = self._state(folder)
        if 'manifest' in state:
            build = self.latest.get(folder)
            state['manifest'] = publish.with_md5(folder, state['manifest'])
            state['log'] = build.status()['log'] if build else None
        return state

    def publish_file(self, scan, spacing, name):
        """The path of one of the files made to publish scan, or None if it hasn't been made (by
        this publish.py's format). The caller checks the name."""
        folder = self.publish_folder(scan, spacing)
        path = os.path.join(folder, name)
        if not os.path.isfile(path) or _manifest(folder) is None:
            return None
        _touch(folder)  # being uploaded: the last copies another publish should prune
        return path

    def cancel_publish(self, scan, spacing):
        self._cancel(self.publish_folder(scan, spacing))

    def list_recordings(self, scan):
        """Every raw recording in out_root, and the ids of those scan was made from."""
        found = self._find_recordings()
        listed = [{k: r[k] for k in ('id', 'name', 'folder', 'duration_s', 'files')}
                  for r in found.values()]
        linked = recordings.made_from(self.library.root, scan.dir, scan.report)
        return {'recordings': listed, 'linked': [i for i in linked if i in found]}

    def _find_recordings(self):
        self.recordings = {r['id']: r for r in recordings.find(self.library.root)}
        return self.recordings

    def _recording(self, rid):
        """The recording with this id, from the latest listing (listed again if it's new)."""
        rec = self.recordings.get(rid) or self._find_recordings().get(rid)
        if rec is None:
            raise HttpError(404, 'No such recording: it may have been moved or deleted')
        return rec

    def _recording_folder(self, rid):
        return os.path.join(self.publish_cache, f'rec-{rid}-f{publish.FORMAT}')

    def compress(self, rid):
        """Queue compressing a recording to publish, unless that's done or queued already."""
        rec, folder = self._recording(rid), self._recording_folder(rid)
        with self.lock:
            if self._needed(folder):
                self._add('recording', folder,
                          command('publish.py', 'recording', '--json', '--', rec['bag']))

    def recording_state(self, rid):
        """How compressing it is going (_state)."""
        self._recording(rid)
        return self._state(self._recording_folder(rid))

    def recording_file(self, rid, name):
        """The path of one of a compressed recording's files (as its manifest lists them), or
        None."""
        self._recording(rid)
        folder = self._recording_folder(rid)
        listed = (_manifest(folder) or {}).get('files', [])
        path = os.path.join(folder, name)
        return path if name in [f['name'] for f in listed] and os.path.isfile(path) else None

    def cancel_recording(self, rid):
        self._cancel(self._recording_folder(rid))

    def close(self):
        """Start none of those still queued, as the one running is stopped (steps.close)."""
        for build in list(self.latest.values()):
            with build.lock:
                if build.state == 'queued':
                    build.stop()

    def _state(self, folder):
        """How making the copies in a cache folder is going: as Build.status(), with their
        manifest once they're made; {'state': 'none'} if that was never asked for, or they were
        pruned since."""
        build = self.latest.get(folder)
        if not (build and build.under_way):
            manifest = _manifest(folder)
            if manifest is not None:
                _touch(folder)
                return {'state': 'done', 'progress': 1.0, 'error': None, 'log': None,
                        'manifest': manifest}
            if build is None or build.state == 'done':
                return {'state': 'none'}
        return build.status()

    def _cancel(self, folder):
        build = self.latest.get(folder)
        if build:
            with build.lock:
                build.stop()

    def _needed(self, folder):
        """Whether the copies in folder are neither made nor being made."""
        build = self.latest.get(folder)
        return not (build and build.under_way) and _manifest(folder) is None

    def _add(self, task, folder, cmd, priority=WANTED):
        """Queue making folder: with cmd, which gets where to write as its last argument. The
        caller holds self.lock."""
        # Half there, or an older format's: it would stop the new one being moved into place.
        shutil.rmtree(folder, ignore_errors=True)
        build = self.latest[folder] = Build(task, folder, cmd, priority)
        self._put(build)
        if self.thread is None:
            self.thread = threading.Thread(target=self._run, daemon=True)
            self.thread.start()
        return build

    def _put(self, build):
        self.queue.put((build.priority, next(self.turns), build))

    def _run(self):
        while True:
            priority, _, build = self.queue.get()
            try:
                self._make(priority, build)
            except Exception as e:  # noqa: BLE001 - the one thread must outlive any build
                with build.lock:
                    if build.under_way:
                        build.state, build.error = 'failed', f"Couldn't build it: {e}"
                shutil.rmtree(build.tmp, ignore_errors=True)

    def _make(self, priority, build):
        """One build from the queue: run it, then prune its cache."""
        if build.state != 'queued' or priority != build.priority:
            return  # cancelled, or queued again sooner
        if priority == BACKGROUND and any(j.state == 'running' for j in list(self.jobs.values())):
            time.sleep(2)
            self._put(build)
            return
        shutil.rmtree(build.tmp, ignore_errors=True)  # left by a crash
        with build.lock:
            if build.state != 'queued':
                return
            nice = ['nice', '-n', '10'] if shutil.which('nice') else []
            proc = build.begin(build.task, nice + build.cmd)
        if not build.follow(proc, build.place):
            shutil.rmtree(build.tmp, ignore_errors=True)
        elif build.task == 'prepare':
            prune(self.library.cache, VIEWS_LIMIT, {build.folder, *self._shown()})
        else:
            prune(self.publish_cache, PUBLISH_LIMIT, {build.folder})

    def _shown(self):
        """The view folders jobs show: some of them library scans' (opened to edit)."""
        shown = set()
        for job in list(self.jobs.values()):
            with job.lock:
                shown.update(stage['view'] for stage in job.stages)
        return shown


def _scan_args(scan):
    """viewdata.py's and publish.py's arguments for a library scan's walls and source labels."""
    return (([f'--walls={scan.walls}'] if scan.walls else [])
            + ([f'--label={label}' for label in scan.labels()] if scan.report else []))


def _manifest(folder):
    """The manifest.json of the copies in folder if they're all there and of the current format,
    else None."""
    manifest = scaninfo.read_json(os.path.join(folder, 'manifest.json'))
    return manifest if manifest and manifest.get('format') == publish.FORMAT else None


def _touch(folder):
    """So that prune() keeps the folders used most recently."""
    with contextlib.suppress(OSError):
        os.utime(folder)


def prune(cache, limit, keep=()):
    """Remove the least recently used folders in cache (by their modified time) past limit
    bytes, except those in keep (paths) and builds in progress."""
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
        if e.path in keep or '.part' in e.name:
            continue
        shutil.rmtree(e.path, ignore_errors=True)
        total -= size
