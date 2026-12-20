"""Tests for what the viewer loads (viewdata.py): the picture from above, and the fit colours.
Run: scripts/test.sh -k viewdata"""

import numpy as np

import viewdata


def test_thumbnail_is_a_png_of_the_scan_from_above(tmp_path):
    xyz = np.array([[x, y, x * 0.1] for x in range(20) for y in range(3)], float)
    path = tmp_path / 't.png'
    viewdata.write_png(str(path), viewdata.thumbnail(xyz, size=64))
    data = path.read_bytes()
    assert data[:8] == b'\x89PNG\r\n\x1a\n' and data[12:16] == b'IHDR'
    img = viewdata.thumbnail(xyz, size=64)
    covered = img[..., 3] > 0
    assert covered.any() and not covered.all()
    # A long thin scan fills the width, not the height.
    cols, rows = np.where(covered.any(0))[0], np.where(covered.any(1))[0]
    assert np.ptp(cols) > 3 * np.ptp(rows)


def plane(x0, x1, seed, bend=0.0, start=5.0):
    """Points on z=0 over x0..x1 by 0..2 m (2 cm apart, with lidar-like noise); bent upwards by
    `bend` metres at x1, starting at x=start."""
    rng = np.random.default_rng(seed)
    x, y = np.meshgrid(np.arange(x0, x1, 0.02), np.arange(0, 2, 0.02))
    xyz = np.column_stack([x.ravel(), y.ravel(), np.zeros(x.size)])
    xyz += rng.normal(scale=0.003, size=xyz.shape)
    xyz[:, 2] += np.clip(xyz[:, 0] - start, 0, None) / (x1 - start) * bend
    return xyz


def fit_of(a, b):
    xyz = np.vstack([a, b])
    source = np.repeat([0, 1], [len(a), len(b)]).astype(np.uint8)
    header, data = viewdata.build(xyz, None, source, ['a', 'b'])
    n = header['shown']
    return header, np.frombuffer(data, np.uint8, n, n * 14), xyz


def test_fit_lights_up_where_a_scan_is_bent():
    straight, _, _ = fit_of(plane(0, 10, 1), plane(0, 10, 2))
    bent, codes, xyz = fit_of(plane(0, 10, 1), plane(0, 10, 2, bend=0.06))
    assert straight['fit']['scans'][1]['p95_cm'] < 1.0
    assert bent['fit']['scans'][1]['p95_cm'] > 3.0
    assert bent['fit']['scans'][0]['median_cm'] < bent['fit']['scans'][1]['p95_cm']
    assert bent['fit']['worst'][0] > 8.5 and bent['fit']['worst_cm'] > 4.0
    cm = (codes / 254.0) ** 2 * 10
    assert np.median(cm[xyz[:, 0] < 4]) < 1.0 and np.median(cm[xyz[:, 0] > 9]) > 4.0


def test_fit_leaves_what_only_one_scan_saw_unchecked():
    header, codes, xyz = fit_of(plane(0, 10, 1), plane(5, 15, 2))
    alone = (xyz[:, 0] < 4.5) | (xyz[:, 0] > 10.5)
    assert np.all(codes[alone] == 255) and np.mean(codes[~alone] < 255) > 0.95
    assert header['fit']['scans'][0]['checked'] < np.sum(xyz[:, 0] < 10)


def test_no_fit_for_one_scan():
    header, data = viewdata.build(plane(0, 2, 1), None, None, ['only'])
    assert header['fit'] is None and len(data) == header['shown'] * 14
