#!/bin/sh
# SPDX-License-Identifier: MIT
# Each stage runs in Blender. Keep the output and the user profile together.
set -eu
cd "$(dirname "$0")/.."
B=${B:-blender}
out=${OUT:-"$PWD/out"}
mkdir -p "$out"
out=$(cd "$out" && pwd -P)
export BLENDER_USER_RESOURCES="$out/profile"
export PYTHONDONTWRITEBYTECODE=1

host() {
    "$B" --background --factory-startup --offline-mode --disable-autoexec -t 1 --python-exit-code 1 \
        --python-expr 'import sys; sys.dont_write_bytecode = True' "$@"
}

test_installed() {
    host --python tests/installed.py -- "$out" "$@"
}

case "${1:-}" in
    build)
        if test -e "$out/nengine.zip" || test -e "$out/body.json"; then
            echo 'Choose a fresh output directory with OUT.' >&2
            exit 1
        fi
        host --python tests/abilities.py
        host --python tests/solver.py -- "$out" body
        host --python tools/package.py -- "$out"
        host --command extension validate "$out/nengine.zip"
        ;;
    install) host --python tests/install.py -- "$out" ;;
    liquids)
        test_installed liquids
        test_installed night_sea
        test_installed sea_spectrum
        test_installed sea_contact
        test_installed scene_wind
        ;;
    drinkware) test_installed drinkware ;;
    replay)
        export BLENDER_USER_RESOURCES="$out/clean-replay"
        host "$out/walk.blend" --python tests/playback.py -- "$out" replay
        ;;
    solver) host --python tests/solver.py -- "$out" ;;
    grips)
        host --python tests/grips.py
        host --python tests/grasp_profiles.py
        host --python tests/dcgrasp.py
        host --python tests/winter_wear.py
        ;;
    api)
        host --python tests/package_api.py -- "$out/api"
        test_installed lamp_lumens
        test_installed posture_idle
        test_installed washing
        test_installed pet_eating
        test_installed scene_contacts
        test_installed preflight
        ;;
    look) host --python tests/render_look.py ;;
    speed) host --python tests/render_speed.py -- "$out/speed" ;;
    interface)
        host --python tests/studio_smoke.py -- "$out"
        host --python tests/starters.py -- installed
        host --python tests/activity_append.py -- "$out"
        test_installed object_material_integration "$out"
        ;;
    edits) host --python tests/user_work.py -- "$out" ;;
    motion)
        for probe in walk_clean overlap_faults contact_support continuity_loop incremental_multi incomplete_guards; do
            test_installed motion_checks "$out/checks" "$probe"
        done
        test_installed motion_panels
        test_installed instances "$out"
        test_installed motion_support "$out"
        test_installed motion_sweeps
        test_installed motion_edges "$out"
        test_installed natural_pose
        test_installed natural_walk
        test_installed motion_crowd
        test_installed planned_motion
        test_installed shared_helpers
        ;;
    workers) B=$B "${PYTHON:-python3}" tests/crew.py --installed ;;
    compare) test_installed motion_checks "$out/checks" compare ;;
    terrain)
        for probe in terrain curves; do
            host "$out/walk.blend" --python tests/installed.py -- "$out" "$probe" "$out/$probe"
        done
        ;;
    dressed|plait)
        variant=plait
        if test "$1" = dressed; then
            test_installed seated_cloth
            test_installed hem
            variant=build
        fi
        test_installed engine_walk "$out/$1" "$variant"
        export BLENDER_USER_RESOURCES="$out/clean-$1"
        for path in straight curve slope; do
            host "$out/$1/engine_walk_$path.blend" --python tests/engine_walk.py -- "$out/$1" check "$path"
        done
        ;;
    actions)
        test_installed native_take "$out/take"
        test_installed retarget "$out/retarget"
        test_installed activities "$out/activities" bake
        test_installed person_movements
        ;;
    models) host --python tests/catalogue_in_blender.py -- "$out/catalogue.jsonl" ;;
    library)
        library=${2:?Pass the directory containing motions.json and gnm_body.npz}
        for probe in motion_library captures sequence library_movements motion_samples; do
            test_installed "$probe" "$library"
        done
        for probe in gnm headwear garment gnm_shoes body_bags wardrobe street_actor dressing trousers_over_shoes person_grip hand_holds holding_ways natural_walk motion_repairs; do
            test_installed "$probe" "$library/gnm_body.npz"
        done
        ;;
    street)
        for probe in snow shelters pointing diorama acting winter_wear spatial_audio staging street_actor; do
            test_installed "$probe"
        done
        ;;
    media)
        test_installed output_test "$out/media"
        test_installed film "$out"
        test_installed soundtrack "$out"
        host --python tests/finish_controls.py -- "$out"
        test_installed native_audio "$out/soundtrack/60_12/replaced.mp4"
        test_installed export_files "$out/files"
        test_installed keep_local "$out/keep"
        ;;
    *)
        echo 'Choose build, install, liquids, drinkware, replay, solver, grips, api, look, speed, interface, edits, motion, workers, compare, terrain, dressed, plait, actions, models, library, street or media.' >&2
        exit 2
        ;;
esac
