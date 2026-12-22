"""The editor's scripts (main.py, finish.py, viewdata.py, publish.py) run as subprocesses, with
--json, so that a step can be cancelled and its crash can't take the server down. Each prints its
progress as JSON lines (progress.py), kept here for the page to ask after."""

import contextlib
import json
import os
import signal
import subprocess
import sys
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
GRACE = 5.0  # seconds a cancelled step has to clean up before it's killed
# What a task couldn't do, for its error.
VERBS = {'merge': 'merge', 'find': 'look for those', 'drop': 'delete those', 'area': 'delete that',
         'cut': 'delete that', 'walls': 'make the walls', 'save': 'save',
         'prepare': 'prepare the view', 'publish': 'prepare the copies to publish',
         'recording': 'compress the recording'}


def command(script, *args):
    """The command line of one of the scripts, reporting to follow()."""
    return [sys.executable, os.path.join(HERE, script), *args]


class Step:
    """The latest subprocess run for something the page asked for, and how it's going."""

    def __init__(self, state, task=None):
        self.state = state  # idle or queued, then running, done, failed or cancelled
        self.task = task    # one of VERBS
        self.log = []
        self.progress = 0.0
        self.error = None
        self.proc = None
        self.lock = threading.Lock()

    def begin(self, task, cmd):
        """Start cmd; returns its subprocess, for follow(). The caller holds self.lock."""
        self.proc = _spawn(cmd)  # first: if it can't start, nothing is said to be running
        self.task = task
        self.state, self.log, self.progress, self.error = 'running', [], 0.0, None
        return self.proc

    def follow(self, proc, on_done):
        """Keep what proc prints until it ends, then on_done(its 'done' event) if it succeeded,
        before the state says so. Returns whether it did. Nothing is kept of one that was
        cancelled once another has begun."""
        done = None
        for line in proc.stdout:
            line = line.rstrip('\n')
            try:
                event = json.loads(line)
            except ValueError:
                event = None
            if not isinstance(event, dict):
                event = {'log': line}  # stray output: library warnings, a traceback
            with self.lock:
                if self.proc is not proc:
                    continue
                if 'log' in event:
                    self.log.append(str(event['log']))
                if 'progress' in event:
                    self.progress = float(event['progress'])
                if 'error' in event:
                    self.error = str(event['error'])
                if 'done' in event:
                    done = event['done']
        code = proc.wait()
        with self.lock:
            if self.proc is not proc or self.state == 'cancelled':
                return False
            if code == 0 and done is not None:
                try:
                    on_done(done)
                except Exception as e:  # noqa: BLE001 - else it would show as running for ever
                    self.state, self.error = 'failed', f"Couldn't use the result: {e}"
                    return False
                self.state, self.progress = 'done', 1.0
                return True
            self.state = 'failed'
            if not self.error:
                self.error = (f"Couldn't {VERBS[self.task]}: it stopped unexpectedly (exit code "
                              f"{code}). The log may say why.")
            return False

    def stop(self):
        """Cancel it, if it's queued or running. The caller holds self.lock."""
        if self.state == 'running':
            _kill(self.proc)
        if self.state in ('queued', 'running'):
            self.state, self.error = 'cancelled', None


def close(steps):
    """Stop every step still running, and wait for it: _kill's timer would die with the server."""
    procs = [s.proc for s in steps if s.proc and s.proc.poll() is None]
    for proc in procs:
        _signal(proc, signal.SIGTERM)
    end = time.monotonic() + GRACE
    for proc in procs:
        try:
            proc.wait(max(end - time.monotonic(), 0))
        except subprocess.TimeoutExpired:
            _signal(proc, signal.SIGKILL)


def _spawn(cmd):
    """cmd in its own process group, so it can be cancelled with everything it started."""
    return subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            stdin=subprocess.DEVNULL, text=True, bufsize=1,
                            errors='replace',  # a folder name in Latin-1 mustn't stop the step
                            start_new_session=True)


def _signal(proc, sig):
    """Signal a step and everything it started."""
    with contextlib.suppress(ProcessLookupError):
        os.killpg(proc.pid, sig)


def _kill(proc):
    """SIGTERM lets a step clean up, but only between Python calls, so one deep in a long Open3D
    call is killed outright after GRACE seconds (cloudio.remove_parts clears up after it)."""
    _signal(proc, signal.SIGTERM)

    def hard():
        if proc.poll() is None:
            _signal(proc, signal.SIGKILL)
    timer = threading.Timer(GRACE, hard)
    timer.daemon = True
    timer.start()
