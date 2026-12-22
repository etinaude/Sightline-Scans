# Sourced, after log.sh, by the scripts that run ROS (scan/ and process/), before set -u: ROS's setup
# files aren't -u safe. ROS 2 Jazzy, this computer's settings (machine.sh), and the Livox software
# under ~/livox.

# ROS 2 Jazzy with the system python: the PlatformIO venv and conda env lack numpy and catkin_pkg,
# which rosidl needs, and CMake's FindPython prefers an active venv or conda env over PATH.
unset VIRTUAL_ENV CONDA_PREFIX
export PATH="/usr/bin:$PATH"
[ -f /opt/ros/jazzy/setup.bash ] || die "ROS 2 Jazzy isn't installed: run ./install.sh first."
source /opt/ros/jazzy/setup.bash
source "$(dirname "${BASH_SOURCE[0]}")/machine.sh"
cave_config_load

LIVOX_HOME="${LIVOX_HOME:-$HOME/livox}"  # SDK, driver workspace, downloads, the venv
LIVOX_SDK="$LIVOX_HOME/sdk"
LIVOX_WS="$LIVOX_HOME/ws"

# The Livox driver's colcon workspace (scan/setup.sh builds it), which also has its message types.
livox_source_ws() {
  if [ ! -f "$LIVOX_WS/install/setup.bash" ]; then
    log_error "The Livox driver isn't built yet: run ./install.sh first."
    return 1
  fi
  local flags=$-
  set +u  # colcon's setup files aren't -u safe
  source "$LIVOX_WS/install/setup.bash"
  [[ $flags == *u* ]] && set -u
  return 0
}

# Keep the computer from sleeping when idle until this script ends; $1 says why. It doesn't stop a
# laptop suspending on its lid under KDE: tested 2026-12-11, powerdevil suspended past it. There,
# set Power Management's "When laptop lid closed" to "Do nothing". Started in the background in a
# session of its own, Ctrl-C doesn't reach it, so it lasts until the script has saved and exited.
stay_awake() {
  command -v systemd-inhibit >/dev/null || return 0
  setsid systemd-inhibit --what=sleep:idle --who="Sightline Scans" --why="$1" --mode=block \
    tail --pid=$$ -f /dev/null >/dev/null 2>&1 &
}
