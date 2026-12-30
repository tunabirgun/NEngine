/**
 * NEngine Seek-Safe Character Motion Controllers
 *
 * Every controller is a frame-pure function returning a stage-frame pose (see `figures.js`).
 * Nothing accumulates between frames, guaranteeing bit-exact forward, reverse, and shuffled
 * evaluation. Directly wired to `NEngine/src/kinematics/`:
 * - `planWalk` / `applyWalkCurve` / `applyTurnWalkTurn`: `evalTurnWalkTurn` + `evalGaitPose`
 *   + `createWalkGait` (upright 4-rocker gait, pinned feet) + `evalFollowThroughLag`
 * - `poseSitStand` / `applySitStand` / `poseStandToSit`: Schenkman 4-phase Sit-to-Stand
 *   (forward trunk lean before seat-off!) and Kralj asymmetric Stand-to-Sit
 * - `poseReachAndGrasp` / `planContactHandoff` / `poseCarry` / `posePlaceProp`:
 *   Flash & Hogan curved via-point reach (`evalCurvedReach`), Duhamel acceleration-coupled
 *   pendulum swing (`evalCoupledPendulum`), and rim-pivot tabletop settle (`evalSettleMotion`)
 * - `poseDoorAction` (`evalDoorSwing`), `poseLeverPull` (`evalLeverPull`),
 *   `poseDeskWrite` / `poseTypeHover` (grounded wrist-lock via `evalBreathCycle`),
 *   `poseBookTurn` (`evalConicalPageSchedule` + `evalConicalPageCorner`),
 *   `chainMotionPhases` (`evalQuinticInertialize` zero-overshoot transitions!)
 */

import * as T from '../core/three.js';
import { clamp, lerp, lerpAngle, wrapAngle, glide, hash01, pi, tau } from '../core/math.js';
import {
  evalQuinticInertialize,
  evalCoupledPendulum,
  evalFollowThroughLag,
  evalBreathCycle,
  solve2BoneSoftIK,
  distributeSpine,
  evalGaitPose,
  evalSitToStand,
  evalStandToSit,
  evalTurnWalkTurn,
  evalCurvedReach,
  evalSettleMotion,
  evalDoorSwing,
  evalLeverPull,
  evalConicalPageSchedule,
  evalConicalPageCorner,
  planReachDuration,
  planGait,
  createWalkGait,
  ankleOffset,
  stanceMargin,
} from '../kinematics/index.js';
import { RIG, HAND_PRESETS, resolveHandShape, blendHandShape, reachHandShape, blendPose, clonePose, shoulderSocket } from './figures.js';
import { anchorsOf } from '../library/anchors.js';
import { fitGrasp, fitPinchGrasp, fitWrapGrasp, gripScale, placeGrasp } from './hand_grasp.js';
import { evalIdleProfile } from './idle_engine.js';
import { materializeSpineDistribution } from './pose_schema.js';
import { evalHeadStageFrame, pivotRimAtLip } from './lip_contact.js';
import { resolveDrinkHoldFit } from './vessel_grips.js';
import { MOTION_TIMING, motionDuration } from './motion_timing.js';
import { planSmoothHandClearance, cachedTurnWalkClearance, bodyOutlineOf, armDepth, clearArms } from './body_outline.js';
import { restClothes } from './clothing.js';
import { readArmPosture, ARM_POSTURE_LIMITS } from './arm_posture.js';
import { seatContextOf, uprightFit } from './seat_postures.js';
import { overFit } from './seat_fit.js';
import { planTurnInPlace } from './foot_steps.js';
import { DEFAULT_WALK_MANNER, resolveWalkManner, walkMannerPace } from './walk_manner.js';
import { clothSwingForFigure, blendGarmentLag, inertializeGarmentLag } from './cloth_swing.js';

const _seatRefs = new WeakMap();
const _smooth5 = (u) => { const c = clamp(u, 0, 1); return c * c * c * (10 + c * (6 * c - 15)); };

const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const bump = (u) => Math.sin(pi * clamp(u)) ** 2;

const _m = new T.Matrix4();
const _p = new T.Matrix4();
const _s = V();
const _one = V(1, 1, 1);
const _qSwing = new T.Quaternion();
const _qYaw = new T.Quaternion();
const _eSwing = new T.Euler(0, 0, 0, 'XZY');
const _upAxis = V(0, 1, 0);
const GRIP_ENGAGE_THRESHOLD = 0.9;

function resolvePropOwner(obj) {
  for (let o = obj; o; o = o.parent) {
    if (anchorsOf(o) || o.userData?.nx?.prop || o.userData?.nx?.furniture || o.userData?.anchors) return o;
  }
  return obj || null;
}

// Legacy controllers receive a marker, newer ones receive a dimensioned frame.
// Match by identity and position, never by whichever grip happens to be first.
const gripFits = new WeakMap();
const _marker = V(), _origin = V();
function gripFrame(owner, marker) {
  if (marker?.node && marker.origin && marker.radius && marker.length) return marker;
  if (typeof marker === 'string') marker = owner?.userData?.anchors?.[marker];
  if (!marker?.isObject3D) return null;
  marker.getWorldPosition(_marker);
  for (let o = marker; o; o = o.parent) {
    const frames = anchorsOf(o);
    if (frames) for (let i = 0; i < 2; i++) {
      const group = i ? frames.handle : frames.grips;
      if (!group) continue;
      for (const frame of group) {
        frame.node.updateWorldMatrix(true, false);
        if (_origin.fromArray(frame.origin).applyMatrix4(frame.node.matrixWorld).distanceToSquared(_marker) < 1e-10) return frame;
      }
    }
    if (o === owner) break;
  }
  return null;
}

function handFits(figure) {
  let fits = gripFits.get(figure);
  if (!fits) { fits = { frames: new WeakMap(), leaf: null, diameter: 0, wrap: null }; gripFits.set(figure, fits); }
  return fits;
}

function fittedContact(figure, hand, frame) {
  if (!frame) return null;
  const { frames } = handFits(figure);
  const scale = gripScale(frame, figure);
  let entry = frames.get(frame);
  if (!entry || entry.scale !== scale) {
    entry = { scale, fit: fitGrasp(frame, { figure }) };
    frames.set(frame, entry);
  }
  const { fit } = entry;
  if (frame.kind === 'lever') {
    // Approach over the lever. Roll the palm toward the near face so the
    // elbow can stay below the shoulder as the lever rotates.
    const y = V(...frame.y);
    const toLocal = frame.node.matrixWorld.clone().invert().multiply(figure.root.parent.matrixWorld);
    const z = V(0, 1, 0).transformDirection(toLocal).projectOnPlane(y);
    if (z.lengthSq() < 1e-8) z.fromArray(frame.z);
    z.normalize().applyAxisAngle(y, hand ? 0.55 : -0.55);
    return placeGrasp({}, fit, { ...frame, x: V().crossVectors(y, z).toArray(), z: z.toArray() },
      figure, { hand, flip: hand === 1 });
  }
  // Both thumbs point up a vertical grip. On a crossbar both sets of fingers
  // curl forward together, so the left hand reverses its along-bar axis.
  const flip = hand === 1 && frame.kind !== 'crank' && Math.abs(frame.y[1]) < 0.5 && fit.object.kind === 'cylinder' &&
    fit.profile?.geometry !== 'pen' && frame.handPose !== 'writing_pinch';
  return placeGrasp({}, fit, frame, figure, { hand, flip });
}

function turnIntoGrip(h, contact, weight) {
  if (!contact || weight <= 0) return;
  h.quat = contact.quat;
  h.hold = weight;
}

function bindContact(obj, hand, marker, frame) {
  if (!frame) return { obj, hand, anchor: marker };
  return { obj, hand, anchor: frame.node, localPoint: frame.origin, contactFrame: frame };
}

export function setPoseGrip(pose, hand, binding) {
  if (!pose || !pose.hands?.[hand]) return;
  pose.hands[hand].grip = binding || null;
  const list = Array.isArray(pose.gripTargets)
    ? pose.gripTargets.filter((g) => g && g.hand !== hand)
    : [];
  if (binding) list.push(binding);
  pose.gripTargets = list;
}

function clearPoseGrip(pose, hand) {
  setPoseGrip(pose, hand, null);
}

/**
 * Stage point for a root-local offset (root at `r`, facing +Z at yaw 0).
 */
export function rootPoint(r, lx, ly, lz) {
  const sn = Math.sin(r.yaw);
  const cs = Math.cos(r.yaw);
  return [r.x + lx * cs + lz * sn, (r.y || 0) + ly, r.z - lx * sn + lz * cs];
}

/**
 * Stage-frame position of a scene object (`stage = figure.root.parent`).
 */
export function stagePointOf(stage, obj, out = V()) {
  obj.getWorldPosition(out);
  return stage ? stage.worldToLocal(out) : out;
}

/**
 * Places `obj` at a stage-frame position and quaternion regardless of parent hierarchy.
 */
export function setStageTransform(obj, stage, pos, quat) {
  _m.compose(pos, quat, _one);
  if (stage) {
    stage.updateWorldMatrix(true, false);
    _m.premultiply(stage.matrixWorld);
  }
  if (obj.parent) {
    obj.parent.updateWorldMatrix(true, false);
    _m.premultiply(_p.copy(obj.parent.matrixWorld).invert());
  }
  _m.decompose(obj.position, obj.quaternion, _s);
  obj.updateWorldMatrix(false, true);
  return obj;
}

/**
 * Moves `prop` so its descendant `anchor` lands on a stage point with a given stage quaternion.
 */
export function alignAnchorTo(prop, anchor, stage, point, quat) {
  const local = anchor.node ? V(...anchor.origin) : V();
  for (let o = anchor.node || anchor; o && o !== prop; o = o.parent) {
    o.updateMatrix();
    local.applyMatrix4(o.matrix);
  }
  const pos = V(point[0], point[1], point[2]).sub(local.applyQuaternion(quat));
  return setStageTransform(prop, stage, pos, quat);
}

/**
 * Attach a rigid prop to the solved grasp, including a nested grip offset and
 * authored prop scale. Call after applyPose. The orientation is stage-local.
 * The prop must be a direct child of the figure's stage.
 */
export function createGripBinding(figure, hand, prop, grip, origin = null) {
  if (hand !== 0 && hand !== 1) throw new RangeError('Expected hand 0 or 1');
  const target = grip?.isObject3D ? grip : grip?.node;
  const off = origin || (!grip?.isObject3D && grip?.origin) || null;
  if (!figure.root.parent || figure.root.parent !== prop.parent || !target?.isObject3D) {
    throw new Error('Expected a grip anchor and a common stage for the figure and prop');
  }
  const ox = off ? off[0] : 0, oy = off ? off[1] : 0, oz = off ? off[2] : 0;
  const local = V();
  const chain = [];
  for (let node = target; node !== prop; node = node.parent) {
    if (!node) throw new Error('Grip must belong to the prop');
    chain.push(node);
  }
  return function attach(orientation) {
    local.set(ox, oy, oz);
    for (let i = 0; i < chain.length; i++) {
      const node = chain[i];
      if (node.matrixAutoUpdate) node.updateMatrix();
      local.applyMatrix4(node.matrix);
    }
    prop.quaternion.copy(orientation);
    local.multiply(prop.scale).applyQuaternion(prop.quaternion);
    prop.position.copy(figure.state.hands[hand].grasp).sub(local);
    prop.updateMatrix();
    prop.updateWorldMatrix(true, true);
    return prop;
  };
}

const setHeld = (prop, held) => {
  if (prop?.userData?.nx?.prop) prop.userData.nx.prop.held = held;
};

// ── Idle layering ───────────────────────────────────────────────────────────

/**
 * Layers an idle profile onto a pose while keeping planted feet and desk-locked hands pinned.
 */
export function withIdle(pose, profile) {
  const out = clonePose(pose);
  out.spine.pitch += profile.torso.pitch;
  out.spine.yaw += profile.torso.yaw;
  out.spine.roll += profile.torso.roll;
  out.head.pitch += profile.head.pitch;
  out.head.yaw += profile.head.yaw;
  out.head.roll += profile.head.roll;
  out.chestLift += (profile.torso.chestLift || 0) + (profile.shoulderBreath || 0) * 0.35;
  if (profile.shoulderBreath != null) {
    out.shoulderBreath = (out.shoulderBreath || 0) + profile.shoulderBreath;
  }
  if (out.spineDistribution && profile.spineDistribution) {
    for (const seg of ['lumbar', 'thoracic', 'cervical']) {
      out.spineDistribution[seg].pitch += profile.spineDistribution[seg].pitch;
      out.spineDistribution[seg].yaw += profile.spineDistribution[seg].yaw;
      out.spineDistribution[seg].roll += profile.spineDistribution[seg].roll;
    }
  }
  if (profile.posture !== 'seated') out.hips.dx += profile.weightShift;
  return out;
}

export function poseIdle(figure, base, preset, t, opts = {}) {
  const profile = evalIdleProfile(preset, t, { seed: figure.name, scale: figure.dims.scale, ...opts });
  const pose = withIdle(base, profile);
  if (profile.posture === 'standing' && isRelaxedArm(figure)) {
    // A hanging arm travels with the hips. Leave room for the sleeve on
    // the loaded side, with a smooth change of direction at mid-stance.
    const shift = profile.weightShift;
    const room = 0.6 * Math.hypot(shift, 0.003 * figure.dims.scale);
    for (const [i, h] of pose.hands.entries()) {
      if (h.hold || h.grip || h.quat) continue;
      const lateral = shift + (i ? room : -room);
      h.pos[0] += Math.cos(pose.root.yaw) * lateral;
      h.pos[2] -= Math.sin(pose.root.yaw) * lateral;
    }
  }
  return pose;
}

// ── Locomotion: C2 Cruise, Walk Curves, Perry 4-Rocker Footsteps & Turn-Walk-Turn ─

/**
 * C2 cosine-ramped cruise in [0, 1]: zero velocity & acceleration at both ends, constant cruise between.
 */
export function evalCosCruise(u, r = 0.36) {
  if (!(u > 0)) return 0;
  if (u >= 1) return 1;
  const rr = clamp(r, 0.08, 0.5);
  const ramp = (s) => 0.5 * s - (rr / tau) * Math.sin((pi * s) / rr);
  const area = u < rr ? ramp(u) : u <= 1 - rr ? 0.5 * rr + (u - rr) : 1 - rr - ramp(1 - u);
  return area / (1 - rr);
}

const WALK_DEG = pi / 180;
const WALK_SHARP_TURN_RAD = 100 * WALK_DEG;
const WALK_END_TURN_RAD = 35 * WALK_DEG;
const WALK_END_YAW_RATE = 0.72; // rad/m max heading alignment blend along path
const WALK_CORNER_OMEGA_CAP = 1.38; // rad/s (~79 deg/s) path heading rate cap so total pelvis <= 185 deg/s
const WALK_CORNER_ACCEL_CAP = 1.85; // m/s^2 centripetal accel cap so total pelvis accel <= 5.6 m/s^2
const WALK_CORNER_LONG_ACCEL = 1.6; // m/s^2 longitudinal corner decel/accel cap
const WALK_CHEST_LEAD_S = 0.22; // s shoulders lead pelvis on curved turns
const WALK_HEAD_LEAD_S = 0.38; // s head leads pelvis on curved turns
const WALK_BANK_MAX = 5.2 * WALK_DEG; // rad subtle inward trunk bank on curved turns
const WALK_BEZIER_A = 0.36; // G2 quintic fillet control spacing (zero entry/exit curvature)

/** Evaluate a G2-continuous 3D quintic Bezier curve at `u in [0, 1]`. */
function evalQuinticBezier(q0, q1, q2, q3, q4, q5, u, out) {
  const m = 1 - u;
  const m2 = m * m, m3 = m2 * m, m4 = m3 * m, m5 = m4 * m;
  const u2 = u * u, u3 = u2 * u, u4 = u3 * u, u5 = u4 * u;
  const b0 = m5;
  const b1 = 5 * m4 * u;
  const b2 = 10 * m3 * u2;
  const b3 = 10 * m2 * u3;
  const b4 = 5 * m * u4;
  const b5 = u5;
  out.set(
    b0 * q0.x + b1 * q1.x + b2 * q2.x + b3 * q3.x + b4 * q4.x + b5 * q5.x,
    b0 * q0.y + b1 * q1.y + b2 * q2.y + b3 * q3.y + b4 * q4.y + b5 * q5.y,
    b0 * q0.z + b1 * q1.z + b2 * q2.z + b3 * q3.z + b4 * q4.z + b5 * q5.z,
  );
  return out;
}

/** Deduplicate consecutive identical waypoints into `THREE.Vector3` points. */
function normalizeWalkPoints(waypoints) {
  if (!Array.isArray(waypoints) || waypoints.length < 2) {
    throw new RangeError('Expected at least two walk waypoints');
  }
  const raw = waypoints.map((p) => (p.length === 2 ? V(p[0], 0, p[1]) : V(p[0], p[1], p[2])));
  const pts = [raw[0]];
  for (let i = 1; i < raw.length; i++) {
    if (raw[i].distanceTo(pts[pts.length - 1]) > 1e-5) pts.push(raw[i]);
  }
  if (pts.length < 2) pts.push(raw[raw.length - 1].clone());
  return pts;
}

/** Build a dense polyline with G2 quintic Bezier corner fillets for `pts`. */
function buildFilletedPolyline(pts) {
  if (pts.length === 2) {
    const out = [];
    const segs = 24;
    for (let i = 0; i <= segs; i++) out.push(pts[0].clone().lerp(pts[1], i / segs));
    return out;
  }
  const segCount = pts.length - 1;
  const segDirs = [];
  const segLens = [];
  for (let i = 0; i < segCount; i++) {
    const d = pts[i + 1].clone().sub(pts[i]);
    const len = d.length();
    segLens.push(len);
    segDirs.push(len > 1e-9 ? d.divideScalar(len) : V(0, 0, 1));
  }
  const trims = new Float64Array(pts.length);
  for (let i = 1; i < pts.length - 1; i++) {
    const uIn = segDirs[i - 1];
    const uOut = segDirs[i];
    const hIn = Math.hypot(uIn.x, uIn.z) || 1;
    const hOut = Math.hypot(uOut.x, uOut.z) || 1;
    const dot = clamp((uIn.x * uOut.x + uIn.z * uOut.z) / (hIn * hOut), -1, 1);
    const theta = Math.acos(dot);
    if (theta < 2 * WALK_DEG) continue;
    const availIn = (i === 1 ? 0.48 : 0.46) * segLens[i - 1];
    const availOut = (i === pts.length - 2 ? 0.48 : 0.46) * segLens[i];
    const ideal = clamp(1.15 * Math.tan(0.5 * Math.min(theta, 120 * WALK_DEG)), 0.45, 1.35);
    trims[i] = Math.min(ideal, availIn, availOut);
  }

  const dense = [pts[0].clone()];
  const pushPoint = (v) => {
    if (v.distanceTo(dense[dense.length - 1]) > 1e-6) dense.push(v.clone());
  };
  const tmp = V();
  let cur = pts[0].clone();
  for (let i = 1; i < pts.length - 1; i++) {
    const c = pts[i];
    const uIn = segDirs[i - 1];
    const uOut = segDirs[i];
    const d = trims[i];
    const entry = c.clone().addScaledVector(uIn, -d);
    const lineLen = cur.distanceTo(entry);
    if (lineLen > 1e-5) {
      const nLine = Math.max(2, Math.ceil(lineLen / 0.08));
      for (let k = 1; k <= nLine; k++) pushPoint(tmp.copy(cur).lerp(entry, k / nLine));
    }
    if (d > 1e-5) {
      const q0 = entry;
      const q1 = c.clone().addScaledVector(uIn, -(1 - WALK_BEZIER_A) * d);
      const q2 = c.clone().addScaledVector(uIn, -(1 - 2 * WALK_BEZIER_A) * d);
      const q3 = c.clone().addScaledVector(uOut, (1 - 2 * WALK_BEZIER_A) * d);
      const q4 = c.clone().addScaledVector(uOut, (1 - WALK_BEZIER_A) * d);
      const q5 = c.clone().addScaledVector(uOut, d);
      const nArc = 48;
      for (let k = 1; k <= nArc; k++) pushPoint(evalQuinticBezier(q0, q1, q2, q3, q4, q5, k / nArc, tmp));
      cur = q5;
    } else {
      pushPoint(c);
      cur = c.clone();
    }
  }
  const tailLen = cur.distanceTo(pts[pts.length - 1]);
  if (tailLen > 1e-5) {
    const nTail = Math.max(2, Math.ceil(tailLen / 0.08));
    for (let k = 1; k <= nTail; k++) pushPoint(tmp.copy(cur).lerp(pts[pts.length - 1], k / nTail));
  } else {
    pushPoint(pts[pts.length - 1]);
  }
  return dense;
}

/** Exact waypoint-interpolating walk curve (no corner cutting) for clearance-critical doorway paths. */
function buildExactWalkCurve(waypoints, startYaw = null, endYaw = null, samples = 240) {
  const pts = waypoints.map((p) => (p.length === 2 ? V(p[0], 0, p[1]) : V(p[0], p[1], p[2])));
  const curve = pts.length === 2 ? new T.LineCurve3(pts[0], pts[1]) : new T.CatmullRomCurve3(pts, false, 'centripetal');
  const totalLen = curve.getLength();
  const yaws = new Float64Array(samples + 1);
  const tan = V();
  for (let i = 0; i <= samples; i++) {
    curve.getTangentAt(i / samples, tan);
    const raw = Math.atan2(tan.x, tan.z);
    yaws[i] = i ? yaws[i - 1] + wrapAngle(raw - yaws[i - 1]) : raw;
  }
  const y0 = startYaw == null ? yaws[0] : yaws[0] + wrapAngle(startYaw - yaws[0]);
  const y1 = endYaw == null ? yaws[samples] : yaws[samples] + wrapAngle(endYaw - yaws[samples]);
  const turn = Math.min(0.45, totalLen / 2);
  const pt = V();
  function sample(s) {
    const u = clamp(s / Math.max(1e-6, totalLen));
    const f = u * samples;
    const i = Math.min(samples - 1, Math.floor(f));
    curve.getPointAt(u, pt);
    let yaw = lerp(yaws[i], yaws[i + 1], f - i);
    yaw = lerp(y0, yaw, glide(0, turn, u * totalLen));
    yaw = lerp(yaw, y1, glide(totalLen - turn, totalLen, u * totalLen));
    return { x: pt.x, y: pt.y, z: pt.z, yaw };
  }
  return { totalLen, sample, curvatureAt: () => 0, maxCurvature: 0, startYaw: y0, endYaw: y1 };
}

/**
 * Arc-length parameterised walk curve through stage waypoints (`[x, z]` or `[x, y, z]`)
 * with G2-smooth rounded corners, continuous unwrapped heading, local curvature, and
 * angle-proportional start/end facing alignment (never forcing sharp yaw inside 0.45 m).
 */
export function buildWalkCurve(waypoints, startYaw = null, endYaw = null, samples = 240) {
  const pts = normalizeWalkPoints(waypoints);
  const dense = buildFilletedPolyline(pts);
  const cum = new Float64Array(dense.length);
  for (let i = 1; i < dense.length; i++) cum[i] = cum[i - 1] + dense[i].distanceTo(dense[i - 1]);
  const totalLen = cum[dense.length - 1];

  const px = new Float64Array(samples + 1);
  const py = new Float64Array(samples + 1);
  const pz = new Float64Array(samples + 1);
  let di = 0;
  for (let i = 0; i <= samples; i++) {
    const s = (i / samples) * totalLen;
    while (di < dense.length - 2 && cum[di + 1] < s) di++;
    const segL = cum[di + 1] - cum[di];
    const f = segL > 1e-12 ? clamp((s - cum[di]) / segL, 0, 1) : 0;
    px[i] = lerp(dense[di].x, dense[di + 1].x, f);
    py[i] = lerp(dense[di].y, dense[di + 1].y, f);
    pz[i] = lerp(dense[di].z, dense[di + 1].z, f);
  }

  const rawYaws = new Float64Array(samples + 1);
  for (let i = 0; i <= samples; i++) {
    const i0 = Math.max(0, i - 1);
    const i1 = Math.min(samples, i + 1);
    const dx = px[i1] - px[i0];
    const dz = pz[i1] - pz[i0];
    const raw = Math.hypot(dx, dz) > 1e-9 ? Math.atan2(dx, dz) : (i ? rawYaws[i - 1] : 0);
    rawYaws[i] = i ? rawYaws[i - 1] + wrapAngle(raw - rawYaws[i - 1]) : raw;
  }

  const startTurnDelta = startYaw == null ? 0 : wrapAngle(startYaw - rawYaws[0]);
  const endTurnDelta = endYaw == null ? 0 : wrapAngle(endYaw - rawYaws[samples]);
  const y0 = rawYaws[0] + startTurnDelta;
  const y1 = rawYaws[samples] + endTurnDelta;
  const hasStartTurn = Math.abs(startTurnDelta) > 1e-6;
  const hasEndTurn = Math.abs(endTurnDelta) > 1e-6;
  const maxTurnDist = totalLen * (hasStartTurn && hasEndTurn ? 0.48 : 0.72);
  const turnStart = hasStartTurn
    ? Math.min(maxTurnDist, Math.max(0.45, Math.abs(startTurnDelta) / WALK_END_YAW_RATE))
    : 0;
  const turnEnd = hasEndTurn
    ? Math.min(maxTurnDist, Math.max(0.45, Math.abs(endTurnDelta) / WALK_END_YAW_RATE))
    : 0;

  const yaws = new Float64Array(samples + 1);
  for (let i = 0; i <= samples; i++) {
    const s = (i / samples) * totalLen;
    let y = rawYaws[i];
    if (turnStart > 1e-6) y = lerp(y0, y, glide(0, turnStart, s));
    if (turnEnd > 1e-6) y = lerp(y, y1, glide(totalLen - turnEnd, totalLen, s));
    yaws[i] = y;
  }

  const ds = Math.max(1e-6, totalLen / samples);
  const kappa = new Float64Array(samples + 1);
  for (let i = 0; i <= samples; i++) {
    const i0 = Math.max(0, i - 1);
    const i1 = Math.min(samples, i + 1);
    kappa[i] = (yaws[i1] - yaws[i0]) / Math.max(1e-6, (i1 - i0) * ds);
  }
  // Gentle 2-pass smoothing on curvature so speed modulation stays C1 smooth.
  const kTmp = new Float64Array(samples + 1);
  for (let pass = 0; pass < 2; pass++) {
    kTmp[0] = kappa[0];
    kTmp[samples] = kappa[samples];
    for (let i = 1; i < samples; i++) kTmp[i] = 0.25 * kappa[i - 1] + 0.5 * kappa[i] + 0.25 * kappa[i + 1];
    kappa.set(kTmp);
  }
  let maxCurvature = 0;
  for (let i = 0; i <= samples; i++) maxCurvature = Math.max(maxCurvature, Math.abs(kappa[i]));

  function sample(s) {
    const u = clamp(s / Math.max(1e-6, totalLen));
    const f = u * samples;
    const i = Math.min(samples - 1, Math.floor(f));
    const t = f - i;
    return {
      x: lerp(px[i], px[i + 1], t),
      y: lerp(py[i], py[i + 1], t),
      z: lerp(pz[i], pz[i + 1], t),
      yaw: lerp(yaws[i], yaws[i + 1], t),
    };
  }

  function curvatureAt(s) {
    const u = clamp(s / Math.max(1e-6, totalLen));
    const f = u * samples;
    const i = Math.min(samples - 1, Math.floor(f));
    return lerp(kappa[i], kappa[i + 1], f - i);
  }

  /** Returns a new curve truncated cleanly to `[0, maxS]` along this curve. */
  function truncate(maxS) {
    const L = clamp(maxS, 1e-4, totalLen);
    if (L >= totalLen - 1e-5) return api;
    const nOut = samples;
    const tPx = new Float64Array(nOut + 1);
    const tPy = new Float64Array(nOut + 1);
    const tPz = new Float64Array(nOut + 1);
    const tYaw = new Float64Array(nOut + 1);
    const tKap = new Float64Array(nOut + 1);
    let maxK = 0;
    for (let i = 0; i <= nOut; i++) {
      const s = (i / nOut) * L;
      const p = sample(s);
      tPx[i] = p.x;
      tPy[i] = p.y;
      tPz[i] = p.z;
      tYaw[i] = p.yaw;
      tKap[i] = curvatureAt(s);
      maxK = Math.max(maxK, Math.abs(tKap[i]));
    }
    const subSample = (s) => {
      const u = clamp(s / Math.max(1e-6, L));
      const f = u * nOut;
      const i = Math.min(nOut - 1, Math.floor(f));
      const t = f - i;
      return {
        x: lerp(tPx[i], tPx[i + 1], t),
        y: lerp(tPy[i], tPy[i + 1], t),
        z: lerp(tPz[i], tPz[i + 1], t),
        yaw: lerp(tYaw[i], tYaw[i + 1], t),
      };
    };
    const subCurv = (s) => {
      const u = clamp(s / Math.max(1e-6, L));
      const f = u * nOut;
      const i = Math.min(nOut - 1, Math.floor(f));
      return lerp(tKap[i], tKap[i + 1], f - i);
    };
    return {
      totalLen: L,
      sample: subSample,
      curvatureAt: subCurv,
      startYaw: tYaw[0],
      endYaw: tYaw[nOut],
      startTurnDelta,
      endTurnDelta: 0,
      maxCurvature: maxK,
      truncate: (s2) => truncate(Math.min(L, s2)),
    };
  }

  const api = {
    totalLen,
    sample,
    curvatureAt,
    startYaw: y0,
    endYaw: y1,
    startTurnDelta,
    endTurnDelta,
    maxCurvature,
    truncate,
  };
  return api;
}

/** Split waypoints into continuous walk sub-polylines whenever an interior corner exceeds `WALK_SHARP_TURN_RAD`. */
function splitSharpWalkWaypoints(waypoints) {
  const pts = normalizeWalkPoints(waypoints);
  const subPaths = [];
  let cur = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const uIn = pts[i].clone().sub(pts[i - 1]);
    const uOut = pts[i + 1].clone().sub(pts[i]);
    const hIn = Math.hypot(uIn.x, uIn.z) || 1;
    const hOut = Math.hypot(uOut.x, uOut.z) || 1;
    const theta = Math.acos(clamp((uIn.x * uOut.x + uIn.z * uOut.z) / (hIn * hOut), -1, 1));
    cur.push(pts[i]);
    if (theta > WALK_SHARP_TURN_RAD) {
      subPaths.push(cur);
      cur = [pts[i]];
    }
  }
  cur.push(pts[pts.length - 1]);
  subPaths.push(cur);
  return subPaths.map((list) => list.map((v) => [v.x, v.y, v.z]));
}

/** Build a curvature-limited arc-length timing table for `curve` at cruising speed `vCruise`. */
function buildWalkSpeedProfile(curve, vCruise, scale) {
  const L = curve.totalLen;
  const N = 240;
  const ds = Math.max(1e-6, L / N);
  const v = new Float64Array(N + 1);
  const vFloorBase = 0.42 * Math.sqrt(scale);
  for (let i = 0; i <= N; i++) {
    const k = Math.abs(curve.curvatureAt((i / N) * L));
    let vc = vCruise;
    if (k > 1e-4) {
      vc = Math.min(vc, WALK_CORNER_OMEGA_CAP / k, Math.sqrt(WALK_CORNER_ACCEL_CAP / k));
    }
    v[i] = Math.max(Math.min(vCruise, vFloorBase, k > 1e-4 ? 1.55 / k : vCruise), vc);
  }
  for (let i = 1; i <= N; i++) {
    v[i] = Math.min(v[i], Math.sqrt(v[i - 1] * v[i - 1] + 2 * WALK_CORNER_LONG_ACCEL * ds));
  }
  for (let i = N - 1; i >= 0; i--) {
    v[i] = Math.min(v[i], Math.sqrt(v[i + 1] * v[i + 1] + 2 * WALK_CORNER_LONG_ACCEL * ds));
  }
  const tmp = new Float64Array(N + 1);
  for (let pass = 0; pass < 3; pass++) {
    tmp[0] = v[0];
    tmp[N] = v[N];
    for (let i = 1; i < N; i++) tmp[i] = 0.25 * v[i - 1] + 0.5 * v[i] + 0.25 * v[i + 1];
    v.set(tmp);
  }
  const tCum = new Float64Array(N + 1);
  for (let i = 1; i <= N; i++) tCum[i] = tCum[i - 1] + ds / Math.max(0.15, 0.5 * (v[i - 1] + v[i]));
  const totalTime = tCum[N];

  function arcOfTau(tau) {
    const u = clamp(tau, 0, 1);
    if (u <= 0) return 0;
    if (u >= 1) return L;
    const target = u * totalTime;
    let lo = 0, hi = N;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (tCum[mid] <= target) lo = mid;
      else hi = mid;
    }
    const spanT = tCum[hi] - tCum[lo];
    const f = spanT > 1e-12 ? (target - tCum[lo]) / spanT : 0;
    return (lo + f) * ds;
  }

  function tauOfArc(s) {
    const u = clamp(s / Math.max(1e-6, L), 0, 1);
    const f = u * N;
    const i = Math.min(N - 1, Math.floor(f));
    return totalTime > 1e-12 ? lerp(tCum[i], tCum[i + 1], f - i) / totalTime : u;
  }

  const hasBend = totalTime > (L / Math.max(0.15, vCruise)) * 1.03;
  return { totalTime, arcOfTau, tauOfArc, hasBend };
}

/** Validate and normalize `stopAt` (frame number, `{ frame }`, `{ distance }`, or `{ fraction }`). */
function parseStopAt(stopAt, startFrame) {
  if (stopAt == null) return null;
  if (typeof stopAt === 'number') {
    if (!Number.isFinite(stopAt) || stopAt <= startFrame) {
      throw new RangeError(`planWalk: stopAt frame must be finite and greater than startFrame (${startFrame}), got ${stopAt}`);
    }
    return { kind: 'frame', value: stopAt };
  }
  if (typeof stopAt === 'object' && !Array.isArray(stopAt)) {
    if (stopAt.frame != null) {
      if (!Number.isFinite(stopAt.frame) || stopAt.frame <= startFrame) {
        throw new RangeError(`planWalk: stopAt.frame must be finite and greater than startFrame (${startFrame})`);
      }
      return { kind: 'frame', value: stopAt.frame };
    }
    if (stopAt.distance != null) {
      if (!Number.isFinite(stopAt.distance) || stopAt.distance <= 0) {
        throw new RangeError(`planWalk: stopAt.distance must be positive (got ${stopAt.distance})`);
      }
      return { kind: 'distance', value: stopAt.distance };
    }
    if (stopAt.fraction != null) {
      if (!Number.isFinite(stopAt.fraction) || stopAt.fraction <= 0 || stopAt.fraction > 1) {
        throw new RangeError(`planWalk: stopAt.fraction must be in (0, 1] (got ${stopAt.fraction})`);
      }
      return { kind: 'fraction', value: stopAt.fraction };
    }
  }
  throw new RangeError('planWalk: stopAt must be a frame number or { frame | distance | fraction }');
}

/** Compile a single continuous walk segment with pre-step weight shift, corner slowdown, and mirror stop settle. */
function compileWalkSegment(figure, curve, {
  segStart, segEnd = null, pace, stride, cruise, fps, lift, pad, settleSeconds, profile, leadScale = 1, exactPath = false,
}) {
  const d = figure.dims;
  const L = curve.totalLen;
  const effPace = walkMannerPace(pace, profile);
  const naturalBase = planGait({ height: d.height, pace: effPace });
  const vNominal = clamp(naturalBase.speed, 0.35, 2.0);
  const speedProf = buildWalkSpeedProfile(curve, vNominal, d.scale);

  const leadSecNom = leadScale > 0 ? clamp((0.28 / profile.turnPaceScale) * clamp(L / 0.85, 0.55, 1) * leadScale, 0.16, 0.34) : 0;
  const tailSecNom = leadScale > 0 ? clamp((0.24 / profile.turnPaceScale) * clamp(L / 0.85, 0.55, 1) * leadScale, 0.14, 0.30) : 0;

  let endFrame = segEnd;
  let leadFrames;
  let tailFrames;
  if (endFrame == null) {
    const walkSec = speedProf.totalTime / Math.max(0.2, 1 - cruise);
    leadFrames = Math.round(leadSecNom * fps);
    tailFrames = Math.round(tailSecNom * fps);
    endFrame = segStart + Math.max(12, Math.round(walkSec * fps)) + leadFrames + tailFrames;
  } else {
    const totalSpan = Math.max(6, endFrame - segStart);
    const leadFrac = stride != null ? 0 : 0.14;
    const tailFrac = stride != null ? 0 : 0.12;
    leadFrames = Math.min(Math.round(leadSecNom * fps), Math.floor(leadFrac * totalSpan));
    tailFrames = Math.min(Math.round(tailSecNom * fps), Math.floor(tailFrac * totalSpan));
  }

  const walkStart = segStart + leadFrames;
  const walkEnd = Math.max(walkStart + 4, endFrame - tailFrames);
  const walkSpan = Math.max(1e-6, walkEnd - walkStart);
  const effSpeed = clamp((L * fps) / (walkSpan * (1 - cruise)), 0.3, 2.2);
  const natural = planGait({ height: d.height, pace: effSpeed });
  const cadenceRatio = profile.active ? profile.cadenceScale / Math.sqrt(profile.paceScale) : 1;
  const minSteps = (exactPath || stride != null) ? 3 : Math.max(3, Math.ceil(L / Math.max(0.25, natural.stepLength * profile.stepLengthScale * 1.08)) + 1);
  let n = Math.max(minSteps, stride != null
    ? Math.round(L / ((1 - cruise) * stride * d.scale * profile.stepLengthScale)) + 1
    : Math.round((walkSpan / fps) * (natural.cadence * cadenceRatio) / 60));
  if (!exactPath && stride == null && speedProf.hasBend) {
    // On curved walks, speedProf slows in the bend and moves faster on straight segments; ensure no single step exceeds reach.
    const maxStep = 0.78 * d.scale;
    while (n < 48) {
      const sl = walkSpan / n;
      const mg = pad ?? stanceMargin(effSpeed / Math.sqrt(d.scale));
      let worst = 0;
      let prevS = 0;
      for (let k = 0; k < n; k++) {
        const f = clamp(walkStart + (k + 1 - mg) * sl, walkStart, walkEnd);
        const curS = speedProf.arcOfTau(evalCosCruise((f - walkStart) / walkSpan, cruise));
        if (k > 0) worst = Math.max(worst, curS - prevS);
        prevS = curS;
      }
      if (worst <= maxStep) break;
      n++;
    }
  }
  const slot = walkSpan / n;
  const margin = pad ?? stanceMargin(effSpeed / Math.sqrt(d.scale));
  const steps = Array.from({ length: n }, (_, k) => ({
    foot: k % 2,
    strike: walkStart + (k + 1 - margin) * slot,
    off: k >= n - 2 ? Infinity : walkStart + (k + 2 + margin) * slot,
    final: k >= n - 2,
  }));

  const gait = createWalkGait({
    ...walkRig(figure),
    steps,
    // First lift starts after the pre-step pelvis weight shift completes over the standing foot.
    start: [walkStart + 0.30 * slot, walkStart + (1 + margin) * slot],
    bodyAt: (frame, out) => {
      const f = clamp(frame, walkStart, walkEnd);
      const tau = evalCosCruise((f - walkStart) / walkSpan, cruise);
      out.s = exactPath ? L * tau : speedProf.arcOfTau(tau);
      return Object.assign(out, curve.sample(out.s));
    },
    placeAt: (s, foot, out) => {
      const c = curve.sample(s);
      const side = foot ? 1 : -1;
      out.x = c.x + side * d.stance * Math.cos(c.yaw);
      out.y = c.y;
      out.z = c.z - side * d.stance * Math.sin(c.yaw);
      out.yaw = c.yaw + side * 0.08;
      return out;
    },
    length: L,
    t0: walkStart,
    t1: walkEnd,
    cycle: 2 * slot,
    clearance: 0.2 * lift * profile.liftScale * d.scale,
  });
  gait.settle(Math.max(2, Math.round(Math.max(0.12, settleSeconds) * fps)));

  const firstFoot = steps[0].foot;
  const standSide0 = (1 - firstFoot) ? 1 : -1;
  const strike0 = steps[0].strike;
  const tPeakStart = walkStart + 0.26 * slot;
  const prevFinal = steps[Math.max(0, n - 2)];
  const lastFinal = steps[n - 1];
  const standSideEnd = prevFinal.foot ? 1 : -1;
  const tPrevStrike = prevFinal.strike;
  const tStopPeak = 0.5 * (tPrevStrike + lastFinal.strike);

  const poseOpts = {
    speed: effSpeed,
    fps,
    armSwing: profile.armSwing,
    trunkBias: profile.trunkPitchBias,
    profile,
    segStart,
    segEnd: endFrame,
    walkStart,
    walkEnd,
    standSide0: leadScale > 0 ? standSide0 : 0,
    tPeakStart: leadScale > 0 ? tPeakStart : null,
    strike0: leadScale > 0 ? strike0 : null,
    standSideEnd: leadScale > 0 ? standSideEnd : 0,
    tPrevStrike: leadScale > 0 ? tPrevStrike : null,
    tStopPeak: leadScale > 0 ? tStopPeak : null,
    exactPath,
  };

  return {
    kind: 'walk',
    startFrame: segStart,
    endFrame,
    walkStart,
    walkEnd,
    slot,
    steps,
    gait,
    curve,
    speedProf,
    pose: (frame) => poseWalk(figure, gait, clamp(frame, segStart, endFrame), poseOpts),
    footholds: steps.map((st, k) => {
      const hold = gait.holds[st.foot][(k >> 1) + 1];
      return { pos: [hold.x, hold.y, hold.z], yaw: hold.yaw, foot: st.foot };
    }),
    windows: steps.map((st, k) => [walkStart + (k ? k + margin : 0.30) * slot, st.strike]),
  };
}

/**
 * Plans a world-pinned walk along arbitrary stage waypoints with Perry 4-rocker footsteps,
 * real pre-step lateral weight shift, smooth curvature-slowed corners, automatic step-turning
 * via `planTurnInPlace()` for sharp angles (> 100 deg) or large end-yaw turns, optional individual
 * character `manner: { seed, age, energy }`, and optional clean early `stopAt`.
 * Omit `endFrame` to walk at `pace` ('slow', 'usual', 'medium', 'fast' or m/s).
 */
export function planWalk(figure, {
  waypoints, startFrame, endFrame: lastFrame = null, pace = 'usual', startYaw = null, endYaw = null,
  stride = null, cruise = 0.3, fps = 60, lift = 0.075, pad = null, settleSeconds = 0,
  manner = null, stopAt = null, autoTurn = true, leadScale = 1, exactPath = false,
}) {
  if (!Number.isFinite(settleSeconds) || settleSeconds < 0) throw new RangeError('Invalid settling time');
  if (!Number.isFinite(lift) || lift < 0 || (pad != null && (!Number.isFinite(pad) || pad < 0 || pad >= 0.5))) {
    throw new RangeError('Expected nonnegative foot lift and stance padding in [0, 0.5)');
  }
  const useAutoTurn = exactPath ? false : autoTurn;
  const effLeadScale = exactPath ? 0 : leadScale;
  const profile = resolveWalkManner(manner);
  const stopSpec = parseStopAt(stopAt, startFrame);
  const subPaths = useAutoTurn ? splitSharpWalkWaypoints(waypoints) : [waypoints];

  // Build initial sub-curves and decide where turn-in-place segments are required.
  const makeCurve = (wp, sy, ey) => (exactPath ? buildExactWalkCurve(wp, sy, ey) : buildWalkCurve(wp, sy, ey));
  const rawCurves = subPaths.map((wp) => makeCurve(wp, null, null));
  const blueprint = [];

  if (startYaw != null) {
    const d0 = wrapAngle(rawCurves[0].startYaw - startYaw);
    if (useAutoTurn && Math.abs(d0) > WALK_END_TURN_RAD) {
      const p0 = rawCurves[0].sample(0);
      blueprint.push({ kind: 'turn', pos: [p0.x, p0.y, p0.z], fromYaw: startYaw, toYaw: rawCurves[0].startYaw });
    } else if (Math.abs(d0) > 1e-6) {
      rawCurves[0] = makeCurve(subPaths[0], startYaw, null);
    }
  }

  for (let i = 0; i < rawCurves.length; i++) {
    let c = rawCurves[i];
    let appendEndTurn = null;
    if (i === rawCurves.length - 1 && endYaw != null) {
      const dEnd = wrapAngle(endYaw - c.endYaw);
      if (useAutoTurn && Math.abs(dEnd) > WALK_END_TURN_RAD) {
        const pEnd = c.sample(c.totalLen);
        appendEndTurn = { kind: 'turn', pos: [pEnd.x, pEnd.y, pEnd.z], fromYaw: c.endYaw, toYaw: endYaw };
      } else if (Math.abs(dEnd) > 1e-6) {
        c = makeCurve(subPaths[i], i === 0 && !blueprint.length ? startYaw : null, endYaw);
      }
    }
    blueprint.push({ kind: 'walk', curve: c });
    if (i < rawCurves.length - 1) {
      const next = rawCurves[i + 1];
      const pJoin = c.sample(c.totalLen);
      const delta = wrapAngle(next.startYaw - c.endYaw);
      if (Math.abs(delta) > 2 * WALK_DEG) {
        blueprint.push({ kind: 'turn', pos: [pJoin.x, pJoin.y, pJoin.z], fromYaw: c.endYaw, toYaw: next.startYaw });
      }
    }
    if (appendEndTurn) blueprint.push(appendEndTurn);
  }

  // Estimate natural segment spans for `stopAt` truncation and explicit `endFrame` scaling.
  const estimateTurnFrames = (item) => {
    const delta = wrapAngle(item.toYaw - item.fromYaw);
    const basePose = figure.restPose({ x: item.pos[0], y: item.pos[1], z: item.pos[2], yaw: item.fromYaw });
    const tp = planTurnInPlace(figure, basePose, delta, { pace: profile.turnPaceScale });
    return Math.max(6, Math.round(tp.duration * fps));
  };

  let activeBlueprint = blueprint;
  let stoppedEarly = false;

  if (stopSpec) {
    const totalPathLen = blueprint.reduce((acc, it) => acc + (it.kind === 'walk' ? it.curve.totalLen : 0), 0);
    if (stopSpec.kind === 'distance' || stopSpec.kind === 'fraction') {
      const wantDist = stopSpec.kind === 'fraction' ? stopSpec.value * totalPathLen : stopSpec.value;
      if (wantDist < totalPathLen - 1e-4) {
        let seen = 0;
        const nextBp = [];
        for (const it of blueprint) {
          if (it.kind === 'turn') {
            if (seen < wantDist) nextBp.push(it);
            continue;
          }
          if (seen + it.curve.totalLen <= wantDist + 1e-4) {
            nextBp.push(it);
            seen += it.curve.totalLen;
          } else {
            const rem = Math.max(0.35 * figure.dims.scale, wantDist - seen);
            nextBp.push({ kind: 'walk', curve: it.curve.truncate(rem) });
            stoppedEarly = true;
            break;
          }
        }
        if (nextBp.length) activeBlueprint = nextBp;
      }
    } else {
      // Frame-based early stop: end cleanly on a whole step near `stopSpec.value`.
      let cursor = startFrame;
      const nextBp = [];
      for (const it of blueprint) {
        if (it.kind === 'turn') {
          const tFrames = estimateTurnFrames(it);
          if (stopSpec.value <= cursor + 0.5 * tFrames && nextBp.length > 0) {
            stoppedEarly = true;
            break;
          }
          nextBp.push(it);
          cursor += tFrames;
        } else {
          const probeSeg = compileWalkSegment(figure, it.curve, {
            segStart: cursor, segEnd: null, pace, stride, cruise, fps, lift, pad, settleSeconds, profile,
          });
          if (stopSpec.value >= probeSeg.endFrame - 0.35 * probeSeg.slot) {
            nextBp.push(it);
            cursor = probeSeg.endFrame;
          } else {
            // Find whole step count `m >= 2` whose completed walk ends closest to `stopSpec.value`.
            const leadTail = (probeSeg.walkStart - probeSeg.startFrame) + (probeSeg.endFrame - probeSeg.walkEnd);
            const availWalk = Math.max(2 * probeSeg.slot, stopSpec.value - cursor - leadTail);
            const targetSteps = clamp(Math.round(availWalk / probeSeg.slot), 2, Math.max(2, probeSeg.steps.length - 1));
            const frac = clamp(targetSteps / probeSeg.steps.length, 0.20, 0.92);
            const sStop = Math.max(0.55 * figure.dims.scale, probeSeg.speedProf.arcOfTau(frac));
            nextBp.push({ kind: 'walk', curve: it.curve.truncate(Math.min(it.curve.totalLen, sStop)) });
            stoppedEarly = true;
            break;
          }
        }
      }
      if (nextBp.length) activeBlueprint = nextBp;
    }
  }

  // Compute proportional frame budgets when explicit `endFrame` is given (and not stopped early).
  let segEndBudgets = null;
  if (lastFrame != null && !stoppedEarly) {
    if (activeBlueprint.length === 1 && activeBlueprint[0].kind === 'walk') {
      segEndBudgets = [lastFrame];
    } else {
      const natFrames = activeBlueprint.map((it) => {
        if (it.kind === 'turn') return estimateTurnFrames(it);
        const p = compileWalkSegment(figure, it.curve, {
          segStart: 0, segEnd: null, pace, stride, cruise, fps, lift, pad, settleSeconds, profile,
        });
        return Math.max(12, p.endFrame);
      });
      const sumNat = natFrames.reduce((a, b) => a + b, 0) || 1;
      const totalSpan = Math.max(12, lastFrame - startFrame);
      segEndBudgets = [];
      let acc = startFrame;
      for (let i = 0; i < natFrames.length; i++) {
        acc = i === natFrames.length - 1 ? lastFrame : acc + Math.max(6, Math.round((natFrames[i] / sumNat) * totalSpan));
        segEndBudgets.push(acc);
      }
    }
  }

  // Compile all walk and turn-in-place segments in order.
  const segments = [];
  let cursor = startFrame;
  let lastEndPose = null;

  for (let i = 0; i < activeBlueprint.length; i++) {
    const it = activeBlueprint[i];
    const budgetEnd = segEndBudgets ? segEndBudgets[i] : null;
    if (it.kind === 'walk') {
      const seg = compileWalkSegment(figure, it.curve, {
        segStart: cursor,
        segEnd: budgetEnd,
        pace,
        stride,
        cruise,
        fps,
        lift,
        pad,
        settleSeconds,
        profile,
        leadScale: effLeadScale,
        exactPath,
      });
      segments.push(seg);
      cursor = seg.endFrame;
      lastEndPose = seg.pose(seg.endFrame);
    } else {
      const delta = wrapAngle(it.toYaw - it.fromYaw);
      const basePose = lastEndPose
        ? clonePose(lastEndPose)
        : figure.restPose({ x: it.pos[0], y: it.pos[1], z: it.pos[2], yaw: it.fromYaw });
      let turnPace = profile.turnPaceScale;
      let tp = planTurnInPlace(figure, basePose, delta, { pace: turnPace });
      if (budgetEnd != null) {
        const availSec = Math.max(0.6, (budgetEnd - cursor) / fps);
        const scalePace = clamp(tp.duration / availSec, 0.5, 1.55);
        if (Math.abs(scalePace - 1) > 0.05) {
          turnPace = profile.turnPaceScale * scalePace;
          tp = planTurnInPlace(figure, basePose, delta, { pace: turnPace });
        }
      }
      const segStart = cursor;
      const segEnd = budgetEnd != null ? budgetEnd : segStart + Math.max(6, Math.round(tp.duration * fps));
      const segSpan = Math.max(1e-6, segEnd - segStart);
      const dur = tp.duration;
      const seg = {
        kind: 'turn',
        startFrame: segStart,
        endFrame: segEnd,
        turnPlan: tp,
        pose: (frame) => {
          const u = clamp((frame - segStart) / segSpan, 0, 1);
          return clonePose(tp.pose(u * dur));
        },
        footholds: tp.steps.map((st) => ({ pos: [st.x, basePose.root.y || 0, st.z], yaw: st.yaw, foot: st.foot })),
        windows: tp.steps.map((st) => [
          segStart + (st.at / Math.max(1e-6, dur)) * segSpan,
          segStart + ((st.at + st.take) / Math.max(1e-6, dur)) * segSpan,
        ]),
      };
      segments.push(seg);
      cursor = segEnd;
      lastEndPose = seg.pose(segEnd);
    }
  }

  const endFrame = cursor;
  const rawPose = (frame) => {
    const f = clamp(frame, startFrame, endFrame);
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (f <= seg.endFrame || i === segments.length - 1) return seg.pose(f);
    }
    return segments[segments.length - 1].pose(endFrame);
  };

  const firstWalkSeg = segments.find((s) => s.kind === 'walk') || segments[0];
  const smoothClear = figure.garments
    ? planSmoothHandClearance(figure, rawPose, startFrame, endFrame, exactPath ? { step: 2 } : { step: 2, gap: 0.017, ramp: 0.008 })
    : null;
  const pose = smoothClear ? (frame) => {
    const f = clamp(frame, startFrame, endFrame);
    if (exactPath && firstWalkSeg.gait) {
      const u = clamp(firstWalkSeg.gait.pelvisAt(f).env / 0.065, 0, 1);
      return smoothClear.apply(rawPose(f), f, u * u * (3 - 2 * u));
    }
    return smoothClear.apply(rawPose(f), f, 1);
  } : rawPose;
  const footholds = segments.flatMap((s) => s.footholds);
  const windows = segments.flatMap((s) => s.windows);

  return {
    pose,
    gait: firstWalkSeg.gait ?? null,
    footholds,
    windows,
    startFrame,
    endFrame,
    startPose: () => pose(startFrame),
    endPose: () => pose(endFrame),
    curve: firstWalkSeg.curve ?? rawCurves[0],
    manner: profile,
    segments: segments.map(({ kind, startFrame: s0, endFrame: s1 }) => ({ kind, startFrame: s0, endFrame: s1 })),
    stoppedEarly,
  };
}

/** Leg and shoe geometry of a figure for `createWalkGait`. */
function walkRig(figure) {
  const d = figure.dims;
  const s = d.scale;
  return {
    leg: {
      thigh: RIG.thigh * s, shin: RIG.shin * s, hipX: RIG.hipX * s, stance: d.stance,
      rest: d.hipRest, peak: 0.948 * s, scale: s,
    },
    foot: { ankle: d.ankle, heel: RIG.heel * s, ball: RIG.ball * s, toeTip: 0.073 * s },
  };
}

/** Whole-body walking pose around `createWalkGait`: real weight shift, corner yaw cascade & bank, natural arm pronation/supination, coat lag. */
function poseWalk(figure, gait, t, {
  speed, fps, armSwing = 0.18, trunkBias = 0, profile = DEFAULT_WALK_MANNER,
  segStart = null, segEnd = null, walkStart = null, walkEnd = null,
  standSide0 = 1, tPeakStart = null, strike0 = null, standSideEnd = 1, tPrevStrike = null, tStopPeak = null,
  exactPath = false,
}) {
  const d = figure.dims;
  const p = gait.pelvisAt(t);
  const { env, height } = p;
  const r = { x: p.x, y: p.y, z: p.z, yaw: p.yaw };
  const g = evalGaitPose(p.phase, speed, d.scale, { worldAdvance: false });

  // Pre-step lateral weight shift over the standing foot & mirror settle at stop.
  const gaitSway = p.sway * profile.swayScale;
  let sway = gaitSway;
  if (segStart != null && segEnd != null && tPeakStart != null && strike0 != null && tPrevStrike != null && tStopPeak != null) {
    const steadyPeak = 0.018 * d.scale * profile.swayScale;
    const firstPeak = Math.min(0.027 * d.scale, Math.max(steadyPeak * 1.18, 0.022 * d.scale * profile.swayScale));
    const stopPeak = Math.min(0.025 * d.scale, Math.max(steadyPeak * 1.06, 0.020 * d.scale * profile.swayScale));
    if (t <= strike0) {
      const up = _smooth5((t - segStart) / Math.max(1e-6, tPeakStart - segStart));
      const blendOut = _smooth5((t - tPeakStart) / Math.max(1e-6, strike0 - tPeakStart));
      sway = standSide0 * firstPeak * up * (1 - blendOut) + gaitSway * blendOut;
    } else if (t >= tPrevStrike) {
      const blendIn = _smooth5((t - tPrevStrike) / Math.max(1e-6, tStopPeak - tPrevStrike));
      const down = 1 - _smooth5((t - tStopPeak) / Math.max(1e-6, segEnd - tStopPeak));
      sway = gaitSway * (1 - blendIn) + standSideEnd * stopPeak * blendIn * down;
    }
  }

  // Curved-corner cephalocaudal yaw cascade (head -> shoulders -> pelvis) & subtle inward trunk bank.
  const w0 = walkStart ?? segStart ?? t;
  const w1 = walkEnd ?? segEnd ?? t;
  let chestLeadYaw = 0;
  let headLeadYaw = 0;
  let bankRoll = 0;
  if (!exactPath && w1 > w0 + 1e-3) {
    const turnFade = segStart != null && segEnd != null
      ? _smooth5((t - segStart) / Math.max(1, 0.28 * fps)) * _smooth5((segEnd - t) / Math.max(1, 0.28 * fps))
      : env;
    const yawChestAhead = gait.bodyAt(clamp(t + WALK_CHEST_LEAD_S * fps, w0, w1)).yaw;
    const yawHeadAhead = gait.bodyAt(clamp(t + WALK_HEAD_LEAD_S * fps, w0, w1)).yaw;
    chestLeadYaw = clamp(wrapAngle(yawChestAhead - r.yaw), -16 * WALK_DEG, 16 * WALK_DEG) * turnFade;
    headLeadYaw = clamp(wrapAngle(yawHeadAhead - r.yaw) - chestLeadYaw, -26 * WALK_DEG, 26 * WALK_DEG) * turnFade;

    const dtBank = 0.08 * fps;
    const yawPrev = gait.bodyAt(clamp(t - dtBank, w0, w1)).yaw;
    const yawNext = gait.bodyAt(clamp(t + dtBank, w0, w1)).yaw;
    const yawRate = wrapAngle(yawNext - yawPrev) / (2 * 0.08);
    bankRoll = -clamp(yawRate / 1.35, -1, 1) * WALK_BANK_MAX * env;
  }

  const pelvisTurn = p.turn * profile.pelvisTurnScale;
  const pelvisList = p.list * profile.swayScale;
  const thoraxGaitYaw = g.thoraxYaw * profile.thoraxScale * env;
  const spineYaw = thoraxGaitYaw - pelvisTurn + chestLeadYaw;
  const spinePitch = (g.trunkPitch + trunkBias) * env;
  const spineRoll = -pelvisList * 0.55 + bankRoll;
  const headYaw = -thoraxGaitYaw * 0.4 + headLeadYaw;
  const headPitch = (-0.015 + profile.headPitchBias) * env;
  const headRoll = profile.headRollBias * env - bankRoll * 0.35;

  // Anchor arms to the live chest frame and pelvis lateral shift so shoulders & trunk stay clear on corners.
  const chestYaw = r.yaw + pelvisTurn + spineYaw;
  const base = figure.restPose(r);
  const rCs = Math.cos(r.yaw), rSn = Math.sin(r.yaw);
  const cCs = Math.cos(chestYaw), cSn = Math.sin(chestYaw);
  const shoulderLat = sway - Math.sin(bankRoll) * 0.24 * d.scale;
  const shOffX = shoulderLat * rCs;
  const shOffZ = -shoulderLat * rSn;
  const bankClear = 0.014 * (Math.abs(bankRoll) / WALK_BANK_MAX);

  if (figure.garments) {
    const restAtChest = figure.restPose({ x: r.x, y: r.y, z: r.z, yaw: chestYaw });
    for (let i = 0; i < 2; i++) {
      const side = i ? 1 : -1;
      const asym = 1 + (i ? -1 : 1) * profile.armAsymmetry;
      const armPhi = p.phase + (i ? 0.5 : 0) - 0.06;
      const swingWave = -Math.cos(tau * armPhi);
      const swingVel = Math.sin(tau * armPhi);
      const swing = Math.sin(i ? g.leftShoulderPitch : g.rightShoulderPitch) * armSwing * asym * 2.2 * d.scale * env;
      const flex = Math.sin(i ? g.leftElbowFlex : g.rightElbowFlex);
      const ly = height - d.hipRest + (0.025 + profile.elbowCarry * 0.35) * d.scale * env * flex + (swing * swing) / (1.05 * d.scale);
      const latClear = (0.012 + bankClear) * d.scale * env;
      const shLiftY = Math.max(0, side * Math.sin(bankRoll) * 0.16 * d.scale);
      const h = restAtChest.hands[i];
      h.pos[0] += shOffX + side * latClear * cCs + swing * cSn;
      h.pos[1] += ly + shLiftY;
      h.pos[2] += shOffZ - side * latClear * cSn + swing * cCs;
      h.swivel += (-0.04 + 0.05 * swingWave) * env;
      h.roll += (-0.06 + profile.forearmRollRange * (0.78 * swingWave + 0.22 * swingVel)) * env;
      if (env > 1e-6) {
        const plain = resolveHandShape(h.shape);
        h.shape = {
          ...plain,
          wristPitch: (plain.wristPitch || 0) + (-profile.wristLag * swingVel + 0.03 * swingWave) * env,
          wristYaw: (plain.wristYaw || 0) - 0.04 * swingWave * env,
        };
      }
      base.hands[i] = h;
    }
  } else {
    const chestFrame = { x: r.x + shOffX, y: r.y, z: r.z + shOffZ, yaw: chestYaw };
    for (let i = 0; i < 2; i++) {
      const side = i ? 1 : -1;
      const asym = 1 + (i ? -1 : 1) * profile.armAsymmetry;
      const armPhi = p.phase + (i ? 0.5 : 0) - 0.06;
      const swingWave = -Math.cos(tau * armPhi);
      const swingVel = Math.sin(tau * armPhi);
      const swing = Math.sin(i ? g.leftShoulderPitch : g.rightShoulderPitch) * armSwing * asym * 2.2 * d.scale * env;
      const flex = Math.sin(i ? g.leftElbowFlex : g.rightElbowFlex);
      const latClear = (0.006 + bankClear) * d.scale * env;
      const shLiftY = Math.max(0, side * Math.sin(bankRoll) * 0.16 * d.scale);
      base.hands[i].pos = rootPoint(
        chestFrame,
        side * (0.206 * figure.build * d.scale + latClear),
        height - 0.246 * d.scale + (0.025 + profile.elbowCarry * 0.35) * d.scale * env * flex + (swing * swing) / (1.05 * d.scale) + shLiftY,
        0.052 * d.scale + swing,
      );
      base.hands[i].swivel += (-0.08 + 0.05 * swingWave) * env;
      base.hands[i].roll = -1.32 + profile.forearmRollRange * (0.78 * swingWave + 0.22 * swingVel) * env;
      if (env > 1e-6) {
        const plain = resolveHandShape(base.hands[i].shape);
        base.hands[i].shape = {
          ...plain,
          wristPitch: (plain.wristPitch || 0) + (-profile.wristLag * swingVel + 0.03 * swingWave) * env,
          wristYaw: (plain.wristYaw || 0) - 0.04 * swingWave * env,
        };
      }
    }
  }
  const tMinF = segStart ?? 0;
  const tMaxF = segEnd ?? Infinity;
  const garmentLag = clothSwingForFigure(
    figure,
    (tSec, out) => {
      const tf = clamp(tSec * fps, tMinF, tMaxF);
      const bp = gait.pelvisAt(tf);
      const sw = bp.sway * profile.swayScale;
      const yaw = bp.yaw;
      const cs = Math.cos(yaw);
      const sn = Math.sin(yaw);
      const o = out || { x: 0, y: 0, z: 0, yaw: 0 };
      o.x = bp.x + sw * cs;
      o.y = bp.y + bp.height;
      o.z = bp.z - sw * sn;
      o.yaw = yaw + bp.turn * profile.pelvisTurnScale;
      if (o.pos) { o.pos[0] = o.x; o.pos[1] = o.y; o.pos[2] = o.z; }
      return o;
    },
    t / fps,
    { dt: 1 / fps },
  );
  return {
    ...base,
    feet: [gait.footAt(0, t), gait.footAt(1, t)],
    hips: { dx: sway, dy: height, dz: 0, pitch: g.pelvisPitch * env, yaw: pelvisTurn, roll: pelvisList },
    spine: { pitch: spinePitch, yaw: spineYaw, roll: spineRoll },
    head: { pitch: headPitch, yaw: headYaw, roll: headRoll },
    spineDistribution: distributeSpine(spinePitch, spineYaw, spineRoll, { gazeStabilize: 0.72 }),
    garmentLag,
  };
}

export function applyWalk(figure, plan, frame) {
  return figure.applyPose(plan.pose(frame));
}

/**
 * Convenience alias accepting either a precomputed `planWalk` plan or raw walk-curve options.
 */
export function applyWalkCurve(figure, planOrOpts, frame) {
  const plan = typeof planOrOpts?.pose === 'function' ? planOrOpts : planWalk(figure, planOrOpts);
  return figure.applyPose(plan.pose(frame));
}

/**
 * Cephalocaudal Turn-Walk-Turn pose evaluator powered by `evalTurnWalkTurn` + `evalGaitPose`
 * (`createWalkGait` for the walk, `0.000 mm` planted foot slip, 180 ms head lead, 100 ms thorax lead,
 * `<= 0.095 * scale` lateral sidestep cap, and coat-tail follow-through).
 */
function poseTurnWalkTurnRaw(figure, config, t) {
  const d = figure.dims;
  const cfg = {
    scale: d.scale,
    pelvisHeight: d.hipRest / d.scale,
    stanceHalfWidth: d.stance / d.scale,
    hipHalfWidth: RIG.hipX,
    ankleHeight: RIG.ankleY,
    thighLen: RIG.thigh,
    shankLen: RIG.shin,
    ...config,
  };
  const twt = evalTurnWalkTurn(t, cfg);
  const pathCfg = { ...cfg, pelvisOnly: true };
  const floorY = cfg.floorY ?? 0;
  const r = { x: twt.pelvisPos[0], y: floorY, z: twt.pelvisPos[2], yaw: twt.pelvisYaw };
  const base = figure.restPose(r);

  // Dynamic pendulum cloth swing from analytical turn-walk-turn pelvis trajectory.
  const garmentLag = clothSwingForFigure(
    figure,
    (tauSec, scratch) => {
      const s = evalTurnWalkTurn(tauSec, pathCfg);
      const yaw = s.pelvisYaw;
      const cs = Math.cos(yaw);
      const sn = Math.sin(yaw);
      const sw = s.pelvisSway || 0;
      const x = s.pelvisPos[0] + sw * cs;
      const y = s.pelvisPos[1];
      const z = s.pelvisPos[2] - sw * sn;
      const wyaw = yaw + (s.pelvisTurn || 0);
      if (scratch) {
        scratch.x = x;
        scratch.y = y;
        scratch.z = z;
        scratch.yaw = wyaw;
        if (scratch.pos) {
          scratch.pos[0] = x;
          scratch.pos[1] = y;
          scratch.pos[2] = z;
        }
        return scratch;
      }
      return { x, y, z, yaw: wyaw, pos: [x, y, z] };
    },
    t,
    { dt: 1 / 60 },
  );

  // feet[0] = rightFoot (-X_local); feet[1] = leftFoot (+X_local).
  const feet = [twt.rightFoot, twt.leftFoot].map((f) => ({
    pos: f.pos.slice(), yaw: f.yaw, pitch: f.pitch, toeBend: f.toeBend, rocker: f.rocker, planted: f.isStance,
  }));
  const hipDy = twt.pelvisPos[1] - floorY;

  // Contralateral arm swing. On one-piece figures hang from the live chest-aligned frame so pivot
  // turns carry the arms round the coat; on panels figures stay bit-identical to before.
  const env = twt.walkEnvelope;
  const speed = cfg.walkSpeed ?? 1.25;
  const gait = evalGaitPose(twt.gaitPhase, speed, d.scale, { worldAdvance: false });
  if (figure.garments) {
    const chestFrame = { x: r.x, y: r.y, z: r.z, yaw: r.yaw + twt.relThoraxYaw };
    const restAtChest = figure.restPose(chestFrame);
    const rCs = Math.cos(r.yaw), rSn = Math.sin(r.yaw);
    const cCs = Math.cos(chestFrame.yaw), cSn = Math.sin(chestFrame.yaw);
    for (let i = 0; i < 2; i++) {
      const swingZ = Math.sin(i ? gait.leftShoulderPitch : gait.rightShoulderPitch) * 0.4 * d.scale * env;
      const ly = hipDy - d.hipRest + 0.028 * env * d.scale + (swingZ * swingZ) / (1.05 * d.scale);
      const h = restAtChest.hands[i];
      h.pos[0] += twt.pelvisSway * rCs + swingZ * cSn;
      h.pos[1] += ly;
      h.pos[2] += -twt.pelvisSway * rSn + swingZ * cCs;
      h.swivel += 0.04 * env;
      base.hands[i] = h;
    }
  } else {
    for (let i = 0; i < 2; i++) {
      const side = i ? 1 : -1;
      const swingZ = Math.sin(i ? gait.leftShoulderPitch : gait.rightShoulderPitch) * 0.4 * d.scale * env;
      base.hands[i].pos = rootPoint(
        r,
        side * (0.202 + 0.004 * env) * figure.build * d.scale,
        hipDy - (0.256 - 0.028 * env) * d.scale + (swingZ * swingZ) / (1.05 * d.scale),
        (0.048 + 0.004 * env) * d.scale + swingZ,
      );
      base.hands[i].swivel -= 0.10 * env;
    }
  }
  const spineYaw = twt.relThoraxYaw + gait.thoraxYaw * env - twt.pelvisTurn;
  const spinePitch = twt.spine.lumbar.pitch + twt.spine.thoracic.pitch;

  return {
    ...base,
    hips: { dx: twt.pelvisSway, dy: hipDy, dz: 0, pitch: gait.pelvisPitch * env, yaw: twt.pelvisTurn, roll: twt.pelvisList },
    spine: { pitch: spinePitch, yaw: spineYaw, roll: -twt.pelvisList * 0.55 },
    head: { pitch: 0, yaw: twt.relHeadYaw - (spineYaw - twt.relThoraxYaw) * 0.4, roll: 0 },
    spineDistribution: twt.spine,
    garmentLag,
    feet,
    turnWalkTurn: twt,
  };
}

export function poseTurnWalkTurn(figure, config, t) {
  const raw = poseTurnWalkTurnRaw(figure, config, t);
  if (!figure.garments) return raw;
  const tEnd = (raw.turnWalkTurn.timings.t3 ?? 0) + 0.5;
  return cachedTurnWalkClearance(figure, config, (tau) => poseTurnWalkTurnRaw(figure, config, tau), raw, t, tEnd);
}

export function planTurnWalkTurn(figure, config, { fps = 60 } = {}) {
  const sample = evalTurnWalkTurn(config.tStart ?? 0, config);
  if (!figure.garments) {
    return {
      pose: (frame) => poseTurnWalkTurnRaw(figure, config, frame / fps),
      poseAtTime: (t) => poseTurnWalkTurnRaw(figure, config, t),
      timings: sample.timings,
    };
  }
  const tEnd = (sample.timings.t3 ?? 0) + 0.5;
  const smoothClear = planSmoothHandClearance(figure, (t) => poseTurnWalkTurnRaw(figure, config, t), 0, tEnd, { step: 2 / fps, gap: -0.002 });
  const poseAtTime = (t) => smoothClear.apply(poseTurnWalkTurnRaw(figure, config, t), t);
  return {
    pose: (frame) => poseAtTime(frame / fps),
    poseAtTime,
    timings: sample.timings,
  };
}

export function applyTurnWalkTurn(figure, config, t) {
  return figure.applyPose(poseTurnWalkTurn(figure, config, t));
}

/**
 * Tread-locked stair ascent or descent. Each tread holds one pinned foot with zero slide.
 * Omit `endFrame` to climb at a self-paced rate.
 */
export function planStairClimb(figure, { base, yaw, rise, run, steps, startFrame, endFrame: lastFrame = null, ascending = true, fps = 60 }) {
  const endFrame = lastFrame ?? startFrame + motionDuration('planStairClimb', { steps }, { fps }).frames;
  const d = figure.dims;
  const sn = Math.sin(yaw);
  const cs = Math.cos(yaw);
  const face = ascending ? yaw : yaw + pi;

  const spot = (tread, foot) => {
    const dist = tread <= 0 ? -0.42 * run : (tread - 0.5) * run;
    const side = (foot ? 1 : -1) * (ascending ? 1 : -1);
    return {
      pos: [base[0] + sn * dist + side * d.stance * cs, base[1] + Math.max(0, tread) * rise, base[2] + cs * dist - side * d.stance * sn],
      yaw: face,
      foot,
    };
  };

  const place = (f) => ({ x: f.pos[0], y: f.pos[1], z: f.pos[2], yaw: f.yaw });
  const treads = [];
  for (let k = 1; k <= steps; k++) treads.push(ascending ? k : steps - k);
  treads.push(ascending ? steps : 0);
  const footholds = treads.map((t, k) => spot(t, k % 2));
  const startTread = ascending ? 0 : steps;
  const from = ascending ? -0.42 * run : (steps - 0.5) * run;
  const to = ascending ? (steps - 0.5) * run : -0.42 * run;
  const groundY = (dist) => {
    const t = dist / run + 0.5;
    const x = t / 0.06;
    return base[1] + rise * 0.06 * (x > 20 ? x : Math.log1p(Math.exp(x)));
  };

  const n = footholds.length;
  const slot = (endFrame - startFrame) / n;
  const pad = 0.16;
  const span = Math.max(1e-6, endFrame - startFrame);
  const bodyAt = (frame, out) => {
    const dist = lerp(from, to, evalCosCruise((clamp(frame, startFrame, endFrame) - startFrame) / span, 0.16));
    out.s = Math.abs(dist - from);
    out.x = base[0] + sn * dist;
    out.y = Math.min(base[1] + steps * rise, groundY(dist));
    out.z = base[2] + cs * dist;
    out.yaw = face;
    return out;
  };
  const rig = walkRig(figure);
  const { rest, scale } = rig.leg;
  // Pelvis height over the stair line, one value per contact: as high as the legs allow with a knee
  // of 12 deg. That is the support leg going up and the lead leg, on its forefoot, going down.
  // Descent also rides high over mid-stance.
  const straight = Math.sqrt(RIG.thigh ** 2 + RIG.shin ** 2 + 2 * RIG.thigh * RIG.shin * Math.cos((12 * pi) / 180)) * scale;
  const lateral = (d.stance - rig.leg.hipX) * 1.2;
  const reachOver = (f, pitch, frame) => {
    const b = bodyAt(frame, {});
    const offset = ankleOffset(pitch, Math.min(pitch, 0.6), rig.foot, [0, 0]);
    const along = (b.x - f.pos[0]) * Math.sin(face) + (b.z - f.pos[2]) * Math.cos(face) - offset[0];
    return f.pos[1] + offset[1] + Math.sqrt(Math.max(0, straight * straight - along * along - lateral * lateral)) - b.y;
  };
  const knots = [{ at: startFrame + 0.2 * slot, y: rest }];
  for (let k = 0; k < n - 1; k++) {
    const contact = startFrame + (k + 1 - pad) * slot;
    const behind = k ? footholds[k - 1] : spot(startTread, 1);
    knots.push({
      at: contact,
      y: Math.min(
        rest + 0.01 * scale,
        reachOver(behind, 0, contact),
        reachOver(behind, 1.05, contact + 2 * pad * slot),
        reachOver(footholds[k], ascending ? 0 : 0.35, contact),
        reachOver(footholds[k], 0, contact + pad * slot),
      ),
    });
  }
  // The last lead leg still reaches while the body settles onto it. Full standing height comes only with
  // the second foot: until it is down, that leg trails and needs the room.
  for (const [wait, below] of [[0.5, 0.0203], [0.75, 0.0203], [1, 0.0102]]) {
    const at = startFrame + (n - 1 - pad + wait) * slot;
    knots.push({ at, y: Math.min(rest - below * scale, reachOver(footholds[n - 2], 0, at)) });
  }
  knots.push({ at: endFrame, y: rest });
  const heightAt = (frame) => {
    let k = 0;
    while (k < knots.length - 2 && frame >= knots[k + 1].at) k++;
    const q = clamp((frame - knots[k].at) / (knots[k + 1].at - knots[k].at));
    const ride = ascending || k === 0 || k >= n - 1 ? 0 : 0.03 * scale;
    return lerp(knots[k].y, knots[k + 1].y, glide(0, 1, q)) + ride * Math.sin(pi * q) ** 2;
  };
  const plan = createWalkGait({
    ...rig,
    steps: footholds.map((f, k) => ({
      foot: f.foot,
      strike: startFrame + (k + 1 - pad) * slot,
      off: k >= n - 2 ? Infinity : startFrame + (k + 2 + pad) * slot,
      final: k >= n - 2,
    })),
    start: [startFrame + 0.3 * slot, startFrame + (1 + pad) * slot],
    stand: [0, 1].map((i) => place(spot(startTread, i))),
    bodyAt,
    placeAt: (s, foot, out) => Object.assign(out, place(spot(startTread, foot))),
    length: Math.abs(to - from),
    t0: startFrame,
    t1: endFrame,
    cycle: 2 * slot,
    clearance: 0.055 * scale,
    stairs: { up: ascending, places: footholds.map(place), heightAt },
  });
  plan.settle(Math.max(2, Math.round(0.2 * fps)));
  const pose = (frame) => poseWalk(figure, plan, clamp(frame, startFrame, endFrame), {
    speed: 0.85, fps, armSwing: 0.13, trunkBias: ascending ? 0.14 : 0.02,
  });
  return {
    pose,
    gait: plan,
    footholds,
    windows: footholds.map((_, k) => [startFrame + (k ? k + pad : 0.3) * slot, startFrame + (k + 1 - pad) * slot]),
    startFrame,
    endFrame,
    startPose: () => pose(startFrame),
    endPose: () => pose(endFrame),
  };
}

export function applyStairClimb(figure, plan, frame) {
  return figure.applyPose(plan.pose(frame));
}

// ── Seated Transfers: Schenkman 4-Phase Sit-to-Stand & Kralj Stand-to-Sit ───

/**
 * Extracts a stage-frame seat descriptor `{ x, y, z, yaw, floorY }` from a chair object.
 */
export function seatSpecOf(figure, chair, facingYaw = null) {
  const stage = figure.root.parent;
  const anchor = chair.getObjectByName(`${chair.name}.seatAnchor`) || chair;
  chair.updateWorldMatrix(true, true);
  const p = stagePointOf(stage, anchor);
  const f = stagePointOf(stage, chair);
  const ahead = chair.localToWorld(V(0, 0, 1));
  if (stage) stage.worldToLocal(ahead);
  const spec = { x: p.x, y: p.y, z: p.z, yaw: facingYaw ?? Math.atan2(ahead.x - f.x, ahead.z - f.z), floorY: f.y };
  let piece = chair;
  let placeIndex = 0;
  for (let o = chair.parent; o; o = o.parent) {
    const places = o.userData?.anchors?.places;
    if (Array.isArray(places)) {
      const idx = places.indexOf(chair);
      if (idx >= 0) { piece = o; placeIndex = idx; break; }
    }
  }
  _seatRefs.set(spec, { piece, place: chair, placeIndex, orig: [spec.x, spec.y, spec.z, spec.yaw, spec.floorY] });
  return spec;
}

const _armPostureBuf = {};
const isRelaxedArm = (figure) => (figure.standingSwivel ?? -0.72) > -0.4;

/**
 * Evaluates Catmull-Rom / cubic Hermite interpolation on a uniform `[0, 1]` sample array
 * with clamped slopes so transitions stay smooth and overshoot-free.
 */
function sampleSmoothCurve(arr, u) {
  const n = arr.length;
  if (n === 1) return arr[0];
  const f = clamp(u, 0, 1) * (n - 1);
  const i = Math.min(n - 2, Math.floor(f));
  const t = f - i;
  const p0 = arr[Math.max(0, i - 1)];
  const p1 = arr[i];
  const p2 = arr[i + 1];
  const p3 = arr[Math.min(n - 1, i + 2)];
  const m1 = i === 0 ? 0 : 0.5 * (p2 - p0);
  const m2 = i === n - 2 ? 0 : 0.5 * (p3 - p1);
  const t2 = t * t;
  const t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * p1 + (t3 - 2 * t2 + t) * m1 + (-2 * t3 + 3 * t2) * p2 + (t3 - t2) * m2;
}

/**
 * Chooses ONE constant natural elbow swivel for an act from its probe poses so the arm stays
 * outside the dressed body outline without jumping or flickering between frames.
 */
function chooseActSwivel(figure, poses, hand, baseSwivel, { outline, includeHand = true, swivels = null } = {}) {
  const relaxed = isRelaxedArm(figure);
  const cands = swivels || (relaxed
    ? [baseSwivel, 0.0, 0.12, 0.24, 0.36, 0.48, 0.62, 0.78, 0.96, 1.15]
    : [baseSwivel, -0.78, -0.62, -0.46, -0.28, -0.08, 0.14, 0.36, 0.58]);
  const s = figure.dims.scale;
  const saved = figure.pose ? clonePose(figure.pose) : null;
  let bestSw = baseSwivel;
  let bestCost = Infinity;

  restClothes(figure, () => {
    for (let ci = 0; ci < cands.length; ci++) {
      const sw = cands[ci];
      let worstD = 0;
      let badPosture = 0;
      let worstAbd = 0;
      for (let pi = 0; pi < poses.length; pi++) {
        const p = poses[pi];
        const prevSw = p.hands[hand].swivel;
        p.hands[hand].swivel = sw;
        figure.applyPose(p);
        figure.root.updateMatrixWorld(true);
        if (ci === 0) outline.update(null, { unpressed: true });
        else if (poses.length > 1) outline.update(null, { unpressed: true });
        const d = armDepth(figure, hand, { outline, includeHand, from06: false, skipUpdate: true });
        if (d > worstD) worstD = d;
        readArmPosture(figure, hand, _armPostureBuf);
        if (_armPostureBuf.abduction > worstAbd) worstAbd = _armPostureBuf.abduction;
        if (_armPostureBuf.drawnIn > ARM_POSTURE_LIMITS.drawnIn && _armPostureBuf.goesOut > ARM_POSTURE_LIMITS.goesOut) badPosture += 10;
        if (_armPostureBuf.behind > ARM_POSTURE_LIMITS.behind) badPosture += 8 * (_armPostureBuf.behind - ARM_POSTURE_LIMITS.behind);
        if (_armPostureBuf.raised < ARM_POSTURE_LIMITS.raised && _armPostureBuf.level > ARM_POSTURE_LIMITS.level) {
          badPosture += 8 * (_armPostureBuf.level - ARM_POSTURE_LIMITS.level);
        }
        p.hands[hand].swivel = prevSw;
      }
      const overAbd = Math.max(0, worstAbd - 45);
      const cost = worstD * 1000 + badPosture * 50 + overAbd * 4 + Math.abs(sw - baseSwivel) * 0.6;
      if (cost < bestCost) {
        bestCost = cost;
        bestSw = sw;
      }
      if (worstD <= 0.001 * s && badPosture === 0 && overAbd === 0 && Math.abs(sw - baseSwivel) < 1e-6) break;
    }
    if (saved) {
      figure.applyPose(saved);
      figure.root.updateMatrixWorld(true);
    }
  });
  return bestSw;
}

/**
 * Biomechanical Sit-to-Stand (`direction = 'stand'`, Schenkman et al. 1990 4-phase transfer
 * with natural 35–45 deg forward trunk lean BEFORE seat-off!) or asymmetric Stand-to-Sit
 * (`direction = 'sit'`, Kralj et al. 1990 eccentric braking descent + damped cushion settle).
 * Feet remain strictly planted throughout (`0.000 mm` slide).
 */
function sitStandClothSwing(figure, r, direction, k, kinOpts, d, dyOffset, rawSeatY, standY) {
  const dur = direction === 'sit' ? 1.65 : 1.60;
  const sn = Math.sin(r.yaw);
  const cs = Math.cos(r.yaw);
  const chestArm = 0.22 * d.scale;
  const path = (tauSec, scratch) => {
    const uTau = clamp(tauSec / dur, 0, 1);
    const tr = direction === 'sit' ? evalStandToSit(uTau, d.scale, kinOpts) : evalSitToStand(uTau, d.scale, kinOpts);
    const lf = clamp((tr.pelvisPos[1] - rawSeatY) / Math.max(1e-6, standY - rawSeatY), -0.05, 1.05);
    const py = tr.pelvisPos[1] + dyOffset * (1 - clamp(lf, 0, 1)) - chestArm * (1 - Math.cos(tr.trunkPitch));
    const pzLocal = tr.pelvisPos[2] + chestArm * Math.sin(tr.trunkPitch);
    const x = r.x + pzLocal * sn;
    const y = (r.y || 0) + py;
    const z = r.z + pzLocal * cs;
    const o = scratch || { x: 0, y: 0, z: 0, yaw: 0 };
    o.x = x; o.y = y; o.z = z; o.yaw = r.yaw;
    if (o.pos) { o.pos[0] = x; o.pos[1] = y; o.pos[2] = z; }
    return o;
  };
  return clothSwingForFigure(figure, path, k * dur, { dt: 1 / 60 });
}

export function poseSitStand(figure, { seat, u, footForward = null, direction = 'stand', peakTrunkLean = null }) {
  if (!Number.isFinite(u)) throw new RangeError(`poseSitStand: u must be finite (got ${u})`);
  const d = figure.dims;
  const ref = _seatRefs.get(seat);
  const sameSpec = ref && Math.abs(seat.x - ref.orig[0]) < 1e-9 && Math.abs(seat.y - ref.orig[1]) < 1e-9
    && Math.abs(seat.z - ref.orig[2]) < 1e-9 && Math.abs(seat.yaw - ref.orig[3]) < 1e-9 && Math.abs((seat.floorY ?? 0) - ref.orig[4]) < 1e-9;
  const ctx = sameSpec && ref.piece ? seatContextOf(figure, ref.piece, { placeIndex: ref.placeIndex }) : null;
  const fit = ctx ? uprightFit(figure, ctx, footForward) : null;

  const r = { x: seat.x, y: seat.floorY ?? 0, z: seat.z, yaw: seat.yaw };
  let ff = footForward ?? 0.36 * d.scale;
  if (fit && fit.pose.feet[0].planted) {
    const fp = fit.pose.feet[0].pos;
    ff = (fp[0] - r.x) * Math.sin(r.yaw) + (fp[2] - r.z) * Math.cos(r.yaw);
  }
  const seatHeightLocal = seat.y - r.y;
  const seated = figure.restPose(r, { posture: 'seated', seatHeight: seatHeightLocal, footForward: ff });
  const standY = d.hipRest;
  const k = clamp(u, 0, 1);

  const kinOpts = {
    floorY: 0,
    seatHeight: seatHeightLocal / d.scale,
    standPelvisY: standY / d.scale,
    footOffsetZ: ff / d.scale,
    ...(peakTrunkLean != null ? { peakTrunkLean } : {}),
  };

  const seatYExact = seatHeightLocal + d.seatDrop;
  const rawSeatY = seatHeightLocal + 0.08 * d.scale;
  const dyOffset = seatYExact - rawSeatY;

  const hasCloseArms = Boolean(ctx?.armRests?.some((a) => a && Math.abs(a.x) < 0.55));
  if (!figure.garments || !fit || hasCloseArms) {
    const transfer = direction === 'sit' ? evalStandToSit(k, d.scale, kinOpts) : evalSitToStand(k, d.scale, kinOpts);
    const pose = clonePose(seated);
    const liftFrac = clamp((transfer.pelvisPos[1] - rawSeatY) / Math.max(1e-6, standY - rawSeatY), -0.05, 1.05);

    pose.hips.dy = transfer.pelvisPos[1] + dyOffset * (1 - clamp(liftFrac, 0, 1));
    pose.hips.dz = transfer.pelvisPos[2];
    pose.spine.pitch = transfer.trunkPitch;
    pose.spineDistribution = transfer.spine;
    pose.head.pitch = -0.35 * transfer.trunkPitch;

    const handW = direction === 'sit' ? 1 - glide(0.14, 0.78, k) : glide(0.22, 0.94, k);
    for (let i = 0; i < 2; i++) {
      const side = i ? 1 : -1;
      const stand = rootPoint(r, side * 0.202 * figure.build * d.scale, standY - 0.256 * d.scale, ff + 0.048 * d.scale);
      pose.hands[i].pos = pose.hands[i].pos.map((v, q) => lerp(v, stand[q], handW));
      pose.hands[i].shape = blendHandShape(HAND_PRESETS.rest_flat, HAND_PRESETS.relaxed, handW);
      pose.hands[i].swivel = lerp(seated.hands[i].swivel, figure.standingSwivel ?? -0.72, handW);
      pose.hands[i].roll = lerp(0, -1.32, handW);
    }
    if (fit) {
      const w = 1 - clamp((pose.hips.dy - seatYExact) / Math.max(1e-6, standY - seatYExact), 0, 1);
      overFit(figure, ctx, fit, pose, _smooth5(w), 1 - handW);
    }
    pose.sitStandState = transfer;
    pose.garmentLag = sitStandClothSwing(figure, r, direction, k, kinOpts, d, dyOffset, rawSeatY, standY);
    return pose;
  }

  // One-piece dressed figure: preserve exact dressed lap & standing endpoints and plan a smooth,
  // cached arm-clearance envelope against the measured body outline so elbows and hands never cut
  // through thighs or coat during sitting down or rising.
  const sn = Math.sin(r.yaw);
  const cs = Math.cos(r.yaw);
  const standing = figure.restPose({ x: r.x + ff * sn, y: r.y, z: r.z + ff * cs, yaw: r.yaw });
  const lapHands = [!fit || fit.on[0]?.kind !== 'arm', !fit || fit.on[1]?.kind !== 'arm'];

  const seat0 = clonePose(seated);
  overFit(figure, ctx, fit, seat0, 1, 1);
  const placesLen = ref?.piece?.userData?.anchors?.places?.length
    ?? ref?.piece?.parent?.userData?.anchors?.places?.length ?? 1;
  if ((lapHands[0] || lapHands[1]) && placesLen <= 1) {
    const outS = bodyOutlineOf(figure);
    if (!outS._seat0Clear) outS._seat0Clear = new Map();
    const s0Key = [seatHeightLocal.toFixed(4), ff.toFixed(4), fit ? fit.z.toFixed(4) : 'nf', lapHands[0] ? 1 : 0, lapHands[1] ? 1 : 0].join('|');
    let cachedS0 = outS._seat0Clear.get(s0Key);
    if (!cachedS0) {
      const savedS = figure.pose ? clonePose(figure.pose) : null;
      const clearHands = [];
      if (lapHands[0]) clearHands.push(0);
      if (lapHands[1]) clearHands.push(1);
      // Keep overFit's lap anchor and lift onto the dressed lap cloth top via `rayDownLap`, then
      // resolve any residual coat/thigh overlap by moving up/forward along the thigh (never backward
      // into the trunk), capped in world metres so poseSitAndSettle seams stay continuous with
      // uprightFit (<= 35 mm). Multi-sitter benches (placesLen > 1) keep overFit's exact lane hands.
      const pos0 = [seat0.hands[0].pos.slice(), seat0.hands[1].pos.slice()];
      const sw0 = [seat0.hands[0].swivel || 0, seat0.hands[1].swivel || 0];
      const lapHit = { y: 0, nx: 0, ny: 1, nz: 0 };
      restClothes(figure, () => {
        figure.applyPose(seat0);
        outS.update(null, { unpressed: true });
        for (const i of clearHands) {
          const p = seat0.hands[i].pos;
          if (outS.rayDownLap(p[0], p[1] + 0.16 * d.scale, p[2], lapHit)) {
            const minY = lapHit.y + 0.028 * d.scale;
            if (p[1] < minY) p[1] = minY;
          }
        }
        if (savedS) { figure.applyPose(savedS); figure.root.updateMatrixWorld(true); }
      });
      clearArms(figure, seat0, {
        hands: clearHands, outline: outS, gap: 0.002 * d.scale, rounds: 10,
        swivelWeight: isRelaxedArm(figure) ? 3.0 : 0.08,
        posWeights: [0.32, 0.12, 0.18],
        maxAbduction: 44, includeHand: true,
      });
      const maxShift = 0.025;
      const maxSw = isRelaxedArm(figure) ? 0.012 : 0.18;
      const clampSeatHand = (i) => {
        const p = seat0.hands[i].pos;
        const dx = p[0] - pos0[i][0], dy = p[1] - pos0[i][1], dz = p[2] - pos0[i][2];
        let dlx = dx * cs - dz * sn;
        let dlz = dx * sn + dz * cs;
        if (dlz < 0) dlz = 0;
        let ndx = dlx * cs + dlz * sn;
        let ndy = Math.max(0, dy);
        let ndz = -dlx * sn + dlz * cs;
        const len = Math.hypot(ndx, ndy, ndz);
        if (len > maxShift) {
          const kCap = maxShift / len;
          ndx *= kCap; ndy *= kCap; ndz *= kCap;
        }
        p[0] = pos0[i][0] + ndx;
        p[1] = pos0[i][1] + ndy;
        p[2] = pos0[i][2] + ndz;
        seat0.hands[i].swivel = clamp(seat0.hands[i].swivel || 0, sw0[i] - maxSw, sw0[i] + maxSw);
      };
      for (const i of clearHands) clampSeatHand(i);
      // If clamping backward drift left residual hand-in-coat contact, slide forward along the thigh
      // (+z_local) and slightly up (+y) within the seam budget.
      for (let pass = 0; pass < 4; pass++) {
        let moved = false;
        restClothes(figure, () => {
          figure.applyPose(seat0);
          outS.update(null, { unpressed: true });
          for (const i of clearHands) {
            const dep = armDepth(figure, i, outS, { includeHand: true });
            if (dep.depth > 0.0005 * d.scale) {
              const p = seat0.hands[i].pos;
              const stepF = Math.min(0.008 * d.scale, dep.depth + 0.002 * d.scale);
              const stepU = Math.min(0.004 * d.scale, dep.depth * 0.5);
              p[0] += stepF * sn;
              p[1] += stepU;
              p[2] += stepF * cs;
              clampSeatHand(i);
              moved = true;
            }
          }
          if (savedS) { figure.applyPose(savedS); figure.root.updateMatrixWorld(true); }
        });
        if (!moved) break;
      }
      if (savedS) { figure.applyPose(savedS); figure.root.updateMatrixWorld(true); }
      cachedS0 = [0, 1].map((i) => {
        const dx = seat0.hands[i].pos[0] - pos0[i][0];
        const dy = seat0.hands[i].pos[1] - pos0[i][1];
        const dz = seat0.hands[i].pos[2] - pos0[i][2];
        return { dlx: dx * cs - dz * sn, dy, dlz: dx * sn + dz * cs, dsw: (seat0.hands[i].swivel || 0) - sw0[i] };
      });
      if (outS._seat0Clear.size > 24) outS._seat0Clear.clear();
      outS._seat0Clear.set(s0Key, cachedS0);
    } else {
      for (let i = 0; i < 2; i++) {
        const c = cachedS0[i];
        seat0.hands[i].pos[0] += c.dlx * cs + c.dlz * sn;
        seat0.hands[i].pos[1] += c.dy;
        seat0.hands[i].pos[2] += -c.dlx * sn + c.dlz * cs;
        seat0.hands[i].swivel = (seat0.hands[i].swivel || 0) + c.dsw;
      }
    }
  }

  const evalRaw = (uVal) => {
    const tr = direction === 'sit' ? evalStandToSit(uVal, d.scale, kinOpts) : evalSitToStand(uVal, d.scale, kinOpts);
    const p = clonePose(seated);
    const liftFrac = clamp((tr.pelvisPos[1] - rawSeatY) / Math.max(1e-6, standY - rawSeatY), -0.05, 1.05);
    p.hips.dy = tr.pelvisPos[1] + dyOffset * (1 - clamp(liftFrac, 0, 1));
    p.hips.dz = tr.pelvisPos[2];
    p.spine.pitch = tr.trunkPitch;
    p.spineDistribution = tr.spine;
    p.head.pitch = -0.35 * tr.trunkPitch;

    const hw = direction === 'sit' ? 1 - glide(0.14, 0.78, uVal) : glide(0.16, 0.96, uVal);
    const sweep = Math.sin(pi * hw) ** 2;
    for (let i = 0; i < 2; i++) {
      if (lapHands[i]) continue;
      const aH = seated.hands[i];
      const bH = standing.hands[i];
      p.hands[i] = {
        ...p.hands[i],
        pos: aH.pos.map((v, q) => lerp(v, bH.pos[q], hw)),
        swivel: lerp(aH.swivel ?? 0, bH.swivel ?? 0, hw),
        roll: lerp(aH.roll || 0, bH.roll || 0, hw),
        shape: blendHandShape(aH.shape, bH.shape, hw),
      };
    }
    if (fit) {
      const w = 1 - clamp((p.hips.dy - seatYExact) / Math.max(1e-6, standY - seatYExact), 0, 1);
      overFit(figure, ctx, fit, p, _smooth5(w), 1 - hw);
      if (uVal > 0 && uVal < 1 && direction !== 'sit') {
        const s2 = Math.sin(pi * uVal) ** 2;
        p.hips.dy += 0.005 * d.scale * s2;
        p.hips.dz += 0.025 * d.scale * s2;
      }
    }
    for (let i = 0; i < 2; i++) {
      if (!lapHands[i]) continue;
      const side = i ? 1 : -1;
      const aH = seat0.hands[i];
      const bH = standing.hands[i];
      const outX = side * (direction === 'sit' ? 0.016 : 0.036) * figure.build * d.scale * sweep;
      const upY = (direction === 'sit' ? 0 : 0.022) * d.scale * sweep;
      const fwdZ = (direction === 'sit' ? 0.006 : 0.012) * d.scale * sweep;
      p.hands[i] = {
        ...p.hands[i],
        pos: [
          lerp(aH.pos[0], bH.pos[0], hw) + outX * cs + fwdZ * sn,
          lerp(aH.pos[1], bH.pos[1], hw) + upY,
          lerp(aH.pos[2], bH.pos[2], hw) - outX * sn + fwdZ * cs,
        ],
        quat: aH.quat && (1 - hw) > 1e-4 ? aH.quat.slice() : null,
        hold: aH.quat ? (1 - hw) : 0,
        swivel: lerp(aH.swivel ?? 0, bH.swivel ?? 0, hw),
        roll: lerp(aH.roll || 0, bH.roll || 0, hw),
        shape: blendHandShape(aH.shape, bH.shape, hw),
      };
    }
    p.sitStandState = tr;
    return p;
  };

  const out = bodyOutlineOf(figure);
  if (!out._sitStandClear) out._sitStandClear = new Map();
  const clearKey = [
    direction, seatHeightLocal.toFixed(4), ff.toFixed(4),
    peakTrunkLean == null ? 'd' : peakTrunkLean.toFixed(3),
    fit ? `${fit.z.toFixed(4)}:${lapHands[0] ? 1 : 0}${lapHands[1] ? 1 : 0}` : 'nf',
  ].join('|');

  let plan = out._sitStandClear.get(clearKey);
  if (!plan) {
    const N = 13;
    const sw = [new Float64Array(N), new Float64Array(N)];
    const ox = [new Float64Array(N), new Float64Array(N)];
    const oy = [new Float64Array(N), new Float64Array(N)];
    const oz = [new Float64Array(N), new Float64Array(N)];
    const saved = figure.pose ? clonePose(figure.pose) : null;
    restClothes(figure, () => {
      for (let j = 1; j < N - 1; j++) {
        const uJ = j / (N - 1);
        const p = evalRaw(uJ);
        const hwJ = direction === 'sit' ? 1 - glide(0.14, 0.78, uJ) : glide(0.16, 0.96, uJ);
        const p0 = [p.hands[0].pos.slice(), p.hands[1].pos.slice()];
        const sw0 = [p.hands[0].swivel || 0, p.hands[1].swivel || 0];
        const gapSit = direction === 'sit'
          ? (isRelaxedArm(figure) ? 0.0065 : 0.009) * (1 - glide(0.74, 0.94, uJ))
          : ((isRelaxedArm(figure) ? 0.0055 : 0.0085) + 0.0025 * Math.sin(pi * hwJ));
        clearArms(figure, p, {
          hands: [0, 1], hold: [!lapHands[0], !lapHands[1]], outline: out,
          gap: gapSit * d.scale, rounds: 10,
          swivelWeight: 0.028, posWeights: [0.22, 0.50, 0.30], maxAbduction: 44, includeHand: true,
        });
        for (let i = 0; i < 2; i++) {
          const side = i ? 1 : -1;
          const dx = p.hands[i].pos[0] - p0[i][0];
          const dy = p.hands[i].pos[1] - p0[i][1];
          const dz = p.hands[i].pos[2] - p0[i][2];
          sw[i][j] = (p.hands[i].swivel || 0) - sw0[i];
          ox[i][j] = side * (dx * cs - dz * sn);
          oy[i][j] = dy;
          oz[i][j] = dx * sn + dz * cs;
        }
      }
      if (saved) {
        figure.applyPose(saved);
        figure.root.updateMatrixWorld(true);
      }
    });
    // Smooth clearance channels so arm trajectories remain gentle (no spikes or sign flips).
    const smoothChannel = (arr, keepEnvelope) => {
      const tmp = Float64Array.from(arr);
      for (let pass = 0; pass < 5; pass++) {
        for (let j = 1; j < N - 1; j++) {
          const avg = 0.25 * tmp[j - 1] + 0.5 * tmp[j] + 0.25 * tmp[j + 1];
          tmp[j] = keepEnvelope ? Math.max(avg, arr[j]) : avg;
        }
      }
      arr.set(tmp);
    };
    for (let i = 0; i < 2; i++) {
      smoothChannel(sw[i], false);
      smoothChannel(ox[i], true);
      smoothChannel(oy[i], false);
      smoothChannel(oz[i], false);
    }
    plan = { sw, ox, oy, oz };
    if (out._sitStandClear.size > 24) out._sitStandClear.clear();
    out._sitStandClear.set(clearKey, plan);
  }

  const pose = evalRaw(k);
  if (k > 0 && k < 1) {
    for (let i = 0; i < 2; i++) {
      const side = i ? 1 : -1;
      const dSw = sampleSmoothCurve(plan.sw[i], k);
      const dOut = sampleSmoothCurve(plan.ox[i], k);
      const dUp = sampleSmoothCurve(plan.oy[i], k);
      const dFwd = sampleSmoothCurve(plan.oz[i], k);
      pose.hands[i].swivel = (pose.hands[i].swivel || 0) + dSw;
      pose.hands[i].pos[0] += side * dOut * cs + dFwd * sn;
      pose.hands[i].pos[1] += dUp;
      pose.hands[i].pos[2] += -side * dOut * sn + dFwd * cs;
    }
  }
  pose.garmentLag = sitStandClothSwing(figure, r, direction, k, kinOpts, d, dyOffset, rawSeatY, standY);
  return pose;
}

/**
 * A chair transfer whose standing endpoint is a walk-ready root at the feet.
 * Both feet keep the same stance from the seated pause to the first step.
 * During descent, the pelvis travels back before the torso settles over the seat.
 */
export function poseChairTransfer(figure, { seat, u, direction = 'stand', footForward = .265 * figure.scale }) {
  if (direction !== 'stand' && direction !== 'sit') throw new RangeError('Expected stand or sit');
  const start = { x: seat.x, y: seat.floorY ?? 0, z: seat.z, yaw: seat.yaw };
  const [x, y, z] = rootPoint(start, 0, 0, footForward);
  const stand = figure.restPose({ x, y, z, yaw: start.yaw });
  const seated = figure.restPose(start, { posture: 'seated', seatHeight: seat.y - y, footForward });
  const rising = direction === 'stand';
  const phase = clamp(u);
  const advance = rising ? glide(.09, .83, phase) : 1 - glide(.12, .78, phase);
  const height = rising ? glide(.28, .90, phase) : 1 - glide(.16, .79, phase);
  const lean = rising
    ? glide(0, .39, phase) * (1 - glide(.38, 1, phase))
    : glide(0, .53, phase) * (1 - glide(.65, 1, phase));
  const pose = blendPose(seated, stand, height);
  pose.root.x = lerp(start.x, x, advance);
  pose.root.z = lerp(start.z, z, advance);
  pose.spine.pitch = (rising ? .52 : .43) * lean;
  pose.head.pitch = -.33 * pose.spine.pitch;
  pose.feet = stand.feet;
  for (const hand of pose.hands) {
    hand.pos[1] += .055 * figure.scale * lean;
    hand.pos[0] += .085 * figure.scale * lean * Math.sin(start.yaw);
    hand.pos[2] += .085 * figure.scale * lean * Math.cos(start.yaw);
  }
  const transferDur = 1.65;
  const snT = Math.sin(start.yaw);
  const csT = Math.cos(start.yaw);
  const hipSeatY = seated.hips.dy;
  const hipStandY = stand.hips.dy;
  pose.garmentLag = clothSwingForFigure(figure, (tauSec, scratch) => {
    const ph = clamp(tauSec / transferDur, 0, 1);
    const adv = rising ? glide(.09, .83, ph) : 1 - glide(.12, .78, ph);
    const hgt = rising ? glide(.28, .90, ph) : 1 - glide(.16, .79, ph);
    const ln = rising
      ? glide(0, .39, ph) * (1 - glide(.38, 1, ph))
      : glide(0, .53, ph) * (1 - glide(.65, 1, ph));
    const pitch = (rising ? .52 : .43) * ln;
    const chestZ = 0.22 * figure.scale * Math.sin(pitch);
    const px = lerp(start.x, x, adv) + chestZ * snT;
    const py = y + lerp(hipSeatY, hipStandY, hgt) - 0.22 * figure.scale * (1 - Math.cos(pitch));
    const pz = lerp(start.z, z, adv) + chestZ * csT;
    const o = scratch || { x: 0, y: 0, z: 0, yaw: 0 };
    o.x = px; o.y = py; o.z = pz; o.yaw = start.yaw;
    if (o.pos) { o.pos[0] = px; o.pos[1] = py; o.pos[2] = pz; }
    return o;
  }, phase * transferDur, { dt: 1 / 60 });
  return pose;
}

/**
 * Turn in place with alternating planted steps, a head lead and lateral loading.
 * Supply linear progress. The turn uses an eased cruise while the feet follow
 * individual arcs, so small finishing steps do not accelerate at mid-turn.
 */
export function poseStepTurn(figure, { root, endYaw, steps, u }) {
  if (!Number.isInteger(steps) || steps < 2) throw new RangeError('A turn needs at least two steps');
  const delta = wrapAngle(endYaw - root.yaw);
  const phase = clamp(u);
  const yaw = root.yaw + delta * evalCosCruise(phase, .22);
  const pose = figure.restPose({ ...root, yaw });
  const first = delta > 0 ? 1 : 0;
  const support = Math.sin(Math.PI * phase);
  const weight = (first ? -1 : 1) * Math.sin(Math.PI * phase * steps);
  pose.hips.dx = .036 * figure.scale * weight * support;
  pose.hips.dy -= .024 * figure.scale * support;
  pose.spine.roll = -.028 * weight * support;
  pose.spine.yaw = delta * (evalCosCruise(phase * 1.12, .22) - evalCosCruise(phase, .22));
  pose.head.yaw = delta * (evalCosCruise(phase * 1.24, .22) - evalCosCruise(phase * 1.12, .22));
  for (let i = 0; i < 2; i++) {
    const side = i ? 1 : -1;
    const foot = pose.feet[i];
    let heading = root.yaw;
    let lift = 0;
    for (let j = i === first ? 0 : 1; j < steps; j += 2) {
      const step = glide(j + .065, j + .935, phase * steps);
      const target = j >= steps - 2 ? 1 : (j + 1.45) / steps;
      heading = lerp(heading, root.yaw + delta * target, step);
      lift += Math.sin(Math.PI * step);
    }
    const offset = side * figure.dims.stance;
    foot.pos[0] = root.x + offset * Math.cos(heading);
    foot.pos[1] = (root.y ?? 0) + .026 * figure.scale * lift;
    foot.pos[2] = root.z - offset * Math.sin(heading);
    foot.yaw = heading + side * .09;
    foot.planted = lift < 1e-8;
  }
  const turnDur = Math.max(1.0, steps * 0.55);
  const hipBaseY = figure.dims.hipRest;
  pose.garmentLag = clothSwingForFigure(figure, (tauSec, scratch) => {
    const ph = clamp(tauSec / turnDur, 0, 1);
    const yw = root.yaw + delta * evalCosCruise(ph, .22);
    const sup = Math.sin(Math.PI * ph);
    const wt = (first ? -1 : 1) * Math.sin(Math.PI * ph * steps);
    const dx = .036 * figure.scale * wt * sup;
    const dy = hipBaseY - .024 * figure.scale * sup;
    const cs = Math.cos(yw);
    const sn = Math.sin(yw);
    const o = scratch || { x: 0, y: 0, z: 0, yaw: 0 };
    o.x = root.x + dx * cs;
    o.y = (root.y ?? 0) + dy;
    o.z = root.z - dx * sn;
    o.yaw = yw;
    if (o.pos) { o.pos[0] = o.x; o.pos[1] = o.y; o.pos[2] = o.z; }
    return o;
  }, phase * turnDur, { dt: 1 / 60 });
  return pose;
}

export function applySitStand(figure, opts) {
  return figure.applyPose(poseSitStand(figure, opts));
}

export function poseStandToSit(figure, opts) {
  return poseSitStand(figure, { ...opts, direction: 'sit' });
}

export function applyStandToSit(figure, opts) {
  return figure.applyPose(poseStandToSit(figure, opts));
}

// ── Desk Work with Grounded Wrist-Lock Respiration (`evalBreathCycle`) ──────

/**
 * Seated writing with grounded wrist-lock respiration: thoracic breathing expands the chest
 * via `evalBreathCycle(..., { wristLock: true })` while both hands stay locked on the folio/pen
 * and elbows clear `deskTopY`.
 */
export function poseDeskWrite(figure, { seat, folio, pen, deskTopY, inkU = 0, hand = 0, t = null }) {
  const d = figure.dims;
  const stage = figure.root.parent;
  const pose = poseSitStand(figure, { seat, u: 0 });
  const lines = folio.userData.info.lines;
  const pageTop = folio.userData.info.pageTop;
  const total = clamp(inkU, 0, lines.length - 1e-6);
  const i = Math.floor(total);
  const frac = total - i;
  const line = lines[i];
  const next = lines[Math.min(lines.length - 1, i + 1)];
  const writing = clamp(frac / 0.88);
  const back = clamp((frac - 0.88) / 0.12);
  const sweep = glide(0, 1, back);

  const along = writing * line.length;
  const nibLocal = V(
    lerp(line.x0 + along + 0.0009 * Math.sin(along * 760), next.x0, sweep),
    pageTop + 0.0005 + 0.009 * Math.sin(pi * sweep),
    lerp(line.z + 0.0016 * Math.sin(along * 540 + i), next.z, sweep),
  );
  folio.userData.api.setInk(i + writing);
  folio.updateWorldMatrix(true, false);
  const nib = folio.localToWorld(nibLocal);
  if (stage) stage.worldToLocal(nib);

  const side = hand ? 1 : -1;
  const shoulder = rootPoint(pose.root, side * d.shoulderX, pose.hips.dy + 0.46 * d.scale, 0);
  const lean = V(shoulder[0] - nib.x, 0, shoulder[2] - nib.z).normalize();
  // The tripod rests the shaft in the thumb web, inward from the forearm.
  if (figure.arms[hand].rig.articulated) lean.applyAxisAngle(_upAxis, side * 0.6);
  const axis = V(0, 0.66, 0).addScaledVector(lean, 0.62).normalize();
  const quat = new T.Quaternion().setFromUnitVectors(V(1, 0, 0), axis);
  const info = pen.userData.info;
  const nibRoot = V(-info.length / 2, info.axisHeight ?? 0.0061, 0);
  const penPos = V().copy(nib).sub(nibRoot.applyQuaternion(quat));
  setStageTransform(pen, stage, penPos, quat);
  setHeld(pen, true);

  const grip = nib.clone().addScaledVector(axis, info.gripAlong);
  const floor = deskTopY + pageTop + 0.055 * d.scale;
  pose.hands[hand] = {
    pos: grip.toArray(),
    quat: null,
    hold: 0,
    swivel: -0.55,
    roll: 0.35,
    floor,
    shape: HAND_PRESETS.writing_pinch,
  };
  if (pen?.userData?.anchors?.grip) {
    const marker = pen.userData.anchors.grip, frame = gripFrame(pen, marker);
    const fitted = fittedContact(figure, hand, frame);
    if (fitted && figure.arms[hand].rig.articulated) {
      // Roll the pads around the barrel until the wrist is on the little-finger
      // side of the shaft. Projecting toward the shoulder can put it below the nib.
      const q = new T.Quaternion().fromArray(fitted.quat);
      const ray = V(...fitted.shape.contact);
      if (hand) ray.x *= -1;
      ray.applyQuaternion(q).projectOnPlane(axis).normalize();
      const reach = V().crossVectors(lean, _upAxis).multiplyScalar(-side);
      const roll = Math.atan2(V().crossVectors(ray, reach).dot(axis), ray.dot(reach));
      fitted.quat = q.premultiply(new T.Quaternion().setFromAxisAngle(axis, roll)).toArray();
      Object.assign(pose.hands[hand], fitted);
    }
    setPoseGrip(pose, hand, bindContact(pen, hand, marker, frame));
  }
  const other = 1 - hand;
  const rest = folio.localToWorld(V(hand === 0 ? -0.105 : 0.2, pageTop + 0.002, 0.075));
  if (stage) stage.worldToLocal(rest);
  pose.hands[other] = {
    pos: [rest.x, rest.y, rest.z],
    quat: null,
    hold: 0,
    swivel: -0.55,
    roll: 0,
    floor,
    shape: HAND_PRESETS.rest_flat,
  };
  pose.spine.pitch = 0.1;

  // Grounded wrist-lock breathing: thorax expands while wrist targets remain strictly unmoved.
  if (t != null) {
    const bc = evalBreathCycle(t, { rateHz: 0.19, wristLock: true, scale: d.scale });
    pose.chestLift += bc.chestExpansion;
    pose.spine.pitch += bc.thoracicPitch * 0.5;
    pose.wristLocked = bc.wristLocked;
  }
  return pose;
}

export function applyDeskWrite(figure, opts) {
  return figure.applyPose(poseDeskWrite(figure, opts));
}

/**
 * Seated or standing typing with grounded wrist-lock respiration (`evalBreathCycle`).
 */
export function poseTypeHover(figure, { seat = null, base = null, typewriter, deskTopY, t, rate = 4.6 }) {
  const d = figure.dims;
  const stage = figure.root.parent;
  const pose = base ? clonePose(base) : poseSitStand(figure, { seat, u: 0 });
  const A = typewriter.userData.anchors;
  const phase = t * rate;
  const k = Math.floor(phase);
  const frac = phase - k;
  const offset = (q, i) => (hash01(`key${i}`, q) - 0.5) * 0.09;
  const cyc = ((phase / 46) % 1 + 1) % 1;
  const ret = 0.035; // ~0.35 s smooth carriage return at 4.6 keys/s
  typewriter.userData.api.setCarriage(cyc < 1 - ret ? cyc / (1 - ret) : 1 - glide(1 - ret, 1, cyc));

  const bc = evalBreathCycle(t, { rateHz: 0.21, wristLock: true, scale: d.scale });
  pose.chestLift += bc.chestExpansion;
  pose.spine.pitch = (pose.spine.pitch || 0) + 0.07 + bc.thoracicPitch * 0.35;
  pose.wristLocked = bc.wristLocked; // Guarantee: wristOffsetY === 0

  for (let i = 0; i < 2; i++) {
    const home = stagePointOf(stage, i ? A.homeL : A.homeR);
    const active = (idx) => (hash01('hand', idx) > 0.5) === Boolean(i);
    const dip = active(k) ? Math.sin(pi * frac) ** 2 : 0;
    const lateral = lerp(offset(k - 1, i), offset(k, i), glide(0, 1, frac));
    const row = lerp(hash01(`row${i}`, k - 1), hash01(`row${i}`, k), glide(0, 1, frac)) - 0.5;
    const side = V(1, 0, 0).applyQuaternion(figure.stageQuat(typewriter));
    const fore = V(0, 0, 1).applyQuaternion(figure.stageQuat(typewriter));
    home.addScaledVector(side, lateral).addScaledVector(fore, row * 0.05);
    pose.hands[i] = {
      pos: [home.x, home.y + 0.012 * d.scale - 0.009 * dip + bc.wristOffsetY, home.z],
      quat: null,
      hold: 0,
      swivel: -0.55,
      roll: 0,
      floor: deskTopY + 0.034 * d.scale,
      shape: HAND_PRESETS.type_hover,
    };
  }
  return pose;
}

export function applyTypeHover(figure, opts) {
  return figure.applyPose(poseTypeHover(figure, opts));
}

// ── Reach, Grasp, Coupled-Pendulum Carry, Handoff & Tabletop Settle ─────────

/**
 * Bring an elbow floor in from far below, so clearance builds during the reach instead of
 * lifting a hanging elbow on its first frame.
 */
function fadeFloor(from, to, u, scale) {
  if (to == null) return from;
  const w = glide(0, 1, u);
  if (w >= 1) return to;
  if (from != null) return lerp(from, to, w);
  return w > 1e-9 ? to - 0.25 * scale * (1 / w - 1) : null;
}

/**
 * Curved via-point minimum-jerk reach with Jeannerod prehension aperture & early forearm
 * pronation powered by `evalCurvedReach`. `u = 0` leaves `base` untouched; `u = 1` lands
 * identically on the target grip.
 */
export function poseReachAndGrasp(
  figure,
  base,
  {
    hand,
    target,
    u,
    shape = 'handle_grip',
    lift = 0.05,
    bow = 0.028,
    floor = null,
    duration = 0.65,
    objectWidth = null,
    prop = null,
    obj = null,
    anchor = null,
    offset = null,
    localPoint = null,
  },
) {
  const pose = clonePose(base);
  const uc = clamp(u, 0, 1);
  if (uc <= 0) return pose;

  const from = base.hands[hand];
  const gripAnchor = anchor || (target?.isObject3D || target?.node ? target : null);
  const gripObj = obj || prop || resolvePropOwner(gripAnchor?.node || gripAnchor);
  const frame = !localPoint && !offset ? gripFrame(gripObj, gripAnchor) : null;
  const contact = typeof shape === 'string' && (target.node || figure.arms[hand].rig.articulated)
    ? fittedContact(figure, hand, frame) : null;
  const to = target.node ? contact?.pos || figure.root.parent.worldToLocal(target.node.localToWorld(V(...target.origin))).toArray() :
    target.isObject3D ? figure.stagePoint(target).toArray() : target;
  let grip = contact?.shape || resolveHandShape(gripAnchor?.userData?.handPose && shape === 'handle_grip' ? gripAnchor.userData.handPose : shape);
  if (!frame && shape === 'handle_grip' && objectWidth > 0) {
    const fits = handFits(figure);
    if (fits.diameter !== objectWidth) {
      fits.wrap = fitWrapGrasp(objectWidth / 2, { figure }).shape;
      fits.diameter = objectWidth;
    }
    grip = fits.wrap;
  }
  const reach = evalCurvedReach(from.pos, to, uc, {
    scale: figure.dims.scale,
    side: hand ? 'left' : 'right',
    arcLift: lift,
    arcBow: bow,
    duration,
    objectWidth: objectWidth ?? (frame ? 2 * frame.radius : 0.075),
    pronationStart: from.roll || 0,
    pronationTarget: from.roll || 0,
  });

  // Jeannerod peak grip aperture opens fingers smoothly around 68% MT before closing flush onto grip.
  const openPeak = clamp((reach.gripApertureRatio - 1.0) / 0.25, 0, 1);
  const closeW = glide(0.62, 1, uc);
  const handShape =
    uc >= 1
      ? grip
      : reachHandShape(from.shape, grip, { openW: Math.max(openPeak, glide(0, 0.55, uc) * (1 - closeW)) * 0.9, closeW, u: uc, seconds: duration });

  pose.hands[hand] = {
    ...from,
    pos: reach.position.slice(),
    floor: fadeFloor(from.floor, floor, uc, figure.dims.scale),
    // The relaxed rig measures swivel from a transported hanging elbow.
    swivel: lerp(from.swivel ?? -0.58, contact && isRelaxedArm(figure) ? 0.12 : -0.56, reach.transportProgress),
    shape: handShape,
  };
  turnIntoGrip(pose.hands[hand], contact, glide(0.14, 0.92, uc));
  if (uc >= GRIP_ENGAGE_THRESHOLD && (gripAnchor || gripObj)) {
    const binding = bindContact(gripObj || gripAnchor, hand, gripAnchor || gripObj, frame);
    if (!contact || uc < 1) binding.contactFrame = null;
    if (offset) binding.offset = Array.isArray(offset) ? offset.slice() : offset;
    if (localPoint) binding.localPoint = Array.isArray(localPoint) ? localPoint.slice() : localPoint;
    setPoseGrip(pose, hand, binding);
  } else {
    clearPoseGrip(pose, hand);
  }
  return pose;
}

export function applyReachAndGrasp(figure, base, opts) {
  return figure.applyPose(poseReachAndGrasp(figure, base, opts));
}

/**
 * Contact handoff of a carried prop between two figures with Flash & Hogan curved reach arcs
 * AND Duhamel acceleration-coupled pendulum swing (`evalCoupledPendulum`) so lanterns or
 * hanging objects swing naturally under the hand and settle smoothly without grip slip.
 */
export function planContactHandoff({
  giver,
  receiver,
  giverHand = 0,
  receiverHand = 0,
  prop,
  grip,
  meet,
  offset = [0.04, 0, 0],
  giverCarry,
  receiverCarry,
  frames,
  fps = 60,
  pendulum = true,
  pendulumLength = null,
  pendulumDamping = 0.28,
}) {
  if (frames.release - frames.contact < 4) {
    throw new Error('planContactHandoff: the shared window needs at least 4 frames');
  }
  const stage = giver.root.parent;
  const pLen = pendulumLength ?? prop.userData.info?.pendulumLength ?? 0.26;
  const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
  const mix = (a, b, w) => [lerp(a[0], b[0], w), lerp(a[1], b[1], w), lerp(a[2], b[2], w)];

  function evaluate(frame) {
    const toMeet = glide(frames.reach, frames.contact, frame);
    const away = glide(frames.release, frames.retreat, frame);
    const giverTarget = mix(giverCarry(frame), meet, toMeet);
    const propGrip = mix(giverTarget, add(receiverCarry(frame), offset, -1), away);
    const phase = frame < frames.contact ? 'approach' : frame <= frames.release ? 'shared' : 'received';
    return { phase, propGrip, giverTarget, receiverTarget: add(propGrip, offset), toMeet, away };
  }

  const gripAtTime = (tSec) => evaluate(tSec * fps).propGrip;

  function apply(frame, giverBase, receiverBase, { yaw = 0 } = {}) {
    const e = evaluate(frame);
    const gPose = clonePose(giverBase);
    const rPose = clonePose(receiverBase);
    const gh = gPose.hands[giverHand];
    const rh = rPose.hands[receiverHand];
    const section = gripFrame(prop, grip);
    const giverFit = fittedContact(giver, giverHand, section);
    const receiverFit = fittedContact(receiver, receiverHand, section);

    // Giver holds through release, opens, and retreats via single-eased Flash & Hogan curved path.
    const retreatSpan = Math.max(1, frames.retreat - frames.release);
    const retreatStart = frames.release + 0.12 * retreatSpan;
    const retreatLin = clamp((frame - retreatStart) / Math.max(1, frames.retreat - retreatStart), 0, 1);
    const giverArc = evalCurvedReach(e.giverTarget, gh.pos, retreatLin, {
      scale: giver.dims.scale,
      side: giverHand ? 'left' : 'right',
      arcLift: 0.025,
      arcBow: 0.015,
    });
    gPose.hands[giverHand] = {
      ...gh,
      pos: retreatLin <= 0 ? e.giverTarget : giverArc.position.slice(),
      swivel: -0.58,
      shape: reachHandShape(giverFit?.shape || HAND_PRESETS.handle_grip, gh.shape, {
        openW: glide(0, 0.4, e.away), closeW: glide(0.45, 1, e.away), peak: 0.4,
        u: clamp((frame - frames.release) / retreatSpan), seconds: retreatSpan / fps,
      }),
    };

    // Receiver reaches with single-eased Flash & Hogan curved arc and Jeannerod aperture closing onto contact.
    const reachLin = clamp((frame - frames.reach) / Math.max(1, frames.contact - frames.reach), 0, 1);
    // Reach for the meeting point, not for the prop while it is still at the giver's side.
    const recvArc = evalCurvedReach(rh.pos, add(meet, offset), reachLin, {
      scale: receiver.dims.scale,
      side: receiverHand ? 'left' : 'right',
      arcLift: 0.04,
      arcBow: 0.022,
    });
    rPose.hands[receiverHand] = {
      ...rh,
      pos: reachLin <= 0 ? rh.pos : reachLin >= 1 ? e.receiverTarget : recvArc.position.slice(),
      swivel: -0.58,
      shape: reachHandShape(rh.shape, receiverFit?.shape || HAND_PRESETS.handle_grip, {
        openW: 0.9 * glide(0, 0.5, reachLin) * (1 - glide(0.6, 1, reachLin)), closeW: glide(0.6, 1, reachLin),
        u: reachLin, seconds: (frames.contact - frames.reach) / fps,
      }),
    };

    // Automatic grip target propagation whenever giver or receiver engagement weight >= 0.9.
    const giverEngage = e.phase !== 'received' ? 1 : 0;
    const receiverEngage = e.phase !== 'approach' ? 1 : 0;
    if (giverEngage >= GRIP_ENGAGE_THRESHOLD) {
      setPoseGrip(gPose, giverHand, { obj: prop, hand: giverHand, anchor: grip });
    } else {
      clearPoseGrip(gPose, giverHand);
    }
    if (receiverEngage >= GRIP_ENGAGE_THRESHOLD) {
      setPoseGrip(rPose, receiverHand, {
        obj: prop,
        hand: receiverHand,
        anchor: grip,
        offset: Array.isArray(offset) ? offset.slice() : offset,
      });
    } else {
      clearPoseGrip(rPose, receiverHand);
    }

    // Duhamel causal acceleration-coupled pendulum swing driven by hand trajectory.
    let swing = { thetaX: 0, thetaZ: 0 };
    if (pendulum) {
      swing = evalCoupledPendulum(gripAtTime, frame / fps, {
        length: pLen,
        damping: pendulumDamping,
        dtAccel: 1 / fps,
      });
    }

    _qYaw.setFromAxisAngle(_upAxis, yaw);
    if (typeof prop.userData.api?.setSwing === 'function') {
      // Transform world swing angles into prop-local yaw frame so grip stays 0.000 mm pinned.
      const cy = Math.cos(-yaw);
      const sy = Math.sin(-yaw);
      const localRx = swing.thetaX * cy - swing.thetaZ * sy;
      const localRz = swing.thetaX * sy + swing.thetaZ * cy;
      prop.userData.api.setSwing(localRx, localRz);
      alignAnchorTo(prop, grip, stage, e.propGrip, _qYaw);
    } else if (pendulum) {
      _eSwing.set(swing.thetaX, yaw, swing.thetaZ, 'XZY');
      _qSwing.setFromEuler(_eSwing);
      alignAnchorTo(prop, grip, stage, e.propGrip, _qSwing);
    } else {
      alignAnchorTo(prop, grip, stage, e.propGrip, _qYaw);
    }
    setHeld(prop, true);

    // Resolve wrist orientation only after the prop has its pose for this frame.
    turnIntoGrip(gPose.hands[giverHand], fittedContact(giver, giverHand, section), 1 - e.away);
    turnIntoGrip(rPose.hands[receiverHand], fittedContact(receiver, receiverHand, section), glide(0.14, 0.92, reachLin));
    giver.applyPose(gPose);
    receiver.applyPose(rPose);

    const at = stagePointOf(stage, grip);
    const giverError = e.phase === 'received' ? 0 : giver.state.hands[giverHand].grasp.distanceTo(at);
    const receiverError =
      e.phase === 'approach'
        ? 0
        : receiver.state.hands[receiverHand].grasp.distanceTo(at.add(V(offset[0], offset[1], offset[2])));
    return { ...e, swing, giverError, receiverError, giverPose: gPose, receiverPose: rPose };
  }

  return { evaluate, apply, sharedFrames: frames.release - frames.contact + 1, frames };
}

/**
 * Computes a comfortable side-carry stage grip point for one hand of `pose`.
 */
export function carryPoint(figure, pose, hand, { forward = 0.14, out = 0.07, drop = 0.1 } = {}) {
  const d = figure.dims;
  const side = hand ? 1 : -1;
  return rootPoint(
    pose.root,
    side * (d.shoulderX + out * d.scale) + (pose.hips.dx || 0),
    pose.hips.dy - drop * d.scale,
    forward * d.scale + (pose.hips.dz || 0),
  );
}

/**
 * Carries `prop` by `grip` in one hand of `base`, optionally driving coupled pendulum swing
 * when `posFn` and `t` are supplied.
 */
export function poseCarry(
  figure,
  base,
  { hand, prop, grip, point = null, yaw = null, shape = 'handle_grip', posFn = null, t = null, pendulumLength = null, pendulumDamping = 0.28 },
) {
  const pose = clonePose(base);
  const at = point || carryPoint(figure, base, hand);
  const propYaw = yaw ?? base.root.yaw;
  pose.hands[hand] = { ...pose.hands[hand], pos: at, swivel: -0.58, shape: HAND_PRESETS[shape] || shape };

  _qYaw.setFromAxisAngle(_upAxis, propYaw);
  if (posFn && t != null) {
    const swing = evalCoupledPendulum(posFn, t, {
      length: pendulumLength ?? prop.userData.info?.pendulumLength ?? 0.26,
      damping: pendulumDamping,
    });
    if (typeof prop.userData.api?.setSwing === 'function') {
      const cy = Math.cos(-propYaw);
      const sy = Math.sin(-propYaw);
      prop.userData.api.setSwing(swing.thetaX * cy - swing.thetaZ * sy, swing.thetaX * sy + swing.thetaZ * cy);
      alignAnchorTo(prop, grip, figure.root.parent, at, _qYaw);
    } else {
      _eSwing.set(swing.thetaX, propYaw, swing.thetaZ, 'XZY');
      _qSwing.setFromEuler(_eSwing);
      alignAnchorTo(prop, grip, figure.root.parent, at, _qSwing);
    }
  } else {
    alignAnchorTo(prop, grip, figure.root.parent, at, _qYaw);
  }
  setHeld(prop, true);
  const frame = typeof shape === 'string' ? gripFrame(prop, grip) : null;
  const contact = fittedContact(figure, hand, frame);
  if (contact) Object.assign(pose.hands[hand], contact);
  setPoseGrip(pose, hand, bindContact(prop, hand, grip, frame));
  return pose;
}

/**
 * Sets a carried prop smoothly down onto a resting surface using `evalSettleMotion`
 * (velocity-matched approach + non-penetrating rim-pivot micro-settle + lantern bail clink).
 */
export function posePlaceProp(
  figure,
  base,
  { hand, prop, grip, startPos, landPos, surfaceY = null, t, tStart = 0, tLand = 0.8, preset = 'lantern', yaw = 0, floor = null, retract = null },
) {
  const stage = figure.root.parent;
  const settle = evalSettleMotion(t, {
    preset,
    startPos,
    landPos,
    surfaceY: surfaceY ?? landPos[1],
    tStart,
    tLand,
  });
  _eSwing.set(0, yaw, settle.rockAngle, 'YXZ');
  _qSwing.setFromEuler(_eSwing);
  setStageTransform(prop, stage, V(settle.position[0], settle.position[1], settle.position[2]), _qSwing);
  if (typeof prop.userData.api?.setSwing === 'function') prop.userData.api.setSwing(0, 0);
  if (typeof prop.userData.api?.setBail === 'function') prop.userData.api.setBail(settle.bailAngle);

  const released = t >= tLand;
  setHeld(prop, !released);
  const home = base.hands[hand].pos;
  const away = grip.node ? V(...fittedContact(figure, hand, grip).pos) : stagePointOf(stage, grip);
  const retractSeconds = retract ?? planReachDuration(Math.hypot(home[0] - away.x, home[1] - away.y, home[2] - away.z));
  const retractU = released ? clamp((t - tLand) / Math.max(0.1, retractSeconds), 0, 1) : 0;
  const pose = poseReachAndGrasp(figure, base, {
    hand,
    target: grip,
    u: 1 - retractU,
    shape: 'handle_grip',
    lift: 0.03,
    floor,
    prop,
    anchor: grip,
  });
  pose.settle = settle;
  return pose;
}

export function applyPlaceProp(figure, base, opts) {
  return figure.applyPose(posePlaceProp(figure, base, opts));
}

// ── Everyday Tactile Actions: Cup Sip, Conical Page Turn, Lever Pull, Door ──

/** Copy of `pose` with the trunk pitched forward from the hips and half of it returned at the neck. */
function leanTrunk(pose, pitch) {
  const out = clonePose(pose);
  out.spine.pitch += pitch;
  out.head.pitch -= 0.5 * pitch;
  if (out.spineDistribution) {
    out.spineDistribution.lumbar.pitch += 0.42 * pitch;
    out.spineDistribution.thoracic.pitch += 0.58 * pitch;
  }
  return out;
}

/** Trunk pitch that brings a point `distance` from the shoulder inside a bent-arm reach. */
const leanForReach = (figure, distance) =>
  clamp((1.3 * (distance - 0.93 * figure.dims.armReach)) / (0.46 * figure.dims.scale), 0, 0.42);

/** Stage quaternion of a hand whose back faces `out` and whose fingers point along `fingers`. */
function handBasis(out, fingers) {
  const y = out.clone().normalize();
  const z = fingers.clone().addScaledVector(y, -fingers.dot(y)).normalize();
  return new T.Quaternion().setFromRotationMatrix(_m.makeBasis(y.clone().cross(z), y, z));
}

/**
 * Lifts a cup from its saucer to the lips, drinks and returns it to rest.
 *
 * The rim pivots at the lower lip (`pivotRimAtLip`) and tilts toward the face. The hand stays on its
 * own side of the cup: it takes the handle when that faces the hand and the body otherwise, and it
 * keeps the same hold until the cup is back.
 */
export function poseCupSip(figure, base, { hand, cup, home, u, floor = null }) {
  const stage = figure.root.parent;
  const d = figure.dims;
  const side = hand ? 1 : -1;
  // Linear phase: `evalCurvedReach` supplies the only ease of the reach.
  const reach = u < 0.22 ? u / 0.22 : u <= 0.82 ? 1 : (1 - u) / 0.18;
  const carry = glide(0.22, 0.46, u) * (1 - glide(0.62, 0.82, u));
  const sip = glide(0.44, 0.53, u) * (1 - glide(0.56, 0.65, u));

  // Hold, in the drinker's own horizontal frame: 0 rad is the hand side, positive turns forward.
  const upright = new T.Quaternion().setFromAxisAngle(_upAxis, base.root.yaw || 0);
  const turned = upright.clone().invert().multiply(home.quat);
  const handle = cup.userData.anchors.grip.position;
  const info = cup.userData.info || {};
  const ear = V(handle.x, 0, handle.z).applyQuaternion(turned);
  const earAngle = Math.atan2(ear.z, side * ear.x);
  const byHandle = ear.length() > 0.02 && Math.abs(earAngle - 0.3) < 0.9;
  const fit = resolveDrinkHoldFit(figure, 'mug', null, byHandle ? 'handle_loop' : 'wrap_body', hand, cup);
  // Turn the wrapping thumb away from the cheek. When the ear is across
  // the cup, start farther around the wall so it stays clear of the chin.
  const wrap = fit && !byHandle;
  const atMouth = wrap ? 1.74 : 0.75;
  let holdAngle = 0.3;
  if (byHandle) holdAngle = earAngle;
  else if (wrap && Math.abs(earAngle) > 2.6) holdAngle = 0.8 + wrapAngle(earAngle - pi);
  else if (earAngle > 0 && earAngle < 1.75) holdAngle = earAngle - 1.45;
  else if (earAngle < -1.2) holdAngle = earAngle > -1.95 ? Math.min(0.3, earAngle + 1.62) : clamp(earAngle + 3.02, 0.3, 1.05);
  // High enough that the lower edge of the hand clears the saucer.
  const holdY = fit ? fit.gripLocal[1] : byHandle ? handle.y : Math.min(0.85 * (info.rimY ?? 0.064), 0.01 + 0.038 * d.scale);
  const holdR = fit ? fit.handleOffset : byHandle ? ear.length() : (info.bodyRadius ?? 0.038) + 0.003;
  const around = (angle, r = 1) => V(side * r * Math.cos(angle), 0, r * Math.sin(angle));
  const holdPoint = around(holdAngle, holdR).applyQuaternion(turned.clone().invert()).setY(holdY);

  setStageTransform(cup, stage, home.pos, home.quat);
  const gripHome = holdPoint.clone().applyQuaternion(home.quat).add(home.pos);
  // A body grip targets the cup axis. Lean only as far as the wrist needs to reach.
  const wristHome = gripHome.clone();
  if (wrap) {
    const q = upright.clone().multiply(handBasis(_upAxis, around(holdAngle))).multiply(fit.qHandInGrip);
    const [x, y, z] = fit.shape.contact;
    wristHome.addScaledVector(V(-side * x, y, z).applyQuaternion(q), -figure.scale * d.handScale);
  }
  const fetch = leanForReach(figure, evalPoseHeadAndShoulders(figure, base).shoulderStage[hand].distanceTo(wristHome));
  const seated = clonePose(fetch > 0 ? leanTrunk(base, fetch * glide(0, 1, reach) * (1 - carry)) : base);
  const tilt = 0.6 * sip;
  const nod = 0.4 * tilt;
  seated.spine.pitch += 0.03 * carry;
  seated.head.pitch -= nod;

  // Cup path: straight up off the saucer, then to the lips, where the near rim stays put.
  const lip = pivotRimAtLip(evalHeadStageFrame(figure, seated), {
    qUpright: upright, follow: sip, tilt: tilt - nod, rimY: info.rimY ?? 0.064, rimRadius: info.rimRadius ?? 0.041,
  });
  // On the way the cup turns until the hand is in front of its shoulder side, clear of the cheek.
  const spin = new T.Quaternion().setFromAxisAngle(_upAxis, -side * (atMouth - holdAngle) * carry);
  const quat = upright.clone().slerp(lip.quat, carry).multiply(spin).multiply(turned);
  const pos = home.pos.clone().lerp(lip.basePos, carry);
  pos.y += 0.03 * Math.sin(pi * carry);
  const lifted = carry > 1e-6;
  if (lifted) setStageTransform(cup, stage, pos, quat);
  setHeld(cup, lifted);

  // The open hand comes in from its own side and a little above, and leaves the same way.
  const toStage = quat.clone().multiply(turned.clone().invert());
  const out = around(holdAngle).applyQuaternion(toStage);
  const apart = wrap ? 1 - glide(0.62, 1, reach) : 1 - glide(0.45, 0.9, reach);
  const at = holdPoint.clone().applyQuaternion(quat).add(pos).addScaledVector(out, 0.07 * d.scale * apart);
  at.y += 0.05 * d.scale * apart;
  const pose = poseReachAndGrasp(figure, seated, {
    hand,
    target: at.toArray(),
    u: reach,
    shape: fit?.shape ?? 'cup_cradle',
    // From below the table the hand rises before it moves in.
    lift: 0.03 + clamp(0.45 * (gripHome.y - base.hands[hand].pos[1]), 0, 0.12),
    bow: 0.014,
    floor,
    prop: cup,
    anchor: byHandle && !fit ? cup.userData.anchors.grip : cup,
    localPoint: byHandle && !fit ? null : holdPoint.clone().divide(cup.scale).toArray(),
  });
  // Swing the elbow out as the wrist crosses the desk edge. Let the
  // floor take over gradually once the sleeve is above the worktop.
  if (fit && floor != null) {
    const arm = pose.hands[hand];
    const swing = glide(0, 0.42, reach) * (1 - glide(0.42, 0.85, reach));
    arm.swivel = lerp(arm.swivel ?? 0, 1.22, swing);
    arm.floor = fadeFloor(base.hands[hand].floor, floor + 0.03 * d.scale, Math.min(1, reach / 0.65), d.scale);
  }
  // The palm keeps facing the cup axis; fingers run round the front and rise a little at the mouth.
  const rise = lerp(0.1, 0.45, carry);
  const fingers = around(holdAngle + 0.5 * pi).multiplyScalar(Math.cos(rise)).setY(Math.sin(rise));
  const held = fit
    ? handBasis(_upAxis.clone().applyQuaternion(toStage), out).multiply(fit.qHandInGrip)
    : handBasis(out, fingers.applyQuaternion(toStage));
  pose.hands[hand].quat = [held.x, held.y, held.z, held.w];
  pose.hands[hand].hold = glide(0, 1, reach);
  // A folded forearm at the mouth needs the carried bend plane before the lift begins.
  pose.hands[hand].elbowCarry = glide(0, 1, reach);
  return pose;
}

export function applyCupSip(figure, base, opts) {
  return figure.applyPose(poseCupSip(figure, base, opts));
}

/**
 * Turns a manuscript leaf using Hong, Card, & Chen (2006) isometric conical page schedule
 * (`evalConicalPageSchedule` + `evalConicalPageCorner`). Synchronises fingertip IK with
 * `createManuscriptFolio`'s `setPageTurn` / `setConicalPage` / `setLeaf`.
 */
export function poseBookTurn(
  figure,
  base,
  { hand, book, pageTopY = 0.014, halfWidth = 0.2, pageHeight = 0.296, u, floor = null, driveBook = false },
) {
  const stage = figure.root.parent;
  const uc = clamp(u, 0, 1);
  const progress = clamp((uc - 0.26) / 0.52, 0, 1);
  // Single-eased reach parameter so evalCurvedReach applies minimum-jerk ONCE (no double-ease velocity spike).
  const reachU = uc < 0.26 ? uc / 0.26 : uc <= 0.78 ? 1 : (1 - uc) / 0.22;
  const headEngage = glide(0, 0.26, uc) * (1 - glide(0.78, 1, uc));

  const info = book?.userData?.info || {};
  const leafW = info.pageWidth ?? halfWidth;
  const leafH = info.pageDepth ?? pageHeight;
  const sched = evalConicalPageSchedule(progress, leafH);
  const corner = evalConicalPageCorner(progress, leafW, leafH);

  if (driveBook && typeof book?.userData?.api?.setConicalPage === 'function') {
    book.userData.api.setConicalPage(sched.theta, sched.rho, sched.apexY);
  }

  // Pin fingertip target directly to the exact world coordinates of the conical leaf corner point.
  const getCornerWorld =
    typeof book?.getLeafCornerWorld === 'function'
      ? (pU) => book.getLeafCornerWorld(pU)
      : typeof book?.userData?.api?.getLeafCornerWorld === 'function'
        ? (pU) => book.userData.api.getLeafCornerWorld(pU)
        : null;

  let p;
  let gripAnchor = null;
  let gripLocalPoint = null;
  if (getCornerWorld) {
    const cw = getCornerWorld(progress);
    p = Array.isArray(cw) || ArrayBuffer.isView(cw) ? V(cw[0], cw[1], cw[2]) : V(cw.x, cw.y, cw.z);
    if (book?.isObject3D) {
      book.updateWorldMatrix(true, true);
      gripAnchor = book;
      const lp = book.worldToLocal(p.clone());
      gripLocalPoint = [lp.x, lp.y, lp.z];
    }
  } else {
    book.updateWorldMatrix(true, true);
    const turningLeaf = book?.userData?.anchors?.turningLeaf || null;
    const pageCorner = book?.userData?.anchors?.pageCorner || null;
    if (turningLeaf) {
      const local = V(corner[0], Math.max(0, corner[2]), leafH * 0.5 - corner[1]);
      p = turningLeaf.localToWorld(local.clone());
      if (driveBook && pageCorner) {
        gripAnchor = pageCorner;
      } else {
        gripAnchor = turningLeaf;
        gripLocalPoint = [local.x, local.y, local.z];
      }
    } else {
      const baseTop = info.pageTop ?? pageTopY;
      const local = V(corner[0], baseTop + 0.0012 + Math.max(0, corner[2]), leafH * 0.5 - corner[1]);
      p = book.localToWorld(local.clone());
      gripAnchor = book;
      gripLocalPoint = [local.x, local.y, local.z];
    }
  }
  if (stage) stage.worldToLocal(p);

  // Lean until the farther page corner is inside a bent-arm reach. One lean serves the whole turn.
  const shoulder = evalPoseHeadAndShoulders(figure, base).shoulderStage[hand];
  let far = shoulder.distanceTo(p);
  if (getCornerWorld) {
    for (const end of [0, 1]) {
      const c = getCornerWorld(end);
      const q = Array.isArray(c) || ArrayBuffer.isView(c) ? V(c[0], c[1], c[2]) : V(c.x, c.y, c.z);
      if (stage) stage.worldToLocal(q);
      far = Math.max(far, shoulder.distanceTo(q));
    }
  }
  const lean = leanForReach(figure, far);
  const seated = lean > 0 ? leanTrunk(base, lean * glide(0, 1, reachU)) : base;

  const fits = handFits(figure);
  if (!fits.leaf) fits.leaf = fitPinchGrasp({ figure, thickness: 0.00015, size: [0.018, 0.022], style: 'precision' });
  const from = base.hands[hand];
  const scale = figure.dims.scale;
  // Clear the desk edge on the way out of the lap and on the return.
  const lift = floor == null ? 0.02 : 0.06 + Math.max(0, floor - from.pos[1]) * 0.5 / scale;
  const pose = poseReachAndGrasp(figure, seated, {
    hand,
    target: p.toArray(),
    u: reachU,
    shape: fits.leaf.shape,
    // Limit the pinch aperture to what the shorter release phase can close.
    duration: 0.22 * MOTION_TIMING.poseBookTurn.min,
    lift,
    bow: 0.012,
    floor,
    prop: book,
    anchor: gripAnchor,
    localPoint: gripLocalPoint,
  });
  if (floor != null && reachU > 0) {
    const h = pose.hands[hand];
    // Swing the elbow out before the floor lifts it. The cross-body approach
    // needs a wider arc than the return from the near corner.
    const direction = p.clone().sub(shoulder);
    const lateral = direction.x * Math.cos(base.root.yaw) - direction.z * Math.sin(base.root.yaw);
    const crossBody = glide(0, 0.25 * scale, hand ? -lateral : lateral);
    const open = 0.26 * crossBody * (1 - glide(0.35, 1, reachU));
    // Give both elbow turns the same time, including the shorter release.
    const phaseSeconds = (uc < 0.26 ? 0.26 : 0.22) * MOTION_TIMING.poseBookTurn.min;
    h.swivel = lerp(from.swivel ?? 0, isRelaxedArm(figure) ? 1.05 + open : -1.52 - open,
      glide(0, 0.30, reachU * phaseSeconds));
    h.floor = fadeFloor(from.floor, floor + 0.04 * scale, reachU / 0.68, scale);
    // Point the fingers across the spread so the wrist stays on the reader's side.
    const aim = handBasis(_upAxis, direction);
    const w = glide(0, 1, reachU);
    h.quat = from.quat ? new T.Quaternion().fromArray(from.quat).slerp(aim, w).toArray() : aim.toArray();
    h.hold = lerp(from.quat ? from.hold ?? 1 : 0, 1, w);
  }
  pose.leaf = sched.rho;
  pose.pageProgress = progress;
  pose.pageSchedule = sched;
  pose.head.pitch += 0.05 * headEngage;
  return pose;
}

export function applyBookTurn(figure, base, opts) {
  return figure.applyPose(poseBookTurn(figure, base, opts));
}

/**
 * Drives a mechanical lever or crank: supports both discrete preload/breakaway/detent pulls
 * (`u` in [0, 1] evaluated via `evalLeverPull`) AND direct rotary `value` overrides (such as
 * continuous hand cranks). Moves the mechanism first so arm IK lands on the grip with zero slip.
 */
export function poseLeverPull(
  figure,
  base,
  {
    hand,
    grip,
    prop = null,
    obj = null,
    drive = null,
    value = null,
    u = null,
    startAngle = -0.61,
    endAngle = 0.61,
    engage = 1,
    shape = 'lever_pull',
    floor = null,
  },
) {
  let leverState = null;
  let driveVal = value;
  if (u != null) {
    leverState = evalLeverPull(u, { startAngle, endAngle });
    if (driveVal == null) driveVal = leverState.angle;
  }
  if (drive && driveVal != null) drive(driveVal);
  grip.updateWorldMatrix(true, false);
  const pose = poseReachAndGrasp(figure, base, {
    hand,
    target: grip,
    u: engage,
    shape,
    lift: 0.03,
    bow: 0.015,
    floor: floor == null ? null : floor + 0.009 * figure.dims.scale,
    prop: obj || prop || resolvePropOwner(grip),
    anchor: grip,
  });
  if (shape === 'handle_grip' && isRelaxedArm(figure)) {
    pose.hands[hand].swivel += 0.30 * glide(0, 0.45, engage);
  }
  const tensionLean = leverState ? 0.04 * leverState.tension : 0;
  pose.spine.pitch += 0.04 * glide(0, 1, engage) + tensionLean;
  pose.leverState = leverState;
  return pose;
}

export function applyLeverPull(figure, base, opts) {
  return figure.applyPose(poseLeverPull(figure, base, opts));
}

/**
 * Opens or closes a hinged door using `evalDoorSwing` (handle pre-turn detent -> smooth swing ->
 * subtle open settle, or two-speed hydraulic closer on `'close'`). Drives both leaf and handle
 * before solving the hand onto the moving lever grip (`0.000 mm` grip slip).
 * Stand on the latch side, 0.4 to 0.6 m from the closed leaf and clear of its swing: the hand
 * follows the lever wherever it goes.
 */
export function poseDoorAction(
  figure,
  base,
  { hand, door, handle = 'handleFront', u, open = 1, mode = 'open', duration = 1.2 },
) {
  const uc = clamp(u, 0, 1);
  const maxAngle = (door.userData.info?.maxAngle ?? (96 * pi) / 180) * open;
  const swingU = clamp((uc - 0.22) / 0.54, 0, 1);
  const doorState = evalDoorSwing(swingU * duration, {
    mode,
    tStart: 0,
    duration,
    openAngle: Math.max(0.1, maxAngle),
  });
  // Linear phase: `evalCurvedReach` supplies the only ease of the reach.
  const engage = uc < 0.25 ? uc / 0.25 : uc <= 0.75 ? 1 : (1 - uc) / 0.25;

  const api = door.userData.api;
  const setDoor = (angle, handleAngle) => {
    if (typeof api.setDoorState === 'function') {
      api.setDoorState(angle, handleAngle);
    } else {
      api.setOpen(angle / Math.max(1e-4, door.userData.info?.maxAngle ?? 1.675));
    }
  };
  const drive = () => setDoor(doorState.doorAngle, doorState.handleAngle);

  // A lever beyond a bent-arm reach is met with the trunk, not with a locked elbow.
  const grip = door.userData.anchors[handle];
  const shoulderGap = (pose, point) => evalPoseHeadAndShoulders(figure, pose).shoulderStage[hand].distanceTo(point);
  const leanAt = (angle) => {
    setDoor(angle, 0);
    const point = figure.stagePoint(grip);
    const gap = shoulderGap(base, point);
    const first = leanForReach(figure, gap);
    if (first <= 0) return 0;
    // One secant step: how much a lean gains depends on the lever height.
    const gain = Math.max(0.05, (gap - shoulderGap(leanTrunk(base, first), point)) / first);
    return clamp((gap - 0.93 * figure.dims.armReach) / gain, 0, 0.6);
  };
  const swung = clamp(doorState.doorAngle / Math.max(0.1, maxAngle));
  const lean = lerp(leanAt(0), leanAt(Math.max(0.1, maxAngle)), swung);

  const pose = poseLeverPull(figure, lean > 0 ? leanTrunk(base, lean * glide(0, 1, engage)) : base, {
    hand,
    prop: door,
    grip,
    drive,
    value: 0,
    engage,
    shape: 'handle_grip',
  });
  // A high handle draws the shoulder around with the opening leaf.
  if (isRelaxedArm(figure)) {
    const height = (figure.stagePoint(grip).y - base.root.y - base.hips.dy) / figure.dims.scale;
    const turn = (hand ? 1 : -1) * 0.22 * glide(0.10, 0.20, height) * glide(0.30, 1, swung);
    pose.spine.yaw += turn;
    if (pose.spineDistribution) pose.spineDistribution.thoracic.yaw += turn;
  }
  const doorTotalDur = Math.max(1.2, duration / 0.54);
  const bRx = base.root.x || 0, bRy = (base.root.y || 0) + (base.hips?.dy || figure.dims.hipRest), bRz = base.root.z || 0;
  const bYaw = base.root.yaw || 0, bSn = Math.sin(bYaw), bCs = Math.cos(bYaw);
  const reachDir = hand ? 1 : -1;
  const effLean = Math.max(lean, 0.08);
  pose.garmentLag = clothSwingForFigure(figure, (tauSec, scratch) => {
    const uTau = clamp(tauSec / doorTotalDur, 0, 1);
    const eng = uTau < 0.25 ? uTau / 0.25 : uTau <= 0.75 ? 1 : (1 - uTau) / 0.25;
    const swU = clamp((uTau - 0.22) / 0.54, 0, 1);
    const ln = effLean * glide(0, 1, eng);
    const swingYaw = reachDir * 0.14 * Math.sin(pi * swU);
    const lz = 0.22 * figure.dims.scale * Math.sin(ln);
    const o = scratch || { x: 0, y: 0, z: 0, yaw: 0 };
    o.x = bRx + lz * bSn;
    o.y = bRy - 0.22 * figure.dims.scale * (1 - Math.cos(ln));
    o.z = bRz + lz * bCs;
    o.yaw = bYaw + swingYaw;
    if (o.pos) { o.pos[0] = o.x; o.pos[1] = o.y; o.pos[2] = o.z; }
    return o;
  }, uc * doorTotalDur, { dt: 1 / 60 });
  pose.doorState = doorState;
  return pose;
}

export function applyDoorAction(figure, base, opts) {
  return figure.applyPose(poseDoorAction(figure, base, opts));
}

/**
 * Living multi-figure background conversation with turn-taking speaker gestures and attentive
 * listener nodding.
 */
export function poseSilentDialogue(figures, bases, { t, seed = 'dialogue', turnSeconds = 6, amp = 1 }) {
  const n = figures.length;
  const turn = Math.floor(t / turnSeconds);
  const frac = t / turnSeconds - turn;
  const speakerOf = (k) => {
    const h = Math.floor(hash01(seed, k) * n) % n;
    const prev = Math.floor(hash01(seed, k - 1) * n) % n;
    return n > 1 && h === prev ? (h + 1) % n : h;
  };
  const now = speakerOf(turn);
  const before = speakerOf(turn - 1);
  const w = glide(0, 0.16, frac);

  return figures.map((figure, i) => {
    const base = bases[i];
    const d = figure.dims;
    const yawTo = (j) =>
      j === i ? 0 : wrapAngle(Math.atan2(bases[j].root.x - base.root.x, bases[j].root.z - base.root.z) - base.root.yaw);
    const target = (s) => clamp(yawTo(s === i ? (i + 1) % n : s), -0.9, 0.9);
    const partnerYaw = lerp(target(before), target(now), w);
    const speaking = lerp(before === i ? 1 : 0, now === i ? 1 : 0, w);
    const seated = base.hips.dy < d.hipStand * 0.8;
    const opts = { seed: figure.name, amp, partnerYaw, scale: d.scale };
    const sp = evalIdleProfile('conversation_speaker', t, opts);
    const ls = evalIdleProfile('conversation_listener', t, opts);
    const mixNum = (a, b) => lerp(b, a, speaking);
    const pose = clonePose(base);

    for (const key of ['pitch', 'yaw', 'roll']) {
      pose.spine[key] += mixNum(sp.torso[key], ls.torso[key]);
      pose.head[key] += mixNum(sp.head[key], ls.head[key]);
    }
    pose.chestLift += mixNum(sp.torso.chestLift, ls.torso.chestLift);
    if (!seated) pose.hips.dx += mixNum(sp.weightShift, ls.weightShift);

    const hand = sp.persona.dominantHand === 'left' ? 1 : 0;
    const g = speaking * sp.habits.primary;
    const side = hand ? 1 : -1;
    if (g > 1e-4) {
      const h = pose.hands[hand];
      const beat = 0.02 * Math.sin(tau * 1.3 * sp.habits.primaryU * 3);
      const lift = rootPoint(
        base.root,
        side * 0.2 * d.scale,
        base.hips.dy + (0.24 + beat) * d.scale,
        (base.hips.dz || 0) + 0.3 * d.scale,
      );
      pose.hands[hand] = {
        ...h,
        pos: h.pos.map((v, q) => lerp(v, lift[q], g)),
        shape: blendHandShape(h.shape, HAND_PRESETS.open_gesture, g),
        roll: lerp(h.roll || 0, 0.9, g),
        swivel: lerp(h.swivel ?? -0.72, -0.62, g),
      };
    }
    return pose;
  });
}

export function applySilentDialogue(figures, bases, opts) {
  return poseSilentDialogue(figures, bases, opts).map((pose, i) => figures[i].applyPose(pose));
}

// ── Expressive Organic Gaze, Inspection, Contemplation, Gesture, Lean, Book & Pacing ──

const _fkEuler = new T.Euler(0, 0, 0, 'YXZ');
const _fkQuatH = new T.Quaternion();
const _fkQuatL = new T.Quaternion();
const _fkQuatT = new T.Quaternion();
const _fkQuatC = new T.Quaternion();
const _fkQuatHd = new T.Quaternion();
const _fkQuatTorso = new T.Quaternion();
const _fkMatRoot = new T.Matrix4();
const _fkMatBody = new T.Matrix4();
const _fkMatM = new T.Matrix4();
const _fkMatMInv = new T.Matrix4();
const _fkMatHips = new T.Matrix4();
const _fkMatLumb = new T.Matrix4();
const _fkMatThor = new T.Matrix4();
const _fkMatCerv = new T.Matrix4();
const _fkMatHead = new T.Matrix4();
const _fkMatTmp = new T.Matrix4();
const _fkScaleV = V();
const _fkPosV = V();
const _fkZero = V(0, 0, 0);
const _fkFwd = V(0, 0, 1);
const _fkSpineOut = {
  lumbar: { pitch: 0, yaw: 0, roll: 0, phaseOffset: 0 },
  thoracic: { pitch: 0, yaw: 0, roll: 0, phaseOffset: 0 },
  cervical: { pitch: 0, yaw: 0, roll: 0, phaseOffset: 0 },
  lumbarYawClamped: false,
};
const _fkSpineLegacy = {
  gazeStabilize: 0,
  pitchWeights: [0.42, 0.58, 0.0],
  yawWeights: [0.14, 0.86, 0.0],
  rollWeights: [0.35, 0.65, 0.0],
  cervicalCoupling: 0,
};
const _swOrig = [0, 0, 0];
const _swTgt = [0, 0, 0];
const _swIkOut = {
  mid: [0, 0, 0],
  end: [0, 0, 0],
  upperDir: [0, 0, 0],
  lowerDir: [0, 0, 0],
  bendDir: [0, 0, 0],
  rawDist: 0,
  effDist: 0,
  upperAngle: 0,
  hingeAngle: 0,
  softClamped: false,
};
const _swOriginV = V();
const _swGoalV = V();
const _swWristV = V();
const _swEffV = V();
const _swMidV = V();
const _swTmpV = V();
const _swEndQ = new T.Quaternion();
const _swGraspEuler = new T.Euler(0, 0, 0, 'XYZ');

function softClamp(x, lim) {
  const cap = Math.max(1e-5, Math.abs(lim));
  const knee = 0.8 * cap;
  const ax = Math.abs(x);
  if (ax <= knee) return x;
  const rem = cap - knee;
  return Math.sign(x) * (knee + rem * Math.tanh((ax - knee) / rem));
}

function resolveStageTarget(figure, target, out = V()) {
  if (!target) return null;
  if (target.isObject3D) {
    return figure.stagePoint(target, out);
  }
  if (Array.isArray(target) || ArrayBuffer.isView(target)) {
    if (target.length === 2) return out.set(target[0], 0, target[1]);
    return out.set(target[0], target[1], target[2]);
  }
  if (Number.isFinite(target.x) && Number.isFinite(target.z)) {
    return out.set(target.x, Number.isFinite(target.y) ? target.y : 0, target.z);
  }
  return null;
}

/**
 * Pure zero-GC forward kinematics for a pose's thoracic shoulders and head frame,
 * matching `figures.js` (`applyPose`) identically without touching the scene graph.
 */
function evalPoseHeadAndShoulders(figure, pose) {
  const s = figure.dims.scale;
  const r = pose.root;
  const h = pose.hips;
  const sp = pose.spine;
  const hd = pose.head;

  _fkEuler.set(0, r.yaw || 0, 0, 'YXZ');
  _fkQuatH.setFromEuler(_fkEuler);
  _fkMatRoot.compose(_fkPosV.set(r.x || 0, r.y || 0, r.z || 0), _fkQuatH, _one);
  _fkMatBody.compose(_fkZero, _fkQuatL.identity(), _fkScaleV.set(s, s, s));
  _fkMatM.multiplyMatrices(_fkMatRoot, _fkMatBody);
  _fkMatMInv.copy(_fkMatM).invert();

  _fkEuler.set(h.pitch || 0, h.yaw || 0, h.roll || 0, 'YXZ');
  _fkQuatH.setFromEuler(_fkEuler);
  _fkMatHips.compose(_fkPosV.set((h.dx || 0) / s, (h.dy || 0) / s, (h.dz || 0) / s), _fkQuatH, _one);

  const dist = pose.spineDistribution || distributeSpine(sp.pitch || 0, sp.yaw || 0, sp.roll || 0, _fkSpineLegacy, _fkSpineOut);
  _fkEuler.set(dist.lumbar.pitch || 0, dist.lumbar.yaw || 0, dist.lumbar.roll || 0, 'YXZ');
  _fkQuatL.setFromEuler(_fkEuler);
  _fkMatLumb.compose(_fkZero, _fkQuatL, _one);

  _fkEuler.set(dist.thoracic.pitch || 0, dist.thoracic.yaw || 0, dist.thoracic.roll || 0, 'YXZ');
  _fkQuatT.setFromEuler(_fkEuler);
  _fkMatThor.compose(_fkPosV.set(0, RIG.lumbarY + (pose.chestLift || 0) / s, 0), _fkQuatT, _one);

  _fkEuler.set(
    (dist.cervical.pitch || 0) + (hd.pitch || 0) * 0.35,
    (dist.cervical.yaw || 0) + (hd.yaw || 0) * 0.35,
    (dist.cervical.roll || 0) + (hd.roll || 0) * 0.35,
    'YXZ',
  );
  _fkQuatC.setFromEuler(_fkEuler);
  _fkMatCerv.compose(_fkPosV.set(0, RIG.cervicalY, 0.004), _fkQuatC, _one);

  _fkEuler.set((hd.pitch || 0) * 0.65, (hd.yaw || 0) * 0.65, (hd.roll || 0) * 0.65, 'YXZ');
  _fkQuatHd.setFromEuler(_fkEuler);
  _fkMatHead.compose(_fkPosV.set(0, RIG.headFromCervicalY, 0.004), _fkQuatHd, _one);

  // Body-local matrices for thoracic and head.
  _fkMatTmp.multiplyMatrices(_fkMatHips, _fkMatLumb);
  _fkMatThor.premultiply(_fkMatTmp);
  _fkMatCerv.premultiply(_fkMatThor);
  _fkMatHead.premultiply(_fkMatCerv);

  _fkQuatTorso.copy(_fkQuatH).multiply(_fkQuatL).multiply(_fkQuatT);

  const toChest = _fkMatTmp.multiplyMatrices(_fkMatM, _fkMatThor).invert();
  const shRBody = shoulderSocket(V(), figure.dims, pose, 0, toChest).applyMatrix4(_fkMatThor);
  const shLBody = shoulderSocket(V(), figure.dims, pose, 1, toChest).applyMatrix4(_fkMatThor);
  const shRStage = shRBody.clone().applyMatrix4(_fkMatM);
  const shLStage = shLBody.clone().applyMatrix4(_fkMatM);
  const headStageMat = new T.Matrix4().multiplyMatrices(_fkMatM, _fkMatHead);
  const headStagePos = V(0, 0, 0).applyMatrix4(headStageMat);

  return {
    mLocal: _fkMatM.clone(),
    mInv: _fkMatMInv.clone(),
    torsoQuat: _fkQuatTorso.clone(),
    shoulderBody: [shRBody, shLBody],
    shoulderStage: [shRStage, shLStage],
    headBodyMat: _fkMatHead.clone(),
    headStageMat,
    headStagePos,
  };
}

/**
 * Evaluates the exact solved elbow body-local coordinates for one arm matching `figures.js`,
 * used by `posePonderChin` to ground elbows cleanly on `supportY` or support them under the
 * opposite forearm with sub-millimetre accuracy across arbitrary body heights.
 */
function evalArmSolvedBody(originBody, goalBody, torsoQuat, arm, swivelParam, roll, shape, floorBody, outMid = V()) {
  const { side, l1, l2 } = arm;
  const softZone = 0.004 * (l1 + l2);
  const shp = resolveHandShape(shape);
  _swGraspEuler.set(shp.wristPitch || 0, -side * (shp.wristYaw || 0), 0, 'XYZ');
  _swTmpV.set(shp.grasp[0], shp.grasp[1], shp.grasp[2]).applyEuler(_swGraspEuler);
  const gx = _swTmpV.x;
  const gy = _swTmpV.y;
  const gz = _swTmpV.z;

  _swOriginV.copy(originBody);
  _swGoalV.copy(goalBody);
  _swWristV.copy(goalBody);
  _swOrig[0] = originBody.x;
  _swOrig[1] = originBody.y;
  _swOrig[2] = originBody.z;

  const swivelRad = -side * (0.28 + swivelParam);

  const solveOne = (targetVec) => {
    _swTgt[0] = targetVec.x;
    _swTgt[1] = targetVec.y;
    _swTgt[2] = targetVec.z;
    solve2BoneSoftIK(_swOrig, _swTgt, l1, l2, swivelRad, { limbType: 'arm', torsoQuat, softZone }, _swIkOut);
    _swEffV.set(_swIkOut.end[0], _swIkOut.end[1], _swIkOut.end[2]);
    _swMidV.set(_swIkOut.mid[0], _swIkOut.mid[1], _swIkOut.mid[2]);
    arm.resolveElbow(_swOriginV, _swEffV, torsoQuat, _swIkOut.bendDir, swivelParam, floorBody, _swMidV);
  };

  for (let pass = 0; pass < 3; pass++) {
    solveOne(_swWristV);
    _swTmpV.subVectors(_swEffV, _swMidV).normalize();
    _swEndQ.setFromUnitVectors(_fkFwd, _swTmpV);
    if (roll) {
      _swEndQ.multiply(_qSwing.setFromAxisAngle(_fkFwd, side * roll));
    }
    _swWristV.copy(_swGoalV).sub(_swTmpV.set(gx, gy, gz).applyQuaternion(_swEndQ));
  }
  solveOne(_swWristV);
  return outMid.copy(_swMidV);
}

function solveElbowSwivelForY(originBody, goalBody, torsoQuat, arm, roll, shape, floorBody, targetElbowBodyY, minOutX = -0.08) {
  const N = 40;
  const loAll = -2.2;
  const hiAll = 1.8;
  const midOut = V();
  let bestSwivel = -1.0;
  let bestErr = Infinity;
  let bracketA = null;
  let bracketB = null;
  let prevSw = loAll;
  let prevErr = NaN;
  let prevValid = false;

  for (let i = 0; i <= N; i++) {
    const sw = loAll + ((hiAll - loAll) * i) / N;
    evalArmSolvedBody(originBody, goalBody, torsoQuat, arm, sw, roll, shape, floorBody, midOut);
    const forwardAndOutward =
      midOut.z >= originBody.z + 0.02 && arm.side * (midOut.x - originBody.x) >= minOutX;
    const err = midOut.y - targetElbowBodyY;
    const absErr = Math.abs(err);
    if (forwardAndOutward && absErr < bestErr) {
      bestErr = absErr;
      bestSwivel = sw;
    }
    if (i > 0 && forwardAndOutward && prevValid && Number.isFinite(prevErr) && prevErr * err <= 0) {
      bracketA = prevSw;
      bracketB = sw;
      break;
    }
    prevSw = sw;
    prevErr = err;
    prevValid = forwardAndOutward;
  }

  if (bracketA != null && bracketB != null) {
    let a = bracketA;
    let b = bracketB;
    evalArmSolvedBody(originBody, goalBody, torsoQuat, arm, a, roll, shape, floorBody, midOut);
    let fa = midOut.y - targetElbowBodyY;
    for (let k = 0; k < 14; k++) {
      const m = 0.5 * (a + b);
      evalArmSolvedBody(originBody, goalBody, torsoQuat, arm, m, roll, shape, floorBody, midOut);
      const fm = midOut.y - targetElbowBodyY;
      if (Math.abs(fm) < 1e-5) {
        bestSwivel = m;
        break;
      }
      if (fa * fm <= 0) {
        b = m;
      } else {
        a = m;
        fa = fm;
      }
      bestSwivel = m;
    }
  } else if (minOutX > -0.075) {
    return solveElbowSwivelForY(originBody, goalBody, torsoQuat, arm, roll, shape, floorBody, targetElbowBodyY, -0.08);
  }
  return bestSwivel;
}

/**
 * Smooth, anatomically clamped gaze tracking toward any 3D stage/world point `target`
 * (`[x, y, z]`, `{ x, y, z }`, or `Object3D`) with coupled cervical-thoracic distribution
 * (head leads, upper spine shares `thoraxShare` within White & Panjabi safe limits).
 */
export function poseTurnHeadGaze(
  figure,
  base,
  { target, weight = 1, maxYaw = 0.72, maxPitch = 0.38, thoraxShare = 0.28 } = {},
) {
  const out = clonePose(base);
  const w = clamp(weight, 0, 1);
  if (w <= 0 || !target) return out;

  const tgt = resolveStageTarget(figure, target, V());
  if (!tgt) return out;

  const fk = evalPoseHeadAndShoulders(figure, base);
  const dx = tgt.x - fk.headStagePos.x;
  const dy = tgt.y - fk.headStagePos.y;
  const dz = tgt.z - fk.headStagePos.z;
  const horiz = Math.hypot(dx, dz);
  if (Math.hypot(dx, dy, dz) < 1e-6) return out;

  const r = base.root;
  const safeMaxYaw = clamp(maxYaw, 0.05, 1.25);
  const safeMaxPitch = clamp(maxPitch, 0.05, 0.78);
  const tShare = clamp(thoraxShare, 0, 0.52);

  // Stage yaw toward target relative to root + pelvis heading; +pitch looks downward (-dy).
  const rawYaw = wrapAngle(Math.atan2(dx, dz) - ((r.yaw || 0) + (base.hips.yaw || 0)));
  const rawPitch = Math.atan2(-dy, Math.max(1e-4, horiz)) - (base.hips.pitch || 0);

  const clampedYaw = softClamp(rawYaw, safeMaxYaw);
  const clampedPitch = softClamp(rawPitch, safeMaxPitch);

  const baseSpineYaw = base.spine.yaw || 0;
  const baseSpinePitch = base.spine.pitch || 0;
  const baseHeadYaw = base.head.yaw || 0;
  const baseHeadPitch = base.head.pitch || 0;

  const deltaYaw = wrapAngle(clampedYaw - (baseSpineYaw + baseHeadYaw));
  const deltaPitch = clampedPitch - (baseSpinePitch + baseHeadPitch);

  // Coupled cervical-thoracic share: head leads while upper spine contributes `thoraxShare`.
  const addSpineYaw = clamp(deltaYaw * tShare, -0.42, 0.42);
  const addHeadYaw = deltaYaw - addSpineYaw;
  const addSpinePitch = clamp(deltaPitch * (tShare * 0.42), -0.22, 0.22);
  const addHeadPitch = deltaPitch - addSpinePitch;
  const addHeadRoll = clamp(addHeadYaw * 0.055, -0.075, 0.075);

  out.spine.yaw = baseSpineYaw + addSpineYaw * w;
  out.spine.pitch = baseSpinePitch + addSpinePitch * w;
  out.head.yaw = baseHeadYaw + addHeadYaw * w;
  out.head.pitch = baseHeadPitch + addHeadPitch * w;
  out.head.roll = (base.head.roll || 0) + addHeadRoll * w;

  // Enforce White & Panjabi 3-bone spine allocation (+/- 8 deg lumbar facet yaw cap).
  const gazeDist = distributeSpine(out.spine.pitch, out.spine.yaw, out.spine.roll || 0, {
    gazeStabilize: 0,
    pitchWeights: [0.34, 0.66, 0.0],
    yawWeights: [0.12, 0.88, 0.0],
    rollWeights: [0.35, 0.65, 0.0],
    cervicalCoupling: 0,
  });
  if (base.spineDistribution) {
    const bd = base.spineDistribution;
    out.spineDistribution = {
      lumbar: {
        pitch: lerp(bd.lumbar.pitch || 0, gazeDist.lumbar.pitch, w),
        yaw: lerp(bd.lumbar.yaw || 0, gazeDist.lumbar.yaw, w),
        roll: lerp(bd.lumbar.roll || 0, gazeDist.lumbar.roll, w),
      },
      thoracic: {
        pitch: lerp(bd.thoracic.pitch || 0, gazeDist.thoracic.pitch, w),
        yaw: lerp(bd.thoracic.yaw || 0, gazeDist.thoracic.yaw, w),
        roll: lerp(bd.thoracic.roll || 0, gazeDist.thoracic.roll, w),
      },
      cervical: {
        pitch: lerp(bd.cervical.pitch || 0, gazeDist.cervical.pitch, w),
        yaw: lerp(bd.cervical.yaw || 0, gazeDist.cervical.yaw, w),
        roll: lerp(bd.cervical.roll || 0, gazeDist.cervical.roll, w),
      },
    };
  } else {
    out.spineDistribution = gazeDist;
  }
  return out;
}

export function applyTurnHeadGaze(figure, base, opts) {
  return figure.applyPose(poseTurnHeadGaze(figure, base, opts));
}

/**
 * Organic inquisitive object inspection: figure leans gently forward, tracks `target`
 * with coupled cervical-thoracic gaze, and lifts one hand along a curved minimum-jerk
 * trajectory to a comfortable examining distance (or supports `prop`/`anchor` when provided),
 * with subtle breathing wrist-stabilization.
 */
export function poseInspectObject(
  figure,
  base,
  {
    target,
    t = 0,
    duration = 4.0,
    hand = 0,
    distance = 0.34,
    weight = 1,
    prop = null,
    anchor = null,
    floor = null,
    deskY = null,
  } = {},
) {
  const out = clonePose(base);
  const w = clamp(weight, 0, 1);
  if (w <= 0 || !target) return out;

  const d = figure.dims;
  const s = d.scale;
  const side = hand ? 1 : -1;
  const dur = Math.max(0.6, duration);
  const u = clamp(t / dur, 0, 1);

  const tgt = resolveStageTarget(figure, target, V());
  if (!tgt) return out;

  // Keep ungrounded free-hand inspection within <= 3.15 s at nominal duration = 4.0 s
  // so seated-at-desk inspections never violate prolonged hover limits.
  const riseStart = 0.08;
  const riseEnd = 0.34;
  const holdEnd = 0.66;
  const retEnd = 0.92;

  let reachMode = 'rest';
  let reachLin = 0;
  let engage = 0;
  if (u <= riseStart || u >= retEnd) {
    reachMode = 'rest';
    reachLin = 0;
    engage = 0;
  } else if (u < riseEnd) {
    reachMode = 'rise';
    reachLin = (u - riseStart) / (riseEnd - riseStart);
    engage = glide(riseStart, riseEnd, u);
  } else if (u <= holdEnd) {
    reachMode = 'hold';
    reachLin = 1;
    engage = 1;
  } else {
    reachMode = 'return';
    reachLin = (u - holdEnd) / (retEnd - holdEnd);
    engage = 1 - glide(holdEnd, retEnd, u);
  }
  const effEngage = engage * w;

  // Gentle inquisitive forward lean + subtle breathing wrist stabilization.
  const bc = evalBreathCycle(t, { rateHz: 0.19, wristLock: true, scale: s });
  out.chestLift += bc.chestExpansion * effEngage;
  out.spine.pitch = (out.spine.pitch || 0) + (0.095 + bc.thoracicPitch * 0.35) * effEngage;
  out.spineDistribution = null;

  // Coupled cervical-thoracic gaze tracking toward target.
  const gazed = poseTurnHeadGaze(figure, out, {
    target: tgt,
    weight: effEngage,
    maxYaw: 0.72,
    maxPitch: 0.42,
    thoraxShare: 0.26,
  });

  // Compute comfortable examining hand destination strictly within arm IK reach.
  const fk = evalPoseHeadAndShoulders(figure, gazed);
  const sh = fk.shoulderStage[hand];
  const vecX = tgt.x - sh.x;
  const vecY = tgt.y - sh.y;
  const vecZ = tgt.z - sh.z;
  const distToTarget = Math.hypot(vecX, vecY, vecZ);
  const invDist = distToTarget > 1e-5 ? 1 / distToTarget : 1;
  const dirX = distToTarget > 1e-5 ? vecX * invDist : Math.sin(base.root.yaw);
  const dirY = distToTarget > 1e-5 ? vecY * invDist : 0;
  const dirZ = distToTarget > 1e-5 ? vecZ * invDist : Math.cos(base.root.yaw);

  const gripAnchor = anchor || (prop?.userData?.anchors?.grip ?? null);
  const gripObj = prop || (gripAnchor?.isObject3D ? resolvePropOwner(gripAnchor) : null);
  const supportingProp = Boolean(gripObj || gripAnchor);

  let destX;
  let destY;
  let destZ;
  if (supportingProp) {
    const pPt = gripAnchor?.isObject3D ? figure.stagePoint(gripAnchor, V()) : tgt;
    const dxP = pPt.x - sh.x;
    const dyP = pPt.y - sh.y;
    const dzP = pPt.z - sh.z;
    const dP = Math.hypot(dxP, dyP, dzP);
    const maxR = d.armReach * 0.92;
    const kR = dP > maxR && dP > 1e-5 ? maxR / dP : 1;
    destX = sh.x + dxP * kR;
    destY = sh.y + dyP * kR;
    destZ = sh.z + dzP * kR;
  } else {
    const comfortDist = clamp(distToTarget - clamp(distance, 0.14, 0.55) * s, 0.22 * s, d.armReach * 0.8);
    // Subtle organic inquisitive examining arc during hold so the free hand stays gently alive.
    const holdU = clamp((u - riseEnd) / Math.max(1e-4, holdEnd - riseEnd), 0, 1);
    const holdEnv = Math.sin(pi * holdU) ** 2;
    const lx = Math.cos(base.root.yaw);
    const lz = -Math.sin(base.root.yaw);
    const examLat = (0.045 * side + 0.024 * Math.sin(tau * holdU)) * s * holdEnv;
    const examUp = (-0.02 + 0.014 * Math.sin(pi * holdU)) * s * holdEnv;
    destX = sh.x + dirX * comfortDist + lx * examLat;
    destY = sh.y + dirY * comfortDist + examUp;
    destZ = sh.z + dirZ * comfortDist + lz * examLat;
  }

  const handFloor = floor ?? (deskY != null ? deskY + 0.032 * s : base.hands[hand].floor);
  if (handFloor != null && !supportingProp) {
    destY = Math.max(destY, handFloor + 0.02 * s);
  }

  // Clamp final destination strictly inside soft-IK comfort envelope for zero reach residual.
  {
    const rx = destX - sh.x;
    const ry = destY - sh.y;
    const rz = destZ - sh.z;
    const rDist = Math.hypot(rx, ry, rz);
    const maxR = d.armReach * (supportingProp ? 0.92 : 0.82);
    if (rDist > maxR && rDist > 1e-5) {
      const k = maxR / rDist;
      destX = sh.x + rx * k;
      destY = sh.y + ry * k;
      destZ = sh.z + rz * k;
    }
  }

  const relaxed = isRelaxedArm(figure);
  const defaultSwivel = relaxed ? 0.18 : -0.58;
  const fromHand = gazed.hands[hand];
  const inspectShape = supportingProp
    ? HAND_PRESETS.cup_cradle
    : blendHandShape(HAND_PRESETS.relaxed, HAND_PRESETS.open_gesture, 0.62);

  const buildAt = (uVal, swTarget, dOut, dUp, dFwd, bowExtra, otherSwAdd) => {
    let rMode = 'rest';
    let rLin = 0;
    let eng = 0;
    if (uVal <= riseStart || uVal >= retEnd) {
      rMode = 'rest'; rLin = 0; eng = 0;
    } else if (uVal < riseEnd) {
      rMode = 'rise'; rLin = (uVal - riseStart) / (riseEnd - riseStart); eng = glide(riseStart, riseEnd, uVal);
    } else if (uVal <= holdEnd) {
      rMode = 'hold'; rLin = 1; eng = 1;
    } else {
      rMode = 'return'; rLin = (uVal - holdEnd) / (retEnd - holdEnd); eng = 1 - glide(holdEnd, retEnd, uVal);
    }
    const ee = eng * w;
    const pPose = uVal === u ? gazed : (() => {
      const o2 = clonePose(base);
      const bc2 = evalBreathCycle(uVal * dur, { rateHz: 0.19, wristLock: true, scale: s });
      o2.chestLift += bc2.chestExpansion * ee;
      o2.spine.pitch = (o2.spine.pitch || 0) + (0.095 + bc2.thoracicPitch * 0.35) * ee;
      o2.spineDistribution = null;
      return poseTurnHeadGaze(figure, o2, { target: tgt, weight: ee, maxYaw: 0.72, maxPitch: 0.42, thoraxShare: 0.26 });
    })();

    const csY = Math.cos(base.root.yaw);
    const snY = Math.sin(base.root.yaw);
    const fh = pPose.hands[hand];
    const dest = [
      destX + (supportingProp ? 0 : side * dOut * csY + dFwd * snY),
      destY + (supportingProp ? 0 : dUp),
      destZ + (supportingProp ? 0 : -side * dOut * snY + dFwd * csY),
    ];
    let pos = fh.pos;
    const riseArc = [
      side * (0.032 + bowExtra) * s * csY + (0.022 + 0.5 * bowExtra) * s * snY,
      (0.036 + 0.35 * bowExtra) * s,
      -side * (0.032 + bowExtra) * s * snY + (0.022 + 0.5 * bowExtra) * s * csY,
    ];
    const retArc = [
      side * (0.028 + bowExtra) * s * csY + (0.020 + 0.5 * bowExtra) * s * snY,
      (0.028 + 0.35 * bowExtra) * s,
      -side * (0.028 + bowExtra) * s * snY + (0.020 + 0.5 * bowExtra) * s * csY,
    ];
    if (rMode === 'rise') {
      const rc = evalCurvedReach(fh.pos, dest, rLin, {
        scale: s,
        arcOffset: riseArc,
        duration: (riseEnd - riseStart) * dur,
      });
      pos = rc.position.map((v, q) => lerp(fh.pos[q], v, w));
    } else if (rMode === 'hold') {
      pos = dest.map((v, q) => lerp(fh.pos[q], v, w));
    } else if (rMode === 'return') {
      const rc = evalCurvedReach(dest, fh.pos, rLin, {
        scale: s,
        arcOffset: retArc,
        duration: (retEnd - holdEnd) * dur,
      });
      pos = rc.position.map((v, q) => lerp(fh.pos[q], v, w));
    }

    pPose.hands[hand] = {
      ...fh,
      pos,
      floor: handFloor,
      quat: fh.quat && (1 - ee) > 1e-4 ? fh.quat.slice() : null,
      hold: fh.quat ? (1 - ee) : 0,
      swivel: lerp(fh.swivel ?? (relaxed ? -0.08 : -0.65), swTarget, ee),
      roll: lerp(fh.roll || 0, supportingProp ? 0.22 : 0.48, ee),
      shape: blendHandShape(fh.shape, inspectShape, ee),
    };
    if (otherSwAdd) {
      const oth = 1 - hand;
      pPose.hands[oth] = { ...pPose.hands[oth], swivel: (pPose.hands[oth].swivel || 0) + otherSwAdd * ee };
    }
    return pPose;
  };

  let chosenSw = defaultSwivel;
  let dOut = 0;
  let dUp = 0;
  let dFwd = 0;
  let bowExtra = 0;
  let otherSwAdd = 0;

  if (figure.garments) {
    const outl = bodyOutlineOf(figure);
    if (!outl._inspectClear) outl._inspectClear = new Map();
    const key = [
      hand, supportingProp ? 1 : 0, Math.round(distance * 100),
      Math.round(base.hips.dy * 100),
      Math.round((tgt.x - base.root.x) * 50), Math.round((tgt.y - (base.root.y || 0)) * 50), Math.round((tgt.z - base.root.z) * 50),
      Math.round((base.root.yaw || 0) * 20),
    ].join('|');
    let cached = outl._inspectClear.get(key);
    if (!cached) {
      const saved = figure.pose ? clonePose(figure.pose) : null;
      const probes = [0.21, 0.50, 0.79].map((uv) => buildAt(uv, defaultSwivel, 0, 0, 0, 0, 0));
      let sw = chooseActSwivel(figure, probes, hand, defaultSwivel, { outline: outl, includeHand: true });
      let cOut = 0, cUp = 0, cFwd = 0, cBow = 0, cOth = 0;
      const csY = Math.cos(base.root.yaw), snY = Math.sin(base.root.yaw);
      restClothes(figure, () => {
        if (!supportingProp) {
          const pHold = buildAt(0.50, sw, 0, 0, 0, 0, 0);
          figure.applyPose(pHold);
          outl.update(null, { unpressed: true });
          if (armDepth(figure, hand, { outline: outl, includeHand: true, from06: false, skipUpdate: true }) > 0.001 * s) {
            const p0 = pHold.hands[hand].pos.slice();
            clearArms(figure, pHold, { hands: [hand], outline: outl, gap: 0.008 * s, rounds: 10, swivelWeight: 0.015, maxAbduction: 44, includeHand: true });
            const dx = pHold.hands[hand].pos[0] - p0[0], dy = pHold.hands[hand].pos[1] - p0[1], dz = pHold.hands[hand].pos[2] - p0[2];
            sw = pHold.hands[hand].swivel;
            cOut = side * (dx * csY - dz * snY);
            cUp = dy;
            cFwd = dx * snY + dz * csY;
          }
        }
        // Check rise & return transit clearance and add smooth outward bow if needed.
        for (let bStep = 0; bStep <= 6; bStep++) {
          cBow = bStep * 0.016;
          let worstT = -Infinity;
          for (const uv of [0.14, 0.21, 0.28, 0.74, 0.80, 0.86]) {
            const pt = buildAt(uv, sw, cOut, cUp, cFwd, cBow, 0);
            figure.applyPose(pt);
            outl.update(null, { unpressed: true });
            worstT = Math.max(worstT, armDepth(figure, hand, { outline: outl, includeHand: true, from06: false, signed: true, skipUpdate: true }));
          }
          if (worstT <= -0.003 * s) break;
        }
        // Keep opposite arm clear if forward lean pitches the coat toward it.
        const oth = 1 - hand;
        const pHold2 = buildAt(0.50, sw, cOut, cUp, cFwd, cBow, 0);
        figure.applyPose(pHold2);
        outl.update(null, { unpressed: true });
        if (armDepth(figure, oth, { outline: outl, includeHand: true, from06: false, skipUpdate: true }) > 0.001 * s) {
          const othSw0 = pHold2.hands[oth].swivel || 0;
          clearArms(figure, pHold2, { hands: [oth], hold: [true, true], outline: outl, gap: 0.006 * s, rounds: 8, swivelWeight: 0.01, maxAbduction: 44, includeHand: true });
          cOth = (pHold2.hands[oth].swivel || 0) - othSw0;
        }
        if (saved) { figure.applyPose(saved); figure.root.updateMatrixWorld(true); }
      });
      cached = { sw, dOut: cOut, dUp: cUp, dFwd: cFwd, bowExtra: cBow, otherSwAdd: cOth };
      if (outl._inspectClear.size > 32) outl._inspectClear.clear();
      outl._inspectClear.set(key, cached);
    }
    chosenSw = cached.sw;
    dOut = cached.dOut;
    dUp = cached.dUp;
    dFwd = cached.dFwd;
    bowExtra = cached.bowExtra;
    otherSwAdd = cached.otherSwAdd;
  }

  buildAt(u, chosenSw, dOut, dUp, dFwd, bowExtra, otherSwAdd);

  if (supportingProp && reachMode === 'hold' && w >= GRIP_ENGAGE_THRESHOLD) {
    setPoseGrip(gazed, hand, {
      obj: gripObj || gripAnchor,
      hand,
      anchor: gripAnchor || gripObj,
    });
    gazed.wristLocked = true;
  } else if (supportingProp) {
    clearPoseGrip(gazed, hand);
  }
  return gazed;
}

export function applyInspectObject(figure, base, opts) {
  return figure.applyPose(poseInspectObject(figure, base, opts));
}

/**
 * Contemplative seated or standing hand-to-chin pose:
 * - Seated with `supportY`: grounds the pondering elbow cleanly atop `supportY`
 *   (`elbowGap ~ 0.000 mm`, passing `no_floating_idle_hands`), cradles the chin cleanly,
 *   and rests the opposite hand flat on `supportY` (unless already gripping a prop).
 * - Standing (`supportY == null`): cradles the chin with the pondering hand while the
 *   opposite forearm crosses gently beneath to support the pondering elbow.
 */
export function posePonderChin(
  figure,
  base,
  { hand = 0, supportY = null, weight = 1, t = 0, floor = null } = {},
) {
  const out = clonePose(base);
  const w = clamp(weight, 0, 1);
  if (w <= 0) return out;

  const d = figure.dims;
  const s = d.scale;
  const r = base.root;
  const side = hand ? 1 : -1;
  const other = 1 - hand;
  const hasSupport = supportY != null && Number.isFinite(supportY);

  // Subtle contemplative respiration (wrist-locked when grounded on desk/armrest).
  const bc = evalBreathCycle(t, { rateHz: 0.175, wristLock: hasSupport, scale: s });
  out.chestLift += bc.chestExpansion * 0.8 * w;

  let targetSpinePitch;
  let targetHeadPitch;
  let targetHeadRoll;
  let targetHeadYaw;
  if (hasSupport) {
    const shY0 = r.y + base.hips.dy + RIG.shoulderY * s;
    const chinY0 = r.y + base.hips.dy + (RIG.headY - 0.12) * s;
    const targetElbowY = supportY + 0.028 * s;
    const diffRatio = (chinY0 - targetElbowY) / s;
    const dropRatio = (shY0 - targetElbowY) / s;
    targetSpinePitch = clamp(
      0.16 + Math.max(0, diffRatio - 0.27) * 1.35 + Math.max(0, dropRatio - 0.24) * 0.45,
      0.15,
      0.38,
    );
    targetHeadPitch = -targetSpinePitch * 0.42 + 0.08 + bc.thoracicPitch * 0.2;
    targetHeadRoll = -side * 0.065;
    targetHeadYaw = side * 0.04;
  } else {
    targetSpinePitch = (base.spine.pitch || 0) + 0.06 + bc.thoracicPitch * 0.35;
    targetHeadPitch = (base.head.pitch || 0) + 0.085;
    targetHeadRoll = (base.head.roll || 0) - side * 0.07;
    targetHeadYaw = (base.head.yaw || 0) + side * 0.035;
  }

  // Build full-ponder posture (`w = 1`) first to compute exact chin & elbow targets without drift.
  const full = clonePose(base);
  full.chestLift += bc.chestExpansion * 0.8;
  full.spine.pitch = targetSpinePitch;
  full.head.pitch = targetHeadPitch;
  full.head.roll = targetHeadRoll;
  full.head.yaw = targetHeadYaw;
  full.spineDistribution = null;

  out.spine.pitch = lerp(base.spine.pitch || 0, targetSpinePitch, w);
  out.head.pitch = lerp(base.head.pitch || 0, targetHeadPitch, w);
  out.head.roll = lerp(base.head.roll || 0, targetHeadRoll, w);
  out.head.yaw = lerp(base.head.yaw || 0, targetHeadYaw, w);
  out.spineDistribution = null;

  const fkNow = evalPoseHeadAndShoulders(figure, out);
  const fkFull = evalPoseHeadAndShoulders(figure, full);
  const relaxed = isRelaxedArm(figure);

  const ponderShape = blendHandShape(HAND_PRESETS.relaxed, HAND_PRESETS.cup_cradle, 0.72);
  const ponderRoll = 0.25;
  const handFloor = hasSupport ? supportY + 0.014 * s : (floor ?? base.hands[hand].floor);
  const floorBody = handFloor != null ? (handFloor - r.y) / s : null;

  // Chin underside contact point in head-local coordinates: placed cleanly beneath and slightly
  // ahead of the jaw/chin so cupped fingertips cradle the chin without clipping head, neck, or chest.
  let chinLocal = figure.garments ? V(side * 0.056, -0.120, 0.148) : V(side * 0.045, -0.105, 0.118);
  let targetSwivel = relaxed ? 0.34 : -0.88;
  let arcOutAdd = figure.garments ? 0.055 : 0;
  let arcFwdAdd = figure.garments ? 0.075 : 0.012;
  let otherDeskOut = 0.225;
  let otherSwAdd = 0;

  const solveSupportSwivel = (cLocal) => {
    const cFullStage = cLocal.clone().applyMatrix4(fkFull.headStageMat);
    const cFullBody = cFullStage.clone().applyMatrix4(fkFull.mInv);
    const targetElbowBodyY = (supportY + 0.028 * s - r.y) / s;
    full.hands[hand].pos = cFullStage.toArray();
    const support = figure.dims.articulated ? evalPoseHeadAndShoulders(figure, full) : fkFull;
    return solveElbowSwivelForY(
      support.shoulderBody[hand],
      cFullBody,
      support.torsoQuat,
      figure.arms[hand],
      ponderRoll,
      ponderShape,
      floorBody,
      targetElbowBodyY,
      relaxed ? 0.0 : -0.02,
    );
  };

  if (hasSupport && !figure.garments) {
    targetSwivel = solveSupportSwivel(chinLocal);
  }

  const lx = Math.cos(r.yaw);
  const lz = -Math.sin(r.yaw);
  const fx = Math.sin(r.yaw);
  const fz = Math.cos(r.yaw);

  const applyPonderAt = (pDst, wVal, fkAt, cLocal, swTarget, aOut, aFwd, oDeskOut, oSwAdd) => {
    const chinSt = cLocal.clone().applyMatrix4(fkAt.headStageMat);
    const fromH = base.hands[hand];
    const arc = Math.sin(pi * wVal);
    const shH = fkAt.shoulderStage[hand];
    const r0x = fromH.pos[0] - shH.x, r0y = fromH.pos[1] - shH.y, r0z = fromH.pos[2] - shH.z;
    const r1x = chinSt.x - shH.x, r1y = chinSt.y - shH.y, r1z = chinSt.z - shH.z;
    const len0 = Math.hypot(r0x, r0y, r0z) || 1e-4;
    const len1 = Math.hypot(r1x, r1y, r1z) || 1e-4;
    const v0x = r0x / len0, v0y = r0y / len0, v0z = r0z / len0;
    const v1x = r1x / len1, v1y = r1y / len1, v1z = r1z / len1;
    const omH = Math.acos(clamp(v0x * v1x + v0y * v1y + v0z * v1z, -1, 1));
    const wArm = hasSupport ? wVal : wVal - 0.3 * wVal * (1 - wVal);
    const arcArm = Math.sin(pi * wArm);
    let dxH, dyH, dzH;
    if (omH > 1e-4 && omH < pi - 1e-4) {
      const invSin = 1 / Math.sin(omH);
      const a0 = Math.sin((1 - wArm) * omH) * invSin;
      const a1 = Math.sin(wArm * omH) * invSin;
      dxH = a0 * v0x + a1 * v1x; dyH = a0 * v0y + a1 * v1y; dzH = a0 * v0z + a1 * v1z;
    } else {
      dxH = lerp(v0x, v1x, wArm); dyH = lerp(v0y, v1y, wArm); dzH = lerp(v0z, v1z, wArm);
      const dl = Math.hypot(dxH, dyH, dzH) || 1;
      dxH /= dl; dyH /= dl; dzH /= dl;
    }
    const radH = lerp(len0, len1, wArm) + (hasSupport ? 0.024 : (figure.garments ? 0.022 : -0.022)) * s * arcArm;
    const handPos = [
      shH.x + dxH * radH + (side * lx * (hasSupport ? 0.036 + aOut * 0.5 : aOut) + fx * aFwd) * s * arcArm,
      shH.y + dyH * radH,
      shH.z + dzH * radH + (side * lz * (hasSupport ? 0.036 + aOut * 0.5 : aOut) + fz * aFwd) * s * arcArm,
    ];
    const effFloor = hasSupport
      ? fromH.floor != null
        ? lerp(fromH.floor, handFloor, wVal)
        : lerp(Math.min(fromH.pos[1], r.y + 0.35 * s), handFloor, wVal)
      : handFloor;
    const fromSw = fromH.swivel ?? (relaxed ? -0.08 : -0.72);
    const wSw = !figure.garments ? wArm
      : (relaxed && swTarget < fromSw) ? wArm * wArm * wArm
      : (1 - (1 - wVal) ** 4.0);
    const swBump = (figure.garments && hasSupport && relaxed && swTarget < fromSw) ? 0.24 * Math.sin(pi * wArm) : 0;
    const earlyOut = figure.garments && !hasSupport ? 0.042 * s * Math.sin(pi * wVal) : 0;
    pDst.hands[hand] = {
      ...fromH,
      pos: [handPos[0] + side * lx * earlyOut, handPos[1], handPos[2] + side * lz * earlyOut],
      floor: effFloor,
      quat: fromH.quat && (1 - wVal) > 1e-4 ? fromH.quat.slice() : null,
      hold: fromH.quat ? (1 - wVal) : 0,
      swivel: lerp(fromSw, swTarget, wSw) + swBump,
      elbowCarry: hasSupport || relaxed || figure.garments ? fromH.elbowCarry || 0 : glide(0, 0.6, wVal),
      elbowSpread: (fromH.elbowSpread ?? 0) * (1 - wVal),
      roll: lerp(fromH.roll || 0, ponderRoll, wVal),
      shape: blendHandShape(fromH.shape, ponderShape, wVal),
    };

    const fromOther = base.hands[other];
    if (!fromOther.grip) {
      if (hasSupport) {
        const restDesk = rootPoint(r, -side * oDeskOut * figure.build * s, supportY - r.y + 0.0005, 0.36 * s);
        const otherTargetFloor = supportY + 0.022 * s;
        const needsLift = fromOther.pos[1] < supportY - 0.02 * s;
        const otherFloor = fromOther.floor != null
          ? lerp(fromOther.floor, otherTargetFloor, wVal)
          : lerp(Math.min(fromOther.pos[1], r.y + 0.35 * s), otherTargetFloor, wVal);
        const deskSw = relaxed ? 0.14 : -0.56;
        pDst.hands[other] = {
          ...fromOther,
          pos: [
            lerp(fromOther.pos[0], restDesk[0], wVal) - side * lx * 0.035 * s * arc,
            lerp(fromOther.pos[1], restDesk[1], wVal) + (needsLift ? 0.028 * s * arc : 0),
            lerp(fromOther.pos[2], restDesk[2], wVal) - side * lz * 0.035 * s * arc,
          ],
          floor: otherFloor,
          quat: fromOther.quat && (1 - wVal) > 1e-4 ? fromOther.quat.slice() : null,
          hold: fromOther.quat ? (1 - wVal) : 0,
          swivel: lerp(fromOther.swivel ?? (relaxed ? -0.08 : -0.58), deskSw + oSwAdd, wVal),
          roll: lerp(fromOther.roll || 0, 0, wVal),
          shape: blendHandShape(fromOther.shape, HAND_PRESETS.rest_flat, wVal),
        };
      } else if (figure.garments) {
        // Keep the opposite hand naturally anchored where `base` placed it (side or lap) so it never
        // cuts through the dressed coat or thighs; only gently adjust swivel if forward pitch needs room.
        pDst.hands[other] = {
          ...fromOther,
          pos: fromOther.pos.slice(),
          quat: fromOther.quat ? fromOther.quat.slice() : null,
          swivel: (fromOther.swivel ?? (relaxed ? -0.08 : -0.72)) + oSwAdd * wVal,
        };
      } else {
        const seatedLike = base.hips.dy < d.hipStand * 0.8;
        const relaxTarget = seatedLike
          ? rootPoint(r, -side * 0.195 * figure.build * s, base.hips.dy + 0.06 * s, 0.28 * s)
          : rootPoint(r, -side * 0.212 * figure.build * s, base.hips.dy - 0.252 * s, 0.052 * s);
        const relaxShape = seatedLike ? HAND_PRESETS.rest_flat : HAND_PRESETS.relaxed;
        pDst.hands[other] = {
          ...fromOther,
          pos: [
            lerp(fromOther.pos[0], relaxTarget[0], wVal),
            lerp(fromOther.pos[1], relaxTarget[1], wVal),
            lerp(fromOther.pos[2], relaxTarget[2], wVal),
          ],
          swivel: lerp(fromOther.swivel ?? (seatedLike ? -0.58 : -0.72), seatedLike ? -0.58 : -0.72, wVal),
          roll: lerp(fromOther.roll ?? (seatedLike ? 0 : -1.32), seatedLike ? 0 : -1.32, wVal),
          shape: blendHandShape(fromOther.shape, relaxShape, wVal),
        };
      }
    }
  };

  if (figure.garments) {
    const outl = bodyOutlineOf(figure);
    if (!outl._ponderClear) outl._ponderClear = new Map();
    const key = [
      hand, hasSupport ? Math.round((supportY - r.y) * 200) : 'ns',
      Math.round(base.hips.dy * 100), Math.round((base.spine.pitch || 0) * 50),
      Math.round((base.hands[hand].pos[0] - r.x) * 50),
    ].join('|');
    let cached = outl._ponderClear.get(key);
    if (!cached) {
      const saved = figure.pose ? clonePose(figure.pose) : null;
      const headInv = new T.Matrix4();
      const headV = V();
      // Check hand & forearm clearance against head ellipsoid [0.10, 0.136, 0.11] and neck cylinder.
      const headNeckDepth = () => {
        figure.root.updateMatrixWorld(true);
        headInv.copy(figure.head.matrixWorld).invert();
        let worst = 0;
        const checkPt = (wx, wy, wz, rad) => {
          headV.set(wx, wy, wz).applyMatrix4(headInv);
          const q = Math.hypot(headV.x / 0.10, headV.y / 0.136, headV.z / 0.11);
          const dHead = (1 - q) * 0.10 * s + rad;
          if (dHead > worst) worst = dHead;
          if (headV.y >= -0.22 && headV.y <= -0.02) {
            const dNeck = (0.056 - Math.hypot(headV.x, headV.z)) * s + rad;
            if (dNeck > worst) worst = dNeck;
          }
        };
        const rig = figure.hands[hand];
        const posAttr = rig.mitt?.geometry?.attributes?.position;
        if (posAttr) {
          const mw = rig.mitt.matrixWorld;
          for (let i = 0; i < posAttr.count; i += 4) {
            headV.fromBufferAttribute(posAttr, i).applyMatrix4(mw);
            checkPt(headV.x, headV.y, headV.z, 0.002 * s);
          }
        }
        const el = figure.state.hands[hand].elbow;
        const wr = figure.state.hands[hand].wrist;
        for (let i = 1; i <= 4; i++) {
          const f = i * 0.25;
          checkPt(lerp(el.x, wr.x, f), lerp(el.y, wr.y, f), lerp(el.z, wr.z, f), 0.040 * s);
        }
        return worst;
      };

      let bestLocal = chinLocal.clone();
      let bestSw = hasSupport ? solveSupportSwivel(bestLocal) : targetSwivel;
      let bestOut = arcOutAdd;
      let bestFwd = arcFwdAdd;
      let bestDesk = otherDeskOut;
      let bestOthSw = 0;

      restClothes(figure, () => {
        // 1. Choose chin position & single elbow swivel cleanly outside trunk, head, and neck.
        let foundClean = false;
        const shifts = [
          [0, 0, 0], [0.010, 0, 0.012], [0.020, 0, 0.024], [0.032, 0, 0.036],
          [0.044, -0.008, 0.048], [0.056, -0.014, 0.060],
        ];
        let bestScore = Infinity;
        for (const [dx, dy, dz] of shifts) {
          const cTry = V(side * (0.056 + dx), -0.120 + dy, 0.148 + dz);
          const swCands = hasSupport
            ? [solveSupportSwivel(cTry)]
            : (relaxed ? [0.18, 0.30, 0.42, 0.52] : [-0.88, -0.68, -0.48, -0.28, -0.08, 0.14, 0.36]);
          for (const swTry of swCands) {
            const pTest = clonePose(full);
            applyPonderAt(pTest, 1, fkFull, cTry, swTry, bestOut, bestFwd, bestDesk, 0);
            figure.applyPose(pTest);
            outl.update(null, { unpressed: true });
            const bdSigned = armDepth(figure, hand, { outline: outl, includeHand: true, from06: false, signed: true, skipUpdate: true });
            const bd = Math.max(0, bdSigned + 0.004 * s);
            const hd = headNeckDepth();
            readArmPosture(figure, hand, _armPostureBuf);
            const badP = (_armPostureBuf.drawnIn > ARM_POSTURE_LIMITS.drawnIn && _armPostureBuf.goesOut > ARM_POSTURE_LIMITS.goesOut ? 10 : 0)
              + (_armPostureBuf.raised < ARM_POSTURE_LIMITS.raised && _armPostureBuf.level > ARM_POSTURE_LIMITS.level ? 10 : 0)
              + Math.max(0, _armPostureBuf.abduction - 42) * 0.6
              + Math.max(0, _armPostureBuf.behind - ARM_POSTURE_LIMITS.behind) * 5;
            const sc = (bd + hd) * 1000 + badP * 20 + (dx + dz) * 15 + Math.abs(swTry - (relaxed ? 0.30 : -0.68)) * 0.8;
            if (sc < bestScore) {
              bestScore = sc;
              bestLocal = cTry;
              bestSw = swTry;
            }
            if (bd <= 0 && hd <= 0.001 * s && badP === 0) {
              foundClean = true;
              break;
            }
          }
          if (foundClean) break;
        }

        // 2. Ensure the approach arc (including early lift w = 0.08..0.70) clears thigh and trunk smoothly.
        for (let stepA = 0; stepA <= 7; stepA++) {
          const aO = 0.060 + stepA * 0.022;
          const aF = 0.080 + stepA * 0.022;
          let worstArc = -Infinity;
          for (const wv of [0.025, 0.08, 0.16, 0.28, 0.48, 0.72]) {
            const pw = clonePose(base);
            pw.chestLift += bc.chestExpansion * 0.8 * wv;
            pw.spine.pitch = lerp(base.spine.pitch || 0, targetSpinePitch, wv);
            pw.head.pitch = lerp(base.head.pitch || 0, targetHeadPitch, wv);
            pw.head.roll = lerp(base.head.roll || 0, targetHeadRoll, wv);
            pw.head.yaw = lerp(base.head.yaw || 0, targetHeadYaw, wv);
            pw.spineDistribution = null;
            applyPonderAt(pw, wv, evalPoseHeadAndShoulders(figure, pw), bestLocal, bestSw, aO, aF, bestDesk, 0);
            figure.applyPose(pw);
            outl.update(null, { unpressed: true });
            worstArc = Math.max(worstArc, armDepth(figure, hand, { outline: outl, includeHand: true, from06: false, signed: true, skipUpdate: true }));
          }
          bestOut = aO;
          bestFwd = aF;
          if (worstArc <= -0.003 * s) break;
        }

        // 3. Ensure opposite arm stays clear of the trunk across the whole ponder.
        if (!base.hands[other].grip) {
          for (let stepO = 0; stepO <= 6; stepO++) {
            const tryDesk = 0.225 + (hasSupport ? stepO * 0.015 : 0);
            const trySw = stepO * (relaxed ? 0.14 : -0.10);
            let worstO = 0;
            for (const wv of [0.35, 0.70, 1.0]) {
              const pw = clonePose(base);
              pw.chestLift += bc.chestExpansion * 0.8 * wv;
              pw.spine.pitch = lerp(base.spine.pitch || 0, targetSpinePitch, wv);
              pw.head.pitch = lerp(base.head.pitch || 0, targetHeadPitch, wv);
              pw.head.roll = lerp(base.head.roll || 0, targetHeadRoll, wv);
              pw.head.yaw = lerp(base.head.yaw || 0, targetHeadYaw, wv);
              pw.spineDistribution = null;
              applyPonderAt(pw, wv, evalPoseHeadAndShoulders(figure, pw), bestLocal, bestSw, bestOut, bestFwd, tryDesk, trySw);
              figure.applyPose(pw);
              outl.update(null, { unpressed: true });
              worstO = Math.max(worstO, armDepth(figure, other, { outline: outl, includeHand: true, from06: false, skipUpdate: true }));
            }
            bestDesk = tryDesk;
            bestOthSw = trySw;
            if (worstO <= 0.001 * s) break;
          }
        }
        if (saved) { figure.applyPose(saved); figure.root.updateMatrixWorld(true); }
      });

      cached = {
        chinLocal: bestLocal.toArray(),
        swivel: bestSw,
        arcOut: bestOut,
        arcFwd: bestFwd,
        otherDeskOut: bestDesk,
        otherSwAdd: bestOthSw,
      };
      if (outl._ponderClear.size > 32) outl._ponderClear.clear();
      outl._ponderClear.set(key, cached);
    }
    chinLocal = V(cached.chinLocal[0], cached.chinLocal[1], cached.chinLocal[2]);
    targetSwivel = cached.swivel;
    arcOutAdd = cached.arcOut;
    arcFwdAdd = cached.arcFwd;
    otherDeskOut = cached.otherDeskOut;
    otherSwAdd = cached.otherSwAdd;
  }

  applyPonderAt(out, w, fkNow, chinLocal, targetSwivel, arcOutAdd, arcFwdAdd, otherDeskOut, otherSwAdd);
  if (hasSupport) out.wristLocked = true;
  return out;
}

export function applyPonderChin(figure, base, opts) {
  return figure.applyPose(posePonderChin(figure, base, opts));
}

/**
 * Natural, grounded explanatory/lecturing gesture: open-palm lift from rest/desk ->
 * calm sweeping arc -> gentle return to grounded rest strictly within `<= 3.0 s`
 * (never tripping prolonged hover limits) with peak arm velocity `<= 2.5 deg/f`.
 */
export function poseGestureExplain(
  figure,
  base,
  { t, startTime = 0, duration = 3.2, hand = 0, emphasis = 0.6, side = 1, deskY = null } = {},
) {
  const out = clonePose(base);
  const d = figure.dims;
  const s = d.scale;
  const r = base.root;
  const handSide = hand ? 1 : -1;
  const arcDir = handSide * (side >= 0 ? 1 : -1);
  const emp = clamp(emphasis, 0.1, 1.0);
  const hasDesk = deskY != null && Number.isFinite(deskY);

  // Ensure seated/desk resting hands stay grounded on `deskY` whenever a desk datum is supplied.
  if (hasDesk) {
    for (let i = 0; i < 2; i++) {
      const h = out.hands[i];
      if (!h.grip && Math.abs(h.pos[1] - deskY) > 0.003 * s) {
        const sd = i ? 1 : -1;
        out.hands[i] = {
          ...h,
          pos: rootPoint(r, sd * 0.2 * figure.build * s, deskY - r.y + 0.0005, 0.33 * s),
          floor: deskY + 0.032 * s,
          shape: HAND_PRESETS.rest_flat,
        };
      } else if (h.floor == null) {
        out.hands[i] = { ...h, floor: deskY + 0.032 * s };
      }
    }
  }

  // Cap active ungrounded gesture window strictly <= 2.85 s (well inside 3.0 s / 3.5 s limits)
  // centered inside `[startTime, startTime + duration]`.
  const totalDur = Math.max(0.8, duration);
  const activeDur = Math.min(totalDur, 2.85);
  const pad = 0.5 * (totalDur - activeDur);
  const t0 = startTime + pad;
  const t1 = t0 + activeDur;
  if (t <= t0 || t >= t1) return out;

  const u = clamp((t - t0) / activeDur, 0, 1);
  const liftW = u < 0.36 ? glide(0, 0.36, u) : u <= 0.68 ? 1 : 1 - glide(0.68, 1, u);
  const sweepW = glide(0.22, 0.78, u);
  const beat = 0.016 * emp * s * Math.sin(tau * u) * liftW;

  const restHand = out.hands[hand];
  const baseY = hasDesk ? deskY : base.hips.dy + 0.1 * s;
  const liftY = Math.min(
    d.shoulderHeight - 0.04 * s,
    Math.max(baseY + (0.12 + 0.08 * emp) * s, base.hips.dy + (0.16 + 0.07 * emp) * s),
  );
  const apexA = rootPoint(
    r,
    (handSide * 0.21 + arcDir * 0.055 * emp) * figure.build * s,
    liftY - r.y + beat,
    (base.hips.dz || 0) + (0.29 + 0.06 * emp) * s,
  );
  const apexB = rootPoint(
    r,
    (handSide * 0.23 + arcDir * 0.135 * emp) * figure.build * s,
    liftY - r.y - 0.022 * emp * s + beat,
    (base.hips.dz || 0) + (0.32 + 0.04 * emp) * s,
  );
  const arcTarget = [
    lerp(apexA[0], apexB[0], sweepW),
    lerp(apexA[1], apexB[1], sweepW),
    lerp(apexA[2], apexB[2], sweepW),
  ];

  // Subtle coordinated torso/head emphasis without shifting planted feet or opposite hand.
  out.spine.yaw = (out.spine.yaw || 0) + arcDir * 0.05 * emp * liftW;
  out.spine.pitch = (out.spine.pitch || 0) + 0.028 * emp * liftW;
  out.head.yaw = (out.head.yaw || 0) + arcDir * 0.038 * emp * liftW;
  out.head.pitch = (out.head.pitch || 0) - 0.018 * emp * liftW;
  out.spineDistribution = null;

  // Clamp arcTarget comfortably inside arm reach after torso update.
  const fk = evalPoseHeadAndShoulders(figure, out);
  const sh = fk.shoulderStage[hand];
  const dx = arcTarget[0] - sh.x;
  const dy = arcTarget[1] - sh.y;
  const dz = arcTarget[2] - sh.z;
  const dist = Math.hypot(dx, dy, dz);
  const maxR = d.armReach * 0.84;
  if (dist > maxR && dist > 1e-5) {
    const k = maxR / dist;
    arcTarget[0] = sh.x + dx * k;
    arcTarget[1] = sh.y + dy * k;
    arcTarget[2] = sh.z + dz * k;
  }

  const lx = Math.cos(r.yaw);
  const lz = -Math.sin(r.yaw);
  const relaxed = isRelaxedArm(figure);
  let targetSw = relaxed ? 0.14 : -0.60;
  let dOut = 0;
  let dFwd = 0;
  if (figure.garments) {
    const outl = bodyOutlineOf(figure);
    if (!outl._explainClear) outl._explainClear = new Map();
    const key = [hand, Math.round(emp * 20), side >= 0 ? 1 : -1, hasDesk ? Math.round((deskY - r.y) * 100) : 'nd', Math.round(base.hips.dy * 100)].join('|');
    let cached = outl._explainClear.get(key);
    if (!cached) {
      const makeProbe = (uP, swP) => {
        const lw = uP < 0.36 ? glide(0, 0.36, uP) : uP <= 0.68 ? 1 : 1 - glide(0.68, 1, uP);
        const swW = glide(0.22, 0.78, uP);
        const p = clonePose(out);
        const aT = [lerp(apexA[0], apexB[0], swW), lerp(apexA[1], apexB[1], swW), lerp(apexA[2], apexB[2], swW)];
        const tB = Math.sin(pi * lw) * 0.022 * s;
        p.hands[hand] = {
          ...restHand,
          pos: [
            lerp(restHand.pos[0], aT[0], lw) + arcDir * lx * tB,
            lerp(restHand.pos[1], aT[1], lw) + tB * 0.65,
            lerp(restHand.pos[2], aT[2], lw) + arcDir * lz * tB,
          ],
          floor: hasDesk ? deskY + 0.032 * s : restHand.floor,
          quat: restHand.quat && (1 - lw) > 1e-4 ? restHand.quat.slice() : null,
          hold: restHand.quat ? (1 - lw) : 0,
          swivel: lerp(restHand.swivel ?? (relaxed ? -0.08 : -0.65), swP, lw),
          roll: lerp(restHand.roll || 0, 0.85 * emp, lw),
          shape: blendHandShape(restHand.shape, HAND_PRESETS.open_gesture, lw),
        };
        return p;
      };
      const probes = [0.22, 0.50, 0.78].map((up) => makeProbe(up, targetSw));
      let bestSw = chooseActSwivel(figure, probes, hand, targetSw, { outline: outl, includeHand: true });
      let cOut = 0, cFwd = 0;
      const saved = figure.pose ? clonePose(figure.pose) : null;
      const sn = Math.sin(r.yaw);
      restClothes(figure, () => {
        const pMid = makeProbe(0.50, bestSw);
        figure.applyPose(pMid);
        outl.update(null, { unpressed: true });
        if (armDepth(figure, hand, { outline: outl, includeHand: true, from06: false, skipUpdate: true }) > 0.001 * s) {
          const p0 = pMid.hands[hand].pos.slice();
          clearArms(figure, pMid, { hands: [hand], outline: outl, gap: 0.008 * s, rounds: 8, swivelWeight: 0.015, maxAbduction: 44, includeHand: true });
          const dx = pMid.hands[hand].pos[0] - p0[0], dz = pMid.hands[hand].pos[2] - p0[2];
          bestSw = pMid.hands[hand].swivel;
          cOut = handSide * (dx * lx - dz * sn);
          cFwd = dx * sn + dz * lx;
        }
        if (saved) { figure.applyPose(saved); figure.root.updateMatrixWorld(true); }
      });
      cached = { sw: bestSw, dOut: cOut, dFwd: cFwd };
      if (outl._explainClear.size > 32) outl._explainClear.clear();
      outl._explainClear.set(key, cached);
    }
    targetSw = cached.sw;
    dOut = cached.dOut;
    dFwd = cached.dFwd;
  }

  const sn = Math.sin(r.yaw);
  const transitBow = Math.sin(pi * liftW) * 0.022 * s;
  out.hands[hand] = {
    ...restHand,
    pos: [
      lerp(restHand.pos[0], arcTarget[0], liftW) + arcDir * lx * transitBow + (handSide * dOut * lx + dFwd * sn) * liftW,
      lerp(restHand.pos[1], arcTarget[1], liftW) + transitBow * 0.65,
      lerp(restHand.pos[2], arcTarget[2], liftW) + arcDir * lz * transitBow + (-handSide * dOut * sn + dFwd * lx) * liftW,
    ],
    floor: hasDesk ? deskY + 0.032 * s : restHand.floor,
    quat: restHand.quat && (1 - liftW) > 1e-4 ? restHand.quat.slice() : null,
    hold: restHand.quat ? (1 - liftW) : 0,
    swivel: lerp(restHand.swivel ?? (relaxed ? -0.08 : -0.65), targetSw, liftW),
    roll: lerp(restHand.roll || 0, 0.85 * emp, liftW),
    shape: blendHandShape(restHand.shape, HAND_PRESETS.open_gesture, liftW),
  };
  return out;
}

export function applyGestureExplain(figure, base, opts) {
  return figure.applyPose(poseGestureExplain(figure, base, opts));
}

/**
 * Organic balcony/bench/console lean with subtle hip weight shift, gentle torso pitch,
 * wrist-locked breathing, and both palms resting squarely atop `railY` (`0.000 mm` slip).
 */
export function poseLeanRail(
  figure,
  base,
  { railPos = null, railY = null, weight = 1, t = 0, handSpan = null, floor = null } = {},
) {
  const out = clonePose(base);
  const w = clamp(weight, 0, 1);
  if (w <= 0) return out;

  const d = figure.dims;
  const s = d.scale;
  const r = base.root;
  const sn = Math.sin(r.yaw);
  const cs = Math.cos(r.yaw);
  const lx = cs;
  const lz = -sn;

  let railCenter;
  if (railPos) {
    const rp = resolveStageTarget(figure, railPos, V());
    railCenter = rp ? [rp.x, rp.y, rp.z] : rootPoint(r, 0, 1.02 * s, 0.36 * s);
  } else {
    railCenter = rootPoint(r, 0, 1.02 * s, 0.36 * s);
  }
  const topY =
    railY != null && Number.isFinite(railY)
      ? railY
      : Array.isArray(railPos) && railPos.length >= 3
        ? railPos[1]
        : railPos?.y != null && Number.isFinite(railPos.y)
          ? railPos.y
          : r.y + 1.02 * s;

  // Determine natural forward lean adapted to rail/console height relative to shoulder height.
  const dropRatio = (d.shoulderHeight - (topY - r.y)) / s;
  const leanPitch = clamp(0.11 + Math.max(0, dropRatio - 0.16) * 0.82, 0.1, 0.54);

  // Subtle living hip weight shift + wrist-locked asymmetric respiration (`0.000 mm` palm slip).
  const bc = evalBreathCycle(t, { rateHz: 0.18, wristLock: true, scale: s });
  const weightShift = 0.014 * s * Math.sin(tau * 0.055 * t) * w;
  const forwardHipShift = clamp(Math.max(0, dropRatio - 0.32) * 0.09, 0, 0.045) * s * w;
  const kneeSoften = clamp(Math.max(0, dropRatio - 0.45) * 0.08, 0, 0.032) * s * w;

  out.hips.dx = (base.hips.dx || 0) + weightShift;
  out.hips.dz = (base.hips.dz || 0) + forwardHipShift;
  out.hips.dy = (base.hips.dy || d.hipRest) - kneeSoften;
  // Ensure pelvis height respects leg-reach ceiling during forward hip shift (0.000 mm soleErr).
  {
    const maxShift = Math.hypot(out.hips.dx, out.hips.dz);
    const maxHipY = d.ankle + Math.sqrt(Math.max(0.01 * s * s, d.legStand ** 2 - maxShift * maxShift));
    if (out.hips.dy > maxHipY) out.hips.dy = maxHipY;
  }

  out.chestLift += bc.chestExpansion * w;
  out.spine.pitch = lerp(base.spine.pitch || 0, leanPitch + bc.thoracicPitch * 0.4, w);
  out.spine.roll = (base.spine.roll || 0) - 0.018 * Math.sin(tau * 0.055 * t) * w;
  out.head.pitch = lerp(base.head.pitch || 0, -leanPitch * 0.54 + 0.018 * Math.sin(tau * 0.07 * t), w);
  out.head.yaw = (base.head.yaw || 0) + 0.045 * Math.sin(tau * 0.042 * t + 0.6) * w;
  out.spineDistribution = null;

  // Resolve rail center in figure-local XZ, keeping hands comfortably reachable along the rail.
  const relX = railCenter[0] - r.x;
  const relZ = railCenter[2] - r.z;
  const latLocal = relX * lx + relZ * lz;
  const fwdLocal = relX * sn + relZ * cs;
  const effFwd = clamp(fwdLocal > 0.08 * s ? fwdLocal : 0.36 * s, 0.22 * s, 0.48 * s);
  const effLat = clamp(latLocal, -0.14 * s, 0.14 * s);
  const halfSpan = (handSpan ?? 0.21) * figure.build * s;
  const handFloor = floor ?? topY + 0.014 * s;
  const arc = Math.sin(pi * w);

  const fk = evalPoseHeadAndShoulders(figure, out);

  for (let i = 0; i < 2; i++) {
    const side = i ? 1 : -1;
    const fromH = base.hands[i];
    const palm = rootPoint(r, effLat + side * halfSpan, topY - r.y + 0.0005, effFwd);

    // Verify palm sits within arm reach (preserving exact `topY + 0.0005` height on the rail).
    const sh = fk.shoulderStage[i];
    const dy = palm[1] - sh.y;
    const dx = palm[0] - sh.x;
    const dz = palm[2] - sh.z;
    const maxR = d.armReach * 0.96;
    const maxHorizSq = Math.max(0.01 * s * s, maxR * maxR - dy * dy);
    const horiz = Math.hypot(dx, dz);
    if (horiz * horiz > maxHorizSq && horiz > 1e-5) {
      const k = Math.sqrt(maxHorizSq) / horiz;
      palm[0] = sh.x + dx * k;
      palm[2] = sh.z + dz * k;
    }

    // Adapt outward swivel smoothly for higher rails (shorter heights) so elbows clear
    // `railY` organically without abrupt floor-plane flips, and ramp `floor` linearly with `w`.
    const targetSwivel = -0.58 - clamp((0.36 - dropRatio) * 0.55, 0, 0.32);
    const restFloor = Math.min(fromH.pos[1] + 0.12 * s, handFloor);
    const effFloor = fromH.floor != null ? lerp(fromH.floor, handFloor, w) : lerp(restFloor, handFloor, w);

    out.hands[i] = {
      ...fromH,
      pos: [
        lerp(fromH.pos[0], palm[0], w) + side * lx * 0.02 * s * arc,
        lerp(fromH.pos[1], palm[1], w) + 0.028 * s * arc,
        lerp(fromH.pos[2], palm[2], w) + side * lz * 0.02 * s * arc,
      ],
      floor: effFloor,
      swivel: lerp(fromH.swivel ?? -0.65, targetSwivel, w),
      roll: lerp(fromH.roll || 0, 0, w),
      shape: blendHandShape(fromH.shape, HAND_PRESETS.rest_flat, w),
    };
  }
  out.wristLocked = true;
  return out;
}

export function applyLeanRail(figure, base, opts) {
  return figure.applyPose(poseLeanRail(figure, base, opts));
}

/**
 * Curved reach to a book cover edge, smooth opening/closing arc driving
 * `book.userData.api?.setCoverOpen?.(val)`, automatic grip binding strictly while
 * engaged (`u in [0.22, 0.78]`), and clean release.
 */
// Self-paced time of the whole action; paces the fingers of articulated hands.
const BOOK_SECONDS = 3.5;

export function poseOpenCloseBook(
  figure,
  base,
  { book, hand = 0, u, mode = 'open', floor = null } = {},
) {
  const stage = figure.root.parent;
  const s = figure.dims.scale;
  const uc = clamp(u, 0, 1);
  const isClose = mode === 'close';

  const driveProg = evalCosCruise(clamp((uc - 0.22) / 0.56, 0, 1), 0.32);
  const coverVal = isClose ? 1 - driveProg : driveProg;
  const engaged = uc >= 0.22 && uc <= 0.78;

  // Always drive `setCoverOpen` unconditionally so reverse/shuffled seeks stay bit-exact.
  if (typeof book?.userData?.api?.setCoverOpen === 'function') {
    book.userData.api.setCoverOpen(coverVal);
  }
  if (book?.isObject3D) {
    book.updateWorldMatrix(true, true);
  }

  const info = book?.userData?.info || {};
  const coverAnchor =
    book?.userData?.anchors?.coverEdge ||
    book?.userData?.anchors?.coverGrip ||
    book?.userData?.anchors?.frontCover ||
    null;

  const evalCoverEdge = (val) => {
    if (coverAnchor?.isObject3D) {
      if (val !== coverVal && typeof book?.userData?.api?.setCoverOpen === 'function') {
        book.userData.api.setCoverOpen(val);
        book.updateWorldMatrix(true, true);
      }
      const p = stagePointOf(stage, coverAnchor, V());
      if (val !== coverVal && typeof book?.userData?.api?.setCoverOpen === 'function') {
        book.userData.api.setCoverOpen(coverVal);
        book.updateWorldMatrix(true, true);
      }
      return { point: p.toArray(), anchor: coverAnchor, localPoint: null };
    }
    const coverW = info.coverWidth ?? info.pageWidth ?? 0.2;
    const topY = info.coverTop ?? info.pageTop ?? info.height ?? 0.032;
    const spineX = info.spineX ?? (info.pageWidth ? 0 : -coverW * 0.5);
    const edgeR = info.edgeRadius ?? coverW * 0.78;
    const edgeZ = info.coverGripZ ?? 0.035;
    const theta = clamp(val, 0, 1) * pi;
    const lx = spineX + edgeR * Math.cos(theta);
    const ly = topY + 0.002 + edgeR * Math.sin(theta);
    const lz = edgeZ;
    const localPt = [lx, ly, lz];
    const p = V(lx, ly, lz);
    if (book?.isObject3D) {
      book.localToWorld(p);
      if (stage) stage.worldToLocal(p);
    }
    return { point: p.toArray(), anchor: book?.isObject3D ? book : null, localPoint: localPt };
  };

  const out = clonePose(base);
  const fromHand = base.hands[hand];
  const handFloor = floor ?? fromHand.floor;
  const engageEnv = glide(0, 0.22, uc) * (1 - glide(0.78, 1, uc));

  const currentEdge = evalCoverEdge(coverVal);
  let pos = fromHand.pos;
  let handShape = fromHand.shape;
  let swivel = fromHand.swivel ?? -0.62;

  let pendingGrip = null;
  if (uc <= 0 || uc >= 1) {
    pendingGrip = null;
  } else if (uc < 0.22) {
    const aU = uc / 0.22;
    const q = evalCosCruise(aU, 0.32);
    const psi = 64 * (q * (1 - q)) ** 3;
    const bowSide = hand ? -1 : 1;
    pos = [
      lerp(fromHand.pos[0], currentEdge.point[0], q) + bowSide * 0.015 * s * psi,
      lerp(fromHand.pos[1], currentEdge.point[1], q) + 0.026 * s * psi,
      lerp(fromHand.pos[2], currentEdge.point[2], q),
    ];
    const closeW = glide(0.62, 1, aU);
    handShape = reachHandShape(fromHand.shape, HAND_PRESETS.book_hold, {
      openW: glide(0, 0.55, aU) * (1 - closeW) * 0.85, closeW, u: aU, seconds: 0.22 * BOOK_SECONDS,
    });
    swivel = lerp(fromHand.swivel ?? -0.62, -0.58, q);
    pendingGrip = null;
  } else if (engaged) {
    pos = currentEdge.point.slice();
    handShape = HAND_PRESETS.book_hold;
    swivel = -0.58;
    if (currentEdge.anchor) {
      pendingGrip = {
        obj: book || currentEdge.anchor,
        hand,
        anchor: currentEdge.anchor,
      };
      if (currentEdge.localPoint) pendingGrip.localPoint = currentEdge.localPoint.slice();
    }
  } else {
    const rU = (uc - 0.78) / 0.22;
    const q = evalCosCruise(rU, 0.32);
    const psi = 64 * (q * (1 - q)) ** 3;
    const bowSide = hand ? -1 : 1;
    pos = [
      lerp(currentEdge.point[0], fromHand.pos[0], q) + bowSide * 0.014 * s * psi,
      lerp(currentEdge.point[1], fromHand.pos[1], q) + 0.024 * s * psi,
      lerp(currentEdge.point[2], fromHand.pos[2], q),
    ];
    handShape = reachHandShape(HAND_PRESETS.book_hold, fromHand.shape, {
      openW: glide(0, 0.4, rU), closeW: glide(0.45, 1, rU), u: rU, seconds: 0.22 * BOOK_SECONDS, peak: 0.4,
    });
    swivel = lerp(-0.58, fromHand.swivel ?? -0.62, q);
    pendingGrip = null;
  }

  out.hands[hand] = {
    ...fromHand,
    pos,
    floor: handFloor,
    swivel,
    shape: handShape,
  };
  if (pendingGrip) {
    setPoseGrip(out, hand, pendingGrip);
  } else {
    clearPoseGrip(out, hand);
  }
  out.head.pitch = (base.head.pitch || 0) + 0.055 * engageEnv;
  out.spine.pitch = (base.spine.pitch || 0) + 0.035 * engageEnv;
  out.spineDistribution = null;
  out.coverOpen = coverVal;
  out.coverMode = mode;
  return out;
}

export function applyOpenCloseBook(figure, base, opts) {
  return figure.applyPose(poseOpenCloseBook(figure, base, opts));
}

/**
 * Continuous deterministic contemplative pacing between `from` and `to` using
 * `planTurnWalkTurn` (cephalocaudal 180 ms head lead, 100 ms thorax lead, planted-pivot
 * turns, `0` crab walk, `0.000 mm` foot slip) interleaved with `standing_contemplative`
 * pauses at each turnaround.
 */
export function planPaceLoop(
  figure,
  {
    from,
    to,
    startFrame,
    endFrame,
    pauseFrames = 90,
    fps = 60,
    floorY = 0,
    walkSpeed = null,
    turnDuration = 1.9,
  },
) {
  const d = figure.dims;
  const s = d.scale;
  const fPt = Array.isArray(from) ? [from[0], from.length === 2 ? from[1] : from[2]] : [from.x, from.z];
  const tPt = Array.isArray(to) ? [to[0], to.length === 2 ? to[1] : to[2]] : [to.x, to.z];
  const dx = tPt[0] - fPt[0];
  const dz = tPt[1] - fPt[1];
  const dist = Math.hypot(dx, dz);
  const pauseF = Math.max(0, Math.round(pauseFrames));

  if (dist < 1e-4 || endFrame <= startFrame) {
    const restBase = figure.restPose({ x: fPt[0], y: floorY, z: fPt[1], yaw: 0 });
    const pose = (frameRaw) => {
      const frame = clamp(frameRaw, startFrame, Math.max(startFrame, endFrame));
      return poseIdle(figure, restBase, 'standing_contemplative', frame / fps);
    };
    return {
      pose,
      poseAtTime: (tSec) => pose(tSec * fps),
      startFrame,
      endFrame,
      startPose: () => pose(startFrame),
      endPose: () => pose(endFrame),
      legs: [],
      totalLegs: 0,
      cycleFrames: 0,
    };
  }

  const yawFwd = Math.atan2(dx, dz);
  const yawBack = wrapAngle(yawFwd + pi);
  const speed = walkSpeed != null ? clamp(walkSpeed, 0.45, 1.8) : 1.02 * Math.sqrt(s);
  const preTurnSec = 0.25; // Exceeds 180 ms head lead so pause->turn seam is C2-exact.
  const settleSec = 0.20;  // Exceeds 120 ms coat-tail lag so walk->pause seam is C2-exact.
  const turnSec = Math.max(0.9, turnDuration);
  const walkSec = Math.max(0.5, dist / speed);

  const preTurnF = Math.round(preTurnSec * fps);
  const settleF = Math.round(settleSec * fps);
  const turnF = Math.round(turnSec * fps);
  const walkF = Math.max(Math.round(0.5 * fps), Math.round(walkSec * fps));

  const segments = [];
  let cursor = startFrame;
  let legIdx = 0;

  while (cursor < endFrame || segments.length === 0) {
    const isForward = legIdx % 2 === 0;
    const isFirst = legIdx === 0;
    const origin = isForward ? fPt : tPt;
    const prevYaw = isForward ? (isFirst ? yawFwd : yawBack) : yawFwd;
    const legYaw = isForward ? yawFwd : yawBack;
    const hasTurn1 = !isFirst;

    const legPreF = hasTurn1 ? preTurnF : 0;
    const legTurnF = hasTurn1 ? turnF : 0;
    const legDurF = legPreF + legTurnF + walkF + settleF;

    const cfg = {
      startPos: [origin[0], floorY, origin[1]],
      startYaw: prevYaw,
      walkYaw: legYaw,
      endYaw: legYaw,
      walkDist: dist,
      walkSpeed: dist / (walkF / fps),
      tStart: legPreF / fps,
      turn1Duration: legTurnF / fps,
      walkDuration: walkF / fps,
      turn2Duration: 0,
      floorY,
    };
    const twtPlan = planTurnWalkTurn(figure, cfg, { fps });
    const legStart = cursor;
    const legEnd = cursor + legDurF;
    segments.push({
      kind: 'leg',
      legIdx,
      start: legStart,
      end: legEnd,
      plan: twtPlan,
      endTimeSec: legDurF / fps,
    });
    cursor = legEnd;
    legIdx++;

    if (pauseF > 0 && cursor < endFrame) {
      const pauseBase = twtPlan.poseAtTime(legDurF / fps);
      segments.push({
        kind: 'pause',
        legIdx,
        start: cursor,
        end: cursor + pauseF,
        base: pauseBase,
      });
      cursor += pauseF;
    }
  }

  function evalPausePose(seg, frame) {
    const dur = Math.max(1, seg.end - seg.start);
    const localF = clamp(frame - seg.start, 0, dur);
    const fadeF = Math.min(24, dur * 0.35);
    const env = glide(0, fadeF, localF) * (1 - glide(dur - fadeF, dur, localF));
    if (env <= 1e-6) return clonePose(seg.base);
    const prof = evalIdleProfile('standing_contemplative', frame / fps, {
      seed: figure.name,
      scale: s,
      amp: env,
    });
    const out = clonePose(seg.base);
    out.spine.pitch += prof.torso.pitch * env;
    out.spine.yaw += prof.torso.yaw * env;
    out.spine.roll += prof.torso.roll * env;
    out.head.pitch += prof.head.pitch * env;
    out.head.yaw += prof.head.yaw * env;
    out.head.roll += prof.head.roll * env;
    out.chestLift += (prof.torso.chestLift + (prof.shoulderBreath || 0) * 0.35) * env;
    out.shoulderBreath += (prof.shoulderBreath || 0) * env;
    out.hips.dx += prof.weightShift * env;
    out.spineDistribution = null;
    // Keep pelvis safely inside leg-reach ceiling during subtle lateral weight shift.
    const maxShift = Math.hypot(out.hips.dx, out.hips.dz || 0);
    const maxHipY = d.ankle + Math.sqrt(Math.max(0.01 * s * s, d.legStand ** 2 - maxShift * maxShift));
    if (out.hips.dy > maxHipY) out.hips.dy = maxHipY;
    return out;
  }

  function pose(frameRaw) {
    const frame = clamp(frameRaw, startFrame, endFrame);
    let seg = segments[segments.length - 1];
    for (let i = 0; i < segments.length; i++) {
      if (frame < segments[i].end || i === segments.length - 1) {
        seg = segments[i];
        break;
      }
    }
    if (seg.kind === 'leg') {
      const localT = clamp((frame - seg.start) / fps, 0, seg.endTimeSec);
      return seg.plan.poseAtTime(localT);
    }
    return evalPausePose(seg, frame);
  }

  const fullLegF = preTurnF + turnF + walkF + settleF + pauseF;
  return {
    pose,
    poseAtTime: (tSec) => pose(tSec * fps),
    startFrame,
    endFrame,
    startPose: () => pose(startFrame),
    endPose: () => pose(endFrame),
    legs: segments.filter((seg) => seg.kind === 'leg'),
    totalLegs: legIdx,
    cycleFrames: fullLegF * 2,
  };
}

export function applyPaceLoop(figure, plan, frame) {
  return figure.applyPose(plan.pose(frame));
}

// ── Phase Chaining: Bollo Overshoot-Free Quintic Inertialization ────────────

function addInertialScalar(dstVal, srcCut, srcPrev, dstCut, dstNext, dtStep, dur, elapsed) {
  const x0 = srcCut - dstCut;
  if (Math.abs(x0) < 1e-10) return dstVal;
  const vSrc = (srcCut - srcPrev) / dtStep;
  const vDst = (dstNext - dstCut) / dtStep;
  return dstVal + evalQuinticInertialize(x0, vSrc - vDst, dur, elapsed);
}

function addInertialAngle(dstVal, srcCut, srcPrev, dstCut, dstNext, dtStep, dur, elapsed) {
  const x0 = wrapAngle(srcCut - dstCut);
  if (Math.abs(x0) < 1e-10) return dstVal;
  const vSrc = wrapAngle(srcCut - srcPrev) / dtStep;
  const vDst = wrapAngle(dstNext - dstCut) / dtStep;
  return dstVal + evalQuinticInertialize(x0, vSrc - vDst, dur, elapsed);
}

function inertializePose(dstNow, srcCut, srcPrev, dstCut, dstNext, dtStep, dur, elapsed) {
  const out = clonePose(dstNow);
  const sc = (dv, a, ap, b, bn) => addInertialScalar(dv, a || 0, ap || 0, b || 0, bn || 0, dtStep, dur, elapsed);
  const an = (dv, a, ap, b, bn) => addInertialAngle(dv, a || 0, ap || 0, b || 0, bn || 0, dtStep, dur, elapsed);

  out.root.x = sc(dstNow.root.x, srcCut.root.x, srcPrev.root.x, dstCut.root.x, dstNext.root.x);
  out.root.y = sc(dstNow.root.y, srcCut.root.y, srcPrev.root.y, dstCut.root.y, dstNext.root.y);
  out.root.z = sc(dstNow.root.z, srcCut.root.z, srcPrev.root.z, dstCut.root.z, dstNext.root.z);
  out.root.yaw = an(dstNow.root.yaw, srcCut.root.yaw, srcPrev.root.yaw, dstCut.root.yaw, dstNext.root.yaw);

  out.hips.dx = sc(dstNow.hips.dx, srcCut.hips.dx, srcPrev.hips.dx, dstCut.hips.dx, dstNext.hips.dx);
  out.hips.dy = sc(dstNow.hips.dy, srcCut.hips.dy, srcPrev.hips.dy, dstCut.hips.dy, dstNext.hips.dy);
  out.hips.dz = sc(dstNow.hips.dz, srcCut.hips.dz, srcPrev.hips.dz, dstCut.hips.dz, dstNext.hips.dz);
  out.hips.pitch = an(dstNow.hips.pitch, srcCut.hips.pitch, srcPrev.hips.pitch, dstCut.hips.pitch, dstNext.hips.pitch);
  out.hips.yaw = an(dstNow.hips.yaw, srcCut.hips.yaw, srcPrev.hips.yaw, dstCut.hips.yaw, dstNext.hips.yaw);
  out.hips.roll = an(dstNow.hips.roll, srcCut.hips.roll, srcPrev.hips.roll, dstCut.hips.roll, dstNext.hips.roll);

  for (const key of ['pitch', 'yaw', 'roll']) {
    out.spine[key] = an(dstNow.spine[key], srcCut.spine[key], srcPrev.spine[key], dstCut.spine[key], dstNext.spine[key]);
    out.head[key] = an(dstNow.head[key], srcCut.head[key], srcPrev.head[key], dstCut.head[key], dstNext.head[key]);
  }
  out.chestLift = sc(dstNow.chestLift, srcCut.chestLift, srcPrev.chestLift, dstCut.chestLift, dstNext.chestLift);
  out.shoulderBreath = sc(out.shoulderBreath, srcCut.shoulderBreath, srcPrev.shoulderBreath,
    dstCut.shoulderBreath, dstNext.shoulderBreath);
  // Decay the segment offsets too: dropping an explicit distribution here snaps the head when the seam ends.
  out.spineDistribution = null;
  if (dstNow.spineDistribution || srcCut.spineDistribution) {
    const [now, cut, prev, dst, next] = [dstNow, srcCut, srcPrev, dstCut, dstNext].map((p) => materializeSpineDistribution(p));
    for (const seg of ['lumbar', 'thoracic', 'cervical']) {
      for (const key of ['pitch', 'yaw', 'roll']) {
        now[seg][key] = an(now[seg][key], cut[seg][key], prev[seg][key], dst[seg][key], next[seg][key]);
      }
    }
    out.spineDistribution = now;
  }
  out.garmentLag = inertializeGarmentLag(
    dstNow.garmentLag,
    srcCut.garmentLag,
    srcPrev.garmentLag,
    dstCut.garmentLag,
    dstNext.garmentLag,
    (dv, a, ap, b, bn) => sc(dv, a, ap, b, bn),
    dur,
    null,
  );

  const shapeBlend = glide(0, dur, elapsed);
  for (let i = 0; i < 2; i++) {
    const sf = srcCut.feet[i];
    const sfp = srcPrev.feet[i];
    const df = dstCut.feet[i];
    const dfn = dstNext.feet[i];
    const nf = dstNow.feet[i];
    const gap = Math.hypot(sf.pos[0] - df.pos[0], sf.pos[1] - df.pos[1], sf.pos[2] - df.pos[2]);
    if (gap > 1e-6) {
      out.feet[i].pos = [
        sc(nf.pos[0], sf.pos[0], sfp.pos[0], df.pos[0], dfn.pos[0]),
        sc(nf.pos[1], sf.pos[1], sfp.pos[1], df.pos[1], dfn.pos[1]),
        sc(nf.pos[2], sf.pos[2], sfp.pos[2], df.pos[2], dfn.pos[2]),
      ];
      out.feet[i].planted = false;
    }
    out.feet[i].yaw = an(nf.yaw, sf.yaw, sfp.yaw, df.yaw, dfn.yaw);
    out.feet[i].pitch = an(nf.pitch, sf.pitch, sfp.pitch, df.pitch, dfn.pitch);
    out.feet[i].toeBend = sc(nf.toeBend, sf.toeBend, sfp.toeBend, df.toeBend, dfn.toeBend);

    const sh = srcCut.hands[i];
    const shp = srcPrev.hands[i];
    const dh = dstCut.hands[i];
    const dhn = dstNext.hands[i];
    const nh = dstNow.hands[i];
    out.hands[i].pos = [
      sc(nh.pos[0], sh.pos[0], shp.pos[0], dh.pos[0], dhn.pos[0]),
      sc(nh.pos[1], sh.pos[1], shp.pos[1], dh.pos[1], dhn.pos[1]),
      sc(nh.pos[2], sh.pos[2], shp.pos[2], dh.pos[2], dhn.pos[2]),
    ];
    out.hands[i].swivel = sc(nh.swivel, sh.swivel, shp.swivel, dh.swivel, dhn.swivel);
    out.hands[i].elbowCarry = lerp(sh.elbowCarry ?? 0, nh.elbowCarry ?? 0, shapeBlend);
    out.hands[i].elbowSpread = lerp(sh.elbowSpread ?? 0, nh.elbowSpread ?? 0, shapeBlend);
    out.hands[i].roll = an(nh.roll, sh.roll, shp.roll, dh.roll, dhn.roll);
    out.hands[i].shape = blendHandShape(sh.shape, nh.shape, shapeBlend);
  }
  return out;
}

/**
 * Chains contiguous motion phases with overshoot-free Bollo quintic inertialization
 * (`evalQuinticInertialize`, default) or symmetric minimum-jerk cross-blending (`mode: 'crossfade'`).
 * 100% pure and seek-safe in forward, reverse, and shuffled order.
 */
export function chainMotionPhases(phases, { blend = 24, mode = 'inertialize', memoizeSeams = false } = {}) {
  const list = phases.slice().sort((a, b) => a.start - b.start);
  for (let i = 1; i < list.length; i++) {
    if (Math.abs(list[i].start - list[i - 1].end) > 1e-9) {
      throw new Error('chainMotionPhases: phases must be contiguous');
    }
  }

  if (mode === 'crossfade') {
    return function pose(frame) {
      let i = 0;
      while (i < list.length - 1 && frame >= list[i].end) i++;
      const cur = list[i];
      const half = (j) => Math.min(blend / 2, (list[j].end - list[j].start) / 2, (list[j + 1].end - list[j + 1].start) / 2);
      if (i < list.length - 1 && frame > cur.end - half(i)) {
        const h = half(i);
        const pA = cur.pose(frame);
        const pB = list[i + 1].pose(frame);
        const u = glide(cur.end - h, cur.end + h, frame);
        const blended = blendPose(pA, pB, u);
        blended.garmentLag = blendGarmentLag(pA.garmentLag, pB.garmentLag, u);
        return blended;
      }
      if (i > 0 && frame < cur.start + half(i - 1)) {
        const h = half(i - 1);
        const pA = list[i - 1].pose(frame);
        const pB = cur.pose(frame);
        const u = glide(cur.start - h, cur.start + h, frame);
        const blended = blendPose(pA, pB, u);
        blended.garmentLag = blendGarmentLag(pA.garmentLag, pB.garmentLag, u);
        return blended;
      }
      return cur.pose(frame);
    };
  }

  // Causal overshoot-free Bollo quintic inertialization at every boundary (zero pop, zero anticipation artifact).
  // Opt-in `memoizeSeams: true` caches constant boundary poses for pure phases; default `false` preserves live-scene seek parity.
  const dtStep = 1;
  const boundaryCache = memoizeSeams ? new Array(list.length) : null;
  let cacheHits = 0;
  let cacheMisses = 0;
  function pose(frame) {
    let i = 0;
    while (i < list.length - 1 && frame >= list[i].end) i++;
    const cur = list[i];
    if (i > 0) {
      const prev = list[i - 1];
      const dur = Math.min(blend, cur.end - cur.start, prev.end - prev.start);
      const elapsed = frame - cur.start;
      if (dur > 0 && elapsed >= 0 && elapsed < dur) {
        let seam;
        if (boundaryCache) {
          seam = boundaryCache[i];
          if (!seam) {
            const cut = cur.start;
            seam = {
              srcCut: prev.pose(cut),
              srcPrev: prev.pose(Math.max(prev.start, cut - dtStep)),
              dstCut: cur.pose(cut),
              dstNext: cur.pose(Math.min(cur.end, cut + dtStep)),
            };
            boundaryCache[i] = seam;
            cacheMisses++;
          } else {
            cacheHits++;
          }
        } else {
          const cut = cur.start;
          seam = {
            srcCut: prev.pose(cut),
            srcPrev: prev.pose(Math.max(prev.start, cut - dtStep)),
            dstCut: cur.pose(cut),
            dstNext: cur.pose(Math.min(cur.end, cut + dtStep)),
          };
        }
        const dstNow = cur.pose(frame);
        return inertializePose(dstNow, seam.srcCut, seam.srcPrev, seam.dstCut, seam.dstNext, dtStep, dur, elapsed);
      }
    }
    return cur.pose(frame);
  }
  Object.defineProperty(pose, 'cacheStats', {
    enumerable: false,
    get: () => ({ hits: cacheHits, misses: cacheMisses }),
  });
  return pose;
}

// `timing` holds the duration metadata and stays off the enumerable controller list.
export const MOTION_CATALOG = Object.freeze(Object.defineProperty({
  buildWalkCurve,
  evalCosCruise,
  planWalk,
  applyWalk,
  applyWalkCurve,
  planTurnWalkTurn,
  poseTurnWalkTurn,
  applyTurnWalkTurn,
  planStairClimb,
  applyStairClimb,
  seatSpecOf,
  poseSitStand,
  poseChairTransfer,
  poseStepTurn,
  applySitStand,
  poseStandToSit,
  applyStandToSit,
  poseDeskWrite,
  applyDeskWrite,
  poseTypeHover,
  applyTypeHover,
  poseReachAndGrasp,
  applyReachAndGrasp,
  planContactHandoff,
  carryPoint,
  poseCarry,
  posePlaceProp,
  applyPlaceProp,
  poseCupSip,
  applyCupSip,
  poseBookTurn,
  applyBookTurn,
  poseLeverPull,
  applyLeverPull,
  poseDoorAction,
  applyDoorAction,
  poseSilentDialogue,
  applySilentDialogue,
  poseTurnHeadGaze,
  applyTurnHeadGaze,
  poseInspectObject,
  applyInspectObject,
  posePonderChin,
  applyPonderChin,
  poseGestureExplain,
  applyGestureExplain,
  poseLeanRail,
  applyLeanRail,
  poseOpenCloseBook,
  applyOpenCloseBook,
  planPaceLoop,
  applyPaceLoop,
  chainMotionPhases,
  poseIdle,
  withIdle,
}, 'timing', { value: MOTION_TIMING }));
