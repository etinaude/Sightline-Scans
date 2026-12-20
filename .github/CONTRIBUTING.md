# Contributing

Thanks for helping. Bug reports, ideas and pull requests are all welcome; for anything big, open
an issue first so we can agree on the approach.

## Set up

Run [`install.sh`](../README.md#-install): it sets up ROS 2, the Livox driver, GLIM, Bun and the
editor's Python venv in `~/livox/venv`. If you only work on the editor or the website, you need
just Python 3.12 and [Bun](https://bun.sh).

## Where things are

`./run.sh` is the only thing users run; it calls the scripts below.

| Path                        | What                                                                                       |
| --------------------------- | ------------------------------------------------------------------------------------------ |
| `scripts/scan.sh`           | Scan: finds the lidar and records it to a bag (the record button runs it too)              |
| `scripts/process.sh`        | Process: GLIM maps sessions, `livox/glim.py` closes loops and joins them                   |
| `scripts/edit.sh`           | Edit: builds and serves the editor (`visualiser/`), or merges files in the terminal        |
| `scripts/rig/`              | Feedback: the button-and-display service (`rig.py`), its installer, the display's tools    |
| `scripts/livox/`            | The Livox driver's install, launch file, GLIM settings and shared shell helpers (`env.sh`) |
| `scripts/firebase.sh`       | The online library's Firebase rules: deploy, test, local emulators                         |
| `scripts/test.sh`           | The tests                                                                                  |
| `scripts/log.sh`, `machine.sh` | Shared by the scripts: coloured messages, this computer's settings |
| `visualiser/`               | The editor's server (Python, Open3D) and `web/`, the Svelte app built as editor and website |
| `display/`                  | The round display's firmware (PlatformIO)                                                  |

Run ROS builds through `scripts/`: they make sure the system Python is used, not a venv's.

## Develop and test

```bash
cd visualiser/web
bun run watch    # rebuild the editor on each change; run ./run.sh edit and reload the page
bun run dev      # the website at http://localhost:5173 (needs .env)
bun run check && bun test src && bun run build   # type-check, unit tests, website build
bun run format   # Prettier
```

```bash
scripts/test.sh -m "not slow"      # the editor's Python tests, as CI runs them (~1 min)
scripts/test.sh                    # all of them, with the slow merges and wall meshes (~6 min)
python3 -m unittest discover -s scripts/rig   # the button-and-display service
scripts/firebase.sh test           # the security rules (needs Java 21 and the Firebase CLI)
scripts/firebase.sh emulators      # Firebase on this computer, the website at http://localhost:5050
MAP_MERGE_EMULATORS=1 ./run.sh edit   # the editor on the emulators; sign in with __testSignIn('owner@example.test')
pio run -e preview -t exec         # draw every display screen to display/preview.png (needs libsdl2-dev)
```

CI runs the quick Python tests and the web checks on every push.

## Your own online library

Publishing needs a Firebase project (data, files and sign-in) and, for the website, Cloudflare
Pages. Everything else works without them.

1. In the [Firebase console](https://console.firebase.google.com), create a project with Storage
   (the paid Blaze plan: set a budget alert), Firestore in production mode in the same location,
   and Google sign-in. Replace the project ID `cave-mapping` in `visualiser/.firebaserc` and
   `scripts/firebase.sh` with yours.
2. Copy `visualiser/web/.env.example` to `visualiser/web/.env` and fill it in from Project
   settings → Your apps. Put `OWNER_EMAIL=<your Google address>` in `visualiser/.env`. Both are
   gitignored; never commit them.
3. With the [Firebase CLI](https://firebase.google.com/docs/cli) and
   [gcloud](https://cloud.google.com/sdk/docs/install) installed:

   ```bash
   scripts/firebase.sh deploy   # the security rules, for your owner address
   scripts/firebase.sh cors     # lets browsers fetch the scans' files
   ```

4. Restrict the API key (Google Cloud console → Credentials → Browser key → Websites) to your
   site, `*.<project>.pages.dev/*` and `localhost/*`, and add the same domains to Firebase
   Authentication → Authorized domains.
5. In Cloudflare, create a Pages project from this repository with root directory
   `visualiser/web`, build command `bun install --frozen-lockfile && bun run check && bun run build`,
   output `build`, and the variables `SKIP_DEPENDENCY_INSTALL=1`, `BUN_VERSION=1.4.5`, the six
   `VITE_FIREBASE_*` from `.env` and `VITE_CONTACT_EMAIL`. Every push to `main` publishes the
   site. `visualiser/web/functions/` (link previews) must stay in the root directory.

Only the owner's address, baked into the rules when they're deployed, can write or see hidden
scans. The Firebase config in the site isn't a secret: the rules protect the data.

## Commits and pull requests

- One change per commit, with a short imperative subject (`Skip the slow merge tests in CI`, not
  `skipped tests`), under ~70 characters.
- In the body, explain **why**: the problem, and why this is the fix. The diff already says what.
- Update the README in the same change if a command, setting or behaviour it describes changes.
- Never commit keys or a filled-in `.env`.

By contributing you agree that your work is licensed under the project's [GPL-3.0](../LICENSE),
and to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
