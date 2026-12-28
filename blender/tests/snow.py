# SPDX-License-Identifier: MIT
"""Run with Blender in background mode, or Python with NumPy for the solver."""
from pathlib import Path
import sys

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nengine.solver.snow import settle_snow, sky_exposure, snowfall

bed = np.zeros((9, 13))
pitch = (.08, .12)
assert np.all(sky_exposure(bed, pitch) == 1.)
bed[:, 2] = 3.
light = sky_exposure(bed, pitch, wind=(.15, 0.))
assert np.all(light[:, 2] == 1)
assert 0 < light[4, 3] < light[4, 1]
drift = np.zeros_like(bed)
drift[4, 2] = .5
drift[2, 9] = .4
result = settle_snow(bed, drift, pitch, iterations=80)
assert result.min() >= 0 and result[4, 2] < .001 and result[4, 3] > 0
np.testing.assert_allclose(result.sum(), drift.sum(), atol=1e-12)
assert drift[4, 2] == .5
flat = np.ones_like(bed) * .1
np.testing.assert_array_equal(settle_snow(bed*0, flat, pitch), flat)

box = ((-2, -1, 0), (2, 1, 4))
def receiver(x, y, t):
    return np.where(x > .1*t, 2., .12)

paths = snowfall(box, 4, 30, seed=42, surface=receiver)
first = paths.sample(.73)
assert len(first[0]) > 0
for sec in np.linspace(0., 4., 121):
    ids, (x, y, z) = paths.sample(sec)[0], paths.sample(sec)[1].T
    assert np.all(z >= receiver(x, y, sec))
    assert np.all(sec < paths.end[ids])
for a, b in zip(first, paths.sample(.73)):
    np.testing.assert_array_equal(a, b)
for a, b in zip(first, snowfall(box, 4, 30, seed=42, surface=receiver).sample(.73)):
    np.testing.assert_array_equal(a, b)
for call in (lambda: settle_snow(bed, -.1, pitch), lambda: sky_exposure(bed, 0),
             lambda: snowfall(box, 4, 0), lambda: snowfall(box, 4, 1, kind="missing"),
             lambda: snowfall(box, 4, 1, surface=lambda x,y,t: np.nan)):
    with np.testing.assert_raises(ValueError):
        call()
print('PASS snow exposure, conservation, first contact, arbitrary seeks and input checks')

if 'bpy' in sys.modules:
    import bpy
    from nengine import api
    scene = bpy.context.scene
    scene.frame_start = 11
    scene.render.fps = 60
    obj = api.bake_snowfall(paths, scene=scene)
    assert obj.modifiers[0].type == 'NODES'
    for f in (60, 190, 11, 60):
        scene.frame_set(f)
        deps = bpy.context.evaluated_depsgraph_get()
        instances = [tuple(i.matrix_world.translation) for i in deps.object_instances
                     if i.is_instance and i.parent and i.parent.original == obj]
        expected = paths.sample((f-scene.frame_start)/scene.render.fps)[1]
        np.testing.assert_allclose(np.sort(np.asarray(instances), axis=0),
                                   np.sort(expected, axis=0), atol=2e-5)
    print('PASS baked snow follows the solver at a non-default frame origin')
