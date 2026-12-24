#!/usr/bin/env node
/**
 * NEngine Ball Play Verification Suite
 *
 * The way of a pass against the plain laws of motion, and whole rounds of passes with people of 1.20 to 1.88 m,
 * right- and left-footed: `auditBallPlay()`, pace and darts. Each rule of the audit gets a planted fault.
 *
 * Run: node tests/test_ball_play.mjs
 */

import assert from 'node:assert/strict';
import { core, characters as C, library as L, validation as V } from '../src/index.js';
import createDemo from '../showcase/ball_play_scene.js';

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
const near = (a, b, e, what) => assert.ok(Math.abs(a - b) <= e, `${what}: ${a} instead of ${b}`);

console.log('\nThe ball');
test('a rolling pass arrives where and as fast as it should', () => {
  let n = 0;
  for (const [a, b, arrive] of [[[0, 0], [3, 0], 1.05], [[1, -2], [-3, 4], 0.7], [[0, 0], [0, 12], 1.5]]) {
    const p = C.planPass(a, b, { arrive });
    const end = p.at(p.duration);
    near(end.x, b[0], 1e-6, 'x'); near(end.z, b[1], 1e-6, 'z');
    const h = 1e-4;
    near(p.at(p.duration).distanceTo(p.at(p.duration - h)) / h, arrive, 1e-3, 'speed at the end');
    // Energy: what is lost is the resistance over the way.
    near(p.speed ** 2 - arrive ** 2, 2 * C.BALL_PHYSICS.roll * 9.81 * p.far, 1e-9, 'loss');
    n++;
  }
  return `${n} passes`;
});
test('a chip flies as thrown, loses its share at every knock and rolls out', () => {
  for (const far of [2, 5, 9]) {
    const p = C.planPass([0, 0], [far, 0], { kind: 'chip' });
    near(p.at(p.duration).x, far, 0.002, 'end');
    const air = p.parts.filter((k) => k.kind === 'air');
    assert.equal(air.length, 2);
    for (const k of air) {
      const h = 1e-3;
      const m = 0.5 * (k.t0 + k.t1);
      near((p.at(m + h).y - 2 * p.at(m).y + p.at(m - h).y) / h ** 2, -9.81, 0.01, 'fall');
      near(p.at(m).y - p.radius, k.high ** 2 / (2 * 9.81), 1e-6, 'height');
    }
    near(air[1].high / air[0].high, C.BALL_PHYSICS.bounce, 1e-9, 'bounce');
    // It does not get faster where it begins to roll.
    const h = 1e-4;
    const roll = p.parts[2];
    assert.ok((p.at(roll.t0 + h).x - p.at(roll.t0).x) / h < air[1].v + 1e-3, 'faster on the ground');
    for (let t = 0; t < p.duration; t += 0.01) assert.ok(p.at(t).y >= p.radius - 1e-9);
  }
  return '3 lengths';
});
test('passes and balls that make no sense are refused', () => {
  assert.throws(() => C.planPass([0, 0], [0.1, 0]), RangeError);
  assert.throws(() => C.planPass([0, 0], [3, 0], { kind: 'lob' }), RangeError);
  assert.throws(() => C.planPass([0, 0], [3, 0], { arrive: 0 }), RangeError);
  assert.throws(() => L.createFootball(core.createAtelier(), new T.Group(), { radius: 1 }), RangeError);
  return '4 refusals';
});

console.log('\nRounds');
const ROUND = (order, chip) => order.map((to, k) => ({ to, kind: k === chip ? 'chip' : 'roll' }));
const CASES = [
  [{}, 'the demo'],
  [{ seed: 9, heights: [1.20, 1.35, 1.50], feet: [1, 0, 1], passes: ROUND([1, 2, 0, 1, 2, 0], 4) }, 'three children'],
  [{ seed: 2, heights: [1.88, 1.60, 1.76], feet: [1, 1, 0], passes: ROUND([2, 1, 0, 2, 1, 0], 1) }, 'the other way round'],
];
let demo = null;
for (const [options, name] of CASES) {
  const s = createDemo({ width: 640, height: 360, garments: 'panels', ...options });
  demo ??= s;
  const end = s.totalFrames - 1;
  test(`shoes, ball, ground and balance, ${name}`, () => {
    const r = C.auditBallPlay(s.plan);
    assert.ok(r.ok, r.violations.map((v) => `${v.code} x${v.count} ${v.message}`).join('\n'));
    assert.equal(r.checked.kicks, 6);
    assert.equal(r.checked.stops, 6);
    return `${r.checked.held} frames under the sole, ${r.checked.kicks} kicks, ${r.checked.near} shoe readings, sole ${(1000 * r.worst.onBall).toFixed(1)} mm, kicks ${(1000 * r.worst.kick).toFixed(1)} mm`;
  });
  test(`the kicking foot goes home the short way, ${name}`, () => {
    let most = 0;
    const originals = [];
    for (const { figure, foot } of s.players) {
      const { applyPose } = figure;
      originals.push([figure, applyPose]);
      let last = null;
      figure.applyPose = (pose, ...rest) => {
        if (last !== null) most = Math.max(most, Math.abs(pose.feet[foot].yaw - last));
        last = pose.feet[foot].yaw;
        return applyPose.call(figure, pose, ...rest);
      };
    }
    for (let f = 0; f <= end; f++) s.pose(f / 60);
    for (const [figure, applyPose] of originals) figure.applyPose = applyPose;
    assert.ok(most > 0.01 && most < 0.2, `the foot turns ${(most * 57.3).toFixed(1)} degrees in one frame`);
    return `${(most * 57.3).toFixed(1)} degrees a frame at most`;
  });
  test(`pace of people, no darts, ${name}`, () => {
    for (const { figure } of s.players) {
      const m = V.auditMotionEnvelope(figure, (f) => { s.pose(f / 60); }, 0, end);
      assert.ok(m.ok, m.violations.slice(0, 4).map((v) => `${v.code} ${v.side ?? ''} ${v.frame} ${v.measured.toFixed(1)}`).join('\n'));
    }
    const d = V.auditDarts(V.recordTalk(Object.fromEntries(s.players.map((p, i) => [`P${i}`, p.figure])), (f) => s.pose(f / 60), 0, end));
    assert.ok(d.ok, d.violations.map((v) => v.message).join('\n'));
    return `${d.checked.limbs} limbs in ${d.checked.frames} frames`;
  });
}
test('the same in any order of the frames', () => {
  const seen = (t) => { demo.pose(t); return [...demo.ball.position.toArray(), ...demo.ball.quaternion.toArray(), ...demo.players.flatMap((p) => p.figure.legs.flatMap((l) => l.end.getWorldPosition(new T.Vector3()).toArray()))]; };
  const times = [0.5, 1.9, 3.4, 5.1, 9.3, 12.2];
  const first = times.map(seen);
  for (const i of [4, 0, 5, 2, 1, 3]) assert.deepEqual(seen(times[i]), first[i]);
  return `${times.length} jumps`;
});

console.log('\nPlanted faults');
const { plan, ball, players } = demo;
const [first, second] = plan.touches;
const { figure } = players[first.player.index];
const change = (edit) => (t) => { plan.apply(t); const p = plan.pose(first.player.index, t); edit(p, t); figure.applyPose(p); };
const lift = (by) => change((p) => { const f = p.feet[first.player.foot]; if (f.anklePos) f.anklePos[1] += by; });
const about = { from: first.kick - 0.2, to: first.kick + 0.2 };
const rolling = { from: first.kick + 0.5, to: first.kick + 1.2 };
const ballOff = (edit) => (t) => { plan.apply(t); edit(t); };
const FAULTS = {
  SHOE_IN_BALL: { from: 0.2, to: 0.6, observe: lift(-0.02) },
  SOLE_OFF_BALL: { from: 0.2, to: 0.6, observe: lift(0.02) },
  KICK_MISSES: { ...about, observe: lift(0.09) },
  STOP_MISSES: { from: second.from - 0.1, to: second.from + 0.1, observe: ballOff(() => { ball.position.y -= 0.02; }) },
  LEG_IN_BALL: { from: 0.2, to: 0.6, observe: ballOff(() => { const l = figure.legs[first.player.foot]; figure.root.updateWorldMatrix(true, true); l.end.getWorldPosition(ball.position).lerp(l.mid.clone().applyMatrix4(figure.body.matrixWorld), 0.5); }) },
  SHOE_UNDER_GROUND: { ...about, observe: lift(-0.12) },
  FOOT_SLIPS: { ...about, observe: change((p, t) => { p.feet[1 - first.player.foot].pos[0] += 0.1 * (t - first.kick); }) },
  OFF_BALANCE: { from: 0.2, to: 0.6, observe: change((p) => { p.hips.dx += 0.2 * (first.player.foot ? 1 : -1); }) },
  BALL_OFF_GROUND: { ...rolling, observe: ballOff(() => { ball.position.y += 0.01; }) },
  BALL_JUMPS: { ...rolling, observe: ballOff((t) => { if (t > first.kick + 0.8) ball.position.x += 0.4; }) },
  BALL_SPEEDS_UP: { ...rolling, observe: ballOff((t) => { const u = Math.max(0, t - first.kick - 0.8); ball.position.x += Math.sign(first.way.dir[0]) * 3 * u * u; }) },
  BALL_SLIDES: { ...rolling, observe: ballOff(() => { ball.quaternion.identity(); }) },
  NOTHING_CHECKED: { from: plan.touches[0].kick + 0.6, to: plan.touches[0].kick + 0.9 },
};
for (const [code, options] of Object.entries(FAULTS)) test(code, () => {
  const r = C.auditBallPlay(plan, options);
  assert.ok(codes(r).includes(code), `found ${codes(r).join(', ') || 'nothing'}`);
  return r.violations.find((v) => v.code === code).message;
});
test('rounds that cannot be played are refused with a reason', () => {
  const again = (o) => () => C.planBallPlay({ ball, players, passes: [{ to: 1 }], ...o });
  assert.throws(again({ passes: [{ to: 0 }] }), /no other player/);
  assert.throws(again({ passes: [{ to: 1, hold: 0.5 }] }), /with the ball/);
  assert.throws(again({ players: players.map((p, i) => (i ? p : { ...p, yaw: p.yaw + 1.5 })) }), /beside the way/);
  assert.throws(again({ ball: figure.root }), /createFootball/);
  assert.throws(again({ players: [players[0]] }), /two players/);
  assert.throws(again({ passes: [] }), /one pass/);
  return '6 refusals';
});

console.log(`\nBALL PLAY TEST SUITE ${failed ? 'FAILED' : 'PASSED'} (${passed}/${passed + failed} tests passed)`);
process.exit(failed ? 1 : 0);
