/**
 * NEngine Haircut
 *
 * Scissors over comb: the comb goes into the hair with its teeth up and rises along the head, the blades lie along
 * it and shut again and again, then both hands come away and begin beside it. The way of the tools is planned on the
 * measured surface of the dressed head and follows the head when it moves; the hands follow the tools.
 *
 * The plan is a function of time in seconds and may be sampled in any order.
 */

import * as T from '../core/three.js';
import { DEG, clamp, hash01, hashSeed, lerp } from '../core/math.js';
import { minJerk } from '../kinematics/springs.js';
import { blendHandShape, clonePose } from './figures.js';
import { bodyOutlineOf } from './body_outline.js';
import { handSpheresOf, restClothes } from './clothing.js';
import { createPoseBuffer } from './pose_schema.js';
import { GRASP_CLEARANCE, fitPinchGrasp, graspCylinder, graspGap } from './hand_grasp.js';
import { createHandFrame, createHandJoints, handShapeFromJoints, readHandShape, solveHandFrame } from './hand_model.js';
import { createHeadSurface } from './head_surface.js';
import { fitScissorsGrasp } from './scissors_grasp.js';
import { armAngles, copyPose, createBodyFrames, createHold, placeKey, tryPoses, wristStrain, writeKey } from './prop_choreography.js';
import { setStageTransform } from './motions.js';
import { readArmPosture } from './arm_posture.js';

const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const Q = () => new T.Quaternion();
const PI = Math.PI;
const step = (t, a, b) => minJerk(clamp((t - a) / (b - a)));

/** Limits of `auditHaircut()`. E: own estimate. */
export const HAIRCUT_LIMITS = Object.freeze({
  ring: 0.004, // m between the middle of a ring and the bone of the digit in it; the rings are 12.5 mm wide inside
  comb: 0.0015, // m between the pads and the handle of the comb
  teeth: Object.freeze([-0.016, 0.003]), // m the tips of the teeth lie in or off the hair while it is cut
  blades: 0.001, // m the blades keep at least off the hair that stays, E
  along: 0.012, // m between blades and comb while they cut
  head: 0.002, // m between the skin of the hands and the head
  apart: 0.03, // m between the bodies of the two
  wrist: 3.0, // E: cost of `wristStrain()`, 1 at the edge of the comfortable range
  snip: Object.freeze([0.09, 0.17]), // rad: shut at least to the first and open at least to the second
});

/**
 * Plans the strokes: `[{ phi, t, up, off, y0, y1, snips }]`. Each begins beside the last one, some are short, and
 * after a few of them there is a moment to look.
 */
export function planCutStrokes({ count = 8, phi = 180, width = 32, begin = 1.2, seed = 1, pace = 1 } = {}) {
  if (!(count >= 1) || !(pace > 0)) throw new RangeError('planCutStrokes: expected at least one stroke and a positive pace');
  const out = [];
  let t = begin;
  for (let n = 0; n < count; n++) {
    const r = (k) => hash01(hashSeed(seed, n), k);
    // Across the field to and fro, a hand's breadth at a time.
    const u = count > 1 ? n / (count - 1) : 0.5;
    const place = phi + width * Math.sin(2 * PI * (0.85 * u + 0.08)) + 5 * (r(1) - 0.5);
    const y0 = lerp(-0.058, -0.042, r(2));
    const y1 = lerp(0.018, 0.042, r(3));
    const up = ((y1 - y0) / lerp(0.050, 0.062, r(4))) * pace;
    const many = Math.max(2, Math.round(up / (lerp(0.48, 0.55, r(5)) * pace)));
    const beat = up / many;
    const snips = Array.from({ length: many }, (_, k) => t + (k + 0.55 + 0.10 * (r(10 + k) - 0.5)) * beat);
    out.push(Object.freeze({ phi: place, t, up, y0, y1, beat, snips: Object.freeze(snips) }));
    t += up + (r(6) < 0.28 && n < count - 1 ? lerp(1.9, 2.5, r(7)) : lerp(0.95, 1.2, r(7))) * pace;
  }
  return Object.freeze(out);
}

/** Trunk, thighs and shins of a figure as capsules `[from, to, radius]` in the world. */
function capsules(figure) {
  const s = figure.scale;
  figure.root.updateWorldMatrix(true, true);
  const at = (bone, x, y, z) => figure[bone].localToWorld(V(x, y, z));
  const out = [[at('lumbar', -0.05, -0.06, 0), at('lumbar', 0.05, -0.06, 0), 0.125 * s], [at('lumbar', 0, 0, 0), at('lumbar', 0, 0.18, 0), 0.125 * s], [at('thoracic', -0.07, 0.12, 0), at('thoracic', 0.07, 0.12, 0), 0.125 * s]];
  for (const leg of figure.legs) {
    const [a, b, c] = [leg.start.getWorldPosition(V()), leg.mid.clone().applyMatrix4(figure.body.matrixWorld), leg.end.getWorldPosition(V())];
    out.push([a, b, 0.085 * s], [b, c, 0.062 * s]);
  }
  return out;
}
/** Room between the shoes of one and the seat of the other, a circle of radius `seat` on the ground. */
function feetRoom(one, other, seat) {
  let room = Infinity;
  const { x, z } = other.pose.root;
  for (const f of one.pose.feet) for (const u of [-0.05, 0.07, 0.19]) room = Math.min(room, Math.hypot(f.pos[0] + Math.sin(f.yaw) * u * one.scale - x, f.pos[2] + Math.cos(f.yaw) * u * one.scale - z) - 0.035 * one.scale - seat);
  return room;
}
function bodyRoom(one, other) {
  let room = Infinity;
  const theirs = capsules(other);
  for (const [a, b, r] of capsules(one)) for (const [c, d, q] of theirs) {
    // Closest points of two segments by a few rounds of projection.
    const p = a.clone().lerp(b, 0.5);
    const x = V();
    const u = V();
    for (let k = 0; k < 6; k++) {
      u.subVectors(d, c); x.copy(c).addScaledVector(u, clamp(_v2.subVectors(p, c).dot(u) / u.lengthSq()));
      u.subVectors(b, a); p.copy(a).addScaledVector(u, clamp(_v2.subVectors(x, a).dot(u) / u.lengthSq()));
    }
    room = Math.min(room, p.distanceTo(x) - r - q);
  }
  return room;
}
const _v1 = V();
const _v2 = V();

/** Thumb and forefinger closed onto a round handle that lies across the tips, or aslant by `slant` radians. */
function fitHandle(radius, figure, way, slant) {
  const fit = fitPinchGrasp({ thickness: 2 * radius, style: 'precision', figure });
  const form = figure.arms[0].rig.form;
  const frame = createHandFrame(form);
  const q = Float64Array.from(fit.shape.joints);
  const c = fit.object.center;
  const [across, along] = [fit.object.across, fit.object.axis];
  const axis = across.map((v, i) => v * Math.cos(slant) + along[i] * Math.sin(slant));
  const rod = graspCylinder({ center: c, axis, radius: radius / figure.scale, half: 0.03 });
  for (const [digit, joint] of [[1, 4], [0, 0]]) {
    let [low, high] = [q[joint] - 0.35, q[joint] + 0.35];
    for (let k = 0; k < 30; k++) {
      q[joint] = 0.5 * (low + high);
      solveHandFrame(q, frame);
      if (graspGap(frame, digit, rod) > GRASP_CLEARANCE) low = q[joint]; else high = q[joint];
    }
  }
  return { shape: handShapeFromJoints(q, c), object: rod, kind: 'rod', axis: axis.map((v) => v * way), toPalm: along.map((v, i) => across[i] * Math.sin(slant) - v * Math.cos(slant)) };
}

/**
 * Plans a haircut. `barber`: `{ figure, base }`, right-handed; without `base` the place behind or beside the head is
 * chosen. `client`: `{ figure, base }` with the dressed head and the seated pose. `scissors` and `comb` from
 * `library.createHairScissors()` and `library.createComb()`, all in one stage. `phi`: middle of the field that is cut,
 * in degrees round the head from the face, positive to the left of the client; `width`: how far it goes to both sides.
 * `seat`: radius of the seat on the ground in metres, where the feet of the barber cannot be.
 *
 * `warnings` says what will not look right from here, a wrist that is bent too far for example.
 *
 * Returns `{ duration, strokes, base, warnings, sounds, pose(t), apply(t, { client, barber }), state(t) }`. `apply(t)` poses both
 * people and places the tools; poses of an idle or a talk may be given for that moment.
 */
export function planHaircut({ barber, client, scissors, comb, surface = null, phi = 170, width = 20, count = 8, begin = 1.2, seed = 1, pace = 1, seat = 0.23, duration = null } = {}) {
  if (comb?.userData?.info?.kind !== 'comb') throw new RangeError('planHaircut: expected a comb from createComb');
  if (scissors?.userData?.info?.kind !== 'hair_scissors') throw new RangeError('planHaircut: expected scissors from createHairScissors');
  const { figure } = barber;
  if (!figure?.arms?.[0]?.rig?.articulated) {
    throw new RangeError(`planHaircut: "${figure?.name || 'figure'}" needs createFigure(..., { hands: 'articulated', upperBody: 'articulated' })`);
  }
  const stage = figure.root.parent;
  client.figure.applyPose(client.base);
  const skin = surface ?? createHeadSurface(client.figure);
  const strokes = planCutStrokes({ count, phi, width, begin, seed, pace });
  const last = strokes.at(-1);
  const end = duration ?? last.t + last.up + 2.0;
  const s = client.figure.dims.scale;
  const { info } = scissors.userData;
  // Small hands open the blades less, so that the thumb does not have to hurry.
  const [SHUT, WIDE] = [0.05, 0.23 * Math.min(1, figure.scale)];

  // ── The way of the tools round the head ──
  /** Place on the head and distance from it: `phi`, `y`, `off`, and how far the scissors have joined the comb. */
  function wayAt(t, out) {
    let i = 0;
    for (let k = 1; k < strokes.length; k++) if (t >= strokes[k].t - 0.10) i = k;
    const a = strokes[i];
    const b = strokes[Math.min(strokes.length - 1, i + 1)];
    const done = a.t + a.up;
    const next = b === a ? done + 1.6 : b.t - 0.10;
    // In, up along the head with even speed, out, and round to the next place.
    const rise = clamp((t - a.t) / a.up);
    const over = step(t, done, next);
    out.phi = lerp(a.phi, b.phi, over);
    const even = rise + 0.08 * Math.sin(2 * PI * rise) * -1;
    out.y = lerp(lerp(a.y0, a.y1, even), b === a ? a.y1 : b.y0, over);
    out.off = Math.max(1 - step(t, a.t - 0.45 * pace, a.t + 0.05), step(t, done - 0.02, done + 0.42 * pace) * (b === a ? 1 : 1 - step(t, b.t - 0.45 * pace, b.t + 0.05)));
    out.join = 1 - out.off;
    return out;
  }
  const w = { phi: 0, y: 0, off: 0, join: 0 };
  // Place, outward direction, distance and join along the way, smoothed over a tenth of a second: the measured surface
  // has small facets that a hand does not follow.
  const RATE = 60;
  const EDGE = 60;
  const path = (() => {
    const total = Math.ceil(end * RATE) + 2 * EDGE;
    const raw = Array.from({ length: total }, (_, i) => {
      wayAt((i - EDGE) / RATE, w);
      const [a, b] = [V(), V()];
      skin.at(w.phi, w.y / s, a, b);
      return [...a.toArray(), ...b.toArray(), w.off, w.join];
    });
    const kernel = Array.from({ length: 25 }, (_, k) => Math.exp(-0.5 * ((k - 12) / 4.5) ** 2));
    const sum = kernel.reduce((a, b) => a + b, 0);
    return raw.map((_, i) => raw[0].map((__, c) => kernel.reduce((a, g, k) => a + g * raw[clamp(i + k - 12, 0, total - 1)][c], 0) / sum));
  })();
  function onPath(t, out) {
    const x = clamp(t * RATE + EDGE, 1, path.length - 3);
    const i = Math.floor(x);
    const u = x - i;
    const [a, b, c, d] = [path[i - 1], path[i], path[i + 1], path[i + 2]];
    for (let k = 0; k < 8; k++) out[k] = b[k] + 0.5 * u * (c[k] - a[k] + u * (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k] + u * (3 * (b[k] - c[k]) + d[k] - a[k])));
    return out;
  }
  const spot = new Array(8).fill(0);
  let push = null;
  /** How far the blades stand off the comb in addition, so that they only take the hair over it. */
  function pushAt(t) {
    if (!push) return 0;
    const x = clamp(t * RATE + EDGE, 0, push.length - 1.001);
    const i = Math.floor(x);
    return lerp(push[i], push[i + 1], x - i);
  }
  const [p, n, up, right, P, N] = Array.from({ length: 6 }, () => V());
  const basis = new T.Matrix4();
  const headAt = new T.Matrix4();
  const inverse = new T.Matrix4();
  /** Head of the client in the frame of the stage, as the client is posed now. */
  function readHead() {
    client.figure.root.updateWorldMatrix(true, true);
    headAt.copy(client.figure.head.matrixWorld);
    if (stage) headAt.premultiply(inverse.copy(stage.matrixWorld).invert());
    return headAt;
  }
  const LEAN = 24 * DEG; // the spine of the comb stands off the head, so that the hair lies over the teeth
  function tools(t, out) {
    onPath(t, spot);
    P.set(spot[0], spot[1], spot[2]);
    N.set(spot[3], spot[4], spot[5]);
    const [off, join] = [clamp(spot[6]), clamp(spot[7])];
    P.applyMatrix4(headAt);
    N.transformDirection(headAt).normalize();
    up.set(0, 1, 0).addScaledVector(N, -N.y).normalize();
    right.crossVectors(up, N).normalize();
    // Comb and blades may both slope a little.
    if (slope) { _q1.setFromAxisAngle(N, slope); up.applyQuaternion(_q1); right.applyQuaternion(_q1); }
    // Comb: teeth up and into the hair, the row across, its face to the one who cuts.
    // While off the head, lift slightly upward so hands and rings stay clear of the client's shoulders/back.
    const teeth = out.teeth.copy(up).multiplyScalar(Math.cos(LEAN)).addScaledVector(N, -Math.sin(LEAN));
    const face = out.face.crossVectors(right, teeth);
    out.comb.position.copy(P).addScaledVector(N, -0.004 + 0.055 * off).addScaledVector(up, 0.032 * off).addScaledVector(right, -0.010);
    out.comb.quaternion.setFromRotationMatrix(basis.makeBasis(right, teeth, face));
    // The blade of the fingers lies still along the comb, a little under the tips of its teeth.
    out.scissors.position.copy(out.comb.position).addScaledVector(right, 0.055 * info.length / 0.165 + 0.030 + 0.045 * (1 - join)).addScaledVector(face, 0.0068 + pushAt(t) + 0.034 * (1 - join)).addScaledVector(teeth, -0.0105 + 0.018 * (1 - join));
    n.copy(right).negate();
    // Back of the hand to the one who cuts, or the palm.
    _v1.copy(face).multiplyScalar(palm);
    out.still.setFromRotationMatrix(basis.makeBasis(p.crossVectors(_v1, n), _v1, n));
    if (roll) out.still.premultiply(_q1.setFromAxisAngle(n, roll));
    out.angle = angleAt(t);
    // The other half turns; the frame of the scissors lies between the two.
    out.scissors.quaternion.copy(out.still).multiply(_q1.setFromAxisAngle(UP, -info.half(0, out.angle)));
    out.off = off;
    out.join = join;
    return out;
  }
  let roll = 0;
  let slope = 0;
  let palm = 1;
  /** Angle between the blades: open on the way in, shut at every snip, nearly shut while the hands are away. */
  function angleAt(t) {
    let open = SHUT + 0.02;
    for (const k of strokes) {
      const near = step(t, k.t - 0.40, k.t + 0.05) * (1 - step(t, k.snips.at(-1) + 0.05, k.snips.at(-1) + 0.45));
      if (near <= 0) continue;
      let shut = 0;
      for (const c of k.snips) { const d = Math.abs(t - c) / (0.48 * k.beat); if (d < 1) shut = Math.max(shut, Math.cos(0.5 * PI * d) ** 2); }
      open = Math.max(open, lerp(SHUT + 0.02, lerp(WIDE, SHUT, shut), near));
    }
    return open;
  }
  const blank = () => ({ comb: { position: V(), quaternion: Q() }, scissors: { position: V(), quaternion: Q() }, still: Q(), teeth: V(), face: V(), angle: 0, off: 0, join: 0 });
  const now = blank();

  // ── Where the barber stands, and how the tools lie in the hands ──
  readHead();
  const middle = V().applyMatrix4(headAt);
  const toHeadNow = () => toHead.copy(client.figure.head.matrixWorld).invert();
  const buffer = createPoseBuffer();
  const frames = createBodyFrames();
  // Hardest moments first, so that a bad hold is dropped early: the outer strokes, then the rest with the ways between.
  const samples = [...strokes].sort((a, b) => Math.abs(b.phi - phi) - Math.abs(a.phi - phi)).flatMap((k) => [k.t + 0.95 * k.up, k.t + 0.05 * k.up, k.t - 0.18]);
  samples.splice(2, 0, begin - 0.7, last.t + last.up + 0.7);
  function standing(at, far, aside, turn) {
    // Out from the head at `at` degrees round it, looking at it.
    const d = V(Math.sin(at * DEG), 0, Math.cos(at * DEG)).transformDirection(headAt);
    const l = Math.hypot(d.x, d.z) || 1;
    const [x, z] = [d.x / l, d.z / l];
    return figure.restPose({ x: middle.x + x * far + z * aside, y: 0, z: middle.z + z * far - x * aside, yaw: Math.atan2(-x, -z) + turn });
  }
  /** A standing pose put somewhere else. */
  function shifted(own, x, z, yaw) {
    return figure.restPose({ x, y: own.root.y || 0, z, yaw });
  }
  function body(out, base, t) {
    copyPose(out, base);
    // Bent a little over the work, turned after the comb, higher or lower with it.
    let [turn, high, off] = [0, 0, 0];
    for (const d of [-0.3, -0.15, 0, 0.15, 0.3]) { wayAt(t + 0.1 + d, w); turn += (w.phi - phi) / 5; high += w.y / 5; off += w.off / 5; }
    const yaw = -0.22 * turn * DEG;
    const lean = 0.13 - 0.35 * high - 0.05 * off;
    out.spine.pitch += lean;
    out.spine.yaw += yaw;
    out.hips.dx += 0.10 * Math.sin(turn * DEG) * figure.scale;
    out.hips.dy -= 0.006 * figure.scale;
    if (out.spineDistribution) for (const [k, v] of [['pitch', lean], ['yaw', yaw]]) {
      out.spineDistribution.lumbar[k] += 0.35 * v;
      out.spineDistribution.thoracic[k] += 0.65 * v;
    }
    return out;
  }
  const hold = {};
  const grips = [20, 35, 50, 65, 80].map((lead) => fitScissorsGrasp(scissors, { figure, angles: [SHUT, WIDE], lead })).filter((g) => Math.max(...g.miss) < 0.003);
  if (!grips.length) throw new RangeError('planHaircut: the rings of the scissors do not fit this hand');
  const handQ = Q();
  /** Right hand at the half with the finger ring. */
  function holdScissors(out, tool, grip, swivel) {
    const h = out.hands[0];
    handQ.copy(tool.still).multiply(_q1.copy(grip.turn).invert());
    _v1.fromArray(info.rings[0]).applyQuaternion(tool.still).add(tool.scissors.position);
    h.pos[0] = _v1.x; h.pos[1] = _v1.y; h.pos[2] = _v1.z;
    if (!h.quat) h.quat = [0, 0, 0, 1];
    h.quat[0] = handQ.x; h.quat[1] = handQ.y; h.quat[2] = handQ.z; h.quat[3] = handQ.w;
    h.hold = 1; h.swivel = swivel; h.elbowCarry = 0; h.roll = 0; h.floor = null;
    const u = clamp((tool.angle - SHUT) / (WIDE - SHUT)) * 2;
    h.shape = u < 1 ? blendHandShape(grip.shut, grip.half, u) : blendHandShape(grip.half, grip.wide, u - 1);
  }
  function holdComb(out, tool, swivel) {
    writeKey(out.hands[1], placeKey(hold.comb, tool.comb.position, tool.comb.quaternion), frames);
    out.hands[1].swivel = swivel;
    out.hands[1].shape = hold.comb.shape;
  }
  const handFrame = [0, 1].map((h) => createHandFrame(figure.arms[h].rig.form));
  const joints = createHandJoints();
  const zero = [0, 0, 0];
  const toHead = new T.Matrix4();
  /** Least room between the trunks and thighs of the two, as both are posed now: capsules round the bones. */
  const roomApart = () => Math.min(bodyRoom(figure, client.figure), feetRoom(figure, client.figure, seat));
  /** Least room between a hand and the dressed head in metres, as both are posed now. */
  function roomOf(h) {
    const { rig } = figure.arms[h];
    figure.root.updateWorldMatrix(true, false);
    rig.root.updateWorldMatrix(true, false);
    readHandShape(rig.shape, joints, zero);
    solveHandFrame(joints, handFrame[h]);
    const m = _m1.multiplyMatrices(toHead, rig.root.matrixWorld);
    const B = handFrame[h].balls;
    let room = Infinity;
    for (let i = 0; i < 80; i += 1) {
      _v1.set(B[4 * i] * (h ? -1 : 1), B[4 * i + 1], B[4 * i + 2]).applyMatrix4(m);
      const l = _v1.length();
      if (l < 0.35) room = Math.min(room, (l - skin.radius(_v1.x, _v1.y, _v1.z)) * s - B[4 * i + 3] * figure.scale);
    }
    return room;
  }
  const clientOutline = bodyOutlineOf(client.figure);
  const barberOutline = bodyOutlineOf(figure);
  clientOutline.update(null, { unpressed: true });
  const _restChestMat = new T.Matrix4();
  const _toRestChest = new T.Matrix4();
  if (figure.garments) {
    barberOutline.update(null, { unpressed: true });
    figure.root.updateMatrixWorld(true);
    _restChestMat.copy(figure.thoracic.matrixWorld);
  }
  const _armSpots = new Float64Array(64 * 4);
  const _aS = V(), _aE = V(), _aW = V();
  const clientArmCaps = [];
  for (let ah = 0; ah < 2; ah++) {
    const arm = client.figure.arms[ah];
    const upR = clientOutline.upperArmR[ah][0] * s;
    const loR = clientOutline.forearmR[ah][1] * s;
    const cs = arm.start.getWorldPosition(V());
    const ce = arm.joint.getWorldPosition(V());
    const cw = arm.end.getWorldPosition(V());
    clientArmCaps.push([cs, ce, upR], [ce, cw, loR]);
  }
  const segPtDist = (px, py, pz, a, b) => {
    const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
    const t = clamp(((px - a.x) * abx + (py - a.y) * aby + (pz - a.z) * abz) / Math.max(1e-9, abx * abx + aby * aby + abz * abz), 0, 1);
    return Math.hypot(px - (a.x + abx * t), py - (a.y + aby * t), pz - (a.z + abz * t));
  };
  /** Deepest signed overlap (> 0 inside, < 0 clear) of barber arm/hand `h` against client's dressed trunk & arms. */
  function clientBodyOverlap(h) {
    const bs = figure.dims.scale;
    const arm = figure.arms[h];
    figure.root.updateMatrixWorld(true);
    arm.start.getWorldPosition(_aS);
    arm.joint.getWorldPosition(_aE);
    arm.end.getWorldPosition(_aW);
    let n = 0;
    const addSpot = (x, y, z, r) => { const o = n++ * 4; _armSpots[o] = x; _armSpots[o + 1] = y; _armSpots[o + 2] = z; _armSpots[o + 3] = r; };
    const upR = barberOutline.upperArmR[h], loR = barberOutline.forearmR[h];
    for (let i = 0; i < 4; i++) {
      const u = lerp(0.45, 1.0, i / 3);
      addSpot(lerp(_aS.x, _aE.x, u), lerp(_aS.y, _aE.y, u), lerp(_aS.z, _aE.z, u), upR[Math.min(2, i)] * bs);
    }
    for (let i = 0; i < 4; i++) {
      const u = (i + 1) * 0.25;
      addSpot(lerp(_aE.x, _aW.x, u), lerp(_aE.y, _aW.y, u), lerp(_aE.z, _aW.z, u), loR[i] * bs);
    }
    n = handSpheresOf(figure, h, null, _armSpots, n, bs, 0.004);
    let worst = -Infinity;
    for (let i = 0; i < n; i++) {
      const o = i * 4, x = _armSpots[o], y = _armSpots[o + 1], z = _armSpots[o + 2], r = _armSpots[o + 3];
      const dBody = clientOutline.depthXYZ(x, y, z, r);
      if (dBody > worst) worst = dBody;
      for (let c = 0; c < clientArmCaps.length; c++) {
        const cap = clientArmCaps[c];
        const dArm = r + cap[2] - segPtDist(x, y, z, cap[0], cap[1]);
        if (dArm > worst) worst = dArm;
      }
    }
    return worst;
  }
  /** Deepest signed overlap (> 0 inside, < 0 clear) of barber arm `h` against the barber's own dressed trunk. */
  function selfBodyOverlap(h) {
    if (!figure.garments) return -Infinity;
    const bs = figure.dims.scale;
    const arm = figure.arms[h];
    figure.root.updateMatrixWorld(true);
    _toRestChest.multiplyMatrices(_restChestMat, _m1.copy(figure.thoracic.matrixWorld).invert());
    arm.start.getWorldPosition(_aS);
    arm.joint.getWorldPosition(_aE);
    arm.end.getWorldPosition(_aW);
    const upR = barberOutline.upperArmR[h], loR = barberOutline.forearmR[h];
    let worst = -Infinity;
    for (let i = 0; i < 4; i++) {
      const u = lerp(0.45, 1.0, i / 3);
      _v1.set(lerp(_aS.x, _aE.x, u), lerp(_aS.y, _aE.y, u), lerp(_aS.z, _aE.z, u)).applyMatrix4(_toRestChest);
      const d = barberOutline.depthXYZ(_v1.x, _v1.y, _v1.z, upR[Math.min(2, i)] * bs);
      if (d > worst) worst = d;
    }
    for (let i = 0; i < 4; i++) {
      const u = (i + 1) * 0.25;
      _v1.set(lerp(_aE.x, _aW.x, u), lerp(_aE.y, _aW.y, u), lerp(_aE.z, _aW.z, u)).applyMatrix4(_toRestChest);
      const d = barberOutline.depthXYZ(_v1.x, _v1.y, _v1.z, loR[i] * bs);
      if (d > worst) worst = d;
    }
    return worst;
  }
  const _abdBuf = {};
  const strain = (h) => {
    const st = figure.state.hands[h];
    const near = Math.max(0, 0.014 - roomOf(h));
    const clientHit = client.figure.garments ? Math.max(0, clientBodyOverlap(h) + 0.002) : 0;
    const selfHit = figure.garments ? Math.max(0, selfBodyOverlap(h) + 0.001) : 0;
    const abdOver = Math.max(0, readArmPosture(figure, h, _abdBuf).abduction - 58);
    const a = wristStrain(armAngles(figure, h));
    const wOver = Math.max(0, a - 2.3);
    return a + 0.5 * a ** 3 + 12 * wOver * wOver + (near / 0.003) ** 2 + (clientHit / 0.003) ** 2 + (selfHit / 0.003) ** 2 + (st.residual / 0.003) ** 2 + 4 * Math.max(0, (st.elbow.y - st.shoulder.y) / figure.scale + 0.04) + 0.15 * abdOver * abdOver;
  };
  const SWIVELS = [-0.8, -0.4, 0, 0.4, 0.8, 1.2];
  const places = barber.base ? [barber.base] : [0.46, 0.54, 0.62].flatMap((far) => [-0.36, -0.24, -0.12, 0, 0.12, 0.24, 0.36].flatMap((aside) => [-0.6, -0.3, 0, 0.3, 0.6].map((turn) => standing(phi, far * figure.scale, aside, turn))));
  const combs = [1, -1].flatMap((way) => [-0.9, -0.45, 0, 0.45, 0.9].map((slant) => createHold(figure, 1, comb, 'handle', { fitter: (frame) => fitHandle(frame.radius, figure, way, slant) })));
  let best = { cost: Infinity };
  const free = new Map();
  /** Whether both bodies have room when the barber stands here; the lowest and the highest work are tried. */
  function standsFree(base) {
    if (free.has(base)) return free.get(base);
    let room = Infinity;
    for (const t of [samples[0], samples[1], samples.at(-1)]) { body(buffer, base, t); figure.applyPose(buffer); room = Math.min(room, roomApart()); }
    free.set(base, room > HAIRCUT_LIMITS.apart + 0.01);
    return free.get(base);
  }
  const toolsFor = (times) => times.map((t) => { const tool = blank(); tools(t, tool); return { t, tool }; });
  /** People face what they work on; a turn of more than twenty degrees beside it costs. */
  const facing = (base) => { const a = Math.atan2(middle.x - base.root.x, middle.z - base.root.z) - base.root.yaw; return (Math.max(0, Math.abs(Math.atan2(Math.sin(a), Math.cos(a))) - 0.35) / 0.12) ** 2; };
  const total = (list, base, h, take, most) => {
    let cost = h ? 4 * facing(base) : 0;
    if (!(standsFree(base))) return Infinity;
    for (const { t, tool } of list) {
      body(buffer, base, t);
      take(tool);
      figure.applyPose(buffer);
      cost += strain(h);
      if (cost > most) return Infinity;
    }
    return cost;
  };
  /** Easiest hold of both tools for a slope and a place to stand; `most` is the cost that has to be beaten. */
  function easiest(set, base, spins, swivels, most) {
    let left = { cost: most };
    for (const c of combs) for (const spin of spins) for (const swivel of swivels) {
      hold.comb = c.setSpin(spin);
      const cost = total(set.flat, base, 1, (tool) => holdComb(buffer, tool, swivel), left.cost);
      if (cost < left.cost) left = { cost, hold: c, spin, swivel };
    }
    if (!left.hold) return null;
    let other = { cost: most - left.cost };
    for (const { roll: x, palm: q, list } of set.rolled) for (const grip of set.grips) for (const swivel of swivels) {
      const cost = total(list, base, 0, (tool) => holdScissors(buffer, tool, grip, swivel), other.cost);
      if (cost < other.cost) other = { cost, grip, swivel, roll: x, palm: q };
    }
    return other.grip ? { cost: left.cost + other.cost, base, left, right: other, slope } : null;
  }
  const setOf = (times, rolls, some) => {
    roll = 0; palm = 1;
    const flat = toolsFor(times);
    return { flat, grips: some, rolled: [1, -1].flatMap((q) => rolls.map((x) => { roll = x; palm = q; return { roll: x, palm: q, list: toolsFor(times) }; })) };
  };
  toHeadNow();
  /** The hardest moments of a hold over the whole time, one for each hand, its room at the head, and its clearance from the client's body. */
  function hardest(found) {
    slope = found.slope; roll = found.right.roll; palm = found.right.palm;
    hold.comb = found.left.hold.setSpin(found.left.spin);
    const tool = blank();
    const out = [0, 1].flatMap(() => [{ strain: 0, room: Infinity, overlap: -Infinity, t: 0 }, { strain: 0, room: Infinity, overlap: -Infinity, t: 0 }]);
    const hit = client.figure.garments || figure.garments ? [0, 1].map((hand) => ({ hand, strain: 0, room: Infinity, overlap: -Infinity, selfOverlap: -Infinity, t: 0 })) : [];
    for (let t = 0.1; t < end; t += 0.06) {
      tools(t, tool);
      body(buffer, found.base, t);
      holdComb(buffer, tool, found.left.swivel);
      holdScissors(buffer, tool, found.right.grip, found.right.swivel);
      figure.applyPose(buffer);
      for (const h of [0, 1]) {
        const m = { hand: h, t, strain: wristStrain(armAngles(figure, h)), room: roomOf(h), overlap: -Infinity, selfOverlap: -Infinity };
        if (m.strain > out[2 * h].strain) out[2 * h] = m;
        if (m.room < out[2 * h + 1].room) out[2 * h + 1] = m;
        if (hit.length) {
          const ov = client.figure.garments ? clientBodyOverlap(h) : -Infinity;
          const sov = figure.garments ? selfBodyOverlap(h) : -Infinity;
          if (Math.max(ov, sov) > Math.max(hit[h].overlap, hit[h].selfOverlap)) {
            hit[h] = { hand: h, t, strain: 0, room: Infinity, overlap: ov, selfOverlap: sov };
          }
        }
      }
    }
    return [...out, ...hit];
  }
  tryPoses(figure, () => {
    // First roughly over all places and slopes, then exactly for the best few.
    const SPINS = Array.from({ length: 12 }, (_, k) => (k * PI) / 6);
    const rough = [];
    for (const tilt of [-0.5, -0.25, 0, 0.25, 0.5]) {
      slope = tilt;
      const set = setOf([samples[0], samples[1], samples.at(-2)], [-0.5, 0], grips.filter((_, k) => k % 2 === (grips.length > 2 ? 1 : 0)));
      for (const base of places) {
        const most = rough.length < 9 ? Infinity : rough[8].cost;
        const found = easiest(set, base, SPINS.filter((_, k) => k % 2 === 0), [0, 0.8], most);
        if (found) { rough.push(found); rough.sort((a, b) => a.cost - b.cost); rough.length = Math.min(9, rough.length); }
      }
    }
    const few = [];
    for (const r of rough) {
      slope = r.slope;
      const found = easiest(setOf(samples, [-0.6, -0.3, 0], grips), r.base, SPINS.filter((_, k) => k % 2 === 0), [0, 0.6, 1.2], few[3]?.cost ?? Infinity);
      if (found) { few.push(found); few.sort((a, b) => a.cost - b.cost); few.length = Math.min(4, few.length); }
    }
    // Then place, slopes, elbows and the turn of the comb in the hand are adjusted together.
    const adjust = (f, most) => {
      const v = [f.base.root.x, f.base.root.z, f.base.root.yaw, f.slope, f.right.roll, f.left.spin, f.left.swivel, f.right.swivel];
      const unit = [0.05, 0.05, 0.12, 0.12, 0.15, 0.25, 0.3, 0.3];
      const bound = [null, null, null, 0.6, 0.8, null, null, null];
      const own = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const list = samples.map((t) => ({ t, tool: blank() }));
      const costOf = (most) => {
        slope = v[3]; roll = v[4]; palm = f.right.palm;
        const stand = barber.base ?? shifted(own, v[0], v[1], v[2]);
        hold.comb = f.left.hold.setSpin(v[5]);
        let cost = 4 * facing(stand);
        for (const { t, tool } of list) {
          tools(t, tool);
          body(buffer, stand, t);
          holdComb(buffer, tool, v[6]);
          holdScissors(buffer, tool, f.right.grip, v[7]);
          figure.applyPose(buffer);
          cost += strain(0) + strain(1) + (Math.max(0, HAIRCUT_LIMITS.apart + 0.02 - roomApart()) / 0.01) ** 2;
          if (cost > most) return Infinity;
        }
        return cost;
      };
      let cost = costOf(Infinity);
      for (let size = 1; size > 0.12;) {
        let moved = false;
        for (let k = barber.base ? 3 : 0; k < 8; k++) for (const way of [size, -size]) {
          const was = v[k];
          v[k] = bound[k] ? clamp(was + way * unit[k], -bound[k], bound[k]) : was + way * unit[k];
          const c = v[k] === was ? Infinity : costOf(cost);
          if (c < cost - 1e-6) { cost = c; moved = true; break; }
          v[k] = was;
        }
        if (!moved) size *= 0.5;
      }
      return cost < most ? { cost, base: barber.base ?? clonePose(shifted(own, v[0], v[1], v[2])), slope: v[3], left: { hold: f.left.hold, spin: v[5], swivel: v[6] }, right: { grip: f.right.grip, swivel: v[7], roll: v[4], palm: f.right.palm } } : null;
    };
    for (const f of few) best = adjust(f, best.cost) ?? best;
    // A bad moment between the samples is added to them, and the best hold adjusted once more.
    for (let k = 0; k < 2 && best.base; k++) {
      const bad = hardest(best).filter((m) => m.strain > 0.8 * HAIRCUT_LIMITS.wrist || m.room < 2 * HAIRCUT_LIMITS.head || m.overlap > -0.006 || m.selfOverlap > -0.002);
      if (!bad.length) break;
      samples.unshift(...bad.map((m) => m.t));
      best = adjust(best, Infinity) ?? best;
    }
  });
  if (!best.base) throw new RangeError('planHaircut: the hands do not reach the head from here');
  hold.comb = best.left.hold.setSpin(best.left.spin);
  roll = best.right.roll;
  palm = best.right.palm;
  slope = best.slope;
  const { base } = best;
  {
    const tool = blank();
    const inner = _m1.copy(headAt).invert().clone();
    const need = path.map((_, i) => {
      tools((i - EDGE) / RATE, tool);
      let gap = Infinity;
      // The still blade, and the other one as far open as it goes.
      for (let k = 0; k <= 13; k++) {
        p.set(0, 0, ((k % 7) / 6) * info.blade);
        if (k > 6) p.applyQuaternion(_q1.setFromAxisAngle(UP, info.half(1, WIDE) - info.half(0, WIDE)));
        p.applyQuaternion(tool.still).add(tool.scissors.position).applyMatrix4(inner);
        gap = Math.min(gap, (p.length() - skin.radius(p.x, p.y, p.z)) * s);
      }
      return Math.max(0, 0.0035 - gap);
    });
    const wide = need.map((_, i) => Math.max(...need.slice(Math.max(0, i - 8), i + 9)));
    push = wide.map((_, i) => { const part = wide.slice(Math.max(0, i - 8), i + 9); return part.reduce((a, b) => a + b, 0) / part.length; });
  }
  // What does not go well from here is said, not hidden.
  const warnings = [];
  if (!figure.dims?.articulated) {
    warnings.push(`${figure.name || 'figure'}: wrists bend further without createFigure(..., { upperBody: 'articulated' })`);
  }
  tryPoses(figure, () => {
    const worst = hardest(best);
    for (const h of [0, 1]) {
      const name = h ? 'left' : 'right';
      if (worst[2 * h + 1].room < HAIRCUT_LIMITS.head) warnings.push(`the ${name} hand has no room beside the head at ${worst[2 * h + 1].t.toFixed(1)} s: choose another phi or a smaller width`);
      if (worst[2 * h].strain > HAIRCUT_LIMITS.wrist) warnings.push(`the ${name} wrist is bent too far at ${worst[2 * h].t.toFixed(1)} s: choose another phi, or a seat that brings the head to the height of the shoulders`);
    }
    if (strokes.some((k) => k.snips.some((t) => pushAt(t) > 0.0052))) warnings.push('the hair stands out too far over the comb: cut lower or choose shorter hair');
    if (roomApart() < HAIRCUT_LIMITS.apart) warnings.push('there is no room to stand here');
  });
  const looks = strokes.filter((k, i) => i + 1 < strokes.length && strokes[i + 1].t - k.t - k.up > 1.6 * pace);

  function sample(t, own = base) {
    tools(t, now);
    const out = body(buffer, own, t);
    holdScissors(out, now, best.right.grip, best.right.swivel);
    holdComb(out, now, best.left.swivel);
    // Eyes on the comb; now and then the head goes to the side to see whether it is even.
    const at = V();
    const other = blank();
    for (const d of [-0.24, -0.12, 0, 0.12, 0.24]) at.addScaledVector(tools(t + 0.08 + d, other).comb.position, 0.2);
    const eye = V(own.root.x, 1.60 * figure.scale, own.root.z);
    const yaw = own.root.yaw || 0;
    const ahead = 0.20 * figure.scale;
    eye.x += Math.sin(yaw) * ahead; eye.z += Math.cos(yaw) * ahead;
    const [dx, dz] = [at.x - eye.x, at.z - eye.z];
    const a = Math.atan2(dx, dz) - yaw;
    out.head.yaw += clamp(0.6 * Math.atan2(Math.sin(a), Math.cos(a)), -0.5, 0.5);
    out.head.pitch += clamp(0.75 * Math.atan2(eye.y - at.y, Math.hypot(dx, dz)) - 0.5 * (out.spine.pitch - own.spine.pitch), -0.1, 0.5);
    for (const [i, k] of looks.entries()) {
      const e = step(t, k.t + k.up + 0.15, k.t + k.up + 0.8) * (1 - step(t, k.t + k.up + 1.2, k.t + k.up + 1.9));
      const side = i % 2 ? -1 : 1;
      out.head.roll += side * 0.13 * e;
      out.spine.roll += side * 0.05 * e;
    }
    const breath = Math.sin((2 * PI * t) / 3.6);
    out.chestLift += 0.004 * figure.scale * breath;
    return out;
  }
  const sounds = strokes.flatMap((k) => [{ kind: 'comb', t: k.t }, ...k.snips.map((t) => ({ kind: 'snip', t }))]);
  return Object.freeze({
    kind: 'haircut', figure, client, scissors, comb, surface: skin, strokes, base, seat, duration: end, grip: best.right.grip, warnings: Object.freeze(warnings), tilt: Object.freeze({ slope: best.slope, roll: best.right.roll, palm: best.right.palm, swivels: [best.right.swivel, best.left.swivel] }), strain: best.cost / samples.length / 2, sounds: Object.freeze(sounds),
    pose: (t, own) => { readHead(); return clonePose(sample(t, own)); },
    state(t) { const o = tools(t, blank()); return { angle: o.angle, off: o.off, join: o.join }; },
    apply(t, { client: sitting = client.base, barber: own = base } = {}) {
      client.figure.applyPose(sitting);
      readHead();
      figure.applyPose(sample(t, own));
      setStageTransform(comb, stage, now.comb.position, now.comb.quaternion);
      scissors.userData.api.open(now.angle);
      setStageTransform(scissors, stage, now.scissors.position, now.scissors.quaternion);
    },
  });
}
const UP = V(0, 1, 0);
const _q1 = Q();

// ── Audit ────────────────────────────────────────────────────────────────────

/**
 * Measures a haircut frame by frame from what is posed: thumb and ring finger in the rings, the comb between the
 * tips, its teeth in the hair and the blades beside them while it is cut, blades and hands off the head, blades that
 * really open and shut, and both wrists. `observe(t)` may replace `plan.apply`. Returns
 * `{ ok, violations, checked, worst }`.
 */
export function auditHaircut(plan, { fps = 60, from = 0, to = plan.duration, observe = null } = {}) {
  const { figure, client, scissors, comb, surface, strokes } = plan;
  const L = HAIRCUT_LIMITS;
  const cut = scissors.userData.info;
  const row = comb.userData.info;
  const violations = new Map();
  const worst = { apart: Infinity, ring: 0, comb: 0, deep: Infinity, off: -Infinity, blades: Infinity, along: 0, head: Infinity, wrist: 0 };
  const checked = { frames: 0, rings: 0, teeth: 0, blades: 0, skin: 0, snips: 0 };
  const add = (code, t, value, limit, message) => {
    const twin = violations.get(code);
    if (!twin) violations.set(code, { code, at: t, value, limit, count: 1, message });
    else { twin.count++; if (Math.abs(value - limit) > Math.abs(twin.value - limit)) Object.assign(twin, { at: t, value, message }); }
  };
  const apply = observe ?? ((t) => plan.apply(t));
  const s = client.figure.dims.scale;
  const frame = [0, 1].map((h) => createHandFrame(figure.arms[h].rig.form));
  const joints = createHandJoints();
  const contact = [0, 0, 0];
  const toHead = new T.Matrix4();
  const [p, q, d] = [V(), V(), V()];
  const angles = { flex: 0, dev: 0, twist: 0, elbow: 0 };
  /** Distance of a stage point to the outside of the dressed head, in metres. */
  const offHead = (v) => { q.copy(v).applyMatrix4(toHead); const l = q.length(); return l > 0.5 ? Infinity : (l - surface.radius(q.x, q.y, q.z)) * s; };
  const toSegment = (v, a, b) => { d.subVectors(b, a); const u = clamp(q.subVectors(v, a).dot(d) / d.lengthSq()); return q.copy(a).addScaledVector(d, u).distanceTo(v); };
  const opened = new Map();
  const [a, b] = [V(), V()];
  restClothes([figure, client.figure], () => {
    for (let f = Math.ceil(from * fps); f <= Math.floor(to * fps); f++) {
    const t = f / fps;
    apply(t);
    figure.root.updateWorldMatrix(true, true);
    client.figure.root.updateWorldMatrix(true, true);
    scissors.updateWorldMatrix(true, true);
    comb.updateWorldMatrix(true, true);
    toHead.copy(client.figure.head.matrixWorld).invert();
    checked.frames++;
    const stroke = strokes.find((k) => t >= k.t && t <= k.t + k.up) ?? null;
    const apart = Math.min(bodyRoom(figure, client.figure), feetRoom(figure, client.figure, plan.seat));
    worst.apart = Math.min(worst.apart, apart);
    if (apart < L.apart) add('BODIES_MEET', t, apart, L.apart, `the two bodies, or the feet and the seat, are ${apart < 0 ? `${(-1000 * apart).toFixed(0)} mm inside each other` : `only ${(1000 * apart).toFixed(0)} mm apart`} at ${t.toFixed(2)} s`);
    for (const h of [0, 1]) {
      const { rig } = figure.arms[h];
      readHandShape(rig.shape, joints, contact);
      solveHandFrame(joints, frame[h]);
      const strain = wristStrain(armAngles(figure, h, angles));
      worst.wrist = Math.max(worst.wrist, strain);
      if (strain > L.wrist) add('WRIST_STRAIN', t, strain, L.wrist, `the ${h ? 'left' : 'right'} wrist is bent beyond its range at ${t.toFixed(2)} s`);
      const mirror = h ? -1 : 1;
      const size = a.setFromMatrixColumn(rig.root.matrixWorld, 0).length();
      const B = frame[h].balls;
      for (let i = 0; i < 80; i++) {
        p.set(B[4 * i] * mirror, B[4 * i + 1], B[4 * i + 2]).applyMatrix4(rig.root.matrixWorld);
        const gap = offHead(p) - B[4 * i + 3] * size;
        checked.skin++;
        worst.head = Math.min(worst.head, gap);
        if (gap < L.head) add('HAND_IN_HEAD', t, gap, L.head, `the ${h ? 'left' : 'right'} hand is ${gap < 0 ? `${(-1000 * gap).toFixed(1)} mm inside` : `only ${(1000 * gap).toFixed(1)} mm off`} the head at ${t.toFixed(2)} s`);
      }
      const at = (digit, k, out) => { const o = digit * 12 + 3 * k; const P = frame[h].points; return out.set(P[o] * mirror, P[o + 1], P[o + 2]).applyMatrix4(rig.root.matrixWorld); };
      if (h === 0) for (const [k, digit, name] of [[0, 3, 'ring finger'], [1, 0, 'thumb']]) {
        const half = scissors.children.find((o) => o.name.endsWith(`.half.${k}`));
        p.fromArray(cut.rings[k]).applyMatrix4(half.matrixWorld);
        const off = Math.min(...[1, 2].map((seg) => toSegment(p, at(digit, seg, a), at(digit, seg + 1, b))));
        checked.rings++;
        worst.ring = Math.max(worst.ring, off);
        if (off > L.ring) add('FINGER_OUT_OF_RING', t, off, L.ring, `the ${name} is ${(1000 * off).toFixed(1)} mm beside the middle of its ring at ${t.toFixed(2)} s`);
      } else {
        // The handle between the tips of thumb and forefinger.
        a.set(-row.row / 2 - row.handle + 0.004, row.grip[1], 0).applyMatrix4(comb.matrixWorld);
        b.set(-row.row / 2, row.grip[1], 0).applyMatrix4(comb.matrixWorld);
        const [from2, to2] = [a.clone(), b.clone()];
        for (const digit of [0, 1]) {
          let gap = Infinity;
          for (let i = 16 * digit; i < 16 * (digit + 1); i++) { p.set(B[4 * i] * mirror, B[4 * i + 1], B[4 * i + 2]).applyMatrix4(rig.root.matrixWorld); gap = Math.min(gap, toSegment(p, from2, to2) - B[4 * i + 3] * size - 0.0055); }
          worst.comb = Math.max(worst.comb, Math.abs(gap));
          if (Math.abs(gap) > L.comb) add('COMB_NOT_HELD', t, gap, L.comb, `${digit ? 'the forefinger' : 'the thumb'} is ${(1000 * gap).toFixed(1)} mm off the comb at ${t.toFixed(2)} s`);
        }
      }
    }
    // The middle of the row of teeth lies in the hair; the head is round, so the ends stand off it.
    if (stroke) {
      let deep = Infinity;
      for (let k = -4; k <= 4; k++) { p.set((k / 8) * row.row, 0, 0).applyMatrix4(comb.matrixWorld); deep = Math.min(deep, offHead(p)); }
      checked.teeth++;
      worst.deep = Math.min(worst.deep, deep);
      worst.off = Math.max(worst.off, deep);
      if (deep < L.teeth[0] || deep > L.teeth[1]) add('COMB_OFF_HAIR', t, deep, deep < 0 ? L.teeth[0] : L.teeth[1], `the teeth of the comb are ${(1000 * Math.abs(deep)).toFixed(1)} mm ${deep < 0 ? 'deep in' : 'off'} the hair at ${t.toFixed(2)} s`);
    }
    const snipping = stroke && t > stroke.snips[0] - 0.05 && t < stroke.snips.at(-1) + 0.05;
    for (const half of scissors.children) if (/\.half\.\d$/.test(half.name)) for (let k = 0; k <= 6; k++) {
      p.set(0, 0, (k / 6) * cut.blade).applyMatrix4(half.matrixWorld);
      const gap = offHead(p);
      checked.blades++;
      worst.blades = Math.min(worst.blades, gap);
      if (gap < L.blades) add('BLADE_IN_HEAD', t, gap, L.blades, `a blade is ${gap < 0 ? `${(-1000 * gap).toFixed(1)} mm inside the hair that stays` : 'too close to the head'} at ${t.toFixed(2)} s`);
      if (snipping && k === 3 && half.name.endsWith('.0')) {
        // Beside the comb: distance of the still blade to the face of the teeth.
        q.copy(p).applyMatrix4(_m1.copy(comb.matrixWorld).invert());
        const side = Math.hypot(Math.max(0, Math.abs(q.x) - row.row / 2), Math.max(0, q.y - 0.004, -q.y - row.teeth), Math.abs(q.z));
        worst.along = Math.max(worst.along, side);
        if (side > L.along) add('BLADES_OFF_COMB', t, side, L.along, `the blades are ${(1000 * side).toFixed(1)} mm off the comb while they cut at ${t.toFixed(2)} s`);
      }
    }
    // The angle between the blades as they are posed.
    const halves = scissors.children.filter((o) => /\.half\.\d$/.test(o.name));
    const open = Math.abs(halves[0].rotation.y - halves[1].rotation.y);
    for (const [i, k] of strokes.entries()) for (const [n, c] of k.snips.entries()) {
      if (Math.abs(t - c) > 0.5 * k.beat) continue;
      const key = `${i}.${n}`;
      const was = opened.get(key) ?? { least: Infinity, most: 0, t: c, all: c - 0.5 * k.beat >= from && c + 0.5 * k.beat <= to };
      was.least = Math.min(was.least, open);
      was.most = Math.max(was.most, open);
      opened.set(key, was);
    }
    }
  });
  for (const k of opened.values()) {
    if (!k.all) continue;
    checked.snips++;
    if (k.least > L.snip[0] || k.most < L.snip[1]) add('NO_SNIP', k.t, k.least, L.snip[0], `the blades go from ${((k.most * 180) / PI).toFixed(0)} to ${((k.least * 180) / PI).toFixed(0)} degrees only at ${k.t.toFixed(2)} s`);
  }
  if (!checked.teeth) add('NOTHING_CHECKED', null, 0, 1, 'no hair is cut in the checked time');
  return { ok: violations.size === 0, violations: [...violations.values()], checked, worst };
}
const _m1 = new T.Matrix4();
