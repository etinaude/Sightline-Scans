# Sourced by run.sh and the scripts it runs: one look for every message, on stderr so a script's
# output stays clean. Colours only on a terminal (rig.py reads these lines through a pipe and
# matches their words), and never with NO_COLOR set.

if [ -t 2 ] && [ -z "${NO_COLOR:-}" ]; then
  C_RESET=$'\e[0m' C_BOLD=$'\e[1m' C_DIM=$'\e[2m'
  C_RED=$'\e[31m' C_GREEN=$'\e[32m' C_YELLOW=$'\e[33m' C_BLUE=$'\e[34m' C_CYAN=$'\e[36m'
else
  C_RESET='' C_BOLD='' C_DIM='' C_RED='' C_GREEN='' C_YELLOW='' C_BLUE='' C_CYAN=''
fi

_log() {  # colour, mark, message...
  local colour=$1 mark=$2
  shift 2
  printf '%s%s%s %s%s%s %s\n' "$C_DIM" "$(date +%H:%M:%S)" "$C_RESET" "$colour" "$mark" "$C_RESET" "$*" >&2
}
log_info() { _log "$C_CYAN" '·' "$@"; }
log_ok() { _log "$C_GREEN" '✔' "$@"; }
log_warn() { _log "$C_YELLOW" '!' "${C_YELLOW}$*${C_RESET}"; }
log_error() { _log "$C_RED" '✖' "${C_RED}$*${C_RESET}"; }
log_step() { printf '\n%s━━ %s%s\n' "$C_BOLD$C_BLUE" "$*" "$C_RESET" >&2; }
# A value to pick out in a message: a path, a size, an address.
hl() { printf '%s%s%s' "$C_BOLD" "$*" "$C_RESET"; }
die() {
  log_error "$@"
  exit 1
}

# The running script's usage: its header comment, from line 2 to the first line that isn't one.
usage() { sed -n '2,/^[^#]/{/^#/s/^# \{0,1\}//p}' "$0"; }

# h:mm:ss
hms() { printf '%d:%02d:%02d' $(($1 / 3600)) $(($1 / 60 % 60)) $(($1 % 60)); }
