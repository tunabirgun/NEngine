/**
 * NEngine Motion Timing — real-time durations for the pose controllers.
 *
 * `motionDuration(name, params)` returns the self-paced duration a scene should give a controller,
 * so authors never guess the frame-to-phase mapping. `min` is the shortest duration that stays in
 * the everyday tier for figures of 1.55, 1.72 and 1.89 m (null when no single value applies);
 * `typical` is the recommended pace. Where a row has a plan, the parameters decide.
 * For a controller or parameters outside this table, measure with `fitMotionDuration`.
 *
 * Every phase `u` expects linear progress. The controllers ease internally.
 */

import { clamp } from '../core/math.js';
import {
  planReachDuration,
  planHeadTurnDuration,
  planSitStandDuration,
  planWalkDuration,
  planTurnDuration,
  framesForDuration,
} from '../kinematics/index.js';

const row = (phase, min, typical, basis, plan = null) => Object.freeze({ phase, min, typical, basis, plan });
const FITTED = 'measured against the motion envelope';
const GESTURE_BASIS = 'controller default; minimum measured against the motion envelope';

// Peak vertical pelvis speed times duration over lift, for the two transfer profiles.
const LIFT_PEAK = Object.freeze({ stand: 3.7, sit: 3.75 });
const CALM_LIFT_SPEED = 0.7;

function transferSeconds({ figure = null, seat = null, direction = 'stand' }) {
  const paced = planSitStandDuration({ direction });
  if (!figure || !seat) return paced;
  const d = figure.dims;
  const lift = d.hipRest - (seat.y - (seat.floorY ?? 0)) - d.seatDrop;
  return Math.max(paced, (LIFT_PEAK[direction] * Math.max(0, lift)) / CALM_LIFT_SPEED);
}

const heightOf = (figure) => figure?.dims?.height ?? 1.72;

export const MOTION_TIMING = Object.freeze({
  poseReachAndGrasp: row('u', 0.5, 0.77, 'path law from `distance`', ({ distance = 0.4, targetWidth = null, vigor = 1 }) =>
    planReachDuration(distance, { targetWidth, vigor })),
  poseTurnHeadGaze: row('weight', 0.3, 0.6, 'head-turn law from `angle`', ({ angle = 0.4, vigor = 1 }) =>
    planHeadTurnDuration(angle, { vigor })),
  poseSitStand: row('u', 1.45, 1.91, 'Kerr et al. (1997), longer for a tall lift', transferSeconds),
  poseStandToSit: row('u', 1.45, 1.97, 'Kerr et al. (1997), longer for a tall lift', (p) => transferSeconds({ ...p, direction: 'sit' })),
  poseChairTransfer: row('u', 1.2, 2, 'Kerr et al. (1997)', ({ direction = 'stand' }) => Math.max(2, planSitStandDuration({ direction }))),
  poseStepTurn: row('u', 1.3, 1.75, 'peak turn rate 132 deg/s from `angle`', ({ angle = Math.PI }) => Math.max(0.6, planTurnDuration(angle))),
  planWalk: row('frame', null, null, 'cruise speed by height and pace from `length`', ({ length = 2, figure = null, pace = 'usual', cruise = 0.3 }) =>
    planWalkDuration(length, { height: heightOf(figure), pace, cruise })),
  planStairClimb: row('frame', ({ steps = 2 }) => 0.55 + 0.75 * steps, 2.8, `${FITTED}, 1 s per step plus start and stop`, ({ steps = 2 }) =>
    0.8 + steps),
  poseCupSip: row('u', 2.8, 4.7, FITTED),
  poseDrinkSequence: row('u', ({ standing = false }) => (standing ? 6 : 3.8), 6.2, `${FITTED}; standing needs the longer return`, ({ standing = false }) => (standing ? 8.6 : 6.2)),
  posePourDrink: row('u', 3.1, 5, FITTED),
  poseSpillReaction: row('u', null, 3.6, 'startle at the controller default; audit with the expressive tier'),
  poseBookTurn: row('u', 2, 3.5, FITTED),
  poseDoorAction: row('u', 2.4, 3.6, FITTED),
  posePlaceProp: row('t', 0.6, 0.9, 'path law from `distance`; use as `tLand - tStart`', ({ distance = 0.6 }) => planReachDuration(distance)),
  poseGestureExplain: row('t', 1.65, 3.2, GESTURE_BASIS),
  poseSurprise: row('u', 1.8, 2.2, GESTURE_BASIS),
  poseAnger: row('u', 1.85, 2.6, GESTURE_BASIS),
  poseRhetoric: row('u', 1.65, 3.2, GESTURE_BASIS),
  poseLaugh: row('u', 1.75, 2.8, GESTURE_BASIS),
  poseGriefSigh: row('u', 1, 3.4, GESTURE_BASIS),
  poseShrug: row('u', 1.3, 2.4, GESTURE_BASIS),
  poseBeckon: row('u', 1.7, 2.4, GESTURE_BASIS),
  poseDismiss: row('u', 1.6, 2.4, GESTURE_BASIS),
  poseHug: row('u', 1.6, 3.5, FITTED),
  poseKiss: row('u', 1.9, 3.5, FITTED),
  poseComfortPat: row('u', 3.3, 4.6, FITTED),
  posePonderChin: row('weight', 0.85, 1.2, FITTED),
  poseLeanRail: row('weight', 0.8, 1.5, FITTED),
  // Smoking choreography (Kirmizis et al. 2021; Rosenberry et al. 2018; Robinson et al. 2020)
  poseTakeArticle: row('u', 3.4, 4.2, FITTED),
  poseCutCigar: row('u', 6.8, 8.2, FITTED),
  poseLightMatch: row('u', 19.5, 24.6, 'strike 0.3 s, flare 0.5 s, five lighting draws 1.3 s apart, shake out'),
  poseLightLighter: row('u', 13.0, 16.1, 'flick 0.2 s, lighting draws and return'),
  posePuff: row('u', 5.2, 7.4, 'Kirmizis et al. (2021) 4.9 s gesture plus hold and exhale', ({ kind = 'cigar' } = {}) =>
    kind === 'cigarette' ? 6.9 : kind === 'pipe' ? 6.0 : 7.4),
  poseSmokeRest: row('u', 15.0, 30.0, 'Robinson et al. (2020) and Rosenberry et al. (2018) inter-puff gap', ({ kind = 'cigar', duration = null } = {}) =>
    duration ?? (kind === 'cigarette' ? 27 : kind === 'pipe' ? 24 : 30)),
  poseAshTap: row('u', 3.1, 3.9, FITTED),
  poseRestArticle: row('u', 2.4, 2.8, FITTED),
  poseStubOut: row('u', 3.8, 4.5, FITTED),
  posePipeFill: row('u', 17.0, 22.9, 'staged fill and tamp (design pace)', ({ pinches = 3 } = {}) => 9.5 + 4.5 * pinches),
  posePipeInMouth: row('u', 10.0, 22.8, 'hands-free clench hold with slow pipe cadence', ({ duration = 16 } = {}) => duration + 6.8),
  posePipeGesture: row('u', 4.0, 5.1, FITTED),
  posePipeKnock: row('u', 4.5, 5.6, FITTED),
  // Tea from a waisted glass (Alt Murphy et al. 2006; Land et al. 1999); the plan's own `duration` is exact
  poseTeaSip: row('u', 6.4, 13.4, 'reach-to-drink phases with a hot, full glass', ({ from = 'saucer', to = 'saucer', blow = 0 } = {}) =>
    (from === 'chest' ? 6.7 : 11.2) + (to === 'saucer' ? 2.2 : 0) + 1.4 * blow),
  poseTeaStir: row('u', 14.5, 16.7, 'two lumps, six uneven turns at 0.72 s, spoon laid back'),
  poseTeaRest: row('u', 1.0, 3.0, 'pause between sips', ({ duration = 3 } = {}) => duration),
  // Stick, cane and staff choreography (Bradley & Hernandez 2011; Sprint et al. 2016; Kawase et al. 2024)
  poseCaneStand: row('u', 4.0, 12.0, 'weight-bearing rest shift and settle', ({ duration = 12 } = {}) => duration),
  poseStaffLean: row('u', 5.0, 12.0, 'two- or one-hand staff lean and return', ({ duration = 12 } = {}) => duration),
  poseStickFetch: row('u', 3.2, 4.1, FITTED),
  poseHookCane: row('u', 3.2, 3.8, FITTED),
  poseTuckStick: row('u', 7.5, 10.4, 'two-hand shift to balance and under-arm tuck', ({ stay = 5 } = {}) => stay + 5.4),
  poseStickTap: row('u', 3.2, 4.6, 'reflective floor taps (>= 0.5 s beat)', ({ taps = 3, every = 0.72 } = {}) => 2.4 + taps * every),
  poseStickPoint: row('u', 3.8, 4.8, FITTED),
  poseShiftGrip: row('u', 2.8, 3.8, FITTED),
  poseCaneSitStand: row('u', 2.4, 2.9, 'assisted chair transfer paced for cane support', ({ direction = 'stand' } = {}) =>
    direction === 'sit' ? 3.0 : 2.9),
  planStickWalk: row('frame', null, null, 'overlay on planWalk; support gait slows pace by load share', ({ length = 2, figure = null, style = 'support', pace = null, cruise = 0.3 } = {}) =>
    planWalkDuration(length, { height: heightOf(figure), pace: pace ?? (style === 'support' ? 0.9 : 1.15), cruise })),
  // Seated postures
  poseSettleBack: row('u', 0.7, 1.4, FITTED),
  poseSitAndSettle: row('u', 2.9, 4.4, FITTED),
  poseLounge: row('u', 1.0, 2.1, FITTED),
  poseChaiseRecline: row('u', 4.8, 5.8, FITTED),
  poseFloorSeat: row('u', 3.7, 4.8, FITTED),
  poseBarStool: row('u', ({ phase = 'mount' }) => (phase === 'swivel' ? 0.9 : 2.0), 3.0, FITTED, ({ phase = 'mount', angle = Math.PI / 2 }) => (
    phase === 'swivel' ? Math.max(1.1, planTurnDuration(angle)) : 3.0
  )),
  poseRocking: row('t', 1.6, 2.45, 'seated rocking period from runner curvature and loaded body', ({ piece = null, period = null }) => (
    period ?? piece?.userData?.info?.rockPeriodSeated ?? 2.45
  )),
  poseBenchShare: row('u', 0.6, 1.2, FITTED),
  poseBenchShift: row('u', 2.3, 3.1, FITTED),
  // Doors, windows and wall controls, from the first step of the approach to rest
  planDoorPassage: row('frame', 5.8, 8.1, 'leaf, step and reach plans; shut behind adds a turn, a closer its sweep', ({ side = 'pull', after = 'leave', pace = 1 } = {}) =>
    ({ pull: { leave: 8.1, close: 14.4, closer: 13.1 }, push: { leave: 6.5, close: 16.2, closer: 12.4 } })[side][after] / pace),
  planDoorClose: row('frame', 5.0, 6.2, 'leaf, step and reach plans', ({ side = 'pull', pace = 1 } = {}) => (side === 'push' ? 5.2 : 6.2) / pace),
  planDoorPeek: row('frame', 6.5, 7.6, 'open a crack, look in for `dwell`, shut', ({ dwell = 1.1 } = {}) => 6.5 + dwell),
  planDoorHold: row('frame', 8.0, 9.4, 'open, stand clear and hold', ({ side = 'pull', holdSeconds = 2.4 } = {}) => (side === 'push' ? 7.5 : 7.0) + holdSeconds),
  planDoorKnock: row('frame', 4.5, 5.6, 'knuckle raps 0.34 s apart and a wait', ({ knocks = 3, wait = 1.4 } = {}) => 3.2 + 0.34 * knocks + wait),
  planDoubleDoors: row('frame', 6.0, 9.3, 'leaf, step and reach plans; bronze takes about a second more', ({ side = 'pull' } = {}) => (side === 'push' ? 7.7 : 9.3)),
  planSlidingPassage: row('frame', 6.0, 7.1, 'slide, step through; shut behind adds two turns', ({ after = 'leave', side = 'front' } = {}) => (after === 'close' ? 15.0 : side === 'back' ? 7.0 : 7.1)),
  planRevolvingPassage: row('frame', 14.0, 16.3, 'half a turn inside the speed limit of the rotor with calm steps'),
  planCupboardFetch: row('frame', 6.4, 6.8, 'open, take, shut; a low drawer adds the crouch', ({ drawer = false } = {}) => (drawer ? 8.8 : 6.8)),
  planSashWindow: row('frame', 4.6, 5.2, 'two-handed lift with the legs', ({ action = 'open' } = {}) => (action === 'close' ? 4.8 : 5.2)),
  planCasementWindow: row('frame', 4.6, 5.9, 'latch, swing and one pair of steps with the leaf', ({ action = 'open' } = {}) => (action === 'close' ? 4.8 : 5.9)),
  planShutters: row('frame', 23.0, 25.1, 'two leaves in turn, each folded back in two holds with calm steps', ({ action = 'open' } = {}) => (action === 'close' ? 26.6 : 25.1)),
  planShojiWindow: row('frame', 4.4, 4.7, 'slide with one pair of side steps'),
  planHatchVent: row('frame', 4.0, 4.2, 'latch and swing; a flap into the room adds a step back'),
  planCurtainDraw: row('frame', 4.0, 4.4, 'both halves at once along the rail'),
  planSwitchFlick: row('frame', 4.8, 5.2, 'in passing, reach inside the last step; standing adds the turn away', ({ inPassing = true } = {}) => (inPassing ? 5.2 : 7.9)),
  planButtonPress: row('frame', 3.6, 3.9, 'press and withdraw; a lift call adds a step back and `wait`', ({ lift = false, wait = 1.6 } = {}) => (lift ? 4.3 + wait : 3.9)),
  planDoorbell: row('frame', 6.0, 6.4, 'press for `hold`, step back, wait', ({ hold = 0.55, wait = 1.4 } = {}) => 4.45 + hold + wait),
  planThermostatDial: row('frame', 3.5, 3.9, 'pinch and turn'),
});

/**
 * Recommended real time for a controller. Pass its name or the function itself.
 * `params` depends on the row: `distance`, `targetWidth`, `angle`, `length`, `pace`, `steps`,
 * `figure`, `seat`, `direction`, `standing`. Returns `{ seconds, frames, min, phase, basis }`.
 */
export function motionDuration(controller, params = {}, { fps = 60 } = {}) {
  const name = typeof controller === 'function' ? controller.name : controller;
  const entry = Object.hasOwn(MOTION_TIMING, name) ? MOTION_TIMING[name] : null;
  if (!entry) throw new RangeError(`No timing for "${name}"; measure it with fitMotionDuration`);
  const seconds = entry.plan ? entry.plan(params) : entry.typical;
  const min = typeof entry.min === 'function' ? entry.min(params) : entry.min;
  return { seconds, frames: framesForDuration(seconds, fps), min, phase: entry.phase, basis: entry.basis };
}

/**
 * Frame plan for `planContactHandoff`: both hands arrive together, share the prop, then part.
 * Distances are hand paths in metres.
 */
export function planHandoffFrames({ start = 0, giverPath = 0.45, receiverPath = 0.45, retreatPath = 0.45, sharedSeconds = 0.6, fps = 60 } = {}) {
  const contact = start + framesForDuration(Math.max(planReachDuration(giverPath), planReachDuration(receiverPath)), fps);
  const release = contact + Math.max(4, framesForDuration(sharedSeconds, fps));
  // The giver leaves after the first 12% of the retreat window.
  return { reach: start, contact, release, retreat: release + framesForDuration(planReachDuration(retreatPath) / 0.88, fps) };
}

/** Linear phase in [0, 1] of a motion that starts at `start` and lasts `seconds`. */
export function motionPhase(frame, start, seconds, fps = 60) {
  return clamp((frame - start) / framesForDuration(seconds, fps));
}
