#!/usr/bin/env python3
"""The rig's button and status display.

A press of the waterproof button on the SBC's GPIO starts a recording (scan/scan.sh);
holding it for 2 s stops it, so a knock in a tackle bag can't. Every second, and on every change, the
rig's state goes to the ESP32's round display (feedback/display/) as one JSON line over the
SBC's UART.

    feedback/rig.py [--button GPIO4_A5] [--serial /dev/ttyS8]

feedback/setup.sh runs it as the cave-rig systemd service. On a laptop, `--button key` makes
Enter the button and `--serial /dev/ttyACM0` feeds a display plugged in by USB (`-` prints the
lines instead).

The line (sizes in MB, rate in kB/s, t and hold in s, left in minutes):
  {"v":1,"state":"rec","t":754,"hold":0,"size":3210,"rate":4170,"free":812345,
   "total":953869,"left":3245,"lidar":1,"temp":47.5,"n":3,"msg":"","warn":""}
state   idle, starting, rec, stopping, error, or off (the service stopped: the rig is shutting down)
t,size  the recording so far; in idle and error, the last one's
hold    seconds the rig should still be held still, so SLAM can measure gravity and the IMU
left    minutes of recording the SSD has room for
lidar   the lidar port's Ethernet link: 1 up, 0 down, -1 no such port
temp    the hottest thermal zone in degrees C, or null
n       recordings since the service started
msg     why it stopped (error); warn: a problem that hasn't stopped it
It won't record onto an SD card or eMMC (the SSD isn't mounted) unless RIG_ALLOW_SD=1.
"""

import argparse
import collections
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import termios
import threading
import time
import tty
from datetime import datetime
from glob import glob
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MACHINE = ROOT / 'scripts' / 'machine.sh'
SCAN = ROOT / 'scan' / 'scan.sh'

NOMINAL_RATE = 15e9 / 3600  # B/s: what the Mid-360S records (README), until we've measured it
DATA_BYTES = 1 << 20      # a session with this much data is recording, not still starting
START_TIMEOUT = 90        # s without data before giving up on a start (scan.sh retries ~20 s)
STALL = 10                # s without the session growing before warning of no data
HOLD = 10                 # s to hold the rig still at the start (README: "~10 s")
MIN_FREE = 2e9            # B: below this, stop recording (and don't start) so the bag closes cleanly
LOW_FREE = 10e9           # B: below this, warn
HOT = 80                  # deg C: warn (the RK3576 throttles at 85)
STOP_TIMEOUT = 40         # s for scan.sh to close the bag before it is killed
DEBOUNCE = 0.03           # s the button must be steady
REPEAT = 1.0              # s after a press during which another is ignored (a bounce or a slip)
HOLD_TO_STOP = 2.0        # s the button must be held to stop a recording
HINT = 3.0                # s a short press while recording shows how to stop
MEASURE_EVERY = 1.0       # s between looks at the disk, the lidar port and the temperature
FIND_PORT = 5.0           # s between looks for the lidar on another port, while it has no link
RATE_WINDOW = 5.0         # s of samples the recording rate is measured over
TRUST_RATE = 1e5          # B/s: a slower measured rate (a stall) isn't used to estimate time left
REOPEN = 10.0             # s between tries to open the display's serial port
BAUD = 115200             # the display's: board.hpp's LINK_BAUD

# What scan.sh, or what it runs, says when it fails, shortened to fit the display.
NOT_SAVING = ("isn't being saved", 'SSD not saving')
REASONS = (
    ('Read-only file system', 'SSD is read-only'),
    ('No Ethernet link', 'LiDAR not connected'),
    ('No lidar found', 'LiDAR not found'),
    ('bind failed', 'LiDAR port busy'),
    ("isn't built", 'Software not installed'),
    ('Not authorized', 'Network not allowed'),
    ('activation failed', 'Network setup failed'),
    ('No bag was written', 'Nothing recorded'),
    ("bag wasn't closed", 'Bag not closed'),
)


def log(*parts):
    print(*parts, file=sys.stderr, flush=True)


def reason(lines, fallback):
    """The display's wording for the newest failure scan.sh printed."""
    for line in reversed(lines):
        for needle, short in REASONS:
            if needle in line:
                return short
    return fallback


def dir_size(path):
    total = 0
    for root, _, files in os.walk(path):
        for name in files:
            try:
                total += os.stat(os.path.join(root, name)).st_size
            except OSError:
                pass  # deleted between listing and stat
    return total


def machine(function, *args):
    """Runs one of scripts/machine.sh's functions, which the shell scripts use too."""
    return subprocess.run(['bash', '-c', 'source "$1"; "${@:2}"', '-', MACHINE, function, *args],
                          capture_output=True, text=True)


def lidar_port():
    return machine('machine_lidar_iface').stdout.strip()


def on_sd_card(path):
    return machine('machine_on_sd_card', path).returncode == 0


def stay_awake():
    """Keeps the computer from sleeping when idle until rig.py ends: scripts/ros.sh's stay_awake
    (which says why a laptop lid needs more)."""
    try:
        subprocess.Popen(['systemd-inhibit', '--what=sleep:idle', '--who=Sightline Scans',
                          '--why=Waiting for the record button', '--mode=block',
                          'tail', f'--pid={os.getpid()}', '-f', '/dev/null'],
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         start_new_session=True)  # Ctrl-C mustn't end it before rig.py has saved
    except OSError:
        pass  # no systemd: nothing to keep awake


def link_up(iface):
    try:
        return 1 if Path(f'/sys/class/net/{iface}/carrier').read_text().strip() == '1' else 0
    except OSError:  # no such port, or it's down (carrier can't be read on a down port)
        return 0 if Path(f'/sys/class/net/{iface}').exists() else -1


def temperature():
    temps = []
    for zone in glob('/sys/class/thermal/thermal_zone*/temp'):
        try:
            t = int(Path(zone).read_text()) / 1000
        except (OSError, ValueError):
            continue
        if 0 < t < 150:  # some zones report placeholders
            temps.append(t)
    return max(temps, default=None)


class Button:
    """Turns a level (True = pressed) into events, once it has been steady: 'press' as it goes
    down, then 'hold' once it has stayed down HOLD_TO_STOP; None otherwise."""

    def __init__(self, read):
        self.read = read
        self.level = self.stable = self.held = False
        self.since = self.down_at = 0.0

    def poll(self, now):
        level = self.read()
        if level != self.level:
            self.level, self.since = level, now
        elif level != self.stable and now - self.since >= DEBOUNCE:
            self.stable, self.held, self.down_at = level, False, self.since
            return 'press' if level else None
        elif self.stable and not self.held and now - self.down_at >= HOLD_TO_STOP:
            self.held = True
            return 'hold'
        return None


class KeyButton:
    """Enter on stdin is the button, pressed and held: for trying the service at a desk."""

    def __init__(self):
        self.events = collections.deque()
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        for _ in sys.stdin:
            self.events += ('press', 'hold')

    def poll(self, now):
        return self.events.popleft() if self.events else None


class NoButton:
    def poll(self, now):
        return None


def gpio_reader(spec):
    """A function that reads the button on GPIO line `spec`: True while it's pressed.

    spec is a line name (GPIO4_A5, as FriendlyElec labels the NanoPi's header) or CHIP:OFFSET
    (gpiochip4:5). The button joins the pin to ground; the pin's pull-up holds it high otherwise.
    A Rockchip name the kernel hasn't labelled is found by number: GPIO4_A5 is line 0*8+5 of the
    chip labelled gpio4.
    """
    import gpiod  # python3-libgpiod: version 1 on Ubuntu 24.04, 2 on newer systems

    chip, offset, rockchip = parse_gpio(spec)
    if hasattr(gpiod, 'request_lines'):
        return _gpio_reader_v2(gpiod, spec, chip, offset, rockchip)
    return _gpio_reader_v1(gpiod, spec, chip, offset, rockchip)


def parse_gpio(spec):
    """(chip, offset, rockchip): the chip's path and the line's offset if spec is CHIP:OFFSET,
    else None, None; and the chip label and offset a Rockchip name stands for, else None."""
    chip = offset = rockchip = None
    if ':' in spec:
        chip, offset = spec.rsplit(':', 1)
        chip, offset = (f'/dev/gpiochip{chip}' if chip.isdigit() else chip), int(offset)
        if not chip.startswith('/'):
            chip = f'/dev/{chip}'
    name = re.fullmatch(r'GPIO(\d)_([A-D])([0-7])', spec, re.I)
    if name:
        rockchip = f'gpio{name[1]}', 'ABCD'.index(name[2].upper()) * 8 + int(name[3])
    return chip, offset, rockchip


def _gpio_reader_v2(gpiod, spec, chip, offset, rockchip):
    from gpiod.line import Bias, Direction, Value
    chips = sorted(glob('/dev/gpiochip*'), key=lambda p: int(re.sub(r'\D', '', p) or 0))
    for path in chips if chip is None else ():
        try:
            with gpiod.Chip(path) as c:
                try:
                    chip, offset = path, c.line_offset_from_id(spec)
                    break
                except (OSError, ValueError):  # not on this chip
                    pass
                if rockchip and c.get_info().label == rockchip[0]:
                    chip, offset = path, rockchip[1]
        except OSError as e:
            log(f'Skipping {path}: {e}')
    if chip is None or offset is None:
        raise LookupError(f'no GPIO line {spec} (gpioinfo lists them)')
    request = gpiod.request_lines(chip, consumer='cave-rig', config={
        offset: gpiod.LineSettings(direction=Direction.INPUT, bias=Bias.PULL_UP)})
    return lambda: request.get_value(offset) == Value.INACTIVE


def _gpio_reader_v1(gpiod, spec, chip, offset, rockchip):
    if chip is not None:
        line = gpiod.Chip(chip, gpiod.Chip.OPEN_BY_PATH).get_line(offset)
    else:
        line = gpiod.find_line(spec)
        if line is None and rockchip:
            line = gpiod.Chip(rockchip[0], gpiod.Chip.OPEN_BY_LABEL).get_line(rockchip[1])
        if line is None:
            raise LookupError(f'no GPIO line {spec} (gpioinfo lists them)')
    line.request(consumer='cave-rig', type=gpiod.LINE_REQ_DIR_IN,
                 flags=gpiod.LINE_REQ_FLAG_BIAS_PULL_UP)
    return lambda: line.get_value() == 0


def make_button(spec):
    if spec == 'none':
        return NoButton()
    if spec == 'key':
        return KeyButton()
    try:
        return Button(gpio_reader(spec))
    except Exception as e:  # noqa: BLE001 - no button must not mean no display
        log(f'No button: {e}. Carrying on without one.')
        return NoButton()


def open_serial(port, baud=None):
    """A raw, non-blocking file descriptor on a serial port, at baud if given (USB ignores it)."""
    fd = os.open(port, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
    try:
        attrs = termios.tcgetattr(fd)
        tty.cfmakeraw(attrs)
        attrs[2] |= termios.CLOCAL | termios.CREAD
        if baud:
            attrs[4] = attrs[5] = getattr(termios, f'B{baud}')
        termios.tcsetattr(fd, termios.TCSANOW, attrs)
    except termios.error as e:  # not an OSError: it's no serial port, or was unplugged meanwhile
        os.close(fd)
        raise OSError(*e.args) from e
    return fd


class Link:
    """Writes lines to the display's serial port, reopening it if it goes away."""

    def __init__(self, port):
        self.port = port
        self.fd = None
        self.retry = 0.0

    def send(self, message):
        line = json.dumps(message, separators=(',', ':')) + '\n'
        if self.port == '-':
            sys.stdout.write(line)
            sys.stdout.flush()
            return
        if self.port == 'none':
            return
        now = time.monotonic()
        if self.fd is None:
            if now < self.retry:
                return
            try:
                self.fd = open_serial(self.port, BAUD)
                log(f'Display: {self.port} at {BAUD} baud')
            except OSError as e:
                log(f'Display: can\'t open {self.port}: {e}. Retrying every {REOPEN:g} s.')
                self.retry = now + REOPEN
                return
        try:
            os.write(self.fd, line.encode())
        except BlockingIOError:
            pass  # the UART is backed up: drop this one, the next comes in a second
        except OSError as e:
            log(f'Display: {self.port}: {e}')
            os.close(self.fd)
            self.fd = None


class Recorder:
    """One run of scan.sh, in its own process group, its output kept for errors."""

    def __init__(self, cmd, session):
        self.session = session
        self.lines = collections.deque(maxlen=50)
        self.not_saving = False  # data has been lost, even if later writes work
        log('Starting:', ' '.join(cmd))
        self.proc = subprocess.Popen(
            cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            start_new_session=True, text=True, errors='replace', bufsize=1)
        self.reader = threading.Thread(target=self._read, daemon=True)
        self.reader.start()

    def _read(self):
        for line in self.proc.stdout:
            line = line.rstrip()
            self.lines.append(line)
            self.not_saving = self.not_saving or NOT_SAVING[0] in line
            log(f'  | {line}')
        self.proc.stdout.close()

    def signal(self, sig):
        try:
            os.killpg(self.proc.pid, sig)
        except ProcessLookupError:
            pass

    def kill(self):
        """Last resort: kills scan.sh's process group and the launch's session (scan.sh starts it
        with setsid), which holds the driver and the recorder. The launch is found by the session
        folder on its command line; the driver's isn't on its own (launch_ros passes it a params
        file), so killing by name would leave it streaming."""
        self.signal(signal.SIGKILL)
        found = subprocess.run(['pgrep', '-f', re.escape(str(self.session))],
                               capture_output=True, text=True).stdout.split()
        for pid in found:
            try:
                sid = os.getsid(int(pid))
                if sid != os.getsid(0):
                    os.killpg(sid, signal.SIGKILL)
            except ProcessLookupError:
                pass  # it ended meanwhile

    def poll(self):
        return self.proc.poll()


def scan_command(session, lidar_ip=''):
    return [str(SCAN)] + ([lidar_ip] if lidar_ip else []) + ['-o', str(session)]


class Rig:
    """The recording state machine and everything the display shows."""

    def __init__(self, maps, command=None, iface=None, allow_sd=False):
        """iface: the lidar's Ethernet port; None: find it, and look again while it has no link.
        allow_sd: record even onto an SD card or eMMC."""
        self.allow_sd = allow_sd
        self.maps = Path(maps)
        self.maps.mkdir(parents=True, exist_ok=True)
        self.command = command or scan_command
        self.find_port = iface is None
        self.iface = iface or lidar_port()
        self.port_found_at = -FIND_PORT
        self.state = 'idle'
        self.msg = ''
        self.recorder = None
        self.session = None
        self.count = 0
        self.pressed_at = -REPEAT
        self.push_started = False  # the push being held started the recording: it can't stop it
        self.hint_until = 0.0
        self.started = self.rec_at = self.stop_at = self.end_at = 0.0
        self.stop_reason = ''
        self.size = 0
        self.grew_at = 0.0
        self.samples = collections.deque()  # (time, size) over the last few seconds
        self.rate = 0.0
        self.last_t = self.last_size = 0  # the last recording's, shown while idle
        self.last_rate = 0.0  # its average
        self.measured_at = -1.0
        self.free = self.total = 0
        self.ssd_missing = False  # recordings would go to the system's card
        self.lidar = -1
        self.temp = None
        self.syncing = None
        self.killed = False
        self.measure(0.0)

    def button(self, event, now):
        """A Button event; True if the display should hear about it now."""
        return self.press(now) if event == 'press' else self.hold(now)

    def press(self, now):
        """Starts a recording; while one runs, only says how to stop it."""
        if now - self.pressed_at < REPEAT:
            if self.state in ('starting', 'rec'):
                self.push_started = False  # a second push straight after: holding it cancels
            return False
        self.pressed_at = now
        self.push_started = self.state in ('idle', 'error')
        if self.push_started:
            self.start(now)
        elif self.state in ('starting', 'rec'):
            self.hint_until = now + HINT
        else:
            return False  # stopping: it's saving, let it finish
        return True

    def hold(self, now):
        """Stops the recording, unless this push started it."""
        if self.push_started or self.state not in ('starting', 'rec'):
            return False
        self.hint_until = 0.0
        self.stop(now)
        return True

    def start(self, now):
        self.measure(now)
        self.msg, self.stop_reason = '', ''
        if self.ssd_missing:
            self.state, self.msg = 'error', 'SSD not mounted'
            return
        if self.free < MIN_FREE:
            self.state, self.msg = 'error', 'SSD full'
            return
        stamp = datetime.now().strftime('%Y%m%d_%H%M%S')
        session = self.maps / f'livox_{stamp}'
        n = 1
        while session.exists():
            n += 1
            session = self.maps / f'livox_{stamp}_{n}'
        self.session = session
        self.size, self.samples, self.rate = 0, collections.deque(), 0.0
        self.started = self.grew_at = now
        self.rec_at = self.end_at = 0.0
        try:
            self.recorder = Recorder(self.command(session), session)
        except OSError as e:
            log(f'Can\'t start: {e}')
            self.state, self.msg = 'error', 'Can\'t start recorder'
            return
        self.state = 'starting'

    def stop(self, now, why=''):
        if self.recorder is None or self.state == 'stopping':
            return
        log(f'Stopping{": " + why if why else ""}')
        self.stop_reason = why
        self.state, self.stop_at, self.killed = 'stopping', now, False
        if self.rec_at:
            self.end_at = now
        self.recorder.signal(signal.SIGINT)  # what Ctrl-C does: scan.sh closes the bag

    def update(self, now):
        """Advance the state machine; True if the display should hear about it now."""
        before = (self.state, self.msg)
        if self.recorder is not None:
            code = self.recorder.poll()
            if code is not None:
                self._ended(now, code)
            elif (self.state == 'stopping' and not self.killed
                  and now - self.stop_at >= STOP_TIMEOUT):
                # Not SIGTERM first: scan.sh takes it as another Ctrl-C, and the launch, in a
                # session of its own, never gets it.
                log('It hasn\'t stopped: killing it')
                self.recorder.kill()
                self.killed = True
        if self.syncing is not None and not self.syncing.is_alive():
            self.syncing = None
            self.state = 'error' if self.msg else 'idle'
        if now - self.measured_at >= MEASURE_EVERY:
            self.measure(now)
            self._watch(now)
        return (self.state, self.msg) != before

    def _ended(self, now, code):
        # Its last lines, which say why, may still be in the pipe. Not for ever: a process it left
        # behind can hold the pipe open.
        self.recorder.reader.join(timeout=1)
        lines, not_saving = list(self.recorder.lines), self.recorder.not_saving
        self.recorder = None
        log(f'Recorder exited with {code}')
        self.measure(now)
        if self.rec_at:
            self.end_at = self.end_at or now
            self.last_t, self.last_size = self.end_at - self.rec_at, self.size
            self.last_rate = self.size / max(self.last_t, 1)
        if not_saving:
            self.msg = NOT_SAVING[1]
        elif self.state == 'stopping':
            self.msg = self.stop_reason  # asked to stop: only our own reason is an error
        elif self.state == 'starting':
            self.msg = reason(lines, f'Couldn\'t start ({code})')
        else:
            self.msg = reason(lines, 'Recording stopped')
        # Flush it to the SSD before anyone pulls the battery; show 'stopping' until then.
        self.state = 'stopping'
        self.syncing = threading.Thread(target=os.sync, daemon=True)
        self.syncing.start()

    def _watch(self, now):
        if self.state == 'starting':
            if self.size >= DATA_BYTES:
                self.state, self.rec_at = 'rec', now
                self.count += 1
            elif now - self.started > START_TIMEOUT:
                self.stop(now, 'No LiDAR data')
        elif self.state == 'rec' and self.free < MIN_FREE:
            self.stop(now, 'SSD full')

    def measure(self, now):
        self.measured_at = now
        try:
            usage = shutil.disk_usage(self.maps)
            self.free, self.total = usage.free, usage.total
        except OSError:
            self.free = self.total = 0
        if self.recorder is None and not self.allow_sd:
            # The SSD didn't mount (late, a loose cable): a recording would fill the system's card,
            # and the SSD mounted over the folder later would hide it.
            self.ssd_missing = on_sd_card(self.maps)
        self.lidar = link_up(self.iface)
        if self.lidar != 1 and self.find_port and now - self.port_found_at >= FIND_PORT:
            self.port_found_at = now  # plugged into another port, a USB adapter say
            self.iface = lidar_port()
            self.lidar = link_up(self.iface)
        self.temp = temperature()
        if self.session is not None and self.state in ('starting', 'rec', 'stopping'):
            size = dir_size(self.session)
            if size > self.size:
                self.grew_at = now
            self.size = size
            self.samples.append((now, size))
            while len(self.samples) > 2 and now - self.samples[0][0] > RATE_WINDOW:
                self.samples.popleft()
            (t0, s0), (t1, s1) = self.samples[0], self.samples[-1]
            self.rate = (s1 - s0) / (t1 - t0) if t1 > t0 else 0.0

    def warning(self, now):
        if self.state in ('starting', 'rec') and now < self.hint_until:
            return f'Hold {HOLD_TO_STOP:g} s to stop'
        if self.state == 'rec':
            if self.recorder.not_saving:
                return NOT_SAVING[1]
            if self.lidar == 0:
                return 'LiDAR unplugged'
            if now - self.grew_at > STALL:
                return 'No LiDAR data'
        if self.ssd_missing:
            return 'SSD not mounted'
        if self.free < LOW_FREE:
            return 'SSD almost full'
        if self.temp is not None and self.temp >= HOT:
            return 'Running hot'
        return ''

    def status(self, now):
        size, rate = self.size, 0.0
        if self.state == 'rec':
            t, rate = now - self.rec_at, self.rate
        elif self.state == 'starting':
            t = now - self.started
        elif self.state == 'stopping' and self.rec_at:
            t = (self.end_at or now) - self.rec_at
        else:
            t, size = self.last_t, self.last_size
        trusted = rate if self.state == 'rec' and rate > TRUST_RATE else self.last_rate
        per_s = trusted or NOMINAL_RATE
        return {
            'v': 1,
            'state': self.state,
            't': int(t),
            'hold': max(0, int(HOLD - (now - self.rec_at) + 0.999)) if self.state == 'rec' else 0,
            'size': int(size / 1e6),
            'rate': int(rate / 1e3),
            'free': int(self.free / 1e6),
            'total': int(self.total / 1e6),
            'left': int(max(self.free - MIN_FREE, 0) / per_s / 60),
            'lidar': self.lidar,
            'temp': None if self.temp is None else round(self.temp, 1),
            'n': self.count,
            'msg': self.msg if self.state == 'error' else '',
            'warn': self.warning(now),
        }


def main(argv=None):
    # The settings file (scripts/machine.sh) arrives in the environment: the service's
    # EnvironmentFile, or run.sh's cave_config_load.
    env = os.environ.get
    p = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    p.add_argument('--button', default=env('RIG_BUTTON', 'GPIO4_A5'),
                   help='GPIO line name or CHIP:OFFSET; key = Enter; none (default %(default)s)')
    p.add_argument('--serial', default=env('RIG_SERIAL', '/dev/ttyS8'),
                   help='the display\'s serial port; - prints the lines (default %(default)s)')
    p.add_argument('--maps', default=env('RIG_MAPS', str(Path.home() / 'cave_maps')),
                   help='where sessions go (default %(default)s)')
    p.add_argument('--lidar-ip', default=env('RIG_LIDAR_IP', ''),
                   help='skip looking for the lidar: its IP, 192.168.1.1XX')
    args = p.parse_args(argv)

    iface = env('LIVOX_IFACE', '') or None
    rig = Rig(Path(args.maps).expanduser(), iface=iface, allow_sd=env('RIG_ALLOW_SD', '') == '1',
              command=lambda session: scan_command(session, args.lidar_ip))
    button = make_button(args.button)
    stay_awake()
    link = Link(args.serial)
    log(f'Rig: recording to {rig.maps}, button {args.button}, display {args.serial}, '
        f'lidar on {rig.iface}')

    quit_ = threading.Event()

    def on_signal(sig, _frame):
        if sig == signal.SIGHUP:
            # The terminal is gone: printing to it would raise, and leave the recording running.
            nowhere = os.open(os.devnull, os.O_WRONLY)
            os.dup2(nowhere, sys.__stdout__.fileno())
            os.dup2(nowhere, sys.__stderr__.fileno())
        quit_.set()

    for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(sig, on_signal)

    next_send = 0.0
    quitting = False
    while True:
        now = time.monotonic()
        if quit_.is_set() and not quitting:
            quitting = True
            rig.stop(now)  # systemd waits (TimeoutStopSec) while it saves
            next_send = 0
        if quitting and rig.recorder is None and rig.syncing is None:
            break
        event = button.poll(now)
        if event and not quitting and rig.button(event, now):
            log(f'Button: now {rig.state}')
            next_send = 0
        if rig.update(now):
            next_send = 0
        if now >= next_send:
            link.send(rig.status(now))
            next_send = now + 1
        time.sleep(0.02)
    link.send({'v': 1, 'state': 'off'})
    return 0


if __name__ == '__main__':
    sys.exit(main())
