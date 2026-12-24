/**
 * NEngine Ball Play
 *
 * People who pass a football to each other on level ground: the sole stops the ball, holds it, rolls it a little,
 * the foot comes down behind it and plays it on with the inside, or chips it with the toe. The ball rolls, flies and
 * bounces by plain mechanics; the feet are placed against it with the real surface of the shoe.
 *
 * Everything is a function of time in seconds and may be sampled in any order.
 */

import * as T from '../core/three.js';
import { clamp, hash01, hashSeed, lerp, wrapAngle } from '../core/math.js';
import { minJerk } from '../kinematics/springs.js';
import { clonePose } from './figures.js';
import { createPoseBuffer } from './pose_schema.js';
import { copyPose, createBodyFrames, evalBodyFrames, writeKey } from './prop_choreography.js';

const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const Q = () => new T.Quaternion();
const PI = Math.PI;
const G = 9.81;
const step = (t, a, b) => minJerk(clamp((t - a) / (b - a)));

/** Properties of the ball on the ground. E: own estimate. */
export const BALL_PHYSICS = Object.freeze({
  roll: 0.045, // rolling resistance on paving or short grass, share of the weight; E
  bounce: 0.60, // speed kept upwards after a knock on hard ground; E
  keep: 0.72, // speed kept along the ground when it knocks; E
  arrive: 1.05, // m/s at which a pass between friends reaches the other foot; E
  gain: 1.25, // speed of the ball against that of the foot that has hit it; E
});

// ── The way of the ball ──────────────────────────────────────────────────────

/**
 * Way of a pass over level ground from `a` to `b` (`[x, z]` in metres). `kind`: 'roll', or 'chip' for a ball that
 * flies, bounces twice and rolls on. `arrive` is the speed at the end. Returns `{ duration, speed, rise, dir, parts,
 * at(t, out) }`: `at` writes the place of the centre, `parts` lists flights and rolls, `speed` and `rise` are the
 * speeds along the ground and upwards at the start.
 */
export function planPass(a, b, { kind = 'roll', radius = 0.11, arrive = BALL_PHYSICS.arrive, slope = 0.62, physics = BALL_PHYSICS } = {}) {
  const far = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (!(far > 0.4)) throw new RangeError('planPass: expected a way of more than 0.4 m');
  if (!(arrive > 0)) throw new RangeError('planPass: expected a positive speed at the end');
  if (kind !== 'roll' && kind !== 'chip') throw new RangeError(`planPass: unknown kind "${kind}"`);
  const dir = [(b[0] - a[0]) / far, (b[1] - a[1]) / far];
  const slow = physics.roll * G;
  const parts = [];
  const rollOn = (t0, s0) => {
    const v0 = Math.sqrt(arrive * arrive + 2 * slow * (far - s0));
    parts.push(Object.freeze({ kind: 'roll', t0, t1: t0 + (v0 - arrive) / slow, s0, v: v0 }));
  };
  let rise = 0;
  let speed;
  if (kind === 'roll') { rollOn(0, 0); speed = parts[0].v; } else {
    // The speed along the ground after the second bounce has to be the one that a roll to the end begins with.
    const make = (v) => {
      parts.length = 0;
      let [t, s, along, high] = [0, 0, v, v * slope];
      for (let k = 0; k < 2; k++) {
        const long = (2 * high) / G;
        parts.push(Object.freeze({ kind: 'air', t0: t, t1: t + long, s0: s, v: along, high }));
        t += long; s += along * long; along *= physics.keep; high *= physics.bounce;
      }
      return { t, s, along };
    };
    let [low, top] = [0.3, 12];
    for (let k = 0; k < 60; k++) {
      const v = 0.5 * (low + top);
      const end = make(v);
      const need = end.s >= far ? -1 : Math.sqrt(arrive * arrive + 2 * slow * (far - end.s));
      if (need < 0 || end.along > need) top = v; else low = v;
    }
    const end = make(low);
    rollOn(end.t, end.s);
    speed = low;
    rise = low * slope;
  }
  const duration = parts.at(-1).t1;
  return Object.freeze({
    kind, duration, speed, rise, dir: Object.freeze(dir), far, radius, parts: Object.freeze(parts),
    at(t, out = V()) {
      const p = parts.find((q) => t < q.t1) ?? parts.at(-1);
      const u = clamp(t - p.t0, 0, p.t1 - p.t0);
      const s = p.s0 + p.v * u - (p.kind === 'roll' ? 0.5 * slow * u * u : 0);
      return out.set(a[0] + dir[0] * s, radius + (p.kind === 'air' ? Math.max(0, p.high * u - 0.5 * G * u * u) : 0), a[1] + dir[1] * s);
    },
  });
}

// ── The shoe ─────────────────────────────────────────────────────────────────

/** Points of the surface of a shoe in the frame of the ankle, in stage metres. */
function shoeCloud(figure, foot) {
  const { end } = figure.legs[foot];
  figure.root.updateWorldMatrix(true, true);
  const back = end.matrixWorld.clone().invert();
  const scale = V().setFromMatrixScale(end.matrixWorld).x;
  const m = new T.Matrix4();
  const out = [];
  end.traverse((o) => {
    if (!o.isMesh || !o.geometry?.attributes?.position) return;
    m.multiplyMatrices(back, o.matrixWorld);
    const p = o.geometry.attributes.position;
    for (let i = 0; i < p.count; i += 1) out.push(V().fromBufferAttribute(p, i).applyMatrix4(m).multiplyScalar(scale));
  });
  return out;
}
const footTurn = (yaw, pitch, out = Q()) => out.setFromEuler(_e.set(pitch, yaw, 0, 'YXZ'));
const _e = new T.Euler();

// ── Plan ─────────────────────────────────────────────────────────────────────

/** Times of a touch in seconds. E: own estimates, held inside the motion envelope by the suite. */
export const BALL_TIMES = Object.freeze({ lift: 0.55, stop: 0.26, leave: 0.92, back: 0.30, through: 0.23, home: 0.85, hold: [1.5, 2.6] });

const SOLE = 0.34; // rad the toes are up while the sole lies on the ball
const REACH = 40 * (PI / 180); // rad a pass may come or go beside the way a player looks

/** Quintic between two places with their speeds, at rest in between where none is given. */
function track(keys, t, out) {
  let i = 0;
  while (i < keys.length - 2 && t >= keys[i + 1].t) i++;
  const [a, b] = [keys[i], keys[i + 1]];
  const dt = b.t - a.t;
  const u = clamp((t - a.t) / dt);
  for (let k = 0; k < a.p.length; k++) {
    const [v0, v1] = [(a.v?.[k] ?? 0) * dt, (b.v?.[k] ?? 0) * dt];
    const d = b.p[k] - a.p[k];
    out[k] = a.p[k] + v0 * u + u * u * u * ((10 * d - 6 * v0 - 4 * v1) + u * ((-15 * d + 8 * v0 + 7 * v1) + u * (6 * d - 3 * v0 - 3 * v1)));
  }
  return out;
}

/**
 * Plans a round of passes.
 *
 * `ball` from `library.createFootball()`. `players`: `[{ figure, x, z, yaw, foot = 0 }]` on level ground; `foot` is
 * the one that plays, 0 right. Each player stands with the other foot ahead and does not walk, so passes have to come
 * and go within 40 degrees of `yaw`. `passes`: `[{ to, kind, hold }]` with the index of the receiver, 'roll' or
 * 'chip', and the seconds the ball rests with the one who plays it. `start`: who has the ball at first.
 *
 * Returns `{ duration, touches, sounds, pose(i, t), apply(t), ballAt(t), turnAt(t), spots }`.
 */
export function planBallPlay({ ball, players, passes, start = 0, begin = 0.4, seed = 1, arrive = BALL_PHYSICS.arrive } = {}) {
  const radius = ball?.userData?.info?.kind === 'football' ? ball.userData.info.radius : null;
  if (!radius) throw new RangeError('planBallPlay: expected a ball from createFootball');
  if (!(players?.length >= 2)) throw new RangeError('planBallPlay: expected two players or more');
  if (!passes?.length) throw new RangeError('planBallPlay: expected at least one pass');
  const people = players.map((p, i) => preparePlayer(p, i, radius));
  const at2 = (p) => [p.x, p.z];

  // Who has the ball when, and how it goes on.
  const touches = [];
  const flights = [];
  let who = start;
  let t = 0;
  let came = null;
  passes.forEach((pass, n) => {
    const me = people[who];
    const other = people[pass.to];
    if (!other || pass.to === who) throw new RangeError(`planBallPlay: pass ${n + 1} has no other player to go to`);
    const r = (k) => hash01(hashSeed(seed, n), k);
    const hold = pass.hold ?? lerp(...BALL_TIMES.hold, r(1));
    if (hold < BALL_TIMES.stop + BALL_TIMES.leave) throw new RangeError(`planBallPlay: pass ${n + 1} needs ${(BALL_TIMES.stop + BALL_TIMES.leave).toFixed(2)} s with the ball`);
    // The pass ends where the foot meets the ball, a little before the spot at which it has stopped it.
    const [a, b] = [at2(me.spot), at2(other.spot)];
    const stop = (0.5 * arrive * BALL_TIMES.stop) / Math.hypot(b[0] - a[0], b[1] - a[1]);
    const way = planPass(a, [b[0] - stop * (b[0] - a[0]), b[1] - stop * (b[1] - a[1])], { kind: pass.kind ?? 'roll', radius, arrive });
    const kick = (n ? t + hold : begin + hold);
    for (const [p, d, word] of [[me, way.dir, 'goes'], [other, way.dir.map((x) => -x), 'comes']]) {
      const off = Math.abs(wrapAngle(Math.atan2(d[0], d[1]) - p.yaw));
      if (off > REACH) throw new RangeError(`planBallPlay: pass ${n + 1} ${word} ${((off * 180) / PI).toFixed(0)} degrees beside the way player ${p.index} looks; 40 are possible`);
    }
    touches.push(makeTouch(me, { came, from: n ? t : -10, kick, way, roll: hold > 2.2 ? lerp(0.030, 0.042, r(2)) * (r(3) < 0.5 ? -1 : 1) : 0, radius, arrive }));
    flights.push({ t0: kick, t1: kick + way.duration, way });
    t = kick + way.duration;
    came = way;
    who = pass.to;
  });
  // The last receiver stops the ball and keeps it.
  touches.push(makeTouch(people[who], { came, from: t, kick: Infinity, way: null, roll: 0, radius, arrive }));
  const duration = t + 1.6;

  const REST = V();
  function ballAt(time, out = V()) {
    const f = flights.find((q) => time >= q.t0 && time < q.t1);
    if (f) return f.way.at(time - f.t0, out);
    const k = touches.find((q) => time < q.kick) ?? touches.at(-1);
    return out.copy(REST).add(k.ballAt(time));
  }
  // It rolls without slipping on the ground, and keeps turning in the air as it was hit.
  const DT = 1 / 240;
  const steps = Math.ceil(duration / DT) + 2;
  const turns = new Float32Array(4 * steps);
  {
    const [p, q] = [ballAt(0), V()];
    const [turn, more, axis] = [Q(), Q(), V()];
    for (let i = 0; i < steps; i++) {
      turns.set([turn.x, turn.y, turn.z, turn.w], 4 * i);
      const time = i * DT;
      ballAt(time + DT, q);
      const f = flights.find((k) => time >= k.t0 && time < k.t1);
      const air = f && f.way.parts.find((k) => time - f.t0 < k.t1)?.kind === 'air';
      const [dx, dz] = [q.x - p.x, q.z - p.z];
      const s = Math.hypot(dx, dz);
      if (s > 1e-9) turn.premultiply(more.setFromAxisAngle(axis.set(dz / s, 0, -dx / s), (s / radius) * (air ? -0.55 : 1))).normalize();
      p.copy(q);
    }
  }
  function turnAt(time, out = Q()) {
    const x = clamp(time / DT, 0, steps - 1.001);
    const i = Math.floor(x);
    _qa.fromArray(turns, 4 * i);
    return out.copy(_qa).slerp(_qb.fromArray(turns, 4 * i + 4), x - i);
  }

  const poseOf = (i, time) => people[i].pose(time, { touches: touches.filter((k) => k.player === people[i]), ballAt, people, duration });
  const sounds = touches.flatMap((k) => [...(k.came ? [{ kind: 'trap', t: k.from, player: k.player.index }] : []), ...(k.way ? [{ kind: k.way.kind === 'chip' ? 'chip' : 'kick', t: k.kick, player: k.player.index }, ...k.way.parts.filter((p) => p.kind === 'air').map((p) => ({ kind: 'bounce', t: k.kick + p.t1, player: null }))] : [])]).sort((a, b) => a.t - b.t);
  const _p = V();
  return Object.freeze({
    kind: 'ball_play', ball, radius, people, touches, flights, duration, sounds: Object.freeze(sounds), spots: people.map((p) => p.spot), ballAt, turnAt,
    pose: (i, time) => clonePose(poseOf(i, time)),
    apply(time) {
      people.forEach((p, i) => p.figure.applyPose(poseOf(i, time)));
      ball.position.copy(ballAt(time, _p));
      turnAt(time, ball.quaternion);
      ball.updateWorldMatrix(false, true);
    },
  });
}
const _qa = Q();
const _qb = Q();
const _c = V();
const _m = V();

/** One stay of the ball with a player: where the ball is, and the way of the ankle `[x, y, z, yaw, pitch]`. */
function makeTouch(me, { came, from, kick, way, roll, radius, arrive }) {
  const { spot, foot, scale: s } = me;
  const H = BALL_TIMES;
  const side = foot ? 1 : -1;
  const incoming = came ? came.dir : [0, 0];
  const leave = kick - H.leave;
  // Rolled a little under the sole while it is held, back and forth across the way.
  const rollFrom = from + H.stop + 0.05;
  const ahead = [Math.sin(me.yaw), Math.cos(me.yaw)];
  const rollAt = (t) => (roll ? roll * Math.sin(PI * clamp((t - rollFrom) / (leave - 0.05 - rollFrom))) ** 2 : 0);
  const ballAt = (t, out = V()) => {
    // The foot takes the last speed out of the ball, which comes to rest at the spot.
    const u = 1 - clamp((t - from) / H.stop);
    const go = came ? -0.5 * arrive * H.stop * u * u : 0;
    const r = rollAt(t);
    return out.set(spot.x + incoming[0] * go + ahead[0] * r, radius, spot.z + incoming[1] * go + ahead[1] * r);
  };
  const solePitch = -SOLE;
  const soleYaw = me.yaw + side * 0.06;
  const under = me.soleAt(soleYaw, solePitch);
  /** Ankle over the ball: the sole just touches it. The foot goes twice as far as the ball that it rolls. */
  const onBall = (t, out) => {
    const c = ballAt(t, _c);
    const mid = ballAt(from, _m);
    const follow = came ? step(t, from - 0.10, from + H.stop + 0.10) : 1;
    const r = rollAt(t);
    // The ball lies under the ball of the foot, a little further back once it has been stopped.
    const reach = lerp(0.108, 0.088, follow) * s;
    out[0] = lerp(mid.x, spot.x, follow) + 2 * r * ahead[0] - Math.sin(soleYaw) * reach;
    out[2] = lerp(mid.z, spot.z, follow) + 2 * r * ahead[1] - Math.cos(soleYaw) * reach;
    out[3] = soleYaw; out[4] = solePitch;
    // While the ball is still coming the sole waits for it at the height at which it will meet it.
    const at = came && t < from ? mid : c;
    let high = 0;
    for (const p of under) {
      const d2 = (p.x + out[0] - at.x) ** 2 + (p.z + out[2] - at.z) ** 2;
      if (d2 < radius * radius) high = Math.max(high, radius + Math.sqrt(radius * radius - d2) - p.y);
    }
    out[1] = high + 0.0010 + (came && t < from ? 0.012 * (1 - step(t, from - 0.10, from)) : 0);
    return out;
  };

  let keys = null;
  let hit = null;
  if (way) {
    const place = ballAt(kick, V());
    hit = me.strike(place, way, radius);
    const dir = way.dir;
    const v = Math.min(3.2, way.speed / BALL_PHYSICS.gain);
    const off = onBall(leave, [0, 0, 0, 0, 0]);
    const chip = way.kind === 'chip';
    const back = 0.26 + 0.035 * way.speed;
    const over = [off[0] - ahead[0] * 0.16 * s, off[1] + 0.02, off[2] - ahead[1] * 0.16 * s];
    keys = [
      { t: leave, p: off },
      { t: kick - H.back, p: [hit.p[0] - dir[0] * back * s, hit.p[1] + 0.055 * s, hit.p[2] - dir[1] * back * s, lerp(soleYaw, hit.p[3], 0.75), hit.p[4] + 0.34] },
      { t: kick, p: hit.p, v: [dir[0] * v, chip ? 0.35 : 0.10, dir[1] * v, 0, chip ? -0.8 : -0.4] },
      { t: kick + H.through, p: [hit.p[0] + dir[0] * v * 0.115, hit.p[1] + (chip ? 0.13 : 0.07) * s, hit.p[2] + dir[1] * v * 0.115, lerp(soleYaw, hit.p[3], 0.9), hit.p[4] - (chip ? 0.22 : 0.10)] },
      { t: kick + H.home, p: me.home },
    ];
    // Off the ball the foot first rises and goes back over it, then down behind it.
    keys.splice(1, 0, { t: leave + 0.26, p: [...over, soleYaw, solePitch * 0.5], v: [-ahead[0] * 0.42, -0.10, -ahead[1] * 0.42, 0, 0.6] });
  }
  const lift = came ? from - H.lift : -20;
  const footAt = (t, out) => {
    if (t < lift || t > kick + H.home) return null;
    if (came && t < from - 0.10) {
      // Up from the ground and over the place where the ball will come.
      const goal = onBall(from - 0.10, [0, 0, 0, 0, 0]);
      const arch = 0.03 * s * Math.sin(PI * step(t, lift, from - 0.10)) ** 2;
      track([{ t: lift, p: me.home }, { t: from - 0.10, p: goal }], t, out);
      out[1] += arch;
      return out;
    }
    if (t <= leave || !keys) return onBall(t, out);
    track(keys, t, out);
    // Neither toe nor heel goes into the ground, whatever the foot is tilted by.
    const need = me.clear(out[4]) + 0.004 * Math.min(1, (kick + H.home - t) / 0.2);
    const over = out[1] - need;
    out[1] = need + 0.5 * (over + Math.hypot(over, 0.012)) - 0.006 * step(t, kick + 0.4, kick + H.home);
    return out;
  };
  return { player: me, came, from, kick, way, leave, lift, hit, ballAt, footAt, over: kick + H.home, radius };
}

/** Stance, strike and body of one player. */
function preparePlayer({ figure, x, z, yaw = 0, foot = 0, base = null }, index, radius) {
  if (foot !== 0 && foot !== 1) throw new RangeError('planBallPlay: "foot" must be 0 or 1');
  const s = figure.dims.scale;
  const side = foot ? 1 : -1;
  const [sn, cs] = [Math.sin(yaw), Math.cos(yaw)];
  const world = (fwd, out, y = 0) => V(x + sn * fwd + cs * side * out, y, z + cs * fwd - sn * side * out);
  const ankle = figure.dims.ankle;
  // The standing foot is ahead beside the ball, the playing foot behind.
  const ready = base ? clonePose(base) : figure.restPose({ x, y: 0, z, yaw });
  const other = 1 - foot;
  const stand = world(0.17 * s, -0.095 * s);
  const behind = world(-0.12 * s, 0.115 * s);
  ready.feet[other] = { ...ready.feet[other], pos: [stand.x, 0, stand.z], yaw: yaw - side * 0.10, pitch: 0, toeBend: 0, planted: true };
  ready.feet[foot] = { ...ready.feet[foot], pos: [behind.x, 0, behind.z], yaw: yaw + side * 0.22, pitch: 0, toeBend: 0, planted: true };
  const spot = world(0.36 * s, 0.115 * s, radius);
  const home = [behind.x, ankle, behind.z, yaw + side * 0.22, 0];
  figure.applyPose(ready);
  const cloud = shoeCloud(figure, foot);
  // The underside alone, thinned to the points that can touch a ball.
  const seen = new Set();
  const bottom = cloud.filter((p) => { const k = [p.x, p.y, p.z].map((v) => Math.round(v / 0.004)).join(); return p.y < -0.055 * s && !seen.has(k) && seen.add(k); });
  const soleAt = (turn, pitch) => { const q = footTurn(turn, pitch); return bottom.map((p) => p.clone().applyQuaternion(q)); };
  const ends = [...bottom].sort((a, b) => a.z - b.z);
  const tips = [...ends.slice(0, 12), ...ends.slice(-40)];
  /** Height of the ankle at which a tilted shoe just stands on the ground. */
  const clear = (pitch) => { let h = ankle; for (const p of tips) h = Math.max(h, -(p.y * Math.cos(pitch) - p.z * Math.sin(pitch))); return h; };

  /** Ankle at the moment of the kick: the shoe moved along the way of the pass until it just touches the ball. */
  function strike(ball, way) {
    const dir = way.dir;
    // Counted on from the way the player faces, or the foot spins once around on its way home.
    const bearing = Math.atan2(dir[0], dir[1]);
    const head = bearing + 2 * PI * Math.round((yaw - bearing) / (2 * PI));
    const chip = way.kind === 'chip';
    // Inside of the foot for a pass along the ground, the toe under the ball for a chip.
    const turn = head + side * (chip ? 0.10 : 1.05);
    const pitch = chip ? 0.10 : -0.05;
    const q = footTurn(turn, pitch);
    const points = cloud.map((p) => p.clone().applyQuaternion(q));
    // The trouser leg over the ankle keeps out of the ball as well.
    for (const h of [0, 0.03, 0.06]) for (let k = 0; k < 16; k++) points.push(V(0.0455 * s * Math.cos((k * PI) / 8), h * s, 0.0455 * s * Math.sin((k * PI) / 8)));
    const high = clear(pitch) + (chip ? 0.016 : 0.045 * s);
    const across = chip ? 0 : -side * 0.045 * s; // the hollow of the foot meets the ball, not the heel
    const at = V();
    let d = 0.05;
    for (let k = 0; k < 40; k++) {
      at.set(ball.x - dir[0] * d + dir[1] * across * -1, high, ball.z - dir[1] * d + dir[0] * across);
      let gap = Infinity;
      for (const p of points) gap = Math.min(gap, Math.hypot(p.x + at.x - ball.x, p.y + at.y - ball.y, p.z + at.z - ball.z) - radius);
      if (Math.abs(gap - 0.001) < 1e-5) break;
      d += 0.9 * (0.001 - gap);
    }
    return { p: [at.x, at.y, at.z, turn, pitch], d };
  }

  // Arms hang from the trunk and follow it; in a kick they balance.
  const frames = createBodyFrames();
  evalBodyFrames(figure, ready, frames);
  const inverse = frames.thoraxQ.clone().invert();
  const hang = [0, 1].map((h) => V(...ready.hands[h].pos).sub(frames.thorax).applyQuaternion(inverse));
  const buffer = createPoseBuffer();
  const GAZE = Array.from({ length: 15 }, (_, i) => 0.06 + 0.04 * (i - 7));
  const LOOK = [-0.14, -0.07, 0, 0.07, 0.14];
  const reach = figure.dims.legReach * 0.988;
  const hipX = 0.092 * s;
  const a5 = [0, 0, 0, 0, 0];

  /** How much of the weight is over the standing foot, and the swing of a kick: back, then through. */
  function effort(touches, t) {
    let [weight, wind, thru, on, arms] = [0, 0, 0, 0, 0];
    for (const k of touches) {
      const a = k.came ? step(t, k.lift - 0.30, k.lift + 0.22) : 1;
      const b = k.way ? 1 - step(t, k.kick + 0.40, k.over + 0.15) : 1;
      weight = Math.max(weight, Math.min(a, b));
      if (k.came || k.way) on = Math.max(on, Math.min(k.came ? step(t, k.lift, k.from) : 1, k.way ? 1 - step(t, k.leave, k.leave + 0.4) : 1));
      if (k.way) {
        wind = Math.max(wind, step(t, k.kick - 0.72, k.kick - 0.28) * (1 - step(t, k.kick - 0.26, k.kick + 0.10)));
        // The arms swing out with the leg and sink back slowly.
        arms = Math.max(arms, step(t, k.kick - 0.34, k.kick + 0.26) * (1 - step(t, k.kick + 0.30, k.kick + 1.35)));
        thru = Math.max(thru, step(t, k.kick - 0.24, k.kick + 0.14) * (1 - step(t, k.kick + 0.20, k.kick + 0.85)));
      }
    }
    return { weight, wind, thru, on, arms };
  }
  const swingOf = (touches, t, out) => { for (const k of touches) { const f = k.footAt(t, out); if (f) return f; } return null; };
  const phase = hash01(hashSeed(figure.name ?? index, 'ball'), 1);

  /** Pelvis over the feet: place, and the height that both legs allow. */
  function pelvis(touches, t) {
    const e = effort(touches, t);
    const sway = 0.018 * s * Math.sin(2 * PI * (t / 3.1 + phase)) * (1 - e.weight);
    // From between the feet to above the standing one.
    const fwd = lerp(0.025, 0.115, e.weight) * s + 0.03 * s * (e.thru - e.wind);
    const out = lerp(0.01, -0.070, e.weight) * s + sway;
    const c = world(fwd, out);
    let high = Infinity;
    const foot0 = [ready.feet[other].pos[0], ankle, ready.feet[other].pos[2]];
    const foot1 = swingOf(touches, t, a5) ?? home;
    for (const [h, p] of [[other, foot0], [foot, foot1]]) {
      const k = (h ? 1 : -1) * hipX;
      const [hx, hz] = [c.x + cs * k, c.z - sn * k];
      const d = Math.hypot(p[0] - hx, p[2] - hz);
      high = Math.min(high, p[1] + Math.sqrt(Math.max(0.05, reach * reach - d * d)));
    }
    return { fwd, out, high };
  }

  function pose(t, { touches, ballAt, people }) {
    const p = copyPose(buffer, ready);
    const e = effort(touches, t);
    const swing = swingOf(touches, t, [0, 0, 0, 0, 0]);
    if (swing) {
      const f = p.feet[foot];
      f.pos[0] = swing[0]; f.pos[1] = swing[1] - ankle; f.pos[2] = swing[2];
      f.yaw = swing[3]; f.pitch = swing[4]; f.toeBend = 0; f.planted = false; f.rocker = 0;
      f.anklePos = [swing[0], swing[1], swing[2]];
    }
    // The height is the lowest that is needed around this moment, so that the pelvis goes smoothly.
    let [fwd, out, high] = [0, 0, 0];
    for (const d of LOOK) {
      let low = Infinity;
      for (const g of [-0.08, 0, 0.08]) low = Math.min(low, pelvis(touches, t + d + g).high);
      const q = pelvis(touches, t + d);
      fwd += q.fwd / LOOK.length;
      out += q.out / LOOK.length;
      high += low / LOOK.length;
    }
    p.hips.dx = side * out;
    p.hips.dz = fwd;
    p.hips.dy = Math.min(high - 0.004, figure.dims.hipRest - 0.012 * s * e.weight);
    p.hips.yaw += side * (0.20 * e.wind - 0.20 * e.thru);
    p.hips.roll += -side * 0.035 * e.on;
    p.spine.pitch += 0.05 + 0.05 * e.weight + 0.07 * e.wind - 0.08 * e.thru;
    p.spine.yaw += -side * (0.24 * e.wind - 0.27 * e.thru);
    p.spine.roll += side * (0.045 * e.weight + 0.03 * e.thru);
    const breath = Math.sin((2 * PI * t) / 3.4 + 6 * phase);
    p.chestLift += 0.004 * s * breath;
    if (p.spineDistribution) for (const [k, v] of [['pitch', p.spine.pitch - ready.spine.pitch], ['yaw', p.spine.yaw - ready.spine.yaw], ['roll', p.spine.roll - ready.spine.roll]]) {
      p.spineDistribution.lumbar[k] += 0.4 * v;
      p.spineDistribution.thoracic[k] += 0.6 * v;
    }
    // Eyes on the ball; before a pass they go to the one who gets it, and back.
    const at = V();
    const eye = V();
    for (const d of GAZE) at.addScaledVector(ballAt(t + d, eye), 1 / GAZE.length);
    for (const k of touches) if (k.way) {
      const w = 0.7 * step(t, k.kick - 1.45, k.kick - 0.85) * (1 - step(t, k.kick - 0.80, k.kick - 0.20));
      if (w > 0) { const goal = people.find((q) => Math.hypot(q.spot.x - k.way.at(k.way.duration, eye).x, q.spot.z - eye.z) < 0.05); if (goal) at.lerp(eye.set(goal.x, 1.2 * goal.scale, goal.z), w); }
    }
    const [dx, dz] = [at.x - x, at.z - z];
    const level = Math.max(0.35, Math.hypot(dx, dz));
    const turn = wrapAngle(Math.atan2(dx, dz) - yaw);
    const look = clamp(turn, -1.2, 1.2) * clamp(Math.hypot(dx, dz) / 0.5, 0, 1);
    p.spine.yaw += 0.18 * look;
    p.head.yaw += clamp(0.62 * look, -0.75, 0.75);
    p.head.pitch += clamp(0.6 * Math.atan2(1.55 * s - at.y, level) - 0.35 * p.spine.pitch, -0.1, 0.55);

    evalBodyFrames(figure, p, frames);
    let [wind, thru] = [0, 0];
    for (const d of LOOK) { const k = effort(touches, t + 1.3 * d); wind += k.wind / LOOK.length; thru += k.arms / LOOK.length; }
    for (const h of [0, 1]) {
      const same = h === foot;
      const o = h ? 1 : -1;
      const v = V().copy(hang[h]);
      // Out a little with the weight on one leg; the arm across from the playing foot comes ahead with it.
      v.x += o * s * (0.05 * e.weight + (same ? 0.05 : 0.08) * Math.max(wind, thru));
      v.y += s * (0.03 * e.weight + 0.05 * Math.max(wind, thru));
      v.z += s * (0.05 * e.weight + (same ? 0.12 * wind - 0.13 * thru : -0.07 * wind + 0.19 * thru));
      writeKey(p.hands[h], { ref: 'thorax', pos: v.toArray(), quat: null, hold: 0, swivel: ready.hands[h].swivel ?? 0, carry: 0, roll: 0, floor: null, shape: ready.hands[h].shape }, frames);
    }
    return p;
  }
  return { index, figure, x, z, yaw, foot, scale: s, spot, home, ready, strike, soleAt, clear, pose };
}

// ── Audit ────────────────────────────────────────────────────────────────────

/** Limits of `auditBallPlay()`. E: own estimate. */
export const BALL_PLAY_LIMITS = Object.freeze({
  into: 0.003, // m a shoe or a leg may press into the ball; a football gives more than that
  onBall: 0.004, // m between sole and ball while it is held, and between shoe and ball at the kick
  ground: 0.003, // m a shoe may go under the ground
  slip: 0.0008, // m a standing foot may move in a frame
  balance: 0.13, // m of a person of 1.77 m from the pelvis to the standing foot while the other one is in the air, E
  turn: 0.03, // share by which rolling and way may differ
  gain: 0.05, // m/s a ball may gain that nobody touches
});

/**
 * Measures ball play frame by frame from what is posed: shoes and legs against the ball and the ground, the sole on
 * the ball while it is held, the kick that reaches it, standing feet that stay, balance, and a ball that rolls as far
 * as it turns, slows down by itself and never jumps. `observe(t)` may replace `plan.apply`. Returns
 * `{ ok, violations, checked, worst }`.
 */
export function auditBallPlay(plan, { fps = 60, from = 0, to = plan.duration, observe = null } = {}) {
  const { ball, radius, people, touches, flights } = plan;
  const L = BALL_PLAY_LIMITS;
  const violations = new Map();
  const worst = { into: 0, onBall: 0, kick: 0, ground: 0, slip: 0, balance: 0, turn: 0 };
  const checked = { frames: 0, held: 0, kicks: 0, stops: 0, near: 0, rolled: 0 };
  const add = (code, t, value, limit, message) => {
    const twin = violations.get(code);
    if (!twin) violations.set(code, { code, at: t, value, limit, count: 1, message });
    else { twin.count++; if (Math.abs(value - limit) > Math.abs(twin.value - limit)) Object.assign(twin, { at: t, value, message }); }
  };
  const apply = observe ?? ((t) => plan.apply(t));
  const clouds = people.map((p) => [0, 1].map((f) => shoeCloud(p.figure, f)));
  const c = V();
  const q = V();
  const turn = Q();
  const read = (i, f) => {
    // Least distance of a shoe to the ball, and its lowest point.
    const { end } = people[i].figure.legs[f];
    end.getWorldPosition(c);
    end.getWorldQuaternion(turn);
    const near = c.distanceTo(ball.position) < 0.45;
    let gap = Infinity;
    let low = Infinity;
    for (const p of clouds[i][f]) {
      q.copy(p).applyQuaternion(turn).add(c);
      low = Math.min(low, q.y);
      if (near) gap = Math.min(gap, q.distanceTo(ball.position) - radius);
    }
    return { gap, low };
  };
  const name = (i) => people[i].figure.name ?? `player ${i}`;
  const settle = (t) => { apply(t); for (const p of people) p.figure.root.updateWorldMatrix(true, true); };
  const last = { t: null, ball: V(), turn: Q(), speed: null, feet: people.map(() => [V(), V()]) };
  const planted = people.map(() => [true, true]);
  const fastest = 0.2 + 1.05 * Math.max(...flights.map((k) => k.way.speed));
  for (let f = Math.ceil(from * fps); f <= Math.floor(to * fps); f++) {
    const t = f / fps;
    settle(t);
    checked.frames++;
    const flight = flights.find((k) => t >= k.t0 && t < k.t1) ?? null;
    const hold = touches.find((k) => t >= k.from && t < k.leave) ?? null;
    people.forEach((p, i) => {
      const { figure } = p;
      const s = figure.dims.scale;
      for (const side of [0, 1]) {
        const { gap, low } = read(i, side);
        const say = `${name(i)}: the ${side ? 'left' : 'right'} shoe`;
        if (gap < 0.3) checked.near++;
        worst.into = Math.max(worst.into, -gap);
        worst.ground = Math.max(worst.ground, -low);
        if (gap < -L.into) add('SHOE_IN_BALL', t, gap, -L.into, `${say} is ${(-1000 * gap).toFixed(1)} mm inside the ball at ${t.toFixed(2)} s`);
        if (low < -L.ground) add('SHOE_UNDER_GROUND', t, low, -L.ground, `${say} is ${(-1000 * low).toFixed(1)} mm under the ground at ${t.toFixed(2)} s`);
        if (hold?.player === p && side === p.foot) {
          checked.held++;
          worst.onBall = Math.max(worst.onBall, gap);
          if (gap > L.onBall) add('SOLE_OFF_BALL', t, gap, L.onBall, `${say} is ${(1000 * gap).toFixed(1)} mm off the ball that it holds at ${t.toFixed(2)} s`);
        }
        // The shin, with its trousers.
        const leg = figure.legs[side];
        const knee = _v1.copy(leg.mid).applyMatrix4(figure.body.matrixWorld);
        leg.end.getWorldPosition(c);
        const way = _v2.copy(knee).sub(c);
        const u = clamp(_v3.copy(ball.position).sub(c).dot(way) / way.lengthSq(), 0.2, 1);
        const room = _v3.copy(c).addScaledVector(way, u).distanceTo(ball.position) - radius - lerp(0.040, 0.060, u) * s;
        if (room < -L.into) add('LEG_IN_BALL', t, room, -L.into, `${name(i)}: a shin is ${(-1000 * room).toFixed(1)} mm inside the ball at ${t.toFixed(2)} s`);
        const pose = figure.pose.feet[side];
        const stands = pose.planted && planted[i][side];
        if (last.t !== null && stands) {
          const move = c.distanceTo(last.feet[i][side]);
          worst.slip = Math.max(worst.slip, move);
          if (move > L.slip) add('FOOT_SLIPS', t, move, L.slip, `${name(i)}: a standing foot moves ${(1000 * move).toFixed(1)} mm in a frame at ${t.toFixed(2)} s`);
        }
        planted[i][side] = Boolean(pose.planted);
        last.feet[i][side].copy(c);
      }
      const up = figure.pose.feet[p.foot];
      if (!up.planted && up.anklePos && up.anklePos[1] > 0.16 * s) {
        const at = last.feet[i][1 - p.foot];
        figure.pelvis?.getWorldPosition?.(c) ?? figure.body.localToWorld(c.set(figure.pose.hips.dx, figure.pose.hips.dy, figure.pose.hips.dz));
        const off = Math.hypot(c.x - at.x, c.z - at.z) / s;
        worst.balance = Math.max(worst.balance, off);
        if (off > L.balance) add('OFF_BALANCE', t, off, L.balance, `${name(i)} stands on one leg with the pelvis ${(100 * off).toFixed(0)} cm beside the foot at ${t.toFixed(2)} s`);
      }
    });
    // The ball: on the ground unless it flies, turning as far as it goes, and faster only when it is played.
    const over = ball.position.y - radius;
    const part = flight?.way.parts.find((k) => t - flight.t0 < k.t1) ?? null;
    if (over < -0.001 || (over > 0.001 && part?.kind !== 'air')) add('BALL_OFF_GROUND', t, over, 0.001, `the ball is ${(1000 * over).toFixed(1)} mm ${over < 0 ? 'under' : 'over'} the ground at ${t.toFixed(2)} s`);
    if (last.t !== null) {
      const [dx, dz] = [ball.position.x - last.ball.x, ball.position.z - last.ball.z];
      const way = Math.hypot(dx, dz);
      const speed = way * fps;
      const played = touches.some((k) => (t > k.from - 2 / fps && t < k.kick + 2.5 / fps));
      if (speed > fastest) add('BALL_JUMPS', t, speed, fastest, `the ball goes ${way.toFixed(2)} m in a frame at ${t.toFixed(2)} s`);
      if (!played && last.speed !== null && speed > last.speed + L.gain) add('BALL_SPEEDS_UP', t, speed - last.speed, L.gain, `the ball gains ${(speed - last.speed).toFixed(2)} m/s at ${t.toFixed(2)} s and nobody plays it`);
      last.speed = speed;
      if (part?.kind !== 'air' && t - 1 / fps > (flight?.t0 ?? -1) && way > 0.002) {
        const angle = 2 * Math.acos(Math.min(1, Math.abs(turn.copy(last.turn).invert().premultiply(ball.quaternion).w)));
        const off = Math.abs(angle * radius - way) / way;
        const before = flight ? flight.way.parts.find((k) => t - 1 / fps - flight.t0 < k.t1)?.kind : 'roll';
        if (before !== 'air') {
          checked.rolled++;
          worst.turn = Math.max(worst.turn, off);
          if (off > L.turn) add('BALL_SLIDES', t, off, L.turn, `the ball turns ${(100 * off).toFixed(0)} percent more or less than it rolls at ${t.toFixed(2)} s`);
        }
      }
    }
    last.t = t;
    last.ball.copy(ball.position);
    last.turn.copy(ball.quaternion);
  }
  // The very moments of stop and kick, between the frames.
  for (const k of touches) for (const [t, code, word] of [[k.came ? k.from : NaN, 'STOP_MISSES', 'stops'], [k.kick, 'KICK_MISSES', 'kicks']]) {
    if (!(t >= from && t <= to)) continue;
    settle(t);
    const i = people.indexOf(k.player);
    const { gap } = read(i, k.player.foot);
    if (word === 'kicks') checked.kicks++; else checked.stops++;
    worst.kick = Math.max(worst.kick, Math.abs(gap));
    if (!(Math.abs(gap) <= L.onBall)) add(code, t, gap, L.onBall, `${name(i)} ${word} the ball at ${t.toFixed(2)} s with the shoe ${gap < 1 ? `${(1000 * gap).toFixed(1)} mm` : 'far'} off it`);
  }
  if (!checked.kicks && !checked.held) add('NOTHING_CHECKED', null, 0, 1, 'nobody plays the ball in the checked time');
  return { ok: violations.size === 0, violations: [...violations.values()], checked, worst };
}
const _v1 = V();
const _v2 = V();
const _v3 = V();
