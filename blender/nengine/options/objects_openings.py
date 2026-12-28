# SPDX-License-Identifier: GPL-3.0-or-later
"""Option tables, measured limits and sourced presets for all 37 doors, windows and wall controls."""
from .finishes import (
    COL_AMBER, COL_CELADON, COL_CHARCOAL, COL_COBALT, COL_CREAM, COL_CRIMSON,
    COL_EMERALD, COL_FOREST, COL_GOLD, COL_IVORY, COL_MAHOGANY, COL_NAVY,
    COL_OCHRE, COL_OXBLOOD, COL_PEWTER, COL_PLUM, COL_SAGE, COL_SAND, COL_SLATE,
    COL_TERRACOTTA, COL_VERDIGRIS, COL_WALNUT,
    FINISH_ARCH, FINISH_FABRIC, FINISH_METAL, FINISH_PAINTED, FINISH_WOOD, M, enrich_spec,
)
from .objects import ObjectSpec

OPENINGS_HOME = 'Rooms/Doors and windows'
CONTROLS_HOME = 'Props/Phones and screens'

HEAD_CHOICES = ('Round Arch', 'Pointed Arch', 'Square')
HEAD_TO_JS = {'Round Arch': 'round', 'Pointed Arch': 'pointed', 'Square': 'square'}

DRAPE_CHOICES = ('Crimson Velvet', 'Midnight Navy', 'Forest Velvet', 'Charcoal Damask')
DRAPE_TO_HEX = {
    'Crimson Velvet': '#4A181D',
    'Midnight Navy': '#1D293B',
    'Forest Velvet': '#1E3325',
    'Charcoal Damask': '#2D2A2E',
}

STONE_CHOICES = ('Dark Ashlar', 'Weathered Granite', 'Warm Limestone')
STONE_TO_HEX = {
    'Dark Ashlar': '#333136',
    'Weathered Granite': '#525055',
    'Warm Limestone': '#7A7264',
}


def _door_spec(
    Field,
    *,
    kind,
    label,
    default_preset,
    w_def,
    w_lim,
    w_off,
    w_mult,
    h_def,
    h_lim,
    h_off,
    presets_w,
    presets_h,
    sources,
    mode='hinged',
    has_hinge=False,
    has_head=False,
    default_head='Round Arch',
    wall_def=None,
    wall_lim=(0.10, 0.40),
    allow_joinery=(),
):
    p1_name, p2_name = list(presets_w.keys())
    fields = [
        Field('width', 'Width', 'm', w_lim, w_def, 'Size', 2, presets_w,
              'Set the overall width across the outer frame or architrave'),
        Field('height', 'Height', 'm', h_lim, h_def, 'Size', 2, presets_h,
              'Set the overall height from threshold to the top of the head casing'),
    ]
    if wall_def is not None:
        fields.append(Field(
            'wall_depth', 'Wall Thickness', 'm', wall_lim, wall_def, 'Construction', 3,
            {p2_name: min(wall_lim[1], round(wall_def + 0.08, 2))},
            'Match the door lining depth to the wall thickness',
        ))
    if mode in ('hinged', 'double'):
        fields.append(Field(
            'open', 'Open Angle', 'rad', (0.0, 1.57), 0.0, 'Pose', 2,
            {p1_name: 0.45, p2_name: 1.15},
            'Swing the door leaf or pair open on its hinges',
        ))
    elif mode == 'sliding':
        fields.append(Field(
            'open', 'Slide Open', '%', (0.0, 100.0), 0.0, 'Pose', 2,
            {p1_name: 45.0, p2_name: 90.0},
            'Slide the leaf along its track to clear the doorway',
        ))
    if has_hinge:
        fields.append(Field(
            'hinge', 'Hinge Side', 'choice', ('Left Hinge', 'Right Hinge'), 'Left Hinge', 'Form', 3,
            {p2_name: 'Right Hinge'},
            'Mirror the hinge side and handle hand of the single leaf',
        ))
    if has_head:
        fields.append(Field(
            'head', 'Head Arch', 'choice', HEAD_CHOICES, default_head, 'Form', 2,
            {p1_name: 'Pointed Arch', p2_name: 'Square'},
            'Shape the door head as a round arch, pointed Gothic arch or square lintel',
        ))

    def to_js(v):
        opts = {
            'variant': f'door.{kind}',
            'leafWidth': round((v['width'] - w_off) / w_mult, 5),
            'leafHeight': round(v['height'] - h_off, 5),
        }
        if wall_def is not None:
            opts['wallDepth'] = v['wall_depth']
        if has_hinge:
            opts['hinge'] = 'right' if v['hinge'] == 'Right Hinge' else 'left'
        if has_head:
            opts['head'] = HEAD_TO_JS[v['head']]
        return opts

    def api_calls(v):
        if mode in ('hinged', 'double'):
            return [('setOpen', round(v['open'], 5))]
        if mode == 'sliding':
            leaf_w = (v['width'] - w_off) / w_mult
            max_slide = max(0.25, leaf_w - (0.25 if kind == 'barn_slider' else 0.04))
            return [('setOpen', round((v['open'] / 100.0) * max_slide, 5))]
        return []

    return ObjectSpec(
        kind=kind,
        label=label,
        home=OPENINGS_HOME,
        subgroup='Doors',
        route=f'door/createDoor/{kind}',
        factory='createDoor',
        default_preset=default_preset,
        fields=tuple(fields),
        to_js=to_js,
        api_calls=api_calls,
        measure={'width': ('x', 1.0), 'height': ('z', 1.0)},
        allow_joinery=allow_joinery,
        sources=sources,
        origin='floor',
        group_tag='openings',
    )


def _window_spec(
    Field,
    *,
    kind,
    label,
    default_preset,
    w_def,
    w_lim,
    w_off,
    h_def,
    h_lim,
    h_off,
    presets_w,
    presets_h,
    sources,
    mode='fixed',
    has_head=False,
    default_head='Pointed Arch',
    wall_def=None,
    wall_lim=(0.08, 0.36),
    origin='floor',
    allow_open=(),
    allow_joinery=(),
):
    p1_name, p2_name = list(presets_w.keys())
    fields = [
        Field('width', 'Width', 'm', w_lim, w_def, 'Size', 2, presets_w,
              'Set the overall width across the window surround or sill'),
        Field('height', 'Height', 'm', h_lim, h_def, 'Size', 2, presets_h,
              'Set the overall height from sill base to head'),
    ]
    if wall_def is not None:
        fields.append(Field(
            'wall_depth', 'Wall Thickness', 'm', wall_lim, wall_def, 'Construction', 3,
            {p2_name: min(wall_lim[1], round(wall_def + 0.08, 2))},
            'Match the window jamb depth to the masonry or timber wall',
        ))
    if mode == 'daylight':
        fields.append(Field(
            'daylight', 'Daylight Glow', '%', (0.0, 100.0), 100.0, 'Light', 2,
            {p1_name: 45.0, p2_name: 15.0},
            'Adjust the transmitted stained-glass daylight intensity',
        ))
    elif mode == 'casement':
        max_rad = 0.65 if kind in ('clerestory', 'curtain_wall') else 1.40
        fields.append(Field(
            'open', 'Open Angle', 'rad', (0.0, max_rad), 0.0, 'Pose', 2,
            {p1_name: round(max_rad * 0.45, 2), p2_name: round(max_rad * 0.85, 2)},
            'Swing the hinged casement, hopper or louvred shutter open',
        ))
    elif mode in ('sash', 'sliding', 'curtain'):
        fields.append(Field(
            'open', 'Open', '%', (0.0, 100.0), 0.0, 'Pose', 2,
            {p1_name: 40.0, p2_name: 85.0},
            'Raise the sash, slide the screen or draw back the curtains',
        ))
    if has_head:
        fields.append(Field(
            'head', 'Arch Head', 'choice', HEAD_CHOICES, default_head, 'Form', 2,
            {p1_name: 'Round Arch' if default_head != 'Round Arch' else 'Pointed Arch', p2_name: 'Square'},
            'Choose between pointed, round and square window heads',
        ))

    def to_js(v):
        opts = {
            'variant': f'window.{kind}',
            'width': round(v['width'] - w_off, 5),
            'height': round(v['height'] - h_off, 5),
        }
        if wall_def is not None:
            opts['wallDepth'] = v['wall_depth']
        if has_head:
            opts['head'] = HEAD_TO_JS[v['head']]
        return opts

    def api_calls(v):
        if mode == 'daylight':
            return [('setDaylight', round(v['daylight'] / 100.0, 4))]
        if mode == 'casement':
            return [('setOpen', round(v['open'], 5))]
        if mode == 'sash':
            travel = (v['height'] - h_off) * 0.40
            return [('setOpen', round((v['open'] / 100.0) * travel, 5))]
        if mode == 'sliding':
            travel = (v['width'] - w_off) * 0.42
            return [('setOpen', round((v['open'] / 100.0) * travel, 5))]
        if mode == 'curtain':
            travel = (v['width'] - w_off) * 0.36
            return [('setOpen', round((v['open'] / 100.0) * travel, 5))]
        return []

    return ObjectSpec(
        kind=kind,
        label=label,
        home=OPENINGS_HOME,
        subgroup='Windows',
        route=f'window/createWindow/{kind}',
        factory='createWindow',
        default_preset=default_preset,
        fields=tuple(fields),
        to_js=to_js,
        api_calls=api_calls,
        measure={'width': ('x', 1.0), 'height': ('z', 1.0)},
        allow_joinery=allow_joinery,
        sources=sources,
        origin=origin,
        allow_open=allow_open,
        group_tag='openings',
    )


def build_openings_specs(Field):
    """Return all 37 ObjectSpec rows for Doors, Windows and Wall Controls."""
    specs = []

    # ── 14 Period & Modern Doors (doors.js) ──────────────────────────────────

    specs.append(_door_spec(
        Field, kind='plank_great', label='Plank Great Door',
        default_preset='Medieval Strap-Hinge (V&A 84679)',
        w_def=1.676, w_lim=(1.10, 1.90), w_off=0.226, w_mult=1,
        h_def=2.441, h_lim=(1.95, 2.70), h_off=0.1212,
        presets_w={'Narrow Chapel': 1.25, 'Abbey Portal': 1.85},
        presets_h={'Narrow Chapel': 2.15, 'Abbey Portal': 2.62},
        mode='hinged', has_hinge=True, has_head=True, default_head='Round Arch',
        wall_def=0.18, wall_lim=(0.14, 0.40),
        sources=('Victoria and Albert Museum, 84679, medieval plank great door with wrought-iron strap hinges',),
    ))

    specs.append(_door_spec(
        Field, kind='oak_panelled', label='Joined Oak Panel Door',
        default_preset='Tudor Oak (V&A 133856)',
        w_def=0.823, w_lim=(0.76, 1.18), w_off=0.196, w_mult=1,
        h_def=2.043, h_lim=(1.74, 2.38), h_off=0.106,
        presets_w={'Cottage Door': 0.78, 'Manor Parlour': 1.05},
        presets_h={'Cottage Door': 1.88, 'Manor Parlour': 2.25},
        mode='hinged', has_hinge=True,
        wall_def=0.12, wall_lim=(0.10, 0.36),
        sources=('Victoria and Albert Museum, 133856, joined oak door of small fielded panels',),
    ))

    specs.append(_door_spec(
        Field, kind='six_panel', label='Six-Panel Mahogany Door',
        default_preset='Georgian Mahogany (V&A 1304458)',
        w_def=1.016, w_lim=(0.89, 1.24), w_off=0.254, w_mult=1,
        h_def=2.106, h_lim=(1.94, 2.60), h_off=0.125,
        presets_w={'Townhouse Study': 0.94, 'Drawing Room': 1.18},
        presets_h={'Townhouse Study': 2.02, 'Drawing Room': 2.42},
        mode='hinged', has_hinge=True,
        wall_def=0.14, wall_lim=(0.12, 0.42),
        sources=('Victoria and Albert Museum, 1304458, Georgian six-panel mahogany door',),
    ))

    specs.append(_door_spec(
        Field, kind='salon_pair', label='Gilded Salon Double Doors',
        default_preset='French Boiserie (Met 207753)',
        w_def=1.707, w_lim=(1.32, 2.16), w_off=0.285, w_mult=2,
        h_def=3.197, h_lim=(2.28, 3.72), h_off=0.149,
        presets_w={'Reception Pair': 1.48, 'Grand Gallery': 2.04},
        presets_h={'Reception Pair': 2.65, 'Grand Gallery': 3.55},
        mode='double',
        wall_def=0.16, wall_lim=(0.14, 0.42),
        allow_joinery=(('architrave', 'butts'),),
        sources=('The Metropolitan Museum of Art, 207753, tall gilded French salon double doors',),
    ))

    specs.append(_door_spec(
        Field, kind='carved_leaf', label='Carved Cypress Door',
        default_preset='Islamic Three-Field (Met 447633)',
        w_def=0.927, w_lim=(0.78, 1.13), w_off=0.146, w_mult=1,
        h_def=2.164, h_lim=(1.85, 2.56), h_off=0.081,
        presets_w={'Sanctuary Side': 0.82, 'Hall Entrance': 1.08},
        presets_h={'Sanctuary Side': 1.98, 'Hall Entrance': 2.42},
        mode='hinged', has_hinge=True,
        wall_def=0.13, wall_lim=(0.12, 0.40),
        sources=('The Metropolitan Museum of Art, 447633, carved cypress door in three fields',),
    ))

    specs.append(_door_spec(
        Field, kind='star_pair', label='Star Marquetry Double Doors',
        default_preset='Mamluk Twelve-Fold (Met 444812)',
        w_def=1.048, w_lim=(0.94, 1.54), w_off=0.159, w_mult=2,
        h_def=2.048, h_lim=(1.80, 2.56), h_off=0.086,
        presets_w={'Courtyard Niche': 0.98, 'Audience Pair': 1.42},
        presets_h={'Courtyard Niche': 1.92, 'Audience Pair': 2.40},
        mode='double',
        wall_def=0.13, wall_lim=(0.12, 0.40),
        sources=('The Metropolitan Museum of Art, 444812, inlaid pair of doors with twelve-fold star marquetry',),
    ))

    specs.append(_door_spec(
        Field, kind='swahili_pair', label='Carved Swahili Double Doors',
        default_preset='Zanzibar Bossed (Met 930777)',
        w_def=1.560, w_lim=(1.50, 1.94), w_off=0.362, w_mult=2,
        h_def=2.371, h_lim=(1.96, 2.76), h_off=0.187,
        presets_w={'Merchant House': 1.52, 'Palace Portal': 1.84},
        presets_h={'Merchant House': 2.12, 'Palace Portal': 2.64},
        mode='double',
        wall_def=0.19, wall_lim=(0.15, 0.42),
        sources=('The Metropolitan Museum of Art, 930777, carved Swahili bossed double doors with centre post',),
    ))

    specs.append(_door_spec(
        Field, kind='bronze_pair', label='Cast Bronze Relief Doors',
        default_preset='Monumental Bronze (V&A 40946)',
        w_def=2.040, w_lim=(1.48, 2.54), w_off=0.264, w_mult=2,
        h_def=3.418, h_lim=(2.36, 3.80), h_off=0.138,
        presets_w={'Chapel Bronze': 1.65, 'Civic Portal': 2.40},
        presets_h={'Chapel Bronze': 2.75, 'Civic Portal': 3.68},
        mode='double',
        wall_def=0.20, wall_lim=(0.15, 0.40),
        sources=('Victoria and Albert Museum, 40946, cast bronze relief double doors',),
    ))

    specs.append(_door_spec(
        Field, kind='deco_metal', label='Art Deco Sunburst Door',
        default_preset='1930s Grille (V&A 138142)',
        w_def=1.116, w_lim=(0.92, 1.24), w_off=0.202, w_mult=1,
        h_def=2.209, h_lim=(2.02, 2.50), h_off=0.109,
        presets_w={'Elevator Lobby': 0.98, 'Bank Vestibule': 1.20},
        presets_h={'Elevator Lobby': 2.10, 'Bank Vestibule': 2.46},
        mode='hinged', has_hinge=True,
        wall_def=0.14, wall_lim=(0.12, 0.40),
        allow_joinery=(('horizon', 'pull'),),
        sources=('Victoria and Albert Museum, 138142, Art Deco sunburst metal door in stepped surround',),
    ))

    specs.append(_door_spec(
        Field, kind='flush_lever', label='Flush Steel Lever Door',
        default_preset='Hollow Metal (0.91 m leaf)',
        w_def=1.010, w_lim=(0.74, 1.20), w_off=0.096, w_mult=1,
        h_def=2.088, h_lim=(1.92, 2.62), h_off=0.056,
        presets_w={'Utility Closet': 0.80, 'Corridor Fire Door': 1.12},
        presets_h={'Utility Closet': 2.00, 'Corridor Fire Door': 2.30},
        mode='hinged', has_hinge=True,
        wall_def=0.13, wall_lim=(0.11, 0.42),
        sources=('ANSI/SDI A250.8 standard hollow metal flush steel door with lever set and overhead closer',),
    ))

    specs.append(_door_spec(
        Field, kind='glass_leaf', label='Frameless Glass Door',
        default_preset='Tempered Commercial (0.90 m)',
        w_def=0.978, w_lim=(0.72, 1.20), w_off=0.078, w_mult=1,
        h_def=2.147, h_lim=(1.92, 2.62), h_off=0.047,
        presets_w={'Office Entry': 0.84, 'Showroom Leaf': 1.14},
        presets_h={'Office Entry': 2.06, 'Showroom Leaf': 2.45},
        mode='hinged', has_hinge=True,
        wall_def=0.10, wall_lim=(0.09, 0.36),
        sources=('Standard frameless tempered architectural glass door with stainless tube pulls',),
    ))

    specs.append(_door_spec(
        Field, kind='shoji_pair', label='Sliding Shoji Door Pair',
        default_preset='Kumiko Cedar (1.90 m)',
        w_def=1.900, w_lim=(1.32, 2.28), w_off=0.100, w_mult=2,
        h_def=1.858, h_lim=(1.68, 2.24), h_off=0.058,
        presets_w={'Tea Room': 1.48, 'Engawa Wide': 2.18},
        presets_h={'Tea Room': 1.76, 'Engawa Wide': 2.12},
        mode='sliding',
        wall_def=0.12, wall_lim=(0.10, 0.36),
        sources=('Tanihata traditional Japanese shoji sliding cedar and washi door proportions',),
    ))

    specs.append(_door_spec(
        Field, kind='barn_slider', label='Sliding Plank Barn Door',
        default_preset='Flat-Track Timber (2.20 m)',
        w_def=2.200, w_lim=(1.58, 2.82), w_off=0.060, w_mult=2,
        h_def=2.348, h_lim=(2.14, 2.78), h_off=0.218,
        presets_w={'Pantry Slider': 1.76, 'Loft Wide': 2.62},
        presets_h={'Pantry Slider': 2.22, 'Loft Wide': 2.64},
        mode='sliding',
        sources=('Traditional North American braced plank barn slider on exposed flat-bar steel track',),
    ))

    specs.append(ObjectSpec(
        kind='revolving',
        label='Revolving Drum Door',
        home=OPENINGS_HOME,
        subgroup='Doors',
        route='door/createDoor/revolving',
        factory='createDoor',
        default_preset='Four-Wing Hotel (2.18 m)',
        fields=(
            Field('diameter', 'Drum Diameter', 'm', (1.78, 2.94), 2.176, 'Size', 2,
                  {'Compact Lobby': 1.92, 'Grand Three-Wing': 2.76},
                  'Set the overall outer diameter of the curved bronze and glass enclosure'),
            Field('height', 'Overall Height', 'm', (2.40, 2.94), 2.67, 'Size', 2,
                  {'Compact Lobby': 2.52, 'Grand Three-Wing': 2.86},
                  'Set the overall height including the glazed canopy drum'),
            Field('wings', 'Wings', 'choice', ('4 Wings', '3 Wings'), '4 Wings', 'Form', 2,
                  {'Grand Three-Wing': '3 Wings'},
                  'Choose between a four-wing cruciform and three-wing high-capacity rotor'),
            Field('turn', 'Rotor Angle', 'rad', (0.0, 1.57), 0.0, 'Pose', 2,
                  {'Compact Lobby': 0.42, 'Grand Three-Wing': 0.95},
                  'Rotate the glazed wings inside the cylindrical drum'),
        ),
        to_js=lambda v: {
            'variant': 'door.revolving',
            'diameter': round(v['diameter'] - 0.176, 4),
            'leafHeight': round(v['height'] - 0.37, 4),
            'wings': 3 if v['wings'] == '3 Wings' else 4,
        },
        api_calls=lambda v: [('setTurn', round(v['turn'], 5))],
        measure={'diameter': ('x', 1.0), 'height': ('z', 1.0)},
        sources=('Commercial architectural revolving drum door standard (CSREVOLVE 3- and 4-wing dimensions)',),
        origin='floor',
        group_tag='openings',
    ))

    specs.append(ObjectSpec(
        kind='hinged_door',
        label='Simple Hinged Door',
        home=OPENINGS_HOME,
        subgroup='Doors',
        route='door/createHingedDoor',
        factory='createHingedDoor',
        default_preset='Solid Interior (1.00 m)',
        fields=(
            Field('width', 'Width', 'm', (0.76, 1.24), 1.00, 'Size', 2,
                  {'Narrow Glazed': 0.86, 'Wide Hallway': 1.16},
                  'Set the overall width across the door casing'),
            Field('height', 'Height', 'm', (2.00, 2.50), 2.13, 'Size', 2,
                  {'Narrow Glazed': 2.06, 'Wide Hallway': 2.38},
                  'Set the overall height from floor to top of head casing'),
            Field('glazed', 'Glazed Upper Panel', 'bool', (False, True), False, 'Form', 2,
                  {'Narrow Glazed': True},
                  'Replace the upper solid panel with a glazed vision light'),
            Field('open', 'Open Angle', 'rad', (0.0, 1.50), 0.0, 'Pose', 2,
                  {'Narrow Glazed': 0.45, 'Wide Hallway': 1.05},
                  'Swing the door leaf open around its hinge jamb'),
        ),
        to_js=lambda v: {
            'leafWidth': round(v['width'] - 0.14, 4),
            'leafHeight': round(v['height'] - 0.09, 4),
            'glazed': v['glazed'],
        },
        api_calls=lambda v: [('setOpen', round(v['open'], 5))],
        measure={'width': ('x', 1.0), 'height': ('z', 1.0)},
        sources=('Standard European architectural interior hinged door proportions',),
        origin='floor',
        group_tag='openings',
    ))

    # ── 15 Windows & Coverings (windows.js, gothic_study.js) ─────────────────

    specs.append(_window_spec(
        Field, kind='lancet', label='Stained-Glass Lancet',
        default_preset='Gothic Medallions (V&A 7321)',
        w_def=0.620, w_lim=(0.48, 1.16), w_off=0.0004,
        h_def=1.914, h_lim=(1.05, 3.60), h_off=0.0138,
        presets_w={'Narrow Chancel': 0.52, 'Wide Nave': 0.96},
        presets_h={'Narrow Chancel': 1.55, 'Wide Nave': 2.95},
        mode='daylight', has_head=True, default_head='Pointed Arch',
        wall_def=0.20, wall_lim=(0.14, 0.42),
        allow_open=('glass',),
        sources=('Victoria and Albert Museum, 7321, Gothic stained-glass lancet window',),
    ))

    specs.append(ObjectSpec(
        kind='rose',
        label='Gothic Rose Window',
        home=OPENINGS_HOME,
        subgroup='Windows',
        route='window/createWindow/rose',
        factory='createWindow',
        default_preset='Twelve-Petal (2.60 m)',
        fields=(
            Field('diameter', 'Diameter', 'm', (1.45, 5.20), 2.60, 'Size', 2,
                  {'Chapel Oculus': 1.75, 'Transept Rose': 4.20},
                  'Set the outer stone rim diameter of the twelve-petal stained rose window'),
            Field('daylight', 'Daylight Glow', '%', (0.0, 100.0), 100.0, 'Light', 2,
                  {'Chapel Oculus': 65.0, 'Transept Rose': 30.0},
                  'Adjust the transmitted stained-glass daylight intensity'),
        ),
        to_js=lambda v: {
            'variant': 'window.rose',
            'diameter': v['diameter'],
        },
        api_calls=lambda v: [('setDaylight', round(v['daylight'] / 100.0, 4))],
        measure={'diameter': ('x', 1.0)},
        sources=('Cathedral twelve-petal stained-glass rose window geometry (Notre-Dame proportions)',),
        origin='floor',
        group_tag='openings',
    ))

    specs.append(_window_spec(
        Field, kind='mullioned_casement', label='Mullioned Oak Casement',
        default_preset='Tudor Leaded (V&A 1247653)',
        w_def=1.400, w_lim=(1.00, 1.56), w_off=0.080,
        h_def=1.070, h_lim=(0.74, 1.74), h_off=0.0,
        presets_w={'Cottage Casement': 1.08, 'Hall Mullion': 1.52},
        presets_h={'Cottage Casement': 0.88, 'Hall Mullion': 1.48},
        mode='casement', wall_def=0.13, wall_lim=(0.10, 0.32),
        sources=('Victoria and Albert Museum, 1247653, mullioned oak window with leaded casements',),
    ))

    specs.append(_window_spec(
        Field, kind='oriel', label='Canted Oak Oriel Window',
        default_preset='Tudor Corbelled (V&A 8165)',
        w_def=1.818, w_lim=(1.28, 2.66), w_off=0.118,
        h_def=2.506, h_lim=(1.98, 3.20), h_off=0.8559,
        presets_w={'Narrow Bay': 1.42, 'Grand Oriel': 2.42},
        presets_h={'Narrow Bay': 2.15, 'Grand Oriel': 2.98},
        mode='fixed', wall_def=0.14, wall_lim=(0.10, 0.34),
        origin='center',
        sources=('Victoria and Albert Museum, 8165, canted oak oriel window on carved corbel bracket',),
    ))

    specs.append(_window_spec(
        Field, kind='jali', label='Pierced Marble Jali',
        default_preset='Mughal Lattice (Met 453241)',
        w_def=0.673, w_lim=(0.48, 1.26), w_off=0.0,
        h_def=1.230, h_lim=(0.65, 2.05), h_off=0.0,
        presets_w={'Clerestory Lattice': 0.56, 'Pavilion Screen': 1.12},
        presets_h={'Clerestory Lattice': 0.86, 'Pavilion Screen': 1.82},
        mode='fixed',
        sources=('The Metropolitan Museum of Art, 453241, pierced marble jali window screen',),
    ))

    specs.append(_window_spec(
        Field, kind='georgian_sash', label='Georgian Six-Over-Six Sash',
        default_preset='18th c. Box Sash (1.08 m)',
        w_def=1.080, w_lim=(0.86, 1.46), w_off=0.080,
        h_def=1.750, h_lim=(1.15, 2.45), h_off=0.0,
        presets_w={'Attic Sash': 0.92, 'Piano Nobile': 1.32},
        presets_h={'Attic Sash': 1.35, 'Piano Nobile': 2.25},
        mode='sash', wall_def=0.16, wall_lim=(0.15, 0.34),
        sources=('Georgian six-over-six weighted box sash window joinery proportions (Hull)',),
    ))

    specs.append(_window_spec(
        Field, kind='victorian_sash', label='Victorian Two-Over-Two Sash',
        default_preset='Horned Box Sash (1.08 m)',
        w_def=1.080, w_lim=(0.86, 1.46), w_off=0.080,
        h_def=1.900, h_lim=(1.15, 2.45), h_off=0.0,
        presets_w={'Bedroom Sash': 0.94, 'Parlour Tall': 1.34},
        presets_h={'Bedroom Sash': 1.50, 'Parlour Tall': 2.30},
        mode='sash', wall_def=0.16, wall_lim=(0.15, 0.34),
        sources=('Victorian two-over-two sash window with horned stiles (Hull)',),
    ))

    specs.append(_window_spec(
        Field, kind='mashrabiya', label='Projecting Mashrabiya',
        default_preset='Cairo Turned Screen (Met 445978)',
        w_def=0.877, w_lim=(0.72, 1.25), w_off=0.090,
        h_def=1.402, h_lim=(1.26, 1.85), h_off=0.183,
        presets_w={'Alley Hatch': 0.78, 'Courtyard Bay': 1.20},
        presets_h={'Alley Hatch': 1.32, 'Courtyard Bay': 1.78},
        mode='casement', wall_def=0.10, wall_lim=(0.08, 0.32),
        origin='center',
        sources=('The Metropolitan Museum of Art, 445978, projecting turned-wood mashrabiya with hatch',),
    ))

    specs.append(_window_spec(
        Field, kind='clerestory', label='Arched Clerestory Hopper',
        default_preset='Round-Head Hopper (0.90 m)',
        w_def=0.900, w_lim=(0.58, 1.66), w_off=0.0,
        h_def=1.200, h_lim=(0.78, 2.05), h_off=0.0001,
        presets_w={'Corridor Vent': 0.68, 'Hall Clerestory': 1.42},
        presets_h={'Corridor Vent': 0.90, 'Hall Clerestory': 1.75},
        mode='casement', has_head=True, default_head='Round Arch',
        wall_def=0.12, wall_lim=(0.09, 0.30),
        sources=('Architectural clerestory transom light with bottom-hung inward hopper vent',),
    ))

    specs.append(_window_spec(
        Field, kind='shoji_screen', label='Sliding Shoji Window',
        default_preset='Tatami Lattice (1.60 m)',
        w_def=1.600, w_lim=(0.95, 2.45), w_off=0.0,
        h_def=1.050, h_lim=(0.64, 1.66), h_off=0.0,
        presets_w={'Alcove Light': 1.10, 'Garden Panorama': 2.25},
        presets_h={'Alcove Light': 0.78, 'Garden Panorama': 1.45},
        mode='sliding', wall_def=0.12, wall_lim=(0.08, 0.30),
        sources=('Tanihata traditional Japanese sliding shoji window proportions',),
    ))

    specs.append(_window_spec(
        Field, kind='shutters', label='Louvred Window Shutters',
        default_preset='Mediterranean Pair (1.00 m)',
        w_def=1.000, w_lim=(0.64, 1.46), w_off=0.0,
        h_def=1.400, h_lim=(0.74, 2.34), h_off=0.0,
        presets_w={'Small Casement': 0.76, 'French Balcony': 1.32},
        presets_h={'Small Casement': 1.02, 'French Balcony': 2.15},
        mode='casement', wall_def=0.10, wall_lim=(0.08, 0.30),
        sources=('Traditional European exterior hinged pair of louvred timber shutters',),
    ))

    specs.append(_window_spec(
        Field, kind='picture', label='Fixed Picture Window',
        default_preset='Modernist Span (2.52 m)',
        w_def=2.520, w_lim=(1.15, 3.85), w_off=0.120,
        h_def=1.500, h_lim=(0.94, 2.65), h_off=0.0,
        presets_w={'Studio Light': 1.65, 'Panorama View': 3.45},
        presets_h={'Studio Light': 1.20, 'Panorama View': 2.25},
        mode='fixed', wall_def=0.14, wall_lim=(0.10, 0.36),
        allow_open=('sheen',),
        sources=('Mid-century modern fixed architectural float-glass picture window proportions',),
    ))

    specs.append(_window_spec(
        Field, kind='curtain_wall', label='Curtain-Wall Glazed Bay',
        default_preset='Aluminium Mullion (3.60 m)',
        w_def=3.600, w_lim=(2.05, 5.80), w_off=0.0,
        h_def=3.000, h_lim=(2.25, 4.40), h_off=0.0,
        presets_w={'Two-Bay Office': 2.40, 'Atrium Three-Bay': 5.10},
        presets_h={'Two-Bay Office': 2.65, 'Atrium Three-Bay': 4.10},
        mode='casement',
        allow_open=('sheen',),
        sources=('Contemporary unitised aluminium curtain-wall bay with operable top-hung vent',),
    ))

    specs.append(_window_spec(
        Field, kind='curtain', label='Curtain Pair on Brass Rail',
        default_preset='Full-Length Drapes (1.94 m)',
        w_def=1.935, w_lim=(0.98, 3.75), w_off=0.2354,
        h_def=2.176, h_lim=(0.85, 3.15), h_off=-0.024,
        presets_w={'Single Window': 1.28, 'Bay Span': 3.10},
        presets_h={'Single Window': 1.65, 'Bay Span': 2.85},
        mode='curtain', origin='wall',
        allow_joinery=(('clip', 'clip'), ('ring', 'ring')),
        sources=('Traditional pinch-pleated curtain pair hung on a bracketed brass rail',),
    ))

    specs.append(ObjectSpec(
        kind='gothic_casement_window',
        label='Gothic Casement & Drapes',
        home=OPENINGS_HOME,
        subgroup='Windows',
        route='gothic_study/createGothicCasementWindow',
        factory='createGothicCasementWindow',
        default_preset='Study Lancet with Velvet',
        fields=(
            Field('width', 'Overall Width', 'm', (1.52, 2.35), 1.876, 'Size', 2,
                  {'Narrow Lancet': 1.60, 'Tall Library Bay': 2.22},
                  'Set the overall span including the stone embrasure and flanking drapes'),
            Field('height', 'Overall Height', 'm', (1.95, 2.95), 2.406, 'Size', 2,
                  {'Narrow Lancet': 2.10, 'Tall Library Bay': 2.80},
                  'Set the overall height from carved stone apron to pointed arch crown'),
            Field('wall_depth', 'Embrasure Depth', 'm', (0.18, 0.50), 0.28, 'Construction', 3,
                  {'Tall Library Bay': 0.38},
                  'Set the carved ashlar stone wall depth around the lancet opening'),
            Field('drape_open', 'Drape Opening', '%', (10.0, 95.0), 42.0, 'Pose', 2,
                  {'Narrow Lancet': 75.0, 'Tall Library Bay': 25.0},
                  'Draw the flanking velvet draperies narrower or wider across the window'),
            Field('drape_colour', 'Velvet Drapes', 'choice', DRAPE_CHOICES, 'Crimson Velvet', 'Finish', 3,
                  {'Narrow Lancet': 'Forest Velvet', 'Tall Library Bay': 'Midnight Navy'},
                  'Select the crushed velvet drapery fabric colour'),
            Field('stone', 'Stone Finish', 'choice', STONE_CHOICES, 'Dark Ashlar', 'Finish', 3,
                  {'Narrow Lancet': 'Warm Limestone'},
                  'Select the carved stone colour of the embrasure and mullions'),
        ),
        to_js=lambda v: {
            'width': round(v['width'] - 0.696, 4),
            'height': round(v['height'] - 0.2565, 4),
            'wallDepth': v['wall_depth'],
            'drapeOpen': round(v['drape_open'] / 100.0, 4),
            'drapeColor': DRAPE_TO_HEX[v['drape_colour']],
            'stoneColor': STONE_TO_HEX[v['stone']],
        },
        measure={'width': ('x', 1.0), 'height': ('z', 1.0)},
        allow_open=('tracerySlab',),
        allow_joinery=(('spandrelL', 'velvetDrapeL'), ('spandrelR', 'velvetDrapeR')),
        sources=('19th-century Gothic Revival pointed-arch leaded casement window with carved embrasure',),
        origin='center',
        group_tag='openings',
    ))

    # ── 7 Wall Controls & Switches (wall_controls.js) ────────────────────────

    specs.append(ObjectSpec(
        kind='toggle_switch',
        label='Brass Toggle Switch',
        home=CONTROLS_HOME,
        subgroup='Wall Controls',
        route='wall_control/createWallControl/toggle_switch',
        factory='createWallControl',
        default_preset='Switched Off',
        fields=(
            Field('on', 'Switched On', 'bool', (False, True), False, 'State', 2,
                  {'Switched On': True},
                  'Flip the turned brass dolly lever between off and on'),
        ),
        to_js=lambda v: {'variant': 'device.toggle_switch'},
        api_calls=lambda v: [('setHandle', 0.87266 if v['on'] else 0.0)],
        sources=('Early 20th-century British brass tumbler dolly light switch on wooden pattress',),
        origin='wall',
        group_tag='openings',
    ))

    specs.append(ObjectSpec(
        kind='rocker_switch',
        label='Moulded Rocker Switch',
        home=CONTROLS_HOME,
        subgroup='Wall Controls',
        route='wall_control/createWallControl/rocker_switch',
        factory='createWallControl',
        default_preset='Switched Off',
        fields=(
            Field('on', 'Switched On', 'bool', (False, True), False, 'State', 2,
                  {'Switched On': True},
                  'Rock the moulded wall switch between off and on'),
        ),
        to_js=lambda v: {'variant': 'device.rocker_switch'},
        api_calls=lambda v: [('setPressed', 0.003515 if v['on'] else 0.0)],
        sources=('Standard British BS 1363 86 mm moulded single-gang rocker light switch',),
        origin='wall',
        group_tag='openings',
    ))

    specs.append(ObjectSpec(
        kind='push_button',
        label='Boxed Mushroom Push Button',
        home=CONTROLS_HOME,
        subgroup='Wall Controls',
        route='wall_control/createWallControl/push_button',
        factory='createWallControl',
        default_preset='Released',
        fields=(
            Field('pressed', 'Press Depth', '%', (0.0, 100.0), 0.0, 'State', 2,
                  {'Half Pressed': 50.0, 'Fully Depressed': 100.0},
                  'Depress the industrial mushroom push button into its cast housing'),
        ),
        to_js=lambda v: {'variant': 'device.push_button'},
        api_calls=lambda v: [('setPressed', round((v['pressed'] / 100.0) * 0.006, 6))],
        sources=('Industrial cast-housing momentary mushroom push-button switch',),
        origin='wall',
        group_tag='openings',
    ))

    specs.append(ObjectSpec(
        kind='lift_call',
        label='Lift Call Plate',
        home=CONTROLS_HOME,
        subgroup='Wall Controls',
        route='wall_control/createWallControl/lift_call',
        factory='createWallControl',
        default_preset='Idle Plate',
        fields=(
            Field('up_called', 'Up Button Lit', 'bool', (False, True), False, 'State', 2,
                  {'Up Called': True, 'Both Called': True},
                  'Press and illuminate the upward elevator hall-call button'),
            Field('down_called', 'Down Button Lit', 'bool', (False, True), False, 'State', 2,
                  {'Down Called': True, 'Both Called': True},
                  'Press and illuminate the downward elevator hall-call button'),
        ),
        to_js=lambda v: {'variant': 'device.lift_call'},
        api_calls=lambda v: [
            ('setPressed', (0, 0.002 if v['up_called'] else 0.0)),
            ('setLit', (0, 1.0 if v['up_called'] else 0.0)),
            ('setPressed', (1, 0.002 if v['down_called'] else 0.0)),
            ('setLit', (1, 1.0 if v['down_called'] else 0.0)),
        ],
        sources=('Contemporary brushed-metal two-button illuminated lift hall-call plate',),
        origin='wall',
        group_tag='openings',
    ))

    specs.append(ObjectSpec(
        kind='doorbell',
        label='Brass Bell Push',
        home=CONTROLS_HOME,
        subgroup='Wall Controls',
        route='wall_control/createWallControl/doorbell',
        factory='createWallControl',
        default_preset='At Rest',
        fields=(
            Field('pressed', 'Press Depth', '%', (0.0, 100.0), 0.0, 'State', 2,
                  {'Half Pressed': 50.0, 'Ringing': 100.0},
                  'Depress the porcelain bell push button inside its turned brass rosette'),
        ),
        to_js=lambda v: {'variant': 'device.doorbell'},
        api_calls=lambda v: [('setPressed', round((v['pressed'] / 100.0) * 0.004, 6))],
        sources=('Traditional European brass rosette front doorbell with porcelain button',),
        origin='wall',
        group_tag='openings',
    ))

    specs.append(ObjectSpec(
        kind='bell_pull',
        label='Mechanical Bell Pull',
        home=CONTROLS_HOME,
        subgroup='Wall Controls',
        route='wall_control/createWallControl/bell_pull',
        factory='createWallControl',
        default_preset='Seated Flush',
        fields=(
            Field('pulled', 'Pull Extension', '%', (0.0, 100.0), 0.0, 'State', 2,
                  {'Half Pull': 50.0, 'Full Ring': 100.0},
                  'Draw the brass front-door bell pull knob forward out of its socket'),
        ),
        to_js=lambda v: {'variant': 'device.bell_pull'},
        api_calls=lambda v: [('setPulled', round((v['pulled'] / 100.0) * 0.045, 6))],
        sources=('19th-century European mechanical wire-crank brass front-door bell pull',),
        origin='center',
        group_tag='openings',
    ))

    specs.append(ObjectSpec(
        kind='thermostat',
        label='Round Dial Thermostat',
        home=CONTROLS_HOME,
        subgroup='Wall Controls',
        route='wall_control/createWallControl/thermostat',
        factory='createWallControl',
        default_preset='Mid Range (20 °C)',
        fields=(
            Field('dial', 'Dial Angle', 'rad', (-2.20, 2.20), 0.0, 'State', 2,
                  {'Cool Setting': -1.65, 'Warm Setting': 1.65},
                  'Rotate the round thermostat temperature dial ring'),
        ),
        to_js=lambda v: {'variant': 'device.thermostat'},
        api_calls=lambda v: [('setHandle', round(v['dial'], 5))],
        sources=('Mid-century round mechanical bimetallic wall dial thermostat (Honeywell Round pattern)',),
        origin='wall',
        group_tag='openings',
    ))

    # C10/C11: Rich material/colour presets with purely visual descriptive names (zero invented places;
    # >= 3 visually distinct presets for every opening and wall control, defaults identical to JS).
    wall_controls = {'toggle_switch', 'rocker_switch', 'push_button', 'lift_call', 'doorbell', 'bell_pull', 'thermostat'}
    c10_map = {
        'plank_great': (
            'Medieval Strap-Hinge (V&A 84679)',
            {'Narrow Chapel': 'Dark Walnut Pointed, Ajar', 'Abbey Portal': 'Ebonised Oak Square, Wide Open'},
            {
                'Dark Walnut Pointed, Ajar': {'finish': M('walnut'), 'second_colour': COL_CHARCOAL},
                'Ebonised Oak Square, Wide Open': {'finish': M('ebony'), 'second_colour': COL_GOLD},
            },
        ),
        'oak_panelled': (
            'Tudor Oak (V&A 133856)',
            {'Cottage Door': 'Painted Forest Oak, Ajar', 'Manor Parlour': 'Rich Mahogany Panel, Wide Open'},
            {
                'Painted Forest Oak, Ajar': {'finish': M('ironGallDeep'), 'main_colour': COL_FOREST, 'second_colour': COL_GOLD},
                'Rich Mahogany Panel, Wide Open': {'finish': M('mahogany'), 'second_colour': COL_GOLD},
            },
        ),
        'six_panel': (
            'Georgian Mahogany (V&A 1304458)',
            {'Townhouse Study': 'Deep Navy Painted, Ajar', 'Drawing Room': 'Ivory & Gilt Six-Panel, Open'},
            {
                'Deep Navy Painted, Ajar': {'finish': M('ironGallDeep'), 'main_colour': COL_NAVY, 'second_colour': COL_GOLD},
                'Ivory & Gilt Six-Panel, Open': {'finish': M('ink'), 'main_colour': COL_IVORY, 'second_colour': COL_GOLD},
            },
        ),
        'salon_pair': (
            'French Boiserie (Met 207753)',
            {'Reception Pair': 'Celadon & Gold Boiserie, Ajar', 'Grand Gallery': 'Deep Crimson & Gold Pair, Open'},
            {
                'Celadon & Gold Boiserie, Ajar': {'finish': M('ink'), 'main_colour': COL_CELADON, 'second_colour': COL_GOLD},
                'Deep Crimson & Gold Pair, Open': {'finish': M('ironGallDeep'), 'main_colour': COL_OXBLOOD, 'second_colour': COL_GOLD},
            },
        ),
        'carved_leaf': (
            'Carved Cypress (Met 447633)',
            {'Sanctuary Side': 'Dark Walnut Carved, Ajar', 'Hall Entrance': 'Gilded Mahogany Carved, Open'},
            {
                'Dark Walnut Carved, Ajar': {'finish': M('walnut')},
                'Gilded Mahogany Carved, Open': {'finish': M('mahogany'), 'second_colour': COL_GOLD},
            },
        ),
        'star_pair': (
            'Mamluk Star Pair (Met 444812)',
            {'Courtyard Niche': 'Ebony & Ivory Marquetry, Ajar', 'Audience Pair': 'Mahogany & Gold Marquetry, Open'},
            {
                'Ebony & Ivory Marquetry, Ajar': {'finish': M('ebony'), 'second_colour': COL_IVORY},
                'Mahogany & Gold Marquetry, Open': {'finish': M('mahogany'), 'second_colour': COL_GOLD},
            },
        ),
        'swahili_pair': (
            'Zanzibar Bossed (Met 930777)',
            {'Merchant House': 'Aged Oak & Brass Bosses, Ajar', 'Palace Portal': 'Ebonised Timber & Gold, Open'},
            {
                'Aged Oak & Brass Bosses, Ajar': {'finish': M('oak'), 'second_colour': COL_GOLD},
                'Ebonised Timber & Gold, Open': {'finish': M('ebony'), 'second_colour': COL_GOLD},
            },
        ),
        'bronze_pair': (
            'Cast Bronze Relief (V&A 40946)',
            {'Chapel Bronze': 'Verdigris Copper Relief, Ajar', 'Civic Portal': 'Burnished Gold Relief, Wide Open'},
            {
                'Verdigris Copper Relief, Ajar': {'finish': M('copper'), 'main_colour': COL_VERDIGRIS},
                'Burnished Gold Relief, Wide Open': {'finish': M('gold'), 'second_colour': COL_CHARCOAL},
            },
        ),
        'deco_metal': (
            '1930s Grille (V&A 138142)',
            {'Elevator Lobby': 'Polished Chrome Grille, Ajar', 'Bank Vestibule': 'Burnished Gold & Black, Open'},
            {
                'Polished Chrome Grille, Ajar': {'finish': M('chrome'), 'second_colour': COL_SLATE},
                'Burnished Gold & Black, Open': {'finish': M('gold'), 'second_colour': COL_CHARCOAL},
            },
        ),
        'flush_lever': (
            'Steel Flush Door, Closed',
            {'Utility Closet': 'Slate Painted Steel, Ajar', 'Corridor Fire Door': 'Crimson Fire-Rated Steel, Open'},
            {
                'Slate Painted Steel, Ajar': {'finish': M('ironGall'), 'main_colour': COL_SLATE},
                'Crimson Fire-Rated Steel, Open': {'finish': M('plasticGloss'), 'main_colour': COL_CRIMSON, 'second_colour': COL_PEWTER},
            },
        ),
        'glass_leaf': (
            'Clear Tempered Door, Stainless',
            {'Office Entry': 'Aged Brass Hardware, Ajar', 'Showroom Leaf': 'Matte Black Frame, Wide Open'},
            {
                'Aged Brass Hardware, Ajar': {'finish': M('brass'), 'second_colour': COL_GOLD},
                'Matte Black Frame, Wide Open': {'finish': M('castIron'), 'second_colour': COL_CHARCOAL},
            },
        ),
        'shoji_pair': (
            'Natural Cedar Shoji, Closed',
            {'Tea Room': 'Dark Walnut Shoji, Half Open', 'Engawa Wide': 'Charred Ebony Shoji, Wide Open'},
            {
                'Dark Walnut Shoji, Half Open': {'finish': M('walnut'), 'second_colour': COL_CREAM},
                'Charred Ebony Shoji, Wide Open': {'finish': M('ebony'), 'second_colour': COL_IVORY},
            },
        ),
        'barn_slider': (
            'Oak Plank Slider, Closed',
            {'Pantry Slider': 'Dark Walnut Plank, Half Open', 'Loft Wide': 'Slate-Painted Timber, Wide Open'},
            {
                'Dark Walnut Plank, Half Open': {'finish': M('walnut'), 'second_colour': COL_CHARCOAL},
                'Slate-Painted Timber, Wide Open': {'finish': M('ironGall'), 'main_colour': COL_SLATE, 'second_colour': COL_CHARCOAL},
            },
        ),
        'revolving': (
            'Four-Wing Bronze Drum Door',
            {'Compact Lobby': 'Polished Chrome Four-Wing, Turned', 'Grand Three-Wing': 'Blackened Iron Three-Wing, Wide'},
            {
                'Polished Chrome Four-Wing, Turned': {'finish': M('chrome')},
                'Blackened Iron Three-Wing, Wide': {'finish': M('castIron'), 'second_colour': COL_GOLD},
            },
        ),
        'hinged_door': (
            'Solid Timber Door, Closed',
            {'Narrow Glazed': 'Cream Painted Glazed, Ajar', 'Wide Hallway': 'Mahogany Solid Door, Wide Open'},
            {
                'Cream Painted Glazed, Ajar': {'finish': M('ink'), 'main_colour': COL_CREAM, 'second_colour': COL_GOLD},
                'Mahogany Solid Door, Wide Open': {'finish': M('mahogany'), 'second_colour': COL_GOLD},
            },
        ),
        'lancet': (
            'Stained Lancet (V&A 7321)',
            {'Narrow Chancel': 'Warm Sandstone Round Arch, Dim', 'Wide Nave': 'Dark Slate Square Head, Dusk'},
            {
                'Warm Sandstone Round Arch, Dim': {'finish': M('sandstone'), 'second_colour': COL_COBALT},
                'Dark Slate Square Head, Dusk': {'finish': M('slate'), 'second_colour': COL_CRIMSON},
            },
        ),
        'rose': (
            'Stone Rose Window, Full Glow',
            {'Chapel Oculus': 'Warm Sandstone Rose, Compact', 'Transept Rose': 'Dark Slate Rose, Wide Dusk'},
            {
                'Warm Sandstone Rose, Compact': {'finish': M('sandstone'), 'second_colour': COL_AMBER},
                'Dark Slate Rose, Wide Dusk': {'finish': M('slate'), 'second_colour': COL_COBALT},
            },
        ),
        'mullioned_casement': (
            'Tudor Oak Casement (V&A 1247653)',
            {'Cottage Casement': 'Weathered Sandstone Mullions, Ajar', 'Hall Mullion': 'Dark Walnut Mullions, Wide Open'},
            {
                'Weathered Sandstone Mullions, Ajar': {'finish': M('sandstone')},
                'Dark Walnut Mullions, Wide Open': {'finish': M('walnut'), 'second_colour': COL_CHARCOAL},
            },
        ),
        'oriel': (
            'Corbelled Oak Oriel (V&A 8165)',
            {'Narrow Bay': 'Limestone Corbel Oriel, Narrow', 'Grand Oriel': 'Dark Walnut Oriel, Wide'},
            {
                'Limestone Corbel Oriel, Narrow': {'finish': M('sandstone')},
                'Dark Walnut Oriel, Wide': {'finish': M('walnut'), 'second_colour': COL_GOLD},
            },
        ),
        'jali': (
            'Carved Marble Jali (Met 453241)',
            {'Clerestory Lattice': 'Red Sandstone Jali, Compact', 'Pavilion Screen': 'Warm Buff Sandstone Jali, Tall'},
            {
                'Red Sandstone Jali, Compact': {'finish': M('brick'), 'main_colour': COL_TERRACOTTA},
                'Warm Buff Sandstone Jali, Tall': {'finish': M('sandstone'), 'main_colour': COL_SAND},
            },
        ),
        'georgian_sash': (
            'Six-Over-Six Box Sash, Closed',
            {'Attic Sash': 'Ivory Painted Sash, Half Raised', 'Piano Nobile': 'Forest Green Sash, Tall Open'},
            {
                'Ivory Painted Sash, Half Raised': {'finish': M('ink'), 'main_colour': COL_IVORY},
                'Forest Green Sash, Tall Open': {'finish': M('ironGallDeep'), 'main_colour': COL_FOREST, 'second_colour': COL_CREAM},
            },
        ),
        'victorian_sash': (
            'Horned Box Sash, Closed',
            {'Bedroom Sash': 'Oxblood Painted Sash, Half Open', 'Parlour Tall': 'Dark Walnut Sash, Tall Open'},
            {
                'Oxblood Painted Sash, Half Open': {'finish': M('ironGallDeep'), 'main_colour': COL_OXBLOOD, 'second_colour': COL_IVORY},
                'Dark Walnut Sash, Tall Open': {'finish': M('walnut')},
            },
        ),
        'mashrabiya': (
            'Turned Mashrabiya (Met 445978)',
            {'Alley Hatch': 'Dark Walnut Lattice, Ajar', 'Courtyard Bay': 'Mahogany & Brass Lattice, Open'},
            {
                'Dark Walnut Lattice, Ajar': {'finish': M('walnut')},
                'Mahogany & Brass Lattice, Open': {'finish': M('mahogany'), 'second_colour': COL_GOLD},
            },
        ),
        'clerestory': (
            'Round-Head Hopper, Closed',
            {'Corridor Vent': 'Sandstone Pointed Hopper, Ajar', 'Hall Clerestory': 'Dark Iron Square Hopper, Open'},
            {
                'Sandstone Pointed Hopper, Ajar': {'finish': M('sandstone')},
                'Dark Iron Square Hopper, Open': {'finish': M('castIron')},
            },
        ),
        'shoji_screen': (
            'Cedar Shoji Window, Closed',
            {'Alcove Light': 'Dark Walnut Lattice, Half Open', 'Garden Panorama': 'Blackened Frame, Wide Open'},
            {
                'Dark Walnut Lattice, Half Open': {'finish': M('walnut')},
                'Blackened Frame, Wide Open': {'finish': M('ebony'), 'second_colour': COL_CREAM},
            },
        ),
        'shutters': (
            'Painted Louvred Shutters, Closed',
            {'Small Casement': 'Sage Green Shutters, Ajar', 'French Balcony': 'Slate Blue Tall Shutters, Open'},
            {
                'Sage Green Shutters, Ajar': {'finish': M('ironGall'), 'main_colour': COL_SAGE},
                'Slate Blue Tall Shutters, Open': {'finish': M('ironGall'), 'main_colour': COL_SLATE},
            },
        ),
        'picture': (
            'Dark-Frame Picture Window',
            {'Studio Light': 'Natural Oak Frame, Medium', 'Panorama View': 'Brushed Stainless Frame, Wide'},
            {
                'Natural Oak Frame, Medium': {'finish': M('oak')},
                'Brushed Stainless Frame, Wide': {'finish': M('stainless')},
            },
        ),
        'curtain_wall': (
            'Aluminium Mullion Bay, Closed',
            {'Two-Bay Office': 'Dark Bronze Mullions, Vent Ajar', 'Atrium Three-Bay': 'Black Steel Mullions, Vent Open'},
            {
                'Dark Bronze Mullions, Vent Ajar': {'finish': M('bronzeDark')},
                'Black Steel Mullions, Vent Open': {'finish': M('castIron')},
            },
        ),
        'curtain': (
            'Linen Drapes on Brass Rail',
            {'Single Window': 'Crimson Velvet Drapes, Half Drawn', 'Bay Span': 'Deep Navy Drapes, Wide Open'},
            {
                'Crimson Velvet Drapes, Half Drawn': {'finish': M('velvet'), 'main_colour': COL_OXBLOOD, 'second_colour': COL_GOLD},
                'Deep Navy Drapes, Wide Open': {'finish': M('velvet'), 'main_colour': COL_NAVY, 'second_colour': COL_PEWTER},
            },
        ),
        'gothic_casement_window': (
            'Dark Ashlar & Crimson Velvet',
            {'Narrow Lancet': 'Warm Limestone & Forest Velvet', 'Tall Library Bay': 'Pale Marble & Midnight Velvet'},
            {
                'Warm Limestone & Forest Velvet': {'finish': M('sandstone')},
                'Pale Marble & Midnight Velvet': {'finish': M('marble')},
            },
        ),
        'toggle_switch': (
            'Brass Toggle on Wood, Off',
            {'Switched On': 'Dark Bronze Toggle, Switched On'},
            {
                'Dark Bronze Toggle, Switched On': {'on': True, 'finish': M('bronzeDark'), 'second_colour': COL_WALNUT},
                'Antique Silver Toggle, Off': {'on': False, 'finish': M('silver'), 'second_colour': COL_CHARCOAL},
            },
        ),
        'rocker_switch': (
            'Ivory Moulded Rocker, Off',
            {'Switched On': 'Matte Charcoal Rocker, On'},
            {
                'Matte Charcoal Rocker, On': {'on': True, 'finish': M('castIron'), 'main_colour': COL_CHARCOAL, 'second_colour': COL_PEWTER},
                'Antique Brass Rocker, On': {'on': True, 'finish': M('brass'), 'second_colour': COL_GOLD},
            },
        ),
        'push_button': (
            'Brushed Steel Push Button, Up',
            {'Half Pressed': 'Cast-Iron & Crimson Button, Half', 'Fully Depressed': 'Aged Brass & Emerald, Pressed'},
            {
                'Cast-Iron & Crimson Button, Half': {'finish': M('castIron'), 'second_colour': COL_CRIMSON},
                'Aged Brass & Emerald, Pressed': {'finish': M('brass'), 'second_colour': COL_EMERALD},
            },
        ),
        'lift_call': (
            'Brushed Metal Call Plate, Idle',
            {'Up Called': 'Antique Brass Plate, Up Lit', 'Both Called': 'Dark Bronze Plate, Both Lit', 'Down Called': 'Polished Chrome Plate, Down Lit'},
            {
                'Antique Brass Plate, Up Lit': {'finish': M('brass')},
                'Dark Bronze Plate, Both Lit': {'finish': M('bronzeDark')},
                'Polished Chrome Plate, Down Lit': {'finish': M('chrome')},
            },
        ),
        'doorbell': (
            'Turned Brass Rosette, At Rest',
            {'Half Pressed': 'Dark Bronze Rosette, Half Press', 'Ringing': 'Antique Silver & Ivory, Ringing'},
            {
                'Dark Bronze Rosette, Half Press': {'finish': M('bronzeDark'), 'second_colour': COL_CREAM},
                'Antique Silver & Ivory, Ringing': {'finish': M('silver'), 'second_colour': COL_IVORY},
            },
        ),
        'bell_pull': (
            'Turned Brass Bell Pull, Flush',
            {'Half Pull': 'Dark Bronze Bell Pull, Half Out', 'Full Ring': 'Aged Copper Bell Pull, Extended'},
            {
                'Dark Bronze Bell Pull, Half Out': {'finish': M('bronzeDark')},
                'Aged Copper Bell Pull, Extended': {'finish': M('copper')},
            },
        ),
        'thermostat': (
            'Brushed Metal Dial, Mid (20 °C)',
            {'Cool Setting': 'Burnished Gold Dial, Cool', 'Warm Setting': 'Matte Black & Brass Dial, Warm'},
            {
                'Burnished Gold Dial, Cool': {'finish': M('gold'), 'second_colour': COL_CREAM},
                'Matte Black & Brass Dial, Warm': {'finish': M('castIron'), 'second_colour': COL_GOLD},
            },
        ),
    }

    def _pal(kind):
        if kind in wall_controls or kind in ('bronze_pair', 'deco_metal', 'glass_leaf', 'revolving', 'curtain_wall'):
            return FINISH_METAL
        if kind in ('flush_lever', 'picture'):
            return FINISH_PAINTED
        if kind == 'curtain':
            return FINISH_FABRIC
        if kind in ('plank_great', 'oak_panelled', 'six_panel', 'salon_pair', 'carved_leaf', 'star_pair', 'swahili_pair',
                    'shoji_pair', 'barn_slider', 'hinged_door', 'shoji_screen', 'shutters', 'mashrabiya',
                    'georgian_sash', 'victorian_sash'):
            return FINISH_WOOD
        return FINISH_ARCH

    return [
        enrich_spec(
            s, Field,
            palette=_pal(s.kind),
            default_preset=c10_map[s.kind][0],
            rename_existing=c10_map[s.kind][1],
            presets_map=c10_map[s.kind][2],
        )
        for s in specs
    ]
