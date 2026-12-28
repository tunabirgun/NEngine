/**
 * NEngine Talking & Listening
 *
 * Adds what people do with hands, head and trunk while they talk and listen to a finished pose:
 * seated, standing, walking or at work. The result depends on the time alone.
 *
 * - A hand is led through a list of places and home again. Every move is a smooth step with zero speed
 *   and acceleration at both ends, moves may overlap, and the weights of all places add up to one, so
 *   preparation, stroke, hold and return run into each other without a corner.
 * - `hit` is the moment a stroke arrives. Take it from a stressed syllable measured in the recording
 *   (`timeSyllables`); a time guessed from the text can be half a second off.
 * - Trunk and head start first, the elbow leads the hand, the wrist and the fingers follow.
 * - Listeners turn to the speaker after the first word, stay turned to the end and answer once.
 * - A gaze lets go when its target passes behind the back, so a head never flips from side to side.
 * - Movement is planned for the size at which it is seen (`talkScale`): what is right in degrees can
 *   be less than two pixels in a wide shot.
 * - Rests need no limit. A resting hand may stay where it is for the whole line.
 *
 * Places are `[outward, up, forward]` in metres for a figure of 1.768 m, counted from the shoulder of
 * that hand on axes that turn with the chest about the vertical. A move `in: 'home'` counts from where
 * the hand rests or works, `in: 'head'` from the head, `in: 'world'` in stage metres.
 * Hand 0 is the right hand. Times are seconds, angles of a score are degrees.
 */

import * as T from '../core/three.js';
import { clamp, lerp, DEG, hash01, hashSeed } from '../core/math.js';
import { RIG, HAND_PRESETS, blendHandShape, clonePose } from './figures.js';
import { HAND_POSES } from './hand_poses.js';
import { GAZE_LETS_GO, GAZE_FADE, materializeSpineDistribution } from './pose_schema.js';
import { bodyOutlineOf, armDepth, clearArms, applyRaw } from './body_outline.js';
import { restClothes } from './clothing.js';
import { readArmPosture, ARM_POSTURE_LIMITS } from './arm_posture.js';

// ── Steps, profiles and slow drift ───────────────────────────────────────────

/** Minimum-jerk step from 0 to 1 over `[start, start + take]`. */
function step(t, start, take) {
  const u = clamp((t - start) / take, 0, 1);
  return u * u * u * (10 + u * (6 * u - 15));
}

/** One smooth rise and fall over `[start, start + take]`, 1 in the middle. */
function bump(t, start, take) {
  const u = clamp((t - start) / take, 0, 1);
  return 64 * (u * (1 - u)) ** 3;
}

/**
 * Speed profiles, the integral of u^a (1 - u)^b. `soft` leaves quickly and lands gently, `even` is the
 * plain reach, `stroke` gathers speed, `drop` lets go late and falls like a tired arm.
 */
const POWERS = { soft: [2, 4], even: [2, 2], stroke: [3, 2], drop: [4, 2] };

function profileOf([a, b]) {
  const coef = new Float64Array(a + b + 2);
  let c = 1;
  let whole = 0;
  for (let k = 0; k <= b; k++) {
    coef[a + k + 1] = ((k % 2 ? -1 : 1) * c) / (a + k + 1);
    whole += coef[a + k + 1];
    c = (c * (b - k)) / (k + 1);
  }
  const at = (x) => {
    const u = clamp(x, 0, 1);
    let y = 0;
    for (let k = coef.length - 1; k > 0; k--) y = (y + coef[k]) * u;
    return y / whole;
  };
  // Share of its time after which a move has done all but 1.5 percent of its way: it is seen to arrive.
  let arrive = 1;
  while (at(arrive - 0.005) > 0.985) arrive -= 0.005;
  return Object.freeze({ at, arrive });
}

/** `{ soft, even, stroke, drop }`, each with `at(u)` and `arrive`, the share of its time at which it lands. */
export const TALK_PROFILES = Object.freeze(Object.fromEntries(Object.entries(POWERS).map(([k, p]) => [k, profileOf(p)])));
const go = (t, start, take, profile) => TALK_PROFILES[profile].at((t - start) / take);

const pick = (seed, k) => hash01(seed, k);

/** Slow wandering of about -1 to 1 that follows no beat: overlapping steps to hashed places, `gap` seconds apart. */
function drift(t, seed, gap) {
  const n = Math.floor(t / gap);
  let v = 0;
  let last = 0;
  for (let k = n - 4; k <= n + 1; k++) {
    const place = 2 * pick(seed, 3 * k) - 1;
    const begin = (k + 0.55 * (pick(seed, 3 * k + 1) - 0.5)) * gap;
    v += (place - last) * step(t, begin, gap * (1.6 + 1.1 * pick(seed, 3 * k + 2)));
    last = place;
  }
  return v;
}

// ── Timing and size ──────────────────────────────────────────────────────────

export const TALK_TIMING = Object.freeze({
  /** A stroke is seen to arrive this long before the vowel of its syllable. */
  lead: 0.05,
  /** Start of each part of a gesture against the hand. */
  follow: Object.freeze({ head: -0.18, chest: -0.12, elbow: -0.05, wrist: 0.05, fingers: 0.09 }),
  /** A hand that has arrived goes on after this long, unless its move says `stay`. */
  parked: 0.42,
  /** Time from the end of the first word until a listener begins to turn, shortest and longest. */
  reaction: Object.freeze([0.08, 0.34]),
});

/**
 * How far a face has to travel with a phrase to be seen, as a share of the picture height. In films of
 * unposed talk the face travels 4 to 8 cm with a phrase, here 6 cm on a main stress, of which about 4 show in
 * the picture. At 0.0021 of the height, 6 pixels of 2880, viewers saw a speaker move; below 5 pixels they
 * called the same gestures frozen.
 */
const SEEN_SHARE = 0.0021;
const NATURAL_FACE = 0.039;
const LARGEST = 1.35;

/**
 * Size of head and trunk movement for a picture. `view`: `{ pixelsPerMetre, height }`, see
 * `pixelsPerMetre()` in `core`. Returns `size`
 * (1 is ordinary talk), `face`, the travel aimed at in metres, `pixels`, the same in pixels, and `enough`.
 * Movement never shrinks below ordinary talk and never grows beyond 1.35: `enough: false` means that the
 * people are too small in this picture, and the camera has to come closer, not the gestures grow.
 */
export function talkScale(view = null) {
  if (!view) return Object.freeze({ size: 1, face: NATURAL_FACE, pixels: null, needed: null, enough: true });
  const { pixelsPerMetre: ppm, height } = view;
  if (!(ppm > 0) || !(height > 0)) throw new RangeError('Expected a view with positive pixelsPerMetre and height');
  const needed = SEEN_SHARE * height;
  const size = clamp(needed / (ppm * NATURAL_FACE), 1, LARGEST);
  const pixels = ppm * NATURAL_FACE * size;
  return Object.freeze({ size, face: NATURAL_FACE * size, pixels, needed, enough: pixels >= needed - 1e-9 });
}

// ── Hand shapes ──────────────────────────────────────────────────────────────

const relaxedOpen = (w) => blendHandShape(HAND_POSES.palm_open, HAND_POSES.relaxed, w);

/** The same hand with its fingers side by side. */
function together(shape) {
  const joints = [...shape.joints];
  [1, 0, -2, -5].forEach((q, d) => {
    joints[4 * (d + 1) + 3] = q * DEG;
  });
  return { ...shape, joints };
}

/** Shapes of a hand that talks: never flat, never stretched. Any `HAND_POSES` or `HAND_PRESETS` name works too. */
export const TALK_SHAPES = Object.freeze({
  open: relaxedOpen(0.2),
  loose: relaxedOpen(0.42),
  relaxed: HAND_POSES.relaxed,
  cupped: together(relaxedOpen(0.62)),
  point: HAND_POSES.point,
  one: HAND_POSES.count_one,
  two: HAND_POSES.count_two,
  fist: blendHandShape(HAND_POSES.fist, HAND_POSES.relaxed, 0.3),
  pinch: HAND_POSES.pinch,
});

function shapeOf(name) {
  if (name == null) return TALK_SHAPES.loose;
  if (typeof name !== 'string') return name;
  const shape = TALK_SHAPES[name] ?? HAND_POSES[name] ?? HAND_PRESETS[name];
  if (!shape) throw new RangeError(`Unknown hand shape "${name}"`);
  return shape;
}

// ── Syllables ────────────────────────────────────────────────────────────────

/**
 * Times of the syllables of all lines, in seconds of the scene.
 *
 * `lines`: `{ id: { speaker, start, end } }`. `measured`: `{ id: { words: [text], syllables: [{ word, on,
 * off, start, stress, prominence }] } }` with times from the start of the recording; `word` is an index
 * into `words`, `on` and `off` bound the vowel, `start` is the onset of the syllable (default `on`),
 * `stress` is 2 for the main stress of a phrase, 1 for others and 0 for none.
 *
 * Returns `at(id, word, n)`, the vowel onset of the most stressed syllable of the nth use of a word,
 * `end(id, word, n)`, the end of its last vowel, `of(id)`, all syllables, `span(id)`, first onset and last
 * vowel end, and `pauses(id)`, silences longer than 0.28 s.
 */
export function timeSyllables(lines, measured) {
  const table = {};
  for (const [id, line] of Object.entries(lines)) {
    if (!(line.end > line.start)) throw new RangeError(`Line "${id}" needs a start before its end`);
    const m = measured?.[id];
    if (!m) continue;
    table[id] = m.syllables.map((s, i) => {
      if (!(s.off > s.on) || m.words[s.word] === undefined) throw new RangeError(`Line "${id}", syllable ${i}: expected a word index and on < off`);
      return Object.freeze({ word: m.words[s.word], index: s.word, stress: s.stress ?? 0, prominence: s.prominence ?? 0, start: line.start + (s.start ?? s.on), on: line.start + s.on, off: line.start + s.off });
    });
  }
  const find = (id, word, n) => {
    const own = (table[id] ?? []).filter((s) => s.word === word);
    const use = [...new Set(own.map((s) => s.index))][n];
    if (use === undefined) throw new RangeError(`Line "${id}" has no word "${word}" (${n}); it says: ${[...new Set((table[id] ?? []).map((s) => s.word))].join(' ')}`);
    return own.filter((s) => s.index === use);
  };
  return Object.freeze({
    lines,
    of: (id) => table[id] ?? [],
    at: (id, word, n = 0) => find(id, word, n).reduce((a, b) => (b.stress > a.stress ? b : a)).on,
    end: (id, word, n = 0) => find(id, word, n).at(-1).off,
    span(id) {
      const s = table[id];
      if (s?.length) return [s[0].start, s.at(-1).off];
      if (!lines[id]) throw new RangeError(`Unknown line "${id}"`);
      return [lines[id].start, lines[id].end];
    },
    /** End of the first word, or a quarter second into a line that was not measured. */
    firstWord(id) {
      const s = table[id];
      if (!s?.length) return lines[id].start + 0.25;
      return s.filter((q) => q.index === s[0].index).at(-1).off;
    },
    pauses(id) {
      const s = table[id] ?? [];
      const out = [];
      for (let i = 1; i < s.length; i++) if (s[i].start - s[i - 1].off > 0.28) out.push([s[i - 1].off, s[i].start]);
      return out;
    },
  });
}

// ── Planning of one hand ─────────────────────────────────────────────────────

const HOME = 'home';
const FRAMES = new Set(['body', 'home', 'head', 'world']);

/** Hands do not wait in the air: the way home begins soon after the word, and a long wait becomes a slow way back by a third. */
function leaveInTime(moves) {
  const out = [];
  moves.forEach((m, j) => {
    out.push(m);
    const next = moves[j + 1];
    if (!next || m.home || m.keep || m.calm || m.stay || m.in === 'world') return;
    const there = Math.max(m.hit ?? 0, m.start + TALK_PROFILES[m.speed].arrive * m.take);
    const off = there + TALK_TIMING.parked;
    if (next.home) {
      if (next.start > off) next.start = Math.max(off, m.start + 0.02, m.start + m.take - next.take + 0.05);
      return;
    }
    const until = next.start + 0.35 * next.take;
    const take = Math.min(0.95, until - off);
    if (take > 0.42 && off + take > m.start + m.take) out.push({ ...m, start: off, take, hit: null, word: null, kind: 'recovery', speed: 'soft', over: 0, toward: 0.34, arc: [0, 0, 0] });
  });
  return out;
}

/** A raised open hand is shown to the other person: the higher it is, the less its palm looks up at the own face. */
function outward(m) {
  if (m.aim || m.self || m.in === 'head' || m.in === 'world' || !(m.palm > 78)) return m.palm;
  const rise = clamp(m.in === 'home' ? (m.to[1] - 0.08) / 0.14 : (m.to[1] + 0.22) / 0.22, 0, 1);
  return lerp(m.palm, 78, 0.75 * rise);
}

const SPEED_OF = { stroke: 'stroke', preparation: 'soft', recovery: 'drop' };

/** Turns `hit` into a start, fills in what a move leaves open and checks the order. */
function planMoves(moves, label) {
  if (!moves?.length) throw new RangeError(`${label}: expected at least one move`);
  let before = null;
  const out = moves.map((m) => {
    const home = m.to === HOME;
    const take = m.take ?? (home ? 0.85 : 0.45);
    const kind = m.kind ?? (home ? 'return' : m.hit != null ? 'stroke' : 'preparation');
    const speed = m.speed ?? SPEED_OF[kind] ?? (take > 0.9 ? 'drop' : 'even');
    if (!TALK_PROFILES[speed]) throw new RangeError(`${label}: unknown speed "${speed}"`);
    if (!(take > 0)) throw new RangeError(`${label}: a move needs a positive "take"`);
    const start = m.start ?? m.hit - TALK_TIMING.lead - TALK_PROFILES[speed].arrive * take;
    if (!Number.isFinite(start)) throw new RangeError(`${label}: a move needs "hit" or "start"`);
    if (before && start < before.start) throw new RangeError(`${label}: moves are out of order at ${start.toFixed(2)} s`);
    if (before && start + take < before.start + before.take) throw new RangeError(`${label}: a move at ${start.toFixed(2)} s ends before the one it follows`);
    const frame = m.in ?? 'body';
    if (!FRAMES.has(frame)) throw new RangeError(`${label}: unknown frame "${frame}"`);
    if (!home && !(Array.isArray(m.to) && m.to.length === 3 && m.to.every(Number.isFinite))) throw new RangeError(`${label}: a move needs a place [outward, up, forward] or 'home'`);
    const name = m.shape ?? before?.name;
    const own = {
      start, take, home, hit: m.hit ?? null, word: m.word ?? null, kind, speed, over: m.over ?? (kind === 'stroke' ? 1 : 0),
      in: frame, to: home ? null : m.to, shape: home ? null : shapeOf(name), name,
      palm: m.palm ?? before?.palm ?? 70, wrist: m.wrist ?? 0, turn: m.turn ?? 0, elbow: m.elbow ?? before?.elbow ?? 0, aim: m.aim ?? null,
      arc: m.arc ?? [0.03, 0, 0.02], loose: m.loose ?? 1, keep: m.keep ?? false, calm: m.calm ?? false, stay: m.stay ?? false,
      self: m.self ?? false, wide: m.wide ?? false, toward: 0, turned: 0,
    };
    if (!home) own.turned = outward(own);
    before = own;
    return own;
  });
  if (!out.at(-1).home) throw new RangeError(`${label}: the last move must go home`);
  return leaveInTime(out);
}

/**
 * What a hand does while it stays out: small steps from the wrist on the stressed syllables that follow,
 * each a little different, and in between a slow sinking with fingers that let go.
 */
function smallSteps(moves, stressed, seed, size) {
  const out = [];
  moves.forEach((m, j) => {
    const next = moves[j + 1];
    if (m.home || m.keep || !next) return;
    const from = m.start + m.take;
    const until = next.start;
    const calm = m.calm ? 0.45 : 1;
    let last = m.hit ?? from;
    let n = 0;
    for (const q of stressed) {
      if (q.on < last + 0.3 || q.on < from + 0.04 || q.on + 0.08 > until) continue;
      const [a, b, c] = [0, 1, 2].map((k) => pick(seed + j, 5 * n + k));
      last = q.on;
      n += 1;
      const deep = calm * size * (q.stress === 2 ? 0.026 : 0.016) * (0.7 + 0.7 * b);
      out.push({ hold: false, hit: q.on, down: 0.21 + 0.10 * c, up: 0.34 + 0.26 * a, back: 0.45 + 0.4 * b, by: [deep * (c - 0.45), -deep, deep * (0.25 + 0.5 * a)], wrist: calm * (q.stress === 2 ? 10 : 6) * (0.6 + 0.8 * c) });
    }
    // The hold runs from the arrival into the next move, so that it ends inside a movement.
    const a0 = m.start + 0.72 * m.take;
    const long = until + 0.45 * next.take - a0;
    if (long > 0.25 && m.in !== 'head') {
      out.push({ hold: true, from: a0, take: long, until, by: [0.010 * (pick(seed, 60 + j) - 0.5), -calm * Math.min(0.050, 0.022 + 0.026 * long), 0.012 * (pick(seed, 70 + j) - 0.6)], wrist: calm * (5 + 5 * pick(seed, 80 + j)), relax: Math.min(0.62, 0.26 + 0.32 * long) });
    }
  });
  return out;
}

const REACH_OF_TAIL = 1.3;

/** A planned hand with its working memory: weights of all places for hand, elbow, wrist, fingers and chest. */
function compileHand(moves, small, chest) {
  const n = moves.length;
  return Object.freeze({
    moves: Object.freeze(moves.map(Object.freeze)), small: Object.freeze(small), chest,
    from: moves[0].start - 0.3, until: moves[n - 1].start + REACH_OF_TAIL * moves[n - 1].take + 0.2,
    counts: /two|one|point|count/.test(moves.map((m) => m.name).join(' ')), calm: moves.some((m) => m.calm),
    pos: new Float64Array(n), elbow: new Float64Array(n), wrist: new Float64Array(n), fingers: new Float64Array(n), trunk: new Float64Array(n), early: new Float64Array(n), late: new Float64Array(n), spots: new Float64Array(3 * n),
  });
}

/**
 * Weights of the places when every move is shifted by `lag` and stretched by `slow`; no move is shorter than
 * `least`, since fingers open more slowly than a hand can be flicked. Returns their sum.
 */
function weigh(out, moves, t, lag, slow = 1, least = 0) {
  const n = moves.length;
  let next = 0;
  let sum = 0;
  for (let i = n - 1; i >= 0; i--) {
    const k = moves[i];
    const own = k.take * slow;
    const take = Math.max(own, least);
    const w = go(t, k.start + lag - 0.45 * (take - own), take, k.speed);
    out[i] = k.home ? 0 : w - next;
    sum += out[i];
    next = w;
  }
  return sum;
}

// ── Planning of head and trunk ───────────────────────────────────────────────

/** A pose of head or trunk that is taken and given up: a little too far, back, and sinking by a third while it lasts. */
function posed(t, k) {
  const w = go(t, k.from, k.take, k.speed) - step(t, k.until, k.back);
  const long = k.until - k.from - k.take;
  if (long < 0.15) return w;
  return w + 0.14 * bump(t, k.from + 0.62 * k.take, 0.62) - Math.min(0.36, 0.16 + 0.16 * long) * (step(t, k.from + k.take, long + 0.4 * k.back) - step(t, k.until, k.back));
}

const TURN_TAKES = [0.22, 0.41, 0.27, 0.56, 0.34];

function headMove(k, label) {
  if (k.kind === 'nod') return { trunk: 0.42, down: 0.26, up: 0.5, pitch: 0, yaw: 0, roll: 0, ...k };
  if (k.kind === 'shake') {
    // Side to side and dying away, no two turns of the same length.
    const turns = k.turns ?? [1, -1.15, 0.7, -0.3];
    let at = k.from;
    const parts = turns.map((to, i) => {
      const take = TURN_TAKES[i % 5] * (0.94 + 0.12 * pick(label, 20 + i)) * (k.pace ?? 1);
      const part = { at, take: take * 1.35, by: to - (i ? turns[i - 1] : 0) };
      at += take;
      return part;
    });
    parts.push({ at, take: 0.6, by: -turns.at(-1) });
    return { yaw: 7, ...k, parts, end: at + 0.6 };
  }
  if (k.kind !== 'set') throw new RangeError(`${label}: a head move is a 'nod', a 'shake' or a 'set'`);
  const take = k.take ?? 0.55;
  return { pitch: 0, yaw: 0, roll: 0, speed: 'even', ...k, take, back: k.back ?? take * 1.2 };
}

const bodyMove = (k) => ({ lean: 0, tilt: 0, twist: 0, speed: 'soft', take: 0.6, back: 0.9, ...k });

/** Single nods on stressed syllables and a new settling of the head after every pause, none like the other. */
function headFromSpeech(words, id, size, seed, own, quiet) {
  const moves = [...own];
  const s = words.of(id);
  if (!s.length) return moves;
  // A written nod or shake has the head to itself; a written pose is held while the voice goes on in it.
  const near = (k, t) => t > (k.from ?? k.hit - 0.35) - 0.05 && t < (k.until ?? k.end ?? k.hit + 0.45);
  const taken = (t) => own.some((k) => k.kind !== 'set' && near(k, t));
  const heldAt = (t) => own.some((k) => k.kind === 'set' && near(k, t));
  let last = -Infinity;
  if (!quiet) s.forEach((q, i) => {
    const main = q.stress === 2;
    if (!q.stress || q.on - last < (main ? 0.3 : 0.62) || taken(q.on)) return;
    const [a, b, c, skip] = [0, 1, 2, 3].map((k) => pick(seed, 4 * i + k));
    // Not every lesser stress gets a nod, or an even rhythm of the voice becomes a beat of the head.
    if (!main && skip < 0.3) return;
    last = q.on;
    const free = heldAt(q.on) ? 0.4 : 1;
    const depth = (free < 1 ? 0.72 : 1) * size * (main ? 8.7 + 6.1 * a : 3.8 + 3.2 * a) * clamp(1 + 0.18 * q.prominence, 0.7, 1.35);
    moves.push(headMove({ kind: 'nod', hit: q.on, down: 0.24 + 0.10 * b, up: 0.42 + 0.26 * c, pitch: depth, yaw: (b - 0.5) * 9.4 * size * (main ? 1.2 : 1) * free, roll: (c - 0.5) * 8 * size * free, trunk: main ? 0.375 : 0.22 }, id));
  });
  const marks = [s[0].start - 0.25, ...words.pauses(id).map(([, until]) => until - 0.12), s.at(-1).off + 0.15];
  for (let i = 0; i + 1 < marks.length; i++) {
    moves.push(headMove({ kind: 'set', from: marks[i], until: marks[i + 1], take: 0.5 + 0.25 * pick(seed, 40 + i), pitch: (pick(seed, 50 + i) - 0.55) * 8.7 * size, yaw: (pick(seed, 60 + i) - 0.5) * 14.5 * size, roll: (pick(seed, 70 + i) - 0.5) * 13 * size }, id));
  }
  return moves;
}

/** A turn takes longer the further it goes: from 35 degrees on, by this share for every radian. */
const LONG_TURN = 0.45;
const SHORT_TURN = 35 * DEG;
const FARTHEST = 1.35;

// First and last moment at which each kind of movement differs from zero.
const PARTS = {
  head: (k) => (k.kind === 'nod' ? [k.hit - k.down * 1.35 - 0.12, k.hit + 0.16 + 1.25 * k.up] : k.kind === 'shake' ? [k.from, k.end] : [k.from, k.until + k.back]),
  body: (k) => [k.from, k.until + k.back],
  breath: ([at, deep]) => [at - 0.52, deep > 0 ? at + 1.75 : at + 2.3],
  look: (k) => [k.from, k.until + 0.12 + 1.5 * k.take * (1 + LONG_TURN * (FARTHEST - SHORT_TURN))],
};

// ── Body frames of a pose ────────────────────────────────────────────────────

const _euler = new T.Euler(0, 0, 0, 'YXZ');
const _one = new T.Vector3(1, 1, 1);
const _p = new T.Vector3();
const _q = new T.Quaternion();
const _m = new T.Matrix4();
const _spine = { lumbar: { pitch: 0, yaw: 0, roll: 0 }, thoracic: { pitch: 0, yaw: 0, roll: 0 }, cervical: { pitch: 0, yaw: 0, roll: 0 } };

const link = (out, x, y, z, pitch, yaw, roll) => out.multiply(_m.compose(_p.set(x, y, z), _q.setFromEuler(_euler.set(pitch || 0, yaw || 0, roll || 0)), _one));

/** Chest and, when asked for, head of a pose as matrices in stage metres. */
function chestOf(out, pose, scale, head = null) {
  const r = pose.root;
  const h = pose.hips;
  const d = materializeSpineDistribution(pose, _spine);
  out.compose(_p.set(r.x || 0, r.y || 0, r.z || 0), _q.setFromEuler(_euler.set(0, r.yaw || 0, 0)), _one).scale(_p.set(scale, scale, scale));
  link(out, (h.dx || 0) / scale, (h.dy || 0) / scale, (h.dz || 0) / scale, h.pitch, h.yaw, h.roll);
  link(out, 0, 0, 0, d.lumbar.pitch, d.lumbar.yaw, d.lumbar.roll);
  link(out, 0, RIG.lumbarY + (pose.chestLift || 0) / scale, 0, d.thoracic.pitch, d.thoracic.yaw, d.thoracic.roll);
  if (head) {
    const k = pose.head;
    link(head.copy(out), 0, RIG.cervicalY, 0.004, d.cervical.pitch + 0.35 * (k.pitch || 0), d.cervical.yaw + 0.35 * (k.yaw || 0), d.cervical.roll + 0.35 * (k.roll || 0));
    link(head, 0, RIG.headFromCervicalY, 0.004, 0.65 * (k.pitch || 0), 0.65 * (k.yaw || 0), 0.65 * (k.roll || 0));
  }
  return out;
}

const LUMBAR_SHARE = { pitch: 0.42, yaw: 0.14, roll: 0.35 };

/** Bends the trunk; a pose that spells out its spine segments gets the shares there. */
function bend(pose, axis, v) {
  if (!v) return;
  pose.spine[axis] = (pose.spine[axis] || 0) + v;
  const d = pose.spineDistribution;
  if (!d?.lumbar) return;
  d.lumbar[axis] = (d.lumbar[axis] || 0) + LUMBAR_SHARE[axis] * v;
  d.thoracic[axis] = (d.thoracic[axis] || 0) + (1 - LUMBAR_SHARE[axis]) * v;
}

// ── Talk ─────────────────────────────────────────────────────────────────────

/** Share of a turn of the trunk that a resting hand follows. */
const REST_TURN = 0.6;

/** Pause after which a look at the same person starts anew, in seconds. */
const SAME_TALK = 1.6;

const asList = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]);

/**
 * Plans who talks and who listens. Returns a talk with
 *   `pose(figure, base, who, t, { busy, gaze })`   a new pose
 *   `layer(pose, figure, who, t, { busy, gaze })`  the same, written into a pose that the caller owns
 *   `values(who, t)`                               head and trunk alone, in radians and metres
 *   `acts`, `scale`, `warnings`
 *
 * `score.lines`: `[{ line, who, to, hands, look, head, body, breath, lean, quiet, still }]`. `who` defaults to
 *   the speaker of the line. `to` names the people spoken to: the speaker looks at the first of them, and
 *   everybody named listens. `hands`: `{ 0: [move], 1: [move] }`. `head`: `[{ kind: 'nod', hit, pitch } |
 *   { kind: 'shake', from, yaw } | { kind: 'set', from, until, pitch, yaw, roll }]` on top of the nods that come
 *   from the syllables; `quiet` keeps only the written ones, `still` none. `body`: `[{ from, until, lean, tilt,
 *   twist }]`. `breath`: `[[time, depth]]`, below 0 a sigh. `look`: `[{ at, from, until }]`.
 * `score.listeners`: `[{ line, who, look, nods, tilt, hands, body, still }]` for listeners who do something of
 *   their own. What an entry leaves out is planned: the turn to the speaker and one late answer.
 * `score.actions`: `[{ who, from, until, hands, look, nods, body, adjust }]` for movement without a line.
 *   `adjust(pose, figure, t)` may change hips and feet; it has to leave the pose as it is at both ends.
 *
 * A move of a hand: `{ hit | start, to, take, in, shape, palm, wrist, elbow, speed, aim, arc, over, stay, calm,
 *   keep }`. `palm`: 0 looks down, 90 to the middle, 170 up. `stay` holds the place until the next move, `keep`
 *   leaves grip and turn of a hand that carries something, `aim: { fingers, palm }` gives directions instead.
 *
 * `people`: `{ who: { size, head, seed } }`, the manner of a person. `placeOf(name, t)` returns the stage point
 * somebody looks at, for a person the face. `loop` in seconds: movement runs on across the join. `view`: see
 * `talkScale`.
 */
export function createTalk({ words, score, people = {}, placeOf = null, loop = Infinity, view = null }) {
  const scale = talkScale(view);
  const acts = [];
  const actsOf = new Map();
  const warnings = [];
  if (!scale.enough) warnings.push(`At ${view.pixelsPerMetre.toFixed(0)} pixels per metre a face travels ${scale.pixels.toFixed(1)} pixels with a phrase and needs ${scale.needed.toFixed(1)}: bring the camera closer.`);
  const personOf = (who) => ({ size: 1, head: 1, seed: hashSeed(who), ...people[who] });

  function handsOf(source, label, seed, size, stressed) {
    const out = [null, null];
    for (const [i, moves] of Object.entries(source ?? {})) {
      if (i !== '0' && i !== '1') throw new RangeError(`${label}: hands are 0 (right) and 1 (left)`);
      const plan = planMoves(moves, `${label}, hand ${i}`);
      // How much each place takes the shoulder along: twist, tilt and lean of the chest.
      const side = +i ? 1 : -1;
      const chest = plan.map((m) => {
        if (m.home) return [0, 0, 0];
        const [o, u, f] = m.in === 'body' ? m.to : m.in === 'home' ? [m.to[0], -0.42, 0.14 + m.to[2]] : [0.02, -0.02, 0.24];
        return [-side * (0.17 * (f - 0.12) - 0.10 * Math.max(0, o)) * size, side * 0.05 * clamp(u + 0.42, 0, 0.7) * size, 0.03 * clamp(f - 0.2, -0.1, 0.3)];
      });
      out[i] = compileHand(plan, smallSteps(plan, stressed, seed + 17 * +i, size), chest);
    }
    return out;
  }

  const drafts = [];
  const add = (a) => drafts.push(a);
  /** Every part of an act lies inside its span, so nothing is cut off before it has come to rest. */
  function settle(a) {
    let { from, until } = a;
    const cover = ([x, y]) => {
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new RangeError(`${a.label}: a movement has no time`);
      from = Math.min(from, x - 0.02);
      until = Math.max(until, y + 0.02);
    };
    for (const h of a.hands) if (h) cover([h.from, h.until]);
    for (const [part, spanOf] of Object.entries(PARTS)) for (const k of a[part]) cover(spanOf(k));
    if (until - from > loop) throw new RangeError(`${a.label} is longer than the loop`);
    const act = Object.freeze({ ...a, look: Object.freeze(a.look.map(Object.freeze)), from, until });
    acts.push(act);
    if (!actsOf.has(a.who)) actsOf.set(a.who, []);
    actsOf.get(a.who).push(act);
  }

  const looksOf = (list, chest, planned) => list.map((k) => {
    if (!Array.isArray(k.at) && !placeOf) throw new RangeError(`A look at "${k.at}" needs placeOf(name, t)`);
    return { take: 0.5, w: 1, chest, own: 0.5, planned, ...k };
  });

  const listeners = [...(score.listeners ?? [])];
  for (const e of score.lines ?? []) {
    const line = words.lines[e.line];
    if (!line) throw new RangeError(`Unknown line "${e.line}"`);
    const who = e.who ?? line.speaker;
    const person = personOf(who);
    const seed = hashSeed(e.line, person.seed);
    const [first, last] = words.span(e.line);
    const stressed = words.of(e.line).filter((q) => q.stress);
    const own = (e.head ?? []).map((k) => headMove(k, e.line));
    const to = asList(e.to);
    for (const other of to) if (!listeners.some((k) => k.line === e.line && k.who === other)) listeners.push({ line: e.line, who: other });
    const look = e.look ?? (to.length && placeOf ? [{ at: to[0], from: first - 0.45, until: last + 0.4 }] : []);
    add({
      label: e.line, line: e.line, who, role: 'speaker', to: Object.freeze(to), from: first - 0.75, until: last + 1.55, first, last,
      hands: handsOf(e.hands, e.line, seed, person.size, stressed), head: e.still ? own : headFromSpeech(words, e.line, person.head, seed, own, e.quiet),
      breath: [[first, 1], ...words.pauses(e.line).map(([a, b]) => [b, clamp((b - a) / 0.8, 0.35, 0.8)]), ...(e.breath ?? [])],
      look: looksOf(look, 0.2, !e.look), body: (e.body ?? []).map(bodyMove), lean: e.lean ?? 1.5, person, seed, still: Boolean(e.still),
    });
  }
  for (const e of listeners) {
    const line = words.lines[e.line];
    if (!line) throw new RangeError(`Unknown line "${e.line}"`);
    const label = `${e.line}, ${e.who}`;
    const person = personOf(e.who);
    const seed = hashSeed(label, person.seed);
    const [first, last] = words.span(e.line);
    const [soon, late] = TALK_TIMING.reaction;
    const turn = words.firstWord(e.line) + lerp(soon, late, pick(seed, 1));
    // One answer after the last word, once, and a slight lean towards the speaker after the main stress.
    const main = words.of(e.line).reduce((a, b) => (b.stress > (a?.stress ?? 0) ? b : a), null)?.on ?? 0.5 * (first + last);
    const nods = e.nods ?? (e.still ? [] : [[last + lerp(0.12, 0.42, pick(seed, 2)), lerp(11, 17, pick(seed, 3))]]);
    const head = nods.map(([hit, pitch], i) => headMove({ kind: 'nod', hit, pitch, down: 0.26 + 0.06 * pick(seed, 10 + i), up: 0.48 + 0.2 * pick(seed, 20 + i) }, label));
    if (e.tilt) head.push(headMove({ kind: 'set', from: e.tilt[0], until: e.tilt[1], take: 0.7, roll: e.tilt[2] }, label));
    const body = e.body ?? (e.still ? [] : [{ from: main + 0.15, until: last + 0.5, take: 0.9, back: 1.1, lean: lerp(1.9, 4.2, pick(seed, 4)), tilt: 3.8 * (pick(seed, 5) - 0.5) }]);
    const look = e.look ?? (placeOf ? [{ at: line.speaker, from: turn, until: last + lerp(0.6, 1.1, pick(seed, 6)), take: lerp(0.5, 0.7, pick(seed, 7)) }] : []);
    add({
      label, line: e.line, who: e.who, role: 'listener', to: Object.freeze([line.speaker]), from: first - 0.75, until: last + 1.55, first, last,
      hands: handsOf(e.hands, label, seed, person.size, []), head, breath: [], look: looksOf(look, 0.3, !e.look), body: body.map(bodyMove), lean: 0, person, seed, still: Boolean(e.still),
    });
  }
  for (const e of score.actions ?? []) {
    const label = e.label ?? `${e.who} at ${e.from} s`;
    if (!(e.until > e.from)) throw new RangeError(`${label}: expected from < until`);
    const person = personOf(e.who);
    const seed = hashSeed(label, person.seed);
    const head = [
      ...(e.nods ?? []).map(([hit, pitch, yaw = 0], i) => headMove({ kind: 'nod', hit, pitch, yaw, down: 0.26 + 0.07 * pick(seed, 10 + i), up: 0.45 + 0.2 * pick(seed, 20 + i) }, label)),
      ...(e.head ?? []).map((k) => headMove(k, label)),
    ];
    add({
      label, line: null, who: e.who, role: 'action', to: Object.freeze([]), from: e.from, until: e.until, first: e.from + 0.75, last: e.until - 1.55,
      hands: handsOf(e.hands, label, seed, person.size, []), head, breath: e.breath ?? [], adjust: e.adjust ?? null, look: looksOf(e.look ?? [], 0.2, false), body: (e.body ?? []).map(bodyMove), lean: 0, person, seed, still: Boolean(e.still),
    });
  }

  // Whoever answers does not look away between the question and the own words: a planned look goes on into the next one.
  const planned = drafts.flatMap((a) => a.look.map((k) => ({ who: a.who, k }))).sort((a, b) => a.k.from - b.k.from);
  planned.forEach(({ who, k }, i) => {
    const next = planned.slice(i + 1).find((q) => q.who === who);
    if (k.planned && next && next.k.at === k.at && next.k.from - k.until < SAME_TALK) k.until = Math.max(k.until, next.k.from + 1.5 * next.k.take);
  });
  for (const a of drafts) settle(a);

  const wraps = Number.isFinite(loop) ? [0, loop, -loop] : [0];
  /** The time an act sees; what runs over the end of the loop goes on at its beginning. NaN outside the act. */
  function within(a, now) {
    for (let i = 0; i < wraps.length; i++) {
      const t = now + wraps[i];
      if (t > a.from && t < a.until) return t;
    }
    return NaN;
  }

  const grow = scale.size;
  const angle = grow * DEG;

  function clear(v) {
    v.pitch = 0; v.yaw = 0; v.roll = 0; v.lean = 0; v.twist = 0; v.tilt = 0; v.lift = 0; v.speaking = 0; v.awake = 0;
    return v;
  }

  /** What head and trunk do at time `now`, in radians and metres of a 1.768 m figure. */
  function values(who, now, out = {}) {
    const v = clear(out);
    const mine = actsOf.get(who);
    if (!mine) return v;
    for (let n = 0; n < mine.length; n++) {
      const a = mine[n];
      const t = within(a, now);
      if (Number.isNaN(t)) continue;
      // Awake from the breath before the first word to a while after the last; listeners less than speakers.
      const long = a.last > a.first ? 1 : 0;
      const on = long * step(t, a.first - 0.75, 0.75) * (1 - step(t, a.last + 0.35, 1.2));
      const speaks = a.role === 'speaker';
      if (speaks) v.speaking = Math.max(v.speaking, on);
      v.awake = Math.max(v.awake, on);
      const awake = a.still ? 0 : on * (speaks ? 1 : 0.55);
      if (awake > 0) {
        const d = angle * a.person.head * awake;
        const k = a.seed;
        v.lean += a.lean * DEG * awake + 2.7 * d * drift(t, k + 1, 0.95);
        v.twist += 3.2 * d * drift(t, k + 2, 1.1);
        v.tilt += 2.3 * d * drift(t, k + 3, 1.25);
        v.pitch += 3.8 * d * drift(t, k + 4, 0.55);
        v.yaw += 5.4 * d * drift(t, k + 5, 0.7);
        v.roll += 4.0 * d * drift(t, k + 6, 0.8);
      }
      for (let i = 0; i < a.head.length; i++) {
        const k = a.head[i];
        if (k.kind === 'shake') {
          for (let j = 0; j < k.parts.length; j++) v.yaw += k.parts[j].by * angle * k.yaw * step(t, k.parts[j].at, k.parts[j].take);
          continue;
        }
        const nod = k.kind === 'nod';
        const w = angle * (nod ? go(t, k.hit - TALK_TIMING.lead - TALK_PROFILES.stroke.arrive * k.down, k.down, 'stroke') - go(t, k.hit + 0.02, k.up, 'soft') : posed(t, k));
        v.pitch += k.pitch * w;
        v.yaw += k.yaw * w;
        v.roll += k.roll * w;
        // A deep nod begins in the chest.
        if (nod) v.lean += angle * k.trunk * k.pitch * (step(t, k.hit - TALK_PROFILES.even.arrive * k.down - 0.09, k.down * 1.3) - step(t, k.hit + 0.16, k.up * 1.25));
      }
      for (let i = 0; i < a.body.length; i++) {
        const k = a.body[i];
        const w = angle * posed(t, k);
        v.lean += k.lean * w;
        v.tilt += k.tilt * w;
        v.twist += k.twist * w;
      }
      // Air in just before a phrase and out while it is spoken; a sigh lets it all go.
      for (let i = 0; i < a.breath.length; i++) {
        const at = a.breath[i][0];
        const deep = a.breath[i][1];
        const w = deep > 0 ? go(t, at - 0.52, 0.5, 'soft') - step(t, at + 0.05, 1.7) : go(t, at - 0.05, 0.75, 'soft') - step(t, at + 0.9, 1.4);
        v.lift += 0.020 * deep * w;
        v.lean -= 2.5 * deep * DEG * w;
      }
      for (let i = 0; i < 2; i++) {
        const h = a.hands[i];
        if (!h) continue;
        weigh(h.trunk, h.moves, t, TALK_TIMING.follow.chest, 1.12);
        for (let j = 0; j < h.moves.length; j++) {
          const q = h.trunk[j];
          v.twist += h.chest[j][0] * q;
          v.tilt += h.chest[j][1] * q;
          v.lean += h.chest[j][2] * q;
        }
      }
    }
    return v;
  }

  /** Turns chest and head toward the places of the score. */
  function gaze(pose, figure, mine, now) {
    const r = pose.root;
    const eye = (r.y || 0) + pose.hips.dy + RIG.headY * figure.scale;
    for (let n = 0; n < mine.length; n++) {
      const a = mine[n];
      if (!a.look.length) continue;
      const t = within(a, now);
      if (Number.isNaN(t)) continue;
      for (let i = 0; i < a.look.length; i++) {
        const k = a.look[i];
        if (t <= k.from) continue;
        const p = Array.isArray(k.at) ? k.at : placeOf(k.at, now);
        if (!p) continue;
        const dx = p[0] - r.x;
        const dz = p[2] - r.z;
        let yaw = Math.atan2(dx, dz) - (r.yaw || 0) - (pose.hips.yaw || 0);
        yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
        const ahead = 1 - step(Math.abs(yaw), GAZE_LETS_GO, GAZE_FADE);
        if (ahead <= 0) continue;
        yaw = clamp(yaw, -FARTHEST, FARTHEST);
        const take = k.take * (1 + LONG_TURN * Math.max(0, Math.abs(yaw) - SHORT_TURN));
        const w = k.w * (step(t, k.from, take) - step(t, k.until, take * 1.25));
        const late = k.w * (step(t, k.from + 0.1, take * 1.3) - step(t, k.until + 0.12, take * 1.5));
        const pitch = clamp(Math.atan2(eye - p[1], Math.max(0.4, Math.hypot(dx, dz))), -0.6, 0.7);
        const trunk = k.chest * yaw;
        bend(pose, 'yaw', (trunk - (pose.spine.yaw || 0) * k.own) * late * ahead);
        pose.head.yaw = lerp(pose.head.yaw, clamp(yaw - trunk, -0.95, 0.95), w * ahead);
        pose.head.pitch = lerp(pose.head.pitch, clamp(0.7 * pitch - 0.5 * (pose.spine.pitch || 0), -0.4, 0.5), w * ahead);
      }
    }
  }

  const chest0 = new T.Matrix4();
  const chest1 = new T.Matrix4();
  const headM = new T.Matrix4();
  const X = new T.Vector3();
  const Z = new T.Vector3();
  const shoulder = new T.Vector3();
  const v1 = new T.Vector3();
  const v2 = new T.Vector3();
  const v3 = new T.Vector3();
  const aimQ = new T.Quaternion();
  const partQ = new T.Quaternion();
  const basis = new T.Matrix4();
  const at = new Float64Array(3);
  const rest = new Float64Array(3);

  const shoulderOf = (out, figure, chest, side) => out.set((side * figure.dims.shoulderX) / figure.dims.scale, RIG.shoulderY - RIG.lumbarY, 0).applyMatrix4(chest);
  /** Adds `[outward, up, forward]` in metres to a point, on the axes of the chest. */
  function shift(p, side, o, u, f, k) {
    p[0] += k * (side * o * X.x + f * Z.x);
    p[1] += k * u;
    p[2] += k * (side * o * X.z + f * Z.z);
  }

  /** Stage point of every place of a hand. */
  function placeSpots(h, figure, side, size, seedless, clearShifts = null) {
    const s = figure.scale;
    const reach = 0.90 * (RIG.upperArm + RIG.forearm) * s;
    for (let j = 0; j < h.moves.length; j++) {
      const m = h.moves[j];
      const o = 3 * j;
      if (m.home) {
        for (let k = 0; k < 3; k++) h.spots[o + k] = rest[k];
      } else if (m.toward) {
        for (let k = 0; k < 3; k++) h.spots[o + k] = lerp(h.spots[o - 3 + k], rest[k], m.toward);
      } else if (m.in === 'world') {
        // Out of reach it is pointed at with a nearly straight arm.
        v1.fromArray(m.to).sub(shoulder);
        const l = v1.length() || 1;
        const near = l - 0.5 * (l - reach + Math.hypot(l - reach, 0.03 * s));
        v1.multiplyScalar(near / l).add(shoulder).toArray(h.spots, o);
      } else if (m.in === 'head') {
        v1.set(side * m.to[0], m.to[1], m.to[2]).applyMatrix4(headM).toArray(h.spots, o);
      } else {
        const own = m.in === 'home';
        seedless[0] = own ? rest[0] : shoulder.x;
        seedless[1] = own ? rest[1] : shoulder.y;
        seedless[2] = own ? rest[2] : shoulder.z;
        const up = own ? m.to[1] * size : m.to[1] < -0.3 ? m.to[1] : lerp(-0.3, m.to[1], size);
        shift(seedless, side, m.to[0] * size, up, m.to[2] * size, s);
        for (let k = 0; k < 3; k++) h.spots[o + k] = seedless[k];
      }
      if (clearShifts && !m.home && !m.toward) {
        const cs = clearShifts[j];
        if (cs && (cs[0] || cs[1] || cs[2])) {
          seedless[0] = h.spots[o]; seedless[1] = h.spots[o + 1]; seedless[2] = h.spots[o + 2];
          shift(seedless, side, cs[0], cs[1], cs[2], s);
          h.spots[o] = seedless[0]; h.spots[o + 1] = seedless[1]; h.spots[o + 2] = seedless[2];
        }
      }
    }
  }
  const work = new Float64Array(3);
  const _postureBuf = {};
  const _headInv = new T.Matrix4();
  const _headV = new T.Vector3();
  let _planningClear = false;

  const smoothPos = (x, eps = 0.014) => 0.5 * (x + Math.hypot(x, eps) - eps);

  /** Builds a canonical root-at-origin rest pose matching `pose`'s posture (standing or seated). */
  function canonicalBase(figure, pose) {
    const s = figure.dims.scale;
    const seated = pose.hips.dy < figure.dims.hipStand * 0.82;
    if (!seated) return figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    const seatH = clamp(pose.hips.dy - figure.dims.seatDrop, 0.25 * s, 0.70 * s);
    const r = pose.root;
    const sn = Math.sin(r.yaw || 0), cs = Math.cos(r.yaw || 0);
    const fp = pose.feet[0].pos;
    const ff = clamp((fp[0] - r.x) * sn + (fp[2] - r.z) * cs, 0.14 * s, 0.55 * s);
    return figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: seatH, footForward: ff });
  }

  /** Head ellipsoid + neck cylinder penetration depth of hand `i` (used for `in: 'head'` gestures). */
  function headNeckDepthOf(figure, i) {
    const s = figure.dims.scale;
    figure.root.updateMatrixWorld(true);
    _headInv.copy(figure.head.matrixWorld).invert();
    let worst = 0;
    const checkPt = (wx, wy, wz, rad) => {
      _headV.set(wx, wy, wz).applyMatrix4(_headInv);
      const q = Math.hypot(_headV.x / 0.10, _headV.y / 0.136, _headV.z / 0.11);
      const dH = (1 - q) * 0.10 * s + rad;
      if (dH > worst) worst = dH;
      if (_headV.y >= -0.22 && _headV.y <= -0.02) {
        const dN = (0.056 - Math.hypot(_headV.x, _headV.z)) * s + rad;
        if (dN > worst) worst = dN;
      }
    };
    const rig = figure.hands[i];
    const posA = rig.mitt?.geometry?.attributes?.position;
    if (posA) {
      const mw = rig.mitt.matrixWorld;
      for (let k = 0; k < posA.count; k += 4) {
        _headV.fromBufferAttribute(posA, k).applyMatrix4(mw);
        checkPt(_headV.x, _headV.y, _headV.z, 0.002 * s);
      }
    }
    const el = figure.state.hands[i].elbow, wr = figure.state.hands[i].wrist;
    for (let k = 1; k <= 4; k++) {
      const f = k * 0.25;
      checkPt(lerp(el.x, wr.x, f), lerp(el.y, wr.y, f), lerp(el.z, wr.z, f), 0.038 * s);
    }
    return worst;
  }

  /**
   * Plans ONE constant natural elbow swivel offset + minimal smooth per-move & transit clearance
   * against `figure`'s dressed body outline for act `a`, hand `i`. Cached per `(outline, act, hand, posture)`.
   */
  function planHandClearance(figure, pose, a, i) {
    const plan = a.hands[i];
    if (!figure.garments || !plan || plan.moves[0].keep) return null;
    const outl = bodyOutlineOf(figure);
    if (!outl._talkActClear) outl._talkActClear = new WeakMap();
    let actMap = outl._talkActClear.get(a);
    if (!actMap) { actMap = new Map(); outl._talkActClear.set(a, actMap); }
    const seated = pose.hips.dy < figure.dims.hipStand * 0.82;
    const key = `${i}|${seated ? 's' : 'u'}|${Math.round(pose.hips.dy * 40)}`;
    const hit = actMap.get(key);
    if (hit !== undefined) return hit;

    const s = figure.dims.scale;
    const side = i ? 1 : -1;
    const relaxed = (figure.standingSwivel ?? -0.72) > -0.4;
    const { moves } = plan;
    const n = moves.length;
    const hasHeadMove = moves.some((m) => m.in === 'head');
    const cBase = canonicalBase(figure, pose);
    const saved = figure.pose ? clonePose(figure.pose) : null;
    const savedChest1 = chest1.clone();
    const savedHeadM = headM.clone();
    const savedX = X.clone();
    const savedZ = Z.clone();

    const probeTimes = [];
    for (let j = 0; j < n; j++) {
      const m = moves[j];
      if (!m.home) {
        const tSettle = moves[j + 1] ? Math.min(m.start + m.take, moves[j + 1].start) : m.start + m.take;
        probeTimes.push(tSettle);
        probeTimes.push(m.start + 0.5 * m.take);
      }
    }
    const moveShifts = Array.from({ length: n }, () => [0, 0, 0]);
    const arcShifts = Array.from({ length: n }, () => [0, 0, 0]);
    let bestDsw = 0;

    const evalWith = (tEval, dSw, mSh, aSh) => {
      const p = clonePose(cBase);
      const prevPlan = _planningClear;
      _planningClear = true;
      try {
        const v = values(a.who, tEval, {});
        bend(p, 'pitch', v.lean);
        bend(p, 'yaw', v.twist);
        bend(p, 'roll', v.tilt);
        p.head.pitch += v.pitch;
        p.head.yaw += v.yaw - 0.55 * v.twist;
        p.head.roll += v.roll - 0.5 * v.tilt;
        p.chestLift = (p.chestLift || 0) + v.lift * figure.scale;
        p.shoulderBreath = (p.shoulderBreath || 0) + 0.55 * v.lift * figure.scale;
        chestOf(chest1, p, figure.scale, headM);
        Z.set(0, 0, 1).transformDirection(chest1).setY(0).normalize();
        X.set(Z.z, 0, -Z.x);
        placeHand(p, figure, a, i, tEval, 1, { dSwivel: dSw, moveShifts: mSh, arcShifts: aSh });
      } finally {
        _planningClear = prevPlan;
      }
      return p;
    };

    const swCands = relaxed
      ? [0, 0.14, 0.28, 0.42, 0.58, 0.74, 0.92, 1.12, -0.14]
      : [0, -0.16, 0.16, 0.32, 0.48, 0.66, -0.32];

    restClothes(figure, () => {
      // 1. Choose ONE constant natural elbow swivel offset for the whole act.
      let bestCost = Infinity;
      const isHomeAct = moves.every((m) => m.home || m.in === 'home');
      const isSelfAct = moves.some((m) => m.self);
      const swMargin = isHomeAct ? -0.002 * s : isSelfAct ? 0.001 * s : 0.003 * s;
      for (let ci = 0; ci < swCands.length; ci++) {
        const dSw = swCands[ci];
        let worstD = 0, worstAbd = 0, badP = 0;
        for (let pi = 0; pi < probeTimes.length; pi++) {
          const p = evalWith(probeTimes[pi], dSw, moveShifts, arcShifts);
          applyRaw(figure, p);
          outl.update(null, { unpressed: true });
          const bd = armDepth(figure, i, { outline: outl, includeHand: true, from06: false, signed: true, skipUpdate: true });
          const hd = hasHeadMove ? headNeckDepthOf(figure, i) : 0;
          const pen = Math.max(0, bd + swMargin) + hd;
          if (pen > worstD) worstD = pen;
          readArmPosture(figure, i, _postureBuf);
          if (_postureBuf.abduction > worstAbd) worstAbd = _postureBuf.abduction;
          if (_postureBuf.drawnIn > ARM_POSTURE_LIMITS.drawnIn && _postureBuf.goesOut > ARM_POSTURE_LIMITS.goesOut) badP += 10;
          if (_postureBuf.behind > ARM_POSTURE_LIMITS.behind) badP += 8 * (_postureBuf.behind - ARM_POSTURE_LIMITS.behind);
          if (_postureBuf.raised < ARM_POSTURE_LIMITS.raised && _postureBuf.level > ARM_POSTURE_LIMITS.level) {
            badP += 8 * (_postureBuf.level - ARM_POSTURE_LIMITS.level);
          }
        }
        const cost = worstD * 1000 + badP * 40 + Math.max(0, worstAbd - 46.0) * 12 + Math.abs(dSw) * 0.5;
        if (cost < bestCost) { bestCost = cost; bestDsw = dSw; }
        if (worstD <= 1e-5 && badP === 0 && worstAbd <= 46.0 && dSw === 0) break;
      }

      // 2. If any move target still touches trunk/thigh/head with the chosen swivel, gently shift it forward/outward.
      for (let j = 0; j < n; j++) {
        const m = moves[j];
        if (m.home || m.toward || m.in === 'world') continue;
        const tSettle = moves[j + 1] ? Math.min(m.start + m.take, moves[j + 1].start) : m.start + m.take;
        const p = evalWith(tSettle, bestDsw, moveShifts, arcShifts);
        applyRaw(figure, p);
        outl.update(null, { unpressed: true });
        const bd = armDepth(figure, i, { outline: outl, includeHand: true, from06: false, signed: true, skipUpdate: true });
        const hd = m.in === 'head' ? headNeckDepthOf(figure, i) : 0;
        const thresh = m.in === 'home' ? 0.002 * s : m.self ? 0.0005 * s : -0.003 * s;
        if (bd > thresh || hd > 0.001 * s) {
          const p0 = p.hands[i].pos.slice();
          if (bd > thresh) {
            clearArms(figure, p, {
              hands: [i], outline: outl, gap: (m.in === 'home' ? 0.003 : m.self ? 0.001 : 0.007) * s, rounds: 10,
              swivelWeight: 6.0, posWeights: [0.06, m.in === 'home' ? 0.50 : 0.14, 0.04], maxAbduction: 46, includeHand: true,
            });
          }
          const dx = p.hands[i].pos[0] - p0[0];
          const dy = p.hands[i].pos[1] - p0[1];
          const dz = p.hands[i].pos[2] - p0[2];
          let dOut = (side * (dx * X.x + dz * X.z)) / s;
          let dUp = m.in === 'home' ? 0 : dy / s;
          let dFwd = (dx * Z.x + dz * Z.z) / s;
          if (hd > 0.001 * s) { dOut += 0.012 + 0.5 * hd / s; dFwd += 0.018 + hd / s; }
          moveShifts[j] = [dOut, dUp, dFwd];
        }
      }

      // 3. Check transit midpoints (including return home) and boost outward/forward arc smoothly if needed.
      for (let j = 0; j < n; j++) {
        const m = moves[j];
        if (m.toward) continue;
        // Fast in-home micro-gestures (e.g. knee tap) cannot absorb a large horizontal bump without kinking acceleration.
        if (m.in === 'home' && m.take < 0.55) continue;
        const tMid = m.start + 0.5 * m.take;
        const midThresh = (m.home || m.in === 'home') ? 0.002 * s : m.self ? 0.0005 * s : -0.002 * s;
        const arcStep = m.self ? 0.008 : 0.025;
        const arcRounds = m.self ? 6 : 4;
        for (let stepA = 0; stepA <= arcRounds; stepA++) {
          const p = evalWith(tMid, bestDsw, moveShifts, arcShifts);
          applyRaw(figure, p);
          outl.update(null, { unpressed: true });
          const bd = armDepth(figure, i, { outline: outl, includeHand: true, from06: false, signed: true, skipUpdate: true });
          if (bd <= midThresh) break;
          arcShifts[j][0] += arcStep;
          arcShifts[j][2] += arcStep;
        }
      }
      if (saved) { applyRaw(figure, saved); figure.root.updateMatrixWorld(true); }
    });
    chest1.copy(savedChest1);
    headM.copy(savedHeadM);
    X.copy(savedX);
    Z.copy(savedZ);

    const anyShift = moveShifts.some((q) => q[0] || q[1] || q[2]) || arcShifts.some((q) => q[0] || q[1] || q[2]);
    const res = Math.abs(bestDsw) > 1e-6 || anyShift ? { dSwivel: bestDsw, moveShifts, arcShifts } : null;
    actMap.set(key, res);
    return res;
  }

  /**
   * Calibrates once per `(figure, posture)` how much smooth outward/swivel clearance each resting arm
   * needs when the trunk leans forward, twists left/right, or tilts during speech/listening.
   */
  function restingClearCalib(figure, pose) {
    const outl = bodyOutlineOf(figure);
    if (!outl._talkRestClear) outl._talkRestClear = new Map();
    const seated = pose.hips.dy < figure.dims.hipStand * 0.82;
    const key = `${seated ? 's' : 'u'}|${Math.round(pose.hips.dy * 40)}`;
    const hit = outl._talkRestClear.get(key);
    if (hit) return hit;

    const s = figure.dims.scale;
    const cBase = canonicalBase(figure, pose);
    const saved = figure.pose ? clonePose(figure.pose) : null;
    const CASES = [
      ['lean', 'pitch', 0.18],
      ['yawP', 'yaw', 0.35],
      ['yawN', 'yaw', -0.35],
      ['tiltP', 'roll', 0.10],
      ['tiltN', 'roll', -0.10],
    ];
    const calib = [{}, {}];

    restClothes(figure, () => {
      for (const [name, axis, mag] of CASES) {
        const p = clonePose(cBase);
        bend(p, axis, mag);
        const p0 = [p.hands[0].pos.slice(), p.hands[1].pos.slice()];
        const sw0 = [p.hands[0].swivel || 0, p.hands[1].swivel || 0];
        // Try elbow swivel ONLY first so resting hands stay anchored whenever opening the elbow clears the coat.
        clearArms(figure, p, {
          hands: [0, 1], hold: [true, true], outline: outl, gap: (seated ? 0.004 : 0.008) * s, rounds: 10,
          swivelWeight: 0.010, maxAbduction: 44, includeHand: true,
        });
        applyRaw(figure, p);
        outl.update(null, { unpressed: true });
        const needPos = [];
        for (let i = 0; i < 2; i++) {
          if (armDepth(figure, i, { outline: outl, includeHand: true, from06: false, signed: true, skipUpdate: true }) > (seated ? 0.0 : -0.002 * s)) needPos.push(i);
        }
        if (needPos.length) {
          clearArms(figure, p, {
            hands: needPos, outline: outl, gap: (seated ? 0.003 : 0.008) * s, rounds: 10,
            swivelWeight: 0.010, posWeights: [seated ? 0.08 : 0.04, seated ? 0.80 : 0.14, seated ? 0.14 : 0.05], maxAbduction: 44, includeHand: true,
          });
        }
        for (let i = 0; i < 2; i++) {
          const side = i ? 1 : -1;
          const dx = p.hands[i].pos[0] - p0[i][0];
          const dy = p.hands[i].pos[1] - p0[i][1];
          const dz = p.hands[i].pos[2] - p0[i][2];
          calib[i][name] = {
            sw: (p.hands[i].swivel || 0) - sw0[i],
            out: (side * dx) / s,
            up: seated ? Math.max(0, dy / s) : dy / s,
            fwd: dz / s,
          };
        }
      }
      if (saved) { applyRaw(figure, saved); figure.root.updateMatrixWorld(true); }
    });
    if (outl._talkRestClear.size > 16) outl._talkRestClear.clear();
    outl._talkRestClear.set(key, calib);
    return calib;
  }

  /** Leads one hand of a pose. `free` is the share of the hand that nothing else needs. */
  function placeHand(pose, figure, a, i, t, free, overrideClear = undefined) {
    const plan = a.hands[i];
    const { moves } = plan;
    const n = moves.length;
    const h = pose.hands[i];
    const s = figure.scale;
    const side = i ? 1 : -1;
    const size = a.person.size;
    const F = TALK_TIMING.follow;
    const all = weigh(plan.pos, moves, t, 0);
    const we0 = weigh(plan.elbow, moves, t, F.elbow);
    const ww0 = weigh(plan.wrist, moves, t, F.wrist, 1.06);
    const wf = weigh(plan.fingers, moves, t, F.fingers, 1.12, 0.72);
    if (all <= 0 && wf <= 0 && we0 <= 0 && ww0 <= 0) return;
    const clearAct = overrideClear !== undefined ? overrideClear : null;
    shoulderOf(shoulder, figure, chest1, side);
    for (let k = 0; k < 3; k++) rest[k] = h.pos[k];
    placeSpots(plan, figure, side, size, work, clearAct?.moveShifts ?? null);

    let floor = rest[1];
    for (let k = 0; k < 3; k++) at[k] = rest[k] * (1 - all);
    for (let j = 0; j < n; j++) {
      const o = 3 * j;
      const w = plan.pos[j];
      if (w) for (let k = 0; k < 3; k++) at[k] += w * plan.spots[o + k];
      floor = Math.min(floor, plan.spots[o + 1]);
      const b = bump(t, moves[j].start, moves[j].take);
      if (b > 0) {
        const aSh = clearAct?.arcShifts?.[j];
        const ao = moves[j].arc[0] + (aSh ? aSh[0] : 0);
        const au = moves[j].arc[1] + (aSh ? aSh[1] : 0);
        const af = moves[j].arc[2] + (aSh ? aSh[2] : 0);
        shift(at, side, ao, au, af, b * s);
      }
    }
    let flick = 0;
    let letGo = 0;
    const home = moves[n - 1];
    const lag = F.wrist * 0.6;
    for (let j = 0; j < plan.small.length; j++) {
      const q = plan.small[j];
      let w;
      let turn;
      if (q.hold) {
        w = step(t, q.from, q.take) - step(t, home.start, home.take);
        turn = step(t, q.from + 0.08, q.take) - step(t, home.start + 0.05, home.take);
        letGo += q.relax * (step(t, q.from + 0.1, q.take) - step(t, q.until + 0.05, 0.4));
      } else {
        const start = q.hit - TALK_PROFILES.even.arrive * q.down;
        w = step(t, start, q.down) - q.back * step(t, q.hit + 0.02, q.up) - (1 - q.back) * step(t, home.start, home.take);
        turn = step(t, start + lag, q.down) - step(t, q.hit + 0.02 + lag, q.up);
      }
      if (w) shift(at, side, q.by[0], q.by[1], q.by[2], w * s);
      flick += q.wrist * DEG * turn;
    }
    // Never quite still in the air, and a little beyond the place at the end of a stroke.
    const seed = a.seed + 40 * i;
    const airy = all * (plan.calm ? 0.5 : 1);
    if (airy > 0) {
      shift(at, side, 0.017 * drift(t, seed + 7, 0.62), 0.014 * drift(t, seed + 8, 0.5), 0.016 * drift(t, seed + 9, 0.7), airy * s);
      flick += airy * 6.5 * DEG * drift(t, seed + 10, 0.55);
    }
    let past = 0;
    for (let j = 0; j < n; j++) {
      const m = moves[j];
      if (!m.over || m.home) continue;
      const top = m.start + TALK_PROFILES[m.speed].arrive * m.take;
      const o = 3 * j;
      let l = 0;
      for (let k = 0; k < 3; k++) {
        work[k] = plan.spots[o + k] - (j ? plan.spots[o - 3 + k] : rest[k]);
        l += work[k] * work[k];
      }
      l = Math.sqrt(l) || 1;
      const b = 0.055 * m.over * bump(t, top - 0.17, 0.36) * Math.min(1, (0.3 * s) / l);
      for (let k = 0; k < 3; k++) at[k] += b * work[k];
      past += m.over * bump(t, top - 0.13, 0.42) * Math.min(1, l / (0.25 * s));
    }
    // Table, sill or knee under a resting hand is a floor: nothing sinks below it unless a place lies lower.
    const high = at[1] - floor;
    at[1] = floor + 0.5 * (high + Math.hypot(high, 0.006 * s * clamp(all, 0, 1)));
    for (let k = 0; k < 3; k++) h.pos[k] = lerp(rest[k], at[k], free);

    // A hand that carries something keeps its grip and turn.
    if (moves[0].keep) return;

    let e = 0;
    let palm = 0;
    let wrist = 0;
    let turned = 0;
    for (let j = 0; j < n; j++) {
      e += plan.elbow[j] * moves[j].elbow;
      palm += plan.wrist[j] * moves[j].turned;
      wrist += plan.wrist[j] * moves[j].wrist;
      turned += plan.wrist[j] * moves[j].turn;
    }
    // Elbow: outward from where a hanging arm has it, whatever arm posture the figure has.
    const we = we0 * free;
    if (figure.standingSwivel > -0.4) h.swivel = (h.swivel || 0) * (1 - we) + e * free;
    else {
      const out = clamp(Math.abs(e) / 0.3, 0, 1);
      h.swivel = (h.swivel || 0) * (1 - we) - (0.6 * we + e * free);
      h.elbowCarry = (h.elbowCarry || 0) * (1 - we) + we * (1 - out);
    }
    if (clearAct?.dSwivel) h.swivel = (h.swivel || 0) + clearAct.dSwivel * we;
    if (h.floor != null) h.floor -= 0.6 * we;
    const ww = ww0 * free;
    h.roll = (h.roll || 0) * (1 - ww) - palm * free * DEG;

    // A loose hand hangs back while it is carried: it bends against the movement, a little late.
    weigh(plan.early, moves, t - 0.07, 0);
    weigh(plan.late, moves, t - 0.03, 0);
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (let j = 0; j < n; j++) {
      const d = ((plan.late[j] - plan.early[j]) / 0.04) * moves[j].loose;
      const o = 3 * j;
      sx += d * (plan.spots[o] - rest[0]);
      sy += d * (plan.spots[o + 1] - rest[1]);
      sz += d * (plan.spots[o + 2] - rest[2]);
    }
    const facing = -h.roll;
    const across = side * (sx * X.x + sz * X.z);
    const flex = Math.cos(facing) * sy + Math.sin(facing) * across;
    const dev = -Math.sin(facing) * sy + Math.cos(facing) * across;
    const bendBy = (flick + 0.13 * past + wrist * DEG + 0.42 * Math.tanh((0.62 * flex) / s)) * free;
    const turnBy = (turned * DEG + 0.14 * Math.tanh((0.5 * dev) / s)) * free;

    let shape = h.shape;
    if (wf > 0) {
      let have = 0;
      let mixed = null;
      for (let j = 0; j < n; j++) {
        const w = plan.fingers[j];
        if (w <= 1e-6 || moves[j].home) continue;
        have += w;
        mixed = mixed ? blendHandShape(mixed, moves[j].shape, w / have) : moves[j].shape;
      }
      // Presets and jointed poses hold at slightly different points, so a preset lets go as a preset.
      if (mixed && letGo > 0.001) mixed = blendHandShape(mixed, mixed.joints ? HAND_POSES.relaxed : HAND_PRESETS.relaxed, clamp(letGo * (plan.counts ? 0.35 : 1), 0, 0.6));
      if (mixed) shape = blendHandShape(shape, mixed, clamp(have * free, 0, 1));
    }
    const plain = typeof shape === 'string' ? shapeOf(shape) : shape ?? HAND_PRESETS.relaxed;
    h.shape = Math.abs(bendBy) + Math.abs(turnBy) > 1e-7 ? { ...plain, wristPitch: (plain.wristPitch || 0) + bendBy, wristYaw: (plain.wristYaw || 0) + turnBy } : plain;

    // Hands that touch something are turned outright; all others follow the forearm.
    const held = (h.quat ? h.hold ?? 1 : 0) * (1 - ww);
    let wa = 0;
    for (let j = 0; j < n; j++) {
      const m = moves[j];
      if (!m.aim) continue;
      const next = moves[j + 1];
      const w = Math.max(0, step(t, m.start + 0.02, m.take * 1.04) - (next ? step(t, next.start - 0.02, Math.min(0.42, next.take * 0.7)) : 0)) * free;
      if (w <= 0) continue;
      direction(v1, m.aim.fingers, side, m.aim.in);
      direction(v2, m.aim.palm, side, m.aim.in).negate();
      v2.addScaledVector(v1, -v2.dot(v1)).normalize();
      partQ.setFromRotationMatrix(basis.makeBasis(v3.crossVectors(v2, v1), v2, v1));
      wa += w;
      if (wa === w) aimQ.copy(partQ);
      else aimQ.slerp(partQ, w / wa);
    }
    if (wa > 0) {
      if (h.quat && held > 0) aimQ.slerp(partQ.fromArray(h.quat), held / (held + wa));
      h.quat = aimQ.toArray(Array.isArray(h.quat) ? h.quat : []);
      h.hold = clamp(held + wa, 0, 1);
    } else h.hold = held;
  }

  function direction(out, [o, u, f], side, frame) {
    if (frame === 'head') return out.set(side * o, u, f).transformDirection(headM);
    return out.set(side * o * X.x + f * Z.x, u, side * o * X.z + f * Z.z).normalize();
  }

  /** A nearly straight arm goes along when its shoulder rises or leans away, instead of being pulled off its place. */
  function follow(pose, figure, on) {
    const s = figure.scale;
    const reach = 0.975 * (RIG.upperArm + RIG.forearm + 0.062) * s;
    for (let i = 0; i < 2; i++) {
      const p = pose.hands[i].pos;
      const side = i ? 1 : -1;
      const was = v3.fromArray(p).distanceTo(shoulderOf(v1, figure, chest0, side));
      const l = v3.distanceTo(shoulderOf(v2, figure, chest1, side));
      const over = l - Math.max(Math.min(was, 1.02 * reach), reach);
      const back = (0.5 * on * (over + Math.hypot(over, 0.016 * s))) / l;
      if (back > 1e-5) v3.lerp(v2, back).toArray(p);
    }
  }

  const live = {};
  const upright = new T.Vector3(0, 1, 0);

  /** A hand that only lies on a knee or a table turns a little with its forearm when the trunk turns over it. */
  function swivelRest(pose, turn) {
    if (Math.abs(turn) < 1e-9) return;
    for (let i = 0; i < 2; i++) {
      const h = pose.hands[i];
      if (h.shape !== HAND_PRESETS.rest_flat || !h.quat || h.grip) continue;
      aimQ.setFromAxisAngle(upright, REST_TURN * turn).multiply(partQ.fromArray(h.quat)).toArray(h.quat);
    }
  }

  function layer(pose, figure, who, now, { busy = null, gaze: looks = true } = {}) {
    const mine = actsOf.get(who);
    if (!mine) return pose;
    let any = false;
    for (let n = 0; n < mine.length && !any; n++) any = !Number.isNaN(within(mine[n], now));
    if (!any) return pose;
    for (let n = 0; n < mine.length; n++) {
      if (!mine[n].adjust) continue;
      const t = within(mine[n], now);
      if (!Number.isNaN(t)) mine[n].adjust(pose, figure, t);
    }
    const basePitch = pose.spine.pitch || 0;
    const facing = pose.spine.yaw || 0;
    const baseRoll = pose.spine.roll || 0;
    // Warm up per-act active-hand clearance caches BEFORE filling live chest1/headM/X/Z/plan buffers.
    const actClears = [];
    if (figure.garments && !_planningClear) {
      for (let n = 0; n < mine.length; n++) {
        const a = mine[n];
        const t = within(a, now);
        if (Number.isNaN(t)) continue;
        for (let i = 0; i < 2; i++) {
          const need = typeof busy === 'function' ? busy(i, now) : busy?.[i] ?? 0;
          if (!a.hands[i] || need >= 1 || t <= a.hands[i].from || t >= a.hands[i].until) continue;
          actClears.push([a, i, planHandClearance(figure, pose, a, i)]);
        }
      }
    }
    if (looks) gaze(pose, figure, mine, now);
    const v = values(who, now, live);
    chestOf(chest0, pose, figure.scale);
    bend(pose, 'pitch', v.lean);
    bend(pose, 'yaw', v.twist);
    bend(pose, 'roll', v.tilt);
    // The head keeps its direction while the chest turns and tilts under it.
    pose.head.pitch += v.pitch;
    pose.head.yaw += v.yaw - 0.55 * v.twist;
    pose.head.roll += v.roll - 0.5 * v.tilt;
    pose.chestLift = (pose.chestLift || 0) + v.lift * figure.scale;
    pose.shoulderBreath = (pose.shoulderBreath || 0) + 0.55 * v.lift * figure.scale;
    swivelRest(pose, pose.spine.yaw - facing);
    // Keep resting/listening arms gently outside the dressed coat BEFORE active gestures blend off them
    // (guarantees C2 continuity with zero kink when an act begins or ends).
    if (figure.garments && !_planningClear) {
      const dP = (pose.spine.pitch || 0) - basePitch;
      const dY = (pose.spine.yaw || 0) - facing;
      const dR = (pose.spine.roll || 0) - baseRoll;
      if (Math.abs(dP) + Math.abs(dY) + Math.abs(dR) > 1e-4) {
        const calib = restingClearCalib(figure, pose);
        const wL = smoothPos(dP) / 0.18;
        const wYP = smoothPos(dY) / 0.35;
        const wYN = smoothPos(-dY) / 0.35;
        const wTP = smoothPos(dR) / 0.10;
        const wTN = smoothPos(-dR) / 0.10;
        const rYaw = pose.root.yaw || 0;
        const csR = Math.cos(rYaw), snR = Math.sin(rYaw);
        const s = figure.dims.scale;
        for (let i = 0; i < 2; i++) {
          const need = typeof busy === 'function' ? busy(i, now) : busy?.[i] ?? 0;
          const h = pose.hands[i];
          if (need >= 1 || !h || h.grip) continue;
          const free = 1 - need;
          const c = calib[i];
          const side = i ? 1 : -1;
          const dSwRaw = (wL * c.lean.sw + wYP * c.yawP.sw + wYN * c.yawN.sw + wTP * c.tiltP.sw + wTN * c.tiltN.sw) * free;
          // Smoothly cap combined multi-axis swivel so simultaneous lean + turn never wings a resting elbow past 48 deg.
          const dSw = 0.92 * Math.tanh(dSwRaw / 0.92);
          const dOut = (wL * c.lean.out + wYP * c.yawP.out + wYN * c.yawN.out + wTP * c.tiltP.out + wTN * c.tiltN.out) * free * s;
          const dUp = (wL * c.lean.up + wYP * c.yawP.up + wYN * c.yawN.up + wTP * c.tiltP.up + wTN * c.tiltN.up) * free * s;
          const dFwd = (wL * c.lean.fwd + wYP * c.yawP.fwd + wYN * c.yawN.fwd + wTP * c.tiltP.fwd + wTN * c.tiltN.fwd) * free * s;
          if (Math.abs(dSw) + Math.abs(dOut) + Math.abs(dUp) + Math.abs(dFwd) > 1e-6) {
            h.swivel = (h.swivel || 0) + dSw;
            h.pos[0] += side * dOut * csR + dFwd * snR;
            h.pos[1] += dUp;
            h.pos[2] += -side * dOut * snR + dFwd * csR;
          }
        }
      }
    }
    chestOf(chest1, pose, figure.scale, headM);
    // Axes turn with the chest about the vertical, so a lean does not carry the hand down with it.
    Z.set(0, 0, 1).transformDirection(chest1).setY(0).normalize();
    X.set(Z.z, 0, -Z.x);
    let acIdx = 0;
    for (let n = 0; n < mine.length; n++) {
      const a = mine[n];
      const t = within(a, now);
      if (Number.isNaN(t)) continue;
      for (let i = 0; i < 2; i++) {
        const need = typeof busy === 'function' ? busy(i, now) : busy?.[i] ?? 0;
        if (!a.hands[i] || need >= 1 || t <= a.hands[i].from || t >= a.hands[i].until) continue;
        const cEntry = (figure.garments && !_planningClear) ? actClears[acIdx++]?.[2] : null;
        placeHand(pose, figure, a, i, t, 1 - need, cEntry);
      }
    }
    if (v.awake > 0) follow(pose, figure, v.awake);
    return pose;
  }

  return Object.freeze({
    pose: (figure, base, who, t, opts) => layer(clonePose(base), figure, who, t, opts),
    layer, values, within, acts: Object.freeze(acts), words, loop, scale, warnings: Object.freeze(warnings), placeOf,
  });
}
