"""A scan's Info (the Info tab): the place it's of (its name too; `cave` in the data), notes, and
about the place: where it or its entrance is, a photo of it, a description, tags and files added
to it; its cover photo (the Publish tab), shown on its card in the online library; and its markers
(the Publish tab): named spots, with photos taken there. They're kept in the scan's own folder (a
loose cloud, which shares its folder with others, keeps them beside it under its file name instead:
cave.pcd.info.json, cave.pcd.markers.json, cave.pcd.photos/…; see Place):

    info.json       {"cave": str, "notes": str, "description": str, "tags": [id],
                     "entrance": {"lat", "lon", "alt"} | null, "photo": "entrance.webp" | null,
                     "entrance_online": "exact" | "approximate" | "none",
                     "cover": "cover.webp" | null}
    entrance.webp   the photo, at most about 1600 px (entrance.jpg from a browser without WebP)
    cover.webp      the cover photo, likewise (or cover.jpg)
    attachments/    files added to the Info (a survey, a PDF, a trip report…), kept as they
                    came, only offered for downloading
    markers.json    {"levelled": bool, "markers": [{"name", "note", "p": [x, y, z],
                     "photos": [name]}]}, p in the scan's frame
    markers.csv     the same, for a spreadsheet
    photos/         the markers' photos, named by add_marker_photo

cave and notes, when info.json has them, are the scan's own (library.py), in place of
report.json's from its save: a cave of '' is no place. A scan is named by its place (library.py
Scan.name), so a new scan saved from this one (Save as a new scan) takes its name with the rest.

Markers are placed on the Publish tab, as they go online with what's shown there rather than with
the points. A new scan saved from this one takes them as they are then (finish.py save, which turns
them with it when it's levelled).

These files are the one exception to the editor never writing in a scan's folder: they're about
the place, not the scan's points, so they're changed in place rather than saved as a new scan.
Each is written to a temporary file and renamed, and the folder's modified time is put back,
because it dates sessions and a fresh final folder without report.json reads as still saving.
Keys this version doesn't know are kept. Tag ids are checked for shape only: the list is the web
app's (web/src/lib/info.ts).
"""

import contextlib
import csv
import errno
import io
import json
import math
import os
import re
import secrets
import shutil
import threading
import unicodedata

FILE = 'info.json'
PHOTO_TYPES = {'.webp': 'image/webp', '.jpg': 'image/jpeg'}
# The Info's photos, by the info.json key that names each: its file is <stem>.webp or <stem>.jpg.
PHOTO_STEMS = {'photo': 'entrance', 'cover': 'cover'}
PHOTO_MAX = 8 << 20          # bytes: a 1600 px WebP is a few hundred kB
SHARES = ('exact', 'approximate', 'none')
DEFAULT_SHARE = 'approximate'
TAG = re.compile(r'^[a-z0-9][a-z0-9-]{0,31}$')
MAX_TAGS = 32
MAX_DESCRIPTION = 5000
TEXTS = {'cave': 200, 'notes': 5000}  # the details, and their most characters
FILES = 'attachments'        # the folder of files added to the Info
FILE_MAX = 500 << 20         # bytes in one file
MAX_FILES = 100
FILE_NAME_MAX = 120          # characters
_BAD_NAME = re.compile(r'[<>:"/\\|?*\x00-\x1f\x7f]')
_RESERVED = re.compile(r'(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)', re.I)
MARKERS = 'markers.json'
MARKERS_CSV = 'markers.csv'
MAX_MARKERS = 2000
PHOTO_DIR = 'photos'         # the markers' photos
MARKER_PHOTO = re.compile(r'^[A-Za-z0-9_-]{1,40}\.(webp|jpg)$')  # a name add_marker_photo gives
MARKER_PHOTOS = 50           # photos on one marker, at most (web/src/lib/tools.svelte.ts's)


class InfoError(Exception):
    def __init__(self, code, msg):
        super().__init__(msg)
        self.code = code


def empty():
    return {'cave': None, 'notes': None, 'description': '', 'tags': [],
            'entrance': None, 'photo': None, 'entrance_online': DEFAULT_SHARE, 'cover': None}


def _photo_names(key):
    return {PHOTO_STEMS[key] + ext for ext in PHOTO_TYPES}


def _entrance(value, strict):
    """{lat, lon, alt} in range, or None. Strict: anything else is an error, not None."""
    if value is None:
        return None
    try:
        lat, lon = float(value['lat']), float(value['lon'])
        alt = value.get('alt')
        alt = None if alt is None or alt == '' else float(alt)
        ok = (math.isfinite(lat) and math.isfinite(lon) and abs(lat) <= 90 and abs(lon) <= 180
              and (alt is None or (math.isfinite(alt) and -1000 <= alt <= 9000)))
    except (TypeError, KeyError, ValueError, AttributeError):
        ok = False
    if not ok:
        if strict:
            raise InfoError(400, 'The location needs a latitude (-90 to 90), a longitude (-180 to '
                                 '180) and, if given, an altitude in metres')
        return None
    return {'lat': round(lat, 7), 'lon': round(lon, 7),
            'alt': None if alt is None else round(alt, 1)}


def _tags(value, strict):
    if not isinstance(value, list) or (strict and (
            len(value) > MAX_TAGS or not all(isinstance(t, str) and TAG.match(t) for t in value))):
        if strict:
            raise InfoError(400, 'Bad tags')
        return []
    out = []
    for t in value:
        if isinstance(t, str) and TAG.match(t) and t not in out:
            out.append(t)
    return out[:MAX_TAGS]


def _text(value, most):
    return value.strip()[:most] if isinstance(value, str) else None


def normalise(raw):
    """info.json as read: what's usable of it, with defaults for the rest. A detail (cave, notes)
    it doesn't have is None: the save's (report.json) stands."""
    raw = raw if isinstance(raw, dict) else {}
    share = raw.get('entrance_online')
    return {
        **{k: _text(raw.get(k), most) for k, most in TEXTS.items()},
        'description': raw['description'][:MAX_DESCRIPTION]
        if isinstance(raw.get('description'), str) else '',
        'tags': _tags(raw.get('tags'), False),
        'entrance': _entrance(raw.get('entrance'), False),
        'entrance_online': share if share in SHARES else DEFAULT_SHARE,
        **{key: raw.get(key) if raw.get(key) in _photo_names(key) else None
           for key in PHOTO_STEMS},
    }


def validate(body):
    """What the page sends to save (all but the photos, which have their own calls), checked."""
    if not isinstance(body, dict):
        raise InfoError(400, 'Bad info')
    description = body.get('description', '')
    if not isinstance(description, str):
        raise InfoError(400, 'The description must be text')
    if len(description) > MAX_DESCRIPTION:
        raise InfoError(400, f'The description is too long (at most {MAX_DESCRIPTION:,} '
                             f'characters)')
    share = body.get('entrance_online', DEFAULT_SHARE)
    if share not in SHARES:
        raise InfoError(400, f"entrance_online must be {', '.join(SHARES)}")
    details = {}
    for key, most in TEXTS.items():  # each only when sent: an older page's save keeps them
        if key not in body:
            continue
        value = body[key]
        if value is not None and not isinstance(value, str):
            raise InfoError(400, f'The {key} must be text')
        if value and len(value.strip()) > most:
            raise InfoError(400, f'The {key} is too long (at most {most:,} characters)')
        details[key] = (value or '').strip()
    return {**details, 'description': description.strip(),
            'tags': _tags(body.get('tags', []), True),
            'entrance': _entrance(body.get('entrance'), True), 'entrance_online': share}


class Place:
    """Where a scan's Info and markers are kept: in its own folder (info.json, markers.json,
    photos/…), or, for a loose cloud sharing its folder with others, beside it under its file name
    (cave.pcd.info.json, cave.pcd.markers.json, cave.pcd.photos/…), so each has its own."""

    def __init__(self, folder, prefix=''):
        self.dir = folder
        self.prefix = prefix

    def path(self, name):
        return os.path.join(self.dir, self.prefix + name)


def place(scan):
    """Where a library scan's Info and markers are kept."""
    if scan.kind == 'cloud':
        return Place(scan.dir, os.path.basename(scan.path) + '.')
    return Place(scan.dir)


def _at(where):
    """A Place: as given, or a scan's own folder."""
    return where if isinstance(where, Place) else Place(where)


def _json(path):
    try:
        with open(path, encoding='utf-8') as f:
            value = json.load(f)
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def _raw(where):
    return _json(_at(where).path(FILE))


def read(where):
    """The info kept there (a scan's folder, or a Place), or None when it has none."""
    where = _at(where)
    if not os.path.isfile(where.path(FILE)):
        return None
    info = normalise(_raw(where))
    for key in PHOTO_STEMS:
        if info[key] and not os.path.isfile(where.path(info[key])):
            info[key] = None
    return info


def problem(scan):
    """Why a library scan's info can't be changed, or None."""
    if scan.kind == 'saving':
        return "It's still being saved."
    return None


def state(scan):
    """What a scan's page needs to show and edit its info."""
    where = place(scan)
    info = read(where)

    def photo(key):
        if info and info[key]:
            with contextlib.suppress(OSError):
                st = os.stat(where.path(info[key]))
                return {'name': info[key], 'size': st.st_size, 'modified': st.st_mtime_ns}
        return None
    why = problem(scan)
    return {'info': info, 'info_photo': photo('photo'), 'info_cover': photo('cover'),
            'info_files': list_files(where),
            'info_problem': why, 'info_writable': why is None and os.access(scan.dir, os.W_OK)}


class _Keep:
    """Puts the folder's modified time back after writing in it (see the module's note). Writes
    at once in one folder share the time from before the first, put back after the last."""

    _open = {}  # folder -> [writes in it now, its times before them]

    def __init__(self, folder):
        self.folder = folder

    def __enter__(self):
        with _SAVING:
            kept = self._open.get(self.folder)
            if kept is None:
                try:
                    st = os.stat(self.folder)
                    times = (st.st_atime_ns, st.st_mtime_ns)
                except OSError:
                    times = None
                kept = self._open[self.folder] = [0, times]
            kept[0] += 1
        return self

    def __exit__(self, *exc):
        with _SAVING:
            kept = self._open[self.folder]
            kept[0] -= 1
            if kept[0] == 0:
                del self._open[self.folder]
                if kept[1]:
                    with contextlib.suppress(OSError):
                        os.utime(self.folder, ns=kept[1])


def _refused(folder, err):
    if isinstance(err, OSError) and err.errno in (errno.EACCES, errno.EPERM, errno.EROFS):
        return InfoError(409, f"Can't save the info: the scan's folder is read-only ({folder}). "
                              'Copy the scan somewhere you can write to, or change the '
                              "folder's permissions.")
    return InfoError(500, f"Couldn't save the info in {folder}: {err}")


def _writable(where):
    if not os.access(where.dir, os.W_OK):
        raise _refused(where.dir, PermissionError(errno.EACCES, 'read-only'))


# The server answers on many threads: info.json is read, changed and written back under this, so
# two saves at once (an autosave and a photo, say) can't drop one another's changes.
_SAVING = threading.RLock()


def write_whole(path, data):
    """Write a file all at once: a temporary file beside it, then renamed over it. The temporary
    file's name is its own, so two writes at once can't tear it."""
    tmp = os.path.join(os.path.dirname(path),
                       f'.{os.path.basename(path)}.{secrets.token_hex(4)}.part')
    try:
        with open(tmp, 'wb') as f:
            f.write(data)
        os.replace(tmp, path)
    except OSError:
        with contextlib.suppress(OSError):
            os.remove(tmp)
        raise


def _put_json(path, value):
    write_whole(path, json.dumps(value, indent=2, ensure_ascii=False).encode() + b'\n')


def _save(where, changes):
    raw = _raw(where)
    raw.update(changes)
    _put_json(where.path(FILE), raw)


def write(where, body):
    """Save the details, description, tags, entrance and its sharing; the photos and the files
    stay as they are."""
    values = validate(body)
    where = _at(where)
    _writable(where)
    with _Keep(where.dir), _SAVING:
        try:
            current = read(where) or empty()
            _save(where, {**values, **{key: current[key] for key in PHOTO_STEMS}})
        except OSError as e:
            raise _refused(where.dir, e)
    return read(where)


def photo_ext(data):
    """A photo's extension from its first bytes: .webp, .jpg, or None for anything else (the
    Info's photos, and the markers' photos)."""
    if data[:4] == b'RIFF' and data[8:12] == b'WEBP':
        return '.webp'
    if data[:3] == b'\xff\xd8\xff':
        return '.jpg'
    return None


def write_photo(where, data, key='photo'):
    """One of the Info's photos (WebP, or JPEG; key as in PHOTO_STEMS), in place of any before
    it."""
    if len(data) > PHOTO_MAX:
        raise InfoError(413, f'The photo is too big (at most {PHOTO_MAX >> 20} MB)')
    ext = photo_ext(data)
    if not ext:
        raise InfoError(415, 'The photo must be a WebP or JPEG image')
    name = PHOTO_STEMS[key] + ext
    where = _at(where)
    _writable(where)
    with _Keep(where.dir), _SAVING:
        try:
            write_whole(where.path(name), data)
            for other in _photo_names(key):
                if other != name and os.path.isfile(where.path(other)):
                    os.remove(where.path(other))
            _save(where, {**(read(where) or empty()), key: name})
        except OSError as e:
            raise _refused(where.dir, e)
    return read(where)


def remove_photo(where, key='photo'):
    with _SAVING:
        return _remove_photo(_at(where), key)


def _remove_photo(where, key):
    info = read(where)
    if not info or not info[key]:
        return info
    _writable(where)
    with _Keep(where.dir):
        try:
            with contextlib.suppress(FileNotFoundError):
                os.remove(where.path(info[key]))
            _save(where, {**info, key: None})
        except OSError as e:
            raise _refused(where.dir, e)
    return read(where)


def photo_path(where, key='photo'):
    where = _at(where)
    info = read(where)
    return where.path(info[key]) if info and info[key] else None


def link_or_copy(src, dest):
    """A hard link where the file system allows one, else a copy: for files never changed in
    place, so the two can share their bytes."""
    try:
        os.link(src, dest)
    except OSError:
        shutil.copyfile(src, dest)


def copy(src, dest):
    """Carry a scan's info (from its folder, or a Place) over to a new scan saved from it, in the
    folder dest (Save as a new scan): info.json, its photos and its files (linked where they can
    be: they're never changed in place). True if there was any."""
    if not src:
        return False
    src, to = _at(src), Place(dest)
    names = list_files(src)
    has_info = os.path.isfile(src.path(FILE))
    if not has_info and not names:
        return False
    if has_info:
        _put_json(to.path(FILE), _raw(src))
        info = read(src) or {}
        for key in PHOTO_STEMS:
            if info.get(key):
                shutil.copyfile(src.path(info[key]), to.path(info[key]))
    if names:
        os.makedirs(to.path(FILES), exist_ok=True)
        for f in names:
            link_or_copy(os.path.join(src.path(FILES), f['name']),
                         os.path.join(to.path(FILES), f['name']))
    return True


def file_name(name):
    """Whether an added file may have this name: one every system can save (as the page makes
    them: web/src/lib/info.ts fileName), not hidden, at most FILE_NAME_MAX characters."""
    return (isinstance(name, str) and 0 < len(name) <= FILE_NAME_MAX
            and name == unicodedata.normalize('NFC', name) and not _BAD_NAME.search(name)
            and name[0] not in '. ' and name[-1] not in '. ' and not _RESERVED.match(name))


def list_files(where):
    """The files added to the Info: [{name, size, modified}], by name. Ones put in the folder by
    hand are listed too, if they have names the page could have given."""
    out = []
    try:
        entries = list(os.scandir(_at(where).path(FILES)))
    except OSError:
        return out
    for e in entries:
        with contextlib.suppress(OSError):
            if file_name(e.name) and e.is_file():
                st = e.stat()
                out.append({'name': e.name, 'size': st.st_size, 'modified': st.st_mtime_ns})
    return sorted(out, key=lambda f: (f['name'].casefold(), f['name']))


def file_path(where, name):
    """An added file's path, or None if there's no such file."""
    if not file_name(name):
        return None
    path = os.path.join(_at(where).path(FILES), name)
    return path if os.path.isfile(path) else None


def check_file(where, name, length):
    """Why a file can't be added (an InfoError), before any of it is read."""
    if not file_name(name):
        raise InfoError(400, "That file name can't be used: no / \\ : * ? \" < > |, not starting "
                             f'with a dot, at most {FILE_NAME_MAX} characters')
    if length > FILE_MAX:
        raise InfoError(413, f'{name} is too big (at most {FILE_MAX >> 20} MB)')
    if file_path(where, name) is None and len(list_files(where)) >= MAX_FILES:
        raise InfoError(409, f'The Info has {MAX_FILES} files already, the most it takes')
    _writable(_at(where))


def receive(read_chunk, length, f):
    """Copy length bytes from read_chunk(n) (a request's body) into f, a megabyte at a time.
    Returns how many never came."""
    left = length
    while left > 0:
        chunk = read_chunk(min(left, 1 << 20))
        if not chunk:
            break
        f.write(chunk)
        left -= len(chunk)
    return left


def write_file(where, name, length, read_chunk):
    """Add a file (or put a new one in place of one so named): length bytes from read_chunk(n),
    written to a temporary file and renamed."""
    where = _at(where)
    check_file(where, name, length)
    files = where.path(FILES)
    with _Keep(where.dir):
        tmp = os.path.join(files, f'.{name}.{secrets.token_hex(4)}.part')
        try:
            os.makedirs(files, exist_ok=True)
            with open(tmp, 'wb') as f:
                left = receive(read_chunk, length, f)
            if left:
                raise InfoError(400, f'{name}: the upload stopped before the end')
            os.replace(tmp, os.path.join(files, name))
        except OSError as e:
            raise _refused(where.dir, e)
        finally:
            with contextlib.suppress(OSError):
                os.remove(tmp)


def remove_file(where, name):
    """Take an added file away (and its folder, once that's empty)."""
    where = _at(where)
    path = file_path(where, name)
    if path is None:
        raise InfoError(404, 'No such file')
    files = where.path(FILES)
    if not os.access(files, os.W_OK):
        raise _refused(where.dir, PermissionError(errno.EACCES, 'read-only'))
    with _Keep(where.dir):
        try:
            os.remove(path)
            if not os.listdir(files):
                os.rmdir(files)
        except OSError as e:
            raise _refused(where.dir, e)


def validate_markers(value):
    """The markers the page sends ([{name, note, p: [x, y, z], photos: [name]}]), checked. photos
    is left out of a marker that has none."""
    if not value:
        return []
    if not isinstance(value, list) or len(value) > MAX_MARKERS:
        raise InfoError(400, 'Bad markers')
    out = []
    for m in value:
        try:
            p = [float(v) for v in m['p']]
            name = str(m.get('name') or '').strip()[:60] or 'Marker'
            note = str(m.get('note') or '').strip()[:500]
            photos = m.get('photos') or []
        except (TypeError, KeyError, ValueError, AttributeError):
            raise InfoError(400, 'Bad markers')
        if len(p) != 3 or not all(math.isfinite(v) for v in p):
            raise InfoError(400, 'Bad markers')
        if not isinstance(photos, list) or len(photos) > MARKER_PHOTOS or not all(
                isinstance(n, str) and MARKER_PHOTO.match(n) for n in photos):
            raise InfoError(400, 'Bad marker photos')
        out.append({'name': name, 'note': note, 'p': p,
                    **({'photos': list(dict.fromkeys(photos))} if photos else {})})
    return out


def read_markers(where):
    """The markers kept there, each with the names in its photos that could be one's
    (photos_there says which are there)."""
    markers = _json(_at(where).path(MARKERS)).get('markers')
    out = []
    for m in markers if isinstance(markers, list) else []:
        if not (isinstance(m, dict) and isinstance(m.get('p'), list) and len(m['p']) == 3):
            continue
        photos = m.get('photos')
        out.append({**m, 'photos': [n for n in photos if isinstance(n, str)
                                    and MARKER_PHOTO.match(n)] if isinstance(photos, list) else []})
    return out


def photos_there(where, markers):
    """The markers with only those of their photos that are there, and those photos' sizes:
    ([marker], {name: bytes})."""
    folder = _at(where).path(PHOTO_DIR)
    sizes = {}
    for m in markers:
        for n in m.get('photos', []):
            with contextlib.suppress(OSError):
                sizes[n] = os.path.getsize(os.path.join(folder, n))
    return [{**m, 'photos': [n for n in m.get('photos', []) if n in sizes]} for m in markers], sizes


def marker_photo(where, name):
    """One of the markers' photos there, to show: its path, or None. One added and not on a marker
    yet is shown too, as the page shows it before it sends the markers with it."""
    if not (isinstance(name, str) and MARKER_PHOTO.match(name)):
        return None
    path = os.path.join(_at(where).path(PHOTO_DIR), name)
    return path if os.path.isfile(path) else None


def write_markers(where, markers, levelled):
    """markers.json and markers.csv, each written all at once. The CSV has a photos column (each
    photo's file, joined by ;) only when there are photos."""
    where = _at(where)
    _put_json(where.path(MARKERS), {'levelled': levelled, 'markers': markers})
    photos = any(m.get('photos') for m in markers)
    text = io.StringIO()
    w = csv.writer(text)
    w.writerow(['name', 'x', 'y', 'z', 'note'] + (['photos'] if photos else []))
    for m in markers:
        w.writerow([m['name'], *m['p'], m.get('note', '')] + (
            [';'.join(f'{where.prefix}{PHOTO_DIR}/{p}' for p in m.get('photos') or [])]
            if photos else []))
    write_whole(where.path(MARKERS_CSV), text.getvalue().encode())


def set_markers(where, value):
    """Put the markers sent from the Publish tab in place of those kept there, and delete the
    photos that were on them and aren't any more. Returns them as read_markers does."""
    markers = validate_markers(value)
    where = _at(where)
    if any(marker_photo(where, n) is None for m in markers for n in m.get('photos', [])):
        raise InfoError(409, "A marker's photo isn't here any more: take it off and add it again")
    _writable(where)
    with _Keep(where.dir), _SAVING:
        try:
            before = {n for m in read_markers(where) for n in m['photos']}
            write_markers(where, markers, _json(where.path(MARKERS)).get('levelled', False))
            # Only those that were on a marker: one just added is on none until the page sends it.
            for n in before - {n for m in markers for n in m.get('photos', [])}:
                with contextlib.suppress(FileNotFoundError):
                    os.remove(os.path.join(where.path(PHOTO_DIR), n))
        except OSError as e:
            raise _refused(where.dir, e)
    return read_markers(where)


def add_marker_photo(where, data):
    """A photo for a marker (WebP or JPEG, made small by the page), kept in photos/ under a new
    name, which it returns. It's on no marker until set_markers puts it on one."""
    if len(data) > PHOTO_MAX:
        raise InfoError(413, f'The photo is too big (at most {PHOTO_MAX >> 20} MB)')
    ext = photo_ext(data)
    if not ext:
        raise InfoError(415, 'The photo must be a WebP or JPEG image')
    where = _at(where)
    _writable(where)
    name = secrets.token_hex(6) + ext
    with _Keep(where.dir):
        try:
            os.makedirs(where.path(PHOTO_DIR), exist_ok=True)
            write_whole(os.path.join(where.path(PHOTO_DIR), name), data)
        except OSError as e:
            raise _refused(where.dir, e)
    return name
