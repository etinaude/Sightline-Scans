#!/usr/bin/env bash
# Build the display's firmware (feedback/display/) and flash it to the ESP32 plugged in by USB,
# from the rig or any other computer.
#   feedback/flash_display.sh [PORT]      PORT: the board's serial port, if it isn't found
#   feedback/flash_display.sh --if-found  do nothing if no board is plugged in (install.sh)
# Installs PlatformIO into ~/.platformio/penv first if it isn't there (no root needed). The first
# build downloads the ESP32 toolchain (~300 MB) and takes a few minutes on a small board.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
penv="$HOME/.platformio/penv"
pio="$penv/bin/pio"

port="" optional=false
case "${1:-}" in
  -h | --help) sed -n '2,/^[^#]/{/^#/s/^# \{0,1\}//p}' "$0"; exit 0 ;;
  --if-found) optional=true ;;
  "") ;;
  *) port=$1 ;;
esac

if [ -z "$port" ]; then
  # What ESP32 boards show up as: the C3/S3's own USB, or a CH34x, CP210x or FTDI chip.
  mapfile -t boards < <(printf '%s\n' /dev/serial/by-id/* |
    grep -iE 'espressif|usb_jtag|1a86|ch34|ch910|cp210|silicon_labs|ftdi')
  if [ ${#boards[@]} -eq 1 ]; then
    port=${boards[0]}
  elif [ ${#boards[@]} -gt 1 ]; then
    echo "Several boards are plugged in; name the display's: $0 PORT" >&2
    printf '  %s\n' "${boards[@]}" >&2
    $optional && exit 0 || exit 1
  else
    echo "No ESP32 found on USB. Plug the display in by USB and run $0" >&2
    $optional && exit 0 || exit 1
  fi
fi
echo "Display: $port"

if [ ! -x "$pio" ]; then
  echo "== PlatformIO -> $penv"
  /usr/bin/python3 -m venv "$penv"
  "$penv/bin/pip" install --quiet --disable-pip-version-check --upgrade platformio
fi

cmd=(env -u VIRTUAL_ENV -u CONDA_PREFIX "$pio" run --project-dir "$root" -e round -t upload
  --upload-port "$port")
if [ -w "$port" ]; then
  "${cmd[@]}"
elif getent group dialout | grep -qw "$(id -un)"; then
  sg dialout -c "$(printf '%q ' "${cmd[@]}")"  # added to dialout since logging in
else
  echo "Can't write to $port: sudo usermod -aG dialout $(id -un), then log in again." >&2
  exit 1
fi
