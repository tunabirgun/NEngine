/**
 * NEngine Biomechanical Smooth Transitions & Seek-Safe Transition Graph
 *
 * Strict import direction (zero circular dependency with `motions.js`):
 * Imports ONLY from `./pose_schema.js`, `./figures.js`, `../kinematics/index.js`,
 * `../core/math.js`, and `../core/three.js`.
 *
 * Features:
 * - Materialized White & Panjabi 3-bone spine distribution (zero 1-frame snap)
 * - Smooth one-sided `hand.floor` fade-in/out (zero elbow pop on frame 1)
 * - Full shortest-arc angle wrapping across every rotational DOF (zero +/-pi spin)
 * - Foot-locking (ball-pivot for near-aligned feet) & alternating discrete
 *   `stance_transfer` stepping (`<= 2 mm` foot skate, `>= 0.12 s` double support)
 * - C2 cubic smooth-min pelvis height ceiling (zero planted sole lift, `<= 2 mm`)
 * - Cephalocaudal channel stagger (`head -> cervical -> thoracic -> lumbar/hips -> hands`)
 * - Pre-cut Anticipatory Postural Adjustment (APA) & contact-release prelude
 * - Analytical Bollo quintic & quaternion inertialization (`evalInertialTransition`)
 * - Lazy boundary memoization & Schenkman/Kralj `autoBridge` in `createTransitionGraph`
 * - Pure-CPU `measureTransitionSmoothness` validator
 */

import * as T from '../core/three.js';
import { clamp, lerp, lerpAngle, wrapAngle, pi } from '../core/math.js';
import {
  evalQuinticInertialize,
  evalQuatInertialize,
  minJerk,
  evalSitToStand,
  evalStandToSit,
  distributeSpine,
} from '../kinematics/index.js';
import {
  RIG,
  blendHandShape,
  blendFreeFootExtras,
} from './figures.js';
import {
  createPoseBuffer,
  clonePoseInto,
  clonePoseFull,
  materializeSpineDistribution,
} from './pose_schema.js';

const RAD2DEG = 180 / Math.PI;
const EPS = 1e-9;

// ── Motion Type Taxonomy & Transition Profiles ───────────────────────────────

export const MOTION_TYPES = Object.freeze({
  IDLE_STAND: 'idle_stand',
  IDLE_SIT: 'idle_sit',
  WALK: 'walk',
  TURN: 'turn',
  REACH: 'reach',
  DRINK: 'drink',
  GESTURE: 'gesture',
  LEAN: 'lean',
  DESK_WORK: 'desk_work',
  INSTRUMENT: 'instrument',
  CARRY: 'carry',
  SIT_STAND: 'sit_stand',
  BOOK: 'book',
  DOOR: 'door',
});

const DEFAULT_CHANNELS = Object.freeze({
  head: Object.freeze({ duration: 0.25, offset: 0.00 }),
  cervical: Object.freeze({ duration: 0.30, offset: 0.04 }),
  thoracic: Object.freeze({ duration: 0.45, offset: 0.09 }),
  lumbar: Object.freeze({ duration: 0.55, offset: 0.14 }),
  hips: Object.freeze({ duration: 0.55, offset: 0.14 }),
  hands: Object.freeze({ duration: 0.50, offset: 0.18 }),
  feet: Object.freeze({ duration: 0.52, offset: 0.10 }),
});

export const TRANSITION_PROFILES = Object.freeze({
  default: Object.freeze({
    name: 'default',
    mode: 'inertialize',
    duration: 0.65,
    footStrategy: 'stance_transfer',
    stagger: true,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: false,
    bridgeDirection: null,
    bridgeDuration: 0,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  locomotion_start: Object.freeze({
    name: 'locomotion_start',
    mode: 'inertialize',
    duration: 0.58,
    footStrategy: 'stance_transfer',
    stagger: true,
    apaDuration: 0.30,
    apaShift: 0.024,
    apaLean: 0.068,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: false,
    bridgeDirection: null,
    bridgeDuration: 0,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  locomotion_stop: Object.freeze({
    name: 'locomotion_stop',
    mode: 'inertialize',
    duration: 0.62,
    footStrategy: 'stance_transfer',
    stagger: true,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: false,
    bridgeDirection: null,
    bridgeDuration: 0,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  locomotion_turn: Object.freeze({
    name: 'locomotion_turn',
    mode: 'inertialize',
    duration: 0.55,
    footStrategy: 'stance_transfer',
    stagger: true,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: false,
    bridgeDirection: null,
    bridgeDuration: 0,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  sit_to_walk: Object.freeze({
    name: 'sit_to_walk',
    mode: 'bridge',
    duration: 0.55,
    footStrategy: 'stance_transfer',
    stagger: true,
    apaDuration: 0.28,
    apaShift: 0.022,
    apaLean: 0.06,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: true,
    bridgeDirection: 'stand',
    bridgeDuration: 1.80,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  walk_to_sit: Object.freeze({
    name: 'walk_to_sit',
    mode: 'bridge',
    duration: 0.60,
    footStrategy: 'stance_transfer',
    stagger: true,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: true,
    bridgeDirection: 'sit',
    bridgeDuration: 2.15,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  upper_body: Object.freeze({
    name: 'upper_body',
    mode: 'inertialize',
    duration: 0.72,
    footStrategy: 'stance_transfer',
    stagger: true,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: false,
    bridgeDirection: null,
    bridgeDuration: 0,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  contact_release: Object.freeze({
    name: 'contact_release',
    mode: 'inertialize',
    duration: 0.72,
    footStrategy: 'stance_transfer',
    stagger: true,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0.15,
    contactRetract: 0.03,
    autoBridge: false,
    bridgeDirection: null,
    bridgeDuration: 0,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  contact_release_walk: Object.freeze({
    name: 'contact_release_walk',
    mode: 'inertialize',
    duration: 0.68,
    footStrategy: 'stance_transfer',
    stagger: true,
    apaDuration: 0.28,
    apaShift: 0.024,
    apaLean: 0.065,
    contactReleaseDuration: 0.15,
    contactRetract: 0.03,
    autoBridge: false,
    bridgeDirection: null,
    bridgeDuration: 0,
    doubleSupportMin: 0.12,
    stepLift: 0.05,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),

  seated_upper: Object.freeze({
    name: 'seated_upper',
    mode: 'inertialize',
    duration: 0.65,
    footStrategy: 'pin',
    stagger: true,
    apaDuration: 0,
    apaShift: 0,
    apaLean: 0,
    contactReleaseDuration: 0,
    contactRetract: 0,
    autoBridge: false,
    bridgeDirection: null,
    bridgeDuration: 0,
    doubleSupportMin: 0.12,
    stepLift: 0.04,
    nearAlignedThreshold: 0.02,
    channels: DEFAULT_CHANNELS,
  }),
});

export const MOTION_TRANSITION_MATRIX = Object.freeze({
  idle_stand: Object.freeze({
    walk: 'locomotion_start',
    turn: 'locomotion_turn',
    idle_sit: 'walk_to_sit',
    desk_work: 'walk_to_sit',
    reach: 'upper_body',
    drink: 'upper_body',
    gesture: 'upper_body',
    lean: 'upper_body',
    instrument: 'upper_body',
    book: 'upper_body',
    door: 'upper_body',
    carry: 'upper_body',
    '*': 'default',
  }),
  idle_sit: Object.freeze({
    walk: 'sit_to_walk',
    idle_stand: 'sit_to_walk',
    turn: 'sit_to_walk',
    lean: 'sit_to_walk',
    desk_work: 'seated_upper',
    reach: 'seated_upper',
    drink: 'seated_upper',
    gesture: 'seated_upper',
    book: 'seated_upper',
    instrument: 'seated_upper',
    '*': 'seated_upper',
  }),
  desk_work: Object.freeze({
    walk: 'sit_to_walk',
    idle_stand: 'sit_to_walk',
    idle_sit: 'contact_release',
    reach: 'seated_upper',
    drink: 'contact_release',
    '*': 'contact_release',
  }),
  walk: Object.freeze({
    idle_stand: 'locomotion_stop',
    turn: 'locomotion_turn',
    idle_sit: 'walk_to_sit',
    desk_work: 'walk_to_sit',
    lean: 'locomotion_stop',
    reach: 'locomotion_stop',
    gesture: 'locomotion_stop',
    door: 'locomotion_stop',
    '*': 'locomotion_stop',
  }),
  turn: Object.freeze({
    walk: 'locomotion_turn',
    idle_stand: 'locomotion_stop',
    idle_sit: 'walk_to_sit',
    '*': 'locomotion_stop',
  }),
  reach: Object.freeze({
    drink: 'upper_body',
    gesture: 'upper_body',
    lean: 'upper_body',
    idle_stand: 'upper_body',
    walk: 'locomotion_start',
    '*': 'upper_body',
  }),
  drink: Object.freeze({
    walk: 'contact_release_walk',
    idle_stand: 'contact_release',
    gesture: 'contact_release',
    lean: 'contact_release',
    idle_sit: 'contact_release',
    '*': 'contact_release',
  }),
  instrument: Object.freeze({
    idle_stand: 'contact_release',
    walk: 'contact_release_walk',
    idle_sit: 'contact_release',
    gesture: 'contact_release',
    '*': 'contact_release',
  }),
  gesture: Object.freeze({
    idle_stand: 'upper_body',
    lean: 'upper_body',
    walk: 'locomotion_start',
    drink: 'upper_body',
    reach: 'upper_body',
    '*': 'upper_body',
  }),
  lean: Object.freeze({
    idle_stand: 'contact_release',
    walk: 'contact_release_walk',
    gesture: 'contact_release',
    reach: 'upper_body',
    '*': 'contact_release',
  }),
  book: Object.freeze({
    idle_stand: 'contact_release',
    idle_sit: 'contact_release',
    walk: 'contact_release_walk',
    '*': 'contact_release',
  }),
  carry: Object.freeze({
    walk: 'locomotion_start',
    idle_stand: 'locomotion_stop',
    '*': 'default',
  }),
  '*': Object.freeze({
    walk: 'locomotion_start',
    idle_sit: 'walk_to_sit',
    '*': 'default',
  }),
});

/**
 * Resolves the biomechanical transition profile for `(fromType, toType)` with optional
 * caller overrides (deep-merging `channels`).
 */
export function resolveTransitionProfile(fromType, toType, overrides = null) {
  const row = MOTION_TRANSITION_MATRIX[fromType] || MOTION_TRANSITION_MATRIX['*'];
  const key =
    (row && (row[toType] || row['*'])) ||
    MOTION_TRANSITION_MATRIX['*'][toType] ||
    'default';
  const base = TRANSITION_PROFILES[key] || TRANSITION_PROFILES.default;
  if (!overrides) {
    return {
      ...base,
      channels: {
        head: { ...base.channels.head },
        cervical: { ...base.channels.cervical },
        thoracic: { ...base.channels.thoracic },
        lumbar: { ...base.channels.lumbar },
        hips: { ...base.channels.hips },
        hands: { ...base.channels.hands },
        feet: { ...base.channels.feet },
      },
    };
  }
  const chIn = overrides.channels || {};
  const mergeCh = (name) => ({ ...base.channels[name], ...(chIn[name] || {}) });
  return {
    ...base,
    ...overrides,
    channels: {
      head: mergeCh('head'),
      cervical: mergeCh('cervical'),
      thoracic: mergeCh('thoracic'),
      lumbar: mergeCh('lumbar'),
      hips: mergeCh('hips'),
      hands: mergeCh('hands'),
      feet: mergeCh('feet'),
    },
  };
}

// ── Mathematical & Biomechanical Primitives ──────────────────────────────────

/**
 * C2 cubic polynomial smooth-min: strictly <= min(a, b) everywhere, and equals b
 * identically whenever b <= a - k (zero perturbation away from the ceiling).
 */
function sminPoly(a, b, k) {
  if (!(k > 1e-9)) return a < b ? a : b;
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * h * k * (1 / 6);
}

function normQuatArray(q, out = [0, 0, 0, 1]) {
  const x = q[0] || 0;
  const y = q[1] || 0;
  const z = q[2] || 0;
  const w = q[3] ?? 1;
  const len = Math.hypot(x, y, z, w);
  if (len > EPS) {
    const inv = 1 / len;
    out[0] = x * inv;
    out[1] = y * inv;
    out[2] = z * inv;
    out[3] = w * inv;
  } else {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    out[3] = 1;
  }
  return out;
}

function slerpQuatArray(qa, qb, u, out = [0, 0, 0, 1]) {
  const a = normQuatArray(qa, [0, 0, 0, 1]);
  const b = normQuatArray(qb, [0, 0, 0, 1]);
  let dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  if (dot < 0) {
    dot = -dot;
    b[0] = -b[0];
    b[1] = -b[1];
    b[2] = -b[2];
    b[3] = -b[3];
  }
  if (dot > 0.999995) {
    out[0] = lerp(a[0], b[0], u);
    out[1] = lerp(a[1], b[1], u);
    out[2] = lerp(a[2], b[2], u);
    out[3] = lerp(a[3], b[3], u);
    return normQuatArray(out, out);
  }
  const theta = Math.acos(clamp(dot, -1, 1));
  const invSin = 1 / Math.sin(theta);
  const w0 = Math.sin((1 - u) * theta) * invSin;
  const w1 = Math.sin(u * theta) * invSin;
  out[0] = w0 * a[0] + w1 * b[0];
  out[1] = w0 * a[1] + w1 * b[1];
  out[2] = w0 * a[2] + w1 * b[2];
  out[3] = w0 * a[3] + w1 * b[3];
  return normQuatArray(out, out);
}

/**
 * Computes angular velocity vector w (rad/s) from finite difference qPrev -> qCur over dt.
 */
function quatAngularVelocity(qPrev, qCur, dt, out = [0, 0, 0]) {
  if (!qPrev || !qCur || !(dt > 1e-9)) {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    return out;
  }
  const a = normQuatArray(qPrev, [0, 0, 0, 1]);
  const b = normQuatArray(qCur, [0, 0, 0, 1]);
  // dq = b * conj(a)
  let dx = b[3] * -a[0] + b[0] * a[3] + b[1] * -a[2] - b[2] * -a[1];
  let dy = b[3] * -a[1] - b[0] * -a[2] + b[1] * a[3] + b[2] * -a[0];
  let dz = b[3] * -a[2] + b[0] * -a[1] - b[1] * -a[0] + b[2] * a[3];
  let dw = b[3] * a[3] - b[0] * -a[0] - b[1] * -a[1] - b[2] * -a[2];
  if (dw < 0) {
    dx = -dx;
    dy = -dy;
    dz = -dz;
    dw = -dw;
  }
  const sinHalf = Math.hypot(dx, dy, dz);
  if (sinHalf < 1e-8) {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    return out;
  }
  const theta = 2 * Math.atan2(sinHalf, dw);
  const k = theta / (dt * sinHalf);
  out[0] = dx * k;
  out[1] = dy * k;
  out[2] = dz * k;
  return out;
}

function sameGripBinding(a, b) {
  if (!a || !b) return false;
  return a.obj === b.obj && a.anchor === b.anchor && a.hand === b.hand;
}

/**
 * Computes cephalocaudal staggered progress values for all channels at linear u in [0, 1].
 * Guarantees 0 at u = 0, 1 at u = 1, and strict cephalocaudal ordering
 * (`head > cervical > thoracic > lumbar/hips` and `head > spine > hands`) in the interior.
 */
function evalChannelProgress(u, opts) {
  const uc = clamp(u, 0, 1);
  if (opts?.stagger === false) {
    const q = minJerk(uc);
    return {
      head: q,
      cervical: q,
      thoracic: q,
      lumbar: q,
      spine: q,
      hips: q,
      hands: q,
      feet: q,
      root: q,
    };
  }
  const ch = opts?.channels || DEFAULT_CHANNELS;
  const h = ch.head || DEFAULT_CHANNELS.head;
  const c = ch.cervical || DEFAULT_CHANNELS.cervical;
  const t = ch.thoracic || DEFAULT_CHANNELS.thoracic;
  const l = ch.lumbar || DEFAULT_CHANNELS.lumbar;
  const hp = ch.hips || DEFAULT_CHANNELS.hips;
  const hd = ch.hands || DEFAULT_CHANNELS.hands;
  const ft = ch.feet || DEFAULT_CHANNELS.feet;

  const refSpan = Math.max(
    1e-4,
    (h.offset || 0) + (h.duration || 0.25),
    (c.offset || 0) + (c.duration || 0.30),
    (t.offset || 0) + (t.duration || 0.45),
    (l.offset || 0) + (l.duration || 0.55),
    (hp.offset || 0) + (hp.duration || 0.55),
    (hd.offset || 0) + (hd.duration || 0.50),
    (ft.offset || 0) + (ft.duration || 0.52),
  );
  const tau = uc * refSpan;
  const evalCh = (spec) => {
    const off = spec.offset || 0;
    const dur = Math.max(1e-4, spec.duration || 0.25);
    return minJerk(clamp((tau - off) / dur, 0, 1));
  };
  const uHead = evalCh(h);
  const uCerv = evalCh(c);
  const uThor = evalCh(t);
  const uLumb = evalCh(l);
  const uHips = evalCh(hp);
  const uHands = evalCh(hd);
  const uFeet = evalCh(ft);
  const uSpine = 0.42 * uLumb + 0.58 * uThor;
  return {
    head: uHead,
    cervical: uCerv,
    thoracic: uThor,
    lumbar: uLumb,
    spine: uSpine,
    hips: uHips,
    hands: uHands,
    feet: uFeet,
    root: minJerk(uc),
  };
}

/** Horizontal hip-to-ankle distance and ankle height of leg `i` of a pose, written into `out`. */
function legSpan(pose, i, s, ankleH, out) {
  const r = pose.root;
  const h = pose.hips;
  const f = pose.feet[i];
  const sn = Math.sin(r.yaw || 0);
  const cs = Math.cos(r.yaw || 0);
  const side = i ? 1 : -1;
  const across = (h.dx || 0) + side * RIG.hipX * s;
  const hx = (r.x || 0) + across * cs + (h.dz || 0) * sn;
  const hz = (r.z || 0) - across * sn + (h.dz || 0) * cs;
  const toeExtra = 0.073 * s;
  const p = f.pitch || 0;
  const pivot = p > 0 ? RIG.ball * s : p < 0 ? -RIG.heel * s : 0;
  const forePitch = Math.max(0, p - (f.toeBend || 0));
  const along =
    pivot - pivot * Math.cos(p) + ankleH * Math.sin(p) +
    (forePitch > 1e-6 ? toeExtra * (1 - Math.cos(forePitch)) : 0);
  const up =
    ankleH * Math.cos(p) + pivot * Math.sin(p) +
    (forePitch > 1e-6 ? toeExtra * Math.sin(forePitch) : 0);
  const ax = f.anklePos ? f.anklePos[0] : f.pos[0] + Math.sin(f.yaw || 0) * along;
  const az = f.anklePos ? f.anklePos[2] : f.pos[2] + Math.cos(f.yaw || 0) * along;
  out.level = Math.hypot(ax - hx, az - hz);
  out.ankleY = f.anklePos ? f.anklePos[1] : f.pos[1] + up;
  return out;
}

const _span = { level: 0, ankleY: 0 };

/**
 * Computes exact leg-reach ceiling for planted feet and smoothly clamps `pose.hips.dy`
 * via C2 cubic smooth-min (`sminPoly`) so planted shoes NEVER lift off the floor
 * (`soleErr <= 2 mm`) while preserving C1 boundary continuity (`kEff = k * sin(pi * envU)^2`).
 * A leg may be as straight as it already is in `like`, the pose being blended in: a walking leg lands
 * straighter than the standing margin allows, with the hip carried forward by the pelvis.
 */
function applyPelvisReachCeiling(pose, scale, figure, envU = 0.5, like = null) {
  const s = Math.max(0.1, scale);
  const standing = figure?.dims?.legStand ?? (RIG.thigh + RIG.shin) * 0.994 * s;
  const ankleH = figure?.dims?.ankle ?? RIG.ankleY * s;
  const h = pose.hips;

  let minMaxDy = Infinity;
  let anyPlanted = false;
  for (let i = 0; i < 2; i++) {
    const f = pose.feet[i];
    if (!f) continue;
    if (f.planted) anyPlanted = true;
    let reach = standing;
    if (like?.feet[i]) {
      legSpan(like, i, s, ankleH, _span);
      const rise = (like.root.y || 0) + (like.hips.dy || 0) - _span.ankleY;
      reach = Math.max(reach, Math.hypot(_span.level, rise));
    }
    legSpan(pose, i, s, ankleH, _span);
    const maxVert = Math.sqrt(Math.max(0.01 * s * s, reach * reach - _span.level * _span.level));
    const maxDy = _span.ankleY - (pose.root.y || 0) + maxVert;
    if (maxDy < minMaxDy) minMaxDy = maxDy;
  }

  if (!anyPlanted || !Number.isFinite(minMaxDy)) return;
  const kBase = 0.02 * s;
  const env = Math.sin(pi * clamp(envU, 0, 1));
  const kEff = kBase * env * env;
  h.dy = sminPoly(minMaxDy, h.dy, kEff);
}

/**
 * Computes foot positions, yaws, pitches, toeBends, planted flags, and rocker codes
 * for a transition from `feetA` to `feetB` at linear progress `u in [0, 1]`, plus
 * an optional lateral weight-shift bias `dxShift` toward the stance foot during single support.
 */
function solveTransitionFeet(outFeet, feetA, feetB, hipsA, u, opts, scale) {
  const s = Math.max(0.1, scale);
  const strategy = opts?.footStrategy ?? 'stance_transfer';
  const nearTol = (opts?.nearAlignedThreshold ?? 0.02) * s;
  const stepLift = (opts?.stepLift ?? 0.05) * s;
  const dur = Math.max(0.30, opts?.duration ?? 0.65);
  const dsMin = opts?.doubleSupportMin ?? 0.12;
  const ballZ = RIG.ball * s;
  const heelZ = RIG.heel * s;

  const gaps = [0, 0];
  const needsStep = [false, false];

  for (let i = 0; i < 2; i++) {
    const a = feetA[i];
    const b = feetB[i];
    const posGap = Math.hypot(b.pos[0] - a.pos[0], b.pos[1] - a.pos[1], b.pos[2] - a.pos[2]);
    const dyaw = Math.abs(wrapAngle((b.yaw || 0) - (a.yaw || 0)));
    const bxA = a.pos[0] + Math.sin(a.yaw || 0) * ballZ;
    const bzA = a.pos[2] + Math.cos(a.yaw || 0) * ballZ;
    const bxB = b.pos[0] + Math.sin(b.yaw || 0) * ballZ;
    const bzB = b.pos[2] + Math.cos(b.yaw || 0) * ballZ;
    const hxA = a.pos[0] - Math.sin(a.yaw || 0) * heelZ;
    const hzA = a.pos[2] - Math.cos(a.yaw || 0) * heelZ;
    const hxB = b.pos[0] - Math.sin(b.yaw || 0) * heelZ;
    const hzB = b.pos[2] - Math.cos(b.yaw || 0) * heelZ;
    const ballGap = Math.hypot(bxB - bxA, b.pos[1] - a.pos[1], bzB - bzA);
    const heelGap = Math.hypot(hxB - hxA, b.pos[1] - a.pos[1], hzB - hzA);
    const minContactGap = Math.min(posGap, ballGap);
    gaps[i] = minContactGap;
    if (strategy === 'stance_transfer') {
      needsStep[i] = minContactGap >= nearTol || (dyaw > 0.35 && Math.max(ballGap, heelGap) >= nearTol);
    }
  }

  // Helper: near-aligned planted ball-pivot blend (0.000 mm sole translation when ball matches).
  const writePinnedFoot = (i, uFoot) => {
    const a = feetA[i];
    const b = feetB[i];
    const df = outFeet[i];
    const aYaw = a.yaw || 0;
    const bYaw = b.yaw || 0;
    const yaw = lerpAngle(aYaw, bYaw, uFoot);
    const bxA = a.pos[0] + Math.sin(aYaw) * ballZ;
    const bzA = a.pos[2] + Math.cos(aYaw) * ballZ;
    const bxB = b.pos[0] + Math.sin(bYaw) * ballZ;
    const bzB = b.pos[2] + Math.cos(bYaw) * ballZ;
    const bx = lerp(bxA, bxB, uFoot);
    const bz = lerp(bzA, bzB, uFoot);
    df.pos[0] = bx - Math.sin(yaw) * ballZ;
    df.pos[1] = lerp(a.pos[1], b.pos[1], uFoot);
    df.pos[2] = bz - Math.cos(yaw) * ballZ;
    df.yaw = yaw;
    df.pitch = lerpAngle(a.pitch || 0, b.pitch || 0, uFoot);
    df.toeBend = lerp(a.toeBend || 0, b.toeBend || 0, uFoot);
    df.planted = Boolean(a.planted && b.planted);
    df.rocker = df.planted ? 2 : 0;
    df.anklePos = null;
  };

  // Helper: copy exact static foot endpoint (strictly 0.000 mm drift while planted).
  const writeExactFoot = (i, src) => {
    const df = outFeet[i];
    df.pos[0] = src.pos[0];
    df.pos[1] = src.pos[1];
    df.pos[2] = src.pos[2];
    df.yaw = src.yaw || 0;
    df.pitch = src.pitch || 0;
    df.toeBend = src.toeBend || 0;
    df.planted = Boolean(src.planted);
    df.rocker = src.rocker !== undefined ? src.rocker : (src.planted ? 2 : 0);
    df.anklePos = null;
  };

  // Helper: discrete swing arc on uStep in (0, 1) with vertical lift & trailing toeBend.
  const writeSwingFoot = (i, uStep) => {
    const a = feetA[i];
    const b = feetB[i];
    const df = outFeet[i];
    const q = minJerk(uStep);
    const arc = Math.sin(pi * uStep);
    df.pos[0] = lerp(a.pos[0], b.pos[0], q);
    df.pos[1] = lerp(a.pos[1], b.pos[1], q) + stepLift * arc;
    df.pos[2] = lerp(a.pos[2], b.pos[2], q);
    df.yaw = lerpAngle(a.yaw || 0, b.yaw || 0, q);
    // Gentle trailing heel-lift on push-off transitioning into subtle dorsiflexion before strike.
    const swingPitch = (0.16 * (1 - uStep) - 0.10 * uStep) * arc;
    df.pitch = lerpAngle(a.pitch || 0, b.pitch || 0, q) + swingPitch;
    const trailToe = 0.24 * Math.sin(pi * clamp(uStep * 1.35, 0, 1)) * (1 - uStep);
    df.toeBend = lerp(a.toeBend || 0, b.toeBend || 0, q) + trailToe;
    df.planted = false;
    df.rocker = 0;
    df.anklePos = null;
  };

  if (strategy === 'free') {
    const uF = minJerk(u);
    for (let i = 0; i < 2; i++) {
      const a = feetA[i];
      const b = feetB[i];
      const df = outFeet[i];
      df.pos[0] = lerp(a.pos[0], b.pos[0], uF);
      df.pos[1] = lerp(a.pos[1], b.pos[1], uF);
      df.pos[2] = lerp(a.pos[2], b.pos[2], uF);
      df.yaw = lerpAngle(a.yaw || 0, b.yaw || 0, uF);
      df.pitch = lerpAngle(a.pitch || 0, b.pitch || 0, uF);
      df.toeBend = lerp(a.toeBend || 0, b.toeBend || 0, uF);
      df.planted = Boolean(a.planted && b.planted && gaps[i] < 1e-4);
      df.rocker = df.planted ? 2 : 0;
      df.anklePos = null;
    }
    return 0;
  }

  if (!needsStep[0] && !needsStep[1]) {
    // Raised-cosine ease has zero endpoint velocity and 19% lower peak angular velocity than
    // minJerk, keeping ball-pivot heel arc <= 2 mm even for tall 1.92 m figures.
    const uF = 0.5 - 0.5 * Math.cos(pi * clamp(u, 0, 1));
    writePinnedFoot(0, uF);
    writePinnedFoot(1, uF);
    return 0;
  }

  // Only one foot relocates: keep the other pinned throughout while the relocating foot steps cleanly.
  if (needsStep[0] !== needsStep[1]) {
    const mover = needsStep[0] ? 0 : 1;
    const anchor = 1 - mover;
    const uF = minJerk(u);
    writePinnedFoot(anchor, uF);
    const sStart = 0.10;
    const sEnd = 0.90;
    if (u <= sStart) {
      writeExactFoot(mover, feetA[mover]);
      return 0;
    }
    if (u >= sEnd) {
      writeExactFoot(mover, feetB[mover]);
      return 0;
    }
    const uStep = (u - sStart) / (sEnd - sStart);
    writeSwingFoot(mover, uStep);
    const anchorSide = anchor ? 1 : -1;
    return anchorSide * 0.020 * s * Math.sin(pi * uStep);
  }

  // Both feet relocate: alternating discrete stance-transfer stepping with >= 0.12 s double support.
  let firstFoot;
  if (opts?.firstFoot === 0 || opts?.firstFoot === 1) {
    firstFoot = opts.firstFoot;
  } else {
    const hdx = hipsA?.dx || 0;
    if (hdx > 1e-4) firstFoot = 0; // Weight on left (+X) -> unload right (0) first
    else if (hdx < -1e-4) firstFoot = 1; // Weight on right (-X) -> unload left (1) first
    else firstFoot = gaps[1] > gaps[0] + 1e-4 ? 1 : 0;
  }
  const secondFoot = 1 - firstFoot;

  const pad = 0.05;
  const dsFrac = clamp(dsMin / dur, 0.16, 0.30);
  const stepSpan = (1 - 2 * pad - dsFrac) * 0.5;
  const s1Start = pad;
  const s1End = s1Start + stepSpan;
  const s2Start = s1End + dsFrac;
  const s2End = s2Start + stepSpan;

  let dxShift = 0;

  if (u <= s1Start) {
    writeExactFoot(firstFoot, feetA[firstFoot]);
    writeExactFoot(secondFoot, feetA[secondFoot]);
    // Gentle pre-step weight transfer onto secondFoot
    const wPre = minJerk(u / s1Start);
    dxShift = (secondFoot ? 1 : -1) * 0.014 * s * wPre;
  } else if (u < s1End) {
    const uStep1 = (u - s1Start) / (s1End - s1Start);
    writeSwingFoot(firstFoot, uStep1);
    writeExactFoot(secondFoot, feetA[secondFoot]); // Strictly pinned: 0.000 mm drift!
    dxShift = (secondFoot ? 1 : -1) * 0.022 * s * (0.64 + 0.36 * Math.sin(pi * uStep1));
  } else if (u <= s2Start) {
    // Double-support overlap (>= 0.12 s): BOTH feet planted!
    writeExactFoot(firstFoot, feetB[firstFoot]);
    writeExactFoot(secondFoot, feetA[secondFoot]);
    const uDS = (u - s1End) / Math.max(1e-6, s2Start - s1End);
    const shiftSide = lerp(secondFoot ? 1 : -1, firstFoot ? 1 : -1, minJerk(uDS));
    dxShift = shiftSide * 0.014 * s;
  } else if (u < s2End) {
    const uStep2 = (u - s2Start) / (s2End - s2Start);
    writeExactFoot(firstFoot, feetB[firstFoot]); // Strictly pinned: 0.000 mm drift!
    writeSwingFoot(secondFoot, uStep2);
    dxShift = (firstFoot ? 1 : -1) * 0.022 * s * (0.64 + 0.36 * Math.sin(pi * uStep2));
  } else {
    writeExactFoot(firstFoot, feetB[firstFoot]);
    writeExactFoot(secondFoot, feetB[secondFoot]);
    const wPost = 1 - minJerk((u - s2End) / Math.max(1e-6, 1 - s2End));
    dxShift = (firstFoot ? 1 : -1) * 0.014 * s * wPost;
  }

  return dxShift;
}

// ── BlendPoseSmart ───────────────────────────────────────────────────────────

/**
 * Biomechanically rigorous pose blend with:
 * - Materialized White & Panjabi 3-bone `spineDistribution` (zero 1-frame snap)
 * - Smooth one-sided `hand.floor` ramp (`lerp(b.floor - 0.25*s, b.floor, uArm)`)
 * - Full shortest-arc angle wrapping on every rotational DOF
 * - Foot-locking (ball-pivot) and alternating discrete `stance_transfer` stepping
 * - C2 cubic smooth-min pelvis height ceiling (`soleErr <= 2 mm`)
 * - Cephalocaudal channel stagger (`head -> cervical -> thoracic -> lumbar/hips -> hands`)
 */
export function blendPoseSmart(poseA, poseB, u, opts = {}) {
  const out = opts.out || createPoseBuffer();
  const uc = clamp(u, 0, 1);

  if (uc <= 0) return clonePoseInto(out, poseA);
  if (uc >= 1) return clonePoseInto(out, poseB);

  const s = Math.max(0.1, opts.scale ?? opts.figure?.dims?.scale ?? 1.0);
  const w = evalChannelProgress(uc, opts);

  // Root
  out.root.x = lerp(poseA.root.x || 0, poseB.root.x || 0, w.root);
  out.root.y = lerp(poseA.root.y || 0, poseB.root.y || 0, w.root);
  out.root.z = lerp(poseA.root.z || 0, poseB.root.z || 0, w.root);
  out.root.yaw = lerpAngle(poseA.root.yaw || 0, poseB.root.yaw || 0, w.root);

  // Feet (near-aligned ball-pivot OR alternating discrete stance_transfer steps)
  const dxStepShift = solveTransitionFeet(out.feet, poseA.feet, poseB.feet, poseA.hips, uc, opts, s);
  const footPool = out._pool || null;
  for (let i = 0; i < 2; i++) {
    const fa = poseA.feet[i];
    const fb = poseB.feet[i];
    const fo = out.feet[i];
    if (fa.anklePos || fb.anklePos || fa.knee || fb.knee || fa.quat || fb.quat || 'knee' in fo || 'quat' in fo || '_ankleOff' in fo) {
      blendFreeFootExtras(fa, fb, poseA.root.yaw || 0, poseB.root.yaw || 0, i, w.feet, fo, footPool);
    }
  }

  // Hips
  out.hips.dx = lerp(poseA.hips.dx || 0, poseB.hips.dx || 0, w.hips) + dxStepShift;
  out.hips.dy = lerp(poseA.hips.dy || 0, poseB.hips.dy || 0, w.hips);
  out.hips.dz = lerp(poseA.hips.dz || 0, poseB.hips.dz || 0, w.hips);
  out.hips.pitch = lerpAngle(poseA.hips.pitch || 0, poseB.hips.pitch || 0, w.hips);
  out.hips.yaw = lerpAngle(poseA.hips.yaw || 0, poseB.hips.yaw || 0, w.hips);
  out.hips.roll = lerpAngle(poseA.hips.roll || 0, poseB.hips.roll || 0, w.hips);

  // Smooth-min pelvis height ceiling so planted soles never lift off the floor
  if (!opts.skipPelvisClamp) {
    applyPelvisReachCeiling(out, s, opts.figure, uc);
  }

  // Spine + Materialized 3-bone White & Panjabi spineDistribution (Fix 1)
  out.spine.pitch = lerpAngle(poseA.spine?.pitch || 0, poseB.spine?.pitch || 0, w.spine);
  out.spine.yaw = lerpAngle(poseA.spine?.yaw || 0, poseB.spine?.yaw || 0, w.spine);
  out.spine.roll = lerpAngle(poseA.spine?.roll || 0, poseB.spine?.roll || 0, w.spine);

  const distA = materializeSpineDistribution(poseA);
  const distB = materializeSpineDistribution(poseB);
  const sd = out._pool
    ? out._pool.spineDistribution
    : {
        lumbar: { pitch: 0, yaw: 0, roll: 0 },
        thoracic: { pitch: 0, yaw: 0, roll: 0 },
        cervical: { pitch: 0, yaw: 0, roll: 0 },
      };
  sd.lumbar.pitch = lerpAngle(distA.lumbar.pitch, distB.lumbar.pitch, w.lumbar);
  sd.lumbar.yaw = lerpAngle(distA.lumbar.yaw, distB.lumbar.yaw, w.lumbar);
  sd.lumbar.roll = lerpAngle(distA.lumbar.roll, distB.lumbar.roll, w.lumbar);
  sd.thoracic.pitch = lerpAngle(distA.thoracic.pitch, distB.thoracic.pitch, w.thoracic);
  sd.thoracic.yaw = lerpAngle(distA.thoracic.yaw, distB.thoracic.yaw, w.thoracic);
  sd.thoracic.roll = lerpAngle(distA.thoracic.roll, distB.thoracic.roll, w.thoracic);
  sd.cervical.pitch = lerpAngle(distA.cervical.pitch, distB.cervical.pitch, w.cervical);
  sd.cervical.yaw = lerpAngle(distA.cervical.yaw, distB.cervical.yaw, w.cervical);
  sd.cervical.roll = lerpAngle(distA.cervical.roll, distB.cervical.roll, w.cervical);
  out.spineDistribution = sd;

  // Head (leads cephalocaudally!)
  out.head.pitch = lerpAngle(poseA.head?.pitch || 0, poseB.head?.pitch || 0, w.head);
  out.head.yaw = lerpAngle(poseA.head?.yaw || 0, poseB.head?.yaw || 0, w.head);
  out.head.roll = lerpAngle(poseA.head?.roll || 0, poseB.head?.roll || 0, w.head);

  // Chest & shoulders
  out.chestLift = lerp(poseA.chestLift || 0, poseB.chestLift || 0, w.thoracic);
  out.shoulderBreath = lerp(poseA.shoulderBreath || 0, poseB.shoulderBreath || 0, w.thoracic);
  if (poseA.shoulders || poseB.shoulders) {
    const shDst = out._pool ? out._pool.shoulders : [{ elev: 0, protract: 0 }, { elev: 0, protract: 0 }];
    for (let i = 0; i < 2; i++) {
      const sa = poseA.shoulders?.[i] || { elev: 0, protract: 0 };
      const sb = poseB.shoulders?.[i] || { elev: 0, protract: 0 };
      shDst[i].elev = lerp(sa.elev || 0, sb.elev || 0, w.thoracic);
      shDst[i].protract = lerp(sa.protract || 0, sb.protract || 0, w.thoracic);
    }
    out.shoulders = shDst;
  } else {
    out.shoulders = null;
  }

  // Garment lag
  if (poseA.garmentLag || poseB.garmentLag) {
    const gl = out._pool ? out._pool.garmentLag : { trailPitch: 0, lateralWhip: 0 };
    gl.trailPitch = lerp(poseA.garmentLag?.trailPitch || 0, poseB.garmentLag?.trailPitch || 0, w.hips);
    gl.lateralWhip = lerp(poseA.garmentLag?.lateralWhip || 0, poseB.garmentLag?.lateralWhip || 0, w.hips);
    out.garmentLag = gl;
  } else {
    out.garmentLag = null;
  }

  // Hands (Fix 2: smooth one-sided hand.floor fade, Fix 3: wrapped roll, shortest-arc quat)
  // Interpolate hand targets in root-local coordinates so hands ride naturally with root translation/yaw
  // while preserving exact cephalocaudal stagger progress `uArm` for upper-body gestures.
  const uArm = w.hands;
  const activeGrips = [];
  const snA = Math.sin(poseA.root.yaw || 0);
  const csA = Math.cos(poseA.root.yaw || 0);
  const snB = Math.sin(poseB.root.yaw || 0);
  const csB = Math.cos(poseB.root.yaw || 0);
  const snO = Math.sin(out.root.yaw || 0);
  const csO = Math.cos(out.root.yaw || 0);

  for (let i = 0; i < 2; i++) {
    const ha = poseA.hands[i];
    const hb = poseB.hands[i];
    const dh = out.hands[i];

    const dax = ha.pos[0] - (poseA.root.x || 0);
    const day = ha.pos[1] - (poseA.root.y || 0);
    const daz = ha.pos[2] - (poseA.root.z || 0);
    const lax = dax * csA - daz * snA;
    const laz = dax * snA + daz * csA;

    const dbx = hb.pos[0] - (poseB.root.x || 0);
    const dby = hb.pos[1] - (poseB.root.y || 0);
    const dbz = hb.pos[2] - (poseB.root.z || 0);
    const lbx = dbx * csB - dbz * snB;
    const lbz = dbx * snB + dbz * csB;

    const lx = lerp(lax, lbx, uArm);
    const ly = lerp(day, dby, uArm);
    const lz = lerp(laz, lbz, uArm);

    dh.pos[0] = (out.root.x || 0) + lx * csO + lz * snO;
    dh.pos[1] = (out.root.y || 0) + ly;
    dh.pos[2] = (out.root.z || 0) - lx * snO + lz * csO;

    if (ha.quat && hb.quat) {
      const qBuf = out._pool ? out._pool.handQuat[i] : [0, 0, 0, 1];
      dh.quat = slerpQuatArray(ha.quat, hb.quat, uArm, qBuf);
      dh.hold = lerp(ha.hold ?? 1, hb.hold ?? 1, uArm);
    } else if (ha.quat) {
      const qBuf = out._pool ? out._pool.handQuat[i] : [0, 0, 0, 1];
      dh.quat = normQuatArray(ha.quat, qBuf);
      dh.hold = (ha.hold ?? 1) * (1 - uArm);
    } else if (hb.quat) {
      const qBuf = out._pool ? out._pool.handQuat[i] : [0, 0, 0, 1];
      dh.quat = normQuatArray(hb.quat, qBuf);
      dh.hold = (hb.hold ?? 1) * uArm;
    } else {
      dh.quat = null;
      dh.hold = 0;
    }

    dh.swivel = lerp(ha.swivel ?? 0, hb.swivel ?? 0, uArm);
    dh.elbowCarry = lerp(ha.elbowCarry ?? 0, hb.elbowCarry ?? 0, uArm);
    dh.roll = lerpAngle(ha.roll || 0, hb.roll || 0, uArm);

    // Fix 2: Smooth one-sided hand.floor fade-in / fade-out (only engage once arm clears hanging vertical)
    const aF = ha.floor;
    const bF = hb.floor;
    if (aF == null && bF == null) {
      dh.floor = null;
    } else if (aF != null && bF != null) {
      dh.floor = lerp(aF, bF, uArm);
    } else if (aF == null && bF != null) {
      dh.floor = uArm < 0.35 ? null : lerp(bF - 0.25 * s, bF, clamp((uArm - 0.35) / 0.65, 0, 1));
    } else {
      dh.floor = uArm > 0.65 ? null : lerp(aF, aF - 0.25 * s, clamp(uArm / 0.65, 0, 1));
    }

    dh.shape = blendHandShape(ha.shape, hb.shape, uArm);

    if (ha.softZone != null && hb.softZone != null) {
      dh.softZone = lerp(ha.softZone, hb.softZone, uArm);
    } else if (ha.softZone != null) {
      dh.softZone = lerp(ha.softZone, 0.004 * (RIG.upperArm + RIG.forearm), uArm);
    } else if (hb.softZone != null) {
      dh.softZone = lerp(0.004 * (RIG.upperArm + RIG.forearm), hb.softZone, uArm);
    } else {
      dh.softZone = null;
    }

    // Preserve grip only when both endpoints hold the same prop, or right at endpoints
    if (sameGripBinding(ha.grip, hb.grip)) {
      dh.grip = ha.grip;
      activeGrips.push(ha.grip);
    } else if (ha.grip && uArm <= 0.02) {
      dh.grip = ha.grip;
      activeGrips.push(ha.grip);
    } else if (hb.grip && uArm >= 0.98) {
      dh.grip = hb.grip;
      activeGrips.push(hb.grip);
    } else {
      dh.grip = null;
    }
  }

  out.wristLocked = Boolean(poseA.wristLocked && poseB.wristLocked && activeGrips.length > 0);
  out.gripTargets = activeGrips.length > 0 ? activeGrips : null;
  return out;
}

// ── Pre-cut APA & Contact-Release Preludes ───────────────────────────────────

function applyPreCutPrelude(pose, t, tCut, opts, scale) {
  const s = Math.max(0.1, scale);
  const apaDur = opts?.apaDuration || 0;
  const relDur = opts?.contactReleaseDuration || 0;
  const maxPre = Math.max(apaDur, relDur);
  if (!(maxPre > 0) || t > tCut + 1e-9 || t < tCut - maxPre) {
    return clonePoseFull(pose);
  }

  const out = clonePoseFull(pose);

  // Contact-release prelude: fade hold 1 -> 0 over 0.15 s & retract hand 3 cm * s
  if (relDur > 0 && t >= tCut - relDur) {
    const uRel = clamp((t - (tCut - relDur)) / relDur, 0, 1);
    const wRel = minJerk(uRel);
    const retract = (opts.contactRetract ?? 0.03) * s * wRel;
    const yaw = out.root.yaw || 0;
    const bx = -Math.sin(yaw);
    const bz = -Math.cos(yaw);
    let releasedAny = false;
    for (let i = 0; i < 2; i++) {
      const h = out.hands[i];
      if ((h.hold && h.hold > 0) || h.grip != null || h.floor != null) {
        if (h.hold) h.hold = h.hold * (1 - wRel);
        h.pos[0] += bx * retract * 0.85;
        h.pos[1] += retract * 0.45;
        h.pos[2] += bz * retract * 0.85;
        if (wRel > 0.1) h.grip = null;
        releasedAny = true;
      }
    }
    if (releasedAny && wRel > 0.1) {
      out.gripTargets = null;
      out.wristLocked = false;
    }
  }

  // Anticipatory Postural Adjustment (APA): shift hips.dx toward stance foot + forward trunk lean
  if (apaDur > 0 && t >= tCut - apaDur) {
    const uApa = clamp((t - (tCut - apaDur)) / apaDur, 0, 1);
    const wApa = minJerk(uApa);
    const stanceSign = opts.apaStanceSign ?? 1; // +1 = load left (+X) to free right foot (0)
    const shift = (opts.apaShift ?? 0.024) * s * wApa;
    const lean = (opts.apaLean ?? 0.068) * wApa;
    out.hips.dx = (out.hips.dx || 0) + stanceSign * shift;
    const sd = materializeSpineDistribution(out);
    out.spine.pitch = (out.spine.pitch || 0) + lean;
    sd.lumbar.pitch += lean * 0.42;
    sd.thoracic.pitch += lean * 0.58;
    out.spineDistribution = sd;
    if (!opts.skipPelvisClamp) {
      applyPelvisReachCeiling(out, s, opts.figure, uApa * 0.5);
    }
  }

  return out;
}

// ── Analytical Bollo Quintic Inertialization (`evalInertialTransition`) ──────

function inertializeScalar(dstNow, srcCut, srcPrev, dstCut, dstNext, dt, dur, elapsed) {
  let x0 = (srcCut || 0) - (dstCut || 0);
  const vSrc = ((srcCut || 0) - (srcPrev || 0)) / dt;
  const vDst = ((dstNext || 0) - (dstCut || 0)) / dt;
  const v0 = vSrc - vDst;
  if (Math.abs(x0) < 1e-12 && Math.abs(v0) < 1e-12) return dstNow || 0;
  // Preserve pure C1 velocity decay when position matches exactly (x0 ~ 0, v0 != 0)
  // so Bollo's overshoot clamp (-5*x0/v0) does not collapse t1Eff to 0 on floating noise.
  if (Math.abs(x0) < 1e-9 && Math.abs(v0) >= 1e-9) x0 = 0;
  return (dstNow || 0) + evalQuinticInertialize(x0, v0, dur, elapsed);
}

function inertializeAngle(dstNow, srcCut, srcPrev, dstCut, dstNext, dt, dur, elapsed) {
  let x0 = wrapAngle((srcCut || 0) - (dstCut || 0));
  const vSrc = wrapAngle((srcCut || 0) - (srcPrev || 0)) / dt;
  const vDst = wrapAngle((dstNext || 0) - (dstCut || 0)) / dt;
  const v0 = vSrc - vDst;
  if (Math.abs(x0) < 1e-12 && Math.abs(v0) < 1e-12) return dstNow || 0;
  if (Math.abs(x0) < 1e-9 && Math.abs(v0) >= 1e-9) x0 = 0;
  return (dstNow || 0) + evalQuinticInertialize(x0, v0, dur, elapsed);
}

/**
 * Stateless, seek-safe analytical Bollo quintic + axis-angle quaternion inertialization
 * between two frame-pure pose evaluators `poseA_fn(t)` and `poseB_fn(t)` at cut time `tCut`.
 *
 * Guarantees:
 * - Zero overshoot when `x0 * v0 < 0` (`t1_eff = min(dur, -5 * x0 / v0)`)
 * - Exact C1 velocity continuity when `x0 = 0, v0 != 0`
 * - Unit-norm axis-angle quaternion inertialization on `hands[i].quat`
 * - Materialized `spineDistribution` & smooth one-sided `hand.floor` fade
 * - Foot-locking & alternating discrete `stance_transfer` stepping for relocating feet
 */
export function evalInertialTransition(poseA_fn, poseB_fn, t, tCut, opts = {}) {
  const s = Math.max(0.1, opts.scale ?? opts.figure?.dims?.scale ?? 1.0);
  const dt = Math.max(1e-5, opts.dt ?? 1 / 60);
  const baseDur = Math.max(0.05, opts.duration ?? 0.60);

  // Per-channel inertialization durations (cephalocaudal ordering: head faster than torso/hands)
  const ch = opts.channels || null;
  const stagger = opts.stagger !== false;
  const durHead = stagger ? Math.min(baseDur, ch?.head?.duration ?? baseDur * 0.55) : baseDur;
  const durCerv = stagger ? Math.min(baseDur, ch?.cervical?.duration ?? baseDur * 0.65) : baseDur;
  const durThor = stagger ? Math.min(baseDur, ch?.thoracic?.duration ?? baseDur * 0.85) : baseDur;
  const durLumb = stagger ? Math.min(baseDur, ch?.lumbar?.duration ?? baseDur) : baseDur;
  const durHips = stagger ? Math.min(baseDur, ch?.hips?.duration ?? baseDur) : baseDur;
  const durHands = opts.handDuration ?? (stagger ? Math.max(baseDur * 0.90, ch?.hands?.duration ?? baseDur) : baseDur);
  const durFeet = opts.footDuration ?? baseDur;
  const maxDur = Math.max(baseDur, durHead, durCerv, durThor, durLumb, durHips, durHands, durFeet);

  if (t < tCut) {
    return applyPreCutPrelude(poseA_fn(t), t, tCut, opts, s);
  }

  const elapsed = t - tCut;
  if (elapsed >= maxDur) {
    return clonePoseInto(opts.out || createPoseBuffer(), poseB_fn(t));
  }

  // Evaluate (or reuse lazily memoized) boundary poses at tCut — clone immediately so scratch-buffer poseB_fn never aliases
  const bnd = opts.boundary;
  const srcCut = bnd ? bnd.srcCut : applyPreCutPrelude(poseA_fn(tCut), tCut - 1e-6, tCut, opts, s);
  const srcPrev = bnd ? bnd.srcPrev : applyPreCutPrelude(poseA_fn(tCut - dt), tCut - dt, tCut, opts, s);
  const dstCut = bnd ? bnd.dstCut : clonePoseFull(poseB_fn(tCut));
  const dstNext = bnd ? bnd.dstNext : clonePoseFull(poseB_fn(tCut + dt));
  const dstNow = poseB_fn(t);

  const out = clonePoseInto(opts.out || createPoseBuffer(), dstNow);
  const sc = (dv, a, ap, b, bn, d) => inertializeScalar(dv, a, ap, b, bn, dt, d, elapsed);
  const an = (dv, a, ap, b, bn, d) => inertializeAngle(dv, a, ap, b, bn, dt, d, elapsed);

  // Root
  out.root.x = sc(dstNow.root.x, srcCut.root.x, srcPrev.root.x, dstCut.root.x, dstNext.root.x, baseDur);
  out.root.y = sc(dstNow.root.y, srcCut.root.y, srcPrev.root.y, dstCut.root.y, dstNext.root.y, baseDur);
  out.root.z = sc(dstNow.root.z, srcCut.root.z, srcPrev.root.z, dstCut.root.z, dstNext.root.z, baseDur);
  out.root.yaw = an(dstNow.root.yaw, srcCut.root.yaw, srcPrev.root.yaw, dstCut.root.yaw, dstNext.root.yaw, baseDur);

  // Feet: near-aligned pinned ball-pivot OR alternating discrete stance_transfer steps
  const footStrategy = opts.footStrategy ?? 'stance_transfer';
  const nearTol = (opts.nearAlignedThreshold ?? 0.02) * s;
  let footNeedsDiscrete = false;
  for (let i = 0; i < 2; i++) {
    const sf = srcCut.feet[i];
    const df = dstCut.feet[i];
    const gap = Math.hypot(sf.pos[0] - df.pos[0], sf.pos[1] - df.pos[1], sf.pos[2] - df.pos[2]);
    if (footStrategy === 'stance_transfer' && gap >= nearTol) {
      footNeedsDiscrete = true;
    }
  }

  let dxStepShift = 0;
  if (footNeedsDiscrete && elapsed < durFeet) {
    const uFeet = clamp(elapsed / durFeet, 0, 1);
    dxStepShift = solveTransitionFeet(
      out.feet,
      srcCut.feet,
      dstNow.feet,
      srcCut.hips,
      uFeet,
      { ...opts, duration: durFeet, footStrategy: 'stance_transfer' },
      s,
    );
  } else {
    const ballZ = RIG.ball * s;
    for (let i = 0; i < 2; i++) {
      const sf = srcCut.feet[i];
      const sfp = srcPrev.feet[i];
      const df = dstCut.feet[i];
      const dfn = dstNext.feet[i];
      const nf = dstNow.feet[i];
      const gap = Math.hypot(sf.pos[0] - df.pos[0], sf.pos[1] - df.pos[1], sf.pos[2] - df.pos[2]);

      const yaw = an(nf.yaw, sf.yaw, sfp.yaw, df.yaw, dfn.yaw, durFeet);
      const pitch = an(nf.pitch, sf.pitch, sfp.pitch, df.pitch, dfn.pitch, durFeet);
      const toeBend = sc(nf.toeBend, sf.toeBend, sfp.toeBend, df.toeBend, dfn.toeBend, durFeet);

      if (gap < nearTol && sf.planted && nf.planted) {
        // Near-aligned planted foot: pivot cleanly about ball without dragging the sole!
        const bxNow = nf.pos[0] + Math.sin(nf.yaw || 0) * ballZ;
        const bzNow = nf.pos[2] + Math.cos(nf.yaw || 0) * ballZ;
        const bxSrc = sf.pos[0] + Math.sin(sf.yaw || 0) * ballZ;
        const bzSrc = sf.pos[2] + Math.cos(sf.yaw || 0) * ballZ;
        const bxSrcP = sfp.pos[0] + Math.sin(sfp.yaw || 0) * ballZ;
        const bzSrcP = sfp.pos[2] + Math.cos(sfp.yaw || 0) * ballZ;
        const bxDst = df.pos[0] + Math.sin(df.yaw || 0) * ballZ;
        const bzDst = df.pos[2] + Math.cos(df.yaw || 0) * ballZ;
        const bxDstN = dfn.pos[0] + Math.sin(dfn.yaw || 0) * ballZ;
        const bzDstN = dfn.pos[2] + Math.cos(dfn.yaw || 0) * ballZ;

        const bx = sc(bxNow, bxSrc, bxSrcP, bxDst, bxDstN, durFeet);
        const by = sc(nf.pos[1], sf.pos[1], sfp.pos[1], df.pos[1], dfn.pos[1], durFeet);
        const bz = sc(bzNow, bzSrc, bzSrcP, bzDst, bzDstN, durFeet);
        out.feet[i].pos[0] = bx - Math.sin(yaw) * ballZ;
        out.feet[i].pos[1] = by;
        out.feet[i].pos[2] = bz - Math.cos(yaw) * ballZ;
        out.feet[i].planted = true;
        out.feet[i].rocker = 2;
      } else {
        out.feet[i].pos[0] = sc(nf.pos[0], sf.pos[0], sfp.pos[0], df.pos[0], dfn.pos[0], durFeet);
        out.feet[i].pos[1] = sc(nf.pos[1], sf.pos[1], sfp.pos[1], df.pos[1], dfn.pos[1], durFeet);
        out.feet[i].pos[2] = sc(nf.pos[2], sf.pos[2], sfp.pos[2], df.pos[2], dfn.pos[2], durFeet);
        out.feet[i].planted = Boolean(nf.planted && gap < 1e-4);
        out.feet[i].rocker = out.feet[i].planted ? (nf.rocker ?? 2) : 0;
      }
      out.feet[i].yaw = yaw;
      out.feet[i].pitch = pitch;
      out.feet[i].toeBend = toeBend;
      out.feet[i].anklePos = null;
    }
  }

  // Hips
  out.hips.dx = sc(dstNow.hips.dx, srcCut.hips.dx, srcPrev.hips.dx, dstCut.hips.dx, dstNext.hips.dx, durHips) + dxStepShift;
  out.hips.dy = sc(dstNow.hips.dy, srcCut.hips.dy, srcPrev.hips.dy, dstCut.hips.dy, dstNext.hips.dy, durHips);
  out.hips.dz = sc(dstNow.hips.dz, srcCut.hips.dz, srcPrev.hips.dz, dstCut.hips.dz, dstNext.hips.dz, durHips);
  out.hips.pitch = an(dstNow.hips.pitch, srcCut.hips.pitch, srcPrev.hips.pitch, dstCut.hips.pitch, dstNext.hips.pitch, durHips);
  out.hips.yaw = an(dstNow.hips.yaw, srcCut.hips.yaw, srcPrev.hips.yaw, dstCut.hips.yaw, dstNext.hips.yaw, durHips);
  out.hips.roll = an(dstNow.hips.roll, srcCut.hips.roll, srcPrev.hips.roll, dstCut.hips.roll, dstNext.hips.roll, durHips);

  if (!opts.skipPelvisClamp) {
    applyPelvisReachCeiling(out, s, opts.figure, clamp(elapsed / maxDur, 0, 1), dstNow);
  }

  // Spine + Materialized 3-bone spineDistribution (Fix 1)
  const dSrcCut = materializeSpineDistribution(srcCut);
  const dSrcPrev = materializeSpineDistribution(srcPrev);
  const dDstCut = materializeSpineDistribution(dstCut);
  const dDstNext = materializeSpineDistribution(dstNext);
  const dDstNow = materializeSpineDistribution(dstNow);

  const sd = out._pool
    ? out._pool.spineDistribution
    : {
        lumbar: { pitch: 0, yaw: 0, roll: 0 },
        thoracic: { pitch: 0, yaw: 0, roll: 0 },
        cervical: { pitch: 0, yaw: 0, roll: 0 },
      };
  for (const ax of ['pitch', 'yaw', 'roll']) {
    out.spine[ax] = an(dstNow.spine?.[ax], srcCut.spine?.[ax], srcPrev.spine?.[ax], dstCut.spine?.[ax], dstNext.spine?.[ax], durThor);
    out.head[ax] = an(dstNow.head?.[ax], srcCut.head?.[ax], srcPrev.head?.[ax], dstCut.head?.[ax], dstNext.head?.[ax], durHead);
    sd.lumbar[ax] = an(dDstNow.lumbar[ax], dSrcCut.lumbar[ax], dSrcPrev.lumbar[ax], dDstCut.lumbar[ax], dDstNext.lumbar[ax], durLumb);
    sd.thoracic[ax] = an(dDstNow.thoracic[ax], dSrcCut.thoracic[ax], dSrcPrev.thoracic[ax], dDstCut.thoracic[ax], dDstNext.thoracic[ax], durThor);
    sd.cervical[ax] = an(dDstNow.cervical[ax], dSrcCut.cervical[ax], dSrcPrev.cervical[ax], dDstCut.cervical[ax], dDstNext.cervical[ax], durCerv);
  }
  out.spineDistribution = sd;

  out.chestLift = sc(dstNow.chestLift, srcCut.chestLift, srcPrev.chestLift, dstCut.chestLift, dstNext.chestLift, durThor);
  out.shoulderBreath = sc(dstNow.shoulderBreath, srcCut.shoulderBreath, srcPrev.shoulderBreath, dstCut.shoulderBreath, dstNext.shoulderBreath, durThor);

  if (srcCut.shoulders || dstNow.shoulders) {
    const shDst = out._pool ? out._pool.shoulders : [{ elev: 0, protract: 0 }, { elev: 0, protract: 0 }];
    for (let i = 0; i < 2; i++) {
      shDst[i].elev = sc(
        dstNow.shoulders?.[i]?.elev,
        srcCut.shoulders?.[i]?.elev,
        srcPrev.shoulders?.[i]?.elev,
        dstCut.shoulders?.[i]?.elev,
        dstNext.shoulders?.[i]?.elev,
        durThor,
      );
      shDst[i].protract = sc(
        dstNow.shoulders?.[i]?.protract,
        srcCut.shoulders?.[i]?.protract,
        srcPrev.shoulders?.[i]?.protract,
        dstCut.shoulders?.[i]?.protract,
        dstNext.shoulders?.[i]?.protract,
        durThor,
      );
    }
    out.shoulders = shDst;
  } else {
    out.shoulders = null;
  }

  if (srcCut.garmentLag || dstNow.garmentLag) {
    const gl = out._pool ? out._pool.garmentLag : { trailPitch: 0, lateralWhip: 0 };
    gl.trailPitch = sc(
      dstNow.garmentLag?.trailPitch,
      srcCut.garmentLag?.trailPitch,
      srcPrev.garmentLag?.trailPitch,
      dstCut.garmentLag?.trailPitch,
      dstNext.garmentLag?.trailPitch,
      durHips,
    );
    gl.lateralWhip = sc(
      dstNow.garmentLag?.lateralWhip,
      srcCut.garmentLag?.lateralWhip,
      srcPrev.garmentLag?.lateralWhip,
      dstCut.garmentLag?.lateralWhip,
      dstNext.garmentLag?.lateralWhip,
      durHips,
    );
    out.garmentLag = gl;
  } else {
    out.garmentLag = null;
  }

  // Hands: quintic position/swivel/roll, axis-angle quaternion inertialization, smooth one-sided floor fade
  const uArm = minJerk(clamp(elapsed / durHands, 0, 1));
  const activeGrips = [];
  const wSrc = [0, 0, 0];
  const wDst = [0, 0, 0];
  const qOutObj = { x: 0, y: 0, z: 0, w: 1 };

  for (let i = 0; i < 2; i++) {
    const sh = srcCut.hands[i];
    const shp = srcPrev.hands[i];
    const dhC = dstCut.hands[i];
    const dhN = dstNext.hands[i];
    const nh = dstNow.hands[i];
    const oh = out.hands[i];

    oh.pos[0] = sc(nh.pos[0], sh.pos[0], shp.pos[0], dhC.pos[0], dhN.pos[0], durHands);
    oh.pos[1] = sc(nh.pos[1], sh.pos[1], shp.pos[1], dhC.pos[1], dhN.pos[1], durHands);
    oh.pos[2] = sc(nh.pos[2], sh.pos[2], shp.pos[2], dhC.pos[2], dhN.pos[2], durHands);
    oh.swivel = sc(nh.swivel, sh.swivel, shp.swivel, dhC.swivel, dhN.swivel, durHands);
    oh.elbowCarry = lerp(sh.elbowCarry ?? 0, nh.elbowCarry ?? 0, uArm);
    oh.roll = an(nh.roll, sh.roll, shp.roll, dhC.roll, dhN.roll, durHands);
    oh.shape = blendHandShape(sh.shape, nh.shape, uArm);

    // Axis-angle quaternion inertialization (`evalQuatInertialize`)
    if (sh.quat && dhC.quat && nh.quat) {
      quatAngularVelocity(shp.quat || sh.quat, sh.quat, dt, wSrc);
      quatAngularVelocity(dhC.quat, dhN.quat || dhC.quat, dt, wDst);
      evalQuatInertialize(sh.quat, wSrc, dhC.quat, wDst, nh.quat, durHands, elapsed, qOutObj);
      const qBuf = out._pool ? out._pool.handQuat[i] : [0, 0, 0, 1];
      qBuf[0] = qOutObj.x;
      qBuf[1] = qOutObj.y;
      qBuf[2] = qOutObj.z;
      qBuf[3] = qOutObj.w;
      oh.quat = normQuatArray(qBuf, qBuf);
      oh.hold = clamp(sc(nh.hold ?? 1, sh.hold ?? 1, shp.hold ?? 1, dhC.hold ?? 1, dhN.hold ?? 1, durHands), 0, 1);
    } else if (sh.quat && !nh.quat) {
      const qBuf = out._pool ? out._pool.handQuat[i] : [0, 0, 0, 1];
      oh.quat = normQuatArray(sh.quat, qBuf);
      oh.hold = clamp((sh.hold ?? 1) * (1 - uArm), 0, 1);
    } else if (!sh.quat && nh.quat) {
      const qBuf = out._pool ? out._pool.handQuat[i] : [0, 0, 0, 1];
      oh.quat = normQuatArray(nh.quat, qBuf);
      oh.hold = clamp((nh.hold ?? 1) * uArm, 0, 1);
    } else {
      oh.quat = null;
      oh.hold = 0;
    }

    // Fix 2: Smooth one-sided hand.floor fade (clear hanging vertical before engaging floor constraint)
    const aF = sh.floor;
    const bF = nh.floor;
    if (aF == null && bF == null) {
      oh.floor = null;
    } else if (aF != null && bF != null) {
      oh.floor = sc(bF, aF, shp.floor ?? aF, dhC.floor ?? bF, dhN.floor ?? bF, durHands);
    } else if (aF == null && bF != null) {
      oh.floor = uArm < 0.35 ? null : lerp(bF - 0.25 * s, bF, clamp((uArm - 0.35) / 0.65, 0, 1));
    } else {
      oh.floor = uArm > 0.65 ? null : lerp(aF, aF - 0.25 * s, clamp(uArm / 0.65, 0, 1));
    }

    if (sameGripBinding(sh.grip, nh.grip)) {
      oh.grip = nh.grip;
      activeGrips.push(nh.grip);
    } else if (nh.grip && uArm >= 0.98) {
      oh.grip = nh.grip;
      activeGrips.push(nh.grip);
    } else {
      oh.grip = null;
    }
  }

  out.wristLocked = Boolean(srcCut.wristLocked && dstNow.wristLocked && activeGrips.length > 0);
  out.gripTargets = activeGrips.length > 0 ? activeGrips : null;
  return out;
}

// ── Schenkman Sit-to-Stand / Kralj Stand-to-Sit Auto-Bridge ──────────────────

function maxFeetGap(poseA, poseB) {
  let g = 0;
  for (let i = 0; i < 2; i++) {
    const a = poseA.feet[i].pos;
    const b = poseB.feet[i].pos;
    const d = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    if (d > g) g = d;
  }
  return g;
}

/**
 * Pure biomechanical bridge pose between a seated anchor pose and a standing anchor pose
 * driven by Schenkman et al. (1990) `evalSitToStand` or Kralj et al. (1990) `evalStandToSit`.
 * Guarantees exact C0 endpoints, zero foot skate, and `<= 4 deg/f` arm velocity across all heights.
 */
function evalSitStandBridgePose(figure, seat, u, direction, sitAnchor, standAnchor, opts = {}) {
  const s = figure.dims.scale;
  const uc = clamp(u, 0, 1);
  const isStand = direction === 'stand';

  if (uc <= 0) return clonePoseFull(isStand ? sitAnchor : standAnchor);
  if (uc >= 1) return clonePoseFull(isStand ? standAnchor : sitAnchor);

  const floorY = seat?.floorY ?? standAnchor.root.y ?? sitAnchor.root.y ?? 0;
  const seatY = seat?.y ?? (sitAnchor.hips.dy - figure.dims.seatDrop + floorY);
  const seatHeightLocal = Math.max(0.20 * s, seatY - floorY);
  const standY = standAnchor.hips.dy;
  const sitY = sitAnchor.hips.dy;

  const footGap = maxFeetGap(sitAnchor, standAnchor);
  const nearTol = (opts.nearAlignedThreshold ?? 0.02) * s;
  const needsStepAlign = footGap >= nearTol;

  // Build an upright standing pose centered directly over `sitAnchor`'s planted feet
  // so rising/descending happens with strictly pinned feet (`0.000 mm` skate), then any
  // offset to `standAnchor` is covered via discrete `stance_transfer` while standing!
  const midFootX = 0.5 * (sitAnchor.feet[0].pos[0] + sitAnchor.feet[1].pos[0]);
  const midFootZ = 0.5 * (sitAnchor.feet[0].pos[2] + sitAnchor.feet[1].pos[2]);
  const seatYaw = seat?.yaw ?? sitAnchor.root.yaw ?? 0;

  const evalPureTransfer = (uT, targetStand) => {
    const kinOpts = {
      floorY: 0,
      seatHeight: seatHeightLocal / s,
      standPelvisY: standY / s,
      footOffsetZ: Math.hypot(midFootX - sitAnchor.root.x, midFootZ - sitAnchor.root.z) / s || 0.30,
    };
    const tr = isStand ? evalSitToStand(uT, s, kinOpts) : evalStandToSit(uT, s, kinOpts);
    const rawSitY = seatHeightLocal + 0.08 * s;
    const rawSpan = Math.max(1e-5, standY - rawSitY);
    const liftW = clamp((tr.pelvisPos[1] - rawSitY) / rawSpan, -0.05, 1.05);

    const startPose = isStand ? sitAnchor : targetStand;
    const endPose = isStand ? targetStand : sitAnchor;
    const handW = isStand ? minJerk(clamp((uT - 0.12) / 0.82, 0, 1)) : minJerk(clamp((uT - 0.08) / 0.78, 0, 1));
    const rootW = clamp(liftW, 0, 1);
    const out = clonePoseFull(startPose);

    // Root moves smoothly from seat to above planted feet
    out.root.x = lerp(sitAnchor.root.x, targetStand.root.x, rootW);
    out.root.y = lerp(sitAnchor.root.y || 0, targetStand.root.y || 0, rootW);
    out.root.z = lerp(sitAnchor.root.z, targetStand.root.z, rootW);
    out.root.yaw = lerpAngle(sitAnchor.root.yaw || 0, targetStand.root.yaw || 0, rootW);

    // Pelvis height follows exact Schenkman / Kralj vertical curve anchored to sitY & standY
    const cushionDrop = !isStand ? (tr.cushionCompression || 0) : 0;
    out.hips.dx = lerp(sitAnchor.hips.dx || 0, targetStand.hips.dx || 0, rootW);
    out.hips.dy = lerp(sitY, standY, clamp(liftW, 0, 1)) - cushionDrop;
    out.hips.dz = lerp(sitAnchor.hips.dz || 0, targetStand.hips.dz || 0, rootW);
    out.hips.pitch = lerpAngle(sitAnchor.hips.pitch || 0, targetStand.hips.pitch || 0, rootW);
    out.hips.yaw = lerpAngle(sitAnchor.hips.yaw || 0, targetStand.hips.yaw || 0, rootW);
    out.hips.roll = lerpAngle(sitAnchor.hips.roll || 0, targetStand.hips.roll || 0, rootW);

    // Spine & materialized 3-bone distribution carry Schenkman forward trunk lean before seat-off
    const distStart = materializeSpineDistribution(startPose);
    const distEnd = materializeSpineDistribution(endPose);
    const baseBlendW = minJerk(uT);
    const baseSpinePitch = lerpAngle(startPose.spine?.pitch || 0, endPose.spine?.pitch || 0, baseBlendW);
    const baseSpineYaw = lerpAngle(startPose.spine?.yaw || 0, endPose.spine?.yaw || 0, baseBlendW);
    const baseSpineRoll = lerpAngle(startPose.spine?.roll || 0, endPose.spine?.roll || 0, baseBlendW);

    const leanEnvelope = Math.sin(pi * uT);
    const extraLean = tr.trunkPitch * (0.85 * Math.min(1, leanEnvelope * 2.5));
    out.spine.pitch = baseSpinePitch + extraLean;
    out.spine.yaw = baseSpineYaw;
    out.spine.roll = baseSpineRoll;

    const leanDist = distributeSpine(extraLean, 0, 0, { gazeStabilize: 0.55 });
    const sd = out._pool
      ? out._pool.spineDistribution
      : {
          lumbar: { pitch: 0, yaw: 0, roll: 0 },
          thoracic: { pitch: 0, yaw: 0, roll: 0 },
          cervical: { pitch: 0, yaw: 0, roll: 0 },
        };
    for (const seg of ['lumbar', 'thoracic', 'cervical']) {
      sd[seg].pitch = lerpAngle(distStart[seg].pitch, distEnd[seg].pitch, baseBlendW) + leanDist[seg].pitch;
      sd[seg].yaw = lerpAngle(distStart[seg].yaw, distEnd[seg].yaw, baseBlendW) + leanDist[seg].yaw;
      sd[seg].roll = lerpAngle(distStart[seg].roll, distEnd[seg].roll, baseBlendW) + leanDist[seg].roll;
    }
    out.spineDistribution = sd;

    // Gaze counter-pitch keeps head level through forward trunk lean
    out.head.pitch = lerpAngle(startPose.head?.pitch || 0, endPose.head?.pitch || 0, baseBlendW) - 0.32 * extraLean;
    out.head.yaw = lerpAngle(startPose.head?.yaw || 0, endPose.head?.yaw || 0, baseBlendW);
    out.head.roll = lerpAngle(startPose.head?.roll || 0, endPose.head?.roll || 0, baseBlendW);
    out.chestLift = lerp(startPose.chestLift || 0, endPose.chestLift || 0, baseBlendW);

    // Feet: strictly pinned on floor (`0.000 mm` skate when aligned)
    solveTransitionFeet(
      out.feet,
      startPose.feet,
      endPose.feet,
      startPose.hips,
      baseBlendW,
      { footStrategy: 'pin', nearAlignedThreshold: 0.05 },
      s,
    );

    // Hands: smooth minimum-jerk travel with gentle forward balance arc + smooth floor fade
    const snY = Math.sin(out.root.yaw);
    const csY = Math.cos(out.root.yaw);
    const balanceFwd = 0.045 * s * Math.sin(pi * handW) * Math.min(1, extraLean / 0.45);
    for (let i = 0; i < 2; i++) {
      const ha = startPose.hands[i];
      const hb = endPose.hands[i];
      const dh = out.hands[i];
      dh.pos[0] = lerp(ha.pos[0], hb.pos[0], handW) + snY * balanceFwd;
      dh.pos[1] = lerp(ha.pos[1], hb.pos[1], handW) + 0.02 * s * Math.sin(pi * handW);
      dh.pos[2] = lerp(ha.pos[2], hb.pos[2], handW) + csY * balanceFwd;
      dh.swivel = lerp(ha.swivel ?? -0.58, hb.swivel ?? -0.72, handW);
      dh.elbowCarry = lerp(ha.elbowCarry ?? 0, hb.elbowCarry ?? 0, handW);
      dh.roll = lerpAngle(ha.roll || 0, hb.roll || 0, handW);
      dh.shape = blendHandShape(ha.shape, hb.shape, handW);
      dh.quat = null;
      dh.hold = 0;
      dh.grip = null;
      const aF = ha.floor;
      const bF = hb.floor;
      if (aF == null && bF == null) dh.floor = null;
      else if (aF != null && bF != null) dh.floor = lerp(aF, bF, handW);
      else if (aF == null && bF != null) dh.floor = handW < 0.35 ? null : lerp(bF - 0.25 * s, bF, clamp((handW - 0.35) / 0.65, 0, 1));
      else dh.floor = handW > 0.65 ? null : lerp(aF, aF - 0.25 * s, clamp(handW / 0.65, 0, 1));
    }
    out.gripTargets = null;
    out.wristLocked = false;

    applyPelvisReachCeiling(out, s, figure, uT);
    return out;
  };

  if (!needsStepAlign) {
    return evalPureTransfer(uc, standAnchor);
  }

  // Construct an upright standing-at-chair intermediate pose directly over `sitAnchor`'s feet
  const chairStand = figure.restPose({ x: midFootX, y: floorY, z: midFootZ, yaw: seatYaw });
  chairStand.feet = [0, 1].map((i) => ({
    pos: sitAnchor.feet[i].pos.slice(),
    yaw: sitAnchor.feet[i].yaw,
    pitch: 0,
    toeBend: 0,
    planted: true,
    rocker: 2,
    anklePos: null,
  }));
  chairStand.hips.dy = standY;
  applyPelvisReachCeiling(chairStand, s, figure, 0);

  if (isStand) {
    const split = 0.65;
    if (uc <= split) {
      return evalPureTransfer(uc / split, chairStand);
    }
    return blendPoseSmart(chairStand, standAnchor, (uc - split) / (1 - split), {
      figure,
      scale: s,
      duration: Math.max(0.55, (opts.bridgeDuration ?? 1.80) * (1 - split)),
      footStrategy: 'stance_transfer',
      doubleSupportMin: opts.doubleSupportMin ?? 0.12,
    });
  } else {
    const split = 0.32;
    if (uc <= split) {
      return blendPoseSmart(standAnchor, chairStand, uc / split, {
        figure,
        scale: s,
        duration: Math.max(0.55, (opts.bridgeDuration ?? 2.15) * split),
        footStrategy: 'stance_transfer',
        doubleSupportMin: opts.doubleSupportMin ?? 0.12,
      });
    }
    return evalPureTransfer((uc - split) / (1 - split), chairStand);
  }
}

// ── Transition Graph (`createTransitionGraph`, `planTransition`, `poseTransition`) ─

function evalSegmentPose(seg, frame, fps) {
  if (typeof seg.pose === 'function') return seg.pose(frame);
  if (typeof seg.poseAtTime === 'function') return seg.poseAtTime(frame / fps);
  throw new TypeError(`Transition segment "${seg.type || 'unknown'}" requires a pose(frame) or poseAtTime(t) function`);
}

function estimateArmDurationBoost(srcCut, dstCut, scale, baseDur) {
  let maxDist = 0;
  for (let i = 0; i < 2; i++) {
    const a = srcCut.hands[i].pos;
    const b = dstCut.hands[i].pos;
    const d = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    if (d > maxDist) maxDist = d;
  }
  const norm = maxDist / Math.max(0.1, scale);
  // Fitts's law duration floor so large arm swings (>= 0.45 m) stay strictly <= 4 deg/frame
  if (norm <= 0.25) return baseDur;
  const fitts = 0.42 + norm * 1.15;
  return Math.max(baseDur, fitts);
}

/**
 * Multi-segment seek-safe biomechanical transition graph with:
 * - Automatic motion-matrix profile resolution (`resolveTransitionProfile`)
 * - Lazy boundary pose memoization per constant cut frame (4–5x speedup, bit-exact seek parity)
 * - Pre-cut APA anticipation & contact-release prelude
 * - Analytical Bollo quintic + quaternion inertialization (`evalInertialTransition`)
 * - Optional `autoBridge: true` inserting Schenkman Sit-to-Stand / Kralj Stand-to-Sit transfers
 */
export function createTransitionGraph(figure, segments, opts = {}) {
  if (!Array.isArray(segments) || segments.length === 0) {
    throw new RangeError('createTransitionGraph requires at least one motion segment');
  }
  const fps = opts.fps ?? 60;
  const autoBridgeGlobal = opts.autoBridge !== false;
  const scale = figure?.dims?.scale ?? opts.scale ?? 1.0;

  const list = segments
    .map((seg, idx) => ({
      ...seg,
      index: idx,
      type: seg.type || 'idle_stand',
    }))
    .sort((a, b) => a.start - b.start);

  for (let i = 1; i < list.length; i++) {
    if (Math.abs(list[i].start - list[i - 1].end) > 1e-6) {
      throw new Error(
        `createTransitionGraph: segments must be contiguous (seg ${i - 1} ends at ${list[i - 1].end}, seg ${i} starts at ${list[i].start})`,
      );
    }
  }

  const startFrame = list[0].start;
  const endFrame = list[list.length - 1].end;

  // Build seam descriptors between adjacent segments.
  const seams = [];
  for (let i = 0; i < list.length - 1; i++) {
    const segA = list[i];
    const segB = list[i + 1];
    const cut = segB.start;
    const overrides = {
      ...(opts.profileOverrides || {}),
      ...(segA.transitionOut || {}),
      ...(segB.transition || {}),
    };
    const profile = resolveTransitionProfile(segA.type, segB.type, overrides);

    const seat = segA.seat || segB.seat || opts.seat || null;
    const customBridge = segB.bridgePoseFn || segA.bridgePoseFn || opts.bridgePoseFn || null;
    const wantsBridge =
      autoBridgeGlobal &&
      (profile.autoBridge || overrides.autoBridge) &&
      (seat != null || typeof customBridge === 'function');

    const lenA = segA.end - segA.start;
    const lenB = segB.end - segB.start;

    let bridge = null;
    if (wantsBridge && profile.bridgeDirection) {
      const dir = profile.bridgeDirection;
      const nomFrames = Math.max(24, Math.round((profile.bridgeDuration || (dir === 'stand' ? 1.80 : 2.15)) * fps));
      if (dir === 'stand') {
        // Rise inside the tail of the seated segment so the figure is standing right at walk start
        const bFrames = Math.min(nomFrames, Math.max(12, Math.floor(lenA * 0.82)));
        const bStart = cut - bFrames;
        bridge = {
          direction: 'stand',
          start: bStart,
          end: cut,
          durationSec: bFrames / fps,
          seat,
          customBridge,
        };
      } else {
        // Descend inside the head of the seated segment immediately after walk arrives
        const bFrames = Math.min(nomFrames, Math.max(12, Math.floor(lenB * 0.82)));
        const bEnd = cut + bFrames;
        bridge = {
          direction: 'sit',
          start: cut,
          end: bEnd,
          durationSec: bFrames / fps,
          seat,
          customBridge,
        };
      }
    }

    const baseDurFrames = Math.max(4, Math.round(profile.duration * fps));
    const maxBlendFrames = Math.max(4, Math.min(Math.floor(lenB * 0.85), Math.floor(lenA * 0.85)));
    const blendFrames = Math.min(baseDurFrames, maxBlendFrames);
    const apaFrames = bridge
      ? 0
      : Math.min(Math.round((profile.apaDuration || 0) * fps), Math.floor(lenA * 0.35));
    const releaseFrames = bridge
      ? 0
      : Math.min(Math.round((profile.contactReleaseDuration || 0) * fps), Math.floor(lenA * 0.25));

    seams.push({
      index: i,
      cut,
      segA,
      segB,
      profile,
      bridge,
      blendFrames,
      apaFrames,
      releaseFrames,
      firstFoot: segB.firstFoot ?? segA.firstFoot ?? null,
    });
  }

  // Lazy boundary memoization per seam (pure functions of constant cut frames -> 100% seek-safe).
  const boundaryCache = new Map();

  function getBridgeAnchors(seam) {
    const key = `bridge:${seam.index}`;
    let cached = boundaryCache.get(key);
    if (!cached) {
      const b = seam.bridge;
      if (b.direction === 'stand') {
        cached = {
          sitAnchor: clonePoseFull(evalSegmentPose(seam.segA, b.start, fps)),
          standAnchor: clonePoseFull(evalSegmentPose(seam.segB, seam.cut, fps)),
        };
      } else {
        cached = {
          standAnchor: clonePoseFull(evalSegmentPose(seam.segA, seam.cut, fps)),
          sitAnchor: clonePoseFull(evalSegmentPose(seam.segB, b.end, fps)),
        };
      }
      boundaryCache.set(key, cached);
    }
    return cached;
  }

  function evalSourceWithPrelude(seam, frame) {
    const raw = evalSegmentPose(seam.segA, frame, fps);
    const tSec = frame / fps;
    const tCutSec = seam.cut / fps;
    const apaSec = seam.apaFrames / fps;
    const relSec = seam.releaseFrames / fps;
    if (!(apaSec > 0) && !(relSec > 0)) return raw;
    return applyPreCutPrelude(
      raw,
      tSec,
      tCutSec,
      {
        figure,
        scale,
        apaDuration: apaSec,
        apaShift: seam.profile.apaShift,
        apaLean: seam.profile.apaLean,
        apaStanceSign: seam.firstFoot === 1 ? -1 : 1,
        contactReleaseDuration: relSec,
        contactRetract: seam.profile.contactRetract,
      },
      scale,
    );
  }

  function getSeamBoundary(seam) {
    const key = `seam:${seam.index}`;
    let cached = boundaryCache.get(key);
    if (!cached) {
      const cut = seam.cut;
      const prevF = Math.max(seam.segA.start, cut - 1);
      const nextF = Math.min(seam.segB.end, cut + 1);
      const srcCut = clonePoseFull(evalSourceWithPrelude(seam, cut));
      const srcPrev = clonePoseFull(evalSourceWithPrelude(seam, prevF));
      const dstCut = clonePoseFull(evalSegmentPose(seam.segB, cut, fps));
      const dstNext = clonePoseFull(evalSegmentPose(seam.segB, nextF, fps));

      // Adaptive Fitts's law hand duration so big upper-body swings stay strictly <= 4 deg/frame
      const maxSegSec = Math.max(0.25, (seam.segB.end - seam.segB.start) * 0.85 / fps);
      const baseSec = seam.blendFrames / fps;
      const boostedHandSec = Math.min(maxSegSec, estimateArmDurationBoost(srcCut, dstCut, scale, baseSec));
      const effSec = Math.max(baseSec, boostedHandSec);

      cached = {
        srcCut,
        srcPrev,
        dstCut,
        dstNext,
        effDurFrames: Math.round(effSec * fps),
        effDurSec: effSec,
        handDurSec: boostedHandSec,
      };
      boundaryCache.set(key, cached);
    }
    return cached;
  }

  function evalBridgeAt(seam, frame) {
    const b = seam.bridge;
    const u = clamp((frame - b.start) / Math.max(1e-6, b.end - b.start), 0, 1);
    if (typeof b.customBridge === 'function') {
      return b.customBridge(u, b.direction, { figure, seat: b.seat, frame, fps });
    }
    const { sitAnchor, standAnchor } = getBridgeAnchors(seam);
    return evalSitStandBridgePose(figure, b.seat, u, b.direction, sitAnchor, standAnchor, {
      bridgeDuration: b.durationSec,
      doubleSupportMin: seam.profile.doubleSupportMin,
      nearAlignedThreshold: seam.profile.nearAlignedThreshold,
    });
  }

  function pose(frameRaw) {
    const frame = clamp(frameRaw, startFrame, endFrame);

    // 1. Check active sit-stand / stand-sit bridges first (exact C0 joins at both ends)
    for (let i = 0; i < seams.length; i++) {
      const seam = seams[i];
      if (seam.bridge && frame >= seam.bridge.start && frame <= seam.bridge.end) {
        return evalBridgeAt(seam, frame);
      }
    }

    // 2. Locate owning segment
    let segIdx = list.length - 1;
    for (let i = 0; i < list.length; i++) {
      if (frame < list[i].end || i === list.length - 1) {
        segIdx = i;
        break;
      }
    }

    // 3. Check incoming seam inertialization / smart blend (seam[segIdx - 1])
    if (segIdx > 0) {
      const seam = seams[segIdx - 1];
      if (!seam.bridge) {
        const bnd = getSeamBoundary(seam);
        const elapsedF = frame - seam.cut;
        if (elapsedF >= 0 && elapsedF < bnd.effDurFrames) {
          const mode = opts.mode || seam.profile.mode || 'inertialize';
          if (mode === 'blend') {
            const u = elapsedF / Math.max(1, bnd.effDurFrames);
            return blendPoseSmart(
              bnd.srcCut,
              evalSegmentPose(seam.segB, frame, fps),
              u,
              {
                figure,
                scale,
                duration: bnd.effDurSec,
                channels: seam.profile.channels,
                stagger: seam.profile.stagger,
                footStrategy: seam.profile.footStrategy,
                firstFoot: seam.firstFoot,
                stepLift: seam.profile.stepLift,
                doubleSupportMin: seam.profile.doubleSupportMin,
                nearAlignedThreshold: seam.profile.nearAlignedThreshold,
              },
            );
          }
          return evalInertialTransition(
            (tSec) => evalSourceWithPrelude(seam, tSec * fps),
            (tSec) => evalSegmentPose(seam.segB, tSec * fps),
            frame / fps,
            seam.cut / fps,
            {
              figure,
              scale,
              dt: 1 / fps,
              duration: bnd.effDurSec,
              handDuration: bnd.handDurSec,
              footDuration: Math.max(seam.blendFrames / fps, 0.55),
              channels: seam.profile.channels,
              stagger: seam.profile.stagger,
              footStrategy: seam.profile.footStrategy,
              firstFoot: seam.firstFoot,
              stepLift: seam.profile.stepLift,
              doubleSupportMin: seam.profile.doubleSupportMin,
              nearAlignedThreshold: seam.profile.nearAlignedThreshold,
              boundary: bnd,
            },
          );
        }
      }
    }

    // 4. Check outgoing seam pre-cut APA / contact-release prelude (seam[segIdx])
    if (segIdx < seams.length) {
      const seam = seams[segIdx];
      const maxPre = Math.max(seam.apaFrames, seam.releaseFrames);
      if (!seam.bridge && maxPre > 0 && frame >= seam.cut - maxPre && frame < seam.cut) {
        return evalSourceWithPrelude(seam, frame);
      }
    }

    // 5. Pure interior segment pose
    return evalSegmentPose(list[segIdx], frame, fps);
  }

  return {
    pose,
    poseAtTime: (tSec) => pose(tSec * fps),
    apply: (frame) => figure.applyPose(pose(frame)),
    startFrame,
    endFrame,
    fps,
    segments: list,
    seams,
    clearCache: () => boundaryCache.clear(),
  };
}

/**
 * Alias for `createTransitionGraph` — also accepts a 2-phase descriptor
 * `{ from, to, startFrame, cutFrame, endFrame, fromType, toType, ... }`.
 */
export function planTransition(figure, segmentsOrSpec, opts = {}) {
  if (Array.isArray(segmentsOrSpec)) {
    return createTransitionGraph(figure, segmentsOrSpec, opts);
  }
  const s = segmentsOrSpec || {};
  const segs = [
    {
      type: s.fromType || 'idle_stand',
      start: s.startFrame ?? 0,
      end: s.cutFrame ?? 60,
      pose: s.from,
      seat: s.fromSeat || s.seat || null,
    },
    {
      type: s.toType || 'idle_stand',
      start: s.cutFrame ?? 60,
      end: s.endFrame ?? 120,
      pose: s.to,
      seat: s.toSeat || s.seat || null,
      transition: s.transition || null,
    },
  ];
  return createTransitionGraph(figure, segs, opts);
}

/**
 * Convenience single-frame transition blend alias delegating to `blendPoseSmart`.
 */
export function poseTransition(figure, poseA, poseB, u, opts = {}) {
  return blendPoseSmart(poseA, poseB, u, { figure, ...opts });
}

// ── Pure-CPU Smoothness & Biomechanical Validator (`measureTransitionSmoothness`) ─

const _mHeel = new T.Vector3();
const _mBall = new T.Vector3();
const _mToe = new T.Vector3();
const _mStageInv = new T.Matrix4();

const _ANKLE_Y = RIG.ankleY;
const _HEEL_Z = RIG.heel;
const _BALL_Z = RIG.ball;
const _TOE_REL_Z = RIG.toe - RIG.ball;

const DEFAULT_SMOOTHNESS_LIMITS = Object.freeze({
  footSkateMm: 2.0,
  soleErrMm: 2.0,
  armDegPerFrame: 4.0,
  elbowDipMm: 4.0,
  angularSnapDegPerFrame: 8.0,
});

function readLiveFootPoints(figure, i, foot, outHeel, outBall, outToe) {
  const leg = figure?.legs?.[i];
  if (leg && leg.end) {
    const parent = figure.root?.parent || null;
    outHeel.set(0, -_ANKLE_Y, -_HEEL_Z).applyMatrix4(leg.end.matrixWorld);
    outBall.set(0, -_ANKLE_Y, _BALL_Z).applyMatrix4(leg.end.matrixWorld);
    if (leg.toePivot) {
      outToe.set(0, 0, _TOE_REL_Z).applyMatrix4(leg.toePivot.matrixWorld);
    } else {
      outToe.set(0, -_ANKLE_Y, _BALL_Z + _TOE_REL_Z).applyMatrix4(leg.end.matrixWorld);
    }
    if (parent) {
      _mStageInv.copy(parent.matrixWorld).invert();
      outHeel.applyMatrix4(_mStageInv);
      outBall.applyMatrix4(_mStageInv);
      outToe.applyMatrix4(_mStageInv);
    }
    const soleY = Number.isFinite(foot?.soleY) ? foot.soleY : Math.min(outHeel.y, outBall.y, outToe.y);
    return { live: true, soleY };
  }
  if (foot?.contact) {
    outHeel.set(foot.contact.x, foot.contact.y, foot.contact.z);
    outBall.copy(outHeel);
    outToe.copy(outHeel);
    return { live: false, soleY: Number.isFinite(foot.soleY) ? foot.soleY : foot.contact.y };
  }
  return { live: false, soleY: NaN };
}

/**
 * Pure-CPU smoothness evaluator measuring:
 * - `peakAngularVelDegPerFrame`
 * - `peakAngularJerkDegPerFrame3`
 * - `footSkateMm`
 * - `soleErrMm`
 * - `armDegPerFrame`
 * - `elbowDipMm`
 *
 * Flags exact violations with frame numbers:
 * `FOOT_SKATE`, `FOOT_SOLE_LIFT`, `ARM_SPEED`, `ELBOW_BELOW_FLOOR`, `ANGULAR_SNAP`.
 */
export function measureTransitionSmoothness(figure, evalFn, startFrame, endFrame, opts = {}) {
  const limits = { ...DEFAULT_SMOOTHNESS_LIMITS, ...(opts.limits || {}) };
  const exclusiveEnd = Boolean(opts.exclusiveEnd);
  const lastFrame = exclusiveEnd ? endFrame - 1 : endFrame;

  const violations = [];
  const worst = {
    peakAngularVelDegPerFrame: 0,
    peakAngularJerkDegPerFrame3: 0,
    footSkateMm: 0,
    soleErrMm: 0,
    armDegPerFrame: 0,
    elbowDipMm: 0,
  };
  const worstAt = {
    angularVel: null,
    angularJerk: null,
    footSkate: null,
    soleErr: null,
    armDeg: null,
    elbowDip: null,
  };

  // Track 16 Euler joint channels (root.yaw, hips[3], lumbar[3], thoracic[3], cervical[3], head[3])
  const N_ANG = 16;
  const curAng = new Float64Array(N_ANG);
  const prevAng = new Float64Array(N_ANG);
  const prevVel = new Float64Array(N_ANG);
  const prevAcc = new Float64Array(N_ANG);
  let angSampleCount = 0;

  // Track arm segment unit vectors + signed angular speed history for jerk
  const prevArm = [
    { has: false, ux: 0, uy: 0, uz: 0, fx: 0, fy: 0, fz: 0, prevDeg: 0, prevAcc: 0, count: 0 },
    { has: false, ux: 0, uy: 0, uz: 0, fx: 0, fy: 0, fz: 0, prevDeg: 0, prevAcc: 0, count: 0 },
  ];

  // Track foot planted state and contact landmarks
  const prevFoot = [
    { has: false, planted: false, pitch: 0, x: 0, y: 0, z: 0, hx: 0, hy: 0, hz: 0, bx: 0, by: 0, bz: 0 },
    { has: false, planted: false, pitch: 0, x: 0, y: 0, z: 0, hx: 0, hy: 0, hz: 0, bx: 0, by: 0, bz: 0 },
  ];

  let framesEvaluated = 0;

  for (let frame = startFrame; frame <= lastFrame; frame++) {
    const maybePose = evalFn(frame);
    if (maybePose) figure.applyPose(maybePose);
    const pose = maybePose || figure.pose || null;
    const st = figure.state;
    const yaw = pose?.root?.yaw ?? figure.root?.rotation?.y ?? 0;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);

    // 1. Joint Euler angles directly from solved rig bones (catches spineDistribution snaps!)
    curAng[0] = figure.root.rotation.y;
    curAng[1] = figure.hips.rotation.x;
    curAng[2] = figure.hips.rotation.y;
    curAng[3] = figure.hips.rotation.z;
    curAng[4] = figure.lumbar.rotation.x;
    curAng[5] = figure.lumbar.rotation.y;
    curAng[6] = figure.lumbar.rotation.z;
    curAng[7] = figure.thoracic.rotation.x;
    curAng[8] = figure.thoracic.rotation.y;
    curAng[9] = figure.thoracic.rotation.z;
    curAng[10] = figure.cervical.rotation.x;
    curAng[11] = figure.cervical.rotation.y;
    curAng[12] = figure.cervical.rotation.z;
    curAng[13] = figure.head.rotation.x;
    curAng[14] = figure.head.rotation.y;
    curAng[15] = figure.head.rotation.z;

    if (angSampleCount >= 1) {
      let framePeakVel = 0;
      let framePeakJerk = 0;
      for (let c = 0; c < N_ANG; c++) {
        const vel = wrapAngle(curAng[c] - prevAng[c]) * RAD2DEG;
        const absVel = Math.abs(vel);
        if (absVel > framePeakVel) framePeakVel = absVel;
        if (angSampleCount >= 2) {
          const acc = vel - prevVel[c];
          if (angSampleCount >= 3) {
            const jerk = Math.abs(acc - prevAcc[c]);
            if (jerk > framePeakJerk) framePeakJerk = jerk;
          }
          prevAcc[c] = acc;
        }
        prevVel[c] = vel;
      }
      if (framePeakVel > worst.peakAngularVelDegPerFrame) {
        worst.peakAngularVelDegPerFrame = framePeakVel;
        worstAt.angularVel = frame;
      }
      if (framePeakJerk > worst.peakAngularJerkDegPerFrame3) {
        worst.peakAngularJerkDegPerFrame3 = framePeakJerk;
        worstAt.angularJerk = frame;
      }
      if (framePeakVel > limits.angularSnapDegPerFrame) {
        violations.push({
          code: 'ANGULAR_SNAP',
          frame,
          measured: framePeakVel,
          limit: limits.angularSnapDegPerFrame,
        });
      }
    }
    prevAng.set(curAng);
    angSampleCount++;

    // 2. Feet: skate & planted sole lift
    for (let i = 0; i < 2; i++) {
      const foot = st?.feet?.[i];
      const pf = prevFoot[i];
      if (!foot || !foot.contact) continue;
      const liveFoot = readLiveFootPoints(figure, i, foot, _mHeel, _mBall, _mToe);
      const pitch = Number.isFinite(foot.pitch) ? foot.pitch : 0;

      if (foot.planted && liveFoot.live && pose?.feet?.[i]?.pos && Number.isFinite(liveFoot.soleY)) {
        const expectedY = pose.feet[i].pos[1];
        if (Number.isFinite(expectedY)) {
          const errMm = Math.abs(liveFoot.soleY - expectedY) * 1000;
          if (errMm > worst.soleErrMm) {
            worst.soleErrMm = errMm;
            worstAt.soleErr = frame;
          }
          if (errMm > limits.soleErrMm) {
            violations.push({
              code: 'FOOT_SOLE_LIFT',
              frame,
              foot: i,
              measured: errMm,
              limit: limits.soleErrMm,
            });
          }
        }
      }

      if (pf.has && pf.planted && foot.planted) {
        let skateM = Math.hypot(foot.contact.x - pf.x, foot.contact.y - pf.y, foot.contact.z - pf.z);
        if (liveFoot.live) {
          const heelSkate = Math.hypot(_mHeel.x - pf.hx, _mHeel.y - pf.hy, _mHeel.z - pf.hz);
          const ballSkate = Math.hypot(_mBall.x - pf.bx, _mBall.y - pf.by, _mBall.z - pf.bz);
          if (pitch < -1e-4 && pf.pitch < -1e-4) {
            skateM = Math.max(skateM, heelSkate);
          } else if (pitch > 1e-4 && pf.pitch > 1e-4) {
            skateM = Math.max(skateM, ballSkate);
          } else if (Math.abs(pitch) <= 1e-4 && Math.abs(pf.pitch) <= 1e-4) {
            skateM = Math.max(skateM, heelSkate, ballSkate);
          }
        }
        const skateMm = skateM * 1000;
        if (skateMm > worst.footSkateMm) {
          worst.footSkateMm = skateMm;
          worstAt.footSkate = frame;
        }
        if (skateMm > limits.footSkateMm) {
          violations.push({
            code: 'FOOT_SKATE',
            frame,
            foot: i,
            measured: skateMm,
            limit: limits.footSkateMm,
          });
        }
      }

      pf.has = true;
      pf.planted = Boolean(foot.planted);
      pf.pitch = pitch;
      pf.x = foot.contact.x;
      pf.y = foot.contact.y;
      pf.z = foot.contact.z;
      pf.hx = _mHeel.x; pf.hy = _mHeel.y; pf.hz = _mHeel.z;
      pf.bx = _mBall.x; pf.by = _mBall.y; pf.bz = _mBall.z;
    }

    // 3. Arms: angular speed in figure-local facing frame + elbow floor dip
    for (let i = 0; i < 2; i++) {
      const hand = st?.hands?.[i];
      if (!hand || !hand.shoulder || !hand.elbow || !hand.wrist) continue;

      let dx = hand.elbow.x - hand.shoulder.x;
      let dy = hand.elbow.y - hand.shoulder.y;
      let dz = hand.elbow.z - hand.shoulder.z;
      let inv = 1 / (Math.hypot(dx, dy, dz) || 1);
      const ux = (dx * cosY - dz * sinY) * inv;
      const uy = dy * inv;
      const uz = (dx * sinY + dz * cosY) * inv;

      dx = hand.wrist.x - hand.elbow.x;
      dy = hand.wrist.y - hand.elbow.y;
      dz = hand.wrist.z - hand.elbow.z;
      inv = 1 / (Math.hypot(dx, dy, dz) || 1);
      const fx = (dx * cosY - dz * sinY) * inv;
      const fy = dy * inv;
      const fz = (dx * sinY + dz * cosY) * inv;

      const pa = prevArm[i];
      if (pa.has) {
        const dotU = clamp(ux * pa.ux + uy * pa.uy + uz * pa.uz, -1, 1);
        const dotF = clamp(fx * pa.fx + fy * pa.fy + fz * pa.fz, -1, 1);
        const deg = Math.max(Math.acos(dotU), Math.acos(dotF)) * RAD2DEG;

        if (deg > worst.armDegPerFrame) {
          worst.armDegPerFrame = deg;
          worstAt.armDeg = frame;
        }
        if (deg > worst.peakAngularVelDegPerFrame) {
          worst.peakAngularVelDegPerFrame = deg;
          worstAt.angularVel = frame;
        }
        if (pa.count >= 1) {
          const acc = deg - pa.prevDeg;
          if (pa.count >= 2) {
            const jerk = Math.abs(acc - pa.prevAcc);
            if (jerk > worst.peakAngularJerkDegPerFrame3) {
              worst.peakAngularJerkDegPerFrame3 = jerk;
              worstAt.angularJerk = frame;
            }
          }
          pa.prevAcc = acc;
        }
        pa.prevDeg = deg;
        pa.count++;

        if (deg > limits.armDegPerFrame) {
          violations.push({
            code: 'ARM_SPEED',
            frame,
            hand: i,
            measured: deg,
            limit: limits.armDegPerFrame,
          });
        }
      }
      pa.has = true;
      pa.ux = ux; pa.uy = uy; pa.uz = uz;
      pa.fx = fx; pa.fy = fy; pa.fz = fz;

      const elbowFloor = hand.elbowFloor ?? pose?.hands?.[i]?.floor ?? null;
      if (elbowFloor != null) {
        const dipMm = (elbowFloor - hand.elbow.y) * 1000;
        if (dipMm > worst.elbowDipMm) {
          worst.elbowDipMm = dipMm;
          worstAt.elbowDip = frame;
        }
        if (dipMm > limits.elbowDipMm) {
          violations.push({
            code: 'ELBOW_BELOW_FLOOR',
            frame,
            hand: i,
            measured: dipMm,
            limit: limits.elbowDipMm,
          });
        }
      }
    }

    framesEvaluated++;
  }

  return {
    ok: violations.length === 0,
    metrics: {
      ...worst,
      framesEvaluated,
      worstAt,
    },
    violations,
  };
}
