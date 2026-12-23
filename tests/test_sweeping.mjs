#!/usr/bin/env node
/**
 * NEngine Sweeping Verification Suite
 *
 * `planSweep()` and `auditSweep()` on three statures, with either hand lower, on a turned and a moving base, and on
 * the demo over its whole length. Each rule of the audit gets a planted fault.
 *
 * Run: node tests/test_sweeping.mjs
 */

import assert from 'node:assert/strict';
import { core, characters as C, library as L, validation as V } from '../src/index.js';
import createDemo, { SWEEPING_DEMO } from '../showcase/sweeping_scene.js';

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

const K = core.createAtelier();
function sweeper(height, options = {}) {
  const root = new T.Group();
  const figure = C.createFigure(K, root, { name: `Sweeper${height}`, height, upperBody: 'articulated', hands: 'articulated', armPosture: 'relaxed', coat: 'shirt' });
  const broom = L.createBroom(K, root, { fan: options.fan ?? 'straw', length: L.fitBroom(height) });
  const litter = L.createLitter(K, root, { count: 60, area: [-0.3, 0.4, 1.0, 1.1] });
  const base = figure.restPose({ x: 0.3, y: options.y ?? 0, z: 0.1, yaw: options.yaw ?? 0 });
  return { figure, broom, litter, base, plan: C.planSweep(figure, base, { broom, litter, lower: options.lower ?? 0, bouts: [[1.2, 4], [9.4, 3]] }) };
}
const CASES = [[1.72, {}], [1.56, { lower: 1, fan: 'flat', yaw: 0.6 }], [1.88, { yaw: -1.1, y: 0.42 }]].map(([h, o]) => [`${h} m${o.lower ? ', left hand lower' : ''}${o.y ? ', on a step' : ''}`, sweeper(h, o)]);
const codes = (r) => r.violations.map((v) => v.code);

console.log('\nBroom and litter');
test('bristles give to the ground and come back to their shape', () => {
  const { broom } = CASES[0][1];
  const p = broom.children.find((o) => o.name.endsWith('.bristles')).geometry.attributes.position;
  broom.userData.api.settle([0, 1, 0, 1], 0);
  const free = Array.from(p.array);
  broom.userData.api.settle([0, 1, 0, -0.03], 0.05);
  let low = Infinity;
  for (let i = 0; i < p.count; i++) low = Math.min(low, p.getY(i));
  assert.ok(low >= 0.03 - 1e-6, `tips at ${low}`);
  broom.userData.api.settle([0, 1, 0, 1], 0);
  assert.deepEqual(Array.from(p.array), free);
  return `${p.count} points`;
});
test('tools refuse sizes that cannot work', () => {
  const g = new T.Group();
  for (const o of [{ length: 0.4 }, { fan: 'feather' }, { grips: [1.0, 0.95] }, { bristles: 1.2 }]) assert.throws(() => L.createBroom(K, g, o), RangeError);
  assert.throws(() => L.createLitter(K, g, { count: 0 }), RangeError);
  return '5 refusals';
});

console.log('\nStrokes');
test('no two strokes are alike, and bouts must not overlap', () => {
  const s = C.planStrokes([[1, 6], [14, 6]], 3);
  assert.equal(s.length, 12);
  assert.equal(new Set(s.map((k) => k.pull.toFixed(4))).size, 12);
  assert.ok(s.some((k) => k.wide < 0.75) && s.some((k) => k.wide > 0.85));
  assert.throws(() => C.planStrokes([[1, 6], [3, 2]], 3), RangeError);
  assert.throws(() => C.planStrokes([[1, 0]], 3), RangeError);
  return `${s.length} strokes of ${Math.min(...s.map((k) => k.pull)).toFixed(2)} to ${Math.max(...s.map((k) => k.pull)).toFixed(2)} s`;
});

console.log('\nSweeping');
for (const [name, { figure, plan }] of CASES) {
  test(`hands, bristles, legs and wrists, ${name}`, () => {
    const r = C.auditSweep(figure, plan);
    assert.ok(r.ok, r.violations.map((v) => v.message).join('\n'));
    assert.ok(r.checked.sweeping > 150 && r.checked.strokes === 7);
    return `${r.checked.hands} hands and ${r.checked.sweeping} sweeping frames, grip ${(1000 * r.worst.grip).toFixed(2)} mm, ${(100 * r.worst.bearing).toFixed(0)} percent bearing, legs ${(1000 * r.worst.legs).toFixed(0)} mm`;
  });
  test(`pace of a person, no darts, ${name}`, () => {
    const end = Math.floor(plan.duration * 60);
    const m = V.auditMotionEnvelope(figure, (f) => { plan.apply(f / 60); }, 0, end);
    assert.ok(m.ok, m.violations.slice(0, 3).map((v) => `${v.code} ${v.frame} ${v.measured}`).join('\n'));
    const d = V.auditDarts(V.recordTalk({ A: figure }, (f) => plan.apply(f / 60), 0, end));
    assert.ok(d.ok, d.violations.map((v) => v.message).join('\n'));
    return `${d.checked.limbs} limbs in ${d.checked.frames} frames`;
  });
}
test('the same in any order of the frames', () => {
  let n = 0;
  for (const [, { figure, plan, broom }] of CASES) {
    const seen = (t) => { plan.apply(t); return [...broom.position.toArray(), ...broom.quaternion.toArray(), ...figure.state.hands.flatMap((h) => h.grasp.toArray()), ...plan.litterAt(7, t)]; };
    const times = [0.3, 1.7, 2.9, 5.2, 9.9, 12.4];
    const first = times.map(seen);
    for (const i of [4, 0, 5, 2, 1, 3]) { seen(times[(i + 2) % 6]); assert.deepEqual(seen(times[i]), first[i]); n++; }
  }
  return `${n} jumps`;
});
test('litter goes the way of the strokes and only while one is near', () => {
  let moved = 0;
  for (const [, { plan, litter, figure }] of CASES) {
    const side = C.clonePose(figure.pose).root.yaw;
    const across = [(plan.lower ? -1 : 1) * Math.cos(side), (plan.lower ? 1 : -1) * Math.sin(side)];
    litter.userData.info.start.forEach((p, i) => {
      const e = plan.litterAt(i, plan.duration);
      const way = (e[0] - p[0]) * across[0] + (e[1] - p[1]) * across[1];
      if (Math.hypot(e[0] - p[0], e[1] - p[1]) > 1e-6) { moved++; assert.ok(way > -0.05, `piece ${i} goes back by ${way.toFixed(3)} m`); }
      assert.deepEqual(plan.litterAt(i, 0.5), [...p, 0]);
      let last = plan.litterAt(i, 0);
      for (let f = 1; f <= plan.duration * 60; f++) {
        const q = plan.litterAt(i, f / 60);
        assert.ok(Math.hypot(q[0] - last[0], q[1] - last[1]) * 60 < 2.6, `piece ${i} jumps at ${(f / 60).toFixed(2)} s`);
        last = q;
      }
    });
  }
  assert.ok(moved > 30, `${moved} pieces moved`);
  return `${moved} of 180 pieces moved`;
});

console.log('\nPlanted faults');
const { figure, plan, broom, base } = CASES[0][1];
const mid = plan.strokes[1].t + 0.5 * plan.strokes[1].pull;
const FAULTS = {
  HAND_OFF_HANDLE: { observe: (t) => { plan.apply(t); if (t > 2) { const p = plan.pose(t); p.hands[1].pos[1] += 0.01; figure.applyPose(p); } } },
  WRIST_STRAIN: { observe: (t) => { const p = plan.pose(t); plan.apply(t); const q = new T.Quaternion(...p.hands[0].quat).multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), 1.9)); p.hands[0].quat = q.toArray(); figure.applyPose(p); } },
  BRISTLES_UNDER_GROUND: { observe: (t) => { plan.apply(t); broom.userData.api.settle([0, 1, 0, 1], 0); } },
  BRISTLES_OFF_GROUND: { observe: (t) => { plan.apply(t); broom.position.y += 0.03; } },
  TOO_FAST: { plan: C.planSweep(figure, base, { broom, bouts: [[1.2, 4]], pace: 1.6 }) },
  BROOM_IN_LEGS: { observe: (t) => { plan.apply(t); broom.position.set(base.root.x - 0.09, 0, base.root.z); broom.quaternion.identity(); } },
  NOT_LIFTED: { observe: (t) => { plan.apply(t); broom.position.y = Math.min(broom.position.y, 0.0); } },
  NOTHING_CHECKED: { from: 0, to: 0.8 },
};
for (const [code, { plan: other = plan, ...options }] of Object.entries(FAULTS)) {
  test(code, () => {
    const r = C.auditSweep(figure, other, { from: 0, to: code === 'NOT_LIFTED' ? other.duration : mid + 1, ...options });
    assert.ok(codes(r).includes(code), `found ${codes(r).join(', ') || 'nothing'}`);
    return r.violations.find((v) => v.code === code).message;
  });
}
test('DART', () => {
  const still = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  const twitch = (f) => { const p = C.clonePose(still); const u = (f - 60) / 18; if (u > 0 && u < 1) p.hands[0].pos[2] += 0.09 * Math.sin(Math.PI * u) ** 2; figure.applyPose(p); };
  const r = V.auditDarts(V.recordTalk({ A: figure }, twitch, 0, 150));
  assert.deepEqual(codes(r), ['DART']);
  assert.ok(V.auditDarts(V.recordTalk({ A: figure }, () => figure.applyPose(still), 0, 150)).ok);
  assert.deepEqual(codes(V.auditDarts(V.recordTalk({ A: figure }, twitch, 0, 10))), ['NOTHING_CHECKED']);
  return r.violations[0].message;
});
test('plans refuse what cannot be done', () => {
  assert.throws(() => C.planSweep(figure, base, { broom: figure.root, bouts: [[1, 2]] }), RangeError);
  assert.throws(() => C.planSweep(figure, base, { broom, bouts: [[1, 2]], lower: 2 }), RangeError);
  assert.throws(() => C.planSweep(figure, base, { broom, bouts: [[1, 2]], pace: 0 }), RangeError);
  return '3 refusals';
});

console.log('\nDemo');
test('the whole demo passes, the step between the bouts included', () => {
  const s = createDemo({ width: 640, height: 360, garments: 'panels' });
  const end = SWEEPING_DEMO.seconds * 60;
  const r = C.auditSweep(s.figure, s.plan);
  assert.ok(r.ok, r.violations.map((v) => v.message).join('\n'));
  const m = V.auditMotionEnvelope(s.figure, (f) => { s.pose(f / 60); }, 0, end);
  assert.ok(m.ok, m.violations.slice(0, 3).map((v) => `${v.code} ${v.side} ${v.frame} ${v.measured}`).join('\n'));
  const rec = V.recordTalk({ A: s.figure }, (f) => s.pose(f / 60), 0, end);
  const d = V.auditDarts(rec);
  assert.ok(d.ok, d.violations.map((v) => v.message).join('\n'));
  // A foot that carries stays where it is.
  let slip = 0;
  for (let f = 1; f <= end; f++) for (const i of [0, 1]) {
    const [a, b] = [rec.rows.A[f - 1].ankles[i], rec.rows.A[f].ankles[i]];
    if (s.plan.pose(f / 60).feet[i].planted !== false && s.plan.pose((f - 1) / 60).feet[i].planted !== false) slip = Math.max(slip, Math.hypot(a[0] - b[0], a[2] - b[2]));
  }
  assert.ok(slip < 0.001, `a planted foot slips by ${(1000 * slip).toFixed(1)} mm a frame`);
  return `${r.checked.strokes} strokes in ${end} frames, feet slip ${(1000 * slip).toFixed(2)} mm a frame at most`;
});

console.log(`\nSWEEPING TEST SUITE ${failed ? 'FAILED' : 'PASSED'} (${passed}/${passed + failed} tests passed)`);
process.exit(failed ? 1 : 0);
