/**
 * NEngine Foot-by-Foot Turning in Place and Small Steps
 *
 * Lays calm single steps over any standing pose or movement (idle, work, carrying) and keeps what
 * the hands do. The weight goes over the standing foot before the other one lifts, the near foot
 * leads a turn, the far foot turns on its ball and then moves to its place, chest and head go ahead.
 */

import * as T from '../core/three.js';
import { clamp, wrapAngle, DEG } from '../core/math.js';
import { minJerk, LUMBAR_FACET_YAW_CAP } from '../kinematics/index.js';
import { RIG, clonePose } from './figures.js';
import { createPoseBuffer } from './pose_schema.js';
import { clothSwingForFigure } from './cloth_swing.js';
import { copyPose, tryPoses } from './prop_choreography.js';
import { withChecked } from '../validation/proof.js';

// Lengths are metres at 1.768 m stature. "Accepted" is a turn of 24 degrees that viewers judged calm,
// "prototype" one measured at three statures and five angles; "estimate" was tuned until the audits pass.
const BALL_OFFSET = 0.12;        // ball ahead of the ankle; rounded from RIG.ball
const WEIGHT_SHIFT = 0.030;      // hips towards the standing foot; prototype
const CHEST_LEAD = 0.10;         // s ahead of the pelvis; prototype
const HEAD_LEAD = 0.22;          // s ahead of the pelvis; prototype
const DEFAULT_LEAD = 0.30;       // s weight goes off the near foot; prototype
const DEFAULT_FIRST = 0.72;      // s near foot; accepted
const DEFAULT_SHARE = 0.20;      // s both feet down inside a pair; accepted
const DEFAULT_SECOND = 0.56;     // s far foot; accepted
const DEFAULT_SETTLE = 0.35;     // s weight back to the middle; prototype
const MULTI_STEP_FACTOR = 0.78;  // steps in a turn of several pairs; estimate, not judged by viewers
const MULTI_SHARE_FACTOR = 0.70; // both feet down in such a turn; estimate
const PAIR_GAP = 0.12;           // s between pairs; estimate, just above `minRest`
const DEFAULT_MOST = 60 * DEG;   // per pair of steps; prototype
const LIFT_NEAR = 0.024;         // accepted
const LIFT_FAR = 0.012;          // accepted
const PITCH_STEP = 0.08;         // rad; estimate: the prototype's 0.12 bends the knee past 45 deg over a deep idle
const PITCH_BALL = 0.10;         // rad heel up while the toes stay level; prototype
const OFF_GROUND_EPS = 0.002;    // sole height at which the audit calls a foot lifted; estimate
const WAY_SAMPLES = 32;          // points along the way of the ball; estimate, error under 0.1 mm
const PLAN_FPS = 60;             // frames a second at which a plan looks at its own legs and fixed hands
const LEGS_NEAR = 0.165;         // feet closer than this are looked at; legs of feet 0.17 apart keep 8 mm (measured)
const LEG_ROOM = 0.010;          // depth left alone: 4 mm of cloth, and 6 mm by which the measure is deeper than the drawn legs (measured)
const LEG_AIM = 0.006;           // depth a detour has to reach, so that the drawn legs end up under 4 mm (measured)
const ASIDE_STEP = 0.005;        // a detour of the swinging foot grows by this; estimate
const ASIDE_MOST = 0.04;         // and is no longer small beyond this; estimate
// Half width of a trouser leg by its share of the way, 0 hip, 1 knee, 2 ankle: the drawn links of figures.js.
const LEG_WIDTH = [[0, 0.074], [0.14, 0.086], [0.36, 0.092], [0.64, 0.085], [1, 0.069], [1.22, 0.075], [1.44, 0.078], [1.72, 0.070], [2, 0.063]];
const SHOE_WIDTH = 0.038;        // half width of a shoe on its inner side (measured on five kinds)
const LEG_POINTS = 32;           // points along a leg; estimate, error under 1 mm
const LEG_FROM = 0.4;            // thighs touch at the top in any stance: looked at from 17 cm below the hip on

/**
 * Limits of `auditFootSteps()`; lengths at 1.768 m stature. Rejected and accepted are turns viewers judged.
 */
export const FOOT_STEP_LIMITS = Object.freeze({
  minStep: 0.35,             // s; rejected hop steps lasted 0.15 to 0.23 s, accepted 0.56 and 0.72 s
  minRest: 0.10,             // s both feet down between steps; rejected hop left 0.067 s
  maxLift: 0.035,            // m at 1.768 m stature; accepted 2.4 cm, rejected 4.5 cm
  maxSlip: 0.001,            // m max drift of a standing foot across its whole stand
  weightHeight: 0.6 * 0.012, // m at 1.768 m stature above which hips must favour the standing foot
  minWeightShare: 0.50,      // min projection of hips from lifted foot toward standing foot
  maxKnee: 45,               // deg max knee flexion (rest ~11 deg, calm step ~39 deg)
  maxHipsDrop: 0.012,        // m at 1.768 m stature; beyond what feet set wide apart cost anyway; rejected step turn dipped 2.3 cm
  maxHandOff: 0.002,         // m from hand to its target; estimate, hands within reach are 0.00 mm off
});

// Scratch objects reused inside zero-GC evaluation and audit loops.
const _qTurn = new T.Quaternion();
const _qHand = new T.Quaternion();
const _footState = [
  { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, toeBend: 0, planted: true, plantW: 1 },
  { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, toeBend: 0, planted: true, plantW: 1 },
];
const _bodyTmp = { x: 0, z: 0, yaw: 0 };

const _va = new T.Vector3();
const _vb = new T.Vector3();
const _v1 = new T.Vector3();
const _v2 = new T.Vector3();
const _hp = new T.Vector3();

const s5 = (t, start, dur) => (dur <= 0 ? (t >= start ? 1 : 0) : minJerk(clamp((t - start) / dur, 0, 1)));

function assertValidFigure(figure, caller) {
  if (!figure || !figure.dims || !Number.isFinite(figure.dims.scale) || !Array.isArray(figure.legs) || figure.legs.length !== 2) {
    throw new TypeError(`${caller}: expected a NEngine figure`);
  }
}

function assertValidStandingPose(pose, caller) {
  if (!pose || !pose.root || !Array.isArray(pose.feet) || pose.feet.length !== 2 || !Array.isArray(pose.hands) || pose.hands.length !== 2) {
    throw new TypeError(`${caller}: expected a valid standing pose`);
  }
  for (let i = 0; i < 2; i++) {
    const f = pose.feet[i];
    if (!f || !Array.isArray(f.pos) || f.pos.length < 3 || f.planted === false) {
      throw new RangeError(`${caller}: base pose must have both feet planted (foot ${i} is not planted)`);
    }
  }
}

function assertBaseFeetStill(baseFn, base0, sampleTimes, caller) {
  for (let k = 0; k < sampleTimes.length; k++) {
    const t = sampleTimes[k];
    const p = baseFn(t);
    if (!p || !Array.isArray(p.feet) || p.feet.length !== 2) {
      throw new RangeError(`${caller}: base(${t.toFixed(2)}) did not return a valid pose`);
    }
    for (let i = 0; i < 2; i++) {
      const f0 = base0.feet[i];
      const f = p.feet[i];
      const move = Math.hypot(f.pos[0] - f0.pos[0], f.pos[1] - f0.pos[1], f.pos[2] - f0.pos[2]);
      const turn = Math.abs(wrapAngle((f.yaw || 0) - (f0.yaw || 0)));
      if (move > 1e-4 || turn > 1e-4 || Boolean(f.planted) !== Boolean(f0.planted)) {
        throw new RangeError(
          `${caller}: base moves its own foot ${i} at t=${t.toFixed(2)} s (move ${(move * 1000).toFixed(2)} mm, turn ${(turn / DEG).toFixed(2)} deg)`,
        );
      }
    }
  }
}

/** `copyPose` plus what it leaves out: shoulders, wrist lock and grips. Allocates nothing. */
function copyStanding(out, p) {
  copyPose(out, p);
  out.wristLocked = Boolean(p.wristLocked);
  out.gripTargets = p.gripTargets ?? null;
  out.shoulders = Array.isArray(p.shoulders) && p.shoulders.length >= 2 ? out._pool.shoulders : null;
  for (let i = 0; i < 2; i++) {
    if (out.shoulders) {
      out.shoulders[i].elev = p.shoulders[i]?.elev || 0;
      out.shoulders[i].protract = p.shoulders[i]?.protract || 0;
    }
    out.feet[i].anklePos = null; // it would hold the ankle where the base left it
    const h = out.hands[i];
    h.shape = p.hands[i].shape ?? null;
    h.grip = p.hands[i].grip ?? null;
    if (p.hands[i].gripAnchor || h.gripAnchor) h.gripAnchor = p.hands[i].gripAnchor ?? null;
  }
  return out;
}

/** Rotate a 2D point `(lx, lz)` by `yaw` around +Y (Three.js convention: +Z forward, +X left). */
function rotXZ(lx, lz, yaw, out) {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  out[0] = lx * c + lz * s;
  out[1] = -lx * s + lz * c;
}

const _rotTmp = [0, 0];

/** True when a hand is occupied by a prop, grip, wrist lock, or surface constraint. */
function isHeldHand(pose, i) {
  const h = pose.hands[i];
  if (pose.wristLocked || h.grip || h.gripAnchor || h.hold || h.quat || h.floor != null) return true;
  if (Array.isArray(pose.gripTargets)) {
    for (let k = 0; k < pose.gripTargets.length; k++) {
      if (pose.gripTargets[k]?.hand === i) return true;
    }
  }
  return false;
}

/**
 * Evaluate a single planned step's foot position and yaw at normalized progress `u in [0, 1]`.
 * Regular steps follow a circular arc around the moving implied root; `ball: true` steps
 * pivot about the ball of the foot in the first half and translate to place in the second.
 */
function evalStepFoot(step, u, ballLen, out) {
  if (step.ball) {
    const uYaw = minJerk(clamp(u * 2, 0, 1));
    const uPos = minJerk(clamp(u * 2 - 1, 0, 1));
    const yaw = step.yaw0 + step.dYaw * uYaw;
    const bx = step.ball0x + (step.ball1x - step.ball0x) * uPos;
    const bz = step.ball0z + (step.ball1z - step.ball0z) * uPos;
    out.x = bx - ballLen * Math.sin(yaw);
    out.z = bz - ballLen * Math.cos(yaw);
    out.yaw = yaw;
    stepAside(step, u, out);
    return;
  }
  const m = minJerk(u);
  const yaw = step.yaw0 + step.dYaw * m;
  const rx = step.rx0 + (step.rx1 - step.rx0) * m;
  const rz = step.rz0 + (step.rz1 - step.rz0) * m;
  rotXZ(step.localX, step.localZ, yaw, _rotTmp);
  out.x = rx + _rotTmp[0];
  out.z = rz + _rotTmp[1];
  out.yaw = yaw;
  stepAside(step, u, out);
}

/** The detour round the standing leg, if the step has one: largest in the middle, gone at both ends. */
function stepAside(step, u, out) {
  if (!step.aside) return;
  const m = step.aside * Math.sin(Math.PI * minJerk(u)) ** 2;
  out.x += m * step.asideX;
  out.z += m * step.asideZ;
}

/** Integrate horizontal path length of the ball of the foot over one step. */
function measureBallPath(step, ballLen) {
  const tmp = { x: 0, z: 0, yaw: 0 };
  let total = 0;
  let prevX = 0;
  let prevZ = 0;
  for (let i = 0; i <= WAY_SAMPLES; i++) {
    evalStepFoot(step, i / WAY_SAMPLES, ballLen, tmp);
    const bx = tmp.x + ballLen * Math.sin(tmp.yaw);
    const bz = tmp.z + ballLen * Math.cos(tmp.yaw);
    if (i > 0) total += Math.hypot(bx - prevX, bz - prevZ);
    prevX = bx;
    prevZ = bz;
  }
  return total;
}

function legWidth(share) {
  let i = 1;
  while (i < LEG_WIDTH.length - 1 && share > LEG_WIDTH[i][0]) i++;
  const [a, wa] = LEG_WIDTH[i - 1];
  const [b, wb] = LEG_WIDTH[i];
  return wa + ((wb - wa) * (share - a)) / (b - a);
}

/** How deep (m) the legs and shoes of the posed figure are in each other; below 0 the gap between them. */
function legsDepth(figure) {
  figure.root.updateWorldMatrix(true, true);
  const s = figure.dims.scale;
  const fill = 0.94 + 0.06 * (figure.build ?? 1); // as figures.js widens a leg with the build
  const legs = figure.legs.map((leg) => {
    const hip = leg.start.getWorldPosition(new T.Vector3());
    const knee = leg.mid.clone().applyMatrix4(figure.body.matrixWorld);
    const ankle = leg.end.getWorldPosition(new T.Vector3());
    const points = [];
    for (let k = 0; k <= LEG_POINTS; k++) {
      const share = LEG_FROM + ((2 - LEG_FROM) * k) / LEG_POINTS;
      const at = share < 1 ? hip.clone().lerp(knee, share) : knee.clone().lerp(ankle, share - 1);
      points.push({ at, r: legWidth(share) * fill * s });
    }
    for (let z = -0.02; z < 0.16; z += 0.0175) { // heel at -0.06, tip at 0.195
      points.push({ at: new T.Vector3(0, SHOE_WIDTH - RIG.ankleY, z).applyMatrix4(leg.end.matrixWorld), r: SHOE_WIDTH * s });
    }
    return points;
  });
  let depth = -Infinity;
  for (const a of legs[0]) for (const b of legs[1]) depth = Math.max(depth, a.r + b.r - a.at.distanceTo(b.at));
  return depth;
}

/**
 * Plan explicit alternating or single small foot steps laid over `base`.
 *
 * @param {object} figure - NEngine figure.
 * @param {object|function} base - Standing pose or `(t) => pose` that leaves both feet still.
 * @param {Array<{foot: 0|1, at: number, take: number, x?: number, z?: number, yaw?: number, lift?: number, ball?: boolean}>} steps
 * @param {object} [options]
 * @param {[boolean, boolean]} [options.fixedHands] - Hands kept fixed in stage space (e.g. on a railing);
 *   refused when the steps take one out of reach.
 * @param {number} [options.lead] - Weight-shift lead time before the first step (default 0.30 s).
 * @param {number} [options.settle] - Weight-return settle time after the last step (default 0.35 s).
 * @param {number} [options.chestLead] - Chest heading lead in seconds (default 0.10 s).
 * @param {number} [options.headLead] - Head heading lead in seconds (default 0.22 s).
 * @param {number} [options.legRoom] - Depth (m at 1.768 m stature) at which a swinging foot goes round the standing leg (default 0.010).
 * @returns {Readonly<{ duration: number, steps: ReadonlyArray, landings: ReadonlyArray, pose: function }>}
 */
export function planFootSteps(figure, base, steps, options = {}) {
  assertValidFigure(figure, 'planFootSteps');
  if (!Array.isArray(steps)) throw new TypeError('planFootSteps: expected an array of steps');

  const isBaseFn = typeof base === 'function';
  const first = isBaseFn ? base(0) : base;
  assertValidStandingPose(first, 'planFootSteps');
  const base0 = isBaseFn ? clonePose(first) : first; // a function may hand back one buffer again and again

  const fixedHands = options.fixedHands ?? [false, false];
  const leadWin = options.lead ?? DEFAULT_LEAD;
  const settleWin = options.settle ?? DEFAULT_SETTLE;
  const chestLeadOpt = options.chestLead ?? CHEST_LEAD;
  const headLeadOpt = options.headLead ?? HEAD_LEAD;
  const legRoom = options.legRoom ?? LEG_ROOM;
  for (const v of [leadWin, settleWin, chestLeadOpt, headLeadOpt, legRoom]) {
    if (!(Number.isFinite(v) && v >= 0)) throw new RangeError('planFootSteps: lead, settle, chestLead, headLead and legRoom must be non-negative finite numbers');
  }

  const raw = steps.map((s, idx) => {
    const bad = (what) => { throw new RangeError(`planFootSteps: step ${idx} has invalid ${what}=${s?.[what]}`); };
    if (s?.foot !== 0 && s?.foot !== 1) bad('foot');
    if (!(Number.isFinite(s.at) && s.at >= 0)) bad('at');
    if (!(Number.isFinite(s.take) && s.take > 0)) bad('take');
    for (const k of ['x', 'z', 'yaw']) if (s[k] !== undefined && !Number.isFinite(s[k])) bad(k);
    const ball = Boolean(s.ball);
    const lift = s.lift ?? (ball ? LIFT_FAR : LIFT_NEAR);
    if (!(Number.isFinite(lift) && lift >= 0)) bad('lift');
    return { idx, foot: s.foot, at: s.at, take: s.take, end: s.at + s.take, x: s.x, z: s.z, yaw: s.yaw, lift, ball };
  });

  const lastByFoot = [null, null];
  for (const s of raw) {
    const prev = lastByFoot[s.foot];
    if (prev && !(s.at > prev.at)) {
      throw new RangeError(
        `planFootSteps: step ${prev.idx} (foot ${prev.foot}, at ${prev.at} s) and step ${s.idx} (foot ${s.foot}, at ${s.at} s) are on the same foot without a later start`,
      );
    }
    lastByFoot[s.foot] = s;
  }

  // Check pairwise time overlap, naming both offending steps.
  for (let i = 0; i < raw.length; i++) {
    for (let j = i + 1; j < raw.length; j++) {
      const a = raw[i];
      const b = raw[j];
      if (a.at < b.end - 1e-9 && b.at < a.end - 1e-9) {
        throw new RangeError(
          `planFootSteps: step ${a.idx} (foot ${a.foot}, ${a.at.toFixed(3)}..${a.end.toFixed(3)} s) overlaps step ${b.idx} (foot ${b.foot}, ${b.at.toFixed(3)}..${b.end.toFixed(3)} s)`,
        );
      }
    }
  }

  const ordered = raw.slice().sort((a, b) => a.at - b.at);
  const scale = figure.dims.scale;
  const ballLen = BALL_OFFSET * scale;
  const r0x = base0.root.x || 0;
  const r0y = base0.root.y || 0;
  const r0z = base0.root.z || 0;
  const r0Yaw = base0.root.yaw || 0;

  const duration = ordered.length ? ordered[ordered.length - 1].end + settleWin : (options.duration ?? 0);

  if (isBaseFn) {
    const probes = [0, duration];
    const span = Math.max(duration, 0.5);
    const count = Math.max(8, Math.ceil(span / 0.15));
    for (let k = 1; k < count; k++) probes.push((span * k) / count);
    for (const s of ordered) probes.push(s.at, s.at + 0.5 * s.take, s.end);
    assertBaseFeetStill(base, base0, probes, 'planFootSteps');
  }

  // Initial foot-local offsets from root0 so each step implies a root placement cleanly.
  const initFeet = [0, 1].map((i) => {
    const f = base0.feet[i];
    const yaw = f.yaw || 0;
    const dx = f.pos[0] - r0x;
    const dz = f.pos[2] - r0z;
    const c = Math.cos(yaw);
    const sn = Math.sin(yaw);
    // Inverse of rotXZ: local vector from root0 to foot i in foot i's own yaw frame.
    const localX = dx * c - dz * sn;
    const localZ = dx * sn + dz * c;
    return { x: f.pos[0], y: f.pos[1], z: f.pos[2], yaw, localX, localZ };
  });

  // Track cumulative foot state (unwrapped yaw and implied root) across steps.
  const curFoot = initFeet.map((f) => ({ x: f.x, z: f.z, yaw: f.yaw, rx: r0x, rz: r0z, dYawTotal: 0 }));
  const compiled = [];

  for (const s of ordered) {
    const cur = curFoot[s.foot];
    const init = initFeet[s.foot];
    const x1 = s.x === undefined ? cur.x : s.x;
    const z1 = s.z === undefined ? cur.z : s.z;
    const yaw1 = s.yaw === undefined ? cur.yaw : s.yaw;
    const dYaw = yaw1 - cur.yaw;

    rotXZ(init.localX, init.localZ, yaw1, _rotTmp);
    const rx1 = x1 - _rotTmp[0];
    const rz1 = z1 - _rotTmp[1];

    const ball0x = cur.x + ballLen * Math.sin(cur.yaw);
    const ball0z = cur.z + ballLen * Math.cos(cur.yaw);
    const ball1x = x1 + ballLen * Math.sin(yaw1);
    const ball1z = z1 + ballLen * Math.cos(yaw1);

    const rec = {
      foot: s.foot,
      at: s.at,
      take: s.take,
      end: s.end,
      yaw0: cur.yaw,
      x: x1,
      z: z1,
      yaw: yaw1,
      dYaw,
      dYawStart: cur.dYawTotal,
      dYawEnd: cur.dYawTotal + dYaw,
      rx0: cur.rx,
      rz0: cur.rz,
      rx1,
      rz1,
      localX: init.localX,
      localZ: init.localZ,
      ball0x,
      ball0z,
      ball1x,
      ball1z,
      lift: s.lift,
      ball: s.ball,
      aside: 0,
      asideX: 0,
      asideZ: 0,
    };
    compiled.push(rec);

    cur.x = x1;
    cur.z = z1;
    cur.yaw = yaw1;
    cur.rx = rx1;
    cur.rz = rz1;
    cur.dYawTotal += dYaw;
  }

  // Split compiled steps by foot for O(steps) zero-GC lookup.
  const byFoot = [
    compiled.filter((s) => s.foot === 0),
    compiled.filter((s) => s.foot === 1),
  ];

  // Ramps of the weight (`w`, -1 over foot 0 to 1 over foot 1) and of how far the steps rule the hips
  // (`env`, 0 to 1). A ramp runs 0.08 to 0.10 s into the step, as in the prototype; the shares of a step
  // (0.14, 0.20, 0.22, 0.78) and the 0.26 s of a change are estimates that keep the pelvis inside
  // `auditMotionEnvelope()` and both feet low while the weight crosses.
  const weightRamps = [];
  const envRamps = [];
  if (compiled.length > 0) {
    const paceScale = leadWin / DEFAULT_LEAD;
    const settleScale = settleWin / DEFAULT_SETTLE;
    let last = 0;

    for (let k = 0; k < compiled.length; k++) {
      const s = compiled[k];
      const to = s.foot ? -1 : 1; // foot 1 lifts -> stand on foot 0 (-X); foot 0 lifts -> stand on foot 1 (+X)
      if (k === 0) {
        const pre = Math.min(leadWin, s.at);
        const post = Math.min(0.08 * paceScale, 0.22 * s.take);
        const t0 = s.at - pre;
        const dur = pre + post;
        weightRamps.push({ start: t0, dur, delta: to });
        envRamps.push({ start: t0, dur, delta: 1 });
        last = to;
      } else {
        const prev = compiled[k - 1];
        const gap = s.at - prev.end;
        if (gap >= settleWin + leadWin && settleWin > 0 && leadWin > 0) {
          // Long rest between bouts: settle back to center, then load before the next bout.
          const tailPre = Math.min(0.10 * settleScale, 0.20 * prev.take);
          weightRamps.push({ start: prev.end - tailPre, dur: settleWin + tailPre, delta: -last });
          envRamps.push({ start: prev.end - tailPre, dur: settleWin + tailPre, delta: -1 });
          const nextPost = Math.min(0.08 * paceScale, 0.22 * s.take);
          weightRamps.push({ start: s.at - leadWin, dur: leadWin + nextPost, delta: to });
          envRamps.push({ start: s.at - leadWin, dur: leadWin + nextPost, delta: 1 });
          last = to;
        } else if (to !== last) {
          // Alternating step: start transferring weight early enough to keep pelvis acceleration calm
          // while ensuring both feet stay below 60% of 1.2 cm during the crossover.
          const post = Math.min(0.10 * paceScale, 0.22 * s.take);
          const wantDur = 0.26 * paceScale;
          const early = Math.min(Math.max(0, wantDur - (gap + post)), 0.14 * prev.take);
          const t0 = Math.max(prev.at + 0.78 * prev.take, prev.end - early);
          const dur = Math.max(1e-6, s.at + post - t0);
          weightRamps.push({ start: t0, dur, delta: to - last });
          last = to;
        }
      }
    }

    const finalStep = compiled[compiled.length - 1];
    const tailPre = Math.min(0.10 * settleScale, 0.20 * finalStep.take);
    const tailStart = finalStep.end - tailPre;
    const tailDur = settleWin + tailPre;
    weightRamps.push({ start: tailStart, dur: tailDur, delta: -last });
    envRamps.push({ start: tailStart, dur: tailDur, delta: -1 });
  }

  // Clamp chest/head leads when the first step begins early so pose(0) starts smoothly at base(0).
  const firstAt = compiled.length ? compiled[0].at : 0;
  const chestLead = compiled.length ? Math.min(chestLeadOpt, firstAt) : 0;
  const headLead = compiled.length ? Math.min(headLeadOpt, firstAt) : 0;

  /** Evaluate smooth body heading delta and implied root position at time `t` (zero-GC). */
  function evalBody(t, outBody) {
    outBody.x = outBody.z = outBody.yaw = 0;
    for (let i = 0; i < 2; i++) {
      let rx = r0x;
      let rz = r0z;
      let dy = 0;
      for (const s of byFoot[i]) {
        if (t <= s.at) break;
        const m = t >= s.end ? 1 : minJerk((t - s.at) / s.take);
        rx = m === 1 ? s.rx1 : s.rx0 + (s.rx1 - s.rx0) * m;
        rz = m === 1 ? s.rz1 : s.rz0 + (s.rz1 - s.rz0) * m;
        dy = m === 1 ? s.dYawEnd : s.dYawStart + s.dYaw * m;
      }
      outBody.x += 0.5 * rx;
      outBody.z += 0.5 * rz;
      outBody.yaw += 0.5 * dy;
    }
  }

  /** Evaluate foot `i` state at time `t` into `_footState[i]` (zero-GC). */
  function evalFoot(i, t, outF) {
    const list = byFoot[i];
    const init = initFeet[i];
    let x = init.x;
    let z = init.z;
    let yaw = init.yaw;
    let active = null;
    let u = 0;
    for (let k = 0; k < list.length; k++) {
      const s = list[k];
      if (t >= s.end) {
        x = s.x;
        z = s.z;
        yaw = s.yaw;
      } else if (t > s.at) {
        active = s;
        u = (t - s.at) / s.take;
        evalStepFoot(s, u, ballLen, outF);
        x = outF.x;
        z = outF.z;
        yaw = outF.yaw;
        break;
      } else {
        break;
      }
    }
    let up = 0;
    let plantW = 1;
    if (active) {
      const sUp = Math.sin(Math.PI * minJerk(u));
      up = sUp * sUp;
      // Lets go of the reach of the standing leg at lift-off and takes it back at landing; 0.45 is an estimate.
      plantW = 1 - minJerk(clamp(u / 0.45, 0, 1)) + minJerk(clamp((u - 0.55) / 0.45, 0, 1));
    }
    outF.x = x;
    outF.y = init.y + (active ? active.lift * scale * up : 0);
    outF.z = z;
    outF.yaw = yaw;
    outF.pitch = active ? (active.ball ? PITCH_BALL : PITCH_STEP) * up : 0;
    outF.toeBend = active && active.ball ? outF.pitch : 0;
    outF.planted = !active;
    outF.plantW = plantW;
  }

  const hipX = RIG.hipX * scale;
  const legStand = figure.dims.legStand;
  const ankleH = figure.dims.ankle;
  const baseHipDy = base0.hips?.dy || 0;
  const _clothBodyTmp = { x: 0, z: 0, yaw: 0 };
  const evalClothPelvis = (tau, scratch) => {
    const tc = clamp(tau, 0, duration);
    evalBody(tc, _clothBodyTmp);
    const yaw = r0Yaw + _clothBodyTmp.yaw;
    let wLat = 0;
    for (let k = 0; k < weightRamps.length; k++) {
      const rm = weightRamps[k];
      wLat += rm.delta * s5(tc, rm.start, rm.dur);
    }
    const lat = wLat * WEIGHT_SHIFT * scale;
    const cs = Math.cos(yaw);
    const sn = Math.sin(yaw);
    const o = scratch || { x: 0, y: 0, z: 0, yaw: 0 };
    o.x = _clothBodyTmp.x + lat * cs;
    o.y = r0y + baseHipDy;
    o.z = _clothBodyTmp.z - lat * sn;
    o.yaw = yaw;
    if (o.pos) { o.pos[0] = o.x; o.pos[1] = o.y; o.pos[2] = o.z; }
    return o;
  };

  /** Evaluate the complete figure pose at time `t`, writing into `out` when provided (zero-GC). */
  function pose(t, out = null) {
    const dst = out || createPoseBuffer();
    const src = isBaseFn ? base(t) : base0;
    copyStanding(dst, src);

    if (compiled.length === 0) return dst;

    evalBody(t, _bodyTmp);
    const bodyYaw = _bodyTmp.yaw;
    const rx = _bodyTmp.x;
    const rz = _bodyTmp.z;
    evalBody(t + chestLead, _bodyTmp);
    const chest = _bodyTmp.yaw - bodyYaw;
    evalBody(t + headLead, _bodyTmp);
    const eyes = _bodyTmp.yaw - bodyYaw - chest;

    dst.root.x = rx;
    dst.root.y = r0y;
    dst.root.z = rz;
    dst.root.yaw = r0Yaw + bodyYaw;

    // Feet targets.
    for (let i = 0; i < 2; i++) {
      const f = _footState[i];
      evalFoot(i, t, f);
      const df = dst.feet[i];
      df.pos[0] = f.x;
      df.pos[1] = f.y;
      df.pos[2] = f.z;
      df.yaw = f.yaw;
      df.pitch = (src.feet[i].pitch || 0) + f.pitch;
      df.toeBend = (src.feet[i].toeBend || 0) + f.toeBend;
      df.planted = f.planted;
      df.rocker = f.planted ? 2 : 0;
    }

    // Weight transfer over the standing foot, blending out any conflicting idle hip sway while stepping.
    let w = 0;
    for (let k = 0; k < weightRamps.length; k++) {
      const rm = weightRamps[k];
      w += rm.delta * s5(t, rm.start, rm.dur);
    }
    let env = 0;
    for (let k = 0; k < envRamps.length; k++) {
      const rm = envRamps[k];
      env += rm.delta * s5(t, rm.start, rm.dur);
    }
    env = clamp(env, 0, 1);
    const srcHipsDx = src.hips?.dx || 0;
    dst.hips.dx = (1 - env) * srcHipsDx + w * WEIGHT_SHIFT * scale;

    // Hands carried along in stage space unless pinned by `fixedHands`.
    // They turn about the root as far as the chest has turned: with the pelvis instead, the chest
    // would turn into the forearms. Hanging hands also keep 3 cm clear of the shifted hip (0.030 and
    // 0.005 are estimates; they go back to 0 with the weight).
    const cosChest = Math.cos(bodyYaw + chest);
    const sinChest = Math.sin(bodyYaw + chest);
    const rootC = Math.cos(dst.root.yaw);
    const rootS = Math.sin(dst.root.yaw);
    _qTurn.set(0, Math.sin(0.5 * (bodyYaw + chest)), 0, Math.cos(0.5 * (bodyYaw + chest)));
    for (let i = 0; i < 2; i++) {
      if (fixedHands[i]) continue;
      const h = dst.hands[i];
      const hx = h.pos[0] - r0x;
      const hz = h.pos[2] - r0z;
      h.pos[0] = rx + hx * cosChest + hz * sinChest;
      h.pos[2] = rz - hx * sinChest + hz * cosChest;
      if (isHeldHand(src, i)) {
        if (h.quat) {
          _qHand.set(h.quat[0], h.quat[1], h.quat[2], h.quat[3]).premultiply(_qTurn);
          h.quat[0] = _qHand.x;
          h.quat[1] = _qHand.y;
          h.quat[2] = _qHand.z;
          h.quat[3] = _qHand.w;
        }
      } else {
        const side = i ? 1 : -1;
        const lat = -env * srcHipsDx + (0.005 * w + 0.030 * side * w * w) * scale;
        h.pos[0] += lat * rootC;
        h.pos[2] -= lat * rootS;
      }
    }

    // Give slightly at the knees only if a wide stance would otherwise over-extend a planted leg.
    let maxDrop = 0;
    for (let i = 0; i < 2; i++) {
      const f = _footState[i];
      if (f.plantW <= 0) continue;
      const side = i ? 1 : -1;
      const hxLocal = dst.hips.dx + side * hipX;
      const hzLocal = dst.hips.dz;
      const hx = rx + hxLocal * rootC + hzLocal * rootS;
      const hz = rz - hxLocal * rootS + hzLocal * rootC;
      const dh = Math.hypot(f.x - hx, f.z - hz);
      const maxDy = (f.y - r0y) + ankleH + Math.sqrt(Math.max(0, legStand * legStand - dh * dh));
      const drop = Math.max(0, dst.hips.dy - maxDy) * f.plantW;
      if (drop > maxDrop) maxDrop = drop;
    }
    dst.hips.dy -= maxDrop;

    // Chest and head lead on top of the base; the split 0.14 lumbar, 0.86 thoracic is the one of figures.js.
    dst.spine.yaw += chest;
    dst.head.yaw += eyes;
    if (dst.spineDistribution && chest !== 0) {
      const sd = dst.spineDistribution;
      const rawLumb = sd.lumbar.yaw + 0.14 * chest;
      const clampedLumb = clamp(rawLumb, -LUMBAR_FACET_YAW_CAP, LUMBAR_FACET_YAW_CAP);
      const overflow = rawLumb - clampedLumb;
      sd.lumbar.yaw = clampedLumb;
      sd.thoracic.yaw += 0.86 * chest + overflow;
    }

    dst.garmentLag = clothSwingForFigure(figure, evalClothPelvis, t, null, dst._pool ? dst._pool.garmentLag : null);

    return dst;
  }

  keepLegsClear();
  if (fixedHands[0] || fixedHands[1]) assertHandsReach();

  /** Poses the figure at each of `times`, without draping its cloth, and puts it back. */
  function lookAt(times, see) {
    const before = figure.pose;
    const buf = createPoseBuffer();
    tryPoses(figure, () => {
      for (const t of times) {
        figure.applyPose(pose(t, buf));
        see(t);
      }
      if (before) figure.applyPose(before);
    });
  }

  function framesOf(from, to) {
    const list = [];
    for (let f = Math.ceil(from * PLAN_FPS); f <= to * PLAN_FPS; f++) list.push(f / PLAN_FPS);
    return list;
  }

  /** Distance between the feet, ankle or ball, whichever is nearest. */
  function feetApart(t) {
    let least = Infinity;
    const [a, b] = _footState;
    evalFoot(0, t, a);
    evalFoot(1, t, b);
    for (const i of [0, ballLen]) for (const j of [0, ballLen]) {
      least = Math.min(least, Math.hypot(
        a.x + i * Math.sin(a.yaw) - b.x - j * Math.sin(b.yaw),
        a.z + i * Math.cos(a.yaw) - b.z - j * Math.cos(b.yaw),
      ));
    }
    return least;
  }

  /**
   * Leads a swinging foot a little round the standing leg where the two would meet, and refuses what that
   * does not cure. Legs that touch in the base already may stay as close as they are.
   */
  function keepLegsClear() {
    const near = (list) => list.filter((t) => feetApart(t) < LEGS_NEAR * scale);
    const deepest = (list) => {
      const worst = { depth: -Infinity, t: 0 };
      lookAt(list, (t) => {
        const depth = legsDepth(figure);
        if (depth > worst.depth) Object.assign(worst, { depth, t });
      });
      return worst;
    };
    if (!compiled.length || !near(framesOf(0, duration)).length) return;
    const touching = deepest([0]).depth + 0.001;
    const room = Math.max(legRoom * scale, touching);
    const aim = Math.max(LEG_AIM * scale, touching);
    let refused = null;
    for (let k = 0; k < compiled.length && !refused; k++) {
      const s = compiled[k];
      const own = near(framesOf(k ? s.at : 0, k + 1 < compiled.length ? compiled[k + 1].at : duration)); // with the rest after it
      let left = deepest(own);
      if (left.depth <= room) continue;
      evalFoot(0, left.t, _footState[0]);
      evalFoot(1, left.t, _footState[1]);
      const swing = _footState[s.foot];
      const stand = _footState[1 - s.foot];
      const apart = Math.hypot(swing.x - stand.x, swing.z - stand.z) || 1;
      s.asideX = (swing.x - stand.x) / apart;
      s.asideZ = (swing.z - stand.z) / apart;
      while (left.depth > aim && s.aside < ASIDE_MOST * scale - 1e-9) {
        s.aside += ASIDE_STEP * scale;
        left = deepest(own);
      }
      if (left.depth > aim) refused = { ...left, k };
    }
    if (!refused) return;
    const { depth, t, k } = refused;
    throw new RangeError(
      `planFootSteps: step ${k} (foot ${compiled[k].foot}) takes the legs ${(depth * 1000).toFixed(0)} mm into each other at ${t.toFixed(2)} s, `
      + 'even with a small detour; turn less per pair of steps (`most`), lead with the foot on the side of the turn, or stand wider',
    );
  }

  /** A hand that is to stay at its place must reach it all the time. */
  function assertHandsReach() {
    const worst = [0, 1].map(() => ({ off: 0, turn: 0, from: null }));
    lookAt(framesOf(0, duration), (t) => {
      for (const i of [0, 1]) {
        const { residual } = figure.state.hands[i];
        if (!fixedHands[i] || residual <= FOOT_STEP_LIMITS.maxHandOff) continue;
        evalBody(t, _bodyTmp);
        const turn = _bodyTmp.yaw / DEG;
        worst[i].from ??= turn;
        if (residual > worst[i].off) Object.assign(worst[i], { off: residual, turn });
      }
    });
    worst.forEach(({ off, turn, from }, i) => {
      if (off) {
        throw new RangeError(
          `planFootSteps: the fixed ${i ? 'left' : 'right'} hand (${i}) cannot stay at its place: ${(off * 1000).toFixed(0)} mm are missing when the body has turned ${turn.toFixed(0)} deg, out of reach from ${from.toFixed(0)} deg on`,
        );
      }
    });
  }

  return Object.freeze({
    duration,
    steps: Object.freeze(compiled.map(({ foot, at, take, x, z, yaw, lift, ball }) => Object.freeze({ foot, at, take, x, z, yaw, lift, ball }))),
    landings: Object.freeze(compiled.map((s) => Object.freeze({
      t: s.end,
      foot: s.foot,
      position: Object.freeze([s.x, initFeet[s.foot].y, s.z]),
      way: measureBallPath(s, ballLen),
    }))),
    pose,
  });
}

/**
 * Plan a calm foot-by-foot turn in place laid over `base`.
 *
 * @param {object} figure - NEngine figure.
 * @param {object|function} base - Standing pose or `(t) => pose` that leaves both feet still.
 * @param {number|[number, number]} to - Relative turn angle in radians, or stage `[x, z]` point to face.
 * @param {object} [options]
 * @param {number} [options.pace=1] - Speed multiplier (> 1 turns faster).
 * @param {number} [options.most=Math.PI/3] - Max radians turned per pair of steps (default 60 deg).
 * @param {0|1} [options.lead] - Leading foot (default: the near foot on the side of the turn).
 * @param {number} [options.start=0] - Start time in seconds.
 * @param {[boolean, boolean]} [options.fixedHands] - Hands kept fixed in stage space; refused out of reach.
 * @returns {Readonly<{ duration: number, steps: ReadonlyArray, landings: ReadonlyArray, pose: function }>}
 */
export function planTurnInPlace(figure, base, to, options = {}) {
  assertValidFigure(figure, 'planTurnInPlace');
  const isBaseFn = typeof base === 'function';
  const base0 = isBaseFn ? base(0) : base;
  assertValidStandingPose(base0, 'planTurnInPlace');

  const {
    pace = 1,
    most = DEFAULT_MOST,
    lead = null,
    start = 0,
    fixedHands = [false, false],
  } = options;

  if (!Number.isFinite(pace) || pace <= 0) throw new RangeError(`planTurnInPlace: pace must be positive (got ${pace})`);
  if (!Number.isFinite(most) || most <= 0) throw new RangeError(`planTurnInPlace: most must be positive (got ${most})`);
  if (!Number.isFinite(start) || start < 0) throw new RangeError(`planTurnInPlace: start must be non-negative (got ${start})`);
  if (lead !== null && lead !== 0 && lead !== 1) throw new RangeError(`planTurnInPlace: lead must be 0 or 1 (got ${lead})`);

  let angle;
  if (typeof to === 'number') {
    if (!Number.isFinite(to)) throw new RangeError(`planTurnInPlace: angle must be finite (got ${to})`);
    angle = to;
  } else if (Array.isArray(to) && to.length === 2 && Number.isFinite(to[0]) && Number.isFinite(to[1])) {
    const dx = to[0] - (base0.root.x || 0);
    const dz = to[1] - (base0.root.z || 0);
    if (Math.hypot(dx, dz) < 1e-6) {
      throw new RangeError('planTurnInPlace: target point coincides with the figure root');
    }
    angle = wrapAngle(Math.atan2(dx, dz) - (base0.root.yaw || 0));
  } else {
    throw new RangeError('planTurnInPlace: expected a finite angle in radians or stage point [x, z]');
  }

  if (Math.abs(angle) < 1e-9) {
    return planFootSteps(figure, base, [], { duration: start, fixedHands });
  }

  const pairs = Math.max(1, Math.ceil(Math.abs(angle) / most - 1e-9));
  let first = DEFAULT_FIRST;
  let share = DEFAULT_SHARE;
  let second = DEFAULT_SECOND;
  if (pairs > 1) {
    first *= MULTI_STEP_FACTOR;
    share *= MULTI_SHARE_FACTOR;
    second *= MULTI_STEP_FACTOR;
  }

  const invPace = 1 / pace;
  first *= invPace;
  share *= invPace;
  second *= invPace;
  const gap = PAIR_GAP * invPace;
  const leadWin = DEFAULT_LEAD * invPace;
  const settleWin = DEFAULT_SETTLE * invPace;
  const near = lead !== null ? lead : (angle >= 0 ? 1 : 0);
  const far = 1 - near;

  const r0x = base0.root.x || 0;
  const r0z = base0.root.z || 0;
  const about = (p, a) => {
    const c = Math.cos(a);
    const s = Math.sin(a);
    const dx = p[0] - r0x;
    const dz = p[2] - r0z;
    return [r0x + dx * c + dz * s, r0z - dx * s + dz * c];
  };

  const steps = [];
  const one = first + share + second;
  const t0 = start + leadWin;
  for (let i = 0; i < pairs; i++) {
    const aStart = t0 + i * (one + gap);
    const aEnd = ((i + 1) / pairs) * angle;
    const pNear = about(base0.feet[near].pos, aEnd);
    const pFar = about(base0.feet[far].pos, aEnd);
    steps.push(
      {
        foot: near,
        at: aStart,
        take: first,
        x: pNear[0],
        z: pNear[1],
        yaw: (base0.feet[near].yaw || 0) + aEnd,
        lift: LIFT_NEAR,
        ball: false,
      },
      {
        foot: far,
        at: aStart + first + share,
        take: second,
        x: pFar[0],
        z: pFar[1],
        yaw: (base0.feet[far].yaw || 0) + aEnd,
        lift: LIFT_FAR,
        ball: true,
      },
    );
  }

  return planFootSteps(figure, base, steps, {
    fixedHands,
    lead: leadWin,
    settle: settleWin,
    chestLead: CHEST_LEAD * Math.min(1, invPace),
    headLead: HEAD_LEAD * Math.min(1, invPace),
  });
}

// ── Audit ────────────────────────────────────────────────────────────────────

const pct = (v) => `${(v * 100).toFixed(0)} %`;
const cm = (v) => `${(v * 100).toFixed(1)} cm`;
const SAYS = {
  FEET_TOGETHER: () => 'has both feet off the ground',
  STEP_HURRIED: (v) => `takes a step in no more than ${v.measured.toFixed(3)} s (at least ${v.required} s)`,
  NO_REST_BETWEEN: (v) => `has both feet down for less than ${v.measured.toFixed(3)} s between steps (at least ${v.required} s)`,
  FOOT_HIGH: (v) => `lifts ${cm(v.measured)} (at most ${cm(v.required)})`,
  FOOT_SLIPS: (v) => `slips ${(v.measured * 1000).toFixed(2)} mm while it stands (at most ${v.required * 1000} mm)`,
  WEIGHT_WRONG: (v) => `is lifted with the hips only ${pct(v.measured)} of the way to the standing foot (at least ${pct(v.required)})`,
  KNEES_BEND: (v) => `knee bends ${v.measured.toFixed(1)} deg (at most ${v.required})`,
  HIPS_DROP: (v) => `hips drop ${cm(v.measured)} (at most ${cm(v.required)})`,
  HAND_OFF_PLACE: (v) => `hand is ${(v.measured * 1000).toFixed(0)} mm off its place (at most ${v.required * 1000} mm)`,
};

/**
 * Looks at every frame of the posed figure, not at the plan. It is for turns and small steps on the
 * spot on level ground, which begin with both feet down: each foot's height on the first frame is its ground, whatever
 * `root.y` does. The rolling heel of a walk counts as slipping here.
 *
 * @param {object} figure - NEngine figure.
 * @param {object} plan - A plan, or only `{ duration }` when `observe` is given.
 * @param {object} [options]
 * @param {number} [options.fps=60]
 * @param {function|null} [options.observe=null] - `(t, frame) => pose | void` in place of `plan.pose`;
 *   without a returned pose it has posed the figure itself.
 * @returns {object} `{ ok, violations, warnings, checked: { frames, steps } }`; a finding is
 *   `{ code, id, frame, until?, measured, required, message }`.
 */
export function auditFootSteps(figure, plan, { fps = 60, observe = null } = {}) {
  assertValidFigure(figure, 'auditFootSteps');
  if (!(Number.isFinite(fps) && fps > 0)) throw new RangeError(`auditFootSteps: fps must be positive (got ${fps})`);
  if (!(plan?.duration >= 0)) throw new RangeError(`auditFootSteps: expected a plan with a duration (got ${plan?.duration})`);
  if (!observe && typeof plan.pose !== 'function') {
    throw new TypeError('auditFootSteps: expected a plan with pose(t, out) or an observe callback');
  }

  const L = FOOT_STEP_LIMITS;
  const s = figure.dims.scale;
  const endFrame = Math.round(plan.duration * fps);
  const poseBuf = observe ? null : createPoseBuffer();
  const who = figure.name || 'figure';
  const footId = (i) => `${who}.${i ? 'left' : 'right'}`;

  const violations = [];
  const report = (code, id, frame, until, measured, required) => {
    const v = { code, id, frame, ...(until > frame ? { until } : {}), measured, required };
    v.message = `${id} ${SAYS[code](v)} at frame ${frame}${until > frame ? ` to ${until}` : ''}`;
    violations.push(v);
  };

  // One finding per unbroken stretch of frames, with its worst value.
  const open = new Map();
  const watch = (bad, code, id, frame, measured, required) => {
    const key = code + id;
    const cur = open.get(key);
    if (bad && cur) {
      cur.until = frame;
      cur.measured = code === 'WEIGHT_WRONG' ? Math.min(cur.measured, measured) : Math.max(cur.measured, measured);
    } else if (bad) {
      open.set(key, { code, id, frame, until: frame, measured, required });
    } else if (cur) {
      report(cur.code, cur.id, cur.frame, cur.until, cur.measured, cur.required);
      open.delete(key);
    }
  };

  const steps = [];
  const ground = [0, 0];           // height of each sole on the first frame
  const stepOf = [null, null];     // the step a foot is in
  const standOf = [null, null];    // ankle, ball and heel at the start of its stand
  const marks = [0, 1].map(() => [new T.Vector3(), new T.Vector3(), new T.Vector3()]);
  const hipSockets = [new T.Vector3(), new T.Vector3()];
  const hipHeights = [];
  const geomDrops = [];
  const legStand = figure.dims.legStand;
  let standHeight = -Infinity;     // highest hips with both feet down

  for (let f = 0; f <= endFrame; f++) {
    const t = f / fps;
    const posed = observe ? observe(t, f) : plan.pose(t, poseBuf);
    if (posed?.root && posed.feet) figure.applyPose(posed);
    figure.root.updateWorldMatrix(true, true);

    const hipPos = figure.hips.getWorldPosition(_hp);
    const off = [false, false];
    const soleH = [0, 0];
    if (f === 0) {
      const soles = figure.state.feet.map((foot) => foot.soleWorldY);
      for (let i = 0; i < 2; i++) ground[i] = figure.pose.feet[i].planted ? soles[i] : Math.min(...soles);
    }

    for (let i = 0; i < 2; i++) {
      const leg = figure.legs[i];
      const id = footId(i);
      soleH[i] = figure.state.feet[i].soleWorldY - ground[i];
      off[i] = !figure.pose.feet[i].planted || soleH[i] > OFF_GROUND_EPS * s;

      const m = marks[i];
      leg.end.getWorldPosition(m[0]);
      m[1].set(0, -RIG.ankleY, RIG.ball).applyMatrix4(leg.end.matrixWorld);
      m[2].set(0, -RIG.ankleY, -RIG.heel).applyMatrix4(leg.end.matrixWorld);
      let drift = 0;
      if (off[i]) {
        if (!stepOf[i]) steps.push(stepOf[i] = { foot: i, f0: f, f1: f });
        stepOf[i].f1 = f;
        standOf[i] = null;
      } else {
        stepOf[i] = null;
        standOf[i] ??= m.map((p) => p.clone());
        drift = Math.max(...m.map((p, k) => p.distanceTo(standOf[i][k])));
      }

      leg.start.getWorldPosition(_va);
      hipSockets[i].copy(_va);
      _vb.copy(leg.mid).applyMatrix4(figure.body.matrixWorld);
      const bend = _v1.subVectors(_vb, _va).angleTo(_v2.subVectors(m[0], _vb)) / DEG;
      watch(soleH[i] > L.maxLift * s, 'FOOT_HIGH', id, f, soleH[i], L.maxLift * s);
      watch(drift > L.maxSlip, 'FOOT_SLIPS', id, f, drift, L.maxSlip);
      watch(bend > L.maxKnee, 'KNEES_BEND', id, f, bend, L.maxKnee);
      const { residual } = figure.state.hands[i];
      watch(residual > L.maxHandOff, 'HAND_OFF_PLACE', id, f, residual, L.maxHandOff);
    }

    const hipH = hipPos.y;
    hipHeights.push(hipH);
    const rMin = 0.5 * Math.hypot(
      (marks[1][0].x - marks[0][0].x) - (hipSockets[1].x - hipSockets[0].x),
      (marks[1][0].z - marks[0][0].z) - (hipSockets[1].z - hipSockets[0].z),
    );
    geomDrops.push(legStand - Math.sqrt(Math.max(0, legStand * legStand - rMin * rMin)));
    if (!off[0] && !off[1]) standHeight = Math.max(standHeight, hipH);
    watch(off[0] && off[1], 'FEET_TOGETHER', who, f, 2, 0);

    // Where the hips lie on the way from the lifted foot (0) to the standing one (1).
    for (let i = 0; i < 2; i++) {
      const from = marks[i][0];
      const to = marks[1 - i][0];
      const dx = to.x - from.x;
      const dz = to.z - from.z;
      const share = ((hipPos.x - from.x) * dx + (hipPos.z - from.z) * dz) / (dx * dx + dz * dz);
      const lifted = off[i] && !off[1 - i] && soleH[i] > L.weightHeight * s;
      watch(lifted && share < L.minWeightShare, 'WEIGHT_WRONG', footId(i), f, share, L.minWeightShare);
    }
  }

  if (standHeight === -Infinity) standHeight = hipHeights[0];
  hipHeights.forEach((h, f) => {
    const drop = Math.max(0, standHeight - geomDrops[f] - h);
    watch(drop > L.maxHipsDrop * s, 'HIPS_DROP', who, f, drop, L.maxHipsDrop * s);
  });
  for (const { code, id } of [...open.values()]) watch(false, code, id);

  // `n` frames in a row last less than `n + 1` frames; only what is too short even so is reported, so
  // that a low frame rate or another start time raises no false alarm.
  steps.forEach((st, k) => {
    const take = (st.f1 - st.f0 + 2) / fps;
    if (take < L.minStep - 1e-9) report('STEP_HURRIED', footId(st.foot), st.f0, st.f1, take, L.minStep);
    const prev = steps[k - 1];
    const rest = prev ? (st.f0 - prev.f1) / fps : Infinity;
    if (rest > 0 && rest <= L.minRest + 1e-9) report('NO_REST_BETWEEN', who, prev.f1 + 1, st.f0 - 1, rest, L.minRest);
  });

  return withChecked(
    { ok: violations.length === 0, violations, warnings: [] },
    { frames: endFrame + 1, steps: steps.length },
    { name: 'auditFootSteps' },
  );
}
