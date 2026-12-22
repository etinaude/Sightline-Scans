#!/usr/bin/env bash
# On the rig's single-board computer: run the record button and status display (rig.py) as the
# cave-rig systemd service, started at boot. install.sh runs this on a single-board computer.
#   feedback/setup.sh            install or update it, and (re)start it
#   feedback/setup.sh --remove   stop and remove it
#   feedback/setup.sh --check    only say what still needs doing by hand
# Run it as the user who records, after the rest of install.sh; it asks for sudo. It:
#   - installs libgpiod, and lets the gpio and dialout groups use the GPIO chips and the UART
#   - takes its settings from ~/.config/cave-mapping/config (scripts/machine.sh writes it, with
#     the button's and the display's pins on boards it knows)
#   - turns the display's UART on (Raspberry Pi), and stops any login console on it
#   - makes the lidar's NetworkManager profile connect by itself: a service can't ask for it
#   - flashes the display if it's plugged in by USB (feedback/flash_display.sh)
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
user=$(id -un)
unit=/etc/systemd/system/cave-rig.service
rules=/etc/udev/rules.d/60-cave-rig-gpio.rules
boot_config=/boot/firmware/config.txt
uart_mark='# cave-mapping: the display'  # starts the lines this adds to $boot_config
source "$here/../scripts/log.sh"
source "$here/../scripts/machine.sh"

# What still needs a person, worked out from how things are now.
check() {
  local todo=() line
  if [ "$RIG_BUTTON" = none ] || [ "$RIG_SERIAL" = none ]; then
    todo+=("This board's pins aren't known: set RIG_BUTTON and RIG_SERIAL in $CAVE_CONFIG.")
  elif [ ! -e "$RIG_SERIAL" ]; then
    if grep -qs "^$uart_mark" "$boot_config"; then
      todo+=("Reboot to turn the display's UART on: sudo reboot")
    else
      todo+=("$RIG_SERIAL doesn't exist: turn that UART on, or set RIG_SERIAL in $CAVE_CONFIG.")
    fi
  fi
  if [ "${RIG_ALLOW_SD:-}" != 1 ] && machine_on_sd_card "$RIG_MAPS"; then
    todo+=("$RIG_MAPS is on the SD card or eMMC, so the rig won't record: mount the SSD there.")
  fi
  systemctl is-active --quiet cave-rig || todo+=("The cave-rig service isn't running: journalctl -u cave-rig")
  for line in "${todo[@]}"; do
    echo "To do: $line"
  done
}

case "${1:-}" in
  "" | --check | --remove) ;;
  -h | --help) usage; exit 0 ;;
  *) die "Unknown option $1 (see $0 --help)" ;;
esac
[ "$(id -u)" -ne 0 ] || die "Run it as the user who records: it asks for sudo when it needs it."

if [ "${1:-}" = --remove ]; then
  sudo systemctl disable --now cave-rig 2>/dev/null || true
  sudo rm -f "$unit" "$rules"
  sudo systemctl daemon-reload
  echo "Removed the service (kept $CAVE_CONFIG)."
  exit 0
fi

cave_config_init
cave_config_load
: "${RIG_BUTTON:=none}" "${RIG_SERIAL:=none}" "${RIG_MAPS:=$HOME/cave_maps}"  # if left out of the file
con=${LIVOX_NM_CON:-livox-mid360s}  # scan/livox.sh's default
iface=$(machine_lidar_iface)
mkdir -p "$RIG_MAPS"
if [ "${1:-}" = --check ]; then
  check
  exit 0
fi
model=$(machine_model)
echo "Board: ${model:-unknown}. Settings: $CAVE_CONFIG"

echo "== libgpiod (sudo)"
sudo apt-get install -y python3-libgpiod gpiod

echo "== GPIO and UART access for $user"
sudo groupadd -f gpio
echo 'SUBSYSTEM=="gpio", KERNEL=="gpiochip*", GROUP="gpio", MODE="0660"' | sudo tee "$rules" >/dev/null
sudo udevadm control --reload-rules
sudo udevadm trigger --subsystem-match=gpio
sudo usermod -aG gpio,dialout "$user"

if [[ $model == *"Raspberry Pi"* ]] && [ -f "$boot_config" ]; then
  echo "== The display's UART on GPIO14/15 (header pins 8 and 10)"
  if ! grep -q "^$uart_mark" "$boot_config"; then
    uart="enable_uart=1"
    [[ $model == *"Raspberry Pi 5"* ]] && uart="dtparam=uart0=on"
    printf '\n[all]\n%s'"'"'s UART\n%s\n' "$uart_mark" "$uart" | sudo tee -a "$boot_config" >/dev/null
  fi
  # A kernel console on it would talk over the display's data.
  if grep -q 'console=serial0,[0-9]* \?' /boot/firmware/cmdline.txt 2>/dev/null; then
    sudo sed -i 's/console=serial0,[0-9]* \?//' /boot/firmware/cmdline.txt
  fi
fi

echo "== Lidar network: '$con' connects by itself on $iface"
if nmcli connection show "$con" >/dev/null 2>&1; then
  sudo nmcli connection modify "$con" connection.interface-name "$iface" \
    connection.autoconnect yes connection.autoconnect-priority 100
else
  echo "No '$con' profile: scan/setup.sh makes it (install.sh runs it)." >&2
fi

if [ "$RIG_SERIAL" != none ]; then
  tty=$(basename "$(readlink -f "$RIG_SERIAL")")
  if [ -e "$RIG_SERIAL" ] && { systemctl is-enabled --quiet "serial-getty@$tty.service" 2>/dev/null ||
    systemctl is-active --quiet "serial-getty@$tty.service"; }; then
    echo "== Stopping the login console on $tty"
    sudo systemctl mask --now "serial-getty@$tty.service"
  fi
fi

echo "== The display's firmware"
# If it's running, it may be writing to the display's USB port. It starts again below.
sudo systemctl stop cave-rig 2>/dev/null || true
"$here/flash_display.sh" --if-found || echo "Flashing failed: run feedback/flash_display.sh to retry." >&2

echo "== The cave-rig service"
sudo tee "$unit" >/dev/null <<EOF
[Unit]
Description=Scanning rig: record button and status display
After=network.target

[Service]
User=$user
SupplementaryGroups=gpio dialout
EnvironmentFile=$CAVE_CONFIG
ExecStart=/usr/bin/python3 -u $here/rig.py
Restart=always
RestartSec=3
# On stop it stops the recording as Ctrl-C would and waits for the bag to close (up to ~40 s).
# Only then does whatever is left get SIGKILL.
KillMode=mixed
TimeoutStopSec=60

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable cave-rig >/dev/null
sudo systemctl restart cave-rig

sleep 1
echo
echo "The record button and the display work whenever the rig is on (journalctl -u cave-rig -f)."
check
