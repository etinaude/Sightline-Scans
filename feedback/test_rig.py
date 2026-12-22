"""Tests for rig.py, with a fake scan.sh:  python3 -m unittest discover feedback"""

import io
import json
import os
import pty
import signal
import subprocess
import sys
import tempfile
import textwrap
import time
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import rig  # noqa: E402

# Like scan.sh: writes the bag until Ctrl-C, then closes it. FAIL=msg prints that and exits 1
# before recording; DIE=n stops by itself after n writes; NODATA=1 never writes; SAY=msg prints that
# once it records; SLOW=1 writes at 80 kB/s, as with the lidar's IMU alone.
FAKE = textwrap.dedent('''\
    #!/usr/bin/env bash
    out=$2
    if [ -n "${FAIL:-}" ]; then echo "$FAIL" >&2; exit 1; fi
    trap 'echo "Bag: $out/bag" >&2; touch "$out/bag/metadata.yaml"; exit 0' INT
    mkdir -p "$out/bag"
    if [ -n "${NODATA:-}" ]; then while :; do sleep 0.05; done; fi
    if [ -n "${SLOW:-}" ]; then
      head -c 524288 /dev/zero > "$out/bag/bag_0.mcap"
      while :; do head -c 4096 /dev/zero >> "$out/bag/bag_0.mcap"; sleep 0.05; done
    fi
    for i in $(seq 1000); do
      head -c 262144 /dev/zero >> "$out/bag/bag_0.mcap"
      if [ "$i" = 1 ]; then echo "${SAY:-}" >&2; fi
      if [ "$i" = "${DIE:-0}" ]; then exit 3; fi
      sleep 0.05
    done
''')

# Like scan.sh when the launch hangs: Ctrl-C does nothing. The launch is in a session of its own
# with the session folder on its command line; the driver under it has neither.
STUCK = textwrap.dedent('''\
    #!/usr/bin/env bash
    out=$2
    trap '' INT TERM
    mkdir -p "$out"
    setsid bash -c 'sleep 300 & echo $! > "$1/driver.pid"; wait' launch "$out" &
    wait
''')


def write_fake(folder):
    path = folder / 'scan.sh'
    path.write_text(FAKE)
    path.chmod(0o755)
    return path


def alive(pid):
    try:
        return Path(f'/proc/{pid}/stat').read_text().split(') ')[1][0] != 'Z'
    except OSError:
        return False


class RigTest(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.fake = write_fake(root)
        self.maps = root / 'maps'
        # As main() does: left ignored (in a background job, say), the fake scan.sh can't trap it.
        self.addCleanup(signal.signal, signal.SIGINT, signal.getsignal(signal.SIGINT))
        signal.signal(signal.SIGINT, signal.default_int_handler)
        for name, value in (('DATA_BYTES', 1 << 19), ('MEASURE_EVERY', 0.1), ('REPEAT', 0),
                            ('log', lambda *a: None), ('on_sd_card', lambda path: False),
                            ('temperature', lambda: 47.5)):
            self.enterContext(mock.patch.object(rig, name, value))
        # Fixed, as this computer's own free space moves while the tests compare the minutes left.
        self.enterContext(mock.patch.object(
            rig.shutil, 'disk_usage', lambda path: mock.Mock(free=100e9, total=250e9)))
        # The real one waits for everything this computer is writing, past run_until's timeout.
        self.sync = self.enterContext(mock.patch.object(os, 'sync'))

    def make(self, **env):
        """A Rig recording with the fake scan.sh, which sees env."""
        self.enterContext(mock.patch.dict(os.environ, env))
        return rig.Rig(self.maps, command=lambda s: [str(self.fake), '-o', str(s)],
                       iface='nonexistent0')

    def run_until(self, r, state, timeout=10):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            r.update(time.monotonic())
            if r.state == state:
                return
            time.sleep(0.02)
        self.fail(f'still {r.state} ({r.msg!r}), not {state}')

    def test_press_records_and_hold_stops(self):
        r = self.make()
        self.assertEqual(r.status(0)['state'], 'idle')
        self.assertTrue(r.press(time.monotonic()))
        self.assertEqual(r.state, 'starting')
        self.run_until(r, 'rec')
        self.assertEqual(r.count, 1)
        self.assertEqual(r.status(time.monotonic())['hold'], rig.HOLD)
        time.sleep(0.3)
        r.update(time.monotonic())
        self.assertTrue(r.press(time.monotonic()))
        self.assertEqual(r.state, 'rec')  # a knock only says how to stop
        self.assertEqual(r.status(time.monotonic())['warn'], 'Hold 2 s to stop')
        self.assertTrue(r.hold(time.monotonic()))
        self.assertEqual(r.state, 'stopping')
        self.run_until(r, 'idle')
        status = r.status(time.monotonic())
        self.assertEqual(status['msg'], '')
        self.assertGreater(status['size'], 0)  # the last recording's, shown while idle
        self.assertTrue((r.session / 'bag' / 'metadata.yaml').exists())
        self.sync.assert_called_once()  # on the SSD before the battery may go
        self.assertTrue(r.session.name.startswith('livox_'))

    def test_failure_shows_the_reason(self):
        r = self.make(FAIL='No lidar found. Pass its IP: 192.168.1.1XX')
        r.press(time.monotonic())
        self.run_until(r, 'error')
        self.assertEqual(r.status(time.monotonic())['msg'], 'LiDAR not found')
        r.press(time.monotonic())  # retry
        self.assertEqual(r.state, 'starting')
        self.assertEqual(r.status(time.monotonic())['msg'], '')
        self.run_until(r, 'error')

    def test_recorder_dying_is_an_error(self):
        r = self.make(DIE='6')
        r.press(time.monotonic())
        self.run_until(r, 'error')
        status = r.status(time.monotonic())
        self.assertEqual(status['msg'], 'Recording stopped')
        self.assertGreater(status['size'], 0)

    def test_a_stop_that_hangs_kills_the_launch_session(self):
        """Even the driver, whose command line doesn't name the session."""
        self.fake.write_text(STUCK)
        self.enterContext(mock.patch.object(rig, 'STOP_TIMEOUT', 0.3))
        r = self.make()
        r.press(time.monotonic())
        driver = r.session / 'driver.pid'
        end = time.monotonic() + 5
        while not driver.exists() and time.monotonic() < end:
            time.sleep(0.02)
        pid = int(driver.read_text())
        r.stop(time.monotonic())
        self.run_until(r, 'idle')
        end = time.monotonic() + 2
        while alive(pid) and time.monotonic() < end:
            time.sleep(0.02)
        self.assertFalse(alive(pid))

    def test_a_disk_that_stops_saving_shows_while_recording_and_after(self):
        r = self.make(SAY="The recording isn't being saved: check the SSD and its cable.")
        r.press(time.monotonic())
        self.run_until(r, 'rec')
        self.assertEqual(r.status(time.monotonic())['warn'], 'SSD not saving')
        r.stop(time.monotonic())
        self.run_until(r, 'error')
        self.assertEqual(r.status(time.monotonic())['msg'], 'SSD not saving')

    def test_the_imu_alone_is_no_lidar_data(self):
        self.enterContext(mock.patch.object(rig, 'STALL', 0.3))
        self.enterContext(mock.patch.object(rig, 'link_up', lambda port: 1))
        for env, warning in (({}, ''), ({'SLOW': '1'}, 'No LiDAR data')):
            with self.subTest(env=env), mock.patch.dict(os.environ, env):
                r = self.make()
                most_left = r.status(0)['left'] * 1.01  # the SSD doesn't last longer for a stall
                r.press(time.monotonic())
                self.run_until(r, 'rec')
                end = time.monotonic() + 0.8
                while time.monotonic() < end:
                    r.update(time.monotonic())
                    time.sleep(0.02)
                status = r.status(time.monotonic())
                self.assertEqual(status['warn'], warning)
                self.assertLess(status['left'], most_left)
                r.stop(time.monotonic())
                self.run_until(r, 'idle')
                self.assertLess(r.status(time.monotonic())['left'], most_left)

    def test_no_data_in_time_gives_up(self):
        self.enterContext(mock.patch.object(rig, 'START_TIMEOUT', 0.3))
        r = self.make(NODATA='1')
        r.press(time.monotonic())
        self.run_until(r, 'error')
        self.assertEqual(r.status(time.monotonic())['msg'], 'No LiDAR data')

    def test_a_full_ssd_stops_the_recording(self):
        r = self.make()
        r.press(time.monotonic())
        self.run_until(r, 'rec')
        with mock.patch.object(rig, 'MIN_FREE', 1e18):
            self.run_until(r, 'error')
        self.assertEqual(r.msg, 'SSD full')
        self.assertTrue((r.session / 'bag' / 'metadata.yaml').exists())  # closed, not killed

    def test_holding_the_push_that_started_it_goes_on_recording(self):
        r = self.make()
        r.press(time.monotonic())
        self.assertFalse(r.hold(time.monotonic()))
        self.assertEqual(r.state, 'starting')
        r.stop(time.monotonic())
        self.run_until(r, 'idle')

    def test_cancel_while_starting_is_not_an_error(self):
        r = self.make()
        r.press(time.monotonic())
        r.press(time.monotonic())
        r.hold(time.monotonic())
        self.assertEqual(r.state, 'stopping')
        self.run_until(r, 'idle')
        self.assertEqual(r.count, 0)

    def test_full_ssd_refuses_to_start(self):
        r = self.make()
        with mock.patch.object(rig, 'MIN_FREE', 1e18):
            r.press(time.monotonic())
        self.assertEqual((r.state, r.msg), ('error', 'SSD full'))
        self.assertIsNone(r.recorder)

    def test_refuses_the_sd_card_and_says_so_before_the_press(self):
        r = self.make()
        with (mock.patch.object(rig, 'on_sd_card', lambda path: True),
              mock.patch.object(rig, 'MIN_FREE', 1e18)):  # the card's space isn't the point
            r.update(time.monotonic())
            self.assertEqual(r.status(time.monotonic())['warn'], 'SSD not mounted')
            r.press(time.monotonic())
        self.assertEqual((r.state, r.msg), ('error', 'SSD not mounted'))
        self.assertIsNone(r.recorder)

    def test_follows_the_lidar_to_another_port(self):
        looks = []
        def lidar_port():  # off at first, then powered on the USB adapter
            looks.append(1)
            return 'eno2' if len(looks) == 1 else 'enx0'
        self.enterContext(mock.patch.object(rig, 'lidar_port', lidar_port))
        self.enterContext(mock.patch.object(rig, 'link_up', lambda port: int(port == 'enx0')))
        r = rig.Rig(self.maps, command=lambda s: [str(self.fake), '-o', str(s)])
        r.measure(rig.FIND_PORT)
        self.assertEqual((r.iface, r.lidar), ('enx0', 1))
        n = len(looks)
        r.measure(rig.FIND_PORT * 3)
        self.assertEqual(len(looks), n)  # with a link, it stops looking
        configured = rig.Rig(self.maps, iface='eno2')
        configured.measure(rig.FIND_PORT * 5)
        self.assertEqual((configured.iface, configured.lidar), ('eno2', 0))
        self.assertEqual(len(looks), n)

    def test_status_fields(self):
        r = self.make()
        doc = rig.__doc__
        example = json.loads(doc[doc.index('{"v"'):doc.index('}', doc.index('{"v"')) + 1]
                             .replace('\n', ''))
        self.assertEqual(set(r.status(0)), set(example))
        self.assertGreater(r.status(0)['left'], 0)


class MachineTest(unittest.TestCase):
    def test_on_sd_card(self):
        for mounted, card_in_sysfs, expected in (
                ('ext4 /dev/mmcblk0p2', False, True), ('ext4 /dev/nvme0n1p1', True, False),
                ('btrfs /dev/mmcblk0p2[/@home]', False, True), ('ext4 /dev/sda1', True, False),
                ('overlay overlay', True, True), ('overlay overlay', False, False)):
            script = (f'source "{rig.MACHINE}"; findmnt() {{ echo "{mounted}"; }}; '
                      f'compgen() {{ {str(card_in_sysfs).lower()}; }}; machine_on_sd_card /maps')
            with self.subTest(mounted=mounted, card_in_sysfs=card_in_sysfs):
                self.assertEqual(subprocess.run(['bash', '-c', script]).returncode == 0, expected)

    def test_settings(self):
        folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        config = folder / 'config'
        # The last line has no newline.
        config.write_text('# a comment\nLIVOX_IFACE=\nRIG_MAPS=/mnt/a=b\nRIG_ALLOW_SD=1')
        script = (f'source "{rig.MACHINE}"; cave_config_load; '
                  'echo "$LIVOX_IFACE|$RIG_MAPS|$RIG_ALLOW_SD"')
        out = subprocess.run(['bash', '-c', script], capture_output=True, text=True, env={
            'PATH': os.environ['PATH'], 'HOME': str(folder), 'CAVE_MAPPING_CONFIG': str(config),
            'LIVOX_IFACE': 'eth1'}).stdout
        self.assertEqual(out, 'eth1|/mnt/a=b|1\n')  # the environment wins over the file


class ReasonsTest(unittest.TestCase):
    def test_our_scripts_still_say_what_reasons_looks_for(self):
        """A reworded message would show as "Couldn't start (1)" on the display."""
        theirs = {'bind failed': 'the driver', 'Not authorized': 'nmcli',
                  'activation failed': 'nmcli', 'Read-only file system': 'mkdir'}
        scripts = ''.join(p.read_text() for folder in ('scan', 'scripts')
                          for p in sorted((rig.ROOT / folder).glob('*.sh')))
        for needle, _ in (rig.NOT_SAVING, *rig.REASONS):
            if needle not in theirs:
                self.assertIn(needle, scripts)

    def test_newest_reason_wins(self):
        lines = ['No Ethernet link on eno2', 'retrying',
                 "The bag wasn't closed: Process repairs it."]
        self.assertEqual(rig.reason(lines, 'fallback'), 'Bag not closed')
        self.assertEqual(rig.reason(['nothing known'], 'fallback'), 'fallback')


class GpioTest(unittest.TestCase):
    def test_finds_the_line(self):
        """Reads the button on the line a spec names; a pressed button pulls it to 0."""
        def line(value):
            return mock.Mock(**{'get_value.return_value': value})
        named, by_number, by_offset = line(0), line(1), line(0)
        chips = {'gpio4': {5: by_number}, 'gpiochip2': {17: by_offset}}
        gpiod = mock.Mock(
            find_line=lambda name: named if name == 'BUTTON' else None,
            Chip=lambda chip: mock.Mock(get_line=lambda offset: chips[chip][offset]))
        with mock.patch.dict(sys.modules, gpiod=gpiod):
            for spec, found, pressed in (('BUTTON', named, True), ('GPIO4_A5', by_number, False),
                                         ('gpiochip2:17', by_offset, True)):
                with self.subTest(spec=spec):
                    self.assertEqual(rig.gpio_reader(spec)(), pressed)
                    found.request.assert_called_once()
            with self.assertRaises(LookupError):
                rig.gpio_reader('PIN_7')

    def test_rockchip_line(self):
        self.assertEqual(rig.rockchip_line('gpio1_d7'), ('gpio1', 31))
        self.assertIsNone(rig.rockchip_line('GPIO17'))


class ButtonTest(unittest.TestCase):
    def test_one_press_per_steady_push(self):
        levels = iter([0, 1, 0, 1, 1, 1, 1, 1, 0, 0, 0, 1, 1, 1])
        b = rig.Button(lambda: bool(next(levels)))
        events = [b.poll(i * 0.02) for i in range(14)]
        self.assertEqual(events.count('press'), 2)
        self.assertEqual(events.index('press'), 5)  # after 30 ms steady, not on the bounce
        self.assertNotIn('hold', events)

    def test_one_hold_per_long_push(self):
        level = [True]
        b = rig.Button(lambda: level[0])
        times = [i * 0.1 for i in range(40)]
        events = [b.poll(t) for t in times]
        self.assertEqual(events.count('press'), 1)
        self.assertEqual(events.count('hold'), 1)
        self.assertGreaterEqual(times[events.index('hold')], rig.HOLD_TO_STOP)


class LinkTest(unittest.TestCase):
    def test_lines_are_compact_json(self):
        out = io.StringIO()
        with redirect_stdout(out):
            rig.Link('-').send({'v': 1, 'state': 'idle'})
        self.assertEqual(out.getvalue(), '{"v":1,"state":"idle"}\n')

    def test_a_port_that_goes_bad_is_retried(self):
        logs = []
        self.enterContext(mock.patch.object(rig, 'log', logs.append))
        rig.Link('/dev/null').send({'v': 1})  # opens, but isn't a serial port
        self.assertIn('Retrying', logs[0])


class MainTest(unittest.TestCase):
    def test_command(self):
        self.assertEqual(rig.scan_command('/m/s')[1:], ['-o', '/m/s'])
        self.assertEqual(rig.scan_command('/m/s', '192.168.1.123')[1:],
                         ['192.168.1.123', '-o', '/m/s'])

    def test_stopping_the_service_closes_the_bag_then_says_off(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        fake = write_fake(root)
        maps = root / 'maps'

        class Button:  # pressed once; then SIGTERM, as systemd stops the service, once it records
            pressed = signalled = False

            def poll(self, now):
                if not self.pressed:
                    self.pressed = True
                    return 'press'
                if not self.signalled and any(maps.glob('*/bag/*.mcap')):
                    self.signalled = True
                    os.kill(os.getpid(), signal.SIGTERM)
                return None

        for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
            self.addCleanup(signal.signal, sig, signal.getsignal(sig))
        logs = []
        for name, value in (('SCAN', fake), ('log', lambda *a: logs.append(' '.join(map(str, a)))),
                            ('on_sd_card', lambda path: False), ('stay_awake', lambda: None),
                            ('make_button', lambda spec: Button()), ('lidar_port', lambda: 'enx9')):
            self.enterContext(mock.patch.object(rig, name, value))
        # Empty, as a new settings file has it: find the lidar's port.
        self.enterContext(mock.patch.dict(os.environ, {'LIVOX_IFACE': '', 'RIG_LIDAR_IP': ''}))
        out = io.StringIO()
        with redirect_stdout(out):
            self.assertEqual(rig.main(['--maps', str(maps), '--serial', '-']), 0)
        lines = [json.loads(line) for line in out.getvalue().splitlines()]
        self.assertEqual(lines[-1], {'v': 1, 'state': 'off'})
        self.assertIn('stopping', [line['state'] for line in lines])
        [session] = maps.glob('livox_*')
        self.assertTrue((session / 'bag' / 'metadata.yaml').exists())
        self.assertIn('lidar on enx9', logs[0])


    def test_closing_the_terminal_closes_the_bag(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        fake = write_fake(root)
        script = textwrap.dedent(f'''\
            import pathlib, sys
            sys.path.insert(0, {str(Path(rig.__file__).parent)!r})
            import rig
            rig.SCAN = pathlib.Path({str(fake)!r})
            rig.on_sd_card = lambda path: False
            rig.stay_awake = lambda: None
            sys.exit(rig.main(['--maps', {str(root)!r}, '--serial', '-', '--button', 'key']))
        ''')
        terminal, side = pty.openpty()
        service = subprocess.Popen(['setsid', '--ctty', sys.executable, '-c', script],
                                   stdin=side, stdout=side, stderr=side)
        os.close(side)
        os.write(terminal, b'\n')  # Enter: the button
        end = time.monotonic() + 10
        while not any(root.glob('*/bag/*.mcap')) and time.monotonic() < end:
            os.read(terminal, 4096)
        os.close(terminal)
        self.assertEqual(service.wait(timeout=10), 0)
        self.assertEqual(len(list(root.glob('*/bag/metadata.yaml'))), 1)


if __name__ == '__main__':
    unittest.main()
