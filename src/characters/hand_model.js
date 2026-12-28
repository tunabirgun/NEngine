/**
 * NEngine Articulated Hand Model — Joints, Limits, Form, Forward Kinematics & Blending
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
 *
 * Functions whose name ends in `To` are per-frame kernels: they read and write typed arrays
 * and return nothing, because a returned number would be boxed on the heap.
 */

import { clamp, lerp, DEG } from '../core/math.js';
import { MOTION_LIMITS, MOTION_TIERS } from '../kinematics/biomech.js';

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
// MCP 84-87, PIP 92-97, DIP 82-85 degrees). Extension, abduction and thumb limits are assumed.
const FINGER_ROM = [[-30, 95], [-20, 20], [-5, 113], [-8, 88]];
const romDeg = [
  [-35, 62], [-18, 48], [-22, 60], [-30, 82],
  ...[0, 1, 2, 3].flatMap((f) => (f === 3 ? [FINGER_ROM[0], [-18, 28], FINGER_ROM[2], FINGER_ROM[3]] : FINGER_ROM)),
  [0, 55],
];

/** Active range of motion per joint, radians, `[min, max]` in `HAND_JOINTS` order. */
export const HAND_JOINT_LIMITS = Object.freeze(romDeg.map(([a, b]) => Object.freeze([a * DEG, b * DEG])));
const ROM_MIN = Float64Array.from(HAND_JOINT_LIMITS, (r) => r[0]);
const ROM_MAX = Float64Array.from(HAND_JOINT_LIMITS, (r) => r[1]);

/** Motion-envelope channel that limits each joint, in `HAND_JOINTS` order. */
export const HAND_RATE_CHANNELS = Object.freeze([
  'thumbBaseRate', 'thumbBaseRate', 'thumbMcpRate', 'fingerJointRate',
  ...Array(16).fill('fingerJointRate'),
  'palmArchRate',
]);

/** Joint speed limits in rad/s per motion tier, read from `MOTION_LIMITS`. */
export const HAND_RATE_LIMITS = Object.freeze(Object.fromEntries(MOTION_TIERS.map((tier) =>
  [tier, Object.freeze(HAND_RATE_CHANNELS.map((name) => MOTION_LIMITS[name][tier] * DEG))])));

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

// ── Skeleton ─────────────────────────────────────────────────────────────────

// Distances between joint centres: the proximal segment equals the rest of the finger, and
// middle to distal is 1.3, or 1.0 in the little finger (Hamilton & Dunsmuir 2002).
const segments = (total, ratio) => Object.freeze([total / 2, (total / 2) * (ratio / (1 + ratio)), total / 2 / (1 + ratio)]);

// Mean girth at the widest joint, as a radius: circumferences of 147 men from a hand survey
// (Spahr et al. 2009: thumb 72, fingers 69, 71, 67 and 59 mm at a hand length of 190 mm),
// scaled to the length of this hand.
export const HAND_LENGTH = 0.1712; // wrist crease to middle fingertip; classic rig length
export const NATURAL_HAND_LENGTH = 0.190; // ANSUR II adult mean hand length at RIG.height
export const NATURAL_HAND_SCALE = NATURAL_HAND_LENGTH / HAND_LENGTH;
const survey = (circumference) => ((circumference / (2 * Math.PI)) * HAND_LENGTH) / 190;

// Along a finger the section eases from the knuckle to the tip; the shares are assumed.
const finger = (x, y, z, fan, tilt, total, ratio, circumference) => Object.freeze({
  mcp: Object.freeze([x, y, z]), fan: fan * DEG, tilt: tilt * DEG, lengths: segments(total, ratio), girth: survey(circumference), length: total,
});

/**
 * Rest skeleton at girth 1. The index is 0.915 of the ring finger (Robertson et al. 2008);
 * ring and little are 0.938 and 0.753 of the middle finger (Spahr et al. 2009). Knuckle
 * positions, fan, tilt and the thumb frame are assumed.
 */
export const HAND_SKELETON = Object.freeze({
  fingers: Object.freeze([
    finger(0.0292, 0.0004, 0.0815, 3.2, -1.5, 0.0723, 1.3, 69),
    finger(0.0078, 0.0018, 0.0830, 0.6, 0, 0.0842, 1.3, 71),
    finger(-0.0133, 0.0004, 0.0778, -2.4, 1.5, 0.0790, 1.3, 67),
    finger(-0.0327, -0.0028, 0.0700, -6.6, 3.5, 0.0634, 1.0, 59),
  ]),
  thumb: Object.freeze({
    cmc: Object.freeze([0.0190, -0.0062, 0.0125]),
    azimuth: 46 * DEG, elevation: 17 * DEG, roll: 90 * DEG,
    rollPerFlex: 0.4, rollPerAbd: 0.5,
    lengths: Object.freeze([0.0420, 0.0302, 0.0256]), girth: survey(72), length: 0.0978,
  }),
  arch: Object.freeze({ y: -0.002, z: 0.016, share: Object.freeze([0, 0.03, 0.19, 0.36]) }),
});
const S = HAND_SKELETON;
const T = S.thumb;
const ARCH_SHARE = Float64Array.from(S.arch.share);

const FINGER_PROFILE = [1.02, 1, 0.90, 0.79]; // base, PIP, DIP, fingertip, times the girth
const THUMB_PROFILE = [1.33, 1.06, 1, 0.86]; // base, MCP, IP, fingertip
const FLATTEN = 0.03; // the section is a little wider than deep

// Round cones whose smooth union is the palm: four rays, distal pad, little-finger and thumb side.
const PALM = [
  [0.0085, -0.0005, -0.03, 0.0150, 0, 0.0113],
  [0.0030, 0.0005, -0.03, 0.0156, 1, 0.0117],
  [-0.0040, 0.0002, -0.03, 0.0150, 2, 0.0110],
  [-0.0115, -0.0010, -0.03, 0.0138, 3, 0.0099],
  [0.0262, -0.0052, 0.0700, 0.0080, -0.0272, -0.0070, 0.0585, 0.0074],
  [-0.0165, -0.0062, 0.0060, 0.0120, -0.0285, -0.0058, 0.0470, 0.0078],
  [0.0125, -0.0062, 0.0050, 0.0124, 0.0252, -0.0088, 0.0190, 0.0122],
];

const RAY = S.fingers.map(({ fan, tilt }) => {
  // Columns: flexion axis x', dorsal y', distal z'. Fan about Y, then tilt about the ray.
  const cf = Math.cos(fan), sf = Math.sin(fan), ct = Math.cos(tilt), st = Math.sin(tilt);
  return Float64Array.of(cf * ct, st, -sf * ct, -cf * st, ct, sf * st, sf, 0, cf);
});

/** Rest orientation of finger `f` as nine column-major numbers. */
export const fingerRay = (f) => RAY[f];

/** Abduction sign that moves finger `f` away from the middle finger, about the dorsal axis. */
export const ABDUCTION_SIGN = Object.freeze([1, 1, -1, -1]);

// ── Form: girth and taper ────────────────────────────────────────────────────

const FORMS = new Map();
const BALLS = 16; // inscribed spheres per digit, four numbers each
const BALL_AT = [[0, 0.1], [0, 0.25], [0, 0.4], [0, 0.55], [0, 0.7], [0, 0.85], [1, 0], [1, 0.2], [1, 0.4], [1, 0.6], [1, 0.8], [2, 0], [2, 0.2], [2, 0.4], [2, 0.6], [2, 1]];

/** Share of the fingertip radius left at `q` (0..1) of the rounded tip. */
export const tipShare = (q) => Math.sqrt(Math.max(0, 1 - q ** 2.3));

function buildForm(girth, taper, scale = 1) {
  const spread = 1 + 0.92 * (girth - 1), deep = 1 + 0.7 * (girth - 1), pivot = S.fingers[1].mcp[0];
  const across = (x) => pivot + (x - pivot) * spread;
  const roots = new Float64Array(15), lengths = new Float64Array(15), width = new Float64Array(20), depth = new Float64Array(20);
  const dome = new Float64Array(5), balls = new Float64Array(5 * BALLS * 4), from = new Int32Array(5);
  [T, ...S.fingers].forEach((D, d) => {
    const root = d === 0 ? T.cmc : [across(D.mcp[0]), D.mcp[1], D.mcp[2]], shares = d === 0 ? THUMB_PROFILE : FINGER_PROFILE;
    for (let i = 0; i < 3; i++) { roots[d * 3 + i] = root[i]; lengths[d * 3 + i] = D.lengths[i]; }
    for (let k = 0; k < 4; k++) {
      // Taper acts beyond the widest joint; the base follows the girth.
      const widest = d === 0 ? 2 : 1, share = k > widest ? 1 - (1 - shares[k]) * taper : shares[k], r = D.girth * share * girth;
      width[d * 4 + k] = r * (1 + FLATTEN);
      depth[d * 4 + k] = r * (1 - FLATTEN);
    }
    dome[d] = Math.min(1.5 * depth[d * 4 + 3], 0.66 * D.lengths[2]);
    // The last sphere sits inside the rounded tip; the thumb leaves out its thenar part.
    BALL_AT.forEach(([seg, u], n) => {
      const at = seg === 2 ? u * (1 - (0.98 * depth[d * 4 + 3]) / D.lengths[2]) : u, o = (d * BALLS + n) * 4;
      balls[o] = seg; balls[o + 1] = at;
      const into = seg === 2 ? Math.max(0, 1 - ((1 - at) * D.lengths[2]) / dome[d]) : 0, round = tipShare(into);
      balls[o + 2] = lerp(depth[d * 4 + seg], depth[d * 4 + seg + 1], at) * round;
      balls[o + 3] = lerp(width[d * 4 + seg], width[d * 4 + seg + 1], at) * round;
    });
    from[d] = d === 0 ? 3 : 0;
  });
  const palm = new Float64Array(PALM.length * 8);
  PALM.forEach((c, n) => {
    const f = n < 4 ? S.fingers[c[4]].mcp : null, o = n * 8;
    const v = f ? [c[0], c[1], c[2], c[3] * deep, across(f[0]), f[1], f[2], c[5] * girth] : [across(c[0]), c[1], c[2], c[3] * deep, across(c[4]), c[5], c[6], c[7] * deep];
    if (n === 6) { v[0] = c[0]; v[4] = c[4]; }
    palm.set(v, o);
  });
  const key = scale === 1 ? `${girth.toFixed(2)}|${taper.toFixed(2)}` : `${girth.toFixed(2)}|${taper.toFixed(2)}|${scale.toFixed(3)}`;
  return { girth, taper, scale, handLength: HAND_LENGTH * scale, key, roots, lengths, width, depth, dome, balls, from, palm };
}

/**
 * Shape of the digits: `girth` scales every finger radius and spreads the knuckles to match,
 * `taper` is 1 for the natural fingertip, 0 for none and above 1 for slimmer tips, and `scale`
 * scales the whole hand uniformly (1 for classic `HAND_LENGTH`, `NATURAL_HAND_SCALE` for 0.190 m).
 * Forms are shared and rounded to 0.02, so figures of like build use one mesh.
 */
export function handForm({ girth = 1, taper = 1, scale = 1 } = {}) {
  if (!(girth >= 0.7 && girth <= 1.35)) throw new RangeError('handForm: girth must lie between 0.7 and 1.35');
  if (!(taper >= 0 && taper <= 1.6)) throw new RangeError('handForm: taper must lie between 0 and 1.6');
  if (!(scale >= 0.8 && scale <= 1.35)) throw new RangeError('handForm: scale must lie between 0.8 and 1.35');
  const g = Math.round(girth * 50) / 50, t = Math.round(taper * 50) / 50;
  const s = Math.abs(scale - 1) < 1e-4 ? 1 : Math.round(scale * 1000) / 1000;
  const key = s === 1 ? `${g.toFixed(2)}|${t.toFixed(2)}` : `${g.toFixed(2)}|${t.toFixed(2)}|${s.toFixed(3)}`;
  let form = FORMS.get(key);
  if (!form) {
    form = Object.freeze(buildForm(g, t, s));
    FORMS.set(key, form);
  }
  return form;
}

/** Default form, matching a figure of `build` 1. */
export const HAND_FORM = handForm();

/** Girth that suits a figure's `build`: fingers thicken more slowly than the torso widens. */
export const girthOfBuild = (build = 1) => clamp(1 + 0.6 * (build - 1), 0.85, 1.25);

// ── Joint vectors ────────────────────────────────────────────────────────────

/** Allocates a zeroed joint vector. */
export const createHandJoints = () => new Float64Array(HAND_JOINT_COUNT);

export function copyHandJoints(out, src) {
  if (src instanceof Float64Array) out.set(src);
  else for (let i = 0; i < HAND_JOINT_COUNT; i++) out[i] = src[i];
  return out;
}

/** Remaining share of the abduction range at a given MCP flexion (1 open, 0.25 at 90 degrees). */
export function abductionFreedom(mcp) {
  return 1 - 0.75 * clamp(mcp / (90 * DEG));
}

/**
 * Clamps joints to their range of motion in place. Finger abduction narrows as the MCP
 * flexes, because the collateral ligaments tighten.
 */
export function clampHandJoints(joints) {
  for (let i = 0; i < HAND_JOINT_COUNT; i++) {
    const v = joints[i], lo = ROM_MIN[i], hi = ROM_MAX[i];
    if (v < lo) joints[i] = lo; else if (v > hi) joints[i] = hi;
  }
  for (let k = 5; k < 20; k += 4) {
    const bent = joints[k - 1] / (90 * DEG), free = 1 - 0.75 * (bent < 0 ? 0 : bent > 1 ? 1 : bent);
    const v = joints[k], lo = ROM_MIN[k] * free, hi = ROM_MAX[k] * free;
    if (v < lo) joints[k] = lo; else if (v > hi) joints[k] = hi;
  }
  return joints;
}

/** Straight blend of two joint vectors that ignores collisions; `blendArticulatedShape` avoids them. */
export function blendHandJoints(a, b, w, out = createHandJoints()) {
  for (let i = 0; i < HAND_JOINT_COUNT; i++) out[i] = a[i] + (b[i] - a[i]) * w;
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

/** Writes the mitt fields that go with a shape's joints and contact point. */
export function writeMittFields(out) {
  const q = out.joints, c = out.contact, g = out.grasp;
  let flex = 0;
  for (let k = 4; k < 20; k += 4) flex += q[k] + q[k + 2];
  out.curl = Math.max(0.02, Math.min(1.52, flex * 0.1125));
  out.cup = Math.max(0.05, Math.min(0.55, 0.1 + q[ARCH] * 0.6));
  out.thumbAbduct = Math.max(0.05, Math.min(0.6, 0.3 + q[1] * 0.5 - q[0] * 0.25));
  out.thumbOppose = Math.max(0.05, Math.min(1.15, 0.15 + q[0] * 1.1 + q[1] * 0.3));
  g[0] = 0;
  g[1] = c[1] * 0.9;
  g[2] = Math.max(0.05, Math.min(0.1, c[2] * 0.82));
}

/** Wraps a joint vector as a frozen hand shape usable in `pose.hands[i].shape`. */
export function handShapeFromJoints(source, contact, { wristPitch = 0, wristYaw = 0, grasp = null } = {}) {
  const s = createHandShapeBuffer();
  clampHandJoints(copyHandJoints(s.joints, source));
  for (let i = 0; i < 3; i++) s.contact[i] = contact[i];
  writeMittFields(s);
  s.wristPitch = wristPitch;
  s.wristYaw = wristYaw;
  return freezeHandShape(s, grasp);
}

/** Frozen copy of a shape buffer. */
export function freezeHandShape(s, grasp = null) {
  const g = grasp || s.grasp;
  return Object.freeze({
    ...(s.fingertip ? { fingertip: s.fingertip } : null),
    curl: s.curl, cup: s.cup, thumbAbduct: s.thumbAbduct, thumbOppose: s.thumbOppose, wristPitch: s.wristPitch, wristYaw: s.wristYaw,
    grasp: Object.freeze([g[0], g[1], g[2]]),
    joints: Object.freeze(Array.from(s.joints)),
    contact: Object.freeze([s.contact[0], s.contact[1], s.contact[2]]),
  });
}

// ── Forward kinematics ───────────────────────────────────────────────────────

const AZ = T.azimuth, EL = T.elevation, ROLL = T.roll, ROLL_FLEX = T.rollPerFlex, ROLL_ABD = T.rollPerAbd;

/** Columns `[x', y', z']` of the thumb metacarpal frame for the CMC angles in `joints[0..1]`. */
export function thumbFrameTo(joints, out) {
  const flex = joints[0], abd = joints[1], az = AZ - flex, el = EL + abd, roll = ROLL + ROLL_FLEX * flex + ROLL_ABD * abd;
  const ce = Math.cos(el), se = Math.sin(el), sa = Math.sin(az), ca = Math.cos(az);
  const zx = sa * ce, zy = -se, zz = ca * ce;
  // Dorsal reference: +Y with its component along the bone removed; ce never reaches zero.
  const rx = (se * zx) / ce, ry = (1 + se * zy) / ce, rz = (se * zz) / ce;
  const qx = ry * zz - rz * zy, qy = rz * zx - rx * zz, qz = rx * zy - ry * zx;
  const cr = Math.cos(roll), sr = Math.sin(roll);
  out[0] = cr * qx - sr * rx; out[1] = cr * qy - sr * ry; out[2] = cr * qz - sr * rz;
  out[3] = cr * rx + sr * qx; out[4] = cr * ry + sr * qy; out[5] = cr * rz + sr * qz;
  out[6] = zx; out[7] = zy; out[8] = zz;
}

/** Joint positions, directions and inscribed spheres of one hand, reusable across calls. */
export function createHandFrame(form = HAND_FORM) {
  return {
    form,
    /** Five digits x four points (base joint, second, third, fingertip) x xyz. */
    points: new Float64Array(60),
    /** Five digits x three segment directions x xyz. */
    dirs: new Float64Array(45),
    /** Five digits x three palmar pad normals x xyz. */
    pads: new Float64Array(45),
    /** Five digits x sixteen inscribed spheres x centre and palmar radius. */
    balls: new Float64Array(5 * BALLS * 4),
    /** Result of the last gap kernel. */
    gap: new Float64Array(1),
  };
}

const _R = new Float64Array(9);
const ARCH_Y = S.arch.y, ARCH_Z = S.arch.z;

/** Forward kinematics of one digit (0 thumb ... 4 little) in the canonical right hand. */
export function solveDigitFrame(joints, digit, frame) {
  const form = frame.form, P = frame.points, D = frame.dirs, N = frame.pads, L = form.lengths, M = form.roots, R = _R;
  let ox = M[digit * 3], oy = M[digit * 3 + 1], oz = M[digit * 3 + 2], a = 0;
  const j = digit * 4;
  if (digit === 0) thumbFrameTo(joints, R);
  else {
    const Q = RAY[digit - 1], phi = (digit < 3 ? 1 : -1) * joints[j + 1], cp = Math.cos(phi), sp = Math.sin(phi);
    for (let i = 0; i < 3; i++) {
      R[i] = Q[i] * cp - Q[6 + i] * sp;
      R[3 + i] = Q[3 + i];
      R[6 + i] = Q[i] * sp + Q[6 + i] * cp;
    }
    const bend = joints[ARCH] * ARCH_SHARE[digit - 1];
    if (bend !== 0) {
      const c = Math.cos(bend), s = Math.sin(bend), dy = oy - ARCH_Y, dz = oz - ARCH_Z;
      oy = ARCH_Y + dy * c - dz * s;
      oz = ARCH_Z + dy * s + dz * c;
      for (let k = 0; k < 9; k += 3) {
        const y = R[k + 1], z = R[k + 2];
        R[k + 1] = y * c - z * s;
        R[k + 2] = y * s + z * c;
      }
    }
    a = joints[j];
  }
  let y = 0, z = 0, p = digit * 12, q = digit * 9;
  P[p] = ox; P[p + 1] = oy; P[p + 2] = oz;
  for (let k = 0; k < 3; k++) {
    if (k > 0) a += joints[j + 1 + k];
    const s = Math.sin(a), c = Math.cos(a), l = L[digit * 3 + k];
    y -= s * l; z += c * l;
    p += 3;
    P[p] = ox + R[3] * y + R[6] * z; P[p + 1] = oy + R[4] * y + R[7] * z; P[p + 2] = oz + R[5] * y + R[8] * z;
    D[q] = R[6] * c - R[3] * s; D[q + 1] = R[7] * c - R[4] * s; D[q + 2] = R[8] * c - R[5] * s;
    N[q] = -R[3] * c - R[6] * s; N[q + 1] = -R[4] * c - R[7] * s; N[q + 2] = -R[5] * c - R[8] * s;
    q += 3;
  }
  const B = form.balls, out = frame.balls, end = (digit + 1) * BALLS * 4;
  for (let b = digit * BALLS * 4; b < end; b += 4) {
    const o = digit * 12 + B[b] * 3, u = B[b + 1];
    out[b] = P[o] + (P[o + 3] - P[o]) * u;
    out[b + 1] = P[o + 1] + (P[o + 4] - P[o + 1]) * u;
    out[b + 2] = P[o + 2] + (P[o + 5] - P[o + 2]) * u;
    out[b + 3] = B[b + 2];
  }
}

/** Canonical right-hand forward kinematics. */
export function solveHandFrame(joints, frame = createHandFrame()) {
  for (let d = 0; d < 5; d++) solveDigitFrame(joints, d, frame);
  return frame;
}

const PAD_BACK = 0.38;

/** Radius of a digit on segment `k` at `u`, palmar (`depth`) or lateral (`width`). */
export function digitRadius(form, digit, k, u, axis = 'depth') {
  const table = form[axis];
  return lerp(table[digit * 4 + k], table[digit * 4 + k + 1], clamp(u));
}

/** Pad centre of a digit: on the palmar surface, a little behind the fingertip. */
export function fingertipPadTo(frame, digit, out) {
  const form = frame.form, tip = digit * 12 + 9, dir = digit * 9 + 6, back = form.lengths[digit * 3 + 2] * PAD_BACK, d = digit * 4 + 2;
  const r = form.depth[d] + (form.depth[d + 1] - form.depth[d]) * (1 - PAD_BACK);
  out[0] = frame.points[tip] - frame.dirs[dir] * back + frame.pads[dir] * r;
  out[1] = frame.points[tip + 1] - frame.dirs[dir + 1] * back + frame.pads[dir + 1] * r;
  out[2] = frame.points[tip + 2] - frame.dirs[dir + 2] * back + frame.pads[dir + 2] * r;
}

// ── Collision kernels ────────────────────────────────────────────────────────

/**
 * Smallest gap between two digits, written to `frame.gap[0]`; negative values are overlap
 * depth in metres. The web region of neighbouring fingers is shared skin and is left out.
 */
export function digitGapTo(frame, a, b) {
  const B = frame.balls, step = BALLS * 4, shared = a > 0 && b > 0 && (a - b === 1 || b - a === 1);
  const a0 = a * step + (shared ? 12 : frame.form.from[a] * 4), b0 = b * step + (shared ? 12 : frame.form.from[b] * 4);
  let gap = Infinity;
  for (let i = a0; i < (a + 1) * step; i += 4) {
    const x = B[i], y = B[i + 1], z = B[i + 2], r = B[i + 3];
    for (let j = b0; j < (b + 1) * step; j += 4) {
      const dx = x - B[j], dy = y - B[j + 1], dz = z - B[j + 2], d = Math.sqrt(dx * dx + dy * dy + dz * dz) - r - B[j + 3];
      if (d < gap) gap = d;
    }
  }
  frame.gap[0] = gap;
}

/** Signed distance from `(p[o], p[o+1], p[o+2])` to the palm posed by `joints` (`null` rests it), in `out[0]`. */
export function palmDistanceTo(form, joints, p, o, out) {
  const x = p[o], M = form.roots;
  let y = p[o + 1], z = p[o + 2];
  const bend = joints ? joints[ARCH] : 0;
  if (bend !== 0) {
    // Undo the arch: its share is interpolated between the knuckles.
    let share = ARCH_SHARE[3];
    for (let f = 0; f < 3; f++) {
      const a = M[(f + 1) * 3], b = M[(f + 2) * 3];
      if (x < b) continue;
      const u = (x - b) / (a - b);
      share = ARCH_SHARE[f + 1] + (ARCH_SHARE[f] - ARCH_SHARE[f + 1]) * (u > 1 ? 1 : u);
      break;
    }
    const a = -bend * share, c = Math.cos(a), s = Math.sin(a), dy = y - ARCH_Y, dz = z - ARCH_Z;
    y = ARCH_Y + dy * c - dz * s;
    z = ARCH_Z + dy * s + dz * c;
  }
  const C = form.palm;
  let d = 0;
  for (let n = 0; n < C.length; n += 8) {
    const bx = C[n + 4] - C[n], by = C[n + 5] - C[n + 1], bz = C[n + 6] - C[n + 2], px = x - C[n], py = y - C[n + 1], pz = z - C[n + 2];
    let u = (px * bx + py * by + pz * bz) / (bx * bx + by * by + bz * bz);
    if (u < 0) u = 0; else if (u > 1) u = 1;
    const ex = px - bx * u, ey = py - by * u, ez = pz - bz * u, e = Math.sqrt(ex * ex + ey * ey + ez * ez) - C[n + 3] - (C[n + 7] - C[n + 3]) * u;
    if (n === 0) d = e;
    else {
      const gap = d > e ? d - e : e - d, h = gap < PALM_BLEND ? (PALM_BLEND - gap) / PALM_BLEND : 0;
      d = (d < e ? d : e) - h * h * PALM_BLEND * 0.25;
    }
  }
  out[0] = d;
}
const PALM_BLEND = 0.014;

const _one = new Float64Array(1);

/** Smallest gap between the outer two segments of a digit and the palm, in `frame.gap[0]`. */
export function palmGapTo(frame, digit, joints) {
  const B = frame.balls, start = (digit * BALLS + (digit === 0 ? 9 : 6)) * 4, end = (digit + 1) * BALLS * 4;
  let gap = Infinity;
  for (let i = start; i < end; i += 4) {
    palmDistanceTo(frame.form, joints, B, i, _one);
    const d = _one[0] - B[i + 3];
    if (d < gap) gap = d;
  }
  frame.gap[0] = gap;
}

/** Gap between two digits as a number. Needs a solved frame. */
export function digitGap(frame, a, b) {
  digitGapTo(frame, a, b);
  return frame.gap[0];
}

/** Gap between a digit and the palm as a number. Needs a solved frame. */
export function palmGap(frame, digit, joints) {
  palmGapTo(frame, digit, joints);
  return frame.gap[0];
}

// ── Clear paths ──────────────────────────────────────────────────────────────

/** Swinging the thumb out of a closing hand: extension, a little abduction, straightening. */
export const THUMB_OUT = Float64Array.of(-26 * DEG, 14 * DEG, -16 * DEG, -20 * DEG);
const ROUTE_STEPS = 14;
const LIFT_MAX = 2.4;
const _clear = new Map();
const _base = new Float64Array(4);
const _room = new Float64Array(1), _lift = new Float64Array(1);

const clearFrameOf = (form) => {
  let frame = _clear.get(form);
  if (!frame) { frame = createHandFrame(form); _clear.set(form, frame); }
  return frame;
};
clearFrameOf(HAND_FORM);

// Room around a thumb at `_base` moved out by `_lift[0]`, with the fingers already in `frame`.
function thumbRoomTo(q, frame) {
  const k = _lift[0];
  for (let j = 0; j < 4; j++) {
    const v = _base[j] + THUMB_OUT[j] * k;
    q[j] = v < ROM_MIN[j] ? ROM_MIN[j] : v > ROM_MAX[j] ? ROM_MAX[j] : v;
  }
  solveDigitFrame(q, 0, frame);
  palmGapTo(frame, 0, q);
  let gap = frame.gap[0];
  for (let d = 1; d < 5; d++) {
    digitGapTo(frame, 0, d);
    if (frame.gap[0] < gap) gap = frame.gap[0];
  }
  _room[0] = gap;
}

/**
 * Removes what overlap is left in a joint vector, in place: neighbouring fingers part and the
 * thumb moves outward, each just far enough. A clear hand is left exactly as it is, so grips
 * and library poses keep their contact.
 */
export function clearThumb(q, form = HAND_FORM) {
  const frame = clearFrameOf(form);
  for (let d = 1; d < 5; d++) solveDigitFrame(q, d, frame);
  for (let pass = 0; pass < 4; pass++) {
    let parted = true;
    for (let d = 1; d < 4; d++) {
      digitGapTo(frame, d, d + 1);
      const g = frame.gap[0];
      if (g >= 0) continue;
      parted = false;
      const turn = -g / 0.04, a = d * 4 + 1, b = a + 4;
      if (d === 1) { q[a] += turn * 0.6; q[b] -= turn * 0.4; solveDigitFrame(q, 1, frame); } else q[b] += turn;
      solveDigitFrame(q, d + 1, frame);
    }
    if (parted) break;
  }
  for (let j = 0; j < 4; j++) _base[j] = q[j];
  _lift[0] = 0;
  thumbRoomTo(q, frame);
  if (_room[0] >= 0) {
    for (let j = 0; j < 4; j++) q[j] = _base[j];
    return q;
  }
  let lo = 0, hi = 0, room = _room[0], best = 0;
  while (hi < LIFT_MAX) {
    hi += 0.1;
    _lift[0] = hi;
    thumbRoomTo(q, frame);
    if (_room[0] >= 0) break;
    if (_room[0] > room) { room = _room[0]; best = hi; }
    lo = hi;
  }
  if (_room[0] >= 0) {
    for (let n = 0; n < 18; n++) {
      _lift[0] = (lo + hi) / 2;
      thumbRoomTo(q, frame);
      if (_room[0] >= 0) hi = _lift[0]; else lo = _lift[0];
    }
    best = hi;
  }
  _lift[0] = best;
  thumbRoomTo(q, frame);
  return q;
}

// One family of paths joins two hands, ordered by the detour `z` they take. At 0 every joint
// runs straight. Positive `z` swings the thumb out while folding fingers through the middle;
// negative `z` (used on non-default hand forms) encodes a wide uncompressed arc (-1..0),
// thumb-leading (-2..-1) and fingers-leading (-3..-2) paths so tucked grips never clip.
const _step = new Float64Array(3); // share of the fingers, share of the thumb, swing
const _rw = new Float64Array(1);
const smooth01 = (x) => { const u = x < 0 ? 0 : x > 1 ? 1 : x; return u * u * (3 - 2 * u); };
function routeStepAlt() {
  const w = _rw[0], z = _z[0];
  if (z >= -1) {
    _step[0] = w;
    _step[1] = w;
    _step[2] = SWING * (-z) * Math.sqrt(4 * w * (1 - w));
    return;
  }
  if (z >= -2) {
    const d = 0.55 * (-z - 1);
    _step[1] = smooth01(w / (1 - d));
    _step[0] = smooth01((w - d) / (1 - d));
    _step[2] = 0;
    return;
  }
  const d = 0.55 * (-z - 2);
  _step[0] = smooth01(w / (1 - d));
  _step[1] = smooth01((w - d) / (1 - d));
  _step[2] = 0;
}
function routeStep() {
  const w = _rw[0], z = _z[0];
  if (z < 0) { routeStepAlt(); return; }
  const m = z < 0.5 ? 2 * z : 1, y = (w - 0.2) / 0.6, u = y < 0 ? 0 : y > 1 ? 1 : y, middle = u * u * (3 - 2 * u);
  const e = (w < 0.5 ? w : 1 - w) / 0.3, r = e > 1 ? 1 : e, hold = r * r * (3 - 2 * r);
  _step[0] = w + (middle - w) * m;
  _step[1] = _step[0];
  _step[2] = SWING * z * (4 * w * (1 - w) * (1 - m) + hold * m);
}
const SWING = 2;
const FORM_ROUTE_STEPS = 48;
const _z = new Float64Array(1);
const _rq = createHandJoints();

// Smallest room along the path with detour `_z[0]`.
function pathRoomTo(qa, qb, form = HAND_FORM) {
  const frame = clearFrameOf(form);
  const steps = form === HAND_FORM ? ROUTE_STEPS : FORM_ROUTE_STEPS;
  let least = Infinity;
  for (let n = 1; n <= steps; n++) {
    const u = n / (steps + 1);
    _rw[0] = form === HAND_FORM ? u : u * u * u * (10 + u * (6 * u - 15));
    routeStep();
    const f = _step[0], t = _step[1];
    for (let j = 4; j < HAND_JOINT_COUNT; j++) _rq[j] = qa[j] + (qb[j] - qa[j]) * f;
    for (let d = 1; d < 5; d++) solveDigitFrame(_rq, d, frame);
    for (let j = 0; j < 4; j++) _base[j] = qa[j] + (qb[j] - qa[j]) * t;
    _lift[0] = _step[2];
    thumbRoomTo(_rq, frame);
    if (_room[0] < least) least = _room[0];
  }
  _room[0] = least;
}

const DETOURS = new WeakMap();
const detoursOf = (form) => {
  let table = DETOURS.get(form);
  if (!table) { table = new WeakMap(); DETOURS.set(form, table); }
  return table;
};
/** Marks a private shape buffer that never changes again, so its paths may be remembered. */
export const SHAPE_STILL = Symbol('hand.shape.still');
const isStill = (s) => s[SHAPE_STILL] === true || Object.isFrozen(s);

// Searches `s` in `(0, 1]` mapped via `sign`/`offset` (`offset + sign * s`) for a clear path; returns `true` if found in `_z[0]`.
function searchDetour(qa, qb, form, offset, sign, pad) {
  let lo = 0, hi = 0;
  while (hi < 1) {
    hi += 0.0625;
    _z[0] = offset + sign * hi;
    pathRoomTo(qa, qb, form);
    if (_room[0] >= 0) break;
    lo = hi;
  }
  if (_room[0] < 0) return false;
  for (let n = 0; n < 6; n++) {
    const mid = (lo + hi) / 2;
    _z[0] = offset + sign * mid;
    pathRoomTo(qa, qb, form);
    if (_room[0] >= 0) hi = mid; else lo = mid;
  }
  if (pad > 0) {
    const safe = hi + pad < 1 ? hi + pad : 1;
    _z[0] = offset + sign * safe;
    pathRoomTo(qa, qb, form);
    if (_room[0] >= 0) return true;
  }
  _z[0] = offset + sign * hi;
  return true;
}

function searchNonDefaultDetour(qa, qb, form) {
  // Prefer the same `z >= 0` path family as `HAND_FORM` when a moderate detour clears cleanly so non-unit builds match build 1 timing.
  const posOk = searchDetour(qa, qb, form, 0, 1, 0.08);
  const posZ = _z[0];
  if (posOk && posZ <= 0.48) return posZ;
  if (searchDetour(qa, qb, form, 0, -1, 0.14)) return _z[0];
  if (posOk) { _z[0] = posZ; return posZ; }
  if (searchDetour(qa, qb, form, -1, -1, 0.14) || searchDetour(qa, qb, form, -2, -1, 0.14)) return _z[0];
  let best = 0, room = -Infinity;
  for (let hi = 0.0625; hi <= 1; hi += 0.0625) {
    _z[0] = hi;
    pathRoomTo(qa, qb, form);
    if (_room[0] > room) { room = _room[0]; best = hi; }
  }
  return best;
}

// Smallest detour that keeps every digit clear between two hands, left in `_z[0]`.
function detourTo(a, b, qa, qb, form = HAND_FORM) {
  const keep = isStill(a) && isStill(b);
  const table = keep ? detoursOf(form) : null;
  if (keep) {
    const known = table.get(a), z = known && known.get(b);
    if (z !== undefined) { _z[0] = z; return; }
  }
  _z[0] = 0;
  pathRoomTo(qa, qb, form);
  let best = 0;
  if (_room[0] < 0) {
    if (form !== HAND_FORM) {
      best = searchNonDefaultDetour(qa, qb, form);
    } else {
      let lo = 0, hi = 0, room = _room[0];
      while (hi < 1) {
        hi += 0.0625;
        _z[0] = hi;
        pathRoomTo(qa, qb, form);
        if (_room[0] >= 0) break;
        if (_room[0] > room) { room = _room[0]; best = hi; }
        lo = hi;
      }
      if (_room[0] >= 0) {
        for (let n = 0; n < 6; n++) {
          _z[0] = (lo + hi) / 2;
          pathRoomTo(qa, qb, form);
          if (_room[0] >= 0) hi = _z[0]; else lo = _z[0];
        }
        best = hi;
      }
    }
  }
  _z[0] = best;
  if (keep) {
    let known = table.get(a);
    if (!known) { known = new WeakMap(); table.set(a, known); }
    known.set(b, best);
  }
}

function sameJoints(qa, qb) {
  for (let i = 0; i < HAND_JOINT_COUNT; i++) if (qa[i] !== qb[i]) return false;
  return true;
}

// Point `BLEND_W[0]` of the routed path between two joint vectors.
function routeTo(a, b, qa, qb, out, form = HAND_FORM) {
  const w = BLEND_W[0];
  if (!(w > 0 && w < 1) || (form !== HAND_FORM && sameJoints(qa, qb))) {
    for (let i = 0; i < HAND_JOINT_COUNT; i++) out[i] = w > 0 ? qb[i] : qa[i];
    return;
  }
  detourTo(a, b, qa, qb, form);
  _rw[0] = w;
  routeStep();
  const f = _step[0], t = _step[1], k = _step[2];
  for (let i = 4; i < HAND_JOINT_COUNT; i++) out[i] = qa[i] + (qb[i] - qa[i]) * f;
  for (let j = 0; j < 4; j++) {
    const v = qa[j] + (qb[j] - qa[j]) * t + THUMB_OUT[j] * k;
    out[j] = v < ROM_MIN[j] ? ROM_MIN[j] : v > ROM_MAX[j] ? ROM_MAX[j] : v;
  }
  clearThumb(out, form);
}

// ── Reaches ──────────────────────────────────────────────────────────────────

/** Inputs of `reachTo`: phase 0..1, seconds, share of the time at peak aperture, overshoot. */
export const REACH = new Float64Array(4);
/** Joints of the hand every reach opens toward; set by the pose library. */
export const OPEN_HAND = createHandJoints();
const EVERYDAY = Float64Array.from(HAND_RATE_LIMITS.everyday, (v) => v * 0.94);
// Digits close in sequence: index first, thumb last. Shares of the closing phase.
const CLOSE_DELAY = Float64Array.of(0.14, 0, 0.035, 0.07, 0.105);
const CLOSE_SPAN = 0.86;
const JERK_PEAK = 1.875;
const _open = createHandJoints(), _phase = new Float64Array(6), _aperture = new Float64Array(1), _tipA = new Float64Array(3), _tipB = new Float64Array(3);

function apertureTo(q, frame) {
  solveDigitFrame(q, 0, frame);
  solveDigitFrame(q, 1, frame);
  fingertipPadTo(frame, 0, _tipA);
  fingertipPadTo(frame, 1, _tipB);
  const x = _tipA[0] - _tipB[0], y = _tipA[1] - _tipB[1], z = _tipA[2] - _tipB[2];
  _aperture[0] = Math.sqrt(x * x + y * y + z * z);
}

/**
 * Hand along a reach from joints `qa` to the grip `qc`, by the inputs in `REACH`. The hand
 * opens wider than the grip, then closes with the index leading and the thumb last. Each
 * joint opens only as far as it can close again in the time left, so a hurried reach opens less.
 */
export function reachTo(qa, qc, out, form = HAND_FORM) {
  const u = REACH[0], seconds = REACH[1], peak = REACH[2], frame = clearFrameOf(form);
  if (!(u > 0 && u < 1)) {
    for (let i = 0; i < HAND_JOINT_COUNT; i++) out[i] = u > 0 ? qc[i] : qa[i];
    return;
  }
  apertureTo(qa, frame);
  const start = _aperture[0];
  apertureTo(qc, frame);
  const target = Math.max(_aperture[0] + REACH[3], start + 0.3 * REACH[3]);
  let lo = 0, hi = 1;
  for (let n = 0; n < 16; n++) {
    const k = n === 0 ? 1 : (lo + hi) / 2;
    for (let i = 0; i < HAND_JOINT_COUNT; i++) _open[i] = qc[i] + (OPEN_HAND[i] - qc[i]) * k;
    if (qc[1] > OPEN_HAND[1]) _open[1] = qc[1]; // the thumb stays as far out as the grip needs
    apertureTo(_open, frame);
    if (_aperture[0] < target) { if (n === 0) break; lo = k; } else hi = k;
  }
  for (let i = 0; i < HAND_JOINT_COUNT; i++) {
    const first = (EVERYDAY[i] * peak * seconds) / JERK_PEAK, last = (EVERYDAY[i] * (1 - peak) * CLOSE_SPAN * seconds) / JERK_PEAK;
    const low = Math.max(qa[i] - first, qc[i] - last), high = Math.min(qa[i] + first, qc[i] + last), v = _open[i];
    _open[i] = low > high ? qa[i] + ((qc[i] - qa[i]) * first) / (first + last) : v < low ? low : v > high ? high : v;
  }
  if (u <= peak) {
    const x = u / peak, w = x * x * x * (10 + x * (6 * x - 15));
    for (let i = 0; i < HAND_JOINT_COUNT; i++) out[i] = qa[i] + (_open[i] - qa[i]) * w;
  } else {
    const v = (u - peak) / (1 - peak);
    for (let d = 0; d < 5; d++) {
      const y = (v - CLOSE_DELAY[d]) / CLOSE_SPAN, x = y < 0 ? 0 : y > 1 ? 1 : y;
      _phase[d] = x * x * x * (10 + x * (6 * x - 15));
    }
    _phase[5] = _phase[4];
    for (let i = 0; i < HAND_JOINT_COUNT; i++) out[i] = _open[i] + (qc[i] - _open[i]) * _phase[i >> 2];
  }
  clearThumb(out, form);
}

// ── Legacy mitt parameters ───────────────────────────────────────────────────

const LEGACY = [];

function legacyKeyTo(s, out) {
  const g = s.grasp;
  out[0] = s.curl / 1.45;
  out[1] = (0.5 * s.cup) / 0.55;
  out[2] = (0.7 * s.thumbAbduct) / 0.6;
  out[3] = s.thumbOppose / 1.1;
  out[4] = (0.8 * g[2]) / 0.045;
  out[5] = (0.4 * g[1]) / 0.02;
}

/** Registers articulated equivalents for mitt shapes; called once by the pose library. */
export function defineLegacyAnchors(entries) {
  if (LEGACY.length) throw new Error('defineLegacyAnchors: anchors are already defined');
  for (const [shape, pose] of entries) {
    const key = new Float64Array(6);
    legacyKeyTo(shape, key);
    LEGACY.push(Object.freeze({ key, joints: Float64Array.from(pose.joints), contact: Float64Array.from(pose.contact) }));
  }
}

const _key = new Float64Array(6);

/**
 * Converts any mitt shape (`curl`, `cup`, `thumbAbduct`, `thumbOppose`, `grasp`) into joints
 * and a contact point. Known presets convert exactly; other parameter sets interpolate
 * smoothly between them, so controllers written for the mitt keep their timing.
 */
export function legacyHandJoints(shape, joints, contact) {
  legacyKeyTo(shape, _key);
  let total = 0, cx = 0, cy = 0, cz = 0;
  joints.fill(0);
  for (let n = 0; n < LEGACY.length; n++) {
    const e = LEGACY[n], K = e.key, J = e.joints, c = e.contact;
    let d2 = 0;
    for (let i = 0; i < 6; i++) { const d = _key[i] - K[i]; d2 += d * d; }
    if (d2 < 1e-18) {
      joints.set(J);
      contact[0] = c[0]; contact[1] = c[1]; contact[2] = c[2];
      return joints;
    }
    const w = 1 / d2;
    total += w;
    for (let i = 0; i < HAND_JOINT_COUNT; i++) joints[i] += w * J[i];
    cx += w * c[0]; cy += w * c[1]; cz += w * c[2];
  }
  for (let i = 0; i < HAND_JOINT_COUNT; i++) joints[i] /= total;
  contact[0] = cx / total; contact[1] = cy / total; contact[2] = cz / total;
  return clearThumb(joints);
}

// A blend of two mitt shapes remembers what it came from. The mitt ignores these keys; an
// articulated hand uses them to blend joints directly instead of mitt parameters.
export const BLEND_FROM = Symbol('hand.blend.from');
export const BLEND_TO = Symbol('hand.blend.to');
/** Typed values of a blend: share of the second hand, or phase, seconds and peak of a reach, then the mitt fields. */
export const BLEND_NUM = Symbol('hand.blend.num');
/** Marks a pooled blend whose sources change with the next frame. */
export const BLEND_LIVE = Symbol('hand.blend.live');

const NEST = Array.from({ length: 6 }, () => ({ qa: createHandJoints(), qb: createHandJoints(), ca: [0.1, 0.1, 0.1], cb: [0.1, 0.1, 0.1] }));

// Shapes that never change are read through a typed copy, so the per-frame code sees one
// layout whatever the shape was built by, and mitt presets are converted only once.
const PACKS = new WeakMap();
const PACK_META = 12; // six mitt scalars, grasp, contact

function packOf(shape) {
  let p = PACKS.get(shape);
  if (!p) {
    const m = new Float64Array(PACK_META), c = [0.1, 0.1, 0.1], g = shape.grasp;
    p = { meta: m, joints: createHandJoints() };
    readRawShape(shape, p.joints, c, 0);
    m[0] = shape.curl; m[1] = shape.cup; m[2] = shape.thumbAbduct; m[3] = shape.thumbOppose; m[4] = shape.wristPitch; m[5] = shape.wristYaw;
    for (let i = 0; i < 3; i++) { m[6 + i] = g[i]; m[9 + i] = c[i]; }
    PACKS.set(shape, p);
  }
  return p;
}

/** Writes curl, cup, thumb abduction and opposition, wrist pitch and yaw, and grasp into `out`. */
export function handMetaTo(shape, out) {
  if (isStill(shape)) {
    const m = packOf(shape).meta;
    for (let i = 0; i < 9; i++) out[i] = m[i];
    return;
  }
  const num = shape[BLEND_NUM];
  if (num) {
    for (let i = 0; i < 9; i++) out[i] = num[3 + i];
    return;
  }
  const g = shape.grasp;
  out[0] = shape.curl; out[1] = shape.cup; out[2] = shape.thumbAbduct; out[3] = shape.thumbOppose; out[4] = shape.wristPitch; out[5] = shape.wristYaw;
  out[6] = g[0]; out[7] = g[1]; out[8] = g[2];
}

function readShapeAt(shape, joints, contact, level) {
  if (!isStill(shape)) return readRawShape(shape, joints, contact, level);
  const p = packOf(shape), m = p.meta;
  joints.set(p.joints);
  contact[0] = m[9]; contact[1] = m[10]; contact[2] = m[11];
  return joints;
}

function readRawShape(shape, joints, contact, level) {
  if (shape.joints) {
    copyHandJoints(joints, shape.joints);
    const c = shape.contact || shape.grasp;
    contact[0] = c[0]; contact[1] = c[1]; contact[2] = c[2];
    return joints;
  }
  const from = shape[BLEND_FROM];
  if (!from || level >= NEST.length) return legacyHandJoints(shape, joints, contact);
  const { qa, qb, ca, cb } = NEST[level], to = shape[BLEND_TO], num = shape[BLEND_NUM], w = num[0];
  readShapeAt(from, qa, ca, level + 1);
  readShapeAt(to, qb, cb, level + 1);
  if (num[1] > 0) {
    REACH[0] = w; REACH[1] = num[1]; REACH[2] = num[2]; REACH[3] = 0.03;
    reachTo(qa, qb, joints);
    const s = w * w * w * (10 + w * (6 * w - 15));
    for (let i = 0; i < 3; i++) contact[i] = ca[i] + (cb[i] - ca[i]) * s;
    return joints;
  }
  BLEND_W[0] = w;
  routeTo(from, to, qa, qb, joints);
  for (let i = 0; i < 3; i++) contact[i] = ca[i] + (cb[i] - ca[i]) * w;
  return joints;
}

/** Writes the joints and contact point of any hand shape, articulated or legacy. */
export const readHandShape = (shape, joints, contact) => readShapeAt(shape, joints, contact, 0);

/** Mutable shape buffer for allocation-free sampling into `pose.hands[i].shape`. */
export function createHandShapeBuffer() {
  // Fractional seeds make every field a double from the start.
  const s = {
    fingertip: 0.1, curl: 0.1, cup: 0.1, thumbAbduct: 0.1, thumbOppose: 0.1, wristPitch: 0.1, wristYaw: 0.1,
    grasp: [0.1, 0.1, 0.1], joints: createHandJoints(), contact: [0.1, 0.1, 0.1],
  };
  s.fingertip = s.curl = s.cup = s.thumbAbduct = s.thumbOppose = s.wristPitch = s.wristYaw = 0;
  s.grasp.fill(0);
  s.contact.fill(0);
  return s;
}

const _ja = createHandJoints(), _jb = createHandJoints();
const _ca = [0.1, 0.1, 0.1], _cb = [0.1, 0.1, 0.1];
const _ma = new Float64Array(9), _mb = new Float64Array(9);

// Writes the mitt fields from nine typed values.
function putMeta(m, out) {
  const g = out.grasp;
  out.curl = m[0]; out.cup = m[1]; out.thumbAbduct = m[2]; out.thumbOppose = m[3]; out.wristPitch = m[4]; out.wristYaw = m[5];
  g[0] = m[6]; g[1] = m[7]; g[2] = m[8];
}

/**
 * Blends two shapes of which at least one is articulated, writing into `out`. The fingers
 * follow the straight line between both hands; where the thumb would pass through them it
 * swings out by the smallest amount that clears the whole path.
 */
export function blendArticulatedShape(a, b, w, out = createHandShapeBuffer()) {
  BLEND_W[0] = w;
  blendShapeTo(a, b, out);
  return out;
}

/** Share of the second shape read by `blendShapeTo`. */
export const BLEND_W = new Float64Array(1);

/** Kernel of `blendArticulatedShape` with its weight in `BLEND_W[0]`. */
export function blendShapeTo(a, b, out, form = HAND_FORM) {
  const w = BLEND_W[0];
  out.fingertip = (a.fingertip || 0) * (1 - w) + (b.fingertip || 0) * w;
  readShapeAt(a, _ja, _ca, 0);
  readShapeAt(b, _jb, _cb, 0);
  handMetaTo(a, _ma);
  handMetaTo(b, _mb);
  for (let i = 0; i < 9; i++) _ma[i] += (_mb[i] - _ma[i]) * w;
  putMeta(_ma, out);
  const co = out.contact;
  for (let i = 0; i < 3; i++) co[i] = _ca[i] + (_cb[i] - _ca[i]) * w;
  BLEND_W[0] = w;
  routeTo(a, b, _ja, _jb, out.joints, form);
}

/** Copies `src` into the shape buffer `out`. */
export function copyHandShape(out, src) {
  out.fingertip = src.fingertip || 0;
  handMetaTo(src, _ma);
  readShapeAt(src, out.joints, out.contact, 0);
  putMeta(_ma, out);
  return out;
}

/** Independent copy of any shape that may live in a reused buffer; frozen shapes are shared. */
export function ownHandShape(s) {
  if (!s || typeof s !== 'object') return s;
  if (s.joints) return Object.isFrozen(s) ? s : copyHandShape(createHandShapeBuffer(), s);
  if (!s[BLEND_LIVE]) return s;
  return {
    fingertip: s.fingertip || 0,
    curl: s.curl, cup: s.cup, thumbAbduct: s.thumbAbduct, thumbOppose: s.thumbOppose, wristPitch: s.wristPitch, wristYaw: s.wristYaw,
    grasp: [s.grasp[0], s.grasp[1], s.grasp[2]],
    [BLEND_FROM]: copyHandShape(createHandShapeBuffer(), s[BLEND_FROM]), [BLEND_TO]: copyHandShape(createHandShapeBuffer(), s[BLEND_TO]), [BLEND_NUM]: s[BLEND_NUM].slice(),
  };
}

/** Reusable blend of two mitt shapes; see `blendMittShapeTo`. */
export function createMittBlendBuffer() {
  const s = {
    curl: 0.1, cup: 0.1, thumbAbduct: 0.1, thumbOppose: 0.1, wristPitch: 0.1, wristYaw: 0.1, grasp: [0.1, 0.1, 0.1],
    [BLEND_FROM]: createHandShapeBuffer(), [BLEND_TO]: createHandShapeBuffer(), [BLEND_NUM]: new Float64Array(12), [BLEND_LIVE]: true,
  };
  return s;
}

/** Blends two mitt shapes into `out` by the share in `BLEND_W[0]`, keeping copies of both ends. */
export function blendMittShapeTo(a, b, out) {
  const w = BLEND_W[0];
  out.fingertip = (a.fingertip || 0) * (1 - w) + (b.fingertip || 0) * w;
  handMetaTo(a, _ma);
  handMetaTo(b, _mb);
  // `out` may itself be one of the two ends; read that one before its parts are overwritten.
  if (b === out) copyHandShapeKeep(out[BLEND_TO], b);
  copyHandShapeKeep(out[BLEND_FROM], a);
  if (b !== out) copyHandShapeKeep(out[BLEND_TO], b);
  const num = out[BLEND_NUM];
  num[0] = w;
  for (let i = 0; i < 9; i++) { _ma[i] += (_mb[i] - _ma[i]) * w; num[3 + i] = _ma[i]; }
  putMeta(_ma, out);
}

const _keep = new Float64Array(9);
// `copyHandShape` that leaves the blend scratch alone.
function copyHandShapeKeep(out, src) {
  out.fingertip = src.fingertip || 0;
  handMetaTo(src, _keep);
  readShapeAt(src, out.joints, out.contact, 0);
  putMeta(_keep, out);
}

/** Adds the two ends and the typed values to a freshly blended mitt shape. */
export function rememberBlend(shape, from, to, share, seconds = 0, peak = 0) {
  const g = shape.grasp;
  shape[BLEND_FROM] = ownHandShape(from);
  shape[BLEND_TO] = ownHandShape(to);
  shape[BLEND_NUM] = Float64Array.of(share, seconds, peak, shape.curl, shape.cup, shape.thumbAbduct, shape.thumbOppose, shape.wristPitch, shape.wristYaw, g[0], g[1], g[2]);
  return shape;
}
