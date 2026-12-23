#!/usr/bin/env node
/**
 * NEngine Daily Life Verification Suite
 *
 * `src/characters/daily_life.js` and `src/validation/life_audit.js`: every small action alone on three figures
 * (seated 1.70 m, standing 1.80 m, standing 1.56 m with a broad build), plans with 1, 3 and 6 people with and
 * without a loop, and the demo over its whole loop. Every rule of the audit gets a planted fault.
 *
 * Run: node tests/test_daily_life.mjs
 */

import assert from 'node:assert/strict';
import { core, characters as C, validation as V } from '../src/index.js';

const T = core.THREE;
const FPS = 60;
let passed = 0;
let failed = 0;
function test(name, run) {
  try {
    const note = run();
    passed++;
    console.log(`  [PASS] ${name}${note ? `: ${note}` : ''}`);
  } catch (error) {
    failed++;
    console.error(`  [FAIL] ${name}\n         ${error.message.split('\n').slice(0, 8).join('\n         ')}`);
  }
}

const K = core.createAtelier();
const stage = new T.Group();
const full = { upperBody: 'articulated', hands: 'articulated', armPosture: 'relaxed' };
const figures = {
  Sitter: C.createFigure(K, stage, { ...full, name: 'Sitter', coat: 'jacket', height: 1.70 }),
  Tall: C.createFigure(K, stage, { ...full, name: 'Tall', coat: 'shirt', height: 1.80 }),
  Broad: C.createFigure(K, stage, { ...full, name: 'Broad', coat: 'waistcoat', height: 1.56, build: 1.12 }),
};
const bases = {
  Sitter: figures.Sitter.restPose({ x: 0, y: 0, z: 0, yaw: 0.3 }, { posture: 'seated', seatHeight: 0.45 }),
  Tall: figures.Tall.restPose({ x: 1.6, y: 0, z: 0, yaw: -0.4 }),
  Broad: figures.Broad.restPose({ x: 3.2, y: 0, z: 0.4, yaw: -1.2 }),
};
const idle = (who, t, loop = null) => (who === 'Sitter' ? C.poseSeatedIdle : C.poseStandingIdle)(figures[who], bases[who], t, { loopPeriod: loop });
const noWords = C.timeSyllables({}, {});
const codes = (r) => r.violations.map((v) => `${v.code} ${v.message}`).join('\n');

console.log('Small actions');

for (const [name, action] of Object.entries(C.SMALL_ACTIONS)) test(`${name} is clean on every figure and with either hand`, () => {
  let runs = 0;
  let frames = 0;
  for (const who of Object.keys(figures)) {
    if (action.posture !== 'any' && action.posture !== (who === 'Sitter' ? 'seated' : 'standing')) continue;
    for (let seed = 0; seed < 2; seed++) {
      const parts = action.make({ t: 1, side: seed % 2, r: (k) => core.hash01(seed, k) });
      const talk = C.createTalk({ words: noWords, score: { actions: [{ who, from: 1, until: 1 + action.takes, ...parts }] } });
      const over = talk.acts[0].until - 1 - action.takes;
      assert.ok(over < 0.9, `runs ${over.toFixed(2)} s longer than it says`);
      const end = Math.ceil((action.takes + 2.5) * FPS);
      const pose = (f) => { figures[who].applyPose(talk.layer(idle(who, f / FPS), figures[who], who, f / FPS)); };
      const rec = V.recordTalk({ [who]: figures[who] }, pose, 0, end);
      const r = V.auditTalk(rec, talk);
      assert.ok(r.ok, `${who}, ${seed}: ${codes(r)}`);
      const m = V.auditMotionEnvelope(figures[who], pose, 0, end);
      assert.ok(m.ok, `${who}, ${seed}: ${JSON.stringify(m.violations.slice(0, 2).map((v) => [v.code, v.frame, v.measured]))}`);
      // It has to be more than breathing.
      const plain = V.recordTalk({ [who]: figures[who] }, (f) => { figures[who].applyPose(idle(who, f / 10)); }, 0, Math.floor(end / 6));
      const way = Math.max(...plain.rows[who].map((p, k) => { const q = rec.rows[who][6 * k]; return Math.max(...q.palms.map((x, i) => Math.hypot(...x.map((v, c) => v - p.palms[i][c]))), Math.hypot(...q.face.map((v, c) => v - p.face[c]))); }));
      assert.ok(way > 0.02, `${who} moves only ${(1000 * way).toFixed(0)} mm`);
      runs++;
      frames += end + 1;
    }
  }
  assert.ok(runs >= 2);
  return `${runs} runs, ${frames} frames`;
});

test('A hand that smooths the front lies on the cloth of five different bodies', () => {
  const ray = new T.Raycaster();
  let count = 0;
  let near = Infinity;
  let far = -Infinity;
  let control = Infinity;
  for (const [coat, height, build] of [['waistcoat', 1.84, 1], ['shirt', 1.8, 1], ['jacket', 1.7, 1], ['waistcoat', 1.56, 1.12], ['overcoat', 1.7, 0.92]]) {
    const f = C.createFigure(K, stage, { ...full, name: `${coat}${height}`, height, build, coat, garments: 'continuous' });
    const base = f.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    const parts = C.SMALL_ACTIONS.smooth_front.make({ t: 1, side: 0, r: () => 0.5 });
    const talk = C.createTalk({ words: noWords, score: { actions: [{ who: 'P', from: 1, until: 5.6, ...parts }] } });
    for (let t = 2.1; t <= 3.1; t += 0.1) for (const deeper of [0, 0.05]) {
      f.applyPose(talk.pose(f, base, 'P', t));
      f.root.updateMatrixWorld(true);
      const palm = f.state.hands[0].grasp.clone();
      const ahead = new T.Vector3(0, 0, 1).transformDirection(f.thoracic.matrixWorld).setY(0).normalize();
      ray.set(palm.addScaledVector(ahead, 0.4 - deeper), ahead.negate());
      const hit = ray.intersectObject(f.garments.parts[0], false)[0];
      assert.ok(hit, 'the hand is beside the body');
      const gap = hit.distance - 0.4;
      if (deeper) { control = Math.min(control, gap); continue; }
      near = Math.min(near, gap);
      far = Math.max(far, gap);
      count++;
    }
  }
  assert.ok(near > 0 && far < 0.035, `${(100 * near).toFixed(1)} to ${(100 * far).toFixed(1)} cm`);
  assert.ok(control < -0.02, 'the control, 5 cm deeper, has to go through the cloth');
  return `${count} places, middle of the palm ${(100 * near).toFixed(1)} to ${(100 * far).toFixed(1)} cm before the cloth`;
});

console.log('Plans');

const crowd = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`P${i}`, { seed: 100 + 7 * i, posture: i % 3 === 0 ? 'seated' : 'standing', hands: i % 4 === 3 ? [false, true] : [true, true], busy: i === 1 ? [[5, 9, 'sweeps']] : [] }]));
const PLANS = [[1, 20], [3, 30], [6, 59], [3, Infinity]];

test('Nobody repeats, collides or moves in step, whatever the number of people', () => {
  let actions = 0;
  for (const [n, loop] of PLANS) {
    const life = C.planLife({ people: crowd(n), loop, until: Number.isFinite(loop) ? loop : 40 });
    const end = life.until;
    for (const [who, spans] of Object.entries(life.spans)) {
      const own = spans.filter((s) => s.kind === 'action');
      assert.ok(own.length >= Math.floor(end / 14), `${who} does only ${own.length} things in ${end} s`);
      const all = spans.filter((s) => s.kind !== 'rest').sort((a, b) => a.from - b.from);
      all.forEach((s, i) => { const next = all[i + 1]; if (next) assert.ok(next.from >= s.until - 1e-9, `${who}: ${s.name} and ${next.name} overlap`); });
      if (Number.isFinite(loop) && all.length > 1) assert.ok(all[0].from + loop >= all.at(-1).until - 1e-9, `${who}: overlap at the join`);
      else assert.ok(all.at(-1).until <= end + 1e-9);
      actions += own.length;
    }
    const still = { start: 0, end: 200, fps: FPS, rows: {} };
    const r = V.auditLife(still, life);
    assert.deepEqual(r.violations.filter((v) => v.code !== 'NOTHING_CHECKED').map((v) => v.message), []);
  }
  return `${actions} actions in ${PLANS.length} plans`;
});

test('A busy hand and a busy time are respected', () => {
  const life = C.planLife({ people: crowd(6), loop: 59 });
  const left = life.actions.filter((a) => a.who === 'P3' && a.hands);
  assert.ok(left.length > 0 && left.every((a) => a.hands[1] && !a.hands[0]));
  assert.ok(life.actions.filter((a) => a.who === 'P1').every((a) => a.until <= 5 || a.from >= 9));
});

test('An action may run across the join of the loop, and does', () => {
  let across = 0;
  for (let seed = 0; seed < 30; seed++) across += C.planLife({ people: { A: { seed } }, loop: 24 }).actions.filter((a) => a.until > 24).length;
  assert.ok(across >= 5);
  return `${across} of 30 plans`;
});

test('Pauses follow no clock', () => {
  const pauses = [];
  for (let seed = 0; seed < 12; seed++) {
    const own = C.planLife({ people: { A: { seed } }, loop: 60 }).spans.A.filter((s) => s.kind === 'rest');
    pauses.push(...own.map((s) => s.until - s.from));
  }
  const mean = pauses.reduce((a, b) => a + b, 0) / pauses.length;
  const cv = Math.sqrt(pauses.reduce((a, b) => a + (b - mean) ** 2, 0) / pauses.length) / mean;
  assert.ok(cv > 0.4, `${cv}`);
  return `${pauses.length} pauses, ${mean.toFixed(1)} s on average, differing by ${(100 * cv).toFixed(0)} percent`;
});

test('A long rest is allowed', () => {
  const life = C.planLife({ people: { A: { rest: [12, 20] } }, loop: 50 });
  assert.ok(life.spans.A.some((s) => s.kind === 'rest' && s.until - s.from > 11));
});

test('Impossible wishes are refused', () => {
  assert.throws(() => C.planLife({ people: { A: {} } }), /loop or an end/);
  assert.throws(() => C.planLife({ people: { A: { does: ['fly'] } }, loop: 9 }), /unknown action/);
  assert.throws(() => C.planLife({ people: { A: { does: ['tap_knee'] } }, loop: 9 }), /does not fit/);
  assert.throws(() => C.planLife({ people: { A: { hands: [false, false], does: ['touch_chin'] } }, loop: 9 }), /does not fit/);
  assert.throws(() => C.planLife({ people: { A: { rest: [5, 2] } }, loop: 9 }), /rest as/);
});

test('The table shows who does what and where nothing is planned', () => {
  const life = { loop: 12, until: 12, spans: { A: [{ kind: 'action', name: 'look_about', from: 10.5, until: 13 }, { kind: 'talk', name: 'hello', from: 4.2, until: 5.5 }, { kind: 'rest', name: 'rest', from: 1, until: 4.2 }], B: [{ kind: 'listen', name: 'hello', from: 4.4, until: 5.6 }] } };
  const t = C.lifeTable(life, { every: 4 });
  assert.deepEqual(t.rows.A, ['look about', 'says hello', 'look about']);
  assert.deepEqual(t.empty, [{ who: 'B', from: 0, until: 4 }, { who: 'B', from: 8, until: 12 }]);
  assert.match(t.text, /\| 4 s \| says hello \| hears hello \|/);
  return `${t.empty.length} empty stretches found`;
});

test('People may have actions of their own', () => {
  const wave = { takes: 2, hands: 1, posture: 'any', listening: false, make: ({ t, side }) => ({ hands: { [side]: [{ start: t, take: 0.8, to: [0.1, 0, 0.3] }, { to: 'home', start: t + 1, take: 0.9 }] } }) };
  const life = C.planLife({ people: { A: { own: { wave }, does: ['wave', 'look_about'] } }, loop: 30 });
  assert.ok(life.actions.filter((a) => a.label.includes('wave')).length >= 2);
});

test('Two actions that are hardly seen never follow each other', () => {
  let pairs = 0;
  for (let seed = 0; seed < 40; seed++) {
    const own = C.planLife({ people: { A: { seed, posture: 'seated' } }, until: 60 }).spans.A.filter((s) => s.kind === 'action');
    own.slice(1).forEach((s, i) => { pairs++; assert.ok(!(C.SMALL_ACTIONS[s.name].quiet && C.SMALL_ACTIONS[own[i].name].quiet)); });
  }
  return `${pairs} pairs`;
});

console.log('Audit');

const { createScene, planScene, LIFE_DEMO } = await import('../showcase/daily_life_scene.js');
const demo = createScene();
const [WIDTH, HEIGHT] = [1280, 720];
const camera = core.createStageCamera();
core.applyCamSpec(camera, LIFE_DEMO.view, WIDTH / HEIGHT);
const project = core.createProjector(camera, WIDTH, HEIGHT);
const clean = V.recordTalk(demo.figures, (f) => { demo.pose(f / FPS); }, 0, demo.totalFrames - 1);
const spoilt = (who, edit) => { const rows = structuredClone(clean.rows[who]); edit(rows); return { ...clean, rows: { ...clean.rows, [who]: rows } }; };
const audit = (rec, life = demo.life) => V.auditLife(rec, life, { project, height: HEIGHT });

test('The demo is alive over its whole loop, and its talk stays clean', () => {
  const r = audit(clean);
  assert.ok(r.ok, codes(r));
  assert.deepEqual(r.warnings.map((w) => w.message), []);
  assert.ok(r.checked.seconds > 250);
  const t = V.auditTalk(clean, demo.talk);
  assert.ok(t.ok, codes(t));
  assert.ok(demo.life.actions.some((a) => a.until > demo.life.loop), 'one action has to cross the join');
  return `${r.checked.people} people, ${r.checked.actions} actions, ${r.checked.windows} windows, ${r.checked.seconds} seconds in the picture, ${r.checked.joins} joins, ${r.checked.frames} frames; ${t.checked.hands} hands`;
});

const change = (who, edit) => ({ ...demo.life, spans: { ...demo.life.spans, [who]: edit(demo.life.spans[who].map((s) => ({ ...s }))) } });
const first = (spans, kind, n = 0) => spans.filter((s) => s.kind === kind)[n];
const FAULTS = [
  ['a person who freezes for three seconds', 'DEAD_SPELL', () => audit(spoilt('Tall', (rows) => { for (let k = 300; k < 480; k++) rows[k] = rows[300]; }))],
  ['a face that jumps at the join', 'JOIN_JUMPS', () => audit(spoilt('Small', (rows) => rows.forEach((r, k) => { r.face[0] += (0.02 * k) / rows.length; })))],
  ['the same action twice in a row', 'SAME_AGAIN', () => audit(clean, change('Tall', (s) => { first(s, 'action', 1).name = first(s, 'action', 0).name; return s; }))],
  ['a big action while speaking', 'TALK_DISTURBED', () => audit(clean, change('Tall', (s) => { const a = first(s, 'action'); const t = first(s, 'talk'); a.from = t.from + 0.5; a.until = a.from + 2; return s; }))],
  ['two people who begin together', 'IN_STEP', () => audit(clean, change('Tall', (s) => { const o = first(demo.life.spans.Small, 'action'); const a = first(s, 'action'); a.from = o.from + 0.1; a.until = a.from + 1; return s; }))],
  ['a person with nothing to do', 'NO_LIFE', () => audit(clean, change('Seated', (s) => s.filter((q) => q.kind === 'listen')))],
  ['a recording without the people', 'NOTHING_CHECKED', () => audit({ ...clean, rows: {} })],
];
const found = new Set();
for (const [what, code, run] of FAULTS) test(`${code} finds ${what}`, () => {
  const r = run();
  assert.ok(r.violations.some((v) => v.code === code), `found ${r.violations.map((v) => v.code).join(' ') || 'nothing'}`);
  found.add(code);
});
test('LOOKS_STILL finds a person who only breathes and shifts, although the plan is full', () => {
  // The sitting one gets nothing but the two quiet actions; before and after the talk the picture does not change.
  const plan = planScene(demo.figures, demo.bases);
  const quiet = C.planLife({ loop: demo.life.loop, words: plan.talk.words, lines: [], people: { Seated: { posture: 'seated', seed: 4, rest: [0.3, 1], own: { settle: C.SMALL_ACTIONS.shift_weight }, does: ['shift_weight', 'breathe_out', 'settle'] } } });
  const talk = C.createTalk({ words: noWords, loop: quiet.loop, score: { actions: quiet.actions } });
  const rec = V.recordTalk({ Seated: demo.figures.Seated }, (f) => { demo.figures.Seated.applyPose(talk.layer(C.poseSeatedIdle(demo.figures.Seated, demo.bases.Seated, f / FPS, { loopPeriod: quiet.loop, seed: 'Seated' }), demo.figures.Seated, 'Seated', f / FPS)); }, 0, demo.totalFrames - 1);
  const r = V.auditLife(rec, quiet, { project, height: HEIGHT });
  assert.ok(r.warnings.some((w) => w.code === 'LOOKS_STILL'), 'found nothing');
  assert.ok(C.lifeTable(quiet, { every: 4 }).empty.length === 0, 'the plan alone has to look full');
  const table = C.lifeTable(quiet, { every: 4, quiet: r.quiet });
  assert.ok(table.empty.length >= 3 && /not seen/.test(table.text));
  return `${r.quiet.map((q) => `${q.from.toFixed(0)} to ${q.until.toFixed(0)} s`).join(', ')}; ${table.empty.length} of ${table.starts.length} rows marked`;
});

test('LOOKS_STILL defaults height from project, rejects missing height, and holds across close, room, wide and perspective shots', () => {
  // Missing height on a custom projector without .height must throw RangeError
  assert.throws(() => V.auditLife(clean, demo.life, { project: (p) => [p[0], p[1], 0] }), RangeError);
  // Missing height argument defaults to project.height
  const frozen = spoilt('Tall', (rows) => {
    const f0 = rows[0];
    for (let k = 0; k < rows.length; k++) { rows[k].face = [...f0.face]; rows[k].palms = f0.palms.map((p) => [...p]); rows[k].ankles = f0.ankles.map((p) => [...p]); }
  });
  const defaultH = V.auditLife(frozen, demo.life, { project });
  assert.ok(defaultH.warnings.some((w) => w.code === 'LOOKS_STILL'), 'project without explicit height should default to project.height');

  // Idle-only recording: people who only breathe and shift
  const idleRec = V.recordTalk(demo.figures, (f) => {
    for (const [w, g] of Object.entries(demo.figures)) {
      g.applyPose((w === 'Seated' ? C.poseSeatedIdle : C.poseStandingIdle)(g, demo.bases[w], f / FPS, { loopPeriod: demo.life.loop, seed: w }));
    }
  }, 0, demo.totalFrames - 1);

  // Close (1.14), room (3), wide (9.36) parallel shots + perspective shot
  const shots = [
    ['close', () => { const c = core.createStageCamera(); core.applyCamSpec(c, { ...LIFE_DEMO.view, halfHeight: 1.14, distance: 24 }, 1280 / 720); return core.createProjector(c, 1280, 720); }],
    ['room', () => { const c = core.createStageCamera(); core.applyCamSpec(c, { ...LIFE_DEMO.view, halfHeight: 3, distance: 24 }, 1920 / 1080); return core.createProjector(c, 1920, 1080); }],
    ['wide', () => { const c = core.createStageCamera(); core.applyCamSpec(c, { ...LIFE_DEMO.view, halfHeight: 9.36, distance: 24 }, 2160 / 2880); return core.createProjector(c, 2160, 2880); }],
    ['perspective', () => { const c = new T.PerspectiveCamera(40, 16 / 9, 0.1, 60); c.position.set(3.5, 2.8, 9.5); c.lookAt(0.4, 1.0, -0.5); return core.createProjector(c, 1920, 1080); }],
  ];
  const summary = [];
  for (const [label, makeProj] of shots) {
    const p = makeProj();
    const live = V.auditLife(clean, demo.life, { project: p });
    assert.ok(live.ok && live.quiet.length === 0, `${label} living demo had false quiet spans: ${JSON.stringify(live.quiet)}`);
    const idle = V.auditLife(idleRec, demo.life, { project: p });
    assert.ok(idle.quiet.length >= 2 && idle.warnings.some((w) => w.code === 'LOOKS_STILL'), `${label} idle-only people missed: ${JSON.stringify(idle.quiet)}`);
    // Prove through proveAudit with a planted frozen-person fault (using violation/warning check)
    const proof = V.proveAudit(
      () => ({ ...live, ok: live.ok && live.warnings.length === 0, violations: [...live.violations, ...live.warnings] }),
      [{ name: `idle-only people (${label})`, code: 'LOOKS_STILL', run: () => ({ ...idle, ok: idle.ok && idle.warnings.length === 0, violations: [...idle.violations, ...idle.warnings] }) }],
      { name: 'auditLife' },
    );
    assert.ok(proof.ok, `${label} proveAudit: ${JSON.stringify(proof.violations)}`);
    summary.push(`${label}:0/${idle.quiet.length}`);
  }

  // A project without perMetre uses the old seenShare rule with the floor
  const bare = (pt) => project(pt);
  const bareWide = V.auditLife(clean, demo.life, { project: bare, height: 720 });
  assert.ok(bareWide.ok && bareWide.quiet.length === 0);
  const bareIdle = V.auditLife(idleRec, demo.life, { project: bare, height: 720 });
  assert.ok(bareIdle.warnings.some((w) => w.code === 'LOOKS_STILL'));

  assert.equal(V.LIFE_LIMITS.seenShare.value, 0.02);
  assert.ok(V.LIFE_LIMITS.seenWay?.value > 0);
  return summary.join(', ');
});

test('Every rule of the audit was proven', () => {
  const all = [...new Set([...V.auditLife.toString().matchAll(/add\('([A-Z_]+)'/g)].map((m) => m[1]))];
  assert.deepEqual(all.filter((c) => !found.has(c)), []);
  for (const [name, row] of Object.entries(V.LIFE_LIMITS)) assert.ok(/^[VE]:/.test(row.from), name);
  return `${all.length} rules`;
});

console.log(`\nDAILY LIFE TEST SUITE ${failed ? 'FAILED' : 'PASSED'} (${passed}/${passed + failed} tests passed)`);
process.exit(failed ? 1 : 0);
