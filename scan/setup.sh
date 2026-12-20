#!/usr/bin/env bash
# Install the Livox Mid-360S software under ~/livox (LIVOX_HOME), without root:
#   - Livox-SDK2, installed to ~/livox/sdk rather than /usr/local
#   - livox_ros_driver2, built for ROS 2 Jazzy in the colcon workspace ~/livox/ws
#   - a NetworkManager profile that gives the lidar port 192.168.1.50/24
# Safe to re-run. Steps that need root (the firewall rule) are printed instead.
set -eo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
source "$here/livox.sh"  # not -u safe, so source before enabling it
set -u

# Versions tested with the Mid-360S (both upstream master on 2026-09-21).
SDK_URL=https://github.com/Livox-SDK/Livox-SDK2.git
SDK_REF=c0796f04c143143899c87a773d9f6b7136453c0b
DRIVER_URL=https://github.com/Livox-SDK/livox_ros_driver2.git
DRIVER_REF=21445540f0d100dc86a7e6df312dd70bbdb4afdf

# Compiling C++ takes up to ~2 GB a job, so a 4 GB board gets two jobs, not one per core.
jobs=$(awk '/MemTotal/ {print int($2 / 2097152)}' /proc/meminfo)
jobs=$((jobs < 1 ? 1 : jobs > $(nproc) ? $(nproc) : jobs))

checkout() {  # url dir ref
  if [ ! -d "$2/.git" ]; then
    git clone --quiet "$1" "$2"
  fi
  if ! git -C "$2" cat-file -e "$3^{commit}" 2>/dev/null; then
    git -C "$2" fetch --quiet origin
  fi
  git -C "$2" checkout --quiet --detach "$3"
  git -C "$2" submodule update --quiet --init --recursive
}

echo "== Livox-SDK2 -> $LIVOX_SDK"
sdk_src="$LIVOX_HOME/Livox-SDK2"
checkout "$SDK_URL" "$sdk_src" "$SDK_REF"
cmake -S "$sdk_src" -B "$sdk_src/build" -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_INSTALL_PREFIX="$LIVOX_SDK" >/dev/null
cmake --build "$sdk_src/build" -j "$jobs" >/dev/null
cmake --install "$sdk_src/build" >/dev/null

echo "== livox_ros_driver2 -> $LIVOX_WS"
driver="$LIVOX_WS/src/livox_ros_driver2"
checkout "$DRIVER_URL" "$driver" "$DRIVER_REF"
# The ROS 2 half of the driver's build.sh, without its `rm -rf` of the workspace.
cp -f "$driver/package_ROS2.xml" "$driver/package.xml"
rm -rf "$driver/launch"
cp -r "$driver/launch_ROS2" "$driver/launch"

echo "== colcon build"
# The driver's CMake only looks for the SDK in /usr/local, so point it at ours, and bake the SDK
# path into the library's RPATH so nothing needs LD_LIBRARY_PATH at run time.
# Only the driver: an older install's FAST-LIO checkout may still sit in src/.
(cd "$LIVOX_WS" && MAKEFLAGS="-j$jobs" colcon build --base-paths src --executor sequential \
  --packages-select livox_ros_driver2 --cmake-args \
  -DROS_EDITION=ROS2 -DDISTRO_ROS="$ROS_DISTRO" -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTING=OFF \
  -DCMAKE_LIBRARY_PATH="$LIVOX_SDK/lib" -DCMAKE_INCLUDE_PATH="$LIVOX_SDK/include" \
  -DCMAKE_INSTALL_RPATH="$LIVOX_SDK/lib")

echo "== NetworkManager profile '$LIVOX_NM_CON' on $LIVOX_IFACE"
# Not autoconnect, so whatever profile normally owns the port keeps it until a script asks.
if nmcli -g NAME connection show | grep -qxF "$LIVOX_NM_CON"; then
  echo "already exists"
elif ! nmcli connection add type ethernet con-name "$LIVOX_NM_CON" ifname "$LIVOX_IFACE" \
    ipv4.method manual ipv4.addresses "$LIVOX_HOST_IP/24" ipv4.never-default yes \
    ipv6.method disabled connection.autoconnect no >/dev/null; then
  echo "Could not create it. Give $LIVOX_IFACE the static address $LIVOX_HOST_IP/24 by hand." >&2
fi

echo "== Checks"
livox_source_ws
ros2 pkg prefix livox_ros_driver2
driver_lib="$LIVOX_WS/install/livox_ros_driver2/lib/liblivox_ros_driver2.so"
missing=$(ldd "$driver_lib" | grep 'not found' || true)
if [ -n "$missing" ]; then
  echo "Driver library has unresolved dependencies:" >&2
  echo "$missing" >&2
  exit 1
fi
echo "Driver library links against $(ldd "$driver_lib" | grep -o '/[^ ]*liblivox_lidar_sdk_shared.so')"

if systemctl is-active --quiet ufw; then
  cat <<EOF

ufw is active. If the lidar is found but no points arrive, allow its traffic (needs your password):
  sudo ufw allow in on $LIVOX_IFACE from 192.168.1.0/24 comment 'Livox Mid-360S'
EOF
fi
echo
echo "Done. Next: ./run.sh scan"
