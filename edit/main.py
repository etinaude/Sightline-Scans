"""The editor: merge, edit and publish scans. With files, merge them here instead.

    edit.sh                         the editor in the browser
    edit.sh A.pcd B.pcd [-o DIR]    merge here; writes DIR/merged.pcd, merged.ply, report.json

Files that don't fit together (different places, or too little overlap) are an error, and
nothing is written. See merge.py for how the fit is found and checked.
"""

import argparse
import json
import os
import signal
import sys
import time

import progress

DEFAULT_OUT = '~/cave_maps/merged_%Y%m%d_%H%M%S'
PORT = 8790  # the editor's, at http://localhost:8790


def _parser():
    p = argparse.ArgumentParser(
        prog='edit.sh', description=__doc__.split('\n\n')[0],
        epilog='With no files, opens the editor in the browser.',
        formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('files', nargs='*', help='scan files: PCD, PLY, XYZ or PTS')
    p.add_argument('-o', '--out', metavar='DIR',
                   help=f"output folder (default {DEFAULT_OUT.replace('%', '%%')}; for the "
                   "interface, where each merge goes, named by time)")
    # Used by the web interface, which runs each merge as `main.py --json ...` with its settings.
    p.add_argument('--voxel', type=float, default=0.0, help=argparse.SUPPRESS)  # 0: from the maps
    p.add_argument('--min-overlap', type=float, default=5.0, help=argparse.SUPPRESS)  # %
    p.add_argument('--resolution', type=float, default=0.02, help=argparse.SUPPRESS)  # m
    p.add_argument('--json', action='store_true', help=argparse.SUPPRESS)
    p.add_argument('--label', action='append', default=[], help=argparse.SUPPRESS)
    p.add_argument('--view-cache', help=argparse.SUPPRESS)
    return p


def labels_for(paths):
    """File names, or parent/name where names repeat (every session saves map.pcd)."""
    names = [os.path.basename(p) for p in paths]
    labels = []
    for p, n in zip(paths, names):
        if names.count(n) > 1:
            n = os.path.join(os.path.basename(os.path.dirname(os.path.abspath(p))), n)
        labels.append(n)
    for i, l in enumerate(labels):
        if labels.count(l) > 1:
            labels[i] = f'{l} ({labels[:i + 1].count(l)})'
    return labels


def out_dir_for(out):
    path = os.path.realpath(os.path.expanduser(time.strftime(out or DEFAULT_OUT)))
    if os.path.exists(os.path.join(path, 'merged.pcd')):
        raise SystemExit(f'{path} already has a merged.pcd; choose another folder with -o')
    return path


def write_outputs(out_dir, result, opts):
    import cloudio
    import merge
    import track
    # Written beside it, then moved in: a cancelled merge leaves no half-written map listed.
    with cloudio.staged(out_dir, into_existing=True) as out:
        pcd = os.path.join(out, 'merged.pcd')
        cloudio.write_pcd(pcd, result.xyz, result.intensity, result.source, result.time)
        cloudio.write_ply(os.path.join(out, 'merged.ply'), result.xyz, result.intensity,
                          result.source, result.time)
        if result.path is not None:
            track.write(pcd, result.path)  # merged.path.csv, for both
        rep = merge.report(result, opts)
        with open(os.path.join(out, 'report.json'), 'w') as f:
            json.dump(rep, f, indent=2)
    return rep


def summary(result):
    lines = []
    for s, T in zip(result.scans, result.transforms):
        if s.fit is None:
            lines.append(f'  {s.label}: {len(s.xyz):,} points, the frame of the merged map'
                         if s is result.scans[0] else f'  {s.label}: {len(s.xyz):,} points')
            continue
        f = s.fit
        lines.append(f'  {s.label}: {len(s.xyz):,} points; overlap {f.overlap:.0%}, agreement '
                     f'{f.agreement:.0%}, RMS {f.rms * 100:.1f} cm'
                     + (', the frame of the merged map' if s is result.scans[0] else ''))
    return '\n'.join(lines)


def run_merge(args):
    """Merge (or, for one file, just load) args.files. Returns (result, out_dir, report)."""
    import merge
    log = progress.logger(args.json)
    labels = args.label or labels_for(args.files)
    if len(labels) != len(args.files):
        raise SystemExit('internal error: one --label per file')
    opts = merge.Options(voxel=args.voxel, min_overlap=args.min_overlap / 100,
                         resolution=args.resolution)
    single = len(args.files) == 1
    out_dir = None if single else out_dir_for(args.out)
    result = merge.merge(args.files, labels, opts, log)
    rep = None
    if not single and len(result.scans) > 1:
        log(f'Writing {out_dir}', 0.95)
        rep = write_outputs(out_dir, result, opts)
    elif not single:
        out_dir = None  # every file was the same one
    if args.view_cache:
        log('Preparing the 3D view', 0.98)
        import viewdata
        viewdata.write(args.view_cache, result.xyz, result.intensity, result.source,
                       [s.label for s in result.scans], log=lambda m, p=None: log(m, 0.98),
                       time=result.time, path=result.path)
    return result, out_dir, rep


def main(argv=None):
    args = _parser().parse_args(argv)
    # The editor cancels with SIGTERM: exit through the clean-up, as progress.run's steps do.
    signal.signal(signal.SIGTERM, lambda signum, frame: sys.exit(143))
    if args.min_overlap < 0 or args.min_overlap > 100:
        raise SystemExit('--min-overlap is a percentage, 0-100')
    if args.voxel < 0 or args.resolution < 0:
        raise SystemExit('--voxel and --resolution must be positive (or 0)')
    import merge

    if args.json:
        try:
            result, out_dir, rep = run_merge(args)
        except merge.MergeError as e:
            print(json.dumps({'error': str(e)}), flush=True)
            return 1
        print(json.dumps({'done': {'out_dir': out_dir, 'report': rep,
                                   'labels': [s.label for s in result.scans],
                                   'warnings': result.warnings}}), flush=True)
        return 0

    if not args.files:
        import server
        return server.serve(args.out, PORT, True)

    if len(args.files) == 1:
        print('Only one file: nothing to merge. Open it in the editor instead.', file=sys.stderr)
        return 2
    try:
        result, out_dir, rep = run_merge(args)
    except merge.MergeError as e:
        print(f'\nCan\'t merge: {e}', file=sys.stderr)
        return 1
    if out_dir:
        print(f'\nMerged {len(result.scans)} files into {len(result.xyz):,} points '
              f'in {result.seconds:.0f} s:\n{summary(result)}')
        for w in result.warnings:
            print(f'Warning: {w}')
        print(f'\n{out_dir}/merged.pcd\n{out_dir}/merged.ply\n{out_dir}/report.json')
    return 0


if __name__ == '__main__':
    sys.exit(main())
