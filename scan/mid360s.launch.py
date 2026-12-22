"""Livox Mid-360S: livox_ros_driver2, with the IPs as arguments, and optionally RViz and a bag.

    ros2 launch scan/mid360s.launch.py lidar_ip:=192.168.1.1XX [record:=true]

scan.sh finds the lidar and calls this. The driver reads its IPs from a JSON file, so this
writes one from the driver's MID360s_config.json with the IPs filled in.

Topics: /livox/lidar (PointCloud2, or Livox CustomMsg with xfer_format:=1) and /livox/imu (the
built-in IMU, 200 Hz), both in frame livox_frame.
"""

import json
import os
import tempfile
import time

from ament_index_python.packages import get_package_share_directory
from launch import LaunchDescription
from launch.actions import DeclareLaunchArgument, ExecuteProcess, OpaqueFunction, Shutdown
from launch.substitutions import LaunchConfiguration
from launch_ros.actions import Node


def _true(value):
    return value.strip().lower() in ('true', '1', 'yes')


def _launch(context):
    def arg(name):
        return LaunchConfiguration(name).perform(context)

    out_dir = os.path.expanduser(arg('out_dir'))
    driver_share = get_package_share_directory('livox_ros_driver2')

    with open(os.path.join(driver_share, 'config', 'MID360s_config.json')) as f:
        cfg = json.load(f)
    for host in cfg['Mid360s']['host_net_info']:
        host['host_ip'] = arg('host_ip')
    cfg['lidar_configs'][0]['ip'] = arg('lidar_ip')
    config_path = os.path.join(tempfile.gettempdir(), f"livox_mid360s_{arg('lidar_ip')}.json")
    with open(config_path, 'w') as f:
        json.dump(cfg, f, indent=2)

    # Either the driver or the recorder ending ends the other (launch waits for both otherwise), so
    # a recorder that dies doesn't leave the lidar streaming, nor a driver that dies an empty bag
    # open, and scan.sh gets to say why.
    actions = [Node(
        package='livox_ros_driver2',
        executable='livox_ros_driver2_node',
        name='livox_lidar_publisher',
        output='screen',
        parameters=[{
            'xfer_format': int(arg('xfer_format')),
            'multi_topic': 0,
            'data_src': 0,
            'publish_freq': 10.0,  # Hz
            'output_data_type': 0,
            'frame_id': 'livox_frame',
            'user_config_path': config_path,
        }],
        # The driver ignores SIGINT/SIGTERM, so don't make Ctrl-C wait launch's 10 s before SIGKILL.
        sigterm_timeout='1',
        sigkill_timeout='1',
        on_exit=Shutdown(),
    )]

    rviz_config = os.path.join(driver_share, 'config', 'display_point_cloud_ROS2.rviz')
    if _true(arg('rviz')):
        actions.append(Node(package='rviz2', executable='rviz2', arguments=['-d', rviz_config]))

    if _true(arg('record')):
        os.makedirs(out_dir, exist_ok=True)
        # rosbag2's cache (100 MiB) is written out as soon as the writer is free, so it only fills
        # while the disk stalls; a smaller one would drop messages then.
        actions.append(ExecuteProcess(
            cmd=['ros2', 'bag', 'record', '-s', 'mcap', '-o', os.path.join(out_dir, 'bag'),
                 '--topics', '/livox/lidar', '/livox/imu'],
            output='screen',
            # Closing the bag writes the cache out first, and a stalled disk can take longer over it
            # than launch's 10 s before SIGKILL. rig.py's STOP_TIMEOUT is a little longer than this.
            sigterm_timeout='30',
            on_exit=Shutdown(),
        ))
    return actions


def generate_launch_description():
    return LaunchDescription([
        DeclareLaunchArgument(
            'lidar_ip', description='192.168.1.1XX, XX = last two digits of the serial number'),
        DeclareLaunchArgument('host_ip', default_value='192.168.1.50'),
        DeclareLaunchArgument(
            'xfer_format', default_value='0',
            description='0 = PointCloud2 (RViz/Foxglove), '
                        '1 = Livox CustomMsg (keeps point times, for SLAM)'),
        DeclareLaunchArgument('rviz', default_value='true'),
        DeclareLaunchArgument(
            'record', default_value='false',
            description='Record /livox/lidar and /livox/imu to <out_dir>/bag (MCAP)'),
        DeclareLaunchArgument(
            'out_dir', default_value=time.strftime('~/cave_maps/livox_%Y%m%d_%H%M%S'),
            description='Session folder for the bag'),
        OpaqueFunction(function=_launch),
    ])
