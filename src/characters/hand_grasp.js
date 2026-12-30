/**
 * NEngine Hand Grasp Fitting — Fingers Closed onto Cylinders, Spheres, Slabs, Pens & Anchors
 *
 * Objects live in the grip frame: the canonical right-hand frame of `hand_model.js`
 * (wrist origin, +Z along the fingers, -Y out of the palm, +X toward the thumb), in metres
 * at `RIG.height`. Pass `figure` (or `scale` and `form`) when sizes are given in stage metres.
 *
 * Fingers close joint by joint, proximal to distal, until the next phalanx touches the
 * object or the palm. The thumb and all pinches minimise a small deterministic cost by
 * compass search from a measured seed posture.
 *
 * Every fitter has two forms: `fitX(...)` returns a frozen result, `fitXInto(out, ...)`
 * writes into a buffer from `createGraspBuffer()`. Full type solves are cached
 * on immutable anchor contracts after the first solve for a given hand and size.
 */

import * as T from '../core/three.js';
import { clamp, lerp, DEG } from '../core/math.js';
import {
  HAND_FORM,
  HAND_JOINT_COUNT,
  HAND_JOINT_LIMITS,
  HAND_DIP_COUPLING,
  THUMB_OUT,
  clampHandJoints,
  copyHandJoints,
  copyHandShape,
  createHandFrame,
  createHandJoints,
  createHandShapeBuffer,
  digitGapTo,
  fingertipPadTo,
  freezeHandShape,
  handShapeFromJoints,
  palmDistanceTo,
  palmGapTo,
  readHandShape,
  solveDigitFrame,
  solveHandFrame,
  writeMittFields,
} from './hand_model.js';
import { HAND_PRESETS, clonePose, resolveHandShape } from './figures.js';
import { HAND_POSES } from './hand_poses.js';
import { fitGraspType } from './grasp_fit.js';
import { graspType, selectGrasp } from './grasp_types.js';
import { armDepth, bodyOutlineOf } from './body_outline.js';
import { ARM_POSTURE_LIMITS, readArmPosture } from './arm_posture.js';

/** Skin gap left by the fitters, metres: contact without penetration. */
export const GRASP_CLEARANCE = 0.0003;

// ── Objects ──────────────────────────────────────────────────────────────────

const unit = (v) => {
  const l = Math.hypot(v[0], v[1], v[2]);
  if (!(l > 1e-9)) throw new RangeError('grasp object: direction must not be zero');
  return Object.freeze([v[0] / l, v[1] / l, v[2] / l]);
};
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const mustBePositive = (name) => { throw new RangeError(`grasp object: ${name} must be positive`); };
const positive = (name, v) => (v > 0 ? v : mustBePositive(name));

/** Cylinder in the grip frame; `half` is its half length. */
export const graspCylinder = ({ center, axis = [1, 0, 0], radius, half = 0.2 }) =>
  Object.freeze({ kind: 'cylinder', center: Object.freeze([...center]), axis: unit(axis), radius: positive('radius', radius), half: positive('half', half) });

/** Sphere in the grip frame. */
export const graspSphere = ({ center, radius }) =>
  Object.freeze({ kind: 'sphere', center: Object.freeze([...center]), radius: positive('radius', radius) });

/** Slab in the grip frame: `size` is `[length along axis, width, thickness along normal]`. */
export function graspSlab({ center, normal = [0, 1, 0], axis = [1, 0, 0], size }) {
  const n = unit(normal), k = axis[0] * n[0] + axis[1] * n[1] + axis[2] * n[2];
  const a = unit([axis[0] - k * n[0], axis[1] - k * n[1], axis[2] - k * n[2]]);
  size.forEach((v) => positive('size', v));
  return Object.freeze({
    kind: 'slab', center: Object.freeze([...center]), normal: n, axis: a, across: unit(cross(n, a)),
    size: Object.freeze([...size]),
  });
}

// The object being grasped, packed: kind, centre 1-3, axis 4-6, across 7-9, normal 10-12,
// then radius and half length, or three half sizes.
const OBJ = new Float64Array(16);
const CYLINDER = 0, SPHERE = 1, SLAB = 2;
const KIND = ['cylinder', 'sphere', 'slab'];

function packObject(object) {
  const c = object.center;
  OBJ[1] = c[0]; OBJ[2] = c[1]; OBJ[3] = c[2];
  if (object.kind === 'sphere') {
    OBJ[0] = SPHERE; OBJ[13] = object.radius;
    return;
  }
  const a = object.axis;
  OBJ[4] = a[0]; OBJ[5] = a[1]; OBJ[6] = a[2];
  if (object.kind === 'cylinder') {
    OBJ[0] = CYLINDER; OBJ[13] = object.radius; OBJ[14] = object.half;
    return;
  }
  const b = object.across, n = object.normal, s = object.size;
  OBJ[0] = SLAB;
  OBJ[7] = b[0]; OBJ[8] = b[1]; OBJ[9] = b[2];
  OBJ[10] = n[0]; OBJ[11] = n[1]; OBJ[12] = n[2];
  OBJ[13] = s[0] / 2; OBJ[14] = s[1] / 2; OBJ[15] = s[2] / 2;
}

const SEGMENT_START = [0, 6, 11];

// Gap between one digit, from segment `from` on, and the packed object, in `frame.gap[0]`.
function objectGapTo(frame, digit, from) {
  const B = frame.balls, start = from === 0 ? frame.form.from[digit] : SEGMENT_START[from], O = OBJ, kind = O[0];
  let gap = Infinity;
  for (let i = (digit * 16 + start) * 4; i < (digit + 1) * 64; i += 4) {
    const x = B[i] - O[1], y = B[i + 1] - O[2], z = B[i + 2] - O[3];
    let d = 0;
    if (kind === SPHERE) d = Math.sqrt(x * x + y * y + z * z) - O[13];
    else {
      const s = x * O[4] + y * O[5] + z * O[6];
      let p = 0, q = 0, r = -1;
      if (kind === CYLINDER) {
        const e = x * x + y * y + z * z - s * s;
        p = Math.sqrt(e > 0 ? e : 0) - O[13];
        q = (s < 0 ? -s : s) - O[14];
      } else {
        const t = x * O[7] + y * O[8] + z * O[9], n = x * O[10] + y * O[11] + z * O[12];
        p = (s < 0 ? -s : s) - O[13];
        q = (t < 0 ? -t : t) - O[14];
        r = (n < 0 ? -n : n) - O[15];
      }
      const inside = p > q ? (p > r ? p : r) : q > r ? q : r;
      if (inside < 0) d = inside;
      else {
        const a = p > 0 ? p : 0, b = q > 0 ? q : 0, c = r > 0 ? r : 0;
        d = Math.sqrt(a * a + b * b + c * c);
      }
    }
    d -= B[i + 3];
    if (d < gap) gap = d;
  }
  frame.gap[0] = gap;
}

const _probeFrame = createHandFrame();

/** Signed distance from a point of the grip frame to the surface of a grasp object. */
export function graspDistance(object, x, y, z) {
  packObject(object);
  const B = _probeFrame.balls;
  for (let i = 44; i < 64; i += 4) { B[i] = x; B[i + 1] = y; B[i + 2] = z; B[i + 3] = 0; }
  objectGapTo(_probeFrame, 0, 2);
  return _probeFrame.gap[0];
}

/** Gap between one digit (from segment `from` on) and an object; negative is penetration. */
export function graspGap(frame, digit, object, from = 0) {
  packObject(object);
  objectGapTo(frame, digit, from);
  return frame.gap[0];
}

// ── Workspace ────────────────────────────────────────────────────────────────

const Q = createHandJoints(), SEED = createHandJoints(), START = createHandJoints();
const IDS = new Int32Array(16);
const TARGET = new Float64Array(3), NORMAL = new Float64Array(3), PAD = new Float64Array(3), PAD2 = new Float64Array(3), AT = new Float64Array(3), N = new Float64Array(3);
const POINT = new Float64Array(3), ONE = new Float64Array(1), COST = new Float64Array(1);
const NUM = new Float64Array(24);
// Slots of NUM.
const FACING = 0, STIFF = 1, THICK = 2, OFFSET = 3, SIZE_A = 4, SIZE_B = 5, REACH = 6, STANDOFF = 9, EXTENT = 10, SCALE = 11, EXTRA = 12, BIAS = 13, ALONG = 14, LEAN = 15, LIFT = 16;
const ROM_MIN = Float64Array.from(HAND_JOINT_LIMITS, (r) => r[0]), ROM_MAX = Float64Array.from(HAND_JOINT_LIMITS, (r) => r[1]);
// Strain is measured from the seed posture; joints with a small comfortable range count for more.
const COMFORT = Float64Array.from({ length: HAND_JOINT_COUNT }, (_, j) => (j > 3 && j % 4 === 1 ? 6 : j === 2 ? 16 : j === 3 ? 22 : 30) * DEG);
const MM = 1000;
const STEP = 1.5 * DEG;
const PENALTY = 60;

const FRAMES = new Map();
let F = null; // frame of the running fit
let digitUnderFit = 0, othersMask = 0, usesObject = true, pinchStyle = 0;

function begin(opts) {
  const rig = opts.figure ? opts.figure.arms[0].rig : null, form = opts.form || (rig && rig.form) || HAND_FORM;
  F = FRAMES.get(form);
  if (!F) { F = createHandFrame(form); FRAMES.set(form, F); }
  NUM[SCALE] = opts.scale || (opts.figure ? opts.figure.scale : 1);
}
FRAMES.set(HAND_FORM, createHandFrame(HAND_FORM));

const NONE = Object.freeze({});

// ── Finger closing ───────────────────────────────────────────────────────────

// Gap seen while joint `k` of a finger closes: its own and all later phalanges.
function closingGapTo(digit, k, palm) {
  solveDigitFrame(Q, digit, F);
  objectGapTo(F, digit, k);
  if (!palm) return;
  const g = F.gap[0];
  palmGapTo(F, digit, Q);
  if (g < F.gap[0]) F.gap[0] = g;
}

// Turns joint `j` from its current angle toward `NUM[limitSlot]` until the gap closes.
function closeJoint(digit, k, j, limitSlot, palm) {
  const limit = Math.min(NUM[limitSlot], ROM_MAX[j]);
  let open = Q[j];
  closingGapTo(digit, k, palm);
  if (F.gap[0] < GRASP_CLEARANCE) return;
  while (open < limit) {
    const next = Math.min(limit, open + STEP);
    Q[j] = next;
    closingGapTo(digit, k, palm);
    if (F.gap[0] < GRASP_CLEARANCE) {
      let lo = open, hi = next;
      for (let n = 0; n < 22; n++) {
        Q[j] = (lo + hi) / 2;
        closingGapTo(digit, k, palm);
        if (F.gap[0] < GRASP_CLEARANCE) hi = Q[j]; else lo = Q[j];
      }
      Q[j] = lo;
      return;
    }
    open = next;
  }
}

// MCP, PIP and DIP turn in that order, each until its own phalanx or a more distal one
// touches the object or the palm.
function closeFinger(digit) {
  const J = digit * 4;
  closingGapTo(digit, 0, false);
  while (F.gap[0] < GRASP_CLEARANCE && Q[J] > ROM_MIN[J]) {
    Q[J] = Math.max(ROM_MIN[J], Q[J] - STEP);
    closingGapTo(digit, 0, false);
  }
  closeJoint(digit, 0, J, REACH, false);
  closeJoint(digit, 1, J + 2, REACH + 1, true);
  closeJoint(digit, 2, J + 3, REACH + 2, true);
  solveDigitFrame(Q, digit, F);
}

function closeFingers(mask) {
  for (let d = 1; d < 5; d++) {
    if (!(mask & (1 << d))) continue;
    const J = d * 4;
    Q[J] = START[J]; Q[J + 2] = START[J + 2]; Q[J + 3] = START[J + 3];
    closeFinger(d);
  }
}

// Fingers of a loaded hand spread or close until neighbours no longer press into each other.
function separate(mask) {
  for (let round = 0; round < 6; round++) {
    let pressed = false;
    for (let d = 1; d < 4; d++) {
      if (!(mask & (1 << d)) || !(mask & (2 << d))) continue;
      digitGapTo(F, d, d + 1);
      const g = F.gap[0];
      if (g > -0.0002) continue;
      pressed = true;
      const turn = Math.min(3 * DEG, -g / 0.05), a = d * 4 + 1, b = d * 4 + 5;
      if (d === 1) { Q[a] += turn; Q[b] -= turn * 0.25; } else Q[b] += turn;
    }
    if (!pressed) return;
    clampHandJoints(Q);
    closeFingers(mask);
  }
}

// ── Compass search ───────────────────────────────────────────────────────────

function addOverlap() {
  const d = (GRASP_CLEARANCE - F.gap[0]) * MM;
  if (d > 0) COST[0] += PENALTY * d * d + 6 * d;
}

// Everything a digit must stay out of: the object, the palm and the digits in `mask`.
function addTrespass(digit, object, mask) {
  palmGapTo(F, digit, Q);
  addOverlap();
  if (object) { objectGapTo(F, digit, 0); addOverlap(); }
  for (let o = 0; o < 5; o++) if (o !== digit && mask & (1 << o)) { digitGapTo(F, digit, o); addOverlap(); }
}

function addStrain(count, slot) {
  let e = 0;
  for (let i = 0; i < count; i++) { const j = IDS[i], d = (Q[j] - SEED[j]) / COMFORT[j]; e += d * d; }
  COST[0] += e * NUM[slot];
}

const PAD_COST = 0, WRAP_COST = 1, PINCH_COST = 2, TOUCH_COST = 3;

function coupleFinger(digit) {
  const J = digit * 4, bent = Q[J] / (90 * DEG), free = 1 - 0.75 * (bent < 0 ? 0 : bent > 1 ? 1 : bent);
  const lo = ROM_MIN[J + 1] * free, hi = ROM_MAX[J + 1] * free;
  if (Q[J + 1] < lo) Q[J + 1] = lo; else if (Q[J + 1] > hi) Q[J + 1] = hi;
  Q[J + 3] = Q[J + 2] > 0 ? Q[J + 2] * HAND_DIP_COUPLING : 0;
}

// One pad on a target point, facing against `NORMAL`.
function padCost(count) {
  const d = digitUnderFit;
  if (d > 0) coupleFinger(d);
  solveDigitFrame(Q, d, F);
  fingertipPadTo(F, d, PAD);
  const x = (PAD[0] - TARGET[0]) * MM, y = (PAD[1] - TARGET[1]) * MM, z = (PAD[2] - TARGET[2]) * MM, k = d * 9 + 6;
  const f = F.pads[k] * NORMAL[0] + F.pads[k + 1] * NORMAL[1] + F.pads[k + 2] * NORMAL[2];
  COST[0] = (x * x + y * y + z * z) * 4 + NUM[FACING] * (1 + f) * 12;
  addTrespass(d, usesObject, othersMask);
  addStrain(count, STIFF);
}

// The thumb around the far side of a round object, over the index and middle fingers.
function wrapCost(count) {
  solveDigitFrame(Q, 0, F);
  objectGapTo(F, 0, 2);
  const tip = (F.gap[0] - GRASP_CLEARANCE) * MM;
  objectGapTo(F, 0, 1);
  const mid = Math.max(0, F.gap[0] - GRASP_CLEARANCE) * MM;
  fingertipPadTo(F, 0, PAD);
  let x = PAD[0] - OBJ[1], y = PAD[1] - OBJ[2], z = PAD[2] - OBJ[3];
  if (OBJ[0] !== SPHERE) {
    const s = x * OBJ[4] + y * OBJ[5] + z * OBJ[6];
    x -= s * OBJ[4]; y -= s * OBJ[5]; z -= s * OBJ[6];
  }
  const l = Math.sqrt(x * x + y * y + z * z) || 1, facing = 1 + (F.pads[6] * x + F.pads[7] * y + F.pads[8] * z) / l;
  COST[0] = 2 * tip * tip + 0.2 * mid * mid + 14 * facing;
  addTrespass(0, true, 30);
  addStrain(count, STIFF);
  addExit();
}

const HELD = new Float64Array(4);

// A grip the thumb cannot leave is no grip: the way out has to stay free of the fingers.
function addExit() {
  for (let j = 0; j < 4; j++) HELD[j] = Q[j];
  for (let n = 1; n < 6; n++) {
    for (let j = 0; j < 4; j++) {
      const v = HELD[j] + THUMB_OUT[j] * 0.28 * n;
      Q[j] = v < ROM_MIN[j] ? ROM_MIN[j] : v > ROM_MAX[j] ? ROM_MAX[j] : v;
    }
    solveDigitFrame(Q, 0, F);
    for (let d = 1; d < 5; d++) { digitGapTo(F, 0, d); addOverlap(); }
  }
  for (let j = 0; j < 4; j++) Q[j] = HELD[j];
  solveDigitFrame(Q, 0, F);
}

// The middle finger carrying a pen on its last phalanx.
function touchCost(count) {
  coupleFinger(2);
  solveDigitFrame(Q, 2, F);
  objectGapTo(F, 2, 2);
  const tip = Math.max(0, F.gap[0]) * MM;
  COST[0] = 3 * tip * tip;
  addTrespass(2, true, 2);
  addStrain(count, STIFF);
}

function evaluate(kind, count) {
  if (kind === PAD_COST) padCost(count);
  else if (kind === WRAP_COST) wrapCost(count);
  else if (kind === PINCH_COST) pinchCost(count);
  else touchCost(count);
}

// Minimises a cost over the first `count` joints of `IDS`; deterministic and inside the range of motion.
function search(kind, count) {
  let step = 10 * DEG;
  evaluate(kind, count);
  let best = COST[0];
  for (let n = 0; n < 220 && step > 0.02 * DEG; n++) {
    let moved = false;
    for (let i = 0; i < count; i++) {
      const j = IDS[i], from = Q[j];
      for (let side = 0; side < 2; side++) {
        const v = from + (side === 0 ? step : -step);
        Q[j] = v < ROM_MIN[j] ? ROM_MIN[j] : v > ROM_MAX[j] ? ROM_MAX[j] : v;
        evaluate(kind, count);
        if (COST[0] < best - 1e-12) { best = COST[0]; moved = true; break; }
        Q[j] = from;
      }
    }
    if (!moved) step *= 0.5;
  }
  evaluate(kind, count);
}

const useThumb = (n) => { for (let i = 0; i < 4; i++) IDS[n + i] = i; return n + 4; };
const useFinger = (n, digit) => { for (let i = 0; i < 3; i++) IDS[n + i] = digit * 4 + i; return n + 3; };

// Moves one digit so that its pad reaches `TARGET` and faces against `NORMAL`.
function movePad(digit, object, mask) {
  digitUnderFit = digit; usesObject = object; othersMask = mask;
  search(PAD_COST, digit === 0 ? useThumb(0) : useFinger(0, digit));
}

/**
 * Moves one digit of `joints` in place so that its pad reaches `target` and faces `-normal`,
 * staying clear of `object`, the palm and the digits listed in `others`. Returns the pad
 * error in metres.
 */
export function placePad(joints, digit, { target, normal = null, object = null, others = NONE_LIST, seed = joints, facing = 2, stiffness = 0.15, form = HAND_FORM }) {
  begin({ form });
  copyHandJoints(SEED, seed);
  copyHandJoints(Q, joints);
  solveHandFrame(Q, F);
  if (object) packObject(object);
  let mask = 0;
  for (const o of others) mask |= 1 << o;
  for (let i = 0; i < 3; i++) { TARGET[i] = target[i]; NORMAL[i] = normal ? normal[i] : 0; }
  NUM[FACING] = normal ? facing : 0; NUM[STIFF] = stiffness;
  movePad(digit, object !== null, mask);
  copyHandJoints(joints, Q);
  return Math.hypot(PAD[0] - target[0], PAD[1] - target[1], PAD[2] - target[2]);
}
const NONE_LIST = Object.freeze([]);

// ── Results ──────────────────────────────────────────────────────────────────

/** Reusable result of the `…Into` fitters. */
export function createGraspBuffer() {
  const v = () => [0.1, 0.1, 0.1];
  return {
    shape: createHandShapeBuffer(),
    object: { kind: 'cylinder', center: v(), axis: v(), across: v(), normal: v(), size: v(), radius: 0.1, half: 0.1 },
    /** Gap between each digit and the object, metres, thumb first. */
    gaps: new Float64Array(5),
    /** Grip-frame directions that meet an anchor's +Y and +Z. */
    grip: { along: v(), palm: v() },
  };
}

function finish(out, contact, opts) {
  clampHandJoints(Q);
  solveHandFrame(Q, F);
  const s = out.shape, o = out.object, c = s.contact, g = out.grip;
  for (let d = 0; d < 5; d++) { objectGapTo(F, d, 0); out.gaps[d] = F.gap[0]; }
  s.joints.set(Q);
  c[0] = contact[0]; c[1] = contact[1]; c[2] = contact[2];
  writeMittFields(s);
  s.wristPitch = opts.wristPitch || 0;
  s.wristYaw = opts.wristYaw || 0;
  if (opts.grasp) for (let i = 0; i < 3; i++) s.grasp[i] = opts.grasp[i];
  o.kind = KIND[OBJ[0]];
  for (let i = 0; i < 3; i++) {
    o.center[i] = OBJ[1 + i]; o.axis[i] = OBJ[4 + i]; o.across[i] = OBJ[7 + i]; o.normal[i] = OBJ[10 + i]; o.size[i] = 2 * OBJ[13 + i];
  }
  o.radius = OBJ[13];
  o.half = OBJ[14];
  // Bars and pens run along their axis with the palm on the dorsal side; slabs are entered
  // from the edge, fingers first.
  if (OBJ[0] === SLAB) {
    for (let i = 0; i < 3; i++) {
      const j = (i + 1) % 3, k = (i + 2) % 3;
      g.palm[i] = -OBJ[4 + i];
      g.along[i] = OBJ[4 + k] * OBJ[10 + j] - OBJ[4 + j] * OBJ[10 + k];
    }
  } else {
    const ball = OBJ[0] === SPHERE, ax = ball ? 1 : OBJ[4], ay = ball ? 0 : OBJ[5], az = ball ? 0 : OBJ[6];
    // Up the hand's dorsal axis, or toward the forearm when the bar itself points that way.
    const up = Math.abs(ay) < 0.9 ? 1 : 0, k = up ? ay : -az, x = -k * ax, y = up - k * ay, z = (up ? 0 : -1) - k * az, l = Math.sqrt(x * x + y * y + z * z);
    g.along[0] = ax; g.along[1] = ay; g.along[2] = az;
    g.palm[0] = x / l; g.palm[1] = y / l; g.palm[2] = z / l;
  }
  return out;
}

function freezeFit(b) {
  const o = b.object, base = { center: o.center };
  const object = o.kind === 'sphere' ? graspSphere({ ...base, radius: o.radius })
    : o.kind === 'cylinder' ? graspCylinder({ ...base, axis: o.axis, radius: o.radius, half: o.half })
      : graspSlab({ ...base, normal: o.normal, axis: o.axis, size: o.size });
  return Object.freeze({
    shape: freezeHandShape(b.shape), object, gaps: Object.freeze(Array.from(b.gaps)),
    grip: Object.freeze({ along: Object.freeze([...b.grip.along]), palm: Object.freeze([...b.grip.palm]) }),
  });
}

// ── Seeds ────────────────────────────────────────────────────────────────────

const deg = (thumb, fingers, arch) => {
  const q = createHandJoints();
  thumb.forEach((v, i) => { q[i] = v * DEG; });
  fingers.forEach(([mcp, pip, dip, abd = 0], f) => {
    const J = 4 + f * 4;
    q[J] = mcp * DEG; q[J + 1] = abd * DEG; q[J + 2] = pip * DEG; q[J + 3] = dip * DEG;
  });
  q[20] = arch * DEG;
  return q;
};
// Fingers that take no part in a short grip fold loosely beside it.
const FOLDED = deg([0, 0, 0, 0], [[58, 76, 46], [62, 80, 48], [66, 80, 48], [68, 76, 46]], 0);

const ALL = Object.freeze([1, 2, 3, 4]);

// Slides the packed round object along -Y until it just touches the palm, plus the standoff.
function seatOnPalm() {
  let lo = -0.2, hi = 0;
  const ball = OBJ[0] === SPHERE, reach = ball ? 0 : Math.min(OBJ[14], NUM[EXTENT]);
  for (let n = 0; n < 40; n++) {
    const y = (lo + hi) / 2;
    let g = Infinity;
    for (let k = -4; k <= 4; k++) {
      if (ball && k !== 0) continue;
      const s = (k / 4) * reach;
      POINT[0] = OBJ[1] + OBJ[4] * s; POINT[1] = y + OBJ[5] * s; POINT[2] = OBJ[3] + OBJ[6] * s;
      palmDistanceTo(F.form, Q, POINT, 0, ONE);
      if (ONE[0] < g) g = ONE[0];
    }
    if (g - OBJ[13] > GRASP_CLEARANCE) lo = y; else hi = y;
  }
  OBJ[2] = lo - NUM[STANDOFF];
}

// Closes the packed object from the posture in `Q` and writes the result.
function wrapObject(out, opts, contact) {
  const digits = opts.digits || ALL, rest = opts.rest || null, seed = opts.seed || null, reach = opts.reach || null;
  let mask = 0;
  for (let i = 0; i < digits.length; i++) mask |= 1 << digits[i];
  if (seed) copyHandJoints(Q, seed);
  if (rest) {
    for (let d = 1; d < 5; d++) {
      if (mask & (1 << d)) continue;
      const J = d * 4;
      for (let k = 0; k < 4; k++) { HELD[k] = Q[J + k]; Q[J + k] = rest[J + k]; }
      solveDigitFrame(Q, d, F);
      objectGapTo(F, d, 0);
      // A resting finger that would cut into the object closes on it with the others.
      if (F.gap[0] < 0) { mask |= 1 << d; for (let k = 0; k < 4; k++) Q[J + k] = HELD[k]; }
    }
  }
  NUM[REACH] = reach ? reach[0] : 88 * DEG; NUM[REACH + 1] = reach ? reach[1] : 104 * DEG; NUM[REACH + 2] = reach ? reach[2] : 60 * DEG;
  START.set(Q);
  SEED.set(Q);
  solveHandFrame(Q, F);
  closeFingers(mask);
  separate(mask);
  if (opts.thumb !== 'rest') { NUM[STIFF] = 3; search(WRAP_COST, useThumb(0)); }
  for (let i = 0; i < 3; i++) POINT[i] = contact ? contact[i] : OBJ[1 + i];
  return finish(out, POINT, opts);
}

function seedFingers(thumb, curl, arch) {
  Q.fill(0);
  for (let i = 0; i < 4; i++) Q[i] = thumb[i] * DEG;
  for (let d = 1; d < 5; d++) { Q[d * 4] = -6 * DEG; Q[d * 4 + 2] = curl[0] * DEG; Q[d * 4 + 3] = curl[0] * 0.5 * DEG; }
  Q[20] = arch[0] * DEG;
}
const _thumb = new Float64Array(4), _curl = new Float64Array(1), _arch = new Float64Array(1);

const isAnchor = (t) => Boolean(t && t.node && t.y && t.z);

/**
 * Wraps the fingers, and optionally the thumb, onto an object.
 *
 * `target` is a grasp object placed in the grip frame, or a contract frame of kind `grips`
 * or `handle` from `anchorsOf(object)`: its radius, length and `handPose` then choose the grip,
 * and `placeGrasp` puts the hand on it.
 *
 * `digits` lists the fingers that close (1 index ... 4 little); the others keep `rest`.
 * `curl` is the PIP angle in degrees the fingers start from. `thumb` is `'wrap'` or `'rest'`.
 * Returns `{ shape, object, gaps, grip }`, where `shape.contact` is the object centre unless
 * `contact` says otherwise.
 */
export function fitGraspInto(out, target, opts = NONE) {
  if (isAnchor(target)) {
    const fit = fitTagged(target, opts);
    if (!fit) return fitAnchorInto(out, target, opts);
    copyHandShape(out.shape, fit.shape);
    out.gaps.set(fit.gaps);
    out.object.kind = fit.object.kind;
    for (const k of OBJECT_VECTORS) for (let i = 0; i < 3; i++) out.object[k][i] = fit.object[k]?.[i] ?? 0;
    out.object.radius = fit.object.radius ?? 0;
    out.object.half = fit.object.half ?? 0;
    for (let i = 0; i < 3; i++) {
      out.grip.along[i] = fit.grip.along[i];
      out.grip.palm[i] = fit.grip.palm[i];
    }
    return out;
  }
  begin(opts);
  packObject(target);
  const t = opts.thumbSeed;
  _thumb[0] = t ? t[0] : 30; _thumb[1] = t ? t[1] : 30; _thumb[2] = t ? t[2] : 12; _thumb[3] = t ? t[3] : 24;
  _curl[0] = opts.curl ?? 14; _arch[0] = opts.arch ?? 10;
  seedFingers(_thumb, _curl, _arch);
  return wrapObject(out, opts, opts.contact);
}

/**
 * Cylindrical grasp. The bar crosses the palm `tilt` degrees off the knuckle line, `seat`
 * metres from the wrist, its middle `across` metres toward the thumb. Thin bars sit in the
 * palm; wide ones are held `standoff` metres clear of it on curled fingers. Both default to
 * the natural value for the radius.
 */
export function fitCylinderGraspInto(out, opts) {
  begin(opts);
  const r = positive('radius', opts.radius) / NUM[SCALE], u = Math.max(0, Math.min(1, (r - 0.014) / 0.022)), tilt = (opts.tilt ?? 10) * DEG;
  OBJ[0] = CYLINDER;
  OBJ[1] = opts.across || 0; OBJ[3] = opts.seat ?? 0.0730 + 0.0035 * u;
  OBJ[4] = Math.cos(tilt); OBJ[5] = 0; OBJ[6] = Math.sin(tilt);
  OBJ[13] = r; OBJ[14] = positive('half', opts.half ?? 0.2) / NUM[SCALE];
  NUM[EXTENT] = 0.024; NUM[STANDOFF] = opts.standoff ?? 0.011 * u;
  _thumb[0] = 36 - 20 * u; _thumb[1] = 28 + 12 * u; _thumb[2] = 22 - 16 * u; _thumb[3] = 36 - 16 * u;
  _curl[0] = opts.curl ?? 14 + 26 * u; _arch[0] = opts.arch ?? 10;
  const t = opts.thumbSeed;
  if (t) for (let i = 0; i < 4; i++) _thumb[i] = t[i];
  seedFingers(_thumb, _curl, _arch);
  seatOnPalm();
  return wrapObject(out, opts, opts.contact);
}

// Narrow shafts can slip under the thumb web. Move the shaft toward the
// finger pads and refit the whole chain rather than forcing the thumb shut.
const WRAP_SEATS = Object.freeze([0.080, 0.084, 0.077, 0.087, 0.073, 0.089]);
// Both callers supply a private options record.
function fitWrapInto(out, opts) {
  const scale = opts.scale || opts.figure?.scale || 1;
  if (opts.seat != null || opts.thumb === 'rest' || opts.radius / scale > 0.018)
    return fitCylinderGraspInto(out, opts);
  let best = Infinity, seat = 0;
  for (let i = 0; i < WRAP_SEATS.length; i++) {
    opts.seat = WRAP_SEATS[i];
    fitCylinderGraspInto(out, opts);
    let error = Math.abs(out.gaps[0] - GRASP_CLEARANCE);
    const digits = opts.digits || ALL;
    for (let j = 0; j < digits.length; j++)
      error = Math.max(error, Math.abs(out.gaps[digits[j]] - GRASP_CLEARANCE));
    if (error < 0.0008) return out;
    if (error < best) { best = error; seat = WRAP_SEATS[i]; }
  }
  opts.seat = seat;
  return fitCylinderGraspInto(out, opts);
}

/** Power grip across the palm. Sizes are in stage metres. */
export function fitWrapGrasp(radius, opts = NONE) {
  return freezeFit(fitWrapInto(RESULT, { tilt: 0, ...opts, radius }));
}

/** Spherical grasp: fingers fan over a ball seated against the palm, thumb opposing. */
export function fitSphereGraspInto(out, opts) {
  begin(opts);
  const r = positive('radius', opts.radius) / NUM[SCALE], fan = Math.max(0, Math.min(1, (r - 0.018) / 0.022)), curl = 24 + 14 * fan;
  OBJ[0] = SPHERE;
  OBJ[1] = 0.002; OBJ[3] = opts.seat ?? 0.079; OBJ[13] = r;
  OBJ[4] = 1; OBJ[5] = 0; OBJ[6] = 0;
  NUM[STANDOFF] = 0.006 + 0.004 * fan;
  _thumb[0] = 26 - 18 * fan; _thumb[1] = 38; _thumb[2] = 4; _thumb[3] = 20;
  _curl[0] = curl; _arch[0] = opts.arch ?? 18;
  seedFingers(_thumb, _curl, _arch);
  for (let d = 1; d < 5; d++) Q[d * 4 + 3] = 12 * DEG;
  Q[5] = 7 * fan * DEG; Q[13] = 6 * fan * DEG; Q[17] = 11 * fan * DEG;
  seatOnPalm();
  return wrapObject(out, opts, opts.contact);
}

// Closed and open ends of each pinch, interpolated by object thickness.
const PINCH = Object.freeze({
  precision: {
    id: 0, span: 0.055,
    closed: deg([33, 34, 0, 6], [[37, 44, 28, 1], [33, 40, 24], [27, 36, 22], [24, 32, 20]], 10),
    open: deg([4, 44, -2, 4], [[24, 26, 14, 1], [22, 24, 14], [18, 22, 14], [16, 20, 12]], 8),
  },
  chuck: {
    id: 1, span: 0.060,
    closed: deg([36, 34, 0, 6], [[40, 42, 26, 0], [42, 42, 26, -1], [36, 42, 26], [32, 38, 24]], 14),
    open: deg([6, 46, -2, 4], [[28, 26, 14, 1], [30, 26, 14, 0], [27, 28, 16], [25, 26, 16]], 10),
  },
  book: {
    id: 2, span: 0.050,
    closed: deg([32, 40, 2, 14], [[46, 18, 10], [47, 18, 10], [46, 19, 10], [42, 20, 10]], 6),
    open: deg([10, 46, 0, 6], [[30, 14, 8], [31, 14, 8], [30, 15, 8], [27, 16, 8]], 6),
  },
  lateral: {
    id: 3, span: 0.030,
    closed: deg([14, 6, 8, 14], [[45, 62, 38], [54, 68, 42], [56, 70, 44], [58, 66, 42]], 12),
    open: deg([2, 14, 4, 4], [[45, 62, 38], [54, 68, 42], [56, 70, 44], [58, 66, 42]], 12),
  },
});
const PRECISION = 0, BOOK = 2, LATERAL = 3;

// Contact point `AT` and outward normal `N` of the finger side of the pinch.
function opposite() {
  if (pinchStyle === LATERAL) {
    // Radial side of the index, on the middle phalanx toward the DIP joint.
    const D = F.dirs, P = F.pads, J = F.points, w = F.form.width, r = w[5] + (w[6] - w[5]) * 0.6;
    const sx = P[13] * D[14] - P[14] * D[13], sy = P[14] * D[12] - P[12] * D[14], sz = P[12] * D[13] - P[13] * D[12];
    let x = sx * 0.94 + P[12] * 0.34, y = sy * 0.94 + P[13] * 0.34, z = sz * 0.94 + P[14] * 0.34;
    if (x < 0) { x = -x; y = -y; z = -z; }
    const l = Math.sqrt(x * x + y * y + z * z);
    N[0] = x / l; N[1] = y / l; N[2] = z / l;
    for (let i = 0; i < 3; i++) AT[i] = J[15 + i] + (J[18 + i] - J[15 + i]) * 0.6 + N[i] * r;
    return;
  }
  fingertipPadTo(F, 1, AT);
  for (let i = 0; i < 3; i++) N[i] = F.pads[15 + i];
  if (pinchStyle !== PRECISION) {
    fingertipPadTo(F, 2, PAD2);
    for (let i = 0; i < 3; i++) { AT[i] = (AT[i] + PAD2[i]) / 2; N[i] += F.pads[24 + i]; }
  }
  const l = Math.sqrt(N[0] * N[0] + N[1] * N[1] + N[2] * N[2]);
  for (let i = 0; i < 3; i++) N[i] /= l;
}

// The slab between the pads, pushed off the finger side until no phalanx cuts into it.
function slabNow() {
  opposite();
  const D = F.dirs, k = D[15] * N[0] + D[16] * N[1] + D[17] * N[2];
  const x = D[15] - k * N[0], y = D[16] - k * N[1], z = D[17] - k * N[2], l = Math.sqrt(x * x + y * y + z * z);
  OBJ[0] = SLAB;
  OBJ[4] = x / l; OBJ[5] = y / l; OBJ[6] = z / l;
  OBJ[10] = N[0]; OBJ[11] = N[1]; OBJ[12] = N[2];
  OBJ[7] = N[1] * OBJ[6] - N[2] * OBJ[5]; OBJ[8] = N[2] * OBJ[4] - N[0] * OBJ[6]; OBJ[9] = N[0] * OBJ[5] - N[1] * OBJ[4];
  OBJ[13] = NUM[SIZE_A] / 2; OBJ[14] = NUM[SIZE_B] / 2; OBJ[15] = NUM[THICK] / 2;
  NUM[LIFT] = GRASP_CLEARANCE;
  placeSlab();
  for (let pass = 0; pass < 3; pass++) {
    // Flat fingers lie on a book with their whole length, not just the outer segments.
    const from = pinchStyle === LATERAL || pinchStyle === BOOK ? 0 : 1;
    objectGapTo(F, 1, from);
    ONE[0] = F.gap[0];
    if (pinchStyle !== LATERAL && pinchStyle !== PRECISION) {
      objectGapTo(F, 2, from);
      if (F.gap[0] < ONE[0]) ONE[0] = F.gap[0];
    }
    ONE[0] = GRASP_CLEARANCE - ONE[0];
    if (ONE[0] < -0.0005) ONE[0] = -0.0005;
    NUM[LIFT] += ONE[0];
    placeSlab();
  }
}

// Centre of the slab at `NUM[LIFT]` off the finger side, moved out along the fingertip.
function placeSlab() {
  const D = F.dirs;
  for (let i = 0; i < 3; i++) OBJ[1 + i] = AT[i] + N[i] * (OBJ[15] + NUM[LIFT]) + D[15 + i] * NUM[OFFSET];
}

function pinchCost(count) {
  if (pinchStyle !== LATERAL) {
    coupleFinger(1);
    solveDigitFrame(Q, 1, F);
    if (pinchStyle !== PRECISION) { coupleFinger(2); solveDigitFrame(Q, 2, F); }
  }
  solveDigitFrame(Q, 0, F);
  slabNow();
  fingertipPadTo(F, 0, PAD);
  const reach = NUM[THICK] / 2 + GRASP_CLEARANCE;
  let e = 0;
  for (let i = 0; i < 3; i++) { const d = (PAD[i] - OBJ[1 + i] - N[i] * reach + F.dirs[15 + i] * NUM[OFFSET]) * MM; e += d * d; }
  const f = F.pads[6] * N[0] + F.pads[7] * N[1] + F.pads[8] * N[2];
  objectGapTo(F, 0, 2);
  const off = Math.max(0, F.gap[0]) * MM;
  e = (pinchStyle === LATERAL ? e + 10 * (1 + f) : e * 2 + 24 * (1 + f)) + 3 * off * off;
  COST[0] = e;
  if (pinchStyle !== LATERAL && pinchStyle !== PRECISION) {
    fingertipPadTo(F, 1, AT); fingertipPadTo(F, 2, PAD2);
    const step = ((AT[0] - PAD2[0]) * N[0] + (AT[1] - PAD2[1]) * N[1] + (AT[2] - PAD2[2]) * N[2]) * MM;
    COST[0] += 12 * step * step;
    digitGapTo(F, 1, 2); addOverlap();
    digitGapTo(F, 2, 3); addOverlap();
  }
  addTrespass(0, true, 14);
  addStrain(count, STIFF);
}

/**
 * Pinch closed to `thickness` metres. `style` is `'precision'` (thumb against index),
 * `'chuck'` (thumb against index and middle), `'book'` (thumb against flat fingers) or
 * `'lateral'` (thumb on the side of the index, the key grip). The returned slab lies between
 * the pads; `size` sets its sides along and across the fingertips and `offset` moves it
 * outward along them, so a book or card can be held near its edge.
 */
export function fitPinchGraspInto(out, opts) {
  begin(opts);
  const style = opts.style || 'precision', P = PINCH[style];
  if (!P) throw new RangeError(`fitPinchGrasp: unknown style '${style}'`);
  const t = positive('thickness', opts.thickness) / NUM[SCALE];
  if (t > P.span + 1e-9) throw new RangeError(`fitPinchGrasp: ${style} pinch spans at most ${P.span * NUM[SCALE]} m`);
  const u = t / P.span, size = opts.size;
  pinchStyle = P.id;
  NUM[THICK] = t; NUM[SIZE_A] = (size ? size[0] : 0.03) / NUM[SCALE]; NUM[SIZE_B] = (size ? size[1] : 0.03) / NUM[SCALE]; NUM[OFFSET] = (opts.offset || 0) / NUM[SCALE];
  for (let i = 0; i < HAND_JOINT_COUNT; i++) Q[i] = P.closed[i] + (P.open[i] - P.closed[i]) * u;
  SEED.set(Q);
  solveHandFrame(Q, F);
  let n = 0;
  if (pinchStyle !== LATERAL) { n = useFinger(n, 1); if (pinchStyle !== PRECISION) n = useFinger(n, 2); }
  n = useThumb(n);
  NUM[STIFF] = 1.6;
  search(PINCH_COST, n);
  if (pinchStyle !== LATERAL && pinchStyle !== PRECISION) {
    // Fingers that still hover above the slab settle onto it.
    const from = pinchStyle === BOOK ? 0 : 1;
    for (let d = 1; d < (pinchStyle === BOOK ? 5 : 3); d++) {
      const J = d * 4;
      closingGapTo(d, from, false);
      for (let k = 0; k < 40 && F.gap[0] < GRASP_CLEARANCE; k++) { Q[J] -= 0.5 * DEG; closingGapTo(d, from, false); }
      NUM[REACH] = Q[J] + 20 * DEG;
      closeJoint(d, from, J, REACH, false);
    }
  }
  if (opts.edge) for (let i = 0; i < 3; i++) POINT[i] = OBJ[1 + i] - OBJ[4 + i] * OBJ[13];
  else for (let i = 0; i < 3; i++) POINT[i] = OBJ[1 + i] - F.dirs[15 + i] * NUM[OFFSET];
  return finish(out, POINT, opts);
}

const TRIPOD_SEED = deg([30, 28, 2, 24], [[44, 50, 22], [54, 60, 34], [60, 68, 42], [62, 64, 40]], 18);
const UP = new Float64Array(3), SIDE = new Float64Array(3), GRIP = new Float64Array(3);

// Target on the pen surface at angle `NUM[EXTRA]` around it, `NUM[BIAS]` up the barrel.
function penSpot() {
  const c = Math.cos(NUM[EXTRA]), s = Math.sin(NUM[EXTRA]);
  for (let i = 0; i < 3; i++) {
    NORMAL[i] = UP[i] * c + SIDE[i] * s;
    TARGET[i] = GRIP[i] + OBJ[4 + i] * NUM[BIAS] + NORMAL[i] * (OBJ[13] + GRASP_CLEARANCE);
  }
}

/**
 * Dynamic tripod on a pen of the given `radius`: index pad on top, thumb pad at the side,
 * middle finger underneath, barrel resting against the web. `object.axis` points from the
 * writing tip to the far end.
 */
export function fitTripodGraspInto(out, opts) {
  begin(opts);
  const r = positive('radius', opts.radius) / NUM[SCALE], half = (opts.half ?? 0.07) / NUM[SCALE];
  Q.set(TRIPOD_SEED);
  SEED.set(Q);
  solveHandFrame(Q, F);
  // The barrel runs from under the index pad back over the radial side of the index knuckle.
  fingertipPadTo(F, 1, PAD);
  const P = F.points, D = F.pads, knuckle = F.form.width[4];
  let x = P[12] + knuckle + 0.003 + r * 0.6, y = P[13] - 0.001, z = P[14] + 0.006;
  for (let i = 0; i < 3; i++) GRIP[i] = PAD[i] + D[15 + i] * r;
  x -= GRIP[0]; y -= GRIP[1]; z -= GRIP[2];
  const l = Math.sqrt(x * x + y * y + z * z), slide = half - (opts.tip ?? 0.030) / NUM[SCALE];
  OBJ[0] = CYLINDER;
  OBJ[4] = x / l; OBJ[5] = y / l; OBJ[6] = z / l; OBJ[13] = r; OBJ[14] = half;
  // Pen centre slides along the barrel so the pads hold it `tip` metres from the point.
  for (let i = 0; i < 3; i++) OBJ[1 + i] = GRIP[i] + OBJ[4 + i] * slide;
  const k = D[15] * OBJ[4] + D[16] * OBJ[5] + D[17] * OBJ[6];
  let m = 0;
  for (let i = 0; i < 3; i++) { UP[i] = k * OBJ[4 + i] - D[15 + i]; m += UP[i] * UP[i]; }
  m = Math.sqrt(m);
  for (let i = 0; i < 3; i++) UP[i] /= m;
  SIDE[0] = UP[1] * OBJ[6] - UP[2] * OBJ[5]; SIDE[1] = UP[2] * OBJ[4] - UP[0] * OBJ[6]; SIDE[2] = UP[0] * OBJ[5] - UP[1] * OBJ[4];
  if (SIDE[0] < 0) for (let i = 0; i < 3; i++) SIDE[i] = -SIDE[i];
  NUM[EXTRA] = 0; NUM[BIAS] = 0; NUM[FACING] = 0.6; NUM[STIFF] = 0.15;
  penSpot();
  movePad(1, true, 0);
  // The middle finger carries the barrel on the radial side of its last phalanx.
  NUM[STIFF] = 1.5;
  search(TOUCH_COST, useFinger(0, 2));
  for (let d = 3; d < 5; d++) {
    const J = d * 4;
    Q[J] = Math.max(Q[J], Q[8] + (d - 2) * 3 * DEG);
    Q[J + 2] = Math.max(Q[J + 2], Q[10] + 4 * DEG);
    Q[J + 3] = Q[J + 2] * HAND_DIP_COUPLING;
    solveDigitFrame(Q, d, F);
  }
  NUM[EXTRA] = 112 * DEG; NUM[BIAS] = 0.004; NUM[FACING] = 1.2; NUM[STIFF] = 0.15;
  penSpot();
  movePad(0, true, 14);
  return finish(out, GRIP, opts);
}

const SCISSOR_SEED = deg([14, 18, 8, 20], [[20, 26, 12], [24, 26, 13], [44, 48, 30], [52, 48, 30]], 12);

// Room between index and middle for the cigar, in `ONE[0]`; `PAD` and `PAD2` are the two axes.
function scissorRoom() {
  solveDigitFrame(Q, 1, F);
  solveDigitFrame(Q, 2, F);
  const P = F.points, w = F.form.width, u = NUM[ALONG];
  for (let i = 0; i < 3; i++) { PAD[i] = P[15 + i] + (P[18 + i] - P[15 + i]) * u; PAD2[i] = P[27 + i] + (P[30 + i] - P[27 + i]) * u; }
  const x = PAD[0] - PAD2[0], y = PAD[1] - PAD2[1], z = PAD[2] - PAD2[2];
  ONE[0] = Math.sqrt(x * x + y * y + z * z) - (w[5] + (w[6] - w[5]) * u) - (w[9] + (w[10] - w[9]) * u) - 2 * (OBJ[13] + GRASP_CLEARANCE + NUM[EXTRA]);
}

// Opens the two fingers just far enough and lays the cylinder between them.
function spreadScissor() {
  let lo = -6, hi = 22;
  for (let n = 0; n < 40; n++) {
    const u = (lo + hi) / 2;
    // The index gives most of the opening, the middle finger the rest.
    Q[5] = u * 0.7 * DEG; Q[9] = -u * 0.5 * DEG;
    scissorRoom();
    if (ONE[0] < 0) lo = u; else hi = u;
  }
  scissorRoom();
  if (ONE[0] < -1e-6) throw new RangeError('fitScissorGrasp: radius is too large to hold between two fingers');
  const w = F.form.width, off = w[5] + (w[6] - w[5]) * NUM[ALONG] + OBJ[13] + GRASP_CLEARANCE + NUM[EXTRA] + NUM[BIAS];
  let x = PAD2[0] - PAD[0], y = PAD2[1] - PAD[1], z = PAD2[2] - PAD[2];
  const l = Math.sqrt(x * x + y * y + z * z), c = Math.cos(NUM[LEAN]), s = Math.sin(NUM[LEAN]);
  x /= l; y /= l; z /= l;
  OBJ[1] = PAD[0] + x * off; OBJ[2] = PAD[1] + y * off; OBJ[3] = PAD[2] + z * off;
  for (let i = 0; i < 3; i++) N[i] = (F.pads[12 + i] + F.pads[21 + i]) * c + (F.dirs[12 + i] + F.dirs[21 + i]) * s;
  const k = N[0] * x + N[1] * y + N[2] * z;
  N[0] -= k * x; N[1] -= k * y; N[2] -= k * z;
  const m = Math.sqrt(N[0] * N[0] + N[1] * N[1] + N[2] * N[2]);
  OBJ[4] = N[0] / m; OBJ[5] = N[1] / m; OBJ[6] = N[2] / m;
}

/**
 * Scissor hold of a slim cylinder between index and middle finger, as for a cigar. `along`
 * places it on the fingers as a share of the middle phalanx, farther out for thicker ones;
 * the axis stands off the palm.
 */
export function fitScissorGraspInto(out, opts) {
  begin(opts);
  const r = positive('radius', opts.radius) / NUM[SCALE];
  OBJ[0] = CYLINDER; OBJ[13] = r; OBJ[14] = (opts.half ?? 0.06) / NUM[SCALE];
  NUM[ALONG] = opts.along ?? 0.5 + 0.5 * Math.max(0, Math.min(1, (r - 0.006) / 0.007));
  NUM[LEAN] = (opts.lean ?? 16) * DEG; NUM[EXTRA] = 0; NUM[BIAS] = 0;
  Q.set(SCISSOR_SEED);
  spreadScissor();
  for (let n = 0; n < 12; n++) {
    objectGapTo(F, 1, 0);
    const g1 = F.gap[0];
    objectGapTo(F, 2, 0);
    const g2 = F.gap[0];
    if (Math.abs(g1 - GRASP_CLEARANCE) + Math.abs(g2 - GRASP_CLEARANCE) < 2e-5) break;
    NUM[EXTRA] += GRASP_CLEARANCE - (g1 + g2) / 2;
    NUM[BIAS] += (g2 - g1) / 2;
    spreadScissor();
  }
  for (let i = 0; i < 3; i++) POINT[i] = OBJ[1 + i];
  return finish(out, POINT, opts);
}

// ── Anchors ──────────────────────────────────────────────────────────────────

// Options handed from an anchor to its fitter; one reused record.
const VIA = {
  figure: null, form: null, scale: 0.1, radius: 0.1, half: 0.1, across: 0.1, digits: ALL, rest: FOLDED, thickness: 0.1, style: 'precision',
  size: [0.1, 0.1], offset: 0.1, edge: false, tip: undefined, thumb: 'wrap', tilt: undefined, wristPitch: 0.1, wristYaw: 0.1,
};
const FIRST = [Object.freeze([1]), Object.freeze([1]), Object.freeze([1, 2]), Object.freeze([1, 2, 3]), ALL];
const FINGER_PITCH = 0.0205;
const HOOK_THUMB = Object.freeze([8, 18, 4, 10]);

const relativeGrip = new T.Matrix4();

/** Metres of anchor space per metre of the canonical hand. A common stage
 * transform cancels out, while scaling the prop alone changes its aperture. */
export function gripScale(anchor, figure, override) {
  const hand = override ?? ((figure?.scale ?? 1) * (figure?.dims?.handScale ?? 1));
  const { node } = anchor, stage = figure?.root?.parent;
  if (!node?.isObject3D) return hand;
  node.updateWorldMatrix(true, false);
  if (stage) {
    if (node.parent !== stage) stage.updateWorldMatrix(true, false);
    relativeGrip.copy(stage.matrixWorld).invert().multiply(node.matrixWorld);
  } else relativeGrip.copy(node.matrixWorld);
  const size = relativeGrip.getMaxScaleOnAxis();
  if (!(size > 0 && Number.isFinite(size)) || Math.abs(relativeGrip.determinant() / size ** 3 - 1) > 1e-6)
    throw new RangeError('Grip anchors require a uniform positive scale');
  // Remove roundoff from rigid rotations before comparing cached dimensions.
  return hand / (Math.round(size * 1e12) / 1e12 || size);
}

/** Interpret the action before the dimensions. A button and a pen may be the same width. */
export function gripProfile(anchor, scale = 1) {
  const pose = anchor?.handPose;
  const radius = anchor?.radius / scale, length = anchor?.length / scale;
  const push = anchor?.motion === 'push' && anchor.kind !== 'bar' && pose !== 'handle_grip';
  if (pose === 'point' || pose === 'type_hover' || (push && radius < 0.016)) return 'press';
  if (pose === 'rest_flat' || pose === 'flat_rest' || pose === 'palm_open' || push) return 'palm';
  if (pose === 'cigar_hold') return 'scissor';
  if (pose === 'key_pinch') return 'lateral';
  if (pose === 'book_hold') return 'book';
  if (pose === 'chuck') return 'chuck';
  if (pose === 'pinch') return 'pinch';
  if (pose === 'tripod') return 'tripod';
  if (anchor?.kind === 'knob') return radius < 0.022 ? 'pinch' : 'sphere';
  if (anchor?.kind === 'ring' || pose === 'hook' ||
      (anchor?.role === 'support' && radius < 0.007 && pose === 'handle_grip')) return 'hook';
  if (pose === 'writing_pinch') {
    if (anchor.role === 'operate' && length >= 0.03) return 'tripod';
    return anchor.role === 'support' && length >= 0.03 ? 'chuck' : 'pinch';
  }
  if (pose === 'cup_cradle' && radius <= 0.012 && length <= 0.055) return 'loop';
  return 'wrap';
}

export function gripFingerCount(anchor, scale, profile) {
  if (profile === 'pinch' || profile === 'lateral' || profile === 'press') return 1;
  if (profile === 'tripod' || profile === 'chuck' || profile === 'scissor' || profile === 'loop') return 2;
  if (profile === 'palm') return 0;
  if (profile === 'sphere' || profile === 'book' || anchor.radius / scale > 0.018) return 4;
  return clamp(Math.floor(anchor.length / scale / FINGER_PITCH + 0.6), 1, 4);
}

// Find the leading skin point on a straight index or open hand. The contact
// lies on the surface, not at the centre of an imaginary grasped handle.
function surfaceFit(out, opts, press) {
  begin(opts);
  Q.set(press ? HAND_POSES.point.joints : HAND_POSES.flat_rest.joints);
  solveHandFrame(Q, F);
  const b = F.balls;
  let lead = -Infinity, at = 0;
  for (let d = 0; d < 5; d++) {
    for (let i = (16 * d + F.form.from[d]) * 4; i < 64 * (d + 1); i += 4) {
      const extent = (press ? b[i + 2] : -b[i + 1]) + b[i + 3];
      if (extent > lead) { lead = extent; at = i; }
    }
  }
  for (let i = 0; i < 3; i++) POINT[i] = b[at + i];
  POINT[press ? 2 : 1] = (press ? 1 : -1) * (lead + GRASP_CLEARANCE);
  OBJ.fill(0);
  OBJ[0] = SLAB;
  OBJ[4] = 1; OBJ[press ? 8 : 9] = 1; OBJ[press ? 12 : 11] = press ? -1 : 1;
  OBJ[13] = opts.radius / NUM[SCALE]; OBJ[14] = opts.half / NUM[SCALE]; OBJ[15] = 0.005;
  for (let i = 0; i < 3; i++) OBJ[1 + i] = POINT[i] - OBJ[10 + i] * OBJ[15];
  finish(out, POINT, opts);
  for (let i = 0; i < 3; i++) {
    out.grip.along[i] = OBJ[7 + i];
    out.grip.palm[i] = OBJ[10 + i];
  }
  return out;
}

// Chooses the grip an anchor asks for. Radius and length are metres in the object.
function fitAnchorInto(out, anchor, opts) {
  if (!(anchor.radius > 0) || !(anchor.length > 0)) throw new RangeError('fitGrasp: only `grips` and `handle` anchors can be grasped');
  const v = VIA, scale = gripScale(anchor, opts.figure, opts.scale), profile = gripProfile(anchor, scale);
  v.figure = opts.figure || null; v.form = opts.form || null; v.scale = scale;
  v.wristPitch = opts.wristPitch || 0; v.wristYaw = opts.wristYaw || 0;
  v.radius = anchor.radius; v.half = opts.half ?? anchor.length / 2; v.thumb = opts.thumb || 'wrap'; v.tilt = opts.tilt;
  v.edge = false; v.offset = 0; v.across = 0; v.digits = ALL; v.thumbSeed = null; v.seat = opts.seat;
  if (profile === 'press' || profile === 'palm') return surfaceFit(out, v, profile === 'press');
  if (profile === 'sphere') return fitSphereGraspInto(out, v);
  if (profile === 'scissor') return fitScissorGraspInto(out, v);
  if (profile === 'loop') {
    v.hold = 'handle_loop'; v.handleRadius = anchor.radius; v.handleLength = anchor.length;
    v.across = 0.024;
    return fitVesselHoldInto(out, v);
  }
  if (profile === 'tripod') {
    // The pen runs well past the gripped section on both sides.
    v.half = opts.half ?? 0.07; v.tip = opts.tip;
    return fitTripodGraspInto(out, v);
  }
  if (profile === 'pinch' || profile === 'chuck' || profile === 'lateral' || profile === 'book') {
    const book = profile === 'book';
    v.style = profile === 'pinch' ? 'precision' : profile; v.thickness = 2 * anchor.radius;
    // A book is entered from its edge; a knob is held at its middle.
    v.size[0] = book ? 0.12 : profile === 'lateral' ? 0.04 : 2 * anchor.radius;
    v.size[1] = anchor.length; v.offset = book ? 0.034 : 0; v.edge = book;
    return fitPinchGraspInto(out, v);
  }
  // A short grip takes only as many fingers as it has room for, starting with the index.
  // Around anything wider than a bar all fingers follow, even past the end of the grip.
  const n = gripFingerCount(anchor, scale, profile);
  const form = opts.form || (opts.figure && opts.figure.arms[0].rig.form) || HAND_FORM;
  v.digits = opts.digits || FIRST[n];
  v.across = 0;
  if (v.digits.length < 4) { for (let i = 0; i < v.digits.length; i++) v.across += form.roots[v.digits[i] * 3] / v.digits.length; }
  if (profile === 'hook' && !opts.thumb) { v.thumb = 'rest'; v.thumbSeed = HOOK_THUMB; }
  // A turning lever crosses the palm diagonally, leaving room for the wrist
  // to descend as the fingers close near the free end.
  v.tilt = opts.tilt ?? (anchor.kind === 'lever' && anchor.motion === 'turn' ? 20 : 0);
  return fitWrapInto(out, v);
}

const _pos = new T.Vector3(), _qa = new T.Quaternion(), _qh = new T.Quaternion();
const _ma = new T.Matrix4(), _mb = new T.Matrix4();
const _ex = new T.Vector3(), _ey = new T.Vector3(), _ez = new T.Vector3(), _scl = new T.Vector3();

/**
 * Puts a fitted hand on an anchor: writes `pos`, `quat` and `hold` for `pose.hands[hand]` into
 * `out`, in the frame of the figure's parent. Call `updateMatrixWorld` on the object first.
 * `hand` is 0 (right) or 1 (left); `flip` turns the thumb toward the other end of the grip.
 */
export function placeGrasp(out, fit, anchor, figure, { hand = 0, flip = false } = NONE) {
  const mirror = hand === 0 ? 1 : -1, turn = flip ? -1 : 1, g = fit.grip, node = anchor.node, stage = figure.root.parent;
  // Hand basis: along the grip, toward the palm.
  _ey.set(g.along[0] * mirror * turn, g.along[1] * turn, g.along[2] * turn);
  _ez.set(g.palm[0] * mirror, g.palm[1], g.palm[2]);
  _ex.crossVectors(_ey, _ez);
  _mb.makeBasis(_ex, _ey, _ez);
  _qh.setFromRotationMatrix(_mb).invert();
  if (anchor.kind === 'crank') {
    // The rotating handle frame's Y runs from hub to knob. The free
    // roller itself runs along Z and the hand can stay above it.
    _ey.fromArray(anchor.z);
    _mb.copy(node.matrixWorld).invert();
    if (stage) _mb.multiply(stage.matrixWorld);
    _ez.set(0, 1, 0).transformDirection(_mb).projectOnPlane(_ey);
    if (_ez.lengthSq() < 1e-8) _ez.fromArray(anchor.y);
    _ez.normalize();
    _ma.makeBasis(_ex.crossVectors(_ey, _ez), _ey, _ez);
  } else if (anchor.kind === 'ring') _ma.makeBasis(_ex.fromArray(anchor.y).negate(), _ey.fromArray(anchor.x), _ez.fromArray(anchor.z));
  else _ma.makeBasis(_ex.fromArray(anchor.x), _ey.fromArray(anchor.y), _ez.fromArray(anchor.z));
  _ma.setPosition(anchor.origin[0], anchor.origin[1], anchor.origin[2]);
  _ma.premultiply(node.matrixWorld);
  if (stage) _ma.premultiply(_mb.copy(stage.matrixWorld).invert());
  _ma.decompose(_pos, _qa, _scl);
  _qa.multiply(_qh);
  const p = out.pos || (out.pos = [0.1, 0.1, 0.1]), q = out.quat || (out.quat = [0.1, 0.1, 0.1, 0.1]);
  p[0] = _pos.x; p[1] = _pos.y; p[2] = _pos.z;
  q[0] = _qa.x; q[1] = _qa.y; q[2] = _qa.z; q[3] = _qa.w;
  out.hold = 1;
  out.shape = fit.shape;
  return out;
}

// ── Frozen results ───────────────────────────────────────────────────────────

const RESULT = createGraspBuffer();

const OBJECT_VECTORS = Object.freeze(['center', 'axis', 'normal', 'across', 'size']);
const FAMILY_TYPE = Object.freeze({ book: 22, lateral: 16, scissor: 23, tripod: 20, hook: 15, pinch: 24, chuck: 8, sphere: 11 });
const hasGraspType = (a, opts) => a.graspType != null || opts.graspType != null || a.gripShape || opts.gripShape || a.task || opts.task;
// One solution per immutable contract and wearer. Mutable vector options are
// compared by value so editing a caller-owned array cannot reuse a stale fit.
const taggedFits = new WeakMap();
function sameOptions(prev, opts) {
  for (const key in prev) if (!Object.hasOwn(opts, key)) return false;
  for (const key in opts) {
    const a = prev[key], b = opts[key];
    if (a === b) continue;
    if (!Array.isArray(a) || a.length !== b?.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  }
  return true;
}
function fitTagged(anchor, opts) {
  const tagged = hasGraspType(anchor, opts);
  if (!tagged && anchor.kind !== 'knob') return null;
  const scale = gripScale(anchor, opts.figure, opts.scale);
  // Near the pinch-to-sphere boundary, seat the knob and little finger
  // together. Keep explicit joint and seating preferences on the fast fitter.
  if (!tagged && (gripProfile(anchor, scale) !== 'sphere' || opts.digits || opts.seat != null || opts.thumb)) return null;
  const wearer = opts.figure ?? NONE;
  const fits = taggedFits.get(anchor), prev = fits?.get(wearer);
  if (prev && prev.scale === scale && sameOptions(prev.opts, opts)) return prev.fit;
  const fit = fitGraspType(tagged ? opts.graspType ?? anchor.graspType : FAMILY_TYPE.sphere, { ...anchor, ...opts, scale });
  if (Object.isFrozen(anchor)) {
    const saved = { ...opts };
    for (const key in saved) {
      const value = saved[key];
      if (Array.isArray(value) || ArrayBuffer.isView(value)) saved[key] = Array.from(value);
    }
    const cache = fits ?? new WeakMap();
    if (!fits) taggedFits.set(anchor, cache);
    cache.set(wearer, { scale, opts: saved, fit });
  }
  return fit;
}

/** A declared shape or type requests a full plan-time solve. Standard
 * contracts keep their specialized fast fits and report the corresponding type. */
export function fitGrasp(target, opts = NONE) {
  if (!isAnchor(target)) return freezeFit(fitGraspInto(RESULT, target, opts));
  const tagged = fitTagged(target, opts);
  if (tagged) return tagged;
  const fit = freezeFit(fitAnchorInto(RESULT, target, opts));
  const family = gripProfile(target, VIA.scale);
  const profile = FAMILY_TYPE[family] ? graspType(FAMILY_TYPE[family]) :
    family === 'wrap' ? selectGrasp({ radius: target.radius, scale: VIA.scale }) : null;
  return Object.freeze({ ...fit, profile });
}
/** Frozen result of `fitCylinderGraspInto`. */
export const fitCylinderGrasp = (opts) => freezeFit(fitCylinderGraspInto(RESULT, opts));
/** Frozen result of `fitSphereGraspInto`. */
export const fitSphereGrasp = (opts) => freezeFit(fitSphereGraspInto(RESULT, opts));
/** Frozen result of `fitPinchGraspInto`. */
export const fitPinchGrasp = (opts) => freezeFit(fitPinchGraspInto(RESULT, opts));
/** Frozen result of `fitTripodGraspInto`. */
export const fitTripodGrasp = (opts) => freezeFit(fitTripodGraspInto(RESULT, opts));
/** Frozen result of `fitScissorGraspInto`. */
export const fitScissorGrasp = (opts) => freezeFit(fitScissorGraspInto(RESULT, opts));

// ── Multi-Hold Vessel Grips & Saucer Cradle ─────────────────────────────────

/** Supported realistic vessel holds for glasses, cups, mugs and tea glasses. */
export const VESSEL_HOLDS = Object.freeze([
  'pinch_rim',
  'wrap_body',
  'handle_loop',
  'base_cupped',
  'saucer_two_hand',
  'stem_pinch',
]);

// Soft relaxed ring & little fingers for upper-rim and stem pinches (clear of hot vessel wall).
const PINCH_RIM_FREE = deg([0, 0, 0, 0], [[28, 36, 20], [32, 40, 22], [18, 28, 16, -2], [12, 22, 12, -4]], 8);
// Curled ring & little fingers tucked cleanly under an ear-style mug handle.
const HANDLE_UNDER_REST = deg([0, 0, 0, 0], [[52, 74, 46], [58, 80, 48], [62, 78, 46, -2], [66, 74, 44, -4]], 10);

function rejectDir(v, n) {
  const k = v[0] * n[0] + v[1] * n[1] + v[2] * n[2];
  return unit([v[0] - k * n[0], v[1] - k * n[1], v[2] - k * n[2]]);
}

function unbendFreeClear(digit, minGap) {
  const J = digit * 4;
  for (let n = 0; n < 36; n++) {
    solveDigitFrame(Q, digit, F);
    objectGapTo(F, digit, 0);
    if (F.gap[0] >= minGap) return;
    Q[J] = Math.max(ROM_MIN[J], Q[J] - 2 * DEG);
    Q[J + 2] = Math.max(4 * DEG, Q[J + 2] - 1.5 * DEG);
    Q[J + 3] = Q[J + 2] * HAND_DIP_COUPLING;
  }
  solveDigitFrame(Q, digit, F);
}

/**
 * Fits a realistic drinking-vessel hold in the canonical grip frame with zero finger-through-vessel
 * clipping (`<= 1.0 mm` penetration).
 *
 * Supported `hold` values:
 * - `'pinch_rim'`        thumb + index + middle near the upper rim/wall, ring & little softly free
 * - `'wrap_body'`        full five-digit cylindrical wrap around the vessel body
 * - `'handle_loop'`      index + middle hook the ear handle, thumb braces atop the upper arch,
 *                        ring & little curl below the loop clear of the mug wall
 * - `'base_cupped'`      cupped palm & lower fingers cradling the lower body/base at a warm slant
 * - `'stem_pinch'`       thumb + index + middle pinching a slim wine-glass stem
 * - `'saucer_two_hand'`  drinking-hand hold (`'handle_loop'` if `hasHandle` else `'pinch_rim'`)
 *                        paired with a second-hand saucer cradle
 */
export function fitVesselHoldInto(out, opts = NONE) {
  const hold = opts.hold || 'wrap_body';
  if (!VESSEL_HOLDS.includes(hold)) {
    throw new RangeError(`fitVesselHold: unknown hold "${hold}" (expected ${VESSEL_HOLDS.join(', ')})`);
  }
  const effective = hold === 'saucer_two_hand' ? (opts.hasHandle ? 'handle_loop' : 'pinch_rim') : hold;
  const radius = positive('radius', opts.radius ?? 0.036);
  const rimRadius = opts.rimRadius ? positive('rimRadius', opts.rimRadius) : radius;
  const half = opts.half ?? 0.055;

  if (effective === 'pinch_rim') {
    const u = clamp((rimRadius - 0.018) / 0.024, 0, 1);
    fitCylinderGraspInto(out, {
      ...opts,
      radius: rimRadius,
      half: Math.min(half, 0.045),
      tilt: opts.tilt ?? 8,
      seat: opts.seat ?? (0.080 + 0.004 * u),
      standoff: opts.standoff ?? (0.015 + 0.008 * u),
      digits: [1, 2],
      rest: PINCH_RIM_FREE,
      arch: opts.arch ?? 10,
      thumbSeed: opts.thumbSeed ?? [28 - 14 * u, 36 + 10 * u, 10 - 8 * u, 24 - 8 * u],
    });
    // Ensure free ring & little fingers never clip the hot outer wall.
    begin(opts);
    copyHandJoints(Q, out.shape.joints);
    solveHandFrame(Q, F);
    unbendFreeClear(3, 0.0035);
    unbendFreeClear(4, 0.0045);
    finish(out, out.shape.contact, opts);
  } else if (effective === 'handle_loop') {
    const handleR = positive('handleRadius', opts.handleRadius ?? 0.0072);
    const handleHalf = positive('handleLength', opts.handleLength ?? 0.054) * 0.5;
    fitCylinderGraspInto(out, {
      ...opts,
      radius: handleR,
      half: handleHalf,
      tilt: opts.tilt ?? 6,
      seat: opts.seat ?? 0.078,
      standoff: opts.standoff ?? 0.004,
      digits: [1, 2],
      rest: HANDLE_UNDER_REST,
      arch: opts.arch ?? 10,
      // Thumb braces firmly on top of the upper handle arch (+axis) to counter pitch torque.
      thumbSeed: opts.thumbSeed ?? [18, 12, 8, 26],
    });
    // Keep resting ring & little fingers cleanly outside the adjacent mug body cylinder if offset is given.
    if (opts.bodyRadius && opts.handleOffset) {
      begin(opts);
      const sc = NUM[SCALE];
      const bR = opts.bodyRadius / sc;
      const off = Math.max(opts.handleOffset, opts.bodyRadius + handleR + 0.022) / sc;
      const ax = [OBJ[4], OBJ[5], OBJ[6]];
      const c0 = [OBJ[1], OBJ[2], OBJ[3]];
      // Mug wall sits toward the fingertips (+Z / -Y) past the handle loop.
      const toBody = rejectDir([0, -0.35, 0.94], ax);
      const bodyCyl = graspCylinder({
        center: [c0[0] + toBody[0] * off, c0[1] + toBody[1] * off, c0[2] + toBody[2] * off],
        axis: ax,
        radius: bR,
        half: half / sc,
      });
      copyHandJoints(Q, out.shape.joints);
      solveHandFrame(Q, F);
      packObject(bodyCyl);
      for (let d = 3; d < 5; d++) {
        const J = d * 4;
        for (let n = 0; n < 30; n++) {
          solveDigitFrame(Q, d, F);
          objectGapTo(F, d, 0);
          if (F.gap[0] >= GRASP_CLEARANCE) break;
          Q[J] = Math.max(ROM_MIN[J], Q[J] - 1.5 * DEG);
          Q[J + 2] = Math.max(12 * DEG, Q[J + 2] - 1.5 * DEG);
          Q[J + 3] = Q[J + 2] * HAND_DIP_COUPLING;
        }
      }
      // Restore handle cylinder as the reported object and finish.
      OBJ[0] = CYLINDER;
      OBJ[1] = c0[0]; OBJ[2] = c0[1]; OBJ[3] = c0[2];
      OBJ[4] = ax[0]; OBJ[5] = ax[1]; OBJ[6] = ax[2];
      OBJ[13] = handleR / sc; OBJ[14] = handleHalf / sc;
      finish(out, out.shape.contact, opts);
    }
  } else if (effective === 'base_cupped') {
    const u = clamp((radius - 0.016) / 0.024, 0, 1);
    fitCylinderGraspInto(out, {
      ...opts,
      radius,
      half: Math.min(half, 0.048),
      tilt: opts.tilt ?? 22,
      seat: opts.seat ?? (0.075 + 0.004 * u),
      standoff: opts.standoff ?? (0.008 + 0.007 * u),
      digits: ALL,
      arch: opts.arch ?? 18,
      curl: opts.curl ?? (20 + 20 * u),
      thumbSeed: opts.thumbSeed ?? [28 - 14 * u, 36 + 10 * u, 14 - 8 * u, 28 - 10 * u],
    });
  } else if (effective === 'stem_pinch') {
    const stemR = positive('stemRadius', opts.stemRadius ?? 0.0055);
    fitCylinderGraspInto(out, {
      ...opts,
      radius: stemR,
      half: 0.04,
      tilt: opts.tilt ?? 6,
      seat: opts.seat ?? 0.084,
      standoff: opts.standoff ?? 0.022,
      digits: [1, 2],
      rest: PINCH_RIM_FREE,
      arch: opts.arch ?? 10,
      thumbSeed: opts.thumbSeed ?? [32, 24, 10, 20],
    });
    begin(opts);
    copyHandJoints(Q, out.shape.joints);
    solveHandFrame(Q, F);
    unbendFreeClear(3, 0.004);
    unbendFreeClear(4, 0.005);
    finish(out, out.shape.contact, opts);
  } else {
    // 'wrap_body': full five-digit cylindrical wrap around mid-body.
    fitCylinderGraspInto(out, {
      ...opts,
      radius,
      half,
      tilt: opts.tilt ?? 9,
      digits: ALL,
      arch: opts.arch ?? 12,
    });
  }

  out.hold = hold;
  out.effectiveHold = effective;
  return out;
}

/** Frozen result of `fitVesselHoldInto`, including canonical `vesselAxis` (+Y) and `toPalm` (radial). */
export function fitVesselHold(opts = NONE) {
  const b = fitVesselHoldInto(RESULT, opts);
  const frozen = freezeFit(b);
  return Object.freeze({
    ...frozen,
    hold: b.hold,
    effectiveHold: b.effectiveHold,
    vesselAxis: frozen.grip.along,
    toPalm: frozen.grip.palm,
  });
}

// ── Saucer Cradle Fitter (for genuine second-hand saucer support) ───────────

const _scP = new T.Vector3();
const _scUp = new T.Vector3();
const _scOut = new T.Vector3();
const _scC = new T.Vector3();
const _scGoal = new T.Vector3();
const _scContact = new T.Vector3();
const _scPad = new Float64Array(3);

function saucerProfileY(rad, rOuter, rWell, hWell, hRim, upper) {
  if (rad > rOuter) return upper ? -Infinity : Infinity;
  if (rad <= rWell) return upper ? hWell : 0;
  const u = clamp((rad - rWell) / Math.max(1e-6, rOuter - rWell), 0, 1);
  if (upper) return lerp(hWell, hRim + 0.0012, u);
  return lerp(0, hRim, u * u * (3 - 2 * u));
}

/**
 * Fits a palm-up saucer cradle: four gently curved fingers supporting the saucer underside and
 * the thumb resting cleanly on top of the rim edge (`<= 1.0 mm` penetration).
 */
export function fitSaucerCradle(opts = NONE) {
  begin(opts);
  const scale = NUM[SCALE];
  const rOuter = positive('radius', opts.radius ?? 0.056);
  const rWell = opts.wellRadius ?? rOuter * 0.45;
  const hWell = opts.wellHeight ?? 0.0045;
  const hRim = opts.rimHeight ?? 0.0135;
  const holdR = opts.holdRadius ?? rOuter * 0.875;

  const joints = createHandJoints();
  [[13, 3, 20, 10], [11, 0, 22, 12], [15, -3, 24, 12], [22, -7, 26, 12]].forEach((q, f) => {
    for (let k = 0; k < 4; k++) joints[4 + 4 * f + k] = q[k] * DEG;
  });
  [14, 34, 4, 8].forEach((v, k) => { joints[k] = v * DEG; });
  solveHandFrame(joints, F);
  const B = F.balls, form = F.form;

  const lean = 0.2;
  _scUp.set(0, -Math.cos(lean), -Math.sin(lean)).normalize();
  _scOut.set(0.12, 0, 1).addScaledVector(_scUp, -(0.12 * _scUp.x + _scUp.z)).normalize();
  _scC.set(0.004, 0, 0.128);

  const under = (digit) => {
    let gap = Infinity;
    for (let i = (digit * 16 + form.from[digit]) * 4; i < (digit + 1) * 64; i += 4) {
      _scP.set(B[i] - _scC.x, B[i + 1] - _scC.y, B[i + 2] - _scC.z);
      const h = _scP.dot(_scUp);
      const rad = Math.sqrt(Math.max(0, _scP.lengthSq() - h * h)) * scale;
      const low = saucerProfileY(rad, rOuter, rWell, hWell, hRim, false);
      if (low < 1) gap = Math.min(gap, low - h * scale - B[i + 3] * scale);
    }
    return gap;
  };

  _scC.addScaledVector(_scUp, 0.06);
  for (let k = 0; k < 14; k++) {
    const least = Math.min(under(1), under(2), under(3), under(4));
    if (!Number.isFinite(least)) break;
    _scC.addScaledVector(_scUp, -(least - 0.0003) / scale);
  }
  for (let d = 1; d < 5; d++) {
    let lo = joints[4 * d], hi = Math.min(ROM_MAX[4 * d], lo + 24 * DEG);
    for (let k = 0; k < 20; k++) {
      joints[4 * d] = (lo + hi) * 0.5;
      solveHandFrame(joints, F);
      if (under(d) > 0.0003) lo = joints[4 * d]; else hi = joints[4 * d];
    }
    joints[4 * d] = lo;
  }

  const over = () => {
    solveHandFrame(joints, F);
    let gap = Infinity;
    for (let i = form.from[0] * 4; i < 64; i += 4) {
      _scP.set(B[i] - _scC.x, B[i + 1] - _scC.y, B[i + 2] - _scC.z);
      const h = _scP.dot(_scUp) * scale;
      const rad = Math.sqrt(Math.max(0, _scP.lengthSq() - (h / scale) ** 2)) * scale;
      const rBall = B[i + 3] * scale;
      const top = saucerProfileY(rad, rOuter, rWell, hWell, hRim, true);
      const low = saucerProfileY(rad, rOuter, rWell, hWell, hRim, false);
      if (low < 1 && h > (top + low) * 0.5) gap = Math.min(gap, h - rBall - top);
      else if (low < 1) gap = Math.min(gap, -rBall - (h - low));
    }
    return gap;
  };

  const rThumb = rOuter * 0.84;
  const topThumb = saucerProfileY(rThumb, rOuter, rWell, hWell, hRim, true);
  _scGoal.copy(_scC)
    .addScaledVector(_scOut, -rThumb / scale)
    .addScaledVector(_scUp, (topThumb + 0.0004) / scale)
    .add(_scP.set(0.012, 0, 0));

  const miss = () => {
    const g = over();
    fingertipPadTo(F, 0, _scPad);
    return _scP.set(_scPad[0], _scPad[1], _scPad[2]).distanceTo(_scGoal)
      + 6 * Math.max(0, 0.00025 - g)
      + 0.004 * (joints[2] * joints[2] + joints[3] * joints[3]);
  };
  let best = miss();
  for (let step = 12 * DEG; step > 0.05 * DEG; step *= 0.6) {
    for (let round = 0; round < 6; round++) {
      for (let k = 0; k < 4; k++) {
        for (const delta of [step, -step]) {
          const was = joints[k];
          joints[k] = clamp(was + delta, ROM_MIN[k], ROM_MAX[k]);
          const now = miss();
          if (now < best) best = now; else joints[k] = was;
        }
      }
    }
  }
  solveHandFrame(joints, F);
  const gaps = Object.freeze([over(), under(1), under(2), under(3), under(4)]);
  _scContact.copy(_scC).addScaledVector(_scOut, -holdR / scale).addScaledVector(_scUp, (hRim - 0.001) / scale);
  const contact = Object.freeze([_scContact.x, _scContact.y, _scContact.z]);
  const axis = Object.freeze([_scUp.x, _scUp.y, _scUp.z]);
  const toPalm = Object.freeze([-_scOut.x, -_scOut.y, -_scOut.z]);
  return Object.freeze({
    shape: handShapeFromJoints(joints, contact),
    gaps,
    axis,
    toPalm,
    center: Object.freeze([_scC.x, _scC.y, _scC.z]),
    grip: Object.freeze({ along: axis, palm: toPalm }),
  });
}

// ── Key Pinch & Forearm Pronation/Supination Lock Turn ──────────────────────

// Seed for lateral key pinch: curled index finger supports the key bow on its radial (-X) face
// while the thumb pad presses squarely on the opposite (+X) face, keeping the blade coaxial with +Z.
const KEY_PINCH_SEED = deg([16, 4, 8, 12], [[44, 60, 36], [54, 68, 42], [58, 70, 44], [60, 66, 42]], 12);

/**
 * Lateral key-pinch fitter: key bow pinched cleanly between the thumb pad and the radial side of
 * the curled index finger (`<= 1.0 mm` penetration), with middle/ring/little curled into the palm.
 *
 * The key bow plane is aligned parallel to canonical hand `+Z` (`bladeAxis = [0, 0, 1]`,
 * `bowNormal = [1, 0, 0]`, `bowUp = [0, 1, 0]`), so turning the key in a lock is driven purely
 * by axial forearm pronation/supination roll with minimal wrist flexion or radial/ulnar deviation.
 */
export function fitKeyPinchInto(out, opts = NONE) {
  begin(opts);
  const bowThickness = positive('bowThickness', opts.bowThickness ?? opts.thickness ?? 0.0028) / NUM[SCALE];
  const bowLength = positive('bowLength', opts.bowLength ?? 0.026) / NUM[SCALE];
  const bowWidth = positive('bowWidth', opts.bowWidth ?? 0.022) / NUM[SCALE];
  Q.set(KEY_PINCH_SEED);
  SEED.set(Q);
  solveHandFrame(Q, F);

  // Place the flat key bow slab parallel to the Y-Z plane (normal = +X, axis = +Z along blade,
  // across = +Y along bow width), seated against the radial side of the curled index middle phalanx.
  const J = F.points, w = F.form.width;
  const rMid = w[5] + (w[6] - w[5]) * 0.55;
  const iy = J[16] + (J[19] - J[16]) * 0.55;
  const iz = J[17] + (J[20] - J[17]) * 0.55;
  let ix = J[15] + (J[18] - J[15]) * 0.55 + rMid + bowThickness * 0.5 + GRASP_CLEARANCE;

  OBJ[0] = SLAB;
  OBJ[4] = 0; OBJ[5] = 0; OBJ[6] = 1;   // axis = +Z (blade toward lock)
  OBJ[7] = 0; OBJ[8] = 1; OBJ[9] = 0;   // across = +Y (bow width)
  OBJ[10] = 1; OBJ[11] = 0; OBJ[12] = 0; // normal = +X (radial, index -> thumb)
  OBJ[13] = bowLength * 0.5;
  OBJ[14] = bowWidth * 0.5;
  OBJ[15] = bowThickness * 0.5;
  OBJ[1] = ix; OBJ[2] = iy; OBJ[3] = iz + (opts.offset || 0) / NUM[SCALE];

  // Push slab radially along +X until every segment of the index (and curled fingers) clears by GRASP_CLEARANCE.
  for (let pass = 0; pass < 6; pass++) {
    let minG = Infinity;
    for (let d = 1; d < 5; d++) {
      objectGapTo(F, d, 0);
      if (F.gap[0] < minG) minG = F.gap[0];
    }
    const shift = GRASP_CLEARANCE - minG;
    if (Math.abs(shift) < 1e-6) break;
    OBJ[1] += shift;
  }

  // Place the thumb pad squarely onto the +X face of the key bow with zero penetration.
  TARGET[0] = OBJ[1] + OBJ[15] + GRASP_CLEARANCE;
  TARGET[1] = OBJ[2];
  TARGET[2] = OBJ[3] - 0.002;
  NORMAL[0] = 1; NORMAL[1] = 0; NORMAL[2] = 0;
  NUM[FACING] = 1.4;
  NUM[STIFF] = 0.25;
  movePad(0, true, 30);

  POINT[0] = OBJ[1]; POINT[1] = OBJ[2]; POINT[2] = OBJ[3];
  return finish(out, POINT, opts);
}

/** Frozen result of `fitKeyPinchInto` with canonical key axes `(bowNormal, bowUp, bladeAxis)`. */
export function fitKeyPinch(opts = NONE) {
  const b = fitKeyPinchInto(RESULT, opts);
  const frozen = freezeFit(b);
  return Object.freeze({
    ...frozen,
    bowNormal: Object.freeze([1, 0, 0]),
    bowUp: Object.freeze([0, 1, 0]),
    bladeAxis: Object.freeze([0, 0, 1]),
  });
}

/**
 * Builds a closed-manifold brass door key prop whose local origin is the bow pinch centre:
 * `+Z` runs along the blade toward the tip, `+X` is the bow thickness normal, `+Y` is the bow width.
 */
export function createKeyProp(K, parent, opts = NONE) {
  const bowThickness = opts.bowThickness ?? 0.0028;
  const bowLength = opts.bowLength ?? 0.026;
  const bowWidth = opts.bowWidth ?? 0.022;
  const bladeLength = opts.bladeLength ?? 0.036;
  const name = opts.name || 'BrassKey';
  const mat = opts.material || (K?.m?.brass ?? new T.MeshStandardMaterial({ color: '#B7924A', roughness: 0.28, metalness: 0.85 }));

  const key = K && typeof K.dynamic === 'function' ? K.dynamic(parent, name) : new T.Group();
  if (!key.parent && parent) parent.add(key);
  key.name = name;
  key.userData.nxDynamic = true;
  key.userData.nxNoBake = true;

  const addBox = (part, x, y, z, w, h, d) => {
    const mesh = K && typeof K.box === 'function'
      ? K.box(key, mat, x, y, z, w, h, d)
      : (() => {
        const m = new T.Mesh(new T.BoxGeometry(w, h, d), mat);
        m.position.set(x, y, z);
        key.add(m);
        return m;
      })();
    mesh.name = `${name}.${part}`;
    mesh.userData.nxSolid = true;
    mesh.userData.nxNoBake = true;
    mesh.userData.nxDynamic = true;
    return mesh;
  };

  // Flat bow plate centred at origin (pinch zone)
  addBox('bow', 0, 0, 0, bowThickness, bowWidth, bowLength);
  // Collar transition from bow to blade
  const collarZ = bowLength * 0.5 + 0.0025;
  addBox('collar', 0, 0, collarZ, bowThickness * 1.15, 0.0085, 0.005);
  // Flat grooved blade extending straight along +Z
  const bladeStart = bowLength * 0.5 + 0.0045;
  const bladeSpan = Math.max(0.018, bladeLength - bladeStart);
  addBox('blade', 0, 0, bladeStart + bladeSpan * 0.5, bowThickness * 0.82, 0.0064, bladeSpan);
  // Three discrete bitting teeth along -Y edge of blade
  const toothSpecs = [
    [0.34, 0.0026, 0.0044],
    [0.58, 0.0034, 0.0042],
    [0.80, 0.0022, 0.0046],
  ];
  for (let i = 0; i < toothSpecs.length; i++) {
    const [frac, depth, len] = toothSpecs[i];
    addBox(`tooth${i}`, 0, -(0.0032 + depth * 0.5), bladeStart + bladeSpan * frac, bowThickness * 0.78, depth, len);
  }

  key.userData.info = Object.freeze({
    kind: 'key',
    bowThickness,
    bowLength,
    bowWidth,
    bladeLength,
  });
  return key;
}

const KEY_SWIVELS = Object.freeze([-0.20, -0.05, 0.08, 0.20, 0.34, 0.48, 0.62, 0.78]);
const _kFwd = new T.Vector3();
const _kUp = new T.Vector3(0, 1, 0);
const _kX = new T.Vector3();
const _kY = new T.Vector3();
const _kZ = new T.Vector3();
const _kPos = new T.Vector3();
const _kPre = new T.Vector3();
const _kIns = new T.Vector3();
const _kRest = new T.Vector3();
const _kQ0 = new T.Quaternion();
const _kQ1 = new T.Quaternion();
const _kQKey = new T.Quaternion();
const _kQHand = new T.Quaternion();
const _kM = new T.Matrix4();
const _kV1 = new T.Vector3();
const _kV2 = new T.Vector3();
const _kV3 = new T.Vector3();
const _kArmPosture = {};

function keySmooth(u) {
  const x = clamp(u, 0, 1);
  return x * x * x * (10 + x * (6 * x - 15));
}

function keyBell(u) {
  const x = clamp(u, 0, 1);
  const s = Math.sin(Math.PI * x);
  return s * s;
}

function readWristAndTwist(figure, hand, out) {
  const st = figure.state.hands[hand];
  const side = hand ? -1 : 1;
  _kQ0.copy(figure.root.quaternion).multiply(figure.arms[hand].end.quaternion);
  _kV1.subVectors(st.wrist, st.elbow).normalize();
  _kV2.subVectors(st.elbow, st.shoulder).normalize();
  _kV3.copy(_kV1).applyQuaternion(_kQ1.copy(_kQ0).invert());
  out.flex = Math.atan2(_kV3.y, _kV3.z);
  out.dev = Math.atan2(-_kV3.x * side, _kV3.z);
  out.elbowDrop = st.shoulder.y - st.elbow.y;
  _kX.crossVectors(_kV2, _kV1);
  const len = _kX.length();
  if (len > 1e-4) {
    _kX.divideScalar(len);
    _kY.crossVectors(_kV1, _kX);
    _kV3.set(side, 0, 0).applyQuaternion(_kQ0);
    out.twist = Math.atan2(_kV3.dot(_kX) * side, -_kV3.dot(_kY));
  } else {
    out.twist = 0;
  }
  return out;
}

function keyHandBasis(fit, hand) {
  const mirror = hand ? -1 : 1;
  // Map key local (+X bowNormal, +Y bowUp, +Z bladeAxis) into hand local frame.
  // For left hand (mirrored X mesh), negate bowNormal X component and preserve right-handed det = +1.
  const bx = fit.bowNormal[0] * mirror, by = fit.bowNormal[1], bz = fit.bowNormal[2];
  const zx = fit.bladeAxis[0] * mirror, zy = fit.bladeAxis[1], zz = fit.bladeAxis[2];
  const kZ = new T.Vector3(zx, zy, zz).normalize();
  const kX = new T.Vector3(bx, by, bz).addScaledVector(kZ, -(bx * kZ.x + by * kZ.y + bz * kZ.z)).normalize();
  // Keep right-handed frame: Y = Z x X.
  const kY = new T.Vector3().crossVectors(kZ, kX).normalize();
  const qKeyInHand = new T.Quaternion().setFromRotationMatrix(new T.Matrix4().makeBasis(kX, kY, kZ));
  // If left hand mirrored X, flip kX/kY together by 180 deg around kZ only if needed so thumb stays on top at neutral roll.
  const qHandInKey = qKeyInHand.clone().invert();
  return { qKeyInHand, qHandInKey };
}

function keyQuatAtRoll(lockAxis, rollRad, out) {
  _kZ.copy(lockAxis).normalize();
  const ref = Math.abs(_kZ.y) < 0.92 ? _kUp : _kFwd.set(1, 0, 0);
  // Base key orientation: +Z along lockAxis, +X (bow thickness normal -> thumb) up at roll = 0.
  _kX.copy(ref).addScaledVector(_kZ, -ref.dot(_kZ)).normalize();
  _kY.crossVectors(_kZ, _kX).normalize();
  _kM.makeBasis(_kX, _kY, _kZ);
  out.setFromRotationMatrix(_kM);
  if (rollRad !== 0) {
    _kQ1.setFromAxisAngle(_kZ, rollRad);
    out.premultiply(_kQ1);
  }
  return out;
}

function setKeyStageTransform(prop, stage, pos, quat) {
  _kM.compose(pos, quat, prop.scale);
  if (stage) {
    stage.updateWorldMatrix(true, false);
    _kM.premultiply(_mb.copy(stage.matrixWorld));
  }
  if (prop.parent) {
    prop.parent.updateWorldMatrix(true, false);
    _kM.premultiply(_ma.copy(prop.parent.matrixWorld).invert());
  }
  _kM.decompose(prop.position, prop.quaternion, _scl);
  prop.updateMatrix();
  prop.updateWorldMatrix(false, true);
}

/**
 * Plans a deterministic, seek-safe door-key insertion and forearm pronation/supination turn.
 *
 * Grounded in real-life lock operation:
 * - Pinch-holds the key bow between thumb pad & radial side of curled index (`<= 1.0 mm` penetration)
 * - Inserts the blade straight along `lockAxis`
 * - Turns `60–90 deg` (default `78 deg`) via axial forearm pronation/supination roll (not wrist snap!)
 * - Pauses briefly at peak turn, then either unturns & extracts smoothly (`extract: true`) or pushes
 *   smoothly forward (`extract: false`)
 */
export function planKeyTurn(figure, base, opts = NONE) {
  if (!figure || !base) throw new RangeError('planKeyTurn: figure and base pose are required');
  const hand = opts.hand ?? 0;
  if (hand !== 0 && hand !== 1) throw new RangeError('planKeyTurn: hand must be 0 or 1');
  const s = figure.dims.scale;
  const side = hand ? 1 : -1;
  const yaw = base.root?.yaw || 0;
  const sn = Math.sin(yaw), cs = Math.cos(yaw);

  const bowThickness = opts.bowThickness ?? opts.key?.userData?.info?.bowThickness ?? 0.0028;
  const bowLength = opts.bowLength ?? opts.key?.userData?.info?.bowLength ?? 0.026;
  const bowWidth = opts.bowWidth ?? opts.key?.userData?.info?.bowWidth ?? 0.022;
  const bladeLength = opts.bladeLength ?? opts.key?.userData?.info?.bladeLength ?? 0.036;
  const insertDepth = clamp(opts.insertDepth ?? 0.024, 0.010, bladeLength - 0.004);
  const preClearance = opts.preClearance ?? 0.030;
  const turnAngle = clamp(opts.turnAngle ?? 78 * DEG, 45 * DEG, 105 * DEG);
  const turnDir = opts.turnDirection === -1 ? -1 : 1;
  const extract = opts.extract !== false;

  const lockAxis = opts.lockAxis
    ? new T.Vector3(opts.lockAxis[0], opts.lockAxis[1], opts.lockAxis[2]).normalize()
    : new T.Vector3(sn, 0, cs).normalize();

  // Default lock keyhole at natural door-lock height (~1.07 m at 1.768 m, aligned near elbow height
  // and shoulder-to-elbow lateral track) so the forearm runs coaxially into the lock with a straight
  // wrist and elbow comfortably below the shoulder and clear of dressed coats.
  const rootY = base.root?.y || 0;
  const hipY = base.hips?.dy ?? figure.dims.hipStand;
  const lockX = side * (0.24 + 0.05 * Math.max(0, (figure.build ?? 1) - 1)) * s;
  const lockPos = opts.lockPos
    ? new T.Vector3(opts.lockPos[0], opts.lockPos[1], opts.lockPos[2])
    : new T.Vector3(
      (base.root?.x || 0) + sn * 0.44 * s + cs * lockX,
      rootY + hipY + 0.145 * s,
      (base.root?.z || 0) + cs * 0.44 * s - sn * lockX,
    );

  // Bow centre positions along the coaxial lock line.
  const preBowPos = lockPos.clone().addScaledVector(lockAxis, -(bladeLength + preClearance));
  const insertedBowPos = lockPos.clone().addScaledVector(lockAxis, -(bladeLength - insertDepth));

  const fit = fitKeyPinch({ figure, bowThickness, bowLength, bowWidth });
  const { qKeyInHand, qHandInKey } = keyHandBasis(fit, hand);

  // Split the forearm turn symmetrically around neutral mid-pronation so twist stays well inside ROM.
  // Aligning the hand's longitudinal +Z axis closely with the forearm axis while keeping the key
  // blade strictly coaxial with `lockAxis` keeps radial/ulnar deviation <= 12 deg across the turn.
  const baseRoll = opts.baseRoll ?? (-turnDir * turnAngle * 0.44);
  const endRoll = baseRoll + turnDir * turnAngle;

  // Probe swivels at both start-of-turn and end-of-turn to guarantee clear dressed body outline,
  // elbow strictly below shoulder, and relaxed wrist (<= 34 deg flex/ext, <= 12 deg radial/ulnar).
  const before = figure.pose;
  const probePose = clonePose(base);
  const outline = figure.garments ? bodyOutlineOf(figure) : null;
  const metrics = { flex: 0, dev: 0, twist: 0, elbowDrop: 0 };
  const baseSw = base.hands[hand].swivel ?? 0;

  let bestSwivel = baseSw;
  let bestScore = Infinity;
  const runProbe = () => {
    if (outline) {
      figure.applyPose(probePose);
      outline.update(null, { unpressed: true });
    }
    const qStart = keyQuatAtRoll(lockAxis, baseRoll, new T.Quaternion()).multiply(qHandInKey);
    const qEnd = keyQuatAtRoll(lockAxis, endRoll, new T.Quaternion()).multiply(qHandInKey);
    for (const sw of KEY_SWIVELS) {
      let score = 0;
      for (const qh of [qStart, qEnd]) {
        const hs = probePose.hands[hand];
        hs.pos = [insertedBowPos.x, insertedBowPos.y, insertedBowPos.z];
        hs.quat = [qh.x, qh.y, qh.z, qh.w];
        hs.hold = 1;
        hs.swivel = sw;
        hs.roll = 0;
        hs.elbowCarry = 0;
        hs.shape = figure.arms[hand].rig.articulated ? fit.shape : HAND_PRESETS.writing_pinch;
        figure.applyPose(probePose);
        readWristAndTwist(figure, hand, metrics);
        readArmPosture(figure, hand, _kArmPosture);
        const flexDeg = Math.abs(metrics.flex) / DEG;
        const devDeg = Math.abs(metrics.dev) / DEG;
        const bodyPen = outline ? armDepth(figure, hand, { outline, includeHand: true, skipUpdate: true }) : 0;
        // Strongly refuse any coat/trunk penetration (matches exact body gate across overcoat/jacket).
        score += 12000 * bodyPen;
        if (bodyPen > 0.001) score += 200;
        score += (flexDeg / 24) ** 2 + (devDeg / 9) ** 2 * 2.0;
        if (flexDeg > 32) score += 40 * (flexDeg - 32);
        if (devDeg > 11) score += 80 * (devDeg - 11);
        if (metrics.elbowDrop < 0.08 * s) score += 200 * (0.08 * s - metrics.elbowDrop);
        if (_kArmPosture.abduction > ARM_POSTURE_LIMITS.abduction - 4) score += 4 * (_kArmPosture.abduction - (ARM_POSTURE_LIMITS.abduction - 4));
        if (_kArmPosture.inside > 0) score += 1200 * _kArmPosture.inside;
        if (_kArmPosture.drawnIn > ARM_POSTURE_LIMITS.drawnIn && _kArmPosture.goesOut > ARM_POSTURE_LIMITS.goesOut) score += 120;
        score += (figure.state.hands[hand].residual / 0.003) ** 2;
      }
      if (score < bestScore) { bestScore = score; bestSwivel = sw; }
    }
    if (before) figure.applyPose(before);
  };
  if (figure.garments?.rest) figure.garments.rest(runProbe);
  else runProbe();
  const qHandInKeyFinal = qHandInKey;
  const qKeyInHandFinal = qKeyInHand;

  // Timeline segments (seconds), unhurried & matched to real-life door unlock timing.
  const d = opts.durations || NONE;
  const dRaise = Math.max(0.65, d.raise ?? 0.95);
  const dInsert = Math.max(0.45, d.insert ?? 0.65);
  const dTurn = Math.max(0.48, d.turn ?? 0.72);
  const dPause = Math.max(0.25, d.pause ?? 0.45);
  const dUnturn = extract ? Math.max(0.45, d.unturn ?? 0.62) : 0;
  const dExtract = extract ? Math.max(0.45, d.extract ?? 0.65) : 0;
  const dLower = extract ? Math.max(0.65, d.lower ?? 0.95) : 0.65;

  const t0 = 0;
  const tInsertStart = t0 + dRaise;
  const tTurnStart = tInsertStart + dInsert;
  const tPauseStart = tTurnStart + dTurn;
  const tReturnStart = tPauseStart + dPause;
  const tExtractStart = tReturnStart + dUnturn;
  const tLowerStart = tExtractStart + dExtract;
  const duration = tLowerStart + dLower;

  const events = Object.freeze([
    Object.freeze({ type: 'raise', t: t0, duration: dRaise }),
    Object.freeze({ type: 'insert', t: tInsertStart, duration: dInsert }),
    Object.freeze({ type: 'turn', t: tTurnStart, duration: dTurn, angle: turnAngle }),
    Object.freeze({ type: 'pause', t: tPauseStart, duration: dPause }),
    ...(extract
      ? [
        Object.freeze({ type: 'unturn', t: tReturnStart, duration: dUnturn }),
        Object.freeze({ type: 'extract', t: tExtractStart, duration: dExtract }),
        Object.freeze({ type: 'lower', t: tLowerStart, duration: dLower }),
      ]
      : [Object.freeze({ type: 'open', t: tReturnStart, duration: dLower })]),
  ]);

  const shapeBuf = createHandShapeBuffer();
  const baseRestShape = resolveHandShape(base.hands[hand].shape);
  const baseJoints = readHandShape(baseRestShape, createHandJoints(), [0, 0, 0]);
  const keyJoints = readHandShape(fit.shape, createHandJoints(), [0, 0, 0]);
  const baseContact = baseRestShape.contact || [0, -0.02, 0.062];
  const keyContact = fit.shape.contact;

  const plan = {
    figure,
    base,
    hand,
    key: opts.key || null,
    lockPos,
    lockAxis,
    preBowPos,
    insertedBowPos,
    bladeLength,
    insertDepth,
    turnAngle,
    turnDir,
    baseRoll,
    endRoll,
    extract,
    fit,
    qKeyInHand: qKeyInHandFinal,
    qHandInKey: qHandInKeyFinal,
    qKeyInHandRigid: qKeyInHand,
    swivel: bestSwivel,
    timing: Object.freeze({ tInsertStart, tTurnStart, tPauseStart, tReturnStart, tExtractStart, tLowerStart, duration }),
    duration,
    events,
    _shapeBuf: shapeBuf,
    _baseJoints: baseJoints,
    _keyJoints: keyJoints,
    _baseContact: baseContact,
    _keyContact: keyContact,
    at(t, out = null) { return poseKeyTurn(figure, base, { plan, t, out }).pose; },
    apply(t, keyProp = opts.key) { return applyKeyTurn(figure, base, { plan, t, key: keyProp }); },
  };
  return plan;
}

/**
 * Pure side-effect-free key-in-lock evaluator at time `t` (seconds).
 * Returns `{ pose, props: { key }, state }` without mutating `base`.
 */
export function poseKeyTurn(figure, base, { plan, t = 0, out = null } = NONE) {
  if (!plan) throw new RangeError('poseKeyTurn: plan from planKeyTurn is required');
  const pose = out ? Object.assign(out, clonePose(base)) : clonePose(base);
  const tc = clamp(t, 0, plan.duration);
  const hand = plan.hand;
  const s = figure.dims.scale;
  const side = hand ? 1 : -1;
  const T0 = plan.timing;

  const baseH = base.hands[hand];
  _kRest.set(baseH.pos[0], baseH.pos[1], baseH.pos[2]);
  _kPre.copy(plan.preBowPos);
  _kIns.copy(plan.insertedBowPos);

  let phase = 'raise';
  let insertion = 0; // 0 = pre-insert, 1 = fully inserted
  let roll = plan.baseRoll;
  let holdW = 1;
  let shapeW = 1;
  let armW = 1;

  if (tc < T0.tInsertStart) {
    phase = 'raise';
    const u = tc / Math.max(1e-9, T0.tInsertStart);
    const k = keySmooth(u);
    _kPos.lerpVectors(_kRest, _kPre, k);
    // Gentle outward & slightly lifted approach arc clear of coat/hip.
    const arc = keyBell(u);
    _kPos.y += 0.025 * s * arc;
    const yaw = base.root?.yaw || 0;
    _kPos.x += side * Math.cos(yaw) * 0.032 * s * arc;
    _kPos.z -= side * Math.sin(yaw) * 0.032 * s * arc;
    holdW = keySmooth(clamp((u - 0.50) / 0.50, 0, 1));
    shapeW = keySmooth(clamp(u / 0.72, 0, 1));
    armW = k;
  } else if (tc < T0.tTurnStart) {
    phase = 'insert';
    const u = (tc - T0.tInsertStart) / Math.max(1e-9, T0.tTurnStart - T0.tInsertStart);
    insertion = keySmooth(u);
    _kPos.lerpVectors(_kPre, _kIns, insertion);
  } else if (tc < T0.tPauseStart) {
    phase = 'turn';
    const u = (tc - T0.tTurnStart) / Math.max(1e-9, T0.tPauseStart - T0.tTurnStart);
    insertion = 1;
    _kPos.copy(_kIns);
    roll = lerp(plan.baseRoll, plan.endRoll, keySmooth(u));
  } else if (tc < T0.tReturnStart) {
    phase = 'pause';
    insertion = 1;
    _kPos.copy(_kIns);
    roll = plan.endRoll;
  } else if (plan.extract) {
    if (tc < T0.tExtractStart) {
      phase = 'unturn';
      const u = (tc - T0.tReturnStart) / Math.max(1e-9, T0.tExtractStart - T0.tReturnStart);
      insertion = 1;
      _kPos.copy(_kIns);
      roll = lerp(plan.endRoll, plan.baseRoll, keySmooth(u));
    } else if (tc < T0.tLowerStart) {
      phase = 'extract';
      const u = (tc - T0.tExtractStart) / Math.max(1e-9, T0.tLowerStart - T0.tExtractStart);
      insertion = 1 - keySmooth(u);
      _kPos.lerpVectors(_kPre, _kIns, insertion);
    } else {
      phase = 'lower';
      const u = (tc - T0.tLowerStart) / Math.max(1e-9, T0.duration - T0.tLowerStart);
      const k = keySmooth(u);
      _kPos.lerpVectors(_kPre, _kRest, k);
      const arc = keyBell(u);
      _kPos.y += 0.025 * s * arc;
      const yaw = base.root?.yaw || 0;
      _kPos.x += side * Math.cos(yaw) * 0.032 * s * arc;
      _kPos.z -= side * Math.sin(yaw) * 0.032 * s * arc;
      holdW = 1 - keySmooth(clamp(u / 0.50, 0, 1));
      shapeW = 1 - keySmooth(clamp((u - 0.15) / 0.78, 0, 1));
      armW = 1 - k;
    }
  } else {
    // Open smoothly forward along lock axis after unlock pause.
    phase = 'open';
    const u = (tc - T0.tReturnStart) / Math.max(1e-9, T0.duration - T0.tReturnStart);
    const push = keySmooth(u) * 0.06 * s;
    insertion = 1;
    _kPos.copy(_kIns).addScaledVector(plan.lockAxis, push);
    roll = plan.endRoll;
  }

  keyQuatAtRoll(plan.lockAxis, roll, _kQKey);
  _kQHand.copy(_kQKey).multiply(plan.qHandInKey);

  // Subtle attentive gaze toward the keyhole while working.
  const lookW = armW;
  pose.head.pitch = (base.head.pitch || 0) + 0.14 * lookW;
  pose.spine.pitch = (base.spine.pitch || 0) + 0.03 * lookW;

  const hState = pose.hands[hand];
  hState.pos = [_kPos.x, _kPos.y, _kPos.z];
  hState.quat = holdW > 1e-4 ? [_kQHand.x, _kQHand.y, _kQHand.z, _kQHand.w] : (baseH.quat ? [...baseH.quat] : null);
  hState.hold = holdW > 1e-4 ? holdW : (baseH.hold || 0);
  hState.swivel = lerp(baseH.swivel ?? 0, plan.swivel, armW);
  hState.roll = lerp(baseH.roll || 0, 0, armW);
  hState.elbowCarry = 0;

  // Keep the lateral key pinch held cleanly throughout so the key bow never clips an open palm.
  if (figure.arms[hand].rig.articulated) {
    hState.shape = plan.fit.shape;
  } else {
    hState.shape = HAND_PRESETS.writing_pinch;
  }

  return {
    pose,
    props: {
      key: {
        pos: [_kPos.x, _kPos.y, _kPos.z],
        quat: [_kQKey.x, _kQKey.y, _kQKey.z, _kQKey.w],
        held: true,
      },
    },
    state: {
      phase,
      insertion,
      turnAngle: roll - plan.baseRoll,
      roll,
      t: tc,
    },
  };
}

/** Applies `poseKeyTurn` to `figure` and optional key prop `opts.key`. */
export function applyKeyTurn(figure, base, opts = NONE) {
  const res = poseKeyTurn(figure, base, opts);
  figure.applyPose(res.pose);
  const keyProp = opts.key || opts.plan?.key || null;
  if (keyProp?.isObject3D) {
    // Align the key rigidly in the pinch plane of the solved hand so bow-to-finger gap stays exact.
    const st = figure.state.hands[opts.plan.hand];
    const handQ = _kQ0.copy(figure.root.quaternion).multiply(figure.arms[opts.plan.hand].end.quaternion);
    const keyQ = _kQ1.copy(handQ).multiply(opts.plan.qKeyInHandRigid);
    setKeyStageTransform(keyProp, figure.root.parent, st.grasp, keyQ);
    if (keyProp.userData?.nx?.prop) keyProp.userData.nx.prop.held = true;
    res.props.key.pos = [st.grasp.x, st.grasp.y, st.grasp.z];
    res.props.key.quat = [keyQ.x, keyQ.y, keyQ.z, keyQ.w];
  }
  return res;
}
