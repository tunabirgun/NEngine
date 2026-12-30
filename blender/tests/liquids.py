# SPDX-License-Identifier: GPL-3.0-or-later
"""Check native waves, drink geometry, sip accounting and shuffled playback after installation."""
import bmesh
import bpy
import numpy as np

from nengine import api
from nengine.engine.kinematics.fluid_dynamics import VESSEL_PROFILES
from nengine.scene.drinks import DRINKS
from nengine.ui.activities import DRINK_ITEMS

scene = bpy.context.scene
scene.render.fps, scene.render.fps_base = 10, 1.
capacity = VESSEL_PROFILES.tumbler.capacityMl


def evaluated(obj, frame):
    scene.frame_set(frame)
    live = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
    points = np.array([v.co[:] for v in live.data.vertices])
    assert np.isfinite(points).all()
    return live, points


ocean = api.bake_sea(start=3, seconds=2, resolution=48, seed=4)
harbour = api.bake_sea(preset='harbour', start=3, seconds=2, resolution=48, seed=4)
assert ocean.data.shape_keys.animation_data.action
assert 2 < len(ocean.data.shape_keys.key_blocks) <= 17
first = evaluated(ocean, 3)[1]
middle = evaluated(ocean, 12)[1]
assert np.ptp(first[:, 2]) > .4
assert np.std(middle[:, 2]) > 2 * np.std(evaluated(harbour, 12)[1][:, 2])
assert np.max(np.abs(first[:, 2] - middle[:, 2])) > .1
assert np.max(np.abs(first[:, :2] - middle[:, :2])) > .05
assert np.array_equal(evaluated(ocean, 3)[1], first)
assert np.array_equal(evaluated(ocean, 12)[1], middle)
shore = api.bake_sea(start=3, seconds=2, resolution=48, seed=4, shore_depth=.25, choppiness=0)
near = evaluated(shore, 12)[1]
assert np.allclose(near[:, :2], [v.co[:2] for v in shore.data.vertices])
assert np.max(abs(near[:49, 2])) <= .39 * .25 + 1e-6
assert np.allclose(near[-49:, 2], middle[-49:, 2], atol=1e-6)


def liquid_mesh(take):
    meshes = []
    take.root.traverse(lambda part, *_: meshes.append(part) if part.name.endswith('.liquid') else None)
    mesh, = meshes
    return mesh


colours = set()
for fluid in ('coffee', 'tea', 'liquor', 'beer'):
    key = 'sit_drink' if fluid == 'tea' else 'drink'
    take = api.activity(key, fluid=fluid, fill=.72, sips=3, sip_ml=38.)
    mesh = liquid_mesh(take)
    colours.add(tuple(mesh.material.color.toArray()))
    cycle = take.seconds / 3
    states = {}
    for u in (0., .57, 1., 1.57, 2., 3., 2.57, .57, 0.):
        result = take.evaluate(u * cycle)
        volume = result.fluidState.volumeMl
        if u.is_integer():
            assert abs(volume - (.72 * capacity - u * 38)) < 1e-6
        else:
            assert result.contacts.lipContact
            assert .72 * capacity - (int(u)+1) * 38 < volume < .72 * capacity - int(u) * 38
        snapshot = (volume, tuple(result.props.vessel.quat), bytes(mesh.geometry.attributes.position.array))
        assert snapshot == states.setdefault(u, snapshot)
    assert abs(states[2.57][1][0]) > abs(states[.57][1][0])
assert len(colours) == 4

# Bake the beer take every third frame. Each cycle spans 54 frames at 10 fps.
group = api.animate(take, start=1, step=3, location=(0, 0, 0))
beer, = [obj for obj in group.objects if 'ne_volume_ml' in obj]
head, = [obj for obj in group.objects if obj.name.startswith('Beer head')]
assert beer.data.shape_keys and head.data.shape_keys and beer.animation_data
gas, = [obj for obj in group.objects if obj.name.startswith('Beer bubbles')]
assert gas.data.shape_keys
first_gas = evaluated(gas, 1)[1]
assert not np.array_equal(first_gas, evaluated(gas, 31)[1])
assert np.array_equal(first_gas, evaluated(gas, 1)[1])
samples = {}
for frame in (1, 31, 55, 85, 109, 139, 163, 85, 1):
    live, points = evaluated(beer, frame)
    surface = bmesh.new()
    surface.from_mesh(live.data)
    assert all(edge.is_manifold for edge in surface.edges)
    actual = surface.calc_volume(signed=True) * 1e6
    surface.free()
    assert abs(actual - live['ne_volume_ml']) < .02, (frame, actual, live['ne_volume_ml'])
    if (frame - 1) % 54 == 0:
        assert abs(actual - (.72 * capacity - (frame - 1) / 54 * 38)) < .02
    else:
        # The ring and its centre share one world-space plane even as the glass tips.
        top = points[len(points)//2:]
        world_z = top @ np.array(live.matrix_world)[2, :3]
        assert np.ptp(top[:, 2]) > .01 and np.ptp(world_z) < .0002, (frame, np.ptp(world_z))
    assert np.array_equal(points, samples.setdefault(frame, points))
assert all(samples[a][-1, 2] > samples[b][-1, 2] for a, b in ((1, 55), (55, 109), (109, 163)))

empty = api.activity('drink', fluid='coffee', sips=5, fill=.20, sip_ml=35.)
assert abs(empty.seconds - 2 * cycle) < 1e-6
assert empty.evaluate(empty.seconds).fluidState.volumeMl == 0 and not liquid_mesh(empty).visible
assert empty.evaluate(0.).fluidState.fill == .20 and liquid_mesh(empty).visible
last_sip = api.animate(empty, start=1, first_second=cycle + 2.7, last_second=cycle + 3.7)
coffee, = [obj for obj in last_sip.objects if 'ne_volume_ml' in obj]
for frame, hidden in ((1, False), (11, True), (1, False)):
    scene.frame_set(frame)
    assert coffee.hide_render == coffee.hide_viewport == hidden
    assert (coffee['ne_volume_ml'] == 0) == hidden

full = api.activity('drink', fluid='water', fill=1.)
full.evaluate(0.)
geo = liquid_mesh(full).geometry
vertices = np.array(geo.attributes.position.array, dtype=float).reshape(-1, 3)
a, b, c = vertices[np.asarray(geo.index.array).reshape(-1, 3)].transpose(1, 0, 2)
assert abs(np.einsum('ij,ij->', a, np.cross(b, c)) * 1e6 / 6 - capacity) < .001

expected = set('''water coffee tea wine whiskey liquor vodka rum beer lager stout espresso
                  cappuccino latte hotChocolate matcha milk oatMilk orangeJuice appleJuice lemonade
                  smoothie milkshake ayran sparklingWater cola gingerAle champagne whiteWine roseWine
                  raki turkishCoffee cider'''.split())
assert set(DRINKS) == expected == {key for key, label, hint in DRINK_ITEMS}
assert [item[0] for item in DRINK_ITEMS[:5]] == ['water', 'coffee', 'tea', 'liquor', 'beer']
assert len({drink.color for drink in DRINKS.values()}) == len(expected)
assert DRINKS['water'].damping < DRINKS['cappuccino'].damping < DRINKS['smoothie'].damping
assert DRINKS['stout'].foam.depth > DRINKS['lager'].foam.depth
assert DRINKS['champagne'].gas.wander < DRINKS['sparklingWater'].gas.wander


def snapshot(mesh):
    return [(part.visible, bytes(part.geometry.attributes.position.array)) for part in [mesh, *mesh.children]]


# Compare each drink with the same volume override. Seek through empty and back to contact.
drained = {}
for key, drink in DRINKS.items():
    sample = api.activity('drink', fluid=key, fill=45 / capacity, sips=4, sip_ml=30)
    mesh = liquid_mesh(sample)
    assert sample.seconds == 2 * drink.seconds
    assert len(mesh.children) == bool(drink.foam) + bool(drink.gas)
    mid = .575 * drink.seconds
    result = sample.evaluate(mid)
    assert result.contacts.lipContact and result.fluidState.slosh.damping == drink.damping
    drained[key] = 45 - result.fluidState.volumeMl
    assert 0 < drained[key] < 30
    saved = snapshot(mesh)
    assert abs(sample.evaluate(drink.seconds).fluidState.volumeMl - 15) < 1e-6
    assert sample.evaluate(sample.seconds).fluidState.volumeMl == 0 and not mesh.visible
    assert not any(part.visible for part in mesh.children)
    sample.evaluate(mid)
    assert snapshot(mesh) == saved
    sample.evaluate(0)
    assert all(part.visible for part in mesh.children)
    if drink.gas:
        bubbles = mesh.children[-1]
        start = np.asarray(bubbles.geometry.attributes.position.array).reshape(-1, 3).copy()
        sample.evaluate(.01)
        raised = np.asarray(bubbles.geometry.attributes.position.array).reshape(-1, 3)
        assert np.median(raised[:, 1] - start[:, 1]) > 0
        assert raised[:, 1].min() >= VESSEL_PROFILES.tumbler.yMin - 1e-7
        assert raised[:, 1].max() < np.asarray(mesh.geometry.attributes.position.array)[-2]
assert drained['water'] > drained['smoothie'] > drained['milkshake']
assert DRINKS['water'].seconds < DRINKS['smoothie'].seconds < DRINKS['milkshake'].seconds
print('PASS waves, 33 drinks, sip timing, foam, bubbles, volume, tipped surface, empty glass and replay')
