# SPDX-License-Identifier: GPL-3.0-or-later
"""Geometry Nodes botanical leaf canopies & tapered branch twigs for `createBotanicalTree`.

Checked existing free / open-source Geometry Nodes setups before authoring:
  - OpenScatter (GitMay3D/OpenScatter, GPL-3.0): general surface scatter, lacks engine-tree lobe
    integration, species leaf prototypes, twig-end sprays, backlit translucency and loopable wind.
  - Modular Tree / MTree (GPL-3.0): generates its own trunk & branch skeleton, which would replace
    the engine's `createBotanicalTree` silhouette instead of preserving it.
  - Shriinivas/geometrynodes & catdev000/GeoNodes (MIT): general node helpers without a botanical
    leaf-canopy rig.

This module provides compact, zero-dependency, shared Geometry Nodes setups:
  - `NE_LeafCanopy`: replaces solid engine canopy lobes with real-size botanical leaf sprays
    clustered at the ends of fine woody shoots (with a simplified `'Far'` level for distant trees).
  - `NE_BranchTwigs`: smoothly extends blunt engine branch ends (`branch.*`, `subBranch.*`,
    `leaderBranch`) into tapering secondary boughs and fine pointed twigs carrying leaf sprays so
    no branch ever ends in a flat cut in mid-air.
  - `NE_LeafShade`: matte-to-satin translucent botanical leaf shader (clamped sheen so leaves next
    to bright streetlamps never burn out white).
"""
import math

import bmesh
import bpy
from bpy_extras.anim_utils import action_get_channelbag_for_slot
from mathutils import Vector

from .. import own
from ..library.nodes import Graph
from ..options import Field
from .made import made
from .wind import Wind, _mark

LEAF_KINDS = ('oak', 'plane', 'linden', 'needle')
DETAIL_LEVELS = ('Near', 'Far')

# Season palettes in linear RGB: (deep_shade, mid_leaf, bright_young, backlit_translucent).
# Calibrated matte-to-satin chlorophyll reflectance so backlit leaves glow rich green/amber without
# clipping white even directly beside a 1,450 lm streetlamp.
SEASON_PALETTES = {
    'Spring': (
        (0.038, 0.105, 0.017),
        (0.078, 0.190, 0.029),
        (0.155, 0.275, 0.038),
        (0.240, 0.375, 0.052),
    ),
    'Summer': (
        (0.020, 0.062, 0.015),
        (0.048, 0.118, 0.024),
        (0.108, 0.172, 0.030),
        (0.185, 0.285, 0.042),
    ),
    'LateSummer': (
        (0.024, 0.056, 0.015),
        (0.062, 0.102, 0.022),
        (0.160, 0.138, 0.026),
        (0.220, 0.240, 0.038),
    ),
    'Autumn': (
        (0.105, 0.044, 0.011),
        (0.255, 0.108, 0.015),
        (0.420, 0.198, 0.022),
        (0.490, 0.250, 0.028),
    ),
    'Evergreen': (
        (0.016, 0.048, 0.016),
        (0.032, 0.078, 0.025),
        (0.058, 0.118, 0.034),
        (0.115, 0.200, 0.046),
    ),
}

# Real botanical leaf lengths (metres) as defaults:
#   Oak: 8-14 cm (0.105 m mean), Plane: 12-20 cm (0.155 m), Linden: 6-12 cm (0.088 m), Needle: 8-13 cm (0.105 m).
FOLIAGE = (
    Field('density', 'Leaf Density', 'count', (40.0, 1200.0), 580.0, 'Foliage', 1,
          {'Oak': 580.0, 'Plane': 280.0, 'Linden': 680.0, 'Pine': 460.0},
          'Leaf spray density across the engine canopy crown'),
    Field('leaf_size', 'Leaf Size', 'm', (0.04, 0.28), 0.105, 'Foliage', 1,
          {'Oak': 0.105, 'Plane': 0.155, 'Linden': 0.088, 'Pine': 0.105},
          'Real leaf or needle-twig length in metres (oak 8-14 cm, plane 12-20 cm, linden 6-12 cm)'),
    Field('detail', 'Canopy Detail', 'choice', DETAIL_LEVELS, 'Near', 'Foliage', 1,
          {'Oak': 'Near', 'Plane': 'Near', 'Linden': 'Near', 'Pine': 'Near'},
          'Near twig-end leaf sprays or simplified Far clusters for distant trees'),
    Field('depth_fill', 'Crown Depth', 'm', (0.02, 0.36), 0.16, 'Foliage', 2,
          {'Oak': 0.16, 'Plane': 0.18, 'Linden': 0.15, 'Pine': 0.14},
          'Volumetric spray depth breaking smooth lobe shells into natural bough clusters'),
    Field('translucency', 'Translucency', '%', (0.0, 80.0), 42.0, 'Foliage', 2,
          {'Oak': 42.0, 'Plane': 44.0, 'Linden': 46.0, 'Pine': 34.0},
          'Share of backlit light shining through thin leaf blades'),
    Field('wind', 'Wind Motion', '%', (0.0, 100.0), 28.0, 'Foliage', 2,
          {'Oak': 28.0, 'Plane': 24.0, 'Linden': 34.0, 'Pine': 18.0},
          'Gentle gust sway and individual leaf flutter amplitude'),
    Field('loop_length', 'Wind Loop', 's', (1.0, 30.0), 6.0, 'Foliage', 3,
          {'Oak': 6.0, 'Plane': 6.0, 'Linden': 6.0, 'Pine': 6.0},
          'Exact seamless animation loop period in seconds'),
    Field('wetness', 'Wetness', '%', (0.0, 100.0), 0.0, 'Foliage', 2,
          {'Oak': 0.0, 'Plane': 0.0, 'Linden': 0.0, 'Pine': 0.0},
          'Rain-damped matte-satin foliage tone (capped shine, zero white burnout)'),
)
FOLIAGE_DEFAULTS = {f.name: f.default for f in FOLIAGE}
FOLIAGE_PRESETS = {
    'Oak':    {'kind': 'oak',    'season': 'Summer',    'density': 580.0, 'leaf_size': 0.105, 'detail': 'Near', 'depth_fill': 0.16, 'translucency': 42.0, 'wind': 28.0, 'loop_length': 6.0},
    'Plane':  {'kind': 'plane',  'season': 'Summer',    'density': 280.0, 'leaf_size': 0.155, 'detail': 'Near', 'depth_fill': 0.18, 'translucency': 44.0, 'wind': 24.0, 'loop_length': 6.0},
    'Linden': {'kind': 'linden', 'season': 'Spring',    'density': 680.0, 'leaf_size': 0.088, 'detail': 'Near', 'depth_fill': 0.15, 'translucency': 46.0, 'wind': 34.0, 'loop_length': 6.0},
    'Pine':   {'kind': 'needle', 'season': 'Evergreen', 'density': 460.0, 'leaf_size': 0.105, 'detail': 'Near', 'depth_fill': 0.14, 'translucency': 34.0, 'wind': 18.0, 'loop_length': 6.0},
}


def _rgba(rgb):
    return (float(rgb[0]), float(rgb[1]), float(rgb[2]), 1.0)


# ── Low-Vertex Botanical Leaf, Far Cluster & Shoot Prototypes (Unit Length 1.0 m along +Y) ──

def _make_mesh_uv(name, verts, faces, uvs):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    uv_layer = me.uv_layers.new(name='UVMap')
    for poly in me.polygons:
        for li in poly.loop_indices:
            vi = me.loops[li].vertex_index
            uv_layer.data[li].uv = uvs[vi]
    me.shade_smooth()
    me.update()
    own.stamp(me)
    return me


def _build_oak_leaf(name):
    """17-vertex 3D cupped lobed oak leaf (Quercus robur), authentic slender proportions (~0.47 aspect)."""
    stations = (
        (0.00, 0.000),  # 0: petiole base
        (0.14, 0.072),  # 1: narrow wedge base
        (0.30, 0.190),  # 2: lower lobe crest
        (0.43, 0.095),  # 3: lower sinus notch
        (0.58, 0.235),  # 4: mid lobe crest
        (0.72, 0.115),  # 5: upper sinus notch
        (0.84, 0.185),  # 6: upper lobe crest
        (1.00, 0.000),  # 7: rounded apex tip
    )
    verts, uvs = [], []
    for v, _ in stations:
        arch = 0.068 * math.sin(math.pi * v) - 0.115 * (v * v)
        verts.append((0.0, v, arch))
        uvs.append((0.5, v))
    left_idx, right_idx = {}, {}
    for i in range(1, len(stations) - 1):
        v, hw = stations[i]
        arch = 0.068 * math.sin(math.pi * v) - 0.115 * (v * v)
        cup = 0.048 * hw / 0.235
        left_idx[i] = len(verts)
        verts.append((-hw, v, arch + cup))
        uvs.append((0.5 - hw / 0.50, v))
        right_idx[i] = len(verts)
        verts.append((hw, v, arch + cup))
        uvs.append((0.5 + hw / 0.50, v))

    faces = [
        (0, 1, left_idx[1]),
        (0, right_idx[1], 1),
    ]
    for i in range(1, len(stations) - 2):
        faces.append((i, i + 1, left_idx[i + 1], left_idx[i]))
        faces.append((i, right_idx[i], right_idx[i + 1], i + 1))
    last = len(stations) - 2
    tip = len(stations) - 1
    faces.append((last, tip, left_idx[last]))
    faces.append((last, right_idx[last], tip))
    return _make_mesh_uv(name, verts, faces, uvs)


def _build_plane_leaf(name):
    """17-vertex 3D palmate 5-lobed London plane leaf (Platanus x acerifolia), petiole at origin."""
    verts = [(0.0, 0.14, 0.025)]
    uvs = [(0.5, 0.16)]
    ring = (
        (0.00,  0.00,  0.000),
        (-0.22, 0.08,  0.030),
        (-0.42, 0.22,  0.055),
        (-0.23, 0.34,  0.032),
        (-0.48, 0.54,  0.045),
        (-0.44, 0.72,  0.005),
        (-0.20, 0.62,  0.035),
        (-0.16, 0.80, -0.015),
        (0.00,  1.00, -0.085),
        (0.16,  0.80, -0.015),
        (0.20,  0.62,  0.035),
        (0.44,  0.72,  0.005),
        (0.48,  0.54,  0.045),
        (0.23,  0.34,  0.032),
        (0.42,  0.22,  0.055),
        (0.22,  0.08,  0.030),
    )
    for x, y, z in ring:
        verts.append((x, y, z))
        uvs.append((0.5 + x, max(0.0, min(1.0, y))))
    n = len(ring)
    faces = [(0, 1 + i, 1 + (i + 1) % n) for i in range(n)]
    return _make_mesh_uv(name, verts, faces, uvs)


def _build_linden_leaf(name):
    """12-vertex 3D cordate heart-shaped linden / lime leaf (Tilia cordata) with acuminate drip-tip."""
    verts = [
        (0.00, 0.04,  0.015),
        (0.00, 0.34,  0.045),
        (0.00, 0.66,  0.020),
        (0.00, 1.00, -0.090),
        (-0.16, -0.02, 0.040),
        (-0.37, 0.24,  0.078),
        (-0.34, 0.56,  0.060),
        (-0.14, 0.80, -0.015),
        (0.14, -0.01,  0.038),
        (0.33,  0.25,  0.072),
        (0.30,  0.57,  0.055),
        (0.13,  0.80, -0.015),
    ]
    uvs = [(0.5 + x / 0.80, max(0.0, min(1.0, (y + 0.04) / 1.04))) for x, y, _ in verts]
    faces = [
        (0, 1, 5, 4),
        (1, 2, 6, 5),
        (2, 7, 6),
        (2, 3, 7),
        (0, 8, 9, 1),
        (1, 9, 10, 2),
        (2, 10, 11),
        (2, 11, 3),
    ]
    return _make_mesh_uv(name, verts, faces, uvs)


def _build_needle_twig(name):
    """24-vertex 3D conifer needle-twig sprig: 8 slender bristling pine/spruce needle spikes."""
    verts, uvs, faces = [], [], []
    needles = (
        (0.00, 0.50, 0.24, 0.00, 0.026),
        (0.09, 0.52, 0.26, 2.39, 0.026),
        (0.18, 0.54, 0.27, 4.79, 0.026),
        (0.28, 0.54, 0.26, 0.90, 0.025),
        (0.39, 0.52, 0.25, 3.30, 0.025),
        (0.50, 0.48, 0.22, 5.68, 0.024),
        (0.62, 0.42, 0.16, 1.80, 0.023),
        (0.74, 0.34, 0.07, 4.18, 0.022),
    )
    for y0, ln, sr, az, hw in needles:
        ca, sa = math.cos(az), math.sin(az)
        tx, tz = -sa * hw, ca * hw
        tip = (sr * ca, y0 + ln, sr * sa)
        idx = len(verts)
        verts.extend(((-tx, y0, -tz), (tx, y0, tz), tip))
        uvs.extend(((0.35, 0.0), (0.65, 0.0), (0.5, 1.0)))
        faces.append((idx, idx + 1, idx + 2))
    return _make_mesh_uv(name, verts, faces, uvs)


def _build_far_spray_mesh(name, kind):
    """Simplified Far-LOD multi-leaf twig spray prototype (5 radiating simplified leaves in 1 mesh).

    Used when `detail='Far'` for distant trees: preserves real leaf silhouette & crown cover at
    ~3x fewer GPU instances and lower depsgraph/render cost.
    """
    verts, faces, uvs = [], [], []
    aspect = 0.24 if kind == 'oak' else (0.44 if kind == 'plane' else (0.34 if kind == 'linden' else 0.14))
    # 5 radiating low-poly 5-vert cupped diamond/lobed blades arranged as a 3D twig-end rosette!
    spray_pose = (
        # (offset_y, az_deg, pitch_deg, scale)
        (0.10,   0.0,  28.0, 0.96),
        (0.18,  72.0,  42.0, 1.08),
        (0.26, 144.0,  34.0, 1.00),
        (0.34, 216.0,  44.0, 0.90),
        (0.42, 288.0,  22.0, 1.12),
    )
    for oy, az_d, pt_d, sc in spray_pose:
        az = math.radians(az_d)
        pt = math.radians(pt_d)
        ca, sa = math.cos(az), math.sin(az)
        cp, sp = math.cos(pt), math.sin(pt)
        # Local basis for each radiating leaf along outward shoot (+Y)
        d = Vector((sa * sp, cp, ca * sp)).normalized()
        up = Vector((ca, 0.0, -sa))
        side = d.cross(up).normalized()
        up = side.cross(d).normalized()
        orig = Vector((0.0, oy, 0.0))
        pts_local = (
            (0.0, 0.0, 0.0, 0.5, 0.0),
            (-aspect, 0.36, 0.05, 0.1, 0.36),
            (0.0, 0.52, 0.03, 0.5, 0.52),
            (aspect, 0.36, 0.05, 0.9, 0.36),
            (-aspect * 0.72, 0.76, -0.02, 0.2, 0.76),
            (aspect * 0.72, 0.76, -0.02, 0.8, 0.76),
            (0.0, 1.00, -0.09, 0.5, 1.0),
        )
        i0 = len(verts)
        for lx, ly, lz, u, v in pts_local:
            p = orig + side * (lx * sc) + d * (ly * sc) + up * (lz * sc)
            verts.append((p.x, p.y, p.z))
            uvs.append((u, v))
        faces.extend((
            (i0, i0 + 2, i0 + 1),
            (i0, i0 + 3, i0 + 2),
            (i0 + 1, i0 + 2, i0 + 4),
            (i0 + 2, i0 + 3, i0 + 5),
            (i0 + 2, i0 + 6, i0 + 4),
            (i0 + 2, i0 + 5, i0 + 6),
        ))
    return _make_mesh_uv(name, verts, faces, uvs)


def _build_twig_shoot_mesh(name):
    """14-vertex slender tapering woody shoot twig (length 1.0 m along +Y, tapering 0.032 -> 0.008)."""
    segs = 4
    rings = (
        (0.00, 0.032, 0.000),
        (0.45, 0.020, 0.018),
        (0.85, 0.011, 0.022),
    )
    verts, faces, uvs = [], [], []
    for y, r, z_arch in rings:
        for k in range(segs):
            a = k * math.tau / segs
            verts.append((r * math.cos(a), y, z_arch + r * math.sin(a)))
            uvs.append((k / segs, y))
    tip_i = len(verts)
    verts.append((0.0, 1.00, 0.010))
    uvs.append((0.5, 1.0))
    for ri in range(len(rings) - 1):
        i0, i1 = ri * segs, (ri + 1) * segs
        for k in range(segs):
            kn = (k + 1) % segs
            faces.append((i0 + k, i0 + kn, i1 + kn, i1 + k))
    last = (len(rings) - 1) * segs
    for k in range(segs):
        kn = (k + 1) % segs
        faces.append((last + k, last + kn, tip_i))
    return _make_mesh_uv(name, verts, faces, uvs)


_LEAF_BUILDERS = {
    'oak': _build_oak_leaf,
    'plane': _build_plane_leaf,
    'linden': _build_linden_leaf,
    'needle': _build_needle_twig,
}


def leaf_prototype(kind='oak', material=None, *, detail='Near'):
    """Return the single shared low-vertex prototype Object for instancing (`Near` leaf or `Far` spray)."""
    if kind not in _LEAF_BUILDERS:
        raise ValueError(f'Unknown leaf kind: {kind!r} (expected one of {LEAF_KINDS})')
    is_far = str(detail).lower() == 'far'
    obj_name = f'NE_LeafFar_{kind}' if is_far else f'NE_Leaf_{kind}'
    me = own.find(bpy.data.meshes, obj_name)
    if me is not None:
        existing = next(
            (o for o in bpy.data.objects if o.type == 'MESH' and o.data is me and o.get('ne_prototype') == obj_name),
            None,
        )
        if existing is not None:
            if material is not None:
                if me.materials:
                    me.materials[0] = material
                else:
                    me.materials.append(material)
            return existing
    else:
        me = _build_far_spray_mesh(obj_name, kind) if is_far else _LEAF_BUILDERS[kind](obj_name)
    if material is not None:
        if me.materials:
            me.materials[0] = material
        else:
            me.materials.append(material)
    obj = bpy.data.objects.new(obj_name, me)
    obj['ne_prototype'] = obj_name
    obj.hide_viewport = True
    obj.hide_render = True
    obj.use_fake_user = True
    me.use_fake_user = True
    own.stamp(obj)
    return obj


def _twig_shoot_prototype(bark_mat=None):
    """Return the single shared fine woody twig-shoot prototype (`NE_TwigShoot`) for spray stems."""
    obj_name = 'NE_TwigShoot'
    me = own.find(bpy.data.meshes, obj_name)
    if me is not None:
        existing = next(
            (o for o in bpy.data.objects if o.type == 'MESH' and o.data is me and o.get('ne_prototype') == obj_name),
            None,
        )
        if existing is not None:
            if bark_mat is not None:
                if me.materials:
                    me.materials[0] = bark_mat
                else:
                    me.materials.append(bark_mat)
            return existing
    else:
        me = _build_twig_shoot_mesh(obj_name)
    if bark_mat is not None:
        if me.materials:
            me.materials[0] = bark_mat
        else:
            me.materials.append(bark_mat)
    obj = bpy.data.objects.new(obj_name, me)
    obj['ne_prototype'] = obj_name
    obj.hide_viewport = True
    obj.hide_render = True
    obj.use_fake_user = True
    me.use_fake_user = True
    own.stamp(obj)
    return obj


# ── Shared Matte-to-Satin Translucent Botanical Leaf Shader (`NE_LeafShade`) ──

def _leaf_shader_group():
    """Return the single shared `NE_LeafShade` node group (matte-satin cuticle, veins, translucency).

    Shine is strictly capped (dry roughness 0.68-0.78, wet satin >= 0.54, Specular IOR Level 0.12,
    Coat <= 0.05) so leaves directly beside bright streetlamps never burn out white.
    """
    existing = own.find(bpy.data.node_groups, 'NE_LeafShade')
    if existing is not None:
        return existing

    tree = bpy.data.node_groups.new('NE_LeafShade', 'ShaderNodeTree')

    def add_in(name, stype, default=None):
        s = tree.interface.new_socket(name=name, in_out='INPUT', socket_type=stype)
        if default is not None:
            s.default_value = default
        return s

    add_in('Deep Color', 'NodeSocketColor', (*SEASON_PALETTES['Summer'][0], 1.0))
    add_in('Mid Color', 'NodeSocketColor', (*SEASON_PALETTES['Summer'][1], 1.0))
    add_in('Young Color', 'NodeSocketColor', (*SEASON_PALETTES['Summer'][2], 1.0))
    add_in('Backlit Color', 'NodeSocketColor', (*SEASON_PALETTES['Summer'][3], 1.0))
    add_in('Translucency', 'NodeSocketFloat', 0.42)
    add_in('Wetness', 'NodeSocketFloat', 0.0)
    tree.interface.new_socket(name='Shader', in_out='OUTPUT', socket_type='NodeSocketShader')

    g = Graph(tree)
    m, v = g.math, g.vec
    gi = g.node('NodeGroupInput').outputs

    leaf_var = g.node('ShaderNodeAttribute', attribute_type='INSTANCER', attribute_name='leaf_var').outputs['Fac']
    leaf_depth = g.node('ShaderNodeAttribute', attribute_type='INSTANCER', attribute_name='leaf_depth').outputs['Fac']
    depth_f = m('MULTIPLY_ADD', leaf_depth, 0.70, 0.30)

    uv = g.node('ShaderNodeTexCoord').outputs['UV']
    u_val, v_val, _ = g.split(uv)
    mid_d = m('ABSOLUTE', m('SUBTRACT', u_val, 0.5))
    midrib = g.node('ShaderNodeMapRange', {0: mid_d, 1: 0.045, 2: 0.004}, interpolation_type='SMOOTHSTEP', clamp=True).outputs[0]
    rib_phase = m('MULTIPLY', m('SUBTRACT', v_val, m('MULTIPLY', mid_d, 0.85)), math.tau * 6.0)
    veins = m('MULTIPLY',
              m('MULTIPLY_ADD', m('SINE', rib_phase), 0.5, 0.5),
              g.node('ShaderNodeMapRange', {0: mid_d, 1: 0.02, 2: 0.32}, interpolation_type='SMOOTHSTEP', clamp=True).outputs[0])
    vein_mask = m('MAXIMUM', midrib, m('MULTIPLY', veins, 0.40))

    t_low = g.node('ShaderNodeMapRange', {0: leaf_var, 1: 0.0, 2: 0.62}, interpolation_type='SMOOTHSTEP', clamp=True).outputs[0]
    t_hi = g.node('ShaderNodeMapRange', {0: leaf_var, 1: 0.55, 2: 1.0}, interpolation_type='SMOOTHSTEP', clamp=True).outputs[0]
    mix_a = g.node('ShaderNodeMix', {'Factor': t_low, 'A': gi['Deep Color'], 'B': gi['Mid Color']}, data_type='RGBA').outputs['Result']
    base_c = g.node('ShaderNodeMix', {'Factor': t_hi, 'A': mix_a, 'B': gi['Young Color']}, data_type='RGBA').outputs['Result']

    blade_grad = m('MULTIPLY_ADD', v_val, 0.18, 0.88)
    vein_lift = m('MULTIPLY_ADD', vein_mask, 0.16, 1.0)
    wet_f = g.node('ShaderNodeMapRange', {0: gi['Wetness'], 1: 0.0, 2: 100.0}, clamp=True).outputs[0]
    wet_dark = m('SUBTRACT', 1.0, m('MULTIPLY', wet_f, 0.24))
    shade_mul = m('MULTIPLY', m('MULTIPLY', depth_f, blade_grad), m('MULTIPLY', vein_lift, wet_dark))
    diff_col = v('SCALE', base_c, shade_mul)

    # Restrained chlorophyll backlit tint so leaves next to lamps glow warm green without clipping white!
    margin_thin = g.node('ShaderNodeMapRange', {0: mid_d, 1: 0.02, 2: 0.40, 3: 0.78, 4: 1.02}, clamp=True).outputs[0]
    trans_col = v('SCALE',
                  g.node('ShaderNodeMix', {'Factor': m('MULTIPLY', leaf_var, 0.40), 'A': gi['Backlit Color'], 'B': gi['Young Color']},
                         data_type='RGBA').outputs['Result'],
                  m('MULTIPLY', margin_thin, m('MULTIPLY_ADD', leaf_depth, 0.36, 0.64)))

    nrm = g.node('ShaderNodeBump', {
        'Strength': 0.26, 'Distance': 0.0014, 'Filter Width': 1.2,
        'Height': m('ADD', m('MULTIPLY', midrib, 0.65), m('MULTIPLY', veins, 0.35)),
    }).outputs['Normal']

    # Matte-to-satin leaf shine cap (dry: 0.68..0.78, wet rain satin: 0.54..0.60, Coat <= 0.05, Specular = 0.12).
    rough_dry = m('MULTIPLY_ADD', leaf_var, -0.10, 0.78)
    rough_wet = m('MULTIPLY_ADD', leaf_var, -0.06, 0.60)
    rough = g.node('ShaderNodeMix', {'Factor': wet_f, 'A': rough_dry, 'B': rough_wet}, data_type='FLOAT').outputs['Result']
    coat = g.node('ShaderNodeMix', {'Factor': wet_f, 'A': 0.0, 'B': 0.05}, data_type='FLOAT').outputs['Result']

    bsdf = g.node('ShaderNodeBsdfPrincipled', {
        'Base Color': diff_col, 'Roughness': rough, 'Diffuse Roughness': 0.48,
        'IOR': 1.44, 'Specular IOR Level': 0.12,
        'Coat Weight': coat, 'Coat Roughness': 0.42, 'Normal': nrm,
    }).outputs[0]
    trans = g.node('ShaderNodeBsdfTranslucent', {'Color': trans_col, 'Normal': nrm}).outputs[0]

    t_fac = g.node('ShaderNodeMapRange', {0: gi['Translucency'], 1: 0.0, 2: 0.72, 3: 0.0, 4: 0.72}, clamp=True).outputs[0]
    mixed = g.node('ShaderNodeMixShader', {0: t_fac, 1: bsdf, 2: trans}).outputs[0]
    g.node('NodeGroupOutput', {'Shader': mixed})
    own.stamp(tree)
    return tree


def leaf_material(season='Summer', *, translucency=42.0, wetness=0.0, label=None):
    """Build a translucent matte-satin botanical leaf material sharing `NE_LeafShade`."""
    if season not in SEASON_PALETTES:
        raise ValueError(f'Unknown season: {season!r} (expected one of {tuple(SEASON_PALETTES)})')
    pal = SEASON_PALETTES[season]
    mat = bpy.data.materials.new(label or f'NE_LeafMat_{season}')
    mat.diffuse_color = _rgba(pal[1])
    mat.roughness = 0.72
    mat['ne_family'] = 'foliage'
    mat['ne_season'] = season

    tree = mat.node_tree
    tree.nodes.clear()
    g = Graph(tree)
    grp = g.node('ShaderNodeGroup', {
        'Deep Color': _rgba(pal[0]),
        'Mid Color': _rgba(pal[1]),
        'Young Color': _rgba(pal[2]),
        'Backlit Color': _rgba(pal[3]),
        'Translucency': max(0.0, min(0.72, float(translucency) / 100.0)),
        'Wetness': max(0.0, min(100.0, float(wetness))),
    }, node_tree=_leaf_shader_group(), name='NE_LeafShade')
    g.node('ShaderNodeOutputMaterial', {'Surface': grp.outputs['Shader']})
    return own.stamp(mat)


# ── Shared Geometry Nodes Group 1: Twig-End Leaf Sprays (`NE_LeafCanopy`) ──

def _bend(g, inputs, rotation):
    if 'Wind axis' not in inputs:
        return rotation
    lean = g.vec('SCALE', inputs['Wind axis'], inputs['Wind Strength'])
    return g.node('FunctionNodeRotateRotation', {0: rotation, 1: lean}, rotation_space='GLOBAL').outputs[0]


def _leaf_canopy_group(directional=False):
    """Return the single reusable `NE_LeafCanopy` Geometry Nodes tree.

    Near mode: scatters organic bough-cluster spray shoots (fine woody twigs) with tight radiating
    5-leaf sprays clustered at the distal ends of twigs (real botanical sizes, varied per leaf,
    never evenly tiled on an ellipsoid ball).
    Far mode: instances compact 5-leaf spray clusters (`Far Leaf`) at ~1/3 instance count for
    distant trees.
    """
    name = 'NE_LeafCanopy Wind' if directional else 'NE_LeafCanopy'
    existing = own.find(bpy.data.node_groups, name)
    if existing is not None:
        return existing

    tree = bpy.data.node_groups.new(name, 'GeometryNodeTree')

    def add_in(name, stype, default=None, lo=None, hi=None):
        s = tree.interface.new_socket(name=name, in_out='INPUT', socket_type=stype)
        if default is not None:
            s.default_value = default
        if lo is not None:
            s.min_value = lo
        if hi is not None:
            s.max_value = hi
        return s

    add_in('Geometry', 'NodeSocketGeometry')
    add_in('Leaf', 'NodeSocketObject')
    add_in('Far Leaf', 'NodeSocketObject')
    add_in('Twig Shoot', 'NodeSocketObject')
    add_in('Material', 'NodeSocketMaterial')
    add_in('Bark Material', 'NodeSocketMaterial')
    add_in('Density', 'NodeSocketFloat', 360.0, 10.0, 1200.0)
    add_in('Leaf Size', 'NodeSocketFloat', 0.105, 0.02, 0.40)
    add_in('Depth Fill', 'NodeSocketFloat', 0.16, 0.0, 0.50)
    add_in('Wind Strength', 'NodeSocketFloat', 0.28, 0.0, 1.5)
    add_in('Wind Phase', 'NodeSocketFloat', 0.0)
    add_in('Seed', 'NodeSocketInt', 1)
    add_in('Keep Base', 'NodeSocketBool', False)
    add_in('Far Detail', 'NodeSocketBool', False)
    if directional:
        add_in('Wind axis', 'NodeSocketVector', (0., 0., 0.))
    tree.interface.new_socket(name='Geometry', in_out='OUTPUT', socket_type='NodeSocketGeometry')

    g = Graph(tree)
    m, v = g.math, g.vec
    gi = g.node('NodeGroupInput').outputs

    # Single shared prototypes (NEVER realized -> pure GPU instancing!).
    near_info = g.node('GeometryNodeObjectInfo', {'Object': gi['Leaf'], 'As Instance': False})
    near_leaf_geo = g.node('GeometryNodeSetMaterial', {
        'Geometry': near_info.outputs['Geometry'], 'Material': gi['Material'],
    }).outputs['Geometry']

    far_info = g.node('GeometryNodeObjectInfo', {'Object': gi['Far Leaf'], 'As Instance': False})
    far_leaf_geo = g.node('GeometryNodeSetMaterial', {
        'Geometry': far_info.outputs['Geometry'], 'Material': gi['Material'],
    }).outputs['Geometry']

    shoot_info = g.node('GeometryNodeObjectInfo', {'Object': gi['Twig Shoot'], 'As Instance': False})
    shoot_geo = g.node('GeometryNodeSetMaterial', {
        'Geometry': shoot_info.outputs['Geometry'], 'Material': gi['Bark Material'],
    }).outputs['Geometry']

    def make_spray_layer(density_share, leaves_per_spray, depth_lo, depth_hi, depth_attr, seed_add, size_mul, add_shoots):
        # Spray anchors: density divided by leaves_per_spray, clustered organically by 3D noise so
        # leaves gather into genuine bough-end twig sprays with open sky/branch gaps between them!
        pos_surf = g.node('GeometryNodeInputPosition').outputs['Position']
        clump_mask = g.node('ShaderNodeMapRange', {
            0: g.node('ShaderNodeTexNoise', {
                'Vector': pos_surf, 'Scale': 3.6, 'Detail': 3.0, 'Roughness': 0.58,
            }).outputs['Factor'],
            1: 0.30, 2: 0.68, 3: 0.12, 4: 1.0,
        }, interpolation_type='SMOOTHSTEP', clamp=True).outputs[0]

        spray_dens = m('MULTIPLY', m('DIVIDE', gi['Density'], float(leaves_per_spray)), density_share)
        dist_min = m('MULTIPLY', gi['Leaf Size'], 0.36)
        pts = g.node('GeometryNodeDistributePointsOnFaces', {
            'Mesh': gi['Geometry'],
            'Distance Min': dist_min,
            'Density Max': spray_dens,
            'Density Factor': clump_mask,
            'Seed': m('ADD', gi['Seed'], seed_add),
        }, distribute_method='POISSON')

        p_pos = g.node('GeometryNodeInputPosition').outputs['Position']
        p_id = g.node('GeometryNodeInputID').outputs['ID']
        n_surf = pts.outputs['Normal']

        # Displace spray anchors organically in depth & lateral tuft clusters.
        r_depth = g.node('FunctionNodeRandomValue', {
            'Min': depth_lo, 'Max': depth_hi, 'ID': p_id, 'Seed': m('ADD', gi['Seed'], seed_add + 17),
        }, data_type='FLOAT').outputs['Value']
        clump_n = g.node('ShaderNodeTexNoise', {
            'Vector': p_pos, 'Scale': 3.4, 'Detail': 3.0, 'Roughness': 0.55,
        }).outputs['Color']
        clump_off = v('SCALE', v('SUBTRACT', clump_n, (0.5, 0.5, 0.5)), m('MULTIPLY', gi['Depth Fill'], 1.10))
        radial_off = v('SCALE', n_surf, m('MULTIPLY', r_depth, gi['Depth Fill']))
        spray_pts = g.node('GeometryNodeSetPosition', {
            'Geometry': pts.outputs['Points'], 'Offset': v('ADD', radial_off, clump_off),
        }).outputs['Geometry']

        # Outward twig-shoot direction (tilted slightly upward/outward for living botanical shoots).
        jitter_d = v('SUBTRACT', g.node('FunctionNodeRandomValue', {
            'Min': (-0.32, -0.32, -0.22), 'Max': (0.32, 0.32, 0.38),
            'ID': p_id, 'Seed': m('ADD', gi['Seed'], seed_add + 29),
        }, data_type='FLOAT_VECTOR').outputs['Value'], (0.0, 0.0, 0.0))
        shoot_dir = v('NORMALIZE', v('ADD', n_surf, jitter_d))
        # Capture shoot direction, anchor ID & surface normal Z onto the spray points BEFORE duplicating!
        cap = g.node('GeometryNodeCaptureAttribute', domain='POINT')
        cap.capture_items.new('VECTOR', 'Dir')
        cap.capture_items.new('INT', 'Id')
        cap.capture_items.new('FLOAT', 'Nz')
        g.connect(spray_pts, cap.inputs['Geometry'])
        g.connect(shoot_dir, cap.inputs['Dir'])
        g.connect(p_id, cap.inputs['Id'])
        g.connect(g.split(n_surf)[2], cap.inputs['Nz'])
        anchors = cap.outputs['Geometry']
        s_dir = cap.outputs['Dir']
        s_id = cap.outputs['Id']
        s_nz = cap.outputs['Nz']

        shoot_len = m('MULTIPLY', gi['Leaf Size'], 1.15)
        shoot_rot = g.node('FunctionNodeAlignRotationToVector', {
            'Vector': s_dir, 'Factor': 1.0,
        }, axis='Y', pivot_axis='AUTO').outputs['Rotation']

        # Optional delicate woody shoot stem at the base of each outer spray!
        shoot_inst = None
        if add_shoots:
            # Pull twig start slightly inward so its tip sits directly inside the leaf spray rosette!
            shoot_base = g.node('GeometryNodeSetPosition', {
                'Geometry': anchors, 'Offset': v('SCALE', s_dir, m('MULTIPLY', shoot_len, -0.68)),
            }).outputs['Geometry']
            shoot_sc = g.xyz(shoot_len, shoot_len, shoot_len)
            shoot_inst = g.node('GeometryNodeInstanceOnPoints', {
                'Points': shoot_base, 'Instance': shoot_geo,
                'Rotation': shoot_rot, 'Scale': shoot_sc,
            }).outputs['Instances']

        # Expand each twig tip into a tight radiating rosette spray of `leaves_per_spray` varied leaves!
        dup = g.node('GeometryNodeDuplicateElements', {
            'Geometry': anchors, 'Amount': int(leaves_per_spray),
        }, domain='POINT')
        dup_pts = dup.outputs['Geometry']
        dup_i = dup.outputs['Duplicate Index']
        # Unique per-leaf ID combining spray anchor ID + rosette slot index.
        leaf_uid = m('ADD', m('MULTIPLY', s_id, 17.0), dup_i)

        # Build an orthonormal frame (u_ax, v_ax) perpendicular to shoot_dir for the radiating leaf rosette!
        u_ax = v('NORMALIZE', v('CROSS_PRODUCT', s_dir, (0.19, 0.27, 0.94)))
        v_ax = v('CROSS_PRODUCT', s_dir, u_ax)
        az_base = g.node('FunctionNodeRandomValue', {
            'Min': 0.0, 'Max': math.tau, 'ID': s_id, 'Seed': m('ADD', gi['Seed'], seed_add + 53),
        }, data_type='FLOAT').outputs['Value']
        az = m('ADD', az_base, m('MULTIPLY', dup_i, 2.399963))  # Golden-angle phyllotaxis!
        ca, sa = m('COSINE', az), m('SINE', az)
        radial_dir = v('ADD', v('SCALE', u_ax, ca), v('SCALE', v_ax, sa))

        # Place leaves tightly clustered around the distal end of the twig shoot (last ~5 cm!).
        along_t = m('MULTIPLY', m('SUBTRACT', m('DIVIDE', dup_i, float(max(1, leaves_per_spray - 1))), 0.35),
                    m('MULTIPLY', gi['Leaf Size'], 0.52))
        rad_off = m('MULTIPLY', gi['Leaf Size'], 0.14)
        leaf_pts = g.node('GeometryNodeSetPosition', {
            'Geometry': dup_pts,
            'Offset': v('ADD', v('SCALE', s_dir, along_t), v('SCALE', radial_dir, rad_off)),
        }).outputs['Geometry']

        # Splay leaf outward from twig tip (mix of shoot direction + radial fan + gentle gravity droop).
        splay_w = g.node('FunctionNodeRandomValue', {
            'Min': 0.55, 'Max': 1.25, 'ID': leaf_uid, 'Seed': m('ADD', gi['Seed'], seed_add + 67),
        }, data_type='FLOAT').outputs['Value']
        leaf_dir = v('NORMALIZE', v('ADD', v('ADD', s_dir, v('SCALE', radial_dir, splay_w)), (0.0, 0.0, -0.22)))
        base_rot = g.node('FunctionNodeAlignRotationToVector', {
            'Vector': leaf_dir, 'Factor': 1.0,
        }, axis='Y', pivot_axis='AUTO').outputs['Rotation']
        r_ang = g.node('FunctionNodeRandomValue', {
            'Min': (-0.42, -0.75, -0.45), 'Max': (0.42, 0.75, 0.45),
            'ID': leaf_uid, 'Seed': m('ADD', gi['Seed'], seed_add + 83),
        }, data_type='FLOAT_VECTOR').outputs['Value']
        splayed_rot = g.node('FunctionNodeRotateRotation', {
            'Rotation': base_rot, 'Rotate By': r_ang,
        }, rotation_space='LOCAL').outputs['Rotation']

        # Seamless loopable wind motion: gust wave across the crown + gentle individual leaf flutter.
        lp_pos = g.node('GeometryNodeInputPosition').outputs['Position']
        px, py, pz = g.split(lp_pos)
        wave_arg = m('ADD', gi['Wind Phase'],
                     m('ADD', m('MULTIPLY', px, 1.9), m('ADD', m('MULTIPLY', py, 1.5), m('MULTIPLY', pz, 1.1))))
        gust = m('MULTIPLY', m('SINE', wave_arg), m('MULTIPLY', gi['Wind Strength'], 0.34))
        flut_arg = m('ADD', m('MULTIPLY', gi['Wind Phase'], 2.0), m('MULTIPLY', leaf_uid, 2.399))
        flutter = m('MULTIPLY', m('SINE', flut_arg), m('MULTIPLY', gi['Wind Strength'], 0.22))
        wind_vec = g.xyz(m('ADD', gust, flutter), m('MULTIPLY', flutter, 0.75), m('MULTIPLY', gust, 0.65))
        final_rot = g.node('FunctionNodeRotateRotation', {
            'Rotation': splayed_rot, 'Rotate By': wind_vec,
        }, rotation_space='LOCAL').outputs['Rotation']

        # Varied real leaf sizes within species range (0.74x..1.26x -> oak 7.8-13.2 cm, plane 11.8-19.5 cm, linden 6.3-11.3 cm).
        r_sc = g.node('FunctionNodeRandomValue', {
            'Min': 0.74 * size_mul, 'Max': 1.26 * size_mul, 'ID': leaf_uid, 'Seed': m('ADD', gi['Seed'], seed_add + 97),
        }, data_type='FLOAT').outputs['Value']
        sc_f = m('MULTIPLY', gi['Leaf Size'], r_sc)
        sc_vec = g.xyz(sc_f, sc_f, sc_f)

        inst = g.node('GeometryNodeInstanceOnPoints', {
            'Points': leaf_pts, 'Instance': near_leaf_geo,
            'Rotation': _bend(g, gi, final_rot), 'Scale': sc_vec,
        }).outputs['Instances']

        r_var = g.node('FunctionNodeRandomValue', {
            'Min': 0.0, 'Max': 1.0, 'ID': leaf_uid, 'Seed': m('ADD', gi['Seed'], seed_add + 113),
        }, data_type='FLOAT').outputs['Value']
        s1 = g.node('GeometryNodeStoreNamedAttribute', {
            'Geometry': inst, 'Name': 'leaf_var', 'Value': r_var,
        }, domain='INSTANCE', data_type='FLOAT').outputs['Geometry']
        top_lift = m('MULTIPLY_ADD', s_nz, 0.22, depth_attr)
        s2 = g.node('GeometryNodeStoreNamedAttribute', {
            'Geometry': s1, 'Name': 'leaf_depth', 'Value': top_lift,
        }, domain='INSTANCE', data_type='FLOAT').outputs['Geometry']

        if shoot_inst is not None:
            j = g.node('GeometryNodeJoinGeometry')
            g.connect(shoot_inst, j.inputs['Geometry'])
            g.connect(s2, j.inputs['Geometry'])
            return j.outputs['Geometry']
        return s2

    # ── Near detail: Outer 6-leaf twig sprays (with fine woody shoot stems) + recessed inner 5-leaf depth sprays ──
    outer_near = make_spray_layer(0.66, 6, -0.28, 0.44, 0.86, 11, 1.00, add_shoots=True)
    inner_near = make_spray_layer(0.34, 5, -1.05, -0.22, 0.34, 197, 0.88, add_shoots=False)
    near_joined = g.node('GeometryNodeJoinGeometry')
    g.connect(outer_near, near_joined.inputs['Geometry'])
    g.connect(inner_near, near_joined.inputs['Geometry'])

    # ── Simplified Far detail: compact 5-leaf spray clusters at ~1/4 the instance count for distant trees! ──
    far_pts = g.node('GeometryNodeDistributePointsOnFaces', {
        'Mesh': gi['Geometry'],
        'Distance Min': m('MULTIPLY', gi['Leaf Size'], 0.72),
        'Density Max': m('MULTIPLY', gi['Density'], 0.17),
        'Density Factor': 1.0,
        'Seed': m('ADD', gi['Seed'], 503),
    }, distribute_method='POISSON')
    fp_id = g.node('GeometryNodeInputID').outputs['ID']
    fn_surf = far_pts.outputs['Normal']
    fr_d = g.node('FunctionNodeRandomValue', {
        'Min': -0.55, 'Max': 0.35, 'ID': fp_id, 'Seed': m('ADD', gi['Seed'], 521),
    }, data_type='FLOAT').outputs['Value']
    far_moved = g.node('GeometryNodeSetPosition', {
        'Geometry': far_pts.outputs['Points'],
        'Offset': v('SCALE', fn_surf, m('MULTIPLY', fr_d, gi['Depth Fill'])),
    }).outputs['Geometry']
    far_rot0 = g.node('FunctionNodeAlignRotationToVector', {
        'Vector': v('NORMALIZE', v('ADD', fn_surf, (0.0, 0.0, -0.18))), 'Factor': 1.0,
    }, axis='Y', pivot_axis='AUTO').outputs['Rotation']
    far_rot = g.node('FunctionNodeRotateRotation', {
        'Rotation': far_rot0,
        'Rotate By': g.node('FunctionNodeRandomValue', {
            'Min': (-0.6, -1.2, -0.6), 'Max': (0.6, 1.2, 0.6), 'ID': fp_id, 'Seed': m('ADD', gi['Seed'], 541),
        }, data_type='FLOAT_VECTOR').outputs['Value'],
    }, rotation_space='LOCAL').outputs['Rotation']
    far_sc_f = m('MULTIPLY', gi['Leaf Size'], g.node('FunctionNodeRandomValue', {
        'Min': 0.88, 'Max': 1.24, 'ID': fp_id, 'Seed': m('ADD', gi['Seed'], 557),
    }, data_type='FLOAT').outputs['Value'])
    far_inst = g.node('GeometryNodeInstanceOnPoints', {
        'Points': far_moved, 'Instance': far_leaf_geo,
        'Rotation': _bend(g, gi, far_rot), 'Scale': g.xyz(far_sc_f, far_sc_f, far_sc_f),
    }).outputs['Instances']
    far_s1 = g.node('GeometryNodeStoreNamedAttribute', {
        'Geometry': far_inst, 'Name': 'leaf_var',
        'Value': g.node('FunctionNodeRandomValue', {
            'Min': 0.0, 'Max': 1.0, 'ID': fp_id, 'Seed': m('ADD', gi['Seed'], 577),
        }, data_type='FLOAT').outputs['Value'],
    }, domain='INSTANCE', data_type='FLOAT').outputs['Geometry']
    far_s2 = g.node('GeometryNodeStoreNamedAttribute', {
        'Geometry': far_s1, 'Name': 'leaf_depth',
        'Value': m('MULTIPLY_ADD', g.split(fn_surf)[2], 0.24, 0.72),
    }, domain='INSTANCE', data_type='FLOAT').outputs['Geometry']

    lod_geo = g.node('GeometryNodeSwitch', {
        'Switch': gi['Far Detail'],
        'False': near_joined.outputs['Geometry'],
        'True': far_s2,
    }, input_type='GEOMETRY').outputs['Output']

    with_base = g.node('GeometryNodeJoinGeometry')
    g.connect(gi['Geometry'], with_base.inputs['Geometry'])
    g.connect(lod_geo, with_base.inputs['Geometry'])
    out_sw = g.node('GeometryNodeSwitch', {
        'Switch': gi['Keep Base'],
        'False': lod_geo,
        'True': with_base.outputs['Geometry'],
    }, input_type='GEOMETRY').outputs['Output']
    g.node('NodeGroupOutput', {'Geometry': out_sw})
    own.stamp(tree)
    return tree


# ── Shared Geometry Nodes Group 2: Tapered Branches & Twigs (`NE_BranchTwigs`) ──

def _branch_twigs_group(directional=False):
    """Return the single reusable `NE_BranchTwigs` Geometry Nodes tree.

    Eliminates flat circular branch cuts in mid-air: starting tucked slightly inside each engine
    branch stub's distal cap (`Tip Pos`, `Tip Dir`, `Tip Radius`), grows curving tapered secondary
    limbs that fork into fine pointed twigs (down to 2 mm radius) carrying radiating leaf sprays
    directly at the twig ends.
    """
    name = 'NE_BranchTwigs Wind' if directional else 'NE_BranchTwigs'
    existing = own.find(bpy.data.node_groups, name)
    if existing is not None:
        return existing

    tree = bpy.data.node_groups.new(name, 'GeometryNodeTree')

    def add_in(name, stype, default=None, lo=None, hi=None):
        s = tree.interface.new_socket(name=name, in_out='INPUT', socket_type=stype)
        if default is not None:
            s.default_value = default
        if lo is not None:
            s.min_value = lo
        if hi is not None:
            s.max_value = hi
        return s

    add_in('Geometry', 'NodeSocketGeometry')
    add_in('Tip Pos', 'NodeSocketVector', (0.0, 0.0, 2.0))
    add_in('Tip Dir', 'NodeSocketVector', (0.0, 0.0, 1.0))
    add_in('Tip Radius', 'NodeSocketFloat', 0.025, 0.002, 0.25)
    add_in('Bark Material', 'NodeSocketMaterial')
    add_in('Leaf', 'NodeSocketObject')
    add_in('Leaf Material', 'NodeSocketMaterial')
    add_in('Leaf Size', 'NodeSocketFloat', 0.105, 0.02, 0.40)
    add_in('Wind Strength', 'NodeSocketFloat', 0.28, 0.0, 1.5)
    add_in('Wind Phase', 'NodeSocketFloat', 0.0)
    add_in('Seed', 'NodeSocketInt', 1)
    add_in('Far Detail', 'NodeSocketBool', False)
    if directional:
        add_in('Wind axis', 'NodeSocketVector', (0., 0., 0.))
    tree.interface.new_socket(name='Geometry', in_out='OUTPUT', socket_type='NodeSocketGeometry')

    g = Graph(tree)
    m, v = g.math, g.vec
    gi = g.node('NodeGroupInput').outputs

    # Build a deterministic branch-local orthonormal frame (T = outward tangent, U, V = perpendiculars),
    # rotated by Seed around T so sibling branches fork at natural varied 3D azimuths!
    T = v('NORMALIZE', gi['Tip Dir'])
    u0 = v('NORMALIZE', v('CROSS_PRODUCT', T, (0.17, 0.23, 0.96)))
    v0 = v('CROSS_PRODUCT', T, u0)
    roll = m('MULTIPLY', gi['Seed'], 1.618034)
    cr, sr = m('COSINE', roll), m('SINE', roll)
    U = v('ADD', v('SCALE', u0, cr), v('SCALE', v0, sr))
    V = v('SUBTRACT', v('SCALE', v0, cr), v('SCALE', u0, sr))

    # Scale limb extension lengths gently with Tip Radius so tapered boughs & fine twigs reach cleanly into
    # the canopy leaf sprays WITHOUT protruding past the engine tree's original crown silhouette!
    base_len = m('MAXIMUM', 0.14, m('MINIMUM', 0.30, m('MULTIPLY', gi['Tip Radius'], 9.0)))
    # Overlap start slightly INSIDE the blunt stub (-0.65 * TipRadius) so the taper hides the flat cap seamlessly!
    origin = v('ADD', gi['Tip Pos'], v('SCALE', T, m('MULTIPLY', gi['Tip Radius'], -0.65)))

    def pt_rel(base, dt, du, dv):
        return v('ADD', base, v('ADD', v('SCALE', T, m('MULTIPLY', base_len, dt)),
                                v('ADD', v('SCALE', U, m('MULTIPLY', base_len, du)),
                                  v('SCALE', V, m('MULTIPLY', base_len, dv)))))

    prof_limb = g.node('GeometryNodeCurvePrimitiveCircle', {'Resolution': 6, 'Radius': 1.0}).outputs['Curve']
    prof_twig = g.node('GeometryNodeCurvePrimitiveCircle', {'Resolution': 4, 'Radius': 1.0}).outputs['Curve']

    def make_tapered_tube(p0, p1, p2, r0, r1, res, is_twig=False):
        bez = g.node('GeometryNodeCurveQuadraticBezier', {
            'Resolution': res, 'Start': p0, 'Middle': p1, 'End': p2,
        }).outputs['Curve']
        fac = g.node('GeometryNodeSplineParameter').outputs['Factor']
        rad = m('ADD', m('MULTIPLY', m('SUBTRACT', 1.0, fac), r0), m('MULTIPLY', fac, r1))
        crv = g.node('GeometryNodeSetCurveRadius', {'Curve': bez, 'Radius': rad}).outputs['Curve']
        # In Blender 5.x CurveToMesh takes `Scale` directly as a field along the spline!
        mesh = g.node('GeometryNodeCurveToMesh', {
            'Curve': crv, 'Profile Curve': prof_twig if is_twig else prof_limb,
            'Scale': rad, 'Fill Caps': True,
        }).outputs['Mesh']
        sm = g.node('GeometryNodeSetShadeSmooth', {'Mesh': mesh, 'Shade Smooth': True}).outputs['Mesh']
        return crv, sm

    # ── Primary tapered continuation + 2 forked secondary boughs from the branch end ──
    # Main continuation (tapers smoothly 0.96*R -> 0.28*R)
    m_mid = pt_rel(origin, 0.52, 0.06, 0.05)
    m_end = pt_rel(origin, 1.00, 0.14, 0.11)
    _, m_mesh = make_tapered_tube(origin, m_mid, m_end,
                                  m('MULTIPLY', gi['Tip Radius'], 0.96),
                                  m('MULTIPLY', gi['Tip Radius'], 0.26), 6, is_twig=False)

    # Fork A (+U, slight +V arch, starts 22% along continuation)
    fa_p0 = pt_rel(origin, 0.22, 0.02, 0.02)
    fa_p1 = pt_rel(fa_p0, 0.44, 0.28, 0.16)
    fa_p2 = pt_rel(fa_p0, 0.80, 0.52, 0.24)
    _, fa_mesh = make_tapered_tube(fa_p0, fa_p1, fa_p2,
                                   m('MULTIPLY', gi['Tip Radius'], 0.72),
                                   m('MULTIPLY', gi['Tip Radius'], 0.20), 5, is_twig=False)

    # Fork B (-U, slight -V sweep, starts 38% along continuation)
    fb_p0 = pt_rel(origin, 0.38, 0.04, 0.03)
    fb_p1 = pt_rel(fb_p0, 0.40, -0.26, -0.18)
    fb_p2 = pt_rel(fb_p0, 0.72, -0.46, -0.26)
    _, fb_mesh = make_tapered_tube(fb_p0, fb_p1, fb_p2,
                                   m('MULTIPLY', gi['Tip Radius'], 0.58),
                                   m('MULTIPLY', gi['Tip Radius'], 0.16), 5, is_twig=False)

    # ── 6 Fine Pointed Terminal Twigs (tapering cleanly down to 1.8 mm -> ZERO flat cuts in air!) ──
    twig_specs = (
        # (start_pt, r_start_mul, mid_rel, end_rel)
        (m_end, 0.28, (0.28,  0.14,  0.10), (0.56,  0.24,  0.18)),
        (m_end, 0.24, (0.26, -0.12,  0.14), (0.50, -0.22,  0.24)),
        (fa_p2, 0.22, (0.24,  0.22,  0.12), (0.48,  0.38,  0.18)),
        (fa_p2, 0.18, (0.22,  0.10, -0.16), (0.42,  0.18, -0.28)),
        (fb_p2, 0.18, (0.24, -0.20, -0.08), (0.46, -0.34, -0.14)),
        (fb_p2, 0.16, (0.22, -0.08,  0.16), (0.40, -0.16,  0.28)),
    )
    twig_meshes, twig_curves = [], []
    for sp, rmul, (m1, m2, m3), (e1, e2, e3) in twig_specs:
        c, tm = make_tapered_tube(
            sp, pt_rel(sp, m1, m2, m3), pt_rel(sp, e1, e2, e3),
            m('MAXIMUM', 0.0042, m('MULTIPLY', gi['Tip Radius'], rmul)),
            0.0018, 4, is_twig=True,
        )
        twig_curves.append(c)
        twig_meshes.append(tm)

    # Far mode: simple tapered point extension (just main continuation tapered to 3 mm tip!).
    _, far_ext = make_tapered_tube(
        origin, m_mid, pt_rel(origin, 1.15, 0.14, 0.10),
        m('MULTIPLY', gi['Tip Radius'], 0.96), 0.0032, 4, is_twig=False,
    )

    near_wood = g.node('GeometryNodeJoinGeometry')
    for wm in (m_mesh, fa_mesh, fb_mesh, *twig_meshes):
        g.connect(wm, near_wood.inputs['Geometry'])
    wood_lod = g.node('GeometryNodeSwitch', {
        'Switch': gi['Far Detail'],
        'False': near_wood.outputs['Geometry'],
        'True': far_ext,
    }, input_type='GEOMETRY').outputs['Output']
    wood_mat = g.node('GeometryNodeSetMaterial', {
        'Geometry': wood_lod, 'Material': gi['Bark Material'],
    }).outputs['Geometry']

    # ── Radiating Leaf Sprays Directly at the Fine Terminal Twig Ends (Near mode) ──
    all_twigs_crv = g.node('GeometryNodeJoinGeometry')
    for tc in twig_curves:
        g.connect(tc, all_twigs_crv.inputs['Geometry'])
    # Sample 3 spray stations along the outer half of each terminal twig (t in 0.45..1.00) -> 18 twig tips per branch!
    resamp = g.node('GeometryNodeResampleCurve', {
        'Curve': all_twigs_crv.outputs['Geometry'], 'Count': 4,
    }).outputs['Curve']
    fac_t = g.node('GeometryNodeSplineParameter').outputs['Factor']
    tang = g.node('GeometryNodeInputTangent').outputs['Tangent']
    cap_t = g.node('GeometryNodeCaptureAttribute', domain='POINT')
    cap_t.capture_items.new('VECTOR', 'Tang')
    g.connect(resamp, cap_t.inputs['Geometry'])
    g.connect(tang, cap_t.inputs['Tang'])
    del_base = g.node('GeometryNodeDeleteGeometry', {
        'Geometry': cap_t.outputs['Geometry'],
        'Selection': m('LESS_THAN', fac_t, 0.34),
    }, domain='POINT').outputs['Geometry']
    t_pts = g.node('GeometryNodeCurveToPoints', {
        'Curve': del_base,
    }, mode='EVALUATED').outputs['Points']
    t_tang = cap_t.outputs['Tang']
    t_id = g.node('GeometryNodeInputID').outputs['ID']
    cap_tid = g.node('GeometryNodeCaptureAttribute', domain='POINT')
    cap_tid.capture_items.new('INT', 'Tid')
    g.connect(t_pts, cap_tid.inputs['Geometry'])
    g.connect(t_id, cap_tid.inputs['Tid'])

    # Duplicate each twig tip into a 4-leaf spray radiating from the fine woody twig end!
    t_dup = g.node('GeometryNodeDuplicateElements', {
        'Geometry': cap_tid.outputs['Geometry'], 'Amount': 4,
    }, domain='POINT')
    tl_pts = t_dup.outputs['Geometry']
    tl_i = t_dup.outputs['Duplicate Index']
    tl_uid = m('ADD', m('ADD', m('MULTIPLY', gi['Seed'], 997.0), m('MULTIPLY', cap_tid.outputs['Tid'], 13.0)), tl_i)

    tu = v('NORMALIZE', v('CROSS_PRODUCT', t_tang, (0.19, 0.27, 0.94)))
    tv = v('CROSS_PRODUCT', t_tang, tu)
    taz = m('ADD', m('MULTIPLY', cap_tid.outputs['Tid'], 1.7), m('MULTIPLY', tl_i, 2.399963))
    t_rad = v('ADD', v('SCALE', tu, m('COSINE', taz)), v('SCALE', tv, m('SINE', taz)))
    tl_dir = v('NORMALIZE', v('ADD', v('ADD', t_tang, v('SCALE', t_rad, 0.82)), (0.0, 0.0, -0.18)))
    tl_rot0 = g.node('FunctionNodeAlignRotationToVector', {
        'Vector': tl_dir, 'Factor': 1.0,
    }, axis='Y', pivot_axis='AUTO').outputs['Rotation']
    tl_rot1 = g.node('FunctionNodeRotateRotation', {
        'Rotation': tl_rot0,
        'Rotate By': g.node('FunctionNodeRandomValue', {
            'Min': (-0.35, -0.65, -0.35), 'Max': (0.35, 0.65, 0.35), 'ID': tl_uid, 'Seed': m('ADD', gi['Seed'], 37),
        }, data_type='FLOAT_VECTOR').outputs['Value'],
    }, rotation_space='LOCAL').outputs['Rotation']

    tp_pos = g.node('GeometryNodeInputPosition').outputs['Position']
    tx, ty, tz = g.split(tp_pos)
    tw_arg = m('ADD', gi['Wind Phase'], m('ADD', m('MULTIPLY', tx, 1.9), m('ADD', m('MULTIPLY', ty, 1.5), m('MULTIPLY', tz, 1.1))))
    tw_g = m('MULTIPLY', m('SINE', tw_arg), m('MULTIPLY', gi['Wind Strength'], 0.34))
    tw_f = m('MULTIPLY', m('SINE', m('ADD', m('MULTIPLY', gi['Wind Phase'], 2.0), m('MULTIPLY', tl_uid, 2.399))),
             m('MULTIPLY', gi['Wind Strength'], 0.22))
    tl_rot = g.node('FunctionNodeRotateRotation', {
        'Rotation': tl_rot1,
        'Rotate By': g.xyz(m('ADD', tw_g, tw_f), m('MULTIPLY', tw_f, 0.75), m('MULTIPLY', tw_g, 0.65)),
    }, rotation_space='LOCAL').outputs['Rotation']

    tl_sc = m('MULTIPLY', gi['Leaf Size'], g.node('FunctionNodeRandomValue', {
        'Min': 0.72, 'Max': 1.18, 'ID': tl_uid, 'Seed': m('ADD', gi['Seed'], 61),
    }, data_type='FLOAT').outputs['Value'])
    l_info = g.node('GeometryNodeObjectInfo', {'Object': gi['Leaf'], 'As Instance': False})
    l_geo = g.node('GeometryNodeSetMaterial', {
        'Geometry': l_info.outputs['Geometry'], 'Material': gi['Leaf Material'],
    }).outputs['Geometry']
    tl_inst = g.node('GeometryNodeInstanceOnPoints', {
        'Points': tl_pts, 'Instance': l_geo, 'Rotation': _bend(g, gi, tl_rot), 'Scale': g.xyz(tl_sc, tl_sc, tl_sc),
    }).outputs['Instances']
    tl_s1 = g.node('GeometryNodeStoreNamedAttribute', {
        'Geometry': tl_inst, 'Name': 'leaf_var',
        'Value': g.node('FunctionNodeRandomValue', {
            'Min': 0.0, 'Max': 1.0, 'ID': tl_uid, 'Seed': m('ADD', gi['Seed'], 89),
        }, data_type='FLOAT').outputs['Value'],
    }, domain='INSTANCE', data_type='FLOAT').outputs['Geometry']
    tl_s2 = g.node('GeometryNodeStoreNamedAttribute', {
        'Geometry': tl_s1, 'Name': 'leaf_depth', 'Value': 0.84,
    }, domain='INSTANCE', data_type='FLOAT').outputs['Geometry']

    empty_geo = g.node('GeometryNodePoints', {'Count': 0}).outputs['Points']
    twig_leaves_lod = g.node('GeometryNodeSwitch', {
        'Switch': gi['Far Detail'],
        'False': tl_s2,
        'True': empty_geo,
    }, input_type='GEOMETRY').outputs['Output']

    out_join = g.node('GeometryNodeJoinGeometry')
    g.connect(gi['Geometry'], out_join.inputs['Geometry'])
    g.connect(wood_mat, out_join.inputs['Geometry'])
    g.connect(twig_leaves_lod, out_join.inputs['Geometry'])
    g.node('NodeGroupOutput', {'Geometry': out_join.outputs['Geometry']})
    own.stamp(tree)
    return tree


# ── Tree Detection, Distal Branch-Tip Measurement, Live Application & Seamless Wind Loop ──

_LOBE_TOKENS = (
    'leafpad', 'leafwing', 'leaftuft', 'apexmain', 'apexcounter',
    'spirelobe', 'willowcurtain', 'canopy', 'foliage', 'crown',
)
_BRANCH_TOKENS = ('branch.', 'subbranch', 'leaderbranch')


def _is_canopy_lobe(obj):
    if obj.type != 'MESH' or not obj.data or not obj.data.vertices:
        return False
    low = obj.name.lower()
    if any(t in low for t in ('trunk', 'root', 'planter', 'soil', 'branch')):
        return False
    if any(t in low for t in _LOBE_TOKENS):
        return True
    return bool(obj.data.materials and obj.data.materials[0] and obj.data.materials[0].get('ne_family') == 'foliage')


def _is_stub_branch(obj):
    if obj.type != 'MESH' or not obj.data or not obj.data.vertices:
        return False
    low = obj.name.lower()
    if 'trunk' in low or 'root' in low:
        return False
    return any(t in low for t in _BRANCH_TOKENS)


def _detect_branch_tip(obj):
    """Detect the distal cut cap center, outward unit tangent, and cap radius of a branch tube mesh."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    poles = [v for v in bm.verts if len(v.link_edges) >= 7]
    candidates = []
    for pv in poles:
        ring = [e.other_vert(pv) for e in pv.link_edges]
        r = sum((rv.co - pv.co).length for rv in ring) / max(1, len(ring))
        prev = []
        ring_set = set(ring)
        for rv in ring:
            for e in rv.link_edges:
                ov = e.other_vert(rv)
                if ov is not pv and ov not in ring_set:
                    prev.append(ov.co)
        if prev:
            prev_c = sum(prev, Vector((0.0, 0.0, 0.0))) / len(prev)
            d = (pv.co - prev_c)
            d = d.normalized() if d.length > 1e-6 else Vector((0.0, 0.0, 1.0))
        else:
            d = Vector((0.0, 0.0, 1.0))
        # Distal tip of a tapered branch has the smaller radius and higher Z than its base.
        candidates.append((r, -pv.co.z, pv.co.copy(), d))
    bm.free()
    if candidates:
        candidates.sort(key=lambda c: (c[0], c[1]))
        r, _, pos, d = candidates[0]
        return tuple(pos), tuple(d), max(0.004, float(r))
    # Fallback for non-capped meshes: pick highest-Z cluster.
    verts = [v.co for v in obj.data.vertices]
    top = max(verts, key=lambda c: c.z)
    bot = min(verts, key=lambda c: c.z)
    d = (top - bot).normalized() if (top - bot).length > 1e-6 else Vector((0.0, 0.0, 1.0))
    return tuple(top), tuple(d), 0.018


def _mod_sockets(ng):
    return {item.name: item.identifier for item in ng.interface.items_tree if item.in_out == 'INPUT'}


def _set_mod_in(mod, socks, name, value):
    ident = socks.get(name)
    if ident is None:
        return
    prop = getattr(mod.properties.inputs, ident)
    prop.value = value


def attach_wind_driver(obj, mod, *, loop_length=6.0, phase_offset=0.0, scene=None, wind=None):
    """Loop the leaf phase, or key the shot's gusts across the scene frame range."""
    ng = mod.node_group
    if isinstance(wind, Wind) and 'Wind axis' not in _mod_sockets(ng):
        mod.node_group = ng = _branch_twigs_group(True) if 'Tip Pos' in _mod_sockets(ng) else _leaf_canopy_group(True)
    ident = _mod_sockets(ng).get('Wind Phase')
    if not ident:
        return 0
    sc = scene or bpy.context.scene
    fps = float(sc.render.fps) / float(sc.render.fps_base or 1.0) if sc else 24.0
    start = int(sc.frame_start) if sc else 1
    loop_frames = max(2, int(round(max(0.25, float(loop_length)) * fps)))
    prop = getattr(mod.properties.inputs, ident)
    data_path = prop.path_from_id('value')
    obj.driver_remove(data_path)
    sockets = _mod_sockets(ng)
    strength = getattr(mod.properties.inputs, sockets['Wind Strength'])
    if obj.get('nengine_leaf_wind'):
        anim = obj.animation_data
        bag = action_get_channelbag_for_slot(anim.action, anim.action_slot) if anim and anim.action else None
        for curve in list(bag.fcurves) if bag else ():
            if curve.data_path in (data_path, strength.path_from_id('value')):
                bag.fcurves.remove(curve)
        obj['nengine_leaf_wind'] = False
        _set_mod_in(mod, sockets, 'Wind axis', (0., 0., 0.))
        if not isinstance(wind, Wind):
            made(obj, 'foliage', wind=None)
    if isinstance(wind, Wind):
        obj['nengine_leaf_wind'] = True
        bend = Vector((0., 0., 1.)).cross(Vector(wind.direction))
        _set_mod_in(mod, sockets, 'Wind axis', obj.matrix_world.to_quaternion().inverted() @ bend)
        x, y, z = obj.matrix_world @ (sum((Vector(p) for p in obj.bound_box), Vector()) / 8)
        delay = wind.field.arrival(x, -y)
        for frame in range(start, sc.frame_end + 1):
            t = wind.seconds(frame)
            w = wind.field.sample(x, z - wind.ground, -y, t)
            strength.value = min(1.5, .07 * w.speed)
            prop.value = math.tau * (t - delay) * fps / loop_frames + phase_offset
            strength.keyframe_insert('value', frame=frame)
            prop.keyframe_insert('value', frame=frame)
        _mark(obj, wind)
        made(obj, 'foliage', **wind.sources)
        return sc.frame_end + 1 - start
    fc = prop.driver_add('value')
    drv = fc.driver
    drv.type = 'SCRIPTED'
    drv.expression = f'2.0 * pi * ((frame - {start}) / {float(loop_frames)}) + {float(phase_offset):.4f}'
    return loop_frames


def _find_bark_material(tree_objs):
    for obj in tree_objs:
        if obj.type == 'MESH' and obj.data and obj.data.materials:
            low = obj.name.lower()
            mat = obj.data.materials[0]
            if mat is not None and (mat.get('ne_family') == 'bark' or any(k in low for k in ('trunk', 'branch'))):
                return mat
    return None


def apply_tree_foliage(
    tree_objs,
    *,
    kind='oak',
    season='Summer',
    density=None,
    leaf_size=None,
    detail='Near',
    depth_fill=None,
    translucency=None,
    wind=None,
    loop_length=6.0,
    wetness=0.0,
    taper_branches=True,
    twig_sprigs=True,
    seed=1,
    scene=None,
):
    """Upgrade `createBotanicalTree` lobes & blunt branches with Geometry Nodes leaf sprays and tapered twigs.

    Preserves the exact engine trunk, branch layout and silhouette bounds while:
      1. Replacing solid canopy lobes with real-size leaf sprays at the ends of fine woody shoots
         (or compact `'Far'` multi-leaf spray clusters for distant trees);
      2. Smoothly extending every blunt branch cut (`branch.*`, `subBranch.*`, `leaderBranch`) into
         tapering secondary boughs & pointed fine twigs carrying radiating leaf sprays.
    """
    preset_by_kind = {'oak': 'Oak', 'plane': 'Plane', 'linden': 'Linden', 'needle': 'Pine'}
    p = FOLIAGE_PRESETS[preset_by_kind.get(kind, 'Oak')]

    eff_density = float(p['density'] if density is None else density)
    eff_size = float(p['leaf_size'] if leaf_size is None else leaf_size)
    eff_depth = float(p['depth_fill'] if depth_fill is None else depth_fill)
    eff_trans = float(p['translucency'] if translucency is None else translucency)
    eff_wind = float(p['wind'] if wind is None or isinstance(wind, Wind) else wind)
    if isinstance(wind, Wind):
        bpy.context.view_layer.update()
    is_far = str(detail).lower() == 'far'

    mat = leaf_material(season=season, translucency=eff_trans, wetness=wetness, label=f'NE_LeafMat_{kind}_{season}')
    bark_mat = _find_bark_material(tree_objs)
    proto_near = leaf_prototype(kind, material=mat, detail='Near')
    proto_far = leaf_prototype(kind, material=mat, detail='Far')
    proto_shoot = _twig_shoot_prototype(bark_mat)

    ng_canopy = _leaf_canopy_group(isinstance(wind, Wind))
    socks_c = _mod_sockets(ng_canopy)
    ng_twigs = _branch_twigs_group(isinstance(wind, Wind))
    socks_t = _mod_sockets(ng_twigs)

    lobe_objs, branch_objs, skipped = [], [], {}
    for i, obj in enumerate(tree_objs):
        if _is_canopy_lobe(obj):
            mod = obj.modifiers.get('NE_LeafCanopy') or obj.modifiers.new('NE_LeafCanopy', 'NODES')
            mod.node_group = ng_canopy
            _set_mod_in(mod, socks_c, 'Leaf', proto_near)
            _set_mod_in(mod, socks_c, 'Far Leaf', proto_far)
            _set_mod_in(mod, socks_c, 'Twig Shoot', proto_shoot)
            _set_mod_in(mod, socks_c, 'Material', mat)
            if bark_mat is not None:
                _set_mod_in(mod, socks_c, 'Bark Material', bark_mat)
            _set_mod_in(mod, socks_c, 'Density', eff_density)
            _set_mod_in(mod, socks_c, 'Leaf Size', eff_size)
            _set_mod_in(mod, socks_c, 'Depth Fill', eff_depth)
            _set_mod_in(mod, socks_c, 'Wind Strength', eff_wind / 100.0)
            _set_mod_in(mod, socks_c, 'Wind Phase', 0.0)
            _set_mod_in(mod, socks_c, 'Seed', int(seed) + i * 19)
            _set_mod_in(mod, socks_c, 'Keep Base', False)
            _set_mod_in(mod, socks_c, 'Far Detail', is_far)
            obj['ne_foliage_kind'] = kind
            obj['ne_foliage_season'] = season
            obj['ne_foliage_detail'] = 'Far' if is_far else 'Near'
            if eff_wind > 0.0 or obj.get('nengine_leaf_wind'):
                attach_wind_driver(obj, mod, loop_length=loop_length, phase_offset=i * 0.45, scene=scene, wind=wind)
            lobe_objs.append(obj)
        elif (taper_branches or twig_sprigs) and _is_stub_branch(obj):
            tip_pos, tip_dir, tip_r = _detect_branch_tip(obj)
            b_mat = (obj.data.materials[0] if obj.data.materials and obj.data.materials[0] else bark_mat)
            mod = obj.modifiers.get('NE_BranchTwigs') or obj.modifiers.new('NE_BranchTwigs', 'NODES')
            mod.node_group = ng_twigs
            _set_mod_in(mod, socks_t, 'Tip Pos', tip_pos)
            _set_mod_in(mod, socks_t, 'Tip Dir', tip_dir)
            _set_mod_in(mod, socks_t, 'Tip Radius', tip_r)
            if b_mat is not None:
                _set_mod_in(mod, socks_t, 'Bark Material', b_mat)
            _set_mod_in(mod, socks_t, 'Leaf', proto_near)
            _set_mod_in(mod, socks_t, 'Leaf Material', mat)
            _set_mod_in(mod, socks_t, 'Leaf Size', eff_size * 0.94)
            _set_mod_in(mod, socks_t, 'Wind Strength', eff_wind / 100.0)
            _set_mod_in(mod, socks_t, 'Wind Phase', 0.0)
            _set_mod_in(mod, socks_t, 'Seed', int(seed) + 313 + i * 29)
            _set_mod_in(mod, socks_t, 'Far Detail', is_far)
            obj['ne_foliage_kind'] = kind
            obj['ne_foliage_season'] = season
            obj['ne_foliage_detail'] = 'Far' if is_far else 'Near'
            if eff_wind > 0.0 or obj.get('nengine_leaf_wind'):
                attach_wind_driver(obj, mod, loop_length=loop_length, phase_offset=i * 0.65, scene=scene, wind=wind)
            branch_objs.append(obj)
        elif isinstance(wind, Wind):
            skipped[obj.name] = 'no canopy or enabled twig modifier'

    return {
        'kind': kind,
        'season': season,
        'detail': 'Far' if is_far else 'Near',
        'prototype': proto_near,
        'far_prototype': proto_far,
        'material': mat,
        'bark_material': bark_mat,
        'node_group': ng_canopy,
        'twig_node_group': ng_twigs,
        'lobes': lobe_objs,
        'twigs': branch_objs,
        **({'skipped': skipped} if isinstance(wind, Wind) else {}),
    }


def update_tree_foliage(rig, *, kind=None, season=None, density=None, leaf_size=None,
                        detail=None, depth_fill=None, translucency=None, wind=None, wetness=None):
    """Live-update leaf kind, season, density, real leaf size, Near/Far detail, wind or wetness in < 200 ms."""
    ng_c = rig['node_group']
    socks_c = _mod_sockets(ng_c)
    ng_t = rig.get('twig_node_group')
    socks_t = _mod_sockets(ng_t) if ng_t is not None else {}
    mat = rig['material']

    if kind is not None and kind != rig['kind']:
        proto_near = leaf_prototype(kind, material=mat, detail='Near')
        proto_far = leaf_prototype(kind, material=mat, detail='Far')
        rig['prototype'] = proto_near
        rig['far_prototype'] = proto_far
        rig['kind'] = kind
        for obj in rig['lobes']:
            mod = obj.modifiers.get('NE_LeafCanopy')
            if mod is not None:
                _set_mod_in(mod, socks_c, 'Leaf', proto_near)
                _set_mod_in(mod, socks_c, 'Far Leaf', proto_far)
                obj['ne_foliage_kind'] = kind
        for obj in rig['twigs']:
            mod = obj.modifiers.get('NE_BranchTwigs')
            if mod is not None:
                _set_mod_in(mod, socks_t, 'Leaf', proto_near)
                obj['ne_foliage_kind'] = kind

    if season is not None or translucency is not None or wetness is not None:
        grp = mat.node_tree.nodes.get('NE_LeafShade')
        if grp is not None:
            if season is not None:
                if season not in SEASON_PALETTES:
                    raise ValueError(f'Unknown season: {season!r}')
                pal = SEASON_PALETTES[season]
                grp.inputs['Deep Color'].default_value = _rgba(pal[0])
                grp.inputs['Mid Color'].default_value = _rgba(pal[1])
                grp.inputs['Young Color'].default_value = _rgba(pal[2])
                grp.inputs['Backlit Color'].default_value = _rgba(pal[3])
                rig['season'] = season
            if translucency is not None:
                grp.inputs['Translucency'].default_value = max(0.0, min(0.72, float(translucency) / 100.0))
            if wetness is not None:
                grp.inputs['Wetness'].default_value = max(0.0, min(100.0, float(wetness)))

    is_far = (str(detail).lower() == 'far') if detail is not None else None
    if is_far is not None:
        rig['detail'] = 'Far' if is_far else 'Near'

    for obj in rig['lobes']:
        mod = obj.modifiers.get('NE_LeafCanopy')
        if mod is None:
            continue
        if density is not None:
            _set_mod_in(mod, socks_c, 'Density', float(density))
        if leaf_size is not None:
            _set_mod_in(mod, socks_c, 'Leaf Size', float(leaf_size))
        if depth_fill is not None:
            _set_mod_in(mod, socks_c, 'Depth Fill', float(depth_fill))
        if isinstance(wind, Wind) or (wind is not None and obj.get('nengine_leaf_wind')):
            attach_wind_driver(obj, mod, wind=wind)
        if wind is not None and not isinstance(wind, Wind):
            _set_mod_in(mod, socks_c, 'Wind Strength', max(0.0, float(wind)) / 100.0)
        if is_far is not None:
            _set_mod_in(mod, socks_c, 'Far Detail', is_far)
            obj['ne_foliage_detail'] = 'Far' if is_far else 'Near'
        obj.update_tag(refresh={'DATA'})

    for obj in rig['twigs']:
        mod = obj.modifiers.get('NE_BranchTwigs')
        if mod is None:
            continue
        if leaf_size is not None:
            _set_mod_in(mod, socks_t, 'Leaf Size', float(leaf_size) * 0.94)
        if isinstance(wind, Wind) or (wind is not None and obj.get('nengine_leaf_wind')):
            attach_wind_driver(obj, mod, wind=wind)
        if wind is not None and not isinstance(wind, Wind):
            _set_mod_in(mod, socks_t, 'Wind Strength', max(0.0, float(wind)) / 100.0)
        if is_far is not None:
            _set_mod_in(mod, socks_t, 'Far Detail', is_far)
            obj['ne_foliage_detail'] = 'Far' if is_far else 'Near'
        obj.update_tag(refresh={'DATA'})


def count_leaf_instances(tree_objs):
    """Count exact evaluated Geometry Nodes leaf instances (excluding tiny woody shoots) via depsgraph."""
    bpy.context.view_layer.update()
    deps = bpy.context.evaluated_depsgraph_get()
    targets = {
        o.original for o in tree_objs
        if o.modifiers.get('NE_LeafCanopy') is not None or o.modifiers.get('NE_BranchTwigs') is not None
    }
    n = 0
    for inst in deps.object_instances:
        if inst.is_instance and inst.parent is not None and inst.parent.original in targets:
            mats = inst.object.data.materials if (inst.object.type == 'MESH' and inst.object.data) else ()
            if mats and mats[0] is not None and mats[0].get('ne_family') == 'foliage':
                n += 1
    return n


__all__ = (
    'DETAIL_LEVELS', 'FOLIAGE', 'FOLIAGE_DEFAULTS', 'FOLIAGE_PRESETS', 'LEAF_KINDS', 'SEASON_PALETTES',
    'apply_tree_foliage', 'attach_wind_driver', 'count_leaf_instances',
    'leaf_material', 'leaf_prototype', 'update_tree_foliage',
)
