# SPDX-License-Identifier: GPL-3.0-or-later
"""Option tables, measured limits and sourced presets for all 25 architectural kit builders."""
from .finishes import (
    COL_AMBER, COL_CHARCOAL, COL_COBALT, COL_CRIMSON, COL_FOREST, COL_GOLD,
    COL_IVORY, COL_MAHOGANY, COL_OCHRE, COL_SAND, COL_SLATE, COL_TERRACOTTA,
    COL_VERDIGRIS, COL_WALNUT, FINISH_ARCH, M, enrich_spec,
)
from .objects import ObjectSpec

ARCH_STRUCT_HOME = 'Rooms/Arches and columns'
ARCH_ENCL_HOME = 'Rooms/Arches and columns'
ARCH_EDGE_HOME = 'Rooms/Arches and columns'
ARCH_VAULT_HOME = 'Rooms/Arches and columns'

ARCH_STONES = ('Limestone', 'Statuary Marble', 'Travertine', 'Sandstone', 'Concrete', 'Plain Brick')
ARCH_STONE_TO_JS = {
    'Limestone': 'limestone',
    'Statuary Marble': 'statuary',
    'Travertine': 'travertine',
    'Sandstone': 'sandstone',
    'Concrete': 'concrete',
    'Plain Brick': 'brickPlain',
}

ARCH_WOODS = ('Oak', 'Cypress', 'Dark Timber', 'Walnut')
ARCH_WOOD_TO_JS = {
    'Oak': 'oak',
    'Cypress': 'cypress',
    'Dark Timber': 'darkTimber',
    'Walnut': 'walnut',
}

COLUMN_ORDERS = (
    'Doric', 'Ionic', 'Corinthian', 'Tuscan', 'Papyrus Bud', 'Papyrus Bell',
    'Persian', 'Byzantine', 'Nasrid', 'Romanesque', 'Colonnette', 'Gothic',
    'Timber Post', 'Cast Iron', 'Pilotis', 'Mushroom', 'Cruciform',
)
COLUMN_ORDER_TO_JS = {
    'Doric': 'doric', 'Ionic': 'ionic', 'Corinthian': 'corinthian', 'Tuscan': 'tuscan',
    'Papyrus Bud': 'papyrus_bud', 'Papyrus Bell': 'papyrus_bell', 'Persian': 'persian',
    'Byzantine': 'byzantine', 'Nasrid': 'nasrid', 'Romanesque': 'romanesque',
    'Colonnette': 'colonnette', 'Gothic': 'gothic', 'Timber Post': 'timber',
    'Cast Iron': 'cast_iron', 'Pilotis': 'pilotis', 'Mushroom': 'mushroom', 'Cruciform': 'cruciform',
}

ARCH_PROFILES = ('Round', 'Segmental', 'Equilateral', 'Lancet', 'Drop', 'Horseshoe', 'Ogee', 'Tudor', 'Keel')
ARCH_PROFILE_TO_JS = {p: p.lower() for p in ARCH_PROFILES}

ARCADE_STYLES = ('Renaissance', 'Roman', 'Romanesque', 'Gothic', 'Nasrid', 'Ottoman', 'Persian')
ARCADE_STYLE_TO_JS = {s: s.lower() for s in ARCADE_STYLES}

ENTABLATURE_STYLES = ('Doric', 'Ionic', 'Tuscan', 'Egyptian')
ENTABLATURE_STYLE_TO_JS = {s: s.lower() for s in ENTABLATURE_STYLES}

WALL_TYPES = (
    'Ashlar Stone', 'Rammed Earth', 'Mud Brick', 'Half Timber', 'Plaster Dado',
    'Post & Plaster', 'Wood Panelled', 'Brick Pier', 'Board Concrete', 'Iron & Glass', 'Curtain Wall',
)
WALL_TYPE_TO_JS = {
    'Ashlar Stone': 'ashlar', 'Rammed Earth': 'rammed_earth', 'Mud Brick': 'mud_brick',
    'Half Timber': 'half_timber', 'Plaster Dado': 'plaster_dado', 'Post & Plaster': 'post_plaster',
    'Wood Panelled': 'panelled', 'Brick Pier': 'brick_pier', 'Board Concrete': 'board_concrete',
    'Iron & Glass': 'iron_glass', 'Curtain Wall': 'curtain_wall',
}

FLOOR_TYPES = (
    'Flagstone', 'Mosaic', 'Timber Boards', 'Tatami Mats', 'Herringbone',
    'Terrazzo', 'Raised Access', 'Packed Earth', 'Raked Gravel',
)
FLOOR_TYPE_TO_JS = {
    'Flagstone': 'flagstone', 'Mosaic': 'mosaic', 'Timber Boards': 'boards',
    'Tatami Mats': 'tatami', 'Herringbone': 'herringbone', 'Terrazzo': 'terrazzo',
    'Raised Access': 'raised_access', 'Packed Earth': 'earth', 'Raked Gravel': 'raked_gravel',
}

SCREEN_TYPES = ('Shoji Lattice', 'Fusuma Panel', 'Mashrabiya Screen')
SCREEN_TYPE_TO_JS = {
    'Shoji Lattice': 'shoji',
    'Fusuma Panel': 'fusuma',
    'Mashrabiya Screen': 'mashrabiya',
}

RAIL_STYLES = ('Classical Stone', 'Gothic Tracery', 'Wrought Iron', 'Japanese Timber', 'Glass Guard')
RAIL_STYLE_TO_JS = {
    'Classical Stone': 'classical', 'Gothic Tracery': 'gothic', 'Wrought Iron': 'iron',
    'Japanese Timber': 'japanese', 'Glass Guard': 'glass',
}

ROOF_TYPES = ('Gable', 'Lean-To', 'Hipped', 'Curved Eave', 'Flat Parapet', 'Sawtooth', 'Train Shed')
ROOF_TYPE_TO_JS = {
    'Gable': 'gable', 'Lean-To': 'lean_to', 'Hipped': 'hipped', 'Curved Eave': 'curved_eave',
    'Flat Parapet': 'flat_parapet', 'Sawtooth': 'sawtooth', 'Train Shed': 'train_shed',
}

VAULT_TYPES = ('Rib Vault', 'Barrel Vault', 'Groin Vault', 'Fan Vault')
VAULT_TYPE_TO_JS = {'Rib Vault': 'rib', 'Barrel Vault': 'barrel', 'Groin Vault': 'groin', 'Fan Vault': 'fan'}

DOME_TYPES = ('Pendentive Dome', 'Squinch Dome', 'Coffered Dome')
DOME_TYPE_TO_JS = {'Pendentive Dome': 'pendentive', 'Squinch Dome': 'squinch', 'Coffered Dome': 'coffered'}

MUQARNAS_ARCS = ('Half Niche', 'Quarter Corner', 'Full Drum')
MUQARNAS_ARC_TO_JS = {'Half Niche': 'half', 'Quarter Corner': 'quarter', 'Full Drum': 'full'}


def build_arch_specs(Field):
    """Return ObjectSpec records for all 25 architectural kit builders."""
    specs = []

    # ── Structure (10) ───────────────────────────────────────────────────────

    specs.append(ObjectSpec(
        kind='arch_column',
        label='Architectural Column',
        home=ARCH_STRUCT_HOME,
        subgroup='Columns',
        route='arch/structure/createColumn',
        factory='createColumn',
        default_preset='Greek Doric',
        fields=(
            Field('order', 'Order', 'choice', COLUMN_ORDERS, 'Doric', 'Style', 2,
                  {'Corinthian Hall': 'Corinthian', 'Cast-Iron Column': 'Cast Iron'},
                  'Select from 17 classical, gothic, timber and modern column orders'),
            Field('height', 'Height', 'm', (2.20, 6.00), 3.60, 'Size', 2,
                  {'Corinthian Hall': 4.80, 'Cast-Iron Column': 3.20},
                  'Set the total column height from plinth to abacus'),
        ),
        to_js=lambda v: {'order': COLUMN_ORDER_TO_JS[v['order']], 'height': v['height']},
        measure={'height': ('z', 1.0)},
        sources=('Vitruvius De Architectura, Stoa of Attalos, Karnak and Crystal Palace column orders',),
        group_tag='arch',
    ))

    specs.append(ObjectSpec(
        kind='arch_colonnade',
        label='Colonnade Row',
        home=ARCH_STRUCT_HOME,
        subgroup='Columns',
        route='arch/structure/createColonnade',
        factory='createColonnade',
        default_preset='Doric Four-Column',
        fields=(
            Field('order', 'Order', 'choice', COLUMN_ORDERS, 'Doric', 'Style', 2,
                  {'Ionic Stoa': 'Ionic', 'Modern Pilotis': 'Pilotis'},
                  'Select the column order'),
            Field('count', 'Columns', 'count', (2, 7), 4, 'Size', 2,
                  {'Ionic Stoa': 5, 'Modern Pilotis': 3},
                  'Set the number of columns along the row'),
            Field('height', 'Height', 'm', (2.40, 5.40), 3.60, 'Size', 2,
                  {'Ionic Stoa': 4.20, 'Modern Pilotis': 3.00},
                  'Set the column height'),
        ),
        to_js=lambda v: {'order': COLUMN_ORDER_TO_JS[v['order']], 'count': v['count'], 'height': v['height']},
        measure={'height': ('z', 1.0)},
        sources=('Vitruvian eustyle colonnade intercolumniation and Stoa of Attalos proportions',),
        group_tag='arch',
    ))

    specs.append(ObjectSpec(
        kind='arch_entablature',
        label='Classical Entablature',
        home=ARCH_STRUCT_HOME,
        subgroup='Beams & Arches',
        route='arch/structure/createEntablature',
        factory='createEntablature',
        default_preset='Doric Triglyph',
        fields=(
            Field('style', 'Style', 'choice', ENTABLATURE_STYLES, 'Doric', 'Style', 2,
                  {'Ionic Frieze': 'Ionic', 'Egyptian Cavetto': 'Egyptian'},
                  'Select Doric, Ionic, Tuscan or Egyptian cornice and frieze'),
            Field('length', 'Length', 'm', (3.00, 9.00), 6.00, 'Size', 2,
                  {'Ionic Frieze': 7.20, 'Egyptian Cavetto': 4.80},
                  'Set the entablature run length'),
            Field('diameter', 'Order Module', 'm', (0.30, 0.75), 0.50, 'Size', 2,
                  {'Ionic Frieze': 0.55, 'Egyptian Cavetto': 0.60},
                  'Scale architrave, frieze and cornice from the column diameter'),
        ),
        to_js=lambda v: {'style': ENTABLATURE_STYLE_TO_JS[v['style']], 'length': v['length'], 'diameter': v['diameter']},
        sources=('Classical Doric, Ionic, Tuscan and Egyptian entablature module ratios',),
        group_tag='arch',
    ))

    specs.append(ObjectSpec(
        kind='arch_pediment',
        label='Triangular Pediment',
        home=ARCH_STRUCT_HOME,
        subgroup='Beams & Arches',
        route='arch/structure/createPediment',
        factory='createPediment',
        default_preset='Temple Gable',
        fields=(
            Field('span', 'Span', 'm', (2.60, 8.00), 5.00, 'Size', 2,
                  {'Porch Pediment': 3.20, 'Grand Facade': 7.20},
                  'Set the horizontal pediment base span'),
            Field('depth', 'Depth', 'm', (0.30, 0.90), 0.50, 'Size', 2,
                  {'Porch Pediment': 0.38, 'Grand Facade': 0.72},
                  'Set the cornice projection depth'),
            Field('acroteria', 'Acroteria', 'bool', (False, True), True, 'Detail', 2,
                  {'Porch Pediment': False, 'Grand Facade': True},
                  'Place carved acroteria ornaments at the apex and eaves'),
        ),
        to_js=lambda v: {'span': v['span'], 'depth': v['depth'], 'acroteria': v['acroteria']},
        origin='center',
        sources=('Classical Greek temple pediment 1:9 slope and acroteria proportions',),
        group_tag='arch',
    ))

    specs.append(ObjectSpec(
        kind='arch_beam',
        label='Structural Beam',
        home=ARCH_STRUCT_HOME,
        subgroup='Beams & Arches',
        route='arch/structure/createBeam',
        factory='createBeam',
        default_preset='Oak Timber Beam',
        fields=(
            Field('kind', 'Beam Type', 'choice', ('Timber', 'Stone Lintel', 'Steel I-Beam'), 'Timber', 'Style', 2,
                  {'Stone Architrave': 'Stone Lintel', 'Rolled Steel Girder': 'Steel I-Beam'},
                  'Select chamfered timber beam, dressed stone lintel or rolled steel I-beam'),
            Field('length', 'Span Length', 'm', (1.40, 6.50), 3.00, 'Size', 2,
                  {'Stone Architrave': 2.60, 'Rolled Steel Girder': 5.00},
                  'Set the clear beam length'),
        ),
        to_js=lambda v: {
            'kind': {'Timber': 'timber', 'Stone Lintel': 'stone', 'Steel I-Beam': 'steel'}[v['kind']],
            'length': v['length'],
        },
        measure={'length': ('x', 1.0)},
        sources=('Timber, stone architrave and rolled-steel structural beam profiles',),
        group_tag='arch',
    ))

    specs.append(ObjectSpec(
        kind='arch_arch',
        label='Masonry Arch',
        home=ARCH_STRUCT_HOME,
        subgroup='Beams & Arches',
        route='arch/structure/createArch',
        factory='createArch',
        default_preset='Roman Round Arch',
        fields=(
            Field('profile', 'Arch Profile', 'choice', ARCH_PROFILES, 'Round', 'Style', 2,
                  {'Gothic Lancet': 'Lancet', 'Moorish Horseshoe': 'Horseshoe'},
                  'Select from 9 historical arch curves'),
            Field('span', 'Clear Span', 'm', (1.10, 4.00), 2.00, 'Size', 2,
                  {'Gothic Lancet': 1.60, 'Moorish Horseshoe': 2.40},
                  'Set the opening clear span between jambs'),
            Field('jamb', 'Springing Height', 'm', (0.80, 2.80), 1.60, 'Size', 2,
                  {'Gothic Lancet': 2.00, 'Moorish Horseshoe': 1.80},
                  'Set the height from floor to arch impost'),
            Field('material', 'Stone', 'choice', ARCH_STONES, 'Limestone', 'Finish', 2,
                  {'Gothic Lancet': 'Sandstone', 'Moorish Horseshoe': 'Travertine'},
                  'Select dressed stone or brick masonry'),
        ),
        to_js=lambda v: {
            'profile': ARCH_PROFILE_TO_JS[v['profile']],
            'span': v['span'],
            'jamb': v['jamb'],
            'material': ARCH_STONE_TO_JS[v['material']],
        },
        origin='center',
        sources=('Classical, Gothic, Tudor and Islamic voussoir arch geometry',),
        group_tag='arch',
    ))

    specs.append(ObjectSpec(
        kind='arch_arcade',
        label='Multi-Bay Arcade',
        home=ARCH_STRUCT_HOME,
        subgroup='Beams & Arches',
        route='arch/structure/createArcade',
        factory='createArcade',
        default_preset='Renaissance Three-Bay',
        fields=(
            Field('style', 'Style', 'choice', ARCADE_STYLES, 'Renaissance', 'Style', 2,
                  {'Roman Pier Arcade': 'Roman', 'Nasrid Courtyard': 'Nasrid'},
                  'Select from 7 historical arcade traditions'),
            Field('bays', 'Bays', 'count', (2, 5), 3, 'Size', 2,
                  {'Roman Pier Arcade': 3, 'Nasrid Courtyard': 4},
                  'Set the number of arched bays'),
            Field('pitch', 'Bay Pitch', 'm', (1.80, 3.60), 2.40, 'Size', 2,
                  {'Roman Pier Arcade': 3.00, 'Nasrid Courtyard': 2.00},
                  'Set center-to-center bay width'),
        ),
        to_js=lambda v: {'style': ARCADE_STYLE_TO_JS[v['style']], 'bays': v['bays'], 'pitch': v['pitch']},
        sources=('Renaissance, Roman, Gothic, Nasrid (Alhambra), Ottoman and Persian arcade proportions',),
        group_tag='arch',
    ))

    specs.append(ObjectSpec(
        kind='arch_truss',
        label='Timber Roof Truss',
        home=ARCH_STRUCT_HOME,
        subgroup='Roof Structure',
        route='arch/structure/createTruss',
        factory='createTruss',
        default_preset='King-Post Truss',
        fields=(
            Field('type', 'Truss Type', 'choice', ('King Post', 'Hammerbeam'), 'King Post', 'Style', 2,
                  {'Great Hall Hammerbeam': 'Hammerbeam', 'Short King Post': 'King Post'},
                  'Select traditional king-post or carved gothic hammerbeam truss'),
            Field('span', 'Clear Span', 'm', (3.60, 9.00), 6.00, 'Size', 2,
                  {'Great Hall Hammerbeam': 7.50, 'Short King Post': 4.40},
                  'Set the roof truss span across the hall'),
            Field('size', 'Timber Scantling', 'm', (0.14, 0.30), 0.20, 'Size', 2,
                  {'Great Hall Hammerbeam': 0.24, 'Short King Post': 0.16},
                  'Set the main tie-beam and rafter section thickness'),
        ),
        to_js=lambda v: {
            'type': 'king_post' if v['type'] == 'King Post' else 'hammerbeam',
            'span': v['span'],
            'size': v['size'],
        },
        origin='center',
        sources=('English medieval king-post and hammerbeam timber roof framing',),
        group_tag='arch',
    ))

    specs.append(ObjectSpec(
        kind='arch_joist_ceiling',
        label='Timber Joist Ceiling',
        home=ARCH_STRUCT_HOME,
        subgroup='Roof Structure',
        route='arch/structure/createJoistCeiling',
        factory='createJoistCeiling',
        default_preset='Beamed Floor Deck',
        fields=(
            Field('width', 'Width', 'm', (2.60, 7.50), 5.00, 'Size', 2,
                  {'Small Study Bay': 3.20, 'Cutaway Section': 6.00},
                  'Set the ceiling bay width'),
            Field('depth', 'Depth', 'm', (2.40, 6.00), 4.00, 'Size', 2,
                  {'Small Study Bay': 3.00, 'Cutaway Section': 4.60},
                  'Set the ceiling bay depth'),
            Field('boards', 'Deck Boards', 'bool', (False, True), True, 'Detail', 2,
                  {'Small Study Bay': True, 'Cutaway Section': False},
                  'Lay tongue-and-groove floorboards over the joists'),
        ),
        to_js=lambda v: {'width': v['width'], 'depth': v['depth'], 'boards': v['boards']},
        sources=('Traditional European heavy-timber binder beam and joist floor framing',),
        group_tag='arch',
    ))

    specs.append(ObjectSpec(
        kind='arch_flat_slab',
        label='Flat / Coffered Slab',
        home=ARCH_STRUCT_HOME,
        subgroup='Roof Structure',
        route='arch/structure/createFlatSlab',
        factory='createFlatSlab',
        default_preset='Concrete Flat Slab',
        fields=(
            Field('width', 'Width', 'm', (2.60, 7.50), 5.00, 'Size', 2,
                  {'Coffered Ceiling': 5.40, 'Narrow Corridor': 3.00},
                  'Set the slab width'),
            Field('depth', 'Depth', 'm', (2.40, 6.00), 4.00, 'Size', 2,
                  {'Coffered Ceiling': 4.50, 'Narrow Corridor': 2.80},
                  'Set the slab depth'),
            Field('coffers', 'Coffer Module', 'm', (0.0, 1.50), 0.0, 'Detail', 2,
                  {'Coffered Ceiling': 0.90, 'Narrow Corridor': 0.0},
                  'Set coffer rib spacing (0 for solid flat slab)'),
        ),
        to_js=lambda v: {'width': v['width'], 'depth': v['depth'], 'coffers': v['coffers']},
        measure={'width': ('x', 1.0), 'depth': ('y', 1.0)},
        allow_joinery=(('ribs', 'slab'),),
        sources=('Modernist flat concrete slab and waffle-coffered ceiling construction',),
        group_tag='arch',
    ))

    # ── Enclosures (3) ───────────────────────────────────────────────────────

    specs.append(ObjectSpec(
        kind='arch_wall_bay',
        label='Architectural Wall Bay',
        home=ARCH_ENCL_HOME,
        subgroup='Walls',
        route='arch/enclosure/createWallBay',
        factory='createWallBay',
        default_preset='Ashlar Masonry',
        fields=(
            Field('type', 'Wall Construction', 'choice', WALL_TYPES, 'Ashlar Stone', 'Style', 2,
                  {'Half-Timber Bay': 'Half Timber', 'Iron & Glass Bay': 'Iron & Glass'},
                  'Select from 11 historical wall systems from ashlar and mud brick to curtain wall'),
            Field('width', 'Width', 'm', (2.00, 6.00), 3.60, 'Size', 2,
                  {'Half-Timber Bay': 4.00, 'Iron & Glass Bay': 4.80},
                  'Set the wall bay span'),
            Field('height', 'Height', 'm', (2.20, 4.80), 3.00, 'Size', 2,
                  {'Half-Timber Bay': 3.20, 'Iron & Glass Bay': 3.80},
                  'Set the wall bay height'),
        ),
        to_js=lambda v: {'type': WALL_TYPE_TO_JS[v['type']], 'width': v['width'], 'height': v['height']},
        sources=('Historical masonry, timber-frame, brick-pier, Barbican concrete and curtain-wall systems',),
        group_tag='arch',
    ))

    specs.append(ObjectSpec(
        kind='arch_screen_bay',
        label='Sliding / Lattice Screen',
        home=ARCH_ENCL_HOME,
        subgroup='Screens',
        route='arch/enclosure/createScreenBay',
        factory='createScreenBay',
        default_preset='Shoji Screen Bay',
        fields=(
            Field('type', 'Screen Type', 'choice', SCREEN_TYPES, 'Shoji Lattice', 'Style', 2,
                  {'Fusuma Painted Door': 'Fusuma Panel', 'Mashrabiya Lattice': 'Mashrabiya Screen'},
                  'Select Japanese shoji, opaque fusuma or turned-wood mashrabiya'),
            Field('open', 'Slide Open', '%', (0.0, 90.0), 0.0, 'Pose', 2,
                  {'Fusuma Painted Door': 45.0, 'Mashrabiya Lattice': 0.0},
                  'Slide shoji or fusuma panels open in their track'),
        ),
        to_js=lambda v: {'type': SCREEN_TYPE_TO_JS[v['type']], 'open': round(v['open'] / 100.0, 4)},
        sources=('JAANUS kyoma/kamoi Japanese washitsu shoji & fusuma and Islamic mashrabiya screens',),
        group_tag='arch',
    ))

    specs.append(ObjectSpec(
        kind='arch_floor_bay',
        label='Architectural Floor Bay',
        home=ARCH_ENCL_HOME,
        subgroup='Floors',
        route='arch/enclosure/createFloorBay',
        factory='createFloorBay',
        default_preset='Stone Flagstone',
        fields=(
            Field('type', 'Floor Type', 'choice', FLOOR_TYPES, 'Flagstone', 'Style', 2,
                  {'Tatami Washitsu': 'Tatami Mats', 'Herringbone Oak': 'Herringbone'},
                  'Select from 9 historical floor surfaces'),
            Field('width', 'Width', 'm', (2.00, 6.00), 3.60, 'Size', 2,
                  {'Tatami Washitsu': 3.64, 'Herringbone Oak': 4.40},
                  'Set the floor bay width'),
            Field('depth', 'Depth', 'm', (2.00, 6.00), 3.60, 'Size', 2,
                  {'Tatami Washitsu': 3.64, 'Herringbone Oak': 3.80},
                  'Set the floor bay depth'),
        ),
        to_js=lambda v: {'type': FLOOR_TYPE_TO_JS[v['type']], 'width': v['width'], 'depth': v['depth']},
        origin='center',
        sources=('Stone flagstone, Roman mosaic, tatami mat modules, herringbone oak and terrazzo floors',),
        group_tag='arch',
    ))

    # ── Edges, Stairs, Roofs & Walks (9) ─────────────────────────────────────

    specs.append(ObjectSpec(
        kind='arch_stylobate',
        label='Stepped Temple Stylobate',
        home=ARCH_EDGE_HOME,
        subgroup='Steps & Platforms',
        route='arch/edges/createStylobate',
        factory='createStylobate',
        default_preset='Three-Step Crepidoma',
        fields=(
            Field('width', 'Top Width', 'm', (3.00, 9.00), 6.00, 'Size', 2,
                  {'Small Shrine': 3.80, 'Front-Flight Podium': 7.50},
                  'Set the top platform width'),
            Field('depth', 'Top Depth', 'm', (1.80, 5.50), 3.00, 'Size', 2,
                  {'Small Shrine': 2.20, 'Front-Flight Podium': 4.00},
                  'Set the top platform depth'),
            Field('steps', 'Steps', 'count', (1, 5), 3, 'Detail', 2,
                  {'Small Shrine': 2, 'Front-Flight Podium': 4},
                  'Set the number of stepped crepidoma tiers'),
            Field('material', 'Stone', 'choice', ARCH_STONES, 'Limestone', 'Finish', 2,
                  {'Small Shrine': 'Statuary Marble', 'Front-Flight Podium': 'Travertine'},
                  'Select the platform masonry stone'),
        ),
        to_js=lambda v: {
            'width': v['width'], 'depth': v['depth'], 'steps': v['steps'],
            'material': ARCH_STONE_TO_JS[v['material']],
        },
        sources=('Classical Greek temple three-step crepidoma and stylobate stereotomy',),
        group_tag='arch',
    ))

    specs.append(ObjectSpec(
        kind='arch_dais',
        label='Raised Timber Dais',
        home=ARCH_EDGE_HOME,
        subgroup='Steps & Platforms',
        route='arch/edges/createDais',
        factory='createDais',
        default_preset='Lecture Platform',
        fields=(
            Field('width', 'Width', 'm', (1.50, 6.00), 3.00, 'Size', 2,
                  {'Speaker Podium': 1.80, 'Wide Stage': 4.80},
                  'Set the dais platform width'),
            Field('depth', 'Depth', 'm', (1.00, 3.60), 1.80, 'Size', 2,
                  {'Speaker Podium': 1.20, 'Wide Stage': 2.80},
                  'Set the dais platform depth'),
            Field('height', 'Height', 'm', (0.12, 0.42), 0.18, 'Size', 2,
                  {'Speaker Podium': 0.24, 'Wide Stage': 0.32},
                  'Set the raised deck height'),
            Field('material', 'Timber', 'choice', ARCH_WOODS, 'Oak', 'Finish', 2,
                  {'Speaker Podium': 'Walnut', 'Wide Stage': 'Dark Timber'},
                  'Select the dais timber finish'),
        ),
        to_js=lambda v: {
            'width': v['width'], 'depth': v['depth'], 'height': v['height'],
            'material': ARCH_WOOD_TO_JS[v['material']],
        },
        measure={'width': ('x', 1.0), 'depth': ('y', 1.0), 'height': ('z', 1.0)},
        sources=('Lecture hall and throne-room nosing-trimmed raised timber dais proportions',),
        group_tag='arch',
    ))

    specs.append(ObjectSpec(
        kind='arch_stair',
        label='Architectural Stair Flight',
        home=ARCH_EDGE_HOME,
        subgroup='Steps & Platforms',
        route='arch/edges/createStair',
        factory='createStair',
        default_preset='Straight Limestone Flight',
        fields=(
            Field('type', 'Flight Layout', 'choice', ('Straight Flight', 'Quarter Winder'), 'Straight Flight', 'Style', 2,
                  {'Stone Winder': 'Quarter Winder', 'Grand Straight': 'Straight Flight'},
                  'Select straight flight or quarter-turn winder stair'),
            Field('width', 'Width', 'm', (0.85, 2.20), 1.10, 'Size', 2,
                  {'Stone Winder': 1.00, 'Grand Straight': 1.80},
                  'Set the clear tread width'),
            Field('height', 'Total Rise', 'm', (1.10, 3.00), 1.60, 'Size', 2,
                  {'Stone Winder': 1.90, 'Grand Straight': 2.40},
                  'Set the vertical rise from floor to landing'),
            Field('material', 'Material', 'choice', ARCH_STONES, 'Limestone', 'Finish', 2,
                  {'Stone Winder': 'Sandstone', 'Grand Straight': 'Statuary Marble'},
                  'Select the stair masonry stone'),
        ),
        to_js=lambda v: {
            'type': 'straight' if v['type'] == 'Straight Flight' else 'winder',
            'width': v['width'],
            'height': v['height'],
            'material': ARCH_STONE_TO_JS[v['material']],
        },
        measure={'height': ('z', 1.0)},
        sources=('Blondel stair rise-going formula (2R + G) for straight and winder flights',),
        group_tag='arch',
    ))

    specs.append(ObjectSpec(
        kind='arch_balustrade',
        label='Balustrade / Guardrail',
        home=ARCH_EDGE_HOME,
        subgroup='Balustrades',
        route='arch/edges/createBalustrade',
        factory='createBalustrade',
        default_preset='Classical Stone Balustrade',
        fields=(
            Field('style', 'Style', 'choice', RAIL_STYLES, 'Classical Stone', 'Style', 2,
                  {'Wrought-Iron Rail': 'Wrought Iron', 'Japanese Timber': 'Japanese Timber'},
                  'Select classical stone, gothic tracery, wrought iron, Japanese timber or glass'),
            Field('length', 'Length', 'm', (1.20, 5.40), 2.40, 'Size', 2,
                  {'Wrought-Iron Rail': 3.20, 'Japanese Timber': 2.80},
                  'Set the balustrade run length'),
            Field('height', 'Rail Height', 'm', (0.78, 1.15), 0.92, 'Size', 2,
                  {'Wrought-Iron Rail': 1.00, 'Japanese Timber': 0.85},
                  'Set the handrail top height'),
        ),
        to_js=lambda v: {'style': RAIL_STYLE_TO_JS[v['style']], 'length': v['length'], 'height': v['height']},
        measure={'length': ('x', 1.0), 'height': ('z', 1.0)},
        sources=('Classical stone baluster, Gothic quatrefoil, ironwork and Japanese engawa guardrails',),
        group_tag='arch',
    ))

    specs.append(ObjectSpec(
        kind='arch_roof',
        label='Architectural Roof',
        home=ARCH_EDGE_HOME,
        subgroup='Roofs',
        route='arch/edges/createRoof',
        factory='createRoof',
        default_preset='Tiled Gable Roof',
        fields=(
            Field('type', 'Roof Form', 'choice', ROOF_TYPES, 'Gable', 'Style', 2,
                  {'East-Asian Curved Eave': 'Curved Eave', 'Factory Sawtooth': 'Sawtooth'},
                  'Select from 7 architectural roof types'),
            Field('width', 'Width', 'm', (4.60, 8.40), 5.00, 'Size', 2,
                  {'East-Asian Curved Eave': 5.60, 'Factory Sawtooth': 6.40},
                  'Set the roof ridge width'),
            Field('depth', 'Depth', 'm', (2.60, 4.40), 4.00, 'Size', 2,
                  {'East-Asian Curved Eave': 4.20, 'Factory Sawtooth': 4.40},
                  'Set the roof eaves span'),
        ),
        to_js=lambda v: {'type': ROOF_TYPE_TO_JS[v['type']], 'width': v['width'], 'depth': v['depth']},
        origin='center',
        sources=('Gable, hipped, Siheyuan curved-eave, industrial sawtooth and St Pancras train-shed roofs',),
        group_tag='arch',
    ))

    specs.append(ObjectSpec(
        kind='arch_portico',
        label='Columned Portico',
        home=ARCH_EDGE_HOME,
        subgroup='Porches & Walks',
        route='arch/edges/createPortico',
        factory='createPortico',
        default_preset='Ionic Tetrastyle Portico',
        fields=(
            Field('order', 'Order', 'choice', ('Ionic', 'Doric', 'Corinthian', 'Tuscan'), 'Ionic', 'Style', 2,
                  {'Doric Hexastyle': 'Doric', 'Tuscan Porch': 'Tuscan'},
                  'Select the classical portico order'),
            Field('columns', 'Columns', 'count', (2, 6), 4, 'Size', 2,
                  {'Doric Hexastyle': 6, 'Tuscan Porch': 2},
                  'Set the number of front portico columns'),
            Field('column_height', 'Column Height', 'm', (2.60, 4.60), 3.20, 'Size', 2,
                  {'Doric Hexastyle': 3.80, 'Tuscan Porch': 2.80},
                  'Set the portico column height'),
            Field('pediment', 'Pediment Gable', 'bool', (False, True), True, 'Detail', 2,
                  {'Doric Hexastyle': True, 'Tuscan Porch': False},
                  'Crown the entablature with a triangular pediment'),
        ),
        to_js=lambda v: {
            'order': v['order'].lower(),
            'columns': v['columns'],
            'columnHeight': v['column_height'],
            'pediment': v['pediment'],
        },
        sources=('Classical tetrastyle and hexastyle temple portico with stylobate and pediment',),
        group_tag='arch',
    ))

    specs.append(ObjectSpec(
        kind='arch_covered_walk',
        label='Cloister / Loggia Walk',
        home=ARCH_EDGE_HOME,
        subgroup='Porches & Walks',
        route='arch/edges/createCoveredWalk',
        factory='createCoveredWalk',
        default_preset='Monastic Cloister',
        fields=(
            Field('style', 'Style', 'choice', ('Cloister', 'Renaissance Loggia'), 'Cloister', 'Style', 2,
                  {'Renaissance Loggia': 'Renaissance Loggia', 'Four-Bay Cloister': 'Cloister'},
                  'Select medieval dwarf-wall cloister or open Renaissance loggia'),
            Field('bays', 'Bays', 'count', (2, 5), 3, 'Size', 2,
                  {'Renaissance Loggia': 3, 'Four-Bay Cloister': 4},
                  'Set the number of covered walk bays'),
        ),
        to_js=lambda v: {'style': 'cloister' if v['style'] == 'Cloister' else 'loggia', 'bays': v['bays']},
        sources=('Fontenay Abbey monastic cloister and Florentine Renaissance loggia proportions',),
        group_tag='arch',
    ))

    specs.append(ObjectSpec(
        kind='arch_pergola',
        label='Garden Pergola',
        home=ARCH_EDGE_HOME,
        subgroup='Porches & Walks',
        route='arch/edges/createPergola',
        factory='createPergola',
        default_preset='Stone-Pier Pergola',
        fields=(
            Field('bays', 'Bays', 'count', (2, 5), 3, 'Size', 2,
                  {'Timber Arbor': 2, 'Long Walk': 5},
                  'Set the number of pergola structural bays'),
            Field('depth', 'Span Width', 'm', (1.40, 3.20), 2.00, 'Size', 2,
                  {'Timber Arbor': 1.60, 'Long Walk': 2.60},
                  'Set the clear walkway span'),
            Field('height', 'Clear Height', 'm', (2.10, 3.20), 2.50, 'Size', 2,
                  {'Timber Arbor': 2.30, 'Long Walk': 2.80},
                  'Set the height to the longitudinal beams'),
            Field('post', 'Post Type', 'choice', ('Stone Piers', 'Timber Posts'), 'Stone Piers', 'Style', 2,
                  {'Timber Arbor': 'Timber Posts', 'Long Walk': 'Stone Piers'},
                  'Choose dressed limestone piers or square timber posts'),
        ),
        to_js=lambda v: {
            'bays': v['bays'], 'depth': v['depth'], 'height': v['height'],
            'post': 'stone' if v['post'] == 'Stone Piers' else 'timber',
        },
        sources=('Mediterranean stone-pier and oak-rafter garden pergola framing',),
        group_tag='arch',
    ))

    specs.append(ObjectSpec(
        kind='arch_engawa',
        label='Japanese Engawa Veranda',
        home=ARCH_EDGE_HOME,
        subgroup='Porches & Walks',
        route='arch/edges/createEngawa',
        factory='createEngawa',
        default_preset='Cypress Veranda',
        fields=(
            Field('width', 'Length', 'm', (2.40, 6.00), 3.64, 'Size', 2,
                  {'Tea-House Porch': 2.73, 'Long Corridor': 5.46},
                  'Set the engawa veranda run length'),
            Field('depth', 'Deck Depth', 'm', (0.70, 1.50), 0.91, 'Size', 2,
                  {'Tea-House Porch': 0.85, 'Long Corridor': 1.20},
                  'Set the cypress floorboard projection'),
            Field('eaves', 'Projecting Eaves', 'bool', (False, True), True, 'Detail', 2,
                  {'Tea-House Porch': True, 'Long Corridor': False},
                  'Include overhanging eaves rafters and fascia'),
        ),
        to_js=lambda v: {'width': v['width'], 'depth': v['depth'], 'eaves': v['eaves']},
        sources=('Traditional Japanese ken-module hinoki cypress engawa veranda proportions',),
        group_tag='arch',
    ))

    # ── Vaults & Domes (3) ───────────────────────────────────────────────────

    specs.append(ObjectSpec(
        kind='arch_vault',
        label='Masonry Vault Bay',
        home=ARCH_VAULT_HOME,
        subgroup='Vaults',
        route='arch/vaults/createVault',
        factory='createVault',
        default_preset='Gothic Rib Vault',
        fields=(
            Field('type', 'Vault Type', 'choice', VAULT_TYPES, 'Rib Vault', 'Style', 2,
                  {'Roman Barrel': 'Barrel Vault', 'Tudor Fan Vault': 'Fan Vault'},
                  'Select Gothic rib, Roman barrel, groin or Tudor fan vault'),
            Field('width', 'Width', 'm', (2.60, 6.00), 4.00, 'Size', 2,
                  {'Roman Barrel': 3.60, 'Tudor Fan Vault': 4.80},
                  'Set the vault bay width'),
            Field('depth', 'Depth', 'm', (2.40, 5.40), 3.60, 'Size', 2,
                  {'Roman Barrel': 4.20, 'Tudor Fan Vault': 4.80},
                  'Set the vault bay depth'),
        ),
        to_js=lambda v: {'type': VAULT_TYPE_TO_JS[v['type']], 'width': v['width'], 'depth': v['depth']},
        origin='center',
        sources=('Amiens rib vault, Roman barrel/groin vault and English fan vault stereotomy',),
        group_tag='arch',
    ))

    specs.append(ObjectSpec(
        kind='arch_dome',
        label='Architectural Dome Bay',
        home=ARCH_VAULT_HOME,
        subgroup='Domes',
        route='arch/vaults/createDome',
        factory='createDome',
        default_preset='Byzantine Pendentive',
        fields=(
            Field('type', 'Dome System', 'choice', DOME_TYPES, 'Pendentive Dome', 'Style', 2,
                  {'Pantheon Coffered': 'Coffered Dome', 'Persian Squinch': 'Squinch Dome'},
                  'Select Byzantine pendentive, Persian squinch or Roman coffered dome'),
            Field('side', 'Bay Side', 'm', (2.80, 6.40), 4.00, 'Size', 2,
                  {'Pantheon Coffered': 5.00, 'Persian Squinch': 4.20},
                  'Set the square bay side supporting the dome'),
        ),
        to_js=lambda v: {'type': DOME_TYPE_TO_JS[v['type']], 'side': v['side']},
        origin='center',
        sources=('Hagia Sophia pendentive, Pantheon coffered and Suleymaniye/Persian squinch domes',),
        group_tag='arch',
    ))

    specs.append(ObjectSpec(
        kind='arch_muqarnas',
        label='Muqarnas Honeycomb Vault',
        home=ARCH_VAULT_HOME,
        subgroup='Vaults',
        route='arch/vaults/createMuqarnas',
        factory='createMuqarnas',
        default_preset='Half-Niche Portal',
        fields=(
            Field('width', 'Span Width', 'm', (1.40, 4.00), 2.40, 'Size', 2,
                  {'Corner Squinch': 1.80, 'Grand Iwan': 3.40},
                  'Set the muqarnas opening width'),
            Field('tiers', 'Corbel Tiers', 'count', (3, 7), 5, 'Detail', 2,
                  {'Corner Squinch': 4, 'Grand Iwan': 6},
                  'Set the number of ascending stalactite corbel tiers'),
            Field('arc', 'Plan Arc', 'choice', MUQARNAS_ARCS, 'Half Niche', 'Style', 2,
                  {'Corner Squinch': 'Quarter Corner', 'Grand Iwan': 'Half Niche'},
                  'Choose half-portal niche, quarter corner or full dome drum'),
        ),
        to_js=lambda v: {'width': v['width'], 'tiers': v['tiers'], 'arc': MUQARNAS_ARC_TO_JS[v['arc']]},
        sources=('Alhambra and Iranian iwan tiered muqarnas honeycomb vaulting',),
        group_tag='arch',
    ))

    c10_map = {
        'arch_column': (
            'Limestone Doric Column',
            {'Corinthian Hall': 'White Marble Corinthian', 'Cast-Iron Column': 'Black Cast-Iron Column'},
            {
                'White Marble Corinthian': {'finish': M('marble'), 'second_colour': COL_GOLD},
                'Black Cast-Iron Column': {'finish': M('castIron'), 'second_colour': COL_GOLD},
            },
        ),
        'arch_colonnade': (
            'Limestone Doric, Four Columns',
            {'Ionic Stoa': 'Marble Ionic, Five Columns', 'Modern Pilotis': 'Dark Slate Pilotis, Three Columns'},
            {
                'Marble Ionic, Five Columns': {'finish': M('marble'), 'main_colour': COL_IVORY},
                'Dark Slate Pilotis, Three Columns': {'finish': M('slate'), 'second_colour': COL_CHARCOAL},
            },
        ),
        'arch_entablature': (
            'Limestone Doric Triglyph',
            {'Ionic Frieze': 'Marble Ionic Frieze', 'Egyptian Cavetto': 'Warm Sandstone Cavetto'},
            {
                'Marble Ionic Frieze': {'finish': M('marble'), 'main_colour': COL_IVORY},
                'Warm Sandstone Cavetto': {'finish': M('sandstone'), 'main_colour': COL_OCHRE},
            },
        ),
        'arch_pediment': (
            'Limestone Pediment With Acroteria',
            {'Porch Pediment': 'Warm Sandstone, Plain Apex', 'Grand Facade': 'White Marble, Wide Gable'},
            {
                'Warm Sandstone, Plain Apex': {'finish': M('sandstone'), 'main_colour': COL_SAND},
                'White Marble, Wide Gable': {'finish': M('marble'), 'main_colour': COL_IVORY},
            },
        ),
        'arch_beam': (
            'Oak Timber Beam',
            {'Stone Architrave': 'Sandstone Lintel', 'Rolled Steel Girder': 'Blackened Iron I-Beam'},
            {
                'Sandstone Lintel': {'finish': M('sandstone')},
                'Blackened Iron I-Beam': {'finish': M('castIron'), 'main_colour': COL_CHARCOAL},
            },
        ),
        'arch_arch': (
            'Limestone Round Arch',
            {'Gothic Lancet': 'Sandstone Lancet Arch', 'Moorish Horseshoe': 'Terracotta & Marble Horseshoe'},
            {
                'Sandstone Lancet Arch': {'finish': M('sandstone')},
                'Terracotta & Marble Horseshoe': {'finish': M('brick'), 'second_colour': COL_IVORY},
            },
        ),
        'arch_arcade': (
            'Renaissance Three-Bay Arcade',
            {'Roman Pier Arcade': 'Warm Sandstone Roman Piers', 'Nasrid Courtyard': 'Ivory Marble Four-Bay Nasrid'},
            {
                'Warm Sandstone Roman Piers': {'finish': M('sandstone'), 'main_colour': COL_SAND},
                'Ivory Marble Four-Bay Nasrid': {'finish': M('marble'), 'second_colour': COL_TERRACOTTA},
            },
        ),
        'arch_truss': (
            'Oak King-Post Truss',
            {'Great Hall Hammerbeam': 'Dark Walnut Hammerbeam', 'Short King Post': 'Charred Timber King Post'},
            {
                'Dark Walnut Hammerbeam': {'finish': M('walnut')},
                'Charred Timber King Post': {'finish': M('castIron'), 'main_colour': COL_WALNUT},
            },
        ),
        'arch_joist_ceiling': (
            'Oak Joists With Deck Boards',
            {'Small Study Bay': 'Dark Walnut Joists, Compact', 'Cutaway Section': 'Exposed Oak Joists, No Boards'},
            {
                'Dark Walnut Joists, Compact': {'finish': M('walnut')},
                'Exposed Oak Joists, No Boards': {'finish': M('oak'), 'main_colour': COL_AMBER},
            },
        ),
        'arch_flat_slab': (
            'Plain Concrete Flat Slab',
            {'Coffered Ceiling': 'Marble Coffered Ceiling', 'Narrow Corridor': 'Dark Slate Narrow Slab'},
            {
                'Marble Coffered Ceiling': {'finish': M('marble'), 'main_colour': COL_IVORY},
                'Dark Slate Narrow Slab': {'finish': M('slate'), 'main_colour': COL_SLATE},
            },
        ),
        'arch_wall_bay': (
            'Ashlar Masonry Wall Bay',
            {'Half-Timber Bay': 'Plaster & Dark Oak Half-Timber', 'Iron & Glass Bay': 'Cast-Iron & Glass Bay'},
            {
                'Plaster & Dark Oak Half-Timber': {'finish': M('plaster'), 'second_colour': COL_WALNUT},
                'Cast-Iron & Glass Bay': {'finish': M('castIron'), 'second_colour': COL_VERDIGRIS},
            },
        ),
        'arch_screen_bay': (
            'Cypress Shoji Screen, Closed',
            {'Fusuma Painted Door': 'Dark Walnut Fusuma, Half Open', 'Mashrabiya Lattice': 'Mahogany Mashrabiya Lattice'},
            {
                'Dark Walnut Fusuma, Half Open': {'finish': M('walnut'), 'second_colour': COL_GOLD},
                'Mahogany Mashrabiya Lattice': {'finish': M('oak'), 'main_colour': COL_MAHOGANY},
            },
        ),
        'arch_floor_bay': (
            'Grey Stone Flagstone Bay',
            {'Tatami Washitsu': 'Woven Tatami Mat Bay', 'Herringbone Oak': 'Warm Walnut Herringbone'},
            {
                'Woven Tatami Mat Bay': {'second_colour': COL_FOREST},
                'Warm Walnut Herringbone': {'finish': M('walnut')},
            },
        ),
        'arch_stylobate': (
            'Limestone Three-Step Platform',
            {'Small Shrine': 'White Marble, Two Steps', 'Front-Flight Podium': 'Warm Sandstone, Four Steps'},
            {
                'White Marble, Two Steps': {'finish': M('marble')},
                'Warm Sandstone, Four Steps': {'finish': M('sandstone')},
            },
        ),
        'arch_dais': (
            'Oak Raised Dais',
            {'Speaker Podium': 'Dark Walnut Dais, Compact', 'Wide Stage': 'Reddish Timber Dais, Wide'},
            {
                'Dark Walnut Dais, Compact': {'finish': M('walnut')},
                'Reddish Timber Dais, Wide': {'finish': M('oak'), 'main_colour': COL_MAHOGANY},
            },
        ),
        'arch_stair': (
            'Limestone Straight Stair',
            {'Stone Winder': 'Sandstone Quarter Winder', 'Grand Straight': 'White Marble Wide Flight'},
            {
                'Sandstone Quarter Winder': {'finish': M('sandstone')},
                'White Marble Wide Flight': {'finish': M('marble')},
            },
        ),
        'arch_balustrade': (
            'Limestone Classical Balustrade',
            {'Wrought-Iron Rail': 'Black Cast-Iron Rail, Long', 'Japanese Timber': 'Dark Walnut Timber Rail'},
            {
                'Black Cast-Iron Rail, Long': {'finish': M('castIron'), 'second_colour': COL_GOLD},
                'Dark Walnut Timber Rail': {'finish': M('walnut')},
            },
        ),
        'arch_roof': (
            'Clay-Tiled Gable Roof',
            {'East-Asian Curved Eave': 'Dark Slate Curved Eave', 'Factory Sawtooth': 'Aged Copper Sawtooth Roof'},
            {
                'Dark Slate Curved Eave': {'finish': M('slate'), 'second_colour': COL_CRIMSON},
                'Aged Copper Sawtooth Roof': {'finish': M('copper'), 'main_colour': COL_VERDIGRIS},
            },
        ),
        'arch_portico': (
            'Limestone Ionic, Four Columns',
            {'Doric Hexastyle': 'Marble Doric, Six Columns', 'Tuscan Porch': 'Sandstone Tuscan, Flat Cornice'},
            {
                'Marble Doric, Six Columns': {'finish': M('marble')},
                'Sandstone Tuscan, Flat Cornice': {'finish': M('sandstone')},
            },
        ),
        'arch_covered_walk': (
            'Limestone Arcade, Three Bays',
            {'Renaissance Loggia': 'Marble Open Loggia, Three Bays', 'Four-Bay Cloister': 'Warm Sandstone, Four Bays'},
            {
                'Marble Open Loggia, Three Bays': {'finish': M('marble')},
                'Warm Sandstone, Four Bays': {'finish': M('sandstone')},
            },
        ),
        'arch_pergola': (
            'Stone Piers & Oak Rafters',
            {'Timber Arbor': 'Dark Walnut Timber Pergola', 'Long Walk': 'White Marble Piers, Five Bays'},
            {
                'Dark Walnut Timber Pergola': {'finish': M('walnut')},
                'White Marble Piers, Five Bays': {'finish': M('marble'), 'second_colour': COL_WALNUT},
            },
        ),
        'arch_engawa': (
            'Cypress Engawa With Eaves',
            {'Tea-House Porch': 'Dark Walnut Short Engawa', 'Long Corridor': 'Warm Oak Open-Deck Engawa'},
            {
                'Dark Walnut Short Engawa': {'finish': M('walnut')},
                'Warm Oak Open-Deck Engawa': {'finish': M('oak')},
            },
        ),
        'arch_vault': (
            'Limestone Rib Vault',
            {'Roman Barrel': 'Clay Brick Barrel Vault', 'Tudor Fan Vault': 'Pale Marble Fan Vault'},
            {
                'Clay Brick Barrel Vault': {'finish': M('brick')},
                'Pale Marble Fan Vault': {'finish': M('marble'), 'second_colour': COL_GOLD},
            },
        ),
        'arch_dome': (
            'Limestone Pendentive Dome',
            {'Pantheon Coffered': 'White Marble Coffered Dome', 'Persian Squinch': 'Glazed Cobalt Squinch Dome'},
            {
                'White Marble Coffered Dome': {'finish': M('marble')},
                'Glazed Cobalt Squinch Dome': {'finish': M('plaster'), 'main_colour': COL_COBALT, 'second_colour': COL_GOLD},
            },
        ),
        'arch_muqarnas': (
            'Plaster Muqarnas, Five Tiers',
            {'Corner Squinch': 'Gilded Quarter Squinch, Four Tiers', 'Grand Iwan': 'Warm Sandstone, Six Tiers'},
            {
                'Gilded Quarter Squinch, Four Tiers': {'finish': M('plaster'), 'main_colour': COL_IVORY, 'second_colour': COL_GOLD},
                'Warm Sandstone, Six Tiers': {'finish': M('sandstone'), 'second_colour': COL_COBALT},
            },
        ),
    }
    return [
        enrich_spec(
            s, Field, palette=FINISH_ARCH,
            default_preset=c10_map[s.kind][0],
            rename_existing=c10_map[s.kind][1],
            presets_map=c10_map[s.kind][2],
        )
        for s in specs
    ]
