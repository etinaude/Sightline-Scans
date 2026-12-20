#!/usr/bin/env bash
# The online library's Firebase side (project cave-mapping: the scans' details, their files, and
# the owner's sign-in), or all of it on the local emulators. The website itself is on Cloudflare
# Pages, which builds it from GitHub (see the README); nothing here deploys it.
#
#   publish/firebase.sh rules [EMAIL]     render the rules for EMAIL (default: the owner)
#   publish/firebase.sh test              run the rules tests on the emulators
#   publish/firebase.sh emulators         a blank local Firebase, with the website on it
#                                                   at http://localhost:5050 (Ctrl-C stops)
#   publish/firebase.sh deploy [--dry-run]
#                                                   deploy the security rules to cave-mapping
#   publish/firebase.sh cors              let browsers fetch scan files from Storage (once)
#
# Keys and the owner's email stay out of git. The Firebase web config is edit/web/.env (copy
# edit/web/.env.example), and the owner's email is OWNER_EMAIL=... in publish/.env; both are
# gitignored. The committed rules (publish/*.rules) are templates: every command renders them into
# publish/.generated/ (gitignored) first.
#
# The emulators run as project demo-cave-mapping, which can't reach the real project, with the
# owner owner@example.test. They need Java 21 and the Firebase CLI (npm install -g firebase-tools).
# To use the editor on them, start it with MAP_MERGE_EMULATORS=1 edit/edit.sh.
# DRY_RUN=1 works like --dry-run.
set -eo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
web="$(cd "$here/../edit/web" && pwd)"
gen="$here/.generated"
prod=cave-mapping
demo=demo-cave-mapping
test_email=owner@example.test

die() { echo "$*" >&2; exit 1; }
usage() { sed -n '2,/^set -eo/p' "$0" | sed '$d' | sed -E 's/^# ?//'; }

# The value of KEY in a .env file. The file is read, not sourced, so nothing in it runs.
env_value() {
  local v
  v=$(sed -n -E "s/^[[:space:]]*(export[[:space:]]+)?$2[[:space:]]*=[[:space:]]*//p" "$1" | tail -n 1 | tr -d '\r')
  v="${v%"${v##*[![:space:]]}"}"
  v="${v#\"}"; v="${v%\"}"; v="${v#\'}"; v="${v%\'}"
  printf '%s' "$v"
}

owner_email() {
  [ -f "$here/.env" ] || die "No $here/.env: create it (it's gitignored) with the line OWNER_EMAIL=<the owner's Google email>"
  local e; e=$(env_value "$here/.env" OWNER_EMAIL)
  [ -n "$e" ] || die "$here/.env has no OWNER_EMAIL=...: add the owner's Google email there"
  printf '%s' "$e"
}

# Render the rule templates into .generated/ for EMAIL (never printed: it may be real).
render() {
  local email="$1" f
  [[ "$email" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]+$ ]] || die "Not an email address: '$email'"
  mkdir -p "$gen"
  for f in firestore.rules storage.rules; do
    sed "s/__OWNER_EMAIL__/$email/g" "$here/$f" > "$gen/$f.tmp"
    if grep -q __OWNER_EMAIL__ "$gen/$f.tmp" || ! grep -qF "'$email'" "$gen/$f.tmp"; then
      rm -f "$gen/$f.tmp"; die "Couldn't render $f"
    fi
    mv "$gen/$f.tmp" "$gen/$f"
  done
}

need_firebase() {
  command -v firebase >/dev/null || die "The Firebase CLI isn't installed: npm install -g firebase-tools"
}

find_bun() {
  local bun; bun=$(command -v bun || echo "$HOME/.bun/bin/bun")
  [ -x "$bun" ] || die "The web app is built with Bun, which isn't installed. Install it (no root):
  curl -fsSL https://bun.sh/install | bash"
  printf '%s' "$bun"
}

# Install web/'s packages if bun.lock or package.json changed (the same stamp as edit.sh's).
web_deps() {
  local bun="$1" lock
  lock=$(cat "$web/bun.lock" "$web/package.json" | sha1sum | cut -d' ' -f1)
  if [ "$(cat "$web/node_modules/.lock-sha" 2>/dev/null)" != "$lock" ]; then
    (cd "$web" && "$bun" install --frozen-lockfile)
    echo "$lock" > "$web/node_modules/.lock-sha"
  fi
}

cmd_rules() {
  local email="${1:-}"
  [ -n "$email" ] || email=$(owner_email)
  render "$email"
  echo "Rules rendered into $gen"
}

cmd_test() {
  local bun args=""
  need_firebase
  bun=$(find_bun)
  web_deps "$bun"
  render "$test_email"
  [ $# -gt 0 ] && args=" $(printf '%q ' "$@")"
  cd "$here"
  firebase emulators:exec --project "$demo" --only auth,firestore,storage \
    "cd ../edit/web && $(printf '%q' "$bun") test ./rules-tests$args"
}

# The emulators, and the website on them (Vite's dev server, so it reloads as the code changes).
# They run as long as the website does: Ctrl-C stops both.
cmd_emulators() {
  local bun
  need_firebase
  bun=$(find_bun)
  web_deps "$bun"
  render "$test_email"
  cat <<EOF

  The website on the emulators:  http://localhost:5050    (Emulator UI: http://localhost:4000)
  The editor on them:            MAP_MERGE_EMULATORS=1 edit/edit.sh   (in another terminal)
  Project $demo: nothing here can reach the real $prod.
  To sign in as the owner, run __testSignIn('$test_email') in the browser's console (on the
  website, press the avatar first). Ctrl-C stops it all; the emulators' data isn't kept.

EOF
  cd "$here"
  firebase emulators:exec --project "$demo" --only auth,firestore,storage --ui \
    "cd ../edit/web && $(printf '%q' "$bun") run dev:emulators --port 5050 --strictPort"
}

cmd_deploy() {
  local dry="" a
  [ -n "$DRY_RUN" ] && [ "$DRY_RUN" != 0 ] && dry=--dry-run
  for a in "$@"; do
    case "$a" in
      rules) ;;  # the only thing deployed from here (kept for older notes that say "deploy rules")
      --dry-run) dry=--dry-run ;;
      *) die "deploy: unknown argument '$a' (only --dry-run; the website is on Cloudflare Pages)" ;;
    esac
  done
  need_firebase
  render "$(owner_email)"
  cd "$here"
  # Deploying Firestore rules creates a missing database in nam5 (US), and a database can't move.
  if [ -z "$dry" ] && ! firebase firestore:databases:get --project "$prod" >/dev/null 2>&1; then
    die "Couldn't find $prod's Firestore database (firebase firestore:databases:get --project $prod says why).
Deploying the rules would create it in nam5 (US), for good. Create it first where you want it:
  firebase firestore:databases:create '(default)' --project $prod --location=<eur3, europe-west2, nam5, ...>"
  fi
  firebase deploy --project "$prod" --only firestore:rules,firestore:indexes,storage $dry
}

cmd_cors() {
  local bucket email update
  [ -f "$web/.env" ] || die "No $web/.env (the Firebase web config): copy web/.env.example to web/.env and fill it in"
  bucket=$(env_value "$web/.env" VITE_FIREBASE_STORAGE_BUCKET)
  bucket="${bucket#gs://}"
  [ -n "$bucket" ] || die "$web/.env has no VITE_FIREBASE_STORAGE_BUCKET: fill it in from the Firebase console"
  email=$(owner_email)
  update=(gcloud storage buckets update "gs://$bucket" "--cors-file=$here/cors.json" "--account=$email")
  # Only as the owner: gcloud's active account may well be someone else's.
  if command -v gcloud >/dev/null && gcloud auth list --format='value(account)' 2>/dev/null | grep -qxF "$email"; then
    "${update[@]}"
    echo "CORS set on gs://$bucket: browsers on any site may now GET its files."
  else
    echo "gcloud isn't signed in as the owner. Run these two commands (the first opens a browser):"
    echo
    echo "  gcloud auth login $(printf '%q' "$email")"
    local cmd; cmd=$(printf '%q ' "${update[@]}")
    echo "  ${cmd% }"
  fi
}

cmd="${1:-}"
[ $# -gt 0 ] && shift
case "$cmd" in
  rules) cmd_rules "$@" ;;
  test) cmd_test "$@" ;;
  emulators) cmd_emulators "$@" ;;
  deploy) cmd_deploy "$@" ;;
  cors) cmd_cors "$@" ;;
  -h|--help|help) usage ;;
  *) usage >&2; exit 2 ;;
esac
