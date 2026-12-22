# Sourced, after log.sh, by scan.sh and setup.sh, before set -u: the lidar's network, and running
# and stopping a recording, on top of the ROS environment (scripts/ros.sh). Set any LIVOX_* variable
# in ~/.config/cave-mapping/config, or in the environment for one run, e.g.
# LIVOX_IFACE=enx00e04c680001 for a USB adapter. Without LIVOX_IFACE (or with it empty), the
# lidar's port is the wired one with a link (machine_lidar_iface).
source "$(dirname "${BASH_SOURCE[0]}")/../scripts/ros.sh"

LIVOX_IFACE=$(machine_lidar_iface)
LIVOX_HOST_IP="${LIVOX_HOST_IP:-192.168.1.50}"  # this computer, as the Mid-360S manual asks
LIVOX_NM_CON="${LIVOX_NM_CON:-livox-mid360s}"   # NetworkManager profile that sets that address
LIVOX_SYNC_SECONDS="${LIVOX_SYNC_SECONDS:-10}"  # a recording is forced onto the disk this often

# Give $LIVOX_IFACE the address $LIVOX_HOST_IP by switching it to the livox profile.
livox_net_up() {
  if ip -4 -o addr show dev "$LIVOX_IFACE" 2>/dev/null | grep -q " $LIVOX_HOST_IP/"; then
    return 0
  fi
  if [ "$(cat "/sys/class/net/$LIVOX_IFACE/carrier" 2>/dev/null)" != 1 ]; then
    log_error "No Ethernet link on $LIVOX_IFACE. Check the lidar is powered (9-27 V) and its"
    log_error "Ethernet cable is plugged into this port (or set LIVOX_IFACE)."
    return 1
  fi
  log_info "Switching $(hl "$LIVOX_IFACE") to the '$LIVOX_NM_CON' profile ($LIVOX_HOST_IP/24)"
  # The profile is tied to the port it was made on, and won't come up on another: follow the
  # lidar when it moves, to a USB adapter say.
  if [ "$(nmcli -g connection.interface-name connection show "$LIVOX_NM_CON")" != "$LIVOX_IFACE" ]
  then
    nmcli connection modify "$LIVOX_NM_CON" connection.interface-name "$LIVOX_IFACE"
  fi
  nmcli connection up "$LIVOX_NM_CON" ifname "$LIVOX_IFACE" >/dev/null
}

# Print the IPs of lidars on 192.168.1.100-199, the range the Mid-360S ships in (192.168.1.1XX,
# XX = last two digits of its serial number). A ping fills the ARP table even if the lidar
# doesn't answer ICMP, so the ARP table is what decides. Retries for ~20 s while it boots.
livox_find_lidar() {
  local attempt i found
  for attempt in $(seq 10); do
    for i in $(seq 100 199); do
      ping -c 1 -W 1 -I "$LIVOX_HOST_IP" "192.168.1.$i" >/dev/null 2>&1 &
    done
    wait
    found=$(ip -4 neigh show dev "$LIVOX_IFACE" |
      awk '$1 ~ /^192\.168\.1\.1[0-9][0-9]$/ && /lladdr/ && !/FAILED|INCOMPLETE/ {print $1}' |
      sort -t . -k 4 -n)
    if [ -n "$found" ]; then
      echo "$found"
      return 0
    fi
    log_info "No lidar answering on 192.168.1.100-199 yet (attempt $attempt/10)..."
    sleep 1
  done
  return 1
}

# Stop a background loop started with ( while sleep N; do ...; done ) &. The loop dies before what
# it's running, which it would otherwise report as failed.
livox_stop_loop() {
  local running
  running=$(pgrep -P "$1" || true)
  # shellcheck disable=SC2086  # one argument a process
  kill "$1" $running 2>/dev/null || true
}

# Put the lidar port on the lidar's subnet and, unless LIDAR_IP is set, find the lidar.
livox_connect() {
  local found
  livox_net_up || exit 1
  if [ -z "$LIDAR_IP" ]; then
    if ! found=$(livox_find_lidar); then
      die "No lidar found. Pass its IP: 192.168.1.1XX, XX = last two digits of its serial."
    fi
    LIDAR_IP=$(head -n 1 <<<"$found")
    if [ "$(wc -l <<<"$found")" -gt 1 ]; then
      log_warn "Several lidars answered ($(tr '\n' ' ' <<<"$found")); using $LIDAR_IP."
    fi
  fi
  log_ok "Lidar $(hl "$LIDAR_IP"), this computer $LIVOX_HOST_IP on $(hl "$LIVOX_IFACE")"
}

# Run LIVOX_LAUNCH in its own session, so that Ctrl-C (or closing the terminal) reaches only the
# calling script, which then stops the launch. `env --default-signal` undoes bash ignoring SIGINT
# in background jobs.
livox_supervise() {
  LIVOX_STOPPING=false
  LIVOX_LAUNCH_PID=""
  trap livox_stop INT TERM HUP  # before it starts: it's in a session of its own, beyond Ctrl-C
  env --default-signal=INT setsid "${LIVOX_LAUNCH[@]}" &
  LIVOX_LAUNCH_PID=$!
  if $LIVOX_STOPPING; then kill -INT "$LIVOX_LAUNCH_PID" 2>/dev/null || true; fi
  livox_sync_loop &
  local syncer=$!
  while kill -0 "$LIVOX_LAUNCH_PID" 2>/dev/null; do
    wait "$LIVOX_LAUNCH_PID" || true
  done
  livox_stop_loop "$syncer"
  livox_sync_session  # the bag's index and metadata.yaml, written as it closed
  trap - INT TERM HUP
}

# Force the session onto the disk every LIVOX_SYNC_SECONDS: Linux can otherwise keep 30 s or more
# of what was written in memory, lost in a power cut. A bag cut off that way loses at most that much
# and opens again after `ros2 bag reindex` (process.sh does it).
livox_sync_loop() {
  while sleep "$LIVOX_SYNC_SECONDS"; do
    livox_sync_session
  done
}

# The only sign of a failing disk: the recorder drops what it can't write without a word.
livox_sync_session() {
  find "$OUT_DIR" -exec sync {} + ||
    log_error "The recording isn't being saved: check the SSD and its cable."
}

livox_stop() {
  if $LIVOX_STOPPING; then
    return 0
  fi
  LIVOX_STOPPING=true
  # Stop it before saying so: after a dropped SSH session the terminal is gone, and a failed
  # write would end the script (set -e) with the lidar still recording. INT, never TERM: ros2
  # launch exits at once on TERM and leaves the driver and recorder running.
  kill -INT "$LIVOX_LAUNCH_PID" 2>/dev/null || true
  { echo >&2 && log_info "Stopping: closing the bag..."; } || true
}
