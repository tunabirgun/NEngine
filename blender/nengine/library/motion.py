# SPDX-License-Identifier: GPL-3.0-or-later
"""Random access playback with native actions, shape keys and Geometry Nodes."""
import math

import bpy
from bpy_extras.anim_utils import action_ensure_channelbag_for_slot
import numpy as np

from .nodes import Graph, drive, image


def instances(obj):
    return sorted((c for c in obj.children if c.type == 'MESH'), key=lambda c: c.name) if obj.get('copies') else [obj]


def action(obj, values, step, loop):
    values = np.vstack((values, values[:1] if loop else values[-1:]))
    q = values[:, 3:7]
    q[1:] *= np.cumprod(np.where((q[:-1] * q[1:]).sum(axis=1) < 0, -1, 1))[:, None]
    obj.rotation_mode = 'QUATERNION'
    clip = bpy.data.actions.new(obj.name)
    slot = clip.slots.new(obj.id_type, obj.name)
    bag = action_ensure_channelbag_for_slot(clip, slot)
    times = bpy.context.scene.frame_start + np.arange(len(values)) * step
    modes = bpy.types.Keyframe.bl_rna.properties['interpolation'].enum_items
    interpolation = np.full(len(times), modes['LINEAR'].value, 'i')
    # A new leaf starts at canopy height. Never draw a trip back up from the ground.
    reset = np.linalg.norm(np.diff(values[:, :3], axis=0), axis=1) > 0.35
    interpolation[:-1][reset] = modes['CONSTANT'].value
    for name, start, size in [('location', 0, 3), ('rotation_quaternion', 3, 4), ('scale', 7, 3)]:
        for index in range(size):
            channel = values[:, start + index]
            if np.ptp(channel) < 1e-7:
                getattr(obj, name)[index] = channel[0]
                continue
            curve = bag.fcurves.new(name, index=index)
            points = curve.keyframe_points
            points.add(len(times))
            points.foreach_set('co', np.column_stack((times, channel)).astype('f').ravel())
            points.foreach_set('interpolation', interpolation)
            if loop:
                curve.modifiers.new('CYCLES')
    anim = obj.animation_data_create()
    anim.action, anim.action_slot = clip, slot


def shape(obj, name, offset, expression):
    basis = obj.data.shape_keys.reference_key
    points = np.empty(len(basis.data) * 3, 'f')
    basis.data.foreach_get('co', points)
    key = obj.shape_key_add(name=name, from_mix=False)
    key.data.foreach_set('co', (points.reshape(-1, 3) + offset).astype('f').ravel())
    key.slider_min = -1
    drive(key, expression, 'value')


def harmonic(obj, spec, data, phase):
    obj.shape_key_add(name='Basis')
    if spec['kind'] == 'flame':
        offsets = data.reshape(6, -1, 3)
        for i, ratio in enumerate((1, 0.61, 0.53)):
            cycles = round(spec['pulse'] * spec['seconds'] * ratio)
            for j, fn in enumerate(('cos', 'sin')):
                shape(obj, f'Pulse {i+1} {fn}', offsets[i*2+j], f'{fn}({cycles}*{phase})')
        return
    # Stokes harmonics with phase correction for a continuous loop.
    values = data.reshape(-1, 26)
    depth = obj.data.attributes.new('Water depth', 'FLOAT', 'POINT')
    depth.data.foreach_set('value', values[:, 1].copy())
    for i, omega in enumerate(spec['omega']):
        phi, amp, wave = values[:, 2+i*3:5+i*3].T
        if not amp.any():
            continue
        for h in (1, 2):
            gain = values[:, 0] * (amp if h == 1 else -0.5 * amp**2 * wave)
            for fn, factor in [('cos', np.sin(phi) if h == 1 else np.cos(2*phi)),
                               ('sin', -np.cos(phi) if h == 1 else np.sin(2*phi))]:
                d = np.zeros((len(phi), 3), 'f')
                d[:, 2] = gain * factor
                f = omega * h * spec['seconds'] / math.tau
                # Keep wave amplitude through the seam. Distribute phase correction
                # over the second half and close the fundamental and overtone together.
                correction = h * (round(f/h) - f/h)
                angle = f'{f:.9g}*{phase}+{correction:.9g}*2*pi*smoothstep(pi,2*pi,{phase})'
                shape(obj, f'Wave {i+1}.{h} {fn}', d, f'{fn}({angle})')


def field(obj, spec, data, step):
    kind, count, rows = spec['kind'], spec['count'], spec['frames']
    planes = data.size // (count * rows * 4)
    pixels = data.reshape(rows, count, planes, 4).transpose(2, 0, 1, 3).reshape(-1, count, 4)
    tex = image(obj.name + ' samples', pixels)
    tree = bpy.data.node_groups.new(obj.name, 'GeometryNodeTree')
    for side in ('INPUT', 'OUTPUT'):
        tree.interface.new_socket(name='Geometry', in_out=side, socket_type='NodeSocketGeometry')
    g = Graph(tree)
    m, v = g.math, g.vec
    geometry = g.node('NodeGroupInput').outputs[0]
    index = g.node('GeometryNodeInputIndex').outputs[0]
    frame = g.node('GeometryNodeInputSceneTime').outputs['Frame']
    t = m('MULTIPLY', m('SUBTRACT', frame, bpy.context.scene.frame_start), 1/step)
    if planes == 3:
        index = m('FLOOR', m('MULTIPLY', index, 0.25))
    x = m('MULTIPLY', m('ADD', index, 0.5), 1/count)

    def row(at):
        return m('FLOORED_MODULO', at, rows) if spec['loop'] else m('MINIMUM', rows-1, m('MAXIMUM', 0, at))

    lower = m('FLOOR', t)
    fraction = m('FRACT', t)
    pair = [row(lower), row(m('ADD', lower, 1))]

    def read(i):
        # Exact texel reads, then interpolate in time only. The texture wraps by plane.
        def fetch(y):
            coord = g.xyz(x, m('MULTIPLY', m('ADD', y, i*rows + 0.5), 1/(rows*planes)), 0)
            return g.node('GeometryNodeImageTexture', {0: tex, 1: coord}, interpolation='Closest').outputs
        (a, u), (b, w) = map(fetch, pair)
        delta = v('SUBTRACT', b, a)
        value = v('ADD', a, v('SCALE', delta, fraction))
        return value, m('ADD', u, m('MULTIPLY', m('SUBTRACT', w, u), fraction)), delta

    def store(geo, name, value, dtype='FLOAT'):
        return g.node('GeometryNodeStoreNamedAttribute', {0: geo, 2: name, 3: value},
                      data_type=dtype, domain='POINT').outputs[0]

    pos, alpha, delta = read(0)
    volume = None
    if planes == 3:
        axis, width, _ = read(1)
        color, extra, _ = read(2)
        if 'sparkWidth' in spec:
            # Integrate exponential drag between exact endpoints. A two-sample life
            # has zero decay and the safe divide leaves its linear segment intact.
            span = m('SUBTRACT', m('EXPONENT', width), 1)
            part = m('SUBTRACT', m('EXPONENT', m('MULTIPLY', width, fraction)), 1)
            bend = m('DIVIDE', m('SUBTRACT', part, m('MULTIPLY', fraction, span)), span)
            pos = v('ADD', pos, v('SCALE', v('SUBTRACT', delta, g.xyz(0, 0, extra)), bend))
            width, extra = spec['sparkWidth'], 0
        geometry = store(geometry, 'Tint', color, 'FLOAT_VECTOR')
        geometry = store(geometry, 'Profile', extra)
        if kind == 'bead':
            # Exact ballistic sag relative to the chord, z(t) = z0 - g t²/2.
            bend = m('MULTIPLY', 4.905/spec['fps']**2, m('MULTIPLY', fraction, m('SUBTRACT', 1, fraction)))
            falling = m('COMPARE', extra, -1, 0.01)
            pos = v('ADD', pos, g.xyz(0, 0, m('MULTIPLY', bend, falling)))
        if kind in ('smokeCloud', 'vapor', 'trainSmokePuff', 'trainSteamPuff'):
            geometry = store(geometry, 'Parcel', axis, 'FLOAT_VECTOR')
            axis = (0, 0, 0)
        if kind in ('puff', 'vapor', 'smokeCloud', 'trainSmokePuff', 'trainSteamPuff'):
            # Compute the density grid only when the volume switch is enabled.
            volume = g.node('GeometryNodeSetPosition', {0: geometry, 2: pos}).outputs[0]
            volume = store(volume, 'Radius', m('MULTIPLY', width, m('MINIMUM', 1, m('MULTIPLY', 8, alpha))))
            corner_id = g.node('GeometryNodeInputIndex').outputs[0]
            first = m('LESS_THAN', m('MODULO', corner_id, 4), 1)
            points = g.node('GeometryNodeMeshToPoints', {'Mesh': volume, 'Selection': first}).outputs[0]
            radius = g.node('GeometryNodeInputNamedAttribute', {'Name': 'Radius'}, data_type='FLOAT').outputs[0]
            grid = g.node('GeometryNodePointsToVolume', {'Points': points, 'Radius': radius, 'Voxel Amount': 72})
            material = bpy.data.materials.new(obj.name + ' mist')
            material.node_tree.nodes.clear()
            mg = Graph(material.node_tree)
            point = mg.node('ShaderNodeNewGeometry').outputs['Position']
            noise = mg.node('ShaderNodeTexNoise', {0: point, 'Scale': 9, 'Detail': 4}).outputs[0]
            pattern = mg.math('MAXIMUM', 0, mg.math('SUBTRACT', noise, 0.36))
            density = mg.node('ShaderNodeVolumeInfo').outputs['Density']
            scatter = mg.node('ShaderNodeVolumeScatter', {'Color': (0.74, 0.78, 0.85, 1),
                              'Density': mg.math('MULTIPLY', pattern, mg.math('MULTIPLY', density, 1.4))})
            mg.node('ShaderNodeOutputMaterial', {'Volume': scatter.outputs[0]})
            volume = g.node('GeometryNodeSetMaterial', {'Geometry': grid.outputs[0], 'Material': material}).outputs[0]
        corner = g.node('GeometryNodeInputPosition').outputs[0]
        dx, _, dy = g.split(corner)
        if kind in ('smokeCloud', 'vapor', 'trainSmokePuff', 'trainSteamPuff'):
            if kind == 'vapor':
                dy = m('MULTIPLY', dy, g.split(g.node('GeometryNodeInputNamedAttribute',
                             {'Name': 'Parcel'}, data_type='FLOAT_VECTOR').outputs[0])[2])
            c, s = m('COSINE', extra), m('SINE', extra)
            dx, dy = (m('SUBTRACT', m('MULTIPLY', c, dx), m('MULTIPLY', s, dy)),
                      m('ADD', m('MULTIPLY', s, dx), m('MULTIPLY', c, dy)))
        if kind == 'ring':
            offset = v('SCALE', g.xyz(dx, dy, 0), m('MULTIPLY', width, 1.2))
        else:
            if kind == 'slick':
                normal = (0, 0, 1)
            else:
                camera = g.node('GeometryNodeInputActiveCamera').outputs[0]
                rotation = g.node('GeometryNodeObjectInfo', {0: camera}, transform_space='RELATIVE').outputs['Rotation']
                normal = g.node('FunctionNodeRotateVector', {0: (0, 0, 1), 1: rotation}).outputs[0]
            # Project the half-axis on the image plane, with a fallback for round puffs.
            guide = v('CROSS_PRODUCT', normal, axis)
            fallback = v('CROSS_PRODUCT', normal, (0, 0, 1))
            blend = m('LESS_THAN', v('LENGTH', guide), 1e-7)
            # A downward camera needs a different fallback from a horizontal one.
            side = v('CROSS_PRODUCT', normal, (1, 0, 0))
            fallback = v('ADD', fallback, v('SCALE', side, m('LESS_THAN', v('LENGTH', fallback), 1e-6)))
            tangent = v('NORMALIZE', v('ADD', guide, v('SCALE', fallback, blend)))
            along = v('CROSS_PRODUCT', tangent, normal)
            offset = v('ADD', v('SCALE', tangent, m('MULTIPLY', width, dx)),
                       v('SCALE', v('ADD', axis, v('SCALE', along, width)), dy))
        pos = v('ADD', pos, offset)
    geometry = store(geometry, 'Density', alpha)
    output = g.node('GeometryNodeSetPosition', {0: geometry, 2: pos}).outputs[0]
    if volume:
        output = g.node('GeometryNodeSwitch', {1: output, 2: volume}, input_type='GEOMETRY',
                        name='Smoke volume', label='Smoke volume').outputs[0]
    g.node('NodeGroupOutput', {0: output})
    obj.modifiers.new('Element', 'NODES').node_group = tree
    if planes == 3:
        obj.visible_shadow = False


def animate(obj, spec, data):
    render = bpy.context.scene.render
    rate = render.fps / render.fps_base
    step = rate / spec['fps']
    period = spec['seconds'] * rate
    phase = f'(2*pi*fmod(frame-{bpy.context.scene.frame_start},{period:.9g})/{period:.9g})'
    kind = obj['element'] = spec['kind']
    if kind in ('flame', 'waves'):
        harmonic(obj, spec, data, phase)
    elif kind == 'transform':
        targets = instances(obj)
        if len(targets) != spec['count']:
            raise ValueError('Instance count changed')
        for target, values in zip(targets, data.reshape(spec['frames'], len(targets), 10).transpose(1, 0, 2)):
            action(target, values, step, spec['loop'])
    else:
        field(obj, spec, data, step)
