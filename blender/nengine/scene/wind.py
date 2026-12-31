# SPDX-License-Identifier: GPL-3.0-or-later
"""Blender coordinates and frame times for the engine's surface-layer wind and gust fronts."""
from math import isfinite, tau

import bpy
import numpy as np

from ..engine.js import Obj
from ..engine.kinematics.fire_plume import plumeHeight, plumeRadius
from ..engine.kinematics.wind_field import createDriftTable, createWindField
from ..library import motion, shading
from ..library.nodes import Graph
from .made import fingerprint, made
from .rig import C, material, object_in
from .take import _curve


class Wind:
    """One createWindField per shot. Speed at 10 m, heading from -Y toward +X.

    Front dictionaries give at (seconds from scene start), duration and strength.
    Use field directly with engine solvers in Y-up metres and seconds.
    """
    def __init__(self, speed, toward, *, seed=1, gustiness=1., roughness='grass',
                 fronts='seeded', ground=0., hour=None, scene=None):
        scene = scene or bpy.context.scene
        self.start, self.fps = scene.frame_start, scene.render.fps / scene.render.fps_base
        if not isfinite(ground) or (fronts != 'seeded' and not isinstance(fronts, (list, tuple))):
            raise ValueError('Give finite ground Z and seeded fronts or a list of front dictionaries')
        self.ground = ground
        options = dict(speed=speed, toward=toward, seed=seed, gustiness=gustiness, roughness=roughness)
        authored = fronts if fronts == 'seeded' else [Obj(**f) for f in fronts]
        self.field = createWindField(Obj(**options, fronts=authored))
        settings = [float(getattr(self.field, name)) for name in options]
        self.sources = dict(wind=fingerprint((settings, fronts, float(ground), self.start, self.fps)))
        if hour is not None:
            self.sources['hour'] = hour
        self.direction = C @ self.field.heading(0.)

    def seconds(self, frame):
        return (frame - self.start) / self.fps

    def velocity(self, place, frame):
        """Velocity at Blender world XYZ, in m/s."""
        x, y, z = place
        if not all(map(isfinite, (x, y, z, frame))):
            raise ValueError('Give finite XYZ and frame')
        w = self.field.sample(x, z - self.ground, -y, self.seconds(frame))
        return np.array((w.x, -w.z, 0.))

    def frames(self, start, seconds):
        first = self.start if start is None else start
        if not isfinite(first) or int(first) != first or not 0 < seconds * self.fps <= 100000:
            raise ValueError('Give an integer start and positive duration up to 100000 frames')
        return int(first) + np.arange(int(np.ceil(seconds * self.fps)) + 1)


def _mark(obj, wind, points=()):
    """Name the wind, and the vertices at the fixed and the free end, for the check before a render."""
    scene = made(bpy.context.scene, 'scene', content='', **wind.sources)  # Parts from an older wind no longer match it.
    for node in (scene, obj):
        node['nengine_wind'] = wind.direction[:2].tolist()
    if len(points):
        obj['nengine_wind_points'] = [int(i) for i in points]


# Natural frequency (Hz), swing and flutter (metres at 5 m/s).
_RESPONSE = {'tree': (.42, .09, .035), 'awning': (1.5, .025, .025), 'flag': (1., .08, .11),
             'washing': (.59, .09, .013), 'hair': (1.8, .025, .01)}


def blow(obj, wind, weights, *, kind='flag', start=None, seconds=8., amount=1., axis=None, moving=False):
    """Bend an existing mesh. Give each vertex a freedom from 0 (pinned) to 1 (tip).

    Flags fly downwind, awnings flap vertically. An optional world axis confines
    movement to a plane's normal. Use moving for hair carried by an animated head.
    """
    frames = wind.frames(start, seconds)
    if kind not in _RESPONSE:
        raise ValueError(f'Choose a wind response from {tuple(_RESPONSE)}')
    freq, swing, flap = _RESPONSE[kind]
    free = np.asarray(weights, float)
    if (obj.type != 'MESH' or obj.data.users != 1 or free.shape != (len(obj.data.vertices),)
            or not np.all((free >= 0.) & (free <= 1.)) or not free.any() or not isfinite(amount) or amount < 0):
        raise ValueError('Give a single-user mesh, one weight in [0, 1] per vertex and a nonnegative amount')
    if axis is not None:
        axis = np.asarray(axis, float)
        if axis.shape != (3,) or not np.isfinite(axis).all() or not np.linalg.norm(axis):
            raise ValueError('Give a nonzero world axis')
        axis = axis / np.linalg.norm(axis)
    keys = obj.data.shape_keys
    if keys and (not keys.use_relative or 'Wind X' in keys.key_blocks):
        raise ValueError('Use relative shape keys and apply wind only once')
    points = np.empty((len(free), 3), 'f4')
    obj.data.vertices.foreach_get('co', points.ravel())
    anchor = np.average(points, axis=0, weights=free)
    scene = bpy.context.scene
    saved = scene.frame_current, scene.frame_subframe
    bpy.context.view_layer.update()
    heading = wind.direction
    side = np.array((-heading[1], heading[0], 0.))
    ripple = axis if axis is not None else (0., 0., 1.) if kind == 'awning' else side
    # The front travels between anchors at wind speed. The bend then travels
    # through each flexible surface at half the mean wind speed.
    k = tau * (2. * freq) / max(.5, .5 * wind.field.speed)
    values = []
    world = np.array(obj.matrix_world)
    try:
        for frame in frames:
            if moving:
                scene.frame_set(int(frame))
                world = np.array(obj.matrix_world)
            if frame == frames[0]:
                phase = k * ((points - anchor) @ world[:3, :3].T @ heading)
            x, y, z = world[:3, :3] @ anchor + world[:3, 3]
            t = wind.seconds(frame)
            w = wind.field.sample(x, z - wind.ground, -y, t)
            sway = wind.field.respond(x, z - wind.ground, -y, t, freq, .18)
            push = heading * max(0., wind.field.mean(z - wind.ground) + sway) - side * w.across
            if axis is not None:
                push = axis * (push @ axis)
            shift = np.linalg.solve(world[:3, :3], push) * swing * amount / 5.
            strength = min(2., w.speed / 5.) * flap * amount
            turn = tau * 2. * freq * (t - wind.field.arrival(x, -y))
            # Keep the flutter axis in world space when a parent turns.
            amplitude = strength * np.linalg.solve(world[:3, :3], ripple)
            values.append((*shift, *(amplitude * np.cos(turn)), *(-amplitude * np.sin(turn))))
    finally:
        if moving:
            scene.frame_set(saved[0], subframe=saved[1])
    if not keys:
        obj.shape_key_add(name='Basis', from_mix=False)
    modes = (('Wind', 1.), ('Wind wave', np.sin(phase)), ('Wind wave later', np.cos(phase)))
    for i, series in enumerate(np.array(values).T):
        if i and not np.any(abs(series) > 1e-9):
            continue
        name, mode = modes[i // 3]
        key = obj.shape_key_add(name=name + ' ' + 'XYZ'[i % 3], from_mix=False)
        key.slider_min, key.slider_max = -10., 10.
        shifted = points.copy()
        shifted[:, i % 3] += free * mode
        key.data.foreach_set('co', shifted.ravel())
        _curve(obj.data.shape_keys, key.path_from_id('value'), frames, series)
    _mark(obj, wind, (free.argmin(), free.argmax()) if kind == 'flag' else ())
    return made(obj, kind, **wind.sources)


def hem_air(wind, *, start=None, step=1., mass=.34, limit=5.):
    """Relative normal drag for solver.hem.swing(air=...). Y-up world metres,
    step in frames per solver sample, mass in kg/m², acceleration limit in m/s².
    """
    if not all(isfinite(x) and x > 0 for x in (step, mass, limit)):
        raise ValueError('Step, cloth mass and acceleration limit must be positive')
    first = wind.start if start is None else start

    def air(i, x, v):
        place = C @ x.mean((0, 1))
        relative = C.T @ wind.velocity(place, first + i * step) - v
        radial = x - x.mean(0, keepdims=True)
        radial[..., 1] = 0.
        normal = radial / np.maximum(np.linalg.norm(radial, axis=-1, keepdims=True), 1e-8)
        speed = (relative * normal).sum(-1, keepdims=True)
        pressure = .5 * 1.2 * np.where(speed > 0, .45, .8) * abs(speed) * speed
        return limit * np.tanh(pressure / (limit * mass)) * normal

    return air


def drift_leaf(obj, wind, *, start=None, seconds=8., threshold=1., height=.25,
               ground=None, blocked=None):
    """Bake a loose leaf sliding, hopping and catching on obstacles.

    ground(x,y) returns support Z. blocked(x,y,frame) stops the leaf at its last clear place.
    Use an unparented leaf with its origin at the contact point.
    """
    if (obj.parent or obj.animation_data or not isfinite(threshold) or threshold < 0
            or not isfinite(height) or height <= 0):
        raise ValueError('Give an unanimated, unparented leaf, positive sample height and nonnegative threshold')
    frames = wind.frames(start, seconds)
    x, y, z = obj.location
    p, v = np.array((x, y)), np.zeros(2)
    path, distance, caught = [], 0., False
    for frame in frames:
        speed = np.linalg.norm(v)
        lift = min(.05, .04 * speed) * abs(np.sin(8. * distance))
        path.append((*p, (ground(*p) if ground else z) + lift, obj.rotation_euler.z + 3. * distance))
        if caught or frame == frames[-1]:
            continue
        u = wind.velocity((*p, path[-1][2] + height), frame)[:2]
        target = .42 * u * max(0., 1. - threshold / max(1e-8, np.linalg.norm(u)))
        v += (target - v) * (1. - np.exp(-1. / (.2 * wind.fps)))
        nxt = p + v / wind.fps
        if blocked and blocked(*nxt, frame + 1):
            caught, v = True, np.zeros(2)
        else:
            distance += np.linalg.norm(nxt - p)
            p = nxt
    for i, series in enumerate(np.array(path).T):
        _curve(obj, 'location' if i < 3 else 'rotation_euler', frames, series, min(i, 2))
    _mark(obj, wind)
    return made(obj, 'leaf', **wind.sources)


def plume(wind, origin, *, seconds=8., life=3., heat_kw=12., hold=2., steam=False,
          count=48, volume=False, collection=None):
    """Smoke or steam carried from a fixed source. Uses the engine's Briggs plume
    rise, drift integrals and native puff playback. Hold > 1 limits the direction
    to asin(1 / hold) from downwind without changing the distance travelled.
    """
    scene = bpy.context.scene
    frames = wind.frames(None, seconds)
    if (len(origin) != 3 or not all(map(isfinite, (*origin, life, heat_kw, hold)))
            or heat_kw <= 0. or not 0 < life <= 120 or hold <= 1 or not isinstance(count, int)
            or not 2 <= count <= 1024 or len(frames) * 3 > 16384 or scene.frame_start != wind.start):
        raise ValueError('Check source, lifetime, heat, hold > 1, puff count, texture size and scene start')
    x, y, z = origin
    height = max(.1, z - wind.ground + 1.)
    speed = wind.field.mean(height)
    drift = createDriftTable(wind.field, Obj(height=height, back=life, ahead=0., x=x, z=-y))
    ages = np.linspace(0., life, count)
    rise = np.array([plumeHeight(a, heat_kw, speed) for a in ages])
    radius = np.array([plumeRadius(h, heat_kw, speed) for h in rise])
    # Each slot represents a fixed age. Nothing teleports to the grate at a subframe.
    samples = np.zeros((len(frames), count, 3, 4), 'f4')
    samples[:, :, 0, 2] = rise
    samples[:, :, 1, 2] = 1.
    samples[:, :, 2, :3] = (.78, .82, .88) if steam else (.19, .18, .17)
    for row, frame in zip(samples, frames):
        now = wind.seconds(frame)
        drift.load(now)
        xy = np.array([drift.leaving(now - a, now, [0., 0.]) for a in ages]) * (1., -1.)
        distance = np.linalg.norm(xy, axis=1, keepdims=True)
        direction = xy / np.maximum(distance, 1e-9) + hold * wind.direction[:2]
        row[:, 0, :2] = direction * distance / np.linalg.norm(direction, axis=1, keepdims=True)
        born = now - ages
        puff = .8 + .2 * np.sin(4. * born + np.sin(7. * born))
        row[:, 0, 3] = .35 * puff * (1. - ages / life) ** 2
        row[:, 1, 3] = radius * puff
        row[:, 2, 3] = born + wind.field.seed % 31
    name, kind = ('Steam', 'vapor') if steam else ('Smoke', 'puff')
    mesh = bpy.data.meshes.new(name)
    corners = [(-1., 0., -1.), (1., 0., -1.), (1., 0., 1.), (-1., 0., 1.)]
    mesh.from_pydata(corners * count, [], np.arange(4 * count).reshape(-1, 4).tolist())
    uv = np.tile([(0., 0.), (1., 0.), (1., 1.), (0., 1.)], (count, 1))
    mesh.uv_layers.new().uv.foreach_set('vector', uv.astype('f4').ravel())
    mat = material(name, (.5, .5, .5), .8)
    shading.marks(Graph(mat.node_tree), mat, mat.node_tree.nodes['Principled BSDF'], kind, 1.)
    mesh.materials.append(mat)
    obj = object_in(collection or scene.collection, name, mesh)
    obj.location = origin
    motion.field(obj, dict(kind=kind, count=count, frames=len(frames), loop=False), samples, 1.)
    obj.modifiers[-1].node_group.nodes['Smoke volume'].inputs[0].default_value = volume
    _mark(obj, wind, (*range(4), *range(4*count-4, 4*count)))
    return made(obj, name.lower(), content=(tuple(origin), heat_kw, life, hold, count, seconds, volume),
                **wind.sources)
