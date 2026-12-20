# Sourced, after log.sh, by edit/edit.sh and publish/firebase.sh: Bun, which builds and runs the
# web app in edit/web.

# Bun's path; dies if it isn't installed.
find_bun() {
  local bun
  bun=$(command -v bun || echo "$HOME/.bun/bin/bun")
  [ -x "$bun" ] || die "The web app is built with Bun, which isn't installed. Install it (no root):
  curl -fsSL https://bun.sh/install | bash"
  printf '%s' "$bun"
}

# Install the packages of the web app in WEB with BUN, if its bun.lock or package.json changed
# since. Safe in an || list: a failed install returns, and isn't stamped as done.
web_deps() {
  local bun=$1 web=$2 lock
  lock=$(cat "$web/bun.lock" "$web/package.json" | sha1sum | cut -d' ' -f1)
  [ "$(cat "$web/node_modules/.lock-sha" 2>/dev/null)" != "$lock" ] || return 0
  (cd "$web" && "$bun" install --frozen-lockfile) || return
  echo "$lock" >"$web/node_modules/.lock-sha"
}
