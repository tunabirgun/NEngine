# SPDX-License-Identifier: GPL-3.0-or-later
"""Directional sea components, surface contact, foam, night streaks and glints."""
import json
from math import atan2, ceil, cos, isfinite, radians, sin, tan, tau

import bpy
from mathutils import Vector
from mathutils.geometry import barycentric_transform
import numpy as np

from ..engine.js import Obj
from ..engine.kinematics.water_waves import breakingHeight, groupSpeed, seaComponents, waveOmega, wavenumberFor
from ..library.nodes import Graph, drive
from .made import fingerprint, made
from .rig import material, object_in
from .take import _curve
from .wind import Wind


# Match the wind and crossing swell in src/kinematics/sea_field.js.
_PRESETS = {
    'harbour': (3.4, 38, 8500, 4, .85, .085, 5.8, 12),
    'ocean': (8.5, 32, 32000, 16, 1.28, .68, 15, -12),
}


def _water(name, height):
    mat = material(name, (.016, .103, .123), .19)
    nodes, link = mat.node_tree.nodes, mat.node_tree.links.new
    bsdf = nodes.get('Principled BSDF')
    bsdf.inputs['IOR'].default_value = 1.333
    # Object coordinates follow the deformed mesh, even when the patch is moved.
    coords = nodes.new('ShaderNodeTexCoord')
    xyz = nodes.new('ShaderNodeSeparateXYZ')
    level = nodes.new('ShaderNodeMapRange')
    colour = nodes.new('ShaderNodeValToRGB')
    level.inputs['From Min'].default_value = -height
    level.inputs['From Max'].default_value = height
    ramp = colour.color_ramp
    ramp.elements[0].color = (.008, .042, .061, 1)
    ramp.elements[1].color = (.31, .52, .49, 1)
    ramp.elements.new(.72).color = (.026, .16, .17, 1)
    link(coords.outputs['Object'], xyz.inputs[0])
    link(xyz.outputs['Z'], level.inputs[0])
    link(level.outputs[0], colour.inputs[0])
    link(colour.outputs[0], bsdf.inputs['Base Color'])
    noise = nodes.new('ShaderNodeTexNoise')
    bump = nodes.new('ShaderNodeBump')
    noise.inputs['Scale'].default_value = 5
    bump.inputs['Strength'].default_value = .21
    bump.inputs['Distance'].default_value = .012
    link(coords.outputs['Object'], noise.inputs['Vector'])
    link(noise.outputs['Fac'], bump.inputs['Height'])
    link(bump.outputs['Normal'], bsdf.inputs['Normal'])
    coords.location, xyz.location, level.location = (-1110, 300), (-900, 300), (-700, 300)
    colour.location, noise.location, bump.location = (-470, 300), (-700, -60), (-430, -60)
    return mat


def _profiles(waves, y, offshore, near, chop):
    """Keep frequency and alongshore wavenumber fixed as the bottom rises toward -Y."""
    depths = np.linspace(near, offshore, len(y))
    dy = y[1] - y[0]
    rows = []
    for wave in waves:
        kx = wave.k * sin(wave.heading)
        ky = -wave.k * cos(wave.heading)
        if near == offshore:
            k = np.full_like(y, wave.k)
            amplitude = np.full_like(y, wave.amplitude)
            phase = ky * y + wave.phase
        else:
            k = np.array([wavenumberFor(wave.omega, float(h)) for h in depths])
            cross = np.copysign(np.sqrt(np.maximum(0., k*k - kx*kx)), ky)
            phase = np.full_like(y, ky * y[-1] + wave.phase)
            phase[:-1] -= np.cumsum((.5 * dy * (cross[:-1] + cross[1:]))[::-1])[::-1]
            ky = cross
            speed = groupSpeed(wave.k, offshore)
            amplitude = np.array([min(wave.amplitude * (speed / groupSpeed(q, h))**.5,
                                      .5 * breakingHeight(q, h))
                                  for q, h in zip(k.tolist(), depths.tolist())])
        rows.append((kx, ky, k, amplitude, phase))
    # Bound both crest steepness and the change in horizontal excursion between rows.
    gain = np.minimum(1., .39 * depths / sum(row[3] for row in rows))
    strain = np.zeros(len(y) - 1)
    profiles = []
    for kx, ky, k, amplitude, phase in rows:
        amplitude *= gain
        dx, dy_wave = kx / k, ky / k
        strain += np.maximum(k[1:], k[:-1]) * np.maximum(amplitude[1:], amplitude[:-1])
        strain += np.hypot(np.diff(dx * amplitude), np.diff(dy_wave * amplitude)) / dy
        profiles.append((kx, dx, dy_wave, amplitude, phase))
    return profiles, min(chop, .75 / strain.max())


def _grid(name, x, y):
    nx = x.shape[1]
    idx = np.arange(x.size).reshape(x.shape)[:-1, :-1].ravel()
    faces = np.column_stack((idx, idx+1, idx+nx+1, idx+nx))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(np.column_stack((x.ravel(), y.ravel(), np.zeros(x.size))).tolist(), [], faces.tolist())
    mesh.shade_smooth()
    return mesh


def bake_sea(*, preset='ocean', width=24., length=18., resolution=96, seconds=8.,
             wind=None, toward=None, depth=None, shore_depth=None, choppiness=None, seed=1,
             scene=None, collection=None, location=None, start=None, patches=(),
             spectrum=None, fetch=None, swell=None, hour=None, walls=(), hulls=(), tile_size=256,
             fine=None, reflection=0., current=None, slicks=0.):
    """Key a Z-up patch in metres. Headings run from local -Y toward +X in degrees.

    wind accepts m/s or the shot's Wind. Set spectrum='jonswap' for fetch-limited
    energy and filtered short waves. Fetch is metres, swell is (height, length,
    heading) or False for wind alone. Walls are (object, length), hulls are
    (object, length, beam, speed[, windbreak height]). Both face -Y. The spectral
    grid grades out from fine=(local centre X, Y, width, length) in metres.
    Reflection is the fraction of amplitude returned by the walls' local X axes.
    Current is local XY in m/s, by default 2% of wind speed up to .12 m/s.
    Set slicks from 0 to 1 for drifting bands of smoother water.
    """
    if preset not in _PRESETS:
        raise ValueError('Choose ocean or harbour')
    speed, heading, reach, bottom, chop, height, wavelength, angle = _PRESETS[preset]
    fetch = reach if fetch is None else fetch
    sources = {} if hour is None else dict(hour=hour)
    field = wind if isinstance(wind, Wind) else None
    if field:
        if toward is not None or ('hour' in wind.sources and hour not in (None, wind.sources['hour'])):
            raise ValueError('Use the heading and hour of the shared wind')
        sources.update(wind.sources)
        start = wind.start if start is None else start
        wind, toward = wind.field.speed, wind.field.toward
    speed = speed if wind is None else wind
    heading = heading if toward is None else toward
    bottom = bottom if depth is None else depth
    near = bottom if shore_depth is None else shore_depth
    chop = chop if choppiness is None else choppiness
    scene = scene or bpy.context.scene
    start = scene.frame_current if start is None else start
    fps = scene.render.fps / scene.render.fps_base
    if field and fps != field.fps:
        raise ValueError('Use the frame rate of the shared wind')
    if (not all(map(isfinite, (width, length, seconds, bottom, chop, heading, speed, start)))
            or min(width, length) < .1 or not .02 <= near <= bottom or not 0 <= speed <= 40
            or not 0 <= chop <= 3 or not 0 < seconds * fps <= 100000
            or not isinstance(resolution, int) or not 8 <= resolution <= 384
            or not isinstance(seed, int) or not -2**31 <= seed < 2**31):
        raise ValueError('Check sea dimensions, duration, resolution, wind, depth, choppiness and seed')
    if spectrum not in (None, 'jonswap') or not isfinite(fetch) or fetch < 1:
        raise ValueError('Use the preset spectrum or jonswap and fetch of at least one metre')
    if swell is not None and swell is not False:
        height, wavelength, angle = swell
        if not all(map(isfinite, swell)) or height < 0 or wavelength < .05:
            raise ValueError('Check swell height, wavelength and heading')
    swell = None if swell is False else Obj(height=min(height, .5 * bottom), wavelength=wavelength, toward=angle)
    walls, hulls = tuple(walls), tuple(hulls)
    reflections, lee = [], [h for h in hulls if len(h) == 5]
    if not spectrum and (fine is not None or reflection or current is not None or slicks or lee):
        raise ValueError('The fine grid, reflections, current, slicks and shelter require jonswap')
    if spectrum:
        from .waves import filter_slopes
        if not isinstance(tile_size, int) or not 192 <= tile_size <= 512 or resolution < 16:
            raise ValueError('Use at least 16 grid cells and 192 to 512 samples per tile')
        if swell and swell.height and not 1.9 <= swell.wavelength <= 60.:
            raise ValueError('Give a swell wavelength from 1.9 to 60 metres')
        if (fine is not None and len(fine) != 4) or not 0 <= slicks <= 1:
            raise ValueError('Give fine=(x, y, width, length) and slicks between zero and one')
        if any(len(h) not in (4,5) or (len(h) == 5 and not 0 < h[4] < float('inf')) for h in hulls):
            raise ValueError('Give a hull, length, beam, speed and optional positive windbreak height')
        if not 0 <= reflection <= 1 or (reflection and (not walls or any(not 0 < d < float('inf') for _, d in walls))):
            raise ValueError('Reflection needs walls and an amplitude between zero and one')
        if reflection:
            bpy.context.view_layer.update()
            total = sum(span for _, span in walls)
            for wall, span in walls:
                axis = wall.matrix_world.col[0]
                reflections.append((atan2(axis.y, axis.x), reflection**2*span/total))
        if current is None:
            drift = min(.12, .02*speed)
            current = (drift*sin(radians(heading)), -drift*cos(radians(heading)))
        if len(current) != 2 or not all(map(isfinite, current)):
            raise ValueError('Give a finite XY current in metres per second')
        params = (speed, heading, fetch, bottom, swell, seed)
        waves = []
    else:
        waves = seaComponents(Obj(speed=speed, toward=heading, depth=bottom, fetch=fetch, seed=seed,
                                  patch=min(width, length), count=8, swell=swell))
    # Suppress undersampled wind chop. Limit the sum of Gerstner steepnesses
    # to prevent horizontal folding (Finch, GPU Gems, chapter 1).
    cell = max(width, length) / resolution
    waves = [w for w in waves if w.amplitude and tau / w.k >= 3 * cell]
    if not waves and not spectrum:
        raise ValueError('Increase resolution or reduce the size of the patch to resolve the swell')
    axis = np.linspace(-.5, .5, resolution + 1)
    def grade(span, i):
        if fine is not None:
            mid, size = fine[i], fine[i+2]
            if not (0 < size <= 512 and 2*abs(mid)+size <= span):
                raise ValueError('Keep the fine grid inside the sea and each dimension within 512 m')
            a, b = mid-size/2, mid+size/2
            def edge(d):
                r = np.linspace(0., 1., min(128, ceil(2*d))+1)[1:]
                step = min(d, len(r)*.5)
                return step*r+(d-step)*r**4
            return np.r_[a-edge(span/2+a)[::-1], np.linspace(a,b,max(resolution,ceil(2*size))+1), b+edge(span/2-b)]
        centre = min(span, resolution * .5)
        return centre*axis + .5*(span-centre)*np.sign(axis)*np.maximum(0., (abs(axis)-.32)/.18)**4
    x, y = np.meshgrid(grade(width,0), grade(length,1)) if spectrum else np.meshgrid(width*axis, length*axis)
    if waves:
        profiles, chop = _profiles(waves, y[:, 0], bottom, near, chop)
    mesh = _grid(preset.title(), x, y)
    mesh.materials.append(_water(preset.title(), .72 * sum(w.amplitude for w in waves) if waves else .62))
    obj = object_in(collection or scene.collection, mesh.name, mesh)
    obj.location = scene.cursor.location if location is None else location
    if not spectrum:
        base = np.column_stack((x.ravel(), y.ravel(), np.zeros(x.size)))
        obj.shape_key_add(name='Basis', from_mix=False)
    frames = np.append(np.arange(0., seconds * fps), seconds * fps)
    for index, wave in enumerate(waves):
        kx, dx, dy, amplitude, across = profiles[index]
        phase = kx * x + across[:, None]
        a = amplitude[:, None] * np.sin(phase)
        b = amplitude[:, None] * np.cos(phase)
        # sin(phase - omega*t) and its horizontal cosine share two time curves.
        for label, vertical, lateral, fn in [('A', a, b, np.cos), ('B', -b, a, np.sin)]:
            key = obj.shape_key_add(name=f'{tau/wave.k:.2f} m {index+1}{label}', from_mix=False)
            key.slider_min = -1.
            offsets = np.stack((chop * dx[:, None] * lateral, chop * dy[:, None] * lateral, vertical), axis=-1)
            points = base + offsets.reshape(-1, 3)
            key.data.foreach_set('co', points.astype('f4').ravel())
            values = fn(frames * (wave.omega / fps))
            key.value = float(values[0])
            _curve(mesh.shape_keys, key.path_from_id('value'), start + frames, values)
    if spectrum:
        spacing = np.maximum(np.gradient(x, axis=1), np.gradient(y, axis=0))
        gain = np.clip(2.-spacing/.55, 0., 1.)
        if near < bottom:
            gain *= np.minimum(1., (near+(bottom-near)*(y/length+.5)) / max(.05, height))
        mesh.attributes.new('Wave weight', 'FLOAT', 'POINT').data.foreach_set('value', gain.astype('f4').ravel())
        obj['nengine_fine'] = ', '.join(f'{q[gain>0].min():g} to {q[gain>0].max():g}' for q in (x,y))
        filter_slopes(scene, obj, start, seconds, fps, field, params, chop, tile_size, reflections, current, slicks, lee)
    for wall, span in walls:
        footing(obj, wall, span, fps=fps)
    for boat, span, beam, velocity, *_ in hulls:
        hull_foam(obj, boat, span, beam, speed=velocity, fps=fps)
    if patches:
        foam_patches(obj, patches, fps=fps, scene=scene)
    signature = [tuple(obj.location), width, length, resolution, bottom, near, chop, start, seconds, fps,
                 spectrum, speed, heading, fetch, seed, tile_size, vars(swell) if swell else None,
                 fine, reflections, current, slicks, [(h[0].name, *h[1:]) for h in lee]]
    return made(obj, 'sea', sea=fingerprint(signature), **sources)


def sea_surface(sea, x, y, frame=None, *, contact=False):
    """World height and smooth tangent slopes on the evaluated mesh, scalar or broadcast XY.

    Blender Object.ray_cast includes lateral chop, shoaling, edits and modifiers.
    Batch points per frame. Contact also rejects flat cells beyond the detailed grid.
    """
    scene = bpy.context.scene
    xy = np.stack(np.broadcast_arrays(x, y), axis=-1).astype(float)
    if sea.type != 'MESH' or not np.isfinite(xy).all() or (frame is not None and not isfinite(frame)):
        raise ValueError('Give a sea mesh, finite world XY and a finite frame')
    saved = scene.frame_current, scene.frame_subframe
    move = frame is not None and frame != sum(saved)
    try:
        if move:
            scene.frame_set(int(np.floor(frame)), subframe=frame % 1)
        graph = bpy.context.evaluated_depsgraph_get()
        obj = sea.evaluated_get(graph)
        world = obj.matrix_world
        inv = world.inverted()
        top = max((world @ Vector(c)).z for c in obj.bound_box) + .01
        down = inv.to_3x3() @ Vector((0., 0., -1.))
        normals = inv.to_3x3().transposed()
        weight = obj.data.attributes.get('Wave weight') if contact else None
        result = np.empty((*xy.shape[:-1], 3))
        for (u, v), out in zip(xy.reshape(-1, 2), result.reshape(-1, 3)):
            hit, point, normal, face = obj.ray_cast(inv @ Vector((u, v, top)), down)
            if not hit:
                raise ValueError(f'No water under ({u:g}, {v:g}) on {sea.name}')
            mesh = obj.data
            if weight and face >= 0 and not any(weight.data[j].value for j in mesh.polygons[face].vertices):
                raise ValueError(f"({u:g}, {v:g}) outside {sea.name} waves. Local XY limits in m "
                                 f"{sea['nengine_fine']}. Set fine=(x, y, width, length)")
            if face >= 0 and mesh.polygons[face].use_smooth:
                poly = mesh.polygons[face]
                first = poly.loop_start - 2*face
                for index in range(first, first+poly.loop_total-2):
                    vertices = [mesh.vertices[j] for j in mesh.loop_triangles[index].vertices]
                    bary = barycentric_transform(point, *(v.co for v in vertices),
                                                 Vector((1,0,0)), Vector((0,1,0)), Vector((0,0,1)))
                    if min(bary) > -1e-5:
                        normal = sum((b*v.normal for b, v in zip(bary, vertices)), Vector())
                        break
            n = normals @ normal
            out[:] = (world @ point).z, -n.x / n.z, -n.y / n.z
        return result
    finally:
        if move:
            scene.frame_set(saved[0], subframe=saved[1])


def _hull(obj, sea, length, beam):
    """Fit h = ax + by + c on a symmetric grid. The normal equations are diagonal.
    A small target follows the same parent and action without feeding back the tilt.
    """
    x, y = np.meshgrid(np.linspace(-beam/2, beam/2, 7), np.linspace(-length/2, length/2, 21))
    world = obj.matrix_world.normalized()
    corners = [(world @ Vector((u, v, 0.))).xy for u in (x.min(), x.max()) for v in (y.min(), y.max())]
    sea_surface(sea, *np.array(corners).T, contact=True)
    mesh = bpy.data.meshes.new('Waterplane')
    mesh.from_pydata(np.stack((x, y, 0*x), -1).reshape(-1, 3).tolist(), [], [(0, 6, 146, 140)])
    plane = bpy.data.objects.new(mesh.name, mesh)
    plane.rotation_mode, plane.parent = obj.rotation_mode, obj.parent
    plane.matrix_parent_inverse, plane.matrix_basis = obj.matrix_parent_inverse, obj.matrix_basis.normalized()
    if obj.animation_data and obj.animation_data.action:
        a = plane.animation_data_create()
        a.action, a.action_slot = obj.animation_data.action, obj.animation_data.action_slot
    tree = bpy.data.node_groups.new(mesh.name, 'GeometryNodeTree')
    for d in ('INPUT', 'OUTPUT'):
        tree.interface.new_socket(name='Geometry', in_out=d, socket_type='NodeSocketGeometry')
    g = Graph(tree)
    node, v = g.node, g.vec
    grid = node('NodeGroupInput').outputs[0]
    pos = node('GeometryNodeInputPosition').outputs[0]
    water = node('GeometryNodeObjectInfo', {0: sea}).outputs
    own = node('GeometryNodeObjectInfo', {0: node('GeometryNodeSelfObject').outputs[0]}).outputs[0]
    inv = lambda m: node('FunctionNodeInvertMatrix', {0: m}).outputs[0]
    apply = lambda m, p: node('FunctionNodeTransformPoint', {0: p, 1: m}).outputs[0]
    transform = node('FunctionNodeMatrixMultiply', {0: inv(water['Transform']), 1: own}).outputs[0]
    start = v('ADD', apply(transform, pos), (0., 0., 100.))
    hit = node('GeometryNodeRaycast', {'Target Geometry': water['Geometry'], 'Source Position': start,
                                      'Ray Direction': (0., 0., -1.), 'Ray Length': 200.}).outputs
    z = g.split(apply(inv(transform), hit['Hit Position']))[2]
    basis = v('ADD', pos, (0., 0., 1.))
    mean = node('GeometryNodeAttributeStatistic', {0: grid, 'Attribute': v('SCALE', basis, z)},
                data_type='FLOAT_VECTOR').outputs['Mean']
    # Shrinkwrap tracks normals through the owner's scaled axes in both directions.
    sx, sy, sz = obj.matrix_world.to_scale()
    fit = v('MULTIPLY', mean, ((sz/sx)**2/np.mean(x*x), (sz/sy)**2/np.mean(y*y), 1.))
    offset = g.xyz(0., 0., v('DOT_PRODUCT', basis, fit))
    node('NodeGroupOutput', {0: node('GeometryNodeSetPosition', {0: grid, 'Offset': offset}).outputs[0]})
    plane.modifiers.new(mesh.name, 'NODES').node_group = tree
    plane['nengine_sea'] = sea
    return made(plane, 'waterplane', **json.loads(sea['nengine_made'])['from'])


def check_floats(sea, frames=None):
    """List each (name, frame) outside the wave grid or missing its intended target.
    Call after path edits. The default visits every picture of the active scene.
    """
    scene = bpy.context.scene
    items = [(o, o.constraints.get(o['nengine_float_constraint'])) for o in scene.objects
             if 'nengine_float_constraint' in o]
    saved = scene.frame_current, scene.frame_subframe
    misses = []
    try:
        for f in range(scene.frame_start, scene.frame_end+1) if frames is None else frames:
            scene.frame_set(int(f), subframe=f % 1)
            for o, con in items:
                p = o.get('nengine_float_target')
                if not p or (p != sea and p.get('nengine_sea') != sea):
                    continue
                if not con or con.target != p:
                    misses.append((o.name, f))
                    continue
                xy = [o.matrix_world.translation.xy]
                if p != sea:
                    if (p.matrix_world.translation.xy - xy[0]).length > .001:
                        misses.append((o.name, f))  # Pose changed outside the shared parent or action.
                        continue
                    xy.extend((p.matrix_world @ p.data.vertices[i].co).xy for i in p.data.polygons[0].vertices)
                try:
                    sea_surface(sea, *np.array(xy).T, contact=True)
                except ValueError:
                    misses.append((o.name, f))
    finally:
        scene.frame_set(saved[0], subframe=saved[1])
    return misses


def float_on(obj, sea, *, tilt=True, rings=None, length=None, beam=None):
    """Project a waterline origin onto the live sea and optionally follow its normal.

    Blender's Shrinkwrap constraint keeps authored XY and heading. Give (length,
    beam) for rings. Supply length and beam to fit a plane over the whole hull.
    Author the route on a parent or action and run check_floats after path edits.
    """
    record = json.loads(sea.get('nengine_made', '{}'))
    if obj == sea or record.get('what') != 'sea' or 'sea' not in record.get('from', {}):
        raise ValueError('Give a separate floater and a baked sea')
    if rings is not None and (len(rings) != 2 or not all(isfinite(x) and x > 0 for x in rings)):
        raise ValueError('Give positive length and beam for contact rings')
    hull = length is not None or beam is not None
    if hull and not all(x is not None and isfinite(x) and x > 0 for x in (length, beam)):
        raise ValueError('Give positive hull length and beam')
    bpy.context.view_layer.update()
    sea_surface(sea, *obj.matrix_world.translation.xy, contact=True)
    target = _hull(obj, sea, length, beam) if hull else sea
    con = obj.constraints.get(obj.get('nengine_float_constraint', ''))
    if not con or con.type != 'SHRINKWRAP':
        con = obj.constraints.new('SHRINKWRAP')
        con.name = 'Sea surface'
        obj['nengine_float_constraint'] = con.name
    con.target = target
    obj['nengine_float_target'] = target  # Constraints alone do not retain an unlinked plane on save.
    con.shrinkwrap_type, con.project_axis, con.project_axis_space = 'PROJECT', 'NEG_Z', 'WORLD'
    con.use_project_opposite = True
    con.use_track_normal, con.track_axis = tilt, 'TRACK_Z'
    if rings is not None:
        ripple(sea, obj, *rings)
    return made(obj, 'float', sea=record['from']['sea'])


def pace(length):
    """Deep-water wave phase speed in m/s: sqrt(g * L / (2 * pi)).

    Longer waves travel faster (e.g. 11 m swell ~ 4.14 m/s, 0.19 m ripple ~ 0.54 m/s).
    """
    if not isfinite(length) or length <= 0:
        raise ValueError('wavelength must be positive and finite')
    return (9.81 * float(length) / tau) ** 0.5


class _Net:
    """Compact builder for Blender shader node graphs."""

    def __init__(self, tree):
        self.t, self.N, self.link = tree, tree.nodes, tree.links.new

    def put(self, kind, *inputs, **props):
        n = self.N.new(kind)
        for k, v in props.items():
            setattr(n, k, v)
        for i, v in enumerate(inputs):
            if v is None:
                continue
            if hasattr(v, 'node'):
                self.link(v, n.inputs[i])
            else:
                n.inputs[i].default_value = v
        return n

    def m(self, op, a, b=None, c=None, clamp=False):
        return self.put('ShaderNodeMath', a, b, c, operation=op, use_clamp=clamp).outputs[0]

    def add(self, a, b):
        return self.m('ADD', a, b)

    def mul(self, a, b):
        return self.m('MULTIPLY', a, b)

    def step(self, v, a, b, lo=0., hi=1.):
        n = self.put('ShaderNodeMapRange', interpolation_type='SMOOTHSTEP')
        if hasattr(v, 'node'):
            self.link(v, n.inputs['Value'])
        for k, q in zip(('From Min', 'From Max', 'To Min', 'To Max'), (a, b, lo, hi)):
            if hasattr(q, 'node'):
                self.link(q, n.inputs[k])
            else:
                n.inputs[k].default_value = q
        return n.outputs[0]

    def wave(self, position, seconds, length, speed, turn, stretch, detail=1.6, rough=.5, wind_angle=0.):
        rot = self.put('ShaderNodeVectorRotate', position, rotation_type='Z_AXIS')
        rot.inputs['Angle'].default_value = radians(turn + wind_angle)
        scaled = self.put('ShaderNodeVectorMath', rot.outputs[0], (1. / length, stretch / length, 1.),
                          operation='MULTIPLY').outputs[0]
        move = self.put('ShaderNodeVectorMath', (speed, 0., 0.), operation='SCALE')
        self.link(self.m('DIVIDE', seconds, length), move.inputs['Scale'])
        shifted = self.put('ShaderNodeVectorMath', scaled, move.outputs[0]).outputs[0]
        flat = self.put('ShaderNodeSeparateXYZ', shifted)
        place = self.put('ShaderNodeCombineXYZ', flat.outputs[0], flat.outputs[1],
                         self.mul(seconds, .28 * speed / length ** .5))
        n = self.put('ShaderNodeTexNoise', place.outputs[0])
        for k, v in (('Scale', 1.), ('Detail', detail), ('Roughness', rough), ('Distortion', 0.)):
            n.inputs[k].default_value = v
        return n.outputs[0]


# Inner skin of an open 6.5 m rowing hull: half width by station from stern to bow, and by height above
# the waterline the width scale with the length aft and forward of the origin.
OPEN_HULL = {
    'plan': ((-1, .49), (-.977, .614), (-.89, .742), (-.74, .849), (-.55, .93), (-.34, .983), (-.12, 1), (.08, .991),
             (.25, .956), (.44, .872), (.62, .745), (.77, .557), (.88, .364), (.97, .129), (1, .016)),
    'rise': ((-.43, .084, 2.31, 2.02), (-.192, .56, 2.66, 2.27), (-.041, .807, 2.95, 2.68), (.039, .836, 2.976, 2.724),
             (.273, .954, 3.165, 3.08), (.451, .976, 3.214, 3.213)),
}


def keep_dry(target, boats, *, hull=OPEN_HULL, skin=.012):
    """Hide the sea inside open boats whose floor lies lower than a wave.

    `boats` holds objects with the waterline at Z 0 and the bow toward -Y. Each point of the water is
    judged in the boat's own coordinates, so the cut rolls, heaves and drifts with her. `hull` gives
    the outline (see `OPEN_HULL`) and `skin` the metres it stays inside. Returns the mask socket.
    """
    boats = list(boats)
    plan, rise = (np.asarray(hull[k], float) for k in ('plan', 'rise'))
    if (plan.ndim != 2 or plan.shape[1] != 2 or rise.ndim != 2 or rise.shape[1] != 4 or len(plan) < 2 or len(rise) < 2
            or not (np.isfinite(plan).all() and np.isfinite(rise).all())
            or (np.diff(plan[:, 0]) <= 0).any() or (np.diff(rise[:, 0]) <= 0).any()
            or (rise[:, 2:] <= 0).any() or np.abs(rise[:, 0]).max() > .5 or not 0 <= skin < .1):
        raise ValueError('A hull needs rising stations and heights within 0.5 m of the waterline')
    if not boats or any(not isinstance(b, bpy.types.Object) for b in boats):
        raise ValueError('Pass the objects of the boats')
    mat, _ = _water_material_bsdf(target)
    q = _Net(mat.node_tree)
    out = next((n for n in q.N if n.type == 'OUTPUT_MATERIAL' and n.is_active_output), None)
    if out is None or not out.inputs[0].is_linked:
        raise ValueError('Water material needs a connected surface output')
    longest = float(rise[:, 2:].max())

    def curve(v, x, y):
        n = q.put('ShaderNodeFloatCurve', 1., v)
        c = n.mapping.curves[0]
        c.points[0].location, c.points[1].location = (x[0], y[0]), (x[-1], y[-1])
        for k in zip(x[1:-1], y[1:-1]):
            c.points.new(*map(float, k))
        for k in c.points:
            k.handle_type = 'VECTOR'
        n.mapping.update()
        return n.outputs[0]

    inside = None
    for boat in boats:
        xyz = q.put('ShaderNodeSeparateXYZ', q.put('ShaderNodeTexCoord', object=boat).outputs['Object'])
        height = q.m('ADD', xyz.outputs[2], .5, clamp=True)
        along = q.mul(xyz.outputs[1], -1.)
        wide, aft, fore = (curve(height, rise[:, 0] + .5, rise[:, i] / f) for i, f in ((1, 1.), (2, longest), (3, longest)))
        end = q.mul(q.add(aft, q.mul(q.m('GREATER_THAN', along, 0.), q.m('SUBTRACT', fore, aft))), longest)
        station = q.m('DIVIDE', along, end)
        half = q.m('SUBTRACT', q.mul(wide, curve(q.m('MULTIPLY_ADD', station, .5, .5, clamp=True),
                                                .5 + .5 * plan[:, 0], plan[:, 1])), skin)
        hit = q.mul(q.m('LESS_THAN', q.m('ABSOLUTE', xyz.outputs[0]), half),
                    q.m('LESS_THAN', q.m('ABSOLUTE', station), .996))
        inside = hit if inside is None else q.m('MAXIMUM', inside, hit)
    water = out.inputs[0].links[0].from_socket
    clear = q.put('ShaderNodeBsdfTransparent').outputs[0]
    q.link(q.put('ShaderNodeMixShader', inside, water, clear).outputs[0], out.inputs[0])
    mat.surface_render_method = 'DITHERED'
    return inside


def horizon_profile(lamps, *, width=512, background=(0., 0., 0.)):
    """Build a 1D linear RGB horizon strip `(width, 3)` for `trails()`.

    Each item in `lamps` is `(u, rgb, power)` or `(u, rgb, power, spread)`,
    where `u` runs from 0 (left frame edge) to 1 (right frame edge) and
    `spread` is the horizontal Gaussian width in frame fraction.
    """
    if not isinstance(width, int) or width < 8:
        raise ValueError('width must be an integer >= 8')
    u = np.linspace(0., 1., width)
    strip = np.tile(np.asarray(background, float), (width, 1))
    if strip.shape != (width, 3) or not np.isfinite(strip).all():
        raise ValueError('background must be a finite RGB triple')
    for lamp in lamps:
        if len(lamp) == 3:
            pos, rgb, power = lamp
            spread = 1.5 / width
        elif len(lamp) == 4:
            pos, rgb, power, spread = lamp
        else:
            raise ValueError('Each lamp must be (u, rgb, power) or (u, rgb, power, spread)')
        if not (isfinite(pos) and isfinite(power) and isfinite(spread) and spread > 0 and power >= 0):
            raise ValueError('Invalid lamp position, power, or spread')
        col = np.asarray(rgb, float)
        if col.shape != (3,) or not np.isfinite(col).all() or (col < 0).any():
            raise ValueError('Lamp RGB must be finite and nonnegative')
        strip += np.exp(-.5 * ((u - pos) / spread) ** 2)[:, None] * (col * power)
    return strip


def _camera_x_span(camera, scene):
    if camera is None or getattr(camera, 'type', None) != 'CAMERA' or camera.data is None:
        return -.5, .5
    corners = camera.data.view_frame(scene=scene)
    xs = [float(v.x) / max(abs(float(v.z)), 1e-6) for v in corners]
    return min(xs), max(xs)


def _water_material_bsdf(target):
    if isinstance(target, bpy.types.Material):
        mat = target
    elif isinstance(target, bpy.types.Object) and target.data and target.data.materials:
        mat = target.active_material or target.data.materials[0]
    else:
        raise ValueError('Pass a Blender material or a mesh object with a material')
    if not mat.node_tree:
        raise ValueError('Water material must use shader nodes')
    bsdf = next((n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
    if bsdf is None:
        raise ValueError('Water material requires a Principled BSDF node')
    return mat, bsdf


def _replay_points(obj, stack, start=1, every=1):
    """Play back a `(frames, vertices, 3)` position stack with Geometry Nodes."""
    f, n, _ = stack.shape
    me = bpy.data.meshes.new(obj.name + ' positions')
    me.vertices.add(f * n)
    me.vertices.foreach_set('co', np.asarray(stack, 'f4').ravel())
    box = bpy.data.objects.new(obj.name + ' positions', me)  # read by nodes only, never linked
    g = bpy.data.node_groups.new('Replay ' + obj.name, 'GeometryNodeTree')
    for d in ('INPUT', 'OUTPUT'):
        g.interface.new_socket(name='Geometry', in_out=d, socket_type='NodeSocketGeometry')
    nodes, link = g.nodes, g.links.new
    a, z = nodes.new('NodeGroupInput'), nodes.new('NodeGroupOutput')

    def math_node(op, x, y=None):
        node = nodes.new('ShaderNodeMath')
        node.operation = op
        for idx, val in enumerate((x, y)):
            if hasattr(val, 'node'):
                link(val, node.inputs[idx])
            elif val is not None:
                node.inputs[idx].default_value = val
        return node.outputs[0]

    info = nodes.new('GeometryNodeObjectInfo')
    info.inputs['Object'].default_value = box
    frame_in = nodes.new('GeometryNodeInputSceneTime').outputs['Frame']
    at = math_node('MINIMUM', math_node('MAXIMUM', math_node('DIVIDE',
                   math_node('SUBTRACT', frame_in, float(start)), float(every)), 0.), f - 1.001)
    whole = math_node('FLOOR', at)

    def sample(row):
        node = nodes.new('GeometryNodeSampleIndex')
        node.data_type = 'FLOAT_VECTOR'
        node.domain = 'POINT'
        link(info.outputs['Geometry'], node.inputs['Geometry'])
        link(nodes.new('GeometryNodeInputPosition').outputs[0], node.inputs['Value'])
        idx = math_node('ADD', math_node('MULTIPLY', row, float(n)),
                        nodes.new('GeometryNodeInputIndex').outputs[0])
        link(idx, node.inputs['Index'])
        return node.outputs[0]

    mix = nodes.new('ShaderNodeMix')
    mix.data_type = 'VECTOR'
    link(math_node('SUBTRACT', at, whole), mix.inputs[0])
    link(sample(whole), mix.inputs[4])
    link(sample(math_node('ADD', whole, 1.)), mix.inputs[5])
    put = nodes.new('GeometryNodeSetPosition')
    link(a.outputs[0], put.inputs['Geometry'])
    link(mix.outputs[1], put.inputs['Position'])
    link(put.outputs[0], z.inputs[0])
    obj.modifiers.new('Replay', 'NODES').node_group = g
    return obj


def _splash_material():
    existing = bpy.data.materials.get('Splash drops')
    if existing is not None and existing.get('ne_surface') == 'splash drops':
        return existing
    return material('Splash drops', (0.855, 0.896, 0.905), 0.25)


def splash(collection, place, frame, direction=(0., 0., 0.), size=1.0, seed=0, eye=None, *,
           fps=None, count=None, high=None, wide=None, shutter=48.0, duration=0.95,
           name='Splash', scene=None):
    """Create a ballistic water splash of millimetre drops drawn as 1/48 s camera-facing streaks.

    `place` is `(x, y)` or `(x, y, z)` in Blender metres, `frame` is the first active frame,
    `direction` is a horizontal carry velocity `(dx, dy[, dz])` in m/s, `size` scales drop
    count, crown radius and launch speed, `seed` controls the random draw, and `eye` is the
    camera world position (defaults to the active scene camera).

    The returned mesh object replays its drop stack via Geometry Nodes, hides itself outside
    the splash window, and records `obj['foam'] = (x, y, born_seconds, size)` for `bake_sea`
    or `foam_patches`.
    """
    scene = scene or bpy.context.scene
    col = collection or scene.collection
    if not isinstance(col, bpy.types.Collection):
        raise ValueError('collection must be a Blender Collection or None')

    pos = tuple(float(v) for v in place)
    if len(pos) == 2:
        x0, y0, z0 = pos[0], pos[1], 0.0
    elif len(pos) == 3:
        x0, y0, z0 = pos
    else:
        raise ValueError('place must be (x, y) or (x, y, z)')

    go = tuple(float(v) for v in direction)
    if len(go) == 2:
        dx, dy = go
    elif len(go) == 3:
        dx, dy = go[0], go[1]
    else:
        raise ValueError('direction must be (dx, dy) or (dx, dy, dz)')

    rate = float(fps if fps is not None else scene.render.fps / scene.render.fps_base)
    if (not all(map(isfinite, (x0, y0, z0, dx, dy, frame, size, rate, shutter, duration)))
            or size <= 0 or rate <= 0 or shutter <= 0 or duration <= 0
            or not isinstance(seed, int)):
        raise ValueError('Check splash place, frame, direction, size, seed, fps, shutter and duration')

    if eye is None:
        cam = scene.camera
        eye_vec = np.array(tuple(cam.matrix_world.translation) if cam else (x0, y0 - 15.0, z0 + 5.0), float)
    else:
        eye_vec = np.asarray(eye, float)
    if eye_vec.shape != (3,) or not np.isfinite(eye_vec).all():
        raise ValueError('eye must be a finite 3D position')

    n = max(200, min(12000, int(round(4500 * size ** 1.6)))) if count is None else int(count)
    peak_speed = (3.0 * size ** 0.75) if high is None else float(high)
    spread = (0.20 * size) if wide is None else float(wide)
    if n < 1 or not isfinite(peak_speed) or peak_speed <= 0 or not isfinite(spread) or spread < 0:
        raise ValueError('Check splash count, high and wide')

    t = np.arange(0.0, float(duration), 1.0 / rate)
    if len(t) < 3:
        raise ValueError('duration must cover at least 3 frames at fps')

    rng = np.random.default_rng(seed)
    born_scale = min(1.0, float(duration) / 0.95)
    born = (rng.uniform(0.0, 0.14, n) + 0.10 * rng.random(n) ** 3) * born_scale
    a = rng.uniform(0.0, tau, n)
    rise = peak_speed * rng.beta(1.3, 2.4, n) + 0.15
    out = (0.16 + 0.30 * rng.random(n)) * rise + rng.gamma(1.6, 0.10, n)
    clump = 1.0 + 0.45 * np.sin(5.0 * a + rng.uniform(0.0, 6.0)) * np.sin(3.0 * a + rng.uniform(0.0, 6.0))
    # Keep every drop's free-fall landing inside the replay span so all drops clear within duration.
    t_clear = float(t[-2])
    vz = np.minimum(rise * np.clip(clump, 0.6, 1.4), 0.5 * 9.81 * np.maximum(t_clear - born, 0.05))
    v = np.column_stack((out * clump * np.cos(a) + 0.15 * dx, out * clump * np.sin(a) + 0.15 * dy, vz))
    r = np.clip(rng.lognormal(-5.9, 0.45, n), 0.0012, 0.008)
    start_pos = (np.array((x0, y0, z0))
                 + np.column_stack((spread * np.cos(a), spread * np.sin(a), np.zeros(n)))
                 + rng.normal(0.0, 0.06 * size, (n, 3)) * np.array((1.0, 1.0, 0.0)))

    age = (t[:, None] - born)[..., None]
    now = v - np.array((0.0, 0.0, 9.81)) * age
    p = start_pos + v * age - np.array((0.0, 0.0, 4.905)) * age ** 2
    dead = (age[..., 0] < 0.0) | (p[..., 2] < z0)
    p[..., 2] = np.where(dead, z0 - 4.0, p[..., 2])

    speed = np.linalg.norm(now, axis=-1, keepdims=True)
    along = now / np.maximum(speed, 1e-6)
    view = eye_vec - start_pos
    side = np.cross(along, view)
    side_len = np.linalg.norm(side, axis=-1, keepdims=True)
    fallback = np.cross(along, np.array((0.0, 0.0, 1.0)))
    fb_len = np.linalg.norm(fallback, axis=-1, keepdims=True)
    fallback = np.where(fb_len > 1e-6, fallback / np.maximum(fb_len, 1e-6), np.array((1.0, 0.0, 0.0)))
    side = np.where(side_len > 1e-6, side / np.maximum(side_len, 1e-6), fallback)

    dt = 0.5 / float(shutter)
    live = (~dead)[..., None]
    half = np.where(live, speed * dt, 0.0)
    sag = np.where(live, 4.905 * dt * dt, 0.0) * np.array((0.0, 0.0, 1.0))
    thin = np.where(live, side * r[:, None] * np.clip(1.15 - age / 0.62, 0.15, 1.0), 0.0)
    p_back = p - along * half - sag
    p_fwd = p + along * half - sag
    pts = np.stack((p - thin, p_back, p + thin, p_fwd), axis=2)

    start_frame = int(round(frame))
    preview = min(5, len(t) - 1)
    me = bpy.data.meshes.new(name)
    faces = (np.array(((0, 1, 2, 3),)) + 4 * np.arange(n)[:, None]).tolist()
    me.from_pydata(pts[preview].reshape(-1, 3).tolist(), [], faces)
    me.materials.append(_splash_material())
    obj = object_in(col, name, me)
    _replay_points(obj, pts.reshape(len(t), -1, 3), start=start_frame)

    hide_keys = {}
    if start_frame > 1:
        hide_keys[1] = True
    hide_keys[start_frame - 1] = True
    hide_keys[start_frame] = False
    hide_keys[start_frame + len(t) - 1] = True
    for f_key in sorted(hide_keys):
        obj.hide_render = hide_keys[f_key]
        obj.keyframe_insert('hide_render', frame=f_key)
    if obj.animation_data and obj.animation_data.action:
        slot = obj.animation_data.action_slot
        for layer in obj.animation_data.action.layers:
            for strip in layer.strips:
                bag = strip.channelbag(slot) if slot else None
                if bag:
                    for fc in bag.fcurves:
                        if fc.data_path == 'hide_render':
                            for kp in fc.keyframe_points:
                                kp.interpolation = 'CONSTANT'
                            fc.update()

    obj['foam'] = (float(x0), float(y0), float((start_frame + 2) / rate), float(size))
    obj['ne_splash_max_vz'] = float(vz.max())
    obj['ne_splash_z0'] = float(z0)
    obj['ne_splash_end_frame'] = int(start_frame + len(t) - 1)
    return made(obj, 'splash', content=(pos, go, seed, n, start_frame, size, peak_speed, spread,
                                        rate, shutter, duration, eye_vec.tolist()))


def foam_patches(target, patches, *, fps=None, foam_color=(0.74, 0.80, 0.81), scene=None):
    """Paint spreading, lacy splash foam directly in a sea material.

    Each entry in `patches` is `(x, y, born_seconds, size)` in Blender world metres or a
    splash object carrying `obj['foam']`. Foam appears white right after `born_seconds`,
    breaks into lace after about a second, and fades to zero by 4.4 seconds.
    Returns the foam-mask shader socket, or `None` when `patches` is empty.
    """
    mat, bsdf = _water_material_bsdf(target)
    parsed = []
    for item in patches:
        if isinstance(item, bpy.types.Object) and 'foam' in item:
            raw = tuple(item['foam'])
        else:
            raw = tuple(item)
        if len(raw) != 4:
            raise ValueError('Each foam patch must be (x, y, born_seconds, size) or a splash object')
        px, py, born, psize = (float(v) for v in raw)
        if not all(map(isfinite, (px, py, born, psize))) or psize <= 0:
            raise ValueError('Foam patch coordinates, time and positive size must be finite')
        parsed.append((px, py, born, psize))
    if not parsed:
        return None

    col = tuple(float(v) for v in foam_color)
    if len(col) != 3 or not all(isfinite(v) and 0.0 <= v <= 1.0 for v in col):
        raise ValueError('foam_color must be three values in [0, 1]')

    scene = scene or bpy.context.scene
    rate = float(fps if fps is not None else scene.render.fps / scene.render.fps_base)
    if not isfinite(rate) or rate <= 0:
        raise ValueError('fps must be positive')

    q = _Net(mat.node_tree)
    clock = q.put('ShaderNodeValue', name='Splash Foam Seconds')
    clock.outputs[0].driver_add('default_value').driver.expression = f'frame/{rate:.6g}'
    now = clock.outputs[0]

    pos = q.put('ShaderNodeNewGeometry').outputs['Position']
    at = q.put('ShaderNodeSeparateXYZ', pos)
    lace = q.put('ShaderNodeTexNoise',
                 q.put('ShaderNodeCombineXYZ', at.outputs[0], at.outputs[1], q.mul(now, .19)).outputs[0],
                 name='Splash Foam Lace')
    for k, v in (('Scale', .85), ('Detail', 6), ('Roughness', .68), ('Distortion', .35)):
        lace.inputs[k].default_value = v
    net = q.put('ShaderNodeTexNoise',
                q.put('ShaderNodeCombineXYZ', at.outputs[0], at.outputs[1], q.mul(now, .30)).outputs[0],
                name='Splash Foam Net')
    for k, v in (('Scale', 2.6), ('Detail', 7), ('Roughness', .70), ('Distortion', .90)):
        net.inputs[k].default_value = v
    holes = q.add(q.mul(q.m('SUBTRACT', net.outputs[0], .5), 2.6),
                  q.mul(q.m('SUBTRACT', lace.outputs[0], .5), 1.2))

    white = None
    for px, py, born, psize in parsed:
        age = q.m('SUBTRACT', now, born)
        reach = q.mul(q.m('SUBTRACT', 1.75, q.m('EXPONENT', q.mul(q.m('MAXIMUM', age, 0.), -1.1))), psize)
        far = q.m('SQRT', q.add(q.m('POWER', q.m('SUBTRACT', at.outputs[0], px), 2.),
                                q.m('POWER', q.mul(q.m('SUBTRACT', at.outputs[1], py), 1.2), 2.)))
        score = q.m('SUBTRACT', q.add(holes, q.mul(q.m('SUBTRACT', 1., q.m('DIVIDE', far, reach)), .95)),
                    q.mul(age, .24))
        mask = q.mul(q.mul(q.step(score, .18, .62, 0., .82), q.step(age, 0., .12)),
                     q.step(age, 2.4, 4.4, 1., 0.))
        white = mask if white is None else q.m('MAXIMUM', white, mask)

    return _foam(q, bsdf, white, 'Splash Foam Mix', col)


def _paint(q, bsdf, mask, colour, name):
    base_in = bsdf.inputs['Base Color']
    prev_color = base_in.links[0].from_socket if base_in.is_linked else tuple(base_in.default_value)
    top = q.put('ShaderNodeMix', mask, data_type='RGBA', name=name)
    for value, socket in ((prev_color, top.inputs[6]), (colour, top.inputs[7])):
        if hasattr(value, 'node'):
            q.link(value, socket)
        else:
            socket.default_value = value
    q.link(top.outputs[2], base_in)


def _foam(q, bsdf, white, name, col=(.74, .80, .81)):
    _paint(q, bsdf, white, (*col, 1.), name)
    rough_in = bsdf.inputs['Roughness']
    prev_rough = rough_in.links[0].from_socket if rough_in.is_linked else float(rough_in.default_value)
    q.link(q.m('MAXIMUM', prev_rough, q.mul(white, 0.8)), rough_in)
    return white


def _contact(target, anchor, fps, *sizes):
    render = bpy.context.scene.render
    rate = render.fps / render.fps_base if fps is None else fps
    if (not isinstance(anchor, bpy.types.Object) or anchor == target
            or not all(isfinite(x) and x > 0 for x in (*sizes, rate))):
        raise ValueError('Give a separate contact object, positive sizes in metres and positive fps')
    mat, bsdf = _water_material_bsdf(target)
    q = _Net(mat.node_tree)
    xyz = q.put('ShaderNodeSeparateXYZ', q.put('ShaderNodeTexCoord', object=anchor).outputs['Object'])
    now = q.put('ShaderNodeValue', name='Contact seconds').outputs[0]
    drive(now, f'frame/{float(rate)!r}')
    return q, bsdf, xyz.outputs, now


def _lace(q, now, weight):
    p = q.put('ShaderNodeSeparateXYZ', q.put('ShaderNodeNewGeometry').outputs['Position']).outputs
    at = q.put('ShaderNodeCombineXYZ', p[0], p[1], q.mul(now, .38))
    noise = q.put('ShaderNodeTexNoise', at.outputs[0], name='Contact Lace')
    noise.inputs['Detail'].default_value = 5.
    return q.mul(weight, q.step(noise.outputs[0], .32, .67))


def footing(target, wall, length, *, depth=.8, width=1.2, murk=.9, foam=.3, fps=None):
    """Refracted stones and foam along a wall centred at the waterline on local X.

    The ledge falls away toward -Y. The Fresnel surface stays above the stones,
    whose colour fades with optical path length (Beer-Lambert attenuation).
    """
    q, b, (x, y, z), now = _contact(target, wall, fps, length, depth, width, murk, foam)
    g = Graph(q.t)
    v = g.vec
    geom = g.node('ShaderNodeNewGeometry').outputs
    normal = b.inputs['Normal']
    n = normal.links[0].from_socket if normal.is_linked else geom['Normal']
    bent = g.node('ShaderNodeVectorMath', {0: v('SCALE', geom['Incoming'], -1.), 1: n,
                  'Scale': 1. / 1.333}, operation='REFRACT').outputs[0]
    steep = q.m('MAXIMUM', .2, q.mul(g.split(bent)[2], -1.))
    end = q.m('MAXIMUM', 0., q.add(q.m('ABSOLUTE', x), -.5 * length))
    away = q.m('ABSOLUTE', y)
    distance = q.m('SQRT', q.add(q.mul(end, end), q.mul(away, away)))
    depth_at = q.add(q.add(depth, z), q.m('MAXIMUM', 0., q.add(distance, -width)))
    far = q.m('DIVIDE', q.m('MAXIMUM', .01, depth_at), steep)
    hit = v('ADD', geom['Position'], v('SCALE', bent, far))
    at = v('MULTIPLY', hit, (1., 1., 0.))
    weed = g.node('ShaderNodeTexNoise', {0: at, 'Scale': 3., 'Detail': 4.}).outputs[0]
    grout = g.node('ShaderNodeTexVoronoi', {0: at, 'Scale': 1.6}, feature='DISTANCE_TO_EDGE').outputs[0]
    stone = v('SCALE', (.22, .25, .14), q.mul(q.step(grout, 0., .08, .32, 1.), q.add(.2, weed)))
    through = q.mul(q.step(y, 0., foam, 1., 0.), q.m('EXPONENT', q.mul(far, -murk)))
    _paint(q, b, through, stone, 'Submerged stones')
    edge = q.mul(q.step(distance, 0., foam, 1., 0.), q.step(z, -.15, .15, .25, 1.))
    return _foam(q, b, _lace(q, now, edge), 'Wall foam')


def _waterline(q, x, y, length, beam):
    """Signed radial distance to an elliptical waterline in hull coordinates."""
    r = q.m('SQRT', q.add(q.mul(x, x), q.mul(y, y)))
    a, b = q.mul(x, 2. / beam), q.mul(y, 2. / length)
    oval = q.m('SQRT', q.add(q.mul(a, a), q.mul(b, b)))
    radius = q.m('MAXIMUM', .5 * min(beam, length), q.m('DIVIDE', r, q.m('MAXIMUM', .001, oval)))
    return q.mul(q.add(oval, -1.), radius)


def hull_foam(target, boat, length, beam, *, speed=0., width=.16, fps=None):
    """Lace at the hull plus a V and a decaying propeller wash for speed in m/s.
    The mask follows the hull's local -Y bow and +Y stern, even as it turns.
    """
    if not isfinite(speed) or speed < 0.:
        raise ValueError('Give speed in nonnegative metres per second')
    q, b, (x, y, _), now = _contact(target, boat, fps, length, beam, width)
    edge = q.m('ABSOLUTE', _waterline(q, x, y, length, beam))
    foam = q.step(edge, 0., width, .7, 0.)
    if speed:
        aft, run = q.add(y, -.46 * length), q.add(y, .47 * length)
        side = q.m('ABSOLUTE', x)
        spread = q.add(.45 * beam, q.mul(q.m('MAXIMUM', aft, 0.), .06))
        wash = q.mul(q.step(q.m('DIVIDE', side, spread), .4, 1.1, 1., 0.), q.step(aft, 0., width))
        line = q.add(.12 * beam, q.mul(run, .35))
        off = q.m('ABSOLUTE', q.m('SUBTRACT', side, line))
        arm = q.mul(q.step(off, 0., q.add(width, q.mul(run, .035)), 1., 0.), q.step(run, 0., width))
        wake = q.m('MAXIMUM', q.mul(wash, q.step(aft, 0., 13. * speed, 1., 0.)),
                   q.mul(arm, q.step(run, 0., 7. * speed, 1., 0.)))
        foam = q.m('MAXIMUM', foam, q.mul(wake, min(1., speed / 2.)))
    return _foam(q, b, _lace(q, now, foam), 'Hull foam and wake')


def ripple(target, obj, length, beam, *, wavelength=.13, reach=.6, fps=None):
    """Project a shared annular grid onto the live water with Blender Shrinkwrap."""
    from .waves import pixel_width
    scene = bpy.context.scene
    rate = scene.render.fps / scene.render.fps_base if fps is None else fps
    sizes = (length, beam, wavelength, reach, rate)
    if target == obj or target.type != 'MESH' or not all(isfinite(x) and x > 0 for x in sizes):
        raise ValueError('Give positive dimensions and frame rate')
    key = fingerprint(sizes)
    mesh = next((m for m in bpy.data.meshes if m.get('nengine_rings') == key and
                 m.materials[0].get('nengine_scene') == scene), None)
    if not mesh:
        angles = np.linspace(0., tau, 1+ceil(tau*(max(length,beam)/2+reach)/.05))
        radial = np.linspace(-min(.5*wavelength,.49*min(length,beam)), reach, 1+ceil((reach+wavelength)/.05))
        d, a = np.meshgrid(radial, angles)
        x, y = .5*beam*np.cos(a), .5*length*np.sin(a)
        scale = 1. + d/np.hypot(x,y)
        mesh = _grid('Water rings', x*scale, y*scale)
        mesh['nengine_rings'] = key
        mat = material(mesh.name, (.47, .58, .62), .3)
        mat['nengine_scene'] = scene
        mat.surface_render_method, mat.use_transparent_shadow = 'BLENDED', False
        mesh.materials.append(mat)
        q = _Net(mat.node_tree)
        b = q.N['Principled BSDF']
        u, v, _ = q.put('ShaderNodeSeparateXYZ', q.put('ShaderNodeTexCoord').outputs['Object']).outputs
        d = _waterline(q, u, v, length, beam)
        line = q.step(q.m('ABSOLUTE', d), 0., .4 * wavelength, .72, 0.)
        _paint(q, b, line, (.001, .003, .004, 1.), 'Dark waterline')
        now = q.put('ShaderNodeValue', name='Contact seconds').outputs[0]
        drive(now, f'frame/{float(rate)}')
        k = tau / wavelength
        phase = q.m('SUBTRACT', q.mul(d, k), q.mul(now, waveOmega(k)))
        fade = q.mul(q.step(d, 0., .25*wavelength), q.step(d, 0., reach, 1., 0.))
        rings = q.mul(fade, q.m('POWER', q.m('MULTIPLY_ADD', q.m('SINE', phase), .5, .5), 3.))
        gain = q.step(pixel_width(Graph(q.t), scene), wavelength/6., wavelength/3., 1., 0.)
        q.link(q.mul(gain, q.add(line, q.mul(.32, rings))), b.inputs['Alpha'])
    patch = next((o for o in obj.children if o.type == 'MESH' and o.data.get('nengine_rings')), None)
    if not patch:
        patch = object_in(obj.users_collection[0], mesh.name, mesh)
        patch.parent, patch.visible_shadow = obj, False
    patch.data = mesh
    patch.scale = tuple(1./s for s in (obj.matrix_world if obj.parent else obj.matrix_basis).to_scale())
    wrap = patch.modifiers.get('Water') or patch.modifiers.new('Water', 'SHRINKWRAP')
    wrap.target, wrap.wrap_method, wrap.wrap_mode, wrap.offset = target, 'PROJECT', 'ABOVE_SURFACE', .004
    wrap.use_project_z = wrap.use_negative_direction = wrap.use_positive_direction = True
    return made(patch, 'rings', content=key, **json.loads(target.get('nengine_made', '{}')).get('from', {}))


def trails(target, horizon, *, strength=1.0, camera=None, half_fov_x=None, threshold=3.2,
           gamma=1.25, blur=7, slope=0.06, fine=None, wind_angle=0.0, fps=None,
           name='Far lights', scene=None):
    """Add night far-shore light streaks to a water object or Principled BSDF material.

    `horizon` is a `(N, 3)` linear RGB array across horizontal camera columns (for
    example from `horizon_profile()` or a sampled skyline strip). Bright peaks above
    `threshold` project into thin broken streaks whose reach decays with incoming ray
    dip angle according to the Cox and Munk (1954) wave-slope distribution:
    `exp(-(dip / 2)^2 / (2 * slope^2))`. Returns the packed 1D Blender image.
    Spectral water breaks up the reflection with its own filtered normals.
    """
    mat, bsdf = _water_material_bsdf(target)
    if (not all(map(isfinite, (strength, threshold, gamma, slope)))
            or strength < 0 or threshold < 0 or gamma <= 0 or slope <= 0
            or not isinstance(blur, int) or blur < 1):
        raise ValueError('Check trails strength, threshold, gamma, slope and blur')

    c = np.asarray(horizon, float)
    if c.ndim != 2 or c.shape[1] != 3 or len(c) < 2 or not np.isfinite(c).all():
        raise ValueError('horizon must be a finite (N, 3) linear RGB array with N >= 2')
    power = c.max(axis=1, keepdims=True)
    c = c / np.maximum(power, 1e-6) * np.maximum(power - threshold, 0.) ** gamma
    if blur > 1:
        k = np.exp(-.5 * np.linspace(-2., 2., blur) ** 2)
        k /= k.sum()
        c = np.stack([np.convolve(v, k, 'same') for v in c.T], axis=1)
    n = len(c)
    im = bpy.data.images.new(name, n, 1, float_buffer=True, is_data=True)
    im.pixels.foreach_set(np.column_stack((c, np.ones(n))).astype(np.float32).ravel())
    im.pack()

    scene = scene or bpy.context.scene
    if half_fov_x is not None:
        if not isfinite(half_fov_x) or half_fov_x <= 0:
            raise ValueError('half_fov_x must be positive and finite')
        x_min, x_max = -float(half_fov_x), float(half_fov_x)
    else:
        cam = camera or scene.camera
        x_min, x_max = _camera_x_span(cam, scene)
    span = max(x_max - x_min, 1e-6)

    q = _Net(mat.node_tree)
    surface = q.N.get('Filtered sea normal')
    if fine is None and surface and not wind_angle:
        view = q.put('ShaderNodeVectorTransform', surface.outputs[0], vector_type='NORMAL',
                     convert_from='WORLD', convert_to='CAMERA')
        nx = q.put('ShaderNodeSeparateXYZ', view.outputs[0]).outputs[0]
        eye = q.put('ShaderNodeNewGeometry').outputs['Incoming']
        facing = q.put('ShaderNodeVectorMath', surface.outputs[0], eye, operation='DOT_PRODUCT').outputs['Value']
        # Relative to level water, so that streaks reach the lights at the horizon.
        level = q.m('MAXIMUM', q.put('ShaderNodeSeparateXYZ', eye).outputs[2], .001)
        fine = (q.step(nx, -2. * slope, 2. * slope), q.step(q.m('DIVIDE', facing, level), 0., 1.25))
    if fine is None:
        rate = float(fps if fps is not None else scene.render.fps / scene.render.fps_base)
        if not isfinite(rate) or rate <= 0:
            raise ValueError('fps must be positive')
        pos = q.put('ShaderNodeNewGeometry').outputs['Position']
        clock = q.put('ShaderNodeValue', name='Water Trail Seconds')
        clock.outputs[0].driver_add('default_value').driver.expression = f'frame/{rate:.6g}'
        now = clock.outputs[0]
        w0 = q.wave(pos, now, 2.6, pace(2.6), 10., .3, wind_angle=wind_angle)
        w1_raw = q.wave(pos, now, 1.2, pace(1.2), -14., .3, wind_angle=wind_angle)
        w1 = q.m('SUBTRACT', 1., q.m('ABSOLUTE', q.m('MULTIPLY_ADD', w1_raw, 3.2, -1.6)))
        fine = (w0, w1)

    cam_co = q.put('ShaderNodeSeparateXYZ', q.put('ShaderNodeTexCoord').outputs['Camera'])
    side = q.m('DIVIDE', cam_co.outputs[0], q.m('MAXIMUM', q.m('ABSOLUTE', cam_co.outputs[2]), 1e-5))
    sway = q.add(q.mul(q.m('SUBTRACT', fine[0], .5), .016), q.mul(q.m('SUBTRACT', fine[1], .6), .010))
    u = q.add(q.m('DIVIDE', q.m('SUBTRACT', side, x_min), span), sway)
    tex = q.put('ShaderNodeTexImage', q.put('ShaderNodeCombineXYZ', u, .5, 0.).outputs[0],
                image=im, extension='CLIP', interpolation='Linear')
    dip = q.m('ABSOLUTE', q.put('ShaderNodeSeparateXYZ',
                                q.put('ShaderNodeNewGeometry').outputs['Incoming']).outputs[2])
    reach = q.m('EXPONENT', q.m('MULTIPLY', q.mul(dip, dip), -1. / (8. * slope * slope)))
    broken = q.step(q.add(q.mul(fine[0], .5), q.mul(fine[1], .5)), .60, .82, .03, 2.6)
    q.link(tex.outputs[0], bsdf.inputs['Emission Color'])
    q.link(q.mul(q.mul(reach, broken), float(strength)), bsdf.inputs['Emission Strength'])
    return im


def glints(scene, sea, *, lights=None, cutoff_distance=170.0, collection_name='Water glints',
           collection=None):
    """Create specular-only, shadowless twin point lamps that illuminate only `sea`.

    Uses Blender light linking so waterfront or ship lights produce long-range water
    glitter without re-lighting surrounding walls or people. Pass `lights` as an iterable
    of light objects, `(parent_instance, light_object)` pairs, or a predicate
    `predicate(light_obj, parent_instance)` to select lamps; omitting `lights` twins every
    non-SUN lamp in `scene` (including lamps inside collection instances).
    """
    scene = scene or bpy.context.scene
    if not isinstance(sea, bpy.types.Object):
        raise ValueError('sea must be a Blender object')
    if not isfinite(cutoff_distance) or cutoff_distance <= 0:
        raise ValueError('cutoff_distance must be positive and finite')

    only = bpy.data.collections.new(collection_name)
    only.objects.link(sea)

    ways = []
    if lights is None or callable(lights):
        pred = lights
        for obj in scene.objects:
            if obj.type == 'LIGHT' and obj.data and obj.data.type != 'SUN' and not obj.get('ne_water_glint'):
                if pred is None or pred(obj, None):
                    ways.append((None, obj))
            elif obj.instance_type == 'COLLECTION' and obj.instance_collection:
                for sub in obj.instance_collection.all_objects:
                    if sub.type == 'LIGHT' and sub.data and sub.data.type != 'SUN' and not sub.get('ne_water_glint'):
                        if pred is None or pred(sub, obj):
                            ways.append((obj, sub))
    else:
        for item in lights:
            if isinstance(item, tuple) and len(item) == 2:
                parent, obj = item
            else:
                parent, obj = None, item
            if not isinstance(obj, bpy.types.Object) or obj.type != 'LIGHT' or not obj.data:
                raise ValueError('Each light must be a Blender LIGHT object or (parent, light) pair')
            ways.append((parent, obj))

    target_col = collection or scene.collection
    created = []
    for parent, obj in ways:
        data = obj.data.copy()
        data.type = 'POINT'
        data.diffuse_factor = 0.
        data.transmission_factor = 0.
        data.volume_factor = 0.
        data.specular_factor = 1.
        data.use_shadow = False
        data.use_custom_distance = True
        data.cutoff_distance = float(cutoff_distance)
        twin = bpy.data.objects.new('Water glint ' + obj.name, data)
        target_col.objects.link(twin)
        twin.matrix_local = obj.matrix_world.copy()
        twin.parent = parent
        twin.light_linking.receiver_collection = only
        twin['ne_water_glint'] = True
        made(twin, 'water glint', **json.loads(sea.get('nengine_made', '{"from":{}}'))['from'])
        created.append(twin)
    return tuple(created)
