/**
 * Grips for a thing that goes from one hand to another. A grip is given by where the hand comes from, the way
 * its fingers and its palm point; the fingers then close onto the thing with the fitters of `hand_grasp.js`.
 */

import * as T from '../core/three.js';
import { clamp, DEG } from '../core/math.js';
import { gripAperture } from './hand_motion.js';
import { HAND_FORM, HAND_JOINT_LIMITS, clampHandJoints, clearThumb, createHandFrame, fingertipPadTo, handShapeFromJoints, palmDistanceTo, solveHandFrame } from './hand_model.js';
import { fitGrasp, fitPinchGrasp, graspCylinder, graspGap, graspSlab } from './hand_grasp.js';
import { createGripBinding } from './motions.js';
import { handQuat } from './prop_choreography.js';

const deg = (list) => Object.freeze(list.map((v) => v * DEG));
/** Hands of the pass, in joint order: half open after letting go, and cupped to receive. */
export const OPEN_HAND = deg([8, 13, 10, 16, 20, 3, 28, 14, 27, 1, 34, 18, 32, -1, 38, 20, 34, -4, 36, 18, 11]);
const FOLDED = deg([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 46, 0, 62, 32, 50, -3, 60, 30, 0]);
const THUMB_OUT = deg([-14, 42, -4, -6]);
const CUPPED = deg([8, 28, 14, 20, 22, 4, 28, 14, 29, 1, 33, 16, 35, -1, 36, 18, 40, -4, 34, 18, 18]);

const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z), Q = () => new T.Quaternion();

/**
 * Lays the thumb on `goal`, facing against `normal`, without entering `solid`.
 * Records `{ dist, normalErr, gap, pad, ok }` on `layThumb.lastMiss`; throws if `strict` and the pad misses.
 */
export function layThumb(joints, solid, goal, normal, form = HAND_FORM, { strict = false, maxMiss = 0.015, maxGap = 0.0025 } = {}) {
  const frame = createHandFrame(form), pad = [0, 0, 0], n = normal;
  const miss = (j) => {
    solveHandFrame(j, frame); fingertipPadTo(frame, 0, pad);
    const dx = pad[0] - goal[0], dy = pad[1] - goal[1], dz = pad[2] - goal[2];
    const nErr = dx * n[0] + dy * n[1] + dz * n[2];
    const tSq = Math.max(0, dx * dx + dy * dy + dz * dz - nErr * nErr);
    return Math.abs(nErr - 0.0005) * 3.0 + 18 * Math.max(0, -0.002 - nErr) + Math.sqrt(tSq) * 0.70 + 0.007 * (1 + frame.pads[6] * n[0] + frame.pads[7] * n[1] + frame.pads[8] * n[2]) + 45 * Math.max(0, 0.0003 - graspGap(frame, 0, solid));
  };
  const seeds = solid?.radius
    ? [Array.from(joints.subarray(0, 4))]
    : [
      Array.from(joints.subarray(0, 4)),
      [-32 * DEG, 46 * DEG, 42 * DEG, 12 * DEG],
      [-20 * DEG, 44 * DEG, 44 * DEG, 22 * DEG],
      [4 * DEG, 38 * DEG, 36 * DEG, 16 * DEG],
      [35 * DEG, 26 * DEG, 12 * DEG, 12 * DEG],
      [45 * DEG, 16 * DEG, 6 * DEG, -12 * DEG],
    ];
  let bestAll = Infinity, bestJ = null;
  const work = Float64Array.from(joints);
  for (const seed of seeds) {
    for (let k = 0; k < 4; k++) work[k] = clamp(seed[k], HAND_JOINT_LIMITS[k][0], HAND_JOINT_LIMITS[k][1]);
    let best = miss(work);
    for (let step = 14 * DEG; step > 0.1 * DEG; step *= 0.6) for (let round = 0; round < 6; round++) for (let k = 0; k < 4; k++) for (const d of [step, -step]) {
      const was = work[k]; work[k] = clamp(was + d, HAND_JOINT_LIMITS[k][0], HAND_JOINT_LIMITS[k][1]);
      const now = miss(work); if (now < best) best = now; else work[k] = was;
    }
    if (best < bestAll) { bestAll = best; bestJ = Array.from(work.subarray(0, 4)); }
  }
  for (let k = 0; k < 4; k++) joints[k] = bestJ[k];
  solveHandFrame(joints, frame); fingertipPadTo(frame, 0, pad);
  const dx = pad[0] - goal[0], dy = pad[1] - goal[1], dz = pad[2] - goal[2];
  const normalErr = dx * n[0] + dy * n[1] + dz * n[2];
  const dist = Math.hypot(dx, dy, dz);
  const gap = graspGap(frame, 0, solid);
  const ok = Math.abs(normalErr) <= 0.004 && dist <= maxMiss && gap >= -0.0005 && gap <= maxGap;
  layThumb.lastMiss = { dist, normalErr, gap, pad: [...pad], ok };
  if (strict && !ok) {
    throw new RangeError(`layThumb: thumb missed target (dist ${(dist * 1000).toFixed(1)} mm, normalErr ${(normalErr * 1000).toFixed(1)} mm, gap ${(gap * 1000).toFixed(2)} mm)`);
  }
  return joints;
}
layThumb.lastMiss = { dist: 0, normalErr: 0, gap: 0, pad: [0, 0, 0], ok: true };

/**
 * Grip on `prop`, which stands turned by `turn`. In the same axes: `at` is the held point from the origin of the
 * prop, `fingers` and `palm` say where they point, `solid` is what the fingers close on. `seat` is the place of
 * `at` in the hand (metres, right hand, wrist origin, +Z fingers, -Y palm). `thumb: { to, normal }` lays the thumb.
 */
export function gripFrom(figure, hand, prop, turn, { at, fingers, palm, seat, solid, thumb = null, joints = null, kind = 'round', leave = 0.06, away, wide = false, palmClear = 0.0084, ...fitting }) {
  const s = figure.scale, form = figure.arms[0].rig.form || HAND_FORM, mirror = hand ? -1 : 1, held = handQuat(fingers, palm), back = held.clone().invert(), origin = V(...at);
  const dir = (v) => { const p = V(...v).applyQuaternion(back); return [p.x * mirror, p.y, p.z]; };
  const point = (v) => { const p = V(...v).sub(origin).applyQuaternion(back).divideScalar(s); return [p.x * mirror + seat[0], p.y + seat[1], p.z + seat[2]]; };
  let j, lifted = null, object = null, thumbInfo = null; seat = [...seat];
  // A round thing or flat slab lies on the palm, not in it, however it crosses or rolls across the hand.
  const clearSlabPalm = () => {
    if (!solid?.normal || !solid?.size) return;
    const gap = [0];
    for (let iter = 0; iter < 8; iter++) {
      const cL = point(solid.center), nL = dir(solid.normal), aL = dir(solid.axis);
      const wL = [nL[1] * aL[2] - nL[2] * aL[1], nL[2] * aL[0] - nL[0] * aL[2], nL[0] * aL[1] - nL[1] * aL[0]];
      const hA = 0.5 * solid.size[0] / s, hW = 0.5 * solid.size[1] / s, hT = 0.5 * solid.size[2] / s;
      let least = Infinity;
      for (const u of [-1.0, -0.85, -0.65, -0.4, -0.15, 0.1]) for (const v of [-0.5, -0.25, 0, 0.25, 0.5]) {
        const px = cL[0] + aL[0] * u * hA + wL[0] * v * hW - nL[0] * hT;
        const py = cL[1] + aL[1] * u * hA + wL[1] * v * hW - nL[1] * hT;
        const pz = cL[2] + aL[2] * u * hA + wL[2] * v * hW - nL[2] * hT;
        if (Math.abs(px) > 0.046 || pz < -0.015 || pz > 0.095) continue;
        palmDistanceTo(form, OPEN_HAND, [px, py, pz], 0, gap);
        if (gap[0] < least) least = gap[0];
      }
      if (least >= palmClear) break;
      seat[1] -= (palmClear + 0.0004 - least);
    }
  };
  if (solid?.radius) for (let n = 0, axis = dir(solid.axis), gap = [0]; n < 4; n++) {
    let least = Infinity;
    for (let k = -0.05; k <= 0.051; k += 0.01) { palmDistanceTo(form, OPEN_HAND, seat.map((v, i) => v + axis[i] * k), 0, gap); least = Math.min(least, gap[0] - solid.radius / s); }
    if (least > 0.0025) break;
    seat[1] -= 0.003 - least;
  } else clearSlabPalm();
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
      const thumbGoal = point(thumb.to);
      layThumb(j, object, thumbGoal, dir(thumb.normal), form);
      thumbInfo = { ...layThumb.lastMiss };
      const liftedJ = layThumb(Float64Array.from(j), object, point(list(mix([thumb.to, 1], [thumb.normal, 0.022]))), dir(thumb.normal), form);
      // If the thumb is already near its abduction limit on a thick book, open the thumb outward so release always clears >= 12 mm.
      if (gripAperture({ joints: liftedJ }) - gripAperture({ joints: j }) < 0.014) {
        const alt = Float64Array.from(j);
        for (let step = 0; step < 3 && gripAperture({ joints: alt }) - gripAperture({ joints: j }) < 0.018; step++) {
          alt[0] = clamp(alt[0] - 5 * DEG, HAND_JOINT_LIMITS[0][0], HAND_JOINT_LIMITS[0][1]);
          alt[2] = clamp(alt[2] - 7 * DEG, HAND_JOINT_LIMITS[2][0], HAND_JOINT_LIMITS[2][1]);
          alt[3] = clamp(alt[3] - 10 * DEG, HAND_JOINT_LIMITS[3][0], HAND_JOINT_LIMITS[3][1]);
        }
        clearThumb(alt, form);
        lifted = Array.from(alt.subarray(0, 4));
      } else {
        lifted = Array.from(liftedJ.subarray(0, 4));
      }
    }
  }
  if (wide && object) {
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
  const toHand = node.clone().multiply(held), hold = { prop, hand, frame, at: local, shape: handShapeFromJoints(j, seat), kind, bones, leave, wide, lifted, spread: wide ? THUMB_OUT : lifted, idle: kind === 'dish' ? [3, 4] : [], solid: object, thumbMiss: thumbInfo, exit: V(...away).applyQuaternion(back).normalize(), role: true, spin: 0, toHand, toProp: toHand.clone().invert(), setSpin: () => hold };
  hold.attach = createGripBinding(figure, hand, prop, frame);
  return hold;
}

/** Rotates an already-fitted grip by `+deltaYaw` in `heading(a)` convention (which is `-deltaYaw` about `+Y`). */
function rotateGripY(baseHold, deltaYaw, { moveAnchor = false, cx = 0, cz = 0, turn = null } = {}) {
  if (Math.abs(deltaYaw) < 1e-6) return baseHold;
  const qRot = turnBy(UP, -deltaYaw);
  const qLocal = turn ? turn.clone().invert().multiply(qRot).multiply(turn) : qRot;
  const newToHand = qLocal.clone().multiply(baseHold.toHand);
  let at = baseHold.at;
  let frame = baseHold.frame;
  let attach = baseHold.attach;
  if (moveAnchor) {
    const ox = baseHold.at.x * baseHold.prop.scale.x - cx;
    const oz = baseHold.at.z * baseHold.prop.scale.z - cz;
    if (Math.hypot(ox, oz) > 1e-4) {
      const rotated = V(ox, 0, oz).applyQuaternion(qLocal);
      at = V((cx + rotated.x) / baseHold.prop.scale.x, baseHold.at.y, (cz + rotated.z) / baseHold.prop.scale.z);
      frame = { ...baseHold.frame, origin: at.toArray() };
      attach = baseHold.attach ? createGripBinding(baseHold._figure, baseHold.hand, baseHold.prop, frame) : null;
    }
  }
  const hold = {
    ...baseHold,
    at,
    frame,
    attach,
    toHand: newToHand,
    toProp: newToHand.clone().invert(),
  };
  hold.setSpin = () => hold;
  return hold;
}

// ── Roles ────────────────────────────────────────────────────────────────────
// Real pairs do not hold a thing alike: one hand takes the lower body to expose the upper half,
// or pinches a tiny item from above, while the other opens underneath or takes the free end,
// close by and at an angle with relaxed wrists.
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
    for (let i = 0; i < list.count; i++) { p.fromBufferAttribute(list, i).applyMatrix4(toProp).multiply(prop.scale); if (Math.abs(p.y - h) < 0.045) r = Math.max(r, Math.hypot(p.x - at.x, p.z - at.z)); }
  });
  return r > 0.004 && r < 0.09 ? r : fallback;
}

function roundRoles({ gig, tak, box, spill, rise, sides, add, yaw, around }) {
  const lo = box.min.y, tall = box.max.y - lo, small = tall < 0.15, long = tall > 0.6;
  let hg = gig.at.y, ht = tak.at.y, rg = gig.radius, rt = tak.radius;
  const minSep = small ? 0.036 : 0.055;
  if (Math.abs(hg - ht) < minSep) {
    // Giver holds lower third so the upper half is open and unobstructed for the receiver.
    hg = lo + tall * (small ? 0.30 : 0.34);
    ht = lo + tall * (small ? 0.76 : 0.78);
    rg = girthAt(gig.prop, gig.at, hg, rg);
    rt = girthAt(gig.prop, gig.at, ht, rt);
  }
  const makeRoundFamily = (who, h, r, over, phis, slopeRolls) => {
    const out = [];
    for (const [slopeDeg, rollDeg] of slopeRolls) {
      const slope = slopeDeg * DEG, roll = rollDeg * DEG;
      const basePhi = phis[0];
      const f = mix([heading(basePhi + yaw), Math.cos(slope)], [UP, Math.sin(slope)]);
      const side = V().crossVectors(V(...UP), f).normalize().multiplyScalar(who.hand ? -1 : 1);
      const riseV = V(...UP).addScaledVector(f, -f.y).normalize();
      const palm = mix([side, Math.cos(roll)], [riseV, Math.sin(roll)]);
      const base = add(who, {
        at: [who.at.x, h, who.at.z],
        fingers: list(f),
        palm: list(palm),
        seat: [0, -0.024 - r / who.figure.scale, 0.088],
        solid: { center: [who.at.x, h, who.at.z], axis: UP, radius: r, half: 0.25 },
        digits: small ? (over ? [1, 2, 3] : [1, 2, 3, 4]) : [1, 2, 3, 4],
        curl: 22,
        away: list(over ? mix([palm, -0.85], [f, -0.55], [UP, 0.08]) : mix([f, -0.6], [palm, -0.9])),
        leave: over ? 0.08 : 0.07,
        wide: true,
      });
      base._figure = who.figure;
      for (const phi of phis) out.push(rotateGripY(base, phi - basePhi));
    }
    return out;
  };
  const over = hg >= ht;
  // Natural gentle slopes & forearm rolls keep wrists straight across standing, seated, and short figures.
  const giverSR = over
    ? (long ? [[-12, -8], [-2, 6]] : rise < 0 ? [[-34, -4], [-22, 4], [-10, 12], [0, 18]] : [[-18, -4], [-6, 8], [6, 16]])
    : (rise < 0 ? [[-34, 0], [-22, 8], [-10, 16], [2, 22]] : [[-8, 10], [2, 18], [12, 26]]);
  const takerSRFor = (tOver) => (tOver
    ? (rise < 0 ? [[32, 22], [20, 16], [8, 8], [-4, 2]] : long ? [[-12, -6], [0, 6]] : [[-18, -6], [-6, 6], [6, 16], [16, 22]])
    : (rise > 0 ? [[-12, 10], [0, 18], [10, 24]] : [[-8, 10], [2, 18], [12, 26]]));
  const gPhis = [-42, -28, -14, 0, 14, 28].map((a) => -a * DEG * sides[0]);
  const tPhis = (around ? ROUND_ABOUT : [-14, 2, 18, 34, 50, 66]).map((a) => Math.PI + a * DEG * sides[1]);
  const tilt = spill ? [0] : [0, over ? 10 : -7];
  return {
    mid: V(gig.at.x, 0.5 * (hg + ht), gig.at.z),
    lifts: rise < 0 ? [-0.24, -0.16, -0.08, 0.0] : [-0.12, -0.05, 0.02, 0.09],
    turns: tilt.map((a) => turnBy([0, 0, 1], (long ? 0.5 : 1) * a * DEG)),
    base: Q(),
    giver: () => makeRoundFamily(gig, hg, rg, over, gPhis, giverSR),
    taker: (held) => {
      const h = held && Math.abs(held.y - ht) < minSep
        ? clamp(held.y + (held.y > lo + tall / 2 ? -1 : 1) * Math.min(0.11, tall * 0.44), lo + tall * 0.20, lo + tall * 0.86)
        : ht;
      const r = h === ht ? rt : girthAt(gig.prop, gig.at, h, rt);
      const tOver = h > (held ? held.y : hg);
      return makeRoundFamily(tak, h, r, tOver, tPhis, takerSRFor(tOver));
    },
  };
}

function dishRoles({ gig, tak, box, rise, sides, add, yaw, around }) {
  const rim = Math.hypot(gig.at.x, gig.at.z), y = gig.at.y, deep = y - box.min.y;
  const grip = (who, f, d, giver, rollDeg) => {
    // The fingers carry the dish by its foot; what lies above their plane is in the way of every one of them.
    const into = d.clone().negate(), th = deep + 0.003;
    const h = add(who, {
      kind: 'dish',
      at: list(mix([d, rim], [UP, y])),
      fingers: list(f),
      palm: list(palmOver(f, V(...UP), rollDeg * DEG, who.hand)),
      seat: giver ? [0.016, -0.050, 0.101] : [0.006, -0.044, 0.092],
      solid: { center: [0, y + 0.001 - th / 2, 0], axis: list(into), normal: UP, size: [rim * 2.1, rim * 2.1, th] },
      ...(giver ? { digits: [1, 2], rest: FOLDED } : {}),
      curl: giver ? 40 : 28,
      arch: 14,
      thumb: { to: list(mix([d, rim * 0.96], [UP, y + 0.0025])), normal: UP },
      away: list(giver ? mix([heading(yaw + 0.25 * sides[1]), -1], [UP, 0.05]) : mix([d, 1], [UP, -0.45])),
      leave: 0.06,
    });
    h._figure = who.figure;
    return h;
  };
  return {
    mid: V(0, y, 0),
    lifts: rise < 0 ? [-0.16, -0.08, 0.0, 0.08] : [-0.08, 0, 0.08],
    turns: [Q()],
    base: Q(),
    // Giver at one side of the dish, taker opposite; gentle pitch & roll variations keep wrists straight.
    giver: () => (rise < 0
      ? [[22, -0.44], [24, -0.34], [18, -0.22], [30, -0.10]]
      : [[38, -0.06], [22, 0.04], [28, -0.14]]
    ).flatMap(([rollDeg, fy]) => {
      const base = grip(gig, heading(yaw - 22 * DEG * sides[0]).setY(fy).normalize(), heading(yaw - 45 * DEG * sides[0]).negate(), true, rollDeg);
      return [-24, -12, 0, 12, 24].map((da) => rotateGripY(base, da * DEG * sides[0], { moveAnchor: true }));
    }),
    taker: () => (rise < 0
      ? [[10, 0.24], [20, 0.14], [12, 0.02]]
      : [[10, -0.08], [22, 0.04], [16, -0.16]]
    ).flatMap(([rollDeg, fy]) => {
      const base = grip(tak, heading(yaw + Math.PI + 34 * DEG * sides[1]).setY(fy).normalize(), heading(yaw + Math.PI).negate(), false, rollDeg);
      return (around ? ROUND_ABOUT : [-36, -20, -6, 8, 22, 36]).map((k) => rotateGripY(base, k * DEG * sides[1], { moveAnchor: true }));
    }),
  };
}

function sheetRoles({ gig, tak, e, n, a, half, mid, sides, spill, rise, add, around, keepEdge = false, isBulky = false }) {
  // Hold rectangular books, loaves, and flat slabs by their LONG edges (reaching across the SHORTER width)
  // so all four fingers extend past CoM and the thumb rests squarely on the top cover (unless a fixed
  // lay orientation explicitly targets authored grips on the other edge).
  const swapLong = !keepEdge && half.e > half.a * 1.12 && half.a >= 0.032;
  const eW = swapLong ? a.clone() : e.clone();
  const aL = swapLong ? e.clone().negate() : a.clone();
  const halfW = swapLong ? half.a : half.e;
  const halfL = swapLong ? half.e : half.a;
  const isLoaf = /Bread|Loaf|Baguette|Roll/i.test(gig.prop?.name || '') || isBulky || half.n >= 0.025;
  const slabW = Math.max(0.06, 2 * halfW);
  const slabL = Math.max(0.08, 2 * halfL);
  const sheetAxes = Object.freeze({ n: list(n), e: list(eW), a: list(aL), halfN: half.n, halfW, halfL, isLoaf, isBulky, midN: mid.dot(n) });

  const grip = (who, u, w, hu, s, swing, roll, pitch = 0) => {
    const f = mix([u, -Math.cos(swing)], [w, Math.sin(swing)], [n, pitch]).normalize();
    const at = mix([mid, 1], [u, hu], [w, s]), into = u.clone().negate();
    if (isLoaf) {
      // Cup thick soft loaves and bulky base rims cleanly from underneath so palm & four spread fingers cradle the base.
      // A rigid, flat-bottomed case needs clearance for the full depth of its walls.
      const rigidBase = gig.prop.userData.info?.rigidBase === true;
      const seatDepth = rigidBase ? half.n / who.figure.scale : Math.min(0.022, half.n * 0.68);
      const thickness = rigidBase ? 2 * half.n : Math.min(0.044, 2 * half.n);
      const loafInset = Math.min(0.042, Math.max(0.024, hu * 0.65));
      const cupNormal = mix([n, 0.74], [u, 0.67]).normalize();
      const loafLat = V().crossVectors(into, n).normalize().multiplyScalar(who.hand ? -1 : 1);
      const h = add(who, {
        kind: 'sheet',
        at: list(at),
        fingers: list(f),
        palm: list(palmOver(f, n, (roll * 0.5) * DEG, who.hand)),
        seat: [0.004, -0.018 - seatDepth, 0.046],
        solid: { center: list(mix([at, 1], [into, hu])), axis: list(into), normal: list(n), size: [slabW, slabL, thickness] },
        curl: 20,
        arch: 14,
        thumb: { to: list(mix([at, 1], [into, loafInset], [n, Math.min(0.022, half.n * 0.60)], [loafLat, 0.020])), normal: list(cupNormal) },
        away: list(mix([u, 1], [n, -0.18])),
        leave: 0.11,
      });
      h.sheetAxes = sheetAxes;
      return h;
    }
    // Balanced book / flat-slab hold: bottom long edge nestled at the palm web, four spread fingers
    // reaching 50-62% across the width under the CoM, abducted thumb pad resting flush on the top cover.
    const thickBook = half.n >= 0.012;
    const isGiver = who === gig;
    const fPitch = thickBook ? clamp(pitch - (isGiver ? 0.38 : 0.22), -0.48, isGiver ? -0.16 : -0.08) : pitch;
    const fUse = mix([u, -Math.cos(swing)], [w, Math.sin(swing)], [n, fPitch]).normalize();
    const rollUse = thickBook ? Math.max(14, roll * 0.9) : roll * 0.7;
    const thumbInset = thickBook ? Math.min(0.056, Math.max(0.042, hu * 0.54)) : Math.min(0.030, Math.max(0.016, hu * 0.42));
    const clampedInset = Math.min(thumbInset, Math.max(0.014, hu * 0.85));
    const thumbLatDir = V().crossVectors(into, n).normalize().multiplyScalar(who.hand ? -1 : 1);
    const thumbLat = thickBook ? 0.036 : 0.018;
    const botAt = mix([at, 1], [n, -half.n]);
    const sheetSeatZ = thickBook ? 0.044 : clamp(0.128 - hu, 0.046, 0.072);
    const h = add(who, {
      kind: 'sheet',
      at: list(botAt),
      fingers: list(fUse),
      palm: list(palmOver(fUse, n, rollUse * DEG, who.hand)),
      seat: [0.004, -0.020, sheetSeatZ],
      solid: { center: list(mix([at, 1], [into, hu])), axis: list(into), normal: list(n), size: [slabW, slabL, 2 * half.n] },
      curl: thickBook ? 6 : 12,
      arch: 8,
      thumb: { to: list(mix([at, 1], [into, clampedInset], [n, half.n], [thumbLatDir, thumbLat])), normal: list(n) },
      away: list(mix([u, 1], [n, -0.15])),
      leave: 0.115,
      palmClear: thickBook ? 0.0106 : 0.0084,
    });
    h.thick = thickBook;
    h.sheetAxes = sheetAxes;
    return h;
  };
  const back = Q().setFromRotationMatrix(new T.Matrix4().makeBasis(eW, n, V().crossVectors(eW, n))).invert();
  const base = Q().setFromRotationMatrix(new T.Matrix4().makeBasis(V(-1, 0, 0), V(0, 1, 0), V(0, 0, -1))).multiply(back);
  const outer = (side) => aL.clone().multiplyScalar(Math.sign(aL.clone().applyQuaternion(base).z) * side);
  // Tilted 15-24 deg cleanly toward the receiver (level/gentle for bread loaves) with distinct hand angles, never mirrored.
  const tilts = spill ? [0] : isLoaf ? [-18 * DEG, -10 * DEG, 0] : rise < 0 ? [-22 * DEG, -12 * DEG, 0, 12 * DEG] : rise > 0 ? [22 * DEG, 14 * DEG] : [20 * DEG, 12 * DEG, 2 * DEG];
  const turns = tilts.flatMap((p) => [6, 18, 32].map((yaw) => turnBy(UP, yaw * DEG * sides[0]).multiply(turnBy([0, 0, 1], p)).multiply(turnBy([1, 0, 0], spill ? 0 : 4 * DEG * sides[0])).multiply(base)));
  const minSep = Math.min(0.075, Math.max(0.032, Math.max(halfW, halfL) * 0.65));
  const filterThumb = (list) => {
    if (isLoaf) return list;
    const good = list.filter((h) => !h.thumbMiss || (Math.abs(h.thumbMiss.normalErr) <= 0.0020 && h.thumbMiss.gap >= -0.0005 && h.thumbMiss.gap <= 0.0022));
    return good.length ? good : list;
  };
  return {
    mid,
    lifts: rise < 0 ? [-0.12, -0.04, 0.04, 0.10] : [-0.12, -0.04, 0.04, 0.10],
    turns,
    base,
    // Giver holds one long edge near its middle with elbow near body; fingers support CoM from below.
    giver: () => filterThumb((isLoaf
      ? [[-0.24, 16, -0.10], [-0.14, 18, 0.0], [0.16, 20, 0.08], [0.28, 22, 0.14], [-0.18, 18, 0.12], [0.20, 22, -0.04]]
      : rise < 0
        ? [[-0.18, 16, -0.16], [0.0, 18, -0.06], [0.16, 20, 0.04], [-0.10, 20, 0.12], [0.12, 22, 0.18], [0.26, 24, 0.08]]
        : [[-0.22, 16, -0.10], [-0.06, 18, 0.0], [0.10, 20, 0.08], [0.24, 22, 0.18], [-0.12, 18, 0.20], [0.16, 22, -0.04]]
    ).map(([swing, roll, pit], idx) => grip(gig, eW, outer(sides[0]), halfW, (0.04 + 0.02 * (idx % 3)) * halfL, swing, roll, pit))),
    // Receiver takes the opposite free long edge at a distinct offset & angle (or adjacent side when `around` is set).
    taker: (held) => {
      const oppE = eW.clone().negate();
      const oppW = outer(sides[1]);
      const baseEdges = around
        ? [[oppE, oppW, halfW, halfL], [outer(1), eW, halfL, halfW], [outer(-1), eW, halfL, halfW]]
        : [[oppE, oppW, halfW, halfL]];
      const bases = baseEdges.flatMap(([u, w, hu, hl]) => [0.22, 0.0, -0.22].map((k) => [u, w, hu, k * hl]));
      let filtered = bases.filter(([u, w, hu, s]) => mix([mid, 1], [u, hu], [w, s]).distanceTo(held) > minSep);
      if (!filtered.length) filtered = [bases.sort((p, q) => mix([mid, 1], [q[0], q[2]], [q[1], q[3]]).distanceTo(held) - mix([mid, 1], [p[0], p[2]], [p[1], p[3]]).distanceTo(held))[0]];
      return filterThumb(filtered.flatMap(([u, w, hu, s]) => (around ? [0.15, -0.25, 0.42] : [-0.42, -0.24, -0.06, 0.14, 0.36]).flatMap((swing) => (rise < 0 ? [[12, 0.0], [18, 0.12], [24, 0.22]] : [[12, -0.04], [18, 0.10], [24, 0.20]]).map(([roll, pit]) => grip(tak, u, w, hu, s, swing, roll, pit)))));
    },
  };
}

/** Fits a closed hand cleanly around a flat/compact small object without palm or finger penetration (<= 1 mm). */
function fitSmallRestFist(figure, halfE, halfA, halfN) {
  const s = figure.scale;
  const form = figure.arms[0].rig.form || HAND_FORM;
  // Object lies across the palm: length along local X (2*halfE), width along local Z (2*halfA), thickness along Y (2*halfN).
  const len = Math.max(0.025, 2 * halfE) / s;
  const wid = Math.max(0.008, 2 * halfA) / s;
  const thk = Math.max(0.003, 2 * halfN) / s;
  const axis = [Math.cos(8 * DEG), 0, Math.sin(8 * DEG)];
  const across = [-axis[2], 0, axis[0]];
  // Seat the slab centre so every corner of the slab sits clear of the palm surface (+1.8 mm margin).
  const seat = [0, -0.026 - thk * 0.5, 0.078];
  const gap = [0];
  for (let iter = 0; iter < 8; iter++) {
    let least = Infinity;
    for (const u of [-0.45, 0, 0.45]) {
      for (const v of [-0.45, 0, 0.45]) {
        const pt = [
          seat[0] + axis[0] * u * len + across[0] * v * wid,
          seat[1] + thk * 0.5,
          seat[2] + axis[2] * u * len + across[2] * v * wid,
        ];
        palmDistanceTo(form, OPEN_HAND, pt, 0, gap);
        if (gap[0] < least) least = gap[0];
      }
    }
    if (least >= 0.0022) break;
    seat[1] -= (0.0028 - least);
  }
  const slab = graspSlab({
    center: [seat[0], seat[1], seat[2]],
    normal: [0, 1, 0],
    axis,
    size: [len, wid, thk + 0.0024],
  });
  const fit = fitGrasp(slab, { figure, rest: OPEN_HAND, curl: 34, arch: 12, thumb: 'rest', thumbSeed: [10, 26, 12, 18] });
  const j = Float64Array.from(fit.shape.joints);
  // Ensure every digit has positive clearance from the actual slab (zero sinking into the key).
  const frame = createHandFrame(form);
  for (let d = 0; d < 5; d++) {
    for (let k = 0; k < 20; k++) {
      solveHandFrame(j, frame);
      if (graspGap(frame, d, slab) >= 0.0008) break;
      if (d === 0) { j[0] -= 1.5 * DEG; j[1] += 1.5 * DEG; }
      else { j[4 * d] -= 2 * DEG; j[4 * d + 2] -= 1.5 * DEG; }
      clampHandJoints(j);
    }
  }
  clearThumb(j, form);
  return { joints: j, center: seat, axis, slab };
}

function smallRoles({ gig, tak, e, n, half, mid, rise, sides, add }) {
  // It hangs from thumb and fingertips over the open palm, is let down into it and lies flat across the palm without sinking in.
  const f0 = V(0.95, -0.30, 0), palm0 = V(-0.30, -0.95, 0), held0 = handQuat(list(f0), list(palm0));
  const fit = fitPinchGrasp({ thickness: Math.max(0.002, 2 * half.n), style: 'chuck', offset: 0.002, figure: gig.figure }), m = gig.hand ? -1 : 1;
  const face = V(fit.object.normal[0] * m, fit.object.normal[1], fit.object.normal[2]).applyQuaternion(held0).normalize();
  const plumb = Q().setFromUnitVectors(face, V(face.x, 0, face.z).normalize()), top = V(0, 1, 0);
  f0.applyQuaternion(plumb); palm0.applyQuaternion(plumb); face.applyQuaternion(plumb);
  const roll0 = Q().setFromAxisAngle(face, 34 * DEG * m * (face.x > 0 ? 1 : -1));
  f0.applyQuaternion(roll0); palm0.applyQuaternion(roll0);
  const own = Q().setFromRotationMatrix(new T.Matrix4().makeBasis(e, n, V().crossVectors(e, n))).invert();
  const hang = Q().setFromRotationMatrix(new T.Matrix4().makeBasis(top, face, V().crossVectors(top, face))).multiply(own);
  const place = (k) => list(mix([mid, 1], [e, k]).applyQuaternion(hang));
  const fist = fitSmallRestFist(tak.figure, half.e, half.a, half.n);
  const inFist = fist.center.map((v, i) => v - fist.axis[i] * half.e / tak.figure.scale);

  return {
    mid: mix([mid, 1], [e, -half.e]),
    lifts: rise < 0 ? [-0.22, -0.14, -0.06, 0.02] : [-0.12, -0.06, 0.0, 0.06],
    base: hang,
    turns: [6, 18, 32, 46].map((a) => turnBy(UP, a * DEG * sides[0]).multiply(hang)),
    giver: () => {
      // Pitch the pinch hand around the horizontal transverse axis so the hanging item stays plumb
      // while the wrist aligns with the forearm across both standing and seated meeting heights.
      const pitchAxis = V().crossVectors(top, V(f0.x, 0, f0.z).normalize()).normalize();
      const pitches = rise < 0 ? [-48, -36, -24, -12, 0, 12] : [-16, -4, 8, 18];
      const yaws = [-14, 0, 14];
      return pitches.flatMap((dp) => yaws.map((dy) => {
        const qPitch = Q().setFromAxisAngle(pitchAxis, dp * DEG);
        const qYaw = turnBy(UP, dy * DEG * sides[0]);
        const f = f0.clone().applyQuaternion(qPitch).applyQuaternion(qYaw);
        const p = palm0.clone().applyQuaternion(qPitch).applyQuaternion(qYaw);
        return add(gig, { kind: 'small', at: place(half.e - 0.006), fingers: list(f), palm: list(p), seat: fit.shape.contact, joints: fit.shape.joints, away: [-0.45, 0.8, 0], leave: 0.05 }, hang);
      }));
    },
    taker: () => {
      const pitches = rise < 0 ? [0.24, 0.12] : [0.12, 0.0, 0.22];
      const out = [];
      for (const py of pitches) {
        for (let i = 0; i < 18; i++) {
          const d = heading(i * 20 * DEG);
          const g = { kind: 'small', at: place(-half.e), fingers: [d.x, py, d.z], palm: [0, 1, 0], seat: inFist, joints: CUPPED, away: [-d.x * 0.6, -0.8, -d.z * 0.6], leave: 0.05 };
          const hold = add(tak, g, hang);
          const grown = handQuat(g.fingers, g.palm);
          const over = V(fist.axis[0] * (tak.hand ? -1 : 1), fist.axis[1], fist.axis[2]).applyQuaternion(grown);
          const flat = V(0, 1, 0).addScaledVector(over, -over.y).normalize();
          const [lie] = [1, -1].map((k) => Q().setFromRotationMatrix(new T.Matrix4().makeBasis(over, flat.clone().multiplyScalar(k), V().crossVectors(over, flat).multiplyScalar(k))).multiply(own)).sort((p, q) => p.angleTo(hang) - q.angleTo(hang));
          const rest = gripFrom(tak.figure, tak.hand, tak.prop, lie, { ...g, at: list(mix([mid, 1], [e, -half.e]).applyQuaternion(lie)), joints: fist.joints });
          out.push(Object.assign(hold, { rest, lie }));
        }
      }
      return out;
    },
  };
}

/** Roles for a slender horizontal rod/tool (pen, cigar, drumstick, comb, remote): stands upright/slanted for clean shaft handover. */
function rodRoles({ gig, tak, spill, rise, sides, add }) {
  const shaft = gig.y.clone().normalize();
  const upV = V(0, 1, 0);
  // Rotate the rod's shaft axis to vertical `+Y` so the two hands hold lower and upper shaft sections cleanly.
  const stand = Q().setFromUnitVectors(shaft, upV);
  const pG = gig.at.clone().applyQuaternion(stand);
  const pT = tak.at.clone().applyQuaternion(stand);
  if (pT.y < pG.y) {
    // Flip 180 deg around horizontal axis so giver holds the lower end and taker takes the upper end.
    const perp = Math.abs(shaft.x) < 0.8 ? V(1, 0, 0) : V(0, 0, 1);
    const flipAxis = V().crossVectors(shaft, perp).normalize();
    stand.multiply(Q().setFromAxisAngle(flipAxis, Math.PI));
    pG.copy(gig.at).applyQuaternion(stand);
    pT.copy(tak.at).applyQuaternion(stand);
  }
  const mid = gig.at.clone().add(tak.at).multiplyScalar(0.5);
  const rG = clamp(gig.radius, 0.004, 0.032), rT = clamp(tak.radius, 0.004, 0.032);
  const makeRodFamily = (who, pt, r, over, phis, slopeRolls) => {
    const out = [];
    for (const [slopeDeg, rollDeg] of slopeRolls) {
      const slope = slopeDeg * DEG, roll = rollDeg * DEG, basePhi = phis[0];
      const f = mix([heading(basePhi), Math.cos(slope)], [UP, Math.sin(slope)]);
      const side = V().crossVectors(V(...UP), f).normalize().multiplyScalar(who.hand ? -1 : 1);
      const riseV = V(...UP).addScaledVector(f, -f.y).normalize();
      const palm = mix([side, Math.cos(roll)], [riseV, Math.sin(roll)]);
      const base = add(who, {
        kind: 'round',
        at: list(pt),
        fingers: list(f),
        palm: list(palm),
        seat: [0, -0.024 - r / who.figure.scale, 0.086],
        solid: { center: list(pt), axis: UP, radius: r, half: 0.16 },
        digits: [1, 2, 3, 4],
        curl: 24,
        away: list(mix([palm, -0.8], [f, -0.55], [UP, 0.1])),
        leave: 0.075,
        wide: true,
      }, stand);
      base._figure = who.figure;
      for (const phi of phis) out.push(rotateGripY(base, phi - basePhi, { turn: stand }));
    }
    return out;
  };
  const gPhis = [-32, -16, 0, 16].map((a) => -a * DEG * sides[0]);
  const tPhis = [-12, 8, 28, 48].map((a) => Math.PI + a * DEG * sides[1]);
  const gSR = rise < 0 ? [[-26, 4], [-12, 12], [0, 18]] : [[-8, 10], [4, 18], [14, 24]];
  const tSR = rise < 0 ? [[22, 16], [10, 10], [-2, 4]] : [[-14, -4], [-2, 6], [10, 16]];
  const tilts = spill ? [0] : [0, -14, 12];
  return {
    mid,
    lifts: rise < 0 ? [-0.20, -0.12, -0.04] : [-0.10, -0.02, 0.06],
    base: stand,
    turns: tilts.map((a) => turnBy([0, 0, 1], a * DEG).multiply(stand)),
    giver: () => makeRodFamily(gig, pG, rG, false, gPhis, gSR),
    taker: () => makeRodFamily(tak, pT, rT, true, tPhis, tSR),
  };
}

/**
 * Hands for passing `prop`: `null` for a thing that offers only its own two handles. Otherwise the ways to turn it
 * in the axes of the pass, how it stands at rest (`base`), the point the hands meet round (`mid`) and the grips of both,
 * `taker(held)` clear of the point where the giver holds it. `yaw` is how far a round thing already stands turned,
 * `around` asks for the taker's hand from every side. `rise` is 1 when it goes up to a standing person.
 */
export function passRoles({ prop, box, giver, taker, spill = false, rise = 0, yaw = 0, around = false, keepEdge = false }) {
  const own = { prop, ...giver, ...anchorIn(prop, giver.frame) }, other = { prop, ...taker, ...anchorIn(prop, taker.frame) }, size = box.getSize(V()).multiply(prop.scale), wide = (v) => Math.abs(size.x * v.x) + Math.abs(size.y * v.y) + Math.abs(size.z * v.z);
  const bounds = { min: box.min.clone().multiply(prop.scale), max: box.max.clone().multiply(prop.scale) }, sides = [giver.hand ? -1 : 1, taker.hand ? 1 : -1], add = (who, g, turn = Q()) => gripFrom(who.figure, who.hand, prop, turn, g);
  const common = { gig: own, tak: other, box: bounds, spill, sides, rise, add, yaw, around, keepEdge };
  if (own.pose === 'book_hold' || own.pose === 'pinch') {
    const e = own.z, a = own.y, n = V().crossVectors(a, e).normalize();
    if (wide(a) < wide(n) && Math.abs(a.y) > 0.9) return { kind: 'dish', ...dishRoles(common) };
    if (n.y < -0.01) n.negate();
    const scaleN = Math.hypot(prop.scale.x * n.x, prop.scale.y * n.y, prop.scale.z * n.z);
    const thickN = wide(n);
    const isBulky = thickN > 0.085;
    const half = { e: wide(e) / 2, a: wide(a) / 2, n: Math.max(isBulky ? own.radius * scaleN : thickN / 2, 0.0008) }, mid = own.at.clone().addScaledVector(e, -half.e);
    mid.addScaledVector(a, bounds.min.clone().add(bounds.max).multiplyScalar(0.5).sub(mid).dot(a));
    const kind = !spill && Math.max(wide(e), wide(a)) < 0.14 ? 'small' : 'sheet';
    return { kind, ...(kind === 'small' ? smallRoles : sheetRoles)({ ...common, e, n, a, half, mid, isBulky }) };
  }
  if (own.y.y ** 2 > 0.9 && other.y.y ** 2 > 0.9 && Math.hypot(own.at.x - other.at.x, own.at.z - other.at.z) < 0.02 && own.radius < 0.06) return { kind: 'round', ...roundRoles(common) };
  if (Math.abs(own.y.dot(other.y)) > 0.92 && own.at.distanceTo(other.at) >= 0.035 && own.radius < 0.036 && other.radius < 0.036) {
    const diff = other.at.clone().sub(own.at);
    const along = Math.abs(diff.dot(own.y));
    if (along > 0.85 * diff.length()) return { kind: 'round', ...rodRoles(common) };
  }
  return null;
}
