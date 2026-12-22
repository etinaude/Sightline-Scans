"""Making walls: a triangle mesh of a map's surfaces, by screened Poisson reconstruction.

Poisson needs every point's normal to face the same way, here out of the rock into the open space,
so each normal is turned by a free-space test (orient()). The mesh is then cut back to where there
are points, so it doesn't invent walls across openings and unscanned gaps.
"""

import numpy as np

import cloudio
import progress

SPACING = {'coarse': 0.10, 'normal': 0.05, 'fine': 0.03}  # metres between the points used
DETAILS = tuple(SPACING)
MAX_POINTS = 800_000           # coarser spacing past this, to bound time and memory
MAX_DEPTH = 11                 # Poisson octree depth
KEEP_WITHIN = 2.0              # mesh vertices further than this many spacings from a point go
MIN_PIECE = 0.002              # mesh pieces with fewer triangles than this share go
TRIANGLES_PER_CELL = 2.5       # decimate to about this many per spacing-sized square of wall
MAX_TRIANGLES = 3_000_000      # for the browser
PROBE = 2.5                    # orient(): how far out (cells) to test each side of a surface
REACH = 20.0                   # openness(): metres a ray looks for a wall


class WallsError(Exception):
    """Walls that can't be made or written, explained for the user."""


def _rotations():
    """Frames to cast axis-aligned rays in: 4 frames x 6 directions = 24 ray directions."""
    out = [np.eye(3)]
    for seed in (1, 2, 3):
        q = np.random.default_rng(seed).normal(size=4)
        w, x, y, z = q / np.linalg.norm(q)
        out.append(np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
                             [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
                             [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)]]))
    return out


def openness(walls, probes, cell):
    """For each probe, how many of 24 rays hit a wall cell within REACH (0-24). High in the open
    space a map was made from (walls all round), low out in the rock behind a wall."""
    hits = np.zeros(len(probes), np.int64)
    span = int(np.ceil(REACH / cell))
    for R in _rotations():
        w = walls @ R.T
        q = probes @ R.T
        lo = np.minimum(w.min(0), q.min(0)) - cell
        cw = np.floor((w - lo) / cell).astype(np.int64)
        cq = np.floor((q - lo) / cell).astype(np.int64)
        dims = np.maximum(cw.max(0), cq.max(0)) + 1
        for axis in range(3):
            b, c = [i for i in range(3) if i != axis]
            # Cells keyed so those on one line along `axis` sort together, in order along it.
            occ = np.unique((cw[:, b] * dims[c] + cw[:, c]) * dims[axis] + cw[:, axis])
            line = cq[:, b] * dims[c] + cq[:, c]
            key = line * dims[axis] + cq[:, axis]
            j = np.searchsorted(occ, key, side='right')          # next wall cell going +axis
            jj = np.minimum(j, len(occ) - 1)
            hits += (j < len(occ)) & (occ[jj] // dims[axis] == line) & (occ[jj] - key <= span)
            j = np.searchsorted(occ, key, side='left') - 1       # next wall cell going -axis
            jj = np.maximum(j, 0)
            hits += (j >= 0) & (occ[jj] // dims[axis] == line) & (key - occ[jj] <= span)
    return hits


def orient(points, normals, spacing, log=progress.quiet):
    """Flip normals to face the open space: test both sides of each point with openness(), then
    let points the test can't decide (or got wrong) follow their neighbours."""
    cell = max(2 * spacing, 0.08)
    d = PROBE * cell
    plus = openness(points, points + d * normals, cell)
    minus = openness(points, points - d * normals, cell)
    vote = (plus - minus).astype(np.float64)
    decided = np.count_nonzero(vote) / max(len(vote), 1)
    log(f'  free-space test decided {decided:.0%} of the normals', None)

    k = min(12, len(points))
    nbr, _ = cloudio.knn(points, points, k)
    sign = np.where(vote < 0, -1.0, 1.0)
    weight = np.abs(vote) / 24.0
    # Agreement between each point's normal and its neighbours': +1 same way, -1 opposite.
    align = np.sign(np.einsum('ij,ikj->ik', normals, normals[nbr]))
    for _ in range(40):
        field = weight * sign + np.sum((weight * sign)[nbr] * align, axis=1)
        new = np.where(field > 0, 1.0, np.where(field < 0, -1.0, sign))
        # Points settled by their neighbours pass a little of that on.
        weight = np.maximum(weight, 0.05 * (field != 0))
        if np.array_equal(new, sign):
            break
        sign = new
    return normals * sign[:, None], decided


def make(xyz, detail='normal', log=progress.quiet):
    """A triangle mesh of the surfaces: (vertices (V, 3), triangles (T, 3) int32, info)."""
    if detail not in SPACING:
        raise ValueError(f'detail must be one of {", ".join(DETAILS)}')
    o3d = cloudio.o3d()
    w = SPACING[detail]
    full = cloudio.cloud(xyz)
    down = full.voxel_down_sample(w)
    while len(down.points) > MAX_POINTS:
        w *= 1.25
        down = full.voxel_down_sample(w)
    pts = np.asarray(down.points)
    if len(pts) < 100:
        raise WallsError('Too few points to make walls from')
    # Where the map is sparser than asked for, work at its own spacing, or the cut-back below
    # would leave holes between the points.
    _, d2 = cloudio.knn(pts, pts, 2)
    w = max(w, float(np.median(np.sqrt(d2[:, 1]))))
    log(f'Working from {len(pts):,} points about {w * 100:.0f} cm apart', 0.05)

    down.estimate_normals(o3d.geometry.KDTreeSearchParamHybrid(radius=3 * w, max_nn=30))
    log('Working out which side of each surface is open space', 0.15)
    normals, decided = orient(pts, np.asarray(down.normals), w, log)
    down.normals = o3d.utility.Vector3dVector(normals)

    extent = float((pts.max(0) - pts.min(0)).max())
    depth = int(np.clip(np.ceil(np.log2(extent * 1.1 / w)), 6, MAX_DEPTH))
    log(f'Building the surface (octree depth {depth})', 0.35)
    mesh, _ = o3d.geometry.TriangleMesh.create_from_point_cloud_poisson(
        down, depth=depth, scale=1.1, linear_fit=False)

    log('Cutting it back to where there are points', 0.8)
    v = np.asarray(mesh.vertices)
    _, d2 = cloudio.knn(pts, v, 1)
    mesh.remove_vertices_by_mask(np.sqrt(d2[:, 0]) > KEEP_WITHIN * w)
    if len(mesh.triangles):
        piece, counts, _ = mesh.cluster_connected_triangles()
        piece, counts = np.asarray(piece), np.asarray(counts)
        mesh.remove_triangles_by_mask((counts < MIN_PIECE * len(piece))[piece])
    mesh.remove_unreferenced_vertices()
    mesh.remove_degenerate_triangles()
    # Poisson's octree is finer than the points in places; thin the mesh to suit their spacing.
    target = int(min(TRIANGLES_PER_CELL * mesh.get_surface_area() / w ** 2, MAX_TRIANGLES))
    if len(mesh.triangles) > 1.2 * target > 0:
        log(f'Simplifying {len(mesh.triangles):,} triangles to about {target:,}', 0.9)
        mesh = mesh.simplify_quadric_decimation(target)
        mesh.remove_unreferenced_vertices()
        mesh.remove_degenerate_triangles()
    vertices = np.asarray(mesh.vertices).copy()
    triangles = np.asarray(mesh.triangles).astype(np.int32)
    if len(triangles) == 0:
        raise WallsError("Couldn't make any walls from these points")
    return vertices, triangles, {'detail': detail, 'spacing_m': round(w, 3), 'depth': depth,
                                 'points_used': int(len(pts)), 'vertices': int(len(vertices)),
                                 'triangles': int(len(triangles)),
                                 'oriented_by_test': round(float(decided), 3)}


def _mesh(vertices, triangles):
    """An Open3D mesh with normals, coloured by height like merged.ply."""
    o3d = cloudio.o3d()
    mesh = o3d.geometry.TriangleMesh(o3d.utility.Vector3dVector(vertices),
                                     o3d.utility.Vector3iVector(triangles))
    mesh.compute_vertex_normals()
    mesh.vertex_colors = o3d.utility.Vector3dVector(
        cloudio.height_colours(vertices[:, 2]).astype(np.float64) / 255)
    return mesh


def write_ply(path, vertices, triangles):
    if not cloudio.o3d().io.write_triangle_mesh(
            path, _mesh(vertices, triangles), write_ascii=False, write_vertex_normals=True,
            write_vertex_colors=True):
        raise WallsError(f"Couldn't write {path}")


def write_obj(path, vertices, triangles):
    """Wavefront OBJ, the mesh format most 3D programs open: vertices with height colours (the
    common `v x y z r g b` extension), normals, and faces."""
    mesh = _mesh(vertices, triangles)
    normals = np.asarray(mesh.vertex_normals)
    rgb = np.asarray(mesh.vertex_colors)
    with open(path, 'w') as f:
        f.write('# walls made by cave-mapping map_merge\n')
        np.savetxt(f, np.hstack([vertices, rgb]), fmt='v %.4f %.4f %.4f %.3f %.3f %.3f')
        np.savetxt(f, normals, fmt='vn %.4f %.4f %.4f')
        t = triangles.astype(np.int64) + 1
        np.savetxt(f, np.hstack([t[:, :1], t[:, :1], t[:, 1:2], t[:, 1:2], t[:, 2:], t[:, 2:]]),
                   fmt='f %d//%d %d//%d %d//%d')
