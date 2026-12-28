# SPDX-License-Identifier: GPL-3.0-or-later
"""Option tables, measured limits and sourced presets for all 45 indoor props, textiles, bags, smoking, grooming and botanical builders."""
from .finishes import (
    COL_AMBER, COL_CHARCOAL, COL_CREAM, COL_CRIMSON, COL_FOREST, COL_GOLD,
    COL_IVORY, COL_MAHOGANY, COL_NAVY, COL_OCHRE, COL_OXBLOOD, COL_PEWTER,
    COL_PINE, COL_SAGE, COL_SAND, COL_SLATE, COL_WALNUT, FINISH_CERAMIC,
    FINISH_FABRIC, FINISH_METAL, FINISH_PAINTED, FINISH_STONE, FINISH_TERRAIN,
    FINISH_WOOD, M, enrich_spec,
)
from .objects import ObjectSpec

TEXTILES_HOME = 'Furniture/Curtains and cushions'
RUGS_HOME = 'Furniture/Rugs and fittings'
FLOORS_HOME = 'Rooms/Floors and paving'
ART_HOME = 'Props/Art and signs'
BAGS_HOME = 'Props/Bags and boxes'
STICKS_HOME = 'Props/Sticks'
SMOKING_HOME = 'Props/Smoking'
TOOLS_HOME = 'Props/Tools and cleaning'
GROOMING_HOME = 'Props/Grooming'
GAMES_HOME = 'Props/Games and sport'
SHOES_HOME = 'People/Shoes'
BIRDS_HOME = 'People/Birds'
PLANTS_HOME = 'Outdoors/Trees and plants'

RUG_PALETTES = ('Night Study', 'Crimson Persian', 'Indigo Anatolian', 'Ochre Aubusson')
RUG_PALETTE_TO_JS = {
    'Night Study': {},
    'Crimson Persian': {'field': '#5B2222', 'border': '#C49A52', 'motif': '#DECBA6', 'ground': '#2C3846', 'center': '#76302B'},
    'Indigo Anatolian': {'field': '#25354A', 'border': '#BFA064', 'motif': '#D9CEB8', 'ground': '#3B2822', 'center': '#405670'},
    'Ochre Aubusson': {'field': '#8C6E45', 'border': '#483424', 'motif': '#E5DAC2', 'ground': '#5C4A38', 'center': '#A6885C'},
}

PILLOW_SWATCHES = ('Parchment', 'Oxblood Cloth', 'Olive Cloth', 'Slate Blue', 'Velvet', 'Linen', 'Wool Twill')
PILLOW_SWATCH_TO_JS = {
    'Parchment': 'parchment',
    'Oxblood Cloth': 'bookOxblood',
    'Olive Cloth': 'bookOlive',
    'Slate Blue': 'bookSlate',
    'Velvet': 'velvet',
    'Linen': 'linen',
    'Wool Twill': 'woolTwill',
}

BAG_STYLES = ('Kraft Paper', 'Boutique Dark Green', 'Natural Canvas')
BAG_STYLE_TO_JS = {
    'Kraft Paper': 'kraft',
    'Boutique Dark Green': 'boutique',
    'Natural Canvas': 'canvas',
}

STICK_VARIANTS = (
    'Crook Cane', 'Derby Cane', 'Fritz Cane', 'Tee Cane', 'Malacca Knob',
    'Gold-Head Cane', 'Physician Cane', 'Slim Stick', 'Adjustable Cane', 'Quad Cane',
    'Traveller Staff', 'Quarterstaff', 'Shepherd Crook', 'Pilgrim Staff',
    'Volute Crosier', 'Drop Crosier', 'Trekking Pole',
)
STICK_VARIANT_TO_JS = {
    'Crook Cane': 'cane_crook',
    'Derby Cane': 'cane_derby',
    'Fritz Cane': 'cane_fritz',
    'Tee Cane': 'cane_tee',
    'Malacca Knob': 'cane_malacca_knob',
    'Gold-Head Cane': 'cane_gold_head',
    'Physician Cane': 'cane_physician',
    'Slim Stick': 'stick_slim',
    'Adjustable Cane': 'cane_adjustable',
    'Quad Cane': 'cane_quad',
    'Traveller Staff': 'staff_traveller',
    'Quarterstaff': 'staff_quarter',
    'Shepherd Crook': 'staff_shepherd',
    'Pilgrim Staff': 'staff_pilgrim',
    'Volute Crosier': 'crosier_volute',
    'Drop Crosier': 'crosier_drop',
    'Trekking Pole': 'pole_trekking',
}
STICK_DEFAULT_H = {
    'Crook Cane': 0.86, 'Derby Cane': 0.86, 'Fritz Cane': 0.86, 'Tee Cane': 0.86,
    'Malacca Knob': 1.155, 'Gold-Head Cane': 0.903, 'Physician Cane': 0.92, 'Slim Stick': 0.906,
    'Adjustable Cane': 0.84, 'Quad Cane': 0.84, 'Traveller Staff': 1.13, 'Quarterstaff': 2.25,
    'Shepherd Crook': 1.40, 'Pilgrim Staff': 1.68, 'Volute Crosier': 2.019, 'Drop Crosier': 1.181,
    'Trekking Pole': 1.12,
}

CIGAR_VARIANTS = ('Corona', 'Panatela', 'Petit Corona', 'Lancero', 'Robusto', 'Piramide', 'Julieta', 'Double Corona')
CIGAR_VARIANT_TO_JS = {
    'Corona': 'cigar_corona',
    'Panatela': 'cigar_panatela',
    'Petit Corona': 'cigar_petit_corona',
    'Lancero': 'cigar_lancero',
    'Robusto': 'cigar_robusto',
    'Piramide': 'cigar_piramide',
    'Julieta': 'cigar_julieta',
    'Double Corona': 'cigar_double_corona',
}

CIGAR_WRAPPERS = ('Colorado', 'Claro', 'Maduro')
CIGAR_WRAPPER_TO_JS = {'Colorado': 'colorado', 'Claro': 'claro', 'Maduro': 'maduro'}

PIPE_VARIANTS = ('Billiard', 'Bent', 'Calabash', 'Meerschaum', 'Short Clay', 'Churchwarden', 'Kiseru')
PIPE_VARIANT_TO_JS = {
    'Billiard': 'pipe_billiard',
    'Bent': 'pipe_bent',
    'Calabash': 'pipe_calabash',
    'Meerschaum': 'pipe_meerschaum',
    'Short Clay': 'pipe_clay_short',
    'Churchwarden': 'pipe_churchwarden',
    'Kiseru': 'pipe_kiseru',
}

SMOKER_TRAY_VARIANTS = ('Salver', 'Ball Cone', 'Pressed Glass', 'Rail')
SMOKER_TRAY_TO_JS = {
    'Salver': 'ashtray_salver',
    'Ball Cone': 'ashtray_ball_cone',
    'Pressed Glass': 'ashtray_glass',
    'Rail': 'ashtray_rail',
}

FOOTWEAR_KINDS = (
    'Oxford', 'Derby', 'Loafer', 'Monk Strap', 'Work Boot', 'Chelsea Boot',
    'Long Boot', 'Court Pump', 'Strap Shoe', 'Sneaker', 'Slipper',
)
FOOTWEAR_KIND_TO_JS = {
    'Oxford': 'oxford',
    'Derby': 'derby',
    'Loafer': 'loafer',
    'Monk Strap': 'monk',
    'Work Boot': 'workBoot',
    'Chelsea Boot': 'chelsea',
    'Long Boot': 'longBoot',
    'Court Pump': 'pump',
    'Strap Shoe': 'strapShoe',
    'Sneaker': 'sneaker',
    'Slipper': 'slipper',
}

SHOE_COLORS = ('Espresso Brown', 'Jet Black', 'Oxblood', 'Chestnut Tan', 'Slate Navy')
SHOE_COLOR_TO_JS = {
    'Espresso Brown': '#3A2318',
    'Jet Black': '#1C1B1A',
    'Oxblood': '#562122',
    'Chestnut Tan': '#7D4B28',
    'Slate Navy': '#293545',
}

BACKGAMMON_PALETTES = ('Ivory & Walnut', 'Bone & Ebony', 'Alabaster & Crimson')
BACKGAMMON_PALETTE_TO_JS = {
    'Ivory & Walnut': ['#E8DCC2', '#4A2C20'],
    'Bone & Ebony': ['#EFEAE0', '#23201E'],
    'Alabaster & Crimson': ['#EAE3D2', '#6C2524'],
}

FOOTBALL_PALETTES = ('Classic White & Black', 'Vintage Tan & Brown', 'Ivory & Navy')
FOOTBALL_PALETTE_TO_JS = {
    'Classic White & Black': ['#EFEAE0', '#33302C'],
    'Vintage Tan & Brown': ['#C89A68', '#52341F'],
    'Ivory & Navy': ['#EAE4D7', '#263852'],
}

BIRD_SPECIES = ('Raven', 'Crow', 'Pigeon', 'Owl')
BIRD_SPECIES_TO_JS = {'Raven': 'raven', 'Crow': 'crow', 'Pigeon': 'pigeon', 'Owl': 'owl'}

CRATE_MATERIALS = ('Pine', 'Oak', 'Walnut', 'Mahogany')
CRATE_MATERIAL_TO_JS = {'Pine': 'pine', 'Oak': 'oak', 'Walnut': 'walnut', 'Mahogany': 'mahogany'}

CURTAIN_STYLES = (
    'Sheer Linen', 'Heavy Velvet', 'Cafe Half', 'Bazaar Canopy', 'Arcade Veil',
    'Tapestry Portiere', 'Noren Split', 'Greek Parapetasma', 'Steppe Felt Flap',
)
CURTAIN_STYLE_TO_JS = {
    'Sheer Linen': 'sheer_linen',
    'Heavy Velvet': 'heavy_velvet',
    'Cafe Half': 'cafe_half',
    'Bazaar Canopy': 'bazaar_canopy',
    'Arcade Veil': 'arcade_veil',
    'Tapestry Portiere': 'tapestry_portiere',
    'Noren Split': 'noren_split',
    'Greek Parapetasma': 'greek_parapetasma',
    'Steppe Felt Flap': 'steppe_felt_flap',
}

POTTED_KINDS = ('Olive', 'Fern', 'Ficus', 'Bonsai')
POTTED_KIND_TO_JS = {'Olive': 'olive', 'Fern': 'fern', 'Ficus': 'ficus', 'Bonsai': 'bonsai'}

SHRUB_VARIANTS = ('Hydrangea', 'Lavender', 'Rose', 'Camellia')
SHRUB_VARIANT_TO_JS = {'Hydrangea': 'hydrangea', 'Lavender': 'lavender', 'Rose': 'rose', 'Camellia': 'camellia'}

SHRUB_VESSELS = ('Terracotta', 'Ceramic', 'Stone', 'Brass')
SHRUB_VESSEL_TO_JS = {'Terracotta': 'terracotta', 'Ceramic': 'ceramic', 'Stone': 'stone', 'Brass': 'brass'}

PLANTER_VESSELS = ('Ceramic', 'Stone', 'Brass')
PLANTER_VESSEL_TO_JS = {'Ceramic': 'ceramic', 'Stone': 'stone', 'Brass': 'brass'}

BOX_MATERIALS = ('Timber', 'Weathered Zinc', 'Stone')
BOX_MATERIAL_TO_JS = {'Timber': 'timber', 'Weathered Zinc': 'zinc', 'Stone': 'stone'}

LITTER_PALETTES = ('Autumn Leaves', 'Paper Scraps', 'Dry Bark & Moss')
LITTER_PALETTE_TO_JS = {
    'Autumn Leaves': ['#A9743C', '#8C5A33', '#C29149', '#6F5A3A'],
    'Paper Scraps': ['#E4DDD0', '#D4CBB8', '#C6BBA5', '#ECE6D8'],
    'Dry Bark & Moss': ['#5C4B38', '#4F5936', '#725C42', '#3F472B'],
}


def _framed_portrait_post_build(K, root, values):
    """Label the unnamed solid walnut frame backing box so the wall-fixing check recognises it."""
    first = None

    def visit(o):
        nonlocal first
        if first is None and getattr(o, 'isMesh', False):
            first = o

    root.traverse(visit)
    if first is not None and not first.name:
        first.name = 'FramedPortrait.frameBack'


def _climbing_vine_post_build(K, root, values):
    """Add small bronze wall/trellis tie cleats securing vine stems back to the wall plane (closes JS 18 mm gap)."""
    import numpy as np
    stems = []

    def visit(o):
        if '.stem.' in (o.name or ''):
            stems.append(o)

    root.traverse(visit)
    if stems:
        g = stems[0].parent
        for idx, st in enumerate(stems):
            pos = st.geometry.attributes.position
            arr = np.asarray(pos.array, dtype=np.float64)[:pos.count * 3].reshape(-1, 3)
            # Attach two discreet bronze vine-tie cleats (lower & upper) anchoring each stem to z=0.
            for k, frac in enumerate((0.12, 0.72)):
                row = arr[min(len(arr) - 1, int(len(arr) * frac))]
                z_reach = max(0.03, float(row[2]) + 0.008)
                K.box(g, K.m.bronzeDark, float(row[0]), float(row[1]), z_reach * 0.5, 0.018, 0.014, z_reach).name = f'{g.name}.wallBracket.{idx}.{k}'


def _flowering_shrub_post_build(K, root, values):
    """Seat a woody crown stem beneath lavender basal cushions (closes JS botanical_extended.js:1278 hover gap)."""
    if values.get('variant') != 'Lavender':
        return
    basal_y = None
    soil_y = 0.0
    g = root

    def visit(o):
        nonlocal basal_y, soil_y, g
        nm = o.name or ''
        if '.basal.' in nm and basal_y is None:
            basal_y = float(o.position.y)
            g = o.parent or root
        elif nm.endswith('.soil'):
            soil_y = max(soil_y, float(o.position.y))

    root.traverse(visit)
    if basal_y is not None:
        base_y = max(0.0, soil_y - 0.012)
        h_stem = max(0.04, basal_y - base_y + 0.025)
        K.cylOn(g, K.m.bark, 0.0, base_y, 0.0, 0.045, h_stem, 10).name = f'{g.name}.lavenderCrown'


def build_props_indoor_specs(Field):
    """Return ObjectSpec records for all 45 adjustable indoor props, textiles, travel goods and plants."""
    specs = []

    # ── Textiles, Floor & Wall Decor (7) ─────────────────────────────────────

    specs.append(ObjectSpec(
        kind='parquet',
        label='Parquet Floor Bay',
        home=FLOORS_HOME,
        subgroup='Floor',
        route='venue/createParquet',
        factory='createParquet',
        default_preset='Atelier Square',
        fields=(
            Field('width', 'Width', 'm', (1.20, 6.00), 4.00, 'Size', 2,
                  {'Cabinet Floor': 2.40, 'Gallery Hall': 5.60},
                  'Set the parquet floor span along X'),
            Field('depth', 'Depth', 'm', (1.20, 6.00), 4.00, 'Size', 2,
                  {'Cabinet Floor': 2.40, 'Gallery Hall': 4.40},
                  'Set the parquet floor depth along Z'),
            Field('block_size', 'Tile Module', 'm', (0.30, 0.90), 0.546, 'Pattern', 3,
                  {'Cabinet Floor': 0.40, 'Gallery Hall': 0.72},
                  'Set the alternating basketweave oak tile size'),
        ),
        to_js=lambda v: {
            'width': v['width'], 'depth': v['depth'], 'blockSize': v['block_size'],
            'pixelWidth': 128, 'pixelHeight': 128,
        },
        measure={'width': ('x', 1.0), 'depth': ('y', 1.0)},
        allow_open=('Parquet', 'parquet', 'part'),
        sources=('18th–19th century Versailles and basketweave oak parquetry standards',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='woven_rug',
        label='Woven Carpet',
        home=RUGS_HOME,
        subgroup='Textiles',
        route='venue/createWovenRug',
        factory='createWovenRug',
        default_preset='Study Carpet',
        fields=(
            Field('width', 'Length', 'm', (1.20, 5.00), 3.50, 'Size', 2,
                  {'Hearth Rug': 2.00, 'Salon Carpet': 4.60},
                  'Set the woven carpet length'),
            Field('depth', 'Width', 'm', (0.90, 3.60), 2.00, 'Size', 2,
                  {'Hearth Rug': 1.30, 'Salon Carpet': 3.10},
                  'Set the woven carpet width'),
            Field('palette', 'Weave Palette', 'choice', RUG_PALETTES, 'Night Study', 'Finish', 2,
                  {'Hearth Rug': 'Crimson Persian', 'Salon Carpet': 'Indigo Anatolian'},
                  'Select the knotted wool field and border colour palette'),
        ),
        to_js=lambda v: {
            'width': v['width'],
            'depth': v['depth'],
            'pixelWidth': 128, 'pixelHeight': 128,
            **({'colors': RUG_PALETTE_TO_JS[v['palette']]} if RUG_PALETTE_TO_JS[v['palette']] else {}),
        },
        measure={'width': ('x', 1.0), 'depth': ('y', 1.0)},
        allow_open=('WovenRug', 'rug', 'part'),
        sources=('19th-century knotted wool study and hearth carpet proportions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='framed_portrait',
        label='Framed Portrait',
        home=ART_HOME,
        subgroup='Wall Decor',
        route='venue/createFramedPortrait',
        factory='createFramedPortrait',
        default_preset='Musician Portrait',
        fields=(
            Field('width', 'Width', 'm', (0.22, 0.80), 0.36, 'Size', 2,
                  {'Cabinet Print': 0.28, 'Gallery Canvas': 0.62},
                  'Set the outer walnut frame width'),
            Field('height', 'Height', 'm', (0.28, 1.05), 0.46, 'Size', 2,
                  {'Cabinet Print': 0.36, 'Gallery Canvas': 0.82},
                  'Set the outer walnut frame height'),
            Field('hat', 'Hat Motif', 'bool', (False, True), True, 'Subject', 2,
                  {'Cabinet Print': False, 'Gallery Canvas': True},
                  'Include the portrait figure brimmed hat'),
            Field('guitar', 'Guitar Motif', 'bool', (False, True), True, 'Subject', 2,
                  {'Cabinet Print': False, 'Gallery Canvas': True},
                  'Include the held parlor guitar'),
        ),
        to_js=lambda v: {'width': v['width'], 'height': v['height'], 'hat': v['hat'], 'guitar': v['guitar']},
        measure={'width': ('x', 1.0), 'height': ('z', 1.0)},
        post_build=_framed_portrait_post_build,
        origin='wall',
        sources=('19th-century European studio portrait frame proportions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='pillow',
        label='Bed Pillow',
        home=TEXTILES_HOME,
        subgroup='Textiles',
        route='soft_press/createPillow',
        factory='createPillow',
        default_preset='Standard Down',
        fields=(
            Field('width', 'Width', 'm', (0.34, 0.78), 0.52, 'Size', 2,
                  {'Square Cushion': 0.44, 'King Bolster': 0.72},
                  'Set the pillow width'),
            Field('depth', 'Depth', 'm', (0.26, 0.56), 0.38, 'Size', 2,
                  {'Square Cushion': 0.44, 'King Bolster': 0.46},
                  'Set the pillow depth'),
            Field('height', 'Loft', 'm', (0.09, 0.22), 0.14, 'Size', 2,
                  {'Square Cushion': 0.16, 'King Bolster': 0.17},
                  'Set the pillow crown height'),
            Field('swatch', 'Cover Fabric', 'choice', PILLOW_SWATCHES, 'Parchment', 'Finish', 2,
                  {'Square Cushion': 'Velvet', 'King Bolster': 'Linen'},
                  'Select the cover cloth swatch'),
        ),
        to_js=lambda v: {
            'width': v['width'], 'depth': v['depth'], 'height': v['height'],
            'swatch': PILLOW_SWATCH_TO_JS[v['swatch']],
        },
        sources=('Standard European down bed pillow and throw cushion dimensions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='floor_cushion',
        label='Floor Cushion',
        home=TEXTILES_HOME,
        subgroup='Textiles',
        route='soft_press/createFloorCushion',
        factory='createFloorCushion',
        default_preset='Oxblood Wool',
        fields=(
            Field('width', 'Width', 'm', (0.45, 0.95), 0.68, 'Size', 2,
                  {'Zabuton Mat': 0.58, 'Ottoman Pouf': 0.84},
                  'Set the floor cushion width'),
            Field('depth', 'Depth', 'm', (0.45, 0.95), 0.68, 'Size', 2,
                  {'Zabuton Mat': 0.58, 'Ottoman Pouf': 0.84},
                  'Set the floor cushion depth'),
            Field('height', 'Thickness', 'm', (0.07, 0.22), 0.12, 'Size', 2,
                  {'Zabuton Mat': 0.08, 'Ottoman Pouf': 0.18},
                  'Set the floor cushion thickness'),
            Field('swatch', 'Cover Fabric', 'choice', PILLOW_SWATCHES, 'Oxblood Cloth', 'Finish', 2,
                  {'Zabuton Mat': 'Slate Blue', 'Ottoman Pouf': 'Olive Cloth'},
                  'Select the cover wool or linen swatch'),
        ),
        to_js=lambda v: {
            'width': v['width'], 'depth': v['depth'], 'height': v['height'],
            'swatch': PILLOW_SWATCH_TO_JS[v['swatch']],
        },
        sources=('Japanese zabuton and Near-Eastern tufted floor cushion dimensions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='curtain_drape',
        label='Window Curtain',
        home=TEXTILES_HOME,
        subgroup='Textiles',
        route='settings_outdoor/common/createCurtain',
        factory='createCurtain',
        default_preset='Sheer Linen Pair',
        fields=(
            Field('style', 'Style', 'choice', CURTAIN_STYLES, 'Sheer Linen', 'Style', 2,
                  {'Heavy Velvet Drape': 'Heavy Velvet', 'Japanese Noren': 'Noren Split'},
                  'Select the historical curtain cut, pelmet and tieback style'),
            Field('width', 'Width', 'm', (0.70, 2.40), 1.10, 'Size', 2,
                  {'Heavy Velvet Drape': 1.45, 'Japanese Noren': 1.00},
                  'Set the curtain rod span'),
            Field('height', 'Drop', 'm', (0.90, 2.80), 1.80, 'Size', 2,
                  {'Heavy Velvet Drape': 2.30, 'Japanese Noren': 1.20},
                  'Set the hanging drop from the rail'),
            Field('open_share', 'Open Parting', '%', (0.0, 85.0), 34.0, 'Pose', 2,
                  {'Heavy Velvet Drape': 42.0, 'Japanese Noren': 15.0},
                  'Part the curtains open along the rod'),
        ),
        to_js=lambda v: {
            'style': CURTAIN_STYLE_TO_JS[v['style']],
            'width': v['width'],
            'height': v['height'],
            'openShare': round(v['open_share'] / 100.0, 4),
        },
        origin='center',
        sources=('Historical European, Ottoman, Greek and Japanese window drapery proportions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='linen_curtain',
        label='Ring-Hung Linen Curtain',
        home=TEXTILES_HOME,
        subgroup='Textiles',
        route='organics/createLinenCurtain',
        factory='createLinenCurtain',
        default_preset='Atelier Panel',
        fields=(
            Field('width', 'Width', 'm', (0.55, 2.60), 1.25, 'Size', 2,
                  {'Narrow Casement': 0.75, 'Wide Studio Drape': 2.10},
                  'Set the draped linen width'),
            Field('height', 'Drop', 'm', (1.00, 3.20), 2.15, 'Size', 2,
                  {'Narrow Casement': 1.50, 'Wide Studio Drape': 2.80},
                  'Set the linen drop length from the curtain rings'),
            Field('folds', 'Pleat Folds', 'count', (3, 13), 7, 'Detail', 2,
                  {'Narrow Casement': 5, 'Wide Studio Drape': 11},
                  'Set the number of vertical pleated folds'),
        ),
        to_js=lambda v: {'width': v['width'], 'height': v['height'], 'folds': v['folds']},
        origin='center',
        sources=('Ring-hung architectural linen drapery panel proportions',),
        group_tag='props_indoor',
    ))

    # ── Bags, Luggage & Walking Sticks (6) ───────────────────────────────────

    specs.append(ObjectSpec(
        kind='shopping_bag',
        label='Shopping Bag',
        home=BAGS_HOME,
        subgroup='Bags',
        route='bags/createShoppingBag',
        factory='createShoppingBag',
        default_preset='Kraft Carrier',
        fields=(
            Field('width', 'Width', 'm', (0.22, 0.46), 0.32, 'Size', 2,
                  {'Boutique Bag': 0.28, 'Market Tote': 0.42},
                  'Set the gusseted bag width'),
            Field('depth', 'Depth', 'm', (0.09, 0.22), 0.145, 'Size', 3,
                  {'Boutique Bag': 0.12, 'Market Tote': 0.19},
                  'Set the gusset depth'),
            Field('height', 'Height', 'm', (0.20, 0.48), 0.34, 'Size', 2,
                  {'Boutique Bag': 0.36, 'Market Tote': 0.40},
                  'Set the bag body height'),
            Field('style', 'Paper / Cloth', 'choice', BAG_STYLES, 'Kraft Paper', 'Finish', 2,
                  {'Boutique Bag': 'Boutique Dark Green', 'Market Tote': 'Natural Canvas'},
                  'Select kraft paper, boutique dark green or canvas'),
        ),
        to_js=lambda v: {
            'width': v['width'], 'depth': v['depth'], 'height': v['height'],
            'style': BAG_STYLE_TO_JS[v['style']],
        },
        sources=('Retail paper carrier and woven market tote proportions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='suitcase',
        label='Leather Suitcase',
        home=BAGS_HOME,
        subgroup='Bags',
        route='bags/createSuitcase',
        factory='createSuitcase',
        default_preset='Cabin Valise',
        fields=(
            Field('width', 'Width', 'm', (0.42, 0.68), 0.50, 'Size', 2,
                  {'Overnight Case': 0.43, 'Steamer Case': 0.66},
                  'Set the hard-sided suitcase width'),
            Field('depth', 'Depth', 'm', (0.14, 0.28), 0.19, 'Size', 2,
                  {'Overnight Case': 0.15, 'Steamer Case': 0.24},
                  'Set the suitcase thickness'),
            Field('body_height', 'Body Height', 'm', (0.28, 0.48), 0.355, 'Size', 3,
                  {'Overnight Case': 0.29, 'Steamer Case': 0.45},
                  'Set the case body height excluding feet and handle'),
        ),
        to_js=lambda v: {'width': v['width'], 'depth': v['depth'], 'bodyHeight': v['body_height']},
        sources=('Early 20th-century leather cabin valise and travel trunk proportions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='backpack',
        label='Canvas Backpack',
        home=BAGS_HOME,
        subgroup='Bags',
        route='bags/createBackpack',
        factory='createBackpack',
        default_preset='Daypack',
        fields=(
            Field('width', 'Width', 'm', (0.24, 0.42), 0.31, 'Size', 2,
                  {'Compact Satchel': 0.26, 'Field Rucksack': 0.38},
                  'Set the backpack width'),
            Field('depth', 'Depth', 'm', (0.11, 0.24), 0.155, 'Size', 3,
                  {'Compact Satchel': 0.125, 'Field Rucksack': 0.21},
                  'Set the pack depth'),
            Field('height', 'Height', 'm', (0.34, 0.54), 0.42, 'Size', 2,
                  {'Compact Satchel': 0.36, 'Field Rucksack': 0.50},
                  'Set the backpack height'),
        ),
        to_js=lambda v: {'width': v['width'], 'depth': v['depth'], 'height': v['height']},
        sources=('Everyday canvas daypack and field rucksack proportions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='umbrella',
        label='Walking Umbrella',
        home=BAGS_HOME,
        subgroup='Travel',
        route='bags/createUmbrella',
        factory='createUmbrella',
        default_preset='Open City Umbrella',
        fields=(
            Field('length', 'Length', 'm', (0.74, 1.02), 0.88, 'Size', 2,
                  {'Furled City Umbrella': 0.88, 'Compact Folding': 0.76},
                  'Set the shaft length from ferrule to crook handle'),
            Field('canopy_radius', 'Canopy Radius', 'm', (0.36, 0.65), 0.50, 'Size', 2,
                  {'Furled City Umbrella': 0.50, 'Compact Folding': 0.42},
                  'Set the open umbrella canopy radius'),
            Field('open', 'Open Canopy', '%', (0.0, 100.0), 100.0, 'Pose', 2,
                  {'Furled City Umbrella': 0.0, 'Compact Folding': 50.0},
                  'Slide the runner to unfurl the umbrella canopy'),
        ),
        to_js=lambda v: {'length': v['length'], 'canopyRadius': v['canopy_radius'], 'open': round(v['open'] / 100.0, 4)},
        sources=('British crook-handle walking umbrella geometry',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='cardboard_box',
        label='Corrugated Carry Box',
        home=BAGS_HOME,
        subgroup='Bags',
        route='bags/createCardboardBox',
        factory='createCardboardBox',
        default_preset='Archive Carton',
        fields=(
            Field('width', 'Width', 'm', (0.26, 0.62), 0.40, 'Size', 2,
                  {'Small Parcel': 0.28, 'Removal Carton': 0.56},
                  'Set the overall carton width'),
            Field('depth', 'Depth', 'm', (0.22, 0.48), 0.30, 'Size', 2,
                  {'Small Parcel': 0.22, 'Removal Carton': 0.42},
                  'Set the overall carton depth'),
            Field('height', 'Height', 'm', (0.18, 0.46), 0.28, 'Size', 2,
                  {'Small Parcel': 0.18, 'Removal Carton': 0.40},
                  'Set the overall carton height'),
        ),
        to_js=lambda v: {
            'width': round(v['width'] - 0.0089, 4),
            'depth': round(v['depth'] - 0.0051, 4),
            'height': round(v['height'] - 0.0045, 4),
        },
        measure={'width': ('x', 1.0), 'depth': ('y', 1.0), 'height': ('z', 1.0)},
        sources=('Standard slotted corrugated archive and removal carton dimensions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='walking_stick',
        label='Walking Stick & Staff',
        home=STICKS_HOME,
        subgroup='Travel',
        route='sticks/createStick',
        factory='createStick',
        default_preset='Crook Walking Cane',
        fields=(
            Field('variant', 'Form', 'choice', STICK_VARIANTS, 'Crook Cane', 'Style', 2,
                  {'Gold-Head Cane': 'Gold-Head Cane', 'Pilgrim Staff': 'Pilgrim Staff'},
                  'Select from 17 historical walking canes, staffs, crosiers and poles'),
            Field('scale', 'Height Scale', '%', (85.0, 115.0), 100.0, 'Size', 2,
                  {'Gold-Head Cane': 102.0, 'Pilgrim Staff': 100.0},
                  'Scale the stick or staff height around its historical proportion'),
        ),
        to_js=lambda v: {
            'variant': STICK_VARIANT_TO_JS[v['variant']],
            'length': round(STICK_DEFAULT_H[v['variant']] * v['scale'] / 100.0, 4),
        },
        sources=('Historical walking cane, shepherd crook, pilgrim staff and crosier proportions',),
        group_tag='props_indoor',
    ))

    # ── Smoking & Small Table Goods (11) ─────────────────────────────────────

    specs.append(ObjectSpec(
        kind='cigar',
        label='Hand-Rolled Cigar',
        home=SMOKING_HOME,
        subgroup='Smoking',
        route='smoking/createCigar',
        factory='createCigar',
        default_preset='Colorado Corona',
        fields=(
            Field('variant', 'Vitola', 'choice', CIGAR_VARIANTS, 'Corona', 'Style', 2,
                  {'Maduro Robusto': 'Robusto', 'Claro Lancero': 'Lancero'},
                  'Select the traditional Cuban vitola length and ring gauge'),
            Field('wrapper', 'Wrapper Shade', 'choice', CIGAR_WRAPPERS, 'Colorado', 'Finish', 2,
                  {'Maduro Robusto': 'Maduro', 'Claro Lancero': 'Claro'},
                  'Select claro, colorado or dark maduro leaf wrapper'),
            Field('cut', 'Cap Cut', 'bool', (False, True), False, 'State', 2,
                  {'Maduro Robusto': True, 'Claro Lancero': False},
                  'Remove the cigar cap for smoking'),
        ),
        to_js=lambda v: {
            'variant': CIGAR_VARIANT_TO_JS[v['variant']],
            'wrapper': CIGAR_WRAPPER_TO_JS[v['wrapper']],
            'cut': v['cut'],
        },
        origin='center',
        sources=('Traditional Havana cigar vitola dimensions (corona, robusto, lancero, piramide)',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='cigarette',
        label='Cigarette',
        home=SMOKING_HOME,
        subgroup='Smoking',
        route='smoking/createCigarette',
        factory='createCigarette',
        default_preset='King Filter',
        fields=(
            Field('variant', 'Style', 'choice', ('Filter Tip', 'Plain Unfiltered'), 'Filter Tip', 'Style', 2,
                  {'Plain Unfiltered': 'Plain Unfiltered', 'King Filter': 'Filter Tip'},
                  'Select cork-tipped filter or plain unfiltered cigarette'),
        ),
        to_js=lambda v: {'variant': 'cigarette_filter' if v['variant'] == 'Filter Tip' else 'cigarette_plain'},
        origin='center',
        sources=('Standard 84 mm filter and 70 mm unfiltered cigarette dimensions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='cigarette_holder',
        label='Cigarette Holder',
        home=SMOKING_HOME,
        subgroup='Smoking',
        route='smoking/createCigaretteHolder',
        factory='createCigaretteHolder',
        default_preset='Bakelite Resin',
        fields=(
            Field('variant', 'Material', 'choice', ('Resin & Gold Band', 'Turned Silver'), 'Resin & Gold Band', 'Style', 2,
                  {'Turned Silver': 'Turned Silver', 'Bakelite Resin': 'Resin & Gold Band'},
                  'Select dark resin with gold band or turned metal stem'),
        ),
        to_js=lambda v: {'variant': 'holder_resin' if v['variant'] == 'Resin & Gold Band' else 'holder_metal'},
        origin='center',
        sources=('1920s–1930s Art Deco resin and silver cigarette holder dimensions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='smoking_pipe',
        label='Tobacco Pipe',
        home=SMOKING_HOME,
        subgroup='Smoking',
        route='smoking/createPipe',
        factory='createPipe',
        default_preset='Briar Billiard',
        fields=(
            Field('variant', 'Shape', 'choice', PIPE_VARIANTS, 'Billiard', 'Style', 2,
                  {'Calabash Gourd': 'Calabash', 'Churchwarden': 'Churchwarden'},
                  'Select from 7 traditional pipe forms including briar, meerschaum, clay and kiseru'),
            Field('fill', 'Bowl Fill', '%', (0.0, 100.0), 75.0, 'State', 2,
                  {'Calabash Gourd': 90.0, 'Churchwarden': 35.0},
                  'Adjust the packed tobacco fill depth inside the bowl'),
        ),
        to_js=lambda v: {'variant': PIPE_VARIANT_TO_JS[v['variant']], 'fill': round(v['fill'] / 100.0, 4)},
        origin='center',
        sources=('Traditional briar, calabash, meerschaum, clay and Japanese kiseru pipe proportions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='smokers_ashtray',
        label='Table Ashtray',
        home=SMOKING_HOME,
        subgroup='Smoking',
        route='smoking/createSmokersAshtray',
        factory='createSmokersAshtray',
        default_preset='Brass Salver',
        fields=(
            Field('variant', 'Form', 'choice', SMOKER_TRAY_VARIANTS, 'Salver', 'Style', 2,
                  {'Pressed Glass': 'Pressed Glass', 'Rail Cigar Rest': 'Rail'},
                  'Select brass salver, ball-cone, pressed glass or rail ashtray'),
            Field('ash', 'Ash Level', '%', (0.0, 100.0), 0.0, 'State', 2,
                  {'Pressed Glass': 55.0, 'Rail Cigar Rest': 25.0},
                  'Accumulate ash mound in the ashtray basin'),
        ),
        to_js=lambda v: {'variant': SMOKER_TRAY_TO_JS[v['variant']], 'ash': round(v['ash'] / 100.0, 4)},
        allow_joinery=(('ash', 'dish'), ('ash', 'bowl'), ('ash', 'block')),
        sources=('Mid-century brass, pressed glass and club cigar ashtray forms',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='matchbox',
        label='Safety Matchbox',
        home=SMOKING_HOME,
        subgroup='Smoking',
        route='smoking/createMatchbox',
        factory='createMatchbox',
        default_preset='Closed Box',
        fields=(
            Field('open', 'Tray Open', '%', (0.0, 100.0), 0.0, 'Pose', 2,
                  {'Half Open': 45.0, 'Drawer Extended': 85.0},
                  'Slide the inner match tray out of the striker sleeve'),
        ),
        to_js=lambda v: {'open': round(v['open'] / 100.0, 4)},
        sources=('Standard European 50 mm card safety matchbox proportions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='flint_lighter',
        label='Flint Lighter',
        home=SMOKING_HOME,
        subgroup='Smoking',
        route='smoking/createFlintLighter',
        factory='createFlintLighter',
        default_preset='Brass Pocket Lighter',
        fields=(
            Field('variant', 'Format', 'choice', ('Pocket Brass', 'Table Steel'), 'Pocket Brass', 'Style', 2,
                  {'Table Steel': 'Table Steel'},
                  'Select hinged brass pocket lighter or heavy steel table lighter'),
        ),
        to_js=lambda v: {'variant': 'lighter_pocket' if v['variant'] == 'Pocket Brass' else 'lighter_table'},
        sources=('Mid-20th-century flip-top petrol pocket and table flint lighter dimensions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='cigar_cutter',
        label='Guillotine Cigar Cutter',
        home=SMOKING_HOME,
        subgroup='Smoking',
        route='smoking/createCigarCutter',
        factory='createCigarCutter',
        default_preset='Open Blades',
        fields=(
            Field('blade', 'Blade Closure', '%', (0.0, 100.0), 0.0, 'Pose', 2,
                  {'Half Closed': 50.0, 'Snipped Shut': 100.0},
                  'Slide the stainless guillotine blade across the aperture'),
        ),
        to_js=lambda v: {'blade': round(v['blade'] / 100.0, 4)},
        sources=('Stainless double-plate guillotine cigar cutter geometry',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='tobacco_pouch',
        label='Leather Tobacco Pouch',
        home=SMOKING_HOME,
        subgroup='Smoking',
        route='smoking/createTobaccoPouch',
        factory='createTobaccoPouch',
        default_preset='Folded Shut',
        fields=(
            Field('open', 'Flap Open', '%', (0.0, 100.0), 0.0, 'Pose', 2,
                  {'Half Lifted': 45.0, 'Open Pouch': 90.0},
                  'Lift the snap-stud leather flap to expose the tobacco pocket'),
        ),
        to_js=lambda v: {'open': round(v['open'] / 100.0, 4)},
        sources=('Fold-over stitched leather pipe tobacco pouch dimensions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='cigar_box',
        label='Cedar Cigar Box',
        home=SMOKING_HOME,
        subgroup='Smoking',
        route='smoking/createCigarBox',
        factory='createCigarBox',
        default_preset='Closed Humidor',
        fields=(
            Field('lid', 'Lid Open', '%', (0.0, 100.0), 0.0, 'Pose', 2,
                  {'Ajar': 35.0, 'Open Display': 85.0},
                  'Lift the hinged Spanish cedar lid to display the cigars'),
        ),
        to_js=lambda v: {'lid': round(v['lid'] / 100.0, 4)},
        sources=('Spanish cedar 25-count dress cigar box proportions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='cigarette_case',
        label='Silver Cigarette Case',
        home=SMOKING_HOME,
        subgroup='Smoking',
        route='smoking/createCigaretteCase',
        factory='createCigaretteCase',
        default_preset='Closed Case',
        fields=(
            Field('open', 'Case Open', '%', (0.0, 100.0), 0.0, 'Pose', 2,
                  {'Cracked Open': 35.0, 'Open Presentation': 85.0},
                  'Open the hinged silver pocket case with brass catch'),
        ),
        to_js=lambda v: {'open': round(v['open'] / 100.0, 4)},
        sources=('Art Deco hinged silver pocket cigarette case proportions',),
        group_tag='props_indoor',
    ))

    # ── Cleaning, Grooming, Footwear, Games, Birds & Storage Props (12) ──────

    specs.append(ObjectSpec(
        kind='broom',
        label='Sweeping Broom',
        home=TOOLS_HOME,
        subgroup='Cleaning',
        route='cleaning/createBroom',
        factory='createBroom',
        default_preset='Corn-Straw Broom',
        fields=(
            Field('length', 'Handle Length', 'm', (1.00, 1.75), 1.40, 'Size', 2,
                  {'Short Hearth Broom': 1.08, 'Workshop Push Broom': 1.56},
                  'Set the overall broom length'),
            Field('width', 'Head Width', 'm', (0.20, 0.48), 0.30, 'Size', 2,
                  {'Short Hearth Broom': 0.24, 'Workshop Push Broom': 0.42},
                  'Set the sweeping bristle fan width'),
            Field('fan', 'Head Style', 'choice', ('Bound Straw', 'Flat Bristle'), 'Bound Straw', 'Style', 2,
                  {'Short Hearth Broom': 'Bound Straw', 'Workshop Push Broom': 'Flat Bristle'},
                  'Select traditional bound straw fan or flat workshop brush'),
        ),
        to_js=lambda v: {
            'length': v['length'],
            'width': v['width'],
            'fan': 'straw' if v['fan'] == 'Bound Straw' else 'flat',
        },
        origin='center',
        sources=('Traditional stitched corn-straw and flat domestic broom dimensions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='dustpan',
        label='Long-Handle Dustpan',
        home=TOOLS_HOME,
        subgroup='Cleaning',
        route='cleaning/createDustpan',
        factory='createDustpan',
        default_preset='Lobby Pan',
        fields=(
            Field('width', 'Pan Width', 'm', (0.18, 0.42), 0.25, 'Size', 2,
                  {'Hearth Hand Pan': 0.20, 'Wide Workshop Pan': 0.36},
                  'Set the sheet-metal scoop width'),
            Field('depth', 'Pan Depth', 'm', (0.14, 0.34), 0.22, 'Size', 2,
                  {'Hearth Hand Pan': 0.17, 'Wide Workshop Pan': 0.28},
                  'Set the scoop tray depth'),
            Field('stick', 'Handle Length', 'm', (0.24, 1.10), 0.76, 'Size', 2,
                  {'Hearth Hand Pan': 0.32, 'Wide Workshop Pan': 0.96},
                  'Set the wooden handle height'),
        ),
        to_js=lambda v: {'width': v['width'], 'depth': v['depth'], 'stick': v['stick']},
        sources=('Galvanized sheet-metal lobby and hearth dustpan proportions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='ground_litter',
        label='Scattered Leaves & Litter',
        home=TOOLS_HOME,
        subgroup='Cleaning',
        route='cleaning/createLitter',
        factory='createLitter',
        default_preset='Autumn Leaf Drift',
        fields=(
            Field('count', 'Piece Count', 'count', (12, 160), 40, 'Detail', 2,
                  {'Sparse Paper Scraps': 24, 'Dense Leaf Patch': 110},
                  'Set the number of fallen leaves or paper scraps scattered on the ground'),
            Field('spread', 'Patch Width', 'm', (0.40, 2.20), 1.00, 'Size', 2,
                  {'Sparse Paper Scraps': 0.80, 'Dense Leaf Patch': 1.60},
                  'Set the square ground footprint width over which pieces scatter'),
            Field('size', 'Leaf Size', 'm', (0.025, 0.085), 0.042, 'Size', 3,
                  {'Sparse Paper Scraps': 0.052, 'Dense Leaf Patch': 0.048},
                  'Set the average individual leaf or scrap length'),
            Field('palette', 'Material Mix', 'choice', LITTER_PALETTES, 'Autumn Leaves', 'Finish', 2,
                  {'Sparse Paper Scraps': 'Paper Scraps', 'Dense Leaf Patch': 'Dry Bark & Moss'},
                  'Choose autumn leaves, workshop paper scraps or dry bark and moss'),
        ),
        to_js=lambda v: {
            'count': int(v['count']),
            'area': [-round(v['spread'] / 2.0, 4), -round(v['spread'] / 2.0, 4),
                     round(v['spread'] / 2.0, 4), round(v['spread'] / 2.0, 4)],
            'size': v['size'],
            'colors': LITTER_PALETTE_TO_JS[v['palette']],
        },
        allow_joinery=(('Litter', 'Litter'),),
        sources=('Scattered curled dry leaves and workshop floor scraps (cleaning.js)',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='hair_scissors',
        label='Barber Scissors',
        home=GROOMING_HOME,
        subgroup='Grooming',
        route='grooming/createHairScissors',
        factory='createHairScissors',
        default_preset='6.5-Inch Shears',
        fields=(
            Field('length', 'Length', 'm', (0.125, 0.235), 0.165, 'Size', 3,
                  {'Fine Trim 5.5 in': 0.140, 'Long Barber 8 in': 0.205},
                  'Set the forged steel shear length'),
        ),
        to_js=lambda v: {'length': v['length']},
        origin='center',
        sources=('Forged stainless barbering shears (5.5 to 8 inch) dimensions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='comb',
        label='Horn Dressing Comb',
        home=GROOMING_HOME,
        subgroup='Grooming',
        route='grooming/createComb',
        factory='createComb',
        default_preset='Dressing Comb',
        fields=(
            Field('row', 'Tooth Row Length', 'm', (0.060, 0.165), 0.105, 'Size', 3,
                  {'Pocket Comb': 0.075, 'Barber Comb': 0.145},
                  'Set the length of the comb tooth row'),
            Field('teeth', 'Tooth Depth', 'm', (0.012, 0.036), 0.020, 'Size', 3,
                  {'Pocket Comb': 0.015, 'Barber Comb': 0.028},
                  'Set the tooth length'),
            Field('handle', 'Handle Length', 'm', (0.055, 0.120), 0.085, 'Size', 3,
                  {'Pocket Comb': 0.060, 'Barber Comb': 0.100},
                  'Set the handle tail length'),
        ),
        to_js=lambda v: {'row': v['row'], 'teeth': v['teeth'], 'handle': v['handle']},
        origin='center',
        sources=('Traditional horn dressing and barber comb dimensions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='footwear',
        label='Single Shoe / Boot',
        home=SHOES_HOME,
        subgroup='Footwear',
        route='footwear/createFootwear',
        factory='createFootwear',
        default_preset='Brown Oxford',
        fields=(
            Field('kind', 'Style', 'choice', FOOTWEAR_KINDS, 'Oxford', 'Style', 2,
                  {'Chelsea Boot': 'Chelsea Boot', 'Court Pump': 'Court Pump'},
                  'Select from 11 shoe and boot lasts'),
            Field('length', 'Foot Length', 'm', (0.21, 0.33), 0.275, 'Size', 3,
                  {'Chelsea Boot': 0.285, 'Court Pump': 0.245},
                  'Set the shoe last length'),
            Field('color', 'Leather Shade', 'choice', SHOE_COLORS, 'Espresso Brown', 'Finish', 2,
                  {'Chelsea Boot': 'Jet Black', 'Court Pump': 'Oxblood'},
                  'Select the upper leather finish'),
            Field('side', 'Foot', 'choice', ('Right', 'Left'), 'Right', 'Style', 2,
                  {'Chelsea Boot': 'Right', 'Court Pump': 'Left'},
                  'Mirror for right or left foot last'),
        ),
        to_js=lambda v: {
            'kind': FOOTWEAR_KIND_TO_JS[v['kind']],
            'length': v['length'],
            'color': SHOE_COLOR_TO_JS[v['color']],
            'side': v['side'].lower(),
        },
        sources=('European Goodyear-welted shoe and boot last proportions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='footwear_pair',
        label='Pair of Shoes / Boots',
        home=SHOES_HOME,
        subgroup='Footwear',
        route='footwear/createFootwearPair',
        factory='createFootwearPair',
        default_preset='Oxford Pair',
        fields=(
            Field('kind', 'Style', 'choice', FOOTWEAR_KINDS, 'Oxford', 'Style', 2,
                  {'Work Boots': 'Work Boot', 'House Slippers': 'Slipper'},
                  'Select from 11 shoe and boot lasts'),
            Field('length', 'Foot Length', 'm', (0.21, 0.33), 0.275, 'Size', 3,
                  {'Work Boots': 0.295, 'House Slippers': 0.260},
                  'Set the shoe last length'),
            Field('color', 'Leather Shade', 'choice', SHOE_COLORS, 'Espresso Brown', 'Finish', 2,
                  {'Work Boots': 'Chestnut Tan', 'House Slippers': 'Slate Navy'},
                  'Select the upper leather finish'),
            Field('turn', 'Toe Turn-Out', 'rad', (0.0, 0.35), 0.05, 'Pose', 2,
                  {'Work Boots': 0.14, 'House Slippers': 0.21},
                  'Angle the toes slightly outward in a resting stance'),
        ),
        to_js=lambda v: {
            'kind': FOOTWEAR_KIND_TO_JS[v['kind']],
            'length': v['length'],
            'color': SHOE_COLOR_TO_JS[v['color']],
            'turn': round(v['turn'], 6),
        },
        sources=('Standing footwear pair placement and last proportions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='backgammon_set',
        label='Backgammon Board',
        home=GAMES_HOME,
        subgroup='Games',
        route='board_games/createBackgammonSet',
        factory='createBackgammonSet',
        default_preset='Club Board',
        fields=(
            Field('checker', 'Checker Diameter', 'm', (0.024, 0.048), 0.032, 'Size', 3,
                  {'Travel Set': 0.025, 'Tournament Board': 0.044},
                  'Scale the entire board proportionally from the checker diameter'),
            Field('palette', 'Checker Colours', 'choice', BACKGAMMON_PALETTES, 'Ivory & Walnut', 'Finish', 2,
                  {'Travel Set': 'Bone & Ebony', 'Tournament Board': 'Alabaster & Crimson'},
                  'Select light and dark checker tones'),
        ),
        to_js=lambda v: {'checker': v['checker'], 'colors': BACKGAMMON_PALETTE_TO_JS[v['palette']]},
        sources=('Tournament wooden backgammon board and checker proportions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='football',
        label='Panelled Football',
        home=GAMES_HOME,
        subgroup='Play',
        route='sports/createFootball',
        factory='createFootball',
        default_preset='Match Size 5',
        fields=(
            Field('diameter', 'Diameter', 'm', (0.12, 0.30), 0.22, 'Size', 3,
                  {'Youth Size 3': 0.184, 'Oversize Ball': 0.280},
                  'Set the overall leather ball diameter'),
            Field('palette', 'Panel Colours', 'choice', FOOTBALL_PALETTES, 'Classic White & Black', 'Finish', 2,
                  {'Youth Size 3': 'Ivory & Navy', 'Oversize Ball': 'Vintage Tan & Brown'},
                  'Select the light and dark leather panel colours'),
        ),
        to_js=lambda v: {'radius': round(v['diameter'] / 2.0, 5), 'colors': FOOTBALL_PALETTE_TO_JS[v['palette']]},
        measure={'diameter': ('x', 1.0)},
        sources=('IFAB Law 2 Size 5 truncated-icosahedron football proportions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='perching_bird',
        label='Perching Bird',
        home=BIRDS_HOME,
        subgroup='Fauna',
        route='birds/createPerchingBird',
        factory='createPerchingBird',
        default_preset='Study Raven',
        fields=(
            Field('species', 'Species', 'choice', BIRD_SPECIES, 'Raven', 'Species', 2,
                  {'City Pigeon': 'Pigeon', 'Barn Owl': 'Owl'},
                  'Select raven, crow, pigeon or owl anatomy and plumage'),
            Field('scale', 'Size Scale', '%', (75.0, 135.0), 100.0, 'Size', 2,
                  {'City Pigeon': 95.0, 'Barn Owl': 115.0},
                  'Scale the bird body proportionally'),
        ),
        to_js=lambda v: {'species': BIRD_SPECIES_TO_JS[v['species']], 'scale': round(v['scale'] / 100.0, 4)},
        sources=('Corvid, columbid and owl perched silhouette proportions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='loose_floorboard',
        label='Loose Floorboard',
        home=FLOORS_HOME,
        subgroup='Floor',
        route='gothic_study/createLooseFloorboard',
        factory='createLooseFloorboard',
        default_preset='Pried Board',
        fields=(
            Field('length', 'Length', 'm', (0.55, 1.50), 0.88, 'Size', 2,
                  {'Flush Patch': 0.72, 'Long Pry': 1.30},
                  'Set the oak floorboard plank length'),
            Field('width', 'Width', 'm', (0.28, 0.75), 0.48, 'Size', 2,
                  {'Flush Patch': 0.36, 'Long Pry': 0.62},
                  'Set the floorboard opening width'),
            Field('flush', 'Seated Flush', 'bool', (False, True), False, 'State', 2,
                  {'Flush Patch': True, 'Long Pry': False},
                  'Close the loose plank flush with the surrounding floorboards'),
        ),
        to_js=lambda v: {'length': v['length'], 'width': v['width'], 'flush': v['flush']},
        origin='center',
        sources=('19th-century wide-board oak flooring joinery proportions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='cargo_barrel',
        label='Oak Cargo Barrel',
        home=BAGS_HOME,
        subgroup='Storage Props',
        route='settings_outdoor/common/createCargoBarrel',
        factory='createCargoBarrel',
        default_preset='Standing Cask',
        fields=(
            Field('height', 'Height', 'm', (0.55, 1.15), 0.84, 'Size', 2,
                  {'Small Keg': 0.60, 'Laid Hogshead': 0.96},
                  'Set the coopered oak stave height'),
            Field('radius', 'Head Radius', 'm', (0.18, 0.40), 0.28, 'Size', 2,
                  {'Small Keg': 0.20, 'Laid Hogshead': 0.34},
                  'Set the barrel head radius'),
            Field('laid', 'Laid on Side', 'bool', (False, True), False, 'Pose', 2,
                  {'Small Keg': False, 'Laid Hogshead': True},
                  'Tip the barrel horizontally onto its bilge'),
        ),
        to_js=lambda v: {'height': v['height'], 'radius': v['radius'], 'laid': v['laid']},
        sources=('Traditional coopered oak wine hogshead and cargo cask proportions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='cargo_crate',
        label='Slatted Shipping Crate',
        home=BAGS_HOME,
        subgroup='Storage Props',
        route='settings_outdoor/common/createCargoCrate',
        factory='createCargoCrate',
        default_preset='Pine Crate',
        fields=(
            Field('width', 'Width', 'm', (0.45, 1.40), 0.82, 'Size', 2,
                  {'Small Tea Chest': 0.54, 'Long Cargo Case': 1.24},
                  'Set the framed timber crate width'),
            Field('height', 'Height', 'm', (0.40, 1.10), 0.68, 'Size', 2,
                  {'Small Tea Chest': 0.52, 'Long Cargo Case': 0.82},
                  'Set the crate height'),
            Field('depth', 'Depth', 'm', (0.40, 1.05), 0.64, 'Size', 2,
                  {'Small Tea Chest': 0.50, 'Long Cargo Case': 0.72},
                  'Set the crate depth'),
            Field('material', 'Timber', 'choice', CRATE_MATERIALS, 'Pine', 'Finish', 2,
                  {'Small Tea Chest': 'Oak', 'Long Cargo Case': 'Pine'},
                  'Select the timber plank finish'),
        ),
        to_js=lambda v: {
            'width': v['width'], 'height': v['height'], 'depth': v['depth'],
            'material': CRATE_MATERIAL_TO_JS[v['material']],
        },
        measure={'width': ('x', 1.0), 'depth': ('y', 1.0), 'height': ('z', 1.0)},
        sources=('19th–20th century battened timber shipping crate proportions',),
        group_tag='props_indoor',
    ))

    # ── Indoor & Window Botanicals (8) ───────────────────────────────────────

    specs.append(ObjectSpec(
        kind='potted_botanical',
        label='Potted Plant',
        home=PLANTS_HOME,
        subgroup='Potted',
        route='organics/createPottedBotanical',
        factory='createPottedBotanical',
        default_preset='Terracotta Olive',
        fields=(
            Field('kind', 'Plant Species', 'choice', POTTED_KINDS, 'Olive', 'Style', 2,
                  {'Stone Bonsai': 'Bonsai', 'Table Fern': 'Fern'},
                  'Select olive, fern, ficus or shallow-dish bonsai'),
            Field('vessel', 'Pot Material', 'choice', ('Terracotta', 'Stone'), 'Terracotta', 'Finish', 2,
                  {'Stone Bonsai': 'Stone', 'Table Fern': 'Terracotta'},
                  'Select warm terracotta clay or carved stone planter'),
            Field('scale', 'Size Scale', '%', (65.0, 185.0), 100.0, 'Size', 2,
                  {'Stone Bonsai': 115.0, 'Table Fern': 90.0},
                  'Scale pot and plant proportionally'),
        ),
        to_js=lambda v: {
            'kind': POTTED_KIND_TO_JS[v['kind']],
            'vessel': v['vessel'].lower(),
            'scale': round(v['scale'] / 100.0, 4),
        },
        sources=('Mediterranean terracotta potted olive, fern, ficus and bonsai proportions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='monstera_planter',
        label='Monstera Planter',
        home=PLANTS_HOME,
        subgroup='Potted',
        route='botanical_extended/createMonsteraPlanter',
        factory='createMonsteraPlanter',
        default_preset='Ceramic Monstera',
        fields=(
            Field('vessel', 'Planter', 'choice', PLANTER_VESSELS, 'Ceramic', 'Finish', 2,
                  {'Brass Studio Planter': 'Brass', 'Stone Conservatory': 'Stone'},
                  'Select glazed ceramic, brushed brass or carved stone vessel'),
            Field('height', 'Height', 'm', (0.65, 1.80), 1.05, 'Size', 2,
                  {'Brass Studio Planter': 0.92, 'Stone Conservatory': 1.50},
                  'Set overall plant height'),
            Field('leaf_count', 'Leaves', 'count', (4, 12), 7, 'Detail', 2,
                  {'Brass Studio Planter': 6, 'Stone Conservatory': 11},
                  'Set the number of fenestrated monstera leaves'),
        ),
        to_js=lambda v: {'vessel': PLANTER_VESSEL_TO_JS[v['vessel']], 'height': v['height'], 'leafCount': v['leaf_count']},
        sources=('Architectural indoor Monstera deliciosa conservatory planter proportions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='indoor_palm',
        label='Indoor Palm',
        home=PLANTS_HOME,
        subgroup='Potted',
        route='botanical_extended/createIndoorPalm',
        factory='createIndoorPalm',
        default_preset='Stone Parlor Palm',
        fields=(
            Field('variant', 'Palm Type', 'choice', ('Parlor Palm', 'Fan Palm'), 'Parlor Palm', 'Style', 2,
                  {'Brass Fan Palm': 'Fan Palm', 'Tall Conservatory': 'Parlor Palm'},
                  'Select arching parlor palm or radiating fan palm fronds'),
            Field('vessel', 'Planter', 'choice', PLANTER_VESSELS, 'Stone', 'Finish', 2,
                  {'Brass Fan Palm': 'Brass', 'Tall Conservatory': 'Ceramic'},
                  'Select stone, ceramic or brass planter'),
            Field('height', 'Height', 'm', (0.75, 1.75), 1.35, 'Size', 2,
                  {'Brass Fan Palm': 1.15, 'Tall Conservatory': 1.70},
                  'Set the palm canopy height'),
            Field('frond_count', 'Fronds', 'count', (5, 14), 9, 'Detail', 2,
                  {'Brass Fan Palm': 8, 'Tall Conservatory': 13},
                  'Set the number of arching fronds'),
        ),
        to_js=lambda v: {
            'variant': 'parlor' if v['variant'] == 'Parlor Palm' else 'fan',
            'vessel': PLANTER_VESSEL_TO_JS[v['vessel']],
            'height': v['height'],
            'frondCount': v['frond_count'],
        },
        allow_joinery=(('cane', 'cane'),),
        sources=('Victorian conservatory parlor palm and fan palm planter proportions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='flowering_shrub',
        label='Flowering Shrub',
        home=PLANTS_HOME,
        subgroup='Shrubs',
        route='botanical_extended/createFloweringShrub',
        factory='createFloweringShrub',
        default_preset='Potted Hydrangea',
        fields=(
            Field('variant', 'Species', 'choice', SHRUB_VARIANTS, 'Hydrangea', 'Style', 2,
                  {'Garden Rose': 'Rose', 'Ceramic Lavender': 'Lavender'},
                  'Select hydrangea, lavender, rose or camellia foliage and blooms'),
            Field('potted', 'In Planter', 'bool', (False, True), True, 'Style', 2,
                  {'Garden Rose': False, 'Ceramic Lavender': True},
                  'Place the shrub in a vessel rather than directly in soil'),
            Field('vessel', 'Pot Material', 'choice', SHRUB_VESSELS, 'Terracotta', 'Finish', 2,
                  {'Garden Rose': 'Terracotta', 'Ceramic Lavender': 'Ceramic'},
                  'Select vessel finish when potted'),
            Field('height', 'Height', 'm', (0.40, 1.40), 0.78, 'Size', 2,
                  {'Garden Rose': 0.92, 'Ceramic Lavender': 0.56},
                  'Set the flowering shrub height'),
        ),
        to_js=lambda v: {
            'variant': SHRUB_VARIANT_TO_JS[v['variant']],
            'potted': v['potted'],
            'vessel': SHRUB_VESSEL_TO_JS[v['vessel']],
            'height': v['height'],
        },
        allow_joinery=(
            ('floret', 'spikeStem'), ('lavenderCrown', 'soil'),
            ('lavenderCrown', 'vessel'), ('cane', 'rootMound'),
            ('floret', 'lavenderCrown'), ('spikeStem', 'soil'),
            ('rootMound', 'stem'), ('cane', 'soil'),
            ('cane', 'roseBud'), ('cane', 'camelliaFlower'), ('cane', 'bloom'),
        ),
        post_build=_flowering_shrub_post_build,
        sources=('Courtyard flowering hydrangea, lavender, rose and camellia shrub proportions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='window_planter_box',
        label='Window Planter Box',
        home=PLANTS_HOME,
        subgroup='Boxes',
        route='botanical_extended/createWindowPlanterBox',
        factory='createWindowPlanterBox',
        default_preset='Timber Sill Box',
        fields=(
            Field('width', 'Width', 'm', (0.40, 1.60), 0.68, 'Size', 2,
                  {'Zinc Balcony Trough': 1.10, 'Stone Sill Box': 0.84},
                  'Set the planter box length along the window sill'),
            Field('height', 'Box Height', 'm', (0.14, 0.34), 0.19, 'Size', 2,
                  {'Zinc Balcony Trough': 0.22, 'Stone Sill Box': 0.24},
                  'Set the planter trough height'),
            Field('material', 'Material', 'choice', BOX_MATERIALS, 'Timber', 'Finish', 2,
                  {'Zinc Balcony Trough': 'Weathered Zinc', 'Stone Sill Box': 'Stone'},
                  'Select timber, weathered zinc or carved stone trough'),
            Field('blooms', 'Flowering Blooms', 'bool', (False, True), True, 'Detail', 2,
                  {'Zinc Balcony Trough': True, 'Stone Sill Box': False},
                  'Include flowering accents among the trailing ivy'),
        ),
        to_js=lambda v: {
            'width': v['width'],
            'height': v['height'],
            'material': BOX_MATERIAL_TO_JS[v['material']],
            'blooms': v['blooms'],
        },
        sources=('European timber, zinc and stone window sill planter trough proportions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='climbing_vine',
        label='Wall Climbing Vine',
        home=PLANTS_HOME,
        subgroup='Foliage',
        route='botanical_extended/createClimbingVine',
        factory='createClimbingVine',
        default_preset='Trellis Ivy',
        fields=(
            Field('width', 'Spread Width', 'm', (0.50, 2.80), 1.20, 'Size', 2,
                  {'Narrow Pilaster Vine': 0.70, 'Wide Wall Cascade': 2.20},
                  'Set the horizontal vine spread'),
            Field('height', 'Climb Height', 'm', (0.80, 3.60), 2.20, 'Size', 2,
                  {'Narrow Pilaster Vine': 1.60, 'Wide Wall Cascade': 3.00},
                  'Set the climbing height'),
            Field('stems', 'Main Stems', 'count', (1, 6), 3, 'Detail', 2,
                  {'Narrow Pilaster Vine': 2, 'Wide Wall Cascade': 5},
                  'Set the number of main woody climbing stems'),
            Field('trellis', 'Timber Trellis', 'bool', (False, True), True, 'Detail', 2,
                  {'Narrow Pilaster Vine': False, 'Wide Wall Cascade': True},
                  'Mount the vine on a timber wall lattice trellis'),
        ),
        to_js=lambda v: {
            'width': v['width'],
            'height': v['height'],
            'stems': v['stems'],
            'trellis': v['trellis'],
        },
        post_build=_climbing_vine_post_build,
        allow_joinery=(('trellisH', 'wallBracket'), ('trellisV', 'wallBracket'), ('wallBracket', 'wallBracket'), ('stem', 'stem')),
        origin='wall',
        sources=('Wall-trained climbing ivy and timber garden trellis proportions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='hedge_row',
        label='Trimmed Hedge Row',
        home=PLANTS_HOME,
        subgroup='Shrubs',
        route='botanical_extended/createHedgeRow',
        factory='createHedgeRow',
        default_preset='Boxwood Border',
        fields=(
            Field('length', 'Length', 'm', (0.80, 5.00), 2.40, 'Size', 2,
                  {'Short Parterre': 1.20, 'Tall Privacy Hedge': 3.80},
                  'Set the clipped hedge run length'),
            Field('height', 'Height', 'm', (0.45, 2.10), 1.05, 'Size', 2,
                  {'Short Parterre': 0.60, 'Tall Privacy Hedge': 1.75},
                  'Set the clipped hedge height'),
            Field('depth', 'Depth', 'm', (0.32, 1.00), 0.56, 'Size', 2,
                  {'Short Parterre': 0.42, 'Tall Privacy Hedge': 0.76},
                  'Set the clipped hedge thickness'),
            Field('plinth', 'Stone Coping Plinth', 'bool', (False, True), True, 'Detail', 2,
                  {'Short Parterre': True, 'Tall Privacy Hedge': False},
                  'Set the hedge into a low stone kerb plinth'),
        ),
        to_js=lambda v: {
            'length': v['length'],
            'height': v['height'],
            'depth': v['depth'],
            'plinth': v['plinth'],
        },
        sources=('Formal clipped boxwood parterre and courtyard border hedge proportions',),
        group_tag='props_indoor',
    ))

    specs.append(ObjectSpec(
        kind='reed_cluster',
        label='Reed Cluster',
        home=PLANTS_HOME,
        subgroup='Foliage',
        route='organics/createReedCluster',
        factory='createReedCluster',
        default_preset='Waterside Tuft',
        fields=(
            Field('height', 'Height', 'm', (0.45, 1.90), 0.95, 'Size', 2,
                  {'Low Sedge': 0.58, 'Tall Marsh Reeds': 1.55},
                  'Set the reed blade height'),
            Field('radius', 'Spread Radius', 'm', (0.12, 0.50), 0.22, 'Size', 2,
                  {'Low Sedge': 0.16, 'Tall Marsh Reeds': 0.36},
                  'Set the basal clump radius'),
            Field('count', 'Stalk Count', 'count', (8, 30), 18, 'Detail', 2,
                  {'Low Sedge': 12, 'Tall Marsh Reeds': 26},
                  'Set the number of curved reed blades'),
        ),
        to_js=lambda v: {'height': v['height'], 'radius': v['radius'], 'count': v['count']},
        sources=('Waterside sedge and phragmites reed clump geometry',),
        group_tag='props_indoor',
    ))

    # C10/C11: Enrich all 45 indoor props, textiles, travel goods, smoking, tools & plants with >= 3 rich visual presets.
    no_finish_kinds = {
        'woven_rug', 'pillow', 'floor_cushion', 'shopping_bag', 'cigar',
        'ground_litter', 'footwear', 'footwear_pair', 'football', 'perching_bird',
        'cargo_crate', 'potted_botanical', 'monstera_planter', 'indoor_palm',
        'flowering_shrub', 'window_planter_box', 'reed_cluster',
    }
    palette_by_kind = {
        'parquet': FINISH_WOOD, 'framed_portrait': FINISH_WOOD, 'cardboard_box': FINISH_WOOD,
        'walking_stick': FINISH_WOOD, 'smoking_pipe': FINISH_WOOD, 'cigar_box': FINISH_WOOD,
        'broom': FINISH_WOOD, 'comb': FINISH_WOOD, 'backgammon_set': FINISH_WOOD,
        'loose_floorboard': FINISH_WOOD, 'cargo_barrel': FINISH_WOOD, 'climbing_vine': FINISH_WOOD,
        'cigarette_holder': FINISH_METAL, 'smokers_ashtray': FINISH_METAL, 'flint_lighter': FINISH_METAL,
        'cigar_cutter': FINISH_METAL, 'cigarette_case': FINISH_METAL, 'dustpan': FINISH_METAL,
        'hair_scissors': FINISH_METAL,
        'matchbox': FINISH_PAINTED,
        'hedge_row': FINISH_STONE, 'window_planter_box': FINISH_STONE,
        'potted_botanical': FINISH_CERAMIC, 'monstera_planter': FINISH_CERAMIC,
        'indoor_palm': FINISH_CERAMIC, 'flowering_shrub': FINISH_CERAMIC,
        'reed_cluster': FINISH_TERRAIN,
    }
    c10_map = {
        'parquet': (
            'Oak Basketweave Parquet',
            {'Cabinet Floor': 'Walnut Small-Tile Parquet', 'Gallery Hall': 'Mahogany Wide-Tile Parquet'},
            {
                'Walnut Small-Tile Parquet': {'finish': M('walnut')},
                'Mahogany Wide-Tile Parquet': {'finish': M('mahogany')},
            },
        ),
        'woven_rug': (
            'Dark Indigo & Gold Carpet',
            {'Hearth Rug': 'Compact Crimson & Gold Rug', 'Salon Carpet': 'Large Navy & Cream Carpet'},
            {},
        ),
        'framed_portrait': (
            'Walnut Framed Portrait, Full',
            {'Cabinet Print': 'Compact Oak Frame, Bare', 'Gallery Canvas': 'Large Ebony & Gold Frame'},
            {
                'Compact Oak Frame, Bare': {'finish': M('oak')},
                'Large Ebony & Gold Frame': {'finish': M('ebony'), 'second_colour': COL_GOLD},
            },
        ),
        'pillow': (
            'Parchment Down Pillow',
            {'Square Cushion': 'Square Velvet Cushion', 'King Bolster': 'Wide Natural Linen Bolster'},
            {},
        ),
        'floor_cushion': (
            'Oxblood Wool Floor Cushion',
            {'Zabuton Mat': 'Flat Slate Blue Cushion', 'Ottoman Pouf': 'Thick Olive Wool Cushion'},
            {},
        ),
        'curtain_drape': (
            'Sheer Linen Drape Pair',
            {'Heavy Velvet Drape': 'Crimson Heavy Velvet Drape', 'Japanese Noren': 'Indigo Split Noren Curtain'},
            {
                'Crimson Heavy Velvet Drape': {'finish': M('velvet'), 'main_colour': COL_CRIMSON, 'second_colour': COL_GOLD},
                'Indigo Split Noren Curtain': {'finish': M('linen'), 'main_colour': COL_NAVY, 'second_colour': COL_CREAM},
            },
        ),
        'linen_curtain': (
            'Natural Ring-Hung Linen',
            {'Narrow Casement': 'Narrow Sage Wool Drape', 'Wide Studio Drape': 'Wide Oxblood Velvet Drape'},
            {
                'Narrow Sage Wool Drape': {'finish': M('woolTwill'), 'main_colour': COL_SAGE},
                'Wide Oxblood Velvet Drape': {'finish': M('velvet'), 'main_colour': COL_OXBLOOD},
            },
        ),
        'shopping_bag': (
            'Kraft Paper Carrier Bag',
            {'Boutique Bag': 'Dark Green Paper Bag', 'Market Tote': 'Wide Natural Canvas Tote'},
            {},
        ),
        'suitcase': (
            'Brown Leather Cabin Valise',
            {'Overnight Case': 'Compact Oxblood Leather Case', 'Steamer Case': 'Large Charcoal & Brass Case'},
            {
                'Compact Oxblood Leather Case': {'finish': M('leather'), 'main_colour': COL_OXBLOOD, 'second_colour': COL_GOLD},
                'Large Charcoal & Brass Case': {'finish': M('leather'), 'main_colour': COL_CHARCOAL, 'second_colour': COL_GOLD},
            },
        ),
        'backpack': (
            'Olive Canvas Daypack',
            {'Compact Satchel': 'Compact Navy Canvas Pack', 'Field Rucksack': 'Large Leather & Brass Pack'},
            {
                'Compact Navy Canvas Pack': {'finish': M('linen'), 'main_colour': COL_NAVY, 'second_colour': COL_WALNUT},
                'Large Leather & Brass Pack': {'finish': M('leather'), 'main_colour': COL_MAHOGANY, 'second_colour': COL_GOLD},
            },
        ),
        'umbrella': (
            'Black Open Walking Umbrella',
            {'Furled City Umbrella': 'Navy Furled Umbrella', 'Compact Folding': 'Oxblood Half-Open Umbrella'},
            {
                'Navy Furled Umbrella': {'finish': M('woolTwill'), 'main_colour': COL_NAVY, 'second_colour': COL_WALNUT},
                'Oxblood Half-Open Umbrella': {'finish': M('velvet'), 'main_colour': COL_OXBLOOD, 'second_colour': COL_GOLD},
            },
        ),
        'cardboard_box': (
            'Kraft Corrugated Box (40 cm)',
            {'Small Parcel': 'Small Sand Corrugated Box', 'Removal Carton': 'Large Slate-Grey Carton'},
            {
                'Small Sand Corrugated Box': {'main_colour': COL_SAND},
                'Large Slate-Grey Carton': {'main_colour': COL_SLATE},
            },
        ),
        'walking_stick': (
            'Walnut Crook Walking Cane',
            {'Gold-Head Cane': 'Ebony & Gold-Head Cane', 'Pilgrim Staff': 'Tall Oak Pilgrim Staff'},
            {
                'Ebony & Gold-Head Cane': {'finish': M('ebony'), 'second_colour': COL_GOLD},
                'Tall Oak Pilgrim Staff': {'finish': M('oak'), 'second_colour': COL_PEWTER},
            },
        ),
        'cigar': (
            'Colorado Corona Cigar',
            {'Maduro Robusto': 'Dark Maduro Robusto, Cut', 'Claro Lancero': 'Pale Claro Lancero, Uncut'},
            {},
        ),
        'cigarette': (
            'Cork-Tip Filter Cigarette',
            {'King Filter': 'Cork-Tip Filter Cigarette', 'Plain Unfiltered': 'White Plain Unfiltered'},
            {
                'White Plain Unfiltered': {'variant': 'Plain Unfiltered'},
                'Black Paper & Gold Filter': {'variant': 'Filter Tip', 'finish': M('linen'), 'main_colour': COL_CHARCOAL, 'second_colour': COL_GOLD},
            },
        ),
        'cigarette_holder': (
            'Black Resin & Gold Holder',
            {'Bakelite Resin': 'Black Resin & Gold Holder', 'Turned Silver': 'Turned Silver Holder'},
            {
                'Turned Silver Holder': {'variant': 'Turned Silver'},
                'Ivory & Brass Holder': {'variant': 'Resin & Gold Band', 'finish': M('brass'), 'main_colour': COL_IVORY, 'second_colour': COL_GOLD},
            },
        ),
        'smoking_pipe': (
            'Briar Billiard Pipe',
            {'Calabash Gourd': 'Ivory & Amber Calabash Pipe', 'Churchwarden': 'Ebony Long Churchwarden'},
            {
                'Ivory & Amber Calabash Pipe': {'main_colour': COL_IVORY, 'second_colour': COL_AMBER},
                'Ebony Long Churchwarden': {'finish': M('ebony'), 'second_colour': COL_CHARCOAL},
            },
        ),
        'smokers_ashtray': (
            'Polished Brass Salver',
            {'Pressed Glass': 'Amber Pressed Glass, Ash', 'Rail Cigar Rest': 'Dark Bronze Rail Rest, Ash'},
            {
                'Amber Pressed Glass, Ash': {'second_colour': COL_AMBER},
                'Dark Bronze Rail Rest, Ash': {'finish': M('bronzeDark'), 'second_colour': COL_GOLD},
            },
        ),
        'matchbox': (
            'Blue-Label Matchbox, Closed',
            {'Half Open': 'Crimson Matchbox, Half Open', 'Drawer Extended': 'Forest Green, Drawer Out'},
            {
                'Crimson Matchbox, Half Open': {'main_colour': COL_CRIMSON, 'second_colour': COL_CREAM},
                'Forest Green, Drawer Out': {'main_colour': COL_FOREST, 'second_colour': COL_GOLD},
            },
        ),
        'flint_lighter': (
            'Brushed Brass Pocket Lighter',
            {'Table Steel': 'Polished Steel Table Lighter'},
            {
                'Polished Steel Table Lighter': {'variant': 'Table Steel'},
                'Black & Gold Pocket Lighter': {'variant': 'Pocket Brass', 'finish': M('castIron'), 'second_colour': COL_GOLD},
            },
        ),
        'cigar_cutter': (
            'Stainless Cutter, Open',
            {'Half Closed': 'Polished Brass, Half Closed', 'Snipped Shut': 'Blackened Steel, Shut'},
            {
                'Polished Brass, Half Closed': {'finish': M('brass'), 'second_colour': COL_CHARCOAL},
                'Blackened Steel, Shut': {'finish': M('castIron'), 'second_colour': COL_GOLD},
            },
        ),
        'tobacco_pouch': (
            'Brown Leather Pouch, Closed',
            {'Half Lifted': 'Oxblood Leather, Half Open', 'Open Pouch': 'Dark Slate Leather, Open'},
            {
                'Oxblood Leather, Half Open': {'finish': M('leather'), 'main_colour': COL_OXBLOOD, 'second_colour': COL_GOLD},
                'Dark Slate Leather, Open': {'finish': M('leather'), 'main_colour': COL_SLATE, 'second_colour': COL_PEWTER},
            },
        ),
        'cigar_box': (
            'Spanish Cedar Box, Closed',
            {'Ajar': 'Mahogany & Gold Box, Ajar', 'Open Display': 'Walnut & Cream Box, Open'},
            {
                'Mahogany & Gold Box, Ajar': {'finish': M('mahogany'), 'second_colour': COL_GOLD},
                'Walnut & Cream Box, Open': {'finish': M('walnut'), 'second_colour': COL_CREAM},
            },
        ),
        'cigarette_case': (
            'Silver Pocket Case, Closed',
            {'Cracked Open': 'Burnished Gold Case, Ajar', 'Open Presentation': 'Dark Bronze & Cream, Open'},
            {
                'Burnished Gold Case, Ajar': {'finish': M('gold'), 'second_colour': COL_OXBLOOD},
                'Dark Bronze & Cream, Open': {'finish': M('bronzeDark'), 'second_colour': COL_CREAM},
            },
        ),
        'broom': (
            'Natural Bound-Straw Broom',
            {'Short Hearth Broom': 'Short Walnut Straw Broom', 'Workshop Push Broom': 'Wide Pine Flat-Bristle Broom'},
            {
                'Short Walnut Straw Broom': {'finish': M('walnut'), 'second_colour': COL_OCHRE},
                'Wide Pine Flat-Bristle Broom': {'finish': M('pine'), 'second_colour': COL_CHARCOAL},
            },
        ),
        'dustpan': (
            'Galvanised Long Dustpan',
            {'Hearth Hand Pan': 'Short Brass & Walnut Pan', 'Wide Workshop Pan': 'Wide Cast Iron & Oak Pan'},
            {
                'Short Brass & Walnut Pan': {'finish': M('brass'), 'second_colour': COL_WALNUT},
                'Wide Cast Iron & Oak Pan': {'finish': M('castIron'), 'second_colour': COL_PINE},
            },
        ),
        'ground_litter': (
            'Autumn Leaf Drift',
            {'Sparse Paper Scraps': 'Sparse Cream Paper Scraps', 'Dense Leaf Patch': 'Dense Dry Bark & Moss'},
            {},
        ),
        'hair_scissors': (
            'Polished Steel 6.5 in Shears',
            {'Fine Trim 5.5 in': 'Compact Gold-Trim 5.5 in', 'Long Barber 8 in': 'Long Matte Black 8 in Shears'},
            {
                'Compact Gold-Trim 5.5 in': {'finish': M('gold'), 'second_colour': COL_PEWTER},
                'Long Matte Black 8 in Shears': {'finish': M('castIron'), 'second_colour': COL_PEWTER},
            },
        ),
        'comb': (
            'Dark Horn Dressing Comb',
            {'Pocket Comb': 'Compact Amber Comb', 'Barber Comb': 'Long Ivory-Toned Comb'},
            {
                'Compact Amber Comb': {'main_colour': COL_AMBER},
                'Long Ivory-Toned Comb': {'main_colour': COL_IVORY},
            },
        ),
        'footwear': (
            'Espresso Brown Oxford',
            {'Chelsea Boot': 'Jet Black Chelsea Boot', 'Court Pump': 'Oxblood Leather Court Pump'},
            {},
        ),
        'footwear_pair': (
            'Espresso Oxford Pair',
            {'Work Boots': 'Chestnut Tan Work Boots', 'House Slippers': 'Slate Navy Velvet Slippers'},
            {},
        ),
        'backgammon_set': (
            'Walnut, Ivory & Brown Set',
            {'Travel Set': 'Compact Ebony & Bone Set', 'Tournament Board': 'Wide Mahogany & Crimson Set'},
            {
                'Compact Ebony & Bone Set': {'finish': M('ebony')},
                'Wide Mahogany & Crimson Set': {'finish': M('mahogany')},
            },
        ),
        'football': (
            'White & Black Size 5 Ball',
            {'Youth Size 3': 'Compact Ivory & Navy Ball', 'Oversize Ball': 'Large Vintage Tan & Brown'},
            {},
        ),
        'perching_bird': (
            'Black Perching Raven',
            {'City Pigeon': 'Slate-Grey Perching Pigeon', 'Barn Owl': 'Tawny-Cream Perching Owl'},
            {},
        ),
        'loose_floorboard': (
            'Oak Pried Floorboard',
            {'Flush Patch': 'Walnut Flush Floorboard', 'Long Pry': 'Long Pine Pried Floorboard'},
            {
                'Walnut Flush Floorboard': {'finish': M('walnut')},
                'Long Pine Pried Floorboard': {'finish': M('pine')},
            },
        ),
        'cargo_barrel': (
            'Standing Oak Cargo Cask',
            {'Small Keg': 'Small Walnut & Brass Keg', 'Laid Hogshead': 'Laid Mahogany Hogshead'},
            {
                'Small Walnut & Brass Keg': {'finish': M('walnut'), 'second_colour': COL_GOLD},
                'Laid Mahogany Hogshead': {'finish': M('mahogany'), 'second_colour': COL_CHARCOAL},
            },
        ),
        'cargo_crate': (
            'Pine Slatted Crate',
            {'Small Tea Chest': 'Compact Oak Battened Crate', 'Long Cargo Case': 'Long Walnut Slatted Crate'},
            {
                'Long Walnut Slatted Crate': {'material': 'Walnut'},
            },
        ),
        'potted_botanical': (
            'Terracotta Potted Olive',
            {'Stone Bonsai': 'Carved Stone Dish Bonsai', 'Table Fern': 'Compact Terracotta Fern'},
            {},
        ),
        'monstera_planter': (
            'White Ceramic Monstera',
            {'Brass Studio Planter': 'Brushed Brass Monstera', 'Stone Conservatory': 'Tall Carved Stone Monstera'},
            {},
        ),
        'indoor_palm': (
            'Carved Stone Parlor Palm',
            {'Brass Fan Palm': 'Brushed Brass Fan Palm', 'Tall Conservatory': 'Tall White Ceramic Palm'},
            {},
        ),
        'flowering_shrub': (
            'Terracotta Potted Hydrangea',
            {'Garden Rose': 'Planted Red-Bloom Rose', 'Ceramic Lavender': 'Ceramic Potted Lavender'},
            {},
        ),
        'window_planter_box': (
            'Timber Planter Box, Blooms',
            {'Zinc Balcony Trough': 'Long Weathered Zinc Trough', 'Stone Sill Box': 'Carved Stone Box, Foliage'},
            {},
        ),
        'climbing_vine': (
            'Timber-Trellis Climbing Ivy',
            {'Narrow Pilaster Vine': 'Narrow Bare-Stem Ivy', 'Wide Wall Cascade': 'Wide Walnut-Trellis Ivy'},
            {
                'Narrow Bare-Stem Ivy': {'second_colour': COL_FOREST},
                'Wide Walnut-Trellis Ivy': {'finish': M('walnut'), 'second_colour': COL_SAGE},
            },
        ),
        'hedge_row': (
            'Boxwood Hedge on Stone Plinth',
            {'Short Parterre': 'Low Hedge on Sandstone', 'Tall Privacy Hedge': 'Tall Deep-Green Hedge, Bare'},
            {
                'Low Hedge on Sandstone': {'finish': M('sandstone'), 'second_colour': COL_SAGE},
                'Tall Deep-Green Hedge, Bare': {'main_colour': COL_FOREST},
            },
        ),
        'reed_cluster': (
            'Medium Green Reed Tuft',
            {'Low Sedge': 'Low Golden-Ochre Sedge', 'Tall Marsh Reeds': 'Tall Deep-Forest Reeds'},
            {
                'Low Golden-Ochre Sedge': {'main_colour': COL_OCHRE},
                'Tall Deep-Forest Reeds': {'main_colour': COL_FOREST},
            },
        ),
    }
    return [
        enrich_spec(
            s, Field,
            palette=palette_by_kind.get(s.kind, FINISH_FABRIC),
            default_preset=c10_map[s.kind][0],
            rename_existing=c10_map[s.kind][1],
            presets_map=c10_map[s.kind][2],
            add_finish=(s.kind not in no_finish_kinds),
        )
        for s in specs
    ]
