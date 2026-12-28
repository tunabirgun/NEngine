# SPDX-License-Identifier: GPL-3.0-or-later
"""Option tables, measured limits and sourced presets for all 12 terrain, geological and landscape builders."""
from math import degrees, radians

from .finishes import (
    COL_AMBER, COL_CHARCOAL, COL_CRIMSON, COL_IVORY, COL_NAVY, COL_OCHRE,
    COL_SAGE, COL_SAND, COL_SLATE, COL_TERRACOTTA, COL_WALNUT,
    FINISH_TERRAIN, M, enrich_spec,
)
from .objects import ObjectSpec

TERRAIN_HOME = 'Outdoors/Ground and water'

GROUND_TONES = ('Turf Grass', 'Meadow', 'Dry Steppe Grass', 'Desert Sand', 'Gravel', 'Moss')
GROUND_TONE_TO_JS = {
    'Turf Grass': 'turf', 'Meadow': 'meadow', 'Dry Steppe Grass': 'drygrass',
    'Desert Sand': 'sand', 'Gravel': 'gravel', 'Moss': 'moss',
}

YURT_TRIMS = ('Madder Red', 'Indigo Blue', 'Ochre Gold', 'Forest Moss')
YURT_TRIM_TO_JS = {
    'Madder Red': 'madder', 'Indigo Blue': 'indigo', 'Ochre Gold': 'ochre', 'Forest Moss': 'moss',
}

RUIN_STATES = ('Broken Column', 'Fallen Drums', 'Architrave Block')
RUIN_STATE_TO_JS = {'Broken Column': 'broken', 'Fallen Drums': 'fallen', 'Architrave Block': 'architrave'}

STONE_MATS = ('Sandstone', 'Limestone', 'Travertine', 'Statuary Marble')
STONE_MAT_TO_JS = {
    'Sandstone': 'sandstone', 'Limestone': 'limestone', 'Travertine': 'travertine', 'Statuary Marble': 'statuary',
}


def build_terrain_specs(Field):
    """Return ObjectSpec records for all 12 terrain, water channel and geological landform builders."""
    specs = []

    specs.append(ObjectSpec(
        kind='terrain_field',
        label='Contoured Terrain Field',
        home=TERRAIN_HOME,
        subgroup='Landforms',
        route='terrain/createTerrainField',
        factory='createTerrainField',
        default_preset='Meadow Slope',
        fields=(
            Field('width', 'Width', 'm', (4.00, 14.00), 10.00, 'Size', 2,
                  {'Small Clearing': 5.60, 'Desert Basin': 12.00},
                  'Set the terrain block width along X'),
            Field('depth', 'Depth', 'm', (3.60, 10.00), 7.40, 'Size', 2,
                  {'Small Clearing': 4.40, 'Desert Basin': 8.40},
                  'Set the terrain block depth along Z'),
            Field('material', 'Ground Cover', 'choice', GROUND_TONES, 'Turf Grass', 'Finish', 2,
                  {'Small Clearing': 'Meadow', 'Desert Basin': 'Desert Sand'},
                  'Select turf, meadow, dry grass, sand, gravel or moss surface'),
        ),
        to_js=lambda v: {
            'width': v['width'], 'depth': v['depth'],
            'material': GROUND_TONE_TO_JS[v['material']],
        },
        origin='center',
        sources=('Sampled height-field terrain solid with layered surface cover',),
        group_tag='terrain',
    ))

    specs.append(ObjectSpec(
        kind='raked_gravel_bed',
        label='Zen Raked Gravel Bed',
        home=TERRAIN_HOME,
        subgroup='Gardens',
        route='terrain/createRakedGravelBed',
        factory='createRakedGravelBed',
        default_preset='Karesansui Garden',
        fields=(
            Field('width', 'Width', 'm', (5.00, 9.00), 6.80, 'Size', 2,
                  {'Compact Courtyard': 5.20, 'Temple Basin': 8.20},
                  'Set the framed raked-gravel garden width'),
            Field('depth', 'Depth', 'm', (3.60, 6.40), 4.60, 'Size', 2,
                  {'Compact Courtyard': 3.80, 'Temple Basin': 5.60},
                  'Set the gravel bed depth'),
            Field('ridge_pitch', 'Rake Pitch', 'm', (0.10, 0.28), 0.16, 'Detail', 2,
                  {'Compact Courtyard': 0.13, 'Temple Basin': 0.20},
                  'Set center-to-center spacing of the raked gravel furrows'),
        ),
        to_js=lambda v: {'width': v['width'], 'depth': v['depth'], 'ridgePitch': v['ridge_pitch']},
        origin='center',
        sources=('Ryoan-ji karesansui dry landscape raked gravel bed and stone islands',),
        group_tag='terrain',
    ))

    specs.append(ObjectSpec(
        kind='quay_wall',
        label='Masonry Harbour Quay',
        home=TERRAIN_HOME,
        subgroup='Waterfront',
        route='terrain/createQuayWall',
        factory='createQuayWall',
        default_preset='Stone Harbour Wharf',
        fields=(
            Field('width', 'Quay Length', 'm', (5.00, 14.00), 10.60, 'Size', 2,
                  {'Short Landing': 6.40, 'High Tidal Pier': 12.80},
                  'Set the masonry quay frontage length'),
            Field('deck_y', 'Deck Height', 'm', (0.75, 1.85), 1.15, 'Size', 2,
                  {'Short Landing': 0.90, 'High Tidal Pier': 1.55},
                  'Set the coping deck elevation above waterline'),
            Field('bollards', 'Mooring Bollards', 'count', (1, 5), 3, 'Detail', 2,
                  {'Short Landing': 2, 'High Tidal Pier': 4},
                  'Set the number of cast-iron harbour mooring bollards'),
        ),
        to_js=lambda v: {
            'width': v['width'],
            'deckY': v['deck_y'],
            'bollards': [
                round(-v['width'] * 0.42 + i * (v['width'] * 0.84 / max(1, v['bollards'] - 1)), 3)
                if v['bollards'] > 1 else -1.2
                for i in range(v['bollards'])
            ],
        },
        origin='center',
        sources=('19th-century European ashlar harbour quay with inset water steps and mooring bollards',),
        group_tag='terrain',
    ))

    specs.append(ObjectSpec(
        kind='switchback_trail',
        label='Alpine Switchback Trail',
        home=TERRAIN_HOME,
        subgroup='Landforms',
        route='terrain/createSwitchbackTrail',
        factory='createSwitchbackTrail',
        default_preset='Snowy Pass Trail',
        fields=(
            Field('width', 'Width', 'm', (9.40, 13.00), 10.40, 'Size', 2,
                  {'Summer Ridge': 9.60, 'Deep Winter Pass': 12.00},
                  'Set the mountain slope width'),
            Field('depth', 'Depth', 'm', (6.80, 9.60), 7.60, 'Size', 2,
                  {'Summer Ridge': 7.00, 'Deep Winter Pass': 8.80},
                  'Set the slope depth'),
            Field('snow_cover', 'Snow Cover', '%', (0.0, 100.0), 72.0, 'Finish', 2,
                  {'Summer Ridge': 5.0, 'Deep Winter Pass': 95.0},
                  'Cover the alpine ridge in snow drift'),
        ),
        to_js=lambda v: {'width': v['width'], 'depth': v['depth'], 'snowCover': round(v['snow_cover'] / 100.0, 4)},
        origin='center',
        sources=('Alpine pass zig-zag switchback footpath cut into rocky scree and snow',),
        group_tag='terrain',
    ))

    specs.append(ObjectSpec(
        kind='yurt',
        label='Central Asian Yurt',
        home=TERRAIN_HOME,
        subgroup='Shelters',
        route='terrain/createYurt',
        factory='createYurt',
        default_preset='Steppe Felt Ger',
        fields=(
            Field('radius', 'Radius', 'm', (1.50, 3.00), 2.15, 'Size', 2,
                  {'Small Nomadic Ger': 1.70, 'Ceremonial Pavilion': 2.75},
                  'Set the circular yurt floor radius'),
            Field('wall_height', 'Wall Height', 'm', (1.40, 2.30), 1.85, 'Size', 2,
                  {'Small Nomadic Ger': 1.60, 'Ceremonial Pavilion': 2.10},
                  'Set the lattice khana wall height'),
            Field('door_open', 'Door Open', '%', (0.0, 100.0), 0.0, 'Pose', 2,
                  {'Small Nomadic Ger': 40.0, 'Ceremonial Pavilion': 80.0},
                  'Open the painted timber yurt entrance door'),
        ),
        to_js=lambda v: {
            'radius': v['radius'], 'wallHeight': v['wall_height'],
            'doorOpen': round(v['door_open'] / 100.0, 4),
        },
        origin='center',
        sources=('Traditional Central Asian felt ger / yurt proportions (Mueller yurt ratios)',),
        group_tag='terrain',
    ))

    specs.append(ObjectSpec(
        kind='ruined_column',
        label='Ruined Classical Column',
        home=TERRAIN_HOME,
        subgroup='Ruins',
        route='terrain/createRuinedColumn',
        factory='createRuinedColumn',
        default_preset='Broken Sandstone Shaft',
        fields=(
            Field('state', 'Preservation', 'choice', RUIN_STATES, 'Broken Column', 'Style', 2,
                  {'Fallen Drums': 'Fallen Drums', 'Architrave Lintel': 'Architrave Block'},
                  'Choose broken stump, toppled column drums or fallen architrave block'),
            Field('diameter', 'Diameter', 'm', (0.36, 0.85), 0.56, 'Size', 2,
                  {'Fallen Drums': 0.62, 'Architrave Lintel': 0.52},
                  'Set the fluted drum diameter'),
            Field('height', 'Height', 'm', (1.20, 3.60), 2.05, 'Size', 2,
                  {'Fallen Drums': 1.80, 'Architrave Lintel': 2.20},
                  'Set the standing or broken shaft height'),
            Field('material', 'Stone', 'choice', STONE_MATS, 'Sandstone', 'Finish', 2,
                  {'Fallen Drums': 'Travertine', 'Architrave Lintel': 'Limestone'},
                  'Select sandstone, limestone, travertine or marble'),
        ),
        to_js=lambda v: {
            'state': RUIN_STATE_TO_JS[v['state']],
            'diameter': v['diameter'], 'height': v['height'],
            'material': STONE_MAT_TO_JS[v['material']],
        },
        origin='ground',
        sources=('Antiquity fluted Doric column drum stereotomy in broken, standing and fallen states',),
        group_tag='terrain',
    ))

    specs.append(ObjectSpec(
        kind='water_channel',
        label='Courtyard Water Rill',
        home=TERRAIN_HOME,
        subgroup='Waterfront',
        route='terrain/createWaterChannel',
        factory='createWaterChannel',
        default_preset='Alhambra Stone Rill',
        fields=(
            Field('length', 'Length', 'm', (1.40, 7.00), 3.20, 'Size', 2,
                  {'Short Courtyard Run': 1.80, 'Long Garden Canal': 5.60},
                  'Set the stone-kerbed water rill length'),
            Field('channel_width', 'Channel Width', 'm', (0.14, 0.55), 0.22, 'Size', 2,
                  {'Short Courtyard Run': 0.18, 'Long Garden Canal': 0.40},
                  'Set the clear water trough width'),
        ),
        to_js=lambda v: {'length': v['length'], 'channelWidth': v['channel_width']},
        origin='center',
        sources=('Court of the Lions (Alhambra) marble courtyard water rill proportions',),
        group_tag='terrain',
    ))

    specs.append(ObjectSpec(
        kind='stepping_stones',
        label='Garden Stepping Stones',
        home=TERRAIN_HOME,
        subgroup='Gardens',
        route='terrain/createSteppingStones',
        factory='createSteppingStones',
        default_preset='Single Granite Slab',
        fields=(
            Field('count', 'Stones in Path', 'count', (1, 7), 1, 'Detail', 2,
                  {'Three-Step Crossing': 3, 'Five-Stone Garden Path': 5},
                  'Lay a meandering path of natural flat stepping stones'),
            Field('radius', 'Stone Radius', 'm', (0.18, 0.44), 0.28, 'Size', 2,
                  {'Three-Step Crossing': 0.26, 'Five-Stone Garden Path': 0.30},
                  'Set the average irregular stepping stone radius'),
        ),
        to_js=lambda v: {
            'stones': [[round((i - (v['count'] - 1) / 2.0) * (v['radius'] * 2.4), 4),
                        round(0.08 * ((-1) ** i) if v['count'] > 1 else 0.0, 4)]
                       for i in range(v['count'])],
            'radius': v['radius'],
        },
        origin='center',
        sources=('Japanese tobi-ishi garden stepping-stone spacing and thickness',),
        group_tag='terrain',
    ))

    specs.append(ObjectSpec(
        kind='dune_field',
        label='Wind-Rippled Dune Field',
        home=TERRAIN_HOME,
        subgroup='Landforms',
        route='ground_elements/createDuneField',
        factory='createDuneField',
        default_preset='Barchan Sand Dunes',
        fields=(
            Field('width', 'Width', 'm', (4.00, 12.00), 9.00, 'Size', 2,
                  {'Low Wind Drift': 6.00, 'Tall Desert Crest': 11.00},
                  'Set the dune field width'),
            Field('height', 'Crest Height', 'm', (0.35, 1.80), 0.85, 'Size', 2,
                  {'Low Wind Drift': 0.45, 'Tall Desert Crest': 1.45},
                  'Set the dune ridge height above base'),
            Field('windward', 'Windward Slope', 'rad', (radians(6.0), radians(20.0)), radians(11.0), 'Detail', 2,
                  {'Low Wind Drift': radians(8.0), 'Tall Desert Crest': radians(16.0)},
                  'Set the windward slope angle (under dry-sand repose angle)'),
        ),
        to_js=lambda v: {'width': v['width'], 'height': v['height'], 'windward': round(degrees(v['windward']), 3)},
        origin='center',
        sources=('NPS & USGS aeolian barchan dune windward/slip-face geometry (34 deg dry-sand repose)',),
        group_tag='terrain',
    ))

    specs.append(ObjectSpec(
        kind='snow_blanket',
        label='Drifted Snow Blanket',
        home=TERRAIN_HOME,
        subgroup='Landforms',
        route='ground_elements/createSnowBlanket',
        factory='createSnowBlanket',
        default_preset='Ground Snow Patch',
        fields=(
            Field('width', 'Width', 'm', (0.60, 5.00), 2.00, 'Size', 2,
                  {'Ledge Snow Cap': 1.40, 'Wide Yard Drift': 4.00},
                  'Set the snow drift width'),
            Field('length', 'Length', 'm', (0.40, 4.00), 1.00, 'Size', 2,
                  {'Ledge Snow Cap': 0.55, 'Wide Yard Drift': 2.60},
                  'Set the snow drift depth'),
            Field('max_depth', 'Snow Depth', 'm', (0.04, 0.35), 0.12, 'Size', 2,
                  {'Ledge Snow Cap': 0.08, 'Wide Yard Drift': 0.24},
                  'Set the maximum pillowed snow accumulation thickness'),
            Field('lie', 'Placement', 'choice', ('Ground Drift', 'Roof / Ledge Cap'), 'Ground Drift', 'Style', 2,
                  {'Ledge Snow Cap': 'Roof / Ledge Cap', 'Wide Yard Drift': 'Ground Drift'},
                  'Shape as a tapered ground drift or overhanging ledge cap'),
        ),
        to_js=lambda v: {
            'width': v['width'], 'length': v['length'], 'maxDepth': v['max_depth'],
            'lie': 'ground' if v['lie'] == 'Ground Drift' else 'cap',
        },
        origin='ground',
        sources=('Snowpack angle-of-repose cap and tapered ground drift geometry',),
        group_tag='terrain',
    ))

    specs.append(ObjectSpec(
        kind='scree_slope',
        label='Talus Scree Slope',
        home=TERRAIN_HOME,
        subgroup='Landforms',
        route='ground_elements/createScree',
        factory='createScree',
        default_preset='Gravel Talus Fan',
        fields=(
            Field('width', 'Width', 'm', (1.80, 6.50), 4.00, 'Size', 2,
                  {'Compact Bank': 2.40, 'Steep Crushed Talus': 5.50},
                  'Set the scree apron width'),
            Field('height', 'Slope Height', 'm', (0.60, 2.40), 1.50, 'Size', 2,
                  {'Compact Bank': 0.90, 'Steep Crushed Talus': 2.10},
                  'Set the vertical rise of the talus slope'),
            Field('count', 'Stone Fragments', 'count', (60, 420), 260, 'Detail', 2,
                  {'Compact Bank': 120, 'Steep Crushed Talus': 360},
                  'Set the number of angular talus cobbles'),
        ),
        to_js=lambda v: {'width': v['width'], 'height': v['height'], 'count': v['count']},
        origin='ground',
        allow_open=('fan',),
        allow_joinery=(('stones', 'fan'), ('stones', 'stones')),
        sources=('Gravel and crushed-stone talus repose-angle fragment distribution',),
        group_tag='terrain',
    ))

    specs.append(ObjectSpec(
        kind='rock_strata',
        label='Bedded Rock Outcrop',
        home=TERRAIN_HOME,
        subgroup='Landforms',
        route='ground_elements/createRockStrata',
        factory='createRockStrata',
        default_preset='Sedimentary Cliff',
        fields=(
            Field('width', 'Width', 'm', (1.80, 6.50), 4.00, 'Size', 2,
                  {'Low Ledge': 2.60, 'Tilted Cliff Face': 5.40},
                  'Set the cliff outcrop width'),
            Field('height', 'Height', 'm', (0.90, 3.80), 2.40, 'Size', 2,
                  {'Low Ledge': 1.20, 'Tilted Cliff Face': 3.20},
                  'Set the stratified rock height'),
            Field('beds', 'Strata Beds', 'count', (6, 30), 19, 'Detail', 2,
                  {'Low Ledge': 10, 'Tilted Cliff Face': 24},
                  'Set the number of sedimentary rock beds'),
            Field('dip', 'Bedding Dip', 'rad', (radians(-18.0), radians(18.0)), radians(5.0), 'Detail', 2,
                  {'Low Ledge': radians(0.0), 'Tilted Cliff Face': radians(14.0)},
                  'Tilt the geological bedding plane'),
        ),
        to_js=lambda v: {'width': v['width'], 'height': v['height'], 'beds': v['beds'], 'dip': round(degrees(v['dip']), 3)},
        sources=('Sedimentary rock outcrop bedding thickness distribution and dip angle',),
        group_tag='terrain',
    ))

    # C10/C11: Enrich all 12 terrain builders with descriptive visual names, material finishes & colour extras.
    c10_map = {
        'terrain_field': (
            'Turf Grass Slope',
            {'Small Clearing': 'Lush Meadow Patch', 'Desert Basin': 'Wide Sand Basin'},
            {
                'Lush Meadow Patch': {'main_colour': COL_SAGE},
                'Wide Sand Basin': {'finish': M('sandstone'), 'main_colour': COL_SAND},
            },
        ),
        'raked_gravel_bed': (
            'Grey Raked Gravel, Medium Furrows',
            {'Compact Courtyard': 'Dark Slate Gravel, Fine Furrows', 'Temple Basin': 'Pale Sandstone Gravel, Wide Furrows'},
            {
                'Dark Slate Gravel, Fine Furrows': {'finish': M('slate'), 'second_colour': COL_CHARCOAL},
                'Pale Sandstone Gravel, Wide Furrows': {'finish': M('sandstone'), 'second_colour': COL_WALNUT},
            },
        ),
        'quay_wall': (
            'Ashlar Quay, Three Bollards',
            {'Short Landing': 'Weathered Sandstone, Two Bollards', 'High Tidal Pier': 'Dark Wet Slate, Four Bollards'},
            {
                'Weathered Sandstone, Two Bollards': {'finish': M('sandstone'), 'second_colour': COL_CHARCOAL},
                'Dark Wet Slate, Four Bollards': {'finish': M('wetSlate'), 'second_colour': COL_SLATE},
            },
        ),
        'switchback_trail': (
            'Snow-Dusted Switchback Slope',
            {'Summer Ridge': 'Bare Slate Scree Trail', 'Deep Winter Pass': 'Heavy Snowpack Switchback'},
            {
                'Bare Slate Scree Trail': {'finish': M('slate'), 'main_colour': COL_SLATE},
                'Heavy Snowpack Switchback': {'finish': M('plaster'), 'main_colour': COL_IVORY},
            },
        ),
        'yurt': (
            'White Felt Yurt, Closed Door',
            {'Small Nomadic Ger': 'Ochre Trim, Half-Open Door', 'Ceremonial Pavilion': 'Crimson & Walnut, Wide Door'},
            {
                'Ochre Trim, Half-Open Door': {'finish': M('plaster'), 'main_colour': COL_IVORY, 'second_colour': COL_OCHRE},
                'Crimson & Walnut, Wide Door': {'finish': M('sandstone'), 'main_colour': COL_SAND, 'second_colour': COL_CRIMSON},
            },
        ),
        'ruined_column': (
            'Broken Sandstone Fluted Shaft',
            {'Fallen Drums': 'Toppled Travertine Drums', 'Architrave Lintel': 'Weathered Marble Architrave'},
            {
                'Toppled Travertine Drums': {'finish': M('sandstone'), 'main_colour': COL_SAND},
                'Weathered Marble Architrave': {'finish': M('marble'), 'main_colour': COL_IVORY},
            },
        ),
        'water_channel': (
            'Limestone Water Rill, Medium',
            {'Short Courtyard Run': 'Pale Marble Rill, Short', 'Long Garden Canal': 'Dark Wet Slate Canal, Wide'},
            {
                'Pale Marble Rill, Short': {'finish': M('marble'), 'second_colour': COL_SLATE},
                'Dark Wet Slate Canal, Wide': {'finish': M('wetSlate'), 'second_colour': COL_NAVY},
            },
        ),
        'stepping_stones': (
            'Single Dressed Stone Slab',
            {'Three-Step Crossing': 'Three Sandstone Slabs', 'Five-Stone Garden Path': 'Five Dark Slate Slabs'},
            {
                'Three Sandstone Slabs': {'finish': M('sandstone'), 'main_colour': COL_SAND},
                'Five Dark Slate Slabs': {'finish': M('slate'), 'main_colour': COL_SLATE},
            },
        ),
        'dune_field': (
            'Golden Wind-Rippled Dunes',
            {'Low Wind Drift': 'Pale Cream Drift, Gentle', 'Tall Desert Crest': 'Deep Ochre Crest, Steep'},
            {
                'Pale Cream Drift, Gentle': {'finish': M('sandstone'), 'main_colour': COL_IVORY},
                'Deep Ochre Crest, Steep': {'finish': M('clay'), 'main_colour': COL_TERRACOTTA},
            },
        ),
        'snow_blanket': (
            'Tapered Ground Snow Drift',
            {'Ledge Snow Cap': 'Overhanging Ledge Cap, Thin', 'Wide Yard Drift': 'Deep Blue-Tint Snowbank'},
            {
                'Overhanging Ledge Cap, Thin': {'finish': M('plaster'), 'main_colour': COL_IVORY},
                'Deep Blue-Tint Snowbank': {'finish': M('marble'), 'main_colour': (0.78, 0.85, 0.96)},
            },
        ),
        'scree_slope': (
            'Grey Gravel Talus Slope',
            {'Compact Bank': 'Warm Sandstone Scree, Low', 'Steep Crushed Talus': 'Dark Basalt Scree, Steep'},
            {
                'Warm Sandstone Scree, Low': {'finish': M('sandstone'), 'main_colour': COL_SAND},
                'Dark Basalt Scree, Steep': {'finish': M('slate'), 'main_colour': COL_CHARCOAL},
            },
        ),
        'rock_strata': (
            'Bedded Stone Cliff, 5° Dip',
            {'Low Ledge': 'Level Sandstone Ledge', 'Tilted Cliff Face': 'Steep Dark Slate Strata'},
            {
                'Level Sandstone Ledge': {'finish': M('sandstone'), 'main_colour': COL_OCHRE},
                'Steep Dark Slate Strata': {'finish': M('slate'), 'main_colour': COL_CHARCOAL},
            },
        ),
    }
    return [
        enrich_spec(
            s, Field, palette=FINISH_TERRAIN,
            default_preset=c10_map[s.kind][0],
            rename_existing=c10_map[s.kind][1],
            presets_map=c10_map[s.kind][2],
        )
        for s in specs
    ]
