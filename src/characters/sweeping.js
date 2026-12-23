/**
 * NEngine Sweeping
 *
 * Both hands on an upright broom: the upper hand steers near the chest, the lower one draws the bristles over the
 * ground and lifts them on the way back. No two strokes have the same length or width. The bristles stay on the
 * ground while they sweep, bend against the way and take the litter with them.
 *
 * The plan is a function of time in seconds and may be sampled in any order. The base pose may move: pass a function
 * to sweep on while the figure steps along.
 */

import * as T from '../core/three.js';
import { clamp, hash01, hashSeed, lerp } from '../core/math.js';
import { minJerk } from '../kinematics/springs.js';
import { clonePose } from './figures.js';
import { createPoseBuffer } from './pose_schema.js';
import { armAngles, comfortSpin, copyPose, createBodyFrames, createHold, placeKey, rootSpace, wristStrain, writeKey } from './prop_choreography.js';
import { setStageTransform } from './motions.js';

const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const step = (t, a, d) => minJerk(clamp((t - a) / d));
const at = (r, a, b) => lerp(a, b, r);

/** Seconds in which the broom comes from its place of rest before a bout, and goes back there after it. */
const LEAD = 0.85;
const TAIL = 1.0;
/** How far the bristles are pressed onto the ground, in metres. */
const PRESS = 0.017;

/** Limits of `auditSweep()`. E: own estimate. */
export const SWEEP_LIMITS = Object.freeze({
  grip: 0.0015, // m between hand and handle, as for every grip of the engine
  under: 0.003, // m the bristles may go under the ground
  bearing: 0.5, // share of the bundles that touch the ground while they sweep
  lift: 0.012, // m the tips come up at least on the way back
  legs: 0.012, // m between handle or bristles and the trousers
  wrist: 1.25, // share of the range of the wrist that is used, 1 at its edge
  tipSpeed: 2.2, // m/s of the bristles over the ground; faster sweeping throws the dust up
});

/**
 * Plans the strokes of one or more bouts. `bouts`: `[[start, strokes]]` in seconds. Every third stroke or so is
 * shorter, and after some of them there is a moment of rest.
 */
export function planStrokes(bouts, seed = 1, { pace = 1 } = {}) {
  if (!(pace > 0)) throw new RangeError('planStrokes: expected a positive pace');
  const out = [];
  let n = 0;
  for (const [t0, count] of bouts) {
    if (!(count >= 1)) throw new RangeError('planStrokes: a bout needs at least one stroke');
    let t = t0;
    if (out.length && t < out.at(-1).until + LEAD + TAIL) throw new RangeError(`planStrokes: the bout at ${t0} s has to begin at ${(out.at(-1).until + LEAD + TAIL).toFixed(2)} s or later`);
    for (let k = 0; k < count; k++, n++) {
      const r = (q) => hash01(hashSeed(seed, n), q);
      const short = r(1) < 0.34;
      const pull = (short ? at(r(2), 0.52, 0.62) : at(r(2), 0.70, 0.88)) / pace;
      const back = (short ? at(r(3), 0.46, 0.54) : at(r(3), 0.58, 0.70)) / pace;
      const wide = short ? at(r(4), 0.55, 0.72) : at(r(4), 0.82, 1);
      out.push(Object.freeze({ bout: bouts.findIndex((b) => b[0] === t0), t, pull, back, wide, near: at(r(5), -0.05, 0.05), until: t + pull + back }));
      t += pull + back + (r(6) < 0.3 ? at(r(7), 0.12, 0.42) : 0.02) / pace;
    }
  }
  return Object.freeze(out);
}

/**
 * Sweeping with `broom` (from `library.createBroom()`).
 *
 * `base`: a standing pose, or `(t) => pose` for a figure that steps along between the bouts; the feet have to stand
 * still while a bout lasts, which `strokes` tells. `bouts`: see `planStrokes()`. `lower`: the hand further down, 0 is the right one; the
 * strokes go from its side across. `span`: way of the tips in metres at full width. `litter` from
 * `library.createLitter()` in the same stage is moved by the strokes.
 *
 * Returns `{ duration, strokes, sample(t), pose(t), apply(t), state(t) }`. `apply(t)` poses the figure and places
 * broom and litter. `state(t)` tells `{ sweeping, tip, speed, bend, stroke }`; the times of the strokes are also those
 * of the sounds.
 */
export function planSweep(figure, base, { broom, bouts, lower = 0, seed = figure.name, pace = 1, span = 0.74, litter = null, duration = null } = {}) {
  const info = broom?.userData?.info;
  if (info?.kind !== 'broom') throw new RangeError('planSweep: expected a broom from createBroom');
  if (lower !== 0 && lower !== 1) throw new RangeError('planSweep: "lower" must be 0 or 1');
  const strokes = planStrokes(bouts, hashSeed(seed), { pace });
  const long = duration ?? strokes.at(-1).until + 1.6;
  const baseAt = typeof base === 'function' ? base : () => base;
  const s = figure.dims.scale;
  const upper = 1 - lower;
  const spans = bouts.map((_, i) => { const own = strokes.filter((k) => k.bout === i); return [own[0].t, own.at(-1).until]; });

  for (const [a, b] of spans) {
    const [p, q] = [clonePose(baseAt(a)), baseAt(b)];
    if (p.feet.some((f, i) => Math.hypot(f.pos[0] - q.feet[i].pos[0], f.pos[2] - q.feet[i].pos[2]) > 0.002)) throw new RangeError(`planSweep: the feet move while the bout from ${a.toFixed(2)} to ${b.toFixed(2)} s lasts`);
  }

  // Where the tips go in the frame of the figure: from the side of the lower hand across the front.
  const FROM = 0.40 * s;
  const AHEAD = 0.60 * s;
  const REST = [0.16 * s, 0.50 * s];
  const work = { x: 0, z: 0, up: 0, along: 0, sweeping: false, speed: 0, stroke: -1, engaged: 0 };
  /** Place of the tips in root axes, `x` towards the side of the lower hand. */
  function wayAt(t, out = work) {
    let engaged = 0;
    for (const [a, b] of spans) engaged = Math.max(engaged, step(t, a - LEAD, LEAD) * (1 - step(t, b, TAIL)));
    // Between two strokes the tips wait where the next one begins.
    let i = -1;
    for (let k = 0; k < strokes.length; k++) if (t >= strokes[k].t) i = k;
    // After a bout the broom comes to rest, and from there it goes to where the next bout begins.
    const over = i >= 0 && t > strokes[i].until + TAIL && strokes[i + 1]?.bout !== strokes[i].bout;
    const k = strokes[over ? Math.min(i + 1, strokes.length - 1) : Math.max(0, i)];
    const next = !over && strokes[i + 1] && strokes[i + 1].bout === k.bout ? strokes[i + 1] : k;
    const begin = (q) => FROM - 0.5 * (1 - q.wide) * span * s;
    const end = (q) => begin(q) - q.wide * span * s;
    const v = t - k.t;
    out.sweeping = !over && i >= 0 && v > 0 && v < k.pull;
    out.stroke = i;
    const u = i < 0 || over ? 0 : clamp(v / k.pull);
    const w = i < 0 || over ? 0 : clamp((v - k.pull) / k.back);
    const x = lerp(lerp(begin(k), end(k), minJerk(u)), begin(next), minJerk(w));
    // A shallow arc in front of the feet.
    const bow = (q) => AHEAD + 0.05 * s * Math.cos((Math.PI * (q - (FROM - 0.5 * span * s))) / (span * s)) + lerp(k.near, next.near, minJerk(w)) * s;
    const lift = 0.055 * s * Math.sin(Math.PI * minJerk(w));
    out.x = lerp(REST[0], x, engaged);
    out.z = lerp(REST[1], bow(x), engaged);
    // On the way to and from the place of rest the broom is lifted a little as well.
    out.up = lift + 0.035 * s * 4 * engaged * (1 - engaged);
    out.engaged = engaged;
    out.speed = out.sweeping ? ((k.wide * span * s) / k.pull) * 30 * u * u * (1 - u) * (1 - u) : 0;
    out.along = clamp((begin(k) - x) / (span * s));
    return out;
  }

  // The worn side of the bristles looks to the figure, whichever hand is lower.
  const face = lower ? -1 : 1;
  const P = V();
  const U = V();
  const axis = V();
  const way = V();
  const X = V();
  const Z = V();
  const m = new T.Matrix4();
  const q = new T.Quaternion();
  /** Stage place and turn of the broom for a base pose. */
  function broomAt(t, b, out) {
    const w = wayAt(t);
    const sp = rootSpace(b, lower);
    const reach = info.grips.upper;
    P.copy(sp.point(w.x, w.up, w.z));
    // The upper hand stays near the chest, moves against the stroke and comes as high as the broom is long.
    const c = clamp((w.x - (FROM - 0.5 * span * s)) / (span * s), -0.6, 0.6);
    U.copy(sp.point(-0.07 * s - 0.065 * s * c * w.engaged, 0, lerp(0.30, 0.27, w.engaged) * s));
    const d2 = (U.x - P.x) ** 2 + (U.z - P.z) ** 2;
    U.y = P.y + Math.sqrt(Math.max(0.05, reach * reach - d2));
    axis.subVectors(U, P).normalize();
    // Bristles give against the way, the more the faster they are drawn; the handle comes down by as much.
    const bend = -face * Math.min(0.085, 0.05 * w.speed);
    const dir = sp.dir(-1, 0, 0);
    way.set(dir[0], 0, dir[2]).multiplyScalar(face);
    Z.copy(way).addScaledVector(axis, -way.dot(axis)).normalize();
    X.crossVectors(axis, Z);
    q.setFromRotationMatrix(m.makeBasis(X, axis, Z));
    out.quaternion.copy(q);
    // Pressed down a little, so that all the bristles bear.
    out.position.copy(P).y -= PRESS * (1 - minJerk(clamp(w.up / 0.045)));
    out.bend = bend;
    return out;
  }
  const place = { position: V(), quaternion: new T.Quaternion(), bend: 0 };

  // How the hands lie on the handle is chosen once, for the whole way of the strokes. The lower hand holds it
  // aslant through the palm, so that the wrist stays straight.
  const holds = [];
  holds[upper] = createHold(figure, upper, broom, 'upper', { tilt: 4 });
  holds[lower] = createHold(figure, lower, broom, 'lower', { tilt: -24 });
  const swivels = [0, 0];
  const probes = [spans[0][0] - 1.2, ...strokes.slice(0, 12).flatMap((k) => [k.t, k.t + 0.5 * k.pull, k.t + k.pull])];
  const spins = Array.from({ length: 24 }, (_, i) => (i * Math.PI) / 12 - Math.PI);
  for (const hand of [upper, lower]) {
    const b0 = bodyAt(probes[1], createPoseBuffer());
    const found = comfortSpin(figure, b0, hand, (spin) => {
      holds[hand].setSpin(spin);
      return probes.map((t) => { const p = broomAt(t, baseAt(t), place); return placeKey(holds[hand], p.position, p.quaternion); });
    }, { spins });
    holds[hand].setSpin(found.spin);
    swivels[hand] = found.swivel;
  }

  /** Trunk, pelvis and head of a sweeping figure over its base pose. */
  function bodyAt(t, out) {
    const b = baseAt(t);
    copyPose(out, b);
    const w = wayAt(t);
    const side = lower ? 1 : -1;
    // The trunk is a little ahead of the bristles and turns after them; weight goes from one leg to the other.
    const early = wayAt(t + 0.07, { ...work });
    const c = clamp((early.x - (FROM - 0.5 * span * s)) / (span * s), -0.6, 0.6);
    const e = w.engaged;
    out.spine.pitch += lerp(0.03, 0.20, e);
    out.spine.yaw += side * 0.30 * c * e;
    out.spine.roll += side * -0.05 * c * e;
    out.hips.dx += side * 0.035 * s * c * e;
    out.hips.yaw += side * 0.07 * c * e;
    out.hips.dy -= 0.012 * s * e;
    if (out.spineDistribution) for (const [k, v] of [['pitch', lerp(0.03, 0.20, e)], ['yaw', side * 0.30 * c * e], ['roll', side * -0.05 * c * e]]) {
      out.spineDistribution.lumbar[k] += 0.3 * v;
      out.spineDistribution.thoracic[k] += 0.7 * v;
    }
    // Eyes on the bristles, up and about between the bouts.
    out.head.pitch += lerp(0.05, 0.34, e);
    out.head.yaw += side * 0.42 * (c + 0.12) * e;
    const breath = Math.sin((2 * Math.PI * t) / 3.7);
    out.chestLift += 0.004 * s * breath;
    out.shoulderBreath += 0.002 * s * breath;
    return out;
  }

  // Litter: every piece is taken along from the moment the bristles reach it until the stroke ends, then slides on a little.
  const moves = litter ? litter.userData.info.start.map((p, i) => {
    let [x, z, turn] = p;
    const out = [];
    strokes.forEach((k, n) => {
      const b = baseAt(k.t);
      const sp = rootSpace(b, lower);
      const a = wayAt(k.t + 1e-6, { ...work });
      const e = wayAt(k.t + k.pull - 1e-6, { ...work });
      const A = sp.point(a.x, 0, a.z);
      const B = sp.point(e.x, 0, e.z);
      const dir = B.clone().sub(A);
      const far = dir.length();
      dir.divideScalar(far);
      const along = (x - A.x) * dir.x + (z - A.z) * dir.z;
      const beside = Math.abs(-(x - A.x) * dir.z + (z - A.z) * dir.x);
      if (along < 0.03 || along > far || beside > 0.46 * info.width) return;
      const r = (j) => hash01(hashSeed(i, n), j);
      if (r(1) > 0.93) return; // now and then a piece is missed
      const slide = at(r(2), 0.01, 0.10);
      const goal = far + slide;
      const drift = at(r(3), -0.035, 0.035);
      const t0 = k.t + k.pull * inverse(along / far);
      out.push(Object.freeze({ t0, t1: k.t + k.pull + 0.34, k, far, along, goal, x, z, dir: [dir.x, dir.z], drift, turn, spin: at(r(4), -2.4, 2.4) }));
      x += dir.x * (goal - along) - dir.z * drift;
      z += dir.z * (goal - along) + dir.x * drift;
      turn += out.at(-1).spin;
    });
    return Object.freeze({ start: p, moves: Object.freeze(out) });
  }) : null;
  /** Share of its time at which a stroke has gone the share `f` of its way. */
  function inverse(f) {
    let a = 0;
    let b = 1;
    for (let n = 0; n < 30; n++) { const c = 0.5 * (a + b); if (minJerk(c) < f) a = c; else b = c; }
    return b;
  }
  function litterAt(i, t, out) {
    const { start, moves: list } = moves[i];
    [out[0], out[1], out[2]] = start;
    out[3] = 0;
    for (const v of list) {
      if (t <= v.t0) break;
      const u = clamp((t - v.k.t) / v.k.pull);
      // With the bristles, and out of them with what is left of the speed.
      const slid = (x) => 1 - (1 - clamp((x - v.k.t - 0.6 * v.k.pull) / (0.4 * v.k.pull + 0.34))) ** 2;
      const go = Math.max(v.along, v.far * minJerk(u)) + ((v.goal - v.far) * (slid(t) - slid(v.t0))) / (1 - slid(v.t0));
      const p = clamp((t - v.t0) / (v.t1 - v.t0));
      const w = p * p * (3 - 2 * p);
      const d = Math.min(go, v.goal) - v.along;
      out[0] = v.x + v.dir[0] * d - v.dir[1] * v.drift * w;
      out[1] = v.z + v.dir[1] * d + v.dir[0] * v.drift * w;
      out[2] = v.turn + v.spin * w;
      out[3] = 0.012 * Math.sin(Math.PI * p) * (0.5 + Math.abs(v.spin) / 4.8);
    }
    return out;
  }

  const buffer = createPoseBuffer();
  const frames = createBodyFrames();
  function sample(t) {
    const p = bodyAt(t, buffer);
    const b = broomAt(t, baseAt(t), place);
    for (const hand of [0, 1]) {
      writeKey(p.hands[hand], placeKey(holds[hand], b.position, b.quaternion), frames);
      p.hands[hand].swivel = swivels[hand];
      p.hands[hand].shape = holds[hand].shape;
    }
    return p;
  }
  const spot = [0, 0, 0, 0];
  const ground = V();
  const turned = new T.Quaternion();
  const stage = figure.root.parent;
  const plan = {
    kind: 'sweep', broom, litter, holds, lower, strokes, duration: long, sample,
    pose: (t) => clonePose(sample(t)),
    apply(t) {
      const p = sample(t);
      figure.applyPose(p);
      setStageTransform(broom, stage, place.position, place.quaternion);
      ground.set(0, 1, 0).applyQuaternion(turned.copy(place.quaternion).invert());
      broom.userData.api.settle([ground.x, ground.y, ground.z, place.position.y - (p.root.y || 0)], place.bend);
      if (moves) moves.forEach((_, i) => { litterAt(i, t, spot); litter.userData.api.place(i, spot[0], spot[1], spot[2], spot[3]); });
      return p;
    },
    state(t) {
      const w = wayAt(t, { ...work });
      const b = broomAt(t, baseAt(t), { position: V(), quaternion: new T.Quaternion(), bend: 0 });
      return { sweeping: w.sweeping, stroke: w.stroke, speed: w.speed, bend: b.bend, position: b.position, quaternion: b.quaternion, up: w.up };
    },
    litterAt: moves ? (i, t) => litterAt(i, t, [0, 0, 0, 0]) : null,
  };
  return Object.freeze(plan);
}

// ── Audit ────────────────────────────────────────────────────────────────────

const _a = V();
const _b = V();
const _c = V();
const _d = V();
const _r = V();
const _u = V();
const _w = V();
function segmentGap(p1, q1, p2, q2) {
  _u.subVectors(q1, p1);
  _w.subVectors(q2, p2);
  _r.subVectors(p1, p2);
  const a = _u.dot(_u);
  const e = _w.dot(_w);
  const f = _w.dot(_r);
  const c = _u.dot(_r);
  const b = _u.dot(_w);
  const den = a * e - b * b;
  let x = den > 1e-12 ? clamp((b * f - c * e) / den) : 0;
  let y = (b * x + f) / e;
  if (y < 0) { y = 0; x = clamp(-c / a); } else if (y > 1) { y = 1; x = clamp((b - c) / a); }
  return Math.hypot(p1.x + _u.x * x - p2.x - _w.x * y, p1.y + _u.y * x - p2.y - _w.y * y, p1.z + _u.z * x - p2.z - _w.z * y);
}

/**
 * Measures a sweeping figure frame by frame from what is posed: both hands on the handle, bristles on the ground while
 * they sweep and off it on the way back, room for the legs, wrists inside their range. `observe(t)` may replace
 * `plan.apply`. Returns `{ ok, violations, checked, worst }`.
 */
export function auditSweep(figure, plan, { fps = 60, from = 0, to = plan.duration, observe = null, groundY = null } = {}) {
  const { broom, holds, strokes } = plan;
  const info = broom.userData.info;
  const L = SWEEP_LIMITS;
  const violations = new Map();
  const worst = { grip: 0, under: 0, bearing: 1, legs: Infinity, wrist: 0, tipSpeed: 0, lift: Infinity };
  const checked = { frames: 0, hands: 0, sweeping: 0, strokes: 0 };
  const add = (code, t, value, limit, message) => {
    const twin = violations.get(code);
    if (!twin) violations.set(code, { code, at: t, value, limit, count: 1, message });
    else { twin.count++; if (Math.abs(value - limit) > Math.abs(twin.value - limit)) Object.assign(twin, { at: t, value, message }); }
  };
  const lifted = new Map();
  const angles = { flex: 0, dev: 0, twist: 0, elbow: 0 };
  const last = V();
  let had = false;
  const apply = observe ?? ((t) => plan.apply(t));
  for (let f = Math.round(from * fps); f <= Math.round(to * fps); f++) {
    const t = f / fps;
    apply(t);
    figure.root.updateWorldMatrix(true, true);
    broom.updateWorldMatrix(true, true);
    checked.frames++;
    for (const hold of holds) {
      hold.frame.node.getWorldPosition(_a);
      const gap = figure.state.hands[hold.hand].grasp.distanceTo(_a);
      const strain = wristStrain(armAngles(figure, hold.hand, angles));
      worst.grip = Math.max(worst.grip, gap);
      worst.wrist = Math.max(worst.wrist, strain);
      checked.hands++;
      if (gap > L.grip) add('HAND_OFF_HANDLE', t, gap, L.grip, `${hold.hand ? 'left' : 'right'} hand is ${(1000 * gap).toFixed(1)} mm off the handle at ${t.toFixed(2)} s`);
      if (strain > L.wrist) add('WRIST_STRAIN', t, strain, L.wrist, `${hold.hand ? 'left' : 'right'} wrist is bent beyond its range at ${t.toFixed(2)} s`);
    }
    const w = plan.state(t);
    const floor = groundY ?? (figure.pose.root.y || 0);
    // The tips themselves: the lowest point of the bristles as they are bent now.
    const mesh = broom.children.find((o) => o.name.endsWith('.bristles'));
    const p = mesh.geometry.attributes.position;
    const { sides, rings, bundles } = info.tips;
    let low = Infinity;
    let bearing = 0;
    for (let n = 0; n < bundles; n++) {
      let foot = Infinity;
      for (let k = 0; k < sides; k++) foot = Math.min(foot, _b.fromBufferAttribute(p, n * sides * rings + k).applyMatrix4(mesh.matrixWorld).y);
      low = Math.min(low, foot);
      if (foot - floor < 0.004) bearing++;
    }
    const over = low - floor;
    worst.under = Math.max(worst.under, -over);
    if (over < -L.under) add('BRISTLES_UNDER_GROUND', t, over, L.under, `bristles are ${(-1000 * over).toFixed(1)} mm under the ground at ${t.toFixed(2)} s`);
    if (w.sweeping) {
      checked.sweeping++;
      const part = bearing / bundles;
      worst.bearing = Math.min(worst.bearing, part);
      if (part < L.bearing) add('BRISTLES_OFF_GROUND', t, part, L.bearing, `only ${(100 * part).toFixed(0)} percent of the bristles touch the ground at ${t.toFixed(2)} s`);
      broom.getWorldPosition(_c);
      if (had) {
        const v = _c.distanceTo(last) * fps;
        worst.tipSpeed = Math.max(worst.tipSpeed, v);
        if (v > L.tipSpeed) add('TOO_FAST', t, v, L.tipSpeed, `bristles sweep at ${v.toFixed(1)} m/s at ${t.toFixed(2)} s`);
      }
      last.copy(_c);
      had = true;
    } else {
      had = false;
      if (w.stroke >= 0) lifted.set(w.stroke, Math.max(lifted.get(w.stroke) ?? 0, over));
    }
    _a.set(0, 0.02, 0).applyMatrix4(broom.matrixWorld);
    _b.set(0, info.length * 0.95, 0).applyMatrix4(broom.matrixWorld);
    const s = figure.dims.scale;
    for (const leg of figure.legs) {
      leg.start.getWorldPosition(_c);
      figure.body.localToWorld(_d.copy(leg.mid));
      const thigh = segmentGap(_a, _b, _c, _d) - 0.093 * s;
      figure.body.localToWorld(_c.copy(leg.end.position));
      const shin = segmentGap(_a, _b, _d, _c) - 0.078 * s;
      const gap = Math.min(thigh, shin) - info.shaftRadius;
      worst.legs = Math.min(worst.legs, gap);
      if (gap < L.legs) add('BROOM_IN_LEGS', t, gap, L.legs, `the broom comes within ${(1000 * gap).toFixed(0)} mm of a leg at ${t.toFixed(2)} s`);
    }
  }
  strokes.forEach((k, i) => {
    if (k.t < from || k.until > to) return;
    checked.strokes++;
    const up = lifted.get(i) ?? 0;
    worst.lift = Math.min(worst.lift, up);
    if (up < L.lift) add('NOT_LIFTED', k.t + k.pull, up, L.lift, `the broom is drawn back over the ground after ${(k.t + k.pull).toFixed(2)} s`);
  });
  if (!checked.sweeping || !checked.strokes) add('NOTHING_CHECKED', null, 0, 1, 'no stroke lies in the checked time');
  return { ok: violations.size === 0, violations: [...violations.values()], checked, worst };
}
