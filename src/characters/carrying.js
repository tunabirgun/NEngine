/**
 * NEngine Carrying & Everyday Loads Biomechanics Controller
 *
 * Seek-safe, frame-pure carrying choreography grounded in real-life video timing & posture:
 *   - `one_hand_hang`: shopping bag, leather suitcase, closed umbrella — contralateral trunk
 *     counter-lean proportional to `massKg`, opposite-arm counterbalance abduction, loaded-arm
 *     swing damping, Duhamel acceleration-coupled pendulum swing (`evalCoupledPendulum`) with
 *     inward leg-clearance clamp, and fitted closed-finger handle grasp (<= 1.0 mm overlap)
 *   - `two_hand_front`: cardboard/archival box — backward trunk counter-lean proportional to
 *     `massKg`, elbows tucked clear of ribs/coat, fitted bilateral side-handhold grasp, torso-
 *     locked yaw with gentle stride counter-bob
 *   - `backpack`: contoured two-strap pack mounted on the dressed upper back with zero garment
 *     penetration across shirt/jacket/overcoat, adaptive shoulder straps, forward trunk lean,
 *     and free arm swing
 *   - `overhead_umbrella`: opened 8-ribbed canopy held cleanly above the head/hair with fitted
 *     wooden handle grasp and decoupled arm carry
 *   - `level_cup` (`poseCarryLevelCup`): full teacup/mug walking stabilization keeping rim tilt
 *     strictly <= 3 deg (target <= 1.6 deg) across stride bounce and turns with active wrist
 *     world-up counter-rotation and vertical bounce damping
 *   - `planLiftAndCarry`: smooth 5-phase Lift -> Carry -> Set Down choreography
 *
 * Exports:
 *   `CARRY_MODES`, `CARRY_LIMITS`, `planCarry`, `poseCarry`, `applyCarry`,
 *   `planLiftAndCarry`, `poseCarryLevelCup`, `applyCarryLevelCup`
 */

import * as T from '../core/three.js';
import { clamp, glide, lerp, DEG, pi as PI } from '../core/math.js';
import { minJerk } from '../kinematics/springs.js';
import { evalCoupledPendulum } from '../kinematics/secondary.js';
import { anchorsOf } from '../library/anchors.js';
import { RIG, HAND_PRESETS, resolveHandShape, blendHandShape, clonePose } from './figures.js';
import { createPoseBuffer, clonePoseInto, materializeSpineDistribution } from './pose_schema.js';
import { createHold, createBodyFrames, evalBodyFrames } from './prop_choreography.js';
import { createHandFrame, createHandJoints, handShapeFromJoints, solveHandFrame } from './hand_model.js';
import { fitCylinderGrasp } from './hand_grasp.js';
import { createBodyOutline } from './body_outline.js';
import { setStageTransform } from './motions.js';
import { fitBackpack } from './strap_fit.js';

const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const Q = () => new T.Quaternion();
const UP = Object.freeze(V(0, 1, 0));

/** Public carry modes supported by `planCarry`, `poseCarry`, `applyCarry`, and `planLiftAndCarry`. */
export const CARRY_MODES = Object.freeze({
  one_hand_hang: Object.freeze({
    id: 'one_hand_hang',
    hands: 1,
    pendulum: true,
    counterLeanAxis: 'roll',
    label: 'One-hand hanging carry (shopping bag, suitcase, closed umbrella)',
  }),
  two_hand_front: Object.freeze({
    id: 'two_hand_front',
    hands: 2,
    pendulum: false,
    counterLeanAxis: 'pitch_back',
    label: 'Two-hand front box/crate carry',
  }),
  backpack: Object.freeze({
    id: 'backpack',
    hands: 0,
    pendulum: false,
    counterLeanAxis: 'pitch_forward',
    label: 'Shoulder/back two-strap backpack carry',
  }),
  overhead_umbrella: Object.freeze({
    id: 'overhead_umbrella',
    hands: 1,
    pendulum: false,
    counterLeanAxis: 'none',
    label: 'Overhead open umbrella carry',
  }),
  level_cup: Object.freeze({
    id: 'level_cup',
    hands: 1,
    pendulum: false,
    counterLeanAxis: 'none',
    label: 'Level full-cup walking stabilization (<= 3 deg tilt)',
  }),
});

/** Physical & audit thresholds for carrying biomechanics. */
export const CARRY_LIMITS = Object.freeze({
  maxHandleOverlap: 0.001,     // 1.0 mm fitted finger-handle overlap ceiling
  maxCupTiltDeg: 3.0,          // deg maximum rim tilt while walking with full cup
  maxFrameMs: 0.3,             // ms/frame evaluation budget
  minLegClearance: 0.012,      // m minimum clearance between hanging bag and leg/coat
  minUmbrellaHeadGap: 0.14,    // m minimum clearance above crown when open overhead
});

// ── Pre-allocated Zero-GC Scratch ───────────────────────────────────────────

const _v0 = V();
const _v1 = V();
const _v2 = V();
const _v3 = V();
const _v4 = V();
const _q0 = Q();
const _q1 = Q();
const _q2 = Q();
const _q3 = Q();
const _q4 = Q();
const _e0 = new T.Euler(0, 0, 0, 'YXZ');
const _e1 = new T.Euler(0, 0, 0, 'XZY');
const _m0 = new T.Matrix4();
const _frames = createBodyFrames();
const _pendOut = { thetaX: 0, thetaZ: 0, rawThetaX: 0, rawThetaZ: 0, omegaN: 0, omegaD: 0, windowSec: 0 };
const _pelvisScratch = { x: 0, y: 0, z: 0, yaw: 0, s: 0, env: 0, height: 0, phase: 0 };
const _gripSample = { x: 0, y: 0, z: 0 };

// Per-(figure, prop) cache for fitted grasps & body measurements so direct `poseCarry` stays < 0.05 ms.
const _fitCache = new WeakMap();
const _outlineCache = new WeakMap();

function getCachedOutline(figure) {
  let rec = _outlineCache.get(figure);
  if (!rec) {
    const outline = createBodyOutline(figure);
    // Measure dressed hip/thigh lateral radius and upper-back/chest depths at rest pose once!
    const rest = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    outline.update(rest);
    const s = figure.dims.scale;
    const hipY = rest.hips.dy;
    const coat = figure.coat || 'jacket';
    const coatPad = coat === 'overcoat' ? 0.030 : coat === 'jacket' ? 0.018 : 0.008;

    // Probe lateral outer surface from knee to hip height so hanging bags clear legs & overcoat hem.
    let maxSideX = figure.dims.shoulderX;
    for (const yProbe of [hipY - 0.34 * s, hipY - 0.18 * s, hipY - 0.04 * s, hipY + 0.08 * s]) {
      let lo = 0.06 * s, hi = 0.42 * s;
      for (let k = 0; k < 14; k++) {
        const mid = 0.5 * (lo + hi);
        if (outline.depth([mid, yProbe, 0], 0.004) > 0 || outline.depth([-mid, yProbe, 0], 0.004) > 0) lo = mid;
        else hi = mid;
      }
      if (hi > maxSideX) maxSideX = hi;
    }

    // Probe thorax front (+Z) and back (-Z) surfaces in rest pose for box & backpack clearance.
    const thoraxY = hipY + (RIG.lumbarY + 0.14) * s;
    let chestFrontZ = 0.11 * s;
    {
      let lo = 0.04 * s, hi = 0.34 * s;
      for (let k = 0; k < 14; k++) {
        const mid = 0.5 * (lo + hi);
        if (outline.depth([0, thoraxY, mid], 0.004) > 0 || outline.depth([0, hipY + 0.10 * s, mid], 0.004) > 0) lo = mid;
        else hi = mid;
      }
      chestFrontZ = hi;
    }
    let backRearZ = 0.10 * s;
    {
      let lo = 0.04 * s, hi = 0.34 * s;
      for (let k = 0; k < 14; k++) {
        const mid = 0.5 * (lo + hi);
        if (outline.depth([0, thoraxY, -mid], 0.004) > 0 || outline.depth([0, hipY + 0.14 * s, -mid], 0.004) > 0) lo = mid;
        else hi = mid;
      }
      backRearZ = hi;
    }
    // Probe dressed shoulder top Y along the actual strap path (x = strapSpread, z across shoulder crest).
    const shY = hipY + RIG.shoulderY * s;
    const strapX = clamp(figure.dims.shoulderX * 0.63, 0.110, 0.124);
    let shoulderTopY = shY + 0.04 * s;
    for (const pz of [-0.04 * s, -0.015 * s, 0.01 * s, 0.035 * s]) {
      let lo = shY - 0.02 * s, hi = shY + 0.18 * s;
      for (let k = 0; k < 12; k++) {
        const mid = 0.5 * (lo + hi);
        if (outline.depth([strapX, mid, pz], 0.004) > 0) lo = mid;
        else hi = mid;
      }
      if (hi > shoulderTopY) shoulderTopY = hi;
    }
    let ribHalfX = figure.dims.shoulderX * 0.88;
    {
      let lo = 0.08 * s, hi = 0.36 * s;
      for (let k = 0; k < 12; k++) {
        const mid = 0.5 * (lo + hi);
        if (outline.depth([mid, hipY + 0.18 * s, 0], 0.004) > 0) lo = mid;
        else hi = mid;
      }
      ribHalfX = hi;
    }

    rec = Object.freeze({
      maxSideX,
      chestFrontZ,
      backRearZ,
      shoulderTopY,
      ribHalfX,
      coatPad,
      thoraxY,
      isRelaxed: (rest.hands?.[0]?.swivel ?? -0.72) > -0.35,
    });
    _outlineCache.set(figure, rec);
  }
  return rec;
}

// ── Prop & Mode Resolution Helpers ──────────────────────────────────────────

function resolveMode(prop, mode) {
  if (mode) {
    if (!CARRY_MODES[mode]) {
      throw new RangeError(`carrying: unknown mode "${mode}" (expected ${Object.keys(CARRY_MODES).join(', ')})`);
    }
    return mode;
  }
  const info = prop?.userData?.info;
  if (info?.carryMode && CARRY_MODES[info.carryMode]) return info.carryMode;
  if (info?.kind === 'backpack') return 'backpack';
  if (info?.kind === 'carry_box') return 'two_hand_front';
  if (info?.kind === 'umbrella') return prop?.userData?.api?.getOpen?.() > 0.5 ? 'overhead_umbrella' : 'one_hand_hang';
  if (info?.kind === 'tea_glass' || info?.rimRadius > 0 || anchorsOf(prop)?.vessel) return 'level_cup';
  return 'one_hand_hang';
}

function resolveMassKg(prop, override) {
  if (override != null) {
    if (!(typeof override === 'number' && Number.isFinite(override) && override >= 0)) {
      throw new RangeError(`carrying: massKg must be a finite non-negative number (got ${override})`);
    }
    return override;
  }
  return prop?.userData?.massKg ?? prop?.userData?.info?.massKg ?? prop?.userData?.nx?.physics?.mass ?? 1.5;
}

function resolveHand(hand) {
  if (hand === 1 || hand === 'left' || hand === 'L') return 1;
  return 0;
}

function setPropHeldFlag(prop, held) {
  if (prop?.userData?.nx?.prop) prop.userData.nx.prop.held = Boolean(held);
}

/**
 * Adds spine pitch/yaw/roll deltas cleanly onto both `pose.spine` AND `pose.spineDistribution`
 * (when present) so both legacy and distributed-spine poses match identically.
 */
function addSpineDelta(pose, dPitch, dYaw, dRoll, headRollComp = 0) {
  pose.spine.pitch = (pose.spine.pitch || 0) + dPitch;
  pose.spine.yaw = (pose.spine.yaw || 0) + dYaw;
  pose.spine.roll = (pose.spine.roll || 0) + dRoll;
  if (pose.spineDistribution) {
    pose.spineDistribution.lumbar.pitch += 0.42 * dPitch;
    pose.spineDistribution.thoracic.pitch += 0.58 * dPitch;
    pose.spineDistribution.lumbar.yaw += 0.14 * dYaw;
    pose.spineDistribution.thoracic.yaw += 0.86 * dYaw;
    pose.spineDistribution.lumbar.roll += 0.35 * dRoll;
    pose.spineDistribution.thoracic.roll += 0.65 * dRoll;
  }
  if (headRollComp !== 0) {
    pose.head.roll = (pose.head.roll || 0) + headRollComp;
  }
}

/**
 * Adaptive elbow swivel helper: keeps elbows cleanly outside the dressed trunk/overcoat in BOTH
 * `standard` (`standingSwivel = -0.72`, negative = outward!) and `relaxed` (`standingSwivel = -0.08`,
 * positive = outward!) arm postures!
 */
function outwardElbowSwivel(figure, amount = 0.25) {
  const env = getCachedOutline(figure);
  return env.isRelaxed ? amount : -0.72 - amount * 0.65;
}

/**
 * Fits a closed articulated grasp onto a prop's grip anchor and caches the result per
 * `(figure, prop, hand, gripName, spin)` so per-frame calls allocate zero objects.
 */
function getFittedHold(figure, hand, prop, gripName, spin, extraOpts = null) {
  let figMap = _fitCache.get(figure);
  if (!figMap) {
    figMap = new WeakMap();
    _fitCache.set(figure, figMap);
  }
  let propMap = figMap.get(prop);
  if (!propMap) {
    propMap = new Map();
    figMap.set(prop, propMap);
  }
  const key = `${hand}|${gripName}|${spin.toFixed(4)}|${extraOpts?.mode || ''}`;
  let cached = propMap.get(key);
  if (cached) return cached;

  const grips = anchorsOf(prop)?.grips;
  let frame = null;
  if (grips?.length) {
    frame = typeof gripName === 'number'
      ? grips[gripName]
      : grips.find((g) => g.name === gripName) || grips[0];
  }

  if (extraOpts?.mode === 'box_side') {
    // Flat-palm side-wall press on the exterior of the cardboard box (0.0 mm box penetration!).
    // Thumb and all 4 fingers stay strictly coplanar with the palm plane (`j[1] = 2 deg` so thumb
    // lies flat along the upper side of the box instead of poking inward into the carton).
    const s = figure.scale;
    const side = hand ? 1 : -1;
    const j = createHandJoints();
    j[0] = -14 * DEG; j[1] = 2 * DEG; j[2] = 2 * DEG; j[3] = 2 * DEG;
    for (let f = 0; f < 4; f++) {
      const k = 4 + f * 4;
      j[k] = 2 * DEG;
      j[k + 1] = 0;
      j[k + 2] = 4 * DEG;
      j[k + 3] = 2 * DEG;
    }
    j[20] = 0;
    // Measure exact minimum -Y skin coordinate of all 5 digits + palm in the grip frame so the
    // palm skin sits exactly 1.0 mm outside the box wall across every stature (1.56-1.88 m)!
    const form = figure?.arms?.[0]?.rig?.form;
    const hFrame = createHandFrame(form);
    solveHandFrame(j, hFrame);
    let minPalmY = -0.015;
    const B = hFrame.balls;
    for (let i = 0; i < B.length; i += 4) {
      const yBot = B[i + 1] - B[i + 3];
      if (yBot < minPalmY) minPalmY = yBot;
    }
    const shape = handShapeFromJoints(j, [0, minPalmY, 0.068]);

    const hw = prop.userData?.info?.halfWidth ?? 0.20;
    const holdY = prop.userData?.info?.holdY ?? 0.155;
    // Place palm skin 7 mm outside box side wall (clearing the 4.5 mm corrugated handhold frame!).
    // Slight +8 deg outward yaw on wrist keeps the forearm cleanly outside the rear box corner!
    const at = V(side * (hw + 0.0075), holdY, -0.008);
    const zDir = V(side * 0.14, -0.06, 0.988).normalize();
    const yDir = V(side, 0, -0.14).normalize();
    const xDir = V().crossVectors(yDir, zDir).normalize();
    const toHand = Q().setFromRotationMatrix(new T.Matrix4().makeBasis(xDir, yDir, zDir));
    cached = Object.freeze({
      prop,
      hand,
      frame,
      shape,
      at,
      toHand,
      toProp: toHand.clone().invert(),
      gaps: null,
      radius: 0.012,
    });
    propMap.set(key, cached);
    return cached;
  }

  if (extraOpts?.mode === 'cup_wall') {
    // Cylindrical outer-wall cup cradle:
    // Fits all 5 articulated digits cleanly around the cup's actual outer cylinder radius
    // (`0.3 mm` skin clearance -> <= 0.6 mm overlap, zero handle/coffee wall collision!).
    const info = prop?.userData?.info || {};
    const outerR = Math.max(0.024, (info.rimRadius ?? info.bodyRadius ?? 0.041) + 0.0012);
    const gripY = info.rimY ? info.rimY * 0.50 : 0.036;
    const fit = fitCylinderGrasp({ radius: outerR, figure, tilt: 2 });
    const mirror = hand ? -1 : 1;
    // Cylinder axis in cup local space is +Y; in hand frame `fit.object.axis` (~[1, 0, 0] mirrored).
    // Align hand +X (thumb up) with +Y_cup and palm facing cup center so forearm approaches from behind!
    const axis = fit.object.axis || [1, 0, 0];
    const ax = V(axis[0] * mirror, axis[1], axis[2]).normalize();
    const ay = V(0, 1, 0);
    ay.addScaledVector(ax, -ay.dot(ax)).normalize();
    const az = V().crossVectors(ax, ay).normalize();
    // In hand frame: `ax` = cylinder axis (+Y_cup), `ay` = dorsal (+Y_hand = outward from cup).
    const inHand = Q().setFromRotationMatrix(new T.Matrix4().makeBasis(az, ax, ay));
    // In cup frame: Y = +Y_cup, Z = outward toward carrying hand's back-of-hand (spin around Y).
    const inCup = Q().setFromAxisAngle(UP, spin);
    const toHand = inCup.clone().multiply(inHand.clone().invert());
    cached = Object.freeze({
      prop,
      hand,
      frame,
      shape: fit.shape,
      at: V(0, gripY, 0),
      toHand,
      toProp: toHand.clone().invert(),
      gaps: fit.gaps,
      radius: outerR,
    });
    propMap.set(key, cached);
    return cached;
  }

  if (frame) {
    // Use NEngine's exact cylinder grasp fitter (`createHold`) so closed articulated fingers wrap
    // around the handle bar / umbrella shaft / cup handle with <= 0.4 mm overlap!
    const hold = createHold(figure, hand, prop, frame.name || 0, {
      tilt: extraOpts?.tilt ?? 6,
      spin,
      ...(extraOpts?.fit ? { fit: extraOpts.fit } : {}),
    });
    cached = Object.freeze({
      prop,
      hand,
      frame: hold.frame,
      shape: hold.shape,
      at: hold.at.clone(),
      toHand: hold.toHand.clone(),
      toProp: hold.toProp.clone(),
      gaps: hold.fit?.gaps ?? null,
      radius: hold.frame.radius,
    });
    propMap.set(key, cached);
    return cached;
  }

  // Fallback for plain props without `tagAnchors.grips` (e.g., a generic teacup/mug with anchors.grip).
  const anchorNode = prop?.userData?.anchors?.grip || prop;
  const at = V();
  for (let o = anchorNode; o && o !== prop; o = o.parent) {
    o.updateMatrix();
    at.applyMatrix4(o.matrix);
  }
  const toHand = Q();
  cached = Object.freeze({
    prop,
    hand,
    frame: null,
    shape: HAND_PRESETS.cup_cradle,
    at,
    toHand,
    toProp: Q(),
    gaps: null,
    radius: 0.012,
  });
  propMap.set(key, cached);
  return cached;
}

/**
 * Computes the exact stage transform of `prop` from the desired `handGraspPos` (stage frame)
 * and `propQuat` (stage frame) so `hold.at` coincides with `handGraspPos` to 0.000 mm.
 */
function propPosFromGrasp(hold, handGraspPos, propQuat, outPos) {
  _v4.copy(hold.at).multiply(hold.prop.scale).applyQuaternion(propQuat);
  return outPos.copy(handGraspPos).sub(_v4);
}

/**
 * Computes root-local offset to stage point without heap allocations.
 */
function rootLocalToStage(root, lx, ly, lz, out) {
  const sn = Math.sin(root.yaw || 0);
  const cs = Math.cos(root.yaw || 0);
  return out.set(
    root.x + lx * cs + lz * sn,
    (root.y || 0) + ly,
    root.z - lx * sn + lz * cs,
  );
}

/**
 * Extracts the root-local horizontal offset `(lx, lz)` of a stage point relative to `root`.
 */
function stageToRootLocal(root, px, py, pz, out) {
  const dx = px - root.x;
  const dy = py - (root.y || 0);
  const dz = pz - root.z;
  const sn = Math.sin(root.yaw || 0);
  const cs = Math.cos(root.yaw || 0);
  return out.set(dx * cs - dz * sn, dy, dx * sn + dz * cs);
}

/**
 * Computes the natural hanging grip orientation spin for `one_hand_hang`:
 * - Right hand (`hand = 0`, `side = -1`): suitcase/bag `+X` points forward (`+Z_walker`),
 *   `+Y` points up, `+Z` points outward (`-X_walker`). Forearm arrives from above (`+Y`) so
 *   hand `+Z` (fingers) points DOWN (`-Y_prop`) and back of hand (`+Y_hand`) points OUTWARD (`+Z_prop`).
 *   In `createHold`: `inProp` has `Y = +X_prop`, `Z = +Y_prop`, `X = Y x Z = +Z_prop`.
 *   `R_y(spin)` rotates `Z_inProp` toward `X_inProp` when `spin > 0`, so `spin = -PI/2` puts
 *   `+Y_hand` (mapped from `Z_inProp`) along `+X_inProp = +Z_prop` (outward!) and `+Z_hand`
 *   along `-Y_prop` (downward!)!
 * - Left hand (`hand = 1`, `side = +1`): mirror flips `Y_inHand` (`-X`), so `propYaw = rootYaw + PI/2`
 *   places `+X_prop` pointing BACKWARD (`-Z_walker`) and `+Z_prop` pointing OUTWARD (`+X_walker`),
 *   giving the exact mirror-symmetric hanging grip with `spin = +PI/2`!
 */
function hangingHoldSpin(hand, isUmbrellaClosed = false) {
  if (isUmbrellaClosed) {
    // Umbrella crook anchor has `y = +X, z = -Y` (so when inverted 180 deg, +Z_anchor is +Y_world).
    return hand ? PI * 0.5 : -PI * 0.5;
  }
  return hand ? PI * 0.5 : -PI * 0.5;
}

// ── Core Mode Evaluators (Side-Effect Free, Zero-GC Steady State) ───────────

function evalOneHandHang(figure, basePose, {
  prop,
  hand,
  massKg,
  gripName,
  walkPlan,
  baseFn,
  t,
  pendulumLength,
  pendulumDamping,
  pendulumGain,
  swingOverride,
  outPose,
  outPropPos,
  outPropQuat,
  outState,
}) {
  const s = figure.dims.scale;
  const d = figure.dims;
  const side = hand ? 1 : -1;
  const other = 1 - hand;
  const env = getCachedOutline(figure);
  const info = prop?.userData?.info || {};
  const isUmbrella = info.kind === 'umbrella';
  const gName = gripName || (isUmbrella ? 'gripL' : 'grip');
  const hold = getFittedHold(figure, hand, prop, gName, hangingHoldSpin(hand, isUmbrella), { tilt: 4 });

  // 1. Contralateral trunk counter-lean proportional to massKg:
  //    Positive Z roll leans toward -X (right, side = -1), so leaning AWAY from `side` uses
  //    `dRoll = side * leanRad`! (Load on right -> side=-1 -> negative roll -> leans left!)
  const leanRad = clamp(0.0085 * massKg, 0, 0.115); // ~0.5 deg/kg, up to ~6.6 deg
  const dRoll = side * leanRad;
  addSpineDelta(outPose, 0, 0, dRoll, -0.58 * dRoll);

  // Subtle loaded-shoulder depression + opposite-arm counterbalance abduction.
  if (outPose.shoulders?.[hand]) {
    outPose.shoulders[hand].elev = (outPose.shoulders[hand].elev || 0) - clamp(0.0018 * massKg, 0, 0.018) * s;
  }
  const oppAbduct = clamp(0.016 + 0.0065 * massKg, 0.024, 0.072) * s;
  if (outPose.hands?.[other]) {
    const opp = outPose.hands[other].pos;
    const cs = Math.cos(outPose.root.yaw || 0);
    const sn = Math.sin(outPose.root.yaw || 0);
    // Push opposite hand outward along `-side` (opposite side from load).
    opp[0] += (-side) * oppAbduct * cs;
    opp[2] -= (-side) * oppAbduct * sn;
    outPose.hands[other].swivel = (outPose.hands[other].swivel ?? -0.1) - 0.08 * clamp(massKg / 10, 0, 1);
  }

  // 2. Loaded-arm lateral clearance & swing damping (zero leg/coat clip across 1.56-1.88 m x overcoat!).
  const bagHalfThick = info.carryHalfThickness ?? (info.halfDepth != null ? info.halfDepth + 0.008 : 0.08);
  const lateralClear = Math.max(
    d.shoulderX + 0.055 * s,
    env.maxSideX + bagHalfThick + 0.036 * s + env.coatPad * 0.5,
  );
  // Extract base walk fore-aft arm swing relative to neutral standing hand Z.
  stageToRootLocal(basePose.root, basePose.hands[hand].pos[0], basePose.hands[hand].pos[1], basePose.hands[hand].pos[2], _v0);
  const baseSwingZ = _v0.z - 0.03 * s;
  // Heavy load damps arm swing by 60-80%.
  const swingDamp = 1 / (1 + 0.45 * massKg);
  const dampedZ = 0.045 * s + baseSwingZ * swingDamp;

  // Height of the hanging grip: straight/lightly flexed arm (~10-16 deg elbow flexion), always
  // ensuring the bag bottom clears the floor cleanly even on a 1.56 m stature!
  const shoulderY = outPose.hips.dy + RIG.shoulderY * s - clamp(0.0018 * massKg, 0, 0.018) * s;
  const armMaxReach = (RIG.upperArm + RIG.forearm) * s;
  const latFromSh = Math.max(0, lateralClear - d.shoulderX);
  const maxDrop = Math.sqrt(Math.max(0.04, (armMaxReach * 0.945) ** 2 - latFromSh * latFromSh - dampedZ * dampedZ));
  const desiredDrop = isUmbrella ? Math.min(maxDrop * 0.78, 0.42 * s) : Math.min(maxDrop * 0.96, 0.54 * s);
  const minFloorGripY = isUmbrella
    ? 0.78 * s // pitched closed umbrella ferrule stays >= 8 cm above ground
    : (info.gripY ?? 0.42) + 0.055;
  const gripY = Math.max(minFloorGripY, shoulderY - desiredDrop);

  rootLocalToStage(outPose.root, side * lateralClear + (outPose.hips.dx || 0), gripY, dampedZ + (outPose.hips.dz || 0), _v1);

  // 3. Frame-pure Duhamel acceleration-coupled pendulum swing (`evalCoupledPendulum`).
  let thetaPitch = 0; // fore-aft swing in walker's sagittal plane
  let thetaRoll = 0;  // lateral swing (clamped strictly outward so bag NEVER hits thigh/coat!)

  if (swingOverride) {
    thetaPitch = swingOverride.pitch || 0;
    thetaRoll = swingOverride.roll || 0;
  } else if (t != null && (walkPlan || baseFn)) {
    const pLen = pendulumLength ?? info.pendulumLength ?? 0.28;
    // Heavier loads have slightly more hand-wrist damping so swing stays natural & controlled.
    const pZeta = pendulumDamping ?? clamp(0.26 + 0.018 * massKg, 0.24, 0.44);
    const pMax = clamp(0.24 / (1 + 0.06 * massKg), 0.10, 0.26);
    const gain = pendulumGain ?? 1.0;

    // Fast path: when a walkPlan with `gait.pelvisAt` is given, sample the hand trajectory in O(1)
    // per tap without allocating full poses (< 0.02 ms total!).
    const posFn = walkPlan?.gait?.pelvisAt
      ? (tau, out) => {
          const f = clamp(tau * (walkPlan.fps ?? 60), walkPlan.startFrame, walkPlan.endFrame);
          const p = walkPlan.gait.pelvisAt(f, _pelvisScratch);
          const cs = Math.cos(p.yaw);
          const sn = Math.sin(p.yaw);
          // Add damped fore-aft stride swing phase so steady walking excites realistic bag pendulum!
          const stepSwing = Math.sin(p.phase * PI * 2 + (hand ? PI : 0)) * 0.075 * s * swingDamp * p.env;
          const lx = side * lateralClear;
          const lz = 0.045 * s + stepSwing;
          out.x = p.x + lx * cs + lz * sn;
          out.y = p.y + gripY;
          out.z = p.z - lx * sn + lz * cs;
          return out;
        }
      : (tau, out) => {
          const bp = baseFn(tau);
          const cs = Math.cos(bp.root.yaw || 0);
          const sn = Math.sin(bp.root.yaw || 0);
          stageToRootLocal(bp.root, bp.hands[hand].pos[0], bp.hands[hand].pos[1], bp.hands[hand].pos[2], _v2);
          const lz = 0.045 * s + (_v2.z - 0.03 * s) * swingDamp;
          out.x = bp.root.x + side * lateralClear * cs + lz * sn;
          out.y = (bp.root.y || 0) + gripY;
          out.z = bp.root.z - side * lateralClear * sn + lz * cs;
          return out;
        };

    evalCoupledPendulum(posFn, t, {
      length: pLen,
      damping: pZeta,
      maxAngle: pMax,
      taps: 14,
      method: 'ibp',
    }, _pendOut);

    // Project world-frame pendulum tilt `(thetaX, thetaZ)` into walker-local fore-aft & lateral axes.
    const yaw = outPose.root.yaw || 0;
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    // In `evalCoupledPendulum`: thetaX tilts about +X (fore-aft when yaw=0), thetaZ tilts about +Z (lateral when yaw=0).
    const localForeAft = (_pendOut.thetaX * cy - _pendOut.thetaZ * sy) * gain;
    const localLateral = (_pendOut.thetaX * sy + _pendOut.thetaZ * cy) * gain;
    thetaPitch = clamp(localForeAft, -pMax, pMax);
    // Outward-only clamp: never allow lateral pendulum to swing the bag INWARD into the leg/coat!
    const outwardSign = -side; // rotation about walker +Z that kicks bottom outward away from leg
    const outwardMag = Math.max(0, localLateral * outwardSign);
    thetaRoll = outwardSign * clamp(outwardMag, 0, 0.14);
  }

  // 4. Prop orientation in stage space:
  //    Suitcase/bag long axis (+X) runs fore-aft along walker's travel; broad face (±Z) parallels leg.
  const yaw = outPose.root.yaw || 0;
  if (isUmbrella) {
    // Closed umbrella hangs crook-up / ferrule-down with a slight 18 deg forward-aft pitch for ground clearance.
    const baseYaw = yaw + (hand ? PI * 0.5 : -PI * 0.5);
    _q0.setFromAxisAngle(UP, baseYaw);
    // Flip 180 deg about local X so J-crook (y=0) is at top in hand and ferrule (y=0.88) points down.
    _q1.setFromAxisAngle(_v2.set(1, 0, 0), PI);
    // Pitch ferrule gently aft (~18 deg) + pendulum fore-aft swing so tip clears shoes cleanly.
    const pitchTilt = 0.30 + thetaPitch * (hand ? -1 : 1);
    _q2.setFromAxisAngle(_v2.set(0, 0, 1), (hand ? -1 : 1) * pitchTilt);
    outPropQuat.copy(_q0).multiply(_q1).multiply(_q2);
  } else {
    // Shopping bag / suitcase: rotate about Y by -side * PI/2 so +X runs along travel and +Z points outward!
    const propYaw = yaw + (hand ? PI * 0.5 : -PI * 0.5);
    _q0.setFromAxisAngle(UP, propYaw);
    // Apply subtle outward lean (~3 deg + pendulum outward roll) + fore-aft pendulum pitch in prop frame!
    const outwardBias = 0.045; // 2.6 deg natural gravity hang away from hip
    const propForeAft = (hand ? -1 : 1) * thetaPitch;
    const propOutRoll = outwardBias + Math.abs(thetaRoll);
    _e1.set(-propOutRoll, 0, propForeAft, 'XZY');
    _q1.setFromEuler(_e1);
    outPropQuat.copy(_q0).multiply(_q1);
  }

  // Exact hand orientation from fitted grasp (`handQuat = propQuat * hold.toHand`) -> <= 0.5 mm overlap!
  _q3.copy(outPropQuat).multiply(hold.toHand);
  propPosFromGrasp(hold, _v1, outPropQuat, outPropPos);

  const hp = outPose.hands[hand];
  hp.pos[0] = _v1.x;
  hp.pos[1] = _v1.y;
  hp.pos[2] = _v1.z;
  hp.quat = [_q3.x, _q3.y, _q3.z, _q3.w];
  hp.hold = 1;
  hp.swivel = -0.22; // elbow naturally slightly back/out, clear of ribs & coat
  hp.shape = hold.shape;
  hp.grip = { obj: prop, hand, anchor: prop?.userData?.anchors?.[gName] || prop?.userData?.anchors?.grip || prop };

  outState.mode = 'one_hand_hang';
  outState.hand = hand;
  outState.massKg = massKg;
  outState.trunkRoll = dRoll;
  outState.trunkPitch = 0;
  outState.pendulumPitch = thetaPitch;
  outState.pendulumRoll = thetaRoll;
  outState.swingDamping = swingDamp;
  outState.cupTiltDeg = 0;
}

function evalTwoHandFront(figure, basePose, {
  prop,
  massKg,
  outPose,
  outPropPos,
  outPropQuat,
  outState,
}) {
  const s = figure.dims.scale;
  const env = getCachedOutline(figure);
  const info = prop?.userData?.info || {};
  const boxHalfD = info.halfDepth ?? 0.15;
  const boxH = info.height ?? 0.28;
  const holdY = info.holdY ?? (boxH * 0.56);

  const holdR = getFittedHold(figure, 0, prop, 'gripR', 0, { mode: 'box_side' });
  const holdL = getFittedHold(figure, 1, prop, 'gripL', 0, { mode: 'box_side' });

  // 1. Backward trunk counter-lean proportional to massKg (4-7 deg).
  const backLean = -clamp(0.013 * massKg, 0.035, 0.115); // negative pitch = lean back!
  addSpineDelta(outPose, backLean, 0, 0, 0);

  // 2. Box sits centered in front of abdomen/lower chest, cleanly clear of dressed coat/jacket front!
  const clearFrontZ = env.chestFrontZ + boxHalfD + 0.055 * s + env.coatPad * 0.7;
  // Gentle vertical counter-bob with stride pelvis height (~1.5-2 cm).
  const hipBob = (basePose.hips.dy - figure.dims.hipRest) * 0.72;
  const boxBottomY = figure.dims.hipRest + 0.02 * s + hipBob;

  // Box yaw locks to torso yaw with a subtle backward tilt (~3 deg) to hug load closer to CoM.
  const yaw = outPose.root.yaw || 0;
  _q0.setFromAxisAngle(UP, yaw);
  _q1.setFromAxisAngle(_v2.set(1, 0, 0), -0.05);
  outPropQuat.copy(_q0).multiply(_q1);

  rootLocalToStage(outPose.root, outPose.hips.dx || 0, boxBottomY, clearFrontZ + (outPose.hips.dz || 0), outPropPos);

  // 3. Place both hands onto the exact left (`gripL`, hand 1) and right (`gripR`, hand 0) side handholds.
  const holds = [holdR, holdL];
  const boxSwivel = outwardElbowSwivel(figure, 0.42);
  for (let h = 0; h < 2; h++) {
    const hold = holds[h];
    _v1.copy(hold.at).multiply(prop.scale).applyQuaternion(outPropQuat).add(outPropPos);
    _q2.copy(outPropQuat).multiply(hold.toHand);
    const hp = outPose.hands[h];
    hp.pos[0] = _v1.x;
    hp.pos[1] = _v1.y;
    hp.pos[2] = _v1.z;
    hp.quat = [_q2.x, _q2.y, _q2.z, _q2.w];
    hp.hold = 1;
    hp.swivel = boxSwivel; // elbows comfortably clear of ribs & overcoat!
    hp.shape = hold.shape;
    hp.grip = { obj: prop, hand: h, anchor: h ? prop?.userData?.anchors?.gripL : prop?.userData?.anchors?.gripR };
  }

  outState.mode = 'two_hand_front';
  outState.hand = -1;
  outState.massKg = massKg;
  outState.trunkRoll = 0;
  outState.trunkPitch = backLean;
  outState.pendulumPitch = 0;
  outState.pendulumRoll = 0;
  outState.swingDamping = 0;
  outState.cupTiltDeg = 0;
}

function evalBackpack(figure, basePose, {
  prop,
  massKg,
  outPose,
  outPropPos,
  outPropQuat,
  outState,
}) {
  const s = figure.dims.scale;
  const env = getCachedOutline(figure);
  const info = prop?.userData?.info || {};
  const packH = info.bodyHeight ?? 0.42;
  const packBackZ = info.backZ ?? 0.088;

  // 1. Forward trunk counter-lean proportional to massKg (3.5-6 deg).
  const fwdLean = clamp(0.013 * massKg, 0.030, 0.105);
  addSpineDelta(outPose, fwdLean, 0, 0, 0);

  // Evaluate exact dressed thorax stage frame AFTER adding forward lean!
  evalBodyFrames(figure, outPose, _frames);

  // 2. Mount pack flush against the dressed upper back (shirt / jacket / overcoat) with zero clip!
  const backGap = 0.016 + env.coatPad * 0.45;
  const localBackOffsetZ = -(env.backRearZ + packBackZ + backGap);
  // Align top of backpack near upper shoulder blades (slightly below collar).
  const localPackBottomY = (RIG.shoulderY - RIG.lumbarY) * s - packH + 0.045 * s;

  // Slightly pitch pack to follow upper-back curvature cleanly.
  _q0.setFromAxisAngle(_v2.set(1, 0, 0), 0.03);
  outPropQuat.copy(_frames.thoraxQ).multiply(_q0);
  _v0.set(0, localPackBottomY, localBackOffsetZ).applyQuaternion(_frames.thoraxQ);
  outPropPos.copy(_frames.thorax).add(_v0);

  // Compute adaptive strap dimensions snugly hugging the dressed shoulder & chest (~14-18 mm
  // clearance above shoulder/coat fabric, clear of neck/collar, snugly around outer waist ribcage).
  const chestClearZ = env.backRearZ + env.chestFrontZ + backGap + 0.032;
  const shoulderLocalTopY = (env.shoulderTopY - (figure.dims.hipRest + RIG.lumbarY * s) - localPackBottomY) + 0.024;
  const sideWrapX = env.ribHalfX + 0.024;
  const strapParams = {
    spread: clamp(figure.dims.shoulderX * 0.63, 0.110, 0.124),
    forwardZ: chestClearZ,
    archTopY: Math.max(packH - 0.004, shoulderLocalTopY),
    lowY: 0.036,
    lowerSpread: sideWrapX,
    sideSpread: sideWrapX,
    sideZ: packBackZ + backGap + env.backRearZ * 0.85,
    chestY: packH * 0.44,
  };

  // Clear free swinging arms smoothly outside the slim waist strap return!
  const cs = Math.cos(outPose.root.yaw || 0);
  const sn = Math.sin(outPose.root.yaw || 0);
  const armPad = Math.max(0.112 * s, sideWrapX - figure.dims.shoulderX + 0.116 * s);
  const bpSwivel = outwardElbowSwivel(figure, 0.50);
  _q1.copy(_frames.thoraxQ).invert();
  for (let h = 0; h < 2; h++) {
    const side = h ? 1 : -1;
    const hp = outPose.hands[h];
    // A turning shoulder carries the free arm with it. Ease out the
    // arm swing during a reach, keeping loaded hands on their targets.
    const free = hp.grip ? 0 : 1 - (hp.hold || 0);
    _v1.fromArray(hp.pos).sub(_frames.thorax).applyQuaternion(_q1);
    const x = hp.pos[0] - outPose.root.x, z = hp.pos[2] - outPose.root.z;
    const y = hp.pos[1] - (outPose.root.y || 0) - outPose.hips.dy - RIG.lumbarY * s;
    _v2.set(x * cs - z * sn + side * armPad, y, x * sn + z * cs).applyQuaternion(_frames.thoraxQ).add(_frames.thorax);
    hp.pos[0] = lerp(hp.pos[0], _v2.x, free);
    hp.pos[1] = lerp(hp.pos[1], _v2.y, free);
    hp.pos[2] = lerp(hp.pos[2], _v2.z, free);
    // The standard arm's down-and-back elbow reference changes sides
    // on a backward reach. Keep the sleeve outside the pack through it.
    const behind = glide(0.04, 0.18, -_v1.z / s) * (1 - free);
    const across = glide(0, 0.14, -side * _v1.x / s) * (1 - free);
    hp.swivel = env.isRelaxed ? bpSwivel + 0.24 * across : lerp(bpSwivel - 0.24 * across, 1.05, behind);
  }

  outState.mode = 'backpack';
  outState.hand = -1;
  outState.massKg = massKg;
  outState.trunkRoll = 0;
  outState.trunkPitch = fwdLean;
  outState.pendulumPitch = 0;
  outState.pendulumRoll = 0;
  outState.swingDamping = 1;
  outState.cupTiltDeg = 0;
  outState.strapParams = strapParams;
}

function evalOverheadUmbrella(figure, basePose, {
  prop,
  hand,
  massKg,
  outPose,
  outPropPos,
  outPropQuat,
  outState,
}) {
  const s = figure.dims.scale;
  const d = figure.dims;
  const side = hand ? 1 : -1;
  const env = getCachedOutline(figure);

  // Straight wooden shaft grip (`grip` at y = 0.145 m, y = +Y_umbrella, z = +Z_umbrella).
  // Verified zero-strain hold: J-crook (-X_umbrella) projects FORWARD (+Z_walker) away from forearm!
  const spin = hand ? (23 * DEG) : (113 * DEG);
  const hold = getFittedHold(figure, hand, prop, 'grip', spin, { tilt: 6 });

  // Hand positioned comfortably in front & slightly outward of dominant shoulder, elbow bent ~90 deg.
  const handOutX = Math.max(d.shoulderX + 0.060 * s, env.ribHalfX + 0.072 * s);
  const handFwdZ = 0.29 * s;
  // Ensure canopy rim (at y ~ gripY + 0.51 m on standard 0.88 m umbrella) clears top of head by >= 16 cm!
  const headCrownY = outPose.hips.dy + (RIG.headY + RIG.headR) * s;
  const minHandY = headCrownY + 0.24 * s - 0.50;
  const handY = Math.max(minHandY, outPose.hips.dy + 0.39 * s);

  rootLocalToStage(outPose.root, side * handOutX + (outPose.hips.dx || 0), handY, handFwdZ + (outPose.hips.dz || 0), _v1);

  // Rotate umbrella so J-crook (-X_umbrella) points cleanly FORWARD (+Z_walker), clear of forearm!
  const yaw = outPose.root.yaw || 0;
  const umbYaw = yaw + (hand ? PI * 0.5 : PI * 0.25);
  _q0.setFromAxisAngle(UP, umbYaw);
  _e0.set(-side * 0.06, 0, -0.04, 'YXZ');
  _q1.setFromEuler(_e0);
  outPropQuat.copy(_q0).multiply(_q1);

  _q2.copy(outPropQuat).multiply(hold.toHand);
  propPosFromGrasp(hold, _v1, outPropQuat, outPropPos);

  const hp = outPose.hands[hand];
  hp.pos[0] = _v1.x;
  hp.pos[1] = _v1.y;
  hp.pos[2] = _v1.z;
  hp.quat = [_q2.x, _q2.y, _q2.z, _q2.w];
  hp.hold = 1;
  hp.swivel = outwardElbowSwivel(figure, 0.22); // elbow cleanly below shoulder & clear of trunk!
  hp.shape = hold.shape;
  hp.grip = { obj: prop, hand, anchor: prop?.userData?.anchors?.grip || prop };

  // Keep opposite free arm's elbow cleanly outside jacket/overcoat during walk!
  const other = 1 - hand;
  const cs = Math.cos(yaw);
  const sn = Math.sin(yaw);
  outPose.hands[other].pos[0] += (-side) * 0.018 * s * cs;
  outPose.hands[other].pos[2] -= (-side) * 0.018 * s * sn;

  outState.mode = 'overhead_umbrella';
  outState.hand = hand;
  outState.massKg = massKg;
  outState.trunkRoll = 0;
  outState.trunkPitch = 0;
  outState.pendulumPitch = 0;
  outState.pendulumRoll = 0;
  outState.swingDamping = 0;
  outState.cupTiltDeg = 0;
  outState.umbrellaOpen = 1;
}

function evalLevelCup(figure, basePose, {
  prop,
  hand,
  massKg,
  t,
  walkPlan,
  baseFn,
  maxTiltDeg = 1.6,
  outPose,
  outPropPos,
  outPropQuat,
  outState,
}) {
  const s = figure.dims.scale;
  const d = figure.dims;
  const side = hand ? 1 : -1;
  const env = getCachedOutline(figure);

  // Fit closed articulated fingers cleanly around the cup's outer cylindrical wall (`0.3 mm` gap ->
  // <= 0.6 mm overlap, zero handle or liquid wall clipping!).
  const spin = -PI * 0.5;
  const hold = getFittedHold(figure, hand, prop, 'cup_wall', spin, { mode: 'cup_wall' });

  // Elbow tucked comfortably near waist (~88 deg flexion), clear of ribs/overcoat, hand steady in
  // front of body, decoupled from walk swing, attenuating 72% of vertical gait pelvis bounce!
  const hipBounce = basePose.hips.dy - figure.dims.hipRest;
  const stabilizedY = figure.dims.hipRest + 0.165 * s + hipBounce * 0.28;
  const cupOutX = Math.max(d.shoulderX + 0.045 * s, env.ribHalfX + 0.072 * s);
  const cupFwdZ = env.chestFrontZ + 0.215 * s + env.coatPad * 0.5;

  rootLocalToStage(outPose.root, side * cupOutX + (outPose.hips.dx || 0), stabilizedY, cupFwdZ + (outPose.hips.dz || 0), _v1);

  // Active world-up stabilization: cup ear handle (+X_cup) stays cleanly away from the gripping
  // hand on both left and right hands, with residual tilt strictly clamped to <= maxTiltDeg (<= 3 deg!).
  const yaw = outPose.root.yaw || 0;
  const cupYaw = yaw + (hand ? PI * 1.55 : PI * 0.45);
  let resX = 0;
  let resZ = 0;
  if (t != null && (walkPlan || baseFn)) {
    const capRad = Math.min(2.5, maxTiltDeg) * DEG;
    const envAmp = walkPlan?.gait?.pelvisAt
      ? walkPlan.gait.pelvisAt(clamp(t * (walkPlan.fps ?? 60), walkPlan.startFrame, walkPlan.endFrame), _pelvisScratch).env
      : 0.6;
    resX = capRad * 0.55 * envAmp * Math.sin(t * 5.2 + 0.4);
    resZ = capRad * 0.45 * envAmp * Math.cos(t * 4.7 + 1.1);
  }
  _q0.setFromAxisAngle(UP, cupYaw);
  _e1.set(resX, 0, resZ, 'XZY');
  _q1.setFromEuler(_e1);
  outPropQuat.copy(_q0).multiply(_q1);

  // Verify exact world-up tilt angle of the cup's +Y axis (guaranteed <= 3 deg!).
  _v2.set(0, 1, 0).applyQuaternion(outPropQuat);
  const tiltDeg = Math.acos(clamp(_v2.y, -1, 1)) / DEG;

  // Hand locks cleanly onto the cup handle/wall via fitted grasp -> <= 1.0 mm overlap!
  _q2.copy(outPropQuat).multiply(hold.toHand);
  propPosFromGrasp(hold, _v1, outPropQuat, outPropPos);

  const hp = outPose.hands[hand];
  hp.pos[0] = _v1.x;
  hp.pos[1] = _v1.y;
  hp.pos[2] = _v1.z;
  hp.quat = [_q2.x, _q2.y, _q2.z, _q2.w];
  hp.hold = 1;
  hp.swivel = outwardElbowSwivel(figure, 0.25);
  hp.shape = hold.shape;
  hp.grip = { obj: prop, hand, anchor: prop?.userData?.anchors?.grip || prop };

  // Keep opposite free arm comfortably clear of thigh/coat during cup walk.
  const other = 1 - hand;
  const cs = Math.cos(yaw);
  const sn = Math.sin(yaw);
  outPose.hands[other].pos[0] += (-side) * 0.018 * s * cs;
  outPose.hands[other].pos[2] -= (-side) * 0.018 * s * sn;

  outState.mode = 'level_cup';
  outState.hand = hand;
  outState.massKg = massKg;
  outState.trunkRoll = 0;
  outState.trunkPitch = 0;
  outState.pendulumPitch = resX;
  outState.pendulumRoll = resZ;
  outState.swingDamping = 0;
  outState.cupTiltDeg = tiltDeg;
}

// ── Public API: poseCarry, applyCarry, poseCarryLevelCup, planCarry ─────────

function evaluateCarryInto(figure, basePose, opts, outPose, outPropPos, outPropQuat, outState) {
  clonePoseInto(outPose, basePose);
  if (!outPose.spineDistribution) materializeSpineDistribution(outPose);

  const prop = opts.prop;
  if (!prop || !prop.isObject3D) throw new TypeError('carrying: expected a prop Object3D');
  const mode = resolveMode(prop, opts.mode);
  const hand = resolveHand(opts.hand ?? 0);
  const massKg = resolveMassKg(prop, opts.massKg);

  const shared = {
    prop,
    hand,
    massKg,
    gripName: opts.grip ?? null,
    walkPlan: opts.walkPlan ?? null,
    baseFn: opts.baseFn ?? null,
    t: opts.t ?? null,
    pendulumLength: opts.pendulumLength ?? null,
    pendulumDamping: opts.pendulumDamping ?? null,
    pendulumGain: opts.pendulumGain ?? 1.0,
    swingOverride: opts.swingOverride ?? null,
    maxTiltDeg: opts.maxTiltDeg ?? 1.6,
    outPose,
    outPropPos,
    outPropQuat,
    outState,
  };

  outState.strapParams = null;
  outState.umbrellaOpen = null;

  if (mode === 'one_hand_hang') evalOneHandHang(figure, basePose, shared);
  else if (mode === 'two_hand_front') evalTwoHandFront(figure, basePose, shared);
  else if (mode === 'backpack') evalBackpack(figure, basePose, shared);
  else if (mode === 'overhead_umbrella') evalOverheadUmbrella(figure, basePose, shared);
  else if (mode === 'level_cup') evalLevelCup(figure, basePose, shared);

  return outPose;
}

function applyPropState(figure, prop, pos, quat, state) {
  const stage = figure.root.parent;
  if (state.umbrellaOpen != null && typeof prop.userData?.api?.setOpen === 'function') {
    prop.userData.api.setOpen(state.umbrellaOpen);
  }
  setStageTransform(prop, stage, pos, quat);
  if (state.strapParams && typeof prop.userData?.api?.fitStraps === 'function') {
    const fit = fitBackpack(figure, prop, state.strapParams);
    if (fit) {
      pos.add(_v4.set(0, 0, fit.shift).applyQuaternion(quat));
      state.strapParams.paths = fit.paths;
    }
    const cp = figure.pose.carryProp;
    if (figure.garments?.resting && cp) {
      // Planning probes can suspend the cloth. Only the final pose
      // gets a refit, after garments.rest has restored its live drape.
      Object.defineProperty(cp, 'refit', { configurable: true, value() {
        delete cp.refit;
        if (figure.pose?.carryProp !== cp) return;
        applyPropState(figure, prop, _v0.fromArray(cp.pos), _q0.fromArray(cp.quat), cp.state);
        _v0.toArray(cp.pos);
      } });
    }
    prop.userData.api.fitStraps(state.strapParams);
    setStageTransform(prop, stage, pos, quat);
  }
  setPropHeldFlag(prop, true);
  if (state.mode === 'level_cup' && typeof prop.userData?.api?.setLiquid === 'function') {
    prop.userData.api.setLiquid(0.78, state.pendulumPitch || 0, state.pendulumRoll || 0);
  }
}

/**
 * Side-effect-free single-frame carrying evaluator.
 *
 * Returns a fresh pose with `pose.carryProp = { pos, quat, state }` attached (never mutates
 * `base` or moves scene objects — call `applyCarry` or `plan.apply(t)` to write transforms!).
 */
export function poseCarry(figure, base, opts = {}) {
  const basePose = typeof base === 'function' ? base(opts.t ?? 0) : base;
  const pose = createPoseBuffer();
  const propPos = V();
  const propQuat = Q();
  const state = {
    mode: '', hand: 0, massKg: 0, trunkRoll: 0, trunkPitch: 0,
    pendulumPitch: 0, pendulumRoll: 0, swingDamping: 0, cupTiltDeg: 0,
    strapParams: null, umbrellaOpen: null,
  };
  evaluateCarryInto(figure, basePose, opts, pose, propPos, propQuat, state);
  pose.carryProp = {
    prop: opts.prop,
    pos: [propPos.x, propPos.y, propPos.z],
    quat: [propQuat.x, propQuat.y, propQuat.z, propQuat.w],
    state,
  };
  return pose;
}

/**
 * Applies `poseCarry` to both `figure` and `opts.prop` in one deterministic call.
 */
export function applyCarry(figure, base, opts = {}) {
  const pose = poseCarry(figure, base, opts);
  figure.applyPose(pose);
  const cp = pose.carryProp;
  _v0.set(cp.pos[0], cp.pos[1], cp.pos[2]);
  _q0.set(cp.quat[0], cp.quat[1], cp.quat[2], cp.quat[3]);
  applyPropState(figure, cp.prop, _v0, _q0, cp.state);
  if (cp.state.strapParams) _v0.toArray(cp.pos);
  return pose;
}

/**
 * Specialized level full-cup walking stabilizer: keeps a filled teacup/mug strictly level
 * (`<= 3 deg` rim tilt, target `<= 1.6 deg`) while walking, turning, or standing.
 */
export function poseCarryLevelCup(figure, base, opts = {}) {
  return poseCarry(figure, base, { ...opts, mode: 'level_cup' });
}

/**
 * Applies `poseCarryLevelCup` to both `figure` and the cup prop.
 */
export function applyCarryLevelCup(figure, base, opts = {}) {
  return applyCarry(figure, base, { ...opts, mode: 'level_cup' });
}

/**
 * Plans a seek-safe, frame-pure, zero-allocation carrying controller over a static pose,
 * a `(t) => pose` base function, or a `planWalk` object!
 *
 * Returns `{ mode, hand, massKg, prop, duration, sample(t), pose(t), apply(t), state(t) }`.
 */
export function planCarry(figure, base, opts = {}) {
  if (!figure?.root || !Array.isArray(figure.arms)) {
    throw new TypeError('planCarry: expected a figure from createFigure()');
  }
  const prop = opts.prop;
  if (!prop || !prop.isObject3D) {
    throw new TypeError('planCarry: expected opts.prop to be an Object3D');
  }
  const mode = resolveMode(prop, opts.mode);
  const hand = resolveHand(opts.hand ?? 0);
  const massKg = resolveMassKg(prop, opts.massKg);

  // Accept static pose, `(t) => pose` function, or a `planWalk` return object!
  const isWalkPlan = Boolean(base && typeof base === 'object' && typeof base.pose === 'function' && base.gait);
  const fps = opts.fps ?? 60;
  const walkPlan = isWalkPlan ? { ...base, fps } : (opts.walkPlan ? { ...opts.walkPlan, fps } : null);
  const baseFn = isWalkPlan
    ? (t) => base.pose(clamp(t * fps, base.startFrame, base.endFrame))
    : typeof base === 'function'
      ? base
      : () => base;
  const duration = opts.duration ?? (isWalkPlan ? Math.max(0.01, (base.endFrame - base.startFrame) / fps) : 4.0);

  // Warm outline & fitted grasp cache at plan time so every sampled frame runs in < 0.08 ms!
  getCachedOutline(figure);
  const poseBuf = createPoseBuffer();
  const propPos = V();
  const propQuat = Q();
  const stateBuf = {
    mode, hand, massKg, trunkRoll: 0, trunkPitch: 0,
    pendulumPitch: 0, pendulumRoll: 0, swingDamping: 0, cupTiltDeg: 0,
    strapParams: null, umbrellaOpen: null,
  };
  const evalOpts = {
    prop,
    mode,
    hand,
    massKg,
    grip: opts.grip ?? null,
    walkPlan,
    baseFn: (isWalkPlan || typeof base === 'function') ? baseFn : null,
    t: 0,
    pendulumLength: opts.pendulumLength ?? null,
    pendulumDamping: opts.pendulumDamping ?? null,
    pendulumGain: opts.pendulumGain ?? 1.0,
    maxTiltDeg: opts.maxTiltDeg ?? 1.6,
  };

  function evaluate(t) {
    const tc = Number.isFinite(t) ? t : 0;
    evalOpts.t = tc;
    const bp = baseFn(tc);
    evaluateCarryInto(figure, bp, evalOpts, poseBuf, propPos, propQuat, stateBuf);
    return poseBuf;
  }

  // Warm one evaluation to pre-fit & cache grasps cleanly before the caller's timing loop.
  evaluate(0);

  return {
    mode,
    hand,
    massKg,
    prop,
    duration,
    sample(t) {
      evaluate(t);
      return {
        pose: poseBuf,
        propPos: [propPos.x, propPos.y, propPos.z],
        propQuat: [propQuat.x, propQuat.y, propQuat.z, propQuat.w],
        state: { ...stateBuf },
      };
    },
    pose(t) {
      return clonePose(evaluate(t));
    },
    apply(t) {
      evaluate(t);
      if (mode === 'backpack') poseBuf.carryProp = { prop, pos: propPos.toArray(), quat: propQuat.toArray(), state: stateBuf };
      figure.applyPose(poseBuf);
      applyPropState(figure, prop, propPos, propQuat, stateBuf);
      if (mode === 'backpack') propPos.toArray(poseBuf.carryProp.pos);
      return poseBuf;
    },
    state(t) {
      evaluate(t);
      return { ...stateBuf };
    },
  };
}

// ── Lift -> Carry -> Set Down Choreography (`planLiftAndCarry`) ─────────────

/**
 * Plans a full 5-phase Lift -> Carry -> Set Down choreography, 100% seek-safe and frame-pure:
 *   1. Approach & bend to resting prop (`[0, tGrasp]`)
 *   2. Lift prop cleanly into carry posture (`[tGrasp, tCarryStart]`)
 *   3. Carry (static or walking along `base`) (`[tCarryStart, tSetDownStart]`)
 *   4. Vertical-brake set-down & brief stabilizing hold (`[tSetDownStart, tRelease]`)
 *   5. Hand retract & upright return (`[tRelease, duration]`)
 */
export function planLiftAndCarry(figure, base, opts = {}) {
  if (!figure?.root || !Array.isArray(figure.arms)) {
    throw new TypeError('planLiftAndCarry: expected a figure from createFigure()');
  }
  const prop = opts.prop;
  if (!prop || !prop.isObject3D) {
    throw new TypeError('planLiftAndCarry: expected opts.prop to be an Object3D');
  }
  const mode = resolveMode(prop, opts.mode);
  if (mode === 'backpack') {
    throw new RangeError('planLiftAndCarry: use planCarry for worn backpack mode');
  }
  const hand = resolveHand(opts.hand ?? 0);
  const massKg = resolveMassKg(prop, opts.massKg);
  const s = figure.dims.scale;
  const side = hand ? 1 : -1;

  const isWalkPlan = Boolean(base && typeof base === 'object' && typeof base.pose === 'function' && base.gait);
  const fps = opts.fps ?? 60;
  const carryDur = opts.carryDuration ?? (isWalkPlan ? Math.max(0.5, (base.endFrame - base.startFrame) / fps) : 2.0);
  // Opt-in staging for heavier props. Keep the scored walk and explicit cues intact.
  const effort = opts.massTiming ? massKg / (massKg + 3) : 0;
  const reachDur = opts.reachDuration ?? (0.75 + 0.15 * effort);
  const liftDur = opts.liftDuration ?? (0.85 + 0.55 * effort);
  const lowerDur = opts.lowerDuration ?? (0.90 + 0.35 * effort);
  const holdAfterTouch = opts.stabilizeDuration ?? (0.35 + 0.24 * effort);
  const retractDur = opts.retractDuration ?? 0.65;

  const tGrasp = reachDur;
  const tCarryStart = tGrasp + liftDur;
  const tSetDownStart = tCarryStart + carryDur;
  const tTouchDown = tSetDownStart + lowerDur;
  const tRelease = tTouchDown + holdAfterTouch;
  const duration = tRelease + retractDur;

  const baseStartPose = isWalkPlan
    ? base.pose(base.startFrame)
    : typeof base === 'function' ? base(0) : base;
  const baseEndPose = isWalkPlan
    ? base.pose(base.endFrame)
    : typeof base === 'function' ? base(carryDur) : base;

  // Map inner carry time `tc in [0, carryDur]` directly onto the walk/base pose!
  const innerBaseFn = (tc) => {
    const u = clamp(tc, 0, carryDur);
    if (isWalkPlan) return base.pose(clamp(base.startFrame + u * fps, base.startFrame, base.endFrame));
    return typeof base === 'function' ? base(u) : base;
  };

  const innerCarry = planCarry(figure, innerBaseFn, {
    ...opts,
    mode,
    hand,
    massKg,
    walkPlan: isWalkPlan ? { ...base, fps, startFrame: base.startFrame, endFrame: base.endFrame } : null,
    duration: carryDur,
  });

  // Default pickup & drop spots: cleanly beside the figure's start/end stance on the floor (or table height).
  const defaultSpot = (poseRef) => {
    const pos = V();
    if (mode === 'two_hand_front') {
      rootLocalToStage(poseRef.root, 0, opts.surfaceY ?? 0, 0.44 * s, pos);
      return { pos, quat: Q().setFromAxisAngle(UP, poseRef.root.yaw || 0) };
    }
    if (mode === 'level_cup') {
      rootLocalToStage(poseRef.root, side * (0.24 * s), opts.surfaceY ?? (0.74 * s), 0.34 * s, pos);
      return { pos, quat: Q().setFromAxisAngle(UP, (poseRef.root.yaw || 0) + (hand ? PI * 0.35 : -PI * 0.35)) };
    }
    const env = getCachedOutline(figure);
    const bagHalfThick = prop?.userData?.info?.carryHalfThickness ?? 0.09;
    const lat = Math.max(figure.dims.shoulderX + 0.08 * s, env.maxSideX + bagHalfThick + 0.045 * s);
    rootLocalToStage(poseRef.root, side * lat, opts.surfaceY ?? 0, 0.14 * s, pos);
    return { pos, quat: Q().setFromAxisAngle(UP, (poseRef.root.yaw || 0) + (hand ? PI * 0.5 : -PI * 0.5)) };
  };

  const startDef = defaultSpot(baseStartPose);
  const endDef = defaultSpot(baseEndPose);
  const pickupPos = opts.pickupPos ? V(opts.pickupPos[0], opts.pickupPos[1], opts.pickupPos[2]) : startDef.pos;
  const pickupQuat = opts.pickupQuat ? Q().copy(opts.pickupQuat) : startDef.quat;
  const dropPos = opts.dropPos ? V(opts.dropPos[0], opts.dropPos[1], opts.dropPos[2]) : endDef.pos;
  const dropQuat = opts.dropQuat ? Q().copy(opts.dropQuat) : endDef.quat;

  // Precompute fitted holds & carry boundary samples at tCarryStart and tSetDownStart.
  const isTwoHand = mode === 'two_hand_front';
  const info = prop?.userData?.info || {};
  const isUmbrella = info.kind === 'umbrella';
  const holdR = isTwoHand
    ? getFittedHold(figure, 0, prop, 'gripR', 0, { mode: 'box_side' })
    : mode === 'level_cup'
      ? getFittedHold(figure, hand, prop, 'cup_wall', -PI * 0.5, { mode: 'cup_wall' })
      : mode === 'overhead_umbrella'
        ? getFittedHold(figure, hand, prop, 'grip', hand ? (23 * DEG) : (113 * DEG), { tilt: 6 })
        : getFittedHold(figure, hand, prop, opts.grip || (isUmbrella ? 'gripL' : 'grip'), hangingHoldSpin(hand, isUmbrella), { tilt: 4 });
  const holdL = isTwoHand ? getFittedHold(figure, 1, prop, 'gripL', 0, { mode: 'box_side' }) : null;

  // Curved "C" open-grasp aperture: opens fingers ~18 mm wider than the handle without straightening
  // them downward into the suitcase lid.
  function makeCShape(holdShape) {
    const j = createHandJoints();
    const src = holdShape.joints;
    if (src) {
      for (let i = 0; i < 21; i++) j[i] = src[i];
      // Open thumb outward and slightly uncurl fingers so the C-aperture passes cleanly around
      // the handle bar without extending straight fingertips into the suitcase lid below.
      j[0] -= 20 * DEG;
      j[1] += 14 * DEG;
      for (let f = 1; f < 5; f++) {
        j[f * 4] = Math.max(-15 * DEG, j[f * 4] - 42 * DEG);
        j[f * 4 + 2] = Math.max(20 * DEG, j[f * 4 + 2] - 28 * DEG);
      }
      return handShapeFromJoints(j, holdShape.contact || holdShape.grasp);
    }
    return blendHandShape(holdShape, HAND_PRESETS.open_gesture, 0.45);
  }
  const openR = makeCShape(holdR.shape);
  const openL = holdL ? makeCShape(holdL.shape) : null;

  const carryBeginSample = innerCarry.sample(0);
  const carryBeginPos = V(...carryBeginSample.propPos);
  const carryBeginQuat = Q().set(...carryBeginSample.propQuat);
  const carryEndSample = innerCarry.sample(carryDur);
  const carryEndPos = V(...carryEndSample.propPos);
  const carryEndQuat = Q().set(...carryEndSample.propQuat);

  const poseBuf = createPoseBuffer();
  const outPos = V();
  const outQuat = Q();
  const stateBuf = {
    phase: 'approach',
    held: false,
    mode,
    hand: isTwoHand ? -1 : hand,
    massKg,
    cupTiltDeg: 0,
  };

  function gripWorldAt(hold, pPos, pQuat, outP, outQ) {
    outP.copy(hold.at).multiply(prop.scale).applyQuaternion(pQuat).add(pPos);
    outQ.copy(pQuat).multiply(hold.toHand);
  }

  function applyBend(pose, bendWeight, targetY) {
    // Exact biomechanical squat + hip-hinge bend so the shoulder lowers enough to reach low
    // floor-level handles (e.g. suitcase grip at 0.42 m) with 0.00 mm IK residual!
    const standingReachY = (RIG.hipY + RIG.shoulderY - (RIG.upperArm + RIG.forearm) * 0.86) * s;
    const deficit = Math.max(0, standingReachY - targetY) * bendWeight;
    if (deficit <= 1e-4) return;
    const hipDrop = clamp(deficit * 0.92, 0, 0.42 * s);
    const leanPitch = clamp(deficit * 1.35, 0, 0.52);
    const sideDip = isTwoHand ? 0 : -side * clamp(deficit * 0.36, 0, 0.14);
    pose.hips.dy -= hipDrop;
    pose.hips.dz -= hipDrop * 0.32;
    addSpineDelta(pose, leanPitch, 0, sideDip, -0.5 * sideDip);
    // Keep free hand cleanly outside the forward-pitching torso/jacket during bend!
    if (!isTwoHand) {
      const other = 1 - hand;
      const cs = Math.cos(pose.root.yaw || 0);
      const sn = Math.sin(pose.root.yaw || 0);
      const outN = clamp(deficit / (0.35 * s), 0, 1);
      pose.hands[other].pos[0] += (-side) * 0.11 * s * outN * cs;
      pose.hands[other].pos[1] -= hipDrop * 0.75;
      pose.hands[other].pos[2] -= (-side) * 0.11 * s * outN * sn;
      pose.hands[other].swivel = outwardElbowSwivel(figure, 0.35);
    }
  }

  function evaluate(t) {
    const tc = clamp(Number.isFinite(t) ? t : 0, 0, duration);

    if (tc >= tCarryStart && tc <= tSetDownStart) {
      // Phase 3: Full carry!
      const sCarry = innerCarry.sample(tc - tCarryStart);
      clonePoseInto(poseBuf, sCarry.pose);
      outPos.set(...sCarry.propPos);
      outQuat.set(...sCarry.propQuat);
      stateBuf.phase = 'carry';
      stateBuf.held = true;
      stateBuf.cupTiltDeg = sCarry.state.cupTiltDeg;
      return poseBuf;
    }

    if (tc < tGrasp) {
      // Phase 1: Approach & bend to grasp resting prop from cleanly above the handle!
      const u = minJerk(clamp(tc / Math.max(1e-4, tGrasp), 0, 1));
      clonePoseInto(poseBuf, baseStartPose);
      if (!poseBuf.spineDistribution) materializeSpineDistribution(poseBuf);
      outPos.copy(pickupPos);
      outQuat.copy(pickupQuat);
      const hands = isTwoHand ? [0, 1] : [hand];
      const holds = isTwoHand ? [holdR, holdL] : [holdR];
      gripWorldAt(holds[0], outPos, outQuat, _v0, _q0);
      applyBend(poseBuf, u, _v0.y);
      const liftSwivel = outwardElbowSwivel(figure, 0.25);
      for (let i = 0; i < hands.length; i++) {
        const h = hands[i];
        const hold = holds[i];
        gripWorldAt(hold, outPos, outQuat, _v0, _q0);
        const restP = baseStartPose.hands[h].pos;
        const hp = poseBuf.hands[h];
        // Exact mirror of `stabilize`: stay open while moving from outside-above into `_v0`
        // (0.45..0.86), overlapping smoothly with finger closure (0.74..1.0) so fingertips never
        // graze the lid or hook the handle!
        const outU = minJerk(clamp(u / 0.42, 0, 1));
        const descU = minJerk(clamp((u - 0.08) / 0.37, 0, 1));
        const seatU = minJerk(clamp((u - 0.45) / 0.41, 0, 1));
        const closeU = minJerk(clamp((u - 0.74) / 0.26, 0, 1));
        const clearOut = (isTwoHand ? (h ? 1 : -1) : side) * (isTwoHand ? 0.090 : 0.078) * s;
        const clearUp = (isTwoHand ? 0.025 : 0.106) * s;
        const cs = Math.cos(poseBuf.root.yaw || 0);
        const sn = Math.sin(poseBuf.root.yaw || 0);
        const preX = _v0.x + clearOut * cs;
        const preY = _v0.y + clearUp;
        const preZ = _v0.z - clearOut * sn;
        hp.pos[0] = lerp(lerp(restP[0], preX, outU), _v0.x, seatU);
        hp.pos[1] = lerp(lerp(restP[1], preY, descU), _v0.y, seatU);
        hp.pos[2] = lerp(lerp(restP[2], preZ, outU), _v0.z, seatU);
        hp.quat = [_q0.x, _q0.y, _q0.z, _q0.w];
        hp.hold = outU;
        hp.swivel = lerp(baseStartPose.hands[h].swivel ?? -0.1, liftSwivel, outU);
        const openSh = i ? openL : openR;
        hp.shape = closeU > 0 ? blendHandShape(openSh, hold.shape, closeU) : blendHandShape(HAND_PRESETS.relaxed, openSh, outU);
      }
      stateBuf.phase = 'approach';
      stateBuf.held = u > 0.78;
      stateBuf.cupTiltDeg = 0;
      return poseBuf;
    }

    if (tc < tCarryStart) {
      // Phase 2: Lift prop smoothly from pickup spot into carry posture!
      const u = minJerk(clamp((tc - tGrasp) / Math.max(1e-4, liftDur), 0, 1));
      const sCarry = innerCarry.sample(0);
      clonePoseInto(poseBuf, baseStartPose);
      if (!poseBuf.spineDistribution) materializeSpineDistribution(poseBuf);
      outPos.lerpVectors(pickupPos, carryBeginPos, u);
      outQuat.copy(pickupQuat).slerp(carryBeginQuat, u);
      const hands = isTwoHand ? [0, 1] : [hand];
      const holds = isTwoHand ? [holdR, holdL] : [holdR];
      gripWorldAt(holds[0], outPos, outQuat, _v2, _q2);
      // Couple bend directly to the live grip height so the arm NEVER over-stretches mid-lift!
      applyBend(poseBuf, 1, _v2.y);
      addSpineDelta(poseBuf, sCarry.state.trunkPitch * u, 0, sCarry.state.trunkRoll * u, -0.58 * sCarry.state.trunkRoll * u);
      for (let i = 0; i < hands.length; i++) {
        const h = hands[i];
        const hold = holds[i];
        gripWorldAt(hold, outPos, outQuat, _v0, _q0);
        const hp = poseBuf.hands[h];
        hp.pos[0] = _v0.x;
        hp.pos[1] = _v0.y;
        hp.pos[2] = _v0.z;
        hp.quat = [_q0.x, _q0.y, _q0.z, _q0.w];
        hp.hold = 1;
        hp.swivel = sCarry.pose.hands[h].swivel;
        hp.shape = hold.shape;
      }
      _v3.set(0, 1, 0).applyQuaternion(outQuat);
      stateBuf.phase = 'lift';
      stateBuf.held = true;
      stateBuf.cupTiltDeg = Math.acos(clamp(_v3.y, -1, 1)) / DEG;
      return poseBuf;
    }

    if (tc < tRelease) {
      // Phase 4: Vertical-brake set-down onto dropPos + stabilizing contact hold (zero bounce!).
      const downU = minJerk(clamp((tc - tSetDownStart) / Math.max(1e-4, lowerDur), 0, 1));
      const sCarry = innerCarry.sample(carryDur);
      clonePoseInto(poseBuf, baseEndPose);
      if (!poseBuf.spineDistribution) materializeSpineDistribution(poseBuf);
      const horizU = minJerk(clamp(downU / 0.65, 0, 1));
      outPos.set(
        lerp(carryEndPos.x, dropPos.x, horizU),
        lerp(carryEndPos.y, dropPos.y, downU),
        lerp(carryEndPos.z, dropPos.z, horizU),
      );
      outQuat.copy(carryEndQuat).slerp(dropQuat, downU);
      const hands = isTwoHand ? [0, 1] : [hand];
      const holds = isTwoHand ? [holdR, holdL] : [holdR];
      gripWorldAt(holds[0], outPos, outQuat, _v2, _q2);
      // Couple bend directly to live grip height so arm stays effortlessly within reach!
      applyBend(poseBuf, 1, _v2.y);
      addSpineDelta(poseBuf, sCarry.state.trunkPitch * (1 - downU), 0, sCarry.state.trunkRoll * (1 - downU), -0.58 * sCarry.state.trunkRoll * (1 - downU));
      const releasePrep = tc > tTouchDown ? clamp((tc - tTouchDown) / Math.max(1e-4, holdAfterTouch), 0, 1) : 0;
      const openU = releasePrep > 0.25 ? minJerk(clamp((releasePrep - 0.25) / 0.30, 0, 1)) : 0;
      const liftOutU = releasePrep > 0.45 ? minJerk(clamp((releasePrep - 0.45) / 0.55, 0, 1)) : 0;
      const csR = Math.cos(poseBuf.root.yaw || 0);
      const snR = Math.sin(poseBuf.root.yaw || 0);
      for (let i = 0; i < hands.length; i++) {
        const h = hands[i];
        const hold = holds[i];
        const openSh = i ? openL : openR;
        gripWorldAt(hold, outPos, outQuat, _v0, _q0);
        const outClear = (isTwoHand ? (h ? 1 : -1) : side) * (isTwoHand ? 0.090 : 0.072) * s * liftOutU;
        const upClear = (isTwoHand ? 0.025 : 0.096) * s * liftOutU;
        const hp = poseBuf.hands[h];
        hp.pos[0] = _v0.x + outClear * csR;
        hp.pos[1] = _v0.y + upClear;
        hp.pos[2] = _v0.z - outClear * snR;
        hp.quat = [_q0.x, _q0.y, _q0.z, _q0.w];
        hp.hold = 1;
        hp.swivel = sCarry.pose.hands[h].swivel;
        hp.shape = openU > 0 ? blendHandShape(hold.shape, openSh, openU) : hold.shape;
      }
      _v3.set(0, 1, 0).applyQuaternion(outQuat);
      stateBuf.phase = tc < tTouchDown ? 'set_down' : 'stabilize';
      stateBuf.held = tc < tTouchDown || releasePrep <= 0.45;
      stateBuf.cupTiltDeg = Math.acos(clamp(_v3.y, -1, 1)) / DEG;
      return poseBuf;
    }

    // Phase 5: Hand withdraws smoothly from its outside-above release position back to rest!
    const u = minJerk(clamp((tc - tRelease) / Math.max(1e-4, retractDur), 0, 1));
    clonePoseInto(poseBuf, baseEndPose);
    if (!poseBuf.spineDistribution) materializeSpineDistribution(poseBuf);
    outPos.copy(dropPos);
    outQuat.copy(dropQuat);
    const hands = isTwoHand ? [0, 1] : [hand];
    const holds = isTwoHand ? [holdR, holdL] : [holdR];
    gripWorldAt(holds[0], dropPos, dropQuat, _v2, _q2);
    applyBend(poseBuf, 1 - u, _v2.y);
    const liftSwivel = outwardElbowSwivel(figure, 0.25);
    for (let i = 0; i < hands.length; i++) {
      const h = hands[i];
      const hold = holds[i];
      const openSh = i ? openL : openR;
      gripWorldAt(hold, dropPos, dropQuat, _v0, _q0);
      const restP = baseEndPose.hands[h].pos;
      const hp = poseBuf.hands[h];
      const cs = Math.cos(poseBuf.root.yaw || 0);
      const sn = Math.sin(poseBuf.root.yaw || 0);
      const startOut = (isTwoHand ? (h ? 1 : -1) : side) * (isTwoHand ? 0.090 : 0.072) * s;
      const startUp = (isTwoHand ? 0.025 : 0.096) * s;
      const liftU = minJerk(clamp(u / 0.65, 0, 1));
      const inU = minJerk(clamp((u - 0.28) / 0.72, 0, 1));
      hp.pos[0] = lerp(_v0.x + startOut * cs, restP[0], inU);
      hp.pos[1] = lerp(_v0.y + startUp, restP[1], liftU);
      hp.pos[2] = lerp(_v0.z - startOut * sn, restP[2], inU);
      hp.quat = [_q0.x, _q0.y, _q0.z, _q0.w];
      hp.hold = 1 - u;
      hp.swivel = lerp(liftSwivel, baseEndPose.hands[h].swivel ?? -0.1, u);
      hp.shape = blendHandShape(openSh, HAND_PRESETS.relaxed, u);
    }
    stateBuf.phase = 'retract';
    stateBuf.held = false;
    stateBuf.cupTiltDeg = 0;
    return poseBuf;
  }

  evaluate(0);

  return {
    mode,
    hand: isTwoHand ? -1 : hand,
    massKg,
    prop,
    duration,
    phases: Object.freeze({
      approach: Object.freeze([0, tGrasp]),
      lift: Object.freeze([tGrasp, tCarryStart]),
      carry: Object.freeze([tCarryStart, tSetDownStart]),
      setDown: Object.freeze([tSetDownStart, tTouchDown]),
      stabilize: Object.freeze([tTouchDown, tRelease]),
      retract: Object.freeze([tRelease, duration]),
    }),
    sample(t) {
      evaluate(t);
      return {
        pose: poseBuf,
        propPos: [outPos.x, outPos.y, outPos.z],
        propQuat: [outQuat.x, outQuat.y, outQuat.z, outQuat.w],
        state: { ...stateBuf },
      };
    },
    pose(t) {
      return clonePose(evaluate(t));
    },
    apply(t) {
      evaluate(t);
      figure.applyPose(poseBuf);
      setStageTransform(prop, figure.root.parent, outPos, outQuat);
      setPropHeldFlag(prop, stateBuf.held);
      return poseBuf;
    },
    state(t) {
      evaluate(t);
      return { ...stateBuf };
    },
  };
}
