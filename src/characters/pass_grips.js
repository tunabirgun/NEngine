/**
 * Grips for a thing that goes from one hand to another. A grip is given by where the hand comes from, the way
 * its fingers and its palm point; the fingers then close onto the thing with the fitters of `hand_grasp.js`.
 */

import * as T from '../core/three.js';
import { clamp, DEG } from '../core/math.js';
import { gripAperture } from './hand_motion.js';
import { HAND_FORM, HAND_JOINT_LIMITS, clearThumb, createHandFrame, fingertipPadTo, handShapeFromJoints, palmDistanceTo, solveHandFrame } from './hand_model.js';
import { fitCylinderGrasp, fitGrasp, fitPinchGrasp, graspCylinder, graspGap, graspSlab } from './hand_grasp.js';
import { createGripBinding } from './motions.js';
import { handQuat } from './prop_choreography.js';

const deg = (list) => Object.freeze(list.map((v) => v * DEG));
/** Hands of the pass, in joint order: half open after letting go, and cupped to receive. */
export const OPEN_HAND = deg([8, 13, 10, 16, 20, 3, 28, 14, 27, 1, 34, 18, 32, -1, 38, 20, 34, -4, 36, 18, 11]);
const FOLDED = deg([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 46, 0, 62, 32, 50, -3, 60, 30, 0]), THUMB_OUT = deg([-14, 42, -4, -6]), CUPPED = deg([8, 28, 14, 20, 22, 4, 28, 14, 29, 1, 33, 16, 35, -1, 36, 18, 40, -4, 34, 18, 18]);

const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z), Q = () => new T.Quaternion();

/** Lays the thumb on `goal`, facing against `normal`, without entering `solid`; changes `joints`. */
export function layThumb(joints, solid, goal, normal, form = HAND_FORM) {
  const frame = createHandFrame(form), pad = [0, 0, 0], n = normal;
  const miss = () => {
    solveHandFrame(joints, frame); fingertipPadTo(frame, 0, pad);
    return Math.hypot(pad[0] - goal[0], pad[1] - goal[1], pad[2] - goal[2]) + 0.006 * (1 + frame.pads[6] * n[0] + frame.pads[7] * n[1] + frame.pads[8] * n[2]) + 8 * Math.max(0, 0.0003 - graspGap(frame, 0, solid));
  };
  let best = miss();
  for (let step = 14 * DEG; step > 0.1 * DEG; step *= 0.6) for (let round = 0; round < 6; round++) for (let k = 0; k < 4; k++) for (const d of [step, -step]) {
    const was = joints[k]; joints[k] = clamp(was + d, HAND_JOINT_LIMITS[k][0], HAND_JOINT_LIMITS[k][1]);
    const now = miss(); if (now < best) best = now; else joints[k] = was;
  }
  return joints;
}

/**
 * Grip on `prop`, which stands turned by `turn`. In the same axes: `at` is the held point from the origin of the
 * prop, `fingers` and `palm` say where they point, `solid` is what the fingers close on. `seat` is the place of
 * `at` in the hand (metres, right hand, wrist origin, +Z fingers, -Y palm). `thumb: { to, normal }` lays the thumb.
 */
export function gripFrom(figure, hand, prop, turn, { at, fingers, palm, seat, solid, thumb = null, joints = null, kind = 'round', leave = 0.06, away, wide = false, ...fitting }) {
  const s = figure.scale, form = figure.arms[0].rig.form || HAND_FORM, mirror = hand ? -1 : 1, held = handQuat(fingers, palm), back = held.clone().invert(), origin = V(...at);
  const dir = (v) => { const p = V(...v).applyQuaternion(back); return [p.x * mirror, p.y, p.z]; };
  const point = (v) => { const p = V(...v).sub(origin).applyQuaternion(back).divideScalar(s); return [p.x * mirror + seat[0], p.y + seat[1], p.z + seat[2]]; };
  let j, lifted = null, object = null; seat = [...seat];
  // A round thing lies on the palm, not in it, however it crosses the hand.
  if (solid?.radius) for (let n = 0, axis = dir(solid.axis), gap = [0]; n < 4; n++) {
    let least = Infinity;
    for (let k = -0.05; k <= 0.051; k += 0.01) { palmDistanceTo(form, OPEN_HAND, seat.map((v, i) => v + axis[i] * k), 0, gap); least = Math.min(least, gap[0] - solid.radius / s); }
    if (least > 0.001) break;
    seat[1] -= 0.0015 - least;
  }
  if (joints) j = Float64Array.from(joints);
  else {
    // Closed on the thing; the ball of the thumb may not sink into it, then the hand sits farther off.
    for (let n = 0; n < 5; n++) {
      object = solid.radius ? graspCylinder({ center: point(solid.center), axis: dir(solid.axis), radius: solid.radius / s, half: solid.half / s })
        : graspSlab({ center: point(solid.center), normal: dir(solid.normal), axis: dir(solid.axis), size: solid.size.map((v) => v / s) });
      j = Float64Array.from(fitGrasp(object, { figure, rest: OPEN_HAND, ...(thumb ? { thumb: 'rest' } : {}), ...fitting }).shape.joints);
      const sunk = solid.radius ? graspGap(solveHandFrame(j, createHandFrame(form)), 0, object) : 0;
      if (sunk > (solid.radius > 0.045 ? 0.004 : -0.012)) break;
      seat[1] -= Math.max(0.003, -sunk);
    }
    // A finger that finds nothing to touch stays half open beside the others.
    const frame = solveHandFrame(j, createHandFrame(form));
    for (const d of fitting.digits ?? [1, 2, 3, 4]) if (graspGap(frame, d, object) > 0.012 || j[4 * d] + j[4 * d + 2] > 140 * DEG) for (let k = 4 * d; k < 4 * d + 4; k++) j[k] = OPEN_HAND[k];
    if (thumb) {
      layThumb(j, object, point(thumb.to), dir(thumb.normal), form);
      lifted = Array.from(layThumb(Float64Array.from(j), object, point(list(mix([thumb.to, 1], [thumb.normal, 0.02]))), dir(thumb.normal), form).subarray(0, 4));
    }
  }
  if (wide) {
    const pad = [0, 0, 0], tip = [0, 0, 0], frame = createHandFrame(form), axis = V(...object.axis); solveHandFrame(j, frame); fingertipPadTo(frame, 0, pad); fingertipPadTo(frame, 1, tip);
    const off = V(...pad).sub(V(...object.center)), out = list(off.addScaledVector(axis, -off.dot(axis)).normalize().add(V(...pad).sub(V(...tip)).normalize()).normalize());
    // Off the thing if the thumb has room there, else out to the side.
    const tries = [layThumb(Float64Array.from(j), object, pad.map((v, i) => v + 0.022 * out[i]), out, form), ...[0.35, 0.6].map((w) => j.map((v, i) => (i < 4 ? v + (THUMB_OUT[i] - v) * w : v)))];
    tries.forEach((t) => clearThumb(t, form));
    lifted = Array.from((tries.find((t) => gripAperture({ joints: t }) > gripAperture({ joints: j }) - 0.004) ?? tries[1]).subarray(0, 4));
  }
  // Joints of the five digits, from the wrist, to keep the fingers of two hands apart.
  const bones = Array.from(solveHandFrame(j, createHandFrame(form)).points, (v, i) => (i % 3 ? v : v * mirror) * s);
  const node = turn.clone().invert(), local = origin.clone().applyQuaternion(node).divide(prop.scale), frame = { node: prop, origin: local.toArray(), radius: solid?.radius ?? 0.01, name: kind };
  const toHand = node.clone().multiply(held), hold = { prop, hand, frame, at: local, shape: handShapeFromJoints(j, seat), kind, bones, leave, wide, lifted, spread: wide ? THUMB_OUT : lifted, idle: kind === 'dish' ? [3, 4] : [], solid: object, exit: V(...away).applyQuaternion(back).normalize(), role: true, spin: 0, toHand, toProp: toHand.clone().invert(), setSpin: () => hold };
  hold.attach = createGripBinding(figure, hand, prop, frame);
  return hold;
}

// ── Roles ────────────────────────────────────────────────────────────────────
// Real pairs do not hold a thing alike: one hand drapes over it or pinches
// it from above, the other opens underneath and closes round the free part, close by and at another angle.
// Axes of the pass: +X from the giver to the taker, +Y up, +Z to the right of the giver.

const UP = Object.freeze([0, 1, 0]), turnBy = (axis, a) => Q().setFromAxisAngle(V(...axis), a), list = (v) => [v.x, v.y, v.z];
const mix = (...parts) => { const out = V(); for (const [v, k] of parts) out.addScaledVector(Array.isArray(v) ? V(...v) : v, k); return out; };
const heading = (a) => V(Math.cos(a), 0, Math.sin(a)), ROUND_ABOUT = Array.from({ length: 12 }, (_, i) => 30 * i);

/** Origin and axes of a grip anchor in the axes of the prop, in metres. */
function anchorIn(prop, frame) {
  const at = V(...frame.origin), y = V(...frame.y), z = V(...frame.z);
  for (let o = frame.node; o && o !== prop; o = o.parent) { at.applyQuaternion(o.quaternion).add(o.position); y.applyQuaternion(o.quaternion); z.applyQuaternion(o.quaternion); }
  return { at: at.multiply(prop.scale), y, z, radius: frame.radius, pose: frame.handPose };
}

/** Palm for fingers along `f` on a face with the outward normal `n`, rolled so that the thumb side comes up. */
const palmOver = (f, n, roll, hand) => mix([n, Math.cos(roll)], [V().crossVectors(n, f).normalize(), Math.sin(roll) * (hand ? -1 : 1)]);

/** Half width of `prop` round the vertical through `at`, near height `h`, in metres; where a hand goes that no anchor names. */
function girthAt(prop, at, h, fallback) {
  let r = 0; const p = V(), toProp = new T.Matrix4(), own = new T.Matrix4();
  prop.updateWorldMatrix(true, true); own.copy(prop.matrixWorld).invert();
  prop.traverse((o) => {
    const list = o.isMesh && o.geometry?.attributes?.position; if (!list) return;
    toProp.multiplyMatrices(own, o.matrixWorld);
    for (let i = 0; i < list.count; i++) { p.fromBufferAttribute(list, i).applyMatrix4(toProp).multiply(prop.scale); if (Math.abs(p.y - h) < 0.03) r = Math.max(r, Math.hypot(p.x - at.x, p.z - at.z)); }
  });
  return r > 0.004 && r < 0.09 ? r : fallback;
}

function roundRoles({ gig, tak, box, spill, sides, add, yaw, around }) {
  const lo = box.min.y, tall = box.max.y - lo, small = tall < 0.15, long = tall > 0.6;
  let hg = gig.at.y, ht = tak.at.y, rg = gig.radius, rt = tak.radius;
  if (Math.abs(hg - ht) < 0.055) { hg = lo + tall * (small ? 0.74 : 0.68); ht = lo + tall * (small ? 0.34 : 0.27); rg = girthAt(gig.prop, gig.at, hg, rg); rt = girthAt(gig.prop, gig.at, ht, rt); }
  const grip = (who, h, r, phi, over) => {
    const hand = who.hand, slope = (over ? (long ? -14 : -34) : 3) * DEG, roll = (over ? -10 : long ? 16 : 30) * DEG, f = mix([heading(phi + yaw), Math.cos(slope)], [UP, Math.sin(slope)]);
    const side = V().crossVectors(V(...UP), f).normalize().multiplyScalar(hand ? -1 : 1), rise = V(...UP).addScaledVector(f, -f.y).normalize(), palm = mix([side, Math.cos(roll)], [rise, Math.sin(roll)]);
    return add(who, { at: [who.at.x, h, who.at.z], fingers: list(f), palm: list(palm), seat: [0, -0.024 - r / who.figure.scale, 0.088], solid: { center: [who.at.x, h, who.at.z], axis: UP, radius: r, half: 0.25 }, digits: small ? (over ? [1, 2, 3] : [1, 2, 3, 4]) : [1, 2, 3, 4], curl: 22, away: list(over ? mix([palm, -1], [f, -0.35], [UP, 0.15]) : mix([f, -0.6], [palm, -0.9])), leave: over ? 0.085 : 0.07, wide: true });
  };
  const over = hg >= ht, tilt = spill ? [0] : [over ? 17 : -9, over ? 9 : -4];
  return { mid: V(gig.at.x, 0.5 * (hg + ht), gig.at.z), lifts: [-0.12, -0.06, 0], turns: tilt.map((a) => turnBy([0, 0, 1], (long ? 0.5 : 1) * a * DEG)), base: Q(),
    giver: () => [20, 34, 6].map((a) => grip(gig, hg, rg, -a * DEG * sides[0], over)),
    taker: (held) => { const h = held && Math.abs(held.y - ht) < 0.055 ? held.y + (held.y > lo + tall / 2 ? -1 : 1) * Math.min(0.11, tall * 0.42) : ht, r = h === ht ? rt : girthAt(gig.prop, gig.at, h, rt); return (around ? ROUND_ABOUT : [34, 18, 50, 66, 2]).map((a) => grip(tak, h, r, Math.PI + a * DEG * sides[1], h > (held ? held.y : hg))); } };
}

function dishRoles({ gig, tak, box, sides, add, yaw, around }) {
  const rim = Math.hypot(gig.at.x, gig.at.z), y = gig.at.y, deep = y - box.min.y;
  const grip = (who, f, d, giver) => {
    // The fingers carry the dish by its foot; what lies above their plane is in the way of every one of them.
    const into = d.clone().negate(), th = deep + 0.003;
    return add(who, { kind: 'dish', at: list(mix([d, rim], [UP, y])), fingers: list(f), palm: list(palmOver(f, V(...UP), (giver ? 60 : 8) * DEG, who.hand)), seat: giver ? [0.016, -0.050, 0.101] : [0.006, -0.044, 0.092],
      solid: { center: [0, y + 0.001 - th / 2, 0], axis: list(into), normal: UP, size: [rim * 2.1, rim * 2.1, th] }, ...(giver ? { digits: [1, 2], rest: FOLDED } : {}), curl: giver ? 40 : 28, arch: 14,
      thumb: { to: list(mix([d, rim * 0.96], [UP, y + 0.0025])), normal: UP }, away: list(giver ? mix([heading(yaw + 0.25 * sides[1]), -1], [UP, 0.05]) : mix([d, 1], [UP, -0.45])), leave: 0.06 });
  };
  return { mid: V(0, y, 0), turns: [Q()], base: Q(),
    // Two hands under one small dish leave each other room only so: the giver at the outer side, the taker
    // opposite, with the fingers of both slanting inward (searched over all their angles).
    giver: () => [24, 14, 34].map((a) => grip(gig, heading(yaw - a * DEG * sides[0]), heading(yaw - 45 * DEG * sides[0]).negate(), true)),
    taker: () => (around ? ROUND_ABOUT : [0]).flatMap((k) => [38, 28, 48].map((a) => grip(tak, heading(yaw + Math.PI + (k + a) * DEG * sides[1]).setY(-0.1).normalize(), heading(yaw + Math.PI + k * DEG * sides[1]).negate(), false))) };
}

function sheetRoles({ gig, tak, e, n, a, half, mid, sides, spill, rise, add, around }) {
  const grip = (who, u, w, hu, s, swing, roll) => {
    const f = mix([u, -Math.cos(swing)], [w, Math.sin(swing)]), at = mix([mid, 1], [u, hu], [w, s]), into = u.clone().negate();
    return add(who, { kind: 'sheet', at: list(at), fingers: list(f), palm: list(palmOver(f, n, roll * DEG, who.hand)), seat: [0.004, -0.038 - Math.max(0.006, half.n), 0.080],
      solid: { center: list(mix([at, 1], [into, 0.08])), axis: list(into), normal: list(n), size: [0.16, 0.22, 2 * half.n] }, curl: 38, arch: 12, thumb: { to: list(mix([at, 1], [into, 0.026], [n, half.n])), normal: list(n) }, away: list(mix([u, 1], [n, -0.15])), leave: 0.105 });
  };
  const back = Q().setFromRotationMatrix(new T.Matrix4().makeBasis(e, n, V().crossVectors(e, n))).invert(), base = Q().setFromRotationMatrix(new T.Matrix4().makeBasis(V(-1, 0, 0), V(0, 1, 0), V(0, 0, -1))).multiply(back);
  const outer = (side) => a.clone().multiplyScalar(Math.sign(a.clone().applyQuaternion(base).z) * side);
  const tilts = spill ? [0] : [rise ? rise * 16 * DEG : -11 * DEG], turns = tilts.flatMap((p) => [20, 32, 44].map((yaw) => turnBy(UP, yaw * DEG * sides[0]).multiply(turnBy([0, 0, 1], p)).multiply(turnBy([1, 0, 0], spill ? 0 : 6 * DEG * sides[0])).multiply(base)));
  return { mid, turns, base,
    // Along its edge toward the own outer side; the taker comes in at the long side that lies there, near the
    // giver's hand and not at the far end. Both hands slant toward their own forearms.
    giver: () => [[0.1, 0], [0.2, 0.25]].map(([k, swing]) => grip(gig, e, outer(sides[0]), half.e, k * half.a, swing, 27)),
    taker: (held) => (around ? [outer(1), outer(-1)] : [outer(sides[1])]).flatMap((u) => [0.25, 0, -0.25, -0.5].map((k) => [u, e, half.a, k * half.e]))
      .filter(([u, w, hu, s]) => mix([mid, 1], [u, hu], [w, s]).distanceTo(held) > 0.08).flatMap(([u, w, hu, s]) => (around ? [0, 0.45, -0.45] : [0.2, 0.5, 0.8]).map((swing) => grip(tak, u, w, hu, s, swing, 24))) };
}

function smallRoles({ gig, tak, e, n, half, mid, sides, add }) {
  // It hangs from thumb and fingertips over the open palm, is let down into it and falls over across the fingers, which close on it.
  const f = V(0.95, -0.30, 0), palm = V(-0.30, -0.95, 0), held = handQuat(list(f), list(palm)), fit = fitPinchGrasp({ thickness: Math.max(0.002, 2 * half.n), style: 'chuck', offset: 0.002, figure: gig.figure }), m = gig.hand ? -1 : 1;
  const face = V(fit.object.normal[0] * m, fit.object.normal[1], fit.object.normal[2]).applyQuaternion(held).normalize(), plumb = Q().setFromUnitVectors(face, V(face.x, 0, face.z).normalize()), top = V(0, 1, 0);
  f.applyQuaternion(plumb); palm.applyQuaternion(plumb); face.applyQuaternion(plumb);
  const roll = Q().setFromAxisAngle(face, 42 * DEG * m * (face.x > 0 ? 1 : -1)); f.applyQuaternion(roll); palm.applyQuaternion(roll);
  const own = Q().setFromRotationMatrix(new T.Matrix4().makeBasis(e, n, V().crossVectors(e, n))).invert(), hang = Q().setFromRotationMatrix(new T.Matrix4().makeBasis(top, face, V().crossVectors(top, face))).multiply(own);
  const place = (k) => list(mix([mid, 1], [e, k]).applyQuaternion(hang));
  const fist = fitCylinderGrasp({ radius: Math.max(0.0055, half.n), figure: tak.figure }), bar = fist.object, inFist = bar.center.map((v, i) => v - bar.axis[i] * half.e / tak.figure.scale);
  return { mid: mix([mid, 1], [e, -half.e]), lifts: [-0.12, -0.07, -0.02], base: hang, turns: [16, 30, 44].map((a) => turnBy(UP, a * DEG * sides[0]).multiply(hang)),
    giver: () => [add(gig, { kind: 'small', at: place(half.e - 0.006), fingers: list(f), palm: list(palm), seat: fit.shape.contact, joints: fit.shape.joints, away: [-0.45, 0.8, 0], leave: 0.05 }, hang)],
    taker: () => Array.from({ length: 18 }, (_, i) => heading(i * 20 * DEG)).map((d) => {
      const g = { kind: 'small', at: place(-half.e), fingers: [d.x, 0.10, d.z], palm: [0, 1, 0], seat: inFist, joints: CUPPED, away: [-d.x * 0.6, -0.8, -d.z * 0.6], leave: 0.05 }, hold = add(tak, g, hang);
      const grown = handQuat(g.fingers, g.palm), over = V(bar.axis[0] * (tak.hand ? -1 : 1), bar.axis[1], bar.axis[2]).applyQuaternion(grown), flat = V(0, 1, 0).addScaledVector(over, -over.y).normalize(), [lie] = [1, -1].map((k) => Q().setFromRotationMatrix(new T.Matrix4().makeBasis(over, flat.clone().multiplyScalar(k), V().crossVectors(over, flat).multiplyScalar(k))).multiply(own)).sort((p, q) => p.angleTo(hang) - q.angleTo(hang)), rest = gripFrom(tak.figure, tak.hand, tak.prop, lie, { ...g, at: list(mix([mid, 1], [e, -half.e]).applyQuaternion(lie)), joints: fist.shape.joints });
      return Object.assign(hold, { rest, lie });
    }) };
}

/**
 * Hands for passing `prop`: `null` for a thing that offers only its own two handles. Otherwise the ways to turn it
 * in the axes of the pass, how it stands at rest (`base`), the point the hands meet round (`mid`) and the grips of both,
 * `taker(held)` clear of the point where the giver holds it. `yaw` is how far a round thing already stands turned,
 * `around` asks for the taker's hand from every side. `rise` is 1 when it goes up to a standing person.
 */
export function passRoles({ prop, box, giver, taker, spill = false, rise = 0, yaw = 0, around = false }) {
  const own = { prop, ...giver, ...anchorIn(prop, giver.frame) }, other = { prop, ...taker, ...anchorIn(prop, taker.frame) }, size = box.getSize(V()).multiply(prop.scale), wide = (v) => Math.abs(size.x * v.x) + Math.abs(size.y * v.y) + Math.abs(size.z * v.z);
  const bounds = { min: box.min.clone().multiply(prop.scale), max: box.max.clone().multiply(prop.scale) }, sides = [giver.hand ? -1 : 1, taker.hand ? 1 : -1], add = (who, g, turn = Q()) => gripFrom(who.figure, who.hand, prop, turn, g);
  const common = { gig: own, tak: other, box: bounds, spill, sides, rise, add, yaw, around };
  if (own.pose === 'book_hold' || own.pose === 'pinch') {
    const e = own.z, a = own.y, n = V().crossVectors(a, e).normalize();
    if (wide(a) < wide(n) && Math.abs(a.y) > 0.9) return { kind: 'dish', ...dishRoles(common) };
    if (n.y < -0.01) n.negate();
    const half = { e: wide(e) / 2, a: wide(a) / 2, n: Math.max(own.radius, 0.0008) }, mid = own.at.clone().addScaledVector(e, -half.e);
    mid.addScaledVector(a, bounds.min.clone().add(bounds.max).multiplyScalar(0.5).sub(mid).dot(a));
    const kind = Math.max(wide(e), wide(a)) < 0.14 ? 'small' : 'sheet';
    return { kind, ...(kind === 'small' ? smallRoles : sheetRoles)({ ...common, e, n, a, half, mid }) };
  }
  if (own.y.y ** 2 > 0.9 && other.y.y ** 2 > 0.9 && Math.hypot(own.at.x - other.at.x, own.at.z - other.at.z) < 0.02 && own.radius < 0.06) return { kind: 'round', ...roundRoles(common) };
  return null;
}
