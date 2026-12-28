# SPDX-License-Identifier: GPL-3.0-or-later
"""Standard animated 3D candle flame: teardrop, blue root, charred wick, glowing wax top, loopable flicker & draught."""
import math
from math import cos, pi, radians, sin

import bpy
from mathutils import Vector
import numpy as np

from .. import own
from ..library import LUMENS_PER_WATT
from ..library.motion import shape
from ..library.nodes import Graph, drive
from ..options import Field
from .lighting import _stamp_lamp, link_receivers, own_fixture

TAU = math.tau
_GLOW_REF_HEIGHT = 0.038
_GLOW_REF_REACH = 0.120

# True-unit flame option table and presets (keeps options/__init__.py untouched for parallel work).
FLAME = (
    Field('height', 'Height', 'm', (0.015, 0.085), 0.038, 'Flame', 2,
          {'Steady': 0.036, 'Drafty': 0.042, 'Tall Taper': 0.054, 'Low Stub': 0.024},
          'Total height of the teardrop flame from base to tip'),
    Field('draught', 'Draught', '%', (0.0, 100.0), 18.0, 'Flame', 2,
          {'Steady': 4.0, 'Drafty': 68.0, 'Tall Taper': 14.0, 'Low Stub': 22.0},
          'Lean the flame downwind and strengthen lateral sway'),
    Field('draught_angle', 'Draught Angle', 'rad', (-pi, pi), 0.35, 'Flame', 3,
          {'Drafty': 0.15}, 'Horizontal direction in which the draught pushes the flame'),
    Field('flicker', 'Flicker', '%', (0.0, 100.0), 28.0, 'Flame', 2,
          {'Steady': 8.0, 'Drafty': 75.0, 'Tall Taper': 22.0, 'Low Stub': 40.0},
          'Amplitude of loopable flame stretch, sway and light pulse'),
    Field('loop_length', 'Loop Length', 's', (1.0, 60.0), 6.0, 'Timing', 3,
          {'Steady': 8.0, 'Drafty': 4.0}, 'Exact repeat period so the first and last frames match'),
)
FLAME_DEFAULTS = {f.name: f.default for f in FLAME}
FLAME_PRESETS = tuple(dict.fromkeys(['Default'] + [p for f in FLAME for p in f.presets]))


def flame_preset(name=None):
    if name and name not in FLAME_PRESETS:
        raise ValueError(f'Unknown flame preset: {name}')
    return {f.name: f.presets.get(name, f.default) for f in FLAME}


def _ramp(g, x, a, b, lo=0.0, hi=1.0):
    return g.node('ShaderNodeMapRange', {
        0: x, 1: a, 2: b, 3: lo, 4: hi,
    }, interpolation_type='SMOOTHSTEP', clamp=True).outputs[0]


def _mix_v(g, t, a, b):
    n = g.node('ShaderNodeMix', data_type='VECTOR', clamp_factor=True)
    for val, sock in ((t, n.inputs[0]), (a, n.inputs[4]), (b, n.inputs[5])):
        g.connect(val, sock)
    return n.outputs[1]


def _candle_flame_group():
    """Shared shader group for a physical slender teardrop candle flame: faint blue base edge,
    translucent dark zone around the wick, yellow-orange body brightest in the upper middle, soft orange tip."""
    existing = own.find(bpy.data.node_groups, 'NE_CandleFlame')
    if existing is not None:
        return existing
    tree = bpy.data.node_groups.new('NE_CandleFlame', 'ShaderNodeTree')
    for name, stype, default in (
        ('Gain', 'NodeSocketFloat', 1.0),
        ('Scale', 'NodeSocketFloat', float(LUMENS_PER_WATT)),
    ):
        s = tree.interface.new_socket(name=name, in_out='INPUT', socket_type=stype)
        s.default_value = default
    tree.interface.new_socket(name='Shader', in_out='OUTPUT', socket_type='NodeSocketShader')

    g = Graph(tree)
    m, v = g.math, g.vec
    gi = g.node('NodeGroupInput').outputs

    _, k, _ = g.split(g.node('ShaderNodeTexCoord').outputs['UV'])
    geo = g.node('ShaderNodeNewGeometry').outputs
    face = m('ABSOLUTE', v('DOT_PRODUCT', geo['Normal'], geo['Incoming']))
    side = m('SQRT', m('MAXIMUM', 0.0, m('SUBTRACT', 1.0, m('MULTIPLY', face, face))))

    # Faint misty sapphire-blue premixed zone ONLY at the very lowest edge (k < 0.16), zero sharp painted outline.
    lit = _ramp(g, k, 0.10, 0.36)
    blue_soft = m('MULTIPLY', _ramp(g, side, 0.12, 0.78, 0.35, 1.0), m('SUBTRACT', 1.0, _ramp(g, k, 0.07, 0.20)))
    blue_root = _mix_v(g, blue_soft, (0.014, 0.045, 0.28), (0.048, 0.22, 1.15))

    # Yellow-to-orange luminous body: brightest creamy yellow in the UPPER MIDDLE (k ~ 0.44..0.74),
    # rich glowing yellow-to-orange over most of the body, tapering into a soft orange tip (k > 0.68).
    upper_mid = m('MULTIPLY', _ramp(g, k, 0.30, 0.56), m('SUBTRACT', 1.0, _ramp(g, k, 0.64, 0.88)))
    core_mask = m('MULTIPLY', upper_mid, _ramp(g, face, 0.48, 0.92))
    side_orange = _ramp(g, side, 0.36, 0.92)
    tip_t = _ramp(g, k, 0.66, 0.98)

    # AgX-calibrated blackbody radiance: stays vibrant golden yellow -> warm orange instead of pale white.
    core_col = (4.4, 2.95, 0.24)      # brightest creamy yellow upper-middle core
    body_mid = (2.7, 1.32, 0.014)     # vibrant golden yellow over most of body
    mantle_col = (2.15, 0.60, 0.004)  # warm glowing orange mantle / rim
    tip_col = (1.65, 0.34, 0.002)     # soft orange tip

    luminous = _mix_v(g, core_mask, _mix_v(g, side_orange, body_mid, mantle_col), core_col)
    body_col = _mix_v(g, tip_t, luminous, tip_col)
    col = _mix_v(g, lit, blue_root, body_col)

    # Dimmer, see-through vapor cone around the dark wick (k < 0.36), faint soft blue base, feathered rim & tip.
    wick_clear = m('MULTIPLY', m('SUBTRACT', 1.0, _ramp(g, k, 0.06, 0.36)), _ramp(g, face, 0.15, 0.85))
    base_alpha = m('ADD', 0.12, m('MULTIPLY', 0.84, lit))
    alpha = m('MULTIPLY',
              m('SUBTRACT', base_alpha, m('MULTIPLY', wick_clear, 0.52)),
              m('MULTIPLY', _ramp(g, face, 0.02, 0.34), m('SUBTRACT', 1.0, _ramp(g, k, 0.82, 1.0))))
    alpha = m('MAXIMUM', 0.0, m('MINIMUM', 1.0, alpha))

    strength = m('DIVIDE', gi['Gain'], m('MAXIMUM', gi['Scale'], 1e-4))
    emit = g.node('ShaderNodeEmission', {0: col, 1: strength}).outputs[0]
    clear = g.node('ShaderNodeBsdfTransparent').outputs[0]
    mixed = g.node('ShaderNodeMixShader', {0: alpha, 1: clear, 2: emit}).outputs[0]
    g.node('NodeGroupOutput', {'Shader': mixed})
    return own.stamp(tree)


def _candle_glow_group():
    """Shared view-independent isotropic 3D optical halo around the teardrop flame.

    Uses a front-facing smooth sphere centered on the flame heart with perpendicular ray-to-center
    distance `r_perp = |P_obj x I_obj|`, so the glow is strictly round in every view (side, above,
    close, far, ortho or perspective), fades smoothly to exact zero before the sphere silhouette
    and extends smoothly below the flame foot and in front of the candle top with zero horizontal cut-off.
    """
    existing = own.find(bpy.data.node_groups, 'NE_CandleGlow')
    if existing is not None:
        return existing
    tree = bpy.data.node_groups.new('NE_CandleGlow', 'ShaderNodeTree')
    for name, stype, default in (
        ('Height', 'NodeSocketFloat', _GLOW_REF_HEIGHT),
        ('Reach', 'NodeSocketFloat', _GLOW_REF_REACH),
        ('Gain', 'NodeSocketFloat', 1.0),
        ('Scale', 'NodeSocketFloat', float(LUMENS_PER_WATT)),
    ):
        s = tree.interface.new_socket(name=name, in_out='INPUT', socket_type=stype)
        s.default_value = default
    tree.interface.new_socket(name='Shader', in_out='OUTPUT', socket_type='NodeSocketShader')

    g = Graph(tree)
    m, v = g.math, g.vec
    gi = g.node('NodeGroupInput').outputs

    # True view-ray perpendicular distance to the flame heart (0, 0, 0) in canonical object space.
    p_obj = g.node('ShaderNodeTexCoord').outputs['Object']
    inc_w = g.node('ShaderNodeNewGeometry').outputs['Incoming']
    inc_obj = v('NORMALIZE', g.node('ShaderNodeVectorTransform', {0: inc_w},
                vector_type='VECTOR', convert_from='WORLD', convert_to='OBJECT').outputs[0])
    d = v('LENGTH', v('CROSS_PRODUCT', p_obj, inc_obj))

    # Pure isotropic radial falloff: gentle inner aura + wide atmospheric halo fading smoothly to 0
    # strictly inside `0.965 * Reach` (before polygonal chord midpoints reach the silhouette!),
    # calibrated so the delicate blue root and dark charred wick remain crisp without any y cut-off.
    glow = m('ADD',
             m('MULTIPLY', 0.048, m('EXPONENT', m('DIVIDE', d, -0.022))),
             m('MULTIPLY', 0.042, m('EXPONENT', m('DIVIDE', d, -0.050))))
    safe_reach = m('MAXIMUM', m('MULTIPLY', gi['Reach'], 0.965), 0.02)
    fall = m('POWER', m('MAXIMUM', 0.0, m('SUBTRACT', 1.0, m('DIVIDE', d, safe_reach))), 2.6)
    level = m('DIVIDE', m('MULTIPLY', m('MULTIPLY', glow, fall), gi['Gain']),
              m('MAXIMUM', gi['Scale'], 1e-4))
    emit = g.node('ShaderNodeEmission', {0: (1.0, 0.46, 0.05, 1.0), 1: level}).outputs[0]
    clear = g.node('ShaderNodeBsdfTransparent').outputs[0]
    added = g.node('ShaderNodeAddShader', {0: clear, 1: emit}).outputs[0]
    g.node('NodeGroupOutput', {'Shader': added})
    return own.stamp(tree)


def flame_material(*, photometric=True, label='NE_CandleFlame_Mat'):
    """Return a material using the shared `NE_CandleFlame` node group."""
    mat = own.find(bpy.data.materials, label)
    if mat is not None:
        return mat
    mat = bpy.data.materials.new(label)
    mat.node_tree.nodes.clear()
    mat.surface_render_method = 'BLENDED'
    mat.use_backface_culling = True
    mat.use_transparent_shadow = False
    g = Graph(mat.node_tree)
    gain_attr = g.node('ShaderNodeAttribute', attribute_type='OBJECT', attribute_name='gain').outputs['Fac']
    gain = g.math('ADD', gain_attr, g.math('LESS_THAN', gain_attr, 0.001))
    grp = g.node('ShaderNodeGroup', {
        'Gain': gain,
        'Scale': float(LUMENS_PER_WATT) if photometric else 1.0,
    }, node_tree=_candle_flame_group(), name='NE_FlameGroup')
    g.node('ShaderNodeOutputMaterial', {0: grp.outputs['Shader']})
    return own.stamp(mat)


def halo_material(*, height=_GLOW_REF_HEIGHT, reach=_GLOW_REF_REACH, photometric=True, label='NE_CandleGlow_Mat'):
    """Return an additive isotropic halo material using the shared `NE_CandleGlow` node group."""
    mat = own.find(bpy.data.materials, label)
    if mat is not None:
        return mat
    mat = bpy.data.materials.new(label)
    mat.node_tree.nodes.clear()
    mat.surface_render_method = 'BLENDED'
    mat.use_backface_culling = True
    mat.use_transparent_shadow = False
    g = Graph(mat.node_tree)
    gain_attr = g.node('ShaderNodeAttribute', attribute_type='OBJECT', attribute_name='gain').outputs['Fac']
    gain = g.math('ADD', gain_attr, g.math('LESS_THAN', gain_attr, 0.001))
    grp = g.node('ShaderNodeGroup', {
        'Height': float(height),
        'Reach': float(reach),
        'Gain': gain,
        'Scale': float(LUMENS_PER_WATT) if photometric else 1.0,
    }, node_tree=_candle_glow_group(), name='NE_GlowGroup')
    g.node('ShaderNodeOutputMaterial', {0: grp.outputs['Shader']})
    return own.stamp(mat)


def glow_sphere_mesh(name, radius=_GLOW_REF_REACH, rings=18, segs=28):
    """Smooth outward-facing sphere centered at (0, 0, 0) for view-independent isotropic flame halo."""
    verts = [(0.0, 0.0, -radius)]
    for ir in range(1, rings):
        phi = -0.5 * pi + pi * ir / rings
        c_p, s_p = cos(phi), sin(phi)
        for j in range(segs):
            a = TAU * j / segs
            verts.append((radius * c_p * cos(a), radius * c_p * sin(a), radius * s_p))
    top_i = len(verts)
    verts.append((0.0, 0.0, radius))
    faces = []
    # Bottom cap (outward normal pointing -Z).
    for j in range(segs):
        jn = (j + 1) % segs
        faces.append((0, 1 + jn, 1 + j))
    # Middle bands (outward normals).
    for ir in range(rings - 2):
        r0 = 1 + ir * segs
        r1 = r0 + segs
        for j in range(segs):
            jn = (j + 1) % segs
            faces.append((r0 + j, r0 + jn, r1 + jn, r1 + j))
    # Top cap (outward normal pointing +Z).
    last = 1 + (rings - 2) * segs
    for j in range(segs):
        jn = (j + 1) % segs
        faces.append((last + j, last + jn, top_i))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.shade_smooth()
    return own.stamp(mesh)


def wick_material(*, photometric=True, label='NE_CandleWick_Mat'):
    """Charred dark braided wick with a tiny cherry-orange glowing ember tip."""
    mat = own.find(bpy.data.materials, label)
    if mat is not None:
        return mat
    mat = bpy.data.materials.new(label)
    mat.node_tree.nodes.clear()
    g = Graph(mat.node_tree)
    m = g.math
    _, v_uv, _ = g.split(g.node('ShaderNodeTexCoord').outputs['UV'])
    ember = _ramp(g, v_uv, 0.80, 0.96)
    scale = float(LUMENS_PER_WATT) if photometric else 1.0
    v_glow = g.value('NE_WickGlow', 1.0)
    bsdf = g.node('ShaderNodeBsdfPrincipled', {
        'Base Color': (0.004, 0.003, 0.003, 1.0),
        'Roughness': 0.96,
        'Specular IOR Level': 0.0,
        'Emission Color': (1.0, 0.20, 0.015, 1.0),
        'Emission Strength': m('DIVIDE', m('MULTIPLY', m('MULTIPLY', ember, 3.0), v_glow), scale),
    })
    g.node('ShaderNodeOutputMaterial', {0: bsdf.outputs['BSDF']})
    mat['ne_base_wick_glow'] = 1.0
    return own.stamp(mat)


def lit_wax(candle_obj, *, top_z=None, depth=0.024, strength=1.95, photometric=True):
    """Add warm internal glow through the upper 2 to 3 cm of a lit beeswax candle column.

    Preserves the candle's Principled BSDF and tints the internal transmission by the wax's own
    base colour (molten ruby on red wax, warm golden honey on natural beeswax).
    """
    if candle_obj is None or candle_obj.type != 'MESH' or not candle_obj.data.materials:
        return None
    mat = candle_obj.data.materials[0]
    if mat.users > 1:
        mat = mat.copy()
        candle_obj.data.materials[0] = mat
    tree = mat.node_tree
    if top_z is None:
        zs = [v.co.z for v in candle_obj.data.vertices]
        top_z = max(zs) if zs else 0.0

    # Update in place if already attached.
    if tree.nodes.get('NE_WaxGlowTop') is not None:
        tree.nodes['NE_WaxGlowTop'].outputs[0].default_value = float(top_z)
        tree.nodes['NE_WaxGlowDepth'].outputs[0].default_value = max(0.004, float(depth))
        tree.nodes['NE_WaxGlowStrength'].outputs[0].default_value = float(strength)
        return mat

    bsdf = next((n for n in tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
    if bsdf is None:
        return mat
    g = Graph(tree)
    m = g.math
    _, _, z = g.split(g.node('ShaderNodeTexCoord').outputs['Object'])
    v_top = g.value('NE_WaxGlowTop', float(top_z))
    v_depth = g.value('NE_WaxGlowDepth', max(0.004, float(depth)))
    v_str = g.value('NE_WaxGlowStrength', float(strength))

    # Read wax base colour and filter through warm 1850 K candlelight absorption:
    # red pillar glows molten ruby, natural cream beeswax glows deep honey-amber.
    raw_c = tuple(mat.get('ne_base_color', bsdf.inputs['Base Color'].default_value[:3]))
    wax_top = (min(1.0, raw_c[0] * 1.55 + 0.14), min(1.0, raw_c[1] * 0.64 + 0.015), min(1.0, raw_c[2] * 0.11))
    wax_low = (min(1.0, raw_c[0] * 1.05), min(1.0, raw_c[1] * 0.28), min(1.0, raw_c[2] * 0.025))

    # Distance down from top rim: peaks right below the melt pool, decays smoothly over 2.4 cm.
    down = m('MAXIMUM', 0.0, m('SUBTRACT', v_top, z))
    falloff = m('EXPONENT', m('DIVIDE', m('MULTIPLY', down, -1.0), v_depth))
    facing = g.node('ShaderNodeLayerWeight', {'Blend': 0.45}).outputs['Facing']
    trans = m('MULTIPLY', falloff, m('SUBTRACT', 1.0, m('MULTIPLY', facing, 0.25)))
    hue = _mix_v(g, _ramp(g, down, 0.0, m('MULTIPLY', v_depth, 1.5)), wax_top, wax_low)

    scale = float(LUMENS_PER_WATT) if photometric else 1.0
    g.connect(hue, bsdf.inputs['Emission Color'])
    g.connect(m('DIVIDE', m('MULTIPLY', trans, v_str), scale), bsdf.inputs['Emission Strength'])
    bsdf.inputs['Subsurface Weight'].default_value = max(0.60, float(bsdf.inputs['Subsurface Weight'].default_value))
    bsdf.inputs['Subsurface Radius'].default_value = (0.024, 0.014, 0.005)
    bsdf.inputs['Subsurface Scale'].default_value = 1.0
    mat['ne_base_wax_glow'] = float(strength)
    own.stamp(mat)
    return mat


def drop_mesh(name, height=0.038, radius=None, rows=36, around=28):
    """Slender teardrop candle flame mesh (~3.5:1 height-to-width): round foot, widest at a quarter height, long point."""
    if radius is None:
        radius = height * 0.142
    points, uv, faces = [], [], []
    for i in range(rows + 1):
        k = 0.5 - 0.5 * cos(pi * i / rows)
        r = radius * (k ** 0.35) * ((1.0 - k) ** 0.90) / 0.476
        for j in range(around):
            a = TAU * j / around
            points.append((r * cos(a), r * sin(a), height * k))
            uv.append((j / around, k))
    for i in range(rows):
        for j in range(around):
            n = (j + 1) % around
            faces.append((i * around + j, i * around + n, (i + 1) * around + n, (i + 1) * around + j))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(points, [], faces)
    layer = mesh.uv_layers.new(name='UVMap')
    layer.data.foreach_set('uv', np.array([uv[v.vertex_index] for v in mesh.loops], 'f4').ravel())
    mesh.shade_smooth()
    own.stamp(mesh)
    return mesh, np.array(points, dtype=np.float32)


def wick_mesh(name, height=0.038, radius=0.00072, segments=12, around=8, root_depth=0.008):
    """Curved dark charred candle wick rooted cleanly into the wax pool and curving into the translucent base."""
    wick_h = height * 0.25
    z0 = -abs(float(root_depth))
    points, uv, faces = [], [], []
    for i in range(segments + 1):
        t = i / segments
        z = z0 + (wick_h - z0) * t
        above = max(0.0, z / max(wick_h, 1e-4))
        bend_x = 0.0014 * (above ** 2.2)
        bend_y = 0.0004 * (above ** 2.0)
        r = radius * (1.0 - 0.22 * above)
        for j in range(around):
            a = TAU * j / around
            points.append((bend_x + r * cos(a), bend_y + r * sin(a), z))
            uv.append((j / around, above))
    for i in range(segments):
        for j in range(around):
            n = (j + 1) % around
            faces.append((i * around + j, i * around + n, (i + 1) * around + n, (i + 1) * around + j))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(points, [], faces)
    layer = mesh.uv_layers.new(name='UVMap')
    layer.data.foreach_set('uv', np.array([uv[v.vertex_index] for v in mesh.loops], 'f4').ravel())
    mesh.shade_smooth()
    own.stamp(mesh)
    return mesh


def _clear_drivers(id_block):
    anim = getattr(id_block, 'animation_data', None)
    if anim and anim.drivers:
        for fc in list(anim.drivers):
            anim.drivers.remove(fc)


def _power_expression(energy, flicker, mid, fast, phase, seed):
    amp = 0.14 * flicker
    return (f'{energy:.8g}*(1+{amp:.6g}*sin({mid}*{phase}+{seed:.4g})'
            f'+{amp*0.55:.6g}*sin({fast}*{phase}+{2.1*seed:.4g}))')


def original_dark_candle(lamp, scene, curve):
    """Recognize a daylight-muted candle from files predating driver-aware ownership."""
    root = lamp.parent
    driver = curve.driver
    if (not root or lamp.get('ne_flame_part') != 'light' or not curve.mute or lamp.data.energy != 0
            or driver.type != 'SCRIPTED' or driver.use_self or driver.variables or not driver.is_simple_expression):
        return False
    duration = max(1., min(60., float(root.get('ne_flame_loop_length', 0.))))
    frames = max(2, round(duration * (scene.render.fps / scene.render.fps_base)))
    phase = f'(2*pi*(frame-{scene.frame_start})/{frames})'
    flicker = max(0., min(100., float(root.get('ne_flame_flicker', 0.)))) / 100.
    if not flicker:
        return False
    return driver.expression == _power_expression(
        float(lamp.data.get('ne_base_energy', 0.)), flicker, max(2, round(1.15 * duration)),
        max(3, round(2.35 * duration)), phase, float(root.get('ne_flame_seed', 0.7)))


def update_flame(root, values=None, *, scene=None):
    """Live-update a candle flame rig (height, draught, draught_angle, flicker, loop_length) in < 2 ms."""
    sc = scene or bpy.context.scene
    cfg = {f.name: float(root.get(f'ne_flame_{f.name}', f.default)) for f in FLAME}
    if values:
        for k, val in values.items():
            if k in cfg:
                cfg[k] = float(val)
    for k, val in cfg.items():
        root[f'ne_flame_{k}'] = float(val)

    height = max(0.015, min(0.085, cfg['height']))
    base_h = float(root.get('ne_flame_base_height', 0.038))
    h_scale = height / max(base_h, 1e-4)
    draught_f = max(0.0, min(100.0, cfg['draught'])) / 100.0
    angle = cfg['draught_angle']
    flick_f = max(0.0, min(100.0, cfg['flicker'])) / 100.0
    loop_s = max(1.0, min(60.0, cfg['loop_length']))

    fps = (sc.render.fps / sc.render.fps_base) if sc else 24.0
    start = sc.frame_start if sc else 1
    loop_frames = max(2, round(loop_s * fps))
    phase_expr = f'(2*pi*(frame-{start})/{loop_frames})'
    seed = float(root.get('ne_flame_seed', 0.7))

    # Integer cycle counts guarantee exact seamless loop: frame(start) == frame(start + loop_frames).
    c_slow = max(1, round(0.45 * loop_s))
    c_mid = max(2, round(1.15 * loop_s))
    c_fast = max(3, round(2.35 * loop_s))

    body = next((c for c in root.children if c.get('ne_flame_part') == 'body'), None)
    wick = next((c for c in root.children if c.get('ne_flame_part') == 'wick'), None)
    glow = next((c for c in root.children if c.get('ne_flame_part') == 'glow'), None)
    lamp = next((c for c in root.children if c.get('ne_flame_part') == 'light'), None)

    lean_mag = 0.42 * draught_f
    lx, ly = lean_mag * cos(angle), lean_mag * sin(angle)
    sway_amp = (0.04 + 0.22 * draught_f) * (0.35 + 0.65 * flick_f)
    stretch_amp = 0.14 * flick_f

    if body is not None:
        _clear_drivers(body)
        body.scale = (h_scale, h_scale, h_scale)
        # Seamless vertical stretch flicker driven around h_scale.
        fc = body.driver_add('scale', 2)
        fc.driver.expression = (
            f'{h_scale:.6g}*(1+{stretch_amp:.6g}*sin({c_mid}*{phase_expr}+{seed:.4g})'
            f'+{stretch_amp*0.55:.6g}*sin({c_fast}*{phase_expr}+{2.1*seed:.4g}))'
        )
        if body.data.shape_keys:
            sk = body.data.shape_keys
            _clear_drivers(sk)
            for name, expr in (
                ('Lean across', f'{lx:.6g}+{sway_amp:.6g}*sin({c_slow}*{phase_expr}+{seed:.4g})'
                                f'+{sway_amp*0.45:.6g}*sin({c_fast}*{phase_expr}+{3.1*seed:.4g})'),
                ('Lean along', f'{ly:.6g}+{sway_amp*0.85:.6g}*sin({c_mid}*{phase_expr}+{1.7*seed:.4g})'),
            ):
                kb = sk.key_blocks.get(name)
                if kb is not None:
                    drive(kb, expr, 'value')
                    kb.value = lx if name == 'Lean across' else ly
        body['gain'] = 1.0

    if wick is not None:
        wick.scale = (h_scale, h_scale, h_scale)

    if glow is not None:
        g_scale = height / _GLOW_REF_HEIGHT
        glow.scale = (g_scale, g_scale, g_scale)
        glow.location = (0.35 * lx * height, 0.35 * ly * height, 0.58 * height)
        glow['gain'] = 1.0

    if lamp is not None:
        dark = bool(lamp.data.get('ne_practical_switched') and lamp.data.energy == 0.)
        _clear_drivers(lamp.data)
        base_energy = float(lamp.get('ne_flame_base_energy', 16.0 / LUMENS_PER_WATT)) * (h_scale ** 1.35)
        lamp.data['ne_base_energy'] = base_energy
        lamp.data.energy = 0. if dark else base_energy
        lamp.location = (0.30 * lx * height, 0.30 * ly * height, 0.45 * height)
        if flick_f > 1e-4:
            drive(lamp.data, _power_expression(base_energy, flick_f, c_mid, c_fast, phase_expr, seed), 'energy')
            if dark:
                own.energy_curve(lamp.data).mute = True
        _stamp_lamp(lamp.data)
    return cfg


def candle_flame(
    collection,
    location=(0.0, 0.0, 0.0),
    *,
    height=0.038,
    draught=18.0,
    draught_angle=0.35,
    flicker=28.0,
    loop_length=6.0,
    camera=None,
    light=True,
    energy=16.0,
    photometric=True,
    candle_obj=None,
    seed=0.7,
    name='CandleFlame',
    scene=None,
):
    """Create the standard NEngine animated teardrop candle flame with dark wick, glow halo and soft light.

    When `candle_obj` is provided, also illuminates the upper 2 to 3 cm of beeswax beneath the flame
    and excludes the candle's own wax from blocking its flame shadow.
    """
    root = bpy.data.objects.new(name, None)
    root.empty_display_type = 'PLAIN_AXES'
    root.empty_display_size = 0.015
    root.location = Vector(location)
    root['ne_kind'] = 'flame'
    root['ne_flame_base_height'] = float(height)
    root['ne_flame_seed'] = float(seed)
    collection.objects.link(root)

    # 1. Teardrop flame mesh with quadratic lean shape keys.
    f_mesh, rest = drop_mesh(f'{name}_Drop', height=height)
    f_mat = flame_material(photometric=photometric, label='NE_CandleFlame_Photo' if photometric else 'NE_CandleFlame_Disp')
    f_mesh.materials.append(f_mat)
    body = bpy.data.objects.new(f'{name}_Body', f_mesh)
    body.parent = root
    body.visible_shadow = False
    body['ne_flame_part'] = 'body'
    body['ne_practical'] = 'candle'
    body['ne_practical_toggle_vis'] = True
    body['gain'] = 1.0
    collection.objects.link(body)

    body.shape_key_add(name='Basis')
    k2 = (rest[:, 2] / max(height, 1e-4)) ** 2
    for axis, kb_name in ((0, 'Lean across'), (1, 'Lean along')):
        off = np.zeros_like(rest)
        off[:, axis] = height * k2
        kb = body.shape_key_add(name=kb_name, from_mix=False)
        kb.data.foreach_set('co', (rest + off).astype('f4').ravel())
        kb.slider_min = -1.5
        kb.slider_max = 1.5

    # 2. Curved dark charred wick with glowing tip inside the blue root.
    w_mesh = wick_mesh(f'{name}_Wick', height=height)
    w_mesh.materials.append(wick_material(photometric=photometric,
                            label='NE_CandleWick_Photo' if photometric else 'NE_CandleWick_Disp'))
    wick = bpy.data.objects.new(f'{name}_Wick', w_mesh)
    wick.parent = root
    wick.visible_shadow = False
    wick['ne_flame_part'] = 'wick'
    wick['ne_practical'] = 'candle'
    collection.objects.link(wick)

    # 3. View-independent isotropic 3D optical halo sphere centered on the flame heart (zero edge, zero cut-off).
    halo_mesh = glow_sphere_mesh(f'{name}_GlowSphere', radius=_GLOW_REF_REACH)
    halo_mesh.materials.append(halo_material(
        height=_GLOW_REF_HEIGHT, reach=_GLOW_REF_REACH, photometric=photometric,
        label='NE_CandleGlow_Photo' if photometric else 'NE_CandleGlow_Disp',
    ))
    glow = bpy.data.objects.new(f'{name}_Glow', halo_mesh)
    glow.parent = root
    glow.visible_shadow = False
    glow['ne_flame_part'] = 'glow'
    glow['ne_practical'] = 'candle'
    glow['ne_practical_toggle_vis'] = True
    glow['gain'] = 1.0
    collection.objects.link(glow)

    # 4. Paired warm soft-shadow candle point light.
    lamp = None
    if light:
        ld = bpy.data.lights.new(f'{name}_Light', 'POINT')
        ld.color = (1.0, 0.56, 0.18)
        scale = float(LUMENS_PER_WATT) if photometric else 1.0
        ld.energy = float(energy) / scale
        ld.use_shadow = True
        ld.shadow_soft_size = 0.025
        ld['ne_base_energy'] = float(energy) / scale
        ld['ne_base_soft_size'] = 0.025
        own.stamp(ld)
        lamp = bpy.data.objects.new(f'{name}_Light', ld)
        lamp.parent = root
        lamp['ne_flame_part'] = 'light'
        lamp['ne_practical'] = 'candle'
        lamp['flame'] = True
        lamp['radius'] = 0.025
        lamp['ne_flame_base_energy'] = float(energy) / scale
        collection.objects.link(lamp)

    # 5. Upper 2-3 cm translucent warm wax glow; exclude own wax from point 1/r^2 burnout & self-shadow.
    if candle_obj is not None:
        lit_wax(candle_obj, depth=0.024, strength=1.95, photometric=photometric)
        candle_obj['ne_practical'] = 'candle'
        if own.MARK not in candle_obj.data:
            own.stamp(candle_obj.data)
        if lamp is not None:
            own_fixture(lamp, [candle_obj, body, wick, glow], name=f'Own candle blockers {name}')
            link_receivers(lamp, [candle_obj], state='EXCLUDE', name=f'Own candle wax {name}')

    update_flame(root, {
        'height': height, 'draught': draught, 'draught_angle': draught_angle,
        'flicker': flicker, 'loop_length': loop_length,
    }, scene=scene)
    return root


def upgrade_translated_candles(objs, collection, *, camera=None, scene=None, energy=2.8, **flame_kw):
    """Replace flat translated engine `.flame` / `.flameBody` / `.wick` proxies on candle fixtures
    with standard 3D candle flames.

    Matches each flame proxy to the main wax candle column directly beneath it (within 4.5 cm in XY)
    so the upper 2 to 3 cm of beeswax also glows warmly, the flame foot sits cleanly above the wax
    rim with the dark wick rooted in the wax, and the candle does not self-shadow its own flame.
    """
    if bpy.context.view_layer:
        bpy.context.view_layer.update()

    def _is_flame(name):
        return (
            name.endswith('.flame') or '.flame.' in name
            or name.endswith('.flameBody') or '.flameBody.' in name
        )

    def _is_wax_pillar(o):
        low = o.name.lower()
        if any(skip in low for skip in ('drip', 'bead', 'pool', 'saucer', 'snuffer', 'handle')):
            return False
        return (
            low.endswith('.candle') or '.candle.' in low or low.endswith('.wax') or '.wax.' in low
            or any(m and (m.get('ne_material') == 'wax' or m.get('ne_spec') == 'wax') for m in o.data.materials)
        )

    flames = [o for o in objs if o.type == 'MESH' and _is_flame(o.name)]
    wicks = [o for o in objs if o.type == 'MESH' and (o.name.endswith('.wick') or '.wick.' in o.name)]
    candles = [o for o in objs if o.type == 'MESH' and o not in flames and o not in wicks and _is_wax_pillar(o)]
    rigs = []
    for idx, fl in enumerate(flames):
        deps_pts = [fl.matrix_world @ v.co for v in fl.data.vertices]
        if not deps_pts:
            continue
        xs = [p.x for p in deps_pts]
        ys = [p.y for p in deps_pts]
        zs = [p.z for p in deps_pts]
        cx, cy, z0 = 0.5 * (min(xs) + max(xs)), 0.5 * (min(ys) + max(ys)), min(zs)
        h = max(0.030, min(0.055, max(zs) - z0))
        # Find the main wax column whose XY center lies closest to the flame foot.
        wax_obj = None
        wax_top_z = None
        best_score = 1e9
        for c in candles:
            c_pts = [c.matrix_world @ v.co for v in c.data.vertices]
            if not c_pts:
                continue
            cxs = [p.x for p in c_pts]
            cys = [p.y for p in c_pts]
            czs = [p.z for p in c_pts]
            ch = max(czs) - min(czs)
            if ch < 0.025:
                continue
            d = math.hypot(cx - 0.5 * (min(cxs) + max(cxs)), cy - 0.5 * (min(cys) + max(cys)))
            if d < 0.045 and d < best_score:
                best_score = d
                wax_obj = c
                wax_top_z = max(czs)
        # Anchor flame foot 3.5 mm above the wax rim so the flame sits proud and the 8 mm wick roots in wax.
        if wax_top_z is not None and abs(z0 - wax_top_z) < 0.030:
            z0 = wax_top_z + 0.0035
        fl.hide_render = True
        fl.hide_viewport = True
        for wk in wicks:
            w_pts = [wk.matrix_world @ v.co for v in wk.data.vertices]
            if w_pts and math.hypot(cx - w_pts[0].x, cy - w_pts[0].y) < 0.025:
                wk.hide_render = True
                wk.hide_viewport = True
        kw = dict(flame_kw)
        kw.setdefault('height', h)
        kw.setdefault('seed', 0.7 + idx * 1.13)
        rigs.append(candle_flame(
            collection, (cx, cy, z0), camera=camera, candle_obj=wax_obj,
            energy=energy, name=f'{fl.name}_Std', scene=scene, **kw,
        ))
    return rigs


__all__ = (
    'FLAME', 'FLAME_DEFAULTS', 'FLAME_PRESETS', 'candle_flame', 'drop_mesh',
    'flame_material', 'flame_preset', 'halo_material', 'lit_wax', 'update_flame',
    'upgrade_translated_candles', 'wick_material', 'wick_mesh',
)
