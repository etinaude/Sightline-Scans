"""Progress of a step the server runs as a subprocess (main.py, finish.py, viewdata.py,
publish.py): messages for a terminal, or JSON lines for the server to follow.

A log function is log(msg, progress=None): msg is None for a progress-only update, and progress
runs from 0 to 1."""

import json
import signal
import sys


def quiet(msg, progress=None):
    pass


def text(msg, progress=None):
    if msg is not None:
        print(msg, flush=True)


def json_lines(msg, progress=None):
    event = {} if msg is None else {'log': msg}
    if progress is not None:
        event['progress'] = round(progress, 3)
    print(json.dumps(event), flush=True)


def logger(as_json):
    return json_lines if as_json else text


def run(step, args, errors, errors_to=None):
    """step(args, log) as a command's main, with --json (args.json) for the server: its result is
    a 'done' event, and an error of the `errors` types an 'error' event, or 'Error: ...' on
    errors_to (stdout by default). Returns the exit code."""
    # Cancelling sends SIGTERM: exit through the step's clean-up, so nothing half-written stays.
    signal.signal(signal.SIGTERM, lambda signum, frame: sys.exit(143))
    try:
        done = step(args, logger(args.json))
    except errors as e:
        if args.json:
            print(json.dumps({'error': str(e)}), flush=True)
        else:
            print(f'Error: {e}', file=errors_to or sys.stdout, flush=True)
        return 1
    if args.json:
        print(json.dumps({'done': done}), flush=True)
    return 0
