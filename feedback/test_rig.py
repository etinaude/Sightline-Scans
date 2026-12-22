"""Tests for rig.py, with a fake scan.sh:  python3 -m unittest discover feedback"""

import io
import json
import os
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
# before recording; DIE=n stops by itself after n writes.
FAKE = textwrap.dedent('''\
    #!/usr/bin/env bash
    out=$2
    if [ -n "${FAIL:-}" ]; then echo "$FAIL" >&2; exit 1; fi
    trap 'echo "Bag: $out/bag" >&2; touch "$out/bag/metadata.yaml"; exit 0' INT
    mkdir -p "$out/bag"
    for i in $(seq 1000); do
      head -c 262144 /dev/zero >> "$out/bag/bag_0.mcap"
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


def alive(pid):
    try:
        return Path(f'/proc/{pid}/stat').read_text().split(') ')[1][0] != 'Z'
    except OSError:
        return False


class RigTest(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.fake = root / 'scan.sh'
        self.fake.write_text(FAKE)
        self.fake.chmod(0o755)
        self.maps = root / 'maps'
        for name, value in (('DATA_BYTES', 1 << 19), ('MEASURE_EVERY', 0.1), ('REPEAT', 0),
                            ('log', lambda *a: None), ('on_sd_card', lambda path: False)):
            self.enterContext(mock.patch.object(rig, name, value))

    def make(self, **env):
        os.environ.update(env)
        for key in env:
            self.addCleanup(os.environ.pop, key, None)
        return rig.Rig(self.maps, command=lambda s: [str(self.fake), '-o', str(s)], iface='nonexistent0')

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
        self.assertTrue(r.session.name.startswith('livox_'))

    def test_failure_shows_the_reason(self):
        r = self.make(FAIL='No lidar found. Pass its IP: 192.168.1.1XX')
        r.press(time.monotonic())
        self.run_until(r, 'error')
        self.assertEqual(r.status(time.monotonic())['msg'], 'LiDAR not found')
        r.press(time.monotonic())  # retry
        self.assertEqual(r.state, 'starting')
        self.assertEqual(r.status(time.monotonic())['msg'], '')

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

    def test_refuses_the_sd_card(self):
        r = self.make()
        with mock.patch.object(rig, 'on_sd_card', lambda path: True):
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


class ReasonsTest(unittest.TestCase):
    def test_our_scripts_still_say_what_reasons_looks_for(self):
        """A reworded message would show as "Couldn't start (1)" on the display."""
        theirs = {'bind failed': 'the driver', 'Not authorized': 'nmcli',
                  'activation failed': 'nmcli'}
        scripts = ''.join(p.read_text() for folder in ('scan', 'scripts')
                          for p in sorted((rig.ROOT / folder).glob('*.sh')))
        for needle, _ in rig.REASONS:
            if needle not in theirs:
                self.assertIn(needle, scripts)

    def test_newest_reason_wins(self):
        lines = ['No Ethernet link on eno2', 'retrying', "The bag wasn't closed: Process repairs it."]
        self.assertEqual(rig.reason(lines, 'fallback'), 'Bag not closed')
        self.assertEqual(rig.reason(['nothing known'], 'fallback'), 'fallback')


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
            rig.Link('-', 115200).send({'v': 1, 'state': 'idle'})
        self.assertEqual(out.getvalue(), '{"v":1,"state":"idle"}\n')

    def test_saved_settings(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = Path(tmp) / 'config'
            config.write_text('# a comment\nRIG_SERIAL=/dev/ttyAMA0\nRIG_LIDAR_IP=\nlower=x\n')
            with mock.patch.dict(os.environ, {'CAVE_MAPPING_CONFIG': str(config)}):
                self.assertEqual(rig.saved_settings(),
                                 {'RIG_SERIAL': '/dev/ttyAMA0', 'RIG_LIDAR_IP': ''})

    def test_command(self):
        self.assertEqual(rig.scan_command('/m/s')[1:], ['-o', '/m/s'])
        self.assertEqual(rig.scan_command('/m/s', '192.168.1.123')[1:],
                         ['192.168.1.123', '-o', '/m/s'])


if __name__ == '__main__':
    unittest.main()
