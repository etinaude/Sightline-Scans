#!/usr/bin/env bash
# Scan: record the Mid-360S lidar and IMU to an MCAP bag, which process.sh turns into a map.
#   scan/scan.sh [IP] [-o DIR]
#     IP       the lidar's IP; without it, look for the lidar on 192.168.1.100-199
#     -o DIR   session folder (default ~/cave_maps/livox_<date>_<time>); the bag goes in DIR/bag
# Hold the rig still for the first 10 s. Ctrl-C stops and closes the bag. It reaches the disk
# every 10 s (LIVOX_SYNC_SECONDS) as it grows, so a power cut loses at most that much; process.sh
# opens a bag cut off like that. The record button (feedback/rig.py) runs this too.
set -eo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
source "$here/../scripts/log.sh"

LIDAR_IP="" OUT_DIR=""
while [ $# -gt 0 ]; do
  case "$1" in
    -h | --help) usage && exit 0 ;;
    -o | --out) OUT_DIR=$(realpath -m "${2:?$1 needs a folder}") && shift ;;
    [0-9]*.*.*.*) LIDAR_IP=$1 ;;
    *) die "Unknown option $1 (see $0 --help)" ;;
  esac
  shift
done

source "$here/livox.sh"  # not -u safe, so source before enabling it
livox_source_ws || exit 1
set -u
stay_awake "Recording a scan"
OUT_DIR=${OUT_DIR:-${RIG_MAPS:-$HOME/cave_maps}/livox_$(date +%Y%m%d_%H%M%S)}
[ ! -e "$OUT_DIR/bag" ] || die "$OUT_DIR/bag already exists: pick another folder with -o."

livox_connect
# The Livox CustomMsg format (xfer_format 1) keeps each point's time, which SLAM needs to undo the
# rig's motion during a sweep. --noninteractive: launch passes Ctrl-C on to the driver and recorder
# only then, and would otherwise judge by whether its stdin is a terminal.
LIVOX_LAUNCH=(ros2 launch --noninteractive "$here/mid360s.launch.py" lidar_ip:="$LIDAR_IP"
  host_ip:="$LIVOX_HOST_IP" out_dir:="$OUT_DIR" xfer_format:=1 rviz:=false record:=true)

mkdir -p "$OUT_DIR"
log_step "Recording to $(hl "$OUT_DIR/bag")"
log_warn "Hold the rig still for 10 s, then walk slowly. Ctrl-C stops."
(
  start=$SECONDS
  while sleep 10; do
    bytes=$(du -sb "$OUT_DIR/bag" 2>/dev/null | cut -f 1) || continue
    free=$(df -B1 --output=avail "$OUT_DIR/bag" | tail -n 1 | tr -d ' ')
    t=$((SECONDS - start))
    log_info "Recording: $(hl "$(numfmt --to=iec "$bytes")"), $(hms "$t"), the disk is full in ~$((free * t / (bytes + 1) / 3600)) h"
  done
) &
heartbeat=$!
livox_supervise
livox_stop_loop "$heartbeat"

if [ -f "$OUT_DIR/bag/metadata.yaml" ]; then
  log_ok "Bag: $(hl "$OUT_DIR/bag") ($(du -sh "$OUT_DIR/bag" | cut -f 1))"
elif compgen -G "$OUT_DIR/bag/*.mcap" >/dev/null; then
  die "The bag wasn't closed: Process repairs it."
else
  die "No bag was written."
fi
# Nobody asked it to stop: the driver or the recorder died, and the launch stopped the other.
$LIVOX_STOPPING || die "The recording stopped by itself (see above)."
