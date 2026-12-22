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
 * writes into a buffer from `createGraspBuffer()` and allocates nothing.
 */

import * as T from '../core/three.js';
import { DEG } from '../core/math.js';
import {
  HAND_FORM,
  HAND_JOINT_COUNT,
  HAND_JOINT_LIMITS,
  HAND_DIP_COUPLING,
  THUMB_OUT,
  clampHandJoints,
  copyHandJoints,
  createHandFrame,
  createHandJoints,
  createHandShapeBuffer,
  digitGapTo,
  fingertipPadTo,
  freezeHandShape,
  palmDistanceTo,
  palmGapTo,
  solveDigitFrame,
  solveHandFrame,
  writeMittFields,
} from './hand_model.js';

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
  if (isAnchor(target)) return fitAnchorInto(out, target, opts);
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

// Chooses the grip an anchor asks for. Radius and length are metres in the object.
function fitAnchorInto(out, anchor, opts) {
  if (!(anchor.radius > 0) || !(anchor.length > 0)) throw new RangeError('fitGrasp: only `grips` and `handle` anchors can be grasped');
  const v = VIA, pose = anchor.handPose || 'handle_grip', scale = opts.scale || (opts.figure ? opts.figure.scale : 1);
  v.figure = opts.figure || null; v.form = opts.form || null; v.scale = scale;
  v.wristPitch = opts.wristPitch || 0; v.wristYaw = opts.wristYaw || 0;
  v.radius = anchor.radius; v.half = anchor.length / 2; v.thumb = opts.thumb || 'wrap'; v.tilt = opts.tilt;
  v.edge = false; v.offset = 0;
  if (pose === 'writing_pinch' && anchor.length >= 0.03) {
    // The pen runs well past the gripped section on both sides.
    v.half = opts.half ?? 0.07; v.tip = opts.tip;
    return fitTripodGraspInto(out, v);
  }
  if (pose === 'writing_pinch' || pose === 'book_hold') {
    const book = pose === 'book_hold';
    v.style = book ? 'book' : 'precision'; v.thickness = 2 * anchor.radius;
    // A book is entered from its edge; a knob is held at its middle.
    v.size[0] = book ? 0.12 : 2 * anchor.radius; v.size[1] = anchor.length; v.offset = book ? 0.034 : 0; v.edge = book;
    return fitPinchGraspInto(out, v);
  }
  // A short grip takes only as many fingers as it has room for, starting with the index.
  // Around anything wider than a bar all fingers follow, even past the end of the grip.
  const wide = anchor.radius / scale > 0.018, room = Math.floor(anchor.length / scale / FINGER_PITCH + 0.6), n = wide || room > 4 ? 4 : room < 1 ? 1 : room;
  if (wide) v.half = Math.max(v.half, 0.05 * scale);
  const form = opts.form || (opts.figure && opts.figure.arms[0].rig.form) || HAND_FORM;
  v.digits = opts.digits || FIRST[n];
  v.across = 0;
  if (v.digits.length < 4) { for (let i = 0; i < v.digits.length; i++) v.across += form.roots[v.digits[i] * 3] / v.digits.length; }
  return fitCylinderGraspInto(out, v);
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
  _ma.makeBasis(_ex.fromArray(anchor.x), _ey.fromArray(anchor.y), _ez.fromArray(anchor.z));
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

/** Frozen result of `fitGraspInto`. */
export const fitGrasp = (target, opts) => freezeFit(fitGraspInto(RESULT, target, opts));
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
