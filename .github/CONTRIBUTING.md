# Contributing

Thanks for helping. Bug reports, ideas and pull requests are all welcome; for anything big, open
an issue first so we can agree on the approach.

## Set up

Run [`install.sh`](../README.md#-install): it sets up ROS 2, the Livox driver, GLIM, Bun and the
editor's Python venv in `~/livox/venv`. If you only work on the editor or the website, you need
just Python 3.12 and [Bun](https://bun.sh).

## Where things are

`./run.sh` is the only thing users run. Each of the README's parts has a folder, holding the script
`./run.sh` runs for it:

| Folder      | What                                                                                              |
| ----------- | ------------------------------------------------------------------------------------------------- |
| `scan/`     | Scan: `scan.sh` finds the lidar and records it; the Livox driver's install and launch file        |
| `feedback/` | Feedback: the button-and-display service (`rig.py`), its installer, the display's firmware        |
| `process/`  | Process: `process.sh` maps sessions with GLIM; `glim.py` closes loops and joins them              |
| `edit/`     | Edit: the editor's server (Python, Open3D) and `web/`, the Svelte app built as editor and website |
| `publish/`  | Publish: the online library's Firebase rules, and `firebase.sh` to deploy and test them           |
| `scripts/`  | Shared by the parts: messages, this computer's settings, the ROS and Bun set-up, the tests        |
| `hardware/` | Parts to 3D-print                                                                                 |

Run the ROS builds through these scripts: they make sure the system Python is used, not a venv's.

## Develop and test

```bash
cd edit/web
bun run watch    # rebuild the editor on each change; run ./run.sh edit and reload the page
bun run dev      # the website at http://localhost:5173 (needs .env)
bun run check && bun run test && bun run build   # type-check, unit tests, website build
bun run format   # Prettier
```

```bash
scripts/test.sh -m "not slow"      # the Python tests of Edit, Process and Feedback, as CI runs them (~1 min)
scripts/test.sh                    # with the slow merges and wall meshes too (~6 min)
publish/firebase.sh test           # the security rules (needs Java 21 and the Firebase CLI)
publish/firebase.sh emulators      # Firebase on this computer, the website at http://localhost:5050
MAP_MERGE_EMULATORS=1 ./run.sh edit   # the editor on the emulators; sign in with __testSignIn('owner@example.test')
pio run -e preview -t exec         # draw every display screen to feedback/display/preview.png (needs libsdl2-dev);
                                   # after a change, copy it to docs/assets/display.png for the README
```

CI runs the quick Python tests, the web checks and the security rules' tests on every push.

## Your own online library

Publishing needs a Firebase project (data, files and sign-in) and, for the website, Cloudflare
Pages. Everything else works without them.

1. In the [Firebase console](https://console.firebase.google.com), create a project with Storage
   (the paid Blaze plan: set a budget alert), Firestore in production mode in the same location,
   and Google sign-in. Replace the project ID `cave-mapping` in `publish/firebase.sh`
   (`prod=`) with yours.
2. Copy `edit/web/.env.example` to `edit/web/.env` and fill it in from Project
   settings → Your apps. Put `OWNER_EMAIL=<your Google address>` in `publish/.env`. Both are
   gitignored; never commit them.
3. With the [Firebase CLI](https://firebase.google.com/docs/cli) and
   [gcloud](https://cloud.google.com/sdk/docs/install) installed:

   ```bash
   publish/firebase.sh deploy   # the security rules, for your owner address
   publish/firebase.sh cors     # lets browsers fetch the scans' files
   ```

4. Restrict the API key (Google Cloud console → Credentials → Browser key → Websites) to your
   site, `*.<project>.pages.dev/*` and `localhost/*`, and add the same domains to Firebase
   Authentication → Authorized domains.
5. In Cloudflare, create a Pages project from this repository with root directory
   `edit/web`, build command `bun install --frozen-lockfile && bun run check && bun run build`,
   output `build`, and the variables `SKIP_DEPENDENCY_INSTALL=1`, `BUN_VERSION=1.4.5`, the six
   `VITE_FIREBASE_*` from `.env` and `VITE_CONTACT_EMAIL`. Every push to `main` publishes the
   site. `edit/web/functions/` (link previews) must stay in the root directory.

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
