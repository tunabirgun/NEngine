/**
 * NEngine Hand Motion — Rate-Limited Transitions, Reach Pre-Shaping & Finger Primitives
 *
 * Every factory plans once and returns a frozen object whose `sample(x, out)` writes into a
 * reusable shape buffer: frame-pure, seek-safe and free of per-frame allocation. Put the
 * buffer straight into `pose.hands[i].shape`.
 *
 * Durations respect the joint-rate tiers in `HAND_RATE_LIMITS`. A minimum-jerk move of
 * amplitude A over time D peaks at 1.875 A / D (Flash & Hogan 1985), which gives the
 * shortest admissible duration in closed form.
 */

import { clamp, lerp, hash01, tau, DEG } from '../core/math.js';
import { minJerk } from '../kinematics/springs.js';
import {
  HAND_ENSLAVING,
  HAND_JOINT_COUNT,
  HAND_RATE_LIMITS,
  addFingerMotion,
  blendArticulatedShape,
  clampHandJoints,
  copyHandJoints,
  copyHandShape,
  createHandFrame,
  createHandJoints,
  createHandShapeBuffer,
  fingerJoint,
  fingertipPad,
  solveDigitFrame,
} from './hand_model.js';
import { HAND_POSES } from './hand_poses.js';
import { placePad } from './hand_grasp.js';
import { resolveHandShape } from './figures.js';

const JERK_PEAK = 1.875;

const limitsOf = (tier) => {
  const limits = HAND_RATE_LIMITS[tier];
  if (!limits) throw new RangeError(`hand motion: unknown rate tier '${tier}'`);
  return limits;
};

// Reads any shape, articulated or legacy, into a private buffer that never changes again.
const freeze = (shape) => copyHandShape(createHandShapeBuffer(), resolveHandShape(shape));

// Shortest time for a minimum-jerk move between two joint vectors.
function shortest(a, b, limits) {
  let t = 0;
  for (let i = 0; i < HAND_JOINT_COUNT; i++) t = Math.max(t, (JERK_PEAK * Math.abs(b[i] - a[i])) / limits[i]);
  return t;
}

/**
 * Minimum-jerk transition between two hand shapes. `duration` is raised to `minimum`, the
 * shortest time that keeps every finger joint inside `tier`. `sample(t, out)` takes seconds.
 */
export function planHandTransition(from, to, { tier = 'everyday', duration = 0 } = {}) {
  const a = freeze(from), b = freeze(to), minimum = shortest(a.joints, b.joints, limitsOf(tier));
  const T = Math.max(duration, minimum, 1e-6);
  return Object.freeze({
    duration: T,
    minimum,
    sample: (t, out = createHandShapeBuffer()) => blendArticulatedShape(a, b, minJerk(clamp(t / T)), out),
  });
}

const _frame = createHandFrame();
const _pa = [0, 0, 0], _pb = [0, 0, 0];

/** Distance between the thumb pad and the index pad of a hand shape, metres at `RIG.height`. */
export function gripAperture(shape) {
  solveDigitFrame(shape.joints, 0, _frame);
  solveDigitFrame(shape.joints, 1, _frame);
  fingertipPad(_frame, 0, _pa);
  fingertipPad(_frame, 1, _pb);
  return Math.hypot(_pa[0] - _pb[0], _pa[1] - _pb[1], _pa[2] - _pb[2]);
}

// Digits close in sequence: index first, thumb last. Shares of the closing phase.
const CLOSE_DELAY = [0.14, 0, 0.035, 0.07, 0.105];
const CLOSE_SPAN = 0.86;
const digitOf = (i) => (i < 4 ? 0 : i < 20 ? 1 + ((i - 4) >> 2) : 4);

/**
 * Hand shape along a reach. The hand opens past the object, the aperture peaks at `peak` of
 * the movement, ahead of the slow final phase that starts near 75% (Jeannerod 1984), then
 * the digits close onto `grasp` with the index leading and the thumb last.
 *
 * `overshoot` is how far, in metres, the peak aperture exceeds the grip. `sample(t, out)`
 * takes seconds; `duration` is raised to the rate-limited `minimum`.
 */
export function createReachGrasp({ from = 'relaxed', grasp, peak = 0.65, overshoot = 0.03, tier = 'everyday', duration = 0 }) {
  if (!(peak > 0.2 && peak < 0.9)) throw new RangeError('createReachGrasp: peak must lie between 0.2 and 0.9');
  const limits = limitsOf(tier), a = freeze(from), c = freeze(grasp), wide = freeze(HAND_POSES.palm_open), b = freeze(grasp);
  wide.joints[1] = Math.max(c.joints[1], 26 * DEG);
  // Open just far enough for the requested overshoot, and always wider than at the start.
  const target = Math.max(gripAperture(c) + overshoot, gripAperture(a) + 0.3 * overshoot);
  const openTo = (k) => { for (let i = 0; i < HAND_JOINT_COUNT; i++) b.joints[i] = lerp(c.joints[i], wide.joints[i], k); return gripAperture(b); };
  let lo = 0, hi = 1;
  if (openTo(1) > target) for (let n = 0; n < 40; n++) { const k = (lo + hi) / 2; if (openTo(k) < target) lo = k; else hi = k; }
  openTo(hi);
  const minimum = Math.max(shortest(a.joints, b.joints, limits) / peak, shortest(b.joints, c.joints, limits) / ((1 - peak) * CLOSE_SPAN));
  const T = Math.max(duration, minimum, 1e-6);
  return Object.freeze({
    duration: T,
    minimum,
    peakTime: T * peak,
    sample(t, out = createHandShapeBuffer()) {
      const u = clamp(t / T), whole = minJerk(u);
      blendArticulatedShape(a, c, whole, out);
      const w = minJerk(clamp(u / peak)), v = (u - peak) / (1 - peak);
      for (let i = 0; i < HAND_JOINT_COUNT; i++) {
        out.joints[i] = v <= 0
          ? lerp(a.joints[i], b.joints[i], w)
          : lerp(b.joints[i], c.joints[i], minJerk(clamp((v - CLOSE_DELAY[digitOf(i)]) / CLOSE_SPAN)));
      }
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
  const base = freeze(shape), q = createHandJoints(), p0 = [0, 0, 0], p1 = [0, 0, 0], n = [0, 0, 0];
  solveDigitFrame(base.joints, digit, _frame);
  fingertipPad(_frame, digit, p0);
  for (let i = 0; i < 3; i++) n[i] = _frame.pads[(digit * 3 + 2) * 3 + i];
  const depthOf = () => {
    solveDigitFrame(q, digit, _frame);
    fingertipPad(_frame, digit, p1);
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
  const depth = hi, end = clampHandJoints(press(copyHandJoints(createHandJoints(), base.joints), digit, depth, enslave, mix)), up = 1 - down - hold;
  return Object.freeze({
    digit,
    travel,
    minimum: (tier = 'everyday') => shortest(base.joints, end, limitsOf(tier)) / Math.min(down, up),
    /** Share of the travel reached at `u`. */
    depth: (u) => (u < down ? minJerk(clamp(u / down)) : u < down + hold ? 1 : 1 - minJerk(clamp((u - down - hold) / up))),
    sample(u, out = createHandShapeBuffer()) {
      copyHandShape(out, base);
      const w = u < down ? minJerk(clamp(u / down)) : u < down + hold ? 1 : 1 - minJerk(clamp((u - down - hold) / up));
      for (let i = 0; i < HAND_JOINT_COUNT; i++) out.joints[i] = lerp(base.joints[i], end[i], w);
      return out;
    },
  });
}

const KNOTS = 12;
const wrap = (i) => ((i % KNOTS) + KNOTS) % KNOTS;

/**
 * Thumb swipe over a flat surface: the pad travels `span` metres along `direction` (a vector
 * in the grip frame, by default straight across the thumb) in the plane it rests on, bowing
 * outward as the thumb swings about its base, then lifts by `lift` and returns. Pass the
 * touched slab as `object` to follow its face and stay clear of it; otherwise the plane is
 * the one the pad faces. One cycle is
 * `u` = 0..1 and repeats seamlessly; the stroke itself fills the first half.
 * `minimum(tier)` is the shortest cycle that respects the joint rates.
 */
export function createThumbSwipe(shape, { span = 0.026, direction = null, lift = 0.006, object = null } = {}) {
  const base = freeze(shape), joints = createHandJoints(), frame = createHandFrame(), p0 = [0, 0, 0];
  copyHandJoints(joints, base.joints);
  solveDigitFrame(joints, 0, frame);
  fingertipPad(frame, 0, p0);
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
    worst = Math.max(worst, placePad(joints, 0, { target: p0.map((v, j) => v + (d[j] / l) * s + (out0[j] / depth) * bow - n[j] * h), object, seed: base.joints, stiffness: 0.02 }, frame));
    knots.set(joints.subarray(0, 4), i * 4);
  }
  // Near the ends of a long stroke the thumb rolls onto the side of its pad.
  if (worst > Math.max(0.003, 0.2 * span)) throw new RangeError(`createThumbSwipe: span ${span} m is out of the thumb's reach`);
  // Periodic Catmull-Rom through the solved knots.
  const at = (j, u) => {
    const x = (u - Math.floor(u)) * KNOTS, i = Math.floor(x), t = x - i;
    const p = knots[wrap(i - 1) * 4 + j], q = knots[wrap(i) * 4 + j], r = knots[wrap(i + 1) * 4 + j], s = knots[wrap(i + 2) * 4 + j];
    return q + 0.5 * t * (r - p + t * (2 * p - 5 * q + 4 * r - s + t * (3 * (q - r) + s - p)));
  };
  const speed = [0, 1, 2, 3].map((j) => {
    let v = 0;
    for (let i = 0; i < 480; i++) v = Math.max(v, Math.abs(at(j, (i + 1) / 480) - at(j, i / 480)) * 480);
    return v;
  });
  return Object.freeze({
    span,
    minimum: (tier = 'everyday') => Math.max(...speed.map((v, j) => v / limitsOf(tier)[j])),
    sample(u, out = createHandShapeBuffer()) {
      copyHandShape(out, base);
      for (let j = 0; j < 4; j++) out.joints[j] = at(j, u);
      return out;
    },
  });
}

const SPAN_STEPS = 240;

// Shortest duration of a move given as `write(u, joints)`, from its sampled joint speeds.
function shortestSampled(write, limits) {
  const q = createHandJoints(), p = createHandJoints();
  let t = 0;
  write(0, p);
  for (let i = 1; i <= SPAN_STEPS; i++) {
    write(i / SPAN_STEPS, q);
    for (let j = 0; j < HAND_JOINT_COUNT; j++) t = Math.max(t, (Math.abs(q[j] - p[j]) * SPAN_STEPS) / limits[j]);
    p.set(q);
  }
  return t * 1.01;
}

const bump = (u) => 16 * u * u * (1 - u) * (1 - u);
const phase = (u, from, to) => minJerk(clamp((u - from) / (to - from)));

// Moves the thumb with room to spare: it swings out over the folding fingers and back in.
function clearThumb(out, a, b, u, from, to, lift) {
  const w = phase(u, from, to), k = lift * bump(clamp((u - from) / (to - from)));
  for (let j = 0; j < 4; j++) out[j] = lerp(a[j], b[j], w);
  out[0] -= 26 * DEG * k; out[1] += 14 * DEG * k; out[2] -= 16 * DEG * k; out[3] -= 20 * DEG * k;
}

/**
 * Points with the index from any posture while the other digits curl. The index leads, the
 * fingers fold a beat later and the thumb closes over them last. `sample(t, out)` takes seconds.
 */
export function createIndexPoint(shape, { tier = 'gesture', duration = 0 } = {}) {
  const a = freeze(shape), b = freeze(HAND_POSES.point);
  const write = (u, q) => {
    for (let i = 4; i < HAND_JOINT_COUNT; i++) q[i] = lerp(a.joints[i], b.joints[i], i < 8 ? phase(u, 0, 0.6) : phase(u, 0.08, 0.68));
    clearThumb(q, a.joints, b.joints, u, 0.3, 1, 1);
    clampHandJoints(q);
  };
  const minimum = shortestSampled(write, limitsOf(tier)), T = Math.max(duration, minimum, 1e-6);
  return Object.freeze({
    duration: T,
    minimum,
    sample(t, out = createHandShapeBuffer()) {
      const u = clamp(t / T);
      blendArticulatedShape(a, b, minJerk(u), out);
      write(u, out.joints);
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
export function createFingerCount({ from = 0, to = 5, hold = 0.35, tier = 'gesture' } = {}) {
  if (!(Number.isInteger(from) && Number.isInteger(to) && from >= 0 && from <= 5 && to >= 0 && to <= 5 && from !== to)) throw new RangeError('createFingerCount: from and to must be different integers from 0 to 5');
  const dir = Math.sign(to - from), limits = limitsOf(tier), shapes = [], starts = [], spans = [], steps = [0];
  for (let c = from; c !== to + dir; c += dir) shapes.push(freeze(HAND_POSES[COUNT[c]]));
  const write = (i, v, q) => {
    // Counting down plays the same step backwards.
    const low = dir > 0 ? i : i + 1, u = dir > 0 ? v : 1 - v, a = shapes[low].joints, b = shapes[dir > 0 ? i + 1 : i].joints;
    const moving = Math.min(from + dir * i, from + dir * (i + 1)), w = phase(u, 0.34, 1);
    for (let j = 4; j < HAND_JOINT_COUNT; j++) q[j] = lerp(a[j], b[j], w);
    clearThumb(q, a, b, u, 0, moving === 4 ? 0.8 : 1, moving === 4 ? 0 : 1);
    if (moving < 3) {
      const k = fingerJoint(moving + 1), pull = bump(clamp((u - 0.34) / 0.66)) * HAND_ENSLAVING[moving][moving + 1];
      q[k] -= pull * 9 * DEG;
      q[k + 2] -= pull * 6 * DEG;
    }
    clampHandJoints(q);
  };
  let t0 = hold;
  for (let i = 0; i + 1 < shapes.length; i++) {
    const span = shortestSampled((v, q) => write(i, v, q), limits);
    starts.push(t0); spans.push(span); steps.push(t0 + span);
    t0 += span + hold;
  }
  return Object.freeze({
    duration: t0,
    steps: Object.freeze(steps),
    sample(t, out = createHandShapeBuffer()) {
      let i = 0;
      while (i + 1 < starts.length && t >= starts[i + 1]) i++;
      const v = clamp((t - starts[i]) / spans[i]);
      blendArticulatedShape(shapes[i], shapes[i + 1], minJerk(v), out);
      write(i, v, out.joints);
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
  const base = freeze(shape), phase = [0, 1, 2, 3, 4, 5].map((i) => tau * hash01(seed, 31 + i)), A = amplitude * DEG, w = tau / period;
  return Object.freeze({
    sample(t, out = createHandShapeBuffer()) {
      copyHandShape(out, base);
      const q = out.joints;
      const grip = Math.sin(w * t + phase[0]) * 0.6 + Math.sin(w * 0.618 * t + phase[1]) * 0.4;
      const roll = Math.sin(w * 0.731 * t + phase[2]) * 0.6 + Math.sin(w * 1.27 * t + phase[3]) * 0.25;
      const idle = Math.sin(w * 0.417 * t + phase[4]) * 0.7 + Math.sin(w * 0.89 * t + phase[5]) * 0.3;
      for (let f = 0; f < 2; f++) {
        const k = fingerJoint(f);
        q[k] += A * 0.6 * grip;
        q[k + 2] -= A * 0.9 * grip;
        q[k + 3] -= A * 0.3 * grip;
      }
      q[2] += A * 0.35 * roll;
      q[3] -= A * 0.6 * roll;
      for (let f = 2; f < 4; f++) {
        const k = fingerJoint(f);
        q[k] += A * 1.4 * idle;
        q[k + 2] += A * 1.8 * idle;
        q[k + 3] += A * idle;
      }
      clampHandJoints(q);
      return out;
    },
  });
}
