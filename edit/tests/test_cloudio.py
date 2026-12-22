"""Tests for point-cloud files and staged writes (cloudio.py).
Run: scripts/test.sh -k cloudio"""

import os

import numpy as np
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
    dead = tmp_path / f'.a{cloudio.PART}999999999'
    alive = tmp_path / f'.b{cloudio.PART}{os.getpid()}'
    dead.mkdir()
    alive.mkdir()
    cloudio.remove_parts(tmp_path)
    assert sorted(os.listdir(tmp_path)) == [alive.name]


def test_thin_keeps_one_point_per_cell():
    xyz = np.array([[0.001, 0, 0], [0.009, 0.005, 0], [0.011, 0, 0], [5, 5, 5]])
    assert cloudio.thin(xyz, 0.01).tolist() == [0, 2, 3]
    assert cloudio.thin(xyz, 0).tolist() == [0, 1, 2, 3]


def test_pcd_and_ply_round_trip(tmp_path):
    rng = np.random.default_rng(0)
    xyz = rng.uniform(-50, 50, (1000, 3))
    intensity = rng.uniform(0, 200, 1000).astype(np.float32)
    source = rng.integers(0, 3, 1000).astype(np.uint8)
    for writer, name in ((cloudio.write_pcd, 'm.pcd'), (cloudio.write_ply, 'm.ply')):
        path = str(tmp_path / name)
        writer(path, xyz, intensity, source)
        back = cloudio.read_cloud(path)
        assert np.allclose(back.xyz, xyz, atol=1e-4)
        assert np.allclose(back.intensity, intensity) and np.array_equal(back.source, source)
