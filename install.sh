#!/usr/bin/env bash
# Install Sightline Scans and everything it needs on Ubuntu 24.04 or a derivative (KDE neon, ...):
# a PC, or the rig's single-board computer (Raspberry Pi, NanoPi, ...) with everything plugged in.
# Safe to re-run; re-running updates it.
#
#   curl -fsSL https://raw.githubusercontent.com/etinaude/Sightline-Scans/main/install.sh | bash
#   ./install.sh                          from a clone: installs around it, leaves git alone
#   --rig, --no-rig                       set up the rig's button and display, or don't (default:
#                                         on a single-board computer only), e.g. | bash -s -- --rig
#
#   CAVE_MAPPING_DIR=DIR    where to clone (default ~/cave-mapping)
#   CAVE_MAPPING_REPO=URL   what to clone (a fork, say)
#
# Asks for sudo only for apt. Installs:
#   - ROS 2 Jazzy (desktop, dev tools, pcl_ros) and build tools, from apt
#   - GLIM, for Process, from its author's apt source (not on the rig, which only scans)
#   - Bun into ~/.bun, for the editor's and website's interface
#   - the Livox SDK and ROS driver under ~/livox (scan/setup.sh)
#   - the editor's Python env (~/livox/venv) and interface (edit/edit.sh --setup)
#   - on the rig, the record button and status display, and the display's firmware
#     (feedback/setup.sh)
# It works out the lidar's Ethernet port and the board's pins (scripts/machine.sh) and saves them
# in ~/.config/cave-mapping/config, which re-running keeps.
set -euo pipefail

REPO=${CAVE_MAPPING_REPO:-https://github.com/etinaude/Sightline-Scans.git}
BUN_VERSION=1.4.5  # as the website's build on Cloudflare Pages
SELF=${BASH_SOURCE[0]:-}  # empty when piped from curl

step() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
die() { printf 'install.sh: %s\n' "$*" >&2; exit 1; }

# GLIM and GTSAM from koide3's apt source, as GLIM's install guide gives it.
install_glim() {
  local key=/etc/apt/trusted.gpg.d/koide3_ppa.gpg
  if [ ! -f /etc/apt/sources.list.d/koide3_ppa.list ]; then
    curl -fsSL --compressed https://koide3.github.io/ppa/ubuntu2404/KEY.gpg | gpg --dearmor |
      sudo tee "$key" >/dev/null
    echo "deb [signed-by=$key] https://koide3.github.io/ppa/ubuntu2404 ./" |
      sudo tee /etc/apt/sources.list.d/koide3_ppa.list >/dev/null
    sudo apt-get update
  fi
  sudo apt-get install -y ros-jazzy-glim-ros
  sudo ldconfig  # GTSAM lands in /usr/local/lib without the linker being told
}

# Everything runs from here, so a piped bash has read the whole script before it starts.
main() {
  local rig=auto arg model port
  for arg in "$@"; do
    case $arg in
      --rig) rig=true ;;
      --no-rig) rig=false ;;
      *) die "unknown option $arg (--rig or --no-rig)" ;;
    esac
  done
  [ "$(id -u)" -ne 0 ] || die "run it as your normal user: it asks for sudo when it needs it"
  # shellcheck source=/dev/null
  . /etc/os-release
  [ "${UBUNTU_CODENAME:-${VERSION_CODENAME:-}}" = noble ] ||
    die "needs Ubuntu 24.04 or a derivative of it, not ${PRETTY_NAME:-this system}"

  local dir clone=true
  if [ -f "$SELF" ] && [ -f "$(dirname "$SELF")/scan/setup.sh" ]; then
    dir=$(cd "$(dirname "$SELF")" && pwd)
    clone=false
  else
    dir=${CAVE_MAPPING_DIR:-$HOME/cave-mapping}
  fi

  step "Build tools (sudo)"
  sudo apt-get update
  sudo apt-get install -y ca-certificates curl git gnupg unzip build-essential cmake python3-venv

  if ! grep -rqs "packages.ros.org/ros2" /etc/apt/sources.list /etc/apt/sources.list.d/; then
    step "ROS 2 apt source"
    # As the ROS 2 install guide does it: the ros2-apt-source package keeps the source and key.
    local ver deb
    ver=$(curl -fsSL https://api.github.com/repos/ros-infrastructure/ros-apt-source/releases/latest |
      sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p')
    [ -n "$ver" ] || die "couldn't find the latest ros2-apt-source release on GitHub"
    deb=$(mktemp --suffix=.deb)
    curl -fsSL -o "$deb" \
      "https://github.com/ros-infrastructure/ros-apt-source/releases/download/$ver/ros2-apt-source_$ver.noble_all.deb"
    sudo apt-get install -y "$deb"
    rm -f "$deb"
  fi

  step "ROS 2 Jazzy (sudo)"
  sudo apt-get update
  sudo apt-get install -y ros-jazzy-desktop ros-dev-tools ros-jazzy-pcl-ros

  step "Bun"
  export PATH="$HOME/.bun/bin:$PATH"
  local have
  have=$(bun --version 2>/dev/null || echo 0)
  # The oldest that builds the editor: edit/edit.sh checks for it too.
  if [ "$(printf '1.4.0\n%s\n' "$have" | sort -V | head -n 1)" = 1.4.0 ]; then
    echo "Bun $have"
  else
    curl -fsSL https://bun.sh/install | bash -s "bun-v$BUN_VERSION"
  fi

  if $clone; then
    step "Sightline Scans -> $dir"
    if [ -d "$dir/.git" ]; then
      git -C "$dir" pull --ff-only || echo "Not updated (local changes?): carrying on with it as it is."
    else
      git clone "$REPO" "$dir"
    fi
  fi
  cd "$dir"

  step "This computer"
  # shellcheck source=scripts/machine.sh
  . scripts/machine.sh
  cave_config_init
  cave_config_load
  model=$(machine_model)
  port=$(machine_lidar_iface)
  if [ "$rig" = auto ]; then
    rig=false
    [ -z "$model" ] || rig=true  # a device tree: a single-board computer, so the rig
  fi
  echo "${model:-A PC}. The lidar's port: $port. The rig's button and display: $rig."
  echo "Settings, yours to change: $CAVE_CONFIG"
  [ -e "/sys/class/net/$port" ] ||
    echo "There's no port $port: set LIVOX_IFACE in $CAVE_CONFIG to the lidar's (ip -br link)."

  if ! $rig; then
    step "GLIM, for Process (sudo)"
    install_glim
  fi

  step "Livox SDK and driver -> ${LIVOX_HOME:-$HOME/livox}"
  scan/setup.sh

  step "The editor"
  edit/edit.sh --setup

  if $rig; then
    step "The record button and status display (sudo)"
    feedback/setup.sh
  fi

  step "Done"
  if $rig; then
    echo "Once any \"To do\" above is done, the rig is ready: press the button to record, and hold it"
    echo "2 s to stop. The display shows how it's going."
    echo
  fi
  cat <<EOF
Sightline Scans is in $dir. Open a new terminal (so bun is on PATH), then:

  cd $dir
  ./run.sh
EOF
  if systemctl is-active --quiet ufw 2>/dev/null; then
    cat <<EOF

ufw is on: if the lidar is found but no points arrive, let its traffic in:
  sudo ufw allow in on $port from 192.168.1.0/24 comment 'Livox Mid-360S'
EOF
  fi
}

main "$@"
