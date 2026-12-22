"""A map being worked on: the files dropped for it and the merge of them (main.py), or a scan from
the library opened to edit; then the finishing steps, each run by finish.py. Clean-ups (strays,
ghosts, an area, an end of the recording) each leave a new stage of the map, which undo drops;
walls are a mesh of the current stage; and save writes that, with its walls, as a scan in a folder
of its own. Strays and ghosts are looked for first (find), for the page to show, then dropped."""

import itertools
import json
import os
import re
import secrets
import shutil
import threading
import time
from dataclasses import dataclass, field

import cloudio
import finish
import info as scaninfo
import track
from info import HttpError
from steps import Step, command

NAME = re.compile(r'^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}\Z')  # what a scan can be saved as
NAME_MAX = 80
LABEL_MAX = 300  # characters of a dropped file's name, and the folders it's in, that are shown


@dataclass
class Walls:
    dir: str    # holding mesh.json and mesh.bin
    info: dict  # their counts, and how they were made
    ply: str    # the mesh, to save


@dataclass
class Stage:
    """The map as a step left it."""
    kind: str                 # merge (or a library scan as opened), strays, ghosts, area or cut
    points: str               # its cloud
    view: str                 # the folder holding its view.json and view.bin
    info: dict | None = None  # the step's counts
    walls: list[Walls] = field(default_factory=list)  # the latest last


class Job(Step):
    def __init__(self, root):
        super().__init__('idle')
        self.id = secrets.token_hex(6)
        self.dir = os.path.join(root, self.id)
        os.makedirs(os.path.join(self.dir, 'inputs'))
        self.files = {}         # file id -> {'label', 'path', 'size'}
        self.result = None      # the merge's 'done' event: out_dir, report, labels, warnings
        self.stages = []
        self.found = None       # what find last found in the current stage: {'what', 'dir'}
        self.saved = None       # the latest save's 'done' event: dir, files
        self.scan = None        # the library scan opened to edit,
        self.source = None      # its {'id', 'name', 'kind'} as it was then,
        self.recordings = []    # and the ids of the raw recordings it was made from
        self.run = 0
        self.seq = 0

    @property
    def view(self):
        """The folder holding what the page shows of the map, or None."""
        return self.stages[-1].view if self.stages else None

    def status(self, since=0):
        with self.lock:
            return {
                'id': self.id, 'state': self.state, 'task': self.task,
                'progress': self.progress, 'log': self.log[since:], 'log_total': len(self.log),
                'error': self.error, 'result': self.result, 'view': self.view is not None,
                'run': self.run, 'saved': self.saved, 'source': self.source,
                'stages': [{'kind': s.kind, 'info': s.info, 'walls': [w.info for w in s.walls]}
                           for s in self.stages],
                'files': [{'id': k, 'label': f['label'], 'size': f['size']}
                          for k, f in self.files.items()],
            }

    @property
    def merged_dir(self):
        """The folder the merge made, or None."""
        return (self.result or {}).get('out_dir')

    @property
    def saved_dir(self):
        """The folder of the latest save, or None."""
        return (self.saved or {}).get('dir')

    def file(self, name):
        """What the page shows of the map: view.json and view.bin, found.bin (the strays or ghosts
        found) or mesh.json and mesh.bin (its walls)."""
        with self.lock:
            if name.startswith('view.'):
                folder, missing = self.view, 'Nothing to show yet'
            elif name == 'found.bin':
                folder, missing = self.found and self.found['dir'], 'Nothing looked for'
            else:
                walls = self._stage().walls
                folder, missing = walls[-1].dir if walls else None, 'No walls made'
        if folder is None:
            raise HttpError(404, missing)
        return os.path.join(folder, name)

    def _stage(self):
        if not self.stages:
            raise HttpError(409, 'Merge or view some files first')
        return self.stages[-1]

    def cancel(self):
        with self.lock:
            if self.state == 'running':
                self.stop()
                self.log.append('Cancelled')

    def add_file(self, fid, label, length, read_chunk):
        """A dropped scan file: length bytes from read_chunk(n), in place of any with this id.
        Returns its entry in files."""
        name = _safe_name(label)
        label = label[:LABEL_MAX]
        ext = os.path.splitext(name)[1].lower()
        if ext not in cloudio.EXTENSIONS:
            raise HttpError(415, f"{label}: can't read {ext or 'files without an extension'}; "
                                 f"use {', '.join(e[1:].upper() for e in cloudio.EXTENSIONS)}")
        self.remove_file(fid)
        folder = self._input(fid)
        os.makedirs(folder, exist_ok=True)
        path = os.path.join(folder, name)
        try:
            with open(path, 'wb') as f:
                if scaninfo.receive(read_chunk, length, f):
                    raise HttpError(400, f'{label}: upload interrupted')
        except Exception:
            shutil.rmtree(folder, ignore_errors=True)  # else a full disk would stay full
            raise
        added = {'label': label, 'path': path, 'size': length}
        with self.lock:
            self.files[fid] = added
        return added

    def add_path(self, fid, data):
        """A dropped cloud's path file (track.py), sent after the cloud: it goes beside it, as the
        cloud's name with .path.csv."""
        with self.lock:
            self._check_idle()
            if fid not in self.files:
                raise HttpError(409, 'Upload the scan before its path')
            cloud = self.files[fid]['path']
        with open(track.file_for(cloud), 'wb') as f:
            f.write(data)

    def remove_file(self, fid):
        with self.lock:
            self._check_idle()
            self.files.pop(fid, None)
        shutil.rmtree(self._input(fid), ignore_errors=True)

    def merge(self, order, voxel, min_overlap, resolution, new_out_dir):
        """Merge the files named in order into the folder new_out_dir() names, or show the only
        one as it is."""
        with self.lock:
            self._check_idle()
            if not order:
                raise HttpError(400, 'Drop some scan files first')
            if any(f not in self.files for f in order):
                raise HttpError(400, 'Some files are still uploading or were removed')
            files = [self.files[f] for f in order]
            self.result = self.saved = self.found = None
            self.scan, self.source, self.recordings = None, None, []
            self.stages = []
            for made in os.listdir(self.dir):
                if made != 'inputs':
                    self._discard(os.path.join(self.dir, made))
            self.run += 1
            view = self._new_path('view')
            args = [f'--view-cache={view}', f'--voxel={voxel}', f'--min-overlap={min_overlap}',
                    f'--resolution={resolution}', *(f"--label={f['label']}" for f in files)]
            if len(files) > 1:
                args.append('--out=' + new_out_dir().replace('%', '%%'))  # main.py formats it
            first = files[0]['path']

            def merged(done):
                self.result = done
                if not os.path.exists(os.path.join(view, 'view.bin')):
                    return
                if done.get('out_dir'):
                    points = os.path.join(done['out_dir'], 'merged.pcd')
                else:  # one file, shown as it is: a link of its own, as the page may remove it
                    points = os.path.join(view, os.path.basename(first))
                    for src, dst in ((first, points),
                                     (track.file_for(first), track.file_for(points))):
                        if os.path.isfile(src):
                            scaninfo.link_or_copy(src, dst)
                self.stages = [Stage('merge', points, view)]
            self._launch('merge', command('main.py', '--json', *args, '--',
                                          *(f['path'] for f in files)), view, merged)

    def open_scan(self, scan, view, recordings):
        """Start from a library scan as it stands instead of a merge, shown from its view files,
        in the folder view. A save makes a new scan, and never writes in this one."""
        report = scan.report or {}
        final, merge = scan.kind == 'final', scan.kind == 'merge'
        walls = []
        if final and scan.walls and all(os.path.isfile(os.path.join(view, n))
                                        for n in ('mesh.json', 'mesh.bin')):
            info = report.get('walls')
            if not isinstance(info, dict):  # an older report: the counts from the mesh files
                mesh = scaninfo.read_json(os.path.join(view, 'mesh.json')) or {}
                info = {k: mesh[k] for k in ('vertices', 'triangles') if k in mesh}
            walls.append(Walls(view, info, scan.walls))
        with self.lock:
            self.state, self.task, self.progress = 'done', 'merge', 1.0
            self.result = {'out_dir': scan.dir if merge else None,
                           'report': report.get('merge') if final else
                           scan.report if merge else None,
                           'labels': scan.labels(), 'warnings': []}
            self.stages = [Stage('merge', scan.cloud, view, walls=walls)]
            self.scan, self.recordings = scan, recordings
            self.source = {'id': scan.id, 'name': scan.name(), 'kind': scan.kind}

    def find(self, what):
        """Look for strays or ghosts in the current stage, for the page to show and drop()."""
        with self.lock:
            self._check_idle()
            stage = self._stage()
            out = self._new_path('found')
            self.found = None

            def made(_):
                self.found = {'what': what, 'dir': out}
            self._finish('find', [f'--what={what}', f'--view={stage.view}'], out, made)

    def drop(self, level):
        """Remove what find() found, as far as level (finish.py's)."""
        with self.lock:
            self._check_idle()
            if self.found is None:
                raise HttpError(409, 'Look for them again: the map has changed since')
            what = self.found['what']
            ok = (level in finish.STRENGTHS if what == 'strays'  # ghosts: a whole number
                  else type(level) is int and 1 <= level <= 255)
            if not ok:
                raise HttpError(400, 'Bad level')
            self._clean('drop', what, f"--found={self.found['dir']}", f'--level={level}')

    def area(self, outlines):
        """Remove what outlines drawn on the view take in (finish.inside)."""
        with self.lock:
            self._check_idle()
            view = self._stage().view
            self._clean('area', 'area', f"--outlines={self._write_json('outlines', outlines)}",
                        f'--view={view}')

    def cut(self, start, end):
        """Keep the part of the map from share start to share end of its timeline (None: from
        its beginning, to its end)."""
        with self.lock:
            self._check_idle()
            self._clean('cut', 'cut', *([f'--from={start}'] if start is not None else []),
                        *([f'--to={end}'] if end is not None else []))

    def walls(self, detail):
        with self.lock:
            self._check_idle()
            stage = self._stage()
            out = self._new_path('walls')

            def made(info):
                stage.walls.append(Walls(out, info, os.path.join(out, 'walls.ply')))
            self._finish('walls', [f'--detail={detail}', f'--base-view={self.stages[0].view}'],
                         out, made)

    def undo(self):
        """Take back the latest clean-up or walls."""
        with self.lock:
            self._check_idle()
            stage = self._stage()
            if stage.walls:
                self._discard(stage.walls.pop().dir)
            elif len(self.stages) > 1:
                self._discard(self.stages.pop().view)
                self.found = None
            else:
                raise HttpError(409, 'Nothing to undo')

    def save(self, out_root, name, level, cave, notes, then):
        """Save the current stage, with its walls, as the scan `name` in out_root, levelled if
        level says which way is up ({'up', 'from'}); then() once it's there."""
        if not NAME.match(name):
            raise HttpError(400, 'Name the scan with letters, digits, - _ or . (starting with a '
                                 'letter or digit)')
        dest = os.path.join(out_root, name)
        with self.lock:
            self._check_idle()
            stage = self._stage()
            if os.path.exists(dest):
                raise HttpError(409, f'{dest} already exists; choose another name')
            walls = stage.walls[-1] if stage.walls else None
            report = self._report(name, walls, cave, notes)
            args = [f'--name={name}', f"--report={self._write_json('report', report)}",
                    *self._marker_args()]
            if level:
                args += ['--up=' + ','.join(f'{v:.9f}' for v in level['up']),
                         f"--up-from={level['from']}"]
            if walls:
                args.append(f'--walls={walls.ply}')

            def saved(done):
                self.saved = done
                if self.scan:  # its Info goes with it, as it is now
                    try:
                        scaninfo.copy(self.scan.place, scaninfo.Place(done['dir']))
                    except OSError as e:
                        self.log.append(f"Couldn't copy the info: {e}")
                then()
            self._finish('save', args, dest, saved)

    def _report(self, name, walls, cave, notes):
        """What the save's report.json says of how the map was made: what a library scan's own
        says was done before it was opened, then what was done here."""
        result = self.result or {}
        before = (self.scan.report or {}) if self.scan and self.scan.kind == 'final' else {}

        def earlier(key):
            return before[key] if isinstance(before.get(key), list) else []
        report = {
            'name': name, 'saved': time.strftime('%Y-%m-%d %H:%M:%S'),
            'scans': result.get('labels'),
            'merged_folder': result.get('out_dir') or before.get('merged_folder'),
            'merge': result.get('report'),
            'trims': earlier('trims') + [s.info for s in self.stages if s.kind == 'strays'],
            'edits': earlier('edits') + [{'kind': s.kind, **s.info} for s in self.stages
                                         if s.kind in ('ghosts', 'area', 'cut')],
            'walls': walls.info if walls else None,
            'cave': cave or None, 'notes': notes or None,
        }
        if self.scan:
            report['edited_from'] = self.scan.rel
        if self.recordings:
            report['recordings'] = self.recordings  # so a renamed folder doesn't lose them
        return report

    def _marker_args(self):
        """The library scan's markers, as they are now, with those of their photos still there."""
        if not self.scan:
            return []
        where = self.scan.place
        markers, photos = scaninfo.photos_there(where, scaninfo.read_markers(where))
        if not markers:
            return []
        return [f"--markers={self._write_json('markers', markers)}",
                *([f'--photos={where.path(scaninfo.PHOTO_DIR)}'] if photos else [])]

    def _clean(self, step, kind, *args):
        """Run a step that leaves a new stage of the map. The caller holds self.lock."""
        self._stage()  # an error if there's none yet
        out = self._new_path('stage')

        def made(info):
            self.stages.append(Stage(kind, os.path.join(out, 'points.pcd'), out, info))
            self.found = None
        self._finish(step, [*args, f'--base-view={self.stages[0].view}'], out, made)

    def _finish(self, step, args, out, on_done):
        """Run a finish.py step on the current stage. The caller holds self.lock."""
        self._launch(step, command('finish.py', step, '--json', *args, '--', self._stage().points,
                                   out), out, on_done)

    def _launch(self, task, cmd, out, on_done):
        """Run cmd, which writes the folder out; on_done(its 'done' event) when it succeeds. The
        caller holds self.lock."""
        proc = self.begin(task, cmd)

        def follow():
            if not self.follow(proc, on_done):
                self._discard(out)
        threading.Thread(target=follow, daemon=True).start()

    def _check_idle(self):
        """The caller holds self.lock."""
        if self.state == 'running':
            raise HttpError(409, f'Wait for the {self.task} to finish, or cancel it')

    def _input(self, fid):
        return os.path.join(self.dir, 'inputs', fid)

    def _new_path(self, kind):
        self.seq += 1
        return os.path.join(self.dir, f'{kind}{self.seq}')

    def _write_json(self, kind, value):
        path = self._new_path(kind) + '.json'
        with open(path, 'w') as f:
            json.dump(value, f)
        return path

    def _discard(self, folder):
        """Delete a step's folder: GBs, with a copy of the map. One outside the job's (the view of
        a library scan opened to edit, or a scan being saved) isn't its to delete."""
        if os.path.dirname(folder) == self.dir:
            shutil.rmtree(folder, ignore_errors=True)


def _safe_name(label):
    """A file name for an upload: the label's last part, with only safe characters, and short
    enough for any disk."""
    name = re.sub(r'[^A-Za-z0-9._-]', '_', label.replace('\\', '/').rsplit('/', 1)[-1])
    return name.lstrip('.')[-200:] or 'scan'


def suggest_name(out_root, scan):
    """A name to save an edit of scan as, free in out_root: its own name (made fit for NAME)
    unless it's a final scan, then <name>_2, <name>_3..."""
    base = re.sub(r'[^A-Za-z0-9_.-]', '_', scan.name())
    base = re.sub(r'^[^A-Za-z0-9]+', '', base)[:NAME_MAX] or 'scan'

    def free(name):
        return not os.path.lexists(os.path.join(out_root, name))
    if scan.kind != 'final' and free(base):
        return base
    for i in itertools.count(2):
        suffix = f'_{i}'
        name = base[:NAME_MAX - len(suffix)] + suffix
        if free(name):
            return name
