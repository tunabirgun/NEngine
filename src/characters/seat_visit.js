/**
 * NEngine Seat Visit Planner (`planSeatVisit`, `applySeatVisit`)
 *
 * Composes a complete, frame-pure, seek-safe seated visit from existing NEngine planners:
 *   1. Approach & Gaze  — collision-free curved walk (`planWalk`) to a clear turn spot in front
 *                         of the seat, with smooth `lookAt` glance toward the seat before arriving.
 *   2. Turn & Back-In   — smooth in-place step turn (`planTurnInPlace`, heading <= 185 deg/s) to
 *                         face away from the seat, stepping cleanly back to the seat front edge
 *                         (`planFootSteps`) with a brief natural pause by default or smooth
 *                         `overlap` (`0..1`) into lowering.
 *   3. Lower & Settle   — eccentric braking stand-to-sit (`poseStandToSit`, trunk lean 30–35 deg)
 *                         onto the seat front edge, settling into `planSitting()`'s base posture
 *                         while progressively pressing soft cushions (`pressSeat()`).
 *   4. Living Stay      — evaluates `planSitting()` during `stay` (supporting leg-crossing changes
 *                         and subtle weight shifts).
 *   5. Uncross & Prep   — ALWAYS calls `uncross()` so both feet plant flat on the floor and draw
 *                         back under the seat edge BEFORE hips lift.
 *   6. Rise             — forward trunk lean 35–40 deg (`poseSitStand`), clean hip lift with
 *                         viscoelastic cushion rebound, unfolding directly into step 1.
 *   7. Departure Walk   — collision-free walk (`planWalk`) to `to`.
 *
 * Returns `{ ok: true, duration, phases, pose(t, out), seatPlan, pressSeat(t, opts), ... }`
 * or a structured refusal `{ ok: false, reason }` whenever the seat/figure/approach is blocked
 * or physically impossible. Zero pelvis jump > 2.0 mm across every phase boundary and bit-exact
 * Forward / Reverse / Shuffled seek parity.
 */

import * as T from '../core/three.js';
import { clamp, lerp, lerpAngle, wrapAngle, DEG } from '../core/math.js';
import { minJerk } from '../kinematics/index.js';
import { prepareSoft } from '../library/soft_press.js';
import { createPoseBuffer, clonePoseInto, materializeSpineDistribution, GAZE_LETS_GO, GAZE_FADE } from './pose_schema.js';
import { blendHandShape, clonePose, legJoints } from './figures.js';
import { restClothes } from './clothing.js';
import { createBodyOutline, armDepth, clearArms } from './body_outline.js';
import { planFootSteps, planTurnInPlace } from './foot_steps.js';
import { planWalk, seatSpecOf, poseStandToSit, poseSitStand, poseTurnHeadGaze } from './motions.js';
import { resolveWalkManner } from './walk_manner.js';
// Import `sitting.js` before `sitting_legs.js` to match `characters/index.js` module init order.
import { SITTING_WAYS, planSitting, uncross } from './sitting.js';
import { normalizeSeat } from './sitting_legs.js';
import { isSoftSeat, pressSeat as pressSeatSoft } from './seat_softness.js';
import { blendPoseSmart } from './transitions.js';
import { auditBodies } from '../validation/body_gate.js';

const PI = Math.PI;
const { abs, cos, hypot, max, min, sin } = Math;

export const SEAT_VISIT_PHASES = Object.freeze([
  'approach',
  'turn',
  'lower',
  'stay',
  'uncross',
  'rise',
  'depart',
]);

export const SEAT_VISIT_DEFAULTS = Object.freeze({
  stay: 4.5,
  overlap: 0,
  pause: 0.24,
  pace: 'usual',
  fps: 60,
  sitTrunkLeanDeg: 33,
  riseTrunkLeanDeg: 38,
  standToSitSeconds: 1.95,
  sitToStandSeconds: 1.65,
  riseDepartOverlap: 0.36,
  approachDistanceFallback: 1.8,
  departDistanceFallback: 1.6,
});

const _box0 = new T.Box3();
const _box1 = new T.Box3();
const _m0 = new T.Matrix4();
const _m1 = new T.Matrix4();
const _m2 = new T.Matrix4();
const _outlineCache = new WeakMap();

const smooth5 = (u) => {
  const c = u <= 0 ? 0 : u >= 1 ? 1 : u;
  return c * c * c * (10 + c * (6 * c - 15));
};

function bodyOutlineFor(figure) {
  let out = _outlineCache.get(figure);
  if (!out) {
    out = createBodyOutline(figure);
    _outlineCache.set(figure, out);
  }
  return out;
}

// ── Coordinate & Geometry Helpers ────────────────────────────────────────────

function stageToPlaceXZ(root, wx, wz) {
  const dx = wx - root.x;
  const dz = wz - root.z;
  const cs = cos(root.yaw || 0);
  const sn = sin(root.yaw || 0);
  return [dx * cs - dz * sn, dx * sn + dz * cs];
}

function placeToStageXZ(root, lx, lz) {
  const cs = cos(root.yaw || 0);
  const sn = sin(root.yaw || 0);
  return [root.x + lx * cs + lz * sn, root.z - lx * sn + lz * cs];
}

function worldPelvisOf(pose) {
  const r = pose.root;
  const h = pose.hips || {};
  const cs = cos(r.yaw || 0);
  const sn = sin(r.yaw || 0);
  const dx = h.dx || 0;
  const dy = h.dy || 0;
  const dz = h.dz || 0;
  return [
    r.x + dx * cs + dz * sn,
    (r.y || 0) + dy,
    r.z - dx * sn + dz * cs,
  ];
}

/**
 * Re-expresses `pose` in `targetRoot` `(x, y, z)` coordinates while preserving the EXACT world
 * pelvis position, feet, hands, and orientation. Prevents `blendPoseSmart` channel stagger
 * (`w.root` vs `w.hips`) from surging world pelvis when blending two poses that use different
 * root origins (e.g., `planTurnInPlace` rooted at `standPoint` vs `poseStandToSit` rooted at `seat`).
 */
function reframePoseToRoot(pose, targetRoot, out) {
  clonePoseInto(out, pose);
  const pel = worldPelvisOf(pose);
  const yaw = pose.root.yaw || 0;
  const dxW = pel[0] - targetRoot.x;
  const dzW = pel[2] - targetRoot.z;
  const cs = cos(yaw);
  const sn = sin(yaw);
  out.root.x = targetRoot.x;
  out.root.y = targetRoot.y || 0;
  out.root.z = targetRoot.z;
  out.hips.dx = dxW * cs - dzW * sn;
  out.hips.dy = pel[1] - (targetRoot.y || 0);
  out.hips.dz = dxW * sn + dzW * cs;
  return out;
}

function parseStagePoint(pt, floorY) {
  if (pt == null) return null;
  if (Array.isArray(pt)) {
    if (pt.length === 2 && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
      return { x: pt[0], y: floorY, z: pt[1], yaw: null };
    }
    if (pt.length >= 3 && Number.isFinite(pt[0]) && Number.isFinite(pt[1]) && Number.isFinite(pt[2])) {
      return { x: pt[0], y: pt[1], z: pt[2], yaw: null };
    }
    return null;
  }
  if (typeof pt === 'object' && Number.isFinite(pt.x) && Number.isFinite(pt.z)) {
    return {
      x: pt.x,
      y: Number.isFinite(pt.y) ? pt.y : floorY,
      z: pt.z,
      yaw: Number.isFinite(pt.yaw) ? pt.yaw : null,
    };
  }
  return null;
}

/** Measures the full seat piece bounding box in place-local coordinates (`+Z` forward, `+X` left). */
function measureSeatPlaceBounds(figure, seat, placeRoot, norm) {
  let minX = -(norm.half || 0.25);
  let maxX = norm.half || 0.25;
  let minZ = norm.backZ ?? -0.25;
  let maxZ = norm.front ?? 0.25;

  if (seat?.isObject3D) {
    seat.updateWorldMatrix(true, true);
    const stage = figure?.root?.parent || null;
    const stageW = stage ? stage.matrixWorld : _m0.identity();
    const worldToPlace = _m1.copy(stageW)
      .multiply(_m2.makeRotationY(placeRoot.yaw || 0).setPosition(placeRoot.x, placeRoot.y || 0, placeRoot.z))
      .invert();

    _box0.makeEmpty();
    seat.traverse((o) => {
      if (!o.isMesh || !o.visible || !o.geometry?.attributes?.position) return;
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      _box1.copy(o.geometry.boundingBox).applyMatrix4(_m0.multiplyMatrices(worldToPlace, o.matrixWorld));
      _box0.union(_box1);
    });
    if (!_box0.isEmpty()) {
      minX = min(minX, _box0.min.x);
      maxX = max(maxX, _box0.max.x);
      minZ = min(minZ, _box0.min.z);
      maxZ = max(maxZ, _box0.max.z);
    }
  }
  return { minX, maxX, minZ, maxZ };
}

function pointInsideBox2D(x, z, box, padX, padZBack, padZFront) {
  return (
    x >= box.minX - padX
    && x <= box.maxX + padX
    && z >= box.minZ - padZBack
    && z <= box.maxZ + padZFront
  );
}

/** Tests whether 2D segment `(ax, az) -> (bx, bz)` intersects an axis-aligned rectangle. */
function segmentIntersectsRect(ax, az, bx, bz, rMinX, rMaxX, rMinZ, rMaxZ) {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dz = bz - az;
  const checks = [
    [-dx, ax - rMinX],
    [dx, rMaxX - ax],
    [-dz, az - rMinZ],
    [dz, rMaxZ - az],
  ];
  for (let i = 0; i < 4; i++) {
    const p = checks[i][0];
    const q = checks[i][1];
    if (abs(p) < 1e-12) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return t0 <= t1;
}

/** Extracts place-local obstacle boxes from optional `opts.obstacles`. */
function parseObstacleBoxes(obstacles, figure, placeRoot) {
  if (!Array.isArray(obstacles) || obstacles.length === 0) return [];
  const stage = figure?.root?.parent || null;
  const stageW = stage ? stage.matrixWorld : _m0.identity();
  const worldToPlace = _m1.copy(stageW)
    .multiply(_m2.makeRotationY(placeRoot.yaw || 0).setPosition(placeRoot.x, placeRoot.y || 0, placeRoot.z))
    .invert();
  const out = [];
  for (let i = 0; i < obstacles.length; i++) {
    const ob = obstacles[i];
    if (!ob) continue;
    if (ob.isObject3D) {
      ob.updateWorldMatrix(true, true);
      _box0.makeEmpty();
      ob.traverse((o) => {
        if (!o.isMesh || !o.visible || !o.geometry?.attributes?.position) return;
        if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
        _box1.copy(o.geometry.boundingBox).applyMatrix4(_m0.multiplyMatrices(worldToPlace, o.matrixWorld));
        _box0.union(_box1);
      });
      if (!_box0.isEmpty()) {
        out.push({ minX: _box0.min.x, maxX: _box0.max.x, minZ: _box0.min.z, maxZ: _box0.max.z });
      }
    } else if (Number.isFinite(ob.minX) && Number.isFinite(ob.maxX) && Number.isFinite(ob.minZ) && Number.isFinite(ob.maxZ)) {
      const corners = [
        stageToPlaceXZ(placeRoot, ob.minX, ob.minZ),
        stageToPlaceXZ(placeRoot, ob.maxX, ob.minZ),
        stageToPlaceXZ(placeRoot, ob.minX, ob.maxZ),
        stageToPlaceXZ(placeRoot, ob.maxX, ob.maxZ),
      ];
      out.push({
        minX: min(corners[0][0], corners[1][0], corners[2][0], corners[3][0]),
        maxX: max(corners[0][0], corners[1][0], corners[2][0], corners[3][0]),
        minZ: min(corners[0][1], corners[1][1], corners[2][1], corners[3][1]),
        maxZ: max(corners[0][1], corners[1][1], corners[2][1], corners[3][1]),
      });
    }
  }
  return out;
}

/**
 * Builds collision-free stage waypoints from `startL` to `endL` in place-local coordinates,
 * routing generously around the seat's footprint, armrests, and front overhang.
 */
function buildClearRoute(placeRoot, seatBounds, startL, endL, scale, build, { depart = false, floorY = 0 } = {}) {
  const personR = 0.29 * scale * max(1, build);
  const keepMinX = seatBounds.minX - personR - 0.16 * scale;
  const keepMaxX = seatBounds.maxX + personR + 0.16 * scale;
  const keepMinZ = seatBounds.minZ - personR - 0.16 * scale;
  const corridorZ = max(
    (depart ? startL[1] : endL[1]) + 0.42 * scale,
    seatBounds.maxZ + personR + 0.28 * scale,
  );
  const anchorX = depart ? startL[0] : endL[0];
  const anchorZ = depart ? startL[1] : endL[1];

  const localPts = [];
  const pushUnique = (lx, lz) => {
    const prev = localPts[localPts.length - 1];
    if (prev && hypot(lx - prev[0], lz - prev[1]) < 0.08 * scale) return;
    localPts.push([lx, lz]);
  };

  if (!depart) {
    pushUnique(startL[0], startL[1]);
    const directHitsSeat = segmentIntersectsRect(
      startL[0], startL[1], anchorX, anchorZ,
      seatBounds.minX - personR * 0.90,
      seatBounds.maxX + personR * 0.90,
      seatBounds.minZ - personR * 0.90,
      seatBounds.maxZ + 0.12 * scale,
    );
    const sideApproach = abs(startL[0] - anchorX) > 0.30 * scale && startL[1] < corridorZ + 0.14 * scale;

    if (directHitsSeat || sideApproach || startL[1] < anchorZ + 0.08 * scale) {
      const goRight = startL[0] < anchorX;
      const sideX = goRight ? min(startL[0], keepMinX) : max(startL[0], keepMaxX);
      if (startL[1] < seatBounds.minZ - 0.05 * scale) {
        pushUnique(sideX, min(startL[1], keepMinZ));
        pushUnique(sideX, corridorZ);
      } else if (startL[1] < corridorZ - 0.06 * scale) {
        // Choose one smooth detour waypoint that keeps both legs >= 0.65 m and avoids > 95 deg hairpins.
        const midX = goRight
          ? min(lerp(startL[0], anchorX, 0.48), min(anchorX - 0.55 * scale, keepMinX + 0.08 * scale))
          : max(lerp(startL[0], anchorX, 0.48), max(anchorX + 0.55 * scale, keepMaxX - 0.08 * scale));
        const detZ = max(corridorZ, startL[1] + 0.35 * scale);
        if (hypot(midX - startL[0], detZ - startL[1]) >= 0.60 * scale) {
          pushUnique(midX, detZ);
        }
      } else if (directHitsSeat) {
        pushUnique(lerp(startL[0], anchorX, 0.50), corridorZ);
      }
    }
    pushUnique(anchorX, anchorZ);
  } else {
    pushUnique(anchorX, anchorZ);
    const directHitsSeat = segmentIntersectsRect(
      anchorX, anchorZ, endL[0], endL[1],
      seatBounds.minX - personR * 0.90,
      seatBounds.maxX + personR * 0.90,
      seatBounds.minZ - personR * 0.90,
      seatBounds.maxZ + 0.12 * scale,
    );
    const needsLead = directHitsSeat || endL[1] < corridorZ + 0.05 * scale;
    if (needsLead) {
      pushUnique(anchorX, corridorZ);
      if (endL[1] < seatBounds.maxZ + personR * 0.70) {
        const goRight = endL[0] < anchorX;
        const sideX = goRight ? min(endL[0], keepMinX) : max(endL[0], keepMaxX);
        pushUnique(sideX, corridorZ);
        if (endL[1] < seatBounds.minZ) {
          pushUnique(sideX, min(endL[1], keepMinZ));
        }
      }
    }
    pushUnique(endL[0], endL[1]);
  }

  localPts[localPts.length - 1] = [endL[0], endL[1]];
  if (localPts.length === 1) localPts.push([endL[0], endL[1]]);

  return localPts.map(([lx, lz]) => {
    const [sx, sz] = placeToStageXZ(placeRoot, lx, lz);
    return [sx, floorY, sz];
  });
}

// ── Seated-Safe Pose Transition & Smooth Arm-Clearance Helpers ───────────────

function evalSeatedTransition(figure, poseA, poseB, u, out) {
  const uc = clamp(u, 0, 1);
  if (uc <= 0) return clonePoseInto(out, poseA);
  if (uc >= 1) return clonePoseInto(out, poseB);

  const q = minJerk(uc);
  const s = figure.dims.scale;

  out.root.x = lerp(poseA.root.x || 0, poseB.root.x || 0, q);
  out.root.y = lerp(poseA.root.y || 0, poseB.root.y || 0, q);
  out.root.z = lerp(poseA.root.z || 0, poseB.root.z || 0, q);
  out.root.yaw = lerpAngle(poseA.root.yaw || 0, poseB.root.yaw || 0, q);

  const hipShift = hypot(
    (poseB.hips.dx || 0) - (poseA.hips.dx || 0),
    (poseB.hips.dz || 0) - (poseA.hips.dz || 0),
  );
  const scootLift = hipShift > 0.025 * s ? min(0.014 * s, hipShift * 0.14) * sin(PI * q) : 0;
  out.hips.dx = lerp(poseA.hips.dx || 0, poseB.hips.dx || 0, q);
  out.hips.dy = lerp(poseA.hips.dy || 0, poseB.hips.dy || 0, q) + scootLift;
  out.hips.dz = lerp(poseA.hips.dz || 0, poseB.hips.dz || 0, q);
  out.hips.pitch = lerpAngle(poseA.hips.pitch || 0, poseB.hips.pitch || 0, q);
  out.hips.yaw = lerpAngle(poseA.hips.yaw || 0, poseB.hips.yaw || 0, q);
  out.hips.roll = lerpAngle(poseA.hips.roll || 0, poseB.hips.roll || 0, q);

  out.spine.pitch = lerpAngle(poseA.spine?.pitch || 0, poseB.spine?.pitch || 0, q);
  out.spine.yaw = lerpAngle(poseA.spine?.yaw || 0, poseB.spine?.yaw || 0, q);
  out.spine.roll = lerpAngle(poseA.spine?.roll || 0, poseB.spine?.roll || 0, q);

  const distA = materializeSpineDistribution(poseA);
  const distB = materializeSpineDistribution(poseB);
  const sd = out._pool
    ? out._pool.spineDistribution
    : {
        lumbar: { pitch: 0, yaw: 0, roll: 0 },
        thoracic: { pitch: 0, yaw: 0, roll: 0 },
        cervical: { pitch: 0, yaw: 0, roll: 0 },
      };
  for (const seg of ['lumbar', 'thoracic', 'cervical']) {
    sd[seg].pitch = lerpAngle(distA[seg].pitch, distB[seg].pitch, q);
    sd[seg].yaw = lerpAngle(distA[seg].yaw, distB[seg].yaw, q);
    sd[seg].roll = lerpAngle(distA[seg].roll, distB[seg].roll, q);
  }
  out.spineDistribution = sd;

  out.head.pitch = lerpAngle(poseA.head?.pitch || 0, poseB.head?.pitch || 0, q);
  out.head.yaw = lerpAngle(poseA.head?.yaw || 0, poseB.head?.yaw || 0, q);
  out.head.roll = lerpAngle(poseA.head?.roll || 0, poseB.head?.roll || 0, q);
  out.chestLift = lerp(poseA.chestLift || 0, poseB.chestLift || 0, q);
  out.shoulderBreath = lerp(poseA.shoulderBreath || 0, poseB.shoulderBreath || 0, q);
  out.garmentLag = null;
  out.wristLocked = Boolean(poseA.wristLocked && poseB.wristLocked);

  const windows = [[0.06, 0.50], [0.28, 0.74]];
  for (let i = 0; i < 2; i++) {
    const fa = poseA.feet[i];
    const fb = poseB.feet[i];
    const df = out.feet[i];
    const dist = hypot(fb.pos[0] - fa.pos[0], fb.pos[1] - fa.pos[1], fb.pos[2] - fa.pos[2]);
    const dyaw = abs(wrapAngle((fb.yaw || 0) - (fa.yaw || 0)));
    const dpitch = abs((fb.pitch || 0) - (fa.pitch || 0));

    if (dist < 0.002 && dyaw < 0.015 && dpitch < 0.015 && !fa.anklePos && !fb.anklePos) {
      df.pos[0] = fa.pos[0];
      df.pos[1] = fa.pos[1];
      df.pos[2] = fa.pos[2];
      df.yaw = fa.yaw || 0;
      df.pitch = fa.pitch || 0;
      df.toeBend = fa.toeBend || 0;
      df.planted = Boolean(fa.planted);
      df.rocker = fa.rocker ?? 2;
      df.anklePos = null;
    } else if (fa.anklePos || fb.anklePos) {
      const aA = fa.anklePos || legJoints(figure, poseA, i).ankle;
      const aB = fb.anklePos || legJoints(figure, poseB, i).ankle;
      const lift = min(0.032 * s, max(0.012 * s, dist * 0.45)) * sin(PI * q);
      df.pos[0] = lerp(fa.pos[0], fb.pos[0], q);
      df.pos[1] = lerp(fa.pos[1], fb.pos[1], q) + lift;
      df.pos[2] = lerp(fa.pos[2], fb.pos[2], q);
      df.yaw = lerpAngle(fa.yaw || 0, fb.yaw || 0, q);
      df.pitch = lerp(fa.pitch || 0, fb.pitch || 0, q);
      df.toeBend = lerp(fa.toeBend || 0, fb.toeBend || 0, q);
      df.planted = false;
      df.rocker = 0;
      const dstA = out._pool ? out._pool.anklePos[i] : [0, 0, 0];
      dstA[0] = lerp(aA[0], aB[0], q);
      dstA[1] = lerp(aA[1], aB[1], q) + lift;
      dstA[2] = lerp(aA[2], aB[2], q);
      df.anklePos = dstA;
    } else {
      const [w0, w1] = windows[i];
      if (uc <= w0) {
        df.pos[0] = fa.pos[0]; df.pos[1] = fa.pos[1]; df.pos[2] = fa.pos[2];
        df.yaw = fa.yaw || 0; df.pitch = fa.pitch || 0; df.toeBend = fa.toeBend || 0;
        df.planted = true; df.rocker = 2; df.anklePos = null;
      } else if (uc >= w1) {
        df.pos[0] = fb.pos[0]; df.pos[1] = fb.pos[1]; df.pos[2] = fb.pos[2];
        df.yaw = fb.yaw || 0; df.pitch = fb.pitch || 0; df.toeBend = fb.toeBend || 0;
        df.planted = true; df.rocker = 2; df.anklePos = null;
      } else {
        const su = (uc - w0) / (w1 - w0);
        const sq = minJerk(su);
        const lift = min(0.028 * s, max(0.010 * s, dist * 0.40)) * sin(PI * su);
        df.pos[0] = lerp(fa.pos[0], fb.pos[0], sq);
        df.pos[1] = lerp(fa.pos[1], fb.pos[1], sq) + lift;
        df.pos[2] = lerp(fa.pos[2], fb.pos[2], sq);
        df.yaw = lerpAngle(fa.yaw || 0, fb.yaw || 0, sq);
        df.pitch = lerp(fa.pitch || 0, fb.pitch || 0, sq);
        df.toeBend = lerp(fa.toeBend || 0, fb.toeBend || 0, sq);
        df.planted = false; df.rocker = 0; df.anklePos = null;
      }
    }
    if ('knee' in df) delete df.knee;
    if ('quat' in df) delete df.quat;
    if ('_ankleOff' in df) delete df._ankleOff;
  }

  for (let i = 0; i < 2; i++) {
    const ha = poseA.hands[i];
    const hb = poseB.hands[i];
    const dh = out.hands[i];
    const hDist = hypot(hb.pos[0] - ha.pos[0], hb.pos[1] - ha.pos[1], hb.pos[2] - ha.pos[2]);
    const hArc = hDist > 0.04 * s ? min(0.048 * s, hDist * 0.30) * sin(PI * q) : 0;
    dh.pos[0] = lerp(ha.pos[0], hb.pos[0], q);
    dh.pos[1] = lerp(ha.pos[1], hb.pos[1], q) + hArc;
    dh.pos[2] = lerp(ha.pos[2], hb.pos[2], q);
    dh.swivel = lerp(ha.swivel ?? 0, hb.swivel ?? 0, q);
    dh.elbowCarry = lerp(ha.elbowCarry ?? 0, hb.elbowCarry ?? 0, q);
    dh.elbowSpread = lerp(ha.elbowSpread ?? 0, hb.elbowSpread ?? 0, q);
    dh.roll = lerpAngle(ha.roll || 0, hb.roll || 0, q);
    dh.hold = lerp(ha.hold ?? 0, hb.hold ?? 0, q);
    dh.floor = ha.floor != null && hb.floor != null ? lerp(ha.floor, hb.floor, q) : (hb.floor ?? ha.floor ?? null);
    dh.softZone = hb.softZone ?? ha.softZone ?? null;
    dh.grip = null;
    dh.shape = (ha.shape || hb.shape) ? blendHandShape(ha.shape, hb.shape, q) : null;

    if (ha.quat && hb.quat) {
      const qa = new T.Quaternion(ha.quat[0], ha.quat[1], ha.quat[2], ha.quat[3]).normalize();
      const qb = new T.Quaternion(hb.quat[0], hb.quat[1], hb.quat[2], hb.quat[3]).normalize();
      if (qa.dot(qb) < 0) qb.set(-qb.x, -qb.y, -qb.z, -qb.w);
      qa.slerp(qb, q);
      const dstQ = out._pool ? out._pool.handQuat[i] : [0, 0, 0, 1];
      dstQ[0] = qa.x; dstQ[1] = qa.y; dstQ[2] = qa.z; dstQ[3] = qa.w;
      dh.quat = dstQ;
    } else if (ha.quat && !hb.quat) {
      const dstQ = out._pool ? out._pool.handQuat[i] : [0, 0, 0, 1];
      dstQ[0] = ha.quat[0]; dstQ[1] = ha.quat[1]; dstQ[2] = ha.quat[2]; dstQ[3] = ha.quat[3];
      dh.quat = dstQ;
      dh.hold = (ha.hold ?? 1) * (1 - q);
    } else if (!ha.quat && hb.quat) {
      const dstQ = out._pool ? out._pool.handQuat[i] : [0, 0, 0, 1];
      dstQ[0] = hb.quat[0]; dstQ[1] = hb.quat[1]; dstQ[2] = hb.quat[2]; dstQ[3] = hb.quat[3];
      dh.quat = dstQ;
      dh.hold = (hb.hold ?? 1) * q;
    } else {
      dh.quat = null;
    }
  }
  return out;
}

/**
 * Evaluates smooth clamped Catmull-Rom interpolation on a uniform array over `[0, 1]`.
 */
function sampleSmoothCurve(arr, u) {
  const n = arr.length;
  if (n <= 1) return arr[0] || 0;
  const f = clamp(u, 0, 1) * (n - 1);
  const i = min(n - 2, Math.floor(f));
  const t = f - i;
  const p0 = arr[max(0, i - 1)];
  const p1 = arr[i];
  const p2 = arr[i + 1];
  const p3 = arr[min(n - 1, i + 2)];
  const m1 = i === 0 ? 0 : 0.5 * (p2 - p0);
  const m2 = i === n - 2 ? 0 : 0.5 * (p3 - p1);
  const t2 = t * t;
  const t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * p1 + (t3 - 2 * t2 + t) * m1 + (-2 * t3 + 3 * t2) * p2 + (t3 - t2) * m2;
}

/**
 * Precomputes a smooth, zero-allocation body-outline arm-clearance correction curve over
 * `[tStart, tEnd]` so dressed figures (including `armPosture: 'relaxed'` on multi-place sofas)
 * keep both hands and forearms cleanly outside the trunk, thighs, and coat across lower, stay
 * changes, uncross, and rise without per-frame solver jitter.
 */
function buildVisitArmClearance(figure, evalRaw, tStart, tEnd, seatYaw, norm = null) {
  if (!figure.garments || tEnd <= tStart + 1e-3) return null;
  const s = figure.dims.scale;
  const span = tEnd - tStart;
  const n = clamp(Math.ceil(span / 0.05) + 1, 25, 220);
  const sw = [new Float64Array(n), new Float64Array(n)];
  const ox = [new Float64Array(n), new Float64Array(n)];
  const oy = [new Float64Array(n), new Float64Array(n)];
  const oz = [new Float64Array(n), new Float64Array(n)];
  const cs = cos(seatYaw);
  const sn = sin(seatYaw);
  const hasArmSide = [
    Boolean(norm && Number.isFinite(norm.armClearR) && norm.armClearR > -0.36),
    Boolean(norm && Number.isFinite(norm.armClearL) && norm.armClearL < 0.36),
  ];
  const maxOutSide = [
    hasArmSide[0] ? 0.014 * s : 0.055 * s,
    hasArmSide[1] ? 0.014 * s : 0.055 * s,
  ];
  const anyTightArm = hasArmSide[0] || hasArmSide[1];

  const outline = bodyOutlineFor(figure);
  const saved = figure.pose ? clonePose(figure.pose) : null;
  const lapHit = { y: 0, nx: 0, ny: 1, nz: 0 };
  let anyActive = false;

  restClothes(figure, () => {
    for (let j = 0; j < n; j++) {
      const u = j / (n - 1);
      const t = tStart + u * span;
      const p = clonePose(evalRaw(t));
      const p0 = [p.hands[0].pos.slice(), p.hands[1].pos.slice()];
      const sw0 = [p.hands[0].swivel || 0, p.hands[1].swivel || 0];

      figure.applyPose(p);
      outline.update(null, { unpressed: true });

      const d0 = armDepth(figure, 0, { outline, includeHand: true, signed: true, from06: false, skipUpdate: true });
      const d1 = armDepth(figure, 1, { outline, includeHand: true, signed: true, from06: false, skipUpdate: true });

      // Check hand-into-opposite-forearm and hand-to-hand clearance even when trunk depth is zero.
      let crossArmFix = false;
      if (figure.proportions === 'natural' && figure.state?.hands?.[0]?.elbow && figure.state?.hands?.[1]?.elbow) {
        for (let i = 0; i < 2; i++) {
          const other = 1 - i;
          const hp = p.hands[i].pos;
          const el = figure.state.hands[other].elbow;
          const wr = figure.state.hands[other].wrist;
          const fx = wr.x - el.x, fy = wr.y - el.y, fz = wr.z - el.z;
          const fl2 = max(1e-6, fx * fx + fy * fy + fz * fz);
          const proj = clamp(((hp[0] - el.x) * fx + (hp[1] - el.y) * fy + (hp[2] - el.z) * fz) / fl2, 0.15, 0.92);
          const cx = el.x + fx * proj, cy = el.y + fy * proj, cz = el.z + fz * proj;
          const dist = hypot(hp[0] - cx, hp[1] - cy, hp[2] - cz);
          const minClear = 0.064 * s;
          if (dist < minClear) {
            const lift = (minClear - dist) + 0.005 * s;
            const side = i ? 1 : -1;
            p.hands[i].pos[1] += lift * 0.72;
            p.hands[i].pos[0] += side * lift * 0.55 * cs;
            p.hands[i].pos[2] -= side * lift * 0.55 * sn;
            crossArmFix = true;
            anyActive = true;
          }
        }
      }

      // Guard against hand-to-hand pinch (articulated fingertips reach ~6 cm past wrist center).
      const h01Dist = hypot(
        p.hands[0].pos[0] - p.hands[1].pos[0],
        p.hands[0].pos[1] - p.hands[1].pos[1],
        p.hands[0].pos[2] - p.hands[1].pos[2],
      );
      const minHandGap = 0.138 * s * max(1, figure.build || 1);
      if (h01Dist < minHandGap && h01Dist > 1e-4) {
        const push = 0.5 * (minHandGap - h01Dist) + 0.005 * s;
        for (let i = 0; i < 2; i++) {
          const side = i ? 1 : -1;
          p.hands[i].pos[0] += side * push * cs;
          p.hands[i].pos[2] -= side * push * sn;
        }
        crossArmFix = true;
        anyActive = true;
      }

      if (d0 <= -0.008 * s && d1 <= -0.008 * s) {
        if (crossArmFix) {
          for (let i = 0; i < 2; i++) {
            const side = i ? 1 : -1;
            const dx = p.hands[i].pos[0] - p0[i][0];
            const dy = p.hands[i].pos[1] - p0[i][1];
            const dz = p.hands[i].pos[2] - p0[i][2];
            sw[i][j] = (p.hands[i].swivel || 0) - sw0[i];
            ox[i][j] = clamp(side * (dx * cs - dz * sn), 0, maxOutSide[i]);
            oy[i][j] = dy;
            oz[i][j] = dx * sn + dz * cs;
          }
        }
        continue;
      }

      anyActive = true;
      for (let i = 0; i < 2; i++) {
        const dep = i === 0 ? d0 : d1;
        if (dep <= -0.008 * s) continue;
        const hp = p.hands[i].pos;
        if (outline.rayDownLap(hp[0], hp[1] + 0.18 * s, hp[2], lapHit)) {
          const minY = lapHit.y + 0.028 * s;
          if (hp[1] < minY && minY - hp[1] < 0.12 * s) hp[1] = minY;
        }
      }

      clearArms(figure, p, {
        hands: [0, 1],
        outline,
        gap: 0.016 * s,
        rounds: 14,
        swivelWeight: anyTightArm ? 0.08 : 0.04,
        posWeights: anyTightArm ? [0.18, 0.45, 0.32] : [0.30, 0.38, 0.28],
        maxAbduction: anyTightArm ? 38 : 44,
        includeHand: true,
      });

      figure.applyPose(p);
      outline.update(null, { unpressed: true });
      for (let i = 0; i < 2; i++) {
        const dep2 = armDepth(figure, i, { outline, includeHand: true, signed: true, from06: false, skipUpdate: true });
        if (dep2 > -0.004 * s) {
          const side = i ? 1 : -1;
          const nudge = min(0.040 * s, max(0, dep2) + 0.012 * s);
          const latShare = hasArmSide[i] ? 0.22 : 0.72;
          p.hands[i].swivel = (p.hands[i].swivel || 0) + min(0.22, (max(0, dep2) + 0.006 * s) * 10);
          p.hands[i].pos[0] += side * nudge * latShare * cs + nudge * 0.72 * sn;
          p.hands[i].pos[1] += nudge * 0.65;
          p.hands[i].pos[2] += -side * nudge * latShare * sn + nudge * 0.72 * cs;
        }
      }

      const origHandDist = hypot(p0[0][0] - p0[1][0], p0[0][1] - p0[1][1], p0[0][2] - p0[1][2]);
      const origDy = p0[1][1] - p0[0][1];
      if (origHandDist < 0.16 * s && abs(origDy) > 0.025 * s) {
        const lower = origDy > 0 ? 0 : 1;
        const upper = 1 - lower;
        const minTopY = p.hands[lower].pos[1] + abs(origDy);
        if (p.hands[upper].pos[1] < minTopY) p.hands[upper].pos[1] = minTopY;
      }
      const newHandDist = hypot(
        p.hands[0].pos[0] - p.hands[1].pos[0],
        p.hands[0].pos[1] - p.hands[1].pos[1],
        p.hands[0].pos[2] - p.hands[1].pos[2],
      );
      if (origHandDist < 0.16 * s && newHandDist < origHandDist + 0.006 * s) {
        for (let i = 0; i < 2; i++) {
          const side = i ? 1 : -1;
          const sep = (hasArmSide[i] ? 0.006 : 0.010) * s;
          p.hands[i].pos[0] += side * sep * cs;
          p.hands[i].pos[2] -= side * sep * sn;
        }
      }

      for (let i = 0; i < 2; i++) {
        const side = i ? 1 : -1;
        const dx = p.hands[i].pos[0] - p0[i][0];
        const dy = p.hands[i].pos[1] - p0[i][1];
        const dz = p.hands[i].pos[2] - p0[i][2];
        sw[i][j] = (p.hands[i].swivel || 0) - sw0[i];
        ox[i][j] = clamp(side * (dx * cs - dz * sn), 0, maxOutSide[i]);
        oy[i][j] = dy;
        oz[i][j] = dx * sn + dz * cs;
      }
    }
    if (saved) {
      figure.applyPose(saved);
      figure.root.updateMatrixWorld(true);
    }
  });

  if (!anyActive) return null;

  // Envelope-preserving smoothing passes so arm clearance never spikes or violates hand/wrist rates.
  const smoothArr = (arr, keepPeak) => {
    const tmp = Float64Array.from(arr);
    for (let pass = 0; pass < 3; pass++) {
      for (let j = 1; j < n - 1; j++) {
        const avg = 0.25 * tmp[j - 1] + 0.5 * tmp[j] + 0.25 * tmp[j + 1];
        tmp[j] = keepPeak ? (arr[j] >= 0 ? max(avg, arr[j]) : min(avg, arr[j])) : avg;
      }
    }
    // Pin endpoints to 0 so transition into/out of [tStart, tEnd] has zero jump.
    tmp[0] = 0;
    tmp[n - 1] = 0;
    arr.set(tmp);
  };

  for (let i = 0; i < 2; i++) {
    smoothArr(sw[i], true);
    smoothArr(ox[i], true);
    smoothArr(oy[i], true);
    smoothArr(oz[i], true);
  }

  return {
    tStart,
    tEnd,
    apply(pose, t) {
      if (t <= tStart || t >= tEnd) return pose;
      const u = (t - tStart) / span;
      const edgeFade = smooth5(min(u / 0.04, (1 - u) / 0.04));
      for (let i = 0; i < 2; i++) {
        const side = i ? 1 : -1;
        const dSw = sampleSmoothCurve(sw[i], u) * edgeFade;
        const dOut = sampleSmoothCurve(ox[i], u) * edgeFade;
        const dUp = sampleSmoothCurve(oy[i], u) * edgeFade;
        const dFwd = sampleSmoothCurve(oz[i], u) * edgeFade;
        pose.hands[i].swivel = (pose.hands[i].swivel || 0) + dSw;
        pose.hands[i].pos[0] += side * dOut * cs + dFwd * sn;
        pose.hands[i].pos[1] += dUp;
        pose.hands[i].pos[2] += -side * dOut * sn + dFwd * cs;
      }
      return pose;
    },
  };
}

/**
 * Plans a calm 2-step backward positioning walk from `turnEndPose` (at `turnZ`, already facing
 * `seatYaw`) to `targetFeet` (at `standZ`, right in front of the seat edge) using `planFootSteps`
 * with gentle `foot_steps.js` lead/settle constants (`0` `ROOT_ACCEL` violations!).
 */
function buildBackUpPlan(figure, turnEndPose, targetFeet, targetYaw, { pace = 1 } = {}) {
  const s = figure.dims.scale;
  const d0 = hypot(targetFeet[0].pos[0] - turnEndPose.feet[0].pos[0], targetFeet[0].pos[2] - turnEndPose.feet[0].pos[2]);
  const d1 = hypot(targetFeet[1].pos[0] - turnEndPose.feet[1].pos[0], targetFeet[1].pos[2] - turnEndPose.feet[1].pos[2]);
  const maxD = max(d0, d1);
  if (maxD <= 0.006 * s) return null;

  const invPace = 1 / clamp(pace, 0.75, 1.25);
  const lead = 0.30 * invPace;
  const settle = 0.35 * invPace;
  const pairs = max(1, Math.ceil(maxD / (0.28 * s)));
  const first = (pairs > 1 ? 0.56 : 0.62) * invPace;
  const share = 0.18 * invPace;
  const second = (pairs > 1 ? 0.48 : 0.54) * invPace;
  const gap = 0.12 * invPace;

  const steps = [];
  let cursor = lead;
  for (let p = 0; p < pairs; p++) {
    const frac = (p + 1) / pairs;
    const x0 = lerp(turnEndPose.feet[0].pos[0], targetFeet[0].pos[0], frac);
    const z0 = lerp(turnEndPose.feet[0].pos[2], targetFeet[0].pos[2], frac);
    const y0 = lerpAngle(turnEndPose.feet[0].yaw || targetYaw, targetFeet[0].yaw ?? targetYaw, frac);
    const x1 = lerp(turnEndPose.feet[1].pos[0], targetFeet[1].pos[0], frac);
    const z1 = lerp(turnEndPose.feet[1].pos[2], targetFeet[1].pos[2], frac);
    const y1 = lerpAngle(turnEndPose.feet[1].yaw || targetYaw, targetFeet[1].yaw ?? targetYaw, frac);

    steps.push(
      { foot: 0, at: cursor, take: first, x: x0, z: z0, yaw: y0, lift: 0.022, ball: false },
      { foot: 1, at: cursor + first + share, take: second, x: x1, z: z1, yaw: y1, lift: 0.018, ball: false },
    );
    cursor += first + share + second + gap;
  }

  return planFootSteps(figure, turnEndPose, steps, {
    lead,
    settle,
    chestLead: 0.10 * min(1, invPace),
    headLead: 0.22 * min(1, invPace),
  });
}

function poseDiffMetrics(poseA, poseB) {
  const pA = worldPelvisOf(poseA);
  const pB = worldPelvisOf(poseB);
  const dPelvis = hypot(pA[0] - pB[0], pA[1] - pB[1], pA[2] - pB[2]);
  const dFoot = max(
    hypot(poseA.feet[0].pos[0] - poseB.feet[0].pos[0], poseA.feet[0].pos[1] - poseB.feet[0].pos[1], poseA.feet[0].pos[2] - poseB.feet[0].pos[2]),
    hypot(poseA.feet[1].pos[0] - poseB.feet[1].pos[0], poseA.feet[1].pos[1] - poseB.feet[1].pos[1], poseA.feet[1].pos[2] - poseB.feet[1].pos[2]),
  );
  const dHand = max(
    hypot(poseA.hands[0].pos[0] - poseB.hands[0].pos[0], poseA.hands[0].pos[1] - poseB.hands[0].pos[1], poseA.hands[0].pos[2] - poseB.hands[0].pos[2]),
    hypot(poseA.hands[1].pos[0] - poseB.hands[1].pos[0], poseA.hands[1].pos[1] - poseB.hands[1].pos[1], poseA.hands[1].pos[2] - poseB.hands[1].pos[2]),
  );
  const dSpine = abs((poseA.spine?.pitch || 0) - (poseB.spine?.pitch || 0))
    + abs((poseA.spine?.yaw || 0) - (poseB.spine?.yaw || 0))
    + abs((poseA.hips?.pitch || 0) - (poseB.hips?.pitch || 0));
  return { dPelvis, dFoot, dHand, dSpine };
}

// ── Main Planner (`planSeatVisit`) ───────────────────────────────────────────

/**
 * Plans a complete walk-to-seat, turn, sit, living stay, uncross, rise, and departure visit.
 *
 * @param {object} figure - NEngine figure created by `createFigure()`.
 * @param {object} seat - Library seat `Object3D` (or seat descriptor).
 * @param {object} [opts]
 * @param {[number,number]|[number,number,number]|{x,y?,z,yaw?}} [opts.from] - Approach start point.
 * @param {[number,number]|[number,number,number]|{x,y?,z,yaw?}} [opts.to] - Departure destination.
 * @param {string} [opts.way='feet_down'] - Seated leg way (`'feet_down'`, `'crossed_knee'`, etc.).
 * @param {'right'|'left'} [opts.side] - Leading leg side for asymmetric ways.
 * @param {number} [opts.stay=4.5] - Seated dwell duration in seconds.
 * @param {number} [opts.overlap=0] - Turn-into-lowering overlap in `[0, 1]` (0 = finish turn + brief pause).
 * @param {object} [opts.manner] - Walk manner `{ seed, age, energy }` passed to `planWalk()`.
 * @param {Array|false} [opts.changes] - Explicit sitting changes passed to `planSitting()`.
 * @param {object|string} [opts.posture] - Optional posture/form or `{ way, side, hands, form, occasion }`.
 * @param {number} [opts.placeIndex=0] - Seat place index on multi-sitter sofas/benches.
 * @param {number} [opts.fps=60] - Timeline sampling rate for walk planning.
 * @param {Array} [opts.obstacles] - Optional additional obstacle boxes / Object3Ds to check.
 * @returns {object} Seek-safe visit plan `{ ok: true, duration, phases, pose(t, out), seatPlan, pressSeat(t, opts), ... }`
 *                   or structured refusal `{ ok: false, reason }`.
 */
export function planSeatVisit(figure, seat, opts = {}) {
  if (!figure?.root || !Array.isArray(figure.legs)) {
    return Object.freeze({ ok: false, reason: 'Invalid figure: expected a figure created by createFigure().' });
  }
  if (!seat || typeof seat !== 'object') {
    return Object.freeze({ ok: false, reason: 'Invalid seat: expected a seat Object3D or seat descriptor.' });
  }

  const postureOpt = typeof opts.posture === 'string'
    ? { way: opts.posture }
    : (opts.posture && typeof opts.posture === 'object' ? opts.posture : {});

  const stayRaw = opts.stay ?? SEAT_VISIT_DEFAULTS.stay;
  const overlapRaw = opts.overlap ?? SEAT_VISIT_DEFAULTS.overlap;
  const fps = opts.fps ?? SEAT_VISIT_DEFAULTS.fps;

  if (!Number.isFinite(stayRaw) || stayRaw < 0) {
    throw new RangeError(`planSeatVisit: stay must be a finite non-negative number (got ${stayRaw})`);
  }
  if (!Number.isFinite(overlapRaw) || overlapRaw < 0 || overlapRaw > 1) {
    throw new RangeError(`planSeatVisit: overlap must be in [0, 1] (got ${overlapRaw})`);
  }
  if (!Number.isFinite(fps) || fps <= 0) {
    throw new RangeError(`planSeatVisit: fps must be positive (got ${fps})`);
  }

  const placeIndexRaw = opts.placeIndex ?? 0;
  const places = Array.isArray(seat.userData?.anchors?.places) ? seat.userData.anchors.places : null;
  const placeIndex = places?.length ? clamp(Math.floor(placeIndexRaw), 0, places.length - 1) : 0;
  const place = places?.length ? places[placeIndex] : seat;
  const table = opts.table ?? null;

  if (seat.isObject3D) {
    // If a soft seat was previously indented by an earlier evaluation, restore both its exact
    // unpressed rest geometry AND `figure.seats`'s synced cloth height grid before planning.
    if (isSoftSeat(seat)) pressSeatSoft(null, seat, 0, { figure });
    seat.updateWorldMatrix(true, true);
  }

  // Measure seat geometry on its fast base mesh (before optional cushion refinement!).
  let norm;
  try {
    norm = normalizeSeat(figure, seat, { placeIndex, table });
  } catch (err) {
    return Object.freeze({ ok: false, reason: `Cannot measure seat geometry: ${err.message}` });
  }

  if (norm.floorOnly || norm.legless || norm.top <= 0.14) {
    return Object.freeze({
      ok: false,
      reason: `Seat top (${norm.top.toFixed(3)} m) is a floor/legless seat; floor seating is outside standing seat-visit transfers.`,
    });
  }

  const s = figure.dims.scale;
  const b = figure.build || 1;
  const maxStandSitHeight = 0.62 * s;
  if (norm.top > maxStandSitHeight) {
    return Object.freeze({
      ok: false,
      reason: `Seat top (${norm.top.toFixed(3)} m) is too high for a floor-planted sit-down and rise for a ${figure.dims.height.toFixed(2)} m figure (max ${maxStandSitHeight.toFixed(2)} m).`,
    });
  }

  const placeRoot = norm.root;
  const floorY = placeRoot.y ?? 0;
  const seatYaw = placeRoot.yaw ?? 0;
  const seed = opts.seed ?? opts.manner?.seed ?? 0;
  const requestedWay = opts.way ?? postureOpt.way ?? null;
  const requestedSide = opts.side ?? postureOpt.side ?? null;
  const requestedHands = opts.hands ?? postureOpt.hands ?? null;
  const form = opts.form ?? postureOpt.form ?? null;
  const occasion = opts.occasion ?? postureOpt.occasion ?? null;

  // 1. Plan living stay (`planSitting`) & automatic `uncross()` in ONE pass (reusing `norm`!).
  const wantsCrossedStart = Boolean(requestedWay && requestedWay !== 'feet_down' && SITTING_WAYS[requestedWay]?.crossed);
  let stayChanges = opts.changes ?? null;
  const initialWay = wantsCrossedStart ? 'feet_down' : (requestedWay ?? 'feet_down');

  if (wantsCrossedStart) {
    const enterChange = {
      at: 0.35,
      to: {
        way: requestedWay,
        ...(requestedSide ? { side: requestedSide } : {}),
        ...(requestedHands ? { hands: requestedHands } : {}),
      },
    };
    if (Array.isArray(stayChanges)) {
      stayChanges = [enterChange, ...stayChanges.map((ch) => ({ ...ch, at: max(2.1, (ch.at ?? 0) + 1.8) }))];
    } else if (stayChanges !== false) {
      stayChanges = [enterChange];
    }
  }

  let stayDur = stayRaw;
  if (wantsCrossedStart && stayDur > 0 && stayDur < 2.2) {
    stayDur = 2.2;
  }

  let seatPlan;
  try {
    seatPlan = planSitting(figure, {
      seat: norm,
      placeIndex,
      table,
      way: initialWay,
      side: requestedSide,
      hands: wantsCrossedStart ? null : requestedHands,
      seed,
      form,
      occasion,
      duration: stayDur,
      changes: stayChanges,
      weightShifts: opts.weightShifts ?? (stayDur >= 2.0),
      dwell: opts.dwell ?? null,
    });
  } catch (err) {
    return Object.freeze({ ok: false, reason: `Cannot plan seated stay: ${err.message}` });
  }

  // If the caller explicitly asked for a crossed `way` and `planSitting` silently skipped it because
  // it didn't fit on this seat for this person, refuse clearly instead of ignoring the request!
  if (wantsCrossedStart && !seatPlan.changes.some((ch) => ch.to?.way === requestedWay)) {
    return Object.freeze({
      ok: false,
      reason: `Requested sitting way "${requestedWay}" does not fit cleanly on this seat for this figure.`,
    });
  }

  // ALWAYS call `uncross()` before rising so both feet are guaranteed planted flat on the floor!
  let uncrossedPlan;
  try {
    uncrossedPlan = uncross(seatPlan, stayDur, {
      way: 'feet_down',
      side: seatPlan.side,
      ...(opts.uncrossTake != null ? { take: opts.uncrossTake } : {}),
    });
  } catch (err) {
    return Object.freeze({ ok: false, reason: `Cannot uncross to grounded feet_down before rising: ${err.message}` });
  }

  const uncrossTake = max(0, uncrossedPlan.readyAt - stayDur);
  const uncrossEndPose = clonePose(uncrossedPlan.pose(uncrossedPlan.readyAt));

  for (let i = 0; i < 2; i++) {
    const f = uncrossEndPose.feet[i];
    if (!f.planted || f.pos[1] > floorY + 0.015) {
      return Object.freeze({
        ok: false,
        reason: `Seat does not allow both feet to plant flat on the floor before rising (foot ${i} y=${f.pos[1].toFixed(3)} m).`,
      });
    }
  }

  // 2. Build stand-to-sit (`poseStandToSit`) & sit-to-stand (`poseSitStand`) endpoints
  //    using the exact `place` anchor so pelvis and feet align to sub-millimeter precision.
  const spec = seat.isObject3D
    ? seatSpecOf(figure, place)
    : { x: placeRoot.x, y: floorY + norm.top, z: placeRoot.z, yaw: seatYaw, floorY };

  const sitLean = clamp(opts.sitTrunkLean ?? SEAT_VISIT_DEFAULTS.sitTrunkLeanDeg * DEG, 30 * DEG, 35 * DEG);
  const riseLean = clamp(opts.riseTrunkLean ?? SEAT_VISIT_DEFAULTS.riseTrunkLeanDeg * DEG, 35 * DEG, 40 * DEG);

  // Pre-warm arm-clearance caches once during planning so frame evaluation is pure and fast.
  const s2s0 = poseStandToSit(figure, { seat: spec, u: 0, peakTrunkLean: sitLean });
  void poseStandToSit(figure, { seat: spec, u: 0.5, peakTrunkLean: sitLean });
  const s2s1 = poseStandToSit(figure, { seat: spec, u: 1, peakTrunkLean: sitLean });

  const rise0 = poseSitStand(figure, { seat: spec, u: 0, direction: 'stand', peakTrunkLean: riseLean });
  void poseSitStand(figure, { seat: spec, u: 0.5, direction: 'stand', peakTrunkLean: riseLean });
  const rise1Raw = poseSitStand(figure, { seat: spec, u: 1, direction: 'stand', peakTrunkLean: riseLean });

  const seatBounds = measureSeatPlaceBounds(figure, seat, placeRoot, norm);
  for (let i = 0; i < 2; i++) {
    const f = rise0.feet[i];
    if (!f.planted || f.pos[1] > floorY + 0.015) {
      return Object.freeze({
        ok: false,
        reason: `Cannot plant both feet flat for rise on this seat (foot ${i} y=${f.pos[1].toFixed(3)} m).`,
      });
    }
  }

  // Exact world standing position right in front of the seat (`s2s0` pelvis XZ = `s2s0` foot midpoint).
  const standPelvis = worldPelvisOf(s2s0);
  const rise1Pelvis = worldPelvisOf(rise1Raw);
  const riseCarryX = standPelvis[0] - rise1Pelvis[0];
  const riseCarryZ = standPelvis[2] - rise1Pelvis[2];
  const standL = stageToPlaceXZ(placeRoot, standPelvis[0], standPelvis[2]);

  const panFrontZ = norm.front ?? seatBounds.maxZ;
  if (standL[1] < panFrontZ - 0.02 * s) {
    return Object.freeze({
      ok: false,
      reason: `Standing perch (${standL[1].toFixed(3)} m) is blocked by the seat front edge (${panFrontZ.toFixed(3)} m).`,
    });
  }

  // Clear turn spot well in front of the seat front edge so toes/shins never sweep into the seat
  // deck, cushion, or flared front legs while approaching or turning! After turning to face
  // `seatYaw`, the figure steps calmly backward to `standL` until calves feel the seat front edge.
  const turnZ = max(standL[1], max(panFrontZ, seatBounds.maxZ) + 0.30 * s);
  const turnL = [standL[0], turnZ];
  const [turnStageX, turnStageZ] = placeToStageXZ(placeRoot, turnL[0], turnL[1]);

  // 3. Parse & validate approach (`from`) and departure (`to`) points + obstacles.
  const defaultFromXZ = placeToStageXZ(placeRoot, 0, max(turnZ + SEAT_VISIT_DEFAULTS.approachDistanceFallback, seatBounds.maxZ + 2.0));
  const defaultToXZ = placeToStageXZ(placeRoot, 0, max(standL[1] + SEAT_VISIT_DEFAULTS.departDistanceFallback, seatBounds.maxZ + 1.8));

  const fromPt = opts.from != null ? parseStagePoint(opts.from, floorY) : { x: defaultFromXZ[0], y: floorY, z: defaultFromXZ[1], yaw: null };
  const toPt = opts.to != null ? parseStagePoint(opts.to, floorY) : { x: defaultToXZ[0], y: floorY, z: defaultToXZ[1], yaw: null };

  if (opts.from != null && !fromPt) {
    return Object.freeze({ ok: false, reason: 'Invalid `from` point: expected [x, z], [x, y, z], or { x, z }.' });
  }
  if (opts.to != null && !toPt) {
    return Object.freeze({ ok: false, reason: 'Invalid `to` point: expected [x, z], [x, y, z], or { x, z }.' });
  }

  const fromL = stageToPlaceXZ(placeRoot, fromPt.x, fromPt.z);
  const toL = stageToPlaceXZ(placeRoot, toPt.x, toPt.z);
  const blockPadX = 0.20 * s * max(1, b);
  const blockPadBack = 0.20 * s * max(1, b);
  const blockPadFront = 0.08 * s;

  if (pointInsideBox2D(fromL[0], fromL[1], seatBounds, blockPadX, blockPadBack, blockPadFront)) {
    return Object.freeze({
      ok: false,
      reason: 'Approach start point `from` is blocked by or overlaps the seat footprint.',
    });
  }
  if (pointInsideBox2D(toL[0], toL[1], seatBounds, blockPadX, blockPadBack, blockPadFront)) {
    return Object.freeze({
      ok: false,
      reason: 'Departure destination `to` is blocked by or overlaps the seat footprint.',
    });
  }

  const obstacles = parseObstacleBoxes(opts.obstacles, figure, placeRoot);
  const obsPad = 0.24 * s * max(1, b);
  for (let i = 0; i < obstacles.length; i++) {
    const ob = obstacles[i];
    if (pointInsideBox2D(standL[0], standL[1], ob, obsPad, obsPad, obsPad) || pointInsideBox2D(turnL[0], turnL[1], ob, obsPad, obsPad, obsPad)) {
      return Object.freeze({ ok: false, reason: 'Standing/turning space in front of the seat is blocked by an obstacle.' });
    }
    if (pointInsideBox2D(fromL[0], fromL[1], ob, obsPad, obsPad, obsPad)) {
      return Object.freeze({ ok: false, reason: 'Approach start point `from` is blocked by an obstacle.' });
    }
    if (pointInsideBox2D(toL[0], toL[1], ob, obsPad, obsPad, obsPad)) {
      return Object.freeze({ ok: false, reason: 'Departure destination `to` is blocked by an obstacle.' });
    }
  }

  // 4. Plan Approach Walk (`planWalk`) to `turnL`.
  const manner = opts.manner ?? null;
  const walkProfile = resolveWalkManner(manner);
  const pace = opts.pace ?? SEAT_VISIT_DEFAULTS.pace;
  const approachDist = hypot(fromPt.x - turnStageX, fromPt.z - turnStageZ);

  let approachPlan = null;
  let approachDur = 0;
  let walkEndPose;

  if (approachDist >= 0.22 * s) {
    const approachWaypoints = buildClearRoute(placeRoot, seatBounds, fromL, turnL, s, b, { depart: false, floorY });
    for (let oi = 0; oi < obstacles.length; oi++) {
      const ob = obstacles[oi];
      for (let wi = 0; wi < approachWaypoints.length - 1; wi++) {
        const aL = stageToPlaceXZ(placeRoot, approachWaypoints[wi][0], approachWaypoints[wi][2]);
        const bL = stageToPlaceXZ(placeRoot, approachWaypoints[wi + 1][0], approachWaypoints[wi + 1][2]);
        if (segmentIntersectsRect(aL[0], aL[1], bL[0], bL[1], ob.minX - obsPad * 0.7, ob.maxX + obsPad * 0.7, ob.minZ - obsPad * 0.7, ob.maxZ + obsPad * 0.7)) {
          return Object.freeze({ ok: false, reason: 'Approach path to the seat is blocked by an obstacle.' });
        }
      }
    }

    try {
      approachPlan = planWalk(figure, {
        waypoints: approachWaypoints,
        startFrame: 0,
        startYaw: fromPt.yaw,
        pace,
        fps,
        manner,
      });
    } catch (err) {
      return Object.freeze({ ok: false, reason: `Cannot plan approach walk: ${err.message}` });
    }
    approachDur = (approachPlan.endFrame - approachPlan.startFrame) / fps;
    walkEndPose = clonePose(approachPlan.pose(approachPlan.endFrame));
  } else {
    const initYaw = fromPt.yaw ?? wrapAngle(seatYaw + PI);
    walkEndPose = figure.restPose({ x: turnStageX, y: floorY, z: turnStageZ, yaw: initYaw });
  }

  // 5. Plan Calm In-Place Turn (`planTurnInPlace` directly -> 0 `ROOT_ACCEL` violations!)
  //    followed by a natural step-back (`planFootSteps`) from `turnZ` to `standZ` onto `s2s0.feet`.
  const turnPace = walkProfile.turnPaceScale * (opts.turnPace ?? 1);
  const deltaYaw = wrapAngle(seatYaw - (walkEndPose.root.yaw || 0));
  let pureTurnPlan;
  try {
    pureTurnPlan = planTurnInPlace(figure, walkEndPose, abs(deltaYaw) > 1.5 * DEG ? deltaYaw : 0, { pace: turnPace });
  } catch (err) {
    return Object.freeze({ ok: false, reason: `Cannot plan turn in front of seat: ${err.message}` });
  }
  const pureTurnDur = pureTurnPlan.duration;
  const afterTurnPose = clonePose(pureTurnPlan.pose(pureTurnDur));

  let backUpPlan = null;
  let backUpDur = 0;
  try {
    backUpPlan = buildBackUpPlan(figure, afterTurnPose, s2s0.feet, seatYaw, { pace: turnPace });
    if (backUpPlan) backUpDur = backUpPlan.duration;
  } catch (err) {
    return Object.freeze({ ok: false, reason: `Cannot step back cleanly to seat edge: ${err.message}` });
  }

  const turnTotalDur = pureTurnDur + backUpDur;
  const turnEndPose = backUpPlan ? clonePose(backUpPlan.pose(backUpDur)) : afterTurnPose;

  // 6. Compute Lowering, Settling, Stay, Uncross, Rise-Prep, Rise, and Departure Timings.
  const tempo = clamp(walkProfile.speedScale ?? 1, 0.78, 1.18);
  const statureScale = max(1, s);
  const standToSitDur = max(1.72 * statureScale, (opts.standToSitSeconds ?? SEAT_VISIT_DEFAULTS.standToSitSeconds) / tempo);
  const sitToStandDur = max(1.62 * max(1, s * 1.03), (opts.sitToStandSeconds ?? SEAT_VISIT_DEFAULTS.sitToStandSeconds) / tempo);

  const stayStartPose = clonePose(seatPlan.pose(0));
  const lowerSettleDiff = poseDiffMetrics(s2s1, stayStartPose);
  const lowerSettleDur = (lowerSettleDiff.dPelvis > 0.003 || lowerSettleDiff.dFoot > 0.003 || lowerSettleDiff.dHand > 0.015 || lowerSettleDiff.dSpine > 0.03)
    ? clamp(0.54 + lowerSettleDiff.dPelvis * 3.4 + lowerSettleDiff.dFoot * 2.2 + lowerSettleDiff.dHand * 1.1, 0.54, 1.05)
    : 0;

  const prepRiseDiff = poseDiffMetrics(uncrossEndPose, rise0);
  const prepRiseDur = (prepRiseDiff.dPelvis > 0.003 || prepRiseDiff.dFoot > 0.003 || prepRiseDiff.dHand > 0.015 || prepRiseDiff.dSpine > 0.03)
    ? clamp(0.54 + prepRiseDiff.dPelvis * 3.4 + prepRiseDiff.dFoot * 2.2 + prepRiseDiff.dHand * 1.1, 0.54, 1.05)
    : 0;

  const basePause = opts.pause ?? (SEAT_VISIT_DEFAULTS.pause / tempo);
  // When `overlap > 0`, lowering overlaps directly into the tail of `turn` (no pause in between),
  // guaranteeing `actualOverlap === tTurnEnd - tLowerStart` so `blendU` runs smoothly 0 -> 1.
  const maxSafeOverlap = turnTotalDur > 0.35 ? min(0.32 * turnTotalDur, 0.26 * standToSitDur, 0.44) : 0;
  const turnPauseDur = overlapRaw > 0 ? 0 : basePause;
  const turnLowerOverlap = overlapRaw > 0
    ? clamp(overlapRaw * maxSafeOverlap, min(0.22, maxSafeOverlap), maxSafeOverlap)
    : 0;

  // Plan Departure Walk (`planWalk`) starting at `standPelvis` with `startYaw: seatYaw`.
  const departDist = hypot(toPt.x - standPelvis[0], toPt.z - standPelvis[2]);
  let departPlan = null;
  let departDur = 0;

  if (departDist >= 0.22 * s) {
    const departWaypoints = buildClearRoute(placeRoot, seatBounds, standL, toL, s, b, { depart: true, floorY });
    for (let oi = 0; oi < obstacles.length; oi++) {
      const ob = obstacles[oi];
      for (let wi = 0; wi < departWaypoints.length - 1; wi++) {
        const aL = stageToPlaceXZ(placeRoot, departWaypoints[wi][0], departWaypoints[wi][2]);
        const bL = stageToPlaceXZ(placeRoot, departWaypoints[wi + 1][0], departWaypoints[wi + 1][2]);
        if (segmentIntersectsRect(aL[0], aL[1], bL[0], bL[1], ob.minX - obsPad * 0.7, ob.maxX + obsPad * 0.7, ob.minZ - obsPad * 0.7, ob.maxZ + obsPad * 0.7)) {
          return Object.freeze({ ok: false, reason: 'Departure path from the seat is blocked by an obstacle.' });
        }
      }
    }
    try {
      departPlan = planWalk(figure, {
        waypoints: departWaypoints,
        startFrame: 0,
        startYaw: seatYaw,
        endYaw: toPt.yaw,
        pace,
        fps,
        manner,
      });
    } catch (err) {
      return Object.freeze({ ok: false, reason: `Cannot plan departure walk: ${err.message}` });
    }
    departDur = (departPlan.endFrame - departPlan.startFrame) / fps;
  }

  // Timeline assembly (exact monotonic timestamps).
  const tApproachStart = 0;
  const tApproachEnd = approachDur;
  const tTurnStart = tApproachEnd;
  const tTurnEnd = tTurnStart + turnTotalDur;
  const tLowerStart = max(tTurnStart, tTurnEnd + turnPauseDur - turnLowerOverlap);
  const actualTurnOverlap = max(0, tTurnEnd - tLowerStart);
  const tStandToSitEnd = tLowerStart + standToSitDur;
  const tLowerEnd = tStandToSitEnd + lowerSettleDur;
  const tStayStart = tLowerEnd;
  const tStayEnd = tStayStart + stayDur;
  const tUncrossStart = tStayEnd;
  const tUncrossDone = tUncrossStart + uncrossTake;
  const tUncrossEnd = tUncrossDone + prepRiseDur;
  const tRiseStart = tUncrossEnd;
  const tRiseEnd = tRiseStart + sitToStandDur;

  const riseDepartBlend = departPlan
    ? min(SEAT_VISIT_DEFAULTS.riseDepartOverlap / tempo, 0.24 * sitToStandDur, 0.28 * departDur)
    : 0;
  const tDepartStart = tRiseEnd - riseDepartBlend;
  const tDepartEnd = tDepartStart + departDur;
  const totalDuration = tDepartEnd;

  // Precompute gentle hand relaxation offsets so `planWalk`'s wide lateral clearance relaxes
  // smoothly over the turn/backup into `s2s0` and eases back out over the tail of `rise` into
  // `departPlan` (zero `HAND_ACCEL` or `ARM_JUMP` spikes at the standing seams!).
  const turnHandRelaxWin = min(0.65, max(0.28, turnTotalDur * 0.35)) + turnPauseDur;
  const turnHandTarget = [
    s2s0.hands[0].pos.slice(),
    s2s0.hands[1].pos.slice(),
  ];
  const turnHandTargetSw = [s2s0.hands[0].swivel || 0, s2s0.hands[1].swivel || 0];
  const departStartPose = departPlan ? clonePose(departPlan.pose(departPlan.startFrame)) : null;

  // Cushion loading begins as lowering starts (`syncDepth: 'auto'` keeps dent = 0 mm until
  // buttocks contact the cushion top, then tracks immersion smoothly to full depth).
  // During rising, plush foam holds its compressed bowl until hips & coat tail clear the
  // cushion surface (~52% of `poseSitStand`), then plays pure viscoelastic rebound (`depthLeft()`).
  const isLongCoat = figure.coat === 'overcoat' || figure.coat === 'frockCoat' || figure.coat === 'longRobe' || figure.coat === 'wrappedRobe';
  const sitAt = tLowerStart;
  const seatOffAt = tRiseStart + 0.35 * sitToStandDur;
  const riseAt = tRiseStart + (isLongCoat ? 0.74 : 0.52) * sitToStandDur;

  const phases = Object.freeze([
    Object.freeze({ name: 'approach', start: tApproachStart, end: tApproachEnd, duration: approachDur }),
    Object.freeze({ name: 'turn', start: tTurnStart, end: tTurnEnd, duration: turnTotalDur, turnDur: pureTurnDur, backUpDur, pause: turnPauseDur, overlap: turnLowerOverlap }),
    Object.freeze({ name: 'lower', start: tLowerStart, end: tLowerEnd, duration: tLowerEnd - tLowerStart, standToSitDur, settleDur: lowerSettleDur }),
    Object.freeze({ name: 'stay', start: tStayStart, end: tStayEnd, duration: stayDur }),
    Object.freeze({ name: 'uncross', start: tUncrossStart, end: tUncrossEnd, duration: tUncrossEnd - tUncrossStart, uncrossDur: uncrossTake, prepRiseDur }),
    Object.freeze({ name: 'rise', start: tRiseStart, end: tRiseEnd, duration: sitToStandDur, seatOffAt, cushionReleaseAt: riseAt, departOverlap: riseDepartBlend }),
    Object.freeze({ name: 'depart', start: tDepartStart, end: tDepartEnd, duration: departDur }),
  ]);

  const gazeTarget = [spec.x, spec.y + 0.04 * s, spec.z];
  const seatedLiftoffPose = clonePose(rise0);

  // Private reusable scratch buffers for zero-GC pure evaluation.
  const _bufA = createPoseBuffer();
  const _bufB = createPoseBuffer();
  const _bufC = createPoseBuffer();
  const _bufOut = createPoseBuffer();

  function evalTurnStageAt(turnT) {
    if (turnT <= pureTurnDur || !backUpPlan) {
      return pureTurnPlan.pose(clamp(turnT, 0, pureTurnDur));
    }
    return backUpPlan.pose(clamp(turnT - pureTurnDur, 0, backUpDur));
  }

  function evalStandToSitAt(u) {
    return poseStandToSit(figure, { seat: spec, u: clamp(u, 0, 1), peakTrunkLean: sitLean });
  }

  function evalRiseAt(u) {
    const uc = clamp(u, 0, 1);
    const p = poseSitStand(figure, { seat: spec, u: uc, direction: 'stand', peakTrunkLean: riseLean });
    if (uc > 0.65 && (abs(riseCarryX) > 1e-6 || abs(riseCarryZ) > 1e-6)) {
      const carry = minJerk((uc - 0.65) / 0.35);
      const cs = cos(p.root.yaw || 0);
      const sn = sin(p.root.yaw || 0);
      const dLocX = riseCarryX * cs - riseCarryZ * sn;
      const dLocZ = riseCarryX * sn + riseCarryZ * cs;
      p.hips.dx = (p.hips.dx || 0) + dLocX * carry;
      p.hips.dz = (p.hips.dz || 0) + dLocZ * carry;
    }
    return p;
  }

  function applyApproachGaze(rawPose, weight) {
    if (weight <= 1e-4) return rawPose;
    const pel = worldPelvisOf(rawPose);
    const heading = (rawPose.root.yaw || 0) + (rawPose.hips?.yaw || 0);
    const toSeatYaw = Math.atan2(gazeTarget[0] - pel[0], gazeTarget[2] - pel[2]);
    const rel = abs(wrapAngle(toSeatYaw - heading));
    const vis = 1 - smooth5((rel - (GAZE_LETS_GO - 18 * DEG)) / GAZE_FADE);
    const w = weight * vis;
    if (w <= 1e-4) return rawPose;
    return poseTurnHeadGaze(figure, rawPose, {
      target: gazeTarget,
      weight: w,
      maxYaw: 0.62,
      maxPitch: 0.32,
      thoraxShare: 0.20,
    });
  }

  function evalRawPose(t = 0, out = null) {
    const tv = Number.isFinite(t) ? clamp(t, 0, totalDuration) : 0;
    const dst = out || createPoseBuffer();

    // 1. Approach Walk + Glance toward seat
    if (approachPlan && tv < tApproachEnd) {
      const frame = (tv - tApproachStart) * fps;
      const raw = approachPlan.pose(frame);
      const uApp = approachDur > 1e-6 ? clamp(tv / approachDur, 0, 1) : 1;
      const gazeW = 0.85 * smooth5((uApp - 0.12) / 0.28) * (1 - smooth5((uApp - 0.86) / 0.14));
      return clonePoseInto(dst, applyApproachGaze(raw, gazeW));
    }

    // 2. Turn + Back-In (plus optional overlap into lowering)
    if (tv < tTurnEnd) {
      const turnT = clamp(tv - tTurnStart, 0, turnTotalDur);
      const turnPose = evalTurnStageAt(turnT);
      const outTurn = clonePoseInto(_bufA, turnPose);

      // Always relax `planWalk`'s lateral arm clearance smoothly toward `s2s0`'s resting hand width
      // before `tLowerStart` (both with and without `overlap`!) so hand acceleration stays gentle.
      if (turnHandRelaxWin > 0.1) {
        const relaxStart = tLowerStart - turnHandRelaxWin;
        if (tv > relaxStart) {
          const rw = minJerk(clamp((tv - relaxStart) / turnHandRelaxWin, 0, 1));
          const csCur = cos(outTurn.root.yaw || 0);
          const snCur = sin(outTurn.root.yaw || 0);
          const csEnd = cos(seatYaw);
          const snEnd = sin(seatYaw);
          for (let i = 0; i < 2; i++) {
            const pEnd = turnEndPose.hands[i].pos;
            const dEndX = turnHandTarget[i][0] - pEnd[0];
            const dEndY = turnHandTarget[i][1] - pEnd[1];
            const dEndZ = turnHandTarget[i][2] - pEnd[2];
            const dlx = dEndX * csEnd - dEndZ * snEnd;
            const dlz = dEndX * snEnd + dEndZ * csEnd;
            outTurn.hands[i].pos[0] += (dlx * csCur + dlz * snCur) * rw;
            outTurn.hands[i].pos[1] += dEndY * rw;
            outTurn.hands[i].pos[2] += (-dlx * snCur + dlz * csCur) * rw;
            outTurn.hands[i].swivel = (outTurn.hands[i].swivel || 0) + (turnHandTargetSw[i] - (turnEndPose.hands[i].swivel || 0)) * rw;
          }
        }
      }

      if (actualTurnOverlap > 1e-6 && tv > tLowerStart) {
        const blendU = clamp((tv - tLowerStart) / actualTurnOverlap, 0, 1);
        const lowerU = clamp((tv - tLowerStart) / max(1e-6, standToSitDur), 0, 1);
        reframePoseToRoot(evalStandToSitAt(lowerU), outTurn.root, _bufB);
        return blendPoseSmart(outTurn, _bufB, blendU, {
          figure,
          scale: s,
          footMode: 'ball_pivot',
          skipPelvisClamp: true,
          out: dst,
        });
      }

      if (turnTotalDur > 0.25 && turnLowerOverlap <= 1e-6) {
        const uT = turnT / turnTotalDur;
        const glanceDown = 0.14 * smooth5((uT - 0.72) / 0.18) * (1 - smooth5((uT - 0.94) / 0.06));
        outTurn.head.pitch = (outTurn.head.pitch || 0) + glanceDown;
      }
      return clonePoseInto(dst, outTurn);
    }

    // 2b. Brief natural pause between turn completion and lowering (root-matched & hand-relaxed -> 0 spikes!)
    if (tv < tLowerStart) {
      const pauseSpan = max(1e-6, tLowerStart - tTurnEnd);
      const uP = clamp((tv - tTurnEnd) / pauseSpan, 0, 1);
      clonePoseInto(_bufA, turnEndPose);
      if (turnHandRelaxWin > 0.1) {
        const relaxStart = tLowerStart - turnHandRelaxWin;
        const rw = minJerk(clamp((tv - relaxStart) / turnHandRelaxWin, 0, 1));
        for (let i = 0; i < 2; i++) {
          _bufA.hands[i].pos[0] = lerp(turnEndPose.hands[i].pos[0], turnHandTarget[i][0], rw);
          _bufA.hands[i].pos[1] = lerp(turnEndPose.hands[i].pos[1], turnHandTarget[i][1], rw);
          _bufA.hands[i].pos[2] = lerp(turnEndPose.hands[i].pos[2], turnHandTarget[i][2], rw);
          _bufA.hands[i].swivel = lerp(turnEndPose.hands[i].swivel || 0, turnHandTargetSw[i], rw);
        }
      }
      reframePoseToRoot(s2s0, _bufA.root, _bufB);
      // Pass linear `uP` (blendPoseSmart applies its own smooth C2 channel curves!).
      return blendPoseSmart(_bufA, _bufB, uP, {
        figure,
        scale: s,
        footMode: 'ball_pivot',
        skipPelvisClamp: true,
        out: dst,
      });
    }

    // 3. Lower (`poseStandToSit`) + optional Settle into `seatPlan.pose(0)`
    if (tv < tStandToSitEnd) {
      const uSit = clamp((tv - tLowerStart) / max(1e-6, standToSitDur), 0, 1);
      return clonePoseInto(dst, evalStandToSitAt(uSit));
    }
    if (tv < tLowerEnd) {
      const uSettle = clamp((tv - tStandToSitEnd) / max(1e-6, lowerSettleDur), 0, 1);
      return evalSeatedTransition(figure, s2s1, stayStartPose, uSettle, dst);
    }

    // 4. Living Stay (`planSitting`)
    if (tv < tStayEnd) {
      const stayT = clamp(tv - tStayStart, 0, stayDur);
      return clonePoseInto(dst, seatPlan.pose(stayT, _bufA));
    }

    // 5. Automatic Uncross (`uncross()`) + Draw Feet Back Under Seat Edge (`prepRiseDur`)
    if (tv < tUncrossDone) {
      const uncT = stayDur + clamp(tv - tUncrossStart, 0, uncrossTake);
      return clonePoseInto(dst, uncrossedPlan.pose(uncT, _bufA));
    }
    if (tv < tUncrossEnd) {
      const uPrep = clamp((tv - tUncrossDone) / max(1e-6, prepRiseDur), 0, 1);
      return evalSeatedTransition(figure, uncrossEndPose, rise0, uPrep, dst);
    }

    // 6. Rise (`poseSitStand`) smoothly unfolding into Departure Step 1 (root-matched -> 0 mm surge!)
    if (tv < tRiseEnd) {
      const uRise = clamp((tv - tRiseStart) / max(1e-6, sitToStandDur), 0, 1);
      const risePose = evalRiseAt(uRise);

      // Ease `risePose`'s late standing hands gently toward `departStartPose`'s lateral clearance
      // over the final 35% of `rise` so `rise -> depart` has zero hand-accel or arm-jump spikes.
      if (departStartPose && uRise > 0.65) {
        const hw = minJerk((uRise - 0.65) / 0.35);
        for (let i = 0; i < 2; i++) {
          const dHx = departStartPose.hands[i].pos[0] - rise1Raw.hands[i].pos[0];
          const dHy = departStartPose.hands[i].pos[1] - rise1Raw.hands[i].pos[1];
          const dHz = departStartPose.hands[i].pos[2] - rise1Raw.hands[i].pos[2];
          risePose.hands[i].pos[0] += dHx * hw;
          risePose.hands[i].pos[1] += dHy * hw;
          risePose.hands[i].pos[2] += dHz * hw;
          risePose.hands[i].swivel = (risePose.hands[i].swivel || 0) + ((departStartPose.hands[i].swivel || 0) - (rise1Raw.hands[i].swivel || 0)) * hw;
        }
      }

      if (departPlan && riseDepartBlend > 1e-6 && tv > tDepartStart) {
        const depFrame = (tv - tDepartStart) * fps;
        const depPose = departPlan.pose(depFrame);
        const blendU = clamp((tv - tDepartStart) / riseDepartBlend, 0, 1);
        reframePoseToRoot(risePose, depPose.root, _bufA);
        clonePoseInto(_bufB, depPose);
        // Pass linear `blendU` (blendPoseSmart applies its own smooth C2 channel curves!).
        return blendPoseSmart(_bufA, _bufB, blendU, {
          figure,
          scale: s,
          footMode: 'ball_pivot',
          skipPelvisClamp: true,
          bodyClearance: false,
          out: dst,
        });
      }
      return clonePoseInto(dst, risePose);
    }

    // 7. Departure Walk (`planWalk`)
    if (departPlan) {
      const depFrame = clamp((tv - tDepartStart) * fps, departPlan.startFrame, departPlan.endFrame);
      return clonePoseInto(dst, departPlan.pose(depFrame));
    }
    return clonePoseInto(dst, evalRiseAt(1));
  }

  // 7. Precompute smooth body-outline arm-clearance envelope across [tLowerStart, tRiseEnd]
  //    so dressed figures (including relaxed arms on multi-place sofas & armchairs) stay clear!
  const armClearance = buildVisitArmClearance(
    figure,
    (t) => evalRawPose(t, _bufC),
    tLowerStart,
    tRiseEnd,
    seatYaw,
    norm,
  );

  function evalPose(t = 0, out = null) {
    const tv = Number.isFinite(t) ? clamp(t, 0, totalDuration) : 0;
    const pose = evalRawPose(tv, out);
    if (armClearance) armClearance.apply(pose, tv);
    return pose;
  }

  // Pre-refine soft cushions AFTER all seat planning so planning runs on the fast base mesh
  // while Forward / Reverse / Shuffled evaluations share identical refined topology from frame 0.
  const softSeat = Boolean(seat.isObject3D && isSoftSeat(seat));
  if (softSeat) prepareSoft(seat, { refine: true });

  const planObj = {
    ok: true,
    reason: null,
    figure,
    seat,
    placeIndex,
    duration: totalDuration,
    phases,
    sitAt,
    riseAt,
    seatedInterval: Object.freeze([sitAt, riseAt]),
    seatedPose: seatedLiftoffPose,
    base: clonePose(evalPose(0, _bufOut)),
    pose: evalPose,
    seatPlan,
    uncrossedPlan,
    approachPlan,
    turnPlan: pureTurnPlan,
    backUpPlan,
    departPlan,
    standPoint: Object.freeze(standPelvis.slice()),
    turnPoint: Object.freeze([turnStageX, floorY, turnStageZ]),
    softSeat,
    pressSeat(t = 0, pressOpts = null) {
      if (!seat?.isObject3D) {
        return { active: false, soft: false, depth: 0, sink: 0, contactsCount: 0, meshesTouched: 0, trianglesAdded: 0 };
      }
      // During rising seat-off (between `seatOffAt` and `riseAt`), keep the compressed bowl anchored
      // to `seatedLiftoffPose` so viscoelastic foam never snaps upward into the rising coat tail.
      const useAnchor = t >= seatOffAt;
      return pressSeatSoft(useAnchor ? seatedLiftoffPose : planObj, seat, t, {
        figure,
        seatedPose: seatedLiftoffPose,
        since: sitAt,
        until: riseAt,
        ramp: 0,
        ...(pressOpts || {}),
      });
    },
  };

  // 8. Honest dressed-figure vs seat-structure transfer feasibility check across key transfer
  //    frames (lowering, settled, rising): if a long coat, broad build, or narrow armchair
  //    physically penetrates rigid seat structure (e.g., stretcher ring, sabre legs, wrap arms),
  //    refuse clearly with a structured reason instead of returning a clipping visit!
  if (opts.checkTransfer !== false && seat.isObject3D && figure.root.parent) {
    const stageRoot = figure.root.parent;
    const savedPose = figure.pose ? clonePose(figure.pose) : null;
    const probeTimes = [
      tLowerStart + 0.55 * standToSitDur,
      tLowerStart + 0.92 * standToSitDur,
      ...(lowerSettleDur > 0.05 ? [tStandToSitEnd + 0.50 * lowerSettleDur] : []),
      tStayStart + min(0.25, stayDur * 0.5),
      ...(prepRiseDur > 0.05 ? [tUncrossDone + 0.50 * prepRiseDur] : []),
      tRiseStart + 0.15 * sitToStandDur,
      tRiseStart + 0.48 * sitToStandDur,
      tRiseStart + 0.58 * sitToStandDur,
    ];
    const probeFrames = probeTimes.map((pt) => Math.round(clamp(pt, 0, totalDuration) * fps));
    let hit = null;
    try {
      const checkRes = auditBodies({
        root: stageRoot,
        figures: [figure],
        evalFrame: (f) => {
          const t = f / fps;
          planObj.pressSeat(t);
          figure.applyPose(evalPose(t, _bufOut));
        },
        frames: probeFrames,
        stage: 'exact',
        things: true,
        fps,
      });
      hit = checkRes.violations.find((v) => v.code === 'BODY_THROUGH_THING') || null;
    } finally {
      if (softSeat) planObj.pressSeat(0);
      if (savedPose) {
        figure.applyPose(savedPose);
        figure.root.updateMatrixWorld(true);
      }
    }
    if (hit) {
      const mm = ((hit.measured ?? hit.depth ?? 0) * 1000).toFixed(1);
      return Object.freeze({
        ok: false,
        reason: `Dressed figure (${figure.coat || 'garment'}, ${figure.dims.height.toFixed(2)} m) cannot clear seat structure (${hit.partA} vs ${hit.partB}, ${mm} mm) during sit-down/rise transfer.`,
      });
    }
  }

  return Object.freeze(planObj);
}

/**
 * Convenience wrapper that presses the cushion at `t` and applies `plan.pose(t)`. In this order the clothes lie on
 * the cushion of this moment; the other way round they lie on that of whatever moment was drawn before.
 */
export function applySeatVisit(figure, plan, t = 0, { press = true, out = null } = {}) {
  if (!plan?.ok || typeof plan.pose !== 'function') {
    throw new TypeError('applySeatVisit: expected a valid plan returned by planSeatVisit()');
  }
  if (press && typeof plan.pressSeat === 'function') {
    plan.pressSeat(t);
  }
  const pose = plan.pose(t, out);
  figure.applyPose(pose);
  return pose;
}
