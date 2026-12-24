/**
 * NEngine Hand-to-Hand Handover — Planner & Audit
 *
 * Plans a seek-safe, frame-pure handover of a prop with >= 2 grip anchors within clear bounds: heights within
 * 35 cm, partners turned <= 60 deg from each other, upright props kept upright (liquid-bearing props never tilt
 * > 8 deg), start orientation honoured for chains and hand-backs. The hands take the roles of real pairs
 * (`passRoles`), meet close by and at an angle where neither has to bow; the taker's hand is on its way before
 * the giver's stops, the fingers close first and the thumb last, both hold for a moment, the giver's fingers open
 * and the hand sinks back. Staggered >= 0.6 s thing -> face -> thing gaze, a few mm of give under the weight, and
 * either a verified clear lay-down exit or upright carry; phases are paced to stay within the motion envelope.
 * Passing through hands and things is the body gate's work (`auditBodies`), not `auditHandover`'s.
 */

import * as T from '../core/three.js';
import { clamp, lerp, DEG, pi, hash01 } from '../core/math.js';
import { minJerk } from '../kinematics/springs.js';
import { planReachDuration } from '../kinematics/index.js';
import { anchorsOf, anchorPoint } from '../library/anchors.js';
import { resolveHandShape } from './figures.js';
import { createPoseBuffer } from './pose_schema.js';
import { HAND_FORM, createHandFrame, solveHandFrame, createHandShapeBuffer, copyHandShape, clampHandJoints, clearThumb, readHandShape } from './hand_model.js';
import { planHandTransition, gripAperture } from './hand_motion.js';
import { graspGap } from './hand_grasp.js';
import { OPEN_HAND, passRoles } from './pass_grips.js';
import { createGripBinding, evalCosCruise, carryPoint } from './motions.js';
import { createHold, comfortSpin, leanToReach, copyPose, placeKey, evalBodyFrames, createBodyFrames, rootSpace, createScore, tryPoses, armAngles } from './prop_choreography.js';
import { minJerkWindow, applyGazeToward, setPropStageTransform } from './activity_kit.js';
import { readArmPosture, auditArmPosture } from './arm_posture.js';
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
  maxUprightTilt: 8 * DEG, pullBackDist: 0.06, openStillDur: 0.12, layTilt: 0.26,
  layDropDur: 0.10, layOpenLead: 0.36, offerTakeShare: 0.50,
});

const PULL_DUR = 0.16, LAY_CLEAR_DUR = 0.14, TAKE_MOVE_LAG = 0.14, PEAK_SPIN_RATE = 205, REACH_RESIDUAL = 0.0025;
const SWIVELS = Object.freeze([-0.90, -0.62, -0.36, -0.12, 0.12, 0.32]), CYL_SPINS = Object.freeze(Array.from({ length: 16 }, (_, i) => (i * pi) / 8)), EDGE_SPINS = Object.freeze([0]);

// Module-level scratch so `handover.js` adds zero allocations inside pose / propAt / apply.
const _vA = V(), _vB = V(), _vC = V(), _vD = V(), _vE = V(), _vF = V(), _qA = Q(), _qB = Q(), _qC = Q();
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
const resolveGrip = (prop, grip) => { const grips = anchorsOf(prop)?.grips; if (!grips || grips.length < 2) throw new RangeError(`planHandover: ${prop?.name || 'prop'} needs at least two grip anchors in anchorsOf(prop).grips`); const frame = typeof grip === 'number' ? grips[grip] : grips.find((g) => g.name === grip); if (!frame) throw new RangeError(`planHandover: ${prop.name} has no grip "${grip}"`); return frame; };
const isSpillable = (prop) => { let yes = false; prop.traverse((o) => { const info = o.userData?.info; if (info?.tea || info?.kind === 'tea_glass' || info?.kind === 'saucer' || info?.kind === 'lantern' || /lantern|candle|tray/i.test(o.name || '') || (info?.capacity > 0 && info?.mouthRadius > 0.025)) yes = true; }); return yes; };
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

const cleanShape = (shape, fig) => { const b = copyHandShape(createHandShapeBuffer(), resolveHandShape(shape)); clearThumb(b.joints, fig?.arms?.[0]?.rig?.form || HAND_FORM); return b; };
/** The hand on its way to half open, by `w`, and as far beyond as it takes to let go. */
function makeOpenShape(shape, fig, w, hold = null, gain = 0.0105) {
  const src = cleanShape(shape, fig), b = copyHandShape(createHandShapeBuffer(), src), j = b.joints, before = gripAperture(src);
  // Fingers only stretch: a finger under a thing must not press up into it.
  for (let i = 0; i < 21; i++) { if (hold?.idle?.includes(i >> 2)) continue; const d = OPEN_HAND[i] - j[i]; j[i] += (i > 3 && i < 20 && i % 4 !== 1 ? (hold?.wide && i % 4 > 1 ? Math.min(0, d - 12 * DEG) : i % 4 === 0 ? (hold?.wide ? d : Math.min(0, d)) : Math.min(0, d)) : d) * w; }
  if (hold?.lifted) for (let i = 0; i < 4; i++) j[i] = lerp(src.joints[i], (w < 1 ? hold.lifted : hold.spread)[i], Math.min(1, w * 2.5));
  for (let k = 0; k < 20 && gripAperture(b) - before < gain; k++) { if (!hold?.lifted) { j[0] -= 1.5 * DEG; j[1] += 1.5 * DEG; } for (let f = 4; f < 20; f += 4) if (!hold?.idle?.includes(f >> 2)) { j[f] -= (f < 12 ? 3 : 2) * DEG; j[f + 2] -= 2 * DEG; } clampHandJoints(j); }
  const form = fig.arms[0].rig.form || HAND_FORM; clampHandJoints(j); clearThumb(j, form);
  // No finger may enter the thing on its way out of the grip.
  if (hold?.solid) for (let d = 1, frame = createHandFrame(form); d < 5; d++) for (let k = 0; k < 24; k++) { solveHandFrame(j, frame); if (graspGap(frame, d, hold.solid) > 0.002) break; j[4 * d] -= 1.5 * DEG; clampHandJoints(j); }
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

// ── Clearance penalties & trunk-safe Bezier builder ─────────────────────────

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
const makeClearCurve = (p0, p1, base, fig, outV, { lift = 0.03, out1 = 0.11, out2 = 0.06, lead = null, first = null } = {}) => {
  const c1 = p0.clone().lerp(p1, 0.35).addScaledVector(outV, out1 * fig.scale).addScaledVector(UP, lift * fig.scale);
  if (lead) c1.addScaledVector(lead, 0.07 * fig.scale);
  if (first) c1.copy(p0).addScaledVector(first, 0.13 * fig.scale);
  return new T.CubicBezierCurve3(p0.clone(), pushClearOfTrunk(c1, base, fig, 0.31), pushClearOfTrunk(p0.clone().lerp(p1, 0.70).addScaledVector(outV, out2 * fig.scale).addScaledVector(UP, lift * 0.5 * fig.scale), base, fig, 0.29), p1.clone());
};

/** Hands give and take with an easy wrist and never with the thumb down; clamping two handles, they do not show the partner the palm. */
function handPenalty(fig, hand, toPartner = null) {
  const over = (v, lim) => Math.max(0, Math.abs(v) / DEG - lim) / 10; armAngles(fig, hand, _wrist); solvedQuat(fig, hand, _qC);
  let cost = 700 * over(_wrist.flex, _wrist.flex < 0 ? 16 : 34) ** 2 + 1100 * over(_wrist.dev, 12) ** 2 + 260 * over(_wrist.twist, 88) ** 2;
  cost += 1e6 * Math.max(0, -0.2 - _vE.set(hand ? -1 : 1, 0, 0).applyQuaternion(_qC).y) ** 2;
  if (!toPartner) return cost;
  _vE.set(0, -1, 0).applyQuaternion(_qC); return cost + 8000 * Math.max(0, -0.3 - _vE.y) ** 2 + 6000 * Math.max(0, _vE.dot(toPartner) - 0.15) ** 2;
}

function armPenalty(fig, hand, propOBB = null, seated = false, awayDir = null, toPartner = null) {
  const st = fig.state.hands[hand], s = fig.scale; let cost = handPenalty(fig, hand, toPartner); readArmPosture(fig, hand, _arm);
  if (_arm.drawnIn > 0.40 && _arm.goesOut > 0.20) cost += 6000 * (1 + (_arm.drawnIn - 0.40) + (_arm.goesOut - 0.20));
  if (_arm.inside > -0.03) cost += 4000 * ((_arm.inside + 0.03) / 0.02) ** 2;
  if (_arm.level > -0.06 && _arm.raised <= 0.04) cost += 180 * ((_arm.level + 0.06) / 0.05) ** 2;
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
  // Real hands meet close by and at an angle, never like two clamps in one line.
  if (close) cost += 3000 * (Math.max(0, gs.grasp.distanceTo(ts.grasp) / s - 0.12) / 0.04) ** 2 + 5000 * (Math.max(0, -0.80 - dotF) / 0.1) ** 2;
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

function solveCarryTarget(tFig, tBase0, tHand, tHold, box, otherBase0, from) {
  const s = tFig.scale, seated = isSeatedPose(tFig, tBase0), ext = box.getSize(V()).multiply(tHold.prop.scale);
  const pad = Math.min(0.15, 0.5 * Math.max(ext.x, ext.z)) + 0.05 * s, outD = rootSpace(tBase0, tHand).dir(1, 0, 0);
  const ox = otherBase0.root.x - tBase0.root.x, oz = otherBase0.root.z - tBase0.root.z, crowd = Math.hypot(ox, oz) < 0.85 && (ox * outD[0] + oz * outD[2]) > 0.2;
  const minDrop = seated ? -0.14 : Math.min(0.02, -Math.max(0, 0.16 - box.min.y * tHold.prop.scale.y - tBase0.hips.dy + 0.06));
  const cands = [carryPoint(tFig, tBase0, tHand, { forward: (crowd ? 0.31 : 0.25) + pad * 0.45, out: crowd ? 0.08 : 0.16 + pad * 0.45, drop: minDrop }), carryPoint(tFig, tBase0, tHand, { forward: 0.29 + pad * 0.40, out: 0.20 + pad * 0.45, drop: seated ? -0.17 : -0.05 }),
    ...[[0.27, 0.06], [0.33, 0.02]].map(([forward, out]) => carryPoint(tFig, tBase0, tHand, { forward: forward + pad * 0.3, out, drop: seated ? -0.26 : -0.16 }))];
  let best = null;
  for (const cp of cands) {
    const pos0 = V(...cp);
    const r = comfortSpin(tFig, tBase0, tHand, (a) => [freezeKey(pos0, Q().setFromAxisAngle(UP, a).multiply(from).multiply(tHold.toHand), 1, -0.18, tHold.shape)], {
      spins: [0, -0.5, 0.5, -1.0, 1.0, -1.5, 1.5], swivels: SWIVELS,
      solved: (f, h, k) => { _qB.set(...k.quat).multiply(tHold.toProp); _vD.copy(tHold.at).multiply(tHold.prop.scale).applyQuaternion(_qB).negate().add(f.state.hands[h].grasp); packPropOBB(box, _vD, _qB, tHold.prop.scale, _obb); return armPenalty(f, h, _obb, seated) + propBodyPenalty(f, _obb, seated, propWorldMinY(box, _vD, _qB, tHold.prop.scale)); },
    });
    if (!best || r.cost < best.cost) { const pQ = Q().setFromAxisAngle(UP, r.spin).multiply(from); best = { cost: r.cost, pos0, quat: pQ.multiply(tHold.toHand), swivel: r.swivel }; }
  }
  const side = tHand ? 1 : -1, ry = tBase0.root.yaw || 0, c = Math.cos(ry), sn = Math.sin(ry), dx = best.pos0.x - tBase0.root.x, dy = best.pos0.y - (tBase0.root.y || 0), dz = best.pos0.z - tBase0.root.z;
  return { localCarry: [(dx * c - dz * sn) * side, dy, dx * sn + dz * c], pos0: best.pos0, quat: best.quat, swivel: best.swivel };
}

function solveLayExit(tFig, tBase0, tHand, tHold, tLayP, tLayQuat, tLaySwivel, tLayLean, tAwayPos, tAwayQuat, layPos, layQuat, layInfo, box, propScale, tOpenShape, probe) {
  const s = tFig.scale, seated = isSeatedPose(tFig, tBase0), outV = V(...rootSpace(tBase0, tHand).dir(1, 0, 0)), isBook = isFlat(tHold);
  const toTaker = V(tBase0.root.x - layPos.x, 0, tBase0.root.z - layPos.z); if (toTaker.lengthSq() > 1e-6) toTaker.normalize(); else toTaker.copy(layInfo.toNear);
  const exitDir = gripExitDir(tHold, layInfo.tiltedQuat, tLayQuat, box.getCenter(V()).multiply(propScale), null, V());
  const ext = box.getSize(V()).multiply(propScale), topY = layPos.y + Math.max(0.035, box.max.y * propScale.y), propRad = 0.5 * Math.hypot(ext.x, ext.z) + 0.05, liftOver = Math.max(0.095, topY - tLayP.y + 0.075);
  packPropOBB(box, layPos, layQuat, propScale, _obb); packPropOBB(box, layInfo.tiltedPos, layInfo.tiltedQuat, propScale, _obb2);
  const clearQuat = tLayQuat.clone().slerp(tAwayQuat, isBook ? 0.05 : 0.18), midLeaveQ = tLayQuat.clone().slerp(clearQuat, 0.5);
  const sideV = outV.clone().projectOnPlane(exitDir).setY(0).normalize();
  const rawCands = isBook
    ? [[0.125, 0, 0], [0.12, 0.05, 2], [0.12, 0.09, 4], [0.12, -0.05, 5]].map(([back, side, bias]) => [tLayP.clone().addScaledVector(exitDir, back * s).addScaledVector(sideV, side * s), bias])
    : [[tLayP.clone().addScaledVector(exitDir, 0.135 * s).addScaledVector(UP, 0.035 * s), 0], [tLayP.clone().addScaledVector(exitDir, 0.115 * s).addScaledVector(outV, 0.06 * s).addScaledVector(UP, 0.04 * s), 10], [tLayP.clone().addScaledVector(outV, 0.13 * s).addScaledVector(UP, 0.055 * s), 20], [tLayP.clone().addScaledVector(UP, liftOver * s).addScaledVector(exitDir, 0.05 * s), 40], [tLayP.clone().addScaledVector(toTaker, 0.125 * s).addScaledVector(UP, 0.075 * s), 45]];
  let best = null;
  tryPoses(tFig, () => {
    const prev = tFig.pose;
    for (const [cRaw, bias] of rawCands) {
      const cP = radialPush(cRaw.clone(), tBase0.root, 0.245 * s); if (cP.y < layPos.y + 0.006) cP.y = layPos.y + 0.006;
      const midLeaveP = tLayP.clone().lerp(cP, 0.52), awayProp = V(cP.x - layPos.x, 0, cP.z - layPos.z);
      if (awayProp.lengthSq() > 1e-6) awayProp.normalize(); else awayProp.copy(toTaker);
      const mid1 = radialPush(cP.clone().lerp(tAwayPos, 0.36).addScaledVector(awayProp, 0.045 * s).addScaledVector(outV, (seated ? 0.09 : isBook ? 0.12 : 0.05) * s).addScaledVector(UP, 0.03 * s), tBase0.root, (seated ? 0.31 : 0.285) * s);
      const mid2 = radialPush(cP.clone().lerp(tAwayPos, 0.72).addScaledVector(outV, (seated || isBook ? 0.07 : 0.025) * s), tBase0.root, (seated ? 0.30 : 0.28) * s);
      if (Math.hypot(mid1.x - layPos.x, mid1.z - layPos.z) < propRad + 0.08 && mid1.y < topY + 0.045) mid1.y = topY + 0.045;
      // Off the table first, then down.
      mid1.y = Math.max(mid1.y, layPos.y + 0.07); mid2.y = Math.max(mid2.y, Math.min(layPos.y + 0.06, cP.y));
      const curve = new T.CubicBezierCurve3(cP.clone(), mid1, mid2, tAwayPos.clone());
      for (const sw of isBook ? [Math.min(tLaySwivel, 0.08), -0.35, -0.6, -0.85] : [Math.min(tLaySwivel, 0.08), -0.35]) {
        let cost = bias, worstRes = 0, minTrunk = Infinity, minMidD = Infinity, minClearD = Infinity, minTable = Infinity;
        for (const [pt, q, lnW, stageK, hd] of [[midLeaveP, midLeaveQ, 0.90, 0, 1], [cP, clearQuat, 0.80, 1, 1], [curve.getPoint(0.35, _vE).clone(), clearQuat.clone().slerp(tAwayQuat, 0.42), 0.52, 1, isBook ? 0.55 : 1], [curve.getPoint(0.72, _vF).clone(), clearQuat.clone().slerp(tAwayQuat, 0.80), 0.20, 2, isBook ? 0 : 1]]) {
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
  const { prop, giver, taker, meet = null, start = 0, shared = 0.24, lay = null, seed = 0 } = spec ?? {};
  if (!prop?.isObject3D) throw new RangeError('planHandover: prop must be a Three.js Object3D');
  if (!giver?.figure || !taker?.figure || giver.figure === taker.figure) throw new RangeError('planHandover: giver and taker must be two different figures');
  if (!Number.isFinite(start) || start < 0 || !Number.isFinite(seed)) throw new RangeError('planHandover: start must be >= 0 and seed finite');
  const gHand = giver.hand ?? 0, tHand = taker.hand ?? 1;
  if ((gHand !== 0 && gHand !== 1) || (tHand !== 0 && tHand !== 1)) throw new RangeError('planHandover: hand must be 0 or 1');
  const gFig = giver.figure, tFig = taker.figure, stage = gFig.root.parent;
  let propAnc = prop.parent; while (propAnc && propAnc !== stage) propAnc = propAnc.parent;
  if (!stage || tFig.root.parent !== stage || !propAnc) throw new RangeError('planHandover: prop, giver, and taker must share the same stage');
  const gFrame = resolveGrip(prop, giver.grip ?? 0), tFrame = resolveGrip(prop, taker.grip ?? 1);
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
  const spillable = isSpillable(prop), localBox = propLocalBounds(prop), propCenterLocal = localBox.getCenter(V()).multiply(prop.scale);
  const gStartPos = readVec3(gBase0.hands[gHand].pos, 'giver.base hand'), tStartPos = readVec3(tBase0.hands[tHand].pos, 'taker.base hand');
  const hasGAway = Boolean(giver.away), hasTAway = Boolean(taker.away), gAwayPos = hasGAway ? readVec3(giver.away, 'giver.away') : gStartPos.clone(), tAwayPos = hasTAway ? readVec3(taker.away, 'taker.away') : tStartPos.clone();
  const gProbe = createPoseBuffer(), tProbe = createPoseBuffer(), gM = measureRestAndStart(gFig, gBase0, gHand, gAwayPos, hasGAway, gProbe), tM = measureRestAndStart(tFig, tBase0, tHand, tAwayPos, hasTAway, tProbe);
  prop.updateWorldMatrix(true, true);
  const gToT = V(dxPair, 0, dzPair); if (gToT.lengthSq() > 1e-6) gToT.normalize(); else gToT.set(1, 0, 0);
  const pairYaw = Math.atan2(-gToT.z, gToT.x), yawOf = (q) => 2 * Math.atan2(q.y, q.w);
  const hasExplicitGQuat = Boolean(gBase0.hands[gHand].quat), inProp = gStartPos.clone().sub(prop.position).applyQuaternion(prop.quaternion.clone().invert()).divide(prop.scale);
  const chainedHold = hasExplicitGQuat && localBox.distanceToPoint(inProp) <= 0.03, twoWays = (fig, hand, frame, grip) => [false, true].map((flip) => createHold(fig, hand, prop, frame.name ?? grip, { flip }));
  const roles = passRoles({ prop, box: localBox, giver: { figure: gFig, hand: gHand, frame: gFrame }, taker: { figure: tFig, hand: tHand, frame: tFrame }, spill: spillable, rise: gSeated === tSeated ? 0 : gSeated ? 1 : -1, yaw: fixedMeetQ ? yawOf(fixedMeetQ) - pairYaw : 0, around: chainedHold });
  let gHolds;
  if (chainedHold) {
    // The giver has the thing in hand already and keeps it as it is.
    const toProp = gM.startQuat.clone().invert().multiply(prop.quaternion), frame = { ...gFrame, node: prop, origin: inProp.toArray() }, locked = { ...createHold(gFig, gHand, prop, gFrame.name ?? giver.grip ?? 0), frame, at: inProp, kind: 'round', role: Boolean(roles), exit: V(0, 0.5, -0.87), leave: 0.08, toProp, toHand: toProp.clone().invert(), spin: 0, shape: cleanShape(gBase0.hands[gHand].shape, gFig) };
    locked.attach = createGripBinding(gFig, gHand, prop, frame); locked.setSpin = () => locked; gHolds = [locked];
  } else gHolds = roles ? roles.giver() : twoWays(gFig, gHand, gFrame, giver.grip ?? 0);
  const tHolds = roles ? roles.taker(gripLocal(gHolds[0], V())) : twoWays(tFig, tHand, tFrame, taker.grip ?? 1);
  let gGripLocal = gripLocal(gHolds[0], V()), tGripLocal = gripLocal(tHolds[0], V());
  const gripMidLocal = roles ? roles.mid : gGripLocal.clone().add(tGripLocal).multiplyScalar(0.5);
  if (!roles && gGripLocal.distanceTo(tGripLocal) < 0.015 && V(...gFrame.z).dot(V(...tFrame.z)) > 0.5) throw new RangeError('planHandover: giver and taker grips occupy the same point and side on the prop');
  const loY = Math.max(gM.shoulder.y - 0.54 * gFig.scale, tM.shoulder.y - 0.54 * tFig.scale), hiY = Math.min(gM.shoulder.y - 0.16 * gFig.scale, tM.shoulder.y - 0.16 * tFig.scale);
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
  const applySol = (fig, base0, hand, sol, buf) => { copyPose(buf, base0); addLean(buf, sol.lean, fig); buf.hands[hand].pos = [...sol.key.pos]; buf.hands[hand].quat = [...sol.key.quat]; buf.hands[hand].hold = 1; buf.hands[hand].swivel = sol.swivel; fig.applyPose(buf); };
  const solveArm = (fig, base0, hand, holds, spins, mPos, mQuat, obb, buf, seated, awayDir = null, extraSolved = null, preferHold = null, toPartner = null) => holds.map((hold) => {
    const lr = leanToReach(fig, base0, (leaned) => {
      const dl = leaned.spine.pitch - (base0.spine.pitch || 0);
      if (leaned.spineDistribution && Math.abs(dl) > 1e-6) { leaned.spineDistribution.lumbar.pitch = (base0.spineDistribution?.lumbar?.pitch || 0) + 0.42 * dl; leaned.spineDistribution.thoracic.pitch = (base0.spineDistribution?.thoracic?.pitch || 0) + 0.58 * dl; }
      const r = comfortSpin(fig, leaned, hand, (spin) => [placeKey(hold.setSpin(spin), mPos, mQuat)], { spins, swivels: SWIVELS, prefer: preferHold ? (spin) => preferHold(hold, spin) : null, solved: (f, h) => armPenalty(f, h, obb, seated, awayDir, toPartner) + (obb ? propBodyPenalty(f, obb, seated, propWorldMinY(localBox, mPos, mQuat, prop.scale)) : 0) + (extraSolved ? extraSolved(f, h, hold) : 0) });
      return { ...r, key: placeKey(hold.setSpin(r.spin), mPos, mQuat, { swivel: r.swivel }), hold };
    }, { most: HANDOVER_LIMITS.maxLean, reach: 0.925 });
    let residual = 0; const cand = { ...lr.key, lean: lr.lean };
    tryPoses(fig, () => { const prev = fig.pose; applySol(fig, base0, hand, cand, buf); residual = fig.state.hands[hand].residual; if (prev) fig.applyPose(prev); });
    return { ...cand, residual };
  }).sort((a, b) => a.cost - b.cost);
  const gPreferHold = !chainedHold && hasExplicitGQuat ? (hold, spin) => { hold.setSpin(spin); const uY = _vE.copy(UP).applyQuaternion(_qA.copy(gM.startQuat).multiply(hold.toProp)).y; return uY < 0.985 ? 3500 * (1 - uY) : 0; } : null;
  let hintFor = null, hintKey = '', hintCost = 0;
  const tLayHint = (hold, spin, mQuat) => {
    if (hintFor === hold && hintKey === `${spin} ${mQuat.toArray()}`) return hintCost;
    hintFor = hold; hintKey = `${spin} ${mQuat.toArray()}`;
    const li = buildLayDrop(layPos, layQuat || mQuat, hold.setSpin(spin), localBox, prop.scale, spillable ? 0 : HANDOVER_LIMITS.layTilt), k = placeKey(hold, li.tiltedPos, li.tiltedQuat); let pen = 0;
    tryPoses(tFig, () => {
      const prev = tFig.pose; copyPose(tProbe, tBase0); tProbe.hands[tHand].pos = [...k.pos]; tProbe.hands[tHand].quat = [...k.quat]; tProbe.hands[tHand].hold = 1; tProbe.hands[tHand].swivel = -0.18;
      tFig.applyPose(tProbe); packPropOBB(localBox, li.tiltedPos, li.tiltedQuat, prop.scale, _obb2); pen = armPenalty(tFig, tHand, _obb2, tSeated) * 0.45 + (tFig.state.hands[tHand].residual > 0.04 ? 600 : 0); if (prev) tFig.applyPose(prev);
    });
    return (hintCost = pen);
  };
  let bestMeet = null, bestShort = { who: 'giver', shortM: Infinity, gripY: gM.elbowY };
  const targetAttempts = explicitPos ? [explicitPos] : [...(roles?.lifts ?? [0, 0.07, 0.14]).map((up) => defaultTarget.clone().addScaledVector(UP, up)), defaultTarget.clone().addScaledVector(gToT, 0.08).addScaledVector(UP, gSeated && !tSeated ? 0.08 : (!gSeated && tSeated ? -0.06 : 0.05)), defaultTarget.clone().addScaledVector(gToT, -0.08).addScaledVector(UP, !gSeated && tSeated ? 0.08 : 0.05)];
  const gAwayD = V(), tAwayD = V(), sameOrigin = gGripLocal.distanceTo(tGripLocal) < 0.015, useAwayG = gGripLocal.distanceTo(propCenterLocal) > 0.025 || sameOrigin, useAwayT = tGripLocal.distanceTo(propCenterLocal) > 0.025 || sameOrigin;
  if (!explicitPos && gSeated !== tSeated) targetAttempts.shift(); // well above the lap
  for (const tgt of targetAttempts) {
    for (const mQuat of headings) {
      const mPos = explicitPos ? explicitPos.clone() : tgt.clone().sub(gripMidLocal.clone().applyQuaternion(mQuat));
      packPropOBB(localBox, mPos, mQuat, prop.scale, _obb);
      const gOut = useAwayG && !roles ? gripOutDir(gHolds[0], mQuat, propCenterLocal, gAwayD) : null, tOut = useAwayT && !roles ? gripOutDir(tHolds[0], mQuat, propCenterLocal, tAwayD) : null;
      for (const gSol of solveArm(gFig, gBase0, gHand, gHolds, gSpins, mPos, mQuat, _obb, gProbe, gSeated, gOut, null, gPreferHold, roles ? null : gToT)) {
        let tSol = null, pairCost = 0;
        tryPoses(gFig, () => {
          const gp = gFig.pose; applySol(gFig, gBase0, gHand, gSol, gProbe);
          tSol = solveArm(tFig, tBase0, tHand, tHolds, tSpins, mPos, mQuat, _obb, tProbe, tSeated, tOut, (f, h, hold) => pairHandPenalty(gFig, gHand, f, h, tightGrips && !roles, roles && [gSol.hold, hold]), lay ? (hold, spin) => tLayHint(hold, spin, mQuat) : null, roles ? null : tToG)[0];
          tryPoses(tFig, () => { const tp = tFig.pose; applySol(tFig, tBase0, tHand, tSol, tProbe); pairCost = pairHandPenalty(gFig, gHand, tFig, tHand, tightGrips && !roles, roles && [gSol.hold, tSol.hold]); if (tp) tFig.applyPose(tp); });
          if (gp) gFig.applyPose(gp);
        });
        if (gSol.residual > REACH_RESIDUAL || tSol.residual > REACH_RESIDUAL) {
          const who = gSol.residual >= tSol.residual ? 'giver' : 'taker', shortM = Math.max(gSol.residual, tSol.residual);
          if (shortM < bestShort.shortM) bestShort = { who, shortM, gripY: (who === 'giver' ? gSol : tSol).key.pos[1] }; continue;
        }
        const sideAlign = gToT.dot(_vA.copy(tGripLocal).sub(gGripLocal).applyQuaternion(mQuat));
        const total = gSol.cost + tSol.cost + pairCost + (!roles && sideAlign < 0 ? 8000 * (-sideAlign / 0.1) : 0) + 18 * (gSol.lean + tSol.lean) + (roles ? 2500 * ((gSol.lean / 0.1) ** 2 + (tSol.lean / 0.1) ** 2) : 0);
        if (!bestMeet || total < bestMeet.total) bestMeet = { total, mPos, mQuat, gSol, tSol };
      }
    }
    if (bestMeet && targetAttempts.indexOf(tgt) > 0) break;
  }
  if (!bestMeet) {
    const hint = explicitPos && Math.abs(bestShort.gripY - explicitPos.y) <= 0.25 ? '' : ` (grip at y = ${bestShort.gripY.toFixed(2)} m; pass an explicit meet)`;
    throw new RangeError(`planHandover: ${bestShort.who} (${bestShort.who === 'giver' ? gFig.name : tFig.name}) cannot reach meet even with 0.35 rad lean (short by ${(bestShort.shortM * 100).toFixed(1)} cm)${hint}`);
  }
  const { mPos: meetPos, mQuat: meetQuat, gSol, tSol } = bestMeet;
  // Something small is caught as it hangs (`tCatch`) and then lies in the closed hand (`tHold`).
  const gHold = gSol.hold.setSpin(gSol.spin), tCatch = tSol.hold.setSpin(tSol.spin), tHold = tCatch.rest ?? tCatch, falls = Boolean(tCatch.rest), tIsBook = isFlat(tHold);
  gGripLocal = gripLocal(gHold, V()); tGripLocal = gripLocal(tHold, V());
  const gHoldShape = cleanShape(gHold.shape, gFig), tHoldShape = cleanShape(tHold.shape, tFig), tCatchShape = falls ? cleanShape(tCatch.shape, tFig) : tHoldShape;
  const gMeetKey = placeKey(gHold, meetPos, meetQuat, { swivel: gSol.swivel, shape: gHoldShape }), tMeetKey = placeKey(tCatch, meetPos, meetQuat, { swivel: tSol.swivel, shape: tHoldShape });
  const gMeetPos = toVec3Raw(gMeetKey.pos), tMeetPos = toVec3Raw(tMeetKey.pos), gMeetQuat = Q().set(...gMeetKey.quat), tMeetQuat = Q().set(...tMeetKey.quat);
  const keepUpright = spillable || Boolean(roles) || _vE.copy(UP).applyQuaternion(meetQuat).y > Math.cos(HANDOVER_LIMITS.maxUprightTilt);
  if (!hasExplicitGQuat && keepUpright) {
    const level = levelled(meetQuat, roles?.base ?? Q());
    const uSol = comfortSpin(gFig, gBase0, gHand, (a) => [freezeKey(gStartPos, Q().setFromAxisAngle(UP, a).multiply(level).multiply(gHold.toHand), 1, gM.startSwivel, gHoldShape)], {
      spins: [0, -0.5, 0.5, -1.0, 1.0, -1.5, 1.5], swivels: SWIVELS,
      solved: (f, h, k) => { _qB.set(...k.quat).multiply(gHold.toProp); _vD.copy(gGripLocal).applyQuaternion(_qB).negate().add(f.state.hands[h].grasp); packPropOBB(localBox, _vD, _qB, prop.scale, _obb); return armPenalty(f, h, _obb, gSeated) + propBodyPenalty(f, _obb, gSeated, propWorldMinY(localBox, _vD, _qB, prop.scale)); },
    });
    const candQ = Q().setFromAxisAngle(UP, uSol.spin).multiply(level).multiply(gHold.toHand); let uRes = 1;
    tryPoses(gFig, () => { const prev = gFig.pose; copyPose(gProbe, gBase0); gProbe.hands[gHand].pos = [gStartPos.x, gStartPos.y, gStartPos.z]; gProbe.hands[gHand].quat = [candQ.x, candQ.y, candQ.z, candQ.w]; gProbe.hands[gHand].hold = 1; gProbe.hands[gHand].swivel = uSol.swivel; gFig.applyPose(gProbe); uRes = gFig.state.hands[gHand].residual; if (prev) gFig.applyPose(prev); });
    if (uRes <= REACH_RESIDUAL + 0.002) { gM.startQuat.copy(candQ); gM.startSwivel = uSol.swivel; }
    else if (spillable) throw new RangeError(`planHandover: giver (${gFig.name}) cannot hold ${prop.name} upright at start pose`);
  }
  if (spillable) {
    const tilt = Math.max(Math.acos(clamp(_vE.copy(UP).applyQuaternion(_qA.copy(gM.startQuat).multiply(gHold.toProp)).y, -1, 1)), Math.acos(clamp(_vE.copy(UP).applyQuaternion(meetQuat).y, -1, 1)));
    if (tilt > HANDOVER_LIMITS.maxUprightTilt + 1e-3) throw new RangeError(`planHandover: ${prop.name} tilts ${(tilt / DEG).toFixed(1)} deg (upright liquid limit is 8 deg)`);
  }
  // The fingers open while the thing still rests in them, and go on opening as the hand leaves.
  const pullDist = gHold.leave ? gHold.leave * gFig.scale : HANDOVER_LIMITS.pullBackDist, pullDur = clamp(pullDist / 0.34, PULL_DUR, 0.32);
  const gOpenShape = makeOpenShape(gHoldShape, gFig, gHold.wide ? 0.4 : gHold.kind === 'dish' ? 0.2 : 0.35, gHold), gOpenPlan = planHandTransition(gHoldShape, gOpenShape, { duration: HANDOVER_LIMITS.openStillDur, figure: gFig });
  const gOpenDur = Math.max(HANDOVER_LIMITS.openStillDur, gOpenPlan.duration), gPullShapePlan = planHandTransition(gOpenShape, makeOpenShape(gHoldShape, gFig, gHold.kind === 'dish' ? 0.4 : 1, gHold, -1), { duration: pullDur, figure: gFig }), gPullEndShape = copyHandShape(createHandShapeBuffer(), gPullShapePlan.sample(pullDur));
  if (!Number.isFinite(shared) || shared < 0.04 || shared > 0.5) throw new RangeError(`planHandover: shared (${shared} s) must lie in [0.04, 0.50] s`);
  const gAwayShape = resolveHandShape(gBase0.hands[gHand].shape), tAwayShape = resolveHandShape(tBase0.hands[tHand].shape);
  let layInfo = null, tLayKey = null, tLayLean = 0, tLayOpenShape = null, tLayOpenPlan = null, layExit = null;
  if (lay) {
    // Without a given turn something round may stand any way it likes, and a flat thing has some choice.
    const free = layQuat ? 1 : roles?.kind === 'round' || roles?.kind === 'dish' ? 12 : 5, spread = free === 12 ? pi / 6 : 0.35;
    if (!layQuat) {
      // Laid with the hand on the near side: it can leave toward the own body.
      const out = V(0, 0, -1); if (tHold.exit) out.copy(tHold.exit); out.applyQuaternion(tHold.toHand).applyQuaternion(roles?.base ?? Q());
      const own = V(tBase0.root.x - layPos.x, 0, tBase0.root.z - layPos.z).normalize().addScaledVector(V(...rootSpace(tBase0, tHand).dir(1, 0, 0)), 0.35);
      layQuat = Q().setFromAxisAngle(UP, Math.atan2(own.x, own.z) - Math.atan2(out.x, out.z)).multiply(roles?.base ?? Q());
    }
    if (spillable && Math.acos(clamp(_vE.copy(UP).applyQuaternion(layQuat).y, -1, 1)) > HANDOVER_LIMITS.maxUprightTilt + 1e-3) throw new RangeError(`planHandover: lay quaternion tilts ${prop.name} past 8 deg`);
    let lSol = null;
    for (let i = 0; i < free; i++) {
      const q = Q().setFromAxisAngle(UP, (i % 2 ? 1 : -1) * Math.ceil(i / 2) * spread).multiply(layQuat), info = buildLayDrop(layPos, q, tHold, localBox, prop.scale, spillable ? 0 : HANDOVER_LIMITS.layTilt);
      packPropOBB(localBox, info.tiltedPos, info.tiltedQuat, prop.scale, _obb);
      const sol = solveArm(tFig, tBase0, tHand, [tHold], [tHold.spin], info.tiltedPos, info.tiltedQuat, _obb, tProbe, tSeated)[0], cost = sol.cost + (sol.residual > REACH_RESIDUAL ? 1e6 * sol.residual : 0);
      if (!lSol || cost < lSol.total) { lSol = { ...sol, total: cost, q }; layInfo = info; }
    }
    layQuat = lSol.q; packPropOBB(localBox, layInfo.tiltedPos, layInfo.tiltedQuat, prop.scale, _obb);
    if (lSol.residual > REACH_RESIDUAL) throw new RangeError(`planHandover: taker (${tFig.name}) cannot reach lay even with 0.35 rad lean (short by ${(lSol.residual * 100).toFixed(1)} cm)`);
    tLayKey = placeKey(tHold, layInfo.tiltedPos, layInfo.tiltedQuat, { swivel: lSol.swivel, shape: tHoldShape }); tLayLean = lSol.lean;
    // Under a sheet the fingers have only the table below them: the thumb lifts and they slide out as they are.
    tLayOpenShape = makeOpenShape(tHoldShape, tFig, tHold.kind === 'sheet' ? 1 : 0.8, tHold.kind === 'sheet' ? { ...tHold, idle: [1, 2, 3, 4], lifted: null } : tHold);
    tLayOpenPlan = planHandTransition(tHoldShape, tLayOpenShape, { duration: 0.24, figure: tFig });
    layExit = solveLayExit(tFig, tBase0, tHand, tHold, toVec3Raw(tLayKey.pos), Q().set(...tLayKey.quat), tLayKey.swivel, tLayLean, tAwayPos, tM.awayQuat, layPos, layQuat, layInfo, localBox, prop.scale, tLayOpenShape, tProbe);
    if (!layExit?.ok) throw new RangeError(`planHandover: taker (${tFig.name}) has no clear exit path after laying ${prop.name}; turn its grip toward the taker or move lay farther away`);
  }
  const tCarry = !lay && !hasTAway ? solveCarryTarget(tFig, tBase0, tHand, tHold, localBox, gBase0, falls ? tMeetQuat.clone().multiply(tHold.toProp) : keepUpright ? levelled(meetQuat, roles?.base ?? Q()) : meetQuat) : null;
  const gAwayFromT = gMeetPos.clone().sub(tMeetPos), tAwayFromG = tMeetPos.clone().sub(gMeetPos);
  if (gAwayFromT.lengthSq() > 1e-6) { gAwayFromT.normalize(); tAwayFromG.normalize(); }
  const gExitDir = gripExitDir(gHold, meetQuat, gMeetQuat, propCenterLocal, gAwayFromT, V()), tApproachDir = gripExitDir(tHold, meetQuat, tMeetQuat, propCenterLocal, tAwayFromG, V());
  const gPullPos = gMeetPos.clone().addScaledVector(gExitDir, pullDist);
  const microArc = (hash01(seed + 17) - 0.5) * 0.02, microGaze = (hash01(seed + 53) - 0.5) * 0.04;
  const gOutV = V(...rootSpace(gBase0, gHand).dir(1, 0, 0)), tOutV = V(...rootSpace(tBase0, tHand).dir(1, 0, 0));
  const gOfferCurve = makeClearCurve(gStartPos, gMeetPos, gBase0, gFig, gOutV, { lift: 0.03 + microArc, out1: 0.07, out2: 0.04 });
  const gRetCurve = makeClearCurve(gPullPos, gAwayPos, gBase0, gFig, gOutV, { lift: 0.03, out1: 0.14, out2: 0.08, lead: gExitDir });
  const tReachDist = tStartPos.distanceTo(tMeetPos);
  const tM1 = radialPush(tStartPos.clone().lerp(tMeetPos, 0.36).addScaledVector(tOutV, 0.09 * tFig.scale).addScaledVector(UP, (0.04 + microArc) * tFig.scale), tBase0.root, 0.26 * tFig.scale);
  if (tSeated && tM1.y < tBase0.hips.dy + 0.16 * tFig.scale) tM1.y = tBase0.hips.dy + 0.16 * tFig.scale;
  const tApproachCurve = new T.CubicBezierCurve3(tStartPos.clone(), tM1, tMeetPos.clone().addScaledVector(tApproachDir, Math.max(0.11, 0.22 * tReachDist) * tFig.scale).addScaledVector(tOutV, tIsBook ? 0.05 * tFig.scale : 0), tMeetPos.clone());
  const tDestPos = lay ? toVec3Raw(tLayKey.pos) : (tCarry ? tCarry.pos0 : tAwayPos), tDestQuat = lay ? Q().set(...tLayKey.quat) : (tCarry ? tCarry.quat : tMeetQuat);
  const tCarryCurve = makeClearCurve(tMeetPos, tDestPos, tBase0, tFig, tOutV, { lift: lay ? 0.05 : 0.025, out1: tSeated ? 0.16 : roles ? 0 : 0.12, out2: tSeated ? 0.11 : roles ? 0.04 : 0.07, first: roles && !lay ? gToT : null });
  const gFace0 = evalBodyFrames(gFig, gBase0, createBodyFrames()).head.clone(), tFace0 = evalBodyFrames(tFig, tBase0, createBodyFrames()).head.clone();
  const gDyn = typeof giver.base === 'function', tDyn = typeof taker.base === 'function';
  const gBuf = createPoseBuffer(), tBuf = createPoseBuffer(), gazeTarget = V(), gazeOpts = { weight: 0, maxYaw: 0.56, maxPitch: 0.34, thoraxShare: 0 };
  const propBufPos = V(), propBufQuat = Q(), applyOut = Object.freeze({ giver: gBuf, taker: tBuf });
  const turnDur = (q0, q1) => (q0.angleTo(q1) / DEG) * (1.875 / PEAK_SPIN_RATE);
  const metaOf = (b) => Object.freeze({
    prop, giver: Object.freeze({ figure: gFig, hand: gHand, frame: gHold.frame, hold: gHold }), taker: Object.freeze({ figure: tFig, hand: tHand, frame: tHold.frame, hold: tHold }),
    meet: Object.freeze({ position: meetPos.clone(), quaternion: meetQuat.clone() }), lay: lay ? Object.freeze({ position: layPos.clone(), quaternion: layQuat.clone(), dropStart: b.tDropStart, touch: b.tTouch }) : null,
    leans: Object.freeze({ giver: gSol.lean, taker: tSol.lean, takerLay: tLayLean }), seed,
  });
  let built = null, fallback = null;
  function buildAtPace(pace, detour = 0, swBump = 0) {
    const seamRelQuat = Q(), seamPosOff = V();
    const midOf = (q0, q1) => (detour ? q0.clone().slerp(q1, 0.5).premultiply(Q().setFromAxisAngle(UP, detour)) : null);
    const gOfferMidQ = midOf(gM.startQuat, gMeetQuat), tMidQ = midOf(tM.startQuat, tMeetQuat), gRetMidQ = midOf(gMeetQuat, gM.awayQuat), tCarryMidQ = swBump ? midOf(tMeetQuat, tDestQuat) : null, tLayRetMidQ = lay ? midOf(layExit.clearQuat, tM.awayQuat) : null;
    const slerpQ = (q0, q1, mid, w, out) => { if (!mid) return out.copy(q0).slerp(q1, w); _qA.copy(q0).slerp(mid, w); _qB.copy(mid).slerp(q1, w); return out.copy(_qA).slerp(_qB, w); };
    const reachPace = Math.min(pace, 1.45), gOfferDur = Math.max(0.55, planReachDuration(gStartPos.distanceTo(gMeetPos)), turnDur(gM.startQuat, gMeetQuat)) * pace;
    const tOfferEnd = start + gOfferDur, tTakeStart = start + HANDOVER_LIMITS.offerTakeShare * gOfferDur;
    const tReachBase = Math.max(0.60, planReachDuration(tReachDist), turnDur(tM.startQuat, tMeetQuat)) * reachPace, tTaken0 = Math.max(tOfferEnd + 0.08, tTakeStart + tReachBase);
    const tReachGrasp = makeReachGrasp(tAwayShape, tCatchShape, tTaken0 - tTakeStart, tFig, tCatch), tTaken = Math.max(tTaken0, tTakeStart + tReachGrasp.duration);
    const tLet = tTaken + shared, tClear = tLet + gOpenDur, gPullEnd = tClear + pullDur, gClosePlan = planHandTransition(gPullEndShape, gAwayShape, { figure: gFig });
    const gRetDur = Math.max(0.68, planReachDuration(gPullPos.distanceTo(gAwayPos)), turnDur(gMeetQuat, gM.awayQuat), gClosePlan.duration) * pace;
    const gRelax = planHandTransition(gPullEndShape, gAwayShape, { duration: gRetDur * 0.65, figure: gFig }), gRetEnd = gPullEnd + gRetDur, tShut = falls ? planHandTransition(tCatchShape, tHoldShape, { duration: 0.34, figure: tFig }) : null, tTakeMoveStart = tClear + (falls ? tShut.duration + 0.08 : roles ? pullDur + 0.03 : TAKE_MOVE_LAG), dropDur = lay && layInfo.tilt > 0 ? HANDOVER_LIMITS.layDropDur : 0, clearDur = (tIsBook ? 0.32 : LAY_CLEAR_DUR) * pace, dropWait = tIsBook ? (clearDur - 0.03) * (tHold.kind === 'sheet' ? 0.54 : 1) : 0;
    let tTouch = tTakeMoveStart, tDropStart = tTakeMoveStart, tLaid = null, tFree = gRetEnd, tCarryDur = 0, tLayRetDur = 0, tLayClearEnd = 0, tLayClosePlan = null;
    if (lay) {
      tCarryDur = Math.max(0.82, planReachDuration(tMeetPos.distanceTo(tDestPos)), (tMeetQuat.angleTo(tDestQuat) / DEG) * (1.875 / 155)) * pace;
      tTouch = tTakeMoveStart + tCarryDur; tDropStart = tTouch + Math.max(HANDOVER_LIMITS.layOpenLead - dropDur, tLayOpenPlan.duration);
      tLaid = tDropStart + dropWait + dropDur; tLayClearEnd = tDropStart + clearDur;
      tLayClosePlan = planHandTransition(tLayOpenShape, tAwayShape, { duration: 0.60 * pace, figure: tFig });
      tLayRetDur = Math.max(0.68, planReachDuration(layExit.cP.distanceTo(tAwayPos)), turnDur(layExit.clearQuat, tM.awayQuat), tLayClosePlan.duration + 0.08) * pace;
      tFree = Math.max(gRetEnd, tLayClearEnd + tLayRetDur);
    } else { tCarryDur = Math.max(0.70, planReachDuration(tMeetPos.distanceTo(tDestPos)), turnDur(tMeetQuat, tDestQuat)) * pace; tFree = Math.max(gRetEnd, tTakeMoveStart + tCarryDur, tLet + 1.85 + 0.42 * Math.max(1, pace * 0.85)); }
    const duration = tFree;
    const gStartKey = freezeKey(gStartPos, gM.startQuat, 1, gM.startSwivel, gHoldShape, gM.startRoll);
    const gScore = createScore(gFig, gBase0, { from: gHand === 0 ? [gStartKey, null] : [null, gStartKey] });
    if (start > 0) gScore.wait(gHand, start);
    gScore.wait(gHand, gOfferDur, { overlay: (u, _dt, pos, quat) => { gOfferCurve.getPoint(minJerk(u), pos); slerpQ(gM.startQuat, gMeetQuat, gOfferMidQ, minJerk(u), quat); } });
    gScore.rebase(gHand, gMeetKey); if (tLet > tOfferEnd) gScore.wait(gHand, tLet - tOfferEnd);
    gScore.wait(gHand, gOpenDur, { shape: gOpenPlan }); gScore.rebase(gHand, Object.freeze({ ...gMeetKey, shape: gOpenShape }));
    gScore.wait(gHand, pullDur, { shape: gPullShapePlan, overlay: (u, _dt, pos, quat) => { pos.lerpVectors(gMeetPos, gPullPos, evalCosCruise(u, 0.14)); quat.copy(gMeetQuat); } }); gScore.rebase(gHand, Object.freeze({ ...gMeetKey, pos: Object.freeze([gPullPos.x, gPullPos.y, gPullPos.z]), shape: gPullEndShape }));
    gScore.wait(gHand, gRetDur, { shape: gRelax, overlay: (u, _dt, pos, quat) => { gRetCurve.getPoint(minJerk(u), pos); slerpQ(gMeetQuat, gM.awayQuat, gRetMidQ, minJerk(clamp(u / 0.90, 0, 1)), quat); } });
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
    const meetLookPt = gMeetPos.clone().add(tMeetPos).multiplyScalar(0.5), backLookPt = lay ? layPos.clone().addScaledVector(UP, 0.02) : tDestPos.clone(), ramp = 0.42 * Math.max(1, pace * 0.85);
    const gMutA = tLet + 0.12 + microGaze * 0.4, gMutB = gMutA + ramp, gMutC = gMutB + 0.66, gMutD = gMutC + ramp;
    const tMutA = tLet + 0.26 + microGaze * 0.4, tMutB = tMutA + ramp, tMutC = tMutB + 0.62, tMutD = tMutC + ramp;
    const tBackA = lay ? Math.min(tMutC, tTouch - 0.85 * pace) : tMutC, tBackB = tBackA + Math.max(ramp, lay ? 0.80 * pace : ramp), tBackC = lay ? Math.min(tLaid + 0.22, duration - 0.48) : Math.min(Math.max(tBackB + 0.20, duration - 0.44), duration - 0.38), tBackD = duration;
    const gBackA = gMutC, gBackB = gBackA + ramp, gBackC = Math.min(Math.max(gBackB + 0.20, duration - 0.44), duration - 0.38), gBackD = duration;
    let seamHasDiff = false;
    const tFall = tClear - 0.4 * gOpenDur;
    const settled = (tc) => (falls ? clamp((tc - tFall) / 0.3) ** 2 * (3 - 2 * clamp((tc - tFall) / 0.3)) : minJerk(clamp((tc - tTakeMoveStart) / 0.22)));
    function writeRawPose(who, t, out) {
      const tc = clamp(t, 0, duration), isG = who === 'giver', hand = isG ? gHand : tHand, fig = isG ? gFig : tFig;
      const base0 = isG ? gBase0 : tBase0, sp = (isG ? gPlan : tPlan).at(tc), ry0 = base0.root.yaw || 0, cs0 = Math.cos(ry0), sn0 = Math.sin(ry0);
      if (!(isG ? gDyn : tDyn)) {
        copyPose(out, sp);
        const br = 0.5 - 0.5 * Math.cos(1.15 * tc + (isG ? 0.3 : 1.7) + seed * 0.13), dCh = 0.0014 * fig.scale * br; out.chestLift += dCh;
        const fh = out.hands[1 - hand], fSide = (1 - hand) ? 1 : -1, swF = 0.002 * fig.scale * Math.sin(0.95 * tc + (isG ? 0 : 1.4)), swO = (0.007 + 0.006 * br) * fig.scale;
        if (!(isG ? gSeated : tSeated)) { fh.pos[0] += swF * sn0 + fSide * swO * cs0; fh.pos[1] += dCh; fh.pos[2] += swF * cs0 - fSide * swO * sn0; } // seated it rests on the thigh
      } else {
        const live = evalBase(isG ? giver.base : taker.base, tc, isG ? 'giver.base' : 'taker.base', hand); copyPose(out, live); addLean(out, sp.spine.pitch - base0.spine.pitch, fig);
        const h = out.hands[hand], sh = sp.hands[hand], lh = live.hands[hand]; let liveW = 0, swayW = 0;
        if (isG) { if (tc < tOfferEnd) liveW = 1 - minJerk(clamp((tc - start) / Math.max(1e-6, gOfferDur))); else if (tc > gPullEnd) { const w = minJerk(clamp((tc - gPullEnd) / Math.max(1e-6, gRetDur))); if (hasGAway) swayW = w; else liveW = w; } }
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
          fh.pos[0] += sX + fOut * cs; fh.pos[1] -= 0.003 * fig.scale * wW; fh.pos[2] += sZ - fOut * sn;
          const restRide = isG ? (tc < start ? 1 : tc < start + 0.25 ? 1 - minJerk((tc - start) / 0.25) : 0) : (tc < tTakeStart ? 1 : tc < tTakeStart + 0.25 ? 1 - minJerk((tc - tTakeStart) / 0.25) : 0);
          if (restRide > 1e-5) { const hOut = sd * 0.008 * fig.scale * wW * restRide; h.pos[0] += sX * restRide + hOut * cs; h.pos[2] += sZ * restRide - hOut * sn; }
        }
      }
      if (!isG) {
        if (tc > tTakeMoveStart && tc < tTakeMoveStart + 0.24) { const b = Math.sin(pi * ((tc - tTakeMoveStart) / 0.24)) ** 2; h.pos[1] -= 0.0045 * tFig.scale * b; out.spine.pitch += 0.009 * b; }
        if (tc >= tTakeStart && tc <= tTaken) { const u = clamp((tc - tTakeStart) / Math.max(1e-6, tTaken - tTakeStart)); h.hold = minJerk(clamp(u / 0.06)); h.swivel = clamp(lerp(tM.startSwivel, tSol.swivel, minJerk(u)) + swBump * 0.6 * Math.sin(pi * u) ** 2, -0.90, 0.35); }
        else if (tc > tTakeMoveStart && tc <= (lay ? tTouch : tTakeMoveStart + tCarryDur)) { const u = clamp((tc - tTakeMoveStart) / Math.max(1e-6, tCarryDur)); h.swivel = clamp(lerp(tSol.swivel, lay ? tLayKey.swivel : (tCarry ? tCarry.swivel : tSol.swivel), minJerk(u)) + swBump * Math.sin(pi * u) ** 2, -0.90, 0.35); }
        else if (lay && tc >= tLayClearEnd && tc <= tLayClearEnd + tLayRetDur) { const u = clamp((tc - tLayClearEnd) / Math.max(1e-6, tLayRetDur)); h.hold = 1 - minJerk(clamp((u - 0.90) / 0.10)); h.swivel = clamp(lerp(layExit.swivel, tM.awaySwivel, minJerk(u)) + swBump * 0.7 * Math.sin(pi * u) ** 2, -0.90, 0.35); h.roll = lerp(0, tM.awayRoll, minJerk(u)); }
        else if (lay && tc > tLayClearEnd + tLayRetDur) { h.hold = 0; h.quat = null; h.swivel = tM.awaySwivel; h.roll = tM.awayRoll; }
      } else {
        if (tc > tClear && tc < tClear + 0.26) { const b = Math.sin(pi * ((tc - tClear) / 0.26)) ** 2; out.chestLift += 0.0022 * gFig.scale * b; out.spine.pitch -= 0.007 * b; }
        if (tc >= start && tc <= tOfferEnd) { const u = clamp((tc - start) / Math.max(1e-6, gOfferDur)); h.swivel = lerp(gM.startSwivel, gSol.swivel, minJerk(u)); }
        else if (tc > gPullEnd) { const u = clamp((tc - gPullEnd) / Math.max(1e-6, gRetDur)); h.hold = 1 - minJerk(clamp((u - 0.90) / 0.10)); h.swivel = clamp(lerp(gSol.swivel, gM.awaySwivel, minJerk(u)) + swBump * 0.5 * Math.sin(pi * u) ** 2, -0.90, 0.35); h.roll = lerp(0, gM.awayRoll, minJerk(u)); if (u >= 0.999) { h.hold = 0; h.quat = null; h.swivel = gM.awaySwivel; h.roll = gM.awayRoll; } }
      }
      return out;
    }
    const evalLayDrop = (tc, pOut, qOut) => layInfo.evalAtAngle(layInfo.tilt * (dropDur > 0 ? 1 - minJerk(clamp((tc - tDropStart - dropWait) / dropDur)) : 0), pOut, qOut);
    function evalPropRaw(t, posOut, quatOut) {
      const tc = clamp(t, 0, duration);
      if (lay && tc >= tDropStart) { evalLayDrop(tc, posOut, quatOut); return posOut; }
      if (tc < tLet) { const h = writeRawPose('giver', tc, gProbe).hands[gHand]; quatOut.set(h.quat[0], h.quat[1], h.quat[2], h.quat[3]).multiply(gHold.toProp); posOut.copy(gGripLocal).applyQuaternion(quatOut).negate(); posOut.x += h.pos[0]; posOut.y += h.pos[1]; posOut.z += h.pos[2]; return posOut; }
      const h = writeRawPose('taker', tc, tProbe).hands[tHand], blend = seamHasDiff ? settled(tc) : 1;
      quatOut.set(h.quat[0], h.quat[1], h.quat[2], h.quat[3]).multiply(_qC.copy(seamRelQuat).slerp(tHold.toProp, blend));
      posOut.copy(tGripLocal).applyQuaternion(quatOut).negate(); posOut.x += h.pos[0] + seamPosOff.x * (1 - blend); posOut.y += h.pos[1] + seamPosOff.y * (1 - blend); posOut.z += h.pos[2] + seamPosOff.z * (1 - blend); return posOut;
    }
    function pose(who, t, out = createPoseBuffer()) {
      if (who !== 'giver' && who !== 'taker') throw new RangeError(`planHandover.pose: expected "giver" or "taker", got "${who}"`);
      const tc = clamp(t, 0, duration), isG = who === 'giver'; writeRawPose(who, tc, out);
      const wMeet = isG ? minJerkWindow(tc, Math.max(0, start - 0.35), start + 0.25, gMutA, gMutB) : minJerkWindow(tc, Math.max(0, tTakeStart - 0.30), tTakeStart + 0.25, tMutA, tMutB);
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
      else if (tc < tLet) gHold.attach(solvedQuat(gFig, gHand, propBufQuat).multiply(gHold.toProp));
      else {
        const blend = seamHasDiff ? settled(tc) : 1;
        tHold.attach(solvedQuat(tFig, tHand, propBufQuat).multiply(_qC.copy(seamRelQuat).slerp(tHold.toProp, blend)));
        if (seamHasDiff && blend < 1) { prop.position.addScaledVector(seamPosOff, 1 - blend); prop.updateMatrix(); prop.updateWorldMatrix(true, true); }
      }
      return applyOut;
    }
    return { duration, events: Object.freeze({ taken: tTaken, let: tLet, clear: tClear, laid: tLaid, free: tFree }), pose, propAt, apply, takenGRes, takenTRes, tDropStart, tTouch };
  }
  tryPoses(gFig, () => tryPoses(tFig, () => {
    const gp = gFig.pose, tp = tFig.pose, pp = prop.position.clone(), pq = prop.quaternion.clone();
    for (const [pace, detour, swBump] of [[1.0, 0, 0], [1.0, 0.75, 0], [1.0, -0.75, 0], [1.0, 0, 0.35], [1.0, 0, -0.35], [1.0, 0.6, 0.38], [1.0, -0.6, -0.32], [1.25, 0, 0], [1.25, 0.75, 0], [1.25, -0.75, 0], [1.25, 0, -0.45], [1.25, 0, 0.42], [1.25, 0.6, 0.48], [1.25, -0.6, -0.32], [1.55, 0, 0], [1.55, 0, -0.48], [1.55, 0.75, 0], [1.55, -0.75, -0.35], [1.85, 0, 0], [1.85, 0, -0.48], [1.85, 0.75, 0.55], [2.15, 0.5, 0.55]]) {
      const cand = buildAtPace(pace, detour, swBump);
      const frames = Math.ceil(cand.duration * 60), half = Math.ceil(cand.duration * 30), at60 = (f) => { cand.apply(f / 60); }, at30 = (f) => { cand.apply(f / 30); }, figs = [gFig, tFig];
      const ok = auditMotionEnvelope(figs, at60, 0, frames, { fps: 60 }).ok && auditMotionEnvelope(figs, at30, 0, half, { fps: 30 }).ok && auditArmPosture(gFig, at30, 0, half, { hands: [gHand], fps: 30 }).ok
        && auditArmPosture(tFig, at30, 0, half, { hands: [tHand], fps: 30 }).ok && !auditHandFlips(figs, at60, 0, frames, { fps: 60 }).violations.some((v) => v.code !== 'NOTHING_CHECKED') && auditHandover({ duration: cand.duration, events: cand.events, apply: cand.apply, _meta: metaOf(cand) }, { fps: 30 }).ok;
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

/** Audits every frame of a handover plan (or external controller via `observe`). */
export function auditHandover(plan, { fps = 60, observe = null } = {}) {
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
  for (let f = 0; f <= totalFrames; f++) {
    const t = applyFrame(f); prop.updateWorldMatrix(true, true);
    const pp = prop.position.clone(), pq = prop.quaternion.clone();
    const gd = gFig.state.hands[gHand].grasp.distanceTo(gripStageOf(gSpec, stage, _vA)), td = tFig.state.hands[tHand].grasp.distanceTo(gripStageOf(tSpec, stage, _vB));
    const ga = posedAperture(gFig, gHand), ta = posedAperture(tFig, tHand);
    pPos.push(pp); pQuat.push(pq); gDist.push(gd); tDist.push(td); gAp.push(ga); tAp.push(ta); tTimes.push(t);
    if (!finiteVec(pp) || !finiteQuat(pq) || !Number.isFinite(gd) || !Number.isFinite(td) || !Number.isFinite(ga) || !Number.isFinite(ta)) { if (!nonFinite) { push('PROP_FLOATS', prop.name || 'prop', f, `non-finite prop or hand state at frame ${f}`, NaN, L.maxGraspGap); nonFinite = true; } continue; }
    if (gd <= L.maxGraspGap && td <= L.maxGraspGap) { sharedFrames++; if (firstShared < 0) firstShared = f; lastShared = f; }
  }
  if (layPos && tLaid == null && finiteVec(pPos[totalFrames]) && pPos[totalFrames].distanceTo(layPos) <= L.maxLayError && (!layQuat || pQuat[totalFrames].angleTo(layQuat) <= L.maxLayTiltError)) {
    let fArr = totalFrames; while (fArr > 0 && finiteVec(pPos[fArr - 1]) && pPos[fArr - 1].distanceTo(layPos) <= L.maxLayError && (!layQuat || pQuat[fArr - 1].angleTo(layQuat) <= L.maxLayTiltError)) fArr--;
    tLaid = tTimes[fArr]; if (tDropStart == null) tDropStart = Math.max(0, tLaid - L.layDropDur);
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
  for (const [who, fig, hand] of [['giver', gFig, gHand], ['taker', tFig, tHand]]) {
    const res = auditArmPosture(fig, (f) => { applyFrame(f); }, 0, totalFrames, { hands: [hand], fps });
    for (const v of res.violations) violations.push({ ...v, who }); for (const w of res.warnings) warnings.push({ ...w, who });
  }
  return withChecked({ ok: violations.length === 0, violations, warnings, metrics: Object.freeze({ sharedSec, maxSharedMove, giverApGain, takerLayApGain, maxAccel }) }, { frames: totalFrames + 1, sharedFrames, hands: 2 }, { name: 'auditHandover' });
}
