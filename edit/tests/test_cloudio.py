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


@pytest.mark.parametrize('there_already', [False, True])
def test_a_staged_folder_has_its_name_on_the_disk(tmp_path, monkeypatch, there_already):
    """A power cut after a save mustn't undo its rename: remove_parts would clear it away."""
    dest = tmp_path / 'cave'
    if there_already:
        dest.mkdir()
        (dest / 'notes.txt').write_text('mine')
    synced = []

    def fsync(fd):
        synced.append((os.readlink(f'/proc/self/fd/{fd}'), (dest / 'cave.pcd').exists()))
    monkeypatch.setattr(os, 'fsync', fsync)
    with cloudio.staged(dest, into_existing=there_already) as out:
        (tmp_path / out / 'cave.pcd').write_text('whole')
    assert (os.path.join(out, 'cave.pcd'), False) in synced
    assert synced[-1] == (str(dest if there_already else tmp_path), True)


def test_a_linked_folder_is_written_beside_the_real_one(tmp_path):
    """Its files are renamed into place, which only works on the same disk."""
    real, link = tmp_path / 'disk' / 'cave', tmp_path / 'cave'
    real.mkdir(parents=True)
    (real / 'notes.txt').write_text('mine')
    link.symlink_to(real)
    with cloudio.staged(link, into_existing=True) as out:
        assert os.path.dirname(out) == str(tmp_path / 'disk')
        (tmp_path / out / 'cave.pcd').write_text('whole')
    assert sorted(os.listdir(real)) == ['cave.pcd', 'notes.txt'] and link.is_symlink()


def test_remove_parts_leaves_running_saves(tmp_path):
    dead, alive = tmp_path / f'.a{cloudio.PART}999999999', tmp_path / f'.b{cloudio.PART}{os.getpid()}'
    dead.mkdir()
    alive.mkdir()
    cloudio.remove_parts(tmp_path)
    assert sorted(os.listdir(tmp_path)) == [alive.name]
