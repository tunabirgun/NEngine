#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# Run static solid and moving-object contact checks on a master blend file and write
# JSON reports in the gate.py schema (`solid-<variant>.json`, `touch-<variant>.json`).
set -eu

HERE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
BLENDER=${BLENDER:-blender}
THREADS=${THREADS:-2}

usage() {
    echo "Usage: $0 MASTER.blend VARIANT [--checks-dir DIR] [--step N] [--frame N] [--start N] [--end N] [--least-cm F] [--min-px F] [--pattern REGEX] [--cover-pattern REGEX] [--ignore REGEX] [--check-floating] [--popping] [--seated] [--people] [--floor-z F] [--gate] [--capabilities FILE] [--allowed FILE]" >&2
    exit 2
}

[ $# -ge 2 ] || usage
MASTER=$1
VARIANT=$2
shift 2

if [ ! -f "$MASTER" ]; then
    echo "Master blend not found: $MASTER" >&2
    exit 2
fi

CHECKS_DIR=checks
STEP=24
FRAME=
START=
END=
LEAST_CM=2.0
MIN_PX=25.0
PATTERN=auto
COVER_PATTERN=
IGNORE=
CHECK_FLOATING=0
RUN_POPPING=0
RUN_SEATED=0
RUN_PEOPLE=0
FLOOR_Z=0.0
RUN_GATE=0
CAPABILITIES=
ALLOWED=

while [ $# -gt 0 ]; do
    case "$1" in
        --checks-dir)     [ $# -ge 2 ] || usage; CHECKS_DIR=$2; shift 2 ;;
        --step)           [ $# -ge 2 ] || usage; STEP=$2; shift 2 ;;
        --frame)          [ $# -ge 2 ] || usage; FRAME=$2; shift 2 ;;
        --start)          [ $# -ge 2 ] || usage; START=$2; shift 2 ;;
        --end)            [ $# -ge 2 ] || usage; END=$2; shift 2 ;;
        --least-cm)       [ $# -ge 2 ] || usage; LEAST_CM=$2; shift 2 ;;
        --min-px)         [ $# -ge 2 ] || usage; MIN_PX=$2; shift 2 ;;
        --pattern)        [ $# -ge 2 ] || usage; PATTERN=$2; shift 2 ;;
        --cover-pattern)  [ $# -ge 2 ] || usage; COVER_PATTERN=$2; shift 2 ;;
        --ignore)         [ $# -ge 2 ] || usage; IGNORE=$2; shift 2 ;;
        --check-floating) CHECK_FLOATING=1; shift ;;
        --popping)        RUN_POPPING=1; shift ;;
        --seated)         RUN_SEATED=1; shift ;;
        --people)         RUN_PEOPLE=1; shift ;;
        --floor-z)        [ $# -ge 2 ] || usage; FLOOR_Z=$2; shift 2 ;;
        --gate)           RUN_GATE=1; shift ;;
        --capabilities)   [ $# -ge 2 ] || usage; CAPABILITIES=$2; shift 2 ;;
        --allowed)        [ $# -ge 2 ] || usage; ALLOWED=$2; shift 2 ;;
        -h|--help)        usage ;;
        *)                echo "Unknown option: $1" >&2; usage ;;
    esac
done

mkdir -p "$CHECKS_DIR"
T0=$(date +%s)
SOLID_OUT="$CHECKS_DIR/solid-$VARIANT.json"
TOUCH_OUT="$CHECKS_DIR/touch-$VARIANT.json"

set -- --out "$SOLID_OUT" --least-cm "$LEAST_CM" --min-px "$MIN_PX"
[ -n "$FRAME" ] && set -- "$@" --frame "$FRAME"
[ -n "$IGNORE" ] && set -- "$@" --ignore "$IGNORE"
[ "$CHECK_FLOATING" -eq 1 ] && set -- "$@" --check-floating

"$BLENDER" --factory-startup --background --offline-mode --python-exit-code 1 \
    -t "$THREADS" "$MASTER" --python "$HERE/solid_check.py" -- "$@"

set -- --out "$TOUCH_OUT" --pattern "$PATTERN" --step "$STEP" \
    --least-cm "$LEAST_CM" --min-px "$MIN_PX"
[ -n "$START" ] && set -- "$@" --start "$START"
[ -n "$END" ] && set -- "$@" --end "$END"
[ -n "$COVER_PATTERN" ] && set -- "$@" --cover-pattern "$COVER_PATTERN"
[ -n "$IGNORE" ] && set -- "$@" --ignore "$IGNORE"

"$BLENDER" --factory-startup --background --offline-mode --python-exit-code 1 \
    -t "$THREADS" "$MASTER" --python "$HERE/moving_check.py" -- "$@"

if [ "$RUN_POPPING" -eq 1 ]; then
    set -- --out "$CHECKS_DIR/popping-$VARIANT.json"
    [ -n "$START" ] && set -- "$@" --start "$START"
    [ -n "$END" ] && set -- "$@" --end "$END"
    "$BLENDER" --factory-startup --background --offline-mode --python-exit-code 1 \
        -t "$THREADS" "$MASTER" --python "$HERE/popping_check.py" -- "$@"
fi

if [ "$RUN_SEATED" -eq 1 ]; then
    set -- --out "$CHECKS_DIR/seated-$VARIANT.json"
    [ -n "$FRAME" ] && set -- "$@" --frames "$FRAME"
    "$BLENDER" --factory-startup --background --offline-mode --python-exit-code 1 \
        -t "$THREADS" "$MASTER" --python "$HERE/seated_check.py" -- "$@"
fi

if [ "$RUN_PEOPLE" -eq 1 ]; then
    LOOK_OUT="$CHECKS_DIR/look-$VARIANT.json"
    set -- --out "$CHECKS_DIR/moves-$VARIANT.json" --look-out "$LOOK_OUT" --floor-z "$FLOOR_Z"
    [ -n "$START" ] && set -- "$@" --start "$START"
    [ -n "$END" ] && set -- "$@" --end "$END"
    "$BLENDER" --factory-startup --background --offline-mode --python-exit-code 1 \
        -t "$THREADS" "$MASTER" --python "$HERE/people_moves_check.py" -- "$@"

    set -- --out "$CHECKS_DIR/people-solid-$VARIANT.json" --step "$STEP"
    [ -n "$START" ] && set -- "$@" --start "$START"
    [ -n "$END" ] && set -- "$@" --end "$END"
    [ -n "$IGNORE" ] && set -- "$@" --ignore "$IGNORE"
    "$BLENDER" --factory-startup --background --offline-mode --python-exit-code 1 \
        -t "$THREADS" "$MASTER" --python "$HERE/people_touch_check.py" -- "$@"

    "$BLENDER" --factory-startup --background --offline-mode --python-exit-code 1 \
        -t "$THREADS" "$MASTER" --python "$HERE/people_cloth_check.py" -- \
        --look-json "$LOOK_OUT" --out "$CHECKS_DIR/cloth-$VARIANT.json"
fi

if [ "$RUN_GATE" -eq 1 ]; then
    set -- "$MASTER" "$VARIANT"
    [ -n "$CAPABILITIES" ] && set -- "$@" --capabilities "$CAPABILITIES"
    [ -n "$ALLOWED" ] && set -- "$@" --allowed "$ALLOWED"
    BLENDER="$BLENDER" sh "$HERE/gate.sh" "$@"
fi

ELAPSED=$(( $(date +%s) - T0 ))
echo "check $MASTER $VARIANT: ${ELAPSED}s ($SOLID_OUT, $TOUCH_OUT)"
