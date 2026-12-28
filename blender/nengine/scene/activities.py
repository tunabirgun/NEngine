# SPDX-License-Identifier: GPL-3.0-or-later
"""Examples built from the public NEngine planners, with their props and partner figures.

The same `Take` interface accepts a custom choreography, including the full planner API.
Upstream planner sources live under `src/characters/` and `src/library/` in NEngine.
"""
from math import atan2, cos, hypot, pi, sin

from ..engine.characters import index as C
from ..engine.core import three as T
from ..engine.core.atelier import createAtelier
from ..engine.js import Obj, merge
from ..engine.library import index as L
from .take import Take


# Door, window, cabinet, drawer, and wall-control interactions
# (`src/characters/door_actions.js`, `window_actions.js`, `press_actions.js`).
# Each entry identifies the library factory, planner, construction settings, and action settings.
INTERACTIONS = {
    'door': ('Door', 'DoorPassage', {'variant': 'flush_lever'}, {'side': 'pull', 'after': 'leave'}),
    'double': ('Door', 'DoubleDoors', {'variant': 'bronze_pair'}, {'side': 'push'}),
    'knock': ('Door', 'DoorKnock', {'variant': 'flush_lever'}, {'side': 'pull'}),
    'sliding': ('Door', 'SlidingPassage', {'variant': 'shoji_pair'}, {}),
    'revolving': ('Door', 'RevolvingPassage', {'variant': 'revolving'}, {}),
    'cupboard': ('CabinetUnit', 'CupboardFetch', {}, {'part': 0}),
    'drawer': ('DrawerUnit', 'CupboardFetch', {}, {'part': 0}),
    'sash': ('Window', 'SashWindow', {'variant': 'georgian_sash', 'y': 0.85}, {'action': 'open'}),
    'casement': ('Window', 'CasementWindow', {'variant': 'mullioned_casement', 'y': 0.9}, {'action': 'open'}),
    'shutters': ('Window', 'Shutters', {'variant': 'shutters', 'y': 0.9}, {'action': 'close'}),
    'curtain': ('Window', 'CurtainDraw', {'variant': 'curtain'}, {'action': 'open'}),
    'switch': ('WallControl', 'SwitchFlick', {'variant': 'toggle_switch', 'y': 1.15}, {'direction': 1}),
    'switch_still': (
        'WallControl',
        'SwitchFlick',
        {'variant': 'toggle_switch', 'y': 1.15},
        {'direction': 1, 'inPassing': False, 'approach': 0, 'depart': 0},
    ),
    'button': ('WallControl', 'ButtonPress', {'variant': 'lift_call', 'y': 1.05}, {'part': 0}),
    'doorbell': ('WallControl', 'Doorbell', {'variant': 'doorbell', 'y': 1.2}, {}),
    'thermostat': ('WallControl', 'ThermostatDial', {'variant': 'thermostat', 'y': 1.35}, {'temperature': 22}),
}
# Desk and handheld media controllers (`src/characters/desk_activities.js`).
DESK = {
    'typing': 'Typing', 'writing': 'Handwrite', 'reading': 'Read', 'mouse': 'Mouse',
    'trackpad': 'Trackpad', 'texting': 'Phone', 'tablet': 'Tablet',
}
# Standing arms-at-rest styles (`src/characters/arms_at_rest.js`).
REST = {
    'crossed': 'Fold Arms', 'behind_back': 'Hands Behind Back',
    'pockets': 'Hands in Pockets', 'hips': 'Hands on Hips',
}
# Stationary cane and staff handling (`src/characters/stick_handling.js`).
CANE = {'cane': 'CaneStand', 'tap': 'StickTap', 'point': 'StickPoint', 'hook': 'HookCane', 'lean': 'StaffLean'}
# Vehicle boarding and operation scenarios (`src/characters/vehicle_use.js`, `src/library/vehicles.js`).
VEHICLES = {
    'bicycle': ('bicycle', 'board_and_drive'),
    'car': ('parked_car', 'board_and_drive'),
    'rowboat': ('rowboat', 'board_and_drive'),
    'handcart': ('handcart', 'board_and_drive'),
}
# Silent instrument posture/gesture controllers (`src/characters/musicians.js`, `src/library/music_instruments.js`).
INSTRUMENTS = ('piano', 'guitar', 'guitar_standing', 'violin', 'drums')

GROUPS = {
    'Movement': {
        'jog': 'Jog', 'pace': 'Pace Back and Forth', 'curve': 'Curved Walk', 'turn': 'Turn in Place',
        'carry': 'Carry a Suitcase', 'stick_walk': 'Walk with a Cane',
    },
    'Posture': {
        'stand': 'Stand at Rest', 'sit': 'Sit at a Desk', 'sit_chair': 'Sit on a Chair',
        'sit_crossed': 'Sit with Crossed Legs', 'sit_floor': 'Sit on the Floor',
        'rocking': 'Rock in a Chair', 'chair': 'Sit Down and Stand Up',
        'kneel': 'Kneel', 'crouch': 'Crouch', 'pick_up': 'Pick Up a Bottle', **REST,
    },
    'Gestures': {key: key.replace('_', ' ').title() for key in C.EMOTIONAL_GESTURES},
    'Desk': {
        'writing': 'Write with a Pen', 'typing': 'Type on a Keyboard', 'reading': 'Read and Turn a Page',
        'mouse': 'Use a Mouse', 'trackpad': 'Use a Trackpad', 'texting': 'Send a Text',
        'call': 'Answer a Phone', 'tablet': 'Use a Tablet',
    },
    'People': {
        'handshake': 'Shake Hands', 'handover': 'Hand Over a Bottle', 'ball': 'Pass a Ball',
        'backgammon': 'Play Backgammon', 'haircut': 'Cut Hair', 'speaking': 'Speak and Gesture',
        'sit_speaking': 'Speak While Seated',
    },
    'Doors and Windows': {
        'door': 'Open a Door', 'double': 'Push Double Doors', 'knock': 'Knock',
        'sliding': 'Slide a Door', 'revolving': 'Use a Revolving Door', 'cupboard': 'Open a Cupboard',
        'drawer': 'Pull Out a Drawer', 'sash': 'Raise a Sash', 'casement': 'Open a Casement',
        'shutters': 'Close Shutters', 'curtain': 'Draw a Curtain',
    },
    'Controls': {
        'switch': 'Flick a Switch', 'switch_still': 'Flick a Switch (Stationary)',
        'button': 'Press a Button', 'doorbell': 'Ring a Doorbell', 'thermostat': 'Turn a Dial',
    },
    'Everyday Actions': {
        'sweep': 'Sweep', 'dustpan': 'Use a Dustpan', 'sip': 'Sip Tea', 'stir': 'Stir Tea',
        'drink': 'Drink from a Glass', 'sit_drink': 'Drink While Seated', 'puff': 'Smoke a Cigarette',
    },
    'Walking Sticks': {
        'cane': 'Stand with a Cane', 'tap': 'Tap a Cane', 'point': 'Point with a Cane',
        'hook': 'Hook a Cane on an Arm', 'lean': 'Lean on a Staff',
    },
    'Vehicles': {
        'bicycle': 'Ride a Bicycle', 'car': 'Drive a Car',
        'rowboat': 'Row a Boat', 'handcart': 'Push a Handcart',
    },
    'Instruments': {
        'piano': 'Play Piano', 'guitar': 'Play Guitar (Seated)', 'guitar_standing': 'Play Guitar (Standing)',
        'violin': 'Bow a Violin', 'drums': 'Strike Drums',
    },
    'Animals': {'cat': 'Walking Cat', 'dog': 'Walking Dog'},
}
TITLES = {key: title for group in GROUPS.values() for key, title in group.items()}


class _Stage:
    def __init__(self, key, height, seed, distance, text, figure):
        self.root = T.Group()
        self.root.name = TITLES[key]
        self.kit = createAtelier()
        self.key, self.seed, self.distance, self.text = key, seed, distance, text
        self.height = height
        # Articulated upper body and relaxed arm posture match upstream planners; panel garments keep
        # default baking fast, while planners that audit continuous cloth opt into `garments='continuous'`.
        self.figure = dict(
            height=height, coat='shirt', hands='articulated',
            upperBody='articulated', armPosture='relaxed', garments='panels',
        )
        self.override = dict(figure or {})
        self.figure.update(self.override)
        self.people = []

    def result(self, seconds, evaluate):
        return Take(self.root, evaluate, float(seconds), TITLES[self.key])

    def plan(self, plan, person=None):
        if plan.ok is False:
            raise ValueError(str(plan.reason))
        if callable(plan.apply):
            return self.result(plan.duration, plan.apply)
        if callable(plan.at):
            return self.result(plan.duration, lambda t: person.applyPose(plan.at(t)))
        if callable(plan.pose):
            return self.result(plan.duration, lambda t: person.applyPose(plan.pose(t)))
        raise ValueError('This plan has no movement evaluator')

    def make(self, factory, /, **options):
        return getattr(L, 'create' + factory)(self.kit, self.root, Obj(**options))

    def actor(self, *, continuous=False, **options):
        index = len(self.people) + 1
        values = {**self.figure}
        if continuous and 'garments' not in self.override:
            values['garments'] = 'continuous'
        values.update(options)
        values.setdefault('name', f'Person {index}')
        f = C.createFigure(self.kit, self.root, Obj(**values))
        self.people.append(f)
        return f

    @staticmethod
    def rest(f, x=0, z=0, yaw=0, **posture):
        if posture:
            return f.restPose(Obj(x=x, y=0, z=z, yaw=yaw), Obj(**posture))
        return f.restPose(Obj(x=x, y=0, z=z, yaw=yaw))

    def desk_seat(self, f):
        """Standard paired ExecutiveDesk + StudyChair setup (`src/library/furniture.js`)."""
        table = self.make('ExecutiveDesk', yaw=pi)
        chair = self.make('StudyChair', z=-0.62)
        L.pairChairToDesk(chair, table)
        self.root.updateMatrixWorld(True)
        base = C.poseSitStand(f, Obj(seat=C.seatSpecOf(f, chair), u=0))
        return table, chair, base, table.userData.info.topY

    def desk(self, f):
        table, _, base, top = self.desk_seat(f)

        def prop(kind, x=0, z=0.14, **opts):
            item = self.make(kind, **opts)
            L.placePropSafely(item, table, Obj(x=x, z=z))
            return item

        if self.key == 'sit':
            return self.result(6, lambda t: f.applyPose(C.poseSeatedIdle(f, base, t, Obj(seed=self.seed))))
        if self.key == 'typing':
            keyboard = prop('Keyboard', z=0.15, variant='office_keyboard_1987')
            plan = C.planTyping(Obj(keyboard=keyboard, text=self.text, wpm=58, seed=f'typing_{self.seed}'))
        elif self.key in ('writing', 'reading'):
            media = prop('Codex', variant='bound_notebook_1900', open=pi)
            if self.key == 'reading':
                plan = C.planReading(Obj(media=media, held=False, turns=1, readInterval=1.2))
            else:
                # Single ruled line with inkwell dip keeps duration natural (~19 s, `src/characters/writing.js`).
                pen = self.make('WritingInstrument', variant='quill')
                ink = prop('Inkwell', x=-0.22, z=0.22)
                plan = C.planHandwriting(
                    Obj(K=self.kit, media=media, pen=pen, inkwell=ink, maxLines=1, wordsPerDip=3,
                        seed=f'write_{self.seed}')
                )
        elif self.key == 'mouse':
            mouse = prop('Mouse', x=0.24, z=0.16, variant='contour_mouse_2012')
            plan = C.planMouseUse(Obj(mouse=mouse, seed=f'mouse_{self.seed}'))
        elif self.key == 'trackpad':
            pad = prop('Trackpad', x=0.1, z=0.16)
            plan = C.planTrackpad(Obj(trackpad=pad, seed=f'trackpad_{self.seed}'))
        elif self.key == 'tablet':
            tablet = self.make('Handheld', variant='tablet_2025')
            plan = C.planTabletUse(Obj(tablet=tablet, seed=f'tablet_{self.seed}'))
        else:
            phone = self.make('Handheld', variant='slab_phone_2024')
            plan = C.planPhoneUse(Obj(phone=phone, mode='text_two', scrollCycles=2, text=self.text,
                                      seed=f'phone_{self.seed}'))
        apply_fn = getattr(C, 'apply' + DESK[self.key])
        return self.result(plan.duration, lambda t: apply_fn(f, base, Obj(plan=plan, t=t, deskTopY=top)))

    def seated_posture(self):
        """Explicit stationary and seated postures (`src/characters/sitting.js`, `seat_postures.js`)."""
        k = self.key
        f = self.actor(continuous=True)
        if k == 'sit_chair':
            chair = L.createSeating(self.kit, self.root, 'chair.bentwood_cafe')
            self.root.updateMatrixWorld(True)
            base = C.poseSettleBack(f, Obj(piece=chair, u=1))
            return self.result(6, lambda t: f.applyPose(C.poseSeatedIdle(f, base, t, Obj(seed=self.seed))))
        if k == 'sit_crossed':
            chair = L.createSeating(self.kit, self.root, 'chair.bentwood_cafe')
            self.root.updateMatrixWorld(True)
            side = 'left' if self.seed % 2 else 'right'
            plan = C.planSitting(f, Obj(seat=chair, way='crossed_knee', side=side, duration=6,
                                        changes=False, seed=self.seed))
            return self.plan(plan, f)
        if k == 'sit_floor':
            zaisu = L.createSeating(self.kit, self.root, 'chair.zaisu')
            self.root.updateMatrixWorld(True)
            side = 'right' if self.seed % 2 else 'left'
            base = C.poseFloorSeat(f, Obj(piece=zaisu, style='cross_legged', side=side, u=1))
            return self.result(6, lambda t: f.applyPose(C.poseSeatedIdle(f, base, t, Obj(seed=self.seed))))
        # Coupled chair + sitter rocking (`poseRocking` / `applyRocking` in `src/characters/seat_postures.js`).
        rocker = L.createSeating(self.kit, self.root, 'chair.ladder_rocker')
        self.root.updateMatrixWorld(True)
        return self.result(6, lambda t: C.applyRocking(f, Obj(piece=rocker, t=t)))

    def talking(self, f, base, target_y):
        """Speaking gesture choreography (`src/characters/talking.js`)."""
        syllables = [
            Obj(word=i, on=t, off=t + 0.17, stress=stress, start=t - 0.04)
            for i, (t, stress) in enumerate(((0.05, 1), (0.55, 2), (1.35, 0)))
        ]
        words = C.timeSyllables(
            Obj(line=Obj(speaker='A', start=1, end=3)),
            Obj(line=Obj(words=['the', 'quiet', 'room'], syllables=syllables)),
        )
        score = Obj(lines=[Obj(
            line='line', to='B',
            body=[Obj({'from': 1, 'until': 2.5, 'lean': 4, 'twist': 2})],
            hands=Obj({'0': [
                Obj(hit=words.at('line', 'quiet'), take=0.42, word='quiet',
                    to=[0.1, -0.16, 0.36], shape='open', palm=84),
                Obj(to='home', start=2.6, take=1),
            ]}),
        )])
        talk = C.createTalk(Obj(
            words=words, placeOf=lambda *_: [0, target_y, 1.2],
            people=Obj(A=Obj(seed=self.seed)), score=score,
        ))
        return self.result(4, lambda t: f.applyPose(talk.pose(f, base, 'A', t)))

    def pair(self, f):
        k = self.key
        if k == 'handshake':
            other = self.actor()
            return self.plan(C.planHandshake(
                f, other, self.rest(f), self.rest(other, z=0.9, yaw=pi), Obj(shakes=2, duration=2.5)
            ))
        if k == 'handover':
            # Scale giver ready hand offset with stature (`src/characters/handover.js`).
            taker = self.actor()
            s = f.dims.scale
            base = self.rest(f, z=-0.48)
            base.hands[0].pos = [-0.24 * s, base.hips.dy + 0.06 * s, -0.48 + 0.27 * s]
            base.hands[0].swivel = -0.05
            return self.plan(C.planHandover(Obj(
                prop=self.make('Bottle', held=True),
                giver=Obj(figure=f, base=base, hand=0, grip='body'),
                taker=Obj(figure=taker, base=self.rest(taker, z=0.48, yaw=pi), hand=1, grip='neck'),
                seed=self.seed,
            )))
        if k == 'ball':
            players = [
                Obj(figure=f, x=-1.6, z=0, yaw=pi / 2, foot=0),
                Obj(figure=self.actor(), x=1.6, z=0, yaw=-pi / 2, foot=1),
            ]
            return self.plan(C.planBallPlay(Obj(
                ball=self.make('Football'), players=players,
                passes=[Obj(to=1), Obj(to=0, kind='chip')],
            )))
        if k == 'backgammon':
            # Matches `src/characters/backgammon.js` / `showcase/backgammon_scene.js`:
            # table top at y=0.70, player 0 at z=+0.57 facing -Z (yaw=pi), player 1 at z=-0.57 facing +Z (yaw=0).
            self.make('SeminarTable', name='Table', width=0.95, depth=0.70, topY=0.70)
            game = self.make('BackgammonSet', y=0.70)
            players = []
            for i, person in enumerate((f, self.actor())):
                stool = self.make('LectureStool', seatY=0.47, z=-0.57 if i else 0.57, yaw=0 if i else pi)
                self.root.updateMatrixWorld(True)
                pose = C.poseSitStand(person, Obj(seat=C.seatSpecOf(person, stool), u=0))
                players.append(Obj(figure=person, base=pose, hand=i))
            return self.plan(C.planBackgammon(Obj(
                set=game, players=players,
                game=C.playBackgammon(Obj(seed=self.seed, turns=1)), seed=self.seed,
            )))
        # Haircut (`src/characters/haircut.js` / `showcase/haircut_scene.js`):
        # scale client stool with barber stature and supply the natural standing stance behind the client
        # (`phi=168 deg`, `far=0.62 * barber.scale`) so planning converges cleanly without warnings.
        barber_h = f.dims.height or self.height
        client_h = round(min(max(barber_h - 0.04, 1.56), 1.84), 3)
        chair = self.make('LectureStool', seatY=round(0.56 * barber_h / 1.72, 3))
        client = self.actor(height=client_h, hair='short')
        self.root.updateMatrixWorld(True)
        seated = C.poseSitStand(client, Obj(seat=C.seatSpecOf(client, chair), u=0))
        client.applyPose(seated)
        self.root.updateMatrixWorld(True)
        head_at = client.head.matrixWorld.clone()
        middle = T.Vector3().applyMatrix4(head_at)
        phi = 168
        d = T.Vector3(sin(phi * pi / 180), 0, cos(phi * pi / 180)).transformDirection(head_at)
        norm = max(1e-9, hypot(d.x, d.z))
        dx, dz = d.x / norm, d.z / norm
        far = 0.62 * f.scale
        barber_base = self.rest(f, x=middle.x + dx * far, z=middle.z + dz * far, yaw=atan2(-dx, -dz))
        return self.plan(C.planHaircut(Obj(
            barber=Obj(figure=f, base=barber_base),
            client=Obj(figure=client, base=seated),
            scissors=self.make('HairScissors'), comb=self.make('Comb'),
            phi=phi, count=2, seed=self.seed,
        )))

    def vehicle(self):
        """Vehicle boarding & operation (`src/characters/vehicle_use.js`, `src/library/vehicles.js`)."""
        kind, mode = VEHICLES[self.key]
        veh = L.createVehicle(self.kit, self.root, kind, Obj(name=TITLES[self.key]))
        f = self.actor(continuous=True)
        plan = C.planVehicleScenario(kind, mode, Obj())
        return self.result(plan.duration, lambda t: plan.apply(f, veh, t))

    def instrument(self):
        """Silent instrument gestures / isolated chords (`src/characters/musicians.js`).

        Strictly silent (no audio, no musical excerpts): uses only isolated dyads, single open-string
        bow strokes, or spaced individual percussion hits.
        """
        k = self.key
        f = self.actor()
        if k == 'piano':
            piano = self.make('UprightPiano', name='Piano')
            fit = C.fitPianoBench(f, piano)
            L.createPianoBench(self.kit, self.root, merge(Obj(name='Bench'), fit.benchOpts))
            self.root.updateMatrixWorld(True)
            score = C.createMusicScoreTrack([
                Obj(t=0.4, pitch=48, velocity=0.80, duration=0.8, part='piano', hand='left'),
                Obj(t=0.4, pitch=64, velocity=0.82, duration=0.8, part='piano', hand='right'),
                Obj(t=1.8, pitch=53, velocity=0.80, duration=0.8, part='piano', hand='left'),
                Obj(t=1.8, pitch=69, velocity=0.82, duration=0.8, part='piano', hand='right'),
                Obj(t=3.2, pitch=55, velocity=0.80, duration=0.8, part='piano', hand='left'),
                Obj(t=3.2, pitch=71, velocity=0.82, duration=0.8, part='piano', hand='right'),
            ], Obj(seed=self.seed))
            return self.result(4.6, lambda t: C.applyPianoPlay(f, piano, fit.basePose, score, t))
        if k in ('guitar', 'guitar_standing'):
            guitar = self.make('ParlorGuitar', name='Guitar', held=True)
            if k == 'guitar':
                stool = self.make('LectureStool', seatY=0.46)
                self.root.updateMatrixWorld(True)
                base = C.poseSitStand(f, Obj(seat=C.seatSpecOf(f, stool), u=0))
            else:
                base = self.rest(f, posture='standing')
            score = C.createMusicScoreTrack([
                Obj(t=0.4, pitch=52, velocity=0.82, duration=0.7, part='guitar', hand='right'),
                Obj(t=1.7, pitch=57, velocity=0.80, duration=0.7, part='guitar', hand='right'),
                Obj(t=3.0, pitch=62, velocity=0.84, duration=0.7, part='guitar', hand='right'),
            ], Obj(seed=self.seed))
            return self.result(4.2, lambda t: C.applyGuitarPlay(f, guitar, base, score, t))
        if k == 'violin':
            violin = self.make('BowedString', name='Violin', kind='violin', held=True)
            bow = self.make('Bow', name='ViolinBow', kind='violin', held=True)
            base = self.rest(f, posture='standing')
            score = C.createMusicScoreTrack([
                Obj(t=0.3, pitch=55, velocity=0.80, duration=0.9, part='violin', hand='right', string='G'),
                Obj(t=1.6, pitch=62, velocity=0.80, duration=0.9, part='violin', hand='right', string='D'),
                Obj(t=2.9, pitch=69, velocity=0.80, duration=0.9, part='violin', hand='right', string='A'),
            ], Obj(seed=self.seed))
            return self.result(4.2, lambda t: C.applyBowedPlay(f, violin, bow, base, score, t))
        kit = self.make('JazzDrumKit', name='DrumKit')
        sticks = Obj(
            right=self.make('Drumstick', name='StickR', held=True),
            left=self.make('Drumstick', name='StickL', held=True),
        )
        fit = C.fitDrumThrone(f, kit)
        L.createDrumThrone(self.kit, self.root, merge(Obj(name='Throne'), fit.throneOpts))
        self.root.updateMatrixWorld(True)
        score = C.createMusicScoreTrack([
            Obj(t=0.4, pitch=36, velocity=0.85, duration=0.15, part='kick', hand='foot'),
            Obj(t=0.4, pitch=51, velocity=0.80, duration=0.15, part='ride', hand='right'),
            Obj(t=1.4, pitch=38, velocity=0.85, duration=0.15, part='snare', hand='left'),
            Obj(t=2.4, pitch=42, velocity=0.80, duration=0.15, part='hihat', hand='left'),
            Obj(t=3.4, pitch=45, velocity=0.85, duration=0.15, part='tom', hand='right'),
        ], Obj(seed=self.seed))
        return self.result(4.2, lambda t: C.applyDrumPlay(f, kit, sticks, fit.basePose, score, t))

    def plan_action(self):
        k = self.key
        if k in ('cat', 'dog'):
            # Scale duration from natural quadruped walk speed (`src/characters/pets.js`).
            pet = C.createPet(self.kit, self.root, Obj(species=k))
            speed = 0.85 if k == 'cat' else 1.05
            seconds = max(2.0, round(hypot(0.3, self.distance) / speed, 2))
            end = round(seconds * 60)
            plan = C.planPetWalk(pet, Obj(
                waypoints=[[0, 0], [0.3, self.distance]], startFrame=0, endFrame=end, gait='walk', fps=60
            ))
            return self.result(end / 60, lambda t: pet.applyPose(plan.pose(t * 60)))
        if k in VEHICLES:
            return self.vehicle()
        if k in INSTRUMENTS:
            return self.instrument()
        if k in ('sit_chair', 'sit_crossed', 'sit_floor', 'rocking'):
            return self.seated_posture()
        if k == 'chair':
            # `planSeatVisit` audits dressed transfer clearance (`src/characters/seat_visit.js`).
            f = self.actor(continuous=True)
            seat = self.make('Klismos')
            plan = C.planSeatVisit(f, seat, Obj({'from': [0, 2], 'way': 'feet_down', 'stay': 1.5, 'changes': False}))
            if plan.ok is False:
                raise ValueError(str(plan.reason))
            return self.result(plan.duration, lambda t: C.applySeatVisit(f, plan, t))

        f = self.actor()
        base = self.rest(f)
        if k in INTERACTIONS:
            make, move, params, opts = INTERACTIONS[k]
            item = self.make(make, **params)
            plan = getattr(C, 'plan' + move)(f, item, Obj(**opts))
            return self.result(plan.frames(60) / 60, lambda t: C.applyInteraction(f, plan, t * 60, 60))
        if k in DESK or k == 'sit':
            return self.desk(f)
        if k in ('handshake', 'handover', 'backgammon', 'ball', 'haircut'):
            return self.pair(f)
        if k in C.EMOTIONAL_GESTURES:
            return self.result(2.4, lambda t: f.applyPose(C.poseEmotionalGesture(f, base, k, t / 2.4)))
        if k in REST:
            return self.plan(C.planArmsAtRest(f, base, Obj(style=k, seed=self.seed)), f)
        if k == 'stand':
            return self.result(6, lambda t: f.applyPose(C.poseStandingIdle(f, base, t, Obj(seed=self.seed))))
        if k == 'turn':
            plan = C.planTurnInPlace(f, base, pi / 2)
            return self.result(plan.duration, lambda t: f.applyPose(plan.pose(t)))
        if k == 'jog':
            plan = C.planJog(f, [[0, 0], [0, self.distance]], Obj(startFrame=0))
            return self.result(plan.duration, lambda t: f.applyPose(C.poseJog(plan, t)))
        if k in ('pace', 'curve', 'carry', 'stick_walk'):
            length = self.distance
            if k == 'pace':
                end = round(60 * (length * 2 / 1.1 + 4))
                plan = C.planPaceLoop(f, Obj({'from': [0, 0], 'to': [0, length], 'startFrame': 0, 'endFrame': end}))
                return self.result(end / 60, lambda t: f.applyPose(plan.pose(t * 60)))
            end = round(60 * (length / 1.05 + 0.75))
            way = [[0, 0], [0.5 * length, 0.5 * length], [0, length]] if k == 'curve' else [[0, 0], [0, length]]
            walk = C.planWalk(f, Obj(waypoints=way, startFrame=0, endFrame=end, fps=60))
            if k == 'carry':
                # `planCarry` evaluates in seconds and `plan.apply(t)` moves both figure and suitcase (`src/characters/carrying.js`).
                plan = C.planCarry(f, walk, Obj(prop=self.make('Suitcase', massKg=9), mode='one_hand_hang', hand=0, fps=60))
                return self.plan(plan, f)
            if k == 'stick_walk':
                # `planStickWalk` overlays a frame-clock walk plan (`src/characters/stick_handling.js`); `apply(frame)` updates figure & stick.
                stick = self.make('Stick', variant='cane_crook', length=L.fitStickLength(f, 'support'))
                plan = C.planStickWalk(f, Obj(walk=walk, stick=stick, hand=0, style='support'))
                return self.result(end / 60, lambda t: plan.apply(t * 60))
            return self.result(end / 60, lambda t: f.applyPose(walk.pose(t * 60)))
        if k in ('kneel', 'crouch'):
            return self.plan((C.planKneel if k == 'kneel' else C.planCrouch)(f, base), f)
        if k == 'pick_up':
            prop = self.make('Bottle', x=-0.1, z=0.34, yaw=pi)
            plan = C.planFloorPickup(f, base, Obj(item=prop, holdCarryDur=0.6))
            buf = C.createPoseBuffer()
            return self.result(plan.duration, lambda t: C.applyLowWork(plan, t, buf))
        if k == 'call':
            phone = self.make('Handheld', variant='slab_phone_2024')
            plan = C.planPhoneUse(Obj(phone=phone, mode='call', standing=True, callHold=1.4, seed=f'call_{self.seed}'))
            return self.result(plan.duration, lambda t: C.applyPhone(f, base, Obj(t=t, plan=plan)))
        if k in CANE:
            staff = k == 'lean'
            stick = self.make(
                'Stick', variant='staff_traveller' if staff else 'cane_crook',
                length=L.fitStickLength(f, 'staff' if staff else 'support'),
            )
            opts = Obj(stick=stick, hand=0)
            if k == 'hook':
                opts.over = 'forearm'
            elif k == 'point':
                opts.target = [0.3, 1.3, 1.2]
            elif staff:
                opts.hands = 1
            return self.plan(getattr(C, 'plan' + CANE[k])(f, base, opts), f)
        if k == 'sweep':
            # Sweeping with floor litter (`src/characters/sweeping.js`).
            broom = self.make('Broom', length=L.fitBroom(f.dims.height or self.height))
            litter = self.make('Litter', count=24, area=[-0.4, 0.35, 0.5, 0.95])
            return self.plan(C.planSweep(f, base, Obj(broom=broom, litter=litter, bouts=[[0.4, 2]], seed=self.seed)))
        if k == 'dustpan':
            # Crouched dustpan & hand brush into bin (`src/characters/dustpan_work.js`).
            s = f.dims.scale
            dustpan = C.createHandDustpan(self.kit, self.root, Obj())
            brush = C.createHandBrush(self.kit, self.root, Obj())
            waste_bin = C.createWasteBin(self.kit, self.root, Obj(x=0.68 * s, z=0.18 * s, height=0.40))
            litter = self.make('Litter', count=12, area=[-0.2 * s, 0.39 * s, 0.015 * s, 0.49 * s], size=0.036)
            self.root.updateMatrixWorld(True)
            plan = C.planDustpanSweep(f, base, Obj(
                mode='crouch', dustpan=dustpan, broom=brush, bin=waste_bin, litter=litter,
                strokes=3, seed=self.seed,
            ))
            buf = C.createPoseBuffer()
            return self.result(plan.duration, lambda t: C.applyDustpanSweep(plan, t, buf))
        if k in ('sip', 'stir'):
            # Seated tulip tea glass choreography (`src/characters/tea.js`): uses `teaReadyPose` and glass's
            # default SI volume (`0.8 * TEA_CAPACITY` in m^3) so hands clear the table and tilt matches fill.
            _, _, sitting, top = self.desk_seat(f)
            set_ = C.createTeaSet(self.kit, self.root, Obj(fill=0.8, at=[-0.12, top, 0], yaw=pi, hand=0))
            ready = C.teaReadyPose(f, sitting, Obj(set=set_, depth=0.4))
            drinker = C.createTeaDrinker(f, ready, Obj(set=set_, hand=0, saucer='table', depth=0.4))
            planner = C.planTeaSip if k == 'sip' else C.planTeaStir
            return self.plan(planner(f, ready, Obj(drinker=drinker, seed=self.seed)), f)
        if k in ('drink', 'sit_drink'):
            # Tumbler with procedural fluid visual (`src/characters/drinking.js`).
            glass = self.make('Tumbler')
            fluid = C.createFluidVesselVisual(self.kit, glass, Obj(preset='tumbler', fill=0.65, fluid='water'))
            if k == 'sit_drink':
                _, _, drink_base, surface_y = self.desk_seat(f)
            else:
                s = f.dims.scale
                drink_base = base
                surface_y = round(base.hips.dy + 0.06 * s, 3)
                self.make('SeminarTable', name='Counter', width=0.65, depth=0.45, topY=surface_y, z=0.54 * s)
            return self.result(5.4, lambda t: C.applyDrinkSequence(f, drink_base, Obj(
                u=t / 5.4, preset='tumbler', vessel=glass, fluidVisual=fluid,
                surfaceY=surface_y, hold='wrap_body', sloshTaps=1,
            )))
        if k == 'puff':
            # `planPuff` returns a score plan whose `apply(t)` drives both figure and cigarette (`src/characters/smoking.js`).
            plan = C.planPuff(f, base, Obj(article=self.make('Cigarette', variant='cigarette_filter'),
                                           kind='cigarette', hand=1))
            return self.plan(plan, f)
        if k == 'speaking':
            return self.talking(f, base, 1.6)
        if k == 'sit_speaking':
            chair = L.createSeating(self.kit, self.root, 'chair.bentwood_cafe')
            self.root.updateMatrixWorld(True)
            seated = C.poseSitStand(f, Obj(seat=C.seatSpecOf(f, chair), u=0))
            return self.talking(f, seated, 1.25)
        raise ValueError(f'Unknown activity {k}')


def activity(key, *, height=1.72, seed=3, distance=3.0, text='the quiet room', figure=None):
    """Return a live procedural take. No Blender objects are created until bake_take is called."""
    if key not in TITLES:
        raise ValueError(f'Choose an activity from the catalog, received {key!r}')
    return _Stage(key, height, seed, distance, text, figure).plan_action()
