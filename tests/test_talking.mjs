#!/usr/bin/env node
/**
 * NEngine Talking & Listening Verification Suite
 *
 * `src/characters/talking.js` and `src/validation/talk_audit.js` in three conditions:
 *   - C1: two standing figures of 1.72 m and 1.80 m face each other
 *   - C2: a seated and a standing figure on a turned and shifted stage, across the join of a loop
 *   - C3: 1.54 m and 1.95 m, mitt hands and standard arms, the listener at the speaker's side
 * Every rule of the audit gets a planted fault that it has to find.
 *
 * Run: node tests/test_talking.mjs
 */

import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

import { THREE as T } from '../src/core/three.js';
import { createAtelier } from '../src/core/atelier.js';
import { createStageCamera, applyCamSpec, pixelsPerMetre, createProjector } from '../src/core/camera.js';
import { createFigure, clonePose } from '../src/characters/figures.js';
import { poseStandingIdle } from '../src/characters/standing.js';
import { poseSeatedIdle } from '../src/characters/seated.js';
import { createTalk, talkScale, timeSyllables, TALK_PROFILES, TALK_TIMING } from '../src/characters/talking.js';
import { TALK_LIMITS, auditTalk, recordTalk } from '../src/validation/talk_audit.js';
import { proveAudit } from '../src/validation/proof.js';
import { auditMotionEnvelope } from '../src/validation/motion_envelope.js';

let passed = 0;
let failed = 0;
/** Runs one check; what it returns is printed, so a count of zero can be seen. */
function test(name, run) {
  try {
    const note = run();
    passed++;
    console.log(`  [PASS] ${name}${note ? `: ${note}` : ''}`);
  } catch (error) {
    failed++;
    console.error(`  [FAIL] ${name}\n         ${error.message.split('\n').slice(0, 6).join('\n         ')}`);
  }
}

const FPS = 60;
const K = createAtelier();

// Made-up syllables: word, onset and end of the vowel, stress.
const SPEECH = {
  ask: { words: ['ba', 'mado', 'ki', 'tala'], syllables: [[0, 0.05, 0.2, 2], [1, 0.38, 0.5, 0], [1, 0.62, 0.8, 1], [2, 1.35, 1.5, 0], [3, 1.62, 1.78, 0], [3, 1.9, 2.15, 2]] },
  answer: { words: ['so', 'rena', 'mi', 'dalo', 'ne'], syllables: [[0, 0.04, 0.2, 1], [1, 0.36, 0.5, 0], [1, 0.62, 0.84, 2], [2, 1.0, 1.12, 0], [3, 1.62, 1.78, 0], [3, 1.96, 2.2, 2], [4, 2.42, 2.64, 1]] },
};
const measured = Object.fromEntries(Object.entries(SPEECH).map(([id, m]) => [id, { words: m.words, syllables: m.syllables.map(([word, on, off, stress]) => ({ word, on, off, stress, start: on - 0.04 })) }]));

const stage = () => {
  const g = new T.Group();
  g.name = 'TalkStage';
  return g;
};
const full = { upperBody: 'articulated', hands: 'articulated', armPosture: 'relaxed', coat: 'shirt' };

/** Two people, one question and one answer. `shift` moves both lines, `loop` closes the time. */
function scene({ name, a, b, optsA = full, optsB = full, sizeA = 1.72, sizeB = 1.8, seatedA = false, shift = 2, loop = Infinity, extra = {}, view = null }) {
  const g = stage();
  const A = createFigure(K, g, { name: `${name}A`, height: sizeA, ...optsA });
  const B = createFigure(K, g, { name: `${name}B`, height: sizeB, ...optsB });
  const figures = { A, B };
  const bases = { A: A.restPose(a, seatedA ? { posture: 'seated', seatHeight: 0.45 } : {}), B: B.restPose(b) };
  const words = timeSyllables({ ask: { speaker: 'A', start: shift, end: shift + 2.3 }, answer: { speaker: 'B', start: shift + 2.8, end: shift + 5.6 } }, measured);
  const face = Object.fromEntries(Object.entries(bases).map(([k, p]) => [k, [p.root.x, p.root.y + p.hips.dy + 0.68 * figures[k].scale, p.root.z]]));
  const at = words.at;
  const talk = createTalk({
    words, loop, view, placeOf: (who) => face[who], people: { A: { seed: 11 }, B: { seed: 29, size: 0.9 } },
    score: {
      lines: [
        { line: 'ask', to: 'B', body: [{ from: at('ask', 'tala') - 0.4, until: words.end('ask', 'tala') + 0.2, lean: 4, twist: 2 }], hands: { 0: [
          { start: at('ask', 'ba') - 0.55, take: 0.6, to: [0.05, -0.32, 0.25], shape: 'loose', palm: 60 },
          { hit: at('ask', 'mado'), take: 0.42, word: 'mado', to: [0.10, -0.16, 0.36], shape: 'open', palm: 84 },
          { hit: at('ask', 'tala'), take: 0.56, word: 'tala', to: [0.19, -0.24, 0.30], shape: 'open', palm: 118, speed: 'soft' },
          { to: 'home', start: words.end('ask', 'tala') + 0.12, take: 1.0 },
        ] } },
        { line: 'answer', to: 'A', head: [{ kind: 'shake', from: at('answer', 'mi'), yaw: 6, turns: [1, -0.8] }], hands: { 1: [
          { hit: at('answer', 'rena'), take: 0.7, word: 'rena', to: [0.14, -0.20, 0.32], shape: 'open', palm: 96, speed: 'soft' },
          { hit: at('answer', 'dalo'), take: 0.46, word: 'dalo', to: [0.06, -0.30, 0.30], shape: 'cupped', palm: 50 },
          { to: 'home', start: words.end('answer', 'ne') - 0.05, take: 0.9 },
        ] } },
      ],
      ...extra,
    },
  });
  const end = Number.isFinite(loop) ? Math.round(loop * FPS) - 1 : Math.round((shift + 8) * FPS);
  /** Applies both people at a frame; `spoil(pose, who, t)` plants a fault. */
  const evalFrame = (f, spoil = null) => {
    for (const who of ['A', 'B']) {
      const base = poseStandingOr(figures[who], bases[who], f / FPS, who === 'A' && seatedA, loop);
      const pose = talk.pose(figures[who], base, who, f / FPS);
      spoil?.(pose, who, f / FPS);
      figures[who].applyPose(pose);
    }
  };
  return { name, figures, bases, words, talk, evalFrame, end, loop };
}
function poseStandingOr(figure, base, t, seated, loop) {
  return seated ? base : poseStandingIdle(figure, base, t, { loopPeriod: Number.isFinite(loop) ? loop : null, freeHands: [false, false], amp: 0.6 });
}

const C1 = scene({ name: 'C1', a: { x: 0, y: 0, z: 0, yaw: 0.35 }, b: { x: 0.75, y: 0, z: 1.1, yaw: Math.PI + 0.3 } });
const C2 = scene({ name: 'C2', a: { x: 3, y: 0.2, z: -2, yaw: 1.9 }, b: { x: 4.2, y: 0.2, z: -2.7, yaw: -1.2 }, seatedA: true, shift: 9.2, loop: 12 });
const C3 = scene({ name: 'C3', a: { x: -1, y: 0, z: 0, yaw: 0 }, b: { x: 0, y: 0, z: 0.3, yaw: -0.6 }, sizeA: 1.54, sizeB: 1.95, optsA: { coat: 'jacket', upperBody: 'articulated' }, optsB: { coat: 'overcoat', upperBody: 'articulated' } });
const ALL = [C1, C2, C3];

const camera = createStageCamera();
applyCamSpec(camera, { azimuth: 35, elevation: 20, target: [0.4, 1.1, 0.6], halfHeight: 5 }, 16 / 9);
const HEIGHT = 1080;
const project = createProjector(camera, (HEIGHT * 16) / 9, HEIGHT);

const record = (s, spoil = null) => recordTalk(s.figures, (f) => s.evalFrame(f, spoil), 0, s.end, { fps: FPS });
const read = (r) => `${r.checked.lines} lines, ${r.checked.listeners} listeners, ${r.checked.aside} aside, ${r.checked.still} still, ${r.checked.shortLines} short, ${r.checked.hidden} hidden, ${r.checked.hands} hands, ${r.checked.strokes} strokes, ${r.checked.limbs} limbs, ${r.checked.frames} frames`;
const list = (r) => r.violations.map((v) => `${v.code} ${v.message}`).join('\n');

console.log('Planning');

test('Profiles start and end at rest and arrive before their end', () => {
  for (const p of Object.values(TALK_PROFILES)) {
    assert.equal(p.at(0), 0);
    assert.ok(Math.abs(p.at(1) - 1) < 1e-12 && p.arrive > 0.5 && p.arrive < 1);
    for (const u of [0.001, 0.999]) assert.ok(Math.abs(p.at(u) - Math.round(u)) < 1e-4);
    let last = 0;
    for (let u = 0; u <= 1; u += 0.01) { assert.ok(p.at(u) >= last - 1e-12); last = p.at(u); }
  }
});

test('Words are found by name and use, and a missing one is named', () => {
  const { words } = C1;
  assert.ok(Math.abs(words.at('ask', 'mado') - 2.62) < 1e-9 && Math.abs(words.end('ask', 'mado') - 2.8) < 1e-9);
  assert.ok(Math.abs(words.firstWord('ask') - 2.2) < 1e-9);
  assert.equal(words.pauses('ask').length, 1);
  assert.throws(() => words.at('ask', 'other'), /no word "other".*it says: ba mado ki tala/);
  assert.throws(() => words.at('ask', 'ba', 1), RangeError);
});

test('A stroke is timed to arrive just before its vowel', () => {
  for (const s of ALL) for (const a of s.talk.acts) for (const h of a.hands) if (h) for (const m of h.moves) {
    if (m.hit == null) continue;
    const there = m.start + TALK_PROFILES[m.speed].arrive * m.take;
    assert.ok(Math.abs(there - (m.hit - TALK_TIMING.lead)) < 1e-9);
  }
});

test('Impossible scores are refused', () => {
  const plan = (hands, more = {}) => () => createTalk({ words: C1.words, score: { lines: [{ line: 'ask', hands: { 0: hands }, ...more }] } });
  const home = { to: 'home', start: 5, take: 0.8 };
  assert.throws(plan([{ hit: 3, to: [0, 0, 0.3] }]), /last move must go home/);
  assert.throws(plan([{ to: [0, 0, 0.3] }, home]), /needs "hit" or "start"/);
  assert.throws(plan([{ hit: 3, to: [0, 0.3] }, home]), /needs a place/);
  assert.throws(plan([{ start: 4, take: 1, to: [0, 0, 0.3] }, { start: 3, take: 0.4, to: [0, 0, 0.3] }, home]), /out of order/);
  assert.throws(plan([{ start: 2, take: 2, to: [0, 0, 0.3] }, { start: 3, take: 0.4, to: [0, 0, 0.3] }, home]), /ends before the one it follows/);
  assert.throws(plan([{ start: 2, to: [0, 0, 0.3], shape: 'claw' }, home]), /Unknown hand shape/);
  assert.throws(() => createTalk({ words: C1.words, score: { lines: [{ line: 'none' }] } }), /Unknown line/);
  assert.throws(() => createTalk({ words: C1.words, loop: 3, score: { lines: [{ line: 'ask' }] } }), /longer than the loop/);
});

test('No part of an act is cut off: head, trunk and hands are at rest at both ends', () => {
  let count = 0;
  for (const s of ALL) for (const a of s.talk.acts) {
    const alone = createTalk({ words: s.words, placeOf: s.talk.placeOf, people: { A: { seed: 11 }, B: { seed: 29, size: 0.9 } }, score: { lines: [], listeners: [] } });
    assert.equal(alone.acts.length, 0);
    for (const edge of [a.from + 1e-6, a.until - 1e-6]) {
      const others = s.talk.acts.filter((q) => q !== a && q.who === a.who && !Number.isNaN(s.talk.within(q, edge)));
      if (others.length) continue;
      const v = s.talk.values(a.who, edge);
      for (const k of ['pitch', 'yaw', 'roll', 'lean', 'twist', 'tilt', 'lift']) assert.ok(Math.abs(v[k]) < 1e-6, `${s.name} ${a.label} ${k} is ${v[k]} at ${edge.toFixed(2)} s`);
      count++;
    }
  }
  assert.ok(count >= 6);
  return `${count} edges`;
});

console.log('Pose');

test('The base pose is not changed and outside an act nothing is added', () => {
  for (const s of ALL) for (const who of ['A', 'B']) {
    const base = s.bases[who];
    const before = JSON.stringify(base);
    s.talk.pose(s.figures[who], base, who, 3);
    assert.equal(JSON.stringify(base), before);
    const calm = s.loop === 12 ? 6.5 : 0.2;
    assert.equal(JSON.stringify(s.talk.pose(s.figures[who], base, who, calm)), JSON.stringify(clonePose(base)));
  }
});

test('Frames may be asked for in any order', () => {
  let count = 0;
  for (const s of ALL) {
    const frames = Array.from({ length: 60 }, (_, i) => Math.round((i / 59) * s.end));
    const take = (f) => JSON.stringify(['A', 'B'].map((who) => s.talk.pose(s.figures[who], s.bases[who], who, f / FPS)));
    const forward = frames.map(take);
    const back = [...frames].reverse().map(take).reverse();
    const mixed = frames.map((_, i) => (i * 37) % 60);
    mixed.forEach((i) => assert.equal(take(frames[i]), forward[i]));
    assert.deepEqual(back, forward);
    count += frames.length;
  }
  return `${count} frames in three orders`;
});

test('Talk runs on across the join of the loop', () => {
  const { talk, figures, bases, loop } = C2;
  let count = 0;
  for (const who of ['A', 'B']) for (const t of [0, 0.4, 1.3, 11.99]) {
    const a = talk.pose(figures[who], bases[who], who, t);
    const b = talk.pose(figures[who], bases[who], who, t + (t < 6 ? loop : -loop));
    a.hands.forEach((h, i) => h.pos.forEach((x, k) => assert.ok(Math.abs(x - b.hands[i].pos[k]) < 1e-9)));
    count++;
  }
  assert.ok(talk.acts.some((a) => a.until > loop), 'one act has to cross the join');
  return `${count} times`;
});

test('A busy hand is left where the pose has it', () => {
  for (const s of ALL) {
    const t = s.words.at('ask', 'tala');
    const f = s.figures.A;
    const free = s.talk.pose(f, s.bases.A, 'A', t);
    const busy = s.talk.pose(f, s.bases.A, 'A', t, { busy: [1, 0] });
    const way = (p) => Math.hypot(...p.hands[0].pos.map((x, k) => x - s.bases.A.hands[0].pos[k]));
    assert.ok(way(free) > 0.2 && way(busy) < 0.02, `${way(free)} ${way(busy)}`);
  }
});

test('Head and trunk begin before the hand, fingers end after it', () => {
  const s = C1;
  const m = s.talk.acts[0].hands[0];
  const t0 = m.moves[0].start;
  const v0 = s.talk.values('A', t0 - 0.05);
  assert.ok(Math.abs(v0.twist) + Math.abs(v0.lean) > 1e-4);
  assert.deepEqual(s.talk.pose(s.figures.A, s.bases.A, 'A', t0 - 0.05).hands[0].roll, s.bases.A.hands[0].roll);
});

console.log('Gaze');

/** Speaker walks once round a listener. */
function circle(letsGo) {
  const s = C1;
  // 2 m away at 1.3 m/s
  const p = (t) => [2 * Math.sin(0.65 * t), 1.6, 2 * Math.cos(0.65 * t)];
  const words = timeSyllables({ long: { speaker: 'B', start: 0, end: 10 } }, {});
  const talk = createTalk({ words, placeOf: (_, t) => p(t), score: { listeners: [{ line: 'long', who: 'A', still: true, look: [{ at: 'B', from: -1.5, until: 11, chest: 0.3 }] }] } });
  const base = s.figures.A.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  let worst = 0;
  let last = null;
  let most = 0;
  for (let f = 0; f <= 580; f++) {
    const pose = clonePose(base);
    if (letsGo) talk.layer(pose, s.figures.A, 'A', f / FPS);
    else { const q = p(f / FPS); pose.head.yaw = Math.max(-0.95, Math.min(0.95, Math.atan2(q[0], q[2]))); }
    const yaw = pose.head.yaw + pose.spine.yaw;
    if (last != null) worst = Math.max(worst, (Math.abs(yaw - last) * FPS * 180) / Math.PI);
    most = Math.max(most, Math.abs(yaw));
    last = yaw;
  }
  return { worst, most };
}

test('A gaze lets go when its target passes behind the back', () => {
  const good = circle(true);
  const bad = circle(false);
  assert.ok(good.most > 0.8, `turns only ${good.most}`);
  assert.ok(good.worst < 215, `${good.worst} deg/s`);
  assert.ok(bad.worst > 2000, 'the control has to flip');
  return `${good.worst.toFixed(0)} deg/s at most; a gaze that holds on flips with ${bad.worst.toFixed(0)} deg/s`;
});

console.log('Size in the picture');

test('Movement grows in a wide shot, stays natural in a close one and says when people are too small', () => {
  const close = talkScale({ pixelsPerMetre: 600, height: 2160 });
  const wide = talkScale({ pixelsPerMetre: 130, height: 2880 });
  const far = talkScale({ pixelsPerMetre: 60, height: 2160 });
  assert.equal(close.size, 1);
  assert.ok(wide.size > 1.1 && wide.enough && Math.abs(wide.pixels - wide.needed) < 1e-9);
  assert.ok(!far.enough && far.size === 1.35);
  const talk = createTalk({ words: C1.words, view: { pixelsPerMetre: 60, height: 2160 }, score: { lines: [{ line: 'ask' }] } });
  assert.match(talk.warnings[0], /bring the camera closer/);
  assert.throws(() => talkScale({ pixelsPerMetre: 0, height: 10 }), RangeError);
});

test('Pixels per metre agree with the projection', () => {
  const ppm = pixelsPerMetre(camera, HEIGHT);
  const a = project([0, 1, 0]);
  const right = [Math.cos((35 * Math.PI) / 180), 0, -Math.sin((35 * Math.PI) / 180)];
  const b = project([right[0], 1, right[2]]);
  assert.ok(Math.abs(Math.hypot(a[0] - b[0], a[1] - b[1]) - ppm) < 1e-6);
  const eye = new T.PerspectiveCamera(40, 1.5, 0.1, 50);
  eye.position.set(0, 1, 5);
  eye.lookAt(0, 1, 0);
  const px = createProjector(eye, 1500, 1000);
  assert.ok(Math.abs(px([0.5, 1, 0])[0] - px([-0.5, 1, 0])[0] - pixelsPerMetre(eye, 1000, 5)) < 1e-6);
  assert.throws(() => pixelsPerMetre(eye, 1000), RangeError);
});

console.log('Audit');

const clean = ALL.map((s) => record(s));
ALL.forEach((s, i) => test(`${s.name}: talk passes the audit`, () => {
  const r = auditTalk(clean[i], s.talk, i === 0 ? { project, height: HEIGHT } : {});
  assert.ok(r.ok, list(r));
  assert.equal(r.checked.lines, 2);
  assert.equal(r.checked.listeners, 2);
  assert.ok(r.checked.strokes >= 4);
  return read(r);
}));

test('Speed, acceleration and jumps stay inside the limits of everyday movement', () => {
  let count = 0;
  for (const s of ALL) {
    const r = auditMotionEnvelope(Object.values(s.figures), (f) => { s.evalFrame(f); }, 0, s.end, { tier: 'everyday' });
    assert.ok(r.ok, `${s.name}: ${JSON.stringify(r.violations.slice(0, 3).map((v) => [v.code, v.figure, v.frame, v.measured, v.limit]))}`);
    count += r.rows.reduce((q, x) => q + x.samples, 0);
  }
  return `${count} samples`;
});

const step = (t, a, d) => { const u = Math.max(0, Math.min(1, (t - a) / d)); return u * u * u * (10 + u * (6 * u - 15)); };
const spoilt = (edit) => { const r = structuredClone(clean[0]); edit(r.rows.A, r.rows.B, r); return r; };
const each = (rows, f) => rows.forEach((r, k) => f(r, k / FPS, k));
const only = (who, f) => (pose, name, t) => { if (name === who) f(pose, t); };

// One planted fault for every rule: [what, code, recording]. Times refer to C1, "ask" runs from 2.05 to 4.15 s.
const FAULTS = [
  ['hand on a steady 1.2 Hz swing', 'EVEN_SWING', () => record(C1, only('A', (p, t) => { const w = step(t, 1.2, 0.5) - step(t, 4.6, 0.5); p.hands[1].pos[1] += w * (0.12 + 0.03 * Math.sin(2 * Math.PI * 1.2 * t)); }))],
  ['head that nods at 1.6 Hz', 'EVEN_SWING', () => record(C1, only('A', (p, t) => { p.head.pitch += 0.16 * Math.sin(2 * Math.PI * 1.6 * t); }))],
  ['head and trunk still for 0.8 s', 'STILL_SPEAKER', () => spoilt((a) => { for (let k = 160; k < 210; k++) { a[k].head = a[160].head; a[k].chest = a[160].chest; } })],
  ['a corner in the speed, no jump in the place', 'HAND_KINK', () => record(C1, only('A', (p, t) => { p.hands[0].pos[1] += 0.7 * Math.max(0, Math.min(0.2, t - 3.0)); }))],
  ['head that flips to the other side', 'HEAD_FLIP', () => record(C1, only('B', (p, t) => { if (t > 3) p.head.yaw -= 0.5; }))],
  ['all parts led by one curve', 'PARTS_TOGETHER', () => {
    const base = C1.figures.A.restPose({ x: 0, y: 0, z: 0, yaw: 0.35 });
    return recordTalk(C1.figures, (f) => {
      const p = clonePose(base);
      const w = step(f / FPS, 2.1, 0.45) - step(f / FPS, 3.6, 0.8);
      p.hands[0].pos = [p.hands[0].pos[0] + 0.1 * w, p.hands[0].pos[1] + 0.3 * w, p.hands[0].pos[2] + 0.2 * w];
      p.head.pitch += 0.2 * w;
      p.spine.pitch += 0.15 * w;
      C1.figures.A.applyPose(p);
    }, 0, C1.end, { fps: FPS });
  }],
  ['left hand that mirrors the right', 'HANDS_MIRRORED', () => spoilt((a) => each(a, (r) => { const p = r.hands[0].palm; r.hands[1].palm = [-p[0], p[1], p[2]]; })), { hands: [0, 1] }],
  ['the same stroke twice', 'GESTURE_REPEATED', () => spoilt((a) => { for (let k = 0; k < 60; k++) a[210 + k] = structuredClone(a[80 + k]); })],
  ['wrist bent back by 80 degrees', 'WRIST_RANGE', () => record(C1, only('A', (p, t) => { if (t > 2.6 && t < 4) p.hands[0].shape = { ...p.hands[0].shape, wristPitch: -1.4 }; }))],
  ['elbow lifted out sideways', 'ELBOW_OUT', () => record(C1, only('A', (p, t) => { p.hands[0].swivel += 1.5 * (step(t, 1.6, 0.8) - step(t, 4.4, 0.8)); }))],
  ['elbow at the height of the shoulder', 'ELBOW_UP', () => spoilt((a) => { for (let k = 170; k < 210; k++) a[k].hands[0].drop = -0.04; })],
  ['elbow behind the back', 'ELBOW_BACK', () => spoilt((a) => { for (let k = 170; k < 210; k++) a[k].hands[1].back = 0.29; })],
  ['elbow drawn in while forearm goes out', 'ELBOW_INSIDE_OUT', () => spoilt((a) => {
    const h = a[180].hands[1];
    const o = a[180].hands[0].shoulder;
    const mid = [0.5 * (h.shoulder[0] + o[0]), h.elbow[1], 0.5 * (h.shoulder[2] + o[2])];
    h.elbow = [mid[0] + 0.35 * (h.shoulder[0] - mid[0]), h.elbow[1], mid[2] + 0.35 * (h.shoulder[2] - mid[2])];
    h.wrist = [h.shoulder[0], h.wrist[1], h.shoulder[2] + 0.25];
  })],
  ['bend of an arm that turns over', 'ELBOW_TURNS_OVER', () => record(C1, only('A', (p, t) => { p.hands[0].swivel += 2.4 * step(t, 3.0, 0.2); }))],
  ['hand inside the chest', 'HAND_IN_BODY', () => record(C1, only('A', (p, t) => {
    const w = step(t, 2.4, 0.7) - step(t, 4.2, 0.7);
    const c = [p.root.x, p.root.y + p.hips.dy + 0.33 * C1.figures.A.scale, p.root.z];
    p.hands[0].pos = p.hands[0].pos.map((x, k) => x + w * (c[k] - x));
  }))],
  ['foot that darts out and back', 'DART', () => spoilt((a) => { for (let k = 0; k <= 20; k++) a[170 + k].feet[0][2] += 0.12 * Math.sin((Math.PI * k) / 20); }), {}, 'still trunk'],
  ['stroke that never comes', 'STROKE_MISSING', () => spoilt((a) => { for (let k = 90; k < 300; k++) a[k].hands[0].palm = a[90].hands[0].palm; })],
  ['strokes 0.25 s late', 'STROKE_OFF_SYLLABLE', () => spoilt((a) => { const s = a.map((r) => r.hands[0].palm); each(a, (r, _, k) => { r.hands[0].palm = s[Math.max(0, k - 15)]; }); })],
  ['hand that waits in the air', 'HAND_PARKED', () => spoilt((a) => { const k0 = Math.round(C1.words.at('ask', 'tala') * FPS) + 4; for (let k = k0; k < k0 + 60; k++) a[k].hands[0].palm = a[k0].hands[0].palm; })],
  ['hand that stands still in the air', 'HAND_FROZEN', () => spoilt((a) => { for (let k = 165; k < 210; k++) a[k].hands[0].palm = a[165].hands[0].palm; })],
  ['palm shown to the own face', 'PALM_TO_SELF', () => spoilt((a) => each(a, (r) => { const h = r.hands[0]; const d = r.eyes.map((x, c) => x - h.palm[c]); const l = Math.hypot(...d); h.palmward = d.map((x) => x / l); h.palm[1] = Math.max(h.palm[1], h.shoulder[1] - 0.1); }))],
  ['strokes with one speed curve', 'STROKES_ALIKE', () => spoilt((a) => { const seq = [[1.4, 0.1], [2.1, 0.32], [3.2, 0.12], [4.3, 0.3]]; each(a, (r, t) => { let y = 0; seq.forEach(([at, to], i) => { y += (to - (i ? seq[i - 1][1] : 0)) * step(t, at, 0.5); }); r.hands[0].palm = [0.2, 0.7 + y, 0.2]; }); })],
  ['head and trunk with a third of their way', 'TOO_SMALL', () => spoilt((a) => { const m = [0, 1, 2].map((c) => a.reduce((q, r) => q + r.face[c], 0) / a.length); each(a, (r) => { r.face = r.face.map((x, c) => m[c] + (x - m[c]) / 4); }); })],
  ['listener who looks away', 'LISTENER_LATE', () => record(C1, only('B', (p, t) => { if (t < 4.6) { p.head.yaw = 0.9; p.spine.yaw = 0.7; } }))],
  ['listener who turns away in the middle', 'LISTENER_TURNS_AWAY', () => record(C1, only('B', (p, t) => { const w = step(t, 3.1, 0.4) - step(t, 4.2, 0.4); p.head.yaw += 0.9 * w; p.spine.yaw += 0.6 * w; }))],
  ['listener who stays still while facing the speaker', 'LISTENER_STILL', () => spoilt((_, b) => {
    for (let k = 115; k <= 310; k++) {
      b[k].head = [...b[200].head];
      b[k].chest = [...b[200].chest];
      if (b[200].headRel) b[k].headRel = [...b[200].headRel];
      if (b[200].chestRel) b[k].chestRel = [...b[200].chestRel];
      b[k].look = [...b[200].look];
    }
  })],
];

const found = new Set();
FAULTS.forEach(([what, code, make, act]) => test(`${code} finds a ${what}`, () => {
  const talk = act?.hands ? { ...C1.talk, acts: C1.talk.acts.map((a) => (a.label === 'ask' ? { ...a, hands: [a.hands[0], a.hands[0]] } : a)) } : C1.talk;
  const r = auditTalk(make(), talk, { project, height: HEIGHT });
  assert.ok(r.violations.some((v) => v.code === code), `found ${[...new Set(r.violations.map((v) => v.code))].join(' ') || 'nothing'}`);
  found.add(code);
}));

test('HAND_SINKS finds a resting hand that goes through the table', () => {
  const s = scene({ name: 'C4', a: { x: 0, y: 0, z: 0, yaw: 0.35 }, b: { x: 0.75, y: 0, z: 1.1, yaw: Math.PI + 0.3 }, seatedA: true, extra: { actions: [{ who: 'A', from: 7.6, until: 9.6, hands: { 1: [{ start: 7.9, take: 0.5, in: 'home', to: [0.03, 0.05, 0.02], palm: 20 }, { to: 'home', start: 8.6, take: 0.7 }] } }] } });
  const good = auditTalk(record(s), s.talk);
  assert.ok(!good.violations.some((v) => v.code === 'HAND_SINKS'), list(good));
  const bad = auditTalk(record(s, only('A', (p, t) => { p.hands[1].pos[1] -= 0.03 * (step(t, 8.0, 0.3) - step(t, 8.6, 0.4)); })), s.talk);
  assert.ok(bad.violations.some((v) => v.code === 'HAND_SINKS'), list(bad));
  found.add('HAND_SINKS');
});

test('NOTHING_CHECKED: an audit that looked at nothing fails', () => {
  const short = recordTalk(C1.figures, C1.evalFrame, 0, 20, { fps: FPS });
  const r = auditTalk(short, C1.talk);
  assert.ok(!r.ok && r.violations.every((v) => v.code === 'NOTHING_CHECKED') && r.checked.lines === 0);
  assert.ok(!auditTalk(short, { acts: [], words: C1.words }).ok);
  assert.throws(() => recordTalk({}, () => {}, 0, 10), RangeError);
  found.add('NOTHING_CHECKED');
  return `${r.violations.length} reports`;
});

test('A wide gesture on the right hand does not silence elbow checks on the left, and inside-out still fails on both', () => {
  const talk = {
    ...C1.talk,
    acts: C1.talk.acts.map((a) => (a.label === 'ask'
      ? { ...a, hands: [{ ...a.hands[0], moves: a.hands[0].moves.map((m) => ({ ...m, wide: true })) }, a.hands[1]] }
      : a)),
  };
  const bothUp = spoilt((a) => {
    for (let k = 170; k < 210; k++) {
      a[k].hands[0].drop = -0.04;
      a[k].hands[1].drop = -0.04;
    }
  });
  const r = auditTalk(bothUp, talk, { project, height: HEIGHT });
  const ups = r.violations.filter((v) => v.code === 'ELBOW_UP');
  assert.ok(ups.some((v) => v.message.includes('left')), list(r));
  assert.ok(!ups.some((v) => v.message.includes('right')), `wide right hand must not fail ELBOW_UP: ${list(r)}`);
  const wideInsideOut = spoilt((a) => {
    const h = a[180].hands[0];
    const o = a[180].hands[1].shoulder;
    const mid = [0.5 * (h.shoulder[0] + o[0]), h.elbow[1], 0.5 * (h.shoulder[2] + o[2])];
    h.elbow = [mid[0] + 0.35 * (h.shoulder[0] - mid[0]), h.elbow[1], mid[2] + 0.35 * (h.shoulder[2] - mid[2])];
    h.wrist = [h.shoulder[0], h.wrist[1], h.shoulder[2] + 0.25];
  });
  const rWideIo = auditTalk(wideInsideOut, talk, { project, height: HEIGHT });
  assert.ok(rWideIo.violations.some((v) => v.code === 'ELBOW_INSIDE_OUT' && v.message.includes('right')), list(rWideIo));
});

test('auditTalk defaults height from project and rejects project without height', () => {
  assert.throws(() => auditTalk(clean[0], C1.talk, { project: (p) => [p[0], p[1], 0] }), RangeError);
  assert.throws(() => auditTalk(clean[0], C1.talk, { project, height: 0 }), RangeError);
  const frozen = spoilt((a) => {
    const f0 = a[0].face;
    each(a, (r) => { r.face = [...f0]; });
  });
  const persp = new T.PerspectiveCamera(40, 16 / 9, 0.1, 40);
  persp.position.set(2.5, 2.0, 5.5);
  persp.lookAt(0.4, 1.1, 0.6);
  for (const [label, proj] of [['parallel', project], ['perspective', createProjector(persp, 1920, 1080)]]) {
    const proof = proveAudit(
      () => auditTalk(clean[0], C1.talk, { project: proj }),
      [{ name: `frozen face without explicit height (${label})`, code: 'TOO_SMALL', run: () => auditTalk(frozen, C1.talk, { project: proj }) }],
      { name: 'auditTalk' },
    );
    assert.ok(proof.ok, `${label}: ${JSON.stringify(proof.violations)}`);
  }
  return 'parallel + perspective via project.height';
});

const LISTENER_CONDS = [
  { label: 'standing seed 13', seated: false, seed: 13, height: 1.72 },
  { label: 'seated seed 71', seated: true, seed: 71, height: 1.66 },
  { label: 'standing seed 29', seated: false, seed: 29, height: 1.86 },
];

for (const cond of LISTENER_CONDS) {
  test(`Listener reactions (${cond.label}): statue, frozen, still, side (115 deg) and 0.5 s line via proveAudit`, () => {
    const g = stage();
    const S = createFigure(K, g, { name: `Spk_${cond.seed}`, height: 1.76, ...full });
    const L = createFigure(K, g, { name: `Lst_${cond.seed}`, height: cond.height, ...full });
    const figures = { S, L };
    const baseS = S.restPose({ x: 0, y: 0, z: 2.0, yaw: Math.PI });
    const makeBaseL = (yaw) => L.restPose({ x: 0, y: 0, z: 0, yaw }, cond.seated ? { posture: 'seated', seatHeight: 0.45 } : {});
    const baseL = makeBaseL(0);
    const face = { S: [0, 1.6, 2.0], L: [0, cond.seated ? 1.2 : 1.6, 0] };
    const words = timeSyllables({ ask: { speaker: 'S', start: 1.5, end: 3.8 } }, measured);
    const makeTalk = (listenerOpts = {}, w = words, lineId = 'ask') => createTalk({
      words: w,
      placeOf: (who) => face[who],
      people: { S: { seed: 11 }, L: { seed: cond.seed } },
      score: { lines: [{ line: lineId, to: 'L' }], listeners: [{ line: lineId, who: 'L', ...listenerOpts }] },
    });
    const talk = makeTalk();
    const end = Math.round(5.2 * FPS);
    const idleL = (base, t) => (cond.seated
      ? poseSeatedIdle(L, base, t, { preset: 'seated_solitude', seed: `L${cond.seed}` })
      : poseStandingIdle(L, base, t, { seed: `L${cond.seed}`, amp: 0.8 }));
    const rec = (tObj, poseL, e = end, fps = FPS) => recordTalk(figures, (f) => {
      const t = f / fps;
      S.applyPose(tObj.pose(S, baseS, 'S', t));
      L.applyPose(poseL(t, f));
    }, 0, e, { fps });

    const cleanRec = rec(talk, (t) => talk.layer(idleL(baseL, t), L, 'L', t));
    const idleOnlyRec = rec(talk, (t) => idleL(baseL, t));
    const frozenRec = rec(talk, () => clonePose(baseL));
    const yawOnlyRec = rec(talk, (t) => {
      const p = clonePose(baseL);
      const u = step(t, 1.7, 0.5) - step(t, 4.4, 0.5);
      p.head.yaw = 0.5 * (1 - u);
      p.spine.yaw = 0.25 * (1 - u);
      return p;
    });
    const baseAside = makeBaseL((115 * Math.PI) / 180);
    const asideStatueRec = rec(talk, (t) => idleL(baseAside, t));

    const proved = proveAudit(() => auditTalk(cleanRec, talk), [
      { name: `${cond.label}: idle-only statue`, code: 'LISTENER_STILL', run: () => auditTalk(idleOnlyRec, talk) },
      { name: `${cond.label}: frozen facing speaker`, code: 'LISTENER_STILL', run: () => auditTalk(frozenRec, talk) },
      { name: `${cond.label}: yaw-only turn without pitch or roll`, code: 'LISTENER_STILL', run: () => auditTalk(yawOnlyRec, talk) },
      { name: `${cond.label}: statue at 115 deg`, code: 'LISTENER_STILL', run: () => auditTalk(asideStatueRec, talk) },
    ], { name: `auditTalk listener (${cond.label})` });
    assert.ok(proved.ok, list(proved));
    assert.equal(proved.checked.listeners, 1);
    assert.equal(proved.checked.aside, 0);
    assert.equal(proved.checked.still, 0);
    assert.equal(proved.checked.shortLines, 0);
    assert.equal(proved.checked.hidden, 0);

    // Side statue must also carry the LISTENER_ASIDE warning and count in aside.
    const rAsideStatue = auditTalk(asideStatueRec, talk);
    assert.ok(!rAsideStatue.ok && rAsideStatue.violations.some((v) => v.code === 'LISTENER_STILL'), list(rAsideStatue));
    assert.equal(rAsideStatue.checked.aside, 1);
    assert.equal(rAsideStatue.checked.listeners, 0);
    assert.ok(rAsideStatue.warnings.some((w) => w.code === 'LISTENER_ASIDE' && w.message.includes('hears S from the side and does not turn')));

    // Frozen figure with still: true on the act or in the still option passes and counts in still only.
    const talkStill = makeTalk({ still: true });
    const rStillAct = auditTalk(frozenRec, talkStill);
    assert.ok(rStillAct.ok, list(rStillAct));
    assert.equal(rStillAct.checked.still, 1);
    assert.equal(rStillAct.checked.listeners, 0);
    const rStillOpt = auditTalk(frozenRec, talk, { still: [['ask', 'L']] });
    assert.ok(rStillOpt.ok, list(rStillOpt));
    assert.equal(rStillOpt.checked.still, 1);
    assert.equal(rStillOpt.checked.listeners, 0);

    // Listener at 115 deg whose body reacts: warning LISTENER_ASIDE, checked.aside = 1, no violation.
    const asideReactRec = rec(talk, (t) => talk.layer(idleL(baseAside, t), L, 'L', t));
    const rAside = auditTalk(asideReactRec, talk);
    assert.ok(rAside.ok, list(rAside));
    assert.equal(rAside.checked.aside, 1);
    assert.equal(rAside.checked.listeners, 0);
    assert.ok(rAside.warnings.some((w) => w.code === 'LISTENER_ASIDE' && w.message.includes('hears S from the side and does not turn')), JSON.stringify(rAside.warnings));
    found.add('LISTENER_ASIDE');

    // A 0.5 s line: no finding even for a frozen listener, counted ONLY in shortLines.
    const shortWords = timeSyllables(
      { quick: { speaker: 'S', start: 1.5, end: 2.0 } },
      { quick: { words: ['ba', 'do'], syllables: [{ word: 0, on: 0.04, off: 0.22, start: 0.0, stress: 2 }, { word: 1, on: 0.30, off: 0.50, start: 0.26, stress: 1 }] } },
    );
    const shortTalk = makeTalk({}, shortWords, 'quick');
    const shortRec = rec(shortTalk, () => clonePose(baseL), Math.round(3.2 * FPS));
    const rShort = auditTalk(shortRec, shortTalk);
    assert.ok(rShort.ok && rShort.warnings.length === 0, `${list(rShort)} ${JSON.stringify(rShort.warnings)}`);
    assert.equal(rShort.checked.shortLines, 1);
    assert.equal(rShort.checked.listeners, 0);
    assert.equal(rShort.checked.aside, 0);
    return `listeners=${proved.checked.listeners}, aside=${rAside.checked.aside}, still=${rStillAct.checked.still}, shortLines=${rShort.checked.shortLines}, ${proved.planted.length}/${proved.planted.length} faults`;
  });
}

test('One-frame twitches fail LISTENER_STILL at 60, 30 and 24 fps (running median)', () => {
  const g = stage();
  const S = createFigure(K, g, { name: 'SpkTwitch', height: 1.76, ...full });
  const L = createFigure(K, g, { name: 'LstTwitch', height: 1.72, ...full });
  const baseS = S.restPose({ x: 0, y: 0, z: 2.0, yaw: Math.PI });
  const baseL = L.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  const face = { S: [0, 1.6, 2.0], L: [0, 1.6, 0] };
  const w = timeSyllables({ l: { speaker: 'S', start: 1.5, end: 2.7 } }, {});
  const talk = createTalk({ words: w, placeOf: (who) => face[who], score: { lines: [{ line: 'l', to: 'L' }] } });
  const DEG = Math.PI / 180;
  let caught = 0;
  for (const fps of [60, 30, 24]) {
    const fMid = Math.round(2.1 * fps);
    const fStart = Math.round(1.5 * fps);
    const fEnd = Math.round(3.5 * fps);
    const cases = [
      ['chest pitch mid', fMid, (p) => { p.spine.pitch += 6 * DEG; }],
      ['head roll mid', fMid, (p) => { p.head.roll += 13 * DEG; }],
      ['chest pitch start edge', fStart, (p) => { p.spine.pitch += 6 * DEG; }],
      ['chest pitch end edge', fEnd, (p) => { p.spine.pitch += 6 * DEG; }],
    ];
    for (const [name, fHit, bump] of cases) {
      const rec = recordTalk({ S, L }, (f) => {
        S.applyPose(talk.pose(S, baseS, 'S', f / fps));
        const p = clonePose(baseL);
        if (f === fHit) bump(p);
        L.applyPose(p);
      }, 0, Math.round(4.0 * fps), { fps });
      const r = auditTalk(rec, talk);
      assert.ok(r.violations.some((v) => v.code === 'LISTENER_STILL' && v.who === 'L'), `${fps} fps ${name} passed: ${list(r)}`);
      caught++;
    }
  }
  return `${caught} one-frame twitches caught across 60/30/24 fps`;
});

test('Pure yaw on stooped or looking-down trunks fails LISTENER_STILL (parent-relative pitch/roll)', () => {
  const g = stage();
  const S = createFigure(K, g, { name: 'SpkStoop', height: 1.76, ...full });
  const L = createFigure(K, g, { name: 'LstStoop', height: 1.72, ...full });
  const baseS = S.restPose({ x: 0, y: 0, z: 2.0, yaw: Math.PI });
  const baseL = L.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  const face = { S: [0, 1.6, 2.0], L: [0, 1.6, 0] };
  const w = timeSyllables({ l: { speaker: 'S', start: 1.5, end: 3.5 } }, {});
  const talk = createTalk({ words: w, placeOf: (who) => face[who], score: { lines: [{ line: 'l', to: 'L' }] } });
  const DEG = Math.PI / 180;
  const yawCases = [
    ['stooped 18 deg + head yaw +/-35', (p, t) => { p.spine.pitch = 18 * DEG; p.head.yaw = 35 * DEG * Math.sin(2 * (t - 1.5)); }],
    ['stooped 25 deg + spine yaw +/-25', (p, t) => { p.spine.pitch = 25 * DEG; p.spine.yaw = 25 * DEG * Math.sin(2 * (t - 1.5)); }],
    ['looking down 20 deg + head yaw +/-30', (p, t) => { p.head.pitch = 20 * DEG; p.head.yaw = 30 * DEG * Math.sin(2 * (t - 1.5)); }],
    ['one-way gaze turn 45->0 on 18 deg stoop', (p, t) => { p.spine.pitch = 18 * DEG; p.head.yaw = 45 * DEG * (1 - step(t, 1.7, 0.5)); }],
  ];
  for (const [name, fn] of yawCases) {
    const rec = recordTalk({ S, L }, (f) => {
      const t = f / FPS;
      S.applyPose(talk.pose(S, baseS, 'S', t));
      const p = clonePose(baseL);
      fn(p, t);
      L.applyPose(p);
    }, 0, Math.round(4.8 * FPS), { fps: FPS });
    const r = auditTalk(rec, talk);
    assert.ok(r.violations.some((v) => v.code === 'LISTENER_STILL' && v.who === 'L'), `${name} slipped through: ${list(r)}`);
  }
  return `${yawCases.length} stooped/looking-down yaw-only statues caught`;
});

test('Engine calm listeners pass LISTENER_STILL (conversation_listener, 6-7 deg nods, 8-10 deg tilts, 3 deg leans)', () => {
  const g = stage();
  const S = createFigure(K, g, { name: 'SpkCalm', height: 1.76, ...full });
  const L = createFigure(K, g, { name: 'LstCalm', height: 1.72, ...full });
  const baseS = S.restPose({ x: 0, y: 0, z: 2.0, yaw: Math.PI });
  const baseStand = L.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  const baseSeat = L.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: 0.45 });
  const w = timeSyllables({ l: { speaker: 'S', start: 1.5, end: 3.5 } }, {});
  const cases = [
    ['conversation_listener standing', false, { nods: [], body: [] }, 1, (b, t) => poseStandingIdle(L, b, t, { preset: 'conversation_listener', seed: 'cl1', amp: 0.8 })],
    ['conversation_listener seated', true, { nods: [], body: [] }, 1, (b, t) => poseSeatedIdle(L, b, t, { preset: 'conversation_listener', seed: 'cl2' })],
    ['seated_listener_nod', true, { nods: [], body: [] }, 1, (b, t) => poseSeatedIdle(L, b, t, { preset: 'seated_listener_nod', seed: 'sn1' })],
    ['calm 6 deg nod', false, { nods: [[3.75, 6]], body: [] }, 0.6, null],
    ['calm 7 deg nod seated', true, { nods: [[3.75, 7]], body: [] }, 0.6, null],
    ['calm 8 deg tilt', false, { nods: [], body: [], tilt: [1.8, 3.3, 8] }, 1, null],
    ['calm 10 deg tilt seated', true, { nods: [], body: [], tilt: [1.8, 3.3, 10] }, 1, null],
    ['calm 3 deg lean', false, { nods: [], body: [{ from: 1.8, until: 3.6, lean: 3 }] }, 0.5, null],
  ];
  for (const [name, seated, lOpts, headScale, idleFn] of cases) {
    const base = seated ? baseSeat : baseStand;
    const face = { S: [0, 1.6, 2.0], L: [0, seated ? 1.2 : 1.6, 0] };
    const talk = createTalk({ words: w, placeOf: (who) => face[who], people: { S: { seed: 11 }, L: { seed: 19, head: headScale } }, score: { lines: [{ line: 'l', to: 'L' }], listeners: [{ line: 'l', who: 'L', ...lOpts }] } });
    const rec = recordTalk({ S, L }, (f) => {
      const t = f / FPS;
      S.applyPose(talk.pose(S, baseS, 'S', t));
      const b = idleFn ? idleFn(base, t) : base;
      L.applyPose(talk.layer(clonePose(b), L, 'L', t));
    }, 0, Math.round(4.8 * FPS), { fps: FPS });
    const r = auditTalk(rec, talk);
    assert.ok(!r.violations.some((v) => v.code === 'LISTENER_STILL' && v.who === 'L'), `${name} false-alarmed: ${list(r)}`);
  }
  return `${cases.length}/${cases.length} calm listeners pass`;
});

test('Dead stretches (>= 1.5 s completely still during a line) fail LISTENER_STILL at start, middle or end', () => {
  const g = stage();
  const S = createFigure(K, g, { name: 'SpkDead', height: 1.76, ...full });
  const L = createFigure(K, g, { name: 'LstDead', height: 1.72, ...full });
  const baseS = S.restPose({ x: 0, y: 0, z: 2.0, yaw: Math.PI });
  const baseL = L.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  const face = { S: [0, 1.6, 2.0], L: [0, 1.6, 0] };
  const w = timeSyllables({ long: { speaker: 'S', start: 1.0, end: 5.0 } }, {});
  const talk = createTalk({ words: w, placeOf: (who) => face[who], people: { S: { seed: 11 }, L: { seed: 13 } }, score: { lines: [{ line: 'long', to: 'L' }] } });
  const DEG = Math.PI / 180;
  const runCase = (poseL) => {
    const rec = recordTalk({ S, L }, (f) => {
      const t = f / FPS;
      S.applyPose(talk.pose(S, baseS, 'S', t));
      L.applyPose(poseL(t, f));
    }, 0, Math.round(6.2 * FPS), { fps: FPS });
    return auditTalk(rec, talk);
  };
  const live = (t) => talk.layer(poseStandingIdle(L, baseL, t, { seed: 'Ld', amp: 0.7 }), L, 'L', t);
  const deadCases = [
    ['frozen 1.7 s at start', (t) => (t <= 2.7 ? clonePose(baseL) : live(t))],
    ['frozen 1.7 s in middle', (t) => (t >= 2.2 && t <= 3.9 ? clonePose(baseL) : live(t))],
    ['sway 0.4 s then frozen to end', (t) => { const p = clonePose(baseL); if (t >= 1.0 && t <= 1.4) p.head.pitch = 14 * DEG * Math.sin((Math.PI * (t - 1.0)) / 0.4); return p; }],
    ['frozen all 4 s + late nod after last', (t) => { const p = clonePose(baseL); if (t >= 5.1 && t <= 5.7) p.head.pitch = 14 * DEG * Math.sin((Math.PI * (t - 5.1)) / 0.6); return p; }],
    ['frozen 1.7 s in middle with 1-frame twitch', (t, f) => { const p = t >= 2.2 && t <= 3.9 ? clonePose(baseL) : live(t); if (f === Math.round(3.0 * FPS)) p.spine.pitch += 6 * DEG; return p; }],
  ];
  const rLive = runCase((t) => live(t));
  assert.ok(!rLive.violations.some((v) => v.code === 'LISTENER_STILL'), list(rLive));
  for (const [name, fn] of deadCases) {
    const r = runCase(fn);
    const v = r.violations.find((x) => x.code === 'LISTENER_STILL' && x.who === 'L');
    assert.ok(v && v.at >= 1.0 && v.value < TALK_LIMITS.deadChest.value && v.limit === TALK_LIMITS.deadChest.value, `${name} missed: ${list(r)}`);
  }
  return `healthy passes; ${deadCases.length}/${deadCases.length} dead stretches caught`;
});

test('Listener counts add up, hidden/aside/hips/chest turn, truncated tail warning, next-speech & walk-away clipping', () => {
  const g = stage();
  const S = createFigure(K, g, { name: 'SpkAcc', height: 1.76, ...full });
  const N = createFigure(K, g, { name: 'Norm', height: 1.72, ...full });
  const A = createFigure(K, g, { name: 'Aside', height: 1.72, ...full });
  const H = createFigure(K, g, { name: 'Hidden', height: 1.72, ...full });
  const DEG = Math.PI / 180;
  const baseS = S.restPose({ x: 0, y: 0, z: 2.0, yaw: Math.PI });
  const baseN = N.restPose({ x: -0.5, y: 0, z: 0, yaw: 0 });
  const baseA = A.restPose({ x: 0.5, y: 0, z: 0, yaw: 115 * DEG });
  const baseH = H.restPose({ x: 0, y: 0, z: -0.5, yaw: 0 });
  const face = { S: [0, 1.6, 2.0], N: [-0.5, 1.6, 0], A: [0.5, 1.6, 0], H: [0, 1.6, -0.5] };

  // 1. Mutually exclusive sum: 7 planned listeners = 1 normal + 1 aside + 2 still + 2 short + 1 hidden.
  const wMix = timeSyllables({
    l1: { speaker: 'S', start: 1.0, end: 2.6 },
    l2: { speaker: 'S', start: 3.2, end: 4.8 },
    ls: { speaker: 'S', start: 5.4, end: 5.9 },
  }, {});
  const tMix = createTalk({
    words: wMix, placeOf: (who) => face[who],
    score: {
      lines: [
        { line: 'l1', to: ['N', 'A', 'H'] },
        { line: 'l2', to: ['N', 'A'] },
        { line: 'ls', to: ['N', 'A'] },
      ],
      listeners: [{ line: 'l2', who: 'N', still: true }],
    },
  });
  H.root.visible = false;
  const recMix = recordTalk({ S, N, A, H }, (f) => {
    const t = f / FPS;
    S.applyPose(tMix.pose(S, baseS, 'S', t));
    N.applyPose(tMix.pose(N, baseN, 'N', t));
    A.applyPose(tMix.pose(A, baseA, 'A', t));
    H.applyPose(clonePose(baseH)); // hidden frozen figure must NOT fail LISTENER_STILL
  }, 0, Math.round(7.0 * FPS), { fps: FPS });
  const rMix = auditTalk(recMix, tMix, { still: [['l2', 'A']] });
  assert.ok(rMix.ok, list(rMix));
  assert.equal(rMix.checked.listeners, 1);
  assert.equal(rMix.checked.aside, 1);
  assert.equal(rMix.checked.still, 2);
  assert.equal(rMix.checked.shortLines, 2);
  assert.equal(rMix.checked.hidden, 1);
  const sum = rMix.checked.listeners + rMix.checked.aside + rMix.checked.still + rMix.checked.shortLines + rMix.checked.hidden;
  assert.equal(sum, tMix.acts.filter((x) => x.role === 'listener').length);
  H.root.visible = true;

  // 2. Ultra-short 0.01 s (1-frame at 24 fps) line counts in shortLines (no NOTHING_CHECKED), and still: null works.
  const w1f = timeSyllables({ blip: { speaker: 'S', start: 1.0, end: 1.01 } }, {});
  const t1f = createTalk({ words: w1f, placeOf: (who) => face[who], score: { lines: [{ line: 'blip', to: 'N' }] } });
  const rec1f = recordTalk({ S, N }, (f) => { S.applyPose(t1f.pose(S, baseS, 'S', f / 24)); N.applyPose(clonePose(baseN)); }, 0, 48, { fps: 24 });
  const r1f = auditTalk(rec1f, t1f, { still: null });
  assert.ok(r1f.ok && r1f.checked.shortLines === 1 && r1f.checked.listeners === 0, list(r1f));

  // 3. Non-loop recording ending at act.last + 0.05 s emits NOT_RECORDED tail warning and still judges what is recorded.
  const wTail = timeSyllables({ l: { speaker: 'S', start: 1.0, end: 2.2 } }, {});
  const tTail = createTalk({ words: wTail, placeOf: (who) => face[who], score: { lines: [{ line: 'l', to: 'N' }] } });
  const recTrunc = recordTalk({ S, N }, (f) => { S.applyPose(tTail.pose(S, baseS, 'S', f / FPS)); N.applyPose(clonePose(baseN)); }, 0, Math.round(2.25 * FPS), { fps: FPS });
  const rTrunc = auditTalk(recTrunc, tTail);
  assert.ok(rTrunc.warnings.some((w) => w.code === 'NOT_RECORDED' && w.who === 'N'), JSON.stringify(rTrunc.warnings));
  assert.ok(rTrunc.violations.some((v) => v.code === 'LISTENER_STILL' && v.who === 'N'), list(rTrunc));

  // 4. Dead statue during line 1 who begins speaking 0.35 s later (or walks away 0.1 s later) still fails LISTENER_STILL.
  const wNext = timeSyllables({ l1: { speaker: 'S', start: 1.5, end: 2.7 }, l2: { speaker: 'N', start: 3.05, end: 4.5 } }, {});
  const tNext = createTalk({ words: wNext, placeOf: (who) => face[who], score: { lines: [{ line: 'l1', to: 'N' }, { line: 'l2', to: 'S' }] } });
  const recNext = recordTalk({ S, N }, (f) => {
    const t = f / FPS;
    S.applyPose(tNext.pose(S, baseS, 'S', t));
    N.applyPose(t < 3.05 ? clonePose(baseN) : tNext.pose(N, baseN, 'N', t));
  }, 0, Math.round(5.4 * FPS), { fps: FPS });
  const rNext = auditTalk(recNext, tNext);
  assert.ok(rNext.violations.some((v) => v.code === 'LISTENER_STILL' && v.who === 'N'), `next-speech masked statue: ${list(rNext)}`);

  const recWalk = recordTalk({ S, N }, (f) => {
    const t = f / FPS;
    S.applyPose(tTail.pose(S, baseS, 'S', t));
    const p = clonePose(baseN);
    if (t > 2.3) {
      p.root.x += (t - 2.3) * 1.2;
      p.spine.pitch += 8 * DEG * Math.sin(10 * (t - 2.3));
    }
    N.applyPose(p);
  }, 0, Math.round(3.5 * FPS), { fps: FPS });
  const rWalk = auditTalk(recWalk, tTail);
  assert.ok(rWalk.violations.some((v) => v.code === 'LISTENER_STILL' && v.who === 'N'), `walk-away masked statue: ${list(rWalk)}`);

  // 5. Aside checks true hips, chest and face: turning hips, turning chest/face, or turning root 115->20 is NOT aside; 94 vs 96 brackets asideSeen; value is min angle.
  const runAside = (poseN) => {
    const rec = recordTalk({ S, N }, (f) => {
      const t = f / FPS;
      S.applyPose(tTail.pose(S, baseS, 'S', t));
      N.applyPose(poseN(t));
    }, 0, Math.round(3.5 * FPS), { fps: FPS });
    return auditTalk(rec, tTail);
  };
  const baseAt = (deg) => N.restPose({ x: 0, y: 0, z: 0, yaw: deg * DEG });
  // Hips turn from 100 -> 65 (root fixed at 100): not aside.
  const rHipsTurn = runAside((t) => { const p = clonePose(baseAt(100)); p.hips.yaw = -35 * DEG; return tTail.layer(p, N, 'N', t); });
  assert.equal(rHipsTurn.checked.aside, 0, JSON.stringify(rHipsTurn.warnings));
  assert.equal(rHipsTurn.checked.listeners, 1);
  // Root at 100 with createTalk turning chest & face toward speaker: not aside.
  const rChestTurn = runAside((t) => tTail.pose(N, baseAt(100), 'N', t));
  assert.equal(rChestTurn.checked.aside, 0, JSON.stringify(rChestTurn.warnings));
  assert.equal(rChestTurn.checked.listeners, 1);
  // Hips & chest fixed at 100 while face turns to 35 deg toward speaker: not aside.
  const rFaceTurn = runAside(() => { const p = clonePose(baseAt(100)); p.head.yaw = -65 * DEG; return p; });
  assert.equal(rFaceTurn.checked.aside, 0, JSON.stringify(rFaceTurn.warnings));
  assert.equal(rFaceTurn.checked.listeners, 1);
  // Root turns 115 -> 20 mid-line: not aside (kills every -> some).
  const rRootTurn = runAside((t) => { const p = baseAt(115 - 95 * step(t, 1.2, 0.5)); return tTail.pose(N, p, 'N', t); });
  assert.equal(rRootTurn.checked.aside, 0, JSON.stringify(rRootTurn.warnings));
  assert.equal(rRootTurn.checked.listeners, 1);
  // Frozen at 94 vs 96 deg brackets asideSeen = 95 deg (kills 95 -> 91 and 95 -> 99).
  const r94 = runAside(() => clonePose(baseAt(94)));
  const r96 = runAside(() => clonePose(baseAt(96)));
  assert.equal(r94.checked.aside, 0);
  assert.equal(r94.checked.listeners, 1);
  assert.equal(r96.checked.aside, 1);
  assert.equal(r96.checked.listeners, 0);
  // Side listener swaying 105 -> 120 deg reports minimum angle (~105, kills min -> max).
  const rSwayAside = runAside((t) => clonePose(baseAt(105 + 15 * step(t, 1.0, 1.2))));
  const wAside = rSwayAside.warnings.find((x) => x.code === 'LISTENER_ASIDE');
  assert.ok(wAside && wAside.value >= 103 && wAside.value <= 107, `expected min angle ~105, got ${wAside?.value}`);

  return `sum=${sum}/7, 1f short, trunc warn, next-speech/walk clip, hips/chest/root turns, 94/96 & min angle`;
});

test('LISTENER_STILL limits, pitch/roll AND rule, +0.8 s reaction window, 0.8 s cutoff and mutation guards', () => {
  const shortTalk = createTalk({
    words: timeSyllables({ edge: { speaker: 'A', start: 2.0, end: 3.2 } }, {}),
    placeOf: C1.talk.placeOf,
    score: { lines: [{ line: 'edge', to: 'B' }] },
  });
  const synth = ({ chestPitch = 0, chestRoll = 0, headPitch = 0, headRoll = 0, yaw = 0, startT = 2.2, endT = 3.0, plateau = null } = {}) => spoilt((_, b) => {
    const bh = [...(b[200].headRel ?? b[200].head)];
    const bc = [...(b[200].chestRel ?? b[200].chest)];
    const bl = [...b[200].look];
    for (let k = 110; k <= 360; k++) {
      const t = k / FPS;
      let w = 0;
      if (plateau) w = k >= plateau[0] && k < plateau[1] ? 1 : 0;
      else if (t >= startT && t <= endT) w = Math.sin((Math.PI * (t - startT)) / (endT - startT));
      const ch = [bc[0] + chestPitch * w, bc[1] + yaw * w, bc[2] + chestRoll * w];
      const hd = [bh[0] + headPitch * w, bh[1] + yaw * w, bh[2] + headRoll * w];
      b[k].chest = ch;
      b[k].head = hd;
      if (b[k].chestRel) b[k].chestRel = ch;
      if (b[k].headRel) b[k].headRel = hd;
      b[k].look = [...bl];
    }
  });
  const hasStill = (r, who = 'B') => r.violations.some((v) => v.code === 'LISTENER_STILL' && v.who === who);

  // Tight threshold brackets: chest 2.05 vs 2.35 (limit 2.2), head 2.99 vs 3.10 (limit 3.0), and violation numeric fields.
  const rUnder = auditTalk(synth({ chestPitch: 2.05, headPitch: 2.95 }), shortTalk);
  const vStill = rUnder.violations.find((v) => v.code === 'LISTENER_STILL' && v.who === 'B');
  assert.ok(vStill, list(rUnder));
  assert.ok(Math.abs(vStill.at - 2.0) < 0.05 && vStill.value > 1.8 && vStill.value < 2.2 && vStill.limit === TALK_LIMITS.reactsChest.value, JSON.stringify(vStill));
  assert.ok(hasStill(auditTalk(synth({ chestPitch: 0.5, headPitch: 2.99 }), shortTalk)));
  assert.ok(hasStill(auditTalk(synth({ chestPitch: 0.5, headPitch: 0.5, yaw: 45 }), shortTalk)));

  // Either chest >= 2.2 (pitch or roll) OR head >= 3.0 (pitch or roll) passes.
  assert.ok(!hasStill(auditTalk(synth({ chestPitch: 2.35, headPitch: 0.5 }), shortTalk)));
  assert.ok(!hasStill(auditTalk(synth({ chestRoll: 2.35, headPitch: 0.5 }), shortTalk)));
  assert.ok(!hasStill(auditTalk(synth({ chestPitch: 0.5, headPitch: 3.10 }), shortTalk)));
  assert.ok(!hasStill(auditTalk(synth({ chestPitch: 0.5, headRoll: 3.10 }), shortTalk)));

  // Reaction strictly inside opening 0.35 s passes (kills skipping first 0.4 s).
  assert.ok(!hasStill(auditTalk(synth({ headPitch: 6, startT: 2.03, endT: 2.35 }), shortTalk)));

  // 4-frame plateau at 60 fps passes 7-frame median (kills frame skipping M12/M13); 3-frame spike fails.
  assert.ok(!hasStill(auditTalk(synth({ chestPitch: 5, plateau: [150, 154] }), shortTalk)));
  assert.ok(hasStill(auditTalk(synth({ chestPitch: 5, plateau: [150, 153] }), shortTalk)));

  // Late nod inside [last, last + 0.8] (edge ends at 3.2 s) passes; after last + 0.8 fails.
  assert.ok(!hasStill(auditTalk(synth({ headPitch: 6, startT: 3.30, endT: 3.90 }), shortTalk)));
  assert.ok(hasStill(auditTalk(synth({ headPitch: 6, startT: 4.10, endT: 4.60 }), shortTalk)));

  // Option still: [['ask', 'B']] exempts B on ask while A on answer is still caught.
  const bothFrozen = spoilt((a, b) => {
    for (let k = 115; k <= 310; k++) {
      b[k].head = [...b[200].head]; b[k].chest = [...b[200].chest]; b[k].look = [...b[200].look];
      if (b[200].headRel) b[k].headRel = [...b[200].headRel];
      if (b[200].chestRel) b[k].chestRel = [...b[200].chestRel];
    }
    for (let k = 280; k <= 505; k++) {
      a[k].head = [...a[360].head]; a[k].chest = [...a[360].chest]; a[k].look = [...a[360].look];
      if (a[360].headRel) a[k].headRel = [...a[360].headRel];
      if (a[360].chestRel) a[k].chestRel = [...a[360].chestRel];
    }
  });
  const rScoped = auditTalk(bothFrozen, C1.talk, { still: [['ask', 'B']] });
  assert.ok(!hasStill(rScoped, 'B') && hasStill(rScoped, 'A'), list(rScoped));
  assert.equal(rScoped.checked.still, 1);

  // Exact 0.80 s line (2.8 - 2.0 = 0.7999999999999998 in IEEE 754) must be checked; 0.78 s is short (kills 0.8 -> 0.77).
  for (const [len, expectShort] of [[0.8, 0], [0.78, 1]]) {
    const w = timeSyllables({ edge: { speaker: 'A', start: 2.0, end: 2.0 + len } }, {});
    const t = createTalk({ words: w, placeOf: C1.talk.placeOf, score: { lines: [{ line: 'edge', to: 'B' }] } });
    const frozen = spoilt((_, b) => {
      for (let k = 110; k <= 260; k++) {
        b[k].head = [...b[200].head]; b[k].chest = [...b[200].chest]; b[k].look = [...b[200].look];
        if (b[200].headRel) b[k].headRel = [...b[200].headRel];
        if (b[200].chestRel) b[k].chestRel = [...b[200].chestRel];
      }
    });
    const r = auditTalk(frozen, t);
    assert.equal(r.checked.shortLines, expectShort, `len=${len}`);
    assert.equal(hasStill(r, 'B'), expectShort === 0, `len=${len}: ${list(r)}`);
  }

  // Loop-wrapped reaction window (C2 ask ends at 11.35 s, loop = 12 s; last + 0.8 s = 12.15 s -> 0.15 s wrapped).
  // Keep gentle breathing during ask so dead-stretch does not mask the reaction-window boundary test.
  const loopClean = (nodRange) => {
    const r = structuredClone(clean[1]);
    const b = r.rows.B;
    const bh = [...(b[620].headRel ?? b[620].head)];
    const bc = [...(b[620].chestRel ?? b[620].chest)];
    const bl = [...b[620].look];
    const setAt = (k, t, nod) => {
      const br = 0.25 * Math.sin(2 * Math.PI * 0.35 * t);
      const ch = [bc[0] + br, bc[1], bc[2]];
      const hd = [bh[0] + 0.35 * Math.sin(2 * Math.PI * 0.35 * t) + nod, bh[1], bh[2]];
      b[k].head = hd; b[k].chest = ch; b[k].look = [...bl];
      if (b[k].headRel) b[k].headRel = hd;
      if (b[k].chestRel) b[k].chestRel = ch;
    };
    for (let k = 540; k < b.length; k++) setAt(k, k / FPS, 0);
    for (let k = 0; k <= 60; k++) {
      const t = k / FPS;
      const w = nodRange && t >= nodRange[0] && t <= nodRange[1] ? Math.sin((Math.PI * (t - nodRange[0])) / (nodRange[1] - nodRange[0])) : 0;
      setAt(k, t + 12, 8 * w);
    }
    return r;
  };
  const loopAskOnly = { ...C2.talk, acts: C2.talk.acts.filter((a) => a.line === 'ask') };
  assert.ok(!hasStill(auditTalk(loopClean([0.01, 0.14]), loopAskOnly), 'B'), 'loop-wrapped nod in last + 0.8 s must pass');
  assert.ok(hasStill(auditTalk(loopClean([0.05, 0.14]), C2.talk), 'B'), 'loop-wrapped nod after B begins speaking answer at 0.04 s must fail');
  assert.ok(hasStill(auditTalk(loopClean([0.25, 0.55]), loopAskOnly), 'B'), 'loop-wrapped nod past last + 0.8 s must fail');
  assert.ok(hasStill(auditTalk(loopClean(null), loopAskOnly), 'B'), 'loop-wrapped frozen listener must fail');
  return 'tight thresholds, fields, opening 0.35 s, 4f plateau, +0.8 s tail, loop wrap, 0.78/0.80 boundary';
});

test('Every rule of the audit was proven', () => {
  const codes = [...auditTalk.toString().matchAll(/add\('([A-Z_]+)'/g), ...auditTalk.toString().matchAll(/over\('([A-Z_]+)'/g)].map((m) => m[1]);
  const open = [...new Set(codes)].filter((c) => c !== 'NOT_RECORDED' && !found.has(c));
  assert.deepEqual(open, []);
  return `${new Set(codes).size - 1} rules, ${FAULTS.length + 2} planted faults`;
});

test('A long rest is not a fault', () => {
  const talk = createTalk({ words: C1.words, placeOf: C1.talk.placeOf, score: { lines: [{ line: 'ask', to: 'B' }, { line: 'answer', to: 'A' }] } });
  const r = auditTalk(recordTalk(C1.figures, (f) => { for (const who of ['A', 'B']) C1.figures[who].applyPose(talk.pose(C1.figures[who], C1.bases[who], who, f / FPS)); }, 0, C1.end, { fps: FPS }), talk);
  assert.ok(r.ok, list(r));
  assert.ok(r.rest.ask > 0.9);
  return `hands at rest for ${(100 * r.rest.ask).toFixed(0)} and ${(100 * r.rest.answer).toFixed(0)} percent of the lines`;
});

test('Limits name their source', () => {
  for (const [name, row] of Object.entries(TALK_LIMITS)) assert.ok(row.value != null && /^[VMAE]:/.test(row.from), name);
});

test('Fast enough for a full scene', () => {
  const s = C1;
  const pose = clonePose(s.bases.A);
  s.talk.layer(pose, s.figures.A, 'A', 3);
  const t0 = performance.now();
  for (let i = 0; i < 5000; i++) s.talk.pose(s.figures.A, s.bases.A, 'A', 1.5 + (i % 300) / 100);
  const ms = (performance.now() - t0) / 5000;
  assert.ok(ms < 0.5, `${ms} ms`);
  return `${(1000 * ms).toFixed(0)} microseconds a pose`;
});

{
  const { default: createDemo, TALKING_DEMO } = await import('../showcase/talking_scene.js');
  test('The demo passes the audit over its whole loop', () => {
    const [w, h] = [1280, 720];
    const s = createDemo({ width: w, height: h });
    const cam = createStageCamera();
    applyCamSpec(cam, TALKING_DEMO.view, w / h);
    const rec = recordTalk(s.figures, (f) => s.pose(f / FPS), 0, s.totalFrames - 1, { fps: FPS });
    const r = auditTalk(rec, s.talk, { project: createProjector(cam, w, h), height: h });
    assert.ok(r.ok && !r.warnings.length, `${list(r)} ${JSON.stringify(r.warnings)}`);
    assert.equal(r.checked.listeners, 8);
    assert.equal(r.checked.aside, 0);
    assert.equal(r.checked.still, 0);
    assert.equal(r.checked.shortLines, 0);
    assert.equal(r.checked.hidden, 0);
    const loop = Math.round(s.talk.loop * FPS);
    let minChest = Infinity;
    let minHead = Infinity;
    for (const a of s.talk.acts.filter((x) => x.role === 'listener')) {
      const seg = [];
      for (let k = Math.round(a.first * FPS); k <= Math.round((a.last + 0.8) * FPS); k++) seg.push(rec.rows[a.who][((k % loop) + loop) % loop]);
      const sp = (fn) => { const v = seg.map(fn); return Math.max(...v) - Math.min(...v); };
      minChest = Math.min(minChest, Math.max(sp((q) => (q.chestRel ?? q.chest)[0]), sp((q) => (q.chestRel ?? q.chest)[2])));
      minHead = Math.min(minHead, Math.max(sp((q) => (q.headRel ?? q.head)[0]), sp((q) => (q.headRel ?? q.head)[2])));
    }
    return `${read(r)}; min listener span chest ${minChest.toFixed(1)} deg, head ${minHead.toFixed(1)} deg`;
  });

  test('recordTalk rests continuous cloth with byte-identical auditTalk report and freshly draped cloth', () => {
    const [w, h] = [1280, 720];
    const s = createDemo({ width: w, height: h });
    const cam = createStageCamera();
    applyCamSpec(cam, TALKING_DEMO.view, w / h);
    const figs = Object.values(s.figures);
    const snap = (fig) => fig.garments.parts.map((part) => Float32Array.from(part.geometry.attributes.position.array));
    const versions = () => figs.map((fig) => fig.garments.parts[0].geometry.attributes.position.version);
    const end = 240;

    const vBefore = versions();
    const recRested = recordTalk(s.figures, (f) => s.pose(f / FPS), 0, end, { fps: FPS });
    const vAfter = versions();
    assert.deepEqual(vAfter.map((v, i) => v - vBefore[i]), [1, 1, 1], 'each figure drapes once during recordTalk');
    const clothAfter = figs.map(snap);
    s.pose(end / FPS);
    assert.deepEqual(clothAfter, figs.map(snap), 'cloth after recordTalk matches posing last frame anew');
    const rRested = auditTalk(recRested, s.talk, { project: createProjector(cam, w, h), height: h });

    const orig = figs.map((fig) => fig.garments.rest);
    figs.forEach((fig) => { fig.garments.rest = (fn) => fn(); });
    let rDraped;
    try {
      const recDraped = recordTalk(s.figures, (f) => s.pose(f / FPS), 0, end, { fps: FPS });
      rDraped = auditTalk(recDraped, s.talk, { project: createProjector(cam, w, h), height: h });
    } finally {
      figs.forEach((fig, i) => { fig.garments.rest = orig[i]; });
    }
    assert.equal(JSON.stringify(rRested), JSON.stringify(rDraped), 'auditTalk report differs when cloth rests');
    return `${end + 1} frames, 3 figures draped once, JSON byte-identical`;
  });
}

console.log(`\nTALKING TEST SUITE ${failed ? 'FAILED' : 'PASSED'} (${passed}/${passed + failed} tests passed)`);
process.exit(failed ? 1 : 0);
