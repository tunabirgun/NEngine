# SPDX-License-Identifier: GPL-3.0-or-later
"""Every movement of the Movement panel arrives on a person, planned and played in background processes."""
import tempfile
from pathlib import Path

import bpy
from nengine import keep
from nengine.engine import js
from nengine.scene import movements as M

# A frozen plan comes back equal, still frozen, and still holding itself.
plan = js.Obj(steps=js.freeze_data([1, [2, 3], js.Obj(a=4)], True))
list.append(plan.steps, plan)
path = Path(tempfile.mkdtemp(dir=bpy.app.tempdir))/'plan'
keep.Keeper().save(path, plan)
back = keep.load(path)
assert back.steps[:2] == [1, [2, 3]] and back.steps[2].a == 4 and back.steps[3] is back
for value in (back.steps, back.steps[1]):
    try:
        value.append(5)
    except js.JsTypeError:
        continue
    raise AssertionError('a frozen list came back open')

for key in M.MOVEMENTS:
    rig = M.add_person(bpy.context.scene.collection)
    job = M.Movement(rig, key, most=2)
    assert job.wait(), f'{key}: {job.error} {job.tail[-3:]}'
    action = job.finish()
    first, last = action.frame_range
    assert last > first and rig.animation_data.action == action, key
    print('MOVEMENT', key, int(last-first), 'pictures')
print('PASS person_movements', len(M.MOVEMENTS))
