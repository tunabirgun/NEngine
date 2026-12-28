# SPDX-License-Identifier: GPL-3.0-or-later
"""Option tables, measured limits and sourced presets for all 26 vessels, stands and tableware."""
from math import ceil, floor, hypot

from mathutils import Vector
from mathutils.bvhtree import BVHTree
import numpy as np

from .finishes import (
    COL_AMBER, COL_CELADON, COL_CHARCOAL, COL_COBALT, COL_CREAM, COL_CRIMSON,
    COL_EMERALD, COL_FOREST, COL_GOLD, COL_IVORY, COL_NAVY, COL_OCHRE,
    COL_OXBLOOD, COL_PLUM, COL_ROSE, COL_SAGE, COL_SAND, COL_SLATE, COL_TEAL,
    COL_TERRACOTTA, COL_VERDIGRIS, FINISH_CERAMIC, FINISH_METAL, M, enrich_spec,
)
from .objects import ObjectSpec

VESSELS_HOME = 'Props/Vessels'
FOOD_HOME = 'Props/Food and drink'
SMOKING_HOME = 'Props/Smoking'

CONTENTS = ('Empty', 'Water', 'Red Wine', 'Olive Oil')
CONTENT_TO_JS = {
    'Empty': None,
    'Water': {'fluid': 'water', 'fill': 0.65},
    'Red Wine': {'fluid': 'wine', 'fill': 0.65},
    'Olive Oil': {'fluid': 'oil', 'fill': 0.65},
}

AMPHORA_RESTS = ('Iron Stand', 'Wall Lean', 'Unmounted')
AMPHORA_REST_TO_JS = {
    'Iron Stand': 'stand',
    'Wall Lean': 'lean',
    'Unmounted': 'none',
}

BOTTLE_STYLES = (
    'Amber Squat',
    'Green Tall',
    'Square Decanter',
    'Cognac Flask',
    'Emerald Tall',
    'Apothecary Short',
    'Dark Bordeaux',
)
BOTTLE_STYLE_TO_JS = {name: idx for idx, name in enumerate(BOTTLE_STYLES)}


def _safe_height_limits(h_lo, h_hi):
    lo = ceil(h_lo * 1000.0 + 0.25) / 1000.0
    hi = floor(h_hi * 1000.0 - 0.25) / 1000.0
    return (round(lo, 3), round(hi, 3))


def _fit_liquid_to_inner_wall(K, root, values):
    """Clip and reshape vessel liquid to the true flattened/warped inner wall (with 1.4 mm clearance).

    Fixes JS src/library/vessels.js:178 collapsing [rx, y, rz] to circular sqrt(rx * rz), which made
    liquid protrude through the front/back walls of flattened and warped vessels (Qing Moon Flask,
    Flattened Spade Vessel, Favrile Flower Form, Murano Fazzoletto Vase).
    """
    wall = None
    liq = None

    def find(o):
        nonlocal wall, liq
        if getattr(o, 'isMesh', False):
            nm = o.name or ''
            if nm.endswith('.wall'):
                wall = o
            elif nm.endswith('.liquid'):
                liq = o

    root.traverseVisible(find)
    if wall is None or liq is None:
        return
    wpos = getattr(wall.geometry.attributes, 'position', None)
    lpos = getattr(liq.geometry.attributes, 'position', None)
    if not wpos or not lpos or not lpos.count:
        return

    w_verts = np.asarray(wpos.array, dtype=np.float64)[:wpos.count * 3].reshape(-1, 3)
    w_tri = np.asarray(wall.geometry.index.array, dtype=np.int32).reshape(-1, 3)
    wbvh = BVHTree.FromPolygons(
        [Vector((float(p[0]), float(p[1]), float(p[2]))) for p in w_verts],
        [tuple(int(i) for i in f) for f in w_tri],
    )

    lv = np.asarray(lpos.array, dtype=np.float64)[:lpos.count * 3].reshape(-1, 3).copy()
    gap = 0.0016
    y_min = float(lv[:, 1].min())
    y_max = float(lv[:, 1].max())
    dy_probe = min(0.004, max(0.001, (y_max - y_min) * 0.04))

    # Measure inner wall radius along every vertex's horizontal ray, taking the tightest bound
    # across a small vertical band so linear skirt segments never graze concave inward necks.
    changed = False
    for idx in range(len(lv)):
        x, y, z = float(lv[idx, 0]), float(lv[idx, 1]), float(lv[idx, 2])
        r = hypot(x, z)
        if r < 1e-4:
            continue
        dx, dz = x / r, z / r
        dvec = Vector((dx, 0.0, dz))
        r_bound = None
        for y_off in (0.0, -dy_probe, dy_probe):
            yq = max(y_min + 1e-4, min(y_max, y + y_off))
            hit, _, _, dist = wbvh.ray_cast(Vector((0.0, yq, 0.0)), dvec)
            if hit is not None and dist > 1e-4:
                r_bound = dist if r_bound is None else min(r_bound, dist)
        if r_bound is not None:
            safe_r = max(1e-4, r_bound - gap)
            # Expand elliptical major axis gently only where vessel is wider than circular liquid,
            # and always clamp strictly inside the inner wall everywhere (flattened minor axis & warps).
            if r > safe_r:
                scale = safe_r / r
                lv[idx, 0] = x * scale
                lv[idx, 2] = z * scale
                changed = True

    if changed:
        arr = lpos.array
        flat = lv.astype(np.float32).ravel()
        for i in range(len(flat)):
            arr[i] = float(flat[i])
        lpos.needsUpdate = True
        liq.geometry.computeVertexNormals()


def _vessel_spec(
    Field,
    *,
    kind,
    label,
    subgroup,
    default_preset,
    height,
    h_range,
    sources,
    presets_heights,
    pointed=False,
    has_lid=False,
    h_scale=1.0,
):
    h_lim = _safe_height_limits(*h_range)
    p1_name, p2_name = list(presets_heights.keys())
    fields = [
        Field('height', 'Height', 'm', h_lim, height, 'Size', 2, presets_heights,
              'Scale the museum vessel proportionally to this overall height'),
        Field('content', 'Liquid Content', 'choice', CONTENTS, 'Empty', 'Content', 3,
              {p1_name: 'Water', p2_name: 'Red Wine'},
              'Fill the hollow interior with water, wine or olive oil'),
    ]
    if pointed:
        fields.append(Field(
            'rest', 'Support', 'choice', AMPHORA_RESTS, 'Iron Stand', 'Form', 2,
            {p1_name: 'Wall Lean', p2_name: 'Unmounted'},
            'Carry the pointed foot in a wrought-iron ring stand, leaned back or bare',
        ))
    if has_lid:
        fields.append(Field(
            'lid', 'Fitted Lid', 'bool', (False, True), False, 'Form', 2,
            {p2_name: True},
            'Close the amphora mouth with its fitted pottery lid',
        ))

    def to_js(v):
        opts = {
            'variant': kind,
            'height': round(v['height'] / h_scale, 5) if h_scale != 1.0 else v['height'],
        }
        c = CONTENT_TO_JS[v['content']]
        if c is not None:
            opts['content'] = dict(c)
        if pointed:
            opts['rest'] = AMPHORA_REST_TO_JS[v['rest']]
        if has_lid:
            opts['lid'] = v['lid']
        return opts

    return ObjectSpec(
        kind=kind,
        label=label,
        home=VESSELS_HOME,
        subgroup=subgroup,
        route=f'vessel/createVessel/{kind}',
        factory='createVessel',
        default_preset=default_preset,
        fields=tuple(fields),
        to_js=to_js,
        post_build=_fit_liquid_to_inner_wall,
        measure={'height': ('z', 1.0)},
        allow_joinery=(('wall', 'liquid'), ('skin', 'liquid'), ('wall', 'lid')),
        sources=sources,
        group_tag='vessels',
    )


def build_vessels_specs(Field):
    """Return all 26 ObjectSpec rows for Vessels, Stands and Tableware."""
    specs = []

    # ── 21 Museum Vessels (vessels.js) ───────────────────────────────────────

    specs.append(_vessel_spec(
        Field,
        kind='amphora_transport',
        label='Transport Amphora',
        subgroup='Classical Pottery',
        default_preset='Roman Dressel (1.10 m)',
        height=1.098,
        h_range=(0.7686, 1.3005),
        presets_heights={'Cellar Lean': 0.88, 'Large Storage': 1.28},
        pointed=True,
        sources=('The Metropolitan Museum of Art, Roman pointed transport amphora proportions',),
    ))

    specs.append(_vessel_spec(
        Field,
        kind='amphora_panathenaic',
        label='Panathenaic Amphora',
        subgroup='Classical Pottery',
        default_preset='Attic Prize (0.71 m)',
        height=0.705,
        h_range=(0.4935, 0.9517),
        presets_heights={'Small Oil Prize': 0.56, 'Lidded Prize': 0.705},
        has_lid=True,
        sources=('Attic black-figure Panathenaic prize amphora museum silhouette',),
    ))

    specs.append(_vessel_spec(
        Field,
        kind='krater_volute',
        label='Attic Volute Krater',
        subgroup='Classical Pottery',
        default_preset='Attic Black-Figure (0.49 m)',
        height=0.490,
        h_range=(0.3450, 0.6600),
        presets_heights={'Symposium Bowl': 0.39, 'Grand Mixing Krater': 0.61},
        h_scale=0.99571,
        sources=('Attic volute-krater museum silhouette',),
    ))

    specs.append(_vessel_spec(
        Field,
        kind='hydria_attic',
        label='Attic Three-Handled Hydria',
        subgroup='Classical Pottery',
        default_preset='Attic Water Jar (0.48 m)',
        height=0.482,
        h_range=(0.3400, 0.6480),
        presets_heights={'Table Hydria': 0.38, 'Fountain Jar': 0.59},
        h_scale=0.99703,
        sources=('Attic three-handled water hydria museum silhouette',),
    ))

    specs.append(_vessel_spec(
        Field,
        kind='kylix_attic',
        label='Attic Stemmed Kylix',
        subgroup='Classical Pottery',
        default_preset='Symposium Cup (93 mm)',
        height=0.093,
        h_range=(0.0680, 0.1290),
        presets_heights={'Shallow Libation': 0.075, 'Deep Banquet Cup': 0.118},
        h_scale=1.06129,
        sources=('Attic stemmed drinking kylix museum silhouette',),
    ))

    specs.append(_vessel_spec(
        Field,
        kind='meiping_yuan',
        label='Yuan Meiping Vase',
        subgroup='East Asian Ceramics',
        default_preset='Blue & White (V&A C.8-1952)',
        height=0.356,
        h_range=(0.2492, 0.4806),
        presets_heights={'Cabinet Plum Vase': 0.28, 'Hall Meiping': 0.44},
        sources=('Victoria and Albert Museum, C.8-1952, blue-and-white meiping vase, Yuan dynasty',),
    ))

    specs.append(_vessel_spec(
        Field,
        kind='maebyeong_goryeo',
        label='Goryeo Maebyeong Vase',
        subgroup='East Asian Ceramics',
        default_preset='Celadon (Met 27.119.1)',
        height=0.351,
        h_range=(0.2457, 0.4738),
        presets_heights={'Scholar Celadon': 0.275, 'Palace Maebyeong': 0.435},
        sources=('The Metropolitan Museum of Art, 27.119.1, Goryeo grey-green celadon maebyeong',),
    ))

    specs.append(_vessel_spec(
        Field,
        kind='moon_flask_qing',
        label='Qing Moon Flask',
        subgroup='East Asian Ceramics',
        default_preset='Porcelain (V&A CIRC.354-1931)',
        height=0.264,
        h_range=(0.1848, 0.3564),
        presets_heights={'Shelf Flask': 0.21, 'Display Flask': 0.33},
        sources=('Victoria and Albert Museum, CIRC.354-1931, Qing porcelain moon flask',),
    ))

    specs.append(_vessel_spec(
        Field,
        kind='mallet_longquan',
        label='Longquan Mallet Vase',
        subgroup='East Asian Ceramics',
        default_preset='Celadon (V&A C.103-1967)',
        height=0.167,
        h_range=(0.1169, 0.2254),
        presets_heights={'Tea Alcove': 0.135, 'Tall Phoenix Vase': 0.21},
        sources=('Victoria and Albert Museum, C.103-1967, Longquan celadon mallet vase',),
    ))

    specs.append(_vessel_spec(
        Field,
        kind='bottle_iznik',
        label='Iznik Long-Necked Bottle',
        subgroup='European & Islamic Ceramics',
        default_preset='Ottoman Cobalt (V&A 70-1866)',
        height=0.390,
        h_range=(0.2730, 0.5265),
        presets_heights={'Rosewater Flask': 0.30, 'Pavilion Bottle': 0.48},
        sources=('Victoria and Albert Museum, 70-1866, Iznik blue-and-turquoise long-necked bottle',),
    ))

    specs.append(_vessel_spec(
        Field,
        kind='albarello_maiolica',
        label='Maiolica Albarello Jar',
        subgroup='European & Islamic Ceramics',
        default_preset='Italian Pharmacy (Met 23.166)',
        height=0.252,
        h_range=(0.1764, 0.3402),
        presets_heights={'Apothecary Small': 0.195, 'Dispensary Large': 0.315},
        sources=('The Metropolitan Museum of Art, 23.166, painted maiolica albarello',),
    ))

    specs.append(_vessel_spec(
        Field,
        kind='gourd_delft',
        label='Delft Double-Gourd Vase',
        subgroup='European & Islamic Ceramics',
        default_preset='Tin-Glazed (V&A 134-1887)',
        height=0.210,
        h_range=(0.1470, 0.2835),
        presets_heights={'Mantel Small': 0.165, 'Garniture Tall': 0.265},
        sources=('Victoria and Albert Museum, 134-1887, tin-glazed double-gourd vase',),
    ))

    specs.append(_vessel_spec(
        Field,
        kind='urn_basalt',
        label='Black Basalt Urn',
        subgroup='European & Islamic Ceramics',
        default_preset='Wedgwood Basalt (Met 66.17)',
        height=0.457,
        h_range=(0.3199, 0.6169),
        presets_heights={'Library Plinth': 0.36, 'Gallery Urn': 0.57},
        sources=('The Metropolitan Museum of Art, 66.17, black basalt urn on a solid plinth',),
    ))

    specs.append(_vessel_spec(
        Field,
        kind='cameo_nancy',
        label='Nancy Cameo Glass Vase',
        subgroup='Glass & Modern Vessels',
        default_preset='Amber Etched (V&A C.53-1992)',
        height=0.375,
        h_range=(0.2625, 0.5062),
        presets_heights={'Cabinet Cameo': 0.295, 'Salon Cameo': 0.465},
        sources=('Victoria and Albert Museum, C.53-1992, Nancy cased and etched cameo glass',),
    ))

    specs.append(_vessel_spec(
        Field,
        kind='favrile_flower',
        label='Favrile Flower Form',
        subgroup='Glass & Modern Vessels',
        default_preset='Iridescent Fan (Met 96.17.10)',
        height=0.363,
        h_range=(0.2550, 0.4880),
        presets_heights={'Bud Stem': 0.285, 'Tall Tulip Form': 0.445},
        h_scale=1.00975,
        sources=('The Metropolitan Museum of Art, 96.17.10, fan-mouthed iridescent favrile glass',),
    ))

    specs.append(_vessel_spec(
        Field,
        kind='fazzoletto_murano',
        label='Murano Fazzoletto Vase',
        subgroup='Glass & Modern Vessels',
        default_preset='Latticino Fold (Met 1986.408)',
        height=0.184,
        h_range=(0.1300, 0.2470),
        presets_heights={'Table Fold': 0.145, 'Centrepiece Fold': 0.225},
        h_scale=1.03232,
        sources=('The Metropolitan Museum of Art, 1986.408, Murano latticino handkerchief vase',),
    ))

    specs.append(_vessel_spec(
        Field,
        kind='pot_bauhaus',
        label='Bauhaus Workshop Pot',
        subgroup='Glass & Modern Vessels',
        default_preset='Red Stoneware (V&A C.250-1993)',
        height=0.062,
        h_range=(0.044, 0.083),
        presets_heights={'Pinch Bowl': 0.048, 'Tea Caddy Pot': 0.078},
        sources=('Victoria and Albert Museum, C.250-1993, Bauhaus reduced red stoneware workshop pot',),
    ))

    specs.append(_vessel_spec(
        Field,
        kind='bottle_studio',
        label='Studio Stoneware Bottle',
        subgroup='Glass & Modern Vessels',
        default_preset='Pitted White (V&A C.189-2014)',
        height=0.165,
        h_range=(0.1155, 0.2227),
        presets_heights={'Small Stoneware': 0.13, 'Tall Bottle': 0.205},
        sources=('Victoria and Albert Museum, C.189-2014, studio stoneware with pitted white glaze',),
    ))

    specs.append(_vessel_spec(
        Field,
        kind='spade_form',
        label='Flattened Spade Vessel',
        subgroup='Glass & Modern Vessels',
        default_preset='White Slip (V&A CIRC.207-1969)',
        height=0.328,
        h_range=(0.2296, 0.4428),
        presets_heights={'Shelf Spade': 0.255, 'Sculptural Tall': 0.41},
        sources=('Victoria and Albert Museum, CIRC.207-1969, flattened spade form on a drum foot',),
    ))

    specs.append(_vessel_spec(
        Field,
        kind='cylinder_glass',
        label='Amethyst Cylinder Vase',
        subgroup='Glass & Modern Vessels',
        default_preset='Modernist Glass (V&A CIRC.444-1963)',
        height=0.200,
        h_range=(0.1400, 0.2700),
        presets_heights={'Short Posy': 0.155, 'Tall Stem Cylinder': 0.25},
        sources=('Victoria and Albert Museum, CIRC.444-1963, straight cylinder amethyst glass vase',),
    ))

    specs.append(_vessel_spec(
        Field,
        kind='bud_vase_smaland',
        label='Smaland Bud Vase',
        subgroup='Glass & Modern Vessels',
        default_preset='Cased Clear (V&A CIRC.4-1955)',
        height=0.220,
        h_range=(0.1540, 0.2970),
        presets_heights={'Desk Bud Vase': 0.17, 'Display Teardrop': 0.275},
        sources=('Victoria and Albert Museum, CIRC.4-1955, Swedish cased clear-over-white bud vase',),
    ))

    # ── 5 Stands & Hospitality Tableware (vessels.js, hospitality.js) ────────

    specs.append(ObjectSpec(
        kind='amphora_stand',
        label='Iron Amphora Stand',
        home=VESSELS_HOME,
        subgroup='Classical Pottery',
        route='vessel/createAmphoraStand',
        factory='createAmphoraStand',
        default_preset='Transport Ring (0.44 m)',
        fields=(
            Field('height', 'Hoop Height', 'm', (0.31, 0.56), 0.437, 'Size', 2,
                  {'Low Tripod': 0.34, 'Tall Gallery': 0.53},
                  'Set the overall height to the top of the wrought-iron hoop'),
            Field('ring', 'Hoop Radius', 'm', (0.10, 0.18), 0.1395, 'Size', 2,
                  {'Low Tripod': 0.115, 'Tall Gallery': 0.165},
                  'Set the inside radius of the upper carrying ring'),
            Field('spread', 'Foot Spread', 'm', (0.24, 0.40), 0.31, 'Size', 2,
                  {'Low Tripod': 0.26, 'Tall Gallery': 0.37},
                  'Set the radius of the three splayed iron feet on the floor'),
        ),
        to_js=lambda v: {
            'ringY': round(v['height'] - 0.0071, 4),
            'ring': v['ring'],
            'spread': v['spread'],
        },
        measure={'height': ('z', 1.0)},
        sources=('Wrought-iron tripod ring stand proportioned for Roman pointed transport amphorae',),
        group_tag='vessels',
    ))

    specs.append(ObjectSpec(
        kind='spirit_bottle',
        label='Back-Bar Spirit Bottle',
        home=VESSELS_HOME,
        subgroup='Tableware & Bar',
        route='prop/createBottle',
        factory='createBottle',
        default_preset='Amber Squat',
        fields=(
            Field('style', 'Bottle Pattern', 'choice', BOTTLE_STYLES, 'Amber Squat', 'Form', 2,
                  {'Square Decanter': 'Square Decanter', 'Green Tall': 'Green Tall'},
                  'Choose among seven round and square bar-bottle silhouettes and glass tints'),
        ),
        to_js=lambda v: {'variant': BOTTLE_STYLE_TO_JS[v['style']]},
        sources=('19th–20th century European and American back-bar spirit bottle forms',),
        group_tag='vessels',
    ))

    specs.append(ObjectSpec(
        kind='snack_dish',
        label='Bar Snack Dish',
        home=FOOD_HOME,
        subgroup='Tableware & Bar',
        route='prop/createSnackDish',
        factory='createSnackDish',
        default_preset='Roasted Nuts Bowl',
        fields=(
            Field('kind', 'Contents', 'choice', ('Nuts', 'Olives'), 'Nuts', 'Content', 2,
                  {'Green Olives': 'Olives', 'Large Sharing Bowl': 'Nuts'},
                  'Fill the shallow earthenware bowl with roasted nuts or olives'),
            Field('diameter', 'Dish Diameter', 'm', (0.10, 0.24), 0.162, 'Size', 2,
                  {'Green Olives': 0.135, 'Large Sharing Bowl': 0.22},
                  'Set the outer rim diameter of the ceramic dish'),
        ),
        to_js=lambda v: {
            'kind': 'olives' if v['kind'] == 'Olives' else 'nuts',
            'radius': round(v['diameter'] / 2.0, 5),
        },
        measure={'diameter': ('y', 1.0)},
        sources=('Standard European cafe and bar ceramic snack dish proportions',),
        group_tag='vessels',
    ))

    specs.append(ObjectSpec(
        kind='tumbler',
        label='Rocks Glass Tumbler',
        home=VESSELS_HOME,
        subgroup='Tableware & Bar',
        route='prop/createTumbler',
        factory='createTumbler',
        default_preset='Half Pour (50%)',
        fields=(
            Field('fill', 'Drink Level', '%', (0.0, 100.0), 50.0, 'Content', 2,
                  {'Empty Glass': 0.0, 'Generous Pour': 85.0},
                  'Adjust the liquid level inside the heavy-bottomed rocks glass'),
        ),
        to_js=lambda v: {'level': round(v['fill'] / 100.0, 4)},
        sources=('Standard 19th–20th century old-fashioned rocks tumbler proportions',),
        group_tag='vessels',
    ))

    specs.append(ObjectSpec(
        kind='ashtray',
        label='Cast Bronze Ashtray',
        home=SMOKING_HOME,
        subgroup='Tableware & Bar',
        route='prop/createAshtray',
        factory='createAshtray',
        default_preset='Round Cafe Dish',
        fields=(
            Field('shape', 'Profile', 'choice', ('Round', 'Square', 'Triangular'), 'Round', 'Form', 2,
                  {'Square Rest': 'Square', 'Triangular Club': 'Triangular'},
                  'Switch between round, notched square and triangular cast-bronze forms'),
        ),
        to_js=lambda v: {'shape': {'Round': 'round', 'Square': 'square', 'Triangular': 'triangle'}[v['shape']]},
        allow_joinery=(('part', 'part'),),
        sources=('Early-to-mid 20th century European and American cast-bronze lounge ashtrays',),
        group_tag='vessels',
    ))

    # C10/C11: Rich ceramic/glass/metal glaze presets with visual names (zero invented places;
    # museum numbers kept strictly on exact engine default shapes).
    c10_map = {
        'amphora_transport': (
            'Terracotta Amphora, Iron Stand',
            {'Cellar Lean': 'Pale Limestone Clay, Leaned', 'Large Storage': 'Dark Aged Clay, Unmounted'},
            {
                'Pale Limestone Clay, Leaned': {'finish': M('sandstone'), 'main_colour': COL_SAND},
                'Dark Aged Clay, Unmounted': {'finish': M('clay'), 'main_colour': COL_OXBLOOD},
            },
        ),
        'amphora_panathenaic': (
            'Black-Figure Clay Amphora',
            {'Small Oil Prize': 'Terracotta & Gold Trim, Small', 'Lidded Prize': 'Glossy Obsidian & Ochre, Lidded'},
            {
                'Terracotta & Gold Trim, Small': {'finish': M('clay'), 'main_colour': COL_TERRACOTTA, 'second_colour': COL_GOLD},
                'Glossy Obsidian & Ochre, Lidded': {'finish': M('plasticGloss'), 'main_colour': COL_CHARCOAL, 'second_colour': COL_OCHRE},
            },
        ),
        'krater_volute': (
            'Black-Figure Volute Krater',
            {'Symposium Bowl': 'Aged Bronze Krater, Compact', 'Grand Mixing Krater': 'Terracotta & Ivory, Large Wine'},
            {
                'Aged Bronze Krater, Compact': {'finish': M('bronzeDark'), 'second_colour': COL_GOLD},
                'Terracotta & Ivory, Large Wine': {'finish': M('clay'), 'main_colour': COL_TERRACOTTA, 'second_colour': COL_IVORY},
            },
        ),
        'hydria_attic': (
            'Attic Clay Three-Handled Jar',
            {'Table Hydria': 'Burnished Copper Hydria, Small', 'Fountain Jar': 'Sandstone Clay Hydria, Tall'},
            {
                'Burnished Copper Hydria, Small': {'finish': M('copper'), 'second_colour': COL_GOLD},
                'Sandstone Clay Hydria, Tall': {'finish': M('sandstone'), 'main_colour': COL_OCHRE},
            },
        ),
        'kylix_attic': (
            'Black-Glaze Stemmed Kylix',
            {'Shallow Libation': 'Burnished Brass Cup, Shallow', 'Deep Banquet Cup': 'Terracotta & Gold Rim, Deep'},
            {
                'Burnished Brass Cup, Shallow': {'finish': M('brass'), 'second_colour': COL_GOLD},
                'Terracotta & Gold Rim, Deep': {'finish': M('clay'), 'main_colour': COL_TERRACOTTA, 'second_colour': COL_GOLD},
            },
        ),
        'meiping_yuan': (
            'Blue & White (V&A C.8-1952)',
            {'Cabinet Plum Vase': 'Celadon Porcelain, Compact', 'Hall Meiping': 'Oxblood Glazed Porcelain, Tall'},
            {
                'Celadon Porcelain, Compact': {'finish': M('porcelain'), 'main_colour': COL_CELADON, 'second_colour': COL_IVORY},
                'Oxblood Glazed Porcelain, Tall': {'finish': M('porcelain'), 'main_colour': COL_OXBLOOD, 'second_colour': COL_GOLD},
            },
        ),
        'maebyeong_goryeo': (
            'Celadon (Met 27.119.1)',
            {'Scholar Celadon': 'Ivory Porcelain, Compact', 'Palace Maebyeong': 'Deep Cobalt Glaze, Tall'},
            {
                'Ivory Porcelain, Compact': {'finish': M('porcelain'), 'main_colour': COL_IVORY},
                'Deep Cobalt Glaze, Tall': {'finish': M('porcelain'), 'main_colour': COL_COBALT, 'second_colour': COL_CREAM},
            },
        ),
        'moon_flask_qing': (
            'Porcelain (V&A CIRC.354-1931)',
            {'Shelf Flask': 'Celadon Glaze Flask, Compact', 'Display Flask': 'Imperial Gold & Cobalt, Tall'},
            {
                'Celadon Glaze Flask, Compact': {'finish': M('porcelain'), 'main_colour': COL_CELADON},
                'Imperial Gold & Cobalt, Tall': {'finish': M('porcelain'), 'main_colour': COL_COBALT, 'second_colour': COL_GOLD},
            },
        ),
        'mallet_longquan': (
            'Celadon (V&A C.103-1967)',
            {'Tea Alcove': 'Cream Porcelain Mallet, Small', 'Tall Phoenix Vase': 'Deep Teal Glaze Mallet, Tall'},
            {
                'Cream Porcelain Mallet, Small': {'finish': M('porcelain'), 'main_colour': COL_CREAM},
                'Deep Teal Glaze Mallet, Tall': {'finish': M('porcelain'), 'main_colour': COL_TEAL},
            },
        ),
        'bottle_iznik': (
            'Ottoman Cobalt (V&A 70-1866)',
            {'Rosewater Flask': 'Turquoise & Cream Glaze, Small', 'Pavilion Bottle': 'Crimson & Gold Glaze, Tall'},
            {
                'Turquoise & Cream Glaze, Small': {'finish': M('porcelain'), 'main_colour': COL_TEAL, 'second_colour': COL_CREAM},
                'Crimson & Gold Glaze, Tall': {'finish': M('porcelain'), 'main_colour': COL_CRIMSON, 'second_colour': COL_GOLD},
            },
        ),
        'albarello_maiolica': (
            'Painted Maiolica (Met 23.166)',
            {'Apothecary Small': 'Ochre & Cobalt Glaze, Small', 'Dispensary Large': 'Emerald & Ivory Glaze, Tall'},
            {
                'Ochre & Cobalt Glaze, Small': {'finish': M('porcelain'), 'main_colour': COL_OCHRE, 'second_colour': COL_COBALT},
                'Emerald & Ivory Glaze, Tall': {'finish': M('porcelain'), 'main_colour': COL_EMERALD, 'second_colour': COL_IVORY},
            },
        ),
        'gourd_delft': (
            'Tin-Glazed (V&A 134-1887)',
            {'Mantel Small': 'Cobalt Blue Gourd, Compact', 'Garniture Tall': 'Oxblood Lacquer Gourd, Tall'},
            {
                'Cobalt Blue Gourd, Compact': {'finish': M('porcelain'), 'main_colour': COL_COBALT},
                'Oxblood Lacquer Gourd, Tall': {'finish': M('plasticGloss'), 'main_colour': COL_OXBLOOD, 'second_colour': COL_GOLD},
            },
        ),
        'urn_basalt': (
            'Black Basalt Urn (Met 66.17)',
            {'Library Plinth': 'White Carrara Marble Urn, Compact', 'Gallery Urn': 'Aged Bronze Urn, Tall'},
            {
                'White Carrara Marble Urn, Compact': {'finish': M('marble'), 'main_colour': COL_IVORY},
                'Aged Bronze Urn, Tall': {'finish': M('bronzeDark'), 'second_colour': COL_GOLD},
            },
        ),
        'cameo_nancy': (
            'Amber Cameo (V&A C.53-1992)',
            {'Cabinet Cameo': 'Deep Plum Cameo Glass, Compact', 'Salon Cameo': 'Emerald & Gold Cameo, Tall'},
            {
                'Deep Plum Cameo Glass, Compact': {'main_colour': COL_PLUM, 'second_colour': COL_AMBER},
                'Emerald & Gold Cameo, Tall': {'main_colour': COL_EMERALD, 'second_colour': COL_GOLD},
            },
        ),
        'favrile_flower': (
            'Iridescent Fan (Met 96.17.10)',
            {'Bud Stem': 'Cobalt Iridescent Glass, Compact', 'Tall Tulip Form': 'Emerald & Gold Glass, Tall'},
            {
                'Cobalt Iridescent Glass, Compact': {'main_colour': COL_COBALT, 'second_colour': COL_GOLD},
                'Emerald & Gold Glass, Tall': {'main_colour': COL_EMERALD, 'second_colour': COL_AMBER},
            },
        ),
        'fazzoletto_murano': (
            'Latticino Fold (Met 1986.408)',
            {'Table Fold': 'Rose Pink Glass Fold, Compact', 'Centrepiece Fold': 'Deep Cobalt Glass Fold, Tall'},
            {
                'Rose Pink Glass Fold, Compact': {'main_colour': COL_ROSE, 'second_colour': COL_CREAM},
                'Deep Cobalt Glass Fold, Tall': {'main_colour': COL_COBALT, 'second_colour': COL_IVORY},
            },
        ),
        'pot_bauhaus': (
            'Red Stoneware (V&A C.250-1993)',
            {'Pinch Bowl': 'Matte Charcoal Stoneware, Small', 'Tea Caddy Pot': 'Pale Sandstone Clay, Tall'},
            {
                'Matte Charcoal Stoneware, Small': {'finish': M('clay'), 'main_colour': COL_CHARCOAL},
                'Pale Sandstone Clay, Tall': {'finish': M('sandstone'), 'main_colour': COL_SAND},
            },
        ),
        'bottle_studio': (
            'Pitted White (V&A C.189-2014)',
            {'Small Stoneware': 'Sage Ash-Glaze Bottle, Small', 'Tall Bottle': 'Dark Iron-Glaze Bottle, Tall'},
            {
                'Sage Ash-Glaze Bottle, Small': {'finish': M('clay'), 'main_colour': COL_SAGE},
                'Dark Iron-Glaze Bottle, Tall': {'finish': M('bronzeDark'), 'main_colour': COL_CHARCOAL},
            },
        ),
        'spade_form': (
            'White Slip (V&A CIRC.207-1969)',
            {'Shelf Spade': 'Terracotta Slip Spade, Compact', 'Sculptural Tall': 'Slate-Blue Glaze Spade, Tall'},
            {
                'Terracotta Slip Spade, Compact': {'finish': M('clay'), 'main_colour': COL_TERRACOTTA},
                'Slate-Blue Glaze Spade, Tall': {'finish': M('porcelain'), 'main_colour': COL_SLATE},
            },
        ),
        'cylinder_glass': (
            'Amethyst Glass (V&A CIRC.444-1963)',
            {'Short Posy': 'Amber Glass Cylinder, Short', 'Tall Stem Cylinder': 'Forest Green Cylinder, Tall'},
            {
                'Amber Glass Cylinder, Short': {'main_colour': COL_AMBER},
                'Forest Green Cylinder, Tall': {'main_colour': COL_FOREST},
            },
        ),
        'bud_vase_smaland': (
            'Cased Clear (V&A CIRC.4-1955)',
            {'Desk Bud Vase': 'Cobalt Cased Bud Vase, Compact', 'Display Teardrop': 'Rose Cased Teardrop, Tall'},
            {
                'Cobalt Cased Bud Vase, Compact': {'main_colour': COL_COBALT},
                'Rose Cased Teardrop, Tall': {'main_colour': COL_ROSE},
            },
        ),
        'amphora_stand': (
            'Black Iron Tripod Ring',
            {'Low Tripod': 'Aged Bronze Tripod, Low', 'Tall Gallery': 'Antique Brass Tripod, Tall'},
            {
                'Aged Bronze Tripod, Low': {'finish': M('bronzeDark')},
                'Antique Brass Tripod, Tall': {'finish': M('brass')},
            },
        ),
        'spirit_bottle': (
            'Amber Squat Glass Bottle',
            {'Square Decanter': 'Crystal Square Decanter, Gold', 'Green Tall': 'Emerald Tall Bottle, Silver'},
            {
                'Crystal Square Decanter, Gold': {'second_colour': COL_GOLD},
                'Emerald Tall Bottle, Silver': {'second_colour': COL_IVORY},
            },
        ),
        'snack_dish': (
            'Earthenware Dish, Roasted Nuts',
            {'Green Olives': 'Celadon Ceramic Dish, Olives', 'Large Sharing Bowl': 'Cobalt Ceramic Dish, Large'},
            {
                'Celadon Ceramic Dish, Olives': {'finish': M('porcelain'), 'main_colour': COL_CELADON},
                'Cobalt Ceramic Dish, Large': {'finish': M('porcelain'), 'main_colour': COL_COBALT},
            },
        ),
        'tumbler': (
            'Clear Rocks Glass, Half Full',
            {'Empty Glass': 'Smoked Slate Glass, Empty', 'Generous Pour': 'Amber-Tint Glass, Full Pour'},
            {
                'Smoked Slate Glass, Empty': {'main_colour': COL_SLATE},
                'Amber-Tint Glass, Full Pour': {'main_colour': COL_AMBER},
            },
        ),
        'ashtray': (
            'Cast Bronze Round Ashtray',
            {'Square Rest': 'Antique Brass Square Ashtray', 'Triangular Club': 'Antique Silver Triangular Ashtray'},
            {
                'Antique Brass Square Ashtray': {'finish': M('brass')},
                'Antique Silver Triangular Ashtray': {'finish': M('silver')},
            },
        ),
    }
    return [
        enrich_spec(
            s, Field,
            palette=FINISH_METAL if s.kind in ('amphora_stand', 'ashtray') else FINISH_CERAMIC,
            default_preset=c10_map[s.kind][0],
            rename_existing=c10_map[s.kind][1],
            presets_map=c10_map[s.kind][2],
        )
        for s in specs
    ]
