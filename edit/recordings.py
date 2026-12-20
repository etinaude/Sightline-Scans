"""The raw recordings in out_root: each session's ROS 2 bag (a folder holding metadata.yaml and the
.mcap files the rig wrote), and which of them a scan was made from, so that publishing can put
them online with it, unprocessed.

A recording is known by when it started (metadata.yaml's starting_time, in ns), not by its folder:
users rename folders, and a session's map often lives elsewhere (process.sh puts it in
<session>_glim, and a join's in joined_<time>). Only small reads: each bag's metadata.yaml, its
folder listing, and report.json or recordings.json beside a map. Stdlib only: glim.py imports it
too.
"""

import json
import os
import re

META = 'metadata.yaml'
LINKS = 'recordings.json'  # beside a map: {"recordings": [ids]}, written by glim.py export
DEPTH = 3                  # out_root/cave/session/bag at most
RIG_LIDAR = 'livox_ros_driver2/msg/CustomMsg'  # the driver's own message: the rig recorded it

# The bag's own start and duration come first in metadata.yaml, before each file's.
_START = re.compile(r'^\s*starting_time:\s*\n\s*nanoseconds_since_epoch:\s*(\d+)', re.M)
_DURATION = re.compile(r'^\s*duration:\s*\n\s*nanoseconds:\s*(\d+)', re.M)


def read(bag):
    """The recording in a bag folder: {'id', 'bag', 'duration_s', 'files': [{'name', 'size'}],
    'rig'}, or None if it isn't a closed bag (no metadata.yaml: still recording, or cut off by a
    power cut, which process.sh reindexes). 'rig' says whether it's the driver's own messages
    rather than a copy converted from them (glim.py convert's, which has the same start)."""
    try:
        with open(os.path.join(bag, META), encoding='utf-8') as f:
            text = f.read(1 << 20)
        names = sorted(n for n in os.listdir(bag) if n.endswith('.mcap'))
        files = [{'name': n, 'size': os.path.getsize(os.path.join(bag, n))} for n in names]
    except (OSError, UnicodeDecodeError):
        return None
    start = _START.search(text)
    if not start or not files:
        return None
    duration = _DURATION.search(text)
    return {'id': start.group(1), 'bag': bag,
            'duration_s': round(int(duration.group(1)) / 1e9, 1) if duration else None,
            'files': files, 'rig': RIG_LIDAR in text}


def find(root):
    """Every recording under root, at most DEPTH folders down, once each by id (the rig's own
    before a converted copy), each with 'name' (its session: the folder holding bag/, or the bag
    folder itself) and 'folder' (that, relative to root). Sorted by start."""
    root = os.path.realpath(root)
    found = {}
    for here, dirs, names in os.walk(root):
        depth = os.path.relpath(here, root).count(os.sep) + (here != root)
        dirs[:] = sorted(d for d in dirs if not d.startswith('.')) if depth < DEPTH else []
        if META not in names:
            continue
        rec = read(here)
        if rec is None:
            continue
        session = os.path.dirname(here) if os.path.basename(here) == 'bag' else here
        if session == root:
            continue
        rec['folder'] = os.path.relpath(session, root)
        rec['name'] = os.path.basename(session)
        old = found.get(rec['id'])
        if old is None or (rec['rig'] and not old['rig']):
            found[rec['id']] = rec
    return sorted(found.values(), key=lambda r: int(r['id']))


def bags_beside(folder):
    """The bag folders a map in folder was made from, going by where process.sh puts things: the
    session's own bag/, or for <session>_glim, <session>/bag."""
    folder = os.path.normpath(folder)
    out = [os.path.join(folder, 'bag')]
    if folder.endswith('_glim'):
        out.append(os.path.join(folder[:-len('_glim')], 'bag'))
    return [b for b in out if os.path.isdir(b)]


def ids_beside(folder):
    return [r['id'] for r in map(read, bags_beside(folder)) if r]


def _listed(doc):
    ids = (doc or {}).get('recordings') if isinstance(doc, dict) else None
    return [str(i) for i in ids if re.fullmatch(r'\d{1,20}', str(i))] if isinstance(ids, list) \
        else []


def _read_json(path):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def made_from(root, folder, report=None):
    """The ids of the recordings the scan in folder was made from, as far as can be told: those
    its save noted (report.json's recordings), or listed beside its map (recordings.json), or the
    bag of its own session; else the same for the scan it was edited from (report.json's
    edited_from), and so on back. [] if none is known (a merge, or a join made before
    recordings.json): the Publish page then asks."""
    root = os.path.realpath(root)
    seen = set()
    while folder and os.path.realpath(folder).startswith(root + os.sep) and folder not in seen:
        seen.add(folder)
        ids = (_listed(report) or _listed(_read_json(os.path.join(folder, LINKS)))
               or ids_beside(folder))
        if ids:
            return ids
        prior = (report or {}).get('edited_from') if isinstance(report, dict) else None
        if not isinstance(prior, str) or not prior:
            return []
        folder = os.path.join(root, prior)
        report = _read_json(os.path.join(folder, 'report.json'))
    return []


def write_links(folder, ids):
    """recordings.json in folder, naming the recordings its map was made from."""
    with open(os.path.join(folder, LINKS), 'w', encoding='utf-8') as f:
        json.dump({'recordings': list(ids)}, f)
