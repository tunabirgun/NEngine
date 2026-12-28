# SPDX-License-Identifier: GPL-3.0-or-later
"""Option tables, measured limits and sourced presets for all 24 tables, desks, cabinets and shelves."""
from math import ceil, floor, degrees, radians

from .finishes import (
    COL_CHARCOAL, COL_CREAM, COL_GOLD, COL_OXBLOOD, COL_PEWTER, COL_WALNUT,
    FINISH_WOOD, M, enrich_spec,
)
from .objects import COVER_TO_JS, METAL_TO_JS, WOOD_TO_JS, ObjectSpec

TABLES_HOME = 'Furniture/Tables and desks'
STORAGE_HOME = 'Furniture/Storage'

WOODS = ('Oak', 'Walnut', 'Mahogany', 'Ebony', 'Pine', 'Bamboo')
METALS = ('Chrome', 'Stainless', 'Steel', 'Brass', 'Dark Bronze', 'Cast Iron', 'Silver')
COVERS_COUNTER = ('Navy Slate', 'Oxblood', 'Olive', 'Wool Twill', 'Linen', 'Charcoal', 'Parchment', 'Taupe')

SURFACE_WOODS = ('Mahogany', 'Walnut', 'Dark Oak', 'Ebony', 'Aged Cherry', 'Pine')
SURFACE_WOOD_TO_JS = {
    'Mahogany': 'mahogany',
    'Walnut': 'walnut',
    'Dark Oak': 'dark_oak',
    'Ebony': 'ebony',
    'Aged Cherry': 'aged_cherry',
    'Pine': 'pine',
}

BLOTTERS = ('Oxblood', 'Forest Green', 'Cognac', 'Midnight', 'Ebony')
BLOTTER_TO_JS = {
    'Oxblood': 'oxblood',
    'Forest Green': 'forest',
    'Cognac': 'cognac',
    'Midnight': 'midnight',
    'Ebony': 'ebony',
}

PEDESTAL_MATERIALS = ('Ashlar Stone', 'Marble', 'Sandstone', 'Slate', 'Plaster', 'Terrazzo', 'Walnut', 'Oak')
PEDESTAL_MATERIAL_TO_JS = {
    'Ashlar Stone': 'ashlar',
    'Marble': 'marble',
    'Sandstone': 'sandstone',
    'Slate': 'slate',
    'Plaster': 'plaster',
    'Terrazzo': 'terrazzo',
    'Walnut': 'walnut',
    'Oak': 'oak',
}

COUNTER_TIERS = ('30 in (Dining)', '36 in (Counter)', '42 in (Bar)')
COUNTER_TIER_TO_JS = {
    '30 in (Dining)': 30,
    '36 in (Counter)': 36,
    '42 in (Bar)': 42,
}
COUNTER_TIER_HEIGHT = {
    '30 in (Dining)': 0.762,
    '36 in (Counter)': 0.914,
    '42 in (Bar)': 1.067,
}


def _safe_dim_limits(base_dim, scale_lo, scale_hi):
    lo = ceil(base_dim * scale_lo * 1000.0 + 0.25) / 1000.0
    hi = floor(base_dim * scale_hi * 1000.0 - 0.25) / 1000.0
    return (round(lo, 3), round(hi, 3))


def _with_default(choices, default):
    return choices if default in choices else (default, *choices)


def _scaled_table_spec(
    Field,
    *,
    kind,
    label,
    subgroup,
    factory,
    default_preset,
    base_width,
    scale_range,
    width_presets,
    width_tip,
    sources,
    wood=None,
    metal=None,
    width_label='Width',
):
    w_def = round(base_width, 3)
    w_lim = _safe_dim_limits(base_width, *scale_range)
    fields = [
        Field('width', width_label, 'm', w_lim, w_def, 'Size', 2, width_presets, width_tip),
    ]
    if wood is not None:
        w_def_lbl, w_pre = wood
        fields.append(Field('wood', 'Timber', 'choice', _with_default(WOODS, w_def_lbl), w_def_lbl,
                            'Finish', 2, w_pre, 'Select the timber species for the top and frame'))
    if metal is not None:
        m_def_lbl, m_pre = metal
        fields.append(Field('metal', 'Metal', 'choice', _with_default(METALS, m_def_lbl), m_def_lbl,
                            'Finish', 2, m_pre, 'Select the metal finish for the legs and hardware'))

    def to_js(v):
        opts = {}
        if abs(v['width'] - w_def) > 1e-6:
            opts['scale'] = round(v['width'] / base_width, 6)
        if wood is not None:
            opts['wood'] = WOOD_TO_JS[v['wood']]
        if metal is not None:
            opts['metal'] = METAL_TO_JS[v['metal']]
        return opts

    return ObjectSpec(
        kind=kind,
        label=label,
        home=TABLES_HOME,
        subgroup=subgroup,
        route=f'tables/{factory}',
        factory=factory,
        default_preset=default_preset,
        fields=tuple(fields),
        to_js=to_js,
        measure={'width': ('x', 1.0)},
        sources=sources,
        group_tag='tables_storage',
    )


def _workbench_seat_vise(_K, root, _values):
    """Close the 10 mm air gap in JS furniture.js between the front vise jaw and the oak benchtop."""
    def visit(o):
        if getattr(o, 'isMesh', False) and (o.name or '').rsplit('.', 1)[-1] in ('viseJaw', 'viseScrew', 'viseBar'):
            o.position.z -= 0.012
    root.traverseVisible(visit)


def _gothic_bookcase_seat_cornice(_K, root, _values):
    """Seat the cornice and corner pinnacles flush onto the frieze/sides (closes 13 mm gap in JS gothic_study.js)."""
    def visit(o):
        if getattr(o, 'isMesh', False) and (o.name or '').rsplit('.', 1)[-1] in ('cornice', 'pinnacleL', 'pinnacleR'):
            o.position.y -= 0.020
    root.traverseVisible(visit)


def build_tables_storage_specs(Field):
    """Return all 24 ObjectSpec rows for Tables, Desks, Cabinets and Shelves."""
    specs = []

    # ── Tables & Desks from seating/tables.js (6) ────────────────────────────

    specs.append(_scaled_table_spec(
        Field,
        kind='kang_table',
        label='Kang Floor Table',
        subgroup='Tables',
        factory='createKangTable',
        default_preset='Ming Rosewood (CMA 1964.228)',
        base_width=0.972,
        scale_range=(0.88, 1.12),
        width_presets={'Compact Tea': 0.875, 'Long Pavilion': 1.065},
        width_tip='Set the overall length of the low kang table top',
        wood=('Mahogany', {'Compact Tea': 'Walnut', 'Long Pavilion': 'Ebony'}),
        sources=('The Cleveland Museum of Art, Low table (kang zhuo), 1600s–1700s, 1964.228',),
    ))

    specs.append(_scaled_table_spec(
        Field,
        kind='art_nouveau_desk',
        label='Art Nouveau Desk',
        subgroup='Desks & Benches',
        factory='createArtNouveauDesk',
        default_preset='Guimard 1899 (MoMA 310.1949)',
        base_width=2.5397,
        scale_range=(0.946, 1.036),
        width_presets={'Study Walnut': 2.435, 'Salon Mahogany': 2.615},
        width_tip='Set the overall span across the swept Art Nouveau desktop',
        wood=('Oak', {'Study Walnut': 'Walnut', 'Salon Mahogany': 'Mahogany'}),
        sources=('The Museum of Modern Art, Hector Guimard, Desk, ca. 1899, 310.1949.a-c',),
    ))

    specs.append(_scaled_table_spec(
        Field,
        kind='round_table',
        label='Round Steel-Leg Table',
        subgroup='Tables',
        factory='createRoundTable',
        default_preset='Danish 1952 (MoMA 139.1955)',
        base_width=1.206,
        scale_range=(0.980, 1.117),
        width_presets={'Bistro Ebony': 1.185, 'Conference Walnut': 1.335},
        width_tip='Set the diameter of the circular tabletop',
        width_label='Diameter',
        wood=('Oak', {'Bistro Ebony': 'Ebony', 'Conference Walnut': 'Walnut'}),
        metal=('Chrome', {'Bistro Ebony': 'Cast Iron', 'Conference Walnut': 'Stainless'}),
        sources=('The Museum of Modern Art, Arne Jacobsen, Table, ca. 1952, 139.1955',),
    ))

    specs.append(_scaled_table_spec(
        Field,
        kind='accessible_table',
        label='Accessible Work Table',
        subgroup='Tables',
        factory='createAccessibleTable',
        default_preset='ADA Standard (1.40 m)',
        base_width=1.400,
        scale_range=(0.949, 1.036),
        width_presets={'Compact Study': 1.335, 'Wide Studio': 1.445},
        width_tip='Set the overall tabletop width while keeping full wheelchair knee clearance',
        wood=('Oak', {'Compact Study': 'Pine', 'Wide Studio': 'Walnut'}),
        metal=('Cast Iron', {'Compact Study': 'Steel', 'Wide Studio': 'Dark Bronze'}),
        sources=('US Access Board (2010), ADA Standards, section 902 (dining and work surfaces)',),
    ))

    specs.append(ObjectSpec(
        kind='seated_counter',
        label='Seated Counter',
        home=TABLES_HOME,
        subgroup='Desks & Benches',
        route='tables/createSeatedCounter',
        factory='createSeatedCounter',
        default_preset='Counter Height (36 in)',
        fields=(
            Field('tier', 'Counter Tier', 'choice', COUNTER_TIERS, '36 in (Counter)', 'Size', 2,
                  {'Dining Height (30 in)': '30 in (Dining)', 'Bar Height (42 in)': '42 in (Bar)'},
                  'Choose the standard NKBA height, knee overhang and foot rail'),
            Field('wood', 'Top Timber', 'choice', WOODS, 'Walnut', 'Finish', 2,
                  {'Dining Height (30 in)': 'Oak', 'Bar Height (42 in)': 'Mahogany'},
                  'Select the timber for the slab top and end gables'),
            Field('cover', 'Cabinet Panels', 'choice', COVERS_COUNTER, 'Navy Slate', 'Finish', 2,
                  {'Dining Height (30 in)': 'Parchment', 'Bar Height (42 in)': 'Oxblood'},
                  'Select the colour for the recessed front panels'),
            Field('metal', 'Foot Rail Metal', 'choice', METALS, 'Brass', 'Finish', 3,
                  {'Bar Height (42 in)': 'Chrome'},
                  'Select the metal for the foot rail and turned brackets on 36 and 42 in tiers'),
        ),
        to_js=lambda v: {
            'tier': COUNTER_TIER_TO_JS[v['tier']],
            'wood': WOOD_TO_JS[v['wood']],
            'cover': COVER_TO_JS[v['cover']],
            'metal': METAL_TO_JS[v['metal']],
        },
        sources=('National Kitchen & Bath Association (NKBA), Kitchen Planning Guidelines (30, 36 and 42 in tiers)',),
        group_tag='tables_storage',
    ))

    specs.append(ObjectSpec(
        kind='standing_desk',
        label='Standing Desk',
        home=TABLES_HOME,
        subgroup='Desks & Benches',
        route='tables/createStandingDesk',
        factory='createStandingDesk',
        default_preset='Precision Standing (1.05 m)',
        fields=(
            Field('height', 'Desk Height', 'm', (0.75, 1.09), 1.05, 'Size', 2,
                  {'Seated Work (0.76 m)': 0.76, 'Heavy Standing (0.94 m)': 0.94},
                  'Raise or lower the telescoping columns between seated and standing work'),
            Field('wood', 'Desktop Timber', 'choice', WOODS, 'Oak', 'Finish', 2,
                  {'Seated Work (0.76 m)': 'Walnut', 'Heavy Standing (0.94 m)': 'Pine'},
                  'Select the timber finish of the work surface'),
            Field('metal', 'Column Frame', 'choice', METALS, 'Cast Iron', 'Finish', 2,
                  {'Seated Work (0.76 m)': 'Steel', 'Heavy Standing (0.94 m)': 'Chrome'},
                  'Select the finish of the telescoping legs and crossbar'),
        ),
        to_js=lambda v: {
            'topY': v['height'],
            'wood': WOOD_TO_JS[v['wood']],
            'metal': METAL_TO_JS[v['metal']],
        },
        measure={'height': ('z', 1.0)},
        sources=('Openshaw & Taylor (2006), BIFMA Ergonomics and Design (0.75–1.09 m height-adjustable work range)',),
        group_tag='tables_storage',
    ))

    # ── Sculpted Artisan Tables & Writing Desk from artisan_tables.js (5) ───

    specs.append(ObjectSpec(
        kind='gothic_writing_desk',
        label='Gothic Writing Desk',
        home=TABLES_HOME,
        subgroup='Desks & Benches',
        route='artisan_table/createGothicWritingDesk',
        factory='createGothicWritingDesk',
        default_preset='Victorian Mahogany',
        fields=(
            Field('width', 'Width', 'm', (1.20, 2.00), 1.4424, 'Size', 2,
                  {'Compact Study': 1.2424, 'Grand Library': 1.7624},
                  'Set the overall width across the desktop and twin pedestals'),
            Field('depth', 'Depth', 'm', (0.68, 0.98), 0.7824, 'Size', 2,
                  {'Compact Study': 0.7024, 'Grand Library': 0.8824},
                  'Set the front-to-back depth of the writing top'),
            Field('height', 'Height', 'm', (0.72, 0.80), 0.76, 'Size', 2,
                  {'Compact Study': 0.74, 'Grand Library': 0.78},
                  'Set the writing height above the floor (keeps >= 220 mm seated knee clearance)'),
            Field('wood', 'Timber', 'choice', SURFACE_WOODS, 'Mahogany', 'Finish', 2,
                  {'Compact Study': 'Walnut', 'Grand Library': 'Dark Oak'},
                  'Select the cabinetmaking timber species'),
            Field('blotter', 'Leather Blotter', 'choice', BLOTTERS, 'Oxblood', 'Finish', 3,
                  {'Compact Study': 'Forest Green', 'Grand Library': 'Midnight'},
                  'Select the inlaid gilt-tooled leather writing surface colour'),
        ),
        to_js=lambda v: {
            'width': round(v['width'] - 0.0024, 6),
            'depth': round(v['depth'] - 0.0024, 6),
            'topY': v['height'],
            'wood': SURFACE_WOOD_TO_JS[v['wood']],
            'blotter': BLOTTER_TO_JS[v['blotter']],
        },
        measure={'width': ('x', 1.0), 'depth': ('y', 1.0), 'height': ('z', 1.0)},
        sources=('19th-century European Gothic Revival twin-pedestal library desk proportions',),
        group_tag='tables_storage',
    ))

    specs.append(ObjectSpec(
        kind='gothic_library_table',
        label='Gothic Library Table',
        home=TABLES_HOME,
        subgroup='Tables',
        route='artisan_table/createArtisanTable',
        factory='createArtisanTable',
        default_preset='Dark Oak Reading',
        fields=(
            Field('width', 'Length', 'm', (1.30, 2.80), 1.90, 'Size', 2,
                  {'Study Table': 1.45, 'Hall Reading': 2.50},
                  'Set the overall length of the plank top between ends'),
            Field('depth', 'Width', 'm', (0.74, 1.20), 0.92, 'Size', 2,
                  {'Study Table': 0.82, 'Hall Reading': 1.08},
                  'Set the depth across the table for opposite readers'),
            Field('height', 'Height', 'm', (0.71, 0.78), 0.75, 'Size', 2,
                  {'Study Table': 0.74, 'Hall Reading': 0.76},
                  'Set the tabletop height above the floor'),
            Field('wood', 'Timber', 'choice', SURFACE_WOODS, 'Dark Oak', 'Finish', 2,
                  {'Study Table': 'Walnut', 'Hall Reading': 'Mahogany'},
                  'Select the timber species for the plank top and turned baluster legs'),
        ),
        to_js=lambda v: {
            'style': 'gothic_library',
            'width': v['width'],
            'depth': v['depth'],
            'topY': v['height'],
            'wood': SURFACE_WOOD_TO_JS[v['wood']],
        },
        measure={'width': ('x', 1.0), 'depth': ('y', 1.0), 'height': ('z', 1.0)},
        sources=('19th-century Gothic Revival baluster-leg library table joinery proportions',),
        group_tag='tables_storage',
    ))

    specs.append(ObjectSpec(
        kind='refectory_oak_table',
        label='Refectory Oak Table',
        home=TABLES_HOME,
        subgroup='Tables',
        route='artisan_table/createArtisanTable',
        factory='createArtisanTable',
        default_preset='Cloister Trestle',
        fields=(
            Field('width', 'Length', 'm', (1.50, 3.40), 2.198, 'Size', 2,
                  {'Farmhouse': 1.798, 'Banquet Hall': 3.098},
                  'Set the overall length across the breadboard-cleated oak top'),
            Field('depth', 'Width', 'm', (0.86, 1.15), 0.90, 'Size', 2,
                  {'Farmhouse': 0.88, 'Banquet Hall': 1.05},
                  'Set the front-to-back width of the oak slab'),
            Field('height', 'Height', 'm', (0.72, 0.78), 0.76, 'Size', 2,
                  {'Farmhouse': 0.75, 'Banquet Hall': 0.77},
                  'Set the surface height of the oak top'),
            Field('wood', 'Timber', 'choice', SURFACE_WOODS, 'Dark Oak', 'Finish', 2,
                  {'Farmhouse': 'Pine', 'Banquet Hall': 'Walnut'},
                  'Select the timber for the plank top, trestle standards and keyed stretcher'),
        ),
        to_js=lambda v: {
            'style': 'refectory_oak',
            'width': round(v['width'] + 0.002, 6),
            'depth': v['depth'],
            'topY': v['height'],
            'wood': SURFACE_WOOD_TO_JS[v['wood']],
        },
        measure={'width': ('x', 1.0), 'depth': ('y', 1.0), 'height': ('z', 1.0)},
        sources=('16th–18th century European keyed-trestle oak refectory table proportions',),
        group_tag='tables_storage',
    ))

    specs.append(ObjectSpec(
        kind='parlor_side_table',
        label='Parlor Side Table',
        home=TABLES_HOME,
        subgroup='Tables',
        route='artisan_table/createArtisanTable',
        factory='createArtisanTable',
        default_preset='Aged Cherry Parlor',
        fields=(
            Field('width', 'Width', 'm', (0.46, 0.86), 0.622, 'Size', 2,
                  {'Lamp Stand': 0.482, 'Console Side': 0.802},
                  'Set the overall width across the brass-inlaid top'),
            Field('depth', 'Depth', 'm', (0.38, 0.66), 0.482, 'Size', 2,
                  {'Lamp Stand': 0.422, 'Console Side': 0.562},
                  'Set the front-to-back depth of the tabletop'),
            Field('height', 'Height', 'm', (0.56, 0.74), 0.66, 'Size', 2,
                  {'Lamp Stand': 0.60, 'Console Side': 0.72},
                  'Set the tabletop height above the brass-sabot feet'),
            Field('wood', 'Timber', 'choice', SURFACE_WOODS, 'Aged Cherry', 'Finish', 2,
                  {'Lamp Stand': 'Mahogany', 'Console Side': 'Walnut'},
                  'Select the timber for the top, frieze drawer, undershelf and turned legs'),
        ),
        to_js=lambda v: {
            'style': 'parlor_side',
            'width': round(v['width'] - 0.002, 6),
            'depth': round(v['depth'] - 0.002, 6),
            'topY': v['height'],
            'wood': SURFACE_WOOD_TO_JS[v['wood']],
        },
        measure={'width': ('x', 1.0), 'depth': ('y', 1.0), 'height': ('z', 1.0)},
        sources=('19th-century British and French parlor side table proportions with brass sabots',),
        group_tag='tables_storage',
    ))

    specs.append(ObjectSpec(
        kind='study_round_table',
        label='Round Pedestal Study Table',
        home=TABLES_HOME,
        subgroup='Tables',
        route='artisan_table/createArtisanTable',
        factory='createArtisanTable',
        default_preset='Regency Walnut',
        fields=(
            Field('diameter', 'Diameter', 'm', (0.80, 1.50), 1.04, 'Size', 2,
                  {'Tea Pedestal': 0.86, 'Dining Round': 1.36},
                  'Set the diameter of the bullnose-moulded circular top'),
            Field('height', 'Height', 'm', (0.70, 0.78), 0.74, 'Size', 2,
                  {'Tea Pedestal': 0.72, 'Dining Round': 0.76},
                  'Set the height of the circular tabletop'),
            Field('wood', 'Timber', 'choice', SURFACE_WOODS, 'Walnut', 'Finish', 2,
                  {'Tea Pedestal': 'Mahogany', 'Dining Round': 'Dark Oak'},
                  'Select the timber for the circular top, turned column and cabriole legs'),
        ),
        to_js=lambda v: {
            'style': 'study_round',
            'diameter': v['diameter'],
            'topY': v['height'],
            'wood': SURFACE_WOOD_TO_JS[v['wood']],
        },
        measure={'diameter': ('x', 1.0), 'height': ('z', 1.0)},
        sources=('19th-century Regency and Victorian central-pedestal round table proportions',),
        group_tag='tables_storage',
    ))

    # ── Furniture Catalog Tables, Desks & Stands from furniture.js (6) ───────

    specs.append(ObjectSpec(
        kind='executive_desk',
        label='Executive Desk',
        home=TABLES_HOME,
        subgroup='Desks & Benches',
        route='furniture/createExecutiveDesk',
        factory='createExecutiveDesk',
        default_preset='Standard Pedestal',
        fields=(
            Field('width', 'Width', 'm', (1.20, 2.20), 1.603, 'Size', 2,
                  {'Clerk Compact': 1.303, 'Director Wide': 2.003},
                  'Set the overall width across the brass-banded desktop'),
            Field('depth', 'Depth', 'm', (0.64, 1.05), 0.803, 'Size', 2,
                  {'Clerk Compact': 0.703, 'Director Wide': 0.943},
                  'Set the front-to-back desktop depth'),
            Field('height', 'Height', 'm', (0.71, 0.80), 0.76, 'Size', 2,
                  {'Clerk Compact': 0.74, 'Director Wide': 0.78},
                  'Set the writing height above the floor'),
        ),
        to_js=lambda v: {
            'width': round(v['width'] - 0.003, 6),
            'depth': round(v['depth'] - 0.003, 6),
            'topY': v['height'],
        },
        measure={'width': ('x', 1.0), 'depth': ('y', 1.0), 'height': ('z', 1.0)},
        sources=('Late 19th–mid 20th century British and American twin-pedestal office desk standards',),
        group_tag='tables_storage',
    ))

    specs.append(ObjectSpec(
        kind='seminar_table',
        label='Seminar Table',
        home=TABLES_HOME,
        subgroup='Tables',
        route='furniture/createSeminarTable',
        factory='createSeminarTable',
        default_preset='Eight-Seat Hall',
        fields=(
            Field('width', 'Length', 'm', (1.30, 3.60), 2.40, 'Size', 2,
                  {'Four-Seat Study': 1.60, 'Long Conference': 3.20},
                  'Set the overall length between the table ends'),
            Field('depth', 'Width', 'm', (0.72, 1.30), 1.00, 'Size', 2,
                  {'Four-Seat Study': 0.84, 'Long Conference': 1.18},
                  'Set the depth across the tabletop'),
            Field('height', 'Height', 'm', (0.70, 0.78), 0.74, 'Size', 2,
                  {'Four-Seat Study': 0.73, 'Long Conference': 0.76},
                  'Set the tabletop height above the floor'),
        ),
        to_js=lambda v: {'width': v['width'], 'depth': v['depth'], 'topY': v['height']},
        measure={'width': ('x', 1.0), 'depth': ('y', 1.0), 'height': ('z', 1.0)},
        sources=('European university seminar and conference table ergonomics (EN 1729 / BIFMA)',),
        group_tag='tables_storage',
    ))

    specs.append(ObjectSpec(
        kind='drafting_bench',
        label='Drafting Bench',
        home=TABLES_HOME,
        subgroup='Desks & Benches',
        route='furniture/createDraftingBench',
        factory='createDraftingBench',
        default_preset='Architect Studio',
        fields=(
            Field('width', 'Width', 'm', (1.05, 2.00), 1.50, 'Size', 2,
                  {'Sketch Compact': 1.15, 'Cartography Wide': 1.90},
                  'Set the width of the trestle bench and hinged drawing board'),
            Field('depth', 'Depth', 'm', (0.64, 0.96), 0.80, 'Size', 2,
                  {'Sketch Compact': 0.70, 'Cartography Wide': 0.92},
                  'Set the front-to-back depth of the bench top'),
            Field('ledge_height', 'Ledge Height', 'm', (0.86, 1.04), 0.92, 'Size', 2,
                  {'Sketch Compact': 0.88, 'Cartography Wide': 0.98},
                  'Set the standing height of the level front tool ledge'),
            Field('tilt', 'Board Tilt', 'rad', (radians(5), radians(42)), radians(18), 'Pose', 2,
                  {'Sketch Compact': radians(10), 'Cartography Wide': radians(30)},
                  'Tilt the hinged drawing board and extend its brass support strut'),
        ),
        to_js=lambda v: {
            'width': v['width'],
            'depth': v['depth'],
            'topY': v['ledge_height'],
            'tiltDeg': round(degrees(v['tilt']), 4),
        },
        measure={'width': ('x', 1.0), 'depth': ('y', 1.0)},
        sources=('19th–20th century European architectural trestle drafting bench proportions',),
        group_tag='tables_storage',
    ))

    specs.append(ObjectSpec(
        kind='workbench',
        label="Joiner's Workbench",
        home=TABLES_HOME,
        subgroup='Desks & Benches',
        route='furniture/createWorkbench',
        factory='createWorkbench',
        default_preset='Cabinetmaker 2.0 m',
        fields=(
            Field('width', 'Length', 'm', (1.30, 2.80), 2.00, 'Size', 2,
                  {'Small Shop': 1.50, 'Timber Framing': 2.60},
                  'Set the overall length of the heavy oak benchtop'),
            Field('depth', 'Top Depth', 'm', (0.58, 0.95), 0.75, 'Size', 2,
                  {'Small Shop': 0.65, 'Timber Framing': 0.86},
                  'Set the front-to-back depth of the slab top (excluding the front vise)'),
            Field('height', 'Height', 'm', (0.78, 1.02), 0.92, 'Size', 2,
                  {'Small Shop': 0.86, 'Timber Framing': 0.96},
                  'Set the benchtop working height above the floor'),
        ),
        to_js=lambda v: {'width': v['width'], 'depth': v['depth'], 'topY': v['height']},
        measure={'width': ('x', 1.0), 'height': ('z', 1.0)},
        post_build=_workbench_seat_vise,
        sources=('Traditional European joiner workbench proportions with face vise and lower shelf',),
        group_tag='tables_storage',
    ))

    specs.append(ObjectSpec(
        kind='lectern',
        label='Reading Lectern',
        home=TABLES_HOME,
        subgroup='Tables',
        route='furniture/createLectern',
        factory='createLectern',
        default_preset='Choir Reading',
        fields=(
            Field('height', 'Ledge Height', 'm', (1.00, 1.36), 1.20, 'Size', 2,
                  {'Seated Reader': 1.04, 'Tall Pulpit': 1.32},
                  'Set the height of the upper candle ledge above the stepped plinth'),
            Field('with_book', 'Open Folio', 'bool', (False, True), True, 'Detail', 2,
                  {'Seated Reader': True, 'Tall Pulpit': False},
                  'Place an open bound manuscript folio on the sloped reading rest'),
        ),
        to_js=lambda v: {'ledgeY': v['height'], 'withBook': bool(v['with_book'])},
        sources=('European ecclesiastical and lecture-hall column reading lectern proportions',),
        group_tag='tables_storage',
    ))

    specs.append(ObjectSpec(
        kind='specimen_pedestal',
        label='Specimen Pedestal',
        home=TABLES_HOME,
        subgroup='Tables',
        route='furniture/createSpecimenPedestal',
        factory='createSpecimenPedestal',
        default_preset='Neoclassical Ashlar',
        fields=(
            Field('width', 'Base Width', 'm', (0.36, 0.90), 0.48, 'Size', 2,
                  {'Tall Marble Plinth': 0.42, 'Low Gallery Block': 0.68},
                  'Set the overall square footprint width across the stepped foot'),
            Field('height', 'Height', 'm', (0.50, 1.50), 1.00, 'Size', 2,
                  {'Tall Marble Plinth': 1.24, 'Low Gallery Block': 0.64},
                  'Set the height from floor to the display cap'),
            Field('material', 'Material', 'choice', PEDESTAL_MATERIALS, 'Ashlar Stone', 'Finish', 2,
                  {'Tall Marble Plinth': 'Marble', 'Low Gallery Block': 'Sandstone'},
                  'Select the stone or timber material for the shaft and cap'),
        ),
        to_js=lambda v: {
            'width': round(v['width'] - 0.06, 6),
            'height': v['height'],
            'material': PEDESTAL_MATERIAL_TO_JS[v['material']],
        },
        measure={'width': ('x', 1.0), 'height': ('z', 1.0)},
        sources=('18th–19th century neoclassical museum gallery sculpture pedestal proportions',),
        group_tag='tables_storage',
    ))

    # ── Storage: Bookcases, Shelves & Cabinets (7) ───────────────────────────

    specs.append(ObjectSpec(
        kind='open_bookcase',
        label='Open Bookcase',
        home=STORAGE_HOME,
        subgroup='Bookcases & Shelves',
        route='furniture/createBookcase',
        factory='createBookcase',
        default_preset='Five-Shelf Study',
        fields=(
            Field('width', 'Width', 'm', (0.58, 2.00), 1.04, 'Size', 2,
                  {'Low Credenza': 1.44, 'Tall Library': 1.64},
                  'Set the overall width across the projecting crown cornice'),
            Field('height', 'Height', 'm', (0.90, 2.60), 2.05, 'Size', 2,
                  {'Low Credenza': 1.05, 'Tall Library': 2.45},
                  'Set the overall height from floor to the top of the cornice'),
            Field('depth', 'Depth', 'm', (0.27, 0.50), 0.33, 'Size', 2,
                  {'Low Credenza': 0.35, 'Tall Library': 0.39},
                  'Set the overall front-to-back depth including the cornice'),
            Field('shelves', 'Shelves', 'count', (2, 8), 5, 'Construction', 2,
                  {'Low Credenza': 2, 'Tall Library': 7},
                  'Space this many walnut shelves evenly inside the carcass'),
        ),
        to_js=lambda v: {
            'width': round(v['width'] - 0.04, 6),
            'height': round(v['height'] - 0.05, 6),
            'depth': round(v['depth'] - 0.03, 6),
            'shelves': int(v['shelves']),
        },
        measure={'width': ('x', 1.0), 'depth': ('y', 1.0), 'height': ('z', 1.0)},
        sources=('18th–19th century European panelled open study bookcase proportions',),
        group_tag='tables_storage',
    ))

    specs.append(ObjectSpec(
        kind='gothic_bookcase',
        label='Gothic Carved Bookcase',
        home=STORAGE_HOME,
        subgroup='Bookcases & Shelves',
        route='gothic_study/createGothicBookcase',
        factory='createGothicBookcase',
        default_preset='Carved Walnut Study',
        fields=(
            Field('width', 'Width', 'm', (1.22, 1.54), 1.32, 'Size', 2,
                  {'Narrow Alcove': 1.24, 'Double Bay Empty': 1.50},
                  'Set the overall width across the carved Gothic cornice'),
            Field('height', 'Height', 'm', (2.60, 3.02), 2.743, 'Size', 2,
                  {'Narrow Alcove': 2.643, 'Double Bay Empty': 2.943},
                  'Set the overall height to the tips of the corner pinnacles'),
            Field('depth', 'Depth', 'm', (0.40, 0.58), 0.464, 'Size', 2,
                  {'Narrow Alcove': 0.424, 'Double Bay Empty': 0.504},
                  'Set the overall front-to-back depth across the cornice'),
            Field('shelves', 'Shelves', 'count', (4, 6), 5, 'Construction', 2,
                  {'Narrow Alcove': 4, 'Double Bay Empty': 6},
                  'Choose the number of graduated folio tiers above the cupboard'),
            Field('include_books', 'Filled With Folios', 'bool', (False, True), True, 'Detail', 2,
                  {'Double Bay Empty': False},
                  'Populate the graduated tiers with leather-bound antique folios'),
        ),
        to_js=lambda v: {
            'width': round(v['width'] - 0.08, 6),
            'height': round(v['height'] - 0.063, 6),
            'depth': round(v['depth'] - 0.064, 6),
            'shelves': int(v['shelves']),
            'includeBooks': bool(v['include_books']),
        },
        measure={'width': ('x', 1.0), 'depth': ('y', 1.0), 'height': ('z', 1.0)},
        post_build=_gothic_bookcase_seat_cornice,
        sources=('Victoria and Albert Museum, 19th-century Gothic Revival carved walnut bookcase proportions',),
        group_tag='tables_storage',
    ))

    def _bottle_shelf_to_js(v):
        cols = int(v['columns'])
        rows = int(v['rows'])
        pitches = [0.50, 0.47, 0.42, 0.40][:rows]
        snacks = []
        if v['snacks'] and cols >= 4:
            snacks = [
                {'row': 0, 'index': 1, 'kind': 'olives'},
                {'row': 0, 'index': cols - 2, 'kind': 'nuts'},
            ]
        return {'columns': cols, 'pitches': pitches, 'snacks': snacks}

    specs.append(ObjectSpec(
        kind='bottle_shelf',
        label='Back-Bar Bottle Shelf',
        home=STORAGE_HOME,
        subgroup='Bookcases & Shelves',
        route='hospitality/createBottleShelf',
        factory='createBottleShelf',
        default_preset='Full Back-Bar (21 Cols)',
        fields=(
            Field('columns', 'Bottle Columns', 'count', (4, 21), 21, 'Size', 2,
                  {'Bistro Bar (8 Cols)': 8, 'Parlor Cabinet (12 Cols)': 12},
                  'Set the number of spirit-bottle bays across the mirrored back-bar'),
            Field('rows', 'Shelf Tiers', 'count', (2, 4), 3, 'Size', 2,
                  {'Bistro Bar (8 Cols)': 2, 'Parlor Cabinet (12 Cols)': 4},
                  'Set the number of stacked oak and brass-lip bottle tiers'),
            Field('snacks', 'Snack Dishes', 'bool', (False, True), False, 'Detail', 2,
                  {'Bistro Bar (8 Cols)': True},
                  'Reserve two lower-shelf bays for olive and nut dishes'),
        ),
        to_js=_bottle_shelf_to_js,
        sources=('Late 19th–20th century European and American mirrored back-bar shelving proportions',),
        group_tag='tables_storage',
    ))

    specs.append(ObjectSpec(
        kind='vitrine_case',
        label='Museum Vitrine',
        home=STORAGE_HOME,
        subgroup='Cabinets & Vitrines',
        route='furniture/createVitrineCase',
        factory='createVitrineCase',
        default_preset='Gallery Standard',
        fields=(
            Field('width', 'Width', 'm', (0.55, 1.80), 0.90, 'Size', 2,
                  {'Pedestal Case': 0.60, 'Long Archive Case': 1.50},
                  'Set the width of the cabinet base and glass hood'),
            Field('depth', 'Depth', 'm', (0.36, 0.76), 0.50, 'Size', 2,
                  {'Pedestal Case': 0.50, 'Long Archive Case': 0.65},
                  'Set the front-to-back depth of the vitrine'),
            Field('deck_height', 'Deck Height', 'm', (0.65, 1.08), 0.90, 'Size', 2,
                  {'Pedestal Case': 0.96, 'Long Archive Case': 0.80},
                  'Set the height of the walnut display deck above the floor'),
            Field('hood_height', 'Glass Hood', 'm', (0.35, 1.00), 0.50, 'Size', 2,
                  {'Pedestal Case': 0.68, 'Long Archive Case': 0.45},
                  'Set the vertical height of the brass-framed clear-glass cover'),
        ),
        to_js=lambda v: {
            'width': v['width'],
            'depth': v['depth'],
            'deckY': v['deck_height'],
            'hood': v['hood_height'],
        },
        measure={'width': ('x', 1.0), 'depth': ('y', 1.0)},
        sources=('19th-century European natural history and museum brass-and-glass vitrine standards',),
        group_tag='tables_storage',
    ))

    specs.append(ObjectSpec(
        kind='drawer_cabinet',
        label='Three-Drawer Cabinet',
        home=STORAGE_HOME,
        subgroup='Cabinets & Vitrines',
        route='furniture/createDrawerCabinet',
        factory='createDrawerCabinet',
        default_preset='Closed Credenza',
        fields=(
            Field('width', 'Width', 'm', (0.55, 1.50), 0.90, 'Size', 2,
                  {'Bedside Chest': 0.62, 'Wide File Chest': 1.28},
                  'Set the overall width across the walnut cabinet top'),
            Field('depth', 'Body Depth', 'm', (0.36, 0.62), 0.48, 'Size', 2,
                  {'Bedside Chest': 0.42, 'Wide File Chest': 0.54},
                  'Set the front-to-back depth of the carcass'),
            Field('height', 'Height', 'm', (0.65, 1.05), 0.85, 'Size', 2,
                  {'Bedside Chest': 0.72, 'Wide File Chest': 0.94},
                  'Set the height of the top surface above the floor'),
            Field('top_drawer', 'Top Drawer', '%', (0.0, 100.0), 0.0, 'Pose', 2,
                  {'Wide File Chest': 55.0},
                  'Slide the upper oak drawer open along its runners'),
        ),
        to_js=lambda v: (
            {'width': v['width'], 'depth': v['depth'], 'topY': v['height']},
            {},
            {'setDrawer': (2, v['top_drawer'] / 100.0)},
        ),
        measure={'width': ('x', 1.0), 'height': ('z', 1.0)},
        sources=('18th–19th century European three-drawer walnut chest proportions',),
        group_tag='tables_storage',
    ))

    specs.append(ObjectSpec(
        kind='cabinet_unit',
        label='Two-Door Base Cabinet',
        home=STORAGE_HOME,
        subgroup='Cabinets & Vitrines',
        route='doors/createCabinetUnit',
        factory='createCabinetUnit',
        default_preset='Kitchen Base (Closed)',
        fields=(
            Field('width', 'Width', 'm', (0.58, 1.22), 0.82, 'Size', 2,
                  {'Narrow Pantry': 0.64, 'Wide Double Open': 1.12},
                  'Set the overall width across the overhanging oak counter slab'),
            Field('depth', 'Carcass Depth', 'm', (0.40, 0.72), 0.58, 'Size', 2,
                  {'Narrow Pantry': 0.48, 'Wide Double Open': 0.62},
                  'Set the front-to-back depth of the base cabinet carcass'),
            Field('height', 'Counter Height', 'm', (0.80, 0.98), 0.90, 'Size', 2,
                  {'Narrow Pantry': 0.86, 'Wide Double Open': 0.92},
                  'Set the height of the oak counter top above the recessed kick plinth'),
            Field('open_angle', 'Door Swing', 'rad', (0.0, radians(105)), 0.0, 'Pose', 2,
                  {'Wide Double Open': radians(72)},
                  'Swing both framed cabinet doors open on their hinges'),
        ),
        to_js=lambda v: (
            {'width': round(v['width'] - 0.02, 6), 'depth': v['depth'], 'topY': v['height']},
            {},
            {'setOpen': v['open_angle']},
        ),
        measure={'width': ('x', 1.0), 'height': ('z', 1.0)},
        sources=('National Kitchen & Bath Association (NKBA), fitted two-door kitchen base cabinet standards',),
        group_tag='tables_storage',
    ))

    specs.append(ObjectSpec(
        kind='drawer_unit',
        label='Georgian Chest of Drawers',
        home=STORAGE_HOME,
        subgroup='Cabinets & Vitrines',
        route='doors/createDrawerUnit',
        factory='createDrawerUnit',
        default_preset='Four-Drawer Walnut',
        fields=(
            Field('width', 'Width', 'm', (0.58, 1.22), 0.784, 'Size', 2,
                  {'Tall Six-Drawer': 0.864, 'Low Two-Drawer Open': 0.984},
                  'Set the overall width across the overhanging walnut top'),
            Field('depth', 'Carcass Depth', 'm', (0.38, 0.62), 0.46, 'Size', 2,
                  {'Tall Six-Drawer': 0.48, 'Low Two-Drawer Open': 0.52},
                  'Set the front-to-back depth of the chest carcass'),
            Field('height', 'Height', 'm', (0.65, 1.24), 0.86, 'Size', 2,
                  {'Tall Six-Drawer': 1.18, 'Low Two-Drawer Open': 0.68},
                  'Set the height of the top slab above the floor'),
            Field('drawers', 'Drawers', 'count', (2, 6), 4, 'Construction', 2,
                  {'Tall Six-Drawer': 6, 'Low Two-Drawer Open': 2},
                  'Divide the carcass into this many walnut drawers with brass swan-neck pulls'),
            Field('open_top', 'Top Drawer', '%', (0.0, 100.0), 0.0, 'Pose', 2,
                  {'Low Two-Drawer Open': 60.0},
                  'Pull the uppermost drawer forward along its runners'),
        ),
        to_js=lambda v: (
            {
                'width': round(v['width'] - 0.024, 6),
                'depth': v['depth'],
                'topY': v['height'],
                'drawers': int(v['drawers']),
            },
            {},
            {'setSlide': (int(v['drawers']) - 1, round((v['depth'] - 0.03) * 0.8 * (v['open_top'] / 100.0), 6))},
        ),
        measure={'width': ('x', 1.0), 'height': ('z', 1.0)},
        sources=('18th-century Georgian walnut chest of drawers proportions with brass swan-neck pulls',),
        group_tag='tables_storage',
    ))

    # C10/C11: Enrich all 24 tables, desks, cabinets & shelves with visual names and shared-catalogue finishes.
    add_finish_kinds = {
        'executive_desk', 'seminar_table', 'drafting_bench', 'workbench', 'lectern',
        'open_bookcase', 'gothic_bookcase', 'bottle_shelf', 'vitrine_case',
        'drawer_cabinet', 'cabinet_unit', 'drawer_unit',
    }
    c10_map = {
        'kang_table': (
            'Ming Rosewood (CMA 1964.228)',
            {'Compact Tea': 'Compact Walnut Kang', 'Long Pavilion': 'Long Ebony Kang'},
            {},
        ),
        'art_nouveau_desk': (
            'Guimard Oak (MoMA 310.1949)',
            {'Study Walnut': 'Compact Walnut Desk', 'Salon Mahogany': 'Wide Mahogany Desk'},
            {},
        ),
        'round_table': (
            'Oak & Chrome (MoMA 139.1955)',
            {'Bistro Ebony': 'Compact Ebony & Iron', 'Conference Walnut': 'Wide Walnut & Steel'},
            {},
        ),
        'accessible_table': (
            'Oak & Cast Iron (1.40 m)',
            {'Compact Study': 'Compact Pine & Steel', 'Wide Studio': 'Wide Walnut & Bronze'},
            {},
        ),
        'seated_counter': (
            'Walnut & Navy (36 in)',
            {'Dining Height (30 in)': 'Oak & Parchment (30 in)', 'Bar Height (42 in)': 'Mahogany & Oxblood (42 in)'},
            {},
        ),
        'standing_desk': (
            'Oak & Cast Iron (1.05 m)',
            {'Seated Work (0.76 m)': 'Walnut & Steel Low (0.76 m)', 'Heavy Standing (0.94 m)': 'Pine & Chrome Mid (0.94 m)'},
            {},
        ),
        'gothic_writing_desk': (
            'Mahogany & Oxblood Leather',
            {'Compact Study': 'Compact Walnut & Green', 'Grand Library': 'Wide Dark Oak & Midnight'},
            {},
        ),
        'gothic_library_table': (
            'Dark Oak Plank Table',
            {'Study Table': 'Compact Walnut Table', 'Hall Reading': 'Long Mahogany Table'},
            {},
        ),
        'refectory_oak_table': (
            'Dark Oak Keyed Trestle',
            {'Farmhouse': 'Compact Pine Trestle', 'Banquet Hall': 'Long Walnut Trestle'},
            {},
        ),
        'parlor_side_table': (
            'Aged Cherry & Brass Sabots',
            {'Lamp Stand': 'Narrow Mahogany Table', 'Console Side': 'Wide Walnut Table'},
            {},
        ),
        'study_round_table': (
            'Walnut Pedestal Table',
            {'Tea Pedestal': 'Compact Mahogany Pedestal', 'Dining Round': 'Wide Dark Oak Pedestal'},
            {},
        ),
        'executive_desk': (
            'Walnut Pedestal Desk',
            {'Clerk Compact': 'Compact Oak & Brass Desk', 'Director Wide': 'Wide Mahogany & Gold Desk'},
            {
                'Compact Oak & Brass Desk': {'finish': M('oak'), 'second_colour': COL_GOLD},
                'Wide Mahogany & Gold Desk': {'finish': M('mahogany'), 'second_colour': COL_OXBLOOD},
            },
        ),
        'seminar_table': (
            'Walnut Eight-Seat Table',
            {'Four-Seat Study': 'Compact Oak Four-Seat', 'Long Conference': 'Long Ebony & Brass Table'},
            {
                'Compact Oak Four-Seat': {'finish': M('oak')},
                'Long Ebony & Brass Table': {'finish': M('ebony'), 'second_colour': COL_GOLD},
            },
        ),
        'drafting_bench': (
            'Oak Trestle Drafting Bench',
            {'Sketch Compact': 'Compact Pine Low-Tilt', 'Cartography Wide': 'Wide Walnut Steep-Tilt'},
            {
                'Compact Pine Low-Tilt': {'finish': M('pine'), 'second_colour': COL_CREAM},
                'Wide Walnut Steep-Tilt': {'finish': M('walnut'), 'second_colour': COL_GOLD},
            },
        ),
        'workbench': (
            'Oak Joiner Workbench (2.0 m)',
            {'Small Shop': 'Compact Pine Workbench', 'Timber Framing': 'Long Walnut Heavy Bench'},
            {
                'Compact Pine Workbench': {'finish': M('pine'), 'second_colour': COL_CHARCOAL},
                'Long Walnut Heavy Bench': {'finish': M('walnut'), 'second_colour': COL_PEWTER},
            },
        ),
        'lectern': (
            'Dark Oak Lectern, Open Folio',
            {'Seated Reader': 'Low Walnut, Open Folio', 'Tall Pulpit': 'Tall Mahogany, Bare Rest'},
            {
                'Low Walnut, Open Folio': {'finish': M('walnut'), 'second_colour': COL_GOLD},
                'Tall Mahogany, Bare Rest': {'finish': M('mahogany'), 'second_colour': COL_WALNUT},
            },
        ),
        'specimen_pedestal': (
            'Ashlar Stone Pedestal',
            {'Tall Marble Plinth': 'Tall White Marble Plinth', 'Low Gallery Block': 'Low Wide Sandstone Block'},
            {},
        ),
        'open_bookcase': (
            'Walnut Five-Shelf Bookcase',
            {'Low Credenza': 'Low Oak Two-Shelf', 'Tall Library': 'Tall Mahogany Seven-Shelf'},
            {
                'Low Oak Two-Shelf': {'finish': M('oak')},
                'Tall Mahogany Seven-Shelf': {'finish': M('mahogany')},
            },
        ),
        'gothic_bookcase': (
            'Carved Walnut, Five-Tier',
            {'Narrow Alcove': 'Narrow Oak, Four-Tier', 'Double Bay Empty': 'Wide Ebony, Six-Tier Empty'},
            {
                'Narrow Oak, Four-Tier': {'finish': M('oak')},
                'Wide Ebony, Six-Tier Empty': {'finish': M('ebony'), 'second_colour': COL_GOLD},
            },
        ),
        'bottle_shelf': (
            'Oak & Brass Back-Bar (21)',
            {'Bistro Bar (8 Cols)': 'Compact Walnut & Dishes (8)', 'Parlor Cabinet (12 Cols)': 'Tall Mahogany Four-Tier (12)'},
            {
                'Compact Walnut & Dishes (8)': {'finish': M('walnut'), 'second_colour': COL_GOLD},
                'Tall Mahogany Four-Tier (12)': {'finish': M('mahogany'), 'second_colour': COL_PEWTER},
            },
        ),
        'vitrine_case': (
            'Walnut & Brass Vitrine',
            {'Pedestal Case': 'Tall Ebony & Gold Vitrine', 'Long Archive Case': 'Long Oak & Silver Vitrine'},
            {
                'Tall Ebony & Gold Vitrine': {'finish': M('ebony'), 'second_colour': COL_GOLD},
                'Long Oak & Silver Vitrine': {'finish': M('oak'), 'second_colour': COL_PEWTER},
            },
        ),
        'drawer_cabinet': (
            'Walnut Three-Drawer, Closed',
            {'Bedside Chest': 'Compact Oak Three-Drawer', 'Wide File Chest': 'Wide Mahogany, Top Open'},
            {
                'Compact Oak Three-Drawer': {'finish': M('oak'), 'second_colour': COL_GOLD},
                'Wide Mahogany, Top Open': {'finish': M('mahogany'), 'second_colour': COL_GOLD},
            },
        ),
        'cabinet_unit': (
            'Oak Two-Door Cabinet, Closed',
            {'Narrow Pantry': 'Narrow Pine Cabinet, Closed', 'Wide Double Open': 'Wide Walnut, Doors Open'},
            {
                'Narrow Pine Cabinet, Closed': {'finish': M('pine'), 'second_colour': COL_PEWTER},
                'Wide Walnut, Doors Open': {'finish': M('walnut'), 'second_colour': COL_GOLD},
            },
        ),
        'drawer_unit': (
            'Walnut Four-Drawer Chest',
            {'Tall Six-Drawer': 'Tall Mahogany Six-Drawer', 'Low Two-Drawer Open': 'Low Oak Two-Drawer, Open'},
            {
                'Tall Mahogany Six-Drawer': {'finish': M('mahogany'), 'second_colour': COL_GOLD},
                'Low Oak Two-Drawer, Open': {'finish': M('oak'), 'second_colour': COL_GOLD},
            },
        ),
    }
    return tuple(
        enrich_spec(
            s, Field,
            palette=FINISH_WOOD,
            default_preset=c10_map[s.kind][0],
            rename_existing=c10_map[s.kind][1],
            presets_map=c10_map[s.kind][2],
            add_finish=(s.kind in add_finish_kinds),
        )
        for s in specs
    )
