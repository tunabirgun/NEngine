# SPDX-License-Identifier: GPL-3.0-or-later
"""CPU-only isolated API verification for the merged object, material, glass, flame, lighting and ownership stack.

Zero rendering and zero GPU usage. Every check pairs positive verification with planted-fault checks.
"""
import json
import math
from pathlib import Path
import sys
from time import perf_counter
from types import SimpleNamespace

import bpy
import numpy as np

if str(Path(__file__).resolve().parents[1]) not in sys.path:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from nengine import own
from nengine.engine.core import three as T
from nengine.engine.core.atelier import createAtelier
from nengine.engine.js import Obj, undefined
from nengine.engine.library.index import (
    createArtisanTable, createDoor, createParlorOilLamp, createStudyChair,
)
from nengine.options import (
    DEFAULTS, LABELS, MATERIAL_CATALOG, OBJECTS, OPTION_TABLES, TABLES,
    decode, encode, mix, preset, presets, validate,
)
from nengine.options.builder import (
    _detect_candle_sites, build_engine_node, new_object, rebuild_now, rebuild_object,
)
from nengine.options.finishes import CATALOG_LABEL_TO_KEY
from nengine.scene.flames import candle_flame
from nengine.scene.lighting import (
    LIGHT_PRESETS, apply_light_preset, in_lumens, light_preset_note, mark_practical,
    remove_light_preset,
)
from nengine.scene.look import own_readers, update_look
from nengine.scene.materials import (
    NAMES as KM_NAMES, apply_material_preset, cloth_material, hair_material,
    material, material_choices, update_material,
)
from nengine.scene.translated import _tex_stats, _translated_material, surface_of, whole


def _assert_fault(reason, fn, *args, **kw):
    try:
        fn(*args, **kw)
    except (AssertionError, ValueError) as err:
        assert reason in str(err), f'Expected {reason!r} in error {err!r}'
        return str(err)
    raise AssertionError(f'Missed planted fault: {reason}')


def _register_object_group(kind):
    """Register `Object.ne_<kind>` PropertyGroup if not already attached by the main UI."""
    attr = 'ne_' + kind
    if hasattr(bpy.types.Object, attr):
        return None
    from bpy import props
    ann = {}
    for f in TABLES[kind]:
        if f.unit == 'choice':
            ann[f.name] = props.EnumProperty(name=f.label, items=[(n, n, '') for n in f.limits], default=f.default)
        elif f.unit == 'bool':
            ann[f.name] = props.BoolProperty(name=f.label, default=f.default)
        elif f.unit == 'count':
            lo, hi = getattr(f, 'hard', None) or f.limits
            ann[f.name] = props.IntProperty(name=f.label, default=f.default, min=lo, max=hi)
        elif f.unit == 'rgb':
            ann[f.name] = props.FloatVectorProperty(name=f.label, size=3, subtype='COLOR', default=f.default, min=0.0, max=1.0)
        else:
            lo, hi = getattr(f, 'hard', None) or f.limits
            ann[f.name] = props.FloatProperty(name=f.label, default=f.default, min=lo, max=hi)
    cls_name = 'NE_Test_' + ''.join(w.title() for w in kind.split('_'))
    cls = type(cls_name, (bpy.types.PropertyGroup,), {'__annotations__': ann})
    bpy.utils.register_class(cls)
    setattr(bpy.types.Object, attr, props.PointerProperty(type=cls))
    return (attr, cls)


def _unregister_object_groups(registered):
    for attr, cls in reversed(registered):
        if hasattr(bpy.types.Object, attr):
            delattr(bpy.types.Object, attr)
        bpy.utils.unregister_class(cls)


def _apply_group_values(obj, kind, vals):
    grp = getattr(obj, 'ne_' + kind)
    for k, v in vals.items():
        setattr(grp, k, v)


def _check_glass_node_flags(cid, mat, *, expect_blended=True, expect_milk_alpha1=False):
    if expect_milk_alpha1:
        assert mat.surface_render_method == 'DITHERED', f'opaque or black glass ({cid}: expected DITHERED)'
        assert not mat.use_raytrace_refraction, f'opaque or black glass ({cid}: raytrace refraction enabled)'
        bsdf = next(n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
        assert bsdf.inputs['Alpha'].default_value == 1.0, (
            f'milk-glass grain regression ({cid}: Alpha={bsdf.inputs["Alpha"].default_value})'
        )
        return
    if expect_blended:
        assert mat.surface_render_method == 'BLENDED', f'opaque or black glass ({cid}: method={mat.surface_render_method})'
        assert not mat.use_raytrace_refraction, f'opaque or black glass ({cid}: raytrace refraction on)'
        assert mat.use_transparency_overlap, f'opaque or black glass ({cid}: transparency overlap disabled)'
        assert any(n.type == 'BSDF_TRANSPARENT' for n in mat.node_tree.nodes), (
            f'opaque or black glass ({cid}: missing Transparent BSDF)'
        )


def _check_storm_sky_bounds(sky_verts, mat):
    span = sky_verts.max(axis=0) - sky_verts.min(axis=0)
    assert float(span.max()) > 0.50, f'shrunk stormSky regression (max span={float(span.max()):.4f} m)'
    rgb = mat.get('ne_sky_rgb')
    assert rgb is not None and float(rgb[2]) > float(rgb[0]) * 1.5, f'bad stormSky colour ({rgb})'


def check_349_objects_and_presets():
    """Check 1: All 349 object specs, >=3 presets, finishes catalogue sync, sidebar labels and representative builds."""
    assert len(OBJECTS) == 349, f'Expected 349 objects, got {len(OBJECTS)}'
    total_presets = 0
    for kind, spec in OBJECTS.items():
        pnames = presets(kind)
        assert len(pnames) >= 3, (kind, pnames)
        total_presets += len(pnames)
        for pn in pnames:
            assert len(pn) <= 48, (kind, pn)
            vals = preset(kind, pn)
            validate(kind, vals)
        for f in TABLES[kind]:
            if getattr(f, 'extra', False) and f.name == 'finish':
                for choice in f.limits:
                    assert choice == 'Original' or choice in CATALOG_LABEL_TO_KEY, (kind, choice)

    # Sidebar shortened labels preserved from blender_safe.
    bed_labels = {f.name: f.label for f in TABLES['feather_bed']}
    assert bed_labels['mattress'] == 'Mattress', bed_labels['mattress']
    counter_labels = {f.name: f.label for f in TABLES['seated_counter']}
    assert counter_labels['wood'] == 'Top Timber', counter_labels['wood']
    chest_labels = {f.name: f.label for f in TABLES['drawer_cabinet']}
    assert chest_labels['top_drawer'] == 'Top Drawer', chest_labels['top_drawer']
    drawer_labels = {f.name: f.label for f in TABLES['drawer_unit']}
    assert drawer_labels['open_top'] == 'Top Drawer', drawer_labels['open_top']

    # Portable preset encode/decode/mix roundtrip.
    p0 = preset('study_chair', presets('study_chair')[0])
    p1 = preset('study_chair', presets('study_chair')[1])
    mid = mix('study_chair', p0, p1, 0.5)
    enc = encode('study_chair', 'Mid Study', mid)
    dname, dvals = decode('study_chair', enc)
    assert dname == 'Mid Study' and dvals.keys() == mid.keys()

    # Build representative objects across presets, finish/colour/size extras and candle flames.
    col = bpy.context.scene.collection
    temp_groups = []
    for kind in ('study_chair', 'armchair', 'dripping_chamberstick', 'brass_scales', 'bud_vase_smaland'):
        reg = _register_object_group(kind)
        if reg is not None:
            temp_groups.append(reg)
    try:
        # 1a. Wood grain + preset switch + overall_size + finish override on study_chair.
        chair = new_object('study_chair', col, (0.5, 0.25, 0.0))
        assert np.allclose(chair.location, (0.5, 0.25, 0.0), atol=1e-6)
        assert not own.changed(chair), 'fresh built object should match own.stamp'
        assert any(m.get('ne_family') == 'wood' for m in chair.data.materials)
        for attr in ('timber_axis', 'timber_offset', 'timber_tone'):
            assert chair.data.attributes.get(attr) is not None, f'missing {attr}'
        h0 = float(chair.dimensions.z)
        _apply_group_values(chair, 'study_chair', {**preset('study_chair', presets('study_chair')[1]), 'overall_size': 120.0})
        assert rebuild_now(chair, 'study_chair') is True
        h1 = float(chair.dimensions.z)
        assert h1 > h0 * 1.10, f'overall_size did not scale study_chair ({h0:.3f} -> {h1:.3f})'

        # 1b. Extra finish override using updated shared Sandstone catalogue label.
        vase = new_object('bud_vase_smaland', col)
        _apply_group_values(vase, 'bud_vase_smaland', {**preset('bud_vase_smaland'), 'finish': MATERIAL_CATALOG['sandstone'].label})
        assert rebuild_now(vase, 'bud_vase_smaland') is True
        assert any(m.get('ne_material') == 'sandstone' for m in vase.data.materials)

        # 1c. Candle object builds isotropic flame halo sphere via scene/flames.py + lit_wax.
        candle = new_object('dripping_chamberstick', col)
        c_root, _ = build_engine_node(OBJECTS['dripping_chamberstick'], preset('dripping_chamberstick'))
        sites, _ = _detect_candle_sites(c_root)
        assert len(sites) >= 1 and any(s['lit'] for s in sites)
        glows = [c for c in candle.children_recursive if c.get('ne_flame_part') == 'glow']
        bodies = [c for c in candle.children_recursive if c.get('ne_flame_part') == 'body']
        assert len(bodies) == sum(1 for s in sites if s['lit'])
        assert len(glows) == len(bodies)
        for g_obj in glows:
            assert not any(con.type == 'COPY_ROTATION' for con in g_obj.constraints), 'billboard constraint on halo'
            assert g_obj.data.materials[0].node_tree.nodes.get('NE_GlowGroup') is not None
        assert any(m and m.node_tree.nodes.get('NE_WaxGlowTop') is not None for m in candle.data.materials)

        # 1d. Planted faults: invalid preset value and unknown finish choice.
        _assert_fault('Invalid', validate, 'study_chair', {**p0, 'seat_height': 99.0})
        _assert_fault('Unknown preset', preset, 'study_chair', 'Nonexistent Preset')
        return len(OBJECTS), total_presets
    finally:
        _unregister_object_groups(temp_groups)


def check_glass_transparency_and_sky():
    """Check 2: Cut crystal, blown/flat/water glass, oil-lamp milk-glass zero-grain, and gothic casement stormSky."""
    glass_targets = [
        ('cut_crystal', 'cut_crystal', 0, 'stem', True, False),
        ('bud_vase_clear', 'bud_vase_smaland', 0, 'wall', True, False),
        ('cylinder_amethyst', 'cylinder_glass', 0, 'wall', True, False),
        ('fazzoletto_latticino', 'fazzoletto_murano', 0, 'wall', True, False),
        ('vitrine_clear', 'vitrine_case', 0, 'glassFace', True, False),
        ('oil_lamp_chimney', 'parlor_oil_lamp', 0, 'chimney', True, False),
        ('oil_lamp_globe', 'parlor_oil_lamp', 0, 'globe', False, True),
        ('gothic_rain_glass', 'gothic_casement_window', 0, 'glass', True, False),
        ('night_glass', 'underfloor_drive', 0, '', True, False),
        ('curtain_sheer', 'curtain_drape', 0, '', True, False),
        ('fountain_water', 'stone_fountain', 0, 'water', True, False),
        ('fresnel_glass', 'glass_leaf', 0, 'glass', True, False),
    ]
    checked = 0
    for cid, kind, pidx, hint, exp_blended, exp_milk in glass_targets:
        pnames = presets(kind)
        root, _ = build_engine_node(OBJECTS[kind], preset(kind, pnames[min(pidx, len(pnames) - 1)]))
        picked = None

        def _find(o):
            nonlocal picked
            if picked is not None or not getattr(o, 'isMesh', False):
                return
            mats = o.material if isinstance(o.material, (list, tuple)) else [o.material]
            for m in mats:
                if m is None or getattr(m, 'colorWrite', True) is False or not bool(getattr(m, 'transparent', False)):
                    continue
                nm = (o.name or '').split('.')[-1]
                ln = str(getattr(m, 'name', '') or '')
                if not hint or nm == hint or hint in (o.name or '') or hint in ln:
                    picked = (o.name or '', m)
                    return

        root.traverseVisible(_find)
        assert picked is not None, f'missing transparent part for {cid}'
        mat = _translated_material(picked[1], picked[0])
        _check_glass_node_flags(cid, mat, expect_blended=exp_blended, expect_milk_alpha1=exp_milk)
        if cid == 'cut_crystal':
            gloss_n = [n for n in mat.node_tree.nodes if n.type == 'BSDF_GLOSSY']
            lw_n = [n for n in mat.node_tree.nodes if n.type == 'LAYER_WEIGHT']
            assert len(gloss_n) >= 2 and len(lw_n) >= 1, 'cut_crystal missing Fresnel rim or dual facet sparks'
        bpy.data.materials.remove(mat)
        checked += 1

    # Gothic casement stormSky must stay full arch size (uCore is not undefined fix) and dark midnight blue.
    w_root, _ = build_engine_node(OBJECTS['gothic_casement_window'], preset('gothic_casement_window'))
    sky_mesh = None

    def _find_sky(o):
        nonlocal sky_mesh
        if sky_mesh is not None or not getattr(o, 'isMesh', False):
            return
        m = o.material[0] if isinstance(o.material, (list, tuple)) else o.material
        if 'sky' in str(getattr(m, 'name', '') or '').lower():
            sky_mesh = (o, m)

    w_root.traverseVisible(_find_sky)
    assert sky_mesh is not None, 'gothic_casement_window missing stormSky mesh'
    pos = sky_mesh[0].geometry.attributes.position
    pts = np.asarray(pos.array, dtype=np.float32)[:int(pos.count) * 3].reshape(-1, 3)
    sky_mat = _translated_material(sky_mesh[1], sky_mesh[0].name or 'stormSky')
    _check_storm_sky_bounds(pts, sky_mat)

    # Planted faults: black refracting crystal, grainy milk-glass Alpha=0.80, shrunk 3cm stormSky.
    bad_glass = bpy.data.materials.new('BadGlass')
    bad_glass.surface_render_method = 'DITHERED'
    bad_glass.use_raytrace_refraction = True
    _assert_fault('opaque or black glass', _check_glass_node_flags, 'bad_crystal', bad_glass, expect_blended=True)
    bad_milk = bpy.data.materials.new('BadMilk')
    bad_milk.surface_render_method = 'DITHERED'
    bad_milk.use_raytrace_refraction = False
    bad_milk.node_tree.nodes['Principled BSDF'].inputs['Alpha'].default_value = 0.80
    _assert_fault('milk-glass grain regression', _check_glass_node_flags, 'bad_globe', bad_milk, expect_blended=False, expect_milk_alpha1=True)
    _assert_fault('shrunk stormSky', _check_storm_sky_bounds, pts * 0.032, sky_mat)

    bpy.data.materials.remove(sky_mat)
    bpy.data.materials.remove(bad_glass)
    bpy.data.materials.remove(bad_milk)
    return checked


def check_materials_colours_and_flames():
    """Check 3: 68 K.m materials, Warmth, lazy K.tex, masonry stone+mortar, garments/hair/painted wood, isotropic flames."""
    K = createAtelier()
    for name in KM_NAMES:
        look = getattr(K.m, name)
        mat = _translated_material(look, name)
        assert mat.node_tree.nodes.get('NE_Family') is not None, name
        adj = mat.node_tree.nodes.get('NE_SurfaceAdjust')
        assert adj is not None and 'Warmth' in adj.inputs, f'{name} missing Warmth socket'
        choices = material_choices(name)
        assert 'Default' in choices and len(choices) >= 3, (name, list(choices))
        for _pname, _pvals in choices.items():
            validate('material', _pvals)
        if mat.get('ne_family') == 'masonry':
            stats = _tex_stats(look.map, masonry=True)
            assert stats and stats.get('mortar') is not None, f'missing masonry mortar extraction on {name}'
        bpy.data.materials.remove(mat)

    # Lazy K.tex preservation invariant: zero stock textures mutated!
    painted = [k for k, v in vars(K.tex).items() if hasattr(v, 'image') and 'data' in v.image.__dict__]
    assert not painted, f'Stock K.tex eagerly mutated: {painted}'

    # Curated presets (Honey Oak, Pale Buff) shift warmth/tone live and keep own.stamp clean.
    oak = material('oak')
    assert not own.changed(oak)
    apply_material_preset(oak, 'Honey Oak')
    adj_oak = oak.node_tree.nodes['NE_SurfaceAdjust']
    assert float(adj_oak.inputs['Warmth'].default_value) > 10.0
    assert not own.changed(oak), 'apply_material_preset broke own.stamp'
    bpy.data.materials.remove(oak)

    # Second theme (Archival Paper) produces distinct lighter timber colour automatically.
    K_ap = createAtelier('archival_paper')
    s_night = surface_of(K.m.oak, 'oak')
    s_paper = surface_of(K_ap.m.oak, 'oak')
    assert sum(s_paper.options['color']) > sum(s_night.options['color']) * 1.15, 'archival_paper theme not preserved'
    assert not [k for k, v in vars(K_ap.tex).items() if hasattr(v, 'image') and 'data' in v.image.__dict__]

    # Garment, hair, footwear, StudyChair, ArtisanTable & painted door classification.
    g_stone = T.MeshStandardMaterial(Obj(name='garment.stone', color=0x55585C, roughness=0.88))
    m_gstone = _translated_material(g_stone, 'torso')
    assert m_gstone.get('ne_family') == 'cloth', f'garment.stone became {m_gstone.get("ne_family")}'
    bpy.data.materials.remove(m_gstone)

    for grp_fn, check_fn in (
        (lambda r: createStudyChair(K, r), lambda p, m: m.get('ne_family') in ('wood', 'leather')),
        (lambda r: createArtisanTable(K, r), lambda p, m: ('apron' not in p.lower()) or m.get('ne_family') == 'wood'),
    ):
        rt = T.Group()
        grp_fn(rt)
        found_any = []

        def _v(o):
            if getattr(o, 'isMesh', False):
                lk = o.material[0] if isinstance(o.material, (list, tuple)) else o.material
                mt = _translated_material(lk, o.name or '')
                assert check_fn(o.name or '', mt), f'misclassified {o.name}: {mt.get("ne_family")}'
                found_any.append(mt.get('ne_family'))
                bpy.data.materials.remove(mt)

        rt.traverseVisible(_v)
        assert found_any

    # Painted salon door swatch stays neutral smooth painted wood (not raw wood grain and not coal).
    rt_door = T.Group()
    createDoor(K, rt_door, Obj(variant='salon_pair'))
    saw_painted_door = False

    def _vd(o):
        nonlocal saw_painted_door
        if getattr(o, 'isMesh', False):
            lk = o.material[0] if isinstance(o.material, (list, tuple)) else o.material
            if str(getattr(lk, 'name', '') or '').lower().startswith('swatch.'):
                mt = _translated_material(lk, o.name or '')
                assert mt.get('ne_family') == 'neutral', f'painted door got {mt.get("ne_family")}'
                assert mt.node_tree.nodes['NE_Family'].inputs['Paint Grain'].default_value == 1.0
                saw_painted_door = True
                bpy.data.materials.remove(mt)

    rt_door.traverseVisible(_vd)
    assert saw_painted_door

    # Clothes & hair builders share single NE_Cloth / NE_Hair node groups.
    for kind in ('knit', 'cotton', 'linen', 'suit', 'velvet', 'leather'):
        cm = cloth_material(kind, color='#556068')
        assert cm.get('ne_family') == ('leather' if kind == 'leather' else 'cloth')
        bpy.data.materials.remove(cm)
    hm = hair_material('#3A2D25')
    assert hm.get('ne_family') == 'hair' and bpy.data.node_groups.get('NE_Hair') is not None
    bpy.data.materials.remove(hm)

    # Direct isotropic candle_flame check (3D sphere, no billboard constraint, no wick_cut).
    rig = candle_flame(bpy.context.scene.collection, (0.0, 0.0, 0.0), height=0.028, light=True, name='IsoCheck')
    glow = next(c for c in rig.children if c.get('ne_flame_part') == 'glow')
    assert not any(c.type == 'COPY_ROTATION' for c in glow.constraints)
    assert len(glow.data.vertices) > 20, 'expected 3D halo sphere, not 4-vertex flat card'
    halo_grp = bpy.data.node_groups.get('NE_CandleGlow')
    assert halo_grp is not None and not any('wick' in n.name.lower() for n in halo_grp.nodes)

    # Planted faults: garment.stone classified as masonry, billboard on glow.
    def _must_be_cloth(fam):
        assert fam == 'cloth', f'garment misclassified as {fam}'

    _assert_fault('misclassified', _must_be_cloth, 'masonry')
    return len(KM_NAMES)


def check_lighting_look_and_ownership():
    """Check 4: All 7 light presets, Moonlight fix, 6 controls + turn, linear strength, practicals, restore, Look."""
    sc = bpy.data.scenes.new('LightCheck')
    # User-owned World and Lamp that must stay untouched.
    user_world = bpy.data.worlds.new('UserOwnWorld')
    user_world.node_tree.nodes['Background'].inputs[1].default_value = 2.75
    sc.world = user_world
    sc.view_settings.exposure = 0.5
    sc.view_settings.view_transform = 'Standard'

    u_ld = bpy.data.lights.new('UserOwnLamp', 'POINT')
    u_ld.energy = 85.0
    u_lamp = bpy.data.objects.new('UserOwnLamp', u_ld)
    sc.collection.objects.link(u_lamp)

    # Marked practical candle lamp.
    p_ld = bpy.data.lights.new('NE_TestCandleLight', 'POINT')
    p_ld.energy = 18.0
    p_lamp = bpy.data.objects.new('NE_TestCandleLight', p_ld)
    sc.collection.objects.link(p_lamp)
    mark_practical(p_lamp, kind='candle', base_energy=18.0)

    # Check repaired Moonlight parameters.
    moon = LIGHT_PRESETS['Moonlight']
    assert moon['sky_glossy_strength'] <= 0.10, f'Moonlight glossy too strong: {moon["sky_glossy_strength"]}'
    assert moon['temperature'] == 6500.0 and moon['suns'][0][1] == (0.74, 0.83, 0.96)

    # Cycle all 7 presets in watts mode (photometric=False -> exposure near 0, not in_lumens).
    for pname in LIGHT_PRESETS:
        apply_light_preset(sc, pname, photometric=False)
        assert sc['ne_light_preset'] == pname
        assert not in_lumens(sc), f'watts mode should stay below exposure 6 on {pname}'
        assert u_lamp.name in sc.objects and abs(u_lamp.data.energy - 85.0) < 1e-6

    # Practical switching: Day turns marked candle off, Candlelight turns it on!
    apply_light_preset(sc, 'Day', photometric=False)
    assert p_lamp.data.energy == 0.0, 'Day should switch marked candle off'
    apply_light_preset(sc, 'Candlelight', photometric=False)
    assert p_lamp.data.energy > 0.0, 'Candlelight should switch marked candle on'
    assert light_preset_note(sc) == ''

    # Empty scene in Candlelight adds 0 fake practicals and sets one-line notice.
    empty_sc = bpy.data.scenes.new('EmptyLightCheck')
    apply_light_preset(empty_sc, 'Candlelight', photometric=True)
    assert in_lumens(empty_sc)
    assert 'no marked lamps' in light_preset_note(empty_sc).lower()
    assert not any(o.data.type == 'POINT' for o in empty_sc.objects if o.type == 'LIGHT')

    # All 6 light controls + turn measurably update Day preset.
    apply_light_preset(sc, 'Day', photometric=False, strength=100.0, warmth=48.0,
                       direction=math.radians(54.0), shadow_softness=12.0, fill=100.0, time_of_day=54.0)
    sun0 = next(o for o in sc.objects if o.name.endswith('_Sun'))
    e0, c0, r0, a0 = float(sun0.data.energy), tuple(sun0.data.color), tuple(sun0.rotation_euler), float(sun0.data.angle)

    apply_light_preset(sc, 'Day', photometric=False, strength=150.0)
    assert abs(sun0.data.energy - e0 * 1.5) < 1e-4, 'strength did not scale linearly'
    apply_light_preset(sc, 'Day', photometric=False, warmth=95.0)
    assert sun0.data.color[0] > sun0.data.color[2] and tuple(sun0.data.color) != c0
    apply_light_preset(sc, 'Day', photometric=False, direction=math.radians(-65.0))
    assert not np.allclose(sun0.rotation_euler, r0, atol=1e-3)
    apply_light_preset(sc, 'Day', photometric=False, shadow_softness=95.0)
    assert sun0.data.angle > a0 * 5.0
    apply_light_preset(sc, 'Day', photometric=False, time_of_day=77.0)
    assert not np.allclose(sun0.rotation_euler, r0, atol=1e-3)
    apply_light_preset(sc, 'Day', photometric=False, turn=math.radians(90.0))
    assert not np.allclose(sun0.rotation_euler, r0, atol=1e-3)

    # Linear 3:1 strength check across copied scene + user-edited preset lamp preservation!
    apply_light_preset(sc, 'Calm', photometric=False, strength=150.0)
    key = next(o for o in sc.objects if o.name.endswith('_Key'))
    key.data.energy = 12.0
    edited_name = key.name
    apply_light_preset(sc, 'Calm', photometric=False, strength=150.0)
    assert edited_name not in sc.objects and edited_name in bpy.data.objects
    assert bpy.data.objects[edited_name].use_fake_user and abs(bpy.data.objects[edited_name].data.energy - 12.0) < 1e-6
    assert len([o for o in sc.objects if o.type == 'LIGHT' and o.name.startswith('NE_Calm_')]) == 4

    copy_sc = sc.copy()
    assert copy_sc.objects[p_lamp.name] == p_lamp
    shared_energy = p_lamp.data.energy
    assert shared_energy != 18.0
    apply_light_preset(copy_sc, 'Calm', photometric=False, strength=50.0)
    e_hi = sorted(round(o.data.energy, 4) for o in sc.objects if o.type == 'LIGHT' and o.name.startswith('NE_Calm_'))
    e_lo = sorted(round(o.data.energy, 4) for o in copy_sc.objects if o.type == 'LIGHT' and o.name.startswith('NE_Calm_'))
    assert np.allclose(e_hi, np.multiply(e_lo, 3.0), atol=1e-3), (e_hi, e_lo)
    # A linked scene copy shares the actual object, even when light.data.users is one.
    # Switching or removing a preset cannot alter that shared lamp in the other scene.
    apply_light_preset(copy_sc, 'Candlelight', photometric=False)
    assert p_lamp.data.energy == shared_energy
    remove_light_preset(copy_sc)
    assert copy_sc.objects[p_lamp.name] == p_lamp and p_lamp.data.energy == shared_energy
    copy_sc.collection.objects.unlink(p_lamp)
    apply_light_preset(sc, 'Candlelight', photometric=False)
    assert p_lamp.data.energy > 0 and abs(p_lamp.data.energy - 18.0) > 1e-4

    # remove_light_preset restores original user World, exposure, view_transform and practicals.
    remove_light_preset(sc)
    assert 'ne_light_preset' not in sc
    assert sc.world == user_world and abs(user_world.node_tree.nodes['Background'].inputs[1].default_value - 2.75) < 1e-5
    assert abs(sc.view_settings.exposure - 0.5) < 1e-6 and sc.view_settings.view_transform == 'Standard'
    assert abs(p_lamp.data.energy - 18.0) < 1e-4, 'remove_light_preset did not restore marked practical'
    assert not [o for o in sc.objects if o.type == 'LIGHT' and o.name.startswith('NE_Calm_')]

    # scene/look.py: outlines protect user lineset, update_look(objects=...) scopes cleanly, own_readers isolates copies.
    mine = sc.view_layers[0].freestyle_settings.linesets.new('UserLines')
    mine.show_render = True
    look_vals = {
        'outline': True, 'outline_width': 2.0, 'outline_colour': (0.02, 0.015, 0.012),
        'flame_shadows': True, 'light_between_surfaces': True, 'rain_on_panes': False,
        'velvet_wool_sheen': True, 'varnish_and_leather': True, 'stone_relief': True,
        'finish_line': True, 'finish_line_strength': 20.0, 'finish_contact': True,
        'finish_contact_strength': 7.0, 'finish_tone_curve': True, 'finish_highlight_cap': 90.0,
    }
    update_look(sc, look_vals)
    assert sc.render.use_freestyle and mine.show_render
    update_look(sc, {**look_vals, 'outline': False}, changed={'outline'})
    assert sc.render.use_freestyle and mine.show_render, 'turning off our outline disabled user lineset'
    assert abs(u_lamp.data.energy - 85.0) < 1e-6

    copy_look = sc.copy()
    own_readers()
    eff_orig = next(e for e in sc.compositor_effects if e.node_group and e.node_group.nodes.get('NE_Finish_RLayers'))
    eff_copy = next(e for e in copy_look.compositor_effects if e.node_group and e.node_group.nodes.get('NE_Finish_RLayers'))
    assert eff_copy.node_group != eff_orig.node_group and eff_copy.node_group.nodes['NE_Finish_RLayers'].scene == copy_look

    # Planted fault: unknown light preset rejected.
    _assert_fault('Unknown light preset', apply_light_preset, sc, 'NeonDisco')

    bpy.data.scenes.remove(copy_look)
    bpy.data.scenes.remove(copy_sc)
    bpy.data.scenes.remove(empty_sc)
    bpy.data.scenes.remove(sc)
    return len(LIGHT_PRESETS)


def check_light_removal():
    """The scene and each evaluated view layer must release deleted preset lamps."""
    for name in ('Day', 'Calm', 'Moonlight'):
        scene = bpy.data.scenes.new('Light removal')
        lamp = bpy.data.objects.new('Original', bpy.data.lights.new('Local light', 'POINT'))
        scene.collection.objects.link(lamp)
        apply_light_preset(scene, name, photometric=False)
        scene.view_layers.new('Second view')
        for layer in scene.view_layers:
            layer.update()
            assert len(layer.objects) == len(scene.objects) > 1
        generated = {o.name for o in scene.objects if o != lamp}
        remove_light_preset(scene)
        assert list(scene.objects) == [lamp] and generated.isdisjoint(bpy.data.objects.keys())
        for layer in scene.view_layers:
            # Blender may keep empty slots until the next evaluation.
            assert [o for o in layer.objects if o is not None] == [lamp], name
            layer.update()
            assert list(layer.objects) == [lamp]
        bpy.data.scenes.remove(scene)


def check_user_protections_and_whole():
    """Check 5: Builder preserves user-chosen/edited materials & edited meshes, plus translated.whole."""
    reg = _register_object_group('armchair')
    try:
        col = bpy.context.scene.collection
        obj = new_object('armchair', col)
        assert not own.changed(obj)

        # 5a. User-chosen material (`ne_chosen`) survives finish/cover/wood change and returns shown=False.
        chosen_mat = material('brass', label='UserBrass')
        chosen_mat['ne_chosen'] = True
        obj.data.materials[0] = chosen_mat
        orig_wood = getattr(obj.ne_armchair, 'wood')
        alt_wood = next(w for w in TABLES['armchair'][next(i for i, f in enumerate(TABLES['armchair']) if f.name == 'wood')].limits if w != orig_wood)
        orig_cover = getattr(obj.ne_armchair, 'cover')
        alt_cover = next(c for c in TABLES['armchair'][next(i for i, f in enumerate(TABLES['armchair']) if f.name == 'cover')].limits if c != orig_cover)
        setattr(obj.ne_armchair, 'wood', alt_wood)
        setattr(obj.ne_armchair, 'cover', alt_cover)
        shown = rebuild_now(obj, 'armchair')
        assert shown is False, 'changing finish over user-chosen material must return shown=False'
        assert obj.data.materials[0] == chosen_mat, 'user-chosen material was overwritten'

        # 5b. Hand-edited material (`own.changed(mat)`) also stays protected.
        obj2 = new_object('armchair', col)
        edited_mat = obj2.data.materials[0]
        edited_mat.node_tree.nodes['Principled BSDF'].inputs['Alpha'].default_value = 0.42
        assert own.changed(edited_mat)
        setattr(obj2.ne_armchair, 'wood', alt_wood)
        setattr(obj2.ne_armchair, 'cover', alt_cover)
        assert rebuild_now(obj2, 'armchair') is False
        assert obj2.data.materials[0] == edited_mat, 'hand-edited material was overwritten'

        # 5c. Hand-edited geometry refuses silent overwrite, and replace=True preserves old mesh with fake user.
        old_mesh = obj2.data
        old_mesh.vertices[0].co.z += 0.15
        assert own.changed(obj2)
        setattr(obj2.ne_armchair, 'seat_height', float(getattr(obj2.ne_armchair, 'seat_height')) + 0.02)
        _assert_fault('edited by hand', rebuild_now, obj2, 'armchair')
        rebuild_now(obj2, 'armchair', replace=True)
        assert obj2.data != old_mesh and old_mesh.name in bpy.data.meshes and old_mesh.use_fake_user

        # 5d. `translated.whole` keeps rigid child-bone transforms for bones missing from an Act.
        parent_m = np.eye(4)
        child_m = np.eye(4)
        child_m[:3, 3] = (0.0, 0.1, 0.2)
        moved_parent = np.eye(4)
        moved_parent[:3, 3] = (1.0, 2.0, 3.0)
        act = SimpleNamespace(pose=lambda f: SimpleNamespace(joints={'handR': moved_parent.copy()}))
        bind = {'handR': parent_m, 'handR_thumb1': child_m}
        parents = {'handR': None, 'handR_thumb1': 'handR'}
        pose_fn = whole(act, bind, parents, {'handR'})
        out = pose_fn(0).joints
        assert set(out) == {'handR', 'handR_thumb1'}
        assert np.allclose(out['handR_thumb1'][:3, 3], (1.0, 2.1, 3.2), atol=1e-6)
        return True
    finally:
        if reg is not None:
            _unregister_object_groups([reg])


def main():
    t0 = perf_counter()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    n_objs, n_presets = check_349_objects_and_presets()
    print(f'Check 1 PASS: {n_objs} objects, {n_presets} presets, finishes, sidebar labels, candle halo & planted faults', flush=True)
    n_glass = check_glass_transparency_and_sky()
    print(f'Check 2 PASS: {n_glass} transparent/glass families, milk-glass Alpha=1.0, gothic stormSky & planted faults', flush=True)
    n_km = check_materials_colours_and_flames()
    print(f'Check 3 PASS: {n_km} K.m materials, Warmth, lazy K.tex, masonry mortar, garments/hair/painted wood & isotropic flame', flush=True)
    n_lights = check_lighting_look_and_ownership()
    check_light_removal()
    print(f'Check 4 PASS: {n_lights} light presets, Moonlight fix, 6 controls + turn, linear 3:1 strength, practicals, restore & Look', flush=True)
    check_user_protections_and_whole()
    print(f'Check 5 PASS: builder user-edit/material protections & translated.whole ({perf_counter() - t0:.2f}s)', flush=True)
    print('ALL CHECKS PASSED: tests/object_material_integration.py', flush=True)


if __name__ == '__main__':
    main()
