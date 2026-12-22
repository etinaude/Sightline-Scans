# Sourced by most scripts: what this computer is, and the settings install.sh saves for it in
# ~/.config/cave-mapping/config. That file is KEY=value lines, read by bash and by systemd (the
# cave-rig service), so it has no quotes and its comments are on lines of their own. A setting in
# the environment wins over the file.

CAVE_CONFIG="${CAVE_MAPPING_CONFIG:-$HOME/.config/cave-mapping/config}"

# The editor's Python venv, with Open3D (edit.sh makes it), which Process and the tests use too.
editor_venv() { echo "${MAP_MERGE_VENV:-${LIVOX_HOME:-$HOME/livox}/venv}"; }

# Load the saved settings, leaving any already in the environment alone.
cave_config_load() {
  local key value
  [ -f "$CAVE_CONFIG" ] || return 0
  while IFS='=' read -r key value || [ -n "$key" ]; do  # the last line may have no newline
    [[ $key =~ ^[A-Z_][A-Z0-9_]*$ ]] || continue
    [ -n "${!key+x}" ] || export "$key=$value"
  done <"$CAVE_CONFIG"
}

# The board's name from its device tree ("Raspberry Pi 5 Model B Rev 1.0"), empty on a PC.
machine_model() {
  [ ! -r /proc/device-tree/model ] || tr -d '\0' </proc/device-tree/model
}

# The wired Ethernet port the lidar is most likely plugged into: one with a link but no default
# route (the lidar is powered, and it isn't the way to the internet); else the one wired port
# that isn't the way to the internet; else the only wired port. Empty if it can't tell.
machine_lidar_port() {
  local dev name routed ports=() spare=() linked=()
  routed=$(ip -4 route show default 2>/dev/null |
    awk '{for (i = 1; i < NF; i++) if ($i == "dev") print $(i + 1)}')
  for dev in /sys/class/net/*; do
    name=${dev##*/}
    [ -e "$dev/device" ] && [ ! -e "$dev/wireless" ] && [ ! -e "$dev/phy80211" ] &&
      [ "$(cat "$dev/type" 2>/dev/null)" = 1 ] || continue
    ports+=("$name")
    grep -qxF "$name" <<<"$routed" && continue
    spare+=("$name")
    [ "$(cat "$dev/carrier" 2>/dev/null)" = 1 ] && linked+=("$name")
  done
  if [ ${#linked[@]} -gt 0 ]; then
    echo "${linked[0]}"
  elif [ ${#spare[@]} -eq 1 ]; then
    echo "${spare[0]}"
  elif [ ${#ports[@]} -eq 1 ]; then
    echo "${ports[0]}"
  fi
}

# The lidar's port: LIVOX_IFACE, else machine_lidar_port's, else eno2, so messages can name one.
machine_lidar_iface() {
  local port=${LIVOX_IFACE:-$(machine_lidar_port)}
  echo "${port:-eno2}"
}

# Whether folder $1 is on an SD card or eMMC, as a single-board computer's system usually is.
machine_on_sd_card() {
  case $(findmnt -rno FSTYPE,SOURCE -T "$1") in
    *" /dev/mmcblk"*) return 0 ;;
    # Layered over a partition mounted out of sight, as FriendlyElec's images do; sysfs lists it.
    "overlay "*) compgen -G '/sys/fs/*/mmcblk*' >/dev/null ;;
    *) return 1 ;;
  esac
}

# "BUTTON SERIAL": the record button's GPIO line and the display's UART on boards whose header
# the README maps out; "none none" on others, to be set by hand.
machine_rig_pins() {
  case "$(machine_model)" in
    *"NanoPi M5"*) echo "GPIO4_A5 /dev/ttyS8" ;;      # header pins 7 and 11
    *"Raspberry Pi 5"*) echo "GPIO17 /dev/ttyAMA0" ;;  # pins 11 and 8 (UART0)
    *"Raspberry Pi"*) echo "GPIO17 /dev/serial0" ;;    # pins 11 and 8
    *) echo "none none" ;;
  esac
}

# Write the settings file from what this computer looks like, unless it exists: then it's yours.
cave_config_init() {
  local button serial
  [ -f "$CAVE_CONFIG" ] && return 0
  read -r button serial <<<"$(machine_rig_pins)"
  mkdir -p "$(dirname "$CAVE_CONFIG")"
  cat >"$CAVE_CONFIG" <<EOF
# Sightline Scans' settings for this computer, written by install.sh. Yours to edit: re-running
# it keeps them. Keep comments on lines of their own (systemd reads this file too).

# The lidar's Ethernet port (ip -br link); empty: the wired port with a link, worked out each time.
LIVOX_IFACE=${LIVOX_IFACE:-}

# The rig's record button and display: the cave-rig service. After a change:
#   sudo systemctl restart cave-rig
# The button's GPIO line, by name (gpioinfo lists them) or CHIP:OFFSET, or none.
RIG_BUTTON=${RIG_BUTTON:-$button}
# The serial port wired to the display, or none.
RIG_SERIAL=${RIG_SERIAL:-$serial}
# Where recordings go: on the SSD.
RIG_MAPS=${RIG_MAPS:-$HOME/cave_maps}
# The lidar's IP (192.168.1.1XX), to skip looking for it.
RIG_LIDAR_IP=${RIG_LIDAR_IP:-}
EOF
}
