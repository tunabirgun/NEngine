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
import { core, characters as C, library as L, validation as V } from '../src/index.js';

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
  const half = stageOf(() => {}, ({ f, wall, walker }) => { wall.material.transparent = true; wall.material.opacity = 0.5; walker.visible = !(f >= 56 && f < 64); });
  assert.ok(V.auditAppearances({ ...half, camera: still }).ok, 'opacity 0.5 must cover');
  const under = stageOf(() => {}, ({ f, wall, walker }) => { wall.material.transparent = true; wall.material.opacity = 0.49; walker.visible = !(f >= 56 && f < 64); });
  assert.ok(!V.auditAppearances({ ...under, camera: still }).ok, 'opacity 0.49 must not cover');
  const t = stageOf(() => {}, ({ f, wall, walker }) => { wall.name = 'Smoke'; walker.visible = !(f >= 56 && f < 64); });
  assert.ok(!V.auditAppearances({ ...t, camera: still, ignore: ['Smoke'] }).ok);
  assert.ok(V.auditAppearances({ ...t, camera: still }).ok);
});

test('Somebody outside the picture may change', () => {
  const s = stageOf(() => {}, ({ f, walker }) => { walker.position.x -= 9; walker.visible = !(f >= 20 && f < 40); });
  const r = V.auditAppearances({ ...s, watch: { ...s.watch, ground: s.root.children[0] }, mayBeAway: ['walker'], camera: still });
  assert.ok(r.ok, r.violations.map((v) => v.message).join('\n'));
  assert.ok(r.checked.changes >= 2, `${r.checked.changes} changes`);
});

test('NOTHING_CHECKED: an audit that saw nobody fails, including one empty watched object beside a good one', () => {
  const s = stageOf(() => {}, ({ walker }) => { walker.position.x -= 9; });
  assert.deepEqual(V.auditAppearances({ ...s, camera: still }).violations.map((v) => v.code), ['NOTHING_CHECKED']);
  assert.throws(() => V.auditAppearances({ ...s, watch: {}, camera: still }), /at least one object/);
  assert.throws(() => V.findHidden({ ...s, camera: still }, 'nobody'), /Unknown object/);
  const empty = new T.Group();
  s.root.add(empty);
  for (const [camName, [cam, aim]] of [['parallel', CAMERAS['still orthographic camera']], ['perspective', CAMERAS['perspective camera']]]) {
    const base = stageOf(aim);
    base.root.add(empty);
    const proof = V.proveAudit(
      () => V.auditAppearances({ ...base, frames: 20, loop: false, camera: cam }),
      [{ name: `empty watched object (${camName})`, code: 'NOTHING_CHECKED', run: () => V.auditAppearances({ ...base, frames: 20, loop: false, watch: { ...base.watch, empty }, camera: cam }) }],
      { name: 'auditAppearances' },
    );
    assert.ok(proof.ok, `${camName}: ${JSON.stringify(proof.violations)}`);
    const allowed = V.auditAppearances({ ...base, frames: 20, loop: false, watch: { ...base.watch, empty }, mayBeAway: ['empty'], camera: cam });
    assert.ok(allowed.ok, `${camName} mayBeAway: ${JSON.stringify(allowed.violations)}`);
  }
  found.add('NOTHING_CHECKED');
});

console.log('Camera sight & parts');
test('An undrawn single-sided wall hides nobody, while its drawn side does; material side stays unchanged', () => {
  for (const [camName, makeCam] of [
    ['parallel', () => { const c = core.createStageCamera(); core.applyCamSpec(c, { azimuth: 0, elevation: 0, target: [0, 0.8, 0], halfHeight: 2, distance: 12 }, 16 / 9); return c; }],
    ['perspective', () => { const c = new T.PerspectiveCamera(36, 16 / 9, 0.1, 40); c.position.set(0, 0.8, 8); c.lookAt(0, 0.8, 0); return c; }],
  ]) {
    const root = new T.Group();
    const walker = new T.Mesh(new T.BoxGeometry(0.4, 1.6, 0.4), new T.MeshStandardMaterial());
    walker.name = 'walker';
    walker.position.y = 0.8;
    const wall = new T.Mesh(new T.PlaneGeometry(3, 3), new T.MeshStandardMaterial({ side: T.FrontSide }));
    wall.name = 'thinWall';
    wall.position.set(0, 1, 1);
    root.add(walker, wall);
    const camera = makeCam();
    const run = (rotY) => {
      wall.rotation.y = rotY;
      const sideBefore = wall.material.side;
      const r = V.auditAppearances({ root, camera, evalFrame: (f) => { walker.visible = f < 5; }, frames: 10, watch: { walker }, width: 640, height: 360, loop: false });
      assert.equal(wall.material.side, sideBefore, `${camName}: material side was mutated`);
      return r;
    };
    const proof = V.proveAudit(
      () => run(0), // front faces camera -> drawn -> hides disappearance
      [{ name: `undrawn back face (${camName})`, code: 'DISAPPEARS_IN_VIEW', run: () => run(Math.PI) }],
      { name: 'auditAppearances' },
    );
    assert.ok(proof.ok, `${camName}: ${JSON.stringify(proof.violations)}`);
  }
});

test('A wall behind a parallel camera hides nobody', () => {
  const root = new T.Group();
  const walker = new T.Mesh(new T.BoxGeometry(0.4, 1.6, 0.4), new T.MeshStandardMaterial());
  walker.position.y = 0.8;
  const behind = new T.Mesh(new T.BoxGeometry(10, 6, 0.3), new T.MeshStandardMaterial());
  behind.name = 'behindCamera';
  behind.position.set(0, 1, 20);
  const front = new T.Mesh(new T.BoxGeometry(4, 4, 0.2), new T.MeshStandardMaterial());
  front.name = 'inFront';
  front.position.set(0, 1, 2);
  root.add(walker, behind, front);
  const spec = { azimuth: 0, elevation: 0, target: [0, 0.8, 0], halfHeight: 2, distance: 12, near: 0.1, far: 60 };
  const camera = core.createStageCamera(0.1, 60);
  core.applyCamSpec(camera, spec, 16 / 9);
  for (const cam of [camera, spec]) {
    front.visible = true;
    const proof = V.proveAudit(
      () => V.auditAppearances({ root, camera: cam, evalFrame: (f) => { walker.visible = f < 5; }, frames: 10, watch: { walker }, width: 640, height: 360, loop: false }),
      [{ name: 'wall behind parallel camera', code: 'DISAPPEARS_IN_VIEW', plant: () => { front.visible = false; return () => { front.visible = true; }; } }],
      { name: 'auditAppearances' },
    );
    assert.ok(proof.ok, JSON.stringify(proof.violations));
  }
});

test('PART_JUMPS_IN_VIEW finds jumping leaves in litter and a 15 cm jump in a wide shot, passes behind a wall and with parts: false', () => {
  const K = core.createAtelier();
  for (const [camName, makeCam] of [
    ['parallel', () => { const c = core.createStageCamera(); core.applyCamSpec(c, { azimuth: 30, elevation: 33, target: [0, 0, 0], halfHeight: 1.5, distance: 12 }, 16 / 9); return c; }],
    ['perspective', () => { const c = new T.PerspectiveCamera(36, 16 / 9, 0.1, 40); c.position.set(2.2, 2.4, 3.8); c.lookAt(0, 0, 0); return c; }],
  ]) {
    const root = new T.Group();
    const litter = L.createLitter(K, root, { name: 'YardLeaves', count: 60, area: [-0.5, -0.5, 0.5, 0.5] });
    const start = litter.userData.info.start;
    const cam = makeCam();
    let popSize = 0;
    const evalFrame = (f) => {
      for (let i = 0; i < 60; i++) {
        const [x, z, turn] = start[i];
        const pop = i < 15 && f >= 10 ? popSize : 0;
        litter.userData.api.place(i, x + pop, z, turn, 0);
      }
    };
    const proof = V.proveAudit(
      () => V.auditAppearances({ root, camera: cam, evalFrame, frames: 20, watch: { litter }, width: 1280, height: 720, loop: false }),
      [{ name: `15 of 60 leaves teleport (${camName})`, code: 'PART_JUMPS_IN_VIEW', plant: () => { popSize = 1.0; return () => { popSize = 0; }; } }],
      { name: 'auditAppearances' },
    );
    assert.ok(proof.ok, `${camName}: ${JSON.stringify(proof.violations)}`);
    popSize = 1.0;
    const hit = V.auditAppearances({ root, camera: cam, evalFrame, frames: 20, watch: { litter }, width: 1280, height: 720, loop: false });
    const v = hit.violations.find((q) => q.code === 'PART_JUMPS_IN_VIEW');
    assert.ok(v && /YardLeaves/.test(v.message), `${camName}: expected mesh name in ${JSON.stringify(v)}`);
    const off = V.auditAppearances({ root, camera: cam, evalFrame, frames: 20, watch: { litter }, width: 1280, height: 720, loop: false, parts: false });
    assert.ok(off.ok, `${camName} parts:false: ${JSON.stringify(off.violations)}`);
  }

  // 15 cm jump in a wide shot (~0.8% of height, between 0.5% partShare and 1.2% jumpShare) + behind a wall clean case
  for (const [camName, makeCam] of [
    ['parallel', () => { const c = core.createStageCamera(); core.applyCamSpec(c, { azimuth: 0, elevation: 25, target: [0, 0, 0], halfHeight: 9.36, distance: 24 }, 2160 / 2880); return c; }],
    ['perspective', () => { const c = new T.PerspectiveCamera(40, 2160 / 2880, 0.1, 80); c.position.set(0, 10, 24); c.lookAt(0, 0, 0); return c; }],
  ]) {
    const root = new T.Group();
    const leaf = new T.Mesh(new T.BoxGeometry(0.08, 0.01, 0.06), new T.MeshStandardMaterial());
    leaf.name = 'SingleLeaf';
    const wall = new T.Mesh(new T.BoxGeometry(4, 4, 0.2), new T.MeshStandardMaterial());
    wall.position.set(0, 1, 2);
    wall.visible = false;
    root.add(leaf, wall);
    const cam = makeCam();
    let jump = 0;
    const evalFrame = (f) => { leaf.position.set(f >= 10 ? jump : 0, 0.02, 0); };
    const proof = V.proveAudit(
      () => V.auditAppearances({ root, camera: cam, evalFrame, frames: 20, watch: { leaf }, width: 2160, height: 2880, loop: false }),
      [{ name: `15 cm jump in wide shot (${camName})`, code: 'PART_JUMPS_IN_VIEW', plant: () => { jump = 0.15; return () => { jump = 0; }; } }],
      { name: 'auditAppearances' },
    );
    assert.ok(proof.ok, `${camName}: ${JSON.stringify(proof.violations)}`);
    // Same 15 cm jump behind a wall passes cleanly
    jump = 0.15;
    wall.visible = true;
    const behindWall = V.auditAppearances({ root, camera: cam, evalFrame, frames: 20, watch: { leaf }, width: 2160, height: 2880, loop: false });
    assert.ok(behindWall.ok, `${camName} behind wall: ${JSON.stringify(behindWall.violations)}`);
  }
  found.add('PART_JUMPS_IN_VIEW');
});

test('A child mesh that shrinks to nothing or resizes is caught and named', () => {
  for (const [camName, makeCam] of [
    ['parallel', () => { const c = core.createStageCamera(); core.applyCamSpec(c, { azimuth: 20, elevation: 25, target: [0, 0.1, 0], halfHeight: 4.5, distance: 12 }, 9 / 16); return c; }],
    ['perspective', () => { const c = new T.PerspectiveCamera(40, 9 / 16, 0.1, 40); c.position.set(1.5, 2.5, 6); c.lookAt(0, 0.1, 0); return c; }],
  ]) {
    const root = new T.Group();
    const group = new T.Group();
    const base = new T.Mesh(new T.BoxGeometry(0.4, 0.4, 0.4), new T.MeshStandardMaterial());
    base.name = 'baseBox';
    const prop = new T.Mesh(new T.BoxGeometry(0.12, 0.12, 0.12), new T.MeshStandardMaterial());
    prop.name = 'smallProp';
    prop.position.set(0.3, 0.1, 0);
    group.add(base, prop);
    root.add(group);
    const cam = makeCam();
    let targetScale = 1;
    const evalFrame = (f) => { prop.scale.setScalar(f >= 10 ? targetScale : 1); };
    const proof = V.proveAudit(
      () => V.auditAppearances({ root, camera: cam, evalFrame, frames: 20, watch: { group }, width: 1080, height: 1920, loop: false }),
      [
        { name: `child shrinks to 0 (${camName})`, code: 'DISAPPEARS_IN_VIEW', plant: () => { targetScale = 0; return () => { targetScale = 1; }; } },
        { name: `child resizes (${camName})`, code: 'RESIZES_IN_VIEW', plant: () => { targetScale = 1.05; return () => { targetScale = 1; }; } },
      ],
      { name: 'auditAppearances' },
    );
    assert.ok(proof.ok, `${camName}: ${JSON.stringify(proof.violations)}`);
    targetScale = 0;
    const gone = V.auditAppearances({ root, camera: cam, evalFrame, frames: 20, watch: { group }, width: 1080, height: 1920, loop: false });
    assert.ok(gone.violations.some((v) => v.code === 'DISAPPEARS_IN_VIEW' && /smallProp/.test(v.message)), JSON.stringify(gone.violations));
  }
});

test('Round tubes spinning on their axis stay clean when uniform, but striped, vertex-coloured, squashed or jumping ones fail', () => {
  const K = core.createAtelier();
  const cam = core.createStageCamera();
  core.applyCamSpec(cam, { azimuth: 0, elevation: 15, target: [0, 1.0, 0], halfHeight: 1.5, distance: 10 }, 16 / 9);

  // Simple panels figure performing a smooth arm wave at 24 fps (where K.span spins near -Y) must pass cleanly
  {
    const root = new T.Group();
    const fig = C.createFigure(K, root, { name: 'PanelFig', coat: 'jacket', garments: 'panels', height: 1.72 });
    const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    const r = V.auditAppearances({
      root, camera: cam, frames: 48, watch: { PanelFig: fig.root }, width: 1280, height: 720, loop: false,
      evalFrame: (f) => {
        const p = C.clonePose(base);
        const u = f / 24;
        p.hands[0].pos = [base.hands[0].pos[0] + 0.12 * Math.sin(Math.PI * u), base.hands[0].pos[1] + 0.08 * Math.sin(Math.PI * u), base.hands[0].pos[2] + 0.18 * Math.sin(Math.PI * u)];
        fig.applyPose(p);
      },
    });
    assert.ok(r.ok, `default panels figure smooth arm wave: ${JSON.stringify(r.violations)}`);
  }

  // Uniform circular cylinder spinning 120 deg in 1 frame passes; real +15cm jump or 90 deg axis tilt fails
  {
    const root = new T.Group();
    const cyl = new T.Mesh(new T.CylinderGeometry(0.08, 0.08, 0.6, 16), K.mat('#556677', 0.9, 0));
    cyl.name = 'plainTube';
    cyl.position.set(0, 1.0, 0);
    root.add(cyl);
    let mode = 'spin';
    const evalFrame = (f) => {
      cyl.position.set(mode === 'jump' && f >= 10 ? 0.15 : 0, 1.0, 0);
      cyl.rotation.set(0, mode === 'spin' && f >= 10 ? 2.1 : 0, mode === 'tilt' && f >= 10 ? Math.PI / 2 : 0);
    };
    const proof = V.proveAudit(
      () => V.auditAppearances({ root, camera: cam, evalFrame, frames: 20, watch: { cyl }, width: 1280, height: 720, loop: false }),
      [
        { name: 'real +15 cm jump on plain round tube', code: 'PART_JUMPS_IN_VIEW', plant: () => { mode = 'jump'; return () => { mode = 'spin'; }; } },
        { name: 'real 90 deg axis flip on plain round tube', code: 'PART_JUMPS_IN_VIEW', plant: () => { mode = 'tilt'; return () => { mode = 'spin'; }; } },
      ],
      { name: 'auditAppearances' },
    );
    assert.ok(proof.ok, JSON.stringify(proof.violations));
  }

  // Opt-out: high-contrast striped DataTexture, striped vertex colours, and squashed tube MUST catch Y-axis spin
  {
    const data = new Uint8Array(64 * 4 * 4);
    for (let y = 0; y < 4; y++) for (let x = 0; x < 64; x++) {
      const c = x < 32 ? 250 : 10;
      const i = (y * 64 + x) * 4;
      data[i] = c; data[i + 1] = c; data[i + 2] = c; data[i + 3] = 255;
    }
    const stripeTex = new T.DataTexture(data, 64, 4, T.RGBAFormat);
    stripeTex.needsUpdate = true;

    const makeCase = (name, buildMesh) => {
      const root = new T.Group();
      const m = buildMesh();
      m.name = name;
      m.position.set(0, 1.0, 0);
      root.add(m);
      let spin = 0;
      const evalFrame = (f) => { m.rotation.set(0, f >= 10 ? spin : 0, 0); };
      const proof = V.proveAudit(
        () => V.auditAppearances({ root, camera: cam, evalFrame, frames: 20, watch: { m }, width: 1280, height: 720, loop: false }),
        [{ name: `spin on ${name}`, code: 'PART_JUMPS_IN_VIEW', plant: () => { spin = 2.1; return () => { spin = 0; }; } }],
        { name: 'auditAppearances' },
      );
      assert.ok(proof.ok, `${name}: ${JSON.stringify(proof.violations)}`);
    };

    makeCase('stripedTube', () => new T.Mesh(new T.CylinderGeometry(0.08, 0.08, 0.6, 16), new T.MeshStandardMaterial({ map: stripeTex })));
    makeCase('vertexStripeTube', () => {
      const geo = new T.CylinderGeometry(0.08, 0.08, 0.6, 16);
      const p = geo.attributes.position;
      const cols = new Float32Array(p.count * 3);
      for (let i = 0; i < p.count; i++) {
        const bright = p.getX(i) >= 0 ? 1 : 0.05;
        cols[3 * i] = bright; cols[3 * i + 1] = bright; cols[3 * i + 2] = bright;
      }
      geo.setAttribute('color', new T.BufferAttribute(cols, 3));
      return new T.Mesh(geo, new T.MeshStandardMaterial({ vertexColors: true }));
    });
    makeCase('squashedTube', () => {
      const m = new T.Mesh(new T.CylinderGeometry(0.08, 0.08, 0.6, 16), K.mat('#556677', 0.9, 0));
      m.scale.set(1.6, 1, 0.5);
      return m;
    });
  }
});

test('Patterned and non-circular round shapes opt out of axis tracking across all 13 cases and the span-24 boundary', () => {
  const K = core.createAtelier();
  const cam = core.createStageCamera();
  core.applyCamSpec(cam, { azimuth: 0, elevation: 10, target: [0, 1.0, 0], halfHeight: 1.5, distance: 10 }, 16 / 9);

  const makeTex = (w, h, fn) => {
    const data = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const [r, g, b] = fn(x, y);
      const i = (y * w + x) * 4;
      data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
    }
    const tex = new T.DataTexture(data, w, h, T.RGBAFormat);
    tex.needsUpdate = true;
    return tex;
  };

  const runSpin = (name, mesh, spinRad = 2.35) => {
    const root = new T.Group();
    mesh.name = name;
    mesh.position.set(0, 1.0, 0);
    root.add(mesh);
    const r = V.auditAppearances({
      root, camera: cam, frames: 16, watch: { [name]: mesh }, width: 1280, height: 720, loop: false,
      evalFrame: (f) => { mesh.rotation.set(0, f >= 8 ? spinRad : 0, 0); },
    });
    return r;
  };

  // 1. Clean controls: uniform atelier cloth lathe (woolTwill & linen) and span-23 texture stay clean on Y-spin
  {
    const pts = [new T.Vector2(0.001, -0.3), new T.Vector2(0.08, -0.28), new T.Vector2(0.09, 0.28), new T.Vector2(0.001, 0.3)];
    const lathe = new T.Mesh(new T.LatheGeometry(pts, 16), K.m.woolTwill);
    const r1 = runSpin('controlWoolLathe', lathe);
    assert.ok(r1.ok, `uniform woolTwill lathe should pass: ${JSON.stringify(r1.violations)}`);
    const linenLathe = new T.Mesh(new T.LatheGeometry(pts, 16), K.m.linen);
    const r2 = runSpin('controlLinenLathe', linenLathe);
    assert.ok(r2.ok, `uniform linen lathe should pass: ${JSON.stringify(r2.violations)}`);
    const span23Tex = makeTex(64, 64, (x) => (x < 32 ? [100, 100, 100] : [123, 123, 123]));
    const r3 = runSpin('boundarySpan23', new T.Mesh(new T.CylinderGeometry(0.08, 0.08, 0.6, 16), new T.MeshStandardMaterial({ map: span23Tex })));
    assert.ok(r3.ok, `span 23 (< 24) should stay clean: ${JSON.stringify(r3.violations)}`);
  }

  // 2-13. Twelve bad round spins that must be caught (plus span-25 boundary and normal/roughness/metalness maps)
  const badCases = [
    ['barberPole128', () => new T.Mesh(new T.CylinderGeometry(0.08, 0.08, 0.6, 16), new T.MeshStandardMaterial({ map: makeTex(128, 128, (x, y) => ((x + y) % 32 < 12 ? [235, 30, 30] : [240, 240, 240])) }))],
    ['barberPole256AliasedStep32', () => new T.Mesh(new T.CylinderGeometry(0.08, 0.08, 0.6, 16), new T.MeshStandardMaterial({ map: makeTex(256, 256, (x) => (x % 32 >= 8 && x % 32 <= 20 ? [220, 30, 30] : [240, 240, 240])) }))],
    ['stripedTrousersHighContrast', () => new T.Mesh(new T.CylinderGeometry(0.08, 0.08, 0.6, 16), new T.MeshStandardMaterial({ map: makeTex(64, 64, (x) => (x % 8 < 3 ? [230, 230, 230] : [30, 30, 40])) }))],
    ['stripedTrousers256AliasedPinstripe', () => new T.Mesh(new T.CylinderGeometry(0.08, 0.08, 0.6, 16), new T.MeshStandardMaterial({ map: makeTex(256, 256, (x) => (x % 32 >= 12 && x % 32 <= 15 ? [210, 210, 220] : [35, 38, 45])) }))],
    ['stripedTrousersSubtleSpan34', () => new T.Mesh(new T.CylinderGeometry(0.08, 0.08, 0.6, 16), new T.MeshStandardMaterial({ map: makeTex(64, 64, (x) => (x % 8 < 4 ? [0x28, 0x28, 0x30] : [0x4a, 0x4a, 0x52])) }))],
    ['boundarySpan25', () => new T.Mesh(new T.CylinderGeometry(0.08, 0.08, 0.6, 16), new T.MeshStandardMaterial({ map: makeTex(64, 64, (x) => (x < 32 ? [100, 100, 100] : [125, 125, 125])) }))],
    ['paintedColumn256MuralBand', () => new T.Mesh(new T.CylinderGeometry(0.08, 0.08, 0.6, 16), new T.MeshStandardMaterial({ map: makeTex(256, 256, (x) => (x >= 6 && x <= 26 ? [180, 60, 40] : [220, 215, 200])) }))],
    ['paintedColumnCanvasTex', () => {
      const tex = new T.Texture({ width: 64, height: 64 });
      return new T.Mesh(new T.CylinderGeometry(0.08, 0.08, 0.6, 16), new T.MeshStandardMaterial({ map: tex }));
    }],
    ['carvedColumnBumpMapOnly', () => new T.Mesh(new T.CylinderGeometry(0.08, 0.08, 0.6, 16), new T.MeshStandardMaterial({ color: '#cccccc', bumpMap: makeTex(64, 64, (x) => (x % 8 < 4 ? [40, 40, 40] : [220, 220, 220])) }))],
    ['carvedColumnNormalMap', () => new T.Mesh(new T.CylinderGeometry(0.08, 0.08, 0.6, 16), new T.MeshStandardMaterial({ color: '#cccccc', normalMap: makeTex(64, 64, (x) => (x % 8 < 4 ? [90, 128, 255] : [166, 128, 255])) }))],
    ['bandedRoughnessMap', () => new T.Mesh(new T.CylinderGeometry(0.08, 0.08, 0.6, 16), new T.MeshStandardMaterial({ color: '#888888', roughnessMap: makeTex(64, 64, (x) => (x < 32 ? [50, 50, 50] : [220, 220, 220])) }))],
    ['bandedMetalnessMap', () => new T.Mesh(new T.CylinderGeometry(0.08, 0.08, 0.6, 16), new T.MeshStandardMaterial({ color: '#888888', metalnessMap: makeTex(64, 64, (x) => (x < 32 ? [20, 20, 20] : [230, 230, 230])) }))],
    ['flutedColumnSculpted', () => {
      const geo = new T.CylinderGeometry(0.1, 0.1, 0.6, 32, 4);
      const pos = geo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), z = pos.getZ(i);
        const r = Math.hypot(x, z);
        if (r > 1e-4) {
          const ang = Math.atan2(z, x);
          const scale = 1 - 0.12 * Math.max(0, Math.cos(8 * ang));
          pos.setX(i, x * scale);
          pos.setZ(i, z * scale);
        }
      }
      pos.needsUpdate = true;
      return new T.Mesh(geo, K.mat('#b8b0a0', 0.85, 0));
    }],
    ['ovalColumnGeoScaled', () => {
      const geo = new T.CylinderGeometry(0.08, 0.08, 0.6, 16);
      geo.scale(1.8, 1, 0.5);
      return new T.Mesh(geo, K.mat('#778899', 0.85, 0));
    }],
    ['offCenterCylinderGeoTranslated', () => {
      const geo = new T.CylinderGeometry(0.08, 0.08, 0.6, 16);
      geo.translate(0.35, 0, 0);
      return new T.Mesh(geo, K.mat('#778899', 0.85, 0));
    }],
    ['horizontalCylinderGeoRotateX', () => {
      const geo = new T.CylinderGeometry(0.08, 0.08, 1.0, 16, 1, true);
      geo.rotateX(Math.PI / 2);
      return new T.Mesh(geo, K.mat('#778899', 0.85, 0));
    }, Math.PI / 2],
  ];

  for (const [name, build, angle] of badCases) {
    const r = runSpin(name, build(), angle ?? 2.35);
    assert.ok(r.violations.some((v) => v.code === 'PART_JUMPS_IN_VIEW'), `${name} should fail PART_JUMPS_IN_VIEW, got ${JSON.stringify(r.violations)}`);
  }
});

test('Strobe flickers and two-step split jumps are caught on leaf, button, sleeve, and whole person (and rolling sphere stays clean)', () => {
  const K = core.createAtelier();
  const cam = core.createStageCamera();
  core.applyCamSpec(cam, { azimuth: 0, elevation: 12, target: [0, 1.0, 0], halfHeight: 1.8, distance: 12 }, 16 / 9);
  const D = 0.45;
  const patterns = [
    ['1f_strobe_2x', (f) => (f === 6 || f === 8 ? D : 0)],
    ['1f_strobe_4x', (f) => (f === 6 || f === 8 || f === 10 || f === 12 ? D : 0)],
    ['2f_stay_split', (f) => (f < 6 ? 0 : f === 6 ? D / 2 : D)],
    ['2f_out_2f_back', (f) => (f === 6 || f === 8 ? D / 2 : f === 7 ? D : 0)],
  ];

  // 1. Single leaf in 60-leaf litter
  {
    const leafCam = core.createStageCamera();
    core.applyCamSpec(leafCam, { azimuth: 25, elevation: 30, target: [0, 0, 0], halfHeight: 1.8, distance: 12 }, 16 / 9);
    const root = new T.Group();
    const litter = L.createLitter(K, root, { name: 'StrobeYard', count: 60, area: [-0.5, -0.5, 0.5, 0.5] });
    const start = litter.userData.info.start;
    for (const [pName, off] of patterns) {
      const r = V.auditAppearances({
        root, camera: leafCam, frames: 16, watch: { litter }, width: 1280, height: 720, loop: false,
        evalFrame: (f) => {
          const [x0, z0, t0] = start[0];
          litter.userData.api.place(0, x0 + off(f), z0, t0, 0);
        },
      });
      assert.ok(r.violations.some((v) => v.code === 'PART_JUMPS_IN_VIEW'), `leaf ${pName}: ${JSON.stringify(r.violations)}`);
    }
  }

  // 2, 3, 4. Button, continuous-cloth IK sleeve, and whole person (rigid root + IK root)
  {
    const root = new T.Group();
    const fig = C.createFigure(K, root, { name: 'Ada', garments: 'continuous', coat: 'jacket' });
    const button = new T.Mesh(new T.BoxGeometry(0.08, 0.08, 0.08), new T.MeshStandardMaterial({ color: '#ddbb33' }));
    button.name = 'Ada.button';
    button.position.set(0.25, 1.15, 0.2);
    fig.root.add(button);
    const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    fig.applyPose(base);

    for (const [pName, off] of patterns) {
      // Button
      button.position.set(0.25, 1.15, 0.2);
      fig.root.position.set(0, 0, 0);
      const rBtn = V.auditAppearances({
        root, camera: cam, frames: 16, points: 24, watch: { Ada: fig.root }, width: 1280, height: 720, loop: false,
        evalFrame: (f) => { button.position.x = 0.25 + off(f); },
      });
      assert.ok(rBtn.violations.some((v) => v.code === 'PART_JUMPS_IN_VIEW' && v.part === 'Ada.button'), `button ${pName}: ${JSON.stringify(rBtn.violations)}`);
      if (pName === '1f_strobe_2x') {
        assert.ok(rBtn.violations.some((v) => v.part === 'Ada.button' && v.frame === 6), `button 1f_strobe_2x frame 6: ${JSON.stringify(rBtn.violations)}`);
        assert.ok(rBtn.violations.some((v) => v.part === 'Ada.button' && v.frame === 8), `button 1f_strobe_2x frame 8: ${JSON.stringify(rBtn.violations)}`);
      }
      button.position.set(0.25, 1.15, 0.2);

      // Continuous-cloth IK sleeve (only re-drape when offset changes; idempotent across seeks)
      let lastSleeveDx = NaN;
      const rSleeve = V.auditAppearances({
        root, camera: cam, frames: 16, points: 24, watch: { Ada: fig.root }, width: 1280, height: 720, loop: false,
        evalFrame: (f) => {
          const dx = off(f);
          if (dx === lastSleeveDx) return;
          lastSleeveDx = dx;
          const p = C.clonePose(base);
          p.hands[1].pos = [base.hands[1].pos[0] + dx, base.hands[1].pos[1] + dx * 0.9, base.hands[1].pos[2] + 0.15];
          fig.applyPose(p);
        },
      });
      assert.ok(rSleeve.violations.some((v) => v.code === 'PART_JUMPS_IN_VIEW'), `sleeve ${pName}: ${JSON.stringify(rSleeve.violations)}`);

      // Whole person rigid root shift (must catch both JUMPS_IN_VIEW and PART_JUMPS_IN_VIEW)
      fig.applyPose(base);
      const rRigid = V.auditAppearances({
        root, camera: cam, frames: 16, points: 24, watch: { Ada: fig.root }, width: 1280, height: 720, loop: false,
        evalFrame: (f) => { fig.root.position.x = off(f); },
      });
      assert.ok(rRigid.violations.some((v) => v.code === 'JUMPS_IN_VIEW'), `whole-person rigid JUMPS ${pName}: ${JSON.stringify(rRigid.violations)}`);
      assert.ok(rRigid.violations.some((v) => v.code === 'PART_JUMPS_IN_VIEW'), `whole-person rigid PART ${pName}: ${JSON.stringify(rRigid.violations)}`);
      fig.root.position.set(0, 0, 0);

      // Whole person IK root shift (must catch JUMPS_IN_VIEW)
      let lastIkDx = NaN;
      const rIk = V.auditAppearances({
        root, camera: cam, frames: 16, points: 24, watch: { Ada: fig.root }, width: 1280, height: 720, loop: false,
        evalFrame: (f) => {
          const dx = off(f);
          if (dx === lastIkDx) return;
          lastIkDx = dx;
          fig.applyPose(fig.restPose({ x: dx, y: 0, z: 0, yaw: 0 }));
        },
      });
      assert.ok(rIk.violations.some((v) => v.code === 'JUMPS_IN_VIEW'), `whole-person IK JUMPS ${pName}: ${JSON.stringify(rIk.violations)}`);
      if (lastIkDx !== 0) fig.applyPose(base);
    }
  }

  // Fast rolling sphere (> jumpShare per frame) stays clean under componentwise median
  {
    const rollCam = core.createStageCamera();
    core.applyCamSpec(rollCam, { azimuth: 0, elevation: 0, target: [0, 0.8, 0], halfHeight: 1.0, distance: 12 }, 16 / 9);
    const root = new T.Group();
    const ball = new T.Mesh(new T.SphereGeometry(0.25, 16, 12), K.mat('#cc4422', 0.6, 0));
    ball.name = 'rollingBall';
    root.add(ball);
    const r = V.auditAppearances({
      root, camera: rollCam, frames: 30, watch: { ball }, width: 1280, height: 720, loop: false,
      evalFrame: (f) => {
        const x = -0.6 + f * 0.04;
        ball.position.set(x, 0.8, 0);
        ball.rotation.z = -x / 0.25;
      },
    });
    assert.ok(r.ok, `rolling ball should stay clean: ${JSON.stringify(r.violations)}`);
  }
});

test('One- and two-frame jump or flip glitches are caught', () => {
  const root = new T.Group();
  const box = new T.Mesh(new T.BoxGeometry(0.25, 0.4, 0.12), new T.MeshStandardMaterial());
  box.name = 'sleeve';
  box.position.set(0, 1.0, 0);
  root.add(box);
  const cam = core.createStageCamera();
  core.applyCamSpec(cam, { azimuth: 0, elevation: 0, target: [0, 1.0, 0], halfHeight: 1.5, distance: 10 }, 16 / 9);
  let mode = 'clean';
  const evalFrame = (f) => {
    const glitch = (mode === '1f' && f === 10) || (mode === '2f' && (f === 10 || f === 11));
    const vx = mode === 'movingSide1f' ? (f - 10) * 0.045 : 0;
    const dy = mode === 'movingSide1f' && f === 10 ? 0.04 : 0;
    box.position.set(vx + (glitch ? 0.35 : 0), 1.0 + dy, 0);
    box.rotation.set(0, mode === 'flip1f' && f === 10 ? Math.PI : 0, 0);
  };
  const proof = V.proveAudit(
    () => V.auditAppearances({ root, camera: cam, evalFrame, frames: 24, watch: { box }, width: 1280, height: 720, loop: false }),
    [
      { name: '1-frame jump glitch out and back', code: 'PART_JUMPS_IN_VIEW', plant: () => { mode = '1f'; return () => { mode = 'clean'; }; } },
      { name: '2-frame jump glitch out and back', code: 'PART_JUMPS_IN_VIEW', plant: () => { mode = '2f'; return () => { mode = 'clean'; }; } },
      { name: '1-frame 180 deg flip glitch', code: 'PART_JUMPS_IN_VIEW', plant: () => { mode = 'flip1f'; return () => { mode = 'clean'; }; } },
      { name: '1-frame sideways glitch during brisk glide', code: 'PART_JUMPS_IN_VIEW', plant: () => { mode = 'movingSide1f'; return () => { mode = 'clean'; }; } },
    ],
    { name: 'auditAppearances' },
  );
  assert.ok(proof.ok, JSON.stringify(proof.violations));
});

test('A part vanishing for one frame is caught and named in all five ways, even with body hidden behind wall', () => {
  const cam = core.createStageCamera();
  core.applyCamSpec(cam, { azimuth: 0, elevation: 0, target: [0, 1.0, 0], halfHeight: 1.5, distance: 10 }, 16 / 9);
  for (const bodyHidden of [false, true]) {
    for (const way of ['visible', 'remove', 'matVisible', 'opacity0', 'scale0']) {
      const root = new T.Group();
      if (bodyHidden) {
        const wall = new T.Mesh(new T.BoxGeometry(1.4, 2.4, 0.2), new T.MeshStandardMaterial());
        wall.position.set(-0.55, 1.0, 1.0); // hides body at x=-0.35, leaves button at x=+0.35 in open sight
        root.add(wall);
      }
      const ada = new T.Group();
      const body = new T.Mesh(new T.BoxGeometry(0.5, 1.5, 0.3), new T.MeshStandardMaterial());
      body.name = 'Ada.body';
      body.position.set(-0.35, 1.0, 0);
      const btnMat = new T.MeshStandardMaterial({ color: '#ccaa33' });
      const button = new T.Mesh(new T.BoxGeometry(0.08, 0.08, 0.08), btnMat);
      button.name = 'Ada.button';
      button.position.set(0.35, 1.0, 0);
      ada.add(body, button);
      root.add(ada);
      let active = false;
      const evalFrame = (f) => {
        const off = active && f === 10;
        button.visible = !(off && way === 'visible');
        btnMat.visible = !(off && way === 'matVisible');
        btnMat.transparent = off && way === 'opacity0';
        btnMat.opacity = off && way === 'opacity0' ? 0 : 1;
        button.scale.setScalar(off && way === 'scale0' ? 0 : 1);
        if (way === 'remove') {
          if (off && button.parent === ada) ada.remove(button);
          else if (!off && button.parent !== ada) ada.add(button);
        }
      };
      const proof = V.proveAudit(
        () => V.auditAppearances({ root, camera: cam, evalFrame, frames: 20, watch: { Ada: ada }, width: 1280, height: 720, loop: false }),
        [{ name: `button vanish (${way}, bodyHidden=${bodyHidden})`, code: 'DISAPPEARS_IN_VIEW', plant: () => { active = true; return () => { active = false; }; } }],
        { name: 'auditAppearances' },
      );
      assert.ok(proof.ok, `${way} bodyHidden=${bodyHidden}: ${JSON.stringify(proof.violations)}`);
      active = true;
      const rep = V.auditAppearances({ root, camera: cam, evalFrame, frames: 20, watch: { Ada: ada }, width: 1280, height: 720, loop: false });
      assert.ok(rep.violations.some((v) => v.code === 'DISAPPEARS_IN_VIEW' && v.part === 'Ada.button'), `${way} bodyHidden=${bodyHidden}: expected named Ada.button in ${JSON.stringify(rep.violations)}`);
    }
  }
});

test('Loose pieces: single leaf, reparented bucket, non-indexed litter, and unsplit warning', () => {
  const K = core.createAtelier();
  const cam = core.createStageCamera();
  core.applyCamSpec(cam, { azimuth: 30, elevation: 33, target: [0, 0, 0], halfHeight: 1.5, distance: 12 }, 16 / 9);

  // 1. Single leaf #0 teleport in 60-leaf litter (kills M10: 6 spread picks miss leaf 0)
  {
    const root = new T.Group();
    const litter = L.createLitter(K, root, { name: 'SingleLeafYard', count: 60, area: [-0.5, -0.5, 0.5, 0.5] });
    const start = litter.userData.info.start;
    let pop = 0;
    const evalFrame = (f) => {
      for (let i = 0; i < 60; i++) {
        const [x, z, turn] = start[i];
        litter.userData.api.place(i, x + (i === 0 && f >= 10 ? pop : 0), z, turn, 0);
      }
    };
    const proof = V.proveAudit(
      () => V.auditAppearances({ root, camera: cam, evalFrame, frames: 20, watch: { litter }, width: 1280, height: 720, loop: false }),
      [{ name: '1 of 60 leaves teleports', code: 'PART_JUMPS_IN_VIEW', plant: () => { pop = 0.6; return () => { pop = 0; }; } }],
      { name: 'auditAppearances' },
    );
    assert.ok(proof.ok, `1-leaf litter: ${JSON.stringify(proof.violations)}`);
  }

  // 2. Reparented colour bucket (<=20 leaves, no litter parent tag) catches single-leaf teleport
  {
    const root = new T.Group();
    const holder = new T.Group();
    const litter = L.createLitter(K, holder, { name: 'ReparentYard', count: 60, area: [-0.5, -0.5, 0.5, 0.5] });
    const bucket = litter.children[0];
    root.add(bucket); // reparented directly under root; no litter ancestor!
    const pos = bucket.geometry.attributes.position;
    const baseX = Array.from({ length: 18 }, (_, k) => pos.getX(k));
    let pop = 0;
    const evalFrame = (f) => {
      for (let k = 0; k < 18; k++) pos.setX(k, baseX[k] + (f >= 10 ? pop : 0));
      pos.needsUpdate = true;
    };
    const proof = V.proveAudit(
      () => V.auditAppearances({ root, camera: cam, evalFrame, frames: 20, watch: { bucket }, width: 1280, height: 720, loop: false }),
      [{ name: '1 leaf in reparented bucket teleports', code: 'PART_JUMPS_IN_VIEW', plant: () => { pop = 0.6; return () => { pop = 0; }; } }],
      { name: 'auditAppearances' },
    );
    assert.ok(proof.ok, `reparented bucket: ${JSON.stringify(proof.violations)}`);
  }

  // 3. Non-indexed litter mesh catches single-leaf teleport
  {
    const root = new T.Group();
    const litter = L.createLitter(K, root, { name: 'NonIdxYard', count: 60, area: [-0.5, -0.5, 0.5, 0.5] });
    const bucket = litter.children[0];
    const vertsPerLeaf = 32 * 3; // 32 triangles per leaf in createLitter
    bucket.geometry = bucket.geometry.toNonIndexed();
    const pos = bucket.geometry.attributes.position;
    const baseX = Array.from({ length: vertsPerLeaf }, (_, k) => pos.getX(k));
    let pop = 0;
    const evalFrame = (f) => {
      for (let k = 0; k < vertsPerLeaf; k++) pos.setX(k, baseX[k] + (f >= 10 ? pop : 0));
      pos.needsUpdate = true;
    };
    const proof = V.proveAudit(
      () => V.auditAppearances({ root, camera: cam, evalFrame, frames: 20, watch: { litter }, width: 1280, height: 720, loop: false }),
      [{ name: '1 leaf in non-indexed litter teleports', code: 'PART_JUMPS_IN_VIEW', plant: () => { pop = 0.6; return () => { pop = 0; }; } }],
      { name: 'auditAppearances' },
    );
    assert.ok(proof.ok, `non-indexed litter: ${JSON.stringify(proof.violations)}`);
  }

  // 4. Unsplittable mesh (>2000 disconnected pieces) reports PART_UNSPLIT warning instead of staying silent
  {
    const root = new T.Group();
    const triCount = 2100;
    const arr = new Float32Array(triCount * 9);
    for (let i = 0; i < triCount; i++) {
      const gx = ((i % 50) - 25) * 0.02;
      const gz = (Math.floor(i / 50) - 21) * 0.02;
      arr[9 * i] = gx; arr[9 * i + 1] = 0.02; arr[9 * i + 2] = gz;
      arr[9 * i + 3] = gx + 0.005; arr[9 * i + 4] = 0.02; arr[9 * i + 5] = gz;
      arr[9 * i + 6] = gx; arr[9 * i + 7] = 0.02; arr[9 * i + 8] = gz + 0.005;
    }
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.BufferAttribute(arr, 3));
    const soup = new T.Mesh(geo, new T.MeshStandardMaterial());
    soup.name = 'giantSoup';
    root.add(soup);
    const r = V.auditAppearances({ root, camera: cam, evalFrame: () => {}, frames: 6, watch: { soup }, width: 1280, height: 720, loop: false });
    assert.ok(r.ok, JSON.stringify(r.violations));
    assert.ok(r.warnings?.some((w) => w.code === 'PART_UNSPLIT' && w.part === 'giantSoup'), `expected PART_UNSPLIT warning, got ${JSON.stringify(r.warnings)}`);
  }
});

test('Teleport across the near plane into view is caught under parallel and perspective cameras', () => {
  for (const [camName, makeCam] of [
    ['parallel', () => { const c = core.createStageCamera(0.5, 40); core.applyCamSpec(c, { azimuth: 0, elevation: 0, target: [0, 1, 0], halfHeight: 2, distance: 10, near: 0.5, far: 40 }, 16 / 9); return c; }],
    ['perspective', () => { const c = new T.PerspectiveCamera(40, 16 / 9, 0.5, 40); c.position.set(0, 1, 10); c.lookAt(0, 1, 0); return c; }],
  ]) {
    const root = new T.Group();
    const actor = new T.Mesh(new T.BoxGeometry(0.4, 0.4, 0.4), new T.MeshStandardMaterial());
    actor.name = 'actor';
    root.add(actor);
    const cam = makeCam();
    let teleport = false;
    const evalFrame = (f) => { actor.position.set(0, 1, teleport && f < 10 ? 12 : 0); };
    const proof = V.proveAudit(
      () => V.auditAppearances({ root, camera: cam, evalFrame, frames: 20, watch: { actor }, width: 1280, height: 720, loop: false }),
      [{ name: `teleport across near plane (${camName})`, code: 'PART_JUMPS_IN_VIEW', plant: () => { teleport = true; return () => { teleport = false; }; } }],
      { name: 'auditAppearances' },
    );
    assert.ok(proof.ok, `${camName}: ${JSON.stringify(proof.violations)}`);
  }
});

test('Every rule was proven', () => {
  const kinds = [...V.auditAppearances.toString().matchAll(/doubt\((?:[^']*\? )?'([A-Z_]+)'(?: : '([A-Z_]+)')?|kind: '([A-Z_]+)'/g)].flatMap((m) => m.slice(1)).filter(Boolean);
  const codes = [...new Set(kinds)].map((k) => `${k}_IN_VIEW`);
  assert.ok(codes.length === 7, codes.join(' '));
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
