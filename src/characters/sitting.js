/**
 * NEngine Ways of Sitting Planner (`SITTING_WAYS`, `waysFor`, `planSitting`, `seatRoom`)
 *
 * Plans natural seated postures for any seat (library piece or measured step/kerb/wall/cushion/
 * floor). On a library seat the pelvis starts where this person settles (`fitSeat()`), and the back
 * touches the drawn back rest or stays upright. Hands always rest on something: thigh, knee, shin,
 * arm rest, back rest or floor. `seatRoom()` seats several people, neighbours differently.
 */

import * as T from '../core/three.js';
import { clamp, lerp } from '../core/math.js';
import { distributeSpine, solve2BoneSoftIK } from '../kinematics/index.js';
import { auditBodies } from '../validation/body_gate.js';
import { distSegmentSegmentSq } from '../validation/geometry.js';
import { HAND_PRESETS, RIG, clonePose, legJoints } from './figures.js';
import { clonePoseInto } from './pose_schema.js';
import { rootPoint } from './motions.js';
import { HAND_SOFT, rememberSeat } from './seat_fit.js';
import { readArmPosture } from './arm_posture.js';
import { LEG_WAYS, effectiveHemOf, hasApronOf, leanToBack, legAnglesOf, legRadiusAt, normalizeSeat, solveSittingLegs } from './sitting_legs.js';

const RAD = Math.PI / 180;
const { min, max, hypot, abs, atan2, asin, sqrt, cos, sin } = Math;

const _v0 = new T.Vector3(), _v1 = new T.Vector3(), _v2 = new T.Vector3(), _v3 = new T.Vector3(), _v4 = new T.Vector3(), _v5 = new T.Vector3();
const _q0 = new T.Quaternion(), _q1 = new T.Quaternion(), _q2 = new T.Quaternion(), _q3 = new T.Quaternion();
const _e0 = new T.Euler(0, 0, 0, 'YXZ');
const _armOut = { mid: [0, 0, 0], end: [0, 0, 0], upperDir: [0, 0, 0], lowerDir: [0, 0, 0], bendDir: [0, 0, 0] };
const _armOpts = { limbType: 'arm', torsoQuat: new T.Quaternion(), softZone: 0 };
const _restDir = new T.Vector3(0, -0.6, 0.8);
const _restPoleR = new T.Vector3(-0.28, -0.8, -0.6).normalize();
const _restPoleL = new T.Vector3(0.28, -0.8, -0.6).normalize();
// Soft, gravity-rested hand shapes (never stiff flat boards or claws); `grasp` sits at the bottom of the palm.
const HAND_REST = Object.freeze({ curl: 0.18, cup: 0.09, thumbAbduct: 0.22, thumbOppose: 0.12, wristPitch: 0.02, wristYaw: 0, grasp: Object.freeze([0, -0.015, 0.056]) });
const HAND_KNEE = Object.freeze({ curl: 0.31, cup: 0.14, thumbAbduct: 0.18, thumbOppose: 0.14, wristPitch: 0.05, wristYaw: 0, grasp: Object.freeze([0, -0.017, 0.058]) });
const HAND_HANG = Object.freeze({ curl: 0.22, cup: 0.10, thumbAbduct: 0.16, thumbOppose: 0.12, wristPitch: 0.16, wristYaw: 0, grasp: Object.freeze([0, -0.016, 0.055]) });

const W = (name, floor, crossed, group, description) => Object.freeze({ name, floor, crossed, group, description });

export const SITTING_WAYS = Object.freeze({
  feet_down: W('feet_down', false, false, 'chair', 'Both feet planted on the ground, natural upright or settled posture.'),
  crossed_knee: W('crossed_knee', false, true, 'crossed', 'One knee crossed over the other thigh, upper foot hanging relaxed.'),
  ankle_on_knee: W('ankle_on_knee', false, true, 'crossed', 'Figure-four cross with outer ankle resting on the opposite thigh.'),
  ankles_out: W('ankles_out', false, true, 'crossed', 'Legs stretched forward with ankles crossed and trunk leaning back.'),
  ankles_under: W('ankles_under', false, true, 'crossed', 'Feet tucked back under an open seat with ankles crossed on the balls of the feet.'),
  knees_turned: W('knees_turned', false, false, 'chair', 'Knees held together and angled neatly to one side.'),
  forearms: W('forearms', false, false, 'lean', 'Leaning forward with forearms resting on the thighs, knees apart.'),
  one_forward: W('one_forward', false, false, 'chair', 'One foot set ahead on the heel or sole, the other under the knee.'),
  on_a_step: W('on_a_step', false, false, 'step', 'Low step, kerb or wall (0.10 to 0.30 m) with knees higher than the hips.'),
  foot_on_rung: W('foot_on_rung', false, false, 'high', 'High stool or chair with one or both feet hooked onto the rail or rung.'),
  feet_hang: W('feet_hang', false, false, 'high', 'Seat too high for the feet to reach, legs hanging asymmetrically.'),
  cross_legged: W('cross_legged', true, true, 'floor', 'Seated on the floor or a cushion with shins crossed in front.'),
  knee_up: W('knee_up', true, false, 'floor', 'Seated on the floor with one knee drawn up and the other leg folded flat.'),
  side_saddle: W('side_saddle', true, true, 'floor', 'Seated on the floor with both legs swept to one side and one hand on the ground.'),
  kneeling: W('kneeling', true, false, 'floor', 'Kneeling on the floor or a low cushion with shins back.'),
  slouched: W('slouched', false, false, 'lean', 'Pelvis slid forward and trunk reclined back against a backrest.'),
  arm_back: W('arm_back', false, false, 'lean', 'Seated with one arm draped casually along the top of the backrest.'),
});

/** How the hands rest: `folded` one over the other in the lap, `wrist` one holds the other's wrist, `one_in_lap`, `thighs`, `knee` round the upper knee, `between` meeting between the knees. */
export const HAND_RESTS = Object.freeze(['folded', 'wrist', 'one_in_lap', 'thighs', 'knee', 'between']);
const LAP_RESTS = ['folded', 'one_in_lap', 'wrist', 'thighs'];
const RESTS_OF = { feet_down: LAP_RESTS, one_forward: LAP_RESTS, ankles_out: LAP_RESTS, ankles_under: LAP_RESTS, knees_turned: LAP_RESTS, slouched: LAP_RESTS, feet_hang: LAP_RESTS, foot_on_rung: LAP_RESTS, crossed_knee: ['knee', 'knee', 'wrist'], forearms: ['between'] };

const STEP_FORMS = Object.freeze(['forearms', 'knees_turned', 'arms_round_knees']);
const SIDES = Object.freeze(['right', 'left']);
const WAY_NAMES = Object.freeze(Object.keys(SITTING_WAYS));
const SIMPLE_REFUSED = new Set(['crossed_knee', 'ankle_on_knee', 'ankles_out', 'ankles_under', 'knees_turned', 'cross_legged', 'side_saddle']);
const LONG_HEM_REFUSED = new Set(['ankle_on_knee', 'knee_up']);
const LONG_COAT_REFUSED = new Set(['ankles_under', 'cross_legged', 'kneeling', 'side_saddle']);
/** Ways nobody is given unasked: the hem does not yet lie well over the spread knees. */
const BY_NAME = new Set(['cross_legged', 'knee_up']);
const NEAREST_ORDER = Object.freeze({
  crossed_knee: ['knees_turned', 'ankles_under', 'ankles_out', 'one_forward', 'feet_down', 'feet_hang'],
  ankle_on_knee: ['crossed_knee', 'one_forward', 'ankles_out', 'feet_down', 'feet_hang'],
  ankles_out: ['one_forward', 'feet_down', 'crossed_knee', 'feet_hang'],
  ankles_under: ['knees_turned', 'feet_down', 'one_forward', 'crossed_knee', 'feet_hang'],
  knees_turned: ['feet_down', 'one_forward', 'on_a_step', 'feet_hang'],
  forearms: ['on_a_step', 'feet_down', 'one_forward', 'feet_hang'],
  one_forward: ['feet_down', 'knees_turned', 'on_a_step', 'feet_hang'],
  feet_down: ['on_a_step', 'foot_on_rung', 'feet_hang', 'cross_legged'],
  on_a_step: ['forearms', 'feet_down', 'cross_legged'],
  foot_on_rung: ['feet_hang', 'feet_down'],
  feet_hang: ['foot_on_rung', 'feet_down', 'on_a_step'],
  cross_legged: ['kneeling', 'side_saddle', 'knee_up', 'on_a_step', 'feet_down'],
  knee_up: ['cross_legged', 'side_saddle', 'kneeling', 'on_a_step'],
  side_saddle: ['cross_legged', 'kneeling', 'knee_up', 'on_a_step'],
  kneeling: ['cross_legged', 'side_saddle', 'on_a_step', 'feet_down'],
  slouched: ['ankles_out', 'feet_down', 'one_forward', 'feet_hang'],
  arm_back: ['feet_down', 'one_forward', 'crossed_knee', 'feet_hang'],
});

// ── Fit Checking & Refusal Messages ──────────────────────────────────────────

function hashSeed(seed) {
  const str = String(seed ?? 0);
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return h >>> 0;
}

function stepFormFor(options) {
  return options.form && STEP_FORMS.includes(options.form) ? options.form : STEP_FORMS[hashSeed(options.seed) % STEP_FORMS.length];
}

function stepSolveOverrides(form) {
  if (form === 'knees_turned') {
    return { form, startOverride: { x: [0.18, 0.035], gap: [0.105, 0.015], z: [0.35, 0.05], knee: [14, 5], hipYaw: [6, 3] },
      makeOverride: (v, s) => ({ hips: { roll: 0, yaw: -s * v.hipYaw, pitch: 0 }, up: ['foot', { x: -s * (v.x - v.gap * 0.5), z: v.z, knee: -v.knee - 2, yaw: -s * 14 }], low: ['foot', { x: -s * (v.x + v.gap * 0.5), z: v.z - 0.025, knee: v.knee, yaw: -s * 14 }] }) };
  }
  if (form === 'arms_round_knees') {
    return { form, startOverride: { x: [0.125, 0.025], z: [0.36, 0.05], knee: [6, 4] },
      makeOverride: (v, s) => ({ hips: { roll: 0, yaw: 0, pitch: 0 }, up: ['foot', { x: s * v.x, z: v.z, knee: v.knee, yaw: s * 6 }], low: ['foot', { x: -s * v.x, z: v.z + 0.015, knee: v.knee, yaw: -s * 6 }] }) };
  }
  return { form: 'forearms' };
}

function reasonFromWhy(wayName, side, seat, why) {
  if (why.table > 0.002) return `Knees are too high to clear the table apron (${(seat.tableUnderY * 100).toFixed(0)} cm).`;
  if (why.armrest > 0.003) return `Armrests are too close on the ${side} side for ${wayName}.`;
  if (why.offSeat > 0.001) return 'Seat is too shallow or high to keep the pelvis 5 cm behind the front edge.';
  if (why.reach > 0.005) return `Seat is too high (${seat.top.toFixed(2)} m) for feet to reach in ${wayName}.`;
  if (why.shinSeat > 0.004 || why.shoeSeat > 0.004) return wayName === 'ankles_under' ? 'Seat frame or stretcher blocks the ankles underneath.' : 'Seat structure blocks the legs in this posture.';
  if (why.seat > 0.005 || why.floor > 0.003) return `Seat height (${seat.top.toFixed(2)} m) does not fit ${wayName} for this stature.`;
  return `Legs or shoes cannot clear cleanly in ${wayName} on this seat.`;
}

function checkWaySide(figure, seat, wayName, side, opts = {}) {
  const s = figure.dims.scale, meta = SITTING_WAYS[wayName];
  if (!meta) return { fits: false, why: `Unknown sitting way "${wayName}".`, solved: null };
  if (!figure.garments && SIMPLE_REFUSED.has(wayName)) return { fits: false, why: 'Needs `garments: \'continuous\'`, the legs of a simple figure cannot give way.', solved: null };
  const hem = effectiveHemOf(figure), longCoat = hem < -0.30 && !hasApronOf(figure);
  if (hem < -0.30 && LONG_HEM_REFUSED.has(wayName)) return { fits: false, why: 'Long coat, skirt or apron (hem below -0.30) would tent over the raised leg.', solved: null };
  if (longCoat && ((!meta.floor && seat.top <= 0.34) || LONG_COAT_REFUSED.has(wayName) || (wayName === 'foot_on_rung' && seat.rail && seat.rail.z < seat.front + 0.02))) {
    return { fits: false, why: `Long coat or skirt (hem below -0.30) catches against the folded shins in ${wayName}.`, solved: null };
  }
  if (figure.footwear?.over && (wayName === 'knee_up' || wayName === 'kneeling' || wayName === 'crossed_knee' || wayName === 'ankles_under' || (meta.crossed && seat.top <= 0.34))) {
    return { fits: false, why: `High rigid boots cannot fold sharply against the other leg in ${wayName}.`, solved: null };
  }

  const clearW = min(seat.width, seat.armClearL - seat.armClearR);
  const wideForCross = clearW >= max(0.56, 0.65 * s) && seat.depth >= 0.50 * s && !seat.rail && seat.top <= 0.52;
  if (meta.floor) {
    if (wayName === 'cross_legged' ? (seat.top > 0.12 && !wideForCross) : seat.top > 0.12) return { fits: false, why: `${wayName} is a floor posture and does not fit a raised seat (${seat.top.toFixed(2)} m).`, solved: null };
  } else if (wayName === 'on_a_step') {
    if (seat.top < 0.095 || seat.top > 0.305) return { fits: false, why: `Seat height (${seat.top.toFixed(2)} m) is outside the step range (0.10 to 0.30 m).`, solved: null };
  } else if (seat.top < 0.13) {
    return { fits: false, why: `Seat (${seat.top.toFixed(2)} m) is too low for ${wayName}; use a floor posture.`, solved: null };
  }
  if (wayName === 'ankles_under' && !seat.open) return { fits: false, why: 'Seat is closed below, so the ankles cannot tuck underneath.', solved: null };
  if (wayName === 'foot_on_rung' && !seat.rail) return { fits: false, why: 'Seat has no foot rail or rung.', solved: null };
  if ((wayName === 'arm_back' || wayName === 'slouched') && !seat.hasBack) return { fits: false, why: `Seat has no backrest for ${wayName}.`, solved: null };
  if (wayName === 'arm_back' && seat.backTop && seat.backTop.y > seat.top + 0.48 * s) {
    return { fits: false, why: `Backrest top (${seat.backTop.y.toFixed(2)} m) is above shoulder height for arm_back.`, solved: null };
  }
  if (wayName === 'feet_hang' && seat.top - 0.444 * s < 0.06) return { fits: false, why: 'Feet reach the ground on this seat (feet_hang needs at least 6 cm below the soles).', solved: null };
  if (wayName === 'ankle_on_knee') {
    const room = side === 'left' ? seat.armClearL : -seat.armClearR;
    if (room < 0.35 * s) return { fits: false, why: `Armrests are too close on the ${side} side (${(room * 100).toFixed(0)} cm) for ankle_on_knee.`, solved: null };
  }
  if (wayName === 'forearms' && (seat.armClearL < 0.28 || -seat.armClearR < 0.28)) {
    return { fits: false, why: 'Armrests or side walls are too narrow for elbows on the thighs in forearms.', solved: null };
  }
  if (wayName === 'knees_turned' && min(seat.armClearL, -seat.armClearR) < 0.30 && seat.drawn && !seat.drawn.fit.back) {
    return { fits: false, why: 'Side walls are too narrow to turn the knees in front of the seat.', solved: null };
  }
  if (wayName === 'kneeling' && seat.hasBack) {
    return { fits: false, why: 'Seat backrest blocks the heels behind the hips in kneeling.', solved: null };
  }

  let solveOpts = wayName === 'on_a_step' ? stepSolveOverrides(stepFormFor(opts)) : {};
  let solved = solveSittingLegs(figure, wayName, side, seat, solveOpts);
  if (!solved.ok && wayName === 'on_a_step' && !opts.form) {
    for (const f of STEP_FORMS) {
      if (f === solveOpts.form) continue;
      const altOpts = stepSolveOverrides(f), alt = solveSittingLegs(figure, wayName, side, seat, altOpts);
      if (alt.ok) { solveOpts = altOpts; solved = alt; break; }
    }
  }
  if (!solved.ok && wayName === 'foot_on_rung') {
    const both = solveSittingLegs(figure, wayName, side, seat, { bothOnRail: true });
    if (both.ok) solved = both;
  }
  if (!solved.ok) return { fits: false, why: reasonFromWhy(wayName, side, seat, solved.why), solved };
  if (wayName === 'on_a_step' && 0.5 * (solved.legs[0].knee[1] + solved.legs[1].knee[1]) <= solved.hips.dy + 0.01) return { fits: false, why: 'Knees are not above the hips on this seat.', solved };
  if (wayName === 'slouched') {
    const backDz = seat.drawn ? seat.drawn.fit.z : (Number.isFinite(seat.backFaceZ) ? seat.backFaceZ : seat.backZ) + 0.13 * s;
    if (solved.hips.dz * s - backDz < 0.075) return { fits: false, why: 'Seat is too shallow to slouch 8 cm forward while staying on the seat.', solved };
    const slLean = leanToBack(figure, seat, solved.hips.dx * s, solved.hips.dz * s, solved.hips.dy * s, 40 * RAD);
    if (slLean == null || Number.isNaN(slLean) || slLean < 10 * RAD) return { fits: false, why: 'Backrest cannot be reached while slouched forward on this seat.', solved };
  }
  if (![null, ...(RESTS_OF[wayName] || [])].some((rest) => clearPose(figure, seat, solved, solveOpts.form || null, rest))) return { fits: false, why: `Arms, legs or coat find no clear place on this seat in ${wayName}.`, solved };
  return { fits: true, why: '', solved, form: solveOpts.form || null };
}

/** Distance of a place on the stage from the drawn coat, m. */
export function toCloth(figure, at) {
  const mesh = figure.garments.parts[0], pos = mesh.geometry.attributes.position.array;
  const p = mesh.worldToLocal(new T.Vector3(...at));
  let least = Infinity;
  for (let k = 0; k < pos.length; k += 3) least = min(least, (pos[k] - p.x) ** 2 + (pos[k + 1] - p.y) ** 2 + (pos[k + 2] - p.z) ** 2);
  return sqrt(least) * mesh.getWorldScale(p).x;
}

const _clear = new WeakMap();
/**
 * The last word on a way: `buildSittingPose()` if the dressed person, drawn in it, passes through neither itself nor the
 * seat and forearms rest, else `null`. Hands that rest together move the way the check points until they only touch.
 * Asked once for each solution and rest.
 */
function clearPose(figure, seat, solved, form = null, rest = null) {
  if (!figure.garments || figure.garments.resting || !figure.pose) return buildSittingPose(figure, seat, solved, { form, rest });
  if (!_clear.has(figure)) _clear.set(figure, new WeakMap());
  const known = _clear.get(figure);
  if (!known.has(solved)) known.set(solved, new Map());
  const asked = known.get(solved);
  if (!asked.has(rest)) {
    const hidden = [];
    for (const o of [figure.root, seat.piece]) for (let up = o; up; up = up.parent) if (!up.visible) { hidden.push(up); up.visible = true; } // a stage may be planned before it is shown
    const before = clonePose(figure.pose), built = buildSittingPose(figure, seat, solved, { form, rest }), { pose } = built;
    const alone = new T.Object3D(); // looks at the seat only, whatever else stands on the stage
    alone.children = [seat.piece ?? figure.root];
    const look = (limits) => auditBodies({ limits, root: alone, figures: [figure], evalFrame: () => { figure.applyPose(pose); figure.root.updateMatrixWorld(true); }, frames: [0], stage: 'exact', things: Boolean(seat.piece) });
    const light = { default: 0.0015, upperarmTrunk: 0.0015 }; // resting hands only just touch: small movements must not press them in
    let report = look(light);
    const moved = [0, 0];
    let far = false;
    for (let round = 0; round < 9 && !report.ok; round++) {
      const over = built.hands[0].on === 'hand' ? 'R' : built.hands[1].on === 'hand' ? 'L' : '';
      for (const v of report.violations.slice(0, 3)) {
        // An arm beside the coat: the elbow opens a little. An arm on the coat's lap and everything else: the hand moves.
        const inCoat = /^(upperarm[LR],.*|forearm[LR],trunk|trunk,forearm[LR]|.*,upperarm[LR])$/.test(`${v.partA},${v.partB}`) && /arm([LR])/.exec(`${v.partA},${v.partB}`);
        if (inCoat && !(v.wayOut?.[1] > 0.7 * hypot(...v.wayOut))) { const i = inCoat[1] === 'L' ? 1 : 0; pose.hands[i].swivel += figure.standingSwivel > -0.5 ? 0.1 : -0.1; moved[i] += 1e-6; continue; }
        const arm = (part) => (/^(hand|forearm)[LR]$/.test(part || '') ? part.at(-1) : '');
        const A = arm(v.partA), B = arm(v.partB), own = B && (!A || B === over) ? B : A;
        if (!own || !v.wayOut) continue;
        const i = own === 'L' ? 1 : 0, sign = (own === A ? 1 : -1) * (/trunk/.test(v.partA + v.partB) ? 1.8 : 1.1); // the belly breathes
        for (let c = 0; c < 3; c++) pose.hands[i].pos[c] += sign * v.wayOut[c];
        moved[i] += hypot(...v.wayOut);
      }
      if (far = moved.some((m, i) => m > (/hand|between/.test(built.hands[i].on) ? 0.07 : rest ? 0.032 : 0.052) * figure.dims.scale)) break; // no longer resting
      report = look(light);
    }
    if (!report.ok) report = look();
    // The upper hand still lies on the other hand or its wrist, the lower one on a thigh, and no elbow stands out.
    const legs = [legJoints(figure, pose, 0), legJoints(figure, pose, 1)];
    const off = (h, i) => /lap|thigh/.test(h.on) && min(...legs.map((l) => sqrt(distSegmentSegmentSq(...pose.hands[i].pos, ...pose.hands[i].pos, ...l.hip, ...l.knee)))) > 0.155 * figure.dims.scale
      && toCloth(figure, pose.hands[i].pos) > 0.09 * figure.dims.scale; // a coat's lap spans above the gap of the thighs
    const up = rest ? built.hands.findIndex((h) => h.on === 'hand') : -1, p = pose.hands[max(0, up)].pos;
    const apart = (up >= 0 && sqrt(distSegmentSegmentSq(...p, ...p, ...figure.state.hands[1 - up].elbow.toArray(), ...pose.hands[1 - up].pos)) > 0.135 * figure.dims.scale) || (rest && [0, 1].some((i) => off(built.hands[i], i) || readArmPosture(figure, i).abduction > 23));
    // Without a rest, an arm that was moved must still lie on the cloth with its elbow in.
    const most = solved.wayName === 'arm_back' ? 90 : /cross_legged|ankle_on_knee/.test(solved.wayName) || form === 'arms_round_knees' ? 35 : 25;
    if (!rest) for (const i of [0, 1]) far ||= moved[i] > 0 && (readArmPosture(figure, i).abduction > most || off(built.hands[i], i));
    figure.applyPose(before);
    figure.root.updateMatrixWorld(true);
    for (const o of hidden) o.visible = false;
    asked.set(rest, report.ok && !apart && !(far && !rest) && built.lifted <= 0.06 * figure.dims.scale ? built : null);
  }
  return asked.get(rest);
}

/** `buildSittingPose()` with the first places for both hands that `clearPose()` accepts, or as it is where none does. */
export function clearSittingPose(figure, seat, solved) {
  for (const rest of [null, ...(RESTS_OF[solved.wayName] || [])]) {
    const built = clearPose(figure, seat, solved, null, rest);
    if (built) return built;
  }
  return buildSittingPose(figure, seat, solved);
}

/** Every way of sitting with `{ way, fits, sides, why, byName }`: `sides` are the legs that can lead or lie on top, `why` says what is in the way. */
export function waysFor(figure, seat, options = {}) {
  const norm = normalizeSeat(figure, seat, options);
  return WAY_NAMES.map((way) => {
    const checks = SIDES.filter((side) => !options.side || side === options.side).map((side) => ({ side, ...checkWaySide(figure, norm, way, side, options) }));
    const sides = checks.filter((c) => c.fits).map((c) => c.side);
    return { way, byName: BY_NAME.has(way), fits: sides.length > 0, sides, why: sides.length ? '' : checks[0].why };
  });
}

// ── Spine & Surface-Bound Hand Placement (Never Floating) ────────────────────

const makeSpineDist = (pitch, yaw = 0, roll = 0) => distributeSpine(pitch, yaw, roll, { gazeStabilize: 0, pitchWeights: [0.42, 0.58, 0], yawWeights: [0.14, 0.86, 0], rollWeights: [0.35, 0.65, 0], cervicalCoupling: 0 });
const handQuat = (rootYaw, pitch = 0, localYaw = 0, roll = 0) => _q0.setFromEuler(_e0.set(pitch, rootYaw + localYaw, roll, 'YXZ')).toArray();

function torsoAndShoulder(figure, pose, i) {
  const side = i ? 1 : -1, s = figure.dims.scale, h = pose.hips;
  const sd = pose.spineDistribution || makeSpineDist(pose.spine.pitch || 0, pose.spine.yaw || 0, pose.spine.roll || 0);
  const qLum = _q1.setFromEuler(_e0.set(h.pitch || 0, h.yaw || 0, h.roll || 0, 'YXZ')).clone().multiply(_q2.setFromEuler(_e0.set(sd.lumbar.pitch || 0, sd.lumbar.yaw || 0, sd.lumbar.roll || 0, 'YXZ')));
  const qThor = qLum.clone().multiply(_q3.setFromEuler(_e0.set(sd.thoracic.pitch || 0, sd.thoracic.yaw || 0, sd.thoracic.roll || 0, 'YXZ')));
  _v0.set(0, RIG.lumbarY * s, 0).applyQuaternion(qLum);
  _v1.set(side * figure.dims.shoulderX, (RIG.shoulderY - RIG.lumbarY) * s, 0).applyQuaternion(qThor);
  return { shoulder: [(h.dx || 0) + _v0.x + _v1.x, (h.dy || 0) + _v0.y + _v1.y, (h.dz || 0) + _v0.z + _v1.z], qLum, qThor };
}

function predictArm(figure, pose, i, goal, swivel, pitch, localYaw, roll) {
  const side = i ? 1 : -1, s = figure.dims.scale, eDrop = figure.dims.articulated ? 0.035 : 0;
  const l1 = (RIG.upperArm + eDrop) * s, l2 = (RIG.forearm - eDrop) * s;
  const { shoulder, qLum, qThor } = torsoAndShoulder(figure, pose, i);
  const qHand = _q0.setFromEuler(_e0.set(pitch, localYaw, roll, 'YXZ'));
  _v2.set(0, -0.0205 * s, 0.055 * s).applyQuaternion(qHand);
  const target = [goal[0] - _v2.x, goal[1] - _v2.y, goal[2] - _v2.z];
  const dx = target[0] - shoulder[0], dy = target[1] - shoulder[1], dz = target[2] - shoulder[2];
  const dist = hypot(dx, dy, dz), lim = figure.dims.armReach * 0.93;
  if (dist > lim && dist > 1e-6) { const k = lim / dist; target[0] = shoulder[0] + dx * k; target[1] = shoulder[1] + dy * k; target[2] = shoulder[2] + dz * k; }

  _armOpts.torsoQuat.copy(qThor); _armOpts.softZone = 0.004 * (l1 + l2);
  solve2BoneSoftIK(shoulder, target, l1, l2, -side * (0.28 + swivel), _armOpts, _armOut);
  const origin = _v0.set(...shoulder), eff = _v1.set(..._armOut.end), mid = _v2.set(..._armOut.mid);
  if (figure.standingSwivel != null && abs(figure.standingSwivel + 0.08) < 0.05) {
    const dir = _v3.subVectors(eff, origin), len = max(1e-5, dir.length()); dir.divideScalar(len);
    const along = (l1 * l1 - l2 * l2 + len * len) / (2 * len), rad = sqrt(max(0, l1 * l1 - along * along));
    const localDir = _v4.copy(dir).applyQuaternion(_q1.copy(qThor).invert());
    const pole = _v5.copy(side > 0 ? _restPoleL : _restPoleR).applyQuaternion(_q2.setFromUnitVectors(_restDir, localDir));
    if (swivel) pole.applyAxisAngle(localDir, side * swivel);
    mid.copy(origin).addScaledVector(dir, along).addScaledVector(pole.applyQuaternion(qThor).normalize(), rad);
  }
  _v3.set(0, -0.010 * s, 0.112 * s).applyQuaternion(qHand);
  return { shoulder, elbow: [mid.x, mid.y, mid.z], wrist: [eff.x, eff.y, eff.z], tip: [eff.x + _v3.x, eff.y + _v3.y, eff.z + _v3.z], qLum, qThor };
}

function placeGroundedHand(figure, pose, seat, legsM, i, spots, prevArm = null, maxAbdDeg = 22.8) {
  const s = figure.dims.scale, side = i ? 1 : -1, fill = 0.94 + 0.06 * figure.build;
  const hem = effectiveHemOf(figure), apron = hasApronOf(figure);
  const clothPad = ((hem < -0.30 ? 0.015 : hem < -0.16 ? 0.005 : 0) + (apron ? 0.026 : 0)) * s;
  const uR = 0.056 * s, fR = 0.052 * s, hR = 0.035 * s, thighR = 0.081 * fill * s + clothPad, shinR = 0.068 * fill * s + (apron ? 0.020 * s : 0);
  const relaxed = figure.standingSwivel != null && abs(figure.standingSwivel + 0.08) < 0.05;
  const swList = relaxed ? [0, -0.08, 0.08, -0.16, 0.16, -0.24, 0.24, 0.34, 0.46, 0.60, 0.76] : [-0.52, -0.74, -0.96, -1.24, -1.48, -0.30, -0.08];
  const hx = pose.hips.dx || 0, hy = pose.hips.dy || 0, hz = pose.hips.dz || 0, solids = seat.solids;
  const trunkCloth = ((hem < -0.30 ? 0.028 : hem < -0.15 ? 0.011 : 0.005) + (apron ? 0.018 : 0)) * s;
  const rzRatio = (figure.build > 1.05 || hem < -0.30) ? 0.80 : 0.74;

  const evalSpot = (sp, sw) => {
    const pitch = sp.pitch ?? 0.06, localYaw = sp.localYaw ?? -side * 0.18, roll = sp.roll ?? 0;
    const arm = predictArm(figure, pose, i, sp.pt, sw, pitch, localYaw, roll);
    const invLum = _q1.copy(arm.qLum).invert(), invThor = _q2.copy(arm.qThor).invert(), targetClear = (sp.free ? -0.012 : 0.006) * s;
    _v3.set(0, RIG.lumbarY * s, 0).applyQuaternion(arm.qLum);
    const tx = hx + _v3.x, ty = hy + _v3.y, tz = hz + _v3.z;
    let pen = 0, worst = Infinity;
    const note = (c, w = 1) => { if (c < worst) worst = c; if (c < targetClear) pen += w * (targetClear - c) ** 2; };
    for (const [a, b, r, t0] of [[arm.shoulder, arm.elbow, uR * 0.94, 0.42], [arm.elbow, arm.wrist, fR, 0], [arm.wrist, arm.tip, hR, 0]]) {
      for (let k = 0; k <= 4; k++) {
        const t = lerp(t0, 1, k / 4), px = lerp(a[0], b[0], t), py = lerp(a[1], b[1], t), pz = lerp(a[2], b[2], t);
        _v0.set(px - hx, py - hy, pz - hz).applyQuaternion(invLum);
        let yRig = _v0.y / s;
        if (yRig > RIG.lumbarY) { _v0.set(px - tx, py - ty, pz - tz).applyQuaternion(invThor); yRig = RIG.lumbarY + _v0.y / s; }
        if (yRig < (hem < -0.30 ? -0.18 : -0.08) || yRig > 0.48) continue;
        const rx = (yRig > 0.24 ? lerp(0.178, 0.208, clamp((yRig - 0.24) / 0.22, 0, 1)) : 0.174) * figure.build * s + trunkCloth;
        note((hypot(_v0.x / rx, _v0.z / (rx * rzRatio)) - 1) * rx * rzRatio - r, 2.8);
      }
    }
    const isEdge = sp.on === 'knee' || sp.on === 'crossed_knee' || sp.on === 'ankle';
    const isForearmRest = sp.on === 'forearm_on_thigh' || sp.on === 'raised_knee';
    const faEnd = [lerp(arm.elbow[0], arm.wrist[0], isForearmRest ? 0.96 : 0.70), lerp(arm.elbow[1], arm.wrist[1], isForearmRest ? 0.96 : 0.70), lerp(arm.elbow[2], arm.wrist[2], isForearmRest ? 0.96 : 0.70)];
    const palmR = sp.on === 'ankle' ? 0.014 * s : isEdge ? 0.008 * s : 0.016 * s, ankPad = sp.on === 'ankle' ? 0.058 * s : 0.095 * s;
    const faThighR = isForearmRest ? fR + 0.006 * s : fR;
    for (let li = 0; li < 2; li++) {
      const L = legsM[li];
      note(sqrt(distSegmentSegmentSq(...arm.elbow, ...faEnd, ...L.hip, ...L.knee)) - (faThighR + thighR), isForearmRest ? 2.2 : 3);
      note(sqrt(distSegmentSegmentSq(...arm.elbow, ...arm.wrist, ...L.knee, ...L.ankle)) - (fR + shinR), 3);
      note(sqrt(distSegmentSegmentSq(...arm.wrist, ...arm.tip, ...L.hip, ...L.knee)) - (palmR + thighR), isEdge ? 1.2 : 3);
      note(sqrt(distSegmentSegmentSq(...arm.wrist, ...arm.tip, ...L.knee, ...L.ankle)) - (palmR + shinR), isEdge ? 1.5 : 3.5);
      note(sqrt(distSegmentSegmentSq(...arm.shoulder, ...arm.elbow, ...L.hip, ...L.knee)) - (uR + thighR), 2);
      note(sqrt(distSegmentSegmentSq(...arm.shoulder, ...arm.elbow, ...L.knee, ...L.ankle)) - (uR + shinR), 2);
      note(hypot(arm.wrist[0] - L.ankle[0], arm.wrist[1] - L.ankle[1], arm.wrist[2] - L.ankle[2]) - (hR + ankPad), 2.5);
      note(hypot(arm.tip[0] - L.ankle[0], arm.tip[1] - L.ankle[1], arm.tip[2] - L.ankle[2]) - (hR + ankPad + 0.005 * s), 2.5);
    }
    const uax = arm.elbow[0] - arm.shoulder[0], uay = arm.elbow[1] - arm.shoulder[1], uaz = arm.elbow[2] - arm.shoulder[2];
    const fax = arm.wrist[0] - arm.elbow[0], fay = arm.wrist[1] - arm.elbow[1], faz = arm.wrist[2] - arm.elbow[2];
    const fold = (uax * fax + uay * fay + uaz * faz) / ((hypot(uax, uay, uaz) || 1) * (hypot(fax, fay, faz) || 1));
    if (fold < -0.45) note((fold + 0.45) * 0.08 * s, 2);
    if (prevArm) {
      note(sqrt(distSegmentSegmentSq(...arm.wrist, ...arm.tip, ...prevArm.wrist, ...prevArm.tip)) - (sp.clasp ? 0.082 * s : 4.2 * hR), 5);
      note(sqrt(distSegmentSegmentSq(...arm.wrist, ...arm.tip, ...prevArm.elbow, ...prevArm.wrist)) - (hR + fR), 3.5);
      note(sqrt(distSegmentSegmentSq(...arm.elbow, ...arm.wrist, ...prevArm.elbow, ...prevArm.wrist)) - 2 * fR, 2);
    }
    if (!sp.onFloor) { note(arm.elbow[1] - fR, 2); note(arm.wrist[1] - hR, 2); note(arm.tip[1] - hR, 2); }
    for (let si = 0; si < solids.length; si++) {
      const sol = solids[si];
      const onArmTop = sp.on === 'armrest' && abs(sol.maxY - (sp.armY ?? -9)) < 0.05;
      for (const [a, b, r, t0] of [[arm.shoulder, arm.elbow, uR + 0.015 * s, 0.08], [arm.elbow, arm.wrist, fR + 0.015 * s, 0], [arm.wrist, arm.tip, onArmTop ? hR * 0.65 : hR, 0]]) {
        for (let k = 0; k <= 3; k++) {
          const t = lerp(t0, 1, k / 3), px = lerp(a[0], b[0], t), py = lerp(a[1], b[1], t), pz = lerp(a[2], b[2], t);
          const dx = px < sol.minX ? sol.minX - px : px > sol.maxX ? px - sol.maxX : 0;
          const dy = py < sol.minY ? sol.minY - py : py > sol.maxY ? py - sol.maxY : 0;
          const dz = pz < sol.minZ ? sol.minZ - pz : pz > sol.maxZ ? pz - sol.maxZ : 0;
          note((dx || dy || dz) ? hypot(dx, dy, dz) - r : -min(px - sol.minX, sol.maxX - px, py - sol.minY, sol.maxY - py, pz - sol.minZ, sol.maxZ - pz) - r, 2.8);
        }
      }
    }
    _v0.set(uax, uay, uaz).applyQuaternion(_q2.copy(arm.qThor).invert());
    const outX = _v0.x * side;
    const abdDeg = asin(clamp(outX / max(1e-5, _v0.length()), 0, 1)) / RAD;
    const spMaxAbd = sp.on === 'armrest' && (sp.armY ?? 0) > hy + 0.10 * s ? max(maxAbdDeg, 52) : maxAbdDeg;
    if (abdDeg > spMaxAbd) pen += 80 * ((abdDeg - spMaxAbd) * 0.01) ** 2;
    if (outX < -0.025 * s) pen += 16 * (-outX - 0.025 * s) ** 2;
    const elHigh = max(0, arm.elbow[1] - (arm.shoulder[1] - 0.07 * s));
    return { score: -pen * 800 - (sp.cost || 0) * 0.03 - elHigh * 1.4 - (sp.free ? max(0, abdDeg - 5) * 0.04 : abdDeg * 0.0028) - max(0, (arm.shoulder[2] - 0.11 * s) - arm.elbow[2]) * 0.08, worst, abdDeg, spMaxAbd, arm, sp, sw };
  };

  let best = null;
  for (let si = 0; si < spots.length; si++) {
    const sp = spots[si], list = sp.free && sp.swivel != null ? [relaxed ? sp.swivel : -0.8] : sp.swivel != null ? [sp.swivel, ...swList] : sp.free ? [relaxed ? 0.36 : -0.52] : swList; // `clearPose()` opens the elbow as far as it must
    for (let wi = 0; wi < list.length; wi++) {
      const res = evalSpot(sp, list[wi]);
      if (!best || res.score > best.score + 1e-5) best = res;
      if (best.worst >= 0.006 * s && best.abdDeg <= best.spMaxAbd && si === 0 && wi <= 1) break;
    }
    if (best.worst >= 0.006 * s && best.abdDeg <= best.spMaxAbd && si === 0) break;
  }
  const sp = best.sp;
  pose.hands[i] = {
    pos: rootPoint(pose.root, sp.pt[0], sp.pt[1], sp.pt[2]),
    quat: handQuat(pose.root.yaw, sp.pitch ?? 0.06, sp.localYaw ?? -side * 0.18, sp.roll ?? 0),
    hold: 1, swivel: best.sw, roll: 0, floor: null, shape: sp.shape ?? HAND_PRESETS.rest_flat,
  };
  return { arm: best.arm, score: best.score, on: sp.on || 'thigh', pos: sp.pt.slice() };
}

/** Height of the lap over `(x, z)` in place space: the thighs, and what spans the gap between them. */
const lapTop = (legsM, fill, s, coat) => (x, z) => {
  let y = -Infinity;
  for (const L of legsM) {
    const t = clamp((z - L.hip[2]) / max(1e-3, L.knee[2] - L.hip[2]), 0, 1), r = legRadiusAt(t, fill) * s, dx = min(abs(x - lerp(L.hip[0], L.knee[0], t)), (coat ? 0.3 : 0.75) * r); // a coat lies across from thigh to thigh
    y = max(y, lerp(L.hip[1], L.knee[1], t) + sqrt(r * r - dx * dx) * hypot(1, (L.knee[1] - L.hip[1]) / max(0.05, L.knee[2] - L.hip[2])));
  }
  return y;
};

/** Where both hands lie in a rest; hand `a` lies below or nearer, the other over it. Never mirrored. */
function restSpots(rest, { a, z, top, s, legsM, pad }) {
  const b = 1 - a, sa = a ? 1 : -1, sb = -sa, out = [];
  const axisX = (i, pz) => { const { hip, knee } = legsM[i]; return lerp(hip[0], knee[0], clamp((pz - hip[2]) / max(1e-3, knee[2] - hip[2]), 0, 1)); };
  const x = 0.5 * (axisX(0, z) + axisX(1, z)), over = (i, pz, off) => (axisX(i, pz) - x) / s + (i ? off : -off); // middle of the lap; along one thigh
  // The palm follows the slope of the lap under it, the wrist stands a little higher than the fingers.
  const spot = (sd, px, pz, up, yaw, drop, shape, on) => {
    const at = x + px * s, e = Math.atan((top(at, pz + 0.03 * s) - top(at, pz - 0.03 * s)) / (0.06 * s));
    return { pt: [at, top(at, pz) + (up + pad) * s, pz], localYaw: -sd * yaw, pitch: drop - asin(sin(e) * cos(yaw)), roll: asin(sin(e) * sin(yaw)) * sd, on, shape, free: true };
  };
  if (rest === 'folded') {
    out[a] = spot(sa, sa * 0.055, z + 0.012 * s, 0.026, 1.12, 0.24, HAND_SOFT, 'lap');
    out[b] = spot(sb, sb * 0.030, z - 0.004 * s, 0.076, 0.92, 0.26, HAND_SOFT, 'hand');
  } else if (rest === 'wrist') {
    out[a] = spot(sa, sa * 0.015, z + 0.030 * s, 0.034, 0.95, 0.22, HAND_PRESETS.relaxed, 'lap');
    out[b] = spot(sb, sa * 0.060, z - 0.020 * s, 0.112, 1.05, 0.14, HAND_PRESETS.relaxed, 'hand');
  } else if (rest === 'one_in_lap') {
    out[a] = spot(sa, sa * 0.045, z, 0.028, 0.98, 0.26, HAND_PRESETS.relaxed, 'lap');
    out[b] = spot(sb, over(b, z + 0.080 * s, 0.012), z + 0.080 * s, 0.024, 0.45, 0.16, HAND_SOFT, 'thigh');
  } else if (rest === 'thighs') {
    out[a] = spot(sa, over(a, z + 0.030 * s, 0.002), z + 0.030 * s, 0.024, 0.66, 0.20, HAND_SOFT, 'thigh');
    out[b] = spot(sb, over(b, z + 0.085 * s, 0.012), z + 0.085 * s, 0.024, 0.38, 0.16, HAND_PRESETS.relaxed, 'thigh');
  } else {
    // Round the upper knee, or hanging between both: the wrists stay straight, the fingers close loosely.
    const K = legsM[a].knee, mid = (legsM[0].knee[1] + legsM[1].knee[1]) / 2 / s, kx = rest === 'knee' ? (K[0] - x) / s : 0, high = mid - 0.5 * (legsM[0].hip[1] + legsM[1].hip[1]) / s > 0.04 ? 0.076 : 0;
    out[a] = spot(sa, kx + sa * 0.040, K[2] + 0.022 * s, 0.028, 0.80, 0.16, HAND_PRESETS.relaxed, 'crossed_knee');
    out[b] = spot(sb, kx + sb * 0.022, K[2] + 0.004 * s, 0.074, 0.95, 0.10, HAND_SOFT, 'hand');
    if (rest === 'between') for (const [i, sd, px, y, dz, yaw, pitch] of [[a, sa, 0.034, 0.088, 0.150, 0.62, 0.52], [b, sb, 0.022, 0.150, 0.135, 0.80, 0.42]]) {
      Object.assign(out[i], { pt: [x + sd * px * s, (mid + y + high) * s, z + dz * s], localYaw: -sd * yaw, pitch, roll: sd * 0.12, swivel: high ? 0.72 : 0.5, on: i === a ? 'between' : 'hand' });
    }
  }
  return out;
}

export function buildSittingPose(figure, seat, solved, { form = null, lean = null, rest = null } = {}) {
  const s = figure.dims.scale, r = seat.root, way = LEG_WAYS[solved.wayName];
  const sideSign = solved.sideSign, sideIdx = sideSign > 0 ? 1 : 0, otherIdx = 1 - sideIdx;
  const fill = 0.94 + 0.06 * figure.build, h = solved.hips, hem = effectiveHemOf(figure), apron = hasApronOf(figure);

  const pose = figure.restPose(seat.root, { posture: 'seated', seatHeight: max(0.05, seat.top) });
  pose.hips = { dx: h.dx * s, dy: h.dy * s, dz: h.dz * s, pitch: h.pitch, yaw: h.yaw, roll: h.roll };

  let spineDeg = lean ?? way.spine;
  if (solved.wayName === 'on_a_step' && form === 'knees_turned') spineDeg = 6;
  if (solved.wayName === 'on_a_step' && form === 'arms_round_knees') spineDeg = 12;
  if (solved.wayName === 'forearms' || (solved.wayName === 'on_a_step' && form === 'forearms')) {
    const kneeUp = 0.5 * (solved.legs[0].knee[1] + solved.legs[1].knee[1]) - h.dy;
    pose.hips.pitch = 0;
    spineDeg = kneeUp > 0.16 ? 8 : kneeUp > 0.04 ? 17 : 26;
  }
  let spinePitch = spineDeg * RAD;

  // Two states only: shoulder blades ON a reachable backrest, or upright/slightly forward (0..8 deg ahead).
  if (way.leanBack && lean == null) {
    const maxLean = (solved.wayName === 'slouched' || solved.wayName === 'ankles_out') ? 40 * RAD : max(30 * RAD, (seat.drawn?.fit.lean ?? 0) + 2 * RAD);
    const backLean = leanToBack(figure, seat, pose.hips.dx, pose.hips.dz, pose.hips.dy, maxLean);
    if (backLean !== null && !Number.isNaN(backLean) && backLean > 0.01) {
      pose.hips.pitch = -min(0.4 * backLean, 5 * RAD);
      spinePitch = -backLean - pose.hips.pitch;
    } else {
      pose.hips.pitch = max(0, pose.hips.pitch);
      spinePitch = 3 * RAD;
    }
  } else if (!seat.hasBack && solved.wayName !== 'kneeling') {
    pose.hips.pitch = max(0, pose.hips.pitch);
    spinePitch = max(2 * RAD, spinePitch);
  }

  const spineYaw = solved.wayName === 'arm_back' ? -sideSign * 0.14 : -h.yaw * 0.72;
  const spineRoll = solved.wayName === 'arm_back' ? -sideSign * 0.04 : -h.roll * 0.88;
  pose.spine = { pitch: spinePitch, yaw: spineYaw, roll: spineRoll };
  pose.spineDistribution = makeSpineDist(spinePitch, spineYaw, spineRoll);
  const lookAhead = solved.wayName === 'forearms' || (solved.wayName === 'on_a_step' && form === 'forearms');
  pose.head = {
    pitch: clamp(-(pose.hips.pitch + spinePitch) * (lookAhead ? 0.88 : 0.72), lookAhead ? -0.58 : -0.42, 0.42),
    yaw: solved.wayName === 'arm_back' ? -spineYaw * 0.75 : -spineYaw * 0.35,
    roll: -h.roll * 0.12,
  };
  if (seat.drawn) rememberSeat(figure, seat.drawn.ctx); // coat and trousers lie on the seat

  const rootYawQ = _q0.setFromAxisAngle(new T.Vector3(0, 1, 0), r.yaw), legsM = [null, null];
  const cs = cos(r.yaw || 0), sn = sin(r.yaw || 0), rY = r.y || 0;
  const toLocal = (p) => { const dx = p[0] - r.x, dy = p[1] - rY, dz = p[2] - r.z; return [dx * cs - dz * sn, dy, dx * sn + dz * cs]; };
  for (let i = 0; i < 2; i++) {
    const l = solved.legs[i];
    pose.feet[i] = l.planted
      ? { pos: rootPoint(r, l.pos[0] * s, l.pos[1] * s, l.pos[2] * s), yaw: r.yaw + l.yaw, pitch: l.pitch, toeBend: l.toeBend, planted: true, rocker: 2, anklePos: null, knee: [...l.ref] }
      : { pos: rootPoint(r, l.ankle[0] * s, max(0, (l.ankle[1] - RIG.ankleY) * s), l.ankle[2] * s), anklePos: rootPoint(r, l.ankle[0] * s, l.ankle[1] * s, l.ankle[2] * s), yaw: r.yaw, pitch: 0, toeBend: 0, planted: false, rocker: 0, knee: [...l.ref], quat: rootYawQ.clone().multiply(l.quat).toArray() };
    const lj = legJoints(figure, pose, i);
    legsM[i] = { hip: toLocal(lj.hip), knee: toLocal(lj.knee), ankle: toLocal(lj.ankle) };
  }

  // Perpendicular thigh spot (curved palm ON cloth) & front-edge knee spot (fingers curving over kneecap).
  const onThigh = (li, along, lat = 0, lift = 0.023, on = 'thigh', cost = 0) => {
    const L = legsM[li], sd = li ? 1 : -1;
    const dx = L.knee[0] - L.hip[0], dy = L.knee[1] - L.hip[1], dz = L.knee[2] - L.hip[2], len = hypot(dx, dy, dz) || 1;
    const ux = dx / len, uy = dy / len, uz = dz / len;
    let nx = -ux * uy, ny = 1 - uy * uy, nz = -uz * uy;
    const nl = hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
    const distHip = along * RIG.thigh;
    const clothLift = (hem < -0.30 && distHip <= -hem + 0.08 ? 0.024 : hem < -0.16 && distHip <= -hem + 0.08 ? 0.016 : 0) + (apron && distHip <= 0.48 ? 0.035 : 0) + (uy > 0.12 ? 0.005 : 0);
    const surf = legRadiusAt(along, fill) * s + (lift + clothLift) * s;
    return {
      pt: [L.hip[0] + dx * along + nx * surf + sd * lat * s, L.hip[1] + dy * along + ny * surf, L.hip[2] + dz * along + nz * surf],
      pitch: -asin(clamp(uy, -0.82, 0.82)) * 0.85 - 0.03, localYaw: atan2(dx, dz) * 0.58 - sd * 0.16, on, cost, shape: HAND_REST,
    };
  };
  const onKneeEdge = (li, dxOff, lift, dzOff, pitch, localYaw, on, cost, extra = null) => {
    const K = legsM[li].knee, kr = legRadiusAt(1.0, fill) * s;
    return { pt: [K[0] + dxOff * s, K[1] + kr + (lift + (apron ? 0.025 : hem < -0.30 ? 0.006 : 0)) * s, K[2] + dzOff * s], pitch, localYaw, on, cost, shape: HAND_KNEE, ...extra };
  };
  const armRestSpot = (i, dzOff = 0, cost = 0.15, useInset = true, lift = 0.052, swivel = null) => {
    const ar = seat.armRests[i];
    if (!ar || ar.y > pose.hips.dy + 0.34 * s || abs(ar.x - pose.hips.dx) > 0.44 * s) return null;
    const sd = i ? 1 : -1, inset = useInset ? clamp(abs(ar.x - pose.hips.dx) - 0.27 * s, 0, 0.055 * s) : 0;
    const d = ar.depth || 0.3;
    const sp = { pt: [ar.x - sd * inset, ar.y + lift * s, clamp(max(pose.hips.dz + (0.28 + dzOff) * s, ar.z + d * (0.50 + dzOff)), ar.z + d * 0.45, ar.z + d * 0.94)], pitch: 0.02, localYaw: -sd * 0.08, on: 'armrest', armY: ar.y, cost: cost + abs(dzOff) * 0.4, shape: HAND_REST };
    if (swivel != null) sp.swivel = swivel;
    return sp;
  };
  const armRestFallbacks = (i, baseCost = 0.12) => [
    armRestSpot(i, 0.42, baseCost, false, 0.065, 0.50),
    armRestSpot(i, 0.40, baseCost + 0.03, false, 0.070, 0.45),
    armRestSpot(i, 0.36, baseCost + 0.06, false, 0.070, 0.55),
  ].filter(Boolean);
  const thighMenu = (i, baseAlong) => {
    const spots = [], narrowArm = (i ? seat.armClearL : -seat.armClearR) < 0.30;
    const ar = armRestSpot(i, 0, narrowArm ? 0.02 : 0.15, true, 0.054), arHi = armRestFallbacks(i, narrowArm ? 0 : 0.18);
    if (narrowArm) {
      const sd = i ? 1 : -1; // between high sides the elbows go forward, the hands to the knees
      spots.push(onKneeEdge(i, 0, 0.042, 0.05, 0.04, -sd * 0.08, 'knee', 0, { swivel: 0.45 }), onKneeEdge(i, sd * 0.01, 0.042, 0.04, 0.04, -sd * 0.08, 'knee', 0.08, { swivel: 0.48 }), ...arHi, ...(ar ? [ar] : []));
    }
    for (const [da, lat, lift, c] of [[0, 0.018, 0.023, 0], [0.10, 0.024, 0.024, 0.25], [0.18, 0.028, 0.025, 0.4], [-0.06, 0.034, 0.025, 0.5], [0.06, -0.010, 0.026, 0.55], [0.16, -0.010, 0.027, 0.65], [0.22, 0.018, 0.028, 0.8]]) {
      spots.push(onThigh(i, clamp(baseAlong + da, 0.44, 0.92), lat, lift, 'thigh', narrowArm ? c + 0.3 : c));
    }
    if (!narrowArm) spots.push(...(ar ? [ar] : []), ...arHi);
    return spots;
  };

  const wName = solved.wayName, bExtra = max(0, figure.build - 1) * 0.06 + (apron ? 0.022 : 0), spotLists = [null, null];
  if (wName === 'crossed_knee') {
    const pad = bExtra * 0.45;
    spotLists[sideIdx] = [
      onKneeEdge(sideIdx, sideSign * (0.074 + pad), 0.023, 0.048, 0.30, -sideSign * 0.06, 'crossed_knee', 0, { clasp: true }),
      onKneeEdge(sideIdx, sideSign * (0.080 + pad), 0.025, 0.052, 0.30, -sideSign * 0.04, 'crossed_knee', 0.18, { clasp: true }),
      { ...onThigh(sideIdx, 0.66, 0.062 + pad, 0.024, 'crossed_thigh', 0.45), localYaw: sideSign * 0.16, pitch: -0.02 },
      { ...onThigh(sideIdx, 0.78, 0.078 + bExtra, 0.026, 'crossed_thigh', 0.65), localYaw: sideSign * 0.18, pitch: -0.02 },
    ];
    spotLists[otherIdx] = [
      onKneeEdge(sideIdx, -sideSign * (0.078 + pad), 0.025, 0.050, 0.30, sideSign * 0.06, 'crossed_knee', 0, { clasp: true }),
      onKneeEdge(sideIdx, -sideSign * (0.084 + pad), 0.027, 0.054, 0.30, sideSign * 0.04, 'crossed_knee', 0.18, { clasp: true }),
      onKneeEdge(sideIdx, -sideSign * (0.090 + pad), 0.026, 0.044, 0.26, sideSign * 0.10, 'crossed_knee', 0.38, { clasp: true }),
      ...(apron ? [onKneeEdge(sideIdx, -sideSign * (0.088 + pad), 0.034, 0.054, 0.24, sideSign * 0.08, 'crossed_knee', 0.55, { clasp: true })] : []),
      ...(seat.top <= 0.30 ? [onThigh(otherIdx, 0.80, 0.035, 0.021, 'thigh', 0.5)] : []),
    ];
    spotLists[sideIdx].push(...armRestFallbacks(sideIdx, 0.12));
    spotLists[otherIdx].push(...armRestFallbacks(otherIdx, 0.12));
  } else if (wName === 'ankle_on_knee') {
    const L = legsM[sideIdx], shinR = legRadiusAt(1.65, fill) * s;
    const onCrossShin = (t, lift, dz, pitch, cost) => ({
      pt: [lerp(L.knee[0], L.ankle[0], t), lerp(L.knee[1], L.ankle[1], t) + shinR + lift * s, lerp(L.knee[2], L.ankle[2], t) + dz * s],
      pitch, localYaw: sideSign * 0.20, on: 'ankle', cost, shape: HAND_KNEE,
    });
    spotLists[sideIdx] = [
      onKneeEdge(sideIdx, sideSign * 0.020, 0.031, 0.024, 0.18, sideSign * 0.14, 'knee', 0),
      onKneeEdge(sideIdx, sideSign * 0.026, 0.034, 0.020, 0.16, sideSign * 0.18, 'knee', 0.22),
      onThigh(sideIdx, 0.76, 0.026, 0.024, 'thigh', 0.45),
    ];
    spotLists[otherIdx] = [
      onCrossShin(0.72, 0.036, 0.038, 0.24, 0), onCrossShin(0.56, 0.036, 0.032, 0.22, 0.18), onCrossShin(0.66, 0.038, 0.042, 0.26, 0.28),
      onCrossShin(0.78, 0.040, 0.038, 0.22, 0.4), onThigh(otherIdx, 0.70, 0.045, 0.025, 'thigh', 0.65), onThigh(otherIdx, 0.80, 0.055, 0.026, 'knee', 0.8),
    ];
    spotLists[sideIdx].push(...armRestFallbacks(sideIdx, 0.12));
    spotLists[otherIdx].push(...armRestFallbacks(otherIdx, 0.12));
  } else if (wName === 'forearms' || (wName === 'on_a_step' && form === 'forearms')) {
    const ky = 0.5 * (legsM[0].knee[1] + legsM[1].knee[1]), kz = 0.5 * (legsM[0].knee[2] + legsM[1].knee[2]);
    const coatLift = ((hem < -0.30 ? 0.028 : 0) + (apron ? 0.016 : 0)) * s;
    const baseY = (ky - pose.hips.dy > 0.04 * s ? 0.134 : 0.114) * s + coatLift;
    for (let i = 0; i < 2; i++) {
      const sd = i ? 1 : -1;
      spotLists[i] = [
        { pt: [pose.hips.dx + sd * (0.075 + bExtra * 0.25) * s, ky + baseY + (i === sideIdx ? 0.014 : 0) * s, kz + (i === sideIdx ? 0.155 : 0.182) * s + bExtra * 0.25 * s], pitch: i === sideIdx ? 0.44 : 0.66, localYaw: -sd * (i === sideIdx ? 0.66 : 0.42), roll: sd * 0.15, swivel: 0.58, on: 'forearm_on_thigh', cost: 0, shape: HAND_HANG, clasp: true },
        { pt: [pose.hips.dx + sd * (0.078 + bExtra * 0.25) * s, ky + baseY + 0.012 * s, kz + (0.185 + bExtra * 0.25) * s], pitch: 0.56, localYaw: -sd * 0.46, roll: sd * 0.14, swivel: 0.52, on: 'forearm_on_thigh', cost: 0.14, shape: HAND_HANG, clasp: true },
        { pt: [pose.hips.dx + sd * (0.082 + bExtra * 0.30) * s, ky + baseY - 0.004 * s, kz + (0.168 + bExtra * 0.30) * s], pitch: 0.62, localYaw: -sd * 0.44, roll: sd * 0.14, swivel: 0.64, on: 'forearm_on_thigh', cost: 0.26, shape: HAND_HANG, clasp: true },
        onThigh(i, 0.86, 0.024 + bExtra, 0.026, 'knee', 0.65),
        onThigh(i, 0.92, 0.042 + bExtra, 0.028, 'knee', 0.80),
      ];
    }
  } else if (wName === 'on_a_step' && form === 'arms_round_knees') {
    for (let i = 0; i < 2; i++) {
      const sd = i ? 1 : -1, K = legsM[i].knee;
      spotLists[i] = [
        { pt: [K[0] + sd * (0.035 + bExtra) * s, K[1] + 0.024 * s, K[2] + (0.14 + bExtra) * s], pitch: 0.24, localYaw: -sd * 0.38, swivel: -0.04, on: 'shin', cost: 0, shape: HAND_HANG },
        { pt: [K[0] + sd * (0.060 + bExtra) * s, K[1] + 0.038 * s, K[2] + (0.16 + bExtra) * s], pitch: 0.20, localYaw: -sd * 0.28, swivel: 0.08, on: 'shin', cost: 0.2, shape: HAND_HANG },
        onThigh(i, 0.88, 0.030 + bExtra, 0.022, 'knee', 0.45),
      ];
    }
  } else if (wName === 'on_a_step' && form === 'knees_turned') {
    for (let i = 0; i < 2; i++) spotLists[i] = [onThigh(i, 0.80, 0.032 + bExtra, 0.024, 'thigh', 0), onThigh(i, 0.88, 0.040 + bExtra, 0.026, 'thigh', 0.25), onThigh(i, 0.70, 0.045 + bExtra, 0.026, 'thigh', 0.5)];
  } else if (wName === 'knee_up') {
    const K = legsM[sideIdx].knee;
    spotLists[sideIdx] = [
      { pt: [K[0] - sideSign * (0.18 + bExtra * 0.2) * s, K[1] + 0.092 * s, K[2] + 0.120 * s], pitch: 0.68, localYaw: -sideSign * 0.55, swivel: 1.15, on: 'raised_knee', cost: 0, shape: HAND_HANG },
      { pt: [K[0] - sideSign * (0.16 + bExtra * 0.2) * s, K[1] + 0.108 * s, K[2] + 0.125 * s], pitch: 0.62, localYaw: -sideSign * 0.48, swivel: 1.05, on: 'raised_knee', cost: 0.15, shape: HAND_HANG },
      { pt: [K[0] - sideSign * (0.12 + bExtra * 0.2) * s, K[1] + 0.125 * s, K[2] + 0.130 * s], pitch: 0.56, localYaw: -sideSign * 0.40, swivel: 0.90, on: 'raised_knee', cost: 0.30, shape: HAND_HANG },
    ];
    const Lo = legsM[otherIdx], yawKo = atan2(Lo.knee[0] - Lo.hip[0], Lo.knee[2] - Lo.hip[2]);
    spotLists[otherIdx] = [
      ...(seat.solids.length === 0 ? [
        { pt: [pose.hips.dx - sideSign * (0.30 + bExtra * 0.4) * s, seat.top + 0.017 * s, pose.hips.dz - 0.22 * s], pitch: 0.06, localYaw: -sideSign * 0.22, swivel: -0.16, onFloor: true, on: 'floor', cost: 0, shape: HAND_REST },
        { pt: [pose.hips.dx - sideSign * (0.28 + bExtra * 0.4) * s, seat.top + 0.017 * s, pose.hips.dz - 0.26 * s], pitch: 0.06, localYaw: -sideSign * 0.18, swivel: -0.16, onFloor: true, on: 'floor', cost: 0.16, shape: HAND_REST },
      ] : []),
      { ...onThigh(otherIdx, 0.72, 0.014, 0.023, 'thigh', 0.28), localYaw: yawKo },
      onKneeEdge(otherIdx, -sideSign * 0.012, 0.028, 0.020, 0.20, yawKo, 'knee', 0.45),
    ];
  } else if (wName === 'side_saddle') {
    spotLists[sideIdx] = [
      { pt: [pose.hips.dx + sideSign * (0.32 + bExtra) * s, seat.top + 0.017 * s, pose.hips.dz + 0.04 * s], pitch: 0.04, localYaw: sideSign * 0.32, swivel: 0.06, onFloor: true, on: 'floor', cost: 0, shape: HAND_REST },
      { pt: [pose.hips.dx + sideSign * (0.37 + bExtra) * s, seat.top + 0.017 * s, pose.hips.dz + 0.08 * s], pitch: 0.04, localYaw: sideSign * 0.32, swivel: 0.16, onFloor: true, on: 'floor', cost: 0.35, shape: HAND_REST },
    ];
    spotLists[otherIdx] = [onThigh(otherIdx, 0.72, 0.048 + bExtra, 0.022, 'thigh', 0), onThigh(otherIdx, 0.82, 0.056 + bExtra, 0.024, 'knee', 0.25), onThigh(otherIdx, 0.62, 0.056 + bExtra, 0.025, 'thigh', 0.5)];
  } else if (wName === 'arm_back' && seat.backTop) {
    const bt = seat.backTop, sh = torsoAndShoulder(figure, pose, sideIdx).shoulder;
    const drapeY = min(sh[1] - 0.07 * s, bt.y + 0.026 * s);
    const outX = clamp(min(0.34 * s, bt.width * 0.5 - 0.02 * s - abs(sh[0] - pose.hips.dx)), 0.16 * s, figure.dims.armReach * 0.72);
    const hzMin = max(bt.z + 0.08 * s, sh[2] + 0.015 * s);
    spotLists[sideIdx] = [
      { pt: [sh[0] + sideSign * outX, drapeY, hzMin], pitch: 0.14, localYaw: sideSign * 1.12, swivel: 0.26, on: 'backrest', cost: 0, shape: HAND_PRESETS.relaxed },
      { pt: [sh[0] + sideSign * (outX - 0.02 * s), drapeY + 0.026 * s, hzMin + 0.04 * s], pitch: 0.10, localYaw: sideSign * 1.05, swivel: 0.20, on: 'backrest', cost: 0.25, shape: HAND_PRESETS.relaxed },
      { pt: [sh[0] + sideSign * (outX - 0.04 * s), drapeY + 0.052 * s, hzMin + 0.08 * s], pitch: 0.08, localYaw: sideSign * 0.96, swivel: 0.14, on: 'backrest', cost: 0.5, shape: HAND_PRESETS.relaxed },
    ];
    spotLists[otherIdx] = (otherIdx ? seat.armClearL : -seat.armClearR) < 0.30
      ? [
          ...thighMenu(otherIdx, 0.76).map((sp) => (sp.on === 'armrest' ? { ...sp, cost: sp.cost + 160 } : sp)),
        ]
      : thighMenu(otherIdx, 0.72);
  } else if (wName === 'cross_legged') { // a coat spans between the open knees, higher than either thigh
    for (let i = 0; i < 2; i++) {
      const sd = i ? 1 : -1, L = legsM[i], yawK = atan2(L.knee[0] - L.hip[0], L.knee[2] - L.hip[2]);
      spotLists[i] = [
        ...(apron ? [onKneeEdge(i, sd * (0.038 + bExtra), 0.036, 0.026, 0.18, yawK, 'knee', 0), { ...onThigh(i, 0.84, 0.042 + bExtra, 0.032, 'thigh', 0.14), localYaw: yawK }] : []),
        { ...onThigh(i, i === sideIdx ? 0.84 : 0.70, 0.014, 0.023 + (hem < -0.16 ? 0.020 : 0), 'thigh', apron ? 0.28 : 0), localYaw: yawK - sd * (i === sideIdx ? 0 : 0.25) },
        onKneeEdge(i, sd * 0.008, 0.028, 0.018, 0.20, yawK, 'knee', apron ? 0.38 : 0.16),
        { ...onThigh(i, 0.66, 0.018, 0.025, 'thigh', 0.42), localYaw: yawK },
      ];
    }
  } else if (wName === 'kneeling') {
    for (let i = 0; i < 2; i++) spotLists[i] = [onThigh(i, 0.62, 0.016, 0.023, 'thigh', 0), onThigh(i, 0.74, 0.022, 0.024, 'thigh', 0.2), onThigh(i, 0.54, 0.026, 0.026, 'thigh', 0.45)];
  } else if (wName === 'feet_hang') {
    for (let i = 0; i < 2; i++) spotLists[i] = thighMenu(i, 0.64);
  } else if (wName === 'knees_turned') {
    for (let i = 0; i < 2; i++) spotLists[i] = (i ? seat.armClearL : -seat.armClearR) < 0.30 ? thighMenu(i, 0.80) : [onThigh(i, 0.80, 0.022, 0.026, 'thigh', 0), onThigh(i, 0.70, 0.042, 0.026, 'thigh', 0.2), onThigh(i, 0.86, 0.046, 0.028, 'thigh', 0.35), ...thighMenu(i, 0.78)];
  } else if (wName === 'slouched') {
    for (let i = 0; i < 2; i++) spotLists[i] = bExtra > 0.005 ? [onThigh(i, 0.84, 0.055 + bExtra, 0.026, 'thigh', 0), onThigh(i, 0.78, 0.075 + bExtra, 0.028, 'thigh', 0.15), onThigh(i, 0.90, 0.065 + bExtra, 0.028, 'knee', 0.25), ...thighMenu(i, 0.84)] : thighMenu(i, 0.84);
  } else {
    for (let i = 0; i < 2; i++) spotLists[i] = thighMenu(i, wName === 'one_forward' && i === sideIdx ? 0.72 : (i === sideIdx ? 0.66 : 0.62));
  }

  const overThigh = (arm, i) => sqrt(distSegmentSegmentSq(...arm.elbow, ...arm.wrist, ...legsM[i].hip, ...legsM[i].knee)) - (legRadiusAt(0.9, fill) + 0.05) * s; // forearm that should rest
  if (rest) {
    // Both hands belong together: the same place for both, tried a little nearer to and further from the belly.
    const top = lapTop(legsM, fill, s, hem < -0.15), a = rest === 'knee' ? sideIdx : otherIdx, order = [a, 1 - a];
    let best = null;
    for (const z of rest === 'knee' ? [0] : rest === 'between' ? [0.5 * (legsM[0].knee[2] + legsM[1].knee[2]) / s - pose.hips.dz / s] : [0.19, 0.22, 0.25, 0.28, 0.31]) {
      const pair = restSpots(rest, { a, z: pose.hips.dz + z * s, top, s, legsM, pad: hem < -0.30 ? 0.018 : hem < -0.15 ? 0.016 : 0 });
      const placed = [], hands = [];
      for (const i of order) { placed[i] = placeGroundedHand(figure, pose, seat, legsM, i, [pair[i]], null, 20); hands[i] = pose.hands[i]; }
      const score = placed[0].score + placed[1].score;
      if (!best || score > best.score) best = { score, placed, hands };
    }
    pose.hands = best.hands;
    return { pose, lifted: rest === 'between' ? max(...best.placed.map((p, i) => overThigh(p.arm, i))) : 0, hands: Object.freeze(best.placed.map(({ on, pos }) => Object.freeze({ on, pos: Object.freeze(pos) }))) };
  }

  let lifted = 0; // how far a forearm that should rest hangs over its thigh
  const placedHands = [null, null], order = wName === 'crossed_knee' ? [sideIdx, otherIdx] : [0, 1];
  let prev = null;
  for (let oi = 0; oi < 2; oi++) {
    const i = order[oi];
    const maxAbd = (wName === 'arm_back' && i === sideIdx) ? 90 : (wName === 'cross_legged' || wName === 'ankle_on_knee') ? 33 : 22.8;
    const placed = placeGroundedHand(figure, pose, seat, legsM, i, spotLists[i], prev, maxAbd);
    placedHands[i] = Object.freeze({ on: placed.on, pos: Object.freeze(placed.pos) });
    prev = placed.arm;
    if (placed.on === 'forearm_on_thigh') lifted = max(lifted, overThigh(prev, i));
  }
  return { pose, lifted, hands: Object.freeze(placedHands) };
}

// ── Occasions and rooms ──────────────────────────────────────────────────────

/** What people do where, the usual first; judged from photographs, not counted. */
export const SITTING_OCCASIONS = Object.freeze(Object.fromEntries(Object.entries({
  waiting: ['crossed_knee', 'feet_down', 'forearms', 'ankles_out', 'ankles_under', 'knees_turned', 'one_forward'],
  cafe: ['crossed_knee', 'ankles_under', 'feet_down', 'one_forward', 'ankle_on_knee'],
  tea_house: ['forearms', 'feet_down', 'crossed_knee', 'one_forward', 'ankle_on_knee'],
  home: ['ankle_on_knee', 'slouched', 'crossed_knee', 'ankles_out', 'arm_back', 'feet_down'],
  formal: ['feet_down', 'crossed_knee', 'knees_turned', 'ankles_under'],
  desk: ['feet_down', 'ankles_under', 'one_forward'],
  tired: ['slouched', 'forearms', 'ankles_out', 'feet_down'],
  kerb: ['on_a_step'],
  floor: ['side_saddle', 'kneeling'],
  high_stool: ['foot_on_rung', 'feet_hang'],
}).map(([name, ways]) => [name, Object.freeze(ways)])));

/** The fitting way that `taken` counts least, then the first of the occasion turned by `seed`; `not` is left out if another fits. */
function wayForOccasion(figure, norm, occasion, { seed = 0, side, taken = new Map(), not = null, form = null }) {
  if (!Object.hasOwn(SITTING_OCCASIONS, occasion)) throw new RangeError(`planSitting: unknown occasion "${occasion}" (${Object.keys(SITTING_OCCASIONS).join(', ')})`);
  const list = SITTING_OCCASIONS[occasion], from = hashSeed(seed) % list.length;
  const turned = [...list.slice(from), ...list.slice(0, from)].sort((a, b) => (a === not) - (b === not) || (taken.get(a) || 0) - (taken.get(b) || 0));
  const fits = (way) => checkWaySide(figure, norm, way, side, { seed, form }).fits;
  return turned.find(fits) ?? NEAREST_ORDER[list[0]].concat(WAY_NAMES).find((way) => !BY_NAME.has(way) && fits(way)) ?? null;
}

/**
 * Seats several people for one occasion, neighbours differently. `people` is `{ name: { figure, seat, placeIndex?, table?, way?, side? } }`
 * in the order they sit; returns `{ name: plan }`.
 */
export function seatRoom(people, { occasion = 'waiting', seed = 0 } = {}) {
  const plans = {}, taken = new Map(), rests = [];
  let last = null;
  Object.entries(people).forEach(([name, { figure, ...rest }], i) => {
    const own = `${seed}/${name}`, side = rest.side ?? (hashSeed(own) + i & 1 ? 'left' : 'right');
    const way = rest.way ?? wayForOccasion(figure, normalizeSeat(figure, rest.seat, rest), occasion, { seed: own, side, taken, not: last });
    // What the neighbour does with the hands counts most, then what others in the room do.
    plans[name] = planSitting(figure, { ...rest, way, side, seed: own, avoidHands: [...rests, ...rests.slice(-1), ...rests.slice(-1)] });
    if (plans[name].handRest) rests.push(plans[name].handRest);
    taken.set(way, (taken.get(way) || 0) + 1);
    last = way;
  });
  return plans;
}

// ── Public Planner (`planSitting`) ───────────────────────────────────────────

function doesForWay(wayName) {
  const list = ['shift_weight', 'adjust_collar'];
  if (wayName === 'feet_down' || wayName === 'one_forward') list.push('stretch_legs');
  if (SITTING_WAYS[wayName]?.crossed) list.push('rub_knee', 'tap_knee');
  return Object.freeze(list);
}

export function planSitting(figure, { seat = null, way = null, occasion = null, side = null, seed = 0, form = null, hands = null, avoidHands = [], table = null, placeIndex = 0, activity = null } = {}) {
  if (!figure?.root || !Array.isArray(figure.legs)) throw new TypeError('planSitting: expected a figure from createFigure()');
  if (side != null && !SIDES.includes(side)) throw new RangeError(`planSitting: side must be 'right' or 'left' (got "${side}")`);
  const norm = normalizeSeat(figure, seat, { placeIndex, table });
  const want = { seed, form }, first = side ?? 'right';
  const chosenWay = way ?? (occasion ? wayForOccasion(figure, norm, occasion, { ...want, side: first }) : null) ?? 'feet_down';
  if (!Object.hasOwn(SITTING_WAYS, chosenWay)) throw new RangeError(`planSitting: unknown way "${chosenWay}"`);

  let check = checkWaySide(figure, norm, chosenWay, first, want), lead = first;
  if (!check.fits && !side) {
    const other = checkWaySide(figure, norm, chosenWay, 'left', want);
    if (other.fits) { check = other; lead = 'left'; }
  }
  if (!check.fits) {
    const nearest = NEAREST_ORDER[chosenWay].find((w) => checkWaySide(figure, norm, w, first, { seed }).fits) || null;
    throw new RangeError(`planSitting("${chosenWay}", "${lead}"): ${check.why}${nearest ? ` Nearest way that fits: ${nearest}.` : ''}`);
  }

  if (hands && !HAND_RESTS.includes(hands)) throw new RangeError(`planSitting: unknown rest of the hands "${hands}" (${HAND_RESTS.join(', ')})`);
  const rests = min(norm.armClearL, -norm.armClearR) < 0.30 ? [] : RESTS_OF[chosenWay] || [], // between high sides the arms have places of their own
    from = hashSeed(seed) % max(1, rests.length);
  const order = hands ? [hands] : [...rests.slice(from), ...rests.slice(0, from)].sort((a, b) => avoidHands.filter((x) => x === a).length - avoidHands.filter((x) => x === b).length);
  const restOf = order.find((rest) => clearPose(figure, norm, check.solved, check.form, rest)) ?? null;
  if (hands && !restOf) throw new RangeError(`planSitting("${chosenWay}"): hands "${hands}" find no clear place.`);
  const built = clearPose(figure, norm, check.solved, check.form, restOf) ?? buildSittingPose(figure, norm, check.solved, { form: check.form });
  const base = clonePoseInto(clonePose(built.pose), built.pose), warnings = [];
  if (activity === 'writing' && (chosenWay === 'ankle_on_knee' || chosenWay === 'ankles_out' || chosenWay === 'slouched')) warnings.push(`${chosenWay} does not suit writing at a table.`);
  const hipQInv = _q0.setFromEuler(_e0.set(base.hips.pitch, base.hips.yaw, base.hips.roll, 'YXZ')).invert();
  const legsMeta = Object.freeze({
    least: check.solved.least, touchAt: check.solved.touchAt ? Object.freeze(check.solved.touchAt.slice()) : null, rest: LEG_WAYS[chosenWay].rest,
    angles: Object.freeze([Object.freeze(legAnglesOf(check.solved.legs[0], hipQInv, -1)), Object.freeze(legAnglesOf(check.solved.legs[1], hipQInv, 1))]),
    planted: Object.freeze([check.solved.legs[0].planted, check.solved.legs[1].planted]),
    supportY: Object.freeze(check.solved.legs.map((l) => (l.planted ? norm.root.y + (l.supportY || 0) * figure.dims.scale : null))),
    seat: Object.freeze({ root: Object.freeze({ ...norm.root }), top: norm.top, hipY: SITTING_WAYS[chosenWay].floor ? null : base.hips.dy, front: norm.front, floorOnly: norm.floorOnly, railY: norm.rail ? norm.root.y + norm.rail.y : null }),
  });
  return Object.freeze({
    way: chosenWay, side: lead, handRest: restOf, base,
    pose: (_t = 0, out = null) => clonePoseInto(out || clonePose(base), base),
    changes: Object.freeze([]), legs: legsMeta, hands: built.hands, does: doesForWay(chosenWay), warnings: Object.freeze(warnings),
  });
}
