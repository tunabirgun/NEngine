/**
 * NEngine Hand Grasp Fitting — Fingers Closed onto Cylinders, Spheres, Slabs & Pens
 *
 * Objects live in the grip frame: the canonical right-hand frame of `hand_model.js`
 * (wrist origin, +Z along the fingers, -Y out of the palm, +X toward the thumb), in metres
 * at `RIG.height`. Pass `scale: figure.scale` when sizes are given in stage metres.
 *
 * Fingers close joint by joint, proximal to distal, until the next phalanx touches the
 * object or the palm. The thumb and all pinches minimise a small deterministic cost by
 * compass search from a measured seed posture. Fitting runs when a scene is built; the
 * frozen result is then sampled like any other hand shape.
 */

import { clamp, lerp, DEG } from '../core/math.js';
import {
  HAND_JOINT_LIMITS,
  HAND_DIP_COUPLING,
  HAND_SPHERES,
  abductionFreedom,
  clampHandJoints,
  copyHandJoints,
  createHandFrame,
  createHandJoints,
  digitGap,
  digitRadius,
  fingerJoint,
  fingertipPad,
  handShapeFromJoints,
  palmGap,
  posedPalmDistance,
  solveDigitFrame,
  solveHandFrame,
  spherePoint,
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
const positive = (name, v) => {
  if (!(v > 0)) throw new RangeError(`grasp object: ${name} must be positive`);
  return v;
};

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

const dot3 = (x, y, z, v) => x * v[0] + y * v[1] + z * v[2];

/** Signed distance from a point of the grip frame to the surface of a grasp object. */
export function graspDistance(object, x, y, z) {
  const c = object.center, dx = x - c[0], dy = y - c[1], dz = z - c[2];
  if (object.kind === 'sphere') return Math.hypot(dx, dy, dz) - object.radius;
  let p, q, r = -Infinity;
  if (object.kind === 'cylinder') {
    const s = dot3(dx, dy, dz, object.axis);
    p = Math.sqrt(Math.max(0, dx * dx + dy * dy + dz * dz - s * s)) - object.radius;
    q = Math.abs(s) - object.half;
  } else {
    p = Math.abs(dot3(dx, dy, dz, object.axis)) - object.size[0] / 2;
    q = Math.abs(dot3(dx, dy, dz, object.across)) - object.size[1] / 2;
    r = Math.abs(dot3(dx, dy, dz, object.normal)) - object.size[2] / 2;
  }
  return Math.min(Math.max(p, q, r), 0) + Math.hypot(Math.max(p, 0), Math.max(q, 0), Math.max(r, 0));
}

const _p = [0, 0, 0];

/** Gap between one digit (from segment `from` on) and an object; negative is penetration. */
export function graspGap(frame, digit, object, from = 0) {
  const run = HAND_SPHERES[digit];
  let gap = Infinity;
  for (let i = 0; i < run.length; i += 4) {
    if (run[i] < from) continue;
    spherePoint(frame, digit, i, _p);
    const d = graspDistance(object, _p[0], _p[1], _p[2]) - run[i + 2];
    if (d < gap) gap = d;
  }
  return gap;
}

// ── Finger closing ───────────────────────────────────────────────────────────

const STEP = 1.5 * DEG;

// Turns joint `j` from its current angle toward `limit` until `gap()` reaches the clearance.
function closeJoint(joints, j, limit, gap) {
  let open = joints[j];
  if (gap() < GRASP_CLEARANCE) return true;
  while (open < limit) {
    const next = Math.min(limit, open + STEP);
    joints[j] = next;
    if (gap() < GRASP_CLEARANCE) {
      let lo = open, hi = next;
      for (let n = 0; n < 22; n++) {
        joints[j] = (lo + hi) / 2;
        if (gap() < GRASP_CLEARANCE) hi = joints[j]; else lo = joints[j];
      }
      joints[j] = lo;
      return true;
    }
    open = next;
  }
  return false;
}

/**
 * Closes finger `digit` (1 index ... 4 little) onto `object` in place. MCP, PIP and DIP turn
 * in that order, each until its own phalanx or a more distal one touches the object or the
 * palm. `reach` caps the three angles.
 */
export function closeFinger(joints, digit, object, frame, reach = [88 * DEG, 104 * DEG, 60 * DEG]) {
  const J = fingerJoint(digit - 1), order = [J, J + 2, J + 3];
  for (let k = 0; k < 3; k++) {
    const gap = () => {
      solveDigitFrame(joints, digit, frame);
      return Math.min(graspGap(frame, digit, object, k), k === 0 ? Infinity : palmGap(frame, digit, joints));
    };
    if (k === 0) while (gap() < GRASP_CLEARANCE && joints[J] > HAND_JOINT_LIMITS[J][0]) joints[J] = Math.max(HAND_JOINT_LIMITS[J][0], joints[J] - STEP);
    closeJoint(joints, order[k], Math.min(reach[k], HAND_JOINT_LIMITS[order[k]][1]), gap);
  }
  solveDigitFrame(joints, digit, frame);
}

// ── Compass search ───────────────────────────────────────────────────────────

const MM = 1000;
const overlap = (gap) => { const d = Math.max(0, GRASP_CLEARANCE - gap) * MM; return 60 * d * d + 6 * d; };

/** Minimises `cost(joints)` over the joints `ids`; deterministic, bounded by the range of motion. */
function search(joints, ids, cost, { step = 10 * DEG, floor = 0.02 * DEG, sweeps = 220 } = {}) {
  let best = cost(joints);
  for (let n = 0; n < sweeps && step > floor; n++) {
    let moved = false;
    for (const j of ids) {
      const from = joints[j], lim = HAND_JOINT_LIMITS[j];
      for (const s of [step, -step]) {
        joints[j] = clamp(from + s, lim[0], lim[1]);
        const c = cost(joints);
        if (c < best - 1e-12) { best = c; moved = true; break; }
        joints[j] = from;
      }
    }
    if (!moved) step *= 0.5;
  }
  return best;
}

// Distance from the seed posture; joints with a small comfortable range count for more.
const strain = (joints, seed, ids, weight) => {
  let e = 0;
  for (const j of ids) e += ((joints[j] - seed[j]) / ((j > 3 && j % 4 === 1 ? 6 : j === 2 ? 16 : j === 3 ? 22 : 30) * DEG)) ** 2;
  return e * weight;
};

const _pad = [0, 0, 0];
const THUMB = [0, 1, 2, 3];
const fingerIds = (d) => { const J = fingerJoint(d - 1); return [J, J + 1, J + 2]; };

// Everything a digit must stay out of: the object, the palm and the other digits.
function trespass(joints, digit, object, frame, others) {
  let e = overlap(palmGap(frame, digit, joints));
  if (object) e += overlap(graspGap(frame, digit, object));
  for (const o of others) if (o !== digit) e += overlap(digitGap(frame, digit, o));
  return e;
}

/**
 * Moves one digit so that its pad reaches `target` and faces `-normal`, staying clear of the
 * object, the palm and the digits listed in `others`. Returns the pad error in metres.
 */
export function placePad(joints, digit, { target, normal = null, object = null, others = [], seed = joints, facing = 2, stiffness = 0.15 }, frame) {
  const ids = digit === 0 ? THUMB : fingerIds(digit), from = copyHandJoints(createHandJoints(), seed), N = (digit * 3 + 2) * 3;
  const cost = (q) => {
    if (digit > 0) {
      const J = fingerJoint(digit - 1), free = abductionFreedom(q[J]);
      q[J + 1] = clamp(q[J + 1], HAND_JOINT_LIMITS[J + 1][0] * free, HAND_JOINT_LIMITS[J + 1][1] * free);
      q[J + 3] = Math.max(0, q[J + 2]) * HAND_DIP_COUPLING;
    }
    solveDigitFrame(q, digit, frame);
    fingertipPad(frame, digit, _pad);
    let e = (((_pad[0] - target[0]) * MM) ** 2 + ((_pad[1] - target[1]) * MM) ** 2 + ((_pad[2] - target[2]) * MM) ** 2) * 4;
    if (normal) {
      const f = frame.pads[N] * normal[0] + frame.pads[N + 1] * normal[1] + frame.pads[N + 2] * normal[2];
      e += facing * (1 + f) * 12;
    }
    return e + trespass(q, digit, object, frame, others) + strain(q, from, ids, stiffness);
  };
  search(joints, ids, cost);
  cost(joints);
  return Math.hypot(_pad[0] - target[0], _pad[1] - target[1], _pad[2] - target[2]);
}

// ── Seeds ────────────────────────────────────────────────────────────────────

const deg = (thumb, fingers, arch) => {
  const q = createHandJoints();
  thumb.forEach((v, i) => { q[i] = v * DEG; });
  fingers.forEach(([mcp, pip, dip, abd = 0], f) => {
    const J = fingerJoint(f);
    q[J] = mcp * DEG; q[J + 1] = abd * DEG; q[J + 2] = pip * DEG; q[J + 3] = dip * DEG;
  });
  q[20] = arch * DEG;
  return q;
};
const each = (v) => [v, v, v, v];

const finish = (joints, object, contact, opts) => {
  clampHandJoints(joints);
  const frame = solveHandFrame(joints);
  const gaps = [0, 1, 2, 3, 4].map((d) => graspGap(frame, d, object));
  return Object.freeze({
    shape: handShapeFromJoints(joints, contact, opts),
    object,
    /** Gap between each digit and the object, metres, thumb first. */
    gaps: Object.freeze(gaps),
  });
};

// Slides the object along -Y until it just touches the palm, plus an optional standoff.
function seatOnPalm(joints, object, reach, standoff) {
  const c = object.center.slice();
  const samples = object.kind === 'sphere' ? [0] : [-1, -0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75, 1];
  const gap = (y) => {
    let g = Infinity;
    for (const u of samples) {
      const s = object.kind === 'sphere' ? 0 : u * Math.min(object.half, reach);
      const a = object.axis || [0, 0, 0];
      g = Math.min(g, posedPalmDistance(c[0] + a[0] * s, y + a[1] * s, c[2] + a[2] * s, joints));
    }
    return g - object.radius;
  };
  let lo = -0.2, hi = 0;
  for (let n = 0; n < 40; n++) { const y = (lo + hi) / 2; if (gap(y) > GRASP_CLEARANCE) lo = y; else hi = y; }
  c[1] = lo - standoff;
  return { ...object, center: Object.freeze(c) };
}

// Wraps the thumb around the far side of a round object, over the index and middle fingers.
function wrapThumb(joints, object, frame, seed, others) {
  const from = copyHandJoints(createHandJoints(), seed);
  const cost = (q) => {
    solveDigitFrame(q, 0, frame);
    const tip = Math.abs(graspGap(frame, 0, object, 2) - GRASP_CLEARANCE) * MM, mid = Math.max(0, graspGap(frame, 0, object, 1) - GRASP_CLEARANCE) * MM;
    fingertipPad(frame, 0, _pad);
    let dx = _pad[0] - object.center[0], dy = _pad[1] - object.center[1], dz = _pad[2] - object.center[2];
    if (object.axis) { const s = dot3(dx, dy, dz, object.axis); dx -= s * object.axis[0]; dy -= s * object.axis[1]; dz -= s * object.axis[2]; }
    const l = Math.hypot(dx, dy, dz) || 1, facing = 1 + (frame.pads[6] * dx + frame.pads[7] * dy + frame.pads[8] * dz) / l;
    return 2 * tip * tip + 0.2 * mid * mid + 14 * facing + trespass(q, 0, object, frame, others) + strain(q, from, THUMB, 3);
  };
  return search(joints, THUMB, cost);
}

// Fingers of a loaded hand spread or close until neighbours no longer press into each other.
function separate(joints, digits, close, frame) {
  for (let round = 0; round < 6; round++) {
    let worst = 0;
    for (let d = 1; d < 4; d++) {
      if (!digits.includes(d) || !digits.includes(d + 1)) continue;
      const g = digitGap(frame, d, d + 1);
      if (g > -0.0002) continue;
      worst = Math.min(worst, g);
      const turn = clamp(-g / 0.05, 0, 3 * DEG), a = fingerJoint(d - 1, 1), b = fingerJoint(d, 1);
      if (d === 1) joints[a] += turn; else joints[b] += turn;
      if (d === 1) joints[b] -= turn * 0.25;
    }
    if (worst === 0) return;
    clampHandJoints(joints);
    close();
  }
}

/**
 * Wraps the fingers, and optionally the thumb, onto any grasp object placed in the grip frame.
 *
 * `digits` lists the fingers that close (1 index ... 4 little); the others keep `rest`.
 * `curl` is the PIP angle in degrees the fingers start from. `thumb` is `'wrap'` or `'rest'`. Returns `{ shape, object, gaps }`, where `shape.contact`
 * is the object centre unless `contact` says otherwise.
 */
export function fitGrasp(object, {
  digits = [1, 2, 3, 4], thumb = 'wrap', arch = 10, rest = null, contact = null, seed = null, thumbSeed = [30, 30, 12, 24], curl = 14, reach,
  wristPitch = 0, wristYaw = 0, grasp = null,
} = {}) {
  const joints = deg(thumbSeed, each([-6, curl, curl * 0.5]), arch);
  if (seed) copyHandJoints(joints, seed);
  if (rest) for (let f = 0; f < 4; f++) if (!digits.includes(f + 1)) for (let k = 0; k < 4; k++) joints[fingerJoint(f, k)] = rest[fingerJoint(f, k)];
  const start = copyHandJoints(createHandJoints(), joints), frame = createHandFrame();
  const close = () => {
    for (const d of digits) {
      const J = fingerJoint(d - 1);
      joints[J] = start[J]; joints[J + 2] = start[J + 2]; joints[J + 3] = start[J + 3];
      closeFinger(joints, d, object, frame, reach);
    }
  };
  solveHandFrame(joints, frame);
  close();
  separate(joints, digits, close, frame);
  if (thumb === 'wrap') wrapThumb(joints, object, frame, start, [1, 2, 3, 4]);
  return finish(joints, object, contact || object.center, { wristPitch, wristYaw, grasp });
}

/**
 * Cylindrical grasp. The bar crosses the palm `tilt` degrees off the knuckle line, `seat`
 * metres from the wrist, its middle `across` metres toward the thumb. Thin bars sit in the palm; wide ones are held `standoff` metres
 * clear of it on curled fingers. Both default to the natural value for the radius.
 */
export function fitCylinderGrasp({ radius, tilt = 10, seat = null, across = 0, standoff = null, half = 0.2, scale = 1, ...rest }) {
  const r = positive('radius', radius) / scale, q = clamp((r - 0.014) / 0.022), arch = rest.arch ?? 10, joints = createHandJoints();
  joints[20] = arch * DEG;
  const bar = graspCylinder({
    center: [across, 0, seat == null ? lerp(0.0725, 0.0760, q) : seat], axis: [Math.cos(tilt * DEG), 0, Math.sin(tilt * DEG)], radius: r, half: half / scale,
  });
  const object = Object.freeze(seatOnPalm(joints, bar, 0.024, standoff == null ? 0.011 * q : standoff));
  return fitGrasp(object, { arch, curl: lerp(14, 40, q), thumbSeed: [lerp(36, 16, q), lerp(28, 40, q), lerp(22, 6, q), lerp(36, 20, q)], ...rest });
}

/** Spherical grasp: fingers fan over a ball seated against the palm, thumb opposing. */
export function fitSphereGrasp({ radius, seat = null, scale = 1, ...rest }) {
  const r = positive('radius', radius) / scale, arch = rest.arch ?? 18, joints = createHandJoints();
  joints[20] = arch * DEG;
  const fan = clamp((r - 0.018) / 0.022), curl = lerp(24, 38, fan);
  const object = Object.freeze(seatOnPalm(joints, graspSphere({ center: [0.002, 0, seat == null ? 0.079 : seat], radius: r }), 0, lerp(0.006, 0.010, fan)));
  const seed = deg([lerp(26, 8, fan), 38, 4, 20], [[-6, curl, 12, 7 * fan], [-6, curl, 12, 0], [-6, curl, 12, 6 * fan], [-6, curl, 12, 11 * fan]], arch);
  return fitGrasp(object, { arch, seed, ...rest });
}

const PINCH = {
  // Closed and open ends of each pinch, interpolated by object thickness.
  precision: {
    span: 0.055,
    closed: deg([33, 34, 0, 6], [[37, 44, 28, 1], [33, 40, 24], [27, 36, 22], [24, 32, 20]], 10),
    open: deg([4, 44, -2, 4], [[24, 26, 14, 1], [22, 24, 14], [18, 22, 14], [16, 20, 12]], 8),
  },
  chuck: {
    span: 0.060,
    closed: deg([36, 34, 0, 6], [[40, 42, 26, 0], [42, 42, 26, -1], [36, 42, 26], [32, 38, 24]], 14),
    open: deg([6, 46, -2, 4], [[28, 26, 14, 1], [30, 26, 14, 0], [27, 28, 16], [25, 26, 16]], 10),
  },
  book: {
    span: 0.050,
    closed: deg([32, 40, 2, 14], [[46, 18, 10], [47, 18, 10], [46, 19, 10], [42, 20, 10]], 6),
    open: deg([10, 46, 0, 6], [[30, 14, 8], [31, 14, 8], [30, 15, 8], [27, 16, 8]], 6),
  },
  lateral: {
    span: 0.030,
    closed: deg([14, 6, 8, 14], [[45, 62, 38], [54, 68, 42], [56, 70, 44], [58, 66, 42]], 12),
    open: deg([2, 14, 4, 4], [[45, 62, 38], [54, 68, 42], [56, 70, 44], [58, 66, 42]], 12),
  },
};

/**
 * Pinch closed to `thickness` metres. `style` is `'precision'` (thumb against index),
 * `'chuck'` (thumb against index and middle), `'book'` (thumb against flat fingers) or
 * `'lateral'` (thumb on the side of the index, the key grip). The returned slab lies between
 * the pads; `size` sets its sides along and across the fingertips and `offset` moves it
 * outward along them, so a book or card can be held near its edge.
 */
export function fitPinchGrasp({ thickness, style = 'precision', size = [0.03, 0.03], offset = 0, scale = 1, wristPitch = 0, wristYaw = 0, grasp = null }) {
  const P = PINCH[style];
  if (!P) throw new RangeError(`fitPinchGrasp: unknown style '${style}'`);
  const t = positive('thickness', thickness) / scale, u = clamp(t / P.span);
  if (t > P.span + 1e-9) throw new RangeError(`fitPinchGrasp: ${style} pinch spans at most ${P.span * scale} m`);
  const joints = createHandJoints(), frame = createHandFrame();
  for (let i = 0; i < joints.length; i++) joints[i] = lerp(P.closed[i], P.open[i], u);
  const seed = copyHandJoints(createHandJoints(), joints), digits = style === 'lateral' ? [] : style === 'precision' ? [1] : [1, 2], pair = digits.length === 2;
  const ids = digits.flatMap(fingerIds).concat(THUMB), at = [0, 0, 0], n = [0, 0, 0], thumbPad = [0, 0, 0], b = [0, 0, 0];
  solveHandFrame(joints, frame);

  // Contact point `at` and outward normal `n` of the finger side of the pinch.
  const opposite = () => {
    if (style === 'lateral') {
      // Radial side of the index, on the middle phalanx toward the DIP joint.
      for (let i = 0; i < 3; i++) {
        const j = (i + 1) % 3, k = (i + 2) % 3, side = frame.pads[12 + j] * frame.dirs[12 + k] - frame.pads[12 + k] * frame.dirs[12 + j];
        n[i] = side * 0.94 + frame.pads[12 + i] * 0.34;
      }
      const sign = n[0] >= 0 ? 1 : -1, width = digitRadius(1, 1, 0.6, 'width');
      for (let i = 0; i < 3; i++) { n[i] *= sign; at[i] = lerp(frame.points[15 + i], frame.points[18 + i], 0.6) + n[i] * width; }
      return;
    }
    fingertipPad(frame, 1, at);
    for (let i = 0; i < 3; i++) n[i] = frame.pads[15 + i];
    if (pair) {
      fingertipPad(frame, 2, b);
      for (let i = 0; i < 3; i++) { at[i] = (at[i] + b[i]) / 2; n[i] += frame.pads[24 + i]; }
    }
    const l = Math.hypot(n[0], n[1], n[2]);
    for (let i = 0; i < 3; i++) n[i] /= l;
  };
  // The slab between the pads, pushed off the finger side until no phalanx cuts into it.
  const slabNow = () => {
    opposite();
    const N = unit(n), axis = [frame.dirs[15], frame.dirs[16], frame.dirs[17]];
    const build = (lift) => graspSlab({ center: at.map((v, i) => v + N[i] * (t / 2 + lift) + (axis[i] * offset) / scale), normal: N, axis, size: [size[0] / scale, size[1] / scale, t] });
    let lift = GRASP_CLEARANCE;
    for (let k = 0; k < 3; k++) {
      const slab = build(lift), gap = Math.min(...(digits.length ? digits : [1]).map((d) => graspGap(frame, d, slab, style === 'lateral' ? 0 : 1)));
      lift += Math.max(-0.0005, GRASP_CLEARANCE - gap);
    }
    return build(lift);
  };
  const cost = (q) => {
    for (const d of digits) {
      const J = fingerJoint(d - 1);
      q[J + 3] = Math.max(0, q[J + 2]) * HAND_DIP_COUPLING;
      solveDigitFrame(q, d, frame);
    }
    solveDigitFrame(q, 0, frame);
    const slab = slabNow(), c = slab.center, N = slab.normal, reach = t / 2 + GRASP_CLEARANCE, out = offset / scale;
    fingertipPad(frame, 0, thumbPad);
    let e = 0;
    for (let i = 0; i < 3; i++) e += ((thumbPad[i] - c[i] - N[i] * reach + frame.dirs[15 + i] * out) * MM) ** 2;
    e *= style === 'lateral' ? 1 : 2;
    const f = frame.pads[6] * N[0] + frame.pads[7] * N[1] + frame.pads[8] * N[2];
    e += (style === 'lateral' ? 10 : 24) * (1 + f) + 3 * Math.max(0, graspGap(frame, 0, slab, 2) * MM) ** 2;
    if (pair) {
      fingertipPad(frame, 1, at); fingertipPad(frame, 2, b);
      const step = ((at[0] - b[0]) * N[0] + (at[1] - b[1]) * N[1] + (at[2] - b[2]) * N[2]) * MM;
      e += 12 * step * step + overlap(digitGap(frame, 1, 2)) + overlap(digitGap(frame, 2, 3));
    }
    return e + trespass(q, 0, slab, frame, [1, 2, 3]) + strain(q, seed, ids, 1.6);
  };
  search(joints, ids, cost);
  cost(joints);
  const slab = slabNow();
  if (pair) {
    // Fingers that still hover above the slab settle onto it.
    for (const d of style === 'book' ? [1, 2, 3, 4] : [1, 2]) {
      const J = fingerJoint(d - 1);
      for (let n = 0; n < 40 && graspGap(frame, d, slab, 1) < GRASP_CLEARANCE; n++) { joints[J] -= 0.5 * DEG; solveDigitFrame(joints, d, frame); }
      closeJoint(joints, J, joints[J] + 20 * DEG, () => { solveDigitFrame(joints, d, frame); return graspGap(frame, d, slab, 1); });
    }
  }
  return finish(joints, slab, slab.center.map((v, i) => v - (frame.dirs[15 + i] * offset) / scale), { wristPitch, wristYaw, grasp });
}

/**
 * Dynamic tripod on a pen of the given `radius`: index pad on top, thumb pad at the side,
 * middle finger underneath, barrel resting against the web. `object.axis` points from the
 * writing tip to the far end.
 */
export function fitTripodGrasp({ radius, half = 0.07, scale = 1, wristPitch = 0, wristYaw = 0, grasp = null }) {
  const r = positive('radius', radius) / scale, frame = createHandFrame();
  const joints = deg([30, 28, 2, 24], [[44, 50, 22], [54, 60, 34], [60, 68, 42], [62, 64, 40]], 18);
  const seed = copyHandJoints(createHandJoints(), joints);
  solveHandFrame(joints, frame);
  // The barrel runs from under the index pad back over the radial side of the index knuckle.
  const pad = [0, 0, 0];
  fingertipPad(frame, 1, pad);
  const rest = [frame.points[12] + 0.0125 + r * 0.6, frame.points[13] - 0.001, frame.points[14] + 0.006];
  const n0 = [frame.pads[15], frame.pads[16], frame.pads[17]];
  const grip = pad.map((v, i) => v + n0[i] * r);
  const axis = unit(rest.map((v, i) => v - grip[i]));
  // Pen centre slides along the barrel so the pads hold it about 30 mm from the tip.
  const reach = half / scale - 0.030, center = grip.map((v, i) => v + axis[i] * reach);
  const pen = graspCylinder({ center, axis, radius: r, half: half / scale });
  const k = n0[0] * axis[0] + n0[1] * axis[1] + n0[2] * axis[2], up = unit(n0.map((v, i) => k * axis[i] - v)), side = unit(cross(up, axis));
  const facing = side[0] >= 0 ? 1 : -1;
  const spot = (a, along) => {
    const c = Math.cos(a), s = Math.sin(a) * facing, normal = up.map((v, i) => v * c + side[i] * s);
    return { normal, target: grip.map((v, i) => v + axis[i] * along + normal[i] * (r + GRASP_CLEARANCE)) };
  };
  placePad(joints, 1, { ...spot(0, 0), object: pen, seed, facing: 0.6 }, frame);
  // The middle finger carries the barrel on the radial side of its last phalanx.
  const ids = fingerIds(2), from = copyHandJoints(createHandJoints(), seed);
  search(joints, ids, (q) => {
    const J = fingerJoint(1);
    q[J + 3] = Math.max(0, q[J + 2]) * HAND_DIP_COUPLING;
    solveDigitFrame(q, 2, frame);
    const tip = graspGap(frame, 2, pen, 2) * MM;
    return 3 * Math.max(0, tip) ** 2 + trespass(q, 2, pen, frame, [1]) + strain(q, from, ids, 1.5);
  });
  for (const d of [3, 4]) {
    const J = fingerJoint(d - 1), M = fingerJoint(1);
    joints[J] = Math.max(joints[J], joints[M] + (d - 2) * 3 * DEG);
    joints[J + 2] = Math.max(joints[J + 2], joints[M + 2] + 4 * DEG);
    joints[J + 3] = joints[J + 2] * HAND_DIP_COUPLING;
    solveDigitFrame(joints, d, frame);
  }
  placePad(joints, 0, { ...spot(112 * DEG, 0.004), object: pen, others: [1, 2, 3], seed, facing: 1.2 }, frame);
  return finish(joints, pen, grip, { wristPitch, wristYaw, grasp });
}

/**
 * Scissor hold of a slim cylinder between index and middle finger, as for a cigar. `along`
 * places it on the fingers as a share of the middle phalanx, farther out for thicker ones;
 * the axis stands off the palm.
 */
export function fitScissorGrasp({ radius, along: place = null, lean = 16, half = 0.06, scale = 1, wristPitch = 0, wristYaw = 0, grasp = null }) {
  const r = positive('radius', radius) / scale, frame = createHandFrame();
  const along = place == null ? lerp(0.5, 1, clamp((r - 0.006) / 0.007)) : place;
  const joints = deg([14, 18, 8, 20], [[20, 26, 12], [24, 26, 13], [44, 48, 30], [52, 48, 30]], 12);
  const J = fingerJoint(0, 1), M = fingerJoint(1, 1), a = [0, 0, 0], b = [0, 0, 0];
  let extra = 0, bias = 0;
  const point = (d, out) => { const P = d * 12 + 3; for (let i = 0; i < 3; i++) out[i] = lerp(frame.points[P + i], frame.points[P + 3 + i], along); };
  const room = () => {
    solveDigitFrame(joints, 1, frame);
    solveDigitFrame(joints, 2, frame);
    point(1, a); point(2, b);
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) - digitRadius(1, 1, along, 'width') - digitRadius(2, 1, along, 'width') - 2 * (r + GRASP_CLEARANCE + extra);
  };
  // The index gives most of the opening, the middle finger the rest.
  const spread = () => {
    let lo = -6, hi = 22;
    for (let n = 0; n < 40; n++) {
      const u = (lo + hi) / 2;
      joints[J] = u * 0.7 * DEG; joints[M] = -u * 0.5 * DEG;
      if (room() < 0) lo = u; else hi = u;
    }
    if (room() < -1e-6) throw new RangeError('fitScissorGrasp: radius is too large to hold between two fingers');
    const w = digitRadius(1, 1, along, 'width') + r + GRASP_CLEARANCE + extra + bias, l = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    const across = unit(b.map((v, i) => v - a[i])), raw = [0, 1, 2].map((i) =>
      (frame.pads[12 + i] + frame.pads[21 + i]) * Math.cos(lean * DEG) + (frame.dirs[12 + i] + frame.dirs[21 + i]) * Math.sin(lean * DEG));
    const k = raw[0] * across[0] + raw[1] * across[1] + raw[2] * across[2];
    return graspCylinder({ center: a.map((v, i) => v + ((b[i] - v) / l) * w), axis: raw.map((v, i) => v - k * across[i]), radius: r, half: half / scale });
  };
  let cigar = spread();
  for (let n = 0; n < 12; n++) {
    const g1 = graspGap(frame, 1, cigar), g2 = graspGap(frame, 2, cigar);
    if (Math.abs(g1 - GRASP_CLEARANCE) + Math.abs(g2 - GRASP_CLEARANCE) < 2e-5) break;
    extra += GRASP_CLEARANCE - (g1 + g2) / 2;
    bias += (g2 - g1) / 2;
    cigar = spread();
  }
  return finish(joints, cigar, cigar.center, { wristPitch, wristYaw, grasp });
}
