#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
BLENDER="${BLENDER:-blender}"
if [ $# -lt 2 ]; then
  echo "Usage: $0 MASTER.blend VARIANT [--capabilities FILE] [--allowed FILE]" >&2
  exit 2
fi
MASTER="$1"
VARIANT="$2"
shift 2
exec "$BLENDER" --factory-startup --background "$MASTER" --python "$HERE/gate.py" -- "$VARIANT" "$@"
