/**
 * NEngine Tea Choreography — sipping hot tea from a waisted glass, sugar and stirring
 *
 * `planTeaSip`, `planTeaStir` and `planTeaRest` return seek-safe plans on one clock in seconds
 * (`at`, `apply`, `events`); `planTeaSession` chains them. The glass stands on its saucer on a
 * table, or on a saucer the other hand holds. Right and left hands, seated and standing.
 *
 * The hold is its own grip: thumb against index near the rim, the middle finger under the index on
 * the neck, ring and little finger free, nothing on the hot belly.
 *
 * Timing. Healthy adults drinking from a glass take 1.21 s to reach and grasp, 1.15 s to the mouth,
 * 1.71 s at it, 1.77 s back and 1.00 s to return the hand; the reach peaks after 34% of its time and
 * the shoulder is 39 deg out at the mouth (Alt Murphy et al. 2006, n = 20). Gaze leads the hand by
 * 0.56 s (Land et al. 1999, tea making). Timed frame by frame on two openly licensed films: a man
 * with a small glass of tea and a saucer in the other hand (Wikimedia Commons, CC0) lowers it to
 * the chest in 0.7 to 0.8 s and keeps it there; a family meal of 1897 (public domain, transfer
 * speed uncertain) shows 0.8 s up, 0.9 to 1.0 s at the lips, 0.8 s down and 1.2 s before the next
 * sip. Natural sips of water are 16 ml, instructed ones 7 ml (Bennett et al. 2009); 8 ml is
 * assumed for hot tea. Stirring pace and blowing are working values.
 */

import * as T from '../core/three.js';
import { clamp, hash01, lerp, DEG } from '../core/math.js';
import { clonePose, resolveHandShape } from './figures.js';
import { createHandFrame, createHandJoints, createHandShapeBuffer, fingertipPadTo, handShapeFromJoints, HAND_JOINT_LIMITS, readHandShape, solveHandFrame, HAND_FORM } from './hand_model.js';
import { fitCylinderGrasp, fitPinchGrasp } from './hand_grasp.js';
import { createReachGrasp, planHandTransition } from './hand_motion.js';
import {
  MOUTH, SKULL, baseKey, chainPlans, comfortSpin, copyPose, createBodyFrames, createHold, createScore, definePropController,
  easiestKey, evalBodyFrames, pickUp, placeKey, rootSpace, smoothStroke, stemGap, poseKey, writeKey, bow,
} from './prop_choreography.js';
import { createPoseBuffer } from './pose_schema.js';
import { TEA_CAPACITY, TEA_GLASS, TEA_SPOON, teaGlassDistance, teaSaucerTop, teaSaucerUnder, teaTiltFor } from './tea_glass.js';
import { placeOf } from './smoking.js';

const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const Q = () => new T.Quaternion();
const UP = V(0, 1, 0), RIGHT = V(1, 0, 0);
const ML = 1e-6;

/** Supported realistic tulip tea-glass holds selectable via `hold`. */
export const TEA_HOLDS = Object.freeze(['pinch_rim', 'wrap_body', 'base_cupped', 'saucer_two_hand']);

/** Durations in seconds; `basis` in the header. */
export const TEA_TIMING = Object.freeze({
  look: 0.45, reach: 1.15, settle: 0.24, lift: 1.35, blow: 1.15, sip: 1.0, tilt: 0.5, swallow: 0.7, lower: 1.6, toChest: 1.0, rest: 0.3, release: 1.05,
  sipVolume: 8 * ML, stirTurn: 0.72, stirTurns: 6,
});

const reachEase = (u) => smoothStroke(u, 0.9);
const landEase = (u) => smoothStroke(u, 0.7);
const evenEase = (u) => smoothStroke(u, 0.15);

// ── Holds ────────────────────────────────────────────────────────────────────

// Gap in canonical metres between the balls of one digit and the glass fixed in the hand.
const _c = V(), _u = V(), _n1 = V();
function glassGap(frame, digit, scale, refY = TEA_GLASS.gripY) {
  const B = frame.balls;
  let gap = Infinity;
  for (let i = (digit * 16 + frame.form.from[digit]) * 4; i < (digit + 1) * 64; i += 4) {
    const x = B[i] - _c.x, y = B[i + 1] - _c.y, z = B[i + 2] - _c.z, h = x * _u.x + y * _u.y + z * _u.z;
    const rad = Math.sqrt(Math.max(0, x * x + y * y + z * z - h * h));
    gap = Math.min(gap, teaGlassDistance(rad * scale, refY + h * scale, 0) / scale - B[i + 3]);
  }
  return gap;
}

/**
 * Full-hand wrap around the upper waist & body of the tulip glass (all five digits conformed to
 * the exact waisted glass profile with `<= 1.0 mm` penetration and staying clear of the saucer rim).
 */
const fitTeaWrapHold = (slant) => (frame, figure) => {
  const scale = figure.scale, form = figure.hands?.[0]?.form || HAND_FORM;
  const fit = fitCylinderGrasp({ radius: 0.0262, half: 0.032, tilt: 12, arch: 12, figure });
  const joints = Float64Array.from(readHandShape(fit.shape, createHandJoints(), [0, 0, 0])), hand = createHandFrame(form);
  solveHandFrame(joints, hand);
  const ax = fit.object.axis, c = fit.object.center;
  _u.set(ax[0], ax[1], ax[2]).normalize();
  if (_u.x < 0) _u.negate();
  if (slant) _u.applyAxisAngle(_n1.set(0, 1, 0), slant).normalize();
  const yCenter = 0.060 + 0.006 * Math.max(0, scale - 1);
  _c.set(c[0], c[1], c[2]);
  const closeTo = (digit, joint, from, to) => {
    let lo = clamp(joints[joint] + from * DEG, HAND_JOINT_LIMITS[joint][0], HAND_JOINT_LIMITS[joint][1]);
    let hi = clamp(joints[joint] + to * DEG, HAND_JOINT_LIMITS[joint][0], HAND_JOINT_LIMITS[joint][1]);
    for (let k = 0; k < 24; k++) {
      joints[joint] = (lo + hi) * 0.5;
      solveHandFrame(joints, hand);
      if (glassGap(hand, digit, scale, yCenter) > 0.0005) lo = joints[joint]; else hi = joints[joint];
    }
    joints[joint] = lo;
    solveHandFrame(joints, hand);
  };
  for (let d = 1; d < 5; d++) closeTo(d, 4 * d, -32, 48);
  closeTo(0, 2, -32, 42);
  // If any primary grip digit still sits off the tulip waist, bend its PIP/IP joint smoothly to meet it.
  for (let d = 0; d < 3; d++) {
    if (glassGap(hand, d, scale, yCenter) > 0.0008) {
      closeTo(d, d === 0 ? 3 : 4 * d + 2, -10, 42);
    }
  }
  // Refine any digit that still sits slightly inside due to the flared tulip silhouette.
  for (let d = 0; d < 5; d++) {
    const g = glassGap(hand, d, scale, yCenter);
    if (g < 0.00035) {
      const J = d === 0 ? 1 : 4 * d;
      let lo = joints[J], hi = clamp(joints[J] + (d === 0 ? 22 : -22) * DEG, HAND_JOINT_LIMITS[J][0], HAND_JOINT_LIMITS[J][1]);
      for (let k = 0; k < 20; k++) {
        joints[J] = (lo + hi) * 0.5;
        solveHandFrame(joints, hand);
        if (glassGap(hand, d, scale, yCenter) < 0.0004) lo = joints[J]; else hi = joints[J];
      }
      joints[J] = hi;
      solveHandFrame(joints, hand);
    }
  }
  solveHandFrame(joints, hand);
  const dy = (TEA_GLASS.gripY - yCenter) / scale;
  const contact = [_c.x + _u.x * dy, _c.y + _u.y * dy, _c.z + _u.z * dy];
  const gaps = [0, 1, 2, 3, 4].map((d) => glassGap(hand, d, scale, yCenter) * scale);
  return { shape: handShapeFromJoints(joints, contact), object: fit.object, kind: 'glass', axis: [_u.x, _u.y, _u.z], toPalm: [0, 1, 0], gaps };
};

/**
 * Cupped lower-body/base hold: palm arched at a gentle slant so the four fingers & thumb cradle
 * the waisted belly just above the saucer rim (`<= 1.0 mm` penetration, clear of the dish).
 */
const fitTeaBaseHold = (slant) => (frame, figure) => {
  const scale = figure.scale, form = figure.hands?.[0]?.form || HAND_FORM;
  const fit = fitCylinderGrasp({ radius: 0.0268, half: 0.028, tilt: 22, arch: 20, curl: 22, figure });
  const joints = Float64Array.from(readHandShape(fit.shape, createHandJoints(), [0, 0, 0])), hand = createHandFrame(form);
  solveHandFrame(joints, hand);
  const ax = fit.object.axis, c = fit.object.center;
  _u.set(ax[0], ax[1], ax[2]).normalize();
  if (_u.x < 0) _u.negate();
  if (slant) _u.applyAxisAngle(_n1.set(0, 1, 0), slant).normalize();
  const yCenter = 0.062 + 0.009 * Math.max(0, scale - 1);
  _c.set(c[0], c[1], c[2]);
  const closeTo = (digit, joint, from, to) => {
    let lo = clamp(joints[joint] + from * DEG, HAND_JOINT_LIMITS[joint][0], HAND_JOINT_LIMITS[joint][1]);
    let hi = clamp(joints[joint] + to * DEG, HAND_JOINT_LIMITS[joint][0], HAND_JOINT_LIMITS[joint][1]);
    for (let k = 0; k < 24; k++) {
      joints[joint] = (lo + hi) * 0.5;
      solveHandFrame(joints, hand);
      if (glassGap(hand, digit, scale, yCenter) > 0.0005) lo = joints[joint]; else hi = joints[joint];
    }
    joints[joint] = lo;
    solveHandFrame(joints, hand);
  };
  for (let d = 1; d < 5; d++) closeTo(d, 4 * d, -32, 48);
  closeTo(0, 2, -32, 42);
  for (let d = 0; d < 3; d++) {
    if (glassGap(hand, d, scale, yCenter) > 0.0008) {
      closeTo(d, d === 0 ? 3 : 4 * d + 2, -10, 42);
    }
  }
  for (let d = 0; d < 5; d++) {
    const g = glassGap(hand, d, scale, yCenter);
    if (g < 0.00035) {
      const J = d === 0 ? 1 : 4 * d;
      let lo = joints[J], hi = clamp(joints[J] + (d === 0 ? 22 : -22) * DEG, HAND_JOINT_LIMITS[J][0], HAND_JOINT_LIMITS[J][1]);
      for (let k = 0; k < 20; k++) {
        joints[J] = (lo + hi) * 0.5;
        solveHandFrame(joints, hand);
        if (glassGap(hand, d, scale, yCenter) < 0.0004) lo = joints[J]; else hi = joints[J];
      }
      joints[J] = hi;
      solveHandFrame(joints, hand);
    }
  }
  solveHandFrame(joints, hand);
  const dy = (TEA_GLASS.gripY - yCenter) / scale;
  const contact = [_c.x + _u.x * dy, _c.y + _u.y * dy, _c.z + _u.z * dy];
  const gaps = [0, 1, 2, 3, 4].map((d) => glassGap(hand, d, scale, yCenter) * scale);
  return { shape: handShapeFromJoints(joints, contact), object: fit.object, kind: 'glass', axis: [_u.x, _u.y, _u.z], toPalm: [0, 1, 0], gaps };
};

/**
 * Thumb, index and middle finger round the neck of the glass, ring and little finger free. `slant`
 * turns the glass in the fingers about the line from thumb to index, so they can rise around it.
 */
const fitGlassHold = (slant) => (frame, figure) => {
  const scale = figure.scale, form = figure.hands?.[0]?.form || HAND_FORM;
  const fit = fitPinchGrasp({ thickness: TEA_GLASS.gripRadius * 2, style: 'chuck', figure }), slab = fit.object;
  const joints = Float64Array.from(readHandShape(fit.shape, createHandJoints(), [0, 0, 0])), hand = createHandFrame(form);
  solveHandFrame(joints, hand);
  // The glass stands across the fingertips with its rim on the side of the index finger.
  const P = hand.points, side = slab.across, sign = (P[21] - P[33]) * side[0] + (P[22] - P[34]) * side[1] + (P[23] - P[35]) * side[2] > 0 ? 1 : -1;
  _u.set(side[0], side[1], side[2]).multiplyScalar(sign).applyAxisAngle(_n1.set(slab.normal[0], slab.normal[1], slab.normal[2]), slant).normalize();
  _c.set(slab.center[0], slab.center[1], slab.center[2]);
  const close = (digit, joint, from, to, target = 0.00025) => {
    // Bend one joint until the digit just touches; `from` is open, `to` closed.
    let lo = joints[joint] + from * DEG, hi = joints[joint] + to * DEG;
    for (let k = 0; k < 22; k++) {
      joints[joint] = (lo + hi) / 2;
      solveHandFrame(joints, hand);
      if (glassGap(hand, digit, scale) > target) lo = joints[joint]; else hi = joints[joint];
    }
    joints[joint] = lo;
    solveHandFrame(joints, hand);
  };
  close(1, 4, -14, 26, 0.00038);
  close(2, 8, -14, 34, 0.00038);
  close(0, 2, -24, 30, 0.00065);
  // The free fingers stay in an easy curve, a little straighter toward the little finger.
  [[12, 12, 24, 14], [16, -10, 14, 8]].forEach(([j, mcp, pip, dip], k) => {
    joints[j] = mcp * DEG; joints[j + 2] = pip * DEG; joints[j + 3] = dip * DEG;
    for (let n = 0; n < 30; n++) {
      solveHandFrame(joints, hand);
      if (glassGap(hand, 3 + k, scale) > 0.004) break;
      joints[j] -= 2 * DEG;
    }
  });
  const contact = [_c.x, _c.y, _c.z], gaps = [0, 1, 2, 3, 4].map((d) => glassGap(hand, d, scale) * scale);
  return { shape: handShapeFromJoints(joints, contact), object: slab, kind: 'glass', axis: [_u.x, _u.y, _u.z], toPalm: slab.axis.map((v) => -v), gaps };
};

/**
 * Saucer on an open hand: palm up, the four fingers in an easy curve under the dish and the thumb
 * over the rim. The dish is lowered until the first finger carries it, then the others follow.
 */
function fitSaucerHold(frame, figure) {
  const scale = figure.scale, form = figure.hands?.[0]?.form || HAND_FORM, joints = createHandJoints(), hand = createHandFrame(form), B = hand.balls;
  [[13, 3, 20, 10], [11, 0, 22, 12], [15, -3, 24, 12], [22, -7, 26, 12]].forEach((q, f) => q.forEach((v, k) => { joints[4 + 4 * f + k] = v * DEG; }));
  [14, 34, 4, 8].forEach((v, k) => { joints[k] = v * DEG; });
  solveHandFrame(joints, hand);
  // Up out of the palm, leaning a little toward the fingertips, and the way from the web to the tips.
  const lean = 0.2, up = V(0, -Math.cos(lean), -Math.sin(lean)), out = V(0.12, 0, 1).addScaledVector(up, -V(0.12, 0, 1).dot(up)).normalize(), c = V(0.004, 0, 0.128), p = V();
  const place = (i) => { p.set(B[i], B[i + 1], B[i + 2]).sub(c); const h = p.dot(up); return [Math.sqrt(Math.max(0, p.lengthSq() - h * h)) * scale, h * scale, B[i + 3] * scale]; };
  const under = (digit) => {
    let gap = Infinity;
    for (let i = (digit * 16 + form.from[digit]) * 4; i < (digit + 1) * 64; i += 4) { const [rad, h, r] = place(i), low = teaSaucerUnder(rad); if (low < 1) gap = Math.min(gap, low - h - r); }
    return gap;
  };
  const least = () => Math.min(under(1), under(2), under(3), under(4));
  c.addScaledVector(up, 0.06);
  for (let k = 0; k < 12; k++) c.addScaledVector(up, -(least() - 0.0002) / scale);
  for (let d = 1; d < 5; d++) {
    // The remaining fingers rise to the dish.
    let lo = joints[4 * d], hi = lo + 24 * DEG;
    for (let k = 0; k < 20; k++) { joints[4 * d] = (lo + hi) / 2; solveHandFrame(joints, hand); if (under(d) > 0.0003) lo = joints[4 * d]; else hi = joints[4 * d]; }
    joints[4 * d] = lo;
  }
  // The thumb comes over the rim and rests on it.
  const over = () => {
    solveHandFrame(joints, hand);
    let gap = Infinity;
    for (let i = form.from[0] * 4; i < 64; i += 4) {
      const [rad, h, r] = place(i), top = teaSaucerTop(rad), low = teaSaucerUnder(rad);
      if (low < 1 && h > (top + low) / 2) gap = Math.min(gap, h - r - top); else if (low < 1) gap = Math.min(gap, -r - (h - low));
    }
    return gap;
  };
  const pad = new Float64Array(3), goal = V().copy(c).addScaledVector(out, -0.047 / scale).addScaledVector(up, (teaSaucerTop(0.047) + 0.0004) / scale).add(V(0.012, 0, 0));
  const miss = () => { const gap = over(); fingertipPadTo(hand, 0, pad); return p.set(pad[0], pad[1], pad[2]).distanceTo(goal) + 6 * Math.max(0, 0.0002 - gap) + 0.004 * (joints[2] ** 2 + joints[3] ** 2); };
  let best = miss();
  for (let step = 12 * DEG; step > 0.05 * DEG; step *= 0.6) for (let round = 0; round < 6; round++) for (let k = 0; k < 4; k++) for (const d of [step, -step]) {
    const was = joints[k];
    joints[k] = clamp(was + d, HAND_JOINT_LIMITS[k][0], HAND_JOINT_LIMITS[k][1]);
    const now = miss();
    if (now < best) best = now; else joints[k] = was;
  }
  solveHandFrame(joints, hand);
  const contact = V().copy(c).addScaledVector(out, -0.049 / scale).addScaledVector(up, 0.0125 / scale);
  return { shape: handShapeFromJoints(joints, contact.toArray()), object: null, kind: 'saucer', axis: up.toArray(), toPalm: out.clone().negate().toArray(), gaps: [over(), under(1), under(2), under(3), under(4)], miss: best };
}

/** A small thing between the tips of thumb, index and middle finger, the other two curled out of the way. */
function fitNip(frame, figure) {
  const form = figure.hands?.[0]?.form || HAND_FORM, fit = fitPinchGrasp({ thickness: frame.radius * 2, style: 'chuck', offset: 0.004, figure }), contact = fit.shape.contact;
  const joints = Float64Array.from(readHandShape(fit.shape, createHandJoints(), [0, 0, 0])), hand = createHandFrame(form), B = hand.balls;
  const apart = (d) => {
    // Clear of the thumb, the index and the thing between them.
    let gap = Infinity;
    solveHandFrame(joints, hand);
    for (let i = (d * 16 + form.from[d]) * 4; i < (d + 1) * 64; i += 4) {
      for (let k = 0; k < d * 64; k += 4) gap = Math.min(gap, Math.hypot(B[i] - B[k], B[i + 1] - B[k + 1], B[i + 2] - B[k + 2]) - B[i + 3] - B[k + 3] + (k < 64 ? 0 : 0.0018));
      gap = Math.min(gap, Math.hypot(B[i] - contact[0], B[i + 1] - contact[1], B[i + 2] - contact[2]) - B[i + 3] - 0.006);
    }
    return gap;
  };
  for (let d = 3; d < 5; d++) {
    // As far closed as the thumb leaves room for.
    for (let curl = 1; curl >= 0; curl -= 0.05) {
      joints[4 * d] = lerp(16, 34 + 5 * d, curl) * DEG; joints[4 * d + 2] = lerp(18, 50, curl) * DEG; joints[4 * d + 3] = lerp(10, 28, curl) * DEG;
      if (apart(d) > 0.0015) break;
    }
  }
  return { ...fit, shape: handShapeFromJoints(joints, contact), kind: 'pinch' };
}

/** Handle of the spoon between thumb and two fingers, leaving the fingertips at `turn` to their direction. */
const fitSpoonHold = (turn) => (frame, figure) => {
  const fit = fitPinchGrasp({ thickness: frame.radius * 2, style: 'chuck', offset: 0.004, figure }), o = fit.object, c = Math.cos(turn), n = Math.sin(turn);
  return { ...fit, kind: 'spoon', axis: o.axis.map((v, i) => -c * v + n * o.across[i]), toPalm: o.normal };
};

// Slants of the glass in the fingers: taken with the hand level, so the free fingers clear the saucer,
// and drunk from with the wrist low. On the way it swings between thumb and index.
const TAKE_SLANTS = Object.freeze([-0.06, -0.2, -0.4]), LIP_SLANTS = Object.freeze([0.04, 0.18, 0.32, 0.46]);
const WRAP_SLANTS = Object.freeze([0.08, 0.22, 0.36]);
const TEA_SWIVELS = Object.freeze([-1.15, -1, -0.86, -0.72, -0.58, -0.45, -0.3, -0.15, 0, 0.15, 0.3]);
const TEA_BODY_SWIVELS = Object.freeze([-1.15, -0.92, -0.72, -0.50, -0.30, -0.10, 0.08, 0.25, 0.45, 0.68, 0.92, 1.08]);
const _bq = Q(), _bp = V();

// Cost of a hand at the lips that touches the face or gets between rim and mouth.
function faceCost(figure, hand, hold, key, at, skullMargin = 0.008) {
  const s = figure.dims.scale, frame = solveHandFrame(readHandShape(hold.shape, createHandJoints(), [0, 0, 0]), createHandFrame(figure.hands?.[0]?.form || HAND_FORM));
  const c = hold.shape.contact, mirror = hand ? -1 : 1, B = frame.balls;
  _bq.set(key.quat[0], key.quat[1], key.quat[2], key.quat[3]);
  const rim = V(0, TEA_GLASS.height, -TEA_GLASS.rimRadius).applyQuaternion(at.quaternion).add(at.position);
  let cost = 0;
  const probe = (x, y, z, r) => {
    _bp.set((x - c[0]) * mirror, y - c[1], z - c[2]).multiplyScalar(s).applyQuaternion(_bq);
    _bp.x += key.pos[0]; _bp.y += key.pos[1]; _bp.z += key.pos[2];
    const k0 = Math.hypot(_bp.x / SKULL[0], _bp.y / SKULL[1], _bp.z / SKULL[2]) / s, k1 = Math.hypot(_bp.x / SKULL[0] ** 2, _bp.y / SKULL[1] ** 2, _bp.z / SKULL[2] ** 2) / s;
    cost = Math.max(cost, 320 * Math.max(0, skullMargin - (((k0 * (k0 - 1)) / k1) * s - r * s)), 180 * Math.max(0, 0.012 - (_bp.distanceTo(rim) - r * s)));
  };
  for (let i = 0; i < B.length; i += 4) probe(B[i], B[i + 1], B[i + 2], B[i + 3]);
  for (const z of [0, 0.03, 0.06]) for (const x of [-0.025, 0.025]) probe(x, 0, z, 0.016);
  return cost;
}

// ── Clearance ────────────────────────────────────────────────────────────────

const _k = V(), _e = V(), _was = V(), _now = V(), _mw = new T.Matrix4(), _inv = Q();
// Sleeve radius at the elbow and the cuff, and two rows of the palm, at `RIG.height`.
const SLEEVE = [0.051, 0.037], PALM = [[-0.024, 0.012], [0.024, 0.012], [-0.024, 0.045], [0.024, 0.045]];

/**
 * How deep the hand and forearm of the solved figure sit in the table, the saucer, a standing
 * glass or the hand under the saucer, in metres; zero when clear. `margin` asks for room around the hand. Returns `{ arm, hand, saucer, glass, other }`.
 */
function createClearance(figure, space, service, { table, depth, holding = null, checkSpoon = false }) {
  const s = figure.dims.scale, frames = [0, 1].map((h) => createHandFrame(figure.arms[h].rig.form ?? HAND_FORM)), joints = createHandJoints(), solved = [null, null];
  const saucer = service.saucer.position, glass = service.glass.position, top = saucer.y, front = V(...space.dir(0, 0, 1));
  const dish = checkSpoon && service.dish ? service.dish.position : null;
  const spoonA = checkSpoon && service.spoon ? V().copy(service.spoon.position) : null;
  const spoonB = spoonA ? V(0, TEA_SPOON.length, 0).applyQuaternion(service.spoon.quaternion).add(spoonA) : null;
  const spoonAB = spoonA ? V().subVectors(spoonB, spoonA) : null;
  const spoonLen2 = spoonAB ? spoonAB.lengthSq() : 1;
  const out = { arm: 0, hand: 0, saucer: 0, glass: 0, other: 0 };
  // Spheres of the hand that carries the saucer; it stays where it is.
  let still = null;
  if (holding && figure.arms[holding.hand].rig.articulated) {
    const before = figure.pose, pose = copyPose(createPoseBuffer(), holding.base), f = createBodyFrames();
    evalBodyFrames(figure, pose, f);
    writeKey(pose.hands[holding.hand], holding.key, f);
    figure.applyPose(pose);
    solveHandFrame(readHandShape(holding.key.shape, joints, [0, 0, 0]), frames[holding.hand]);
    still = Float64Array.from(frames[holding.hand].balls);
    toStage(holding.hand);
    for (let i = 0; i < still.length; i += 4) {
      _k.set(still[i] * (holding.hand ? -1 : 1), still[i + 1], still[i + 2]).applyMatrix4(_mw);
      still[i] = _k.x; still[i + 1] = _k.y; still[i + 2] = _k.z; still[i + 3] *= s;
    }
    if (before) figure.applyPose(before);
  }
  function toStage(hand) {
    const node = figure.arms[hand].rig.root;
    node.updateWorldMatrix(true, false);
    if (figure.root.parent) _mw.copy(figure.root.parent.matrixWorld).invert().multiply(node.matrixWorld); else _mw.copy(node.matrixWorld);
  }
  const overTable = (p) => table && (p.x - saucer.x) * front.x + (p.z - saucer.z) * front.z > -depth;
  const ball = (p, r, standing, skipDish) => {
    if (overTable(p)) out.hand = Math.max(out.hand, top + r - p.y);
    const d = Math.hypot(p.x - saucer.x, p.z - saucer.z);
    out.saucer = Math.max(out.saucer, saucer.y + teaSaucerTop(d) + r - p.y);
    if (dish && !skipDish) {
      const dd = Math.hypot(p.x - dish.x, p.z - dish.z);
      if (dd < 0.036 + r) {
        const topDish = dish.y + 0.034;
        const vert = topDish + r - p.y;
        const rad = 0.036 + r - dd;
        if (vert > 0 && rad > 0) out.saucer = Math.max(out.saucer, Math.min(vert, rad));
      }
    }
    if (spoonA && !skipDish) {
      const tx = p.x - spoonA.x, ty = p.y - spoonA.y, tz = p.z - spoonA.z;
      const u = clamp((tx * spoonAB.x + ty * spoonAB.y + tz * spoonAB.z) / spoonLen2, 0, 1);
      const sd = Math.hypot(tx - spoonAB.x * u, ty - spoonAB.y * u, tz - spoonAB.z * u);
      const sr = u < 0.14 ? 0.011 : 0.004;
      out.saucer = Math.max(out.saucer, sr + r - sd);
    }
    if (still) for (let i = 0; i < still.length; i += 4) {
      const x = p.x - still[i], y = p.y - still[i + 1], z = p.z - still[i + 2], q = r + still[i + 3];
      if (x * x + y * y + z * z < q * q) out.other = Math.max(out.other, q - Math.sqrt(x * x + y * y + z * z));
    }
    if (standing) out.glass = Math.max(out.glass, r - teaGlassDistance(p.x - glass.x, p.y - glass.y, p.z - glass.z));
  };
  return Object.assign((hand, shape, { standing = false, margin = 0, skipDish = false } = {}) => {
    const st = figure.state.hands[hand], rig = figure.arms[hand].rig, mirror = hand ? -1 : 1;
    out.arm = out.hand = out.saucer = out.glass = out.other = 0;
    for (let i = 0; i <= 6; i++) {
      _e.copy(st.elbow).lerp(st.wrist, i / 6);
      const armR = lerp(SLEEVE[0], SLEEVE[1], i / 6) * s;
      if (overTable(_e)) out.arm = Math.max(out.arm, top + armR - _e.y);
      if (dish && !skipDish) {
        const dd = Math.hypot(_e.x - dish.x, _e.z - dish.z);
        if (dd < 0.036 + armR) {
          const vert = dish.y + 0.034 + armR - _e.y;
          const rad = 0.036 + armR - dd;
          if (vert > 0 && rad > 0) out.saucer = Math.max(out.saucer, Math.min(vert, rad));
        }
      }
    }
    if (!rig.articulated) return out;
    if (solved[hand] !== shape || !Object.isFrozen(shape)) { solveHandFrame(readHandShape(shape, joints, [0, 0, 0]), frames[hand]); solved[hand] = shape; }
    toStage(hand);
    const B = frames[hand].balls;
    for (let i = 0; i < B.length; i += 4) ball(_k.set(B[i] * mirror, B[i + 1], B[i + 2]).applyMatrix4(_mw), B[i + 3] * s + margin, standing, skipDish);
    for (const [x, z] of PALM) ball(_k.set(x, 0, z).applyMatrix4(_mw), 0.014 * s + margin, standing, skipDish);
    return out;
  }, { frames });
}
// Writes the forward bend of a reach into a copy of the base pose.
function leanInto(out, base, lean) {
  copyPose(out, base);
  out.spine.pitch += lean;
  if (out.spineDistribution) { out.spineDistribution.lumbar.pitch += 0.42 * lean; out.spineDistribution.thoracic.pitch += 0.58 * lean; }
  return out;
}

// Extra lift and sideways bow with their cost, the smallest first.
const DETOURS = [0, 0.03, 0.06, 0.09, 0.12, 0.16, 0.2].flatMap((up) => [0, 0.03, -0.03, 0.06, -0.06, 0.1].map((aside) => [up, aside, 0.6 * up + 0.7 * Math.abs(aside)])).sort((a, b) => a[2] - b[2]);

/**
 * Lift and sideways bow, in metres, that take the hand from one key to the next clear of table,
 * saucer, glass and other hand: the smallest detour of a small set.
 */
function wayRound(m, from, to, { lean = 0, lift = 0.045, out = 0, standing = true, skew = 0, duration = 1, ease = evenEase, grasp = false, release = false, open = null } = {}) {
  const fig = m.figure, before = fig.pose, pose = leanInto(createPoseBuffer(), m.base, lean), frames = createBodyFrames(), h = m.hand, s = m.scale;
  evalBodyFrames(fig, pose, frames);
  const a = keyInStage(from, frames), b = keyInStage(to, frames), hand = pose.hands[h];
  // The fingers open on the way, so their real course counts, not only the two grips.
  const x = from.shape, y = to.shape, fingers = x === y ? null : grasp ? createReachGrasp({ from: x, grasp: y, duration, ...open }) : planHandTransition(x, y, { duration: release ? Math.min(duration, 0.35 * duration + 0.05) : duration }), shapes = createHandShapeBuffer();
  let best = null;
  for (const [up, aside, detour] of DETOURS) {
    if (best && detour >= best.cost) break;
    const L = lift + up, O = out + aside, arc = m.space.dir(O * s, L * s, 0);
    let cost = detour, length = 0;
    _was.copy(a.p);
    for (let i = 1; i < 28; i++) {
      const u = i / 28, w = ease(u), e = bow(w, skew), k = w < 0.5 ? from : to;

      writeKey(hand, k, frames);
      hand.pos[0] = lerp(a.p.x, b.p.x, w) + arc[0] * e; hand.pos[1] = lerp(a.p.y, b.p.y, w) + arc[1] * e; hand.pos[2] = lerp(a.p.z, b.p.z, w) + arc[2] * e;
      length += _was.distanceTo(_now.set(hand.pos[0], hand.pos[1], hand.pos[2]));
      _was.copy(_now);
      if (w < 0.004 || w > 0.996) continue;
      if (a.q && b.q) { _bq.copy(a.q).slerp(b.q, w); hand.quat = [_bq.x, _bq.y, _bq.z, _bq.w]; }
      hand.swivel = lerp(from.swivel, to.swivel, w);
      hand.floor = from.floor != null && to.floor != null ? lerp(from.floor, to.floor, w) : null;
      if (fingers) hand.shape = fingers.sample(u * duration, shapes);
      fig.applyPose(pose);
      const c = m.clearance(h, hand.shape, { standing, margin: m.saucer === 'hand' ? (w > 0.01 && w < 0.99 ? 0.018 : 0.005) : (w > 0.04 && w < 0.94 ? 0.005 : 0) });
      cost += 200 * (c.arm + c.hand + c.saucer + c.glass + c.other);
    }
    if (!best || cost < best.cost - 1e-9) best = { lift: L, out: O, skew, cost, length: length + _was.distanceTo(b.p) };
  }
  if (before) fig.applyPose(before);
  return best;
}
/** Moves the drinking hand to a key by the clear way round. */
function goRound(m, score, key, { at = score.time(m.hand), duration, ease, grasp = false, release = false, open = null, ...route }) {
  const { lift, out, skew, length } = wayRound(m, score.keyOf(m.hand), key, { ...route, duration, ease, grasp, release, open });
  return score.move(m.hand, key, { at, duration: Math.max(duration, (2.35 * length) / 0.58, Math.sqrt(3.6 * length + 9 * Math.abs(lift))), ease, grasp, release, open, lift, out, skew });
}
function keyInStage(k, frames) {
  const p = V(...k.pos), q = k.quat ? Q().set(...k.quat) : null;
  if (k.ref === 'head') { p.applyQuaternion(frames.headQ).add(frames.head); q?.premultiply(frames.headQ); }
  return { p, q };
}
const crowding = (c) => 420 * (c.arm + c.hand + c.saucer + c.glass + c.other);

// ── The drinker ──────────────────────────────────────────────────────────────

// How the head and trunk meet the glass: a slight bow, held through the sip.
const MEET = Object.freeze({ head: 0.1, trunk: 0.045 });

// Head frame and orientation of a level glass at the lips, for a base pose with the bow added.
function lipPlacement(figure, base, gap) {
  const pose = copyPose(createPoseBuffer(), base), f = createBodyFrames(), s = figure.dims.scale;
  pose.head.pitch += MEET.head;
  if (pose.spineDistribution) { pose.spineDistribution.lumbar.pitch += 0.42 * MEET.trunk; pose.spineDistribution.thoracic.pitch += 0.58 * MEET.trunk; } else pose.spine.pitch += MEET.trunk;
  pose.spine.pitch += pose.spineDistribution ? MEET.trunk : 0;
  evalBodyFrames(figure, pose, f);
  const facing = V(0, 0, 1).applyQuaternion(f.headQ), level = Q().setFromAxisAngle(UP, Math.atan2(facing.x, facing.z)), inHead = f.headQ.clone().invert().multiply(level);
  const lip = V(MOUTH[0] * s, MOUTH[1] * s, MOUTH[2] * s + gap), rim = V(0, TEA_GLASS.height, -TEA_GLASS.rimRadius);
  return { position: lip.clone().sub(rim.applyQuaternion(inHead)), quaternion: inHead, level };
}

// The same place with the glass tipped toward the drinker about the rim at the lips.
function tipAbout(at, angle) {
  const rim = V(0, TEA_GLASS.height, -TEA_GLASS.rimRadius), quaternion = at.quaternion.clone().multiply(Q().setFromAxisAngle(RIGHT, -angle));
  return { quaternion, position: at.position.clone().add(rim.clone().applyQuaternion(at.quaternion)).sub(rim.applyQuaternion(quaternion)) };
}

// The trunk goes along with a reach (33 mm measured in drinking) and further for a far one, so the
// elbow never locks. `make(leaned)` returns keys for the leaned base; result `{ lean, keys }`.
function leanWith(figure, base, make, least = 0.05) {
  const leaned = copyPose(createPoseBuffer(), base);
  for (let lean = least; ; lean += 0.05) {
    const keys = make(leanInto(leaned, base, lean));
    if (keys.every((k) => k.reach < 0.94)) return { lean, keys };
    if (lean > 0.45) {
      if (keys.some((k) => k.reach > 0.995)) throw new RangeError('tea: the service is out of reach from this pose');
      return { lean, keys };
    }
  }
}

/**
 * Set-up shared by the tea plans: how the glass sits in the hand, at the lips and on the saucer.
 *
 *   set        from `createTeaSet`
 *   hand       0 right, 1 left, the drinking hand
 *   saucer     'table' (the service stays where `set.home` has it) or 'hand' (the other hand holds it)
 *   hold       'pinch_rim' (default) | 'wrap_body' | 'base_cupped' | 'saucer_two_hand'
 *   saucerHand true enables active second-hand saucer support under the glass during lifting & sipping
 *   depth      table top between the saucer and the edge at the drinker, in metres
 */
export function createTeaDrinker(figure, base, { set, hand = 0, saucer = null, hold: holdOpt = null, saucerHand: saucerHandOpt = false, depth = 0.38 } = {}) {
  if (!set?.glass || !set.home) throw new RangeError('createTeaDrinker: expected a tea set from createTeaSet');
  if (hand !== 0 && hand !== 1) throw new RangeError('createTeaDrinker: hand must be 0 or 1');
  const holdStyle = holdOpt ?? 'pinch_rim';
  if (!TEA_HOLDS.includes(holdStyle)) {
    throw new RangeError(`createTeaDrinker: unknown hold "${holdStyle}" (expected ${TEA_HOLDS.join(', ')})`);
  }
  const saucerHand = Boolean(saucerHandOpt || holdStyle === 'saucer_two_hand');
  const resolvedSaucer = saucer ?? (saucerHand ? 'hand' : 'table');
  if (resolvedSaucer !== 'table' && resolvedSaucer !== 'hand') throw new RangeError("createTeaDrinker: saucer must be 'table' or 'hand'");
  const useBody = Boolean(figure.garments?.rest || holdOpt != null || saucerHand);
  const bodyOpt = useBody ? 2800 : false;
  const swivels = useBody ? TEA_BODY_SWIVELS : TEA_SWIVELS;
  const s = figure.dims.scale, other = 1 - hand, space = rootSpace(base, hand), side = hand ? 1 : -1;
  let service = set.home, saucerHold = null, saucerKey = null, saucerLiftKey = null;
  if (resolvedSaucer === 'hand') {
    // The saucer is carried level in front of the lower chest on the side of the free hand.
    saucerHold = createHold(figure, other, set.saucer, 'edge', { fitter: fitSaucerHold });
    const os = rootSpace(base, other);
    const coatExtra = useBody ? 0.032 * Math.max(0, (figure.build ?? 1) - 0.85) : 0;
    const latX = (useBody ? 0.175 + 0.03 * Math.max(0, (figure.build ?? 1) - 0.9) : 0.075) * s;
    const fwdZ = (useBody ? 0.375 + coatExtra : 0.31) * s;
    const p = os.point(latX, base.hips.dy + 0.235 * s, fwdZ), keys = [], turns = [];
    for (let i = 0; i < 16; i++) { const q = Q().setFromAxisAngle(UP, (i * Math.PI) / 8); turns.push(q); keys.push(placeKey(saucerHold, p, q)); }
    // Carried from below: palm up, the grip on the near side of the free hand.
    saucerKey = easiestKey(figure, base, other, keys, {
      swivels,
      body: bodyOpt,
      prefer: (i) => { const back = V(0, 1, 0).applyQuaternion(Q().set(...keys[i].quat)); return 9 * Math.max(0, 0.55 + back.y); },
    });
    const q = turns[saucerKey.index];
    const yaw = 2 * Math.atan2(q.y, q.w);
    // Glass and spoon travel on the saucer; orient spoon on the far rim clear of the supporting hand.
    service = Object.freeze({ ...set.layout(p.x, p.y, p.z, saucerHand ? yaw + Math.PI * 0.55 : yaw), dish: set.home.dish, cubes: set.home.cubes });
    if (saucerHand) {
      // Elevated saucer-support key tracked smoothly beneath the glass during lift & sip.
      const pLift = os.point(latX, base.hips.dy + 0.275 * s, fwdZ + 0.015 * s);
      const liftKeys = [placeKey(saucerHold, pLift, q)];
      saucerLiftKey = easiestKey(figure, base, other, liftKeys, { swivels, body: bodyOpt });
    }
  }
  const clearance = createClearance(figure, space, service, { table: resolvedSaucer === 'table', depth, holding: saucerKey && { hand: other, key: saucerKey, base }, checkSpoon: useBody && resolvedSaucer === 'table' });
  const freeArm = (_, h, k) => crowding(clearance(h, k.shape));
  // Over a table the elbow stays on top of it: from the lap or the edge it is let up gradually.
  const floor = resolvedSaucer === 'table' ? service.saucer.position.y + 0.047 * s : null, over = { floor };
  const at = lipPlacement(figure, base, 0.0012);
  // Every way round the glass and several slants of it in the fingers; the easiest arm wins over the
  // level glass and one tipped for a half-empty sip, as long as the hand clears the face and no finger
  // comes between the rim and the lips.
  const tipped = tipAbout(at, 0.6);
  // A round glass may stand at any turn, so the hand takes it at the easiest one.
  const seats = Array.from({ length: 24 }, (_, i) => Object.freeze({ position: service.glass.position, quaternion: Q().setFromAxisAngle(UP, (i * Math.PI) / 12) }));
  const lipYaw = V(1, 0, 0).applyQuaternion(at.level), lipTurn = Math.atan2(-lipYaw.z, lipYaw.x);
  const easiestTake = (h, from) => easiestKey(figure, from, hand, seats.map((p) => placeKey(h, p.position, p.quaternion, over)), {
    swivels,
    body: bodyOpt,
    solved: (_, h, k) => crowding(clearance(h, k.shape, { margin: 0.007 })),
    prefer: (i) => 0.12 * Math.abs(Math.atan2(Math.sin((i * Math.PI) / 12 - lipTurn), Math.cos((i * Math.PI) / 12 - lipTurn))),
  });

  const isPinch = holdStyle === 'pinch_rim' || holdStyle === 'saucer_two_hand';
  const fitterOf = holdStyle === 'wrap_body' ? fitTeaWrapHold : holdStyle === 'base_cupped' ? fitTeaBaseHold : fitGlassHold;
  const lipSlants = isPinch ? (useBody ? [0.04, 0.18] : LIP_SLANTS) : WRAP_SLANTS;
  const takeSlants = isPinch ? (useBody ? [-0.06, -0.2] : TAKE_SLANTS) : WRAP_SLANTS;

  let hold = null, lips = null, slanted = 0, least = Infinity;
  for (const slant of lipSlants) {
    const h = createHold(figure, hand, set.glass, 'rim', { fitter: fitterOf(slant) });
    if (isPinch && Math.min(h.fit.gaps[3], h.fit.gaps[4]) < 0.0045) continue;
    const at_ = (spin, p = at) => { h.setSpin(spin); return Object.freeze({ ...placeKey(h, p.position, p.quaternion, over), ref: 'head' }); };
    const found = comfortSpin(figure, base, hand, (spin) => [at_(spin), at_(spin, tipped)], {
      spins: Array.from({ length: 20 }, (_, i) => (i * Math.PI) / 10),
      swivels,
      body: bodyOpt,
      prefer: (spin) => (isPinch
        ? faceCost(figure, hand, h, at_(spin), at, 0.008)
        : Math.max(faceCost(figure, hand, h, at_(spin), at, 0.024), faceCost(figure, hand, h, at_(spin, tipped), tipped, 0.024))),
      solved: freeArm,
    });
    const mouthward = Object.freeze({ ...at_(found.spin), swivel: found.swivel, strain: found.cost });
    if (found.cost < least) { least = found.cost; hold = h; lips = mouthward; slanted = slant; }
  }
  let grab = null;
  if (isPinch) {
    least = Infinity;
    for (const slant of takeSlants) {
      const h = createHold(figure, hand, set.glass, 'rim', { fitter: fitterOf(slant), spin: hold.spin }), total = easiestTake(h, base).strain + (useBody ? 1.4 : 0.8) * (slanted - slant);
      if (total < least) { least = total; grab = h; }
    }
  } else {
    // Full-hand body/base wraps keep one continuous fitted grip from take through sip (zero mid-air regrip clipping).
    grab = hold;
  }

  const { lean, keys: [take] } = leanWith(figure, base, (leaned) => [easiestTake(grab, leaned)]);
  const seat = seats[take.index];
  const chestAt = space.point(0.045 * s, base.hips.dy + 0.33 * s, (useBody ? 0.30 : 0.27) * s);
  const chest = easiestKey(figure, base, hand, [-0.3, 0, 0.3].map((a) => placeKey(hold, chestAt, at.level.clone().premultiply(Q().setFromAxisAngle(UP, a)), over)), { swivels, body: bodyOpt });
  const before = figure.pose;
  figure.applyPose(base);
  const home = Object.freeze({ ...baseKey(base, hand), ...(floor == null || base.hands[hand].floor != null ? {} : { floor: figure.state.hands[hand].elbow.y - 0.4 }) });
  if (before) figure.applyPose(before);
  return Object.freeze({
    figure, base, set, hand, other, home, floor, side, space, scale: s, hold, grab, lips, take, lean, seat, chest,
    service, clearance, saucer: resolvedSaucer, saucerHold, saucerKey, saucerLiftKey, saucerHand, holdStyle, level: at.level,
  });
}

// Sine of the angle between the upper arm and the sagittal plane.
function elbowOut(figure, hand, space) {
  const st = figure.state.hands[hand], d = space.dir(1, 0, 0);
  return ((st.elbow.x - st.shoulder.x) * d[0] + (st.elbow.z - st.shoulder.z) * d[2]) / st.elbow.distanceTo(st.shoulder);
}

/**
 * Base pose with both hands on the table beside the service, palms down, forearms over the edge.
 * Start the tea from it wherever the knees are under the table: a hand in the lap would have to come
 * up through the top. Same `set` and `depth` as `createTeaDrinker`.
 */
export function teaReadyPose(figure, base, { set, depth = 0.38, spread = 0.17 } = {}) {
  if (!set?.home) throw new RangeError('teaReadyPose: expected a tea set from createTeaSet');
  const out = clonePose(base), before = figure.pose, s = figure.dims.scale, frames = createBodyFrames(), shape = resolveHandShape('relaxed'), at = set.home.saucer.position;
  evalBodyFrames(figure, base, frames);
  for (const hand of [0, 1]) {
    const space = rootSpace(base, hand), clear = createClearance(figure, space, set.home, { table: true, depth, checkSpoon: Boolean(figure.garments?.rest) }), front = V(...space.dir(0, 0, 1)), root = base.root;
    const near = (at.x - root.x) * front.x + (at.z - root.z) * front.z - depth, keys = [];
    for (const turn of [0.15, 0.4, 0.65]) for (const roll of [0, 0.2, 0.4]) for (const x of [spread, spread + 0.05]) for (const z of [0.1, 0.16, 0.22, 0.28]) {
      const fingers = space.dir(-Math.sin(turn), 0.04, Math.cos(turn)), palm = space.dir(-Math.sin(roll), -Math.cos(roll), 0), p = space.point(x * s, 0, near + z * s);
      const mitt = !figure.arms[hand].rig.articulated;
      p.y = at.y + (mitt ? 0.045 * s : 0.004);
      let key = poseKey(p, fingers, palm, { shape, floor: at.y + 0.047 * s });
      // Lowered until the hand just lies on the top.
      for (let k = 0; k < 4 && !mitt; k++) {
        writeKey(out.hands[hand], key, frames);
        figure.applyPose(out);
        const c = clear(hand, shape), sink = c.hand > 0 ? c.hand : -0.004;
        if (k === 3 && c.hand <= 0.0004) break;
        p.y += sink + (c.hand > 0 ? 0.0002 : 0);
        key = poseKey(p, fingers, palm, { shape, floor: at.y + 0.047 * s });
      }
      keys.push(key);
    }
    const best = easiestKey(figure, base, hand, keys, { swivels: TEA_SWIVELS, solved: (_, h, k) => crowding(clear(h, k.shape)) + 420 * clear(h, k.shape, { margin: 0.02 }).saucer + 40 * Math.max(0, elbowOut(figure, h, space) - 0.6) ** 2 });
    writeKey(out.hands[hand], best, frames);
  }
  if (before) figure.applyPose(before);
  return out;
}

const drinkerOf = (figure, base, o) => o.drinker ?? createTeaDrinker(figure, base, o);
// Unhurried variation between repeats: about 7% of a duration, a third of a small offset.
const vary = (seed) => { let n = 0; return (v, share = 0.07) => v * (1 + share * (2 * hash01(seed, 11 + 7 * n++) - 1)); };

// Time for a stroke that peaks near `peak` m/s: 0.6 for the empty hand, 0.45 with the glass in it.
// Measured peaks are 0.55 to 0.65 and 0.23 to 0.27 m/s over shorter paths (Alt Murphy et al. 2006).
const unhurried = (score, hand, key, least, peak = 0.6) => Math.max(least, 0.9 * score.paceTo(hand, key), (2.45 * score.pathTo(hand, key)) / peak);
const CARRIED = 0.45;
// Small things beside other things: the hand opens less than for a free object and closes earlier.
const OPEN = Object.freeze({ glass: { overshoot: 0.016, peak: 0.66 }, sugar: { overshoot: 0.014, peak: 0.66 }, spoon: { overshoot: 0.012, peak: 0.62 } });

function begin(m, holding, restless = null) {
  const from = [null, null];
  from[m.hand] = holding ? m.chest : m.home;
  if (m.saucerKey) from[m.other] = m.saucerKey;
  const score = createScore(m.figure, m.base, { from });
  if (m.saucerHold) score.prop(m.set.saucer, 0, { hold: m.saucerHold }); else score.prop(m.set.saucer, 0, { rest: m.service.saucer });
  score.prop(m.set.spoon, 0, { rest: m.service.spoon });
  m.set.cubes.forEach((c, i) => score.prop(c, 0, restless?.dissolved ? { hidden: true } : { rest: m.service.cubes[i] }));
  score.prop(m.set.glass, 0, holding ? { hold: m.hold } : { rest: m.seat });
  return score;
}

const _gq = Q();
// The tea stays level whatever the solved hand does with the glass.
const pourTea = (m, volume) => (t, glass) => { glass.userData.api.setTea(volume(t), _gq.copy(glass.quaternion)); };

// ── Sip ──────────────────────────────────────────────────────────────────────

/**
 * One sip. The eyes and head go to the glass first; the hand follows in a slight arc, closes on the
 * way and settles before it lifts. The glass travels level, the head bows a little to meet it, and
 * the tilt is just what the tea still in it needs. Then a pause for the swallow, and a slow, soft
 * set-down with a rest before the fingers let go.
 *
 *   from, to   'saucer' or 'chest': where the glass starts and ends
 *   volume     tea in the glass at the start, cubic metres (default: what the set holds)
 *   sip        amount taken; `test: true` takes a cautious 2 ml and `blow` breaths cool it first
 *   seed       varies pace and path slightly, so no two sips are the same
 */
export function planTeaSip(figure, base, opts = {}) {
  const m = drinkerOf(figure, base, opts), D = TEA_TIMING, seed = opts.seed ?? 1, v = vary(seed), h = m.hand, s = m.scale;
  const { from = 'saucer', to = 'saucer', blow = 0, test = false, sugared = false } = opts;
  if (!['saucer', 'chest'].includes(from) || !['saucer', 'chest'].includes(to)) throw new RangeError("planTeaSip: from and to are 'saucer' or 'chest'");
  const volume = opts.volume ?? m.set.glass.userData.info.volume, taken = Math.min(volume, opts.sip ?? v(test ? 2 * ML : D.sipVolume, 0.15)), left = volume - taken;
  const score = begin(m, from === 'chest', { dissolved: sugared }), sp = m.space;
  const body = (name, value, a, b, ease = evenEase) => score.body(name, value, a, b, ease);
  let t = 0;
  if (from === 'saucer') {
    // Eyes and head lead the hand.
    const g = m.seat.position, f = score.frames.head, dir = V(g.x - f.x, 0, g.z - f.z), facing = V(...sp.dir(0, 0, 1));
    const yaw = clamp(Math.atan2(facing.z * dir.x - facing.x * dir.z, facing.x * dir.x + facing.z * dir.z), -0.6, 0.6);
    body('head.yaw', 0.55 * yaw, 0, 0.6);
    body('head.pitch', 0.2, 0.04, 0.66);
    t = v(D.look, 0.12);
    const setOff = t;
    score.mark('reach', t);
    const handOut = 0.052 + 0.08 * Math.max(0, (figure.build ?? 1) - 1.0);
    goRound(m, score, m.take, { at: t, duration: unhurried(score, h, m.take, v(D.reach)), grasp: true, open: m.saucer === 'hand' ? { overshoot: 0.020, peak: 0.58 } : OPEN.glass, lean: m.lean, lift: m.saucer === 'hand' ? 0.165 : v(0.045, 0.2), out: m.saucer === 'hand' ? handOut : 0.018, skew: m.saucer === 'hand' ? 0.82 : 0.6, ease: reachEase });
    t = score.time(h);
    body('spine.pitch', m.lean, setOff + 0.1, t - 0.1);
    score.mark('grasp', t);
    score.prop(m.set.glass, t, { hold: m.grab });
    score.wait(h, v(D.settle, 0.15));
  }
  // Up and in: off the saucer first, then to a point just short of the lips.
  const up = score.time(h), cooling = blow > 0, near = cooling ? 0.055 : 0;
  const lifted = unhurried(score, h, m.lips, v(from === 'chest' ? 0.95 : D.lift), CARRIED);
  const shy = near ? Object.freeze({ ...m.lips, pos: Object.freeze([m.lips.pos[0], m.lips.pos[1] - 0.028 * s, m.lips.pos[2] + near * s]) }) : m.lips;
  score.mark('lift', up, lifted);
  if (from === 'saucer') score.prop(m.set.glass, up, { hold: m.hold, regrip: { from: m.grab.toProp, duration: lifted, ease: evenEase } });
  score.move(h, shy, { duration: lifted, lift: from === 'chest' ? 0.004 : 0.03, ahead: v(0.035, 0.25), out: 0.012, ease: evenEase });
  body('head.pitch', MEET.head, up + 0.1, up + 0.8 * lifted);
  if (from === 'saucer') body('head.yaw', 0, up + 0.1, up + 0.8 * lifted);
  body('spine.pitch', MEET.trunk, up + 0.05, up + 0.8 * lifted);
  if (cooling) {
    for (let k = 0; k < blow; k++) {
      const a = score.time(h) + 0.12, d = v(D.blow, 0.1);
      body('chestLift', 0.006, a - 0.12, a + 0.32);
      score.mark('blow', a + 0.34, d - 0.4);
      body('chestLift', -0.001, a + 0.34, a + d);
      score.wait(h, d + 0.18);
    }
    body('chestLift', 0, score.time(h) + 0.02, score.time(h) + 0.6);
    score.move(h, m.lips, { duration: v(0.55), ease: evenEase });
  }

  // At the lips the glass turns about the rim: quickly to the tea, then slowly after its level.
  const on = score.time(h), full = teaTiltFor(volume) + 0.02, end = teaTiltFor(left) + 0.03, tilted = Math.max(full, end), ramp = v(D.tilt) * (0.78 + 0.55 * tilted), draw = v(test ? 0.45 : D.sip, 0.1), start = on + 0.1, drink = start + 0.72 * ramp, stop = drink + draw, off = stop + 0.92 * ramp;
  // Past an easy wrist and to keep the far rim off the nose, the head goes back with the glass.
  const back = clamp(0.52 * (tilted - 0.45), 0, 0.45);
  const inTime = (x) => evenEase((x - start) / ramp), outTime = (x) => evenEase((x - stop) / (off - stop));
  const drained = (x) => smoothStroke((x - drink) / draw, 0);
  const tiltAt = (x) => lerp(full, end, drained(x)) * inTime(x) * (1 - outTime(x));
  if (back > 0) body('head.pitch', MEET.head - back, start, start + ramp);
  const rim = V(0, TEA_GLASS.height, -TEA_GLASS.rimRadius).sub(m.hold.at), arm = V(), turn = Q(), prop = Q();
  score.mark('contact', on, off - on);
  score.mark('drink', drink, draw, { volume: taken });
  score.wait(h, off - on + 0.12, {
    overlay(u, local, p, q) {
      const x = on + local, lean = tiltAt(x) - back * inTime(x) * (1 - outTime(x));
      if (lean === 0) return;
      prop.copy(q).multiply(m.hold.toProp);
      p.add(arm.copy(rim).applyQuaternion(prop));
      prop.multiply(turn.setFromAxisAngle(RIGHT, -lean));
      p.sub(arm.copy(rim).applyQuaternion(prop));
      q.copy(prop).multiply(m.hold.toHand);
    },
  });
  if (back > 0) body('head.pitch', MEET.head, stop, off);

  // Off the lips to a hand's breadth, a swallow, and down.
  const gone = score.time(h), clear = Object.freeze({ ...m.lips, pos: Object.freeze([m.lips.pos[0], m.lips.pos[1] - 0.05 * s, m.lips.pos[2] + 0.075 * s]) });
  const swallow = v(D.swallow, 0.12);
  score.move(h, clear, { duration: v(0.62), ease: evenEase });
  score.mark('swallow', gone + 0.35, swallow);
  body('head.pitch', 0.05, gone + 0.1, gone + 0.75);
  body('head.pitch', 0.075, gone + 0.8, gone + 1.05);
  score.wait(h, Math.max(0.12, swallow - 0.28));
  const down = score.time(h), nod = Math.max(down + 0.12, gone + 1.05), home = to === 'chest' ? m.chest : m.take, T1 = unhurried(score, h, home, v(to === 'chest' ? D.toChest : D.lower), CARRIED);
  score.mark('lower', down, T1);
  if (to === 'saucer') score.prop(m.set.glass, down, { hold: m.grab, regrip: { from: m.hold.toProp, duration: T1, ease: landEase } });
  score.move(h, home, { duration: T1, lift: to === 'chest' ? 0 : v(0.04, 0.2), ahead: 0.02, ease: landEase });
  const landed = score.time(h);
  if (to === 'saucer') {
    body('head.pitch', 0.17, nod, nod + 0.7);
    body('spine.pitch', m.lean, down + 0.3 * T1, landed - 0.05);
    score.mark('land', landed);
    score.wait(h, v(D.rest, 0.15));
    const freed = score.time(h);
    score.prop(m.set.glass, freed - 0.12, { rest: m.seat });
    score.mark('release', freed);
    goRound(m, score, m.home, { duration: unhurried(score, h, m.home, v(D.release)), release: true, lean: 0.5 * m.lean, lift: m.saucer === 'hand' ? 0.105 : 0.035, out: m.saucer === 'hand' ? 0.035 : 0.02, skew: m.saucer === 'hand' ? -0.78 : -0.6, ease: reachEase });
    body('head.pitch', 0, freed + 0.05, freed + 0.85);
    body('spine.pitch', 0, freed + 0.1, freed + 1.1);
  } else {
    body('head.pitch', 0, nod, nod + 0.8);
    body('spine.pitch', 0, down, down + 1);
    score.wait(h, 0.25);
  }
  if (m.saucerHand && m.saucerLiftKey) {
    // Active second-hand saucer support: gently raise the saucer beneath the lifted glass during
    // sipping and lower it smoothly back to the rest height before the glass lands on it.
    const saucerUpStart = up + 0.25 * lifted;
    const saucerUpDur = Math.max(0.75, 0.75 * lifted);
    score.move(m.other, m.saucerLiftKey, { at: saucerUpStart, duration: saucerUpDur, ease: evenEase });
    const saucerBackStart = Math.max(score.time(m.other) + 0.1, down);
    const saucerBackDur = Math.max(0.75, T1 * 0.88);
    score.move(m.other, m.saucerKey, { at: saucerBackStart, duration: saucerBackDur, ease: landEase });
    // Keep the spoon resting cleanly on the moving saucer throughout the lift & sip.
    const dPos = m.service.spoon.position.clone().sub(m.service.saucer.position);
    const invQ = m.service.saucer.quaternion.clone().invert();
    dPos.applyQuaternion(invQ);
    const dQ = invQ.clone().multiply(m.service.spoon.quaternion);
    score.drive(m.set.spoon, (_t, spoon) => {
      spoon.position.copy(dPos).applyQuaternion(m.set.saucer.quaternion).add(m.set.saucer.position);
      spoon.quaternion.copy(m.set.saucer.quaternion).multiply(dQ);
    });
  }
  const tea = (x) => volume - taken * drained(x);
  score.drive(m.set.glass, pourTea(m, tea));
  const total = Math.max(score.time(h), landed + (to === 'saucer' ? 1.8 : 1.1));
  return score.finish('poseTeaSip', { duration: total, info: { drinker: m, volume: left, taken, tilt: tilted, tea, tiltAt, contact: [start + ramp, stop], from, to } });
}

// ── Holding ──────────────────────────────────────────────────────────────────

/** Holds the glass at the chest between sips, or waits with it on the saucer (`at: 'saucer'`). */
export function planTeaRest(figure, base, opts = {}) {
  const m = drinkerOf(figure, base, opts), { at = 'chest', duration = 3, seed = 5, sugared = false } = opts, volume = opts.volume ?? m.set.glass.userData.info.volume;
  if (!(duration >= 1)) throw new RangeError('planTeaRest: duration must be at least 1 s');
  const score = begin(m, at === 'chest', { dissolved: sugared }), h = m.hand, s = m.scale;
  const rate = 2 * Math.PI * (0.16 + 0.05 * hash01(seed, 3)), phase = 2 * Math.PI * hash01(seed, 4);
  // A held glass is never quite still: a few millimetres, eased in and out at the joins.
  score.wait(h, duration, at === 'chest' ? {
    overlay(u, t, p) {
      const w = smoothStroke(Math.min(t, duration - t) / 0.9);
      p.y += 0.0028 * s * w * Math.sin(rate * t + phase);
      p.x += 0.0018 * s * w * Math.sin(0.71 * rate * t + 1.7 * phase);
    },
  } : {});
  for (let k = 0, t = 0.4; t + 1.6 < duration; k++, t += 2.6) {
    const to = t + 4.2 < duration ? (hash01(seed, 30 + k) - 0.5) * 0.3 : 0;
    score.body('head.yaw', to, t, t + 0.9, evenEase);
  }
  score.drive(m.set.glass, pourTea(m, () => volume));
  return score.finish('poseTeaRest', { duration, info: { drinker: m, volume } });
}

// ── Sugar and stirring ───────────────────────────────────────────────────────

/** Drops the sugar in one cube at a time, stirs with the small spoon in uneven circles and lays it back. */
export function planTeaStir(figure, base, opts = {}) {
  const m = drinkerOf(figure, base, opts), D = TEA_TIMING, seed = opts.seed ?? 2, v = vary(seed), h = m.hand, s = m.scale;
  const volume = opts.volume ?? m.set.glass.userData.info.volume, turns = opts.turns ?? D.stirTurns, sugar = opts.sugar ?? m.set.cubes.length;
  if (m.saucerHold) throw new RangeError('planTeaStir: stirring needs the saucer on the table');
  const score = begin(m, false), g = m.seat.position, body = (n, x, a, b) => score.body(n, x, a, b, evenEase);
  body('head.pitch', 0.24, 0, 0.7);
  const dropAt = V(g.x, g.y + TEA_GLASS.height + 0.028, g.z), start = v(0.35);
  const cubes = m.set.cubes.slice(0, sugar).map((cube) => createHold(figure, h, cube, 0, { fitter: fitNip }));
  const spoon = m.set.spoon, clear = (_, hand, k) => crowding(m.clearance(hand, k.shape, { standing: true, margin: 0.004 }));
  const holds = [-0.9, -0.45, 0, 0.45, 0.9].map((turn) => createHold(figure, h, spoon, 0, { fitter: fitSpoonHold(turn) }))
    .filter((k) => stemGap(k.shape, k.object, k.fit.axis.map((x) => -x), TEA_SPOON.shaft, figure.scale) > -0.0012);
  // Shaft leaning toward the hand, any roll of the round handle.
  const tip = 0.2, tipY = TEA_GLASS.floor + 0.014, leanKeys = [], rot = [];
  for (const hold of holds) for (const az of [-0.5, 0.2, 0.9]) for (let i = 0; i < 12; i++) {
    const out = V(...m.space.dir(Math.cos(az), 0, -Math.sin(az))), y = V(0, Math.cos(tip), 0).addScaledVector(out, Math.sin(tip)).normalize();
    const q = Q().setFromUnitVectors(UP, y).multiply(Q().setFromAxisAngle(UP, (i * Math.PI) / 6));
    leanKeys.push(placeKey(hold, V(g.x, g.y + tipY, g.z).addScaledVector(out, -0.003), q, { floor: m.floor }));
    rot.push(hold);
  }
  // Held from above: back of the hand up, fingers down and forward along the handle.
  const fromAbove = leanKeys.map((k) => { const q = Q().set(...k.quat); return 3 * Math.max(0, 0.45 - V(0, 1, 0).applyQuaternion(q).y) + 3 * Math.max(0, V(0, 0, 1).applyQuaternion(q).y + 0.3); });
  const { lean, keys: [best, pick, ...sweets] } = leanWith(figure, base, (leaned) => {
    const best = easiestKey(figure, leaned, h, leanKeys, { prefer: (i) => fromAbove[i], solved: clear });
    const spoonHold = rot[best.index], grab = (hold, place, o) => { const p = pickUp(figure, leaned, h, hold, place, o); return { ...p, key: Object.freeze({ ...p.key, floor: m.floor }), reach: p.key.reach, hold }; };
    return [best, grab(spoonHold, m.service.spoon, { steep: 0.6, solved: clear, falls: [0.3, 0.5, 0.7] }), ...cubes.map((c, i) => grab(c, m.service.cubes[i], { steep: 0.8, solved: clear, falls: [0.3, 0.5, 0.7] }))];
  });
  const hold = pick.hold;
  score.body('spine.pitch', lean, start, start + 1.3, evenEase);
  for (let i = 0; i < sweets.length; i++) {
    const cube = m.set.cubes[i], pick = sweets[i], hold = pick.hold;
    const over = Object.freeze({ ...pick.key, pos: Object.freeze([dropAt.x + (hash01(seed, 60 + i) - 0.5) * 0.008, dropAt.y + 0.012 * s, dropAt.z]) });
    goRound(m, score, pick.key, { at: Math.max(start, score.time(h)), duration: Math.max(v(i ? 0.8 : D.reach), score.paceTo(h, pick.key)), grasp: true, open: OPEN.sugar, lean, skew: 1, ease: reachEase });
    score.wait(h, 0.14);
    const got = score.time(h);
    score.prop(cube, got - 0.06, { hold, turn: pick.turn });
    goRound(m, score, over, { duration: Math.max(v(0.72), score.paceTo(h, over)), lean, lift: 0.05, skew: -1, ease: evenEase });
    const let_ = score.time(h) + 0.08, q = Q().set(...over.quat).multiply(pick.turn), p0 = V(...over.pos).sub(hold.at.clone().applyQuaternion(q)), surface = g.y + 0.055;
    score.wait(h, 0.2);
    score.prop(cube, let_, { fall(x, p, r) { p.copy(p0); p.y = Math.max(surface - 0.02, p0.y - 4.905 * x * x); r.copy(q); } });
    // Under the surface after a fall of a few centimetres; there it dissolves out of sight.
    score.prop(cube, let_ + Math.sqrt((p0.y - surface + 0.012) / 4.905), { hidden: true });
    score.mark('sugar', let_);
  }
  goRound(m, score, pick.key, { at: Math.max(start, score.time(h)), duration: Math.max(v(0.95), score.paceTo(h, pick.key)), grasp: true, open: OPEN.spoon, lean, skew: 1, ease: reachEase });
  score.wait(h, 0.18);
  const got = score.time(h), above = Object.freeze({ ...best, pos: Object.freeze([best.pos[0], best.pos[1] + 0.085, best.pos[2]]) });
  const carry = Math.max(v(1), score.paceTo(h, above));
  score.prop(spoon, got - 0.06, { hold, turn: pick.turn });
  score.prop(spoon, got, { hold, regrip: { from: pick.turn, duration: carry } });
  goRound(m, score, above, { duration: carry, lean, lift: 0.02, skew: -1, ease: evenEase });
  score.move(h, best, { duration: v(0.62), ease: landEase });
  const from = score.time(h), span = turns * v(D.stirTurn), R = 0.0072;
  score.mark('stir', from, span, { turns });
  // Uneven circles: the radius breathes, the pace wavers and the centre wanders.
  const p1 = 2 * Math.PI * hash01(seed, 90), p2 = 2 * Math.PI * hash01(seed, 91), ax = m.space.dir(1, 0, 0), az = m.space.dir(0, 0, 1);
  score.wait(h, span, {
    overlay(u, x, p) {
      const w = smoothStroke(Math.min(x, span - x) / 0.55), a = 2 * Math.PI * turns * (u + 0.012 * Math.sin(2 * Math.PI * 2 * u + p1)), r = R * w * (0.84 + 0.16 * Math.sin(2.3 * a / (2 * Math.PI) + p2));
      const cx = r * Math.cos(a) + 0.0012 * w * Math.sin(0.61 * a), cz = 0.86 * r * Math.sin(a);
      p.x += ax[0] * cx + az[0] * cz; p.z += ax[2] * cx + az[2] * cz;
      p.y += 0.0012 * w * Math.sin(1.37 * a + p1);
    },
  });
  score.move(h, above, { duration: v(0.62), ease: evenEase });
  score.wait(h, 0.16);
  const lay = score.time(h), T1 = Math.max(v(1.1), score.paceTo(h, pick.key));
  score.prop(spoon, lay, { hold, regrip: { from: hold.toProp, to: pick.turn, duration: T1 } });
  goRound(m, score, pick.key, { duration: T1, lean, lift: 0.05, ease: landEase });
  score.mark('laid', score.time(h));
  score.wait(h, 0.2);
  score.prop(spoon, score.time(h) - 0.08, { rest: m.service.spoon });
  const freed = score.time(h);
  goRound(m, score, m.home, { duration: unhurried(score, h, m.home, v(D.release)), lean: 0.5 * lean, lift: 0.035, skew: -1, ease: reachEase });
  body('head.pitch', 0, freed, freed + 0.9);
  score.body('spine.pitch', 0, freed + 0.1, Math.min(freed + 1.4, score.time(h)), evenEase);
  score.drive(m.set.glass, pourTea(m, () => volume));
  return score.finish('poseTeaStir', { info: { drinker: m, volume, stir: [from, from + span], hold } });
}

// ── A glass of tea ───────────────────────────────────────────────────────────

/**
 * A whole visit to the glass: sugar and stirring, a cautious first sip after a breath or two over
 * the hot tea, then sips of slightly different size and pace with rests between them.
 *
 *   sips      number of sips after the first    `stir`, `blow`  leave either out with `false` or 0
 *   hold      keeps the glass at the chest between sips instead of setting it down each time
 */
export function planTeaSession(figure, base, opts = {}) {
  const m = drinkerOf(figure, base, opts), { sips = 2, stir = true, blow = 1, hold = false, seed = 1 } = opts, plans = [];
  if (!(Number.isInteger(sips) && sips >= 0)) throw new RangeError('planTeaSession: sips must be a whole number');
  const share = { drinker: m };
  let volume = opts.volume ?? m.set.glass.userData.info.volume, sugared = false, from = 'saucer';
  if (stir) { plans.push(planTeaStir(figure, base, { ...share, volume, seed })); sugared = m.set.cubes.length > 0; }
  for (let i = 0; i <= sips; i++) {
    const last = i === sips, to = hold && !last ? 'chest' : 'saucer';
    if (plans.length) plans.push(planTeaRest(figure, base, { ...share, at: from, volume, sugared, seed: seed + 20 + i, duration: 1.4 + 2.2 * hash01(seed, 200 + i) }));
    const p = planTeaSip(figure, base, { ...share, volume, sugared, from, to, seed: seed + 7 * i, blow: i === 0 ? blow : 0, test: i === 0 && blow > 0 });
    plans.push(p);
    volume = p.info.volume;
    from = to;
  }
  return Object.freeze({ ...chainPlans(plans), info: Object.freeze({ drinker: m, volume }) });
}

const sip = definePropController('poseTeaSip', planTeaSip), stirring = definePropController('poseTeaStir', planTeaStir), resting = definePropController('poseTeaRest', planTeaRest);
export const poseTeaSip = sip.pose, applyTeaSip = sip.apply;
export const poseTeaStir = stirring.pose, applyTeaStir = stirring.apply;
export const poseTeaRest = resting.pose, applyTeaRest = resting.apply;

// ── Audit ────────────────────────────────────────────────────────────────────

/** Limits of `auditTeaPlan`, SI units. */
export const TEA_LIMITS = Object.freeze({
  rim: 0.004, finger: 0.0012, press: 0.0008, free: 0.0025, saucer: 0.0015, level: 8 * DEG, speed: 0.85, accel: 6.5, jerkStep: 6, through: 0.003,
});

/**
 * Checks a sip as a viewer would: rim on the mouth while drinking, three fingers on the neck and
 * none on the belly, glass on its saucer before and after, level on the way, tea inside the glass,
 * and hand and glass without a step in speed, acceleration or jerk. `observe(t)` may stand in for
 * `plan.apply(t)`.
 */
export function auditTeaPlan(plan, { observe = null, limits = TEA_LIMITS, rate = 240 } = {}) {
  const m = plan.info.drinker, fig = m.figure, set = m.set, stage = fig.root.parent, s = fig.dims.scale, bad = new Map();
  const note = (code, t, measured, limit) => { const was = bad.get(code); if (!was || measured > was.measured) bad.set(code, { code, t, measured, limit }); };
  const step = observe ?? ((t) => plan.apply(t)), frame = createHandFrame(fig.arms[m.hand].rig.form ?? HAND_FORM), joints = createHandJoints();
  const rim = V(), lip = V(), a = V(), b = V(), inv = Q(), up = V(), frames = createBodyFrames();
  const drinks = plan.events.filter((e) => e.type === 'contact'), window = plan.info.contact;
  const lands = plan.events.filter((e) => e.type === 'land'), grasps = plan.events.filter((e) => e.type === 'grasp'), lifts = plan.events.filter((e) => e.type === 'lift');
  const n = Math.ceil(plan.duration * rate), track = [new Float64Array(3 * (n + 1)), new Float64Array(3 * (n + 1))];
  const coarse = Math.max(1, Math.round(rate / 30));
  for (let k = 0; k <= n; k++) {
    const t = (k / n) * plan.duration, fine = k % coarse === 0;
    if (!fine && !observe) {
      const pose = plan.at(t);
      track[0].set(pose.hands[m.hand].pos, 3 * k);
      plan.propAt(set.glass, t, a, inv);
      track[1][3 * k] = a.x; track[1][3 * k + 1] = a.y; track[1][3 * k + 2] = a.z;
      continue;
    }
    step(t);
    const g = fig.state.hands[m.hand].grasp, glass = set.glass;
    track[0][3 * k] = g.x; track[0][3 * k + 1] = g.y; track[0][3 * k + 2] = g.z;
    track[1][3 * k] = glass.position.x; track[1][3 * k + 1] = glass.position.y; track[1][3 * k + 2] = glass.position.z;
    if (!fine) continue;
    evalBodyFrames(fig, fig.pose, frames);
    rim.set(0, TEA_GLASS.height, -TEA_GLASS.rimRadius).applyQuaternion(glass.quaternion).add(glass.position);
    lip.copy(frames.mouth);
    const gap = rim.distanceTo(lip);
    if (window && t >= window[0] && t <= window[1] && gap > limits.rim) note('RIM_OFF_MOUTH', t, gap, limits.rim);
    up.copy(UP).applyQuaternion(glass.quaternion);
    const tilt = Math.acos(clamp(up.y, -1, 1)), atLips = drinks.some((e) => t >= e.t && t <= e.t + e.duration);
    if (!atLips && gap > 0.08 && tilt > limits.level) note('GLASS_NOT_LEVEL', t, tilt, limits.level);
    const close = m.clearance(m.hand, fig.pose.hands[m.hand].shape, { standing: plan.name === 'poseTeaStir', skipDish: plan.name === 'poseTeaStir' });
    if (close.arm > limits.through) note('ARM_IN_TABLE', t, close.arm, limits.through);
    if (Math.max(close.hand, close.saucer, close.glass) > limits.through) note('HAND_IN_SERVICE', t, Math.max(close.hand, close.saucer, close.glass), limits.through);
    if (close.other > limits.through) note('HANDS_OVERLAP', t, close.other, limits.through);
    const tea = glass.userData.info.tea;
    if ((!atLips && tea.highest > TEA_GLASS.height) || (tea.volume > 0 && tea.volume > TEA_CAPACITY)) note('TEA_OVER_RIM', t, tea.highest, TEA_GLASS.height);
    const held = Boolean(grasps.length || plan.info.from === 'chest') && t > (grasps[0]?.t ?? 0) + 0.02 && t < (lands[0]?.t ?? Infinity);
    if (held && fig.arms[m.hand].rig.articulated) {
      // Glass in the canonical hand frame of the solved rig.
      const end = fig.arms[m.hand].rig.root;
      end.updateWorldMatrix(true, false);
      readHandShape(fig.pose.hands[m.hand].shape, joints, [0, 0, 0]);
      solveHandFrame(joints, frame);
      glass.updateWorldMatrix(true, false);
      const world = glass.matrixWorld, mirror = m.hand ? -1 : 1;
      const isPinch = !m.holdStyle || m.holdStyle === 'pinch_rim' || m.holdStyle === 'saucer_two_hand';
      for (let d = 0; d < 5; d++) {
        let near = Infinity;
        for (let i = (d * 16 + frame.form.from[d]) * 4; i < (d + 1) * 64; i += 4) {
          a.set(frame.balls[i] * mirror, frame.balls[i + 1], frame.balls[i + 2]).applyMatrix4(end.matrixWorld).applyMatrix4(_n.copy(world).invert());
          near = Math.min(near, teaGlassDistance(a.x, a.y, a.z) - frame.balls[i + 3] * s);
          if (isPinch && a.y < TEA_GLASS.belly && teaGlassDistance(a.x, a.y, a.z) - frame.balls[i + 3] * s < 0.001) note('FINGER_ON_HOT_BELLY', t, 0.001 - teaGlassDistance(a.x, a.y, a.z) + frame.balls[i + 3] * s, 0);
        }
        if ((isPinch ? d < 3 : d < 3) && near > limits.finger) note('FINGER_OFF_GLASS', t, near, limits.finger);
        if (near < -limits.press) note('FINGER_IN_GLASS', t, -near, limits.press);
        if (isPinch && d > 2 && near < limits.free) note('FREE_FINGER_TOUCHES', t, limits.free - near, limits.free);
      }
    }
    const resting = (plan.info.from !== 'chest' && t < (lifts[0]?.t ?? Infinity) - 0.02) || (lands.length && t > lands[0].t + 0.02);
    if (resting) {
      b.copy(m.service.glass.position).applyMatrix4(_n.identity());
      const off = glass.position.distanceTo(b);
      if (off > limits.saucer) note('GLASS_OFF_SAUCER', t, off, limits.saucer);
    }
  }
  const dt = plan.duration / n;
  if (!observe || observe.smooth) for (const [i, name] of [[0, 'HAND'], [1, 'GLASS']]) {
    const x = track[i];
    for (let k = 2; k < n - 1; k++) {
      let v2 = 0, a2 = 0;
      for (let c = 0; c < 3; c++) {
        const p1 = x[3 * (k - 1) + c], p2 = x[3 * k + c], p3 = x[3 * (k + 1) + c];
        v2 += ((p2 - p1) / dt) ** 2; a2 += ((p3 - 2 * p2 + p1) / (dt * dt)) ** 2;
      }
      if (Math.sqrt(v2) > limits.speed) note(`${name}_SPEED`, k * dt, Math.sqrt(v2), limits.speed);
      if (Math.sqrt(a2) > limits.accel) note(`${name}_ACCEL`, k * dt, Math.sqrt(a2), limits.accel);
    }
  }
  // Jerk just before and just after every join of the hand's path; the glass follows the hand.
  const eps = 1 / 4000, side = (t, dir, out) => {
    const q = [0, 1, 2, 3].map((k) => plan.at(t + dir * (k + 0.5) * eps).hands[m.hand].pos.slice());
    return out.map((_, c) => (dir * (q[3][c] - 3 * q[2][c] + 3 * q[1][c] - q[0][c])) / eps ** 3);
  };
  for (const g of plan.segments[m.hand].slice(1)) {
    if (g.t0 < 4 * eps || g.t0 > plan.duration - 4 * eps) continue;
    const before = side(g.t0, -1, [0, 0, 0]), after = side(g.t0, 1, [0, 0, 0]), jump = Math.hypot(...before.map((v, c) => after[c] - v));
    if (jump > limits.jerkStep) note('JERK_STEP', g.t0, jump, limits.jerkStep);
  }
  const violations = [...bad.values()];
  return { ok: violations.length === 0, violations };
}
const _n = new T.Matrix4();
