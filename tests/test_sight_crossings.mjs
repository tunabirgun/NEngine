#!/usr/bin/env node
/**
 * NEngine Line-of-Sight Crossing Audit Verification Suite
 *
 * Proves `auditSightCrossings()`, `crossingParts()` and `SIGHT_CROSSING_LIMITS` across:
 *   1. Limits metadata (V/E sources) and `crossingParts()` for continuous and panel garments
 *   2. Parallel camera, perspective camera, and wide view (~19 px hand width, both 1280x720 and 2160x2880)
 *   3. `proveAudit()` with planted faults (hand over broom head, hand over hand, across loop join,
 *      wide view, ownerless tool) and clean controls (0.10 s pass, own broom, real handover with
 *      contact inside the stretch, dynamic owner(frame), occluded behind a wall, `allow` window,
 *      8 m behind on perspective vs parallel, sleeves-only warning)
 *   4. Guardrails: nobody in picture (`NOTHING_CHECKED`), switched-off stage (`readAuditInput` error)
 *   5. Clean showcase demos: talking, daily life, ball play, backgammon, and haircut
 *   6. First-pass speed with 9 figures (<= 2 ms per frame beside posing)
 *
 * Run: node tests/test_sight_crossings.mjs
 */

import assert from 'node:assert/strict';
import * as T from 'three';
import { createAtelier } from '../src/core/atelier.js';
import { applyCamSpec, createStageCamera } from '../src/core/camera.js';
import { clonePose, createFigure } from '../src/characters/figures.js';
import { createBroom } from '../src/library/cleaning.js';
import { auditOverlaps } from '../src/validation/overlap_audit.js';
import { proveAudit } from '../src/validation/proof.js';
import {
  SIGHT_CROSSING_LIMITS,
  auditSightCrossings,
  crossingParts,
} from '../src/validation/sight_crossing_audit.js';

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

async function testAsync(name, run) {
  try {
    const note = await run();
    passed++;
    console.log(`  [PASS] ${name}${note ? `: ${note}` : ''}`);
  } catch (error) {
    failed++;
    console.error(`  [FAIL] ${name}\n         ${error.message.split('\n').slice(0, 6).join('\n         ')}`);
  }
}

const smooth = (t, a, b) => {
  const u = Math.max(0, Math.min(1, (t - a) / (b - a)));
  return u * u * (3 - 2 * u);
};

/** Projected pixel width of an Object3D's meshes for a given camera and viewport. */
function measurePixelWidth(obj, camera, width) {
  obj.updateMatrixWorld(true);
  camera.updateMatrixWorld(true);
  const v = new T.Vector3();
  const vc = new T.Vector3();
  const clip = new T.Vector4();
  let x0 = Infinity;
  let x1 = -Infinity;
  obj.traverse((o) => {
    if (!o.isMesh || !o.visible || !o.geometry?.attributes?.position) return;
    const pos = o.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
      vc.copy(v).applyMatrix4(camera.matrixWorldInverse);
      clip.set(vc.x, vc.y, vc.z, 1).applyMatrix4(camera.projectionMatrix);
      const px = ((clip.x / clip.w) * 0.5 + 0.5) * width;
      if (px < x0) x0 = px;
      if (px > x1) x1 = px;
    }
  });
  return x1 - x0;
}

// ============================================================================
// 1. Limits & crossingParts
// ============================================================================
console.log('Sight Crossings: limits & parts');

test('SIGHT_CROSSING_LIMITS exposes expected values with V/E sources', () => {
  const expected = {
    share: 0.10,
    span: 3,
    seconds: 0.25,
    gap: 2,
    near: 0.08,
    depthRatio: 2.2,
    grid: 64,
  };
  for (const [key, val] of Object.entries(expected)) {
    const entry = SIGHT_CROSSING_LIMITS[key];
    assert.ok(entry && typeof entry === 'object', `missing limit ${key}`);
    assert.equal(entry.value, val, `${key} value`);
    assert.match(entry.from, /^[VE]:/, `${key} source must start with V: or E:`);
  }
  return `${Object.keys(expected).length} limits verified`;
});

test('crossingParts extracts hands, one-piece or panel sleeves, and tools', () => {
  const K = createAtelier();
  const root = new T.Group();
  const cont = createFigure(K, root, {
    name: 'Ada',
    coat: 'jacket',
    upperBody: 'articulated',
    hands: 'articulated',
    garments: 'continuous',
  });
  const panel = createFigure(K, root, {
    name: 'Ben',
    coat: 'shirt',
    upperBody: 'articulated',
    hands: 'mitt',
    garments: 'panels',
  });
  const broom = createBroom(K, root, { name: 'Broom', length: 1.4 });
  const ownerFn = (f) => (f < 30 ? 'Ada' : 'Ben');

  const parts = crossingParts(
    { Ada: cont, Ben: panel },
    [
      { name: 'Broom', object: broom, owner: 'Ben' },
      { name: 'Parcel', object: broom, owner: ownerFn },
      { name: 'Loose', object: broom },
    ],
  );
  assert.equal(parts.length, 11);
  const byId = Object.fromEntries(parts.map((p) => [p.id, p]));
  assert.equal(byId['Ada.handR'].kind, 'hand');
  assert.equal(byId['Ada.handR'].owner, 'Ada');
  assert.equal(byId['Ada.sleeveR'].objects.length, 1);
  assert.ok(byId['Ada.sleeveR'].objects[0].name.endsWith('.sleeve'));
  assert.equal(byId['Ben.sleeveR'].objects.length, 3); // forearm + elbow + lower upper arm
  assert.equal(byId.Broom.owner, 'Ben');
  assert.equal(byId.Parcel.owner, ownerFn);
  assert.equal(byId.Loose.owner, null);

  // Also accepts a list or single figure
  assert.equal(crossingParts([cont, panel]).length, 8);
  assert.equal(crossingParts(cont).length, 4);
  return 'continuous sleeves + panel forearms + static/dynamic/null tools';
});

// ============================================================================
// 2. Constructed two-figure + broom test rig (parallel, perspective, wide)
// ============================================================================
console.log('Sight Crossings: planted faults & clean controls');

function createTestRig() {
  const K = createAtelier();
  const root = new T.Group();
  root.name = 'crossing_rig';
  const dress = { upperBody: 'articulated', hands: 'articulated', armPosture: 'relaxed', garments: 'continuous' };
  const ada = createFigure(K, root, { ...dress, name: 'Ada', coat: 'jacket', height: 1.74 });
  const ben = createFigure(K, root, { ...dress, name: 'Ben', coat: 'shirt', height: 1.68 });
  const far = createFigure(K, root, { ...dress, name: 'Far', coat: 'shirt', height: 1.72 });
  const broom = createBroom(K, root, { name: 'Broom', length: 1.40 });

  const frontWall = K.box(root, K.mat('#888888', 0.9, 0), 0, 1.0, 2.0, 4.0, 3.0, 0.1);
  frontWall.name = 'FrontWall';
  frontWall.visible = false;

  const midWall = K.box(root, K.mat('#888888', 0.9, 0), 0, 1.0, 0.2, 4.0, 3.0, 0.08);
  midWall.name = 'MidWall';
  midWall.visible = false;

  // Single-sided wall facing away from the camera (+Z camera looks toward -Z; Plane faces -Z = away)
  const backFaceWall = new T.Mesh(
    new T.PlaneGeometry(4.0, 3.0),
    new T.MeshStandardMaterial({ color: '#888888', side: T.FrontSide }),
  );
  backFaceWall.name = 'BackFaceWall';
  backFaceWall.position.set(0, 1.0, 2.0);
  backFaceWall.rotation.y = Math.PI;
  backFaceWall.visible = false;
  root.add(backFaceWall);

  const parcel = K.box(root, K.mat('#B88B58', 0.9, 0), 0, 1.0, 0, 0.14, 0.10, 0.14);
  parcel.name = 'Parcel';
  parcel.visible = false;

  const baseA = ada.restPose({ x: -0.55, y: 0, z: 0.8, yaw: Math.PI * 0.4 });
  const baseB = ben.restPose({ x: 0.35, y: 0, z: -0.3, yaw: -Math.PI * 0.4 });
  const baseFar = far.restPose({ x: 0.25, y: 0, z: -7.5, yaw: 0 });

  const FPS = 60;
  const FRAMES = 90;

  function makeEval(mode) {
    return (f) => {
      const t = f / FPS;
      frontWall.visible = mode === 'behind_wall';
      midWall.visible = mode === 'mid_wall';
      backFaceWall.visible = mode === 'undrawn_wall';
      parcel.visible = mode === 'dynamic_owner';
      far.root.visible = mode === 'far_bg';

      const pA = clonePose(baseA);
      const pB = clonePose(baseB);
      const pF = clonePose(baseFar);

      // Default clean pose: Ben holds broom on the right, Ada stands clearly separated on the left
      broom.position.set(0.28, 0.0, -0.25);
      broom.rotation.set(0, 0, 0);
      pB.root.x = 0.55;
      pB.hands[0].pos = [0.28, 1.05, -0.25];
      pB.hands[1].pos = [0.28, 0.78, -0.25];
      pA.hands[0].pos = [-0.35, 0.95, 0.65];
      pA.hands[1].pos = [-0.62, 0.85, 0.65];

      if (mode === 'clean_own_broom') {
        // Ben holds his own broom with both hands; Ada stands clearly to the left
      } else if (mode === 'own_broom_wave') {
        // Ben holds his broom in his right hand while his left hand crosses 0.30 m in front of the
        // broom shaft for 0.45 s: clean with owner: 'Ben', reported when owner is omitted (null).
        const w = smooth(t, 0.30, 0.42) - smooth(t, 0.88, 1.00);
        pB.hands[1].pos = [0.28 + 0.16 * (1 - w), 0.90, -0.25 + 0.30 * w];
      } else if (mode === 'hand_over_hand' || mode === 'behind_wall' || mode === 'mid_wall' || mode === 'undrawn_wall') {
        // Ada's right hand crosses in front of Ben's right hand for ~0.45 s, ~0.9 m apart in 3D
        pB.root.x = 0.35;
        broom.position.set(0.05, 0.0, -0.25);
        pB.hands[0].pos = [0.05, 1.05, -0.25];
        pB.hands[1].pos = [0.05, 0.78, -0.25];
        const w = smooth(t, 0.25, 0.38) - smooth(t, 0.83, 0.96);
        pA.hands[0].pos = [-0.25 + 0.30 * w, 0.95 + 0.10 * w, 0.65];
      } else if (mode === 'broom_head') {
        // Ada's right hand crosses in front of Ben's broom bristles for ~0.45 s, ~0.9 m apart in 3D
        broom.position.set(-0.15, 0.72, -0.25);
        pB.root.x = 0.20;
        pB.hands[0].pos = [-0.15, 1.55, -0.25];
        pB.hands[1].pos = [-0.15, 1.30, -0.25];
        const w = smooth(t, 0.28, 0.40) - smooth(t, 0.85, 0.97);
        pA.hands[0].pos = [-0.45 + 0.30 * w, 0.88, 0.65];
      } else if (mode === 'broom_handle') {
        // Ada's right hand crosses in front of the thin broom handle (~4-5 px wide at 154 px/m)
        broom.position.set(-0.15, 0.72, -0.25);
        pB.root.x = 0.20;
        pB.hands[0].pos = [-0.15, 1.55, -0.25];
        pB.hands[1].pos = [-0.15, 1.30, -0.25];
        const w = smooth(t, 0.28, 0.40) - smooth(t, 0.85, 0.97);
        pA.hands[0].pos = [-0.45 + 0.30 * w, 1.08, 0.65];
      } else if (mode === 'loop_join') {
        // Crossing wraps across the loop boundary: frames 75..89 + 0..10 (26 frames = 0.43 s)
        pB.root.x = 0.35;
        broom.position.set(0.05, 0.0, -0.25);
        pB.hands[0].pos = [0.05, 1.05, -0.25];
        pB.hands[1].pos = [0.05, 0.78, -0.25];
        const active = f >= 75 || f <= 10;
        const w = active ? 1 : 0;
        pA.hands[0].pos = [-0.25 + 0.30 * w, 0.95 + 0.10 * w, 0.65];
      } else if (mode === 'brief_pass') {
        // Fast pass lasting ~0.10 s (6 frames) -> dropped as short
        pB.root.x = 0.35;
        broom.position.set(0.05, 0.0, -0.25);
        pB.hands[0].pos = [0.05, 1.05, -0.25];
        pB.hands[1].pos = [0.05, 0.78, -0.25];
        const fast = Math.exp(-(((t - 0.75) / 0.038) ** 2));
        pA.hands[0].pos = [-0.45 + 0.90 * fast, 1.05, 0.65];
      } else if (mode === 'handover') {
        // Real handover: Ada's forearm/hand overlaps Ben's hand in view for ~0.85 s;
        // along the sight line they are 0.14-0.25 m apart during approach/retreat,
        // and come to ~0.04 m in 3D inside the middle of the stretch -> WHOLE stretch must be dropped!
        broom.position.set(1.8, 0, -0.5);
        pA.root.x = -0.34;
        pA.root.z = -0.10;
        pB.root.x = 0.34;
        pB.root.z = -0.18;
        const hold = smooth(t, 0.20, 0.35) - smooth(t, 1.10, 1.25);
        const meet = Math.exp(-(((t - 0.72) / 0.10) ** 2));
        const dz = 0.22 - 0.185 * meet;
        pA.hands[0].pos = [-0.22 + 0.22 * hold, 1.05, -0.14 + dz * 0.5];
        pB.hands[1].pos = [0.22 - 0.22 * hold, 1.05, -0.14 - dz * 0.5];
        pB.hands[0].pos = [0.48, 0.85, -0.18];
      } else if (mode === 'dynamic_owner') {
        // Parcel held by Ada (frames 0..44) then handed to Ben (frames 45..89); both hold it closely
        broom.position.set(1.8, 0, -0.5);
        pA.root.x = -0.50;
        pA.root.z = 0.10;
        pB.root.x = 0.50;
        pB.root.z = 0.10;
        if (f < 45) {
          parcel.position.set(-0.22, 1.02, 0.16);
          pA.hands[0].pos = [-0.22, 1.02, 0.16];
          pB.hands[0].pos = [0.35, 0.90, 0.10];
          pB.hands[1].pos = [0.60, 0.90, 0.10];
        } else {
          parcel.position.set(0.22, 1.02, 0.16);
          pB.hands[1].pos = [0.22, 1.02, 0.16];
          pB.hands[0].pos = [0.60, 0.90, 0.10];
          pA.hands[0].pos = [-0.35, 0.90, 0.10];
        }
      } else if (mode === 'far_bg') {
        // Far figure stands 8 m behind Ada: perspective drops as far, parallel flags as crossing
        broom.position.set(2.0, 0, -0.5);
        pB.root.x = 2.2;
        pF.root.x = 0.10;
        pF.root.z = -7.5;
        pF.hands[0].pos = [0.05, 1.10, -7.40];
        const w = smooth(t, 0.20, 0.35) - smooth(t, 0.95, 1.10);
        pA.hands[0].pos = [-0.25 + 0.30 * w, 1.10, 0.65];
      } else if (mode === 'sleeves_only') {
        // Two people stand with adjacent sleeves overlapping in view (0.8 m apart in 3D), hands clear
        broom.position.set(2.0, 0, -0.5);
        pA.root.x = -0.22;
        pA.root.z = 0.55;
        pA.root.yaw = 0;
        pB.root.x = 0.16;
        pB.root.z = -0.25;
        pB.root.yaw = 0;
        pA.hands[1].pos = [-0.24, 0.96, 0.65];
        pA.hands[0].pos = [-0.48, 0.85, 0.55];
        pB.hands[0].pos = [0.22, 0.96, -0.15];
        pB.hands[1].pos = [0.42, 0.85, -0.25];
      }

      ada.applyPose(pA);
      ben.applyPose(pB);
      far.applyPose(pF);
    };
  }

  return { root, figures: { Ada: ada, Ben: ben, Far: far }, ada, ben, far, broom, parcel, makeEval, FPS, FRAMES };
}

const rig = createTestRig();
const WIDTH = 1280;
const HEIGHT = 720;

const orthoCam = createStageCamera(0.1, 60);
applyCamSpec(orthoCam, { azimuth: 0, elevation: 0, target: [0, 1.0, 0], halfHeight: 1.4, distance: 10, near: 0.1, far: 60 }, WIDTH / HEIGHT);

const perspCam = new T.PerspectiveCamera(38, WIDTH / HEIGHT, 0.1, 60);
perspCam.position.set(0, 1.1, 4.5);
perspCam.lookAt(0, 1.0, 0);

// Wide view: 154 px/m so a hand (~0.12 m) is ~19 pixels wide (both at 1280x720 and 2160x2880)
const wideCam720 = createStageCamera(0.1, 60);
applyCamSpec(wideCam720, { azimuth: 0, elevation: 0, target: [0, 1.0, 0], halfHeight: 720 / (2 * 154), distance: 10, near: 0.1, far: 60 }, WIDTH / HEIGHT);

const wideCam2880 = createStageCamera(0.1, 60);
applyCamSpec(wideCam2880, { azimuth: 0, elevation: 0, target: [0, 1.0, 0], halfHeight: 2880 / (2 * 154), distance: 10, near: 0.1, far: 60 }, 2160 / 2880);

test('3D overlap audit confirms zero physical contact on planted optical crossing', () => {
  rig.makeEval('hand_over_hand')(45);
  rig.root.updateMatrixWorld(true);
  const ov = auditOverlaps({ Ada: rig.ada.root, Ben: rig.ben.root, Broom: rig.broom }, { allow: [['Ben', 'Broom']] });
  assert.ok(ov.ok, `expected 0 3D overlap, got ${JSON.stringify(ov.violations)}`);
  return `deepest=${ov.metrics.deepest} m`;
});

test('wide view hand width is around 19 pixels', () => {
  rig.makeEval('broom_head')(45);
  const w720 = measurePixelWidth(rig.ada.arms[0].rig.root, wideCam720, 1280);
  const w2880 = measurePixelWidth(rig.ada.arms[0].rig.root, wideCam2880, 2160);
  assert.ok(w720 >= 14 && w720 <= 25, `expected ~19 px hand at 720p, got ${w720.toFixed(1)} px`);
  assert.ok(w2880 >= 14 && w2880 <= 25, `expected ~19 px hand at 2880p, got ${w2880.toFixed(1)} px`);
  return `720p=${w720.toFixed(1)} px, 2880p=${w2880.toFixed(1)} px`;
});

for (const [camName, camera] of [['parallel', orthoCam], ['perspective', perspCam]]) {
  test(`proveAudit (${camName}): planted faults caught & clean controls pass`, () => {
    const baseOpts = {
      root: rig.root,
      figures: { Ada: rig.ada, Ben: rig.ben },
      tools: [{ name: 'Broom', object: rig.broom, owner: 'Ben' }],
      camera,
      width: WIDTH,
      height: HEIGHT,
      start: 0,
      end: rig.FRAMES,
      fps: rig.FPS,
    };

    const proof = proveAudit(
      () => auditSightCrossings({ ...baseOpts, evalFrame: rig.makeEval('clean_own_broom') }),
      [
        {
          name: 'hand over broom head 0.45 s',
          code: 'SIGHT_CROSSING',
          run: () => auditSightCrossings({ ...baseOpts, evalFrame: rig.makeEval('broom_head') }),
        },
        {
          name: 'hand over hand 0.45 s',
          code: 'SIGHT_CROSSING',
          run: () => auditSightCrossings({ ...baseOpts, evalFrame: rig.makeEval('hand_over_hand') }),
        },
        {
          name: 'hand over hand across loop join',
          code: 'SIGHT_CROSSING',
          run: () => auditSightCrossings({ ...baseOpts, loop: true, evalFrame: rig.makeEval('loop_join') }),
        },
        {
          name: 'hand over broom without owner',
          code: 'SIGHT_CROSSING',
          run: () => auditSightCrossings({
            ...baseOpts,
            tools: [{ name: 'Broom', object: rig.broom }],
            evalFrame: rig.makeEval('own_broom_wave'),
          }),
        },
      ],
      { name: `auditSightCrossings(${camName})` },
    );

    assert.ok(proof.ok, `proveAudit failed (${camName}): ${JSON.stringify(proof)}`);
    assert.ok(proof.checked.figures === 2 && proof.checked.parts === 9 && proof.checked.pairs > 0 && proof.checked.frames === rig.FRAMES && proof.checked.inPicture > 0);

    // Verify exact violation fields on hand over broom head
    const broomRep = auditSightCrossings({ ...baseOpts, evalFrame: rig.makeEval('broom_head') });
    assert.ok(!broomRep.ok);
    const vBroom = broomRep.violations.find((v) => v.id === 'Ada.handR' && v.with === 'Broom');
    assert.ok(vBroom, `expected Ada.handR over Broom, got ${JSON.stringify(broomRep.violations)}`);
    assert.equal(vBroom.code, 'SIGHT_CROSSING');
    assert.ok(vBroom.seconds >= 0.35 && vBroom.seconds <= 0.85, `seconds=${vBroom.seconds}`);
    assert.ok(vBroom.share >= 0.10 && vBroom.share <= 1.0, `share=${vBroom.share}`);
    assert.ok(vBroom.gap > 0.3, `gap=${vBroom.gap}`);
    assert.ok(vBroom.distance > 0.3, `distance=${vBroom.distance}`);
    assert.ok(Number.isInteger(vBroom.frame) && Number.isInteger(vBroom.until));

    // Verify loop-wrapped frame > until
    const joinRep = auditSightCrossings({ ...baseOpts, loop: true, evalFrame: rig.makeEval('loop_join') });
    assert.ok(!joinRep.ok);
    assert.ok(joinRep.violations.some((v) => v.frame >= 75 && v.until <= 10), `expected wrapped frames, got ${JSON.stringify(joinRep.violations)}`);

    // Clean: Ben's own hand crossing his own broom with owner: 'Ben' must pass
    const ownWave = auditSightCrossings({ ...baseOpts, evalFrame: rig.makeEval('own_broom_wave') });
    assert.ok(ownWave.ok, `own broom wave with owner set must pass: ${JSON.stringify(ownWave.violations)}`);

    // Clean: brief pass of 0.10 s
    const brief = auditSightCrossings({ ...baseOpts, evalFrame: rig.makeEval('brief_pass') });
    assert.ok(brief.ok, `brief pass flagged: ${JSON.stringify(brief.violations)}`);
    assert.ok(brief.dropped.short >= 1, `expected dropped.short >= 1, got ${JSON.stringify(brief.dropped)}`);

    // Clean: real handover with contact inside the stretch drops the WHOLE stretch
    const handover = auditSightCrossings({ ...baseOpts, evalFrame: rig.makeEval('handover') });
    assert.ok(handover.ok, `handover flagged: ${JSON.stringify(handover.violations)}`);
    assert.ok(handover.dropped.near >= 1, `expected dropped.near >= 1, got ${JSON.stringify(handover.dropped)}`);

    // Clean: dynamic owner(frame) during ownership switch
    const dyn = auditSightCrossings({
      ...baseOpts,
      tools: [{ name: 'Parcel', object: rig.parcel, owner: (f) => (f < 45 ? 'Ada' : 'Ben') }],
      evalFrame: rig.makeEval('dynamic_owner'),
    });
    assert.ok(dyn.ok, `dynamic owner flagged: ${JSON.stringify(dyn.violations)}`);

    // Clean: crossing behind front wall
    const hiddenFront = auditSightCrossings({ ...baseOpts, evalFrame: rig.makeEval('behind_wall') });
    assert.ok(hiddenFront.ok, `behind front wall flagged: ${JSON.stringify(hiddenFront.violations)}`);
    assert.ok(hiddenFront.dropped.hidden >= 1, `expected dropped.hidden >= 1, got ${JSON.stringify(hiddenFront.dropped)}`);

    // Clean: crossing with solid wall BETWEEN the two parts (back part invisible)
    const hiddenMid = auditSightCrossings({ ...baseOpts, evalFrame: rig.makeEval('mid_wall') });
    assert.ok(hiddenMid.ok, `behind mid wall flagged: ${JSON.stringify(hiddenMid.violations)}`);
    assert.ok(hiddenMid.dropped.hidden >= 1, `expected mid wall dropped.hidden >= 1, got ${JSON.stringify(hiddenMid.dropped)}`);

    // Planted control: undrawn FrontSide wall facing away must NOT hide the crossing
    const undrawn = auditSightCrossings({ ...baseOpts, evalFrame: rig.makeEval('undrawn_wall') });
    assert.ok(!undrawn.ok, 'undrawn back-facing wall must not hide crossing');

    // Clean: crossing with allow
    const allowed = auditSightCrossings({
      ...baseOpts,
      allow: [{ a: 'Ada', b: 'Ben', from: 0.2, until: 1.5 }],
      evalFrame: rig.makeEval('hand_over_hand'),
    });
    assert.ok(allowed.ok, `allowed crossing flagged: ${JSON.stringify(allowed.violations)}`);
    assert.ok(allowed.dropped.allowed >= 1, `expected dropped.allowed >= 1, got ${JSON.stringify(allowed.dropped)}`);

    // 8 m behind: perspective drops as far, parallel reports violation
    const farRep = auditSightCrossings({
      ...baseOpts,
      figures: { Ada: rig.ada, Ben: rig.ben, Far: rig.far },
      evalFrame: rig.makeEval('far_bg'),
    });
    if (camera.isOrthographicCamera) {
      assert.ok(!farRep.ok, 'parallel camera must report 8 m crossing');
    } else {
      assert.ok(farRep.ok, `perspective 8 m crossing must be dropped as far: ${JSON.stringify(farRep.violations)}`);
      assert.ok(farRep.dropped.far >= 1, `expected dropped.far >= 1, got ${JSON.stringify(farRep.dropped)}`);
    }

    // Two sleeves without hand or tool -> warning, not a violation
    const sleevesRep = auditSightCrossings({ ...baseOpts, evalFrame: rig.makeEval('sleeves_only') });
    assert.ok(sleevesRep.ok, `sleeves-only must warn, not fail: ${JSON.stringify(sleevesRep.violations)}`);
    assert.ok(sleevesRep.warnings.length >= 1, `expected sleeves-only warning, got none (dropped=${JSON.stringify(sleevesRep.dropped)})`);
    assert.equal(sleevesRep.warnings[0].code, 'SIGHT_CROSSING');

    return `4 planted faults + 8 clean/warning checks ok`;
  });
}

test('proveAudit (wide view ~19 px hand, 1280x720 and 2160x2880): limits do not scale with height', () => {
  for (const [label, camera, width, height] of [
    ['1280x720', wideCam720, 1280, 720],
    ['2160x2880', wideCam2880, 2160, 2880],
  ]) {
    const opts = {
      root: rig.root,
      figures: { Ada: rig.ada, Ben: rig.ben },
      tools: [{ name: 'Broom', object: rig.broom, owner: 'Ben' }],
      camera,
      width,
      height,
      start: 0,
      end: rig.FRAMES,
      fps: rig.FPS,
    };
    const proof = proveAudit(
      () => auditSightCrossings({ ...opts, evalFrame: rig.makeEval('clean_own_broom') }),
      [
        {
          name: `hand over broom head (${label})`,
          code: 'SIGHT_CROSSING',
          run: () => auditSightCrossings({ ...opts, evalFrame: rig.makeEval('broom_head') }),
        },
        {
          name: `hand over broom handle (${label})`,
          code: 'SIGHT_CROSSING',
          run: () => auditSightCrossings({ ...opts, evalFrame: rig.makeEval('broom_handle') }),
        },
        {
          name: `hand over hand (${label})`,
          code: 'SIGHT_CROSSING',
          run: () => auditSightCrossings({ ...opts, evalFrame: rig.makeEval('hand_over_hand') }),
        },
      ],
      { name: `auditSightCrossings(${label})` },
    );
    assert.ok(proof.ok, `wide view ${label} failed: ${JSON.stringify(proof)}`);
  }
  return '1280x720 and 2160x2880 both caught';
});

test('panel garments: sleeves-only warning and near handover drop both work', () => {
  const K = createAtelier();
  const root = new T.Group();
  const opts = { upperBody: 'articulated', hands: 'mitt', garments: 'panels' };
  const a = createFigure(K, root, { ...opts, name: 'A', coat: 'jacket', height: 1.74 });
  const b = createFigure(K, root, { ...opts, name: 'B', coat: 'shirt', height: 1.68 });
  const baseA = a.restPose({ x: -0.22, y: 0, z: 0.55, yaw: 0 });
  const baseB = b.restPose({ x: 0.16, y: 0, z: -0.25, yaw: 0 });

  // Panel sleeves overlapping at 0.8 m -> warning only
  const warnRep = auditSightCrossings({
    root,
    figures: { A: a, B: b },
    camera: orthoCam,
    width: WIDTH,
    height: HEIGHT,
    evalFrame: () => {
      const pA = clonePose(baseA);
      const pB = clonePose(baseB);
      pA.hands[1].pos = [-0.24, 0.96, 0.65];
      pA.hands[0].pos = [-0.48, 0.85, 0.55];
      pB.hands[0].pos = [0.22, 0.96, -0.15];
      pB.hands[1].pos = [0.42, 0.85, -0.25];
      a.applyPose(pA);
      b.applyPose(pB);
    },
    start: 0,
    end: 25,
    fps: 60,
  });
  assert.ok(warnRep.ok && warnRep.warnings.length >= 1, JSON.stringify(warnRep));

  // Panel forearms within 0.04 m in 3D (non-uniform K.span scale path) -> dropped as near
  const nearRep = auditSightCrossings({
    root,
    figures: { A: a, B: b },
    camera: orthoCam,
    width: WIDTH,
    height: HEIGHT,
    evalFrame: () => {
      const pA = clonePose(baseA);
      const pB = clonePose(baseB);
      pA.root.x = -0.34; pA.root.z = -0.10; pA.root.yaw = Math.PI * 0.4;
      pB.root.x = 0.34; pB.root.z = -0.16; pB.root.yaw = -Math.PI * 0.4;
      pA.hands[0].pos = [0.0, 1.05, -0.11];
      pB.hands[1].pos = [0.0, 1.05, -0.15];
      a.applyPose(pA);
      b.applyPose(pB);
    },
    start: 0,
    end: 25,
    fps: 60,
  });
  assert.ok(nearRep.ok && nearRep.dropped.near >= 1, JSON.stringify(nearRep));
  return `warnings=${warnRep.warnings.length}, dropped.near=${nearRep.dropped.near}`;
});

// ============================================================================
// 3. Guardrails: nobody in picture & switched-off stage
// ============================================================================
console.log('Sight Crossings: guardrails');

test('nobody in the picture fails with NOTHING_CHECKED', () => {
  const awayCam = createStageCamera(0.1, 60);
  applyCamSpec(awayCam, { azimuth: 0, elevation: 0, target: [30, 1.0, 0], halfHeight: 1.4, distance: 10 }, WIDTH / HEIGHT);
  const rep = auditSightCrossings({
    root: rig.root,
    figures: { Ada: rig.ada, Ben: rig.ben },
    camera: awayCam,
    width: WIDTH,
    height: HEIGHT,
    evalFrame: rig.makeEval('clean_own_broom'),
    start: 0,
    end: 30,
    fps: rig.FPS,
  });
  assert.ok(!rep.ok);
  assert.equal(rep.checked.inPicture, 0);
  assert.ok(rep.violations.some((v) => v.code === 'NOTHING_CHECKED' && v.what === 'inPicture'), JSON.stringify(rep.violations));
  return 'NOTHING_CHECKED on inPicture';
});

test('switched-off stage throws readAuditInput error', () => {
  rig.root.visible = false;
  try {
    assert.throws(
      () => auditSightCrossings({
        root: rig.root,
        figures: { Ada: rig.ada, Ben: rig.ben },
        camera: orthoCam,
        width: WIDTH,
        height: HEIGHT,
        evalFrame: rig.makeEval('clean_own_broom'),
        start: 0,
        end: 10,
        fps: rig.FPS,
      }),
      /the stage is switched off/,
    );
  } finally {
    rig.root.visible = true;
  }
  return 'RangeError from readAuditInput';
});

// ============================================================================
// 3B. Repair & mutation-killer tests (mutual occlusion, allow, dynamic owner,
//     exact BVH distance & surface gap, sleeve parity, edge guards, M4/7/8/10/11/12/13/15/17)
// ============================================================================
console.log('Sight Crossings: repairs & mutation killers');

test('mutual same-owner occlusion does not hide open-view crossings', () => {
  const K = createAtelier();
  const root = new T.Group();
  const dress = { upperBody: 'articulated', hands: 'mitt', armPosture: 'relaxed', garments: 'panels' };
  const a = createFigure(K, root, { ...dress, name: 'A', coat: 'jacket', height: 1.72 });
  const b = createFigure(K, root, { ...dress, name: 'B', coat: 'shirt', height: 1.70 });
  const propA = K.box(root, K.mat('#B07040', 0.9, 0), 0, 1.05, 0.75, 0.14, 0.14, 0.04);
  propA.name = 'PropA';
  const baseA = a.restPose({ x: -0.45, y: 0, z: 0.65, yaw: Math.PI * 0.4 });
  const baseB = b.restPose({ x: 0.35, y: 0, z: -0.30, yaw: -Math.PI * 0.4 });

  // Both hands of A stacked directly in front of B.handR in open view
  propA.visible = false;
  const clasped = auditSightCrossings({
    root,
    figures: { A: a, B: b },
    camera: orthoCam,
    width: WIDTH,
    height: HEIGHT,
    evalFrame: () => {
      const pA = clonePose(baseA);
      const pB = clonePose(baseB);
      pA.hands[0].pos = [0.0, 1.05, 0.65];
      pA.hands[1].pos = [0.0, 1.05, 0.45];
      pB.hands[0].pos = [0.0, 1.05, -0.30];
      pB.hands[1].pos = [0.45, 0.85, -0.30];
      a.applyPose(pA);
      b.applyPose(pB);
    },
    start: 0,
    end: 20,
    fps: 60,
  });
  assert.ok(!clasped.ok, `clasped hands mutually hid crossing: ${JSON.stringify(clasped)}`);
  assert.ok(clasped.violations.some((v) => v.id === 'A.handR' && v.with === 'B.handR'), JSON.stringify(clasped.violations));
  assert.ok(clasped.violations.some((v) => v.id === 'A.handL' && v.with === 'B.handR'), JSON.stringify(clasped.violations));

  // Owned prop + holding hand stacked in front of B.handR in open view
  propA.visible = true;
  const propStack = auditSightCrossings({
    root,
    figures: { A: a, B: b },
    tools: [{ name: 'PropA', object: propA, owner: 'A' }],
    camera: orthoCam,
    width: WIDTH,
    height: HEIGHT,
    evalFrame: () => {
      const pA = clonePose(baseA);
      const pB = clonePose(baseB);
      propA.position.set(0.0, 1.05, 0.72);
      pA.hands[0].pos = [0.0, 1.05, 0.56];
      pA.hands[1].pos = [-0.55, 0.85, 0.65];
      pB.hands[0].pos = [0.0, 1.05, -0.30];
      pB.hands[1].pos = [0.45, 0.85, -0.30];
      a.applyPose(pA);
      b.applyPose(pB);
    },
    start: 0,
    end: 20,
    fps: 60,
  });
  assert.ok(!propStack.ok, `prop+hand mutually hid crossing: ${JSON.stringify(propStack)}`);
  assert.ok(propStack.violations.some((v) => v.id === 'PropA' && v.with === 'B.handR'), JSON.stringify(propStack.violations));
  assert.ok(propStack.violations.some((v) => v.id === 'A.handR' && v.with === 'B.handR'), JSON.stringify(propStack.violations));
  return 'clasped hands + owned prop both caught';
});

test('allow builds stretches first, requires full coverage (1-frame tol), and lists allowed stretches', () => {
  const K = createAtelier();
  const root = new T.Group();
  const dress = { upperBody: 'articulated', hands: 'mitt', armPosture: 'relaxed', garments: 'panels' };
  const a = createFigure(K, root, { ...dress, name: 'A', coat: 'shirt', height: 1.72 });
  const b = createFigure(K, root, { ...dress, name: 'B', coat: 'shirt', height: 1.70 });
  const baseA = a.restPose({ x: -0.45, y: 0, z: 0.65, yaw: Math.PI * 0.4 });
  const baseB = b.restPose({ x: 0.35, y: 0, z: -0.30, yaw: -Math.PI * 0.4 });

  // Exact 0.45 s crossing on frames 10..36 (t = 10/60 .. 36/60)
  const evalFn = (f) => {
    const pA = clonePose(baseA);
    const pB = clonePose(baseB);
    const on = f >= 10 && f <= 36;
    pA.hands[0].pos = [on ? 0.0 : -0.40, 1.05, 0.65];
    pA.hands[1].pos = [-0.55, 0.85, 0.65];
    pB.hands[0].pos = [0.0, 1.05, -0.30];
    pB.hands[1].pos = [0.45, 0.85, -0.30];
    a.applyPose(pA);
    b.applyPose(pB);
  };
  const base = { root, figures: { A: a, B: b }, camera: orthoCam, width: WIDTH, height: HEIGHT, evalFrame: evalFn, start: 0, end: 50, fps: 60 };

  // 3-frame allow in middle MUST NOT hide the 0.45 s crossing into dropped.short
  const mid = auditSightCrossings({ ...base, allow: [{ a: 'A', b: 'B', from: 22 / 60, until: 24 / 60 }] });
  assert.ok(!mid.ok && mid.violations.length >= 1, `mid allow hid crossing: ${JSON.stringify(mid)}`);
  assert.equal(mid.dropped.allowed, 0);

  // First 0.22 s allow MUST NOT suppress the remaining unallowed crossing
  const head = auditSightCrossings({ ...base, allow: [{ a: 'A', b: 'B', from: 10 / 60, until: 23 / 60 }] });
  assert.ok(!head.ok && head.violations.length >= 1, `head allow hid crossing: ${JSON.stringify(head)}`);
  assert.equal(head.dropped.allowed, 0);

  // 2 frames short at end -> NOT covered (beyond 1-frame tolerance)
  const twoShort = auditSightCrossings({ ...base, allow: [{ a: 'A', b: 'B', from: 10 / 60, until: 34 / 60 }] });
  assert.ok(!twoShort.ok, `2-frame-short allow should fail: ${JSON.stringify(twoShort)}`);

  // 1 frame inside at both ends (11/60 .. 35/60 for 10..36) -> covered by 1-frame tolerance & listed
  const oneTol = auditSightCrossings({ ...base, allow: [{ a: 'A', b: 'B', from: 11 / 60, until: 35 / 60 }] });
  assert.ok(oneTol.ok, `1-frame-tol allow should pass: ${JSON.stringify(oneTol)}`);
  assert.ok(oneTol.dropped.allowed >= 1, JSON.stringify(oneTol.dropped));
  assert.ok(Array.isArray(oneTol.allowed) && oneTol.allowed.length === oneTol.dropped.allowed, JSON.stringify(oneTol));
  return 'partial fails, 1-frame tol passes & listed';
});

test('dynamic owner(frame): handover switch/shared hold drops as near; non-contact waves kill M11', () => {
  const K = createAtelier();
  const root = new T.Group();
  const dress = { upperBody: 'articulated', hands: 'mitt', armPosture: 'relaxed', garments: 'panels' };
  const a = createFigure(K, root, { ...dress, name: 'A', coat: 'shirt', height: 1.72 });
  const b = createFigure(K, root, { ...dress, name: 'B', coat: 'shirt', height: 1.70 });
  const parcel = K.box(root, K.mat('#B88B58', 0.9, 0), 0, 1.05, 0, 0.06, 0.06, 0.06);
  parcel.name = 'Parcel';

  // Smooth handover: B.handL approaches Parcel (f=0..24, >= 12 cm), both grip it (f=25..35, < 2 cm),
  // A.handR pulls back (f=36..59, >= 12 cm)
  const baseA = a.restPose({ x: -0.35, y: 0, z: 0.20, yaw: Math.PI * 0.45 });
  const baseB = b.restPose({ x: 0.35, y: 0, z: -0.20, yaw: -Math.PI * 0.45 });
  const evalHandover = (f) => {
    const pA = clonePose(baseA);
    const pB = clonePose(baseB);
    parcel.position.set(0.0, 1.05, 0.0);
    const zA = f < 36 ? 0.02 : 0.14 + 0.06 * ((f - 36) / 23);
    const zB = f >= 25 ? -0.02 : -0.14 - 0.06 * ((24 - f) / 24);
    pA.hands[0].pos = [0.0, 1.05, zA];
    pA.hands[1].pos = [-0.50, 0.85, 0.20];
    pB.hands[1].pos = [0.0, 1.05, zB];
    pB.hands[0].pos = [0.50, 0.85, -0.20];
    a.applyPose(pA);
    b.applyPose(pB);
  };
  for (const [label, ownerFn] of [
    ['switch at contact start', (f) => (f < 25 ? 'A' : 'B')],
    ['shared array during hold', (f) => (f < 25 ? 'A' : f <= 35 ? ['A', 'B'] : 'B')],
    ['switch at contact end', (f) => (f < 36 ? 'A' : 'B')],
  ]) {
    const rep = auditSightCrossings({
      root,
      figures: { A: a, B: b },
      tools: [{ name: 'Parcel', object: parcel, owner: ownerFn }],
      camera: orthoCam,
      width: WIDTH,
      height: HEIGHT,
      evalFrame: evalHandover,
      start: 0,
      end: 60,
      fps: 60,
    });
    const parcelVs = rep.violations.filter((v) => v.id === 'Parcel' || v.with === 'Parcel');
    assert.equal(parcelVs.length, 0, `${label} flagged Parcel: ${JSON.stringify(parcelVs)}`);
  }

  // Non-contact owner wave (kills M11): A.handR waves 0.30 m in front of Parcel while A owns it (0..24),
  // then B.handL waves 0.30 m in front of Parcel while B owns it (25..49).
  const waveBaseA = a.restPose({ x: -0.45, y: 0, z: 0.45, yaw: Math.PI * 0.4 });
  const waveBaseB = b.restPose({ x: 0.45, y: 0, z: 0.45, yaw: -Math.PI * 0.4 });
  const evalWave = (f) => {
    const pA = clonePose(waveBaseA);
    const pB = clonePose(waveBaseB);
    parcel.position.set(0.0, 1.05, 0.0);
    pA.hands[0].pos = [f < 25 ? 0.0 : -0.45, 1.05, 0.35];
    pA.hands[1].pos = [-0.55, 0.85, 0.45];
    pB.hands[1].pos = [f >= 25 ? 0.0 : 0.45, 1.05, 0.35];
    pB.hands[0].pos = [0.55, 0.85, 0.45];
    a.applyPose(pA);
    b.applyPose(pB);
  };
  const rightOwner = auditSightCrossings({
    root,
    figures: { A: a, B: b },
    tools: [{ name: 'Parcel', object: parcel, owner: (f) => (f < 25 ? 'A' : 'B') }],
    camera: orthoCam,
    width: WIDTH,
    height: HEIGHT,
    evalFrame: evalWave,
    start: 0,
    end: 50,
    fps: 60,
  });
  assert.ok(rightOwner.ok, `own non-contact wave must pass: ${JSON.stringify(rightOwner.violations)}`);
  const wrongOwner = auditSightCrossings({
    root,
    figures: { A: a, B: b },
    tools: [{ name: 'Parcel', object: parcel, owner: (f) => (f < 25 ? 'B' : 'A') }],
    camera: orthoCam,
    width: WIDTH,
    height: HEIGHT,
    evalFrame: evalWave,
    start: 0,
    end: 50,
    fps: 60,
  });
  assert.ok(!wrongOwner.ok && wrongOwner.violations.length >= 2, `inverted dynamic owner must fail: ${JSON.stringify(wrongOwner)}`);
  return '3 handover styles drop + non-contact owner check';
});

test('exact BVH distance within 5 mm and surface-to-surface gap without front thickness', () => {
  const K = createAtelier();
  const root = new T.Group();
  // One dummy figure off to the side (not overlapping tools) so figures is valid
  const fig = createFigure(K, root, { name: 'F', coat: 'shirt', hands: 'mitt', garments: 'panels' });
  const baseF = fig.restPose({ x: -1.6, y: 0, z: 0, yaw: 0 });
  fig.applyPose(baseF);

  const mat = K.mat('#888888', 0.9, 0);
  // Case 1: parallel 1x1 m 2-triangle flat board + front cube at exact 0.100 m surface gap
  const board = new T.Mesh(new T.PlaneGeometry(1.0, 1.0), new T.MeshStandardMaterial({ color: '#888', side: T.DoubleSide }));
  board.name = 'Board';
  board.position.set(0, 1.0, 0);
  const cube = new T.Mesh(new T.BoxGeometry(0.16, 0.16, 0.16), mat);
  cube.name = 'ThickCube';
  // Back face of cube at z = 0.100, front face at z = 0.260 -> true surface gap = 0.100 m (thickness 0.160 m)
  cube.position.set(0, 1.0, 0.180);
  root.add(board, cube);

  const runPair = (tA, tB) => auditSightCrossings({
    root,
    figures: { F: fig },
    tools: [
      { name: tA.name, object: tA, owner: 'OwnerA' },
      { name: tB.name, object: tB, owner: 'OwnerB' },
    ],
    camera: orthoCam,
    width: WIDTH,
    height: HEIGHT,
    evalFrame: () => {},
    start: 0,
    end: 20,
    fps: 60,
  });

  const rep1 = runPair(cube, board);
  assert.ok(!rep1.ok && rep1.violations.length === 1, JSON.stringify(rep1));
  const v1 = rep1.violations[0];
  assert.ok(Math.abs(v1.distance - 0.100) <= 0.005, `thick cube distance=${v1.distance} vs 0.100`);
  assert.ok(Math.abs(v1.gap - 0.100) <= 0.005, `thick cube gap=${v1.gap} vs 0.100 (must exclude front thickness)`);

  // Case 2: tilted 45 deg board at z = 0 with cube centered at (0, 1.0, 0.30), size 0.16
  // Nearest corner of cube to plane z = x is (x = +0.08, z = 0.22), perpendicular dist = (0.22 - 0.08)/sqrt(2) = 0.09899 m
  board.rotation.y = Math.PI / 4;
  cube.position.set(0, 1.0, 0.30);
  const exactTilted = (0.22 - 0.08) / Math.SQRT2;
  const rep2 = runPair(cube, board);
  assert.ok(!rep2.ok && rep2.violations.length === 1, JSON.stringify(rep2));
  assert.ok(Math.abs(rep2.violations[0].distance - exactTilted) <= 0.005, `tilted distance=${rep2.violations[0].distance} vs ${exactTilted.toFixed(4)}`);

  // Case 3: crossed 1-segment rods (vertices only at ±0.25 m) at 0.110 m surface gap (and 0.050 m near drop kills M15!)
  board.visible = false;
  cube.visible = false;
  const rodA = new T.Mesh(new T.CylinderGeometry(0.035, 0.035, 0.50, 8, 1), mat);
  rodA.name = 'RodA';
  rodA.position.set(0, 1.0, 0.180); // center gap 0.180 - 2*0.035 = 0.110 m surface gap
  rodA.rotation.z = Math.PI / 4;
  const rodB = new T.Mesh(new T.CylinderGeometry(0.035, 0.035, 0.50, 8, 1), mat);
  rodB.name = 'RodB';
  rodB.position.set(0, 1.0, 0.0);
  rodB.rotation.z = -Math.PI / 4;
  root.add(rodA, rodB);
  const rep3 = runPair(rodA, rodB);
  assert.ok(!rep3.ok && rep3.violations.length === 1, JSON.stringify(rep3));
  assert.ok(Math.abs(rep3.violations[0].distance - 0.110) <= 0.005, `crossed rods distance=${rep3.violations[0].distance} vs 0.110`);

  // Crossed 1-seg rods at 0.050 m mid-edge surface gap (vertices are >= 0.35 m away -> kills M15!)
  rodA.position.set(0, 1.0, 0.120); // center gap 0.120 - 2*0.035 = 0.050 m (< 0.08 m)
  rodA.rotation.set(0, 0, Math.PI / 2);
  rodB.position.set(0, 1.0, 0.0);
  rodB.rotation.set(0, 0, 0);
  const rep3Near = runPair(rodA, rodB);
  assert.ok(rep3Near.ok && rep3Near.dropped.near >= 1, `crossed rods 0.05 m mid-edge must drop as near: ${JSON.stringify(rep3Near)}`);
  return `cube=${v1.distance}/${v1.gap}m, tilted=${rep2.violations[0].distance}m, rods=${rep3.violations[0].distance}m`;
});

test('continuous and panel sleeves give the same findings (shoulder ignored, forearm caught)', () => {
  for (const garments of ['continuous', 'panels']) {
    const K = createAtelier();
    const root = new T.Group();
    const dress = { upperBody: 'articulated', hands: 'articulated', armPosture: 'relaxed', garments };
    const a = createFigure(K, root, { ...dress, name: 'A', coat: 'jacket', height: 1.72 });
    const b = createFigure(K, root, { ...dress, name: 'B', coat: 'shirt', height: 1.70 });
    const baseA = a.restPose({ x: -0.50, y: 0, z: 0.65, yaw: Math.PI * 0.4 });
    const baseB = b.restPose({ x: 0.25, y: 0, z: -0.30, yaw: 0 });
    // Measure shoulder world pos vs forearm midpoint
    a.applyPose(baseA);
    b.applyPose(baseB);
    root.updateMatrixWorld(true);
    const sh = b.arms[0].shoulder.getWorldPosition(new T.Vector3());
    const el = b.arms[0].joint.getWorldPosition(new T.Vector3());
    const wr = b.arms[0].end.getWorldPosition(new T.Vector3());
    const lowUpperMid = sh.clone().lerp(el, 0.78);
    const foreMid = el.clone().lerp(wr, 0.5);

    // Hand in front of B's shoulder cap -> must NOT trigger a sleeve crossing on either garment style
    const shoulderRep = auditSightCrossings({
      root,
      figures: { A: a, B: b },
      camera: orthoCam,
      width: WIDTH,
      height: HEIGHT,
      evalFrame: () => {
        const pA = clonePose(baseA);
        const pB = clonePose(baseB);
        pA.hands[0].pos = [sh.x, sh.y + 0.02, 0.55];
        pA.hands[1].pos = [-0.65, 0.85, 0.65];
        a.applyPose(pA);
        b.applyPose(pB);
      },
      start: 0,
      end: 20,
      fps: 60,
    });
    assert.ok(shoulderRep.ok, `${garments}: shoulder cap should not fail: ${JSON.stringify(shoulderRep.violations)}`);

    // Hand in front of lower half of upper arm -> MUST trigger A.handR -> B.sleeveR on BOTH garment styles
    const lowUpperRep = auditSightCrossings({
      root,
      figures: { A: a, B: b },
      camera: orthoCam,
      width: WIDTH,
      height: HEIGHT,
      evalFrame: () => {
        const pA = clonePose(baseA);
        const pB = clonePose(baseB);
        pA.hands[0].pos = [lowUpperMid.x, lowUpperMid.y, 0.55];
        pA.hands[1].pos = [-0.65, 0.85, 0.65];
        a.applyPose(pA);
        b.applyPose(pB);
      },
      start: 0,
      end: 20,
      fps: 60,
    });
    assert.ok(!lowUpperRep.ok && lowUpperRep.violations.some((v) => v.id === 'A.handR' && v.with === 'B.sleeveR'), `${garments} lower upper arm missed: ${JSON.stringify(lowUpperRep)}`);

    // Hand in front of B's forearm -> MUST trigger A.handR -> B.sleeveR on BOTH garment styles
    const foreRep = auditSightCrossings({
      root,
      figures: { A: a, B: b },
      camera: orthoCam,
      width: WIDTH,
      height: HEIGHT,
      evalFrame: () => {
        const pA = clonePose(baseA);
        const pB = clonePose(baseB);
        pA.hands[0].pos = [foreMid.x, foreMid.y, 0.55];
        pA.hands[1].pos = [-0.65, 0.85, 0.65];
        a.applyPose(pA);
        b.applyPose(pB);
      },
      start: 0,
      end: 20,
      fps: 60,
    });
    assert.ok(!foreRep.ok && foreRep.violations.some((v) => v.id === 'A.handR' && v.with === 'B.sleeveR'), `${garments} forearm missed: ${JSON.stringify(foreRep)}`);
  }
  return 'continuous and panels match on shoulder & forearm';
});

test('edge guards: bad limits, non-contiguous frames, invalid ignore, split hidden+far, near-plane, nxNoOcclude', () => {
  const K = createAtelier();
  const root = new T.Group();
  const fig = createFigure(K, root, { name: 'F', coat: 'shirt', hands: 'mitt', garments: 'panels' });
  fig.applyPose(fig.restPose({ x: -1.6, y: 0, z: 0, yaw: 0 }));
  const mat = K.mat('#888888', 0.9, 0);
  const boxA = new T.Mesh(new T.BoxGeometry(0.16, 0.16, 0.04), mat);
  boxA.name = 'BoxA';
  const boxB = new T.Mesh(new T.BoxGeometry(0.16, 0.16, 0.04), mat);
  boxB.name = 'BoxB';
  const wallGroup = new T.Group();
  wallGroup.name = 'WallGroup';
  const wallMesh = new T.Mesh(new T.BoxGeometry(2.0, 2.0, 0.06), mat);
  wallMesh.name = 'WallLeaf';
  wallMesh.position.set(0, 1.0, 1.5);
  wallGroup.add(wallMesh);
  wallGroup.visible = false;
  root.add(boxA, boxB, wallGroup);

  const base = {
    root,
    figures: { F: fig },
    tools: [
      { name: 'BoxA', object: boxA, owner: 'A' },
      { name: 'BoxB', object: boxB, owner: 'B' },
    ],
    camera: orthoCam,
    width: WIDTH,
    height: HEIGHT,
    evalFrame: () => {},
    start: 0,
    end: 20,
    fps: 60,
  };

  // Bad limits must throw RangeError
  for (const bad of [
    { grid: 0 }, { grid: -4 }, { grid: 1.5 }, { share: 0 }, { share: 1.5 },
    { span: -1 }, { seconds: 0 }, { gap: -1 }, { near: -0.05 }, { depthRatio: 1 },
  ]) {
    assert.throws(() => auditSightCrossings({ ...base, limits: bad }), RangeError, `expected RangeError for ${JSON.stringify(bad)}`);
  }

  // Non-contiguous frames must throw RangeError
  assert.throws(
    () => auditSightCrossings({ ...base, start: 0, end: null, frames: [0, 3, 6, 9, 12, 15, 18, 21] }),
    RangeError,
    'non-contiguous frames must throw',
  );

  // Unknown / invalid ignore must throw RangeError
  for (const badIgnore of [[wallMesh], wallMesh, 42, '', ['']]) {
    assert.throws(() => auditSightCrossings({ ...base, ignore: badIgnore }), RangeError, `invalid ignore must throw`);
  }

  // Group ignore predicate works (from repaired B2)
  boxA.position.set(0, 1.0, 0.4);
  boxB.position.set(0, 1.0, 0.0);
  wallGroup.visible = true;
  const igRep = auditSightCrossings({ ...base, ignore: (o) => o.name === 'WallGroup' });
  assert.ok(!igRep.ok, `group ignore predicate must uncover crossing: ${JSON.stringify(igRep)}`);
  wallGroup.visible = false;

  // Split hidden (close, depthRatio ~1.33) + visible (far, depthRatio ~3.2) must NOT report a crossing
  const splitRep = auditSightCrossings({
    ...base,
    camera: perspCam,
    evalFrame: (f) => {
      if (f < 15) {
        wallGroup.visible = true;
        boxA.position.set(0, 1.0, 1.0);
        boxB.position.set(0, 1.0, 0.0);
      } else {
        wallGroup.visible = false;
        boxA.position.set(0, 1.0, 1.5);
        boxB.position.set(0, 1.0, -5.5);
      }
    },
    start: 0,
    end: 30,
    fps: 60,
  });
  wallGroup.visible = false;
  assert.ok(splitRep.ok, `split hidden+far must pass: ${JSON.stringify(splitRep)}`);

  // Near-plane straddle: 1-segment cylinder extending behind camera.near crosses BoxB in front of camera
  boxA.visible = false;
  const nearCam = new T.PerspectiveCamera(45, WIDTH / HEIGHT, 2.0, 60);
  nearCam.position.set(0, 1.0, 4.5);
  nearCam.lookAt(0, 1.0, 0);
  const longCyl = new T.Mesh(new T.CylinderGeometry(0.08, 0.08, 4.0, 10, 1), mat);
  longCyl.name = 'StraddleCyl';
  longCyl.rotation.set(Math.PI / 2, 0, -0.25); // angled past the eye so its outer FrontSide wall is drawn
  longCyl.position.set(0.30, 1.0, 3.5); // extends z ~ 1.5..5.5, straddling nearCam.near (z = 2.5)
  root.add(longCyl);
  boxB.position.set(0.05, 1.0, 1.0); // depth = 3.5 m -> depthRatio ~ 1.4 <= 2.2
  const nearRep = auditSightCrossings({
    ...base,
    camera: nearCam,
    tools: [
      { name: 'StraddleCyl', object: longCyl, owner: 'A' },
      { name: 'BoxB', object: boxB, owner: 'B' },
    ],
    evalFrame: () => {},
    start: 0,
    end: 20,
    fps: 60,
  });
  longCyl.visible = false;
  boxA.visible = true;
  assert.ok(!nearRep.ok, `near-plane straddling cylinder crossing must be caught: ${JSON.stringify(nearRep)}`);

  // nxNoOcclude and semi-transparent tools must NOT be silently skipped
  boxA.userData.nxNoOcclude = true;
  boxA.material = new T.MeshStandardMaterial({ color: '#99ccff', transparent: true, opacity: 0.30 });
  boxA.position.set(0, 1.0, 0.4);
  boxB.position.set(0, 1.0, 0.0);
  const glassRep = auditSightCrossings({ ...base });
  assert.ok(!glassRep.ok, `nxNoOcclude/semi-transparent tool must still be caught: ${JSON.stringify(glassRep)}`);
  return 'limits, frames, ignore, split hidden+far, near-plane, transparent tool';
});

test('mutation killers: M4 (near), M7/M8 (odd frames & 2 vs 3 gap), M10/M17 (lateral & panel BVH), M12 (parent cam), M13 (persp 1/z)', () => {
  const K = createAtelier();
  const root = new T.Group();
  const dress = { upperBody: 'articulated', hands: 'mitt', armPosture: 'relaxed', garments: 'panels' };
  const figA = createFigure(K, root, { ...dress, name: 'A', coat: 'jacket', height: 1.72 });
  const figB = createFigure(K, root, { ...dress, name: 'B', coat: 'shirt', height: 1.70 });
  const baseA = figA.restPose({ x: -1.6, y: 0, z: 0, yaw: 0 });
  const baseB = figB.restPose({ x: 1.6, y: 0, z: 0, yaw: 0 });
  figA.applyPose(baseA);
  figB.applyPose(baseB);

  const mat = K.mat('#888888', 0.9, 0);
  const boxA = new T.Mesh(new T.BoxGeometry(0.16, 0.16, 0.04), mat);
  boxA.name = 'BoxA';
  const boxB = new T.Mesh(new T.BoxGeometry(0.16, 0.16, 0.04), mat);
  boxB.name = 'BoxB';
  root.add(boxA, boxB);

  const toolOpts = {
    root,
    figures: { A: figA },
    tools: [
      { name: 'BoxA', object: boxA, owner: 'OA' },
      { name: 'BoxB', object: boxB, owner: 'OB' },
    ],
    camera: orthoCam,
    width: WIDTH,
    height: HEIGHT,
    fps: 60,
  };

  // M4: 0.10 m surface gap MUST fail; 0.065 m MUST drop as near
  boxA.position.set(0, 1.0, 0.14);
  boxB.position.set(0, 1.0, 0.0);
  const m4Hit = auditSightCrossings({ ...toolOpts, evalFrame: () => {}, start: 0, end: 20 });
  assert.ok(!m4Hit.ok, `M4: 0.10 m gap must fail: ${JSON.stringify(m4Hit)}`);
  boxA.position.set(0, 1.0, 0.105);
  const m4Near = auditSightCrossings({ ...toolOpts, evalFrame: () => {}, start: 0, end: 20 });
  assert.ok(m4Near.ok && m4Near.dropped.near === 1, `M4: 0.065 m gap must drop as near: ${JSON.stringify(m4Near)}`);

  // M7 & M8: exact 15-frame stretch starting on odd frame 1..15 vs 14 frames 1..14,
  // plus 2-frame gap (bridged -> fail) vs 3-frame gap (split -> pass)
  const evalSpan = (pred) => (f) => {
    boxA.position.set(pred(f) ? 0 : -1.0, 1.0, 0.30);
    boxB.position.set(0, 1.0, 0.0);
  };
  const odd15 = auditSightCrossings({ ...toolOpts, evalFrame: evalSpan((f) => f >= 1 && f <= 15), start: 0, end: 25 });
  assert.ok(!odd15.ok, `M7: 15 frames (1..15) must fail: ${JSON.stringify(odd15)}`);
  const odd14 = auditSightCrossings({ ...toolOpts, evalFrame: evalSpan((f) => f >= 1 && f <= 14), start: 0, end: 25 });
  assert.ok(odd14.ok && odd14.dropped.short === 1, `M7: 14 frames (1..14) must drop: ${JSON.stringify(odd14)}`);
  const gap2 = auditSightCrossings({ ...toolOpts, evalFrame: evalSpan((f) => (f >= 1 && f <= 9) || (f >= 12 && f <= 20)), start: 0, end: 25 });
  assert.ok(!gap2.ok, `M8: 2-frame gap must bridge: ${JSON.stringify(gap2)}`);
  const gap3 = auditSightCrossings({ ...toolOpts, evalFrame: evalSpan((f) => (f >= 1 && f <= 9) || (f >= 13 && f <= 21)), start: 0, end: 25 });
  assert.ok(gap3.ok && gap3.dropped.short === 2, `M8: 3-frame gap must split: ${JSON.stringify(gap3)}`);

  // M10: lateral 3D contact (< 0.05 m) while EVERY overlapping screen pixel has sight-line gap >= 0.35 m
  // L-shaped tool A: front tab at z=0.40 overlaps boxB (z=0.00), side leg reaches back to z=0.02 at x=0.13 (0.04 m from boxB edge x=0.08)
  const lGroup = new T.Group();
  lGroup.name = 'LTool';
  const lFront = new T.Mesh(new T.BoxGeometry(0.14, 0.14, 0.04), mat);
  lFront.position.set(0, 1.0, 0.40);
  const lLeg = new T.Mesh(new T.BoxGeometry(0.02, 0.14, 0.40), mat);
  lLeg.position.set(0.13, 1.0, 0.20);
  lGroup.add(lFront, lLeg);
  root.add(lGroup);
  boxA.visible = false;
  boxB.position.set(0, 1.0, 0.0);
  const m10Rep = auditSightCrossings({
    ...toolOpts,
    tools: [
      { name: 'LTool', object: lGroup, owner: 'OA' },
      { name: 'BoxB', object: boxB, owner: 'OB' },
    ],
    evalFrame: () => {},
    start: 0,
    end: 20,
  });
  lGroup.visible = false;
  assert.ok(m10Rep.ok && m10Rep.dropped.near === 1, `M10: lateral 0.04 m with 0.36 m ray-gap must drop via BVH: ${JSON.stringify(m10Rep)}`);

  // M17: non-uniform K.span panel forearm (arm.b, scale.y ~ 0.31) comes within 0.04 m laterally while ray-gap >= 0.25 m
  const panelA = figA.restPose({ x: -0.35, y: 0, z: 0.30, yaw: Math.PI * 0.4 });
  const panelB = figB.restPose({ x: 0.35, y: 0, z: -0.30, yaw: -Math.PI * 0.4 });
  boxB.visible = false;
  const m17Rep = auditSightCrossings({
    root,
    figures: { A: figA, B: figB },
    camera: orthoCam,
    width: WIDTH,
    height: HEIGHT,
    evalFrame: () => {
      const pA = clonePose(panelA);
      const pB = clonePose(panelB);
      // Forearms angle toward each other so wrists meet within 0.04 m while upper forearms overlap at 0.30 m depth
      pA.hands[0].pos = [0.02, 1.05, 0.02];
      pB.hands[1].pos = [-0.02, 1.05, -0.02];
      figA.applyPose(pA);
      figB.applyPose(pB);
    },
    start: 0,
    end: 20,
    fps: 60,
  });
  assert.ok(m17Rep.ok && m17Rep.dropped.near >= 1, `M17: non-uniform K.span panel forearms must drop as near: ${JSON.stringify(m17Rep)}`);
  // Also test exact distance between two non-uniformly scaled boxes (exercises buildWorldBVH, kills M17!)
  const flatBoxA = new T.Mesh(new T.BoxGeometry(0.16, 0.16, 1.0), mat);
  flatBoxA.name = 'NonUniformBoxA';
  flatBoxA.scale.set(1, 1, 0.04); // world thickness 0.04 m (z = 0.12..0.16)
  flatBoxA.position.set(0, 1.0, 0.14);
  const flatBoxB = new T.Mesh(new T.BoxGeometry(0.16, 0.16, 1.0), mat);
  flatBoxB.name = 'NonUniformBoxB';
  flatBoxB.scale.set(1, 1, 0.04); // world thickness 0.04 m (z = -0.02..+0.02) -> exact gap = 0.100 m
  flatBoxB.position.set(0, 1.0, 0.0);
  root.add(flatBoxA, flatBoxB);
  const m17Dist = auditSightCrossings({
    ...toolOpts,
    tools: [
      { name: 'NonUniformBoxA', object: flatBoxA, owner: 'OA' },
      { name: 'NonUniformBoxB', object: flatBoxB, owner: 'OB' },
    ],
    evalFrame: () => {},
    start: 0,
    end: 20,
  });
  flatBoxA.visible = false;
  flatBoxB.visible = false;
  assert.ok(!m17Dist.ok && Math.abs(m17Dist.violations[0].distance - 0.100) <= 0.005, `M17 non-uniform dist=${m17Dist.violations[0]?.distance} vs 0.100`);

  // M12: camera under a moving parent rig outside root
  const camRig = new T.Group();
  const rigCam = createStageCamera(0.1, 60);
  applyCamSpec(rigCam, { azimuth: 0, elevation: 0, target: [0, 1.0, 0], halfHeight: 1.4, distance: 10 }, WIDTH / HEIGHT);
  camRig.add(rigCam);
  boxA.visible = true;
  boxB.visible = true;
  boxA.position.set(5.0, 1.0, 0.4);
  boxB.position.set(5.0, 1.0, 0.0);
  const m12Hit = auditSightCrossings({
    ...toolOpts,
    camera: rigCam,
    evalFrame: () => { camRig.position.set(5.0, 0, 0); },
    start: 0,
    end: 20,
  });
  assert.ok(!m12Hit.ok, `M12: parent-rigged camera moved to x=5 must catch crossing: ${JSON.stringify(m12Hit)}`);

  // M13: perspective 1/z interpolation on a steeply slanted plane spanning depth 1.0..9.0 m vs target at depth 2.0 m
  // Screen midpoint has true 1/z depth = 1/(0.5*(1/1+1/9)) = 1.80 m (in front of 2.0 m), whereas linear depth is 5.0 m (behind!)
  const pCam = new T.PerspectiveCamera(45, WIDTH / HEIGHT, 0.1, 60);
  pCam.position.set(0, 1.0, 5.0);
  pCam.lookAt(0, 1.0, 0);
  // Slanted quad with one edge at depth 1.0 (z=4.0, x=-0.3) and opposite edge at depth 9.0 (z=-4.0, x=+2.7)
  // Both edges project to equal opposite x on screen: x/depth = -0.3/1.0 = -0.3 and +2.7/9.0 = +0.3 -> screen center is exact midpoint!
  const slantGeo = new T.BufferGeometry();
  slantGeo.setAttribute('position', new T.Float32BufferAttribute([
    -0.3, 0.7, 4.0,   2.7, -1.7, -4.0,   2.7, 3.7, -4.0,
    -0.3, 0.7, 4.0,   2.7, 3.7, -4.0,   -0.3, 1.3, 4.0,
  ], 3));
  const slant = new T.Mesh(slantGeo, new T.MeshStandardMaterial({ color: '#888', side: T.DoubleSide }));
  slant.name = 'Slant';
  const target = new T.Mesh(new T.BoxGeometry(0.08, 0.14, 0.04), mat);
  target.name = 'Target';
  target.position.set(0, 1.0, 2.5); // depth = 2.50 m (0.20 m perpendicular from Slant; behind 1.80 m, in front of 5.0 m!)
  root.add(slant, target);
  boxA.visible = false;
  boxB.visible = false;
  const m13Rep = auditSightCrossings({
    root,
    figures: { A: figA },
    tools: [
      { name: 'Slant', object: slant, owner: 'OA' },
      { name: 'Target', object: target, owner: 'OB' },
    ],
    camera: pCam,
    width: WIDTH,
    height: HEIGHT,
    evalFrame: () => {},
    start: 0,
    end: 20,
    fps: 60,
  });
  assert.ok(!m13Rep.ok && m13Rep.violations.length === 1, JSON.stringify(m13Rep));
  assert.equal(m13Rep.violations[0].id, 'Slant', `M13: 1/z must put Slant (1.80m) in front of Target (2.00m), got ${m13Rep.violations[0].id}`);
  return 'M4, M7, M8, M10, M12, M13, M17 all verified';
});

// ============================================================================
// 4. Clean showcase demos (talking, daily life, ball play, backgammon, haircut)
// ============================================================================
console.log('Sight Crossings: showcase demos');

const DEMOS = [
  { name: 'talking', file: '../showcase/talking_scene.js', loop: true },
  { name: 'daily_life', file: '../showcase/daily_life_scene.js', loop: true },
  { name: 'ball_play', file: '../showcase/ball_play_scene.js', loop: false },
  { name: 'backgammon', file: '../showcase/backgammon_scene.js', loop: false },
  { name: 'haircut (continuous)', file: '../showcase/haircut_scene.js', loop: false, opts: { garments: 'continuous' }, haircut: true },
  { name: 'haircut (panels)', file: '../showcase/haircut_scene.js', loop: false, opts: { garments: 'panels' }, haircut: true },
];

for (const demo of DEMOS) {
  await testAsync(`demo ${demo.name} gives no violation`, async () => {
    const mod = await import(demo.file);
    const s = mod.createScene({ width: 1280, height: 720, ...(demo.opts ?? {}) });
    const figures = s.figures
      ?? (s.players ? Object.fromEntries(s.players.map((p) => [p.figure.name, p.figure])) : { Barber: s.barber, Client: s.client });
    const tools = demo.haircut
      ? [{ name: 'Scissors', object: s.scissors, owner: 'Barber' }, { name: 'Comb', object: s.comb, owner: 'Barber' }]
      : [];
    const rep = auditSightCrossings({
      root: s.director.scene,
      figures,
      tools,
      camera: s.director.camera,
      width: 1280,
      height: 720,
      evalFrame: (f) => s.director.evaluate(f),
      start: 0,
      end: s.totalFrames,
      fps: s.fps,
      loop: demo.loop,
    });
    assert.ok(rep.ok, `${demo.name} violations: ${JSON.stringify(rep.violations)}`);
    assert.ok(rep.checked.inPicture > 0 && rep.checked.frames === s.totalFrames);
    return `${rep.checked.frames} f, warnings=${rep.warnings.length}, dropped=${JSON.stringify(rep.dropped)}`;
  });
}

// ============================================================================
// 5. Timing budget: <= 2 ms per frame beside posing for 9 figures (Pass 1)
// ============================================================================
console.log('Sight Crossings: 9-figure timing');

test('9-figure first pass stays <= 2.0 ms/frame beside posing', () => {
  const K = createAtelier();
  const root = new T.Group();
  const dress = { upperBody: 'articulated', hands: 'articulated', armPosture: 'relaxed', garments: 'continuous' };
  const figures = {};
  const bases = {};
  for (let i = 0; i < 9; i++) {
    const name = `P${i}`;
    const fig = createFigure(K, root, { ...dress, name, coat: i % 2 ? 'jacket' : 'shirt', height: 1.65 + (i % 3) * 0.08 });
    figures[name] = fig;
    const x = (i - 4) * 1.15;
    const z = ((i % 3) - 1) * 0.9;
    bases[name] = fig.restPose({ x, y: 0, z, yaw: i % 2 ? 0.3 : -0.3 });
    fig.applyPose(bases[name]);
  }
  const broom = createBroom(K, root, { name: 'Broom', length: 1.4 });
  broom.position.set(-4.3, 0, -0.8);

  const cam = createStageCamera(0.1, 60);
  applyCamSpec(cam, { azimuth: 15, elevation: 12, target: [0, 1.0, 0], halfHeight: 3.5, distance: 14 }, WIDTH / HEIGHT);
  root.updateMatrixWorld(true);

  const N = 120;
  let poseMs = 0;
  const evalFrame = (f) => {
    const t0 = performance.now();
    const s = Math.sin(f * 0.08) * 0.14;
    for (const [name, fig] of Object.entries(figures)) {
      const p = clonePose(bases[name]);
      p.hands[0].pos = [p.root.x + 0.25 + s, 0.95 + s * 0.5, p.root.z + 0.25];
      fig.applyPose(p);
    }
    poseMs += performance.now() - t0;
  };

  // Warmup 10 frames so JIT is settled
  auditSightCrossings({
    root, figures, tools: [{ name: 'Broom', object: broom, owner: 'P0' }],
    camera: cam, width: WIDTH, height: HEIGHT, evalFrame, start: 0, end: 10, fps: 60,
  });

  poseMs = 0;
  const tStart = performance.now();
  const rep = auditSightCrossings({
    root, figures, tools: [{ name: 'Broom', object: broom, owner: 'P0' }],
    camera: cam, width: WIDTH, height: HEIGHT, evalFrame, start: 0, end: N, fps: 60,
  });
  const totalMs = performance.now() - tStart;
  const auditMs = Math.max(0, totalMs - poseMs);
  const msPerFrame = auditMs / N;
  assert.ok(rep.checked.figures === 9 && rep.checked.parts === 37 && rep.checked.pairs > 600);
  assert.ok(msPerFrame <= 2.0, `9-figure audit too slow: ${msPerFrame.toFixed(3)} ms/frame (limit 2.0 ms)`);
  return `${msPerFrame.toFixed(3)} ms/frame audit (${(poseMs / N).toFixed(2)} ms/frame pose, ${rep.checked.pairs} pairs)`;
});

test('20-figure dense 3-row crowd stays < 10.0 ms/frame on average beside posing', () => {
  const K = createAtelier();
  const root = new T.Group();
  const dress = { upperBody: 'articulated', hands: 'articulated', armPosture: 'relaxed', garments: 'continuous' };
  const figures = {};
  const bases = {};
  for (let i = 0; i < 20; i++) {
    const name = `C${i}`;
    const fig = createFigure(K, root, { ...dress, name, coat: i % 2 ? 'jacket' : 'shirt', height: 1.64 + (i % 4) * 0.06 });
    figures[name] = fig;
    const row = Math.floor(i / 7);
    const col = i % 7;
    bases[name] = fig.restPose({ x: (col - 3) * 0.82 + row * 0.14, y: 0, z: (row - 1) * 1.15, yaw: 0.12 * (col - 3) });
    fig.applyPose(bases[name]);
  }
  const cam = createStageCamera(0.1, 60);
  applyCamSpec(cam, { azimuth: 8, elevation: 10, target: [0, 1.0, 0], halfHeight: 2.6, distance: 16 }, WIDTH / HEIGHT);
  root.updateMatrixWorld(true);

  const N = 60;
  let poseMs = 0;
  const evalFrame = (f) => {
    const t0 = performance.now();
    const s = Math.sin(f * 0.1) * 0.12;
    for (let i = 0; i < 20; i++) {
      const name = `C${i}`;
      const p = clonePose(bases[name]);
      p.hands[0].pos = [p.root.x + 0.18 + s, 0.98 + s * 0.4, p.root.z + 0.25];
      figures[name].applyPose(p);
    }
    poseMs += performance.now() - t0;
  };

  // Warmup (includes a 16-frame Pass 2 warmup so both passes are JIT-settled)
  auditSightCrossings({ root, figures, camera: cam, width: WIDTH, height: HEIGHT, evalFrame, start: 0, end: 16, fps: 60 });

  poseMs = 0;
  const tStart = performance.now();
  const rep = auditSightCrossings({ root, figures, camera: cam, width: WIDTH, height: HEIGHT, evalFrame, start: 0, end: N, fps: 60 });
  const totalMs = performance.now() - tStart;
  const auditMs = Math.max(0, totalMs - poseMs);
  const msPerFrame = auditMs / N;
  assert.ok(rep.checked.figures === 20 && rep.checked.pairs > 2800);
  assert.ok(msPerFrame < 10.0, `20-figure crowd audit too slow: ${msPerFrame.toFixed(3)} ms/frame (limit 10.0 ms)`);
  return `${msPerFrame.toFixed(3)} ms/frame audit (${rep.checked.pairs} pairs, v=${rep.violations.length}, w=${rep.warnings.length}, dropped=${JSON.stringify(rep.dropped)})`;
});

console.log(`\n[test_sight_crossings] ${passed} passed, ${failed} failed`);
assert.equal(failed, 0, `${failed} sight crossing test(s) failed`);
