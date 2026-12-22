/**
 * NEngine Terrain Walk — figures on stairs, slopes and uneven ground
 *
 * `planTerrainWalk` walks a figure along a path over any ground given as `heightAt(x, z)`. The gait
 * itself, with its sources, is in `kinematics/terrain_gait.js`; this file adds trunk, head, arms and
 * loads. Poses are frame-pure: `plan.pose(frame)` depends on the frame alone.
 */

import { clamp, minJerk } from '../kinematics/springs.js';
import { TRACK_RATE, createTerrainGait, denseTrack, settleShoe, smoothTrack } from '../kinematics/terrain_gait.js';
import { distributeSpine } from '../kinematics/ik_spine_foot.js';
import { evalFollowThroughLag } from '../kinematics/secondary.js';
import * as T from '../core/three.js';
import { RIG, blendHandShape, resolveHandShape } from './figures.js';
import { createHandFrame, createHandJoints, createHandPose, readHandShape, solveHandFrame, HAND_FORM } from './hand_model.js';
import { fitCylinderGrasp } from './hand_grasp.js';
import { buildWalkCurve, rootPoint } from './motions.js';

const DEG = Math.PI / 180;
const lerp = (a, b, u) => a + (b - a) * u;

/** Leg and shoe geometry of a figure for `createTerrainGait`. */
function rigOf(figure) {
  const d = figure.dims, s = d.scale;
  return {
    leg: { thigh: RIG.thigh * s, shin: RIG.shin * s, hipX: RIG.hipX * s, stance: d.stance, rest: d.hipStand - 0.0005 * s, stand: d.hipRest, scale: s },
    foot: { ankle: d.ankle, heel: RIG.heel * s, ball: RIG.ball * s, toeTip: 0.073 * s },
  };
}

/** Ground function from a function, a setting, or its `api`; nothing there counts as a deep drop. */
export function groundOf(ground) {
  const f = typeof ground === 'function' ? ground : ground?.heightAt ?? ground?.userData?.api?.heightAt;
  if (typeof f !== 'function') throw new RangeError('groundOf: expected heightAt(x, z), a setting or its api');
  return (x, z) => { const y = f(x, z); return y > -1e6 ? y : -1e3; };
}

/** Height function of a flight `{ base, yaw, treads | rise, run, steps }` with level ground around it. */
export function flightGround({ base = [0, 0, 0], yaw = 0, treads = null, rise = 0.17, run = 0.28, steps = 4 }) {
  const list = treads ?? Array.from({ length: steps }, (_, k) => ({ y: base[1] + (k + 1) * rise, from: k * run, to: k === steps - 1 ? Infinity : (k + 1) * run }));
  const sn = Math.sin(yaw), cs = Math.cos(yaw);
  return (x, z) => {
    const s = (x - base[0]) * sn + (z - base[2]) * cs;
    let y = base[1];
    for (const t of list) { if (s < t.from) break; y = t.y; }
    return y;
  };
}

const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const _m = new T.Matrix4(), _x = V(), _y = V(), _z = V(), _q = new T.Quaternion(), _qa = new T.Quaternion();
/** Hand orientation from the directions of the fingers and out of the back of the hand. */
function handTurn(fingers, back) {
  _z.copy(fingers).normalize();
  _y.copy(back).addScaledVector(_z, -back.dot(_z)).normalize();
  _x.crossVectors(_y, _z);
  return _q.setFromRotationMatrix(_m.makeBasis(_x, _y, _z));
}
const CARRY = resolveHandShape('power_10');
// Palm on a round rail, fingers bent over its far side.
const ON_RAIL = createHandPose({ thumb: [20, 34, 12, 22], index: [34, 40, 26], middle: [36, 44, 28], ring: [38, 44, 28], little: [40, 40, 26], arch: 10 });

/** Moves a free hand toward a held place by the share `w`. */
function blendTo(hand, point, turn, w, { swivel, shape }) {
  if (w <= 0) return hand;
  hand.pos = [lerp(hand.pos[0], point.x, w), lerp(hand.pos[1], point.y, w), lerp(hand.pos[2], point.z, w)];
  hand.quat = [turn.x, turn.y, turn.z, turn.w];
  hand.hold = w;
  hand.swivel = lerp(hand.swivel, swivel, w);
  hand.roll *= 1 - w;
  if (shape) hand.shape = w >= 1 ? shape : blendHandShape(hand.shape, shape, w);
  return hand;
}

/**
 * Hand that pushes on the thigh of its own side while that leg takes the weight and lifts the body.
 * The place follows the solved leg, a little above the knee.
 */
function thighHand({ gait, side, hand, root, scale, shoulder, reach, cloth }, t) {
  const i = side > 0 ? 1 : 0;
  let w = 0;
  for (let k = 0; k < gait.steps.length; k++) {
    const st = gait.steps[k], next = gait.steps[k + 1];
    if (st.foot !== i || (st.kind !== 'up' && st.kind !== 'slopeUp')) continue;
    const end = next ? next.strike : st.strike + st.T;
    w = Math.max(w, minJerk(clamp((t - st.strike + 0.5 * st.T) / (0.5 * st.T))) * (1 - minJerk(clamp((t - lerp(st.strike + st.hold, end, 0.5)) / (0.55 * st.T)))));
  }
  if (w <= 0) return hand;
  const h = gait.hipAt(i, t, [0, 0, 0]), a = gait.footAt(i, t).anklePos, H = V(...h), A = V(...a), axis = A.clone().sub(H), d = Math.min(axis.length(), 0.859 * scale), th = RIG.thigh * scale, sh = RIG.shin * scale;
  axis.normalize();
  const fwd = V(Math.sin(root.yaw), 0, Math.cos(root.yaw)), out = V(Math.cos(root.yaw) * side, 0, -Math.sin(root.yaw) * side), along = (th * th - sh * sh + d * d) / (2 * d);
  const bend = fwd.clone().addScaledVector(axis, -fwd.dot(axis)).normalize(), knee = H.clone().addScaledVector(axis, along).addScaledVector(bend, Math.sqrt(Math.max(0, th * th - along * along)));
  const bone = knee.clone().sub(H).normalize(), normal = V(0, 1, 0).addScaledVector(bone, -bone.y).addScaledVector(fwd, 0.25);
  normal.addScaledVector(bone, -normal.dot(bone)).addScaledVector(out, 0.35).normalize();
  // As near the knee as a slightly bent arm reaches; the hand slides up as the leg straightens.
  const point = V(), place = (f) => point.copy(H).lerp(knee, f).addScaledVector(normal, 0.088 * scale + cloth).distanceTo(shoulder);
  let lo = 0.15, hi = 0.66;
  if (place(hi) > reach) for (let k = 0; k < 18; k++) { const m = (lo + hi) / 2; if (place(m) > reach) hi = m; else lo = m; }
  place(hi === 0.66 ? hi : lo);
  const fingers = bone.clone().addScaledVector(out, -0.45);
  return blendTo(hand, point, handTurn(fingers, normal), w, { swivel: -0.55, shape: resolveHandShape('rest_flat') });
}

/**
 * Hand on a rail: `line` is the top of the rail as two points `[x, y, z]`, `radius` its half-width.
 * The grip stays put while the body passes and moves ahead every other step.
 */
export function railHand({ line, radius = 0.02 }) {
  const A = V(...line[0]), B = V(...line[1]), dir = B.clone().sub(A), length = dir.length();
  dir.normalize();
  return ({ gait, side, hand, root, scale, pathAt }, t) => {
    const travel = V(Math.sin(root.yaw), 0, Math.cos(root.yaw)), sense = dir.dot(travel) >= 0 ? 1 : -1, reach = 0.44 * scale;
    const along = (s) => { const p = pathAt(s); return (V(p.x, A.y, p.z).sub(A).dot(V(dir.x, 0, dir.z)) / Math.max(1e-6, dir.x * dir.x + dir.z * dir.z)) + sense * reach; };
    // Regrips happen while the far leg swings, which is when the near side carries, or, for people
    // who bring both feet together, while they stand with both on one tread.
    const moves = [], paired = gait.steps.some((st) => st.kind === 'close' && st.tread);
    gait.steps.forEach((st, k) => { if ((paired ? st.kind === 'close' || !st.tread : st.foot === (side > 0 ? 1 : 0)) && gait.steps[k + 1]) moves.push({ t: st.strike + 0.6 * st.hold, T: 0.75 * st.T, s: along(gait.steps[k + 1].s) }); });
    const on = (g) => g > 0.02 && g < length - 0.02;
    // Reaching for the rail or leaving it is a longer way than moving along it.
    moves.forEach((m, k) => { if (on(m.s) !== (k ? on(moves[k - 1].s) : on(along(0)))) { m.t -= 0.3 * m.T; m.T *= 1.75; } });
    let g = along(0), w = on(g) ? 1 : 0, lift = 0;
    for (const m of moves) {
      const u = clamp((t - m.t) / m.T), e = minJerk(u);
      if (u <= 0) break;
      g = lerp(g, m.s, e); w = lerp(w, on(m.s) ? 1 : 0, e);
      if (u < 1) lift = 0.02 * scale * Math.sin(Math.PI * u) ** 2;
    }
    if (w <= 1e-3) return hand;
    const c = clamp(g, 0.02, length - 0.02), point = A.clone().addScaledVector(dir, c), up = V(0, 1, 0).addScaledVector(dir, -dir.y).normalize();
    point.addScaledVector(up, radius + 0.012 * scale + lift);
    return blendTo(hand, point, handTurn(dir.clone().multiplyScalar(sense), up), w, { swivel: -0.12, shape: ON_RAIL });
  };
}

/**
 * Plans a walk over real ground.
 *
 *   ground     `heightAt(x, z)`, a setting, or its api; `flightGround()` makes one from a flight
 *   waypoints  [[x, z], ...]; heights come from the ground
 *   feet       places [{ x, z, yaw }, { x, z, yaw }] of right and left foot at the start
 *   places     [{ foot, x, z, yaw }] footholds to use as given instead of `waypoints`: turning on the
 *              spot, shuffling, stepping round something or sideways across a slope
 *   startFrame, endFrame   leave `endFrame` out for the natural pace
 *   steps      number of steps on ground without risers
 *   pace       1 calm, up to about 1.35 hurried, 0.7 old and careful
 *   together   both feet on every tread, as older people and small children do on steep stairs
 *   lead       foot that goes first, 0 right or 1 left
 *   pauses     [{ after, seconds }] stops to breathe after that foothold
 *   stoop      trunk lean added throughout, radians
 *   hands      per hand: null for a free swing; 'carry', or a hanging load `{ carry: drop, height,
 *              width, depth, kg, grip }` in a hand closed round handles of radius `grip`, that reaches `drop` metres below the grip, `width` along the way
 *              and `depth` across it: held clear of the legs, lifted over the treads, with the trunk
 *              leaning away and the arm swinging less the heavier it is; 'front' holding a load
 *              before the waist; 'thigh' pushing on the thigh of its own side while that leg lifts;
 *              `railHand(...)` sliding along a rail; or any `(state, t) => handPose`
 *   cloth      thickness of a skirt or coat over the thigh, for the hand that pushes there
 *   gaze       share of looking down at the steps, 0..1
 */
export function planTerrainWalk(figure, { ground, waypoints = null, feet = null, places = null, startFrame = 0, endFrame = null, fps = 60, steps = null, pace = 1, together = false, lead = 0, pauses = [], stoop = 0, cloth = null, hands = [null, null], gaze = 1, lift = 1, startYaw = null, endYaw = null, step = null } = {}) {
  const heightAt = groundOf(ground), d = figure.dims, s = d.scale;
  if (!waypoints && !(feet && places)) throw new RangeError('planTerrainWalk: expected waypoints, or feet and places');
  const flat = waypoints?.map((p) => (p.length === 2 ? p : [p[0], p[2]])), here = feet && { x: 0.5 * (feet[0].x + feet[1].x), z: 0.5 * (feet[0].z + feet[1].z), yaw: 0.5 * (feet[0].yaw + feet[1].yaw) };
  const curve = flat ? buildWalkCurve(flat, startYaw, endYaw) : { totalLen: 0.01, sample: () => here };
  const path = (q, out) => { const c = curve.sample(q); out.x = c.x; out.z = c.z; out.yaw = c.yaw; return out; };
  const gait = createTerrainGait({ ...rigOf(figure), ground: heightAt, path, length: curve.totalLen, seconds: endFrame == null ? null : (endFrame - startFrame) / fps, count: steps, pace, together, lead, pauses, lift, step, stand: feet, places: flat ? null : places });
  // Hanging loads with their sizes filled in.
  const loads = hands.map((mode, i) => (mode?.carry ? { hand: i, drop: mode.carry, height: mode.height ?? 0.55 * mode.carry, width: mode.width ?? 0.28, depth: mode.depth ?? 0.12, kg: mode.kg ?? 3, grip: mode.grip ?? 0.009, shape: fitCylinderGrasp({ radius: mode.grip ?? 0.009, figure }).shape } : null));
  // Trunk lean away from a load, about half a degree a kilogram; two loads cancel out.
  const listing = clamp(loads.reduce((sum, l) => sum + (l ? (l.hand ? 1 : -1) * 0.0095 * l.kg : 0), 0), -0.1, 0.1);
  const last = startFrame + Math.ceil(gait.duration * fps), rest = d.hipRest;
  const p = {}, follow = {}, cover = cloth ?? (figure.root.getObjectByName(`${figure.name}.garment`) ? 0.022 * s : 0);

  // Which foot swings, as a signed wave for the arms: +1 when the right foot has just landed.
  const strikes = gait.steps.map((st) => ({ t: st.strike, v: st.foot ? -1 : 1, close: st.kind === 'close' }));
  const wave = (t) => {
    let a = { t: gait.first * 0.6, v: 0 }, b = strikes[0];
    for (let k = 0; k < strikes.length; k++) { if (t < strikes[k].t) break; a = strikes[k]; b = strikes[k + 1] ?? { t: gait.duration, v: 0 }; }
    const va = a.close ? 0.25 * a.v : a.v, vb = b.close ? 0.25 * b.v : b.v;
    return lerp(va, vb, minJerk(clamp((t - a.t) / Math.max(1e-6, b.t - a.t))));
  };
  // One lean pulse a step: deepest as the weight goes over, straighter once the leg has lifted.
  const pulse = (t) => {
    let v = 0;
    for (const st of gait.steps) if (st.kind === 'up' || st.kind === 'slopeUp') { const u = (t - st.strike + 0.35 * st.T) / (1.2 * st.T); if (u > 0 && u < 1) v += Math.sin(Math.PI * u) ** 2; }
    return v;
  };

  // Eyes: down at the first tread on the way to it, then ahead; a glance at each end of a flight.
  const looks = gait.steps.filter((st, k) => (st.kind === 'up' || st.kind === 'down') && gait.steps[k - 1]?.kind !== st.kind && gait.steps[k - 1]?.kind !== 'close').map((st) => ({ from: st.strike - 2.1 * st.T, to: st.strike + (st.kind === 'down' ? 0.9 : 0.1) * st.T, by: st.kind === 'down' ? 0.36 : 0.3 }));
  const glance = (t) => {
    let v = 0.06 * p.moving + 0.05 * Math.abs(p.climb) + 0.09 * Math.max(0, -p.climb);
    for (const l of looks) v += l.by * minJerk(clamp((t - l.from) / 0.55)) * (1 - minJerk(clamp((t - l.to) / 0.7)));
    return v;
  };

  // Highest ground under a hanging load, eased in time so the arm lifts it early.
  const underLoad = loads.map((load, i) => {
    if (!load) return null;
    const q = {}, side = i ? 1 : -1, reach = 0.5 * load.width + 0.09, count = Math.ceil(gait.duration * TRACK_RATE) + 1, win = Math.round(0.2 * TRACK_RATE);
    const values = Float64Array.from({ length: count }, (_, k) => {
      gait.pelvisAt(k / TRACK_RATE, q);
      const sn = Math.sin(q.yaw), cs = Math.cos(q.yaw), lat = side * 0.25 * s;
      let top = -Infinity;
      for (let e = -reach; e <= reach + 0.12; e += 0.03) top = Math.max(top, heightAt(q.x + lat * cs + e * sn, q.z - lat * sn + e * cs));
      return top;
    });
    // Window maxima first, so easing never takes away height that is needed.
    const held = Float64Array.from(values, (_, k) => { let m = -Infinity; for (let e = -win; e <= win; e++) m = Math.max(m, values[clamp(k + e, 0, count - 1)]); return m; });
    return denseTrack(smoothTrack(held, 0.1));
  });

  function pose(frame) {
    const t = clamp((frame - startFrame) / fps, 0, gait.duration);
    gait.pelvisAt(t, p);
    const hipY = rest, r = { x: p.x, y: p.y - hipY, z: p.z, yaw: p.yaw }, base = figure.restPose(r);
    const up = Math.max(0, p.climb), down = Math.max(0, -p.climb), short = clamp((1.8 - d.height) / 0.25, 0, 1);
    // Livingston et al.: 4 to 14 deg forward going up, 8 to 18 in short people; near upright, a few degrees forward, going down.
    // On a slope the lean grows with the grade: about 11 deg at 25%, 6 at 10%.
    const lean = stoop + p.moving * (0.03 + up * (0.12 + 0.06 * short) + down * 0.035 + 0.64 * Math.max(0, p.slope) - 0.12 * Math.max(0, -p.slope)) + 0.1 * pulse(t) * Math.max(up, Math.min(0.5, 2 * Math.max(0, p.slope)));
    const w = wave(t) * p.moving, turn = 0.055 * w, reachArm = (0.125 - 0.055 * up - 0.03 * down) * s * Math.min(1, s);
    const look = gaze * glance(t);
    for (let i = 0; i < 2; i++) {
      const side = i ? 1 : -1, hand = base.hands[i], load = loads[i], mode = load ? 'carry' : hands[i];
      // Arms go against the legs and hang from shoulders that lean with the trunk.
      const calm = mode === 'carry' ? 0.4 / (1 + 0.45 * (load?.kg ?? 3)) : 1, swing = calm * reachArm * w * side, fore = Math.sin(lean) * (RIG.shoulderY + 0.02) * s;
      // A load is held clear of the knee, which moves out as the hip comes over its foot.
      const outward = 0.5 * (p.sway * side + Math.hypot(p.sway, 0.01 * s));
      hand.pos = rootPoint(r, side * (load ? Math.max(0.226 * s, 0.226 * s + 0.5 * load.depth + 0.8 * outward) : (0.206 * figure.build + (mode === 'carry' ? 0.02 : 0.035 * down)) * s), hipY - 0.246 * s - (1 - Math.cos(lean)) * 0.46 * s + (swing * swing) / (1.05 * s) + 0.03 * s * Math.max(0, swing / (0.15 * s)), 0.052 * s + fore + swing);
      hand.swivel -= 0.1 * p.moving;
      hand.roll = -1.32;
      const state = { root: r, pelvis: p, lean, side, gait, hand, scale: s, pathAt: curve.sample, cloth: cover, reach: 0.93 * d.armReach, shoulder: V(...rootPoint(r, side * RIG.shoulderX * figure.build * s, hipY + Math.cos(lean) * RIG.shoulderY * s, Math.sin(lean) * RIG.shoulderY * s)) };
      if (mode === 'carry') {
        hand.shape = load?.shape ?? CARRY;
        const need = load ? underLoad[i](t) + load.drop + 0.056 - hand.pos[1] : -1, e = 0.05;
        if (need > -e) hand.pos[1] += Math.min(0.3 * s, need >= e ? need : ((need + e) * (need + e)) / (4 * e));
      }
      else if (mode === 'front') {
        // Held against the front of the waist; it hardly swings, only rocks with the steps.
        hand.pos = rootPoint(r, side * 0.085 * s, hipY + 0.085 * s + 0.004 * s * w, 0.215 * s + 0.6 * fore);
        hand.swivel = -0.5; hand.roll = 0; hand.shape = CARRY;
      } else if (mode === 'thigh') thighHand(state, t);
      else if (typeof mode === 'function') Object.assign(hand, mode(state, t));
    }
    const lag = evalFollowThroughLag((q, out) => {
      gait.pelvisAt(clamp(q, 0, gait.duration), follow);
      const o = out || {};
      o.x = follow.x; o.y = follow.y - hipY; o.z = follow.z; o.yaw = follow.yaw;
      if (o.pos) { o.pos[0] = o.x; o.pos[1] = o.y; o.pos[2] = o.z; }
      return o;
    }, t, { lags: [0.06, 0.12], weights: [0.55, 1], dt: 1 / fps });
    const roll = -p.list * 0.55 + listing;
    return {
      ...base,
      feet: [gait.footAt(0, t), gait.footAt(1, t)],
      hips: { dx: p.sway, dy: hipY, dz: 0, pitch: 0.35 * lean, yaw: turn, roll: p.list },
      spine: { pitch: 0.65 * lean, yaw: -2 * turn, roll },
      head: { pitch: look - 0.75 * lean, yaw: 0.8 * turn, roll: 0 },
      spineDistribution: distributeSpine(0.65 * lean, -2 * turn, roll, { gazeStabilize: 0.72 }),
      garmentLag: { trailPitch: lag.tipTrailPitch, lateralWhip: lag.tipLateralWhip },
    };
  }
  return {
    pose, gait, startFrame, endFrame: last, curve, heightAt, loads: loads.filter(Boolean),
    footholds: gait.steps.map((st) => ({ pos: [st.place.x, st.place.y, st.place.z], yaw: st.place.yaw, foot: st.foot, kind: st.kind })),
    startPose: () => pose(startFrame), endPose: () => pose(last),
  };
}

export const applyTerrainWalk = (figure, plan, frame) => figure.applyPose(plan.pose(frame));

// ── Audit ────────────────────────────────────────────────────────────────────

/** Limits of `auditTerrainWalk`: metres, or shares. */
export const TERRAIN_LIMITS = Object.freeze({
  drift: 0.003, through: 0.005, nosing: 0.012, support: 0.74, behind: 0.02, pulse: 1.45, rest: 0.12, reach: 0.002, load: 0.048, legs: 0.004, grip: 0.004, wrist: 28,
});

const _hand = [createHandFrame(HAND_FORM), createHandJoints()];
/**
 * How far the loosest of the four fingers is from closing round the handles: the gap to a bar through
 * the grip along the knuckles, or the way the fingertip still has to go past it. `wrist` is the angle
 * between forearm and hand in degrees.
 */
function gripOf(figure, load) {
  const arm = figure.arms[load.hand], s = figure.dims.scale, forearm = V().copy(arm.end.position).sub(arm.mid).normalize(), along = V(0, 0, 1).applyQuaternion(arm.end.quaternion), wrist = forearm.angleTo(along) / DEG;
  if (!arm.rig.articulated) return { open: 0, wrist };
  const shape = resolveHandShape(figure.pose.hands[load.hand].shape), [frame, joints] = _hand, c = shape.contact, r = load.grip / s;
  solveHandFrame(readHandShape(shape, joints, [0, 0, 0]), frame);
  let open = 0;
  for (let d = 1; d < 5; d++) {
    let gap = Infinity;
    for (let i = d * 64; i < d * 64 + 64; i += 4) gap = Math.min(gap, Math.hypot(frame.balls[i + 1] - c[1], frame.balls[i + 2] - c[2]) - frame.balls[i + 3] - r);
    // Closed means the tip has come round below the bar, on the far side from the back of the hand.
    const tip = 4 * (16 * d + 15), under = frame.balls[tip + 1] - (c[1] - 0.4 * r);
    open = Math.max(open, gap * s, under * s);
  }
  return { open, wrist };
}

/**
 * Checks a walk on the solved figure, as a viewer would see it: planted feet that stay, shoes that
 * never enter tread or riser, room over nosings, enough shoe on each tread, the weight over the
 * leading foot before it lifts the body, a pelvis that climbs in pulses and not along a ramp, and
 * hanging loads that clear the treads and the legs, in a hand closed round their handles.
 * `observe(frame)` may stand in for `figure.applyPose(plan.pose(frame))`.
 */
export function auditTerrainWalk(figure, plan, { observe = null, limits = TERRAIN_LIMITS, fps = 60 } = {}) {
  const { gait, heightAt } = plan, s = figure.dims.scale, bad = new Map(), n = plan.endFrame - plan.startFrame;
  const note = (code, t, measured, limit) => { const was = bad.get(code); if (!was || Math.abs(measured - limit) > Math.abs(was.measured - was.limit)) bad.set(code, { code, t, measured, limit }); };
  const show = observe ?? ((f) => figure.applyPose(plan.pose(f))), pelvis = [], stage = new T.Matrix4(), held = [null, null], p = V(), chest = V();
  const points = [[0, -RIG.ankleY, -RIG.heel], [0, -RIG.ankleY, 0.4 * RIG.ball], [0, -RIG.ankleY, RIG.ball]];
  const riserAt = gait.risers.map((e) => { const c = plan.curve.sample(clamp(e.s, 0, plan.curve.totalLen)); return { x: c.x, z: c.z, fx: Math.sin(c.yaw), fz: Math.cos(c.yaw) }; });
  for (const e of riserAt) e.top = Math.max(heightAt(e.x + e.fx * 0.02, e.z + e.fz * 0.02), heightAt(e.x - e.fx * 0.02, e.z - e.fz * 0.02));
  const passed = new Map();
  let nearest = Infinity;
  for (let k = 0; k <= n; k++) {
    const t = k / fps;
    show(plan.startFrame + k);
    figure.root.updateWorldMatrix(true, true);
    if (figure.root.parent) stage.copy(figure.root.parent.matrixWorld).invert(); else stage.identity();
    figure.hips.getWorldPosition(p).applyMatrix4(stage);
    figure.thoracic.getWorldPosition(chest).applyMatrix4(stage);
    pelvis.push({ t, x: p.x, y: p.y, z: p.z, cx: 0.45 * p.x + 0.55 * chest.x, cz: 0.45 * p.z + 0.55 * chest.z });
    for (const l of plan.loads ?? []) {
      const held_ = gripOf(figure, l);
      if (held_.open > limits.grip) note('HAND_NOT_CLOSED', t, held_.open, limits.grip);
      if (held_.wrist > limits.wrist) note('WRIST_BENT_UNDER_LOAD', t, held_.wrist, limits.wrist);
      // The load hangs below the solved grip, square to the way the figure walks.
      const g = figure.state.hands[l.hand].grasp, yaw = figure.pose.root.yaw, sn = Math.sin(yaw), cs = Math.cos(yaw);
      let room = Infinity, gap = Infinity;
      for (const a of [-0.5, -0.25, 0, 0.25, 0.5]) for (const b of [-0.5, 0.5]) room = Math.min(room, g.y - l.drop - heightAt(g.x + a * l.width * sn + b * l.depth * cs, g.z + a * l.width * cs - b * l.depth * sn));
      if (room < limits.load) note('LOAD_NEAR_TREAD', t, room, limits.load);
      for (const leg of figure.legs) {
        const bones = [leg.start, leg.joint, leg.end].map((node) => node.getWorldPosition(V()).applyMatrix4(stage));
        for (let j = 0; j < 2; j++) for (let u = 0; u <= 1; u += 0.125) {
          p.copy(bones[j]).lerp(bones[j + 1], u).sub(g);
          const x = Math.abs(p.x * cs - p.z * sn) - 0.5 * l.depth, z = Math.abs(p.x * sn + p.z * cs) - 0.5 * l.width, y = Math.abs(p.y + l.drop - 0.5 * l.height) - 0.5 * l.height;
          gap = Math.min(gap, Math.hypot(Math.max(0, x), Math.max(0, y), Math.max(0, z)) + Math.min(0, Math.max(x, y, z)) - (j ? lerp(0.072, 0.056, u) : lerp(0.086, 0.068, u)) * s);
        }
      }
      if (gap < limits.legs) note('LOAD_IN_LEG', t, gap, limits.legs);
    }
    for (let i = 0; i < 2; i++) {
      const leg = figure.legs[i], foot = figure.pose.feet[i], sole = [];
      for (const q of points) sole.push(V(...q).applyMatrix4(leg.end.matrixWorld).applyMatrix4(stage));
      sole.push((leg.toePivot ? V(0, 0, 0.073).applyMatrix4(leg.toePivot.matrixWorld) : V(0, -RIG.ankleY, RIG.toe).applyMatrix4(leg.end.matrixWorld)).applyMatrix4(stage));
      if (figure.state.feet[i].residual > limits.reach) note('FOOT_OUT_OF_REACH', t, figure.state.feet[i].residual, limits.reach);
      for (const q of sole) {
        const deep = heightAt(q.x, q.z) - q.y;
        if (deep > limits.through) note('FOOT_THROUGH_GROUND', t, deep, limits.through);
      }
      // Room over a nosing: height of each part of the shoe at the moment it passes above the edge.
      riserAt.forEach((e, r) => sole.forEach((q, m) => {
        const d = (q.x - e.x) * e.fx + (q.z - e.z) * e.fz, key = (r * 2 + i) * 4 + m, was = passed.get(key);
        if (was && !foot.planted && was.d * d < 0) nearest = Math.min(nearest, lerp(was.y, q.y, was.d / (was.d - d)) - e.top);
        passed.set(key, { d, y: q.y });
      }));
      // The part that bears weight stays: heel at first contact, then the ball.
      const bears = !foot.planted ? null : foot.rocker === 1 ? 0 : foot.rocker === 4 ? 3 : 2, was = held[i];
      if (bears == null) held[i] = null;
      else if (was && was.bears === bears) { const d = Math.hypot(was.at.x - sole[bears].x, was.at.z - sole[bears].z); if (d > limits.drift) note('PLANTED_FOOT_DRIFT', t, d, limits.drift); }
      else held[i] = { bears, at: sole[bears].clone() };
    }
  }
  if (nearest < limits.nosing) note('NOSING_CLEARANCE', 0, nearest, limits.nosing);
  const shoe = RIG.heel + RIG.toe;
  gait.steps.forEach((st, k) => {
    const h = st.place, fx = Math.sin(h.yaw), fz = Math.cos(h.yaw);
    let under = 0;
    for (let j = 0; j <= 20; j++) { const d = (-RIG.heel + (shoe * j) / 20) * s, flat = h.y - Math.tan(h.tilt) * d; if (Math.abs(heightAt(h.x + fx * d, h.z + fz * d) - flat) < 0.025) under++; }
    if (under / 21 < limits.support) note('TREAD_SUPPORT', st.strike, under / 21, limits.support);
    if (st.kind !== 'up' && st.kind !== 'down') return;
    const before = gait.steps[k - 1], next = gait.steps[k + 1], dy = h.y - (before ? before.place.y : gait.start.y), from = before ? before.strike + before.hold : gait.first, end = next ? next.strike + next.hold : gait.duration;
    if (Math.abs(dy) < 0.05) return;
    const span = pelvis.filter((q) => (st.kind === 'up' ? q.t >= st.strike && q.t <= end : q.t >= from && q.t <= st.strike + st.hold));
    if (span.length < 8) return;
    if (st.kind === 'up') {
      const lifted = span.find((q) => q.y > span[0].y + 0.15 * dy);
      if (lifted) { const ahead = (lifted.cx - h.x) * fx + (lifted.cz - h.z) * fz + RIG.heel * s; if (ahead < -limits.behind) note('LIFT_BEFORE_WEIGHT', lifted.t, ahead, -limits.behind); }
    }
    // Pulse: fastest rise against the mean, and a share of the step almost level.
    const speed = span.slice(1).map((q, j) => (q.y - span[j].y) * fps * Math.sign(dy)), mean = speed.reduce((a, b) => a + b, 0) / speed.length, top = Math.max(...speed) / Math.max(1e-6, mean), still = speed.filter((v) => v < 0.35 * mean).length / speed.length;
    if (mean > 0.02 && top < limits.pulse) note('PELVIS_RAMP', st.strike, top, limits.pulse);
    if (mean > 0.02 && still < limits.rest) note('PELVIS_NEVER_RESTS', st.strike, still, limits.rest);
  });
  const violations = [...bad.values()];
  return { ok: violations.length === 0, violations, nosing: nearest };
}

// ── Standing ─────────────────────────────────────────────────────────────────

/**
 * Pose of someone standing on real ground: each foot flat at its own height, the knee of the higher
 * foot bent, trunk vertical, as people keep it on a slope (Leroux et al. 2002, see `terrain_gait.js`).
 *
 *   ground, x, z, yaw   where the figure stands; `feet` places both shoes as [{ x, z, yaw }, ...] instead
 *   width, stagger      distance between the ankles and how far the left foot is ahead, in metres
 *   weight              -1 on the right foot, 1 on the left, 0 shared; by default on the lower foot
 */
export function groundStandPose(figure, { ground, x = 0, z = 0, yaw = 0, feet = null, width = null, stagger = 0, weight = null } = {}) {
  const heightAt = groundOf(ground), d = figure.dims, s = d.scale, rig = rigOf(figure), sn = Math.sin(yaw), cs = Math.cos(yaw), half = 0.5 * (width ?? 2 * d.stance);
  const spots = feet ?? [-1, 1].map((side) => ({ x: x + side * half * cs + 0.5 * side * stagger * sn, z: z - side * half * sn + 0.5 * side * stagger * cs, yaw: yaw + side * 0.09 }));
  const shoes = spots.map((p, i) => settleShoe({ ground: heightAt, foot: rig.foot, scale: s }, p.x, p.z, p.yaw, i)), low = shoes[0].y <= shoes[1].y ? 0 : 1, gap = Math.abs(shoes[0].y - shoes[1].y);
  const lean = weight ?? (gap > 0.02 * s ? (low ? 0.55 : -0.55) : 0), heading = feet ? 0.5 * (feet[0].yaw + feet[1].yaw) : yaw;
  const cx = lerp(shoes[0].x, shoes[1].x, 0.5 + 0.32 * lean), cz = lerp(shoes[0].z, shoes[1].z, 0.5 + 0.32 * lean), hs = Math.sin(heading), hc = Math.cos(heading);
  // As high as the straighter leg allows with an easy knee.
  const length = Math.sqrt(rig.leg.thigh ** 2 + rig.leg.shin ** 2 + 2 * rig.leg.thigh * rig.leg.shin * Math.cos(8.5 * DEG));
  let top = Infinity;
  shoes.forEach((h, i) => {
    const a = V(h.x, h.y, h.z).add(V(Math.sin(h.yaw) * rig.foot.ankle * Math.sin(h.tilt), rig.foot.ankle * Math.cos(h.tilt), Math.cos(h.yaw) * rig.foot.ankle * Math.sin(h.tilt))), side = i ? 1 : -1;
    h.ankle = a;
    top = Math.min(top, a.y + Math.sqrt(Math.max(0, length * length - (cx + side * rig.leg.hipX * hc - a.x) ** 2 - (cz - side * rig.leg.hipX * hs - a.z) ** 2)));
  });
  const pose = figure.restPose({ x: cx, y: top - d.hipRest, z: cz, yaw: heading });
  shoes.forEach((h, i) => Object.assign(pose.feet[i], { pos: [h.x, h.y, h.z], anklePos: h.ankle.toArray(), yaw: h.yaw, pitch: h.tilt, toeBend: 0, roll: h.roll, planted: true, rocker: 2 }));
  // The hip of the bent leg drops a little and the trunk evens it out.
  pose.hips.roll = 0.05 * lean;
  pose.spine.roll = -0.05 * lean;
  return pose;
}
