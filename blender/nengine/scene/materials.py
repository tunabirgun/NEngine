# SPDX-License-Identifier: GPL-3.0-or-later
"""Procedural EEVEE materials for all 68 atelier surfaces in true object-space metres."""
from dataclasses import dataclass
import math

import bpy
from mathutils import Color
import numpy as np

from .. import own
from ..library import LUMENS_PER_WATT
from ..library.nodes import Graph
from ..library.shading import attach_rain_panes
from ..options import MATERIAL_CATALOG, preset as option_preset
from ..options.timber import tag_boards


def _srgb_to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def _hex(code):
    s = code.lstrip('#')
    return tuple(_srgb_to_linear(int(s[i:i + 2], 16) / 255.0) for i in (0, 2, 4))


def _rgb255(r, g, b):
    return (_srgb_to_linear(r / 255.0), _srgb_to_linear(g / 255.0), _srgb_to_linear(b / 255.0))


def _mix_rgb(a, b, t):
    return tuple(x + (y - x) * t for x, y in zip(a, b))


# Night Study palette anchors (matches src/themes/night_study.js and src/core/atelier.js).
_P = {
    'canvas': _hex('#14110E'),
    'raised': _hex('#1C1813'),
    'recess': _hex('#2A2521'),
    'coal': _hex('#433C34'),
    'ash': _hex('#A59E93'),
    'ink': _hex('#E6E2DA'),
    'blue': _hex('#7FA8C9'),
    'blueShade': _hex('#4F789B'),
    'ember': _hex('#D98A4E'),
    'brass': _hex('#C4A46B'),
    'parchment': _hex('#CFC7B8'),
}


@dataclass(frozen=True)
class Spec:
    family: str
    color: tuple
    roughness: float
    metalness: float = 0.0
    ior: float = 1.48
    opacity: float = 1.0
    emissive: tuple = (0.0, 0.0, 0.0)
    emissive_strength: float = 0.0
    porosity: float = 0.5
    fields: tuple = ('tone', 'roughness', 'scale', 'wear', 'dirt', 'wetness')
    measured: str = ''
    params: tuple = ()

    @property
    def kw(self):
        return dict(self.params)


_ALL_FIELDS = ('tone', 'roughness', 'scale', 'wear', 'dirt', 'wetness')
_GLASS_FIELDS = ('tone', 'roughness', 'wear', 'dirt', 'wetness')
_FROST_FIELDS = ('tone', 'roughness', 'scale', 'wear', 'dirt', 'wetness')
_EMIT_FIELDS = ('tone', 'roughness', 'scale', 'wear', 'dirt')
_LIQUID_FIELDS = ('tone', 'roughness', 'dirt')


# All 68 K.m material specifications with measured metric dimensions and exact Night Study engine defaults.
# Rich curated variations (Honey Oak, Warm Walnut, Pale Buff Sandstone, Verdigris Copper, etc.) live in
# MATERIAL_CATALOG presets so engine design colours stay intact by default (CIEDE2000 <= 4).
SPECS = {
    # ── Timber (9) ──────────────────────────────────────────────────────────
    'oak': Spec(
        'wood', _rgb255(97.4, 76.1, 57.7), 0.56, 0.0, 1.50, porosity=0.62,
        measured='Engine oak: flat/quarter-sawn rings 3.5-5.5 mm, 1-5 mm pores, medullary rays (Honey Oak in presets)',
        params=(
            ('ring_width', 0.0046), ('ring_contrast', 0.56), ('pore_strength', 0.85),
            ('pore_ring_bias', 0.88), ('ray_strength', 0.55), ('knot_strength', 0.08),
            ('board_width', 0.19), ('polish', 0.16), ('bump_strength', 0.20),
        ),
    ),
    'walnut': Spec(
        'wood', _rgb255(73.3, 55.8, 42.3), 0.50, 0.0, 1.50, porosity=0.55,
        measured='Engine dark walnut: sweeping cathedral rings 3-5 mm, fine dark pores 1-3 mm (Warm Walnut in presets)',
        params=(
            ('ring_width', 0.0042), ('ring_contrast', 0.54), ('pore_strength', 0.58),
            ('pore_ring_bias', 0.42), ('ray_strength', 0.14), ('knot_strength', 0.06),
            ('board_width', 0.19), ('polish', 0.24), ('bump_strength', 0.16),
        ),
    ),
    'floorboard': Spec(
        'planks', _rgb255(75.4, 59.7, 46.3), 0.58, 0.0, 1.50, porosity=0.65,
        measured='Planks 140 mm wide x 1.4 m staggered, per-plank 3D wood grain, 2.8 mm seams',
        params=(('plank_width', 0.140), ('plank_length', 1.40), ('seam_width', 0.0028), ('polish', 0.18)),
    ),
    'wainscot': Spec(
        'wainscot', _rgb255(59.4, 43.4, 33.5), 0.50, 0.0, 1.50, porosity=0.50,
        measured='Panel bays 320 mm wide, vertical cathedral panels & stiles, bevel grooves',
        params=(('bay_width', 0.320), ('polish', 0.20)),
    ),
    'bark': Spec(
        'bark', _rgb255(59.9, 51.0, 43.0), 0.96, 0.0, 1.44, porosity=0.96,
        measured='Forking & rejoining flat-topped oak bark ridges (12-22 mm), ragged fibrous tops, deep dark furrows, short cross cracks, thin one-sided moss & matte wet darkening',
        params=(('ridge_scale', 54.0), ('moss_amount', 0.54), ('cross_crack', 0.76), ('plate_flake', 0.0), ('fissure_depth', 0.94)),
    ),
    'mahogany': Spec(
        'wood', _rgb255(97.0, 51.7, 37.5), 0.42, 0.0, 1.51, porosity=0.45,
        measured='Interlocked ribbon stripe 25 mm, cathedral rings 3.5-5 mm, dark vessel streaks',
        params=(
            ('ring_width', 0.0044), ('ring_contrast', 0.56), ('pore_strength', 0.78),
            ('pore_ring_bias', 0.28), ('ray_strength', 0.78), ('knot_strength', 0.0),
            ('board_width', 0.20), ('polish', 0.34), ('bump_strength', 0.16),
        ),
    ),
    'ebony': Spec(
        'wood', _rgb255(34.8, 28.9, 25.8), 0.32, 0.0, 1.53, porosity=0.28,
        measured='Dense 2.5 mm hairline grain, waxy cabinet polish',
        params=(
            ('ring_width', 0.0028), ('ring_contrast', 0.32), ('pore_strength', 0.28),
            ('pore_ring_bias', 0.20), ('ray_strength', 0.10), ('knot_strength', 0.0),
            ('board_width', 0.0), ('polish', 0.40), ('bump_strength', 0.09),
        ),
    ),
    'pine': Spec(
        'wood', _rgb255(178.8, 149.2, 110.9), 0.62, 0.0, 1.48, porosity=0.72,
        measured='Wide 5-8 mm uneven softwood rings, sharp latewood, rare crisp knots pushing grain aside',
        params=(
            ('ring_width', 0.0066), ('ring_contrast', 0.54), ('pore_strength', 0.12),
            ('pore_ring_bias', 0.25), ('ray_strength', 0.06), ('knot_strength', 0.85),
            ('board_width', 0.19), ('polish', 0.12), ('bump_strength', 0.14),
        ),
    ),
    'bamboo': Spec(
        'bamboo', _rgb255(186.3, 158.9, 114.3), 0.46, 0.0, 1.51, porosity=0.35,
        measured='Culm internode 280 mm, fine vascular fibres',
        params=(('node_spacing', 0.280), ('polish', 0.18)),
    ),

    # ── Masonry, Stone, Plaster & Floors (12) ───────────────────────────────
    'ashlar': Spec(
        'masonry', _rgb255(102.3, 95.3, 86.2), 0.94, 0.0, 1.50, porosity=0.88,
        measured='Cool grey dressed ashlar blocks matching engine stone & crisp dark grey joints (5.2 mm), rough faces, sparse broken edges, faint tool marks & optional water stains',
        params=(
            ('width', 0.420), ('height', 0.215), ('mortar', 0.0052), ('smooth', 0.16),
            ('offset', 0.5), ('edge_warp', 0.0020), ('alt_color', _rgb255(102.3, 95.3, 86.2)),
            ('mortar_color', _rgb255(52.0, 47.0, 42.0)), ('mortar_rough', 0.97),
            ('bump_depth', 0.0085), ('coat', 0.0), ('chip_grain', 36.0),
            ('tool_marks', 0.08), ('level_step', 0.20), ('water_stains', 0.0),
            ('vary_courses', 1.0),
        ),
    ),
    'brick': Spec(
        'masonry', _rgb255(98.0, 64.0, 50.0), 0.90, 0.0, 1.50, porosity=0.88,
        measured='UK brick 215 x 65 mm + uneven dark lime mortar matching engine brick & joint colours, kiln-tone & level variation, worn edges & optional water stains',
        params=(
            ('width', 0.225), ('height', 0.075), ('mortar', 0.0085), ('smooth', 0.34),
            ('offset', 0.5), ('edge_warp', 0.0044), ('alt_color', _rgb255(98.0, 64.0, 50.0)),
            ('mortar_color', _rgb255(64.0, 58.0, 52.0)), ('mortar_rough', 0.96),
            ('bump_depth', 0.0075), ('coat', 0.0), ('chip_grain', 42.0),
            ('tool_marks', 0.0), ('level_step', 0.62), ('water_stains', 0.0),
        ),
    ),
    'tile': Spec(
        'masonry', _rgb255(88.6, 81.6, 72.9), 0.62, 0.0, 1.52, porosity=0.35,
        measured='Stoneware tiles 300 x 300 mm, 4.5 mm dark matte grout matching engine tile',
        params=(
            ('width', 0.300), ('height', 0.300), ('mortar', 0.0045), ('smooth', 0.14),
            ('offset', 0.0), ('edge_warp', 0.0005), ('alt_color', _rgb255(88.6, 81.6, 72.9)),
            ('mortar_color', _rgb255(44.0, 40.0, 36.0)), ('mortar_rough', 0.92),
            ('bump_depth', 0.0025), ('coat', 0.20), ('chip_grain', 18.0),
            ('tool_marks', 0.0), ('level_step', 0.12), ('water_stains', 0.0),
        ),
    ),
    'sandstone': Spec(
        'stone', _rgb255(154.5, 132.9, 112.7), 0.985, 0.0, 1.50, porosity=0.94,
        measured='Matte engine sandstone with broad soft sedimentary layers, reading-distance quartz sand grain, broken chipped arrises & Pale Buff preset',
        params=(('strata', 0.66), ('strata_scale', 6.4), ('chalk', 0.0), ('puddles', 0.0),
                ('bump_strength', 0.38), ('tool_marks', 0.0), ('weathering', 0.56), ('water_stains', 0.0)),
    ),
    'terrazzo': Spec(
        'terrazzo', _rgb255(54.5, 49.5, 44.5), 0.48, 0.0, 1.52, porosity=0.34,
        measured='Honed Venetian aggregate chips 4-10 mm balanced around base tone, 600 mm slab seams',
        params=(('slab_size', 0.600), ('chip_scale_a', 78.0), ('chip_scale_b', 160.0)),
    ),
    'plaster': Spec(
        'plaster', _rgb255(96.4, 89.4, 80.5), 0.95, 0.0, 1.48, porosity=0.90,
        measured='Aged hand-trowelled lime plaster matching engine plaster colour: broad float sweeps, mottled wash, sand tooth, crazing & optional water stains',
        params=(('trowel_scale', 2.6), ('sand_scale', 82.0), ('craze', 0.65), ('water_stains', 0.0)),
    ),
    'slateBoard': Spec(
        'stone', _rgb255(35.3, 38.3, 37.3), 0.88, 0.0, 1.50, porosity=0.58,
        measured='Honed chalkboard slate with subtle chalk wipe clouds',
        params=(('strata', 0.14), ('strata_scale', 18.0), ('chalk', 0.12), ('puddles', 0.0), ('bump_strength', 0.07)),
    ),
    'wetSlate': Spec(
        'stone', _rgb255(61.7, 64.4, 67.0), 0.76, 0.0, 1.52, porosity=0.72,
        measured='Rain-drenched riven slate flagstones, damp recessed joints, mirror puddles in low places',
        params=(('strata', 0.62), ('strata_scale', 30.0), ('chalk', 0.0), ('puddles', 0.82),
                ('flagstone', 1.0), ('bump_strength', 0.56)),
    ),
    'marble': Spec(
        'marble', _rgb255(204.9, 200.4, 192.1), 0.30, 0.0, 1.54, porosity=0.22,
        measured='Honed Carrara calcite with flowing mineral veins and 8 mm SSS depth',
        params=(('vein_color', _rgb255(104, 102, 102)), ('vein_strength', 0.52), ('sss', 0.14)),
    ),
    'plinthSlab': Spec(
        'stone', _P['raised'], 0.72, 0.0, 1.50, porosity=0.68,
        measured='Architectural honed concrete/granite slab, fine mineral speckle',
        params=(('strata', 0.20), ('strata_scale', 18.0), ('chalk', 0.0), ('puddles', 0.0), ('bump_strength', 0.14)),
    ),
    'slate': Spec(
        'stone', _rgb255(69.3, 75.3, 83.3), 0.72, 0.0, 1.51, porosity=0.56,
        measured='Dry riven slate with layered cleavage planes',
        params=(('strata', 0.58), ('strata_scale', 30.0), ('chalk', 0.0), ('puddles', 0.0), ('bump_strength', 0.20)),
    ),
    'clay': Spec(
        'stone', _hex('#8A6A52'), 0.90, 0.0, 1.49, porosity=0.86,
        measured='Low-fired earthenware terracotta, hand-thrown subtle rings',
        params=(('strata', 0.32), ('strata_scale', 45.0), ('chalk', 0.0), ('puddles', 0.0), ('bump_strength', 0.16)),
    ),

    # ── Metals (10) ─────────────────────────────────────────────────────────
    'steel': Spec(
        'metal', _hex('#9B958B'), 0.40, 0.60, 1.50, porosity=0.08,
        measured='Rolled mild steel, directional mill finish, crevice oxidation',
        params=(
            ('tarnish_color', _rgb255(62, 58, 54)), ('tarnish_amount', 0.32),
            ('brush_strength', 0.48), ('cast_strength', 0.0), ('aniso', 0.35),
        ),
    ),
    'stainless': Spec(
        'metal', _rgb255(116.5, 111.3, 103.1), 0.42, 0.64, 1.50, porosity=0.05,
        measured='Brushed stainless steel matching engine brushedSteel mean colour',
        params=(
            ('tarnish_color', _rgb255(84, 80, 75)), ('tarnish_amount', 0.16),
            ('brush_strength', 0.76), ('cast_strength', 0.0), ('aniso', 0.55),
        ),
    ),
    'chrome': Spec(
        'metal', _hex('#B4AFA5'), 0.30, 0.78, 1.50, porosity=0.02,
        measured='Polished chrome plate with faint micro-handling hairline variation',
        params=(
            ('tarnish_color', _rgb255(146, 142, 136)), ('tarnish_amount', 0.08),
            ('brush_strength', 0.14), ('cast_strength', 0.0), ('aniso', 0.10),
        ),
    ),
    'bronzeDark': Spec(
        'metal', _hex('#5A4938'), 0.36, 0.72, 1.50, porosity=0.14,
        measured='Statuary dark bronze with rubbed golden-brown edge highlights',
        params=(
            ('tarnish_color', _rgb255(42, 35, 28)), ('tarnish_amount', 0.48),
            ('brush_strength', 0.28), ('cast_strength', 0.18), ('aniso', 0.18),
            ('edge_color', _rgb255(168, 134, 86)),
        ),
    ),
    'brass': Spec(
        'metal', _P['brass'], 0.36, 0.58, 1.50, porosity=0.12,
        measured='Antique turned brass, crevice tarnish, bright hand-rubbed rims',
        params=(
            ('tarnish_color', _rgb255(94, 78, 48)), ('tarnish_amount', 0.38),
            ('brush_strength', 0.50), ('cast_strength', 0.0), ('aniso', 0.42),
            ('edge_color', _rgb255(228, 200, 134)),
        ),
    ),
    'gold': Spec(
        'metal', _P['brass'], 0.32, 0.62, 1.50, porosity=0.05,
        measured='Burnished antique gold leaf/plate with soft warm patina',
        params=(
            ('tarnish_color', _rgb255(140, 108, 56)), ('tarnish_amount', 0.20),
            ('brush_strength', 0.24), ('cast_strength', 0.0), ('aniso', 0.22),
            ('edge_color', _rgb255(240, 212, 142)),
        ),
    ),
    'copper': Spec(
        'metal', _rgb255(114.5, 80.1, 53.2), 0.36, 0.48, 1.50, porosity=0.16,
        measured='Engine bronze-copper with subtle crevice verdigris (Polished & Verdigris in presets)',
        params=(
            ('tarnish_color', _rgb255(74, 104, 96)), ('tarnish_amount', 0.36),
            ('brush_strength', 0.36), ('cast_strength', 0.0), ('aniso', 0.30),
            ('edge_color', _rgb255(172, 118, 86)), ('patina_patch', 0.14),
        ),
    ),
    'castIron': Spec(
        'metal', _hex('#232528'), 0.54, 0.46, 1.50, porosity=0.28,
        measured='Sand-cast iron, 2 mm foundry pits, graphite-burnished high corners',
        params=(
            ('tarnish_color', _rgb255(24, 24, 25)), ('tarnish_amount', 0.42),
            ('brush_strength', 0.08), ('cast_strength', 0.92), ('aniso', 0.05),
            ('edge_color', _rgb255(104, 108, 114)),
        ),
    ),
    'silver': Spec(
        'metal', _hex('#CBC8C1'), 0.24, 0.80, 1.50, porosity=0.08,
        measured='Sterling antique silver with dark sulfide crevice tarnish',
        params=(
            ('tarnish_color', _rgb255(70, 66, 63)), ('tarnish_amount', 0.28),
            ('brush_strength', 0.22), ('cast_strength', 0.0), ('aniso', 0.18),
            ('edge_color', _rgb255(238, 235, 230)),
        ),
    ),
    'plinthTrim': Spec(
        'metal', _rgb255(86.7, 80.3, 72.2), 0.44, 0.48, 1.50, porosity=0.16,
        measured='Satin architectural gunmetal/pewter bevel trim',
        params=(
            ('tarnish_color', _rgb255(46, 44, 41)), ('tarnish_amount', 0.30),
            ('brush_strength', 0.42), ('cast_strength', 0.12), ('aniso', 0.30),
        ),
    ),

    # ── Cloth, Leather & Bookbindings (8) ───────────────────────────────────
    'woolTwill': Spec(
        'cloth', _rgb255(74.2, 70.2, 65.2), 0.88, 0.0, 1.44, porosity=0.92,
        measured='Human-scale woven/twill wool: smooth at 3 m, crisp 1.0 mm thread & knit structure close up',
        params=(('pitch', 0.0011), ('twill', 1.0), ('velvet', 0.0), ('knit', 0.0), ('sheen', 0.58), ('slub', 0.22)),
    ),
    'linen': Spec(
        'cloth', _rgb255(168.1, 160.1, 146.2), 0.86, 0.0, 1.45, porosity=0.90,
        measured='Human-scale plain woven linen 0.75 mm warp/weft with fine organic slubs visible close up',
        params=(('pitch', 0.00075), ('twill', 0.0), ('velvet', 0.0), ('knit', 0.0), ('sheen', 0.34), ('slub', 0.52)),
    ),
    'velvet': Spec(
        'cloth', _hex('#3A2326'), 0.92, 0.0, 1.44, porosity=0.88,
        measured='Cut-pile velvet with quiet smooth nap and soft grazing sheen (mean-preserving)',
        params=(('pitch', 0.0005), ('twill', 0.0), ('velvet', 1.0), ('knit', 0.0), ('sheen', 0.90), ('slub', 0.08)),
    ),
    'suit': Spec(
        'cloth', _P['raised'], 0.78, 0.0, 1.44, porosity=0.86,
        measured='Fine worsted wool suiting 0.65 mm diagonal weave, smooth at 3 m with tailored grazing sheen',
        params=(('pitch', 0.00065), ('twill', 0.90), ('velvet', 0.0), ('knit', 0.0), ('sheen', 0.44), ('slub', 0.10)),
    ),
    'leather': Spec(
        'leather', _rgb255(77.9, 44.0, 34.0), 0.60, 0.0, 1.48, porosity=0.58,
        measured='Full-grain tanned leather, smooth at 3 m with fine 1.6 mm pebble grain close up',
        params=(('pebble_scale', 520.0), ('crease_amount', 0.24), ('coat', 0.12)),
    ),
    'bookOxblood': Spec(
        'leather', _hex('#6B3A2E'), 0.84, 0.0, 1.48, porosity=0.66,
        measured='Crushed morocco bookbinding leather, fine 1.4 mm grain, rubbed spine joints',
        params=(('pebble_scale', 580.0), ('crease_amount', 0.20), ('coat', 0.06)),
    ),
    'bookSlate': Spec(
        'cloth', _rgb255(72.3, 91.2, 110.5), 0.84, 0.0, 1.46, porosity=0.82,
        measured='Starched library buckram bookcloth, 0.65 mm weave',
        params=(('pitch', 0.00070), ('twill', 0.0), ('velvet', 0.0), ('knit', 0.0), ('sheen', 0.28), ('slub', 0.24)),
    ),
    'bookOlive': Spec(
        'cloth', _hex('#4D4A36'), 0.84, 0.0, 1.46, porosity=0.82,
        measured='Woven antique olive bookcloth, 0.65 mm thread pitch',
        params=(('pitch', 0.00070), ('twill', 0.0), ('velvet', 0.0), ('knit', 0.0), ('sheen', 0.28), ('slub', 0.24)),
    ),

    # ── Paper, Ceramic, Wax, Foliage & Liquids (8) ──────────────────────────
    'paper': Spec(
        'paper', _P['parchment'], 0.80, 0.0, 1.46, porosity=0.90,
        measured='Cotton rag archival paper with soft warm backlit translucency',
        params=(('rule_strength', 0.0), ('leaf_strength', 0.0), ('sss', 0.07)),
    ),
    'ruledPaper': Spec(
        'paper', _rgb255(205.2, 197.2, 182.2), 0.82, 0.0, 1.46, porosity=0.90,
        measured='Ledger cotton paper with 10 mm ruled horizontal lines and margin rule',
        params=(('rule_strength', 1.0), ('leaf_strength', 0.0), ('sss', 0.06)),
    ),
    'pages': Spec(
        'paper', _hex('#CFC3AA'), 0.84, 0.0, 1.46, porosity=0.88,
        measured='Closed book fore-edge, stacked 0.65 mm leaves & 8 mm sewn quires',
        params=(('rule_strength', 0.0), ('leaf_strength', 1.0), ('sss', 0.06)),
    ),
    'porcelain': Spec(
        'translucent', _hex('#D9D4CA'), 0.30, 0.0, 1.51, porosity=0.06,
        measured='Glazed fine bone porcelain, 8 mm soft ceramic SSS, glossy clear glaze',
        params=(
            ('sss_weight', 0.20), ('sss_radius', (0.009, 0.008, 0.007)),
            ('coat', 0.72), ('coat_rough', 0.06), ('thin_wall', False), ('vein_strength', 0.0),
        ),
    ),
    'wax': Spec(
        'translucent', _hex('#CDBE9E'), 0.50, 0.0, 1.44, porosity=0.14,
        measured='Beeswax / tallow candle, 15 mm warm amber subsurface scatter, IOR 1.44',
        params=(
            ('sss_weight', 0.74), ('sss_radius', (0.016, 0.0075, 0.0025)),
            ('coat', 0.12), ('coat_rough', 0.26), ('thin_wall', False), ('vein_strength', 0.0),
        ),
    ),
    'foliage': Spec(
        'translucent', _rgb255(65.3, 77.3, 61.3), 0.82, 0.0, 1.43, porosity=0.35,
        measured='Botanical leaf matching engine foliage colour with organic vein network and backlit green SSS',
        params=(
            ('sss_weight', 0.42), ('sss_radius', (0.005, 0.012, 0.0025)),
            ('coat', 0.12), ('coat_rough', 0.34), ('thin_wall', True), ('vein_strength', 0.72),
        ),
    ),
    'coffee': Spec(
        'translucent', _hex('#1A0F09'), 0.10, 0.0, 1.335, porosity=0.0, fields=_LIQUID_FIELDS,
        measured='Dark brewed espresso liquid, smooth meniscus IOR 1.335, amber edge depth',
        params=(
            ('sss_weight', 0.10), ('sss_radius', (0.008, 0.003, 0.001)),
            ('coat', 0.60), ('coat_rough', 0.03), ('thin_wall', False), ('vein_strength', 0.0),
        ),
    ),
    'ink2': Spec(
        'translucent', _hex('#1A1716'), 0.14, 0.0, 1.36, porosity=0.0, fields=_LIQUID_FIELDS,
        measured='Liquid India fountain-pen ink, wet lacquer sheen',
        params=(
            ('sss_weight', 0.0), ('sss_radius', (0.002, 0.002, 0.002)),
            ('coat', 0.65), ('coat_rough', 0.04), ('thin_wall', False), ('vein_strength', 0.0),
        ),
    ),

    # ── Glass & Mirror (7) ──────────────────────────────────────────────────
    'nightGlass': Spec(
        'glass', _hex('#D8E3EC'), 0.04, 0.0, 1.516, opacity=0.045, porosity=0.05, fields=_GLASS_FIELDS,
        measured='Quiet dark crown window pane IOR 1.516, zero-diffuse Fresnel reflection',
        params=(('frost', 0.0), ('rim_alpha', 0.24), ('coat', 0.35), ('spec', 0.55), ('is_mirror', False),
                ('refract', False), ('thickness', 0.004), ('thick_mode', 'SLAB'), ('transmission', 0.96)),
    ),
    'nightGlassFrost': Spec(
        'glass', _rgb255(145.9, 165.4, 182.8), 0.28, 0.0, 1.516, opacity=0.14, porosity=0.22, fields=_FROST_FIELDS,
        measured='Frosted raytraced window pane matching engine nightGlassFrost colour, blurring objects behind it, IOR 1.516',
        params=(('frost', 0.82), ('rim_alpha', 0.44), ('coat', 0.22), ('spec', 0.50), ('is_mirror', False),
                ('refract', True), ('thickness', 0.006), ('thick_mode', 'SLAB'), ('transmission', 0.94)),
    ),
    'fresnelGlass': Spec(
        'glass', _hex('#BFD3E2'), 0.05, 0.0, 1.52, opacity=0.09, porosity=0.05, fields=_GLASS_FIELDS,
        measured='Quiet display / lantern glass IOR 1.52, crisp grazing rim glint',
        params=(('frost', 0.0), ('rim_alpha', 0.42), ('coat', 0.55), ('spec', 0.65), ('is_mirror', False),
                ('refract', False), ('thickness', 0.004), ('thick_mode', 'SLAB'), ('transmission', 0.96)),
    ),
    'clearGlass': Spec(
        'glass', _hex('#D6D2CA'), 0.03, 0.0, 1.516, opacity=0.10, porosity=0.05, fields=_GLASS_FIELDS,
        measured='Blown soda-lime lamp/vessel glass IOR 1.516, raytraced slab refraction',
        params=(('frost', 0.0), ('rim_alpha', 0.54), ('coat', 0.45), ('spec', 0.65), ('is_mirror', False),
                ('refract', True), ('thickness', 0.004), ('thick_mode', 'SLAB'), ('transmission', 0.96)),
    ),
    'opticalGlass': Spec(
        'glass', _hex('#F3F6F4'), 0.018, 0.0, 1.52, opacity=0.06, porosity=0.02, fields=_GLASS_FIELDS,
        measured='Precision crown optical glass IOR 1.52, real 2.4 mm thin-wall slab refraction',
        params=(('frost', 0.0), ('rim_alpha', 0.68), ('coat', 0.65), ('spec', 0.72), ('is_mirror', False),
                ('refract', True), ('thickness', 0.0024), ('thick_mode', 'SLAB'), ('transmission', 0.98)),
    ),
    'crystalGlass': Spec(
        'glass', _hex('#FAFAF8'), 0.014, 0.0, 1.56, opacity=0.08, porosity=0.02, fields=_GLASS_FIELDS,
        measured='Clear lead crystal IOR 1.56, real 3.2 mm thin-wall slab refraction with crisp rim edge',
        params=(('frost', 0.0), ('rim_alpha', 0.80), ('coat', 0.68), ('spec', 0.82), ('is_mirror', False),
                ('refract', True), ('thickness', 0.0032), ('thick_mode', 'SLAB'), ('transmission', 0.98)),
    ),
    'mirror': Spec(
        'glass', _rgb255(62.9, 75.2, 86.8), 0.24, 0.54, 1.52, opacity=1.0, porosity=0.04, fields=_GLASS_FIELDS,
        measured='Antique silvered plate mirror matching engine tint with subtle perimeter silvering foxing',
        params=(('frost', 0.0), ('rim_alpha', 1.0), ('coat', 0.25), ('spec', 0.60), ('is_mirror', True),
                ('refract', False), ('thickness', 0.004), ('thick_mode', 'SLAB'), ('transmission', 0.0)),
    ),

    # ── Emitters (4) ────────────────────────────────────────────────────────
    'ember': Spec(
        'emitter', _rgb255(26, 24, 22), 0.96, 0.0, 1.48, porosity=0.82,
        emissive=_hex('#FF5812'), emissive_strength=18.0, fields=_EMIT_FIELDS,
        measured='Charred hearth embers: dark ash-grey crust, fine white ash on crowns, uneven orange-to-dull-red glow deep in cracks and undersides with loopable draft breathing',
        params=(('mode', 0.0), ('edge_falloff', 0.25), ('coat', 0.0), ('ash', 0.68), ('heat', 1.0), ('breath', 0.40)),
    ),
    'amber': Spec(
        'emitter', _P['ember'], 0.36, 0.12, 1.54, porosity=0.06,
        emissive=_P['ember'], emissive_strength=0.42, fields=_EMIT_FIELDS,
        measured='Translucent glowing amber resin / jewel IOR 1.54',
        params=(('mode', 1.0), ('edge_falloff', 0.58), ('coat', 0.45)),
    ),
    'lampGlass': Spec(
        'emitter', _hex('#5C7A5E'), 0.34, 0.05, 1.51, porosity=0.08,
        emissive=_hex('#6E8B63'), emissive_strength=0.30, fields=_EMIT_FIELDS,
        measured='Cased frosted lampshade glass with backlit center glow',
        params=(('mode', 2.0), ('edge_falloff', 0.62), ('coat', 0.36)),
    ),
    'gasGlow': Spec(
        'emitter', _hex('#E8D2A0'), 0.40, 0.0, 1.46, porosity=0.25,
        emissive=_hex('#DDB877'), emissive_strength=0.70, fields=_EMIT_FIELDS,
        measured='Incandescent woven ceramic gas mantle diffuser',
        params=(('mode', 3.0), ('edge_falloff', 0.42), ('coat', 0.0)),
    ),

    # ── Neutral Architectural & Polymers (10) ───────────────────────────────
    'coal': Spec(
        'neutral', _P['coal'], 0.74, 0.0, 1.48, porosity=0.72,
        measured='Charcoal architectural mineral matte finish',
        params=(('grain_scale', 42.0), ('coat', 0.0), ('diffuse_rough', 0.55)),
    ),
    'ash': Spec(
        'neutral', _P['ash'], 0.66, 0.0, 1.48, porosity=0.68,
        measured='Warm mineral ash chalk-matte architectural finish',
        params=(('grain_scale', 38.0), ('coat', 0.0), ('diffuse_rough', 0.50)),
    ),
    'ink': Spec(
        'neutral', _P['ink'], 0.62, 0.0, 1.48, porosity=0.58,
        measured='Ivory architectural ink-pigment matte finish',
        params=(('grain_scale', 48.0), ('coat', 0.04), ('diffuse_rough', 0.40)),
    ),
    'night': Spec(
        'neutral', _P['canvas'], 0.52, 0.0, 1.48, porosity=0.50,
        measured='Obsidian deep architectural ground finish',
        params=(('grain_scale', 32.0), ('coat', 0.06), ('diffuse_rough', 0.35)),
    ),
    'recess': Spec(
        'neutral', _P['recess'], 0.60, 0.0, 1.48, porosity=0.60,
        measured='Dark shadow-recess architectural matte finish',
        params=(('grain_scale', 36.0), ('coat', 0.0), ('diffuse_rough', 0.45)),
    ),
    'ironGall': Spec(
        'neutral', _P['blue'], 0.55, 0.0, 1.49, porosity=0.42,
        measured='Muted iron-gall blue-slate eggshell architectural paint',
        params=(('grain_scale', 52.0), ('coat', 0.08), ('diffuse_rough', 0.30)),
    ),
    'ironGallDeep': Spec(
        'neutral', _P['blueShade'], 0.60, 0.0, 1.49, porosity=0.46,
        measured='Deep iron-gall midnight slate satin-matte paint',
        params=(('grain_scale', 52.0), ('coat', 0.06), ('diffuse_rough', 0.34)),
    ),
    'rubber': Spec(
        'neutral', _mix_rgb(_P['recess'], _hex('#1F1E1D'), 0.6), 0.88, 0.0, 1.52, porosity=0.22,
        measured='Vulcanised matte elastomer rubber, micro-pebble scatter',
        params=(('grain_scale', 180.0), ('coat', 0.0), ('diffuse_rough', 0.72)),
    ),
    'plastic': Spec(
        'neutral', _mix_rgb(_P['ash'], _P['coal'], 0.3), 0.50, 0.0, 1.50, porosity=0.05,
        measured='Satin moulded bakelite / polymer with fine mould grain',
        params=(('grain_scale', 120.0), ('coat', 0.14), ('diffuse_rough', 0.15)),
    ),
    'plasticGloss': Spec(
        'neutral', _mix_rgb(_P['recess'], _P['coal'], 0.35), 0.26, 0.0, 1.51, porosity=0.03,
        measured='Polished vintage bakelite / lacquer gloss polymer',
        params=(('grain_scale', 90.0), ('coat', 0.42), ('diffuse_rough', 0.05)),
    ),
}

NAMES = tuple(SPECS.keys())
assert len(NAMES) == 68, f'Expected 68 K.m names, got {len(NAMES)}'

# Common aliases emitted by library builders and surface_craft.
ALIASES = {
    'dark_oak': 'oak', 'darkOak': 'oak', 'aged_oak': 'oak', 'agedOak': 'oak', 'wood': 'oak', 'timber': 'oak',
    'walnut_dark': 'walnut', 'cherry': 'mahogany', 'rosewood': 'mahogany', 'teak': 'oak', 'beech': 'pine',
    'birch': 'pine', 'cedar': 'pine', 'spruce': 'pine', 'maple': 'pine', 'ashWood': 'oak',
    'planks': 'floorboard', 'parquet': 'floorboard', 'panelling': 'wainscot', 'panel': 'wainscot',
    'gothic_ashlar': 'ashlar', 'limestone': 'ashlar', 'carved_limestone': 'ashlar', 'stone': 'ashlar',
    'masonry': 'ashlar', 'cobble': 'wetSlate', 'flagstone': 'wetSlate', 'weathered_slate': 'slate',
    'aged_plaster': 'plaster', 'stucco': 'plaster', 'concrete': 'plinthSlab', 'granite': 'plinthSlab',
    'terracotta': 'clay', 'ceramic': 'porcelain', 'china': 'porcelain', 'glass': 'clearGlass',
    'tarnished_brass': 'brass', 'oxidized_bronze': 'bronzeDark', 'bronze': 'bronzeDark',
    'wrought_iron': 'castIron', 'wroughtIron': 'castIron', 'iron': 'castIron', 'pewter': 'plinthTrim',
    'brushedSteel': 'stainless', 'metal': 'steel',
    'tooled_leather': 'leather', 'morocco': 'bookOxblood', 'calf': 'leather', 'hide': 'leather',
    'crushed_velvet': 'velvet', 'wool_twill': 'woolTwill', 'wool': 'woolTwill', 'cloth': 'linen',
    'fabric': 'linen', 'silk': 'velvet', 'bookcloth': 'bookSlate', 'buckram': 'bookSlate',
    'aged_vellum': 'paper', 'vellum': 'paper', 'parchment': 'paper', 'laid_parchment': 'paper',
    'paper_boards': 'bookOlive', 'marbled_paper': 'bookOxblood', 'cardboard': 'bookOlive',
    'leaf': 'foliage', 'leaves': 'foliage', 'moss': 'foliage', 'candle': 'wax', 'tallow': 'wax',
    'water': 'clearGlass', 'oil': 'coffee', 'flame': 'gasGlow', 'glow': 'gasGlow',
}


def resolve_name(name):
    """Map an engine material name (or library alias) to one of the 68 K.m names."""
    if not name:
        return 'coal'
    if name in SPECS:
        return name
    if name in ALIASES:
        return ALIASES[name]
    low = str(name).strip().lower()
    for k in SPECS:
        if k.lower() == low:
            return k
    for k, v in ALIASES.items():
        if k.lower() == low:
            return v
    # Prefix/substring fallback for names like "oak_panel", "brass_rim", "swatch.walnut", "bark.oak", "foliageDeep.oak".
    # Botanical tokens (bark, foliage, leaf) MUST precede species names (oak, pine, walnut) so tree bark & leaves never map to wood!
    for token in (
        ('bark', 'bark'), ('foliage', 'foliage'), ('leaf', 'foliage'), ('canopy', 'foliage'),
        ('mahogany', 'mahogany'), ('walnut', 'walnut'), ('ebony', 'ebony'), ('bamboo', 'bamboo'),
        ('pine', 'pine'), ('oak', 'oak'), ('floor', 'floorboard'), ('plank', 'floorboard'),
        ('wainscot', 'wainscot'), ('wood', 'oak'), ('timber', 'oak'),
        ('brick', 'brick'), ('ashlar', 'ashlar'), ('sandstone', 'sandstone'), ('terrazzo', 'terrazzo'),
        ('marble', 'marble'), ('plaster', 'plaster'), ('wetslate', 'wetSlate'), ('slateboard', 'slateBoard'),
        ('slate', 'slate'), ('tile', 'tile'), ('stone', 'ashlar'), ('clay', 'clay'), ('terracotta', 'clay'),
        ('stainless', 'stainless'), ('chrome', 'chrome'), ('bronze', 'bronzeDark'), ('brass', 'brass'),
        ('gold', 'gold'), ('gilt', 'gold'), ('copper', 'copper'), ('silver', 'silver'),
        ('iron', 'castIron'), ('steel', 'steel'), ('metal', 'steel'),
        ('velvet', 'velvet'), ('wool', 'woolTwill'), ('twill', 'woolTwill'), ('linen', 'linen'),
        ('suit', 'suit'), ('cloth', 'linen'), ('leather', 'leather'), ('morocco', 'bookOxblood'),
        ('ruled', 'ruledPaper'), ('page', 'pages'), ('paper', 'paper'), ('parchment', 'paper'),
        ('vellum', 'paper'), ('porcelain', 'porcelain'), ('wax', 'wax'),
        ('coffee', 'coffee'), ('frost', 'nightGlassFrost'),
        ('optical', 'opticalGlass'), ('crystal', 'crystalGlass'), ('fresnel', 'fresnelGlass'),
        ('lampglass', 'lampGlass'), ('globe', 'lampGlass'), ('chimney', 'fresnelGlass'), ('glass', 'clearGlass'),
        ('mirror', 'mirror'), ('flame', 'gasGlow'), ('ember', 'ember'), ('amber', 'amber'), ('gasglow', 'gasGlow'),
        ('rubber', 'rubber'), ('plastic', 'plastic'), ('ink', 'ink2'),
    ):
        if token[0] in low:
            return token[1]
    return 'coal'


def relevant_fields(name):
    """Return the subset of `MATERIAL` option-table fields relevant to `name`."""
    return MATERIAL_CATALOG[resolve_name(name)].fields


def material_info(name):
    """Return plain-English label, one-line explanation, presets and relevant fields for `name`."""
    return MATERIAL_CATALOG[resolve_name(name)]


def material_presets(name):
    """Return the 2-4 named presets defined specifically for `name`."""
    return tuple(MATERIAL_CATALOG[resolve_name(name)].presets.keys())


def material_choices(name):
    """The presets of a material with all settings, beginning with the material as it is made."""
    canonical = resolve_name(name)
    made = _default_settings(canonical, SPECS[canonical])
    return {'Default': made, **{n: {**made, **values} for n, values in MATERIAL_CATALOG[canonical].presets.items()}}


def _set_controls(mat, values, *, initial=False):
    """Copy controls in one operation, without firing an edit for every factory default."""
    if not hasattr(mat, 'ne_material'):
        return
    from ..ui.settings import _assign, read
    _assign(mat, 'material', {k: v for k, v in values.items() if hasattr(mat.ne_material, k)})
    saved = own.inputs(mat) or {}
    saved['material'] = read(mat, 'material')
    if initial:
        # Save the actual generated values, including per-object overrides and RNA rounding.
        saved['material_defaults'] = saved['material']
    own.note(mat, saved)


def transfer_controls(previous, current):
    """Carry only intentional adjustments that both finishes support."""
    src, dst = previous.get('ne_material'), current.get('ne_material')
    saved = own.inputs(previous) or {}
    values = saved.get('material')
    if not (src and dst and values):
        return
    defaults = saved.get('material_defaults')
    if defaults is None:  # Earlier scenes stored all settings without a baseline.
        canonical = resolve_name(src)
        defaults = _default_settings(canonical, SPECS[canonical])
    shared = set(relevant_fields(src)).intersection(relevant_fields(dst))
    changes = {k: v for k, v in values.items() if k in shared and
               (k not in defaults or not math.isclose(v, defaults[k], rel_tol=1e-6, abs_tol=1e-6))}
    if changes:
        _set_controls(current, changes)
        update_material(current, changes)


def apply_material_preset(mat, preset_name):
    """Apply one of a material's named presets (`Dry`, `Wet`, `Worn`, `New`, etc.) live in < 1 ms."""
    if not mat or not mat.get('ne_material'):
        raise ValueError('Not an NEngine material')
    meta = MATERIAL_CATALOG[resolve_name(mat['ne_material'])]
    if preset_name not in meta.presets:
        raise ValueError(f'Unknown preset {preset_name!r} for {meta.label} (expected {tuple(meta.presets)})')
    vals = dict(meta.presets[preset_name])
    _set_controls(mat, vals)
    update_material(mat, vals)
    return vals


# ── Node Graph Utilities (built on library.nodes.Graph) ─────────────────────

def _sock_in(tree, name, sock_type, default=None, lo=None, hi=None):
    s = tree.interface.new_socket(name=name, in_out='INPUT', socket_type=sock_type)
    if default is not None:
        s.default_value = default
    if lo is not None:
        s.min_value = lo
    if hi is not None:
        s.max_value = hi
    return s


def _sock_out(tree, name, sock_type):
    return tree.interface.new_socket(name=name, in_out='OUTPUT', socket_type=sock_type)


def _group(name, build_fn):
    """Return the single shared node group for an idea, building it once per Blender file."""
    existing = own.find(bpy.data.node_groups, name)
    if existing is not None:
        return existing
    tree = bpy.data.node_groups.new(name, 'ShaderNodeTree')
    build_fn(tree)
    return own.stamp(tree)


def _mix_f(g, fac, a, b):
    return g.node('ShaderNodeMix', {0: fac, 2: a, 3: b}, data_type='FLOAT', clamp_factor=True).outputs[0]


def _mix_v(g, fac, a, b):
    return g.node('ShaderNodeMix', {0: fac, 4: a, 5: b}, data_type='VECTOR', clamp_factor=True).outputs[1]


def _mix_c(g, fac, a, b):
    return g.node('ShaderNodeMix', {0: fac, 6: a, 7: b}, data_type='RGBA', clamp_factor=True).outputs[2]


def _ramp(g, val, lo, hi, out_lo=0.0, out_hi=1.0, smooth=True):
    mode = 'SMOOTHSTEP' if smooth else 'LINEAR'
    return g.node('ShaderNodeMapRange', {0: val, 1: lo, 2: hi, 3: out_lo, 4: out_hi},
                  interpolation_type=mode, clamp=True).outputs[0]


def _clamp01(g, val):
    return _ramp(g, val, 0.0, 1.0, 0.0, 1.0, smooth=False)


def _bump(g, height, distance=0.002, strength=0.16, filter_width=1.4, normal=None):
    inputs = {'Height': height, 'Distance': distance, 'Strength': strength, 'Filter Width': filter_width}
    if normal is not None:
        inputs['Normal'] = normal
    node = g.node('ShaderNodeBump', inputs)
    if isinstance(distance, (int, float)):
        node['height'] = float(distance)
    return node.outputs['Normal']


def _rgba(rgb):
    return (float(rgb[0]), float(rgb[1]), float(rgb[2]), 1.0)


# ── Shared Node Groups (one node group per idea, zero copies) ───────────────

def _grp_coord(shared=False):
    """Object-space metric coordinates, non-repeating offset, planar projection and anti-shimmer fade."""
    def build(tree):
        _sock_in(tree, 'Scale', 'NodeSocketFloat', 1.0, 0.2, 4.0)
        if shared:
            _sock_in(tree, 'Assembly', 'NodeSocketVector')
        _sock_out(tree, 'Pos', 'NodeSocketVector')
        _sock_out(tree, 'RandPos', 'NodeSocketVector')
        _sock_out(tree, 'Planar', 'NodeSocketVector')
        _sock_out(tree, 'ObjNormal', 'NodeSocketVector')
        _sock_out(tree, 'WorldNormal', 'NodeSocketVector')
        _sock_out(tree, 'Seed', 'NodeSocketFloat')
        _sock_out(tree, 'Close', 'NodeSocketFloat')

        g = Graph(tree)
        m, v = g.math, g.vec
        gi = g.node('NodeGroupInput').outputs

        obj_pos = gi['Assembly'] if shared else g.node('ShaderNodeTexCoord').outputs['Object']
        inv_scale = m('DIVIDE', 1.0, m('MAXIMUM', gi['Scale'], 0.05))
        pos = v('SCALE', obj_pos, inv_scale)

        geom = g.node('ShaderNodeNewGeometry').outputs
        if shared:
            seed = 0.0
        else:
            obj_info = g.node('ShaderNodeObjectInfo').outputs
            seed = m('ADD', obj_info['Random'], m('MULTIPLY', geom['Random Per Island'], 0.731))
        rand_off = g.xyz(m('MULTIPLY', seed, 13.7), m('MULTIPLY', seed, 29.3), m('MULTIPLY', seed, 47.1))
        rand_pos = v('ADD', pos, rand_off)

        n_world = geom['Normal']
        n_obj = v('NORMALIZE', g.node('ShaderNodeVectorTransform', {0: n_world},
                  vector_type='VECTOR', convert_from='WORLD', convert_to='OBJECT').outputs[0])
        tn_obj = v('NORMALIZE', g.node('ShaderNodeVectorTransform', {0: geom['True Normal']},
                   vector_type='VECTOR', convert_from='WORLD', convert_to='OBJECT').outputs[0])

        # Dominant-axis planar projection in true metres (walls get horizontal courses, floors lie flat).
        px, py, pz = g.split(pos)
        nx, ny, nz = g.split(tn_obj)
        ax, ay, az = m('ABSOLUTE', nx), m('ABSOLUTE', ny), m('ABSOLUTE', nz)
        is_z = m('MULTIPLY', m('GREATER_THAN', az, m('SUBTRACT', ax, 1e-4)),
                 m('GREATER_THAN', az, m('SUBTRACT', ay, 1e-4)))
        is_x = m('MULTIPLY', m('SUBTRACT', 1.0, is_z), m('GREATER_THAN', ax, m('SUBTRACT', ay, 1e-4)))
        side_xy = _mix_v(g, is_x, g.xyz(px, pz, py), g.xyz(py, pz, px))
        planar = _mix_v(g, is_z, side_xy, g.xyz(px, py, pz))

        # Smooth camera-distance fade so sub-mm weave & page lines vanish cleanly at room scale (zero shimmer).
        z_depth = g.node('ShaderNodeCameraData').outputs['View Z Depth']
        close = _ramp(g, z_depth, 2.2, 5.0, 1.0, 0.0, smooth=True)

        g.node('NodeGroupOutput', {
            'Pos': pos, 'RandPos': rand_pos, 'Planar': planar,
            'ObjNormal': n_obj, 'WorldNormal': n_world, 'Seed': seed, 'Close': close,
        })

    return _group('NE_AssemblyCoord' if shared else 'NE_Coord', build)


def _grp_surface_adjust(adjust_ao=False):
    """Common Tone, Roughness, Wear, Dirt (AO crevices) and Wetness coat/darkening layer."""
    def build(tree):
        _sock_in(tree, 'Base Color', 'NodeSocketColor', (0.3, 0.3, 0.3, 1.0))
        _sock_in(tree, 'Roughness', 'NodeSocketFloat', 0.5, 0.0, 1.0)
        _sock_in(tree, 'Metallic', 'NodeSocketFloat', 0.0, 0.0, 1.0)
        _sock_in(tree, 'Coat Weight', 'NodeSocketFloat', 0.0, 0.0, 1.0)
        _sock_in(tree, 'Coat Roughness', 'NodeSocketFloat', 0.15, 0.0, 1.0)
        _sock_in(tree, 'Porosity', 'NodeSocketFloat', 0.5, 0.0, 1.0)
        _sock_in(tree, 'AO Distance', 'NodeSocketFloat', 0.14, 0.01, 1.0)
        if adjust_ao:
            _sock_in(tree, 'AO Strength', 'NodeSocketFloat', 0.24, 0.0, 1.0)
        _sock_in(tree, 'Edge Tint', 'NodeSocketColor', (0.7, 0.66, 0.6, 1.0))
        _sock_in(tree, 'Tone', 'NodeSocketFloat', 100.0, 50.0, 150.0)
        _sock_in(tree, 'Warmth', 'NodeSocketFloat', 0.0, -100.0, 100.0)
        _sock_in(tree, 'Roughness Opt', 'NodeSocketFloat', 50.0, 0.0, 100.0)
        _sock_in(tree, 'Wear', 'NodeSocketFloat', 18.0, 0.0, 100.0)
        _sock_in(tree, 'Dirt', 'NodeSocketFloat', 12.0, 0.0, 100.0)
        _sock_in(tree, 'Wetness', 'NodeSocketFloat', 0.0, 0.0, 100.0)
        _sock_in(tree, 'RandPos', 'NodeSocketVector', (0.0, 0.0, 0.0))
        _sock_in(tree, 'WorldNormal', 'NodeSocketVector', (0.0, 0.0, 1.0))

        _sock_out(tree, 'Base Color', 'NodeSocketColor')
        _sock_out(tree, 'Roughness', 'NodeSocketFloat')
        _sock_out(tree, 'Coat Weight', 'NodeSocketFloat')
        _sock_out(tree, 'Coat Roughness', 'NodeSocketFloat')
        _sock_out(tree, 'AO', 'NodeSocketFloat')
        _sock_out(tree, 'Edge Mask', 'NodeSocketFloat')

        g = Graph(tree)
        m, v = g.math, g.vec
        gi = g.node('NodeGroupInput').outputs

        # Macro weathering breakup so dirt/wear/wetness never look uniform.
        weather_n = g.node('ShaderNodeTexNoise', {
            'Vector': gi['RandPos'], 'Scale': 2.6, 'Detail': 4.0, 'Roughness': 0.58,
        }).outputs['Factor']
        fine_n = g.node('ShaderNodeTexNoise', {
            'Vector': gi['RandPos'], 'Scale': 11.0, 'Detail': 3.0, 'Roughness': 0.55,
        }).outputs['Factor']

        ao = g.node('ShaderNodeAmbientOcclusion', {'Distance': gi['AO Distance']},
                    samples=16, inside=False, only_local=False).outputs['AO']
        crevice = m('SUBTRACT', 1.0, m('POWER', ao, 1.8))

        # Exposed edge mask from real convex geometry pointiness; open-face wear appears only when dialled past default.
        geom = g.node('ShaderNodeNewGeometry').outputs
        pointy = _ramp(g, geom['Pointiness'], 0.504, 0.585, 0.0, 1.0)
        wear_f = m('DIVIDE', gi['Wear'], 100.0)
        extra_wear = _ramp(g, wear_f, 0.22, 0.90, 0.0, 1.0)
        exposed = m('MULTIPLY', extra_wear, m('MULTIPLY', _ramp(g, ao, 0.72, 0.98, 0.0, 1.0), _ramp(g, weather_n, 0.35, 0.78)))
        edge_mask = _clamp01(g, m('MAXIMUM', pointy, m('MULTIPLY', exposed, 0.45)))

        # Tone scale (50%..150% centered at 100%) and optional colour temperature shift (0% = exact identity).
        tone_mul = m('DIVIDE', gi['Tone'], 100.0)
        col = v('SCALE', gi['Base Color'], tone_mul)
        w_f = m('DIVIDE', gi['Warmth'], 100.0)
        w_pos = m('MAXIMUM', w_f, 0.0)
        w_neg = m('MAXIMUM', m('MULTIPLY', w_f, -1.0), 0.0)
        w_r = m('ADD', 1.0, m('SUBTRACT', m('MULTIPLY', w_pos, 0.42), m('MULTIPLY', w_neg, 0.30)))
        w_g = m('ADD', 1.0, m('MULTIPLY', w_pos, 0.05))
        w_b = m('ADD', 1.0, m('SUBTRACT', m('MULTIPLY', w_neg, 0.45), m('MULTIPLY', w_pos, 0.40)))
        col = v('MULTIPLY', col, g.xyz(w_r, w_g, w_b))

        # Wear: metals get brighter & smoother rubbed edges; dielectrics soften and slightly dull.
        is_metal = _ramp(g, gi['Metallic'], 0.25, 0.65)
        edge_wear = m('MULTIPLY', wear_f, edge_mask)
        edge_col = _mix_c(g, m('MULTIPLY', edge_wear, _mix_f(g, is_metal, 0.28, 0.55)),
                          col, gi['Edge Tint'])
        col = edge_col

        # Dirt collects in real AO crevices by default, and dusts open faces gently when dialled above default.
        dirt_raw = m('DIVIDE', gi['Dirt'], 100.0)
        extra_dirt = _ramp(g, dirt_raw, 0.18, 0.85, 0.0, 1.0)
        dirt_f = m('MULTIPLY', dirt_raw,
                   _clamp01(g, m('ADD', m('MULTIPLY', crevice, m('MULTIPLY_ADD', weather_n, 0.65, 0.55)),
                                 m('MULTIPLY', m('MULTIPLY', fine_n, extra_dirt), 0.22))))
        col = _mix_c(g, m('MULTIPLY', dirt_f, 0.65), col, (0.022, 0.019, 0.016, 1.0))

        # Subtle baseline crevice grounding without darkening open flat faces.
        floor = m('SUBTRACT', 1.0, gi['AO Strength']) if adjust_ao else 0.76
        ao_ground = _ramp(g, m('POWER', ao, 1.3), 0.0, 1.0, floor, 1.0, smooth=False)
        col = v('SCALE', col, ao_ground)

        # Roughness: wear polishes metal edges / dulls dielectric finish; dirt roughens crevices.
        rough = gi['Roughness']
        r_wear = _mix_f(g, is_metal, m('MULTIPLY', wear_f, 0.16), m('MULTIPLY', edge_wear, -0.22))
        rough = m('ADD', rough, m('ADD', r_wear, m('MULTIPLY', dirt_f, 0.24)))
        r_bias = m('MULTIPLY', m('SUBTRACT', m('DIVIDE', gi['Roughness Opt'], 100.0), 0.5), 0.68)
        rough = _ramp(g, m('ADD', rough, r_bias), 0.02, 0.98, 0.02, 0.98, smooth=False)

        # Wetness: absorbent ultra-porous organics (porosity >= 0.85: bark, raw stone, plaster, cloth)
        # soak rain inward -> stronger darkening, genuinely matte damp roughness, ZERO plastic clearcoat!
        # Lower-porosity stone (wetSlate <= 0.72), wood & metal keep mirror puddles & glossy wet film.
        up = m('MAXIMUM', g.split(gi['WorldNormal'])[2], 0.0)
        wet_in = m('DIVIDE', gi['Wetness'], 100.0)
        wet_var = m('MULTIPLY_ADD', weather_n, 0.35, 0.75)
        is_absorb = _ramp(g, gi['Porosity'], 0.78, 0.93)
        up_fac = _mix_f(g, is_absorb, m('MULTIPLY_ADD', up, 0.55, 0.45), m('MULTIPLY_ADD', up, 0.20, 0.80))
        wet = _clamp01(g, m('MULTIPLY', wet_in, m('MULTIPLY', up_fac, wet_var)))
        dark_strength = _mix_f(g, is_absorb, 0.50, 0.66)
        dark_wet = m('SUBTRACT', 1.0, m('MULTIPLY', m('MULTIPLY', wet, gi['Porosity']), dark_strength))
        col = v('SCALE', col, dark_wet)
        film_rough = m('MULTIPLY_ADD', gi['Porosity'], 0.30, 0.06)
        absorb_rough = _mix_f(g, is_absorb, film_rough, m('MULTIPLY_ADD', gi['Porosity'], 0.34, 0.54))
        wet_rough = m('MINIMUM', rough, absorb_rough)
        rough = _mix_f(g, m('MULTIPLY', wet, 0.85), rough, wet_rough)
        film_scale = m('MULTIPLY', m('SUBTRACT', 1.0, m('MULTIPLY', gi['Porosity'], 0.55)),
                       m('SUBTRACT', 1.0, is_absorb))
        coat = m('MAXIMUM', gi['Coat Weight'], m('MULTIPLY', wet, m('MULTIPLY', film_scale, 0.92)))
        wet_coat_r = m('MINIMUM', gi['Coat Roughness'], m('MULTIPLY_ADD', gi['Porosity'], 0.14, 0.03))
        coat_r = _mix_f(g, m('MULTIPLY', wet, m('SUBTRACT', 1.0, is_absorb)), gi['Coat Roughness'], wet_coat_r)

        g.node('NodeGroupOutput', {
            'Base Color': col, 'Roughness': rough, 'Coat Weight': coat,
            'Coat Roughness': coat_r, 'AO': ao, 'Edge Mask': edge_mask,
        })

    return _group('NE_SurfaceAdjustAO' if adjust_ao else 'NE_SurfaceAdjust', build)


def _grp_wood():
    """Real 3D cylindrical-trunk timber: cathedral arches, uneven rings, sharp latewood, pores, rays & knots."""
    def build(tree):
        _sock_in(tree, 'Base Color', 'NodeSocketColor', (0.12, 0.075, 0.045, 1.0))
        _sock_in(tree, 'Roughness', 'NodeSocketFloat', 0.54, 0.0, 1.0)
        _sock_in(tree, 'Pos', 'NodeSocketVector')
        _sock_in(tree, 'ObjNormal', 'NodeSocketVector')
        _sock_in(tree, 'Seed', 'NodeSocketFloat', 0.0)
        _sock_in(tree, 'Close', 'NodeSocketFloat', 1.0, 0.0, 1.0)
        _sock_in(tree, 'Ring Width', 'NodeSocketFloat', 0.0038, 0.0008, 0.025)
        _sock_in(tree, 'Ring Contrast', 'NodeSocketFloat', 0.44, 0.0, 1.0)
        _sock_in(tree, 'Pore Strength', 'NodeSocketFloat', 0.55, 0.0, 1.0)
        _sock_in(tree, 'Pore Ring Bias', 'NodeSocketFloat', 0.85, 0.0, 1.0)
        _sock_in(tree, 'Ray Strength', 'NodeSocketFloat', 0.30, 0.0, 1.0)
        _sock_in(tree, 'Knot Strength', 'NodeSocketFloat', 0.0, 0.0, 1.0)
        _sock_in(tree, 'Board Width', 'NodeSocketFloat', 0.19, 0.0, 1.0)
        _sock_in(tree, 'Polish', 'NodeSocketFloat', 0.20, 0.0, 1.0)
        _sock_in(tree, 'Bump Strength', 'NodeSocketFloat', 0.18, 0.0, 1.0)
        _sock_out(tree, 'Base Color', 'NodeSocketColor')
        _sock_out(tree, 'Roughness', 'NodeSocketFloat')
        _sock_out(tree, 'Coat Weight', 'NodeSocketFloat')
        _sock_out(tree, 'Normal', 'NodeSocketVector')

        g = Graph(tree)
        m, v = g.math, g.vec
        gi = g.node('NodeGroupInput').outputs

        def attr(name, out):
            return g.node('ShaderNodeAttribute', attribute_name=name).outputs[out]

        # Per-part grain axis (defaults to +X), offset and tone from mesh attributes.
        raw_axis = attr('timber_axis', 'Vector')
        axis = v('NORMALIZE', v('ADD', raw_axis, v('SCALE', (1.0, 0.0, 0.0),
                 m('LESS_THAN', v('LENGTH', raw_axis), 0.01))))
        raw_off = attr('timber_offset', 'Vector')
        raw_tone = attr('timber_tone', 'Fac')
        mesh_tone = m('ADD', raw_tone, m('LESS_THAN', raw_tone, 0.001))

        # Orthonormal frame (axis A, width U, thickness V) around the board grain direction.
        az = m('ABSOLUTE', g.split(axis)[2])
        is_vert = m('GREATER_THAN', az, 0.85)
        helper = _mix_v(g, is_vert, (0.0, 0.0, 1.0), (0.0, 1.0, 0.0))
        u_dir = v('NORMALIZE', v('CROSS_PRODUCT', axis, helper))
        v_dir = v('CROSS_PRODUCT', axis, u_dir)

        n_norm = v('NORMALIZE', gi['ObjNormal'])
        end_dot = m('ABSOLUTE', v('DOT_PRODUCT', n_norm, axis))
        end_mask = _ramp(g, end_dot, 0.64, 0.90)

        p = gi['Pos']
        along = v('DOT_PRODUCT', p, axis)
        u_raw = v('DOT_PRODUCT', p, u_dir)
        v_raw = v('DOT_PRODUCT', p, v_dir)

        # Edge-glued multi-board joinery on wide tabletops/panels (disabled when Board Width == 0).
        has_boards = m('GREATER_THAN', gi['Board Width'], 0.002)
        bw = m('MAXIMUM', gi['Board Width'], 0.002)
        u_shift = m('ADD', u_raw, m('MULTIPLY', bw, 0.5))
        b_coord = m('DIVIDE', u_shift, bw)
        b_idx = m('MULTIPLY', m('FLOOR', b_coord), has_boards)
        b_frac = m('FRACT', b_coord)
        u_local = _mix_f(g, has_boards, u_raw, m('MULTIPLY', m('SUBTRACT', b_frac, 0.5), bw))
        seam_d = m('MULTIPLY', m('MINIMUM', b_frac, m('SUBTRACT', 1.0, b_frac)), bw)
        glue_seam = m('MULTIPLY', has_boards, m('MULTIPLY', _ramp(g, seam_d, 0.0013, 0.0002),
                      m('SUBTRACT', 1.0, end_mask)))

        # Per-board unique trunk pith distance, lateral offset, tilt, length shift and tone.
        seed_f = gi['Seed']
        b_seed = v('SNAP', v('ADD', raw_off, g.xyz(
            m('ADD', m('MULTIPLY', seed_f, 3.71), m('MULTIPLY', b_idx, 13.73)),
            m('ADD', m('MULTIPLY', seed_f, 5.29), m('MULTIPLY', b_idx, 7.19)),
            m('ADD', m('MULTIPLY', seed_f, 7.13), m('MULTIPLY', b_idx, 19.37)),
        )), (0.01, 0.01, 0.01))
        h1 = g.node('ShaderNodeTexWhiteNoise', {'Vector': b_seed}, noise_dimensions='3D').outputs['Color']
        h2 = g.node('ShaderNodeTexWhiteNoise', {'Vector': v('ADD', b_seed, (17.3, 31.1, 47.9))},
                    noise_dimensions='3D').outputs['Color']
        h1x, h1y, h1z = g.split(h1)
        h2x, h2y, h2z = g.split(h2)

        # Place trunk pith well OUTSIDE the board thickness (5.5..17.5 cm) and vary tangential vs rift cut.
        pith_sign = m('SUBTRACT', m('MULTIPLY', m('GREATER_THAN', h2z, 0.5), 2.0), 1.0)
        c_v = m('MULTIPLY', pith_sign, m('MULTIPLY_ADD', h1y, 0.120, 0.055))
        c_u = m('MULTIPLY', m('SUBTRACT', h1x, 0.5), 0.24)
        # Gentle trunk taper/tilt (|tilt_v| in 0.020..0.058) creates tall graceful 8:1-12:1 cathedral arches.
        tilt_sign = m('SUBTRACT', m('MULTIPLY', m('GREATER_THAN', h1z, 0.5), 2.0), 1.0)
        tilt_v = m('MULTIPLY', tilt_sign, m('MULTIPLY_ADD', h2y, 0.036, 0.020))
        tilt_u = m('MULTIPLY', m('SUBTRACT', h2x, 0.5), 0.035)
        z_tree = m('ADD', along, m('MULTIPLY', h1z, 4.5))
        board_tone = m('MULTIPLY', mesh_tone, _mix_f(g, has_boards, 1.0, m('MULTIPLY_ADD', h2x, 0.30, 0.85)))

        # Organic longitudinal trunk sway + fine ring-edge fibre chatter (kills mathematical CAD parabolas).
        sway_coord = v('ADD', g.xyz(m('MULTIPLY', u_local, 1.35), m('MULTIPLY', v_raw, 1.35),
                                    m('MULTIPLY', z_tree, 0.42)), b_seed)
        sway_u = m('SUBTRACT', g.node('ShaderNodeTexNoise', {
            'Vector': sway_coord, 'Scale': 1.8, 'Detail': 3.5, 'Roughness': 0.54,
        }).outputs['Factor'], 0.5)
        sway_v = m('SUBTRACT', g.node('ShaderNodeTexNoise', {
            'Vector': v('ADD', sway_coord, (11.7, 5.3, 9.1)), 'Scale': 1.8, 'Detail': 3.5, 'Roughness': 0.54,
        }).outputs['Factor'], 0.5)
        wave_fine = m('SUBTRACT', g.node('ShaderNodeTexNoise', {
            'Vector': v('ADD', g.xyz(m('MULTIPLY', u_local, 14.0), m('MULTIPLY', v_raw, 14.0),
                                     m('MULTIPLY', z_tree, 3.2)), b_seed),
            'Scale': 2.6, 'Detail': 4.5, 'Roughness': 0.58,
        }).outputs['Factor'], 0.5)

        du = m('ADD', m('SUBTRACT', u_local, c_u),
               m('ADD', m('MULTIPLY', tilt_u, z_tree),
                 m('ADD', m('MULTIPLY', sway_u, 0.042), m('MULTIPLY', wave_fine, 0.0068))))
        dv = m('ADD', m('SUBTRACT', v_raw, c_v),
               m('ADD', m('MULTIPLY', tilt_v, z_tree),
                 m('ADD', m('MULTIPLY', sway_v, 0.042), m('MULTIPLY', wave_fine, 0.0068))))
        r_base = m('SQRT', m('ADD', m('MULTIPLY', du, du), m('MULTIPLY', dv, dv)))

        # Rare branch knots piercing through board thickness (Randomness=0.50 guarantees cell edge >= 0.25,
        # so knot_push fading to 0 at 0.24 is 100% C1-continuous with zero Voronoi cell boundary seams!).
        ku = m('ADD', u_local, m('MULTIPLY', v_raw, 0.35))
        kz = m('ADD', m('MULTIPLY', z_tree, 0.58), m('MULTIPLY', v_raw, 0.22))
        knot_coord = v('ADD', g.xyz(ku, kz, 0.0), g.xyz(h1x, h2y, 0.0))
        knot_vor = g.node('ShaderNodeTexVoronoi', {
            'Vector': knot_coord, 'Scale': 2.5, 'Randomness': 0.50,
        }, feature='F1', voronoi_dimensions='2D')
        knot_d_raw = knot_vor.outputs['Distance']
        knot_wobble = m('MULTIPLY', wave_fine, 0.022)
        knot_d = m('MAXIMUM', 0.0, m('ADD', knot_d_raw, knot_wobble))
        knot_rnd = g.node('ShaderNodeTexWhiteNoise', {'Vector': knot_vor.outputs['Position']},
                          noise_dimensions='2D').outputs['Value']
        has_knot = m('MULTIPLY', m('LESS_THAN', knot_rnd, m('MULTIPLY', gi['Knot Strength'], 0.26)),
                     m('SUBTRACT', 1.0, end_mask))
        # Grain smoothly pushes aside around every active knot (0.0 strictly inside 0.24 cell radius!).
        knot_push = m('MULTIPLY', has_knot, m('MULTIPLY', _ramp(g, knot_d, 0.235, 0.035), 0.022))
        # Crisp knot anatomy: warm amber resin halo -> sharp dark bark rim -> tight dark knot core -> pith crack.
        knot_halo = m('MULTIPLY', has_knot, _ramp(g, knot_d, 0.115, 0.060))
        knot_rim = m('MULTIPLY', has_knot, m('MULTIPLY', _ramp(g, knot_d, 0.080, 0.064),
                     _ramp(g, knot_d, 0.044, 0.060)))
        knot_core = m('MULTIPLY', has_knot, _ramp(g, knot_d, 0.066, 0.046))
        knot_rings = m('MULTIPLY', knot_core, _ramp(g, m('FRACT', m('MULTIPLY', knot_d, 56.0)), 0.35, 0.82))
        knot_crack = m('MULTIPLY', has_knot, _ramp(g, knot_d, 0.019, 0.004))

        # Radial ring index with strong uneven year-to-year growth widths (narrow dry years & wide wet years).
        r_dist = m('ADD', r_base, knot_push)
        ring_idx = m('DIVIDE', r_dist, m('MAXIMUM', gi['Ring Width'], 0.0005))
        yr_n1 = m('SUBTRACT', g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(m('MULTIPLY', ring_idx, 0.13), h1x, h1y),
            'Scale': 1.0, 'Detail': 2.5, 'Roughness': 0.52,
        }).outputs['Factor'], 0.5)
        yr_n2 = m('SUBTRACT', g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(m('MULTIPLY', ring_idx, 0.38), h2x, h2y),
            'Scale': 1.0, 'Detail': 2.0, 'Roughness': 0.50,
        }).outputs['Factor'], 0.5)
        ring_warped = m('ADD', ring_idx, m('ADD', m('MULTIPLY', yr_n1, 2.35), m('MULTIPLY', yr_n2, 0.65)))
        yr_id = m('FLOOR', ring_warped)
        yr_rand = g.node('ShaderNodeTexWhiteNoise', {
            'Vector': g.xyz(yr_id, h1x, h2z),
        }, noise_dimensions='3D').outputs['Value']
        # Strong ring-to-ring density variation: some years pale & delicate, some rich dark latewood bands.
        yr_tone = m('MULTIPLY_ADD', yr_rand, 0.82, 0.38)
        phase = m('FRACT', ring_warped)

        # Asymmetric real ring profile: flat even earlywood (with pore dashes), narrower dense latewood
        # rising smoothly from 0.58..0.89, then a sharp edge on the latewood/earlywood boundary.
        close = gi['Close']
        soft_rise = _ramp(g, phase, 0.58, 0.89)
        drop_lo = _mix_f(g, close, 0.85, 0.935)
        sharp_drop = m('SUBTRACT', 1.0, _ramp(g, phase, drop_lo, 0.990))
        latewood = _clamp01(g, m('MULTIPLY', m('MULTIPLY', soft_rise, sharp_drop), yr_tone))
        latewood_eff = m('MULTIPLY', latewood, _mix_f(g, end_mask, 1.0, 0.72))

        # Crisp multi-scale longitudinal wood fibres & heartwood streaks (kills airbrushed CGI look!).
        fibre_c1 = v('ADD', g.xyz(m('MULTIPLY', u_local, 240.0), m('MULTIPLY', v_raw, 240.0),
                                  m('MULTIPLY', z_tree, 9.5)), b_seed)
        fibre_c2 = v('ADD', g.xyz(m('MULTIPLY', u_local, 540.0), m('MULTIPLY', v_raw, 540.0),
                                  m('MULTIPLY', z_tree, 22.0)), v('SCALE', b_seed, 2.3))
        f_med = g.node('ShaderNodeTexNoise', {
            'Vector': fibre_c1, 'Scale': 1.0, 'Detail': 4.5, 'Roughness': 0.60, 'Distortion': 0.14,
        }).outputs['Factor']
        f_fine = g.node('ShaderNodeTexNoise', {
            'Vector': fibre_c2, 'Scale': 1.0, 'Detail': 3.5, 'Roughness': 0.58,
        }).outputs['Factor']
        fibres = m('ADD', m('MULTIPLY', f_med, 0.62), m('MULTIPLY', f_fine, 0.38))

        # Short vessel pore dashes along grain (oak: crisp 1-5 mm dashes visible in earlywood bands!).
        ew_band = m('SUBTRACT', 1.0, _ramp(g, phase, 0.04, 0.48))
        pore_band = _mix_f(g, gi['Pore Ring Bias'], 1.0, ew_band)
        # Elongated dash cells (~0.85 mm wide x 5.2 mm long + finer ~0.55 mm x 2.8 mm) so pores read as dashes!
        p_long1 = v('ADD', g.xyz(m('MULTIPLY', u_local, 1150.0), m('MULTIPLY', v_raw, 1150.0),
                                 m('MULTIPLY', z_tree, 115.0)), v('SCALE', b_seed, 10.0))
        p_long2 = v('ADD', g.xyz(m('MULTIPLY', u_local, 1750.0), m('MULTIPLY', v_raw, 1750.0),
                                 m('MULTIPLY', z_tree, 230.0)), v('SCALE', b_seed, 17.0))
        pv1 = g.node('ShaderNodeTexVoronoi', {'Vector': p_long1, 'Scale': 1.0, 'Randomness': 0.90}, feature='F1').outputs['Distance']
        pv2 = g.node('ShaderNodeTexVoronoi', {'Vector': p_long2, 'Scale': 1.0, 'Randomness': 0.88}, feature='F1').outputs['Distance']
        dash_long = m('MAXIMUM', _ramp(g, pv1, 0.46, 0.20), m('MULTIPLY', _ramp(g, pv2, 0.42, 0.16), 0.78))
        p_end_c = v('ADD', g.xyz(m('MULTIPLY', u_local, 1100.0), m('MULTIPLY', v_raw, 1100.0),
                                 m('MULTIPLY', z_tree, 35.0)), v('SCALE', b_seed, 7.0))
        pore_end = _ramp(g, g.node('ShaderNodeTexVoronoi', {'Vector': p_end_c, 'Scale': 1.0, 'Randomness': 0.86},
                                   feature='F1').outputs['Distance'], 0.42, 0.16)
        pore_fade = m('MULTIPLY_ADD', close, 0.92, 0.08)
        pores = m('MULTIPLY', gi['Pore Strength'],
                  m('MULTIPLY', _mix_f(g, end_mask, m('MULTIPLY', dash_long, pore_band), pore_end), pore_fade))

        # Medullary ray flecks radiating from trunk pith (pale silky cross-flecks on quarter-sawn oak & mahogany).
        inv_r = m('DIVIDE', 1.0, m('MAXIMUM', r_base, 0.005))
        rad_u, rad_v = m('MULTIPLY', du, inv_r), m('MULTIPLY', dv, inv_r)
        rad_vec = v('ADD', v('SCALE', u_dir, rad_u), v('SCALE', v_dir, rad_v))
        quarter_mask = m('MULTIPLY', _ramp(g, m('ABSOLUTE', v('DOT_PRODUCT', n_norm, rad_vec)), 0.82, 0.20),
                         m('SUBTRACT', 1.0, end_mask))
        ray_p = v('ADD', g.xyz(m('MULTIPLY', rad_u, 12.0), m('MULTIPLY', rad_v, 12.0),
                               m('MULTIPLY', z_tree, 28.0)), b_seed)
        ray_f = _ramp(g, g.node('ShaderNodeTexNoise', {
            'Vector': ray_p, 'Scale': 2.2, 'Detail': 2.0, 'Roughness': 0.48,
        }).outputs['Factor'], 0.62, 0.78)
        # Broad interlocked chatoyant ribbon wave (adds mahogany's warm alternating longitudinal bands).
        ribbon_n = g.node('ShaderNodeTexNoise', {
            'Vector': v('ADD', g.xyz(m('MULTIPLY', u_local, 32.0), m('MULTIPLY', v_raw, 32.0),
                                     m('MULTIPLY', z_tree, 1.3)), b_seed),
            'Scale': 1.0, 'Detail': 2.5, 'Roughness': 0.52,
        }).outputs['Factor']
        rays = m('MULTIPLY', gi['Ray Strength'], m('ADD',
                 m('MULTIPLY', quarter_mask, m('MULTIPLY', ray_f, m('MULTIPLY_ADD', close, 0.70, 0.30))),
                 m('MULTIPLY', m('SUBTRACT', ribbon_n, 0.5), 0.48)))

        # Combine earlywood/latewood colour, crisp longitudinal fibres, rays, pores, knots and glue seams
        # with rich cathedral contrast strictly balanced around the engine's mean Base Color (zero orange bias).
        c_amp = gi['Ring Contrast']
        early_mul = m('ADD', 1.0, m('MULTIPLY', c_amp, 0.20))
        late_mul = m('SUBTRACT', 1.0, m('MULTIPLY', c_amp, 0.78))
        wood_mul = _mix_f(g, latewood_eff, early_mul, late_mul)
        wood_mul = m('MULTIPLY', wood_mul, m('MULTIPLY_ADD', m('SUBTRACT', fibres, 0.5),
                     m('MULTIPLY', 0.42, m('MULTIPLY_ADD', close, 0.65, 0.35)), 1.0))
        ring_tint = _mix_v(g, latewood_eff, (0.992, 1.000, 1.018), (1.034, 1.000, 0.924))
        col = v('MULTIPLY', gi['Base Color'], v('SCALE', ring_tint, wood_mul))
        # Pale silky lift on medullary rays & mahogany ribbon shimmer; compensate dark pore mean drop.
        pore_comp = m('ADD', 1.0, m('MULTIPLY', gi['Pore Strength'], 0.048))
        col = v('SCALE', col, m('MULTIPLY', pore_comp, m('ADD', 1.0, m('MULTIPLY', rays, 0.38))))
        # Crisp dark vessel pore dashes, realistic resinous knot core/rim/crack, hairline glue joint, end absorption.
        pore_dark = m('SUBTRACT', 1.0, m('MULTIPLY', pores, 0.62))
        knot_shade = m('SUBTRACT', 1.0, _clamp01(g, m('ADD', m('MULTIPLY', knot_halo, 0.22),
                       m('ADD', m('MULTIPLY', knot_core, 0.42),
                         m('ADD', m('MULTIPLY', knot_rim, 0.48),
                           m('ADD', m('MULTIPLY', knot_rings, 0.24), m('MULTIPLY', knot_crack, 0.40)))))))
        # Warm dark amber-brown shift inside knots.
        knot_tint = _mix_v(g, m('MAXIMUM', knot_core, knot_rim), (1.0, 1.0, 1.0), (0.92, 0.68, 0.46))
        seam_dark = m('SUBTRACT', 1.0, m('MULTIPLY', glue_seam, 0.22))
        end_dark = m('SUBTRACT', 1.0, m('MULTIPLY', end_mask, 0.14))
        col = v('MULTIPLY', col, v('SCALE', knot_tint, m('MULTIPLY', board_tone,
                m('MULTIPLY', m('MULTIPLY', pore_dark, knot_shade), m('MULTIPLY', seam_dark, end_dark)))))

        # Suppress relief, roughness striping and pore bump on sharp bevels / edges narrower than ring width.
        edge_ao = g.node('ShaderNodeAmbientOcclusion', {
            'Distance': m('MULTIPLY', gi['Ring Width'], 3.2),
        }, samples=8, inside=True, only_local=True).outputs['AO']
        end_bevel_safe = _ramp(g, m('ABSOLUTE', m('SUBTRACT', end_dot, 0.5)), 0.36, 0.48, 0.0, 1.0)
        geom = g.node('ShaderNodeNewGeometry').outputs
        n_align = v('DOT_PRODUCT', geom['Normal'], geom['True Normal'])
        bevel_safe = m('MINIMUM', end_bevel_safe,
                       m('MINIMUM', _ramp(g, edge_ao, 0.86, 0.985, 0.0, 1.0),
                         _ramp(g, n_align, 0.965, 0.996, 0.0, 1.0)))

        # Roughness: silky smooth latewood & rays, matte recessed open pores & cut end grain; even on bevels.
        r_var = m('MULTIPLY', bevel_safe,
                  m('ADD', m('MULTIPLY', pores, 0.22),
                    m('SUBTRACT', m('MULTIPLY', m('SUBTRACT', 0.5, latewood_eff), 0.06),
                      m('MULTIPLY', m('MAXIMUM', rays, 0.0), 0.14))))
        rough = m('ADD', gi['Roughness'], m('ADD', r_var, m('MULTIPLY', end_mask, 0.18)))
        coat = m('MULTIPLY', gi['Polish'], m('SUBTRACT', 1.0, m('MAXIMUM', m('MULTIPLY', end_mask, 0.72),
                 m('MULTIPLY', m('MULTIPLY', pores, bevel_safe), 0.62))))

        # Planed furniture wood is FLAT across rings: subtle 0.3 mm micro-relief comes from pores, fibres & knot crack.
        h_long = m('SUBTRACT', m('MULTIPLY', fibres, m('MULTIPLY', 0.24, close)),
                   m('ADD', m('MULTIPLY', pores, 0.88), m('ADD', m('MULTIPLY', glue_seam, 0.35),
                     m('ADD', m('MULTIPLY', knot_rim, 0.32), m('MULTIPLY', knot_crack, 0.85)))))
        h_end = m('MULTIPLY', pores, -0.55)
        nrm = _bump(g, _mix_f(g, end_mask, h_long, h_end), distance=0.00032,
                    strength=m('MULTIPLY', gi['Bump Strength'], bevel_safe), filter_width=1.25)

        g.node('NodeGroupOutput', {'Base Color': col, 'Roughness': rough, 'Coat Weight': coat, 'Normal': nrm})

    return _group('NE_Wood', build)


def _grp_planks():
    """Metric timber floorboards (140 mm planks, staggered end joints, per-plank real 3D wood grain)."""
    def build(tree):
        _sock_in(tree, 'Base Color', 'NodeSocketColor', (0.09, 0.06, 0.038, 1.0))
        _sock_in(tree, 'Roughness', 'NodeSocketFloat', 0.58)
        _sock_in(tree, 'Planar', 'NodeSocketVector')
        _sock_in(tree, 'ObjNormal', 'NodeSocketVector', (0.0, 0.0, 1.0))
        _sock_in(tree, 'Close', 'NodeSocketFloat', 1.0)
        _sock_in(tree, 'Plank Width', 'NodeSocketFloat', 0.140)
        _sock_in(tree, 'Plank Length', 'NodeSocketFloat', 1.40)
        _sock_in(tree, 'Seam Width', 'NodeSocketFloat', 0.0028)
        _sock_in(tree, 'Polish', 'NodeSocketFloat', 0.18)
        _sock_out(tree, 'Base Color', 'NodeSocketColor')
        _sock_out(tree, 'Roughness', 'NodeSocketFloat')
        _sock_out(tree, 'Coat Weight', 'NodeSocketFloat')
        _sock_out(tree, 'Normal', 'NodeSocketVector')

        g = Graph(tree)
        m, v = g.math, g.vec
        gi = g.node('NodeGroupInput').outputs

        brick = g.node('ShaderNodeTexBrick', {
            'Vector': gi['Planar'], 'Color1': (0.86, 0.86, 0.86, 1.0), 'Color2': (1.14, 1.14, 1.14, 1.0),
            'Mortar': (0.14, 0.14, 0.14, 1.0), 'Scale': 1.0,
            'Mortar Size': gi['Seam Width'], 'Mortar Smooth': 0.28, 'Bias': 0.0,
            'Brick Width': gi['Plank Length'], 'Row Height': gi['Plank Width'],
        }, offset=0.5, offset_frequency=2, squash=1.0)
        plank_id = brick.outputs['Color']
        in_seam = brick.outputs['Factor']
        in_plank = m('SUBTRACT', 1.0, in_seam)
        plank_tone, p_g, p_b = g.split(plank_id)
        plank_seed = m('ADD', m('MULTIPLY', plank_tone, 17.3), m('MULTIPLY', p_g, 9.7))

        # Feed each plank's local shifted coords and unique seed into shared NE_Wood (real cathedrals & pores).
        wood = g.node('ShaderNodeGroup', {
            'Base Color': gi['Base Color'], 'Roughness': gi['Roughness'],
            'Pos': v('ADD', gi['Planar'], g.xyz(m('MULTIPLY', p_b, 2.3), m('MULTIPLY', p_g, 0.4), 0.0)),
            'ObjNormal': gi['ObjNormal'], 'Seed': plank_seed, 'Close': gi['Close'],
            'Ring Width': 0.0046, 'Ring Contrast': 0.44, 'Pore Strength': 0.72,
            'Pore Ring Bias': 0.85, 'Ray Strength': 0.36, 'Knot Strength': 0.10,
            'Board Width': 0.0, 'Polish': gi['Polish'], 'Bump Strength': 0.18,
        }, node_tree=_grp_wood())

        traffic = g.node('ShaderNodeTexNoise', {
            'Vector': gi['Planar'], 'Scale': 1.3, 'Detail': 3.0, 'Roughness': 0.55,
        }).outputs['Factor']

        col = _mix_c(g, in_seam, v('SCALE', wood.outputs['Base Color'], m('MULTIPLY', plank_tone, 1.02)),
                     v('SCALE', gi['Base Color'], 0.18))
        rough = _mix_f(g, in_seam,
                       m('ADD', wood.outputs['Roughness'], m('MULTIPLY', m('SUBTRACT', traffic, 0.5), 0.14)),
                       0.94)
        coat = m('MULTIPLY', wood.outputs['Coat Weight'], in_plank)
        nrm = _bump(g, m('SUBTRACT', in_plank, m('MULTIPLY', in_seam, 0.85)),
                    distance=0.0030, strength=0.30, filter_width=1.4, normal=wood.outputs['Normal'])
        g.node('NodeGroupOutput', {'Base Color': col, 'Roughness': rough, 'Coat Weight': coat, 'Normal': nrm})

    return _group('NE_Planks', build)


def _grp_wainscot():
    """Architectural panelled wood wainscoting (320 mm bays, vertical cathedral panels & stiles, bevel shadows)."""
    def build(tree):
        _sock_in(tree, 'Base Color', 'NodeSocketColor', (0.06, 0.036, 0.022, 1.0))
        _sock_in(tree, 'Roughness', 'NodeSocketFloat', 0.50)
        _sock_in(tree, 'Planar', 'NodeSocketVector')
        _sock_in(tree, 'ObjNormal', 'NodeSocketVector', (0.0, 1.0, 0.0))
        _sock_in(tree, 'Close', 'NodeSocketFloat', 1.0)
        _sock_in(tree, 'Bay Width', 'NodeSocketFloat', 0.320)
        _sock_in(tree, 'Polish', 'NodeSocketFloat', 0.20)
        _sock_out(tree, 'Base Color', 'NodeSocketColor')
        _sock_out(tree, 'Roughness', 'NodeSocketFloat')
        _sock_out(tree, 'Coat Weight', 'NodeSocketFloat')
        _sock_out(tree, 'Normal', 'NodeSocketVector')

        g = Graph(tree)
        m, v = g.math, g.vec
        gi = g.node('NodeGroupInput').outputs

        px, py, pz = g.split(gi['Planar'])
        bay_coord = m('DIVIDE', m('ADD', px, m('MULTIPLY', gi['Bay Width'], 0.5)), gi['Bay Width'])
        bay_idx = m('FLOOR', bay_coord)
        u_bay = m('FRACT', bay_coord)
        d_edge = m('MINIMUM', u_bay, m('SUBTRACT', 1.0, u_bay))
        # Raised stile 0..0.11, recessed bevel moulding groove 0.11..0.165, recessed inner panel > 0.165.
        is_stile = _ramp(g, d_edge, 0.115, 0.095)
        bevel_groove = m('MULTIPLY', _ramp(g, d_edge, 0.100, 0.125), _ramp(g, d_edge, 0.175, 0.145))

        # Swap Planar (X=along width, Y=vertical height) -> (Y, X_in_metres, Z) so NE_Wood grain runs VERTICALLY!
        vert_pos = g.xyz(py, m('MULTIPLY', m('SUBTRACT', u_bay, 0.5), gi['Bay Width']), pz)
        bay_seed = m('ADD', m('MULTIPLY', bay_idx, 3.17), m('MULTIPLY', is_stile, 11.3))
        wood = g.node('ShaderNodeGroup', {
            'Base Color': gi['Base Color'], 'Roughness': gi['Roughness'],
            'Pos': vert_pos, 'ObjNormal': gi['ObjNormal'], 'Seed': bay_seed, 'Close': gi['Close'],
            'Ring Width': 0.0044, 'Ring Contrast': 0.42, 'Pore Strength': 0.68,
            'Pore Ring Bias': 0.78, 'Ray Strength': 0.32, 'Knot Strength': 0.04,
            'Board Width': 0.0, 'Polish': gi['Polish'], 'Bump Strength': 0.16,
        }, node_tree=_grp_wood())

        panel_shade = m('ADD', 1.028, m('SUBTRACT', m('MULTIPLY', is_stile, 0.08), m('MULTIPLY', bevel_groove, 0.44)))
        col = v('SCALE', wood.outputs['Base Color'], panel_shade)
        rough = m('ADD', wood.outputs['Roughness'],
                  m('SUBTRACT', m('MULTIPLY', bevel_groove, 0.22), m('MULTIPLY', is_stile, 0.06)))
        coat = m('MULTIPLY', wood.outputs['Coat Weight'], m('SUBTRACT', 1.0, m('MULTIPLY', bevel_groove, 0.80)))
        height = m('SUBTRACT', m('MULTIPLY', is_stile, 0.62), m('MULTIPLY', bevel_groove, 0.82))
        nrm = _bump(g, height, distance=0.005, strength=0.34, filter_width=1.4, normal=wood.outputs['Normal'])
        g.node('NodeGroupOutput', {'Base Color': col, 'Roughness': rough, 'Coat Weight': coat, 'Normal': nrm})

    return _group('NE_Wainscot', build)


def _grp_bark():
    """Real fissured tree bark (oak, plane, pine): anastomosing ridges that fork and rejoin with flat fibrous
    plateaued tops (no round sticks, no geometric giraffe tiles), deep ragged furrows, short cross cracks,
    thin one-sided moss, and peeling plane-tree bark scales."""
    def build(tree):
        _sock_in(tree, 'Base Color', 'NodeSocketColor', (0.068, 0.052, 0.038, 1.0))
        _sock_in(tree, 'Roughness', 'NodeSocketFloat', 0.96)
        _sock_in(tree, 'RandPos', 'NodeSocketVector')
        _sock_in(tree, 'WorldNormal', 'NodeSocketVector', (1.0, 0.0, 0.0))
        _sock_in(tree, 'Ridge Scale', 'NodeSocketFloat', 52.0)
        _sock_in(tree, 'Moss Amount', 'NodeSocketFloat', 0.48)
        _sock_in(tree, 'Cross Crack', 'NodeSocketFloat', 0.72)
        _sock_in(tree, 'Plate Flake', 'NodeSocketFloat', 0.0)
        _sock_in(tree, 'Fissure Depth', 'NodeSocketFloat', 0.88)
        _sock_out(tree, 'Base Color', 'NodeSocketColor')
        _sock_out(tree, 'Roughness', 'NodeSocketFloat')
        _sock_out(tree, 'Normal', 'NodeSocketVector')
        _sock_out(tree, 'Height', 'NodeSocketFloat')

        g = Graph(tree)
        m, v = g.math, g.vec
        gi = g.node('NodeGroupInput').outputs

        p = gi['RandPos']
        px, py, pz = g.split(p)
        nx, ny, _ = g.split(gi['WorldNormal'])

        # ── Oak & Pine: ~6:1 anastomosing (forking & rejoining) narrow flat-topped fibrous bark ridges ──
        # 3-octave organic warp (broad meander + craggy shoulder break + fine vertical fibre shred)
        # turns Voronoi seams into ragged, splintered living bark fissures that fork and merge naturally!
        meander = g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(px, py, m('MULTIPLY', pz, 0.28)),
            'Scale': 6.5, 'Detail': 3.5, 'Roughness': 0.56,
        }).outputs['Color']
        crag = g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(px, py, m('MULTIPLY', pz, 0.48)),
            'Scale': 28.0, 'Detail': 5.0, 'Roughness': 0.68,
        }).outputs['Color']
        shred = g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(px, py, m('MULTIPLY', pz, 0.36)),
            'Scale': 72.0, 'Detail': 5.5, 'Roughness': 0.72,
        }).outputs['Color']
        mx, my, mz = g.split(v('SUBTRACT', meander, (0.5, 0.5, 0.5)))
        cx, cy, cz_w = g.split(v('SUBTRACT', crag, (0.5, 0.5, 0.5)))
        sx, sy, sz_w = g.split(v('SUBTRACT', shred, (0.5, 0.5, 0.5)))
        warp = g.xyz(
            m('ADD', m('MULTIPLY', mx, 0.018), m('ADD', m('MULTIPLY', cx, 0.0068), m('MULTIPLY', sx, 0.0038))),
            m('ADD', m('MULTIPLY', my, 0.018), m('ADD', m('MULTIPLY', cy, 0.0068), m('MULTIPLY', sy, 0.0038))),
            m('ADD', m('MULTIPLY', mz, 0.008), m('ADD', m('MULTIPLY', cz_w, 0.0032), m('MULTIPLY', sz_w, 0.0018))),
        )
        # ~6:1 vertical elongation: ridges genuinely fork (Y-junctions) & rejoin every 6-14 cm without mud-tile hexagons!
        aniso_p = v('ADD', g.xyz(px, py, m('MULTIPLY', pz, 0.165)), warp)

        # Primary anastomosing fissure network (`DISTANCE_TO_EDGE` with high randomness = organic forks/joins).
        v_edge1 = g.node('ShaderNodeTexVoronoi', {
            'Vector': aniso_p, 'Scale': gi['Ridge Scale'], 'Randomness': 0.92,
        }, feature='DISTANCE_TO_EDGE').outputs['Distance']
        v_cell = g.node('ShaderNodeTexVoronoi', {
            'Vector': aniso_p, 'Scale': gi['Ridge Scale'], 'Randomness': 0.92,
        }, feature='F1').outputs['Color']
        cell_h, cell_tone, cell_crack = g.split(v_cell)

        # Subtle longitudinal inner-bark split on wide plates so ridges bifurcate & rejoin softly along the grain.
        split_n = g.node('ShaderNodeTexNoise', {
            'Vector': v('ADD', g.xyz(m('ADD', px, 0.19), m('ADD', py, 0.31), m('MULTIPLY', pz, 0.19)),
                        v('SCALE', warp, 0.85)),
            'Scale': m('MULTIPLY', gi['Ridge Scale'], 0.92), 'Detail': 4.5, 'Roughness': 0.62,
        }).outputs['Factor']
        split_gate = _ramp(g, g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(px, py, m('MULTIPLY', pz, 0.30)),
            'Scale': 9.0, 'Detail': 3.0, 'Roughness': 0.55,
        }).outputs['Factor'], 0.44, 0.74)
        # Only splits the interior of wider flat plates (away from primary fissures) -> organic branching forks.
        inner_split = m('MULTIPLY', split_gate,
                        m('MULTIPLY', _ramp(g, m('ABSOLUTE', m('SUBTRACT', m('MULTIPLY', split_n, 2.0), 1.0)), 0.065, 0.010),
                          _ramp(g, v_edge1, 0.10, 0.24)))

        # Variable fissure width & depth: deep main clefts + shallower pinching side forks -> FLAT PLATEAU tops!
        w_var = g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(px, py, m('MULTIPLY', pz, 0.40)),
            'Scale': 14.0, 'Detail': 3.5, 'Roughness': 0.58,
        }).outputs['Factor']
        d_var = g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(m('ADD', px, 1.7), m('ADD', py, 0.9), m('MULTIPLY', pz, 0.28)),
            'Scale': 8.5, 'Detail': 3.0, 'Roughness': 0.55,
        }).outputs['Factor']
        f_lo = m('MULTIPLY_ADD', w_var, 0.016, 0.004)
        t_wall = _clamp01(g, m('DIVIDE', m('SUBTRACT', v_edge1, f_lo), 0.092))
        # Steep ragged fissure edge -> DEAD FLAT plateau (1.0 across entire top; ZERO rounded cylinder dome!).
        plateau = _ramp(g, t_wall, 0.0, 1.0, 0.0, 1.0)
        # Modulate fissure floor depth so side branches vary organically between deep clefts and shallow cracks.
        fiss_floor = m('SUBTRACT', 1.0, m('MULTIPLY', gi['Fissure Depth'], m('MULTIPLY_ADD', d_var, 0.36, 0.64)))
        base_plate = _mix_f(g, plateau, fiss_floor, 1.0)
        # Per-ridge subtle elevation step + partial inner fork split.
        ridge_h = m('MAXIMUM', 0.0, m('SUBTRACT',
                                      m('MULTIPLY', base_plate, m('MULTIPLY_ADD', cell_h, 0.20, 0.84)),
                                      m('MULTIPLY', inner_split, m('MULTIPLY', gi['Fissure Depth'], 0.42))))
        deep_furrow = m('MULTIPLY', gi['Fissure Depth'], m('SUBTRACT', 1.0, _ramp(g, t_wall, 0.04, 0.80)))

        # Short ragged horizontal/oblique cross-cracks strictly inside individual ridges (cell-gated!).
        c_warp = m('SUBTRACT', g.node('ShaderNodeTexNoise', {
            'Vector': p, 'Scale': 34.0, 'Detail': 4.0, 'Roughness': 0.62,
        }).outputs['Factor'], 0.5)
        cz = m('ADD', m('MULTIPLY', pz, 24.0), m('ADD', m('MULTIPLY', cell_crack, 9.7), m('MULTIPLY', c_warp, 0.90)))
        cn = g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(m('MULTIPLY', px, 5.5), m('MULTIPLY', py, 5.5), cz),
            'Scale': 1.25, 'Detail': 4.0, 'Roughness': 0.60,
        }).outputs['Factor']
        c_gate = _ramp(g, g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(m('MULTIPLY', px, 8.5), m('MULTIPLY', py, 8.5), m('MULTIPLY', pz, 10.5)),
            'Scale': 2.2, 'Detail': 3.0, 'Roughness': 0.55,
        }).outputs['Factor'], 0.42, 0.72)
        cross_raw = _ramp(g, m('ABSOLUTE', m('SUBTRACT', m('MULTIPLY', cn, 2.0), 1.0)), 0.055, 0.010)
        cross_crack = m('MULTIPLY', gi['Cross Crack'],
                        m('MULTIPLY', m('MULTIPLY', cross_raw, c_gate), _ramp(g, t_wall, 0.25, 0.75)))

        # Rich fibrous vertical outer-bark grain + crumbly scaly grit across EVERY flat top (zero smooth tiles!).
        fibre = g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(m('MULTIPLY', px, 4.0), m('MULTIPLY', py, 4.0), m('MULTIPLY', pz, 0.68)),
            'Scale': 58.0, 'Detail': 8.0, 'Roughness': 0.82,
        }).outputs['Factor']
        scaly = g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(m('MULTIPLY', px, 2.2), m('MULTIPLY', py, 2.2), m('MULTIPLY', pz, 1.15)),
            'Scale': 125.0, 'Detail': 6.5, 'Roughness': 0.80,
        }).outputs['Factor']
        flake_step = _ramp(g, g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(m('MULTIPLY', px, 2.8), m('MULTIPLY', py, 2.8), m('MULTIPLY', pz, 0.52)),
            'Scale': 34.0, 'Detail': 5.5, 'Roughness': 0.74,
        }).outputs['Factor'], 0.42, 0.60)

        # Crisp peeling plane-tree bark scales & fine network micro-cracks (`Plate Flake > 0` — ACCEPTED, preserved!).
        pl_n = g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(px, py, m('MULTIPLY', pz, 0.82)),
            'Scale': 16.0, 'Detail': 6.5, 'Roughness': 0.74, 'Distortion': 0.42,
        }).outputs['Factor']
        pl_cr = g.node('ShaderNodeTexNoise', {
            'Vector': p, 'Scale': 26.0, 'Detail': 5.0, 'Roughness': 0.66,
        }).outputs['Factor']
        pl_fiss = _ramp(g, m('ABSOLUTE', m('SUBTRACT', m('MULTIPLY', pl_cr, 2.0), 1.0)), 0.12, 0.02)
        flake_patch = m('MULTIPLY', gi['Plate Flake'], _ramp(g, pl_n, 0.50, 0.545))
        flake_edge = m('MULTIPLY', gi['Plate Flake'],
                       m('MAXIMUM', m('MULTIPLY', _ramp(g, pl_n, 0.46, 0.505), m('SUBTRACT', 1.0, _ramp(g, pl_n, 0.515, 0.56))),
                         m('MULTIPLY', pl_fiss, 0.72)))

        # Final carved height: ragged forking fissures + flat fibrous scaly tops (no round sticks, no smooth tiles!).
        h_ridge = m('MAXIMUM', 0.0, m('SUBTRACT', ridge_h, m('MULTIPLY', cross_crack, m('MULTIPLY', gi['Fissure Depth'], 0.65))))
        top_tex = m('ADD', m('MULTIPLY', fibre, 0.24),
                    m('ADD', m('MULTIPLY', scaly, 0.11), m('MULTIPLY', flake_step, 0.08)))
        h_bark = _clamp01(g, m('ADD', m('MULTIPLY', h_ridge, 0.60), top_tex))
        height = _mix_f(g, gi['Plate Flake'], h_bark,
                        _clamp01(g, m('SUBTRACT',
                                      m('ADD', m('MULTIPLY', fibre, 0.38),
                                        m('MULTIPLY', m('SUBTRACT', 1.0, flake_patch), 0.48)),
                                      m('MULTIPLY', flake_edge, 0.55))))

        # Natural earthy colour stratification (deep umber crevices + rough flat fibrous weathered faces),
        # balanced so flat surface mean stays faithful to the engine Base Color.
        furrow_col = v('SCALE', gi['Base Color'], _mix_f(g, gi['Fissure Depth'], 0.36, 0.10))
        ridge_tint = m('ADD', m('MULTIPLY_ADD', cell_tone, 0.30, 0.98),
                       m('ADD', m('MULTIPLY', m('SUBTRACT', fibre, 0.5), 0.44),
                         m('ADD', m('MULTIPLY', m('SUBTRACT', scaly, 0.5), 0.22),
                           m('MULTIPLY', m('SUBTRACT', flake_step, 0.5), 0.18))))
        crest_col = v('SCALE', gi['Base Color'], ridge_tint)
        silver_col = _mix_c(g, 0.34, crest_col, _rgba(_rgb255(106, 102, 92)))
        col = _mix_c(g, _ramp(g, h_ridge, 0.07, 0.52), furrow_col, crest_col)
        # Weathered silvery-grey scaly outer bark flecks across the flat fibrous tops.
        col = _mix_c(g, m('MULTIPLY', _ramp(g, h_ridge, 0.64, 0.86),
                          m('MULTIPLY', flake_step, _ramp(g, scaly, 0.44, 0.84))), col, silver_col)
        # Natural crevice darkening in cross-cracks & inner forks.
        col = _mix_c(g, m('MULTIPLY', cross_crack, m('MULTIPLY', gi['Fissure Depth'], 0.78)), col, furrow_col)

        # Plane-tree warm khaki-ochre newly exposed inner bark where dark outer scales peeled away.
        plane_inner = _rgb255(98, 84, 62)
        col = _mix_c(g, flake_patch, col, v('SCALE', plane_inner, m('MULTIPLY_ADD', fibre, 0.30, 0.82)))
        col = _mix_c(g, flake_edge, col, v('SCALE', gi['Base Color'], 0.16))

        # Thin natural olive-green moss ONLY on ONE damp side (-X flank, 0% on the dry +X side!),
        # clinging thinly to furrow shoulders & patchy bark crevices (never thick paint!).
        one_side = _ramp(g, nx, 0.08, -0.46)
        moss_macro = _ramp(g, g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(px, py, m('MULTIPLY', pz, 0.55)),
            'Scale': 4.8, 'Detail': 4.5, 'Roughness': 0.66,
        }).outputs['Factor'], 0.38, 0.72)
        moss_speck = _ramp(g, scaly, 0.32, 0.74)
        moss_loc = m('MULTIPLY_ADD', deep_furrow, 0.55, 0.45)
        moss = _clamp01(g, m('MULTIPLY', gi['Moss Amount'],
                             m('MULTIPLY', one_side, m('MULTIPLY', moss_macro, m('MULTIPLY', moss_loc, moss_speck)))))
        col = _mix_c(g, moss, col, _rgba(_rgb255(46, 68, 20)))

        rough = _ramp(g, m('SUBTRACT', gi['Roughness'], m('MULTIPLY', h_ridge, 0.02)), 0.93, 0.99, 0.93, 0.99, smooth=False)
        nrm = _bump(g, height, distance=0.017, strength=_mix_f(g, gi['Plate Flake'], 0.98, 0.65), filter_width=1.08)
        g.node('NodeGroupOutput', {'Base Color': col, 'Roughness': rough, 'Normal': nrm, 'Height': height})

    return _group('NE_Bark', build)


def _grp_bamboo():
    """Bamboo culm: straight vascular fibres + 280 mm darkened node rings and subtle ridge."""
    def build(tree):
        _sock_in(tree, 'Base Color', 'NodeSocketColor', (0.48, 0.34, 0.16, 1.0))
        _sock_in(tree, 'Roughness', 'NodeSocketFloat', 0.46)
        _sock_in(tree, 'Pos', 'NodeSocketVector')
        _sock_in(tree, 'Node Spacing', 'NodeSocketFloat', 0.280)
        _sock_in(tree, 'Polish', 'NodeSocketFloat', 0.24)
        _sock_out(tree, 'Base Color', 'NodeSocketColor')
        _sock_out(tree, 'Roughness', 'NodeSocketFloat')
        _sock_out(tree, 'Coat Weight', 'NodeSocketFloat')
        _sock_out(tree, 'Normal', 'NodeSocketVector')

        g = Graph(tree)
        m, v = g.math, g.vec
        gi = g.node('NodeGroupInput').outputs

        px, py, pz = g.split(gi['Pos'])
        # Straight fine vertical vascular fibres along culm axis (Planar Y works on both upright poles & flat boards).
        fp = g.xyz(px, m('MULTIPLY', py, 0.05), pz)
        fibre = g.node('ShaderNodeTexNoise', {
            'Vector': fp, 'Scale': 68.0, 'Detail': 4.0, 'Roughness': 0.55,
        }).outputs['Factor']
        macro = g.node('ShaderNodeTexNoise', {
            'Vector': gi['Pos'], 'Scale': 4.0, 'Detail': 2.5, 'Roughness': 0.50,
        }).outputs['Factor']

        # Periodic culm node ring every 0.28 m along Planar Y, shifted by half a spacing so y=0 avoids a ring.
        phase = m('FRACT', m('ADD', m('DIVIDE', py, gi['Node Spacing']), 0.5))
        d_node = m('MINIMUM', phase, m('SUBTRACT', 1.0, phase))
        dark_ring = _ramp(g, d_node, 0.018, 0.004)
        collar = m('MULTIPLY', _ramp(g, d_node, 0.014, 0.032), _ramp(g, d_node, 0.065, 0.032))

        mul = m('ADD', m('MULTIPLY_ADD', fibre, 0.18, 0.92),
                m('ADD', m('MULTIPLY', m('SUBTRACT', macro, 0.5), 0.12),
                  m('SUBTRACT', m('MULTIPLY', collar, 0.10), m('MULTIPLY', dark_ring, 0.38))))
        col = v('SCALE', gi['Base Color'], mul)
        rough = m('ADD', gi['Roughness'], m('MULTIPLY', dark_ring, 0.18))
        h = m('ADD', m('MULTIPLY', fibre, 0.16), m('SUBTRACT', m('MULTIPLY', collar, 0.55), m('MULTIPLY', dark_ring, 0.35)))
        nrm = _bump(g, h, distance=0.0022, strength=0.18, filter_width=1.4)
        g.node('NodeGroupOutput', {'Base Color': col, 'Roughness': rough, 'Coat Weight': gi['Polish'], 'Normal': nrm})

    return _group('NE_Bamboo', build)


def _water_stain_mask(g, m, v, p, wnorm, amount):
    """Vertical rainwater/mineral runoff streaks on walls (10:1 vertical drip trails, 0 when amount == 0)."""
    px, py, pz = g.split(p)
    _, _, wnz = g.split(wnorm)
    # Strongest on vertical masonry/plaster faces (fades gently on flat horizontal tops).
    wall_face = _ramp(g, m('ABSOLUTE', wnz), 0.92, 0.35)
    # Organic lateral meander as runoff trickles down courses & plaster imperfections.
    drift = m('SUBTRACT', g.node('ShaderNodeTexNoise', {
        'Vector': p, 'Scale': 2.6, 'Detail': 3.5, 'Roughness': 0.58,
    }).outputs['Factor'], 0.5)
    sx = m('ADD', px, m('MULTIPLY', drift, 0.085))
    sy = m('ADD', py, m('MULTIPLY', drift, 0.085))
    # Bold dual-scale vertical runoff columns (broad dark damp washes + sharp mineral drip trails).
    wash = _ramp(g, g.node('ShaderNodeTexNoise', {
        'Vector': g.xyz(m('MULTIPLY', sx, 2.6), m('MULTIPLY', sy, 2.6), m('MULTIPLY', pz, 0.24)),
        'Scale': 1.5, 'Detail': 4.5, 'Roughness': 0.62,
    }).outputs['Factor'], 0.34, 0.72)
    drip = _ramp(g, g.node('ShaderNodeTexNoise', {
        'Vector': g.xyz(m('MULTIPLY', sx, 9.2), m('MULTIPLY', sy, 9.2), m('MULTIPLY', pz, 0.70)),
        'Scale': 1.4, 'Detail': 5.0, 'Roughness': 0.66,
    }).outputs['Factor'], 0.38, 0.74)
    # Gentle top-down breakup so streaks terminate naturally without washing away strength.
    breakup = _ramp(g, g.node('ShaderNodeTexNoise', {
        'Vector': g.xyz(m('MULTIPLY', sx, 1.3), m('MULTIPLY', sy, 1.3), m('MULTIPLY', pz, 0.72)),
        'Scale': 1.2, 'Detail': 3.0, 'Roughness': 0.54,
    }).outputs['Factor'], 0.16, 0.66, 0.28, 1.0)
    streak = _clamp01(g, m('ADD', m('MULTIPLY', wash, 0.68), m('MULTIPLY', drip, 0.78)))
    stain = _clamp01(g, m('MULTIPLY', amount, m('MULTIPLY', wall_face, m('MULTIPLY', breakup, streak))))
    return stain


def _grp_masonry():
    """Coursed ashlar stone, brick & tile: varying stone lengths & course heights, nearly flat rough
    stained stone faces, narrow lime joints, sparse broken edges, faint tool marks & optional water stains."""
    def build(tree):
        _sock_in(tree, 'Base Color', 'NodeSocketColor', (0.14, 0.06, 0.04, 1.0))
        _sock_in(tree, 'Alt Color', 'NodeSocketColor', (0.09, 0.04, 0.025, 1.0))
        _sock_in(tree, 'Mortar Color', 'NodeSocketColor', (0.08, 0.07, 0.06, 1.0))
        _sock_in(tree, 'Roughness', 'NodeSocketFloat', 0.90)
        _sock_in(tree, 'Mortar Roughness', 'NodeSocketFloat', 0.96)
        _sock_in(tree, 'Planar', 'NodeSocketVector')
        _sock_in(tree, 'RandPos', 'NodeSocketVector')
        _sock_in(tree, 'WorldNormal', 'NodeSocketVector', (0.0, 1.0, 0.0))
        _sock_in(tree, 'Width', 'NodeSocketFloat', 0.225)
        _sock_in(tree, 'Height', 'NodeSocketFloat', 0.075)
        _sock_in(tree, 'Mortar', 'NodeSocketFloat', 0.010)
        _sock_in(tree, 'Mortar Smooth', 'NodeSocketFloat', 0.24)
        _sock_in(tree, 'Edge Warp', 'NodeSocketFloat', 0.0020)
        _sock_in(tree, 'Bump Depth', 'NodeSocketFloat', 0.0068)
        _sock_in(tree, 'Coat', 'NodeSocketFloat', 0.0)
        _sock_in(tree, 'Chip Grain', 'NodeSocketFloat', 36.0)
        _sock_in(tree, 'Offset', 'NodeSocketFloat', 0.5)
        _sock_in(tree, 'Tool Marks', 'NodeSocketFloat', 0.0)
        _sock_in(tree, 'Level Step', 'NodeSocketFloat', 0.25)
        _sock_in(tree, 'Water Stains', 'NodeSocketFloat', 0.0)
        _sock_in(tree, 'Vary Courses', 'NodeSocketFloat', 0.0)
        _sock_out(tree, 'Base Color', 'NodeSocketColor')
        _sock_out(tree, 'Roughness', 'NodeSocketFloat')
        _sock_out(tree, 'Coat Weight', 'NodeSocketFloat')
        _sock_out(tree, 'Normal', 'NodeSocketVector')
        _sock_out(tree, 'Joint Mask', 'NodeSocketFloat')
        _sock_out(tree, 'Stone Tone', 'NodeSocketFloat')

        g = Graph(tree)
        m, v = g.math, g.vec
        gi = g.node('NodeGroupInput').outputs

        p = gi['RandPos']
        px_raw, py_raw, _ = g.split(gi['Planar'])
        w_safe = m('MAXIMUM', gi['Width'], 0.02)
        h_safe = m('MAXIMUM', gi['Height'], 0.01)

        # Gentle hand-laid joint waviness + SPARSE isolated chipped nicks (zero continuous torn-paper frill!).
        w_med = g.node('ShaderNodeTexNoise', {
            'Vector': p, 'Scale': 7.5, 'Detail': 3.5, 'Roughness': 0.54,
        }).outputs['Color']
        w_chip = g.node('ShaderNodeTexNoise', {
            'Vector': p, 'Scale': 42.0, 'Detail': 4.5, 'Roughness': 0.68,
        }).outputs['Color']
        # Sparse gate (~14% of wall area) so edges break only here and there, never uniformly around every stone!
        break_spot = _ramp(g, g.node('ShaderNodeTexNoise', {
            'Vector': p, 'Scale': 3.4, 'Detail': 3.5, 'Roughness': 0.58,
        }).outputs['Factor'], 0.58, 0.76)
        warp_vec = v('ADD',
                     v('SCALE', v('SUBTRACT', w_med, (0.5, 0.5, 0.5)), gi['Edge Warp']),
                     v('SCALE', v('SUBTRACT', w_chip, (0.5, 0.5, 0.5)),
                       m('MULTIPLY', m('MULTIPLY', gi['Edge Warp'], 1.85), break_spot)))
        warp_x, warp_y, _ = g.split(warp_vec)

        # 1. Exact row coordinate (with optional monotonic course-height variation) + warp applied BEFORE floor!
        # Both mortar bed joints AND per-stone random values come from THIS exact `row_id` and `fy`.
        y_u = m('DIVIDE', py_raw, h_safe)
        y_mon = m('ADD', y_u,
                  m('ADD', m('MULTIPLY', m('SINE', m('ADD', m('MULTIPLY', y_u, 1.17), 0.40)), 0.16),
                    m('MULTIPLY', m('SINE', m('ADD', m('MULTIPLY', y_u, 2.41), 1.90)), 0.09)))
        y_cell = m('ADD', _mix_f(g, gi['Vary Courses'], y_u, y_mon), m('DIVIDE', warp_y, h_safe))
        row_id = m('FLOOR', y_cell)
        fy = m('SUBTRACT', y_cell, row_id)

        # 2. Exact column coordinate using THAT SAME `row_id` (always-positive parity even for negative rows!).
        use_bond = _ramp(g, gi['Offset'], 0.2, 0.3)
        row_odd = m('FLOOR', m('MULTIPLY', m('FRACT', m('ADD', m('MULTIPLY', row_id, 0.5), 0.25)), 2.0))
        x_raw_u = m('DIVIDE', px_raw, w_safe)
        x_std = m('ADD', x_raw_u, m('MULTIPLY', use_bond, m('MULTIPLY', row_odd, 0.5)))

        row_shift_v = m('MULTIPLY', m('SINE', m('ADD', m('MULTIPLY', row_id, 12.9898), 0.70)), 1.73)
        x_u_v = m('ADD', x_raw_u, row_shift_v)
        x_mon = m('ADD', x_u_v,
                  m('ADD', m('MULTIPLY', m('SINE', m('ADD', m('MULTIPLY', x_u_v, 1.29), m('MULTIPLY', row_id, 2.17))), 0.22),
                    m('MULTIPLY', m('SINE', m('SUBTRACT', m('MULTIPLY', x_u_v, 2.47), m('MULTIPLY', row_id, 3.41))), 0.11)))
        x_cell = m('ADD', _mix_f(g, gi['Vary Courses'], x_std, x_mon), m('DIVIDE', warp_x, w_safe))
        col_id = m('FLOOR', x_cell)
        fx = m('SUBTRACT', x_cell, col_id)

        # 3. Mortar joints computed directly from `(fx, fy)` of THIS EXACT stone cell `(col_id, row_id)`!
        # Every boundary where `(col_id, row_id)` changes lies at `dx_m == 0` or `dy_m == 0` (dead centre of a joint!).
        j_var = g.node('ShaderNodeTexNoise', {
            'Vector': p, 'Scale': 5.2, 'Detail': 3.0, 'Roughness': 0.52,
        }).outputs['Factor']
        uneven_mortar = m('MULTIPLY', gi['Mortar'], m('MULTIPLY_ADD', j_var, 0.48, 0.78))
        dx_m = m('MULTIPLY', m('MINIMUM', fx, m('SUBTRACT', 1.0, fx)), w_safe)
        dy_m = m('MULTIPLY', m('MINIMUM', fy, m('SUBTRACT', 1.0, fy)), h_safe)
        d_joint = m('MINIMUM', dx_m, dy_m)
        half_m = m('MULTIPLY', uneven_mortar, 0.5)
        soft_m = m('MAXIMUM', 0.0004, m('MULTIPLY', half_m, m('ADD', gi['Mortar Smooth'], 0.15)))
        in_block = _ramp(g, d_joint, half_m, m('ADD', half_m, soft_m))
        in_mortar = m('SUBTRACT', 1.0, in_block)

        # Narrow edge probe strictly gated by `break_spot` (~12%) so only occasional corners/edges are broken!
        b_arris = _ramp(g, d_joint, m('ADD', half_m, 0.0075), half_m)

        # True 2D per-stone hash on the EXACT `(col_id, row_id)` of the joints (zero mid-stone tone splits!).
        wn_stone = g.node('ShaderNodeTexWhiteNoise', {
            'Vector': g.xyz(col_id, row_id, 0.0),
        }, noise_dimensions='2D').outputs['Color']
        stone_id, stone_stain_r, stone_warm_r = g.split(wn_stone)
        brick_col = v('SCALE', _mix_c(g, stone_id, gi['Alt Color'], gi['Base Color']),
                      m('MULTIPLY_ADD', stone_id, 0.22, 0.89))

        # Restrained, mean-neutral per-stone mineral warmth/coolness shift + flat-plane level step.
        stone_warm = _mix_v(g, stone_warm_r, (0.97, 0.985, 1.025), (1.03, 1.015, 0.975))
        stone_lvl = m('MULTIPLY', gi['Level Step'], m('SUBTRACT', stone_id, 0.50))

        # Sparse isolated edge chips (ONLY where break_spot & fine fracture noise overlap — 86% of edges stay crisp!).
        chip_n = g.node('ShaderNodeTexNoise', {
            'Vector': p, 'Scale': 38.0, 'Detail': 5.5, 'Roughness': 0.72,
        }).outputs['Factor']
        arris_chip = m('MULTIPLY', m('MULTIPLY', use_bond, in_block),
                       m('MULTIPLY', break_spot,
                         m('MULTIPLY', _ramp(g, b_arris, 0.08, 0.78), _ramp(g, chip_n, 0.40, 0.72))))

        # Barely-visible mason's hand-dressing tool marks (~8 mm strokes, subtle ghost when Tool Marks ~ 0.08).
        chisel_dir = m('SUBTRACT', m('MULTIPLY', m('GREATER_THAN', stone_id, 0.48), 2.0), 1.0)
        chisel_u = m('ADD', m('MULTIPLY', px_raw, 0.78), m('MULTIPLY', py_raw, m('MULTIPLY', chisel_dir, 0.62)))
        chisel_v = m('SUBTRACT', m('MULTIPLY', py_raw, 0.78), m('MULTIPLY', px_raw, m('MULTIPLY', chisel_dir, 0.62)))
        chisel_phase = m('ADD', m('MULTIPLY', chisel_u, math.tau / 0.0082), m('MULTIPLY', stone_id, 17.0))
        chisel_stroke = m('MULTIPLY_ADD', m('SINE', chisel_phase), 0.5, 0.5)
        chisel_gate = _ramp(g, g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(m('MULTIPLY', chisel_u, 11.0), m('MULTIPLY', chisel_v, 28.0), m('MULTIPLY', stone_id, 5.0)),
            'Scale': 1.4, 'Detail': 3.5, 'Roughness': 0.60,
        }).outputs['Factor'], 0.42, 0.80)
        tool_relief = m('MULTIPLY', gi['Tool Marks'],
                        m('MULTIPLY', in_block, m('MULTIPLY', chisel_gate, m('SUBTRACT', chisel_stroke, 0.5))))

        # Rich rough & weathered stone face relief + natural dark mineral/soot blotch staining ON THE FACE!
        # Offset face-texture coordinates independently per stone so rough pockets & stains break cleanly at every joint.
        face_p = v('ADD', p, g.xyz(m('MULTIPLY', stone_id, 7.3), m('MULTIPLY', stone_stain_r, 5.9), m('MULTIPLY', stone_warm_r, 9.1)))
        macro = g.node('ShaderNodeTexNoise', {
            'Vector': face_p, 'Scale': 5.2, 'Detail': 5.5, 'Roughness': 0.72,
        }).outputs['Factor']
        blotch = _ramp(g, g.node('ShaderNodeTexNoise', {
            'Vector': face_p, 'Scale': 9.5, 'Detail': 7.0, 'Roughness': 0.78, 'Distortion': 0.36,
        }).outputs['Factor'], 0.36, 0.68)
        crag_face = g.node('ShaderNodeTexNoise', {
            'Vector': face_p, 'Scale': 20.0, 'Detail': 8.0, 'Roughness': 0.82,
        }).outputs['Factor']
        grain = g.node('ShaderNodeTexNoise', {
            'Vector': face_p, 'Scale': gi['Chip Grain'], 'Detail': 8.0, 'Roughness': 0.82,
        }).outputs['Factor']
        fine_grit = g.node('ShaderNodeTexNoise', {
            'Vector': face_p, 'Scale': 125.0, 'Detail': 6.0, 'Roughness': 0.82,
        }).outputs['Factor']
        # Crisp pitted erosion cavities scattered across rough dressed limestone faces (matching medieval blocks).
        pits = _ramp(g, g.node('ShaderNodeTexNoise', {
            'Vector': face_p, 'Scale': 38.0, 'Detail': 6.5, 'Roughness': 0.78,
        }).outputs['Factor'], 0.50, 0.71)
        # Calm, natural per-stone weathered blotching (spread reduced by ~1/3 so no abrupt dark blocks!).
        stone_stain_w = _ramp(g, stone_stain_r, 0.10, 0.85, 0.28, 0.72)
        face_stain = m('MULTIPLY', blotch, stone_stain_w)

        block_shade = m('SUBTRACT',
                        m('ADD', m('MULTIPLY_ADD', macro, 0.24, 1.045),
                          m('ADD', m('MULTIPLY', m('SUBTRACT', crag_face, 0.5), 0.56),
                            m('ADD', m('MULTIPLY', m('SUBTRACT', grain, 0.5), 0.54),
                              m('ADD', m('MULTIPLY', m('SUBTRACT', fine_grit, 0.5), 0.30),
                                m('MULTIPLY', tool_relief, 0.05))))),
                        m('ADD', m('MULTIPLY', pits, 0.48),
                          m('ADD', m('MULTIPLY', face_stain, 0.34), m('MULTIPLY', arris_chip, 0.28))))
        mortar_shade = m('MULTIPLY_ADD', fine_grit, 0.24, m('MULTIPLY_ADD', grain, 0.22, 0.77))

        col = _mix_c(g, in_mortar,
                     v('MULTIPLY', brick_col, v('SCALE', stone_warm, m('MAXIMUM', 0.16, block_shade))),
                     v('SCALE', gi['Mortar Color'], mortar_shade))

        # Switchable vertical architectural rainwater runoff stains.
        stain = _water_stain_mask(g, m, v, p, gi['WorldNormal'], gi['Water Stains'])
        stain_tint = v('MULTIPLY', col, (0.28, 0.27, 0.24))
        col = _mix_c(g, stain, col, stain_tint)

        r_block = m('ADD', gi['Roughness'],
                    m('ADD', m('MULTIPLY', m('SUBTRACT', 0.5, macro), 0.08),
                      m('ADD', m('MULTIPLY', pits, 0.06), m('MULTIPLY', stain, -0.10))))
        rough = _clamp01(g, _mix_f(g, in_mortar, r_block, gi['Mortar Roughness']))
        coat = m('MULTIPLY', gi['Coat'], in_block)

        # Height: nearly flat block plane with rich craggy face relief & pitted cavities, shallow narrow mortar, sparse edge nicks!
        h_block = m('SUBTRACT',
                    m('ADD', m('ADD', 0.68, m('MULTIPLY', stone_lvl, 0.20)),
                      m('ADD', m('MULTIPLY', m('SUBTRACT', crag_face, 0.5), 0.92),
                        m('ADD', m('MULTIPLY', m('SUBTRACT', grain, 0.5), 0.78),
                          m('ADD', m('MULTIPLY', m('SUBTRACT', fine_grit, 0.5), 0.42),
                            m('MULTIPLY', tool_relief, 0.06))))),
                    m('ADD', m('MULTIPLY', pits, 0.96),
                      m('ADD', m('MULTIPLY', face_stain, 0.42), m('MULTIPLY', arris_chip, 0.62))))
        h_mortar = m('MULTIPLY_ADD', fine_grit, 0.16, m('MULTIPLY_ADD', grain, 0.16, 0.26))
        nrm = _bump(g, _mix_f(g, in_mortar, h_block, h_mortar), distance=gi['Bump Depth'],
                    strength=0.92, filter_width=1.12)

        g.node('NodeGroupOutput', {
            'Base Color': col, 'Roughness': rough, 'Coat Weight': coat,
            'Normal': nrm, 'Joint Mask': in_mortar, 'Stone Tone': stone_id,
        })

    return _group('NE_Masonry', build)


def _grp_stone():
    """Natural 3D stone (soft broad wavy sedimentary sandstone with sparse hollows & close-only fine sand grain;
    riven slate, chalkboard, and rain-drenched flagstone street with mirror puddles)."""
    def build(tree):
        _sock_in(tree, 'Base Color', 'NodeSocketColor', (0.14, 0.12, 0.10, 1.0))
        _sock_in(tree, 'Roughness', 'NodeSocketFloat', 0.88)
        _sock_in(tree, 'RandPos', 'NodeSocketVector')
        _sock_in(tree, 'WorldNormal', 'NodeSocketVector')
        _sock_in(tree, 'Close', 'NodeSocketFloat', 1.0)
        _sock_in(tree, 'Strata', 'NodeSocketFloat', 0.45)
        _sock_in(tree, 'Strata Scale', 'NodeSocketFloat', 22.0)
        _sock_in(tree, 'Chalk', 'NodeSocketFloat', 0.0)
        _sock_in(tree, 'Puddles', 'NodeSocketFloat', 0.0)
        _sock_in(tree, 'Flagstone', 'NodeSocketFloat', 0.0)
        _sock_in(tree, 'Wetness', 'NodeSocketFloat', 0.0)
        _sock_in(tree, 'Bump Strength', 'NodeSocketFloat', 0.24)
        _sock_in(tree, 'Tool Marks', 'NodeSocketFloat', 0.0)
        _sock_in(tree, 'Weathering', 'NodeSocketFloat', 0.0)
        _sock_in(tree, 'Water Stains', 'NodeSocketFloat', 0.0)
        _sock_out(tree, 'Base Color', 'NodeSocketColor')
        _sock_out(tree, 'Roughness', 'NodeSocketFloat')
        _sock_out(tree, 'Coat Weight', 'NodeSocketFloat')
        _sock_out(tree, 'Coat Roughness', 'NodeSocketFloat')
        _sock_out(tree, 'Normal', 'NodeSocketVector')

        g = Graph(tree)
        m, v = g.math, g.vec
        gi = g.node('NodeGroupInput').outputs

        p = gi['RandPos']
        px, py, pz = g.split(p)
        weath = gi['Weathering']
        is_sand = _ramp(g, weath, 0.05, 0.25)

        # Broad, soft, gently wavy sedimentary strata (3x longer wavelength & calm stepped ledges when Weathering > 0).
        warp = g.node('ShaderNodeTexNoise', {
            'Vector': p, 'Scale': _mix_f(g, is_sand, 2.2, 1.65), 'Detail': 3.2, 'Roughness': 0.50,
        }).outputs['Factor']
        strata_p = g.xyz(m('MULTIPLY', px, 0.30), m('MULTIPLY', py, 0.30),
                         m('ADD', pz, m('MULTIPLY', warp, _mix_f(g, is_sand, 0.08, 0.18))))
        strata_rough = g.node('ShaderNodeTexNoise', {
            'Vector': strata_p, 'Scale': gi['Strata Scale'], 'Detail': 5.0, 'Roughness': 0.62,
        }).outputs['Factor']
        strata_soft = g.node('ShaderNodeTexNoise', {
            'Vector': strata_p, 'Scale': gi['Strata Scale'], 'Detail': 4.0, 'Roughness': 0.50,
        }).outputs['Factor']
        strata = _mix_f(g, is_sand, strata_rough, strata_soft)
        # Soft wavy sedimentary bands + gentle cleaved sandstone shelf terraces (broad flat faces with crisp soft ledges).
        strata_band = _ramp(g, strata, 0.28, 0.72)
        shelf_n = g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(m('MULTIPLY', px, 0.55), m('MULTIPLY', py, 0.55),
                            m('ADD', m('MULTIPLY', pz, 1.55), m('MULTIPLY', warp, 0.22))),
            'Scale': 4.8, 'Detail': 4.8, 'Roughness': 0.58,
        }).outputs['Factor']
        sand_shelf = m('MULTIPLY', is_sand, _ramp(g, shelf_n, 0.46, 0.55))

        # Broad warm/cool mineral clouds + reading-distance quartz sand grain on sandstone.
        mineral_broad = g.node('ShaderNodeTexNoise', {
            'Vector': p, 'Scale': 5.8, 'Detail': 4.5, 'Roughness': 0.58,
        }).outputs['Factor']
        mineral_slate = g.node('ShaderNodeTexNoise', {
            'Vector': p, 'Scale': 16.0, 'Detail': 5.5, 'Roughness': 0.64,
        }).outputs['Factor']
        mineral = _mix_f(g, is_sand, mineral_slate, mineral_broad)

        # Two-scale sandstone sand grain: contrast-stretched coarse sand clusters (32) + crisp quartz grit (76)
        # plus fine sandy pin-pits (85) so mineral tooth reads unmistakably at reading distance (0.5-3.5 m).
        sand_med_raw = g.node('ShaderNodeTexNoise', {
            'Vector': p, 'Scale': 32.0, 'Detail': 7.0, 'Roughness': 0.82,
        }).outputs['Factor']
        sand_med = _ramp(g, sand_med_raw, 0.28, 0.72, 0.0, 1.0, smooth=False)
        micro_grit_raw = g.node('ShaderNodeTexNoise', {
            'Vector': p, 'Scale': _mix_f(g, is_sand, 74.0, 76.0), 'Detail': 7.5, 'Roughness': 0.85,
        }).outputs['Factor']
        micro_grit = _mix_f(g, is_sand, micro_grit_raw, _ramp(g, micro_grit_raw, 0.28, 0.72, 0.0, 1.0, smooth=False))
        # Keep reading-distance sand grain clearly visible across the room while gently softening far away.
        grain_vis = _mix_f(g, is_sand, 1.0, _ramp(g, gi['Close'], 0.0, 1.0, 0.65, 1.0, smooth=False))
        speck = g.node('ShaderNodeTexVoronoi', {
            'Vector': p, 'Scale': _mix_f(g, is_sand, 95.0, 88.0), 'Randomness': 0.92,
        }, feature='F1').outputs['Distance']
        pit = m('MULTIPLY', _ramp(g, speck, _mix_f(g, is_sand, 0.14, 0.24), 0.03),
                _mix_f(g, is_sand, 1.0, m('MULTIPLY', grain_vis, 0.85)))

        # Few sparse cleaved hollows & rare wavy bedding seams (NOT dense cork/bark corrugations!).
        spall = m('MULTIPLY', weath, _ramp(g, g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(m('MULTIPLY', px, 0.65), m('MULTIPLY', py, 0.65), m('MULTIPLY', pz, 1.25)),
            'Scale': 3.8, 'Detail': 4.2, 'Roughness': 0.58, 'Distortion': 0.26,
        }).outputs['Factor'], 0.64, 0.80))
        # Sparse undulating horizontal sedimentary bedding seam (long wavelength, few deep places!).
        bed_gate = _ramp(g, g.node('ShaderNodeTexNoise', {
            'Vector': p, 'Scale': 2.2, 'Detail': 3.0, 'Roughness': 0.52,
        }).outputs['Factor'], 0.54, 0.76)
        bed_cr_n = g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(m('MULTIPLY', px, 0.32), m('MULTIPLY', py, 0.32), m('ADD', m('MULTIPLY', pz, 1.35), m('MULTIPLY', warp, 0.18))),
            'Scale': 4.6, 'Detail': 3.5, 'Roughness': 0.52,
        }).outputs['Factor']
        bed_crack = m('MULTIPLY', m('MULTIPLY', weath, bed_gate),
                      _ramp(g, m('ABSOLUTE', m('SUBTRACT', m('MULTIPLY', bed_cr_n, 2.0), 1.0)), 0.064, 0.010))
        # Broken chipped arrises along convex stone corners (irregular bursts of spalled stone, never CAD-smooth edges!).
        geom = g.node('ShaderNodeNewGeometry').outputs
        in_ao = g.node('ShaderNodeAmbientOcclusion', {'Distance': 0.036},
                       samples=8, inside=True, only_local=True).outputs['AO']
        edge_zone = _clamp01(g, m('MAXIMUM', _ramp(g, in_ao, 0.96, 0.66),
                                  _ramp(g, geom['Pointiness'], 0.503, 0.550)))
        chip_gate = _ramp(g, g.node('ShaderNodeTexNoise', {
            'Vector': p, 'Scale': 9.5, 'Detail': 4.0, 'Roughness': 0.62,
        }).outputs['Factor'], 0.30, 0.64)
        chip_fract = g.node('ShaderNodeTexNoise', {
            'Vector': p, 'Scale': 34.0, 'Detail': 6.0, 'Roughness': 0.78,
        }).outputs['Factor']
        arris_break = m('MULTIPLY', m('MULTIPLY', weath, edge_zone),
                        m('MULTIPLY', chip_gate, _ramp(g, chip_fract, 0.20, 0.74)))
        worn_edge = m('MULTIPLY', m('MULTIPLY', weath, edge_zone),
                      m('SUBTRACT', 1.0, m('MULTIPLY', arris_break, 0.85)))

        # Optional chisel marks (strictly 0 on sandstone; only active if explicitly dialled > 0).
        d_u = m('ADD', m('MULTIPLY', m('ADD', px, py), 0.64), m('MULTIPLY', pz, 0.76))
        d_v = m('SUBTRACT', m('MULTIPLY', pz, 0.64), m('MULTIPLY', m('ADD', px, py), 0.76))
        drove_s = m('MULTIPLY_ADD', m('SINE', m('MULTIPLY', d_u, math.tau / 0.0078)), 0.5, 0.5)
        drove_g = _ramp(g, g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(m('MULTIPLY', d_u, 9.0), m('MULTIPLY', d_v, 24.0), 0.0),
            'Scale': 1.4, 'Detail': 3.5, 'Roughness': 0.58,
        }).outputs['Factor'], 0.26, 0.68)
        tool_sand = m('MULTIPLY', gi['Tool Marks'],
                      m('MULTIPLY', m('SUBTRACT', 1.0, spall), m('MULTIPLY', drove_g, m('SUBTRACT', drove_s, 0.5))))

        # Optional hand-laid flagstone / granite-sett paving (`Flagstone > 0`, e.g. wetSlate streets — ACCEPTED!).
        has_flag = _ramp(g, gi['Flagstone'], 0.05, 0.25)
        j_warp = m('SUBTRACT', g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(px, py, 0.0), 'Scale': 9.5, 'Detail': 4.0, 'Roughness': 0.62,
        }).outputs['Factor'], 0.5)
        fp = g.xyz(m('ADD', px, m('MULTIPLY', j_warp, 0.022)),
                   m('ADD', py, m('MULTIPLY', j_warp, 0.022)), 0.0)
        brick = g.node('ShaderNodeTexBrick', {
            'Vector': fp, 'Scale': 1.0, 'Mortar Size': 0.009, 'Mortar Smooth': 0.32,
            'Brick Width': 0.42, 'Row Height': 0.28,
            'Color1': (0.34, 0.34, 0.34, 1.0), 'Color2': (0.66, 0.66, 0.66, 1.0),
            'Mortar': (0.0, 0.0, 0.0, 1.0),
        }, offset=0.5, offset_frequency=2, squash=1.0, squash_frequency=2)
        joint_raw = brick.outputs['Factor']
        slab_id = g.split(brick.outputs['Color'])[0]
        slab_tone = _mix_f(g, has_flag, 1.0, m('MULTIPLY_ADD', slab_id, 0.54, 0.73))
        slab_elev = m('MULTIPLY', has_flag, m('SUBTRACT', slab_id, 0.50))
        joint = m('MULTIPLY', has_flag, joint_raw)
        edge_bevel = m('MULTIPLY', has_flag, _ramp(g, joint_raw, 0.02, 0.52))
        riven = g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(m('MULTIPLY', px, 1.3), m('MULTIPLY', py, 0.85), pz),
            'Scale': 11.5, 'Detail': 4.5, 'Roughness': 0.64, 'Distortion': 0.22,
        }).outputs['Factor']

        # Mean-neutral sedimentary strata tint around engine Base Color (Pale Buff lives in presets!).
        strata_tint = _mix_v(g, m('MULTIPLY', is_sand, strata_band), (0.975, 0.988, 1.022), (1.025, 1.012, 0.978))
        sand_grain_tone = m('MULTIPLY', m('MULTIPLY', is_sand, grain_vis),
                            m('ADD', m('MULTIPLY', m('SUBTRACT', sand_med, 0.5), 0.34),
                              m('MULTIPLY', m('SUBTRACT', micro_grit, 0.5), 0.36)))
        tone_comp = _mix_f(g, is_sand, 1.022, 1.068)
        tone = m('SUBTRACT',
                 m('ADD', tone_comp,
                   m('ADD', m('MULTIPLY', m('SUBTRACT', strata, 0.5), m('MULTIPLY', gi['Strata'], 0.40)),
                     m('ADD', m('MULTIPLY', m('SUBTRACT', sand_shelf, 0.5), 0.10),
                       m('ADD', m('MULTIPLY', m('SUBTRACT', mineral, 0.5), _mix_f(g, is_sand, 0.48, 0.24)),
                         m('ADD', sand_grain_tone,
                           m('ADD', m('MULTIPLY', tool_sand, 0.25), m('MULTIPLY', worn_edge, 0.07))))))),
                 m('ADD', m('MULTIPLY', pit, _mix_f(g, is_sand, 0.26, 0.34)),
                   m('ADD', m('MULTIPLY', spall, 0.26),
                     m('ADD', m('MULTIPLY', bed_crack, 0.34), m('MULTIPLY', arris_break, 0.44)))))
        col = v('MULTIPLY', gi['Base Color'], v('SCALE', strata_tint, m('MAXIMUM', 0.14, m('MULTIPLY', tone, slab_tone))))

        # Damp dark silt/mortar inside recessed paving joints.
        col = _mix_c(g, joint, col, v('SCALE', gi['Base Color'], 0.30))

        # Switchable vertical water stains!
        stain = _water_stain_mask(g, m, v, p, gi['WorldNormal'], gi['Water Stains'])
        col = _mix_c(g, stain, col, v('MULTIPLY', col, (0.28, 0.26, 0.22)))

        # Optional chalky wipe clouds (slateBoard).
        chalk_n = g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(m('MULTIPLY', px, 1.4), m('MULTIPLY', py, 0.8), pz),
            'Scale': 3.2, 'Detail': 4.0, 'Roughness': 0.55, 'Distortion': 0.45,
        }).outputs['Factor']
        chalk_mask = m('MULTIPLY', gi['Chalk'], _ramp(g, chalk_n, 0.42, 0.82))
        col = _mix_c(g, m('MULTIPLY', chalk_mask, 0.28), col, (0.42, 0.44, 0.43, 1.0))

        # Topographic rainwater puddles pooling strictly in LOW depressions & damp joints!
        up = _ramp(g, g.split(gi['WorldNormal'])[2], 0.55, 0.86)
        wet_eff = _clamp01(g, m('DIVIDE', gi['Wetness'], 100.0))
        low_a = g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(px, py, 0.0), 'Scale': 0.65, 'Detail': 3.5, 'Roughness': 0.52,
        }).outputs['Factor']
        low_b = g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(px, py, 0.0), 'Scale': 2.1, 'Detail': 3.5, 'Roughness': 0.56,
        }).outputs['Factor']
        elev = m('SUBTRACT',
                 m('ADD', m('MULTIPLY', low_a, 0.72), m('ADD', m('MULTIPLY', low_b, 0.28), m('MULTIPLY', slab_elev, 0.26))),
                 m('MULTIPLY', joint, 0.16))
        water_lvl = m('MULTIPLY', gi['Puddles'], m('MULTIPLY_ADD', wet_eff, 0.44, 0.24))
        depth = m('SUBTRACT', water_lvl, elev)
        puddle = m('MULTIPLY', up, _ramp(g, depth, 0.0, 0.036))
        damp_rim = m('MULTIPLY', up, _ramp(g, depth, -0.14, 0.015))
        damp_stone = _clamp01(g, m('MAXIMUM', damp_rim, m('MULTIPLY', gi['Puddles'], m('MULTIPLY_ADD', wet_eff, 0.65, 0.20))))
        damp_joint = m('MULTIPLY', joint, _clamp01(g, m('MAXIMUM', damp_stone, wet_eff)))

        col = v('SCALE', col, m('SUBTRACT', 1.0, m('MULTIPLY', damp_stone, 0.34)))
        col = v('SCALE', col, m('SUBTRACT', 1.0, m('MULTIPLY', puddle, 0.38)))

        r_dry_raw = m('ADD', gi['Roughness'],
                      m('ADD', m('MULTIPLY', m('SUBTRACT', 0.5, mineral), _mix_f(g, is_sand, 0.12, 0.04)),
                        m('ADD', m('MULTIPLY', m('SUBTRACT', 0.5, micro_grit), m('MULTIPLY', grain_vis, _mix_f(g, is_sand, 0.08, 0.03))),
                          m('MULTIPLY', stain, -0.09))))
        # Dry sandstone stays completely matte (>= 0.94 unless rain-stained).
        r_sand_floor = _ramp(g, stain, 0.0, 0.65, 0.94, 0.84, smooth=False)
        r_dry = _mix_f(g, is_sand, r_dry_raw, m('MAXIMUM', r_dry_raw, r_sand_floor))
        r_damp_stone = m('ADD', 0.14, m('MULTIPLY', micro_grit, 0.16))
        rough = _mix_f(g, damp_stone, r_dry, r_damp_stone)
        rough = _mix_f(g, damp_joint, rough, 0.08)
        rough = _mix_f(g, puddle, rough, 0.016)

        coat = _clamp01(g, m('MAXIMUM', m('MULTIPLY', damp_stone, 0.76),
                             m('MAXIMUM', m('MULTIPLY', damp_joint, 0.88), m('MULTIPLY', puddle, 1.0))))
        coat_r = _mix_f(g, damp_stone, 0.16, 0.05)
        coat_r = _mix_f(g, puddle, coat_r, 0.014)

        # Broad soft wavy sandstone shelves, crisp reading-distance quartz sand grain, and broken chipped arrises!
        riven_w = _mix_f(g, is_sand, m('MULTIPLY_ADD', has_flag, 0.55, 0.18), 0.02)
        grit_h_w = _mix_f(g, is_sand, 0.34, m('MULTIPLY', grain_vis, 1.05))
        med_h_w = m('MULTIPLY', is_sand, m('MULTIPLY', grain_vis, 0.86))
        h_stone = m('SUBTRACT',
                    m('ADD', m('MULTIPLY', strata, m('MULTIPLY', gi['Strata'], 0.55)),
                      m('ADD', m('MULTIPLY', sand_shelf, 0.60),
                        m('ADD', m('MULTIPLY', riven, riven_w),
                          m('ADD', m('MULTIPLY', mineral, 0.36),
                            m('ADD', m('MULTIPLY', sand_med, med_h_w),
                              m('ADD', m('MULTIPLY', micro_grit, grit_h_w),
                                m('ADD', m('MULTIPLY', slab_elev, 0.50), m('MULTIPLY', tool_sand, 0.35)))))))),
                    m('ADD', m('MULTIPLY', pit, _mix_f(g, is_sand, 0.30, 0.82)),
                      m('ADD', m('MULTIPLY', spall, 0.65),
                        m('ADD', m('MULTIPLY', bed_crack, 0.62),
                          m('ADD', m('MULTIPLY', arris_break, 2.65),
                            m('ADD', m('MULTIPLY', joint, 0.95), m('MULTIPLY', edge_bevel, 0.26)))))))
        ripple = g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(px, py, 0.0), 'Scale': 24.0, 'Detail': 2.0, 'Roughness': 0.45,
        }).outputs['Factor']
        h_final = _mix_f(g, puddle, h_stone, m('MULTIPLY', ripple, 0.018))
        b_str = _mix_f(g, puddle, gi['Bump Strength'], 0.025)
        b_dist = _mix_f(g, is_sand, 0.0065, 0.0085)
        nrm = _bump(g, h_final, distance=b_dist, strength=b_str, filter_width=_mix_f(g, is_sand, 1.30, 1.05))

        g.node('NodeGroupOutput', {
            'Base Color': col, 'Roughness': rough, 'Coat Weight': coat,
            'Coat Roughness': coat_r, 'Normal': nrm,
        })

    return _group('NE_Stone', build)


def _grp_marble():
    """Honed veined marble: 3D domain-warped flowing calcite veins with zero tiling."""
    def build(tree):
        _sock_in(tree, 'Base Color', 'NodeSocketColor', (0.68, 0.65, 0.60, 1.0))
        _sock_in(tree, 'Vein Color', 'NodeSocketColor', (0.14, 0.14, 0.14, 1.0))
        _sock_in(tree, 'Roughness', 'NodeSocketFloat', 0.30)
        _sock_in(tree, 'RandPos', 'NodeSocketVector')
        _sock_in(tree, 'Vein Strength', 'NodeSocketFloat', 0.62)
        _sock_out(tree, 'Base Color', 'NodeSocketColor')
        _sock_out(tree, 'Roughness', 'NodeSocketFloat')
        _sock_out(tree, 'Coat Weight', 'NodeSocketFloat')
        _sock_out(tree, 'Normal', 'NodeSocketVector')

        g = Graph(tree)
        m, v = g.math, g.vec
        gi = g.node('NodeGroupInput').outputs

        p = gi['RandPos']
        px, py, pz = g.split(p)
        w1 = g.node('ShaderNodeTexNoise', {'Vector': p, 'Scale': 1.7, 'Detail': 5.0, 'Roughness': 0.58}).outputs['Factor']
        w2 = g.node('ShaderNodeTexNoise', {'Vector': p, 'Scale': 6.2, 'Detail': 4.0, 'Roughness': 0.55}).outputs['Factor']
        veil = _ramp(g, g.node('ShaderNodeTexNoise', {'Vector': p, 'Scale': 2.4, 'Detail': 3.0}).outputs['Factor'], 0.32, 0.72)

        phase1 = m('ADD', m('ADD', m('MULTIPLY', px, 2.0), m('ADD', m('MULTIPLY', py, 3.3), m('MULTIPLY', pz, 1.5))),
                   m('ADD', m('MULTIPLY', w1, 5.6), m('MULTIPLY', w2, 1.7)))
        v_main = m('MULTIPLY', veil, _ramp(g, m('ABSOLUTE', m('SINE', phase1)), 0.16, 0.0))

        phase2 = m('SUBTRACT', m('ADD', m('MULTIPLY', px, 4.4), m('SUBTRACT', m('MULTIPLY', pz, 3.1), m('MULTIPLY', py, 2.3))),
                   m('ADD', m('MULTIPLY', w1, 4.4), m('MULTIPLY', w2, 1.3)))
        v_fine = _ramp(g, m('ABSOLUTE', m('SINE', phase2)), 0.06, 0.0)

        vein = _clamp01(g, m('MULTIPLY', gi['Vein Strength'], m('ADD', v_main, m('MULTIPLY', v_fine, 0.42))))
        cloud = m('MULTIPLY_ADD', w2, 0.08, 0.978)
        col = _mix_c(g, vein, v('SCALE', gi['Base Color'], cloud), gi['Vein Color'])
        rough = m('ADD', gi['Roughness'], m('MULTIPLY', vein, 0.09))
        nrm = _bump(g, m('SUBTRACT', m('MULTIPLY', w2, 0.25), m('MULTIPLY', vein, 0.35)),
                    distance=0.0008, strength=0.06, filter_width=1.5)
        g.node('NodeGroupOutput', {'Base Color': col, 'Roughness': rough, 'Coat Weight': 0.32, 'Normal': nrm})

    return _group('NE_Marble', build)


def _grp_terrazzo():
    """Venetian terrazzo: multi-scale angular mineral chips ground flush in honed cement."""
    def build(tree):
        _sock_in(tree, 'Base Color', 'NodeSocketColor', (0.045, 0.038, 0.032, 1.0))
        _sock_in(tree, 'Roughness', 'NodeSocketFloat', 0.48)
        _sock_in(tree, 'Planar', 'NodeSocketVector')
        _sock_in(tree, 'RandPos', 'NodeSocketVector')
        _sock_in(tree, 'Close', 'NodeSocketFloat', 1.0)
        _sock_in(tree, 'Slab Size', 'NodeSocketFloat', 0.600)
        _sock_in(tree, 'Chip Scale A', 'NodeSocketFloat', 110.0)
        _sock_in(tree, 'Chip Scale B', 'NodeSocketFloat', 235.0)
        _sock_out(tree, 'Base Color', 'NodeSocketColor')
        _sock_out(tree, 'Roughness', 'NodeSocketFloat')
        _sock_out(tree, 'Coat Weight', 'NodeSocketFloat')
        _sock_out(tree, 'Normal', 'NodeSocketVector')

        g = Graph(tree)
        m, v = g.math, g.vec
        gi = g.node('NodeGroupInput').outputs

        # Two scales of sparse angular honed Venetian stone aggregate chips (~10 mm and ~5 mm).
        # Fade sub-pixel 5 mm chips smoothly with camera distance so room shots never shimmer.
        v_a = g.node('ShaderNodeTexVoronoi', {'Vector': gi['RandPos'], 'Scale': gi['Chip Scale A'], 'Randomness': 0.92})
        v_b = g.node('ShaderNodeTexVoronoi', {'Vector': gi['RandPos'], 'Scale': gi['Chip Scale B'], 'Randomness': 0.92})
        # Sparsity gate so only ~35% of Voronoi cells become exposed aggregate chips inside calm cement.
        gate_a = _ramp(g, g.split(v_a.outputs['Color'])[1], 0.56, 0.62)
        gate_b = _ramp(g, g.split(v_b.outputs['Color'])[1], 0.62, 0.68)
        vis_a = m('MULTIPLY_ADD', gi['Close'], 0.68, 0.32)
        mask_a = m('MULTIPLY', m('MULTIPLY', gate_a, vis_a), _ramp(g, v_a.outputs['Distance'], 0.32, 0.21))
        mask_b = m('MULTIPLY', m('MULTIPLY', gate_b, gi['Close']), _ramp(g, v_b.outputs['Distance'], 0.26, 0.19))

        # Aggregate stone chips scaled relative to Base Color so dark or light terrazzo preserves its engine mean.
        id_a = g.split(v_a.outputs['Color'])[0]
        bc = gi['Base Color']
        chip_a = _mix_c(g, _ramp(g, id_a, 0.28, 0.38),
                        v('MULTIPLY', bc, (1.52, 1.50, 1.46)),
                        _mix_c(g, _ramp(g, id_a, 0.60, 0.70),
                               v('MULTIPLY', bc, (1.16, 1.08, 1.00)),
                               v('MULTIPLY', bc, (0.50, 0.50, 0.50))))
        id_b = g.split(v_b.outputs['Color'])[0]
        chip_b = _mix_c(g, _ramp(g, id_b, 0.45, 0.55),
                        v('MULTIPLY', bc, (1.30, 1.28, 1.24)),
                        v('MULTIPLY', bc, (0.72, 0.68, 0.64)))

        # Subtle slab divider grid (0.6 m architectural grout joints).
        grid = g.node('ShaderNodeTexBrick', {
            'Vector': gi['Planar'], 'Scale': 1.0, 'Mortar Size': 0.0028, 'Mortar Smooth': 0.2,
            'Brick Width': gi['Slab Size'], 'Row Height': gi['Slab Size'],
        }, offset=0.0)
        # ShaderNodeTexBrick Factor = 1.0 in slab seam, 0.0 inside the honed slab.
        in_seam = grid.outputs['Factor']
        in_slab = m('SUBTRACT', 1.0, in_seam)

        cement = v('SCALE', bc, m('MULTIPLY_ADD', g.node('ShaderNodeTexNoise', {
            'Vector': gi['RandPos'], 'Scale': 12.0, 'Detail': 3.5,
        }).outputs['Factor'], 0.14, 0.93))
        col = _mix_c(g, mask_b, cement, chip_b)
        col = _mix_c(g, mask_a, col, chip_a)
        col = _mix_c(g, in_seam, col, v('SCALE', bc, 0.56))

        any_chip = m('MAXIMUM', mask_a, mask_b)
        rough = _mix_f(g, in_seam, _mix_f(g, any_chip, m('ADD', gi['Roughness'], 0.04), m('SUBTRACT', gi['Roughness'], 0.14)), 0.86)
        coat = m('MULTIPLY', in_slab, m('MULTIPLY_ADD', any_chip, 0.14, 0.12))
        nrm = _bump(g, m('SUBTRACT', m('MULTIPLY', any_chip, 0.08), m('MULTIPLY', in_seam, 0.50)),
                    distance=0.0010, strength=0.07, filter_width=1.55)
        g.node('NodeGroupOutput', {'Base Color': col, 'Roughness': rough, 'Coat Weight': coat, 'Normal': nrm})

    return _group('NE_Terrazzo', build)


def _grp_plaster():
    """Aged hand-trowelled lime wall plaster: broad float sweeps, mottled lime wash, fine sand tooth,
    delicate hairline crazing and switchable vertical water stains (zero clean plastic)."""
    def build(tree):
        _sock_in(tree, 'Base Color', 'NodeSocketColor', (0.12, 0.10, 0.085, 1.0))
        _sock_in(tree, 'Roughness', 'NodeSocketFloat', 0.94)
        _sock_in(tree, 'RandPos', 'NodeSocketVector')
        _sock_in(tree, 'WorldNormal', 'NodeSocketVector', (0.0, 1.0, 0.0))
        _sock_in(tree, 'Trowel Scale', 'NodeSocketFloat', 2.4)
        _sock_in(tree, 'Sand Scale', 'NodeSocketFloat', 86.0)
        _sock_in(tree, 'Craze', 'NodeSocketFloat', 0.42)
        _sock_in(tree, 'Water Stains', 'NodeSocketFloat', 0.0)
        _sock_out(tree, 'Base Color', 'NodeSocketColor')
        _sock_out(tree, 'Roughness', 'NodeSocketFloat')
        _sock_out(tree, 'Normal', 'NodeSocketVector')

        g = Graph(tree)
        m, v = g.math, g.vec
        gi = g.node('NodeGroupInput').outputs

        p = gi['RandPos']
        # Broad irregular lime-wash patches & plaster thickness undulations.
        wash = g.node('ShaderNodeTexNoise', {
            'Vector': p, 'Scale': 1.35, 'Detail': 4.5, 'Roughness': 0.60,
        }).outputs['Factor']
        trowel = g.node('ShaderNodeTexNoise', {
            'Vector': p, 'Scale': gi['Trowel Scale'], 'Detail': 4.5,
            'Roughness': 0.58, 'Distortion': 0.88,
        }).outputs['Factor']
        # Crisp subtle float-edge ridges where the plasterer lifted the trowel.
        trowel_ridge = _ramp(g, m('ABSOLUTE', m('SUBTRACT', m('MULTIPLY', trowel, 2.0), 1.0)), 0.075, 0.012)
        cloud = g.node('ShaderNodeTexNoise', {
            'Vector': p, 'Scale': 7.5, 'Detail': 4.5, 'Roughness': 0.62,
        }).outputs['Factor']
        sand = g.node('ShaderNodeTexNoise', {
            'Vector': p, 'Scale': gi['Sand Scale'], 'Detail': 5.0, 'Roughness': 0.68,
        }).outputs['Factor']
        pinhole = _ramp(g, g.node('ShaderNodeTexNoise', {
            'Vector': p, 'Scale': 140.0, 'Detail': 3.5, 'Roughness': 0.62,
        }).outputs['Factor'], 0.72, 0.90)

        # Delicate intermittent hairline plaster crazing (gated so cracks appear in aged patches, never uniform).
        cr_warp = g.node('ShaderNodeTexNoise', {'Vector': p, 'Scale': 6.5, 'Detail': 3.5}).outputs['Color']
        cr_p = v('ADD', p, v('SCALE', v('SUBTRACT', cr_warp, (0.5, 0.5, 0.5)), 0.08))
        cr_n = g.node('ShaderNodeTexNoise', {'Vector': cr_p, 'Scale': 9.0, 'Detail': 5.0, 'Roughness': 0.66}).outputs['Factor']
        cr_gate = _ramp(g, cloud, 0.44, 0.72)
        craze = m('MULTIPLY', gi['Craze'],
                  m('MULTIPLY', cr_gate, _ramp(g, m('ABSOLUTE', m('SUBTRACT', m('MULTIPLY', cr_n, 2.0), 1.0)), 0.032, 0.004)))

        # Mean-neutral aged lime-wash mottling around the engine Base Color.
        wash_tint = _mix_v(g, _ramp(g, wash, 0.24, 0.76), (0.92, 0.95, 1.03), (1.08, 1.05, 0.97))
        blotch = _ramp(g, cloud, 0.44, 0.76)
        mul = m('SUBTRACT',
                m('ADD', 1.11,
                  m('ADD', m('MULTIPLY', m('SUBTRACT', wash, 0.5), 0.54),
                    m('ADD', m('MULTIPLY', m('SUBTRACT', trowel, 0.5), 0.34),
                      m('ADD', m('MULTIPLY', m('SUBTRACT', cloud, 0.5), 0.38),
                        m('ADD', m('MULTIPLY', m('SUBTRACT', sand, 0.5), 0.26),
                          m('MULTIPLY', trowel_ridge, 0.05)))))),
                m('ADD', m('MULTIPLY', blotch, 0.28),
                  m('ADD', m('MULTIPLY', pinhole, 0.38), m('MULTIPLY', craze, 0.44))))
        col = v('MULTIPLY', gi['Base Color'], v('SCALE', wash_tint, m('MAXIMUM', 0.14, mul)))

        # Switchable vertical water stains!
        stain = _water_stain_mask(g, m, v, p, gi['WorldNormal'], gi['Water Stains'])
        col = _mix_c(g, stain, col, v('MULTIPLY', col, (0.28, 0.27, 0.24)))

        rough = _clamp01(g, m('ADD', gi['Roughness'],
                              m('ADD', m('MULTIPLY', m('SUBTRACT', 0.5, trowel), 0.08), m('MULTIPLY', stain, -0.10))))
        h = m('SUBTRACT',
              m('ADD', m('MULTIPLY', trowel, 0.46),
                m('ADD', m('MULTIPLY', trowel_ridge, 0.10),
                  m('ADD', m('MULTIPLY', cloud, 0.28), m('MULTIPLY', sand, 0.46)))),
              m('ADD', m('MULTIPLY', pinhole, 0.52), m('MULTIPLY', craze, 0.80)))
        nrm = _bump(g, h, distance=0.0052, strength=0.62, filter_width=1.30)
        g.node('NodeGroupOutput', {'Base Color': col, 'Roughness': rough, 'Normal': nrm})

    return _group('NE_Plaster', build)


def _grp_metal():
    """Brushed, turned, and sand-cast metals with air/crevice patina and hand-rubbed bright edges."""
    def build(tree):
        _sock_in(tree, 'Base Color', 'NodeSocketColor', (0.5, 0.44, 0.30, 1.0))
        _sock_in(tree, 'Tarnish Color', 'NodeSocketColor', (0.09, 0.075, 0.05, 1.0))
        _sock_in(tree, 'Roughness', 'NodeSocketFloat', 0.36)
        _sock_in(tree, 'Metallic', 'NodeSocketFloat', 0.88)
        _sock_in(tree, 'RandPos', 'NodeSocketVector')
        _sock_in(tree, 'Tarnish Amount', 'NodeSocketFloat', 0.40)
        _sock_in(tree, 'Patina Patch', 'NodeSocketFloat', 0.15)
        _sock_in(tree, 'Brush Strength', 'NodeSocketFloat', 0.40)
        _sock_in(tree, 'Cast Strength', 'NodeSocketFloat', 0.0)
        _sock_in(tree, 'Wear', 'NodeSocketFloat', 18.0)
        _sock_in(tree, 'Dirt', 'NodeSocketFloat', 12.0)
        _sock_out(tree, 'Base Color', 'NodeSocketColor')
        _sock_out(tree, 'Roughness', 'NodeSocketFloat')
        _sock_out(tree, 'Metallic', 'NodeSocketFloat')
        _sock_out(tree, 'Normal', 'NodeSocketVector')

        g = Graph(tree)
        m, v = g.math, g.vec
        gi = g.node('NodeGroupInput').outputs

        p = gi['RandPos']
        px, py, pz = g.split(p)
        # Fine brushed/turned streaks stretched 10:1.
        brush_p = g.xyz(m('MULTIPLY', px, 8.0), m('MULTIPLY', py, 8.0), m('MULTIPLY', pz, 80.0))
        brush = g.node('ShaderNodeTexNoise', {
            'Vector': brush_p, 'Scale': 1.4, 'Detail': 4.0, 'Roughness': 0.55,
        }).outputs['Factor']
        smudge = g.node('ShaderNodeTexNoise', {
            'Vector': p, 'Scale': 6.5, 'Detail': 3.5, 'Roughness': 0.56,
        }).outputs['Factor']
        verdi_n = g.node('ShaderNodeTexNoise', {
            'Vector': p, 'Scale': 9.5, 'Detail': 4.5, 'Roughness': 0.62, 'Distortion': 0.35,
        }).outputs['Factor']

        # Foundry sand-casting dimples (active on castIron / dark bronze).
        cast_pit = g.node('ShaderNodeTexVoronoi', {'Vector': p, 'Scale': 175.0, 'Randomness': 0.90}).outputs['Distance']
        cast_n = g.node('ShaderNodeTexNoise', {'Vector': p, 'Scale': 90.0, 'Detail': 4.0, 'Roughness': 0.62}).outputs['Factor']
        cast_h = m('MULTIPLY', gi['Cast Strength'], m('ADD', m('MULTIPLY', cast_pit, 0.6), m('MULTIPLY', cast_n, 0.4)))

        # Crevice oxidation & air-exposure verdigris/tarnish patches.
        ao = g.node('ShaderNodeAmbientOcclusion', {'Distance': 0.10},
                    samples=16, inside=False, only_local=False).outputs['AO']
        crevice = m('SUBTRACT', 1.0, m('POWER', ao, 1.4))
        wear_f = m('DIVIDE', gi['Wear'], 100.0)
        dirt_f = m('DIVIDE', gi['Dirt'], 100.0)
        air_scale = m('ADD', 0.55, m('ADD', m('MULTIPLY', wear_f, 0.50), m('MULTIPLY', dirt_f, 0.65)))
        # Keep crevice tarnish full strength at default; scale open-face oxidation up as wear/dirt rise (Tarnished/Verdigris).
        open_scale = _ramp(g, air_scale, 0.68, 1.35, 0.16, 1.0)
        patch = m('MULTIPLY', gi['Patina Patch'], _ramp(g, verdi_n, 0.46, 0.68))
        patina = _clamp01(g, m('MULTIPLY', gi['Tarnish Amount'],
                               m('ADD', m('MULTIPLY', m('MULTIPLY', crevice, air_scale), 0.92),
                                 m('MULTIPLY', open_scale,
                                   m('ADD', m('MULTIPLY', _ramp(g, smudge, 0.44, 0.80), 0.36), patch)))))

        # Rubbed exposed edges clear patina where hands touch.
        pointy = _ramp(g, g.node('ShaderNodeNewGeometry').outputs['Pointiness'], 0.51, 0.58)
        patina = m('MULTIPLY', patina, m('SUBTRACT', 1.0, m('MULTIPLY', pointy, 0.72)))

        col = _mix_c(g, patina, gi['Base Color'], gi['Tarnish Color'])
        streak_mod = m('ADD', 1.0, m('MULTIPLY', m('SUBTRACT', brush, 0.5), m('MULTIPLY', gi['Brush Strength'], 0.16)))
        col = v('SCALE', col, streak_mod)

        rough = m('ADD', gi['Roughness'],
                  m('ADD', m('MULTIPLY', patina, 0.40),
                    m('ADD', m('MULTIPLY', m('SUBTRACT', smudge, 0.5), 0.10),
                      m('MULTIPLY', m('SUBTRACT', brush, 0.5), m('MULTIPLY', gi['Brush Strength'], 0.08)))))
        metal = m('MULTIPLY', gi['Metallic'], m('SUBTRACT', 1.0, m('MULTIPLY', patina, 0.62)))

        h = m('ADD', m('MULTIPLY', brush, m('MULTIPLY', gi['Brush Strength'], 0.30)),
              m('ADD', cast_h, m('MULTIPLY', patina, -0.22)))
        nrm = _bump(g, h, distance=0.0016, strength=m('ADD', 0.07, m('MULTIPLY', gi['Cast Strength'], 0.28)),
                    filter_width=1.45)

        g.node('NodeGroupOutput', {'Base Color': col, 'Roughness': rough, 'Metallic': metal, 'Normal': nrm})

    return _group('NE_Metal', build)


def _grp_cloth():
    """Human-scale woven, knitted, twill, linen & velvet textiles: smooth & fine at 3 m (zero coarse blobs),
    crisp metric weave/knit/slub fibres visible in close view, strictly mean-preserving around engine colour."""
    def build(tree):
        _sock_in(tree, 'Base Color', 'NodeSocketColor', (0.14, 0.13, 0.12, 1.0))
        _sock_in(tree, 'Roughness', 'NodeSocketFloat', 0.88)
        _sock_in(tree, 'Planar', 'NodeSocketVector')
        _sock_in(tree, 'RandPos', 'NodeSocketVector')
        _sock_in(tree, 'Close', 'NodeSocketFloat', 1.0)
        _sock_in(tree, 'Pitch', 'NodeSocketFloat', 0.0009)
        _sock_in(tree, 'Twill', 'NodeSocketFloat', 0.0)
        _sock_in(tree, 'Velvet', 'NodeSocketFloat', 0.0)
        _sock_in(tree, 'Knit', 'NodeSocketFloat', 0.0)
        _sock_in(tree, 'Sheen', 'NodeSocketFloat', 0.55)
        _sock_in(tree, 'Slub', 'NodeSocketFloat', 0.30)
        _sock_out(tree, 'Base Color', 'NodeSocketColor')
        _sock_out(tree, 'Roughness', 'NodeSocketFloat')
        _sock_out(tree, 'Sheen Weight', 'NodeSocketFloat')
        _sock_out(tree, 'Sheen Roughness', 'NodeSocketFloat')
        _sock_out(tree, 'Normal', 'NodeSocketVector')

        g = Graph(tree)
        m, v = g.math, g.vec
        gi = g.node('NodeGroupInput').outputs

        # Human-scale view-distance filter: crisp fibre detail <= 0.7 m, completely smooth & blob-free by 2.2 m+!
        z_depth = g.node('ShaderNodeCameraData').outputs['View Z Depth']
        fibre_vis = m('MINIMUM', gi['Close'], _ramp(g, z_depth, 0.55, 2.10, 1.0, 0.0))

        # Metric thread coordinates (1 thread = Pitch metres, e.g. 0.00045–0.0011 m).
        freq = m('DIVIDE', math.tau, m('MAXIMUM', gi['Pitch'], 0.0003))
        px, py, _ = g.split(gi['Planar'])
        u_ph = m('MULTIPLY', px, freq)
        v_ph = m('MULTIPLY', py, freq)

        # Plain weave vs 2/2 diagonal worsted twill ribs.
        warp = m('MULTIPLY_ADD', m('SINE', u_ph), 0.5, 0.5)
        weft = m('MULTIPLY_ADD', m('SINE', v_ph), 0.5, 0.5)
        plain = m('ADD', m('MULTIPLY', warp, 0.5), m('MULTIPLY', weft, 0.5))
        twill_w = m('MULTIPLY_ADD', m('SINE', m('MULTIPLY', m('ADD', u_ph, v_ph), 0.5)), 0.5, 0.5)
        woven_raw = _mix_f(g, gi['Twill'], plain, m('ADD', m('MULTIPLY', twill_w, 0.68), m('MULTIPLY', plain, 0.32)))

        # Fine interlocking V-shaped stockinette knit loops (2.4 mm wales x 1.9 mm courses, zero-mean!).
        ku = m('MULTIPLY', px, math.tau / 0.0024)
        kv = m('MULTIPLY', py, math.tau / 0.0019)
        wale = m('MULTIPLY_ADD', m('COSINE', ku), 0.5, 0.5)
        chevron = m('ABSOLUTE', m('SINE', m('MULTIPLY', ku, 0.5)))
        course = m('MULTIPLY_ADD', m('SINE', m('ADD', kv, m('MULTIPLY', chevron, 2.05))), 0.5, 0.5)
        knit_raw = m('ADD', m('MULTIPLY', course, 0.62), m('MULTIPLY', wale, 0.38))

        pat_raw = _mix_f(g, gi['Knit'], woven_raw, knit_raw)
        # Fade sub-mm weave & knit cleanly at 3 m so standing clothes stay smooth with zero moire or camouflage!
        weave = m('MULTIPLY', m('SUBTRACT', pat_raw, 0.5), m('MULTIPLY', fibre_vis, m('SUBTRACT', 1.0, gi['Velvet'])))

        # Subtle high-frequency yarn heather & quiet velvet nap (NEVER coarse stone lumps!).
        heather = g.node('ShaderNodeTexNoise', {
            'Vector': gi['RandPos'], 'Scale': 34.0, 'Detail': 4.0, 'Roughness': 0.56,
        }).outputs['Factor']
        nap = g.node('ShaderNodeTexNoise', {
            'Vector': gi['RandPos'], 'Scale': 9.5, 'Detail': 3.5, 'Roughness': 0.52, 'Distortion': 0.25,
        }).outputs['Factor']
        slub_p = g.xyz(m('MULTIPLY', px, 6.0), m('MULTIPLY', py, 68.0), 0.0)
        slub = m('MULTIPLY', m('MULTIPLY', gi['Slub'], m('MULTIPLY_ADD', fibre_vis, 0.80, 0.20)),
                 m('SUBTRACT', g.node('ShaderNodeTexNoise', {
                     'Vector': slub_p, 'Scale': 2.0, 'Detail': 3.0,
                 }).outputs['Factor'], 0.5))

        # Grazing-angle microfiber sheen & mean-preserving velvet facing falloff.
        facing = g.node('ShaderNodeLayerWeight', {'Blend': 0.44}).outputs['Facing']
        graze = m('POWER', facing, 2.4)
        velvet_gain = m('ADD', m('SUBTRACT', 0.95, m('MULTIPLY', m('SUBTRACT', 0.5, nap), 0.09)),
                        m('MULTIPLY', graze, 0.42))
        cloth_gain = m('ADD', 1.0,
                       m('ADD', m('MULTIPLY', m('SUBTRACT', heather, 0.5), m('MULTIPLY_ADD', fibre_vis, 0.08, 0.05)),
                         m('ADD', m('MULTIPLY', slub, 0.16), m('MULTIPLY', weave, 0.34))))
        gain = _mix_f(g, gi['Velvet'], cloth_gain, velvet_gain)
        gain = m('ADD', gain, m('MULTIPLY', graze, m('MULTIPLY', gi['Sheen'], 0.08)))
        col = v('SCALE', gi['Base Color'], gain)

        rough = m('ADD', gi['Roughness'], m('MULTIPLY', m('SUBTRACT', 0.5, nap), 0.04))
        sheen_r = _mix_f(g, gi['Velvet'], _mix_f(g, gi['Knit'], 0.58, 0.66), 0.36)
        h = m('ADD', m('MULTIPLY', weave, _mix_f(g, gi['Knit'], 0.72, 1.05)),
              m('ADD', m('MULTIPLY', m('SUBTRACT', nap, 0.5), 0.10), m('MULTIPLY', slub, 0.24)))
        b_str = m('MULTIPLY', _mix_f(g, gi['Velvet'], _mix_f(g, gi['Knit'], 0.26, 0.38), 0.10),
                  m('MULTIPLY_ADD', fibre_vis, 0.82, 0.18))
        nrm = _bump(g, h, distance=_mix_f(g, gi['Knit'], 0.0011, 0.0018), strength=b_str, filter_width=1.45)

        g.node('NodeGroupOutput', {
            'Base Color': col, 'Roughness': rough, 'Sheen Weight': gi['Sheen'],
            'Sheen Roughness': sheen_r, 'Normal': nrm,
        })

    return _group('NE_Cloth', build)


def _grp_leather():
    """Human-scale full-grain leather: smooth at 3 m, fine 1.5 mm pebble grain & soft creases close up."""
    def build(tree):
        _sock_in(tree, 'Base Color', 'NodeSocketColor', (0.08, 0.032, 0.02, 1.0))
        _sock_in(tree, 'Roughness', 'NodeSocketFloat', 0.58)
        _sock_in(tree, 'RandPos', 'NodeSocketVector')
        _sock_in(tree, 'Close', 'NodeSocketFloat', 1.0)
        _sock_in(tree, 'Pebble Scale', 'NodeSocketFloat', 520.0)
        _sock_in(tree, 'Crease Amount', 'NodeSocketFloat', 0.24)
        _sock_in(tree, 'Coat', 'NodeSocketFloat', 0.12)
        _sock_out(tree, 'Base Color', 'NodeSocketColor')
        _sock_out(tree, 'Roughness', 'NodeSocketFloat')
        _sock_out(tree, 'Coat Weight', 'NodeSocketFloat')
        _sock_out(tree, 'Normal', 'NodeSocketVector')

        g = Graph(tree)
        m, v = g.math, g.vec
        gi = g.node('NodeGroupInput').outputs

        z_depth = g.node('ShaderNodeCameraData').outputs['View Z Depth']
        fibre_vis = m('MINIMUM', gi['Close'], _ramp(g, z_depth, 0.55, 2.10, 1.0, 0.0))

        p = gi['RandPos']
        hide = g.node('ShaderNodeTexNoise', {'Vector': p, 'Scale': 7.5, 'Detail': 4.0, 'Roughness': 0.54}).outputs['Factor']
        peb_d = g.node('ShaderNodeTexVoronoi', {'Vector': p, 'Scale': gi['Pebble Scale'], 'Randomness': 0.88}).outputs['Distance']
        pebble = m('MULTIPLY', m('SUBTRACT', 0.37, _ramp(g, peb_d, 0.12, 0.55)),
                   m('MULTIPLY_ADD', fibre_vis, 0.85, 0.15))
        crease = m('MULTIPLY', m('MULTIPLY', gi['Crease Amount'], m('MULTIPLY_ADD', fibre_vis, 0.72, 0.28)),
                   _ramp(g, g.node('ShaderNodeTexNoise', {
                       'Vector': p, 'Scale': 16.0, 'Detail': 4.0, 'Distortion': 1.6,
                   }).outputs['Factor'], 0.66, 0.88))

        mul = m('SUBTRACT', m('ADD', m('MULTIPLY_ADD', hide, 0.10, 0.96), m('MULTIPLY', pebble, 0.16)),
                m('MULTIPLY', crease, 0.14))
        col = v('SCALE', gi['Base Color'], mul)
        rough = m('ADD', gi['Roughness'], m('ADD', m('MULTIPLY', m('SUBTRACT', 0.5, hide), 0.10),
                                            m('MULTIPLY', crease, 0.12)))
        h = m('SUBTRACT', m('ADD', m('MULTIPLY', pebble, 0.70), m('MULTIPLY', hide, 0.14)), m('MULTIPLY', crease, 0.34))
        nrm = _bump(g, h, distance=0.0008, strength=m('MULTIPLY_ADD', fibre_vis, 0.14, 0.05), filter_width=1.5)
        g.node('NodeGroupOutput', {'Base Color': col, 'Roughness': rough, 'Coat Weight': gi['Coat'], 'Normal': nrm})

    return _group('NE_Leather', build)


def _grp_paper():
    """Cotton rag paper, 8 mm ruled ledger sheets and stacked book page-block leaves."""
    def build(tree):
        _sock_in(tree, 'Base Color', 'NodeSocketColor', (0.62, 0.57, 0.48, 1.0))
        _sock_in(tree, 'Roughness', 'NodeSocketFloat', 0.82)
        _sock_in(tree, 'Planar', 'NodeSocketVector')
        _sock_in(tree, 'RandPos', 'NodeSocketVector')
        _sock_in(tree, 'Close', 'NodeSocketFloat', 1.0)
        _sock_in(tree, 'Rule Strength', 'NodeSocketFloat', 0.0)
        _sock_in(tree, 'Leaf Strength', 'NodeSocketFloat', 0.0)
        _sock_out(tree, 'Base Color', 'NodeSocketColor')
        _sock_out(tree, 'Roughness', 'NodeSocketFloat')
        _sock_out(tree, 'Normal', 'NodeSocketVector')

        g = Graph(tree)
        m, v = g.math, g.vec
        gi = g.node('NodeGroupInput').outputs

        rag = g.node('ShaderNodeTexNoise', {'Vector': gi['RandPos'], 'Scale': 14.0, 'Detail': 4.0, 'Roughness': 0.58}).outputs['Factor']
        fibre = g.node('ShaderNodeTexNoise', {'Vector': gi['RandPos'], 'Scale': 68.0, 'Detail': 3.0, 'Roughness': 0.54}).outputs['Factor']

        px, py, _ = g.split(gi['Planar'])
        # 10 mm ruled ledger horizontal lines + delicate left margin line (anti-aliased, zero shimmer).
        line_p = m('ABSOLUTE', m('SUBTRACT', m('FRACT', m('DIVIDE', py, 0.012)), 0.5))
        rule_h = _ramp(g, line_p, 0.10, 0.025)
        marg_p = m('ABSOLUTE', m('SUBTRACT', m('FRACT', m('DIVIDE', m('ADD', px, 0.09), 0.21)), 0.5))
        rule_v = _ramp(g, marg_p, 0.012, 0.003)
        rule_line = m('MULTIPLY', gi['Rule Strength'],
                      m('MULTIPLY', m('MAXIMUM', rule_h, m('MULTIPLY', rule_v, 0.65)),
                        m('MULTIPLY_ADD', gi['Close'], 0.72, 0.28)))

        # Stacked closed-book fore-edge leaves: 8 mm sewn quires + 2.8 mm leaf bundles + 0.65 mm close-up striations.
        leaf_quire = m('MULTIPLY_ADD', m('SINE', m('MULTIPLY', py, math.tau / 0.0085)), 0.5, 0.5)
        leaf_med = m('MULTIPLY_ADD', m('SINE', m('MULTIPLY', py, math.tau / 0.0028)), 0.5, 0.5)
        leaf_fine = m('MULTIPLY_ADD', m('SINE', m('MULTIPLY', py, math.tau / 0.00075)), 0.5, 0.5)
        leaf_band = g.node('ShaderNodeTexNoise', {'Vector': g.xyz(m('MULTIPLY', px, 4.0), m('MULTIPLY', py, 42.0), 0.0),
                                                  'Scale': 1.0, 'Detail': 3.5}).outputs['Factor']
        leaf_raw = m('ADD', m('MULTIPLY', m('SUBTRACT', leaf_quire, 0.5), 0.14),
                     m('ADD', m('MULTIPLY', m('SUBTRACT', leaf_med, 0.5), 0.22),
                       m('ADD', m('MULTIPLY', m('SUBTRACT', leaf_fine, 0.5), m('MULTIPLY', gi['Close'], 0.16)),
                         m('MULTIPLY', m('SUBTRACT', leaf_band, 0.5), 0.18))))
        leaf_mod = m('MULTIPLY', gi['Leaf Strength'], leaf_raw)

        col = v('SCALE', gi['Base Color'], m('ADD', m('MULTIPLY_ADD', rag, 0.10, 0.95),
                                             m('ADD', m('MULTIPLY', m('SUBTRACT', fibre, 0.5), 0.05), leaf_mod)))
        col = _mix_c(g, m('MULTIPLY', rule_line, 0.56), col, _rgba(_rgb255(58, 82, 114)))
        rough = m('ADD', gi['Roughness'], m('MULTIPLY', m('SUBTRACT', 0.5, rag), 0.06))
        h = m('ADD', m('MULTIPLY', fibre, 0.32), m('MULTIPLY', leaf_mod, 2.8))
        nrm = _bump(g, h, distance=0.0012, strength=0.18, filter_width=1.5)
        g.node('NodeGroupOutput', {'Base Color': col, 'Roughness': rough, 'Normal': nrm})

    return _group('NE_Paper', build)


def _grp_translucent():
    """Subsurface organics, porcelain glaze, candle wax, veined leaves and dark glossy liquids."""
    def build(tree):
        _sock_in(tree, 'Base Color', 'NodeSocketColor', (0.6, 0.54, 0.42, 1.0))
        _sock_in(tree, 'Roughness', 'NodeSocketFloat', 0.45)
        _sock_in(tree, 'RandPos', 'NodeSocketVector')
        _sock_in(tree, 'Vein Strength', 'NodeSocketFloat', 0.0)
        _sock_in(tree, 'Coat', 'NodeSocketFloat', 0.15)
        _sock_out(tree, 'Base Color', 'NodeSocketColor')
        _sock_out(tree, 'Roughness', 'NodeSocketFloat')
        _sock_out(tree, 'Coat Weight', 'NodeSocketFloat')
        _sock_out(tree, 'Normal', 'NodeSocketVector')

        g = Graph(tree)
        m, v = g.math, g.vec
        gi = g.node('NodeGroupInput').outputs

        p = gi['RandPos']
        mottle = g.node('ShaderNodeTexNoise', {'Vector': p, 'Scale': 8.0, 'Detail': 3.5, 'Roughness': 0.52}).outputs['Factor']
        vein_d = g.node('ShaderNodeTexVoronoi', {'Vector': p, 'Scale': 34.0, 'Randomness': 0.9},
                        feature='DISTANCE_TO_EDGE').outputs['Distance']
        vein = m('MULTIPLY', gi['Vein Strength'], _ramp(g, vein_d, 0.06, 0.008))

        mul = m('ADD', m('SUBTRACT', m('MULTIPLY_ADD', mottle, 0.12, 0.94), m('MULTIPLY', gi['Vein Strength'], 0.048)),
                m('MULTIPLY', vein, 0.24))
        col = v('SCALE', gi['Base Color'], mul)
        rough = m('ADD', gi['Roughness'], m('MULTIPLY', m('SUBTRACT', 0.5, mottle), 0.07))
        h = m('ADD', m('MULTIPLY', mottle, 0.35), m('MULTIPLY', vein, 0.65))
        nrm = _bump(g, h, distance=0.0009, strength=m('ADD', 0.04, m('MULTIPLY', gi['Vein Strength'], 0.14)),
                    filter_width=1.5)
        g.node('NodeGroupOutput', {'Base Color': col, 'Roughness': rough, 'Coat Weight': gi['Coat'], 'Normal': nrm})

    return _group('NE_Translucent', build)


def _grp_glass():
    """Architectural & optical glass (IOR 1.516/1.62, Fresnel rim, condensation frost) and antique mirror."""
    def build(tree):
        _sock_in(tree, 'Base Color', 'NodeSocketColor', (0.8, 0.85, 0.9, 1.0))
        _sock_in(tree, 'Roughness', 'NodeSocketFloat', 0.08)
        _sock_in(tree, 'IOR', 'NodeSocketFloat', 1.516)
        _sock_in(tree, 'Base Alpha', 'NodeSocketFloat', 0.14)
        _sock_in(tree, 'Rim Alpha', 'NodeSocketFloat', 0.55)
        _sock_in(tree, 'Frost', 'NodeSocketFloat', 0.0)
        _sock_in(tree, 'RandPos', 'NodeSocketVector')
        _sock_in(tree, 'Wear', 'NodeSocketFloat', 18.0)
        _sock_in(tree, 'Dirt', 'NodeSocketFloat', 12.0)
        _sock_in(tree, 'Wetness', 'NodeSocketFloat', 0.0)
        _sock_out(tree, 'Base Color', 'NodeSocketColor')
        _sock_out(tree, 'Roughness', 'NodeSocketFloat')
        _sock_out(tree, 'Alpha', 'NodeSocketFloat')
        _sock_out(tree, 'Normal', 'NodeSocketVector')

        g = Graph(tree)
        m, v = g.math, g.vec
        gi = g.node('NodeGroupInput').outputs

        p = gi['RandPos']
        # Subtle hand-blown glass waviness + rain condensation micro-droplets when wet.
        wave = g.node('ShaderNodeTexNoise', {'Vector': p, 'Scale': 4.5, 'Detail': 2.0, 'Roughness': 0.45}).outputs['Factor']
        mist_a = g.node('ShaderNodeTexNoise', {'Vector': p, 'Scale': 16.0, 'Detail': 4.0, 'Roughness': 0.58}).outputs['Factor']
        mist_b = g.node('ShaderNodeTexNoise', {'Vector': p, 'Scale': 52.0, 'Detail': 3.0, 'Roughness': 0.55}).outputs['Factor']

        ao = g.node('ShaderNodeAmbientOcclusion', {'Distance': 0.18},
                    samples=12, inside=False, only_local=False).outputs['AO']
        edge_bias = _ramp(g, ao, 0.95, 0.42, 0.55, 1.0)
        frost_mask = m('MULTIPLY', gi['Frost'], m('MULTIPLY', edge_bias, m('MULTIPLY_ADD', mist_a, 0.35, 0.65)))

        wet_f = m('DIVIDE', gi['Wetness'], 100.0)
        drops = m('MULTIPLY', wet_f, _ramp(g, g.node('ShaderNodeTexVoronoi', {'Vector': p, 'Scale': 115.0}).outputs['Distance'], 0.24, 0.06))

        facing = g.node('ShaderNodeLayerWeight', {'Blend': 0.45}).outputs['Facing']
        fres = m('POWER', facing, 3.6)
        alpha = m('ADD', gi['Base Alpha'], m('MULTIPLY', fres, m('SUBTRACT', gi['Rim Alpha'], gi['Base Alpha'])))
        alpha = _clamp01(g, m('ADD', alpha, m('MULTIPLY', m('DIVIDE', gi['Dirt'], 100.0), 0.04)))

        # Frosted glass blurs by roughness (0.24..0.38), not by turning into an opaque white sheet.
        rough = _clamp01(g, m('ADD', gi['Roughness'],
                              m('ADD', m('MULTIPLY', frost_mask, 0.11),
                                m('ADD', m('MULTIPLY', m('DIVIDE', gi['Dirt'], 100.0), 0.06),
                                  m('MULTIPLY', m('DIVIDE', gi['Wear'], 100.0), 0.04)))))
        rough = _mix_f(g, drops, rough, 0.025)
        col = v('SCALE', gi['Base Color'], m('MULTIPLY_ADD', frost_mask, 0.05, 0.985))
        # Subtle Beer-Lambert grazing edge absorption on clear drinking/vessel glass (crisp dark rim outline, crystal-clear center).
        rim_edge = m('MULTIPLY', _ramp(g, facing, 0.72, 0.96), m('SUBTRACT', 1.0, gi['Frost']))
        col = v('SCALE', col, m('SUBTRACT', 1.0, m('MULTIPLY', rim_edge, 0.42)))

        h = m('ADD', m('MULTIPLY', wave, 0.22), m('ADD', m('MULTIPLY', mist_b, m('MULTIPLY', frost_mask, 0.45)),
                                                 m('MULTIPLY', drops, 0.85)))
        nrm = _bump(g, h, distance=0.0010, strength=m('ADD', 0.015, m('ADD', m('MULTIPLY', frost_mask, 0.08),
                                                                      m('MULTIPLY', wet_f, 0.18))),
                    filter_width=1.5)
        g.node('NodeGroupOutput', {'Base Color': col, 'Roughness': rough, 'Alpha': alpha, 'Normal': nrm})

    return _group('NE_Glass', build)


def _grp_emitter():
    """Restrained Night Study emitters: real charred embers (zero giraffe net, ash-grey crust, white ash,
    deep crack/underside glow + loopable breath), amber jewel, cased lampGlass, gas mantle."""
    def build(tree):
        _sock_in(tree, 'Base Color', 'NodeSocketColor', (0.3, 0.2, 0.1, 1.0))
        _sock_in(tree, 'Emit Color', 'NodeSocketColor', (0.85, 0.42, 0.12, 1.0))
        _sock_in(tree, 'Emit Strength', 'NodeSocketFloat', 0.6)
        _sock_in(tree, 'Roughness', 'NodeSocketFloat', 0.4)
        _sock_in(tree, 'RandPos', 'NodeSocketVector')
        _sock_in(tree, 'WorldNormal', 'NodeSocketVector', (0.0, 0.0, 1.0))
        _sock_in(tree, 'Mode', 'NodeSocketFloat', 0.0)
        _sock_in(tree, 'Edge Falloff', 'NodeSocketFloat', 0.5)
        _sock_in(tree, 'Tone', 'NodeSocketFloat', 100.0)
        _sock_in(tree, 'Ash', 'NodeSocketFloat', 0.62, 0.0, 1.0)
        _sock_in(tree, 'Heat', 'NodeSocketFloat', 1.0, 0.0, 2.5)
        _sock_in(tree, 'Breath', 'NodeSocketFloat', 0.38, 0.0, 1.0)
        _sock_in(tree, 'Breath Phase', 'NodeSocketFloat', 0.50, 0.0, 1.0)
        _sock_out(tree, 'Base Color', 'NodeSocketColor')
        _sock_out(tree, 'Roughness', 'NodeSocketFloat')
        _sock_out(tree, 'Emission Color', 'NodeSocketColor')
        _sock_out(tree, 'Emission Strength', 'NodeSocketFloat')
        _sock_out(tree, 'Normal', 'NodeSocketVector')

        g = Graph(tree)
        m, v = g.math, g.vec
        gi = g.node('NodeGroupInput').outputs

        p = gi['RandPos']
        px, py, pz = g.split(p)
        _, _, wnz = g.split(gi['WorldNormal'])
        facing = g.node('ShaderNodeLayerWeight', {'Blend': 0.5}).outputs['Facing']
        core = m('SUBTRACT', 1.0, m('MULTIPLY', facing, gi['Edge Falloff']))

        is_ember = m('LESS_THAN', gi['Mode'], 0.5)
        is_mantle = m('GREATER_THAN', gi['Mode'], 2.5)

        # ── Real Charred Hearth Embers (Mode < 0.5 — ZERO Voronoi giraffe net!) ──
        # Woody charred shrinkage cracks: elongated longitudinal splits + broken transverse char checks.
        e_warp = g.node('ShaderNodeTexNoise', {
            'Vector': p, 'Scale': 11.0, 'Detail': 4.0, 'Roughness': 0.62,
        }).outputs['Color']
        pw = v('ADD', p, v('SCALE', v('SUBTRACT', e_warp, (0.5, 0.5, 0.5)), 0.022))
        pwx, pwy, pwz = g.split(pw)

        # Longitudinal woody char fissures (~1.2-2.2 cm apart, razor-sharp narrow deep cracks).
        long_n = g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(m('MULTIPLY', pwx, 0.36), pwy, pwz),
            'Scale': 24.0, 'Detail': 5.0, 'Roughness': 0.62,
        }).outputs['Factor']
        long_crack = _ramp(g, m('ABSOLUTE', m('SUBTRACT', m('MULTIPLY', long_n, 2.0), 1.0)), 0.052, 0.007)

        # Broken transverse charcoal shrinkage checks (short rectangular alligator-char splits).
        cross_gate = _ramp(g, g.node('ShaderNodeTexNoise', {
            'Vector': pw, 'Scale': 9.5, 'Detail': 3.5, 'Roughness': 0.56,
        }).outputs['Factor'], 0.38, 0.64)
        cross_n = g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(m('MULTIPLY', pwx, 2.15), m('MULTIPLY', pwy, 0.45), m('MULTIPLY', pwz, 0.45)),
            'Scale': 28.0, 'Detail': 4.5, 'Roughness': 0.60,
        }).outputs['Factor']
        cross_crack = m('MULTIPLY', cross_gate,
                        _ramp(g, m('ABSOLUTE', m('SUBTRACT', m('MULTIPLY', cross_n, 2.0), 1.0)), 0.048, 0.007))
        deep_crack = _clamp01(g, m('MAXIMUM', long_crack, m('MULTIPLY', cross_crack, 0.88)))

        # Wood-char fibrous grain & rough porous carbon texture.
        char_grain = g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(m('MULTIPLY', pwx, 0.35), m('MULTIPLY', pwy, 2.8), m('MULTIPLY', pwz, 2.8)),
            'Scale': 56.0, 'Detail': 6.5, 'Roughness': 0.78,
        }).outputs['Factor']
        char_grit = g.node('ShaderNodeTexNoise', {
            'Vector': p, 'Scale': 118.0, 'Detail': 5.5, 'Roughness': 0.78,
        }).outputs['Factor']

        # Glow lives STRICTLY deep in cracks, contact hollows (AO crevices) & sheltered undersides!
        ao = g.node('ShaderNodeAmbientOcclusion', {'Distance': 0.064},
                    samples=12, inside=False, only_local=False).outputs['AO']
        cavity = _ramp(g, ao, 0.74, 0.14)
        underside = _ramp(g, wnz, 0.18, -0.46)
        side_tuck = m('MULTIPLY', _ramp(g, wnz, 0.48, -0.14), deep_crack)

        # Uneven hearth draft heat field (some pockets hot orange-yellow, others dull red or dark cooled char).
        draft_macro = _ramp(g, g.node('ShaderNodeTexNoise', {
            'Vector': p, 'Scale': 4.6, 'Detail': 3.5, 'Roughness': 0.56,
        }).outputs['Factor'], 0.24, 0.74, 0.05, 1.0)
        draft_med = _ramp(g, g.node('ShaderNodeTexNoise', {
            'Vector': v('ADD', p, (3.7, 1.9, 5.1)), 'Scale': 12.5, 'Detail': 3.5, 'Roughness': 0.58,
        }).outputs['Factor'], 0.26, 0.72, 0.18, 1.0)
        draft = m('MULTIPLY', draft_macro, draft_med)

        # Loopable slow breathing modulation (Breath Phase 0..1 drives sinusoidal hearth draft swell).
        b_wave = m('SUBTRACT', m('MULTIPLY', gi['Breath Phase'], 2.0), 1.0)
        breath_mul = m('MAXIMUM', 0.10, m('ADD', 1.0, m('MULTIPLY', gi['Breath'], b_wave)))

        # Combine shelter + deep cracks with uneven draft: open upper coal crowns stay dark charred crust!
        crack_glow = m('MULTIPLY', deep_crack, m('MULTIPLY_ADD', underside, 0.85, 0.42))
        shelter_glow = m('MAXIMUM', m('MULTIPLY', underside, 0.92),
                         m('MAXIMUM', m('MULTIPLY', cavity, 0.98), m('MULTIPLY', side_tuck, 0.95)))
        glow_raw = m('MULTIPLY', draft, m('MAXIMUM', crack_glow, shelter_glow))
        # Suppress faint bleed on open top faces so dark ash-grey crust contrasts crisply with hot crevices.
        glow_gated = _ramp(g, glow_raw, 0.14, 0.86)
        heat_eff = m('MULTIPLY', glow_gated, m('MULTIPLY', gi['Heat'], breath_mul))

        # AgX-calibrated blackbody ember temperature ramp: dull cherry red -> deep fiery orange -> bright hot yellow-orange!
        col_dull = (0.62, 0.020, 0.001, 1.0)
        col_orange = (1.0, 0.165, 0.004, 1.0)
        col_hot = (1.0, 0.52, 0.042, 1.0)
        t_mid = _ramp(g, heat_eff, 0.08, 0.48)
        t_hot = _ramp(g, heat_eff, 0.46, 1.08)
        ember_col = _mix_c(g, t_hot, _mix_c(g, t_mid, col_dull, col_orange), col_hot)

        # Dark matte ash-grey charred crust dusted with fine powdery pale white-grey wood ash on top crowns!
        up_face = _ramp(g, wnz, -0.02, 0.52)
        ash_patch = _ramp(g, g.node('ShaderNodeTexNoise', {
            'Vector': p, 'Scale': 15.0, 'Detail': 4.5, 'Roughness': 0.66,
        }).outputs['Factor'], 0.26, 0.68)
        ash_flake = _ramp(g, m('ADD', m('MULTIPLY', char_grain, 0.65), m('MULTIPLY', char_grit, 0.35)), 0.28, 0.76)
        not_hot = m('SUBTRACT', 1.0, _ramp(g, heat_eff, 0.10, 0.48))
        ash_mask = _clamp01(g, m('MULTIPLY', gi['Ash'],
                                 m('MULTIPLY', not_hot,
                                   m('MULTIPLY', m('MULTIPLY_ADD', up_face, 0.82, 0.18),
                                     m('MULTIPLY', ash_patch, ash_flake)))))

        char_base = v('SCALE', gi['Base Color'], m('MULTIPLY_ADD', char_grain, 0.36, 0.82))
        ash_col = v('SCALE', _rgb255(218, 212, 202), m('MULTIPLY_ADD', char_grit, 0.22, 0.88))
        ember_surf = _mix_c(g, ash_mask, char_base, ash_col)
        # Keep deep cracks pitch-dark on charred hearth embers while preserving colour on ash-free glowing ember accents.
        crack_dark = m('MULTIPLY_ADD', gi['Ash'], 0.58, 0.24)
        ember_surf = _mix_c(g, m('MULTIPLY', deep_crack, crack_dark), ember_surf, (0.006, 0.005, 0.005, 1.0))

        # ── Non-ember emitters (amber jewel, milk-glass lampGlobe, woven gasGlow mantle) ──
        mesh_u = m('MULTIPLY_ADD', m('SINE', m('MULTIPLY', m('ADD', px, py), math.tau / 0.008)), 0.5, 0.5)
        mesh_v = m('MULTIPLY_ADD', m('SINE', m('MULTIPLY', pz, math.tau / 0.008)), 0.5, 0.5)
        mantle_mesh = m('MULTIPLY_ADD', m('MULTIPLY', mesh_u, mesh_v), 0.38, 0.62)
        soft_n = g.node('ShaderNodeTexNoise', {'Vector': p, 'Scale': 22.0, 'Detail': 3.5}).outputs['Factor']
        non_ember = m('MULTIPLY', core, _mix_f(g, is_mantle, m('MULTIPLY_ADD', soft_n, 0.20, 0.88), mantle_mesh))

        # Power-shaped ember emission so glowing pockets blaze warmly against cool matte ash crust.
        ember_emit = m('MULTIPLY', heat_eff, m('MULTIPLY_ADD', t_hot, 2.40, 0.68))
        emit_mask = _mix_f(g, is_ember, non_ember, ember_emit)

        tone_mul = m('DIVIDE', gi['Tone'], 100.0)
        non_ember_col = v('SCALE', gi['Base Color'], m('MULTIPLY_ADD', soft_n, 0.12, 0.94))
        col = _mix_c(g, is_ember, non_ember_col, ember_surf)
        e_col = v('SCALE', _mix_c(g, is_ember, gi['Emit Color'], ember_col), tone_mul)
        # Convert artist/Three.js emission units to photometric watts/(sr*m^2) matching scene/look.py.
        e_str = m('MULTIPLY', m('DIVIDE', gi['Emit Strength'], float(LUMENS_PER_WATT)), emit_mask)
        rough = _mix_f(g, is_ember, gi['Roughness'], _mix_f(g, ash_mask, 0.94, 0.985))
        h_ember = m('SUBTRACT',
                    m('ADD', m('MULTIPLY', char_grain, 0.60), m('MULTIPLY', char_grit, 0.40)),
                    m('MULTIPLY', deep_crack, 0.95))
        h = _mix_f(g, is_ember,
                   _mix_f(g, is_mantle, m('MULTIPLY', soft_n, 0.22), m('MULTIPLY', mantle_mesh, 0.55)),
                   h_ember)
        nrm = _bump(g, h, distance=_mix_f(g, is_ember, 0.0022, 0.0065),
                    strength=_mix_f(g, is_ember, 0.10, 0.82), filter_width=1.30)

        g.node('NodeGroupOutput', {
            'Base Color': col, 'Roughness': rough, 'Emission Color': e_col,
            'Emission Strength': e_str, 'Normal': nrm,
        })

    return _group('NE_Emitter', build)


def _grp_neutral():
    """Restrained architectural mineral paints, painted woodwork (paint covers grain almost entirely),
    inks, elastomer rubber and moulded polymers."""
    def build(tree):
        _sock_in(tree, 'Base Color', 'NodeSocketColor', (0.12, 0.11, 0.10, 1.0))
        _sock_in(tree, 'Roughness', 'NodeSocketFloat', 0.65)
        _sock_in(tree, 'RandPos', 'NodeSocketVector')
        _sock_in(tree, 'Grain Scale', 'NodeSocketFloat', 48.0)
        _sock_in(tree, 'Coat', 'NodeSocketFloat', 0.05)
        _sock_in(tree, 'Paint Grain', 'NodeSocketFloat', 0.0, 0.0, 1.0)
        _sock_out(tree, 'Base Color', 'NodeSocketColor')
        _sock_out(tree, 'Roughness', 'NodeSocketFloat')
        _sock_out(tree, 'Coat Weight', 'NodeSocketFloat')
        _sock_out(tree, 'Normal', 'NodeSocketVector')

        g = Graph(tree)
        m, v = g.math, g.vec
        gi = g.node('NodeGroupInput').outputs

        p = gi['RandPos']
        px, py, pz = g.split(p)
        macro = g.node('ShaderNodeTexNoise', {'Vector': p, 'Scale': 4.5, 'Detail': 3.5}).outputs['Factor']
        micro = g.node('ShaderNodeTexNoise', {'Vector': p, 'Scale': gi['Grain Scale'], 'Detail': 3.0}).outputs['Factor']
        # Whisper-faint covered timber grain under opaque brush paint (paint hides >96% of colour variation).
        pgrain = g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(m('MULTIPLY', px, 26.0), m('MULTIPLY', py, 26.0), m('MULTIPLY', pz, 2.2)),
            'Scale': 1.2, 'Detail': 4.0, 'Roughness': 0.55,
        }).outputs['Factor']

        is_paint = gi['Paint Grain']
        plain_mul = m('ADD', 1.0, m('ADD', m('MULTIPLY', m('SUBTRACT', macro, 0.5), 0.08),
                                    m('MULTIPLY', m('SUBTRACT', micro, 0.5), 0.04)))
        paint_mul = m('ADD', 1.0, m('ADD', m('MULTIPLY', m('SUBTRACT', macro, 0.5), 0.025),
                                    m('MULTIPLY', m('SUBTRACT', pgrain, 0.5), 0.030)))
        col = v('SCALE', gi['Base Color'], _mix_f(g, is_paint, plain_mul, paint_mul))
        rough = m('ADD', gi['Roughness'], m('MULTIPLY', m('SUBTRACT', 0.5, macro), _mix_f(g, is_paint, 0.07, 0.04)))
        h_plain = m('ADD', m('MULTIPLY', macro, 0.35), m('MULTIPLY', micro, 0.65))
        h_paint = m('ADD', m('MULTIPLY', pgrain, 0.70), m('MULTIPLY', micro, 0.30))
        nrm = _bump(g, _mix_f(g, is_paint, h_plain, h_paint),
                    distance=_mix_f(g, is_paint, 0.0008, 0.00035),
                    strength=_mix_f(g, is_paint, 0.07, 0.06), filter_width=1.5)
        g.node('NodeGroupOutput', {'Base Color': col, 'Roughness': rough, 'Coat Weight': gi['Coat'], 'Normal': nrm})

    return _group('NE_Neutral', build)


def _grp_hair():
    """Human-scale combed hair with soft directional strands, smooth 3 m filtering and quiet sheen."""
    def build(tree):
        _sock_in(tree, 'Base Color', 'NodeSocketColor', (0.045, 0.028, 0.018, 1.0))
        _sock_in(tree, 'Roughness', 'NodeSocketFloat', 0.44)
        _sock_in(tree, 'Pos', 'NodeSocketVector')
        _sock_in(tree, 'RandPos', 'NodeSocketVector')
        _sock_in(tree, 'Close', 'NodeSocketFloat', 1.0)
        _sock_in(tree, 'Strand Scale', 'NodeSocketFloat', 165.0)
        _sock_in(tree, 'Sheen', 'NodeSocketFloat', 0.36)
        _sock_out(tree, 'Base Color', 'NodeSocketColor')
        _sock_out(tree, 'Roughness', 'NodeSocketFloat')
        _sock_out(tree, 'Coat Weight', 'NodeSocketFloat')
        _sock_out(tree, 'Coat Roughness', 'NodeSocketFloat')
        _sock_out(tree, 'Normal', 'NodeSocketVector')

        g = Graph(tree)
        m, v = g.math, g.vec
        gi = g.node('NodeGroupInput').outputs

        z_depth = g.node('ShaderNodeCameraData').outputs['View Z Depth']
        strand_vis = m('MINIMUM', gi['Close'], _ramp(g, z_depth, 0.45, 2.00, 1.0, 0.0))

        px, py, pz = g.split(gi['RandPos'])
        # Gentle vertical hair flow: soft lock clumps at medium distance + fine silky strands close up.
        wave = m('SUBTRACT', g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(m('MULTIPLY', px, 8.0), m('MULTIPLY', py, 8.0), m('MULTIPLY', pz, 4.0)),
            'Scale': 1.2, 'Detail': 2.5, 'Roughness': 0.50,
        }).outputs['Factor'], 0.5)
        wx = m('ADD', px, m('MULTIPLY', wave, 0.010))
        wy = m('ADD', py, m('MULTIPLY', wave, 0.010))

        locks = g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(m('MULTIPLY', wx, 34.0), m('MULTIPLY', wy, 34.0), m('MULTIPLY', pz, 4.2)),
            'Scale': 1.2, 'Detail': 4.0, 'Roughness': 0.55,
        }).outputs['Factor']
        strands = g.node('ShaderNodeTexNoise', {
            'Vector': g.xyz(m('MULTIPLY', wx, gi['Strand Scale']), m('MULTIPLY', wy, gi['Strand Scale']),
                            m('MULTIPLY', pz, m('MULTIPLY', gi['Strand Scale'], 0.085))),
            'Scale': 1.0, 'Detail': 5.0, 'Roughness': 0.60,
        }).outputs['Factor']

        # Strictly mean-preserving tonal strand variation around engine hair Base Color.
        tone_mod = m('ADD', 1.0,
                     m('ADD', m('MULTIPLY', m('SUBTRACT', locks, 0.5), 0.16),
                       m('MULTIPLY', m('SUBTRACT', strands, 0.5), m('MULTIPLY', strand_vis, 0.24))))
        col = v('SCALE', gi['Base Color'], tone_mod)
        rough = _clamp01(g, m('ADD', gi['Roughness'], m('MULTIPLY', m('SUBTRACT', 0.5, locks), 0.08)))
        coat = m('MULTIPLY', gi['Sheen'], m('MULTIPLY_ADD', locks, 0.25, 0.32))
        coat_r = m('ADD', 0.24, m('MULTIPLY', m('SUBTRACT', 0.5, strands), m('MULTIPLY', strand_vis, 0.08)))
        h = m('ADD', m('MULTIPLY', locks, 0.45), m('MULTIPLY', strands, m('MULTIPLY', strand_vis, 0.70)))
        nrm = _bump(g, h, distance=0.00075, strength=m('MULTIPLY_ADD', strand_vis, 0.14, 0.06), filter_width=1.45)
        g.node('NodeGroupOutput', {
            'Base Color': col, 'Roughness': rough, 'Coat Weight': coat,
            'Coat Roughness': coat_r, 'Normal': nrm,
        })

    return _group('NE_Hair', build)


# ── Material Builder & Live Option Updater ──────────────────────────────────

def _normalize_rgb(color, fallback):
    if color is None:
        return tuple(float(c) for c in fallback[:3])
    if isinstance(color, str):
        return _hex(color)
    if isinstance(color, Color):
        return (float(color.r), float(color.g), float(color.b))
    return (float(color[0]), float(color[1]), float(color[2]))


def _default_settings(name, spec, overrides=None):
    vals = dict(option_preset('material'))
    vals.setdefault('warmth', 0.0)
    kw = spec.kw
    # Sync material-specific main settings from each Spec's real physical defaults.
    if 'polish' in kw:
        vals['polish'] = round(min(100.0, max(0.0, float(kw['polish']) / 0.60 * 100.0)), 1)
    if 'knot_strength' in kw:
        vals['knots'] = round(min(100.0, max(0.0, float(kw['knot_strength']) * 100.0)), 1)
    if 'moss_amount' in kw:
        vals['moss'] = round(min(100.0, max(0.0, float(kw['moss_amount']) * 100.0)), 1)
    if 'fissure_depth' in kw:
        vals['fissure_depth'] = round(min(100.0, max(0.0, float(kw['fissure_depth']) * 100.0)), 1)
    if 'water_stains' in kw:
        vals['water_stains'] = round(min(100.0, max(0.0, float(kw['water_stains']) * 100.0)), 1)
    if 'puddles' in kw:
        vals['puddles'] = round(min(100.0, max(0.0, float(kw['puddles']) * 100.0)), 1)
    if 'frost' in kw:
        vals['frost'] = round(min(100.0, max(0.0, float(kw['frost']) * 100.0)), 1)
    if 'thickness' in kw:
        vals['thickness'] = float(kw['thickness'])
    if 'ash' in kw:
        vals['ash'] = round(min(100.0, max(0.0, float(kw['ash']) * 100.0)), 1)
    if 'heat' in kw:
        vals['heat'] = round(min(200.0, max(0.0, float(kw['heat']) * 100.0)), 1)
    if 'breath' in kw:
        vals['breath'] = round(min(100.0, max(0.0, float(kw['breath']) * 100.0)), 1)
    # Wet slate defaults to damp wetness so street scenes read wet out of the box.
    if name == 'wetSlate':
        vals['wetness'] = 78.0
    elif spec.family == 'glass':
        vals['wear'] = 8.0
        vals['dirt'] = 6.0
    if overrides:
        vals.update(overrides)
    return vals


def update_material(mat, values=None):
    """Apply material option-table values live without rebuilding the shader graph (< 1 ms)."""
    if not mat or not mat.node_tree:
        return
    if values is None and hasattr(mat, 'ne_material'):
        grp = mat.ne_material
        rel = relevant_fields(mat.get('ne_material', 'coal'))
        values = {k: float(getattr(grp, k)) for k in rel if hasattr(grp, k)}
    if not values:
        return

    was_clean = own.MARK in mat and not own.changed(mat)
    nodes = mat.node_tree.nodes
    if 'wetness' in values and 'NE_OpenWetness' in nodes:
        nodes['NE_OpenWetness'].outputs[0].default_value = float(values['wetness'])
    coord = nodes.get('NE_Coord')
    if coord is not None and 'Scale' in coord.inputs and 'scale' in values:
        coord.inputs['Scale'].default_value = max(0.2, min(4.0, float(values['scale']) / 100.0))

    adj = nodes.get('NE_SurfaceAdjust')
    if adj is not None:
        for opt_key, sock_name in (
            ('tone', 'Tone'), ('warmth', 'Warmth'), ('roughness', 'Roughness Opt'),
            ('wear', 'Wear'), ('dirt', 'Dirt'), ('wetness', 'Wetness'),
        ):
            if opt_key in values and sock_name in adj.inputs:
                adj.inputs[sock_name].default_value = float(values[opt_key])

    # Forward direct parameters to specialised family nodes (timber, bark, stone, glass, emitter).
    fam = nodes.get('NE_Family')
    if fam is not None:
        for opt_key, sock_name in (('wear', 'Wear'), ('dirt', 'Dirt'), ('wetness', 'Wetness'), ('tone', 'Tone')):
            if opt_key in values and sock_name in fam.inputs:
                fam.inputs[sock_name].default_value = float(values[opt_key])
        if 'polish' in values and 'Polish' in fam.inputs:
            fam.inputs['Polish'].default_value = max(0.0, min(0.65, float(values['polish']) / 100.0 * 0.60))
        if 'knots' in values and 'Knot Strength' in fam.inputs:
            fam.inputs['Knot Strength'].default_value = max(0.0, min(1.0, float(values['knots']) / 100.0))
        if 'moss' in values and 'Moss Amount' in fam.inputs:
            fam.inputs['Moss Amount'].default_value = max(0.0, min(1.0, float(values['moss']) / 100.0))
        if 'frost' in values and 'Frost' in fam.inputs:
            fam.inputs['Frost'].default_value = max(0.0, min(1.0, float(values['frost']) / 100.0))
        if 'puddles' in values and 'Puddles' in fam.inputs:
            fam.inputs['Puddles'].default_value = max(0.0, min(1.0, float(values['puddles']) / 100.0))
        for k, sock in (('ridge_scale', 'Ridge Scale'), ('moss_amount', 'Moss Amount'),
                        ('cross_crack', 'Cross Crack'), ('plate_flake', 'Plate Flake')):
            if k in values and sock in fam.inputs:
                fam.inputs[sock].default_value = float(values[k])
        if 'fissure_depth' in values and 'Fissure Depth' in fam.inputs:
            fd = float(values['fissure_depth'])
            fam.inputs['Fissure Depth'].default_value = max(0.0, min(1.0, fd / 100.0 if fd > 1.5 else fd))
        for k, sock, hi in (('ash', 'Ash', 1.0), ('heat', 'Heat', 2.5),
                            ('breath', 'Breath', 1.0), ('breath_phase', 'Breath Phase', 1.0),
                            ('water_stains', 'Water Stains', 1.0), ('tool_marks', 'Tool Marks', 1.0),
                            ('level_step', 'Level Step', 1.0), ('weathering', 'Weathering', 1.0),
                            ('craze', 'Craze', 1.0)):
            if k in values and sock in fam.inputs:
                fam.inputs[sock].default_value = max(0.0, min(hi, float(values[k]) / 100.0))
    thick_node = nodes.get('NE_GlassThickness')
    if thick_node is not None and 'thickness' in values:
        tv = float(values['thickness'])
        # Accept SI metres from the option table (<= 0.1 m) or millimetres from direct helper calls.
        thick_node.outputs[0].default_value = max(0.0005, tv if tv <= 0.1 else tv / 1000.0)

    # Keep viewport solid colour & scalar roughness roughly in sync with Tone and Roughness.
    base = mat.get('ne_base_color')
    if base is not None and 'tone' in values:
        t_mul = float(values['tone']) / 100.0
        mat.diffuse_color = (min(1.0, base[0] * t_mul), min(1.0, base[1] * t_mul), min(1.0, base[2] * t_mul), mat.diffuse_color[3])
    base_r = mat.get('ne_base_roughness')
    if base_r is not None and 'roughness' in values:
        r_bias = (float(values['roughness']) / 100.0 - 0.5) * 0.68
        mat.roughness = max(0.02, min(0.98, float(base_r) + r_bias))
    if was_clean:
        own.stamp(mat)


def _sheltered_wetness(g, roofs):
    """Mask the live wetness control under the union of world-space roof rectangles."""
    x, y, z = g.split(g.node('ShaderNodeNewGeometry').outputs['Position'])
    m = g.math
    wet = g.value('NE_OpenWetness')
    for xmin, xmax, ymin, ymax, top in roofs:
        dx = m('MAXIMUM', m('SUBTRACT', xmin, x), m('SUBTRACT', x, xmax))
        dy = m('MAXIMUM', m('SUBTRACT', ymin, y), m('SUBTRACT', y, ymax))
        outside = m('GREATER_THAN', m('MAXIMUM', dx, dy), 0.)
        above = m('GREATER_THAN', z, top - .001)
        wet = m('MULTIPLY', wet, m('MAXIMUM', outside, above))
    for name in ('NE_SurfaceAdjust', 'NE_Family'):
        node = g.tree.nodes.get(name)
        if node and 'Wetness' in node.inputs:
            g.connect(wet, node.inputs['Wetness'])


def material(
    name,
    *,
    color=None,
    roughness=None,
    metalness=None,
    emissive=None,
    emissive_strength=None,
    opacity=None,
    transparent=None,
    settings=None,
    image_map=None,
    rough_map=None,
    orm_map=None,
    normal_map=None,
    normal_strength=1.0,
    ao_strength=None,
    ao_distance=0.14,
    bump_map=None,
    bump_scale=0.002,
    mortar_color=None,
    surface_override=None,
    label=None,
    texture_frame=None,
    shelters=(),
):
    """Build and return an EEVEE procedural Blender material for any of the 68 names in `K.m`.

    Preserves explicit engine colour, roughness, metalness, emission and opacity overrides
    while keeping all patterns object-space, metric-scale, repetition-free and shimmer-safe.
    For aligned pieces, share an unscaled texture_frame. Shelters are static world
    rectangles (min_x, max_x, min_y, max_y, roof_z) in Blender metres.
    Supply Non-Color images for packed occlusion/roughness/metalness and tangent normals.
    ao_strength controls dynamic contact darkening separately from the baked red channel.
    """
    for key, image in (('orm_map', orm_map), ('normal_map', normal_map)):
        if image is not None and (not isinstance(image, bpy.types.Image) or not image.colorspace_settings.is_data):
            raise ValueError(f'{key} must be a Blender image set to Non-Color')
    if orm_map is not None and rough_map is not None:
        raise ValueError('Choose either orm_map or rough_map')
    if not math.isfinite(normal_strength) or normal_strength < 0:
        raise ValueError('normal_strength must be finite and nonnegative')
    if ao_strength is not None and not 0 <= ao_strength <= 1:
        raise ValueError('ao_strength must be between 0 and 1')
    if not 0.01 <= ao_distance <= 1:
        raise ValueError('ao_distance must be between 0.01 and 1 metre')
    if texture_frame is not None and not isinstance(texture_frame, bpy.types.Object):
        raise TypeError('texture_frame must be a Blender object')
    shelters = tuple(tuple(r) for r in shelters)
    for roof in shelters:
        if (len(roof) != 5 or not all(map(math.isfinite, roof))
                or roof[0] >= roof[1] or roof[2] >= roof[3]):
            raise ValueError('Expected finite roof bounds with positive X and Y spans')
    canonical = resolve_name(name)
    spec = SPECS[canonical]
    kw = spec.kw
    eff_family = spec.family
    if surface_override == 'hair':
        eff_family = 'hair'
    elif surface_override in ('painted_wood', 'skin'):
        eff_family = 'neutral'
    elif surface_override in ('knit', 'cotton'):
        eff_family = 'cloth'

    base_rgb = _normalize_rgb(color, spec.color)
    base_rough = spec.roughness if roughness is None else max(0.02, min(0.98, float(roughness)))
    base_metal = spec.metalness if metalness is None else max(0.0, min(1.0, float(metalness)))
    emit_rgb = _normalize_rgb(emissive, spec.emissive)
    emit_str = spec.emissive_strength if emissive_strength is None else max(0.0, float(emissive_strength))
    base_alpha = spec.opacity if opacity is None else max(0.0, min(1.0, float(opacity)))
    is_transp = (eff_family == 'glass' and not kw.get('is_mirror')) if transparent is None else bool(transparent)

    mat_name = label or (str(name) if name else canonical)
    mat = bpy.data.materials.new(mat_name)
    mat.diffuse_color = (*base_rgb, base_alpha)
    mat.roughness = base_rough
    meta = MATERIAL_CATALOG[canonical]
    mat['ne_material'] = canonical
    mat['ne_family'] = eff_family
    mat['ne_label'] = meta.label
    mat['ne_description'] = meta.description
    mat['ne_measured'] = spec.measured
    mat['ne_base_color'] = list(base_rgb)
    mat['ne_base_roughness'] = float(base_rough)

    tree = mat.node_tree
    bsdf = tree.nodes['Principled BSDF']
    out_node = next(n for n in tree.nodes if n.type == 'OUTPUT_MATERIAL')
    g = Graph(tree)

    inputs = {'Scale': 1.0}
    if texture_frame is not None:
        inputs['Assembly'] = g.node('ShaderNodeTexCoord', object=texture_frame).outputs['Object']
    coord = g.node('ShaderNodeGroup', inputs, node_tree=_grp_coord(texture_frame is not None), name='NE_Coord')
    co = coord.outputs

    # Optional bespoke artwork image (e.g., artisan book spine lettering or gilt blotter).
    img_col = img_rough = img_bump = None
    if image_map is not None:
        img_col = g.node('ShaderNodeTexImage', image=image_map, name='NE_Artwork').outputs['Color']
    if rough_map is not None:
        img_rough = g.node('ShaderNodeTexImage', image=rough_map, name='NE_RoughMap').outputs['Color']
    if bump_map is not None:
        img_bump = g.node('ShaderNodeTexImage', image=bump_map, name='NE_BumpMap').outputs['Color']

    fam_col = _rgba(base_rgb)
    fam_rough = base_rough
    fam_metal = base_metal
    fam_coat = 0.0
    fam_coat_r = 0.14
    fam_normal = None
    fam_sheen = 0.0
    fam_sheen_r = 0.5
    fam_alpha = base_alpha
    edge_tint = _rgba(kw.get('edge_color', tuple(min(1.0, c * 1.28 + 0.04) for c in base_rgb)))

    # ── Build family-specific shared group instance ─────────────────────────
    if eff_family == 'wood':
        fam = g.node('ShaderNodeGroup', {
            'Base Color': _rgba(base_rgb), 'Roughness': base_rough,
            'Pos': co['Pos'], 'ObjNormal': co['ObjNormal'], 'Seed': co['Seed'], 'Close': co['Close'],
            'Ring Width': kw['ring_width'], 'Ring Contrast': kw['ring_contrast'],
            'Pore Strength': kw['pore_strength'], 'Pore Ring Bias': kw['pore_ring_bias'],
            'Ray Strength': kw['ray_strength'], 'Knot Strength': kw['knot_strength'],
            'Board Width': kw['board_width'], 'Polish': kw['polish'],
            'Bump Strength': kw['bump_strength'],
        }, node_tree=_grp_wood(), name='NE_Family')
        fam_col, fam_rough, fam_coat, fam_normal = (
            fam.outputs['Base Color'], fam.outputs['Roughness'], fam.outputs['Coat Weight'], fam.outputs['Normal'])
        fam_coat_r = 0.16

    elif eff_family == 'planks':
        fam = g.node('ShaderNodeGroup', {
            'Base Color': _rgba(base_rgb), 'Roughness': base_rough,
            'Planar': co['Planar'], 'ObjNormal': co['ObjNormal'], 'Close': co['Close'],
            'Plank Width': kw['plank_width'], 'Plank Length': kw['plank_length'],
            'Seam Width': kw['seam_width'], 'Polish': kw['polish'],
        }, node_tree=_grp_planks(), name='NE_Family')
        fam_col, fam_rough, fam_coat, fam_normal = (
            fam.outputs['Base Color'], fam.outputs['Roughness'], fam.outputs['Coat Weight'], fam.outputs['Normal'])
        fam_coat_r = 0.18

    elif eff_family == 'wainscot':
        fam = g.node('ShaderNodeGroup', {
            'Base Color': _rgba(base_rgb), 'Roughness': base_rough,
            'Planar': co['Planar'], 'ObjNormal': co['ObjNormal'], 'Close': co['Close'],
            'Bay Width': kw['bay_width'], 'Polish': kw['polish'],
        }, node_tree=_grp_wainscot(), name='NE_Family')
        fam_col, fam_rough, fam_coat, fam_normal = (
            fam.outputs['Base Color'], fam.outputs['Roughness'], fam.outputs['Coat Weight'], fam.outputs['Normal'])
        fam_coat_r = 0.16

    elif eff_family == 'bark':
        fam = g.node('ShaderNodeGroup', {
            'Base Color': _rgba(base_rgb), 'Roughness': base_rough,
            'RandPos': co['RandPos'], 'WorldNormal': co['WorldNormal'],
            'Ridge Scale': kw['ridge_scale'], 'Moss Amount': kw['moss_amount'],
            'Cross Crack': kw.get('cross_crack', 0.72), 'Plate Flake': kw.get('plate_flake', 0.0),
            'Fissure Depth': kw.get('fissure_depth', 0.88),
        }, node_tree=_grp_bark(), name='NE_Family')
        fam_col, fam_rough, fam_normal = fam.outputs['Base Color'], fam.outputs['Roughness'], fam.outputs['Normal']
        bsdf.inputs['Diffuse Roughness'].default_value = 0.82
        bsdf.inputs['Specular IOR Level'].default_value = 0.12

    elif eff_family == 'bamboo':
        fam = g.node('ShaderNodeGroup', {
            'Base Color': _rgba(base_rgb), 'Roughness': base_rough, 'Pos': co['Planar'],
            'Node Spacing': kw['node_spacing'], 'Polish': kw['polish'],
        }, node_tree=_grp_bamboo(), name='NE_Family')
        fam_col, fam_rough, fam_coat, fam_normal = (
            fam.outputs['Base Color'], fam.outputs['Roughness'], fam.outputs['Coat Weight'], fam.outputs['Normal'])
        fam_coat_r = 0.14

    elif eff_family == 'masonry':
        alt_rgb = kw['alt_color']
        m_rgb = _normalize_rgb(mortar_color, kw['mortar_color']) if mortar_color is not None else kw['mortar_color']
        # Scale alternate block & mortar colours proportionally if engine supplied a custom stone tint.
        if color is not None:
            ratio = tuple(b / max(a, 1e-4) for a, b in zip(spec.color, base_rgb))
            alt_rgb = tuple(min(1.0, c * r) for c, r in zip(alt_rgb, ratio))
            if mortar_color is None:
                m_rgb = tuple(min(1.0, c * r) for c, r in zip(m_rgb, ratio))
        fam = g.node('ShaderNodeGroup', {
            'Base Color': _rgba(base_rgb), 'Alt Color': _rgba(alt_rgb), 'Mortar Color': _rgba(m_rgb),
            'Roughness': base_rough, 'Mortar Roughness': kw['mortar_rough'],
            'Planar': co['Planar'], 'RandPos': co['RandPos'], 'WorldNormal': co['WorldNormal'],
            'Width': kw['width'], 'Height': kw['height'], 'Mortar': kw['mortar'],
            'Mortar Smooth': kw['smooth'], 'Edge Warp': kw['edge_warp'],
            'Bump Depth': kw['bump_depth'], 'Coat': kw['coat'], 'Chip Grain': kw['chip_grain'],
            'Offset': kw['offset'], 'Tool Marks': kw.get('tool_marks', 0.0),
            'Level Step': kw.get('level_step', 0.25), 'Water Stains': kw.get('water_stains', 0.0),
            'Vary Courses': kw.get('vary_courses', 0.0),
        }, node_tree=_grp_masonry(), name='NE_Family')
        fam_col, fam_rough, fam_coat, fam_normal = (
            fam.outputs['Base Color'], fam.outputs['Roughness'], fam.outputs['Coat Weight'], fam.outputs['Normal'])
        bsdf.inputs['Diffuse Roughness'].default_value = 0.82 if canonical != 'tile' else 0.15
        bsdf.inputs['Specular IOR Level'].default_value = 0.16 if canonical != 'tile' else 0.45

    elif eff_family == 'stone':
        # wetSlate already represents wet rain-darkened stone in the engine: lift its dry-stone input so
        # the default wet look matches engine wetSlate colour while Dry preset lightens cleanly!
        stone_rgb = tuple(min(1.0, c * 2.55) for c in base_rgb) if canonical == 'wetSlate' else base_rgb
        fam = g.node('ShaderNodeGroup', {
            'Base Color': _rgba(stone_rgb), 'Roughness': base_rough,
            'RandPos': co['RandPos'], 'WorldNormal': co['WorldNormal'], 'Close': co['Close'],
            'Strata': kw['strata'], 'Strata Scale': kw['strata_scale'],
            'Chalk': kw['chalk'], 'Puddles': kw['puddles'],
            'Flagstone': kw.get('flagstone', 0.0), 'Bump Strength': kw['bump_strength'],
            'Tool Marks': kw.get('tool_marks', 0.0), 'Weathering': kw.get('weathering', 0.0),
            'Water Stains': kw.get('water_stains', 0.0),
        }, node_tree=_grp_stone(), name='NE_Family')
        fam_col, fam_rough, fam_coat, fam_coat_r, fam_normal = (
            fam.outputs['Base Color'], fam.outputs['Roughness'], fam.outputs['Coat Weight'],
            fam.outputs['Coat Roughness'], fam.outputs['Normal'])
        bsdf.inputs['Diffuse Roughness'].default_value = (
            0.96 if canonical == 'sandstone' else (0.86 if canonical == 'clay' else 0.62)
        )
        bsdf.inputs['Specular IOR Level'].default_value = (
            0.62 if canonical == 'wetSlate' else (
                0.035 if canonical == 'sandstone' else (0.14 if canonical in ('clay', 'slateBoard') else 0.30)
            )
        )

    elif eff_family == 'marble':
        vein_rgb = kw['vein_color']
        if color is not None:
            ratio = tuple(b / max(a, 1e-4) for a, b in zip(spec.color, base_rgb))
            vein_rgb = tuple(min(1.0, c * r) for c, r in zip(vein_rgb, ratio))
        fam = g.node('ShaderNodeGroup', {
            'Base Color': _rgba(base_rgb), 'Vein Color': _rgba(vein_rgb),
            'Roughness': base_rough, 'RandPos': co['RandPos'], 'Vein Strength': kw['vein_strength'],
        }, node_tree=_grp_marble(), name='NE_Family')
        fam_col, fam_rough, fam_coat, fam_normal = (
            fam.outputs['Base Color'], fam.outputs['Roughness'], fam.outputs['Coat Weight'], fam.outputs['Normal'])
        fam_coat_r = 0.08
        bsdf.inputs['Subsurface Weight'].default_value = kw['sss']
        bsdf.inputs['Subsurface Radius'].default_value = (0.008, 0.007, 0.006)
        bsdf.inputs['Subsurface Scale'].default_value = 1.0

    elif eff_family == 'terrazzo':
        fam = g.node('ShaderNodeGroup', {
            'Base Color': _rgba(base_rgb), 'Roughness': base_rough,
            'Planar': co['Planar'], 'RandPos': co['RandPos'], 'Close': co['Close'],
            'Slab Size': kw['slab_size'], 'Chip Scale A': kw['chip_scale_a'], 'Chip Scale B': kw['chip_scale_b'],
        }, node_tree=_grp_terrazzo(), name='NE_Family')
        fam_col, fam_rough, fam_coat, fam_normal = (
            fam.outputs['Base Color'], fam.outputs['Roughness'], fam.outputs['Coat Weight'], fam.outputs['Normal'])
        fam_coat_r = 0.14

    elif eff_family == 'plaster':
        fam = g.node('ShaderNodeGroup', {
            'Base Color': _rgba(base_rgb), 'Roughness': base_rough,
            'RandPos': co['RandPos'], 'WorldNormal': co['WorldNormal'],
            'Trowel Scale': kw['trowel_scale'], 'Sand Scale': kw['sand_scale'],
            'Craze': kw.get('craze', 0.42), 'Water Stains': kw.get('water_stains', 0.0),
        }, node_tree=_grp_plaster(), name='NE_Family')
        fam_col, fam_rough, fam_normal = fam.outputs['Base Color'], fam.outputs['Roughness'], fam.outputs['Normal']
        bsdf.inputs['Diffuse Roughness'].default_value = 0.88
        bsdf.inputs['Specular IOR Level'].default_value = 0.12

    elif eff_family == 'metal':
        fam = g.node('ShaderNodeGroup', {
            'Base Color': _rgba(base_rgb), 'Tarnish Color': _rgba(kw['tarnish_color']),
            'Roughness': base_rough, 'Metallic': base_metal, 'RandPos': co['RandPos'],
            'Tarnish Amount': kw['tarnish_amount'], 'Patina Patch': kw.get('patina_patch', 0.15),
            'Brush Strength': kw['brush_strength'], 'Cast Strength': kw['cast_strength'],
        }, node_tree=_grp_metal(), name='NE_Family')
        fam_col, fam_rough, fam_metal, fam_normal = (
            fam.outputs['Base Color'], fam.outputs['Roughness'], fam.outputs['Metallic'], fam.outputs['Normal'])
        bsdf.inputs['Anisotropic'].default_value = kw['aniso']

    elif eff_family == 'cloth':
        c_pitch = kw.get('pitch', 0.0008)
        c_twill = kw.get('twill', 0.0)
        c_velvet = kw.get('velvet', 0.0)
        c_knit = kw.get('knit', 0.0)
        c_sheen = kw.get('sheen', 0.45)
        c_slub = kw.get('slub', 0.20)
        if surface_override == 'knit':
            c_pitch, c_twill, c_velvet, c_knit, c_sheen, c_slub = 0.0012, 0.0, 0.0, 1.0, 0.68, 0.12
        elif surface_override == 'cotton':
            c_pitch, c_twill, c_velvet, c_knit, c_sheen, c_slub = 0.00046, 0.0, 0.0, 0.0, 0.22, 0.04
        fam = g.node('ShaderNodeGroup', {
            'Base Color': _rgba(base_rgb), 'Roughness': base_rough,
            'Planar': co['Planar'], 'RandPos': co['RandPos'], 'Close': co['Close'],
            'Pitch': c_pitch, 'Twill': c_twill, 'Velvet': c_velvet, 'Knit': c_knit,
            'Sheen': c_sheen, 'Slub': c_slub,
        }, node_tree=_grp_cloth(), name='NE_Family')
        fam_col, fam_rough, fam_sheen, fam_sheen_r, fam_normal = (
            fam.outputs['Base Color'], fam.outputs['Roughness'], fam.outputs['Sheen Weight'],
            fam.outputs['Sheen Roughness'], fam.outputs['Normal'])
        bsdf.inputs['Diffuse Roughness'].default_value = 0.72
        bsdf.inputs['Specular IOR Level'].default_value = 0.14
        tint = (0.19, 0.065, 0.08) if canonical == 'velvet' else tuple(min(1.0, c * 1.28 + 0.12) for c in base_rgb)
        bsdf.inputs['Sheen Tint'].default_value = _rgba(tint)

    elif eff_family == 'hair':
        fam = g.node('ShaderNodeGroup', {
            'Base Color': _rgba(base_rgb), 'Roughness': max(0.32, min(0.62, base_rough)),
            'Pos': co['Pos'], 'RandPos': co['RandPos'], 'Close': co['Close'],
            'Strand Scale': 165.0, 'Sheen': 0.36,
        }, node_tree=_grp_hair(), name='NE_Family')
        fam_col, fam_rough, fam_coat, fam_coat_r, fam_normal = (
            fam.outputs['Base Color'], fam.outputs['Roughness'], fam.outputs['Coat Weight'],
            fam.outputs['Coat Roughness'], fam.outputs['Normal'])
        bsdf.inputs['Anisotropic'].default_value = 0.62
        bsdf.inputs['Specular IOR Level'].default_value = 0.34

    elif eff_family == 'leather':
        fam = g.node('ShaderNodeGroup', {
            'Base Color': _rgba(base_rgb), 'Roughness': base_rough,
            'RandPos': co['RandPos'], 'Close': co['Close'],
            'Pebble Scale': kw['pebble_scale'], 'Crease Amount': kw['crease_amount'], 'Coat': kw['coat'],
        }, node_tree=_grp_leather(), name='NE_Family')
        fam_col, fam_rough, fam_coat, fam_normal = (
            fam.outputs['Base Color'], fam.outputs['Roughness'], fam.outputs['Coat Weight'], fam.outputs['Normal'])
        fam_coat_r = 0.28
        bsdf.inputs['Specular IOR Level'].default_value = 0.34

    elif eff_family == 'paper':
        fam = g.node('ShaderNodeGroup', {
            'Base Color': _rgba(base_rgb), 'Roughness': base_rough,
            'Planar': co['Planar'], 'RandPos': co['RandPos'], 'Close': co['Close'],
            'Rule Strength': kw['rule_strength'], 'Leaf Strength': kw['leaf_strength'],
        }, node_tree=_grp_paper(), name='NE_Family')
        fam_col, fam_rough, fam_normal = fam.outputs['Base Color'], fam.outputs['Roughness'], fam.outputs['Normal']
        bsdf.inputs['Diffuse Roughness'].default_value = 0.62
        bsdf.inputs['Specular IOR Level'].default_value = 0.20
        if kw['sss'] > 0.0:
            bsdf.inputs['Subsurface Weight'].default_value = kw['sss']
            bsdf.inputs['Subsurface Radius'].default_value = (0.0025, 0.0020, 0.0014)
            bsdf.inputs['Subsurface Scale'].default_value = 1.0
            bsdf.inputs['Thin Wall'].default_value = False
            mat.use_thickness_from_shadow = False

    elif eff_family == 'translucent':
        fam = g.node('ShaderNodeGroup', {
            'Base Color': _rgba(base_rgb), 'Roughness': base_rough,
            'RandPos': co['RandPos'], 'Vein Strength': kw['vein_strength'], 'Coat': kw['coat'],
        }, node_tree=_grp_translucent(), name='NE_Family')
        fam_col, fam_rough, fam_coat, fam_normal = (
            fam.outputs['Base Color'], fam.outputs['Roughness'], fam.outputs['Coat Weight'], fam.outputs['Normal'])
        fam_coat_r = kw['coat_rough']
        if canonical == 'foliage':
            bsdf.inputs['Specular IOR Level'].default_value = 0.28
        if kw['sss_weight'] > 0.0:
            bsdf.inputs['Subsurface Weight'].default_value = kw['sss_weight']
            bsdf.inputs['Subsurface Radius'].default_value = kw['sss_radius']
            bsdf.inputs['Subsurface Scale'].default_value = 1.0
            bsdf.inputs['Thin Wall'].default_value = kw['thin_wall']
            mat.use_thickness_from_shadow = True

    elif eff_family == 'glass':
        if kw['is_mirror']:
            fam = g.node('ShaderNodeGroup', {
                'Base Color': _rgba(base_rgb), 'Tarnish Color': _rgba(_rgb255(66, 62, 58)),
                'Roughness': base_rough, 'Metallic': base_metal, 'RandPos': co['RandPos'],
                'Tarnish Amount': 0.16, 'Patina Patch': 0.22, 'Brush Strength': 0.03, 'Cast Strength': 0.0,
            }, node_tree=_grp_metal(), name='NE_Family')
            fam_col, fam_rough, fam_metal, fam_normal = (
                fam.outputs['Base Color'], fam.outputs['Roughness'], fam.outputs['Metallic'], fam.outputs['Normal'])
        else:
            fam = g.node('ShaderNodeGroup', {
                'Base Color': _rgba(base_rgb), 'Roughness': base_rough, 'IOR': spec.ior,
                'Base Alpha': base_alpha, 'Rim Alpha': kw['rim_alpha'], 'Frost': kw['frost'],
                'RandPos': co['RandPos'],
            }, node_tree=_grp_glass(), name='NE_Family')
            fam_col, fam_rough, fam_alpha, fam_normal = (
                fam.outputs['Base Color'], fam.outputs['Roughness'], fam.outputs['Alpha'], fam.outputs['Normal'])
            fam_coat = kw.get('coat', 0.55)
            fam_coat_r = max(0.01, base_rough * 0.6)
            bsdf.inputs['Specular IOR Level'].default_value = kw.get('spec', 0.60)

    elif eff_family == 'emitter':
        e_base, e_emit, e_str, e_fall = base_rgb, emit_rgb, emit_str, kw['edge_falloff']
        # Translucent backlit milk-glass lamp globes: keep exact white/ivory Base Color (never yellow in Calm!),
        # and gently warm ONLY the lit emission toward antique cream under AgX.
        if canonical == 'lampGlass' and is_transp and base_alpha >= 0.45 and emit_str > 0.0:
            e_emit = (min(1.0, emit_rgb[0] * 1.03), emit_rgb[1] * 0.87, emit_rgb[2] * 0.54)
            e_str = emit_str * 1.08
            e_fall = min(e_fall, 0.24)
        fam = g.node('ShaderNodeGroup', {
            'Base Color': _rgba(e_base), 'Emit Color': _rgba(e_emit),
            'Emit Strength': e_str, 'Roughness': base_rough,
            'RandPos': co['RandPos'], 'WorldNormal': co['WorldNormal'],
            'Mode': kw['mode'], 'Edge Falloff': e_fall,
            'Ash': kw.get('ash', 0.62), 'Heat': kw.get('heat', 1.0),
            'Breath': kw.get('breath', 0.38), 'Breath Phase': 0.50,
        }, node_tree=_grp_emitter(), name='NE_Family')
        fam_col, fam_rough, fam_normal = fam.outputs['Base Color'], fam.outputs['Roughness'], fam.outputs['Normal']
        fam_coat = kw.get('coat', 0.0)
        fam_coat_r = 0.10
        if canonical == 'ember':
            bsdf.inputs['Diffuse Roughness'].default_value = 0.88
            bsdf.inputs['Specular IOR Level'].default_value = 0.10
        g.connect(fam.outputs['Emission Color'], bsdf.inputs['Emission Color'])
        g.connect(fam.outputs['Emission Strength'], bsdf.inputs['Emission Strength'])

    else:  # 'neutral' (architectural matte/satin, painted wood, smooth skin)
        paint_g = 1.0 if surface_override == 'painted_wood' else 0.0
        n_coat = 0.12 if (surface_override == 'painted_wood' and base_rough < 0.62) else kw.get('coat', 0.05)
        fam = g.node('ShaderNodeGroup', {
            'Base Color': _rgba(base_rgb), 'Roughness': base_rough, 'RandPos': co['RandPos'],
            'Grain Scale': kw.get('grain_scale', 48.0), 'Coat': n_coat, 'Paint Grain': paint_g,
        }, node_tree=_grp_neutral(), name='NE_Family')
        fam_col, fam_rough, fam_coat, fam_normal = (
            fam.outputs['Base Color'], fam.outputs['Roughness'], fam.outputs['Coat Weight'], fam.outputs['Normal'])
        bsdf.inputs['Diffuse Roughness'].default_value = (
            0.35 if surface_override == 'skin' else (0.30 if surface_override == 'painted_wood' else kw.get('diffuse_rough', 0.45))
        )
        if surface_override == 'skin':
            bsdf.inputs['Subsurface Weight'].default_value = 0.18
            bsdf.inputs['Subsurface Radius'].default_value = (0.012, 0.0045, 0.0022)
            bsdf.inputs['Subsurface Scale'].default_value = 1.0
            bsdf.inputs['Specular IOR Level'].default_value = 0.28
        elif canonical in ('coal', 'ash', 'ink', 'recess', 'rubber'):
            bsdf.inputs['Specular IOR Level'].default_value = 0.22
        elif canonical in ('ironGall', 'ironGallDeep', 'night'):
            bsdf.inputs['Specular IOR Level'].default_value = 0.36

    # Composite bespoke artwork image if supplied (e.g., artisan book spines/covers, gilt blotters).
    if img_col is not None:
        fam_col = img_col
    if img_rough is not None:
        fam_rough = g.split(img_rough)[0]
    if orm_map is not None:
        packed = g.node('ShaderNodeTexImage', image=orm_map, name='NE_ORM').outputs['Color']
        occlusion, fam_rough, fam_metal = g.split(packed)
        fam_col = g.vec('SCALE', fam_col, occlusion)
    if normal_map is not None:
        normals = g.node('ShaderNodeTexImage', image=normal_map, name='NE_NormalMap').outputs['Color']
        fam_normal = g.node('ShaderNodeNormalMap', {
            'Color': normals, 'Strength': normal_strength,
        }, space='TANGENT').outputs['Normal']
    if img_bump is not None:
        fam_normal = _bump(g, g.split(img_bump)[0], distance=float(bump_scale), strength=0.32, filter_width=1.35, normal=fam_normal)

    # ── Shared SurfaceAdjust node (Tone, Warmth, Roughness, Wear, Dirt, Wetness) ────
    # Live switch for varnish/clear-coat on timber and leather (accepted "better" switch, default ON).
    if eff_family in ('wood', 'planks', 'wainscot', 'bamboo', 'leather'):
        coat_sw = g.value('Varnish and leather', 1.0)
        fam_coat = g.math('MULTIPLY', fam_coat, coat_sw)

    # Live switch for velvet & wool grazing sheen (accepted "better" switch, default ON).
    if eff_family == 'cloth':
        sheen_sw = g.value('Velvet and wool sheen', 1.0)
        fam_sheen = g.math('MULTIPLY', fam_sheen, sheen_sw)

    adj = g.node('ShaderNodeGroup', {
        'Base Color': fam_col, 'Roughness': fam_rough, 'Metallic': fam_metal,
        'Coat Weight': fam_coat, 'Coat Roughness': fam_coat_r,
        'Porosity': spec.porosity, 'AO Distance': ao_distance, 'Edge Tint': edge_tint,
        'RandPos': co['RandPos'], 'WorldNormal': co['WorldNormal'],
    }, node_tree=_grp_surface_adjust(ao_strength is not None), name='NE_SurfaceAdjust')
    if ao_strength is not None:
        adj.inputs['AO Strength'].default_value = ao_strength

    bsdf.inputs['IOR'].default_value = spec.ior
    g.connect(adj.outputs['Base Color'], bsdf.inputs['Base Color'])
    g.connect(adj.outputs['Roughness'], bsdf.inputs['Roughness'])
    g.connect(fam_metal, bsdf.inputs['Metallic'])
    g.connect(adj.outputs['Coat Weight'], bsdf.inputs['Coat Weight'])
    g.connect(adj.outputs['Coat Roughness'], bsdf.inputs['Coat Roughness'])
    g.connect(fam_sheen, bsdf.inputs['Sheen Weight'])
    g.connect(fam_sheen_r, bsdf.inputs['Sheen Roughness'])
    if fam_normal is not None:
        g.connect(fam_normal, bsdf.inputs['Normal'])

    # Preserve non-zero emission colour even when emission strength is 0 so later keyframes glow in hue.
    if eff_family != 'emitter' and (emit_str > 0.0 or any(c > 1e-6 for c in emit_rgb)):
        bsdf.inputs['Emission Color'].default_value = _rgba(emit_rgb)
        bsdf.inputs['Emission Strength'].default_value = emit_str / float(LUMENS_PER_WATT)

    # ── Glass refraction, translucent backlit emitters & quiet zero-diffuse glazing ──
    if is_transp:
        is_shadow = g.node('ShaderNodeLightPath').outputs['Is Shadow Ray']
        shadow_col = _rgba(tuple(min(1.0, 0.86 + 0.12 * c) for c in base_rgb))
        shadow_tr = g.node('ShaderNodeBsdfTransparent', {'Color': shadow_col}).outputs[0]

        if eff_family == 'emitter':
            # Translucent backlit milk-glass lamp globes (`base_alpha >= 0.45`): keep DITHERED depth-writing
            # so enclosed flames stay strictly inside/behind the front wall, keep shadow-ray transparency so
            # internal lamp light escapes freely, and set Alpha = 1.0 + thin-wall SSS so EEVEE produces
            # ZERO stochastic alpha-dither grain across the lit milk-glass surface!
            is_milk_globe = canonical == 'lampGlass' and base_alpha >= 0.45
            mat.surface_render_method = 'DITHERED' if base_alpha >= 0.45 else 'BLENDED'
            mat.show_transparent_back = False
            mat.use_transparent_shadow = True
            bsdf.inputs['Alpha'].default_value = 1.0 if is_milk_globe else base_alpha
            if is_milk_globe:
                bsdf.inputs['Subsurface Weight'].default_value = 0.24
                bsdf.inputs['Subsurface Radius'].default_value = (0.014, 0.011, 0.008)
                bsdf.inputs['Subsurface Scale'].default_value = 1.0
                bsdf.inputs['Thin Wall'].default_value = True
            final = g.node('ShaderNodeMixShader', {0: is_shadow, 1: bsdf.outputs[0], 2: shadow_tr}).outputs[0]
            g.connect(final, out_node.inputs['Surface'])
        else:
            use_refract = bool(kw.get('refract', False)) if spec.family == 'glass' else False
            mat.use_raytrace_refraction = True
            mat.use_transparent_shadow = True
            mat.thickness_mode = kw.get('thick_mode', 'SLAB') if spec.family == 'glass' else 'SLAB'

            # Per-object refraction thickness (`obj['ne_thickness']` in metres) with material default fallback.
            mat_thick = g.value('NE_GlassThickness', float(kw.get('thickness', 0.005)))
            obj_thick = g.node('ShaderNodeAttribute', attribute_type='OBJECT', attribute_name='ne_thickness').outputs['Fac']
            has_obj_thick = g.math('GREATER_THAN', obj_thick, 0.0001)
            eff_thick = g.math('ADD', g.math('MULTIPLY', has_obj_thick, obj_thick),
                               g.math('MULTIPLY', g.math('SUBTRACT', 1.0, has_obj_thick), mat_thick))
            g.connect(eff_thick, out_node.inputs['Thickness'])

            if use_refract:
                # EEVEE raytraced refraction requires DITHERED + Transmission Weight > 0 + Alpha = 1.0.
                mat.surface_render_method = 'DITHERED'
                bsdf.inputs['Transmission Weight'].default_value = float(kw.get('transmission', 0.96))
                bsdf.inputs['Alpha'].default_value = 1.0
                real_glass = g.value('Real glass', 1.0)
                # Optional fallback non-refractive dielectric when Real glass is toggled to 0.
                clear_tr = g.node('ShaderNodeBsdfTransparent', {'Color': shadow_col}).outputs[0]
                gloss = g.node('ShaderNodeBsdfGlossy', {
                    'Color': adj.outputs['Base Color'], 'Roughness': adj.outputs['Roughness'], 'Normal': fam_normal,
                }).outputs[0]
                fallback = g.node('ShaderNodeMixShader', {0: fam_alpha, 1: clear_tr, 2: gloss}).outputs[0]
                mixed = g.node('ShaderNodeMixShader', {0: real_glass, 1: fallback, 2: bsdf.outputs[0]}).outputs[0]
                final = g.node('ShaderNodeMixShader', {0: is_shadow, 1: mixed, 2: shadow_tr}).outputs[0]
                g.connect(final, out_node.inputs['Surface'])
            else:
                # Quiet dark glazing (`nightGlass`, `fresnelGlass`): zero-diffuse Fresnel reflection, no white veil!
                mat.surface_render_method = 'BLENDED'
                mat.show_transparent_back = False
                pane_tr = g.node('ShaderNodeBsdfTransparent', {
                    'Color': _rgba(tuple(min(1.0, 0.90 + 0.08 * c) for c in base_rgb)),
                }).outputs[0]
                gloss = g.node('ShaderNodeBsdfGlossy', {
                    'Color': adj.outputs['Base Color'], 'Roughness': adj.outputs['Roughness'], 'Normal': fam_normal,
                }).outputs[0]
                dielectric = g.node('ShaderNodeMixShader', {0: fam_alpha, 1: pane_tr, 2: gloss}).outputs[0]
                real_glass = g.value('Real glass', 0.0)
                glass_bsdf = g.node('ShaderNodeBsdfGlass', {
                    'Color': adj.outputs['Base Color'], 'Roughness': adj.outputs['Roughness'],
                    'IOR': spec.ior, 'Normal': fam_normal,
                }).outputs[0]
                mixed = g.node('ShaderNodeMixShader', {0: real_glass, 1: dielectric, 2: glass_bsdf}).outputs[0]
                final = g.node('ShaderNodeMixShader', {0: is_shadow, 1: mixed, 2: shadow_tr}).outputs[0]
                g.connect(final, out_node.inputs['Surface'])

            # Window panes carry the reusable Rain on panes layer (off until switched on).
            if canonical in ('nightGlass', 'nightGlassFrost'):
                attach_rain_panes(mat, amount=0.0, lightning=0.0, photometric=True)

    # Apply initial option-table values (and sync bpy PropertyGroup if registered).
    if shelters:
        _sheltered_wetness(g, shelters)
    init_vals = _default_settings(canonical, spec, settings)
    rel_keys = set(relevant_fields(canonical))
    if settings:
        rel_keys |= set(settings.keys())
    apply_vals = {k: v for k, v in init_vals.items() if k in rel_keys}
    _set_controls(mat, init_vals, initial=True)
    update_material(mat, apply_vals)
    return own.stamp(mat)


def tag_wood_mesh(mesh, axes=None, offsets=None, tones=None):
    """Assign per-vertex timber grain axis/offset/tone attributes, inferring dominant length if omitted."""
    n = len(mesh.vertices)
    if n == 0:
        return
    if axes is None:
        co = np.empty(n * 3, dtype=np.float32)
        mesh.vertices.foreach_get('co', co)
        co = co.reshape(-1, 3)
        span = co.max(axis=0) - co.min(axis=0)
        axis = np.zeros(3, dtype=np.float32)
        axis[int(np.argmax(span))] = 1.0
        axes = np.broadcast_to(axis, (n, 3))
    if offsets is None:
        offsets = np.zeros((n, 3), dtype=np.float32)
    if tones is None:
        tones = np.ones(n, dtype=np.float32)
    tag_boards(mesh, axes, offsets, tones)


def set_glass_thickness(target, thickness_mm, *, mode=None):
    """Set per-object (`obj['ne_thickness']`) or per-material EEVEE refraction thickness in millimetres."""
    m_val = max(0.0005, float(thickness_mm) / 1000.0)
    if isinstance(target, bpy.types.Object):
        target['ne_thickness'] = m_val
        if mode is not None and target.type == 'MESH':
            for mat in target.data.materials:
                if mat and mat.use_raytrace_refraction:
                    mat.thickness_mode = mode
    elif isinstance(target, bpy.types.Material):
        tn = target.node_tree.nodes.get('NE_GlassThickness') if target.node_tree else None
        if tn is not None:
            tn.outputs[0].default_value = m_val
        if mode is not None:
            target.thickness_mode = mode
    return m_val


def drinking_glass_mesh(name='DrinkingGlass', *, style='tumbler', height=0.108, rim_radius=0.041,
                        wall=0.0036, foot=0.018, segs=64):
    """Lathed hollow drinking glass or stemmed goblet with real wall thickness, bright rounded rim and thick foot."""
    h, r_rim, w, f = float(height), float(rim_radius), max(0.0018, float(wall)), max(0.006, float(foot))
    if style == 'goblet':
        # Turned foot disc, slender stem, smoothly curved tulip bowl with rounded bright lip and interior cavity.
        rb = r_rim * 0.86
        prof = [
            (0.0, 0.001), (rb * 0.85, 0.001), (rb, 0.0), (rb * 1.01, 0.004), (rb * 0.65, 0.009),
            (0.0068, 0.016), (0.0046, h * 0.34), (0.0052, h * 0.44), (0.0095, h * 0.49),
            (r_rim * 0.50, h * 0.53), (r_rim * 0.82, h * 0.58), (r_rim * 0.99, h * 0.65),
            (r_rim * 1.05, h * 0.74), (r_rim * 1.03, h * 0.86), (r_rim * 1.005, h * 0.96),
            (r_rim, h - 0.0008), (r_rim - w * 0.45, h), (r_rim - w * 0.95, h - 0.0010),
            (r_rim * 1.005 - w, h * 0.96), (r_rim * 1.03 - w, h * 0.86), (r_rim * 1.05 - w, h * 0.74),
            (r_rim * 0.99 - w, h * 0.65), (r_rim * 0.82 - w * 1.1, h * 0.585),
            (r_rim * 0.48 - w * 1.1, h * 0.545), (0.010, h * 0.525), (0.0, h * 0.522),
        ]
    else:
        # Heavy tumbler: chamfered solid foot, tapered side wall, rounded rim lip, deep cavity down to thick foot.
        r0 = r_rim * 0.84
        prof = [
            (0.0, 0.0012), (r0 * 0.72, 0.0012), (r0 * 0.92, 0.0), (r0 * 0.98, 0.0006),
            (r0 * 1.01, 0.0035), (r0 * 1.03, f), (r_rim, h - 0.008), (r_rim * 1.005, h - 0.0025),
            (r_rim - w * 0.20, h - 0.0005), (r_rim - w * 0.50, h), (r_rim - w * 0.80, h - 0.0005),
            (r_rim - w, h - 0.0025), (r_rim - w, h - 0.008),
            (r0 * 1.03 - w * 1.1, f + 0.006), (r0 * 0.92 - w, f + 0.0015), (r0 * 0.70, f + 0.0003), (0.0, f),
        ]
    verts, faces, rings = [], [], []
    for r, z in prof:
        if r <= 1e-6:
            rings.append(('pole', len(verts)))
            verts.append((0.0, 0.0, z))
        else:
            start = len(verts)
            for j in range(segs):
                a = math.tau * j / segs
                verts.append((r * math.cos(a), r * math.sin(a), z))
            rings.append(('ring', start))
    for k in range(len(rings) - 1):
        t0, i0 = rings[k]
        t1, i1 = rings[k + 1]
        if t0 == 'pole' and t1 == 'ring':
            for j in range(segs):
                n = (j + 1) % segs
                faces.append((i0, i1 + n, i1 + j))
        elif t0 == 'ring' and t1 == 'pole':
            for j in range(segs):
                n = (j + 1) % segs
                faces.append((i0 + j, i0 + n, i1))
        elif t0 == 'ring' and t1 == 'ring':
            for j in range(segs):
                n = (j + 1) % segs
                faces.append((i0 + j, i0 + n, i1 + n, i1 + j))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.shade_smooth()
    return own.stamp(mesh)


BARK_PRESETS = {
    'Oak':   {'color': _rgb255(54, 47, 37),  'ridge_scale': 54.0, 'moss_amount': 0.54, 'cross_crack': 0.76, 'plate_flake': 0.0, 'fissure_depth': 0.94},
    'Plane': {'color': _rgb255(68, 56, 46),  'ridge_scale': 18.0, 'moss_amount': 0.14, 'cross_crack': 0.28, 'plate_flake': 0.85, 'fissure_depth': 0.50},
    'Pine':  {'color': _rgb255(44, 31, 21),  'ridge_scale': 62.0, 'moss_amount': 0.08, 'cross_crack': 0.58, 'plate_flake': 0.0, 'fissure_depth': 0.52},
}


def bark_material(species='Oak', *, settings=None, label=None):
    """Build a procedural bark material for `Oak`, `Plane` or `Pine` sharing the single `NE_Bark` group."""
    if species not in BARK_PRESETS:
        raise ValueError(f'Unknown bark species: {species}')
    p = BARK_PRESETS[species]
    mat = material('bark', color=p['color'], settings=settings, label=label or f'Bark_{species}')
    update_material(mat, {k: p[k] for k in ('ridge_scale', 'moss_amount', 'cross_crack', 'plate_flake', 'fissure_depth')})
    return mat


def bark_silhouette(obj, *, depth=0.011, ridges=18, seed=1.3):
    """Displace a tree trunk mesh along radial normals with wandering, flat-topped bark relief & broken silhouette."""
    if obj is None or obj.type != 'MESH' or not obj.data.vertices:
        return obj
    me = obj.data
    n = len(me.vertices)
    co = np.empty(n * 3, dtype=np.float32)
    me.vertices.foreach_get('co', co)
    pts = co.reshape(-1, 3)
    ang = np.arctan2(pts[:, 1], pts[:, 0])
    rad = np.hypot(pts[:, 0], pts[:, 1])
    z = pts[:, 2]
    # Meandering anastomosing flutes with flattened plateau crests (no uniform parallel round ribs).
    wander = 0.42 * np.sin(z * 2.1 + ang * 2.0 + seed) + 0.24 * np.cos(z * 3.7 - ang * 3.0 - seed)
    w1 = np.abs(np.sin(ang * (ridges * 0.5) + wander))
    w2 = np.abs(np.sin(ang * (ridges * 0.78) - 0.85 * wander + 0.9))
    fiss = np.minimum(w1, w2)
    # Steep narrow furrow -> flat plateau (clamped at 0.35 -> 1.0, never a sinusoidal stick!).
    plateau = np.clip((fiss - 0.08) / 0.24, 0.0, 1.0)
    gnarl = 0.42 * np.sin(ang * 4.0 + z * 1.2 + seed) * np.cos(z * 1.9 - seed) + 0.22 * np.cos(ang * 7.0 - z * 2.4 + seed)
    disp = float(depth) * (0.72 * plateau + gnarl)
    safe_r = np.maximum(rad, 1e-5)
    mask = np.clip((rad - 0.005) / 0.02, 0.0, 1.0)
    pts[:, 0] += (pts[:, 0] / safe_r) * disp * mask
    pts[:, 1] += (pts[:, 1] / safe_r) * disp * mask
    me.vertices.foreach_set('co', pts.ravel())
    me.update()
    me.shade_smooth()
    return obj


# ── Hearth Embers: True-Unit Presets, Loopable Breathing & Chunky Charcoal Geometry ──

EMBER_PRESETS = {
    'Default':     {'ash': 62.0, 'heat': 100.0, 'breath': 38.0, 'loop_length': 8.0},
    'Smouldering': {'ash': 74.0, 'heat': 72.0,  'breath': 28.0, 'loop_length': 10.0},
    'Stoked':      {'ash': 42.0, 'heat': 148.0, 'breath': 52.0, 'loop_length': 5.0},
    'Dying':       {'ash': 86.0, 'heat': 32.0,  'breath': 18.0, 'loop_length': 12.0},
    'Still':       {'ash': 62.0, 'heat': 100.0, 'breath': 0.0,  'loop_length': 8.0},
}


def ember_material(preset='Default', *, settings=None, label=None, scene=None):
    """Build a hearth ember material (`Default`, `Smouldering`, `Stoked`, `Dying`, `Still`) with loopable draft breath."""
    if preset not in EMBER_PRESETS:
        raise ValueError(f'Unknown ember preset: {preset}')
    p = EMBER_PRESETS[preset]
    mat = material('ember', settings=settings, label=label or f'Ember_{preset}')
    update_material(mat, {'ash': p['ash'], 'heat': p['heat'], 'breath': p['breath']})
    if p['breath'] > 0.0:
        ember_breath(mat, amount=p['breath'], loop_length=p['loop_length'], scene=scene)
    return mat


def ember_breath(mat, *, amount=38.0, loop_length=8.0, phase_offset=0.0, scene=None):
    """Attach an exact loopable sinusoidal draft-breathing driver to an ember material (`loop_length` in seconds)."""
    if not mat or not mat.node_tree:
        return None
    fam = mat.node_tree.nodes.get('NE_Family')
    if fam is None or 'Breath Phase' not in fam.inputs:
        return None
    fam.inputs['Breath'].default_value = max(0.0, min(1.0, float(amount) / 100.0))
    sc = scene or bpy.context.scene
    fps = float(sc.render.fps) / float(sc.render.fps_base or 1.0) if sc else 24.0
    start = int(sc.frame_start) if sc else 1
    loop_frames = max(2, int(round(max(0.25, float(loop_length)) * fps)))
    mat['ne_ember_breath'] = float(amount)
    mat['ne_ember_loop_s'] = float(loop_length)
    mat['ne_ember_loop_frames'] = loop_frames

    sock = fam.inputs['Breath Phase']
    mat.node_tree.driver_remove(sock.path_from_id('default_value'))
    fcurve = sock.driver_add('default_value')
    drv = fcurve.driver
    drv.type = 'SCRIPTED'
    # Exact integer-period sine + gentle harmonic so frame(start) == frame(start + loop_frames) bit-for-bit.
    ph = float(phase_offset)
    drv.expression = (
        f'0.5 + 0.42 * sin(2.0 * pi * ((frame - {start}) / {float(loop_frames)}) + {ph:.4f})'
        f' + 0.08 * sin(4.0 * pi * ((frame - {start}) / {float(loop_frames)}) + {ph * 2.0 + 0.9:.4f})'
    )
    return loop_frames


def ember_coal_mesh(name='CharcoalChunk', *, length=0.11, radius=0.036, seed=1):
    """Build an angular, split charred wood/coal chunk with longitudinal shrinkage ridges & snapped ends."""
    rng = np.random.default_rng(int(seed))
    n_seg, n_ring = 28, 18
    verts, faces = [], []
    # Smoothly profiled split-billet cross-section: flat split side + organic fluted woody bark ribs (zero low-poly facets).
    ang_base = np.linspace(0.0, math.tau, n_seg, endpoint=False)
    split_a = float(rng.uniform(0.0, math.tau))
    sec_r = np.empty(n_seg, dtype=np.float64)
    for j, a in enumerate(ang_base):
        da = math.atan2(math.sin(a - split_a), math.cos(a - split_a))
        flat = 1.0 - 0.36 * math.exp(-(da / 0.68) ** 2)
        rib = 1.0 + 0.14 * math.sin(a * 5.0 + seed * 1.7) + 0.08 * math.cos(a * 9.0 - seed * 2.3)
        sec_r[j] = radius * flat * rib * float(rng.uniform(0.94, 1.06))
    bend_y = float(rng.uniform(-0.12, 0.12)) * length
    bend_z = float(rng.uniform(-0.08, 0.08)) * length
    for ir in range(n_ring):
        u = ir / (n_ring - 1) - 0.5  # -0.5 .. +0.5 along length
        taper = 1.0 - 0.34 * (abs(u * 2.0) ** 3.2)
        x_base = u * length
        cy = bend_y * (4.0 * u * u)
        cz = bend_z * (4.0 * u * u)
        for j in range(n_seg):
            a = float(ang_base[j])
            crag = 1.0 + 0.09 * math.cos(u * 16.0 + a * 3.0 + seed) + 0.05 * math.sin(u * 28.0 - a * 5.0)
            rr = float(sec_r[j]) * taper * crag
            jx = (float(rng.uniform(-0.04, 0.04)) * length) if (ir == 0 or ir == n_ring - 1) else 0.0
            verts.append((x_base + jx, cy + rr * math.cos(a), cz + rr * math.sin(a)))
    # End caps (snapped irregular poles).
    p0 = len(verts); verts.append((-0.51 * length, bend_y, bend_z))
    p1 = len(verts); verts.append((0.51 * length, bend_y, bend_z))
    for ir in range(n_ring - 1):
        r0, r1 = ir * n_seg, (ir + 1) * n_seg
        for j in range(n_seg):
            jn = (j + 1) % n_seg
            faces.append((r0 + j, r0 + jn, r1 + jn, r1 + j))
    for j in range(n_seg):
        jn = (j + 1) % n_seg
        faces.append((p0, jn, j))
        last = (n_ring - 1) * n_seg
        faces.append((p1, last + j, last + jn))
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    me.shade_smooth()
    return own.stamp(me)


# ── Weathered Masonry, Sandstone & Plaster Presets (incl. switchable Water Stains) ──

MASONRY_PRESETS = {
    'Default':     {'water_stains': 0.0,  'tool_marks': 10.0, 'level_step': 22.0, 'weathering': 35.0, 'craze': 42.0},
    'Pale Buff':   {'tone': 116.0, 'warmth': -22.0, 'water_stains': 0.0, 'tool_marks': 0.0, 'level_step': 20.0, 'weathering': 40.0, 'craze': 42.0},
    'Weathered':   {'water_stains': 32.0, 'tool_marks': 12.0, 'level_step': 28.0, 'weathering': 48.0, 'craze': 68.0},
    'RainStained': {'water_stains': 84.0, 'tool_marks': 10.0, 'level_step': 24.0, 'weathering': 42.0, 'craze': 58.0},
    'Fresh':       {'water_stains': 0.0,  'tool_marks': 6.0,  'level_step': 12.0, 'weathering': 18.0, 'craze': 10.0},
}


def cloth_material(kind='knit', *, color=None, roughness=None, settings=None, label=None):
    """Build a human-scale garment material (`knit`, `cotton`, `linen`, `suit`, `velvet`, `leather`)
    that stays smooth at 3 m and reveals metric fibres only in close view."""
    k = str(kind).strip().lower()
    if k == 'knit':
        return material('woolTwill', color=color, roughness=roughness or 0.90,
                        surface_override='knit', settings=settings, label=label or 'Knitted_Wool')
    if k == 'cotton':
        return material('linen', color=color, roughness=roughness or 0.82,
                        surface_override='cotton', settings=settings, label=label or 'Cotton_Shirt')
    if k in ('linen', 'suit', 'velvet', 'leather'):
        return material(k, color=color, roughness=roughness, settings=settings, label=label or k.title())
    raise ValueError(f'Unknown garment fabric kind: {kind!r}')


def hair_material(color='#3A2D25', *, roughness=0.44, settings=None, label='Hair'):
    """Build a combed human-scale hair material sharing the single `NE_Hair` node group."""
    return material('coal', color=color, roughness=roughness, surface_override='hair',
                    settings=settings, label=label)


def masonry_material(name='ashlar', preset='Default', *, settings=None, label=None):
    """Build an ashlar, brick, sandstone or plaster material with weathered stone/plaster presets & optional water stains."""
    if preset not in MASONRY_PRESETS:
        raise ValueError(f'Unknown masonry preset: {preset}')
    mat = material(name, settings=settings, label=label or f'{name}_{preset}')
    vals = dict(MASONRY_PRESETS[preset])
    # Preserve zero tool marks on materials whose spec explicitly omits dressing grooves (e.g. brick, tile, sandstone).
    if SPECS[resolve_name(name)].kw.get('tool_marks', 0.0) <= 0.0:
        vals['tool_marks'] = 0.0
    update_material(mat, vals)
    return mat
