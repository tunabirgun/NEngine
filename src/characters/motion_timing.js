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
  const lift = d.hipStand - 0.012 * d.scale - (seat.y - (seat.floorY ?? 0)) - d.seatDrop;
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
