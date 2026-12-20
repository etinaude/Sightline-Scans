#!/usr/bin/env bash
# The Python tests of Edit (edit/tests) and Process (process/), ~6 min:
#   scripts/test.sh [PYTEST_ARGS...]   -m "not slow" skips the merges and wall meshes, as CI does
set -eo pipefail
here="$(cd "$(dirname "$0")" && pwd)"

venv="${MAP_MERGE_VENV:-${LIVOX_HOME:-$HOME/livox}/venv}"
# ROS's PYTHONPATH would load its pytest plugins, which need packages the venv lacks.
unset VIRTUAL_ENV CONDA_PREFIX PYTHONPATH PYTHONHOME
if ! "$venv/bin/python" -c 'import open3d, pytest' 2>/dev/null; then
  "$here/../edit/edit.sh" --help >/dev/null  # sets up the venv
  "$venv/bin/pip" install --quiet --disable-pip-version-check pytest
fi
exec "$venv/bin/python" -m pytest "$here/../edit/tests" "$here/../process" -p no:cacheprovider "$@"
