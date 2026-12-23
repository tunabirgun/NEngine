/**
 * NEngine Backgammon
 *
 * Two people play a legal game. The rules, the dice and the choice of moves are plain functions of a seed. One path
 * of the playing hand drives everything: dice and checkers lie on the board, are held between thumb and forefinger or
 * roll in the hand; body and eyes follow. The plan is a function of time in seconds and may be sampled in any order.
 */

import * as T from '../core/three.js';
import { clamp, hash01, hashSeed, lerp } from '../core/math.js';
import { minJerk } from '../kinematics/springs.js';
import { BACKGAMMON_BAR as BAR, DIE_FACES, readDie } from '../library/board_games.js';
import { blendHandShape, clonePose, resolveHandShape } from './figures.js';
import { restClothes } from './clothing.js';
import { createPoseBuffer } from './pose_schema.js';
import { fitCylinderGrasp } from './hand_grasp.js';
import { createHandFrame, createHandJoints, readHandShape, solveHandFrame } from './hand_model.js';
import { HAND_POSES } from './hand_poses.js';
import { fitDiscGrasp } from './disc_grasp.js';
import { armAngles, copyPose, tryPoses, wristStrain } from './prop_choreography.js';

const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const Q = () => new T.Quaternion();
const PI = Math.PI;
const UP = V(0, 1, 0);
const _m4 = new T.Matrix4();
const _h = V();
const lying = (n, yaw) => Q().setFromAxisAngle(UP, yaw).multiply(DIE_FACES[n]);
/** Height of the middle of a die of any turn that touches the ground with its lowest corner, for an edge of 1. */
const standing = (q) => { const e = _m4.makeRotationFromQuaternion(q).elements; return (Math.abs(e[1]) + Math.abs(e[5]) + Math.abs(e[9])) / 2; };
const step = (t, a, b) => minJerk(clamp((t - a) / (b - a)));

// ── Rules ────────────────────────────────────────────────────────────────────

/** Pips to go of the fifteen checkers of each player at the start. */
export const BACKGAMMON_START = Object.freeze([24, 24, 13, 13, 13, 13, 13, 8, 8, 8, 6, 6, 6, 6, 6]);

const count = (list, v) => list.reduce((n, p) => n + (p === v), 0);

/** One step by the rules, or null: `[from, to, hits]` in pips to go of the player. */
function stepOf(men, player, from, die) {
  const own = men[player];
  const to = from - die;
  if (to < 1 || !own.includes(from) || (from !== BAR && own.includes(BAR))) return null;
  const there = count(men[1 - player], 25 - to);
  return there > 1 ? null : [from, to, there === 1];
}
function play(men, player, [from, to, hits]) {
  const next = men.map((m) => [...m]);
  next[player][next[player].indexOf(from)] = to;
  if (hits) next[1 - player][next[1 - player].indexOf(25 - to)] = BAR;
  return next;
}

/**
 * All ways to play a throw: lists of steps `[from, to, hits]`. As many dice as possible have to be played, and the
 * higher one if only one of them can be. Bearing off is not part of it.
 */
export function legalPlays(men, player, [a, b]) {
  const found = [];
  const walk = (board, left, done) => {
    let stuck = true;
    for (const die of new Set(left)) for (const from of new Set(board[player])) {
      const s = stepOf(board, player, from, die);
      if (!s) continue;
      stuck = false;
      const rest = [...left];
      rest.splice(rest.indexOf(die), 1);
      walk(play(board, player, s), rest, [...done, s]);
    }
    if (stuck || !left.length) found.push(done);
  };
  walk(men, a === b ? [a, a, a, a] : [a, b], []);
  const most = Math.max(...found.map((f) => f.length));
  let plays = found.filter((f) => f.length === most);
  if (most === 1 && a !== b) {
    const high = plays.filter(([s]) => s[0] - s[1] === Math.max(a, b));
    if (high.length) plays = high;
  }
  const seen = new Set();
  return plays.filter((p) => { const key = p.map((s) => s.join()).join(';'); return !seen.has(key) && seen.add(key); });
}

/** Seeded game: `{ start, turns: [{ player, dice, steps }] }`. It ends early when a player could bear off. */
export function playBackgammon({ seed = 1, turns = 6, first = 0, start = [BACKGAMMON_START, BACKGAMMON_START] } = {}) {
  let men = start.map((m) => [...m]);
  const out = [];
  for (let i = 0, player = first; i < turns; i++, player = 1 - player) {
    const r = (k) => hash01(hashSeed(seed, i), k);
    if (men[player].every((p) => p <= 6)) break;
    const dice = [1 + Math.floor(6 * r(1)), 1 + Math.floor(6 * r(2))];
    if (i === 0 && dice[0] === dice[1]) dice[1] = 1 + (dice[1] % 6); // the first throw is never a double
    const plays = legalPlays(men, player, dice);
    let best = null;
    plays.forEach((steps, k) => {
      const after = steps.reduce((m, s) => play(m, player, s), men);
      const own = after[player];
      const points = new Set(own.filter((p) => p < BAR && count(own, p) > 1)).size;
      const blots = own.filter((p) => p < BAR && count(own, p) === 1).length;
      const score = 1.4 * steps.filter((s) => s[2]).length + points - 0.8 * blots + 0.5 * hash01(hashSeed(seed, i, k), 3);
      if (!best || score > best.score) best = { score, steps };
    });
    out.push(Object.freeze({ player, dice: Object.freeze(dice), steps: Object.freeze(best.steps.map((s) => Object.freeze([...s]))) }));
    men = best.steps.reduce((m, s) => play(m, player, s), men);
  }
  return Object.freeze({ start: Object.freeze(start.map((m) => Object.freeze([...m]))), turns: Object.freeze(out) });
}

/** Replays a game by the rules. Returns `{ ok, reason, boards }`, a board per turn and the first one. */
export function replayBackgammon({ start = [BACKGAMMON_START, BACKGAMMON_START], turns }) {
  let men = start.map((m) => [...m]);
  const boards = [men];
  const no = (i, text) => ({ ok: false, reason: `turn ${i + 1}: ${text}`, boards });
  for (const m of men) if (m.length !== 15 || m.some((p) => !(p >= 1 && p <= BAR))) return { ok: false, reason: 'fifteen checkers on 1 to 25 are needed for each player', boards };
  for (const p of men[0]) if (p < BAR && men[1].includes(25 - p)) return { ok: false, reason: `both players stand on ${p}`, boards };
  for (const [i, turn] of turns.entries()) {
    const { player, dice, steps } = turn;
    if (i && turns[i - 1].player === player) return no(i, 'the same player twice');
    if (dice.some((d) => !(Number.isInteger(d) && d >= 1 && d <= 6))) return no(i, `there is no throw ${dice.join('-')}`);
    const left = dice[0] === dice[1] ? [dice[0], dice[0], dice[0], dice[0]] : [...dice];
    const before = men;
    for (const [from, to, hits] of steps) {
      const at = left.indexOf(from - to);
      if (at < 0) return no(i, `${from} to ${to} is not on the dice`);
      if (!men[player].includes(from)) return no(i, `no checker on ${from}`);
      if (from !== BAR && men[player].includes(BAR)) return no(i, 'a checker waits on the bar');
      const s = stepOf(men, player, from, from - to);
      if (!s) return no(i, `${to} is closed`);
      if (s[2] !== Boolean(hits)) return no(i, `a hit on ${to} is told wrongly`);
      left.splice(at, 1);
      men = play(men, player, s);
    }
    const most = legalPlays(before, player, dice);
    if (steps.length < most[0].length) return no(i, 'part of the throw is not played');
    if (steps.length === 1 && most[0].length === 1 && dice[0] !== dice[1] && !most.some(([s]) => s[0] - s[1] === steps[0][0] - steps[0][1])) return no(i, 'the higher number has to be played');
    boards.push(men);
  }
  return { ok: true, reason: null, boards };
}

// ── Plan ─────────────────────────────────────────────────────────────────────

/** Times of handling in seconds. E: own estimates, held inside the motion envelope by the suite. */
export const BACKGAMMON_TIMES = Object.freeze({ reach: 1.05, close: 0.16, tuck: 0.36, next: 0.42, gather: 0.55, shake: [0.75, 1.35], swing: 0.30, roll: 0.95, watch: 0.7, think: [0.5, 2.0], go: 0.62, carry: 0.50, let: 0.16, between: 0.10, back: 1.05, pause: [0.25, 0.9] });

/** Ways to hold a checker that are tried for each player: fall, roll and turn of the hand in degrees. */
const GRIPS = [35, 50].flatMap((fall) => [-20, 0, 20].flatMap((roll) => [15, 30, 45].map((turn) => [fall, roll, turn])));
/** Share of the length of the arm that a reach may take before the trunk helps, and how far the trunk turns and tilts with it. */
const NEAR = 0.92;
const TURN = 0.3;
const TILT = 0.22;
const SWIVELS = [-0.1, 0.05, 0.2];
const FIST = 0.0118; // m radius of the room for two dice in the closed hand

/** Rest places of the dice for a throw: on the free strip of the half to the right of the thrower, well apart. */
function restingPlaces(info, player, key, turnTo) {
  const s = player ? -1 : 1;
  const r = (k) => hash01(key, k);
  const mid = info.bar / 2 + 0.5 * info.half;
  const gap = lerp(0.038, 0.056, r(1));
  const lean = lerp(-0.5, 0.5, r(2));
  const at = [mid + lerp(-0.030, 0.035, r(3)), lerp(-0.010, 0.010, r(4))];
  return [-1, 1].map((k, n) => {
    const x = at[0] + 0.5 * k * gap * Math.cos(lean);
    const z = clamp(at[1] + 0.5 * k * gap * Math.sin(lean), -0.018, 0.018);
    return Object.freeze({ x: s * x, z: s * z, yaw: turnTo + lerp(-0.35, 0.35, r(5 + n)) + (PI / 2) * Math.floor(4 * r(7 + n)) });
  });
}

/**
 * Plans a game on `set` (from `library.createBackgammonSet()`).
 *
 * `players`: two of `{ figure, base, hand = 0 }` that sit at a table, player 0 at +Z of the board and player 1 at -Z;
 * `base` is the seated pose. The set lies on the table: its own ground is the table top. `game` from
 * `playBackgammon()` or an own one. `pace` above 1 is slower. `begin`: when the first hand sets out.
 *
 * Returns `{ duration, turns, sounds, pose(player, t, base), apply(t, bases), hand(player, t), focus(t) }`. `apply(t)`
 * poses both figures and places dice and checkers. Give `bases` to lay the game over an idle or a talk.
 */
export function planBackgammon({ set, players, game = playBackgammon(), seed = 1, pace = 1, begin = 1.0 } = {}) {
  const info = set?.userData?.info;
  if (info?.kind !== 'backgammon') throw new RangeError('planBackgammon: expected a set from createBackgammonSet');
  if (players?.length !== 2 || !(pace > 0)) throw new RangeError('planBackgammon: expected two players and a positive pace');
  const warnings = [];
  for (const { figure } of players) {
    if (!figure?.arms?.[0]?.rig?.articulated) {
      throw new RangeError(`planBackgammon: "${figure?.name || 'figure'}" needs createFigure(..., { hands: 'articulated', upperBody: 'articulated' })`);
    }
    if (!figure.dims?.articulated) {
      warnings.push(`${figure.name || 'figure'}: wrists bend further without createFigure(..., { upperBody: 'articulated' })`);
    }
  }
  const check = replayBackgammon(game);
  if (!check.ok) throw new RangeError(`planBackgammon: ${check.reason}`);
  const { api } = set.userData;
  const { deck, thickness: thick, cube } = info;
  const H = BACKGAMMON_TIMES;
  const stage = players[0].figure.root.parent;
  stage?.updateWorldMatrix(true, false);
  set.updateWorldMatrix(true, false);
  const toStage = (stage ? stage.matrixWorld.clone().invert() : new T.Matrix4()).multiply(set.matrixWorld);
  const turnStage = Q().setFromRotationMatrix(toStage);
  const fromStage = toStage.clone().invert();

  const memo = Array.from({ length: 6 }, () => ({ path: null, player: -1, time: NaN, shape: null }));
  let turnOfMemo = 0;

  const people = players.map(({ figure, base, hand = 0 }, player) => tryPoses(figure, () => preparePlayer({ figure, base, hand, player, info, toStage, turnStage, fromStage, spot: api.spot })));

  // Checkers: piles know their order, the last one on is the first one off.
  const pieces = [];
  const piles = new Map();
  const pileOf = (player, pip) => {
    const k = pip === BAR ? `bar.${player}` : `${player ? 25 - pip : pip}`;
    if (!piles.has(k)) piles.set(k, []);
    return piles.get(k);
  };
  for (const player of [0, 1]) for (const pip of game.start[player]) {
    const pile = pileOf(player, pip);
    pieces.push({ player, home: Object.freeze(api.spot(player, pip, pile.length)), moves: [] });
    pile.push(pieces.length - 1);
  }
  const placeNow = (id) => pieces[id].moves.at(-1)?.b ?? pieces[id].home;
  const lifted = (p, y) => [p[0], p[1] + y, p[2]];

  const sounds = [];
  const paths = [[], []];
  const rolls = [];
  let t = begin;
  game.turns.forEach((turn, i) => {
    const { player } = turn;
    const me = people[player];
    const key = hashSeed(seed, 'turn', i);
    const r = (k) => hash01(key, k);
    const k = pace * lerp(0.93, 1.08, r(1));
    const span = ([a, b], q) => pace * lerp(a, b, r(q));
    const s = player ? -1 : 1;
    const before = rolls.at(-1) ?? { to: restingPlaces(info, 1 - player, hashSeed(seed, 'dice'), me.square), faces: [1 + Math.floor(6 * r(11)), 1 + Math.floor(6 * r(12))] };
    const next = game.turns[i + 1] ? people[game.turns[i + 1].player] : people[1 - player];
    const lie = (d) => [d.x, deck + cube / 2, d.z];
    const order = s * before.to[0].z > s * before.to[1].z ? [0, 1] : [1, 0]; // the nearer one first
    const from = before.to.map(lie);
    // How the hand is turned so that its tips meet two faces of a die.
    const twist = before.to.map((d) => { const a = d.yaw - me.square; return a - (PI / 2) * Math.round(a / (PI / 2)); });
    const keys = [];
    const grips = [];
    const path = { from: t, to: Infinity, on: t + 0.7 * H.reach, off: Infinity, keys, grips };
    paths[player].push(path);
    const put = (time, pos, q, extra = {}) => keys.push({ t: time, pos, q, ...extra });
    const grab = (a, b, shape) => grips.push({ a, b, shape });
    const start = t;
    put(start, me.rest, me.restQ);
    let c = start + H.reach * k;
    put(c, from[order[0]], me.dieQ(twist[order[0]]), { hop: 0.068, land: true, rise: true });
    grab(start + 0.15, c - 0.05, me.die.open);
    const takes = [];
    takes[order[0]] = c + H.close;
    grab(c, c + H.close, me.die.shape);
    put(c + H.close + 0.02, from[order[0]], me.dieQ(twist[order[0]]));
    c += H.close + 0.02;
    grab(c + 0.02, c + H.next * k - 0.02, me.pocket.open);
    c += H.next * k;
    put(c, from[order[1]], me.dieQ(twist[order[1]]), { hop: 0.026, land: true, rise: true });
    takes[order[1]] = c + H.close;
    grab(c, c + H.close, me.pocket.shape);
    put(c + H.close + 0.02, from[order[1]], me.dieQ(twist[order[1]]));
    c += H.close + 0.02;
    const over = [s * (info.bar / 2 + 0.035), deck + 0.115, s * 0.060];
    put(c + H.gather * k, over, me.fistQ, { hop: 0.018, land: true, rise: true });
    grab(c + 0.22, c + H.gather * k + 0.38, me.fist.shape);
    const shakeFrom = c + H.gather * k;
    const shakeTo = shakeFrom + span(H.shake, 2);
    put(shakeTo, over, me.fistQ);
    const throwAt = shakeTo + H.swing;
    const fling = [s * (info.bar / 2 + 0.062), deck + 0.066, s * 0.028];
    put(throwAt + 0.04, fling, me.throwQ, { early: true });
    grab(throwAt - 0.24, throwAt + 0.28, me.spread);
    const aside = [s * (info.bar / 2 + 0.075), deck + 0.120, s * 0.105];
    put(throwAt + 0.04 + 0.7 * k, aside, me.overQ);
    grab(throwAt + 0.30, throwAt + 0.85, me.disc.open);
    const roll = { i, player, order, takes, from: before.to, faces0: before.faces, to: null, faces: turn.dice, at: throwAt, end: throwAt + H.roll, shake: [shakeFrom, shakeTo] };
    rolls.push(roll);
    // The dice come to rest where they meet neither each other nor a checker on the way.
    roll.leaves = [0, 1].map((n) => { const p = V(); roll.to = restingPlaces(info, player, 1, 0); die(n, throwAt, p, Q()); return p; });
    let widest = { room: -Infinity };
    for (let n = 0; n < 40 && widest.room < 0.004; n++) {
      const to = restingPlaces(info, player, hashSeed(seed, 'dice', i, n), next.square);
      for (const places of [to, [to[1], to[0]]]) {
        roll.to = places;
        const room = roomOf(roll);
        if (room > widest.room) widest = { room, to: places };
      }
    }
    roll.to = widest.to;
    sounds.push({ kind: 'throw', t: throwAt + 0.14, player });
    t = Math.max(throwAt + H.roll + H.watch * pace, throwAt + 0.74 * k) + span(H.think, 3);
    let here = aside;
    const carry = (id, target, pip, kind) => {
      const a = [...placeNow(id)];
      const far = Math.hypot(target[0] - a[0], target[2] - a[2]);
      const [ga, gb] = [lifted(a, thick / 2), lifted(target, thick / 2)];
      put(t, here, keys.at(-1).q);
      const down = t + (H.go + 0.5 * Math.hypot(ga[0] - here[0], ga[2] - here[2])) * k;
      put(down, ga, me.discQ, { hop: 0.022, land: true });
      const off = down + H.close;
      grab(down, off, me.disc.shape);
      put(off, ga, me.discQ);
      const on = off + (H.carry + 1.10 * far) * k;
      const high = 0.026 + 0.05 * far + Math.max(0, a[1], target[1]) - deck;
      put(on, gb, me.discQ, { hop: high, land: true, rise: true });
      const done = on + H.let;
      grab(on, done, me.disc.open);
      put(done, gb, me.discQ);
      pieces[id].moves.push({ t0: off, t1: on, a, b: [...target], player, id });
      sounds.push({ kind, t: on, player, at: [...target], pip });
      here = lifted(gb, 0.045);
      put(done + 0.30 * k, here, me.discQ);
      t = done + (0.30 + H.between) * k;
    };
    // A checker that goes on without a hit is carried on to its last place at once.
    const plays = [];
    for (const [a, b, hits] of turn.steps) {
      const last = plays.at(-1);
      if (last && last[1] === a && !last[2]) { last[1] = b; last[2] = hits; } else plays.push([a, b, hits]);
    }
    for (const [a, b, hits] of plays) {
      const goal = pileOf(player, b);
      if (hits) {
        const lone = goal.pop();
        const bar = pileOf(1 - player, BAR);
        carry(lone, api.spot(1 - player, BAR, bar.length), BAR, 'hit');
        bar.push(lone);
      }
      const id = pileOf(player, a).pop();
      carry(id, api.spot(player, b, goal.length), b, 'checker');
      goal.push(id);
    }
    const off = Math.max(t - H.between * k, throwAt + 0.74 * k + 0.1);
    put(off, here, keys.at(-1).q);
    put(off + H.back * k, me.rest, me.restQ, { hop: 0.05, land: true, rise: true });
    grab(off + 0.15, off + H.back * k, me.flat);
    path.to = off + H.back * k;
    path.off = off + 0.45 * H.back * k;
    t = off + 0.45 * H.back * k + span(H.pause, 4);
  });
  const duration = Math.max(...paths.flat().map((p) => p.to), begin) + 0.8;

  // ── The playing hand ──
  /** Where a hand is in the frame of the board: `pos` of the grip point, `quat`, and `busy` from 0 to 1. */
  function wayOf(player, time) {
    const me = people[player];
    const path = paths[player].find((p) => time > p.from && time < p.to);
    if (!path) return { path: null, pos: V(...me.rest), quat: me.restQ.clone(), busy: 0 };
    const { keys } = path;
    let i = 0;
    while (i < keys.length - 2 && time >= keys[i + 1].t) i++;
    const [a, b] = [keys[i], keys[i + 1]];
    const x = clamp((time - a.t) / Math.max(1e-6, b.t - a.t));
    const u = minJerk(x);
    // Down onto the board last, and up from it first: the tips never sweep through the checkers beside.
    const along = b.land ? minJerk(clamp((x - (b.rise ? 0.18 : 0)) / (b.rise ? 0.62 : 0.74))) : u;
    const pos = V(lerp(a.pos[0], b.pos[0], along), lerp(a.pos[1], b.pos[1], b.land && !b.rise ? minJerk(clamp((x - 0.42) / 0.58)) : u), lerp(a.pos[2], b.pos[2], along));
    if (b.hop) pos.y += b.hop * (b.rise ? minJerk(clamp(x / 0.36)) * minJerk(clamp((1 - x) / 0.42)) : Math.sin(PI * u) ** 2);
    const roll = rolls.find((r) => r.player === player && time > r.shake[0] && time < r.shake[1]);
    if (roll) {
      const v = time - roll.shake[0];
      const w = Math.sin(PI * clamp(v / (roll.shake[1] - roll.shake[0]))) ** 2;
      pos.x += 0.012 * w * Math.sin(2 * PI * 2.3 * v);
      pos.y += 0.014 * w * Math.sin(2 * PI * 2.3 * v + 1.2);
    }
    const quat = a.q.clone().slerp(b.q, b.land ? minJerk(clamp((x - 0.10) / 0.62)) : u);
    return { path, pos, quat, busy: Math.min(step(time, path.from, path.on), 1 - step(time, path.off, path.to)) };
  }
  /** The same with the `shape` of the fingers. */
  function hand(player, time) {
    const { path, pos, quat, busy } = wayOf(player, time);
    // The frame that is asked for several times is blended once.
    const known = memo.find((m) => m.path === path && m.player === player && m.time === time);
    if (known && path?.to < Infinity) return { pos, quat, shape: known.shape, busy };
    let shape = people[player].flat;
    if (path) for (const [i, g] of path.grips.entries()) {
      if (time <= g.a) break;
      const next = path.grips[i + 1];
      if (next && time >= next.b) continue;
      shape = time >= g.b ? g.shape : blendHandShape(shape, g.shape, step(time, g.a, g.b));
    }
    memo[turnOfMemo = (turnOfMemo + 1) % memo.length] = { path, player, time, shape };
    return { pos, quat, shape, busy };
  }

  // ── Checkers and dice ──
  function checker(id, time, out = [0, 0, 0]) {
    const p = pieces[id];
    let now = p.home;
    for (const m of p.moves) {
      if (time >= m.t1) now = m.b;
      else {
        if (time > m.t0) {
          const g = wayOf(m.player, time).pos;
          out[0] = g.x; out[1] = g.y - thick / 2; out[2] = g.z;
          return out;
        }
        break;
      }
    }
    [out[0], out[1], out[2]] = now;
    return out;
  }
  function die(n, time, pos, quat) {
    const r = rolls.find((q) => time < q.end) ?? rolls.at(-1);
    if (!r) { pos.copy(set.userData.api.die(n).position); quat.copy(set.userData.api.die(n).quaternion); return; }
    const me = people[r.player];
    const [a, b] = [r.from[n], r.to[n]];
    const q0 = lying(r.faces0[n], a.yaw);
    const q1 = lying(r.faces[n], b.yaw);
    if (time <= r.takes[n]) { pos.set(a.x, deck + cube / 2, a.z); quat.copy(q0); return; }
    const s = r.player ? -1 : 1;
    const axis = V(0.35 + 0.25 * n, 0.15, -s * (0.9 - 0.3 * n)).normalize();
    const turns = 2 * PI * (1.6 + 0.35 * n);
    const spun = (v) => q1.clone().premultiply(Q().setFromAxisAngle(axis, -turns * (1 - v) ** 2));
    /** Place of the die in a hand: between the tips at first, then in the hollow of the palm. */
    const held = (at) => {
      const h = hand(r.player, at);
      const w = step(at, r.takes[n] + 0.04, r.takes[n] + 0.40);
      return me.inHand(h, n === r.order[0] ? -1 : 1, w);
    };
    if (time <= r.at) {
      pos.copy(held(time));
      // It turns with the hand, and in the shaken hand over and over.
      const h = wayOf(r.player, time).quat;
      const base = h.clone().multiply(wayOf(r.player, r.takes[n]).quat.invert()).multiply(q0);
      quat.copy(base).slerp(spun(0), step(time, r.shake[0] - 0.1, r.at - 0.05));
      return;
    }
    // Out of the hand, one hard knock, two small ones, a last roll; the second die stops a moment later.
    const long = (r.end - r.at) * (n ? 1 : 0.88);
    const v = clamp((time - r.at) / long);
    const p = r.leaves?.[n] ?? held(r.at);
    const go = 1 - (1 - v) ** 2.1;
    quat.copy(spun(v));
    const low = deck + cube * standing(quat);
    const fall = [0.17, 0.46, 0.66];
    const up = Math.max(0, p.y - deck - cube * standing(spun(0)));
    const bump = (x, top) => 4 * top * x * (1 - x);
    const high = v < fall[0] ? up * (1 - (v / fall[0]) ** 2) : v < fall[1] ? bump((v - fall[0]) / (fall[1] - fall[0]), 0.018) : v < fall[2] ? bump((v - fall[1]) / (fall[2] - fall[1]), 0.005) : 0;
    pos.set(lerp(p.x, b.x, go), low + high, lerp(p.z, b.z, go));
  }

  /** Least air between the dice of a throw, and between them and the checkers, from the hand to their rest. */
  function roomOf(roll) {
    const [p, q] = [V(), V()];
    const [a, b] = [Q(), Q()];
    let room = Infinity;
    for (let k = 0; k <= 60; k++) {
      const at = lerp(roll.at, roll.end, k / 60);
      die(0, at, p, a);
      die(1, at, q, b);
      room = Math.min(room, p.distanceTo(q) - 1.25 * cube);
      for (const [n] of pieces.entries()) {
        const o = placeNow(n);
        for (const d of [p, q]) if (d.y - cube < o[1] + thick) room = Math.min(room, Math.hypot(d.x - o[0], d.z - o[2]) - info.radius - 0.75 * cube);
      }
    }
    return room;
  }

  /** Where the game happens: the dice after a throw, the playing hand otherwise. */
  const REST = V(0, deck, 0);
  function focus(time, out = V()) {
    out.copy(REST);
    for (const player of [0, 1]) {
      const h = wayOf(player, time);
      if (h.busy) out.addScaledVector(_h.copy(h.pos).sub(REST), h.busy);
    }
    for (const r of rolls) {
      const w = step(time, r.at - 0.1, r.at + 0.4) * (1 - step(time, r.end + 0.5, r.end + 1.2));
      if (w) out.lerp(_h.set((r.to[0].x + r.to[1].x) / 2, deck, (r.to[0].z + r.to[1].z) / 2), w);
    }
    return out;
  }

  // ── Bodies ──
  const buffers = [createPoseBuffer(), createPoseBuffer()];
  const LOOK = [-0.30, -0.15, 0, 0.15, 0.30];
  function pose(player, time, base = people[player].base) {
    const me = people[player];
    const out = copyPose(buffers[player], base);
    const now = hand(player, time);
    // The trunk moves with the mean of the way of the hand, a little ahead of it.
    let [fore, turn, tilt] = [0, 0, 0];
    for (const d of LOOK) {
      const h = wayOf(player, time + 0.12 + d);
      const w = me.bodyFor(h.pos, h.busy);
      fore += w.lean / LOOK.length;
      turn += w.turn / LOOK.length;
      tilt += w.tilt / LOOK.length;
    }
    me.bend(out, fore, turn, tilt);
    const at = V();
    for (const d of LOOK) at.addScaledVector(focus(time + 0.05 + 0.8 * d), 1 / LOOK.length);
    me.look(out, at, fore, turn);
    me.write(out, now);
    return out;
  }
  const _p = V();
  const _q = Q();
  const spotNow = [0, 0, 0];
  const plan = {
    kind: 'backgammon', set, game, people, duration, rolls, pieces, warnings: Object.freeze(warnings), sounds: Object.freeze(sounds.sort((a, b) => a.t - b.t)), turns: Object.freeze(paths.flat().sort((a, b) => a.from - b.from).map(({ from, to }, i) => Object.freeze({ player: game.turns[i].player, from, to }))),
    hand, focus, checker, die,
    pose: (player, time, base) => clonePose(pose(player, time, base)),
    apply(time, bases = []) {
      people.forEach((p, player) => p.figure.applyPose(pose(player, time, bases[player])));
      pieces.forEach((_, id) => api.checker(id).position.set(...checker(id, time, spotNow)));
      for (const n of [0, 1]) { die(n, time, _p, _q); api.die(n).position.copy(_p); api.die(n).quaternion.copy(_q); }
      set.updateWorldMatrix(false, true);
    },
  };
  return Object.freeze(plan);
}

/** Grips, turns of the hand, places of rest and the movement of the body for one player. */
function preparePlayer({ figure, base, hand, player, info, toStage, turnStage, fromStage, spot }) {
  const s = player ? -1 : 1;
  const mirror = hand ? -1 : 1;
  // The elbow stays above the table: half a sleeve of air for the forearm that slopes up from it.
  const elbowFloor = V().applyMatrix4(toStage).y + 0.066 * figure.scale;
  const scale = figure.scale;
  const { deck, thickness: thick, cube } = info;
  const own = (v) => V(v[0] * mirror, v[1], v[2]);
  const basis = (up, way) => { const y = up.clone().normalize(); const x = way.clone().addScaledVector(y, -way.dot(y)).normalize(); return new T.Matrix4().makeBasis(x, y, V().crossVectors(x, y)); };
  /** Turn of the hand in the frame of the board that puts the disc flat, its grip line at `angle` about Y. */
  const lay = (fit, angle) => Q().setFromRotationMatrix(basis(V(0, 1, 0), V(Math.cos(angle), 0, -Math.sin(angle))).multiply(basis(own(fit.axis), own(fit.way)).invert()));

  // Shoulder of the playing arm in the frame of the board, for the reach.
  figure.applyPose(base);
  const local = (v) => v.clone().applyMatrix4(fromStage);
  const shoulder = local(figure.state.hands[hand].shoulder);
  const eyes = local(figure.head.getWorldPosition(V()).applyMatrix4(figure.root.parent ? figure.root.parent.matrixWorld.clone().invert() : new T.Matrix4()));
  const side = hand ? 1 : -1;
  const armReach = figure.dims.armReach;
  function bodyFor(p, busy) {
    const far = Math.hypot(p.x - shoulder.x, p.z - shoulder.z);
    // The arm does what it can; the trunk brings the shoulder the rest of the way.
    const over = far - NEAR * armReach;
    const soft = 0.5 * (over + Math.hypot(over, 0.05)) - 0.5 * (Math.hypot(NEAR * armReach, 0.05) - NEAR * armReach);
    const across = (p.x - shoulder.x) * s; // to the right of the player
    return { lean: (busy * soft) / (0.36 * scale), turn: busy * clamp(-TURN * across, -0.45, 0.45), tilt: busy * TILT * Math.tanh(across / 0.25) };
  }
  function bend(out, lean, turn, tilt) {
    out.spine.roll += tilt;
    out.spine.pitch += lean;
    out.spine.yaw += turn;
    if (out.spineDistribution) for (const [k, v] of [['pitch', lean], ['yaw', turn], ['roll', tilt]]) {
      out.spineDistribution.lumbar[k] += 0.45 * v;
      out.spineDistribution.thoracic[k] += 0.55 * v;
    }
    out.hips.dz -= 0.03 * lean * scale;
  }
  const yaw0 = base.root.yaw || 0;
  function look(out, target, lean, turn) {
    const p = target.clone().applyMatrix4(toStage);
    const e = eyes.clone().applyMatrix4(toStage);
    // The head goes ahead with the trunk.
    e.x += 0.55 * scale * Math.sin(lean) * Math.sin(yaw0);
    e.z += 0.55 * scale * Math.sin(lean) * Math.cos(yaw0);
    const [dx, dz] = [p.x - e.x, p.z - e.z];
    const level = Math.hypot(dx, dz);
    const a = Math.atan2(dx, dz) - yaw0;
    out.head.yaw += clamp(0.75 * (Math.atan2(Math.sin(a), Math.cos(a)) - turn), -0.6, 0.6);
    out.head.pitch += clamp(0.62 * Math.atan2(e.y - p.y, level) - 0.55 * lean - (base.spine.pitch || 0) * 0.5, -0.1, 0.5);
  }

  const pitch = info.pitch;
  const tips = fitDiscGrasp({ radius: cube / 2, thickness: cube, figure, fall: 45, turn: -20 });
  // The middle finger is held out of the way, so that a die can pass into the palm.
  const lift = (shape) => {
    const j = Float64Array.from(resolveHandShape(shape).joints);
    [8, 10, 11].forEach((k, i) => { j[k] = [2, 24, 14][i] * (PI / 180); });
    return Object.freeze({ ...resolveHandShape(shape), joints: j });
  };
  const die = { ...tips, shape: lift(tips.shape), open: lift(tips.open) };
  const fist = fitCylinderGrasp({ radius: FIST, figure, tilt: 6 });
  // The second die is taken while ring and little finger keep the first one in the palm.
  const curl = (shape) => {
    const j = Float64Array.from(resolveHandShape(shape).joints);
    const f = resolveHandShape(fist.shape).joints;
    for (let k = 12; k < 20; k++) j[k] = lerp(j[k], f[k], k < 16 ? 0.95 : 0.7);
    return Object.freeze({ ...resolveHandShape(shape), joints: j });
  };
  const pocket = { shape: curl(die.shape), open: curl(die.open) };

  // The grip on the checkers and its turn that suit the wrist best over the whole board.
  const samples = [spot(player, 2, 0), spot(player, 6, 2), spot(player, 10, 1), spot(player, 15, 1), spot(player, 19, 2), spot(player, 24, 0)];
  const pose = createPoseBuffer();
  const place = (out, pos, q, shape, swivel) => {
    const h = out.hands[hand];
    const p = pos.clone().applyMatrix4(toStage);
    const g = turnStage.clone().multiply(q);
    h.pos[0] = p.x; h.pos[1] = p.y; h.pos[2] = p.z;
    if (!h.quat) h.quat = [0, 0, 0, 1];
    h.quat[0] = g.x; h.quat[1] = g.y; h.quat[2] = g.z; h.quat[3] = g.w;
    h.hold = 1; h.swivel = swivel; h.elbowCarry = 0; h.roll = 0; h.floor = elbowFloor; h.shape = shape;
  };
  const strainAt = (p, q, shape, swivel) => {
    const v = V(...p);
    copyPose(pose, base);
    const w = bodyFor(v, 1);
    bend(pose, w.lean, w.turn, w.tilt);
    place(pose, v, q, shape, swivel);
    figure.applyPose(pose);
    const st = figure.state.hands[hand];
    return wristStrain(armAngles(figure, hand)) + (st.residual / 0.003) ** 2 + 5 * Math.max(0, (st.elbow.y - st.shoulder.y) / scale + 0.10);
  };
  let best = { cost: Infinity };
  for (const [fall, roll, turn] of GRIPS) for (const odd of [0, 1]) {
    // On the one diagonal the rows lie to the right of the grip line, on the other one the columns.
    const disc = fitDiscGrasp({ radius: info.radius, thickness: thick, figure, fall, roll, turn, pitch: odd === (hand ? 0 : 1) ? [pitch[1], pitch[0]] : pitch, firm: 6 });
    const { gaps } = disc;
    const [shut, apart] = [disc.shape.joints, disc.open.joints];
    let way = 0;
    for (let i = 0; i < 20; i++) way = Math.max(way, Math.abs(shut[i] - apart[i]));
    const slack = 4000 * (Math.max(0, -0.0006 - gaps.others) + Math.max(0, Math.abs(gaps.thumb) - 0.0008) + Math.max(0, Math.abs(gaps.finger) - 0.0008) + Math.max(0, 0.0003 - gaps.board) + Math.max(0, -gaps.above)) + 60 * Math.max(0, way - 0.2)
      // Three fingers shut into a fist would stand in the way of the thumb.
      + 3 * [8, 12, 16].reduce((a, i) => a + Math.max(0, shut[i] - 0.8) ** 2 + 0.4 * Math.max(0, shut[i + 2] - 1.2) ** 2, 0);
    for (let k = odd; k < 4; k += 2) for (const swivel of SWIVELS) {
      const angle = PI / 4 + (k * PI) / 2;
      const q = lay(disc, angle);
      const cost = slack + samples.reduce((a, p) => { const c = strainAt([p[0], p[1] + thick / 2, p[2]], q, disc.shape, swivel); return a + c + 0.5 * c * c; }, 0);
      if (cost < best.cost) best = { cost, disc, angle, swivel, q };
    }
  }
  const { disc, angle, swivel } = best;
  const discQ = best.q;
  // The other player has thrown the dice to the left of this one: they lie so that this hand finds two faces there.
  let square = { cost: Infinity };
  const strip = [-s * (info.bar / 2 + 0.5 * info.half), deck + cube / 2, 0];
  for (let k = 0; k < 36; k++) {
    const a = (k * PI) / 18;
    const cost = strainAt(strip, lay(die, a), die.shape, swivel);
    if (cost < square.cost) square = { cost, a };
  }
  const dieQ = (twist) => lay(die, square.a + twist);

  const fingers = (heading, down, roll) => {
    // Palm down, fingers towards `heading` from straight ahead (positive to the thumb), `down` below level.
    const h = heading * (hand ? 1 : -1);
    const f = V(s * Math.sin(-h) * -1, 0, -s * Math.cos(h)).multiplyScalar(Math.cos(down));
    f.y = -Math.sin(down);
    const up = V(0, 1, 0).addScaledVector(f, -f.y).normalize().applyAxisAngle(f.clone().normalize(), roll * (hand ? -1 : 1));
    const z = f.clone().normalize();
    return Q().setFromRotationMatrix(new T.Matrix4().makeBasis(V().crossVectors(up, z), up, z));
  };
  const flat = HAND_POSES.flat_rest;
  const spread = blendHandShape(HAND_POSES.relaxed, HAND_POSES.palm_open, 0.45);
  const right = hand ? -1 : 1; // the playing hand is on this side of the player
  const restQ = fingers(1.2, 0.02, 0);
  const idleQ = (() => { const f = V(right * s * 0.12, 0, -s).normalize(); return Q().setFromRotationMatrix(new T.Matrix4().makeBasis(V().crossVectors(V(0, 1, 0), f), V(0, 1, 0), f)); })();
  const margin = s * (info.depth / 2 + 0.010 + 0.080 * scale);

  // Both hands wait on the table: palms down, lifted by exactly what the skin needs.
  const skin = createHandFrame(figure.arms[0].rig.form);
  const lowest = (shape, q) => {
    const joints = createHandJoints();
    const contact = [0, 0, 0];
    readHandShape(resolveHandShape(shape), joints, contact);
    solveHandFrame(joints, skin);
    let low = Infinity;
    for (let d = 0; d < 5; d++) for (let b = d ? 0 : skin.form.from[0]; b < 16; b++) {
      const o = (d * 16 + b) * 4;
      const p = V((skin.balls[o] - contact[0]) * mirror, skin.balls[o + 1] - contact[1], skin.balls[o + 2] - contact[2]).applyQuaternion(q);
      low = Math.min(low, (p.y - skin.balls[o + 3]) * scale);
    }
    return -low + 0.0008;
  };
  const rest = [right * s * 0.20, 0, margin];
  rest[1] = lowest(flat, restQ);
  // The other forearm lies on the table beside the board, where there is room for it even when the trunk leans over.
  const idle = { at: V(-right * s * (info.width / 2 + 0.095), lowest(flat, idleQ), s * 0.19), quat: idleQ };

  const contactOf = (shape) => resolveHandShape(shape).contact;
  const inHand = (h, k, w) => {
    // From between the tips into the hollow of the hand.
    const c = contactOf(h.shape);
    const g = fist.object;
    const tip = disc && resolveHandShape(die.shape).contact;
    const p = [0, 1, 2].map((i) => lerp(tip[i], g.center[i] + g.axis[i] * k * 0.0100 / scale, w) + (i === 1 ? 0.008 * Math.sin(PI * w) : 0) - c[i]); // in a small arch over the ring finger
    return V(p[0] * mirror, p[1], p[2]).multiplyScalar(scale).applyQuaternion(h.quat).add(h.pos);
  };
  figure.applyPose(base);
  return {
    figure, base, hand, disc: { shape: disc.shape, open: disc.open, gaps: disc.gaps, fit: disc }, die: { shape: die.shape, open: die.open, gaps: die.gaps }, pocket, fist, flat, spread,
    discQ, overQ: fingers(0.80, 0.16, 0.25), dieQ, square: square.a, fistQ: fingers(0.35, 0.30, 0.35), throwQ: fingers(0.30, 0.10, 0.55), restQ, rest, idle, bodyFor, bend, look, inHand, swivel, strain: best.cost,
    write(out, h) {
      place(out, h.pos, h.quat, h.shape, lerp(0, swivel, h.busy));
      const o = out.hands[1 - hand];
      const p = idle.at.clone().applyMatrix4(toStage);
      const g = turnStage.clone().multiply(idle.quat);
      o.pos[0] = p.x; o.pos[1] = p.y; o.pos[2] = p.z;
      if (!o.quat) o.quat = [0, 0, 0, 1];
      o.quat[0] = g.x; o.quat[1] = g.y; o.quat[2] = g.z; o.quat[3] = g.w;
      o.hold = 1; o.swivel = 0; o.elbowCarry = 0; o.roll = 0; o.floor = elbowFloor; o.shape = flat;
    },
  };
}

// ── Audit ────────────────────────────────────────────────────────────────────

/** Limits of `auditBackgammon()`. E: own estimate. */
export const BACKGAMMON_LIMITS = Object.freeze({
  grip: 0.0015, // m between fingertip and what it holds
  into: 0.0015, // m a finger may go into board, table or a checker
  overlap: 0.0004, // m two checkers may share
  rest: 0.0006, // m a lying piece may hang above or sink into what carries it
  apart: 0.02, // m between the hands of the two players
  tilt: 0.02, // rad a lying die may lean
  dieSpeed: 2.4, // m/s, E: a throw from the wrist over a hand's breadth
  pieceSpeed: 1.6, // m/s, E: a checker in the hand
  loose: 0.0035, // m a finger may press into a die that rolls in the closed hand
  wrist: 3.6, // E: cost of `wristStrain()`; a bent and turned wrist over a low board, for a moment
});

const _v = V();
const _w = V();

/**
 * Measures a played game frame by frame from what is posed: fingertips on what they hold and in nothing else, checkers
 * and dice that lie on the board, do not run into each other or jump, dice that show their throw, and at the end of
 * every turn the board that the rules ask for. `observe(t)` may replace `plan.apply`. Returns
 * `{ ok, violations, checked, worst }`.
 */
export function auditBackgammon(plan, { fps = 60, from = 0, to = plan.duration, observe = null } = {}) {
  const { set, people, pieces, rolls, game } = plan;
  const { api, info } = set.userData;
  const L = BACKGAMMON_LIMITS;
  const { deck, rim, radius: R, thickness: H, cube } = info;
  const violations = new Map();
  const worst = { apart: Infinity, grip: 0, into: 0, overlap: 0, rest: 0, dieSpeed: 0, pieceSpeed: 0, wrist: 0 };
  const checked = { frames: 0, held: 0, fingers: 0, lying: 0, throws: 0, boards: 0 };
  const add = (code, t, value, limit, message) => {
    const twin = violations.get(code);
    if (!twin) violations.set(code, { code, at: t, value, limit, count: 1, message });
    else { twin.count++; if (Math.abs(value - limit) > Math.abs(twin.value - limit)) Object.assign(twin, { at: t, value, message }); }
  };
  const apply = observe ?? ((t) => plan.apply(t));
  const rules = replayBackgammon(game);
  if (!rules.ok) add('ILLEGAL', null, 1, 0, rules.reason);
  const frames = people.map((p) => createHandFrame(p.figure.arms[p.hand].rig.form));
  const joints = createHandJoints();
  const contact = [0, 0, 0];
  const inverse = new T.Matrix4();
  const m = new T.Matrix4();
  const row = () => Array.from({ length: 80 }, () => [0, 0, 0, 0]);
  const balls = [row(), row()];
  const waiting = [row(), row()];
  /** Balls of the fingers of a hand in the frame of the board. */
  function readHand(player, hand, out) {
    const { figure } = people[player];
    const { rig } = figure.arms[hand];
    readHandShape(rig.shape, joints, contact);
    solveHandFrame(joints, frames[player]);
    m.multiplyMatrices(inverse, rig.root.matrixWorld);
    const size = _w.setFromMatrixColumn(m, 0).length();
    const B = frames[player].balls;
    for (let i = 0; i < 80; i++) {
      _v.set(B[4 * i] * (hand ? -1 : 1), B[4 * i + 1], B[4 * i + 2]).applyMatrix4(m);
      const b = out[i];
      b[0] = _v.x; b[1] = _v.y; b[2] = _v.z; b[3] = B[4 * i + 3] * size;
    }
  }
  const box = (x, y, z, hx, hy, hz) => { const [a, b, c] = [Math.abs(x) - hx, Math.abs(y) - hy, Math.abs(z) - hz]; const top = Math.max(a, b, c); return top < 0 ? top : Math.hypot(Math.max(a, 0), Math.max(b, 0), Math.max(c, 0)); };
  const toDisc = (b, p) => { const a = Math.hypot(b[0] - p.x, b[2] - p.z) - R; const c = Math.abs(b[1] - p.y - H / 2) - H / 2; return (a < 0 && c < 0 ? Math.max(a, c) : Math.hypot(Math.max(a, 0), Math.max(c, 0))) - b[3]; };
  const q = Q();
  const toDie = (b, d) => { _v.set(b[0], b[1], b[2]).sub(d.position).applyQuaternion(q.copy(d.quaternion).invert()); return box(_v.x, _v.y, _v.z, cube / 2, cube / 2, cube / 2) - b[3]; };
  const toBoard = (b) => {
    const { half, bar, inner, width, depth } = info;
    const floor = box(b[0], b[1] - deck / 2, b[2], width / 2, deck / 2, depth / 2);
    const mid = box(b[0], b[1] - (deck + rim) / 2, b[2], bar / 2, (rim - deck) / 2, inner / 2);
    const sideways = box(Math.abs(b[0]) - (bar / 2 + half + (width - bar - 2 * half) / 4), b[1] - rim / 2, b[2], (width - bar - 2 * half) / 4, rim / 2, depth / 2);
    const across = box(b[0], b[1] - rim / 2, Math.abs(b[2]) - (inner / 2 + (depth - inner) / 4), width / 2, rim / 2, (depth - inner) / 4);
    return Math.min(floor, mid, sideways, across, b[1]) - b[3];
  };
  const tips = (player, digit, gap) => { let g = Infinity; for (let i = 16 * digit; i < 16 * (digit + 1); i++) g = Math.min(g, gap(balls[player][i])); return g; };
  const name = (player) => people[player].figure.root.name || `player ${player}`;
  const last = { t: null, men: pieces.map(() => V()), dice: [V(), V()] };
  const men = pieces.map((_, i) => api.checker(i).position);
  const dice = [api.die(0), api.die(1)];
  const angles = { flex: 0, dev: 0, twist: 0, elbow: 0 };
  restClothes(people.map((p) => p.figure), () => {
    for (let f = Math.ceil(from * fps); f <= Math.floor(to * fps); f++) {
    const t = f / fps;
    apply(t);
    set.updateWorldMatrix(true, true);
    inverse.copy(set.matrixWorld).invert();
    checked.frames++;
    const moving = pieces.map((p) => p.moves.find((k) => t > k.t0 && t < k.t1) ?? null);
    const roll = rolls.find((r) => t > Math.min(...r.takes) && t < r.end) ?? null;
    for (const player of [0, 1]) {
      const { figure, hand } = people[player];
      for (const h of [0, 1]) {
        const strain = wristStrain(armAngles(figure, h, angles));
        worst.wrist = Math.max(worst.wrist, strain);
        if (strain > L.wrist) add('WRIST_STRAIN', t, strain, L.wrist, `${name(player)}: the ${h ? 'left' : 'right'} wrist is bent beyond its range at ${t.toFixed(2)} s`);
      }
      figure.root.updateWorldMatrix(true, true);
      readHand(player, hand, balls[player]);
      readHand(player, 1 - hand, waiting[player]);
      if (!plan.turns.some((k) => k.player === player && t > k.from && t < k.to)) continue;
      checked.fingers += 5;
      for (let d = 0; d < 5; d++) {
        let g = tips(player, d, toBoard);
        let into = 'the board';
        for (const [i, p] of men.entries()) {
          if (Math.hypot(balls[player][16 * d + 15][0] - p.x, balls[player][16 * d + 15][2] - p.z) > 0.12) continue;
          const c = tips(player, d, (b) => toDisc(b, p));
          if (c < g) { g = c; into = moving[i] ? 'the checker it holds' : 'a checker'; }
        }
        worst.into = Math.max(worst.into, -g);
        if (g < -L.into) add('HAND_IN_PIECES', t, g, L.into, `${name(player)}: a finger is ${(-1000 * g).toFixed(1)} mm inside ${into} at ${t.toFixed(2)} s (digit ${d})`);
        for (const n of [0, 1]) {
          const c = tips(player, d, (b) => toDie(b, dice[n]));
          const most = roll?.player === player && t > roll.takes[n] ? L.loose : L.into;
          if (c < -most) add('HAND_IN_DICE', t, c, most, `${name(player)}: a finger is ${(-1000 * c).toFixed(1)} mm inside a die at ${t.toFixed(2)} s (digit ${d})`);
        }
      }
      const hold = (what, gap) => {
        checked.held++;
        for (const d of [0, 1]) {
          const g = Math.abs(tips(player, d, gap));
          worst.grip = Math.max(worst.grip, g);
          if (g > L.grip) add('NOT_HELD', t, g, L.grip, `${name(player)}: ${d ? 'forefinger' : 'thumb'} is ${(1000 * g).toFixed(1)} mm off the ${what} at ${t.toFixed(2)} s`);
        }
      };
      moving.forEach((k, i) => { if (k?.player === player) hold('checker', (b) => toDisc(b, men[i])); });
      if (roll?.player === player) for (const n of [0, 1]) if (Math.abs(t - roll.takes[n]) < 0.02) hold('die', (b) => toDie(b, dice[n]));
    }
    // The hands of the two players keep apart.
    let apart = Infinity;
    for (const a of [balls[0], waiting[0]]) for (const b of [balls[1], waiting[1]]) {
      if (Math.hypot(a[15][0] - b[15][0], a[15][1] - b[15][1], a[15][2] - b[15][2]) > 0.4) continue;
      for (const x of a) for (const y of b) apart = Math.min(apart, Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) - x[3] - y[3]);
    }
    worst.apart = Math.min(worst.apart, apart);
    if (apart < L.apart) add('HANDS_MEET', t, apart, L.apart, `the hands of the players come within ${(1000 * apart).toFixed(0)} mm at ${t.toFixed(2)} s`);
    // Checkers: on the board or on another one, and never inside each other.
    men.forEach((p, i) => {
      for (let j = i + 1; j < 30; j++) {
        const o = men[j];
        const flat = 2 * R - Math.hypot(p.x - o.x, p.z - o.z);
        const deep = Math.min(flat, H - Math.abs(p.y - o.y));
        if (deep > worst.overlap) worst.overlap = deep;
        if (deep > L.overlap) add('CHECKERS_OVERLAP', t, deep, L.overlap, `two checkers share ${(1000 * deep).toFixed(1)} mm at ${t.toFixed(2)} s`);
      }
      if (!moving[i]) {
        checked.lying++;
        let under = Math.abs(p.x) < info.bar / 2 ? p.y - rim : p.y - deck;
        for (const [j, o] of men.entries()) if (j !== i && !moving[j] && o.y < p.y - H / 2 && Math.hypot(p.x - o.x, p.z - o.z) < R) under = Math.min(under, p.y - o.y - H);
        worst.rest = Math.max(worst.rest, Math.abs(under));
        if (Math.abs(under) > L.rest) add('CHECKER_FLOATS', t, under, L.rest, `a checker lies ${(1000 * under).toFixed(1)} mm above what carries it at ${t.toFixed(2)} s`);
      }
      if (last.t !== null) {
        const v = p.distanceTo(last.men[i]) / (t - last.t);
        worst.pieceSpeed = Math.max(worst.pieceSpeed, v);
        if (v > L.pieceSpeed) add('PIECE_JUMPS', t, v, L.pieceSpeed, `a checker moves at ${v.toFixed(1)} m/s at ${t.toFixed(2)} s`);
        if (v > 0.002 && !moving[i] && !pieces[i].moves.some((k) => Math.abs(t - k.t1) < 2 / fps || Math.abs(t - k.t0) < 2 / fps)) add('PIECE_JUMPS', t, v, 0.002, `a checker that nobody holds moves at ${t.toFixed(2)} s`);
      }
      last.men[i].copy(p);
    });
    // Dice: never under the board, in a checker or in each other, and flat with the number of the throw when they lie.
    const held = roll && t < roll.at ? roll : null;
    dice.forEach((d, n) => {
      const e = m.makeRotationFromQuaternion(d.quaternion).elements;
      const low = d.position.y - (cube / 2) * (Math.abs(e[1]) + Math.abs(e[5]) + Math.abs(e[9])) - deck;
      if (low < -L.rest) add('DIE_IN_BOARD', t, low, L.rest, `a die is ${(-1000 * low).toFixed(1)} mm in the board at ${t.toFixed(2)} s`);
      for (const p of men) if (d.position.y - 0.7 * cube < p.y + H && p.y < d.position.y + 0.55 * cube && Math.hypot(d.position.x - p.x, d.position.z - p.z) < R + 0.6 * cube) add('DIE_IN_BOARD', t, 1, 0, `a die runs into a checker at ${t.toFixed(2)} s`);
      const resting = rolls.length && !(held && t >= held.takes[n]) && !(roll && t >= roll.at && t < roll.end);
      if (resting) {
        const done = [...rolls].reverse().find((r) => t >= r.end);
        const want = done ? done.faces[n] : rolls[0].faces0[n];
        const seen = readDie(d.quaternion);
        worst.rest = Math.max(worst.rest, Math.abs(low));
        if (seen.number !== want || seen.tilt > L.tilt || Math.abs(low) > L.rest) add('DIE_SHOWS_WRONG', t, seen.number, want, `a die shows ${seen.number} instead of ${want}, or does not lie flat, at ${t.toFixed(2)} s`);
      }
      if (last.t !== null) {
        const v = d.position.distanceTo(last.dice[n]) / (t - last.t);
        worst.dieSpeed = Math.max(worst.dieSpeed, v);
        if (v > L.dieSpeed) add('PIECE_JUMPS', t, v, L.dieSpeed, `a die moves at ${v.toFixed(1)} m/s at ${t.toFixed(2)} s`);
      }
      last.dice[n].copy(d.position);
    });
    if (dice[0].position.distanceTo(dice[1].position) < cube * 0.98) add('DICE_OVERLAP', t, dice[0].position.distanceTo(dice[1].position), cube, `the dice run into each other at ${t.toFixed(2)} s`);
    last.t = t;
    // The board after each turn is the one the rules give.
    plan.turns.forEach((k, i) => {
      if (!(t >= k.to && t - 1 / fps < k.to)) return;
      checked.throws++;
      if (!rules.ok) return;
      checked.boards++;
      const board = rules.boards[i + 1];
      const spots = [0, 1].map((player) => [...new Set(board[player])].map((pip) => ({ pip, at: api.spot(player, pip, 0), n: board[player].filter((x) => x === pip).length })));
      for (const player of [0, 1]) for (const { pip, at, n } of spots[player]) {
        const near = men.filter((p, j) => pieces[j].player === player && (pip === BAR ? Math.abs(p.x) < info.bar / 2 : Math.abs(p.x - at[0]) < 0.004 && Math.sign(p.z) === Math.sign(at[2]))).length;
        if (near !== n) add('WRONG_BOARD', t, near, n, `after turn ${i + 1} there are ${near} checkers of ${name(player)} on ${pip} instead of ${n}`);
      }
    });
    }
  });
  if (!checked.held) add('NOTHING_CHECKED', null, 0, 1, 'no piece is moved in the checked time');
  return { ok: violations.size === 0, violations: [...violations.values()], checked, worst };
}
