#!/usr/bin/env python3
"""GLIM's side of process.sh: feed it a recorded session and turn its result into our files.

    glim.py convert BAG OUT   copy BAG into OUT with the lidar as PointCloud2, the one form GLIM reads
    glim.py config OUT        GLIM's installed settings with ours (glim_mid360s.json) over them
    glim.py export DUMP... OUT
                              GLIM's result, loops closed, as OUT/map.pcd and OUT/map.path.csv
                              ; several sessions' joined into one, in the order scanned; and
                              OUT/recordings.json naming the sessions' bags (recordings.py)

convert only reads BAG. Run convert and config with ROS's python (livox/env.sh), and export
with the editor's (~/livox/venv, which has Open3D).
"""

import argparse
import json
import os
import re
import struct
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent.parent / 'visualiser'))
import cloudio  # noqa: E402
import recordings  # noqa: E402

LIDAR, IMU = '/livox/lidar', '/livox/imu'

# livox_ros_driver2/CustomPoint as CDR packs it: 19 bytes, padded to 20 so that the next
# offset_time is 4-byte aligned (the last point has no padding).
LIVOX_POINT = np.dtype({'names': ['offset_time', 'x', 'y', 'z', 'reflectivity', 'tag'],
                        'formats': ['<u4', '<f4', '<f4', '<f4', 'u1', 'u1'],
                        'offsets': [0, 4, 8, 12, 16, 17], 'itemsize': 20})
OUT_POINT = np.dtype([('x', '<f4'), ('y', '<f4'), ('z', '<f4'), ('intensity', '<f4'),
                      ('t', '<f4')])  # t: s since the scan's first point, as GLIM reads it


def read_custom_msg(buf):
    """(timebase ns, frame_id, points as LIVOX_POINT records) from a serialized CustomMsg.

    Reading the bytes directly takes milliseconds a scan; deserializing makes a Python object
    for each of its ~20k points."""
    if buf[1] != 1:
        raise ValueError('not little-endian CDR')
    aligned = lambda o, n: 4 + (o - 4 + n - 1) // n * n  # CDR aligns from after its 4-byte header
    o = 4 + 8  # header.stamp (sec, nanosec)
    (n,) = struct.unpack_from('<I', buf, o)
    frame_id = bytes(buf[o + 4:o + 4 + n - 1]).decode()
    o = aligned(o + 4 + n, 8)
    timebase, _point_num = struct.unpack_from('<QI', buf, o)
    o += 8 + 4 + 1 + 3  # timebase, point_num, lidar_id, rsvd[3]
    (count,) = struct.unpack_from('<I', buf, o)
    o += 4
    raw = bytes(buf[o:o + count * LIVOX_POINT.itemsize - 1]) + b'\0'
    return timebase, frame_id, np.frombuffer(raw, LIVOX_POINT, count)


def pointcloud2(timebase, frame_id, points):
    from sensor_msgs.msg import PointCloud2, PointField
    # As FAST-LIO keeps them: first or second returns of a real echo; no return is (0, 0, 0).
    keep = (((points['tag'] & 0x30) == 0x00) | ((points['tag'] & 0x30) == 0x10)) & (
        (points['x'] != 0) | (points['y'] != 0) | (points['z'] != 0))
    p = points[keep]
    out = np.empty(len(p), OUT_POINT)
    out['x'], out['y'], out['z'] = p['x'], p['y'], p['z']
    out['intensity'] = p['reflectivity']
    out['t'] = p['offset_time'] * 1e-9
    msg = PointCloud2()
    msg.header.stamp.sec, msg.header.stamp.nanosec = divmod(timebase, 10**9)
    msg.header.frame_id = frame_id
    msg.height, msg.width = 1, len(out)
    msg.fields = [PointField(name=name, offset=OUT_POINT.fields[name][1],
                             datatype=PointField.FLOAT32, count=1) for name in OUT_POINT.names]
    msg.point_step, msg.row_step = OUT_POINT.itemsize, OUT_POINT.itemsize * len(out)
    msg.data = out.tobytes()
    msg.is_dense = True
    return msg


def convert(bag, out):
    import rosbag2_py
    from rclpy.serialization import serialize_message

    info = rosbag2_py.Info().read_metadata(bag, '')
    types = {t.topic_metadata.name: t.topic_metadata.type for t in info.topics_with_message_count}
    total = sum(t.message_count for t in info.topics_with_message_count
                if t.topic_metadata.name in (LIDAR, IMU))
    if types.get(LIDAR) != 'livox_ros_driver2/msg/CustomMsg' or IMU not in types:
        sys.exit(f'{bag}: expected {LIDAR} (livox_ros_driver2/msg/CustomMsg) and {IMU}')

    reader = rosbag2_py.SequentialReader()
    reader.open(rosbag2_py.StorageOptions(uri=bag, storage_id=info.storage_identifier),
                rosbag2_py.ConverterOptions('', ''))
    reader.set_filter(rosbag2_py.StorageFilter(topics=[LIDAR, IMU]))
    writer = rosbag2_py.SequentialWriter()
    writer.open(rosbag2_py.StorageOptions(uri=out, storage_id='mcap'),
                rosbag2_py.ConverterOptions('cdr', 'cdr'))
    for topic_id, (name, type_) in enumerate(((LIDAR, 'sensor_msgs/msg/PointCloud2'),
                                             (IMU, types[IMU]))):
        writer.create_topic(rosbag2_py.TopicMetadata(
            id=topic_id, name=name, type=type_, serialization_format='cdr'))

    done = 0
    while reader.has_next():
        topic, data, stamp = reader.read_next()
        if topic == LIDAR:
            data = serialize_message(pointcloud2(*read_custom_msg(data)))
        writer.write(topic, data, stamp)
        done += 1
        if done % 20000 == 0:
            print(f'Converted {100 * done // total}%', file=sys.stderr, flush=True)
    del writer  # closes the bag, writing its metadata.yaml


def load_json(path):
    """GLIM's settings files: JSON with // and /* */ comments."""
    text = Path(path).read_text()
    strip = lambda m: m.group(0) if m.group(0).startswith('"') else ''
    return json.loads(re.sub(r'"(?:\\.|[^"\\])*"|//[^\n]*|/\*.*?\*/', strip, text, flags=re.S))


def config(out, installed=None):
    """installed: GLIM's config folder; default, the installed package's."""
    if installed is None:
        import ament_index_python
        installed = Path(ament_index_python.get_package_share_directory('glim')) / 'config'
    ours = json.loads((HERE / 'glim_mid360s.json').read_text())
    ours.pop('//')
    files = {p.name: load_json(p) for p in sorted(Path(installed).glob('*.json'))}
    # A setting GLIM renamed would otherwise be ignored without a word.
    unknown = [f'{name} {section}/{key}' for name, sections in ours.items()
               for section, values in sections.items() for key in values
               if key not in files.get(name, {}).get(section, {})]
    if unknown:
        sys.exit('glim_mid360s.json sets what this GLIM has no setting for: ' + ', '.join(unknown))
    os.makedirs(out, exist_ok=True)
    for name, settings in files.items():
        for section, values in ours.get(name, {}).items():
            settings[section].update(values)
        (Path(out) / name).write_text(json.dumps(settings, indent=2) + '\n')


def read_submap(folder):
    """(T_world_origin 4x4, frame stamps s, points float32 (N, 3) in the submap's frame,
    intensities float32 (N,) or None) from one submap of a GLIM dump."""
    lines = [line.strip() for line in (folder / 'data.txt').read_text().split('\n')]
    at = lines.index('T_world_origin:')
    T = np.array([[float(v) for v in lines[at + 1 + r].split()] for r in range(4)])
    stamps = [float(line.split()[1]) for line in lines if line.startswith('stamp:')]
    xyz = np.fromfile(folder / 'points_compact.bin', '<f4').reshape(-1, 3)
    intensity_file = folder / 'intensities_compact.bin'
    intensity = np.fromfile(intensity_file, '<f4') if intensity_file.exists() else None
    return T, stamps, xyz, intensity


# Loop closing (export). GLIM links submaps only where they overlap as it already has them, so
# a walk that drifts a few metres before coming back never meets itself: on 2026-12-11 the
# courtyard came back 3-7 m and 12-14 degrees off, two copies of it. Here every submap near an
# earlier one is fitted to it with ICP, and Open3D's pose graph bends the walk to agree with the
# fits, dropping fits that disagree with the rest (repetitive corridors slide).
LOOP_VOXEL = 0.3        # m: submaps are thinned to this to fit them
LOOP_REACH = 15.0       # m: submaps this close (as placed so far) are tried
LOOP_SKIP = 3           # GLIM already links each submap to the few before it
LOOP_MIN_FIT = 0.5      # fraction of points within LOOP_ACCEPT of the other submap
LOOP_ACCEPT = 0.25      # m
LOOP_RETRY = 0.5        # m: a pair that didn't fit is tried again once it has moved this much
LOOP_ROUNDS = 5         # fit, optimise, look again: each round brings more revisits in reach
# Measured on the 2026-12-11 courtyard: at Open3D's default (1) the pose graph kept GLIM's drift
# and dropped the loops; at 5 they agree to 2-7 cm.
LOOP_PREFERENCE = 5.0
# A session is started where the last one ended (to within about 1 m), facing any way.
HANDOVER_HEADINGS = 24


def _quat(R):
    """(qx, qy, qz, qw) of a rotation matrix."""
    w = np.sqrt(max(0.0, 1 + R[0, 0] + R[1, 1] + R[2, 2])) / 2
    x = np.copysign(np.sqrt(max(0.0, 1 + R[0, 0] - R[1, 1] - R[2, 2])) / 2, R[2, 1] - R[1, 2])
    y = np.copysign(np.sqrt(max(0.0, 1 - R[0, 0] + R[1, 1] - R[2, 2])) / 2, R[0, 2] - R[2, 0])
    z = np.copysign(np.sqrt(max(0.0, 1 - R[0, 0] - R[1, 1] + R[2, 2])) / 2, R[1, 0] - R[0, 1])
    return np.array([x, y, z, w])


def _matrix(row):
    """4x4 pose of a TUM row: stamp x y z qx qy qz qw."""
    x, y, z, w = row[4:8] / np.linalg.norm(row[4:8])
    T = np.eye(4)
    T[:3, :3] = [[1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
                 [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
                 [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)]]
    T[:3, 3] = row[1:4]
    return T


def read_session(dump):
    """One GLIM dump: its trajectory (TUM rows) and submaps (dicts: T, stamps, xyz, intensity)."""
    dump = Path(dump)
    if not (dump / 'traj_lidar.txt').stat().st_size:
        sys.exit(f'GLIM mapped nothing in {dump}: was the rig still for the first few seconds '
                 'after --skip?')
    traj = np.loadtxt(dump / 'traj_lidar.txt', ndmin=2)  # TUM: stamp x y z qx qy qz qw
    submaps = []
    for folder in sorted(p for p in dump.iterdir() if p.is_dir() and p.name.isdigit()):
        T, stamps, xyz, intensity = read_submap(folder)
        submaps.append(dict(T=T, stamps=stamps, xyz=xyz, intensity=intensity))
    return traj, submaps


class Loops:
    """GLIM's submaps of one or more sessions as one pose graph, in the first session's frame."""

    def __init__(self, sessions):
        o3d = cloudio.o3d()
        self.reg = o3d.pipelines.registration
        self.clouds, self.poses, self.session = [], [], []
        for k, (_, submaps) in enumerate(sessions):
            for sub in submaps:
                pc = cloudio.cloud(sub['xyz']).voxel_down_sample(LOOP_VOXEL)
                pc.estimate_normals(o3d.geometry.KDTreeSearchParamHybrid(
                    radius=3 * LOOP_VOXEL, max_nn=30))
                self.clouds.append(pc)
                self.poses.append(sub['T'])
                self.session.append(k)
        self.graph = self.reg.PoseGraph()
        self.links = {}

    def rel(self, i, j):
        """Submap i's frame into j's, as placed now."""
        return np.linalg.inv(self.poses[j]) @ self.poses[i]

    def fit(self, i, j, T, reach=(2.0, 1.0, 0.5, LOOP_ACCEPT)):
        """ICP of submap i onto j from T (i into j), coarse to fine: (T, fitness)."""
        for r in reach:
            T = self.reg.registration_icp(
                self.clouds[i], self.clouds[j], r, T,
                self.reg.TransformationEstimationPointToPlane(),
                self.reg.ICPConvergenceCriteria(max_iteration=40)).transformation
        return T, self.reg.evaluate_registration(
            self.clouds[i], self.clouds[j], LOOP_ACCEPT, T).fitness

    def link(self, i, j, T, uncertain, reach=LOOP_ACCEPT):
        info = self.reg.get_information_matrix_from_point_clouds(
            self.clouds[i], self.clouds[j], reach, T)
        # Submaps that barely overlap give a near-singular information: keep them linked.
        self.graph.edges.append(self.reg.PoseGraphEdge(i, j, T, info + 100 * np.eye(6),
                                                       uncertain=uncertain))

    def place(self, k, first, last, here, there):
        """Move session k (submaps from `first`) so its path's start (`here`, in its frame) sits
        on the path end (`there`) of the session before, whose last submap is `last`."""
        o3d = cloudio.o3d()
        best = (-1.0, None, None)
        for h in range(HANDOVER_HEADINGS):
            S = np.eye(4)
            S[:3, :3] = o3d.geometry.get_rotation_matrix_from_axis_angle(
                [0, 0, 2 * np.pi * h / HANDOVER_HEADINGS])  # GLIM's frames share "up"
            S[:3, 3] = there - S[:3, :3] @ here
            init = np.linalg.inv(self.poses[last]) @ S @ self.poses[first]
            T, fitness = self.fit(first, last, init, reach=(4.0, 2.0, 1.0, 0.5, LOOP_ACCEPT))
            if fitness > best[0]:
                best = (fitness, T, S)
        fitness, T, _ = best
        if fitness < LOOP_MIN_FIT:
            sys.exit(f'Session {k + 1} doesn\'t start where session {k} ended (only '
                     f'{fitness:.0%} of it fits there): were they given in the order scanned?')
        move = self.poses[last] @ T @ np.linalg.inv(self.poses[first])
        for i, s in enumerate(self.session):
            if s == k:
                self.poses[i] = move @ self.poses[i]
        self.link(first, last, T, uncertain=False)
        print(f'Session {k + 1} starts where session {k} ended ({fitness:.0%} of it fits there)')
        return move

    def close(self):
        """Find and fit revisits, optimise, repeat: the submaps' new poses."""
        n = len(self.poses)
        for i in range(n):
            self.graph.nodes.append(self.reg.PoseGraphNode(self.poses[i]))
        for i in range(n - 1):  # GLIM's chain within a session, trusted
            if self.session[i] == self.session[i + 1]:
                self.link(i, i + 1, self.rel(i, i + 1), uncertain=False, reach=2 * LOOP_ACCEPT)
        tried = {}
        for _ in range(LOOP_ROUNDS):
            pos = np.array([P[:3, 3] for P in self.poses])
            added = 0
            for j in range(n):
                for i in range(j):
                    if (self.session[i] == self.session[j] and j - i <= LOOP_SKIP
                            or (i, j) in self.links
                            or np.linalg.norm(pos[i] - pos[j]) > LOOP_REACH):
                        continue
                    init = self.rel(i, j)
                    if (i, j) in tried and np.linalg.norm(init[:3, 3] - tried[i, j]) < LOOP_RETRY:
                        continue
                    T, fitness = self.fit(i, j, init)
                    tried[i, j] = init[:3, 3]
                    if fitness >= LOOP_MIN_FIT:
                        self.links[i, j] = T
                        self.link(i, j, T, uncertain=True)
                        added += 1
            if not added:
                break
            self.reg.global_optimization(
                self.graph, self.reg.GlobalOptimizationLevenbergMarquardt(),
                self.reg.GlobalOptimizationConvergenceCriteria(),
                self.reg.GlobalOptimizationOption(
                    max_correspondence_distance=LOOP_ACCEPT, edge_prune_threshold=0.25,
                    preference_loop_closure=LOOP_PREFERENCE, reference_node=0))
            self.poses = [node.pose for node in self.graph.nodes]
        kept = sum(edge.uncertain for edge in self.graph.edges)
        print(f'Closed loops: {len(self.links)} revisits fitted, {kept} kept')
        return self.poses


def export(dumps, out):
    """GLIM's result as out/map.pcd and out/map.path.csv, loops closed. Several dumps: sessions
    in the order scanned, each started where the one before ended, joined into one map with
    their paths end to end (one segment each)."""
    out = Path(out)
    sessions = [read_session(d) for d in dumps]
    loops = Loops(sessions)
    first = 0
    for k in range(1, len(sessions)):
        first += len(sessions[k - 1][1])
        there = _matrix(sessions[k - 1][0][-1])[:3, 3]  # GLIM's frame for session k - 1...
        there = loops.poses[first - 1] @ np.linalg.inv(sessions[k - 1][1][-1]['T']) @ [*there, 1]
        loops.place(k, first, first - 1, sessions[k][0][0, 1:4], there[:3])  # ...moved
    new = loops.close()

    xyz, intensity, source, time, path = [], [], [], [], []
    at, start = 0, 0.0
    for k, (traj, submaps) in enumerate(sessions):
        t0 = traj[0, 0]
        moves = [new[at + m] @ np.linalg.inv(sub['T']) for m, sub in enumerate(submaps)]
        for m, sub in enumerate(submaps):
            P = new[at + m]
            points = sub['xyz'].astype(np.float64)
            xyz.append(points @ P[:3, :3].T + P[:3, 3])
            values = sub['intensity']
            intensity.append(values if values is not None else np.zeros(len(points), np.float32))
            source.append(np.full(len(points), k, np.uint8))
            # A submap keeps no per-point times: give its points its middle frame's, for Play.
            stamps = sub['stamps']
            mid = stamps[len(stamps) // 2] - t0 if stamps else 0
            time.append(np.full(len(points), start + mid, np.float32))
        # Each pose moves with the submap it was mapped in.
        firsts = [sub['stamps'][0] if sub['stamps'] else np.inf for sub in submaps]
        owner = np.clip(np.searchsorted(firsts, traj[:, 0], 'right') - 1, 0, len(submaps) - 1)
        for row, m in zip(traj, owner):
            P = moves[m] @ _matrix(row)
            path.append([start + row[0] - t0, *P[:3, 3], *_quat(P[:3, :3]), k])
        at += len(submaps)
        start += traj[-1, 0] - t0
    xyz = np.concatenate(xyz)
    out.mkdir(parents=True, exist_ok=True)
    # Under other names, then renamed, map.pcd last: process.sh takes a map.pcd as done, so one cut
    # off (Ctrl-C, a power cut) mustn't be left under that name.
    pcd, csv = out / '.map.pcd.part', out / '.map.path.csv.part'
    cloudio.write_pcd(pcd, xyz, np.concatenate(intensity), np.concatenate(source),
                      np.concatenate(time))
    path = np.array(path)
    np.savetxt(csv, path, fmt='%.4f,%.4f,%.4f,%.4f,%.6f,%.6f,%.6f,%.6f,%d',
               header='time,x,y,z,qx,qy,qz,qw,segment', comments='')
    for part in (pcd, csv):
        with open(part, 'rb') as f:
            os.fsync(f.fileno())
    os.replace(csv, out / 'map.path.csv')
    os.replace(pcd, out / 'map.pcd')
    # So the map's raw recordings can be published with it, wherever its folder is moved.
    ids = list(dict.fromkeys(i for d in dumps
                             for i in recordings.ids_beside(Path(d).resolve().parent)))
    if ids:
        recordings.write_links(out, ids)
    print(f'{len(xyz)} points, {len(path)} poses over {path[-1, 0]:.0f} s')


def main():
    p = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    sub = p.add_subparsers(dest='command', required=True)
    c = sub.add_parser('convert')
    c.add_argument('bag')
    c.add_argument('out')
    c = sub.add_parser('config')
    c.add_argument('out')
    c = sub.add_parser('export')
    c.add_argument('dumps', nargs='+', metavar='DUMP')
    c.add_argument('out')
    args = p.parse_args()
    if args.command == 'convert':
        convert(args.bag, args.out)
    elif args.command == 'config':
        config(args.out)
    else:
        export(args.dumps, args.out)


if __name__ == '__main__':
    main()
