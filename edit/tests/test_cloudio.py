"""Tests for point-cloud files and staged writes (cloudio.py).
Run: scripts/test.sh -k cloudio"""

import os

import pytest

import cloudio


def test_staged_writes_appear_whole_or_not_at_all(tmp_path):
    dest = tmp_path / 'cave'
    with pytest.raises(KeyboardInterrupt):
        with cloudio.staged(dest) as out:
            (tmp_path / out / 'cave.pcd').write_text('half')
            raise KeyboardInterrupt  # a cancel midway
    assert os.listdir(tmp_path) == []
    with cloudio.staged(dest) as out:
        (tmp_path / out / 'cave.pcd').write_text('whole')
    assert os.listdir(dest) == ['cave.pcd']
    with pytest.raises(OSError):  # a second save to the name doesn't mix into the first
        with cloudio.staged(dest) as out:
            (tmp_path / out / 'other.pcd').write_text('x')
    assert os.listdir(dest) == ['cave.pcd'] and os.listdir(tmp_path) == ['cave']


def test_remove_parts_leaves_running_saves(tmp_path):
    dead, alive = tmp_path / f'.a{cloudio.PART}999999999', tmp_path / f'.b{cloudio.PART}{os.getpid()}'
    dead.mkdir()
    alive.mkdir()
    cloudio.remove_parts(tmp_path)
    assert sorted(os.listdir(tmp_path)) == [alive.name]
