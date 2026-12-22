#!/usr/bin/env bash
# Every Python test: Edit's (edit/tests) and Process's (process/) with pytest, ~6 min, then the rig
# service's (feedback/), a few seconds:
#   scripts/test.sh [PYTEST_ARGS...]   -m "not slow" skips the merges and wall meshes, as CI does
set -eo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
source "$here/machine.sh"

venv=$(editor_venv)
# ROS's PYTHONPATH would load its pytest plugins, which need packages the venv lacks.
unset VIRTUAL_ENV CONDA_PREFIX PYTHONPATH PYTHONHOME
if ! "$venv/bin/python" -c 'import open3d, pytest' 2>/dev/null; then
  "$here/../edit/edit.sh" --help >/dev/null  # sets up the venv
  "$venv/bin/pip" install --quiet --disable-pip-version-check pytest
fi
failed=0
"$venv/bin/python" -m pytest "$here/../edit/tests" "$here/../process" -p no:cacheprovider "$@" ||
  failed=1
# With the system Python, as the rig runs it.
/usr/bin/python3 -m unittest discover -s "$here/../feedback" || failed=1
exit $failed
