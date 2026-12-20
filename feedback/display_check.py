#!/usr/bin/env python3
"""Checks the status display plugged in by USB: sends it each of the rig's states, as rig.py
would, and asks the display what it understood.

    feedback/display_check.py [PORT] [--show SECONDS]

PORT defaults to the one Espressif board in /dev/serial/by-id. --show holds each screen that
long, so you can look at it; the rig's states are listed in rig.py's docstring.
"""

import argparse
import json
import os
import select
import sys
import termios
import time
import tty
from pathlib import Path

BASE = {'v': 1, 'mode': 'record', 'hold': 0, 'rate': 0, 'free': 812345, 'total': 953869,
        'left': 3240, 'lidar': 1, 'temp': 47.5, 'n': 2, 'msg': '', 'warn': ''}
SCREENS = [  # (what you should see, the line's own fields)
    ('READY, last 12:34 3.21 GB', {'state': 'idle', 't': 754, 'size': 3210}),
    ('READY, "Connect the LiDAR"', {'state': 'idle', 't': 0, 'size': 0, 'lidar': 0}),
    ('STARTING, spinner', {'state': 'starting', 't': 4, 'size': 0}),
    ('HOLD STILL 7', {'state': 'rec', 't': 3, 'hold': 7, 'size': 14, 'rate': 4100}),
    ('REC 12:34, 3.21 GB', {'state': 'rec', 't': 754, 'size': 3210, 'rate': 4170}),
    ('REC 1:15:23, mapping, hot', {'state': 'rec', 'mode': 'slam', 't': 4523, 'size': 18842,
                                   'rate': 4160, 'temp': 71.0}),
    ('REC, amber "LiDAR unplugged"', {'state': 'rec', 't': 1325, 'size': 5470, 'lidar': 0,
                                      'warn': 'LiDAR unplugged'}),
    ('SAVING 7.51 GB', {'state': 'stopping', 't': 1802, 'size': 7514}),
    ('ERROR "Software not installed"', {'state': 'error', 't': 0, 'size': 0,
                                        'msg': 'Software not installed'}),
    ('READY, SSD nearly full (amber/red)', {'state': 'idle', 't': 2410, 'size': 10050,
                                            'free': 7600, 'left': 22, 'temp': 83.0,
                                            'warn': 'SSD almost full'}),
]
LIVE_S = 4  # main.cpp's LIVE_MS: after this long without a line, the display says "No signal"


def find_port():
    ports = [p for p in Path('/dev/serial/by-id').glob('*') if 'Espressif' in p.name]
    if len(ports) != 1:
        sys.exit(f'Found {len(ports)} Espressif boards; name the port: {sys.argv[0]} PORT')
    return str(ports[0])


class Display:
    def __init__(self, port):
        self.fd = os.open(port, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
        attrs = termios.tcgetattr(self.fd)
        tty.cfmakeraw(attrs)
        attrs[2] |= termios.CLOCAL | termios.CREAD
        termios.tcsetattr(self.fd, termios.TCSANOW, attrs)
        termios.tcflush(self.fd, termios.TCIOFLUSH)
        self.pending = b''
        self.asked = 0

    def send(self, line):
        os.write(self.fd, (line + '\n').encode())

    def ask(self, timeout=5.0):
        """The display's answer to "?", as a dict."""
        self.asked += 1
        id_ = str(self.asked)  # an answer to an earlier question, asked twice, is skipped
        end = time.monotonic() + timeout
        sent = 0.0
        while time.monotonic() < end:
            if time.monotonic() - sent > 1:  # again, in case it was still starting up
                self.send('?' + id_)
                sent = time.monotonic()
            if b'\n' in self.pending:
                line, self.pending = self.pending.split(b'\n', 1)
                if line.startswith(b'{"display"'):
                    answer = json.loads(line)
                    if answer['id'] == id_:
                        return answer
                continue
            if select.select([self.fd], [], [], 0.1)[0]:
                self.pending += os.read(self.fd, 4096)
        raise TimeoutError('no answer to "?": is the display firmware flashed?')


def main():
    p = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    p.add_argument('port', nargs='?')
    p.add_argument('--show', type=float, default=0.3, metavar='SECONDS',
                   help='how long to hold each screen (default %(default)s)')
    args = p.parse_args()
    display = Display(args.port or find_port())
    failures = []

    def check(what, ok, got):
        print(f'{"ok  " if ok else "FAIL"} {what}')
        if not ok:
            failures.append(what)
            print(f'     display says {got}')

    start = display.ask()
    print(f'Display: {start["screen"][0]}x{start["screen"][1]}, {start["depth"]}-bit frame, '
          f'{start["heap"] // 1024} kB free, {start["frame_ms"]} ms a frame')
    check('frame is full colour (16-bit)', start['depth'] == 16, start)
    parsed = start['parsed']

    for i, (see, fields) in enumerate(SCREENS, 1):
        line = json.dumps({**BASE, **fields}, separators=(',', ':'))
        deadline = time.monotonic() + args.show
        while True:  # once a second, as rig.py does, so the display stays live
            display.send(line)
            parsed += 1
            time.sleep(min(1.0, max(0.05, deadline - time.monotonic())))
            if time.monotonic() >= deadline:
                break
        got = display.ask()
        check(f'{i:2}. {see}', got['state'] == fields['state'] and got['t'] == fields['t']
              and got['msg'] == fields.get('msg', '') and got['parsed'] == parsed, got)

    rejected = display.ask()['rejected']
    for bad in ('not json', '{"v":2,"state":"idle"}', '{"v":1,"state":"dancing"}', 'x' * 600):
        display.send(bad)
    time.sleep(0.2)
    got = display.ask()
    check('ignores lines that aren\'t status', got['rejected'] == rejected + 4
          and got['parsed'] == parsed and got['state'] == SCREENS[-1][1]['state'], got)

    print(f'Waiting {LIVE_S + 1} s for "No signal"...')
    time.sleep(LIVE_S + 1)
    got = display.ask()
    check('"No signal" after 4 s of silence', got['age'] > LIVE_S * 1000, got)

    display.send(json.dumps({'v': 1, 'state': 'off'}))
    time.sleep(0.2)
    got = display.ask()
    check('"Rig off, Safe to unplug"', got['state'] == 'off', got)
    check('never restarted', got['parsed'] == parsed + 1, got)

    print(f'\n{len(failures)} failed' if failures else '\nAll good.')
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
