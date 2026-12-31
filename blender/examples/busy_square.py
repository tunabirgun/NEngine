# SPDX-License-Identifier: GPL-3.0-or-later
"""Plan 30 people in Blender's Text Editor. Put solids on the ground at z = 0."""
import bpy
import numpy as np

from bl_ext.user_default.nengine.solver.movement import Gesture
from bl_ext.user_default.nengine.solver.traffic import Pace, Traffic

rng = np.random.default_rng(7)
square = Traffic.from_scene(bpy.context.evaluated_depsgraph_get(), floor=.15)
people, refused = {}, {}
for i in range(30):
    name = f'person {i}'
    for attempt in range(25):
        pace = Pace(age=int(rng.choice((9, 24, 38, 55, 72))), hurry=rng.uniform(-.4, .5), seed=i)
        try:
            if i < 10:
                people[name] = square.still(name, rng.uniform(-6, 6, 2), yaw=rng.uniform(-3, 3), duration=40., pace=pace)
            else:
                a, b = rng.uniform(-6, 6, 2)
                start, goal = ((a, -9.), (b, 9.)) if rng.random() < .5 else ((-9., a), (9., b))
                # Show walkers only during the interval recorded in square.tracks[name].
                people[name] = square.walk(name, start, goal, at=rng.uniform(0, 20), pace=pace,
                                           wait=6., appear=True, linger=.5)
            break
        except ValueError as reason:
            refused[name] = str(reason)
if 'person 0' in people:
    people['person 0'] = Gesture(people['person 0'], 'R', 'phone', 5., 15.)
    people['person 0'].check()
print(len(people), 'plans for bake_gnm_body. Unplaced', {k: v for k, v in refused.items() if k not in people})
