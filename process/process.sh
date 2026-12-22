#!/usr/bin/env bash
# Process: turn recorded sessions (scan.sh) into a map with GLIM, then close its loops (fit each
# place the walk came back to onto its first visit and bend the walk to agree).
#   process/process.sh SESSION                one session: its map goes in SESSION_glim
#   process/process.sh SESSION SESSION... [-o DIR]
#                                             several, in the order scanned: each is mapped (if it
#                                             isn't yet), then they're joined into one map in DIR
#                                             (default ~/cave_maps/joined_<time>), each placed where
#                                             the last ended: start each within ~1 m of that spot
#     SESSION    a session folder (holding bag/), its bag folder, or a folder this already mapped
#     --skip S   start S seconds into each bag (default 8), past the driver's start-up burst
# Writes map.pcd and map.path.csv (the route, which the editor replays); the editor lists the
# folder as a scan. The bags are only read, except that one cut off by a power cut is reindexed
# first so it opens. GLIM's full result stays in DIR/dump:
#   ros2 run glim_ros offline_viewer DIR/dump
set -eo pipefail
shopt -s inherit_errexit  # map_session runs in $(...): a failed step there must stop it too
here="$(cd "$(dirname "$0")" && pwd)"
source "$here/../scripts/log.sh"

sessions=() out="" skip=8
while [ $# -gt 0 ]; do
  case "$1" in
    -h | --help) usage && exit 0 ;;
    -o | --out) out=$(realpath -m "${2:?$1 needs a folder}") && shift ;;
    --skip) skip=${2:?$1 needs seconds} && shift ;;
    -*) die "Unknown option $1 (see $0 --help)" ;;
    *) sessions+=("$(realpath -m "$1")") ;;
  esac
  shift
done
[ ${#sessions[@]} -gt 0 ] || die "Which session? (see $0 --help)"
[[ $skip =~ ^[0-9]+([.][0-9]+)?$ ]] || die "--skip needs seconds, not '$skip'."

source "$here/../scripts/ros.sh"  # not -u safe, so source before enabling it
livox_source_ws || exit 1
set -u
stay_awake "Processing a scan"

venv_python="$(editor_venv)/bin/python"
[ -x "$venv_python" ] || die "Closing loops needs the editor's Python: run ./install.sh (or edit/edit.sh --setup)."
ros2 pkg prefix glim_ros >/dev/null 2>&1 || die "GLIM isn't installed: run ./install.sh."
# GTSAM's package puts it in /usr/local/lib without refreshing the linker's cache, so point the
# linker there rather than ask for sudo ldconfig.
glim_bin="$(ros2 pkg prefix glim_ros)/lib/glim_ros/glim_rosbag"
# Not grep -q: it stops reading at the first match, ldd fails on the closed pipe, and pipefail makes
# that a no.
gtsam_missing() { ldd "$glim_bin" | grep 'gtsam.*not found' >/dev/null; }
if gtsam_missing; then
  export LD_LIBRARY_PATH="/usr/local/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
  ! gtsam_missing || die "GLIM can't find GTSAM: run ./install.sh again."
fi

# Where SESSION is mapped: OUT if given, else SESSION_glim beside it (not inside: the editor lists
# a session folder as its one map). SESSION is a session folder, its bag folder, or a folder this
# already mapped, which is its own.
map_dir() {
  local session=$1 out=${2:-}
  if [ -d "$session/dump" ]; then
    echo "$session"
    return 0
  fi
  [ -d "$session/bag" ] || session=$(dirname "$session")
  echo "${out:-${session}_glim}"
}

# GLIM's dump of SESSION in DIR (map_dir's), mapping it first unless that's done. Prints the dump's
# path.
map_session() {
  local session=$1 dir=$2 bag name converted started=$SECONDS
  if [ -d "$session/dump" ]; then  # a folder this already mapped
    echo "$session/dump"
    return 0
  fi
  bag="$session/bag"
  [ -d "$bag" ] || bag=$session
  name=$(basename "$(dirname "$bag")")
  # Mapped already (GLIM's dump finished: map.pcd is only there for a session processed alone).
  # A dump made with another --skip is made again.
  if [ "$(cat "$dir/dump/.complete" 2>/dev/null)" = "skip=$skip" ] ||
    { [ ! -f "$dir/dump/.complete" ] && [ -d "$dir/dump" ] && [ -f "$dir/map.pcd" ]; }; then
    log_ok "$name is already mapped: $(hl "$dir")"
    echo "$dir/dump"
    return 0
  fi
  compgen -G "$bag/*.mcap" >/dev/null || die "No bag (.mcap) in $bag."

  log_step "Mapping $name"
  if [ ! -f "$bag/metadata.yaml" ]; then
    log_warn "The bag wasn't closed (was the power cut?): rebuilding its index, which reads it all..."
    ros2 bag reindex "$bag" -s mcap >&2
  fi
  log_info "Bag: $(hl "$bag") ($(du -sh "$bag" | cut -f 1), $(ros2 bag info "$bag" | awk '/^Duration:/ {print $2}'))"

  mkdir -p "$dir"
  # The copy below is about half the bag: say so now, not hours in with the disk full.
  local need free
  need=$(($(du -sb "$bag" | cut -f 1) * 6 / 10))
  free=$(df -B1 --output=avail "$dir" | tail -n 1 | tr -d ' ')
  [ "$free" -gt "$need" ] ||
    die "Mapping $name needs ~$(numfmt --to=iec "$need") free beside it for a copy of its lidar data; $(numfmt --to=iec "$free") is free."
  converted="$dir/pointcloud2"
  rm -rf "$converted" "$dir/dump"  # left by a run that was stopped
  trap 'rm -rf "$converted"' EXIT
  # GLIM can't read Livox CustomMsg, the lidar's own message type.
  log_info "Copying the lidar data as PointCloud2 (deleted afterwards)..."
  python3 "$here/glim.py" convert "$bag" "$converted" >&2
  python3 "$here/glim.py" config "$dir/config" >&2

  log_info "Mapping with GLIM on the CPU. It saves when the bag ends, so stopping it saves nothing..."
  # It reads the bag as fast as it can map it, dropping nothing. stdin: it reads keys from a
  # terminal. start_offset must be written as a double, or GLIM aborts.
  ros2 run glim_ros glim_rosbag "$converted" --ros-args -p config_path:="$dir/config" \
    -p dump_path:="$dir/dump" -p auto_quit:=true -p start_offset:="$(printf %.3f "$skip")" \
    </dev/null >&2
  rm -rf "$converted"
  trap - EXIT
  [ -d "$dir/dump" ] || die "GLIM saved no map: see its messages above."
  sync -f "$dir/dump"  # on the disk before the mark that vouches for it
  echo "skip=$skip" >"$dir/dump/.complete"  # so a join that fails later doesn't map it again
  log_ok "Mapped in $(hms $((SECONDS - started)))"
  echo "$dir/dump"
}

# Close the loops in the dumps given and save the map in $1.
export_map() {
  local dest=$1
  shift
  log_step "Closing loops"
  "$venv_python" "$here/glim.py" export "$@" "$dest" >&2 || die "No map was made (see above)."
  log_ok "Map: $(hl "$dest/map.pcd") ($(du -h "$dest/map.pcd" | cut -f 1)), in $(hms "$SECONDS") in all"
}

if [ ${#sessions[@]} -eq 1 ]; then
  dest=$(map_dir "${sessions[0]}" "$out")
  # Never over a map already made (it may be one the user kept from an older version), and said
  # before mapping, which takes hours.
  if [ -f "$dest/map.pcd" ]; then
    log_ok "Already processed: $(hl "$dest/map.pcd"). Delete it to process again."
    exit 0
  fi
  dump=$(map_session "${sessions[0]}" "$dest")
  export_map "$dest" "$dump"
else
  out=${out:-${RIG_MAPS:-$HOME/cave_maps}/joined_$(date +%Y%m%d_%H%M%S)}
  [ ! -e "$out/map.pcd" ] || die "$out already holds a map: pick another folder with -o."
  dumps=()
  for s in "${sessions[@]}"; do
    dump=$(map_session "$s" "$(map_dir "$s")")  # on its own, so that set -e stops on a failure
    dumps+=("$dump")
  done
  log_info "Joining ${#dumps[@]} sessions in the order given"
  export_map "$out" "${dumps[@]}"
fi
