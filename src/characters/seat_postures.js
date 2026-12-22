/**
 * NEngine Seated Posture Controllers & Unexempted Seat-Contact Audits
 *
 * Pure pose functions of normalised phase `u` (or time `t`) plus `apply*` wrappers for the full
 * range of historical and everyday seating postures:
 *   - `seatContextOf`: reads seat anchors, `rest` frames, moving nodes, paired tables and solids
 *   - `poseSettleBack` / `poseSitAndSettle`: sliding back to rest against a seat's real backrest
 *     and coming forward before standing
 *   - `poseLounge`: arm along back or armrest, crossed knee, crossed ankle, ankle on knee,
 *     slouched, and perched forward with elbows on knees (left/right variants)
 *   - `poseChaiseRecline`: mounting, reclining with legs up along a chaise/daybed contour, and
 *     dismounting without legs passing through the pad
 *   - `poseFloorSeat`: cross-legged and kneeling floor seating with full sit-down / stand-up
 *     transitions for legless floor chairs and low tables
 *   - `poseBarStool`: climbing onto a bar stool, resting feet on the foot rail, swivelling with
 *     the seat, and getting down
 *   - `poseRocking`: coupled sitter and `setRock` motion at the rocker's physical period
 *   - `poseBenchShare` / `poseBenchShift`: companions turning toward each other without overlap,
 *     and shifting sideways along a bench
 *   - `posePostureIdle`: restrained living motion (breathing, gaze, slow weight shifts, optional
 *     long-interval leg re-crossing) layered through the existing idle engine
 *   - `auditSeatContact`: body-to-seat contact verification WITHOUT the self-chair leg exemption
 */

import * as T from '../core/three.js';
import { clamp, lerp, lerpAngle, wrapAngle, glide, pi } from '../core/math.js';
import { solve2BoneSoftIK, distributeSpine, minJerk } from '../kinematics/index.js';
import { anchorsOf, anchorPoint, anchorAxis } from '../library/anchors.js';
import { rockAngle, stanceFor, FIGURE_WIDTH, fitSolids } from '../library/seating/kit.js';
import { auditCollisions } from '../validation/collision_gates.js';
import { RIG, HAND_PRESETS, blendPose, clonePose } from './figures.js';
import { evalIdleProfile, IDLE_PRESETS } from './idle_engine.js';
import { rootPoint, stagePointOf, seatSpecOf, poseSitStand, withIdle } from './motions.js';

const UP = new T.Vector3(0, 1, 0);
const _v0 = new T.Vector3();
const _v1 = new T.Vector3();
const _v2 = new T.Vector3();
const _v3 = new T.Vector3();
const _v4 = new T.Vector3();
const _v5 = new T.Vector3();
const _v6 = new T.Vector3();
const _m0 = new T.Matrix4();
const _m1 = new T.Matrix4();
const _q0 = new T.Quaternion();
const _q1 = new T.Quaternion();
const _q2 = new T.Quaternion();
const _q3 = new T.Quaternion();
const _q4 = new T.Quaternion();
const _q5 = new T.Quaternion();
const _e0 = new T.Euler(0, 0, 0, 'YXZ');

// Bounded deterministic caches (keyed by full numeric transforms & figure dimensions).
const _liveSolidsCache = new WeakMap();
const _ctxCache = new Map();
const _settledCache = new Map();
const _frontCache = new Map();
const MAX_CACHE = 96;

function cachePut(map, key, value) {
  if (map.size >= MAX_CACHE) map.delete(map.keys().next().value);
  map.set(key, value);
  return value;
}

function matKey(m) {
  const e = m.elements;
  return `${e[0].toFixed(4)},${e[2].toFixed(4)},${e[4].toFixed(4)},${e[5].toFixed(4)},${e[6].toFixed(4)},${e[8].toFixed(4)},${e[10].toFixed(4)},${e[12].toFixed(4)},${e[13].toFixed(4)},${e[14].toFixed(4)}`;
}

/** Signature of any articulated sub-node (`swivel`, `recliner`, rocker child) on `piece`. */
function movingSubnodeKey(piece) {
  const anchors = piece?.userData?.anchors;
  const api = piece?.userData?.api;
  if (!anchors && !api) return '';
  let key = '';
  if (anchors?.swivel) key += `sw:${anchors.swivel.rotation.y.toFixed(5)};`;
  if (anchors?.recliner) key += `rc:${anchors.recliner.rotation.z.toFixed(5)};`;
  if (api?.setRock && piece.children?.length) {
    for (let i = 0; i < piece.children.length; i++) {
      const ch = piece.children[i];
      if (ch.rotation.x !== 0 || ch.position.y !== 0 || ch.position.z !== 0) {
        key += `rk${i}:${ch.rotation.x.toFixed(5)},${ch.position.y.toFixed(5)},${ch.position.z.toFixed(5)};`;
      }
    }
  }
  return key;
}

/** True when a moving sub-node on `piece` has moved away from its rest (angle = 0) pose. */
function isPieceArticulated(piece) {
  const anchors = piece?.userData?.anchors;
  if (anchors?.swivel && Math.abs(anchors.swivel.rotation.y) > 1e-6) return true;
  if (anchors?.recliner && Math.abs(anchors.recliner.rotation.z) > 1e-6) return true;
  if (piece?.userData?.api?.setRock && piece.children?.length) {
    for (let i = 0; i < piece.children.length; i++) {
      const ch = piece.children[i];
      if (Math.abs(ch.rotation.x) > 1e-6 || Math.abs(ch.position.y) > 1e-6 || Math.abs(ch.position.z) > 1e-6) {
        return true;
      }
    }
  }
  return false;
}

/** Returns the articulated moving child group (`swivel`, `recliner`, or rocker) if present. */
function articulatedChildOf(piece) {
  const anchors = piece?.userData?.anchors;
  if (anchors?.swivel) return anchors.swivel;
  if (anchors?.recliner) return anchors.recliner;
  if (piece?.userData?.api?.setRock && piece.children?.length) {
    return piece.children.find((ch) => ch.isGroup && ch.children.length > 0) || null;
  }
  return null;
}

/**
 * Splits an articulated piece into `{ sub, baseSolids, subSolids }` where `subSolids` live in
 * `sub`-local space (so OBBs rotate rigidly with `sub.matrixWorld` with zero AABB bloat!) and
 * `baseSolids` live in `piece`-local space. Cached once per piece.
 */
function splitArticulatedSolids(piece) {
  let entry = _liveSolidsCache.get(piece);
  if (entry) return entry;
  const sub = articulatedChildOf(piece);
  if (!sub) {
    entry = { sub: null, baseSolids: piece?.userData?.nx?.furniture?.solids || [], subSolids: [] };
    _liveSolidsCache.set(piece, entry);
    return entry;
  }
  const subSolids = fitSolids(sub, piece.name);
  // Temporarily hide `sub` meshes (`nxNoCollide`) while fitting only the stationary base solids.
  const subMeshes = [];
  sub.traverse((o) => {
    if (o.isMesh && !o.userData.nxNoCollide) {
      subMeshes.push(o);
      o.userData.nxNoCollide = true;
    }
  });
  let baseSolids;
  try {
    baseSolids = fitSolids(piece, piece.name);
  } finally {
    for (let i = 0; i < subMeshes.length; i++) subMeshes[i].userData.nxNoCollide = false;
  }
  entry = { sub, baseSolids, subSolids };
  _liveSolidsCache.set(piece, entry);
  return entry;
}

/**
 * Transforms all solids of `piece` into `place`-local space using each moving sub-node's true
 * `matrixWorld` (zero AABB bloat on swivels, rockers, and reclining chaises).
 */
function placeSolidsOf(piece, worldToPlace, companion = false) {
  const { sub, baseSolids, subSolids } = splitArticulatedSolids(piece);
  const out = [];
  const pToPlace = worldToPlace.clone().multiply(piece.matrixWorld);
  for (let i = 0; i < baseSolids.length; i++) {
    const b = transformSolidToPlace(baseSolids[i], pToPlace);
    if (companion) b.companion = true;
    out.push(b);
  }
  if (sub && subSolids.length) {
    sub.updateWorldMatrix(true, false);
    const sToPlace = worldToPlace.clone().multiply(sub.matrixWorld);
    for (let i = 0; i < subSolids.length; i++) {
      const b = transformSolidToPlace(subSolids[i], sToPlace);
      if (companion) b.companion = true;
      out.push(b);
    }
  }
  return out;
}
const _legOut = { mid: [0, 0, 0], end: [0, 0, 0], upperDir: [0, 0, 0], lowerDir: [0, 0, 0], bendDir: [0, 0, 0] };
const _legOpts = { limbType: 'leg', refVector: new T.Vector3(), softZone: 0 };
const _armOut = { mid: [0, 0, 0], end: [0, 0, 0], upperDir: [0, 0, 0], lowerDir: [0, 0, 0], bendDir: [0, 0, 0] };
const _armOpts = { limbType: 'arm', torsoQuat: new T.Quaternion(), softZone: 0 };
const _restDir = new T.Vector3(0, -0.6, 0.8);
const _restPoleR = new T.Vector3(-0.28, -0.8, -0.6).normalize();
const _restPoleL = new T.Vector3(0.28, -0.8, -0.6).normalize();

const SIDE_SIGN = (side) => (side === 'left' || side === 1 ? 1 : -1);
const SIDE_INDEX = (side) => (side === 'left' || side === 1 ? 1 : 0);

/** Stage-frame point from place-local coordinates (`+X` left, `+Y` up, `+Z` forward). */
function atPlace(r, lx, ly, lz) {
  return rootPoint(r, lx, ly, lz);
}

/** Place-local coordinates of a stage-frame point `[sx, sy, sz]`. */
function stageToLocal(r, p) {
  const dx = p[0] - r.x;
  const dy = p[1] - r.y;
  const dz = p[2] - r.z;
  const cs = Math.cos(r.yaw);
  const sn = Math.sin(r.yaw);
  return [dx * cs - dz * sn, dy, dx * sn + dz * cs];
}

/** Stage-frame hand orientation quaternion (palm `-Y` downward, fingers `+Z` forward). */
function handQuat(rootYaw, pitch = 0, localYaw = 0, roll = 0) {
  _e0.set(pitch, rootYaw + localYaw, roll, 'YXZ');
  return _q0.setFromEuler(_e0).toArray();
}

/** Build a White & Panjabi 3-bone spine distribution matching `figures.js` legacy weights. */
function makeSpineDist(pitch, yaw = 0, roll = 0) {
  return distributeSpine(pitch, yaw, roll, {
    gazeStabilize: 0,
    pitchWeights: [0.42, 0.58, 0.0],
    yawWeights: [0.14, 0.86, 0.0],
    rollWeights: [0.35, 0.65, 0.0],
    cervicalCoupling: 0,
  });
}

// ── Exact Segment-vs-AABB Clearance (Place-Local) ────────────────────────────

/** Shortest squared distance from 3D point `(px, py, pz)` to AABB `box`. */
function pointBoxDistSq(px, py, pz, box) {
  const dx = px < box.minX ? box.minX - px : px > box.maxX ? px - box.maxX : 0;
  const dy = py < box.minY ? box.minY - py : py > box.maxY ? py - box.maxY : 0;
  const dz = pz < box.minZ ? box.minZ - pz : pz > box.maxZ ? pz - box.maxZ : 0;
  return dx * dx + dy * dy + dz * dz;
}

/**
 * Signed clearance (`dist - radius`, negative = penetration) between 3D segment `A->B` of radius
 * `r` and axis-aligned box `sol` in place-local coordinates. Samples 9 points along `A->B` and
 * checks endpoints, matching `distSegmentOBBSq` tightly without allocating.
 */
function segBoxClearance(ax, ay, az, bx, by, bz, r, sol) {
  // Fast AABB reject.
  const pad = r + 0.02;
  if (Math.max(ax, bx) + pad < sol.minX || Math.min(ax, bx) - pad > sol.maxX) return Infinity;
  if (Math.max(ay, by) + pad < sol.minY || Math.min(ay, by) - pad > sol.maxY) return Infinity;
  if (Math.max(az, bz) + pad < sol.minZ || Math.min(az, bz) - pad > sol.maxZ) return Infinity;

  // Golden-section / dense 10-step sample along segment A->B.
  let minSq = Infinity;
  let bestT = 0;
  for (let k = 0; k <= 10; k++) {
    const t = k * 0.1;
    const sq = pointBoxDistSq(ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t, sol);
    if (sq < minSq) { minSq = sq; bestT = t; }
  }
  // Local ternary refinement around bestT.
  let lo = Math.max(0, bestT - 0.1);
  let hi = Math.min(1, bestT + 0.1);
  for (let it = 0; it < 6; it++) {
    const t1 = lo + (hi - lo) * 0.3333;
    const t2 = lo + (hi - lo) * 0.6667;
    const d1 = pointBoxDistSq(ax + (bx - ax) * t1, ay + (by - ay) * t1, az + (bz - az) * t1, sol);
    const d2 = pointBoxDistSq(ax + (bx - ax) * t2, ay + (by - ay) * t2, az + (bz - az) * t2, sol);
    if (d1 < minSq) minSq = d1;
    if (d2 < minSq) minSq = d2;
    if (d1 < d2) hi = t2; else lo = t1;
  }
  return Math.sqrt(minSq) - r;
}

/** Worst clearance of capsule `A->B` (radius `r`) against a filtered list of place-local solids. */
function capsuleClearanceAgainst(ax, ay, az, bx, by, bz, r, solids, filter = null) {
  let worst = Infinity;
  let hit = null;
  for (let i = 0; i < solids.length; i++) {
    const sol = solids[i];
    if (filter && !filter(sol)) continue;
    const c = segBoxClearance(ax, ay, az, bx, by, bz, r, sol);
    if (c < worst) { worst = c; hit = sol; }
  }
  return { clearance: worst, hit };
}

// ── Kinematic Predictors (Mirror `figures.js` Exactly) ───────────────────────

/** Mirror `figures.js` leg IK in place-local coordinates to predict exact hip, knee & ankle. */
function predictLegLocal(figure, pose, i) {
  const side = i ? 1 : -1;
  const s = figure.dims.scale;
  const f = pose.feet[i];
  const r = pose.root;
  const h = pose.hips;
  const yawLocal = (f.yaw ?? r.yaw) - r.yaw;
  const pitch = f.pitch || 0;
  const toeBend = f.toeBend || 0;

  _e0.set(h.pitch || 0, h.yaw || 0, h.roll || 0, 'YXZ');
  _v0.set(side * RIG.hipX * s, 0, 0).applyEuler(_e0);
  _v0.x += h.dx || 0;
  _v0.y += h.dy || 0;
  _v0.z += h.dz || 0;

  if (f.anklePos) {
    const lp = stageToLocal(r, f.anklePos);
    _v1.set(lp[0], lp[1], lp[2]);
  } else {
    const pivot = pitch > 0 ? RIG.ball * s : pitch < 0 ? -RIG.heel * s : 0;
    const forePitch = Math.max(0, pitch - toeBend);
    const toeExtra = 0.073 * s;
    const along =
      pivot - pivot * Math.cos(pitch) + figure.dims.ankle * Math.sin(pitch) +
      (forePitch > 1e-6 ? toeExtra * (1 - Math.cos(forePitch)) : 0);
    const up =
      figure.dims.ankle * Math.cos(pitch) + pivot * Math.sin(pitch) +
      (forePitch > 1e-6 ? toeExtra * Math.sin(forePitch) : 0);
    const fx = Math.sin(f.yaw ?? r.yaw);
    const fz = Math.cos(f.yaw ?? r.yaw);
    const lp = stageToLocal(r, [f.pos[0] + fx * along, f.pos[1] + up, f.pos[2] + fz * along]);
    _v1.set(lp[0], lp[1], lp[2]);
  }

  _legOpts.refVector.set(side * 0.08, 0, 1).applyAxisAngle(UP, yawLocal);
  _legOpts.softZone = 0.004 * (RIG.thigh + RIG.shin) * s;
  solve2BoneSoftIK(_v0, _v1, RIG.thigh * s, RIG.shin * s, 0, _legOpts, _legOut);
  return {
    hip: [_v0.x, _v0.y, _v0.z],
    knee: [_legOut.mid[0], _legOut.mid[1], _legOut.mid[2]],
    ankle: [_legOut.end[0], _legOut.end[1], _legOut.end[2]],
    upperDir: [_legOut.upperDir[0], _legOut.upperDir[1], _legOut.upperDir[2]],
    lowerDir: [_legOut.lowerDir[0], _legOut.lowerDir[1], _legOut.lowerDir[2]],
  };
}

/** Predict torso orientation quaternion & shoulder socket in place-local coordinates. */
function predictTorsoAndShoulder(figure, pose, i) {
  const side = i ? 1 : -1;
  const s = figure.dims.scale;
  const h = pose.hips;
  const sd = pose.spineDistribution || makeSpineDist(pose.spine.pitch || 0, pose.spine.yaw || 0, pose.spine.roll || 0);
  const qH = _q3.setFromEuler(_e0.set(h.pitch || 0, h.yaw || 0, h.roll || 0, 'YXZ'));
  const qL = _q4.setFromEuler(_e0.set(sd.lumbar.pitch || 0, sd.lumbar.yaw || 0, sd.lumbar.roll || 0, 'YXZ'));
  const qT = _q5.setFromEuler(_e0.set(sd.thoracic.pitch || 0, sd.thoracic.yaw || 0, sd.thoracic.roll || 0, 'YXZ'));
  const qLum = qH.clone().multiply(qL);
  const qThor = qLum.clone().multiply(qT);

  _v0.set(0, (RIG.lumbarY + (pose.chestLift || 0) / s) * s, 0).applyQuaternion(qLum);
  _v1.set(side * figure.dims.shoulderX, (RIG.shoulderY - RIG.lumbarY) * s, 0).applyQuaternion(qThor);
  const shoulder = [(h.dx || 0) + _v0.x + _v1.x, (h.dy || 0) + _v0.y + _v1.y, (h.dz || 0) + _v0.z + _v1.z];
  return { shoulder, qLum, qThor };
}

function predictShoulderLocal(figure, pose, i) {
  return predictTorsoAndShoulder(figure, pose, i).shoulder;
}

/**
 * Mirror `figures.js` arm IK + grasp-to-wrist offset + `resolveElbow` in place-local coordinates
 * to predict exact shoulder, elbow, wrist and fingertip capsule endpoints (< 0.5 mm error).
 */
function predictArmLocal(figure, pose, i, goalLocal, {
  swivel = 0,
  floorLocal = null,
  carry = 0,
  pitch = 0,
  localYaw = 0,
  roll = 0,
} = {}) {
  const side = i ? 1 : -1;
  const s = figure.dims.scale;
  const elbowDrop = figure.dims.articulated ? 0.035 : 0;
  const l1 = (RIG.upperArm + elbowDrop) * s;
  const l2 = (RIG.forearm - elbowDrop) * s;
  const { shoulder, qThor } = predictTorsoAndShoulder(figure, pose, i);

  // Subtract constant grasp-contact offset (`[0, -0.0205, 0.055] * s`) so prediction is 100% pure
  // and independent of prior-frame mutable rig state (zero frame jumps, exact 3-order seek parity).
  const qHand = _q0.setFromEuler(_e0.set(pitch, localYaw, roll, 'YXZ'));
  _v4.set(0, -0.0205 * s, 0.055 * s).applyQuaternion(qHand);
  const wristTarget = [goalLocal[0] - _v4.x, goalLocal[1] - _v4.y, goalLocal[2] - _v4.z];

  _armOpts.torsoQuat.copy(qThor);
  _armOpts.softZone = 0.004 * (l1 + l2);
  const sw = -side * (0.28 + (swivel || 0));
  solve2BoneSoftIK(shoulder, wristTarget, l1, l2, sw, _armOpts, _armOut);

  const origin = _v0.set(shoulder[0], shoulder[1], shoulder[2]);
  const eff = _v1.set(_armOut.end[0], _armOut.end[1], _armOut.end[2]);
  const mid = _v2.set(_armOut.mid[0], _armOut.mid[1], _armOut.mid[2]);
  const relaxed = figure.standingSwivel != null && Math.abs(figure.standingSwivel - (-0.08)) < 0.05;

  if (relaxed || floorLocal != null || carry > 0) {
    const dir = _v3.subVectors(eff, origin);
    const length = Math.max(1e-5, dir.length());
    dir.divideScalar(length);
    const along = (l1 * l1 - l2 * l2 + length * length) / (2 * length);
    const radius = Math.sqrt(Math.max(0, l1 * l1 - along * along));
    const pole = _v4;
    if (relaxed || carry > 0) {
      const invT = _q1.copy(qThor).invert();
      const localDir = _v5.copy(dir).applyQuaternion(invT);
      const trans = _q2.setFromUnitVectors(_restDir, localDir);
      pole.copy(side > 0 ? _restPoleL : _restPoleR).applyQuaternion(trans);
      if (relaxed && swivel) pole.applyAxisAngle(localDir, side * swivel);
      pole.applyQuaternion(qThor).normalize();
      if (!relaxed) {
        const low = _v6.fromArray(_armOut.bendDir);
        const across = _v5.crossVectors(low, pole);
        const turn = Math.atan2(across.dot(dir), low.dot(pole));
        pole.copy(low).applyAxisAngle(dir, Math.min(1, carry) * turn);
      }
      mid.copy(origin).addScaledVector(dir, along).addScaledVector(pole, radius);
    } else {
      pole.fromArray(_armOut.bendDir).normalize();
    }
    if (floorLocal != null && radius > 1e-4) {
      const low = _v5.set(0, 1, 0).addScaledVector(dir, -dir.y);
      const spanU = low.length();
      if (spanU > 0.05) {
        low.divideScalar(spanU);
        const floorY = Math.min(floorLocal, origin.y - 0.03 * s);
        const across = _v6.crossVectors(dir, low);
        const c = pole.dot(low);
        const lim = Math.min(0.94, (floorY - origin.y - along * dir.y) / (radius * spanU));
        const lifted = Math.min(0.94, 0.5 * (c + lim + Math.hypot(c - lim, 0.14)));
        if (lifted > c) {
          const turn = Math.sign(across.x * side) || 1;
          pole.copy(low).multiplyScalar(lifted).addScaledVector(across, turn * Math.sqrt(Math.max(0, 1 - lifted * lifted)));
          mid.copy(origin).addScaledVector(dir, along).addScaledVector(pole, radius);
        }
      }
    }
  }

  // Exact hand capsule endpoints matching `collision_gates.js` (including articulated middle finger tip).
  _v5.set(0, -0.005 * s, 0.016 * s).applyQuaternion(qHand);
  _v6.set(0, -0.010 * s, 0.112 * s).applyQuaternion(qHand);
  return {
    shoulder,
    elbow: [mid.x, mid.y, mid.z],
    wrist: [eff.x, eff.y, eff.z],
    handA: [eff.x + _v5.x, eff.y + _v5.y, eff.z + _v5.z],
    handB: [eff.x + _v6.x, eff.y + _v6.y, eff.z + _v6.z],
  };
}

/** Exact torso capsule endpoints matching `collision_gates.js` lines 777-789 in place-local space. */
function predictTorsoCapsulesLocal(figure, pose) {
  const s = figure.dims.scale;
  const h = pose.hips;
  const { qLum, qThor } = predictTorsoAndShoulder(figure, pose, 0);
  const hx = h.dx || 0, hy = h.dy || 0, hz = h.dz || 0;

  const pt = (lx, ly, lz, q, base) => {
    _v0.set(lx * s, ly * s, lz * s).applyQuaternion(q);
    return [base[0] + _v0.x, base[1] + _v0.y, base[2] + _v0.z];
  };
  const lumBase = [hx, hy, hz];
  const thorBase = pt(0, RIG.lumbarY + (pose.chestLift || 0) / s, 0, qLum, lumBase);

  return {
    lumbarA: pt(0, -0.01, 0, qLum, lumBase),
    lumbarB: pt(0, 0.18, 0, qLum, lumBase),
    lumbarR: 0.106 * s,
    thoraxA: pt(0, 0.04, 0, qThor, thorBase),
    thoraxB: pt(0, 0.24, 0, qThor, thorBase),
    thoraxR: 0.122 * s,
    lumbarBack: pt(0, 0.08, -0.106, qLum, lumBase),
    thoraxBack: pt(0, 0.14, -0.122, qThor, thorBase),
    shoulderBack: pt(0, 0.24, -0.122, qThor, thorBase),
  };
}

/** Clamp a place-local wrist/hand target inside comfortable arm reach from the posed shoulder. */
function clampHandTarget(figure, pose, i, targetLocal, maxFrac = 0.93) {
  const sh = predictShoulderLocal(figure, pose, i);
  const dx = targetLocal[0] - sh[0];
  const dy = targetLocal[1] - sh[1];
  const dz = targetLocal[2] - sh[2];
  const dist = Math.hypot(dx, dy, dz);
  const lim = figure.dims.armReach * maxFrac;
  if (dist <= lim || dist < 1e-6) return targetLocal;
  const k = lim / dist;
  return [sh[0] + dx * k, sh[1] + dy * k, sh[2] + dz * k];
}

/**
 * Resolve hand placement with exact upperArm + forearm + hand clearance against `ctx.allSolids`,
 * automatically rotating swivel/advancing forward/nudging inward if an elbow would clip a
 * backrest, chair post, curved plywood shell, side wrap, or companion table/counter.
 */
function placeHandClear(figure, pose, ctx, i, wantedLocal, {
  floorLocal = null,
  swivel = null,
  pitch = 0,
  localYaw = 0,
  roll = 0,
  shape = HAND_PRESETS.rest_flat,
  maxFrac = 0.93,
  allowSeatTop = true,
  allowHighSwivel = false,
} = {}) {
  const s = figure.dims.scale;
  const side = i ? 1 : -1;
  const legFill = 0.94 + 0.06 * figure.build;
  const uR = 0.054 * legFill * s;
  const fR = 0.044 * legFill * s;
  const hR = 0.015 * s;
  const solids = ctx ? (ctx.allSolids || ctx.solids) : [];
  const relaxed = figure.standingSwivel != null && Math.abs(figure.standingSwivel - (-0.08)) < 0.05;
  const tightEnclosure = ctx && ((Number.isFinite(ctx.clearLeftX) && ctx.clearLeftX < 0.28) || (Number.isFinite(ctx.clearRightX) && ctx.clearRightX > -0.28));
  // In `armPosture: 'relaxed'`, swivel=0 is natural elbows-at-sides; negative swivel pushes elbows
  // inward toward the torso (cap at -0.16 so elbows NEVER cross into the ribcage!).
  const baseSwivel = swivel != null
    ? (relaxed ? clamp(swivel, -0.16, 0.65) : swivel)
    : (tightEnclosure ? (relaxed ? -0.10 : 0.35) : 0.0);
  const isClearSolid = (sol) => {
    if (allowSeatTop && ctx && sol.maxY <= ctx.seatY - 0.02 && !sol.companion) return false;
    return true;
  };

  let bestLocal = clampHandTarget(figure, pose, i, wantedLocal, maxFrac);
  let bestSwivel = baseSwivel;
  let bestFloor = floorLocal;

  if (solids.length > 0) {
    const evalCandidate = (loc, sw, fl) => {
      const clamped = clampHandTarget(figure, pose, i, loc, maxFrac);
      const arm = predictArmLocal(figure, pose, i, clamped, { swivel: sw, floorLocal: fl, pitch, localYaw, roll });
      const cU = capsuleClearanceAgainst(...arm.shoulder, ...arm.elbow, uR, solids, isClearSolid).clearance;
      const cF = capsuleClearanceAgainst(...arm.elbow, ...arm.wrist, fR, solids, isClearSolid).clearance;
      const cH = capsuleClearanceAgainst(...arm.handA, ...arm.handB, hR, solids, isClearSolid).clearance;
      return { minC: Math.min(cU, cF, cH), clamped };
    };

    let bestRes = evalCandidate(wantedLocal, baseSwivel, floorLocal);
    if (bestRes.minC < 0.006 * s) {
      // Fast swivel-first search staying inside anatomically natural range first; only tuck tighter
      // inside narrow tub enclosures (`wrap.0/wrap.2`) when neutral swivels cannot clear.
      const swivels = relaxed
        ? (allowHighSwivel && !tightEnclosure
          ? [baseSwivel, 0.0, 0.20, -0.14, 0.42, 0.65, 0.90, -0.35]
          : [baseSwivel, 0.0, -0.14, -0.35, -0.55, 0.20, 0.42])
        : [baseSwivel, 0.25, 0.55, 0.0, -0.20, 0.85, 1.15];
      for (const sw of swivels) {
        const r = evalCandidate(wantedLocal, sw, floorLocal);
        if (r.minC > bestRes.minC + 0.0005) {
          bestRes = r;
          bestLocal = r.clamped;
          bestSwivel = sw;
          bestFloor = floorLocal;
        }
        if (bestRes.minC >= 0.007 * s) break;
      }

      // If swivel alone still clips a tight wing/backrest/post, try small height/forward/inward nudges.
      if (bestRes.minC < 0.006 * s) {
        const dzList = [0, 0.05 * s, 0.10 * s, 0.16 * s, 0.22 * s, 0.28 * s];
        const dxList = [0, -side * 0.04 * s, -side * 0.09 * s, -side * 0.14 * s, -side * 0.18 * s];
        const dyList = [0, 0.016 * s, 0.036 * s, -0.025 * s, 0.075 * s];
        const fastSw = relaxed
          ? (allowHighSwivel && !tightEnclosure
            ? [0.0, 0.24, 0.55, 0.90, -0.14, -0.38]
            : [0.0, -0.14, -0.38, -0.55, 0.24])
          : [0.25, 0.60, 0.90, -0.18];
        outer:
        for (const dy of dyList) {
          for (const dz of dzList) {
            for (const dx of dxList) {
              const cand = [wantedLocal[0] + dx, wantedLocal[1] + dy, wantedLocal[2] + dz];
              const fl = floorLocal != null ? floorLocal + dy : null;
              for (const sw of fastSw) {
                const r = evalCandidate(cand, sw, fl);
                if (r.minC > bestRes.minC + 0.001) {
                  bestRes = r;
                  bestLocal = r.clamped;
                  bestSwivel = sw;
                  bestFloor = fl;
                }
                if (r.minC >= 0.007 * s) break outer;
              }
            }
          }
        }
      }
    }
  }

  const hand = pose.hands[i];
  hand.pos = atPlace(pose.root, bestLocal[0], bestLocal[1], bestLocal[2]);
  hand.quat = handQuat(pose.root.yaw, pitch, localYaw, roll);
  hand.hold = 1;
  hand.swivel = bestSwivel;
  hand.roll = 0;
  hand.floor = bestFloor != null ? pose.root.y + bestFloor : null;
  hand.shape = shape;
  return bestLocal;
}

/** Place a hand cleanly on the figure's own thigh while clearing chair backs, wraps and posts. */
function placeHandOnThigh(figure, pose, i, along = 0.62, opts = {}) {
  const s = figure.dims.scale;
  const leg = predictLegLocal(figure, pose, i);
  const [hx, hy, hz] = leg.hip;
  const [ux, uy, uz] = leg.upperDir;
  const len = RIG.thigh * s;
  const px = hx + ux * along * len;
  const py = hy + uy * along * len;
  const pz = hz + uz * along * len;

  const thickness = 0.088 * (0.94 + 0.06 * figure.build) * (1.04 - (0.08 * (along - 0.36)) / 0.28);
  const nx = -ux * uy;
  const ny = 1 - uy * uy;
  const nz = -uz * uy;
  const nLen = Math.hypot(nx, ny, nz) || 1;
  const lift = (thickness + (opts.clearance ?? 0.015)) * s;
  const target = [
    px + (nx / nLen) * lift + (opts.dx || 0),
    py + (ny / nLen) * lift + (opts.dy || 0),
    pz + (nz / nLen) * lift + (opts.dz || 0),
  ];
  const pitch = -Math.asin(clamp(uy, -1, 1));
  const localYaw = Math.atan2(ux, uz);
  return placeHandClear(figure, pose, opts.ctx || null, i, target, {
    floorLocal: opts.floorLocal ?? null,
    swivel: opts.swivel ?? null,
    pitch,
    localYaw,
    shape: opts.shape ?? HAND_PRESETS.rest_flat,
  });
}

/** Place a hand cleanly on a horizontal rest surface (armrest, sofa back top, counter, table). */
function placeHandOnSupport(figure, pose, ctx, i, localTarget, supportTopY, opts = {}) {
  const s = figure.dims.scale;
  // Palm capsule bottom sits ~5 mm below grasp target, so +14 mm puts palm flush on the surface!
  const handLift = opts.handLift ?? 0.014 * s;
  const targetY = Math.max(localTarget[1], supportTopY + handLift);
  return placeHandClear(figure, pose, ctx, i, [localTarget[0], targetY, localTarget[2]], {
    floorLocal: null,
    swivel: opts.swivel ?? 0.05,
    pitch: opts.pitch ?? 0,
    localYaw: opts.localYaw ?? 0,
    roll: opts.roll ?? 0,
    shape: opts.shape ?? HAND_PRESETS.rest_flat,
    maxFrac: opts.maxFrac ?? 0.92,
    allowHighSwivel: true,
  });
}

/**
 * Blend two poses smoothly with shortest-arc hand quaternion slerp and consistent `hand.floor`
 * handling (zero one-frame `ARM_JUMP` or antipodal quaternion spin).
 */
function blendPoseSmooth(figure, poseA, poseB, q) {
  const out = blendPose(poseA, poseB, q);
  for (let i = 0; i < 2; i++) {
    const qA = poseA.hands[i].quat;
    const qB = poseB.hands[i].quat;
    if (qA && qB) {
      _q0.set(qA[0], qA[1], qA[2], qA[3]).normalize();
      _q1.set(qB[0], qB[1], qB[2], qB[3]).normalize();
      if (_q0.dot(_q1) < 0) _q1.set(-_q1.x, -_q1.y, -_q1.z, -_q1.w);
      _q0.slerp(_q1, clamp(q, 0, 1));
      out.hands[i].quat = [_q0.x, _q0.y, _q0.z, _q0.w];
    }
    const fA = poseA.hands[i].floor;
    const fB = poseB.hands[i].floor;
    out.hands[i].floor = (fA != null && fB != null) ? lerp(fA, fB, q) : null;
  }
  return out;
}

/** Transform an axis-aligned box `[min, max]` in `piece` space into place-local AABB. */
function transformSolidToPlace(solid, pieceToPlace) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const { min, max } = solid;
  for (let c = 0; c < 8; c++) {
    _v0.set(c & 1 ? max[0] : min[0], c & 2 ? max[1] : min[1], c & 4 ? max[2] : min[2]).applyMatrix4(pieceToPlace);
    if (_v0.x < minX) minX = _v0.x; if (_v0.x > maxX) maxX = _v0.x;
    if (_v0.y < minY) minY = _v0.y; if (_v0.y > maxY) maxY = _v0.y;
    if (_v0.z < minZ) minZ = _v0.z; if (_v0.z > maxZ) maxZ = _v0.z;
  }
  return { name: solid.name, minX, minY, minZ, maxX, maxY, maxZ };
}

// ── 1. Seat Context Extraction ───────────────────────────────────────────────

/**
 * Extracts a stage- and place-local geometric description of `piece` for `figure`.
 * Reads only public anchors, `userData.info` and tagged `solids`. Works on every catalog seat
 * (single, multi-seat, recline, swivel, rocker, bar stool, floor chair) and legacy chairs.
 */
export function seatContextOf(figure, piece, { placeIndex = 0, recline = false, counter = null, table = null } = {}) {
  const stage = figure?.root?.parent || null;
  if (!piece) throw new TypeError('seatContextOf: expected a seat object');
  piece.updateWorldMatrix(true, true);
  const companion = counter || table;
  if (companion) companion.updateWorldMatrix(true, true);

  const cacheKey = `${piece.uuid}|${placeIndex}|${recline ? 1 : 0}|${matKey(piece.matrixWorld)}|${movingSubnodeKey(piece)}|${companion ? companion.uuid + ':' + matKey(companion.matrixWorld) : ''}|${stage ? matKey(stage.matrixWorld) : ''}`;
  const hit = _ctxCache.get(cacheKey);
  if (hit) return hit;

  const anchors = piece.userData?.anchors || {};
  let place = piece;
  if (recline && anchors.recline) {
    place = anchors.recline;
  } else if (Array.isArray(anchors.places) && anchors.places.length > 0) {
    const idx = clamp(Math.floor(placeIndex), 0, anchors.places.length - 1);
    place = anchors.places[idx];
  }
  place.updateWorldMatrix(true, true);

  const seat = seatSpecOf(figure, place);
  const placeRoot = { x: seat.x, y: seat.floorY, z: seat.z, yaw: seat.yaw };
  const seatY = seat.y - seat.floorY;

  const pieceAnchors = anchorsOf(piece) || {};
  const placeAnchors = anchorsOf(place) || {};
  const seatFrame = placeAnchors.seat || pieceAnchors.seat || {};
  const info = piece.userData?.info || {};
  const placeInfo = place.userData?.info || {};

  const placeToStage = _m0.makeRotationY(seat.yaw);
  placeToStage.setPosition(seat.x, seat.floorY, seat.z);
  const stageToWorld = stage ? stage.matrixWorld : _m1.identity();
  const placeToWorld = stageToWorld.clone().multiply(placeToStage);
  const worldToPlace = placeToWorld.clone().invert();
  const solids = placeSolidsOf(piece, worldToPlace, false);

  const pitch = seatFrame.pitch ?? 0;
  const backPitch = seatFrame.backPitch ?? 0;
  const backHeight = seatFrame.backHeight ?? null;
  const armHeight = seatFrame.armHeight ?? null;
  const legless = Boolean(seatFrame.legless);
  const sink = seatFrame.sink ?? 0;
  const seatWidth = seatFrame.width ?? info.seatWidth ?? 0.5;
  const totalWidth = info.seatWidth ?? seatWidth;
  const seatDepth = seatFrame.depth ?? info.seatDepth ?? 0.45;

  // Measure actual front edge and seat surface top height from place-local solids.
  let frontAhead = placeInfo.ahead ?? (seatDepth * 0.5);
  let frontTopY = seatY;
  let measuredFrontZ = -Infinity;
  for (const sol of solids) {
    if (sol.minX > 0.16 || sol.maxX < -0.16) continue;
    if (sol.maxY < seatY - 0.12 || sol.maxY > seatY + (recline ? 0.28 : 0.08)) continue;
    if (sol.maxZ <= 0.02) continue;
    if (/back|roll|wrap|quilt|slat|crest|stile|leg|foot|rail|base/i.test(sol.name)) continue;
    if (sol.maxZ > measuredFrontZ) measuredFrontZ = sol.maxZ;
  }
  if (Number.isFinite(measuredFrontZ) && measuredFrontZ > 0.08 && !recline && !(info.seatDepth > 0.9 && !recline)) {
    frontAhead = Math.max(frontAhead, measuredFrontZ);
  }
  for (const sol of solids) {
    if (sol.minX <= 0.20 && sol.maxX >= -0.20 && sol.maxZ >= -0.04 && sol.minZ <= frontAhead + 0.04) {
      if (sol.maxY <= seatY + 0.075 && sol.maxY > frontTopY && !/back|roll|wrap|quilt|bolster|arm|rail/i.test(sol.name)) {
        frontTopY = sol.maxY;
      }
    }
  }

  // Lateral clear width between side arms/rolls/wraps at hip/thigh height (seatY + 0.04 .. seatY + 0.28).
  let clearRightX = -Infinity;
  let clearLeftX = Infinity;
  for (const sol of solids) {
    if (sol.maxY < seatY + 0.045 || sol.minY > seatY + 0.30) continue;
    if (sol.maxZ < -0.15 || sol.minZ > frontAhead + 0.05) continue;
    if (sol.maxX < -0.08 && sol.maxX > clearRightX) clearRightX = sol.maxX;
    if (sol.minX > 0.08 && sol.minX < clearLeftX) clearLeftX = sol.minX;
  }

  /** Maximum seat/pad surface height at sitter-local `z`. */
  function padTopYAt(z, halfW = 0.16) {
    let top = seatY;
    for (const sol of solids) {
      if (sol.minX <= halfW && sol.maxX >= -halfW && sol.minZ <= z + 0.03 && sol.maxZ >= z - 0.03) {
        if (!/wrap|crest|bolster|roll|back|arm|rail|base/i.test(sol.name) && sol.maxY <= seatY + 0.25 && sol.maxY > top) {
          top = sol.maxY;
        }
      }
    }
    return top;
  }

  const restFrames = (pieceAnchors.rest || []).map((f) => {
    f.node.updateWorldMatrix(true, false);
    const wp = anchorPoint(f, _v0.set(0, 0, 0)).clone().applyMatrix4(worldToPlace);
    const wn = anchorAxis(f, 'y', _v1.set(0, 1, 0)).clone().transformDirection(worldToPlace).normalize();
    const wz = anchorAxis(f, 'z', _v2.set(0, 0, 1)).clone().transformDirection(worldToPlace).normalize();
    return {
      kind: f.kind,
      at: [wp.x, wp.y, wp.z],
      normal: [wn.x, wn.y, wn.z],
      z: [wz.x, wz.y, wz.z],
      width: f.width,
      depth: f.depth,
      node: f.node,
      frame: f,
    };
  });

  const backRest = restFrames.find((r) => r.kind === 'back') || null;
  const headRest = restFrames.find((r) => r.kind === 'head') || null;

  /** Frontmost solid face Z of backrest at height `y` (place-local). Returns `null` if backless. */
  function backFaceZAt(y, halfW = 0.16) {
    let maxZ = -Infinity;
    for (const sol of solids) {
      if (sol.minX > halfW || sol.maxX < -halfW) continue;
      if (sol.maxY < y - 0.05 || sol.minY > y + 0.05) continue;
      if (sol.maxY <= seatY + 0.035) continue;
      if (sol.maxZ > 0.02) continue;
      if (/cushion|mattress|deck|seat/i.test(sol.name) && sol.maxY <= seatY + 0.05) continue;
      if (sol.maxZ > maxZ) maxZ = sol.maxZ;
    }
    if (Number.isFinite(maxZ)) return maxZ;
    if (backRest) {
      return backRest.at[2] - (y - backRest.at[1]) * Math.tan(backPitch);
    }
    return null;
  }

  // Backrest top rail (for draping an arm along a sofa or bench back).
  let backTop = null;
  {
    let topY = -Infinity;
    let topZ = -0.25;
    for (const sol of solids) {
      if (sol.minX > 0.35 || sol.maxX < -0.35) continue;
      if (sol.maxZ > -0.04 || sol.maxY <= seatY + 0.12) continue;
      if (sol.maxY > topY) {
        topY = sol.maxY;
        topZ = (sol.minZ + sol.maxZ) * 0.5;
      }
    }
    if (Number.isFinite(topY)) {
      backTop = { y: topY, z: topZ, width: totalWidth };
    } else if (backHeight != null && backRest) {
      backTop = {
        y: backHeight,
        z: backRest.at[2] - (backHeight - backRest.at[1]) * Math.tan(backPitch),
        width: backRest.width,
      };
    }
  }

  // Side armrests reachable from this place (`[0]` right `-X`, `[1]` left `+X`).
  const armRests = [null, null];
  for (const r of restFrames) {
    if (!['forearm', 'elbow', 'hand'].includes(r.kind)) continue;
    const lx = r.at[0];
    if (Math.abs(lx) < 0.14 || Math.abs(lx) > 0.56) continue;
    const idx = lx < 0 ? 0 : 1;
    let solidTopY = r.at[1];
    for (const sol of solids) {
      if (sol.minX <= lx + 0.08 && sol.maxX >= lx - 0.08 && sol.minZ <= r.at[2] + 0.15 && sol.maxZ >= r.at[2] - 0.15) {
        if (sol.maxY > solidTopY && sol.maxY <= r.at[1] + 0.06) solidTopY = sol.maxY;
      }
    }
    const candidate = { x: lx, y: solidTopY, z: r.at[2], width: r.width, depth: r.depth, kind: r.kind, node: r.node };
    if (!armRests[idx] || Math.abs(lx) < Math.abs(armRests[idx].x)) armRests[idx] = candidate;
  }

  // Foot rail (stool's own `foot` rest anchor or paired counter's rail).
  let footRail = null;
  const footRest = restFrames.find((r) => r.kind === 'foot');
  if (footRest) {
    let railTopY = footRest.at[1];
    for (const sol of solids) {
      if (/footBar|rail/i.test(sol.name) && sol.maxY > railTopY && sol.maxY < seatY - 0.15) {
        railTopY = sol.maxY;
      }
    }
    footRail = { x: footRest.at[0], y: railTopY, z: footRest.at[2], width: footRest.width, depth: footRest.depth, node: footRest.node, source: 'stool' };
  } else if (placeInfo.rail) {
    footRail = { x: 0, y: placeInfo.rail.y, z: placeInfo.rail.ahead, width: seatWidth * 0.72, depth: 0.03, node: place, source: 'place' };
  }

  // Paired counter / low table geometry & collision solids in place-local coordinates.
  let tableInfo = null;
  let counterRail = null;
  const companionSolids = [];
  if (companion) {
    const compToPlace = worldToPlace.clone().multiply(companion.matrixWorld);
    const compSolids = placeSolidsOf(companion, worldToPlace, true);
    for (let i = 0; i < compSolids.length; i++) companionSolids.push(compSolids[i]);
    const surf = companion.userData?.nx?.surfaces?.[0];
    const cInfo = companion.userData?.info || {};
    if (surf) {
      let nearZ = Infinity;
      for (const [px, pz] of surf.polygon || []) {
        _v0.set(px, surf.topY, pz).applyMatrix4(compToPlace);
        if (_v0.z > 0.02 && _v0.z < nearZ) nearZ = _v0.z;
      }
      _v0.set(0, surf.topY, 0).applyMatrix4(compToPlace);
      const topYLocal = _v0.y;
      _v0.set(0, surf.underApronY ?? surf.topY - 0.05, 0).applyMatrix4(compToPlace);
      const underYLocal = _v0.y;
      tableInfo = { obj: companion, topY: topYLocal, underApronY: underYLocal, nearZ: Number.isFinite(nearZ) ? nearZ : 0.24 };
      if (cInfo.footRailY != null && cInfo.footRailZ != null) {
        _v0.set(0, cInfo.footRailY, cInfo.footRailZ).applyMatrix4(compToPlace);
        counterRail = { x: 0, y: _v0.y, z: _v0.z, width: 1.4, depth: 0.038, source: 'counter' };
      }
    }
  }
  const allSolids = companionSolids.length ? solids.concat(companionSolids) : solids;

  const placePosPiece = place.position.clone();
  const rocker = info.runnerRadius != null ? {
    radius: info.runnerRadius,
    axisZ: info.runnerZ ?? 0,
    period: info.rockPeriod ?? 1.8,
    periodSeated: info.rockPeriodSeated ?? 2.45,
    limit: info.rockLimit ?? 0.2,
  } : null;

  return cachePut(_ctxCache, cacheKey, {
    cacheKey,
    piece,
    place,
    placeIndex,
    seat,
    root: placeRoot,
    seatY,
    frontAhead,
    frontTopY,
    clearRightX,
    clearLeftX,
    seatWidth,
    totalWidth,
    seatDepth,
    placeX: placePosPiece.x,
    pitch,
    backPitch,
    backHeight,
    armHeight,
    legless,
    sink,
    backRest,
    headRest,
    backTop,
    armRests,
    footRail,
    counterRail,
    table: tableInfo,
    rocker,
    swivel: Boolean(piece.userData?.api?.setSwivel),
    reclineApi: Boolean(piece.userData?.api?.setRecline),
    solids,
    companionSolids,
    allSolids,
    worldToPlace,
    placeToWorld,
    backFaceZAt,
    padTopYAt,
  });
}

// ── Shared Biomechanical Leg & Backrest Solvers ──────────────────────────────

/**
 * Evaluates actual 3D capsule clearance of both thighs and shins against `ctx.solids` for a
 * candidate `(hipDx, hipDy, hipDz, footZ, pitch, toeBend, stanceWidth)`.
 */
function evalLegsAgainstSolids(figure, ctx, hipDx, hipDy, hipDz, footZ, pitch, toeBend, stanceWidth, yawSpread = 0.07) {
  const d = figure.dims;
  const s = d.scale;
  const legFill = 0.94 + 0.06 * figure.build;
  const thighR = 0.076 * legFill * s;
  const shinR = 0.062 * legFill * s;
  const thigh = RIG.thigh * s;
  const shin = RIG.shin * s;
  const ankleY = d.ankle * Math.cos(pitch) + RIG.ball * s * Math.sin(pitch);
  const ankleAlong = RIG.ball * s * (1 - Math.cos(pitch)) + d.ankle * Math.sin(pitch);
  const solids = ctx.solids;

  let minThigh = Infinity;
  let minShin = Infinity;
  let maxRes = 0;

  for (let i = 0; i < 2; i++) {
    const side = i ? 1 : -1;
    const hx = hipDx + side * RIG.hipX * s;
    const fx = hipDx + side * stanceWidth;
    const az = footZ + ankleAlong * Math.cos(side * yawSpread);
    const ax = fx + ankleAlong * Math.sin(side * yawSpread);
    _v0.set(hx, hipDy, hipDz);
    _v1.set(ax, ankleY, az);
    _legOpts.refVector.set(side * 0.08, 0, 1).applyAxisAngle(UP, side * yawSpread);
    _legOpts.softZone = 0.004 * (thigh + shin);
    solve2BoneSoftIK(_v0, _v1, thigh, shin, 0, _legOpts, _legOut);
    const res = Math.abs(_legOut.rawDist - _legOut.effDist);
    if (res > maxRes) maxRes = res;
    const kx = _legOut.mid[0], ky = _legOut.mid[1], kz = _legOut.mid[2];
    const ex = _legOut.end[0], ey = _legOut.end[1], ez = _legOut.end[2];

    const cT = capsuleClearanceAgainst(hx, hipDy, hipDz, kx, ky, kz, thighR, solids).clearance;
    const cS = capsuleClearanceAgainst(kx, ky, kz, ex, ey, ez, shinR, solids).clearance;
    if (cT < minThigh) minThigh = cT;
    if (cS < minShin) minShin = cS;
  }
  return { minThigh, minShin, worst: Math.min(minThigh, minShin), maxRes };
}

/**
 * Computes planted-foot parameters `(footZ, pitch, toeBend, hipLift)` that achieve strictly
 * positive capsule clearance (`>= +4 mm`) for BOTH thighs and shins against every solid in `ctx`.
 */
function solveClearedFloorFeet(figure, ctx, hipDx, hipZ, hipYBase, {
  extraForward = 0,
  stanceWidth = null,
  yawSpread = 0.07,
  maxHipLift = null,
  allowHeelLift = true,
} = {}) {
  const d = figure.dims;
  const s = d.scale;
  const legFill = 0.94 + 0.06 * figure.build;
  const shinR = 0.062 * legFill * s;
  const thighR = 0.076 * legFill * s;
  const topY = Math.max(ctx.seatY, ctx.frontTopY);
  const effMaxLift = maxHipLift ?? Math.max(0.055, (topY - ctx.seatY) + 0.045);

  const widths = stanceWidth != null ? [stanceWidth] : [0.112 * s, 0.088 * s];
  const pitches = !allowHeelLift
    ? [0]
    : (d.ankle + RIG.shin * s >= topY + thighR + 0.015 * s
      ? [0, 0.25, 0.50, 0.78]
      : [0, 0.30, 0.60, 0.85]);

  let best = null;
  const targetClear = 0.0055 * s;

  // Build progressive hip-lift ladder covering raised/pitched front bolsters (e.g. shell_lounge).
  const lifts = [0];
  for (let l = 0.010; l <= effMaxLift + 1e-6; l += 0.012) lifts.push(l * s);

  // Try flat soles (`pitch = 0`) across reasonable hip lifts FIRST so sitters plant whole shoes
  // flat on the floor rather than perching on tip-toes whenever a +10 mm cushion adjustment clears!
  for (const p of pitches) {
    for (const hipLift of lifts) {
      const hipY = hipYBase + hipLift;
      for (const sw of widths) {
        const ankleY = d.ankle * Math.cos(p) + RIG.ball * s * Math.sin(p);
        const ankleAlong = RIG.ball * s * (1 - Math.cos(p)) + d.ankle * Math.sin(p);
        const drop = Math.max(0.02, hipY - ankleY);
        const maxReachZ = 0.968 * Math.sqrt(Math.max(0.005, d.legReach * d.legReach - drop * drop));
        const minZ = Math.max(hipZ + 0.20 * s, ctx.frontAhead + shinR + 0.014 * s - ankleAlong) + extraForward;
        const maxZ = hipZ + maxReachZ - ankleAlong;
        if (maxZ < hipZ + 0.14 * s) continue;

        const startZ = Math.min(minZ, maxZ);
        const steps = 14;
        for (let k = 0; k <= steps; k++) {
          const fz = lerp(startZ, maxZ, k / steps);
          const ev = evalLegsAgainstSolids(figure, ctx, hipDx, hipY, hipZ, fz, p, p, sw, yawSpread);
          if (ev.maxRes > 0.0005) continue;
          if (!best || ev.worst > best.worst + 0.001) {
            best = { footZ: fz, pitch: p, toeBend: p, stanceWidth: sw, yawSpread, hipLift, ...ev };
          }
          if (ev.worst >= targetClear) {
            return { footZ: fz, pitch: p, toeBend: p, stanceWidth: sw, yawSpread, hipLift, ...ev };
          }
        }
      }
    }
  }
  return best || {
    footZ: ctx.frontAhead + 0.14 * s,
    pitch: 0,
    toeBend: 0,
    stanceWidth: widths[0],
    yawSpread,
    hipLift: 0,
    minThigh: -0.01,
    minShin: -0.01,
    worst: -0.01,
  };
}

/**
 * Computes settled-back pelvis `(hipDx, hipDy, hipDz)` and trunk angles so the back rests squarely
 * against the backrest at the seat's real back angle AND every leg/torso capsule has strictly
 * positive clearance (`>= +4 mm`) against all solids in `ctx`.
 */
function solveSettledState(figure, ctx, { extraRecline = 0, slouch = 0, footForward = null } = {}) {
  const d = figure.dims;
  const s = d.scale;
  const legFill = 0.94 + 0.06 * figure.build;
  const thighR = 0.076 * legFill * s;
  const backPitch = Math.max(0.05, ctx.backPitch || 0.12);
  const hipYBase = ctx.seatY + d.seatDrop;

  // Keep hips clear of any close side arm/roll/wrap on edge places of a sofa or narrow tub chair.
  const hipEdge = RIG.hipX * s + thighR + 0.014 * s;
  let hipDx = 0;
  if (Number.isFinite(ctx.clearRightX) && hipDx - hipEdge < ctx.clearRightX) {
    hipDx = Math.min(0.06 * s, ctx.clearRightX + hipEdge);
  }
  if (Number.isFinite(ctx.clearLeftX) && hipDx + hipEdge > ctx.clearLeftX) {
    hipDx = Math.max(-0.06 * s, ctx.clearLeftX - hipEdge);
  }

  const hasBack = ctx.backRest != null || ctx.backHeight != null;
  const backLumbarZ = ctx.backFaceZAt(hipYBase + 0.06 * s);
  const backThoraxZ = ctx.backFaceZAt(hipYBase + 0.28 * s);
  const refBackZ = backThoraxZ ?? backLumbarZ ?? -(ctx.seatDepth - ctx.frontAhead);

  const isBackSolid = (sol) =>
    sol.maxY > Math.max(ctx.seatY, ctx.frontTopY) + 0.03 * s &&
    sol.maxZ < 0.05 &&
    !/deck/i.test(sol.name);

  // Find the farthest-back hipDz at which solveClearedFloorFeet achieves >= +5 mm thigh & shin clearance.
  // Search with FLAT SOLES (`allowHeelLift: false`) first so sitters plant whole shoes flat on the
  // floor whenever geometrically reachable, falling back to heel lift only on tall/deep edge cases.
  const desiredBackDz = hasBack ? Math.min(0.02 * s, (backLumbarZ ?? refBackZ) + 0.118 * s) : 0;
  const maxFwdDz = Math.min(0.08 * s, ctx.frontAhead - 0.18 * s);
  // Keep flat-sole search inside backrest reach (`backThoraxZ + 0.42*s`) so deep 76 cm sofas
  // use a gentle planted heel lift instead of scooting away from the backrest!
  const maxFlatDz = hasBack && slouch === 0
    ? Math.min(maxFwdDz, (backThoraxZ ?? refBackZ) + 0.42 * s)
    : maxFwdDz;
  const extraFwdBase = (footForward != null ? Math.max(0, footForward - ctx.frontAhead - 0.08 * s) : 0) + 0.07 * s * slouch;
  let hipDz = desiredBackDz;
  let footSol = solveClearedFloorFeet(figure, ctx, hipDx, hipDz, hipYBase, {
    extraForward: extraFwdBase,
    allowHeelLift: false,
  });

  if (footSol.worst < 0.0045 * s && maxFlatDz > desiredBackDz) {
    for (let k = 1; k <= 20; k++) {
      const candDz = lerp(desiredBackDz, maxFlatDz, k / 20);
      const sol = solveClearedFloorFeet(figure, ctx, hipDx, candDz, hipYBase, {
        extraForward: 0.07 * s * slouch,
        allowHeelLift: false,
      });
      if (sol.worst > footSol.worst) {
        hipDz = candDz;
        footSol = sol;
      }
      if (sol.worst >= 0.005 * s) break;
    }
  }
  // Fall back to gentle heel lift only if flat soles could not clear (e.g. shorter sitter on tall chair).
  if (footSol.worst < 0.0045 * s) {
    for (let k = 0; k <= 20; k++) {
      const candDz = lerp(desiredBackDz, maxFwdDz, k / 20);
      const sol = solveClearedFloorFeet(figure, ctx, hipDx, candDz, hipYBase, {
        extraForward: 0.07 * s * slouch,
        allowHeelLift: true,
      });
      if (sol.worst > footSol.worst) {
        hipDz = candDz;
        footSol = sol;
      }
      if (sol.worst >= 0.005 * s) break;
    }
  }

  if (slouch > 0) {
    const slDz = clamp(hipDz + 0.075 * s * slouch, hipDz, maxFwdDz);
    let slSol = solveClearedFloorFeet(figure, ctx, hipDx, slDz, hipYBase, { extraForward: 0.09 * s * slouch, allowHeelLift: false });
    if (slSol.worst < 0.004 * s) {
      slSol = solveClearedFloorFeet(figure, ctx, hipDx, slDz, hipYBase, { extraForward: 0.09 * s * slouch, allowHeelLift: true });
    }
    if (slSol.worst >= 0.004 * s) {
      hipDz = slDz;
      footSol = slSol;
    }
  }

  // On extra-deep high sofas (e.g. 1.55 m sitter in a 76 cm Chesterfield), ONLY when floor-planted
  // sitting still cannot reach within `maxBackGap` even at full recline (`dist > 0.34 * s`), sweep
  // back to the furthest-back hipDz where gently lifted feet (`dangleFoot`) clear the cushion cleanly!
  let dangleFoot = null;
  if (s < 0.94 && slouch === 0 && hasBack && (hipDz - ((backThoraxZ ?? refBackZ) + 0.128 * s)) > 0.34 * s) {
    const legFill2 = 0.94 + 0.06 * figure.build;
    const shinR2 = 0.062 * legFill2 * s;
    const sw = 0.105 * s;
    const minDeepDz = Math.max(desiredBackDz, (backThoraxZ ?? refBackZ) + 0.24 * s);
    const maxDeepDz = Math.min(hipDz - 0.04 * s, (backThoraxZ ?? refBackZ) + 0.42 * s);
    outerDangle:
    for (let kDz = 0; kDz <= 10; kDz++) {
      const deepHipDz = lerp(minDeepDz, maxDeepDz, kDz / 10);
      for (const lift of [0.008 * s, 0.020 * s, 0.034 * s]) {
        const hy = hipYBase + lift;
        for (let ay = 0.16 * s; ay <= 0.36 * s; ay += 0.025 * s) {
          const drop = Math.max(0.02, hy - ay);
          const maxAz = deepHipDz + 0.955 * Math.sqrt(Math.max(0.005, d.legReach ** 2 - drop ** 2));
          const minAz = Math.max(ctx.frontAhead + shinR2 + 0.03 * s, deepHipDz + 0.34 * s);
          for (let az = minAz; az <= maxAz; az += 0.03 * s) {
            let worst = Infinity;
            let maxRes = 0;
            for (let i = 0; i < 2; i++) {
              const sd = i ? 1 : -1;
              _v0.set(hipDx + sd * RIG.hipX * s, hy, deepHipDz);
              _v1.set(hipDx + sd * sw, ay, az);
              _legOpts.refVector.set(sd * 0.08, 0, 1).applyAxisAngle(UP, sd * 0.06);
              _legOpts.softZone = 0.004 * (RIG.thigh + RIG.shin) * s;
              solve2BoneSoftIK(_v0, _v1, RIG.thigh * s, RIG.shin * s, 0, _legOpts, _legOut);
              maxRes = Math.max(maxRes, Math.abs(_legOut.rawDist - _legOut.effDist));
              const cT = capsuleClearanceAgainst(hipDx + sd * RIG.hipX * s, hy, deepHipDz, ..._legOut.mid, thighR, ctx.solids).clearance;
              const cS = capsuleClearanceAgainst(..._legOut.mid, ..._legOut.end, shinR2, ctx.solids).clearance;
              worst = Math.min(worst, cT, cS);
            }
            if (maxRes <= 0.0005 && worst >= 0.006 * s) {
              hipDz = deepHipDz;
              dangleFoot = { ankleY: ay, ankleZ: az, stanceWidth: sw, yawSpread: 0.06, hipLift: lift };
              footSol = { footZ: az, pitch: 0.24, toeBend: 0, stanceWidth: sw, yawSpread: 0.06, hipLift: lift, worst };
              break outerDangle;
            }
          }
        }
      }
    }
  }

  const hipDy = hipYBase + footSol.hipLift;

  // Choose trunk recline so the back rests cleanly against the backrest (allowing deeper natural
  // recline up to 0.78 rad for shorter sitters on extra-deep sofas like the 72 cm Chesterfield).
  const maxRecline = 0.78;
  const targetThoraxZ = (backThoraxZ ?? refBackZ) + 0.128 * s;
  const distToBack = Math.max(0, hipDz - targetThoraxZ);
  const neededRecline = hasBack ? Math.asin(clamp(distToBack / (0.35 * s), 0, 0.70)) : 0;
  let totalRecline = clamp(Math.max(backPitch, neededRecline) + extraRecline + 0.12 * slouch, 0.05, maxRecline);
  let hipPitch = -clamp(totalRecline * (0.40 + 0.14 * slouch) + ctx.pitch * 0.30, 0, 0.38);
  let spinePitch = -(totalRecline + hipPitch);

  const testPose = {
    root: ctx.root,
    hips: { dx: hipDx, dy: hipDy, dz: hipDz, pitch: hipPitch, yaw: 0, roll: 0 },
    spine: { pitch: spinePitch, yaw: 0, roll: 0 },
    head: { pitch: 0, yaw: 0, roll: 0 },
    chestLift: 0,
    spineDistribution: makeSpineDist(spinePitch, 0, 0),
  };

  if (hasBack) {
    for (let iter = 0; iter < 12; iter++) {
      testPose.hips.dz = hipDz;
      testPose.hips.pitch = hipPitch;
      testPose.spine.pitch = spinePitch;
      testPose.spineDistribution = makeSpineDist(spinePitch, 0, 0);
      const tc = predictTorsoCapsulesLocal(figure, testPose);
      const cLum = capsuleClearanceAgainst(...tc.lumbarA, ...tc.lumbarB, tc.lumbarR, ctx.solids, isBackSolid).clearance;
      const cThor = capsuleClearanceAgainst(...tc.thoraxA, ...tc.thoraxB, tc.thoraxR, ctx.solids, isBackSolid).clearance;
      const minC = Math.min(cLum, cThor);

      const targetC = 0.006 * s;
      if (minC < targetC - 0.001) {
        const push = (targetC - minC) + 0.002 * s;
        if (cThor < cLum && totalRecline > backPitch + 0.03) {
          totalRecline = Math.max(backPitch, totalRecline - push / (0.33 * s));
          hipPitch = -clamp(totalRecline * (0.40 + 0.14 * slouch) + ctx.pitch * 0.30, 0, 0.38);
          spinePitch = -(totalRecline + hipPitch);
        } else {
          hipDz += push;
        }
      } else if (minC > 0.020 * s && totalRecline < maxRecline) {
        const add = Math.min(maxRecline - totalRecline, (minC - targetC) / (0.34 * s));
        totalRecline += add;
        hipPitch = -clamp(totalRecline * (0.40 + 0.14 * slouch) + ctx.pitch * 0.30, 0, 0.38);
        spinePitch = -(totalRecline + hipPitch);
      } else {
        break;
      }
    }
    if (!dangleFoot) {
      const flatRefit = solveClearedFloorFeet(figure, ctx, hipDx, hipDz, hipYBase, {
        extraForward: 0.07 * s * slouch,
        allowHeelLift: false,
      });
      footSol = flatRefit.worst >= 0.0045 * s
        ? flatRefit
        : solveClearedFloorFeet(figure, ctx, hipDx, hipDz, hipYBase, {
          extraForward: 0.07 * s * slouch,
          allowHeelLift: true,
        });
    }
  }

  const finalHipDy = hipYBase + footSol.hipLift;
  // Counter-pitch head nearly level horizontally instead of staring upward at the ceiling.
  const headPitch = clamp(-(hipPitch + spinePitch) * 0.94, -0.35, 0.62);

  return {
    hipDx,
    hipDz,
    hipDy: finalHipDy,
    hipPitch,
    spinePitch,
    headPitch,
    totalRecline: -(hipPitch + spinePitch),
    footSol,
    dangleFoot,
  };
}

/** Build a full settled pose with arms placed cleanly on armrests (when reachable) or thighs. */
function buildSettledPose(figure, ctx, opts = {}) {
  const sKey = `${ctx.cacheKey}|${figure.dims.height.toFixed(4)}|${figure.build.toFixed(3)}|${figure.standingSwivel}|${opts.armRest ?? 'both'}|${opts.slouch ?? 0}|${opts.extraRecline ?? 0}|${opts.footForward ?? ''}`;
  const cached = _settledCache.get(sKey);
  if (cached) return clonePose(cached);

  const s = figure.dims.scale;
  const r = ctx.root;
  const sol = solveSettledState(figure, ctx, opts);
  const { footSol, dangleFoot } = sol;

  const pose = figure.restPose(r, { posture: 'seated', seatHeight: ctx.seatY, footForward: footSol.footZ });
  pose.hips.dx = sol.hipDx;
  pose.hips.dy = sol.hipDy;
  pose.hips.dz = sol.hipDz;
  pose.hips.pitch = sol.hipPitch;
  pose.hips.yaw = 0;
  pose.hips.roll = 0;
  pose.spine.pitch = sol.spinePitch;
  pose.spine.yaw = 0;
  pose.spine.roll = 0;
  pose.spineDistribution = makeSpineDist(sol.spinePitch, 0, 0);
  pose.head.pitch = sol.headPitch;
  pose.head.yaw = 0;
  pose.head.roll = 0;

  for (let i = 0; i < 2; i++) {
    const side = i ? 1 : -1;
    if (dangleFoot) {
      const ax = sol.hipDx + side * dangleFoot.stanceWidth;
      pose.feet[i] = {
        pos: atPlace(r, ax, Math.max(0.02 * s, dangleFoot.ankleY - figure.dims.ankle), dangleFoot.ankleZ),
        yaw: r.yaw + side * dangleFoot.yawSpread,
        pitch: 0.24,
        toeBend: 0,
        planted: false,
        rocker: 0,
        anklePos: atPlace(r, ax, dangleFoot.ankleY, dangleFoot.ankleZ),
      };
    } else {
      pose.feet[i] = {
        pos: atPlace(r, sol.hipDx + side * footSol.stanceWidth, 0, footSol.footZ),
        yaw: r.yaw + side * footSol.yawSpread,
        pitch: footSol.pitch,
        toeBend: footSol.toeBend,
        planted: true,
        rocker: 2,
        anklePos: null,
      };
    }
  }

  const armMode = opts.armRest ?? 'both';
  for (let i = 0; i < 2; i++) {
    const side = i ? 1 : -1;
    const wantArm = armMode === 'both' || (armMode === 'right' && i === 0) || (armMode === 'left' && i === 1);
    const rest = wantArm ? ctx.armRests[i] : null;
    if (rest && rest.y <= sol.hipDy + 0.34 * s && rest.y >= sol.hipDy - 0.08 * s && Math.abs(rest.x - sol.hipDx) <= 0.44 * s) {
      const zHand = clamp(sol.hipDz + 0.28 * s, rest.z - rest.depth * 0.2, rest.z + rest.depth * 0.45);
      placeHandOnSupport(figure, pose, ctx, i, [rest.x, rest.y, zHand], rest.y, {
        localYaw: -side * 0.08,
        shape: HAND_PRESETS.rest_flat,
      });
    } else {
      placeHandOnThigh(figure, pose, i, 0.64, { ctx, shape: HAND_PRESETS.rest_flat });
    }
  }
  cachePut(_settledCache, sKey, clonePose(pose));
  return pose;
}

/**
 * Computes a cleared front-edge seated configuration (hips on the front of the cushion, upright
 * trunk, thighs & shins strictly clear of raised cushion lips / pitched bolsters) so both
 * `poseSettleBack(u=0)` and `poseSitAndSettle` maintain zero penetration across the full cycle.
 */
function buildFrontEdgeSpec(figure, ctx, { footForward = null } = {}) {
  const fKey = `${ctx.cacheKey}|${figure.dims.height.toFixed(4)}|${figure.build.toFixed(3)}|${figure.standingSwivel ?? ''}|${footForward ?? ''}`;
  const cached = _frontCache.get(fKey);
  if (cached) return { seat: { ...cached.seat }, footSol: { ...cached.footSol }, hipDx: cached.hipDx, hipDz: cached.hipDz, frontFF: cached.frontFF, pose: clonePose(cached.pose) };

  const d = figure.dims;
  const s = d.scale;
  const legFill = 0.94 + 0.06 * figure.build;
  const thighR = 0.076 * legFill * s;
  const hipEdge = RIG.hipX * s + thighR + 0.014 * s;
  let hipDx = 0;
  if (Number.isFinite(ctx.clearRightX) && hipDx - hipEdge < ctx.clearRightX) hipDx = Math.min(0.06 * s, ctx.clearRightX + hipEdge);
  if (Number.isFinite(ctx.clearLeftX) && hipDx + hipEdge > ctx.clearLeftX) hipDx = Math.max(-0.06 * s, ctx.clearLeftX - hipEdge);

  const hipDz = clamp(Math.max(0, ctx.frontAhead - 0.24 * s), 0, 0.14 * s);
  const topY = Math.max(ctx.seatY, ctx.frontTopY);
  const hipYBase = Math.max(ctx.seatY + d.seatDrop, topY + thighR + 0.008 * s);
  const footSol = solveClearedFloorFeet(figure, ctx, hipDx, hipDz, hipYBase, {
    extraForward: footForward != null ? Math.max(0, footForward - ctx.frontAhead - 0.08 * s) : 0,
  });
  const frontSeatY = (hipYBase + footSol.hipLift) - d.seatDrop;
  const posStage = atPlace(ctx.root, hipDx, 0, hipDz);
  const frontSeat = {
    x: posStage[0],
    y: ctx.root.y + frontSeatY,
    z: posStage[2],
    yaw: ctx.root.yaw,
    floorY: ctx.root.y,
  };
  const frontFF = Math.max(0.32 * s, footSol.footZ - hipDz + 0.03 * s);
  const pose = poseSitStand(figure, { seat: frontSeat, u: 0, footForward: frontFF });
  for (let i = 0; i < 2; i++) {
    const sd = i ? 1 : -1;
    pose.feet[i] = {
      pos: atPlace(ctx.root, hipDx + sd * footSol.stanceWidth, 0, footSol.footZ),
      yaw: ctx.root.yaw + sd * footSol.yawSpread,
      pitch: footSol.pitch,
      toeBend: footSol.toeBend,
      planted: true,
      rocker: 2,
      anklePos: null,
    };
    placeHandOnThigh(figure, pose, i, 0.62, { ctx, shape: HAND_PRESETS.rest_flat });
  }

  const out = { seat: frontSeat, footSol, hipDx, hipDz, frontFF, pose };
  cachePut(_frontCache, fKey, { seat: { ...frontSeat }, footSol: { ...footSol }, hipDx, hipDz, frontFF, pose: clonePose(pose) });
  return out;
}

/**
 * Post-adjustment leg clearance guard for lounged/turned seated poses: searches minimal monotone-
 * improving adjustments `(dz, pitch, hipLift)` per leg against `ctx.allSolids` and NEVER accepts
 * an adjustment that over-stretches `legReach` or reduces clearance.
 */
function ensureLegsClear(figure, pose, ctx, { allowLift = true, maxLift = 0.036 } = {}) {
  const s = figure.dims.scale;
  const r = pose.root;
  const legFill = 0.94 + 0.06 * figure.build;
  const thighR = 0.076 * legFill * s;
  const shinR = 0.062 * legFill * s;
  const solids = ctx.allSolids || ctx.solids;
  const targetC = 0.0085 * s;

  const evalSingleLeg = (i) => {
    const leg = predictLegLocal(figure, pose, i);
    const ft = pose.feet[i];
    let targetA;
    if (ft.anklePos) {
      targetA = stageToLocal(r, ft.anklePos);
    } else {
      const fp = ft.pitch || 0;
      const tb = ft.toeBend || 0;
      const pivot = fp > 0 ? RIG.ball * s : fp < 0 ? -RIG.heel * s : 0;
      const forePitch = Math.max(0, fp - tb);
      const along = pivot - pivot * Math.cos(fp) + figure.dims.ankle * Math.sin(fp) + (forePitch > 1e-6 ? 0.073 * s * (1 - Math.cos(forePitch)) : 0);
      const up = figure.dims.ankle * Math.cos(fp) + pivot * Math.sin(fp) + (forePitch > 1e-6 ? 0.073 * s * Math.sin(forePitch) : 0);
      const fx = Math.sin(ft.yaw ?? r.yaw), fz = Math.cos(ft.yaw ?? r.yaw);
      targetA = stageToLocal(r, [ft.pos[0] + fx * along, ft.pos[1] + up, ft.pos[2] + fz * along]);
    }
    const rawDist = Math.hypot(targetA[0] - leg.hip[0], targetA[1] - leg.hip[1], targetA[2] - leg.hip[2]);
    if (rawDist > figure.dims.legReach * 0.985) return -1;
    const cT = capsuleClearanceAgainst(...leg.hip, ...leg.knee, thighR, solids).clearance;
    const cS = capsuleClearanceAgainst(...leg.knee, ...leg.ankle, shinR, solids).clearance;
    return Math.min(cT, cS);
  };

  for (let i = 0; i < 2; i++) {
    let bestC = evalSingleLeg(i);
    if (bestC >= targetC) continue;
    const ft = pose.feet[i];
    if (ft.anklePos) {
      const origA = stageToLocal(r, ft.anklePos);
      const origHipY = pose.hips.dy;
      let bestA = origA.slice();
      let bestHipY = origHipY;
      const lifts = allowLift ? [0, 0.014 * s, 0.028 * s, Math.min(maxLift * s, 0.042 * s)] : [0];
      outerAnk:
      for (const hl of lifts) {
        pose.hips.dy = origHipY + hl;
        for (const dy of [0, 0.015 * s, 0.03 * s, 0.05 * s, 0.08 * s]) {
          for (const dz of [0, 0.02 * s, 0.04 * s, 0.07 * s, -0.02 * s]) {
            const cand = [origA[0], origA[1] + dy + hl, origA[2] + dz];
            ft.anklePos = atPlace(r, cand[0], cand[1], cand[2]);
            ft.pos = atPlace(r, cand[0], Math.max(0.02 * s, cand[1] - figure.dims.ankle), cand[2]);
            const c = evalSingleLeg(i);
            if (c > bestC + 0.0005) {
              bestC = c;
              bestA = cand;
              bestHipY = origHipY + hl;
            }
            if (bestC >= targetC) break outerAnk;
          }
        }
      }
      pose.hips.dy = bestHipY;
      ft.anklePos = atPlace(r, bestA[0], bestA[1], bestA[2]);
      ft.pos = atPlace(r, bestA[0], Math.max(0.02 * s, bestA[1] - figure.dims.ankle), bestA[2]);
    } else {
      const origLoc = stageToLocal(r, ft.pos);
      const origPitch = ft.pitch || 0;
      const origHipY = pose.hips.dy;
      let best = { c: bestC, loc: origLoc.slice(), pitch: origPitch, hipY: origHipY };
      const lifts = allowLift ? [0, 0.010 * s, 0.020 * s, 0.032 * s, Math.min(maxLift * s, 0.048 * s)] : [0];
      const pitches = [origPitch, Math.min(0.75, origPitch + 0.20), Math.min(0.88, origPitch + 0.45), 0];
      const dzs = [0, 0.02 * s, 0.04 * s, 0.07 * s, 0.11 * s, -0.02 * s, -0.05 * s, -0.08 * s, -0.11 * s];
      outerFix:
      for (const hl of lifts) {
        pose.hips.dy = origHipY + hl;
        for (const fp of pitches) {
          ft.pitch = fp;
          ft.toeBend = fp;
          for (const dz of dzs) {
            ft.pos = atPlace(r, origLoc[0], origLoc[1], origLoc[2] + dz);
            const c = evalSingleLeg(i);
            if (c > best.c + 0.0005) {
              best = { c, loc: [origLoc[0], origLoc[1], origLoc[2] + dz], pitch: fp, hipY: origHipY + hl };
            }
            if (best.c >= targetC) break outerFix;
          }
        }
      }
      pose.hips.dy = best.hipY;
      ft.pitch = best.pitch;
      ft.toeBend = best.pitch;
      ft.pos = atPlace(r, best.loc[0], best.loc[1], best.loc[2]);
    }
  }
}

/**
 * Blend two seated poses while smoothly fading `hand.floor` and stepping any relocating foot in a
 * staggered non-sliding arc (0.000 mm skate while planted; zero elbow pop on frame 1).
 */
function blendSeatedStep(figure, poseA, poseB, u, { lift = 0.032, stepLead = 0 } = {}) {
  const q = minJerk(clamp(u, 0, 1));
  const out = blendPoseSmooth(figure, poseA, poseB, q);
  const s = figure.dims.scale;
  const stepWindows = stepLead === 0 ? [[0.06, 0.48], [0.24, 0.68]] : [[0.24, 0.68], [0.06, 0.48]];

  for (let i = 0; i < 2; i++) {
    const fa = poseA.feet[i];
    const fb = poseB.feet[i];
    const dist = Math.hypot(fb.pos[0] - fa.pos[0], fb.pos[1] - fa.pos[1], fb.pos[2] - fa.pos[2]);
    const dyaw = Math.abs(wrapAngle((fb.yaw || 0) - (fa.yaw || 0)));
    const dpitch = Math.abs((fb.pitch || 0) - (fa.pitch || 0));
    if (dist < 0.002 && dyaw < 0.02 && dpitch < 0.01 && !fa.anklePos && !fb.anklePos) {
      out.feet[i] = { ...fa, pos: fa.pos.slice() };
      continue;
    }
    if (fa.anklePos || fb.anklePos || !fa.planted || !fb.planted) {
      const arc = Math.sin(pi * q) * lift * s;
      if (fa.anklePos || fb.anklePos) {
        const aA = fa.anklePos || [fa.pos[0], fa.pos[1] + figure.dims.ankle, fa.pos[2]];
        const aB = fb.anklePos || [fb.pos[0], fb.pos[1] + figure.dims.ankle, fb.pos[2]];
        out.feet[i] = {
          pos: [lerp(fa.pos[0], fb.pos[0], q), lerp(fa.pos[1], fb.pos[1], q) + arc, lerp(fa.pos[2], fb.pos[2], q)],
          yaw: lerpAngle(fa.yaw || 0, fb.yaw || 0, q),
          pitch: lerp(fa.pitch || 0, fb.pitch || 0, q),
          toeBend: lerp(fa.toeBend || 0, fb.toeBend || 0, q),
          planted: q <= 1e-6 ? Boolean(fa.planted) : q >= 1 - 1e-6 ? Boolean(fb.planted) : false,
          rocker: 0,
          anklePos: q <= 1e-6 ? (fa.anklePos ? fa.anklePos.slice() : null)
            : q >= 1 - 1e-6 ? (fb.anklePos ? fb.anklePos.slice() : null)
              : [lerp(aA[0], aB[0], q), lerp(aA[1], aB[1], q) + arc, lerp(aA[2], aB[2], q)],
        };
      } else {
        out.feet[i] = {
          pos: [lerp(fa.pos[0], fb.pos[0], q), lerp(fa.pos[1], fb.pos[1], q) + arc, lerp(fa.pos[2], fb.pos[2], q)],
          yaw: lerpAngle(fa.yaw || 0, fb.yaw || 0, q),
          pitch: lerp(fa.pitch || 0, fb.pitch || 0, q),
          toeBend: lerp(fa.toeBend || 0, fb.toeBend || 0, q),
          planted: q <= 1e-6 ? Boolean(fa.planted) : q >= 1 - 1e-6 ? Boolean(fb.planted) : false,
          rocker: 0,
          anklePos: null,
        };
      }
      continue;
    }

    const [w0, w1] = stepWindows[i];
    if (u <= w0) {
      out.feet[i] = { ...fa, pos: fa.pos.slice(), planted: true, anklePos: null };
    } else if (u >= w1) {
      out.feet[i] = { ...fb, pos: fb.pos.slice(), planted: true, anklePos: null };
    } else {
      const su = (u - w0) / (w1 - w0);
      const sq = minJerk(su);
      const arc = Math.sin(pi * su) * lift * s;
      out.feet[i] = {
        pos: [lerp(fa.pos[0], fb.pos[0], sq), lerp(fa.pos[1], fb.pos[1], sq) + arc, lerp(fa.pos[2], fb.pos[2], sq)],
        yaw: lerpAngle(fa.yaw || 0, fb.yaw || 0, sq),
        pitch: lerp(fa.pitch || 0, fb.pitch || 0, sq),
        toeBend: lerp(fa.toeBend || 0, fb.toeBend || 0, sq),
        planted: false,
        rocker: 0,
        anklePos: null,
      };
    }
  }
  return out;
}

// ── 2. Settling Back & Sit-and-Settle ────────────────────────────────────────

/**
 * Slides a seated figure back from the front-edge sitting posture into the backrest at the seat's
 * real back angle (`direction = 'back'`), or scoots forward again ready to stand
 * (`direction = 'forward'`). Pure function of `u in [0, 1]`.
 */
export function poseSettleBack(figure, {
  piece = null,
  seat = null,
  placeIndex = 0,
  u = 1,
  direction = 'back',
  armRest = 'both',
  footForward = null,
  context = null,
} = {}) {
  if (direction !== 'back' && direction !== 'forward') {
    throw new RangeError(`poseSettleBack: expected direction 'back' or 'forward' (got "${direction}")`);
  }
  const ctx = context || (piece ? seatContextOf(figure, piece, { placeIndex }) : null);
  if (!ctx) throw new TypeError('poseSettleBack: expected `piece` or `context`');
  const front = buildFrontEdgeSpec(figure, ctx, { footForward });
  const frontPose = front.pose;
  const settledPose = buildSettledPose(figure, ctx, { armRest, footForward });

  const progress = direction === 'forward' ? 1 - clamp(u, 0, 1) : clamp(u, 0, 1);
  if (progress <= 0) return frontPose;
  if (progress >= 1) return settledPose;

  const out = blendSeatedStep(figure, frontPose, settledPose, progress, { lift: 0.028 });
  const uLean = minJerk(clamp((progress - 0.12) / 0.88, 0, 1));
  out.hips.pitch = lerp(frontPose.hips.pitch || 0, settledPose.hips.pitch || 0, uLean);
  out.spine.pitch = lerp(frontPose.spine.pitch || 0, settledPose.spine.pitch || 0, uLean);
  out.spineDistribution = makeSpineDist(out.spine.pitch, out.spine.yaw || 0, out.spine.roll || 0);
  out.head.pitch = lerp(frontPose.head.pitch || 0, settledPose.head.pitch || 0, uLean);
  return out;
}

export function applySettleBack(figure, opts) {
  return figure.applyPose(poseSettleBack(figure, opts));
}

/**
 * Full continuous stand-to-sit-and-settle sequence (`direction = 'sit'`) or come-forward-and-rise
 * (`direction = 'stand'`). Chains `poseSitStand` onto the cleared front-edge perch and
 * `poseSettleBack` with zero velocity at the seam so `auditMotionEnvelope` sees zero discontinuity.
 */
export function poseSitAndSettle(figure, {
  piece,
  placeIndex = 0,
  u = 1,
  direction = 'sit',
  armRest = 'both',
  footForward = null,
  context = null,
} = {}) {
  if (direction !== 'sit' && direction !== 'stand') {
    throw new RangeError(`poseSitAndSettle: expected direction 'sit' or 'stand' (got "${direction}")`);
  }
  const ctx = context || seatContextOf(figure, piece, { placeIndex });
  const front = buildFrontEdgeSpec(figure, ctx, { footForward });
  const k = clamp(u, 0, 1);
  const split = 0.52;

  const sitStandCleared = (subU, dir) => {
    const p = poseSitStand(figure, { seat: front.seat, u: subU, direction: dir, footForward: front.frontFF });
    // Keep feet at the exact cleared front-edge foot placement (0 mm skate, zero cushion clip!).
    const sitWeight = dir === 'sit' ? minJerk(subU) : 1 - minJerk(subU);
    const midLift = Math.sin(pi * clamp(subU, 0, 1));
    p.hips.dy += 0.016 * figure.dims.scale * midLift * midLift;
    for (let i = 0; i < 2; i++) {
      const ff = front.pose.feet[i];
      p.feet[i] = {
        pos: ff.pos.slice(),
        yaw: ff.yaw,
        pitch: ff.pitch * sitWeight,
        toeBend: ff.toeBend * sitWeight,
        planted: true,
        rocker: 2,
        anklePos: null,
      };
      // Smoothly blend hand position, swivel, roll, hold & quaternion into the cleared front-edge hand (zero frame jump!).
      const fh = front.pose.hands[i];
      const hw = glide(0.25, 1.0, sitWeight);
      p.hands[i].pos = [lerp(p.hands[i].pos[0], fh.pos[0], hw), lerp(p.hands[i].pos[1], fh.pos[1], hw), lerp(p.hands[i].pos[2], fh.pos[2], hw)];
      p.hands[i].swivel = lerp(p.hands[i].swivel, fh.swivel, hw);
      p.hands[i].roll = lerp(p.hands[i].roll || 0, fh.roll || 0, hw);
      p.hands[i].hold = lerp(p.hands[i].hold ?? 0, fh.hold ?? 1, hw);
      p.hands[i].floor = null;
      if (fh.quat) {
        if (p.hands[i].quat) {
          _q0.set(p.hands[i].quat[0], p.hands[i].quat[1], p.hands[i].quat[2], p.hands[i].quat[3]).normalize();
          _q1.set(fh.quat[0], fh.quat[1], fh.quat[2], fh.quat[3]).normalize();
          if (_q0.dot(_q1) < 0) _q1.set(-_q1.x, -_q1.y, -_q1.z, -_q1.w);
          _q0.slerp(_q1, hw);
          p.hands[i].quat = [_q0.x, _q0.y, _q0.z, _q0.w];
        } else {
          p.hands[i].quat = fh.quat.slice();
        }
      }
    }
    return p;
  };

  if (direction === 'sit') {
    if (k <= split) return sitStandCleared(k / split, 'sit');
    return poseSettleBack(figure, { context: ctx, u: (k - split) / (1 - split), direction: 'back', armRest, footForward });
  }
  const riseSplit = 1 - split;
  if (k <= riseSplit) {
    return poseSettleBack(figure, { context: ctx, u: k / riseSplit, direction: 'forward', armRest, footForward });
  }
  return sitStandCleared((k - riseSplit) / (1 - riseSplit), 'stand');
}

export function applySitAndSettle(figure, opts) {
  return figure.applyPose(poseSitAndSettle(figure, opts));
}

// ── 3. Lounging Variants ─────────────────────────────────────────────────────

export const LOUNGE_STYLES = Object.freeze([
  'arm_back',
  'arm_rest',
  'crossed_knee',
  'crossed_ankle',
  'ankle_on_knee',
  'slouched',
  'perched',
]);

/**
 * Lounging seated posture variants with left/right symmetry (`side = 'right' | 'left'`),
 * pure in `u in [0, 1]` from a settled seated base (`u = 0`) into the variant (`u = 1`).
 */
export function poseLounge(figure, {
  piece = null,
  placeIndex = 0,
  style = 'arm_back',
  side = 'right',
  u = 1,
  base = null,
  context = null,
} = {}) {
  if (!LOUNGE_STYLES.includes(style)) {
    throw new RangeError(`poseLounge: unknown style "${style}" (expected ${LOUNGE_STYLES.join(', ')})`);
  }
  const ctx = context || (piece ? seatContextOf(figure, piece, { placeIndex }) : null);
  if (!ctx) throw new TypeError('poseLounge: expected `piece` or `context`');

  const s = figure.dims.scale;
  const r = ctx.root;
  const legFill = 0.94 + 0.06 * figure.build;
  const thighR = 0.076 * legFill * s;
  const sideIdx = SIDE_INDEX(side);
  const otherIdx = 1 - sideIdx;
  const sideSign = SIDE_SIGN(side);
  const k = clamp(u, 0, 1);

  const settled = base ? clonePose(base) : buildSettledPose(figure, ctx, { armRest: 'both' });
  if (k <= 0) return settled;

  const target = clonePose(settled);

  if (style === 'arm_rest') {
    const restMode = side === 'both' ? 'both' : side;
    const withArms = buildSettledPose(figure, ctx, { armRest: restMode });
    if (side !== 'both') {
      withArms.spine.yaw = sideSign * 0.06;
      withArms.spine.roll = -sideSign * 0.03;
      withArms.spineDistribution = makeSpineDist(withArms.spine.pitch, withArms.spine.yaw, withArms.spine.roll);
      withArms.head.yaw = -sideSign * 0.04;
      // Re-clear both arms at the slightly turned torso angle.
      for (let i = 0; i < 2; i++) {
        const sd = i ? 1 : -1;
        const want = (side === 'right' && i === 0) || (side === 'left' && i === 1);
        const rest = want ? ctx.armRests[i] : null;
        if (rest && rest.y <= withArms.hips.dy + 0.34 * s && Math.abs(rest.x - withArms.hips.dx) <= 0.44 * s) {
          placeHandOnSupport(figure, withArms, ctx, i, [rest.x, rest.y, clamp(withArms.hips.dz + 0.28 * s, rest.z - rest.depth * 0.2, rest.z + rest.depth * 0.45)], rest.y, {
            localYaw: -sd * 0.08,
            shape: HAND_PRESETS.rest_flat,
          });
        } else {
          placeHandOnThigh(figure, withArms, i, 0.64, { ctx, shape: HAND_PRESETS.rest_flat });
        }
      }
    }
    return blendSeatedStep(figure, settled, withArms, k, { lift: 0.02 });
  }

  if (style === 'arm_back') {
    // Turn torso subtly away from the draped arm so shoulder aligns naturally along the backrest top
    // while keeping the shoulder-to-wrist vector strictly out of relaxed-IK's antipodal cone!
    const drapeYaw = -sideSign * 0.24;
    target.hips.yaw = -sideSign * 0.08;
    target.hips.roll = -sideSign * 0.035;
    target.spine.yaw = drapeYaw;
    target.spine.roll = -sideSign * 0.05;
    target.spineDistribution = makeSpineDist(target.spine.pitch, target.spine.yaw, target.spine.roll);
    target.head.yaw = -drapeYaw * 0.68;
    target.head.roll = sideSign * 0.035;

    const bt = ctx.backTop || {
      y: ctx.seatY + 0.28 * s,
      z: target.hips.dz - 0.26 * s,
      width: ctx.totalWidth,
    };
    const sh = predictShoulderLocal(figure, target, sideIdx);
    // Drape upper arm & forearm horizontally along the top of the backrest roll (lifted elbow,
    // wrist resting relaxed along the top bolster) rather than letting the elbow sag beneath it.
    const relaxedArm = figure.standingSwivel != null && Math.abs(figure.standingSwivel - (-0.08)) < 0.05;
    const outDist = clamp(0.42 * s, 0.28 * s, figure.dims.armReach * 0.76);
    const handX = sh[0] + sideSign * outDist;
    const handY = Math.max(bt.y + 0.068 * s, sh[1] - 0.12 * s);
    const handZ = Math.max(bt.z + 0.11 * s, sh[2] + 0.01 * s);
    placeHandOnSupport(figure, target, ctx, sideIdx, [handX, handY, handZ], bt.y, {
      handLift: 0.068 * s,
      localYaw: sideSign * 1.15,
      pitch: 0.06,
      swivel: relaxedArm ? 0.38 : 0.15,
      shape: HAND_PRESETS.relaxed,
      maxFrac: 0.88,
    });

    const otherArm = ctx.armRests[otherIdx];
    if (otherArm && otherArm.y <= target.hips.dy + 0.34 * s && Math.abs(otherArm.x - target.hips.dx) <= 0.44 * s) {
      placeHandOnSupport(figure, target, ctx, otherIdx, [otherArm.x, otherArm.y, clamp(target.hips.dz + 0.26 * s, otherArm.z - otherArm.depth * 0.2, otherArm.z + otherArm.depth * 0.45)], otherArm.y, {
        localYaw: sideSign * 0.08,
        shape: HAND_PRESETS.rest_flat,
      });
    } else {
      placeHandOnThigh(figure, target, otherIdx, 0.62, { ctx, shape: HAND_PRESETS.rest_flat });
    }
    ensureLegsClear(figure, target, ctx);
    const out = blendSeatedStep(figure, settled, target, k, { lift: 0.02 });
    if (k > 0 && k < 1) {
      // Gently lean forward while swinging the draped arm up & over the backrest bolster.
      const qk = minJerk(k);
      const arc = Math.sin(pi * qk);
      out.hips.dz += 0.065 * s * arc;
      out.spine.pitch += 0.22 * arc;
      out.spineDistribution = makeSpineDist(out.spine.pitch, out.spine.yaw, out.spine.roll);
      const hA = stageToLocal(r, settled.hands[sideIdx].pos);
      const hB = stageToLocal(r, target.hands[sideIdx].pos);
      const arcH = clampHandTarget(figure, out, sideIdx, [
        lerp(hA[0], hB[0], qk),
        lerp(hA[1], hB[1], qk) + 0.14 * s * arc,
        lerp(hA[2], hB[2], qk) + 0.18 * s * arc,
      ], 0.92);
      out.hands[sideIdx].pos = atPlace(r, arcH[0], arcH[1], arcH[2]);
    }
    return out;
  }

  if (style === 'slouched') {
    const slouched = buildSettledPose(figure, ctx, { armRest: 'both', slouch: 1 });
    for (let i = 0; i < 2; i++) {
      const sd = i ? 1 : -1;
      slouched.feet[i].yaw = r.yaw + sd * 0.16;
    }
    slouched.head.pitch = clamp(-(slouched.hips.pitch + slouched.spine.pitch) * 0.94, -0.35, 0.62);
    ensureLegsClear(figure, slouched, ctx);
    const out = blendSeatedStep(figure, settled, slouched, k, { lift: 0.026 });
    if (k > 0 && k < 1) out.hips.dy += 0.026 * s * Math.pow(Math.sin(pi * k), 0.55);
    return out;
  }

  if (style === 'perched') {
    const hipYBase = ctx.seatY + figure.dims.seatDrop;
    const perchDz = clamp(ctx.frontAhead - 0.22 * s, -0.02 * s, 0.08 * s);
    // Keep elbows/shoulders away from a close side arm roll when perched at an end place.
    const armMargin = 0.26 * s;
    let perchDx = settled.hips.dx;
    if (Number.isFinite(ctx.clearRightX) && perchDx - armMargin < ctx.clearRightX) {
      perchDx = Math.min(0.10 * s, ctx.clearRightX + armMargin);
    }
    if (Number.isFinite(ctx.clearLeftX) && perchDx + armMargin > ctx.clearLeftX) {
      perchDx = Math.max(-0.10 * s, ctx.clearLeftX - armMargin);
    }

    const footSol = solveClearedFloorFeet(figure, ctx, perchDx, perchDz, hipYBase, {
      stanceWidth: 0.145 * s,
      yawSpread: 0.12,
    });
    target.hips.dx = perchDx;
    target.hips.dy = hipYBase + footSol.hipLift;
    target.hips.dz = perchDz;
    target.hips.pitch = 0.15;
    target.hips.yaw = 0;
    target.hips.roll = 0;
    target.spine.pitch = 0.42;
    target.spine.yaw = 0;
    target.spine.roll = 0;
    target.spineDistribution = makeSpineDist(target.spine.pitch, 0, 0);
    target.head.pitch = -0.40;
    target.head.yaw = 0;
    target.head.roll = 0;

    for (let i = 0; i < 2; i++) {
      const sd = i ? 1 : -1;
      target.feet[i] = {
        pos: atPlace(r, perchDx + sd * footSol.stanceWidth, 0, footSol.footZ),
        yaw: r.yaw + sd * footSol.yawSpread,
        pitch: footSol.pitch,
        toeBend: footSol.toeBend,
        planted: true,
        rocker: 2,
        anklePos: null,
      };
    }

    const kneeR = predictLegLocal(figure, target, 0).knee;
    const kneeL = predictLegLocal(figure, target, 1).knee;
    const avgKneeY = (kneeR[1] + kneeL[1]) * 0.5;
    const avgKneeZ = (kneeR[2] + kneeL[2]) * 0.5;
    const thighTopY = avgKneeY + 0.074 * legFill * s;
    const forearmR = 0.044 * legFill * s;
    const shR = predictShoulderLocal(figure, target, 0);
    const elbowFloorY = Math.min(shR[1] - 0.06 * s, thighTopY + forearmR + 0.014 * s);

    for (let i = 0; i < 2; i++) {
      const sd = i ? 1 : -1;
      placeHandClear(figure, target, ctx, i, [
        perchDx + sd * 0.045 * s,
        Math.max(thighTopY + 0.04 * s, elbowFloorY - 0.015 * s),
        avgKneeZ + 0.17 * s,
      ], {
        floorLocal: null,
        swivel: 0.10,
        pitch: 0.14,
        localYaw: -sd * 0.42,
        roll: sd * 0.30,
        shape: HAND_PRESETS.relaxed,
        maxFrac: 0.90,
      });
    }
    const out = blendSeatedStep(figure, settled, target, k, { lift: 0.026 });
    if (k > 0 && k < 1) out.hips.dy += 0.018 * s * Math.sin(pi * k);
    return out;
  }

  if (style === 'crossed_ankle') {
    const hipY = target.hips.dy;
    const hipZ = target.hips.dz;
    const hipDx = target.hips.dx;
    const baseFt = settled.feet[otherIdx];

    if (baseFt.anklePos) {
      // Short sitter whose feet gently float over a deep cushion: cross ankles in the air cleanly!
      const bAnk = stageToLocal(r, baseFt.anklePos);
      const baseAnkLocal = [hipDx - sideSign * 0.028 * s, bAnk[1], bAnk[2]];
      target.feet[otherIdx] = {
        pos: atPlace(r, baseAnkLocal[0], Math.max(0.02 * s, baseAnkLocal[1] - figure.dims.ankle), baseAnkLocal[2]),
        yaw: r.yaw - sideSign * 0.10,
        pitch: 0.24,
        toeBend: 0,
        planted: false,
        rocker: 0,
        anklePos: atPlace(r, baseAnkLocal[0], baseAnkLocal[1], baseAnkLocal[2]),
      };
      const topAnkLocal = [hipDx - sideSign * 0.032 * s, baseAnkLocal[1] + 0.04 * s, baseAnkLocal[2] + 0.08 * s];
      target.feet[sideIdx] = {
        pos: atPlace(r, topAnkLocal[0], Math.max(0.04 * s, topAnkLocal[1] - figure.dims.ankle), topAnkLocal[2]),
        yaw: r.yaw - sideSign * 0.30,
        pitch: 0.32,
        toeBend: 0,
        planted: false,
        rocker: 0,
        anklePos: atPlace(r, topAnkLocal[0], topAnkLocal[1], topAnkLocal[2]),
      };
    } else {
      const settledFootZ = stageToLocal(r, baseFt.pos)[2];
      const footSol = solveClearedFloorFeet(figure, ctx, hipDx, hipZ, ctx.seatY + figure.dims.seatDrop, {
        extraForward: 0.04 * s,
        stanceWidth: 0.045 * s,
      });
      target.hips.dy = ctx.seatY + figure.dims.seatDrop + footSol.hipLift;
      const baseZ = Math.max(settledFootZ, footSol.footZ);

      target.feet[otherIdx] = {
        pos: atPlace(r, hipDx - sideSign * 0.028 * s, 0, baseZ),
        yaw: r.yaw - sideSign * 0.10,
        pitch: footSol.pitch,
        toeBend: footSol.toeBend,
        planted: true,
        rocker: 2,
        anklePos: null,
      };
      const topAnkleY = Math.max(0.165 * s, (footSol.pitch > 0 ? 0.21 * s : 0.165 * s));
      const maxTopZ = hipZ + 0.955 * Math.sqrt(Math.max(0.01, figure.dims.legReach ** 2 - (target.hips.dy - topAnkleY) ** 2));
      const topAnkleZ = Math.min(baseZ + 0.085 * s, maxTopZ);
      const topAnkleLocal = [hipDx - sideSign * 0.032 * s, topAnkleY, topAnkleZ];
      target.feet[sideIdx] = {
        pos: atPlace(r, topAnkleLocal[0], 0.06 * s, topAnkleLocal[2]),
        yaw: r.yaw - sideSign * 0.30,
        pitch: 0.32,
        toeBend: 0,
        planted: false,
        rocker: 0,
        anklePos: atPlace(r, topAnkleLocal[0], topAnkleLocal[1], topAnkleLocal[2]),
      };
    }
    ensureLegsClear(figure, target, ctx);
    const clearedTopAnkle = stageToLocal(r, target.feet[sideIdx].anklePos);

    const out = blendSeatedStep(figure, settled, target, k, { lift: 0.032, stepLead: otherIdx });
    if (k > 0 && k < 1) {
      const q = minJerk(k);
      const startA = stageToLocal(r, settled.feet[sideIdx].anklePos || [
        settled.feet[sideIdx].pos[0],
        settled.feet[sideIdx].pos[1] + figure.dims.ankle,
        settled.feet[sideIdx].pos[2],
      ]);
      const arc = Math.sin(pi * k);
      const ax = lerp(startA[0], clearedTopAnkle[0], q) + sideSign * 0.04 * s * arc;
      const ay = lerp(startA[1], clearedTopAnkle[1], q) + 0.10 * s * arc;
      const az = lerp(startA[2], clearedTopAnkle[2], q) + 0.06 * s * arc;
      out.feet[sideIdx].anklePos = atPlace(r, ax, ay, az);
      out.feet[sideIdx].pos = atPlace(r, ax, Math.max(0.02 * s, ay - figure.dims.ankle), az);
      out.feet[sideIdx].planted = false;
    }
    return out;
  }

  if (style === 'crossed_knee') {
    const hipY = target.hips.dy;
    const hipZ = target.hips.dz;
    const hipDx = target.hips.dx;
    const baseFt = settled.feet[otherIdx];
    if (baseFt.anklePos) {
      const bAnk = stageToLocal(r, baseFt.anklePos);
      target.feet[otherIdx] = {
        pos: atPlace(r, hipDx - sideSign * 0.032 * s, Math.max(0.02 * s, bAnk[1] - figure.dims.ankle), bAnk[2]),
        yaw: r.yaw - sideSign * 0.05,
        pitch: 0.24,
        toeBend: 0,
        planted: false,
        rocker: 0,
        anklePos: atPlace(r, hipDx - sideSign * 0.032 * s, bAnk[1], bAnk[2]),
      };
    } else {
      const settledFootZ = stageToLocal(r, baseFt.pos)[2];
      target.feet[otherIdx] = {
        pos: atPlace(r, hipDx - sideSign * 0.032 * s, 0, settledFootZ),
        yaw: r.yaw - sideSign * 0.05,
        pitch: baseFt.pitch || 0,
        toeBend: baseFt.toeBend || 0,
        planted: true,
        rocker: 2,
        anklePos: null,
      };
    }

    const baseLeg = predictLegLocal(figure, target, otherIdx);
    const crossAnkleZ = Math.max(ctx.frontAhead + 0.155 * s, baseLeg.knee[2] + 0.06 * s);
    const crossAnkleY = Math.max(baseFt.anklePos ? stageToLocal(r, baseFt.anklePos)[1] + 0.03 * s : 0.20 * s, baseLeg.knee[1] - 0.22 * s);
    const crossAnkleX = hipDx - sideSign * 0.165 * s;
    const topHipX = hipDx + sideSign * RIG.hipX * s;
    const dx = crossAnkleX - topHipX;
    const dy = crossAnkleY - hipY;
    const dz = crossAnkleZ - hipZ;
    const rawD = Math.hypot(dx, dy, dz);
    const maxD = figure.dims.legReach * 0.92;
    const kLim = rawD > maxD ? maxD / rawD : 1;
    const finalAnkle = [topHipX + dx * kLim, hipY + dy * kLim, hipZ + dz * kLim];

    target.feet[sideIdx] = {
      pos: atPlace(r, finalAnkle[0], Math.max(0.04 * s, finalAnkle[1] - figure.dims.ankle), finalAnkle[2]),
      yaw: r.yaw - sideSign * 0.34,
      pitch: 0.38,
      toeBend: 0,
      planted: false,
      rocker: 0,
      anklePos: atPlace(r, finalAnkle[0], finalAnkle[1], finalAnkle[2]),
    };

    target.hips.roll = -sideSign * 0.03;
    target.spine.roll = sideSign * 0.025;
    target.spineDistribution = makeSpineDist(target.spine.pitch, target.spine.yaw, target.spine.roll);
    ensureLegsClear(figure, target, ctx);
    const clearedFinalAnkle = stageToLocal(r, target.feet[sideIdx].anklePos);
    if (!ctx.armRests[sideIdx]) {
      placeHandOnThigh(figure, target, sideIdx, 0.66, { ctx, shape: HAND_PRESETS.rest_flat });
    }

    const out = blendSeatedStep(figure, settled, target, k, { lift: 0.03, stepLead: otherIdx });
    if (k > 0 && k < 1) {
      const q = minJerk(k);
      const startA = stageToLocal(r, settled.feet[sideIdx].anklePos || [
        settled.feet[sideIdx].pos[0],
        settled.feet[sideIdx].pos[1] + figure.dims.ankle,
        settled.feet[sideIdx].pos[2],
      ]);
      const liftArc = Math.sin(pi * k);
      const ax = lerp(startA[0], clearedFinalAnkle[0], glide(0.28, 1.0, q));
      const ay = lerp(startA[1], clearedFinalAnkle[1], q) + 0.15 * s * liftArc;
      const az = lerp(startA[2], clearedFinalAnkle[2], q) + 0.07 * s * liftArc;
      out.feet[sideIdx].anklePos = atPlace(r, ax, ay, az);
      out.feet[sideIdx].pos = atPlace(r, ax, Math.max(0.02 * s, ay - figure.dims.ankle), az);
      out.feet[sideIdx].planted = false;
    }
    return out;
  }

  // style === 'ankle_on_knee' (figure-4 sit)
  {
    const kneeNeed = 0.31 * s + thighR;
    let hipDx = target.hips.dx;
    if (sideSign < 0 && Number.isFinite(ctx.clearRightX) && hipDx - kneeNeed < ctx.clearRightX) {
      hipDx = Math.min(hipDx + 0.16 * s, ctx.clearRightX + kneeNeed);
    } else if (sideSign > 0 && Number.isFinite(ctx.clearLeftX) && hipDx + kneeNeed > ctx.clearLeftX) {
      hipDx = Math.max(hipDx - 0.16 * s, ctx.clearLeftX - kneeNeed);
    }
    target.hips.dx = hipDx;

    const baseFt = settled.feet[otherIdx];
    if (baseFt.anklePos) {
      const bAnk = stageToLocal(r, baseFt.anklePos);
      target.feet[otherIdx] = {
        pos: atPlace(r, hipDx - sideSign * 0.10 * s, Math.max(0.02 * s, bAnk[1] - figure.dims.ankle), bAnk[2]),
        yaw: r.yaw - sideSign * 0.08,
        pitch: 0.24,
        toeBend: 0,
        planted: false,
        rocker: 0,
        anklePos: atPlace(r, hipDx - sideSign * 0.10 * s, bAnk[1], bAnk[2]),
      };
    } else {
      const settledFootZ = stageToLocal(r, baseFt.pos)[2];
      target.feet[otherIdx] = {
        pos: atPlace(r, hipDx - sideSign * 0.10 * s, 0, settledFootZ),
        yaw: r.yaw - sideSign * 0.08,
        pitch: baseFt.pitch || 0,
        toeBend: baseFt.toeBend || 0,
        planted: true,
        rocker: 2,
        anklePos: null,
      };
    }

    const baseLeg = predictLegLocal(figure, target, otherIdx);
    const armLimit = sideSign < 0
      ? (Number.isFinite(ctx.clearRightX) ? hipDx - ctx.clearRightX : 0.6)
      : (Number.isFinite(ctx.clearLeftX) ? ctx.clearLeftX - hipDx : 0.6);
    const tightSide = armLimit < 0.38 * s;

    const restAnkle = [
      baseLeg.knee[0] + sideSign * (tightSide ? 0.02 * s : 0.0),
      Math.max(ctx.frontTopY + thighR + 0.06 * s, baseLeg.knee[1] + 0.118 * legFill * s),
      Math.max(ctx.frontAhead + 0.02 * s, baseLeg.knee[2] - 0.04 * s),
    ];
    let fig4Yaw = r.yaw + sideSign * (tightSide ? -0.18 : 0.14);
    for (const dyaw of [0.14, 0.04, -0.06, -0.18, -0.32]) {
      target.feet[sideIdx] = {
        pos: atPlace(r, restAnkle[0], Math.max(0.05 * s, restAnkle[1] - figure.dims.ankle), restAnkle[2]),
        yaw: r.yaw + sideSign * dyaw,
        pitch: -0.18,
        toeBend: 0,
        planted: false,
        rocker: 0,
        anklePos: atPlace(r, restAnkle[0], restAnkle[1], restAnkle[2]),
      };
      const legCheck = predictLegLocal(figure, target, sideIdx);
      const cT = capsuleClearanceAgainst(...legCheck.hip, ...legCheck.knee, thighR, ctx.solids).clearance;
      if (cT >= 0.005 * s) {
        fig4Yaw = r.yaw + sideSign * dyaw;
        break;
      }
    }
    target.feet[sideIdx].yaw = fig4Yaw;
    ensureLegsClear(figure, target, ctx, { maxLift: 0.036 });
    const clearedRestAnkle = stageToLocal(r, target.feet[sideIdx].anklePos);

    const fig4Leg = predictLegLocal(figure, target, sideIdx);
    if (!ctx.armRests[sideIdx]) {
      placeHandClear(figure, target, ctx, sideIdx, [
        fig4Leg.knee[0] - sideSign * 0.03 * s,
        fig4Leg.knee[1] + 0.088 * legFill * s,
        fig4Leg.knee[2],
      ], {
        floorLocal: null,
        pitch: 0.10,
        localYaw: -sideSign * 0.25,
        shape: HAND_PRESETS.rest_flat,
      });
    }
    if (!ctx.armRests[otherIdx]) {
      placeHandClear(figure, target, ctx, otherIdx, [
        clearedRestAnkle[0],
        clearedRestAnkle[1] + 0.072 * s,
        clearedRestAnkle[2] + 0.01 * s,
      ], {
        floorLocal: null,
        pitch: 0.08,
        localYaw: sideSign * 0.32,
        shape: HAND_PRESETS.relaxed,
      });
    }

    const out = blendSeatedStep(figure, settled, target, k, { lift: 0.03, stepLead: otherIdx });
    if (k > 0 && k < 1) {
      const q = minJerk(k);
      const startA = stageToLocal(r, settled.feet[sideIdx].anklePos || [
        settled.feet[sideIdx].pos[0],
        settled.feet[sideIdx].pos[1] + figure.dims.ankle,
        settled.feet[sideIdx].pos[2],
      ]);
      const arc = Math.sin(pi * k);
      out.hips.dy += 0.030 * s * arc;
      const ax = lerp(startA[0], clearedRestAnkle[0], glide(0.24, 1.0, q));
      // Keep ankle strictly below `out.hips.dy - 0.045*s` so the knee never flips downward into the cushion!
      const ay = Math.min(out.hips.dy - 0.045 * s, lerp(startA[1], clearedRestAnkle[1], q) + 0.07 * s * arc);
      const az = lerp(startA[2], clearedRestAnkle[2], q) + 0.12 * s * arc;
      out.feet[sideIdx].anklePos = atPlace(r, ax, ay, az);
      out.feet[sideIdx].pos = atPlace(r, ax, Math.max(0.02 * s, ay - figure.dims.ankle), az);
      out.feet[sideIdx].planted = false;
    }
    return out;
  }
}

export function applyLounge(figure, opts) {
  return figure.applyPose(poseLounge(figure, opts));
}

// ── 4. Reclining on a Chaise or Daybed ───────────────────────────────────────

/**
 * Mount (`phase = 'mount'`), recline with legs up (`phase = 'reclined'`), or dismount
 * (`phase = 'dismount'`) on a chaise longue, tubular reclining chaise, or daybed.
 * Enters at the open side section, sits down cleanly, lifts both legs strictly above the pad
 * before swinging them over the rim, and settles onto the chaise contour with zero penetration.
 */
export function poseChaiseRecline(figure, {
  piece,
  u = 1,
  phase = 'mount',
  side = 'right',
  reclineAngle = null,
  context = null,
} = {}) {
  if (!['mount', 'dismount', 'reclined'].includes(phase)) {
    throw new RangeError(`poseChaiseRecline: expected phase 'mount', 'dismount' or 'reclined' (got "${phase}")`);
  }
  if (reclineAngle != null && piece?.userData?.api?.setRecline) {
    piece.userData.api.setRecline(reclineAngle);
    piece.updateWorldMatrix(true, true);
  }
  const useReclineAnchor = Boolean(piece?.userData?.anchors?.recline);
  const ctx = context || seatContextOf(figure, piece, { recline: useReclineAnchor });
  const d = figure.dims;
  const s = d.scale;
  const legFill = 0.94 + 0.06 * figure.build;
  const thighR = 0.076 * legFill * s;
  const shinR = 0.062 * legFill * s;
  const r = ctx.root;

  // Approach side: -X in lengthwise frame = +Z (front) of piece; +X = -Z (back) of piece.
  const appSign = side === 'left' ? 1 : -1;
  const sideYaw = r.yaw + appSign * (pi / 2);

  const hipPadY = ctx.padTopYAt(0);
  let maxLegPadY = hipPadY;
  for (let z = 0.04; z <= 1.10; z += 0.06) {
    maxLegPadY = Math.max(maxLegPadY, ctx.padTopYAt(z));
  }
  const footPadY = ctx.padTopYAt(0.70 * s);
  const kneePadY = ctx.padTopYAt(0.38 * s);
  const isContoured = kneePadY > hipPadY + 0.06;

  // Find the open side entry Z strictly ahead of any high side wrap/arm wing/bolster on `appSign`,
  // plus the maximum chaise cushion Z and outer side edge X.
  let blockedSideMaxZ = -Infinity;
  let outerEdgeX = ctx.seatWidth * 0.5;
  let maxCushionZ = 0.90;
  for (const sol of ctx.solids) {
    if (sol.maxY > hipPadY - 0.12 && sol.maxZ > maxCushionZ && !/leg|foot|base/i.test(sol.name)) {
      maxCushionZ = sol.maxZ;
    }
    const onSide = appSign < 0 ? sol.minX < -0.15 : sol.maxX > 0.15;
    if (onSide && sol.maxY > hipPadY - 0.10) {
      const ext = appSign < 0 ? -sol.minX : sol.maxX;
      if (ext > outerEdgeX) outerEdgeX = ext;
    }
    // Any high wrap, crest, or head bolster extending above seat surface + 6 cm blocks sitting sideways there.
    if (sol.maxY > hipPadY + 0.06 && sol.maxZ > blockedSideMaxZ && sol.maxZ < 0.70 && !/mattress|cushion|pad|tube/i.test(sol.name)) {
      blockedSideMaxZ = sol.maxZ;
    }
  }
  const entryZ = Number.isFinite(blockedSideMaxZ)
    ? clamp(blockedSideMaxZ + 0.30 * s, 0.28 * s, Math.max(0.45 * s, maxCushionZ - 0.24 * s))
    : (isContoured ? 0.12 * s : 0.28 * s);
  let localEntryMaxY = ctx.padTopYAt(entryZ);
  for (const sol of ctx.solids) {
    if (sol.maxZ >= entryZ - 0.18 && sol.minZ <= entryZ + 0.18 && sol.maxY > localEntryMaxY) {
      localEntryMaxY = sol.maxY;
    }
  }
  const entryPadY = Math.max(localEntryMaxY, isContoured ? maxLegPadY : hipPadY);
  // Sit right on the outer rim clear of tubular side frames (`tube_chaise` side tube sits at `0.275`).
  const sitEdgeX = appSign * (outerEdgeX + (isContoured ? 0.11 * s : -0.02 * s));
  const sideSeatPos = atPlace(r, sitEdgeX, 0, entryZ);
  const sideSeatSpec = { x: sideSeatPos[0], y: r.y + entryPadY, z: sideSeatPos[2], yaw: sideYaw, floorY: r.y };
  const sideFF = 0.36 * s;

  const poseStand = poseSitStand(figure, { seat: sideSeatSpec, u: 0, direction: 'sit', footForward: sideFF });
  const poseEdgeSit = poseSitStand(figure, { seat: sideSeatSpec, u: 1, direction: 'sit', footForward: sideFF });
  const edgeHipLift = Math.max(0.018 * s, (entryPadY + thighR + 0.024 * s) - (entryPadY + d.seatDrop));
  poseEdgeSit.hips.dy += edgeHipLift;

  // ── Final reclined pose (K3) along the chaise contour ──
  const reclined = figure.restPose(r, { posture: 'seated', seatHeight: hipPadY, footForward: 0.72 * s });
  // On deeply contoured S-cradles (LC4 `tube_chaise`), recline smoothly along the cradle slope
  // and reach the heels down onto the lower foot-end slope past the knee hump so hips settle low
  // in the leather bowl while knees still arch cleanly upward over the hump.
  const targetBackPitch = isContoured
    ? clamp(ctx.backPitch > 0.25 ? ctx.backPitch : 0.78, 0.72, 0.84)
    : clamp(ctx.backPitch > 0.15 ? ctx.backPitch : 0.48, 0.26, 0.60);
  const footSlopeZ = isContoured ? Math.min(maxCushionZ - 0.04, 0.84) : 0;
  const minContouredHipZ = isContoured ? clamp(footSlopeZ - d.legReach * 0.93, 0.0, 0.14) : -0.22 * s;
  let recHipDz = isContoured ? Math.max(0.05 * s, minContouredHipZ) : 0.08 * s;
  let recHipDy = Math.max(hipPadY + d.seatDrop + 0.018 * s, hipPadY + thighR + 0.020 * s);
  const recHipPitch = -clamp(targetBackPitch * 0.42, 0.12, 0.36);
  const recSpinePitch = -(targetBackPitch + recHipPitch);

  reclined.hips.dx = 0;
  reclined.hips.dy = recHipDy;
  reclined.hips.dz = recHipDz;
  reclined.hips.pitch = recHipPitch;
  reclined.spine.pitch = recSpinePitch;
  reclined.spineDistribution = makeSpineDist(recSpinePitch, 0, 0);

  const isBackSolid = (sol) =>
    sol.maxY > hipPadY + 0.04 * s && sol.maxZ < (isContoured ? -0.10 : 0.06);
  for (let iter = 0; iter < 10; iter++) {
    reclined.hips.dz = recHipDz;
    const tc = predictTorsoCapsulesLocal(figure, reclined);
    const cLum = capsuleClearanceAgainst(...tc.lumbarA, ...tc.lumbarB, tc.lumbarR, ctx.solids, isBackSolid).clearance;
    const cThor = capsuleClearanceAgainst(...tc.thoraxA, ...tc.thoraxB, tc.thoraxR, ctx.solids, isBackSolid).clearance;
    const minC = Math.min(cLum, cThor);
    if (!Number.isFinite(minC) || minC > 0.35) break;
    const err = minC - 0.008 * s;
    if (Math.abs(err) < 0.002) break;
    recHipDz = clamp(recHipDz - err * 0.85, minContouredHipZ, 0.25 * s);
  }
  reclined.hips.dz = recHipDz;
  reclined.head.pitch = clamp(-(recHipPitch + recSpinePitch) * (isContoured ? 0.56 : 0.68), -0.25, 0.58);

  // Legs extended cleanly along the chaise pad contour.
  // Because `foot.yaw = r.yaw - sd * 0.078` cancels `leg.side * 0.08`, keeping `hipY >= ankleY + 0.016*s`
  // guarantees a straight, parallel upward knee arch over the pad/hump WITHOUT floating high above the bowl!
  const legSpread = 0.095 * s;
  const maxExt = d.legReach * 0.93;
  let solvedAnkleZ = isContoured
    ? clamp(recHipDz + maxExt * 0.95, footSlopeZ - 0.02, footSlopeZ)
    : recHipDz + maxExt * 0.91;
  const localAnklePadY = isContoured ? ctx.padTopYAt(solvedAnkleZ) : Math.max(footPadY, ctx.padTopYAt(solvedAnkleZ));
  const hipAnkMargin = isContoured ? 0.018 * s : 0.045 * s;
  let solvedAnkleY = Math.max(localAnklePadY + shinR + 0.018 * s, localAnklePadY + (isContoured ? 0.068 : 0.088) * s);
  recHipDy = Math.max(recHipDy, solvedAnkleY + hipAnkMargin);
  const maxRecHipY = Math.max(maxLegPadY + thighR + 0.15 * s, hipPadY + thighR + 0.18 * s);

  for (let pass = 0; pass < 24; pass++) {
    if (recHipDy < solvedAnkleY + hipAnkMargin) recHipDy = Math.min(maxRecHipY, solvedAnkleY + hipAnkMargin);
    reclined.hips.dy = recHipDy;
    for (let i = 0; i < 2; i++) {
      const sd = i ? 1 : -1;
      reclined.feet[i] = {
        pos: atPlace(r, sd * legSpread, localAnklePadY, solvedAnkleZ),
        // Cancel `leg.side * 0.08` knee pole offset in `figures.js` so extended legs rest
        // straight and parallel along the chaise pad instead of splaying sideways!
        yaw: r.yaw - sd * 0.078,
        pitch: -1.18,
        toeBend: 0,
        planted: false,
        rocker: 0,
        anklePos: atPlace(r, sd * legSpread, solvedAnkleY, solvedAnkleZ),
      };
    }
    const legCheck = predictLegLocal(figure, reclined, 0);
    const cT = capsuleClearanceAgainst(...legCheck.hip, ...legCheck.knee, thighR, ctx.solids).clearance;
    const cS = capsuleClearanceAgainst(...legCheck.knee, ...legCheck.ankle, shinR, ctx.solids).clearance;
    // Foot capsule check matching collision_gates.js so tilted foot pads never graze the heel/sole!
    _q0.setFromEuler(_e0.set(-1.18, 0.078, 0, 'YXZ'));
    _v4.set(0, (-RIG.ankleY + 0.026) * s, -0.024 * s).applyQuaternion(_q0);
    _v5.set(0, (-RIG.ankleY + 0.026) * s, (RIG.ball + 0.044) * s).applyQuaternion(_q0);
    const cF = capsuleClearanceAgainst(
      legCheck.ankle[0] + _v4.x, legCheck.ankle[1] + _v4.y, legCheck.ankle[2] + _v4.z,
      legCheck.ankle[0] + _v5.x, legCheck.ankle[1] + _v5.y, legCheck.ankle[2] + _v5.z,
      0.024 * s, ctx.solids,
    ).clearance;
    if (cT >= 0.006 * s && cS >= 0.006 * s && cF >= 0.006 * s) break;
    if (cT < 0.006 * s) {
      const need = 0.009 * s - cT;
      solvedAnkleZ = Math.max(isContoured ? footSlopeZ - 0.04 : recHipDz + 0.42 * s, solvedAnkleZ - need * 0.65);
      recHipDy = Math.min(maxRecHipY, recHipDy + need * 0.55);
    }
    if (cS < 0.006 * s || cF < 0.006 * s) {
      const need = 0.009 * s - Math.min(cS, cF);
      solvedAnkleY += need * 0.65;
      recHipDy = Math.min(maxRecHipY, Math.max(recHipDy, solvedAnkleY + hipAnkMargin));
    }
  }
  // Clamp hip-to-ankle inside legReach while preserving upward knee arch.
  {
    const dz = solvedAnkleZ - recHipDz;
    const dy = solvedAnkleY - recHipDy;
    const dist = Math.hypot(dz, dy);
    if (dist > d.legReach * 0.94) {
      const kScale = (d.legReach * 0.94) / dist;
      solvedAnkleZ = recHipDz + dz * kScale;
      solvedAnkleY = recHipDy + dy * kScale;
      for (let i = 0; i < 2; i++) {
        const sd = i ? 1 : -1;
        reclined.feet[i].anklePos = atPlace(r, sd * legSpread, solvedAnkleY, solvedAnkleZ);
        reclined.feet[i].pos = atPlace(r, sd * legSpread, localAnklePadY, solvedAnkleZ);
      }
    }
  }

  for (let i = 0; i < 2; i++) {
    placeHandOnThigh(figure, reclined, i, 0.56, { ctx, swivel: 0.0, clearance: 0.022, shape: HAND_PRESETS.relaxed });
  }

  if (phase === 'reclined') return reclined;

  const progress = phase === 'dismount' ? 1 - clamp(u, 0, 1) : clamp(u, 0, 1);
  if (progress <= 0) return poseStand;
  if (progress >= 1) return reclined;

  const t1 = 0.34;
  if (progress <= t1) {
    const p1 = progress / t1;
    const sit = poseSitStand(figure, { seat: sideSeatSpec, u: p1, direction: 'sit', footForward: sideFF });
    sit.hips.dy += edgeHipLift * minJerk(p1);
    return sit;
  }

  // K2 (midMount): root sits at `(x=0, z=entryZ)` facing lengthwise (`r.yaw`) with `clearHipY > clearAnkleY + 0.08*s`
  // so knees ALWAYS arch UPWARD strictly above the pad/bolster throughout stages 2 AND 3!
  const t2 = 0.72;
  const midMount = clonePose(reclined);
  const midRootPos = atPlace(r, 0, 0, entryZ);
  const clearAnkleY = maxLegPadY + shinR + 0.12 * s;
  const clearHipY = Math.max(recHipDy + 0.06 * s, clearAnkleY + 0.10 * s, maxLegPadY + thighR + 0.12 * s);
  midMount.root = { x: midRootPos[0], y: r.y, z: midRootPos[2], yaw: r.yaw };
  midMount.hips.dx = 0;
  midMount.hips.dy = clearHipY;
  midMount.hips.dz = 0;
  midMount.hips.pitch = recHipPitch * 0.25;
  midMount.spine.pitch = recSpinePitch * 0.18;
  midMount.spineDistribution = makeSpineDist(midMount.spine.pitch, 0, 0);
  midMount.head.pitch = 0.04;
  const midAnkleZ = entryZ + 0.42 * s;
  for (let i = 0; i < 2; i++) {
    const sd = i ? 1 : -1;
    midMount.feet[i] = {
      pos: atPlace(r, sd * legSpread, maxLegPadY + 0.05 * s, midAnkleZ),
      yaw: r.yaw - sd * 0.078,
      pitch: -0.60,
      toeBend: 0,
      planted: false,
      rocker: 0,
      anklePos: atPlace(r, sd * legSpread, clearAnkleY, midAnkleZ),
    };
    placeHandOnThigh(figure, midMount, i, 0.52, { ctx, swivel: 0.0, clearance: 0.028, shape: HAND_PRESETS.rest_flat });
  }

  if (progress <= t2) {
    const p2 = (progress - t1) / (t2 - t1);
    const uLiftHips = minJerk(clamp(p2 / 0.30, 0, 1));
    const uRoot = minJerk(clamp((p2 - 0.26) / 0.74, 0, 1));
    const uYaw = minJerk(clamp((p2 - 0.22) / 0.78, 0, 1));
    const out = blendPoseSmooth(figure, poseEdgeSit, midMount, uRoot);
    out.root.yaw = lerpAngle(poseEdgeSit.root.yaw, midMount.root.yaw, uYaw);
    out.hips.dy = lerp(poseEdgeSit.hips.dy, clearHipY, uLiftHips);

    const leadIdx = appSign < 0 ? 1 : 0;
    const windows = [
      leadIdx === 0 ? [0.00, 0.56] : [0.08, 0.72],
      leadIdx === 1 ? [0.00, 0.56] : [0.08, 0.72],
    ];
    // Keep peakY STRICTLY below `out.hips.dy - 0.05*s` while strictly above `maxLegPadY + shinR + 0.08*s`
    // so knees NEVER invert downward into the chaise pad!
    for (let i = 0; i < 2; i++) {
      const [w0, w1] = windows[i];
      const fa = poseEdgeSit.feet[i];
      const fb = midMount.feet[i];
      if (p2 <= w0) {
        out.feet[i] = { ...fa, pos: fa.pos.slice(), planted: true, anklePos: null };
      } else if (p2 >= w1) {
        out.feet[i] = { ...fb, pos: fb.pos.slice(), planted: false, anklePos: fb.anklePos.slice() };
      } else {
        const su = (p2 - w0) / (w1 - w0);
        const aStart = stageToLocal(r, [fa.pos[0], fa.pos[1] + d.ankle, fa.pos[2]]);
        const aEnd = stageToLocal(r, fb.anklePos);
        const uUp = minJerk(clamp(su / 0.34, 0, 1));
        const uAcross = minJerk(clamp((su - 0.34) / 0.66, 0, 1));
        const uFwd = minJerk(clamp(su / 0.70, 0, 1));
        const safePeakY = Math.min(out.hips.dy - 0.06 * s, Math.max(aEnd[1] + 0.03 * s, maxLegPadY + shinR + 0.14 * s));
        const ax = lerp(aStart[0], aEnd[0], uAcross);
        const ay = su < 0.34 ? lerp(aStart[1], safePeakY, uUp) : lerp(safePeakY, aEnd[1], minJerk((su - 0.34) / 0.66));
        const az = lerp(aStart[2], aEnd[2], uFwd);
        out.feet[i] = {
          pos: atPlace(r, ax, Math.max(0, ay - d.ankle), az),
          yaw: lerpAngle(fa.yaw, fb.yaw, minJerk(su)),
          pitch: lerp(fa.pitch || 0, fb.pitch || 0, minJerk(su)),
          toeBend: 0,
          planted: false,
          rocker: 0,
          anklePos: atPlace(r, ax, ay, az),
        };
      }
    }
    return out;
  }

  // Stage 3 (`t2 -> 1`): already lengthwise & centered (`|x| < 0.10`), smoothly scoot back onto
  // backrest/bolster while keeping `hips.dy > ankleY + 0.06*s` (upward knee arch!).
  const p3 = (progress - t2) / (1 - t2);
  const q3 = minJerk(p3);
  const out = blendPoseSmooth(figure, midMount, reclined, q3);
  const archBoost = Math.sin(pi * q3) * 0.05 * s;
  out.hips.dy += archBoost;
  for (let i = 0; i < 2; i++) {
    const aA = midMount.feet[i].anklePos;
    const aB = reclined.feet[i].anklePos;
    const ay = Math.min(r.y + out.hips.dy - hipAnkMargin, lerp(aA[1], aB[1], q3) + archBoost * 0.4);
    out.feet[i].anklePos = [lerp(aA[0], aB[0], q3), ay, lerp(aA[2], aB[2], q3)];
    out.feet[i].planted = false;
  }
  return out;
}

export function applyChaiseRecline(figure, opts) {
  return figure.applyPose(poseChaiseRecline(figure, opts));
}

// ── 5. Floor Seating (Cross-Legged & Kneeling) ───────────────────────────────

export const FLOOR_STYLES = Object.freeze(['cross_legged', 'kneeling']);

/**
 * Floor seating postures (`style = 'cross_legged' | 'kneeling'`) for legless floor chairs
 * (`chair.zaisu`), low tables (`table.kang`) or bare floors, with realistic sit-down and stand-up
 * transitions (`direction = 'sit' | 'stand'`, `u in [0, 1]`) and left/right variants.
 */
export function poseFloorSeat(figure, {
  piece = null,
  seat = null,
  table = null,
  style = 'cross_legged',
  side = 'right',
  u = 1,
  direction = 'sit',
  handsOnTable = false,
  context = null,
} = {}) {
  if (!FLOOR_STYLES.includes(style)) {
    throw new RangeError(`poseFloorSeat: unknown style "${style}" (expected ${FLOOR_STYLES.join(', ')})`);
  }
  if (direction !== 'sit' && direction !== 'stand') {
    throw new RangeError(`poseFloorSeat: expected direction 'sit' or 'stand' (got "${direction}")`);
  }

  const ctx = context || (piece ? seatContextOf(figure, piece, { table }) : null);
  const d = figure.dims;
  const s = d.scale;
  const legFill = 0.94 + 0.06 * figure.build;
  const thighR = 0.076 * legFill * s;
  const shinR = 0.062 * legFill * s;
  const r = ctx ? ctx.root : { x: seat?.x ?? 0, y: seat?.floorY ?? 0, z: seat?.z ?? 0, yaw: seat?.yaw ?? 0 };
  const seatY = ctx ? ctx.seatY : Math.max(0, (seat?.y ?? 0) - r.y);
  const sideIdx = SIDE_INDEX(side);
  const otherIdx = 1 - sideIdx;
  const sideSign = SIDE_SIGN(side);
  const tbl = ctx?.table || null;

  // Standing stance: NEVER stand on top of the floor chair or clip a paired low table!
  let standLocalX = 0;
  let standLocalZ = 0.14 * s;
  let standYaw = r.yaw;
  let pieceFront = ctx ? ctx.frontAhead : 0.22;
  if (ctx && ctx.piece) {
    let pieceHalfW = 0.17;
    for (const sol of ctx.solids) {
      pieceHalfW = Math.max(pieceHalfW, Math.abs(sol.minX), Math.abs(sol.maxX));
      pieceFront = Math.max(pieceFront, sol.maxZ);
    }
    if (tbl) {
      // Stand beside zaisu facing inward along X parallel to `kang`, fold into compact low seiza,
      // glide cleanly through the open corridor onto `zaisu` and turn into `kang`'s center arch
      // (and for `cross_legged`, sweep ankles forward into cross-legged once centered between `kang`'s legs!).
      standLocalX = sideSign * (pieceHalfW + d.stance + 0.48 * s);
      standLocalZ = -0.02 * s;
      standYaw = r.yaw - sideSign * (pi * 0.5);
    } else {
      // Stand cleanly in front of the zaisu (heels clear of zaisu front lip!).
      standLocalZ = pieceFront + RIG.heel * s + 0.12 * s;
    }
  }
  const standStage = atPlace(r, standLocalX, 0, standLocalZ);
  const standPose = figure.restPose({ x: standStage[0], y: r.y, z: standStage[2], yaw: standYaw });

  // Build final floor-seated pose solving exact thigh + shin + foot clearance against `allSolids`!
  const allSolids = ctx ? ctx.allSolids : [];
  const seated = figure.restPose(r, { posture: 'seated', seatHeight: seatY, footForward: 0.25 * s });
  const backFaceZ = ctx ? ctx.backFaceZAt(seatY + 0.16 * s) : null;
  const backPitch = ctx?.backPitch ?? 0.08;
  const footR = 0.024 * s;

  const evalFloorLegs = (poseObj) => {
    let worst = Infinity;
    // Also check `torsoLower` & `torsoUpper` against zaisu backrest/base (`ply.0`, `ply.4`, `ply.5`)!
    const tc = predictTorsoCapsulesLocal(figure, poseObj);
    const isBackZaisu = (sol) => !sol.companion && (sol.maxY > seatY + 0.03 * s || /ply\.0/i.test(sol.name));
    const cLum = capsuleClearanceAgainst(...tc.lumbarA, ...tc.lumbarB, tc.lumbarR, allSolids, isBackZaisu).clearance;
    const cThor = capsuleClearanceAgainst(...tc.thoraxA, ...tc.thoraxB, tc.thoraxR, allSolids, isBackZaisu).clearance;
    worst = Math.min(worst, cLum, cThor);

    for (let i = 0; i < 2; i++) {
      const leg = predictLegLocal(figure, poseObj, i);
      const cT = capsuleClearanceAgainst(...leg.hip, ...leg.knee, thighR, allSolids).clearance;
      const cS = capsuleClearanceAgainst(...leg.knee, ...leg.ankle, shinR, allSolids).clearance;
      // Foot capsule matching `collision_gates.js` (`y = -RIG.ankleY + 0.026`, `z = -0.024..0.194` in `leg.end`).
      const ft = poseObj.feet[i];
      const yawLoc = (ft.yaw ?? r.yaw) - r.yaw;
      _q0.setFromEuler(_e0.set(ft.pitch || 0, yawLoc, 0, 'YXZ'));
      _v4.set(0, (-RIG.ankleY + 0.026) * s, -0.024 * s).applyQuaternion(_q0);
      _v5.set(0, (-RIG.ankleY + 0.026) * s, (RIG.ball + 0.044) * s).applyQuaternion(_q0);
      const cF = capsuleClearanceAgainst(
        leg.ankle[0] + _v4.x, leg.ankle[1] + _v4.y, leg.ankle[2] + _v4.z,
        leg.ankle[0] + _v5.x, leg.ankle[1] + _v5.y, leg.ankle[2] + _v5.z,
        footR, allSolids,
      ).clearance;
      worst = Math.min(worst, cT, cS, cF);
    }
    return worst;
  };

  if (style === 'cross_legged') {
    const hipY = Math.max(seatY + d.seatDrop, seatY + thighR + 0.008 * s);
    // Keep pelvis cleanly in front of `zaisu.ply.0` (`maxZ = -0.125`) so `torsoLower` (r=0.106*s) never clips!
    const minHipZ = backFaceZ != null ? Math.max(-0.015 * s, backFaceZ + 0.135 * s) : 0;
    const backLean = backFaceZ != null ? -clamp(backPitch * 0.55, 0.04, 0.12) : 0.02;
    seated.hips.dx = 0;
    seated.hips.dy = hipY;
    seated.hips.dz = minHipZ;
    seated.hips.pitch = backLean * 0.4;
    seated.spine.pitch = backLean * 0.6;
    seated.spineDistribution = makeSpineDist(seated.spine.pitch, 0, 0);
    seated.head.pitch = -backLean * 0.55;

    // Search `(hipZ, ankX, ankZOff, ankY, kneeYaw)` for >= +6 mm clearance against zaisu AND kang!
    // Tucking ankles under opposite thighs (`ankX = 0.16..0.26*s`) creates a true sukhasana cross
    // whose knees stay cleanly inside `kang`'s center arch (`|x|<=0.205, y<0.15`) at all heights!
    const zCands = [minHipZ, minHipZ - 0.015 * s, minHipZ + 0.020 * s];
    const ankXs = tbl ? [0.22 * s, 0.26 * s, 0.18 * s, 0.14 * s] : [0.16 * s, 0.20 * s, 0.12 * s, 0.24 * s];
    const ankZOffs = [0.20 * s, 0.16 * s, 0.24 * s, 0.12 * s, 0.30 * s];
    const ankYs = [Math.max(seatY + shinR + 0.020 * s, 0.092 * s), Math.max(seatY + shinR + 0.032 * s, 0.106 * s)];
    const yaws = [1.05, 1.25, 0.85, 1.45, 0.70];
    let bestCfg = null;
    outerCross:
    for (const hz of zCands) {
      seated.hips.dz = hz;
      for (const ax of ankXs) {
        for (const aOff of ankZOffs) {
          for (const ay of ankYs) {
            for (const fy of yaws) {
              const frontAnk = [-sideSign * ax, ay + 0.008 * s, hz + aOff + 0.055 * s];
              const backAnk = [sideSign * ax, ay, hz + aOff];
              seated.feet[sideIdx] = {
                pos: atPlace(r, frontAnk[0], 0.012 * s, frontAnk[2]),
                yaw: r.yaw + sideSign * fy,
                pitch: -0.15,
                toeBend: 0,
                planted: false,
                rocker: 0,
                anklePos: atPlace(r, frontAnk[0], frontAnk[1], frontAnk[2]),
              };
              seated.feet[otherIdx] = {
                pos: atPlace(r, backAnk[0], 0.010 * s, backAnk[2]),
                yaw: r.yaw - sideSign * fy,
                pitch: -0.15,
                toeBend: 0,
                planted: false,
                rocker: 0,
                anklePos: atPlace(r, backAnk[0], backAnk[1], backAnk[2]),
              };
              const c = evalFloorLegs(seated);
              if (!bestCfg || c > bestCfg.c) {
                bestCfg = { c, hz, frontAnk, backAnk, fy };
              }
              if (c >= 0.006 * s) break outerCross;
            }
          }
        }
      }
    }
    if (bestCfg) {
      seated.hips.dz = bestCfg.hz;
      seated.feet[sideIdx].anklePos = atPlace(r, ...bestCfg.frontAnk);
      seated.feet[sideIdx].pos = atPlace(r, bestCfg.frontAnk[0], 0.012 * s, bestCfg.frontAnk[2]);
      seated.feet[sideIdx].yaw = r.yaw + sideSign * bestCfg.fy;
      seated.feet[otherIdx].anklePos = atPlace(r, ...bestCfg.backAnk);
      seated.feet[otherIdx].pos = atPlace(r, bestCfg.backAnk[0], 0.010 * s, bestCfg.backAnk[2]);
      seated.feet[otherIdx].yaw = r.yaw - sideSign * bestCfg.fy;
    }

    for (let i = 0; i < 2; i++) {
      const sd = i ? 1 : -1;
      if (handsOnTable && tbl) {
        const tz = tbl.nearZ + 0.11 * s;
        placeHandOnSupport(figure, seated, ctx, i, [sd * 0.18 * s, tbl.topY, tz], tbl.topY, {
          localYaw: -sd * 0.15,
          shape: HAND_PRESETS.rest_flat,
        });
      } else {
        const leg = predictLegLocal(figure, seated, i);
        placeHandClear(figure, seated, ctx, i, [
          lerp(leg.hip[0], leg.knee[0], 0.72),
          leg.knee[1] + 0.090 * legFill * s,
          lerp(leg.hip[2], leg.knee[2], 0.72),
        ], {
          floorLocal: null,
          swivel: 0.10,
          pitch: 0.08,
          localYaw: sd * 0.45,
          shape: HAND_PRESETS.rest_flat,
        });
      }
    }
  } else {
    // style === 'kneeling' (seiza): search `(hipZ, hipY, ankY, ankX)` so thighs stay cleanly
    // inside `kang`'s center arch (`|x| < 0.205, y < 0.240`) AND backward toes clear `zaisu.ply.4/5`!
    const kneeFloorY = 0.084 * s;
    const baseHipZ = backFaceZ != null ? Math.max(0.05 * s, backFaceZ + 0.18 * s) : 0.02 * s;
    const baseHipY = Math.max(seatY + 0.20 * s, 0.23 * s);
    seated.hips.dx = 0;
    seated.hips.pitch = 0.03;
    seated.spine.pitch = 0.02;
    seated.spineDistribution = makeSpineDist(seated.spine.pitch, 0, 0);
    seated.head.pitch = -0.02;

    const hzList = [baseHipZ, baseHipZ + 0.04 * s, baseHipZ + 0.08 * s, baseHipZ - 0.03 * s, baseHipZ + 0.12 * s];
    const hyList = [baseHipY, baseHipY - 0.035 * s, baseHipY - 0.06 * s, baseHipY + 0.03 * s];
    const ayList = [Math.max(seatY + shinR + 0.024 * s, 0.095 * s), Math.max(seatY + shinR + 0.045 * s, 0.115 * s)];
    const spreadList = tbl ? [0.075 * s, 0.095 * s] : [0.098 * s, 0.082 * s];
    let bestK = null;
    outerKneel:
    for (const hz of hzList) {
      for (const hy of hyList) {
        for (const ay of ayList) {
          for (const spX of spreadList) {
            seated.hips.dz = hz;
            seated.hips.dy = hy;
            const az = hz - 0.010 * s;
            for (let i = 0; i < 2; i++) {
              const sd = i ? 1 : -1;
              const aLoc = [sd * spX, ay, az];
              seated.feet[i] = {
                pos: atPlace(r, aLoc[0], Math.max(0, kneeFloorY - d.ankle), aLoc[2]),
                yaw: r.yaw + sd * (tbl ? -0.04 : 0.04),
                pitch: 2.88,
                toeBend: 0,
                planted: false,
                rocker: 0,
                anklePos: atPlace(r, aLoc[0], aLoc[1], aLoc[2]),
              };
            }
            const c = evalFloorLegs(seated);
            if (!bestK || c > bestK.c) bestK = { c, hz, hy, ay, az, spX };
            if (c >= 0.006 * s) break outerKneel;
          }
        }
      }
    }
    if (bestK) {
      seated.hips.dz = bestK.hz;
      seated.hips.dy = bestK.hy;
      for (let i = 0; i < 2; i++) {
        const sd = i ? 1 : -1;
        const aLoc = [sd * bestK.spX, bestK.ay, bestK.az];
        seated.feet[i].pos = atPlace(r, aLoc[0], Math.max(0, kneeFloorY - d.ankle), aLoc[2]);
        seated.feet[i].yaw = r.yaw + sd * (tbl ? -0.04 : 0.04);
        seated.feet[i].anklePos = atPlace(r, aLoc[0], aLoc[1], aLoc[2]);
      }
    }

    for (let i = 0; i < 2; i++) {
      const sd = i ? 1 : -1;
      if (handsOnTable && tbl) {
        const tz = tbl.nearZ + 0.11 * s;
        placeHandOnSupport(figure, seated, ctx, i, [sd * 0.17 * s, tbl.topY, tz], tbl.topY, {
          localYaw: -sd * 0.12,
          shape: HAND_PRESETS.rest_flat,
        });
      } else {
        placeHandOnThigh(figure, seated, i, 0.56, { ctx, clearance: 0.016, shape: HAND_PRESETS.rest_flat });
      }
    }
  }

  const progress = direction === 'stand' ? 1 - clamp(u, 0, 1) : clamp(u, 0, 1);
  if (progress <= 0) return standPose;
  if (progress >= 1) return seated;

  if (style === 'cross_legged') {
    const t1 = 0.25;
    const t2 = 0.68;

    const squat = clonePose(standPose);
    const squatX = tbl ? standLocalX : standLocalX * 0.60;
    const squatHipZ = tbl ? standLocalZ : lerp(standLocalZ, seated.hips.dz, 0.42);
    const squatHipY = tbl ? 0.44 * s : Math.max(0.42 * s, seatY + 0.40 * s);
    squat.root = tbl ? { x: standStage[0], y: r.y, z: standStage[2], yaw: standYaw } : { ...r, yaw: lerpAngle(standYaw, r.yaw, 0.35) };
    squat.hips.dx = tbl ? 0 : squatX;
    squat.hips.dy = squatHipY;
    squat.hips.dz = tbl ? 0 : squatHipZ;
    squat.hips.pitch = tbl ? 0.08 : 0.14;
    squat.spine.pitch = tbl ? 0.12 : 0.26;
    squat.spineDistribution = makeSpineDist(squat.spine.pitch, 0, 0);
    squat.head.pitch = tbl ? -0.10 : -0.22;

    if (tbl) {
      for (let i = 0; i < 2; i++) {
        squat.feet[i] = { ...standPose.feet[i], pos: standPose.feet[i].pos.slice(), pitch: 0.22, toeBend: 0.22, planted: true, rocker: 2, anklePos: null };
        placeHandOnThigh(figure, squat, i, 0.52, { ctx: null, swivel: 0.10, clearance: 0.022, shape: HAND_PRESETS.rest_flat });
      }
    } else {
      const fBaseX = standLocalX - sideSign * 0.10 * s;
      const fSideX = standLocalX + sideSign * 0.12 * s;
      squat.feet[otherIdx] = {
        pos: atPlace(r, fBaseX, 0, standLocalZ),
        yaw: squat.root.yaw - sideSign * 0.10,
        pitch: 0.16,
        toeBend: 0.16,
        planted: true,
        rocker: 2,
        anklePos: null,
      };
      squat.feet[sideIdx] = {
        pos: atPlace(r, fSideX, 0, standLocalZ - 0.04 * s),
        yaw: squat.root.yaw + sideSign * 0.18,
        pitch: 0.28,
        toeBend: 0.28,
        planted: true,
        rocker: 2,
        anklePos: null,
      };
      placeHandOnThigh(figure, squat, otherIdx, 0.54, { ctx, swivel: 0.10, clearance: 0.024, shape: HAND_PRESETS.relaxed });
      placeHandOnThigh(figure, squat, sideIdx, 0.54, { ctx, swivel: 0.10, clearance: 0.024, shape: HAND_PRESETS.relaxed });
    }

    const touchDown = clonePose(seated);
    if (tbl) {
      // Compact centered seiza on zaisu (fits cleanly through the corridor between `zaisu` & `kang`!),
      // then stage 3 sweeps the shins forward into `cross_legged` inside `kang`'s 77 cm leg span!
      const seizaHipZ = backFaceZ != null ? Math.max(0.056 * s, backFaceZ + 0.186 * s) : 0.056 * s;
      const seizaHipY = Math.max(seatY + 0.172 * s, 0.195 * s);
      const seizaAnkY = Math.max(seatY + shinR + 0.025 * s, 0.099 * s);
      touchDown.hips.dx = 0;
      touchDown.hips.dy = seizaHipY;
      touchDown.hips.dz = seizaHipZ;
      touchDown.hips.pitch = 0.04;
      touchDown.spine.pitch = 0.05;
      touchDown.spineDistribution = makeSpineDist(touchDown.spine.pitch, 0, 0);
      touchDown.head.pitch = -0.04;
      for (let i = 0; i < 2; i++) {
        const sd = i ? 1 : -1;
        const aLoc = [sd * 0.075 * s, seizaAnkY, seizaHipZ - 0.010 * s];
        touchDown.feet[i] = {
          pos: atPlace(r, aLoc[0], seatY + 0.04 * s, aLoc[2]),
          yaw: r.yaw - sd * 0.04,
          pitch: 2.88,
          toeBend: 0,
          planted: false,
          rocker: 0,
          anklePos: atPlace(r, aLoc[0], aLoc[1], aLoc[2]),
        };
        placeHandOnThigh(figure, touchDown, i, 0.48, { ctx, swivel: 0.10, clearance: 0.024, shape: HAND_PRESETS.rest_flat });
      }
    } else {
      touchDown.hips.pitch = 0.06;
      touchDown.spine.pitch = 0.14;
      touchDown.spineDistribution = makeSpineDist(touchDown.spine.pitch, 0, 0);
      touchDown.head.pitch = -0.12;
      for (let i = 0; i < 2; i++) {
        const sd = i ? 1 : -1;
        // Match seated hand orientation closely so stage 3 avoids any wrist/forearm twist spike.
        const leg = predictLegLocal(figure, touchDown, i);
        placeHandClear(figure, touchDown, ctx, i, [
          lerp(leg.hip[0], leg.knee[0], 0.64),
          leg.knee[1] + 0.095 * legFill * s,
          lerp(leg.hip[2], leg.knee[2], 0.64),
        ], {
          floorLocal: null,
          swivel: 0.10,
          pitch: 0.08,
          localYaw: sd * 0.45,
          shape: HAND_PRESETS.rest_flat,
        });
      }
    }

    if (progress <= t1) {
      return blendSeatedStep(figure, standPose, squat, progress / t1, { lift: 0.04, stepLead: sideIdx });
    }
    if (progress <= t2) {
      const p2 = (progress - t1) / (t2 - t1);
      const q = minJerk(p2);
      if (tbl) {
        const uFold = minJerk(clamp(p2 / 0.42, 0, 1));
        const uSlide = minJerk(clamp((p2 - 0.32) / 0.68, 0, 1));
        const uTurn = minJerk(clamp((p2 - 0.50) / 0.50, 0, 1));
        const out = blendPoseSmooth(figure, squat, touchDown, uSlide);
        const curYaw = lerpAngle(standYaw, r.yaw, uTurn);
        const padLift = Math.sin(pi * uSlide) * 0.034 * s;
        out.root.yaw = curYaw;
        out.hips.dy = lerp(squat.hips.dy, touchDown.hips.dy, uFold) + padLift;
        const curHipX = lerp(standLocalX, 0, uSlide);
        const curHipZ = lerp(standLocalZ, touchDown.hips.dz, uSlide) + Math.sin(pi * uSlide) * 0.040 * s;
        const dYaw = curYaw - r.yaw;
        const cY = Math.cos(dYaw), sY = Math.sin(dYaw);
        const rootLocX = curHipX - (out.hips.dx * cY + out.hips.dz * sY);
        const rootLocZ = curHipZ - (-out.hips.dx * sY + out.hips.dz * cY);
        const rootStage = atPlace(r, rootLocX, 0, rootLocZ);
        out.root.x = rootStage[0];
        out.root.z = rootStage[2];
        for (let i = 0; i < 2; i++) {
          const fa = squat.feet[i];
          const fb = touchDown.feet[i];
          const aA = stageToLocal(r, [fa.pos[0], fa.pos[1] + d.ankle * Math.cos(fa.pitch) + RIG.ball * s * Math.sin(fa.pitch), fa.pos[2]]);
          const aB = stageToLocal(r, fb.anklePos);
          const relX = aB[0];
          const relZ = aB[2] - touchDown.hips.dz;
          const rotX = curHipX + relX * cY + relZ * sY;
          const rotZ = curHipZ - relX * sY + relZ * cY;
          const ax = lerp(aA[0], rotX, uFold);
          const ay = lerp(aA[1], aB[1], uFold) + Math.sin(pi * uSlide) * 0.042 * s;
          const az = lerp(aA[2], rotZ, uFold);
          out.feet[i] = {
            pos: atPlace(r, ax, Math.max(0.04 * s, ay - d.ankle), az),
            yaw: lerpAngle(fa.yaw, curYaw + (fb.yaw - r.yaw), uFold),
            pitch: lerp(fa.pitch, fb.pitch, uFold),
            toeBend: lerp(fa.toeBend, 0, uFold),
            planted: false,
            rocker: 0,
            anklePos: atPlace(r, ax, ay, az),
          };
          const haL = stageToLocal(r, squat.hands[i].pos);
          const hbL = stageToLocal(r, touchDown.hands[i].pos);
          const hRelX = hbL[0];
          const hRelZ = hbL[2] - touchDown.hips.dz;
          const hRotX = curHipX + hRelX * cY + hRelZ * sY;
          const hRotZ = curHipZ - hRelX * sY + hRelZ * cY;
          out.hands[i].pos = atPlace(r, lerp(haL[0], hRotX, uFold), lerp(haL[1], hbL[1], uFold) + padLift, lerp(haL[2], hRotZ, uFold));
        }
        return out;
      }
      const out = blendPoseSmooth(figure, squat, touchDown, q);
      for (let i = 0; i < 2; i++) {
        const fa = squat.feet[i];
        const fb = touchDown.feet[i];
        const aA = stageToLocal(r, [fa.pos[0], fa.pos[1] + d.ankle * Math.cos(fa.pitch) + RIG.ball * s * Math.sin(fa.pitch), fa.pos[2]]);
        const aB = stageToLocal(r, fb.anklePos);
        const arc = Math.sin(pi * q) * (i === sideIdx ? 0.08 : 0.06) * s;
        const ax = lerp(aA[0], aB[0], q);
        const ay = lerp(aA[1], aB[1], q) + arc;
        const az = lerp(aA[2], aB[2], q);
        out.feet[i] = {
          pos: atPlace(r, ax, Math.max(0.025 * s, ay - d.ankle), az),
          yaw: lerpAngle(fa.yaw, fb.yaw, q),
          pitch: lerp(fa.pitch, fb.pitch, q),
          toeBend: lerp(fa.toeBend, 0, q),
          planted: false,
          rocker: 0,
          anklePos: atPlace(r, ax, ay, az),
        };
      }
      return out;
    }
    const q3 = minJerk((progress - t2) / (1 - t2));
    const out = blendPoseSmooth(figure, touchDown, seated, q3);
    if (handsOnTable && tbl) {
      const liftOver = Math.sin(pi * q3) * 0.095 * s;
      for (let i = 0; i < 2; i++) out.hands[i].pos[1] += liftOver;
    }
    if (tbl) {
      // Cross ankles laterally (`uX`) slightly ahead of `yaw` & `az` (`uAnk`) so both knees stay
      // strictly inside `kang`'s high center arch (`|x|<=0.18, y<0.15`) rather than grazing `apron.0/2`!
      const p3 = (progress - t2) / (1 - t2);
      const uX = minJerk(clamp(p3 / 0.58, 0, 1));
      const uAnk = minJerk(p3);
      out.hips.dy = lerp(touchDown.hips.dy, seated.hips.dy, uAnk);
      out.hips.dz = lerp(touchDown.hips.dz, seated.hips.dz, uAnk);
      for (let i = 0; i < 2; i++) {
        const aA = stageToLocal(r, touchDown.feet[i].anklePos);
        const aB = stageToLocal(r, seated.feet[i].anklePos);
        const ax = lerp(aA[0], aB[0], uX);
        const ay = lerp(aA[1], aB[1], uAnk);
        const az = lerp(aA[2], aB[2], uAnk);
        const yawA = touchDown.feet[i].yaw - r.yaw;
        const yawB = seated.feet[i].yaw - r.yaw;
        const yawCur = r.yaw + lerp(yawA, yawB, uAnk);
        // Sweep ankle pitch upward through -pi/2 BEFORE toes advance under `kang.top` (`z>=0.24`)!
        const uPitch = minJerk(clamp(p3 / 0.72, 0, 1));
        const pitchA = touchDown.feet[i].pitch;
        const pitchB = seated.feet[i].pitch + 2 * pi;
        out.feet[i] = {
          pos: atPlace(r, ax, Math.max(0.012 * s, ay - d.ankle), az),
          yaw: yawCur,
          pitch: uPitch >= 1 - 1e-6 ? seated.feet[i].pitch : lerp(pitchA, pitchB, uPitch),
          toeBend: 0,
          planted: false,
          rocker: 0,
          anklePos: atPlace(r, ax, ay, az),
        };
      }
    } else {
      for (let i = 0; i < 2; i++) {
        out.feet[i] = { ...seated.feet[i], pos: seated.feet[i].pos.slice(), anklePos: seated.feet[i].anklePos.slice() };
      }
    }
    return out;
  }

  // style === 'kneeling' 3-stage transition
  const t1 = 0.25;
  const t2 = 0.68;
  const hipZ = seated.hips.dz;

  const halfKneel = clonePose(seated);
  if (tbl) {
    // Lower into a side crouch at `(standLocalX, standLocalZ)` facing INWARD parallel to `kang`,
    // fold into low seiza, then glide sideways onto `zaisu` and turn into `kang`'s center arch!
    halfKneel.root = { x: standStage[0], y: r.y, z: standStage[2], yaw: standYaw };
    halfKneel.hips.dx = 0;
    halfKneel.hips.dy = 0.44 * s;
    halfKneel.hips.dz = 0;
    halfKneel.hips.pitch = 0.08;
    halfKneel.spine.pitch = 0.12;
    halfKneel.spineDistribution = makeSpineDist(halfKneel.spine.pitch, 0, 0);
    halfKneel.head.pitch = -0.10;
    for (let i = 0; i < 2; i++) {
      halfKneel.feet[i] = { ...standPose.feet[i], pos: standPose.feet[i].pos.slice(), pitch: 0.22, toeBend: 0.22, planted: true, rocker: 2, anklePos: null };
      placeHandOnThigh(figure, halfKneel, i, 0.52, { ctx: null, swivel: 0.10, clearance: 0.022, shape: HAND_PRESETS.rest_flat });
    }
  } else {
    halfKneel.root = { ...r, yaw: lerpAngle(standYaw, r.yaw, 0.40) };
    halfKneel.hips.dx = standLocalX * 0.50;
    halfKneel.hips.dy = 0.48 * s;
    halfKneel.hips.dz = Math.max(pieceFront + 0.06 * s, standLocalZ - 0.06 * s);
    halfKneel.hips.pitch = 0.08;
    halfKneel.spine.pitch = 0.12;
    halfKneel.spineDistribution = makeSpineDist(halfKneel.spine.pitch, 0, 0);
    halfKneel.head.pitch = -0.10;
    const hkFrontZ = standLocalZ + 0.04 * s;
    const hkBackZ = Math.max(pieceFront + 0.05 * s, standLocalZ - 0.14 * s);
    halfKneel.feet[otherIdx] = {
      pos: atPlace(r, standLocalX - sideSign * 0.10 * s, 0, hkFrontZ),
      yaw: halfKneel.root.yaw - sideSign * 0.06,
      pitch: 0,
      toeBend: 0,
      planted: true,
      rocker: 2,
      anklePos: null,
    };
    halfKneel.feet[sideIdx] = {
      pos: atPlace(r, standLocalX + sideSign * 0.10 * s, 0, hkBackZ),
      yaw: halfKneel.root.yaw + sideSign * 0.04,
      pitch: 0.75,
      toeBend: 0.75,
      planted: true,
      rocker: 3,
      anklePos: null,
    };
    placeHandOnThigh(figure, halfKneel, otherIdx, 0.56, { ctx, swivel: 0.10, clearance: 0.022, shape: HAND_PRESETS.rest_flat });
    placeHandOnThigh(figure, halfKneel, sideIdx, 0.46, { ctx, swivel: 0.10, clearance: 0.022, shape: HAND_PRESETS.relaxed });
  }

  const tallKneel = clonePose(seated);
  tallKneel.hips.dx = 0;
  tallKneel.hips.dy = tbl ? seated.hips.dy + 0.015 * s : Math.min(0.42 * s, seated.hips.dy + 0.14 * s);
  tallKneel.hips.dz = hipZ;
  tallKneel.hips.pitch = 0.04;
  tallKneel.spine.pitch = 0.05;
  tallKneel.spineDistribution = makeSpineDist(tallKneel.spine.pitch, 0, 0);
  tallKneel.head.pitch = -0.04;
  const tkAnkY = tbl ? stageToLocal(r, seated.feet[0].anklePos)[1] + 0.01 * s : Math.max(seatY + shinR + 0.065 * s, 0.145 * s);
  for (let i = 0; i < 2; i++) {
    const sAnk = stageToLocal(r, seated.feet[i].anklePos);
    const tkAnk = [sAnk[0], tkAnkY, sAnk[2]];
    tallKneel.feet[i] = {
      pos: atPlace(r, tkAnk[0], seatY + 0.04 * s, tkAnk[2]),
      yaw: seated.feet[i].yaw,
      pitch: 2.88,
      toeBend: 0,
      planted: false,
      rocker: 0,
      anklePos: atPlace(r, tkAnk[0], tkAnk[1], tkAnk[2]),
    };
    placeHandOnThigh(figure, tallKneel, i, 0.48, { ctx, swivel: 0.10, clearance: 0.024, shape: HAND_PRESETS.rest_flat });
  }

  if (progress <= t1) {
    return blendSeatedStep(figure, standPose, halfKneel, progress / t1, { lift: 0.045, stepLead: sideIdx });
  }
  if (progress <= t2) {
    const p2 = (progress - t1) / (t2 - t1);
    const q = minJerk(p2);
    if (tbl) {
      const uFold = minJerk(clamp(p2 / 0.42, 0, 1));
      const uSlide = minJerk(clamp((p2 - 0.32) / 0.68, 0, 1));
      const uTurn = minJerk(clamp((p2 - 0.50) / 0.50, 0, 1));
      const out = blendPoseSmooth(figure, halfKneel, tallKneel, uSlide);
      const curYaw = lerpAngle(standYaw, r.yaw, uTurn);
      const padLift = Math.sin(pi * uSlide) * 0.024 * s;
      out.root.yaw = curYaw;
      out.hips.dy = lerp(halfKneel.hips.dy, tallKneel.hips.dy, uFold) + padLift;
      const curHipX = lerp(standLocalX, 0, uSlide);
      const curHipZ = lerp(standLocalZ, tallKneel.hips.dz, uSlide) + Math.sin(pi * uSlide) * 0.040 * s;
      const dYaw = curYaw - r.yaw;
      const cY = Math.cos(dYaw), sY = Math.sin(dYaw);
      const rootLocX = curHipX - (out.hips.dx * cY + out.hips.dz * sY);
      const rootLocZ = curHipZ - (-out.hips.dx * sY + out.hips.dz * cY);
      const rootStage = atPlace(r, rootLocX, 0, rootLocZ);
      out.root.x = rootStage[0];
      out.root.z = rootStage[2];
      for (let i = 0; i < 2; i++) {
        const fa = halfKneel.feet[i];
        const fb = tallKneel.feet[i];
        const aA = stageToLocal(r, [fa.pos[0], fa.pos[1] + d.ankle * Math.cos(fa.pitch) + RIG.ball * s * Math.sin(fa.pitch), fa.pos[2]]);
        const aB = stageToLocal(r, fb.anklePos);
        const relX = aB[0];
        const relZ = aB[2] - tallKneel.hips.dz;
        const rotX = curHipX + relX * cY + relZ * sY;
        const rotZ = curHipZ - relX * sY + relZ * cY;
        const ax = lerp(aA[0], rotX, uFold);
        const ay = lerp(aA[1], aB[1], uFold) + Math.sin(pi * uSlide) * 0.042 * s;
        const az = lerp(aA[2], rotZ, uFold);
        out.feet[i] = {
          pos: atPlace(r, ax, Math.max(0.04 * s, ay - d.ankle), az),
          yaw: lerpAngle(fa.yaw, curYaw + (fb.yaw - r.yaw), uFold),
          pitch: lerp(fa.pitch, fb.pitch, uFold),
          toeBend: lerp(fa.toeBend, 0, uFold),
          planted: false,
          rocker: 0,
          anklePos: atPlace(r, ax, ay, az),
        };
        const haL = stageToLocal(r, halfKneel.hands[i].pos);
        const hbL = stageToLocal(r, tallKneel.hands[i].pos);
        const hRelX = hbL[0];
        const hRelZ = hbL[2] - tallKneel.hips.dz;
        const hRotX = curHipX + hRelX * cY + hRelZ * sY;
        const hRotZ = curHipZ - hRelX * sY + hRelZ * cY;
        out.hands[i].pos = atPlace(r, lerp(haL[0], hRotX, uFold), lerp(haL[1], hbL[1], uFold) + padLift, lerp(haL[2], hRotZ, uFold));
      }
      return out;
    }
    const out = blendPoseSmooth(figure, halfKneel, tallKneel, q);
    for (let i = 0; i < 2; i++) {
      const fa = halfKneel.feet[i];
      const fb = tallKneel.feet[i];
      const aA = stageToLocal(r, [fa.pos[0], fa.pos[1] + d.ankle * Math.cos(fa.pitch) + RIG.ball * s * Math.sin(fa.pitch), fa.pos[2]]);
      const aB = stageToLocal(r, fb.anklePos);
      const liftArc = Math.sin(pi * q) * 0.15 * s;
      const ax = lerp(aA[0], aB[0], q);
      const ay = Math.max(lerp(aA[1], aB[1], q) + liftArc, seatY + 0.175 * s * Math.sin(pi * q));
      const az = lerp(aA[2], aB[2], q);
      out.feet[i] = {
        pos: atPlace(r, ax, Math.max(0.04 * s, ay - d.ankle), az),
        yaw: lerpAngle(fa.yaw, fb.yaw, q),
        pitch: lerp(fa.pitch, fb.pitch, q),
        toeBend: lerp(fa.toeBend, 0, q),
        planted: false,
        rocker: 0,
        anklePos: atPlace(r, ax, ay, az),
      };
    }
    return out;
  }
  const q3 = minJerk((progress - t2) / (1 - t2));
  const out = blendPoseSmooth(figure, tallKneel, seated, q3);
  if (handsOnTable && tbl) {
    const liftOver = Math.sin(pi * q3) * 0.10 * s;
    for (let i = 0; i < 2; i++) out.hands[i].pos[1] += liftOver;
  }
  for (let i = 0; i < 2; i++) {
    const aA = tallKneel.feet[i].anklePos;
    const aB = seated.feet[i].anklePos;
    out.feet[i] = {
      pos: [lerp(tallKneel.feet[i].pos[0], seated.feet[i].pos[0], q3), lerp(tallKneel.feet[i].pos[1], seated.feet[i].pos[1], q3), lerp(tallKneel.feet[i].pos[2], seated.feet[i].pos[2], q3)],
      yaw: lerpAngle(tallKneel.feet[i].yaw, seated.feet[i].yaw, q3),
      pitch: lerp(tallKneel.feet[i].pitch, seated.feet[i].pitch, q3),
      toeBend: lerp(tallKneel.feet[i].toeBend, 0, q3),
      planted: false,
      rocker: 0,
      anklePos: [lerp(aA[0], aB[0], q3), lerp(aA[1], aB[1], q3), lerp(aA[2], aB[2], q3)],
    };
  }
  return out;
}

export function applyFloorSeat(figure, opts) {
  return figure.applyPose(poseFloorSeat(figure, opts));
}

// ── 6. Bar Stool (Climb On, Feet on Foot Rail, Swivel, Get Down) ─────────────

/**
 * Bar stool controller (`phase = 'seated' | 'mount' | 'dismount' | 'swivel'`).
 * Resolves feet squarely onto the stool's `foot` rest rail (or paired counter rail), supports
 * climbing on/off from either side, and couples swivel turns directly to `setSwivel`.
 */
export function poseBarStool(figure, {
  piece,
  counter = null,
  phase = 'seated',
  u = 1,
  side = 'right',
  swivelFrom = 0,
  swivelTo = 0,
  useCounterRail = false,
  handsOnCounter = false,
  context = null,
} = {}) {
  if (!['seated', 'mount', 'dismount', 'swivel'].includes(phase)) {
    throw new RangeError(`poseBarStool: expected phase 'seated', 'mount', 'dismount' or 'swivel' (got "${phase}")`);
  }
  const k = clamp(u, 0, 1);

  if (phase === 'swivel' && piece?.userData?.api?.setSwivel) {
    const angle = lerp(swivelFrom, swivelTo, minJerk(k));
    piece.userData.api.setSwivel(angle);
    piece.updateWorldMatrix(true, true);
  }

  const ctx = (phase === 'swivel' ? null : context) || seatContextOf(figure, piece, { counter });
  const d = figure.dims;
  const s = d.scale;
  const legFill = 0.94 + 0.06 * figure.build;
  const thighR = 0.076 * legFill * s;
  const shinR = 0.062 * legFill * s;
  const r = ctx.root;
  const sideIdx = SIDE_INDEX(side);
  const otherIdx = 1 - sideIdx;
  const sideSign = SIDE_SIGN(side);

  const rail = (useCounterRail && ctx.counterRail) ? ctx.counterRail : (ctx.footRail || ctx.counterRail || {
    x: 0,
    y: Math.max(0.20, ctx.seatY - 0.40 * s),
    z: ctx.frontAhead,
    width: 0.24,
    depth: 0.03,
    source: 'fallback',
  });

  // Measure the curved outer lip of the stool seat (`seat.2/3` rises to ~seatY + 0.012 on loop_bar_stool).
  const seatLipY = Math.max(ctx.seatY, ctx.frontTopY);
  const railSpread = Math.min(0.088 * s, rail.width * 0.35);

  // Solve one consistent cleared `(hipY, hipZ, footZ, footPitch)` across the active stool state
  // (or across `[swivelFrom, swivelTo]` for `phase === 'swivel'` so swivelling has ZERO per-frame
  // discrete jumps in hips or arms!).
  let hipY = Math.max(seatLipY + thighR + 0.014 * s, ctx.seatY + d.seatDrop + 0.014 * s);
  let hipZ = 0.01 * s;
  let footZ = rail.z - 0.01 * s;
  let footPitch = 0;

  const evalBarSolids = (checkCtx) => checkCtx.allSolids.filter((sol) => !/footBar/i.test(sol.name));
  // Because `swivel` carries the stool seat + `band.1` + `footBar` rigidly in `place`-local space,
  // solve against `stoolSolids` first (invariant across all swivel angles!) and paired `counter`
  // at the active angles — preventing any counter overhang from forcing a `band.1`-clipping fallback.
  const stoolSolids = ctx.solids.filter((sol) => !/footBar/i.test(sol.name));
  let sweepCtxs = [ctx];
  if (phase === 'swivel' && piece?.userData?.api?.setSwivel) {
    const savedAngle = lerp(swivelFrom, swivelTo, minJerk(k));
    sweepCtxs = [];
    for (const frac of [0, 0.5, 1]) {
      piece.userData.api.setSwivel(lerp(swivelFrom, swivelTo, frac));
      piece.updateWorldMatrix(true, true);
      sweepCtxs.push(seatContextOf(figure, piece, { counter }));
    }
    piece.userData.api.setSwivel(savedAngle);
    piece.updateWorldMatrix(true, true);
  }
  const sweepSolidSets = sweepCtxs.map(evalBarSolids);
  const isBackLip = (sol) => !sol.companion && (sol.maxY > ctx.seatY + 0.025 * s || /seat\.0|seat\.4/i.test(sol.name));

  let bestBar = null;
  outerBar:
  for (const hz of [0.02 * s, 0.0, -0.02 * s, 0.04 * s]) {
    for (const lift of [0, 0.014 * s, 0.028 * s, 0.042 * s]) {
      const testHipY = hipY + lift;
      for (const p of [0.25, 0.45, 0, 0.60]) {
        const ankY = rail.y + d.ankle * Math.cos(p) + RIG.ball * s * Math.sin(p);
        const ankAlong = RIG.ball * s * (1 - Math.cos(p)) + d.ankle * Math.sin(p);
        for (const fz of [rail.z - 0.01 * s, rail.z + 0.01 * s, rail.z + 0.03 * s, rail.z + 0.05 * s]) {
          const az = fz + ankAlong;
          let worstStool = Infinity;
          let worstAll = Infinity;
          let maxRes = 0;
          const tPose = {
            root: r,
            hips: { dx: 0, dy: testHipY, dz: hz, pitch: -0.04, yaw: 0, roll: 0 },
            spine: { pitch: -0.05, yaw: 0, roll: 0 },
            head: { pitch: 0.06, yaw: 0, roll: 0 },
            chestLift: 0,
            spineDistribution: makeSpineDist(-0.05, 0, 0),
          };
          const tc = predictTorsoCapsulesLocal(figure, tPose);
          const cLumS = capsuleClearanceAgainst(...tc.lumbarA, ...tc.lumbarB, tc.lumbarR, stoolSolids, isBackLip).clearance;
          worstStool = Math.min(worstStool, cLumS);
          worstAll = Math.min(worstAll, cLumS);
          for (let i = 0; i < 2; i++) {
            const sd = i ? 1 : -1;
            _v0.set(sd * RIG.hipX * s, testHipY, hz);
            _v1.set(sd * railSpread, ankY, az);
            _legOpts.refVector.set(sd * 0.08, 0, 1).applyAxisAngle(UP, sd * 0.05);
            _legOpts.softZone = 0.004 * (RIG.thigh + RIG.shin) * s;
            solve2BoneSoftIK(_v0, _v1, RIG.thigh * s, RIG.shin * s, 0, _legOpts, _legOut);
            maxRes = Math.max(maxRes, Math.abs(_legOut.rawDist - _legOut.effDist));
            const cTS = capsuleClearanceAgainst(sd * RIG.hipX * s, testHipY, hz, ..._legOut.mid, thighR, stoolSolids).clearance;
            const cSS = capsuleClearanceAgainst(..._legOut.mid, ..._legOut.end, shinR, stoolSolids).clearance;
            worstStool = Math.min(worstStool, cTS, cSS);
            for (let ci = 0; ci < sweepSolidSets.length; ci++) {
              const solids = sweepSolidSets[ci];
              const cT = capsuleClearanceAgainst(sd * RIG.hipX * s, testHipY, hz, ..._legOut.mid, thighR, solids).clearance;
              const cS = capsuleClearanceAgainst(..._legOut.mid, ..._legOut.end, shinR, solids).clearance;
              worstAll = Math.min(worstAll, cT, cS);
            }
          }
          if (maxRes > 0.0005) continue;
          const score = worstStool >= 0.005 * s ? 1 + worstAll : worstStool;
          if (!bestBar || score > bestBar.score) {
            bestBar = { score, worstAll, worstStool, hipY: testHipY, hipZ: hz, footZ: fz, footPitch: p };
          }
          if (worstAll >= 0.005 * s) break outerBar;
        }
      }
    }
  }
  if (bestBar) {
    hipY = bestBar.hipY;
    hipZ = bestBar.hipZ;
    footZ = bestBar.footZ;
    footPitch = bestBar.footPitch;
  }

  const seated = figure.restPose(r, { posture: 'seated', seatHeight: ctx.seatY, footForward: footZ });
  seated.hips.dx = 0;
  seated.hips.dy = hipY;
  seated.hips.dz = hipZ;
  seated.hips.pitch = -0.04;
  seated.spine.pitch = -0.05;
  seated.spineDistribution = makeSpineDist(seated.spine.pitch, 0, 0);
  seated.head.pitch = 0.06;

  // During active swivel (`u` in interior), feet ride the rotating footBar (moving in world space,
  // so `planted: false` avoids world-space floor-skate false positives while rail slip stays 0.000 mm!).
  const feetPlanted = phase !== 'swivel' || k <= 1e-6 || k >= 1 - 1e-6;
  for (let i = 0; i < 2; i++) {
    const sd = i ? 1 : -1;
    seated.feet[i] = {
      pos: atPlace(r, sd * railSpread, rail.y, footZ),
      yaw: r.yaw + sd * 0.05,
      pitch: footPitch,
      toeBend: footPitch,
      planted: feetPlanted,
      rocker: feetPlanted ? 2 : 0,
      anklePos: null,
    };
  }

  const useCounterHands = handsOnCounter && ctx.table && phase !== 'swivel';
  if (phase === 'swivel') {
    const delta = wrapAngle(swivelTo - swivelFrom);
    const lead = Math.sin(pi * k) * clamp(delta * 0.22, -0.28, 0.28);
    seated.head.yaw += lead;
    seated.spine.yaw += lead * 0.25;
    seated.spineDistribution = makeSpineDist(seated.spine.pitch, seated.spine.yaw, seated.spine.roll);
    // Fixed continuous thigh hands with neutral swivel (natural arms at sides, zero torso clip!).
    const relaxedBar = figure.standingSwivel != null && Math.abs(figure.standingSwivel - (-0.08)) < 0.05;
    for (let i = 0; i < 2; i++) {
      placeHandOnThigh(figure, seated, i, 0.50, { ctx: null, swivel: relaxedBar ? 0.0 : 0.25, clearance: 0.018, shape: HAND_PRESETS.rest_flat });
    }
    return seated;
  }

  for (let i = 0; i < 2; i++) {
    const sd = i ? 1 : -1;
    if (useCounterHands) {
      const tz = ctx.table.nearZ + (s < 0.94 ? 0.075 : 0.11) * s;
      placeHandOnSupport(figure, seated, ctx, i, [sd * 0.21 * s, ctx.table.topY, tz], ctx.table.topY, {
        swivel: 0.25,
        localYaw: -sd * 0.14,
        shape: HAND_PRESETS.rest_flat,
      });
    } else {
      placeHandOnThigh(figure, seated, i, 0.50, { ctx, swivel: 0.25, clearance: 0.018, shape: HAND_PRESETS.rest_flat });
    }
  }

  if (phase === 'seated') return seated;

  const progress = phase === 'dismount' ? 1 - k : k;

  // Standing cleanly outside the stool's seat, `band.1` loop & counter footprint!
  const standX = sideSign * 0.56 * s;
  const standZ = ctx.table ? Math.min(-0.08 * s, ctx.table.nearZ - 0.36 * s) : 0.10 * s;
  const standPos = atPlace(r, standX, 0, standZ);
  const standYaw = r.yaw - sideSign * 0.35;
  const standPose = figure.restPose({ x: standPos[0], y: r.y, z: standPos[2], yaw: standYaw });
  if (progress <= 0) return standPose;
  if (progress >= 1) return seated;

  const t1 = 0.44;
  const t2 = 0.72;

  // K1: stepped beside the stool, hips raised strictly clear of curved seat edges (`seat.2/3`),
  // inner foot (`otherIdx`) placed on `footBar`, outer foot (`sideIdx`) planted IN FRONT of `seat.3`/`band.1`!
  const perchMount = clonePose(seated);
  perchMount.root = {
    x: lerp(standPos[0], r.x, 0.50),
    y: r.y,
    z: lerp(standPos[2], r.z, 0.50),
    yaw: lerpAngle(standYaw, r.yaw, 0.50),
  };
  const mountHipY = Math.max(hipY + 0.072 * s, d.hipStand * 0.87);
  perchMount.hips.dy = mountHipY;
  perchMount.hips.dz = 0.03 * s;
  perchMount.hips.pitch = 0.05;
  perchMount.spine.pitch = 0.10;
  perchMount.spineDistribution = makeSpineDist(perchMount.spine.pitch, 0, 0);
  perchMount.head.pitch = -0.06;
  perchMount.feet[otherIdx] = { ...seated.feet[otherIdx], pos: seated.feet[otherIdx].pos.slice(), planted: true };
  // Place outer floor foot cleanly within floor reach & clear of `seat.3`/`band.1`/`counter.rail`!
  const outerFloorPos = atPlace(r, sideSign * 0.36 * s, 0, 0.16 * s);
  const outerDrop = mountHipY - d.ankle;
  const outerPitch = outerDrop > d.legReach * 0.84 ? 0.50 : 0.18;
  perchMount.feet[sideIdx] = {
    pos: outerFloorPos,
    yaw: lerpAngle(standYaw, r.yaw, 0.55),
    pitch: outerPitch,
    toeBend: outerPitch,
    planted: true,
    rocker: 3,
    anklePos: null,
  };
  const oneFootUp = clonePose(seated);
  oneFootUp.hips.dx = sideSign * 0.15 * s;
  oneFootUp.hips.dy = mountHipY;
  oneFootUp.hips.dz = 0.04 * s;
  oneFootUp.feet[sideIdx] = { ...perchMount.feet[sideIdx], pos: outerFloorPos.slice(), planted: true };
  if (useCounterHands) {
    for (let i = 0; i < 2; i++) {
      const sd = i ? 1 : -1;
      const tz = ctx.table.nearZ + (s < 0.94 ? 0.065 : 0.09) * s;
      placeHandOnSupport(figure, oneFootUp, ctx, i, [oneFootUp.hips.dx + sd * 0.21 * s, ctx.table.topY, tz], ctx.table.topY, {
        swivel: 0.25,
        localYaw: -sd * 0.14,
        shape: HAND_PRESETS.rest_flat,
      });
    }
    // Now set `perchMount` hands directly to a smooth pre-landing hover matching `oneFootUp`'s exact swivel.
    for (let i = 0; i < 2; i++) {
      const sd = i ? 1 : -1;
      const tgtL = stageToLocal(r, oneFootUp.hands[i].pos);
      const preTarget = clampHandTarget(figure, perchMount, i, [
        tgtL[0] + sideSign * 0.12 * s,
        ctx.table.topY + 0.055 * s,
        ctx.table.nearZ - 0.10 * s,
      ], 0.90);
      perchMount.hands[i] = {
        pos: atPlace(r, preTarget[0], preTarget[1], preTarget[2]),
        quat: handQuat(perchMount.root.yaw, 0.06, -sd * 0.14, 0),
        hold: 1,
        swivel: clamp(oneFootUp.hands[i].swivel, -0.45, 0.55),
        roll: 0,
        floor: null,
        shape: HAND_PRESETS.relaxed,
      };
    }
  } else {
    placeHandOnThigh(figure, perchMount, otherIdx, 0.46, { ctx, swivel: 0.25, clearance: 0.026, shape: HAND_PRESETS.relaxed });
    placeHandOnThigh(figure, perchMount, sideIdx, 0.42, { ctx, swivel: 0.25, clearance: 0.026, shape: HAND_PRESETS.relaxed });
    placeHandOnThigh(figure, oneFootUp, otherIdx, 0.44, { ctx, swivel: 0.25, clearance: 0.016, shape: HAND_PRESETS.rest_flat });
    placeHandOnThigh(figure, oneFootUp, sideIdx, 0.42, { ctx, swivel: 0.25, clearance: 0.016, shape: HAND_PRESETS.rest_flat });
  }

  if (progress <= t1) {
    const p1 = progress / t1;
    const q = minJerk(p1);
    const out = blendPoseSmooth(figure, standPose, perchMount, q);
    // Lift inner foot strictly OUTSIDE `band.1` (`+0.24*s`) and UP (`+0.18*s`) before landing on `footBar`!
    const fa = standPose.feet[otherIdx];
    const fb = perchMount.feet[otherIdx];
    const aLoc = stageToLocal(r, fa.pos);
    const bLoc = stageToLocal(r, fb.pos);
    const arcEnv = Math.sin(pi * p1);
    const maxClearZ = Math.max(bLoc[2], ctx.table ? ctx.table.nearZ - 0.01 * s : 0.27 * s);
    const lx = lerp(aLoc[0], bLoc[0], q) + sideSign * 0.24 * s * arcEnv;
    const ly = lerp(aLoc[1], bLoc[1], q) + 0.18 * s * arcEnv;
    const lz = Math.min(maxClearZ, lerp(aLoc[2], bLoc[2], q) + 0.10 * s * arcEnv);
    out.feet[otherIdx] = {
      pos: atPlace(r, lx, ly, lz),
      yaw: lerpAngle(fa.yaw, fb.yaw, q),
      pitch: lerp(fa.pitch || 0, fb.pitch || 0, q),
      toeBend: lerp(fa.toeBend || 0, fb.toeBend || 0, q),
      planted: false,
      rocker: 0,
      anklePos: null,
    };
    const foA = standPose.feet[sideIdx];
    const foB = perchMount.feet[sideIdx];
    if (p1 <= 0.06) {
      out.feet[sideIdx] = { ...foA, pos: foA.pos.slice(), planted: true };
    } else if (p1 >= 0.72) {
      out.feet[sideIdx] = { ...foB, pos: foB.pos.slice(), planted: true };
    } else {
      const fsu = (p1 - 0.06) / 0.66;
      const fsq = minJerk(fsu);
      out.feet[sideIdx] = {
        pos: [lerp(foA.pos[0], foB.pos[0], fsq), Math.sin(pi * fsu) * 0.038 * s, lerp(foA.pos[2], foB.pos[2], fsq)],
        yaw: lerpAngle(foA.yaw, foB.yaw, fsq),
        pitch: lerp(0, foB.pitch, fsq),
        toeBend: lerp(0, foB.toeBend, fsq),
        planted: false,
        rocker: 0,
        anklePos: null,
      };
    }
    return out;
  }

  if (progress <= t2) {
    const p2 = (progress - t1) / (t2 - t1);
    const q = minJerk(p2);
    const out = blendPoseSmooth(figure, perchMount, oneFootUp, q);
    if (useCounterHands) {
      const liftArc = Math.sin(pi * p2) * 0.045 * s;
      for (let i = 0; i < 2; i++) out.hands[i].pos[1] += liftArc;
    }
    out.feet[otherIdx] = { ...seated.feet[otherIdx], pos: seated.feet[otherIdx].pos.slice(), planted: true };
    out.feet[sideIdx] = { ...perchMount.feet[sideIdx], pos: outerFloorPos.slice(), planted: true };
    return out;
  }

  const p3 = (progress - t2) / (1 - t2);
  const q3 = minJerk(p3);
  const out = blendPoseSmooth(figure, oneFootUp, seated, q3);
  out.feet[otherIdx] = { ...seated.feet[otherIdx], pos: seated.feet[otherIdx].pos.slice(), planted: true };
  const fa = oneFootUp.feet[sideIdx];
  const fb = seated.feet[sideIdx];
  const aLoc = stageToLocal(r, fa.pos);
  const bLoc = stageToLocal(r, fb.pos);
  const arcEnv = Math.sin(pi * p3);
  const maxClearZ = Math.max(bLoc[2], ctx.table ? ctx.table.nearZ - 0.02 * s : 0.26 * s);
  out.feet[sideIdx] = {
    pos: atPlace(r, lerp(aLoc[0], bLoc[0], q3) + sideSign * 0.12 * s * arcEnv, lerp(aLoc[1], bLoc[1], q3) + 0.12 * s * arcEnv, Math.min(maxClearZ, lerp(aLoc[2], bLoc[2], q3) + 0.04 * s * arcEnv)),
    yaw: lerpAngle(fa.yaw, fb.yaw, q3),
    pitch: lerp(fa.pitch, fb.pitch, q3),
    toeBend: lerp(fa.toeBend, fb.toeBend, q3),
    planted: false,
    rocker: 0,
    anklePos: null,
  };
  return out;
}

export function applyBarStool(figure, opts) {
  return figure.applyPose(poseBarStool(figure, opts));
}

// ── 7. Rocking Chair (Coupled Sitter + `setRock` at Real Period) ─────────────

/**
 * Couples the sitter physically to a rocking chair's `setRock(angle)` at its real seated period.
 * Pelvis, back and forearms ride the moving chair; feet stay planted on the floor with subtle
 * ankle push-off and trunk drive; head counter-stabilises smoothly.
 */
export function poseRocking(figure, {
  piece,
  t = 0,
  amplitude = 0.10,
  period = null,
  damping = 0,
  phase = 0,
  armRest = 'both',
  u = 1,
  angle: explicitAngle = null,
} = {}) {
  if (!piece?.userData?.api?.setRock) {
    throw new TypeError('poseRocking: expected a rocking chair with `userData.api.setRock`');
  }
  const info = piece.userData.info || {};
  const Tperiod = period ?? info.rockPeriodSeated ?? info.rockPeriod ?? 2.45;
  const limit = info.rockLimit ?? 0.2;
  const env = minJerk(clamp(u, 0, 1));

  let angle;
  if (explicitAngle != null) {
    angle = clamp(explicitAngle, -limit, limit);
  } else if (damping > 0) {
    angle = clamp(rockAngle(t, { amplitude, period: Tperiod, zeta: damping, phase }) * env, -limit, limit);
  } else {
    angle = clamp(amplitude * Math.sin((2 * pi * t) / Tperiod + phase) * env, -limit, limit);
  }

  piece.userData.api.setRock(0);
  piece.updateWorldMatrix(true, true);
  const ctx0 = seatContextOf(figure, piece);
  const baseSettled = buildSettledPose(figure, ctx0, { armRest });
  const r0 = ctx0.root;
  const s = figure.dims.scale;
  const d = figure.dims;
  const legFill = 0.94 + 0.06 * figure.build;
  const thighR = 0.076 * legFill * s;
  const shinR = 0.062 * legFill * s;

  const baseFootLocalZ = stageToLocal(r0, baseSettled.feet[0].pos)[2];
  // For shorter sitters (`s < 0.92`), keep balls of feet closer beneath knees so shins stay nearly
  // vertical and knees ride cleanly ABOVE the rising front lip of the seat at peak backward rock!
  const fixedFootZ = s < 0.92
    ? Math.max(ctx0.frontAhead + 0.04 * s, Math.min(baseFootLocalZ, ctx0.frontAhead + 0.055 * s))
    : Math.max(baseFootLocalZ, ctx0.frontAhead + 0.10 * s);
  const footStanceW = Math.abs(stageToLocal(r0, baseSettled.feet[0].pos)[0]);
  const fixedFeetPos = [
    atPlace(r0, -footStanceW, 0, fixedFootZ),
    atPlace(r0, footStanceW, 0, fixedFootZ),
  ];

  // Smooth C-infinity coupling parameters clearing peak backward rock `-amplitude` across all heights.
  const hipRecline = baseSettled.hips.pitch || 0;
  const spineRecline = baseSettled.spine.pitch || 0;
  const shortBoost = s < 0.92 ? 0.058 * s : 0.018 * s;
  const extraDrop = Math.max(shortBoost, (ctx0.frontTopY + thighR + 0.026 * s) - (ctx0.seatY + d.seatDrop));
  const drop = d.seatDrop + Math.max(extraDrop, baseSettled.hips.dy - (ctx0.seatY + d.seatDrop));
  const localDz = baseSettled.hips.dz + (s < 0.92 ? 0.052 * s : 0.024 * s);

  piece.userData.api.setRock(angle);
  piece.updateWorldMatrix(true, true);
  const place = piece.userData.anchors.places[0];
  const seatAnchor = place.children[0] || place;
  const stage = figure.root.parent;
  const liveSeat = stagePointOf(stage, seatAnchor);
  const liveSeatLocal = stageToLocal(r0, [liveSeat.x, liveSeat.y, liveSeat.z]);

  const drive = damping > 0 ? 0 : 0.028 * env * Math.cos((2 * pi * t) / Tperiod + phase);

  const pose = clonePose(baseSettled);
  pose.root = { ...r0 };
  pose.hips.dx = 0;
  pose.hips.dy = liveSeatLocal[1] + drop * Math.cos(angle) - localDz * Math.sin(angle);
  pose.hips.dz = liveSeatLocal[2] + drop * Math.sin(angle) + localDz * Math.cos(angle);
  pose.hips.pitch = hipRecline + angle;
  pose.spine.pitch = spineRecline + drive;
  pose.spineDistribution = makeSpineDist(pose.spine.pitch, 0, 0);
  pose.head.pitch = clamp(-(pose.hips.pitch + pose.spine.pitch) * 0.94, -0.35, 0.58);

  // Subtle ankle push-off lifts knees cleanly with the rising front seat lip on backward rock!
  const basePitch = baseSettled.feet[0].pitch || 0;
  const heelLift = clamp(basePitch + Math.max(0, -angle * (s < 0.92 ? 2.2 : 3.8)), 0, 0.86);
  for (let i = 0; i < 2; i++) {
    const sd = i ? 1 : -1;
    pose.feet[i] = {
      pos: fixedFeetPos[i].slice(),
      yaw: r0.yaw + sd * 0.07,
      pitch: heelLift,
      toeBend: heelLift,
      planted: true,
      rocker: heelLift > 0.02 ? 3 : 2,
      anklePos: null,
    };
  }

  // Forearms & hands ride smoothly on the moving wooden armrests with FIXED C-infinity swivel &
  // forward offset ahead of the rear posts (zero per-frame discrete search -> zero ARM_SPEED spikes!).
  const rests = (anchorsOf(piece)?.rest || []).filter((f) => f.kind === 'forearm' || f.kind === 'elbow');
  for (let i = 0; i < 2; i++) {
    const sd = i ? 1 : -1;
    const wantArm = armRest === 'both' || (armRest === 'right' && i === 0) || (armRest === 'left' && i === 1);
    const frame = wantArm ? rests.find((f) => {
      const wp = anchorPoint(f, _v0.set(0, 0, 0)).clone();
      if (stage) stage.worldToLocal(wp);
      return sd * stageToLocal(r0, [wp.x, wp.y, wp.z])[0] > 0.1;
    }) : null;
    if (frame) {
      const wp = anchorPoint(frame, _v0.set(0, 0, 0)).clone();
      if (stage) stage.worldToLocal(wp);
      const loc = stageToLocal(r0, [wp.x, wp.y, wp.z]);
      const hTarget = clampHandTarget(figure, pose, i, [loc[0], loc[1] + 0.059 * s, loc[2] + 0.21 * s], 0.92);
      const hand = pose.hands[i];
      hand.pos = atPlace(r0, hTarget[0], hTarget[1], hTarget[2]);
      hand.quat = handQuat(r0.yaw, angle * 0.85, -sd * 0.06, 0);
      hand.hold = 1;
      hand.swivel = (figure.standingSwivel != null && Math.abs(figure.standingSwivel - (-0.08)) < 0.05) ? 0.42 : 0.22;
      hand.roll = 0;
      hand.floor = null;
      hand.shape = HAND_PRESETS.rest_flat;
    } else {
      placeHandOnThigh(figure, pose, i, 0.64, { ctx: null, swivel: 0.20, shape: HAND_PRESETS.rest_flat });
    }
  }

  pose.rockState = { angle, period: Tperiod };
  return pose;
}

export function applyRocking(figure, opts) {
  return figure.applyPose(poseRocking(figure, opts));
}

// ── 8. Sharing a Multi-Seat Piece & Shifting Along a Bench ───────────────────

/**
 * Seats two (or more) companions on a multi-seat bench, pew, divan or sofa, turned slightly
 * toward each other without shoulder, arm, or knee overlap (`FIGURE_FIGURE_COLLISION` clean).
 * Returns an array of poses aligned with `figures`.
 */
export function poseBenchShare(figures, {
  piece,
  places = null,
  turn = 0.20,
  u = 1,
  armRest = 'outer',
} = {}) {
  const list = Array.isArray(figures) ? figures : [figures];
  const allPlaces = piece?.userData?.anchors?.places || [];
  if (list.length < 2) throw new RangeError('poseBenchShare: expected at least two figures');
  if (allPlaces.length < 2) throw new RangeError('poseBenchShare: piece needs at least two sitter places');

  let chosen = places;
  if (!chosen) {
    const maxScale = Math.max(...list.map((f) => f.dims.scale));
    const minSep = Math.max(FIGURE_WIDTH + 0.14, 0.72 * maxScale);
    if (list.length === 2) {
      let best = [0, allPlaces.length - 1];
      let bestSpan = Infinity;
      for (let a = 0; a < allPlaces.length; a++) {
        for (let b = a + 1; b < allPlaces.length; b++) {
          const sep = allPlaces[a].position.distanceTo(allPlaces[b].position);
          if (sep >= minSep && sep < bestSpan) {
            bestSpan = sep;
            best = [a, b];
          }
        }
      }
      chosen = best;
    } else {
      chosen = list.map((_, i) => Math.min(allPlaces.length - 1, i));
    }
  }

  const k = clamp(u, 0, 1);
  const ctxs = list.map((fig, idx) => seatContextOf(fig, piece, { placeIndex: chosen[idx] }));
  const meanX = ctxs.reduce((acc, c) => acc + c.placeX, 0) / ctxs.length;

  return list.map((fig, idx) => {
    const ctx = ctxs[idx];
    const isRightSide = ctx.placeX < meanX;
    const turnDir = isRightSide ? 1 : -1;
    const outerArm = armRest === 'outer' ? (isRightSide ? 'right' : 'left') : armRest;
    const base = buildSettledPose(fig, ctx, { armRest: outerArm });
    if (k <= 0) return base;

    const target = clonePose(base);
    const s = fig.dims.scale;
    const r = ctx.root;
    const effTurn = clamp(turn, 0, 0.36);

    // Shift slightly away from close pew ends/side arms so outer arm clears solid end boards cleanly.
    const outerLimit = isRightSide ? ctx.clearRightX : ctx.clearLeftX;
    const tightEnd = Number.isFinite(outerLimit) && Math.abs(outerLimit) < 0.34 * s;
    const wantDx = tightEnd
      ? base.hips.dx + turnDir * 0.055 * s
      : base.hips.dx - turnDir * 0.012 * s;
    target.hips.dx = wantDx;
    target.hips.yaw = turnDir * effTurn * 0.28;
    target.spine.yaw = turnDir * effTurn * 0.38;
    target.spineDistribution = makeSpineDist(target.spine.pitch, target.spine.yaw, target.spine.roll);
    target.head.yaw = turnDir * effTurn * 0.65;
    target.head.roll = -turnDir * 0.03;

    const isBackSolid = (sol) => sol.maxY > Math.max(ctx.seatY, ctx.frontTopY) + 0.03 * s && sol.maxZ < 0.05 && !/deck/i.test(sol.name);
    const tc = predictTorsoCapsulesLocal(fig, target);
    const cThor = capsuleClearanceAgainst(...tc.thoraxA, ...tc.thoraxB, tc.thoraxR, ctx.solids, isBackSolid).clearance;
    if (cThor < 0.005 * s) {
      target.hips.dz += (0.006 * s - cThor);
    }

    // Re-place BOTH hands on the final turned pose once, then C2-blend cleanly from `base -> target`.
    const innerIdx = isRightSide ? 1 : 0;
    const outerIdx = 1 - innerIdx;
    const relaxedBench = fig.standingSwivel != null && Math.abs(fig.standingSwivel - (-0.08)) < 0.05;
    placeHandOnThigh(fig, target, innerIdx, 0.64, { ctx, swivel: relaxedBench ? 0.0 : 0.20, shape: HAND_PRESETS.rest_flat });
    const outerRest = (!tightEnd && (outerArm === 'both' || outerArm === (outerIdx === 0 ? 'right' : 'left'))) ? ctx.armRests[outerIdx] : null;
    if (outerRest && outerRest.y <= target.hips.dy + 0.34 * s && Math.abs(outerRest.x - target.hips.dx) <= 0.44 * s) {
      placeHandOnSupport(fig, target, ctx, outerIdx, [outerRest.x, outerRest.y, clamp(target.hips.dz + 0.26 * s, outerRest.z - outerRest.depth * 0.2, outerRest.z + outerRest.depth * 0.45)], outerRest.y, {
        localYaw: turnDir * 0.06,
        shape: HAND_PRESETS.rest_flat,
      });
    } else {
      placeHandOnThigh(fig, target, outerIdx, 0.64, { ctx, swivel: relaxedBench ? 0.0 : 0.35, shape: HAND_PRESETS.rest_flat });
    }

    for (let i = 0; i < 2; i++) {
      const sd = i ? 1 : -1;
      target.feet[i].yaw = r.yaw + sd * 0.06 + turnDir * effTurn * 0.22;
    }
    ensureLegsClear(fig, target, ctx);
    if (k >= 1) return target;
    return blendSeatedStep(fig, base, target, k, { lift: 0.016 });
  });
}

export function applyBenchShare(figures, opts) {
  const poses = poseBenchShare(figures, opts);
  for (let i = 0; i < figures.length; i++) figures[i].applyPose(poses[i]);
  return poses;
}

/**
 * Smoothly shifts one seated figure sideways along a bench, pew, divan or sofa from `fromPlace`
 * to `toPlace`. Glides the pelvis smoothly on one continuous minimum-jerk curve while alternating
 * small front-cleared foot steps directly beneath the moving hips (zero skate, zero seat clip!).
 */
export function poseBenchShift(figure, {
  piece,
  fromPlace = 0,
  toPlace = 1,
  u = 1,
  armRest = 'none',
} = {}) {
  const ctxA = seatContextOf(figure, piece, { placeIndex: fromPlace });
  const ctxB = seatContextOf(figure, piece, { placeIndex: toPlace });
  const poseA = buildSettledPose(figure, ctxA, { armRest });
  const poseB = buildSettledPose(figure, ctxB, { armRest });

  const k = clamp(u, 0, 1);
  if (k <= 0) return poseA;
  if (k >= 1) return poseB;

  const s = figure.dims.scale;
  const rA = ctxA.root;
  const deltaLocal = stageToLocal(rA, [ctxB.seat.x, ctxB.seat.floorY, ctxB.seat.z]);
  const distX = Math.abs(deltaLocal[0]);
  const movingLeft = deltaLocal[0] >= 0;
  const leadFoot = movingLeft ? 1 : 0;
  const trailFoot = 1 - leadFoot;

  // Single continuous C2 hip glide across `[0.06..0.94]` keeps peak `ROOT_SPEED` < 1.0 m/s and
  // `ROOT_ACCEL` < 3.0 m/s^2 across even wide 1.2 m shifts!
  const uRoot = minJerk(clamp((k - 0.06) / 0.88, 0, 1));
  const out = blendPoseSmooth(figure, poseA, poseB, uRoot);

  const globalEnv = Math.sin(pi * k);
  const earlyLift = Math.sin(pi * clamp(k, 0, 1));
  const dyBoost = 0.068 * s * Math.pow(earlyLift, 0.65);
  const dzBoost = 0.105 * s * globalEnv;
  out.hips.dy += dyBoost;
  out.hips.dz += dzBoost;
  out.spine.pitch += 0.12 * globalEnv;
  out.spineDistribution = makeSpineDist(out.spine.pitch, out.spine.yaw || 0, out.spine.roll || 0);
  out.head.pitch -= 0.07 * globalEnv;
  // Carry hands forward & up with the scooting thighs so elbows never trail back into the bench rail!
  const fx = Math.sin(rA.yaw), fz = Math.cos(rA.yaw);
  for (let i = 0; i < 2; i++) {
    out.hands[i].pos[0] += fx * dzBoost;
    out.hands[i].pos[1] += dyBoost;
    out.hands[i].pos[2] += fz * dzBoost;
  }

  // Compute N alternating foot-step cycles staying tightly synced with `uRoot` and strictly ahead of seat lip!
  const numSteps = Math.max(2, Math.ceil(distX / (0.26 * s)));
  const footAt = (i, frac) => {
    const fa = poseA.feet[i];
    const fb = poseB.feet[i];
    const aLoc = stageToLocal(rA, fa.pos);
    const bLoc = stageToLocal(rA, fb.pos);
    const midZBoost = frac > 1e-4 && frac < 1 - 1e-4 ? 0.095 * s : 0;
    return {
      pos: atPlace(rA, lerp(aLoc[0], bLoc[0], frac), lerp(aLoc[1], bLoc[1], frac), lerp(aLoc[2], bLoc[2], frac) + midZBoost),
      yaw: lerpAngle(fa.yaw, fb.yaw, frac),
      pitch: lerp(fa.pitch, fb.pitch, frac),
      toeBend: lerp(fa.toeBend, fb.toeBend, frac),
      planted: true,
      rocker: 2,
      anklePos: null,
    };
  };

  // Sync foot steps tightly to `uRoot` inside `[0.06..0.94]` so lead foot NEVER runs 30 cm ahead of stationary hips!
  const evalSteppingFoot = (footIdx, isLead) => {
    const span = 0.88 / numSteps;
    for (let c = 0; c < numSteps; c++) {
      const cStart = 0.06 + c * span;
      const w0 = isLead ? cStart : cStart + span * 0.46;
      const w1 = isLead ? cStart + span * 0.46 : cStart + span * 0.94;
      const f0 = minJerk(c / numSteps);
      const f1 = minJerk((c + 1) / numSteps);
      if (k <= w0) return footAt(footIdx, f0);
      if (k < w1) {
        const su = (k - w0) / (w1 - w0);
        const sq = minJerk(su);
        const fa = footAt(footIdx, f0);
        const fb = footAt(footIdx, f1);
        const aLoc = stageToLocal(rA, fa.pos);
        const bLoc = stageToLocal(rA, fb.pos);
        const arc = Math.sin(pi * su);
        return {
          pos: atPlace(rA, lerp(aLoc[0], bLoc[0], sq), arc * 0.055 * s, lerp(aLoc[2], bLoc[2], sq) + arc * 0.075 * s),
          yaw: lerpAngle(fa.yaw, fb.yaw, sq),
          pitch: lerp(fa.pitch, fb.pitch, sq),
          toeBend: lerp(fa.toeBend, fb.toeBend, sq),
          planted: false,
          rocker: 0,
          anklePos: null,
        };
      }
    }
    return footAt(footIdx, 1);
  };

  out.feet[leadFoot] = evalSteppingFoot(leadFoot, true);
  out.feet[trailFoot] = evalSteppingFoot(trailFoot, false);

  for (let i = 0; i < 2; i++) {
    out.hands[i].pos[1] += 0.018 * s * globalEnv * globalEnv;
  }
  return out;
}

export function applyBenchShift(figure, opts) {
  return figure.applyPose(poseBenchShift(figure, opts));
}

// ── 9. Living Seated Idle Across All Postures ────────────────────────────────

/**
 * Layers restrained living motion (asymmetric breathing, dwell gaze, infrequent slow weight
 * shifts, and optional long-interval leg re-crossing) onto any seated posture through the
 * existing `idle_engine.js` system. Rested hands and planted feet stay pinned without slip.
 */
export function posePostureIdle(figure, base, t, options = {}) {
  const {
    preset = 'seated_solitude',
    amp = 0.72,
    backSupported = true,
    recross = null,
    loopPeriod = null,
    seed = figure.name,
  } = options;
  if (!Object.hasOwn(IDLE_PRESETS, preset) || IDLE_PRESETS[preset].posture === 'standing') {
    throw new RangeError(`posePostureIdle: expected a seated or shared idle preset (got "${preset}")`);
  }

  let activeBase = base;
  if (recross && recross.piece && ['crossed_knee', 'crossed_ankle', 'ankle_on_knee'].includes(recross.style)) {
    const rawPeriod = Math.max(16, recross.period ?? 32);
    const period = loopPeriod > 0
      ? loopPeriod / Math.max(2, 2 * Math.round(loopPeriod / (2 * rawPeriod)))
      : rawPeriod;
    const swapDur = Math.min(period * 0.45, Math.max(2.8, recross.swapSeconds ?? 3.4));
    const tv = loopPeriod > 0 ? (((t % loopPeriod) + loopPeriod) % loopPeriod) : t;
    const cell = Math.floor(tv / period);
    const age = tv - cell * period;
    const startSwap = period - swapDur;
    const curSide = (((cell % 2) + 2) % 2) === 0 ? 'right' : 'left';
    const nextSide = curSide === 'right' ? 'left' : 'right';
    const rcCtx = recross.context || seatContextOf(figure, recross.piece, { placeIndex: recross.placeIndex ?? 0 });
    if (age <= startSwap) {
      activeBase = poseLounge(figure, { context: rcCtx, style: recross.style, side: curSide, u: 1 });
    } else {
      const w = clamp((age - startSwap) / swapDur, 0, 1);
      if (w < 0.5) {
        activeBase = poseLounge(figure, { context: rcCtx, style: recross.style, side: curSide, u: 1 - 2 * w });
      } else {
        activeBase = poseLounge(figure, { context: rcCtx, style: recross.style, side: nextSide, u: 2 * w - 1 });
      }
    }
  }

  const profile = evalIdleProfile(preset, t, { seed, loopPeriod, amp, ...options, scale: figure.scale });
  if (backSupported && profile.torso.pitch < 0) {
    profile.torso.pitch = 0;
    if (profile.spineDistribution) {
      profile.spineDistribution.lumbar.pitch = Math.max(0, profile.spineDistribution.lumbar.pitch);
      profile.spineDistribution.thoracic.pitch = Math.max(0, profile.spineDistribution.thoracic.pitch);
    }
  }
  const pose = withIdle(activeBase, profile);
  const s = figure.scale;

  const { primary, primaryVariant, secondary } = profile.habits;
  const shift = primary * (2 * primaryVariant - 1) * clamp(amp, 0, 1);
  pose.hips.dx = (activeBase.hips.dx || 0) + 0.010 * s * shift;
  pose.hips.roll = (activeBase.hips.roll || 0) + 0.014 * shift;
  const fwdShift = backSupported ? Math.max(0, secondary) * 0.008 * s : secondary * 0.009 * s;
  pose.hips.dz = (activeBase.hips.dz || 0) + fwdShift;
  pose.spine.roll -= 0.010 * shift;
  if (pose.spineDistribution) {
    pose.spineDistribution.thoracic.roll -= 0.010 * shift;
  }
  pose.head.roll -= 0.009 * shift;
  pose.head.pitch -= 0.012 * secondary * clamp(amp, 0, 1);

  return pose;
}

export function applyPostureIdle(figure, base, t, options = {}) {
  return figure.applyPose(posePostureIdle(figure, base, t, options));
}

// ── 10. Unexempted Body-to-Seat Contact & Posture Audit ──────────────────────

/**
 * Audits body-to-seat contact WITHOUT the self-chair leg/arm exemption in `collision_gates.js`.
 * Temporarily neutralises `furniture.kind = 'chair'` on `piece` (restored in `finally`) so EVERY
 * capsule (`head`, `torsoUpper`, `upperArm`, `forearm`, `hand`, `thigh`, `shin`, `foot`) is
 * checked against EVERY solid of `piece` and any paired furniture in `root`.
 *
 * `torsoLower` is allowed ONLY on the horizontal seat support surface directly below the pelvis
 * (`sol.maxY <= seatY + 0.045 * s`, reflecting `RIG.seatDrop = 0.082 < torsoLower.r = 0.106`);
 * any `torsoLower` hit into a backrest, arm or wrap solid is reported as a violation.
 */
export function auditSeatContact(root, figure, piece, {
  placeIndex = 0,
  recline = false,
  requireBackContact = false,
  maxBackGap = 0.085,
  expectedFootY = null,
  checkPelvisGround = false,
  meshNarrowphase = false,
} = {}) {
  root.updateMatrixWorld(true);
  const tag = piece?.userData?.nx?.furniture;
  if (!tag) throw new TypeError('auditSeatContact: piece has no tagged furniture metadata');

  const savedKind = tag.kind;
  const savedSolids = tag.solids;
  const articulated = isPieceArticulated(piece);
  const split = articulated ? splitArticulatedSolids(piece) : null;
  const sub = split?.sub || null;
  const savedSubNx = sub ? sub.userData.nx : undefined;
  let colReport;
  try {
    tag.kind = 'furniture';
    if (sub && split.subSolids.length) {
      // Tag the moving child node with its own tight sub-local OBBs so `auditCollisions` transforms
      // every rotating seat/slat/band/recliner rigidly via `sub.matrixWorld` with ZERO AABB bloat!
      tag.solids = split.baseSolids;
      sub.userData.nx = {
        ...(savedSubNx || {}),
        furniture: { id: tag.id, kind: 'furniture', solids: split.subSolids },
      };
    }
    colReport = auditCollisions(root, { figureMeshNarrowphase: meshNarrowphase });
  } finally {
    tag.kind = savedKind;
    tag.solids = savedSolids;
    if (sub) {
      if (savedSubNx === undefined) delete sub.userData.nx;
      else sub.userData.nx = savedSubNx;
    }
  }

  const ctx = seatContextOf(figure, piece, { placeIndex, recline });
  const s = figure.dims.scale;
  const seatTopWorldY = ctx.root.y + Math.max(ctx.seatY, ctx.frontTopY);
  const solidsByName = new Map();
  for (const sol of ctx.solids) {
    const arr = solidsByName.get(sol.name) || [];
    arr.push(sol);
    solidsByName.set(sol.name, arr);
  }

  const violations = [];
  const capsuleHits = [];
  for (const v of colReport.violations) {
    if (v.code !== 'FIGURE_SOLID_COLLISION') {
      violations.push(v);
      continue;
    }
    if (v.ids?.[0] !== figure.name) continue;
    // Allow ONLY `torsoLower` resting vertically onto the horizontal seat deck beneath the pelvis.
    if (v.part === 'torsoLower' && v.ids?.[1] === tag.id) {
      const candidates = solidsByName.get(v.solid) || [];
      const isSeatDeck = candidates.some((sol) =>
        sol.maxY <= Math.max(ctx.seatY, ctx.frontTopY) + 0.045 * s &&
        sol.maxZ > -0.08 &&
        !/back|roll|wrap|quilt|slat|crest|arm|bolster|tube/i.test(v.solid),
      );
      if (isSeatDeck) continue;
    }
    capsuleHits.push(v);
    violations.push(v);
  }

  let backGap = null;
  if (figure.pose && (ctx.backRest || ctx.backHeight != null)) {
    const thorMidW = _v1.set(0, 0.14, -0.122).applyMatrix4(figure.thoracic.matrixWorld).applyMatrix4(ctx.worldToPlace);
    const thorHighW = _v2.set(0, 0.24, -0.122).applyMatrix4(figure.thoracic.matrixWorld).applyMatrix4(ctx.worldToPlace);
    const lumW = _v3.set(0, 0.08, -0.106).applyMatrix4(figure.lumbar.matrixWorld).applyMatrix4(ctx.worldToPlace);

    let bestGap = Infinity;
    for (const pt of [thorMidW, thorHighW, lumW]) {
      const fz = ctx.backFaceZAt(pt.y);
      if (fz != null) bestGap = Math.min(bestGap, pt.z - fz);
    }
    if (Number.isFinite(bestGap)) {
      backGap = bestGap;
      if (requireBackContact && bestGap > maxBackGap * s) {
        violations.push({
          code: 'MISSING_BACK_CONTACT',
          ids: [figure.name, tag.id],
          measured: bestGap,
          required: maxBackGap * s,
          message: `${figure.name} back stands ${(bestGap * 1000).toFixed(1)} mm in front of ${tag.id} backrest (limit ${(maxBackGap * s * 1000).toFixed(1)} mm)`,
        });
      }
    }
  }

  const hipWorldY = figure.hips.getWorldPosition(_v0.set(0, 0, 0)).y;
  const pelvisGap = hipWorldY - 0.106 * s - seatTopWorldY;
  if (checkPelvisGround && (pelvisGap > 0.045 * s || pelvisGap < -0.055 * s)) {
    violations.push({
      code: 'PELVIS_SEAT_GAP',
      ids: [figure.name, tag.id],
      measured: pelvisGap,
      required: 0,
      message: `${figure.name} pelvis vertical offset is ${(pelvisGap * 1000).toFixed(1)} mm from ${tag.id} seat surface`,
    });
  }

  const footErrors = [];
  if (expectedFootY != null) {
    for (let i = 0; i < 2; i++) {
      const ft = figure.state.feet[i];
      if (!ft.planted) continue;
      const err = Math.abs(ft.soleY - expectedFootY);
      footErrors.push(err);
      if (err > 0.0025) {
        violations.push({
          code: 'FOOT_SUPPORT_GAP',
          ids: [figure.name, tag.id],
          part: i ? 'footL' : 'footR',
          measured: err,
          required: 0.002,
          message: `${figure.name} foot ${i} sole sits ${(err * 1000).toFixed(1)} mm off expected support y=${expectedFootY.toFixed(3)}`,
        });
      }
    }
  }

  return {
    ok: violations.length === 0,
    violations,
    capsuleHits,
    backGap,
    pelvisGap,
    footErrors,
  };
}

export const SEAT_POSTURE_CATALOG = Object.freeze({
  seatContextOf,
  poseSettleBack,
  applySettleBack,
  poseSitAndSettle,
  applySitAndSettle,
  poseLounge,
  applyLounge,
  poseChaiseRecline,
  applyChaiseRecline,
  poseFloorSeat,
  applyFloorSeat,
  poseBarStool,
  applyBarStool,
  poseRocking,
  applyRocking,
  poseBenchShare,
  applyBenchShare,
  poseBenchShift,
  applyBenchShift,
  posePostureIdle,
  applyPostureIdle,
  auditSeatContact,
});
