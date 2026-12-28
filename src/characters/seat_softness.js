/**
 * NEngine Character-to-Cushion Softness Coupling (`pressSeat`, `pressBed`, `seatContactsOf`)
 *
 * Connects posed figures (sitting or lying) to `pressSoft()` and `seatSinkOf()` in
 * `src/library/soft_press.js`:
 *
 *   - `figureMassOf(figure, massOverride)`      — Stature- and build-scaled body mass (kg)
 *   - `isSoftSeat(seat)`                        — Zero-allocation check for compliant surfaces
 *   - `seatContactsOf(figure, pose, seat, opts)`— Real-weight contact descriptors (N) for pelvis,
 *                                                 thighs, backrest, resting hands/forearms, or
 *                                                 full-body lying support
 *   - `pressSeat(planOrPose, seat, t, opts)`    — Frame-pure cushion indentation & viscoelastic
 *                                                 rebound synchronized with `seatSinkOf()`
 *   - `pressBed(planOrPose, bed, t, opts)`      — Sitting-on-edge or lying-on-mattress wrapper
 *   - `armrestSurfaceAt(seat, side, zOrPoint)`  — Exact curved armrest top surface, slope & pitch
 *   - `groundSeatedHands(figure, pose, seat)`   — Grounds armrest hands & forearms onto the real
 *                                                 armrest curve (`gap <= 3 mm`, `0` clip)
 *   - `measureSeatContact(figure, pose, seat)`  — Exact ray-triangle gap/penetration/dent &
 *                                                 seated hand-support readout
 *
 * Hard seats (wood, stone, metal — `softnessLevel <= 0`) short-circuit immediately with 0.000 mm
 * deformation, zero allocations (when `opts.out` is passed), and zero geometry dirtiness.
 * Pure function of `(planOrPose, seat, t)`: bit-identical in Forward, Reverse, and Shuffled order.
 */

import * as T from '../core/three.js';
import { clamp } from '../core/math.js';
import { solve2BoneSoftIK } from '../kinematics/index.js';
import { GRAVITY } from '../library/physical.js';
import {
  SOFT_CONTACT_SHAPES,
  isSoftThing,
  pressSoft,
  sampleSoftRestHeight,
  sampleSoftSurfaceWorldY,
  seatSinkOf,
  softTargetsOf,
} from '../library/soft_press.js';
import { RIG, clonePose } from './figures.js';

const PI = Math.PI;
const UP = new T.Vector3(0, 1, 0);
const DEFAULT_SIT_RAMP = 0.50;    // ~500 ms progressive weight transfer onto an upholstered cushion
const PELVIS_BOTTOM_RIG = 0.102;  // `figures.js`: egg center -0.006, vertical radius 0.096
const PALM_BOTTOM_RIG = 0.0085;   // drawn palm underside offset below `pose.hands[i].pos`
const HAND_SUPPORT_LIMIT = 0.004; // max allowed air gap (4 mm) for grounded seated hands
const _restDir = new T.Vector3(0, -0.6, 0.8);
const _restPoleR = new T.Vector3(-0.28, -0.8, -0.6).normalize();
const _restPoleL = new T.Vector3(0.28, -0.8, -0.6).normalize();
const _qAux0 = new T.Quaternion();
const _qAux1 = new T.Quaternion();
const _vAux0 = new T.Vector3();
const _vAux1 = new T.Vector3();
const _vAux2 = new T.Vector3();
const _vAux3 = new T.Vector3();
const _armrestCache = new WeakMap();

// Module-scoped scratch buffers (zero per-frame heap churn in the hot loop).
const _v0 = new T.Vector3();
const _v1 = new T.Vector3();
const _v2 = new T.Vector3();
const _v3 = new T.Vector3();
const _v4 = new T.Vector3();
const _v5 = new T.Vector3();
const _hipW = new T.Vector3();
const _segOrigin = new T.Vector3();
const _worldThigh = new T.Vector3();
const _lHip = new T.Vector3();
const _lKnee = new T.Vector3();
const _lAnk = new T.Vector3();
const _axisW = new T.Vector3();
const _trunkUp = new T.Vector3();
const _trunkBack = new T.Vector3();
const _qRoot = new T.Quaternion();
const _qH = new T.Quaternion();
const _qL = new T.Quaternion();
const _qT = new T.Quaternion();
const _qLum = new T.Quaternion();
const _qThor = new T.Quaternion();
const _e0 = new T.Euler(0, 0, 0, 'YXZ');
const _invMat = new T.Matrix4();
const _hitSeat = { target: null, topY: -Infinity };
const _hitSeg = { target: null, topY: -Infinity };
const _timingOut = { since: -Infinity, until: Infinity, ramp: undefined, markStays: undefined };
const _sitterOut = { figure: null, pose: null };
const _legOut = { mid: [0, 0, 0], end: [0, 0, 0], upperDir: [0, 0, 0], lowerDir: [0, 0, 0], bendDir: [0, 0, 0] };
const _legOpts = { limbType: 'leg', refVector: new T.Vector3(), softZone: 0 };
const _armOut = { mid: [0, 0, 0], end: [0, 0, 0], upperDir: [0, 0, 0], lowerDir: [0, 0, 0], bendDir: [0, 0, 0] };
const _armOpts = { limbType: 'arm', torsoQuat: new T.Quaternion(), softZone: 0 };
const _spineScratch = {
  lumbar: { pitch: 0, yaw: 0, roll: 0 },
  thoracic: { pitch: 0, yaw: 0, roll: 0 },
  cervical: { pitch: 0, yaw: 0, roll: 0 },
};

// Reusable internal contact pool for `pressSeat()` zero-GC evaluation.
const _contactPool = Array.from({ length: 24 }, () => ({
  at: [0, 0, 0],
  dir: [0, -1, 0],
  shape: undefined,
  radius: undefined,
  area: undefined,
  load: 0,
  yaw: 0,
  since: -Infinity,
  until: Infinity,
  ramp: undefined,
  markStays: undefined,
}));
const _activeContacts = [];
const _pressRes = { active: false, depth: 0, meshesTouched: 0, trianglesAdded: 0 };
const _pressOpts = { t: 0, space: 'world', maxEdge: null, recovery: null, markStays: undefined, out: _pressRes };

// Per-figure private height-grid cache so trouser draping follows deformed cushions without
// mutating `seat_fit.js`'s shared cached `prof.topGrid`.
const _seatGridCache = new WeakMap();
const _poseScratchCache = new WeakMap();

const smooth5 = (u) => {
  const c = u <= 0 ? 0 : u >= 1 ? 1 : u;
  return c * c * c * (10 + c * (6 * c - 15));
};

// ── Public Utilities ─────────────────────────────────────────────────────────

/**
 * Estimates body mass (kg) from a figure's stature and build (`70 * s^3 * (0.7 + 0.3 * b^2)`),
 * or validates an explicit positive `massOverride`.
 */
export function figureMassOf(figure, massOverride = null) {
  if (massOverride != null) {
    if (typeof massOverride !== 'number' || !Number.isFinite(massOverride) || massOverride <= 0) {
      throw new RangeError(`figureMassOf: mass must be finite and positive (got ${massOverride})`);
    }
    return massOverride;
  }
  if (!figure || typeof figure !== 'object') return 75;
  const s = figure.dims?.scale ?? (typeof figure.height === 'number' ? figure.height / 1.768 : 1);
  const b = figure.build || 1;
  return 70 * s * s * s * (0.7 + 0.3 * b * b);
}

/**
 * Zero-allocation check: `true` iff `seat` has at least one compliant soft surface
 * (`softnessLevel > 0`). Hard wood, stone, and metal seats return `false` immediately.
 */
export function isSoftSeat(seat) {
  return isSoftThing(seat);
}

// ── Internal Kinematic & Cushion Helpers ─────────────────────────────────────

function stageMatrixOf(figure, seat) {
  const parent = figure?.root?.parent || seat?.parent || null;
  if (!parent || !parent.isObject3D) return null;
  parent.updateWorldMatrix(true, false);
  const e = parent.matrixWorld.elements;
  // Fast identity check so the common origin-stage case skips matrix multiplies completely.
  if (
    e[0] === 1 && e[5] === 1 && e[10] === 1 && e[15] === 1
    && e[1] === 0 && e[2] === 0 && e[3] === 0 && e[4] === 0
    && e[6] === 0 && e[7] === 0 && e[8] === 0 && e[9] === 0
    && e[11] === 0 && e[12] === 0 && e[13] === 0 && e[14] === 0
  ) return null;
  return parent.matrixWorld;
}

function stageToWorld(stageMat, x, y, z, out) {
  out.set(x, y, z);
  if (stageMat) out.applyMatrix4(stageMat);
  return out;
}

function rootLocalToWorld(root, lx, ly, lz, stageMat, out) {
  const yaw = root?.yaw || 0;
  const cs = Math.cos(yaw);
  const sn = Math.sin(yaw);
  const sx = (root?.x || 0) + lx * cs + lz * sn;
  const sy = (root?.y || 0) + ly;
  const sz = (root?.z || 0) - lx * sn + lz * cs;
  out.set(sx, sy, sz);
  if (stageMat) out.applyMatrix4(stageMat);
  return out;
}

function stagePointToRootLocalXYZ(root, px, py, pz, out) {
  const dx = px - (root?.x || 0);
  const dy = py - (root?.y || 0);
  const dz = pz - (root?.z || 0);
  const yaw = root?.yaw || 0;
  const cs = Math.cos(yaw);
  const sn = Math.sin(yaw);
  out.set(dx * cs - dz * sn, dy, dx * sn + dz * cs);
  return out;
}

function resolveSpine(pose) {
  if (pose.spineDistribution?.lumbar && pose.spineDistribution?.thoracic) {
    return pose.spineDistribution;
  }
  const sp = pose.spine;
  const p = sp?.pitch || 0;
  const y = sp?.yaw || 0;
  const r = sp?.roll || 0;
  _spineScratch.lumbar.pitch = 0.42 * p;
  _spineScratch.lumbar.yaw = 0.14 * y;
  _spineScratch.lumbar.roll = 0.35 * r;
  _spineScratch.thoracic.pitch = 0.58 * p;
  _spineScratch.thoracic.yaw = 0.86 * y;
  _spineScratch.thoracic.roll = 0.65 * r;
  return _spineScratch;
}

function computeTorsoFrames(pose) {
  const root = pose.root;
  const h = pose.hips || {};
  const sd = resolveSpine(pose);
  _qRoot.setFromAxisAngle(UP, root?.yaw || 0);
  _qH.setFromEuler(_e0.set(h.pitch || 0, h.yaw || 0, h.roll || 0, 'YXZ'));
  _qL.setFromEuler(_e0.set(sd.lumbar.pitch || 0, sd.lumbar.yaw || 0, sd.lumbar.roll || 0, 'YXZ'));
  _qT.setFromEuler(_e0.set(sd.thoracic.pitch || 0, sd.thoracic.yaw || 0, sd.thoracic.roll || 0, 'YXZ'));
  _qLum.copy(_qH).multiply(_qL);
  _qThor.copy(_qLum).multiply(_qT);
  // World-aligned trunk up & rear vectors (root yaw * thoracic orientation).
  _trunkUp.set(0, 1, 0).applyQuaternion(_qThor).applyQuaternion(_qRoot).normalize();
  _trunkBack.set(0, 0, -1).applyQuaternion(_qThor).applyQuaternion(_qRoot).normalize();
}

/** Pure zero-GC leg joint predictor (hip, knee, ankle in root-local coordinates). */
function predictLegRootLocal(figure, pose, i, hipOut, kneeOut, ankleOut) {
  const side = i ? 1 : -1;
  const s = figure?.dims?.scale ?? 1;
  const ankleH = figure?.dims?.ankle ?? (RIG.ankleY * s);
  const f = pose.feet?.[i];
  const r = pose.root || { x: 0, y: 0, z: 0, yaw: 0 };
  const h = pose.hips || {};

  _e0.set(h.pitch || 0, h.yaw || 0, h.roll || 0, 'YXZ');
  hipOut.set(side * RIG.hipX * s, 0, 0).applyEuler(_e0);
  hipOut.x += h.dx || 0;
  hipOut.y += h.dy || 0;
  hipOut.z += h.dz || 0;

  if (!f || (!f.pos && !f.anklePos)) {
    kneeOut.set(hipOut.x, hipOut.y, hipOut.z + RIG.thigh * s);
    ankleOut.set(hipOut.x, Math.max(ankleH, hipOut.y - RIG.shin * s), hipOut.z + RIG.thigh * s);
    return;
  }

  const yawLocal = (f.yaw ?? r.yaw) - r.yaw;
  const pitch = f.pitch || 0;
  const toeBend = f.toeBend || 0;

  if (f.anklePos) {
    stagePointToRootLocalXYZ(r, f.anklePos[0], f.anklePos[1], f.anklePos[2], ankleOut);
  } else {
    const pivot = pitch > 0 ? RIG.ball * s : pitch < 0 ? -RIG.heel * s : 0;
    const forePitch = Math.max(0, pitch - toeBend);
    const toeExtra = 0.073 * s;
    const along = pivot - pivot * Math.cos(pitch) + ankleH * Math.sin(pitch)
      + (forePitch > 1e-6 ? toeExtra * (1 - Math.cos(forePitch)) : 0);
    const up = ankleH * Math.cos(pitch) + pivot * Math.sin(pitch)
      + (forePitch > 1e-6 ? toeExtra * Math.sin(forePitch) : 0);
    const fx = Math.sin(f.yaw ?? r.yaw);
    const fz = Math.cos(f.yaw ?? r.yaw);
    stagePointToRootLocalXYZ(r, f.pos[0] + fx * along, f.pos[1] + up, f.pos[2] + fz * along, ankleOut);
  }

  if (f.knee) _legOpts.refVector.set(f.knee[0], f.knee[1], f.knee[2]);
  else _legOpts.refVector.set(side * 0.08, 0, 1).applyAxisAngle(UP, yawLocal);
  _legOpts.softZone = 0.004 * (RIG.thigh + RIG.shin) * s;
  solve2BoneSoftIK(hipOut, ankleOut, RIG.thigh * s, RIG.shin * s, 0, _legOpts, _legOut);
  kneeOut.set(_legOut.mid[0], _legOut.mid[1], _legOut.mid[2]);
  ankleOut.set(_legOut.end[0], _legOut.end[1], _legOut.end[2]);
}

/**
 * Closed-form inverse of `giveUnder()`'s smooth cubic stop:
 *   `d = x / (1 + (x/S)^3)^(1/3)`  =>  `x = d / (1 - (d/S)^3)^(1/3)`
 * Returns the exact real-world force (N) in `[0, maxLoad]` that compresses `tg` to `desiredDepth`.
 */
function solveLoadForDepth(tg, desiredDepth, maxLoad, maxDepth) {
  if (desiredDepth <= 0 || maxLoad <= 0 || maxDepth <= 0) return 0;
  if (desiredDepth >= maxDepth) return maxLoad;
  const S = tg.maxStrain * tg.thickness;
  if (S > 1e-5 && maxDepth < S * 0.9995) {
    const rD = desiredDepth / S;
    const rM = maxDepth / S;
    const xD = desiredDepth / Math.cbrt(Math.max(1e-9, 1 - rD * rD * rD));
    const xM = maxDepth / Math.cbrt(Math.max(1e-9, 1 - rM * rM * rM));
    return clamp(maxLoad * (xD / xM), 0, maxLoad);
  }
  return clamp(maxLoad * (desiredDepth / maxDepth), 0, maxLoad);
}

/** Finds the horizontal (`axis === 1`) soft target directly beneath `(wx, wz)`, or nearest within `margin`. */
function findHorizontalTargetAt(targets, wx, wz, margin, preferredY, hitOut) {
  let best = null;
  let bestScore = Infinity;
  let bestTopWorldY = -Infinity;

  for (let i = 0; i < targets.length; i++) {
    const tg = targets[i];
    if (tg.axis !== 1) continue;
    const me = tg.mesh.matrixWorld.elements;
    _axisW.set(me[4], me[5], me[6]).normalize();
    if (_axisW.y < 0.35) continue;

    _invMat.copy(tg.mesh.matrixWorld).invert();
    _v0.set(wx, 0, wz).applyMatrix4(_invMat);
    const bb = tg.restBox;
    const dx = _v0.x < bb.min.x ? bb.min.x - _v0.x : _v0.x > bb.max.x ? _v0.x - bb.max.x : 0;
    const dz = _v0.z < bb.min.z ? bb.min.z - _v0.z : _v0.z > bb.max.z ? _v0.z - bb.max.z : 0;
    const distXZ = Math.hypot(dx, dz);
    if (distXZ > margin) continue;

    const localTop = sampleSoftRestHeight(tg, _v0.x, _v0.z);
    _v1.set(clamp(_v0.x, bb.min.x, bb.max.x), localTop, clamp(_v0.z, bb.min.z, bb.max.z)).applyMatrix4(tg.mesh.matrixWorld);
    const worldTopY = _v1.y;

    // Prefer targets directly under (wx, wz); break ties by vertical proximity to preferredY (or highest surface).
    let score = distXZ * 10;
    if (preferredY != null) {
      // Avoid picking a raised pillow beside a sitter when the sitter is lower than the pillow's middle.
      if (distXZ > 0 && preferredY < worldTopY - tg.thickness * 0.5) continue;
      score += Math.abs(worldTopY - preferredY);
    } else {
      score -= worldTopY * 0.01;
    }
    if (score < bestScore) {
      bestScore = score;
      best = tg;
      bestTopWorldY = worldTopY;
    }
  }
  if (!best) return null;
  hitOut.target = best;
  hitOut.topY = bestTopWorldY;
  return hitOut;
}

function allocContact(outArr, poolCursor, usePool) {
  if (usePool && poolCursor < _contactPool.length) {
    const c = _contactPool[poolCursor];
    c.dir = null;
    c.shape = undefined;
    c.radius = undefined;
    c.area = undefined;
    c.load = 0;
    c.yaw = 0;
    c.since = -Infinity;
    c.until = Infinity;
    c.ramp = undefined;
    c.markStays = undefined;
    outArr.push(c);
    return c;
  }
  const c = { at: [0, 0, 0], load: 0 };
  outArr.push(c);
  return c;
}

function assignTiming(c, since, until, ramp, markStays) {
  if (since !== -Infinity) c.since = since;
  if (until !== Infinity) c.until = until;
  if (ramp !== undefined) c.ramp = ramp;
  if (markStays !== undefined) c.markStays = markStays;
}

// ── Contact Builder (`seatContactsOf`) ───────────────────────────────────────

function collectContactsInto(figure, pose, seat, opts, outArr, usePool, statsOut) {
  outArr.length = 0;
  if (statsOut) { statsOut.sink = 0; statsOut.weight = 0; statsOut.mode = 'none'; }
  if (!pose || !isSoftThing(seat)) return outArr;

  const targets = softTargetsOf(seat);
  if (targets.length === 0) return outArr;

  seat.updateWorldMatrix(true, true);
  const stageMat = stageMatrixOf(figure, seat);

  const s = figure?.dims?.scale ?? (typeof figure?.height === 'number' ? figure.height / 1.768 : 1);
  const b = figure?.build || 1;
  const seatDrop = figure?.dims?.seatDrop ?? (RIG.seatDrop * s);
  const mass = figureMassOf(figure, opts?.mass ?? null);
  const weight = mass * GRAVITY;

  const since = opts?.since ?? -Infinity;
  const until = opts?.until ?? Infinity;
  const ramp = opts?.ramp !== undefined ? opts.ramp : (Number.isFinite(since) ? DEFAULT_SIT_RAMP : undefined);
  const markStays = opts?.markStays;
  const syncDepth = opts?.syncDepth ?? 'auto';
  const loadScale = opts?.loadScale ?? 1;

  const root = pose.root || { x: 0, y: 0, z: 0, yaw: 0 };
  const hips = pose.hips || { dx: 0, dy: 0, dz: 0, pitch: 0, yaw: 0, roll: 0 };
  const hipYaw = (root.yaw || 0) + (hips.yaw || 0);

  computeTorsoFrames(pose);
  const hipW = rootLocalToWorld(root, hips.dx || 0, hips.dy || 0, hips.dz || 0, stageMat, _hipW);
  const isLying = opts?.mode === 'lying' || (opts?.mode !== 'seated' && _trunkUp.y <= 0.61);
  if (statsOut) { statsOut.weight = weight; statsOut.mode = isLying ? 'lying' : 'seated'; }

  let cursor = 0;

  if (isLying) {
    // ── Full-Body Lying Contact Distribution (Winter 2009 segment weight shares) ──
    const pelvisHit = findHorizontalTargetAt(targets, hipW.x, hipW.z, 0.28, hipW.y, _hitSeat);
    if (!pelvisHit) return outArr;

    const pelvisArea = SOFT_CONTACT_SHAPES.buttock.area * s * s * b;
    const pelvisFullLoad = weight * 0.34 * loadScale;
    const pelvisFullSink = seatSinkOf(seat, {
      load: pelvisFullLoad, area: pelvisArea, material: pelvisHit.target.material, thickness: pelvisHit.target.thickness,
    });
    if (statsOut) statsOut.sink = pelvisFullSink;

    const pelvisUnderY = hipW.y - 0.105 * s;
    const pelvisImm = pelvisHit.topY - pelvisUnderY;
    const contactFrac = syncDepth === 'load'
      ? (pelvisUnderY <= pelvisHit.topY + 0.04 * s ? 1 : 0)
      : (pelvisImm <= -0.025 * s ? 0 : clamp((pelvisImm + 0.015 * s) / Math.max(0.025, pelvisFullSink + 0.015 * s), 0, 1));
    if (contactFrac <= 0) return outArr;

    // 1. Pelvis / hips (34% body weight)
    {
      const c = allocContact(outArr, cursor++, usePool);
      c.at[0] = hipW.x; c.at[1] = pelvisHit.topY; c.at[2] = hipW.z;
      c.shape = 'buttock';
      c.load = syncDepth === 'load'
        ? pelvisFullLoad
        : solveLoadForDepth(pelvisHit.target, Math.max(0.004, Math.min(pelvisFullSink, Math.max(0, pelvisImm))), pelvisFullLoad, pelvisFullSink);
      if (c.load < pelvisFullLoad * contactFrac * 0.35) c.load = pelvisFullLoad * contactFrac;
      c.area = pelvisArea;
      c.yaw = hipYaw;
      assignTiming(c, since, until, ramp, markStays);
    }

    // 2. Upper back / shoulders / thorax (32% body weight)
    _v3.set(0, 0.30 * s, 0).applyQuaternion(_qThor).applyQuaternion(_qRoot);
    _segOrigin.set(hipW.x + _v3.x, hipW.y + _v3.y, hipW.z + _v3.z);
    const thorHit = findHorizontalTargetAt(targets, _segOrigin.x, _segOrigin.z, 0.20, _segOrigin.y, _hitSeg);
    if (thorHit && _segOrigin.y - 0.13 * s <= thorHit.topY + 0.06 * s) {
      const c = allocContact(outArr, cursor++, usePool);
      c.at[0] = _segOrigin.x; c.at[1] = thorHit.topY; c.at[2] = _segOrigin.z;
      c.radius = 0.165 * s;
      c.area = 0.11 * s * s * b;
      c.load = weight * 0.32 * contactFrac * loadScale;
      c.yaw = hipYaw;
      assignTiming(c, since, until, ramp, markStays);
    }

    // 3. Head (8% body weight — presses head pillow if present, else mattress)
    _v3.set(0, (RIG.shoulderY + 0.14) * s, 0).applyQuaternion(_qThor).applyQuaternion(_qRoot);
    _segOrigin.set(hipW.x + _v3.x, hipW.y + _v3.y, hipW.z + _v3.z);
    const headHit = findHorizontalTargetAt(targets, _segOrigin.x, _segOrigin.z, 0.18, _segOrigin.y, _hitSeg);
    if (headHit && _segOrigin.y - 0.11 * s <= headHit.topY + 0.08 * s) {
      const c = allocContact(outArr, cursor++, usePool);
      c.at[0] = _segOrigin.x; c.at[1] = headHit.topY; c.at[2] = _segOrigin.z;
      c.shape = 'head';
      c.area = SOFT_CONTACT_SHAPES.head.area * s * s;
      c.load = weight * 0.08 * contactFrac * loadScale;
      c.yaw = hipYaw;
      assignTiming(c, since, until, ramp, markStays);
    }

    // 4. Thighs (8% each) & calves/heels (5% each)
    for (let i = 0; i < 2; i++) {
      predictLegRootLocal(figure, pose, i, _lHip, _lKnee, _lAnk);
      // Mid-thigh
      rootLocalToWorld(root, 0.5 * (_lHip.x + _lKnee.x), 0.5 * (_lHip.y + _lKnee.y), 0.5 * (_lHip.z + _lKnee.z), stageMat, _segOrigin);
      const thHit = findHorizontalTargetAt(targets, _segOrigin.x, _segOrigin.z, 0.14, _segOrigin.y, _hitSeg);
      if (thHit && _segOrigin.y - 0.095 * s <= thHit.topY + 0.05 * s) {
        const c = allocContact(outArr, cursor++, usePool);
        c.at[0] = _segOrigin.x; c.at[1] = thHit.topY; c.at[2] = _segOrigin.z;
        c.radius = 0.088 * s;
        c.load = weight * 0.08 * contactFrac * loadScale;
        assignTiming(c, since, until, ramp, markStays);
      }
      // Mid-calf / heel
      rootLocalToWorld(root, 0.35 * _lKnee.x + 0.65 * _lAnk.x, 0.35 * _lKnee.y + 0.65 * _lAnk.y, 0.35 * _lKnee.z + 0.65 * _lAnk.z, stageMat, _segOrigin);
      const caHit = findHorizontalTargetAt(targets, _segOrigin.x, _segOrigin.z, 0.14, _segOrigin.y, _hitSeg);
      if (caHit && _segOrigin.y - 0.075 * s <= caHit.topY + 0.05 * s) {
        const c = allocContact(outArr, cursor++, usePool);
        c.at[0] = _segOrigin.x; c.at[1] = caHit.topY; c.at[2] = _segOrigin.z;
        c.radius = 0.068 * s;
        c.load = weight * 0.05 * contactFrac * loadScale;
        assignTiming(c, since, until, ramp, markStays);
      }
    }

    // 5. Resting hands on mattress beside torso
    if (Array.isArray(pose.hands)) {
      for (let i = 0; i < 2; i++) {
        const hp = pose.hands[i]?.pos;
        if (!hp) continue;
        stageToWorld(stageMat, hp[0], hp[1], hp[2], _segOrigin);
        const hHit = findHorizontalTargetAt(targets, _segOrigin.x, _segOrigin.z, 0.06, _segOrigin.y, _hitSeg);
        if (hHit && _segOrigin.y - hHit.topY >= -0.09 && _segOrigin.y - hHit.topY <= 0.045 * s) {
          const c = allocContact(outArr, cursor++, usePool);
          c.at[0] = _segOrigin.x; c.at[1] = hHit.topY; c.at[2] = _segOrigin.z;
          c.shape = 'hand';
          c.radius = 0.055 * s;
          c.load = weight * 0.03 * contactFrac * loadScale;
          assignTiming(c, since, until, ramp, markStays);
        }
      }
    }
    return outArr;
  }

  // ── Seated Contact Distribution (Pelvis, Thighs, Backrest, Forearms/Hands) ──
  const seatHit = findHorizontalTargetAt(targets, hipW.x, hipW.z, 0.22, hipW.y - seatDrop, _hitSeat);
  if (!seatHit) return outArr;

  const feet = pose.feet;
  const plantedCount = (feet?.[0]?.planted ? 1 : 0) + (feet?.[1]?.planted ? 1 : 0);
  const seatShare = plantedCount === 2 ? 0.80 : plantedCount === 1 ? 0.88 : 0.96;
  const seatArea = SOFT_CONTACT_SHAPES.buttock.area * s * s * b;
  const fullSeatLoad = weight * seatShare * loadScale;
  const fullSink = seatSinkOf(seat, {
    load: fullSeatLoad,
    area: seatArea,
    material: seatHit.target.material,
    thickness: seatHit.target.thickness,
  });
  if (statsOut) statsOut.sink = fullSink;

  const restTopY = seatHit.topY;
  const seatContactY = hipW.y - seatDrop;
  const pelvisBotY = hipW.y - PELVIS_BOTTOM_RIG * s;
  const immersion = restTopY - seatContactY;

  let buttockLoad = 0;
  if (syncDepth === 'load') {
    if (pelvisBotY < restTopY + 0.025 * s) buttockLoad = fullSeatLoad;
  } else {
    if (immersion >= fullSink) {
      buttockLoad = fullSeatLoad;
    } else if (immersion > 0) {
      buttockLoad = solveLoadForDepth(seatHit.target, immersion, fullSeatLoad, fullSink);
    } else if (pelvisBotY < restTopY) {
      // Initial flesh-meets-fabric touch just before anatomical seatContactY crosses restTopY.
      const touchSpan = Math.max(0.012, (PELVIS_BOTTOM_RIG - RIG.seatDrop) * s);
      const touchU = clamp((restTopY - pelvisBotY) / touchSpan, 0, 1);
      const initDepth = Math.min(fullSink * 0.12, 0.004 * smooth5(touchU));
      buttockLoad = solveLoadForDepth(seatHit.target, initDepth, fullSeatLoad, fullSink);
    }
  }

  const weightFrac = fullSeatLoad > 0 ? clamp(buttockLoad / fullSeatLoad, 0, 1) : 0;

  // 1. Primary Pelvis / Buttocks Contact
  if (buttockLoad > 0) {
    const c = allocContact(outArr, cursor++, usePool);
    c.at[0] = hipW.x;
    c.at[1] = restTopY;
    c.at[2] = hipW.z;
    c.shape = 'buttock';
    c.load = buttockLoad;
    c.area = seatArea;
    c.yaw = hipYaw;
    assignTiming(c, since, until, ramp, markStays);
  }

  // 2. Distal Thigh Contacts (extends dent footprint along splayed or deep-seat thighs without double-dipping)
  if (weightFrac > 0.05) {
    const thighRadius = 0.085 * s * (0.94 + 0.06 * b);
    const thighArea = PI * thighRadius * thighRadius;
    const thighBaseLoad = weight * 0.10 * weightFrac * loadScale;
    const thighCapDepth = Math.min(fullSink * 0.78, Math.max(0.004, immersion * 0.85));

    for (let i = 0; i < 2; i++) {
      predictLegRootLocal(figure, pose, i, _lHip, _lKnee, _lAnk);
      // Sample mid-distal thigh at 62% from hip to knee.
      const lx = _lHip.x + (_lKnee.x - _lHip.x) * 0.62;
      const ly = _lHip.y + (_lKnee.y - _lHip.y) * 0.62;
      const lz = _lHip.z + (_lKnee.z - _lHip.z) * 0.62;
      rootLocalToWorld(root, lx, ly, lz, stageMat, _worldThigh);

      const thHit = findHorizontalTargetAt(targets, _worldThigh.x, _worldThigh.z, 0.04, _worldThigh.y - thighRadius, _hitSeg);
      if (!thHit) continue;
      const thUnderY = _worldThigh.y - thighRadius * 0.85;
      const thGap = thUnderY - thHit.topY;
      if (thGap > 0.025 * s) continue; // raised/crossed upper leg stays clear of the cushion

      const thFullSink = seatSinkOf(seat, {
        load: thighBaseLoad, area: thighArea, material: thHit.target.material, thickness: thHit.target.thickness,
      });
      const thLoad = syncDepth === 'load'
        ? thighBaseLoad
        : solveLoadForDepth(thHit.target, Math.min(thFullSink, Math.max(0.002, thighCapDepth)), thighBaseLoad, thFullSink);
      if (thLoad <= 0) continue;

      const c = allocContact(outArr, cursor++, usePool);
      c.at[0] = _worldThigh.x;
      c.at[1] = thHit.topY;
      c.at[2] = _worldThigh.z;
      c.radius = thighRadius;
      c.area = thighArea;
      c.load = thLoad;
      assignTiming(c, since, until, ramp, markStays);
    }
  }

  // 3. Soft Backrest Contact (when leaning against an upholstered back / tufted quilting)
  if (weightFrac > 0.12) {
    const trunkLeanPitch = (hips.pitch || 0) + (pose.spine?.pitch || 0);
    // Forward lean (> 14 deg) pulls the back off the backrest; upright/reclined presses into it.
    if (trunkLeanPitch < 0.24) {
      // Mid-thoracic rear surface in world space.
      _v0.set(0, RIG.lumbarY * s, 0).applyQuaternion(_qLum);
      _v1.set(0, 0.16 * s, -0.125 * b * s).applyQuaternion(_qThor);
      const backLocalX = (hips.dx || 0) + _v0.x + _v1.x;
      const backLocalY = (hips.dy || 0) + _v0.y + _v1.y;
      const backLocalZ = (hips.dz || 0) + _v0.z + _v1.z;
      const backW = rootLocalToWorld(root, backLocalX, backLocalY, backLocalZ, stageMat, _v3);

      for (let ti = 0; ti < targets.length; ti++) {
        const tg = targets[ti];
        const me = tg.mesh.matrixWorld.elements;
        if (tg.axis === 1) _axisW.set(me[4], me[5], me[6]).normalize();
        else _axisW.set(me[8], me[9], me[10]).normalize();
        // Backrest target must have a predominantly horizontal outward normal.
        if (Math.abs(_axisW.y) > 0.72) continue;
        // Backrest outward normal should oppose the torso's rear direction (dot < -0.35).
        if (_trunkBack.dot(_axisW) > -0.35) continue;

        _invMat.copy(tg.mesh.matrixWorld).invert();
        _v0.copy(backW).applyMatrix4(_invMat);
        const bb = tg.restBox;
        const alongX = _v0.x >= bb.min.x - 0.12 && _v0.x <= bb.max.x + 0.12;
        const across = tg.axis === 1 ? _v0.z : _v0.y;
        const acrossMin = tg.axis === 1 ? bb.min.z : bb.min.y;
        const acrossMax = tg.axis === 1 ? bb.max.z : bb.max.y;
        if (!alongX || across < acrossMin - 0.14 || across > acrossMax + 0.14) continue;

        const faceCoord = tg.axis === 1 ? bb.max.y : bb.max.z;
        const ptAxis = tg.axis === 1 ? _v0.y : _v0.z;
        const gapToFace = ptAxis - faceCoord;
        if (gapToFace > 0.10 * s || gapToFace < -tg.thickness - 0.10) continue;

        const prox = clamp(1 - Math.max(0, gapToFace - 0.02 * s) / (0.08 * s), 0, 1);
        if (prox <= 0.02) continue;

        const recline = clamp(-trunkLeanPitch, 0, 0.70);
        const backLoad = weight * (0.14 + 0.22 * recline) * prox * weightFrac * loadScale;
        // Project contact onto backrest front face.
        if (tg.axis === 1) _v0.y = faceCoord;
        else _v0.z = faceCoord;
        _v0.applyMatrix4(tg.mesh.matrixWorld);

        const c = allocContact(outArr, cursor++, usePool);
        c.at[0] = _v0.x; c.at[1] = _v0.y; c.at[2] = _v0.z;
        c.shape = 'back';
        if (usePool && Array.isArray(_contactPool[cursor - 1]?.dir)) {
          c.dir = _contactPool[cursor - 1].dir;
          c.dir[0] = -_axisW.x; c.dir[1] = -_axisW.y; c.dir[2] = -_axisW.z;
        } else {
          c.dir = [-_axisW.x, -_axisW.y, -_axisW.z];
        }
        c.area = SOFT_CONTACT_SHAPES.back.area * s * s * b;
        c.load = backLoad;
        assignTiming(c, since, until, ramp, markStays);
        break; // primary backrest target found
      }
    }
  }

  // 4. Resting Hands & Forearms on Soft Cushion / Armrest Surfaces
  if (Array.isArray(pose.hands)) {
    const handW = _v4;
    const elbowW = _v5;
    const shX = figure?.dims?.shoulderX ?? (0.195 * s);
    const eDrop = figure?.dims?.articulated ? 0.035 : 0;
    const l1 = (RIG.upperArm + eDrop) * s;
    const l2 = (RIG.forearm - eDrop) * s;

    for (let i = 0; i < 2; i++) {
      const hSpec = pose.hands[i];
      if (!hSpec?.pos) continue;
      stageToWorld(stageMat, hSpec.pos[0], hSpec.pos[1], hSpec.pos[2], handW);
      const hHit = findHorizontalTargetAt(targets, handW.x, handW.z, 0.04, handW.y, _hitSeg);
      if (hHit) {
        const hGap = handW.y - hHit.topY;
        // Hands resting on thighs sit well above cushion (> +0.08 m); only hands resting on a
        // soft cushion/armrest/bed surface (`<= 4.5 cm` above rest top) transfer arm load there.
        if (hGap >= -0.09 && hGap <= 0.045 * s) {
          const prox = clamp(1 - Math.max(0, hGap - 0.012 * s) / (0.035 * s), 0, 1);
          if (prox > 0.02) {
            const c = allocContact(outArr, cursor++, usePool);
            c.at[0] = handW.x; c.at[1] = hHit.topY; c.at[2] = handW.z;
            c.shape = 'hand';
            c.radius = 0.055 * s;
            c.load = weight * 0.055 * prox * loadScale;
            assignTiming(c, since, until, ramp, markStays);
          }
        }
      }

      // Check elbow/forearm contact on upholstered armrests or cushions beside the sitter.
      const side = i ? 1 : -1;
      _v0.set(0, RIG.lumbarY * s, 0).applyQuaternion(_qLum);
      _v1.set(side * shX, (RIG.shoulderY - RIG.lumbarY) * s, 0).applyQuaternion(_qThor);
      const shLocal = _v0.set((hips.dx || 0) + _v0.x + _v1.x, (hips.dy || 0) + _v0.y + _v1.y, (hips.dz || 0) + _v0.z + _v1.z);
      stagePointToRootLocalXYZ(root, hSpec.pos[0], hSpec.pos[1], hSpec.pos[2], _v1);
      _armOpts.torsoQuat.copy(_qThor);
      _armOpts.softZone = 0.004 * (l1 + l2);
      solve2BoneSoftIK(shLocal, _v1, l1, l2, -side * (0.28 + (hSpec.swivel || 0)), _armOpts, _armOut);
      rootLocalToWorld(root, _armOut.mid[0], _armOut.mid[1], _armOut.mid[2], stageMat, elbowW);
      const eHit = findHorizontalTargetAt(targets, elbowW.x, elbowW.z, 0.04, elbowW.y, _hitSeg);
      if (eHit) {
        const eGap = elbowW.y - eHit.topY;
        if (eGap >= -0.08 && eGap <= 0.050 * s) {
          const prox = clamp(1 - Math.max(0, eGap - 0.015 * s) / (0.035 * s), 0, 1);
          if (prox > 0.02) {
            const c = allocContact(outArr, cursor++, usePool);
            c.at[0] = elbowW.x; c.at[1] = eHit.topY; c.at[2] = elbowW.z;
            c.shape = 'elbow';
            c.radius = 0.048 * s;
            c.load = weight * 0.055 * prox * loadScale;
            assignTiming(c, since, until, ramp, markStays);
          }
        }
      }
    }
  }

  return outArr;
}

/**
 * Extracts real-weight soft-contact descriptors (in newtons) for `figure` in `pose` on `seat`
 * (or bed), ready to pass directly to `pressSoft()`.
 *
 * Returns an empty array immediately for hard seats (`softnessLevel <= 0`). Pass `opts.out`
 * (an Array) to reuse storage in tight per-frame loops.
 */
export function seatContactsOf(figure, pose, seat, opts = {}) {
  const out = Array.isArray(opts?.out) ? opts.out : [];
  if (!seat || !isSoftThing(seat)) {
    out.length = 0;
    return out;
  }
  return collectContactsInto(figure, pose, seat, opts, out, false, null);
}

// ── Private Draped-Garment Height-Map Sync (Zero Mutation of `seat_fit.js`) ──

function syncFigureSeatGrid(figure, seat, contacts, pressRes, t) {
  if (!figure?.seats?.size) return;
  let seatEntry = null;
  for (const [node, entry] of figure.seats) {
    if (entry.ctx?.piece === seat || node === seat) { seatEntry = entry; break; }
    let cur = node;
    while (cur) {
      if (cur === seat) { seatEntry = entry; break; }
      cur = cur.parent;
    }
    if (seatEntry) break;
  }
  if (!seatEntry || !seatEntry.topGrid) return;

  let figMap = _seatGridCache.get(figure);
  if (!figMap) { figMap = new WeakMap(); _seatGridCache.set(figure, figMap); }
  let rec = figMap.get(seatEntry);
  if (!rec) {
    rec = {
      restGrid: seatEntry.topGrid,
      pressedGrid: new Float32Array(seatEntry.topGrid.length),
      restTopMax: seatEntry.topMax,
      active: false,
      lastDepth: -1,
      lastCount: -1,
      lastX: NaN,
      lastZ: NaN,
    };
    figMap.set(seatEntry, rec);
  }

  if (!pressRes.active || pressRes.depth <= 1e-5 || contacts.length === 0) {
    if (rec.active) {
      seatEntry.topGrid = rec.restGrid;
      seatEntry.topMax = rec.restTopMax;
      rec.active = false;
      rec.lastDepth = -1;
      rec.lastCount = -1;
    }
    return;
  }

  const c0 = contacts[0];
  if (
    rec.active
    && rec.lastDepth === pressRes.depth
    && rec.lastCount === contacts.length
    && rec.lastX === c0.at[0]
    && rec.lastZ === c0.at[2]
  ) {
    seatEntry.topGrid = rec.pressedGrid;
    return;
  }

  // Transform primary buttock/pelvis contact into seatEntry's place frame and indent `pressedGrid`
  // cleanly so continuous-garment trousers drape directly into the pressed cushion depression.
  const ctx = seatEntry.ctx;
  if (!ctx?.worldToPlace) return;
  const rest = rec.restGrid;
  const dst = rec.pressedGrid;
  dst.set(rest);

  const nx = seatEntry.nx;
  const nz = seatEntry.topNZ;
  const x0 = seatEntry.x0;
  const z0 = seatEntry.topZ0;
  const cell = seatEntry.cell;
  const depth = pressRes.depth;

  for (let cIdx = 0; cIdx < contacts.length; cIdx++) {
    const c = contacts[cIdx];
    if (c.shape === 'back' || c.load <= 0) continue;
    const preset = c.shape ? SOFT_CONTACT_SHAPES[c.shape] : null;
    const rx = c.radius ?? preset?.rx ?? 0.22;
    const rzB = c.radius ?? preset?.rzBack ?? rx;
    const rzF = c.radius ?? preset?.rzFront ?? rx;
    const skirt = Math.max(0.08, 1.3 * depth);
    const rMax = Math.max(rx, rzB, rzF) + skirt;

    _v0.set(c.at[0], c.at[1], c.at[2]).applyMatrix4(ctx.worldToPlace);
    const cx = _v0.x;
    const cz = _v0.z;
    const i0 = Math.max(0, Math.floor((cx - rMax - x0) / cell));
    const i1 = Math.min(nx - 1, Math.ceil((cx + rMax - x0) / cell));
    const j0 = Math.max(0, Math.floor((cz - rMax - z0) / cell));
    const j1 = Math.min(nz - 1, Math.ceil((cz + rMax - z0) / cell));
    const qCore = c.radius != null ? 0.45 : (preset?.core ?? 0.72);
    const aRef = Math.sqrt(rx * 0.5 * (rzF + rzB));
    const qRim = 1 + skirt / Math.max(1e-4, aRef);
    const invSpan = 1 / Math.max(1e-4, qRim - qCore);
    const p4 = c.radius == null && (preset?.power ?? 2) > 2.5;
    const cDepth = c.shape === 'buttock' ? depth : depth * 0.65;

    for (let j = j0; j <= j1; j++) {
      const gz = z0 + j * cell;
      const dz = gz - cz;
      const uz = Math.abs(dz) / (dz >= 0 ? rzF : rzB);
      const uz2 = uz * uz;
      const row = j * nx;
      for (let i = i0; i <= i1; i++) {
        const idx = row + i;
        const baseY = rest[idx];
        if (baseY === -Infinity) continue;
        const gx = x0 + i * cell;
        const ux = Math.abs(gx - cx) / rx;
        const ux2 = ux * ux;
        const q = p4 ? Math.sqrt(Math.sqrt(ux2 * ux2 + uz2 * uz2)) : Math.sqrt(ux2 + uz2);
        if (q >= qRim) continue;
        const fDip = q <= qCore ? 1 : smooth5(1 - (q - qCore) * invSpan);
        const yNew = baseY - cDepth * fDip;
        if (yNew < dst[idx]) dst[idx] = yNew;
      }
    }
  }

  seatEntry.topGrid = dst;
  rec.active = true;
  rec.lastDepth = depth;
  rec.lastCount = contacts.length;
  rec.lastX = c0.at[0];
  rec.lastZ = c0.at[2];
}

// ── Plan / Pose Resolution ───────────────────────────────────────────────────

function extractTiming(src, opts) {
  _timingOut.since = opts?.since ?? src?.since ?? src?.sitAt ?? src?.sitStart ?? src?.seatedInterval?.[0] ?? -Infinity;
  _timingOut.until = opts?.until ?? src?.until ?? src?.riseAt ?? src?.riseEnd ?? src?.seatedInterval?.[1] ?? Infinity;
  _timingOut.ramp = opts?.ramp !== undefined ? opts.ramp : src?.ramp;
  _timingOut.markStays = opts?.markStays !== undefined ? opts.markStays : src?.markStays;
  return _timingOut;
}

function resolveSitterPose(src, t, until, opts) {
  _sitterOut.figure = opts?.figure ?? src?.figure ?? null;
  if (!src) { _sitterOut.pose = null; return _sitterOut; }
  // After release (`t > until`), anchor the contact footprint at the exact liftoff pose so
  // `pressSoft()` plays pure viscoelastic rebound (`depthLeft()`) from where the sitter rose!
  const evalT = (Number.isFinite(until) && t > until) ? until : t;

  if (typeof src === 'function') {
    _sitterOut.pose = src(evalT);
  } else if (typeof src.pose === 'function') {
    if (Number.isFinite(until) && t > until && opts?.seatedPose) {
      _sitterOut.pose = opts.seatedPose;
    } else if (src.base) {
      let buf = _poseScratchCache.get(src);
      if (!buf) { buf = clonePose(src.base); _poseScratchCache.set(src, buf); }
      _sitterOut.pose = src.pose(evalT, buf);
    } else {
      _sitterOut.pose = src.pose(evalT);
    }
  } else if (src.pose && typeof src.pose === 'object') {
    _sitterOut.pose = (Number.isFinite(until) && t > until && opts?.seatedPose) ? opts.seatedPose : src.pose;
  } else if (src.base && typeof src.base === 'object') {
    _sitterOut.pose = src.base;
  } else if (src.hips || src.root || src.feet) {
    _sitterOut.pose = (Number.isFinite(until) && t > until && opts?.seatedPose) ? opts.seatedPose : src;
  } else {
    _sitterOut.pose = null;
  }
  return _sitterOut;
}

// ── Primary Public Entry Points (`pressSeat`, `pressBed`) ────────────────────

const _statsScratch = { sink: 0, weight: 0, mode: 'none' };
const _singleTimingOpts = {
  since: -Infinity,
  until: Infinity,
  ramp: undefined,
  markStays: undefined,
  mass: null,
  mode: 'auto',
  syncDepth: 'auto',
  loadScale: 1,
};

/**
 * Presses `seat`'s soft surfaces using the real-weight body contacts of `planOrPose` at time `t` (s).
 *
 * Accepts a `planSitting()` plan, a `(t) => pose` function, a raw pose object, `{ figure, pose, since?, until? }`,
 * or an array of multiple sitters on a shared sofa/bench.
 *
 * Hard seats (`softnessLevel <= 0`: wood, stone, metal) short-circuit immediately with 0.000 mm
 * deformation, zero allocations (when `opts.out` is passed), and zero geometry dirtiness.
 */
export function pressSeat(planOrPose, seat, t = 0, opts = null) {
  if (!seat || typeof seat !== 'object' || !seat.isObject3D) {
    throw new TypeError('pressSeat: expected a seat Three.js Object3D');
  }
  if (typeof t !== 'number' || !Number.isFinite(t)) {
    throw new RangeError(`pressSeat: time t must be finite (got ${t})`);
  }

  const out = opts?.out ?? {
    active: false,
    soft: false,
    depth: 0,
    sink: 0,
    contactsCount: 0,
    meshesTouched: 0,
    trianglesAdded: 0,
  };

  // Hard-seat short-circuit: zero work, zero allocations, zero geometry dirtiness.
  if (!isSoftThing(seat)) {
    out.active = false;
    out.soft = false;
    out.depth = 0;
    out.sink = 0;
    out.contactsCount = 0;
    out.meshesTouched = 0;
    out.trianglesAdded = 0;
    return out;
  }

  _activeContacts.length = 0;
  let maxSink = 0;
  let primaryFigure = opts?.figure ?? null;

  if (Array.isArray(planOrPose)) {
    let poolOffset = 0;
    for (let i = 0; i < planOrPose.length; i++) {
      const item = planOrPose[i];
      if (!item) continue;
      const itemOpts = item.opts ? { ...opts, ...item.opts } : opts;
      const timing = extractTiming(item, itemOpts);
      const { figure: resolvedFig, pose } = resolveSitterPose(item.plan ?? item, t, timing.until, itemOpts);
      const figure = item.figure ?? resolvedFig;
      if (!pose) continue;
      if (!primaryFigure && figure) primaryFigure = figure;
      _singleTimingOpts.since = timing.since;
      _singleTimingOpts.until = timing.until;
      _singleTimingOpts.ramp = timing.ramp;
      _singleTimingOpts.markStays = timing.markStays;
      _singleTimingOpts.mass = item.mass ?? itemOpts?.mass ?? null;
      _singleTimingOpts.mode = item.mode ?? itemOpts?.mode ?? 'auto';
      _singleTimingOpts.syncDepth = item.syncDepth ?? itemOpts?.syncDepth ?? 'auto';
      _singleTimingOpts.loadScale = item.loadScale ?? itemOpts?.loadScale ?? 1;
      const sub = collectContactsInto(figure, pose, seat, _singleTimingOpts, [], false, _statsScratch);
      for (let k = 0; k < sub.length; k++) _activeContacts.push(sub[k]);
      if (_statsScratch.sink > maxSink) maxSink = _statsScratch.sink;
      poolOffset += sub.length;
    }
    void poolOffset;
  } else if (planOrPose) {
    const timing = extractTiming(planOrPose, opts);
    const { figure, pose } = resolveSitterPose(planOrPose, t, timing.until, opts);
    primaryFigure = figure;
    if (pose) {
      _singleTimingOpts.since = timing.since;
      _singleTimingOpts.until = timing.until;
      _singleTimingOpts.ramp = timing.ramp;
      _singleTimingOpts.markStays = timing.markStays;
      _singleTimingOpts.mass = opts?.mass ?? planOrPose?.mass ?? null;
      _singleTimingOpts.mode = opts?.mode ?? planOrPose?.mode ?? 'auto';
      _singleTimingOpts.syncDepth = opts?.syncDepth ?? planOrPose?.syncDepth ?? 'auto';
      _singleTimingOpts.loadScale = opts?.loadScale ?? planOrPose?.loadScale ?? 1;
      collectContactsInto(figure, pose, seat, _singleTimingOpts, _activeContacts, true, _statsScratch);
      maxSink = _statsScratch.sink;
    }
  }

  _pressOpts.t = t;
  _pressOpts.space = 'world';
  _pressOpts.maxEdge = opts?.maxEdge ?? null;
  _pressOpts.recovery = opts?.recovery ?? null;
  _pressOpts.markStays = opts?.markStays;
  _pressOpts.out = _pressRes;

  pressSoft(seat, _activeContacts, _pressOpts);

  if (primaryFigure && opts?.syncGarments !== false) {
    syncFigureSeatGrid(primaryFigure, seat, _activeContacts, _pressRes, t);
  }

  out.active = _pressRes.active;
  out.soft = true;
  out.depth = _pressRes.depth;
  out.sink = maxSink;
  out.contactsCount = _activeContacts.length;
  out.meshesTouched = _pressRes.meshesTouched;
  out.trianglesAdded = _pressRes.trianglesAdded;
  return out;
}

/**
 * Presses a bed/mattress (`createFeatherBed`, daybed, divan) under a sitting or lying figure.
 * Automatically detects whether the figure is seated on the edge or lying along the mattress.
 */
export function pressBed(planOrPose, bed, t = 0, opts = null) {
  return pressSeat(planOrPose, bed, t, opts);
}

// ── Curved Armrest Surface Sampling & Hand Grounding ─────────────────────────

/** 2D vertical-ray triangle top-Y intersection in local XZ; returns `-Infinity` on miss. */
function triTopYAtXZ(ax, ay, az, bx, by, bz, cx, cy, cz, x, z) {
  const minX = ax < bx ? (ax < cx ? ax : cx) : (bx < cx ? bx : cx);
  if (x < minX - 1e-6) return -Infinity;
  const maxX = ax > bx ? (ax > cx ? ax : cx) : (bx > cx ? bx : cx);
  if (x > maxX + 1e-6) return -Infinity;
  const minZ = az < bz ? (az < cz ? az : cz) : (bz < cz ? bz : cz);
  if (z < minZ - 1e-6) return -Infinity;
  const maxZ = az > bz ? (az > cz ? az : cz) : (bz > cz ? bz : cz);
  if (z > maxZ + 1e-6) return -Infinity;
  const det = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
  if (Math.abs(det) < 1e-11) return -Infinity;
  const inv = 1 / det;
  const u = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) * inv;
  if (u < -1e-5 || u > 1 + 1e-5) return -Infinity;
  const v = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) * inv;
  if (v < -1e-5 || u + v > 1 + 1e-5) return -Infinity;
  return u * ay + v * by + (1 - u - v) * cy;
}

function buildArmrestProfile(seat) {
  let cached = _armrestCache.get(seat);
  if (cached) return cached;

  seat.updateWorldMatrix(true, true);
  const invSeat = new T.Matrix4().copy(seat.matrixWorld).invert();
  const toSeat = new T.Matrix4();
  const vA = new T.Vector3(), vB = new T.Vector3(), vC = new T.Vector3();
  const softTargets = softTargetsOf(seat);
  const softSet = new Set(softTargets.map((tg) => tg.mesh));

  const sides = [null, null]; // 0 = right (-X in seat space), 1 = left (+X in seat space)
  const sideTris = [[], []];
  const sideSoft = [false, false];

  // Measure overall horizontal span of the piece to distinguish side rolls from rear back rolls.
  const seatBox = new T.Box3();
  const tmpBox = new T.Box3();
  seat.traverse((o) => {
    if (!o.isMesh || !o.visible || !o.geometry?.attributes?.position) return;
    o.geometry.computeBoundingBox();
    tmpBox.copy(o.geometry.boundingBox).applyMatrix4(toSeat.multiplyMatrices(invSeat, o.matrixWorld));
    seatBox.union(tmpBox);
  });
  const sideMinAbsX = Math.max(0.14, 0.45 * Math.max(Math.abs(seatBox.min.x), Math.abs(seatBox.max.x)));

  seat.traverse((o) => {
    if (!o.isMesh || !o.visible || !o.geometry?.attributes?.position) return;
    const nm = o.name || '';
    const isDedicatedArm = /\.(arm|armRoll|armRest|armPad)\d*$/i.test(nm);
    const isWrapRoll = !isDedicatedArm && /\.(roll|wrap)\d*$/i.test(nm) && !/backRoll/i.test(nm);
    if (!isDedicatedArm && !isWrapRoll) return;
    o.updateWorldMatrix(true, false);
    toSeat.multiplyMatrices(invSeat, o.matrixWorld);
    const pos = o.geometry.attributes.position;
    const idx = o.geometry.index;
    const nTri = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
    if (nTri === 0) return;

    const isSoftMesh = softSet.has(o);
    for (let t = 0; t < nTri; t++) {
      const ia = idx ? idx.getX(3 * t) : 3 * t;
      const ib = idx ? idx.getX(3 * t + 1) : 3 * t + 1;
      const ic = idx ? idx.getX(3 * t + 2) : 3 * t + 2;
      vA.fromBufferAttribute(pos, ia).applyMatrix4(toSeat);
      vB.fromBufferAttribute(pos, ib).applyMatrix4(toSeat);
      vC.fromBufferAttribute(pos, ic).applyMatrix4(toSeat);
      const tx = (vA.x + vB.x + vC.x) / 3;
      const tz = (vA.z + vB.z + vC.z) / 3;
      // For wrap-around sofa/tub rolls, keep only side arm wings (exclude rear back rail).
      if (isWrapRoll && (Math.abs(tx) < sideMinAbsX || tz < seatBox.min.z + 0.14)) continue;
      if (Math.abs(tx) < 0.08) continue;
      const sIdx = tx < 0 ? 0 : 1;
      sideTris[sIdx].push(vA.x, vA.y, vA.z, vB.x, vB.y, vB.z, vC.x, vC.y, vC.z);
      if (isSoftMesh) sideSoft[sIdx] = true;
    }
  });

  for (let sIdx = 0; sIdx < 2; sIdx++) {
    const raw = sideTris[sIdx];
    if (raw.length === 0) continue;
    const allTris = Float32Array.from(raw);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let k = 0; k < allTris.length; k += 3) {
      const vx = allTris[k], vy = allTris[k + 1], vz = allTris[k + 2];
      if (vx < minX) minX = vx; if (vx > maxX) maxX = vx;
      if (vy < minY) minY = vy; if (vy > maxY) maxY = vy;
      if (vz < minZ) minZ = vz; if (vz > maxZ) maxZ = vz;
    }

    // Pre-sample 1D armrest curve (centerX, topY, width) every 1 cm along [minZ, maxZ].
    const nZ = Math.max(8, Math.ceil((maxZ - minZ) / 0.01) + 1);
    const curveY = new Float32Array(nZ).fill(-Infinity);
    const curveX = new Float32Array(nZ);
    const curveW = new Float32Array(nZ);
    const nX = 9;
    for (let j = 0; j < nZ; j++) {
      const gz = minZ + (j / (nZ - 1)) * (maxZ - minZ);
      let bestY = -Infinity, hitMinX = Infinity, hitMaxX = -Infinity;
      for (let ix = 0; ix < nX; ix++) {
        const gx = minX + ((ix + 0.5) / nX) * (maxX - minX);
        let yHere = -Infinity;
        for (let k = 0; k < allTris.length; k += 9) {
          const y = triTopYAtXZ(
            allTris[k], allTris[k + 1], allTris[k + 2],
            allTris[k + 3], allTris[k + 4], allTris[k + 5],
            allTris[k + 6], allTris[k + 7], allTris[k + 8],
            gx, gz,
          );
          if (y > yHere) yHere = y;
        }
        if (yHere > -Infinity) {
          if (gx < hitMinX) hitMinX = gx;
          if (gx > hitMaxX) hitMaxX = gx;
          if (yHere > bestY) bestY = yHere;
        }
      }
      curveY[j] = bestY;
      curveX[j] = Number.isFinite(hitMinX) ? 0.5 * (hitMinX + hitMaxX) : 0.5 * (minX + maxX);
      curveW[j] = Number.isFinite(hitMinX) ? Math.max(0.025, hitMaxX - hitMinX) : (maxX - minX);
    }
    sides[sIdx] = { tris: allTris, minX, maxX, minY, maxY, minZ, maxZ, nZ, curveY, curveX, curveW, soft: sideSoft[sIdx] };
  }

  cached = sides;
  _armrestCache.set(seat, cached);
  return cached;
}

function sampleArmCurveY(prof, z) {
  const u = clamp((z - prof.minZ) / Math.max(1e-5, prof.maxZ - prof.minZ), 0, 1) * (prof.nZ - 1);
  const i0 = Math.floor(u);
  const i1 = Math.min(prof.nZ - 1, i0 + 1);
  const f = u - i0;
  const y0 = prof.curveY[i0], y1 = prof.curveY[i1];
  if (y0 === -Infinity && y1 === -Infinity) return -Infinity;
  if (y0 === -Infinity) return y1;
  if (y1 === -Infinity) return y0;
  return y0 + (y1 - y0) * f;
}

function sampleArmCurveX(prof, z) {
  const u = clamp((z - prof.minZ) / Math.max(1e-5, prof.maxZ - prof.minZ), 0, 1) * (prof.nZ - 1);
  const i0 = Math.floor(u);
  const i1 = Math.min(prof.nZ - 1, i0 + 1);
  const f = u - i0;
  return prof.curveX[i0] + (prof.curveX[i1] - prof.curveX[i0]) * f;
}

function normalizeArmSide(side) {
  if (side === 0 || side === 'right' || side === 'R' || side === -1) return 0;
  if (side === 1 || side === 'left' || side === 'L' || side === 1) return 1;
  throw new RangeError(`armrestSurfaceAt: side must be 'right'/0/-1 or 'left'/1/+1 (got ${side})`);
}

/**
 * Samples the real drawn curved armrest top surface of `seat` on `side` (`'right'`/0 or `'left'`/1)
 * at seat-local forward offset `z` or world position `[wx, wy, wz]`.
 * Returns `{ found, side, x, y, z, worldPos, slope, pitch, width, minX, maxX, minZ, maxZ, soft }` or `null`.
 */
export function armrestSurfaceAt(seat, side, zOrPoint, opts = null) {
  if (!seat || typeof seat !== 'object' || !seat.isObject3D) {
    throw new TypeError('armrestSurfaceAt: expected a seat Three.js Object3D');
  }
  const sIdx = normalizeArmSide(side);
  const sides = buildArmrestProfile(seat);
  const prof = sides[sIdx];
  if (!prof) return null;

  seat.updateWorldMatrix(true, false);
  let lx = null;
  let lz = 0;
  if (typeof zOrPoint === 'number') {
    if (!Number.isFinite(zOrPoint)) throw new RangeError(`armrestSurfaceAt: z must be finite (got ${zOrPoint})`);
    lz = zOrPoint;
  } else if (Array.isArray(zOrPoint) || zOrPoint?.isVector3) {
    _invMat.copy(seat.matrixWorld).invert();
    if (Array.isArray(zOrPoint)) _v0.set(zOrPoint[0], zOrPoint[1], zOrPoint[2]);
    else _v0.copy(zOrPoint);
    _v0.applyMatrix4(_invMat);
    lx = _v0.x;
    lz = _v0.z;
  } else {
    throw new TypeError('armrestSurfaceAt: expected numeric z or world point [x, y, z]');
  }

  const marginX = opts?.margin ?? 0.065;
  const marginZ = opts?.marginZ ?? 0.025;
  if (opts?.clampZ) {
    lz = clamp(lz, prof.minZ + 0.015, prof.maxZ - 0.015);
  } else if (lz < prof.minZ - marginZ || lz > prof.maxZ + marginZ) {
    return null;
  }

  const cx = sampleArmCurveX(prof, lz);
  if (lx !== null && !opts?.ignoreX) {
    if (lx < prof.minX - marginX || lx > prof.maxX + marginX) return null;
  }

  const yTop = sampleArmCurveY(prof, lz);
  if (!Number.isFinite(yTop) || yTop === -Infinity) return null;

  const dz = 0.015;
  const yBack = sampleArmCurveY(prof, clamp(lz - dz, prof.minZ + 0.005, prof.maxZ - 0.005));
  const yFwd = sampleArmCurveY(prof, clamp(lz + dz, prof.minZ + 0.005, prof.maxZ - 0.005));
  const span = Math.max(1e-4, clamp(lz + dz, prof.minZ + 0.005, prof.maxZ - 0.005) - clamp(lz - dz, prof.minZ + 0.005, prof.maxZ - 0.005));
  const slope = (Number.isFinite(yFwd) && Number.isFinite(yBack)) ? (yFwd - yBack) / span : 0;
  const pitch = -Math.atan(clamp(slope, -1.0, 1.0));

  _v1.set(cx, yTop, lz).applyMatrix4(seat.matrixWorld);
  return {
    found: true,
    side: sIdx,
    x: cx,
    y: yTop,
    z: lz,
    worldPos: [_v1.x, _v1.y, _v1.z],
    slope,
    pitch,
    width: prof.maxX - prof.minX,
    minX: prof.minX,
    maxX: prof.maxX,
    minZ: prof.minZ,
    maxZ: prof.maxZ,
    soft: prof.soft,
  };
}

/** Exact arm IK matching `figures.js` + `seat_postures.js` (`predictArmLocal`), zero-GC. */
function predictArmJointsRootLocal(figure, pose, i, goalLocal, swivel, pitch, localYaw, roll, shOut, elOut, wrOut) {
  const side = i ? 1 : -1;
  const s = figure?.dims?.scale ?? 1;
  const h = pose.hips || {};
  const shX = figure?.dims?.shoulderX ?? (0.195 * s);
  const eDrop = figure?.dims?.articulated ? 0.035 : 0;
  const l1 = (RIG.upperArm + eDrop) * s;
  const l2 = (RIG.forearm - eDrop) * s;

  computeTorsoFrames(pose);
  _v0.set(0, (RIG.lumbarY + (pose.chestLift || 0) / s) * s, 0).applyQuaternion(_qLum);
  _v1.set(side * shX, (RIG.shoulderY - RIG.lumbarY) * s, 0).applyQuaternion(_qThor);
  shOut.set((h.dx || 0) + _v0.x + _v1.x, (h.dy || 0) + _v0.y + _v1.y, (h.dz || 0) + _v0.z + _v1.z);

  _qAux0.setFromEuler(_e0.set(pitch, localYaw, roll, 'YXZ'));
  _vAux0.set(0, -0.0205 * s, 0.055 * s).applyQuaternion(_qAux0);
  _vAux1.set(goalLocal.x - _vAux0.x, goalLocal.y - _vAux0.y, goalLocal.z - _vAux0.z);

  _armOpts.torsoQuat.copy(_qThor);
  _armOpts.softZone = 0.004 * (l1 + l2);
  solve2BoneSoftIK(shOut, _vAux1, l1, l2, -side * (0.28 + (swivel || 0)), _armOpts, _armOut);

  wrOut.set(_armOut.end[0], _armOut.end[1], _armOut.end[2]);
  elOut.set(_armOut.mid[0], _armOut.mid[1], _armOut.mid[2]);

  const relaxed = figure?.standingSwivel != null && Math.abs(figure.standingSwivel + 0.08) < 0.05;
  if (relaxed) {
    _vAux0.subVectors(wrOut, shOut);
    const len = Math.max(1e-5, _vAux0.length());
    _vAux0.divideScalar(len);
    const along = (l1 * l1 - l2 * l2 + len * len) / (2 * len);
    const rad = Math.sqrt(Math.max(0, l1 * l1 - along * along));
    _qAux0.copy(_qThor).invert();
    _vAux2.copy(_vAux0).applyQuaternion(_qAux0);
    _qAux1.setFromUnitVectors(_restDir, _vAux2);
    _vAux3.copy(side > 0 ? _restPoleL : _restPoleR).applyQuaternion(_qAux1);
    if (swivel) _vAux3.applyAxisAngle(_vAux2, side * swivel);
    _vAux3.applyQuaternion(_qThor).normalize();
    elOut.copy(shOut).addScaledVector(_vAux0, along).addScaledVector(_vAux3, rad);
  }
}

/**
 * Grounds a seated figure's hands and forearms cleanly onto `seat`'s real curved armrests
 * (matching `armrestSurfaceAt()` height and tangent pitch, `gap <= 3 mm`, `0` wood penetration).
 * Hands already resting inward on thighs/lap are left untouched unless `opts.target === 'armrest'`.
 */
export function groundSeatedHands(figure, pose, seat, opts = {}) {
  if (!pose || !Array.isArray(pose.hands) || !seat?.isObject3D) return pose;
  const sides = buildArmrestProfile(seat);
  if (!sides[0] && !sides[1]) return opts.inPlace ? pose : clonePose(pose);

  const outPose = opts.inPlace ? pose : clonePose(pose);
  const s = figure?.dims?.scale ?? 1;
  const stageMat = stageMatrixOf(figure, seat);
  const root = outPose.root || { x: 0, y: 0, z: 0, yaw: 0 };
  const forearmR = 0.044 * s;
  const shLoc = new T.Vector3(), elLoc = new T.Vector3(), wrLoc = new T.Vector3(), goalLoc = new T.Vector3();
  const ptW = new T.Vector3(), elW = new T.Vector3(), wrW = new T.Vector3();
  const qHand = new T.Quaternion();

  seat.updateWorldMatrix(true, false);
  const invSeat = new T.Matrix4().copy(seat.matrixWorld).invert();

  for (let i = 0; i < 2; i++) {
    const prof = sides[i];
    const hSpec = outPose.hands[i];
    if (!prof || !hSpec?.pos) continue;
    const isArt = Boolean(figure?.hands?.[i]?.articulated);
    const palmDrop = (isArt ? 0.0175 : (PALM_BOTTOM_RIG + 0.0008)) * s;

    stageToWorld(stageMat, hSpec.pos[0], hSpec.pos[1], hSpec.pos[2], ptW);
    const curLocal = ptW.clone().applyMatrix4(invSeat);
    const curCenterX = sampleArmCurveX(prof, clamp(curLocal.z, prof.minZ, prof.maxZ));
    // Only ground hands over/near the armrest unless caller explicitly requests `target: 'armrest'`.
    if (opts.target !== 'armrest' && Math.abs(curLocal.x - curCenterX) > 0.11 * s) continue;

    const side = i ? 1 : -1;
    const zMinRest = prof.minZ + 0.05;
    const zMaxRest = prof.maxZ - 0.055; // keep palm ahead of rear riser and before steep front scroll drop
    const zBase = clamp(curLocal.z, zMinRest, zMaxRest);
    const zCandidates = [
      clamp(zBase - 0.02, zMinRest, zMaxRest),
      zBase,
      clamp(zBase - 0.05, zMinRest, zMaxRest),
      clamp(zBase - 0.08, zMinRest, zMaxRest),
      clamp(0.5 * (zMinRest + zMaxRest) + 0.04, zMinRest, zMaxRest),
    ];
    const swivels = [-0.30, -0.22, -0.14, -0.06, 0.0, 0.08, 0.16, 0.24, 0.34, 0.44];
    const localYaw = -side * 0.05;

    let best = null;
    for (let zi = 0; zi < zCandidates.length; zi++) {
      const zTry = zCandidates[zi];
      const surf = armrestSurfaceAt(seat, i, zTry, { clampZ: true });
      if (!surf) continue;
      // Follow local armrest slope gently (avoid over-bending wrist on steep scroll tips).
      const handPitch = clamp(surf.pitch, -0.24, 0.28);
      // On flat armrests (pitch ~ 0), mitt underside sits ~5 mm lower below grasp; articulated hands use exact palmDrop.
      const flatBoost = isArt ? 0 : 0.005 * Math.max(0, 1 - Math.abs(handPitch) / 0.22) * s;
      const goalW = [surf.worldPos[0], surf.worldPos[1] + palmDrop + flatBoost, surf.worldPos[2]];
      // Convert goalW to stage space if stage has non-identity matrix.
      if (stageMat) {
        _v0.set(goalW[0], goalW[1], goalW[2]).applyMatrix4(stageMat.clone().invert());
        goalW[0] = _v0.x; goalW[1] = _v0.y; goalW[2] = _v0.z;
      }
      stagePointToRootLocalXYZ(root, goalW[0], goalW[1], goalW[2], goalLoc);

      for (let wi = 0; wi < swivels.length; wi++) {
        const sw = swivels[wi];
        predictArmJointsRootLocal(figure, outPose, i, goalLoc, sw, handPitch, localYaw, 0, shLoc, elLoc, wrLoc);
        // Reject unnaturally high elbows or elbows behind shoulder.
        if (elLoc.y > shLoc.y - 0.12 * s) continue;
        rootLocalToWorld(root, elLoc.x, elLoc.y, elLoc.z, stageMat, elW);
        rootLocalToWorld(root, wrLoc.x, wrLoc.y, wrLoc.z, stageMat, wrW);

        // Measure forearm clearance against the actual curved armrest profile at 6 stations!
        let minClear = Infinity;
        let sumGap = 0;
        let samples = 0;
        for (let k = 0; k <= 5; k++) {
          const f = k / 5;
          const fx = elW.x + (wrW.x - elW.x) * f;
          const fy = elW.y + (wrW.y - elW.y) * f;
          const fz = elW.z + (wrW.z - elW.z) * f;
          const aHit = armrestSurfaceAt(seat, i, [fx, fy, fz], { margin: 0.085 });
          if (!aHit) continue;
          const clear = (fy - forearmR) - aHit.worldPos[1];
          if (clear < minClear) minClear = clear;
          if (clear > 0) sumGap += clear;
          samples++;
        }
        // Check palm tip clearance slightly ahead (+5 cm along fingers) against front armrest scroll.
        const fwdHit = armrestSurfaceAt(seat, i, zTry + 0.05, { marginZ: 0.06 });
        if (fwdHit) {
          const tipY = surf.worldPos[1] + 0.001 - 0.05 * Math.sin(handPitch);
          const tipClear = tipY - fwdHit.worldPos[1];
          if (tipClear < minClear) minClear = tipClear;
        }
        const meanGap = samples > 0 ? sumGap / samples : 0.05;
        const pen = minClear < 0 ? -minClear : 0;
        // Prefer 0 penetration, tight forearm-to-armrest conformance, low natural elbow flare.
        const score = -pen * 400 - meanGap * 6 - Math.abs(sw) * 0.25 - Math.abs(zTry - zBase) * 0.4;
        if (!best || score > best.score) {
          best = { score, goalW, handPitch, sw, minClear, meanGap, zTry };
        }
      }
    }

    if (best) {
      qHand.setFromEuler(_e0.set(best.handPitch, (root.yaw || 0) + localYaw, 0, 'YXZ'));
      outPose.hands[i] = {
        ...hSpec,
        pos: best.goalW.slice(),
        quat: [qHand.x, qHand.y, qHand.z, qHand.w],
        swivel: best.sw,
        hold: 1,
        roll: 0,
        floor: null,
      };
    }
  }
  return outPose;
}

// ── Exact Contact Gap / Penetration & Hand-Support Measurement Helper ────────

/** Measures hand & forearm support against curved armrests, thighs, cushions, or the other hand. */
function measureHandSupport(figure, pose, seat, stageMat) {
  const s = figure?.dims?.scale ?? 1;
  const b = figure?.build || 1;
  const root = pose?.root || { x: 0, y: 0, z: 0, yaw: 0 };
  const fill = 0.94 + 0.06 * b;
  const coatPad = figure?.garments ? 0.024 * s : 0.005 * s;
  const results = [];
  if (!Array.isArray(pose?.hands) || pose.hands.length < 2) {
    return { hands: results, maxHandGap: 0, maxHandPenetration: 0, handSupportOk: true };
  }

  // Precompute both legs' world hip->knee segments for thigh/lap support measurement.
  const legHips = [new T.Vector3(), new T.Vector3()];
  const legKnees = [new T.Vector3(), new T.Vector3()];
  const tmpAnk = new T.Vector3();
  for (let li = 0; li < 2; li++) {
    predictLegRootLocal(figure, pose, li, _lHip, _lKnee, tmpAnk);
    rootLocalToWorld(root, _lHip.x, _lHip.y, _lHip.z, stageMat, legHips[li]);
    rootLocalToWorld(root, _lKnee.x, _lKnee.y, _lKnee.z, stageMat, legKnees[li]);
  }

  const handWorlds = [new T.Vector3(), new T.Vector3()];
  for (let i = 0; i < 2; i++) {
    const hp = pose.hands[i]?.pos;
    if (hp) stageToWorld(stageMat, hp[0], hp[1], hp[2], handWorlds[i]);
  }

  const softSeat = isSoftThing(seat);
  let maxGap = 0;
  let maxPen = 0;
  let maxRigidArmPen = 0;

  for (let i = 0; i < 2; i++) {
    const hp = pose.hands[i]?.pos;
    if (!hp) continue;
    const hw = handWorlds[i];
    let palmBottomY = hw.y - PALM_BOTTOM_RIG * s;

    // Cross-check against actual drawn palm vertices near `(hw.x, hw.z)` when figure holds this pose.
    // Restricting to the palm contact zone avoids confusing fingertips draping cleanly over the
    // front scroll of a curved armrest with palm penetration at the palm's Z coordinate.
    const handGroup = figure?.arms?.[i]?.end;
    if (handGroup && figure?.state?.hands?.[i]?.wrist) {
      handGroup.updateWorldMatrix(true, true);
      const wr = figure.state.hands[i].wrist;
      if (wr.distanceTo(hw) < 0.10 * s) {
        let palmMinY = Infinity;
        handGroup.traverse((m) => {
          if (!m.isMesh || !m.geometry?.attributes?.position) return;
          const posAttr = m.geometry.attributes.position;
          for (let k = 0; k < posAttr.count; k++) {
            _v0.fromBufferAttribute(posAttr, k).applyMatrix4(m.matrixWorld);
            if (Math.hypot(_v0.x - hw.x, _v0.z - hw.z) <= 0.045 * s && _v0.y < palmMinY) {
              palmMinY = _v0.y;
            }
          }
        });
        if (Number.isFinite(palmMinY) && Math.abs((hw.y - palmMinY) - PALM_BOTTOM_RIG * s) < 0.025 * s) {
          palmBottomY = palmMinY;
        }
      }
    }

    let bestOn = 'floating';
    let bestGap = Infinity;
    let bestPen = 0;
    let armrestY = null;
    let isRigidArm = false;

    const consider = (kind, surfY, rigidArm = false) => {
      if (!Number.isFinite(surfY) || surfY === -Infinity) return;
      const gap = Math.max(0, palmBottomY - surfY);
      const pen = Math.max(0, surfY - palmBottomY);
      const err = gap + pen * 0.5;
      const curErr = bestGap + bestPen * 0.5;
      if (err < curErr) {
        bestOn = kind;
        bestGap = gap;
        bestPen = pen;
        isRigidArm = rigidArm;
      }
    };

    // 1. Curved armrest top surface directly beneath the hand.
    const armHit = armrestSurfaceAt(seat, i, [hw.x, hw.y, hw.z], { margin: 0.065 })
      ?? armrestSurfaceAt(seat, 1 - i, [hw.x, hw.y, hw.z], { margin: 0.055 });
    if (armHit) {
      armrestY = armHit.worldPos[1];
      consider('armrest', armHit.worldPos[1], !armHit.soft);
    }

    // 2. Sitter's own thighs / knees / lap directly beneath the hand.
    for (let li = 0; li < 2; li++) {
      const H = legHips[li], K = legKnees[li];
      const dx = K.x - H.x, dz = K.z - H.z;
      const len2 = dx * dx + dz * dz;
      const t = len2 > 1e-6 ? clamp(((hw.x - H.x) * dx + (hw.z - H.z) * dz) / len2, -0.08, 1.08) : 0.5;
      const px = H.x + dx * t, py = H.y + (K.y - H.y) * t, pz = H.z + dz * t;
      const lat = Math.hypot(hw.x - px, hw.z - pz);
      const thR = (0.089 - 0.014 * clamp(t, 0, 1)) * fill * s + coatPad;
      if (lat <= thR + 0.045 * s) {
        const crown = lat < thR ? Math.sqrt(Math.max(0, thR * thR - lat * lat)) : thR * 0.5;
        consider('thigh', py + crown, false);
      }
    }

    // 3. Soft seat cushion surface beneath the hand (e.g., hand resting beside thigh on sofa/bed).
    if (softSeat) {
      const cushY = sampleSoftSurfaceWorldY(seat, hw.x, hw.z, { pressed: true });
      if (Number.isFinite(cushY)) consider('cushion', cushY, false);
    }

    // 4. Other hand (folded / wrist lap rest).
    const otherW = handWorlds[1 - i];
    if (pose.hands[1 - i]?.pos && Math.hypot(hw.x - otherW.x, hw.z - otherW.z) <= 0.095 * s && hw.y > otherW.y) {
      consider('hand', otherW.y + 0.014 * s, false);
    }

    if (!Number.isFinite(bestGap)) { bestGap = Infinity; bestOn = 'floating'; }
    if (bestGap > HAND_SUPPORT_LIMIT) bestOn = 'floating';
    if (bestGap > maxGap) maxGap = bestGap;
    if (bestPen > maxPen) maxPen = bestPen;
    if (isRigidArm && bestPen > maxRigidArmPen) maxRigidArmPen = bestPen;

    results.push({
      side: i === 0 ? 'right' : 'left',
      on: bestOn,
      palmBottomY,
      armrestY,
      gap: bestGap,
      penetration: bestPen,
    });
  }

  return {
    hands: results,
    maxHandGap: maxGap,
    maxHandPenetration: maxPen,
    handSupportOk: maxGap <= HAND_SUPPORT_LIMIT && maxRigidArmPen <= 0.003,
  };
}

/**
 * Measures exact geometric agreement between `figure`'s posed seat contact plane and `seat`'s
 * live deformed cushion surface directly beneath the hips via vertical ray-triangle intersection,
 * plus seated hand/forearm support against curved armrests, thighs, or cushions.
 */
export function measureSeatContact(figure, pose, seat, opts = {}) {
  if (!seat || !seat.isObject3D) throw new TypeError('measureSeatContact: expected a seat Object3D');
  const s = figure?.dims?.scale ?? 1;
  const b = figure?.build || 1;
  const seatDrop = figure?.dims?.seatDrop ?? (RIG.seatDrop * s);
  const stageMat = stageMatrixOf(figure, seat);
  const root = pose?.root || { x: 0, y: 0, z: 0, yaw: 0 };
  const hips = pose?.hips || { dx: 0, dy: 0, dz: 0 };
  const hipW = rootLocalToWorld(root, hips.dx || 0, hips.dy || 0, hips.dz || 0, stageMat, _v2).clone();
  const seatContactY = hipW.y - seatDrop;
  const handInfo = measureHandSupport(figure, pose, seat, stageMat);

  if (!isSoftThing(seat)) {
    return {
      soft: false,
      restSurfaceY: null,
      pressedSurfaceY: null,
      seatContactY,
      dentDepth: 0,
      expectedSink: 0,
      gap: 0,
      penetration: 0,
      ...handInfo,
    };
  }

  const restSurfaceY = sampleSoftSurfaceWorldY(seat, hipW.x, hipW.z, { pressed: false });
  const pressedSurfaceY = sampleSoftSurfaceWorldY(seat, hipW.x, hipW.z, { pressed: true });
  const dentDepth = (Number.isFinite(restSurfaceY) && Number.isFinite(pressedSurfaceY))
    ? Math.max(0, restSurfaceY - pressedSurfaceY)
    : 0;
  const mass = figureMassOf(figure, opts.mass ?? null);
  const expectedSink = seatSinkOf(seat, {
    load: mass * GRAVITY * 0.80,
    area: SOFT_CONTACT_SHAPES.buttock.area * s * s * b,
  });
  const gap = Number.isFinite(pressedSurfaceY) ? Math.max(0, seatContactY - pressedSurfaceY) : 0;
  const penetration = Number.isFinite(pressedSurfaceY) ? Math.max(0, pressedSurfaceY - seatContactY) : 0;

  return {
    soft: true,
    restSurfaceY,
    pressedSurfaceY,
    seatContactY,
    dentDepth,
    expectedSink,
    gap,
    penetration,
    ...handInfo,
  };
}
