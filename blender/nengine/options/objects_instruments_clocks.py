# SPDX-License-Identifier: GPL-3.0-or-later
"""Option tables, measured limits and sourced presets for all 29 clocks, busts, instruments, mechanisms and music gear."""
from math import degrees, radians

from .finishes import (
    COL_AMBER, COL_CHARCOAL, COL_CREAM, COL_CRIMSON, COL_GOLD, COL_IVORY,
    COL_MAHOGANY, COL_NAVY, COL_OCHRE, COL_OXBLOOD, COL_PEWTER, COL_SAND,
    COL_SLATE, COL_VERDIGRIS, COL_WALNUT, FINISH_METAL, FINISH_PAINTED,
    FINISH_WOOD, M, enrich_spec,
)
from .objects import ObjectSpec

CLOCKS_HOME = 'Props/Clocks and machines'
ART_HOME = 'Props/Art and signs'
MUSIC_HOME = 'Props/Instruments'
GAMES_HOME = 'Props/Games and sport'

BUST_FINISHES = ('Carrara Marble', 'Studio Plaster', 'Patinated Bronze')
BUST_FINISH_TO_JS = {
    'Carrara Marble': 'marble',
    'Studio Plaster': 'plaster',
    'Patinated Bronze': 'bronze',
}

CONVEYOR_ITEMS = ('Folios', 'Index Cards', 'Cubes', 'Cylinders')
CONVEYOR_ITEM_TO_JS = {'Folios': 'folio', 'Index Cards': 'card', 'Cubes': 'cube', 'Cylinders': 'cylinder'}

CHUTE_ITEMS = ('Brass Spheres', 'Tokens', 'Cards')
CHUTE_ITEM_TO_JS = {'Brass Spheres': 'sphere', 'Tokens': 'token', 'Cards': 'card'}


def _pendulum_clock_post_build(K, root, values):
    """Bridge pendulum pivot and counterweight chains up into the hood seatboard (closes JS 20-40 mm gap)."""
    piv = None
    ledge = None
    chains = []

    def visit(o):
        nonlocal piv, ledge
        nm = o.name or ''
        if nm.endswith('.pendulumPivot'):
            piv = o
        elif nm.endswith('.hoodLedge'):
            ledge = o
        elif '.chain_' in nm:
            chains.append(o)

    root.traverse(visit)
    if piv is not None and ledge is not None:
        g = piv.parent
        top_y = float(ledge.position.y)
        bot_y = float(piv.position.y) - 0.008
        if top_y > bot_y:
            K.cylOn(g, K.m.brass, 0.0, bot_y, float(piv.position.z), 0.009, (top_y - bot_y) + 0.012, 10).name = f'{g.name}.pendulumHanger'
        for idx, ch in enumerate(chains):
            K.cylOn(g, K.m.brass, float(ch.position.x), top_y - 0.042, float(ch.position.z), 0.007, 0.052, 8).name = f'{g.name}.chainPulley{idx}'


def _cheval_mirror_post_build(K, root, values):
    """Extend brass trunnion axles inward from the uprights into the mirror frame stiles (closes JS 15 mm gap)."""
    knobs = []

    def visit(o):
        if (o.name or '').endswith('.pivotKnob'):
            knobs.append(o)

    root.traverse(visit)
    if knobs:
        g = knobs[0].parent
        w = float(values['width'])
        for idx, kn in enumerate(knobs):
            sx = -1.0 if float(kn.position.x) < 0.0 else 1.0
            y = float(kn.position.y)
            pin = K.cyl(g, K.m.brass, sx * (w * 0.5 + 0.022), y, 0.0, 0.009, 0.070, 10)
            pin.rotation.z = 1.5707963267948966
            pin.name = f'{g.name}.trunnionPin{idx}'


def _jazz_drum_kit_post_build(K, root, values):
    """Add 3-prong chrome snare basket cradle connecting the tripod post up to the snare shell (closes JS 16 mm gap)."""
    basket = None

    def visit(o):
        nonlocal basket
        if (o.name or '').endswith('.snareBasket'):
            basket = o

    root.traverse(visit)
    if basket is not None:
        g = basket.parent
        sx = float(basket.position.x)
        sy = float(basket.position.y)
        sz = float(basket.position.z)
        snare_bot = sy - 0.135
        hub_y = snare_bot - 0.026
        K.cylOn(g, K.m.chrome, sx, hub_y, sz, 0.015, 0.028, 12).name = f'{g.name}.snareCradleHub'
        for k in range(3):
            a = k * 2.0943951023931953 + 0.5235987755982988
            import math
            tx = sx + math.cos(a) * 0.165
            tz = sz + math.sin(a) * 0.165
            K.rod(g, K.m.chrome, [sx, hub_y + 0.012, sz], [tx, snare_bot + 0.006, tz], 0.006, 8).name = f'{g.name}.snareBasketArm{k}'


def _music_stand_post_build(K, root, _values):
    """Add cast-iron tilt-head yoke and brass thumbscrew bridging innerShaft to the slotted desk.

    Fixes JS music_instruments.js:1503 where 6 evenly spaced desk ribs leave a 52 mm empty central slot
    around x=0 with no mounting clamp connecting innerShaft to the desk when withSheet=False.
    """
    desk = None
    for o in root.children:
        if (o.name or '').endswith('.desk'):
            desk = o
            break
    if desk is None:
        for ch in root.children:
            for o in getattr(ch, 'children', ()):
                if (o.name or '').endswith('.desk'):
                    desk = o
                    break
    if desk is None:
        return
    iron_mat = K.m['castIron']
    brass_mat = K.m['brass']
    # Rear cross-yoke spanning across the two inner vertical ribs (x = +/-0.0442 m) and shaft top (0,0,0).
    K.box(desk, iron_mat, 0.0, 0.0, -0.008, 0.112, 0.032, 0.014).name = f'{desk.name}.tiltYoke'
    knob = K.cyl(desk, brass_mat, 0.0, 0.0, -0.022, 0.009, 0.016, 12)
    knob.rotation.x = radians(90)
    knob.name = f'{desk.name}.tiltKnob'


def _cam_rocker_drive_post_build(K, root, values):
    """Shift cantilevered guideColumn clear of the cam nose swept radius (closes JS mechanisms.js:2305 collision)."""
    s = float(values['scale']) / 100.0
    col = None
    arm = None

    def visit(o):
        nonlocal col, arm
        nm = o.name or ''
        if nm.endswith('.guideColumn'):
            col = o
        elif nm.endswith('.guideArm'):
            arm = o

    root.traverse(visit)
    if col is not None:
        col.position.x = float(col.position.x) - 0.024 * s
    if arm is not None:
        arm.position.x = float(arm.position.x) - 0.012 * s
        arm.scale.x = float(arm.scale.x) * (0.128 / 0.104)


def build_instruments_clocks_specs(Field):
    """Return all 29 ObjectSpec rows for Clocks, Sculptures, Instruments, Mechanisms and Music."""
    specs = []

    # ── Clocks & Classical Sculptures (2) ────────────────────────────────────

    specs.append(ObjectSpec(
        kind='pendulum_clock',
        label='Longcase Pendulum Clock',
        home=CLOCKS_HOME,
        subgroup='Clocks & Instruments',
        route='clock/createPendulumClock',
        factory='createPendulumClock',
        default_preset='Ebony Gothic Longcase',
        fields=(
            Field('style', 'Case Style', 'choice', ('Ebony Gothic', 'Walnut Tallcase'), 'Ebony Gothic', 'Form', 2,
                  {'Walnut Tallcase': 'Walnut Tallcase', 'Tall Gallery Clock': 'Ebony Gothic'},
                  'Choose between pointed-spire ebony Gothic and swan-neck walnut tallcase'),
            Field('width', 'Case Width', 'm', (0.42, 0.62), 0.48, 'Size', 2,
                  {'Walnut Tallcase': 0.48, 'Tall Gallery Clock': 0.56},
                  'Set the overall width across the clock plinth and hood'),
            Field('depth', 'Case Depth', 'm', (0.28, 0.42), 0.34, 'Size', 3,
                  {'Tall Gallery Clock': 0.38},
                  'Set the front-to-back depth of the longcase cabinet'),
            Field('height', 'Case Height', 'm', (1.90, 2.48), 2.18, 'Size', 2,
                  {'Walnut Tallcase': 2.18, 'Tall Gallery Clock': 2.40},
                  'Set the standing height of the clock case'),
            Field('time', 'Clock Phase', 's', (0.0, 60.0), 0.0, 'Pose', 3,
                  {'Walnut Tallcase': 12.5, 'Tall Gallery Clock': 30.0},
                  'Advance the pendulum swing and dial hands'),
        ),
        to_js=lambda v: {
            'style': 'walnut_tallcase' if v['style'] == 'Walnut Tallcase' else 'ebony_gothic',
            'width': v['width'],
            'depth': v['depth'],
            'height': v['height'],
        },
        api_calls=lambda v: [('setTime', round(v['time'], 4))],
        post_build=_pendulum_clock_post_build,
        sources=('19th-century Gothic Revival and Georgian longcase pendulum clock proportions',),
        group_tag='instruments_clocks',
    ))

    specs.append(ObjectSpec(
        kind='classical_bust',
        label='Classical Portrait Bust',
        home=ART_HOME,
        subgroup='Sculptures',
        route='sculpture/createClassicalBust',
        factory='createClassicalBust',
        default_preset='Marble Athena',
        fields=(
            Field('subject', 'Subject', 'choice', ('Athena', 'Philosopher', 'Laureate'), 'Athena', 'Form', 2,
                  {'Bronze Philosopher': 'Philosopher', 'Plaster Laureate': 'Laureate'},
                  'Choose among crested Athena, bearded Philosopher and wreathed Laureate'),
            Field('finish', 'Material', 'choice', BUST_FINISHES, 'Carrara Marble', 'Finish', 2,
                  {'Bronze Philosopher': 'Patinated Bronze', 'Plaster Laureate': 'Studio Plaster'},
                  'Select Carrara marble, studio plaster or patinated bronze'),
            Field('scale', 'Scale', '%', (70.0, 145.0), 100.0, 'Size', 2,
                  {'Bronze Philosopher': 115.0, 'Plaster Laureate': 90.0},
                  'Scale the bust and turned socle proportionally'),
        ),
        to_js=lambda v: {
            'style': v['subject'].lower(),
            'finish': BUST_FINISH_TO_JS[v['finish']],
            'scale': round(v['scale'] / 100.0, 4),
        },
        sources=('Neoclassical portrait bust proportions on turned stone socle plinths',),
        group_tag='instruments_clocks',
    ))

    # ── Scientific & Studio Instruments (12) ─────────────────────────────────

    specs.append(ObjectSpec(
        kind='cheval_mirror',
        label='Cheval Optical Mirror',
        home=CLOCKS_HOME,
        subgroup='Clocks & Instruments',
        route='instrument/createChevalOpticalMirror',
        factory='createChevalOpticalMirror',
        default_preset='Studio Cheval (1.36 m)',
        fields=(
            Field('width', 'Glass Width', 'm', (0.42, 0.80), 0.56, 'Size', 2,
                  {'Narrow Dressing': 0.46, 'Wide Atelier': 0.72},
                  'Set the framed glass width between the turned cheval uprights'),
            Field('height', 'Glass Height', 'm', (1.05, 1.50), 1.36, 'Size', 2,
                  {'Narrow Dressing': 1.18, 'Wide Atelier': 1.48},
                  'Set the vertical glass height carried between the brass trunnions'),
            Field('tilt', 'Mirror Tilt', 'rad', (-0.42, 0.42), 0.0, 'Pose', 2,
                  {'Narrow Dressing': 0.14, 'Wide Atelier': -0.12},
                  'Tilt the cheval mirror frame on its side trunnions'),
        ),
        to_js=lambda v: {'width': v['width'], 'height': v['height']},
        api_calls=lambda v: [('setTilt', round(v['tilt'], 5))],
        post_build=_cheval_mirror_post_build,
        sources=('19th-century floor-standing swinging cheval dressing and optical mirror proportions',),
        group_tag='instruments_clocks',
    ))

    specs.append(ObjectSpec(
        kind='ceiling_oculus',
        label='Suspended Ceiling Oculus',
        home=CLOCKS_HOME,
        subgroup='Clocks & Instruments',
        route='instrument/createCeilingOculus',
        factory='createCeilingOculus',
        default_preset='Standard Ring (0.46 m)',
        fields=(
            Field('radius', 'Oculus Radius', 'm', (0.30, 0.78), 0.46, 'Size', 2,
                  {'Compact Skylight': 0.34, 'Grand Rotunda': 0.68},
                  'Set the brass oculus aperture radius'),
            Field('drop', 'Ceiling Drop', 'm', (0.24, 0.85), 0.42, 'Size', 2,
                  {'Compact Skylight': 0.30, 'Grand Rotunda': 0.68},
                  'Set the suspension drop below the ceiling mount'),
        ),
        to_js=lambda v: {'radius': v['radius'], 'drop': v['drop']},
        measure={'drop': ('z', 1.0)},
        origin='ceiling',
        sources=('Architectural suspended brass ceiling oculus ring and mount geometry',),
        group_tag='instruments_clocks',
    ))

    specs.append(ObjectSpec(
        kind='hand_crank_automaton',
        label='Hand-Crank Automaton',
        home=CLOCKS_HOME,
        subgroup='Clocks & Instruments',
        route='instrument/createHandCrankAutomaton',
        factory='createHandCrankAutomaton',
        default_preset='Rest Crank',
        fields=(
            Field('crank', 'Crank Rotation', 'rad', (0.0, 5.7596), 0.0, 'Pose', 2,
                  {'Quarter Turn': 1.5708, 'Half Turn': 3.1416},
                  'Turn the side brass hand-crank to drive the linked gears and cam'),
        ),
        to_js=lambda v: {},
        api_calls=lambda v: [('setCrank', round(v['crank'], 5))],
        sources=('19th-century tabletop brass-gear hand-cranked mechanical automaton',),
        group_tag='instruments_clocks',
    ))

    specs.append(ObjectSpec(
        kind='brass_scales',
        label='Brass Balance Scales',
        home=CLOCKS_HOME,
        subgroup='Clocks & Instruments',
        route='instrument/createBrassScales',
        factory='createBrassScales',
        default_preset='Level Balance',
        fields=(
            Field('tilt', 'Beam Tilt', 'rad', (-0.24, 0.24), 0.0, 'Pose', 2,
                  {'Left Heavy': 0.22, 'Right Heavy': -0.22},
                  'Tip the balance beam left or right while keeping both suspended pans plumb'),
        ),
        to_js=lambda v: {},
        api_calls=lambda v: [('setTilt', round(v['tilt'], 5))],
        sources=('19th-century apothecary equal-arm brass balance scales',),
        group_tag='instruments_clocks',
    ))

    specs.append(ObjectSpec(
        kind='tolerance_gimbal',
        label='Precision Brass Gimbal',
        home=CLOCKS_HOME,
        subgroup='Clocks & Instruments',
        route='instrument/createToleranceGimbal',
        factory='createToleranceGimbal',
        default_preset='Level Rings',
        fields=(
            Field('outer', 'Outer Ring Tilt', 'rad', (-0.85, 0.85), 0.0, 'Pose', 2,
                  {'Tilted Axes': 0.45, 'Steep Precession': -0.70},
                  'Rotate the outer gimbal ring on its yoke bearings'),
            Field('inner', 'Inner Ring Tilt', 'rad', (-0.85, 0.85), 0.0, 'Pose', 2,
                  {'Tilted Axes': -0.55, 'Steep Precession': 0.60},
                  'Rotate the inner gyroscope ring about its perpendicular axis'),
        ),
        to_js=lambda v: {},
        api_calls=lambda v: [('setAngles', (round(v['outer'], 5), round(v['inner'], 5), 0.0))],
        sources=('Precision two-axis brass laboratory gyroscope and tolerance gimbal',),
        group_tag='instruments_clocks',
    ))

    specs.append(ObjectSpec(
        kind='relay_board',
        label='Electromagnetic Relay Board',
        home=CLOCKS_HOME,
        subgroup='Clocks & Instruments',
        route='instrument/createRelayBoard',
        factory='createRelayBoard',
        default_preset='Idle Relays',
        fields=(
            Field('pattern', 'Active Pattern', 'count', (0, 15), 0, 'State', 2,
                  {'Alternating': 5, 'All Energised': 15},
                  'Energise combinations of the four brass-coil armature relays'),
        ),
        to_js=lambda v: {},
        api_calls=lambda v: [('setPattern', int(v['pattern']))],
        sources=('Early 20th-century laboratory electromagnetic switching relay board',),
        group_tag='instruments_clocks',
    ))

    specs.append(ObjectSpec(
        kind='tuning_fork',
        label='Acoustic Tuning Fork',
        home=CLOCKS_HOME,
        subgroup='Clocks & Instruments',
        route='instrument/createTuningFork',
        factory='createTuningFork',
        default_preset='At Rest',
        fields=(
            Field('vibration', 'Tine Spread', '%', (0.0, 100.0), 0.0, 'Pose', 2,
                  {'Gentle Hum': 35.0, 'Struck Resonance': 85.0},
                  'Deflect the twin steel prongs on their oak resonance box'),
        ),
        to_js=lambda v: {},
        api_calls=lambda v: [('setVibration', round(v['vibration'] / 100.0, 4))],
        sources=('19th-century Helmholtz acoustic steel tuning fork on oak resonator box',),
        group_tag='instruments_clocks',
    ))

    specs.append(ObjectSpec(
        kind='geneva_tape_mechanism',
        label='Geneva Tape Mechanism',
        home=CLOCKS_HOME,
        subgroup='Clocks & Instruments',
        route='instrument/createGenevaTapeMechanism',
        factory='createGenevaTapeMechanism',
        default_preset='Zero Index',
        fields=(
            Field('angle', 'Drive Angle', 'rad', (0.0, 5.7596), 0.0, 'Pose', 2,
                  {'Mid Index': 1.5708, 'Advance Step': 3.1416},
                  'Turn the Geneva drive pin wheel to index the Maltese cross and tape reels'),
        ),
        to_js=lambda v: {},
        api_calls=lambda v: [('setAngle', round(v['angle'], 5))],
        sources=('Intermittent-motion Geneva Maltese-cross drive and tape reel mechanism',),
        group_tag='instruments_clocks',
    ))

    specs.append(ObjectSpec(
        kind='polygraph_drum',
        label='Recording Polygraph Drum',
        home=CLOCKS_HOME,
        subgroup='Clocks & Instruments',
        route='instrument/createPolygraphDrum',
        factory='createPolygraphDrum',
        default_preset='Start Trace',
        fields=(
            Field('time', 'Recording Time', 's', (0.0, 20.0), 0.0, 'Pose', 2,
                  {'Mid Trace': 6.5, 'Peak Deflection': 14.0},
                  'Rotate the chart drum and deflect the recording stylus needles'),
        ),
        to_js=lambda v: {},
        api_calls=lambda v: [('setTime', round(v['time'], 4))],
        sources=('Late 19th-century kymograph / polygraph rotating smoked-drum recorder',),
        group_tag='instruments_clocks',
    ))

    specs.append(ObjectSpec(
        kind='recursive_bin_hopper',
        label='Sorting Bin Hopper',
        home=CLOCKS_HOME,
        subgroup='Clocks & Instruments',
        route='instrument/createRecursiveBinHopper',
        factory='createRecursiveBinHopper',
        default_preset='Start Cycle',
        fields=(
            Field('progress', 'Feed Cycle', '%', (0.0, 95.0), 0.0, 'Pose', 2,
                  {'Mid Sort': 50.0, 'Drop Release': 85.0},
                  'Advance specimens through the bifurcating sorting hopper'),
        ),
        to_js=lambda v: {},
        api_calls=lambda v: [('setProgress', round(v['progress'] / 100.0, 4))],
        allow_floating=('ball',),
        allow_joinery=(('ball', 'bin'), ('ball', 'stay'), ('ball', 'chute'), ('ball', 'funnel')),
        sources=('Mechanical brass-and-oak tiered sorting bin hopper apparatus',),
        group_tag='instruments_clocks',
    ))

    specs.append(ObjectSpec(
        kind='marble_funnel_counter',
        label='Marble Funnel Counter',
        home=CLOCKS_HOME,
        subgroup='Clocks & Instruments',
        route='instrument/createMarbleFunnelCounter',
        factory='createMarbleFunnelCounter',
        default_preset='Start Count',
        fields=(
            Field('progress', 'Drop Cycle', '%', (0.0, 95.0), 0.0, 'Pose', 2,
                  {'Mid Descent': 45.0, 'Escapement Tick': 80.0},
                  'Advance counting marbles through the brass funnel and counter arm'),
        ),
        to_js=lambda v: {},
        api_calls=lambda v: [('setProgress', round(v['progress'] / 100.0, 4))],
        allow_joinery=(
            ('ball', 'post'), ('ball', 'railStay'), ('ball', 'crossbar'), ('ball', 'rail'),
            ('ball', 'bracket'), ('ball', 'base'), ('ball', 'collar'), ('ball', 'funnel'),
            ('ball', 'returnTube'), ('ball', 'chuteWall'),
        ),
        sources=('Mechanical marble-drop escapement counter instrument',),
        group_tag='instruments_clocks',
    ))

    specs.append(ObjectSpec(
        kind='chess_table_set',
        label='Mechanical Chess Table',
        home=GAMES_HOME,
        subgroup='Games & Sport',
        route='instrument/createChessTableSet',
        factory='createChessTableSet',
        default_preset='Opening Position',
        fields=(
            Field('file_idx', 'Arm File (a–h)', 'count', (0, 7), 3, 'Pose', 2,
                  {'King Pawn e4': 4, 'Rook Corner h7': 7},
                  'Move the articulated brass automaton arm to chess file a (0) through h (7)'),
            Field('rank_idx', 'Arm Rank (1–8)', 'count', (0, 7), 3, 'Pose', 2,
                  {'King Pawn e4': 3, 'Rook Corner h7': 6},
                  'Move the articulated brass automaton arm to chess rank 1 (0) through 8 (7)'),
        ),
        to_js=lambda v: {},
        api_calls=lambda v: [('reachSquare', (int(v['file_idx']), int(v['rank_idx'])))],
        sources=('Inlaid chess table with articulated mechanical playing arm',),
        group_tag='instruments_clocks',
    ))

    # ── Industrial Mechanical Drives (7) ─────────────────────────────────────

    specs.append(ObjectSpec(
        kind='void_conveyor',
        label='Hooded Belt Conveyor',
        home=CLOCKS_HOME,
        subgroup='Mechanical Drives',
        route='mechanisms/createVoidConveyor',
        factory='createVoidConveyor',
        default_preset='Folio Conveyor (2.4 m)',
        fields=(
            Field('length', 'Belt Length', 'm', (1.70, 4.20), 2.40, 'Size', 2,
                  {'Short Feeder': 1.80, 'Long Sorting Line': 3.60},
                  'Set the conveyor frame length between intake and discharge hoods'),
            Field('width', 'Belt Width', 'm', (0.36, 0.78), 0.52, 'Size', 2,
                  {'Short Feeder': 0.42, 'Long Sorting Line': 0.66},
                  'Set the roller bed and belt width'),
            Field('height', 'Bed Height', 'm', (0.68, 1.15), 0.86, 'Size', 2,
                  {'Short Feeder': 0.78, 'Long Sorting Line': 0.96},
                  'Set the working conveyor belt height above the floor'),
            Field('item_kind', 'Carried Items', 'choice', CONVEYOR_ITEMS, 'Folios', 'Form', 2,
                  {'Short Feeder': 'Index Cards', 'Long Sorting Line': 'Cylinders'},
                  'Choose the items travelling along the belt'),
            Field('phase', 'Belt Phase', '%', (0.0, 95.0), 0.0, 'Pose', 3,
                  {'Long Sorting Line': 40.0},
                  'Advance the belt rollers and carried items along the travel cycle'),
        ),
        to_js=lambda v: {
            'length': v['length'],
            'width': v['width'],
            'height': v['height'],
            'itemKind': CONVEYOR_ITEM_TO_JS[v['item_kind']],
        },
        api_calls=lambda v: [('setPhase', round(v['phase'] / 100.0, 4))],
        sources=('Industrial cast-frame hooded belt conveyor assembly',),
        group_tag='instruments_clocks',
    ))

    specs.append(ObjectSpec(
        kind='underfloor_drive',
        label='Underfloor Shaft Drive',
        home=CLOCKS_HOME,
        subgroup='Mechanical Drives',
        route='mechanisms/createUnderfloorDrive',
        factory='createUnderfloorDrive',
        default_preset='Glazed Trench (2.6 m)',
        fields=(
            Field('length', 'Trench Length', 'm', (1.60, 4.50), 2.60, 'Size', 2,
                  {'Short Bay': 1.80, 'Long Mill Bay': 3.80},
                  'Set the length of the glazed underfloor drive trench'),
            Field('width', 'Trench Width', 'm', (0.36, 0.72), 0.48, 'Size', 2,
                  {'Short Bay': 0.42, 'Long Mill Bay': 0.62},
                  'Set the width across the glazed iron floor frame'),
            Field('phase', 'Shaft Rotation', 'rad', (0.0, 5.7596), 0.0, 'Pose', 3,
                  {'Long Mill Bay': 1.5708},
                  'Rotate the line shaft, bevel gears and flywheel'),
        ),
        to_js=lambda v: {'length': v['length'], 'width': v['width']},
        api_calls=lambda v: [('setPhase', round(v['phase'], 5))],
        allow_joinery=(('pillowBody', 'shaftKey'),),
        origin='center',
        sources=('19th-century mill glazed underfloor power-transmission shaft trench',),
        group_tag='instruments_clocks',
    ))

    specs.append(ObjectSpec(
        kind='wall_gear_train',
        label='Wall-Mounted Gear Train',
        home=CLOCKS_HOME,
        subgroup='Mechanical Drives',
        route='mechanisms/createWallGearTrain',
        factory='createWallGearTrain',
        default_preset='Clockwork Train',
        fields=(
            Field('scale', 'Assembly Scale', '%', (65.0, 145.0), 100.0, 'Size', 2,
                  {'Compact Wall Train': 75.0, 'Tower Clockwork': 135.0},
                  'Scale the cast-iron wall brackets, meshing brass gears and pendulum'),
            Field('phase', 'Gear Rotation', 'rad', (0.0, 5.7596), 0.0, 'Pose', 2,
                  {'Tower Clockwork': 2.0944},
                  'Turn the meshing gear train and swing the regulating pendulum'),
        ),
        to_js=lambda v: {'scale': round(v['scale'] / 100.0, 4)},
        api_calls=lambda v: [('setPhase', round(v['phase'], 5))],
        allow_joinery=(('hub', 'pendulumRod'),),
        origin='wall',
        sources=('19th-century wall-mounted cast-iron and brass clockwork gear train',),
        group_tag='instruments_clocks',
    ))

    specs.append(ObjectSpec(
        kind='overhead_line_shaft',
        label='Overhead Line Shaft',
        home=CLOCKS_HOME,
        subgroup='Mechanical Drives',
        route='mechanisms/createOverheadLineShaft',
        factory='createOverheadLineShaft',
        default_preset='Factory Bay (3.2 m)',
        fields=(
            Field('length', 'Shaft Span', 'm', (1.80, 5.20), 3.20, 'Size', 2,
                  {'Single Machine': 2.10, 'Workshop Span': 4.60},
                  'Set the overhead shaft length between cast drop hangers'),
            Field('drop', 'Hanger Drop', 'm', (0.28, 0.72), 0.42, 'Size', 2,
                  {'Single Machine': 0.34, 'Workshop Span': 0.58},
                  'Set the drop from ceiling plates to shaft centreline'),
            Field('phase', 'Pulley Rotation', 'rad', (0.0, 5.7596), 0.0, 'Pose', 3,
                  {'Workshop Span': 1.5708},
                  'Rotate the overhead shaft and flat-belt pulleys'),
        ),
        to_js=lambda v: {'length': v['length'], 'dropHeight': v['drop']},
        api_calls=lambda v: [('setPhase', round(v['phase'], 5))],
        origin='center',
        sources=('19th-century factory ceiling-hung cast-iron line shafting and flat-belt pulleys',),
        group_tag='instruments_clocks',
    ))

    specs.append(ObjectSpec(
        kind='hooded_feed_chute',
        label='Hooded Gravity Feed Chute',
        home=CLOCKS_HOME,
        subgroup='Mechanical Drives',
        route='mechanisms/createHoodedFeedChute',
        factory='createHoodedFeedChute',
        default_preset='Brass Sphere Chute',
        fields=(
            Field('height', 'Intake Height', 'm', (1.05, 2.20), 1.45, 'Size', 2,
                  {'Low Bench Chute': 1.18, 'Tall Hopper Chute': 1.95},
                  'Set the height of the upper feed intake above the floor'),
            Field('reach', 'Horizontal Reach', 'm', (0.80, 1.85), 1.20, 'Size', 2,
                  {'Low Bench Chute': 0.92, 'Tall Hopper Chute': 1.60},
                  'Set the horizontal run from upper hopper to lower catch hood'),
            Field('item_kind', 'Feed Items', 'choice', CHUTE_ITEMS, 'Brass Spheres', 'Form', 2,
                  {'Low Bench Chute': 'Tokens', 'Tall Hopper Chute': 'Cards'},
                  'Choose the objects rolling or sliding down the glass-topped chute'),
            Field('progress', 'Feed Phase', '%', (0.0, 95.0), 0.0, 'Pose', 3,
                  {'Tall Hopper Chute': 45.0},
                  'Advance the items along the gravity chute'),
        ),
        to_js=lambda v: {
            'height': v['height'],
            'reach': v['reach'],
            'itemKind': CHUTE_ITEM_TO_JS[v['item_kind']],
        },
        api_calls=lambda v: [('setProgress', round(v['progress'] / 100.0, 4))],
        allow_floating=('disc', 'inlay', 'backing', 'card', 'sphere', 'band'),
        allow_joinery=(
            ('backing', 'midSaddle'), ('card', 'midSaddle'), ('disc', 'midSaddle'), ('inlay', 'midSaddle'),
            ('sphere', 'midSaddle'), ('band', 'midSaddle'),
            ('backing', 'midPillar'), ('card', 'midPillar'), ('disc', 'midPillar'), ('inlay', 'midPillar'),
            ('sphere', 'midPillar'), ('band', 'midPillar'),
        ),
        sources=('Industrial gravity-fed brass and glazed inspection chute',),
        group_tag='instruments_clocks',
    ))

    specs.append(ObjectSpec(
        kind='differential_assembly',
        label='Epicyclic Differential Gear',
        home=CLOCKS_HOME,
        subgroup='Mechanical Drives',
        route='mechanisms/createDifferentialAssembly',
        factory='createDifferentialAssembly',
        default_preset='Standard Epicyclic',
        fields=(
            Field('scale', 'Assembly Scale', '%', (65.0, 150.0), 100.0, 'Size', 2,
                  {'Watchmaker Model': 75.0, 'Heavy Demonstrator': 135.0},
                  'Scale the cast base, sun gear, planet carrier and ring gear'),
            Field('phase', 'Shaft Rotation', 'rad', (0.0, 5.7596), 0.0, 'Pose', 2,
                  {'Heavy Demonstrator': 1.5708},
                  'Turn the input shafts and orbit the planetary pinions'),
        ),
        to_js=lambda v: {'scale': round(v['scale'] / 100.0, 4)},
        api_calls=lambda v: [('setPhase', round(v['phase'], 5))],
        sources=('19th-century mechanical engineering teaching model of an epicyclic differential',),
        group_tag='instruments_clocks',
    ))

    specs.append(ObjectSpec(
        kind='cam_rocker_drive',
        label='Cam & Rocker Drive',
        home=CLOCKS_HOME,
        subgroup='Mechanical Drives',
        route='mechanisms/createCamRockerDrive',
        factory='createCamRockerDrive',
        default_preset='Elliptical Cam',
        fields=(
            Field('cam_kind', 'Cam Profile', 'choice', ('Elliptical', 'Eccentric'), 'Elliptical', 'Form', 2,
                  {'Eccentric Lift': 'Eccentric', 'Compact Elliptical': 'Elliptical'},
                  'Switch between a symmetrical elliptical cam and an eccentric disc cam'),
            Field('scale', 'Assembly Scale', '%', (65.0, 150.0), 100.0, 'Size', 2,
                  {'Eccentric Lift': 120.0, 'Compact Elliptical': 75.0},
                  'Scale the cast frame, flywheel, cam shaft and pivoted rocker arm'),
            Field('phase', 'Cam Rotation', 'rad', (0.0, 5.7596), 0.0, 'Pose', 2,
                  {'Eccentric Lift': 1.5708, 'Compact Elliptical': 3.1416},
                  'Rotate the cam shaft and lift the follower roller and rocker arm'),
        ),
        to_js=lambda v: {
            'camKind': 'eccentric' if v['cam_kind'] == 'Eccentric' else 'elliptical',
            'scale': round(v['scale'] / 100.0, 4),
        },
        api_calls=lambda v: [('setPhase', round(v['phase'], 5))],
        post_build=_cam_rocker_drive_post_build,
        sources=('Industrial cast-iron frame cam, follower roller and oscillating rocker arm assembly',),
        group_tag='instruments_clocks',
    ))

    # ── Musical Instruments & Stage Stands (8) ───────────────────────────────

    specs.append(ObjectSpec(
        kind='upright_piano',
        label='Upright Piano',
        home=MUSIC_HOME,
        subgroup='Musical Instruments',
        route='music_instrument/createUprightPiano',
        factory='createUprightPiano',
        default_preset='Studio Upright (1.28 m)',
        fields=(
            Field('width', 'Width', 'm', (1.34, 1.62), 1.48, 'Size', 2,
                  {'Spinet Compact': 1.38, 'Concert Upright': 1.58},
                  'Set the overall width across the cheek blocks and music case'),
            Field('height', 'Height', 'm', (1.24, 1.46), 1.28, 'Size', 2,
                  {'Spinet Compact': 1.24, 'Concert Upright': 1.42},
                  'Set the overall height from casters to top lid'),
            Field('depth', 'Depth', 'm', (0.54, 0.72), 0.604, 'Size', 3,
                  {'Concert Upright': 0.68},
                  'Set the overall depth from back frame to keyslip front'),
        ),
        to_js=lambda v: {
            'width': round(v['width'] - 0.02, 4),
            'height': v['height'],
            'depth': round(v['depth'] - 0.004, 4),
        },
        measure={'width': ('x', 1.0), 'height': ('z', 1.0)},
        sources=('Standard European 88-key studio and concert upright acoustic piano proportions',),
        group_tag='instruments_clocks',
    ))

    specs.append(ObjectSpec(
        kind='jazz_drum_kit',
        label='Jazz Drum Kit',
        home=MUSIC_HOME,
        subgroup='Musical Instruments',
        route='music_instrument/createJazzDrumKit',
        factory='createJazzDrumKit',
        default_preset='Bebop Four-Piece',
        fields=(
            Field('snare_height', 'Snare Height', 'm', (0.56, 0.76), 0.64, 'Size', 2,
                  {'Low Club Kit': 0.58, 'Tall Stage Kit': 0.72},
                  'Raise or lower the snare drum basket on its tripod stand'),
            Field('hihat_height', 'Hi-Hat Height', 'm', (0.78, 1.02), 0.88, 'Size', 2,
                  {'Low Club Kit': 0.80, 'Tall Stage Kit': 0.98},
                  'Adjust the height of the hi-hat cymbal clutch'),
            Field('ride_height', 'Ride Cymbal Height', 'm', (0.96, 1.24), 1.04, 'Size', 2,
                  {'Low Club Kit': 0.98, 'Tall Stage Kit': 1.18},
                  'Adjust the height of the ride cymbal stand'),
            Field('hihat_open', 'Hi-Hat Gap', '%', (0.0, 100.0), 0.0, 'Pose', 3,
                  {'Tall Stage Kit': 65.0},
                  'Lift the top hi-hat cymbal open'),
        ),
        to_js=lambda v: {
            'snareY': v['snare_height'],
            'hiHatY': v['hihat_height'],
            'rideY': v['ride_height'],
        },
        api_calls=lambda v: [('setHiHatOpen', round(v['hihat_open'] / 100.0, 4))],
        post_build=_jazz_drum_kit_post_build,
        sources=('Classic 1950s–60s four-piece jazz bebop acoustic drum kit dimensions',),
        group_tag='instruments_clocks',
    ))

    specs.append(ObjectSpec(
        kind='drumstick',
        label='Hickory Drumstick',
        home=MUSIC_HOME,
        subgroup='Musical Instruments',
        route='music_instrument/createDrumstick',
        factory='createDrumstick',
        default_preset='5A Hickory Stick',
        fields=(
            Field('variant', 'Tip Style', 'choice', ('Wood Tip Stick', 'Wire Jazz Brush'),
                  'Wood Tip Stick', 'Form', 2,
                  {'Jazz Brush': 'Wire Jazz Brush', 'Long 5B Stick': 'Wood Tip Stick'},
                  'Switch between a turned hickory stick and a wire jazz brush'),
            Field('length', 'Length', 'm', (0.34, 0.46), 0.406, 'Size', 2,
                  {'Jazz Brush': 0.36, 'Long 5B Stick': 0.43},
                  'Set the overall length of the drumstick'),
        ),
        to_js=lambda v: {
            'variant': 'brush' if v['variant'] == 'Wire Jazz Brush' else 'stick',
            'length': v['length'],
        },
        sources=('Standard 5A hickory drumstick (406 mm), jazz brush and felt mallet dimensions',),
        group_tag='instruments_clocks',
    ))

    specs.append(ObjectSpec(
        kind='brass_horn',
        label='Brass Wind Instrument',
        home=MUSIC_HOME,
        subgroup='Musical Instruments',
        route='music_instrument/createBrassHorn',
        factory='createBrassHorn',
        default_preset='Bb Trumpet',
        fields=(
            Field('kind', 'Instrument', 'choice', ('Bb Trumpet', 'Alto Saxophone'), 'Bb Trumpet', 'Form', 2,
                  {'Alto Saxophone': 'Alto Saxophone'},
                  'Switch between a three-valve Bb trumpet and a curved brass saxophone'),
        ),
        to_js=lambda v: {'kind': 'alto_sax' if v['kind'] == 'Alto Saxophone' else 'trumpet'},
        sources=('Standard orchestral Bb trumpet and alto saxophone proportions',),
        group_tag='instruments_clocks',
    ))

    specs.append(ObjectSpec(
        kind='bowed_string',
        label='Bowed String Instrument',
        home=MUSIC_HOME,
        subgroup='Musical Instruments',
        route='music_instrument/createBowedString',
        factory='createBowedString',
        default_preset='Concert Violin',
        fields=(
            Field('kind', 'Instrument', 'choice', ('Concert Violin', 'Concert Cello'), 'Concert Violin', 'Form', 2,
                  {'Concert Cello': 'Concert Cello'},
                  'Switch between a full-size 4/4 violin and a floor-endpin 4/4 cello'),
        ),
        to_js=lambda v: {'kind': 'cello' if v['kind'] == 'Concert Cello' else 'violin'},
        sources=('Full-size 4/4 classical Cremonese violin and cello proportions',),
        group_tag='instruments_clocks',
    ))

    specs.append(ObjectSpec(
        kind='string_bow',
        label='String Instrument Bow',
        home=MUSIC_HOME,
        subgroup='Musical Instruments',
        route='music_instrument/createBow',
        factory='createBow',
        default_preset='Violin Bow (74 cm)',
        fields=(
            Field('kind', 'Bow Size', 'choice', ('Violin Bow', 'Cello Bow'), 'Violin Bow', 'Form', 2,
                  {'Cello Bow': 'Cello Bow', 'Short Baroque Violin': 'Violin Bow'},
                  'Switch between a slender violin bow and a heavier cello bow'),
            Field('length', 'Stick Length', 'm', (0.64, 0.78), 0.74, 'Size', 3,
                  {'Cello Bow': 0.71, 'Short Baroque Violin': 0.68},
                  'Set the pernambuco bow stick length'),
        ),
        to_js=lambda v: {'kind': 'cello' if v['kind'] == 'Cello Bow' else 'violin', 'length': v['length']},
        sources=('Tourte-pattern pernambuco violin (74 cm) and cello (71 cm) bow proportions',),
        group_tag='instruments_clocks',
    ))

    specs.append(ObjectSpec(
        kind='music_stand',
        label='Orchestral Music Stand',
        home=MUSIC_HOME,
        subgroup='Musical Instruments',
        route='music_instrument/createMusicStand',
        factory='createMusicStand',
        default_preset='Seated Orchestra',
        fields=(
            Field('height', 'Desk Height', 'm', (0.78, 1.42), 1.08, 'Size', 2,
                  {'Low Seated': 0.86, 'Standing Soloist': 1.32},
                  'Raise or lower the telescoping shaft to seated or standing eye level'),
            Field('tilt', 'Desk Tilt', 'rad', (radians(8), radians(65)), radians(32), 'Pose', 2,
                  {'Low Seated': radians(22), 'Standing Soloist': radians(45)},
                  'Angle the sheet-music tray back from vertical'),
            Field('with_sheet', 'Sheet Music', 'bool', (False, True), True, 'Detail', 2,
                  {'Standing Soloist': False},
                  'Rest open printed score sheets on the music tray'),
        ),
        to_js=lambda v: {
            'height': v['height'],
            'tiltDeg': round(degrees(v['tilt']), 4),
            'withSheet': bool(v['with_sheet']),
        },
        post_build=_music_stand_post_build,
        sources=('Standard Manhasset-pattern telescoping orchestral music stand proportions',),
        group_tag='instruments_clocks',
    ))

    specs.append(ObjectSpec(
        kind='vintage_mic_stand',
        label='Vintage Boom Microphone',
        home=MUSIC_HOME,
        subgroup='Musical Instruments',
        route='music_instrument/createVintageMicStand',
        factory='createVintageMicStand',
        default_preset='Club Vocalist (1.52 m)',
        fields=(
            Field('height', 'Stand Height', 'm', (1.05, 1.85), 1.52, 'Size', 2,
                  {'Seated Jazz': 1.18, 'Tall Stage': 1.74},
                  'Set the vertical height of the chrome clutch shaft'),
            Field('boom_length', 'Boom Length', 'm', (0.24, 0.72), 0.42, 'Size', 2,
                  {'Seated Jazz': 0.56, 'Tall Stage': 0.32},
                  'Slide the angled counterweight boom arm in or out'),
            Field('boom_angle', 'Boom Elevation', 'rad', (radians(-25), radians(55)), radians(22), 'Pose', 2,
                  {'Seated Jazz': radians(-10), 'Tall Stage': radians(38)},
                  'Pivot the boom arm up or down at the cast clutch'),
        ),
        to_js=lambda v: {
            'height': v['height'],
            'boomLength': v['boom_length'],
            'boomAngleDeg': round(degrees(v['boom_angle']), 4),
        },
        sources=('1950s Shure 55-pattern chrome ribbon microphone on weighted boom stand',),
        group_tag='instruments_clocks',
    ))

    # C10/C11: Enrich all 29 clocks, busts, instruments, drives & musical instruments with >= 3 rich presets.
    wood_kinds = {
        'pendulum_clock', 'cheval_mirror', 'recursive_bin_hopper', 'chess_table_set',
        'upright_piano', 'drumstick', 'bowed_string', 'string_bow',
    }
    painted_kinds = {'jazz_drum_kit'}
    c10_map = {
        'pendulum_clock': (
            'Ebony Gothic Longcase',
            {'Tall Gallery Clock': 'Mahogany Tall Longcase'},
            {
                'Walnut Tallcase': {'finish': M('walnut'), 'second_colour': COL_GOLD},
                'Mahogany Tall Longcase': {'finish': M('mahogany'), 'second_colour': COL_CREAM},
            },
        ),
        'classical_bust': (
            'Marble Athena',
            {},
            {
                'Bronze Philosopher': {'second_colour': COL_CHARCOAL},
                'Plaster Laureate': {'second_colour': COL_SAND},
            },
        ),
        'cheval_mirror': (
            'Walnut Cheval Mirror (1.36 m)',
            {'Narrow Dressing': 'Mahogany Narrow Cheval', 'Wide Atelier': 'Ebony & Brass Wide Cheval'},
            {
                'Mahogany Narrow Cheval': {'finish': M('mahogany'), 'second_colour': COL_GOLD},
                'Ebony & Brass Wide Cheval': {'finish': M('ebony'), 'second_colour': COL_GOLD},
            },
        ),
        'ceiling_oculus': (
            'Brass Oculus Ring (0.46 m)',
            {'Compact Skylight': 'Dark Bronze Small Ring', 'Grand Rotunda': 'Silvered Wide Ring'},
            {
                'Dark Bronze Small Ring': {'finish': M('bronzeDark'), 'second_colour': COL_GOLD},
                'Silvered Wide Ring': {'finish': M('silver'), 'second_colour': COL_SLATE},
            },
        ),
        'hand_crank_automaton': (
            'Brass Crank Automaton, Rest',
            {'Quarter Turn': 'Bronze & Steel, Quarter Turn', 'Half Turn': 'Silvered & Dark, Half Turn'},
            {
                'Bronze & Steel, Quarter Turn': {'finish': M('bronzeDark'), 'second_colour': COL_PEWTER},
                'Silvered & Dark, Half Turn': {'finish': M('silver'), 'second_colour': COL_CHARCOAL},
            },
        ),
        'brass_scales': (
            'Level Balance',
            {},
            {
                'Left Heavy': {'finish': M('bronzeDark'), 'second_colour': COL_GOLD},
                'Right Heavy': {'finish': M('silver'), 'second_colour': COL_SLATE},
            },
        ),
        'tolerance_gimbal': (
            'Brass Gimbal, Level Rings',
            {'Tilted Axes': 'Dark Bronze, Tilted Axes', 'Steep Precession': 'Silvered & Steel, Steep Tilt'},
            {
                'Dark Bronze, Tilted Axes': {'finish': M('bronzeDark'), 'second_colour': COL_GOLD},
                'Silvered & Steel, Steep Tilt': {'finish': M('silver'), 'second_colour': COL_PEWTER},
            },
        ),
        'relay_board': (
            'Oak & Brass Relays, Idle',
            {'Alternating': 'Copper & Walnut, Alternating', 'All Energised': 'Cast Iron & Silver, Active'},
            {
                'Copper & Walnut, Alternating': {'finish': M('copper'), 'second_colour': COL_WALNUT},
                'Cast Iron & Silver, Active': {'finish': M('castIron'), 'second_colour': COL_PEWTER},
            },
        ),
        'tuning_fork': (
            'Steel Fork on Oak, At Rest',
            {'Gentle Hum': 'Brass Fork on Walnut, Hum', 'Struck Resonance': 'Dark Steel on Ebony, Struck'},
            {
                'Brass Fork on Walnut, Hum': {'finish': M('brass'), 'second_colour': COL_WALNUT},
                'Dark Steel on Ebony, Struck': {'finish': M('castIron'), 'second_colour': COL_CHARCOAL},
            },
        ),
        'geneva_tape_mechanism': (
            'Brass Geneva Drive, Zero',
            {'Mid Index': 'Dark Bronze Drive, Mid Index', 'Advance Step': 'Brushed Steel Drive, Advance'},
            {
                'Dark Bronze Drive, Mid Index': {'finish': M('bronzeDark'), 'second_colour': COL_GOLD},
                'Brushed Steel Drive, Advance': {'finish': M('steel'), 'second_colour': COL_SLATE},
            },
        ),
        'polygraph_drum': (
            'Brass Polygraph, Start Trace',
            {'Mid Trace': 'Dark Bronze, Mid Trace', 'Peak Deflection': 'Brushed Silver, Peak Trace'},
            {
                'Dark Bronze, Mid Trace': {'finish': M('bronzeDark'), 'second_colour': COL_GOLD},
                'Brushed Silver, Peak Trace': {'finish': M('silver'), 'second_colour': COL_CHARCOAL},
            },
        ),
        'recursive_bin_hopper': (
            'Oak & Brass Hopper, Start',
            {'Mid Sort': 'Walnut & Bronze, Mid Sort', 'Drop Release': 'Ebony & Silver, Drop Release'},
            {
                'Walnut & Bronze, Mid Sort': {'finish': M('walnut'), 'second_colour': COL_OCHRE},
                'Ebony & Silver, Drop Release': {'finish': M('ebony'), 'second_colour': COL_PEWTER},
            },
        ),
        'marble_funnel_counter': (
            'Brass Funnel Counter, Start',
            {'Mid Descent': 'Copper & Walnut, Mid Drop', 'Escapement Tick': 'Cast Iron & Silver, Tick'},
            {
                'Copper & Walnut, Mid Drop': {'finish': M('copper'), 'second_colour': COL_WALNUT},
                'Cast Iron & Silver, Tick': {'finish': M('castIron'), 'second_colour': COL_PEWTER},
            },
        ),
        'chess_table_set': (
            'Walnut Chess Table, Opening',
            {'King Pawn e4': 'Mahogany & Brass, Pawn e4', 'Rook Corner h7': 'Ebony & Silver, Rook h7'},
            {
                'Mahogany & Brass, Pawn e4': {'finish': M('mahogany'), 'second_colour': COL_GOLD},
                'Ebony & Silver, Rook h7': {'finish': M('ebony'), 'second_colour': COL_PEWTER},
            },
        ),
        'void_conveyor': (
            'Cast Iron Conveyor, Folios',
            {'Short Feeder': 'Dark Bronze Short, Cards', 'Long Sorting Line': 'Slate Steel Long, Cylinders'},
            {
                'Dark Bronze Short, Cards': {'finish': M('bronzeDark'), 'second_colour': COL_OCHRE},
                'Slate Steel Long, Cylinders': {'finish': M('steel'), 'second_colour': COL_SLATE},
            },
        ),
        'underfloor_drive': (
            'Cast Iron Shaft Trench (2.6 m)',
            {'Short Bay': 'Dark Bronze Short Trench', 'Long Mill Bay': 'Brushed Steel Long Trench'},
            {
                'Dark Bronze Short Trench': {'finish': M('bronzeDark'), 'second_colour': COL_GOLD},
                'Brushed Steel Long Trench': {'finish': M('steel'), 'second_colour': COL_PEWTER},
            },
        ),
        'wall_gear_train': (
            'Cast Iron & Brass Gear Train',
            {'Compact Wall Train': 'Aged Bronze Compact Train', 'Tower Clockwork': 'Polished Steel Large Train'},
            {
                'Aged Bronze Compact Train': {'finish': M('bronzeDark'), 'second_colour': COL_GOLD},
                'Polished Steel Large Train': {'finish': M('steel'), 'second_colour': COL_PEWTER},
            },
        ),
        'overhead_line_shaft': (
            'Cast Iron Line Shaft (3.2 m)',
            {'Single Machine': 'Dark Bronze Short Shaft', 'Workshop Span': 'Brushed Steel Long Shaft'},
            {
                'Dark Bronze Short Shaft': {'finish': M('bronzeDark'), 'second_colour': COL_GOLD},
                'Brushed Steel Long Shaft': {'finish': M('steel'), 'second_colour': COL_PEWTER},
            },
        ),
        'hooded_feed_chute': (
            'Brass Sphere Feed Chute',
            {'Low Bench Chute': 'Copper Low Token Chute', 'Tall Hopper Chute': 'Cast Iron Tall Card Chute'},
            {
                'Copper Low Token Chute': {'finish': M('copper'), 'second_colour': COL_GOLD},
                'Cast Iron Tall Card Chute': {'finish': M('castIron'), 'second_colour': COL_PEWTER},
            },
        ),
        'differential_assembly': (
            'Cast Iron & Brass Epicyclic',
            {'Watchmaker Model': 'Polished Brass Small Model', 'Heavy Demonstrator': 'Steel & Copper Large Model'},
            {
                'Polished Brass Small Model': {'finish': M('brass'), 'second_colour': COL_CHARCOAL},
                'Steel & Copper Large Model': {'finish': M('steel'), 'second_colour': COL_AMBER},
            },
        ),
        'cam_rocker_drive': (
            'Cast Iron Elliptical Cam',
            {'Eccentric Lift': 'Dark Bronze Eccentric Cam', 'Compact Elliptical': 'Brushed Steel Small Cam'},
            {
                'Dark Bronze Eccentric Cam': {'finish': M('bronzeDark'), 'second_colour': COL_GOLD},
                'Brushed Steel Small Cam': {'finish': M('steel'), 'second_colour': COL_VERDIGRIS},
            },
        ),
        'upright_piano': (
            'Ebony Upright Piano (1.28 m)',
            {'Spinet Compact': 'Walnut Compact Upright', 'Concert Upright': 'Mahogany Tall Upright'},
            {
                'Walnut Compact Upright': {'finish': M('walnut'), 'second_colour': COL_GOLD},
                'Mahogany Tall Upright': {'finish': M('mahogany'), 'second_colour': COL_IVORY},
            },
        ),
        'jazz_drum_kit': (
            'Four-Piece Drum Kit',
            {'Low Club Kit': 'Crimson Shell Low Kit', 'Tall Stage Kit': 'Navy & Brass Tall Kit'},
            {
                'Crimson Shell Low Kit': {'finish': M('plasticGloss'), 'main_colour': COL_CRIMSON, 'second_colour': COL_CREAM},
                'Navy & Brass Tall Kit': {'finish': M('plasticGloss'), 'main_colour': COL_NAVY, 'second_colour': COL_GOLD},
            },
        ),
        'drumstick': (
            'Hickory 5A Drumstick',
            {'Jazz Brush': 'Brushed Steel Jazz Brush', 'Long 5B Stick': 'Dark Walnut Long 5B Stick'},
            {
                'Brushed Steel Jazz Brush': {'finish': M('coal'), 'second_colour': COL_PEWTER},
                'Dark Walnut Long 5B Stick': {'finish': M('walnut')},
            },
        ),
        'brass_horn': (
            'Lacquered Brass Bb Trumpet',
            {'Alto Saxophone': 'Lacquered Brass Alto Sax'},
            {
                'Lacquered Brass Alto Sax': {'kind': 'Alto Saxophone', 'finish': M('gold'), 'second_colour': COL_CHARCOAL},
                'Silver-Plated Bb Trumpet': {'kind': 'Bb Trumpet', 'finish': M('silver'), 'second_colour': COL_GOLD},
            },
        ),
        'bowed_string': (
            'Amber Varnish Violin',
            {'Concert Cello': 'Deep Mahogany Cello'},
            {
                'Deep Mahogany Cello': {'kind': 'Concert Cello', 'finish': M('mahogany'), 'main_colour': COL_MAHOGANY, 'second_colour': COL_CHARCOAL},
                'Dark Walnut Violin': {'kind': 'Concert Violin', 'finish': M('walnut'), 'main_colour': COL_WALNUT, 'second_colour': COL_CHARCOAL},
            },
        ),
        'string_bow': (
            'Pernambuco Violin Bow',
            {'Cello Bow': 'Ebony-Frog Cello Bow', 'Short Baroque Violin': 'Light Oak Short Violin Bow'},
            {
                'Ebony-Frog Cello Bow': {'finish': M('mahogany'), 'second_colour': COL_CHARCOAL},
                'Light Oak Short Violin Bow': {'finish': M('oak'), 'second_colour': COL_IVORY},
            },
        ),
        'music_stand': (
            'Black Iron Stand, With Score',
            {'Low Seated': 'Aged Bronze Low Stand', 'Standing Soloist': 'Polished Brass Tall, Bare'},
            {
                'Aged Bronze Low Stand': {'finish': M('bronzeDark'), 'second_colour': COL_CREAM},
                'Polished Brass Tall, Bare': {'finish': M('brass'), 'second_colour': COL_CHARCOAL},
            },
        ),
        'vintage_mic_stand': (
            'Chrome Ribbon Mic (1.52 m)',
            {'Seated Jazz': 'Aged Brass Low Boom Mic', 'Tall Stage': 'Matte Black Tall Boom Mic'},
            {
                'Aged Brass Low Boom Mic': {'finish': M('brass'), 'second_colour': COL_OXBLOOD},
                'Matte Black Tall Boom Mic': {'finish': M('castIron'), 'second_colour': COL_PEWTER},
            },
        ),
    }
    return [
        enrich_spec(
            s, Field,
            palette=FINISH_PAINTED if s.kind in painted_kinds else (FINISH_WOOD if s.kind in wood_kinds else FINISH_METAL),
            default_preset=c10_map[s.kind][0],
            rename_existing=c10_map[s.kind][1],
            presets_map=c10_map[s.kind][2],
            add_finish=(s.kind != 'classical_bust'),
        )
        for s in specs
    ]
