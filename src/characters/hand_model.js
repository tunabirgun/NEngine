/**
 * NEngine Articulated Hand Model — Joints, Limits, Forward Kinematics & Legacy Mapping
 *
 * Twenty-one joint angles in radians, stored flat in `HAND_JOINTS` order:
 *   thumb   CMC flexion, CMC palmar abduction, MCP, IP
 *   fingers MCP flexion, MCP abduction, PIP, DIP (index, middle, ring, little)
 *   palm    transverse arch (fourth and fifth metacarpals)
 *
 * All geometry lives in one canonical right-hand frame that matches the figure hand
 * frame: wrist origin, +Z along the fingers, -Y out of the palm, +X toward the thumb.
 * Left hands mirror X. Lengths are metres at `RIG.height` and scale with the figure.
 *
 * Positive flexion closes the hand. Finger abduction is positive away from the middle
 * finger; for the middle finger itself it is positive toward the thumb.
 */

import { clamp, lerp, DEG } from '../core/math.js';

export const HAND_JOINT_COUNT = 21;
export const HAND_DIGITS = Object.freeze(['thumb', 'index', 'middle', 'ring', 'little']);

export const HAND_JOINTS = Object.freeze([
  'thumb.cmcFlex', 'thumb.cmcAbd', 'thumb.mcp', 'thumb.ip',
  ...['index', 'middle', 'ring', 'little'].flatMap((f) => [`${f}.mcp`, `${f}.abd`, `${f}.pip`, `${f}.dip`]),
  'palm.arch',
]);

const ARCH = 20;
/** Index of the first joint of finger `f` (0 = index ... 3 = little). */
export const fingerJoint = (f, k = 0) => 4 + f * 4 + k;

// Active flexion limits sit a little above the mean of healthy adults (B K et al. 2024:
// MCP 84-87, PIP 92-97, DIP 82-85 degrees). Extension, abduction and thumb limits are chosen.
const FINGER_ROM = [[-30, 95], [-20, 20], [-5, 113], [-8, 88]];
const romDeg = [
  [-35, 55], [-18, 48], [-22, 60], [-30, 82],
  ...[0, 1, 2, 3].flatMap((f) => (f === 3 ? [FINGER_ROM[0], [-18, 28], FINGER_ROM[2], FINGER_ROM[3]] : FINGER_ROM)),
  [0, 55],
];

/** Active range of motion per joint, radians, `[min, max]` in `HAND_JOINTS` order. */
export const HAND_JOINT_LIMITS = Object.freeze(romDeg.map(([a, b]) => Object.freeze([a * DEG, b * DEG])));

// Deg/s. `everyday` rounds the 99th percentile of daily manipulation computed from the
// recordings of Jarque-Bou et al. (2019). `gesture` uses the 99th percentile of conversational
// fingers and the 99.9th of the manipulating thumb and palm; `peak` the 99.9th of
// conversational fingers. Abduction, DIP and the `peak` thumb and palm rates are set in proportion.
const rate = (cmc, mcp1, ip1, mcp, abd, pip, dip, arch) =>
  Object.freeze([cmc, cmc, mcp1, ip1, ...[0, 1, 2, 3].flatMap(() => [mcp, abd, pip, dip]), arch].map((v) => v * DEG));

/** Joint speed limits in rad/s per tier, each in `HAND_JOINTS` order. */
export const HAND_RATE_LIMITS = Object.freeze({
  everyday: rate(100, 80, 180, 180, 100, 180, 180, 80),
  gesture: rate(165, 130, 290, 235, 140, 235, 235, 125),
  peak: rate(330, 260, 490, 490, 280, 490, 490, 250),
});

/** Distal flexion as a share of PIP flexion, mean over recorded closed hand postures. */
export const HAND_DIP_COUPLING = 0.66;

/**
 * Share of an active finger's motion that spreads to its neighbours. Rows are the moving
 * finger. Ordered by measured independence: index and little move most freely, the ring
 * finger least (Hager-Ross & Schieber 2000).
 */
export const HAND_ENSLAVING = Object.freeze([
  Object.freeze([1, 0.22, 0.09, 0.05]),
  Object.freeze([0.18, 1, 0.42, 0.16]),
  Object.freeze([0.08, 0.4, 1, 0.44]),
  Object.freeze([0.05, 0.14, 0.42, 1]),
]);

/**
 * Rest skeleton: MCP centres, ray fan and axial tilt, phalanx lengths and surface radii.
 * `width` and `depth` are half-sizes at the finger base, PIP, DIP and fingertip.
 */
const finger = (x, y, z, fan, tilt, lengths, width, depth) =>
  Object.freeze({ mcp: Object.freeze([x, y, z]), fan: fan * DEG, tilt: tilt * DEG, lengths: Object.freeze(lengths),
    width: Object.freeze(width), depth: Object.freeze(depth), length: lengths[0] + lengths[1] + lengths[2] });

export const HAND_SKELETON = Object.freeze({
  fingers: Object.freeze([
    finger(0.0268, 0.0004, 0.0800, 3.2, -1.5, [0.0366, 0.0208, 0.0186], [0.0092, 0.0086, 0.0075, 0.0060], [0.0090, 0.0082, 0.0070, 0.0054]),
    finger(0.0074, 0.0018, 0.0830, 0.6, 0, [0.0408, 0.0240, 0.0194], [0.0093, 0.0087, 0.0076, 0.0061], [0.0092, 0.0083, 0.0071, 0.0055]),
    finger(-0.0118, 0.0004, 0.0795, -2.4, 1.5, [0.0380, 0.0233, 0.0192], [0.0089, 0.0082, 0.0072, 0.0058], [0.0088, 0.0079, 0.0067, 0.0052]),
    finger(-0.0296, -0.0028, 0.0720, -6.6, 3.5, [0.0302, 0.0168, 0.0174], [0.0081, 0.0074, 0.0065, 0.0052], [0.0080, 0.0071, 0.0060, 0.0047]),
  ]),
  thumb: Object.freeze({
    cmc: Object.freeze([0.0185, -0.0062, 0.0125]),
    azimuth: 46 * DEG, elevation: 17 * DEG, roll: 74 * DEG,
    rollPerFlex: 0.95, rollPerAbd: 1.25,
    lengths: Object.freeze([0.0420, 0.0300, 0.0258]),
    width: Object.freeze([0.0138, 0.0106, 0.0100, 0.0078]),
    depth: Object.freeze([0.0132, 0.0099, 0.0090, 0.0069]),
    length: 0.0978,
  }),
  arch: Object.freeze({ y: -0.002, z: 0.016, share: Object.freeze([0, 0.03, 0.19, 0.36]) }),
});

// ── Joint vectors ────────────────────────────────────────────────────────────

/** Allocates a zeroed joint vector. */
export const createHandJoints = () => new Float64Array(HAND_JOINT_COUNT);

export function copyHandJoints(out, src) {
  if (src instanceof Float64Array) out.set(src);
  else for (let i = 0; i < HAND_JOINT_COUNT; i++) out[i] = src[i];
  return out;
}

/**
 * Clamps joints to their range of motion in place. Finger abduction narrows as the MCP
 * flexes, because the collateral ligaments tighten.
 */
export function clampHandJoints(joints) {
  for (let i = 0; i < HAND_JOINT_COUNT; i++) {
    joints[i] = clamp(joints[i], HAND_JOINT_LIMITS[i][0], HAND_JOINT_LIMITS[i][1]);
  }
  for (let f = 0; f < 4; f++) {
    const free = abductionFreedom(joints[fingerJoint(f)]);
    const k = fingerJoint(f, 1);
    joints[k] = clamp(joints[k], HAND_JOINT_LIMITS[k][0] * free, HAND_JOINT_LIMITS[k][1] * free);
  }
  return joints;
}

/** Remaining share of the abduction range at a given MCP flexion (1 open, 0.25 at 90 degrees). */
export function abductionFreedom(mcp) {
  return 1 - 0.75 * clamp(mcp / (90 * DEG));
}

/** Linear blend of two joint vectors, matching `lerp` bit for bit. */
export function blendHandJoints(a, b, w, out = createHandJoints()) {
  for (let i = 0; i < HAND_JOINT_COUNT; i++) out[i] = lerp(a[i], b[i], w);
  return out;
}

/**
 * Moves finger `f` by `delta` (radians on MCP, PIP, DIP) and lets its neighbours follow by
 * `HAND_ENSLAVING`. Adds into `out`, which already holds the starting joints.
 */
export function addFingerMotion(out, f, dMcp, dPip, dDip, enslave = 1) {
  const row = HAND_ENSLAVING[f];
  for (let g = 0; g < 4; g++) {
    const k = g === f ? 1 : row[g] * enslave;
    out[fingerJoint(g)] += dMcp * k;
    out[fingerJoint(g, 2)] += dPip * k;
    out[fingerJoint(g, 3)] += dDip * k;
  }
  return out;
}

// ── Pose construction ────────────────────────────────────────────────────────

const rad = (v) => (v || 0) * DEG;

/**
 * Builds a frozen hand shape from joint angles in degrees.
 *
 * `thumb: [cmcFlex, cmcAbd, mcp, ip]`; each finger `[mcp, pip, dip?, abd?]`, where a missing
 * `dip` follows the PIP by `HAND_DIP_COUPLING`. `contact` is the point of the articulated
 * hand that lands on the pose target. The mitt fields are filled in as well, so the same
 * shape also drives a mitt figure.
 */
export function createHandPose({
  thumb = [0, 0, 0, 0], index, middle, ring, little, arch = 0,
  contact = [0, -0.0135, 0.066], wristPitch = 0, wristYaw = 0, grasp = null,
}) {
  const joints = createHandJoints();
  for (let i = 0; i < 4; i++) joints[i] = rad(thumb[i]);
  [index, middle, ring, little].forEach((spec, f) => {
    const [mcp = 0, pip = 0, dip = null, abd = 0] = spec || [];
    joints[fingerJoint(f)] = rad(mcp);
    joints[fingerJoint(f, 1)] = rad(abd);
    joints[fingerJoint(f, 2)] = rad(pip);
    joints[fingerJoint(f, 3)] = dip == null ? Math.max(0, rad(pip)) * HAND_DIP_COUPLING : rad(dip);
  });
  joints[ARCH] = rad(arch);
  return handShapeFromJoints(joints, contact, { wristPitch, wristYaw, grasp });
}

/** Wraps a joint vector as a frozen hand shape usable in `pose.hands[i].shape`. */
export function handShapeFromJoints(source, contact, { wristPitch = 0, wristYaw = 0, grasp = null } = {}) {
  const joints = clampHandJoints(copyHandJoints(createHandJoints(), source));
  let flex = 0;
  for (let f = 0; f < 4; f++) flex += joints[fingerJoint(f)] + joints[fingerJoint(f, 2)];
  const mitt = grasp || [0, contact[1] * 0.9, clamp(contact[2] * 0.82, 0.05, 0.1)];
  return Object.freeze({
    curl: clamp(flex * 0.1125, 0.02, 1.52),
    cup: clamp(0.1 + joints[ARCH] * 0.6, 0.05, 0.55),
    thumbAbduct: clamp(0.3 + joints[1] * 0.5 - joints[0] * 0.25, 0.05, 0.6),
    thumbOppose: clamp(0.15 + joints[0] * 1.1 + joints[1] * 0.3, 0.05, 1.15),
    wristPitch,
    wristYaw,
    grasp: Object.freeze([mitt[0], mitt[1], mitt[2]]),
    joints: Object.freeze(Array.from(joints)),
    contact: Object.freeze([contact[0], contact[1], contact[2]]),
  });
}

// ── Forward kinematics ───────────────────────────────────────────────────────

const S = HAND_SKELETON;
// The per-frame solvers read typed copies of the skeleton, so no value is boxed on the way.
const LENGTHS = [S.thumb, ...S.fingers].map((d) => Float64Array.from(d.lengths));
const ROOTS = [S.thumb.cmc, ...S.fingers.map((d) => d.mcp)].map((p) => Float64Array.from(p));
const SHARE = Float64Array.from(S.arch.share);
const RAY = S.fingers.map(({ fan, tilt }) => {
  // Columns: flexion axis x', dorsal y', distal z'. Fan about Y, then tilt about the ray.
  const cf = Math.cos(fan), sf = Math.sin(fan), ct = Math.cos(tilt), st = Math.sin(tilt);
  return Float64Array.of(cf * ct, st, -sf * ct, -cf * st, ct, sf * st, sf, 0, cf);
});

/** Rest orientation of finger `f` as nine column-major numbers. */
export const fingerRay = (f) => RAY[f];

/** Abduction sign that moves finger `f` away from the middle finger, about the dorsal axis. */
export const ABDUCTION_SIGN = Object.freeze([1, 1, -1, -1]);

/** Columns `[x', y', z']` of the thumb metacarpal frame for given CMC angles. */
export function thumbFrame(flex, abd, out) {
  const T = S.thumb;
  const az = T.azimuth - flex;
  const el = T.elevation + abd;
  const roll = T.roll + T.rollPerFlex * flex + T.rollPerAbd * abd;
  const ce = Math.cos(el), se = Math.sin(el), sa = Math.sin(az), ca = Math.cos(az);
  const zx = sa * ce, zy = -se, zz = ca * ce;
  // Dorsal reference: +Y with its component along the bone removed; ce never reaches zero.
  const rx = (se * zx) / ce, ry = (1 + se * zy) / ce, rz = (se * zz) / ce;
  const qx = ry * zz - rz * zy, qy = rz * zx - rx * zz, qz = rx * zy - ry * zx;
  const cr = Math.cos(roll), sr = Math.sin(roll);
  out[3] = cr * rx + sr * qx; out[4] = cr * ry + sr * qy; out[5] = cr * rz + sr * qz;
  out[0] = cr * qx - sr * rx; out[1] = cr * qy - sr * ry; out[2] = cr * qz - sr * rz;
  out[6] = zx; out[7] = zy; out[8] = zz;
  return out;
}

const _tf = new Float64Array(9);

/** Joint positions and segment directions of one hand, reusable across calls. */
export function createHandFrame() {
  return {
    /** Five digits x four points (base joint, second, third, fingertip) x xyz. */
    points: new Float64Array(60),
    /** Five digits x three segment directions x xyz. */
    dirs: new Float64Array(45),
    /** Five digits x three palmar pad normals x xyz. */
    pads: new Float64Array(45),
  };
}

function planarChain(frame, d, origin, R, L, t1, t2, t3) {
  let y = 0, z = 0, a = 0;
  const P = frame.points, D = frame.dirs, N = frame.pads;
  P[d * 12] = origin[0]; P[d * 12 + 1] = origin[1]; P[d * 12 + 2] = origin[2];
  for (let k = 0; k < 3; k++) {
    a += k === 0 ? t1 : k === 1 ? t2 : t3;
    const s = Math.sin(a), c = Math.cos(a);
    y -= s * L[k]; z += c * L[k];
    const p = d * 12 + (k + 1) * 3, q = (d * 3 + k) * 3;
    for (let i = 0; i < 3; i++) {
      P[p + i] = origin[i] + R[3 + i] * y + R[6 + i] * z;
      D[q + i] = R[6 + i] * c - R[3 + i] * s;
      N[q + i] = -R[3 + i] * c - R[6 + i] * s;
    }
  }
}

const _o = new Float64Array(3);
const _R = new Float64Array(9);

/** MCP position and flexion-plane frame of finger `f`, including palm arch and abduction. */
export function fingerBase(f, joints, origin, R) {
  const M = ROOTS[f + 1], A = S.arch, Q = RAY[f];
  const phi = ABDUCTION_SIGN[f] * joints[fingerJoint(f, 1)];
  const cp = Math.cos(phi), sp = Math.sin(phi);
  for (let i = 0; i < 3; i++) {
    R[i] = Q[i] * cp - Q[6 + i] * sp;
    R[3 + i] = Q[3 + i];
    R[6 + i] = Q[i] * sp + Q[6 + i] * cp;
  }
  origin[0] = M[0]; origin[1] = M[1]; origin[2] = M[2];
  const a = joints[ARCH] * SHARE[f];
  if (a !== 0) {
    const c = Math.cos(a), s = Math.sin(a);
    const dy = origin[1] - A.y, dz = origin[2] - A.z;
    origin[1] = A.y + dy * c - dz * s;
    origin[2] = A.z + dy * s + dz * c;
    for (let k = 0; k < 9; k += 3) {
      const y = R[k + 1], z = R[k + 2];
      R[k + 1] = y * c - z * s;
      R[k + 2] = y * s + z * c;
    }
  }
}

/** Forward kinematics of one digit (0 thumb ... 4 little) in the canonical right hand. */
export function solveDigitFrame(joints, digit, frame) {
  if (digit === 0) {
    thumbFrame(joints[0], joints[1], _tf);
    planarChain(frame, 0, ROOTS[0], _tf, LENGTHS[0], 0, joints[2], joints[3]);
    return frame;
  }
  const f = digit - 1, k = fingerJoint(f);
  fingerBase(f, joints, _o, _R);
  planarChain(frame, digit, _o, _R, LENGTHS[digit], joints[k], joints[k + 2], joints[k + 3]);
  return frame;
}

/** Canonical right-hand forward kinematics. */
export function solveHandFrame(joints, frame = createHandFrame()) {
  for (let d = 0; d < 5; d++) solveDigitFrame(joints, d, frame);
  return frame;
}

/** Half-width (`width`) or half-depth (`depth`) of a digit at distance `s` along segment `k`. */
export function digitRadius(digit, k, u, axis = 'depth') {
  const table = (digit === 0 ? S.thumb : S.fingers[digit - 1])[axis];
  return lerp(table[k], table[k + 1], clamp(u));
}

const PAD_BACK = 0.36;

/** Pad centre of a digit: on the palmar surface, a little behind the fingertip. */
export function fingertipPad(frame, digit, out) {
  const tip = digit * 12 + 9, dir = (digit * 3 + 2) * 3;
  const L = (digit === 0 ? S.thumb : S.fingers[digit - 1]).lengths[2];
  const r = digitRadius(digit, 2, 1 - PAD_BACK);
  for (let i = 0; i < 3; i++) {
    out[i] = frame.points[tip + i] - frame.dirs[dir + i] * L * PAD_BACK + frame.pads[dir + i] * r;
  }
  return out;
}

// ── Collision geometry ───────────────────────────────────────────────────────

/** Smooth minimum of two distances over a blend width `k`. */
export const smoothMin = (a, b, k) => {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
};

/** Signed distance from (x, y, z) to a cone with round ends, `[ax, ay, az, ra, bx, by, bz, rb]`. */
export function roundCone(x, y, z, c) {
  const bx = c[4] - c[0], by = c[5] - c[1], bz = c[6] - c[2];
  const px = x - c[0], py = y - c[1], pz = z - c[2];
  const u = clamp((px * bx + py * by + pz * bz) / (bx * bx + by * by + bz * bz));
  return Math.hypot(px - bx * u, py - by * u, pz - bz * u) - lerp(c[3], c[7], u);
}

const palmCone = (...v) => Object.freeze(v);
/** Round cones whose smooth union is the palm: four rays, distal pad, little-finger and thumb side. */
export const HAND_PALM_CONES = Object.freeze([
  palmCone(0.0085, -0.0005, -0.03, 0.0150, ...S.fingers[0].mcp, 0.0104),
  palmCone(0.0030, 0.0005, -0.03, 0.0156, ...S.fingers[1].mcp, 0.0108),
  palmCone(-0.0040, 0.0002, -0.03, 0.0150, ...S.fingers[2].mcp, 0.0101),
  palmCone(-0.0115, -0.0010, -0.03, 0.0138, ...S.fingers[3].mcp, 0.0090),
  palmCone(0.0240, -0.0052, 0.0690, 0.0076, -0.0245, -0.0070, 0.0600, 0.0072),
  palmCone(-0.0165, -0.0062, 0.0060, 0.0120, -0.0262, -0.0058, 0.0480, 0.0076),
  palmCone(0.0125, -0.0062, 0.0050, 0.0124, 0.0245, -0.0088, 0.0190, 0.0120),
]);

/** Signed distance to the resting palm surface, without fingers. */
export function palmDistance(x, y, z) {
  let d = roundCone(x, y, z, HAND_PALM_CONES[0]);
  for (let n = 1; n < HAND_PALM_CONES.length; n++) d = smoothMin(d, roundCone(x, y, z, HAND_PALM_CONES[n]), 0.014);
  return d;
}

/** Signed distance to the palm of a posed hand: the arch is undone before the lookup. */
export function posedPalmDistance(x, y, z, joints) {
  const bend = joints[ARCH], A = S.arch;
  if (bend === 0) return palmDistance(x, y, z);
  const F = S.fingers;
  let share = A.share[3];
  for (let f = 0; f < 3; f++) {
    if (x < F[f + 1].mcp[0]) continue;
    share = lerp(A.share[f + 1], A.share[f], clamp((x - F[f + 1].mcp[0]) / (F[f].mcp[0] - F[f + 1].mcp[0])));
    break;
  }
  const a = -bend * share, c = Math.cos(a), s = Math.sin(a), dy = y - A.y, dz = z - A.z;
  return palmDistance(x, A.y + dy * c - dz * s, A.z + dy * s + dz * c);
}

// Spheres inscribed in each digit: segment index, position along it, palmar and lateral radius.
const inscribed = (T, d) => {
  const out = [];
  const place = (k, u) => {
    const q = k === 2 ? Math.max(0, (u - 0.5) / 0.5) : 0, dome = Math.sqrt(1 - q ** 2.2);
    out.push(k, u, lerp(T.depth[k], T.depth[k + 1], u) * dome, lerp(T.width[k], T.width[k + 1], u) * dome);
  };
  for (const u of d === 0 ? [0.55, 0.7, 0.85] : [0.1, 0.25, 0.4, 0.55, 0.7, 0.85]) place(0, u);
  for (const u of [0, 0.2, 0.4, 0.6, 0.8]) place(1, u);
  for (const u of [0, 0.2, 0.4, 0.6, 0.75]) place(2, u);
  return Object.freeze(out);
};

/** Inscribed spheres per digit as `[segment, u, palmar radius, lateral radius]` runs. */
export const HAND_SPHERES = Object.freeze([S.thumb, ...S.fingers].map(inscribed));

/** Centre of the sphere stored at offset `i` of `HAND_SPHERES[digit]`. */
export function spherePoint(frame, digit, i, out) {
  const run = HAND_SPHERES[digit], p = (digit * 4 + run[i]) * 3, u = run[i + 1], P = frame.points;
  for (let a = 0; a < 3; a++) out[a] = P[p + a] + (P[p + 3 + a] - P[p + a]) * u;
  return out;
}

const _sa = [0, 0, 0], _sb = [0, 0, 0];

/**
 * Smallest gap between two digits; negative values are overlap depth in metres. The web
 * region of neighbouring fingers is shared skin and is left out.
 */
export function digitGap(frame, a, b) {
  const A = HAND_SPHERES[a], B = HAND_SPHERES[b], shared = a > 0 && b > 0 && Math.abs(a - b) === 1;
  let gap = Infinity;
  for (let i = 0; i < A.length; i += 4) {
    if (shared && A[i] === 0 && A[i + 1] < 0.5) continue;
    spherePoint(frame, a, i, _sa);
    for (let j = 0; j < B.length; j += 4) {
      if (shared && B[j] === 0 && B[j + 1] < 0.5) continue;
      spherePoint(frame, b, j, _sb);
      const d = Math.hypot(_sa[0] - _sb[0], _sa[1] - _sb[1], _sa[2] - _sb[2]) - A[i + 2] - B[j + 2];
      if (d < gap) gap = d;
    }
  }
  return gap;
}

/** Smallest gap between the outer two segments of a digit and the palm; negative is overlap. */
export function palmGap(frame, digit, joints) {
  const A = HAND_SPHERES[digit];
  let gap = Infinity;
  for (let i = 0; i < A.length; i += 4) {
    if (A[i] === 0 || (digit === 0 && A[i] === 1 && A[i + 1] < 0.5)) continue;
    spherePoint(frame, digit, i, _sa);
    const d = posedPalmDistance(_sa[0], _sa[1], _sa[2], joints) - A[i + 2];
    if (d < gap) gap = d;
  }
  return gap;
}

// ── Legacy mitt parameters ───────────────────────────────────────────────────

const LEGACY_SCALE = [1.45, 0.55, 0.6, 1.1, 0.045, 0.02];
const LEGACY = [];

const legacyKey = (s, out) => {
  out[0] = s.curl / LEGACY_SCALE[0];
  out[1] = (0.5 * s.cup) / LEGACY_SCALE[1];
  out[2] = (0.7 * s.thumbAbduct) / LEGACY_SCALE[2];
  out[3] = s.thumbOppose / LEGACY_SCALE[3];
  out[4] = (0.8 * s.grasp[2]) / LEGACY_SCALE[4];
  out[5] = (0.4 * s.grasp[1]) / LEGACY_SCALE[5];
  return out;
};

/** Registers articulated equivalents for mitt shapes; called once by the pose library. */
export function defineLegacyAnchors(entries) {
  if (LEGACY.length) throw new Error('defineLegacyAnchors: anchors are already defined');
  for (const [shape, pose] of entries) {
    LEGACY.push(Object.freeze({ key: Object.freeze(legacyKey(shape, [0, 0, 0, 0, 0, 0])), joints: pose.joints, contact: pose.contact }));
  }
}

const _key = new Float64Array(6);

/**
 * Converts any mitt shape (`curl`, `cup`, `thumbAbduct`, `thumbOppose`, `grasp`) into joints
 * and a contact point. Known presets convert exactly; other parameter sets interpolate
 * smoothly between them, so controllers written for the mitt keep their timing.
 */
export function legacyHandJoints(shape, joints, contact) {
  legacyKey(shape, _key);
  let total = 0;
  joints.fill(0);
  contact[0] = contact[1] = contact[2] = 0;
  for (let n = 0; n < LEGACY.length; n++) {
    const e = LEGACY[n];
    let d2 = 0;
    for (let i = 0; i < 6; i++) d2 += (_key[i] - e.key[i]) ** 2;
    if (d2 < 1e-18) {
      copyHandJoints(joints, e.joints);
      contact[0] = e.contact[0]; contact[1] = e.contact[1]; contact[2] = e.contact[2];
      return joints;
    }
    const w = 1 / d2;
    total += w;
    for (let i = 0; i < HAND_JOINT_COUNT; i++) joints[i] += w * e.joints[i];
    for (let i = 0; i < 3; i++) contact[i] += w * e.contact[i];
  }
  for (let i = 0; i < HAND_JOINT_COUNT; i++) joints[i] /= total;
  for (let i = 0; i < 3; i++) contact[i] /= total;
  return joints;
}

/** Writes the joints and contact point of any hand shape, articulated or legacy. */
export function readHandShape(shape, joints, contact) {
  if (!shape.joints) return legacyHandJoints(shape, joints, contact);
  copyHandJoints(joints, shape.joints);
  const c = shape.contact || shape.grasp;
  contact[0] = c[0]; contact[1] = c[1]; contact[2] = c[2];
  return joints;
}

/** Mutable shape buffer for allocation-free sampling into `pose.hands[i].shape`. */
export function createHandShapeBuffer() {
  return {
    curl: 0, cup: 0, thumbAbduct: 0, thumbOppose: 0, wristPitch: 0, wristYaw: 0,
    grasp: [0, 0, 0], joints: createHandJoints(), contact: [0, 0, 0],
  };
}

const _ja = createHandJoints(), _jb = createHandJoints();
const _ca = [0, 0, 0], _cb = [0, 0, 0];

/** Blends two shapes of which at least one is articulated, writing into `out`. */
export function blendArticulatedShape(a, b, w, out = createHandShapeBuffer()) {
  readHandShape(a, _ja, _ca);
  readHandShape(b, _jb, _cb);
  // Written out rather than looped over keys: this runs per hand and frame.
  out.curl = a.curl + (b.curl - a.curl) * w;
  out.cup = a.cup + (b.cup - a.cup) * w;
  out.thumbAbduct = a.thumbAbduct + (b.thumbAbduct - a.thumbAbduct) * w;
  out.thumbOppose = a.thumbOppose + (b.thumbOppose - a.thumbOppose) * w;
  out.wristPitch = a.wristPitch + (b.wristPitch - a.wristPitch) * w;
  out.wristYaw = a.wristYaw + (b.wristYaw - a.wristYaw) * w;
  const ga = a.grasp, gb = b.grasp, go = out.grasp, co = out.contact, jo = out.joints;
  for (let i = 0; i < 3; i++) {
    go[i] = ga[i] + (gb[i] - ga[i]) * w;
    co[i] = _ca[i] + (_cb[i] - _ca[i]) * w;
  }
  for (let i = 0; i < HAND_JOINT_COUNT; i++) jo[i] = _ja[i] + (_jb[i] - _ja[i]) * w;
  return out;
}

/** Copies `src` into the shape buffer `out`. */
export function copyHandShape(out, src) {
  readHandShape(src, out.joints, out.contact);
  out.curl = src.curl;
  out.cup = src.cup;
  out.thumbAbduct = src.thumbAbduct;
  out.thumbOppose = src.thumbOppose;
  out.wristPitch = src.wristPitch;
  out.wristYaw = src.wristYaw;
  for (let i = 0; i < 3; i++) out.grasp[i] = src.grasp[i];
  return out;
}
