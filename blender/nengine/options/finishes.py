# SPDX-License-Identifier: GPL-3.0-or-later
"""Unified finish palettes (from options/materials.py), colour/kelvin overrides and C10/C11 preset helpers.

Every finish label is read directly from `MATERIAL_CATALOG` so there is one material list across
the entire add-on, never two. All appearance extras default to 'Original' / untinted / 100% so
every object's default state stays bit-identical to the JavaScript engine.
"""
from dataclasses import replace

from .materials import MATERIAL_CATALOG

RGB = (0.0, 1.0)
ORIG_RGB = (1.0, 1.0, 1.0)

CATALOG_LABEL_TO_KEY = {meta.label: key for key, meta in MATERIAL_CATALOG.items()}


def M(key):
    """Return the exact shared catalogue label for a material key (single source of truth)."""
    return MATERIAL_CATALOG[key].label


def _palette(*keys):
    return ('Original',) + tuple(MATERIAL_CATALOG[k].label for k in keys)


# Curated domain palettes drawn directly from the single MATERIAL_CATALOG table.
FINISH_METAL = _palette(
    'brass', 'gold', 'bronzeDark', 'castIron', 'silver', 'copper',
    'chrome', 'stainless', 'steel', 'plinthTrim',
)
FINISH_WOOD = _palette(
    'oak', 'walnut', 'mahogany', 'ebony', 'pine', 'bamboo',
    'coal', 'ink', 'ironGall', 'ironGallDeep',
)
FINISH_STONE = _palette(
    'marble', 'sandstone', 'ashlar', 'slate', 'clay', 'brick',
    'plaster', 'plinthSlab', 'terrazzo',
)
FINISH_CERAMIC = _palette(
    'porcelain', 'clay', 'marble', 'sandstone', 'brass', 'bronzeDark',
    'silver', 'plasticGloss', 'copper',
)
FINISH_FABRIC = _palette(
    'velvet', 'woolTwill', 'linen', 'leather',
    'bookOxblood', 'bookSlate', 'bookOlive',
)
FINISH_PAINTED = _palette(
    'plasticGloss', 'plastic', 'ironGall', 'ironGallDeep', 'ink', 'coal',
    'brass', 'bronzeDark', 'castIron', 'stainless', 'oak', 'walnut', 'copper',
)
FINISH_LAMP = _palette(
    'brass', 'gold', 'bronzeDark', 'castIron', 'silver', 'copper',
    'chrome', 'stainless', 'plinthTrim', 'oak', 'walnut', 'marble',
)
FINISH_ARCH = _palette(
    'ashlar', 'sandstone', 'marble', 'brick', 'slate', 'plaster',
    'plinthSlab', 'oak', 'walnut', 'castIron', 'copper',
)
FINISH_OUTDOOR = _palette(
    'castIron', 'bronzeDark', 'brass', 'ashlar', 'sandstone',
    'slate', 'oak', 'walnut', 'brick', 'ironGallDeep', 'copper',
)
FINISH_TERRAIN = _palette(
    'sandstone', 'ashlar', 'slate', 'wetSlate', 'plinthSlab',
    'clay', 'marble', 'plaster', 'bark', 'oak',
)
FINISH_VEHICLE = _palette(
    'plasticGloss', 'ironGallDeep', 'ironGall', 'ink', 'coal',
    'oak', 'walnut', 'mahogany', 'brass', 'castIron', 'stainless', 'copper',
)

# Curated linear RGB colour constants for visually rich presets.
COL_CRIMSON = (0.28, 0.025, 0.028)
COL_OXBLOOD = (0.16, 0.022, 0.026)
COL_EMERALD = (0.028, 0.17, 0.075)
COL_FOREST = (0.035, 0.12, 0.052)
COL_COBALT = (0.028, 0.085, 0.28)
COL_NAVY = (0.032, 0.058, 0.14)
COL_SLATE = (0.11, 0.16, 0.23)
COL_TEAL = (0.035, 0.19, 0.21)
COL_AMBER = (0.58, 0.30, 0.055)
COL_OCHRE = (0.48, 0.31, 0.09)
COL_IVORY = (0.76, 0.69, 0.54)
COL_CREAM = (0.84, 0.78, 0.64)
COL_CELADON = (0.25, 0.39, 0.31)
COL_TERRACOTTA = (0.44, 0.15, 0.065)
COL_CHARCOAL = (0.045, 0.045, 0.050)
COL_PLUM = (0.16, 0.035, 0.11)
COL_SAGE = (0.18, 0.26, 0.17)
COL_SAND = (0.56, 0.48, 0.34)
COL_ROSE = (0.52, 0.16, 0.19)
COL_GOLD = (0.64, 0.45, 0.14)
COL_PEWTER = (0.28, 0.30, 0.33)
COL_VERDIGRIS = (0.12, 0.34, 0.27)
COL_MAHOGANY = (0.22, 0.062, 0.032)
COL_WALNUT = (0.14, 0.082, 0.045)
COL_PINE = (0.52, 0.36, 0.16)

EXTRA_APPEARANCE_NAMES = frozenset((
    'overall_size', 'finish', 'main_colour', 'second_colour', 'shade_colour', 'light_kelvin',
))


def is_orig_rgb(val):
    if val is None or len(val) < 3:
        return True
    return all(float(c) >= 0.9995 for c in val[:3])


def kelvin_to_linear_rgb(kelvin):
    """Approximate blackbody colour tint (1900 K candle amber -> 6500 K cool daylight) in linear RGB."""
    k = max(1500.0, min(10000.0, float(kelvin))) / 100.0
    if k <= 66.0:
        r = 1.0
        g = max(0.0, min(1.0, (99.4708025861 * (k ** 0.0 if k <= 0 else __import__('math').log(k)) - 161.1195681661) / 255.0))
        if k <= 19.0:
            b = 0.0
        else:
            b = max(0.0, min(1.0, (138.5177312231 * __import__('math').log(k - 10.0) - 305.0447927307) / 255.0))
    else:
        r = max(0.0, min(1.0, (329.698727446 * ((k - 60.0) ** -0.1332047592)) / 255.0))
        g = max(0.0, min(1.0, (288.1221695283 * ((k - 60.0) ** -0.0755148492)) / 255.0))
        b = 1.0
    # Convert sRGB curve to linear light.
    def _lin(u):
        return u / 12.92 if u <= 0.04045 else ((u + 0.055) / 1.055) ** 2.4
    return (_lin(r), _lin(g), _lin(b))


def _is_protected_slot(mat, part_names):
    ne = str(mat.get('ne_material', '') or '')
    fam = str(mat.get('ne_family', '') or '')
    if ne in ('wax', 'coffee', 'ink2', 'foliage', 'recess', 'night', 'mirror', 'ember', 'gasGlow', 'lampGlass'):
        return True
    if fam in ('emitter', 'paper', 'glass'):
        return True
    if mat.node_tree and mat.node_tree.nodes.get('NE_Artwork') is not None:
        return True
    low = ' '.join(part_names).lower()
    if any(tok in low for tok in ('screen', 'dialface', 'liquid', 'flame', 'wick', 'page', 'leaf', 'glass')):
        return True
    return False


def _is_shade_slot(mat, part_names):
    ne = str(mat.get('ne_material', '') or '')
    low = ' '.join(part_names).lower() + ' ' + str(mat.name or '').lower()
    if ne in ('lampGlass', 'amber', 'paper', 'wax', 'clearGlass', 'fresnelGlass', 'nightGlassFrost', 'porcelain'):
        return True
    return any(tok in low for tok in ('shade', 'globe', 'dome', 'diffuser', 'lantern', 'glass', 'paper', 'wax', 'candle', 'taper', 'mantle'))


def _set_slot_base_color(mat, rgb):
    if mat is None or not mat.node_tree:
        return
    c = (max(0.004, float(rgb[0])), max(0.004, float(rgb[1])), max(0.004, float(rgb[2])), 1.0)
    fam = mat.node_tree.nodes.get('NE_Family')
    if fam is not None and 'Base Color' in fam.inputs:
        fam.inputs['Base Color'].default_value = c
    elif fam is not None and 'Tint' in fam.inputs:
        fam.inputs['Tint'].default_value = c
    else:
        bsdf = mat.node_tree.nodes.get('Principled BSDF')
        if bsdf is not None and 'Base Color' in bsdf.inputs and not bsdf.inputs['Base Color'].is_linked:
            bsdf.inputs['Base Color'].default_value = c
    mat['ne_base_color'] = c[:3]


def _set_slot_emit_color(mat, rgb, *, boost_min=False):
    if mat is None or not mat.node_tree:
        return
    c = (max(0.01, float(rgb[0])), max(0.01, float(rgb[1])), max(0.01, float(rgb[2])), 1.0)
    fam = mat.node_tree.nodes.get('NE_Family')
    if fam is not None and 'Emit Color' in fam.inputs:
        fam.inputs['Emit Color'].default_value = c
        if boost_min and 'Emit Strength' in fam.inputs and fam.inputs['Emit Strength'].default_value > 1e-6:
            fam.inputs['Emit Strength'].default_value = float(fam.inputs['Emit Strength'].default_value)
    bsdf = mat.node_tree.nodes.get('Principled BSDF')
    if bsdf is not None and 'Emission Color' in bsdf.inputs and not bsdf.inputs['Emission Color'].is_linked:
        bsdf.inputs['Emission Color'].default_value = c
    mat['ne_emit_tint'] = c[:3]


def apply_appearance_overrides(mats, slot_poly_counts, slot_part_names, spec, values):
    """Apply Blender-extra finish, main/second/shade colour and kelvin light overrides cleanly in place.

    Returns (updated_mats, swapped_to_wood_indices) with ZERO edits when all extras are at default.
    """
    if spec is None or not values or not mats:
        return mats, set()

    extra_fields = {f.name: f for f in spec.fields if f.extra}
    if not extra_fields:
        return mats, set()

    finish_val = values.get('finish') if 'finish' in extra_fields else None
    main_col = values.get('main_colour') if 'main_colour' in extra_fields else None
    sec_col = values.get('second_colour') if 'second_colour' in extra_fields else None
    shade_col = values.get('shade_colour') if 'shade_colour' in extra_fields else None
    kelvin = values.get('light_kelvin') if 'light_kelvin' in extra_fields else None

    do_finish = bool(finish_val and finish_val != 'Original' and finish_val in CATALOG_LABEL_TO_KEY)
    do_main = main_col is not None and not is_orig_rgb(main_col)
    do_sec = sec_col is not None and not is_orig_rgb(sec_col)
    do_shade = shade_col is not None and not is_orig_rgb(shade_col)
    do_kelvin = kelvin is not None and int(kelvin) != int(extra_fields['light_kelvin'].default)
    if not (do_finish or do_main or do_sec or do_shade or do_kelvin):
        return mats, set()

    # Classify slots by polygon share so the main structural body and secondary accent/trim are clear.
    n = len(mats)
    ranked = sorted(range(n), key=lambda i: slot_poly_counts[i], reverse=True)
    eligible = [i for i in ranked if not _is_protected_slot(mats[i], slot_part_names[i])]
    if not eligible:
        # Pure glass/paper/foliage object (e.g. glass vase or scroll): allow non-liquid/non-flame slots.
        eligible = [i for i in ranked if not any(t in ' '.join(slot_part_names[i]).lower() for t in ('liquid', 'flame', 'wick'))]
    if not eligible:
        eligible = ranked

    primary_idx = eligible[0]
    primary_fam = str(mats[primary_idx].get('ne_family', ''))
    primary_name = str(mats[primary_idx].get('ne_material', ''))
    # Group slots sharing the exact same primary material identity as the main structural body.
    primary_slots = [i for i in eligible if str(mats[i].get('ne_material', '')) == primary_name]
    if not primary_slots:
        primary_slots = [primary_idx]

    secondary_slots = [i for i in eligible if i not in primary_slots]
    if not secondary_slots:
        secondary_slots = [i for i in ranked if i not in primary_slots and not any(t in ' '.join(slot_part_names[i]).lower() for t in ('flame', 'wick', 'recess'))]

    mats = list(mats)
    swapped_to_wood = set()

    if do_finish:
        from ..scene.materials import material as procedural_material
        cat_key = CATALOG_LABEL_TO_KEY[finish_val]
        for idx in primary_slots:
            old = mats[idx]
            new_mat = procedural_material(cat_key, label=f'{old.name}_{cat_key}')
            if new_mat.get('ne_family') == 'metal' and new_mat.node_tree:
                fam = new_mat.node_tree.nodes.get('NE_Family')
                if fam is not None and 'Tarnish Amount' in fam.inputs and cat_key in ('brass', 'steel', 'stainless', 'chrome', 'gold', 'silver'):
                    fam.inputs['Tarnish Amount'].default_value = min(float(fam.inputs['Tarnish Amount'].default_value), 0.14)
            mats[idx] = new_mat
            if new_mat.get('ne_family') == 'wood':
                swapped_to_wood.add(idx)

    if do_main:
        for idx in primary_slots:
            _set_slot_base_color(mats[idx], main_col)

    if do_sec:
        if secondary_slots:
            for idx in secondary_slots[:2]:
                _set_slot_base_color(mats[idx], sec_col)
        else:
            # Single-material variant: modulate secondary/tarnish/vein/mortar colour or blend gently so setting always acts.
            mat0 = mats[primary_idx]
            fam = mat0.node_tree.nodes.get('NE_Family') if mat0 and mat0.node_tree else None
            applied_alt = False
            if fam is not None:
                for sock_name in ('Tarnish Color', 'Vein Color', 'Alt Color', 'Mortar Color'):
                    if sock_name in fam.inputs:
                        fam.inputs[sock_name].default_value = (
                            max(0.004, float(sec_col[0])), max(0.004, float(sec_col[1])), max(0.004, float(sec_col[2])), 1.0,
                        )
                        applied_alt = True
                        break
            if not applied_alt and fam is not None and 'Base Color' in fam.inputs:
                cur = tuple(fam.inputs['Base Color'].default_value[:3])
                blended = tuple(0.65 * a + 0.35 * b for a, b in zip(cur, sec_col))
                _set_slot_base_color(mat0, blended)

    if do_shade:
        shade_slots = [i for i in ranked if _is_shade_slot(mats[i], slot_part_names[i])]
        if not shade_slots:
            shade_slots = secondary_slots[:1] if secondary_slots else [primary_idx]
        for idx in shade_slots:
            _set_slot_base_color(mats[idx], shade_col)
            _set_slot_emit_color(mats[idx], shade_col)

    if do_kelvin:
        k_rgb = kelvin_to_linear_rgb(kelvin)
        emit_slots = [
            i for i in ranked
            if mats[i] is not None and (
                mats[i].get('ne_family') == 'emitter'
                or _is_shade_slot(mats[i], slot_part_names[i])
                or (mats[i].node_tree and mats[i].node_tree.nodes.get('NE_Family') is not None
                    and 'Emit Color' in mats[i].node_tree.nodes['NE_Family'].inputs)
            )
        ]
        if not emit_slots:
            emit_slots = [primary_idx]
        for idx in emit_slots:
            _set_slot_emit_color(mats[idx], k_rgb)

    return mats, swapped_to_wood


def enrich_spec(
    spec,
    Field,
    *,
    palette,
    presets_map,
    default_preset=None,
    rename_existing=None,
    add_size=True,
    add_finish=True,
    add_main=True,
    add_second=True,
    is_lamp=False,
):
    """Return a copy of `spec` enriched with C10/C11 descriptive presets and Blender-extra appearance controls.

    - `rename_existing`: optional {old_preset_name: new_descriptive_name} applied to existing JS fields.
    - `presets_map`: {preset_name: {field_name: value, ...}} merged into BOTH existing and new extra fields.
    - Default values stay 100% identical to the JavaScript engine object.
    """
    ren = rename_existing or {}
    new_default = default_preset or spec.default_preset
    existing_names = {f.name for f in spec.fields}

    # Check if an overall proportional size control already exists.
    has_size_ctrl = any(f.name in ('scale', 'overall_size') for f in spec.fields)
    # Check if finish / colour fields already exist.
    has_finish_ctrl = 'finish' in existing_names

    updated_fields = []
    for f in spec.fields:
        new_pre = {}
        for pk, pv in f.presets.items():
            npk = ren.get(pk, pk)
            if npk != new_default:
                new_pre[npk] = pv
        for pname, pdict in presets_map.items():
            if f.name in pdict and pname != new_default:
                new_pre[pname] = pdict[f.name]
        updated_fields.append(replace(f, presets=new_pre))

    def _extra_presets(fname):
        return {pname: pdict[fname] for pname, pdict in presets_map.items() if fname in pdict and pname != new_default}

    if add_size and not has_size_ctrl:
        updated_fields.append(Field(
            'overall_size', 'Overall Size', '%', (70.0, 145.0), 100.0, 'Size', 2,
            _extra_presets('overall_size'),
            'Scale the whole object uniformly while keeping its exact proportions',
            extra=True,
        ))
    if add_finish and not has_finish_ctrl:
        updated_fields.append(Field(
            'finish', 'Finish', 'choice', palette, 'Original', 'Finish', 2,
            _extra_presets('finish'),
            'Switch the main structural material using the shared NEngine material catalogue',
            extra=True,
        ))
    if add_main and 'main_colour' not in existing_names:
        updated_fields.append(Field(
            'main_colour', 'Main Colour', 'rgb', RGB, ORIG_RGB, 'Finish', 3,
            _extra_presets('main_colour'),
            'Tint or repaint the main body surface (white keeps the original colour)',
            extra=True,
        ))
    if add_second and 'second_colour' not in existing_names:
        updated_fields.append(Field(
            'second_colour', 'Second Colour', 'rgb', RGB, ORIG_RGB, 'Finish', 3,
            _extra_presets('second_colour'),
            'Tint or repaint secondary trim, hardware or upholstery (white keeps original)',
            extra=True,
        ))
    if is_lamp:
        if 'light_kelvin' not in existing_names:
            updated_fields.append(Field(
                'light_kelvin', 'Light Colour (K)', 'count', (1900, 6500), 2700, 'Light', 2,
                _extra_presets('light_kelvin'),
                'Shift lamp colour temperature in kelvin (1900 K candle, 2700 K warm, 4500 K crisp)',
                extra=True,
            ))
        if 'shade_colour' not in existing_names:
            updated_fields.append(Field(
                'shade_colour', 'Shade Colour', 'rgb', RGB, ORIG_RGB, 'Finish', 2,
                _extra_presets('shade_colour'),
                'Tint the glass shade, globe, diffuser or candle wax (white keeps original)',
                extra=True,
            ))

    return replace(spec, default_preset=new_default, fields=tuple(updated_fields))
