#!/usr/bin/env node
/**
 * NEngine Haircut Verification Suite
 *
 * Scissors and comb, thumb and finger in the rings, and whole haircuts on three pairs of people: `auditHaircut()`,
 * pace and darts. Each rule of the audit gets a planted fault, and a haircut that cannot look right has to say so.
 *
 * Run: node tests/test_haircut.mjs
 */

import assert from 'node:assert/strict';
import { core, characters as C, library as L, validation as V } from '../src/index.js';
import createDemo from '../showcase/haircut_scene.js';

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
const codes = (r) => r.violations.map((v) => v.code);

console.log('\nTools and grip');
test('the blades meet when shut and part evenly', () => {
  const s = L.createHairScissors(K, new T.Group());
  const { blade } = s.userData.info;
  const tips = (angle) => { s.userData.api.open(angle); s.updateWorldMatrix(true, true); return s.children.filter((o) => /half\.\d$/.test(o.name)).map((h) => new T.Vector3(0, 0, blade).applyMatrix4(h.matrixWorld)); };
  const [a, b] = tips(0);
  assert.ok(a.distanceTo(b) < 1e-9);
  const [c, d] = tips(0.4);
  assert.ok(Math.abs(c.distanceTo(d) - 2 * blade * Math.sin(0.2)) < 1e-9);
  assert.ok(Math.abs(c.x + d.x) < 1e-9);
  assert.throws(() => s.userData.api.open(2), RangeError);
  return '2 angles';
});
test('tools refuse sizes that cannot work', () => {
  assert.throws(() => L.createHairScissors(K, new T.Group(), { length: 0.5 }), RangeError);
  assert.throws(() => L.createComb(K, new T.Group(), { row: 0.01 }), RangeError);
  assert.throws(() => L.createComb(K, new T.Group(), { handle: 0.01 }), RangeError);
  return '3 refusals';
});
test('thumb and ring finger go through the rings of hands of three sizes, shut and open', () => {
  let worst = 0;
  for (const height of [1.56, 1.72, 1.90]) {
    const figure = C.createFigure(K, new T.Group(), { name: `Hand${height}`, height, upperBody: 'articulated', hands: 'articulated' });
    const g = C.fitScissorsGrasp(L.createHairScissors(K, new T.Group()), { figure, angles: [0.05, 0.23], lead: 65 });
    worst = Math.max(worst, ...g.miss);
  }
  assert.ok(worst < 0.002, `${(1000 * worst).toFixed(1)} mm beside the middle`);
  assert.throws(() => C.fitScissorsGrasp(new T.Group()), RangeError);
  return `${(1000 * worst).toFixed(2)} mm beside the middle at most`;
});
test('strokes differ, stay in the field and leave time to go over', () => {
  const s = C.planCutStrokes({ count: 12, phi: 170, width: 20, seed: 5 });
  assert.equal(new Set(s.map((k) => k.up.toFixed(4))).size, 12);
  assert.ok(s.every((k) => Math.abs(k.phi - 170) < 24 && k.snips.length >= 2));
  for (let i = 1; i < s.length; i++) assert.ok(s[i].t - s[i - 1].t - s[i - 1].up > 0.9);
  assert.throws(() => C.planCutStrokes({ count: 0 }), RangeError);
  return `${s.length} strokes, ${s.reduce((a, k) => a + k.snips.length, 0)} snips`;
});

console.log('\nHaircuts');
const CASES = [[{}, 'the demo'], [{ heights: [1.86, 1.78], hair: 'cropped', seed: 5, seat: 0.608 }, 'cropped hair, tall people'], [{ heights: [1.60, 1.66], hair: 'cropped', seed: 11, phi: 150, seat: 0.52, count: 4 }, 'cropped hair, small people, from the side']];
let demo = null;
for (const [options, name] of CASES) {
  const s = createDemo({ width: 640, height: 360, garments: 'panels', ...options });
  demo ??= s;
  const end = s.totalFrames - 1;
  test(`rings, comb, blades, head and bodies, ${name}`, () => {
    assert.deepEqual(s.plan.warnings, []);
    const r = C.auditHaircut(s.plan);
    assert.ok(r.ok, r.violations.map((v) => `${v.code} x${v.count} ${v.message}`).join('\n'));
    assert.equal(r.checked.snips, s.plan.strokes.reduce((a, k) => a + k.snips.length, 0));
    return `${r.checked.snips} snips, ${r.checked.teeth} frames in the hair, rings ${(1000 * r.worst.ring).toFixed(1)} mm, hands ${(1000 * r.worst.head).toFixed(0)} mm off the head, bodies ${(1000 * r.worst.apart).toFixed(0)} mm apart`;
  });
  test(`pace of a person, no darts, ${name}`, () => {
    const m = V.auditMotionEnvelope(s.barber, (f) => { s.pose(f / 60); }, 0, end);
    assert.ok(m.ok, m.violations.slice(0, 4).map((v) => `${v.code} ${v.side ?? ''} ${v.frame} ${v.measured.toFixed(1)}`).join('\n'));
    const d = V.auditDarts(V.recordTalk({ Barber: s.barber }, (f) => s.pose(f / 60), 0, end));
    assert.ok(d.ok, d.violations.map((v) => v.message).join('\n'));
    return `${d.checked.limbs} limbs in ${d.checked.frames} frames`;
  });
}
test('the same in any order of the frames', () => {
  const seen = (t) => { demo.pose(t); return [demo.scissors, demo.comb].flatMap((o) => [...o.position.toArray(), ...o.quaternion.toArray()]).concat(demo.barber.state.hands.flatMap((h) => h.grasp.toArray())); };
  const times = [0.4, 1.9, 3.3, 5.2, 8.8, 12.6];
  const first = times.map(seen);
  for (const i of [4, 0, 5, 2, 1, 3]) assert.deepEqual(seen(times[i]), first[i]);
  return `${times.length} jumps`;
});
test('trying poses does not drape the cloth each time, and leaves it draped', () => {
  const figure = C.createFigure(K, new T.Group(), { name: 'Dressed', height: 1.7, upperBody: 'articulated', hands: 'articulated', garments: 'continuous', coat: 'shirt' });
  const cloth = figure.garments.parts[0].geometry.attributes.position;
  const pose = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  figure.applyPose(pose);
  const before = Float32Array.from(cloth.array);
  pose.spine.pitch += 0.4;
  figure.garments.rest(() => { figure.applyPose(pose); assert.deepEqual(Array.from(cloth.array), Array.from(before)); });
  assert.ok(cloth.array.some((v, i) => Math.abs(v - before[i]) > 0.005), 'the cloth was not draped at the end');
  return `${cloth.count} points`;
});

console.log('\nPlanted faults');
const { plan, scissors, comb, barber, client, sitting } = demo;
const k = plan.strokes[1];
const cut = { from: k.t, to: k.t + k.up };
const after = (change) => (t) => { plan.apply(t, { client: sitting }); change(t); };
const bent = (change) => after((t) => { const p = plan.pose(t); change(p); barber.applyPose(p); });
const FAULTS = {
  FINGER_OUT_OF_RING: { ...cut, observe: after(() => { scissors.position.y += 0.012; }) },
  COMB_NOT_HELD: { ...cut, observe: after(() => { comb.position.y += 0.010; }) },
  COMB_OFF_HAIR: { ...cut, observe: after(() => { comb.position.z -= 0.02; }) },
  BLADES_OFF_COMB: { ...cut, observe: after(() => { scissors.position.z -= 0.03; }) },
  BLADE_IN_HEAD: { ...cut, observe: after(() => { scissors.position.z += 0.03; }) },
  HAND_IN_HEAD: { ...cut, observe: bent((p) => { const h = client.head.getWorldPosition(new T.Vector3()); p.hands[1].pos = p.hands[1].pos.map((v, i) => v + 0.4 * (h.getComponent(i) - v)); }) },
  WRIST_STRAIN: { ...cut, observe: bent((p) => { p.hands[1].quat = new T.Quaternion(...p.hands[1].quat).multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), 1.8)).toArray(); }) },
  NO_SNIP: { from: k.snips[0] - k.beat, to: k.snips[0] + k.beat, observe: after(() => { scissors.userData.api.open(0.2); }) },
  BODIES_MEET: { ...cut, observe: bent((p) => { const c = client.hips.getWorldPosition(new T.Vector3()); p.root.x += 0.5 * (c.x - p.root.x); p.root.z += 0.5 * (c.z - p.root.z); }) },
  NOTHING_CHECKED: { from: 0, to: 0.4 },
};
for (const [code, options] of Object.entries(FAULTS)) test(code, () => {
  const r = C.auditHaircut(plan, options);
  assert.ok(codes(r).includes(code), `found ${codes(r).join(', ') || 'nothing'}`);
  return r.violations.find((v) => v.code === code).message;
});
test('a haircut that cannot look right says so', () => {
  const s = createDemo({ width: 640, height: 360, garments: 'panels', heights: [1.60, 1.88], hair: 'short', phi: 100, seat: 0.75, count: 3 });
  assert.ok(s.plan.warnings.length > 0, 'no warning');
  assert.equal(C.auditHaircut(s.plan).ok, false);
  assert.throws(() => C.planHaircut({ barber: { figure: barber }, client: { figure: client, base: sitting }, scissors: comb, comb }), RangeError);
  assert.throws(() => C.planHaircut({ barber: { figure: barber }, client: { figure: client, base: sitting }, scissors, comb: scissors }), RangeError);
  return s.plan.warnings[0];
});

console.log('\nFigure options and resting cloth');
test('planHaircut refuses mitten barber, allows mitten client, and warns without upperBody articulated', () => {
  const makePair = (barberOpts, clientOpts) => {
    const g = new T.Group();
    const stool = L.createLectureStool(K, g, { name: 'Stool', seatY: 0.56 });
    const b = C.createFigure(K, g, { name: 'Ada', height: 1.76, garments: 'continuous', ...barberOpts });
    const c = C.createFigure(K, g, { name: 'Ben', height: 1.70, hair: 'short', garments: 'continuous', ...clientOpts });
    g.updateMatrixWorld(true);
    return {
      barber: { figure: b },
      client: { figure: c, base: C.poseSitStand(c, { seat: C.seatSpecOf(c, stool), u: 0 }) },
      scissors: L.createHairScissors(K, g),
      comb: L.createComb(K, g),
      count: 2,
    };
  };
  assert.throws(
    () => C.planHaircut(makePair({}, {})),
    (err) => err instanceof RangeError && err.message.includes('"Ada"') && err.message.includes("hands: 'articulated'") && err.message.includes("upperBody: 'articulated'"),
  );
  // Barber with articulated hands only (no upperBody) and client with default mitten hands: plans and warns about upperBody.
  const warned = C.planHaircut(makePair({ hands: 'articulated' }, {}));
  assert.ok(Object.isFrozen(warned.warnings));
  assert.ok(warned.warnings.some((w) => w.includes('Ada') && w.includes("upperBody: 'articulated'")), JSON.stringify(warned.warnings));
  // With upperBody articulated (and mitten client): no upperBody warning.
  const cleanPlan = C.planHaircut(makePair({ hands: 'articulated', upperBody: 'articulated', armPosture: 'relaxed' }, {}));
  assert.ok(!cleanPlan.warnings.some((w) => w.includes("upperBody: 'articulated'")), JSON.stringify(cleanPlan.warnings));
  return 'mitten barber refused, mitten client allowed, upperBody warning checked';
});
test('auditHaircut gives byte-identical report with resting cloth and leaves both figures freshly draped', () => {
  const s = createDemo({ width: 640, height: 360, garments: 'continuous', count: 3 });
  const figs = [s.barber, s.client];
  const snap = (f) => f.garments.parts.map((part) => Float32Array.from(part.geometry.attributes.position.array));
  const partVersions = () => figs.map((f) => f.garments.parts.map((part) => part.geometry.attributes.position.version));
  const restCalls = figs.map(() => 0);
  const origRest = figs.map((f) => f.garments.rest);
  figs.forEach((f, i) => { f.garments.rest = (w) => { restCalls[i]++; return origRest[i](w); }; });

  const vBefore = partVersions();
  let rested;
  try { rested = C.auditHaircut(s.plan, { to: 4 }); } finally { figs.forEach((f, i) => { f.garments.rest = origRest[i]; }); }
  const vAfter = partVersions();
  const maxDeltas = vAfter.map((vers, i) => Math.max(...vers.map((v, p) => v - vBefore[i][p])));
  assert.deepEqual(restCalls, [1, 1], 'barber and client both rest cloth during auditHaircut');
  assert.ok(maxDeltas[0] === 1 && maxDeltas[1] <= 1, `expected at most 1 drape per figure (barber=1), got ${JSON.stringify(maxDeltas)}`);
  const clothAfterAudit = figs.map(snap);
  s.plan.apply(Math.floor(4 * 60) / 60);
  assert.deepEqual(clothAfterAudit, figs.map(snap), 'cloth after auditHaircut equals posing last frame anew');

  figs.forEach((f) => { f.garments.rest = (w) => w(); });
  let draped;
  try { draped = C.auditHaircut(s.plan, { to: 4 }); } finally { figs.forEach((f, i) => { f.garments.rest = origRest[i]; }); }
  assert.equal(JSON.stringify(rested), JSON.stringify(draped), 'report differs when cloth rests');
  assert.ok(rested.ok);
  return `${rested.checked.frames} frames, JSON byte-identical, cloth bit-identical`;
});

console.log(`\nHAIRCUT TEST SUITE ${failed ? 'FAILED' : 'PASSED'} (${passed}/${passed + failed} tests passed)`);
process.exit(failed ? 1 : 0);
