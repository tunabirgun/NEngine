# SPDX-License-Identifier: GPL-3.0-or-later
"""Photometric look, film compositor finish, anti-sparkle curvature roughness, bump scaling and accepted switches."""
import math
from math import log2

import bpy
from bpy.app.handlers import persistent
import numpy as np

from .. import own
from ..library import LUMENS_PER_WATT
from ..library.nodes import Graph
from ..library.shading import attach_rain_panes, order_glass, weighted_normals
from ..options import Field
from .lighting import (
    LIGHT_PRESETS, PRACTICAL_KINDS, _stamp_lamp, apply_light_preset, cut_behind, exclude_blockers, hemisphere_light,
    in_lumens, light_preset_fields, light_preset_note, link_receivers, mark_practical, own_fixture,
    preset_shadow_lamps, remove_light_preset, split_front,
)

# Film defaults (2160 x 3840 framing with 12.4 m orthographic span -> 3.229 mm/pixel).
FILM_PIXEL = 12.4 / 3840.0
INK_COLOR = (0.584, 0.539, 0.462)       # Night Study rim line colour #C9C2B5 (linear)
DARK_INK_COLOR = (0.0, 0.0, 0.0)        # Crisp exposure-invariant black architectural ink outline
MIST_NEAR, MIST_SPAN = 14.0, 20.0
SMOOTH_PX = 0.15

# Clean EEVEE soft-shadow settings and presets (true units; Cycles-refereed Clean is default).
SHADOWS = (
    Field('shadow_rays', 'Shadow Rays', 'count', (1, 4), 1, 'Shadows', 2,
          {'Clean': 1, 'Balanced': 1, 'Crisp': 2, 'Legacy': 4},
          'Virtual shadow-map rays per sample (1 is exact & 2-3x faster on jittered soft lights)'),
    Field('shadow_steps', 'Shadow Steps', 'count', (4, 16), 6, 'Shadows', 2,
          {'Clean': 6, 'Balanced': 6, 'Crisp': 6, 'Legacy': 6},
          'Raymarch steps for non-jittered shadows (kept at 6 so thin shells never leak)'),
    Field('shadow_resolution_limit', 'Resolution Limit', 'm', (0.0002, 0.01), 0.002, 'Shadows', 3,
          {'Clean': 0.002, 'Balanced': 0.002, 'Crisp': 0.001, 'Legacy': 0.001},
          'Finest virtual shadow-map texel size (2 mm matches Cycles before 4 mm softens edges)'),
    Field('shadow_filter_radius', 'Filter Radius', 'px', (0.0, 5.0), 1.2, 'Shadows', 2,
          {'Clean': 1.2, 'Balanced': 1.2, 'Crisp': 1.0, 'Legacy': 1.0},
          'PCF shadow-map filter radius in texels'),
    Field('jitter_soft_lights', 'Jitter Soft Lights', 'bool', (False, True), True, 'Shadows', 2,
          {'Clean': True, 'Balanced': True, 'Crisp': True, 'Legacy': False},
          'Use physically accurate jittered shadow maps on all soft AREA, POINT, SPOT and SUN lights'),
    Field('jitter_overblur', 'Jitter Overblur', '%', (0.0, 50.0), 5.0, 'Shadows', 3,
          {'Clean': 5.0, 'Balanced': 5.0, 'Crisp': 2.0, 'Legacy': 10.0},
          'Extra filter smoothing on jittered shadows (5% calms penumbrae without washing out tight shadows)'),
    Field('render_samples', 'Render Samples', 'count', (32, 256), 96, 'Shadows', 2,
          {'Clean': 96, 'Balanced': 64, 'Crisp': 128, 'Legacy': 96},
          'TAA render samples integrating jittered soft shadows cleanly'),
)
SHADOW_DEFAULTS = {f.name: f.default for f in SHADOWS}
SHADOW_PRESETS = tuple(dict.fromkeys(['Clean'] + [p for f in SHADOWS for p in f.presets]))


def shadow_preset(name='Clean'):
    if name not in SHADOW_PRESETS:
        raise ValueError(f'Unknown shadow preset: {name}')
    return {f.name: f.presets.get(name, f.default) for f in SHADOWS}


def clean_shadows(scene, values=None, *, preset='Clean', set_samples=True, preset_lights_only=False):
    """Apply Cycles-refereed EEVEE soft-shadow settings: 3D jittered shadow maps on all soft lights,
    1 ray/sample, 6 steps, 2 mm resolution limit, 5% overblur, 1024 MB pool and 96 TAA samples."""
    cfg = shadow_preset(preset)
    if values:
        for k, val in values.items():
            if k in cfg:
                cfg[k] = val

    e = scene.eevee
    e.shadow_ray_count = max(1, min(4, int(cfg['shadow_rays'])))
    e.shadow_step_count = max(4, min(16, int(cfg['shadow_steps'])))
    e.shadow_resolution_scale = 1.0
    e.shadow_pool_size = '1024' if preset != 'Legacy' else '512'
    if set_samples:
        e.taa_render_samples = max(32, int(cfg['render_samples']))

    jit_soft = bool(cfg['jitter_soft_lights'])
    overblur = float(cfg['jitter_overblur'])
    filt_r = float(cfg['shadow_filter_radius'])
    max_res = float(cfg['shadow_resolution_limit'])

    touched = 0
    objects = preset_shadow_lamps(scene) if preset_lights_only else _iter_scene_objects(scene)
    for obj in objects:
        if obj.type != 'LIGHT' or not obj.data.use_shadow:
            continue
        ld = obj.data
        is_soft = (
            ld.type == 'AREA'
            or (ld.type in ('POINT', 'SPOT') and getattr(ld, 'shadow_soft_size', 0.0) > 0.002)
            or (ld.type == 'SUN' and getattr(ld, 'angle', 0.0) > 0.01)
        )
        ld.use_shadow_jitter = bool(jit_soft and is_soft)
        ld.shadow_jitter_overblur = overblur
        ld.shadow_filter_radius = filt_r
        ld.shadow_maximum_resolution = max_res
        if preset_lights_only:
            _stamp_lamp(ld)
        touched += 1
    return cfg, touched


def shadow_maps(scene, preset='Clean', *, set_samples=False):
    """Enable EEVEE shadow maps and tune the scene and its unedited preset lamps."""
    if scene.render.engine != 'BLENDER_EEVEE':
        raise ValueError('Shadow maps require EEVEE')
    _, touched = clean_shadows(scene, preset=preset, set_samples=set_samples, preset_lights_only=True)
    scene.eevee.use_shadows = True
    return touched


def color_grade(scene, *, exposure=None, temperature=None, tint=None, look=None):
    """Set selected display controls, preserving the scene's view transform and compositor."""
    view = scene.view_settings
    changes = {'exposure': exposure, 'white_balance_temperature': temperature, 'white_balance_tint': tint}
    for key, value in changes.items():
        prop = view.bl_rna.properties[key]
        if value is not None and not prop.hard_min <= value <= prop.hard_max:
            raise ValueError(f'{key} must be between {prop.hard_min} and {prop.hard_max}')
    if look is not None:
        # OCIO look names depend on the installed configuration and current transform.
        view.look = look
    for key, value in changes.items():
        if value is not None:
            setattr(view, key, value)
    if temperature is not None or tint is not None:
        view.use_white_balance = True
    if exposure is not None:
        effect = _finish_effect(scene)
        if effect and own.free(effect.node_group):
            _set_inputs(effect, {'Exposure Scale': 2.0 ** view.exposure})
    return view


def apply_look(scene, *, stops=-0.35, temperature=7100, transform='AgX'):
    view = scene.view_settings
    view.view_transform = transform
    view.look = 'None'
    view.exposure = log2(LUMENS_PER_WATT) + stops
    view.use_white_balance = True
    view.white_balance_temperature = temperature
    view.white_balance_tint = 0
    scene.eevee.light_threshold = 0.000001


# ── Point 2: Bump height scaling (pixels -> metres) & Stone Relief switch ───

def scale_bump(pixel=None, materials=None):
    """Scale Bump node heights by `pixel` (metres per pixel) or restore true metric relief (`pixel=None`).

    Three.js counts `bumpScale` per pixel while Blender counts Bump `Distance` in metres.
    Calling `scale_bump(pixel)` matches JavaScript's pixel-scaled relief; calling `scale_bump(None)`
    restores real millimetre joint and grain depth.
    """
    mats = [m for m in bpy.data.materials if own.MARK in m or m.get('ne_material')] if materials is None else materials
    scale = float(pixel) if pixel is not None else 1.0
    changed = 0
    for mat in mats:
        if not mat or not mat.node_tree:
            continue
        for node in mat.node_tree.nodes:
            if node.type == 'BUMP':
                dist_in = node.inputs['Distance']
                if dist_in.is_linked:
                    continue
                if 'height' not in node:
                    node['height'] = float(dist_in.default_value)
                dist_in.default_value = float(node['height']) * scale
                node.inputs['Filter Width'].default_value = 1.0 if pixel is not None else max(1.0, float(node.inputs['Filter Width'].default_value))
                changed += 1
        # Also adjust procedural NE_Masonry Bump Depth input (metres) when toggling stone relief.
        fam = mat.node_tree.nodes.get('NE_Family')
        if fam is not None and 'Bump Depth' in fam.inputs:
            bd = fam.inputs['Bump Depth']
            if 'height' not in fam:
                fam['height'] = float(bd.default_value)
            bd.default_value = float(fam['height']) * (1.0 if pixel is None else min(1.0, max(0.02, scale * 8.0)))
            changed += 1
    return changed


relief = scale_bump


# ── Point 3: Curvature roughness rule (stops brass & cloth sub-pixel sparkle) ─

def calm_highlights(pixel, objects=None):
    """Roughen surfaces that turn within one pixel so small bevels, brass and cloth do not glitter.

    Writes per-face curvature `Turn per pixel` on every target mesh (supports both triangles and
    quads/ngons via `calc_loop_triangles`) and idempotently wires `min(1, max(rough, 0.0525) + turn)`
    into each material's Principled BSDF Roughness input.
    """
    attr_name = 'Turn per pixel'
    px = max(0.0, float(pixel))
    source_objs = bpy.data.objects if objects is None else objects
    users = {}
    for obj in source_objs:
        if obj and obj.type == 'MESH' and any(s.material and s.material.node_tree for s in obj.material_slots):
            users.setdefault(obj.data, obj)

    done = set()
    for mesh, obj in users.items():
        n_polys = len(mesh.polygons)
        if not n_polys:
            continue
        mesh.calc_loop_triangles()
        n_tris = len(mesh.loop_triangles)
        if not n_tris:
            continue

        co = np.empty(len(mesh.vertices) * 3, 'f4')
        mesh.vertices.foreach_get('co', co)
        scale = np.asarray(obj.matrix_world.to_scale(), dtype=np.float32)
        verts_s = co.reshape(-1, 3) * scale

        nor = np.empty(len(mesh.loops) * 3, 'f4')
        mesh.corner_normals.foreach_get('vector', nor)
        nor = nor.reshape(-1, 3)

        tri_loops = np.empty(n_tris * 3, 'i4')
        tri_verts = np.empty(n_tris * 3, 'i4')
        tri_polys = np.empty(n_tris, 'i4')
        mesh.loop_triangles.foreach_get('loops', tri_loops)
        mesh.loop_triangles.foreach_get('vertices', tri_verts)
        mesh.loop_triangles.foreach_get('polygon_index', tri_polys)

        p = verts_s[tri_verts].reshape(-1, 3, 3)
        q = nor[tri_loops].reshape(-1, 3, 3)
        a, b = p[:, 1] - p[:, 0], p[:, 2] - p[:, 0]
        da, db = q[:, 1] - q[:, 0], q[:, 2] - q[:, 0]

        la = np.linalg.norm(a, axis=1) + 1e-9
        e = a / la[:, None]
        along = (b * e).sum(1)
        high = np.linalg.norm(b - along[:, None] * e, axis=1) + 1e-9
        du = da / la[:, None]
        dv = (db - along[:, None] * du) / high[:, None]
        tri_turn = np.clip(np.maximum(np.abs(du), np.abs(dv)).max(1) * px, 0.0, 1.0).astype('f4')

        face_turn = np.zeros(n_polys, dtype=np.float32)
        np.maximum.at(face_turn, tri_polys, tri_turn)
        attr = mesh.attributes.get(attr_name) or mesh.attributes.new(attr_name, 'FLOAT', 'FACE')
        attr.data.foreach_set('value', face_turn)
        done.update(s.material for s in obj.material_slots if s.material and s.material.node_tree)

    for mat in done:
        if mat.get('ne_family') == 'glass' or mat.get('ne_rain_pane'):
            continue
        if objects is None and own.MARK not in mat and not mat.get('ne_material'):
            continue
        tree = mat.node_tree
        if tree.nodes.get('NE_CurvatureRough') is not None:
            continue
        shader = next((n for n in tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
        if shader is None:
            continue
        g = Graph(tree)
        s = shader.inputs['Roughness']
        base_r = s.links[0].from_socket if s.is_linked else float(s.default_value)
        rough = g.math('MAXIMUM', base_r, 0.0525)
        turn = g.node('ShaderNodeAttribute', attribute_name=attr_name, name='NE_CurvatureAttr').outputs['Fac']
        added = g.node('ShaderNodeMath', {0: rough, 1: turn}, operation='ADD', use_clamp=True, name='NE_CurvatureRough')
        g.connect(added.outputs[0], s)
    return len(done)


# ── Point 8: Ready Compositor Finish Group (line, contact shade, tone curve) ─

def _moved(g, image, dx, dy):
    return g.node('CompositorNodeTranslate', {0: image, 1: g.math('MULTIPLY', dx, -1.0), 2: g.math('MULTIPLY', dy, -1.0)}).outputs[0]


def _ring(radius):
    k = math.atan2(0.38268, 0.92388)
    for i in range(8):
        yield radius * math.cos(k - i * math.pi / 4.0), radius * math.sin(k - i * math.pi / 4.0)


def _slope(g, depth, x, y, reach=2.0):
    m = g.math
    ahead = m('SUBTRACT', _moved(g, depth, reach * x, reach * y), depth)
    behind = m('SUBTRACT', depth, _moved(g, depth, -reach * x, -reach * y))
    first = m('LESS_THAN', m('ABSOLUTE', ahead), m('ABSOLUTE', behind))
    return m('DIVIDE', m('ADD', behind, m('MULTIPLY', first, m('SUBTRACT', ahead, behind))), reach)


def _smooth4(g, image, by):
    m = g.math
    a = m('ADD', _moved(g, image, by, by), _moved(g, image, -by, by))
    b = m('ADD', _moved(g, image, by, -by), _moved(g, image, -by, -by))
    return m('MULTIPLY', 0.25, m('ADD', a, b))


def _step(g, a, b, x):
    return g.node('ShaderNodeMapRange', {0: x, 1: a, 2: b}, interpolation_type='SMOOTHSTEP', clamp=True).outputs[0]


def _shoulder(g, image, start, cap, enabled, exp_scale=1.0):
    """Hue-preserving highlight shoulder bending smoothly from `start` towards `cap` in display-exposed space."""
    m = g.math
    inv_exp = m('DIVIDE', 1.0, m('MAXIMUM', exp_scale, 1e-6))
    start_lin = m('MULTIPLY', start, inv_exp)
    cap_lin = m('MULTIPLY', cap, inv_exp)
    s = g.node('CompositorNodeSeparateColor', {0: image}).outputs
    peak = m('MAXIMUM', s[0], m('MAXIMUM', s[1], s[2]))
    span = m('MAXIMUM', m('SUBTRACT', cap_lin, start_lin), 1e-9)
    bent = m('ADD', start_lin, m('MULTIPLY', span,
             m('SUBTRACT', 1.0, m('EXPONENT', m('DIVIDE', m('SUBTRACT', start_lin, peak), span)))))
    capped = m('MINIMUM', peak, m('MAXIMUM', bent, m('MINIMUM', peak, start_lin)))
    raw_share = m('DIVIDE', capped, m('MAXIMUM', peak, 1e-9))
    # Mix between 1.0 (off) and raw_share (on) via the Tone Curve switch.
    share = m('ADD', 1.0, m('MULTIPLY', enabled, m('SUBTRACT', raw_share, 1.0)))
    return g.node('CompositorNodeCombineColor', {
        0: m('MULTIPLY', s[0], share),
        1: m('MULTIPLY', s[1], share),
        2: m('MULTIPLY', s[2], share),
    }).outputs[0]


def _finish_effect(scene):
    """The compositor effect of this scene that holds our group."""
    return next((e for e in scene.compositor_effects
                 if e.node_group and e.node_group.nodes.get('NE_Finish_RLayers')), None)


def _own_reader(scene, effect):
    """Let the group read the passes of `scene`. A copied scene still shares the group of its original."""
    if effect.node_group.nodes['NE_Finish_RLayers'].scene != scene:
        if effect.node_group.users > 1:
            effect.node_group = own.stamp(effect.node_group.copy())
        effect.node_group.nodes['NE_Finish_RLayers'].scene = scene


@persistent
def own_readers(*_):
    for scene in bpy.data.scenes:
        effect = None if scene.library else _finish_effect(scene)
        if effect:
            _own_reader(scene, effect)


def _set_inputs(effect, updates):
    idents = {item.name: item.identifier for item in effect.node_group.interface.items_tree if item.in_out == 'INPUT'}
    props = effect.properties.inputs
    for name, value in updates.items():
        ident = idents.get(name)
        if ident and hasattr(props, ident):
            getattr(props, ident).value = value


def _finish_group(scene=None):
    """Build the `NE_Finish` Compositor node group (line, contact shade, tone curve)."""
    tree = bpy.data.node_groups.new('NE_Finish', 'CompositorNodeTree')

    def add_in(name, stype, default=None, lo=None, hi=None):
        s = tree.interface.new_socket(name=name, in_out='INPUT', socket_type=stype)
        if default is not None:
            s.default_value = default
        if lo is not None:
            s.min_value = lo
        if hi is not None:
            s.max_value = hi
        return s

    add_in('Image', 'NodeSocketColor')
    add_in('Line', 'NodeSocketBool', True)
    add_in('Line Strength', 'NodeSocketFloat', 0.20, 0.0, 1.0)
    add_in('Line Color', 'NodeSocketColor', (*INK_COLOR, 1.0))
    add_in('Contact Shade', 'NodeSocketBool', True)
    add_in('Contact Strength', 'NodeSocketFloat', 0.068, 0.0, 0.5)
    add_in('Tone Curve', 'NodeSocketBool', True)
    add_in('Shoulder Start', 'NodeSocketFloat', 0.62, 0.20, 0.95)
    add_in('Shoulder Cap', 'NodeSocketFloat', 0.90, 0.50, 1.0)
    add_in('Mist Span', 'NodeSocketFloat', MIST_SPAN, 1.0, 200.0)
    add_in('Scale', 'NodeSocketFloat', 1.0, 0.25, 6.0)
    add_in('Exposure Scale', 'NodeSocketFloat', 1.0, 1e-4, 1e6)
    tree.interface.new_socket(name='Image', in_out='OUTPUT', socket_type='NodeSocketColor')

    g = Graph(tree)
    m, v = g.math, g.vec
    gi = g.node('NodeGroupInput').outputs
    rl = g.node('CompositorNodeRLayers', name='NE_Finish_RLayers')
    if scene is not None:
        rl.scene = scene
    passes = rl.outputs

    span = gi['Mist Span']
    scale = gi['Scale']
    depth = m('MULTIPLY', passes['Mist'], span)

    # 1. Soft rim contour line on the nearer surface (two concentric 8-tap rings scaled to picture height).
    line = 0.0
    for radius, weight in ((0.72, 0.62), (1.38, 0.38)):
        for rx, ry in _ring(radius):
            near = _moved(g, depth, m('MULTIPLY', rx, scale), m('MULTIPLY', ry, scale))
            line = m('ADD', line, m('MULTIPLY', weight, _step(g, 0.08, 0.42, m('SUBTRACT', near, depth))))

    # 2. Slope-compensated depth contact shade in tight surface creases.
    exact = m('MINIMUM', passes['Depth'], 100.0)
    across, up = _slope(g, exact, 1.0, 0.0), _slope(g, exact, 0.0, 1.0)
    contact = 0.0
    for rx, ry in _ring(6.0):
        sx, sy = m('ROUND', m('MULTIPLY', rx, scale)), m('ROUND', m('MULTIPLY', ry, scale))
        plane = m('ADD', exact, m('ADD', m('MULTIPLY', across, sx), m('MULTIPLY', up, sy)))
        d = m('SUBTRACT', plane, _moved(g, exact, sx, sy))
        contact = m('ADD', contact, m('MULTIPLY', _step(g, 0.006, 0.05, d),
                                      m('SUBTRACT', 1.0, _step(g, 0.23, 0.60, d))))

    there = m('LESS_THAN', depth, m('SUBTRACT', span, 0.9))
    c_amt = m('MULTIPLY', gi['Contact Shade'], gi['Contact Strength'])
    shade = m('SUBTRACT', 1.0, m('MULTIPLY', there, m('MULTIPLY', c_amt, _smooth4(g, contact, 0.5))))

    s = g.node('CompositorNodeSeparateColor', {0: gi['Image']}).outputs
    c = v('SCALE', g.xyz(s[0], s[1], s[2]), shade)

    ink_s = g.node('CompositorNodeSeparateColor', {0: gi['Line Color']}).outputs
    ink_v = g.xyz(ink_s[0], ink_s[1], ink_s[2])
    # Preserve exact Night Study ivory rim formula for bright line colours (`ink_lum >= 0.22`) while
    # drawing crisp exposure-invariant black ink outlines when `Line Color` is dark (`ink_lum <= 0.08`).
    ink_lum = m('ADD', m('MULTIPLY', ink_s[0], 0.2126),
                m('ADD', m('MULTIPLY', ink_s[1], 0.7152), m('MULTIPLY', ink_s[2], 0.0722)))
    is_bright = _step(g, 0.08, 0.22, ink_lum)
    dark_rim = v('SCALE', c, m('MINIMUM', ink_lum, 0.05))
    bright_rim = v('ADD', v('SCALE', c, 0.62 * 1.42), v('SCALE', ink_v, 0.62 * 0.14 + 0.38))
    rim = v('ADD', v('SCALE', dark_rim, m('SUBTRACT', 1.0, is_bright)), v('SCALE', bright_rim, is_bright))

    l_amt = m('MULTIPLY', gi['Line'], gi['Line Strength'])
    edge = m('MULTIPLY', there, _step(g, 0.95, 4.2, line))
    edge = m('MULTIPLY', m('MULTIPLY', l_amt, there), _smooth4(g, edge, SMOOTH_PX))
    c = v('ADD', v('SCALE', c, m('SUBTRACT', 1.0, edge)), v('SCALE', rim, edge))

    cx, cy, cz = g.split(c)[:3]
    lined = g.node('CompositorNodeCombineColor', {0: cx, 1: cy, 2: cz}).outputs[0]

    # 3. Hue-preserving highlight shoulder tone curve (exposure-aware so photometric renders bend cleanly).
    final = _shoulder(g, lined, gi['Shoulder Start'], gi['Shoulder Cap'], gi['Tone Curve'], gi['Exposure Scale'])
    g.node('NodeGroupOutput', {0: final})
    return own.stamp(tree)


def finish(
    scene,
    *,
    line=True,
    line_strength=0.20,
    line_color=INK_COLOR,
    contact=True,
    contact_strength=0.068,
    tone_curve=True,
    shoulder_start=0.62,
    shoulder_cap=0.90,
    mist_start=None,
    mist_depth=None,
    picture_height=None,
    exposure_scale=None,
):
    """Attach or update the `NE_Finish` compositor effect (line, contact shade, tone curve).

    Each scene has its own group, because the group reads the depth passes of one scene.
    """
    layer = scene.view_layers[0]
    layer.use_pass_mist = True
    layer.use_pass_z = True

    if scene.world is None:
        world = own.stamp(bpy.data.worlds.new('FinishWorld'))
        scene.world = world
        bg = world.node_tree.nodes.get('Background')
        if bg:
            bg.inputs[0].default_value = (0.0, 0.0, 0.0, 1.0)
            bg.inputs[1].default_value = 0.0

    # Auto-adapt mist range from camera clip/distance unless explicitly given.
    given = mist_start is not None or mist_depth is not None
    if mist_start is None or mist_depth is None:
        cam = scene.camera
        cam_dist = float(cam.location.length) if cam else 18.0
        if mist_start is None:
            mist_start = MIST_NEAR if cam_dist > 16.0 else max(0.2, cam_dist * 0.25)
        if mist_depth is None:
            mist_depth = MIST_SPAN if cam_dist > 16.0 else max(6.0, cam_dist * 2.5)

    mist, world = scene.world.mist_settings, scene.world
    if given or tuple(world.get('ne_mist', (5, 25))) == (mist.start, mist.depth):  # still Blender's values, or ours
        mist.start = float(mist_start)
        mist.depth = float(mist_depth)
        mist.falloff = 'LINEAR'
        world['ne_mist'] = mist.start, mist.depth

    effect = _finish_effect(scene)
    if effect is None:
        effect = scene.compositor_effects.new('NE_Finish')
        effect.node_group = _finish_group(scene)
        scene.render.compositor_device = 'GPU'
    _own_reader(scene, effect)

    height = float(picture_height) if picture_height is not None else float(scene.render.resolution_y)
    # Keep at least 1.0x ring radius (0.72 / 1.38 px) so outlines never round down to 0 px below 1080p,
    # while staying bit-identical at 1080p and above (2160p -> 2.0x).
    scale_val = max(1.0, min(6.0, height / 1080.0))

    exp_scale = float(2.0 ** float(scene.view_settings.exposure)) if exposure_scale is None else float(exposure_scale)
    _set_inputs(effect, {
        'Line': bool(line),
        'Line Strength': float(line_strength),
        'Line Color': (float(line_color[0]), float(line_color[1]), float(line_color[2]), 1.0),
        'Contact Shade': bool(contact),
        'Contact Strength': float(contact_strength),
        'Tone Curve': bool(tone_curve),
        'Shoulder Start': float(shoulder_start),
        'Shoulder Cap': float(shoulder_cap),
        'Mist Span': mist.depth,
        'Scale': float(scale_val),
        'Exposure Scale': exp_scale,
    })
    return effect


# ── Accepted Six "Better" Switches + Legacy `extras()` API ──────────────────

def _iter_scene_objects(scene):
    seen = set()
    for inst in scene.objects:
        group = inst.instance_collection
        for obj in group.all_objects if group else [inst]:
            if obj not in seen:
                seen.add(obj)
                yield obj


def _kind(mat):
    """What a material of the add-on shows, by its mark. Empty for the user's own."""
    return str(mat.get('ne_material') or mat.get('ne_surface') or '').lower()


def _iter_scene_materials(scene, objects=None):
    """The materials of the add-on in the scene, or those on `objects` that did not follow a look yet."""
    seen = set()
    for obj in _iter_scene_objects(scene) if objects is None else objects:
        if obj.type != 'MESH':
            continue
        for mat in obj.data.materials:
            if mat and mat.node_tree and mat not in seen and _kind(mat) and (objects is None or 'ne_look' not in mat):
                seen.add(mat)
                yield mat


def _apply_flame_shadows(scene, enabled, soft, shadow_quality='Clean'):
    e = scene.eevee
    if enabled:
        clean_shadows(scene, preset=shadow_quality, set_samples=False)
    else:
        e.shadow_ray_count = 1
        e.shadow_step_count = 6

    # Film-style split light collections if present.
    here = {c.name: c for c in scene.collection.children_recursive}
    film_col = here.get('Flames as the film')
    real_col = here.get('Flames with real shadows')
    if film_col is not None and real_col is not None:
        real_col.hide_render = not enabled
        film_col.hide_render = False
        if not enabled:
            for obj in film_col.all_objects:
                obj.hide_render = False
        else:
            own = {
                prefix: here.get(home)
                for prefix, home in (
                    ('Lamp', 'ParlorOilLamp'), ('Hearth', 'GothicFireplace'),
                    ('Mantel', 'MantelCandelabrum'), ('Floor', 'FloorCandelabrum'),
                )
            }
            for obj in list(film_col.all_objects):
                home = own.get(obj.name.split()[0])
                obj.hide_render = home is None
                if home is not None:
                    link_receivers(obj, home.all_objects, state='INCLUDE')
            for obj in list(real_col.all_objects):
                home = here.get(obj.name.split('.')[0])
                if home is not None and home in own.values():
                    link_receivers(obj, home.all_objects, state='EXCLUDE')
                if obj.get('source') == 'hearth':
                    obj.data.shadow_soft_size = 0.14

    # The add-on's own point and spot lights (never touches the user's own lamps).
    for obj in _iter_scene_objects(scene):
        if obj.type != 'LIGHT' or obj.data.type not in ('POINT', 'SPOT'):
            continue
        is_flame = bool(
            obj.get('flame') or obj.get('source')
            or ('part' in obj and any(k in obj.name.lower() for k in ('flame', 'candle', 'hearth', 'lamp')))
        )
        if not is_flame and not {'part', 'radius'} & set(obj.keys()):
            continue
        if is_flame:
            obj.data.use_shadow = bool(enabled)
        if obj.data.use_shadow:
            default_r = 0.04 if is_flame else 0.01
            obj.data.shadow_soft_size = obj.get('radius', obj.data.shadow_soft_size or default_r) if soft else 0.0


def _is_ours(mat):
    return mat is not None and (own.MARK in mat or bool(_kind(mat)) or bool(mat.get('ne_rain_pane')))


def _apply_velvet_wool(mats, enabled):
    val = 1.0 if enabled else 0.0
    for mat in mats:
        if not _is_ours(mat):
            continue
        sw = mat.node_tree.nodes.get('Velvet and wool sheen')
        if sw is not None:
            sw.outputs[0].default_value = val
            continue
        kind = _kind(mat)
        if kind in ('velvet', 'wool', 'wooltwill'):
            bsdf = next((n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
            if bsdf and not bsdf.inputs['Sheen Weight'].is_linked:
                is_velvet = 'velvet' in kind
                bsdf.inputs['Sheen Weight'].default_value = (0.20 if is_velvet else 0.06) if enabled else 0.0
                bsdf.inputs['Sheen Roughness'].default_value = 0.35 if is_velvet else 0.50
                bsdf.inputs['Sheen Tint'].default_value = (1.0, 0.22, 0.16, 1.0) if is_velvet else (0.80, 0.80, 0.90, 1.0)


def _apply_varnish_leather(scene, mats, enabled):
    val = 1.0 if enabled else 0.0
    for mat in mats:
        if not _is_ours(mat):
            continue
        sw = mat.node_tree.nodes.get('Varnish and leather')
        if sw is not None:
            sw.outputs[0].default_value = val
            continue
        kind = _kind(mat)
        if kind in ('mahogany', 'walnut', 'floor_oak', 'oak', 'leather', 'bookoxblood'):
            bsdf = next((n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
            if bsdf and not bsdf.inputs['Coat Weight'].is_linked:
                bsdf.inputs['Coat Weight'].default_value = 0.35 if enabled else 0.0
                bsdf.inputs['Coat Roughness'].default_value = 0.22


def _apply_rain_panes(mats, enabled, lightning=0.0):
    val = 1.0 if enabled else 0.0
    for mat in mats:
        if not _is_ours(mat):
            continue
        sw = mat.node_tree.nodes.get('Rain on panes')
        if sw is not None:
            sw.outputs[0].default_value = val
            lit = mat.node_tree.nodes.get('Lightning')
            if lit is not None:
                lit.outputs[0].default_value = float(lightning)
            continue
        kind = _kind(mat)
        if enabled and (
            kind in ('nightglass', 'nightglassfrost')
            or 'rain_glass' in kind
            or ('window' in kind and mat.surface_render_method == 'BLENDED')
        ):
            attach_rain_panes(mat, amount=val, lightning=lightning, photometric=False)


def _light_between_surfaces(scene, enabled, glass=False):
    e = scene.eevee
    scene.cycles.diffuse_bounces = 3 if enabled else 0
    e.use_raytracing = bool(enabled or glass)
    if e.use_raytracing:
        e.ray_tracing_method = 'SCREEN'
        e.ray_tracing_options.resolution_scale = '1' if glass else '2'
        e.ray_tracing_options.use_denoise = True
    e.use_fast_gi = bool(enabled)
    if enabled:
        e.fast_gi_method = 'GLOBAL_ILLUMINATION'
        e.fast_gi_resolution = '2'


def extras(
    scene,
    *,
    flame_shadows=True,
    light_between_surfaces=None,
    bounce=None,
    rain_on_panes=False,
    rain_lightning=0.0,
    velvet_wool_sheen=True,
    varnish_and_leather=True,
    stone_relief=True,
    pixel=FILM_PIXEL,
    soft=True,
    shadow_quality='Clean',
    glass=None,
    volume=False,
    dof=False,
    blur=False,
):
    """Apply the six accepted 'better' switches and EEVEE render options with sensible defaults.

    Accepted switches:
      - `flame_shadows` (default True): soft shadow per flame, 4 shadow rays.
      - `light_between_surfaces` (default True; `bounce` alias supported): EEVEE Fast GI + screen-space reflections.
      - `rain_on_panes` (default False): 3-layer animated raindrops & trails on window glass.
      - `velvet_wool_sheen` (default True): grazing pile sheen on velvet and wool.
      - `varnish_and_leather` (default True): clear-coat varnish on timber boards, desks and leather.
      - `stone_relief` (default True): real millimetre bump depth vs JS pixel-scaled relief (`pixel`).
    """
    if light_between_surfaces is None:
        light_between_surfaces = True if bounce is None else bool(bounce)
    else:
        light_between_surfaces = bool(light_between_surfaces)

    mats = list(_iter_scene_materials(scene))
    has_refract = any(m.use_raytrace_refraction and m.surface_render_method == 'DITHERED' for m in mats)
    use_glass_rt = has_refract if glass is None else bool(glass)

    e = scene.eevee
    _light_between_surfaces(scene, light_between_surfaces, use_glass_rt)

    if volume:
        e.volumetric_tile_size = '2'
        e.volumetric_samples = 96
    scene.render.use_motion_blur = bool(blur)
    if scene.camera:
        scene.camera.data.dof.use_dof = bool(dof)

    _apply_flame_shadows(scene, flame_shadows, soft, shadow_quality=shadow_quality)
    _apply_velvet_wool(mats, velvet_wool_sheen)
    _apply_varnish_leather(scene, mats, varnish_and_leather)
    _apply_rain_panes(mats, rain_on_panes, lightning=rain_lightning)
    scale_bump(None if stone_relief else pixel, materials=[m for m in mats if _is_ours(m)])

    for obj in _iter_scene_objects(scene):
        if obj.type != 'MESH':
            continue
        for mod in obj.modifiers:
            if mod.type == 'NODES' and mod.node_group:
                switch = mod.node_group.nodes.get('Smoke volume')
                if switch:
                    switch.inputs['Switch'].default_value = bool(volume)
    if glass is not None:
        for mat in mats:
            node = mat.node_tree.nodes.get('Real glass')
            if node:
                node.outputs[0].default_value = float(bool(glass))


def _outline(scene, on, width, colour):
    """Our own line set in every view layer. Line sets of the user stay as they are."""
    others = False
    colour = [c / max(1.0, 2.0 ** scene.view_settings.exposure) for c in colour]  # lines are exposed like everything else
    for layer in scene.view_layers:
        sets = layer.freestyle_settings.linesets
        ink = next((s for s in sets if s.linestyle and s.linestyle.get('ne_ink')), None)
        if ink is None:
            if not on:
                others |= len(sets) > 0
                continue
            ink = sets.new('Ink')
            ink.linestyle['ne_ink'] = True
        ink.show_render = on
        ink.linestyle.thickness, ink.linestyle.color = width / scene.render.line_thickness, colour
        others |= any(s.show_render for s in sets if s != ink)
    if on or not others:
        scene.render.use_freestyle = on


def update_look(scene, values, changed=None, objects=None):
    """Apply the `changed` settings of a validated `LOOK` dictionary to `scene`, by default all of them.

    With `objects`, only the materials on them follow. Motion blur, depth of field, glass and smoke stay as they are.
    """
    if scene is None:
        return
    changed = set(values) if changed is None else changed
    cap = float(values['finish_highlight_cap']) / 100.0
    start = min(0.62, max(0.20, cap - 0.12))
    line_col = values.get('outline_colour', DARK_INK_COLOR)
    inputs = {
        'finish_line': {'Line': bool(values['finish_line'])},
        'finish_line_strength': {'Line Strength': float(values['finish_line_strength']) / 100.0},
        'finish_contact': {'Contact Shade': bool(values['finish_contact'])},
        'finish_contact_strength': {'Contact Strength': float(values['finish_contact_strength']) / 100.0},
        'finish_tone_curve': {'Tone Curve': bool(values['finish_tone_curve'])},
        'finish_highlight_cap': {'Shoulder Start': start, 'Shoulder Cap': cap},
    }
    if changed & inputs.keys() and objects is None:
        effect = _finish_effect(scene)
        if effect and changed != set(values):
            _own_reader(scene, effect)
            for name in changed & inputs.keys():
                _set_inputs(effect, inputs[name])
        else:
            finish(
                scene,
                line=bool(values['finish_line']),
                line_strength=float(values['finish_line_strength']) / 100.0,
                line_color=line_col,
                contact=bool(values['finish_contact']),
                contact_strength=float(values['finish_contact_strength']) / 100.0,
                tone_curve=bool(values['finish_tone_curve']),
                shoulder_start=start,
                shoulder_cap=cap,
            )
    if not changed - inputs.keys():
        return
    light_keys = {
        'light', 'light_strength', 'light_warmth', 'light_direction',
        'light_shadow_softness', 'light_fill', 'light_time_of_day',
    }
    if changed & light_keys and 'light' in values and objects is None:
        only_preset = (changed & light_keys) == {'light'}
        if only_preset:
            apply_light_preset(scene, values['light'])
        else:
            apply_light_preset(
                scene,
                values['light'],
                strength=values.get('light_strength'),
                warmth=values.get('light_warmth'),
                direction=values.get('light_direction'),
                shadow_softness=values.get('light_shadow_softness'),
                fill=values.get('light_fill'),
                time_of_day=values.get('light_time_of_day'),
            )
        spec = LIGHT_PRESETS[values['light']]
        effect = _finish_effect(scene)
        if effect is not None and scene.world is not None:
            _set_inputs(effect, {
                'Mist Span': scene.world.mist_settings.depth,
                'Line Color': (*line_col, 1.0),
                'Exposure Scale': float(2.0 ** float(scene.view_settings.exposure)),
                'Tone Curve': bool(spec['tone_curve'] and values.get('finish_tone_curve', True)),
                'Shoulder Start': float(spec['shoulder_start']),
                'Shoulder Cap': float(spec['shoulder_cap']),
            })
    if changed & {'outline', 'outline_width', 'outline_colour'} and 'outline' in values and objects is None:
        _outline(scene, bool(values['outline']), float(values['outline_width']), values['outline_colour'])
        effect = _finish_effect(scene)
        if effect:  # the rim line has the same colour
            _set_inputs(effect, {'Line Color': (*values['outline_colour'], 1.0)})
    mats = list(_iter_scene_materials(scene, objects))
    untouched = [m for m in mats if own.MARK in m and not own.changed(m)]
    if 'light_between_surfaces' in changed and objects is None:
        has_refract = any(m.use_raytrace_refraction and m.surface_render_method == 'DITHERED' for m in mats)
        glass = [n.outputs[0].default_value for m in mats if (n := m.node_tree.nodes.get('Real glass'))]
        _light_between_surfaces(scene, bool(values['light_between_surfaces']), has_refract or any(glass))
    if 'flame_shadows' in changed and objects is None:
        _apply_flame_shadows(scene, bool(values['flame_shadows']), True)
    if 'velvet_wool_sheen' in changed:
        _apply_velvet_wool(mats, bool(values['velvet_wool_sheen']))
    if 'varnish_and_leather' in changed:
        _apply_varnish_leather(scene, mats, bool(values['varnish_and_leather']))
    if 'rain_on_panes' in changed:
        _apply_rain_panes(mats, bool(values['rain_on_panes']))
    if 'stone_relief' in changed:
        scale_bump(None if values['stone_relief'] else FILM_PIXEL, materials=[m for m in mats if _is_ours(m)])
    for mat in mats:
        mat['ne_look'] = True
    for mat in untouched:
        own.stamp(mat)


__all__ = (
    'DARK_INK_COLOR', 'FILM_PIXEL', 'INK_COLOR', 'LIGHT_PRESETS', 'PRACTICAL_KINDS',
    'SHADOWS', 'SHADOW_DEFAULTS', 'SHADOW_PRESETS',
    'apply_light_preset', 'apply_look', 'calm_highlights', 'clean_shadows', 'color_grade', 'cut_behind',
    'exclude_blockers', 'extras', 'finish', 'hemisphere_light', 'in_lumens',
    'light_preset_fields', 'light_preset_note', 'link_receivers', 'mark_practical',
    'order_glass', 'own_fixture', 'own_readers', 'relief', 'remove_light_preset',
    'scale_bump', 'shadow_maps', 'shadow_preset', 'split_front', 'update_look', 'weighted_normals',
)
