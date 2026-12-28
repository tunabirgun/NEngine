/**
 * NEngine Hand Motion — Rate-Limited Transitions, Reach Pre-Shaping & Finger Primitives
 *
 * Every factory plans once and returns a frozen object whose `sample(x, out)` writes into a
 * reusable shape buffer: frame-pure, seek-safe and free of per-frame allocation. Put the
 * buffer straight into `pose.hands[i].shape`.
 *
 * The thumb never passes through the fingers: every path is cleared by `clearThumb`. Durations
 * keep each joint inside a tier of the motion envelope (`HAND_RATE_LIMITS`); they are measured
 * on the finished path, detours included. Pass `figure` (or its `form`) to plan for fingers
 * fuller or slimmer than average.
 */

import { hash01, tau, DEG } from '../core/math.js';
import {
  BLEND_W,
  HAND_ENSLAVING,
  HAND_FORM,
  HAND_JOINT_COUNT,
  HAND_RATE_LIMITS,
  REACH,
  SHAPE_STILL,
  addFingerMotion,
  blendShapeTo,
  clampHandJoints,
  clearThumb,
  copyHandJoints,
  copyHandShape,
  createHandFrame,
  createHandJoints,
  createHandShapeBuffer,
  fingertipPadTo,
  reachTo,
  solveDigitFrame,
} from './hand_model.js';
import { HAND_POSES } from './hand_poses.js';
import { placePad } from './hand_grasp.js';
import { resolveHandShape } from './figures.js';

const limitsOf = (tier) => {
  const limits = HAND_RATE_LIMITS[tier];
  if (!limits) throw new RangeError(`hand motion: unknown rate tier '${tier}'`);
  return limits;
};

// Form of the fingers that will play the path; defaults to `HAND_FORM` for build 1 or mitt figures.
const formOf = (figure, form) => form || (figure && figure.arms[0].rig.form) || HAND_FORM;

// Reads any shape, articulated or legacy, into a private buffer that never changes again.
// Non-default forms clear endpoints once so detour planning and clearance see the drawn shape.
const freeze = (shape, own = HAND_FORM) => {
  const s = copyHandShape(createHandShapeBuffer(), resolveHandShape(shape));
  if (own !== HAND_FORM) clearThumb(s.joints, own);
  s[SHAPE_STILL] = true;
  return s;
};

const PLAN_STEPS = 240;

// Phase of the running sampler; passing it as an argument would box it.
const PHASE = new Float64Array(1);

// Shortest duration of a move given as `write(joints)` at `PHASE[0]`, from its sampled joint speeds.
function shortest(write, limits) {
  const q = createHandJoints(), p = createHandJoints();
  let t = 0;
  PHASE[0] = 0;
  write(p);
  for (let i = 1; i <= PLAN_STEPS; i++) {
    PHASE[0] = i / PLAN_STEPS;
    write(q);
    for (let j = 0; j < HAND_JOINT_COUNT; j++) t = Math.max(t, (Math.abs(q[j] - p[j]) * PLAN_STEPS) / limits[j]);
    p.set(q);
  }
  return t * 1.01;
}

/**
 * Minimum-jerk transition between two hand shapes, with the thumb routed clear of the
 * fingers. `duration` is raised to `minimum`, the shortest time that keeps every finger joint
 * inside `tier`. `sample(t, out)` takes seconds.
 */
export function planHandTransition(from, to, { tier = 'everyday', duration = 0, figure = null, form = null } = {}) {
  const own = formOf(figure, form);
  const a = freeze(from, own), b = freeze(to, own), scratch = createHandShapeBuffer();
  const minimum = shortest((q) => {
    const u = PHASE[0];
    BLEND_W[0] = u * u * u * (10 + u * (6 * u - 15));
    blendShapeTo(a, b, scratch, own);
    q.set(scratch.joints);
  }, limitsOf(tier));
  const T = Math.max(duration, minimum, 1e-6);
  return Object.freeze({
    duration: T,
    minimum,
    sample(t, out = createHandShapeBuffer()) {
      const u = t <= 0 ? 0 : t >= T ? 1 : t / T;
      BLEND_W[0] = u * u * u * (10 + u * (6 * u - 15));
      blendShapeTo(a, b, out, own);
      return out;
    },
  });
}

const _frame = createHandFrame();
const _pa = new Float64Array(3), _pb = new Float64Array(3);

/** Distance between the thumb pad and the index pad of a hand shape, metres at `RIG.height`. */
export function gripAperture(shape) {
  solveDigitFrame(shape.joints, 0, _frame);
  solveDigitFrame(shape.joints, 1, _frame);
  fingertipPadTo(_frame, 0, _pa);
  fingertipPadTo(_frame, 1, _pb);
  return Math.hypot(_pa[0] - _pb[0], _pa[1] - _pb[1], _pa[2] - _pb[2]);
}

/**
 * Hand shape along a reach. The hand opens past the object, the aperture peaks at `peak` of
 * the movement, then the digits close onto `grasp` with the index leading and the thumb last.
 * Recorded reaches to a box and a cup peak at 72-81% (Valevicius et al. 2018).
 *
 * `overshoot` is how far, in metres, the peak aperture exceeds the grip. `sample(t, out)`
 * takes seconds; `duration` is raised to the rate-limited `minimum`.
 */
export function createReachGrasp({ from = 'relaxed', grasp, peak = 0.75, overshoot = 0.03, tier = 'everyday', duration = 0, figure = null, form = null }) {
  if (!(peak > 0.2 && peak < 0.9)) throw new RangeError('createReachGrasp: peak must lie between 0.2 and 0.9');
  const own = formOf(figure, form);
  const a = freeze(from, own), c = freeze(grasp, own), scratch = createHandShapeBuffer(), limits = limitsOf(tier);
  let shape = (out) => {
    const u = PHASE[0];
    BLEND_W[0] = u * u * u * (10 + u * (6 * u - 15));
    blendShapeTo(a, c, out, own);
    REACH[0] = u; REACH[1] = 1e6; REACH[2] = peak; REACH[3] = overshoot;
    reachTo(a.joints, c.joints, out.joints, own);
  };
  let minimum = shortest((q) => { shape(scratch); q.set(scratch.joints); }, limits);
  // On non-default hand forms, a tucked thumb can collide with fingers closing ahead of it in `reachTo`.
  // Route opening and closing through the form-aware detour solver whenever that yields a cleaner, shorter path.
  if (own !== HAND_FORM && minimum > 2.5) {
    const openShape = createHandShapeBuffer();
    PHASE[0] = peak;
    shape(openShape);
    clearThumb(openShape.joints, own);
    openShape[SHAPE_STILL] = true;
    const routed = (out) => {
      const u = PHASE[0];
      if (u <= peak) {
        const x = u / peak;
        BLEND_W[0] = x * x * x * (10 + x * (6 * x - 15));
        blendShapeTo(a, openShape, out, own);
      } else {
        const v = (u - peak) / (1 - peak);
        BLEND_W[0] = v * v * v * (10 + v * (6 * v - 15));
        blendShapeTo(openShape, c, out, own);
      }
    };
    const routedMin = shortest((q) => { routed(scratch); q.set(scratch.joints); }, limits);
    if (routedMin < minimum) { shape = routed; minimum = routedMin; }
  }
  const T = Math.max(duration, minimum, 1e-6);
  return Object.freeze({
    duration: T,
    minimum,
    peakTime: T * peak,
    sample(t, out = createHandShapeBuffer()) {
      PHASE[0] = t <= 0 ? 0 : t >= T ? 1 : t / T;
      shape(out);
      return out;
    },
  });
}

// Adds `k` units of pressing motion to a digit. Fingers turn mostly at the base joint; the
// thumb shares the motion over its joints as `mix` says.
function press(joints, digit, k, enslave, mix) {
  if (digit > 0) return addFingerMotion(joints, digit - 1, k, 0.35 * k, 0.2 * k, enslave);
  for (let j = 0; j < 4; j++) joints[j] += mix[j] * k;
  return joints;
}

/**
 * Press of a single digit (0 thumb ... 4 little) by `travel` metres along its pad normal:
 * a key, a button or a tap on a screen. `u` runs 0..1 over down, hold and release, with the
 * bottom reached at `down` and left at `down + hold`. Neighbouring fingers follow by
 * `HAND_ENSLAVING` times `enslave`. `minimum(tier)` is the shortest admissible cycle.
 */
export function createFingerPress(shape, digit, { travel = 0.004, down = 0.38, hold = 0.14, enslave = 0.5 } = {}) {
  if (!(digit >= 0 && digit <= 4)) throw new RangeError('createFingerPress: digit must be 0 to 4');
  if (!(down > 0 && hold >= 0 && down + hold < 1)) throw new RangeError('createFingerPress: down + hold must stay below 1');
  const base = freeze(shape), q = createHandJoints(), p0 = new Float64Array(3), p1 = new Float64Array(3), n = [0, 0, 0];
  solveDigitFrame(base.joints, digit, _frame);
  fingertipPadTo(_frame, digit, p0);
  for (let i = 0; i < 3; i++) n[i] = _frame.pads[(digit * 3 + 2) * 3 + i];
  const depthOf = () => {
    solveDigitFrame(q, digit, _frame);
    fingertipPadTo(_frame, digit, p1);
    return (p1[0] - p0[0]) * n[0] + (p1[1] - p0[1]) * n[1] + (p1[2] - p0[2]) * n[2];
  };
  // The thumb moves each joint in proportion to how far it carries the pad into the surface.
  const mix = [0, 0, 0, 0];
  if (digit === 0) {
    for (let j = 0; j < 4; j++) { copyHandJoints(q, base.joints)[j] += 1e-4; mix[j] = depthOf(); }
    const most = Math.max(...mix.map(Math.abs));
    for (let j = 0; j < 4; j++) mix[j] /= most;
  }
  const reach = (k) => { clampHandJoints(press(copyHandJoints(q, base.joints), digit, k, enslave, mix)); return depthOf(); };
  let lo = 0, hi = 0.6;
  if (reach(hi) < travel) throw new RangeError(`createFingerPress: travel ${travel} m is out of reach`);
  for (let i = 0; i < 40; i++) { const k = (lo + hi) / 2; if (reach(k) < travel) lo = k; else hi = k; }
  const end = clampHandJoints(press(copyHandJoints(createHandJoints(), base.joints), digit, hi, enslave, mix)), up = 1 - down - hold;
  const start = base.joints, share = new Float64Array(1);
  const depthAt = () => {
    const u = PHASE[0], v = u < down ? u / down : u < down + hold ? 1 : 1 - (u - down - hold) / up, x = v < 0 ? 0 : v > 1 ? 1 : v;
    share[0] = x * x * x * (10 + x * (6 * x - 15));
  };
  return Object.freeze({
    digit,
    travel,
    minimum(tier = 'everyday') {
      const limits = limitsOf(tier);
      let t = 0;
      for (let i = 0; i < HAND_JOINT_COUNT; i++) t = Math.max(t, (1.875 * Math.abs(end[i] - start[i])) / limits[i]);
      return t / Math.min(down, up);
    },
    /** Share of the travel reached at `u`. */
    depth: (u) => { PHASE[0] = u; depthAt(); return share[0]; },
    sample(u, out = createHandShapeBuffer()) {
      copyHandShape(out, base);
      PHASE[0] = u;
      depthAt();
      const w = share[0], j = out.joints;
      for (let i = 0; i < HAND_JOINT_COUNT; i++) j[i] = start[i] + (end[i] - start[i]) * w;
      return out;
    },
  });
}

const KNOTS = 12;

/**
 * Thumb swipe over a flat surface: the pad travels `span` metres along `direction` (a vector
 * in the grip frame, by default straight across the thumb) in the plane it rests on, bowing
 * outward as the thumb swings about its base, then lifts by `lift` and returns. Pass the
 * touched slab as `object` to follow its face and stay clear of it; otherwise the plane is
 * the one the pad faces. One cycle is `u` = 0..1 and repeats seamlessly; the stroke itself
 * fills the first half. `minimum(tier)` is the shortest cycle that respects the joint rates.
 */
export function createThumbSwipe(shape, { span = 0.026, direction = null, lift = 0.006, object = null } = {}) {
  const base = freeze(shape), joints = createHandJoints(), frame = createHandFrame(), p0 = new Float64Array(3);
  copyHandJoints(joints, base.joints);
  solveDigitFrame(joints, 0, frame);
  fingertipPadTo(frame, 0, p0);
  const n = [frame.pads[6], frame.pads[7], frame.pads[8]];
  if (object && object.normal) {
    const s = Math.sign(n[0] * object.normal[0] + n[1] * object.normal[1] + n[2] * object.normal[2]) || 1;
    for (let i = 0; i < 3; i++) n[i] = object.normal[i] * s;
  }
  const c = frame.points, arm = [p0[0] - c[0], p0[1] - c[1], p0[2] - c[2]];
  const across = direction || [n[1] * arm[2] - n[2] * arm[1], n[2] * arm[0] - n[0] * arm[2], n[0] * arm[1] - n[1] * arm[0]];
  const k = across[0] * n[0] + across[1] * n[1] + across[2] * n[2], d = across.map((v, i) => v - k * n[i]), l = Math.hypot(...d);
  if (!(l > 1e-6)) throw new RangeError('createThumbSwipe: direction must not be normal to the surface');
  // Within the plane, the pad keeps its distance from the thumb base.
  const lie = arm[0] * n[0] + arm[1] * n[1] + arm[2] * n[2], flat = arm.map((v, i) => v - lie * n[i]), along = (flat[0] * d[0] + flat[1] * d[1] + flat[2] * d[2]) / l;
  const out0 = flat.map((v, i) => v - (along * d[i]) / l), depth = Math.hypot(...out0) || 1, r2 = along * along + depth * depth;
  const knots = new Float64Array(KNOTS * 4);
  let worst = 0;
  for (let i = 0; i < KNOTS; i++) {
    const a = (i / KNOTS) * tau, s = (-Math.cos(a) * span) / 2, h = Math.max(0, -Math.sin(a)) ** 2 * lift;
    const bow = Math.sqrt(Math.max(0, r2 - (along + s) ** 2)) - depth;
    const target = [0, 1, 2].map((j) => p0[j] + (d[j] / l) * s + (out0[j] / depth) * bow - n[j] * h);
    worst = Math.max(worst, placePad(joints, 0, { target, object, seed: base.joints, stiffness: 0.02 }));
    knots.set(joints.subarray(0, 4), i * 4);
  }
  // Near the ends of a long stroke the thumb rolls onto the side of its pad.
  if (worst > Math.max(0.003, 0.2 * span)) throw new RangeError(`createThumbSwipe: span ${span} m is out of the thumb's reach`);
  // Periodic Catmull-Rom through the solved knots.
  const thumbAt = (q) => {
    const u = PHASE[0], x = (u - Math.floor(u)) * KNOTS, i = Math.floor(x), t = x - i;
    const i0 = ((i + KNOTS - 1) % KNOTS) * 4, i1 = (i % KNOTS) * 4, i2 = ((i + 1) % KNOTS) * 4, i3 = ((i + 2) % KNOTS) * 4;
    for (let j = 0; j < 4; j++) {
      const a = knots[i0 + j], b = knots[i1 + j], e = knots[i2 + j], f = knots[i3 + j];
      q[j] = b + 0.5 * t * (e - a + t * (2 * a - 5 * b + 4 * e - f + t * (3 * (b - e) + f - a)));
    }
  };
  return Object.freeze({
    span,
    minimum: (tier = 'everyday') => shortest(thumbAt, limitsOf(tier)),
    sample(u, out = createHandShapeBuffer()) {
      copyHandShape(out, base);
      PHASE[0] = u;
      thumbAt(out.joints);
      clampHandJoints(out.joints);
      return out;
    },
  });
}

const ARC = new Float64Array(2);

// Minimum-jerk share of the window `[from, to]` and a unit bump over it, in `ARC`.
function arcOf(u, from, to) {
  const y = (u - from) / (to - from), x = y < 0 ? 0 : y > 1 ? 1 : y;
  ARC[0] = x * x * x * (10 + x * (6 * x - 15));
  ARC[1] = 16 * x * x * (1 - x) * (1 - x);
}

// Swings the thumb out over the folding fingers and back in.
function swingThumb(q, a, b, lift) {
  const w = ARC[0], k = ARC[1] * lift;
  for (let j = 0; j < 4; j++) q[j] = a[j] + (b[j] - a[j]) * w;
  q[0] -= 26 * DEG * k; q[1] += 10 * DEG * k; q[2] -= 16 * DEG * k; q[3] -= 20 * DEG * k;
}

/**
 * Points with the index from any posture while the other digits curl. The index leads, the
 * fingers fold a beat later and the thumb closes over them last. `sample(t, out)` takes seconds.
 */
export function createIndexPoint(shape, { tier = 'everyday', duration = 0, figure = null, form = null } = {}) {
  const own = formOf(figure, form);
  const a = freeze(shape, own), b = freeze(HAND_POSES.point, own), A = a.joints, B = b.joints;
  const write = (q) => {
    const u = PHASE[0];
    arcOf(u, 0, 0.6);
    for (let i = 4; i < 8; i++) q[i] = A[i] + (B[i] - A[i]) * ARC[0];
    arcOf(u, 0.08, 0.68);
    for (let i = 8; i < HAND_JOINT_COUNT; i++) q[i] = A[i] + (B[i] - A[i]) * ARC[0];
    arcOf(u, 0.1, 1);
    swingThumb(q, A, B, 1);
    if (u > 0 && u < 1) clearThumb(clampHandJoints(q), own);
  };
  const minimum = shortest(write, limitsOf(tier)), T = Math.max(duration, minimum, 1e-6);
  return Object.freeze({
    duration: T,
    minimum,
    sample(t, out = createHandShapeBuffer()) {
      const u = t <= 0 ? 0 : t >= T ? 1 : t / T;
      BLEND_W[0] = u * u * u * (10 + u * (6 * u - 15));
      blendShapeTo(a, b, out, own);
      PHASE[0] = u;
      write(out.joints);
      return out;
    },
  });
}

const COUNT = ['fist', 'count_one', 'count_two', 'count_three', 'count_four', 'count_five'];

/**
 * Counts on the fingers from `from` to `to` (0 is a fist). Each step unfolds the next digit
 * once the thumb has moved off it, and lifts its neighbour a little; counting down reverses
 * the order. Every count rests for `hold` seconds. `steps[i]` is the time at which count
 * `from + i` is reached (down: `from - i`); `sample(t, out)` takes seconds.
 */
export function createFingerCount({ from = 0, to = 5, hold = 0.35, tier = 'everyday', figure = null, form = null } = {}) {
  if (!(Number.isInteger(from) && Number.isInteger(to) && from >= 0 && from <= 5 && to >= 0 && to <= 5 && from !== to)) throw new RangeError('createFingerCount: from and to must be different integers from 0 to 5');
  const dir = Math.sign(to - from), limits = limitsOf(tier), own = formOf(figure, form), shapes = [], starts = [], spans = [], steps = [0];
  for (let c = from; c !== to + dir; c += dir) shapes.push(freeze(HAND_POSES[COUNT[c]], own));
  const write = (i, q) => {
    // Counting down plays the same step backwards.
    const v = PHASE[0], up = dir > 0, u = up ? v : 1 - v, a = shapes[up ? i : i + 1].joints, b = shapes[up ? i + 1 : i].joints, moving = up ? from + i : from - i - 1;
    arcOf(u, 0.34, 1);
    for (let j = 4; j < HAND_JOINT_COUNT; j++) q[j] = a[j] + (b[j] - a[j]) * ARC[0];
    if (moving < 3) {
      const k = 8 + moving * 4, pull = ARC[1] * HAND_ENSLAVING[moving][moving + 1];
      q[k] -= pull * 9 * DEG;
      q[k + 2] -= pull * 6 * DEG;
    }
    arcOf(u, 0, moving === 4 ? 0.8 : 1);
    swingThumb(q, a, b, moving === 4 ? 0 : 1);
    if (u > 0 && u < 1) clearThumb(clampHandJoints(q), own);
  };
  let t0 = hold;
  for (let i = 0; i + 1 < shapes.length; i++) {
    const span = shortest((q) => write(i, q), limits);
    starts.push(t0); spans.push(span); steps.push(t0 + span);
    t0 += span + hold;
  }
  const at = Float64Array.from(starts), long = Float64Array.from(spans);
  return Object.freeze({
    duration: t0,
    steps: Object.freeze(steps),
    sample(t, out = createHandShapeBuffer()) {
      let i = 0;
      while (i + 1 < at.length && t >= at[i + 1]) i++;
      const y = (t - at[i]) / long[i], v = y < 0 ? 0 : y > 1 ? 1 : y;
      BLEND_W[0] = v * v * v * (10 + v * (6 * v - 15));
      blendShapeTo(shapes[i], shapes[i + 1], out, own);
      PHASE[0] = v;
      write(i, out.joints);
      return out;
    },
  });
}

/**
 * Small living adjustments of a hand that holds something, such as a pen or a cigar. Three
 * slow incommensurate waves flex index and middle together and let the thumb answer, so the
 * grip breathes without letting go. `amplitude` is in degrees; `sample(t, out)` in seconds.
 */
export function createGripDrift(shape, { amplitude = 1.2, period = 3.4, seed = 1 } = {}) {
  const base = freeze(shape), phase = Float64Array.from([0, 1, 2, 3, 4, 5], (i) => tau * hash01(seed, 31 + i)), A = amplitude * DEG, w = tau / period;
  const q0 = base.joints, g0 = base.grasp, c0 = base.contact;
  const bCurl = base.curl, bCup = base.cup, bAbd = base.thumbAbduct, bOpp = base.thumbOppose, bPitch = base.wristPitch, bYaw = base.wristYaw, bTip = base.fingertip || 0;
  const g00 = g0[0], g01 = g0[1], g02 = g0[2], c00 = c0[0], c01 = c0[1], c02 = c0[2];
  return Object.freeze({
    sample(t, out = createHandShapeBuffer()) {
      out.fingertip = bTip; out.curl = bCurl; out.cup = bCup; out.thumbAbduct = bAbd; out.thumbOppose = bOpp; out.wristPitch = bPitch; out.wristYaw = bYaw;
      const g = out.grasp, c = out.contact, q = out.joints;
      g[0] = g00; g[1] = g01; g[2] = g02;
      c[0] = c00; c[1] = c01; c[2] = c02;
      for (let i = 0; i < HAND_JOINT_COUNT; i++) q[i] = q0[i];
      const grip = Math.sin(w * t + phase[0]) * 0.6 + Math.sin(w * 0.618 * t + phase[1]) * 0.4;
      const roll = Math.sin(w * 0.731 * t + phase[2]) * 0.6 + Math.sin(w * 1.27 * t + phase[3]) * 0.25;
      const idle = Math.sin(w * 0.417 * t + phase[4]) * 0.7 + Math.sin(w * 0.89 * t + phase[5]) * 0.3;
      for (let k = 4; k < 12; k += 4) {
        q[k] += A * 0.6 * grip;
        q[k + 2] -= A * 0.9 * grip;
        q[k + 3] -= A * 0.3 * grip;
      }
      q[2] += A * 0.35 * roll;
      q[3] -= A * 0.6 * roll;
      for (let k = 12; k < 20; k += 4) {
        q[k] += A * 1.4 * idle;
        q[k + 2] += A * 1.8 * idle;
        q[k + 3] += A * idle;
      }
      clampHandJoints(q);
      return out;
    },
  });
}
