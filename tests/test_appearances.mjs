#!/usr/bin/env node
/**
 * NEngine Entrances & Exits Verification Suite
 *
 * `src/validation/appearance_audit.js` on a small stage with a wall, seen by a still orthographic, a still
 * perspective and a moving camera, and on the demo with four people over its whole loop. Every rule gets a planted
 * fault in the open and the same change behind the wall, which has to pass.
 *
 * Run: node tests/test_appearances.mjs
 */

import assert from 'node:assert/strict';
import { core, validation as V } from '../src/index.js';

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

const [WIDTH, HEIGHT, FRAMES] = [960, 540, 120];
const still = (() => { const c = core.createStageCamera(); core.applyCamSpec(c, { azimuth: 20, elevation: 15, target: [0, 1, 0], halfHeight: 2, distance: 10 }, WIDTH / HEIGHT); return c; })();
const near = new T.PerspectiveCamera(36, WIDTH / HEIGHT, 0.1, 40);
const CAMERAS = {
  'still orthographic camera': [still, () => {}],
  'perspective camera': [near, () => { near.position.set(0.4, 1.7, 7); near.lookAt(0, 1, 0); }],
  'moving camera': [near, (f) => { near.position.set(0.5 * Math.sin((2 * Math.PI * f) / FRAMES), 1.7, 7); near.lookAt(0, 1, 0); }],
};

/** A walker of two parts goes from the open (x = -1.4) behind a wall (x = 1.2, frames 50 to 70) and back. */
function stageOf(aim, change = () => {}) {
  const root = new T.Group();
  const wall = new T.Mesh(new T.BoxGeometry(1.6, 2.6, 0.2), new T.MeshStandardMaterial());
  wall.position.set(1.3, 1.3, 0.9);
  const walker = new T.Group();
  const cloth = new T.MeshStandardMaterial({ color: '#336699' });
  const body = new T.Mesh(new T.CylinderGeometry(0.22, 0.25, 1.4, 14, 6), cloth);
  body.position.y = 0.7;
  const head = new T.Mesh(new T.SphereGeometry(0.14, 12, 10), new T.MeshStandardMaterial({ color: '#cc9977' }));
  head.position.y = 1.55;
  walker.add(body, head);
  const ground = new T.Mesh(new T.BoxGeometry(12, 0.1, 6), new T.MeshStandardMaterial());
  ground.position.y = -0.05;
  root.add(ground, wall, walker);
  const evalFrame = (f) => {
    aim(f);
    const go = 0.5 - 0.5 * Math.cos((2 * Math.PI * f) / FRAMES);
    walker.visible = true;
    walker.scale.setScalar(1);
    walker.position.set(-1.4 + 2.7 * go, 0, -0.1);
    cloth.color.set('#336699');
    cloth.transparent = false;
    cloth.opacity = 1;
    head.material.transparent = false;
    head.material.opacity = 1;
    change({ f, walker, cloth, body, head, wall });
  };
  return { root, evalFrame, watch: { walker }, frames: FRAMES, width: WIDTH, height: HEIGHT };
}

console.log('Three cameras');
for (const [name, [camera, aim]] of Object.entries(CAMERAS)) {
  test(`${name}: a walk behind a wall and back is clean`, () => {
    const r = V.auditAppearances({ ...stageOf(aim), camera });
    assert.ok(r.ok, r.violations.map((v) => v.message).join('\n'));
    assert.equal(r.checked.steps, FRAMES);
    assert.ok(r.checked.inPicture > 100);
    return `${r.checked.steps} steps, ${r.checked.inPicture} frames in the picture`;
  });
  test(`${name}: the hidden stretch is found`, () => {
    const spans = V.findHidden({ ...stageOf(aim), camera }, 'walker', { every: 2 });
    assert.equal(spans.length, 1);
    // The slanted view of the first camera sees less of what is behind the wall.
    assert.ok(spans[0][0] >= 32 && spans[0][0] <= 56 && spans[0][1] >= 64 && spans[0][1] <= 88, JSON.stringify(spans));
    return `frames ${spans[0].join(' to ')}`;
  });
}

console.log('Planted faults');
// Each change once at frame 20, in the open, and once at frame 60, behind the wall.
const after = (at) => (f) => f >= at && f < at + 45;
const FAULTS = [
  ['APPEARS_IN_VIEW', 'somebody who is switched on', (on) => ({ f, walker }) => { walker.visible = !on(f + 45); }],
  ['DISAPPEARS_IN_VIEW', 'somebody who is switched off', (on) => ({ f, walker }) => { walker.visible = !on(f); }],
  ['CHANGES_IN_VIEW', 'a coat of another colour', (on) => ({ f, cloth }) => { if (on(f)) cloth.color.set('#aa3322'); }],
  ['CHANGES_IN_VIEW', 'a head that is taken off', (on) => ({ f, head }) => { head.visible = !on(f); }],
  ['FADES_IN_VIEW', 'somebody who fades', (on) => ({ f, cloth, head }) => { if (!on(f)) return; for (const m of [cloth, head.material]) { m.transparent = true; m.opacity = 0.6; } }],
  ['RESIZES_IN_VIEW', 'somebody who grows', (on) => ({ f, walker }) => { if (on(f)) walker.scale.setScalar(1.05); }],
  ['JUMPS_IN_VIEW', 'somebody who jumps half a metre', (on, back) => ({ f, walker }) => { if (on(f)) walker.position.x += back ? 0.12 : 0.5; }],
];
const found = new Set();
for (const [code, what, fault] of FAULTS) test(`${code} finds ${what} and lets the same pass behind the wall`, () => {
  const seen = V.auditAppearances({ ...stageOf(() => {}, fault(after(20), false)), camera: still });
  assert.ok(seen.violations.some((v) => v.code === code), `found ${seen.violations.map((v) => v.code).join(' ') || 'nothing'}`);
  assert.ok(seen.checked.rays > 0);
  // Behind the wall: on at 56, off again at 64, both out of sight.
  const hidden = V.auditAppearances({ ...stageOf(() => {}, fault((f) => (code === 'APPEARS_IN_VIEW' ? f - 45 : f) >= 56 && (code === 'APPEARS_IN_VIEW' ? f - 45 : f) < 64, true)), camera: still });
  assert.ok(hidden.ok, hidden.violations.map((v) => v.message).join('\n'));
  assert.ok(hidden.checked.changes >= 1 || code === 'JUMPS_IN_VIEW');
  found.add(code);
  return `${seen.violations.length} reports in the open, ${hidden.checked.changes} changes out of sight`;
});

test('A change at the join of the loop is found', () => {
  const s = stageOf(() => {}, ({ f, walker }) => { walker.position.x += (0.4 * f) / FRAMES; });
  assert.ok(V.auditAppearances({ ...s, camera: still }).violations.some((v) => v.code === 'JUMPS_IN_VIEW' && v.frame === 0));
  assert.ok(V.auditAppearances({ ...s, camera: still, loop: false }).ok, 'without a loop there is no join');
});

test('A pane of glass and smoke hide nobody', () => {
  const s = stageOf(() => {}, ({ f, wall, walker }) => { wall.material.transparent = true; wall.material.opacity = 0.3; walker.visible = !(f >= 56 && f < 64); });
  assert.ok(!V.auditAppearances({ ...s, camera: still }).ok);
  const t = stageOf(() => {}, ({ f, wall, walker }) => { wall.name = 'Smoke'; walker.visible = !(f >= 56 && f < 64); });
  assert.ok(!V.auditAppearances({ ...t, camera: still, ignore: ['Smoke'] }).ok);
  assert.ok(V.auditAppearances({ ...t, camera: still }).ok);
});

test('Somebody outside the picture may change', () => {
  const s = stageOf(() => {}, ({ f, walker }) => { walker.position.x -= 9; walker.visible = !(f >= 20 && f < 40); });
  const r = V.auditAppearances({ ...s, watch: { ...s.watch, ground: s.root.children[0] }, camera: still });
  assert.ok(r.ok, r.violations.map((v) => v.message).join('\n'));
  assert.ok(r.checked.changes >= 2, `${r.checked.changes} changes`);
});

test('NOTHING_CHECKED: an audit that saw nobody fails', () => {
  const s = stageOf(() => {}, ({ walker }) => { walker.position.x -= 9; });
  assert.deepEqual(V.auditAppearances({ ...s, camera: still }).violations.map((v) => v.code), ['NOTHING_CHECKED']);
  assert.throws(() => V.auditAppearances({ ...s, watch: {}, camera: still }), /at least one object/);
  assert.throws(() => V.findHidden({ ...s, camera: still }, 'nobody'), /Unknown object/);
  found.add('NOTHING_CHECKED');
});

test('Every rule was proven', () => {
  const kinds = [...V.auditAppearances.toString().matchAll(/doubt\((?:[^']*\? )?'([A-Z]+)'(?: : '([A-Z]+)')?|kind: '([A-Z]+)'/g)].flatMap((m) => m.slice(1)).filter(Boolean);
  const codes = [...new Set(kinds)].map((k) => `${k}_IN_VIEW`);
  assert.ok(codes.length === 6, codes.join(' '));
  assert.deepEqual([...codes, 'NOTHING_CHECKED'].filter((c) => !found.has(c)), []);
  for (const [name, row] of Object.entries(V.APPEARANCE_LIMITS)) assert.match(row.from, /^[VE]:/, name);
  return `${codes.length + 1} rules`;
});

console.log('Demo');
{
  const { createScene, ENTRANCES_DEMO } = await import('../showcase/entrances_scene.js');
  const s = createScene();
  const camera = core.createStageCamera();
  core.applyCamSpec(camera, { ...ENTRANCES_DEMO.view, distance: 9 }, 16 / 9);
  const watch = Object.fromEntries([...s.people.flat(), s.watcher].map((f) => [f.name, f.root]));
  const options = { root: s.root, camera, frames: s.totalFrames, watch, width: 1280, height: 720 };
  test('Four people come and go with two walkers, unseen in every change', () => {
    const r = V.auditAppearances({ ...options, evalFrame: (f) => s.pose(f / s.fps) });
    assert.ok(r.ok, r.violations.map((v) => v.message).join('\n'));
    assert.ok(r.checked.changes >= 8);
    return `${r.checked.changes} changes, ${r.checked.steps} steps, ${r.checked.rays} rays`;
  });
  test('The same demo with a change one second too early fails', () => {
    // Only the stretch around the first change is read.
    const from = Math.round((s.walks[0].until - 2) * s.fps);
    const r = V.auditAppearances({ ...options, loop: false, frames: 180, evalFrame: (f) => {
      const t = (from + f) / s.fps;
      s.pose(t);
      if (t < s.walks[0].until - 1.4) return;
      s.people[0][0].root.visible = false;
      s.people[0][1].root.visible = true;
    } });
    assert.ok(r.violations.some((v) => v.code === 'DISAPPEARS_IN_VIEW'), `found ${r.violations.map((v) => v.code).join(' ') || 'nothing'}`);
    return r.violations[0].message;
  });
}

console.log(`\nENTRANCES TEST SUITE ${failed ? 'FAILED' : 'PASSED'} (${passed}/${passed + failed} tests passed)`);
process.exit(failed ? 1 : 0);
