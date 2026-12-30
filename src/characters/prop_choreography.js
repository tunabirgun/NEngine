/**
 * NEngine Prop Choreography — Hands, Head & Objects on One Seek-Safe Score
 *
 * The smoking and stick controllers share this layer. A score is written once: each hand moves
 * from key to key on minimum-jerk strokes, body channels ease between values, and every prop is
 * told who carries it from when to when. The finished plan is then sampled at any time in any
 * order, writes into its own pose buffer and allocates nothing per frame.
 *
 * Keys are hand targets in the stage or in the moving frame of the head, so an article stays at
 * the lips while the head tilts. While a prop is in a hand its orientation follows the hand
 * rigidly through `createGripBinding`; the hand target of a pick-up or a set-down is computed
 * from the prop's resting place, so the two agree at the moment of contact.
 *
 * The figure has no modelled lips. `MOUTH` is the point where the skull ellipsoid meets the lower
 * lip used by the drinking controllers, on the midline.
 */

import * as T from '../core/three.js';
import { clamp, lerp, DEG } from '../core/math.js';
import { minJerk } from '../kinematics/springs.js';
import { distributeSpine, planReachDuration } from '../kinematics/index.js';
import { RIG, resolveHandShape } from './figures.js';
import { createPoseBuffer } from './pose_schema.js';
import { clothSwingForFigure, copyGarmentLag } from './cloth_swing.js';
import { createHandShapeBuffer } from './hand_model.js';
import { createReachGrasp, planHandTransition } from './hand_motion.js';
import { fitCylinderGrasp, fitGrasp, fitPinchGrasp, fitScissorGrasp, fitSphereGrasp, fitTripodGrasp, graspCylinder, graspGap, graspSlab } from './hand_grasp.js';
import { createHandFrame, createHandJoints, fingerJoint, HAND_FORM, handShapeFromJoints, palmDistanceTo, readHandShape, solveHandFrame } from './hand_model.js';
import { createGripBinding, setStageTransform } from './motions.js';
import { anchorsOf } from '../library/anchors.js';
import { ARM_POSTURE_LIMITS, readArmPosture } from './arm_posture.js';
import { armDepth, bodyOutlineOf } from './body_outline.js';
import {
  computeFigureSignature,
  computeGarmentSignature,
  getGlobalSolveCache,
  hashSolveInput,
} from '../runtime/solve_cache.js';

const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const Q = () => new T.Quaternion();

/** Lips in the head frame, metres at `RIG.height`: on the skull surface, 55 mm below its centre. */
export const MOUTH = Object.freeze([0, -0.055, 0.1006]);
/** Half axes of the skull ellipsoid in the head frame, metres at `RIG.height`. */
export const SKULL = Object.freeze([0.1, RIG.headR, 0.11]);

/**
 * Stroke that starts and ends with zero speed, acceleration and jerk, so strokes join without a
 * step in any of them (a minimum-jerk stroke steps in jerk at both ends). `early` above 0 moves
 * the peak speed before the middle: 0.9 puts it at 34% of the time, as in reaching for a glass.
 */
export function smoothStroke(u, early = 0) {
  const x = clamp(u), v = (x * (1 + early)) / (1 + early * x), v4 = v * v * v * v;
  return v4 * (35 + v * (-84 + v * (70 - 20 * v)));
}

// ── Frames of a pose, without applying it ────────────────────────────────────

const _e = new T.Euler(0, 0, 0, 'YXZ'), _qa = Q(), _qb = Q(), _va = V(), _vb = V();
const _spine = {
  lumbar: { pitch: 0, yaw: 0, roll: 0, phaseOffset: 0 }, thoracic: { pitch: 0, yaw: 0, roll: 0, phaseOffset: 0 },
  cervical: { pitch: 0, yaw: 0, roll: 0, phaseOffset: 0 }, lumbarYawClamped: false,
};
const LEGACY_SPINE = Object.freeze({ gazeStabilize: 0, pitchWeights: Object.freeze([0.42, 0.58, 0]), yawWeights: Object.freeze([0.14, 0.86, 0]), rollWeights: Object.freeze([0.35, 0.65, 0]), cervicalCoupling: 0 });

export const createBodyFrames = () => ({ head: V(), headQ: Q(), thorax: V(), thoraxQ: Q(), mouth: V() });

/** Stage frames of thorax and head for a pose, matching `applyPose`. Allocates nothing. */
export function evalBodyFrames(figure, pose, out) {
  const s = figure.dims.scale, h = pose.hips, hd = pose.head;
  const d = pose.spineDistribution || distributeSpine(pose.spine.pitch || 0, pose.spine.yaw || 0, pose.spine.roll || 0, LEGACY_SPINE, _spine);
  const turn = (q, pitch, yaw, roll) => q.multiply(_qb.setFromEuler(_e.set(pitch || 0, yaw || 0, roll || 0, 'YXZ')));
  const q = _qa.setFromEuler(_e.set(0, pose.root.yaw || 0, 0, 'YXZ')), p = _va.set(h.dx || 0, h.dy || 0, h.dz || 0).applyQuaternion(q);
  p.x += pose.root.x; p.y += pose.root.y || 0; p.z += pose.root.z;
  turn(q, h.pitch, h.yaw, h.roll);
  turn(q, d.lumbar.pitch, d.lumbar.yaw, d.lumbar.roll);
  p.add(_vb.set(0, RIG.lumbarY * s + (pose.chestLift || 0), 0).applyQuaternion(q));
  turn(q, d.thoracic.pitch, d.thoracic.yaw, d.thoracic.roll);
  out.thorax.copy(p); out.thoraxQ.copy(q);
  p.add(_vb.set(0, RIG.cervicalY * s, 0.004 * s).applyQuaternion(q));
  turn(q, (d.cervical.pitch || 0) + 0.35 * (hd.pitch || 0), (d.cervical.yaw || 0) + 0.35 * (hd.yaw || 0), (d.cervical.roll || 0) + 0.35 * (hd.roll || 0));
  p.add(_vb.set(0, RIG.headFromCervicalY * s, 0.004 * s).applyQuaternion(q));
  turn(q, 0.65 * (hd.pitch || 0), 0.65 * (hd.yaw || 0), 0.65 * (hd.roll || 0));
  out.head.copy(p); out.headQ.copy(q);
  out.mouth.set(MOUTH[0] * s, MOUTH[1] * s, MOUTH[2] * s).applyQuaternion(q).add(p);
  return out;
}

/** Signed distance in metres from a stage point to the skull; negative inside. */
export function skullClearance(figure, frames, point) {
  const s = figure.dims.scale, p = _va.copy(point).sub(frames.head).applyQuaternion(_qa.copy(frames.headQ).invert()).divideScalar(s);
  const k0 = Math.hypot(p.x / SKULL[0], p.y / SKULL[1], p.z / SKULL[2]), k1 = Math.hypot(p.x / SKULL[0] ** 2, p.y / SKULL[1] ** 2, p.z / SKULL[2] ** 2);
  return k1 < 1e-9 ? -SKULL[0] * s : ((k0 * (k0 - 1)) / k1) * s;
}

// ── Holding ──────────────────────────────────────────────────────────────────

const unit = (v) => { const n = Math.hypot(v[0], v[1], v[2]); return [v[0] / n, v[1] / n, v[2] / n]; };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const reject = (v, n) => { const k = v[0] * n[0] + v[1] * n[1] + v[2] * n[2]; return unit([v[0] - k * n[0], v[1] - k * n[1], v[2] - k * n[2]]); };
const basisQuat = (y, z) => { const x = cross(y, z); return Q().setFromRotationMatrix(new T.Matrix4().makeBasis(V(...x), V(...y), V(...z))); };

const SCISSOR = ['cigar_hold'], PINCHES = ['pinch', 'chuck'];

// A smoker's free fingers lie almost straight beside the article. Curled under it, as in the plain
// scissor grasp, they would press into the chin.
function openScissor(fit) {
  const j = Array.from(fit.shape.joints), set = (f, mcp, pip, dip) => { j[fingerJoint(f)] = mcp * DEG; j[fingerJoint(f, 2)] = pip * DEG; j[fingerJoint(f, 3)] = dip * DEG; };
  set(2, 22, 30, 18);
  set(3, 24, 30, 16);
  [-4, -6, 8, 14].forEach((v, i) => { j[i] = v * DEG; });
  return handShapeFromJoints(j, fit.shape.contact);
}

/**
 * Pipe-bowl holds in the grip frame: bowl axis `up`, bowl centre `across` and `along` the palm, and
 * the way the stem leaves, `stem` degrees about the axis from straight back over the wrist. Found
 * by searching for a relaxed wrist with every digit on the bowl and the stem clear of them.
 *   cradle   at the lips and at rest: the bowl sits in the fingers, the stem runs back over the web
 *   present  the stem runs out past the fingertips, to gesture with
 */
export const BOWL_HOLDS = Object.freeze({
  cradle: Object.freeze({ up: Object.freeze([0.6, -0.6, 1]), across: 0, along: 0.092, stem: -40 }),
  present: Object.freeze({ up: Object.freeze([1, 0.4, 0.4]), across: 0, along: 0.078, stem: 180 }),
});

const _palmPt = new Float64Array(3), _palmOut = new Float64Array(1);

function fitBowl(radius, half, scale, { up, across, along, stem }, figure) {
  const form = figure?.hands?.[0]?.form || HAND_FORM;
  const axis = unit(up), r = radius / scale, h = half / scale, joints = createHandJoints();
  joints[20] = 16 * DEG;
  const gap = (y) => {
    let g = Infinity;
    for (let u = -1; u <= 1.001; u += 0.5) {
      _palmPt[0] = across + axis[0] * u * h; _palmPt[1] = y + axis[1] * u * h; _palmPt[2] = along + axis[2] * u * h;
      palmDistanceTo(form, joints, _palmPt, 0, _palmOut);
      g = Math.min(g, _palmOut[0]);
    }
    return g - r;
  };
  let lo = -0.2, hi = 0;
  for (let i = 0; i < 40; i++) { const y = (lo + hi) / 2; if (gap(y) > 0.0003) lo = y; else hi = y; }
  const fit = fitGrasp(graspCylinder({ center: [across, lo, along], axis, radius: r, half: h }), { figure, arch: 16, thumbSeed: [14, 34, 8, 18], curl: 20 });
  const away = V(...axis), back = V(0, 0, -1).addScaledVector(away, axis[2]).normalize().applyAxisAngle(away, stem * DEG);
  return { ...fit, kind: 'bowl', axis, toPalm: [-back.x, -back.y, -back.z], stem: [back.x, back.y, back.z] };
}

function fitFor(frame, figure, opts) {
  if (opts.fitter) return opts.fitter(frame, figure);
  const scale = figure.scale;
  const pose = opts.grasp ?? frame.handPose, radius = opts.radius ?? frame.radius;
  if (frame.graspType != null || frame.gripShape || frame.task || opts.graspType != null) {
    const fit = fitGrasp(frame, { figure, radius, graspType: opts.graspType ?? frame.graspType });
    return { ...fit, kind: fit.object.kind, axis: fit.grip.along, toPalm: fit.grip.palm };
  }
  if (!opts.rod && SCISSOR.includes(pose)) { const fit = fitScissorGrasp({ radius, figure, lean: opts.lean ?? 21 }); return { ...fit, shape: openScissor(fit), kind: 'scissor' }; }
  if (pose === 'pipe_hold') return fitBowl(radius, frame.length / 2, scale, typeof opts.bowl === 'object' && opts.bowl ? opts.bowl : BOWL_HOLDS[opts.bowl ?? 'cradle'], figure);
  if (pose === 'tripod') return { ...fitTripodGrasp({ radius, figure }), kind: 'tripod' };
  if (pose === 'book_hold') {
    const fit = fitGrasp(frame.handPose === pose ? frame : { ...frame, handPose: pose }, { figure });
    return { ...fit, kind: 'book', axis: fit.grip.along, toPalm: fit.grip.palm };
  }
  if (PINCHES.includes(pose)) return { ...fitPinchGrasp({ thickness: radius * 2, style: pose === 'pinch' ? 'precision' : 'chuck', figure, offset: opts.offset ?? 0 }), kind: 'pinch' };
  if (opts.rod) {
    // A rod picked up across the fingertips: its axis runs along the width of the pads.
    const fit = fitPinchGrasp({ thickness: radius * 2, style: 'precision', figure }), k = opts.rod < 0 ? -1 : 1;
    return { ...fit, kind: 'rod', axis: fit.object.across.map((v) => v * k), toPalm: fit.object.axis.map((v) => -v) };
  }
  if (opts.slab) {
    // A flat case upright in the fist, broad face to the palm, thumb free on top.
    const [height, width, thickness] = opts.slab.map((v) => v / scale);
    const object = graspSlab({ center: [0, -0.0215 - thickness / 2, 0.077], normal: [0, 1, 0], axis: [1, 0, 0], size: [height, width, thickness] });
    return { ...fitGrasp(object, { figure, thumb: 'rest', thumbSeed: opts.thumb ?? [6, 24, 14, 22], curl: 30 }), kind: 'slab', axis: [1, 0, 0], toPalm: [0, 1, 0] };
  }
  if (opts.sphere) return { ...fitSphereGrasp({ radius, figure }), kind: 'cylinder', axis: [Math.cos(12 * DEG), 0, Math.sin(12 * DEG)] };
  const section = { radius, figure, scale: scale * (figure.dims.handScale ?? 1), tilt: opts.tilt ?? 10, ...opts.fit };
  let fit = fitCylinderGrasp(section);
  // Some thin tool shafts sit inside the web of the thumb. Re-seat just
  // the thumb, keeping the planned wrist, support point and shaft tilt.
  if (fit.gaps[0] > 0.002 && section.thumb !== 'rest' && !section.thumbSeed) {
    const opposed = fitCylinderGrasp({ ...section, thumbSeed: [0, 10, 0, 22] });
    if (opposed.gaps[0] >= 0 && opposed.gaps[0] < fit.gaps[0]) fit = opposed;
  }
  return { ...fit, kind: 'cylinder' };
}

/**
 * Closes one hand onto a grip frame of `prop` and fixes how the prop sits in it. `spin` turns the
 * hand about the gripped section, in radians. The result carries the finger shape, the rotation
 * from hand to prop and the binding that seats the prop in the solved hand. `alongGrip` shifts
 * the contact in metres along the grip's local axis without moving the shared anchor.
 */
export function createHold(figure, hand, prop, grip = 0, opts = {}) {
  const grips = anchorsOf(prop)?.grips;
  const anchor = typeof grip === 'number' ? grips?.[grip] : grips?.find((g) => g.name === grip);
  if (!anchor) throw new RangeError(`createHold: ${prop.name} has no grip "${grip}"`);
  const frame = opts.alongGrip ? { ...anchor, origin: anchor.origin.map((v, i) => v + opts.alongGrip * anchor.y[i]) } : anchor;
  const fit = fitFor(frame, figure, opts), axis = fit.axis || fit.object.axis || [1, 0, 0], mirror = hand ? -1 : 1, flip = opts.flip ? -1 : 1;
  const toPalm = fit.toPalm ?? (fit.kind === 'pinch' ? fit.object.normal : fit.kind === 'cylinder' ? [0, 1, 0] : [0, 0, -1]);
  const m = (v, s = 1) => [v[0] * mirror * s, v[1] * s, v[2] * s], ay = unit(m(axis, flip)), az = reject(m(toPalm), ay);
  const node = Q();
  for (let o = frame.node; o !== prop; o = o.parent) node.premultiply(o.quaternion);
  const inProp = node.multiply(basisQuat(frame.y, frame.z)), inHand = basisQuat(ay, az);
  const at = V(...frame.origin);
  for (let o = frame.node; o !== prop; o = o.parent) at.applyQuaternion(o.quaternion).add(o.position);
  const hold = {
    prop, hand, frame, fit, shape: fit.shape, object: fit.object, kind: fit.kind, at,
    /** Rotation from hand to prop for a hand turned by `spin` about the section. */
    relative(spin) { return inHand.clone().multiply(Q().setFromAxisAngle(V(0, 1, 0), spin)).multiply(inProp.clone().invert()); },
    toProp: null, toHand: null, spin: 0,
    setSpin(spin) { hold.spin = spin; hold.toProp = hold.relative(spin); hold.toHand = hold.toProp.clone().invert(); return hold; },
    attach: null,
  };
  hold.setSpin(opts.spin ?? 0);
  const stage = figure.root.parent;
  if (prop.parent && stage) {
    if (prop.parent === stage) hold.attach = createGripBinding(figure, hand, prop, frame);
    else {
      const local = V(), pos = V(), chain = [], [ox, oy, oz] = frame.origin;
      for (let node = frame.node; node !== prop; node = node.parent) chain.push(node);
      hold.attach = (orientation) => {
        local.set(ox, oy, oz);
        for (let i = 0; i < chain.length; i++) {
          const node = chain[i];
          if (node.matrixAutoUpdate) node.updateMatrix();
          local.applyMatrix4(node.matrix);
        }
        local.multiply(prop.scale).applyQuaternion(orientation);
        pos.copy(figure.state.hands[hand].grasp).sub(local);
        setStageTransform(prop, stage, pos, orientation);
        return prop;
      };
    }
  }
  return hold;
}

/** Digit gaps to a stem of `radius` that leaves the gripped section along `direction` in hand space. */
export function stemGap(shape, object, direction, radius, scale) {
  const frame = solveHandFrame(readHandShape(resolveHandShape(shape), createHandJoints(), [0, 0, 0]), createHandFrame());
  const c = object.center, d = unit(direction), half = 0.05, rod = graspCylinder({ center: [c[0] + d[0] * half, c[1] + d[1] * half, c[2] + d[2] * half], axis: d, radius: radius / scale, half });
  let gap = Infinity;
  for (let k = 0; k < 5; k++) gap = Math.min(gap, graspGap(frame, k, rod));
  return gap * scale;
}

// ── Keys ─────────────────────────────────────────────────────────────────────

const key = (ref, pos, quat, extra) => Object.freeze({
  ref, pos: Object.freeze([pos.x, pos.y, pos.z]), quat: quat ? Object.freeze([quat.x, quat.y, quat.z, quat.w]) : null,
  hold: quat ? 1 : 0, swivel: -0.3, carry: 0, spread: 0, roll: 0, floor: null, ...extra,
});

/** Key at the hand's place in the base pose. */
export function baseKey(base, hand) {
  const h = base.hands[hand];
  return Object.freeze({
    ref: 'stage', pos: Object.freeze([h.pos[0], h.pos[1], h.pos[2]]), quat: h.quat ? Object.freeze([...h.quat]) : null,
    hold: h.quat ? h.hold ?? 1 : 0, swivel: h.swivel ?? 0, carry: h.elbowCarry ?? 0, spread: h.elbowSpread ?? 0, roll: h.roll ?? 0, floor: h.floor ?? null, shape: resolveHandShape(h.shape),
  });
}

/** Hand orientation from the directions of the fingers and of the palm, in stage space. */
export function handQuat(fingers, palm, out = Q()) {
  const z = unit(fingers), y = reject([-palm[0], -palm[1], -palm[2]], z), x = cross(y, z);
  return out.setFromRotationMatrix(new T.Matrix4().makeBasis(V(...x), V(...y), V(...z)));
}

/** Stage point and directions from root-local ones, with +X pointing outward on the hand's side. */
export function rootSpace(base, hand) {
  const side = hand ? 1 : -1, c = Math.cos(base.root.yaw), s = Math.sin(base.root.yaw), r = base.root;
  const turn = (x, y, z) => [x * side * c + z * s, y, -x * side * s + z * c];
  return {
    point(x, y, z) { const v = turn(x, y, z); return V(r.x + v[0], (r.y || 0) + v[1], r.z + v[2]); },
    dir: (x, y, z) => turn(x, y, z),
  };
}

/** Key for a free hand or for a prop carried in it: grip point, finger and palm directions. */
export const poseKey = (point, fingers, palm, extra = {}) => key('stage', point, handQuat(fingers, palm), extra);

/** Key that puts a held prop at a stage position and orientation. */
export function placeKey(hold, position, quaternion, extra = {}) {
  const p = hold.at.clone().multiply(hold.prop.scale).applyQuaternion(quaternion).add(position);
  return key('stage', p, quaternion.clone().multiply(hold.toHand), { shape: hold.shape, ...extra });
}

/**
 * Key in the head frame that brings the prop's mouthpiece to the lips. `pitch` lowers the far end,
 * `yaw` swings it to the hand's side, `gap` keeps it off the lips and `side` moves the bite point
 * sideways along the mouth.
 */
export function mouthPlacement(figure, prop, { pitch = 0, yaw = 0, roll = 0, gap = 0.0005, side = 0 } = {}) {
  const f = anchorsOf(prop)?.mouthpiece, s = figure.dims.scale;
  if (!f) throw new RangeError(`mouthPlacement: ${prop.name} has no mouthpiece`);
  // Draw axis runs from the object into the mouth, along -Z of the head.
  const want = Q().setFromEuler(new T.Euler(pitch, yaw, roll, 'YXZ')), node = Q();
  const target = basisQuat([0, 1, 0], [0, 0, -1]);
  for (let o = f.node; o !== prop; o = o.parent) node.premultiply(o.quaternion);
  const q = want.clone().multiply(target).multiply(node.multiply(basisQuat(f.y, f.z)).invert());
  const at = V(...f.origin);
  for (let o = f.node; o !== prop; o = o.parent) at.applyQuaternion(o.quaternion).add(o.position);
  const x = side * s, z = SKULL[2] * s * Math.sqrt(Math.max(0, 1 - (MOUTH[1] / SKULL[1]) ** 2 - (side / SKULL[0]) ** 2)), out = V(0, 0, 1).applyQuaternion(want);
  const p = V(x, MOUTH[1] * s, z).addScaledVector(out, gap).sub(at.applyQuaternion(q));
  return { position: p, quaternion: q };
}
export function mouthKey(hold, placement, extra = {}) {
  const p = hold.at.clone().applyQuaternion(placement.quaternion).add(placement.position);
  return key('head', p, placement.quaternion.clone().multiply(hold.toHand), { shape: hold.shape, ...extra });
}

// ── Joint comfort, used while planning ───────────────────────────────────────

const _f = V(), _u = V(), _n = V(), _m = V(), _t = V(), _hq = Q();

/**
 * Wrist and forearm angles of the solved arm in radians: `flex` (positive toward the palm), `dev`
 * (positive toward the thumb) and `twist` (0 with the thumb up at a bent elbow, negative pronated).
 */
export function armAngles(figure, hand, out = { flex: 0, dev: 0, twist: 0, elbow: 0 }) {
  const st = figure.state.hands[hand], q = _hq.copy(figure.root.quaternion).multiply(figure.arms[hand].end.quaternion), side = hand ? -1 : 1;
  _f.subVectors(st.wrist, st.elbow).normalize();
  _u.subVectors(st.elbow, st.shoulder).normalize();
  _t.copy(_f).applyQuaternion(_qa.copy(q).invert());
  out.flex = Math.atan2(_t.y, _t.z);
  out.dev = Math.atan2(-_t.x * side, _t.z);
  out.elbow = Math.acos(clamp(_u.dot(_f), -1, 1));
  _n.crossVectors(_u, _f);
  const l = _n.length();
  if (l > 1e-4) {
    _n.divideScalar(l);
    _m.crossVectors(_f, _n);
    _t.set(side, 0, 0).applyQuaternion(q);
    out.twist = Math.atan2(_t.dot(_n) * side, -_t.dot(_m));
  }
  return out;
}

/** Active range of the wrist and forearm in radians; `twist` is for the hand against the elbow. */
export const WRIST_RANGE = Object.freeze({ flex: 72 * DEG, extend: 65 * DEG, radial: 25 * DEG, ulnar: 38 * DEG, pronate: 88 * DEG, supinate: 92 * DEG });

/** Cost of a wrist posture: 1 at the edge of the range on any axis, growing with the square. */
export function wristStrain(a) {
  const R = WRIST_RANGE;
  return Math.max(0, (a.flex / (a.flex > 0 ? R.flex : R.extend)) ** 2 + (a.dev / (a.dev > 0 ? R.radial : R.ulnar)) ** 2 * 0.8) + (a.twist / (a.twist > 0 ? R.supinate : R.pronate)) ** 4;
}

const _angles = { flex: 0, dev: 0, twist: 0, elbow: 0 };
const _armPosture = {};
const _thoraxQ = Q();
const COS_TILT_LIMIT = Math.cos(30 * DEG);

const ELBOW_SWIVELS = Object.freeze([-1.15, -0.92, -0.72, -0.45, -0.2, 0.05, 0.3]);
const BODY_ELBOW_SWIVELS = Object.freeze([-1.15, -0.92, -0.72, -0.45, -0.2, 0.05, 0.3, 0.55, 0.8, 1.05]);

/** Runs a search that poses the figure many times, without draping its cloth for each pose. */
export function tryPoses(figure, work, cacheOpts = null) {
  if (cacheOpts?.solver) {
    const cache = getGlobalSolveCache();
    if (cache.isEnabled()) {
      const figureSig = cacheOpts.figureSig ?? computeFigureSignature(figure, { seatRefHip: cacheOpts.seatRefHip ?? null });
      const garmentSig = cacheOpts.garmentSig ?? (cacheOpts.useGarment ? computeGarmentSignature(figure) : 'none');
      const inputHash = cacheOpts.inputHash ?? hashSolveInput(cacheOpts.input ?? null);
      const parts = { solver: cacheOpts.solver, figureSig, garmentSig, inputHash };
      const hit = cache.get(parts);
      if (hit !== undefined) return hit;
      const value = figure.garments?.rest ? figure.garments.rest(work) : work();
      cache.set(parts, value);
      return value;
    }
  }
  return figure.garments?.rest ? figure.garments.rest(work) : work();
}

function spinPoseInput(p) {
  return {
    root: [p.root.x, p.root.y || 0, p.root.z, p.root.yaw || 0],
    hips: [p.hips.dx || 0, p.hips.dy || 0, p.hips.dz || 0, p.hips.pitch || 0, p.hips.yaw || 0, p.hips.roll || 0],
    spine: [p.spine.pitch || 0, p.spine.yaw || 0, p.spine.roll || 0],
    head: [p.head.pitch || 0, p.head.yaw || 0, p.head.roll || 0],
    chestLift: p.chestLift || 0,
    shoulderBreath: p.shoulderBreath || 0,
    spineDistribution: p.spineDistribution || null,
    garmentLag: p.garmentLag || null,
    feet: p.feet.map((f) => [f.pos, f.yaw || 0, f.pitch || 0, f.toeBend || 0, Boolean(f.planted), f.anklePos || null, f.knee || null, f.quat || null]),
    hands: p.hands.map((h) => [h.pos, h.quat || null, h.hold ?? 0, h.swivel ?? 0, h.elbowCarry ?? 0, h.elbowSpread ?? 0, h.roll ?? 0, h.floor ?? null, h.softZone ?? null]),
  };
}

function spinKeyInput(k) {
  const shp = k.shape ? resolveHandShape(k.shape) : null;
  return {
    ref: k.ref,
    pos: k.pos,
    quat: k.quat || null,
    hold: k.hold ?? 0,
    swivel: k.swivel ?? 0,
    carry: k.carry ?? 0,
    spread: k.spread ?? 0,
    roll: k.roll ?? 0,
    floor: k.floor ?? null,
    pitch: k.pitch ?? null,
    shape: shp ? {
      grasp: shp.grasp || null,
      contact: shp.contact || null,
      wristPitch: shp.wristPitch || 0,
      wristYaw: shp.wristYaw || 0,
      curl: shp.curl || 0,
      cup: shp.cup || 0,
      joints: shp.joints || null,
    } : null,
  };
}

/**
 * Finds the turn of the hand about its grip, and the elbow swivel, that suit one or more keys
 * best. `make(spin)` returns the keys for a spin. The figure is posed while searching and put
 * back afterwards, so this belongs to planning, never to a frame. `elbow` asks for a bend in radians.
 *
 * Pass `body: true` (or a `createBodyOutline()` instance) to weigh upper arm (from 0.6), forearm
 * and wrist penetration in the figure's own outline (`100` per metre and key), extend the elbow
 * swivel search past `0.3` (`0.55, 0.8, 1.05`), and refuse `ELBOW_LEVEL` and `ELBOW_BEHIND` via
 * `readArmPosture()`. Pass `bodies` (array of poses per key or `(index, key) => pose`) so each key
 * is checked against its live trunk and leg posture. Without `body` or `bodies`, every result stays
 * identical to the bit.
 */
export function comfortSpin(figure, base, hand, make, options = {}) {
  const { spins, swivels = null, elbow = null, prefer = null, solved = null, body = false, bodies = null } = options;
  const useBody = Boolean(body), useBodies = Boolean(bodies);
  const cache = !solved ? getGlobalSolveCache() : null;
  if (cache && cache.isEnabled()) {
    const activeSwivels = swivels ?? (useBody ? BODY_ELBOW_SWIVELS : ELBOW_SWIVELS);
    const keysBySpin = spins.map((spin) => make(spin));
    const nSpins = spins.length, nSw = activeSwivels.length, nKeys = keysBySpin[0]?.length ?? 0;
    const preferCosts = prefer ? new Float64Array(nSpins * nSw) : null;
    if (preferCosts) {
      for (let si = 0; si < nSpins; si++) for (let wi = 0; wi < nSw; wi++) preferCosts[si * nSw + wi] = prefer(spins[si], activeSwivels[wi]);
    }
    const bodyPoses = useBodies
      ? Array.from({ length: nKeys }, (_, ki) => (typeof bodies === 'function' ? bodies(ki, keysBySpin[0][ki]) : bodies[ki]) ?? base)
      : null;
    const figureSig = computeFigureSignature(figure, useBody ? { seatRefHip: true } : {});
    const garmentSig = useBody ? computeGarmentSignature(figure) : 'none';
    const inputHash = hashSolveInput({
      hand,
      spins,
      activeSwivels,
      elbow,
      bodyWeight: useBody ? (typeof body === 'number' ? body : 100) : 0,
      base: spinPoseInput(base),
      bodies: bodyPoses ? bodyPoses.map(spinPoseInput) : null,
      keysBySpin: keysBySpin.map((ks) => ks.map(spinKeyInput)),
      preferCosts,
    });
    const keyParts = { solver: 'comfortSpin', figureSig, garmentSig, inputHash };
    const hit = cache.get(keyParts);
    if (hit) return { cost: hit.cost, spin: hit.spin, swivel: hit.swivel, reach: hit.reach };
    const outline = useBody
      ? (typeof body === 'object' && typeof body.depth === 'function' ? body : bodyOutlineOf(figure))
      : null;
    const res = tryPoses(figure, () => searchSpin(figure, base, hand, make, options, outline, { keysBySpin, preferCosts, bodyPoses }));
    cache.set(keyParts, { cost: res.cost, spin: res.spin, swivel: res.swivel, reach: res.reach });
    return res;
  }
  const outline = useBody
    ? (typeof body === 'object' && typeof body.depth === 'function' ? body : bodyOutlineOf(figure))
    : null;
  return tryPoses(figure, () => searchSpin(figure, base, hand, make, options, outline));
}
function scoreSpinKey(figure, hand, out, elbow) {
  const st = figure.state.hands[hand];
  let c = wristStrain(armAngles(figure, hand, _angles)) + (st.residual / 0.004) ** 2;
  c += 11 * Math.max(0, (st.elbow.y - st.shoulder.y) / figure.scale + 0.16);
  const outward = ((st.elbow.x - st.shoulder.x) * out[0] + (st.elbow.z - st.shoulder.z) * out[2]) / figure.scale;
  c += 9 * Math.max(0, 0.05 - outward) + 160 * Math.max(0, -0.01 - outward) ** 2;
  if (elbow !== null) c += 1.4 * ((_angles.elbow - elbow) / (25 * DEG)) ** 2;
  return c;
}
function searchSpin(figure, base, hand, make, { spins, swivels = null, elbow = null, prefer = null, solved = null, body = false, bodies = null } = {}, outline = null, pre = null) {
  const useBody = Boolean(body), useBodies = Boolean(bodies);
  const before = figure.pose, pose = createPoseBuffer(), frames = createBodyFrames();
  if (!useBody && !useBodies) {
    // Bit-identical original search path when neither `body` nor `bodies` is requested.
    const active = swivels ?? ELBOW_SWIVELS, out = rootSpace(base, hand).dir(1, 0, 0);
    let best = { cost: Infinity, spin: 0, swivel: 0, reach: 0 };
    copyPose(pose, base);
    for (let si = 0; si < spins.length; si++) {
      const spin = spins[si];
      const keys = pre ? pre.keysBySpin[si] : make(spin);
      for (let wi = 0; wi < active.length; wi++) {
        const swivel = active[wi];
        let cost = pre?.preferCosts ? pre.preferCosts[si * active.length + wi] : (prefer ? prefer(spin, swivel) : 0), reach = 0;
        for (const k of keys) {
          if (k.pitch !== undefined) pose.head.pitch = k.pitch;
          evalBodyFrames(figure, pose, frames); writeKey(pose.hands[hand], k, frames, 1); pose.hands[hand].swivel = swivel;
          figure.applyPose(pose);
          cost += scoreSpinKey(figure, hand, out, elbow);
          if (solved) cost += solved(figure, hand, k);
          const st = figure.state.hands[hand];
          reach = Math.max(reach, st.wrist.distanceTo(st.shoulder) / figure.dims.armReach);
        }
        if (cost < best.cost) best = { cost, spin, swivel, reach };
      }
    }
    if (before) figure.applyPose(before);
    return best;
  }

  // Body-aware search: outer-loop over key index so unpressed cloth + BVH refit runs ONCE per key.
  const activeSwivels = swivels ?? (useBody ? BODY_ELBOW_SWIVELS : ELBOW_SWIVELS), bodyWeight = typeof body === 'number' ? body : 100;
  const keysBySpin = pre ? pre.keysBySpin : spins.map((spin) => make(spin)), nSpins = spins.length, nSw = activeSwivels.length, nKeys = keysBySpin[0]?.length ?? 0;
  const costs = new Float64Array(nSpins * nSw), reaches = new Float64Array(nSpins * nSw), refused = new Uint8Array(nSpins * nSw);
  if (pre?.preferCosts) costs.set(pre.preferCosts);
  else for (let si = 0; si < nSpins; si++) for (let wi = 0; wi < nSw; wi++) costs[si * nSw + wi] = prefer ? prefer(spins[si], activeSwivels[wi]) : 0;

  let bodyRefittedOnce = false;
  for (let ki = 0; ki < nKeys; ki++) {
    copyPose(pose, useBodies ? (pre?.bodyPoses ? pre.bodyPoses[ki] : (typeof bodies === 'function' ? bodies(ki, keysBySpin[0][ki]) : bodies[ki]) ?? base) : base);
    const out = rootSpace(pose, hand).dir(1, 0, 0);
    if (useBody && (useBodies || !bodyRefittedOnce)) { figure.applyPose(pose); outline.update(null, { unpressed: true }); bodyRefittedOnce = true; }
    for (let si = 0; si < nSpins; si++) {
      const k = keysBySpin[si][ki];
      if (k.pitch !== undefined) pose.head.pitch = k.pitch;
      evalBodyFrames(figure, pose, frames);
      for (let wi = 0; wi < nSw; wi++) {
        const idx = si * nSw + wi;
        writeKey(pose.hands[hand], k, frames, 1); pose.hands[hand].swivel = activeSwivels[wi];
        figure.applyPose(pose);
        let c = scoreSpinKey(figure, hand, out, elbow);
        if (useBody) {
          c += bodyWeight * armDepth(figure, hand, { outline, includeHand: false, skipUpdate: true });
          readArmPosture(figure, hand, _armPosture);
          figure.thoracic.getWorldQuaternion(_thoraxQ);
          const tilted = 1 - 2 * (_thoraxQ.x * _thoraxQ.x + _thoraxQ.z * _thoraxQ.z) < COS_TILT_LIMIT;
          if ((!tilted && _armPosture.level > ARM_POSTURE_LIMITS.level && _armPosture.raised < ARM_POSTURE_LIMITS.raised) || _armPosture.behind > ARM_POSTURE_LIMITS.behind) refused[idx] = 1;
        }
        if (solved) c += solved(figure, hand, k);
        costs[idx] += c;
        const st = figure.state.hands[hand], rch = st.wrist.distanceTo(st.shoulder) / figure.dims.armReach;
        if (rch > reaches[idx]) reaches[idx] = rch;
      }
    }
  }
  let best = { cost: Infinity, spin: 0, swivel: 0, reach: 0 }, fallback = null;
  for (let si = 0; si < nSpins; si++) for (let wi = 0; wi < nSw; wi++) {
    const idx = si * nSw + wi, cand = { cost: costs[idx], spin: spins[si], swivel: activeSwivels[wi], reach: reaches[idx] };
    if (!refused[idx]) { if (cand.cost < best.cost) best = cand; }
    else if (!fallback || cand.cost < fallback.cost) fallback = cand;
  }
  if (before) figure.applyPose(before);
  return best.cost < Infinity || !fallback ? best : fallback;
}

/**
 * Most comfortable of several keys, with its elbow swivel and `index` written in. `prefer(i)` adds
 * a cost, as `solved(figure, hand, key)` does once the arm is solved.
 */
export function easiestKey(figure, base, hand, keys, { prefer = null, swivels, elbow = null, solved = null, body = false, bodies = null } = {}) {
  const best = comfortSpin(figure, base, hand, (i) => [keys[i]], {
    spins: keys.map((_, i) => i), prefer, elbow, solved,
    ...(swivels ? { swivels } : {}), ...(body ? { body } : {}), ...(bodies ? { bodies } : {}),
  });
  return Object.freeze({ ...keys[best.spin], swivel: best.swivel, strain: best.cost, reach: best.reach, index: best.spin });
}

/**
 * Least bend of the trunk that brings a target within a bent-arm reach. `make(leaned)` returns the
 * key for a base pose; the result is `{ key, lean }`, with `lean` the added trunk pitch in radians.
 */
export function leanToReach(figure, base, make, { most = 0.72, reach = 0.965 } = {}) {
  const leaned = copyPose(createPoseBuffer(), base);
  let found = null;
  for (let lean = 0; lean <= most + 1e-9; lean += 0.08) {
    leaned.spine.pitch = (base.spine.pitch || 0) + lean;
    leaned.hips.dz = (base.hips.dz || 0) - 0.1 * lean * figure.scale;
    found = { key: make(leaned), lean };
    if (found.key.reach < reach) break;
  }
  return found;
}

/** Fan of hand orientations reaching down and forward to a stage point: `{ key, fall }` each. */
export function reachFan(base, hand, point, shape, falls = [0.5, 0.8, 1.1]) {
  const sp = rootSpace(base, hand), out = [];
  for (const heading of [-0.9, -0.5, -0.1, 0.3]) for (const fall of falls) for (const roll of [-1.3, -0.9, -0.45, 0, 0.45]) {
    const c = Math.cos(fall), f = sp.dir(Math.sin(heading) * c, -Math.sin(fall), Math.cos(heading) * c);
    // Palm down, then rolled about the fingers toward the thumb or the little finger.
    const palm = V(0, -1, 0).applyAxisAngle(V(...f), roll * (hand ? -1 : 1));
    out.push({ key: poseKey(point, f, palm.toArray(), { shape }), fall });
  }
  return out;
}

/**
 * How a hand picks `hold.prop` up from a stage `place`, or sets it down there. The hand comes from
 * above at whatever angle suits the arm, not at the angle of the final grip; `turn` is the rotation
 * of the prop in the hand at that moment, to pass to a regrip on the way.
 */
export function pickUp(figure, base, hand, hold, place, { steep = 0.45, solved = null, falls } = {}) {
  const at = hold.at.clone().applyQuaternion(place.quaternion).add(place.position), fan = reachFan(base, hand, at, hold.shape, falls), rel = Q();
  const seats = Array.from({ length: 12 }, (_, i) => hold.relative((i * Math.PI) / 6));
  const cost = fan.map(({ key: k, fall }) => {
    rel.set(k.quat[0], k.quat[1], k.quat[2], k.quat[3]).invert().multiply(place.quaternion);
    let turn = Infinity;
    for (const seat of seats) turn = Math.min(turn, seat.angleTo(rel));
    return 0.35 * turn * turn + steep * (1 - Math.sin(fall));
  });
  const best = easiestKey(figure, base, hand, fan.map((f) => f.key), { prefer: (i) => cost[i], solved });
  return { key: best, turn: Q().set(...best.quat).invert().multiply(place.quaternion) };
}

// ── Evaluation ───────────────────────────────────────────────────────────────

/** Copies a pose into a buffer without allocating; hand shapes are shared by reference. */
export function copyPose(out, p) {
  const pool = out._pool;
  out.root.x = p.root.x; out.root.y = p.root.y || 0; out.root.z = p.root.z; out.root.yaw = p.root.yaw || 0;
  for (const k of ['dx', 'dy', 'dz', 'pitch', 'yaw', 'roll']) out.hips[k] = p.hips[k] || 0;
  for (const k of ['pitch', 'yaw', 'roll']) { out.spine[k] = p.spine[k] || 0; out.head[k] = p.head[k] || 0; }
  out.chestLift = p.chestLift || 0;
  out.shoulderBreath = p.shoulderBreath || 0;
  out.wristLocked = false;
  out.gripTargets = null;
  if (p.spineDistribution) {
    const d = pool.spineDistribution;
    for (const seg in d) { const a = d[seg], b = p.spineDistribution[seg]; a.pitch = b.pitch || 0; a.yaw = b.yaw || 0; a.roll = b.roll || 0; }
    out.spineDistribution = d;
  } else out.spineDistribution = null;
  if (p.garmentLag) {
    out.garmentLag = copyGarmentLag(pool.garmentLag, p.garmentLag);
  } else out.garmentLag = null;
  for (let i = 0; i < 2; i++) {
    const a = out.feet[i], b = p.feet[i];
    a.pos[0] = b.pos[0]; a.pos[1] = b.pos[1]; a.pos[2] = b.pos[2];
    a.yaw = b.yaw || 0; a.pitch = b.pitch || 0; a.toeBend = b.toeBend || 0;
    a.planted = Boolean(b.planted); a.rocker = b.rocker ?? (b.planted ? 2 : 0);
    if (b.anklePos) { const c = pool.anklePos[i]; c[0] = b.anklePos[0]; c[1] = b.anklePos[1]; c[2] = b.anklePos[2]; a.anklePos = c; } else a.anklePos = null;
    if (b.knee && b.knee.length >= 3) { const c = pool.footKnee[i]; c[0] = b.knee[0]; c[1] = b.knee[1]; c[2] = b.knee[2]; a.knee = c; } else if ('knee' in a) delete a.knee;
    if (b.quat && b.quat.length >= 4) { const c = pool.footQuat[i]; c[0] = b.quat[0]; c[1] = b.quat[1]; c[2] = b.quat[2]; c[3] = b.quat[3]; a.quat = c; } else if ('quat' in a) delete a.quat;
    if (b._ankleOff && b._ankleOff.length >= 6) { const c = pool.ankleOff[i]; for (let k = 0; k < 6; k++) c[k] = b._ankleOff[k]; a._ankleOff = c; } else if ('_ankleOff' in a) delete a._ankleOff;
    const h = out.hands[i], g = p.hands[i];
    h.pos[0] = g.pos[0]; h.pos[1] = g.pos[1]; h.pos[2] = g.pos[2];
    if (g.quat) { const c = pool.handQuat[i]; c[0] = g.quat[0]; c[1] = g.quat[1]; c[2] = g.quat[2]; c[3] = g.quat[3]; h.quat = c; } else h.quat = null;
    h.hold = g.hold ?? 0; h.swivel = g.swivel ?? 0; h.elbowCarry = g.elbowCarry ?? 0; h.elbowSpread = g.elbowSpread ?? 0; h.roll = g.roll ?? 0;
    h.floor = g.floor ?? null; h.softZone = g.softZone ?? null; h.shape = g.shape; h.grip = null;
  }
  return out;
}

/** Height of a unit bow at `w`: a parabola, or one that peaks at 2/3 (`skew` 1) or 1/3 (-1) of the way. */
export function bow(w, skew = 0) {
  const even = 4 * w * (1 - w);
  if (!skew) return even;
  return lerp(even, 6.75 * w * (1 - w) * (skew > 0 ? w : 1 - w), Math.abs(skew));
}

const _kp = [V(), V()], _kq = [Q(), Q()];
function resolveKey(k, frames, p, q) {
  p.set(k.pos[0], k.pos[1], k.pos[2]);
  if (k.quat) q.set(k.quat[0], k.quat[1], k.quat[2], k.quat[3]);
  if (k.ref === 'head') { p.applyQuaternion(frames.headQ).add(frames.head); if (k.quat) q.premultiply(frames.headQ); }
  else if (k.ref === 'thorax') { p.applyQuaternion(frames.thoraxQ).add(frames.thorax); if (k.quat) q.premultiply(frames.thoraxQ); }
}
const setQuat = (h, i, pool, q) => { const c = pool ? pool.handQuat[i] : h._q || (h._q = [0, 0, 0, 1]); c[0] = q.x; c[1] = q.y; c[2] = q.z; c[3] = q.w; h.quat = c; };

/** Writes a key into one hand of a pose. */
export function writeKey(h, k, frames) {
  resolveKey(k, frames, _kp[0], _kq[0]);
  h.pos[0] = _kp[0].x; h.pos[1] = _kp[0].y; h.pos[2] = _kp[0].z;
  if (k.quat) setQuat(h, 0, null, _kq[0]); else h.quat = null;
  h.hold = k.hold; h.swivel = k.swivel; h.elbowCarry = k.carry; h.elbowSpread = k.spread ?? 0; h.roll = k.roll; h.floor = k.floor;
  if (k.shape) h.shape = k.shape;
}

const CHANNELS = Object.freeze({
  'head.pitch': ['head', 'pitch'], 'head.yaw': ['head', 'yaw'], 'head.roll': ['head', 'roll'],
  'spine.pitch': ['spine', 'pitch'], 'spine.yaw': ['spine', 'yaw'], 'spine.roll': ['spine', 'roll'],
  'hips.dx': ['hips', 'dx'], 'hips.dy': ['hips', 'dy'], 'hips.dz': ['hips', 'dz'], 'hips.pitch': ['hips', 'pitch'], 'hips.yaw': ['hips', 'yaw'], 'hips.roll': ['hips', 'roll'],
  chestLift: [null, 'chestLift'], shoulderBreath: [null, 'shoulderBreath'],
});

function channelAt(segs, t) {
  let v = 0;
  for (let i = 0; i < segs.length; i++) {
    const g = segs[i];
    if (t <= g.t0) break;
    v = t >= g.t1 ? g.to : g.from + (g.to - g.from) * g.ease((t - g.t0) / (g.t1 - g.t0));
  }
  return v;
}

/** Quiet breathing at 15 breaths a minute, layered on every plan through `clock`. */
const breathing = (clock) => 0.5 - 0.5 * Math.cos((2 * Math.PI * clock) / 4);

/**
 * Starts a score on `figure` over the static pose `base`. `from` hands over the key each hand
 * holds at the start (default: its place in the base pose).
 */
export function createScore(figure, base, { from = [null, null] } = {}) {
  const tracks = [0, 1].map((hand) => ({ hand, segs: [], last: from[hand] ?? baseKey(base, hand), t: 0 }));
  const channels = new Map(), props = [], events = [];
  const scale = figure.dims.scale, basis = createBodyFrames();
  evalBodyFrames(figure, base, basis);
  const stageOf = (k) => { const p = V(), q = Q(); resolveKey(k, basis, p, q); return { p, q: k.quat ? q : null }; };
  const shapeOf = (k) => k.shape ?? resolveHandShape('relaxed');

  const score = {
    figure, base, frames: basis, events,
    /** Straight distance from where a hand is to a key, in metres. */
    pathTo: (hand, k) => stageOf(tracks[hand].last).p.distanceTo(stageOf(k).p),
    /** Time one hand would take to a key at its own pace. */
    paceTo(hand, k, { vigor = 1, spinRate = 190 } = {}) {
      const a = stageOf(tracks[hand].last), b = stageOf(k), path = a.p.distanceTo(b.p);
      const turn = a.q && b.q ? (a.q.angleTo(b.q) / DEG) * (1.875 / spinRate) : a.q || b.q ? 0.55 : 0;
      return Math.max(0.3, planReachDuration(path, { vigor }), turn);
    },
    /**
     * Moves a hand to `k`. `duration` defaults to its own pace; `lift`, `out` and `ahead` bow the
     * path in metres at `RIG.height` and `skew` moves the top of the bow toward the end (1) or the
     * start (-1), to come down on a thing or rise straight off it; `grasp: true` pre-shapes the fingers for an object, with
     * `open` for the `peak` and `overshoot` of `createReachGrasp`. `ease`
     * maps time to path, both 0..1; the default is the minimum-jerk stroke.
     */
    move(hand, k, { duration = 0, at = null, lift = 0, out = 0, ahead = 0, skew = 0, grasp = false, open = null, vigor = 1, release = false, ease = minJerk } = {}) {
      const tr = tracks[hand], t0 = at == null ? tr.t : at;
      if (t0 < tr.t - 1e-9) throw new RangeError(`score.move: hand ${hand} is busy until ${tr.t} s`);
      if (t0 > tr.t) score.wait(hand, t0 - tr.t);
      let T1 = duration || score.paceTo(hand, k, { vigor });
      const a = shapeOf(tr.last), b = shapeOf(k);
      let shape = null;
      if (a !== b) {
        const plan = grasp ? createReachGrasp({ from: a, grasp: b, duration: T1, ...open }) : planHandTransition(a, b, { duration: release ? Math.min(T1, 0.7 * T1 + 0.1) : T1 });
        T1 = Math.max(T1, plan.duration);
        shape = grasp && plan.duration < T1 ? createReachGrasp({ from: a, grasp: b, duration: T1, ...open }) : plan;
      }
      const side = rootSpace(base, hand), arc = side.dir(out * scale, lift * scale, ahead * scale);
      tr.segs.push({ t0, t1: t0 + T1, a: tr.last, b: k, arc: Object.freeze(arc), shape, overlay: null, ease, skew });
      tr.last = k;
      tr.t = t0 + T1;
      return tr.t;
    },
    /** Holds a hand still, or under a small `overlay(u, seconds, position, quaternion)`. */
    wait(hand, duration, { overlay = null, shape = null } = {}) {
      const tr = tracks[hand];
      if (!(duration >= 0)) throw new RangeError('score.wait: duration must be zero or more');
      tr.segs.push({ t0: tr.t, t1: tr.t + duration, a: tr.last, b: tr.last, arc: null, shape, overlay });
      tr.t += duration;
      return tr.t;
    },
    /** Makes `k` the place the next stroke starts from, after an overlay has carried the hand there. */
    rebase(hand, k) { tracks[hand].last = k; },
    time: (hand) => tracks[hand].t,
    keyOf: (hand) => tracks[hand].last,
    /** Eases a body channel to `value` (added to the base pose) between two times. */
    body(name, value, t0, t1, ease = minJerk) {
      if (!CHANNELS[name]) throw new RangeError(`score.body: unknown channel "${name}"`);
      if (!(t1 > t0)) throw new RangeError('score.body: the end must follow the start');
      const list = channels.get(name) ?? [];
      const last = list[list.length - 1];
      if (last && t0 < last.t1 - 1e-9) throw new RangeError(`score.body: ${name} is still moving at ${t0} s`);
      list.push({ t0, t1, from: last ? last.to : 0, to: value, ease });
      channels.set(name, list);
      return t1;
    },
    /**
     * Hands a prop over at time `t`: `{ rest }`, `{ hold }`, `{ head }`, `{ fall }` or `{ hidden }`.
     * With `hold`, `turn` replaces the rotation of the prop in the hand, and `regrip: { from, to,
     * duration, ease }` turns it from one to the other (`to` defaults to the hold's own).
     */
    prop(obj, t, state) {
      let entry = props.find((p) => p.obj === obj);
      if (!entry) props.push(entry = { obj, segs: [], update: null });
      entry.segs.push({ t: Math.max(0, t), ...state });
      entry.segs.sort((x, y) => x.t - y.t);
      return entry;
    },
    /**
     * Reaches for a prop at rest, takes it and turns it into `hold` over the next `settle` seconds.
     * Returns the pick, for `putBack`.
     */
    fetch(hand, hold, place, { lift = 0.05, at = null, settle = 1, grasp = true } = {}) {
      const pick = pickUp(figure, base, hand, hold, place);
      score.prop(hold.prop, 0, { rest: place });
      score.move(hand, pick.key, { grasp, lift, at });
      score.wait(hand, 0.16);
      const got = score.time(hand);
      score.prop(hold.prop, got - 0.08, { hold, turn: pick.turn });
      score.prop(hold.prop, got, { hold, regrip: { from: pick.turn, duration: settle } });
      return { ...pick, place, hold };
    },
    /** Returns a fetched prop to its place and takes the hand back to the base pose. */
    putBack(hand, pick, { lift = 0.05, at = null, home = true } = {}) {
      const t0 = Math.max(score.time(hand), at ?? 0), T1 = Math.max(1, score.paceTo(hand, pick.key));
      score.move(hand, pick.key, { lift, at: t0, duration: T1 });
      score.prop(pick.hold.prop, t0, { hold: pick.hold, regrip: { from: pick.hold.toProp, to: pick.turn, duration: T1 } });
      score.wait(hand, 0.14);
      score.prop(pick.hold.prop, score.time(hand) - 0.07, { rest: pick.place });
      if (home) score.move(hand, baseKey(base, hand), { lift, release: true });
      return score.time(hand);
    },
    /** Registers a per-frame setter `(t, prop) => void` for a prop's own state. */
    drive(obj, update) { (props.find((p) => p.obj === obj) ?? score.prop(obj, 0, {})).update = update; },
    /** Bows the trunk by `lean` radians between two times; the hips give way and the head stays up. */
    bow(lean, t0, t1) {
      score.body('spine.pitch', lean, t0, t1);
      score.body('hips.dz', -0.1 * lean * scale, t0, t1);
      return t1;
    },
    mark(type, t, duration = 0, extra = null) { events.push({ type, t, duration, ...extra }); return t; },
    finish(name, { duration = null, info = {} } = {}) {
      const end = duration ?? Math.max(tracks[0].t, tracks[1].t);
      for (const tr of tracks) if (tr.t < end) score.wait(tr.hand, end - tr.t);
      return buildPlan(name, figure, base, { tracks, channels, props, events, end, info });
    },
  };
  return score;
}

function buildPlan(name, figure, base, { tracks, channels, props, events, end, info }) {
  const pose = createPoseBuffer(), probe = createPoseBuffer(), frames = createBodyFrames(), probeFrames = createBodyFrames();
  const shapes = [0, 1].map(() => createHandShapeBuffer()), probeShapes = [0, 1].map(() => createHandShapeBuffer());
  const lanes = [...channels].map(([key_, segs]) => ({ group: CHANNELS[key_][0], field: CHANNELS[key_][1], segs }));
  const s = figure.dims.scale;
  const hasBodyMotion = lanes.some((l) => l.group === 'hips' || l.group === 'spine');
  const baseRx = base.root.x || 0, baseRy = base.root.y || 0, baseRz = base.root.z || 0, baseYaw = base.root.yaw || 0;
  const baseCos = Math.cos(baseYaw), baseSin = Math.sin(baseYaw);
  const baseHdx = base.hips.dx || 0, baseHdy = base.hips.dy || 0, baseHdz = base.hips.dz || 0, baseHyaw = base.hips.yaw || 0;
  const baseSpPitch = base.spine.pitch || 0, baseSpYaw = base.spine.yaw || 0, baseSpRoll = base.spine.roll || 0;
  const scorePelvisPath = (tau, scratch) => {
    const tc = clamp(tau, 0, end);
    let dx = baseHdx, dy = baseHdy, dz = baseHdz, hy = baseHyaw;
    let spP = baseSpPitch, spY = baseSpYaw, spR = baseSpRoll;
    for (let i = 0; i < lanes.length; i++) {
      const l = lanes[i];
      if (l.group === 'hips') {
        const v = channelAt(l.segs, tc);
        if (l.field === 'dx') dx += v;
        else if (l.field === 'dy') dy += v;
        else if (l.field === 'dz') dz += v;
        else if (l.field === 'yaw') hy += v;
      } else if (l.group === 'spine') {
        const v = channelAt(l.segs, tc);
        if (l.field === 'pitch') spP += v;
        else if (l.field === 'yaw') spY += v;
        else if (l.field === 'roll') spR += v;
      }
    }
    const lx = dx - 0.22 * s * Math.sin(spR);
    const lz = dz + 0.22 * s * Math.sin(spP);
    const wx = baseRx + lx * baseCos + lz * baseSin;
    const wy = baseRy + dy - 0.22 * s * (1 - Math.cos(spP));
    const wz = baseRz - lx * baseSin + lz * baseCos;
    const wyaw = baseYaw + hy + 0.55 * spY;
    const o = scratch || { x: 0, y: 0, z: 0, yaw: 0 };
    o.x = wx; o.y = wy; o.z = wz; o.yaw = wyaw;
    if (o.pos) { o.pos[0] = wx; o.pos[1] = wy; o.pos[2] = wz; }
    return o;
  };

  function write(out, fr, buffers, t, clock, fingers) {
    copyPose(out, base);
    for (let i = 0; i < lanes.length; i++) {
      const l = lanes[i], v = channelAt(l.segs, t);
      if (l.group) {
        out[l.group][l.field] += v;
        // A pose with explicit segments ignores `spine`, so the share goes to the segments.
        if (l.group === 'spine' && out.spineDistribution) {
          const lumbar = l.field === 'pitch' ? 0.42 : l.field === 'yaw' ? 0.14 : 0.35;
          out.spineDistribution.lumbar[l.field] += lumbar * v;
          out.spineDistribution.thoracic[l.field] += (1 - lumbar) * v;
        }
      } else out[l.field] += v * s;
    }
    const b = breathing(clock);
    out.chestLift += 0.0032 * s * b;
    out.shoulderBreath += 0.003 * s * b;
    if (fingers && hasBodyMotion) {
      out.garmentLag = clothSwingForFigure(figure, scorePelvisPath, t, null, out._pool.garmentLag);
    }
    evalBodyFrames(figure, out, fr);
    for (let i = 0; i < 2; i++) {
      const segs = tracks[i].segs;
      let k = segs.length - 1;
      while (k > 0 && t < segs[k].t0) k--;
      const g = segs[k];
      if (!g) continue;
      const span = g.t1 - g.t0, u = span > 0 ? clamp((t - g.t0) / span) : 1, w = g.a === g.b ? 1 : g.ease(u), h = out.hands[i], a = g.a, c = g.b;
      resolveKey(a, fr, _kp[0], _kq[0]);
      if (a === c) { _kp[1].copy(_kp[0]); _kq[1].copy(_kq[0]); } else resolveKey(c, fr, _kp[1], _kq[1]);
      _kp[0].lerp(_kp[1], w);
      if (g.arc) { const e = bow(w, g.skew); _kp[0].x += g.arc[0] * e; _kp[0].y += g.arc[1] * e; _kp[0].z += g.arc[2] * e; }
      let locked = true;
      if (a.quat && c.quat) { _kq[0].slerp(_kq[1], w); h.hold = lerp(a.hold, c.hold, w); } else if (c.quat) { _kq[0].copy(_kq[1]); h.hold = w * c.hold; } else if (a.quat) h.hold = (1 - w) * a.hold; else locked = false;
      if (g.overlay) g.overlay(u, t - g.t0, _kp[0], _kq[0]);
      h.pos[0] = _kp[0].x; h.pos[1] = _kp[0].y; h.pos[2] = _kp[0].z;
      if (locked) setQuat(h, i, out._pool, _kq[0]); else { h.quat = null; h.hold = 0; }
      h.swivel = lerp(a.swivel, c.swivel, w); h.elbowCarry = lerp(a.carry, c.carry, w); h.elbowSpread = lerp(a.spread ?? 0, c.spread ?? 0, w); h.roll = lerp(a.roll, c.roll, w);
      h.floor = a.floor != null && c.floor != null ? lerp(a.floor, c.floor, w) : null;
      if (fingers) h.shape = g.shape ? g.shape.sample(t - g.t0, buffers[i]) : c.shape ?? a.shape ?? h.shape;
    }
    return out;
  }

  const segAt = (entry, t) => { let k = 0; for (let i = 1; i < entry.segs.length; i++) if (entry.segs[i].t <= t + 1e-9) k = i; return entry.segs[k]; };
  const _p = V(), _q = Q(), _turn = Q();
  // While the fingers shift their grip, the prop turns from one seat in the hand to the next.
  function turnInHand(g, t) {
    if (!g.regrip) return g.turn ?? g.hold.toProp;
    return _turn.copy(g.regrip.from).slerp(g.regrip.to ?? g.hold.toProp, (g.regrip.ease ?? minJerk)(clamp((t - g.t) / g.regrip.duration)));
  }

  function seatProp(e, t, solved) {
    const stage = figure.root.parent, g = segAt(e, t), tag = e.obj.userData.nx?.prop;
    e.obj.visible = !g.hidden;
    if (tag) tag.held = Boolean(g.hold || g.head || g.held);
    if (g.hold && solved) {
      _q.copy(figure.root.quaternion).multiply(figure.arms[g.hold.hand].end.quaternion).multiply(turnInHand(g, t));
      g.hold.attach(_q);
    } else if (g.head && solved) {
      _q.copy(g.head.quaternion).premultiply(frames.headQ);
      _p.copy(g.head.position).applyQuaternion(frames.headQ).add(frames.head);
      setStageTransform(e.obj, stage, _p, _q);
    } else if (!g.hidden && (g.hold || g.head || g.fall || g.rest)) {
      plan.propAt(e.obj, t, _p, _q);
      setStageTransform(e.obj, stage, _p, _q);
    }
    if (e.update) e.update(t, e.obj);
  }

  const plan = {
    name, figure, base, duration: end, info,
    events: Object.freeze(events.map(Object.freeze).sort((a, b) => a.t - b.t)),
    props: props.map((p) => p.obj),
    /** Keys each hand starts and ends on, to continue from in the next plan. */
    keys: { start: tracks.map((tr) => tr.segs[0].a), end: tracks.map((tr) => tr.last) },
    segments: tracks.map((tr) => tr.segs),
    frames,
    /** Pose at `t` seconds, in a buffer that the next call overwrites. */
    at(t, clock = t) { return write(pose, frames, shapes, clamp(t, 0, end), clock, true); },
    /** Poses the figure and places every prop. */
    apply(t, clock = t) {
      const x = clamp(t, 0, end);
      figure.applyPose(plan.at(x, clock));
      for (let i = 0; i < props.length; i++) seatProp(props[i], x, true);
      return pose;
    },
    /** Puts one prop where this plan has it at `t`, whatever the figure is doing now. */
    seat(obj, t) {
      const e = props.find((p) => p.obj === obj);
      if (e) seatProp(e, clamp(t, 0, end), false);
    },
    /**
     * Planned stage transform of a prop at `t`, from the score alone. Exact while the arm reaches
     * its target; used for smoke, which needs the past positions of a tip.
     */
    propAt(obj, t, position, quaternion, clock = t) {
      const e = props.find((p) => p.obj === obj), x = clamp(t, 0, end), g = segAt(e, x);
      if (g.hold || g.head) write(probe, probeFrames, probeShapes, x, clock, false);
      if (g.hold) {
        const h = probe.hands[g.hold.hand];
        quaternion.set(h.quat[0], h.quat[1], h.quat[2], h.quat[3]).multiply(turnInHand(g, x));
        position.copy(g.hold.at).multiply(g.hold.prop.scale).applyQuaternion(quaternion).negate();
        position.x += h.pos[0]; position.y += h.pos[1]; position.z += h.pos[2];
      } else if (g.head) {
        quaternion.copy(g.head.quaternion).premultiply(probeFrames.headQ);
        position.copy(g.head.position).applyQuaternion(probeFrames.headQ).add(probeFrames.head);
      } else if (g.fall) g.fall(x - g.t, position, quaternion);
      else if (g.rest) { position.copy(g.rest.position); quaternion.copy(g.rest.quaternion); }
      return position;
    },
    /** Stage point of the lips and the direction they face at `t`. */
    mouthAt(t, position, direction, clock = t) {
      write(probe, probeFrames, probeShapes, clamp(t, 0, end), clock, false);
      position.copy(probeFrames.mouth);
      direction.set(0, -0.12, 1).normalize().applyQuaternion(probeFrames.headQ);
      return position;
    },
  };
  return plan;
}

/**
 * Joins plans end to end on one clock in seconds. Each plan must start on the keys the one before
 * it ended on; `chain` checks that, so a seam can never jump.
 */
export function chainPlans(plans) {
  if (!plans.length) throw new RangeError('chainPlans: at least one plan is required');
  const starts = [];
  let t = 0;
  plans.forEach((p, i) => {
    starts.push(t);
    t += p.duration;
    if (i === 0) return;
    const prev = plans[i - 1];
    if (p.figure !== prev.figure) throw new RangeError('chainPlans: plans belong to different figures');
    for (let h = 0; h < 2; h++) {
      const a = prev.keys.end[h], b = p.keys.start[h];
      const same = a === b || (a.ref === b.ref && a.pos.every((v, k) => Math.abs(v - b.pos[k]) < 1e-6) && (!a.quat || !b.quat ? !a.quat && !b.quat : Math.abs(Math.abs(a.quat.reduce((s, v, k) => s + v * b.quat[k], 0)) - 1) < 1e-9));
      if (!same) throw new RangeError(`chainPlans: hand ${h} jumps between "${prev.name}" and "${p.name}"`);
    }
  });
  const pick = (x) => { let i = plans.length - 1; while (i > 0 && x < starts[i]) i--; return i; };
  // A prop that the current plan does not mention stays where the last plan that used it left it,
  // or waits where the first plan to use it will find it. Without this, seeking would strand it.
  const idle = plans.map((p, i) => {
    const list = [];
    plans.forEach((other) => other.props.forEach((obj) => {
      if (p.props.includes(obj) || list.some((e) => e.obj === obj)) return;
      let from = i - 1;
      while (from >= 0 && !plans[from].props.includes(obj)) from--;
      const next = from >= 0 ? from : plans.findIndex((q) => q.props.includes(obj));
      list.push({ obj, plan: plans[next], t: from >= 0 ? plans[next].duration : 0 });
    }));
    return list;
  });
  const events = [];
  plans.forEach((p, i) => { for (const e of p.events) events.push(Object.freeze({ ...e, t: e.t + starts[i], plan: p.name })); });
  return Object.freeze({
    plans: Object.freeze([...plans]), starts: Object.freeze(starts), duration: t, events: Object.freeze(events),
    figure: plans[0].figure,
    planAt: pick,
    at(x) { const i = pick(x); return plans[i].at(x - starts[i], x); },
    apply(x) {
      const i = pick(x), pose = plans[i].apply(x - starts[i], x);
      for (let k = 0; k < idle[i].length; k++) idle[i][k].plan.seat(idle[i][k].obj, idle[i][k].t);
      return pose;
    },
    propAt(obj, x, p, q) { const i = pick(x); return plans[i].propAt(obj, x - starts[i], p, q, x); },
    mouthAt(x, p, d) { const i = pick(x); return plans[i].mouthAt(x - starts[i], p, d, x); },
  });
}

/**
 * Turns a planner into the engine's usual pair: `pose(figure, base, opts)` with a normalised phase
 * `u` (or `t` in seconds), and `apply` with the same arguments, which also places the props. The
 * plan is built on the first call and reused while the arguments stay the same.
 */
export function definePropController(name, planner) {
  let last = null;
  const same = (figure, base, opts) => {
    if (!last || last.figure !== figure || last.base !== base) return false;
    let n = 0;
    for (const k in opts) {
      if (k === 'u' || k === 't' || k === 'clock') continue;
      n++;
      if (last.opts[k] !== opts[k]) return false;
    }
    return n === last.count;
  };
  const planFor = (figure, base, opts) => {
    if (opts.plan) return opts.plan;
    if (!same(figure, base, opts)) {
      const kept = { ...opts };
      delete kept.u; delete kept.t; delete kept.clock;
      last = { figure, base, opts: kept, count: Object.keys(kept).length, plan: planner(figure, base, kept) };
    }
    return last.plan;
  };
  const time = (plan, opts) => (opts.t !== undefined ? opts.t : clamp(opts.u ?? 0) * plan.duration);
  const pose = (figure, base, opts = {}) => { const p = planFor(figure, base, opts), t = time(p, opts); return p.at(t, opts.clock ?? t); };
  const apply = (figure, base, opts = {}) => { const p = planFor(figure, base, opts), t = time(p, opts); return p.apply(t, opts.clock ?? t); };
  Object.defineProperty(pose, 'name', { value: name });
  Object.defineProperty(apply, 'name', { value: name.replace(/^pose/, 'apply') });
  return Object.freeze({ pose, apply, plan: planner });
}
