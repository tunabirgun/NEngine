# SPDX-License-Identifier: GPL-3.0-or-later
"""Plain-English names, one-line explanations, per-material presets and relevant main settings for all 68 materials.

Kept free of `bpy` imports so sidebar builders, preset readers and tests can inspect the complete
material catalogue directly from `nengine.options`.
"""
from dataclasses import dataclass


@dataclass(frozen=True)
class MaterialMeta:
    name: str
    label: str
    description: str
    family: str
    fields: tuple
    presets: dict


# Relevant main-setting tuples (every name matches a Field in `nengine.options.MATERIAL`).
_COMMON = ('tone', 'warmth', 'roughness', 'scale', 'wear', 'dirt', 'wetness')
_WOOD_KNOTS = ('tone', 'warmth', 'roughness', 'scale', 'polish', 'knots', 'wear', 'dirt', 'wetness')
_WOOD_CLEAN = ('tone', 'warmth', 'roughness', 'scale', 'polish', 'wear', 'dirt', 'wetness')
_BARK = ('tone', 'warmth', 'roughness', 'scale', 'moss', 'fissure_depth', 'wear', 'dirt', 'wetness')
_WALL_STAIN = ('tone', 'warmth', 'roughness', 'scale', 'water_stains', 'wear', 'dirt', 'wetness')
_PAVING = ('tone', 'warmth', 'roughness', 'scale', 'puddles', 'wear', 'dirt', 'wetness')
_GLASS_FLAT = ('tone', 'roughness', 'frost', 'wear', 'dirt', 'wetness')
_GLASS_REFRACT = ('tone', 'roughness', 'thickness', 'frost', 'wear', 'dirt', 'wetness')
_GLASS_CRYSTAL = ('tone', 'roughness', 'thickness', 'wear', 'dirt', 'wetness')
_MIRROR = ('tone', 'roughness', 'wear', 'dirt', 'wetness')
_EMBER = ('tone', 'roughness', 'scale', 'ash', 'heat', 'breath', 'wear', 'dirt')
_EMITTER = ('tone', 'roughness', 'scale', 'wear', 'dirt')
_LIQUID = ('tone', 'roughness', 'dirt')


def _p_wood(polish_new=46., polish_worn=18., knots_def=8.):
    return {
        'New':  {'tone': 106., 'warmth': 0., 'roughness': 38., 'polish': polish_new, 'knots': knots_def, 'wear': 4., 'dirt': 2., 'wetness': 0.},
        'Worn': {'tone': 96., 'warmth': 0., 'roughness': 56., 'polish': polish_worn, 'knots': knots_def, 'wear': 52., 'dirt': 26., 'wetness': 0.},
        'Aged': {'tone': 84., 'warmth': -8., 'roughness': 68., 'polish': max(4., polish_worn - 10.), 'knots': knots_def, 'wear': 78., 'dirt': 48., 'wetness': 0.},
        'Damp': {'tone': 82., 'warmth': 0., 'roughness': 34., 'polish': polish_new, 'knots': knots_def, 'wear': 24., 'dirt': 24., 'wetness': 72.},
    }


def _p_wood_clean(polish_new=42., polish_worn=16.):
    return {
        'New':  {'tone': 106., 'warmth': 0., 'roughness': 38., 'polish': polish_new, 'wear': 4., 'dirt': 2., 'wetness': 0.},
        'Worn': {'tone': 94., 'warmth': 0., 'roughness': 58., 'polish': polish_worn, 'wear': 56., 'dirt': 30., 'wetness': 0.},
        'Aged': {'tone': 84., 'warmth': -8., 'roughness': 70., 'polish': max(4., polish_worn - 10.), 'wear': 80., 'dirt': 52., 'wetness': 0.},
        'Damp': {'tone': 82., 'warmth': 0., 'roughness': 34., 'polish': polish_new, 'wear': 28., 'dirt': 28., 'wetness': 70.},
    }


def _p_wall():
    return {
        'Dry':          {'tone': 100., 'warmth': 0., 'roughness': 50., 'water_stains': 0., 'wear': 24., 'dirt': 18., 'wetness': 0.},
        'New':          {'tone': 106., 'warmth': 0., 'roughness': 44., 'water_stains': 0., 'wear': 6., 'dirt': 4., 'wetness': 0.},
        'Weathered':    {'tone': 90., 'warmth': 0., 'roughness': 62., 'water_stains': 36., 'wear': 66., 'dirt': 50., 'wetness': 10.},
        'Rain-Stained': {'tone': 86., 'warmth': -6., 'roughness': 54., 'water_stains': 84., 'wear': 48., 'dirt': 42., 'wetness': 52.},
    }


def _p_metal():
    return {
        'New':       {'tone': 108., 'roughness': 32., 'wear': 4., 'dirt': 2., 'wetness': 0.},
        'Rubbed':    {'tone': 100., 'roughness': 46., 'wear': 48., 'dirt': 22., 'wetness': 0.},
        'Tarnished': {'tone': 84., 'roughness': 66., 'wear': 78., 'dirt': 64., 'wetness': 0.},
        'Wet':       {'tone': 88., 'roughness': 28., 'wear': 34., 'dirt': 28., 'wetness': 78.},
    }


def _p_cloth():
    return {
        'New':  {'tone': 106., 'roughness': 44., 'wear': 4., 'dirt': 2., 'wetness': 0.},
        'Worn': {'tone': 94., 'roughness': 60., 'wear': 56., 'dirt': 28., 'wetness': 0.},
        'Aged': {'tone': 84., 'roughness': 70., 'wear': 80., 'dirt': 52., 'wetness': 0.},
        'Damp': {'tone': 80., 'roughness': 62., 'wear': 28., 'dirt': 30., 'wetness': 75.},
    }


def _p_neutral():
    return {
        'New':  {'tone': 106., 'roughness': 42., 'wear': 4., 'dirt': 2., 'wetness': 0.},
        'Worn': {'tone': 92., 'roughness': 62., 'wear': 60., 'dirt': 36., 'wetness': 0.},
        'Damp': {'tone': 84., 'roughness': 32., 'wear': 26., 'dirt': 28., 'wetness': 74.},
    }


def _p_paper():
    return {
        'Fresh': {'tone': 106., 'roughness': 46., 'wear': 4., 'dirt': 2., 'wetness': 0.},
        'Aged':  {'tone': 92., 'roughness': 58., 'wear': 46., 'dirt': 30., 'wetness': 0.},
        'Foxed': {'tone': 84., 'roughness': 66., 'wear': 72., 'dirt': 58., 'wetness': 0.},
    }


# Complete catalogue of all 68 atelier materials (plain English name, one-line explanation, 2-4 presets, main fields).
MATERIAL_CATALOG = {
    # ── Timber (9) ──────────────────────────────────────────────────────────
    'oak': MaterialMeta(
        'oak', 'Oak', 'Quiet grey-brown engine oak boards with cathedral rings, open pores and ray flecks (Honey Oak preset available)',
        'wood', _WOOD_KNOTS, {
            'Default':   {'tone': 100., 'warmth': 0., 'roughness': 50., 'polish': 26., 'knots': 8., 'wear': 18., 'dirt': 12., 'wetness': 0.},
            'Honey Oak': {'tone': 142., 'warmth': 62., 'roughness': 44., 'polish': 34., 'knots': 8., 'wear': 12., 'dirt': 8., 'wetness': 0.},
            'Worn':      {'tone': 94., 'warmth': 0., 'roughness': 58., 'polish': 16., 'knots': 8., 'wear': 52., 'dirt': 26., 'wetness': 0.},
            'Damp':      {'tone': 82., 'warmth': 0., 'roughness': 34., 'polish': 36., 'knots': 8., 'wear': 24., 'dirt': 24., 'wetness': 72.},
        },
    ),
    'walnut': MaterialMeta(
        'walnut', 'Dark Walnut', 'Engine dark walnut timber with sweeping grain and satin polish (Warm Walnut preset available)',
        'wood', _WOOD_KNOTS, {
            'Default':     {'tone': 100., 'warmth': 0., 'roughness': 50., 'polish': 40., 'knots': 6., 'wear': 18., 'dirt': 12., 'wetness': 0.},
            'Warm Walnut': {'tone': 126., 'warmth': 48., 'roughness': 44., 'polish': 48., 'knots': 6., 'wear': 10., 'dirt': 6., 'wetness': 0.},
            'Worn':        {'tone': 94., 'warmth': 0., 'roughness': 58., 'polish': 22., 'knots': 6., 'wear': 52., 'dirt': 26., 'wetness': 0.},
            'Aged':        {'tone': 84., 'warmth': -8., 'roughness': 68., 'polish': 12., 'knots': 6., 'wear': 78., 'dirt': 48., 'wetness': 0.},
        },
    ),
    'floorboard': MaterialMeta(
        'floorboard', 'Oak Floorboards', 'Staggered oak floor planks matching engine grey-brown timber (Honey Planks preset available)',
        'planks', _WOOD_CLEAN, {
            'Default':      {'tone': 100., 'warmth': 0., 'roughness': 50., 'polish': 30., 'wear': 18., 'dirt': 12., 'wetness': 0.},
            'Honey Planks': {'tone': 142., 'warmth': 56., 'roughness': 46., 'polish': 36., 'wear': 14., 'dirt': 10., 'wetness': 0.},
            'Worn':         {'tone': 92., 'warmth': 0., 'roughness': 58., 'polish': 16., 'wear': 56., 'dirt': 30., 'wetness': 0.},
            'Damp':         {'tone': 82., 'warmth': 0., 'roughness': 34., 'polish': 38., 'wear': 28., 'dirt': 28., 'wetness': 70.},
        },
    ),
    'wainscot': MaterialMeta(
        'wainscot', 'Wall Panelling', 'Framed timber wainscot bays with bevelled stiles and vertical grain (Warm Panelling preset available)',
        'wainscot', _WOOD_CLEAN, {
            'Default':        {'tone': 100., 'warmth': 0., 'roughness': 50., 'polish': 33., 'wear': 18., 'dirt': 12., 'wetness': 0.},
            'Warm Panelling': {'tone': 144., 'warmth': 54., 'roughness': 44., 'polish': 42., 'wear': 10., 'dirt': 6., 'wetness': 0.},
            'Worn':           {'tone': 92., 'warmth': 0., 'roughness': 58., 'polish': 18., 'wear': 56., 'dirt': 30., 'wetness': 0.},
            'Aged':           {'tone': 84., 'warmth': -8., 'roughness': 70., 'polish': 8., 'wear': 80., 'dirt': 52., 'wetness': 0.},
        },
    ),
    'bark': MaterialMeta(
        'bark', 'Tree Bark', 'Fissured living tree bark with forking flat-topped ridges, cross cracks and one-sided moss',
        'bark', _BARK, {
            'Dry Oak':  {'tone': 100., 'roughness': 56., 'moss': 54., 'fissure_depth': 94., 'wear': 32., 'dirt': 22., 'wetness': 0.},
            'Wet Oak':  {'tone': 84., 'roughness': 58., 'moss': 62., 'fissure_depth': 94., 'wear': 34., 'dirt': 28., 'wetness': 74.},
            'Mossy':    {'tone': 92., 'roughness': 60., 'moss': 92., 'fissure_depth': 90., 'wear': 44., 'dirt': 34., 'wetness': 40.},
            'Pine':     {'tone': 94., 'roughness': 54., 'moss': 10., 'fissure_depth': 54., 'wear': 30., 'dirt': 20., 'wetness': 0.},
        },
    ),
    'mahogany': MaterialMeta(
        'mahogany', 'Mahogany', 'Deep reddish-brown cabinet mahogany with ribbon stripe sheen and fine dark pores',
        'wood', _WOOD_KNOTS, _p_wood(62., 28., 0.),
    ),
    'ebony': MaterialMeta(
        'ebony', 'Ebony', 'Dense near-black hardwood with tight hairline grain and waxy hand-rubbed polish',
        'wood', _WOOD_CLEAN, _p_wood_clean(70., 34.),
    ),
    'pine': MaterialMeta(
        'pine', 'Pine', 'Pale honey softwood with wide uneven growth rings and natural grain-bending knots',
        'wood', _WOOD_KNOTS, {
            'New':      {'tone': 106., 'roughness': 42., 'polish': 24., 'knots': 85., 'wear': 4., 'dirt': 2., 'wetness': 0.},
            'Knotty':   {'tone': 100., 'roughness': 50., 'polish': 20., 'knots': 100., 'wear': 22., 'dirt': 14., 'wetness': 0.},
            'Worn':     {'tone': 92., 'roughness': 64., 'polish': 8., 'knots': 85., 'wear': 64., 'dirt': 38., 'wetness': 0.},
            'Clear':    {'tone': 104., 'roughness': 44., 'polish': 28., 'knots': 12., 'wear': 10., 'dirt': 6., 'wetness': 0.},
        },
    ),
    'bamboo': MaterialMeta(
        'bamboo', 'Bamboo', 'Pale golden bamboo culm with fibrous vertical grain and ringed node bands',
        'bamboo', _WOOD_CLEAN, _p_wood_clean(36., 14.),
    ),

    # ── Masonry, Stone, Plaster & Floors (12) ───────────────────────────────
    'ashlar': MaterialMeta(
        'ashlar', 'Dressed Ashlar Stone', 'Cool grey dressed stone blocks with crisp dark joints and optional warm limestone or runoff presets',
        'masonry', _WALL_STAIN, {
            'Dry':            {'tone': 100., 'warmth': 0., 'roughness': 50., 'water_stains': 0., 'wear': 18., 'dirt': 12., 'wetness': 0.},
            'Warm Limestone': {'tone': 114., 'warmth': 36., 'roughness': 52., 'water_stains': 0., 'wear': 22., 'dirt': 14., 'wetness': 0.},
            'Weathered':      {'tone': 90., 'warmth': 0., 'roughness': 62., 'water_stains': 36., 'wear': 66., 'dirt': 50., 'wetness': 10.},
            'Rain-Stained':   {'tone': 86., 'warmth': -6., 'roughness': 54., 'water_stains': 84., 'wear': 48., 'dirt': 42., 'wetness': 52.},
        },
    ),
    'brick': MaterialMeta(
        'brick', 'Clay Brick', 'Fired clay bricks laid in uneven dark lime mortar with kiln colour shifts and worn corners',
        'masonry', _WALL_STAIN, _p_wall(),
    ),
    'tile': MaterialMeta(
        'tile', 'Stoneware Tile', 'Square stoneware floor tiles with narrow matte grout joints and soft satin wear',
        'masonry', _COMMON, {
            'Clean': {'tone': 106., 'warmth': 0., 'roughness': 38., 'wear': 6., 'dirt': 4., 'wetness': 0.},
            'Worn':  {'tone': 94., 'warmth': 0., 'roughness': 58., 'wear': 56., 'dirt': 38., 'wetness': 0.},
            'Damp':  {'tone': 84., 'warmth': 0., 'roughness': 24., 'wear': 28., 'dirt': 30., 'wetness': 78.},
        },
    ),
    'sandstone': MaterialMeta(
        'sandstone', 'Sandstone', 'Matte engine sandstone with visible sand grain, soft layers and Pale Buff option preset',
        'stone', _WALL_STAIN, {
            'Dry':          {'tone': 100., 'warmth': 0., 'roughness': 50., 'water_stains': 0., 'wear': 18., 'dirt': 12., 'wetness': 0.},
            'Pale Buff':    {'tone': 116., 'warmth': -22., 'roughness': 52., 'water_stains': 0., 'wear': 20., 'dirt': 10., 'wetness': 0.},
            'Weathered':    {'tone': 90., 'warmth': 0., 'roughness': 62., 'water_stains': 36., 'wear': 66., 'dirt': 50., 'wetness': 10.},
            'Rain-Stained': {'tone': 86., 'warmth': -6., 'roughness': 54., 'water_stains': 84., 'wear': 48., 'dirt': 42., 'wetness': 52.},
        },
    ),
    'terrazzo': MaterialMeta(
        'terrazzo', 'Venetian Terrazzo', 'Honed stone slab inlaid with fine aggregate marble chips and subtle slab seams',
        'terrazzo', _COMMON, {
            'Polished': {'tone': 106., 'roughness': 30., 'wear': 6., 'dirt': 4., 'wetness': 0.},
            'Honed':    {'tone': 100., 'roughness': 50., 'wear': 24., 'dirt': 16., 'wetness': 0.},
            'Wet':      {'tone': 86., 'roughness': 22., 'wear': 24., 'dirt': 22., 'wetness': 76.},
        },
    ),
    'plaster': MaterialMeta(
        'plaster', 'Aged Lime Plaster', 'Matte hand-trowelled lime plaster with float sweeps, soft damp mottling and hairline crazing',
        'plaster', _WALL_STAIN, _p_wall(),
    ),
    'slateBoard': MaterialMeta(
        'slateBoard', 'Chalkboard Slate', 'Honed dark writing slate with soft chalk wipe clouds and matte mineral tooth',
        'stone', _COMMON, {
            'Clean':  {'tone': 96., 'roughness': 48., 'wear': 8., 'dirt': 6., 'wetness': 0.},
            'Chalky': {'tone': 112., 'roughness': 58., 'wear': 42., 'dirt': 22., 'wetness': 0.},
            'Worn':   {'tone': 90., 'roughness': 64., 'wear': 66., 'dirt': 40., 'wetness': 0.},
        },
    ),
    'wetSlate': MaterialMeta(
        'wetSlate', 'Wet Flagstone', 'Rain-darkened riven slate flagstones with mirror puddles in low spots and damp joints',
        'stone', _PAVING, {
            'Wet':     {'tone': 100., 'roughness': 50., 'puddles': 82., 'wear': 30., 'dirt': 22., 'wetness': 82.},
            'Puddled': {'tone': 92., 'roughness': 42., 'puddles': 100., 'wear': 32., 'dirt': 28., 'wetness': 96.},
            'Damp':    {'tone': 102., 'roughness': 56., 'puddles': 32., 'wear': 28., 'dirt': 20., 'wetness': 42.},
            'Dry':     {'tone': 110., 'roughness': 64., 'puddles': 0., 'wear': 24., 'dirt': 16., 'wetness': 0.},
        },
    ),
    'marble': MaterialMeta(
        'marble', 'Carrara Marble', 'Honed pale calcite marble with flowing grey veins and gentle subsurface depth',
        'marble', _COMMON, {
            'Polished': {'tone': 106., 'roughness': 28., 'wear': 4., 'dirt': 2., 'wetness': 0.},
            'Honed':    {'tone': 100., 'roughness': 50., 'wear': 18., 'dirt': 12., 'wetness': 0.},
            'Aged':     {'tone': 92., 'roughness': 62., 'wear': 56., 'dirt': 38., 'wetness': 0.},
        },
    ),
    'plinthSlab': MaterialMeta(
        'plinthSlab', 'Stone Plinth Slab', 'Dark honed architectural concrete and granite slab with fine mineral speckle',
        'stone', _PAVING, {
            'Dry':  {'tone': 100., 'roughness': 52., 'puddles': 0., 'wear': 20., 'dirt': 14., 'wetness': 0.},
            'Worn': {'tone': 90., 'roughness': 64., 'puddles': 0., 'wear': 64., 'dirt': 44., 'wetness': 0.},
            'Wet':  {'tone': 84., 'roughness': 36., 'puddles': 55., 'wear': 30., 'dirt': 26., 'wetness': 78.},
        },
    ),
    'slate': MaterialMeta(
        'slate', 'Riven Slate', 'Layered blue-grey split slate with natural cleavage planes and crisp edges',
        'stone', _PAVING, {
            'Dry':  {'tone': 100., 'roughness': 52., 'puddles': 0., 'wear': 22., 'dirt': 14., 'wetness': 0.},
            'Worn': {'tone': 92., 'roughness': 64., 'puddles': 0., 'wear': 60., 'dirt': 40., 'wetness': 0.},
            'Wet':  {'tone': 82., 'roughness': 30., 'puddles': 68., 'wear': 28., 'dirt': 24., 'wetness': 82.},
        },
    ),
    'clay': MaterialMeta(
        'clay', 'Terracotta Clay', 'Warm matte earthenware clay with soft hand-thrown turning bands and dusty pores',
        'stone', _COMMON, {
            'Dry':  {'tone': 102., 'roughness': 52., 'wear': 16., 'dirt': 12., 'wetness': 0.},
            'Worn': {'tone': 92., 'roughness': 64., 'wear': 62., 'dirt': 44., 'wetness': 0.},
            'Damp': {'tone': 80., 'roughness': 44., 'wear': 28., 'dirt': 30., 'wetness': 74.},
        },
    ),

    # ── Metals (10) ─────────────────────────────────────────────────────────
    'steel': MaterialMeta(
        'steel', 'Mild Steel', 'Rolled architectural steel with fine mill brushing and subtle crevice oxidation',
        'metal', _COMMON, _p_metal(),
    ),
    'stainless': MaterialMeta(
        'stainless', 'Brushed Stainless Steel', 'Clean brushed stainless steel with crisp directional satin reflections',
        'metal', _COMMON, _p_metal(),
    ),
    'chrome': MaterialMeta(
        'chrome', 'Polished Chrome', 'Mirror-bright chrome plating with faint micro-handling hairline variation',
        'metal', _COMMON, {
            'New':  {'tone': 108., 'roughness': 30., 'wear': 4., 'dirt': 2., 'wetness': 0.},
            'Worn': {'tone': 96., 'roughness': 52., 'wear': 56., 'dirt': 28., 'wetness': 0.},
            'Wet':  {'tone': 98., 'roughness': 24., 'wear': 18., 'dirt': 16., 'wetness': 74.},
        },
    ),
    'bronzeDark': MaterialMeta(
        'bronzeDark', 'Dark Bronze', 'Patinaed statuary dark bronze with warm rubbed golden-brown edge highlights',
        'metal', _COMMON, _p_metal(),
    ),
    'brass': MaterialMeta(
        'brass', 'Antique Brass', 'Turned antique brass with darkened crevice tarnish and bright hand-rubbed rims',
        'metal', _COMMON, _p_metal(),
    ),
    'gold': MaterialMeta(
        'gold', 'Burnished Gold', 'Warm antique gilt gold with soft burnished reflections and restrained crevice patina',
        'metal', _COMMON, {
            'New':       {'tone': 108., 'roughness': 34., 'wear': 4., 'dirt': 2., 'wetness': 0.},
            'Rubbed':    {'tone': 100., 'roughness': 48., 'wear': 44., 'dirt': 18., 'wetness': 0.},
            'Tarnished': {'tone': 86., 'roughness': 62., 'wear': 74., 'dirt': 50., 'wetness': 0.},
        },
    ),
    'copper': MaterialMeta(
        'copper', 'Aged Copper', 'Engine bronze-copper with subtle patina and Polished or Verdigris presets',
        'metal', _COMMON, {
            'Default':   {'tone': 100., 'warmth': 0., 'roughness': 50., 'wear': 18., 'dirt': 12., 'wetness': 0.},
            'Polished':  {'tone': 142., 'warmth': 28., 'roughness': 30., 'wear': 4., 'dirt': 2., 'wetness': 0.},
            'Verdigris': {'tone': 92., 'warmth': -20., 'roughness': 66., 'wear': 82., 'dirt': 86., 'wetness': 24.},
            'Wet':       {'tone': 90., 'warmth': 0., 'roughness': 28., 'wear': 48., 'dirt': 42., 'wetness': 78.},
        },
    ),
    'castIron': MaterialMeta(
        'castIron', 'Cast Iron', 'Sand-cast dark iron with foundry pitting and graphite-rubbed corners',
        'metal', _COMMON, _p_metal(),
    ),
    'silver': MaterialMeta(
        'silver', 'Antique Silver', 'Sterling silver with soft lustrous reflections and dark crevice tarnish',
        'metal', _COMMON, _p_metal(),
    ),
    'plinthTrim': MaterialMeta(
        'plinthTrim', 'Pewter Trim', 'Satin gunmetal pewter trim for architectural mouldings and hardware',
        'metal', _COMMON, _p_metal(),
    ),

    # ── Cloth, Leather & Bookbindings (8) ───────────────────────────────────
    'woolTwill': MaterialMeta(
        'woolTwill', 'Wool Twill', 'Diagonal woven wool cloth with soft grazing pile sheen and close-up thread texture',
        'cloth', _COMMON, _p_cloth(),
    ),
    'linen': MaterialMeta(
        'linen', 'Woven Linen', 'Plain-weave natural linen with slubbed yarns and soft matte drape',
        'cloth', _COMMON, _p_cloth(),
    ),
    'velvet': MaterialMeta(
        'velvet', 'Crushed Velvet', 'Deep cut-pile velvet with rich directional nap and bright grazing rim sheen',
        'cloth', _COMMON, _p_cloth(),
    ),
    'suit': MaterialMeta(
        'suit', 'Worsted Suit Wool', 'Fine tailored wool suiting with subtle diagonal weave and quiet grazing sheen',
        'cloth', _COMMON, _p_cloth(),
    ),
    'leather': MaterialMeta(
        'leather', 'Tanned Leather', 'Full-grain tanned leather with pebble grain, soft creases and rubbed patina edges',
        'leather', _COMMON, {
            'New':  {'tone': 106., 'roughness': 38., 'wear': 6., 'dirt': 4., 'wetness': 0.},
            'Worn': {'tone': 96., 'roughness': 54., 'wear': 58., 'dirt': 30., 'wetness': 0.},
            'Aged': {'tone': 84., 'roughness': 66., 'wear': 84., 'dirt': 56., 'wetness': 0.},
            'Damp': {'tone': 82., 'roughness': 28., 'wear': 30., 'dirt': 24., 'wetness': 72.},
        },
    ),
    'bookOxblood': MaterialMeta(
        'bookOxblood', 'Oxblood Morocco Leather', 'Fine-grain oxblood bookbinding leather with rubbed spine bands and warm patina',
        'leather', _COMMON, {
            'New':  {'tone': 106., 'roughness': 42., 'wear': 6., 'dirt': 4., 'wetness': 0.},
            'Worn': {'tone': 94., 'roughness': 58., 'wear': 62., 'dirt': 34., 'wetness': 0.},
            'Aged': {'tone': 84., 'roughness': 68., 'wear': 86., 'dirt': 58., 'wetness': 0.},
        },
    ),
    'bookSlate': MaterialMeta(
        'bookSlate', 'Slate Bookcloth', 'Starched slate-blue library buckram bookcloth with crisp woven grain',
        'cloth', _COMMON, _p_cloth(),
    ),
    'bookOlive': MaterialMeta(
        'bookOlive', 'Olive Bookcloth', 'Antique woven olive cloth binding with soft matte fibres and rubbed corners',
        'cloth', _COMMON, _p_cloth(),
    ),

    # ── Paper, Ceramic, Wax, Foliage & Liquids (8) ──────────────────────────
    'paper': MaterialMeta(
        'paper', 'Cotton Rag Paper', 'Archival cotton paper with subtle fibre tooth and warm backlit translucency',
        'paper', _COMMON, _p_paper(),
    ),
    'ruledPaper': MaterialMeta(
        'ruledPaper', 'Ruled Ledger Paper', 'Cotton ledger sheet printed with crisp horizontal ruling and margin line',
        'paper', _COMMON, _p_paper(),
    ),
    'pages': MaterialMeta(
        'pages', 'Book Fore-Edge Pages', 'Stacked book leaves showing fine horizontal paper edges and sewn quires',
        'paper', _COMMON, _p_paper(),
    ),
    'porcelain': MaterialMeta(
        'porcelain', 'Glazed Porcelain', 'Fine glazed bone porcelain with clear ceramic sheen and delicate translucent depth',
        'translucent', _COMMON, {
            'New':   {'tone': 104., 'roughness': 38., 'wear': 4., 'dirt': 2., 'wetness': 0.},
            'Aged':  {'tone': 94., 'roughness': 56., 'wear': 44., 'dirt': 26., 'wetness': 0.},
            'Wet':   {'tone': 96., 'roughness': 28., 'wear': 12., 'dirt': 10., 'wetness': 74.},
        },
    ),
    'wax': MaterialMeta(
        'wax', 'Beeswax Candle', 'Warm beeswax with deep amber subsurface glow beneath the flame',
        'translucent', _COMMON, {
            'Fresh':  {'tone': 104., 'roughness': 44., 'wear': 6., 'dirt': 4., 'wetness': 0.},
            'Melted': {'tone': 100., 'roughness': 34., 'wear': 28., 'dirt': 12., 'wetness': 24.},
            'Aged':   {'tone': 90., 'roughness': 62., 'wear': 58., 'dirt': 32., 'wetness': 0.},
        },
    ),
    'foliage': MaterialMeta(
        'foliage', 'Botanical Foliage', 'Matte-to-satin green leaf surface with subtle veining and warm backlit glow',
        'translucent', _COMMON, {
            'Dry':  {'tone': 102., 'roughness': 54., 'wear': 14., 'dirt': 10., 'wetness': 0.},
            'Wet':  {'tone': 86., 'roughness': 44., 'wear': 18., 'dirt': 16., 'wetness': 68.},
            'Aged': {'tone': 88., 'roughness': 64., 'wear': 56., 'dirt': 34., 'wetness': 0.},
        },
    ),
    'coffee': MaterialMeta(
        'coffee', 'Brewed Coffee', 'Dark espresso liquid with glossy surface meniscus and warm amber rim depth',
        'translucent', _LIQUID, {
            'Fresh': {'tone': 102., 'roughness': 42., 'dirt': 0.},
            'Dark':  {'tone': 78., 'roughness': 48., 'dirt': 12.},
        },
    ),
    'ink2': MaterialMeta(
        'ink2', 'India Ink', 'Glossy deep black fountain-pen liquid ink with lacquer-smooth reflection',
        'translucent', _LIQUID, {
            'Fresh': {'tone': 100., 'roughness': 40., 'dirt': 0.},
            'Dried': {'tone': 90., 'roughness': 62., 'dirt': 14.},
        },
    ),

    # ── Glass & Mirror (7) ──────────────────────────────────────────────────
    'nightGlass': MaterialMeta(
        'nightGlass', 'Night Window Glass', 'Quiet dark crown window glass with crisp reflections and no white haze',
        'glass', _GLASS_FLAT, {
            'Clear': {'tone': 100., 'roughness': 46., 'frost': 0., 'wear': 6., 'dirt': 6., 'wetness': 0.},
            'Wet':   {'tone': 94., 'roughness': 36., 'frost': 0., 'wear': 10., 'dirt': 14., 'wetness': 80.},
            'Dusty': {'tone': 94., 'roughness': 64., 'frost': 18., 'wear': 32., 'dirt': 48., 'wetness': 0.},
        },
    ),
    'nightGlassFrost': MaterialMeta(
        'nightGlassFrost', 'Frosted Window Glass', 'Raytraced frosted glass pane that softly blurs everything standing behind it',
        'glass', _GLASS_REFRACT, {
            'Frosted':     {'tone': 100., 'roughness': 50., 'thickness': 0.006, 'frost': 82., 'wear': 8., 'dirt': 8., 'wetness': 0.},
            'Light Mist':  {'tone': 102., 'roughness': 42., 'thickness': 0.005, 'frost': 42., 'wear': 6., 'dirt': 6., 'wetness': 0.},
            'Heavy Frost': {'tone': 98., 'roughness': 60., 'thickness': 0.008, 'frost': 100., 'wear': 14., 'dirt': 14., 'wetness': 0.},
            'Wet':         {'tone': 94., 'roughness': 44., 'thickness': 0.006, 'frost': 74., 'wear': 12., 'dirt': 18., 'wetness': 78.},
        },
    ),
    'fresnelGlass': MaterialMeta(
        'fresnelGlass', 'Lantern Glass', 'Quiet display and streetlamp glass with clean grazing rim glints',
        'glass', _GLASS_FLAT, {
            'Clear': {'tone': 100., 'roughness': 46., 'frost': 0., 'wear': 6., 'dirt': 6., 'wetness': 0.},
            'Wet':   {'tone': 94., 'roughness': 36., 'frost': 0., 'wear': 10., 'dirt': 16., 'wetness': 76.},
            'Sooty': {'tone': 88., 'roughness': 66., 'frost': 14., 'wear': 36., 'dirt': 58., 'wetness': 0.},
        },
    ),
    'clearGlass': MaterialMeta(
        'clearGlass', 'Blown Clear Glass', 'Blown soda-lime vessel and lamp glass with real thin-wall refraction',
        'glass', _GLASS_REFRACT, {
            'Clear':   {'tone': 100., 'roughness': 46., 'thickness': 0.004, 'frost': 0., 'wear': 6., 'dirt': 4., 'wetness': 0.},
            'Thick':   {'tone': 98., 'roughness': 48., 'thickness': 0.010, 'frost': 0., 'wear': 10., 'dirt': 8., 'wetness': 0.},
            'Frosted': {'tone': 100., 'roughness': 58., 'thickness': 0.005, 'frost': 65., 'wear': 12., 'dirt': 10., 'wetness': 0.},
            'Wet':     {'tone': 96., 'roughness': 38., 'thickness': 0.004, 'frost': 0., 'wear': 8., 'dirt': 12., 'wetness': 76.},
        },
    ),
    'opticalGlass': MaterialMeta(
        'opticalGlass', 'Optical Crown Glass', 'Clear precision crown glass with 2.4 mm thin-wall slab refraction',
        'glass', _GLASS_CRYSTAL, {
            'Clear': {'tone': 100., 'roughness': 44., 'thickness': 0.0024, 'wear': 4., 'dirt': 2., 'wetness': 0.},
            'Thick': {'tone': 98., 'roughness': 46., 'thickness': 0.006, 'wear': 8., 'dirt': 4., 'wetness': 0.},
            'Damp':  {'tone': 96., 'roughness': 38., 'thickness': 0.0024, 'wear': 6., 'dirt': 10., 'wetness': 64.},
        },
    ),
    'crystalGlass': MaterialMeta(
        'crystalGlass', 'Lead Crystal Glass', 'Clear drinking-glass lead crystal with bright rim sparkle and 3.2 mm wall refraction',
        'glass', _GLASS_CRYSTAL, {
            'Clear':      {'tone': 100., 'roughness': 44., 'thickness': 0.0032, 'wear': 4., 'dirt': 2., 'wetness': 0.},
            'Heavy Foot': {'tone': 98., 'roughness': 46., 'thickness': 0.006, 'wear': 6., 'dirt': 4., 'wetness': 0.},
            'Chilled':    {'tone': 96., 'roughness': 56., 'thickness': 0.0032, 'wear': 10., 'dirt': 12., 'wetness': 68.},
        },
    ),
    'mirror': MaterialMeta(
        'mirror', 'Antique Mirror', 'Silvered plate glass mirror with subtle foxing and tarnish around the rim',
        'glass', _MIRROR, {
            'New':   {'tone': 104., 'roughness': 38., 'wear': 4., 'dirt': 2., 'wetness': 0.},
            'Aged':  {'tone': 94., 'roughness': 54., 'wear': 54., 'dirt': 36., 'wetness': 0.},
            'Damp':  {'tone': 92., 'roughness': 48., 'wear': 28., 'dirt': 24., 'wetness': 72.},
        },
    ),

    # ── Emitters (4) ────────────────────────────────────────────────────────
    'ember': MaterialMeta(
        'ember', 'Hearth Embers', 'Charred ash-crusted coals glowing orange-red deep inside cracks with slow draft breathing',
        'emitter', _EMBER, {
            'Glowing':     {'tone': 100., 'roughness': 50., 'ash': 62., 'heat': 100., 'breath': 38., 'wear': 18., 'dirt': 12.},
            'Smouldering': {'tone': 92., 'roughness': 56., 'ash': 76., 'heat': 72., 'breath': 28., 'wear': 24., 'dirt': 20.},
            'Stoked':      {'tone': 112., 'roughness': 46., 'ash': 40., 'heat': 150., 'breath': 52., 'wear': 14., 'dirt': 8.},
            'Dying':       {'tone': 84., 'roughness': 62., 'ash': 88., 'heat': 32., 'breath': 16., 'wear': 30., 'dirt': 28.},
        },
    ),
    'amber': MaterialMeta(
        'amber', 'Glowing Amber', 'Warm translucent amber resin and glass jewel with soft internal glow',
        'emitter', _EMITTER, {
            'Warm':   {'tone': 100., 'roughness': 48., 'wear': 12., 'dirt': 8.},
            'Bright': {'tone': 124., 'roughness': 38., 'wear': 6., 'dirt': 4.},
            'Dim':    {'tone': 78., 'roughness': 58., 'wear': 28., 'dirt': 20.},
        },
    ),
    'lampGlass': MaterialMeta(
        'lampGlass', 'Cased Lamp Glass', 'Backlit cream or cased milk-glass lamp shade diffusing a warm steady glow',
        'emitter', _EMITTER, {
            'Lit':    {'tone': 100., 'roughness': 48., 'wear': 10., 'dirt': 8.},
            'Warm':   {'tone': 116., 'roughness': 44., 'wear': 8., 'dirt': 6.},
            'Dim':    {'tone': 74., 'roughness': 56., 'wear': 22., 'dirt': 18.},
        },
    ),
    'gasGlow': MaterialMeta(
        'gasGlow', 'Gas Lamp Mantle', 'Incandescent woven ceramic gas mantle radiating steady warm lantern light',
        'emitter', _EMITTER, {
            'Lit':    {'tone': 100., 'roughness': 50., 'wear': 10., 'dirt': 6.},
            'Bright': {'tone': 128., 'roughness': 44., 'wear': 6., 'dirt': 4.},
            'Low':    {'tone': 72., 'roughness': 58., 'wear': 20., 'dirt': 16.},
        },
    ),

    # ── Neutral Architectural & Polymers (10) ───────────────────────────────
    'coal': MaterialMeta(
        'coal', 'Charcoal Matte', 'Deep matte charcoal mineral paint for dark trim and quiet architectural shadows',
        'neutral', _COMMON, _p_neutral(),
    ),
    'ash': MaterialMeta(
        'ash', 'Mineral Ash Matte', 'Warm pale ash-grey matte mineral finish for stone trim and plaster accents',
        'neutral', _COMMON, _p_neutral(),
    ),
    'ink': MaterialMeta(
        'ink', 'Ivory Ink Matte', 'Soft warm ivory matte paint for painted joinery and crisp trim details',
        'neutral', _COMMON, _p_neutral(),
    ),
    'night': MaterialMeta(
        'night', 'Deep Night Matte', 'Near-black matte architectural ground finish that absorbs stray glare',
        'neutral', _COMMON, _p_neutral(),
    ),
    'recess': MaterialMeta(
        'recess', 'Shadow Recess Matte', 'Dead-matte dark recess coating for interior reveals, vents and deep niches',
        'neutral', _COMMON, _p_neutral(),
    ),
    'ironGall': MaterialMeta(
        'ironGall', 'Iron-Gall Slate Paint', 'Muted blue-slate eggshell architectural paint with gentle brushwork variation',
        'neutral', _COMMON, _p_neutral(),
    ),
    'ironGallDeep': MaterialMeta(
        'ironGallDeep', 'Deep Iron-Gall Paint', 'Deep midnight slate satin-matte paint for doors, shutters and cabinetry',
        'neutral', _COMMON, _p_neutral(),
    ),
    'rubber': MaterialMeta(
        'rubber', 'Matte Rubber', 'Vulcanised dark matte elastomer rubber with fine pebble grip texture',
        'neutral', _COMMON, _p_neutral(),
    ),
    'plastic': MaterialMeta(
        'plastic', 'Satin Bakelite', 'Moulded vintage satin bakelite polymer with fine matte mould grain',
        'neutral', _COMMON, _p_neutral(),
    ),
    'plasticGloss': MaterialMeta(
        'plasticGloss', 'Polished Bakelite', 'Glossy vintage lacquered bakelite with crisp specular highlights',
        'neutral', _COMMON, _p_neutral(),
    ),
}

assert len(MATERIAL_CATALOG) == 68, f'Expected 68 catalogue entries, got {len(MATERIAL_CATALOG)}'


def material_meta(name):
    return MATERIAL_CATALOG[name]


def material_presets(name):
    return tuple(MATERIAL_CATALOG[name].presets.keys())


def material_fields(name):
    return MATERIAL_CATALOG[name].fields


__all__ = ('MATERIAL_CATALOG', 'MaterialMeta', 'material_fields', 'material_meta', 'material_presets')
