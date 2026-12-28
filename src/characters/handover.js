/**
 * NEngine Hand-to-Hand Handover — Planner & Audit
 *
 * Plans a seek-safe, frame-pure handover of any passable prop (`anchorsOf(prop).grips` or
 * `passPointsOf(prop)`) within clear bounds: heights within 35 cm, partners turned <= 60 deg from
 * each other, upright props kept upright (liquid-bearing props never tilt > 8 deg), start
 * orientation honoured for chains and hand-backs, and wrists kept within comfortable real-life
 * limits (<= 16 deg extension, <= 34 deg flexion, <= 12 deg radial/ulnar deviation) by adjusting
 * the meeting point, elbow height, forearm pronation/supination, and subtle trunk lean.
 *
 * Hot tea and cup-with-saucer handovers automatically bring a supportive second hand near the
 * saucer/base. After releasing, the giver's open hand lingers briefly before returning to rest;
 * rigid glasses and bottles decelerate nearly vertically onto a lay target, stabilize briefly,
 * and release laterally.
 */

import * as T from '../core/three.js';
import { clamp, lerp, DEG, pi, hash01 } from '../core/math.js';
import { minJerk } from '../kinematics/springs.js';
import { planReachDuration } from '../kinematics/index.js';
import { anchorsOf, anchorPoint } from '../library/anchors.js';
import { passPointsOf } from '../library/pass_points.js';
import { resolveHandShape } from './figures.js';
import { createPoseBuffer } from './pose_schema.js';
import { HAND_FORM, createHandFrame, solveHandFrame, fingertipPadTo, createHandShapeBuffer, copyHandShape, clampHandJoints, clearThumb, readHandShape, handShapeFromJoints } from './hand_model.js';
import { planHandTransition, gripAperture } from './hand_motion.js';
import { graspGap } from './hand_grasp.js';
import { OPEN_HAND, passRoles, gripFrom } from './pass_grips.js';
import { createGripBinding, evalCosCruise, carryPoint } from './motions.js';
import { createHold, comfortSpin, leanToReach, copyPose, placeKey, evalBodyFrames, createBodyFrames, rootSpace, createScore, tryPoses, armAngles, handQuat } from './prop_choreography.js';
import { minJerkWindow, applyGazeToward, setPropStageTransform } from './activity_kit.js';
import { readArmPosture, auditArmPosture } from './arm_posture.js';
import { createBodyOutline, armDepth } from './body_outline.js';
import { auditHandFlips } from '../validation/motion_continuity.js';
import { auditMotionEnvelope } from '../validation/motion_envelope.js';
import { distSegmentSegmentSq, distSegmentOBBSq, packOBB, OBB_STRIDE } from '../validation/geometry.js';
import { withChecked } from '../validation/proof.js';

const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z), Q = () => new T.Quaternion(), UP = Object.freeze(V(0, 1, 0));

/** Public limits for `planHandover` and `auditHandover`. */
export const HANDOVER_LIMITS = Object.freeze({
  maxGraspGap: 0.008, minShared: 0.06, maxShared: 0.95, maxSharedMove: 0.002,
  minApertureGain: 0.008, releaseDist: 0.004, maxPropAccel: 60, maxPropStepSpeed: 0.45,
  maxPropSpeed: 1.85, maxPropTurnStep: 0.42, maxPropTurnSpeed: 13, maxLayError: 0.003,
  maxLayTiltError: 0.06, maxLean: 0.35, maxHeightDiff: 0.35, maxTurnAway: 60 * DEG,
  maxUprightTilt: 8 * DEG, pullBackDist: 0.06, openStillDur: 0.12, releaseHangDur: 0.34,
  layTilt: 0.26, layDropDur: 0.10, layOpenLead: 0.36, rigidLayStabilize: 0.52, offerTakeShare: 0.50,
  maxWristExtend: 16 * DEG, maxWristFlex: 34 * DEG, maxWristDev: 12 * DEG,
});

const PULL_DUR = 0.16, LAY_CLEAR_DUR = 0.14, TAKE_MOVE_LAG = 0.14, PEAK_SPIN_RATE = 205, REACH_RESIDUAL = 0.0025;
const SWIVELS = Object.freeze([-0.98, -0.70, -0.42, -0.14, 0.14, 0.26, 0.38]);
const CYL_SPINS = Object.freeze(Array.from({ length: 16 }, (_, i) => (i * pi) / 8));
const EDGE_SPINS = Object.freeze([0]);
const SUPPORT_CUPPED = Object.freeze([8, 26, 12, 18, 22, 4, 28, 14, 28, 1, 32, 16, 34, -1, 35, 18, 38, -4, 34, 18, 16].map((v) => v * DEG));

// Module-level scratch so `handover.js` adds zero allocations inside pose / propAt / apply.
const _vA = V(), _vB = V(), _vC = V(), _vD = V(), _vE = V(), _vF = V(), _qA = Q(), _qB = Q(), _qC = Q(), _qD = Q();
const _mA = new T.Matrix4(), _obb = new Float64Array(OBB_STRIDE), _obb2 = new Float64Array(OBB_STRIDE), _auditShape = createHandShapeBuffer();
const _wrist = { flex: 0, dev: 0, twist: 0, elbow: 0 };
const _arm = { across: 0, abduction: 0, flexion: 0, extension: 0, inside: 0, drawnIn: 0, goesOut: 0, level: 0, raised: 0, behind: 0 };

const finite3 = (x, y, z) => Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z);
const finiteVec = (v) => Boolean(v) && finite3(v.x, v.y, v.z);
const finiteQuat = (q) => Boolean(q) && Number.isFinite(q.x) && Number.isFinite(q.y) && Number.isFinite(q.z) && Number.isFinite(q.w);
const toVec3Raw = (p, out = V()) => (Array.isArray(p) ? out.set(p[0], p[1], p[2]) : out.copy(p));
const isSeatedPose = (fig, p) => p.hips.dy < fig.dims.hipRest - 0.18;
const gripLocal = (hold, out = V()) => out.copy(hold.at).multiply(hold.prop.scale);
const solvedQuat = (fig, h, out = Q()) => out.copy(fig.root.quaternion).multiply(fig.arms[h].end.quaternion);
const segDist = (a, b, c, d) => Math.sqrt(distSegmentSegmentSq(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z, d.x, d.y, d.z));
const obbDist = (a, b, obb) => Math.sqrt(distSegmentOBBSq(a.x, a.y, a.z, b.x, b.y, b.z, obb, 0));
const packPropOBB = (box, pos, quat, scale, out = _obb) => packOBB(box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z, _mA.compose(pos, quat, scale).elements, out, 0);
const freezeKey = (pos, quat, hold, swivel, shape, roll = 0) => Object.freeze({ ref: 'stage', pos: Object.freeze([pos.x, pos.y, pos.z]), quat: quat ? Object.freeze([quat.x, quat.y, quat.z, quat.w]) : null, hold, swivel, carry: 0, roll, floor: null, shape });
const radialPush = (pt, root, r) => { const dx = pt.x - root.x, dz = pt.z - root.z, d = Math.hypot(dx, dz); if (d < r && d > 1e-4) { pt.x = root.x + (dx * r) / d; pt.z = root.z + (dz * r) / d; } return pt; };
const readVec3 = (p, label, out = V()) => { if (Array.isArray(p) && p.length >= 3 && finite3(p[0], p[1], p[2])) return out.set(p[0], p[1], p[2]); if (p && typeof p === 'object' && finiteVec(p)) return out.set(p.x, p.y, p.z); throw new RangeError(`planHandover: ${label} must be a finite [x, y, z] or Vector3`); };
const readQuat = (q, label) => { if (finiteQuat(q) && q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w > 1e-8) return Q().set(q.x, q.y, q.z, q.w).normalize(); throw new RangeError(`planHandover: ${label} must be a finite non-zero Quaternion`); };
const evalBase = (base, t, label = 'base', hand = 0) => { const p = typeof base === 'function' ? base(t) : base; if (!p?.root || !p.hips || !p.hands?.[hand]?.pos || !finite3(p.root.x, p.root.y || 0, p.root.z) || !finite3(...p.hands[hand].pos)) throw new RangeError(`planHandover: ${label} must supply a valid pose with finite root and hands[${hand}].pos`); return p; };

function resolveGrip(prop, grip, passInfo) {
  if (!passInfo.passable || !passInfo.grips || passInfo.grips.length < 2) {
    throw new RangeError(`planHandover: ${passInfo.reason || `${prop?.name || 'prop'} needs at least two grip anchors`}`);
  }
  const grips = passInfo.grips;
  const frame = typeof grip === 'number' ? grips[grip] : grips.find((g) => g.name === grip);
  if (!frame) throw new RangeError(`planHandover: ${prop.name} has no grip "${grip}"`);
  return frame;
}

const isSpillable = (prop, passInfo = null) => {
  if (passInfo?.spillable) return true;
  let yes = false;
  prop.traverse((o) => {
    const info = o.userData?.info;
    if (info?.tea || info?.cupId || info?.kind === 'tea_glass' || info?.kind === 'saucer' || info?.kind === 'lantern' || /lantern|candle|tray|coffee|saucer|tumbler/i.test(o.name || '') || (info?.capacity > 0 && info?.mouthRadius > 0.025)) yes = true;
  });
  return yes;
};

const propLocalBounds = (prop) => {
  const p = prop.position.clone(), q = prop.quaternion.clone(), s = prop.scale.clone();
  prop.position.set(0, 0, 0); prop.quaternion.identity(); prop.scale.set(1, 1, 1); prop.updateMatrix(); prop.updateWorldMatrix(true, true);
  const box = new T.Box3().setFromObject(prop);
  prop.position.copy(p); prop.quaternion.copy(q); prop.scale.copy(s); prop.updateMatrix(); prop.updateWorldMatrix(true, true);
  return box.isEmpty() ? box.set(V(-0.04, -0.04, -0.04), V(0.04, 0.04, 0.04)) : box;
};
const propWorldMinY = (box, pos, quat, scale) => {
  let lo = Infinity;
  for (let i = 0; i < 8; i++) { _vE.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).multiply(scale).applyQuaternion(quat).add(pos); if (_vE.y < lo) lo = _vE.y; }
  return lo;
};
const addLean = (buf, lean, fig) => {
  buf.spine.pitch += lean; buf.hips.dz -= 0.1 * lean * fig.scale;
  if (buf.spineDistribution && Math.abs(lean) > 1e-6) { buf.spineDistribution.lumbar.pitch += 0.42 * lean; buf.spineDistribution.thoracic.pitch += 0.58 * lean; }
};
/** Applies the exact standing meet-time weight shift so `solveArm` matches `writeRawPose` at `[tTaken, tLet]`. */
const addMeetShift = (buf, fig, hand, seated, hasRoles) => {
  if (seated) return buf;
  const sd = hand ? 1 : -1;
  buf.hips.dz += 0.015 * fig.scale;
  buf.hips.dx += sd * 0.006 * fig.scale;
  buf.hips.dy -= 0.003 * fig.scale;
  buf.hips.roll += sd * 0.006;
  buf.spine.roll -= sd * 0.005;
  if (hasRoles) { buf.spine.pitch += 0.05; buf.spine.yaw -= sd * 0.06; }
  return buf;
};
const isFlat = (hold) => hold.kind === 'sheet' || hold.kind === 'dish';
/** `q` without its tilt: only its turn about the vertical, on top of the way `base` stands at rest. */
const levelled = (q, base) => { const w = q.clone().multiply(base.clone().invert()); w.x = w.z = 0; return (w.lengthSq() > 1e-9 ? w.normalize() : w.identity()).multiply(base); };
const gripOutDir = (hold, propQuat, propCenterLocal, out = V()) => {
  const f = hold.frame; _qA.copy(propQuat);
  for (let o = f.node; o && o !== hold.prop; o = o.parent) _qA.multiply(o.quaternion);
  out.set(f.z[0], f.z[1], f.z[2]).applyQuaternion(_qA).normalize();
  _vE.copy(gripLocal(hold, _vF)).sub(propCenterLocal).applyQuaternion(propQuat);
  return _vE.lengthSq() > 4e-4 && out.dot(_vE) < -0.1 ? out.negate() : out;
};
function gripExitDir(hold, propQuat, handQuat, propCenterLocal, awayFrom = null, out = V()) {
  if (hold.exit) return out.copy(hold.exit).applyQuaternion(handQuat).normalize();
  out.set(0, 0.76, -0.65).applyQuaternion(handQuat).normalize();
  if (awayFrom && awayFrom.lengthSq() > 1e-6 && out.dot(awayFrom) < 0.1) out.addScaledVector(awayFrom, 0.35).normalize();
  out.y = clamp(out.y, -0.25, 0.25); return out.normalize();
}

/** Builds a fallback hold when a grip frame was synthesized by `passPointsOf` rather than declared on `prop`. */
function createHoldSafe(fig, hand, prop, frame, grip, opts = {}) {
  const declared = anchorsOf(prop)?.grips;
  if (declared && declared.includes(frame)) return createHold(fig, hand, prop, frame.name ?? grip, opts);
  const s = fig.scale;
  const f = V(...frame.z).negate().normalize();
  const yA = V(...frame.y).normalize();
  const palm = V().crossVectors(yA, f).normalize().multiplyScalar(opts.flip ? -1 : 1);
  if (palm.lengthSq() < 0.1) palm.set(0, 1, 0);
  const r = clamp(frame.radius || 0.018, 0.004, 0.045);
  return gripFrom(fig, hand, prop, Q(), {
    at: frame.origin,
    fingers: [f.x, f.y, f.z],
    palm: [palm.x, palm.y, palm.z],
    seat: [0, -0.024 - r / s, 0.086],
    solid: { center: frame.origin, axis: frame.y, radius: r, half: Math.max(0.03, (frame.length || 0.06) * 0.5) },
    away: [-f.x, -f.y + 0.15, -f.z],
    leave: 0.075,
    wide: true,
  });
}

const cleanShape = (shape, fig) => { const b = copyHandShape(createHandShapeBuffer(), resolveHandShape(shape)); clearThumb(b.joints, fig?.arms?.[0]?.rig?.form || HAND_FORM); return b; };
/** The hand on its way to half open, by `w`, and as far beyond as it takes to let go. */
function makeOpenShape(shape, fig, w, hold = null, gain = 0.0105) {
  const src = cleanShape(shape, fig), b = copyHandShape(createHandShapeBuffer(), src), j = b.joints, before = gripAperture(src);
  // Fingers only stretch: a finger under a thing must not press up into it.
  for (let i = 0; i < 21; i++) { if (hold?.idle?.includes(i >> 2)) continue; const d = OPEN_HAND[i] - j[i]; j[i] += (i > 3 && i < 20 && i % 4 !== 1 ? (hold?.wide && i % 4 > 1 ? Math.min(0, d - 12 * DEG) : i % 4 === 0 ? (hold?.wide ? d : Math.min(0, d)) : Math.min(0, d)) : d) * w; }
  if (hold?.lifted) for (let i = 0; i < 4; i++) j[i] = lerp(src.joints[i], (w < 1 ? hold.lifted : hold.spread)[i], Math.min(1, w * 2.5));
  const form = fig.arms[0].rig.form || HAND_FORM;
  for (let k = 0; k < 36; k++) {
    clampHandJoints(j); clearThumb(j, form);
    if (gripAperture(b) - before >= gain) break;
    if (!hold?.lifted) { j[0] -= 1.5 * DEG; j[1] += 1.5 * DEG; } else if (hold?.kind === 'sheet') { j[0] -= 1.5 * DEG; j[1] += 1.5 * DEG; j[2] -= 2.5 * DEG; j[3] -= 3.5 * DEG; }
    for (let f = 4; f < 20; f += 4) if (!hold?.idle?.includes(f >> 2)) { j[f] -= (f < 12 ? 3 : 2) * DEG; j[f + 2] -= 2 * DEG; j[f + 3] -= 1.5 * DEG; }
  }
  clampHandJoints(j); clearThumb(j, form);
  // No finger may enter the thing on its way out of the grip.
  if (hold?.solid) for (let d = 1, frame = createHandFrame(form); d < 5; d++) for (let k = 0; k < 24; k++) { solveHandFrame(j, frame); if (graspGap(frame, d, hold.solid) > 0.002) break; j[4 * d] -= 1.5 * DEG; clampHandJoints(j); }
  for (let k = 0; k < 18 && gripAperture(b) - before < gain; k++) {
    j[0] -= 1.5 * DEG; j[1] += 1.5 * DEG; j[2] -= 2.5 * DEG; j[3] -= 3.5 * DEG;
    clampHandJoints(j); clearThumb(j, form);
  }
  return b;
}
/** Shapes one after the other, the last ones as late as they can be. */
function shapesInTurn(shapes, targetDur, fig) {
  const legs = shapes.slice(1).map((to, i) => planHandTransition(shapes[i], to, { figure: fig })), need = legs.reduce((sum, l) => sum + l.duration, 0), duration = Math.max(targetDur, need), starts = [];
  if (duration > need) legs[0] = planHandTransition(shapes[0], shapes[1], { duration: legs[0].duration + duration - need, figure: fig });
  let at = duration; for (let i = legs.length - 1; i >= 0; i--) { at -= legs[i].duration; starts[i] = i ? at : 0; }
  return { duration, minimum: need, sample(t, out = createHandShapeBuffer()) { let i = legs.length - 1; while (i > 0 && t < starts[i]) i--; return legs[i].sample(clamp(t - starts[i], 0, legs[i].duration), out); } };
}
/** An open hand comes, the fingers close first and the thumb last. */
function makeReachGrasp(from, grasp, targetDur, fig, hold) {
  const open = makeOpenShape(grasp, fig, 0.85, hold), near = copyHandShape(createHandShapeBuffer(), grasp);
  for (let i = 0; i < 4; i++) near.joints[i] = lerp(open.joints[i], grasp.joints[i], 0.3);
  return shapesInTurn([from, open, near, grasp], targetDur, fig);
}

// ── Wrist comfort & clearance penalties ─────────────────────────────────────

function wristOverRad(fig, hand, out = _wrist, margin = 0) {
  armAngles(fig, hand, out);
  const ext = Math.max(0, -out.flex - (HANDOVER_LIMITS.maxWristExtend - margin));
  const flx = Math.max(0, out.flex - (HANDOVER_LIMITS.maxWristFlex - margin));
  const dev = Math.max(0, Math.abs(out.dev) - (HANDOVER_LIMITS.maxWristDev - margin));
  return Math.max(ext, flx, dev);
}

const trunkSeg = (fig, a, b) => {
  const sL = fig.state.hands[1].shoulder, sR = fig.state.hands[0].shoulder;
  const mx = 0.5 * (sL.x + sR.x), my = 0.5 * (sL.y + sR.y), mz = 0.5 * (sL.z + sR.z);
  a.set(mx, my - 0.40 * fig.scale, mz); b.set(mx, my - 0.03 * fig.scale, mz);
};
function pushClearOfTrunk(pt, base, fig, minR = 0.30) {
  const s = fig.scale, ry = base.root.yaw || 0, fx = Math.sin(ry), fz = Math.cos(ry);
  if (pt.y > base.hips.dy - 0.28 * s && pt.y < base.hips.dy + 0.58 * s) radialPush(pt, base.root, minR * s);
  const fwd = (pt.x - base.root.x) * fx + (pt.z - base.root.z) * fz, lat = Math.abs((pt.x - base.root.x) * fz - (pt.z - base.root.z) * fx);
  if (lat < 0.24 * s && fwd > -0.10 * s && fwd < 0.31 * s && pt.y > base.hips.dy - 0.22 * s && pt.y < base.hips.dy + 0.56 * s) { pt.x += fx * (0.32 * s - fwd); pt.z += fz * (0.32 * s - fwd); }
  if (isSeatedPose(fig, base) && fwd > 0.02 * s && fwd < 0.54 * s && lat < 0.25 * s && pt.y < base.hips.dy + 0.16 * s) pt.y = base.hips.dy + 0.16 * s;
  return pt;
}
const makeClearCurve = (p0, p1, base, fig, outV, { lift = 0.03, out1 = 0.11, out2 = 0.06, lead = null, first = null, verticalEnd = 0, minR1 = 0.31 } = {}) => {
  const c1 = p0.clone().lerp(p1, 0.35).addScaledVector(outV, out1 * fig.scale).addScaledVector(UP, lift * fig.scale);
  if (lead) c1.addScaledVector(lead, 0.07 * fig.scale);
  if (first) c1.copy(p0).addScaledVector(first, 0.13 * fig.scale);
  const c2 = verticalEnd > 0
    ? p1.clone().addScaledVector(UP, verticalEnd)
    : pushClearOfTrunk(p0.clone().lerp(p1, 0.70).addScaledVector(outV, out2 * fig.scale).addScaledVector(UP, lift * 0.5 * fig.scale), base, fig, 0.29);
  return new T.CubicBezierCurve3(p0.clone(), pushClearOfTrunk(c1, base, fig, minR1), c2, p1.clone());
};

/**
 * Computes a minimal forearm-aligned quaternion correction when a hand quaternion bends a wrist
 * past its comfort bounds (`-16 deg` ext, `+34 deg` flex, `+-12 deg` dev). When `toProp` is
 * supplied (spillables), rejects any correction that would tilt the prop past 6.5 deg from upright.
 */
function clampHandQuatToComfort(fig, hand, quat, toProp = null, margin = 3.6 * DEG) {
  armAngles(fig, hand, _wrist);
  const extLim = HANDOVER_LIMITS.maxWristExtend - margin;
  const flxLim = HANDOVER_LIMITS.maxWristFlex - margin;
  const devLim = HANDOVER_LIMITS.maxWristDev - margin;
  const side = hand ? -1 : 1;
  const dFlex = _wrist.flex < -extLim ? _wrist.flex + extLim : _wrist.flex > flxLim ? _wrist.flex - flxLim : 0;
  const dDev = Math.abs(_wrist.dev) > devLim ? Math.sign(_wrist.dev) * (Math.abs(_wrist.dev) - devLim) : 0;
  if (Math.abs(dFlex) < 1e-4 && Math.abs(dDev) < 1e-4) return false;
  _qB.setFromAxisAngle(_vE.set(1, 0, 0), -dFlex);
  _qC.setFromAxisAngle(_vF.set(0, 1, 0), -dDev * side);
  _qB.multiply(_qC);
  _qA.copy(quat).multiply(_qB).normalize();
  if (toProp) {
    const tilt = Math.acos(clamp(_vF.copy(UP).applyQuaternion(_qC.copy(_qA).multiply(toProp)).y, -1, 1));
    if (tilt > 6.5 * DEG) {
      // Scale correction back so a liquid vessel never tilts past 6.5 deg.
      const beforeTilt = Math.acos(clamp(_vF.copy(UP).applyQuaternion(_qC.copy(quat).multiply(toProp)).y, -1, 1));
      const frac = tilt > beforeTilt + 1e-4 ? clamp((6.5 * DEG - beforeTilt) / (tilt - beforeTilt), 0, 1) : 0;
      if (frac < 0.05) return false;
      _qD.copy(_qA);
      _qA.copy(quat).slerp(_qD, frac);
    }
  }
  if (!finiteQuat(_qA)) return false;
  quat.copy(_qA);
  return true;
}

/**
 * Refines a hold's hand orientation at a fixed prop pose (`pos`, `quat`) by a small continuous
 * forearm-aligned correction (at most `maxDelta`) when discrete candidate grips leave a residual
 * wrist bend past comfort bounds. Keeps the grip point and prop transform strictly identical.
 */
function refineHoldWrist(fig, base0, hand, hold, lean, swivel, propPos, propQuat, probe, maxDelta = 34 * DEG, margin = 3.2 * DEG, gaze = null) {
  const k = placeKey(hold, propPos, propQuat, { swivel });
  const origQ = Q().set(...k.quat).normalize(), fixedQ = origQ.clone();
  let changed = false;
  tryPoses(fig, () => {
    const prev = fig.pose;
    const applyWith = (q) => {
      copyPose(probe, base0); addLean(probe, lean, fig);
      probe.hands[hand].pos = [...k.pos]; probe.hands[hand].quat = [q.x, q.y, q.z, q.w]; probe.hands[hand].hold = 1; probe.hands[hand].swivel = swivel;
      if (hold.shape) probe.hands[hand].shape = hold.shape;
      if (gaze) applyGazeToward(fig, probe, gaze.target, gaze.opts);
      fig.applyPose(probe);
    };
    applyWith(fixedQ);
    if (wristOverRad(fig, hand, _wrist, margin) > 1e-4) {
      for (let it = 0; it < 3; it++) {
        if (!clampHandQuatToComfort(fig, hand, fixedQ, null, margin + 0.5 * DEG)) break;
        const ang = origQ.angleTo(fixedQ);
        if (ang > maxDelta) {
          _qD.copy(fixedQ);
          fixedQ.copy(origQ).slerp(_qD, maxDelta / ang);
          changed = true;
          break;
        }
        changed = true;
        applyWith(fixedQ);
        if (wristOverRad(fig, hand, _wrist, margin) <= 1e-4) break;
      }
    }
    if (prev) fig.applyPose(prev);
  });
  if (!changed) return hold;
  const newToHand = propQuat.clone().invert().multiply(fixedQ);
  // Keep hand-local `exit` pointing in the exact same prop-frame escape direction after rotating `toHand`.
  const deltaQ = hold.toHand.clone().invert().multiply(newToHand);
  const newExit = hold.exit ? hold.exit.clone().applyQuaternion(deltaQ.clone().invert()).normalize() : hold.exit;
  const refined = { ...hold, toHand: newToHand, toProp: newToHand.clone().invert(), exit: newExit };
  refined.setSpin = () => refined;
  return refined;
}
/** Finds a wrist-comfortable midpoint swivel and optional quaternion adjustment along an arc. */
function solveArcMid(fig, base0, hand, pt, qMidInit, swInit, lean, seated, toProp, probe, shape = null) {
  let bestSw = swInit, bestCost = Infinity;
  const qMid = qMidInit.clone();
  tryPoses(fig, () => {
    const prev = fig.pose;
    for (const sw of SWIVELS) {
      copyPose(probe, base0); addLean(probe, lean, fig);
      probe.hands[hand].pos = [pt.x, pt.y, pt.z];
      probe.hands[hand].quat = [qMidInit.x, qMidInit.y, qMidInit.z, qMidInit.w];
      probe.hands[hand].hold = 1; probe.hands[hand].swivel = sw;
      if (shape) probe.hands[hand].shape = shape;
      fig.applyPose(probe);
      const c = armPenalty(fig, hand, null, seated) + 60 * (sw - swInit) ** 2;
      if (c < bestCost) { bestCost = c; bestSw = sw; }
    }
    copyPose(probe, base0); addLean(probe, lean, fig);
    probe.hands[hand].pos = [pt.x, pt.y, pt.z];
    probe.hands[hand].quat = [qMid.x, qMid.y, qMid.z, qMid.w];
    probe.hands[hand].hold = 1; probe.hands[hand].swivel = bestSw;
    if (shape) probe.hands[hand].shape = shape;
    fig.applyPose(probe);
    if (wristOverRad(fig, hand, _wrist, 2.0 * DEG) > 1e-4) {
      for (let it = 0; it < 2; it++) {
        if (!clampHandQuatToComfort(fig, hand, qMid, toProp)) break;
        probe.hands[hand].quat = [qMid.x, qMid.y, qMid.z, qMid.w];
        fig.applyPose(probe);
        if (wristOverRad(fig, hand, _wrist, 2.0 * DEG) <= 1e-4) break;
      }
    }
    if (prev) fig.applyPose(prev);
  });
  return { swivel: bestSw, quat: qMid, changed: qMid.angleTo(qMidInit) > 1e-4 };
}

/** Hands give and take with an easy wrist and never with the thumb down; clamping two handles, they do not show the partner the palm. */
function handPenalty(fig, hand, toPartner = null) {
  const over = (v, lim) => Math.max(0, Math.abs(v) / DEG - lim) / 10;
  armAngles(fig, hand, _wrist); solvedQuat(fig, hand, _qC);
  const flexLim = _wrist.flex < 0 ? 15 : 33;
  const devLim = 11;
  const fOver = over(_wrist.flex, flexLim);
  const dOver = over(_wrist.dev, devLim);
  // Gentle preference inside comfort bounds + hard barrier past 15/33 deg flex and 11 deg deviation.
  let cost = 18 * (_wrist.flex / (34 * DEG)) ** 2 + 28 * (_wrist.dev / (12 * DEG)) ** 2;
  cost += 2200 * fOver ** 2 + (fOver > 0.05 ? 4500 * fOver : 0);
  cost += 3200 * dOver ** 2 + (dOver > 0.05 ? 6000 * dOver : 0);
  cost += 280 * over(_wrist.twist, 86) ** 2;
  cost += 1e6 * Math.max(0, -0.2 - _vE.set(hand ? -1 : 1, 0, 0).applyQuaternion(_qC).y) ** 2;
  if (!toPartner) return cost;
  _vE.set(0, -1, 0).applyQuaternion(_qC); return cost + 8000 * Math.max(0, -0.3 - _vE.y) ** 2 + 6000 * Math.max(0, _vE.dot(toPartner) - 0.15) ** 2;
}

function armPenalty(fig, hand, propOBB = null, seated = false, awayDir = null, toPartner = null) {
  const st = fig.state.hands[hand], s = fig.scale; let cost = handPenalty(fig, hand, toPartner); readArmPosture(fig, hand, _arm);
  if (_arm.drawnIn > 0.40 && _arm.goesOut > 0.20) cost += 6000 * (1 + (_arm.drawnIn - 0.40) + (_arm.goesOut - 0.20));
  if (_arm.inside > -0.03) cost += 4000 * ((_arm.inside + 0.03) / 0.02) ** 2;
  if (_arm.level > -0.06 && _arm.raised <= 0.04) cost += 320 * ((_arm.level + 0.06) / 0.05) ** 2;
  if (_arm.behind > 0.20) cost += 260 * ((_arm.behind - 0.20) / 0.04) ** 2;
  if (_arm.flexion > 62) cost += 350 * ((_arm.flexion - 62) / 8) ** 2;
  if (_arm.abduction > 36) cost += 450 * ((_arm.abduction - 36) / 6) ** 2;
  trunkSeg(fig, _vA, _vB);
  const dT = segDist(st.elbow, st.wrist, _vA, _vB), dU = segDist(st.shoulder, st.elbow, _vA, _vB);
  if (dT < 0.215 * s) cost += 1100 * ((0.215 * s - dT) / 0.04) ** 2;
  if (dU < 0.205 * s) cost += 1100 * ((0.205 * s - dU) / 0.04) ** 2;
  if (seated) {
    const ry = fig.root.rotation.y || 0, fx = Math.sin(ry), fz = Math.cos(ry), hy = fig.root.position.y + fig.pose.hips.dy + 0.03 * s;
    for (const sx of [-1, 1]) {
      const ox = fig.root.position.x + sx * 0.11 * s * fz, oz = fig.root.position.z - sx * 0.11 * s * fx;
      const dTh = segDist(st.elbow, st.wrist, _vA.set(ox, hy, oz), _vB.set(ox + 0.44 * s * fx, hy, oz + 0.44 * s * fz));
      if (dTh < 0.145 * s) cost += 900 * ((0.145 * s - dTh) / 0.03) ** 2;
    }
  }
  if (propOBB) { const dP = obbDist(st.elbow, _vC.lerpVectors(st.elbow, st.wrist, 0.94), propOBB); if (dP < 0.064 * s) cost += 6000 * ((0.064 * s - dP) / 0.025) ** 2; }
  if (awayDir) { const wd = _vC.subVectors(st.wrist, st.grasp).dot(awayDir); if (wd < -0.005) cost += 3500 * ((-0.005 - wd) / 0.04) ** 2; }
  return cost;
}

const _bones = [0, 1].map(() => Array.from({ length: 20 }, () => V()));
/** Least distance between the finger bones of two hands. */
function fingerGap(a, wa, qa, b, wb, qb) {
  [[a, wa, qa], [b, wb, qb]].forEach(([p, w, q], n) => { for (let i = 0; i < 20; i++) _bones[n][i].set(p[3 * i], p[3 * i + 1], p[3 * i + 2]).applyQuaternion(q).add(w); });
  let least = Infinity; const [A, B] = _bones;
  for (let i = 0; i < 20; i++) if (i % 4 < 3) for (let k = 0; k < 20; k++) if (k % 4 < 3) least = Math.min(least, segDist(A[i], A[i + 1], B[k], B[k + 1]));
  return least;
}
function pairHandPenalty(gFig, gHand, tFig, tHand, tight = false, close = null) {
  const gs = gFig.state.hands[gHand], ts = tFig.state.hands[tHand], s = 0.5 * (gFig.scale + tFig.scale);
  const gQ = solvedQuat(gFig, gHand, _qA), tQ = solvedQuat(tFig, tHand, _qB);
  const gTip = _vA.set(0, 0, 0.125 * gFig.scale).applyQuaternion(gQ).add(gs.wrist), tTip = _vB.set(0, 0, 0.125 * tFig.scale).applyQuaternion(tQ).add(ts.wrist);
  let cost = 0;
  const dH = segDist(gs.wrist, gTip, ts.wrist, tTip), dA = segDist(gs.elbow, gs.wrist, ts.elbow, ts.wrist);
  const dGA = segDist(gs.wrist, gTip, ts.elbow, ts.wrist), dTA = segDist(ts.wrist, tTip, gs.elbow, gs.wrist);
  const dU = Math.min(segDist(gs.shoulder, gs.elbow, ts.shoulder, ts.elbow), segDist(gs.shoulder, gs.elbow, ts.elbow, ts.wrist), segDist(ts.shoulder, ts.elbow, gs.elbow, gs.wrist));
  const hLim = (close ? 0.062 : tight ? 0.14 : 0.115) * s, pLim = (close ? 0.07 : tight ? 0.12 : 0.10) * s, aLim = (close ? 0.10 : 0.145) * s;
  if (dH < hLim) cost += 4800 * ((hLim - dH) / 0.025) ** 2;
  if (dA < 0.16 * s) cost += 900 * ((0.16 * s - dA) / 0.03) ** 2;
  if (dU < 0.19 * s) cost += 1600 * ((0.19 * s - dU) / 0.035) ** 2;
  if (dGA < aLim) cost += 1600 * ((aLim - dGA) / 0.025) ** 2;
  if (dTA < aLim) cost += 1600 * ((aLim - dTA) / 0.025) ** 2;
  const dP = _vC.set(0, -0.02 * gFig.scale, 0.068 * gFig.scale).applyQuaternion(gQ).add(gs.wrist).distanceTo(_vD.set(0, -0.02 * tFig.scale, 0.068 * tFig.scale).applyQuaternion(tQ).add(ts.wrist));
  if (dP < pLim) cost += 5500 * ((pLim - dP) / 0.025) ** 2;
  if (tight) { const pd = _vE.set(0, -1, 0).applyQuaternion(gQ).dot(_vF.set(0, -1, 0).applyQuaternion(tQ)); if (pd > -0.55) cost += 500 * (pd + 0.55) ** 2; }
  trunkSeg(gFig, _vC, _vD);
  const dOther = segDist(ts.elbow, tTip, _vC, _vD); if (dOther < 0.23 * s) cost += 800 * ((0.23 * s - dOther) / 0.04) ** 2;
  const dotF = _vE.set(0, 0, 1).applyQuaternion(gQ).dot(_vF.set(0, 0, 1).applyQuaternion(tQ));
  if (close?.[0].bones && close[1].bones) cost += 20000 * (Math.max(0, 0.026 * s - fingerGap(close[0].bones, gs.wrist, gQ, close[1].bones, ts.wrist, tQ)) / 0.006) ** 2;
  // Real hands meet close by and at an angle, never like two mirrored clamps in one line.
  if (close) cost += 3000 * (Math.max(0, gs.grasp.distanceTo(ts.grasp) / s - 0.12) / 0.04) ** 2 + 9000 * (Math.max(0, -0.78 - dotF) / 0.1) ** 2;
  return cost + (dotF > 0.05 ? 180 * dotF : 0);
}

function propBodyPenalty(fig, propOBB, seated = false, propMinY = 0.2) {
  const s = fig.scale, sL = fig.state.hands[1].shoulder, sR = fig.state.hands[0].shoulder;
  const hx = 0.5 * (sL.x + sR.x), hz = 0.5 * (sL.z + sR.z), hipY = fig.root.position.y + (fig.pose?.hips?.dy ?? fig.dims.hipRest);
  let cost = propMinY < 0.04 ? 1000 * ((0.04 - propMinY) / 0.03) ** 2 : 0;
  trunkSeg(fig, _vA, _vB); const dT = obbDist(_vA, _vB, propOBB); if (dT < 0.175 * s) cost += 900 * ((0.175 * s - dT) / 0.03) ** 2;
  const ry = fig.root.rotation.y || 0, fx = Math.sin(ry), fz = Math.cos(ry);
  for (const sx of [-1, 1]) {
    const x0 = hx + (sL.x - sR.x) * 0.28 * sx, z0 = hz + (sL.z - sR.z) * 0.28 * sx;
    const dTh = seated ? obbDist(_vA.set(x0, hipY + 0.03 * s, z0), _vB.set(x0 + 0.45 * s * fx, hipY + 0.03 * s, z0 + 0.45 * s * fz), propOBB) : obbDist(_vA.set(x0, hipY, z0), _vB.set(x0, Math.max(0.06, hipY - 0.82 * s), z0), propOBB);
    if (dTh < 0.125 * s) cost += 900 * ((0.125 * s - dTh) / 0.03) ** 2;
  }
  return cost;
}

// ── Lay-down hinge, verified clear lay exit & upright carry target ──────────

function buildLayDrop(layPos, layQuat, tHold, box, propScale, tilt) {
  const gStg = gripLocal(tHold, V()).applyQuaternion(layQuat), cStg = box.getCenter(V()).multiply(propScale).applyQuaternion(layQuat);
  const toNear = V(gStg.x - cStg.x, 0, gStg.z - cStg.z);
  if (toNear.lengthSq() < 1e-6) toNear.set(0, 0, -1).applyQuaternion(layQuat).setY(0);
  if (toNear.lengthSq() < 1e-6) toNear.set(1, 0, 0);
  toNear.normalize();
  if (tilt <= 1e-5) return { tiltedPos: layPos.clone(), tiltedQuat: layQuat.clone(), toNear, evalAtAngle: (_a, p, q) => { p.copy(layPos); q.copy(layQuat); }, tilt: 0 };
  const axis = V().crossVectors(UP, toNear).normalize();
  if (toNear.clone().applyQuaternion(Q().setFromAxisAngle(axis, tilt)).y < 0) axis.negate();
  let farScore = Infinity, minY = Infinity, count = 0;
  const corners = Array.from({ length: 8 }, (_, i) => V(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).multiply(propScale).applyQuaternion(layQuat));
  for (const c of corners) if (c.y < minY) minY = c.y;
  const pivotRel = V();
  for (const c of corners) { if (c.y > minY + 0.015) continue; const sc = c.dot(toNear); if (sc < farScore - 1e-4) { farScore = sc; pivotRel.copy(c); count = 1; } else if (Math.abs(sc - farScore) <= 1e-4) { pivotRel.add(c); count++; } }
  if (count > 1) pivotRel.divideScalar(count);
  const pivotStage = layPos.clone().add(pivotRel), negPivot = pivotRel.clone().negate();
  const evalAtAngle = (a, p, q) => { _qA.setFromAxisAngle(axis, a); q.copy(_qA).multiply(layQuat); p.copy(negPivot).applyQuaternion(_qA).add(pivotStage); };
  const tiltedPos = V(), tiltedQuat = Q(); evalAtAngle(tilt, tiltedPos, tiltedQuat);
  return { tiltedPos, tiltedQuat, toNear, evalAtAngle, tilt };
}

function solveCarryTarget(tFig, tBase0, tHand, tHold, box, otherBase0, from, spillable = false) {
  const s = tFig.scale, seated = isSeatedPose(tFig, tBase0), ext = box.getSize(V()).multiply(tHold.prop.scale);
  const pad = Math.min(0.15, 0.5 * Math.max(ext.x, ext.z)) + 0.05 * s, outD = rootSpace(tBase0, tHand).dir(1, 0, 0);
  const ox = otherBase0.root.x - tBase0.root.x, oz = otherBase0.root.z - tBase0.root.z, crowd = Math.hypot(ox, oz) < 0.85 && (ox * outD[0] + oz * outD[2]) > 0.2;
  const minDrop = seated ? -0.14 : Math.min(0.02, -Math.max(0, 0.16 - box.min.y * tHold.prop.scale.y - tBase0.hips.dy + 0.06));
  const cands = [
    carryPoint(tFig, tBase0, tHand, { forward: (crowd ? 0.31 : 0.25) + pad * 0.45, out: crowd ? 0.08 : 0.16 + pad * 0.45, drop: minDrop }),
    carryPoint(tFig, tBase0, tHand, { forward: 0.29 + pad * 0.40, out: 0.20 + pad * 0.45, drop: seated ? -0.17 : -0.05 }),
    carryPoint(tFig, tBase0, tHand, { forward: 0.32 + pad * 0.35, out: 0.12 + pad * 0.35, drop: seated ? -0.04 : -0.08 }),
    ...(seated ? [carryPoint(tFig, tBase0, tHand, { forward: 0.28 + pad * 0.35, out: 0.18 + pad * 0.35, drop: 0.02 })] : []),
    ...[[0.27, 0.06], [0.33, 0.02], [0.24, 0.22]].map(([forward, out]) => carryPoint(tFig, tBase0, tHand, { forward: forward + pad * 0.3, out, drop: seated ? -0.22 : -0.16 })),
  ];
  let best = null;
  for (const cp of cands) {
    const pos0 = V(...cp);
    const r = comfortSpin(tFig, tBase0, tHand, (a) => [freezeKey(pos0, Q().setFromAxisAngle(UP, a).multiply(from).multiply(tHold.toHand), 1, -0.18, tHold.shape)], {
      spins: CYL_SPINS, swivels: SWIVELS,
      solved: (f, h, k) => { _qB.set(...k.quat).multiply(tHold.toProp); _vD.copy(tHold.at).multiply(tHold.prop.scale).applyQuaternion(_qB).negate().add(f.state.hands[h].grasp); packPropOBB(box, _vD, _qB, tHold.prop.scale, _obb); return armPenalty(f, h, _obb, seated) + propBodyPenalty(f, _obb, seated, propWorldMinY(box, _vD, _qB, tHold.prop.scale)); },
    });
    if (!best || r.cost < best.cost) { const pQ = Q().setFromAxisAngle(UP, r.spin).multiply(from); best = { cost: r.cost, pos0, quat: pQ.multiply(tHold.toHand), swivel: r.swivel }; }
  }
  // Ensure the final carry hand orientation sits comfortably inside wrist bounds without pressing into vessel walls.
  tryPoses(tFig, () => {
    const prev = tFig.pose, p = createPoseBuffer();
    copyPose(p, tBase0); p.hands[tHand].pos = [best.pos0.x, best.pos0.y, best.pos0.z]; p.hands[tHand].quat = [best.quat.x, best.quat.y, best.quat.z, best.quat.w]; p.hands[tHand].hold = 1; p.hands[tHand].swivel = best.swivel;
    if (tHold.shape) p.hands[tHand].shape = tHold.shape;
    tFig.applyPose(p);
    const carryTrig = spillable ? 0.6 * DEG : 2.4 * DEG;
    const carryClamp = spillable ? 1.4 * DEG : 3.6 * DEG;
    if (wristOverRad(tFig, tHand, _wrist, carryTrig) > 1e-4) {
      for (let it = 0; it < 3; it++) {
        if (!clampHandQuatToComfort(tFig, tHand, best.quat, spillable ? tHold.toProp : null, carryClamp)) break;
        p.hands[tHand].quat = [best.quat.x, best.quat.y, best.quat.z, best.quat.w];
        tFig.applyPose(p);
        if (wristOverRad(tFig, tHand, _wrist, carryTrig) <= 1e-4) break;
      }
    }
    if (prev) tFig.applyPose(prev);
  });
  const side = tHand ? 1 : -1, ry = tBase0.root.yaw || 0, c = Math.cos(ry), sn = Math.sin(ry), dx = best.pos0.x - tBase0.root.x, dy = best.pos0.y - (tBase0.root.y || 0), dz = best.pos0.z - tBase0.root.z;
  return { localCarry: [(dx * c - dz * sn) * side, dy, dx * sn + dz * c], pos0: best.pos0, quat: best.quat, swivel: best.swivel };
}

function solveLayExit(tFig, tBase0, tHand, tHold, tLayP, tLayQuat, tLaySwivel, tLayLean, tAwayPos, tAwayQuat, layPos, layQuat, layInfo, box, propScale, tOpenShape, probe) {
  const s = tFig.scale, seated = isSeatedPose(tFig, tBase0), outV = V(...rootSpace(tBase0, tHand).dir(1, 0, 0)), isBook = isFlat(tHold), isRound = tHold.kind === 'round';
  const toTaker = V(tBase0.root.x - layPos.x, 0, tBase0.root.z - layPos.z); if (toTaker.lengthSq() > 1e-6) toTaker.normalize(); else toTaker.copy(layInfo.toNear);
  const exitDir = gripExitDir(tHold, layInfo.tiltedQuat, tLayQuat, box.getCenter(V()).multiply(propScale), null, V());
  if (isBook) { exitDir.y = clamp(exitDir.y, 0.0, 0.14); if (exitDir.lengthSq() > 1e-6) exitDir.normalize(); }
  const horizExit = exitDir.clone().setY(0); if (horizExit.lengthSq() > 1e-6) horizExit.normalize(); else horizExit.copy(toTaker);
  const ext = box.getSize(V()).multiply(propScale), topY = layPos.y + Math.max(0.035, box.max.y * propScale.y), propRad = 0.5 * Math.hypot(ext.x, ext.z) + 0.05, liftOver = Math.max(0.095, topY - tLayP.y + 0.075);
  packPropOBB(box, layPos, layQuat, propScale, _obb); packPropOBB(box, layInfo.tiltedPos, layInfo.tiltedQuat, propScale, _obb2);
  const clearQuat = tLayQuat.clone().slerp(tAwayQuat, isBook ? 0.05 : 0.18), midLeaveQ = tLayQuat.clone().slerp(clearQuat, 0.5);
  const sideV = outV.clone().projectOnPlane(exitDir).setY(0).normalize();
  const rawCands = isBook
    ? [[0.165, 0, 0], [0.16, 0.05, 2], [0.16, 0.09, 4], [0.16, -0.05, 5]].map(([back, side, bias]) => [tLayP.clone().addScaledVector(exitDir, back * s).addScaledVector(sideV, side * s), bias])
    : isRound
      // Round glasses and bottles release laterally/back toward the taker so short figures never hoist elbows above shoulders.
      ? [
        [tLayP.clone().addScaledVector(horizExit, 0.13 * s).addScaledVector(UP, -0.015 * s), 0],
        [tLayP.clone().addScaledVector(horizExit, 0.115 * s).addScaledVector(outV, 0.065 * s).addScaledVector(UP, -0.01 * s), 4],
        [tLayP.clone().addScaledVector(toTaker, 0.13 * s).addScaledVector(outV, 0.04 * s).addScaledVector(UP, -0.01 * s), 8],
        [tLayP.clone().addScaledVector(outV, 0.13 * s).addScaledVector(UP, 0.015 * s), 14],
        [tLayP.clone().addScaledVector(exitDir, 0.13 * s).addScaledVector(UP, 0.025 * s), 20],
      ]
      : [[tLayP.clone().addScaledVector(exitDir, 0.135 * s).addScaledVector(UP, 0.035 * s), 0], [tLayP.clone().addScaledVector(exitDir, 0.115 * s).addScaledVector(outV, 0.06 * s).addScaledVector(UP, 0.04 * s), 10], [tLayP.clone().addScaledVector(outV, 0.13 * s).addScaledVector(UP, 0.055 * s), 20], [tLayP.clone().addScaledVector(UP, liftOver * s).addScaledVector(exitDir, 0.05 * s), 40], [tLayP.clone().addScaledVector(toTaker, 0.125 * s).addScaledVector(UP, 0.075 * s), 45]];
  let best = null;
  tryPoses(tFig, () => {
    const prev = tFig.pose;
    for (const [cRaw, bias] of rawCands) {
      const cP = radialPush(cRaw.clone(), tBase0.root, 0.245 * s); if (cP.y < layPos.y + 0.006) cP.y = layPos.y + 0.006;
      const midLeaveP = tLayP.clone().lerp(cP, 0.52), awayProp = V(cP.x - layPos.x, 0, cP.z - layPos.z);
      if (awayProp.lengthSq() > 1e-6) awayProp.normalize(); else awayProp.copy(toTaker);
      const mid1 = radialPush(cP.clone().lerp(tAwayPos, 0.36).addScaledVector(awayProp, 0.055 * s).addScaledVector(outV, (seated ? 0.09 : isBook ? 0.12 : 0.06) * s).addScaledVector(UP, (isRound ? 0.0 : 0.03) * s), tBase0.root, (seated ? 0.31 : 0.285) * s);
      const mid2 = radialPush(cP.clone().lerp(tAwayPos, 0.72).addScaledVector(outV, (seated || isBook ? 0.07 : 0.035) * s), tBase0.root, (seated ? 0.30 : 0.28) * s);
      if (!isRound && Math.hypot(mid1.x - layPos.x, mid1.z - layPos.z) < propRad + 0.08 && mid1.y < topY + 0.045) mid1.y = topY + 0.045;
      if (isRound && Math.hypot(mid1.x - layPos.x, mid1.z - layPos.z) < propRad + 0.06) {
        mid1.x = layPos.x + awayProp.x * (propRad + 0.07);
        mid1.z = layPos.z + awayProp.z * (propRad + 0.07);
      }
      // Off the table first, then down.
      mid1.y = Math.max(mid1.y, layPos.y + 0.05); mid2.y = Math.max(mid2.y, Math.min(layPos.y + 0.05, cP.y));
      const curve = new T.CubicBezierCurve3(cP.clone(), mid1, mid2, tAwayPos.clone());
      for (const sw of isBook ? [Math.min(tLaySwivel, 0.08), -0.35, -0.6, -0.85] : [Math.min(tLaySwivel, 0.08), -0.25, -0.55, -0.82]) {
        let cost = bias, worstRes = 0, minTrunk = Infinity, minMidD = Infinity, minClearD = Infinity, minTable = Infinity;
        for (const [pt, q, lnW, stageK, hd] of [[midLeaveP, midLeaveQ, 0.90, 0, 1], [cP, clearQuat, 0.80, 1, 1], [curve.getPoint(0.35, _vE).clone(), clearQuat.clone().slerp(tAwayQuat, 0.42), 0.52, 1, isBook ? 0.55 : 0.5], [curve.getPoint(0.72, _vF).clone(), clearQuat.clone().slerp(tAwayQuat, 0.80), 0.20, 2, 0]]) {
          copyPose(probe, tBase0); addLean(probe, tLayLean * lnW, tFig);
          probe.hands[tHand].pos = [pt.x, pt.y, pt.z]; probe.hands[tHand].quat = [q.x, q.y, q.z, q.w]; probe.hands[tHand].hold = hd; probe.hands[tHand].swivel = sw; probe.hands[tHand].shape = tOpenShape;
          tFig.applyPose(probe);
          const st = tFig.state.hands[tHand], obbUse = stageK === 0 ? _obb2 : _obb;
          worstRes = Math.max(worstRes, st.residual); trunkSeg(tFig, _vA, _vB); minTrunk = Math.min(minTrunk, segDist(st.elbow, st.wrist, _vA, _vB)); cost += armPenalty(tFig, tHand, stageK > 0 ? _obb : null, seated);
          const tip = _vA.set(0, 0, (isBook ? 0.18 : 0.115) * s).applyQuaternion(solvedQuat(tFig, tHand, _qA)).add(st.wrist);
          const dMin = Math.min(obbDist(st.wrist, tip, obbUse), obbDist(st.elbow, st.wrist, obbUse));
          if (stageK === 0) minMidD = Math.min(minMidD, dMin); else minClearD = Math.min(minClearD, dMin);
          if (stageK === 1 && Math.hypot(pt.x - layPos.x, pt.z - layPos.z) < propRad + 0.08) minTable = Math.min(minTable, Math.min(st.wrist.y, tip.y) - layPos.y);
        }
        if (!isBook && minMidD < 0.008 * s) cost += 2400 * ((0.008 * s - minMidD) / 0.015) ** 2;
        if (minClearD < 0.028 * s) cost += 2400 * ((0.028 * s - minClearD) / 0.02) ** 2;
        if (minTable < 0.006) cost += 900 * ((0.006 - minTable) / 0.02) ** 2;
        if (worstRes > 0.008) cost += 3000 * ((worstRes - 0.008) / 0.01) ** 2;
        const ok = worstRes <= 0.020 && minClearD >= 0.006 * s && (!isBook || minTrunk > 0.14 * s);
        if (!best || (ok && !best.ok) || (ok === best.ok && cost < best.cost)) best = { ok, cost, cP, clearQuat, swivel: sw, curve };
      }
    }
    if (prev) tFig.applyPose(prev);
  });
  return best;
}

/** Plans a supportive second-hand cradle beneath/beside a saucer or hot cup, clear of prop and partner. */
function solveSupportHand(fig, base0, sHand, primaryHand, lean, propPos, propQuat, localBox, propScale, towardPartner, otherFig, otherHand, probe) {
  const s = fig.scale, seated = isSeatedPose(fig, base0);
  const ext = localBox.getSize(V()).multiply(propScale);
  const minY = propWorldMinY(localBox, propPos, propQuat, propScale);
  const outD = V(...rootSpace(base0, sHand).dir(1, 0, 0));
  const backD = towardPartner.clone().negate();
  const sShape = cleanShape(handShapeFromJoints(SUPPORT_CUPPED, [0, -0.024, 0.082]), fig);
  packPropOBB(localBox, propPos, propQuat, propScale, _obb);

  // Place the supportive hand gently underneath and slightly on the person's own side of the saucer/base.
  const rad = 0.5 * Math.max(ext.x, ext.z);
  const cands = [
    pushClearOfTrunk(propPos.clone().setY(minY - 0.028 * s).addScaledVector(backD, Math.max(0.028, rad * 0.42)).addScaledVector(outD, 0.055 * s), base0, fig, 0.34),
    pushClearOfTrunk(propPos.clone().setY(minY - 0.038 * s).addScaledVector(backD, Math.max(0.042, rad * 0.55)).addScaledVector(outD, 0.072 * s), base0, fig, 0.34),
    pushClearOfTrunk(propPos.clone().setY(minY - 0.024 * s).addScaledVector(backD, Math.max(0.022, rad * 0.30)).addScaledVector(outD, 0.088 * s), base0, fig, 0.34),
  ];
  let best = null;
  tryPoses(fig, () => {
    const prev = fig.pose;
    for (const pos of cands) {
      for (const pitch of [0.06, 0.16, -0.06]) {
        const fDir = towardPartner.clone().addScaledVector(outD, -0.20).setY(pitch).normalize();
        const qBase = handQuat([fDir.x, fDir.y, fDir.z], [0, 1, 0]);
        for (const sw of [-0.75, -0.50, -0.25, 0.0, 0.25]) {
          copyPose(probe, base0); addLean(probe, lean, fig);
          probe.hands[sHand].pos = [pos.x, pos.y, pos.z];
          probe.hands[sHand].quat = [qBase.x, qBase.y, qBase.z, qBase.w];
          probe.hands[sHand].hold = 1;
          probe.hands[sHand].swivel = sw;
          probe.hands[sHand].shape = sShape;
          fig.applyPose(probe);
          const qFixed = qBase.clone();
          clampHandQuatToComfort(fig, sHand, qFixed, null);
          probe.hands[sHand].quat = [qFixed.x, qFixed.y, qFixed.z, qFixed.w];
          fig.applyPose(probe);
          const st = fig.state.hands[sHand];
          if (st.residual > 0.008) continue;
          readArmPosture(fig, sHand, _arm);
          if (_arm.inside > -0.025) continue;
          const tip = _vA.set(0, 0, 0.115 * s).applyQuaternion(solvedQuat(fig, sHand, _qA)).add(st.wrist);
          const dProp = Math.min(obbDist(st.wrist, tip, _obb), obbDist(st.elbow, st.wrist, _obb));
          const dOwn = segDist(st.wrist, tip, fig.state.hands[primaryHand].wrist, fig.state.hands[primaryHand].grasp);
          let cost = armPenalty(fig, sHand, _obb, seated);
          if (dProp < 0.016 * s) cost += 8000 * ((0.016 * s - dProp) / 0.01) ** 2;
          if (dOwn < 0.060 * s) cost += 5000 * ((0.060 * s - dOwn) / 0.02) ** 2;
          if (otherFig) cost += pairHandPenalty(otherFig, otherHand, fig, sHand, false, null) * 0.7;
          if (wristOverRad(fig, sHand) > 1e-3) cost += 4000;
          if (!best || cost < best.cost) best = { cost, pos: pos.clone(), quat: qFixed, swivel: sw, shape: sShape, ok: dProp >= 0.008 * s && wristOverRad(fig, sHand) <= 1e-3 };
        }
      }
    }
    if (prev) fig.applyPose(prev);
  });
  return best && best.ok ? best : null;
}

function measureRestAndStart(fig, base0, hand, awayPos, hasAway, probe) {
  const rest = fig.restPose(base0.root, { posture: isSeatedPose(fig, base0) ? 'seated' : 'standing' });
  const startSwivel = base0.hands[hand].swivel ?? -0.08, startRoll = base0.hands[hand].roll ?? 0, awaySwivel = hasAway ? rest.hands[hand].swivel : startSwivel, awayRoll = hasAway ? (rest.hands[hand].roll ?? 0) : startRoll;
  const shoulder = V(), startQuat = Q(), awayQuat = Q(); let elbowY = 1.05;
  tryPoses(fig, () => {
    const prev = fig.pose; fig.applyPose(rest); elbowY = fig.state.hands[hand].elbow.y;
    copyPose(probe, base0); probe.hands[hand].pos = [awayPos.x, awayPos.y, awayPos.z]; probe.hands[hand].quat = null; probe.hands[hand].hold = 0; probe.hands[hand].swivel = awaySwivel; probe.hands[hand].roll = awayRoll;
    fig.applyPose(probe); solvedQuat(fig, hand, awayQuat);
    fig.applyPose(base0); shoulder.copy(fig.state.hands[hand].shoulder); solvedQuat(fig, hand, startQuat);
    if (prev) fig.applyPose(prev);
  });
  return { shoulder, startQuat, awayQuat, elbowY, startSwivel, startRoll, awaySwivel, awayRoll };
}

// ── Main planner ────────────────────────────────────────────────────────────

/** Plans a handover from `giver` to `taker`. Returns a frozen `{ duration, events, pose, propAt, apply }`. */
export function planHandover(spec) {
  const { prop, giver, taker, meet = null, start = 0, shared = 0.24, lay = null, seed = 0, twoHanded = 'auto' } = spec ?? {};
  if (!prop?.isObject3D) throw new RangeError('planHandover: prop must be a Three.js Object3D');
  if (!giver?.figure || !taker?.figure || giver.figure === taker.figure) throw new RangeError('planHandover: giver and taker must be two different figures');
  if (!Number.isFinite(start) || start < 0 || !Number.isFinite(seed)) throw new RangeError('planHandover: start must be >= 0 and seed finite');
  const gHand = giver.hand ?? 0, tHand = taker.hand ?? 1;
  if ((gHand !== 0 && gHand !== 1) || (tHand !== 0 && tHand !== 1)) throw new RangeError('planHandover: hand must be 0 or 1');
  const gFig = giver.figure, tFig = taker.figure, stage = gFig.root.parent;
  let propAnc = prop.parent; while (propAnc && propAnc !== stage) propAnc = propAnc.parent;
  if (!stage || tFig.root.parent !== stage || !propAnc) throw new RangeError('planHandover: prop, giver, and taker must share the same stage');
  const passInfo = passPointsOf(prop);
  const gFrame = resolveGrip(prop, giver.grip ?? 0, passInfo), tFrame = resolveGrip(prop, taker.grip ?? 1, passInfo);
  if (gFrame === tFrame) throw new RangeError('planHandover: giver and taker grips must differ');
  const hDiff = Math.abs((gFig.height ?? gFig.dims.height) - (tFig.height ?? tFig.dims.height));
  if (hDiff > HANDOVER_LIMITS.maxHeightDiff + 1e-6) throw new RangeError(`planHandover: figure heights differ by ${(hDiff * 100).toFixed(0)} cm (maximum supported is 35 cm)`);
  const gBase0 = evalBase(giver.base, start, 'giver.base', gHand), tBase0 = evalBase(taker.base, start, 'taker.base', tHand);
  const gSeated = isSeatedPose(gFig, gBase0), tSeated = isSeatedPose(tFig, tBase0);
  const gFX = Math.sin(gBase0.root.yaw || 0), gFZ = Math.cos(gBase0.root.yaw || 0), tFX = Math.sin(tBase0.root.yaw || 0), tFZ = Math.cos(tBase0.root.yaw || 0);
  const dxPair = tBase0.root.x - gBase0.root.x, dzPair = tBase0.root.z - gBase0.root.z, dPair = Math.hypot(dxPair, dzPair);
  if (dPair > 0.05) {
    const ux = dxPair / dPair, uz = dzPair / dPair, gAng = Math.acos(clamp(gFX * ux + gFZ * uz, -1, 1)), tAng = Math.acos(clamp(-(tFX * ux + tFZ * uz), -1, 1));
    if (gAng > HANDOVER_LIMITS.maxTurnAway + 1e-4) throw new RangeError(`planHandover: giver (${gFig.name}) is turned ${(gAng / DEG).toFixed(0)} deg away from partner (max 60 deg); turn to each other first (planTurnInPlace)`);
    if (tAng > HANDOVER_LIMITS.maxTurnAway + 1e-4) throw new RangeError(`planHandover: taker (${tFig.name}) is turned ${(tAng / DEG).toFixed(0)} deg away from partner (max 60 deg); turn to each other first (planTurnInPlace)`);
  }
  let explicitPos = null, fixedMeetQ = null, layPos = null, layQuat = null;
  if (meet != null) {
    if (Array.isArray(meet) || meet.isVector3) explicitPos = readVec3(meet, 'meet');
    else if (typeof meet === 'object') { if (meet.position != null) explicitPos = readVec3(meet.position, 'meet.position'); if (meet.quaternion != null) fixedMeetQ = readQuat(meet.quaternion, 'meet.quaternion'); if (!explicitPos && !fixedMeetQ) throw new RangeError('planHandover: meet object must supply position and/or quaternion'); }
    else throw new RangeError('planHandover: meet must be [x, y, z], Vector3, or { position, quaternion }');
  }
  if (lay != null) {
    if (typeof lay !== 'object' || lay.position == null) throw new RangeError('planHandover: lay must be { position, quaternion? }');
    layPos = readVec3(lay.position, 'lay.position'); if (lay.quaternion != null) layQuat = readQuat(lay.quaternion, 'lay.quaternion');
  }
  const spillable = isSpillable(prop, passInfo), useTwoHanded = twoHanded === true || (twoHanded === 'auto' && passInfo.twoHanded);
  const localBox = propLocalBounds(prop), propCenterLocal = localBox.getCenter(V()).multiply(prop.scale);
  const gStartPos = readVec3(gBase0.hands[gHand].pos, 'giver.base hand'), tStartPos = readVec3(tBase0.hands[tHand].pos, 'taker.base hand');
  const hasGAway = Boolean(giver.away), hasTAway = Boolean(taker.away), gAwayPos = hasGAway ? readVec3(giver.away, 'giver.away') : gStartPos.clone(), tAwayPos = hasTAway ? readVec3(taker.away, 'taker.away') : tStartPos.clone();
  const gProbe = createPoseBuffer(), tProbe = createPoseBuffer(), gM = measureRestAndStart(gFig, gBase0, gHand, gAwayPos, hasGAway, gProbe), tM = measureRestAndStart(tFig, tBase0, tHand, tAwayPos, hasTAway, tProbe);
  prop.updateWorldMatrix(true, true);
  const gToT = V(dxPair, 0, dzPair); if (gToT.lengthSq() > 1e-6) gToT.normalize(); else gToT.set(1, 0, 0);
  const pairYaw = Math.atan2(-gToT.z, gToT.x), yawOf = (q) => 2 * Math.atan2(q.y, q.w);
  const hasExplicitGQuat = Boolean(gBase0.hands[gHand].quat), inProp = gStartPos.clone().sub(prop.position).applyQuaternion(prop.quaternion.clone().invert()).divide(prop.scale);
  const chainedHold = hasExplicitGQuat && localBox.distanceToPoint(inProp) <= 0.03;
  const twoWays = (fig, hand, frame, grip) => [false, true].map((flip) => createHoldSafe(fig, hand, prop, frame, grip, { flip }));
  const keepEdge = Boolean(layQuat && typeof giver.grip === 'string' && typeof taker.grip === 'string');
  const roles = passRoles({ prop, box: localBox, giver: { figure: gFig, hand: gHand, frame: gFrame }, taker: { figure: tFig, hand: tHand, frame: tFrame }, spill: spillable, rise: gSeated === tSeated ? 0 : gSeated ? 1 : -1, yaw: fixedMeetQ ? yawOf(fixedMeetQ) - pairYaw : 0, around: chainedHold, keepEdge });
  let gHolds;
  if (chainedHold) {
    // The giver has the thing in hand already and keeps it as it is.
    const toProp = gM.startQuat.clone().invert().multiply(prop.quaternion), frame = { ...gFrame, node: prop, origin: inProp.toArray() }, locked = { ...createHoldSafe(gFig, gHand, prop, gFrame, giver.grip ?? 0), frame, at: inProp, kind: 'round', role: Boolean(roles), exit: V(0, 0.5, -0.87), leave: 0.08, toProp, toHand: toProp.clone().invert(), spin: 0, shape: cleanShape(gBase0.hands[gHand].shape, gFig) };
    locked.attach = createGripBinding(gFig, gHand, prop, frame); locked.setSpin = () => locked; gHolds = [locked];
  } else gHolds = roles ? roles.giver() : twoWays(gFig, gHand, gFrame, giver.grip ?? 0);
  const tHolds = roles ? roles.taker(gripLocal(gHolds[0], V())) : twoWays(tFig, tHand, tFrame, taker.grip ?? 1);
  let gGripLocal = gripLocal(gHolds[0], V()), tGripLocal = gripLocal(tHolds[0], V());
  const gripMidLocal = roles ? roles.mid : gGripLocal.clone().add(tGripLocal).multiplyScalar(0.5);
  if (!roles && gGripLocal.distanceTo(tGripLocal) < 0.015 && V(...gFrame.z).dot(V(...tFrame.z)) > 0.5) throw new RangeError('planHandover: giver and taker grips occupy the same point and side on the prop');
  const loY = Math.max(gM.shoulder.y - 0.56 * gFig.scale, tM.shoulder.y - 0.56 * tFig.scale), hiY = Math.min(gM.shoulder.y - 0.16 * gFig.scale, tM.shoulder.y - 0.16 * tFig.scale);
  const defaultTarget = V(0.5 * (gM.shoulder.x + tM.shoulder.x), loY <= hiY ? clamp(0.5 * (gM.elbowY + tM.elbowY), loY, hiY) : 0.5 * (loY + hiY), 0.5 * (gM.shoulder.z + tM.shoulder.z));
  if (roles) { defaultTarget.x = lerp(defaultTarget.x, 0.5 * (gBase0.root.x + tBase0.root.x), 0.5); defaultTarget.z = lerp(defaultTarget.z, 0.5 * (gBase0.root.z + tBase0.root.z), 0.5); }
  const faceDot = gFX * tFX + gFZ * tFZ;
  if (faceDot > 0.15) { const sc = (0.24 + 0.14 * clamp((faceDot - 0.15) / 0.55)) * Math.min(gFig.scale, tFig.scale); defaultTarget.x += 0.5 * (gFX + tFX) * sc; defaultTarget.z += 0.5 * (gFZ + tFZ) * sc; }
  const gSpins = chainedHold || roles ? EDGE_SPINS : CYL_SPINS, tSpins = roles ? EDGE_SPINS : CYL_SPINS;
  const tightGrips = gGripLocal.distanceTo(tGripLocal) < 0.13, tToG = gToT.clone().negate();
  let headings = fixedMeetQ ? [fixedMeetQ] : Array.from({ length: 12 }, (_, i) => Q().setFromAxisAngle(UP, (i * 2 * pi) / 12));
  if (roles && !fixedMeetQ) {
    const toPair = Q().setFromAxisAngle(UP, pairYaw);
    headings = chainedHold ? headings.map((q) => q.multiply(roles.base)) : roles.turns.map((q) => toPair.clone().multiply(q));
  }
  const gMeetBase0 = addMeetShift(copyPose(createPoseBuffer(), gBase0), gFig, gHand, gSeated, Boolean(roles));
  const tMeetBase0 = addMeetShift(copyPose(createPoseBuffer(), tBase0), tFig, tHand, tSeated, Boolean(roles));
  const applySol = (fig, base0, hand, sol, buf) => { copyPose(buf, base0); addLean(buf, sol.lean, fig); buf.hands[hand].pos = [...sol.key.pos]; buf.hands[hand].quat = [...sol.key.quat]; buf.hands[hand].hold = 1; buf.hands[hand].swivel = sol.swivel; if (sol.key.shape) buf.hands[hand].shape = sol.key.shape; fig.applyPose(buf); };
  const solveArm = (fig, base0, hand, holds, spins, mPos, mQuat, obb, buf, seated, awayDir = null, extraSolved = null, preferHold = null, toPartner = null) => {
    const evalOne = (hold, extraLean = 0) => {
      const lr = leanToReach(fig, base0, (leaned) => {
        const dl = leaned.spine.pitch - (base0.spine.pitch || 0) + extraLean;
        if (extraLean > 0) addLean(leaned, extraLean, fig);
        else if (leaned.spineDistribution && Math.abs(dl) > 1e-6) { leaned.spineDistribution.lumbar.pitch = (base0.spineDistribution?.lumbar?.pitch || 0) + 0.42 * dl; leaned.spineDistribution.thoracic.pitch = (base0.spineDistribution?.thoracic?.pitch || 0) + 0.58 * dl; }
        const r = comfortSpin(fig, leaned, hand, (spin) => [placeKey(hold.setSpin(spin), mPos, mQuat)], { spins, swivels: SWIVELS, prefer: preferHold ? (spin) => preferHold(hold, spin) : null, solved: (f, h) => armPenalty(f, h, obb, seated, awayDir, toPartner) + (obb ? propBodyPenalty(f, obb, seated, propWorldMinY(localBox, mPos, mQuat, prop.scale)) : 0) + (extraSolved ? extraSolved(f, h, hold) : 0) });
        return { ...r, key: placeKey(hold.setSpin(r.spin), mPos, mQuat, { swivel: r.swivel }), hold };
      }, { most: Math.max(0.02, HANDOVER_LIMITS.maxLean - extraLean - (explicitPos ? 0 : 0.025)), reach: roles && !seated ? 0.835 : 0.925 });
      const totalLean = clamp(lr.lean + extraLean, 0, HANDOVER_LIMITS.maxLean);
      let residual = 0, wOver = 0, armBad = false; const cand = { ...lr.key, lean: totalLean };
      tryPoses(fig, () => {
        const prev = fig.pose; applySol(fig, base0, hand, cand, buf);
        residual = fig.state.hands[hand].residual; wOver = wristOverRad(fig, hand, _wrist, hold.kind === 'sheet' ? 2.0 * DEG : 0);
        readArmPosture(fig, hand, _arm);
        armBad = (_arm.drawnIn > 0.40 && _arm.goesOut > 0.20) || _arm.inside > -0.02;
        if (prev) fig.applyPose(prev);
      });
      return { ...cand, residual, wOver, armBad };
    };
    // Fast 2-swivel pre-screen when a role returns many candidate grips so planning stays fast without pruning good holds.
    let pool = holds;
    if (holds.length > 10 && spins.length === 1) {
      const scored = [];
      tryPoses(fig, () => {
        const prev = fig.pose;
        for (const hold of holds) {
          const k = placeKey(hold.setSpin(spins[0]), mPos, mQuat, { swivel: -0.35 });
          let bestSc = Infinity;
          for (const sw of [-0.80, -0.25, 0.25]) {
            copyPose(buf, base0);
            buf.hands[hand].pos = [...k.pos]; buf.hands[hand].quat = [...k.quat]; buf.hands[hand].hold = 1; buf.hands[hand].swivel = sw;
            if (hold.shape) buf.hands[hand].shape = hold.shape;
            fig.applyPose(buf);
            const sc = (preferHold ? preferHold(hold, spins[0]) : 0) + armPenalty(fig, hand, obb, seated, awayDir, toPartner) + (extraSolved ? extraSolved(fig, hand, hold) : 0) + 1e5 * Math.max(0, fig.state.hands[hand].residual - 0.06);
            if (sc < bestSc) bestSc = sc;
          }
          scored.push({ hold, sc: bestSc });
        }
        if (prev) fig.applyPose(prev);
      });
      scored.sort((a, b) => a.sc - b.sc);
      pool = scored.slice(0, 10).map((x) => x.hold);
    }
    const results = pool.map((hold) => evalOne(hold, 0)).sort((a, b) => a.cost - b.cost);
    // Before bending a wrist past comfort bounds, allow a subtle trunk lean across the top candidates.
    if (results[0] && results[0].wOver > 1e-3) {
      const topK = results.slice(0, Math.min(3, results.length));
      const extraLeans = gSeated !== tSeated ? [0.14, 0.24, 0.32] : [0.08];
      for (const cand of topK) {
        if (cand.lean >= 0.30) continue;
        for (const el of extraLeans) {
          if (cand.lean + el > HANDOVER_LIMITS.maxLean + 1e-3) continue;
          const alt = evalOne(cand.hold, el);
          if (alt.residual <= REACH_RESIDUAL && alt.cost + 70 * alt.lean < results[0].cost + 70 * results[0].lean) results[0] = alt;
        }
      }
      results.sort((a, b) => a.cost - b.cost);
    }
    return results;
  };
  // Cache each giver hold's start-pose wrist comfort so the planner picks a hold comfortable at BOTH start and meet.
  const gStartCache = new WeakMap();
  const gStartComfortPen = (hold) => {
    if (chainedHold || hasExplicitGQuat) return 0;
    if (gStartCache.has(hold)) return gStartCache.get(hold);
    let bestPen = Infinity;
    const baseQ = roles?.base ?? Q();
    tryPoses(gFig, () => {
      const prev = gFig.pose;
      for (let i = 0; i < 8; i++) {
        const q = Q().setFromAxisAngle(UP, (i * pi) / 4).multiply(baseQ).multiply(hold.toHand);
        for (const sw of [-0.70, -0.35, 0.0, 0.25]) {
          copyPose(gProbe, gBase0);
          gProbe.hands[gHand].pos = [gStartPos.x, gStartPos.y, gStartPos.z];
          gProbe.hands[gHand].quat = [q.x, q.y, q.z, q.w];
          gProbe.hands[gHand].hold = 1; gProbe.hands[gHand].swivel = sw;
          gFig.applyPose(gProbe);
          const ov = wristOverRad(gFig, gHand);
          const c = ov > 1e-3 ? 2600 * (ov / (10 * DEG)) ** 2 + 1200 * (ov / (10 * DEG)) : 0;
          if (c < bestPen) bestPen = c;
          if (bestPen === 0) break;
        }
        if (bestPen === 0) break;
      }
      if (prev) gFig.applyPose(prev);
    });
    gStartCache.set(hold, bestPen);
    return bestPen;
  };
  const gPreferHold = !chainedHold
    ? (hasExplicitGQuat
      ? (hold, spin) => { hold.setSpin(spin); const uY = _vE.copy(UP).applyQuaternion(_qA.copy(gM.startQuat).multiply(hold.toProp)).y; return uY < 0.985 ? 3500 * (1 - uY) : 0; }
      : (hold) => gStartComfortPen(hold))
    : null;
  let hintFor = null, hintKey = '', hintCost = 0;
  const layTiltFor = (hold) => (spillable || hold.kind === 'round' ? 0 : HANDOVER_LIMITS.layTilt);
  const tLayHint = (hold, spin, mQuat) => {
    if (hintFor === hold && hintKey === `${spin} ${mQuat.toArray()}`) return hintCost;
    hintFor = hold; hintKey = `${spin} ${mQuat.toArray()}`;
    hold.setSpin(spin);
    // When layQuat is omitted, evaluate the taker's natural side-table facing orientation rather than meet orientation.
    let qUse = layQuat;
    if (!qUse) {
      const out = V(0, 0, -1); if (hold.exit) out.copy(hold.exit); out.applyQuaternion(hold.toHand).applyQuaternion(roles?.base ?? Q());
      const own = V(tBase0.root.x - layPos.x, 0, tBase0.root.z - layPos.z).normalize().addScaledVector(V(...rootSpace(tBase0, tHand).dir(1, 0, 0)), 0.35);
      qUse = Q().setFromAxisAngle(UP, Math.atan2(own.x, own.z) - Math.atan2(out.x, out.z)).multiply(roles?.base ?? Q());
    }
    const li = buildLayDrop(layPos, qUse, hold, localBox, prop.scale, layTiltFor(hold)), k = placeKey(hold, li.tiltedPos, li.tiltedQuat); let pen = Infinity;
    tryPoses(tFig, () => {
      const prev = tFig.pose;
      packPropOBB(localBox, li.tiltedPos, li.tiltedQuat, prop.scale, _obb2);
      for (const sw of [-0.70, -0.35, 0.0, 0.25]) {
        copyPose(tProbe, tBase0); tProbe.hands[tHand].pos = [...k.pos]; tProbe.hands[tHand].quat = [...k.quat]; tProbe.hands[tHand].hold = 1; tProbe.hands[tHand].swivel = sw;
        tFig.applyPose(tProbe);
        const c = armPenalty(tFig, tHand, _obb2, tSeated) * 0.95 + (tFig.state.hands[tHand].residual > 0.04 ? 600 : 0);
        if (c < pen) pen = c;
      }
      if (prev) tFig.applyPose(prev);
    });
    return (hintCost = pen);
  };
  let bestMeet = null, bestShort = { who: 'giver', shortM: Infinity, gripY: gM.elbowY };
  const sideAxis = V(-gToT.z, 0, gToT.x);
  const lifts = roles?.lifts ?? (!gSeated && tSeated ? [-0.14, -0.06, 0.02, 0.09] : [0, 0.07, 0.14, -0.06]);
  const targetAttempts = explicitPos ? [explicitPos] : [
    ...lifts.map((up) => defaultTarget.clone().addScaledVector(UP, up)),
    defaultTarget.clone().addScaledVector(gToT, 0.08).addScaledVector(UP, gSeated && !tSeated ? 0.08 : (!gSeated && tSeated ? -0.10 : 0.03)),
    defaultTarget.clone().addScaledVector(gToT, -0.08).addScaledVector(UP, !gSeated && tSeated ? 0.02 : 0.05),
    defaultTarget.clone().addScaledVector(sideAxis, 0.06).addScaledVector(UP, !gSeated && tSeated ? -0.10 : 0),
    defaultTarget.clone().addScaledVector(sideAxis, -0.06).addScaledVector(UP, !gSeated && tSeated ? -0.10 : 0),
  ];
  const gAwayD = V(), tAwayD = V(), sameOrigin = gGripLocal.distanceTo(tGripLocal) < 0.015, useAwayG = gGripLocal.distanceTo(propCenterLocal) > 0.025 || sameOrigin, useAwayT = tGripLocal.distanceTo(propCenterLocal) > 0.025 || sameOrigin;
  for (const tgt of targetAttempts) {
    for (const mQuat of headings) {
      const mPos = explicitPos ? explicitPos.clone() : tgt.clone().sub(gripMidLocal.clone().applyQuaternion(mQuat));
      packPropOBB(localBox, mPos, mQuat, prop.scale, _obb);
      const gOut = useAwayG && !roles ? gripOutDir(gHolds[0], mQuat, propCenterLocal, gAwayD) : null, tOut = useAwayT && !roles ? gripOutDir(tHolds[0], mQuat, propCenterLocal, tAwayD) : null;
      const gRanked = solveArm(gFig, gMeetBase0, gHand, gHolds, gSpins, mPos, mQuat, _obb, gProbe, gSeated, gOut, null, gPreferHold, roles ? null : gToT);
      // Evaluate the top 3 giver holds to keep planning fast while still exploring wrist-friendly pairs.
      for (const gSol of gRanked.slice(0, 3)) {
        if (gSol.residual > (gSol.lean > 0.25 ? 0.0008 : REACH_RESIDUAL)) {
          if (gSol.residual < bestShort.shortM) bestShort = { who: 'giver', shortM: gSol.residual, gripY: gSol.key.pos[1] };
          continue;
        }
        let tSol = null, pairCost = 0;
        tryPoses(gFig, () => {
          const gp = gFig.pose; applySol(gFig, gMeetBase0, gHand, gSol, gProbe);
          tSol = solveArm(tFig, tMeetBase0, tHand, tHolds, tSpins, mPos, mQuat, _obb, tProbe, tSeated, tOut, (f, h, hold) => pairHandPenalty(gFig, gHand, f, h, tightGrips && !roles, roles && [gSol.hold, hold]), lay ? (hold, spin) => tLayHint(hold, spin, mQuat) : null, roles ? null : tToG)[0];
          tryPoses(tFig, () => { const tp = tFig.pose; applySol(tFig, tMeetBase0, tHand, tSol, tProbe); pairCost = pairHandPenalty(gFig, gHand, tFig, tHand, tightGrips && !roles, roles && [gSol.hold, tSol.hold]); if (tp) tFig.applyPose(tp); });
          if (gp) gFig.applyPose(gp);
        });
        if (tSol.residual > REACH_RESIDUAL) {
          if (tSol.residual < bestShort.shortM) bestShort = { who: 'taker', shortM: tSol.residual, gripY: tSol.key.pos[1] };
          continue;
        }
        const sideAlign = gToT.dot(_vA.copy(tGripLocal).sub(gGripLocal).applyQuaternion(mQuat));
        const armClean = !gSol.armBad && !tSol.armBad;
        const wristClean = gSol.wOver <= 1e-4 && tSol.wOver <= 1e-4;
        const leanWeight = gSeated !== tSeated ? 140 : 450;
        const total = gSol.cost + tSol.cost + pairCost + (!roles && sideAlign < 0 ? 8000 * (-sideAlign / 0.1) : 0) + 18 * (gSol.lean + tSol.lean) + (roles ? leanWeight * ((gSol.lean / 0.15) ** 2 + (tSol.lean / 0.15) ** 2) : 0);
        const pairClean = !roles || pairCost < 4000;
        const rank = (armClean ? 2 : 0) + (armClean && pairClean && wristClean ? 1 : 0);
        if (!bestMeet || rank > bestMeet.rank || (rank === bestMeet.rank && total < bestMeet.total)) {
          bestMeet = { total, rank, armClean, wristClean, mPos, mQuat, gSol, tSol };
        }
      }
    }
    if (bestMeet && bestMeet.armClean && bestMeet.wristClean && bestMeet.total < 90 && targetAttempts.indexOf(tgt) > 0) break;
  }
  if (!bestMeet) {
    const hint = explicitPos && Math.abs(bestShort.gripY - explicitPos.y) <= 0.25 ? '' : ` (grip at y = ${bestShort.gripY.toFixed(2)} m; pass an explicit meet)`;
    throw new RangeError(`planHandover: ${bestShort.who} (${bestShort.who === 'giver' ? gFig.name : tFig.name}) cannot reach meet even with 0.35 rad lean (short by ${(bestShort.shortM * 100).toFixed(1)} cm)${hint}`);
  }
  const { mPos: meetPos, mQuat: meetQuat, gSol, tSol } = bestMeet;
  // Something small is caught as it hangs (`tCatch`) and then lies in the closed hand (`tHold`).
  let gHold = gSol.hold.setSpin(gSol.spin), tCatch = tSol.hold.setSpin(tSol.spin);
  // Apply continuous micro-alignment with the exact meet-time gaze posture so wrists stay inside comfort bounds.
  const meetGazePt = toVec3Raw(placeKey(gHold, meetPos, meetQuat).pos).add(toVec3Raw(placeKey(tCatch, meetPos, meetQuat).pos)).multiplyScalar(0.5);
  const meetMaxPitch = gSeated !== tSeated ? 0.22 : 0.28;
  const gMeetGaze = { target: meetGazePt, opts: { weight: 1, maxYaw: 0.52, maxPitch: meetMaxPitch, thoraxShare: Math.max(0, 0.18 * (1 - gSol.lean / HANDOVER_LIMITS.maxLean)) } };
  const tMeetGaze = { target: meetGazePt, opts: { weight: 1, maxYaw: 0.52, maxPitch: meetMaxPitch, thoraxShare: Math.max(0, 0.18 * (1 - tSol.lean / HANDOVER_LIMITS.maxLean)) } };
  const meetMaxDelta = (h) => (h.kind === 'sheet' ? (h.thick ? (gSeated !== tSeated ? 9.0 * DEG : 2.5 * DEG) : 5.0 * DEG) : fixedMeetQ ? 46 * DEG : 34 * DEG);
  const meetMargin = spillable ? 0.9 * DEG : 2.8 * DEG;
  // Nudge keyframe swivel slightly outward when dressed-body outline shows the upper arm grazing the trunk.
  const clearPoseSwivel = (fig, base0, hand, pos, quat, sw0, lean, shape, gaze, allowOver, probe) => {
    if (!fig.garments || !roles) return sw0;
    let bestSw = sw0;
    tryPoses(fig, () => {
      const prev = fig.pose;
      const outline = createBodyOutline(fig);
      copyPose(probe, base0); addLean(probe, lean, fig);
      probe.hands[hand].pos = [pos.x, pos.y, pos.z]; probe.hands[hand].quat = [quat.x, quat.y, quat.z, quat.w];
      probe.hands[hand].hold = 1; probe.hands[hand].swivel = sw0;
      if (shape) probe.hands[hand].shape = shape;
      if (gaze) applyGazeToward(fig, probe, gaze.target, gaze.opts);
      fig.applyPose(probe); outline.update(null, { unpressed: true });
      const dep0 = armDepth(fig, hand, { outline, includeHand: false, from06: false, signed: true, skipUpdate: true });
      if (dep0 > -0.005) {
        let bestDep = dep0;
        for (const ds of [0.04, 0.08, 0.12, 0.16, 0.22, 0.28, 0.36, 0.44]) {
          const sw = clamp(sw0 + ds, -1.02, 0.44);
          probe.hands[hand].swivel = sw; fig.applyPose(probe);
          if (fig.state.hands[hand].residual > REACH_RESIDUAL) continue;
          readArmPosture(fig, hand, _arm);
          if ((_arm.drawnIn > 0.38 && _arm.goesOut > 0.18) || _arm.inside > -0.025 || _arm.abduction > 42) continue;
          if (wristOverRad(fig, hand, _wrist, 0) > allowOver) continue;
          const dep = armDepth(fig, hand, { outline, includeHand: false, from06: false, signed: true, skipUpdate: true });
          if (dep < bestDep - 0.0003) { bestDep = dep; bestSw = sw; }
          if (bestDep <= -0.006) break;
        }
      }
      if (prev) fig.applyPose(prev);
    });
    return bestSw;
  };
  {
    const kg0 = placeKey(gHold, meetPos, meetQuat, { swivel: gSol.swivel });
    gSol.swivel = clearPoseSwivel(gFig, gMeetBase0, gHand, toVec3Raw(kg0.pos), Q().set(...kg0.quat), gSol.swivel, gSol.lean, gHold.shape, gMeetGaze, 1e-4, gProbe);
    const kt0 = placeKey(tCatch, meetPos, meetQuat, { swivel: tSol.swivel });
    tSol.swivel = clearPoseSwivel(tFig, tMeetBase0, tHand, toVec3Raw(kt0.pos), Q().set(...kt0.quat), tSol.swivel, tSol.lean, tCatch.shape, tMeetGaze, 1e-4, tProbe);
  }
  if (!chainedHold && meetMaxDelta(gHold) > 0) gHold = refineHoldWrist(gFig, gMeetBase0, gHand, gHold, gSol.lean, gSol.swivel, meetPos, meetQuat, gProbe, meetMaxDelta(gHold), meetMargin, gMeetGaze);
  if (meetMaxDelta(tCatch) > 0) tCatch = refineHoldWrist(tFig, tMeetBase0, tHand, tCatch, tSol.lean, tSol.swivel, meetPos, meetQuat, tProbe, meetMaxDelta(tCatch), meetMargin, tMeetGaze);
  const tHold = tCatch.rest ?? tCatch, falls = Boolean(tCatch.rest), tIsBook = isFlat(tHold);
  gGripLocal = gripLocal(gHold, V()); tGripLocal = gripLocal(tHold, V());
  const gHoldShape = cleanShape(gHold.shape, gFig), tHoldShape = cleanShape(tHold.shape, tFig), tCatchShape = falls ? cleanShape(tCatch.shape, tFig) : tHoldShape;
  const gMeetKey = placeKey(gHold, meetPos, meetQuat, { swivel: gSol.swivel, shape: gHoldShape }), tMeetKey = placeKey(tCatch, meetPos, meetQuat, { swivel: tSol.swivel, shape: tHoldShape });
  const gMeetPos = toVec3Raw(gMeetKey.pos), tMeetPos = toVec3Raw(tMeetKey.pos), gMeetQuat = Q().set(...gMeetKey.quat), tMeetQuat = Q().set(...tMeetKey.quat);
  const keepUpright = spillable || Boolean(roles) || _vE.copy(UP).applyQuaternion(meetQuat).y > Math.cos(HANDOVER_LIMITS.maxUprightTilt);
  let gStartToProp = null;
  if (!hasExplicitGQuat && keepUpright) {
    const level = levelled(meetQuat, roles?.base ?? Q());
    const uSol = comfortSpin(gFig, gBase0, gHand, (a) => [freezeKey(gStartPos, Q().setFromAxisAngle(UP, a).multiply(level).multiply(gHold.toHand), 1, gM.startSwivel, gHoldShape)], {
      spins: CYL_SPINS, swivels: SWIVELS,
      solved: (f, h, k) => { _qB.set(...k.quat).multiply(gHold.toProp); _vD.copy(gGripLocal).applyQuaternion(_qB).negate().add(f.state.hands[h].grasp); packPropOBB(localBox, _vD, _qB, prop.scale, _obb); return armPenalty(f, h, _obb, gSeated) + propBodyPenalty(f, _obb, gSeated, propWorldMinY(localBox, _vD, _qB, prop.scale)); },
    });
    const uprightPropQ = Q().setFromAxisAngle(UP, uSol.spin).multiply(level);
    const candQ = uprightPropQ.clone().multiply(gHold.toHand); let uRes = 1;
    tryPoses(gFig, () => {
      const prev = gFig.pose; copyPose(gProbe, gBase0); gProbe.hands[gHand].pos = [gStartPos.x, gStartPos.y, gStartPos.z]; gProbe.hands[gHand].quat = [candQ.x, candQ.y, candQ.z, candQ.w]; gProbe.hands[gHand].hold = 1; gProbe.hands[gHand].swivel = uSol.swivel; gProbe.hands[gHand].shape = gHoldShape; gFig.applyPose(gProbe);
      uRes = gFig.state.hands[gHand].residual;
      // Align the starting hand wrist within comfort bounds while keeping spillable props strictly upright and clear of walls.
      const startMargin = spillable ? 0.6 * DEG : 2.6 * DEG;
      if (wristOverRad(gFig, gHand, _wrist, startMargin) > 1e-4) {
        const beforeQ = candQ.clone();
        const maxStartDelta = spillable ? 28 * DEG : 38 * DEG;
        const clampMargin = spillable ? 1.4 * DEG : 3.6 * DEG;
        for (let it = 0; it < 3; it++) {
          if (!clampHandQuatToComfort(gFig, gHand, candQ, null, clampMargin)) break;
          const dStart = beforeQ.angleTo(candQ);
          if (dStart > maxStartDelta) { _qD.copy(candQ); candQ.copy(beforeQ).slerp(_qD, maxStartDelta / dStart); break; }
          gProbe.hands[gHand].quat = [candQ.x, candQ.y, candQ.z, candQ.w];
          gFig.applyPose(gProbe);
          if (wristOverRad(gFig, gHand, _wrist, startMargin) <= 1e-4) break;
        }
        if (spillable && beforeQ.angleTo(candQ) > 1e-4) {
          gStartToProp = candQ.clone().invert().multiply(uprightPropQ);
        }
      }
      if (prev) gFig.applyPose(prev);
    });
    if (uRes <= REACH_RESIDUAL + 0.002) { gM.startQuat.copy(candQ); gM.startSwivel = uSol.swivel; }
    else if (spillable) throw new RangeError(`planHandover: giver (${gFig.name}) cannot hold ${prop.name} upright at start pose`);
  }
  if (spillable) {
    const startPropQ = _qA.copy(gM.startQuat).multiply(gStartToProp ?? gHold.toProp);
    const tilt = Math.max(Math.acos(clamp(_vE.copy(UP).applyQuaternion(startPropQ).y, -1, 1)), Math.acos(clamp(_vE.copy(UP).applyQuaternion(meetQuat).y, -1, 1)));
    if (tilt > HANDOVER_LIMITS.maxUprightTilt + 1e-3) throw new RangeError(`planHandover: ${prop.name} tilts ${(tilt / DEG).toFixed(1)} deg (upright liquid limit is 8 deg)`);
  }

  // Optional supportive second hand for hot tea and cup-with-saucer handovers.
  let gSupport = null, tSupport = null;
  if (useTwoHanded) {
    tryPoses(gFig, () => tryPoses(tFig, () => {
      const gp = gFig.pose, tp = tFig.pose;
      applySol(gFig, gBase0, gHand, gSol, gProbe);
      applySol(tFig, tBase0, tHand, tSol, tProbe);
      gSupport = solveSupportHand(gFig, gBase0, 1 - gHand, gHand, gSol.lean, meetPos, meetQuat, localBox, prop.scale, gToT, tFig, tHand, gProbe);
      tSupport = solveSupportHand(tFig, tBase0, 1 - tHand, tHand, tSol.lean, meetPos, meetQuat, localBox, prop.scale, tToG, gFig, gHand, tProbe);
      if (gp) gFig.applyPose(gp); if (tp) tFig.applyPose(tp);
    }));
  }

  // The fingers open while the thing still rests in them, and go on opening as the hand leaves.
  const pullDist = gHold.leave ? gHold.leave * gFig.scale : HANDOVER_LIMITS.pullBackDist, pullDur = clamp(pullDist / 0.34, PULL_DUR, 0.32);
  const gOpenShape = makeOpenShape(gHoldShape, gFig, gHold.wide ? 0.4 : gHold.kind === 'dish' ? 0.2 : gHold.kind === 'sheet' ? 0.55 : 0.35, gHold), gOpenPlan = planHandTransition(gHoldShape, gOpenShape, { duration: HANDOVER_LIMITS.openStillDur, figure: gFig });
  const gOpenDur = Math.max(HANDOVER_LIMITS.openStillDur, gOpenPlan.duration), gPullShapePlan = planHandTransition(gOpenShape, makeOpenShape(gHoldShape, gFig, gHold.kind === 'dish' ? 0.4 : 1, gHold, -1), { duration: pullDur, figure: gFig }), gPullEndShape = copyHandShape(createHandShapeBuffer(), gPullShapePlan.sample(pullDur));
  if (!Number.isFinite(shared) || shared < 0.04 || shared > 0.5) throw new RangeError(`planHandover: shared (${shared} s) must lie in [0.04, 0.50] s`);
  const gAwayShape = resolveHandShape(gBase0.hands[gHand].shape), tAwayShape = resolveHandShape(tBase0.hands[tHand].shape);
  let layInfo = null, tLayKey = null, tLayLean = 0, tLayYaw = 0, tLayHold = tHold, tLayOpenShape = null, tLayOpenPlan = null, layExit = null;
  if (lay) {
    // Natural torso yaw turn toward a side-table lay target keeps wrists relaxed without twisting across the body.
    const tRy = tBase0.root.yaw || 0, tCs = Math.cos(tRy), tSn = Math.sin(tRy);
    const ldx = layPos.x - tBase0.root.x, ldz = layPos.z - tBase0.root.z;
    const layFwd = ldx * tSn + ldz * tCs, layLeft = ldx * tCs - ldz * tSn;
    const tSide = tHand ? 1 : -1;
    const sameSide = layLeft * tSide > 0;
    tLayYaw = clamp(Math.atan2(layLeft, Math.max(0.22, layFwd)) * (sameSide ? 0.22 : 0.56), sameSide ? -0.16 : -0.34, sameSide ? 0.16 : 0.34);
    const tLayBase0 = copyPose(createPoseBuffer(), tMeetBase0);
    tLayBase0.spine.yaw = (tLayBase0.spine.yaw || 0) + tLayYaw;
    // Without a given turn something round may stand any way it likes, and a flat thing has some choice.
    const free = layQuat ? 1 : roles?.kind === 'round' || roles?.kind === 'dish' ? 24 : 5, spread = free === 24 ? pi / 12 : 0.35;
    if (!layQuat) {
      // Laid with the hand on the near side: it can leave toward the own body.
      const out = V(0, 0, -1); if (tHold.exit) out.copy(tHold.exit); out.applyQuaternion(tHold.toHand).applyQuaternion(roles?.base ?? Q());
      const own = V(tBase0.root.x - layPos.x, 0, tBase0.root.z - layPos.z).normalize().addScaledVector(V(...rootSpace(tBase0, tHand).dir(1, 0, 0)), 0.35);
      layQuat = Q().setFromAxisAngle(UP, Math.atan2(own.x, own.z) - Math.atan2(out.x, out.z)).multiply(roles?.base ?? Q());
    }
    if (spillable && Math.acos(clamp(_vE.copy(UP).applyQuaternion(layQuat).y, -1, 1)) > HANDOVER_LIMITS.maxUprightTilt + 1e-3) throw new RangeError(`planHandover: lay quaternion tilts ${prop.name} past 8 deg`);
    // While carrying to a side table, fingers naturally reorient slightly on a cylinder or along the held edge.
    const layHoldPool = roles?.kind === 'round'
      ? [tHold, ...tHolds.filter((h) => h !== tHold && Math.abs(h.at.y - tHold.at.y) < 0.005).slice(0, 8)]
      : roles?.kind === 'sheet'
        ? [tHold, ...tHolds.filter((h) => h !== tHold && h.at.distanceTo(tHold.at) < 0.002).slice(0, 8)]
        : [tHold];
    let lSol = null;
    for (let i = 0; i < free; i++) {
      const q = Q().setFromAxisAngle(UP, (i % 2 ? 1 : -1) * Math.ceil(i / 2) * spread).multiply(layQuat);
      for (const lh of layHoldPool) {
        const info = buildLayDrop(layPos, q, lh, localBox, prop.scale, layTiltFor(lh));
        packPropOBB(localBox, info.tiltedPos, info.tiltedQuat, prop.scale, _obb);
        const sol = solveArm(tFig, tLayBase0, tHand, [lh], [lh.spin], info.tiltedPos, info.tiltedQuat, _obb, tProbe, tSeated)[0];
        const reorientPen = lh === tHold ? 0 : 12 * lh.toHand.angleTo(tHold.toHand);
        const cost = sol.cost + reorientPen + (sol.residual > REACH_RESIDUAL ? 1e6 * sol.residual : 0);
        if (!lSol || (sol.wOver <= 1e-4 && lSol.wOver > 1e-4 && sol.residual <= REACH_RESIDUAL) || ((sol.wOver <= 1e-4) === (lSol.wOver <= 1e-4) && cost < lSol.total)) {
          lSol = { ...sol, total: cost, q, hold: lh };
          layInfo = info;
        }
      }
      if (lSol && lSol.wOver <= 1e-4 && lSol.residual <= REACH_RESIDUAL && lSol.total < 80) break;
    }
    tLayHold = lSol.hold;
    const layGaze = { target: layPos.clone().addScaledVector(UP, 0.02), opts: { weight: 1, maxYaw: 0.52, maxPitch: meetMaxPitch, thoraxShare: Math.max(0, 0.18 * (1 - Math.max(tSol.lean, lSol.lean) / HANDOVER_LIMITS.maxLean)) } };
    const tLayRefinedFull = refineHoldWrist(tFig, tLayBase0, tHand, tLayHold, lSol.lean, lSol.swivel, layInfo.tiltedPos, layInfo.tiltedQuat, tProbe, 54 * DEG, 3.0 * DEG, layGaze);
    const tLayRefinedMid = tLayRefinedFull !== tLayHold ? refineHoldWrist(tFig, tLayBase0, tHand, tLayHold, lSol.lean, lSol.swivel, layInfo.tiltedPos, layInfo.tiltedQuat, tProbe, 34 * DEG, 3.0 * DEG, layGaze) : tLayHold;
    const tLayRefinedMild = tLayRefinedFull !== tLayHold ? refineHoldWrist(tFig, tLayBase0, tHand, tLayHold, lSol.lean, lSol.swivel, layInfo.tiltedPos, layInfo.tiltedQuat, tProbe, 20 * DEG, 3.0 * DEG, layGaze) : tLayHold;
    layQuat = lSol.q; packPropOBB(localBox, layInfo.tiltedPos, layInfo.tiltedQuat, prop.scale, _obb);
    if (lSol.residual > REACH_RESIDUAL) throw new RangeError(`planHandover: taker (${tFig.name}) cannot reach lay even with 0.35 rad lean (short by ${(lSol.residual * 100).toFixed(1)} cm)`);
    tLayLean = lSol.lean;
    // Try wrist-comfortable lay hold first; step down refinement if exit clearance needs it.
    const layCands = [tLayRefinedFull, tLayRefinedMid, tLayRefinedMild, tLayHold].filter((h, idx, arr) => arr.indexOf(h) === idx);
    for (const candHold of layCands) {
      const kRaw = placeKey(candHold, layInfo.tiltedPos, layInfo.tiltedQuat, { swivel: lSol.swivel, shape: tHoldShape });
      const laySw = clearPoseSwivel(tFig, tLayBase0, tHand, toVec3Raw(kRaw.pos), Q().set(...kRaw.quat), kRaw.swivel, tLayLean, tHoldShape, layGaze, 1e-3, tProbe);
      const kCand = laySw === kRaw.swivel ? kRaw : { ...kRaw, swivel: laySw };
      const oShape = makeOpenShape(tHoldShape, tFig, candHold.kind === 'sheet' ? 1 : 0.8, candHold.kind === 'sheet' ? { ...candHold, idle: [1, 2, 3, 4] } : candHold);
      const exCand = solveLayExit(tFig, tLayBase0, tHand, candHold, toVec3Raw(kCand.pos), Q().set(...kCand.quat), kCand.swivel, tLayLean, tAwayPos, tM.awayQuat, layPos, layQuat, layInfo, localBox, prop.scale, oShape, tProbe);
      if (exCand?.ok || !layExit) {
        tLayHold = candHold; tLayKey = kCand; tLayOpenShape = oShape; layExit = exCand;
        if (exCand?.ok) break;
      }
    }
    tLayOpenPlan = planHandTransition(tHoldShape, tLayOpenShape, { duration: 0.24, figure: tFig });
    if (!layExit?.ok) throw new RangeError(`planHandover: taker (${tFig.name}) has no clear exit path after laying ${prop.name}; turn its grip toward the taker or move lay farther away`);
  }
  const tCarry = !lay && !hasTAway ? solveCarryTarget(tFig, tBase0, tHand, tHold, localBox, gBase0, falls ? tMeetQuat.clone().multiply(tHold.toProp) : keepUpright ? levelled(meetQuat, roles?.base ?? Q()) : meetQuat, spillable) : null;
  const gAwayFromT = gMeetPos.clone().sub(tMeetPos), tAwayFromG = tMeetPos.clone().sub(gMeetPos);
  if (gAwayFromT.lengthSq() > 1e-6) { gAwayFromT.normalize(); tAwayFromG.normalize(); }
  const gExitDir = gripExitDir(gHold, meetQuat, gMeetQuat, propCenterLocal, gAwayFromT, V()), tApproachDir = gripExitDir(tHold, meetQuat, tMeetQuat, propCenterLocal, tAwayFromG, V());
  const gPullPos = gMeetPos.clone().addScaledVector(gExitDir, pullDist);
  const gHangPos = gPullPos.clone().addScaledVector(gExitDir, 0.014 * gFig.scale).addScaledVector(UP, -0.008 * gFig.scale);
  const microArc = (hash01(seed + 17) - 0.5) * 0.02, microGaze = (hash01(seed + 53) - 0.5) * 0.04;
  const gOutV = V(...rootSpace(gBase0, gHand).dir(1, 0, 0)), tOutV = V(...rootSpace(tBase0, tHand).dir(1, 0, 0));
  const gStartClose = Math.hypot(gStartPos.x - gBase0.root.x, gStartPos.z - gBase0.root.z) < 0.22 * gFig.scale;
  const gOfferCurve = makeClearCurve(gStartPos, gMeetPos, gBase0, gFig, gOutV, { lift: 0.03 + microArc, out1: gStartClose ? 0.16 : 0.07, out2: 0.04, lead: gStartClose ? gToT : null, minR1: gStartClose ? 0.54 : 0.31 });
  const gRetCurve = makeClearCurve(gHangPos, gAwayPos, gBase0, gFig, gOutV, { lift: 0.03, out1: 0.14, out2: 0.08, lead: gExitDir });
  const tReachDist = tStartPos.distanceTo(tMeetPos);
  const tM1 = radialPush(tStartPos.clone().lerp(tMeetPos, 0.36).addScaledVector(tOutV, (tSeated || tIsBook ? 0.15 : 0.09) * tFig.scale).addScaledVector(UP, (0.04 + microArc) * tFig.scale), tBase0.root, (tSeated || tIsBook ? 0.32 : 0.26) * tFig.scale);
  if (tSeated && tM1.y < tBase0.hips.dy + 0.16 * tFig.scale) tM1.y = tBase0.hips.dy + 0.16 * tFig.scale;
  const tApproachCurve = new T.CubicBezierCurve3(tStartPos.clone(), tM1, tMeetPos.clone().addScaledVector(tApproachDir, Math.max(0.11, 0.22 * tReachDist) * tFig.scale).addScaledVector(tOutV, tIsBook ? 0.08 * tFig.scale : 0), tMeetPos.clone());
  const tDestPos = lay ? toVec3Raw(tLayKey.pos) : (tCarry ? tCarry.pos0 : tAwayPos), tDestQuat = lay ? Q().set(...tLayKey.quat) : (tCarry ? tCarry.quat : tMeetQuat);
  const rigidVerticalLay = Boolean(lay && (spillable || tHold.kind === 'round'));
  const tCarryCurve = makeClearCurve(tMeetPos, tDestPos, tBase0, tFig, tOutV, {
    lift: lay ? 0.05 : 0.025,
    out1: tSeated ? 0.16 : roles ? (lay ? 0.18 : 0) : 0.12,
    out2: tSeated ? 0.11 : roles ? (lay ? 0.12 : 0.04) : 0.07,
    first: roles && !lay ? gToT : null,
    verticalEnd: rigidVerticalLay ? 0.072 * tFig.scale : 0,
  });

  // Pre-solve wrist-comfortable mid-arc swivels and release/transit quaternions so wrists stay relaxed on every frame.
  const gOfferMid = solveArcMid(gFig, gBase0, gHand, gOfferCurve.getPoint(0.5, V()), gM.startQuat.clone().slerp(gMeetQuat, 0.5), 0.5 * (gM.startSwivel + gSol.swivel), 0.5 * gSol.lean, gSeated, spillable ? gHold.toProp : null, gProbe, gHoldShape);
  const tAppMid = solveArcMid(tFig, tBase0, tHand, tApproachCurve.getPoint(0.65, V()), tM.startQuat.clone().slerp(tMeetQuat, 0.65), 0.5 * (tM.startSwivel + tSol.swivel), 0.65 * tSol.lean, tSeated, null, tProbe, tAwayShape);
  const tDestSwivel = lay ? tLayKey.swivel : (tCarry ? tCarry.swivel : tSol.swivel);
  const tCarryMid = solveArcMid(tFig, tBase0, tHand, tCarryCurve.getPoint(0.5, V()), tMeetQuat.clone().slerp(tDestQuat, 0.5), 0.5 * (tSol.swivel + tDestSwivel), 0.5 * (tSol.lean + (lay ? tLayLean : 0)), tSeated, spillable ? tHold.toProp : null, tProbe, tHoldShape);
  tCarryMid.swivel = clearPoseSwivel(tFig, tBase0, tHand, tCarryCurve.getPoint(0.5, V()), tCarryMid.quat, tCarryMid.swivel, 0.5 * (tSol.lean + (lay ? tLayLean : 0)), tHoldShape, null, 1e-3, tProbe);
  const gPullCalm = solveArcMid(gFig, gBase0, gHand, gHangPos, gMeetQuat, gSol.swivel, gSol.lean * 0.7, gSeated, null, gProbe, gPullEndShape);

  // Supportive second-hand trunk-safe curves & smooth shape transitions when two-handed mode is active.
  const gSuppHand = 1 - gHand, tSuppHand = 1 - tHand;
  const gSuppStartPos = gSupport ? readVec3(gBase0.hands[gSuppHand].pos, 'giver support') : null;
  const tSuppStartPos = tSupport ? readVec3(tBase0.hands[tSuppHand].pos, 'taker support') : null;
  const gSuppOutV = gSupport ? V(...rootSpace(gBase0, gSuppHand).dir(1, 0, 0)) : null;
  const tSuppOutV = tSupport ? V(...rootSpace(tBase0, tSuppHand).dir(1, 0, 0)) : null;
  const gSuppCurve = gSupport ? makeClearCurve(gSuppStartPos, gSupport.pos, gBase0, gFig, gSuppOutV, { lift: 0.02, out1: 0.18, out2: 0.10 }) : null;
  const tSuppCurve = tSupport ? makeClearCurve(tSuppStartPos, tSupport.pos, tBase0, tFig, tSuppOutV, { lift: 0.02, out1: 0.18, out2: 0.10 }) : null;
  const gSuppStartShape = gSupport ? cleanShape(gBase0.hands[gSuppHand].shape, gFig) : null;
  const tSuppStartShape = tSupport ? cleanShape(tBase0.hands[tSuppHand].shape, tFig) : null;
  const tSuppCarryPos = tSupport && !lay ? pushClearOfTrunk(tSupport.pos.clone().add(tDestPos).sub(tMeetPos).addScaledVector(tSuppOutV, 0.075 * tFig.scale), tBase0, tFig, 0.36) : null;
  const tSuppCarryCurve = tSupport && tSuppCarryPos ? makeClearCurve(tSupport.pos, tSuppCarryPos, tBase0, tFig, tSuppOutV, { lift: 0.015, out1: 0.16, out2: 0.10 }) : null;
  // Validate support curves stay clear of both trunks (`_arm.inside < -0.025`); disable a support hand if its transit would clip the torso.
  const verifySuppCurve = (fig, base0, sHand, curve, sup, pr, isCarry = false) => {
    if (!sup || !curve) return sup;
    let clean = true;
    tryPoses(fig, () => {
      const prev = fig.pose;
      for (const w of [0.25, 0.5, 0.75, 1.0]) {
        curve.getPoint(w, _vE);
        copyPose(pr, base0);
        pr.hands[sHand].pos = [_vE.x, _vE.y, _vE.z];
        pr.hands[sHand].quat = [sup.quat.x, sup.quat.y, sup.quat.z, sup.quat.w];
        pr.hands[sHand].hold = isCarry ? 1 : minJerk(clamp((w - 0.25) / 0.65));
        pr.hands[sHand].swivel = isCarry ? sup.swivel : lerp(base0.hands[sHand].swivel ?? -0.18, sup.swivel, w) + 0.20 * Math.sin(pi * w) ** 2;
        fig.applyPose(pr);
        readArmPosture(fig, sHand, _arm);
        if (_arm.inside > -0.025) { clean = false; break; }
      }
      if (prev) fig.applyPose(prev);
    });
    return clean ? sup : null;
  };
  gSupport = verifySuppCurve(gFig, gBase0, gSuppHand, gSuppCurve, gSupport, gProbe, false);
  tSupport = verifySuppCurve(tFig, tBase0, tSuppHand, tSuppCurve, tSupport, tProbe, false);
  if (tSupport && tSuppCarryCurve && !verifySuppCurve(tFig, tBase0, tSuppHand, tSuppCarryCurve, tSupport, tProbe, true)) tSupport = null;

  const gFace0 = evalBodyFrames(gFig, gBase0, createBodyFrames()).head.clone(), tFace0 = evalBodyFrames(tFig, tBase0, createBodyFrames()).head.clone();
  const gDyn = typeof giver.base === 'function', tDyn = typeof taker.base === 'function';
  const gBuf = createPoseBuffer(), tBuf = createPoseBuffer(), gazeTarget = V(), gazeOpts = { weight: 0, maxYaw: 0.52, maxPitch: gSeated !== tSeated ? 0.22 : 0.28, thoraxShare: 0 };
  const propBufPos = V(), propBufQuat = Q(), applyOut = Object.freeze({ giver: gBuf, taker: tBuf });
  const turnDur = (q0, q1) => (q0.angleTo(q1) / DEG) * (1.875 / PEAK_SPIN_RATE);
  const metaOf = (b) => Object.freeze({
    prop,
    giver: Object.freeze({ figure: gFig, hand: gHand, frame: gHold.frame, hold: gHold, supportHand: gSupport ? gSuppHand : null }),
    taker: Object.freeze({ figure: tFig, hand: tHand, frame: tHold.frame, hold: tHold, supportHand: tSupport ? tSuppHand : null }),
    meet: Object.freeze({ position: meetPos.clone(), quaternion: meetQuat.clone() }),
    lay: lay ? Object.freeze({ position: layPos.clone(), quaternion: layQuat.clone(), dropStart: b.tDropStart, touch: b.tTouch }) : null,
    leans: Object.freeze({ giver: gSol.lean, taker: tSol.lean, takerLay: tLayLean }),
    twoHanded: Boolean(gSupport || tSupport),
    pattern: passInfo.pattern,
    seed,
  });
  let built = null, fallback = null;
  function buildAtPace(pace, detour = 0, swBump = 0) {
    const seamRelQuat = Q(), seamPosOff = V();
    const midOf = (q0, q1) => (detour ? q0.clone().slerp(q1, 0.5).premultiply(Q().setFromAxisAngle(UP, detour)) : null);
    const gOfferMidQ = detour ? midOf(gM.startQuat, gMeetQuat) : (gOfferMid.changed ? gOfferMid.quat : null);
    const tMidQ = detour ? midOf(tM.startQuat, tMeetQuat) : (tAppMid.changed ? tAppMid.quat : null);
    const gRetMidQ = midOf(gPullCalm.quat, gM.awayQuat);
    const tCarryMidQ = swBump ? midOf(tMeetQuat, tDestQuat) : (tCarryMid.changed ? tCarryMid.quat : null);
    const tLayRetMidQ = lay ? midOf(layExit.clearQuat, tM.awayQuat) : null;
    const slerpQ = (q0, q1, mid, w, out) => { if (!mid) return out.copy(q0).slerp(q1, w); _qA.copy(q0).slerp(mid, w); _qB.copy(mid).slerp(q1, w); return out.copy(_qA).slerp(_qB, w); };
    const reachPace = Math.min(pace, 1.45), gOfferDur = Math.max(0.55, planReachDuration(gStartPos.distanceTo(gMeetPos)), turnDur(gM.startQuat, gMeetQuat)) * pace;
    const tOfferEnd = start + gOfferDur, tTakeStart = start + HANDOVER_LIMITS.offerTakeShare * gOfferDur;
    const tReachBase = Math.max(0.60, planReachDuration(tReachDist), turnDur(tM.startQuat, tMeetQuat)) * reachPace, tTaken0 = Math.max(tOfferEnd + 0.08, tTakeStart + tReachBase);
    const tReachGrasp = makeReachGrasp(tAwayShape, tCatchShape, tTaken0 - tTakeStart, tFig, tCatch), tTaken = Math.max(tTaken0, tTakeStart + tReachGrasp.duration);
    const tLet = tTaken + shared, tClear = tLet + gOpenDur, gPullEnd = tClear + pullDur;
    // Brief open-hand follow-through hang-time after release before dropping to rest.
    const hangDur = HANDOVER_LIMITS.releaseHangDur;
    const gHangEnd = gPullEnd + hangDur;
    const gClosePlan = planHandTransition(gPullEndShape, gAwayShape, { figure: gFig });
    const gRetDur = Math.max(0.68, planReachDuration(gHangPos.distanceTo(gAwayPos)), turnDur(gMeetQuat, gM.awayQuat), gClosePlan.duration) * pace;
    const gRelax = planHandTransition(gPullEndShape, gAwayShape, { duration: gRetDur * 0.65, figure: gFig }), gRetEnd = gHangEnd + gRetDur, tShut = falls ? planHandTransition(tCatchShape, tHoldShape, { duration: 0.34, figure: tFig }) : null, tTakeMoveStart = tClear + (falls ? tShut.duration + 0.08 : roles ? pullDur + 0.03 : TAKE_MOVE_LAG), dropDur = lay && layInfo.tilt > 0 ? HANDOVER_LIMITS.layDropDur : 0, clearDur = (tIsBook ? 0.32 : LAY_CLEAR_DUR) * pace, dropWait = tIsBook ? (clearDur - 0.03) * (tHold.kind === 'sheet' ? 0.54 : 1) : 0;
    let tTouch = tTakeMoveStart, tDropStart = tTakeMoveStart, tLaid = null, tFree = gRetEnd, tCarryDur = 0, tLayRetDur = 0, tLayClearEnd = 0, tLayClosePlan = null;
    if (lay) {
      tCarryDur = Math.max(0.82, planReachDuration(tMeetPos.distanceTo(tDestPos)), (tMeetQuat.angleTo(tDestQuat) / DEG) * (1.875 / 155)) * pace;
      const openLead = rigidVerticalLay ? HANDOVER_LIMITS.rigidLayStabilize : HANDOVER_LIMITS.layOpenLead;
      tTouch = tTakeMoveStart + tCarryDur; tDropStart = tTouch + Math.max(openLead - dropDur, tLayOpenPlan.duration);
      tLaid = tDropStart + dropWait + dropDur; tLayClearEnd = tDropStart + clearDur;
      tLayClosePlan = planHandTransition(tLayOpenShape, tAwayShape, { duration: 0.60 * pace, figure: tFig });
      tLayRetDur = Math.max(0.68, planReachDuration(layExit.cP.distanceTo(tAwayPos)), turnDur(layExit.clearQuat, tM.awayQuat), tLayClosePlan.duration + 0.08) * pace;
      tFree = Math.max(gRetEnd, tLayClearEnd + tLayRetDur);
    } else { tCarryDur = Math.max(0.70, planReachDuration(tMeetPos.distanceTo(tDestPos)), turnDur(tMeetQuat, tDestQuat)) * pace; tFree = Math.max(gRetEnd, tTakeMoveStart + tCarryDur, tLet + 2.35 + 0.45 * Math.max(1, pace * 0.85)); }
    const duration = tFree;
    const gStartKey = freezeKey(gStartPos, gM.startQuat, 1, gM.startSwivel, gHoldShape, gM.startRoll);
    const gScore = createScore(gFig, gBase0, { from: gHand === 0 ? [gStartKey, null] : [null, gStartKey] });
    if (start > 0) gScore.wait(gHand, start);
    gScore.wait(gHand, gOfferDur, { overlay: (u, _dt, pos, quat) => { gOfferCurve.getPoint(minJerk(u), pos); slerpQ(gM.startQuat, gMeetQuat, gOfferMidQ, minJerk(u), quat); } });
    gScore.rebase(gHand, gMeetKey); if (tLet > tOfferEnd) gScore.wait(gHand, tLet - tOfferEnd);
    gScore.wait(gHand, gOpenDur, { shape: gOpenPlan }); gScore.rebase(gHand, Object.freeze({ ...gMeetKey, shape: gOpenShape }));
    gScore.wait(gHand, pullDur, { shape: gPullShapePlan, overlay: (u, _dt, pos, quat) => { pos.lerpVectors(gMeetPos, gPullPos, evalCosCruise(u, 0.14)); quat.copy(gMeetQuat).slerp(gPullCalm.quat, minJerk(u)); } });
    gScore.rebase(gHand, Object.freeze({ ...gMeetKey, pos: Object.freeze([gPullPos.x, gPullPos.y, gPullPos.z]), quat: Object.freeze([gPullCalm.quat.x, gPullCalm.quat.y, gPullCalm.quat.z, gPullCalm.quat.w]), shape: gPullEndShape }));
    gScore.wait(gHand, hangDur, { overlay: (u, _dt, pos, quat) => { pos.lerpVectors(gPullPos, gHangPos, minJerk(u)); quat.copy(gPullCalm.quat); } });
    gScore.rebase(gHand, Object.freeze({ ...gMeetKey, pos: Object.freeze([gHangPos.x, gHangPos.y, gHangPos.z]), quat: Object.freeze([gPullCalm.quat.x, gPullCalm.quat.y, gPullCalm.quat.z, gPullCalm.quat.w]), shape: gPullEndShape }));
    gScore.wait(gHand, gRetDur, { shape: gRelax, overlay: (u, _dt, pos, quat) => { gRetCurve.getPoint(minJerk(u), pos); slerpQ(gPullCalm.quat, gM.awayQuat, gRetMidQ, minJerk(clamp(u / 0.90, 0, 1)), quat); } });
    gScore.rebase(gHand, freezeKey(gAwayPos, gM.awayQuat, 1, gM.awaySwivel, gAwayShape, gM.awayRoll));
    if (gSol.lean > 1e-4) { gScore.bow(gSol.lean, start, tOfferEnd); gScore.bow(0, tClear, gRetEnd); }
    const gPlan = gScore.finish('handover_giver', { duration });
    const tStartKey = freezeKey(tStartPos, tM.startQuat, 0, tM.startSwivel, tAwayShape, tM.startRoll);
    const tScore = createScore(tFig, tBase0, { from: tHand === 0 ? [tStartKey, null] : [null, tStartKey] });
    if (tTakeStart > 0) tScore.wait(tHand, tTakeStart);
    const tEaseTail = clamp(0.13 / Math.max(0.5, tTaken - tTakeStart), 0.08, 0.16);
    tScore.wait(tHand, tTaken - tTakeStart, { shape: tReachGrasp, overlay: (u, _dt, pos, quat) => { tApproachCurve.getPoint(evalCosCruise(u, tEaseTail), pos); slerpQ(tM.startQuat, tMeetQuat, tMidQ, minJerk(clamp((u - 0.06) / 0.84, 0, 1)), quat); } });
    if (falls) { tScore.rebase(tHand, Object.freeze({ ...tMeetKey, shape: tCatchShape })); tScore.wait(tHand, tClear + 0.08 - tTaken); tScore.wait(tHand, tShut.duration, { shape: tShut }); tScore.rebase(tHand, tMeetKey); }
    else { tScore.rebase(tHand, tMeetKey); tScore.wait(tHand, tTakeMoveStart - tTaken); }
    tScore.wait(tHand, tCarryDur, { overlay: (u, _dt, pos, quat) => { tCarryCurve.getPoint(minJerk(u), pos); slerpQ(tMeetQuat, tDestQuat, tCarryMidQ, minJerk(u), quat); } });
    if (lay) {
      tScore.rebase(tHand, tLayKey); tScore.wait(tHand, tDropStart - tTouch, { shape: tLayOpenPlan }); tScore.rebase(tHand, Object.freeze({ ...tLayKey, shape: tLayOpenShape }));
      tScore.move(tHand, freezeKey(layExit.cP, layExit.clearQuat, 1, layExit.swivel, tLayOpenShape), { duration: tLayClearEnd - tDropStart, ease: (u) => evalCosCruise(u, 0.18) });
      tScore.wait(tHand, tLayRetDur, { shape: tLayClosePlan, overlay: (u, _dt, pos, quat) => { layExit.curve.getPoint(minJerk(u), pos); slerpQ(layExit.clearQuat, tM.awayQuat, tLayRetMidQ, minJerk(clamp(u / 0.90, 0, 1)), quat); } });
      tScore.rebase(tHand, freezeKey(tAwayPos, tM.awayQuat, 1, tM.awaySwivel, tAwayShape, tM.awayRoll));
    } else tScore.rebase(tHand, freezeKey(tDestPos, tDestQuat, 1, tCarry ? tCarry.swivel : tSol.swivel, tHoldShape));
    if (tSol.lean > 1e-4 || tLayLean > 1e-4) {
      tScore.bow(tSol.lean, tTakeStart, tTaken);
      if (lay) { if (Math.abs(tLayLean - tSol.lean) > 1e-4) tScore.bow(tLayLean, tTakeMoveStart, tTouch); if (tLayLean > 1e-4) tScore.bow(0, tDropStart, tLayClearEnd + tLayRetDur); }
      else if (tSol.lean > 1e-4) tScore.bow(0, tTakeMoveStart, tTakeMoveStart + tCarryDur);
    }
    const tPlan = tScore.finish('handover_taker', { duration });

    // Pre-build smooth finger shape transitions for supportive second hands.
    const gSuppIn = gSupport ? planHandTransition(gSuppStartShape, gSupport.shape, { duration: Math.max(0.32, gOfferDur * 0.65), figure: gFig }) : null;
    const gSuppOut = gSupport ? planHandTransition(gSupport.shape, gSuppStartShape, { duration: Math.max(0.35, gRetDur * 0.65), figure: gFig }) : null;
    const tSuppIn = tSupport ? planHandTransition(tSuppStartShape, tSupport.shape, { duration: Math.max(0.32, (tTaken - tTakeStart) * 0.65), figure: tFig }) : null;
    const tSuppOut = tSupport && lay ? planHandTransition(tSupport.shape, tSuppStartShape, { duration: Math.max(0.35, tCarryDur * 0.5), figure: tFig }) : null;
    const gSuppBuf = gSupport ? createHandShapeBuffer() : null;
    const tSuppBuf = tSupport ? createHandShapeBuffer() : null;

    const meetLookPt = gMeetPos.clone().add(tMeetPos).multiplyScalar(0.5), backLookPt = lay ? layPos.clone().addScaledVector(UP, 0.02) : tDestPos.clone(), ramp = (gSeated !== tSeated ? 0.56 : 0.48) * Math.max(1, pace * 0.85);
    const gMutA = tLet + 0.12 + microGaze * 0.4, gMutB = gMutA + ramp, gMutC = gMutB + 0.66, gMutD = gMutC + ramp;
    const tMutA = tLet + 0.26 + microGaze * 0.4, tMutB = tMutA + ramp, tMutC = tMutB + 0.62, tMutD = tMutC + ramp;
    const tBackA = lay ? Math.min(tMutC, tTouch - 0.85 * pace) : tMutC, tBackB = Math.min(duration - 0.52, tBackA + Math.max(ramp, lay ? 0.80 * pace : ramp)), tBackC = Math.max(tBackB + 0.06, lay ? Math.min(tLaid + 0.22, duration - 0.48) : duration - 0.48), tBackD = duration;
    const gBackA = gMutC, gBackB = Math.min(duration - 0.52, gBackA + ramp), gBackC = Math.max(gBackB + 0.06, duration - 0.48), gBackD = duration;
    let seamHasDiff = false;
    const tFall = tClear - 0.4 * gOpenDur;
    const settled = (tc) => (falls ? clamp((tc - tFall) / 0.3) ** 2 * (3 - 2 * clamp((tc - tFall) / 0.3)) : minJerk(clamp((tc - tTakeMoveStart) / 0.22)));
    // Pre-solved smooth per-trajectory wrist comfort spline (C2, zero per-frame allocation, preserves shared & lay holds).
    const WRIST_N = 56;
    const gSwCorr = new Float64Array(WRIST_N + 1), tSwCorr = new Float64Array(WRIST_N + 1);
    const gQCorr = Array.from({ length: WRIST_N + 1 }, () => Q()), tQCorr = Array.from({ length: WRIST_N + 1 }, () => Q());
    let hasWristCorr = false;
    function writeRawPose(who, t, out) {
      const tc = clamp(t, 0, duration), isG = who === 'giver', hand = isG ? gHand : tHand, fig = isG ? gFig : tFig;
      const base0 = isG ? gBase0 : tBase0, sp = (isG ? gPlan : tPlan).at(tc), ry0 = base0.root.yaw || 0, cs0 = Math.cos(ry0), sn0 = Math.sin(ry0);
      if (!(isG ? gDyn : tDyn)) {
        copyPose(out, sp);
        const br = 0.5 - 0.5 * Math.cos(1.15 * tc + (isG ? 0.3 : 1.7) + seed * 0.13), dCh = 0.0014 * fig.scale * br; out.chestLift += dCh;
        const fh = out.hands[1 - hand], fSide = (1 - hand) ? 1 : -1, swF = 0.002 * fig.scale * Math.sin(0.95 * tc + (isG ? 0 : 1.4)), swO = (0.007 + 0.006 * br) * fig.scale;
        if (!(isG ? gSeated : tSeated) && !(isG ? gSupport : tSupport)) { fh.pos[0] += swF * sn0 + fSide * swO * cs0; fh.pos[1] += dCh; fh.pos[2] += swF * cs0 - fSide * swO * sn0; }
      } else {
        const live = evalBase(isG ? giver.base : taker.base, tc, isG ? 'giver.base' : 'taker.base', hand); copyPose(out, live); addLean(out, sp.spine.pitch - base0.spine.pitch, fig);
        const h = out.hands[hand], sh = sp.hands[hand], lh = live.hands[hand]; let liveW = 0, swayW = 0;
        if (isG) { if (tc < tOfferEnd) liveW = 1 - minJerk(clamp((tc - start) / Math.max(1e-6, gOfferDur))); else if (tc > gHangEnd) { const w = minJerk(clamp((tc - gHangEnd) / Math.max(1e-6, gRetDur))); if (hasGAway) swayW = w; else liveW = w; } }
        else { if (tc < tTaken) liveW = 1 - minJerk(clamp((tc - tTakeStart) / Math.max(1e-6, tTaken - tTakeStart))); else if (lay && tc > tLayClearEnd) { const w = minJerk(clamp((tc - tLayClearEnd) / Math.max(1e-6, tLayRetDur))); if (hasTAway) swayW = w; else liveW = w; } }
        for (let k = 0; k < 3; k++) h.pos[k] = sh.pos[k] + (lh.pos[k] - base0.hands[hand].pos[k]) * liveW;
        if (swayW > 0) { const ry = live.root.yaw || 0, cs = Math.cos(ry), sn = Math.sin(ry), ddx = live.hips.dx || 0; h.pos[0] += (live.root.x - base0.root.x + ddx * cs) * swayW; h.pos[2] += (live.root.z - base0.root.z - ddx * sn) * swayW; }
        let dYawCarry = 0;
        if (!isG && !lay && tCarry && tc > tTakeMoveStart) {
          const cw = minJerk(clamp((tc - tTakeMoveStart) / Math.max(1e-6, tCarryDur))), side = tHand ? 1 : -1, ry = live.root.yaw || 0, cs = Math.cos(ry), sn = Math.sin(ry), lc = tCarry.localCarry;
          h.pos[0] += (live.root.x + lc[0] * side * cs + lc[2] * sn - tCarry.pos0.x) * cw; h.pos[1] += ((live.root.y || 0) + lc[1] - tCarry.pos0.y) * cw; h.pos[2] += (live.root.z - lc[0] * side * sn + lc[2] * cs - tCarry.pos0.z) * cw;
          dYawCarry = ((live.root.yaw || 0) - ry0) * cw;
        }
        if (sh.quat) {
          const c = out._pool.handQuat[hand];
          if (Math.abs(dYawCarry) > 1e-6) { _qA.setFromAxisAngle(UP, dYawCarry).multiply(_qB.set(sh.quat[0], sh.quat[1], sh.quat[2], sh.quat[3])); c[0] = _qA.x; c[1] = _qA.y; c[2] = _qA.z; c[3] = _qA.w; } else { c[0] = sh.quat[0]; c[1] = sh.quat[1]; c[2] = sh.quat[2]; c[3] = sh.quat[3]; }
          h.quat = c;
        } else h.quat = null;
        h.hold = sh.hold; h.swivel = sh.swivel; h.elbowCarry = sh.elbowCarry; h.roll = sh.roll; h.shape = sh.shape;
      }
      const h = out.hands[hand];
      if (!(isG ? gSeated : tSeated)) {
        const wW = isG ? minJerkWindow(tc, Math.max(0, start - 0.30), start + 0.25, tClear, gRetEnd) : minJerkWindow(tc, Math.max(0, tTakeStart - 0.30), tTakeStart + 0.25, lay ? tDropStart : tTakeMoveStart + tCarryDur * 0.7, duration);
        if (wW > 1e-5) {
          const sd = hand ? 1 : -1, wDz = 0.015 * fig.scale * wW, wDx = sd * 0.006 * fig.scale * wW, ry = out.root.yaw || 0, cs = Math.cos(ry), sn = Math.sin(ry);
          out.hips.dz += wDz; out.hips.dx += wDx; out.hips.dy -= 0.003 * fig.scale * wW; out.hips.roll += sd * 0.006 * wW; out.spine.roll -= sd * 0.005 * wW; if (roles) { out.spine.pitch += 0.05 * wW; out.spine.yaw -= sd * 0.06 * wW; }
          const sX = wDx * cs + wDz * sn, sZ = -wDx * sn + wDz * cs, fh = out.hands[1 - hand], fOut = -sd * 0.016 * fig.scale * wW;
          if (!(isG ? gSupport : tSupport)) { fh.pos[0] += sX + fOut * cs; fh.pos[1] -= 0.003 * fig.scale * wW; fh.pos[2] += sZ - fOut * sn; }
          const restRide = isG ? (tc < start ? 1 : tc < start + 0.25 ? 1 - minJerk((tc - start) / 0.25) : 0) : (tc < tTakeStart ? 1 : tc < tTakeStart + 0.25 ? 1 - minJerk((tc - tTakeStart) / 0.25) : 0);
          if (restRide > 1e-5) { const hOut = sd * 0.008 * fig.scale * wW * restRide; h.pos[0] += sX * restRide + hOut * cs; h.pos[2] += sZ * restRide - hOut * sn; }
        }
      }
      if (!isG) {
        if (lay && Math.abs(tLayYaw) > 1e-4) {
          const yw = minJerkWindow(tc, tTakeMoveStart, tTouch, tDropStart, tLayClearEnd + tLayRetDur);
          if (yw > 1e-5) out.spine.yaw += tLayYaw * yw;
        }
        if (tc > tTakeMoveStart && tc < tTakeMoveStart + 0.24) { const b = Math.sin(pi * ((tc - tTakeMoveStart) / 0.24)) ** 2; h.pos[1] -= 0.0045 * tFig.scale * b; out.spine.pitch += 0.009 * b; }
        if (tc >= tTakeStart && tc <= tTaken) {
          const u = clamp((tc - tTakeStart) / Math.max(1e-6, tTaken - tTakeStart));
          h.hold = minJerk(clamp(u / 0.06));
          const swMidOff = (tAppMid.swivel - 0.5 * (tM.startSwivel + tSol.swivel));
          h.swivel = clamp(lerp(tM.startSwivel, tSol.swivel, minJerk(u)) + (swMidOff + swBump * 0.6) * Math.sin(pi * u) ** 2, -1.02, 0.44);
        }
        else if (tc > tTakeMoveStart && tc <= (lay ? tTouch : tTakeMoveStart + tCarryDur)) {
          const u = clamp((tc - tTakeMoveStart) / Math.max(1e-6, tCarryDur));
          const swMidOff = (tCarryMid.swivel - 0.5 * (tSol.swivel + tDestSwivel));
          h.swivel = clamp(lerp(tSol.swivel, tDestSwivel, minJerk(u)) + (swMidOff + swBump) * Math.sin(pi * u) ** 2, -1.02, 0.44);
        }
        else if (lay && tc >= tLayClearEnd && tc <= tLayClearEnd + tLayRetDur) {
          const u = clamp((tc - tLayClearEnd) / Math.max(1e-6, tLayRetDur));
          h.hold = 1 - minJerk(clamp((u - 0.90) / 0.10));
          h.swivel = clamp(lerp(layExit.swivel, tM.awaySwivel, minJerk(u)) + swBump * 0.7 * Math.sin(pi * u) ** 2, -1.02, 0.44);
          h.roll = lerp(0, tM.awayRoll, minJerk(u));
        }
        else if (lay && tc > tLayClearEnd + tLayRetDur) { h.hold = 0; h.quat = null; h.swivel = tM.awaySwivel; h.roll = tM.awayRoll; }
      } else {
        if (tc > tClear && tc < tClear + 0.26) { const b = Math.sin(pi * ((tc - tClear) / 0.26)) ** 2; out.chestLift += 0.0022 * gFig.scale * b; out.spine.pitch -= 0.007 * b; }
        if (tc >= start && tc <= tOfferEnd) {
          const u = clamp((tc - start) / Math.max(1e-6, gOfferDur));
          const swMidOff = (gOfferMid.swivel - 0.5 * (gM.startSwivel + gSol.swivel));
          h.swivel = clamp(lerp(gM.startSwivel, gSol.swivel, minJerk(u)) + swMidOff * Math.sin(pi * u) ** 2, -1.02, 0.44);
        }
        else if (tc > tClear && tc <= gPullEnd) {
          const u = clamp((tc - tClear) / Math.max(1e-6, pullDur));
          h.swivel = lerp(gSol.swivel, gPullCalm.swivel, minJerk(u));
        }
        else if (tc > gPullEnd && tc <= gHangEnd) {
          h.hold = 1;
          h.swivel = gPullCalm.swivel;
        }
        else if (tc > gHangEnd) {
          const u = clamp((tc - gHangEnd) / Math.max(1e-6, gRetDur));
          h.hold = 1 - minJerk(clamp((u - 0.90) / 0.10));
          h.swivel = clamp(lerp(gPullCalm.swivel, gM.awaySwivel, minJerk(u)) + swBump * 0.5 * Math.sin(pi * u) ** 2, -1.02, 0.44);
          h.roll = lerp(0, gM.awayRoll, minJerk(u));
          if (u >= 0.999) { h.hold = 0; h.quat = null; h.swivel = gM.awaySwivel; h.roll = gM.awayRoll; }
        }
      }

      // Supportive second hand for hot tea and cup-with-saucer handovers, routed along trunk-safe curves.
      if (isG && gSupport) {
        const sh = out.hands[gSuppHand];
        const w = minJerkWindow(tc, start, tOfferEnd, tLet, gRetEnd);
        if (w > 1e-5) {
          gSuppCurve.getPoint(w, _vE);
          sh.pos[0] = _vE.x; sh.pos[1] = _vE.y; sh.pos[2] = _vE.z;
          const qPool = out._pool.handQuat[gSuppHand];
          qPool[0] = gSupport.quat.x; qPool[1] = gSupport.quat.y; qPool[2] = gSupport.quat.z; qPool[3] = gSupport.quat.w;
          sh.quat = qPool;
          sh.hold = minJerk(clamp((w - 0.25) / 0.65));
          sh.swivel = lerp(base0.hands[gSuppHand].swivel ?? -0.18, gSupport.swivel, w) + 0.20 * Math.sin(pi * w) ** 2;
          sh.shape = tc <= tLet
            ? gSuppIn.sample(clamp(tc - start, 0, gSuppIn.duration), gSuppBuf)
            : gSuppOut.sample(clamp(tc - tLet, 0, gSuppOut.duration), gSuppBuf);
        }
      } else if (!isG && tSupport) {
        const sh = out.hands[tSuppHand];
        const wIn = minJerk(clamp((tc - tTakeStart) / Math.max(1e-6, tTaken - tTakeStart)));
        const wOut = lay ? minJerk(clamp((tc - (tTakeMoveStart + tCarryDur * 0.35)) / Math.max(1e-6, tCarryDur * 0.55))) : 0;
        const w = wIn * (1 - wOut);
        if (w > 1e-5) {
          const carryW = !lay && tc > tTakeMoveStart ? minJerk(clamp((tc - tTakeMoveStart) / Math.max(1e-6, tCarryDur))) : 0;
          if (carryW > 1e-5 && tSuppCarryCurve) {
            tSuppCarryCurve.getPoint(carryW, _vE);
          } else {
            tSuppCurve.getPoint(w, _vE);
          }
          sh.pos[0] = _vE.x; sh.pos[1] = _vE.y; sh.pos[2] = _vE.z;
          const qPool = out._pool.handQuat[tSuppHand];
          qPool[0] = tSupport.quat.x; qPool[1] = tSupport.quat.y; qPool[2] = tSupport.quat.z; qPool[3] = tSupport.quat.w;
          sh.quat = qPool;
          sh.hold = minJerk(clamp((w - 0.25) / 0.65));
          sh.swivel = lerp(base0.hands[tSuppHand].swivel ?? -0.18, tSupport.swivel, w) + 0.20 * Math.sin(pi * w) ** 2;
          sh.shape = wOut > 1e-4 && tSuppOut
            ? tSuppOut.sample(clamp(tc - (tTakeMoveStart + tCarryDur * 0.35), 0, tSuppOut.duration), tSuppBuf)
            : tSuppIn.sample(clamp(tc - tTakeStart, 0, tSuppIn.duration), tSuppBuf);
        }
      }
      // Apply smooth pre-solved wrist-comfort spline in transit (zero allocation, bit-exact in any seek order).
      if (hasWristCorr && h.hold > 1e-4 && h.quat) {
        const u = (tc / Math.max(1e-6, duration)) * WRIST_N;
        const i0 = Math.min(WRIST_N - 1, Math.floor(u)), frac = clamp(u - i0);
        const swA = isG ? gSwCorr : tSwCorr, qA = isG ? gQCorr : tQCorr;
        h.swivel = clamp(h.swivel + lerp(swA[i0], swA[i0 + 1], frac), -1.02, 0.44);
        _qA.copy(qA[i0]).slerp(qA[i0 + 1], frac);
        if (Math.abs(_qA.w) < 0.9999995) {
          _qB.set(h.quat[0], h.quat[1], h.quat[2], h.quat[3]).multiply(_qA);
          const dst = out._pool.handQuat[hand];
          dst[0] = _qB.x; dst[1] = _qB.y; dst[2] = _qB.z; dst[3] = _qB.w;
          h.quat = dst;
        }
      }
      return out;
    }
    const evalLayDrop = (tc, pOut, qOut) => layInfo.evalAtAngle(layInfo.tilt * (dropDur > 0 ? 1 - minJerk(clamp((tc - tDropStart - dropWait) / dropDur)) : 0), pOut, qOut);
    const layReorient = lay && tLayHold !== tHold;
    const evalGiverToProp = (tc, outQ) => {
      if (!gStartToProp || tc >= tOfferEnd) return outQ.copy(gHold.toProp);
      const w = minJerk(clamp((tc - start) / Math.max(1e-6, gOfferDur)));
      return outQ.copy(gStartToProp).slerp(gHold.toProp, w);
    };
    const evalTakerToProp = (tc, outQ) => {
      const blend = seamHasDiff ? settled(tc) : 1;
      outQ.copy(seamRelQuat).slerp(tHold.toProp, blend);
      if (layReorient && tc > tTakeMoveStart) {
        const w = minJerk(clamp((tc - tTakeMoveStart) / Math.max(1e-6, tCarryDur)));
        outQ.slerp(tLayHold.toProp, w);
      }
      return outQ;
    };
    function evalPropRaw(t, posOut, quatOut) {
      const tc = clamp(t, 0, duration);
      if (lay && tc >= tDropStart) { evalLayDrop(tc, posOut, quatOut); return posOut; }
      if (tc < tLet) { const h = writeRawPose('giver', tc, gProbe).hands[gHand]; quatOut.set(h.quat[0], h.quat[1], h.quat[2], h.quat[3]).multiply(evalGiverToProp(tc, _qC)); posOut.copy(gGripLocal).applyQuaternion(quatOut).negate(); posOut.x += h.pos[0]; posOut.y += h.pos[1]; posOut.z += h.pos[2]; return posOut; }
      const h = writeRawPose('taker', tc, tProbe).hands[tHand], blend = seamHasDiff ? settled(tc) : 1;
      quatOut.set(h.quat[0], h.quat[1], h.quat[2], h.quat[3]).multiply(evalTakerToProp(tc, _qC));
      posOut.copy(tGripLocal).applyQuaternion(quatOut).negate(); posOut.x += h.pos[0] + seamPosOff.x * (1 - blend); posOut.y += h.pos[1] + seamPosOff.y * (1 - blend); posOut.z += h.pos[2] + seamPosOff.z * (1 - blend); return posOut;
    }
    function pose(who, t, out = createPoseBuffer()) {
      if (who !== 'giver' && who !== 'taker') throw new RangeError(`planHandover.pose: expected "giver" or "taker", got "${who}"`);
      const tc = clamp(t, 0, duration), isG = who === 'giver'; writeRawPose(who, tc, out);
      const wMeet = isG ? minJerkWindow(tc, Math.max(0, start - 0.35), start + 0.42, gMutA, gMutB) : minJerkWindow(tc, Math.max(0, tTakeStart - 0.30), tTakeStart + 0.42, tMutA, tMutB);
      const wMut = isG ? minJerkWindow(tc, gMutA, gMutB, gMutC, gMutD) : minJerkWindow(tc, tMutA, tMutB, tMutC, tMutD), wBack = isG ? minJerkWindow(tc, gBackA, gBackB, gBackC, gBackD) : minJerkWindow(tc, tBackA, tBackB, tBackC, tBackD), wSum = wMeet + wMut + wBack;
      if (wSum <= 1e-5) return out;
      const other = isG ? tFace0 : gFace0;
      gazeTarget.set((meetLookPt.x * wMeet + other.x * wMut + backLookPt.x * wBack) / wSum, (meetLookPt.y * wMeet + other.y * wMut + backLookPt.y * wBack) / wSum, (meetLookPt.z * wMeet + other.z * wMut + backLookPt.z * wBack) / wSum);
      gazeOpts.weight = 1 - (1 - wMeet) * (1 - wMut) * (1 - wBack); gazeOpts.thoraxShare = Math.max(0, 0.18 * (1 - (isG ? gSol.lean : Math.max(tSol.lean, tLayLean)) / HANDOVER_LIMITS.maxLean));
      return applyGazeToward(isG ? gFig : tFig, out, gazeTarget, gazeOpts);
    }
    let takenGRes = 0, takenTRes = 0;
    tryPoses(gFig, () => tryPoses(tFig, () => {
      const gp = gFig.pose, tp = tFig.pose, pp = prop.position.clone(), pq = prop.quaternion.clone();
      // Pre-solve smooth transit wrist-comfort corrections (leaving shared hold and lay contact strictly untouched).
      const knotDt = duration / WRIST_N;
      const lockMask = (who, tc) => {
        if (tc >= tTaken - knotDt - 0.025 && tc <= (gHold.kind === 'sheet' ? tClear : tLet) + knotDt + 0.025) return true;
        if (who === 'taker' && lay && tc >= tTouch - knotDt - 0.025 && tc <= tDropStart + knotDt + 0.025) return true;
        if (who === 'giver' && chainedHold && tc <= start + knotDt + 0.025) return true;
        return false;
      };
      for (const [who, fig, hand, holdObj, swArr, qArr] of [
        ['giver', gFig, gHand, gHold, gSwCorr, gQCorr],
        ['taker', tFig, tHand, tHold, tSwCorr, tQCorr],
      ]) {
        for (let i = 0; i <= WRIST_N; i++) {
          const tk = (i / WRIST_N) * duration;
          if (lockMask(who, tk)) continue;
          const pr = who === 'giver' ? gProbe : tProbe;
          pose(who, tk, pr);
          const ph = pr.hands[hand];
          if (!(ph.hold > 0.05) || !ph.quat) continue;
          fig.applyPose(pr);
          if (wristOverRad(fig, hand) <= 1e-3) continue;
          // 1. Try gentle elbow swivel adjustment first so prop orientation stays untouched (never creating ELBOW_INSIDE_OUT).
          const baseSw = ph.swivel;
          let bestSw = baseSw, bestOver = wristOverRad(fig, hand);
          for (const ds of [-0.16, -0.08, 0.08, 0.16]) {
            const sw = clamp(baseSw + ds, -1.02, 0.44);
            ph.swivel = sw; fig.applyPose(pr);
            readArmPosture(fig, hand, _arm);
            if ((_arm.drawnIn > 0.38 && _arm.goesOut > 0.18) || _arm.inside > -0.025 || _arm.abduction > 42) continue;
            const ov = wristOverRad(fig, hand);
            if (ov < bestOver - 1e-4) { bestOver = ov; bestSw = sw; }
          }
          swArr[i] = bestSw - baseSw;
          ph.swivel = bestSw; fig.applyPose(pr);
          // 2. If still past comfort bounds, apply minimal forearm-aligned quaternion delta.
          if (bestOver > 1e-3) {
            const origQ = Q().set(ph.quat[0], ph.quat[1], ph.quat[2], ph.quat[3]);
            const fixedQ = origQ.clone();
            const isHolding = who === 'giver' ? tk < tClear : (tk >= tTaken && (!lay || tk < tDropStart));
            const maxStep = !isHolding ? 55 * DEG : spillable ? 18 * DEG : 26 * DEG;
            const propTo = isHolding && spillable ? (who === 'giver' ? evalGiverToProp(tk, _qC).clone() : evalTakerToProp(tk, _qC).clone()) : null;
            let changed = false;
            for (let it = 0; it < 3; it++) {
              if (!clampHandQuatToComfort(fig, hand, fixedQ, propTo)) break;
              const stepA = origQ.angleTo(fixedQ);
              if (stepA > maxStep) { _qD.copy(fixedQ); fixedQ.copy(origQ).slerp(_qD, maxStep / stepA); changed = true; break; }
              changed = true;
              ph.quat = [fixedQ.x, fixedQ.y, fixedQ.z, fixedQ.w];
              fig.applyPose(pr);
              if (wristOverRad(fig, hand) <= 1e-4) break;
            }
            if (changed) qArr[i].copy(origQ).invert().multiply(fixedQ);
          }
        }
        // Two C1 smoothing passes prevent acceleration/twist spikes across lock boundaries.
        for (let pass = 0; pass < 2; pass++) {
          const swTmp = Float64Array.from(swArr);
          const qTmp = qArr.map((q) => q.clone());
          for (let i = 1; i < WRIST_N; i++) {
            if (lockMask(who, (i / WRIST_N) * duration)) continue;
            swArr[i] = 0.25 * swTmp[i - 1] + 0.5 * swTmp[i] + 0.25 * swTmp[i + 1];
            _qA.copy(qTmp[i - 1]).slerp(qTmp[i + 1], 0.5);
            qArr[i].copy(qTmp[i]).slerp(_qA, 0.30);
          }
        }
        // Gentle post-smooth trim on any unlocked knot near or past bounds so smoothing never leaves residual overbend.
        hasWristCorr = true;
        for (let i = 0; i <= WRIST_N; i++) {
          const tk = (i / WRIST_N) * duration;
          if (lockMask(who, tk)) continue;
          const pr = who === 'giver' ? gProbe : tProbe;
          pose(who, tk, pr);
          const ph = pr.hands[hand];
          if (!(ph.hold > 0.05) || !ph.quat) continue;
          fig.applyPose(pr);
          if (wristOverRad(fig, hand, _wrist, 2.0 * DEG) <= 1e-4) continue;
          const curQ = Q().set(ph.quat[0], ph.quat[1], ph.quat[2], ph.quat[3]);
          const fixedQ = curQ.clone();
          const isHolding = who === 'giver' ? tk < tClear : (tk >= tTaken && (!lay || tk < tDropStart));
          const propTo = isHolding && spillable ? (who === 'giver' ? evalGiverToProp(tk, _qC).clone() : evalTakerToProp(tk, _qC).clone()) : null;
          let trimmed = false;
          for (let it = 0; it < 2; it++) {
            if (!clampHandQuatToComfort(fig, hand, fixedQ, propTo, 2.2 * DEG)) break;
            const dAng = curQ.angleTo(fixedQ);
            if (dAng > 16 * DEG) { _qD.copy(fixedQ); fixedQ.copy(curQ).slerp(_qD, (16 * DEG) / dAng); trimmed = true; break; }
            trimmed = true;
            ph.quat = [fixedQ.x, fixedQ.y, fixedQ.z, fixedQ.w];
            fig.applyPose(pr);
            if (wristOverRad(fig, hand, _wrist, 2.0 * DEG) <= 1e-4) break;
          }
          if (trimmed) qArr[i].multiply(curQ.invert().multiply(fixedQ));
        }
        hasWristCorr = false;
      }
      hasWristCorr = true;

      gFig.applyPose(pose('giver', tLet, gProbe)); tFig.applyPose(pose('taker', tLet, tProbe));
      takenGRes = gFig.state.hands[gHand].residual; takenTRes = tFig.state.hands[tHand].residual;
      gHold.attach(solvedQuat(gFig, gHand, _qA).multiply(gHold.toProp));
      seamRelQuat.copy(solvedQuat(tFig, tHand, _qB).invert()).multiply(prop.quaternion);
      seamPosOff.copy(prop.position).sub(_vA.copy(tGripLocal).applyQuaternion(prop.quaternion).negate().add(tFig.state.hands[tHand].grasp));
      seamHasDiff = seamPosOff.lengthSq() > 1e-12 || seamRelQuat.angleTo(tHold.toProp) > 1e-6;
      prop.position.copy(pp); prop.quaternion.copy(pq); prop.updateMatrix(); prop.updateWorldMatrix(true, true);
      if (gp) gFig.applyPose(gp); if (tp) tFig.applyPose(tp);
    }));
    function propAt(t, position = V(), quaternion = Q()) { return evalPropRaw(t, position, quaternion); }
    function apply(t) {
      const tc = clamp(t, 0, duration); pose('giver', tc, gBuf); pose('taker', tc, tBuf); gFig.applyPose(gBuf); tFig.applyPose(tBuf);
      if (lay && tc >= tDropStart) { evalLayDrop(tc, propBufPos, propBufQuat); setPropStageTransform(prop, stage, propBufPos, propBufQuat); }
      else if (tc < tLet) gHold.attach(solvedQuat(gFig, gHand, propBufQuat).multiply(evalGiverToProp(tc, _qC)));
      else {
        const blend = seamHasDiff ? settled(tc) : 1;
        tHold.attach(solvedQuat(tFig, tHand, propBufQuat).multiply(evalTakerToProp(tc, _qC)));
        if (seamHasDiff && blend < 1) { prop.position.addScaledVector(seamPosOff, 1 - blend); prop.updateMatrix(); prop.updateWorldMatrix(true, true); }
      }
      return applyOut;
    }
    return { duration, events: Object.freeze({ taken: tTaken, let: tLet, clear: tClear, laid: tLaid, free: tFree }), pose, propAt, apply, takenGRes, takenTRes, tDropStart, tTouch };
  }
  tryPoses(gFig, () => tryPoses(tFig, () => {
    const gp = gFig.pose, tp = tFig.pose, pp = prop.position.clone(), pq = prop.quaternion.clone();
    const gHandsCheck = gSupport ? [0, 1] : [gHand];
    const tHandsCheck = tSupport ? [0, 1] : [tHand];
    for (const [pace, detour, swBump] of [[1.0, 0, 0], [1.0, 0, 0.35], [1.0, 0, -0.35], [1.25, 0, 0], [1.25, 0.6, 0.42], [1.25, -0.6, -0.35], [1.55, 0, 0], [1.55, 0, -0.45], [1.85, 0.5, 0.50]]) {
      const cand = buildAtPace(pace, detour, swBump);
      const frames = Math.ceil(cand.duration * 60), half = Math.ceil(cand.duration * 30), at60 = (f) => { cand.apply(f / 60); }, at30 = (f) => { cand.apply(f / 30); }, figs = [gFig, tFig];
      const env60 = auditMotionEnvelope(figs, at60, 0, frames, { fps: 60 });
      const env30 = auditMotionEnvelope(figs, at30, 0, half, { fps: 30 });
      const armG = auditArmPosture(gFig, at30, 0, half, { hands: gHandsCheck, fps: 30 });
      const armT = auditArmPosture(tFig, at30, 0, half, { hands: tHandsCheck, fps: 30 });
      const flp = auditHandFlips(figs, at60, 0, frames, { fps: 60 });
      const ho = auditHandover({ duration: cand.duration, events: cand.events, apply: cand.apply, _meta: metaOf(cand) }, { fps: 30 });
      const ok = env60.ok && env30.ok && armG.ok && armT.ok && !flp.violations.some((v) => v.code !== 'NOTHING_CHECKED') && ho.ok;
      if (ok) { built = cand; break; }
      if (!fallback) fallback = cand;
    }
    prop.position.copy(pp); prop.quaternion.copy(pq); prop.updateMatrix(); prop.updateWorldMatrix(true, true);
    if (gp) gFig.applyPose(gp); if (tp) tFig.applyPose(tp);
  }));
  const full = built || fallback;
  if (full.takenGRes > 0.008 || full.takenTRes > 0.008) {
    const who = full.takenGRes >= full.takenTRes ? 'giver' : 'taker', shortM = Math.max(full.takenGRes, full.takenTRes);
    throw new RangeError(`planHandover: ${who} (${who === 'giver' ? gFig.name : tFig.name}) cannot reach meet in full pose (short by ${(shortM * 100).toFixed(1)} cm)`);
  }
  if (!built) throw new RangeError(`planHandover: found no natural movement for ${prop.name || 'the prop'} between ${gFig.name} and ${tFig.name}; bring them closer together, choose other grips or hands, or move meet or lay`);
  return Object.freeze({
    duration: built.duration, events: built.events, pose: built.pose, propAt: built.propAt, apply: built.apply,
    _meta: metaOf(built),
  });
}

// ── Audit ───────────────────────────────────────────────────────────────────

function gripStageOf(spec, stage, out) {
  const f = spec.frame || spec.grip;
  if (f?.isObject3D) { f.updateWorldMatrix(true, false); out.setFromMatrixPosition(f.matrixWorld); } else { f.node.updateWorldMatrix(true, false); anchorPoint(f, out); }
  if (stage) { stage.updateWorldMatrix(true, false); out.applyMatrix4(_mA.copy(stage.matrixWorld).invert()); }
  if (spec.offset) out.set(out.x + spec.offset[0], out.y + spec.offset[1], out.z + spec.offset[2]);
  return out;
}
function posedAperture(figure, hand) {
  const rig = figure.arms[hand].rig;
  if (rig.articulated && rig.joints) { _auditShape.joints.set(rig.joints); return gripAperture(_auditShape); }
  readHandShape(resolveHandShape(figure.pose?.hands?.[hand]?.shape ?? 'relaxed'), _auditShape.joints, _auditShape.contact); return gripAperture(_auditShape);
}

/** Verifies that a held flat/sheet prop is physically balanced (CoM inside under-support OR opposing thumb within 2.5 mm clamping >= 3 touching digits). */
function checkSheetHoldBalance(fig, hand, prop, hold, localBox) {
  const rig = fig.arms[hand].rig;
  if (!rig?.articulated || !rig.joints) return null;
  const form = rig.form || HAND_FORM;
  const fr = solveHandFrame(rig.joints, createHandFrame(form));
  const qW = solvedQuat(fig, hand, _qA);
  const wPos = fig.state.hands[hand].wrist;
  const mir = hand ? -1 : 1, s = fig.scale;
  prop.updateWorldMatrix(true, true);
  const pInv = _mA.copy(prop.matrixWorld).invert();
  const lCenter = localBox.getCenter(_vC).multiply(prop.scale);
  const lSize = localBox.getSize(_vD).multiply(prop.scale);
  const hx = 0.5 * lSize.x, hy = 0.5 * lSize.y, hz = 0.5 * lSize.z;
  const sa = hold?.sheetAxes;
  const axN = sa ? V(...sa.n) : V(0, 1, 0);
  const axE = sa ? V(...sa.e) : V(1, 0, 0);
  const axA = sa ? V(...sa.a) : V(0, 0, 1);
  const halfN = sa ? sa.halfN : hy;
  const halfE = sa ? sa.halfW : hx;
  const halfA = sa ? sa.halfL : hz;
  const refCenter = lCenter.clone();
  if (sa?.isBulky) refCenter.addScaledVector(axN, sa.midN - lCenter.dot(axN));

  const padOut = [0, 0, 0];
  const pads = [];
  let touching = 0;
  for (let d = 0; d < 5; d++) {
    fingertipPadTo(fr, d, padOut);
    const pW = V(padOut[0] * mir * s, padOut[1] * s, padOut[2] * s).applyQuaternion(qW).add(wPos);
    const pBox = pW.clone().applyMatrix4(pInv).multiply(prop.scale);
    const pRel = pBox.clone().sub(lCenter);
    const dx = Math.max(0, Math.abs(pRel.x) - hx), dy = Math.max(0, Math.abs(pRel.y) - hy), dz = Math.max(0, Math.abs(pRel.z) - hz);
    if (Math.hypot(dx, dy, dz) <= 0.014) touching++;
    const pRef = pBox.sub(refCenter);
    pads.push({ e: pRef.dot(axE), n: pRef.dot(axN), a: pRef.dot(axA) });
  }
  if (touching < 3) {
    return { reason: `only ${touching} digits contact ${prop.name || 'prop'} (minimum 3)`, measured: touching, required: 3 };
  }
  const wristRef = wPos.clone().applyMatrix4(pInv).multiply(prop.scale).sub(refCenter);
  let uInE = -wristRef.dot(axE), uInA = -wristRef.dot(axA);
  const uLen = Math.hypot(uInE, uInA);
  if (uLen > 1e-5) { uInE /= uLen; uInA /= uLen; } else { uInE = 0; uInA = 1; }
  const halfSpanIn = Math.abs(uInE) * halfE + Math.abs(uInA) * halfA;
  let maxUnderReach = -Infinity;
  for (let d = 1; d < 5; d++) {
    if (pads[d].n <= 0.008) maxUnderReach = Math.max(maxUnderReach, pads[d].e * uInE + pads[d].a * uInA);
  }
  const palmW = V(0, -0.020 * s, 0.055 * s).applyQuaternion(qW).add(wPos);
  const palmRef = palmW.applyMatrix4(pInv).multiply(prop.scale).sub(refCenter);
  if (palmRef.dot(axN) <= 0.008) maxUnderReach = Math.max(maxUnderReach, palmRef.dot(axE) * uInE + palmRef.dot(axA) * uInA);

  const isCradled = sa ? (sa.isLoaf || sa.isBulky) : hy >= 0.025;
  const comSupported = maxUnderReach >= -0.008;
  const edgeDepth = halfSpanIn + maxUnderReach;
  const tPad = pads[0];
  const thumbInFootprint = Math.abs(tPad.e) <= halfE + 0.006 && Math.abs(tPad.a) <= halfA + 0.006;
  const thumbGapTop = Math.abs(tPad.n - halfN);
  const thumbOnTop = thumbInFootprint && tPad.n >= halfN - 0.004 && thumbGapTop <= 0.004;
  const thumbClamps = thumbInFootprint && tPad.n >= halfN - 0.003 && thumbGapTop <= 0.0025 && (halfSpanIn <= 0.11 ? maxUnderReach >= -0.042 : edgeDepth >= 0.065);

  if (!isCradled) {
    if (hold?.thumbMiss && (Math.abs(hold.thumbMiss.normalErr) > 0.005 || hold.thumbMiss.gap > 0.0025)) {
      return { reason: `thumb missed top cover (${(Math.max(Math.abs(hold.thumbMiss.normalErr), hold.thumbMiss.gap) * 1000).toFixed(1)} mm)`, measured: Math.max(Math.abs(hold.thumbMiss.normalErr), hold.thumbMiss.gap), required: 0.0025 };
    }
    if (!thumbOnTop) {
      return { reason: `thumb pad missed top cover (gap ${(thumbGapTop * 1000).toFixed(1)} mm, inFootprint=${thumbInFootprint})`, measured: thumbGapTop, required: 0.0025 };
    }
    if (!comSupported && !thumbClamps) {
      return { reason: `CoM overhangs holding fingers by ${(-maxUnderReach * 1000).toFixed(1)} mm without opposing 2 mm thumb clamp`, measured: -maxUnderReach, required: 0.008 };
    }
  } else if (halfSpanIn <= 0.105 ? !comSupported : edgeDepth < 0.055) {
    return { reason: `CoM overhangs cupped fingers by ${(-maxUnderReach * 1000).toFixed(1)} mm`, measured: -maxUnderReach, required: 0.008 };
  }
  return null;
}

/** Audits every frame of a handover plan (or external controller via `observe`). */
export function auditHandover(plan, { fps = 60, observe = null, checkWrist = true, checkBalance = true } = {}) {
  const L = HANDOVER_LIMITS, meta = plan?._meta, obsFn = typeof observe === 'function' ? observe : null, obsObj = observe && typeof observe === 'object' ? observe : null;
  const duration = obsObj?.duration ?? plan?.duration ?? 0;
  if (!(duration > 0) || !(fps > 0)) throw new RangeError('auditHandover: positive duration and fps are required');
  const gSpec = obsObj?.giver ?? meta?.giver, tSpec = obsObj?.taker ?? meta?.taker;
  const gFig = gSpec.figure, tFig = tSpec.figure, gHand = gSpec.hand ?? 0, tHand = tSpec.hand ?? 1, prop = obsObj?.prop ?? meta?.prop, stage = gFig.root.parent;
  const layPos = obsObj?.lay ? toVec3Raw(obsObj.lay.position) : meta?.lay?.position ?? null, layQuat = obsObj?.lay?.quaternion ?? meta?.lay?.quaternion ?? null;
  let tDropStart = obsObj?.lay?.dropStart ?? meta?.lay?.dropStart ?? null, tTouch = obsObj?.lay?.touch ?? meta?.lay?.touch ?? null, tLaid = obsObj?.events?.laid ?? plan?.events?.laid ?? null;
  const totalFrames = Math.max(2, Math.ceil(duration * fps)), violations = [], warnings = [];
  const push = (code, id, frame, message, measured, required, extra = null) => violations.push(extra ? { code, id, frame, message, measured, required, ...extra } : { code, id, frame, message, measured, required });
  const pPos = [], pQuat = [], gDist = [], tDist = [], gAp = [], tAp = [], tTimes = [];
  const applyFrame = (f) => { const t = Math.min(duration, f / fps); if (obsFn) obsFn(t, f); else if (obsObj?.evalFrame) obsObj.evalFrame(f, t); else if (obsObj?.apply) obsObj.apply(t, f); else plan.apply(t); return t; };
  let sharedFrames = 0, firstShared = -1, lastShared = -1, nonFinite = false;
  const wristTrack = [['giver', gFig, gHand], ['taker', tFig, tHand]].map(([who, fig, hand]) => ({
    who, fig, hand, worstExt: 0, worstFlx: 0, worstDev: 0, overFrame: -1, overUntil: -1, overKind: '', overVal: 0, overLim: 0,
  }));
  for (let f = 0; f <= totalFrames; f++) {
    const t = applyFrame(f); prop.updateWorldMatrix(true, true);
    const pp = prop.position.clone(), pq = prop.quaternion.clone();
    const gd = gFig.state.hands[gHand].grasp.distanceTo(gripStageOf(gSpec, stage, _vA)), td = tFig.state.hands[tHand].grasp.distanceTo(gripStageOf(tSpec, stage, _vB));
    const ga = posedAperture(gFig, gHand), ta = posedAperture(tFig, tHand);
    pPos.push(pp); pQuat.push(pq); gDist.push(gd); tDist.push(td); gAp.push(ga); tAp.push(ta); tTimes.push(t);
    if (!finiteVec(pp) || !finiteQuat(pq) || !Number.isFinite(gd) || !Number.isFinite(td) || !Number.isFinite(ga) || !Number.isFinite(ta)) { if (!nonFinite) { push('PROP_FLOATS', prop.name || 'prop', f, `non-finite prop or hand state at frame ${f}`, NaN, L.maxGraspGap); nonFinite = true; } continue; }
    if (gd <= L.maxGraspGap && td <= L.maxGraspGap) { sharedFrames++; if (firstShared < 0) firstShared = f; lastShared = f; }
    if (checkWrist) {
      for (const wt of wristTrack) {
        armAngles(wt.fig, wt.hand, _wrist);
        const ext = Math.max(0, -_wrist.flex), flx = Math.max(0, _wrist.flex), dev = Math.abs(_wrist.dev);
        if (ext > wt.worstExt) wt.worstExt = ext;
        if (flx > wt.worstFlx) wt.worstFlx = flx;
        if (dev > wt.worstDev) wt.worstDev = dev;
        const extO = ext - L.maxWristExtend, flxO = flx - L.maxWristFlex, devO = dev - L.maxWristDev;
        const maxO = Math.max(extO, flxO, devO);
        if (maxO > 1e-4) {
          if (wt.overFrame < 0) wt.overFrame = f;
          wt.overUntil = f;
          if (maxO > wt.overVal - wt.overLim || wt.overKind === '') {
            if (devO >= extO && devO >= flxO) { wt.overKind = 'deviation'; wt.overVal = dev; wt.overLim = L.maxWristDev; }
            else if (extO >= flxO) { wt.overKind = 'extension'; wt.overVal = ext; wt.overLim = L.maxWristExtend; }
            else { wt.overKind = 'flexion'; wt.overVal = flx; wt.overLim = L.maxWristFlex; }
          }
        }
      }
    }
  }
  if (checkWrist) {
    for (const wt of wristTrack) {
      if (wt.overFrame >= 0) {
        const side = wt.hand ? 'left' : 'right';
        push(
          'WRIST_OVERBENT',
          `${wt.fig.name || wt.who}.${side}`,
          wt.overFrame,
          `${wt.who} ${side} wrist ${wt.overKind} reaches ${(wt.overVal / DEG).toFixed(1)} deg (limit ${(wt.overLim / DEG).toFixed(0)} deg)`,
          wt.overVal,
          wt.overLim,
          { who: wt.who, until: wt.overUntil },
        );
      }
    }
  }
  if (layPos && tLaid == null && finiteVec(pPos[totalFrames]) && pPos[totalFrames].distanceTo(layPos) <= L.maxLayError && (!layQuat || pQuat[totalFrames].angleTo(layQuat) <= L.maxLayTiltError)) {
    let fArr = totalFrames; while (fArr > 0 && finiteVec(pPos[fArr - 1]) && pPos[fArr - 1].distanceTo(layPos) <= L.maxLayError && (!layQuat || pQuat[fArr - 1].angleTo(layQuat) <= L.maxLayTiltError)) fArr--;
    tLaid = tTimes[fArr];
    if (tDropStart == null) {
      let fRel = fArr;
      while (fRel < totalFrames && tDist[fRel] <= L.releaseDist) fRel++;
      tDropStart = fRel > fArr ? tTimes[Math.max(fArr, fRel - 1)] : Math.max(0, tLaid - L.layDropDur);
    }
  }
  let floatStart = -1, floatWorst = 0, floatFrame = 0;
  for (let f = 0; f <= totalFrames; f++) {
    if (!finiteVec(pPos[f]) || !finiteQuat(pQuat[f]) || !Number.isFinite(gDist[f]) || !Number.isFinite(tDist[f])) continue;
    const t = tTimes[f], inDrop = layPos && tDropStart != null && tLaid != null && t >= tDropStart - 1e-6 && t < tLaid - 1e-6, isLaid = layPos && tLaid != null && t >= tLaid - 1e-6;
    if (isLaid) { const err = pPos[f].distanceTo(layPos), qErr = layQuat ? pQuat[f].angleTo(layQuat) : 0; if (err > L.maxLayError || qErr > L.maxLayTiltError) { if (floatStart < 0) { floatStart = f; floatWorst = err; floatFrame = f; } else if (err > floatWorst) { floatWorst = err; floatFrame = f; } } }
    else if (!inDrop) { const nearest = Math.min(gDist[f], tDist[f]); if (nearest > L.maxGraspGap) { if (floatStart < 0) { floatStart = f; floatWorst = nearest; floatFrame = f; } else if (nearest > floatWorst) { floatWorst = nearest; floatFrame = f; } } else if (floatStart >= 0) { push('PROP_FLOATS', prop.name || 'prop', floatFrame, `prop unheld (${(floatWorst * 1000).toFixed(1)} mm)`, floatWorst, L.maxGraspGap, f - 1 > floatStart ? { until: f - 1 } : null); floatStart = -1; } }
  }
  if (floatStart >= 0) { const atLaid = layPos && tLaid != null && tTimes[floatFrame] >= tLaid - 1e-6; push(atLaid ? 'LAID_OFF_GROUND' : 'PROP_FLOATS', prop.name || 'prop', floatFrame, atLaid ? `prop leaves lay target after laid (${(floatWorst * 1000).toFixed(1)} mm)` : `prop unheld (${(floatWorst * 1000).toFixed(1)} mm)`, floatWorst, atLaid ? L.maxLayError : L.maxGraspGap, totalFrames > floatStart ? { until: totalFrames } : null); }
  const sharedSec = sharedFrames / fps;
  if (sharedSec < L.minShared) push('SHARED_TOO_SHORT', prop.name || 'prop', Math.max(0, firstShared), `both hands within 8 mm for ${(sharedSec * 1000).toFixed(0)} ms`, sharedSec, L.minShared);
  else if (sharedSec > L.maxShared) push('SHARED_TOO_LONG', prop.name || 'prop', firstShared, `both hands within 8 mm for ${(sharedSec * 1000).toFixed(0)} ms`, sharedSec, L.maxShared, { until: lastShared });
  let maxSharedMove = 0, moveFrame = firstShared;
  if (firstShared >= 0 && lastShared > firstShared) {
    const letAt = plan?.events?.let ?? Infinity;
    for (let f = firstShared + 1; f <= lastShared; f++) if (tTimes[f] <= letAt + 0.021 && gDist[f] <= L.maxGraspGap && tDist[f] <= L.maxGraspGap) { const d = pPos[f].distanceTo(pPos[firstShared]); if (d > maxSharedMove) { maxSharedMove = d; moveFrame = f; } }
    if (maxSharedMove > L.maxSharedMove) push('MOVES_WHILE_SHARED', prop.name || 'prop', moveFrame, `prop moves ${(maxSharedMove * 1000).toFixed(1)} mm while shared`, maxSharedMove, L.maxSharedMove);
  }
  let giverApGain = 0;
  if (firstShared >= 0) {
    const baseAp = gAp[firstShared]; let leftF = totalFrames;
    for (let f = firstShared; f <= totalFrames; f++) { if (gAp[f] - baseAp > giverApGain) giverApGain = gAp[f] - baseAp; if (gDist[f] > L.releaseDist) { leftF = f; break; } }
    if (!(giverApGain >= L.minApertureGain)) push('FINGERS_CLOSED', 'giver', leftF, `giver aperture grew ${(giverApGain * 1000).toFixed(1)} mm before leaving grip`, giverApGain, L.minApertureGain);
  }
  let takerLayApGain = null;
  if (layPos && tDropStart != null) {
    const dropF = clamp(Math.round(tDropStart * fps), 1, totalFrames), refF = clamp(tTouch != null ? Math.round(tTouch * fps) : Math.max(0, dropF - Math.round(0.30 * fps)), 0, dropF);
    const baseTAp = tAp[Math.max(0, Math.min(refF, lastShared >= 0 ? lastShared : refF))]; takerLayApGain = 0;
    for (let f = refF; f <= dropF; f++) { if (tAp[f] - baseTAp > takerLayApGain) takerLayApGain = tAp[f] - baseTAp; if (tDist[f] > L.releaseDist && f < dropF) break; }
    if (!(takerLayApGain >= L.minApertureGain)) push('FINGERS_CLOSED', 'taker', dropF, `taker aperture grew ${(takerLayApGain * 1000).toFixed(1)} mm before releasing at lay`, takerLayApGain, L.minApertureGain);
  }
  let maxAccel = 0, worstJerkF = -1, jerkReason = null, jerkVal = 0, jerkReq = L.maxPropAccel;
  const steps = new Float64Array(totalFrames + 1), turns = new Float64Array(totalFrames + 1);
  for (let f = 1; f <= totalFrames; f++) { steps[f] = finiteVec(pPos[f]) && finiteVec(pPos[f - 1]) ? pPos[f].distanceTo(pPos[f - 1]) : NaN; turns[f] = finiteQuat(pQuat[f]) && finiteQuat(pQuat[f - 1]) ? pQuat[f].angleTo(pQuat[f - 1]) : NaN; }
  for (let f = 1; f <= totalFrames; f++) {
    if (f < totalFrames && finiteVec(pPos[f - 1]) && finiteVec(pPos[f]) && finiteVec(pPos[f + 1])) {
      const accel = Math.hypot(pPos[f + 1].x - 2 * pPos[f].x + pPos[f - 1].x, pPos[f + 1].y - 2 * pPos[f].y + pPos[f - 1].y, pPos[f + 1].z - 2 * pPos[f].z + pPos[f - 1].z) * fps * fps;
      if (accel > maxAccel) maxAccel = accel;
      if (accel > L.maxPropAccel && accel > jerkVal) { jerkVal = accel; worstJerkF = f; jerkReq = L.maxPropAccel; jerkReason = `prop accelerates at ${accel.toFixed(1)} m/s^2`; }
    }
    const nb = Math.max(f > 1 ? steps[f - 1] : 0, f < totalFrames ? steps[f + 1] : 0), dvJump = (steps[f] - nb) * fps, spd = steps[f] * fps;
    const dv2 = f < totalFrames ? (0.5 * (steps[f] + steps[f + 1]) - Math.max(f > 1 ? steps[f - 1] : 0, f + 2 <= totalFrames ? steps[f + 2] : 0)) * fps : 0;
    if (!jerkReason && dvJump > L.maxPropStepSpeed) { jerkVal = dvJump; worstJerkF = f; jerkReq = L.maxPropStepSpeed; jerkReason = `prop steps ${(steps[f] * 1000).toFixed(1)} mm in one frame`; }
    if (!jerkReason && (spd > L.maxPropSpeed || dv2 > L.maxPropStepSpeed)) { jerkVal = Math.max(spd, dv2); worstJerkF = f; jerkReq = spd > L.maxPropSpeed ? L.maxPropSpeed : L.maxPropStepSpeed; jerkReason = `prop bursts ${spd.toFixed(2)} m/s`; }
    const turnRate = turns[f] * fps;
    if (!jerkReason && (turns[f] > L.maxPropTurnStep || turnRate > L.maxPropTurnSpeed)) { jerkVal = turns[f] > L.maxPropTurnStep ? turns[f] : turnRate; worstJerkF = f; jerkReq = turns[f] > L.maxPropTurnStep ? L.maxPropTurnStep : L.maxPropTurnSpeed; jerkReason = `prop snaps ${(turns[f] / DEG).toFixed(1)} deg in one frame (${(turnRate / DEG).toFixed(0)} deg/s)`; }
  }
  if (worstJerkF >= 0) push('PROP_JERKS', prop.name || 'prop', worstJerkF, jerkReason, jerkVal, jerkReq);
  if (layPos) {
    const pEnd = pPos[totalFrames], qEnd = pQuat[totalFrames], layErr = finiteVec(pEnd) ? pEnd.distanceTo(layPos) : NaN, qErr = layQuat && finiteQuat(qEnd) ? qEnd.angleTo(layQuat) : 0;
    if ((!(layErr <= L.maxLayError) || !(qErr <= L.maxLayTiltError)) && !violations.some((v) => v.code === 'LAID_OFF_GROUND')) push('LAID_OFF_GROUND', prop.name || 'prop', totalFrames, `prop lies ${(layErr * 1000).toFixed(1)} mm off lay at free`, layErr, L.maxLayError);
  }
  for (const [who, fig, hand, supp] of [['giver', gFig, gHand, meta?.giver?.supportHand], ['taker', tFig, tHand, meta?.taker?.supportHand]]) {
    const hands = supp != null ? [hand, supp] : [hand];
    const res = auditArmPosture(fig, (f) => { applyFrame(f); }, 0, totalFrames, { hands, fps });
    for (const v of res.violations) violations.push({ ...v, who }); for (const w of res.warnings) warnings.push({ ...w, who });
  }
  if (checkBalance && prop) {
    const gHoldM = gSpec?.hold, tHoldM = tSpec?.hold;
    const sheetCheck = gHoldM?.kind === 'sheet' || tHoldM?.kind === 'sheet';
    if (sheetCheck) {
      const lBox = propLocalBounds(prop);
      const gSoloF = firstShared > 2 ? Math.max(0, firstShared - 2) : (firstShared >= 0 ? firstShared : -1);
      const tSoloF = lastShared >= 0 && lastShared + 2 <= totalFrames && (!layPos || tDropStart == null || tTimes[Math.min(totalFrames, lastShared + 2)] < tDropStart - 0.04)
        ? Math.min(totalFrames, lastShared + 2)
        : (lastShared >= 0 ? lastShared : -1);
      for (const [who, fig, hand, holdM, fCheck] of [['giver', gFig, gHand, gHoldM, gSoloF], ['taker', tFig, tHand, tHoldM, tSoloF]]) {
        if (holdM?.kind !== 'sheet' || fCheck < 0) continue;
        applyFrame(fCheck);
        const fail = checkSheetHoldBalance(fig, hand, prop, holdM, lBox);
        if (fail) push('HELD_UNBALANCED', `${fig.name || who}.${hand ? 'left' : 'right'}`, fCheck, `${who}: ${fail.reason}`, fail.measured, fail.required, { who });
      }
    }
  }
  return withChecked({
    ok: violations.length === 0,
    violations,
    warnings,
    metrics: Object.freeze({
      sharedSec, maxSharedMove, giverApGain, takerLayApGain, maxAccel,
      wrist: Object.freeze({
        giver: Object.freeze({ extend: wristTrack[0].worstExt, flex: wristTrack[0].worstFlx, dev: wristTrack[0].worstDev }),
        taker: Object.freeze({ extend: wristTrack[1].worstExt, flex: wristTrack[1].worstFlx, dev: wristTrack[1].worstDev }),
      }),
    }),
  }, { frames: totalFrames + 1, sharedFrames, hands: 2 }, { name: 'auditHandover' });
}
