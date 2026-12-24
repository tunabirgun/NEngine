#!/usr/bin/env node
/**
 * NEngine Backgammon Verification Suite
 *
 * The rules on known positions and on seeded games, the grip on flat discs, and whole played games on four pairs of
 * players: `auditBackgammon()`, pace and darts. Each rule of the audit gets a planted fault.
 *
 * Run: node tests/test_backgammon.mjs
 */

import assert from 'node:assert/strict';
import { core, characters as C, library as L, validation as V } from '../src/index.js';
import createDemo from '../showcase/backgammon_scene.js';

const T = core.THREE;
let passed = 0;
let failed = 0;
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
const codes = (r) => r.violations.map((v) => v.code);
const START = C.BACKGAMMON_START;
const fill = (few) => [...few, ...Array(15 - few.length).fill(1)];

console.log('\nRules');
test('the first throws have the known number of plays', () => {
  // 6-5 from the start, by hand: 24/13, 13/2, and 24/18, 13/7 or 8/2 with 13/8 or 8/3, of which 8/2 13/8 is 13/2.
  const plays = C.legalPlays([START, START], 0, [6, 5]);
  assert.ok(plays.some((p) => p[0].join() === '24,18,false' && p[1].join() === '18,13,false'), 'the runner is missing');
  assert.ok(plays.every((p) => p.length === 2));
  const boards = new Set(plays.map((p) => { const m = [...START]; for (const [a, b] of p) m[m.indexOf(a)] = b; return m.sort((x, y) => x - y).join(); }));
  assert.equal(boards.size, 7);
  assert.ok(!plays.some((p) => p.some(([, to]) => to === 19)), 'a step onto five checkers');
  assert.ok(C.legalPlays([START, START], 0, [3, 3]).every((p) => p.length === 4), 'a double is played four times');
  return `${boards.size} boards from 6-5`;
});
test('a checker on the bar comes in first, and a closed board keeps it out', () => {
  const men = [fill([25, 13]), fill([6, 6, 5, 5, 4, 4, 3, 3, 2, 2, 1, 1])];
  assert.ok(C.legalPlays(men, 0, [2, 1]).every((p) => p.length === 0));
  const open = [fill([25, 13]), fill([6, 6, 5, 5, 3, 3, 2, 2, 1, 1])];
  assert.ok(C.legalPlays(open, 0, [4, 2]).every((p) => p[0][0] === 25 && p[0][1] === 21));
  return '2 positions';
});
test('if only one number can be played it is the higher one', () => {
  // From 13 both 7 and 8 are open, and from either the way on to 2 is closed.
  const men = [fill([13]).map((p, i) => (i ? 1 : p)), [23, 23, ...Array(13).fill(22)]];
  const plays = C.legalPlays(men, 0, [6, 5]);
  assert.ok(plays.every((p) => p.length === 1 && p[0][0] - p[0][1] === 6), JSON.stringify(plays));
  return JSON.stringify(plays[0][0]);
});
test('seeded games are legal and the same again', () => {
  let turns = 0;
  let hits = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const g = C.playBackgammon({ seed, turns: 40 });
    const r = C.replayBackgammon(g);
    assert.ok(r.ok, `seed ${seed}: ${r.reason}`);
    assert.deepEqual(C.playBackgammon({ seed, turns: 40 }), g);
    turns += g.turns.length;
    hits += g.turns.flatMap((t) => t.steps).filter((s) => s[2]).length;
  }
  assert.ok(hits > 100);
  return `${turns} turns with ${hits} hits`;
});
test('wrong games are refused with a reason', () => {
  const g = C.playBackgammon({ seed: 3, turns: 3 });
  const [a, b, c] = g.turns;
  const wrong = [
    [{ turns: [a, a] }, /same player/], [{ turns: [{ ...a, dice: [7, 1] }] }, /no throw/], [{ turns: [{ ...a, steps: [[13, 12, false], a.steps[1]] }] }, /not on the dice/],
    [{ turns: [{ ...a, steps: [[12, 8, false], [12, 10, false]] }] }, /no checker/], [{ turns: [{ ...a, steps: [a.steps[0]] }] }, /not played/], [{ turns: [{ ...a, steps: a.steps.map(([p, q]) => [p, q, true]) }] }, /told wrongly/],
    [{ turns: [{ player: 0, dice: [5, 1], steps: [[24, 19, false], [6, 5, false]] }] }, /closed/], [{ start: [START, START.slice(1)], turns: [] }, /fifteen/],
  ];
  for (const [game, reason] of wrong) { const r = C.replayBackgammon(game); assert.ok(!r.ok && reason.test(r.reason), `${reason}: ${r.reason}`); }
  assert.ok(b && c);
  return `${wrong.length} refusals`;
});

console.log('\nBoard and grip');
test('no two points share a place, and each point is one place for both players', () => {
  const set = L.createBackgammonSet(core.createAtelier(), new T.Group());
  const { spot } = set.userData.api;
  const seen = new Set();
  for (let pip = 1; pip <= 24; pip++) {
    const [a, b] = [spot(0, pip, 0), spot(1, 25 - pip, 0)];
    assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-9, `point ${pip}`);
    seen.add(a.map((x) => x.toFixed(4)).join());
  }
  assert.equal(seen.size, 24);
  assert.throws(() => spot(0, 0), RangeError);
  assert.throws(() => L.createBackgammonSet(core.createAtelier(), new T.Group(), { checker: 0.1 }), RangeError);
  return `${seen.size} points`;
});
test('dice carry one to six, opposite faces add up to seven', () => {
  for (const [n, q] of Object.entries(L.DIE_FACES)) {
    assert.equal(L.readDie(q).number, Number(n));
    assert.equal(L.readDie(new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), Math.PI).multiply(q)).number, 7 - n);
  }
  return '6 faces';
});
test('thumb and forefinger lie on the rim of discs of several sizes and in nothing else', () => {
  let n = 0;
  for (const [radius, thickness, pitch] of [[0.016, 0.0085, [0.036, 0.033]], [0.020, 0.010, [0.046, 0.042]], [0.012, 0.002, null], [0.007, 0.014, null]]) {
    const { gaps } = C.fitDiscGrasp({ radius, thickness, pitch, fall: 45, turn: 0 });
    assert.ok(Math.abs(gaps.thumb) < 0.001 && Math.abs(gaps.finger) < 0.001, `radius ${radius}: ${JSON.stringify(gaps)}`);
    assert.ok(gaps.board > 0 && gaps.others > -0.001 && gaps.above > 0, `radius ${radius}: ${JSON.stringify(gaps)}`);
    n++;
  }
  assert.throws(() => C.fitDiscGrasp({ radius: 0.2, thickness: 0.01 }), RangeError);
  return `${n} discs`;
});

console.log('\nPlayed games');
const PAIRS = [[{ seed: 3 }, 'the demo'], [{ seed: 9, turns: 5, heights: [1.56, 1.88], hands: [0, 0] }, '1.56 and 1.88 m'], [{ seed: 6, turns: 4, hands: [0, 0] }, 'two right hands'], [{ seed: 12, turns: 4, heights: [1.84, 1.60], hands: [1, 1] }, 'two left hands']];
let demo = null;
for (const [options, name] of PAIRS) {
  const s = createDemo({ width: 640, height: 360, garments: 'panels', ...options });
  demo ??= s;
  const end = s.totalFrames - 1;
  test(`fingers, checkers, dice and boards, ${name}`, () => {
    const r = C.auditBackgammon(s.plan);
    assert.ok(r.ok, r.violations.map((v) => `${v.code} x${v.count} ${v.message}`).join('\n'));
    assert.equal(r.checked.boards, s.plan.game.turns.length);
    return `${r.checked.boards} turns, ${r.checked.held} held and ${r.checked.fingers} finger readings, grip ${(1000 * r.worst.grip).toFixed(2)} mm`;
  });
  test(`pace of people, no darts, ${name}`, () => {
    for (const { figure } of s.players) {
      const m = V.auditMotionEnvelope(figure, (f) => { s.pose(f / 60); }, 0, end);
      assert.ok(m.ok, m.violations.slice(0, 4).map((v) => `${v.code} ${v.side} ${v.frame} ${v.measured.toFixed(1)}`).join('\n'));
    }
    const d = V.auditDarts(V.recordTalk(Object.fromEntries(s.players.map((p) => [p.figure.root.name, p.figure])), (f) => s.pose(f / 60), 0, end));
    assert.ok(d.ok, d.violations.map((v) => v.message).join('\n'));
    return `${d.checked.limbs} limbs in ${d.checked.frames} frames`;
  });
}
test('the same in any order of the frames', () => {
  const seen = (t) => { demo.pose(t); return [...[0, 1].flatMap((n) => demo.set.userData.api.die(n).position.toArray()), ...demo.plan.pieces.flatMap((_, i) => demo.set.userData.api.checker(i).position.toArray()), ...demo.players.flatMap((p) => p.figure.state.hands[p.hand].grasp.toArray())]; };
  const times = [1.7, 4.4, 5.1, 9, 14.2, 21.7];
  const first = times.map(seen);
  for (const i of [4, 0, 5, 2, 1, 3]) assert.deepEqual(seen(times[i]), first[i]);
  return `${times.length} jumps`;
});

console.log('\nPlanted faults');
const { plan, set, players } = demo;
const { api } = set.userData;
const move = plan.pieces.flatMap((p, id) => p.moves.map((m) => ({ id, ...m }))).sort((a, b) => a.t0 - b.t0)[0];
const [roll] = plan.rolls;
const still = plan.pieces.findIndex((p) => !p.moves.length);
const near = { from: move.t0 - 0.1, to: move.t1 + 0.1 };
const after = (change) => (t) => { plan.apply(t); change(t); };
const FAULTS = {
  NOT_HELD: { ...near, observe: after(() => { api.checker(move.id).position.y += 0.02; }) },
  HAND_IN_PIECES: { ...near, observe: (t) => { plan.apply(t); const p = plan.pose(move.player, t); p.hands[players[move.player].hand].pos[1] -= 0.008; players[move.player].figure.applyPose(p); } },
  HAND_IN_DICE: { from: roll.shake[0], to: roll.shake[1], observe: after(() => { const h = players[roll.player].figure.arms[players[roll.player].hand].rig.root.localToWorld(new T.Vector3(0.012 * (players[roll.player].hand ? -1 : 1), -0.01, 0.12)); api.die(0).position.copy(set.worldToLocal(h)); }) },
  WRIST_STRAIN: { ...near, observe: (t) => { plan.apply(t); const p = plan.pose(move.player, t); const h = p.hands[players[move.player].hand]; h.quat = new T.Quaternion(...h.quat).multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), 1.6)).toArray(); players[move.player].figure.applyPose(p); } },
  HANDS_MEET: { from: 0, to: 0.2, observe: (t) => { plan.apply(t); const p = plan.pose(1, t); const q = plan.pose(0, t).hands[1 - players[0].hand].pos; p.hands[1 - players[1].hand].pos = [q[0], q[1], q[2] - 0.06]; players[1].figure.applyPose(p); } },
  CHECKERS_OVERLAP: { ...near, observe: after(() => { api.checker(still).position.copy(api.checker(still === 0 ? 1 : 0).position).x += 0.01; }) },
  CHECKER_FLOATS: { ...near, observe: after(() => { api.checker(still).position.y += 0.004; }) },
  PIECE_JUMPS: { ...near, observe: after((t) => { if (t > move.t1) api.checker(still).position.y += 0.05; }) },
  DIE_IN_BOARD: { from: roll.end, to: roll.end + 0.2, observe: after(() => { api.die(1).position.y -= 0.003; }) },
  DIE_SHOWS_WRONG: { from: roll.end, to: roll.end + 0.2, observe: after(() => { api.die(1).quaternion.multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), Math.PI / 2)); }) },
  DICE_OVERLAP: { from: roll.end, to: roll.end + 0.2, observe: after(() => { api.die(1).position.copy(api.die(0).position).x += 0.006; }) },
  WRONG_BOARD: { from: plan.turns[0].to - 0.1, to: plan.turns[0].to + 0.1, observe: after(() => { api.checker(move.id).position.set(...plan.pieces[move.id].home); }) },
  NOTHING_CHECKED: { from: 0, to: 0.4 },
};
for (const [code, options] of Object.entries(FAULTS)) test(code, () => {
  const r = C.auditBackgammon(plan, options);
  assert.ok(codes(r).includes(code), `found ${codes(r).join(', ') || 'nothing'}`);
  return r.violations.find((v) => v.code === code).message;
});
test('ILLEGAL', () => {
  const game = { ...plan.game, turns: [plan.game.turns[0], plan.game.turns[0]] };
  const r = C.auditBackgammon({ ...plan, game }, { from: 0, to: 0.1 });
  assert.ok(codes(r).includes('ILLEGAL'));
  assert.throws(() => C.planBackgammon({ set, players, game }), RangeError);
  assert.throws(() => C.planBackgammon({ set: players[0].figure.root, players }), RangeError);
  return r.violations[0].message;
});

console.log('\nFigure options and resting cloth');
test('planBackgammon refuses mitten hands and warns without upperBody articulated', () => {
  const K = core.createAtelier();
  const makePair = (optsA, optsB) => {
    const s = new T.Group();
    L.createSeminarTable(K, s, { name: 'Table', width: 0.95, depth: 0.70, topY: 0.70 });
    const stoolA = L.createLectureStool(K, s, { name: 'A', seatY: 0.47, z: 0.57, yaw: Math.PI });
    const stoolB = L.createLectureStool(K, s, { name: 'B', seatY: 0.47, z: -0.57 });
    const ada = C.createFigure(K, s, { name: 'Ada', ...optsA });
    const ben = C.createFigure(K, s, { name: 'Ben', ...optsB });
    s.updateMatrixWorld(true);
    const set2 = L.createBackgammonSet(K, s, { y: 0.70 });
    const game2 = C.playBackgammon({ seed: 3, turns: 1 });
    return {
      set: set2,
      game: game2,
      players: [
        { figure: ada, base: C.poseSitStand(ada, { seat: C.seatSpecOf(ada, stoolA), u: 0 }) },
        { figure: ben, base: C.poseSitStand(ben, { seat: C.seatSpecOf(ben, stoolB), u: 0 }), hand: 1 },
      ],
    };
  };
  const bothArt = { hands: 'articulated', upperBody: 'articulated' };
  assert.throws(
    () => C.planBackgammon(makePair({}, bothArt)),
    (err) => err instanceof RangeError && err.message.includes('"Ada"') && err.message.includes("hands: 'articulated'") && err.message.includes("upperBody: 'articulated'"),
  );
  assert.throws(
    () => C.planBackgammon(makePair(bothArt, {})),
    (err) => err instanceof RangeError && err.message.includes('"Ben"') && err.message.includes("hands: 'articulated'"),
  );
  const warned = C.planBackgammon(makePair({ hands: 'articulated' }, bothArt));
  assert.ok(Object.isFrozen(warned.warnings) && warned.warnings.length === 1, JSON.stringify(warned.warnings));
  assert.ok(warned.warnings[0].includes('Ada') && warned.warnings[0].includes("upperBody: 'articulated'"), warned.warnings[0]);
  const cleanPlan = C.planBackgammon(makePair(bothArt, bothArt));
  assert.ok(Object.isFrozen(cleanPlan.warnings) && cleanPlan.warnings.length === 0);
  return 'mitten refused for both players; warning without upperBody, none with it';
});
test('auditBackgammon gives byte-identical report with resting cloth and leaves cloth freshly draped', () => {
  const s = createDemo({ width: 640, height: 360, garments: 'continuous', turns: 2 });
  const figs = s.players.map((p) => p.figure);
  const snap = (f) => f.garments.parts.map((part) => Float32Array.from(part.geometry.attributes.position.array));
  const partVersions = () => figs.map((f) => f.garments.parts.map((part) => part.geometry.attributes.position.version));
  const restCalls = figs.map(() => 0);
  const origRest = figs.map((f) => f.garments.rest);
  figs.forEach((f, i) => { f.garments.rest = (w) => { restCalls[i]++; return origRest[i](w); }; });

  const vBefore = partVersions();
  let rested;
  try { rested = C.auditBackgammon(s.plan, { to: 6 }); } finally { figs.forEach((f, i) => { f.garments.rest = origRest[i]; }); }
  const vAfter = partVersions();
  const maxDeltas = vAfter.map((vers, i) => Math.max(...vers.map((v, p) => v - vBefore[i][p])));
  assert.deepEqual(restCalls, [1, 1], 'both players rest cloth during auditBackgammon');
  assert.ok(maxDeltas[0] === 1 && maxDeltas[1] <= 1, `expected at most 1 drape per player (active=1), got ${JSON.stringify(maxDeltas)}`);
  const clothAfterAudit = figs.map(snap);
  s.plan.apply(Math.floor(6 * 60) / 60);
  assert.deepEqual(clothAfterAudit, figs.map(snap), 'cloth after audit equals cloth after posing last frame anew');

  // Compare with draping every frame (bypassing rest).
  figs.forEach((f) => { f.garments.rest = (w) => w(); });
  let draped;
  try { draped = C.auditBackgammon(s.plan, { to: 6 }); } finally { figs.forEach((f, i) => { f.garments.rest = origRest[i]; }); }
  assert.equal(JSON.stringify(rested), JSON.stringify(draped), 'report differs when cloth rests');
  assert.ok(rested.ok);
  return `${rested.checked.frames} frames, JSON byte-identical, cloth bit-identical`;
});

console.log(`\nBACKGAMMON TEST SUITE ${failed ? 'FAILED' : 'PASSED'} (${passed}/${passed + failed} tests passed)`);
process.exit(failed ? 1 : 0);
