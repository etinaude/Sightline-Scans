"""Render the README's hero animation: a cave passage being mapped, drawn like the viewer.

The passage is the made-up cave from the tests (edit/tests/synthetic.py), with its ceiling
cut away. A rig walks along it and the map fills in ahead of it, coloured by height with the
viewer's ramp and eye-dome lighting.

    ~/livox/venv/bin/python docs/assets/render_hero.py [docs/assets/hero.gif]

Needs numpy and ffmpeg.
"""
import pathlib
import subprocess
import sys
import tempfile

import numpy as np

ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "edit" / "tests"))
from synthetic import Cave  # noqa: E402

W, H, SS = 960, 400, 2           # output size, supersampling
FPS, BUILD, HOLD = 15, 105, 30   # frames: walking the passage, then the finished map
SEED, START, END = 1, 0.0, 36.0  # which made-up cave, and the stretch of it (m)
PER_M = 4200                     # wall points per metre of passage
LEAD = (2.0, 7.0)                # how far ahead the map fills in: solid, then thinning out (m)

BG = np.array([13, 16, 20]) / 255                                # $bg
TRAIL = np.array([0.72, 1.00, 0.95])                             # the rig's path, a light $accent
FRESH = np.array([0.80, 1.00, 0.96])                             # newly scanned points
RAMP = np.array([[0.19, 0.07, 0.99], [0.07, 0.75, 0.93], [0.25, 0.85, 0.35],
                 [0.98, 0.83, 0.12], [0.85, 0.15, 0.10]])        # viewer/colours.ts RAMP


def ramp(t):
    t = np.clip(t, 0, 1) * (len(RAMP) - 1)
    i = np.minimum(t.astype(int), len(RAMP) - 2)
    f = (t - i)[:, None]
    return RAMP[i] * (1 - f) + RAMP[i + 1] * f


def passage(rng):
    cave = Cave(SEED, length=END + 10)
    n = int(PER_M * (END - START))
    s = rng.uniform(START, END, n)
    theta = rng.uniform(0, 2 * np.pi, n)
    # Cut the ceiling away, like the height bar does, to see inside.
    keep = (theta < 0.22 * np.pi) | (theta > 0.78 * np.pi)
    s, theta = s[keep], theta[keep]
    p = cave.wall(s, theta) + rng.normal(0, 0.012, (len(s), 3))
    path = cave.centre[int(START / cave.ds): int(END / cave.ds)].copy()
    path[:, 2] -= 0.35  # carried a little below the middle of the passage
    return p, s, path, cave


class Camera:
    def __init__(self, target, yaw, pitch, dist, fov):
        cy, sy, cp, sp = np.cos(yaw), np.sin(yaw), np.cos(pitch), np.sin(pitch)
        fwd = np.array([cy * cp, sy * cp, -sp])
        self.right = np.cross(fwd, [0, 0, 1.0])
        self.right /= np.linalg.norm(self.right)
        self.up = np.cross(self.right, fwd)
        self.fwd, self.eye = fwd, target - fwd * dist
        self.f = 0.5 * W * SS / np.tan(np.radians(fov) / 2)

    def project(self, p):
        d = p - self.eye
        z = d @ self.fwd
        u = (d @ self.right) / z * self.f + W * SS / 2
        v = -(d @ self.up) / z * self.f + H * SS / 2
        return u.astype(np.int64), v.astype(np.int64), z


def fit(p, yaw, pitch, fov, margin=0.05):
    """A camera that centres the points in the frame with `margin` to spare on the tighter side."""
    target = (p.min(0) + p.max(0)) / 2
    dist = 2 * np.ptp(p, axis=0).max()
    for _ in range(6):
        cam = Camera(target, yaw, pitch, dist, fov)
        u, v, z = cam.project(p)
        lo, hi = np.percentile(u, [0.1, 99.9]), np.percentile(v, [0.1, 99.9])
        # recentre: move the target by the offset of the points' box from the frame's middle
        du, dv = (lo[0] + lo[1] - W * SS) / 2, (hi[0] + hi[1] - H * SS) / 2
        depth = np.median(z)
        target = target + (du * cam.right - dv * cam.up) * depth / cam.f
        zoom = max((lo[1] - lo[0]) / (W * SS), (hi[1] - hi[0]) / (H * SS)) / (1 - 2 * margin)
        dist *= zoom
    return Camera(target, yaw, pitch, dist, fov)


def splat(u, v, z, col, radius):
    """Nearest point per pixel, each point drawn as a small disc."""
    offs = [(a, b) for a in range(-radius, radius + 1) for b in range(-radius, radius + 1)
            if a * a + b * b <= radius * radius + radius]
    U = np.concatenate([u + a for a, _ in offs])
    V = np.concatenate([v + b for _, b in offs])
    Z = np.tile(z, len(offs))
    C = np.tile(col, (len(offs), 1))
    k = (U >= 0) & (U < W * SS) & (V >= 0) & (V < H * SS) & (Z > 0.1)
    pix, Z, C = V[k] * W * SS + U[k], Z[k], C[k]
    o = np.lexsort((Z, pix))
    pix, Z, C = pix[o], Z[o], C[o]
    first = np.r_[True, pix[1:] != pix[:-1]]
    return pix[first], Z[first], C[first]


def edl(zbuf, strength=5.0):
    """Eye-dome lighting: darken pixels that sit behind their neighbours (viewer/edl.ts)."""
    ld = np.log2(np.where(np.isfinite(zbuf), zbuf, np.nan))
    ld = np.where(np.isnan(ld), np.nanmax(ld) + 2, ld)
    acc = np.zeros_like(ld)
    for dy, dx in [(-SS, 0), (SS, 0), (0, -SS), (0, SS), (-SS, -SS), (SS, SS), (-SS, SS), (SS, -SS)]:
        acc += np.maximum(0, ld - np.roll(np.roll(ld, dy, 0), dx, 1))
    return np.exp(-strength * acc / 8)


def render(cam, layers):
    """layers: (points, colours, radius, lit); later layers are drawn with the same depth test."""
    w, h = W * SS, H * SS
    zbuf = np.full(w * h, np.inf)
    img = np.tile(BG, (w * h, 1))
    lit = np.zeros(w * h, bool)
    for p, col, radius, use_edl in layers:
        if len(p) == 0:
            continue
        u, v, z = cam.project(p)
        pix, Z, C = splat(u, v, z, col, radius)
        near = Z < zbuf[pix]
        pix, Z, C = pix[near], Z[near], C[near]
        zbuf[pix], img[pix], lit[pix] = Z, C, use_edl
    zb = zbuf.reshape(h, w)
    shade = edl(np.where(lit.reshape(h, w), zb, np.inf)).reshape(-1)
    img[lit] *= shade[lit, None]
    # depth fog
    fin = np.isfinite(zbuf)
    if fin.any():
        near, far = np.percentile(zbuf[fin], [2, 98])
        t = np.clip((zbuf[fin] - near) / (far - near), 0, 1)
        k = (1 - 0.55 * t)[:, None]
        img[fin] = img[fin] * k + BG * (1 - k)
    img = img.reshape(H, SS, W, SS, 3).mean(axis=(1, 3))
    return (np.clip(img, 0, 1) * 255).astype(np.uint8)


class Scene:
    def __init__(self, yaw=76, pitch=42, fov=30):
        rng = np.random.default_rng(7)
        self.p, s, self.path, self.cave = passage(rng)
        z = self.p[:, 2]
        lo, hi = np.percentile(z, [1, 99])
        self.base = ramp((z - lo) / (hi - lo))
        # Each point appears once the rig is close enough; the frontier thins out ahead of it.
        self.appear = s - (LEAD[0] + (LEAD[1] - LEAD[0]) * rng.random(len(s)) ** 2)
        self.cam = fit(self.p, np.radians(yaw), np.radians(pitch), fov)
        self.path_s = START + np.arange(len(self.path)) * self.cave.ds

    def frame(self, i):
        t = min(1.0, i / (BUILD - 1))
        t = t * t * (3 - 2 * t) * 0.15 + t * 0.85  # ease in and out a little
        rig_s = START + 0.3 + t * (END - START - 0.3)
        done = i >= BUILD
        seen = self.appear <= rig_s
        age = rig_s - self.appear[seen]
        fresh = np.exp(-age / 1.2)[:, None] * (0 if done else 0.85)
        col = self.base[seen] * (1 - fresh) + FRESH * fresh
        layers = [(self.p[seen], col, 1, True)]
        trail = self.path[self.path_s <= rig_s][::2]
        layers.append((trail, np.tile(TRAIL, (len(trail), 1)), SS, False))
        if not done:
            rig = self.cave.centre[int(rig_s / self.cave.ds)] - [0, 0, 0.35]
            # a pulse of the lidar's 360° scan line around the rig
            ph = (i % 12) / 12
            ang = np.linspace(0, 2 * np.pi, 900, endpoint=False)
            ring = rig + (0.4 + 3.6 * ph) * np.stack([np.cos(ang), np.sin(ang), 0 * ang], 1)
            fade = (1 - ph) ** 1.5
            layers.append((ring, np.tile(TRAIL * fade + BG * (1 - fade), (len(ring), 1)), 1, False))
            layers.append((rig[None], np.array([[1.0, 1.0, 1.0]]), 3 * SS, False))
        return render(self.cam, layers)


def write_png(img, path):
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24",
                    "-s", f"{W}x{H}", "-i", "-", str(path)], input=img.tobytes(), check=True)


def main(out):
    scene = Scene()
    # Start on the finished map: it's the still that shows when animations are paused.
    order = list(range(BUILD, BUILD + HOLD)) + list(range(BUILD))
    with tempfile.TemporaryDirectory() as tmp:
        for n, i in enumerate(order):
            write_png(scene.frame(i), f"{tmp}/f{n:03d}.png")
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-framerate", str(FPS),
                        "-i", f"{tmp}/f%03d.png", "-filter_complex",
                        "split[a][b];[a]palettegen=max_colors=128:stats_mode=full[pal];"
                        "[b][pal]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle",
                        "-loop", "0", out], check=True)
    print(out, f"{pathlib.Path(out).stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else str(ROOT / "docs" / "assets" / "hero.gif"))
