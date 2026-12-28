#!/usr/bin/env node
/**
 * NEngine Expressive Emotional Gestures & Anti-Clipping Interactions Verification Suite
 *
 * Verifies `src/characters/gestures.js` across 3 empirical test conditions:
 *   - C1: Standard standing 1.74 m (solo & symmetric 1.74 m + 1.74 m pair)
 *   - C2: Rotated/offset stage + asymmetric height pairs (1.56 m + 1.88 m AND 1.52 m + 1.95 m)
 *   - C3: Seated desk-grounded 1.62 m left-dominant + seated guitarist 1.68 m + seated+standing pair
 *
 * Run: node NEngine/tests/test_gestures.mjs
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertPace } from './portable.mjs';
import { THREE } from '../src/core/three.js';
import { createAtelier } from '../src/core/atelier.js';
import { createFigure, RIG } from '../src/characters/figures.js';
import { characters as C, validation as V } from '../src/index.js';
import {
  EMOTIONAL_GESTURES,
  INTERACTION_GESTURES,
  GESTURE_HAND_SHAPES,
  GESTURE_CATALOG,
  poseEmotionalGesture,
  poseSurprise,
  poseAnger,
  poseRhetoric,
  poseLaugh,
  poseGriefSigh,
  poseShrug,
  poseBeckon,
  poseDismiss,
  poseHug,
  poseKiss,
  poseRestHeadOnInstrument,
  poseGlassToast,
  applyGlassToast,
  poseComfortPat,
} from '../src/characters/gestures.js';
import { createParlorGuitar } from '../src/library/strings.js';
import { createTumbler } from '../src/library/hospitality.js';
import {
  auditManifolds,
  auditTransforms,
  createMotionProbe,
  measureGripSlip,
  computeSceneSignature,
  shuffled,
} from '../src/validation/physics_audit.js';

const DEG = Math.PI / 180;
const LUMBAR_YAW_LIMIT = 8 * DEG + 1e-6;
const SKULL_RX = 0.10;
const SKULL_RY = 0.136;
const SKULL_RZ = 0.11;
const HEAD_MEAN_R = 0.112;
const TORSO_AX = 0.206;
const TORSO_AZ = 0.144;
const LIP_LOCAL = new THREE.Vector3(0, -0.042, 0.106);

function makeStage() {
  const K = createAtelier();
  const stage = new THREE.Group();
  stage.name = 'GestureTestStage';
  return { K, stage };
}

function comparePosesClose(a, b, tol = 1e-9, label = 'pose') {
  const checkNum = (x, y, field) => {
    const ax = x || 0;
    const ay = y || 0;
    assert.ok(
      Math.abs(ax - ay) <= tol,
      `${label}.${field} mismatch: got ${ax}, expected ${ay} (diff ${Math.abs(ax - ay)})`,
    );
  };
  for (const k of ['x', 'y', 'z', 'yaw']) checkNum(a.root[k], b.root[k], `root.${k}`);
  for (const k of ['dx', 'dy', 'dz', 'pitch', 'yaw', 'roll']) checkNum(a.hips[k], b.hips[k], `hips.${k}`);
  for (const k of ['pitch', 'yaw', 'roll']) {
    checkNum(a.spine[k], b.spine[k], `spine.${k}`);
    checkNum(a.head[k], b.head[k], `head.${k}`);
  }
  checkNum(a.chestLift, b.chestLift, 'chestLift');
  for (let i = 0; i < 2; i++) {
    for (let q = 0; q < 3; q++) {
      checkNum(a.feet[i].pos[q], b.feet[i].pos[q], `feet[${i}].pos[${q}]`);
      checkNum(a.hands[i].pos[q], b.hands[i].pos[q], `hands[${i}].pos[${q}]`);
    }
    checkNum(a.feet[i].yaw, b.feet[i].yaw, `feet[${i}].yaw`);
    checkNum(a.feet[i].pitch, b.feet[i].pitch, `feet[${i}].pitch`);
    checkNum(a.hands[i].swivel, b.hands[i].swivel, `hands[${i}].swivel`);
    checkNum(a.hands[i].roll, b.hands[i].roll, `hands[${i}].roll`);
  }
}

function liveHeadCenterStage(fig) {
  const p = new THREE.Vector3(0, 0, 0).applyMatrix4(fig.head.matrixWorld);
  return fig.root.parent ? fig.root.parent.worldToLocal(p) : p;
}

function liveLipStage(fig) {
  const p = LIP_LOCAL.clone().applyMatrix4(fig.head.matrixWorld);
  return fig.root.parent ? fig.root.parent.worldToLocal(p) : p;
}

function liveChestStage(fig) {
  const p = new THREE.Vector3(0, 0.16, 0).applyMatrix4(fig.thoracic.matrixWorld);
  return fig.root.parent ? fig.root.parent.worldToLocal(p) : p;
}

function liveSkullSignedDist(stagePt, fig) {
  const w = fig.root.parent ? fig.root.parent.localToWorld(stagePt.clone()) : stagePt.clone();
  const inv = fig.head.matrixWorld.clone().invert();
  w.applyMatrix4(inv);
  const q = Math.hypot(w.x / SKULL_RX, w.y / SKULL_RY, w.z / SKULL_RZ);
  if (q < 1e-8) return -Math.min(SKULL_RX, SKULL_RY, SKULL_RZ) * fig.dims.scale;
  return Math.hypot(w.x, w.y, w.z) * (1 - 1 / q) * fig.dims.scale;
}

function liveTorsoEllipseQ(stagePt, partnerFig) {
  const w = partnerFig.root.parent ? partnerFig.root.parent.localToWorld(stagePt.clone()) : stagePt.clone();
  const inv = partnerFig.thoracic.matrixWorld.clone().invert();
  w.applyMatrix4(inv);
  if (w.y < -0.34 || w.y > 0.44) return 2.5;
  return Math.hypot(w.x / (TORSO_AX * partnerFig.build), w.z / TORSO_AZ);
}

function liveBackMidlineDist(stagePt, partnerFig) {
  const w = partnerFig.root.parent ? partnerFig.root.parent.localToWorld(stagePt.clone()) : stagePt.clone();
  const inv = partnerFig.thoracic.matrixWorld.clone().invert();
  w.applyMatrix4(inv);
  return Math.abs(w.x) * partnerFig.dims.scale;
}

function makeFacingPair(K, stage, { hA, hB, dist = 0.56, origin = [0, 0, 0], yaw = 0, seatedA = false, seatedB = false } = {}) {
  const fx = Math.sin(yaw);
  const fz = Math.cos(yaw);
  const rA = { x: origin[0] - fx * dist * 0.5, y: origin[1], z: origin[2] - fz * dist * 0.5, yaw };
  const rB = { x: origin[0] + fx * dist * 0.5, y: origin[1], z: origin[2] + fz * dist * 0.5, yaw: yaw + Math.PI };
  const figA = createFigure(K, stage, { name: `FigA_${Math.round(hA * 100)}`, height: hA, ...rA });
  const figB = createFigure(K, stage, { name: `FigB_${Math.round(hB * 100)}`, height: hB, ...rB });
  const baseA = figA.restPose(rA, seatedA ? { posture: 'seated', seatHeight: 0.45 } : {});
  const baseB = figB.restPose(rB, seatedB ? { posture: 'seated', seatHeight: 0.45 } : {});
  figA.applyPose(baseA);
  figB.applyPose(baseB);
  return { figA, figB, baseA, baseB };
}

function probeClip(figures, nFrames, applyAtU) {
  const probe = createMotionProbe(figures);
  let maxLumbarYaw = 0;
  for (let f = 0; f <= nFrames; f++) {
    const u = f / nFrames;
    applyAtU(u, f);
    for (const fig of figures) {
      fig.root.updateMatrixWorld(true);
      const ly = Math.abs(fig.lumbar.rotation.y);
      if (ly > maxLumbarYaw) maxLumbarYaw = ly;
    }
    probe.sample(f);
  }
  const rep = probe.report();
  return { rep, maxLumbarYaw };
}

export async function runGestureTests() {
  let passed = 0;
  let failed = 0;

  const test = (name, fn) => {
    try {
      fn();
      passed++;
      console.log(`  [PASS] ${name}`);
    } catch (err) {
      failed++;
      console.error(`  [FAIL] ${name}`);
      console.error(`         ${err && err.stack ? err.stack : err}`);
    }
  };

  console.log('\n=== NEngine Expressive Gestures & Interactions Verification Suite ===\n');

  // ── 1. Exports, Static Determinism & Watertight Hand Manifolds ───────────
  console.log('1. Catalog Contracts, Determinism & Hand Shape Manifolds');

  test('Exports are frozen, complete, and reject unknown emotional gesture kinds', () => {
    assert.ok(Object.isFrozen(EMOTIONAL_GESTURES));
    assert.ok(Object.isFrozen(INTERACTION_GESTURES));
    assert.ok(Object.isFrozen(GESTURE_HAND_SHAPES));
    assert.ok(Object.isFrozen(GESTURE_CATALOG));
    assert.equal(EMOTIONAL_GESTURES.length, 8);
    assert.equal(INTERACTION_GESTURES.length, 5);
    assert.equal(typeof poseSurprise, 'function');
    assert.equal(typeof poseAnger, 'function');
    assert.equal(typeof poseRhetoric, 'function');
    assert.equal(typeof poseLaugh, 'function');
    assert.equal(typeof poseGriefSigh, 'function');
    assert.equal(typeof poseShrug, 'function');
    assert.equal(typeof poseBeckon, 'function');
    assert.equal(typeof poseDismiss, 'function');
    assert.equal(typeof applyGlassToast, 'function');

    const { K, stage } = makeStage();
    const fig = createFigure(K, stage, { name: 'CheckFig', height: 1.74 });
    const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    assert.throws(() => poseEmotionalGesture(fig, base, 'nonexistent', 0.5), RangeError);
  });

  test('Zero Math.random() or Date.now() in src/characters/gestures.js', () => {
    const srcPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/characters/gestures.js');
    const code = fs.readFileSync(srcPath, 'utf8');
    // Strip comments before checking for non-deterministic runtime calls
    const stripped = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    assert.ok(!/\bMath\.random\b/.test(stripped), 'gestures.js must not call Math.random');
    assert.ok(!/\bDate\.now\b/.test(stripped), 'gestures.js must not call Date.now');
  });

  test('auditManifolds passes closed-manifold & positive volume on ALL GESTURE_HAND_SHAPES', () => {
    const { K, stage } = makeStage();
    const fig = createFigure(K, stage, { name: 'ManifoldFig', height: 1.74 });
    const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    for (const [shapeName, shapeVal] of Object.entries(GESTURE_HAND_SHAPES)) {
      const p = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      p.hands[0].shape = shapeVal;
      p.hands[1].shape = shapeVal;
      fig.applyPose(p);
      const rep = auditManifolds(fig.root);
      assert.ok(rep.ok, `auditManifolds failed for hand shape "${shapeName}": ${JSON.stringify(rep.open)} ${JSON.stringify(rep.inverted)}`);
      const tRep = auditTransforms(fig.root);
      assert.ok(tRep.ok, `auditTransforms failed for hand shape "${shapeName}"`);
    }
    fig.applyPose(base);
  });

  // ── 2. Boundary Identity & Zero BasePose Mutation ────────────────────────
  console.log('\n2. Boundary Identity (u=0, u=1 < 1e-9) & Side-Effect-Free Purity');

  test('All 8 solo emotional gestures preserve boundary identity (< 1e-9) & never mutate basePose', () => {
    const { K, stage } = makeStage();
    const fig = createFigure(K, stage, { name: 'BoundarySolo', height: 1.74, x: 1.2, y: 0.1, z: -0.6, yaw: 0.4 });
    const base = fig.restPose({ x: 1.2, y: 0.1, z: -0.6, yaw: 0.4 });
    const snap = JSON.stringify(base);

    for (const kind of EMOTIONAL_GESTURES) {
      const p0 = poseEmotionalGesture(fig, base, kind, 0);
      const pNeg = poseEmotionalGesture(fig, base, kind, -0.2);
      const pMid = poseEmotionalGesture(fig, base, kind, 0.5, kind === 'grief_sigh' ? { variant: 'brow' } : {});
      const p1 = poseEmotionalGesture(fig, base, kind, 1);
      const pOver = poseEmotionalGesture(fig, base, kind, 1.3);

      comparePosesClose(p0, base, 1e-9, `${kind}@0`);
      comparePosesClose(pNeg, base, 1e-9, `${kind}@-0.2`);
      comparePosesClose(p1, base, 1e-9, `${kind}@1`);
      comparePosesClose(pOver, base, 1e-9, `${kind}@1.3`);
      assert.ok(pMid.contacts && Array.isArray(pMid.contacts.allow), `${kind} populates contacts metadata`);
      assert.equal(JSON.stringify(base), snap, `basePose mutated during ${kind}`);
    }
  });

  test('All 5 interactions preserve boundary identity (< 1e-9) & never mutate base poses or props', () => {
    const { K, stage } = makeStage();
    const { figA, figB, baseA, baseB } = makeFacingPair(K, stage, { hA: 1.74, hB: 1.74, dist: 0.58 });
    const snapA = JSON.stringify(baseA);
    const snapB = JSON.stringify(baseB);

    // Hug
    for (const u of [0, 1]) {
      const r = poseHug(figA, figB, baseA, baseB, u);
      comparePosesClose(r.poseA, baseA, 1e-9, `hug.A@${u}`);
      comparePosesClose(r.poseB, baseB, 1e-9, `hug.B@${u}`);
    }
    poseHug(figA, figB, baseA, baseB, 0.5);

    // Kiss
    for (const u of [0, 1]) {
      const r = poseKiss(figA, figB, baseA, baseB, u);
      comparePosesClose(r.poseA, baseA, 1e-9, `kiss.A@${u}`);
      comparePosesClose(r.poseB, baseB, 1e-9, `kiss.B@${u}`);
    }
    poseKiss(figA, figB, baseA, baseB, 0.6);

    // Comfort pat
    for (const u of [0, 1]) {
      const r = poseComfortPat(figA, figB, baseA, baseB, u);
      comparePosesClose(r.poseG, baseA, 1e-9, `pat.G@${u}`);
      comparePosesClose(r.poseR, baseB, 1e-9, `pat.R@${u}`);
    }
    poseComfortPat(figA, figB, baseA, baseB, 0.5);

    // Glass toast (verify glassA/glassB transforms NOT mutated by pure poseGlassToast)
    const glassA = createTumbler(K, stage, { name: 'PureGlassA', x: -1, y: 0.8, z: 0 });
    const glassB = createTumbler(K, stage, { name: 'PureGlassB', x: 1, y: 0.8, z: 0 });
    const gAPosBefore = glassA.position.toArray();
    const gBPosBefore = glassB.position.toArray();
    for (const u of [0, 0.45, 1]) {
      const r = poseGlassToast(figA, figB, baseA, baseB, glassA, glassB, u);
      if (u === 0 || u === 1) {
        comparePosesClose(r.poseA, baseA, 1e-9, `toast.A@${u}`);
        comparePosesClose(r.poseB, baseB, 1e-9, `toast.B@${u}`);
      }
      assert.deepEqual(glassA.position.toArray(), gAPosBefore, 'poseGlassToast mutated glassA');
      assert.deepEqual(glassB.position.toArray(), gBPosBefore, 'poseGlassToast mutated glassB');
    }

    // Rest head on instrument
    const guitar = createParlorGuitar(K, stage, { name: 'PureGuitar', x: 0, y: 0.55, z: 0.25, held: true });
    for (const u of [0, 1]) {
      const r = poseRestHeadOnInstrument(figA, baseA, guitar, u, { mode: 'headstock' });
      comparePosesClose(r, baseA, 1e-9, `restHead@${u}`);
    }
    poseRestHeadOnInstrument(figA, baseA, guitar, 0.5, { mode: 'headstock' });

    assert.equal(JSON.stringify(baseA), snapA, 'baseA mutated by interactions');
    assert.equal(JSON.stringify(baseB), snapB, 'baseB mutated by interactions');
  });

  // ── 3. Expressive Distinctness, Lead/Follow Order & Asymmetry ────────────
  console.log('\n3. Expressive Distinctness, Lead/Follow Timing & Natural Asymmetry');

  test('Surprise: fast recoil (dz < -0.02), chestLift > +0.015, head back <= -0.12, distal-first lead, asymmetric palms', () => {
    const { K, stage } = makeStage();
    const fig = createFigure(K, stage, { name: 'SurpriseFig', height: 1.74 });
    const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });

    const pMid = poseSurprise(fig, base, 0.45);
    assert.ok(pMid.hips.dz < -0.02, `Expected surprise hips.dz < -0.02, got ${pMid.hips.dz}`);
    assert.ok(pMid.chestLift > 0.015, `Expected surprise chestLift > 0.015, got ${pMid.chestLift}`);
    assert.ok(pMid.head.pitch <= -0.12, `Expected surprise head.pitch <= -0.12, got ${pMid.head.pitch}`);
    // Asymmetric hand heights (never robotic mirror symmetry)
    assert.ok(Math.abs(pMid.hands[0].pos[1] - pMid.hands[1].pos[1]) > 0.015, 'Expected asymmetric hand heights in surprise');

    // Distal-first orienting order: at t = 60 ms (u = 0.06 / 2.2 = 0.0273), head moves while hands haven't started (delay 120 ms)
    const pEarly = poseSurprise(fig, base, 0.06 / 2.2, { duration: 2.2 });
    assert.ok(Math.abs(pEarly.head.pitch - base.head.pitch) > 1e-4, 'Distal-first: head should lead at 60 ms');
    const handDisp = Math.hypot(
      pEarly.hands[0].pos[0] - base.hands[0].pos[0],
      pEarly.hands[0].pos[1] - base.hands[0].pos[1],
      pEarly.hands[0].pos[2] - base.hands[0].pos[2],
    );
    assert.ok(handDisp < 1e-6, `Distal-first: hand should lag at 60 ms (delay 120 ms), got disp=${handDisp}`);
  });

  test('Anger: forward lean (spine.pitch > +0.12), lowered shoulders, fist, proximal-first lead', () => {
    const { K, stage } = makeStage();
    const fig = createFigure(K, stage, { name: 'AngerFig', height: 1.74 });
    const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });

    const pMid = poseAnger(fig, base, 0.48, { dominantHand: 'right' });
    assert.ok(pMid.spine.pitch > 0.12, `Expected anger spine.pitch > 0.12, got ${pMid.spine.pitch}`);
    assert.ok(pMid.chestLift < 0, `Expected anger lowered tensed chestLift < 0, got ${pMid.chestLift}`);
    assert.ok(pMid.shoulders[0].elev < 0, 'Expected lowered tensed shoulders');
    assert.ok(pMid.hands[0].shape.curl >= 1.35, `Expected clenched fist curl >= 1.35, got ${pMid.hands[0].shape.curl}`);

    // Proximal-first effort order: at t = 50 ms (u = 0.05 / 2.6), pelvis/hips moves while hand hasn't begun active lift/curl (delay 100 ms)
    const pEarly = poseAnger(fig, base, 0.05 / 2.6, { duration: 2.6, dominantHand: 'right' });
    assert.ok(Math.abs(pEarly.hips.dz - base.hips.dz) > 1e-5, 'Proximal-first: pelvis should lead at 50 ms');
    assert.ok(
      Math.abs(pEarly.hands[0].shape.curl - base.hands[0].shape.curl) < 1e-6 &&
      Math.abs(pEarly.hands[0].swivel - base.hands[0].swivel) < 1e-6,
      'Proximal-first: hand strike should lag at 50 ms (delay 100 ms)',
    );
  });

  test('Explain (rhetoric): true supinated open palms (roll < -2.35) & natural asymmetry', () => {
    const { K, stage } = makeStage();
    const fig = createFigure(K, stage, { name: 'RhetoricFig', height: 1.74 });
    const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });

    const pMid = poseRhetoric(fig, base, 0.45, { dominantHand: 'right' });
    assert.ok(pMid.hands[0].roll < -2.35 && pMid.hands[0].roll > -3.05, `Expected supinated roll in (-3.05, -2.35), got ${pMid.hands[0].roll}`);
    assert.ok(Math.abs(pMid.hands[0].pos[1] - pMid.hands[1].pos[1]) > 0.015, 'Expected asymmetric framing hands');
  });

  test('Laugh: >= 3 rhythmic thoracic pitch & chestLift sign reversals during hold (~5 Hz)', () => {
    const { K, stage } = makeStage();
    const fig = createFigure(K, stage, { name: 'LaughFig', height: 1.74 });
    const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });

    const samples = [];
    for (let i = 0; i <= 80; i++) {
      const u = 0.22 + (0.52 * i) / 80;
      samples.push(poseLaugh(fig, base, u, { duration: 2.8 }));
    }
    let pitchReversals = 0;
    let chestReversals = 0;
    let prevDP = 0;
    let prevDC = 0;
    for (let i = 1; i < samples.length; i++) {
      const dp = samples[i].spine.pitch - samples[i - 1].spine.pitch;
      const dc = samples[i].chestLift - samples[i - 1].chestLift;
      if (Math.abs(dp) > 1e-5) {
        if (prevDP !== 0 && dp * prevDP < 0) pitchReversals++;
        prevDP = dp;
      }
      if (Math.abs(dc) > 1e-6) {
        if (prevDC !== 0 && dc * prevDC < 0) chestReversals++;
        prevDC = dc;
      }
    }
    assert.ok(pitchReversals >= 3, `Expected >= 3 thoracic pitch sign reversals in laugh, got ${pitchReversals}`);
    assert.ok(chestReversals >= 3, `Expected >= 3 chestLift sign reversals in laugh, got ${chestReversals}`);
  });

  test('Grief sigh: deep inhale peaks before slump (u_inhale < u_slump) + brow variant >= 2 mm outside skull', () => {
    const { K, stage } = makeStage();
    const fig = createFigure(K, stage, { name: 'GriefFig', height: 1.74 });
    const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });

    let maxChest = -Infinity, uInhale = 0;
    let maxSlump = -Infinity, uSlump = 0;
    let minSkullClr = Infinity;

    for (let i = 1; i < 60; i++) {
      const u = i / 60;
      const p = poseGriefSigh(fig, base, u, { variant: 'brow' });
      if (p.chestLift > maxChest) { maxChest = p.chestLift; uInhale = u; }
      if (p.spine.pitch > maxSlump) { maxSlump = p.spine.pitch; uSlump = u; }
      fig.applyPose(p);
      fig.root.updateMatrixWorld(true);
      const clrGrasp = liveSkullSignedDist(fig.state.hands[0].grasp, fig);
      const clrWrist = liveSkullSignedDist(fig.state.hands[0].wrist, fig);
      minSkullClr = Math.min(minSkullClr, clrGrasp, clrWrist);
    }
    assert.ok(uInhale < uSlump, `Expected u_inhale (${uInhale.toFixed(2)}) < u_slump (${uSlump.toFixed(2)})`);
    assert.ok(maxChest > 0.015, `Expected deep inhale chestLift > 0.015, got ${maxChest}`);
    assert.ok(maxSlump > 0.12, `Expected slumped spine.pitch > 0.12, got ${maxSlump}`);
    assert.ok(minSkullClr >= 0.002, `Expected grief_sigh brow hand >= 2 mm outside skull, got ${(minSkullClr * 1000).toFixed(2)} mm`);
  });

  test('Shrug: palms supinated outward (roll < -2.4), chestLift > +0.015, asymmetric shoulders', () => {
    const { K, stage } = makeStage();
    const fig = createFigure(K, stage, { name: 'ShrugFig', height: 1.74 });
    const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    const pMid = poseShrug(fig, base, 0.5);
    assert.ok(pMid.hands[0].roll < -2.4, `Expected dom shrug roll < -2.4, got ${pMid.hands[0].roll}`);
    assert.ok(pMid.chestLift > 0.015, `Expected shrug chestLift > 0.015, got ${pMid.chestLift}`);
    assert.ok(pMid.shoulders[0].elev > 0.01 && pMid.shoulders[1].elev > 0.005, 'Expected elevated shoulders');
    assert.ok(Math.abs(pMid.shoulders[0].elev - pMid.shoulders[1].elev) > 0.002, 'Expected asymmetric shoulder elevation');
  });

  test('Beckon (distal-first + supinated curl) & Dismiss (outward wave + gaze away)', () => {
    const { K, stage } = makeStage();
    const fig = createFigure(K, stage, { name: 'SocialFig', height: 1.74 });
    const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });

    const bEarly = poseBeckon(fig, base, 0.05 / 2.4, { duration: 2.4 });
    assert.ok(Math.abs(bEarly.head.yaw - base.head.yaw) > 1e-4, 'Beckon distal-first: head leads');
    const bMid = poseBeckon(fig, base, 0.5);
    assert.ok(bMid.hands[0].roll < -2.35, `Expected beckon supinated palm roll < -2.35, got ${bMid.hands[0].roll}`);

    const dStart = poseDismiss(fig, base, 0.30, { dominantHand: 'right' });
    const dEnd = poseDismiss(fig, base, 0.68, { dominantHand: 'right' });
    // Right hand (-X) sweeps further outward (-X decreases)
    assert.ok(dEnd.hands[0].pos[0] < dStart.hands[0].pos[0] - 0.08, 'Expected dismiss outward forearm sweep');
    assert.ok(dEnd.head.yaw > 0.08, 'Expected dismiss head turning away from right hand');
  });

  // ── 4. Zero-Clipping Interpersonal & Prop Interactions (C1, C2, C3) ──────
  console.log('\n4. Anti-Clipping Interactions (Symmetric + 1.56/1.88 + 1.52/1.95 + Seated/Standing)');

  test('poseHug: zero chest/skull/elbow clipping across C1 (1.74+1.74) & C2 (1.56+1.88 & 1.52+1.95 rotated/offset)', () => {
    const hugPairs = [
      { label: 'C1 1.74+1.74', hA: 1.74, hB: 1.74, dist: 0.54, origin: [0, 0, 0], yaw: 0 },
      { label: 'C2 1.56+1.88 rot', hA: 1.56, hB: 1.88, dist: 0.54, origin: [2.4, 0.18, -1.7], yaw: 0.68 },
      { label: 'C2 1.52+1.95 rot', hA: 1.52, hB: 1.95, dist: 0.54, origin: [-1.5, 0.05, 2.2], yaw: -1.12 },
    ];
    for (const cfg of hugPairs) {
      const { K, stage } = makeStage();
      const { figA, figB, baseA, baseB } = makeFacingPair(K, stage, cfg);
      const minChestReq = TORSO_AZ * (figA.dims.scale + figB.dims.scale) + 0.015;
      const minHeadReq = HEAD_MEAN_R * (figA.dims.scale + figB.dims.scale) + 0.010;

      const { rep, maxLumbarYaw } = probeClip([figA, figB], 210, (u) => {
        const res = poseHug(figA, figB, baseA, baseB, u);
        figA.applyPose(res.poseA);
        figB.applyPose(res.poseB);
        figA.root.updateMatrixWorld(true);
        figB.root.updateMatrixWorld(true);

        const cA = liveChestStage(figA);
        const cB = liveChestStage(figB);
        const chestXZ = Math.hypot(cB.x - cA.x, cB.z - cA.z);
        assert.ok(chestXZ >= minChestReq - 1e-4, `${cfg.label} u=${u.toFixed(2)}: chestXZ=${chestXZ.toFixed(4)} < ${minChestReq.toFixed(4)}`);

        const hA = liveHeadCenterStage(figA);
        const hB = liveHeadCenterStage(figB);
        const headD = hA.distanceTo(hB);
        assert.ok(headD >= minHeadReq - 1e-4, `${cfg.label} u=${u.toFixed(2)}: headDist=${headD.toFixed(4)} < ${minHeadReq.toFixed(4)}`);

        // Verify ALL 4 elbows stay strictly outside partner's torso ellipse!
        for (let i = 0; i < 2; i++) {
          const qA = liveTorsoEllipseQ(figA.state.hands[i].elbow, figB);
          const qB = liveTorsoEllipseQ(figB.state.hands[i].elbow, figA);
          assert.ok(qA >= 0.99, `${cfg.label} u=${u.toFixed(2)}: figA elbow[${i}] clipped figB torso (q=${qA.toFixed(3)})`);
          assert.ok(qB >= 0.99, `${cfg.label} u=${u.toFixed(2)}: figB elbow[${i}] clipped figA torso (q=${qB.toFixed(3)})`);
        }

        // At peak embrace, verify back-ellipse hand targets >= 6 cm from spine midline
        if (Math.abs(u - 0.50) < 0.01) {
          for (let i = 0; i < 2; i++) {
            const mA = liveBackMidlineDist(figA.state.hands[i].grasp, figB);
            const mB = liveBackMidlineDist(figB.state.hands[i].grasp, figA);
            assert.ok(mA >= 0.058, `${cfg.label}: figA hand[${i}] too close to figB spine midline (${(mA * 100).toFixed(1)} cm)`);
            assert.ok(mB >= 0.058, `${cfg.label}: figB hand[${i}] too close to figA spine midline (${(mB * 100).toFixed(1)} cm)`);
          }
          if (Math.abs(cfg.hA - cfg.hB) > 0.08) {
            assert.deepEqual(res.contacts.wrapB, ['over', 'over'], `${cfg.label}: taller partner goes over shoulders`);
            assert.deepEqual(res.contacts.wrapA, ['under', 'under'], `${cfg.label}: shorter partner goes around waist`);
          } else {
            assert.deepEqual(res.contacts.wrapA, ['over', 'under'], `${cfg.label}: symmetric 1-over/1-under`);
          }
        }
      });

      assert.ok(rep.ok, `${cfg.label} hug motion probe failed: ${JSON.stringify(rep.violations)}`);
      assert.ok(rep.armDegPerFrame <= 4.0, `${cfg.label} hug armDeg=${rep.armDegPerFrame}`);
      assert.ok(rep.footSkate <= 0.002, `${cfg.label} hug skate=${rep.footSkate}`);
      assert.ok(rep.soleErr <= 0.002, `${cfg.label} hug soleErr=${rep.soleErr}`);
      assert.ok(rep.residual <= 0.001, `${cfg.label} hug residual=${rep.residual}`);
      assert.ok(maxLumbarYaw <= LUMBAR_YAW_LIMIT, `${cfg.label} hug lumbar yaw exceeded 8 deg`);
    }
  });

  test('poseKiss: lip <= 6 mm, skull >= 0.100*(sA+sB), chest >= dA+dB+0.025 across C1 & C2 (1.56+1.88 & 1.52+1.95)', () => {
    const kissPairs = [
      { label: 'C1 1.74+1.74', hA: 1.74, hB: 1.74, dist: 0.56, origin: [0, 0, 0], yaw: 0 },
      { label: 'C2 1.56+1.88 rot', hA: 1.56, hB: 1.88, dist: 0.56, origin: [1.8, 0.12, -2.1], yaw: 0.92 },
      { label: 'C2 1.52+1.95 rot', hA: 1.52, hB: 1.95, dist: 0.56, origin: [-2.1, 0.25, 1.4], yaw: -0.54 },
    ];
    for (const cfg of kissPairs) {
      const { K, stage } = makeStage();
      const { figA, figB, baseA, baseB } = makeFacingPair(K, stage, cfg);
      const minChestReq = TORSO_AZ * (figA.dims.scale + figB.dims.scale) + 0.025;
      const minSkullReq = 0.100 * (figA.dims.scale + figB.dims.scale);

      const { rep, maxLumbarYaw } = probeClip([figA, figB], 210, (u) => {
        const res = poseKiss(figA, figB, baseA, baseB, u);
        figA.applyPose(res.poseA);
        figB.applyPose(res.poseB);
        figA.root.updateMatrixWorld(true);
        figB.root.updateMatrixWorld(true);

        const cA = liveChestStage(figA);
        const cB = liveChestStage(figB);
        const chestXZ = Math.hypot(cB.x - cA.x, cB.z - cA.z);
        assert.ok(chestXZ >= minChestReq - 1e-4, `${cfg.label} u=${u.toFixed(2)}: chestXZ=${chestXZ.toFixed(4)} < ${minChestReq.toFixed(4)}`);

        if (Math.abs(u - 0.60) < 0.008) {
          const lipDist = liveLipStage(figA).distanceTo(liveLipStage(figB));
          const skullDist = liveHeadCenterStage(figA).distanceTo(liveHeadCenterStage(figB));
          const cheekClr = liveSkullSignedDist(figA.state.hands[0].grasp, figB);
          assert.ok(lipDist <= 0.006, `${cfg.label} kiss@0.60: lipDist=${(lipDist * 1000).toFixed(2)} mm > 6 mm`);
          assert.ok(skullDist >= minSkullReq - 1e-4, `${cfg.label} kiss@0.60: skullDist=${(skullDist * 1000).toFixed(2)} mm < ${(minSkullReq * 1000).toFixed(2)} mm`);
          assert.ok(cheekClr >= 0.008, `${cfg.label} kiss@0.60: cheek hand clipped skull (${(cheekClr * 1000).toFixed(2)} mm)`);
          assert.ok(Math.sign(res.poseA.head.yaw) === Math.sign(res.poseB.head.yaw) && Math.abs(res.poseA.head.yaw) >= 0.22, 'Same-sign local yaw for opposite world tilt');
          assert.ok(Math.sign(res.poseA.head.roll) === Math.sign(res.poseB.head.roll) && Math.abs(res.poseA.head.roll) >= 0.20, 'Same-sign local roll (~14 deg) for opposite world tilt');
        }
      });

      assert.ok(rep.ok, `${cfg.label} kiss motion probe failed: ${JSON.stringify(rep.violations)}`);
      assert.ok(rep.armDegPerFrame <= 4.0, `${cfg.label} kiss armDeg=${rep.armDegPerFrame}`);
      assert.ok(rep.footSkate <= 0.002, `${cfg.label} kiss skate=${rep.footSkate}`);
      assert.ok(rep.residual <= 0.001, `${cfg.label} kiss residual=${rep.residual}`);
      assert.ok(maxLumbarYaw <= LUMBAR_YAW_LIMIT, `${cfg.label} kiss lumbar yaw exceeded 8 deg`);
    }
  });

  test('poseRestHeadOnInstrument: C3 seated guitarist 1.68 m (upper_bout) AND upright (headstock) zero-clip + breathing lock', () => {
    // 1. Seated guitarist 1.68 m resting cheek on parlor guitar 'upper_bout'
    {
      const { K, stage } = makeStage();
      const r = { x: 0.4, y: 0.0, z: -0.3, yaw: 0.35 };
      const fig = createFigure(K, stage, { name: 'GuitaristSeated', height: 1.68, ...r });
      const base = fig.restPose(r, { posture: 'seated', seatHeight: 0.45 });
      fig.applyPose(base);

      // Parlor guitar cradled upright-diagonally across seated lap (neck angled left/up)
      const fx = Math.sin(r.yaw), fz = Math.cos(r.yaw);
      const lx = Math.cos(r.yaw), lz = -Math.sin(r.yaw);
      const guitar = createParlorGuitar(K, stage, {
        name: 'ParlorUpperBout',
        held: true,
        x: r.x + fx * 0.24 + lx * 0.06,
        y: 0.78,
        z: r.z + fz * 0.24 + lz * 0.06,
        yaw: r.yaw,
      });
      guitar.rotation.z = 0.58; // Tilt neck toward guitarist's left so upper bout sits below right cheek
      guitar.updateMatrixWorld(true);

      let peakContactDist = Infinity;
      let minSignedDist = Infinity;
      let holdHeadMinY = Infinity, holdHeadMaxY = -Infinity;

      const { rep, maxLumbarYaw } = probeClip([fig], 180, (u) => {
        const p = poseRestHeadOnInstrument(fig, base, guitar, u, { mode: 'upper_bout' });
        fig.applyPose(p);
        fig.root.updateMatrixWorld(true);

        if (u > 0.02 && u < 0.98) {
          assert.ok(p.contacts.signedDist >= -1e-5, `upper_bout u=${u.toFixed(2)}: skull clipped soundbox (signedDist=${p.contacts.signedDist})`);
          minSignedDist = Math.min(minSignedDist, p.contacts.signedDist);
        }
        if (u >= 0.40 && u <= 0.66) {
          peakContactDist = Math.min(peakContactDist, p.contacts.contactDist);
          assert.ok(p.contacts.contactDist <= 0.0035, `upper_bout u=${u.toFixed(2)}: contactDist=${(p.contacts.contactDist * 1000).toFixed(2)} mm > 3.5 mm`);
          // Verify cervical-heavy spineDistribution (>= 50% of pitch)
          const totP = Math.abs(p.spineDistribution.lumbar.pitch) + Math.abs(p.spineDistribution.thoracic.pitch) + Math.abs(p.spineDistribution.cervical.pitch);
          if (totP > 0.05) {
            const cervShare = Math.abs(p.spineDistribution.cervical.pitch) / totP;
            assert.ok(cervShare >= 0.50 - 1e-4, `Expected cervical pitch share >= 0.50, got ${cervShare.toFixed(3)}`);
          }
          // Verify breathing contact-lock formula
          const expectedLock = -p.contacts.breathChestLift / (0.30 * fig.dims.scale);
          assert.ok(Math.abs(p.contacts.breathPitchLock - expectedLock) < 1e-9, 'Breathing contact-lock formula mismatch');
          const hy = liveHeadCenterStage(fig).y;
          holdHeadMinY = Math.min(holdHeadMinY, hy);
          holdHeadMaxY = Math.max(holdHeadMaxY, hy);
        }
      });

      assert.ok(peakContactDist >= 0 && peakContactDist <= 0.0035, `upper_bout peakContactDist=${peakContactDist}`);
      assert.ok(minSignedDist >= -1e-5, `upper_bout minSignedDist=${minSignedDist}`);
      assert.ok(holdHeadMaxY - holdHeadMinY < 0.010, `Breathing contact-lock failed: head drifted ${((holdHeadMaxY - holdHeadMinY) * 1000).toFixed(1)} mm`);
      assert.ok(rep.ok, `upper_bout motion probe failed: ${JSON.stringify(rep.violations)}`);
      assert.ok(maxLumbarYaw <= LUMBAR_YAW_LIMIT, 'upper_bout lumbar yaw exceeded 8 deg');
    }

    // 2. Upright parlor guitar 'headstock' mode (standing figure resting temple against raised headstock)
    {
      const { K, stage } = makeStage();
      const r = { x: -0.6, y: 0.0, z: 0.5, yaw: -0.4 };
      const fig = createFigure(K, stage, { name: 'GuitaristUpright', height: 1.72, ...r });
      const base = fig.restPose(r);
      fig.applyPose(base);
      const fx = Math.sin(r.yaw), fz = Math.cos(r.yaw);
      const guitar = createParlorGuitar(K, stage, {
        name: 'ParlorHeadstock',
        held: false,
        x: r.x + fx * 0.30,
        y: 0.42, // Resting on stool/stand so headstock is at upper-chest/chin height (~1.30 m)
        z: r.z + fz * 0.30,
        yaw: r.yaw + Math.PI,
      });
      guitar.updateMatrixWorld(true);

      const { rep, maxLumbarYaw } = probeClip([fig], 180, (u) => {
        const p = poseRestHeadOnInstrument(fig, base, guitar, u, { mode: 'headstock' });
        fig.applyPose(p);
        fig.root.updateMatrixWorld(true);
        if (u > 0.02 && u < 0.98) {
          assert.ok(p.contacts.signedDist >= -1e-5, `headstock u=${u.toFixed(2)}: signedDist=${p.contacts.signedDist}`);
        }
        if (Math.abs(u - 0.52) < 0.01) {
          assert.ok(p.contacts.contactDist <= 0.0035, `headstock@0.52: contactDist=${(p.contacts.contactDist * 1000).toFixed(2)} mm > 3.5 mm`);
        }
      });
      assert.ok(rep.ok, `headstock motion probe failed: ${JSON.stringify(rep.violations)}`);
      assert.ok(maxLumbarYaw <= LUMBAR_YAW_LIMIT, 'headstock lumbar yaw exceeded 8 deg');
    }

    // 3. Generic prop anchor mode (verify zero clipping & tight contact on non-instrument prop)
    {
      const { K, stage } = makeStage();
      const fig = createFigure(K, stage, { name: 'GenericRestFig', height: 1.62 });
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const propBox = K.box(stage, K.m.oak, 0, 1.38, 0.30, 0.22, 0.14, 0.16);
      stage.updateMatrixWorld(true);
      const p = poseRestHeadOnInstrument(fig, base, propBox, 0.52);
      assert.ok(p.contacts.signedDist >= -1e-5, `generic prop signedDist=${p.contacts.signedDist}`);
      assert.ok(p.contacts.contactDist <= 0.0035, `generic prop contactDist=${(p.contacts.contactDist * 1000).toFixed(2)} mm > 3.5 mm`);
    }
  });

  test('poseGlassToast & applyGlassToast: rim gap <= 5 mm at u=0.45, horiz >= rA+rB+0.001 all u, grip slip <= 1.5 mm', () => {
    const toastCases = [
      { label: 'C1 standing 1.74+1.74', hA: 1.74, hB: 1.74, dist: 0.92, origin: [0, 0, 0], yaw: 0 },
      { label: 'C2 asym 1.56+1.88 rot', hA: 1.56, hB: 1.88, dist: 0.92, origin: [1.5, 0.1, -1.2], yaw: 0.72 },
      { label: 'C3 seated+standing', hA: 1.62, hB: 1.78, dist: 0.86, origin: [-0.8, 0, 0.9], yaw: -0.35, seatedA: true, seatedB: false },
    ];
    for (const cfg of toastCases) {
      const { K, stage } = makeStage();
      const { figA, figB, baseA, baseB } = makeFacingPair(K, stage, cfg);
      const glassA = createTumbler(K, stage, { name: `GlassA_${cfg.label}`, held: true });
      const glassB = createTumbler(K, stage, { name: `GlassB_${cfg.label}`, held: true });
      const minHoriz = 0.044 + 0.044 + 0.001;

      const { rep, maxLumbarYaw } = probeClip([figA, figB], 180, (u) => {
        const res = applyGlassToast(figA, figB, baseA, baseB, glassA, glassB, u);
        glassA.updateMatrixWorld(true);
        glassB.updateMatrixWorld(true);

        const rimA = new THREE.Vector3();
        const rimB = new THREE.Vector3();
        glassA.userData.anchors.rim.getWorldPosition(rimA);
        glassB.userData.anchors.rim.getWorldPosition(rimB);
        stage.worldToLocal(rimA);
        stage.worldToLocal(rimB);

        const horiz = Math.hypot(rimB.x - rimA.x, rimB.z - rimA.z);
        assert.ok(horiz >= minHoriz - 1e-4, `${cfg.label} u=${u.toFixed(2)}: horiz rim dist=${(horiz * 1000).toFixed(2)} mm < ${(minHoriz * 1000).toFixed(1)} mm`);

        const slipA = measureGripSlip(figA, 0, glassA.userData.anchors.grip);
        const slipB = measureGripSlip(figB, 0, glassB.userData.anchors.grip);
        assert.ok(slipA <= 0.0015, `${cfg.label} u=${u.toFixed(2)}: slipA=${(slipA * 1000).toFixed(2)} mm > 1.5 mm`);
        assert.ok(slipB <= 0.0015, `${cfg.label} u=${u.toFixed(2)}: slipB=${(slipB * 1000).toFixed(2)} mm > 1.5 mm`);

        if (Math.abs(u - 0.45) < 0.008) {
          const rimGap = rimA.distanceTo(rimB) - 0.088;
          assert.ok(rimGap >= 0 && rimGap <= 0.005, `${cfg.label} toast@0.45: rimGap=${(rimGap * 1000).toFixed(2)} mm not in [0, 5] mm`);
        }
        assert.ok(res.contacts && Array.isArray(res.contacts.allow));
      });

      assert.ok(rep.ok, `${cfg.label} toast motion probe failed: ${JSON.stringify(rep.violations)}`);
      assert.ok(rep.armDegPerFrame <= 4.0, `${cfg.label} toast armDeg=${rep.armDegPerFrame}`);
      assert.ok(rep.gripSlip <= 0.0015, `${cfg.label} toast gripSlip=${rep.gripSlip}`);
      assert.ok(maxLumbarYaw <= LUMBAR_YAW_LIMIT, `${cfg.label} toast lumbar yaw exceeded 8 deg`);
    }
  });

  test('poseComfortPat: palm 0–28 mm outside deltoid with >= 2 pats + receiver gaze (C1, C2 1.52+1.95, C3 seated+standing)', () => {
    const patCases = [
      { label: 'C1 1.74+1.74', hA: 1.74, hB: 1.74, dist: 0.62, origin: [0, 0, 0], yaw: 0 },
      { label: 'C2 1.52+1.95 rot', hA: 1.95, hB: 1.52, dist: 0.60, origin: [1.4, 0.1, 1.8], yaw: 1.05 },
      { label: 'C3 standing->seated', hA: 1.74, hB: 1.62, dist: 0.56, origin: [-0.9, 0, -0.7], yaw: -0.6, seatedA: false, seatedB: true },
    ];
    for (const cfg of patCases) {
      const { K, stage } = makeStage();
      const { figA: giver, figB: receiver, baseA: baseG, baseB: baseR } = makeFacingPair(K, stage, cfg);
      const deltoidR = 0.062 * (0.94 + 0.06 * receiver.build) * receiver.dims.scale;
      const holdGaps = [];
      let receiverTurned = false;

      const { rep, maxLumbarYaw } = probeClip([giver, receiver], 180, (u) => {
        const res = poseComfortPat(giver, receiver, baseG, baseR, u, { hand: 0 });
        giver.applyPose(res.poseG);
        receiver.applyPose(res.poseR);
        giver.root.updateMatrixWorld(true);
        receiver.root.updateMatrixWorld(true);

        const targetSh = receiver.state.hands[res.contacts.targetShoulder ?? 1].shoulder;
        const palm = giver.state.hands[0].grasp;
        const gap = palm.distanceTo(targetSh) - deltoidR;
        if (u > 0.02 && u < 0.98) {
          assert.ok(gap >= -1e-4, `${cfg.label} u=${u.toFixed(2)}: giver palm penetrated deltoid (gap=${(gap * 1000).toFixed(2)} mm)`);
        }
        if (u >= 0.36 && u <= 0.64) {
          assert.ok(gap >= 0 && gap <= 0.028, `${cfg.label} u=${u.toFixed(2)}: hold deltoid gap=${(gap * 1000).toFixed(2)} mm not in [0, 28] mm`);
          holdGaps.push(gap);
        }
        if (Math.abs(u - 0.50) < 0.01) {
          const yawDelta = Math.abs((res.poseR.head.yaw - baseR.head.yaw) + (res.poseR.spine.yaw - baseR.spine.yaw));
          const pitchDelta = Math.abs(res.poseR.head.pitch - baseR.head.pitch);
          if (yawDelta > 0.04 || pitchDelta > 0.04) receiverTurned = true;
        }
      });

      // Count pat troughs (local minima in holdGaps -> >= 2 rhythmic pats!)
      let minima = 0;
      for (let i = 1; i < holdGaps.length - 1; i++) {
        if (holdGaps[i] <= holdGaps[i - 1] && holdGaps[i] < holdGaps[i + 1]) minima++;
      }
      assert.ok(minima >= 2, `${cfg.label}: expected >= 2 rhythmic pats in hold, got ${minima} troughs`);
      assert.ok(receiverTurned, `${cfg.label}: expected receiver to turn gaze toward giver`);
      assert.ok(rep.ok, `${cfg.label} comfort_pat motion probe failed: ${JSON.stringify(rep.violations)}`);
      assert.ok(maxLumbarYaw <= LUMBAR_YAW_LIMIT, `${cfg.label} comfort_pat lumbar yaw exceeded 8 deg`);
    }
  });

  // ── 5. 60 fps Motion Probe Across ALL 8 Solo Gestures & ALL 3 Conditions ─
  console.log('\n5. 60 fps Biomechanical Motion Probe Across ALL 8 Solo Gestures (C1, C2, C3)');

  test('All 8 solo gestures pass createMotionProbe (armDeg <= 4, skate <= 2mm, soleErr <= 2mm, residual <= 1mm, lumbar yaw <= 8 deg) in C1, C2, C3', () => {
    const conditions = [
      { label: 'C1 stand 1.74m', height: 1.74, root: { x: 0, y: 0, z: 0, yaw: 0 }, seated: false, opts: { dominantHand: 'right' } },
      { label: 'C2 rot/offset 1.88m', height: 1.88, root: { x: 2.1, y: 0.14, z: -1.4, yaw: 0.78 }, seated: false, opts: { dominantHand: 'right' } },
      { label: 'C3 seated desk 1.62m left-dom', height: 1.62, root: { x: -0.8, y: 0, z: 0.5, yaw: -0.45 }, seated: true, opts: { dominantHand: 'left', deskY: 0.74 } },
    ];
    for (const cond of conditions) {
      const { K, stage } = makeStage();
      const fig = createFigure(K, stage, { name: `Probe_${cond.label}`, height: cond.height, ...cond.root });
      const base = fig.restPose(cond.root, cond.seated ? { posture: 'seated', seatHeight: 0.45 } : {});
      if (cond.seated && cond.opts.deskY != null) {
        const s = fig.dims.scale;
        const sn = Math.sin(cond.root.yaw), cs = Math.cos(cond.root.yaw);
        for (let i = 0; i < 2; i++) {
          const sd = i ? 1 : -1;
          base.hands[i].pos = [
            cond.root.x + sd * 0.20 * s * cs + 0.32 * s * sn,
            cond.opts.deskY + 0.002,
            cond.root.z - sd * 0.20 * s * sn + 0.32 * s * cs,
          ];
          base.hands[i].floor = cond.opts.deskY + 0.032 * s;
        }
      }

      for (const kind of EMOTIONAL_GESTURES) {
        const frames = 180;
        const extra = kind === 'grief_sigh' ? { ...cond.opts, variant: 'brow' } : cond.opts;
        const { rep, maxLumbarYaw } = probeClip([fig], frames, (u) => {
          const p = poseEmotionalGesture(fig, base, kind, u, extra);
          fig.applyPose(p);
        });
        assert.ok(rep.ok, `${cond.label} / ${kind} probe failed: ${JSON.stringify(rep.violations)}`);
        assert.ok(rep.armDegPerFrame <= 4.0, `${cond.label} / ${kind} armDeg=${rep.armDegPerFrame.toFixed(2)}`);
        assert.ok(rep.footSkate <= 0.002, `${cond.label} / ${kind} skate=${rep.footSkate}`);
        assert.ok(rep.soleErr <= 0.002, `${cond.label} / ${kind} soleErr=${rep.soleErr}`);
        assert.ok(rep.residual <= 0.001, `${cond.label} / ${kind} residual=${rep.residual}`);
        assert.ok(maxLumbarYaw <= LUMBAR_YAW_LIMIT, `${cond.label} / ${kind} lumbar yaw=${(maxLumbarYaw / DEG).toFixed(2)} deg`);
      }
    }
  });

  // ── 6. 3-Order Bit-Exact FNV-1a Seek Parity & Throughput Benchmark ───────
  console.log('\n6. 3-Order Bit-Exact FNV-1a Seek Parity & Throughput');

  test('3-Order Forward / Reverse / LCG-1729 Shuffled bit-exact FNV-1a seek parity across solo + interactions', () => {
    const { K, stage } = makeStage();
    const { figA, figB, baseA, baseB } = makeFacingPair(K, stage, { hA: 1.56, hB: 1.88, dist: 0.56, origin: [0.5, 0, -0.4], yaw: 0.3 });
    const glassA = createTumbler(K, stage, { name: 'SeekGlassA', held: true });
    const glassB = createTumbler(K, stage, { name: 'SeekGlassB', held: true });
    const guitar = createParlorGuitar(K, stage, { name: 'SeekGuitar', held: true, x: 0.4, y: 0.9, z: -0.2 });

    const us = [0, 0.07, 0.19, 0.33, 0.45, 0.52, 0.60, 0.74, 0.89, 1.0];

    const evalTracks = [
      {
        label: 'solo',
        evalAt: (u) => {
          figA.applyPose(poseEmotionalGesture(figA, baseA, 'explain', u));
          figB.applyPose(poseEmotionalGesture(figB, baseB, 'grief_sigh', u, { variant: 'brow' }));
          return computeSceneSignature(stage);
        },
      },
      {
        label: 'hug',
        evalAt: (u) => {
          const r = poseHug(figA, figB, baseA, baseB, u);
          figA.applyPose(r.poseA);
          figB.applyPose(r.poseB);
          return computeSceneSignature(stage);
        },
      },
      {
        label: 'kiss',
        evalAt: (u) => {
          const r = poseKiss(figA, figB, baseA, baseB, u);
          figA.applyPose(r.poseA);
          figB.applyPose(r.poseB);
          return computeSceneSignature(stage);
        },
      },
      {
        label: 'rest_head',
        evalAt: (u) => {
          figA.applyPose(poseRestHeadOnInstrument(figA, baseA, guitar, u, { mode: 'headstock' }));
          figB.applyPose(baseB);
          return computeSceneSignature(stage);
        },
      },
      {
        label: 'glass_toast',
        evalAt: (u) => {
          applyGlassToast(figA, figB, baseA, baseB, glassA, glassB, u);
          return computeSceneSignature(stage);
        },
      },
      {
        label: 'comfort_pat',
        evalAt: (u) => {
          const r = poseComfortPat(figA, figB, baseA, baseB, u);
          figA.applyPose(r.poseG);
          figB.applyPose(r.poseR);
          return computeSceneSignature(stage);
        },
      },
    ];

    for (const tr of evalTracks) {
      const fwd = new Map();
      for (const u of us) fwd.set(u, tr.evalAt(u));
      for (const u of us.slice().reverse()) {
        assert.equal(tr.evalAt(u), fwd.get(u), `${tr.label}: reverse seek mismatch at u=${u}`);
      }
      for (const u of shuffled(us, 1729)) {
        assert.equal(tr.evalAt(u), fwd.get(u), `${tr.label}: shuffled seek mismatch at u=${u}`);
      }
    }
  });

  test('Throughput: 1,000 gesture & interaction evaluations', () => {
    const { K, stage } = makeStage();
    const { figA, figB, baseA, baseB } = makeFacingPair(K, stage, { hA: 1.56, hB: 1.88, dist: 0.56 });
    const glassA = createTumbler(K, stage, { name: 'PerfGlassA', held: true });
    const glassB = createTumbler(K, stage, { name: 'PerfGlassB', held: true });

    // Warmup JIT
    for (let i = 0; i < 40; i++) {
      poseEmotionalGesture(figA, baseA, EMOTIONAL_GESTURES[i % 8], (i + 1) / 41);
      poseHug(figA, figB, baseA, baseB, (i + 1) / 41);
    }

    const thousand = () => { for (let i = 0; i < 1000; i++) {
      const u = ((i % 98) + 1) / 100;
      const m = i % 12;
      if (m < 8) {
        poseEmotionalGesture(figA, baseA, EMOTIONAL_GESTURES[m], u);
      } else if (m === 8) {
        poseHug(figA, figB, baseA, baseB, u);
      } else if (m === 9) {
        poseKiss(figA, figB, baseA, baseB, u);
      } else if (m === 10) {
        poseGlassToast(figA, figB, baseA, baseB, glassA, glassB, u);
      } else {
        poseComfortPat(figA, figB, baseA, baseB, u);
      }
    } };
    console.log(`         ${assertPace('1,000 mixed gesture/interaction evals', thousand, 60)}`);
  });

  // ── 7. Dressed Solo Gestures Under Standard & Relaxed Arm Postures (3 Sizes) ─
  console.log('\n7. Dressed Solo Gestures (Standard & Relaxed Arm Postures Across 3 Heights)');

  const DRESSED_PROFILES = [
    { label: '1.56m shirt', height: 1.56, coat: 'shirt', build: 1.0 },
    { label: '1.72m jacket', height: 1.72, coat: 'jacket', build: 1.0 },
    { label: '1.88m broad overcoat', height: 1.88, coat: 'overcoat', build: 1.12 },
  ];
  const SOLO_CASES = [
    ...EMOTIONAL_GESTURES.map((kind) => ({ label: kind, kind, opts: {} })),
    { label: 'grief_sigh(brow)', kind: 'grief_sigh', opts: { variant: 'brow' } },
  ];

  for (const posture of ['standard', 'relaxed']) {
    for (const prof of DRESSED_PROFILES) {
      test(`solo ${posture} ${prof.label}: all 9 gestures pass exact body, arm posture, motion envelope, hand flips`, () => {
        const { K, stage } = makeStage();
        const fig = createFigure(K, stage, {
          name: `Solo_${posture}_${prof.height}`,
          height: prof.height,
          build: prof.build,
          coat: prof.coat,
          upperBody: 'articulated',
          hands: 'articulated',
          garments: 'continuous',
          armPosture: posture,
        });
        const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
        fig.applyPose(base);
        stage.updateMatrixWorld(true);

        const fps = 60;
        for (const sc of SOLO_CASES) {
          const dur = GESTURE_CATALOG[sc.kind]?.defaultDuration || 2.8;
          const totalFrames = Math.round(dur * fps);
          const evalFrame = (f) => {
            const u = Math.max(0, Math.min(1, f / totalFrames));
            fig.applyPose(poseEmotionalGesture(fig, base, sc.kind, u, { ...sc.opts, duration: dur }));
          };

          const bodyRep = V.auditBodies({
            root: stage,
            figures: [fig],
            evalFrame,
            start: 0,
            end: totalFrames + 1,
            fps,
            stage: 'exact',
            things: false,
          });
          assert.equal(
            bodyRep.ok,
            true,
            `${posture} ${prof.label} ${sc.label} body clip: ${bodyRep.violations.map((v) => v.message).join(' | ')}`,
          );

          const postRep = C.auditArmPosture(fig, evalFrame, 0, totalFrames);
          assert.equal(
            postRep.ok,
            true,
            `${posture} ${prof.label} ${sc.label} arm posture: ${postRep.violations.map((v) => v.message).join(' | ')}`,
          );

          const envRep = V.auditMotionEnvelope([fig], evalFrame, 0, totalFrames);
          assert.equal(
            envRep.ok,
            true,
            `${posture} ${prof.label} ${sc.label} motion envelope: ${envRep.violations.map((v) => v.message).join(' | ')}`,
          );

          const flipRep = V.auditHandFlips([fig], evalFrame, 0, totalFrames);
          assert.equal(
            flipRep.ok,
            true,
            `${posture} ${prof.label} ${sc.label} hand flips: ${flipRep.violations.map((v) => v.message).join(' | ')}`,
          );
        }
      });
    }
  }

  test('Relaxed-arm dressed solo gestures: 3-order bit-exact seek parity', () => {
    const { K, stage } = makeStage();
    const fig = createFigure(K, stage, {
      name: 'RelaxedSeekSolo',
      height: 1.72,
      coat: 'jacket',
      upperBody: 'articulated',
      hands: 'articulated',
      garments: 'continuous',
      armPosture: 'relaxed',
    });
    const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    const us = [0, 0.17, 0.35, 0.5, 0.72, 0.9, 1];
    for (const sc of [
      { kind: 'surprise', opts: {} },
      { kind: 'explain', opts: {} },
      { kind: 'laugh', opts: {} },
      { kind: 'grief_sigh', opts: { variant: 'brow' } },
      { kind: 'dismiss', opts: {} },
    ]) {
      const evalAt = (u) => {
        fig.applyPose(poseEmotionalGesture(fig, base, sc.kind, u, sc.opts));
        return computeSceneSignature(stage);
      };
      const fwd = new Map();
      for (const u of us) fwd.set(u, evalAt(u));
      for (const u of us.slice().reverse()) {
        assert.equal(evalAt(u), fwd.get(u), `relaxed ${sc.kind} reverse seek mismatch at u=${u}`);
      }
      for (const u of shuffled(us, 2029)) {
        assert.equal(evalAt(u), fwd.get(u), `relaxed ${sc.kind} shuffled seek mismatch at u=${u}`);
      }
    }
  });

  if (failed > 0) {
    console.log(`\nGESTURE TEST SUITE FAILED (${failed} / ${passed + failed} tests failed)`);
    process.exit(1);
  }
  console.log(`\nGESTURE TEST SUITE PASSED (${passed}/${passed} tests passed)`);
  return { ok: true, passed, failed };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await runGestureTests();
}
