/**
 * NEngine Stick, Cane & Staff Choreography
 *
 * Two groups of controllers. The first handles a stick on the spot: standing with a cane, leaning
 * on a staff, fetching and returning it, hooking, tucking, tapping, pointing, sitting down and
 * getting up with it. The second, `planStickWalk`, lays a stick over any walk plan of the engine.
 *
 * The overlay reads only public plan data (`pose`, `footholds`, `windows`, `startFrame`,
 * `endFrame`, `curve`) and never changes the steps. Each plant is a fixed point on the floor. While
 * it holds, the stick turns about that point and the hand rides on the handle, so the ferrule
 * cannot slide; between plants the tip is lifted and swung to the next point.
 *
 * Clinical facts behind the support gait: the cane goes in the hand opposite the weak leg and is
 * planted with it, once per stride (Bradley & Hernandez 2011); it stays down for 40 to 47% of the
 * stride (Sprint et al. 2016), up to 60% in slow walkers on film; it stands about 0.31 m to the
 * side (Kawase et al. 2024) and carries 11 to 22% of body weight in trained users. Rhythms of
 * dress sticks and long staffs have no measured source and are design values.
 */

import * as T from '../core/three.js';
import { clamp, lerp, DEG } from '../core/math.js';
import { minJerk } from '../kinematics/springs.js';
import { anchorsOf } from '../library/anchors.js';
import { fitStickLength } from '../library/sticks.js';
import { resolveHandShape } from './figures.js';
import { handShapeFromJoints } from './hand_model.js';
import { createPoseBuffer } from './pose_schema.js';
import { poseSitStand, setStageTransform } from './motions.js';
import {
  armAngles,
  baseKey,
  copyPose,
  createBodyFrames,
  createHold,
  createScore,
  definePropController,
  easiestKey,
  evalBodyFrames,
  leanToReach,
  placeKey,
  poseKey,
  rootSpace,
  wristStrain,
} from './prop_choreography.js';

const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const Q = () => new T.Quaternion();
const UP = V(0, 1, 0);
const PI = Math.PI;

export const STICK_REFERENCES = Object.freeze({
  BRADLEY2011: 'Bradley, S. M. & Hernandez, C. R. (2011), Geriatric assistive devices, American Family Physician',
  KUMAR1995: 'Kumar, R. et al. (1995), Methods for estimating the proper length of a cane',
  SPRINT2016: 'Sprint, G., Cook, D. & Weeks, D. (2016), Assessment of lower limb and cane movement with wearable inertial sensors',
  KAWASE2024: 'Kawase, K. et al. (2024), Upper limb joint mechanics with increased cane dependence',
  CHOI2020: 'Choi, E. P. et al. (2020), Muscle activation and weight support by type of cane-supported gait',
  PELLEGRINI2018: 'Pellegrini, B. et al. (2018), Muscular and metabolic responses to Nordic walking techniques',
});

/** Ranges checked by `auditStickWalk`. Shares are of one stride of the paired leg. */
export const STICK_LIMITS = Object.freeze({
  slip: 0.001, // m while planted
  floor: 0.0005, // m the tip may sink
  legClearance: 0.01, // m between shaft and trousers
  sync: 1, // frames between a support plant and its footfall
  stance: Object.freeze([0.4, 0.62]),
  lean: 26 * DEG,
  elbow: Object.freeze([10 * DEG, 48 * DEG]), // support cane, while loaded
  lateral: Object.freeze([0.2, 0.42]), // m from the midline at 1.72 m
});

const stickOf = (stick, name) => { const info = stick?.userData?.info; if (info?.kind !== 'stick') throw new RangeError(`${name}: expected a stick from createStick`); return info; };

/**
 * Hold on one of a stick's grips: `'handle'` for bars, knobs and poles, `'high'`, `'mid'`, `'low'`
 * or `'balance'` on a shaft. On a bar the hand may roll about the handle; `spin` sets how far.
 */
export function holdStick(figure, hand, stick, grip = 'handle', opts = {}) {
  const info = stickOf(stick, 'holdStick'), names = anchorsOf(stick).grips.map((g) => g.name), name = names.includes(grip) ? grip : grip === 'handle' ? 'high' : grip;
  const knob = name === 'handle' && info.handleKind === 'knob', bar = name === 'handle' && info.handleKind === 'bar';
  return createHold(figure, hand, stick, name, { sphere: knob, tilt: bar ? 24 : 12, ...opts });
}

const _x = V(), _y = V(), _z = V(), _basis = new T.Matrix4();

// Stick orientation from the direction tip-to-handle and the heading of its front.
function stickQuat(axis, heading, out = Q()) {
  const y = _y.copy(axis).normalize(), x = _x.copy(heading).addScaledVector(y, -heading.dot(y)).normalize(), z = _z.crossVectors(x, y);
  return out.setFromRotationMatrix(_basis.makeBasis(x, y, z));
}


// Spin of a hand about a bar or shaft that suits several stick poses `[{ position, quaternion }]`.
function settleSpin(figure, base, hold, places, { range = [-1.1, 1.1], step = 0.12, prefer = null } = {}) {
  const spins = [];
  for (let a = range[0]; a <= range[1] + 1e-9; a += step) spins.push(hold.hand ? -a : a);
  let best = null;
  for (const spin of spins) {
    hold.setSpin(spin);
    let cost = prefer ? prefer(spin) : 0;
    for (const p of places) cost += easiestKey(figure, base, hold.hand, [placeKey(hold, p.position, p.quaternion)]).strain;
    if (!best || cost < best.cost) best = { cost, spin };
  }
  hold.setSpin(best.spin);
  return hold;
}

const placeAt = (tip, axis, heading) => Object.freeze({ position: tip.clone(), quaternion: stickQuat(axis, heading) });
const easy = (figure, base, hold, place) => easiestKey(figure, base, hold.hand, [placeKey(hold, place.position, place.quaternion)]);

/** Where a stick stands when its owner stands with it: tip beside the foot, shaft close to plumb. */
export function standingPlace(figure, base, hand, stick, { out = null, ahead = null, lean = null } = {}) {
  const info = stickOf(stick, 'standingPlace'), s = figure.dims.scale, sp = rootSpace(base, hand), use = info.use, long = info.length > 1.25;
  const lateral = out ?? (long ? 0.33 : use === 'dress' ? 0.32 : 0.285), front = ahead ?? (long ? 0.2 : use === 'dress' ? 0.22 : 0.1);
  const tip = sp.point(lateral * s, 0, front * s), tilt = lean ?? (long ? -0.03 : use === 'dress' ? -0.06 : -0.045);
  const axis = V(...sp.dir(tilt, 1, -0.02)).normalize();
  return placeAt(tip, axis, V(...sp.dir(0, 0, 1)));
}

function stander(figure, base, opts, name) {
  const hand = opts.hand ?? 0, stick = opts.stick, info = stickOf(stick, name);
  if (hand !== 0 && hand !== 1) throw new RangeError(`${name}: hand must be 0 or 1`);
  const place = opts.place ?? standingPlace(figure, base, hand, stick, opts), hold = settleSpin(figure, base, holdStick(figure, hand, stick, opts.grip ?? 'handle'), [place], { prefer: (a) => 0.15 * a * a });
  return { hand, stick, info, place, hold, key: easy(figure, base, hold, place), s: figure.dims.scale, sp: rootSpace(base, hand) };
}
const fromStand = (w) => { const from = [null, null]; from[w.hand] = w.key; return from; };

// ── Standing ─────────────────────────────────────────────────────────────────

/**
 * Stands with a cane taking part of the weight: the pelvis settles toward it, away from the weak
 * leg, and drifts back. The tip stays put. `load` is the share of body weight, 0 to 0.25.
 */
export function planCaneStand(figure, base, opts = {}) {
  const w = stander(figure, base, opts, 'planCaneStand'), duration = opts.duration ?? 12, load = clamp(opts.load ?? 0.15, 0, 0.25) / 0.15, side = w.hand ? 1 : -1, s = w.s;
  if (!(duration >= 4)) throw new RangeError('planCaneStand: duration must be at least 4 s');
  const score = createScore(figure, base, { from: fromStand(w) });
  score.prop(w.stick, 0, { hold: w.hold });
  score.wait(w.hand, duration);
  const shift = 0.026 * s * load, t1 = 0.3, on = 1.7, back = Math.max(on + t1 + 0.4, duration - 2);
  for (const [name, v] of [['hips.dx', side * shift], ['hips.dy', -0.007 * s * load], ['hips.roll', side * 0.022 * load], ['spine.roll', -side * 0.017 * load], ['spine.pitch', 0.03 * load], ['head.roll', -side * 0.006 * load]]) {
    score.body(name, v, t1, t1 + on);
    if (back - t1 - on > 2.4) score.body(name, v * 0.72, t1 + on + 0.5, Math.min(back - 0.2, t1 + on + 3.4));
    score.body(name, 0, back, duration - 0.1);
  }
  score.body('head.yaw', -side * 0.22, duration * 0.35, duration * 0.35 + 0.9);
  score.body('head.yaw', 0, duration * 0.7, duration * 0.7 + 0.9);
  return score.finish('poseCaneStand', { duration, info: { ...w } });
}

/**
 * Leans on a long staff planted in front, with one hand high or with both hands stacked. The
 * pelvis moves toward it, the trunk gives a little and one knee eases.
 */
export function planStaffLean(figure, base, opts = {}) {
  const hand = opts.hand ?? 0, stick = opts.stick, info = stickOf(stick, 'planStaffLean'), both = opts.both ?? true, duration = opts.duration ?? 12, s = figure.dims.scale, sp = rootSpace(base, hand), side = hand ? 1 : -1;
  if (!(info.length > 1.05)) throw new RangeError('planStaffLean: a staff of at least 1.05 m is required');
  const place = opts.place ?? placeAt(sp.point((both ? 0.05 : 0.2) * s, 0, 0.37 * s), V(...sp.dir(both ? 0 : -0.05, 1, -0.085)).normalize(), V(...sp.dir(0, 0, 1)));
  // Hands go near the breastbone whatever the length of the staff.
  const reach = base.hips.dy + (both ? 0.33 : 0.36) * s, at = (y) => clamp(y / info.length, 0.3, 0.94);
  const names = anchorsOf(stick).grips.filter((g) => g.name !== 'handle'), near = (y) => names.reduce((a, g) => (Math.abs(g.node.position.y / info.length - at(y)) < Math.abs(a.node.position.y / info.length - at(y)) ? g : a));
  const top = near(reach), hold = settleSpin(figure, base, holdStick(figure, hand, stick, top.name), [place], { range: [-PI, PI], step: 0.2 }), key = easy(figure, base, hold, place);
  const score = createScore(figure, base, {}), take = Math.max(1, score.paceTo(hand, key));
  score.prop(stick, 0, { rest: place, held: true });
  score.move(hand, key, { grasp: true, duration: take, lift: 0.03 });
  if (both) {
    const o = 1 - hand, second = holdStick(figure, o, stick, top.name), up = V(0, 0.098 * s, 0).applyQuaternion(place.quaternion), lower = Object.freeze({ position: place.position.clone().sub(up), quaternion: place.quaternion });
    settleSpin(figure, base, second, [lower], { range: [-PI, PI], step: 0.2 });
    score.move(o, easy(figure, base, second, lower), { grasp: true, at: 0.35, lift: 0.03 });
    score.wait(o, Math.max(0, duration - 1.3 - score.time(o)));
    score.move(o, baseKey(base, o), { release: true, duration: 1.2 });
  }
  const on = Math.max(score.time(hand), 1.7), off = Math.max(on + 2.5, duration - 2.2), dz = 0.048 * s;
  const lean = [['hips.dz', dz], ['hips.dy', -0.016 * s], ['spine.pitch', both ? 0.1 : 0.05], ['head.pitch', both ? -0.05 : -0.02], ['hips.roll', side * 0.03], ['hips.dx', side * 0.024 * s], ['spine.roll', -side * 0.024]];
  for (const [name, v] of lean) { score.body(name, v, on - 0.4, on + 1.3); score.body(name, 0, off, duration - 0.3); }
  score.body('head.yaw', side * 0.3, on + 1.4, on + 2.3);
  score.body('head.yaw', 0, off - 0.6, off + 0.4);
  score.wait(hand, Math.max(0, duration - 1.3 - score.time(hand)));
  score.move(hand, baseKey(base, hand), { release: true, duration: 1.2 });
  return score.finish('poseStaffLean', { duration, info: { place, hold, stick, hand } });
}

// ── Fetching, hooking, tucking ───────────────────────────────────────────────

/** Stage place of a stick in a slot of a cane stand, or leaning against a wall or chair point. */
export function restingPlace(figure, stick, { stand = null, slot = 0, tip = null, top = null, front = [0, 0, 1] } = {}) {
  stickOf(stick, 'restingPlace');
  if (stand) {
    const e = stand.userData.info.slots[slot], stage = figure.root.parent;
    stand.updateWorldMatrix(true, false);
    const p = V(...e.at).applyMatrix4(stand.matrixWorld), d = V(...e.lean).transformDirection(stand.matrixWorld);
    if (stage) { stage.worldToLocal(p); d.applyQuaternion(stage.getWorldQuaternion(Q()).invert()); }
    return placeAt(p, d, V(...front));
  }
  if (!tip || !top) throw new RangeError('restingPlace: give a stand, or the tip and a point the shaft leans on');
  return placeAt(V(...tip), V(...top).sub(V(...tip)), V(...front));
}

/**
 * Picks a stick up from `from` (see `restingPlace`) and brings it to its standing place, or takes
 * it back there with `direction: 'return'`.
 */
export function planStickFetch(figure, base, opts = {}) {
  const w = stander(figure, base, opts, 'planStickFetch'), h = w.hand, s = w.s, from = opts.from;
  if (!from) throw new RangeError('planStickFetch: from is required');
  const back = opts.direction === 'return', bend = leanToReach(figure, base, (b) => easiestKey(figure, b, h, [placeKey(w.hold, from.position, from.quaternion)])), there = bend.key, lean = bend.lean;
  const score = createScore(figure, base, back ? { from: fromStand(w) } : {});
  const clear = easiestKey(figure, base, h, [placeKey(w.hold, from.position.clone().add(V(0, 0.2 * s, 0)).addScaledVector(V(...w.sp.dir(-1, 0, 0)), 0.05 * s), from.quaternion)]);
  if (back) {
    score.prop(w.stick, 0, { hold: w.hold });
    score.move(h, clear, { lift: 0.04, duration: Math.max(1.4, score.paceTo(h, clear)) });
    const t0 = score.time(h);
    score.move(h, there, { duration: 1 });
    const t = score.time(h);
    if (lean) { score.bow(lean, t0 - 0.35, t - 0.05); score.bow(0, t + 0.3, t + 1.35); }
    score.wait(h, 0.2);
    score.prop(w.stick, t + 0.1, { rest: from });
    score.move(h, baseKey(base, h), { release: true, lift: 0.02, duration: 1.2 });
    score.body('head.pitch', 0.2, 0.1, 1.1);
    score.body('head.pitch', 0, t + 0.2, t + 1.2);
  } else {
    score.prop(w.stick, 0, { rest: from });
    const reach = Math.max(1.05, score.paceTo(h, there));
    score.move(h, there, { grasp: true, lift: 0.03, duration: reach });
    const t = score.time(h);
    if (lean) { score.bow(lean, 0.05, Math.max(0.95, t - 0.05)); score.bow(0, t + 0.25, t + 1.35); }
    score.wait(h, 0.22);
    score.prop(w.stick, t + 0.1, { hold: w.hold });
    score.move(h, clear, { duration: 1 });
    score.move(h, w.key, { lift: 0.04, duration: Math.max(1.4, score.paceTo(h, w.key)) });
    score.mark('plant', score.time(h), 0);
    score.wait(h, 0.2);
    score.body('head.pitch', 0.2, 0.1, 1.1);
    score.body('head.pitch', 0, t + 0.5, t + 1.6);
  }
  return score.finish('poseStickFetch', { info: { ...w, lean } });
}

/**
 * Hangs a crook cane over a chair back, a table edge or the other forearm, and leaves it there.
 * `over` is `'forearm'`, or a stage point on top of the edge with `along`, the direction the edge
 * runs (default straight ahead: stand beside a chair, not behind it). `direction: 'unhook'` takes
 * it down again.
 */
export function planHookCane(figure, base, opts = {}) {
  const w = stander(figure, base, opts, 'planHookCane'), h = w.hand, o = 1 - h, s = w.s, hook = w.info.hook, sp = w.sp, over = opts.over ?? 'forearm', unhook = opts.direction === 'unhook';
  if (!hook) throw new RangeError('planHookCane: only a crook can be hooked');
  let point, along, armKey = null;
  if (over === 'forearm') {
    // Hold the other forearm across the waist so the cane lifts only ~15 cm and hooks cleanly
    // without forcing the cane hand into chest-height wrist twist.
    const so = rootSpace(base, o), at = so.point(-0.08 * s, base.hips.dy - 0.1 * s, 0.3 * s);
    armKey = easiestKey(figure, base, o, [poseKey(at, so.dir(-0.85, -0.05, 0.52), so.dir(-0.2, -0.94, -0.25), { shape: resolveHandShape('relaxed') })]);
    const pose = createPoseBuffer(), before = figure.pose;
    copyPose(pose, base);
    Object.assign(pose.hands[o], { pos: [...armKey.pos], quat: [...armKey.quat], hold: 1, swivel: armKey.swivel, elbowCarry: 0, shape: armKey.shape });
    figure.applyPose(pose);
    const st = figure.state.hands[o], f = st.wrist.clone().sub(st.elbow);
    point = st.elbow.clone().addScaledVector(f, 0.65);
    along = f.normalize();
    point.y += 0.048 * s;
    figure.applyPose(before);
  } else { point = V(...over); along = V(...(opts.along ?? sp.dir(0, 0, 1))).normalize(); }
  // The shaft hangs plumb on one side of the edge, the hook closing over it.
  const across = V().crossVectors(UP, along).normalize(), hangs = [1, -1].map((k) => { const q = stickQuat(UP, across.clone().multiplyScalar(k)); return Object.freeze({ position: point.clone().sub(V(...hook.at).applyQuaternion(q)), quaternion: q }); });
  let hung = null, least = Infinity;
  for (const place of hangs) {
    settleSpin(figure, base, w.hold, [place, w.place], { prefer: (a) => 0.1 * a * a });
    const strain = easy(figure, base, w.hold, place).strain + easy(figure, base, w.hold, w.place).strain;
    if (strain < least) { least = strain; hung = place; }
  }
  settleSpin(figure, base, w.hold, [hung, w.place], { prefer: (a) => 0.1 * a * a });
  const q = hung.quaternion;
  const start = easy(figure, base, w.hold, w.place), raised = Object.freeze({ position: hung.position.clone().add(V(0, 0.085 * s, 0)), quaternion: q });
  const high = easy(figure, base, w.hold, raised), low = easy(figure, base, w.hold, hung), stay = opts.stay ?? 3;
  if (!unhook) {
    const s2 = createScore(figure, base, { from: (() => { const f = [null, null]; f[h] = start; return f; })() });
    s2.prop(w.stick, 0, { hold: w.hold });
    if (armKey) s2.move(o, armKey, { lift: 0.02 });
    s2.move(h, high, { lift: 0.06, duration: Math.max(1.5, s2.paceTo(h, high, { spinRate: 140 })) });
    s2.move(h, low, { duration: 0.7 });
    const t = s2.time(h);
    s2.wait(h, 0.2);
    s2.prop(w.stick, t + 0.1, { rest: hung });
    s2.move(h, baseKey(base, h), { release: true, lift: 0.05 });
    if (armKey) s2.wait(o, stay);
    s2.body('head.pitch', 0.18, 0.2, 1.2);
    s2.body('head.pitch', 0, t + 0.2, t + 1.2);
    s2.mark('hook', t, 0);
    return s2.finish('poseHookCane', { info: { ...w, hung, start } });
  }
  const armFrom = [null, null];
  if (armKey) armFrom[o] = armKey;
  const score = createScore(figure, base, { from: armFrom });
  score.prop(w.stick, 0, { rest: hung });
  score.move(h, low, { grasp: true, lift: 0.05 });
  const t = score.time(h);
  score.wait(h, 0.2);
  score.prop(w.stick, t + 0.1, { hold: w.hold });
  score.move(h, high, { duration: 0.7 });
  score.move(h, start, { lift: 0.05, duration: Math.max(1.4, score.paceTo(h, start, { spinRate: 140 })) });
  score.mark('plant', score.time(h), 0);
  if (armKey) { score.wait(o, Math.max(0, t + 1 - score.time(o))); score.move(o, baseKey(base, o), { release: true }); }
  score.body('head.pitch', 0.18, 0.1, 1);
  score.body('head.pitch', 0, t + 0.5, t + 1.5);
  return score.finish('poseHookCane', { info: { ...w, hung, start } });
}

function tuckHold(figure, hand, stick, name, alongGrip = 0) {
  const articulated = figure.hands[hand].articulated;
  // The thumb meets a bend on the crook. Seat the bar slightly behind its
  // crown and angle the grip toward the fingertips to clear the returning leg.
  const crook = name === 'handle' && stick.userData.info.form === 'crook';
  const scale = figure.scale * figure.dims.handScale;
  // A larger mitt leaves more space under its thumb at the same shaft
  // diameter. Bring the thumb end of the bar nearer the wrist to compensate.
  const mittTilt = crook ? clamp(10 + 30 * (1 / scale - 1), 6, 16) : 16;
  const hold = holdStick(figure, hand, stick, name, {
    tilt: articulated ? (crook ? -8 : 14) : mittTilt, alongGrip: crook && articulated ? -0.006 : alongGrip,
    radius: name === 'balance' && articulated ? stick.userData.info.shaftRadius : undefined,
    fit: { seat: crook && articulated ? 0.092 : 0.08, thumbSeed: [0, 10, 0, 22] },
  });
  if (!articulated) {
    // A mitt wraps as one tapered blade, with a separate shorter thumb.
    const grasp = Object.freeze([0, -(0.0135 + hold.object.radius), 0.072]);
    hold.shape = Object.freeze({ ...hold.shape, grasp, curl: 1.65, thumbAbduct: 0.15, thumbOppose: crook ? 0.65 : 0.4 });
  }
  return hold;
}

// Clear a bar along the palm normal before the wrist swings across it.
function clearGrip(key, scale) {
  const thumb = [0, 0.14, 0, 0.18];
  const joints = key.shape.joints.map((q, i) => i < 4 ? thumb[i] : q * 0.2);
  const shape = handShapeFromJoints(joints, key.shape.contact, { grasp: key.shape.grasp });
  const offset = V(0, 0.072 * scale, 0).applyQuaternion(Q().fromArray(key.quat));
  const pos = V(...key.pos).add(offset).toArray();
  return Object.freeze({ ...key, pos: Object.freeze(pos), shape });
}

/** Tucks a stick under the arm that held it, shaft clamped at the ribs and sloping gently down in front, for `stay` seconds. */
export function planTuckStick(figure, base, opts = {}) {
  const side = figure.dims.shoulderX / figure.dims.scale;
  const w = stander(figure, base, { out: side + 0.155, ...opts }, 'planTuckStick');
  const h = w.hand, s = w.s, sp = w.sp, stay = opts.stay ?? 5, L = w.info.length;
  if (L > 1.25) throw new RangeError('planTuckStick: a staff is too long to tuck');
  const o = 1 - h, grip = tuckHold(figure, h, w.stick, 'balance');
  const support = tuckHold(figure, o, w.stick, 'balance', -Math.min(0.18 * s, grip.at.y / 2));
  if (w.info.handleKind === 'bar' && (opts.grip ?? 'handle') === 'handle') w.hold = tuckHold(figure, h, w.stick, 'handle');
  const point = (x, y, z) => sp.point(x * s, base.hips.dy + y * s, z * s);
  const atBalance = (p, q) => ({ position: p.clone().sub(grip.at.clone().applyQuaternion(q)), quaternion: q });
  const outward = V(...sp.dir(1, 0, 0));
  // Present the shaft across the front, with the lower section on the supporting hand's side.
  const carry = atBalance(point(0.08, 0.16, 0.38), stickQuat(V(...sp.dir(0.78, 0.61, 0.09)), outward.clone().negate()));
  const fitKey = (hold, place) => {
    // Keep the loaded wrist at the same angle to the handle throughout
    // the lift. A straight shaft admits free rotation around its axis.
    const bar = hold === w.hold && w.info.handleKind === 'bar';
    const turns = bar ? [(h ? -1 : 1) * (figure.hands[h].articulated ? -35 : -30) * DEG]
      : Array.from({ length: 24 }, (_, i) => (i - 12) * PI / 12);
    const keys = turns.map((a) => placeKey(hold.setSpin(a), place.position, place.quaternion));
    // Leave room for the sleeve when the gripping arm crosses the chest.
    const solved = (fig, hand) => {
      const { elbow, shoulder } = fig.state.hands[hand];
      const width = (hand === h ? 1 : -1) * (elbow.dot(outward) - shoulder.dot(outward));
      return 90 * Math.max(0, 0.085 * s - width);
    };
    const k = easiestKey(figure, base, hold.hand, keys, { body: true, solved });
    hold.setSpin(turns[k.index]);
    return k;
  };
  const hand2 = fitKey(support, carry), balanceAt = fitKey(grip, carry);
  const start = fitKey(w.hold, w.place), initialTurn = w.hold.toProp;
  const lifted = placeAt(sp.point(0.32 * s, 0.32 * s, 0.46 * s), V(...sp.dir(0, 1, -0.09)), V(...sp.dir(0, 0, 1)));
  const raise = fitKey(w.hold, lifted);
  const hand1 = fitKey(w.hold, carry);

  // Once the balance is in hand the cane can roll freely about its shaft. Keep the same
  // hand-to-stick transform so the ferrule follows the wrist all the way around the elbow.
  const turnTo = (p, axis, heading) => {
    const places = Array.from({ length: 24 }, (_, i) => atBalance(p, stickQuat(axis, heading.clone().applyAxisAngle(axis, i * PI / 12))));
    const key = easiestKey(figure, base, h, places.map((t) => placeKey(grip, t.position, t.quaternion)), { body: true });
    return { key, place: places[key.index] };
  };
  const outside = turnTo(point(side + 0.17, 0.12, 0.34), UP, outward);
  const front = point(side + 0.025, -0.065, 0.26), pit = point(side + 0.02, 0.16, -0.02);
  const { key, place: tucked } = turnTo(front, front.clone().sub(pit).normalize(), UP);
  const score = createScore(figure, base, { from: fromStand({ ...w, key: start }) });
  score.prop(w.stick, 0, { hold: w.hold, turn: initialTurn });
  const up = score.move(h, raise, { duration: Math.max(0.8, score.paceTo(h, raise)), out: 0.03 });
  const duration = Math.max(1, score.paceTo(h, hand1));
  score.prop(w.stick, up, { hold: w.hold, regrip: { from: initialTurn, duration } });
  const t1 = score.move(h, hand1, { duration, ahead: 0.08 });
  score.move(o, clearGrip(hand2, s), { at: t1 - 0.15, ahead: 0.08, out: 0.13, lift: 0.1 });
  score.move(o, hand2, { duration: 0.5 });
  const t2 = Math.max(score.time(o), t1) + 0.15;
  score.wait(h, t2 - t1);
  score.wait(o, t2 - score.time(o));
  score.prop(w.stick, t2, { hold: support });
  // Withdraw toward the body and clear the shaft before closing on its balance.
  score.move(h, clearGrip(hand1, s), { duration: 0.5 });
  const approach = clearGrip(balanceAt, s);
  score.move(h, approach, { duration: Math.max(0.9, score.paceTo(h, approach)), out: 0.12, ahead: -0.16 });
  score.move(h, balanceAt, { duration: 0.5 });
  const t3 = score.wait(h, 0.15);
  score.wait(o, t3 - t2);
  score.mark('transfer', t2, t3 - t2, { from: h, support: o });
  score.prop(w.stick, t3, { hold: grip });
  score.move(o, clearGrip(hand2, s), { duration: 0.5 });
  score.wait(h, score.time(o) - t3);
  score.move(o, baseKey(base, o), { release: true, ahead: 0.09, out: 0.085 });
  score.move(h, outside.key, { duration: Math.max(0.9, score.paceTo(h, outside.key, { spinRate: 130 })), ahead: 0.05 });
  score.move(h, key, { duration: Math.max(1, score.paceTo(h, key, { spinRate: 130 })), out: 0.13 });
  score.wait(h, stay);
  score.body('head.pitch', 0.15, 0.2, 1.1);
  score.body('head.pitch', 0, t3, t3 + 1);
  return score.finish('poseTuckStick', { info: { ...w, key: start, start, tucked, grip, support } });
}

// ── Small actions ────────────────────────────────────────────────────────────

/** Taps the ferrule on the floor `taps` times while thinking, head bowed, then stands still. */
export function planStickTap(figure, base, opts = {}) {
  const w = stander(figure, base, opts, 'planStickTap'), taps = opts.taps ?? 3, every = opts.every ?? 0.72, height = (opts.height ?? 0.035) * w.s, side = w.hand ? 1 : -1;
  if (!(Number.isInteger(taps) && taps >= 1 && taps <= 8)) throw new RangeError('planStickTap: one to eight taps');
  if (!(every >= 0.5)) throw new RangeError('planStickTap: taps closer than 0.5 s are not a thinking rhythm');
  const score = createScore(figure, base, { from: fromStand(w) }), t0 = 1.1;
  score.prop(w.stick, 0, { hold: w.hold });
  score.wait(w.hand, t0);
  // Lifted slowly, let down faster: the peak sits past the middle of each beat.
  const rise = (v) => (v < 0.58 ? minJerk(v / 0.58) : 1 - minJerk((v - 0.58) / 0.42));
  score.wait(w.hand, taps * every, { overlay(u, t, p) { p.y += height * rise((t / every) % 1) * (t < taps * every ? 1 : 0); } });
  for (let i = 1; i <= taps; i++) score.mark('tap', t0 + i * every, 0);
  score.wait(w.hand, 1.3);
  const end = t0 + taps * every;
  score.body('head.pitch', 0.24, 0.1, 1);
  score.body('head.roll', side * 0.05, 0.1, 1);
  score.body('head.pitch', 0, end + 0.3, end + 1.2);
  score.body('head.roll', 0, end + 0.3, end + 1.2);
  return score.finish('poseStickTap', { info: { ...w } });
}

/** Points with the stick at `target` (a stage point, default ahead of the hand), holds, and lowers it. */
export function planStickPoint(figure, base, opts = {}) {
  const w = stander(figure, base, opts, 'planStickPoint'), h = w.hand, s = w.s, sp = w.sp, holdFor = opts.stay ?? 1.6;
  if (w.info.length > 1.25) throw new RangeError('planStickPoint: a long staff is not raised to point');
  const at = sp.point(0.2 * s, base.hips.dy + 0.27 * s, 0.38 * s), aim = opts.target ? V(...opts.target).sub(at).normalize() : V(...sp.dir(0.12, 0.13, 1)).normalize();
  // Tip leads: the shaft runs from the hand out along the aim.
  const grip = w.info.handleKind === 'bar' ? holdStick(figure, h, w.stick, 'handle', { tilt: 24 }) : w.hold, places = [];
  for (let i = 0; i < 16; i++) { const q = stickQuat(aim.clone().negate(), V(0, 1, 0).applyAxisAngle(aim, (i * PI) / 8)); places.push(Object.freeze({ position: at.clone().sub(grip.at.clone().applyQuaternion(q)), quaternion: q })); }
  settleSpin(figure, base, grip, [w.place], { prefer: (a) => 0.15 * a * a });
  const out = easiestKey(figure, base, h, places.map((p) => placeKey(grip, p.position, p.quaternion))), start = easy(figure, base, grip, w.place);
  const score = createScore(figure, base, { from: (() => { const f = [null, null]; f[h] = start; return f; })() }), go = Math.max(1.5, score.paceTo(h, out));
  score.prop(w.stick, 0, { hold: grip });
  score.move(h, out, { duration: go, ahead: 0.03 });
  score.wait(h, holdFor, { overlay(u, t, p) { p.addScaledVector(aim, 0.018 * s * Math.sin(PI * clamp(t / 0.9)) ** 2); } });
  score.move(h, start, { duration: Math.max(1.5, go) });
  score.mark('plant', score.time(h), 0);
  score.wait(h, 0.2);
  const c = Math.cos(base.root.yaw), n = Math.sin(base.root.yaw), yaw = clamp(Math.atan2(aim.x * c - aim.z * n, aim.x * n + aim.z * c), -0.9, 0.9);
  score.body('head.yaw', yaw * 0.7, 0.05, 0.75);
  score.body('spine.pitch', 0.03, 0.4, go);
  score.body('head.yaw', 0, go + holdFor + 0.2, go + holdFor + 1);
  score.body('spine.pitch', 0, go + holdFor, go + holdFor + 1.2);
  return score.finish('poseStickPoint', { info: { ...w, hold: grip, start, aim } });
}

/**
 * Shifts the grip. On a staff the hand moves to another grip (`to`, default `'mid'`) while the staff
 * stands on its ferrule; on a cane the fingers open and settle again, rolled a little on the handle.
 */
export function planShiftGrip(figure, base, opts = {}) {
  const long = stickOf(opts.stick, 'planShiftGrip').length > 1.25, w = stander(figure, base, { grip: long ? 'high' : 'handle', ...opts }, 'planShiftGrip'), h = w.hand, to = opts.to ?? (long ? 'mid' : null), grip = opts.grip ?? (long ? 'high' : 'handle');
  const next = holdStick(figure, h, w.stick, to ?? grip);
  if (to) settleSpin(figure, base, next, [w.place], { range: [-PI, PI], step: 0.2 });
  else next.setSpin(w.hold.spin + (h ? 0.2 : -0.2));
  const key = easy(figure, base, next, w.place), score = createScore(figure, base, { from: fromStand(w) });
  if (key.reach > 0.985) throw new RangeError(`planShiftGrip: the "${to}" grip is out of reach without bending`);
  score.prop(w.stick, 0, { hold: w.hold });
  score.wait(h, 0.35);
  // The stick stands on its tip meanwhile, so it does not move at all.
  score.prop(w.stick, 0.35, { rest: w.place, held: true });
  if (to) score.move(h, key, { grasp: true, out: 0.035, duration: Math.max(0.9, score.paceTo(h, key)) });
  else {
    const open = Object.freeze({ ...w.key, shape: resolveHandShape('open_gesture'), pos: Object.freeze([w.key.pos[0], w.key.pos[1] + 0.012 * w.s, w.key.pos[2]]) });
    score.move(h, open, { duration: 0.55 });
    score.move(h, key, { grasp: true, duration: 0.65 });
  }
  const t = score.time(h);
  score.wait(h, 0.35);
  score.prop(w.stick, t + 0.1, { hold: next });
  score.body('head.pitch', 0.16, 0.05, 0.75);
  score.body('head.pitch', 0, t, t + 0.8);
  return score.finish('poseShiftGrip', { duration: t + 0.9, info: { ...w, next } });
}

// ── Sitting down and standing up ─────────────────────────────────────────────

const TRANSFER_SECONDS = Object.freeze({ stand: 2.9, sit: 3 });

/**
 * Chair transfer with a cane in one hand (`direction` 'stand' or 'sit'). The cane stands beside
 * the front foot throughout and takes the push; the free hand presses on the thigh or armrest. The
 * body follows `poseSitStand`, slowed to the pace of someone who needs the cane.
 */
export function planCaneSitStand(figure, base, opts = {}) {
  const { seat, stick, hand = 0, direction = 'stand' } = opts, info = stickOf(stick, 'planCaneSitStand'), s = figure.dims.scale, duration = opts.duration ?? TRANSFER_SECONDS[direction];
  if (!seat) throw new RangeError('planCaneSitStand: seat is required');
  if (!duration || info.length > 1.25) throw new RangeError('planCaneSitStand: a cane and direction "stand" or "sit" are required');
  const ff = opts.footForward ?? 0.36 * s, r = { x: seat.x, y: seat.floorY ?? 0, z: seat.z, yaw: seat.yaw }, sp = rootSpace({ root: r }, hand), body = (u) => poseSitStand(figure, { seat, u, direction, footForward: ff });
  const hold = holdStick(figure, hand, stick, 'handle'), stops = [0, 0.3, 0.55, 0.8, 1].map((u) => copyPose(createPoseBuffer(), body(u)));
  // One cane position and one grip have to serve the whole movement.
  let place = null, best = null;
  for (const out of [0.25, 0.31, 0.37]) for (const ahead of [-0.06, 0.04, 0.14]) {
    const spot = placeAt(sp.point(out * s, 0, ff + ahead * s), V(...sp.dir(-0.03, 1, -0.03)).normalize(), V(...sp.dir(0, 0, 1)));
    for (let a = -1.1; a <= 1.1; a += 0.22) {
      hold.setSpin(hand ? -a : a);
      let cost = 0.1 * a * a;
      for (const b of stops) cost = Math.max(cost, easiestKey(figure, b, hand, [placeKey(hold, spot.position, spot.quaternion)], { swivels: [-0.95, -0.6, -0.25] }).strain);
      if (!best || cost < best.cost) { best = { cost, spin: hold.spin }; place = spot; }
    }
  }
  hold.setSpin(best.spin);
  const ends = [stops[0], stops[4]], keys = ends.map((b) => easy(figure, b, hold, place)), out = createPoseBuffer(), frames = createBodyFrames();
  const at = (t) => {
    const u = clamp(t / duration), pose = copyPose(out, body(u)), h = pose.hands[hand], k = keys[0];
    h.pos[0] = k.pos[0]; h.pos[1] = k.pos[1]; h.pos[2] = k.pos[2];
    const q = pose._pool.handQuat[hand];
    q[0] = k.quat[0]; q[1] = k.quat[1]; q[2] = k.quat[2]; q[3] = k.quat[3];
    h.quat = q; h.hold = 1; h.roll = 0; h.elbowCarry = 0; h.floor = null;
    h.swivel = lerp(keys[0].swivel, keys[1].swivel, minJerk(u));
    h.shape = hold.shape;
    return pose;
  };
  const stage = figure.root.parent, qs = Q();
  return Object.freeze({
    name: 'poseCaneSitStand', figure, base: ends[0], duration, info: { hold, place, strain: best.cost, hand, stick, direction }, events: Object.freeze([]), props: [stick], frames, at,
    apply(t) {
      figure.applyPose(at(t));
      if (stick.userData.nx?.prop) stick.userData.nx.prop.held = true;
      hold.attach(qs.copy(figure.root.quaternion).multiply(figure.arms[hand].end.quaternion).multiply(hold.toProp));
      return out;
    },
    propAt(obj, t, p, q) { p.copy(place.position); q.copy(place.quaternion); return p; },
    seat() { setStageTransform(stick, stage, place.position, place.quaternion); },
  });
}

// ── Walking ──────────────────────────────────────────────────────────────────

/**
 * Styles of `planStickWalk`. `every` counts footfalls of the paired leg between plants, `stance` is
 * the share of that interval the tip stays down, `out` and `ahead` place it relative to the body's
 * path and the paired foot (m at `RIG.height`), `lift` is the height of the swing, `flick` how far a
 * dress stick is thrown forward, and `sway` the share of the tip's travel that the hand follows.
 */
export const STICK_GAITS = Object.freeze({
  support: Object.freeze({ every: 1, stance: 0.43, out: 0.315, ahead: -0.06, lift: 0.026, flick: 0, sway: 0.17, load: 0.15, use: 'support', basis: 'BRADLEY2011, SPRINT2016, KAWASE2024' }),
  dress: Object.freeze({ every: 2, stance: 0.26, out: 0.29, ahead: 0.04, lift: 0.055, flick: 0.38, sway: 0.26, load: 0, use: 'dress', basis: 'design value' }),
  pole: Object.freeze({ every: 1, stance: 0.52, out: 0.31, ahead: -0.06, lift: 0.042, flick: 0, sway: 0.38, load: 0.06, use: 'pole', basis: 'PELLEGRINI2018' }),
  staff: Object.freeze({ every: 1, stance: 0.56, out: 0.33, ahead: 0.12, lift: 0.05, flick: 0, sway: 0.32, load: 0.04, use: 'staff', basis: 'design value' }),
});

/** Smooth C1 saturation into `[lo, hi]` with no hard derivative corner. */
function softClamp(x, lo, hi) {
  const mid = 0.5 * (lo + hi), half = 0.5 * (hi - lo);
  return half > 1e-9 ? mid + half * Math.tanh((x - mid) / half) : mid;
}

/** Smooth C1 upper cap: approaches `cap` smoothly without a slope discontinuity. */
function softCap(x, cap) {
  return cap > 1e-9 ? cap * Math.tanh(x / cap) : 0;
}

/**
 * Lays a stick over a walk plan. The result is a plan of the same shape, so a second overlay can
 * take the other hand (two poles).
 *
 *   walk      plan from `planWalk` or `planPaceLoop`
 *   style     key of `STICK_GAITS`
 *   hand      0 right, 1 left
 *   weakSide  support gait: the leg that is spared, 0 or 1; default opposite the hand
 *   loadShare support gait: share of body weight on the cane, up to 0.25
 */
export function planStickWalk(figure, { walk, stick, hand = 0, style = null, weakSide = null, loadShare = null, grip = null, fps = 60 } = {}) {
  const info = stickOf(stick, 'planStickWalk'), kind = style ?? info.use, G = STICK_GAITS[kind], s = figure.dims.scale, side = hand ? 1 : -1;
  if (!G) throw new RangeError(`planStickWalk: unknown style "${kind}" (expected ${Object.keys(STICK_GAITS).join(', ')})`);
  if (!walk?.footholds || !walk.windows || typeof walk.pose !== 'function') throw new RangeError('planStickWalk: walk must be a plan with pose, footholds and windows');
  const paired = weakSide ?? 1 - hand, { startFrame: f0, endFrame: f1, footholds, windows } = walk, load = clamp(loadShare ?? G.load, 0, 0.25);
  const falls = footholds.map((f, k) => (f.foot === paired ? k : -1)).filter((k) => k >= 0).filter((_, i) => i % G.every === 0);
  if (!falls.length) throw new RangeError('planStickWalk: the walk has no step of the paired leg');
  // Snapshot the body root per query so stacked overlays (which reuse a pose buffer) never alias.
  const rootAt = (frame) => { const p = walk.pose(clamp(frame, f0, f1)), r = p.root; return { x: r.x, y: r.y || 0, z: r.z, yaw: r.yaw || 0, hy: (r.y || 0) + (p.hips.dy || 0) }; };
  const slot = (f1 - f0) / footholds.length;

  // Plants: standing start, one per chosen footfall, and the stop beside the last foot.
  const plants = [], floorOf = (f) => f.pos[1], put = (r, along, y) => {
    const c = Math.cos(r.yaw), n = Math.sin(r.yaw), o = side * G.out * s;
    return V(r.x + o * c + along * n, y, r.z - o * n + along * c);
  };
  const begin = rootAt(f0), finish = rootAt(f1), idleAhead = (kind === 'pole' ? 0.12 : 0.1) * s;
  const firstStrike = windows[falls[0]][1];
  const firstOff = Math.max(f0 + 2, Math.min(windows[falls[0]][0] - 0.1 * slot, firstStrike - 0.95 * slot));
  plants.push({ from: -Infinity, to: firstOff, tip: put(begin, idleAhead, begin.y || 0), start: true });
  for (let i = 0; i < falls.length; i++) {
    const k = falls[i], strike = windows[k][1], foot = footholds[k], r = rootAt(strike), next = i + 1 < falls.length ? windows[falls[i + 1]][1] : Infinity;
    // Distance along the path from body to foot, then a little further.
    const along = (foot.pos[0] - r.x) * Math.sin(r.yaw) + (foot.pos[2] - r.z) * Math.cos(r.yaw) + G.ahead * s, stride = next === Infinity ? 2 * slot * G.every : next - strike;
    const last = i === falls.length - 1, nearEnd = f1 - strike < 1.3 * slot;
    const tip = last && nearEnd ? put(finish, Math.min(along, idleAhead), floorOf(foot)) : put(r, along, floorOf(foot));
    plants.push({ from: strike, to: last ? Infinity : strike + G.stance * stride, tip, foothold: k, last });
  }
  if (plants[1].from - plants[0].to < 6) plants[0].to = Math.max(f0 + 1, plants[1].from - 6);

  const spanOf = (frame) => { let i = plants.length - 1; while (i > 0 && frame < plants[i].from) i--; return i; };
  const down = (frame) => frame <= plants[spanOf(frame)].to;

  // Pick a natural walking grip: `handle` for canes and poles; on long staffs, the shaft grip
  // nearest chest/elbow height (~0.58 of stature) so the forearm never crowds the shoulder.
  const gripFrames = anchorsOf(stick).grips, names = gripFrames.map((g) => g.name);
  let chosenGrip = grip;
  if (!chosenGrip) {
    if (names.includes('handle')) chosenGrip = 'handle';
    else {
      const targetY = 0.58 * figure.dims.height;
      chosenGrip = gripFrames.reduce((a, b) => (Math.abs(b.node.position.y - targetY) < Math.abs(a.node.position.y - targetY) ? b : a)).name;
    }
  }
  const hold = holdStick(figure, hand, stick, chosenGrip), at = hold.at, rise = at.y, back = at.x;
  const tipNow = V(), handNow = V(), axis = V(), ahead = V(), seat = V(), q = Q(), tmp = V();
  const swingH0 = V(), swingH1 = V(), swingA0 = V(), swingA1 = V(), swingPitchAxis = V();
  const scratch = createPoseBuffer(), frames = createBodyFrames();

  // Hand position and shaft direction for a tip at `tipPt` relative to root `r`.
  const leanCap = kind === 'pole' ? 0.55 * rise : 0.4 * rise;
  function plantedHand(tipPt, r, outHand, outAxis) {
    const c = Math.cos(r.yaw), n = Math.sin(r.yaw);
    const along = (tipPt.x - r.x) * n + (tipPt.z - r.z) * c;
    const lateral = side * ((tipPt.x - r.x) * c - (tipPt.z - r.z) * n);
    const fwdMax = kind === 'support' ? 0.18 * s : kind === 'dress' ? 0.22 * s : 0.32 * s;
    const fwdBase = kind === 'support' ? 0.035 * s : 0.065 * s;
    const fwd = softClamp(fwdBase + G.sway * (along - 0.02 * s) + (kind === 'pole' ? 0.1 * s : 0), -0.09 * s, fwdMax);
    const wide = lerp((kind === 'pole' ? 0.275 : kind === 'support' ? 0.223 : 0.24) * s, lateral, kind === 'staff' || kind === 'pole' ? 0.82 : kind === 'dress' ? 0.62 : 0.68);
    outHand.set(r.x + side * wide * c + fwd * n, 0, r.z - side * wide * n + fwd * c);
    const dx = outHand.x - tipPt.x, dz = outHand.z - tipPt.z, flat = Math.hypot(dx, dz), lean = softCap(flat, leanCap);
    if (flat > 1e-6) { outHand.x = tipPt.x + (dx * lean) / flat; outHand.z = tipPt.z + (dz * lean) / flat; }
    outHand.y = tipPt.y + Math.sqrt(Math.max(1e-6, rise * rise - lean * lean));
    outAxis.subVectors(outHand, tipPt).normalize();
  }

  // Express a stage XZ offset in a root frame (side-signed lateral, forward).
  function toRootLocal(pt, r) {
    const c = Math.cos(r.yaw), n = Math.sin(r.yaw), dx = pt.x - r.x, dz = pt.z - r.z;
    return [side * (dx * c - dz * n), dx * n + dz * c];
  }

  // Cubic Hermite interpolation matching exact value AND velocity at both endpoints.
  function hermite(u, T, x0, v0, x1, v1) {
    const u2 = u * u, u3 = u2 * u;
    return (2 * u3 - 3 * u2 + 1) * x0 + (u3 - 2 * u2 + u) * (v0 * T) + (-2 * u3 + 3 * u2) * x1 + (u3 - u2) * (v1 * T);
  }

  // Precompute planted-boundary hand positions, local velocities and shaft states for every swing
  // so lift-off and plant join C1 smoothly with zero velocity corner.
  const swingEnds = plants.map((P, idx) => {
    const next = plants[idx + 1];
    if (!next || !Number.isFinite(P.to)) return null;
    const eps = 0.5, t0 = P.to, t1 = next.from;
    const r0 = rootAt(t0), r0p = rootAt(Math.max(f0, t0 - eps));
    const r1 = rootAt(t1), r1n = rootAt(Math.min(f1, t1 + eps));
    const h0 = V(), a0 = V(), h0p = V(), a0p = V(), h1 = V(), a1 = V(), h1n = V(), a1n = V();
    plantedHand(P.tip, r0, h0, a0);
    plantedHand(P.tip, r0p, h0p, a0p);
    plantedHand(next.tip, r1, h1, a1);
    plantedHand(next.tip, r1n, h1n, a1n);
    const l0 = toRootLocal(h0, r0), l0p = toRootLocal(h0p, r0p);
    const l1 = toRootLocal(h1, r1), l1n = toRootLocal(h1n, r1n);
    const hy0 = h0.y - r0.hy, hy0p = h0p.y - r0p.hy;
    const hy1 = h1.y - r1.hy, hy1n = h1n.y - r1n.hy;
    const dt0 = Math.max(1e-6, t0 - Math.max(f0, t0 - eps)), dt1 = Math.max(1e-6, Math.min(f1, t1 + eps) - t1);
    const vl0 = [(l0[0] - l0p[0]) / dt0, (l0[1] - l0p[1]) / dt0];
    const vl1 = [(l1n[0] - l1[0]) / dt1, (l1n[1] - l1[1]) / dt1];
    const T = Math.max(1e-6, t1 - t0), maxVhy = (0.065 * s) / T;
    const vhy0 = clamp((hy0 - hy0p) / dt0, -maxVhy, maxVhy), vhy1 = clamp((hy1n - hy1) / dt1, -maxVhy, maxVhy);
    // Express shaft axis in root-local (side-signed lateral, up, forward) so swings follow curves naturally.
    const axLocal = (a, r) => {
      const c = Math.cos(r.yaw), n = Math.sin(r.yaw);
      return [side * (a.x * c - a.z * n), a.y, a.x * n + a.z * c];
    };
    const al0 = axLocal(a0, r0), al0p = axLocal(a0p, r0p);
    const al1 = axLocal(a1, r1), al1n = axLocal(a1n, r1n);
    const val0 = [(al0[0] - al0p[0]) / dt0, (al0[1] - al0p[1]) / dt0, (al0[2] - al0p[2]) / dt0];
    const val1 = [(al1n[0] - al1[0]) / dt1, (al1n[1] - al1[1]) / dt1, (al1n[2] - al1[2]) / dt1];
    return { h0, a0, h1, a1, l0, l1, vl0, vl1, hy0, hy1, vhy0, vhy1, al0, al1, val0, val1, T };
  });

  /** Tip and handle for a frame, given the walking pose of that frame. */
  function solve(frame, pose, out) {
    const i = spanOf(frame), P = plants[i], N = plants[i + 1], r = pose.root, c = Math.cos(r.yaw), n = Math.sin(r.yaw), held = frame <= P.to;
    ahead.set(n, 0, c);
    let swing = 0;
    if (held) {
      tipNow.copy(P.tip);
      plantedHand(tipNow, r, handNow, axis);
    } else {
      // Unified C1 Hermite swing in the body-local frame: hand and shaft match exact planted
      // position and velocity at lift-off and touchdown, follow curves cleanly outside the leg,
      // and keep `tipNow.y = floor + G.lift * s * hump >= floor` without ever dropping the hand.
      swing = clamp((frame - P.to) / (N.from - P.to));
      const w = minJerk(swing), hump = Math.sin(PI * swing) ** 2, ends = swingEnds[i];
      const wide0 = hermite(swing, ends.T, ends.l0[0], ends.vl0[0], ends.l1[0], ends.vl1[0]);
      const extraOut = G.flick ? Math.max(0, 0.30 * s - wide0) + 0.045 * s : kind === 'support' ? 0.014 * s : Math.max(0, (G.out + 0.025) * s - wide0) + 0.025 * s;
      const wide = wide0 + extraOut * hump;
      const fwd = hermite(swing, ends.T, ends.l0[1], ends.vl0[1], ends.l1[1], ends.vl1[1]) - (kind === 'support' ? 0.035 * s * hump * swing : 0);
      handNow.set(r.x + side * wide * c + fwd * n, 0, r.z - side * wide * n + fwd * c);
      const axLat = hermite(swing, ends.T, ends.al0[0], ends.val0[0], ends.al1[0], ends.val1[0]);
      const axUp = hermite(swing, ends.T, ends.al0[1], ends.val0[1], ends.al1[1], ends.val1[1]);
      const axFwd = hermite(swing, ends.T, ends.al0[2], ends.val0[2], ends.al1[2], ends.val1[2]);
      axis.set(side * axLat * c + axFwd * n, Math.max(0.2, axUp), -side * axLat * n + axFwd * c).normalize();
      if (G.flick) {
        const throwAmp = G.flick * clamp(((N.from - P.to) / fps - 0.65) / 0.8) * hump;
        // Rotate top backward around right = (-c, 0, n), swinging the bottom ferrule forward (+ahead).
        swingPitchAxis.set(-c, 0, n);
        axis.applyAxisAngle(swingPitchAxis, throwAmp).normalize();
      }
      // Carry the swinging hand relative to the vaulting pelvis/shoulder so mid-swing vaulting
      // lifts the stick naturally instead of pulling the arm into reach lock.
      const hy = (r.y || 0) + (pose.hips.dy || 0) + hermite(swing, ends.T, ends.hy0, ends.vhy0, ends.hy1, ends.vhy1);
      handNow.y = hy + G.lift * s * hump;
      tipNow.copy(handNow).addScaledVector(axis, -rise);
      const minTipY = lerp(P.tip.y, N.tip.y, w) + 0.002 * hump;
      if (tipNow.y < minTipY) {
        const liftUp = minTipY - tipNow.y;
        handNow.y += liftUp;
        tipNow.y = minTipY;
      }
      // Keep the swinging ferrule clear of the leg on tight curves.
      const tipLat = ((tipNow.x - r.x) * c - (tipNow.z - r.z) * n) * side;
      const minLat = (G.out + 0.025) * s;
      if (tipLat < minLat) {
        tipNow.addScaledVector(tmp.set(side * c, 0, -side * n), (minLat - tipLat) * hump);
        axis.subVectors(handNow, tipNow).normalize();
      }
    }
    // Level the handle's setback with the shaft, then seat the stick on its tip.
    stickQuat(axis, ahead, q);
    seat.set(back, 0, 0).applyQuaternion(q);
    handNow.add(seat);
    out.held = held; out.swing = swing; out.index = i;
    return out;
  }

  // One hand position on the handle for the whole walk, chosen over a stride.
  const state = { held: false, swing: 0, index: 0 }, stickQ = Q(), places = [];
  const mid = plants[Math.min(plants.length - 1, 1 + (plants.length > 3 ? 1 : 0))], look = [plants[0].to, mid.from, mid.to === Infinity ? f1 : lerp(mid.from, mid.to, 0.5), mid.to === Infinity ? f1 : mid.to];
  for (const f of look) {
    const pose = walk.pose(clamp(f, f0, f1));
    copyPose(scratch, pose);
    solve(clamp(f, f0, f1), scratch, state);
    places.push({ base: copyPose(createPoseBuffer(), scratch), position: tipNow.clone(), quaternion: q.clone() });
  }
  const round = info.handleKind === 'shaft' || !names.includes('handle') || info.handleKind === 'knob';
  let best = null;
  for (let a = round ? -PI : -1.2; a <= (round ? PI : 1.2); a += round ? 0.21 : 0.12) {
    hold.setSpin(a);
    for (const swivel of [-0.95, -0.72, -0.5, -0.28]) {
      let cost = round ? 0 : 0.1 * a * a;
      for (const p of places) cost += easiestKey(figure, p.base, hand, [placeKey(hold, p.position, p.quaternion)], { swivels: [swivel], elbow: kind === 'support' ? 26 * DEG : null }).strain;
      if (!best || cost < best.cost) best = { cost, spin: a, swivel };
    }
  }
  hold.setSpin(best.spin);

  // A round knob turns inside the fingers, so the hand follows only part of the swing of the shaft.
  const loose = info.handleKind === 'knob' && hold.frame.name === 'handle' ? 0.45 : 1, restQ = Q();
  const buffer = createPoseBuffer(), handQ = Q(), shape = hold.shape;
  const weight = clamp(load / 0.15, 0, 1.6);
  function pose(frameRaw) {
    const frame = clamp(frameRaw, f0, f1), p = copyPose(buffer, walk.pose(frame));
    // Posture first, since the shoulder carries the hand.
    if (weight > 0) {
      // Walking speed gates the posture in and out at both ends of the path.
      const env = minJerk(clamp((frame - f0) / (1.4 * slot))) * minJerk(clamp((f1 - frame) / (1.4 * slot))), i = spanOf(frame), P = plants[i], len = (Number.isFinite(P.to) ? P.to : f1) - (Number.isFinite(P.from) ? P.from : f0);
      const press = P.start || P.last ? 0 : Math.sin(PI * clamp((frame - P.from) / Math.max(1, len))) ** 2, bow = 0.05 * weight * env;
      // Upright trunk, eyes a little ahead, pelvis held level over the spared leg.
      p.spine.pitch += bow;
      p.head.pitch -= 0.35 * bow;
      p.hips.roll *= 1 - 0.45 * Math.min(1, weight) * press;
      p.hips.dx += side * 0.01 * s * weight * press * env;
      if (p.spineDistribution) { p.spineDistribution.lumbar.pitch += 0.42 * bow; p.spineDistribution.thoracic.pitch += 0.58 * bow; }
    }
    solve(frame, p, state);
    const h = p.hands[hand];
    h.pos[0] = handNow.x; h.pos[1] = handNow.y; h.pos[2] = handNow.z;
    if (loose < 1) restQ.copy(stickQuat(UP, ahead, restQ)).slerp(q, loose); else restQ.copy(q);
    handQ.copy(restQ).multiply(hold.toHand);
    stickQ.copy(q);
    const b = p._pool.handQuat[hand];
    b[0] = handQ.x; b[1] = handQ.y; b[2] = handQ.z; b[3] = handQ.w;
    h.quat = b; h.hold = 1; h.roll = 0; h.elbowCarry = 0; h.floor = null; h.swivel = best.swivel; h.shape = shape;
    return p;
  }

  return Object.freeze({
    ...walk, pose, startPose: () => pose(f0), endPose: () => pose(f1),
    stick, hand, style: kind, paired, hold, loadShare: load, slot, fps, walk,
    /** Plants in order: frames `from` and `to`, the floor point `tip`, and the footfall they go with. */
    plants: Object.freeze(plants.map((p) => Object.freeze({ ...p, tip: Object.freeze(p.tip.toArray()), strike: p.foothold === undefined ? null : windows[p.foothold][1] }))),
    planted: down,
    /** Seats the stick in the solved hand, as the last `pose` left it; call after `applyPose`. */
    attach() {
      if (stick.userData.nx?.prop) stick.userData.nx.prop.held = true;
      hold.attach(stickQ);
    },
    apply(frame) { const p = pose(frame); figure.applyPose(p); this.attach(); return p; },
  });
}

export const poseStickWalk = (plan, frame) => plan.pose(frame);
export const applyStickWalk = (figure, plan, frame) => { if (plan.hold.attach && figure) return plan.apply(frame); throw new RangeError('applyStickWalk: expected a figure and a stick walk plan'); };

// Lowest gap between the shaft and both legs, from capsules along thigh and shin.
const _a = V(), _b = V(), _c = V(), _d = V(), _r = V(), _u = V(), _w = V();
function segmentGap(p1, q1, p2, q2) {
  _u.subVectors(q1, p1); _w.subVectors(q2, p2); _r.subVectors(p1, p2);
  const a = _u.dot(_u), e = _w.dot(_w), f = _w.dot(_r), c = _u.dot(_r), b = _u.dot(_w), den = a * e - b * b;
  let x = den > 1e-12 ? clamp((b * f - c * e) / den) : 0, y = (b * x + f) / e;
  if (y < 0) { y = 0; x = clamp(-c / a); } else if (y > 1) { y = 1; x = clamp((b - c) / a); }
  return Math.hypot(p1.x + _u.x * x - p2.x - _w.x * y, p1.y + _u.y * x - p2.y - _w.y * y, p1.z + _u.z * x - p2.z - _w.z * y);
}

/** Smallest distance in metres between a stick's shaft and the trousers of a posed figure. */
export function stickLegGap(figure, stick) {
  const info = stickOf(stick, 'stickLegGap'), s = figure.dims.scale;
  stick.updateWorldMatrix(true, false);
  _a.set(0, info.tipRadius, 0).applyMatrix4(stick.matrixWorld);
  _b.set(0, info.length * 0.93, 0).applyMatrix4(stick.matrixWorld);
  let gap = Infinity;
  for (const leg of figure.legs) {
    leg.start.getWorldPosition(_c);
    figure.body.localToWorld(_d.copy(leg.mid));
    gap = Math.min(gap, segmentGap(_a, _b, _c, _d) - 0.093 * s);
    figure.body.localToWorld(_c.copy(leg.end.position));
    gap = Math.min(gap, segmentGap(_a, _b, _d, _c) - 0.078 * s);
  }
  return gap - info.shaftRadius;
}

/**
 * Checks a walk with a stick frame by frame: the tip fixed while planted and never under the
 * floor, plants in step with the paired foot, the cane in the hand opposite the weak leg, one plant
 * per stride, stance share, shaft lean, elbow and wrist, and room for the legs. `observe(frame)`
 * may replace `plan.apply` to audit altered motion.
 */
export function auditStickWalk(figure, plan, { limits = STICK_LIMITS, observe = null, weakSide = null, step = 1 } = {}) {
  const violations = [], info = plan.stick.userData.info, support = plan.style === 'support', tip = V(), first = V(), top = V(), stage = figure.root.parent, angles = { flex: 0, dev: 0, twist: 0, elbow: 0 };
  const add = (code, frame, measured, required, note) => { const twin = violations.find((v) => v.code === code); if (twin) { twin.count++; if (Math.abs(measured) > Math.abs(twin.measured)) { twin.measured = measured; twin.frame = frame; } } else violations.push({ code, frame, measured, required, note, count: 1 }); };
  const measured = { slip: 0, sink: 0, legGap: Infinity, lean: 0, strain: 0, elbow: [Infinity, -Infinity], residual: 0 };
  const weak = weakSide ?? (support ? plan.paired : null);
  if (support && weak === plan.hand) add('CANE_ON_WEAK_SIDE', plan.startFrame, plan.hand, 1 - weak, 'the cane belongs in the hand opposite the weak leg');
  let index = -1;
  const local = (v) => (stage ? stage.worldToLocal(v) : v);
  for (let f = plan.startFrame; f <= plan.endFrame + 1e-9; f += step) {
    if (observe) observe(f); else plan.apply(f);
    plan.stick.updateWorldMatrix(true, false);
    local(tip.set(0, 0, 0).applyMatrix4(plan.stick.matrixWorld));
    local(top.set(0, info.length, 0).applyMatrix4(plan.stick.matrixWorld));
    let i = plan.plants.length - 1;
    while (i > 0 && f < plan.plants[i].from) i--;
    const P = plan.plants[i], on = f <= P.to;
    if (on && i !== index) { index = i; first.copy(tip); }
    const floor = P.tip[1];
    if (on) {
      const slip = tip.distanceTo(first);
      measured.slip = Math.max(measured.slip, slip);
      if (slip > limits.slip) add('FERRULE_SLIP', f, slip, limits.slip, 'the tip moves while it carries weight');
      const off = Math.abs(tip.y - floor);
      if (off > limits.slip) add('FERRULE_OFF_FLOOR', f, off, limits.slip, 'a planted tip hovers or sinks');
      const lean = Math.acos(clamp((top.y - tip.y) / info.length, -1, 1));
      measured.lean = Math.max(measured.lean, lean);
      if (lean > limits.lean * (plan.style === 'pole' ? 1.6 : 1)) add('SHAFT_LEAN', f, lean, limits.lean, 'the shaft leans too far under load');
      if (support && !P.start && !P.last) {
        armAngles(figure, plan.hand, angles);
        measured.elbow[0] = Math.min(measured.elbow[0], angles.elbow);
        measured.elbow[1] = Math.max(measured.elbow[1], angles.elbow);
        if (angles.elbow < limits.elbow[0] || angles.elbow > limits.elbow[1]) add('CANE_ELBOW', f, angles.elbow, limits.elbow, 'the elbow is too straight or too bent for a fitted cane');
      }
    }
    const low = tip.y - Math.min(floor, plan.plants[Math.min(i + 1, plan.plants.length - 1)].tip[1]);
    measured.sink = Math.max(measured.sink, -low);
    if (low < -limits.floor) add('FERRULE_BELOW_FLOOR', f, low, -limits.floor, 'the tip passes through the floor');
    const gap = stickLegGap(figure, plan.stick);
    measured.legGap = Math.min(measured.legGap, gap);
    if (gap < limits.legClearance) add('STICK_HITS_LEG', f, gap, limits.legClearance, 'the shaft runs into a leg');
    measured.residual = Math.max(measured.residual, figure.state.hands[plan.hand].residual);
    measured.strain = Math.max(measured.strain, wristStrain(armAngles(figure, plan.hand, angles)));
  }
  // Rhythm, from the plants themselves.
  const steps = plan.footholds.map((h, k) => ({ foot: h.foot, strike: plan.windows[k][1] })).filter((x) => x.foot === (weak ?? plan.paired)), plants = plan.plants.filter((p) => !p.start);
  for (const p of plants) {
    const off = Math.min(...steps.map((x) => Math.abs(x.strike - p.from)));
    if (support && off > limits.sync) add('PLANT_OUT_OF_STEP', p.from, off, limits.sync, 'the cane lands apart from the weak foot');
  }
  if (support && plants.length !== steps.length) add('PLANTS_PER_STRIDE', plan.startFrame, plants.length, steps.length, 'one plant per stride of the weak leg');
  const shares = [];
  for (let i = 0; i + 1 < plants.length; i++) shares.push((plants[i].to - plants[i].from) / (plants[i + 1].from - plants[i].from));
  if (support) for (const x of shares) if (x < limits.stance[0] || x > limits.stance[1]) add('CANE_STANCE', plan.startFrame, x, limits.stance, 'time on the floor is outside the measured share');
  measured.stance = shares;
  return { ok: violations.length === 0, violations, measured, plants: plants.length };
}

// ── Controllers ──────────────────────────────────────────────────────────────

const stand = definePropController('poseCaneStand', planCaneStand), leaning = definePropController('poseStaffLean', planStaffLean), fetching = definePropController('poseStickFetch', planStickFetch);
const hooking = definePropController('poseHookCane', planHookCane), tucking = definePropController('poseTuckStick', planTuckStick), tapping = definePropController('poseStickTap', planStickTap);
const aiming = definePropController('poseStickPoint', planStickPoint), shifting = definePropController('poseShiftGrip', planShiftGrip), transfer = definePropController('poseCaneSitStand', planCaneSitStand);

export const poseCaneStand = stand.pose, applyCaneStand = stand.apply;
export const poseStaffLean = leaning.pose, applyStaffLean = leaning.apply;
export const poseStickFetch = fetching.pose, applyStickFetch = fetching.apply;
export const poseHookCane = hooking.pose, applyHookCane = hooking.apply;
export const poseTuckStick = tucking.pose, applyTuckStick = tucking.apply;
export const poseStickTap = tapping.pose, applyStickTap = tapping.apply;
export const poseStickPoint = aiming.pose, applyStickPoint = aiming.apply;
export const poseShiftGrip = shifting.pose, applyShiftGrip = shifting.apply;
export const poseCaneSitStand = transfer.pose, applyCaneSitStand = transfer.apply;

export const STICK_MOTION_CATALOG = Object.freeze({
  fitStickLength, holdStick, standingPlace, restingPlace, stickLegGap, auditStickWalk,
  planCaneStand, poseCaneStand, applyCaneStand, planStaffLean, poseStaffLean, applyStaffLean,
  planStickFetch, poseStickFetch, applyStickFetch, planHookCane, poseHookCane, applyHookCane,
  planTuckStick, poseTuckStick, applyTuckStick, planStickTap, poseStickTap, applyStickTap,
  planStickPoint, poseStickPoint, applyStickPoint, planShiftGrip, poseShiftGrip, applyShiftGrip,
  planCaneSitStand, poseCaneSitStand, applyCaneSitStand, planStickWalk, poseStickWalk, applyStickWalk,
});
