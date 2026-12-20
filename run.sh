#!/usr/bin/env bash
# Sightline Scans: one menu for the whole job.
#   ./run.sh                    the menu
#   ./run.sh scan               record a session (the lidar plugged in and powered)
#   ./run.sh feedback           flash, check or try the round status display
#   ./run.sh process [SESSION...]
#                               map sessions with GLIM; without any, pick from a list
#   ./run.sh edit [FILE...]     the editor in the browser (merge, edit, publish); with files,
#                               merge them in the terminal
# Arguments after the command go to the script behind it (scan/scan.sh, process/process.sh,
# edit/edit.sh; each has --help).
set -eo pipefail
root=$(cd "$(dirname "$0")" && pwd)
scripts=$root/scripts
source "$scripts/log.sh"
source "$scripts/machine.sh"
cave_config_load
maps=${RIG_MAPS:-$HOME/cave_maps}

banner() {
  printf '\n%s  ⛰  Sightline Scans%s  %s%s%s\n' "$C_BOLD$C_CYAN" "$C_RESET" "$C_DIM" "$root" "$C_RESET" >&2
}

# One menu line: key, name, what it does, and a status hint.
item() {
  printf '  %s%s%s  %-9s %s %s%s%s\n' "$C_BOLD$C_CYAN" "$1" "$C_RESET" "$2" "$3" "$C_DIM" "$4" "$C_RESET" >&2
}

# A single key from the terminal, or $1 if Enter is pressed.
ask_key() {
  local key
  read -rsn1 key </dev/tty || key=q
  echo "${key:-$1}"
}

# Session folders (holding bag/) in $maps, the newest recording first.
sessions() {
  local d
  for d in "$maps"/*/bag; do
    [ -d "$d" ] && printf '%s\t%s\n' "$(stat -c %Y "$d")" "$(dirname "$d")"
  done | sort -rn | cut -f 2-
}

# Whether process.sh has made SESSION's map: beside it, or (from older versions) inside it.
processed() {
  [ -f "${1}_glim/map.pcd" ] || [ -f "${1}_glim/dump/.complete" ] ||
    { [ -d "$1/dump" ] && [ -f "$1/map.pcd" ]; }
}

lidar_hint() {
  local port=${LIVOX_IFACE:-$(machine_lidar_port)}
  if [ -z "$port" ]; then
    echo "no wired port found"
  elif [ "$(cat "/sys/class/net/$port/carrier" 2>/dev/null)" = 1 ]; then
    echo "lidar port $port: linked"
  else
    echo "lidar port $port: no link (plug the lidar in and power it)"
  fi
}

needs_install() {
  [ -f "${LIVOX_HOME:-$HOME/livox}/ws/install/setup.bash" ] ||
    die "Sightline Scans isn't installed on this computer yet: run ./install.sh first."
}

menu() {
  local waiting=0 s
  while read -r s; do
    [ -n "$s" ] && ! processed "$s" && waiting=$((waiting + 1))
  done < <(sessions)
  banner
  item 1 Scan "record a session" "($(lidar_hint))"
  item 2 Feedback "the round status display" "(flash it, check it, try the button)"
  item 3 Process "turn sessions into maps with GLIM" "($waiting not processed yet)"
  item 4 Edit "merge, edit and publish in the browser" "(http://localhost:8790)"
  item q Quit "" ""
  printf '\n%sChoose [1-4]: %s' "$C_BOLD" "$C_RESET" >&2
  local key
  key=$(ask_key q)
  echo >&2
  case $key in
    1) cmd_scan ;;
    2) cmd_feedback ;;
    3) cmd_process ;;
    4) cmd_edit ;;
    q | Q) exit 0 ;;
    *) die "No such choice: $key" ;;
  esac
}

cmd_scan() {
  needs_install
  log_step "Scan"
  log_info "$(lidar_hint)"
  if [ $# -eq 0 ]; then
    log_info "The session goes in $(hl "$maps/livox_<date>_<time>")"
    log_info "Hold the rig still for the first 10 s, then walk slowly. Ctrl-C stops and saves."
    printf '%sPress Enter to start, q to go back: %s' "$C_BOLD" "$C_RESET" >&2
    [ "$(ask_key go)" = go ] || { echo >&2; exit 0; }
    echo >&2
    set -- -o "$maps/livox_$(date +%Y%m%d_%H%M%S)"
  fi
  exec "$root/scan/scan.sh" "$@"
}

# The first Espressif board on USB, if any.
display_port() {
  ls /dev/serial/by-id/*Espressif* 2>/dev/null | head -n 1
}

cmd_feedback() {
  local port service=false
  port=$(display_port || true)
  systemctl cat cave-rig >/dev/null 2>&1 && service=true
  log_step "Feedback: the round status display"
  if [ -n "$port" ]; then
    log_ok "Display on USB: $(hl "$port")"
  else
    log_warn "No display found on USB: plug it in to flash or check it."
  fi
  item 1 Flash "build the display's firmware and flash it over USB" ""
  item 2 Check "show every screen on it, 3 s each" ""
  item 3 Try "the button and display here: Enter is the button" "(records for real)"
  $service && item 4 Log "follow the rig's button-and-display service" "(journalctl)"
  item q Back "" ""
  printf '\n%sChoose: %s' "$C_BOLD" "$C_RESET" >&2
  local key
  key=$(ask_key q)
  echo >&2
  case $key in
    1) exec "$root/feedback/flash_display.sh" ${port:+"$port"} ;;
    2) exec python3 "$root/feedback/display_check.py" ${port:+"$port"} --show 3 ;;
    3)
      needs_install
      if $service && systemctl is-active --quiet cave-rig; then
        die "The cave-rig service is running and owns the button: sudo systemctl stop cave-rig"
      fi
      log_info "Press Enter to start a recording and again to stop it; Ctrl-C quits."
      exec python3 "$root/feedback/rig.py" --button key --serial "${port:--}" --maps "$maps"
      ;;
    4) $service && exec journalctl -u cave-rig -f ;;
  esac
  exit 0
}

# Folders chosen in a graphical picker, one a line; empty if there's none or it was cancelled.
pick_folders() {
  [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] || return 0
  if command -v zenity >/dev/null; then
    zenity --file-selection --directory --multiple --separator=$'\n' \
      --title="Sessions to process, in the order scanned" --filename="$maps/" 2>/dev/null || true
  elif command -v kdialog >/dev/null; then
    kdialog --getexistingdirectory "$maps" --title "Session to process" 2>/dev/null || true
  fi
}

cmd_process() {
  needs_install
  if [ $# -eq 0 ]; then
    local list=() s i n=0 marks answer
    mapfile -t list < <(sessions)
    log_step "Process: which sessions?"
    for s in "${list[@]:0:15}"; do
      n=$((n + 1))
      if processed "$s"; then
        marks="${C_GREEN}processed${C_RESET}"
      else
        marks="${C_YELLOW}not processed${C_RESET}"
      fi
      printf '  %s%2d%s  %-28s %6s  %s\n' "$C_BOLD$C_CYAN" "$n" "$C_RESET" "$(basename "$s")" \
        "$(du -sh "$s/bag" 2>/dev/null | cut -f 1)" "$marks" >&2
    done
    [ $n -gt 0 ] || log_warn "No sessions in $maps yet."
    printf '  %s b%s  browse for folders\n' "$C_BOLD$C_CYAN" "$C_RESET" >&2
    printf '  %s q%s  quit\n' "$C_BOLD$C_CYAN" "$C_RESET" >&2
    printf '\n%sNumbers, in the order scanned (several are joined into one map) [1]: %s' \
      "$C_BOLD" "$C_RESET" >&2
    read -r answer </dev/tty || exit 0
    answer=${answer:-1}
    [ "$answer" != q ] || exit 0
    local chosen=()
    if [ "$answer" = b ]; then
      mapfile -t chosen < <(pick_folders)
      [ ${#chosen[@]} -gt 0 ] && [ -n "${chosen[0]}" ] || die "Nothing chosen."
    else
      for i in $answer; do
        [[ $i =~ ^[0-9]+$ ]] && [ "$i" -ge 1 ] && [ "$i" -le $n ] || die "No session $i."
        chosen+=("${list[i - 1]}")
      done
    fi
    set -- "${chosen[@]}"
  fi
  log_info "Processing: $(printf '%s ' "${@##*/}")"
  exec "$root/process/process.sh" "$@"
}

cmd_edit() {
  [ $# -gt 0 ] || set -- -o "$maps"  # the Scans page lists where recordings go (RIG_MAPS)
  exec "$root/edit/edit.sh" "$@"
}

command=${1:-}
[ $# -eq 0 ] || shift
case $command in
  "") menu ;;
  scan) cmd_scan "$@" ;;
  feedback) cmd_feedback ;;
  process) cmd_process "$@" ;;
  edit) cmd_edit "$@" ;;
  -h | --help | help) sed -n '2,/^[^#]/{/^#/s/^# \{0,1\}//p}' "$0" ;;
  *) die "Unknown command $command: scan, feedback, process or edit (see ./run.sh --help)" ;;
esac
