# SPDX-License-Identifier: GPL-3.0-or-later
"""Option tables, measured limits and sourced presets for all 17 railway, train and vehicle builders."""
from .finishes import (
    COL_AMBER, COL_CHARCOAL, COL_COBALT, COL_CREAM, COL_CRIMSON, COL_FOREST,
    COL_GOLD, COL_IVORY, COL_MAHOGANY, COL_NAVY, COL_OCHRE, COL_OXBLOOD,
    COL_SAND, COL_SLATE, COL_VERDIGRIS, COL_WALNUT, FINISH_VEHICLE, M, enrich_spec,
)
from .objects import ObjectSpec

RAIL_HOME = 'Outdoors/Trains and tracks'
VEHICLES_HOME = 'Outdoors/Vehicles'

TRACK_TYPES = ('Ballasted Timber', 'Concrete Catenary', 'Grooved Tramway', 'Narrow-Gauge Industrial', 'Stone Viaduct')
TRACK_TYPE_TO_JS = {
    'Ballasted Timber': 'ballast_timber',
    'Concrete Catenary': 'modern_concrete_catenary',
    'Grooved Tramway': 'street_grooved_tramway',
    'Narrow-Gauge Industrial': 'narrow_gauge_industrial',
    'Stone Viaduct': 'stone_viaduct',
}

STEAM_LIVERIES = ('Brunswick Green', 'Crimson Lake', 'Soot Black')
STEAM_LIVERY_TO_JS = {'Brunswick Green': 'brunswick_green', 'Crimson Lake': 'crimson', 'Soot Black': 'black'}

BIKE_COLORS = ('British Racing Green', 'Burgundy Enamel', 'Cobalt Blue', 'Jet Black')
BIKE_COLOR_TO_JS = {
    'British Racing Green': '#1E4335', 'Burgundy Enamel': '#6E2326',
    'Cobalt Blue': '#223E5C', 'Jet Black': '#1E1F21',
}

CAR_COLORS = ('Slate Petrol', 'Burgundy Maroon', 'Oxford Navy', 'Cream Ivory', 'Forest Green')
CAR_COLOR_TO_JS = {
    'Slate Petrol': '#3B5661', 'Burgundy Maroon': '#5D2326', 'Oxford Navy': '#22324A',
    'Cream Ivory': '#D5CBB6', 'Forest Green': '#244033',
}

WOOD_HEX = ('Warm Oak', 'Aged Cedar', 'Dark Walnut', 'Weathered Pine')
WOOD_HEX_TO_JS = {
    'Warm Oak': '#8A633F', 'Aged Cedar': '#9A6B42', 'Dark Walnut': '#583A26', 'Weathered Pine': '#A48D6D',
}


def _steam_loco_hide_billboards(K, root, values):
    """Hide WebGL camera-billboard GLSL smoke quads (which render as flat cards in Blender EEVEE)."""
    def visit(o):
        mat = getattr(o, 'material', None)
        if getattr(mat, 'isShaderMaterial', False) or type(mat).__name__ == 'ShaderMaterial':
            o.visible = False

    root.traverse(visit)


def _delivery_van_post_build(K, root, values):
    """Swing rear cargo doors outward (-Z) rather than inward through the rear wheelhouses (JS sign bug)."""
    def visit(o):
        name = o.name or ''
        if name.endswith('.cargoDoorL') or name.endswith('.cargoDoorR'):
            o.rotation.y = -float(o.rotation.y)

    root.traverse(visit)


def build_vehicles_railways_specs(Field):
    """Return ObjectSpec records for all 17 railway, train and street/water vehicle builders."""
    specs = []

    # ── Railways & Trains (7) ────────────────────────────────────────────────

    specs.append(ObjectSpec(
        kind='railway_track',
        label='Railway Track Bed',
        home=RAIL_HOME,
        subgroup='Track',
        route='railways/createRailwayTrack',
        factory='createRailwayTrack',
        default_preset='Ballasted Timber Straight',
        fields=(
            Field('type', 'Track System', 'choice', TRACK_TYPES, 'Ballasted Timber', 'Style', 2,
                  {'Grooved Street Tramway': 'Grooved Tramway', 'Stone Viaduct Track': 'Stone Viaduct'},
                  'Select timber ballast, electrified concrete, grooved tramway, narrow-gauge or stone viaduct'),
            Field('length', 'Segment Length', 'm', (8.0, 32.0), 16.0, 'Size', 2,
                  {'Grooved Street Tramway': 14.0, 'Stone Viaduct Track': 20.0},
                  'Set the track section run length'),
        ),
        to_js=lambda v: {'type': TRACK_TYPE_TO_JS[v['type']], 'layout': 'straight', 'length': v['length']},
        allow_joinery=tuple(
            (f'voussoir_{i}', peer)
            for i in range(10)
            for peer in ('viaductDeck', 'archMortar', 'part', 'spandrel')
        ) + (('archMortar', 'part'), ('ballast', 'part'), ('rail_L', 'part'), ('rail_R', 'part'),
             ('spandrel', 'part'), ('viaductDeck', 'part'),
             ('parapetCap_L', 'part'), ('parapetCap_R', 'part'),
             ('parapet_L', 'part'), ('parapet_R', 'part')),
        sources=('Standard-gauge (1435 mm) ballasted timber, electrified catenary, tramway and viaduct track profiles',),
        group_tag='vehicles_railways',
    ))

    specs.append(ObjectSpec(
        kind='steam_locomotive',
        label='Steam Locomotive',
        home=RAIL_HOME,
        subgroup='Trains',
        route='trains/createSteamLocomotive',
        factory='createSteamLocomotive',
        default_preset='Brunswick Green Express',
        fields=(
            Field('livery', 'Livery', 'choice', STEAM_LIVERIES, 'Brunswick Green', 'Finish', 2,
                  {'Crimson Lake Passenger': 'Crimson Lake', 'Black Freight': 'Soot Black'},
                  'Select classic railway boiler and cab livery'),
            Field('wheel_phase', 'Wheel Rotation', 'rad', (0.0, 5.7596), 0.0, 'Pose', 2,
                  {'Crimson Lake Passenger': 1.5708, 'Black Freight': 3.1416},
                  'Advance driving wheels and Walschaerts valve-gear coupling rods'),
        ),
        to_js=lambda v: {'livery': STEAM_LIVERY_TO_JS[v['livery']]},
        api_calls=lambda v: [('setWheelPhase', round(v['wheel_phase'], 5))],
        post_build=_steam_loco_hide_billboards,
        origin='center',
        sources=('Early 20th-century standard-gauge 4-6-2 Pacific express steam locomotive proportions',),
        group_tag='vehicles_railways',
    ))

    specs.append(ObjectSpec(
        kind='coal_tender',
        label='Locomotive Coal Tender',
        home=RAIL_HOME,
        subgroup='Trains',
        route='trains/createCoalTender',
        factory='createCoalTender',
        default_preset='Brunswick Green Tender',
        fields=(
            Field('livery', 'Livery', 'choice', STEAM_LIVERIES, 'Brunswick Green', 'Finish', 2,
                  {'Crimson Lake Tender': 'Crimson Lake', 'Soot Black Tender': 'Soot Black'},
                  'Match the tender livery to its locomotive'),
            Field('wheel_phase', 'Wheel Rotation', 'rad', (0.0, 5.7596), 0.0, 'Pose', 2,
                  {'Crimson Lake Tender': 1.2, 'Soot Black Tender': 2.4},
                  'Rotate tender bogie wheelsets'),
        ),
        to_js=lambda v: {'livery': STEAM_LIVERY_TO_JS[v['livery']]},
        api_calls=lambda v: [('setWheelPhase', round(v['wheel_phase'], 5))],
        post_build=_steam_loco_hide_billboards,
        origin='center',
        sources=('Standard-gauge riveted steel coal-and-water tender proportions',),
        group_tag='vehicles_railways',
    ))

    specs.append(ObjectSpec(
        kind='electric_train',
        label='Electric EMU Train Car',
        home=RAIL_HOME,
        subgroup='Trains',
        route='trains/createElectricTrain',
        factory='createElectricTrain',
        default_preset='Crimson Lead Car',
        fields=(
            Field('car_role', 'Car Position', 'choice', ('Lead Cab', 'Coach Car', 'Tail Cab'), 'Lead Cab', 'Style', 2,
                  {'Cobalt Commuter Open': 'Lead Cab', 'Middle Coach': 'Coach Car'},
                  'Select streamlined lead cab, intermediate coach or tail cab'),
            Field('accent', 'Stripe Accent', 'choice', ('Crimson', 'Cobalt Blue'), 'Crimson', 'Finish', 2,
                  {'Cobalt Commuter Open': 'Cobalt Blue', 'Middle Coach': 'Crimson'},
                  'Select crimson or cobalt livery band'),
            Field('doors_open', 'Doors Open', '%', (0.0, 100.0), 0.0, 'Pose', 2,
                  {'Cobalt Commuter Open': 100.0, 'Middle Coach': 50.0},
                  'Slide passenger boarding doors open'),
        ),
        to_js=lambda v: {
            'carRole': {'Lead Cab': 'lead', 'Coach Car': 'mid', 'Tail Cab': 'tail'}[v['car_role']],
            'accent': 'crimson' if v['accent'] == 'Crimson' else 'cobalt',
        },
        api_calls=lambda v: [('setDoorsOpen', round(v['doors_open'] / 100.0, 4))],
        allow_joinery=(('interiorLight', 'part'), ('nose_R', 'part'), ('nose_L', 'part')),
        origin='center',
        sources=('Modern standard-gauge electric multiple-unit passenger train car proportions',),
        group_tag='vehicles_railways',
    ))

    specs.append(ObjectSpec(
        kind='heritage_electric_loco',
        label='Heritage Electric Locomotive',
        home=RAIL_HOME,
        subgroup='Trains',
        route='trains/createHeritageElectricLoco',
        factory='createHeritageElectricLoco',
        default_preset='Raised Pantograph',
        fields=(
            Field('panto_height', 'Pantograph Wire Height', 'm', (4.50, 5.80), 5.20, 'Pose', 2,
                  {'Low Tunnel Wire': 4.65, 'High Mainline Wire': 5.65},
                  'Adjust the diamond pantograph contact height'),
            Field('wheel_phase', 'Wheel Rotation', 'rad', (0.0, 5.7596), 0.0, 'Pose', 2,
                  {'Low Tunnel Wire': 1.0, 'High Mainline Wire': 2.0},
                  'Rotate bogie wheels'),
        ),
        to_js=lambda v: {'wireHeight': v['panto_height']},
        api_calls=lambda v: [('setWheelPhase', round(v['wheel_phase'], 5))],
        origin='center',
        sources=('Mid-20th-century European double-cab box-body electric locomotive proportions',),
        group_tag='vehicles_railways',
    ))

    specs.append(ObjectSpec(
        kind='passenger_coach',
        label='Railway Passenger Coach',
        home=RAIL_HOME,
        subgroup='Trains',
        route='trains/createPassengerCoach',
        factory='createPassengerCoach',
        default_preset='Vintage Clerestory',
        fields=(
            Field('style', 'Coach Era', 'choice', ('Vintage Clerestory', 'Modern Intercity'), 'Vintage Clerestory', 'Style', 2,
                  {'Modern Intercity': 'Modern Intercity', 'Boarding Clerestory': 'Vintage Clerestory'},
                  'Select timber-panelled clerestory carriage or smooth intercity coach'),
            Field('doors_open', 'Doors Open', '%', (0.0, 100.0), 0.0, 'Pose', 2,
                  {'Modern Intercity': 0.0, 'Boarding Clerestory': 85.0},
                  'Open carriage vestibule boarding doors'),
        ),
        to_js=lambda v: {'style': 'vintage_clerestory' if v['style'] == 'Vintage Clerestory' else 'modern_intercity'},
        api_calls=lambda v: [('setDoorsOpen', round(v['doors_open'] / 100.0, 4))],
        allow_joinery=(('cabinGlow', 'part'),),
        origin='center',
        sources=('19th-century clerestory-roof wooden carriage and modern intercity passenger coach',),
        group_tag='vehicles_railways',
    ))

    specs.append(ObjectSpec(
        kind='freight_wagon',
        label='Railway Freight Wagon',
        home=RAIL_HOME,
        subgroup='Trains',
        route='trains/createFreightWagon',
        factory='createFreightWagon',
        default_preset='Timber Boxcar',
        fields=(
            Field('style', 'Wagon Type', 'choice', ('Timber Boxcar', 'Open Gondola'), 'Timber Boxcar', 'Style', 2,
                  {'Open Coal Gondola': 'Open Gondola', 'Open-Door Boxcar': 'Timber Boxcar'},
                  'Select enclosed sliding-door boxcar or open-top freight gondola'),
            Field('doors_open', 'Doors Open', '%', (0.0, 100.0), 0.0, 'Pose', 2,
                  {'Open Coal Gondola': 0.0, 'Open-Door Boxcar': 90.0},
                  'Slide boxcar freight doors open'),
        ),
        to_js=lambda v: {'style': 'boxcar' if v['style'] == 'Timber Boxcar' else 'gondola'},
        api_calls=lambda v: [('setDoorsOpen', round(v['doors_open'] / 100.0, 4))],
        origin='center',
        sources=('Standard-gauge wooden sliding-door boxcar and open steel gondola wagon',),
        group_tag='vehicles_railways',
    ))

    # ── Street & Water Vehicles (10) ─────────────────────────────────────────

    specs.append(ObjectSpec(
        kind='bicycle',
        label='Roadster Bicycle',
        home=VEHICLES_HOME,
        subgroup='Two-Wheelers',
        route='vehicles/createBicycle',
        factory='createBicycle',
        default_preset='British Green Roadster',
        fields=(
            Field('color', 'Frame Enamel', 'choice', BIKE_COLORS, 'British Racing Green', 'Finish', 2,
                  {'Parked Burgundy': 'Burgundy Enamel', 'Turned Cobalt': 'Cobalt Blue'},
                  'Select enamelled diamond-frame paint colour'),
            Field('steer', 'Handlebar Turn', 'rad', (-0.52, 0.52), 0.0, 'Pose', 2,
                  {'Parked Burgundy': 0.25, 'Turned Cobalt': -0.35},
                  'Turn the front fork and handlebars'),
            Field('kickstand', 'Kickstand Down', '%', (0.0, 100.0), 0.0, 'Pose', 2,
                  {'Parked Burgundy': 100.0, 'Turned Cobalt': 0.0},
                  'Deploy the side kickstand'),
        ),
        to_js=lambda v: {
            'color': BIKE_COLOR_TO_JS[v['color']],
            'steer': round(v['steer'], 5),
            'kickstand': round(v['kickstand'] / 100.0, 4),
        },
        sources=('Classic 28-inch steel diamond-frame European roadster bicycle geometry',),
        group_tag='vehicles_railways',
    ))

    specs.append(ObjectSpec(
        kind='handcart',
        label='Wooden Market Handcart',
        home=VEHICLES_HOME,
        subgroup='Utility',
        route='vehicles/createHandcart',
        factory='createHandcart',
        default_preset='Oak Costermonger Cart',
        fields=(
            Field('wood_color', 'Timber Finish', 'choice', WOOD_HEX, 'Warm Oak', 'Finish', 2,
                  {'Dark Walnut Cart': 'Dark Walnut', 'Weathered Pine': 'Weathered Pine'},
                  'Select timber plank tone'),
            Field('roll', 'Wheel Roll', 'rad', (0.0, 5.7596), 0.0, 'Pose', 2,
                  {'Dark Walnut Cart': 0.7854, 'Weathered Pine': 1.5708},
                  'Rotate spoked wooden wheels'),
        ),
        to_js=lambda v: {'woodColor': WOOD_HEX_TO_JS[v['wood_color']], 'roll': round(v['roll'], 5)},
        sources=('19th-century two-wheeled European timber street vendor barrow proportions',),
        group_tag='vehicles_railways',
    ))

    specs.append(ObjectSpec(
        kind='tram_car',
        label='Vintage Street Tramcar',
        home=VEHICLES_HOME,
        subgroup='Transit',
        route='vehicles/createTramCar',
        factory='createTramCar',
        default_preset='Crimson & Cream Tram',
        fields=(
            Field('color', 'Body Livery', 'choice', CAR_COLORS, 'Burgundy Maroon', 'Finish', 2,
                  {'Harbour Navy Tram': 'Oxford Navy', 'Forest Park Line': 'Forest Green'},
                  'Select tramcar lower enamel livery'),
            Field('pantograph', 'Bow Collector Lift', '%', (0.0, 100.0), 100.0, 'Pose', 2,
                  {'Harbour Navy Tram': 60.0, 'Forest Park Line': 20.0},
                  'Raise or lower the rooftop trolley collector'),
        ),
        to_js=lambda v: {'color': CAR_COLOR_TO_JS[v['color']], 'pantograph': round(v['pantograph'] / 100.0, 4)},
        origin='center',
        sources=('Early 20th-century single-truck European timber-and-steel street tramcar proportions',),
        group_tag='vehicles_railways',
    ))

    specs.append(ObjectSpec(
        kind='rowboat',
        label='Clinker Wooden Rowboat',
        home=VEHICLES_HOME,
        subgroup='Watercraft',
        route='vehicles/createRowboat',
        factory='createRowboat',
        default_preset='Cedar Skiff',
        fields=(
            Field('hull_color', 'Hull Timber', 'choice', WOOD_HEX, 'Aged Cedar', 'Finish', 2,
                  {'Oars Shipped': 'Dark Walnut', 'Mid-Stroke': 'Warm Oak'},
                  'Select lapstrake wooden hull timber tone'),
            Field('oars_shipped', 'Oars Shipped Inboard', 'bool', (False, True), False, 'Pose', 2,
                  {'Oars Shipped': True, 'Mid-Stroke': False},
                  'Stow both ash oars neatly along the thwarts'),
            Field('oar_stroke', 'Oar Stroke', 'rad', (-0.45, 0.45), 0.0, 'Pose', 2,
                  {'Oars Shipped': 0.0, 'Mid-Stroke': 0.30},
                  'Sweep the oars fore and aft in their rowlocks'),
        ),
        to_js=lambda v: {
            'hullColor': WOOD_HEX_TO_JS[v['hull_color']],
            'oarsShipped': v['oars_shipped'],
            'oarStroke': round(v['oar_stroke'], 5),
        },
        sources=('Traditional 3.5 m clinker-planked cedar skiff with ash oars and bronze rowlocks',),
        group_tag='vehicles_railways',
    ))

    specs.append(ObjectSpec(
        kind='parked_car',
        label='Classic Touring Saloon',
        home=VEHICLES_HOME,
        subgroup='Motor Vehicles',
        route='vehicles/createParkedCar',
        factory='createParkedCar',
        default_preset='Slate Touring Saloon',
        fields=(
            Field('color', 'Body Paint', 'choice', CAR_COLORS, 'Slate Petrol', 'Finish', 2,
                  {'Burgundy Door Open': 'Burgundy Maroon', 'Oxford Turned': 'Oxford Navy'},
                  'Select coachwork enamel colour'),
            Field('door_open', 'Driver Door Open', '%', (0.0, 100.0), 0.0, 'Pose', 2,
                  {'Burgundy Door Open': 75.0, 'Oxford Turned': 0.0},
                  'Swing open the driver-side cabin door'),
            Field('steer', 'Front Wheel Steer', 'rad', (-0.42, 0.42), 0.0, 'Pose', 2,
                  {'Burgundy Door Open': 0.0, 'Oxford Turned': 0.32},
                  'Turn the front road wheels'),
        ),
        to_js=lambda v: {
            'color': CAR_COLOR_TO_JS[v['color']],
            'doorOpen': round(v['door_open'] / 100.0, 4),
            'steer': round(v['steer'], 5),
        },
        allow_joinery=(('driverDoorPanel', 'frontBody'),),
        sources=('1950s–1960s European four-door two-tone touring saloon proportions',),
        group_tag='vehicles_railways',
    ))

    specs.append(ObjectSpec(
        kind='horse_carriage',
        label='Brougham Horse Carriage',
        home=VEHICLES_HOME,
        subgroup='Utility',
        route='vehicles/createHorseCarriage',
        factory='createHorseCarriage',
        default_preset='Coach With Horse',
        fields=(
            Field('with_horse', 'Harnessed Horse', 'bool', (False, True), True, 'Style', 2,
                  {'Unattended Carriage': False, 'Open Coach Door': True},
                  'Include the harnessed carriage horse between the shafts'),
            Field('door_open', 'Cabin Doors Open', 'bool', (False, True), False, 'Pose', 2,
                  {'Unattended Carriage': False, 'Open Coach Door': True},
                  'Open both lacquered passenger doors cleanly clear of the rear wheels'),
            Field('color', 'Coach Lacquer', 'choice', CAR_COLORS, 'Oxford Navy', 'Finish', 2,
                  {'Unattended Carriage': 'Forest Green', 'Open Coach Door': 'Burgundy Maroon'},
                  'Select coach body lacquer colour'),
        ),
        to_js=lambda v: {
            'withHorse': v['with_horse'],
            'doorOpen': 0.75 if v['door_open'] else 0.0,
            'color': CAR_COLOR_TO_JS[v['color']],
        },
        sources=('19th-century European enclosed brougham carriage with elliptical springs and lamps',),
        group_tag='vehicles_railways',
    ))

    specs.append(ObjectSpec(
        kind='motor_scooter',
        label='Vintage Motor Scooter',
        home=VEHICLES_HOME,
        subgroup='Two-Wheelers',
        route='vehicles/createMotorScooter',
        factory='createMotorScooter',
        default_preset='Sage Step-Through',
        fields=(
            Field('color', 'Cowling Paint', 'choice', CAR_COLORS, 'Forest Green', 'Finish', 2,
                  {'Cream Parked': 'Cream Ivory', 'Burgundy Turned': 'Burgundy Maroon'},
                  'Select pressed-steel scooter enamel colour'),
            Field('steer', 'Handlebar Turn', 'rad', (-0.50, 0.50), 0.0, 'Pose', 2,
                  {'Cream Parked': 0.25, 'Burgundy Turned': -0.35},
                  'Turn the front legshield fork and handlebars'),
            Field('kickstand', 'Center Stand', '%', (0.0, 100.0), 0.0, 'Pose', 2,
                  {'Cream Parked': 100.0, 'Burgundy Turned': 0.0},
                  'Drop the parked stand'),
        ),
        to_js=lambda v: {
            'color': CAR_COLOR_TO_JS[v['color']],
            'steer': round(v['steer'], 5),
            'kickstand': round(v['kickstand'] / 100.0, 4),
        },
        origin='center',
        sources=('1950s Italian step-through pressed-steel motor scooter proportions',),
        group_tag='vehicles_railways',
    ))

    specs.append(ObjectSpec(
        kind='delivery_van',
        label='Panel Delivery Van',
        home=VEHICLES_HOME,
        subgroup='Motor Vehicles',
        route='vehicles/createDeliveryVan',
        factory='createDeliveryVan',
        default_preset='Bakery Van Closed',
        fields=(
            Field('color', 'Lower Paint', 'choice', CAR_COLORS, 'Cream Ivory', 'Finish', 2,
                  {'Loading Rear Doors': 'Forest Green', 'Cab Open': 'Oxford Navy'},
                  'Select lower panel van enamel colour'),
            Field('cargo_open', 'Rear Cargo Doors', '%', (0.0, 100.0), 0.0, 'Pose', 2,
                  {'Loading Rear Doors': 75.0, 'Cab Open': 0.0},
                  'Swing open the twin rear cargo bay doors'),
            Field('door_open', 'Cab Door Open', '%', (0.0, 100.0), 0.0, 'Pose', 2,
                  {'Loading Rear Doors': 0.0, 'Cab Open': 75.0},
                  'Open the driver cab door'),
        ),
        to_js=lambda v: {
            'color': CAR_COLOR_TO_JS[v['color']],
            'cargoOpen': round(v['cargo_open'] / 100.0, 4),
            'doorOpen': round(v['door_open'] / 100.0, 4),
        },
        allow_joinery=(
            ('driverDoorBelt', 'frontCornerBelt'),
            ('driverDoorBelt', 'frontCornerPanelL'),
        ),
        post_build=_delivery_van_post_build,
        sources=('Mid-20th-century European two-tone tradesman delivery van proportions',),
        group_tag='vehicles_railways',
    ))

    specs.append(ObjectSpec(
        kind='city_bus',
        label='Municipal City Bus',
        home=VEHICLES_HOME,
        subgroup='Transit',
        route='vehicles/createCityBus',
        factory='createCityBus',
        default_preset='Harbour Blue Bus',
        fields=(
            Field('color', 'Lower Livery', 'choice', CAR_COLORS, 'Oxford Navy', 'Finish', 2,
                  {'Boarding Stop': 'Burgundy Maroon', 'Turning Corner': 'Forest Green'},
                  'Select municipal bus lower enamel colour'),
            Field('doors_open', 'Folding Doors', '%', (0.0, 100.0), 0.0, 'Pose', 2,
                  {'Boarding Stop': 100.0, 'Turning Corner': 0.0},
                  'Open the curbside passenger boarding doors'),
            Field('steer', 'Front Steer', 'rad', (-0.38, 0.38), 0.0, 'Pose', 2,
                  {'Boarding Stop': 0.0, 'Turning Corner': 0.28},
                  'Turn the front axle wheels'),
        ),
        to_js=lambda v: {
            'color': CAR_COLOR_TO_JS[v['color']],
            'doorsOpen': round(v['doors_open'] / 100.0, 4),
            'steer': round(v['steer'], 5),
        },
        allow_joinery=(('beltRail', 'doorLeafLowR'),),
        sources=('Mid-20th-century single-deck European municipal transit bus proportions',),
        group_tag='vehicles_railways',
    ))

    specs.append(ObjectSpec(
        kind='harbor_launch',
        label='Timber Harbour Launch',
        home=VEHICLES_HOME,
        subgroup='Watercraft',
        route='vehicles/createHarborLaunch',
        factory='createHarborLaunch',
        default_preset='White & Mahogany Launch',
        fields=(
            Field('hull_color', 'Hull Paint', 'choice', CAR_COLORS, 'Cream Ivory', 'Finish', 2,
                  {'Port Helm Navy': 'Oxford Navy', 'Green Tender': 'Forest Green'},
                  'Select painted carvel hull colour'),
            Field('rudder', 'Rudder Angle', 'rad', (-0.52, 0.52), 0.0, 'Pose', 2,
                  {'Port Helm Navy': 0.35, 'Green Tender': -0.25},
                  'Turn the stern rudder blade'),
        ),
        to_js=lambda v: {'hullColor': CAR_COLOR_TO_JS[v['hull_color']], 'rudder': round(v['rudder'], 5)},
        sources=('Classic 5 m mahogany-decked passenger harbour launch with brass cabin fittings',),
        group_tag='vehicles_railways',
    ))

    c10_map = {
        'railway_track': (
            'Ballasted Timber Track',
            {'Grooved Street Tramway': 'Dark Slate Grooved Tramway', 'Stone Viaduct Track': 'Warm Sandstone Stone Viaduct'},
            {
                'Dark Slate Grooved Tramway': {'finish': M('castIron'), 'second_colour': COL_SLATE},
                'Warm Sandstone Stone Viaduct': {'finish': M('oak'), 'main_colour': COL_SAND},
            },
        ),
        'steam_locomotive': (
            'Brunswick Green Steam Locomotive',
            {'Crimson Lake Passenger': 'Crimson Lake & Brass Trim', 'Black Freight': 'Soot Black & Weathered Iron'},
            {
                'Crimson Lake & Brass Trim': {'second_colour': COL_GOLD},
                'Soot Black & Weathered Iron': {'finish': M('castIron'), 'second_colour': COL_CHARCOAL},
            },
        ),
        'coal_tender': (
            'Brunswick Green Coal Tender',
            {'Crimson Lake Tender': 'Crimson Lake & Brass Trim', 'Soot Black Tender': 'Soot Black Iron Tender'},
            {
                'Crimson Lake & Brass Trim': {'second_colour': COL_GOLD},
                'Soot Black Iron Tender': {'finish': M('castIron'), 'second_colour': COL_CHARCOAL},
            },
        ),
        'electric_train': (
            'Crimson-Stripe Lead Cab, Closed',
            {'Cobalt Commuter Open': 'Cobalt-Stripe Cab, Doors Open', 'Middle Coach': 'Stainless Coach, Half Open'},
            {
                'Cobalt-Stripe Cab, Doors Open': {'second_colour': COL_COBALT},
                'Stainless Coach, Half Open': {'finish': M('stainless'), 'second_colour': COL_CRIMSON},
            },
        ),
        'heritage_electric_loco': (
            'Heritage Electric, Mid Pantograph',
            {'Low Tunnel Wire': 'Crimson Enamel, Low Pantograph', 'High Mainline Wire': 'Deep Forest Enamel, High Wire'},
            {
                'Crimson Enamel, Low Pantograph': {'finish': M('plasticGloss'), 'main_colour': COL_OXBLOOD, 'second_colour': COL_CREAM},
                'Deep Forest Enamel, High Wire': {'finish': M('plasticGloss'), 'main_colour': COL_FOREST, 'second_colour': COL_GOLD},
            },
        ),
        'passenger_coach': (
            'Vintage Clerestory Coach, Closed',
            {'Modern Intercity': 'Brushed Stainless Intercity Coach', 'Boarding Clerestory': 'Mahogany Clerestory, Doors Open'},
            {
                'Brushed Stainless Intercity Coach': {'finish': M('stainless'), 'second_colour': COL_NAVY},
                'Mahogany Clerestory, Doors Open': {'finish': M('mahogany'), 'second_colour': COL_GOLD},
            },
        ),
        'freight_wagon': (
            'Timber Boxcar, Closed Doors',
            {'Open Coal Gondola': 'Black Cast-Iron Open Gondola', 'Open-Door Boxcar': 'Dark Walnut Boxcar, Doors Open'},
            {
                'Black Cast-Iron Open Gondola': {'finish': M('castIron'), 'second_colour': COL_CHARCOAL},
                'Dark Walnut Boxcar, Doors Open': {'finish': M('walnut'), 'second_colour': COL_OXBLOOD},
            },
        ),
        'bicycle': (
            'Racing Green Roadster',
            {'Parked Burgundy': 'Burgundy Frame, Kickstand Down', 'Turned Cobalt': 'Cobalt & Brass, Turned Bars'},
            {
                'Burgundy Frame, Kickstand Down': {'second_colour': COL_CREAM},
                'Cobalt & Brass, Turned Bars': {'second_colour': COL_GOLD},
            },
        ),
        'handcart': (
            'Warm Oak Market Handcart',
            {'Dark Walnut Cart': 'Dark Walnut & Iron Cart', 'Weathered Pine': 'Pale Pine & Brass Cart'},
            {
                'Dark Walnut & Iron Cart': {'finish': M('walnut'), 'second_colour': COL_CHARCOAL},
                'Pale Pine & Brass Cart': {'finish': M('oak'), 'second_colour': COL_GOLD},
            },
        ),
        'tram_car': (
            'Burgundy & Cream Tramcar',
            {'Harbour Navy Tram': 'Deep Navy Tram, Half Collector', 'Forest Park Line': 'Forest Green Tram, Low Collector'},
            {
                'Deep Navy Tram, Half Collector': {'second_colour': COL_IVORY},
                'Forest Green Tram, Low Collector': {'second_colour': COL_GOLD},
            },
        ),
        'rowboat': (
            'Cedar Clinker Rowboat, Oars Out',
            {'Oars Shipped': 'Dark Walnut Hull, Oars Shipped', 'Mid-Stroke': 'Warm Oak Hull, Mid-Stroke'},
            {
                'Dark Walnut Hull, Oars Shipped': {'finish': M('walnut'), 'second_colour': COL_CREAM},
                'Warm Oak Hull, Mid-Stroke': {'finish': M('oak'), 'second_colour': COL_AMBER},
            },
        ),
        'parked_car': (
            'Slate Petrol Touring Saloon',
            {'Burgundy Door Open': 'Burgundy & Cream, Door Open', 'Oxford Turned': 'Oxford Navy, Turned Wheels'},
            {
                'Burgundy & Cream, Door Open': {'second_colour': COL_CREAM},
                'Oxford Navy, Turned Wheels': {'second_colour': COL_SLATE},
            },
        ),
        'horse_carriage': (
            'Navy Brougham With Horse',
            {'Unattended Carriage': 'Forest Green Carriage, No Horse', 'Open Coach Door': 'Burgundy Carriage, Doors Open'},
            {
                'Forest Green Carriage, No Horse': {'second_colour': COL_GOLD},
                'Burgundy Carriage, Doors Open': {'second_colour': COL_CREAM},
            },
        ),
        'motor_scooter': (
            'Forest Green Motor Scooter',
            {'Cream Parked': 'Cream Ivory, Center Stand Down', 'Burgundy Turned': 'Burgundy Enamel, Turned Bars'},
            {
                'Cream Ivory, Center Stand Down': {'second_colour': COL_WALNUT},
                'Burgundy Enamel, Turned Bars': {'second_colour': COL_CREAM},
            },
        ),
        'delivery_van': (
            'Cream Panel Van, Closed',
            {'Loading Rear Doors': 'Forest Green Van, Rear Open', 'Cab Open': 'Navy Van, Cab Door Open'},
            {
                'Forest Green Van, Rear Open': {'second_colour': COL_CREAM},
                'Navy Van, Cab Door Open': {'second_colour': COL_GOLD},
            },
        ),
        'city_bus': (
            'Navy Municipal Bus, Closed',
            {'Boarding Stop': 'Burgundy Bus, Doors Open', 'Turning Corner': 'Forest Green Bus, Turned Wheels'},
            {
                'Burgundy Bus, Doors Open': {'second_colour': COL_CREAM},
                'Forest Green Bus, Turned Wheels': {'second_colour': COL_IVORY},
            },
        ),
        'harbor_launch': (
            'Cream & Mahogany Launch',
            {'Port Helm Navy': 'Deep Navy & Brass, Helm Port', 'Green Tender': 'Forest Green & Oak, Helm Starboard'},
            {
                'Deep Navy & Brass, Helm Port': {'second_colour': COL_GOLD},
                'Forest Green & Oak, Helm Starboard': {'second_colour': COL_MAHOGANY},
            },
        ),
    }
    return [
        enrich_spec(
            s, Field, palette=FINISH_VEHICLE,
            default_preset=c10_map[s.kind][0],
            rename_existing=c10_map[s.kind][1],
            presets_map=c10_map[s.kind][2],
        )
        for s in specs
    ]
