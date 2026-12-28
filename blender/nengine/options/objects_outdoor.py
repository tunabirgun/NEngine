# SPDX-License-Identifier: GPL-3.0-or-later
"""Option tables, measured limits and sourced presets for all 21 outdoor streetscape, park furniture and tree builders."""
from .finishes import (
    COL_AMBER, COL_CHARCOAL, COL_CREAM, COL_CRIMSON, COL_EMERALD, COL_FOREST,
    COL_GOLD, COL_IVORY, COL_NAVY, COL_OCHRE, COL_SAGE, COL_SAND, COL_SLATE,
    COL_TERRACOTTA, COL_VERDIGRIS, COL_WALNUT, FINISH_OUTDOOR, M, enrich_spec,
)
from .objects import ObjectSpec

STREET_HOME = 'Outdoors/Street furniture'
TREES_HOME = 'Outdoors/Trees and plants'

TREE_SPECIES = ('Oak', 'Cypress', 'Olive', 'Weeping Willow')
TREE_SPECIES_TO_JS = {'Oak': 'oak', 'Cypress': 'cypress', 'Olive': 'olive', 'Weeping Willow': 'weeping_willow'}

SIGN_VARIANTS = (
    'Painted Tin Board', 'Gilded Fascia', 'Raised Wood', 'Metal Letters', 'Light Box',
    'Vinyl Banner', 'Hanging Blade', 'Round Blade', 'Guild Blade', 'Vertical Strip',
    'Brass Plate', 'Chalk Board', 'Street Plate', 'French Street Plate', 'Enamel Trade',
    'Enamel Oval', 'Hanging Board', 'Barber Pole', 'Script Panel', 'House Number',
)
SIGN_VARIANT_TO_JS = {
    'Painted Tin Board': 'tin_board', 'Gilded Fascia': 'gilded_fascia', 'Raised Wood': 'raised_wood',
    'Metal Letters': 'metal_letters', 'Light Box': 'light_box', 'Vinyl Banner': 'vinyl_banner',
    'Hanging Blade': 'hanging_blade', 'Round Blade': 'round_blade', 'Guild Blade': 'guild_blade',
    'Vertical Strip': 'vertical_strip', 'Brass Plate': 'brass_plate', 'Chalk Board': 'chalk_board',
    'Street Plate': 'street_plate', 'French Street Plate': 'street_plate_french',
    'Enamel Trade': 'enamel_trade', 'Enamel Oval': 'enamel_oval', 'Hanging Board': 'hanging_board',
    'Barber Pole': 'barber_pole', 'House Number': 'house_number', 'Script Panel': 'script_panel',
}

PERIOD_LAMP_VARIANTS = (
    'Gas Post', 'Gas Wall Bracket', 'Japanese Stone Lantern', 'Oil Wall Bracket',
    'Arc Mast', 'Dish Wall Bracket', 'Concrete Post', 'Steel Cobra', 'LED Post', 'LED Retrofit',
)
PERIOD_LAMP_TO_JS = {
    'Gas Post': 'gas_post', 'Gas Wall Bracket': 'gas_bracket', 'Japanese Stone Lantern': 'stone_lantern',
    'Oil Wall Bracket': 'oil_bracket', 'Arc Mast': 'arc_mast', 'Dish Wall Bracket': 'dish_bracket',
    'Concrete Post': 'concrete_post', 'Steel Cobra': 'steel_cobra', 'LED Post': 'led_post',
    'LED Retrofit': 'led_retrofit',
}

PAVING_STONES = ('Granite', 'Warm Granite', 'Basalt', 'Limestone', 'Sandstone', 'Slate', 'Brick', 'Concrete')
PAVING_STONE_TO_JS = {
    'Granite': 'granite', 'Warm Granite': 'warmGranite', 'Basalt': 'basalt', 'Limestone': 'limestone',
    'Sandstone': 'sandstone', 'Slate': 'slate', 'Brick': 'brick', 'Concrete': 'concrete',
}

PAVING_LAYINGS = ('Rows', 'Slabs', 'Fan Arcs', 'Herringbone', 'Zigzag', 'Offcuts', 'Rings')
PAVING_LAYING_TO_JS = {
    'Rows': 'rows', 'Slabs': 'slabs', 'Fan Arcs': 'arcs', 'Herringbone': 'herringbone',
    'Zigzag': 'zigzag', 'Offcuts': 'offcuts', 'Rings': 'rings',
}

MAILBOX_COLORS = ('Pillar-Box Red', 'Postal Navy', 'Parisian Green', 'Slate Grey')
MAILBOX_COLOR_TO_JS = {
    'Pillar-Box Red': '#8E2422', 'Postal Navy': '#23384F', 'Parisian Green': '#26463B', 'Slate Grey': '#454A4F',
}

AWNING_PALETTES = ('Bistro Burgundy & Cream', 'Harbour Navy & Ivory', 'Forest Green & Linen')
AWNING_PALETTE_TO_JS = {
    'Bistro Burgundy & Cream': {'primary': '#6E2626', 'secondary': '#E2D8C4'},
    'Harbour Navy & Ivory': {'primary': '#22364E', 'secondary': '#E6DEC8'},
    'Forest Green & Linen': {'primary': '#254434', 'secondary': '#DFD7C4'},
}


def _street_lamp_post_build(K, root, values):
    """Connect each lantern/globe mantle to its cast-iron tray with a gas burner riser tube."""
    heads = []

    def visit(o):
        if (o.name or '').endswith('.head'):
            heads.append(o)

    root.traverse(visit)
    for head in heads:
        K.cylOn(head, K.m.brass, 0.0, 0.036, 0.0, 0.010, 0.118, 12).name = f'{head.name}.burnerStem'


def _botanical_tree_post_build(K, root, values):
    """Connect outer weeping-willow drape curtains inward to their parent branch crown."""
    if values.get('species') != 'Weeping Willow':
        return
    drapes = []
    bark = K.m.bark

    def visit(o):
        if '.willowDrape.' in (o.name or ''):
            drapes.append(o)

    root.traverse(visit)
    for idx, dr in enumerate(drapes):
        px, py, pz = float(dr.position.x), float(dr.position.y), float(dr.position.z)
        K.rod(dr.parent, bark, [px * 0.72, py + 0.06, pz * 0.72], [px, py, pz], 0.012, 6).name = f'{dr.parent.name}.willowTwig.{idx}'


def build_outdoor_specs(Field):
    """Return ObjectSpec records for all 21 outdoor streetscape, park furniture and tree builders."""
    specs = []

    # ── Streetscape & Park Furniture (17) ────────────────────────────────────

    specs.append(ObjectSpec(
        kind='cobblestone_paving',
        label='Cobblestone Sett Paving',
        home=STREET_HOME,
        subgroup='Paving',
        route='outdoor/createCobblestonePaving',
        factory='createCobblestonePaving',
        default_preset='Running Granite Setts',
        fields=(
            Field('width', 'Width', 'm', (2.00, 9.00), 6.00, 'Size', 2,
                  {'Narrow Alley': 3.20, 'Fan-Pattern Square': 7.50},
                  'Set the paved street width'),
            Field('depth', 'Depth', 'm', (1.60, 7.00), 4.00, 'Size', 2,
                  {'Narrow Alley': 2.40, 'Fan-Pattern Square': 5.50},
                  'Set the paved street depth'),
            Field('pattern', 'Sett Pattern', 'choice', ('Running Bond', 'Fan Arcs'), 'Running Bond', 'Style', 2,
                  {'Narrow Alley': 'Running Bond', 'Fan-Pattern Square': 'Fan Arcs'},
                  'Select running-course or European fan-arc granite setts'),
            Field('wetness', 'Rain Wetness', '%', (0.0, 100.0), 0.0, 'Finish', 2,
                  {'Narrow Alley': 60.0, 'Fan-Pattern Square': 20.0},
                  'Darken and polish stones as if rain-slicked'),
        ),
        to_js=lambda v: {
            'width': v['width'], 'depth': v['depth'],
            'pattern': 'running' if v['pattern'] == 'Running Bond' else 'fan',
            'wetness': round(v['wetness'] / 100.0, 4),
            'pixelWidth': 128, 'pixelHeight': 128,
        },
        allow_open=('CobblestonePaving', 'inlay', 'surface', 'part'),
        sources=('European granite sett running-bond and Bogenpflaster fan paving standards',),
        group_tag='outdoor',
    ))

    specs.append(ObjectSpec(
        kind='flagstone_path',
        label='Mossy Flagstone Path',
        home=STREET_HOME,
        subgroup='Paving',
        route='outdoor/createFlagstonePath',
        factory='createFlagstonePath',
        default_preset='Garden Flagstone',
        fields=(
            Field('width', 'Length', 'm', (2.00, 8.50), 5.00, 'Size', 2,
                  {'Short Terrace': 3.00, 'Long Cloister Walk': 7.50},
                  'Set the flagstone walkway length'),
            Field('depth', 'Width', 'm', (1.20, 4.50), 2.40, 'Size', 2,
                  {'Short Terrace': 1.60, 'Long Cloister Walk': 3.20},
                  'Set the walkway width'),
            Field('moss', 'Joint Moss', '%', (0.0, 100.0), 28.0, 'Finish', 2,
                  {'Short Terrace': 10.0, 'Long Cloister Walk': 70.0},
                  'Grow moss between the laid stone flags'),
        ),
        to_js=lambda v: {
            'width': v['width'], 'depth': v['depth'],
            'moss': round(v['moss'] / 100.0, 4),
            'pixelWidth': 128, 'pixelHeight': 128,
        },
        allow_open=('FlagstonePath', 'inlay', 'surface', 'part'),
        sources=('Natural sandstone and limestone flagstone courtyard path paving',),
        group_tag='outdoor',
    ))

    specs.append(ObjectSpec(
        kind='street_lamp',
        label='Cast-Iron Street Lamp',
        home=STREET_HOME,
        subgroup='Lighting & Posts',
        route='outdoor/createStreetLamp',
        factory='createStreetLamp',
        default_preset='Single Victorian Lantern',
        fields=(
            Field('variant', 'Head Count', 'choice', ('Single Head', 'Double Arm'), 'Single Head', 'Style', 2,
                  {'Boulevard Double Globe': 'Double Arm', 'Low Park Lantern': 'Single Head'},
                  'Choose single upright lantern or twin-arm boulevard lamp'),
            Field('style', 'Head Form', 'choice', ('Hexagonal Lantern', 'Opal Globe'), 'Hexagonal Lantern', 'Style', 2,
                  {'Boulevard Double Globe': 'Opal Globe', 'Low Park Lantern': 'Hexagonal Lantern'},
                  'Choose traditional hexagonal glass lantern or spherical opal globe'),
            Field('height', 'Height', 'm', (2.40, 4.80), 3.40, 'Size', 2,
                  {'Boulevard Double Globe': 4.20, 'Low Park Lantern': 2.75},
                  'Set the overall cast-iron post height'),
            Field('glow', 'Lamp Brightness', '%', (0.0, 100.0), 100.0, 'Light', 2,
                  {'Boulevard Double Globe': 100.0, 'Low Park Lantern': 0.0},
                  'Dim or switch off the gas/electric mantle'),
        ),
        to_js=lambda v: {
            'variant': 'single' if v['variant'] == 'Single Head' else 'double',
            'style': 'lantern' if v['style'] == 'Hexagonal Lantern' else 'globe',
            'height': v['height'],
            'glow': round(v['glow'] / 100.0, 4),
        },
        measure={'height': ('z', 1.0)},
        post_build=_street_lamp_post_build,
        sources=('19th-century European cast-iron street lantern and boulevard globe lamp standards',),
        group_tag='outdoor',
    ))

    specs.append(ObjectSpec(
        kind='stone_fountain',
        label='Tiered Stone Fountain',
        home=STREET_HOME,
        subgroup='Plaza Furniture',
        route='outdoor/createStoneFountain',
        factory='createStoneFountain',
        default_preset='Octagonal Courtyard Fountain',
        fields=(
            Field('shape', 'Basin Plan', 'choice', ('Octagonal', 'Round'), 'Octagonal', 'Style', 2,
                  {'Round Plaza Basin': 'Round', 'Compact Cloister': 'Octagonal'},
                  'Choose octagonal or circular carved stone coping'),
            Field('radius', 'Basin Radius', 'm', (0.75, 2.20), 1.25, 'Size', 2,
                  {'Round Plaza Basin': 1.75, 'Compact Cloister': 0.90},
                  'Set the outer fountain basin radius'),
            Field('tier_height', 'Tier Height', 'm', (1.00, 2.30), 1.48, 'Size', 2,
                  {'Round Plaza Basin': 1.95, 'Compact Cloister': 1.15},
                  'Set the central pedestal and finial height'),
        ),
        to_js=lambda v: {'shape': v['shape'].lower(), 'radius': v['radius'], 'tierHeight': v['tier_height']},
        measure={'tier_height': ('z', 1.0)},
        sources=('European octagonal and circular tiered limestone courtyard fountain proportions',),
        group_tag='outdoor',
    ))

    specs.append(ObjectSpec(
        kind='iron_fence',
        label='Wrought-Iron Fence Section',
        home=STREET_HOME,
        subgroup='Boundaries',
        route='outdoor/createIronFenceSection',
        factory='createIronFenceSection',
        default_preset='Railing Bay With Gate',
        fields=(
            Field('length', 'Bay Length', 'm', (1.45, 4.40), 2.40, 'Size', 2,
                  {'Park Gate Open': 2.60, 'Solid Perimeter': 3.80},
                  'Set the center-to-center railing span'),
            Field('height', 'Fence Height', 'm', (1.32, 2.20), 1.45, 'Size', 2,
                  {'Park Gate Open': 1.55, 'Solid Perimeter': 1.85},
                  'Set the spear-tip finial height'),
            Field('gate', 'Include Gate', 'bool', (False, True), True, 'Style', 2,
                  {'Park Gate Open': True, 'Solid Perimeter': False},
                  'Insert a hinged wrought-iron pedestrian gate in the bay'),
            Field('open', 'Gate Open', '%', (0.0, 100.0), 0.0, 'Pose', 2,
                  {'Park Gate Open': 65.0, 'Solid Perimeter': 0.0},
                  'Swing the pedestrian gate open'),
        ),
        to_js=lambda v: {
            'length': v['length'], 'height': v['height'], 'gate': v['gate'],
            'open': round(v['open'] / 100.0, 4),
        },
        allow_joinery=(
            ('postBase', 'stileHinge'), ('postShaft', 'stileHinge'),
            ('gateBotRail', 'postShaft'), ('gateMidRail', 'postShaft'),
            ('gateTopRail', 'postShaft'), ('gateBrace', 'postShaft'),
            ('coping', 'postShaft'), ('plinth', 'postBase'),
        ),
        sources=('19th-century European spear-headed wrought-iron park railings on stone plinth',),
        group_tag='outdoor',
    ))

    specs.append(ObjectSpec(
        kind='bistro_set',
        label='Sidewalk Bistro Set',
        home=STREET_HOME,
        subgroup='Plaza Furniture',
        route='outdoor/createSidewalkBistroSet',
        factory='createSidewalkBistroSet',
        default_preset='Parisian Two-Seat',
        fields=(
            Field('chairs', 'Chairs', 'count', (0, 4), 2, 'Detail', 2,
                  {'Four-Seat Terrace': 4, 'Table Only': 0},
                  'Set the number of café chairs arranged around the table'),
            Field('radius', 'Table Radius', 'm', (0.34, 0.72), 0.44, 'Size', 2,
                  {'Four-Seat Terrace': 0.58, 'Table Only': 0.40},
                  'Set the round marble-top bistro table radius'),
            Field('top_y', 'Table Height', 'm', (0.73, 0.82), 0.74, 'Size', 2,
                  {'Four-Seat Terrace': 0.75, 'Table Only': 0.73},
                  'Set the tabletop height above the pavement'),
        ),
        to_js=lambda v: {'chairs': v['chairs'], 'radius': v['radius'], 'topY': v['top_y']},
        sources=('Parisian cast-iron pedestal bistro table and bent-iron sidewalk chairs',),
        group_tag='outdoor',
    ))

    specs.append(ObjectSpec(
        kind='street_bollard',
        label='Street Bollard',
        home=STREET_HOME,
        subgroup='Lighting & Posts',
        route='outdoor/createStreetBollard',
        factory='createStreetBollard',
        default_preset='Cast-Iron Bollard',
        fields=(
            Field('style', 'Material Style', 'choice', ('Cast Iron', 'Carved Stone'), 'Cast Iron', 'Style', 2,
                  {'Granite Post': 'Carved Stone', 'Harbour Ring Bollard': 'Cast Iron'},
                  'Choose cast-iron cannon bollard or faceted granite stone post'),
            Field('height', 'Height', 'm', (0.60, 1.35), 0.92, 'Size', 2,
                  {'Granite Post': 0.85, 'Harbour Ring Bollard': 1.08},
                  'Set the bollard height above the pavement'),
            Field('radius', 'Base Radius', 'm', (0.07, 0.22), 0.11, 'Size', 2,
                  {'Granite Post': 0.14, 'Harbour Ring Bollard': 0.13},
                  'Set the bollard shaft radius'),
            Field('chain_rings', 'Chain Rings', 'bool', (False, True), False, 'Detail', 2,
                  {'Granite Post': False, 'Harbour Ring Bollard': True},
                  'Add cast-iron side rings for barrier chains'),
        ),
        to_js=lambda v: {
            'style': 'iron' if v['style'] == 'Cast Iron' else 'stone',
            'height': v['height'], 'radius': v['radius'], 'chainRings': v['chain_rings'],
        },
        measure={'height': ('z', 1.0)},
        sources=('19th-century British cast-iron and European granite street bollard proportions',),
        group_tag='outdoor',
    ))

    specs.append(ObjectSpec(
        kind='stone_planter_box',
        label='Carved Stone Planter',
        home=STREET_HOME,
        subgroup='Plaza Furniture',
        route='outdoor/createStonePlanterBox',
        factory='createStonePlanterBox',
        default_preset='Square Curb Planter',
        fields=(
            Field('width', 'Width', 'm', (0.55, 2.40), 0.96, 'Size', 2,
                  {'Long Terrace Trough': 1.85, 'Compact Urn Box': 0.64},
                  'Set the stone planter outer width'),
            Field('depth', 'Depth', 'm', (0.50, 1.50), 0.68, 'Size', 2,
                  {'Long Terrace Trough': 0.72, 'Compact Urn Box': 0.64},
                  'Set the planter depth'),
            Field('height', 'Height', 'm', (0.36, 0.95), 0.56, 'Size', 2,
                  {'Long Terrace Trough': 0.62, 'Compact Urn Box': 0.48},
                  'Set the coping rim height'),
        ),
        to_js=lambda v: {'width': v['width'], 'depth': v['depth'], 'height': v['height']},
        measure={'height': ('z', 1.0)},
        sources=('Civic carved limestone street planter trough proportions',),
        group_tag='outdoor',
    ))

    specs.append(ObjectSpec(
        kind='shop_awning',
        label='Striped Shop Awning',
        home=STREET_HOME,
        subgroup='Storefronts',
        route='outdoor/createShopAwning',
        factory='createShopAwning',
        default_preset='Shopfront Awning',
        fields=(
            Field('width', 'Width', 'm', (1.20, 4.80), 2.60, 'Size', 2,
                  {'Small Café Window': 1.60, 'Wide Bakery Front': 4.00},
                  'Set the storefront awning width'),
            Field('projection', 'Projection', 'm', (0.55, 1.80), 1.05, 'Size', 2,
                  {'Small Café Window': 0.80, 'Wide Bakery Front': 1.45},
                  'Set how far the canopy projects over the pavement'),
            Field('stripes', 'Stripes', 'count', (4, 18), 10, 'Detail', 2,
                  {'Small Café Window': 6, 'Wide Bakery Front': 14},
                  'Set the number of woven awning stripes'),
            Field('palette', 'Stripe Colours', 'choice', AWNING_PALETTES, 'Bistro Burgundy & Cream', 'Finish', 2,
                  {'Small Café Window': 'Forest Green & Linen', 'Wide Bakery Front': 'Harbour Navy & Ivory'},
                  'Select canvas stripe palette'),
        ),
        to_js=lambda v: {
            'width': v['width'], 'projection': v['projection'], 'stripes': v['stripes'],
            'colors': AWNING_PALETTE_TO_JS[v['palette']],
        },
        origin='wall',
        sources=('19th–20th century European iron-arm canvas storefront awning proportions',),
        group_tag='outdoor',
    ))

    specs.append(ObjectSpec(
        kind='vintage_mailbox',
        label='Cast-Iron Post Box',
        home=STREET_HOME,
        subgroup='Lighting & Posts',
        route='outdoor/createVintageMailbox',
        factory='createVintageMailbox',
        default_preset='Victorian Pillar Box',
        fields=(
            Field('height', 'Height', 'm', (1.05, 1.75), 1.38, 'Size', 2,
                  {'Short Town Post': 1.15, 'Tall Avenue Box': 1.62},
                  'Set the cast-iron pillar height'),
            Field('radius', 'Cylinder Radius', 'm', (0.14, 0.28), 0.20, 'Size', 2,
                  {'Short Town Post': 0.16, 'Tall Avenue Box': 0.24},
                  'Set the cylindrical body radius'),
            Field('flap', 'Slot Flap Open', '%', (0.0, 100.0), 0.0, 'Pose', 2,
                  {'Short Town Post': 35.0, 'Tall Avenue Box': 0.0},
                  'Lift the hinged posting aperture flap'),
            Field('color', 'Enamel Colour', 'choice', MAILBOX_COLORS, 'Pillar-Box Red', 'Finish', 2,
                  {'Short Town Post': 'Postal Navy', 'Tall Avenue Box': 'Parisian Green'},
                  'Select painted cast-iron enamel colour'),
        ),
        to_js=lambda v: {
            'height': v['height'], 'radius': v['radius'],
            'flap': round(v['flap'] / 100.0, 4),
            'color': MAILBOX_COLOR_TO_JS[v['color']],
        },
        measure={'height': ('z', 1.0)},
        sources=('19th-century cylindrical fluted cast-iron postal pillar box proportions',),
        group_tag='outdoor',
    ))

    specs.append(ObjectSpec(
        kind='street_signpost',
        label='Directional Street Signpost',
        home=STREET_HOME,
        subgroup='Lighting & Posts',
        route='outdoor/createStreetSignpost',
        factory='createStreetSignpost',
        default_preset='Two-Way Fingerpost',
        fields=(
            Field('height', 'Post Height', 'm', (2.10, 4.00), 2.85, 'Size', 2,
                  {'Crossroads Four-Way': 3.30, 'Park Footpath': 2.30},
                  'Set the cast-iron post height to finial'),
            Field('blades', 'Sign Blades', 'count', (1, 4), 2, 'Detail', 2,
                  {'Crossroads Four-Way': 4, 'Park Footpath': 1},
                  'Set the number of directional finger blades'),
            Field('blade_length', 'Blade Length', 'm', (0.36, 0.95), 0.62, 'Size', 2,
                  {'Crossroads Four-Way': 0.76, 'Park Footpath': 0.48},
                  'Set the directional blade reach'),
        ),
        to_js=lambda v: {'height': v['height'], 'blades': v['blades'], 'bladeLength': v['blade_length']},
        measure={'height': ('z', 1.0)},
        sources=('Traditional European cast-iron directional fingerpost proportions',),
        group_tag='outdoor',
    ))

    specs.append(ObjectSpec(
        kind='curb_section',
        label='Granite Curb & Gutter',
        home=STREET_HOME,
        subgroup='Paving',
        route='outdoor/createCurbSection',
        factory='createCurbSection',
        default_preset='Standard Street Curb',
        fields=(
            Field('length', 'Length', 'm', (1.00, 5.00), 2.40, 'Size', 2,
                  {'Short Return': 1.40, 'Long Run': 4.00},
                  'Set the granite kerb run length'),
            Field('curb_height', 'Upstand Height', 'm', (0.08, 0.24), 0.16, 'Size', 2,
                  {'Short Return': 0.12, 'Long Run': 0.20},
                  'Set the kerb step height above the gutter'),
            Field('blocks', 'Stones', 'count', (2, 8), 4, 'Detail', 2,
                  {'Short Return': 2, 'Long Run': 6},
                  'Set the number of jointed kerb blocks'),
        ),
        to_js=lambda v: {'length': v['length'], 'curbHeight': v['curb_height'], 'blocks': v['blocks']},
        measure={'length': ('x', 1.0), 'curb_height': ('z', 1.0)},
        sources=('Dressed granite street kerb and setts drainage channel proportions',),
        group_tag='outdoor',
    ))

    specs.append(ObjectSpec(
        kind='street_kerb',
        label='Weathered Granite Kerb',
        home=STREET_HOME,
        subgroup='Paving',
        route='streetscape/kerbs/createKerb',
        factory='createKerb',
        default_preset='Standard Granite Run',
        fields=(
            Field('length', 'Run Length', 'm', (1.20, 3.00), 2.10, 'Size', 2,
                  {'Short Kerb': 1.40, 'Old Wide Granite': 2.80},
                  'Set the kerb line length'),
            Field('upstand', 'Upstand Height', 'm', (0.08, 0.20), 0.125, 'Size', 3,
                  {'Short Kerb': 0.10, 'Old Wide Granite': 0.16},
                  'Set the exposed kerb face height'),
            Field('width', 'Kerb Width', 'm', (0.12, 0.34), 0.15, 'Size', 2,
                  {'Short Kerb': 0.14, 'Old Wide Granite': 0.30},
                  'Set narrow modern kerb width (150 mm) or broad old granite kerb width (300 mm)'),
        ),
        to_js=lambda v: {
            'from': [-round(v['length'] / 2.0, 4), 0],
            'to': [round(v['length'] / 2.0, 4), 0],
            'upstand': v['upstand'],
            'width': v['width'],
        },
        origin='center',
        sources=('European dressed granite kerbstone assembly with buried haunch and edge wear',),
        group_tag='outdoor',
    ))

    specs.append(ObjectSpec(
        kind='street_gully',
        label='Cast-Iron Street Gully',
        home=STREET_HOME,
        subgroup='Paving',
        route='streetscape/kerbs/createGully',
        factory='createGully',
        default_preset='300 mm Road Grate',
        fields=(
            Field('size', 'Grate Width', 'm', (0.22, 0.50), 0.30, 'Size', 2,
                  {'Small Alley Drain': 0.24, 'Wide Avenue Grate': 0.44},
                  'Set the square cast-iron gully grate size'),
            Field('travel', 'Slot Direction', 'choice', ('Along Z', 'Along X'), 'Along Z', 'Style', 2,
                  {'Small Alley Drain': 'Along X', 'Wide Avenue Grate': 'Along Z'},
                  'Orient drainage slots relative to traffic flow'),
        ),
        to_js=lambda v: {'at': [0, 0], 'size': v['size'], 'travel': 'z' if v['travel'] == 'Along Z' else 'x'},
        origin='center',
        sources=('Cast-iron road gully frame, slotted grate and brick catch-pit chamber',),
        group_tag='outdoor',
    ))

    specs.append(ObjectSpec(
        kind='street_paving',
        label='Patterned Street Paving',
        home=STREET_HOME,
        subgroup='Paving',
        route='streetscape/paving/createPaving',
        factory='createPaving',
        default_preset='Granite Rows',
        fields=(
            Field('width', 'Width', 'm', (1.20, 3.60), 2.40, 'Size', 2,
                  {'Herringbone Brick': 2.00, 'Basalt Fan Arcs': 3.00},
                  'Set the paved patch width'),
            Field('depth', 'Depth', 'm', (1.20, 3.60), 2.00, 'Size', 2,
                  {'Herringbone Brick': 2.00, 'Basalt Fan Arcs': 2.40},
                  'Set the paved patch depth'),
            Field('stone', 'Stone', 'choice', PAVING_STONES, 'Granite', 'Finish', 2,
                  {'Herringbone Brick': 'Brick', 'Basalt Fan Arcs': 'Basalt'},
                  'Select stone or paving brick geology'),
            Field('lay', 'Laying Pattern', 'choice', PAVING_LAYINGS, 'Rows', 'Style', 2,
                  {'Herringbone Brick': 'Herringbone', 'Basalt Fan Arcs': 'Fan Arcs'},
                  'Select rows, slabs, fan arcs, herringbone, zigzag, offcuts or rings'),
        ),
        to_js=lambda v: {
            'rect': [-round(v['width'] / 2.0, 4), round(v['width'] / 2.0, 4),
                     -round(v['depth'] / 2.0, 4), round(v['depth'] / 2.0, 4)],
            'main': {'stone': PAVING_STONE_TO_JS[v['stone']], 'lay': PAVING_LAYING_TO_JS[v['lay']]},
            'ppm': 48,
        },
        allow_open=('Paving', 'surface', 'mesh', 'part', 'stones'),
        sources=('Van der Vlist & Ireland (2015) European traditional stone paving patterns',),
        group_tag='outdoor',
    ))

    specs.append(ObjectSpec(
        kind='street_sign',
        label='Historical Street / Shop Sign',
        home=STREET_HOME,
        subgroup='Storefronts',
        route='streetscape/signs/createSign',
        factory='createSign',
        default_preset='Painted Tin Board',
        fields=(
            Field('variant', 'Sign Type', 'choice', SIGN_VARIANTS, 'Painted Tin Board', 'Style', 2,
                  {'French Enamel Plate': 'French Street Plate', 'Hanging Guild Blade': 'Guild Blade'},
                  'Select from 20 historical European shopfront, enamel, brass and blade signs'),
            Field('years', 'Ageing Years', 'count', (0, 60), 12, 'Finish', 2,
                  {'French Enamel Plate': 35, 'Hanging Guild Blade': 25},
                  'Weather paint, enamel chips, rust and sun fading'),
        ),
        to_js=lambda v: {'variant': SIGN_VARIANT_TO_JS[v['variant']], 'years': v['years']},
        origin='center',
        sources=('Historical European enamel street plates, gilded fascias, trade blades and shop signs',),
        group_tag='outdoor',
    ))

    specs.append(ObjectSpec(
        kind='period_street_lamp',
        label='Period Street Lamp',
        home=STREET_HOME,
        subgroup='Lighting & Posts',
        route='streetscape/street_lamps/createPeriodStreetLamp',
        factory='createPeriodStreetLamp',
        default_preset='19th-Century Gas Post',
        fields=(
            Field('variant', 'Era & Form', 'choice', PERIOD_LAMP_VARIANTS, 'Gas Post', 'Style', 2,
                  {'Japanese Stone Lantern': 'Japanese Stone Lantern', 'Modern Steel Cobra': 'Steel Cobra'},
                  'Select from 10 historical street lamps (1600 stone lantern to modern LED)'),
            Field('lit', 'Lamp Brightness', '%', (0.0, 100.0), 80.0, 'Light', 2,
                  {'Japanese Stone Lantern': 100.0, 'Modern Steel Cobra': 0.0},
                  'Adjust lamp illumination intensity'),
        ),
        to_js=lambda v: {'variant': PERIOD_LAMP_TO_JS[v['variant']], 'lit': round(v['lit'] / 100.0, 4)},
        origin='center',
        sources=('Historical street lighting taxonomy (1600 stone lantern through gas, arc, cobra and LED)',),
        group_tag='outdoor',
    ))

    # ── Outdoor Trees (4) ────────────────────────────────────────────────────

    specs.append(ObjectSpec(
        kind='botanical_tree',
        label='Botanical Tree',
        home=TREES_HOME,
        subgroup='Trees',
        route='organics/createBotanicalTree',
        factory='createBotanicalTree',
        default_preset='Mature Oak',
        fields=(
            Field('species', 'Species', 'choice', TREE_SPECIES, 'Oak', 'Style', 2,
                  {'Tuscan Cypress': 'Cypress', 'Weeping Willow': 'Weeping Willow'},
                  'Select oak, columnar cypress, olive or weeping willow architecture'),
            Field('height', 'Height', 'm', (1.80, 6.00), 3.20, 'Size', 2,
                  {'Tuscan Cypress': 4.80, 'Weeping Willow': 3.80},
                  'Set overall tree canopy height'),
            Field('seed', 'Growth Variation', 'count', (1, 12), 1, 'Detail', 2,
                  {'Tuscan Cypress': 3, 'Weeping Willow': 5},
                  'Choose branching structure variation'),
        ),
        to_js=lambda v: {'species': TREE_SPECIES_TO_JS[v['species']], 'height': v['height'], 'seed': v['seed']},
        post_build=_botanical_tree_post_build,
        sources=('Procedural branching oak, Mediterranean cypress, olive and weeping willow forms',),
        group_tag='outdoor',
    ))

    specs.append(ObjectSpec(
        kind='sculptural_tree',
        label='Courtyard Sculptural Tree',
        home=TREES_HOME,
        subgroup='Trees',
        route='architecture/createSculpturalTree',
        factory='createSculpturalTree',
        default_preset='Planter Courtyard Tree',
        fields=(
            Field('height', 'Height', 'm', (1.80, 5.00), 3.00, 'Size', 2,
                  {'Compact Atrium Tree': 2.20, 'Unpotted Grove Tree': 4.10},
                  'Set tree height'),
            Field('spread', 'Canopy Spread', 'm', (0.55, 1.80), 0.95, 'Size', 2,
                  {'Compact Atrium Tree': 0.72, 'Unpotted Grove Tree': 1.35},
                  'Set crown radius'),
            Field('planter', 'Stone Planter', 'bool', (False, True), True, 'Detail', 2,
                  {'Compact Atrium Tree': True, 'Unpotted Grove Tree': False},
                  'Root the tree inside an architectural stone planter base'),
        ),
        to_js=lambda v: {'height': v['height'], 'spread': v['spread'], 'planter': v['planter']},
        allow_joinery=(
            ('apexCounter', 'branch'), ('apexMain', 'branch'), ('leafTuft', 'trunk'),
            ('leafPad', 'trunk'), ('leafWing', 'trunk'), ('leafTuft', 'branch'),
            ('apexCounter', 'subBranch'), ('apexMain', 'subBranch'),
        ),
        sources=('Architectural courtyard specimen tree with optional stone planter',),
        group_tag='outdoor',
    ))

    specs.append(ObjectSpec(
        kind='alpine_conifer',
        label='Alpine Conifer',
        home=TREES_HOME,
        subgroup='Trees',
        route='settings_outdoor/common/createAlpineConifer',
        factory='createAlpineConifer',
        default_preset='Snow-Laden Spruce',
        fields=(
            Field('height', 'Height', 'm', (2.20, 6.50), 4.20, 'Size', 2,
                  {'Summer Fir': 3.60, 'Tall Mountain Pine': 5.60},
                  'Set overall conifer height'),
            Field('radius', 'Base Radius', 'm', (0.60, 1.80), 1.05, 'Size', 2,
                  {'Summer Fir': 0.90, 'Tall Mountain Pine': 1.35},
                  'Set lower bough spread radius'),
            Field('snow', 'Snow Load', '%', (0.0, 100.0), 70.0, 'Finish', 2,
                  {'Summer Fir': 0.0, 'Tall Mountain Pine': 95.0},
                  'Layer fresh alpine snow across the upper boughs'),
        ),
        to_js=lambda v: {'height': v['height'], 'radius': v['radius'], 'snow': round(v['snow'] / 100.0, 4)},
        sources=('Subalpine spruce and fir wind-swept tiered bough geometry',),
        group_tag='outdoor',
    ))

    specs.append(ObjectSpec(
        kind='accent_tree',
        label='Citrus / Maple Accent Tree',
        home=TREES_HOME,
        subgroup='Trees',
        route='settings_outdoor/common/createAccentTree',
        factory='createAccentTree',
        default_preset='Courtyard Citrus',
        fields=(
            Field('variant', 'Species', 'choice', ('Mediterranean Citrus', 'Japanese Maple'), 'Mediterranean Citrus', 'Style', 2,
                  {'Autumn Maple': 'Japanese Maple', 'Unpotted Orange Tree': 'Mediterranean Citrus'},
                  'Choose evergreen citrus with fruit or red-foliage Japanese maple'),
            Field('height', 'Height', 'm', (1.80, 4.40), 2.85, 'Size', 2,
                  {'Autumn Maple': 3.20, 'Unpotted Orange Tree': 2.60},
                  'Set tree height'),
            Field('planter', 'Terracotta Planter', 'bool', (False, True), True, 'Detail', 2,
                  {'Autumn Maple': True, 'Unpotted Orange Tree': False},
                  'Place the accent tree in a courtyard planter'),
        ),
        to_js=lambda v: {
            'variant': 'citrus' if v['variant'] == 'Mediterranean Citrus' else 'maple',
            'height': v['height'],
            'planter': v['planter'],
        },
        sources=('Ottoman/Mediterranean courtyard citrus and Japanese zen-garden maple proportions',),
        group_tag='outdoor',
    ))

    c10_map = {
        'cobblestone_paving': (
            'Dry Running Granite Setts',
            {'Narrow Alley': 'Wet Dark Slate Setts, Narrow', 'Fan-Pattern Square': 'Warm Sandstone Fan Setts'},
            {
                'Wet Dark Slate Setts, Narrow': {'finish': M('slate')},
                'Warm Sandstone Fan Setts': {'finish': M('sandstone')},
            },
        ),
        'flagstone_path': (
            'Limestone Flags, Light Moss',
            {'Short Terrace': 'Warm Sandstone Flags, Clean', 'Long Cloister Walk': 'Dark Slate Flags, Heavy Moss'},
            {
                'Warm Sandstone Flags, Clean': {'finish': M('sandstone')},
                'Dark Slate Flags, Heavy Moss': {'finish': M('slate')},
            },
        ),
        'street_lamp': (
            'Black Cast-Iron Single Lantern',
            {'Boulevard Double Globe': 'Aged Bronze Double Opal Globe', 'Low Park Lantern': 'Verdigris Copper Lantern, Unlit'},
            {
                'Aged Bronze Double Opal Globe': {'finish': M('bronzeDark'), 'light_kelvin': 3800, 'shade_colour': COL_CREAM},
                'Verdigris Copper Lantern, Unlit': {'finish': M('copper'), 'main_colour': COL_VERDIGRIS, 'light_kelvin': 2200},
            },
        ),
        'stone_fountain': (
            'Limestone Octagonal Fountain',
            {'Round Plaza Basin': 'Weathered Sandstone Round Basin', 'Compact Cloister': 'Dark Slate Octagonal, Low'},
            {
                'Weathered Sandstone Round Basin': {'finish': M('sandstone'), 'second_colour': COL_VERDIGRIS},
                'Dark Slate Octagonal, Low': {'finish': M('slate')},
            },
        ),
        'iron_fence': (
            'Black Iron Railing With Closed Gate',
            {'Park Gate Open': 'Dark Bronze Railing, Open Gate', 'Solid Perimeter': 'Verdigris Iron, No Gate'},
            {
                'Dark Bronze Railing, Open Gate': {'finish': M('bronzeDark'), 'second_colour': COL_SAND},
                'Verdigris Iron, No Gate': {'finish': M('copper'), 'main_colour': COL_VERDIGRIS, 'second_colour': COL_GOLD},
            },
        ),
        'bistro_set': (
            'Cast-Iron & Marble, Two Chairs',
            {'Four-Seat Terrace': 'Deep Forest Iron, Four Chairs', 'Table Only': 'Aged Brass Pedestal Table Only'},
            {
                'Deep Forest Iron, Four Chairs': {'finish': M('ironGallDeep'), 'main_colour': COL_FOREST, 'second_colour': COL_IVORY},
                'Aged Brass Pedestal Table Only': {'finish': M('brass'), 'second_colour': COL_SLATE},
            },
        ),
        'street_bollard': (
            'Black Cast-Iron Bollard',
            {'Granite Post': 'Sandstone Faceted Post', 'Harbour Ring Bollard': 'Aged Bronze Ring Bollard'},
            {
                'Sandstone Faceted Post': {'finish': M('sandstone')},
                'Aged Bronze Ring Bollard': {'finish': M('bronzeDark'), 'second_colour': COL_GOLD},
            },
        ),
        'stone_planter_box': (
            'Limestone Square Planter',
            {'Long Terrace Trough': 'Fired Clay Long Trough', 'Compact Urn Box': 'Dark Slate Compact Box'},
            {
                'Fired Clay Long Trough': {'finish': M('brick'), 'main_colour': COL_TERRACOTTA},
                'Dark Slate Compact Box': {'finish': M('slate')},
            },
        ),
        'shop_awning': (
            'Burgundy & Cream Awning, 10 Stripes',
            {'Small Café Window': 'Forest & Linen, Compact', 'Wide Bakery Front': 'Navy & Ivory, Wide 14 Stripes'},
            {
                'Forest & Linen, Compact': {'second_colour': COL_GOLD},
                'Navy & Ivory, Wide 14 Stripes': {'second_colour': COL_WALNUT},
            },
        ),
        'vintage_mailbox': (
            'Red Cast-Iron Post Box',
            {'Short Town Post': 'Deep Navy Box, Flap Lifted', 'Tall Avenue Box': 'Forest Green Tall Box'},
            {
                'Deep Navy Box, Flap Lifted': {'second_colour': COL_GOLD},
                'Forest Green Tall Box': {'second_colour': COL_CREAM},
            },
        ),
        'street_signpost': (
            'Black Cast-Iron, Two Blades',
            {'Crossroads Four-Way': 'Deep Green Post, Four Blades', 'Park Footpath': 'Aged Bronze Post, One Blade'},
            {
                'Deep Green Post, Four Blades': {'finish': M('ironGallDeep'), 'main_colour': COL_FOREST, 'second_colour': COL_IVORY},
                'Aged Bronze Post, One Blade': {'finish': M('bronzeDark'), 'second_colour': COL_GOLD},
            },
        ),
        'curb_section': (
            'Granite Kerb, Four Stones',
            {'Short Return': 'Sandstone Low Kerb, Two Stones', 'Long Run': 'Dark Slate Tall Kerb, Six Stones'},
            {
                'Sandstone Low Kerb, Two Stones': {'finish': M('sandstone')},
                'Dark Slate Tall Kerb, Six Stones': {'finish': M('slate')},
            },
        ),
        'street_kerb': (
            'Weathered Granite Kerb, 150 mm',
            {'Short Kerb': 'Warm Sandstone Kerb, Low', 'Old Wide Granite': 'Dark Slate Wide Kerb, 300 mm'},
            {
                'Warm Sandstone Kerb, Low': {'finish': M('sandstone')},
                'Dark Slate Wide Kerb, 300 mm': {'finish': M('slate')},
            },
        ),
        'street_gully': (
            'Cast-Iron Road Grate, 300 mm',
            {'Small Alley Drain': 'Rusted Bronze Grate, Cross Slots', 'Wide Avenue Grate': 'Dark Iron Wide Grate, 440 mm'},
            {
                'Rusted Bronze Grate, Cross Slots': {'finish': M('bronzeDark'), 'second_colour': COL_TERRACOTTA},
                'Dark Iron Wide Grate, 440 mm': {'finish': M('castIron'), 'second_colour': COL_CHARCOAL},
            },
        ),
        'street_paving': (
            'Grey Granite Rows',
            {'Herringbone Brick': 'Red Clay Brick Herringbone', 'Basalt Fan Arcs': 'Dark Basalt Fan Arcs'},
            {
                'Red Clay Brick Herringbone': {'second_colour': COL_TERRACOTTA},
                'Dark Basalt Fan Arcs': {'second_colour': COL_CHARCOAL},
            },
        ),
        'street_sign': (
            'Painted Tin Board, Lightly Aged',
            {'French Enamel Plate': 'Blue & White Enamel Street Plate', 'Hanging Guild Blade': 'Aged Brass Guild Blade'},
            {
                'Blue & White Enamel Street Plate': {'finish': M('ironGallDeep'), 'second_colour': COL_NAVY},
                'Aged Brass Guild Blade': {'finish': M('brass'), 'second_colour': COL_GOLD},
            },
        ),
        'period_street_lamp': (
            'Cast-Iron Gas Post, Lit',
            {'Japanese Stone Lantern': 'Granite Stone Lantern, Warm Glow', 'Modern Steel Cobra': 'Steel Cobra Mast, Unlit'},
            {
                'Granite Stone Lantern, Warm Glow': {'finish': M('sandstone'), 'light_kelvin': 2100, 'shade_colour': COL_AMBER},
                'Steel Cobra Mast, Unlit': {'finish': M('slate'), 'light_kelvin': 5200},
            },
        ),
        'botanical_tree': (
            'Broad-Crown Oak Tree',
            {'Tuscan Cypress': 'Columnar Cypress, Tall', 'Weeping Willow': 'Weeping Willow, Drooping Canopy'},
            {
                'Columnar Cypress, Tall': {'second_colour': COL_FOREST},
                'Weeping Willow, Drooping Canopy': {'second_colour': COL_SAGE},
            },
        ),
        'sculptural_tree': (
            'Limestone-Potted Canopy Tree',
            {'Compact Atrium Tree': 'Terracotta-Potted Compact Tree', 'Unpotted Grove Tree': 'Unpotted Tall Tree'},
            {
                'Terracotta-Potted Compact Tree': {'finish': M('brick'), 'main_colour': COL_TERRACOTTA},
                'Unpotted Tall Tree': {'finish': M('walnut'), 'second_colour': COL_OCHRE},
            },
        ),
        'alpine_conifer': (
            'Snow-Dusted Spruce',
            {'Summer Fir': 'Deep Green Bare Fir', 'Tall Mountain Pine': 'Heavy-Snow Tall Spruce'},
            {
                'Deep Green Bare Fir': {'second_colour': COL_FOREST},
                'Heavy-Snow Tall Spruce': {'second_colour': COL_IVORY},
            },
        ),
        'accent_tree': (
            'Potted Evergreen Citrus',
            {'Autumn Maple': 'Crimson Maple in Stone Planter', 'Unpotted Orange Tree': 'Unpotted Citrus Tree'},
            {
                'Crimson Maple in Stone Planter': {'second_colour': COL_CRIMSON},
                'Unpotted Citrus Tree': {'second_colour': COL_EMERALD},
            },
        ),
    }
    return [
        enrich_spec(
            s, Field, palette=FINISH_OUTDOOR,
            default_preset=c10_map[s.kind][0],
            rename_existing=c10_map[s.kind][1],
            presets_map=c10_map[s.kind][2],
            is_lamp=(s.kind in ('street_lamp', 'period_street_lamp')),
        )
        for s in specs
    ]
