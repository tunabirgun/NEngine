/**
 * NEngine Ways of Sitting Planner (`SITTING_WAYS`, `waysFor`, `planSitting`, `seatRoom`)
 *
 * Plans natural seated postures for any seat (library piece or measured step/kerb/wall/cushion/
 * floor). On a library seat the pelvis starts where this person settles (`fitSeat()`), and the back
 * touches the drawn back rest or stays upright. Hands always rest on something: thigh, knee, shin,
 * arm rest, back rest or floor. `seatRoom()` seats several people, neighbours differently.
 */

import * as T from '../core/three.js';
import { clamp, lerp, lerpAngle } from '../core/math.js';
import { distributeSpine, solve2BoneSoftIK } from '../kinematics/index.js';
import { auditBodies } from '../validation/body_gate.js';
import { measureSeatedHandGaps } from '../validation/sitting_audit.js';
import { distSegmentSegmentSq } from '../validation/geometry.js';
import { HAND_PRESETS, RIG, blendHandShape, clonePose, legJoints } from './figures.js';
import { clonePoseInto } from './pose_schema.js';
import { rootPoint } from './motions.js';
import { HAND_SOFT, rememberSeat } from './seat_fit.js';
import { readArmPosture } from './arm_posture.js';
import {
  LEG_WAYS,
  buildFootLeg,
  buildFreeLeg,
  effectiveHemOf,
  evaluateTransitionClearance,
  hasApronOf,
  hipOf,
  leanToBack,
  legAnglesOf,
  legRadiusAt,
  normalizeSeat,
  seatHipYRig,
  solveSittingLegs,
} from './sitting_legs.js';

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
const FALLBACK_RESTS = (wayName) => (wayName === 'crossed_knee' || wayName === 'forearms' ? ['folded'] : []);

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
  if (wayName === 'arm_back' && seat.backTop) {
    const backZ = Number.isFinite(seat.backFaceZ) ? seat.backFaceZ : seat.backTop.z;
    if (solved.hips.dz * s - backZ > 0.28 * s) {
      return { fits: false, why: 'Backrest is too far behind the hips to drape an arm over it in arm_back.', solved };
    }
  }
  if (wayName === 'on_a_step' && 0.5 * (solved.legs[0].knee[1] + solved.legs[1].knee[1]) <= solved.hips.dy + 0.01) return { fits: false, why: 'Knees are not above the hips on this seat.', solved };
  if (wayName === 'slouched') {
    const backDz = seat.drawn ? seat.drawn.fit.z : (Number.isFinite(seat.backFaceZ) ? seat.backFaceZ : seat.backZ) + 0.13 * s;
    if (solved.hips.dz * s - backDz < 0.075) return { fits: false, why: 'Seat is too shallow to slouch 8 cm forward while staying on the seat.', solved };
    const slLean = leanToBack(figure, seat, solved.hips.dx * s, solved.hips.dz * s, solved.hips.dy * s, 40 * RAD);
    if (slLean == null || Number.isNaN(slLean) || slLean < 10 * RAD) return { fits: false, why: 'Backrest cannot be reached while slouched forward on this seat.', solved };
  }
  const restPool = [null, ...(RESTS_OF[wayName] || []), ...FALLBACK_RESTS(wayName)];
  let clearOk = restPool.some((rest) => clearPose(figure, seat, solved, solveOpts.form || null, rest));
  if (!clearOk && wayName === 'on_a_step' && !opts.form) {
    for (const f of STEP_FORMS) {
      if (f === solveOpts.form) continue;
      const altOpts = stepSolveOverrides(f), alt = solveSittingLegs(figure, wayName, side, seat, altOpts);
      if (alt.ok && 0.5 * (alt.legs[0].knee[1] + alt.legs[1].knee[1]) > alt.hips.dy + 0.01 && restPool.some((rest) => clearPose(figure, seat, alt, altOpts.form || null, rest))) {
        solveOpts = altOpts; solved = alt; clearOk = true; break;
      }
    }
  }
  if (!clearOk) return { fits: false, why: `Arms, legs or coat find no clear place on this seat in ${wayName}.`, solved };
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
    // Gravity-settle resting hands cleanly onto the drawn thigh, knee, ankle, backrest, cloth lap, armrest, or lower hand
    // ONLY when a hand's measured support gap exceeds 4 mm (skips zero-float poses cleanly for speed).
    const maxGap = 0.0046 * figure.dims.scale;
    let initGaps = null;
    if (report.ok) {
      figure.applyPose(pose);
      figure.root.updateMatrixWorld(true);
      initGaps = measureSeatedHandGaps(figure, seat, solved.wayName, solved.side, pose, maxGap);
      const gapTrig = (solved.wayName === 'cross_legged' ? 0.003 : 0.004) * figure.dims.scale;
      const needSettle = (i) => {
        const on = built.hands[i].on || '';
        return initGaps[i] > (on === 'crossed_knee' ? 0.002 * figure.dims.scale : gapTrig);
      };
      if (needSettle(0) || needSettle(1)) {
        const handTight = { default: 0.0004, upperarmTrunk: 0.0015 };
        const lowerFirst = pose.hands[0].pos[1] <= pose.hands[1].pos[1] ? [0, 1] : [1, 0];
        let anyDropped = false;
        for (const i of lowerFirst) {
          const on = built.hands[i].on || '';
          if (!/^(thigh|lap|crossed_knee|crossed_thigh|knee|ankle|shin|hand|armrest|backrest|floor|between|forearm_on_thigh|raised_knee)$/.test(on)) continue;
          if (!(anyDropped && on === 'hand') && !needSettle(i)) continue;
          const handRe = i ? /^(hand|palm|thumb|index|middle|ring|little)L$/ : /^(hand|palm|thumb|index|middle|ring|little)R$/;
          const upperRe = i ? /^upperarmL$/ : /^upperarmR$/;
          const arFloorY = on === 'armrest' && seat.armRests?.[i]
            ? (seat.root.y || 0) + (seat.armRests[i].topAt ? (seat.armRests[i].topAt(placeLocalOf(seat.root, pose.hands[i].pos)[2]) ?? seat.armRests[i].y) : seat.armRests[i].y) + 0.016 * figure.dims.scale
            : (on === 'backrest' && seat.backTop ? (seat.root.y || 0) + seat.backTop.y + 0.008 * figure.dims.scale : -Infinity);
          let dropped = 0;
          const deepSettle = /^(crossed_knee|between|forearm_on_thigh|raised_knee|ankle|shin|hand|backrest)$/.test(on);
          const maxDrop = (/^(between|forearm_on_thigh|raised_knee)$/.test(on) ? 0.11 : deepSettle ? 0.072 : 0.036) * figure.dims.scale;
          const steps = /^(between|forearm_on_thigh|raised_knee)$/.test(on) ? [0.024, 0.012, 0.006, 0.003, 0.0015] : deepSettle ? [0.018, 0.009, 0.004, 0.002] : [0.012, 0.006, 0.003, 0.0015];
          const swStep = figure.standingSwivel > -0.5 ? 0.12 : -0.12;
          for (const step of steps) {
            const d = step * figure.dims.scale;
            while (dropped + d <= maxDrop && pose.hands[i].pos[1] - d >= arFloorY) {
              const prevSw = pose.hands[i].swivel;
              pose.hands[i].pos[1] -= d;
              // Single fast check with handTight first: if handTight passes, default passes automatically.
              const tryTight = look(handTight);
              let ownOk = tryTight.ok;
              if (!ownOk && !tryTight.violations.some((v) => handRe.test(v.partA || '') || handRe.test(v.partB || ''))) {
                let defRep = look();
                if (!defRep.ok && defRep.violations.every((v) => upperRe.test(v.partA || '') || upperRe.test(v.partB || ''))) {
                  pose.hands[i].swivel = prevSw + swStep;
                  const swRep = look();
                  if (swRep.ok && (!rest || readArmPosture(figure, i).abduction <= 22.5)) defRep = swRep;
                  else pose.hands[i].swivel = prevSw;
                }
                ownOk = defRep.ok;
              }
              if (ownOk) { dropped += d; anyDropped = true; }
              else { pose.hands[i].pos[1] += d; pose.hands[i].swivel = prevSw; break; }
            }
          }
          if (dropped > 0) { figure.applyPose(pose); figure.root.updateMatrixWorld(true); }
        }
        if (anyDropped) initGaps = null;
      }
    }
    // The upper hand still lies on the other hand or its wrist, the lower one on a thigh, and no elbow stands out.
    const legs = [legJoints(figure, pose, 0), legJoints(figure, pose, 1)];
    const off = (h, i) => /lap|thigh/.test(h.on) && min(...legs.map((l) => sqrt(distSegmentSegmentSq(...pose.hands[i].pos, ...pose.hands[i].pos, ...l.hip, ...l.knee)))) > 0.155 * figure.dims.scale
      && toCloth(figure, pose.hands[i].pos) > 0.09 * figure.dims.scale; // a coat's lap spans above the gap of the thighs
    const up = rest ? built.hands.findIndex((h) => h.on === 'hand') : -1, p = pose.hands[max(0, up)].pos;
    const apart = (up >= 0 && sqrt(distSegmentSegmentSq(...p, ...p, ...figure.state.hands[1 - up].elbow.toArray(), ...pose.hands[1 - up].pos)) > 0.135 * figure.dims.scale) || (rest && [0, 1].some((i) => off(built.hands[i], i) || readArmPosture(figure, i).abduction > 23));
    // Without a rest, an arm that was moved must still lie on the cloth or flush on an armrest with its elbow in.
    const most = solved.wayName === 'arm_back' ? 90 : /cross_legged|ankle_on_knee/.test(solved.wayName) || form === 'arms_round_knees' ? 35 : 25;
    const arFloat = (h, i) => {
      if (h.on !== 'armrest') return false;
      const ar = seat.armRests?.[i];
      if (!ar) return true;
      const sc = figure.dims.scale, hemF = effectiveHemOf(figure);
      const sleevePad = (hemF < -0.30 ? 0.014 : hemF < -0.15 ? 0.011 : 0.005) * sc;
      const palmLoc = placeLocalOf(seat.root, pose.hands[i].pos);
      const wristLoc = placeLocalOf(seat.root, figure.state.hands[i].wrist.toArray());
      const elbowLoc = placeLocalOf(seat.root, figure.state.hands[i].elbow.toArray());
      const halfArm = max(0.095 * sc, (ar.width || 0.05) * 1.1 + 0.06 * sc);
      let bestGap = Infinity;
      const pTop = ar.topAt ? ar.topAt(palmLoc[2]) : ar.y;
      if (pTop != null && abs(palmLoc[0] - (ar.xAt ? ar.xAt(palmLoc[2]) : ar.x)) <= halfArm) {
        bestGap = min(bestGap, (palmLoc[1] - 0.022 * sc) - pTop);
      }
      for (const frac of [0.10, 0.35, 0.65, 1.0]) {
        const fx = lerp(elbowLoc[0], wristLoc[0], frac);
        const fy = lerp(elbowLoc[1], wristLoc[1], frac);
        const fz = lerp(elbowLoc[2], wristLoc[2], frac);
        const fTop = ar.topAt ? ar.topAt(fz) : ar.y;
        if (fTop != null && abs(fx - (ar.xAt ? ar.xAt(fz) : ar.x)) <= halfArm) {
          const rad = lerp(0.052, 0.038, frac) * sc + sleevePad;
          bestGap = min(bestGap, (fy - rad) - fTop);
        }
      }
      return bestGap > 0.006 * sc;
    };
    if (!rest) for (const i of [0, 1]) {
      const onHighArm = built.hands[i].on === 'armrest' && seat.armRests?.[i] && seat.armRests[i].y > pose.hips.dy + 0.10 * figure.dims.scale;
      const sideMost = onHighArm ? max(most, 46) : most;
      let abd = readArmPosture(figure, i).abduction;
      // Articulated shoulders shift slightly inward relative to `predictArm()`, so a high-armrest swivel can land
      // a degree over 46.5 deg; tuck it slightly inward while staying clear before discarding the armrest pose.
      if (onHighArm && report.ok && abd > 46.5) {
        const swIn = figure.standingSwivel > -0.5 ? -0.06 : 0.06;
        for (let step = 0; step < 3 && abd > 45.5; step++) {
          const prevSw = pose.hands[i].swivel;
          pose.hands[i].swivel = prevSw + swIn;
          if (look().ok) { abd = readArmPosture(figure, i).abduction; initGaps = null; }
          else { pose.hands[i].swivel = prevSw; figure.applyPose(pose); figure.root.updateMatrixWorld(true); break; }
        }
      }
      far ||= abd > (solved.wayName === 'arm_back' ? 90 : 46.5) || (moved[i] > 0 && (abd > sideMost || off(built.hands[i], i)));
    }
    let ok = report.ok && !apart && !(far && !rest) && built.lifted <= 0.06 * figure.dims.scale;
    if (ok) {
      const gaps = initGaps || (() => { figure.applyPose(pose); figure.root.updateMatrixWorld(true); return measureSeatedHandGaps(figure, seat, solved.wayName, solved.side, pose, maxGap); })();
      if (gaps[0] > maxGap || gaps[1] > maxGap) ok = false;
    }
    figure.applyPose(before);
    figure.root.updateMatrixWorld(true);
    for (const o of hidden) o.visible = false;
    asked.set(rest, ok ? built : null);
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
      const ar = seat.armRests?.[i];
      const risesAboveArm = ar ? sol.maxY > ar.y + 0.035 : false;
      const isOwnArmSolid = sp.on === 'armrest' && ar && (i ? sol.minX > 0.06 : sol.maxX < -0.06) && sol.maxY > seat.top + 0.05 && (!risesAboveArm || (sol.maxZ > (ar.zMin ?? -Infinity) && sol.minZ < (ar.zMax ?? Infinity)));
      if (isOwnArmSolid && ar.topAt) {
        // Test against the sampled curved armrest top where sampled; outside the armrest span
        // (e.g. a rising wrap/backrest behind `zMin`), fall back to the solid box so elbows cannot clip it.
        for (const [a, b, rad, t0] of [[arm.shoulder, arm.elbow, uR + 0.010 * s, 0.28], [arm.elbow, arm.wrist, fR + 0.012 * s, 0.12], [arm.wrist, arm.tip, 0.014 * s, 0]]) {
          for (let k = 0; k <= 3; k++) {
            const t = lerp(t0, 1, k / 3), px = lerp(a[0], b[0], t), py = lerp(a[1], b[1], t), pz = lerp(a[2], b[2], t);
            const surf = ar.topAt(pz);
            if (surf != null) {
              if (abs(px - ar.xAt(pz)) < (ar.width || 0.05) + 0.045 * s) note((py - rad) - surf, 3.0);
            } else if (risesAboveArm) {
              const dx = px < sol.minX ? sol.minX - px : px > sol.maxX ? px - sol.maxX : 0;
              const dy = py < sol.minY ? sol.minY - py : py > sol.maxY ? py - sol.maxY : 0;
              const dz = pz < sol.minZ ? sol.minZ - pz : pz > sol.maxZ ? pz - sol.maxZ : 0;
              note((dx || dy || dz) ? hypot(dx, dy, dz) - rad : -min(px - sol.minX, sol.maxX - px, py - sol.minY, sol.maxY - py, pz - sol.minZ, sol.maxZ - pz) - rad, 2.8);
            }
          }
        }
        continue;
      }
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
    const spMaxAbd = sp.on === 'armrest' && (sp.armY ?? 0) > hy + 0.10 * s ? max(maxAbdDeg, 45) : maxAbdDeg;
    if (abdDeg > spMaxAbd) pen += 80 * ((abdDeg - spMaxAbd) * 0.01) ** 2;
    if (outX < -0.025 * s) pen += 16 * (-outX - 0.025 * s) ** 2;
    const elHigh = max(0, arm.elbow[1] - (arm.shoulder[1] - 0.07 * s));
    return { score: -pen * 800 - (sp.cost || 0) * 0.03 - elHigh * 1.4 - (sp.free ? max(0, abdDeg - 5) * 0.04 : abdDeg * 0.0028) - max(0, (arm.shoulder[2] - 0.11 * s) - arm.elbow[2]) * 0.08, worst, abdDeg, spMaxAbd, arm, sp, sw };
  };

  let best = null;
  for (let si = 0; si < spots.length; si++) {
    const sp = spots[si], list = sp.free && sp.swivel != null ? [relaxed ? sp.swivel : -0.8] : sp.swivel != null ? [sp.swivel, ...swList] : sp.free ? (relaxed ? [0.36, 0.24, 0.12, 0.0] : [-0.52, -0.74, -0.96]) : swList; // `clearPose()` opens the elbow as far as it must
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
    const kzOff = rest === 'knee' ? z : -0.016 * s;
    out[a] = spot(sa, kx + sa * 0.038, K[2] + kzOff, 0.026, 0.80, 0.16, HAND_PRESETS.relaxed, 'crossed_knee');
    out[b] = spot(sb, kx + sb * 0.020, K[2] + kzOff - 0.016 * s, 0.072, 0.95, 0.10, HAND_SOFT, 'hand');
    if (rest === 'between') for (const [i, sd, px, y, dz, yaw, pitch] of [[a, sa, 0.034, 0.082, 0.150, 0.62, 0.52], [b, sb, 0.022, 0.116, 0.138, 0.80, 0.44]]) {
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
  const armRestSpot = (i, fracZ = 0.88, cost = 0.15, useInset = true, lift = 0.025, swivel = null) => {
    const ar = seat.armRests[i];
    if (!ar || ar.y > pose.hips.dy + 0.34 * s || abs(ar.x - pose.hips.dx) > 0.44 * s) return null;
    const sd = i ? 1 : -1;
    const zMin = ar.zMin ?? (ar.z - (ar.depth || 0.24) * 0.45);
    const zMax = ar.zMax ?? (ar.z + (ar.depth || 0.24) * 0.45);
    const zSpan = max(0.04, zMax - zMin);
    const zTarget = clamp(zMin + zSpan * fracZ, zMin + 0.012, zMax - 0.006);
    const surfY = ar.topAt ? ar.topAt(zTarget) : ar.y;
    if (surfY == null || surfY > pose.hips.dy + 0.34 * s) return null;
    const surfX = ar.xAt ? ar.xAt(zTarget) : ar.x;
    const slope = ar.slopeAt ? ar.slopeAt(zTarget) : 0;
    const inset = useInset ? clamp(abs(surfX - pose.hips.dx) - 0.27 * s, 0, min(0.030 * s, (ar.width || 0.05) * 0.42)) : 0;
    // Follow the sampled armrest top curve directly (palm & forearm underside flush on the wood/upholstery, gap <= 4 mm).
    const sp = {
      pt: [surfX - sd * inset, surfY + lift * s, zTarget],
      pitch: clamp(-slope + 0.06, -0.24, 0.32),
      localYaw: -sd * 0.06,
      on: 'armrest',
      armY: surfY,
      cost: cost + abs(fracZ - 0.88) * 0.25,
      shape: HAND_KNEE,
    };
    if (swivel != null) sp.swivel = swivel;
    return sp;
  };
  const armRestFallbacks = (i, baseCost = 0.12) => [
    armRestSpot(i, 0.92, baseCost, false, 0.024, 0.48),
    armRestSpot(i, 0.92, baseCost + 0.02, false, 0.026, 0.65),
    armRestSpot(i, 0.86, baseCost + 0.04, false, 0.028, 0.45),
    armRestSpot(i, 0.86, baseCost + 0.06, false, 0.032, 0.62),
    armRestSpot(i, 0.78, baseCost + 0.08, false, 0.032, 0.42),
  ].filter(Boolean);
  const thighMenu = (i, baseAlong) => {
    const spots = [], narrowArm = (i ? seat.armClearL : -seat.armClearR) < 0.30;
    const ar = armRestSpot(i, 0.88, narrowArm ? 0.02 : 0.15, true, 0.030), arHi = armRestFallbacks(i, narrowArm ? 0 : 0.18);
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
        { pt: [K[0] + sd * (0.035 + bExtra) * s, K[1] + 0.024 * s, K[2] + (0.11 + bExtra) * s], pitch: 0.24, localYaw: -sd * 0.38, swivel: -0.04, on: 'shin', cost: 0, shape: HAND_HANG },
        { pt: [K[0] + sd * (0.045 + bExtra) * s, K[1] + 0.030 * s, K[2] + (0.13 + bExtra) * s], pitch: 0.20, localYaw: -sd * 0.28, swivel: 0.08, on: 'shin', cost: 0.15, shape: HAND_HANG },
        onKneeEdge(i, sd * (0.025 + bExtra), 0.018, 0.025, 0.12, -sd * 0.16, 'knee', 0.30),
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
        onKneeEdge(i, sd * 0.004, 0.016, -0.002, 0.16, yawK, 'knee', apron ? 0.38 : 0.16),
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
    for (const z of rest === 'knee' ? [-0.016, 0.016] : rest === 'between' ? [0.5 * (legsM[0].knee[2] + legsM[1].knee[2]) / s - pose.hips.dz / s] : [0.19, 0.22, 0.25, 0.28, 0.31, 0.34]) {
      const restPad = rest === 'knee' ? (hem < -0.30 ? 0.010 : 0) : (hem < -0.30 ? 0.018 : hem < -0.15 ? 0.016 : 0);
      const pair = restSpots(rest, { a, z: rest === 'knee' ? z * s : pose.hips.dz + z * s, top, s, legsM, pad: restPad });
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
export function seatRoom(people, { occasion = 'waiting', seed = 0, duration = 0, loop = false, dwell = null, busy = null, speaking = null, holding = null, weightShifts = null } = {}) {
  const plans = {}, taken = new Map(), rests = [];
  let last = null;
  const entries = Object.entries(people);
  entries.forEach(([name, { figure, ...rest }], i) => {
    const own = `${seed}/${name}`, side = rest.side ?? (hashSeed(own) + i & 1 ? 'left' : 'right');
    const way = rest.way ?? wayForOccasion(figure, normalizeSeat(figure, rest.seat, rest), occasion, { seed: own, side, taken, not: last });
    // Stagger shift start slots across the room so neighbours move asynchronously rather than in lockstep.
    const staggerSlot = entries.length > 1 ? ((i * 2 + (i >= Math.ceil(entries.length / 2) ? 1 : 0)) % entries.length) / entries.length : 0;
    // What the neighbour does with the hands counts most, then what others in the room do.
    plans[name] = planSitting(figure, {
      duration, loop, dwell, busy, speaking, holding, weightShifts,
      ...rest,
      occasion: rest.occasion ?? occasion,
      way, side, seed: own,
      stagger: rest.stagger ?? staggerSlot,
      feetDownSide: i % 2 === 0 ? 'right' : 'left',
      avoidHands: [...rests, ...rests.slice(-1), ...rests.slice(-1)],
    });
    if (plans[name].handRest) rests.push(plans[name].handRest);
    taken.set(way, (taken.get(way) || 0) + 1);
    last = way;
  });
  return plans;
}

// ── Living Seated Posture Changes, Weight Shifts & Uncrossing ────────────────

/** Natural unhurried timing defaults (seconds) for seated posture shifts. */
export const SITTING_CHANGE_TIMING = Object.freeze({
  cross: 1.30,
  uncross: 1.20,
  shift: 1.25,
  hands: 1.20,
  minSwitchPause: 0.25,
  minChange: 1.2,
});

const _tq0 = new T.Quaternion(), _tq1 = new T.Quaternion(), _tq2 = new T.Quaternion(), _tq3 = new T.Quaternion();
const _te0 = new T.Euler(0, 0, 0, 'YXZ');
const _upAxis = new T.Vector3(0, 1, 0);
const _tv0 = new T.Vector3(), _tv1 = new T.Vector3();

/** Quintic C2 smootherstep (zero 1st and 2nd derivatives at 0 and 1). */
const s5 = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * x * (10 + x * (-15 + 6 * x)));
const win5 = (u, a, b) => (b <= a ? (u >= a ? 1 : 0) : s5((u - a) / (b - a)));
function bell5(u, a, peak, b) {
  if (u <= a || u >= b) return 0;
  return u <= peak ? s5((u - a) / max(1e-6, peak - a)) : 1 - s5((u - peak) / max(1e-6, b - peak));
}

function aliasWayName(name, figure, norm, side, opts) {
  if (name !== 'crossed_ankle') return name;
  if (norm.open && checkWaySide(figure, norm, 'ankles_under', side, opts).fits) return 'ankles_under';
  return 'ankles_out';
}

function makeLegsMeta(figure, norm, wayName, solved, base) {
  const hipQInv = _q0.setFromEuler(_e0.set(base.hips.pitch, base.hips.yaw, base.hips.roll, 'YXZ')).invert();
  return Object.freeze({
    least: solved.least,
    touchAt: solved.touchAt ? Object.freeze(solved.touchAt.slice()) : null,
    rest: LEG_WAYS[wayName].rest,
    angles: Object.freeze([Object.freeze(legAnglesOf(solved.legs[0], hipQInv, -1)), Object.freeze(legAnglesOf(solved.legs[1], hipQInv, 1))]),
    planted: Object.freeze([solved.legs[0].planted, solved.legs[1].planted]),
    supportY: Object.freeze(solved.legs.map((l) => (l.planted ? norm.root.y + (l.supportY || 0) * figure.dims.scale : null))),
    seat: Object.freeze({
      root: Object.freeze({ ...norm.root }),
      top: norm.top,
      hipY: SITTING_WAYS[wayName].floor ? null : base.hips.dy,
      front: norm.front,
      floorOnly: norm.floorOnly,
      railY: norm.rail ? norm.root.y + norm.rail.y : null,
      armRests: norm.armRests ? Object.freeze(norm.armRests.slice()) : Object.freeze([null, null]),
      backTop: norm.backTop ? Object.freeze({ ...norm.backTop }) : null,
      piece: norm.piece || null,
    }),
  });
}

function buildState(figure, norm, wayName, side, { seed = 0, form = null, hands = null, avoidHands = [] } = {}) {
  const resolvedWay = aliasWayName(wayName, figure, norm, side, { seed, form });
  if (!Object.hasOwn(SITTING_WAYS, resolvedWay)) return null;
  const check = checkWaySide(figure, norm, resolvedWay, side, { seed, form });
  if (!check.fits) return null;
  if (hands && !HAND_RESTS.includes(hands)) return null;
  const narrowSides = min(norm.armClearL, -norm.armClearR) < 0.30;
  const allRests = RESTS_OF[resolvedWay] || [];
  const from = hashSeed(seed) % max(1, allRests.length);
  const rotatedRests = [...allRests.slice(from), ...allRests.slice(0, from)].sort((a, b) => avoidHands.filter((x) => x === a).length - avoidHands.filter((x) => x === b).length);
  const order = hands ? [hands] : (narrowSides ? [null, ...rotatedRests, ...FALLBACK_RESTS(resolvedWay)] : [...rotatedRests, null, ...FALLBACK_RESTS(resolvedWay)]);
  let restOf = null, built = null;
  for (const rCand of order) {
    const res = clearPose(figure, norm, check.solved, check.form, rCand);
    if (res) { restOf = rCand; built = res; break; }
  }
  if (hands && !built) return null;
  built ??= buildSittingPose(figure, norm, check.solved, { form: check.form });
  const pose = clonePoseInto(clonePose(built.pose), built.pose);
  const legsMeta = makeLegsMeta(figure, norm, resolvedWay, check.solved, pose);
  return {
    way: resolvedWay,
    side,
    handRest: restOf,
    form: check.form || null,
    solved: check.solved,
    pose,
    hands: built.hands,
    legs: legsMeta,
  };
}

function normalizeBusyWindows({ busy = null, speaking = null, holding = null, activity = null } = {}) {
  const raw = [];
  const pushList = (src) => {
    if (!src) return;
    if (src === true) { raw.push([0, Infinity]); return; }
    if (typeof src === 'string') {
      if (/glass|drink|cup|mug|tea|coffee|wine|full|liquid|speak|talk/i.test(src)) raw.push([0, Infinity]);
      return;
    }
    if (Array.isArray(src)) {
      if (src.length === 2 && typeof src[0] === 'number' && typeof src[1] === 'number') {
        if (src[1] > src[0]) raw.push([src[0], src[1]]);
        return;
      }
      for (const item of src) {
        if (Array.isArray(item) && item.length >= 2) {
          const a = Number(item[0]), b = Number(item[1]);
          if (Number.isFinite(a) && b > a) raw.push([a, b]);
        } else if (item && typeof item === 'object') {
          const a = Number(item.start ?? item.from ?? item.at ?? 0);
          const b = Number(item.end ?? item.to ?? (item.take != null ? a + item.take : NaN));
          if (Number.isFinite(a) && b > a) raw.push([a, b]);
        }
      }
      return;
    }
    if (typeof src === 'object') {
      if (src.full || src.active || src.all) raw.push([0, Infinity]);
      if (src.windows) pushList(src.windows);
      if (src.start != null || src.from != null) pushList([src]);
    }
  };
  pushList(busy);
  pushList(speaking);
  pushList(holding);
  if (typeof activity === 'string' && /speak|talk|drink|full_glass|holding_glass|holding_drink/i.test(activity)) {
    raw.push([0, Infinity]);
  }
  if (!raw.length) return Object.freeze([]);
  raw.sort((a, b) => a[0] - b[0]);
  const merged = [raw[0].slice()];
  for (let i = 1; i < raw.length; i++) {
    const prev = merged[merged.length - 1];
    if (raw[i][0] <= prev[1] + 1e-6) prev[1] = max(prev[1], raw[i][1]);
    else merged.push(raw[i].slice());
  }
  return Object.freeze(merged.map((w) => Object.freeze(w)));
}

function overlapsBusy(t0, t1, windows, pad = 0.12) {
  for (let i = 0; i < windows.length; i++) {
    if (t0 - pad < windows[i][1] && t1 + pad > windows[i][0]) return windows[i];
  }
  return null;
}

const isCrossedWay = (w) => Boolean(SITTING_WAYS[w]?.crossed);
const involvesLegCross = (wayA, wayB) => isCrossedWay(wayA) || isCrossedWay(wayB);

function defaultDurationFor(wayA, sideA, wayB, sideB) {
  if (wayA === wayB && sideA === sideB) return SITTING_CHANGE_TIMING.hands;
  if (!isCrossedWay(wayA) && isCrossedWay(wayB)) return SITTING_CHANGE_TIMING.cross;
  if (isCrossedWay(wayA) && !isCrossedWay(wayB)) return SITTING_CHANGE_TIMING.uncross;
  return SITTING_CHANGE_TIMING.shift;
}

function defaultChangeKind(wayA, sideA, wayB, sideB) {
  if (wayA === wayB && sideA === sideB) return 'hands';
  if (!isCrossedWay(wayA) && isCrossedWay(wayB)) return 'cross';
  if (isCrossedWay(wayA) && !isCrossedWay(wayB)) return 'uncross';
  return 'shift';
}

function placeLocalOf(r, pt) {
  const dx = pt[0] - r.x, dy = pt[1] - (r.y || 0), dz = pt[2] - r.z, cs = cos(r.yaw || 0), sn = sin(r.yaw || 0);
  return [dx * cs - dz * sn, dy, dx * sn + dz * cs];
}

function evalRigHipsAt(figure, norm, seg, u) {
  const s = figure.dims.scale, invS = 1 / s;
  const pA = seg.stateA.pose.hips, pB = seg.stateB.pose.hips;
  const hAdx = (pA.dx || 0) * invS, hAdy = (pA.dy || 0) * invS, hAdz = (pA.dz || 0) * invS;
  const hBdx = (pB.dx || 0) * invS, hBdy = (pB.dy || 0) * invS, hBdz = (pB.dz || 0) * invS;
  const wp = win5(u, 0.14, 0.86);
  let dx = lerp(hAdx, hBdx, wp);
  const dz = lerp(hAdz, hBdz, wp);
  let roll = lerp(pA.roll || 0, pB.roll || 0, wp);
  const pitch = lerp(pA.pitch || 0, pB.pitch || 0, wp);
  const yaw = lerpAngle(pA.yaw || 0, pB.yaw || 0, wp);

  // Subtle counterweight lean toward the stance hip while the active leg lifts.
  if (seg.activeIdx >= 0) {
    const activeSign = seg.activeIdx ? 1 : -1;
    const cw = bell5(u, 0.08, 0.44, 0.90);
    dx -= activeSign * 0.007 * cw;
    roll += activeSign * 0.016 * cw;
  }

  let dy = lerp(hAdy, hBdy, wp);
  if (!norm.floorOnly && !SITTING_WAYS[seg.stateA.way].floor && !SITTING_WAYS[seg.stateB.way].floor) {
    const rollLift = min(0.0052, abs(sin(roll)) * RIG.hipX * 0.72);
    const baseY = seatHipYRig(figure, norm, dz);
    const extraA = clamp(hAdy - seatHipYRig(figure, norm, hAdz), 0, 0.0056);
    const extraB = clamp(hBdy - seatHipYRig(figure, norm, hBdz), 0, 0.0056);
    const liftBump = seg.activeIdx >= 0 ? 0.0032 * bell5(u, 0.12, 0.48, 0.88) : 0;
    dy = baseY + clamp(max(lerp(extraA, extraB, wp), rollLift) + liftBump, 0, 0.0056);
  }
  const maxDz = (!norm.floorOnly && !SITTING_WAYS[seg.stateA.way].floor && !SITTING_WAYS[seg.stateB.way].floor)
    ? (norm.front - 0.054) * invS : 0.4;
  return { dx, dy, dz: min(dz, maxDz), pitch, yaw, roll };
}

function evalPlantedShiftLeg(hip, side, legA, legB, u, t0, t1, liftH, arcOpts = null) {
  const pA = legA.pos, pB = legB.pos;
  const w = win5(u, t0, t1);
  const wx = arcOpts?.xRange ? win5(u, lerp(t0, t1, arcOpts.xRange[0]), lerp(t0, t1, arcOpts.xRange[1])) : w;
  const wz = arcOpts?.zRange ? win5(u, lerp(t0, t1, arcOpts.zRange[0]), lerp(t0, t1, arcOpts.zRange[1])) : w;
  const bump = bell5(u, t0, 0.5 * (t0 + t1), t1);
  const x = lerp(pA[0], pB[0], wx) + (arcOpts?.arcX || 0) * bump;
  const y0 = lerp(pA[1], pB[1], w), z = lerp(pA[2], pB[2], wz) + (arcOpts?.arcZ || 0) * bump;
  const basePitch = lerp(legA.pitch, legB.pitch, w);
  // Keep forefoot level with the ground via toeBend as the heel lifts/lowers so steep toe-ball poses
  // (e.g. ankles_under +32 deg) never dip the rigid shoe tip below y = 0.
  const airPitch = liftH > 1e-4 ? basePitch * (1 - 0.82 * bump) : basePitch;
  const lift = liftH > 1e-4 ? liftH * bump : 0;
  const yawDeg = lerpAngle(legA.yaw, legB.yaw, w) / RAD;
  const kneeA = legA.kneeDeg ?? (atan2(side * legA.ref[0], legA.ref[2]) / RAD);
  const kneeB = legB.kneeDeg ?? (atan2(side * legB.ref[0], legB.ref[2]) / RAD);
  const kneeDeg = lerp(kneeA, kneeB, w);
  const leg = buildFootLeg(hip, side, { x, y: y0 + lift, z, yaw: yawDeg, lift: airPitch / RAD, knee: kneeDeg });
  if (lift > 0.0006) {
    leg.planted = false;
    // Maintain toeBend >= airPitch near the ground so the forefoot stays strictly above y = 0.
    leg.toeBend = airPitch > 0 ? airPitch : 0;
  } else {
    leg.planted = true;
    leg.supportY = y0;
    leg.onRail = Boolean(w < 0.5 ? legA.onRail : legB.onRail);
  }
  return leg;
}

function evalRigLegsAt(figure, norm, seg, hips, u) {
  const { legPlan, stateA, stateB } = seg;
  const legsA = stateA.solved.legs, legsB = stateB.solved.legs;
  const out = [null, null];

  if (legPlan.mode === 'cross' || legPlan.mode === 'uncross') {
    const act = legPlan.activeIdx, st = 1 - act;
    const actSign = act ? 1 : -1, stSign = st ? 1 : -1;
    const isCross = legPlan.mode === 'cross';

    // 1) Stance leg: anchors early on knee-crossing, relaxes late on uncrossing;
    // when stretching far forward into/out of `ankles_out`, synchronize with pelvis slide (`hips.dz`)
    // so the stretched thigh never presses down into a deep sofa cushion edge.
    const stHip = hipOf(hips, stSign);
    if (legsA[st].planted && legsB[st].planted) {
      const stretchFwd = abs(legsB[st].pos[2] - legsA[st].pos[2]) > 0.10;
      const [st0, st1] = stretchFwd ? (isCross ? [0.14, 0.78] : [0.30, 0.86]) : (isCross ? [0.06, 0.36] : [0.56, 0.88]);
      out[st] = evalPlantedShiftLeg(stHip, stSign, legsA[st], legsB[st], u, st0, st1, legPlan.stanceLift);
    } else {
      const w = win5(u, 0.14, 0.86);
      const aA = legPlan.angA[st], aB = legPlan.angB[st];
      out[st] = buildFreeLeg(stHip, stSign, {
        out: lerp(aA.out, aB.out, w),
        up: lerp(aA.up, aB.up, w),
        bend: lerp(aA.bend, aB.bend, w),
        turn: lerp(aA.turn, aB.turn, w),
        point: 23,
      });
    }

    // 2) Active leg: lifts through the verified raised clearance key and settles with 20-25 deg droop.
    const actHip = hipOf(hips, actSign);
    const [l0, l1] = isCross ? [0.16, 0.86] : [0.14, 0.84];
    if (u <= l0 && legsA[act].planted) {
      const pA = legsA[act].pos;
      const kA = legsA[act].kneeDeg ?? (atan2(actSign * legsA[act].ref[0], legsA[act].ref[2]) / RAD);
      out[act] = buildFootLeg(actHip, actSign, { x: pA[0], y: pA[1], z: pA[2], yaw: legsA[act].yaw / RAD, lift: legsA[act].pitch / RAD, knee: kA });
      out[act].supportY = legsA[act].supportY;
    } else if (u >= l1 && legsB[act].planted) {
      const pB = legsB[act].pos;
      const kB = legsB[act].kneeDeg ?? (atan2(actSign * legsB[act].ref[0], legsB[act].ref[2]) / RAD);
      out[act] = buildFootLeg(actHip, actSign, { x: pB[0], y: pB[1], z: pB[2], yaw: legsB[act].yaw / RAD, lift: legsB[act].pitch / RAD, knee: kB });
      out[act].supportY = legsB[act].supportY;
    } else {
      const aA = legPlan.angA[act], aB = legPlan.angB[act];
      const v = clamp((u - l0) / (l1 - l0), 0, 1);
      // Crossing: lift high & adjust knee bend BEFORE sweeping horizontally, finish sweep BEFORE lowering.
      // Uncrossing: lift high FIRST, swing out while high, then lower & bend cleanly to floor.
      const wUp = isCross ? win5(v, 0.00, 0.48) : win5(v, 0.52, 1.00);
      const wOut = isCross ? win5(v, 0.22, 0.74) : win5(v, 0.24, 0.76);
      const wBend = isCross ? win5(v, 0.02, 0.70) : win5(v, 0.28, 0.96);
      const wTurn = isCross ? win5(v, 0.14, 0.80) : win5(v, 0.20, 0.86);
      const bumpPeak = isCross ? 0.48 : 0.42;
      const bump = bell5(v, 0.0, bumpPeak, 1.0);
      const outBump = bell5(v, isCross ? 0.0 : (legPlan.isAnkleWay ? 0.08 : 0.20), isCross ? 0.28 : 0.64, isCross ? 0.68 : 1.0);

      const isLongCoat = effectiveHemOf(figure) < -0.30 && !hasApronOf(figure);
      const maxUpDeg = legPlan.isAnkleWay ? min(34, max(aA.up, aB.up) + 24) : (norm.drawn?.profile.soft || isLongCoat) ? min(27, max(aA.up, aB.up) + 12) : min(34, max(aA.up, aB.up) + 18);
      const curOut = clamp(lerp(aA.out, aB.out, wOut) + legPlan.swingOut * outBump, -25, 54);
      const curUp = clamp(lerp(aA.up, aB.up, wUp) + legPlan.liftUp * bump, -38, maxUpDeg);
      const minBendDeg = isLongCoat && !legPlan.isAnkleWay ? 68 : 8;
      const curBend = clamp(lerp(aA.bend, aB.bend, wBend) + legPlan.bendBump * bump, minBendDeg, 128);
      const curTurn = clamp(lerp(aA.turn, aB.turn, wTurn), -84, 84);
      const freeLeg = buildFreeLeg(actHip, actSign, { out: curOut, up: curUp, bend: curBend, turn: curTurn, point: 23 });

      // Smooth foot orientation blending from exact start quat -> shin-aligned 23 deg droop -> exact end quat.
      // When landing onto the floor (`legsB[act].planted`), level the foot slightly earlier so toes clear the ground cleanly.
      const wIn = win5(v, 0.0, 0.24);
      const wOutQ = legsB[act].planted ? win5(v, 0.58, 0.94) : win5(v, 0.74, 1.0);
      const qStart = legPlan.qA[act];
      const qEnd = legPlan.qB[act];
      _tq0.copy(qStart).slerp(freeLeg.quat, wIn);
      _tq0.slerp(qEnd, wOutQ);
      freeLeg.quat.copy(_tq0);
      freeLeg.planted = false;
      out[act] = freeLeg;
    }
    return out;
  }

  // Non-crossed shift & ankles_under sequential foot tuck/untuck: stagger foot micro-steps cleanly.
  for (let i = 0; i < 2; i++) {
    const side = i ? 1 : -1, hip = hipOf(hips, side);
    if (legsA[i].planted && legsB[i].planted) {
      const [t0, t1] = legPlan.footTimes[i];
      out[i] = evalPlantedShiftLeg(hip, side, legsA[i], legsB[i], u, t0, t1, legPlan.footLifts[i], legPlan.footArcs?.[i] || null);
    } else {
      const w = win5(u, 0.14, 0.86);
      const aA = legPlan.angA[i], aB = legPlan.angB[i];
      const lift = 6 * bell5(u, 0.14, 0.50, 0.86);
      const freeLeg = buildFreeLeg(hip, side, {
        out: lerp(aA.out, aB.out, w),
        up: lerp(aA.up, aB.up, w) + lift,
        bend: lerp(aA.bend, aB.bend, w),
        turn: lerp(aA.turn, aB.turn, w),
        point: 23,
      });
      _tq0.copy(legPlan.qA[i]).slerp(freeLeg.quat, win5(u, 0.14, 0.34));
      _tq0.slerp(legPlan.qB[i], win5(u, 0.66, 0.86));
      freeLeg.quat.copy(_tq0);
      out[i] = freeLeg;
    }
  }
  return out;
}

function planLegTrajectory(figure, norm, stateA, stateB) {
  const legsA = stateA.solved.legs, legsB = stateB.solved.legs;
  const angA = [legAnglesOf(legsA[0], null, -1), legAnglesOf(legsA[1], null, 1)];
  const angB = [legAnglesOf(legsB[0], null, -1), legAnglesOf(legsB[1], null, 1)];
  const qA = [legsA[0].quat.clone(), legsA[1].quat.clone()];
  const qB = [legsB[0].quat.clone(), legsB[1].quat.clone()];

  const crossA = isCrossedWay(stateA.way), crossB = isCrossedWay(stateB.way);
  const isAnklesUnder = stateA.way === 'ankles_under' || stateB.way === 'ankles_under';
  if (crossA !== crossB && isAnklesUnder && legsA[0].planted && legsA[1].planted && legsB[0].planted && legsB[1].planted) {
    // Ankles under: search clean low-above-floor forward/lateral step arcs against both shins, shoes, and chair legs/rings.
    const crossedState = crossB ? stateB : stateA;
    const frontIdx = crossedState.side === 'left' ? 1 : 0;
    const rearIdx = 1 - frontIdx;
    const firstIdx = crossB ? rearIdx : frontIdx;
    const footTimes = crossB
      ? (firstIdx === 0 ? [[0.06, 0.45], [0.55, 0.94]] : [[0.55, 0.94], [0.06, 0.45]])
      : (firstIdx === 0 ? [[0.04, 0.66], [0.30, 0.94]] : [[0.30, 0.94], [0.04, 0.66]]);
    const frontSign = frontIdx ? 1 : -1;
    const rearSign = rearIdx ? 1 : -1;
    const cands = [
      { fArcZ: 0.09, rArcZ: 0.04, fArcX: 0, rArcX: rearSign * 0.060, fLift: 0.024, rLift: 0.018 },
      { fArcZ: 0.13, rArcZ: 0.05, fArcX: frontSign * 0.03, rArcX: rearSign * 0.070, fLift: 0.026, rLift: 0.020 },
      { fArcZ: 0.16, rArcZ: 0.06, fArcX: frontSign * 0.04, rArcX: rearSign * 0.080, fLift: 0.030, rLift: 0.022 },
      { fArcZ: 0.11, rArcZ: 0.04, fArcX: 0, rArcX: rearSign * 0.055, fLift: 0.034, rLift: 0.024 },
      { fArcZ: 0.18, rArcZ: 0.08, fArcX: frontSign * 0.05, rArcX: rearSign * 0.090, fLift: 0.032, rLift: 0.020 },
    ];
    const checkU = [0.14, 0.24, 0.34, 0.44, 0.58, 0.68, 0.78, 0.88];
    let bestPlan = null, bestScore = Infinity;
    for (let ci = 0; ci < cands.length; ci++) {
      const c = cands[ci];
      const footArcs = [null, null];
      const footLifts = [0, 0];
      footLifts[frontIdx] = c.fLift;
      footLifts[rearIdx] = c.rLift;
      if (crossB) {
        // feet_down -> ankles_under: low center-channel entry keeps rear shin under chair rings
        // while front foot stays forward (`z ~ 0.42`), then front foot tucks in front.
        footArcs[frontIdx] = { xRange: [0.00, 0.50], zRange: [0.46, 1.00], arcZ: c.fArcZ, arcX: c.fArcX };
        footArcs[rearIdx] = { xRange: [0.04, 0.88], zRange: [0.12, 0.96], arcZ: c.rArcZ * 0.3, arcX: c.rArcX * 0.5 };
      } else {
        // ankles_under -> feet_down/one_forward: front foot lifts cleanly & steps straight FORWARD first (`z` early, `x` late)
        // clear of the rear foot's toe, then rear foot skims low & forward-outward clear of chair rings & front foot.
        footLifts[frontIdx] = max(c.fLift, 0.048);
        footArcs[frontIdx] = { zRange: [0.00, 0.42], xRange: [0.46, 1.00], arcZ: max(c.fArcZ, 0.14), arcX: c.fArcX };
        footArcs[rearIdx] = { xRange: [0.04, 0.84], zRange: [0.06, 0.88], arcZ: c.rArcZ, arcX: c.rArcX };
      }
      const legPlan = { mode: 'shift', activeIdx: -1, angA, angB, qA, qB, footTimes, footLifts, footArcs };
      const probeSeg = { stateA, stateB, activeIdx: -1, legPlan };
      let totalCost = ci * 0.05, maxCost = 0;
      for (let ui = 0; ui < checkU.length; ui++) {
        const u = checkU[ui];
        const hips = evalRigHipsAt(figure, norm, probeSeg, u);
        const legs = evalRigLegsAt(figure, norm, probeSeg, hips, u);
        const clr = evaluateTransitionClearance(figure, legs, hips, norm);
        totalCost += clr.cost;
        if (clr.cost > maxCost) maxCost = clr.cost;
      }
      if (totalCost < bestScore) { bestScore = totalCost; bestPlan = legPlan; }
      if (maxCost < 1e-4) break;
    }
    return bestPlan;
  }
  if (crossA !== crossB) {
    const mode = crossB ? 'cross' : 'uncross';
    const crossedState = crossB ? stateB : stateA;
    const activeIdx = crossedState.side === 'left' ? 1 : 0;
    const st = 1 - activeIdx;
    const stDist = (legsA[st].planted && legsB[st].planted)
      ? hypot(legsA[st].pos[0] - legsB[st].pos[0], legsA[st].pos[2] - legsB[st].pos[2]) : 0;
    const stanceLift = stDist > 0.008 ? min(0.032, 0.012 + stDist * 0.22) : 0;

    // Candidate raised clearance keys ordered from most natural/economical to highest clearance.
    const isAnkleWay = crossedState.way === 'ankles_out' || crossedState.way === 'ankles_under';
    const isFig4 = crossedState.way === 'ankle_on_knee';
    const longCoat = effectiveHemOf(figure) < -0.30 && !hasApronOf(figure);
    const candidates = isAnkleWay
      ? (longCoat
          ? [
              { liftUp: 10, swingOut: 14, bendBump: -8 },
              { liftUp: 12, swingOut: 18, bendBump: -12 },
              { liftUp: 14, swingOut: 22, bendBump: -10 },
              { liftUp: 16, swingOut: 20, bendBump: -16 },
              { liftUp: 18, swingOut: 24, bendBump: -18 },
            ]
          : [
              { liftUp: 12, swingOut: 12, bendBump: -14 },
              { liftUp: 16, swingOut: 16, bendBump: -18 },
              { liftUp: 20, swingOut: 18, bendBump: -14 },
              { liftUp: 24, swingOut: 22, bendBump: -22 },
              { liftUp: 18, swingOut: 14, bendBump: -6 },
            ])
      : isFig4
        ? [
            { liftUp: 8, swingOut: 8, bendBump: -8 },
            { liftUp: 11, swingOut: 10, bendBump: -12 },
            { liftUp: 14, swingOut: 14, bendBump: -10 },
            { liftUp: 16, swingOut: 16, bendBump: -14 },
            { liftUp: 12, swingOut: 6, bendBump: 4 },
          ]
        : longCoat
          ? [
              { liftUp: 10, swingOut: 8, bendBump: 2 },
              { liftUp: 12, swingOut: 10, bendBump: 6 },
              { liftUp: 14, swingOut: 12, bendBump: 0 },
              { liftUp: 14, swingOut: 10, bendBump: 10 },
              { liftUp: 16, swingOut: 14, bendBump: -4 },
            ]
          : [
              { liftUp: 12, swingOut: 10, bendBump: -12 },
              { liftUp: 16, swingOut: 14, bendBump: -16 },
              { liftUp: 20, swingOut: 18, bendBump: -20 },
              { liftUp: 18, swingOut: 12, bendBump: -6 },
              { liftUp: 24, swingOut: 20, bendBump: -22 },
              { liftUp: 26, swingOut: 24, bendBump: -14 },
            ];

    const checkU = [0.22, 0.32, 0.42, 0.50, 0.58, 0.68, 0.76, 0.84, 0.90];
    let bestPlan = null, bestScore = Infinity;
    const s = figure.dims.scale, invS = 1 / s, fill = 0.94 + 0.06 * figure.build, legCut = figure.footwear?.legCut || null;
    for (let ci = 0; ci < candidates.length; ci++) {
      const c = candidates[ci];
      const legPlan = { mode, activeIdx, stanceLift, isAnkleWay, angA, angB, qA, qB, ...c };
      const probeSeg = { stateA, stateB, activeIdx, legPlan };
      let totalCost = ci * 0.05;
      let maxCost = 0;
      for (let ui = 0; ui < checkU.length; ui++) {
        const u = checkU[ui];
        const hips = evalRigHipsAt(figure, norm, probeSeg, u);
        const legs = evalRigLegsAt(figure, norm, probeSeg, hips, u);
        const clr = evaluateTransitionClearance(figure, legs, hips, norm);
        let stepCost = clr.cost;
        // Also ensure moving thigh stays above drawn soft cushions during lift.
        if (norm.drawn) {
          for (let li = 0; li < 2; li++) {
            const L = legs[li];
            const level = max(0.5, hypot(L.knee[0] - L.hip[0], L.knee[2] - L.hip[2]) / RIG.thigh);
            for (const t of [0.25, 0.55, 0.85]) {
              const tx = lerp(L.hip[0], L.knee[0], t) * s, tz = lerp(L.hip[2], L.knee[2], t) * s;
              const ty = lerp(L.hip[1], L.knee[1], t);
              const needY = (norm.drawn.profile.top(tx, tz) - norm.drawn.giveAt(tz)) * invS + (legRadiusAt(t, fill, legCut) + 0.002) / level;
              if (ty < needY) stepCost += 12 * ((needY - ty) * 100) ** 2;
            }
          }
        }
        totalCost += stepCost;
        if (stepCost > maxCost) maxCost = stepCost;
      }
      if (totalCost < bestScore) { bestScore = totalCost; bestPlan = legPlan; }
      if (maxCost < 1e-4) break;
    }
    return bestPlan;
  }

  // Non-crossed shift (or same way hand-rest shift): stagger foot micro-steps cleanly.
  // When both feet translate in the same lateral direction (e.g. knees_turned), the leading foot
  // moves FIRST to vacate space before the trailing foot follows.
  const d0 = (legsA[0].planted && legsB[0].planted) ? hypot(legsA[0].pos[0] - legsB[0].pos[0], legsA[0].pos[2] - legsB[0].pos[2]) : 0;
  const d1 = (legsA[1].planted && legsB[1].planted) ? hypot(legsA[1].pos[0] - legsB[1].pos[0], legsA[1].pos[2] - legsB[1].pos[2]) : 0;
  let firstFoot = d0 >= d1 ? 0 : 1;
  if (legsA[0].planted && legsB[0].planted && legsA[1].planted && legsB[1].planted) {
    const dx0 = legsB[0].pos[0] - legsA[0].pos[0], dx1 = legsB[1].pos[0] - legsA[1].pos[0];
    if (dx0 + dx1 > 0.03) firstFoot = 1;
    else if (dx0 + dx1 < -0.03) firstFoot = 0;
  }
  const footTimes = firstFoot === 0 ? [[0.10, 0.48], [0.46, 0.86]] : [[0.46, 0.86], [0.10, 0.48]];
  const footLifts = [d0 > 0.008 ? min(0.036, 0.012 + d0 * 0.24) : 0, d1 > 0.008 ? min(0.036, 0.012 + d1 * 0.24) : 0];
  if (d0 <= 0.02 && d1 <= 0.02) {
    return { mode: 'shift', activeIdx: -1, angA, angB, qA, qB, footTimes, footLifts, footArcs: [null, null] };
  }
  // Search forward/outward step clearance so moving feet clear flared chair legs (e.g. saber legs) and each other.
  const shiftCands = [
    { arcZ: 0, arcOut: 0 },
    { arcZ: 0.06, arcOut: 0 },
    { arcZ: 0.11, arcOut: 0 },
    { arcZ: 0.15, arcOut: 0.02 },
    { arcZ: 0.08, arcOut: 0.04 },
  ];
  const checkU = [0.22, 0.34, 0.56, 0.70, 0.80];
  let bestShift = null, bestShiftScore = Infinity;
  for (let ci = 0; ci < shiftCands.length; ci++) {
    const c = shiftCands[ci];
    const footArcs = [
      d0 > 0.008 ? { arcZ: c.arcZ, arcX: -c.arcOut } : null,
      d1 > 0.008 ? { arcZ: c.arcZ, arcX: c.arcOut } : null,
    ];
    const legPlan = { mode: 'shift', activeIdx: -1, angA, angB, qA, qB, footTimes, footLifts, footArcs };
    const probeSeg = { stateA, stateB, activeIdx: -1, legPlan };
    let totalCost = ci * 0.05, maxCost = 0;
    for (let ui = 0; ui < checkU.length; ui++) {
      const u = checkU[ui];
      const hips = evalRigHipsAt(figure, norm, probeSeg, u);
      const legs = evalRigLegsAt(figure, norm, probeSeg, hips, u);
      const clr = evaluateTransitionClearance(figure, legs, hips, norm);
      totalCost += clr.cost;
      if (clr.cost > maxCost) maxCost = clr.cost;
    }
    if (totalCost < bestShiftScore) { bestShiftScore = totalCost; bestShift = legPlan; }
    if (maxCost < 1e-4) break;
  }
  return bestShift;
}

function evalHandClearance(figure, pose, norm, legsSampled, i, pt, swivel, pitch, localYaw, roll, otherPt) {
  const s = figure.dims.scale, side = i ? 1 : -1, fill = 0.94 + 0.06 * figure.build;
  const hem = effectiveHemOf(figure), apron = hasApronOf(figure);
  const clothPad = ((hem < -0.30 ? 0.022 : hem < -0.16 ? 0.008 : 0) + (apron ? 0.026 : 0)) * s;
  const uR = 0.058 * s, fR = 0.054 * s, hR = 0.042 * s, thighR = 0.084 * fill * s + clothPad, shinR = 0.072 * fill * s;
  const trunkCloth = ((hem < -0.30 ? 0.036 : hem < -0.15 ? 0.016 : 0.008) + (apron ? 0.018 : 0)) * s;
  const rzRatio = (figure.build > 1.05 || hem < -0.30) ? 0.84 : 0.76;
  const arm = predictArm(figure, pose, i, pt, swivel, pitch, localYaw, roll);
  const hx = pose.hips.dx || 0, hy = pose.hips.dy || 0, hz = pose.hips.dz || 0;
  const invLum = _q1.copy(arm.qLum).invert(), invThor = _q2.copy(arm.qThor).invert();
  _v3.set(0, RIG.lumbarY * s, 0).applyQuaternion(arm.qLum);
  const tx = hx + _v3.x, ty = hy + _v3.y, tz = hz + _v3.z;

  let pen = 0;
  const need = 0.012 * s;
  const note = (c, w = 1) => { if (c < need) pen += w * (need - c) ** 2; };

  // Trunk & coat clearance
  for (const [a, b, r, t0] of [[arm.shoulder, arm.elbow, uR, 0.38], [arm.elbow, arm.wrist, fR, 0], [arm.wrist, arm.tip, hR, 0]]) {
    for (let k = 0; k <= 4; k++) {
      const t = lerp(t0, 1, k / 4), px = lerp(a[0], b[0], t), py = lerp(a[1], b[1], t), pz = lerp(a[2], b[2], t);
      _v0.set(px - hx, py - hy, pz - hz).applyQuaternion(invLum);
      let yRig = _v0.y / s;
      if (yRig > RIG.lumbarY) { _v0.set(px - tx, py - ty, pz - tz).applyQuaternion(invThor); yRig = RIG.lumbarY + _v0.y / s; }
      if (yRig < (hem < -0.30 ? -0.20 : -0.10) || yRig > 0.48) continue;
      const rx = (yRig > 0.24 ? lerp(0.182, 0.214, clamp((yRig - 0.24) / 0.22, 0, 1)) : 0.178) * figure.build * s + trunkCloth;
      note((hypot(_v0.x / rx, _v0.z / (rx * rzRatio)) - 1) * rx * rzRatio - r, 4.0);
    }
  }
  // Clearance against all moving leg positions through the transition
  for (let li = 0; li < legsSampled.length; li++) {
    const L = legsSampled[li];
    note(sqrt(distSegmentSegmentSq(...arm.elbow, ...arm.wrist, ...L.hip, ...L.knee)) - (fR + thighR), 3.5);
    note(sqrt(distSegmentSegmentSq(...arm.elbow, ...arm.wrist, ...L.knee, ...L.ankle)) - (fR + shinR), 3.5);
    note(sqrt(distSegmentSegmentSq(...arm.wrist, ...arm.tip, ...L.hip, ...L.knee)) - (hR + thighR), 4.0);
    note(sqrt(distSegmentSegmentSq(...arm.wrist, ...arm.tip, ...L.knee, ...L.ankle)) - (hR + shinR), 4.0);
  }
  // Separation from other hand
  if (otherPt) {
    note(hypot(pt[0] - otherPt[0], pt[1] - otherPt[1], pt[2] - otherPt[2]) - 0.14 * s, 4.0);
  }
  // Seat solids / armrests
  for (let si = 0; si < norm.solids.length; si++) {
    const sol = norm.solids[si];
    for (const [a, b, r, t0] of [[arm.shoulder, arm.elbow, uR + 0.012 * s, 0.1], [arm.elbow, arm.wrist, fR + 0.012 * s, 0], [arm.wrist, arm.tip, hR, 0]]) {
      for (let k = 0; k <= 3; k++) {
        const t = lerp(t0, 1, k / 3), px = lerp(a[0], b[0], t), py = lerp(a[1], b[1], t), pz = lerp(a[2], b[2], t);
        const dx = px < sol.minX ? sol.minX - px : px > sol.maxX ? px - sol.maxX : 0;
        const dy = py < sol.minY ? sol.minY - py : py > sol.maxY ? py - sol.maxY : 0;
        const dz = pz < sol.minZ ? sol.minZ - pz : pz > sol.maxZ ? pz - sol.maxZ : 0;
        note((dx || dy || dz) ? hypot(dx, dy, dz) - r : -min(px - sol.minX, sol.maxX - px, py - sol.minY, sol.maxY - py, pz - sol.minZ, sol.maxZ - pz) - r, 3.5);
      }
    }
  }
  // Arm posture limits: keep elbow natural, never winged out or inside-out
  const uax = arm.elbow[0] - arm.shoulder[0], uay = arm.elbow[1] - arm.shoulder[1], uaz = arm.elbow[2] - arm.shoulder[2];
  _v0.set(uax, uay, uaz).applyQuaternion(_q2.copy(arm.qThor).invert());
  const outX = _v0.x * side;
  const abdDeg = asin(clamp(outX / max(1e-5, _v0.length()), 0, 1)) / RAD;
  if (abdDeg > 32) pen += 320 * ((abdDeg - 32) * 0.01) ** 2;
  if (outX < -0.02 * s) pen += 40 * (-outX - 0.02 * s) ** 2;
  const elHigh = max(0, arm.elbow[1] - (arm.shoulder[1] - 0.08 * s));
  if (elHigh > 0) pen += 80 * elHigh * elHigh;
  return pen * 1000 + abdDeg * 0.008;
}

function planHandWaypoints(figure, norm, seg) {
  const s = figure.dims.scale, r = norm.root;
  const pA = seg.stateA.pose, pB = seg.stateB.pose;
  const locA = [placeLocalOf(r, pA.hands[0].pos), placeLocalOf(r, pA.hands[1].pos)];
  const locB = [placeLocalOf(r, pB.hands[0].pos), placeLocalOf(r, pB.hands[1].pos)];

  // Gather moving leg segments through mid-transition so hands stay cleanly above/outside rising knees.
  const sampledLegs = [];
  let peakKneeY = -Infinity, peakKneeZ = 0;
  const midHipsRig = evalRigHipsAt(figure, norm, seg, 0.5);
  const midPose = clonePose(pA);
  midPose.hips = { dx: midHipsRig.dx * s, dy: midHipsRig.dy * s, dz: midHipsRig.dz * s, pitch: midHipsRig.pitch, yaw: midHipsRig.yaw, roll: midHipsRig.roll };
  midPose.spine = { pitch: lerp(pA.spine.pitch, pB.spine.pitch, 0.5), yaw: lerpAngle(pA.spine.yaw, pB.spine.yaw, 0.5), roll: lerp(pA.spine.roll, pB.spine.roll, 0.5) };
  midPose.spineDistribution = makeSpineDist(midPose.spine.pitch, midPose.spine.yaw, midPose.spine.roll);

  for (const u of [0.22, 0.34, 0.46, 0.54, 0.66, 0.78]) {
    const h = evalRigHipsAt(figure, norm, seg, u);
    const ls = evalRigLegsAt(figure, norm, seg, h, u);
    for (let li = 0; li < 2; li++) {
      const L = ls[li];
      const hip = [L.hip[0] * s, L.hip[1] * s, L.hip[2] * s];
      const knee = [L.knee[0] * s, L.knee[1] * s, L.knee[2] * s];
      const ankle = [L.ankle[0] * s, L.ankle[1] * s, L.ankle[2] * s];
      sampledLegs.push({ hip, knee, ankle });
      if (knee[1] > peakKneeY) { peakKneeY = knee[1]; peakKneeZ = knee[2]; }
    }
  }

  const relaxed = figure.standingSwivel != null && abs(figure.standingSwivel + 0.08) < 0.05;
  const isCrossOrUncross = seg.legPlan.mode === 'cross' || seg.legPlan.mode === 'uncross';
  const topA = seg.stateA.hands[0].on === 'hand' ? 0 : seg.stateA.hands[1].on === 'hand' ? 1 : -1;
  const topB = seg.stateB.hands[0].on === 'hand' ? 0 : seg.stateB.hands[1].on === 'hand' ? 1 : -1;

  const chosen = [null, null];
  for (let i = 0; i < 2; i++) {
    const side = i ? 1 : -1;
    const swA = pA.hands[i].swivel ?? 0, swB = pB.hands[i].swivel ?? 0;
    const minSw = relaxed ? max(0.16, min(swA, swB)) : -0.74;
    const swList = relaxed ? [max(minSw, swA, swB), 0.24, 0.36, 0.48, 0.14] : [-0.52, -0.32, -0.74, -0.14];
    const avgX = 0.5 * (locA[i][0] + locB[i][0]);
    const avgY = 0.5 * (locA[i][1] + locB[i][1]);
    const avgZ = 0.5 * (locA[i][2] + locB[i][2]);
    const isLongCoat = effectiveHemOf(figure) < -0.30;
    const clearXMin = midPose.hips.dx + side * (0.16 + max(0, figure.build - 1) * 0.045) * s;
    const baseOutX = side > 0 ? max(avgX, clearXMin) : min(avgX, clearXMin);
    const clearY = max(avgY + (isCrossOrUncross ? 0.075 : 0.045) * s, isCrossOrUncross ? peakKneeY + 0.095 * s : avgY + 0.045 * s);
    const clearZ = max(locA[i][2], locB[i][2], midPose.hips.dz + (isLongCoat ? 0.34 : 0.29) * s);

    const pts = [];
    // Prefer forward & upward clearance before lateral winging so elbow abduction stays natural (<= 40 deg).
    for (const [dxOff, dyOff, dzOff, effort] of [
      [0.01, 0.00, 0.03, 0],
      [0.02, 0.02, 0.06, 0.3],
      [0.04, 0.04, 0.08, 0.6],
      [0.06, 0.02, 0.09, 0.9],
      [0.04, 0.07, 0.11, 1.1],
      [0.08, 0.05, 0.11, 1.4],
      [0.10, 0.06, 0.12, 1.8],
      [0.12, 0.01, 0.02, 1.9],
    ]) {
      const px = baseOutX + side * dxOff * s;
      const py = min(midPose.hips.dy + 0.40 * s, clearY + dyOff * s);
      const pz = min(midPose.hips.dz + 0.46 * s, max(clearZ + dzOff * s, isCrossOrUncross ? peakKneeZ * 0.72 : clearZ));
      pts.push({ pt: [px, py, pz], effort });
    }
    const ar = norm.armRests[i];
    if (ar && ar.y <= midPose.hips.dy + 0.34 * s && abs(ar.x - midPose.hips.dx) <= 0.42 * s) {
      pts.push({ pt: [ar.x, ar.y + 0.075 * s, max(midPose.hips.dz + 0.26 * s, ar.z + (ar.depth || 0.3) * 0.6)], effort: 0.3 });
    }

    const pitch = 0.12, localYaw = -side * 0.24, roll = 0;
    let best = null;
    for (let pi = 0; pi < pts.length; pi++) {
      for (let wi = 0; wi < swList.length; wi++) {
        const sc = evalHandClearance(figure, midPose, norm, sampledLegs, i, pts[pi].pt, swList[wi], pitch, localYaw, roll, chosen[0]?.pt) + pts[pi].effort * 0.02;
        if (!best || sc < best.sc) best = { sc, pt: pts[pi].pt.slice(), swivel: swList[wi], pitch, localYaw, roll };
      }
    }
    // Stagger lift/settle cleanly when hands start or finish stacked on each other (`on === 'hand'`).
    const closeA = topA >= 0 || hypot(locA[0][0] - locA[1][0], locA[0][1] - locA[1][1], locA[0][2] - locA[1][2]) < 0.16 * s;
    const closeB = topB >= 0 || hypot(locB[0][0] - locB[1][0], locB[0][1] - locB[1][1], locB[0][2] - locB[1][2]) < 0.16 * s;
    const leadLift = topA >= 0 ? topA : (locA[1][1] >= locA[0][1] ? 1 : 0);
    const trailSettle = topB >= 0 ? topB : (locB[1][1] >= locB[0][1] ? 1 : 0);
    const liftStart = closeA ? (leadLift === i ? 0.00 : 0.12) : 0.00;
    const liftEnd = isCrossOrUncross ? liftStart + 0.24 : liftStart + 0.30;
    const settleEnd = closeB ? (trailSettle === i ? 1.00 : 0.88) : 1.00;
    const settleStart = isCrossOrUncross ? settleEnd - 0.24 : settleEnd - 0.30;

    chosen[i] = {
      pt: best.pt,
      quat: handQuat(r.yaw, best.pitch, best.localYaw, best.roll),
      swivel: best.swivel,
      liftStart,
      liftEnd,
      settleStart,
      settleEnd,
      liftArcY: closeA && leadLift === i ? 0.048 * s : 0.018 * s,
      settleArcY: closeB && trailSettle === i ? 0.048 * s : 0.018 * s,
    };
  }
  return chosen;
}

function evalChangeSegment(figure, norm, seg, u, out) {
  if (u <= 0) return clonePoseInto(out, seg.stateA.pose);
  if (u >= 1) return clonePoseInto(out, seg.stateB.pose);

  const s = figure.dims.scale, r = norm.root;
  const pA = seg.stateA.pose, pB = seg.stateB.pose;
  clonePoseInto(out, pA);

  const hipsRig = evalRigHipsAt(figure, norm, seg, u);
  out.hips.dx = hipsRig.dx * s;
  out.hips.dy = hipsRig.dy * s;
  out.hips.dz = hipsRig.dz * s;
  out.hips.pitch = hipsRig.pitch;
  out.hips.yaw = hipsRig.yaw;
  out.hips.roll = hipsRig.roll;

  // Spine & gaze lead: eyes/head anticipate first, trunk follows smoothly with subtle counterbalance pitch.
  const ws = win5(u, 0.16, 0.88);
  const wh = win5(u, 0.00, 0.82);
  const activeSign = seg.activeIdx >= 0 ? (seg.activeIdx ? 1 : -1) : 0;
  const cw = seg.activeIdx >= 0 ? bell5(u, 0.10, 0.46, 0.90) : 0;
  const spPitch = lerp(pA.spine.pitch, pB.spine.pitch, ws) + 0.032 * cw;
  const spYaw = lerpAngle(pA.spine.yaw, pB.spine.yaw, ws);
  const spRoll = lerp(pA.spine.roll, pB.spine.roll, ws) - activeSign * 0.018 * cw;
  out.spine.pitch = spPitch;
  out.spine.yaw = spYaw;
  out.spine.roll = spRoll;
  const sd = makeSpineDist(spPitch, spYaw, spRoll);
  if (out.spineDistribution) {
    out.spineDistribution.lumbar.pitch = sd.lumbar.pitch;
    out.spineDistribution.lumbar.yaw = sd.lumbar.yaw;
    out.spineDistribution.lumbar.roll = sd.lumbar.roll;
    out.spineDistribution.thoracic.pitch = sd.thoracic.pitch;
    out.spineDistribution.thoracic.yaw = sd.thoracic.yaw;
    out.spineDistribution.thoracic.roll = sd.thoracic.roll;
    out.spineDistribution.cervical.pitch = sd.cervical.pitch;
    out.spineDistribution.cervical.yaw = sd.cervical.yaw;
    out.spineDistribution.cervical.roll = sd.cervical.roll;
  } else {
    out.spineDistribution = sd;
  }

  const gazeBump = seg.activeIdx >= 0 ? bell5(u, 0.00, 0.26, 0.72) : bell5(u, 0.00, 0.28, 0.68) * 0.4;
  out.head.pitch = lerp(pA.head.pitch, pB.head.pitch, wh) + 0.065 * gazeBump;
  out.head.yaw = lerpAngle(pA.head.yaw, pB.head.yaw, wh) + activeSign * 0.045 * gazeBump;
  out.head.roll = lerp(pA.head.roll, pB.head.roll, wh) - activeSign * 0.012 * cw;

  // Legs: evaluated in rig space and converted cleanly to stage coordinates.
  const rigLegs = evalRigLegsAt(figure, norm, seg, hipsRig, u);
  const rootYawQ = _tq3.setFromAxisAngle(_upAxis, r.yaw || 0);
  for (let i = 0; i < 2; i++) {
    const l = rigLegs[i], fOut = out.feet[i];
    if (l.planted) {
      const rp = rootPoint(r, l.pos[0] * s, l.pos[1] * s, l.pos[2] * s);
      fOut.pos[0] = rp[0]; fOut.pos[1] = rp[1]; fOut.pos[2] = rp[2];
      fOut.yaw = (r.yaw || 0) + l.yaw;
      fOut.pitch = l.pitch;
      fOut.toeBend = l.toeBend;
      fOut.planted = true;
      fOut.rocker = 2;
      fOut.anklePos = null;
      fOut.quat = null;
      fOut.knee = [l.ref[0], l.ref[1], l.ref[2]];
    } else {
      const rp = rootPoint(r, l.ankle[0] * s, max(0, (l.ankle[1] - RIG.ankleY) * s), l.ankle[2] * s);
      const ap = rootPoint(r, l.ankle[0] * s, l.ankle[1] * s, l.ankle[2] * s);
      fOut.pos[0] = rp[0]; fOut.pos[1] = rp[1]; fOut.pos[2] = rp[2];
      fOut.anklePos = ap;
      fOut.yaw = r.yaw || 0;
      fOut.pitch = 0;
      fOut.toeBend = l.toeBend || 0;
      fOut.planted = false;
      fOut.rocker = 0;
      fOut.knee = [l.ref[0], l.ref[1], l.ref[2]];
      fOut.quat = _tq2.copy(rootYawQ).multiply(l.quat).toArray();
    }
  }

  // Hands: lift off thigh/lap first, cruise cleanly through verified outer waypoint, settle last.
  for (let i = 0; i < 2; i++) {
    const hA = pA.hands[i], hB = pB.hands[i], mw = seg.midHands[i], hOut = out.hands[i];
    const w1 = win5(u, mw.liftStart, mw.liftEnd);
    const w2 = win5(u, mw.settleStart, mw.settleEnd);
    const midWorld = rootPoint(r, mw.pt[0], mw.pt[1], mw.pt[2]);
    const arcY = (mw.liftArcY || 0) * bell5(u, mw.liftStart, 0.5 * (mw.liftStart + mw.liftEnd), mw.liftEnd)
      + (mw.settleArcY || 0) * bell5(u, mw.settleStart, 0.5 * (mw.settleStart + mw.settleEnd), mw.settleEnd);
    for (let c = 0; c < 3; c++) {
      const p1 = lerp(hA.pos[c], midWorld[c], w1);
      hOut.pos[c] = lerp(p1, hB.pos[c], w2) + (c === 1 ? arcY : 0);
    }
    const qA = hA.quat ? _tq0.fromArray(hA.quat) : _tq0.set(0, 0, 0, 1);
    const qM = _tq1.fromArray(mw.quat);
    const qB = hB.quat ? _tq2.fromArray(hB.quat) : _tq2.set(0, 0, 0, 1);
    qA.slerp(qM, w1);
    qA.slerp(qB, w2);
    hOut.quat = qA.toArray();
    hOut.hold = lerp(lerp(hA.hold ?? 1, 1, w1), hB.hold ?? 1, w2);
    hOut.swivel = lerp(lerp(hA.swivel ?? 0, mw.swivel, w1), hB.swivel ?? 0, w2);
    hOut.roll = lerpAngle(hA.roll || 0, hB.roll || 0, win5(u, 0.1, 0.9));
    hOut.floor = null;
    const sh1 = blendHandShape(hA.shape, HAND_PRESETS.relaxed, w1);
    hOut.shape = blendHandShape(sh1, hB.shape, w2);
  }
  return out;
}

/**
 * Plan-time drawn-body verification & refinement for a transition segment.
 * Nudges mid-transition hand waypoints (or leg lift) only when the dressed mesh (coats/aprons)
 * shows contact on key mid-transition frames, restoring the figure afterwards.
 */
function refineChangeSegment(figure, norm, seg) {
  if (!figure.garments || figure.garments.resting || !figure.pose) return;
  const hidden = [];
  for (const o of [figure.root, norm.piece]) {
    for (let up = o; up; up = up.parent) if (!up.visible) { hidden.push(up); up.visible = true; }
  }
  const before = clonePose(figure.pose);
  const probe = clonePose(seg.stateA.pose);
  const alone = new T.Object3D();
  alone.children = [figure.root];
  const hasStackOrCoat = effectiveHemOf(figure) < -0.30 || seg.stateA.hands.some((h) => h.on === 'hand') || seg.stateB.hands.some((h) => h.on === 'hand');
  // Check the sleeve again as the hand descends from its clearance waypoint.
  const sampleU = hasStackOrCoat ? [0.06, 0.14, 0.22, 0.30, 0.38, 0.46, 0.50, 0.54, 0.62, 0.64, 0.70, 0.78, 0.86, 0.94] : [0.22, 0.32, 0.44, 0.56, 0.62, 0.70, 0.82];
  const frameIds = sampleU.map((_, idx) => idx);
  const r = norm.root, cs = cos(r.yaw || 0), sn = sin(r.yaw || 0), s = figure.dims.scale;

  for (let round = 0; round < 5; round++) {
    const rep = auditBodies({
      root: alone,
      figures: [figure],
      evalFrame: (idx) => {
        evalChangeSegment(figure, norm, seg, sampleU[idx], probe);
        figure.applyPose(probe);
        figure.root.updateMatrixWorld(true);
      },
      frames: frameIds,
      stage: 'exact',
      things: false,
    });
    if (rep.ok) break;
    let adjusted = false;
    for (const v of rep.violations.slice(0, 4)) {
      const pair = `${v.partA},${v.partB || ''}`;
      // Leg-on-leg or foot-on-leg during crossing: boost raised clearance key!
      if (seg.legPlan.mode !== 'shift' && /(shin|foot|thigh)[LR],.*(shin|foot|thigh)[LR]/.test(pair)) {
        seg.legPlan.liftUp = min((norm.drawn?.profile.soft && !seg.legPlan.isAnkleWay) ? 18 : 30, seg.legPlan.liftUp + 4);
        seg.legPlan.swingOut = min(30, seg.legPlan.swingOut + 3.5);
        seg.legPlan.bendBump = max(-30, seg.legPlan.bendBump - 4);
        adjusted = true;
        continue;
      }
      // Shin clipping overcoat skirt: lower thigh peak slightly and bend knee slightly more so shin stays under coat hem.
      if (seg.legPlan.mode !== 'shift' && /(shin[LR],trunk|trunk,shin[LR])/.test(pair)) {
        seg.legPlan.liftUp = max(6, seg.legPlan.liftUp - 3);
        seg.legPlan.bendBump = min(20, seg.legPlan.bendBump + 8);
        adjusted = true;
        continue;
      }
      // Hand/forearm/upperarm clipping trunk, legs, other hand, or seat: prefer forward/upward nudge to preserve elbow abduction <= 42 deg.
      const mArm = /(hand|palm|thumb|index|middle|ring|little|forearm|upperarm)([LR])/.exec(pair);
      if (mArm && v.wayOut) {
        const hi = mArm[2] === 'L' ? 1 : 0;
        const side = hi ? 1 : -1;
        const partIsA = new RegExp(`(${mArm[1]})${mArm[2]}$`).test(v.partA || '');
        const sign = (partIsA ? 1 : -1) * 1.5;
        const wx = sign * v.wayOut[0], wy = sign * v.wayOut[1], wz = sign * v.wayOut[2];
        const lx = wx * cs - wz * sn, lz = wx * sn + wz * cs;
        const maxLat = 0.24 * s;
        seg.midHands[hi].pt[0] = clamp(seg.midHands[hi].pt[0] + clamp(lx * 0.55, -0.025 * s, 0.025 * s), -maxLat, maxLat);
        seg.midHands[hi].pt[1] += clamp(max(0, wy) + 0.010 * s, 0, 0.050 * s);
        seg.midHands[hi].pt[2] += clamp(max(0, lz) + 0.018 * s, 0, 0.055 * s);
        if (/upperarm|forearm|trunk/.test(pair)) {
          const curAbd = readArmPosture(figure, hi).abduction;
          if (curAbd < 36) seg.midHands[hi].swivel += figure.standingSwivel > -0.5 ? 0.06 : -0.06;
          else if (curAbd > 42) seg.midHands[hi].pt[0] -= side * 0.015 * s;
        }
        adjusted = true;
      }
    }
    if (!adjusted) break;
  }

  figure.applyPose(before);
  figure.root.updateMatrixWorld(true);
  for (const o of hidden) o.visible = false;
}

function buildChangeSegment(figure, norm, stateA, stateB, at, take, kind) {
  const legPlan = planLegTrajectory(figure, norm, stateA, stateB);
  const seg = {
    at,
    take,
    kind,
    stateA,
    stateB,
    activeIdx: legPlan.activeIdx,
    legPlan,
    midHands: null,
  };
  seg.midHands = planHandWaypoints(figure, norm, seg);
  refineChangeSegment(figure, norm, seg);
  return seg;
}

/**
 * Applies smooth, loop-closing, seat-safe subtle weight shifts between major posture changes.
 * Damps cleanly to zero during active posture changes so transitions stay crisp and uncontested.
 */
function applySubtleWeightShift(figure, norm, baseState, pose, t, { seed = 0, loopPeriod = 0, calm = 1 } = {}) {
  if (calm <= 1e-5) return pose;
  const s = figure.dims.scale;
  const h = hashSeed(`${seed}/wshift`);
  const ph1 = ((h & 255) / 255) * Math.PI * 2;
  const ph2 = (((h >>> 8) & 255) / 255) * Math.PI * 2;
  const ph3 = (((h >>> 16) & 255) / 255) * Math.PI * 2;
  const w1 = loopPeriod > 0 ? (2 * Math.PI) / loopPeriod : 0.68;
  const w2 = loopPeriod > 0 ? (4 * Math.PI) / loopPeriod : 1.13;
  const w3 = loopPeriod > 0 ? (2 * Math.PI * max(2, Math.round(loopPeriod / 3.6))) / loopPeriod : 1.72;

  const lat = (0.65 * sin(w1 * t + ph1) + 0.35 * sin(w2 * t + ph2)) * calm;
  const breath = sin(w3 * t + ph3) * calm;
  const gaze = (0.7 * sin(w1 * t + ph2) + 0.3 * sin(w2 * t + ph1)) * calm;

  const prevDx = pose.hips.dx;
  const dxDelta = 0.0055 * s * lat;
  pose.hips.dx += dxDelta;
  pose.hips.roll += 0.0075 * lat;
  pose.spine.roll -= 0.0065 * lat;
  pose.spine.pitch += 0.006 * breath;
  pose.head.roll -= 0.004 * lat;
  pose.head.pitch -= 0.005 * breath;
  pose.head.yaw += 0.026 * gaze;
  pose.chestLift = (pose.chestLift || 0) + 0.0025 * s * breath;
  if (pose.spineDistribution) {
    const sd = makeSpineDist(pose.spine.pitch, pose.spine.yaw, pose.spine.roll);
    pose.spineDistribution.lumbar.pitch = sd.lumbar.pitch;
    pose.spineDistribution.lumbar.yaw = sd.lumbar.yaw;
    pose.spineDistribution.lumbar.roll = sd.lumbar.roll;
    pose.spineDistribution.thoracic.pitch = sd.thoracic.pitch;
    pose.spineDistribution.thoracic.yaw = sd.thoracic.yaw;
    pose.spineDistribution.thoracic.roll = sd.thoracic.roll;
  }

  // Keep lap/thigh hands riding smoothly with subtle hip shift so hands never press into thighs or trunk.
  const cs = cos(pose.root.yaw || 0), sn = sin(pose.root.yaw || 0);
  const actualDx = pose.hips.dx - prevDx;
  const wx = actualDx * cs, wz = -actualDx * sn;
  for (let i = 0; i < 2; i++) {
    if (/lap|thigh|hand|crossed_knee|crossed_thigh|knee|between/.test(baseState.hands[i]?.on || '')) {
      pose.hands[i].pos[0] += wx * 0.55;
      pose.hands[i].pos[2] += wz * 0.55;
    }
  }
  return pose;
}

/**
 * Expands a requested transition from `curState` to `{ way, side, hands, take }` into one or two
 * physical steps: switching which leg is on top ALWAYS lowers through `feet_down` with BOTH feet
 * planted for at least 0.20 s (`SITTING_CHANGE_TIMING.minSwitchPause = 0.25 s`).
 */
function expandTransitionSteps(figure, norm, curState, req, opts) {
  const targetSide = req.side ?? curState.side;
  const targetWay = aliasWayName(req.way ?? curState.way, figure, norm, targetSide, opts);
  const targetHands = req.hands ?? null;
  const needsFeetDownMid = isCrossedWay(curState.way) && isCrossedWay(targetWay) && (curState.side !== targetSide || curState.way !== targetWay);

  if (needsFeetDownMid && !SITTING_WAYS[curState.way].floor && !SITTING_WAYS[targetWay].floor) {
    const midState = buildState(figure, norm, 'feet_down', curState.side, { ...opts, hands: null });
    const endState = buildState(figure, norm, targetWay, targetSide, { ...opts, hands: targetHands });
    if (!midState || !endState) return null;
    const pause = max(0.20, req.pause ?? SITTING_CHANGE_TIMING.minSwitchPause);
    const take1 = req.take != null ? max(SITTING_CHANGE_TIMING.minChange, req.take * 0.45) : SITTING_CHANGE_TIMING.uncross;
    const take2 = req.take != null ? max(SITTING_CHANGE_TIMING.minChange, req.take * 0.55) : SITTING_CHANGE_TIMING.cross;
    return [
      { toState: midState, take: take1, kind: 'uncross', offset: 0 },
      { toState: endState, take: take2, kind: 'cross', offset: take1 + pause },
    ];
  }

  const endState = buildState(figure, norm, targetWay, targetSide, { ...opts, hands: targetHands });
  if (!endState) return null;
  if (endState.way === curState.way && endState.side === curState.side && endState.handRest === curState.handRest) return [];
  const take = req.take ?? defaultDurationFor(curState.way, curState.side, endState.way, endState.side);
  const kind = defaultChangeKind(curState.way, curState.side, endState.way, endState.side);
  return [{ toState: endState, take, kind, offset: 0 }];
}

function candidateNextStates(figure, norm, curState, occasion, seed, stepIdx, preferFdSide = null) {
  const out = [];
  const occList = occasion && SITTING_OCCASIONS[occasion] ? SITTING_OCCASIONS[occasion] : ['feet_down', 'crossed_knee', 'ankle_on_knee', 'ankles_under', 'ankles_out', 'one_forward', 'knees_turned', 'slouched'];
  const otherSide = curState.side === 'right' ? 'left' : 'right';
  const isFloor = SITTING_WAYS[curState.way].floor;
  const h = hashSeed(`${seed}/step/${stepIdx}`);

  if (isFloor) {
    for (const w of ['side_saddle', 'kneeling']) {
      if (w !== curState.way) out.push({ way: w, side: curState.side });
    }
    return out;
  }

  // Natural real-life progression: crossed <-> feet_down <-> opposite side or alternate way <-> hand-rest shift.
  const fdSide = preferFdSide ?? curState.side;
  if (isCrossedWay(curState.way)) {
    out.push({ way: 'feet_down', side: fdSide });
    out.push({ way: curState.way, side: otherSide });
    for (const w of occList) {
      if (w !== curState.way && w !== 'feet_down' && !BY_NAME.has(w)) out.push({ way: w, side: otherSide });
    }
  } else if (curState.way === 'feet_down') {
    const longCoat = effectiveHemOf(figure) < -0.30 && !hasApronOf(figure);
    const preferred = occList.filter((w) => w !== 'feet_down' && !BY_NAME.has(w) && !(longCoat && norm.drawn?.profile.soft && w === 'crossed_knee'));
    const rotated = preferred.length ? [...preferred.slice(h % preferred.length), ...preferred.slice(0, h % preferred.length)] : [];
    for (const w of rotated) out.push({ way: w, side: (h & 1) ? otherSide : curState.side });
    for (const w of ['one_forward', 'ankles_out', 'crossed_knee', 'ankles_under', 'ankle_on_knee', 'knees_turned', 'slouched']) {
      if (!rotated.includes(w)) out.push({ way: w, side: curState.side });
    }
  } else {
    const preferred = occList.filter((w) => w !== curState.way && w !== 'feet_down' && !BY_NAME.has(w));
    const rotated = preferred.length ? [...preferred.slice(h % preferred.length), ...preferred.slice(0, h % preferred.length)] : [];
    // Alternate between stepping into another fitting posture directly and settling to feet_down so a room stays varied.
    if (h & 1) {
      for (const w of rotated) out.push({ way: w, side: otherSide });
      out.push({ way: 'feet_down', side: fdSide });
    } else {
      out.push({ way: 'feet_down', side: fdSide });
      for (const w of rotated) out.push({ way: w, side: otherSide });
    }
  }

  // Fallback: hand-rest shift on the same way if leg choices are constrained (e.g., narrow seat or busy window).
  const rests = min(norm.armClearL, -norm.armClearR) < 0.30 ? [] : (RESTS_OF[curState.way] || []);
  for (const hr of rests) {
    if (hr !== curState.handRest) out.push({ way: curState.way, side: curState.side, hands: hr });
  }
  return out;
}

function buildLivingPlan(figure, norm, initialState, segments, { duration = 0, loopPeriod = 0, seed = 0, busyWindows = [], weightShifts = false, warnings = [], activity = null, occasion = null, form = null } = {}) {
  const base = initialState.pose;
  const publicChanges = Object.freeze(segments.map((seg) => Object.freeze({
    at: Number(seg.at.toFixed(4)),
    take: Number(seg.take.toFixed(4)),
    kind: seg.kind,
    from: Object.freeze({ way: seg.stateA.way, side: seg.stateA.side, hands: seg.stateA.handRest }),
    to: Object.freeze({ way: seg.stateB.way, side: seg.stateB.side, hands: seg.stateB.handRest }),
    legs: seg.stateB.legs,
  })));

  const wrapTime = (t) => {
    const tv = Number.isFinite(t) ? t : 0;
    if (!(loopPeriod > 0)) return tv;
    if (abs(tv - loopPeriod) < 1e-9 || abs(tv) < 1e-9) return 0;
    const m = ((tv % loopPeriod) + loopPeriod) % loopPeriod;
    return abs(m - loopPeriod) < 1e-9 ? 0 : m;
  };

  const stateAt = (t = 0) => {
    const tv = wrapTime(t);
    let cur = initialState, changing = false;
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (tv > seg.at + 1e-7 && tv < seg.at + seg.take - 1e-7) {
        changing = true;
        return { way: seg.stateB.way, side: seg.stateB.side, handRest: seg.stateB.handRest, changing: true, legs: seg.stateB.legs, hands: seg.stateB.hands, segment: seg };
      }
      if (tv >= seg.at + seg.take - 1e-7) cur = seg.stateB;
    }
    return { way: cur.way, side: cur.side, handRest: cur.handRest, changing, legs: cur.legs, hands: cur.hands, segment: null };
  };

  const changeActivityAt = (tv) => {
    let act = 0;
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const pad = 0.25;
      if (tv >= seg.at - pad && tv <= seg.at + seg.take + pad) {
        const up = win5(tv, seg.at - pad, seg.at);
        const dn = 1 - win5(tv, seg.at + seg.take, seg.at + seg.take + pad);
        act = max(act, min(up, dn));
      }
    }
    return act;
  };

  const evalPose = (t = 0, out = null) => {
    const dst = out || clonePose(base);
    const tv = wrapTime(t);

    // Check if inside an active posture change segment.
    let activeSeg = null;
    let settled = initialState;
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (tv >= seg.at && tv <= seg.at + seg.take) {
        activeSeg = seg;
        break;
      }
      if (tv > seg.at + seg.take) settled = seg.stateB;
    }

    if (activeSeg) {
      const u = activeSeg.take > 1e-9 ? clamp((tv - activeSeg.at) / activeSeg.take, 0, 1) : 1;
      evalChangeSegment(figure, norm, activeSeg, u, dst);
    } else {
      clonePoseInto(dst, settled.pose);
      if (weightShifts) {
        const calm = 1 - changeActivityAt(tv);
        applySubtleWeightShift(figure, norm, settled, dst, tv, { seed, loopPeriod, calm });
      }
    }
    return dst;
  };

  const plan = {
    way: initialState.way,
    side: initialState.side,
    handRest: initialState.handRest,
    base,
    pose: evalPose,
    stateAt,
    changes: publicChanges,
    duration,
    loop: loopPeriod > 0 ? loopPeriod : false,
    busy: busyWindows,
    legs: initialState.legs,
    hands: initialState.hands,
    does: doesForWay(initialState.way),
    warnings: Object.freeze(warnings.slice()),
  };
  Object.defineProperty(plan, '_meta', {
    enumerable: false,
    value: { figure, norm, initialState, segments, duration, loopPeriod, seed, busyWindows, weightShifts, activity, occasion, form },
  });
  return Object.freeze(plan);
}

/**
 * Smoothly transitions any seated posture plan (crossed legs, figure-four, ankles out/under,
 * slouched, forearms, knees turned, arm back, or mid-change) back to grounded `feet_down`
 * ready to stand (`~1.5 s` natural timing).
 *
 * Returns a new seek-safe sitting plan matching `plan.pose(time)` before `t`, uncrossing
 * cleanly over `[t, t + take]`, and holding grounded `feet_down` for `time >= t + take`.
 */
export function uncross(plan, t = 0, opts = {}) {
  if (!plan?._meta) throw new TypeError('uncross: expected a sitting plan from planSitting()');
  const startAt = Number(t);
  if (!Number.isFinite(startAt) || startAt < 0) throw new RangeError(`uncross: t must be a finite non-negative number (got ${t})`);

  const meta = plan._meta;
  const { figure, norm, seed, form } = meta;
  const take = opts.take ?? opts.duration ?? SITTING_CHANGE_TIMING.uncross;
  if (!Number.isFinite(take) || take < 0) throw new RangeError(`uncross: take must be non-negative (got ${take})`);

  // Target grounded feet_down (or feet_hang on a high stool where feet cannot reach the ground).
  const targetWay = opts.way ?? (checkWaySide(figure, norm, 'feet_down', plan.side, { seed, form }).fits ? 'feet_down' : 'feet_hang');
  const targetSide = opts.side ?? plan.side;
  const targetState = buildState(figure, norm, targetWay, targetSide, { seed, form, hands: opts.hands ?? null });
  if (!targetState) throw new RangeError(`uncross: cannot reach grounded "${targetWay}" on this seat.`);

  // Keep any prior completed changes strictly before startAt.
  const kept = [];
  let stateAtStart = meta.initialState;
  let midSeg = null;
  for (let i = 0; i < meta.segments.length; i++) {
    const seg = meta.segments[i];
    if (seg.at + seg.take <= startAt + 1e-6) {
      kept.push(seg);
      stateAtStart = seg.stateB;
    } else if (seg.at < startAt - 1e-6) {
      midSeg = seg;
      break;
    } else {
      break;
    }
  }

  // Already cleanly settled in grounded feet_down with matching hands and no active change: ready immediately.
  const alreadyReady = !midSeg && stateAtStart.way === targetState.way && (!opts.hands || stateAtStart.handRest === targetState.handRest) && !opts.force;
  if (alreadyReady && !meta.weightShifts) {
    const res = buildLivingPlan(figure, norm, meta.initialState, kept, {
      duration: max(meta.duration, startAt),
      loopPeriod: 0,
      seed,
      busyWindows: meta.busyWindows,
      weightShifts: false,
      warnings: plan.warnings,
      activity: meta.activity,
      occasion: meta.occasion,
      form,
    });
    return Object.freeze({
      ...res,
      at: startAt,
      take: 0,
      readyAt: startAt,
      endAt: startAt,
      endPose: targetState.pose,
      from: Object.freeze({ way: stateAtStart.way, side: stateAtStart.side, hands: stateAtStart.handRest }),
      to: Object.freeze({ way: targetState.way, side: targetState.side, hands: targetState.handRest }),
      _meta: res._meta,
    });
  }

  // Capture exact starting state at `startAt` (even if called mid-transition or during a weight shift).
  let fromState = stateAtStart;
  if (midSeg || meta.weightShifts) {
    const snapPose = plan.pose(startAt);
    const s = figure.dims.scale, invS = 1 / s;
    const h = snapPose.hips;
    const hipsRig = { dx: h.dx * invS, dy: h.dy * invS, dz: h.dz * invS, pitch: h.pitch, yaw: h.yaw, roll: h.roll };
    const snapLegs = [0, 1].map((i) => {
      const f = snapPose.feet[i], side = i ? 1 : -1, hip = hipOf(hipsRig, side);
      if (f.planted && !f.anklePos) {
        const loc = placeLocalOf(norm.root, f.pos);
        const leg = buildFootLeg(hip, side, { x: loc[0] * invS, y: loc[1] * invS, z: loc[2] * invS, yaw: (f.yaw - (norm.root.yaw || 0)) / RAD, lift: (f.pitch || 0) / RAD, knee: 6 });
        leg.supportY = loc[1] * invS;
        return leg;
      }
      const lj = legJoints(figure, snapPose, i);
      const locLeg = {
        hip: placeLocalOf(norm.root, lj.hip).map((v) => v * invS),
        knee: placeLocalOf(norm.root, lj.knee).map((v) => v * invS),
        ankle: placeLocalOf(norm.root, lj.ankle).map((v) => v * invS),
      };
      const ang = legAnglesOf(locLeg, null, side);
      const freeLeg = buildFreeLeg(hip, side, { ...ang, point: 23 });
      if (f.quat) {
        freeLeg.quat.fromArray(f.quat).premultiply(_tq0.setFromAxisAngle(_upAxis, -(norm.root.yaw || 0))).normalize();
      }
      return freeLeg;
    });
    const refWay = midSeg ? (isCrossedWay(midSeg.stateA.way) ? midSeg.stateA.way : midSeg.stateB.way) : stateAtStart.way;
    const refSide = midSeg ? (isCrossedWay(midSeg.stateA.way) ? midSeg.stateA.side : midSeg.stateB.side) : stateAtStart.side;
    fromState = {
      ...stateAtStart,
      way: refWay,
      side: refSide,
      pose: snapPose,
      solved: { ...stateAtStart.solved, hips: hipsRig, legs: snapLegs },
    };
  }

  const uncrossTake = alreadyReady ? max(SITTING_CHANGE_TIMING.minChange, opts.take ?? 1.2) : take;
  const seg = buildChangeSegment(figure, norm, fromState, targetState, startAt, uncrossTake, 'uncross');
  const allSegs = [...kept, seg];
  const readyAt = startAt + uncrossTake;

  const built = buildLivingPlan(figure, norm, meta.initialState, allSegs, {
    duration: max(meta.duration, readyAt),
    loopPeriod: 0,
    seed,
    busyWindows: meta.busyWindows,
    weightShifts: false,
    warnings: plan.warnings,
    activity: meta.activity,
    occasion: meta.occasion,
    form,
  });

  // Preserve exact pre-startAt poses (including any prior weight shift or partial segment before startAt).
  const basePoseFn = built.pose;
  const combinedPose = (time = 0, out = null) => {
    const tv = Number.isFinite(time) ? time : 0;
    if (tv < startAt - 1e-9) return plan.pose(tv, out);
    return basePoseFn(tv, out);
  };

  const outPlan = {
    ...built,
    pose: combinedPose,
    at: startAt,
    take: uncrossTake,
    readyAt,
    endAt: readyAt,
    endPose: targetState.pose,
    from: Object.freeze({ way: fromState.way, side: fromState.side, hands: fromState.handRest }),
    to: Object.freeze({ way: targetState.way, side: targetState.side, hands: targetState.handRest }),
  };
  Object.defineProperty(outPlan, '_meta', { enumerable: false, value: built._meta });
  return Object.freeze(outPlan);
}

// ── Public Planner (`planSitting`) ───────────────────────────────────────────

function doesForWay(wayName) {
  const list = ['shift_weight', 'adjust_collar'];
  if (wayName === 'feet_down' || wayName === 'one_forward') list.push('stretch_legs');
  if (SITTING_WAYS[wayName]?.crossed) list.push('rub_knee', 'tap_knee');
  return Object.freeze(list);
}

export function planSitting(figure, {
  seat = null,
  way = null,
  occasion = null,
  side = null,
  seed = 0,
  form = null,
  hands = null,
  avoidHands = [],
  table = null,
  placeIndex = 0,
  activity = null,
  duration = 0,
  loop = false,
  changes = null,
  dwell = null,
  busy = null,
  speaking = null,
  holding = null,
  weightShifts = null,
  stagger: staggerOpt = null,
  feetDownSide = null,
} = {}) {
  if (!figure?.root || !Array.isArray(figure.legs)) throw new TypeError('planSitting: expected a figure from createFigure()');
  if (side != null && !SIDES.includes(side)) throw new RangeError(`planSitting: side must be 'right' or 'left' (got "${side}")`);
  const norm = normalizeSeat(figure, seat, { placeIndex, table });
  const want = { seed, form }, first = side ?? 'right';
  const rawWay = way ?? (occasion ? wayForOccasion(figure, norm, occasion, { ...want, side: first }) : null) ?? 'feet_down';
  const chosenWay = aliasWayName(rawWay, figure, norm, first, want);
  if (!Object.hasOwn(SITTING_WAYS, chosenWay)) throw new RangeError(`planSitting: unknown way "${rawWay}"`);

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
  const narrowSides = min(norm.armClearL, -norm.armClearR) < 0.30;
  const allRests = RESTS_OF[chosenWay] || [];
  const from = hashSeed(seed) % max(1, allRests.length);
  const rotatedRests = [...allRests.slice(from), ...allRests.slice(0, from)].sort((a, b) => avoidHands.filter((x) => x === a).length - avoidHands.filter((x) => x === b).length);
  const order = hands ? [hands] : (narrowSides ? [null, ...rotatedRests, ...FALLBACK_RESTS(chosenWay)] : [...rotatedRests, null, ...FALLBACK_RESTS(chosenWay)]);
  let restOf = null, built = null;
  for (const rCand of order) {
    const res = clearPose(figure, norm, check.solved, check.form, rCand);
    if (res) { restOf = rCand; built = res; break; }
  }
  if (hands && !built) throw new RangeError(`planSitting("${chosenWay}"): hands "${hands}" find no clear place.`);
  built ??= buildSittingPose(figure, norm, check.solved, { form: check.form });
  const base = clonePoseInto(clonePose(built.pose), built.pose), warnings = [];
  if (activity === 'writing' && (chosenWay === 'ankle_on_knee' || chosenWay === 'ankles_out' || chosenWay === 'slouched')) warnings.push(`${chosenWay} does not suit writing at a table.`);

  const initialState = {
    way: chosenWay,
    side: lead,
    handRest: restOf,
    form: check.form || null,
    solved: check.solved,
    pose: base,
    hands: built.hands,
    legs: makeLegsMeta(figure, norm, chosenWay, check.solved, base),
  };

  const loopPeriod = typeof loop === 'number' && loop > 0 ? loop : (loop === true && duration > 0 ? duration : 0);
  const effectiveDuration = max(Number(duration) || 0, loopPeriod);
  const busyWindows = normalizeBusyWindows({ busy, speaking, holding, activity });
  const hasExplicitChanges = Array.isArray(changes) && changes.length > 0;
  const restTime = dwell != null ? max(1.2, Number(dwell)) : 3.8 + (hashSeed(`${seed}/dwell`) % 15) * 0.1;

  const segments = [];
  let curState = initialState;
  let cursor = 0;

  if (hasExplicitChanges) {
    // Process explicit user-specified changes in chronological order, expanding side switches through feet_down
    // and respecting busy/speaking/holding-drink quiet windows.
    const sorted = changes.slice().sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
    for (let i = 0; i < sorted.length; i++) {
      const ch = sorted[i];
      const toObj = typeof ch.to === 'string' ? { way: ch.to } : (ch.to || {});
      const req = {
        way: toObj.way ?? ch.way ?? curState.way,
        side: toObj.side ?? ch.side ?? curState.side,
        hands: toObj.hands ?? ch.hands ?? null,
        take: ch.take,
        pause: ch.pause,
      };
      const steps = expandTransitionSteps(figure, norm, curState, req, { seed: `${seed}/ex/${i}`, form });
      if (!steps) {
        warnings.push(`Skipped sitting change to "${req.way}" (${req.side}): does not fit on this seat.`);
        continue;
      }
      if (!steps.length) continue;

      let startAt = max(cursor + 0.05, Number(ch.at) || 0);
      const totalSpan = steps[steps.length - 1].offset + steps[steps.length - 1].take;
      const legCross = steps.some((st, idx) => involvesLegCross(idx === 0 ? curState.way : steps[idx - 1].toState.way, st.toState.way));
      if (legCross && busyWindows.length) {
        let hit = overlapsBusy(startAt, startAt + totalSpan, busyWindows);
        while (hit) {
          if (!Number.isFinite(hit[1])) { startAt = Infinity; break; }
          startAt = hit[1] + 0.20;
          hit = overlapsBusy(startAt, startAt + totalSpan, busyWindows);
        }
        if (!Number.isFinite(startAt) || (effectiveDuration > 0 && startAt + totalSpan > effectiveDuration - 0.15)) {
          warnings.push(`Suppressed leg change to "${req.way}" during busy/speaking/drinking window.`);
          continue;
        }
      }
      for (let si = 0; si < steps.length; si++) {
        const st = steps[si];
        const segAt = startAt + st.offset;
        const seg = buildChangeSegment(figure, norm, curState, st.toState, segAt, st.take, st.kind);
        segments.push(seg);
        curState = st.toState;
        cursor = segAt + st.take;
      }
    }
  } else if (effectiveDuration > restTime && changes !== false) {
    // Automatic unhurried posture changes for clips longer than this person's dwell/rest time.
    const isShortLoop = loopPeriod > 0 && effectiveDuration <= 11;
    const minHold = isShortLoop ? 1.15 : min(restTime, max(2.2, restTime * 0.72));
    const stagger = staggerOpt != null ? clamp(Number(staggerOpt), 0, 1) : ((hashSeed(`${seed}/stagger`) % 100) / 100);
    let tNow = isShortLoop ? 0.75 + stagger * 3.4 : min(restTime * (0.72 + 0.35 * stagger), max(1.6, effectiveDuration * 0.28));
    const endBuffer = loopPeriod > 0 ? 0.45 : 0.80;
    let stepIdx = 0;

    while (stepIdx < 8) {
      const returnNeeded = loopPeriod > 0 && (curState.way !== initialState.way || curState.side !== initialState.side || curState.handRest !== initialState.handRest);
      const returnTimeEst = returnNeeded
        ? (isCrossedWay(curState.way) && isCrossedWay(initialState.way) && (curState.side !== initialState.side || curState.way !== initialState.way)
            ? SITTING_CHANGE_TIMING.uncross + SITTING_CHANGE_TIMING.minSwitchPause + SITTING_CHANGE_TIMING.cross
            : defaultDurationFor(curState.way, curState.side, initialState.way, initialState.side))
        : 0;

      // Reserve enough time to close back to initialState if looping.
      const maxStartForNew = loopPeriod > 0
        ? effectiveDuration - endBuffer - SITTING_CHANGE_TIMING.cross - minHold - SITTING_CHANGE_TIMING.cross
        : effectiveDuration - endBuffer - SITTING_CHANGE_TIMING.cross;

      if (tNow > maxStartForNew && !(loopPeriod > 0 && stepIdx === 0 && effectiveDuration - endBuffer - tNow >= 3.4)) break;

      const cands = candidateNextStates(figure, norm, curState, occasion, seed, stepIdx, feetDownSide);
      let placed = false;
      for (let ci = 0; ci < cands.length; ci++) {
        const cand = cands[ci];
        const steps = expandTransitionSteps(figure, norm, curState, cand, { seed: `${seed}/auto/${stepIdx}/${ci}`, form });
        if (!steps || !steps.length) continue;
        const span = steps[steps.length - 1].offset + steps[steps.length - 1].take;
        const endState = steps[steps.length - 1].toState;

        // Estimate time needed to return from endState to initialState if looping.
        const retStepsEst = loopPeriod > 0 && (endState.way !== initialState.way || endState.side !== initialState.side || endState.handRest !== initialState.handRest)
          ? (isCrossedWay(endState.way) && isCrossedWay(initialState.way) && (endState.side !== initialState.side || endState.way !== initialState.way)
              ? SITTING_CHANGE_TIMING.uncross + SITTING_CHANGE_TIMING.minSwitchPause + SITTING_CHANGE_TIMING.cross
              : defaultDurationFor(endState.way, endState.side, initialState.way, initialState.side))
          : 0;
        const needEnd = span + (loopPeriod > 0 ? minHold + retStepsEst + endBuffer : endBuffer);

        const legCross = steps.some((st, idx) => involvesLegCross(idx === 0 ? curState.way : steps[idx - 1].toState.way, st.toState.way));
        let startAt = tNow;
        if (legCross && busyWindows.length) {
          let hit = overlapsBusy(startAt, startAt + span, busyWindows);
          while (hit) {
            if (!Number.isFinite(hit[1])) { startAt = Infinity; break; }
            startAt = hit[1] + 0.25;
            hit = overlapsBusy(startAt, startAt + span, busyWindows);
          }
        }
        if (!Number.isFinite(startAt) || startAt + needEnd > effectiveDuration + 1e-6) continue;

        // If looping, verify that returning to initialState won't be blocked by a busy window either.
        if (loopPeriod > 0 && retStepsEst > 0 && involvesLegCross(endState.way, initialState.way) && busyWindows.length) {
          const retStart = startAt + span + minHold;
          let rAt = retStart;
          let rHit = overlapsBusy(rAt, rAt + retStepsEst, busyWindows);
          while (rHit) {
            if (!Number.isFinite(rHit[1])) { rAt = Infinity; break; }
            rAt = rHit[1] + 0.25;
            rHit = overlapsBusy(rAt, rAt + retStepsEst, busyWindows);
          }
          if (!Number.isFinite(rAt) || rAt + retStepsEst + endBuffer > effectiveDuration + 1e-6) continue;
        }

        for (let si = 0; si < steps.length; si++) {
          const st = steps[si];
          const segAt = startAt + st.offset;
          segments.push(buildChangeSegment(figure, norm, curState, st.toState, segAt, st.take, st.kind));
          curState = st.toState;
          cursor = segAt + st.take;
        }
        placed = true;
        stepIdx++;
        const nextHold = isShortLoop ? minHold : restTime * (0.78 + 0.32 * ((hashSeed(`${seed}/h/${stepIdx}`) % 100) / 100));
        tNow = cursor + nextHold;
        break;
      }
      if (!placed) {
        void returnTimeEst;
        break;
      }
    }
  }

  // Seamless loop closure: return smoothly to exact initialState before loopPeriod.
  if (loopPeriod > 0 && (curState.way !== initialState.way || curState.side !== initialState.side || curState.handRest !== initialState.handRest)) {
    const needsMid = isCrossedWay(curState.way) && isCrossedWay(initialState.way) && (curState.side !== initialState.side || curState.way !== initialState.way);
    const steps = [];
    if (needsMid && !SITTING_WAYS[curState.way].floor && !SITTING_WAYS[initialState.way].floor) {
      const midState = buildState(figure, norm, 'feet_down', curState.side, { seed: `${seed}/loopmid`, form });
      if (midState) {
        const pause = SITTING_CHANGE_TIMING.minSwitchPause;
        steps.push({ toState: midState, take: SITTING_CHANGE_TIMING.uncross, kind: 'uncross', offset: 0 });
        steps.push({ toState: initialState, take: SITTING_CHANGE_TIMING.cross, kind: 'cross', offset: SITTING_CHANGE_TIMING.uncross + pause });
      }
    }
    if (!steps.length) {
      steps.push({
        toState: initialState,
        take: defaultDurationFor(curState.way, curState.side, initialState.way, initialState.side),
        kind: defaultChangeKind(curState.way, curState.side, initialState.way, initialState.side),
        offset: 0,
      });
    }
    const span = steps[steps.length - 1].offset + steps[steps.length - 1].take;
    let retAt = max(cursor + 0.50, loopPeriod - span - 0.55);
    const legCross = steps.some((st, idx) => involvesLegCross(idx === 0 ? curState.way : steps[idx - 1].toState.way, st.toState.way));
    if (legCross && busyWindows.length) {
      let hit = overlapsBusy(retAt, retAt + span, busyWindows);
      while (hit) {
        if (!Number.isFinite(hit[1])) { retAt = Infinity; break; }
        retAt = hit[1] + 0.20;
        hit = overlapsBusy(retAt, retAt + span, busyWindows);
      }
    }
    if (Number.isFinite(retAt) && retAt + span <= loopPeriod - 0.05) {
      for (let si = 0; si < steps.length; si++) {
        const st = steps[si];
        const segAt = retAt + st.offset;
        segments.push(buildChangeSegment(figure, norm, curState, st.toState, segAt, st.take, st.kind));
        curState = st.toState;
        cursor = segAt + st.take;
      }
    }
  }

  const useWeightShifts = weightShifts != null ? Boolean(weightShifts) : (effectiveDuration > 0 || segments.length > 0);
  return buildLivingPlan(figure, norm, initialState, segments, {
    duration: effectiveDuration,
    loopPeriod,
    seed,
    busyWindows,
    weightShifts: useWeightShifts,
    warnings,
    activity,
    occasion,
    form: check.form || null,
  });
}
