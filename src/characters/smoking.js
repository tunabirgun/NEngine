/**
 * NEngine Smoking Choreography
 *
 * Controllers for cigars, cigarettes and pipes, seated or standing, with either hand. Each one is
 * a pair in the engine's usual form, `pose*(figure, base, opts)` and `apply*(figure, base, opts)`,
 * with a normalised phase `u`; `plan*` returns the plan behind it, timed in seconds, and
 * `chainPlans` joins plans into a scene. The article is held at a common rest (armrest, knee, desk,
 * or in front of the body when standing), where every action starts and ends.
 *
 * Timing. A whole puff gesture takes 4.86 s (SD 1.47, Kirmizis et al. 2021) around a draw of about
 * 2.5 s for cigars (Rosenberry et al. 2018), 1.5 to 2.6 s for cigarettes (Robinson et al. 2020).
 * People then rest 17 to 33 s. No measured timing for pipes was found; those values are estimates
 * and marked so in `SMOKING_TIMING`. A cigar is lit with about five draws 1.3 s apart, a match is
 * struck in 0.3 s and flares for 0.5 s (timed on film).
 */

import * as T from '../core/three.js';
import { clamp, hash01, DEG } from '../core/math.js';
import { minJerk } from '../kinematics/springs.js';
import { anchorsOf } from '../library/anchors.js';
import { createBurnState, createLighterState, createMatchState, evalBurn, evalLighter, evalMatch, planBurn, ASH_LIMITS, MATCH_MODEL } from '../library/burning.js';
import { resolveHandShape } from './figures.js';
import { createFingerPress, createGripDrift, planHandTransition } from './hand_motion.js';
import { HAND_POSES } from './hand_poses.js';
import {
  MOUTH,
  baseKey,
  chainPlans,
  comfortSpin,
  createBodyFrames,
  createHold,
  createScore,
  definePropController,
  easiestKey as easiest,
  evalBodyFrames,
  mouthKey,
  mouthPlacement,
  pickUp,
  placeKey,
  reachFan,
  poseKey,
  rootSpace,
} from './prop_choreography.js';

const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const Q = () => new T.Quaternion();
const UP = V(0, 1, 0);

export const SMOKING_REFERENCES = Object.freeze({
  KIRMIZIS2021: 'Kirmizis, A., Kyritsis, K. & Delopoulos, A. (2021), Monitoring of smoking behavior in the wild using wrist-mounted inertial sensors',
  LOPEZMEYER2013: 'Lopez-Meyer, P. et al. (2013), Detection of hand-to-mouth gestures using a RF operated proximity sensor',
  ROBINSON2020: 'Robinson, R. J. et al. (2020), Cigarette topography from a one-week natural environment study',
  ROSENBERRY2018: 'Rosenberry, Z. R. et al. (2018), Large cigars: smoking topography and toxicant exposure',
  FILM1954: 'Timed on public-domain film, Tobacco and the Human Body (1954)',
});

/** Timing per kind of article, in seconds. `basis` names the source; `estimate` marks working values. */
export const SMOKING_TIMING = Object.freeze({
  cigar: Object.freeze({ draw: 2.5, hold: 0.7, exhale: 2, gap: Object.freeze([17, 60]), rest: 30, lightDraws: 5, lightDraw: 0.75, lightEvery: 1.3, breath: 1, basis: 'ROSENBERRY2018, KIRMIZIS2021, FILM1954', estimate: false }),
  cigarette: Object.freeze({ draw: 1.9, hold: 1, exhale: 1.8, gap: Object.freeze([17, 60]), rest: 27, lightDraws: 2, lightDraw: 0.8, lightEvery: 1.4, breath: 0.85, basis: 'ROBINSON2020, KIRMIZIS2021', estimate: false }),
  pipe: Object.freeze({ draw: 1.5, hold: 0.5, exhale: 1.5, gap: Object.freeze([15, 60]), rest: 24, lightDraws: 5, lightDraw: 0.8, lightEvery: 1.5, breath: 0.5, basis: 'no measured source', estimate: true }),
});

/** Limits checked by `auditSmokingCadence`. */
export const SMOKING_CADENCE = Object.freeze({ gestureMin: 3, gestureMax: 7.5, gapMin: 12, gapMax: 95, drawMin: 1, drawMax: 3.5, tapsPerMinute: 2 });

// ── The smoker at rest ───────────────────────────────────────────────────────

/** Current stage transform of an object, as the place it is taken from and put back to. */
export function placeOf(figure, obj) {
  const stage = figure.root.parent, position = V(), quaternion = Q();
  obj.updateWorldMatrix(true, false);
  obj.getWorldPosition(position);
  obj.getWorldQuaternion(quaternion);
  if (stage) { stage.worldToLocal(position); quaternion.premultiply(stage.getWorldQuaternion(Q()).invert()); }
  return Object.freeze({ position, quaternion });
}

const isSeated = (figure, base) => base.hips.dy < figure.dims.hipStand * 0.82;

// Rest of the smoking hand: grip point, finger and palm directions, with +X outward.
function restSpec(figure, base, hand, rest, { chair, deskY }) {
  const s = figure.dims.scale, sp = rootSpace(base, hand), hip = base.hips.dy;
  if (rest === 'armrest') {
    const frames = anchorsOf(chair)?.rest?.filter((f) => f.kind === 'elbow' || f.kind === 'forearm');
    if (!frames?.length) throw new RangeError('smoking: rest "armrest" needs a chair with armrest frames');
    const stage = figure.root.parent, here = V(base.root.x, 0, base.root.z);
    let best = null, side = -Infinity;
    const outward = V(...sp.dir(1, 0, 0));
    for (const f of frames) {
      const p = V(...f.origin).addScaledVector(V(...f.z), f.depth / 2).applyMatrix4(f.node.matrixWorld);
      if (stage) stage.worldToLocal(p);
      const k = p.clone().sub(here).dot(outward);
      if (k > side) { side = k; best = p; }
    }
    // The heel of the hand lies on the end of the arm; the fingers reach past it.
    const p = best.addScaledVector(V(...sp.dir(-0.012, 0, 0.048)), 1);
    p.y += 0.055 * s;
    return { point: p, fingers: sp.dir(-0.34, -0.1, 0.93), palm: sp.dir(-0.55, -0.83, -0.1) };
  }
  if (rest === 'desk') return { point: sp.point(0.13 * s, (deskY ?? hip + 0.24 * s) + 0.062 * s, 0.4 * s), fingers: sp.dir(-0.6, 0.12, 0.79), palm: sp.dir(-0.72, -0.68, -0.1) };
  if (rest === 'knee') return { point: sp.point(0.135 * s, hip + 0.112 * s, 0.445 * s), fingers: sp.dir(-0.3, -0.28, 0.91), palm: sp.dir(-0.42, -0.88, -0.2) };
  if (rest === 'waist') return { point: sp.point(0.15 * s, hip + 0.18 * s, 0.3 * s), fingers: sp.dir(-0.29, -0.1, 0.95), palm: sp.dir(-0.86, -0.46, -0.21) };
  if (rest === 'side') return { point: sp.point(0.235 * s, hip - 0.205 * s, 0.075 * s), fingers: sp.dir(-0.03, -0.98, 0.2), palm: sp.dir(-0.93, 0.02, -0.36) };
  throw new RangeError(`smoking: unknown rest "${rest}" (expected armrest, desk, knee, waist or side)`);
}

const score0 = (figure, base) => evalBodyFrames(figure, base, createBodyFrames());
const turned = (hold, spin) => Q().setFromAxisAngle(V(...hold.frame.y), spin);

/**
 * Smoker's set-up: how the article sits in the hand, at the lips and at rest. Planners build one
 * on their own; pass it as `smoker` to share it.
 *
 *   article   object from `createCigar`, `createCigarette`, `createCigaretteHolder` or `createPipe`
 *   hand      0 right, 1 left
 *   rest      'armrest' (needs `chair`), 'knee', 'desk' (`deskY` is the top), 'waist' or 'side'
 *   pitch     how far the lit end drops at the lips, radians (negative tilts it up)
 */
export function createSmoker(figure, base, { article, hand = 0, rest = null, chair = null, deskY = null, pitch = null } = {}) {
  const info = article?.userData?.info;
  if (!info || !['cigar', 'cigarette', 'pipe'].includes(info.kind)) throw new RangeError('createSmoker: expected a cigar, cigarette or pipe');
  if (hand !== 0 && hand !== 1) throw new RangeError('createSmoker: hand must be 0 or 1');
  const s = figure.dims.scale, pipe = info.kind === 'pipe', out = hand ? 1 : -1, seated = isSeated(figure, base);
  const where = rest ?? (seated ? (chair ? 'armrest' : 'knee') : 'waist');
  const hold = createHold(figure, hand, article, 0, {});
  const place = mouthPlacement(figure, article, {
    // Tilted up a little, the article leaves room for a relaxed forearm below it.
    pitch: pitch ?? (info.length > 0.4 ? 0.42 : pipe ? 0.04 : -0.1), yaw: out * (pipe ? 0.12 : 0.16), side: out * (pipe ? 0.012 : 0.008),
  });
  let lips;
  if (pipe && !info.stemOnly) lips = easiest(figure, base, hand, [mouthKey(hold, place)]);
  else {
    // A rod or slim stem is round, so the hand may turn about it until the wrist and elbow hang easily.
    const spins = (info.stemOnly ? [-1.05, -0.7, -0.35, 0, 0.35, 0.7] : [-0.35, -0.17, 0, 0.17]).map((a) => a * (hand ? -1 : 1));
    const found = comfortSpin(figure, base, hand, (a) => { hold.setSpin(a); return [mouthKey(hold, place)]; }, { spins });
    hold.setSpin(found.spin);
    lips = Object.freeze({ ...mouthKey(hold, place), swivel: found.swivel });
  }
  const spec = restSpec(figure, base, hand, where, { chair, deskY });
  let home;
  if (!pipe) home = easiest(figure, base, hand, [poseKey(spec.point, spec.fingers, spec.palm, { shape: hold.shape })]);
  else {
    // The bowl stays upright; only its heading and a slight lean are free.
    const keys = [], away = [], tilts = info.stemOnly ? [0.15, 0.35] : [0, 0.18], lift = V(...hold.at), face = score0(figure, base).head;
    for (let i = 0; i < 24; i++) for (const tilt of tilts) {
      const q = Q().setFromEuler(new T.Euler(0, base.root.yaw + (i * Math.PI) / 12, -tilt, 'YXZ'));
      const p = spec.point.clone().sub(lift.clone().applyQuaternion(q));
      p.y += 0.02 * s;
      keys.push(placeKey(hold, p, q));
      // At rest the stem points back toward the smoker.
      const stem = V(-1, 0, 0).applyQuaternion(q).setY(0).normalize(), back = V(face.x - spec.point.x, 0, face.z - spec.point.z).normalize();
      away.push(0.55 * (1 - stem.dot(back)));
    }
    home = easiest(figure, base, hand, keys, { prefer: (i) => away[i] });
  }
  return Object.freeze({ figure, base, article, kind: info.kind, info, hand, other: 1 - hand, hold, place, lips, home, rest: where, seated, space: rootSpace(base, hand), timing: SMOKING_TIMING[info.kind], scale: s });
}

const smokerOf = (figure, base, o) => o.smoker ?? createSmoker(figure, base, o);
const startAt = (m, atRest = true) => { const from = [null, null]; if (atRest) from[m.hand] = m.home; return from; };

// ── Puff ─────────────────────────────────────────────────────────────────────

/**
 * One puff: the article rises to the lips, the smoker draws, lowers it, pauses, and breathes out
 * with the head tipped back a little. The gesture alone takes about 5 s.
 */
export function planPuff(figure, base, opts = {}) {
  const m = smokerOf(figure, base, opts), K = m.timing, draw = opts.draw ?? K.draw, h = m.hand, s = m.scale;
  const score = createScore(figure, base, { from: startAt(m) });
  score.prop(m.article, 0, { hold: m.hold });
  const raise = Math.max(1.05, score.paceTo(h, m.lips));
  score.move(h, m.lips, { duration: raise, ahead: 0.045, lift: -0.01, out: 0.02 });
  const t1 = score.time(h) + 0.12;
  score.mark('draw', t1, draw);
  score.wait(h, 0.12 + draw + 0.14);
  const t2 = score.time(h);
  score.move(h, m.home, { duration: Math.max(1.15, score.paceTo(h, m.home)), ahead: 0.05, lift: 0.005, out: 0.02 });
  const out = t2 + K.hold, end = out + K.exhale;
  score.mark('exhale', out, K.exhale, { strength: K.breath * clamp(draw / K.draw, 0.5, 1.2) });
  const away = (h ? 1 : -1) * -0.1;
  score.body('head.pitch', 0.06, 0.15, raise);
  score.body('head.pitch', 0.02, t2 - 0.05, t2 + 0.55);
  score.body('head.pitch', -0.13, Math.max(t2 + 0.55, out - 0.35), out + 0.5);
  score.body('head.pitch', 0, end - 0.25, end + 0.75);
  score.body('head.yaw', away, out - 0.4, out + 0.45);
  score.body('head.yaw', 0, end - 0.2, end + 0.75);
  // The chest fills with the draw and sinks with the breath.
  score.body('chestLift', 0.006, t1, t1 + draw);
  score.body('chestLift', -0.001, out, end);
  score.body('chestLift', 0, end, end + 0.8);
  score.body('spine.pitch', -0.02, out - 0.3, out + 0.7);
  score.body('spine.pitch', 0, end - 0.2, end + 0.8);
  void s;
  return score.finish('posePuff', { duration: Math.max(score.time(h), end + 0.8), info: { smoker: m, gesture: [0, t2 + 1.15] } });
}

// ── Rest between puffs ───────────────────────────────────────────────────────

/**
 * Quiet hold between puffs. The grip breathes, the article rolls a little between the fingers now
 * and then, and the head drifts. `duration` defaults to the natural gap for the article.
 */
export function planSmokeRest(figure, base, opts = {}) {
  const m = smokerOf(figure, base, opts), duration = opts.duration ?? m.timing.rest, seed = opts.seed ?? 3, h = m.hand, s = m.scale;
  if (!(duration > 1)) throw new RangeError('planSmokeRest: duration must exceed 1 s');
  const score = createScore(figure, base, { from: startAt(m) });
  score.prop(m.article, 0, { hold: m.hold });
  const drift = createGripDrift(m.hold.shape, { amplitude: 1.1, period: 4.6, seed });
  const calm = { sample: (t, out) => { drift.sample(t, out); const w = minJerk(clamp(Math.min(t, duration - t) / 0.9)); for (let i = 0; i < 21; i++) out.joints[i] = m.hold.shape.joints[i] + (out.joints[i] - m.hold.shape.joints[i]) * w; return out; } };
  const rolls = Array.from({ length: Math.floor(duration / 7) }, (_, i) => ({ t: 3 + 7 * i + 2.5 * hash01(seed, i), a: (hash01(seed, 40 + i) - 0.5) * 0.34 }));
  const axis = V(0, 0, 1), turn = Q();
  score.wait(h, duration, {
    shape: calm,
    overlay(u, t, p, q) {
      // A slow roll of the wrist, out and back, every seven seconds or so.
      let a = 0;
      for (let i = 0; i < rolls.length; i++) { const v = (t - rolls[i].t) / 2.6; if (v > 0 && v < 1) a += rolls[i].a * Math.sin(Math.PI * minJerk(v)); }
      q.multiply(turn.setFromAxisAngle(axis, a));
      p.y += 0.006 * s * Math.abs(a);
    },
  });
  let t = 1.2, yaw = 0;
  for (let i = 0; t + 3.4 < duration; i++) {
    const to = (hash01(seed, 80 + i) - 0.5) * 0.36, dur = 0.55 + 0.9 * Math.abs(to - yaw), pitch = (hash01(seed, 120 + i) - 0.45) * 0.09;
    score.body('head.yaw', to, t, t + dur);
    score.body('head.pitch', pitch, t, t + dur);
    yaw = to;
    t += dur + 2.6 + 3.2 * hash01(seed, 160 + i);
  }
  if (yaw !== 0) { const at = Math.max(t - 2.4, duration - 1.1); score.body('head.yaw', 0, at, at + 0.9); score.body('head.pitch', 0, at, at + 0.9); }
  return score.finish('poseSmokeRest', { duration, info: { smoker: m } });
}

// ── Taking, resting and stubbing ─────────────────────────────────────────────

/** Resting place of a rod across a notch of an ashtray, lit end over the bowl. */
export function notchPlace(figure, article, tray, { notch = 0, burned = 0, slope = 0.16, reach = 0.036 } = {}) {
  const f = anchorsOf(tray)?.rest?.[notch], info = article.userData.info, stage = figure.root.parent;
  if (!f) throw new RangeError(`notchPlace: ${tray.name} has no notch ${notch}`);
  tray.updateWorldMatrix(true, true);
  const p = V(...f.origin).applyMatrix4(f.node.matrixWorld), z = V(...f.z).transformDirection(f.node.matrixWorld);
  if (stage) { stage.worldToLocal(p); z.applyQuaternion(stage.getWorldQuaternion(Q()).invert()); }
  const x = z.clone().negate().multiplyScalar(Math.cos(slope)).addScaledVector(UP, -Math.sin(slope)).normalize(), zz = V().crossVectors(x, UP).normalize(), y = V().crossVectors(zz, x);
  const quaternion = Q().setFromRotationMatrix(new T.Matrix4().makeBasis(x, y, zz));
  const at = info.length / 2 - burned - reach;
  return Object.freeze({ position: p.addScaledVector(y, info.radius).addScaledVector(x, -at), quaternion });
}

// Hold for picking a rod up from above with thumb and forefinger; the rod may lie either way round.
function pickHold(m, place) {
  if (m.kind === 'pipe') { const p = pickUp(m.figure, m.base, m.hand, m.hold, place, { steep: 0.1 }); return { hold: m.hold, key: p.key, turn: p.turn }; }
  let best = null;
  for (const rod of [1, -1]) {
    const hold = createHold(m.figure, m.hand, m.article, 0, { rod }), p = pickUp(m.figure, m.base, m.hand, hold, place);
    if (!best || p.key.strain < best.key.strain) best = { hold, key: p.key, turn: p.turn };
  }
  return best;
}

/**
 * Takes the article from where it lies (`from`, by default its present place: a box slot, a case,
 * the ashtray) and settles it into the smoking grip at rest.
 */
export function planTakeArticle(figure, base, opts = {}) {
  const m = smokerOf(figure, base, opts), h = m.hand, s = m.scale, place = opts.from ?? placeOf(figure, m.article);
  const pick = pickHold(m, place), score = createScore(figure, base);
  score.prop(m.article, 0, { rest: place });
  score.move(h, pick.key, { grasp: true, lift: 0.07 });
  const got = score.time(h);
  score.body('head.pitch', 0.2, Math.max(0, got - 1.2), got - 0.3);
  score.wait(h, 0.16);
  score.prop(m.article, got + 0.08, { hold: pick.hold, turn: pick.turn });
  const t = score.time(h), up = Object.freeze({ ...pick.key, pos: Object.freeze([pick.key.pos[0], pick.key.pos[1] + 0.075 * s, pick.key.pos[2]]) });
  score.move(h, up, { duration: 0.6 });
  const lifted = score.time(h), last = score.move(h, m.home, { lift: 0.05, duration: Math.max(1.25, score.paceTo(h, m.home)) });
  score.prop(m.article, lifted, { hold: m.hold, regrip: { from: pick.turn, duration: last - lifted } });
  score.body('head.pitch', 0, t + 0.3, t + 1.2);
  return score.finish('poseTakeArticle', { info: { smoker: m, place } });
}

/**
 * Lays the article in an ashtray notch (`direction: 'down'`) or picks it up again (`'up'`).
 * `tray` is the ashtray; `burned` the length already consumed.
 */
export function planRestArticle(figure, base, opts = {}) {
  const m = smokerOf(figure, base, opts), h = m.hand, s = m.scale;
  if (m.kind === 'pipe') throw new RangeError('planRestArticle: a pipe is not laid in an ashtray; use planTakeArticle and a stand');
  const place = opts.place ?? notchPlace(figure, m.article, opts.tray, opts);
  if ((opts.direction ?? 'down') === 'up') return Object.freeze({ ...planTakeArticle(figure, base, { ...opts, smoker: m, from: place }), name: 'poseRestArticle' });
  const pick = pickHold(m, place), score = createScore(figure, base, { from: startAt(m) });
  const over = Object.freeze({ ...pick.key, pos: Object.freeze([pick.key.pos[0], pick.key.pos[1] + 0.07 * s, pick.key.pos[2]]) });
  const reach = Math.max(1.25, score.paceTo(h, over));
  score.prop(m.article, 0, { hold: pick.hold, regrip: { from: m.hold.toProp, to: pick.turn, duration: reach } });
  score.prop(m.article, reach, { hold: pick.hold, turn: pick.turn });
  score.move(h, over, { duration: reach, lift: 0.04 });
  score.body('head.pitch', 0.2, 0.1, 0.9);
  score.move(h, pick.key, { duration: 0.65 });
  const down = score.time(h);
  score.wait(h, 0.14);
  score.prop(m.article, down + 0.07, { rest: place });
  score.move(h, baseKey(base, h), { lift: 0.06, release: true });
  score.body('head.pitch', 0, down + 0.4, down + 1.3);
  return score.finish('poseRestArticle', { info: { smoker: m, place } });
}

// Article over the tray with the lit end at `point` and the rod sloping down toward it.
function overTray(m, point, { slope = 0.42, burned = 0 } = {}) {
  const info = m.info, p0 = V(...m.home.pos), dir = V(point.x - p0.x, 0, point.z - p0.z);
  if (dir.lengthSq() < 1e-4) dir.set(...m.space.dir(0, 0, 1));
  dir.normalize();
  const keys = [];
  // Any roll about the rod will do; the heading may give a little too.
  for (const swing of [-0.5, -0.25, 0, 0.25, 0.5]) for (let i = 0; i < 18; i++) {
    const x = dir.clone().applyAxisAngle(UP, swing).multiplyScalar(Math.cos(slope)).addScaledVector(UP, -Math.sin(slope)), z = V().crossVectors(x, UP).normalize(), y = V().crossVectors(z, x);
    const q = Q().setFromRotationMatrix(new T.Matrix4().makeBasis(x, y, z)).multiply(Q().setFromAxisAngle(V(1, 0, 0), (i * Math.PI) / 9));
    keys.push(placeKey(m.hold, point.clone().addScaledVector(x, -(info.length / 2 - burned)), q));
  }
  return easiest(m.figure, m.base, m.hand, keys);
}
const trayPoint = (figure, tray, name) => placeOf(figure, tray.userData.anchors[name]).position;

/** Carries the ash over the tray and lets it fall with `taps` light touches of the forefinger. */
export function planAshTap(figure, base, opts = {}) {
  const m = smokerOf(figure, base, opts), h = m.hand, s = m.scale, taps = opts.taps ?? 2, every = 0.42;
  if (!opts.tray) throw new RangeError('planAshTap: tray is required');
  if (!(Number.isInteger(taps) && taps >= 1 && taps <= 3)) throw new RangeError('planAshTap: one to three taps');
  const centre = trayPoint(figure, opts.tray, 'crush'), point = V(centre.x, trayPoint(figure, opts.tray, 'tap').y + 0.02 + (opts.ash ?? 0.012), centre.z);
  const over = overTray(m, point, opts), score = createScore(figure, base, { from: startAt(m) });
  score.prop(m.article, 0, { hold: m.hold });
  score.move(h, over, { lift: 0.035 });
  const t0 = score.time(h) + 0.12;
  score.body('head.pitch', 0.17, 0.1, 0.9);
  const press = createFingerPress(m.hold.shape, 1, { travel: 0.0035, down: 0.42, hold: 0.1 }), dip = V(1, 0, 0), turn = Q();
  score.wait(h, 0.12 + taps * every + 0.2, {
    shape: { sample: (t, out) => { const v = (t - 0.12) / every; return press.sample(v > 0 && v < taps ? v % 1 : 0, out); } },
    overlay(u, t, p, q) {
      const v = (t - 0.12) / every;
      if (v <= 0 || v >= taps) return;
      const b = Math.sin(Math.PI * minJerk(v % 1)) ** 2;
      p.y -= 0.0035 * s * b;
      q.multiply(turn.setFromAxisAngle(dip, 0.075 * b));
    },
  });
  score.mark('tap', t0 + 0.48 * every, 0);
  score.move(h, m.home, { lift: 0.03 });
  score.body('head.pitch', 0, t0 + taps * every, t0 + taps * every + 0.9);
  return score.finish('poseAshTap', { info: { smoker: m, over: point } });
}

/** Presses the lit end out in the tray with a slow half turn, leaves the stub and withdraws. */
export function planStubOut(figure, base, opts = {}) {
  const m = smokerOf(figure, base, opts), h = m.hand, s = m.scale, burned = opts.burned ?? 0;
  if (!opts.tray) throw new RangeError('planStubOut: tray is required');
  const floor = trayPoint(figure, opts.tray, 'crush'), slope = 0.95, end = overTray(m, floor.clone().add(V(0, 0.002, 0)), { slope, burned });
  const above = Object.freeze({ ...end, pos: Object.freeze([end.pos[0], end.pos[1] + 0.06 * s, end.pos[2]]) });
  const score = createScore(figure, base, { from: startAt(m) }), turn = Q(), axis = V(...m.hold.frame.y).applyQuaternion(m.hold.toProp);
  score.prop(m.article, 0, { hold: m.hold });
  score.move(h, above, { lift: 0.03 });
  score.body('head.pitch', 0.22, 0.1, 0.9);
  score.move(h, end, { duration: 0.6 });
  const press = 1.5, t0 = score.time(h);
  score.mark('stub', t0, press);
  score.wait(h, press, { overlay(u, t, p, q) {
    const w = Math.sin(Math.PI * u) ** 2;
    q.multiply(turn.setFromAxisAngle(axis, 0.3 * Math.sin(2 * Math.PI * u) * w));
    p.y -= 0.004 * s * w;
  } });
  const q = Q().set(...end.quat).multiply(m.hold.toProp), stay = Object.freeze({ position: V(...end.pos).sub(m.hold.at.clone().applyQuaternion(q)), quaternion: q });
  // The stub topples from the hand into the bowl.
  const lie = Q().setFromUnitVectors(V(1, 0, 0).applyQuaternion(q), V(1, 0, 0).applyQuaternion(q).setY(-0.1).normalize()).multiply(q);
  const down = floor.clone().add(V(0, m.info.radius + 0.002, 0)).sub(V(m.info.length / 2 - burned, 0, 0).applyQuaternion(lie));
  score.prop(m.article, t0 + press + 0.1, { fall(t, p, r) { const w = clamp(t / 0.24) ** 2; p.lerpVectors(stay.position, down, w); r.slerpQuaternions(stay.quaternion, lie, w); } });
  score.move(h, baseKey(base, h), { lift: 0.07, release: true });
  score.body('head.pitch', 0, t0 + press, t0 + press + 0.9);
  return score.finish('poseStubOut', { info: { smoker: m } });
}

// ── Cutting ──────────────────────────────────────────────────────────────────

/** Cuts the cap off a cigar: the free hand fetches the cutter (`cutter`), closes it once and puts it back. */
export function planCutCigar(figure, base, opts = {}) {
  const m = smokerOf(figure, base, opts), h = m.hand, o = m.other, s = m.scale, cutter = opts.cutter;
  if (m.kind !== 'cigar') throw new RangeError('planCutCigar: only a cigar is cut');
  if (!cutter) throw new RangeError('planCutCigar: cutter is required');
  const from = opts.cutterFrom ?? placeOf(figure, cutter), info = cutter.userData.info, sp = m.space, chest = base.hips.dy + 0.27 * s;
  // Cigar level in front of the chest, cap toward the other hand.
  const meet = sp.point(0.0, chest, 0.33 * s), mouth = m.article.userData.anchors.mouth.position;
  let grip = null;
  for (const rod of [1, -1]) {
    const hold = createHold(figure, h, m.article, 0, { rod }), keys = [];
    for (const head of [-0.35, 0, 0.35]) for (let i = 0; i < 18; i++) {
      const x = V(...sp.dir(Math.cos(head), 0.12, Math.sin(head))).normalize(), z = V().crossVectors(x, UP).normalize(), y = V().crossVectors(z, x);
      const q = Q().setFromRotationMatrix(new T.Matrix4().makeBasis(x, y, z)).multiply(turned(hold, (i * Math.PI) / 9));
      keys.push({ ...placeKey(hold, meet.clone().sub(V(mouth.x, 0, 0).applyQuaternion(q)), q), rot: q });
    }
    const found = comfortSpin(figure, base, h, (i) => [keys[i]], { spins: keys.map((_, i) => i) });
    if (!grip || found.cost < grip.cost) grip = { cost: found.cost, hold, key: Object.freeze({ ...keys[found.spin], swivel: found.swivel }), quat: keys[found.spin].rot };
  }
  const open = createHold(figure, o, cutter, 0, { radius: info.openRadius }), shut = createHold(figure, o, cutter, 0, { radius: info.closedRadius });
  const score = createScore(figure, base, { from: startAt(m) });
  const tool = score.fetch(o, open, from);
  const pickQ = Q().set(...tool.key.quat);
  const cigarAxis = V(1, 0, 0).applyQuaternion(grip.quat), faces = [];
  for (const flip of [1, -1]) for (let i = 0; i < 24; i++) {
    const y = cigarAxis.clone().multiplyScalar(flip), x = V().crossVectors(UP, y).normalize().applyAxisAngle(y, (i * Math.PI) / 12), z = V().crossVectors(x, y);
    const q = Q().setFromRotationMatrix(new T.Matrix4().makeBasis(x, y, z));
    faces.push(placeKey(open, meet.clone().sub(V(0, 0.0026, 0).applyQuaternion(q)), q));
  }
  // Prefer the face nearest the picked-up hand orientation so the forearm never flips over on the way.
  const at = easiest(figure, base, o, faces, { prefer: (i) => 0.45 * Q().set(...faces[i].quat).angleTo(pickQ) ** 2 });
  // Slide on from beyond the cap.
  const before = Object.freeze({ ...at, pos: Object.freeze(V(...at.pos).addScaledVector(cigarAxis, -0.05).toArray()) });
  const bring = Math.max(1.3, score.paceTo(h, grip.key));
  score.prop(m.article, 0, { hold: grip.hold, regrip: { from: m.hold.toProp, duration: bring } });
  score.move(o, before, { lift: 0.04, duration: Math.max(1.35, score.paceTo(o, before, { spinRate: 130 })) });
  score.move(h, grip.key, { at: Math.max(0, score.time(o) - bring - 0.2), duration: bring, lift: 0.03 });
  const meetAt = Math.max(score.time(o), score.time(h));
  score.body('head.pitch', 0.26, 0.2, 1.1);
  score.move(o, at, { at: meetAt, duration: 0.7 });
  score.wait(o, 0.45);
  const cut = score.time(o), squeeze = planHandTransition(open.shape, shut.shape, { duration: 0.34 }), let_ = planHandTransition(shut.shape, open.shape, { duration: 0.4 });
  const travel = info.travel, dur = squeeze.duration, blade = (t) => { const v = t - cut; return v <= 0 ? 0 : v < dur ? minJerk(v / dur) : v < dur + 0.2 ? 1 : 1 - minJerk(clamp((v - dur - 0.2) / let_.duration)); };
  const slide = V(1, 0, 0).applyQuaternion(Q().set(...at.quat).multiply(open.toProp));
  score.mark('cut', cut + dur * 0.7, 0);
  // The grip point moves with the blade; the hand gives way so the eye stays on the cigar.
  score.wait(o, dur + 0.2 + let_.duration, {
    shape: { sample: (t, out) => (t < dur + 0.2 ? squeeze.sample(t, out) : let_.sample(t - dur - 0.2, out)) },
    overlay(u, t, p) { p.addScaledVector(slide, (-travel / 2) * blade(cut + t)); },
  });
  score.move(o, before, { duration: 0.6 });
  const done = score.time(o);
  score.wait(h, Math.max(0, done - score.time(h)));
  const back = Math.max(1.25, score.paceTo(h, m.home));
  score.prop(m.article, done, { hold: m.hold, regrip: { from: grip.hold.toProp, duration: back } });
  score.move(h, m.home, { duration: back, lift: 0.03 });
  score.putBack(o, tool);
  score.body('head.pitch', 0, done, done + 1);
  score.drive(cutter, (t) => cutter.userData.api.setBlade(blade(t)));
  score.drive(m.article, (t) => m.article.userData.api.setCut(t >= cut + dur * 0.7));
  return score.finish('poseCutCigar', { info: { smoker: m } });
}

// ── Lighting ─────────────────────────────────────────────────────────────────

// Head-frame point the flame has to reach: the foot of a rod, or just over the rim of a bowl.
function firePoint(m) {
  const at = m.kind === 'pipe' ? V() : V(m.info.length / 2, 0, 0);
  if (m.kind === 'pipe') { const rim = m.article.userData.anchors.rim; rim.updateMatrix(); let o = rim; while (o !== m.article) { o.updateMatrix(); at.applyMatrix4(o.matrix); o = o.parent; } }
  return at.applyQuaternion(m.place.quaternion).add(m.place.position);
}

// Keys in the head frame for a fire-lighter whose flame base sits at `spot`.
function fireKeys(m, hold, flameAt, spot, tilts, hand) {
  const out = hand ? 1 : -1, keys = [];
  for (const [heading, lift] of tilts) for (let i = 0; i < 18; i++) {
    const x = V(-out * Math.sin(heading), lift, -Math.cos(heading)).normalize(), z = V().crossVectors(x, UP).normalize(), y = V().crossVectors(z, x);
    const q = Q().setFromRotationMatrix(new T.Matrix4().makeBasis(x, y, z)).multiply(turned(hold, (i * Math.PI) / 9));
    const p = spot.clone().sub(flameAt.clone().applyQuaternion(q));
    const k = placeKey(hold, p, q);
    keys.push(Object.freeze({ ...k, ref: 'head' }));
  }
  return keys;
}

function drawLights(score, m, t0, count, every, each) {
  for (let i = 0; i < count; i++) score.mark('draw', t0 + 0.35 + i * every, each, { lighting: true });
}

/**
 * Lights the article with a match. It goes between the lips, both hands take matchbox (`box`) and
 * match (`match`), the match is struck, shielded and held under the foot for the lighting draws
 * (circling over the bowl of a pipe), then shaken out and dropped in the `tray`, if there is one.
 */
export function planLightMatch(figure, base, opts = {}) {
  const m = smokerOf(figure, base, opts), h = m.hand, o = m.other, s = m.scale, { box, match, tray } = opts, K = m.timing, pipe = m.kind === 'pipe';
  if (!box || !match) throw new RangeError('planLightMatch: box and match are required');
  const boxAt = opts.boxFrom ?? placeOf(figure, box), sp = m.space, L = match.userData.info.length, score = createScore(figure, base, { from: startAt(m) });
  const lean = 0.07, chest = base.hips.dy + 0.285 * s;
  score.prop(m.article, 0, { hold: m.hold });
  score.prop(match, 0, { hidden: true });

  // Article to the lips, where it stays.
  score.move(h, m.lips, { duration: Math.max(1.05, score.paceTo(h, m.lips)), ahead: 0.045 });
  score.wait(h, 0.18);
  score.prop(m.article, score.time(h) - 0.06, { head: m.place });
  score.body('head.pitch', lean, 0.2, 1.2);

  // The free hand brings the box to the chest.
  const boxHold = createHold(figure, o, box, 0, { grasp: 'chuck' }), strikeAt = sp.point(-0.035 * s, chest, 0.335 * s), oOut = o ? 1 : -1;
  const boxKeys = [];
  for (let i = 0; i < 12; i++) for (const yaw of [0.2, 0.55, 0.9]) {
    const x = V(-oOut * Math.cos(yaw), 0.05, Math.sin(yaw)).applyAxisAngle(UP, base.root.yaw).normalize(), y0 = V().crossVectors(V().crossVectors(x, UP), x).normalize();
    const y = y0.applyAxisAngle(x, (i * Math.PI) / 6), z = V().crossVectors(x, y);
    boxKeys.push(placeKey(boxHold, strikeAt.clone().sub(V(0, 0.0075, 0).applyQuaternion(Q().setFromRotationMatrix(new T.Matrix4().makeBasis(x, y, z)))), Q().setFromRotationMatrix(new T.Matrix4().makeBasis(x, y, z))));
  }
  const boxQ = (k) => Q().set(...k.quat).multiply(boxHold.toProp), forward = V(...sp.dir(0, 0.55, 0.83));
  // One striking strip has to face up and away from the smoker.
  const facing = (i) => { const n = Math.abs(V(0, 0, 1).applyQuaternion(boxQ(boxKeys[i])).dot(forward)); return n < 0.55 ? 30 : 2 * (1 - n); };
  const boxKey = easiest(figure, base, o, boxKeys, { prefer: facing });
  const boxPick = score.fetch(o, boxHold, boxAt, { at: 0.15 });
  score.move(o, boxKey, { lift: 0.04, duration: Math.max(1.1, score.paceTo(o, boxKey)) });

  // Match: out of the tray, onto the strip, across it.
  const q0 = boxQ(boxKey), bx = V(1, 0, 0).applyQuaternion(q0), face = V(0, 0, 1).applyQuaternion(q0), n = face.multiplyScalar(face.dot(forward) >= 0 ? 1 : -1), centre = strikeAt;
  const stick = createHold(figure, h, match, 0, {}), headAt = V(L / 2, 0, 0);
  const stickKeys = (dir, tip) => Array.from({ length: 18 }, (_, i) => {
    const x = dir.clone().normalize(), z = V().crossVectors(x, UP).normalize(), y = V().crossVectors(z, x), q = Q().setFromRotationMatrix(new T.Matrix4().makeBasis(x, y, z)).multiply(turned(stick, (i * Math.PI) / 9));
    return placeKey(stick, tip.clone().sub(headAt.clone().applyQuaternion(q)), q);
  });
  const strip = n.clone().multiplyScalar(0.0175 + 0.0016).add(centre), towardHand = V(...sp.dir(1, 0, 0));
  const along = bx.clone().multiplyScalar(bx.dot(towardHand) >= 0 ? 1 : -1);
  const lay = n.clone().multiplyScalar(-0.62).addScaledVector(along, -0.75);
  const start = easiest(figure, base, h, stickKeys(lay, strip.clone().addScaledVector(along, -0.02)));
  const shift = (k, v) => Object.freeze({ ...k, pos: Object.freeze([k.pos[0] + v.x, k.pos[1] + v.y, k.pos[2] + v.z]) });
  const stop = shift(start, along.clone().multiplyScalar(0.043)), pick = shift(start, along.clone().multiplyScalar(0.042).addScaledVector(n, 0.004));
  score.move(h, pick, { grasp: true, at: Math.max(score.time(h), score.time(o) - 0.75), out: 0.03 });
  const taken = Math.max(score.time(h), score.time(o));
  score.wait(h, taken - score.time(h) + 0.25);
  const slideOpen = taken - 0.35;
  score.prop(match, taken + 0.12, { hold: stick });
  score.move(h, shift(pick, along.clone().multiplyScalar(0.035).addScaledVector(n, 0.018)), { duration: 0.55 });
  score.move(h, shift(start, n.clone().multiplyScalar(0.012)), { duration: 0.6 });
  score.move(h, start, { duration: 0.3 });
  score.wait(h, 0.12);
  const struck = score.time(h);
  score.mark('strike', struck, MATCH_MODEL.strike);
  score.move(h, stop, { duration: MATCH_MODEL.strike });
  score.move(h, shift(stop, along.clone().multiplyScalar(0.05).addScaledVector(n, 0.03)), { duration: 0.6 });

  // Flame under the foot. It eats its way back along the stick, and the hand follows.
  const spot = firePoint(m), base_ = spot.clone().add(V(0, pipe ? 0.004 : -0.0195, pipe ? 0 : 0.001)), charred = { burned: 0 };
  const fire = easiest(figure, base, h, fireKeys(m, stick, headAt, base_, pipe ? [[1.15, -0.62], [0.7, -0.62], [1.4, -0.5]] : [[1.2, 0.18], [0.75, 0.22], [1.5, 0.1]], h));
  const gather = Math.max(1.1, score.paceTo(h, fire));
  score.move(h, fire, { duration: gather, ahead: 0.05 });
  const lit = score.time(h), count = opts.draws ?? K.lightDraws, span = 0.35 + count * K.lightEvery + 0.35, state = createMatchState(), axisM = V(1, 0, 0), turn = Q(), circle = pipe ? 0.0065 : 0.0035;
  score.mark('light', lit - 0.05, span);
  drawLights(score, m, lit, count, K.lightEvery, K.lightDraw);
  const feed = (t, p, q, w) => {
    evalMatch({ struck }, t, state);
    charred.burned = Math.max(0, state.burned - 0.004);
    p.addScaledVector(axisM.set(1, 0, 0).applyQuaternion(turn.copy(q).multiply(stick.toProp)), charred.burned * w);
  };
  score.wait(h, span, { overlay(u, t, p, q) {
    const w = minJerk(clamp(Math.min(t, span - t) / 0.4)), a = (2 * Math.PI * t) / 1.9;
    p.x += circle * w * Math.cos(a); p.z += circle * w * Math.sin(a);
    feed(lit + t, p, q, minJerk(clamp(t / 0.5)));
  } });
  const spent = V(...fire.pos), spentQ = Q().set(...fire.quat);
  feed(lit + span, spent, spentQ, 1);
  score.rebase(h, Object.freeze({ ...fire, pos: Object.freeze(spent.toArray()) }));

  // The other hand, box and all, curves round the flame.
  const cupQ = score.frames.headQ, spotStage = base_.clone().applyQuaternion(cupQ).add(score.frames.head), cupPoint = spotStage.clone().add(V(...rootSpace(base, o).dir(0.062, -0.022, 0.035)).multiplyScalar(s));
  const cupShape = resolveHandShape(boxHold.shape), cup = easiest(figure, base, o, [[-0.2, 0.75, 0.3], [-0.35, 0.8, 0], [0, 0.9, 0.2]].map((f) => poseKey(cupPoint, rootSpace(base, o).dir(...f), rootSpace(base, o).dir(-0.95, 0.05, -0.3), { shape: cupShape })));
  score.move(o, cup, { at: Math.max(score.time(o), struck + 0.75), ahead: 0.04 });
  score.wait(o, Math.max(0, lit + span - 0.2 - score.time(o)));
  score.body('head.pitch', lean + 0.05, lit - 0.9, lit);

  // Shaken out with the wrist, dropped, and back to the article.
  const away = lit + span, clear = poseKey(sp.point(0.23 * s, chest + 0.03 * s, 0.36 * s), sp.dir(-0.35, 0.1, 0.93), sp.dir(-0.7, -0.7, 0), { shape: stick.shape }), clearKey = easiest(figure, base, h, [clear]);
  const release = score.move(h, clearKey, { ahead: 0.03, duration: Math.max(0.75, score.paceTo(h, clearKey)) }), shake = 0.85, out = release + 0.42, wag = V(1, 0, 0);
  score.wait(h, shake, { overlay(u, t, p, q) { q.multiply(turn.setFromAxisAngle(wag, 0.24 * Math.sin(2 * Math.PI * 3.6 * t) * Math.sin(Math.PI * u) ** 2)); } });
  score.mark('out', out, 0);
  if (tray) {
    const rim = trayPoint(figure, tray, 'crush'), high = rim.clone().add(V(0, 0.085, 0)), drop = easiest(figure, base, h, stickKeys(V(...sp.dir(-0.35, -0.75, 0.55)), high));
    score.move(h, drop, { lift: 0.03 });
    score.wait(h, 0.12);
    const t1 = score.time(h), q = Q().set(...drop.quat).multiply(stick.toProp), p1 = V(...drop.pos).sub(stick.at.clone().applyQuaternion(q)), flat = Q().setFromEuler(new T.Euler(0, 0.7, 0)), p2 = rim.clone().add(V(0.004, 0.003, 0.002)), T1 = Math.sqrt((2 * Math.max(0.01, p1.y - p2.y)) / 9.81);
    score.prop(match, t1, { fall(t, p, r) { const v = clamp(t / T1); p.lerpVectors(p1, p2, v); p.y = p1.y + (p2.y - p1.y) * v * v; r.slerpQuaternions(q, flat, v); } });
    score.mark('discard', t1, T1);
  } else score.prop(match, score.time(h) + 0.05, { hidden: true });

  // Box goes back while the hand returns for the article.
  score.putBack(o, boxPick, { at: away });
  score.move(h, m.lips, { grasp: true, ahead: 0.07 });
  score.wait(h, 0.2);
  const back = score.time(h);
  score.prop(m.article, back - 0.08, { hold: m.hold });
  score.move(h, m.home, { duration: Math.max(1.15, score.paceTo(h, m.home)), ahead: 0.05 });
  score.body('head.pitch', -0.1, back + 0.1, back + 0.9);
  score.mark('exhale', back + 0.45, K.exhale * 0.9, { strength: K.breath });
  score.body('head.pitch', 0, back + 0.45 + K.exhale * 0.9, back + 1.45 + K.exhale * 0.9);

  const glow = createMatchState(), qs = Q();
  score.drive(match, (t) => {
    match.userData.api.setMatch(evalMatch({ struck, out }, t, glow));
    match.userData.api.setUpright(figure.stageQuat(match, qs));
  });
  score.drive(box, (t) => box.userData.api.setOpen(minJerk(clamp((t - slideOpen) / 0.35)) * 0.75 * (1 - minJerk(clamp((t - taken - 0.6) / 0.35)))));
  return score.finish('poseLightMatch', { duration: Math.max(score.time(h), score.time(o), back + 1.5 + K.exhale * 0.9), info: { smoker: m, struck, out, lit: [lit, span] } });
}

/** Lights the article with a flint lighter in the other hand while the smoking hand holds it to the lips. */
export function planLightLighter(figure, base, opts = {}) {
  const m = smokerOf(figure, base, opts), h = m.hand, o = m.other, s = m.scale, lighter = opts.lighter, K = m.timing, pipe = m.kind === 'pipe';
  if (!lighter) throw new RangeError('planLightLighter: lighter is required');
  const from = opts.lighterFrom ?? placeOf(figure, lighter), info = lighter.userData.info, score = createScore(figure, base, { from: startAt(m) });
  const slab = info.depth < 0.03, up = [2, 30, 6, 10], hold = createHold(figure, o, lighter, 0, slab ? { slab: [info.split, info.width, info.depth], thumb: up } : {});
  score.prop(m.article, 0, { hold: m.hold });
  const jet = lighter.userData.anchors.flame.parent.position, flameAt = V(jet.x, jet.y, jet.z), spot = firePoint(m).add(V(0, pipe ? 0.012 : -0.02, pipe ? 0 : 0.001));
  // The case leans as far as the wrist asks for, up to about 50 degrees; the flame still rises.
  const keys = [], leans = [];
  for (let i = 0; i < 16; i++) for (const tip of pipe ? [0.6, 0.9, 1.2] : [0.3, 0.6, 0.9]) for (const way of [0, 1, 2, 3]) {
    const q = Q().setFromAxisAngle(UP, (i * Math.PI) / 8).premultiply(Q().setFromAxisAngle(V(Math.cos((way * Math.PI) / 2), 0, Math.sin((way * Math.PI) / 2)), tip));
    keys.push(Object.freeze({ ...placeKey(hold, spot.clone().sub(flameAt.clone().applyQuaternion(q)), q), ref: 'head' }));
    leans.push(0.3 * tip);
  }
  const fire = easiest(figure, base, o, keys, { prefer: (i) => leans[i] });
  const tool = score.fetch(o, hold, from);
  const go = score.time(o);
  score.move(o, fire, { duration: Math.max(1.2, score.paceTo(o, fire)), ahead: 0.05 });
  const there = score.time(o), raise = Math.max(1.05, score.paceTo(h, m.lips));
  score.move(h, m.lips, { at: Math.max(0, there - raise - 0.1), duration: raise, ahead: 0.045 });
  const open = Math.max(there, score.time(h)) + 0.12, flick = open + 0.45, lit = flick + 0.4, count = opts.draws ?? K.lightDraws, span = 0.35 + count * K.lightEvery + 0.3, close = lit + span;
  const thumb = createFingerPress(hold.shape, 0, { travel: 0.006, down: 0.4, hold: 0.2 }), press = (t, at, d) => clamp((t - at) / d);
  score.wait(o, close + 0.45 - there, { shape: { sample: (t, out) => {
    const x = there + t, a = press(x, open - 0.05, 0.4), b = press(x, flick - 0.1, 0.42), c = press(x, close - 0.05, 0.42);
    return thumb.sample(c > 0 ? c : b > 0 ? b : a, out);
  } } });
  score.wait(h, close + 0.1 - score.time(h));
  score.mark('light', lit - 0.1, span);
  drawLights(score, m, lit, count, K.lightEvery, K.lightDraw);
  score.body('head.pitch', 0.1, go, there);
  score.putBack(o, tool);
  const t2 = score.time(h);
  score.move(h, m.home, { duration: Math.max(1.15, score.paceTo(h, m.home)), ahead: 0.05 });
  score.body('head.pitch', -0.1, t2 + 0.1, t2 + 0.9);
  score.mark('exhale', t2 + 0.5, K.exhale * 0.9, { strength: K.breath });
  score.body('head.pitch', 0, t2 + 0.5 + K.exhale * 0.9, t2 + 1.5 + K.exhale * 0.9);
  const state = createLighterState(), qs = Q();
  score.drive(lighter, (t) => {
    lighter.userData.api.setLighter(evalLighter({ open, flick, close }, t, state));
    lighter.userData.api.setUpright(figure.stageQuat(lighter, qs));
  });
  void s;
  return score.finish('poseLightLighter', { duration: Math.max(score.time(o), t2 + 1.5 + K.exhale * 0.9), info: { smoker: m, lit: [lit, span] } });
}

// ── Pipe work ────────────────────────────────────────────────────────────────

const needPipe = (m, name) => { if (m.kind !== 'pipe') throw new RangeError(`${name}: a pipe is required`); };
const rimOf = (m, key) => {
  const at = V(), rim = m.article.userData.anchors.rim;
  for (let o = rim; o !== m.article; o = o.parent) { o.updateMatrix(); at.applyMatrix4(o.matrix); }
  const q = Q().set(...key.quat).multiply(m.hold.toProp);
  return { rim: at.applyQuaternion(q).add(V(...key.pos)).sub(m.hold.at.clone().applyQuaternion(q)), up: V(0, 1, 0).applyQuaternion(q) };
};

/**
 * Fills the bowl in `pinches` from an open pouch (`pouch`), pressing each in, then firms it with the
 * `tamper`. Real filling takes half a minute or more; the default is about that.
 */
export function planPipeFill(figure, base, opts = {}) {
  const m = smokerOf(figure, base, opts), h = m.hand, o = m.other, s = m.scale, { pouch, tamper } = opts, pinches = opts.pinches ?? 3;
  needPipe(m, 'planPipeFill');
  if (!pouch) throw new RangeError('planPipeFill: pouch is required');
  const score = createScore(figure, base, { from: startAt(m) }), sp = m.space;
  // The bowl comes to the middle, where both hands meet and the eyes can follow.
  const mid = [], low = base.hips.dy + 0.2 * s;
  for (let i = 0; i < 24; i++) {
    const q = Q().setFromEuler(new T.Euler(0, base.root.yaw + (i * Math.PI) / 12, 0, 'YXZ'));
    mid.push(placeKey(m.hold, sp.point(0.045 * s, low, 0.34 * s).sub(m.hold.at.clone().applyQuaternion(q)), q));
  }
  const work = easiest(figure, base, h, mid), { rim } = rimOf(m, work), leaf = trayPoint(figure, pouch, 'leaf');
  score.prop(m.article, 0, { hold: m.hold });
  score.move(h, work, { lift: 0.03 });
  score.body('head.pitch', 0.3, 0.2, 1.2);
  score.body('spine.pitch', 0.05, 0.2, 1.3);
  const grab = HAND_POSES.pinch, tip = (p) => { const fan = reachFan(base, o, p, grab); return easiest(figure, base, o, fan.map((f) => f.key), { prefer: (i) => 0.5 * (1 - Math.sin(fan[i].fall)) }); };
  const atLeaf = tip(leaf.clone()), atRim = tip(rim.clone().add(V(0, 0.004, 0))), above = Object.freeze({ ...atRim, pos: Object.freeze([atRim.pos[0], atRim.pos[1] + 0.045 * s, atRim.pos[2]]) });
  const fills = [];
  for (let i = 0; i < pinches; i++) {
    score.move(o, atLeaf, { grasp: true, lift: 0.05, duration: Math.max(1, score.paceTo(o, atLeaf)) });
    score.wait(o, 0.35);
    score.move(o, above, { lift: 0.04, duration: Math.max(1.05, score.paceTo(o, above)) });
    score.move(o, atRim, { duration: 0.4 });
    // Two small presses with a twist of the fingertips.
    const twist = Q(), z = V(0, 0, 1);
    score.wait(o, 1.3, { overlay(u, t, p, q) { const b = Math.sin(2 * Math.PI * u) ** 2; p.y -= 0.0055 * s * b; q.multiply(twist.setFromAxisAngle(z, 0.12 * Math.sin(2 * Math.PI * u) * b)); } });
    fills.push(score.time(o) - 0.65);
    score.mark('fill', score.time(o) - 1.3, 1.3);
    score.move(o, above, { duration: 0.45 });
  }
  if (tamper) {
    const from = opts.tamperFrom ?? placeOf(figure, tamper), grip = createHold(figure, o, tamper, 0, {});
    const top = easiest(figure, base, o, Array.from({ length: 24 }, (_, i) => placeKey(grip, rim.clone().add(V(0, -0.0045, 0)), Q().setFromAxisAngle(UP, (i * Math.PI) / 12))));
    const hover = Object.freeze({ ...top, pos: Object.freeze([top.pos[0], top.pos[1] + 0.05 * s, top.pos[2]]) }), tool = score.fetch(o, grip, from);
    score.move(o, hover, { lift: 0.03, duration: Math.max(1.1, score.paceTo(o, hover)) });
    score.move(o, top, { duration: 0.45 });
    score.mark('tamp', score.time(o), 2.4);
    score.wait(o, 2.4, { overlay(u, t, p) { p.y -= 0.004 * s * Math.sin(3 * Math.PI * u) ** 2; } });
    score.move(o, hover, { duration: 0.45 });
    score.putBack(o, tool, { home: false });
  }
  score.move(o, baseKey(base, o), { lift: 0.05, release: true });
  const done = score.time(o) - 0.9;
  score.move(h, m.home, { at: Math.max(score.time(h), done), lift: 0.03 });
  score.body('head.pitch', 0, done, done + 1);
  score.body('spine.pitch', 0, done, done + 1.1);
  score.drive(m.article, (t) => { let v = opts.fillStart ?? 0; for (let i = 0; i < fills.length; i++) v += ((1 - (opts.fillStart ?? 0)) / fills.length) * minJerk(clamp((t - fills[i] + 0.4) / 0.8)); m.article.userData.api.setFill(v); });
  return score.finish('posePipeFill', { info: { smoker: m } });
}

/**
 * Hands-free pipe: it goes between the teeth, the hand lets go and rests for `duration` seconds
 * while the smoker sips, then takes it again.
 */
export function planPipeInMouth(figure, base, opts = {}) {
  const m = smokerOf(figure, base, opts), h = m.hand, K = m.timing, duration = opts.duration ?? 16, seed = opts.seed ?? 9;
  if (!(duration >= 3)) throw new RangeError('planPipeInMouth: duration must be at least 3 s');
  const score = createScore(figure, base, { from: startAt(m) }), idle = baseKey(base, h);
  score.prop(m.article, 0, { hold: m.hold });
  score.move(h, m.lips, { duration: Math.max(1.05, score.paceTo(h, m.lips)), ahead: 0.045 });
  score.wait(h, 0.35);
  const free = score.time(h);
  score.prop(m.article, free - 0.12, { head: m.place });
  score.move(h, idle, { ahead: 0.06, release: true, duration: Math.max(1.2, score.paceTo(h, idle)) });
  const settle = score.time(h), end = settle + duration;
  for (let i = 0, t = settle + 1.5; t + K.draw + 2.5 < end; i++) {
    score.mark('draw', t, K.draw);
    score.mark('exhale', t + K.draw + 0.5, K.exhale, { strength: K.breath * 0.6 });
    t += Math.max(12, K.gap[0]) + 9 * hash01(seed, i);
  }
  let yaw = 0;
  for (let i = 0, t = settle + 0.6; t + 3.2 < end; i++) {
    const to = (hash01(seed, 20 + i) - 0.5) * 0.4, d = 0.6 + Math.abs(to - yaw);
    score.body('head.yaw', to, t, t + d);
    yaw = to;
    t += d + 2.8 + 3 * hash01(seed, 50 + i);
  }
  score.body('head.yaw', 0, end - 0.6, end + 0.4);
  score.wait(h, duration);
  score.move(h, m.lips, { grasp: true, ahead: 0.07, duration: Math.max(1.2, score.paceTo(h, m.lips)) });
  score.wait(h, 0.3);
  score.prop(m.article, score.time(h) - 0.1, { hold: m.hold });
  score.move(h, m.home, { duration: Math.max(1.15, score.paceTo(h, m.home)), ahead: 0.05 });
  return score.finish('posePipeInMouth', { info: { smoker: m, free: [free, end] } });
}

/**
 * Makes a point with the pipe: the bowl turns in the hand until the stem leads, moves out toward
 * `target` (a stage point, default ahead and to the side) with `beats` small strokes, and returns.
 */
export function planPipeGesture(figure, base, opts = {}) {
  const m = smokerOf(figure, base, opts), h = m.hand, s = m.scale, beats = opts.beats ?? 2, sp = m.space;
  needPipe(m, 'planPipeGesture');
  const point = createHold(figure, h, m.article, 0, { bowl: 'present' }), at = sp.point(0.13 * s, base.hips.dy + 0.33 * s, 0.4 * s);
  const aim = opts.target ? V(...opts.target).sub(at).normalize() : V(...sp.dir(-0.62, 0.14, 0.77)).normalize(), keys = [];
  // The stem runs along local -X; roll about it is free within reason.
  for (let i = 0; i < 24; i++) {
    const x = aim.clone().negate(), y = UP.clone().addScaledVector(x, -x.y).normalize().applyAxisAngle(x, (i * Math.PI) / 12), z = V().crossVectors(x, y), q = Q().setFromRotationMatrix(new T.Matrix4().makeBasis(x, y, z));
    keys.push(placeKey(point, at.clone().sub(point.at.clone().applyQuaternion(q)), q));
  }
  // A lit bowl may lean, not tip out: at most about 35 degrees.
  const upright = (i) => { const a = Math.min(i, 24 - i) * 15; return a > 36 ? 25 : a / 60; };
  const out = easiest(figure, base, h, keys, { prefer: upright }), score = createScore(figure, base, { from: startAt(m) }), go = Math.max(1.3, score.paceTo(h, out));
  score.prop(m.article, 0, { hold: point, regrip: { from: m.hold.toProp, duration: go } });
  score.move(h, out, { duration: go, lift: 0.03 });
  const every = 0.85, reach = 0.032 * s, turn = Q(), side = V(1, 0, 0);
  score.wait(h, 0.25 + beats * every + 0.5, { overlay(u, t, p, q) {
    const v = (t - 0.25) / every;
    if (v <= 0 || v >= beats) return;
    const b = Math.sin(Math.PI * minJerk(v % 1)) ** 2;
    p.addScaledVector(aim, reach * b);
    p.y -= 0.012 * s * b;
    q.multiply(turn.setFromAxisAngle(side, 0.09 * b));
  } });
  const back = Math.max(1.3, score.paceTo(h, m.home)), t1 = score.time(h);
  score.prop(m.article, t1, { hold: m.hold, regrip: { from: point.toProp, duration: back } });
  score.move(h, m.home, { duration: back, lift: 0.02 });
  score.body('head.yaw', clamp(Math.atan2(...(() => { const c = Math.cos(base.root.yaw), n = Math.sin(base.root.yaw); return [aim.x * c - aim.z * n, aim.x * n + aim.z * c]; })()), -0.5, 0.5) * 0.6, 0.1, 0.9);
  score.body('head.pitch', -0.03, 0.1, 0.9);
  for (let i = 0; i < beats; i++) { const t = go + 0.25 + i * every; score.body('head.pitch', 0.035, t + 0.05, t + 0.42); score.body('head.pitch', -0.02, t + 0.42, t + 0.84); }
  score.body('head.pitch', 0, t1, t1 + 0.9);
  score.body('head.yaw', 0, t1, t1 + 0.9);
  score.body('spine.pitch', 0.045, 0.2, go);
  score.body('spine.pitch', 0, t1, t1 + 1.1);
  return score.finish('posePipeGesture', { info: { smoker: m, aim } });
}

/** Turns the bowl over the tray and knocks it out against the rim with `knocks` taps. */
export function planPipeKnock(figure, base, opts = {}) {
  const m = smokerOf(figure, base, opts), h = m.hand, s = m.scale, knocks = opts.knocks ?? 3, every = 0.5;
  needPipe(m, 'planPipeKnock');
  if (!opts.tray) throw new RangeError('planPipeKnock: tray is required');
  const centre = trayPoint(figure, opts.tray, 'crush'), rimY = trayPoint(figure, opts.tray, 'tap').y, keys = [], top = V();
  for (let o = m.article.userData.anchors.rim; o !== m.article; o = o.parent) { o.updateMatrix(); top.applyMatrix4(o.matrix); }
  for (let i = 0; i < 24; i++) for (const over of [1.9, 2.3, -1.9, -2.3]) {
    const q = Q().setFromEuler(new T.Euler(0, (i * Math.PI) / 12, over, 'YXZ')), p = V(centre.x, rimY + 0.022, centre.z).sub(top.clone().applyQuaternion(q));
    keys.push(placeKey(m.hold, p, q));
  }
  const over = easiest(figure, base, h, keys), above = Object.freeze({ ...over, pos: Object.freeze([over.pos[0], over.pos[1] + 0.05 * s, over.pos[2]]) }), score = createScore(figure, base, { from: startAt(m) });
  score.prop(m.article, 0, { hold: m.hold });
  score.move(h, above, { lift: 0.03, duration: Math.max(1.4, score.paceTo(h, above)) });
  score.move(h, over, { duration: 0.45 });
  score.body('head.pitch', 0.22, 0.2, 1.1);
  const t0 = score.time(h);
  for (let i = 0; i < knocks; i++) score.mark('knock', t0 + 0.1 + (i + 0.5) * every, 0);
  score.wait(h, 0.1 + knocks * every + 0.2, { overlay(u, t, p) { const v = (t - 0.1) / every; if (v > 0 && v < knocks) p.y += 0.016 * s * Math.sin(Math.PI * (v % 1)) ** 2 * (v % 1 < 0.5 ? 1 : 1) - 0.004 * s * Math.sin(Math.PI * (v % 1)) ** 8; } });
  score.move(h, above, { duration: 0.5 });
  score.move(h, m.home, { lift: 0.02, duration: Math.max(1.4, score.paceTo(h, m.home)) });
  score.body('head.pitch', 0, t0 + knocks * every, t0 + knocks * every + 1);
  score.drive(m.article, (t) => { if (opts.empty !== false) m.article.userData.api.setFill(1 - 0.98 * minJerk(clamp((t - t0 - 0.1) / (knocks * every)))); });
  return score.finish('posePipeKnock', { info: { smoker: m } });
}

// ── A whole smoke ────────────────────────────────────────────────────────────

/**
 * Plans `duration` seconds of unhurried smoking: rests of natural, uneven length, one puff after
 * each, and a visit to the ashtray when the ash has grown. Returns a chain of plans.
 */
export function planSmokingSession(figure, base, opts = {}) {
  const m = smokerOf(figure, base, opts), duration = opts.duration ?? 180, seed = opts.seed ?? 1, tray = opts.tray ?? null;
  const [lo, hi] = opts.gap ?? [m.timing.rest * 0.75, m.timing.rest * 1.3], puff = planPuff(figure, base, { smoker: m }), plans = [];
  if (!(lo >= SMOKING_CADENCE.gapMin && hi >= lo)) throw new RangeError(`planSmokingSession: gaps below ${SMOKING_CADENCE.gapMin} s are not a natural cadence`);
  const tap = tray && m.kind !== 'pipe' ? planAshTap(figure, base, { smoker: m, tray, taps: opts.taps ?? 1 }) : null;
  const perPuff = m.info.rate * 60 * 0.9;
  let t = 0, ash = opts.ash ?? 0;
  for (let i = 0; t < duration; i++) {
    const gap = lo + (hi - lo) * hash01(seed, 500 + i) - (i ? puff.duration - puff.info.gesture[1] : 0);
    const due = tap && ash > 0.62 * (m.info.ashMax || ASH_LIMITS.cigar), quiet = Math.max(2, i ? gap - (due ? tap.duration : 0) : Math.min(gap, 6));
    plans.push(planSmokeRest(figure, base, { smoker: m, duration: quiet, seed: seed + i }));
    t += quiet;
    if (due) { plans.push(tap); t += tap.duration; ash = 0.002; }
    plans.push(puff);
    t += puff.duration;
    ash += perPuff * ((quiet + puff.duration) / 60);
  }
  return chainPlans(plans);
}

/**
 * Checks the rhythm of a timeline from its events: length of the draws, time from one puff to the
 * next, and how often the ash is tapped. Lighting draws are left out.
 */
export function auditSmokingCadence(events, limits = SMOKING_CADENCE) {
  const draws = events.filter((e) => e.type === 'draw' && !e.lighting).sort((a, b) => a.t - b.t), taps = events.filter((e) => e.type === 'tap'), violations = [], gaps = [];
  for (const d of draws) if (d.duration < limits.drawMin || d.duration > limits.drawMax) violations.push({ code: 'DRAW_DURATION', t: d.t, measured: d.duration, required: [limits.drawMin, limits.drawMax] });
  for (let i = 1; i < draws.length; i++) {
    const gap = draws[i].t - draws[i - 1].t - draws[i - 1].duration;
    gaps.push(gap);
    if (gap < limits.gapMin) violations.push({ code: 'PUFFS_TOO_CLOSE', t: draws[i].t, measured: gap, required: [limits.gapMin, limits.gapMax] });
    else if (gap > limits.gapMax) violations.push({ code: 'PUFFS_TOO_FAR', t: draws[i].t, measured: gap, required: [limits.gapMin, limits.gapMax] });
  }
  const span = draws.length > 1 ? draws[draws.length - 1].t - draws[0].t : 0;
  if (span > 60 && taps.length / (span / 60) > limits.tapsPerMinute) violations.push({ code: 'ASH_TAPPED_TOO_OFTEN', t: taps[0].t, measured: taps.length / (span / 60), required: [0, limits.tapsPerMinute] });
  return { ok: violations.length === 0, violations, draws: draws.length, gaps };
}

// ── Fire and smoke along a timeline ──────────────────────────────────────────

/**
 * Drives the coal, the ash and the smoke of an article from a plan or a chain. `lit: true` starts
 * with a burning article; otherwise the timeline's own `light` event starts it. Pass a tip plume,
 * an exhaled cloud and an ashtray to have them follow. `update(t)` is frame-pure.
 */
export function createSmokingEffects(timeline, article, { plume = null, cloud = null, tray = null, lit = false, burned = 0, ash = 0 } = {}) {
  const info = article.userData.info, api = article.userData.api, pipe = info.kind === 'pipe';
  const kept = timeline.events.filter((e) => ['light', 'draw', 'tap', 'stub'].includes(e.type));
  const burn = planBurn({
    burnable: info.burnable, rate: info.rate, ashMax: pipe ? 0 : info.ashMax, burnedAtStart: burned, ashAtStart: ash,
    events: (lit ? kept.filter((e) => e.type !== 'light') : kept).map(({ type, t, duration }) => ({ type, t, duration })),
  });
  if (!lit && !burn.lights.length) throw new RangeError('createSmokingEffects: the timeline never lights the article; pass lit: true');
  const breaths = timeline.events.filter((e) => e.type === 'exhale'), state = createBurnState(), past = createBurnState(), p = V(), q = Q(), d = V(), tip = V();
  const rim = V();
  if (pipe) for (let o = article.userData.anchors.rim; o !== article; o = o.parent) { o.updateMatrix(); rim.applyMatrix4(o.matrix); }
  // Where the smoke leaves the article, in its own frame.
  const local = (s, out) => (pipe ? out.copy(rim) : out.set(info.length / 2 - s.burned + s.ash + 0.001, 0, 0));
  const source = (t, out) => {
    if (t < 0 && !lit) { out.strength = 0; }
    const x = Math.max(0, t);
    evalBurn(burn, x, past);
    timeline.propAt(article, x, p, q);
    local(past, tip).applyQuaternion(q).add(p);
    out.x = tip.x; out.y = tip.y; out.z = tip.z;
    out.strength = t < 0 && !lit ? 0 : past.smoke * (pipe ? 0.7 : 1);
    return out;
  };
  const lips = (t, out) => {
    timeline.mouthAt(t, p, d);
    out.x = p.x + d.x * 0.006; out.y = p.y + d.y * 0.006; out.z = p.z + d.z * 0.006;
    out.dx = d.x; out.dy = d.y; out.dz = d.z;
    out.strength = 1;
    return out;
  };
  const cone = Math.PI * info.radius ** 2;
  return Object.freeze({
    burn, state, source, lips, breaths,
    update(t) {
      evalBurn(burn, t, state);
      api.setBurn(state);
      if (plume) plume.userData.api.setPlume(t, source);
      if (cloud) cloud.userData.api.setCloud(t, breaths, lips);
      if (tray && !pipe) tray.userData.api.setAsh((state.fallen * cone) / 1.2e-5);
      return state;
    },
  });
}

// ── Controllers ──────────────────────────────────────────────────────────────

const take = definePropController('poseTakeArticle', planTakeArticle), cut = definePropController('poseCutCigar', planCutCigar);
const byMatch = definePropController('poseLightMatch', planLightMatch), byLighter = definePropController('poseLightLighter', planLightLighter);
const puffs = definePropController('posePuff', planPuff), rests = definePropController('poseSmokeRest', planSmokeRest);
const tapping = definePropController('poseAshTap', planAshTap), resting = definePropController('poseRestArticle', planRestArticle), stub = definePropController('poseStubOut', planStubOut);
const fill = definePropController('posePipeFill', planPipeFill), clenched = definePropController('posePipeInMouth', planPipeInMouth);
const pointing = definePropController('posePipeGesture', planPipeGesture), knock = definePropController('posePipeKnock', planPipeKnock);

export const poseTakeArticle = take.pose, applyTakeArticle = take.apply;
export const poseCutCigar = cut.pose, applyCutCigar = cut.apply;
export const poseLightMatch = byMatch.pose, applyLightMatch = byMatch.apply;
export const poseLightLighter = byLighter.pose, applyLightLighter = byLighter.apply;
export const posePuff = puffs.pose, applyPuff = puffs.apply;
export const poseSmokeRest = rests.pose, applySmokeRest = rests.apply;
export const poseAshTap = tapping.pose, applyAshTap = tapping.apply;
export const poseRestArticle = resting.pose, applyRestArticle = resting.apply;
export const poseStubOut = stub.pose, applyStubOut = stub.apply;
export const posePipeFill = fill.pose, applyPipeFill = fill.apply;
export const posePipeInMouth = clenched.pose, applyPipeInMouth = clenched.apply;
export const posePipeGesture = pointing.pose, applyPipeGesture = pointing.apply;
export const posePipeKnock = knock.pose, applyPipeKnock = knock.apply;

export const SMOKING_MOTION_CATALOG = Object.freeze({
  createSmoker, planSmokingSession, createSmokingEffects, auditSmokingCadence,
  planTakeArticle, poseTakeArticle, applyTakeArticle, planCutCigar, poseCutCigar, applyCutCigar,
  planLightMatch, poseLightMatch, applyLightMatch, planLightLighter, poseLightLighter, applyLightLighter,
  planPuff, posePuff, applyPuff, planSmokeRest, poseSmokeRest, applySmokeRest,
  planAshTap, poseAshTap, applyAshTap, planRestArticle, poseRestArticle, applyRestArticle, planStubOut, poseStubOut, applyStubOut,
  planPipeFill, posePipeFill, applyPipeFill, planPipeInMouth, posePipeInMouth, applyPipeInMouth,
  planPipeGesture, posePipeGesture, applyPipeGesture, planPipeKnock, posePipeKnock, applyPipeKnock,
});

export { MOUTH };
