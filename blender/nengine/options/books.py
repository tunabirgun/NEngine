# SPDX-License-Identifier: GPL-3.0-or-later
"""Varied shelf book layout, watertight quad geometry and binding shaders."""
from math import cos, pi, radians, sin
import random

import bpy
import numpy as np

from .. import own
from ..library.nodes import Graph


def _srgb(hex_code):
    s = hex_code.lstrip('#')
    rgb = tuple(int(s[i:i+2], 16) / 255.0 for i in (0, 2, 4))
    return tuple(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in rgb)


# Rich muted library palettes adapted from the engine's bookbinding archive.
MOROCCO = tuple((_srgb(b), _srgb(l)) for b, l in (
    ('#4E1C18', '#1C1815'), ('#432519', '#5A1E1A'), ('#1D3026', '#5A1E1A'),
    ('#1E2837', '#5E201B'), ('#342017', '#1E3127'), ('#5A2B1A', '#1C1917'),
    ('#351D26', '#1B2531'), ('#48321E', '#521D19'),
))
CALF = tuple((_srgb(b), _srgb(l)) for b, l in (
    ('#6C482C', '#521D19'), ('#5C3D24', '#1E1A17'), ('#755233', '#581E19'),
    ('#4E3420', '#203227'), ('#604129', '#4E1B18'),
))
VELLUM = tuple(_srgb(c) for c in ('#BCAE8E', '#B2A382', '#C2B495', '#AA9B7B'))
CLOTH = tuple((_srgb(b), ink) for b, ink in (
    ('#4D1F22', 1.0), ('#1F3529', 1.0), ('#202E41', 1.0), ('#412B20', 1.0),
    ('#3B2231', 1.0), ('#2D3C35', 1.0), ('#572520', 1.0), ('#263645', 1.0),
    ('#2E4031', 1.0), ('#7A5D2F', 0.5), ('#493527', 1.0), ('#2E2C2A', 0.75),
    ('#5B6770', 0.5), ('#7A6D5B', 0.5), ('#662A22', 0.75), ('#24384A', 0.75),
))

TITLES = (
    'OPERA', 'ATLAS', 'FLORA', 'TIDES', 'CODEX', 'ESSAYS', 'OPTICA', 'BOTANY',
    'ANNALS', 'VOYAGES', 'SONNETS', 'MEMOIRS', 'GEOLOGY', 'HISTORIA', 'CHRONICA', 'ASTRONOM',
)
GLYPHS = {
    'A': ('01110', '10001', '10001', '11111', '10001', '10001', '10001'),
    'B': ('11110', '10001', '10001', '11110', '10001', '10001', '11110'),
    'C': ('01111', '10000', '10000', '10000', '10000', '10000', '01111'),
    'D': ('11110', '10001', '10001', '10001', '10001', '10001', '11110'),
    'E': ('11111', '10000', '10000', '11110', '10000', '10000', '11111'),
    'F': ('11111', '10000', '10000', '11110', '10000', '10000', '10000'),
    'G': ('01111', '10000', '10000', '10111', '10001', '10001', '01110'),
    'H': ('10001', '10001', '10001', '11111', '10001', '10001', '10001'),
    'I': ('11111', '00100', '00100', '00100', '00100', '00100', '11111'),
    'L': ('10000', '10000', '10000', '10000', '10000', '10000', '11111'),
    'M': ('10001', '11011', '10101', '10001', '10001', '10001', '10001'),
    'N': ('10001', '11001', '10101', '10011', '10001', '10001', '10001'),
    'O': ('01110', '10001', '10001', '10001', '10001', '10001', '01110'),
    'P': ('11110', '10001', '10001', '11110', '10000', '10000', '10000'),
    'R': ('11110', '10001', '10001', '11110', '10100', '10010', '10001'),
    'S': ('01111', '10000', '10000', '01110', '00001', '00001', '11110'),
    'T': ('11111', '00100', '00100', '00100', '00100', '00100', '00100'),
    'V': ('10001', '10001', '10001', '10001', '01010', '01010', '00100'),
    'X': ('10001', '10001', '01010', '00100', '01010', '10001', '10001'),
    'Y': ('10001', '10001', '01010', '00100', '00100', '00100', '00100'),
    ' ': ('00000',) * 7,
}

# Precomputed watertight pure-quad template for one book (32 vertices, 28 quads):
# 24 verts = seamless U-shaped cover (3-strip curved spine + 2 overhanging boards)
# 8 verts  = recessed page block strictly inside the cover cavity (no coplanar overlaps).
VERTS_PER_BOOK = 32
POLYS_PER_BOOK = 28
_ARC_Y1 = 1.0 - max(0.0, sin(pi / 3.0)) ** 0.8


def _build_template():
    # Cover side quads (12 around the 12-vertex ring) + 5 bottom caps + 5 top caps.
    cover_faces = [(i, (i + 1) % 12, 12 + (i + 1) % 12, 12 + i) for i in range(12)]
    caps = ((0, 1, 10, 11), (1, 2, 9, 10), (2, 3, 8, 9), (3, 4, 7, 8), (4, 5, 6, 7))
    for a, b, c, d in caps:
        cover_faces.append((a, d, c, b))              # bottom (-Z)
        cover_faces.append((12 + a, 12 + b, 12 + c, 12 + d))  # top (+Z)
    box = ((0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3))
    page_faces = [tuple(24 + i for i in f) for f in box]
    faces = np.array(cover_faces + page_faces, dtype=np.int32)

    # Smooth only the 3 curved spine arc quads (indices 1, 2, 3).
    smooth = np.zeros(POLYS_PER_BOOK, dtype=bool)
    smooth[1:4] = True
    slots = np.zeros(POLYS_PER_BOOK, dtype=np.int32)
    slots[22:] = 1  # page block uses slot offset 1

    # UVs: spine arc quads use u in [0, 1]; cover boards use u in [2, 3]; pages carry leaf u + gilt-top v.
    uvs = np.empty((POLYS_PER_BOOK, 4, 2), dtype=np.float32)
    board_uv = np.array(((2.0, 0.0), (3.0, 0.0), (3.0, 1.0), (2.0, 1.0)), dtype=np.float32)
    uvs[:22] = board_uv
    for k, u0, u1 in ((1, 0.0, 1.0 / 3.0), (2, 1.0 / 3.0, 2.0 / 3.0), (3, 2.0 / 3.0, 1.0)):
        uvs[k] = ((u0, 0.0), (u1, 0.0), (u1, 1.0), (u0, 1.0))
    uvs[22:] = np.array(((0.0, 0.0), (0.5, 0.0), (0.5, 0.4), (0.0, 0.4)), dtype=np.float32)
    uvs[22 + 3] = ((0.0, 0.0), (1.0, 0.0), (1.0, 0.45), (0.0, 0.45))  # fore-edge (+Y)
    uvs[22 + 5] = ((0.0, 0.6), (1.0, 0.6), (1.0, 1.0), (0.0, 1.0))    # head/top (+Z)
    return faces, smooth, slots, uvs.reshape(-1, 2)


BOOK_FACES, BOOK_SMOOTH, BOOK_SLOTS, BOOK_UVS = _build_template()


def _title_atlas():
    """Pack a crisp 64x256 16-title serif mask (4:1 per strip) for spine lettering."""
    existing = own.find(bpy.data.images, 'Book Titles')
    if existing:
        return existing
    w, h, band = 64, 256, 16
    mask = np.zeros((h, w), dtype=np.float32)
    for row, word in enumerate(TITLES):
        span = len(word) * 6 - 1
        x0 = max(2, (w - span) // 2)
        y_base = row * band + 4
        for ci, ch in enumerate(word):
            bitmap = GLYPHS.get(ch, GLYPHS[' '])
            for r, bits in enumerate(bitmap):
                yy = y_base + (6 - r)
                for c, bit in enumerate(bits):
                    if bit == '1':
                        xx = x0 + ci * 6 + c
                        if 0 <= xx < w:
                            mask[yy, xx] = 1.0
    rgba = np.ones((h, w, 4), dtype=np.float32)
    rgba[:, :, 0] = rgba[:, :, 1] = rgba[:, :, 2] = mask
    img = bpy.data.images.new('Book Titles', w, h, alpha=True, is_data=True)
    img.colorspace_settings.name = 'Non-Color'
    img.pixels.foreach_set(rgba.ravel())
    img.pack()
    return own.stamp(img)


def _mix_f(g, factor, a, b):
    return g.node('ShaderNodeMix', {0: factor, 2: a, 3: b},
                  data_type='FLOAT', clamp_factor=True).outputs[0]


def _mix_vec(g, factor, a, b):
    return g.node('ShaderNodeMix', {0: factor, 4: a, 5: b},
                  data_type='VECTOR', clamp_factor=True).outputs[1]


def _ramp(g, value, lo, hi, out_lo=0.0, out_hi=1.0, smooth=True):
    mode = 'SMOOTHSTEP' if smooth else 'LINEAR'
    return g.node('ShaderNodeMapRange', {0: value, 1: lo, 2: hi, 3: out_lo, 4: out_hi},
                  interpolation_type=mode, clamp=True).outputs[0]


def book_materials():
    """Create shared procedural Book Cover and Book Pages materials."""
    cover = bpy.data.materials.new('Book Cover')
    cover['ne_surface'] = 'book'
    bsdf = cover.node_tree.nodes['Principled BSDF']
    g = Graph(cover.node_tree)
    m, v = g.math, g.vec

    def attr(name):
        node = g.node('ShaderNodeAttribute', attribute_name=name)
        return node.outputs['Color'], node.outputs['Alpha']

    base_col, finish = attr('book_color')
    label_col, has_label = attr('book_label')
    style_vec, style_seed = attr('book_style')
    bands, title_idx, ink_mode = g.split(style_vec)

    uv = g.node('ShaderNodeTexCoord').outputs['UV']
    u_raw, v_coord, _ = g.split(uv)
    is_spine = m('LESS_THAN', u_raw, 1.5)
    u = m('FRACT', u_raw)

    # Tactile binding surfaces: matte woven cloth, smooth mottled vellum, fine pebbled leather.
    seed_off = g.xyz(m('MULTIPLY', style_seed, 17.3), m('MULTIPLY', style_seed, 29.1), 0.0)
    pos = g.node('ShaderNodeTexCoord').outputs['Object']
    pebble = g.node('ShaderNodeTexNoise', {
        'Vector': v('ADD', pos, seed_off), 'Scale': 460.0, 'Detail': 4.0, 'Roughness': 0.58,
    }).outputs['Fac']
    mottle = g.node('ShaderNodeTexNoise', {
        'Vector': v('ADD', pos, seed_off), 'Scale': 16.0, 'Detail': 3.0, 'Roughness': 0.50,
    }).outputs['Fac']
    weave = m('MULTIPLY_ADD', m('MULTIPLY', m('SINE', m('MULTIPLY', u, 360.0)),
              m('SINE', m('MULTIPLY', v_coord, 720.0))), 0.5, 0.5)
    is_leather = _ramp(g, finish, 0.56, 0.72)
    is_cloth = _ramp(g, finish, 0.34, 0.20)
    tex_h = _mix_f(g, is_cloth, _mix_f(g, is_leather, mottle, pebble), weave)
    tex_amp = _mix_f(g, is_cloth, _mix_f(g, is_leather, 0.04, 0.09), 0.07)

    # Raised bands on bound leather spines (4 or 5 horizontal cords).
    has_bands = m('GREATER_THAN', bands, 2.5)
    band_wave = m('ABSOLUTE', m('SUBTRACT', m('FRACT', m('MULTIPLY', m('SUBTRACT', v_coord, 0.05), bands)), 0.5))
    in_band_zone = m('MULTIPLY', m('GREATER_THAN', v_coord, 0.09), m('LESS_THAN', v_coord, 0.91))
    band_ridge = m('MULTIPLY', m('MULTIPLY', has_bands, m('MULTIPLY', in_band_zone, is_spine)),
                   _ramp(g, band_wave, 0.14, 0.0))
    band_rule = m('MULTIPLY', m('MULTIPLY', has_bands, m('MULTIPLY', in_band_zone, is_spine)),
                  _ramp(g, m('ABSOLUTE', m('SUBTRACT', band_wave, 0.165)), 0.030, 0.0))
    end_rules = m('MULTIPLY', is_spine, m('MAXIMUM',
                  _ramp(g, m('ABSOLUTE', m('SUBTRACT', v_coord, 0.072)), 0.006, 0.0),
                  _ramp(g, m('ABSOLUTE', m('SUBTRACT', v_coord, 0.928)), 0.006, 0.0)))

    # Contrasting leather skiver title patch in the upper compartment.
    lbl_u = m('MULTIPLY', _ramp(g, u, 0.06, 0.10), _ramp(g, u, 0.94, 0.90))
    lbl_v = m('MULTIPLY', _ramp(g, v_coord, 0.695, 0.708), _ramp(g, v_coord, 0.835, 0.822))
    lbl_mask = m('MULTIPLY', m('MULTIPLY', is_spine, has_label), m('MULTIPLY', lbl_u, lbl_v))
    lbl_border = m('MULTIPLY', m('MULTIPLY', is_spine, has_label), m('MULTIPLY', lbl_u,
                   m('MAXIMUM', _ramp(g, m('ABSOLUTE', m('SUBTRACT', v_coord, 0.702)), 0.005, 0.0),
                     _ramp(g, m('ABSOLUTE', m('SUBTRACT', v_coord, 0.828)), 0.005, 0.0))))

    # Properly proportioned horizontal title band on spine (aspect ~3:1 matching 64x16 strip).
    tu = _ramp(g, u, 0.10, 0.90, 0.0, 1.0, smooth=False)
    tv = _ramp(g, v_coord, 0.742, 0.788, 0.0, 1.0, smooth=False)
    in_title = m('MULTIPLY', is_spine, m('MULTIPLY',
                 m('MULTIPLY', m('GREATER_THAN', u, 0.10), m('LESS_THAN', u, 0.90)),
                 m('MULTIPLY', m('GREATER_THAN', v_coord, 0.742), m('LESS_THAN', v_coord, 0.788))))
    atlas_v = m('MULTIPLY', m('ADD', title_idx, tv), 1.0 / len(TITLES))
    atlas = g.node('ShaderNodeTexImage', {'Vector': g.xyz(tu, atlas_v, 0.0)},
                   image=_title_atlas(), extension='CLIP').outputs['Color']
    glyph = m('MULTIPLY', in_title, _ramp(g, g.split(atlas)[0], 0.25, 0.65))

    # Secondary lower spine motif (author/volume rule).
    mid_u = m('MULTIPLY', _ramp(g, u, 0.26, 0.32), _ramp(g, u, 0.74, 0.68))
    mid_mark = m('MULTIPLY', is_spine, m('MULTIPLY', mid_u,
                 _ramp(g, m('ABSOLUTE', m('SUBTRACT', v_coord, 0.44)), 0.007, 0.0)))

    # Select ink colour from ink_mode: 0=blind, 0.5=sepia, 0.75=cream, 1.0=gilt gold.
    has_ink = m('GREATER_THAN', ink_mode, 0.2)
    is_gold = m('GREATER_THAN', ink_mode, 0.88)
    is_cream = m('MULTIPLY', m('GREATER_THAN', ink_mode, 0.62), m('LESS_THAN', ink_mode, 0.88))
    ink_col = _mix_vec(g, is_cream, (0.042, 0.030, 0.020), (0.64, 0.56, 0.42))
    ink_col = _mix_vec(g, is_gold, ink_col, (0.62, 0.40, 0.12))
    tooling = m('MINIMUM', 1.0, m('ADD', glyph, m('ADD', lbl_border,
                m('ADD', m('MULTIPLY', band_rule, 0.65), m('ADD', m('MULTIPLY', end_rules, 0.75),
                  m('MULTIPLY', mid_mark, 0.65))))))
    stamp = m('MULTIPLY', tooling, has_ink)

    # Subtle joint/headcap rubbing and soft crevice occlusion.
    edge_rub = m('MULTIPLY', is_spine, m('MAXIMUM',
                 _ramp(g, u, 0.10, 0.0), _ramp(g, u, 0.90, 1.0)))
    cap_rub = m('MULTIPLY', is_spine, m('MAXIMUM',
                _ramp(g, v_coord, 0.035, 0.0), _ramp(g, v_coord, 0.965, 1.0)))
    rub = m('MINIMUM', 1.0, m('ADD', m('MULTIPLY', edge_rub, 0.4), m('MULTIPLY', cap_rub, 0.5)))

    body = _mix_vec(g, lbl_mask, base_col, label_col)
    shade = m('ADD', m('ADD', 1.0, m('MULTIPLY', m('SUBTRACT', tex_h, 0.5), m('MULTIPLY', tex_amp, 1.2))),
              m('ADD', m('MULTIPLY', band_ridge, 0.12), m('MULTIPLY', rub, 0.11)))
    body = v('SCALE', body, shade)
    surface_col = _mix_vec(g, stamp, body, ink_col)

    ao = g.node('ShaderNodeAmbientOcclusion', {'Distance': 0.09},
                samples=12, inside=False, only_local=False).outputs['AO']
    ao_mul = _ramp(g, m('POWER', ao, 1.3), 0.0, 1.0, 0.40, 1.0, smooth=False)
    final_col = v('SCALE', surface_col, ao_mul)

    # Final unlinked inputs[0] node keeps signature checks compatible.
    out_col = g.node('ShaderNodeVectorMath', {0: (1.0, 1.0, 1.0), 1: final_col}, operation='MULTIPLY')
    g.connect(out_col.outputs[0], bsdf.inputs['Base Color'])

    base_rough = _ramp(g, finish, 0.0, 1.0, 0.85, 0.44, smooth=False)
    gold_stamp = m('MULTIPLY', stamp, is_gold)
    g.connect(_mix_f(g, gold_stamp, base_rough, 0.26), bsdf.inputs['Roughness'])
    bsdf.inputs['Roughness'].default_value = 0.62
    g.connect(m('MULTIPLY', gold_stamp, 0.78), bsdf.inputs['Metallic'])
    bsdf.inputs['Specular IOR Level'].default_value = 0.45

    bump_h = m('ADD', m('MULTIPLY', tex_h, tex_amp),
               m('SUBTRACT', m('MULTIPLY', band_ridge, 0.85), m('MULTIPLY', stamp, 0.12)))
    bump = g.node('ShaderNodeBump', {'Height': bump_h, 'Distance': 0.0020, 'Strength': 0.26})
    g.connect(bump.outputs[0], bsdf.inputs['Normal'])

    # Page block material: aged paper with delicate leaf-edge striations.
    pages = bpy.data.materials.new('Book Pages')
    pages['ne_surface'] = 'paper'
    pbsdf = pages.node_tree.nodes['Principled BSDF']
    pg = Graph(pages.node_tree)
    pm, pv = pg.math, pg.vec
    pu, pv_c, _ = pg.split(pg.node('ShaderNodeTexCoord').outputs['UV'])
    p_attr = pg.node('ShaderNodeAttribute', attribute_name='book_style')
    p_style, p_seed = p_attr.outputs['Color'], p_attr.outputs['Alpha']
    leaves = pm('MULTIPLY_ADD', pm('SINE', pm('MULTIPLY', pu, 360.0)), 0.5, 0.5)
    dust = pg.node('ShaderNodeTexNoise', {
        'Vector': pg.node('ShaderNodeTexCoord').outputs['Object'], 'Scale': 18.0, 'Detail': 3.0,
    }).outputs['Fac']
    tone = pm('ADD', pm('MULTIPLY_ADD', p_seed, 0.22, 0.86),
              pm('ADD', pm('MULTIPLY', pm('SUBTRACT', leaves, 0.5), 0.10),
                 pm('MULTIPLY', pm('SUBTRACT', dust, 0.5), 0.09)))
    _, _, p_ink = pg.split(p_style)
    p_finish = pg.node('ShaderNodeAttribute', attribute_name='book_color').outputs['Alpha']
    gilt = pm('MULTIPLY', pm('GREATER_THAN', p_finish, 0.78),
              pm('MULTIPLY', pm('GREATER_THAN', p_ink, 0.9), pm('GREATER_THAN', pv_c, 0.5)))
    paper_rgb = pv('SCALE', (0.52, 0.44, 0.32), tone)
    page_rgb = _mix_vec(pg, gilt, paper_rgb, (0.56, 0.37, 0.11))
    pao = pg.node('ShaderNodeAmbientOcclusion', {'Distance': 0.07},
                  samples=12, inside=False, only_local=False).outputs['AO']
    page_rgb = pv('SCALE', page_rgb, _ramp(pg, pao, 0.0, 1.0, 0.45, 1.0, smooth=False))
    pout = pg.node('ShaderNodeVectorMath', {0: (1.0, 1.0, 1.0), 1: page_rgb}, operation='MULTIPLY')
    pg.connect(pout.outputs[0], pbsdf.inputs['Base Color'])
    pg.connect(pm('SUBTRACT', 0.86, pm('MULTIPLY', gilt, 0.52)), pbsdf.inputs['Roughness'])
    pbsdf.inputs['Roughness'].default_value = 0.84
    pg.connect(pm('MULTIPLY', gilt, 0.55), pbsdf.inputs['Metallic'])
    pbump = pg.node('ShaderNodeBump', {'Height': leaves, 'Distance': 0.0007, 'Strength': 0.15})
    pg.connect(pbump.outputs[0], pbsdf.inputs['Normal'])
    return cover, pages


def _jitter_rgb(rng, rgb, spread=0.07):
    s = 1.0 + rng.uniform(-spread, spread)
    return tuple(max(0.005, min(0.92, c * s)) for c in rgb)


def _pick_style(rng, shelf_ratio):
    """Sample a believable binding family, colour, bands, label and title."""
    roll = rng.random()
    leather_cut = 0.50 - 0.16 * shelf_ratio
    if roll < leather_cut:
        base, label = rng.choice(MOROCCO)
        has_lbl = 1.0 if rng.random() < 0.76 else 0.0
        bands = float(rng.choice((4, 5)))
        ink = 1.0 if rng.random() < 0.88 else 0.0
        finish = rng.uniform(0.74, 0.95)
    elif roll < leather_cut + 0.18:
        base, label = rng.choice(CALF)
        has_lbl = 1.0 if rng.random() < 0.58 else 0.0
        bands = float(rng.choice((0, 4, 5)))
        ink = 1.0 if has_lbl or rng.random() < 0.6 else 0.0
        finish = rng.uniform(0.60, 0.74)
    elif roll < leather_cut + 0.26:
        base = rng.choice(VELLUM)
        label = base
        has_lbl = 0.0
        bands = 0.0
        ink = 0.5
        finish = rng.uniform(0.42, 0.52)
    else:
        base, ink = rng.choice(CLOTH)
        label = base
        has_lbl = 0.0
        bands = 0.0
        finish = rng.uniform(0.05, 0.22)
    return dict(
        color=(*_jitter_rgb(rng, base), finish),
        label=(*_jitter_rgb(rng, label, 0.04), has_lbl),
        bands=bands,
        title=float(rng.randrange(len(TITLES))),
        ink=ink,
        seed=rng.random(),
    )


def _local_verts(T, D, H):
    """Return local (32, 3) vertices strictly inside [0, T] x [0, D] x [0, H], spine at y = 0."""
    bt = min(0.0032, T * 0.16)
    ov = min(0.0038, H * 0.025, D * 0.03)
    sb = min(0.0052, T * 0.16, D * 0.08)
    y_in = sb + bt
    y1 = sb * _ARC_Y1
    t1, t2 = T / 3.0, 2.0 * T / 3.0
    i1 = bt + (T - 2.0 * bt) / 3.0
    i2 = T - bt - (T - 2.0 * bt) / 3.0

    ring = np.array((
        (0.0, D), (0.0, sb), (t1, y1), (t2, y1), (T, sb), (T, D),
        (T - bt, D), (T - bt, y_in), (i2, y_in), (i1, y_in), (bt, y_in), (bt, D),
    ), dtype=np.float32)

    out = np.empty((VERTS_PER_BOOK, 3), dtype=np.float32)
    out[:12, :2] = ring
    out[:12, 2] = 0.0
    out[12:24, :2] = ring
    out[12:24, 2] = H

    # Page block inset by 0.25 mm from inner board walls to eliminate coplanar edges.
    eps = 0.00025
    px0, px1 = bt + eps, max(bt + eps + 0.001, T - bt - eps)
    py0, py1 = y_in + eps, max(y_in + eps + 0.008, D - ov)
    pz0, pz1 = min(ov * 0.4, H * 0.1), max(ov * 0.5, H - ov)
    out[24:] = (
        (px0, py0, pz0), (px0, py0, pz1), (px0, py1, pz0), (px0, py1, pz1),
        (px1, py0, pz0), (px1, py0, pz1), (px1, py1, pz0), (px1, py1, pz1),
    )
    return out


def _transform_upright(verts, x0, y0, z0):
    verts[:, 0] += x0
    verts[:, 1] += y0
    verts[:, 2] += z0
    return verts


def _transform_leaning(verts, T, H, x_pivot, y0, z0, theta):
    """Rotate local book by +theta (left lean) or -theta (right lean) keeping min Z == z0."""
    c, s = cos(abs(theta)), sin(abs(theta))
    x, z = verts[:, 0].copy(), verts[:, 2].copy()
    if theta >= 0.0:
        verts[:, 0] = x_pivot + x * c - z * s
        verts[:, 1] += y0
        verts[:, 2] = z0 + x * s + z * c
    else:
        dx = x - T
        verts[:, 0] = x_pivot + dx * c + z * s
        verts[:, 1] += y0
        verts[:, 2] = z0 - dx * s + z * c
    return verts


def _transform_flat(verts, T, D, H, cx, cy, z0, yaw):
    """Right-handed (det = +1) rotation laying book flat on its cover board."""
    lx = H * 0.5 - verts[:, 2]
    ly = verts[:, 1] - D * 0.5
    lz = verts[:, 0]
    c, s = cos(yaw), sin(yaw)
    out = np.empty_like(verts)
    out[:, 0] = cx + lx * c - ly * s
    out[:, 1] = cy + lx * s + ly * c
    out[:, 2] = z0 + lz
    return out


def _plan_shelf(rng, shelf_idx, shelf_count, inside, y_front, y_back, z_floor, clear_h, fill):
    """Plan non-overlapping upright books, matched sets, gaps, leaning books and flat stacks."""
    usable_d = y_back - y_front
    max_h = min(0.315, clear_h - 0.010)
    margin = 0.005
    x_min = -inside * 0.5 + margin
    x_max = inside * 0.5 - margin
    span = x_max - x_min
    if fill <= 0.0 or span < 0.025 or usable_d < 0.06 or clear_h < 0.028:
        return []

    ratio = shelf_idx / max(1, shelf_count - 1)
    gap_base = 0.0018
    books = []

    def sample_dims():
        t = rng.uniform(0.017, 0.048)
        h_lo = min(max_h, 0.165 + 0.025 * (1.0 - ratio))
        h_hi = min(max_h, 0.255 + 0.055 * (1.0 - ratio))
        h = rng.uniform(min(h_lo, h_hi), max(h_lo, h_hi))
        d_hi = min(usable_d, 0.210)
        d_lo = min(d_hi, max(0.06, min(0.132, d_hi * 0.78)))
        d = rng.uniform(d_lo, d_hi)
        return t, d, h

    def spine_y(d):
        slack = max(0.0, usable_d - d)
        return y_front + rng.uniform(0.0, min(0.016, slack))

    if max_h < 0.095:
        if clear_h >= 0.030 and span >= 0.14:
            flat_w = min(0.20, span - 0.01)
            flat_d = min(0.15, usable_d - 0.01)
            flat_t = min(0.028, clear_h - 0.008)
            books.append(('flat', flat_t, flat_d, flat_w, 0.0,
                          y_front + flat_d * 0.5 + 0.003, z_floor, 0.0, _pick_style(rng, ratio)))
        return books

    target_fill = span * fill
    spare = max(0.0, span - target_fill)
    left_pad = rng.uniform(0.0, min(spare * 0.22, 0.06)) if spare > 0.08 and rng.random() < 0.45 else 0.0
    cursor = x_min + left_pad
    used = 0.0
    last_upright = None
    has_stack = False
    series_left = 2
    gap_budget = spare * 0.55 if spare > 0.07 else 0.0

    # Reserve a modest right-side flat stack on moderately filled wide shelves.
    right_limit = x_max
    if 0.22 <= fill <= 0.78 and span >= 0.65 and clear_h >= 0.11 and rng.random() < 0.5:
        rw = min(0.21, span * 0.24, max_h)
        rd = min(0.165, usable_d - 0.014)
        if rw >= 0.13 and rd >= 0.09 and span - rw - 0.03 >= target_fill * 0.55:
            count = 3 if clear_h >= 0.13 and rng.random() < 0.55 else 2
            sz, pw, pd = z_floor, rw, rd
            stack_items = []
            for k in range(count):
                ft = rng.uniform(0.022, 0.034)
                if sz + ft > z_floor + clear_h - 0.010:
                    break
                yaw = radians(rng.uniform(-4.5, 4.5)) if k > 0 else radians(rng.uniform(-2.0, 2.0))
                hw = 0.5 * (pw * abs(cos(yaw)) + pd * abs(sin(yaw)))
                hd = 0.5 * (pw * abs(sin(yaw)) + pd * abs(cos(yaw)))
                if 2 * hd > usable_d - 0.002:
                    yaw = 0.0
                    hw, hd = pw * 0.5, pd * 0.5
                stack_items.append((ft, pd, pw, sz, yaw, hw, hd, _pick_style(rng, ratio)))
                sz += ft
                pw = max(0.125, pw - rng.uniform(0.006, 0.014))
                pd = max(0.085, pd - rng.uniform(0.004, 0.010))
            if stack_items:
                half_x = max(item[5] for item in stack_items)
                max_hd = max(item[6] for item in stack_items)
                cx = x_max - half_x - 0.004
                cy = y_front + max_hd + min(0.008, max(0.0, usable_d - 2 * max_hd) * 0.5)
                for ft, pd, pw, sz, yaw, hw, hd, st in stack_items:
                    books.append(('flat', ft, pd, pw, cx, cy, sz, yaw, st))
                right_limit = cx - half_x - 0.008
                used += 2 * half_x
                has_stack = True

    while used < target_fill - 0.018 and cursor < right_limit - 0.018:
        rem_fill = target_fill - used
        rem_space = right_limit - cursor

        # 1. Tucked horizontal stack of 2-3 flat books.
        if (not has_stack and len(books) >= 3 and rem_fill >= 0.175 and rem_space >= 0.185
                and clear_h >= 0.105 and usable_d >= 0.11 and rng.random() < 0.34):
            bw = min(rng.uniform(0.17, 0.215), rem_space - 0.012, max_h)
            bd = min(rng.uniform(0.125, 0.165), usable_d - 0.012)
            count = 3 if clear_h >= 0.135 and rng.random() < 0.55 else 2
            sz, pw, pd = z_floor, bw, bd
            stack_items = []
            for k in range(count):
                ft = rng.uniform(0.022, 0.035)
                if sz + ft > z_floor + clear_h - 0.010:
                    break
                yaw = radians(rng.uniform(-4.5, 4.5)) if k > 0 else radians(rng.uniform(-1.8, 1.8))
                hw = 0.5 * (pw * abs(cos(yaw)) + pd * abs(sin(yaw)))
                hd = 0.5 * (pw * abs(sin(yaw)) + pd * abs(cos(yaw)))
                if 2 * hd > usable_d - 0.002:
                    yaw = 0.0
                    hw, hd = pw * 0.5, pd * 0.5
                stack_items.append((ft, pd, pw, sz, yaw, hw, hd, _pick_style(rng, ratio)))
                sz += ft
                pw = max(0.13, pw - rng.uniform(0.006, 0.014))
                pd = max(0.09, pd - rng.uniform(0.004, 0.010))
            if len(stack_items) >= 2:
                half_x = max(item[5] for item in stack_items)
                if cursor + 2 * half_x + 0.004 <= right_limit:
                    cx = cursor + half_x + 0.002
                    max_hd = max(item[6] for item in stack_items)
                    cy = y_front + max_hd + rng.uniform(0.002, min(0.012, max(0.002, usable_d - 2 * max_hd)))
                    for ft, pd, pw, sz, yaw, hw, hd, st in stack_items:
                        books.append(('flat', ft, pd, pw, cx, cy, sz, yaw, st))
                    step = 2 * half_x + 0.006
                    cursor += step
                    used += step
                    last_upright = None
                    has_stack = True
                    continue

        # 2. Matched multi-volume set (2-4 consecutive books sharing binding & height).
        if series_left > 0 and rem_fill >= 0.09 and rem_space >= 0.09 and rng.random() < 0.25:
            vol_n = rng.choice((2, 3, 4)) if rem_fill >= 0.16 else rng.choice((2, 3))
            t, d, h = sample_dims()
            t = max(0.022, min(0.038, t))
            need = vol_n * (t + gap_base)
            if need <= rem_space and need <= rem_fill + 0.025:
                base_st = _pick_style(rng, ratio)
                sy = spine_y(d)
                for _ in range(vol_n):
                    st = dict(
                        color=(*_jitter_rgb(rng, base_st['color'][:3], 0.025), base_st['color'][3]),
                        label=base_st['label'],
                        bands=base_st['bands'],
                        title=base_st['title'],
                        ink=base_st['ink'],
                        seed=rng.random(),
                    )
                    vh = min(max_h, max(0.11, h + rng.uniform(-0.0015, 0.0015)))
                    vy = min(y_back - d, max(y_front, sy + rng.uniform(-0.002, 0.002)))
                    books.append(('upright', t, d, vh, cursor, vy, z_floor, 0.0, st))
                    last_upright = (cursor + t, vh)
                    step = t + gap_base
                    cursor += step
                    used += step
                series_left -= 1
                continue

        # 3. Trig-exact leaning book at the end of a cluster (zero penetration or float).
        near_end = rem_fill < 0.11 or (gap_budget >= 0.055 and len(books) >= 4 and rng.random() < 0.22)
        if last_upright and near_end and rem_space >= 0.075 and rng.random() < 0.65:
            prev_x, prev_h = last_upright
            lt = rng.uniform(0.018, 0.032)
            ld = min(usable_d, rng.uniform(min(0.125, usable_d), min(0.185, usable_d)))
            lh = min(max_h - 0.008, prev_h - 0.004, rng.uniform(0.17, 0.25))
            theta = radians(rng.uniform(10.0, 17.0))
            while theta >= radians(7.5):
                span_x = lh * sin(theta) + lt * cos(theta)
                span_z = lt * sin(theta) + lh * cos(theta)
                if prev_x + 0.002 + span_x <= right_limit and span_z <= clear_h - 0.008:
                    break
                theta -= radians(1.5)
            else:
                theta = 0.0
            if theta >= radians(7.5) and lh >= 0.11:
                xp = prev_x + 0.002 + lh * sin(theta)
                books.append(('lean', lt, ld, lh, xp, spine_y(ld), z_floor, theta, _pick_style(rng, ratio)))
                right_edge = xp + lt * cos(theta)
                used += right_edge - cursor
                cursor = right_edge + 0.004
                last_upright = None
                if gap_budget >= 0.04 and rem_fill >= 0.09:
                    pause = min(gap_budget, rng.uniform(0.035, 0.075))
                    cursor += pause
                    gap_budget -= pause
                continue

        # 4. Small deliberate shelf pause between groups when spare room allows.
        if gap_budget >= 0.04 and len(books) >= 4 and last_upright and rng.random() < 0.12:
            pause = min(gap_budget, rng.uniform(0.025, 0.055))
            if cursor + pause + 0.04 <= right_limit:
                cursor += pause
                gap_budget -= pause
                last_upright = None
                continue

        # 5. Individual upright book.
        t, d, h = sample_dims()
        if cursor + t > right_limit:
            t = right_limit - cursor
            if t < 0.015:
                break
        books.append(('upright', t, d, h, cursor, spine_y(d), z_floor, 0.0, _pick_style(rng, ratio)))
        last_upright = (cursor + t, h)
        gap = rng.uniform(0.0014, 0.0030)
        cursor += t + gap
        used += t + gap

    return books


def shelf_books(shelves, inside, y_front, y_back, fill, seed=1):
    """Build combined book NumPy arrays for all shelves.

    Returns (verts, count, colors, labels, styles, specs) where each book uses
    the shared BOOK_FACES / BOOK_SMOOTH / BOOK_SLOTS / BOOK_UVS pure-quad template.
    """
    planned_all = []
    shelf_count = len(shelves)
    for si, (z_floor, clear_h) in enumerate(shelves):
        rng = random.Random(int(seed) * 1009 + si * 97 + 17)
        for item in _plan_shelf(rng, si, shelf_count, inside, y_front, y_back, z_floor, clear_h, fill):
            planned_all.append((si, item))

    n = len(planned_all)
    if not n:
        empty4 = np.zeros((0, 4), dtype=np.float32)
        return np.zeros((0, 3), dtype=np.float32), 0, empty4, empty4, empty4, []

    verts = np.empty((n, VERTS_PER_BOOK, 3), dtype=np.float32)
    colors = np.empty((n, 4), dtype=np.float32)
    labels = np.empty((n, 4), dtype=np.float32)
    styles = np.empty((n, 4), dtype=np.float32)
    specs = []

    for bi, (si, (kind, t, d, h, x, y, z, angle, st)) in enumerate(planned_all):
        lv = _local_verts(t, d, h)
        if kind == 'upright':
            verts[bi] = _transform_upright(lv, x, y, z)
        elif kind == 'lean':
            verts[bi] = _transform_leaning(lv, t, h, x, y, z, angle)
        else:
            verts[bi] = _transform_flat(lv, t, d, h, x, y, z, angle)
        colors[bi] = st['color']
        labels[bi] = st['label']
        styles[bi] = (st['bands'], st['title'], st['ink'], st['seed'])
        specs.append((si, kind, bi * VERTS_PER_BOOK, (bi + 1) * VERTS_PER_BOOK))

    return (
        verts.reshape(-1, 3), n,
        np.repeat(colors, VERTS_PER_BOOK, axis=0),
        np.repeat(labels, VERTS_PER_BOOK, axis=0),
        np.repeat(styles, VERTS_PER_BOOK, axis=0),
        specs,
    )
