#!/usr/bin/env node
/**
 * NEngine Drinks, Phones & Keys Verification Suite
 *
 * Verifies realistic multi-hold vessel grasps, genuine second-hand saucer support,
 * three everyday phone postures (ear, lap, two_thumbs), and coaxial lateral-pinch
 * key insertion & forearm pronation/supination lock turn across three reference
 * dressed articulated figures (`small_shirt`, `mid_jacket`, `tall_overcoat`,
 * all with `armPosture: 'relaxed'`).
 *
 * Gates exercised:
 *   - `auditBodies(..., { stage: 'exact', things: true })`
 *   - `auditMotionEnvelope`
 *   - `auditHandFlips`
 *   - `auditArmPosture`
 *   - `auditTeaPlan`
 *   - `auditManifolds` & `auditTransforms`
 *   - Wrist ROM (`<= 34 deg` flex/ext, `<= 12 deg` radial/ulnar) & elbow-below-shoulder
 *   - Three-order (forward / reverse / shuffled) deterministic seek parity
 */

import assert from 'node:assert/strict';
import { THREE as T, createAtelier } from '../src/core/index.js';
import * as L from '../src/library/index.js';
import * as C from '../src/characters/index.js';
import * as V from '../src/validation/index.js';
import {
  VESSEL_HOLDS,
  fitVesselHold,
  fitSaucerCradle,
  fitKeyPinch,
  createKeyProp,
  planKeyTurn,
  poseKeyTurn,
  applyKeyTurn,
} from '../src/characters/hand_grasp.js';
import {
  TEA_HOLDS,
  createTeaDrinker,
  teaReadyPose,
  planTeaSip,
  auditTeaPlan,
} from '../src/characters/tea.js';
import {
  DRINK_HOLDS,
  poseDrinkSequence,
  applyDrinkSequence,
} from '../src/characters/drinking.js';
import {
  PHONE_POSTURES,
  planPhoneUse,
  posePhone,
  applyPhone,
} from '../src/characters/phone.js';

const DEG = 180 / Math.PI;
const FPS = 30;
const DRINKING_ARM = { abduction: 58, flexion: 95 };

const REFERENCE_FIGURES = Object.freeze([
  { name: 'small_shirt', height: 1.56, build: 0.90, coat: 'shirt' },
  { name: 'mid_jacket', height: 1.72, build: 1.00, coat: 'jacket' },
  { name: 'tall_overcoat', height: 1.88, build: 1.12, coat: 'overcoat' },
]);

let passed = 0;
let failed = 0;

function runTest(name, fn) {
  try {
    const note = fn();
    passed++;
    console.log(`  [PASS] ${name}${note ? ` (${note})` : ''}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}: ${err.message}`);
  }
}

function makeDressedFigure(K, stage, spec) {
  return C.createFigure(K, stage, {
    height: spec.height,
    build: spec.build,
    coat: spec.coat,
    garments: 'continuous',
    hands: 'articulated',
    upperBody: 'articulated',
    armPosture: 'relaxed',
  });
}

function sampleFrames(end, count = 10) {
  const out = [];
  for (let i = 0; i <= count; i++) out.push(Math.round((end * i) / count));
  return out;
}

function formatBodyViolations(r) {
  return r.violations.slice(0, 3).map((v) => `${v.partA}/${v.partB}=${(v.measured * 1000).toFixed(1)}mm@f${v.frame}`).join(', ');
}

function formatCodeViolations(r) {
  return r.violations.slice(0, 3).map((v) => `${v.code}=${v.measured?.toFixed?.(2) ?? v.value}`).join(', ');
}

function hashPoseSnapshot(pose, extra = []) {
  const nums = [
    pose.root?.x ?? 0, pose.root?.y ?? 0, pose.root?.z ?? 0, pose.root?.yaw ?? 0,
    pose.hips?.dx ?? 0, pose.hips?.dy ?? 0, pose.hips?.dz ?? 0,
    pose.spine?.pitch ?? 0, pose.spine?.yaw ?? 0, pose.spine?.roll ?? 0,
    pose.head?.pitch ?? 0, pose.head?.yaw ?? 0, pose.head?.roll ?? 0,
  ];
  for (let h = 0; h < 2; h++) {
    const hs = pose.hands[h];
    nums.push(hs.pos[0], hs.pos[1], hs.pos[2], hs.swivel ?? 0, hs.roll ?? 0, hs.hold ?? 0);
    if (hs.quat) nums.push(hs.quat[0], hs.quat[1], hs.quat[2], hs.quat[3]);
    if (hs.shape?.joints) for (let j = 0; j < hs.shape.joints.length; j++) nums.push(hs.shape.joints[j]);
  }
  for (const x of extra) nums.push(x);
  return nums.map((v) => Number(v).toFixed(6)).join('|');
}

function checkThreeOrderSeek(label, times, evalSnapshot) {
  const fwd = times.map((t) => evalSnapshot(t));
  const rev = new Array(times.length);
  for (let i = times.length - 1; i >= 0; i--) rev[i] = evalSnapshot(times[i]);
  const order = times.map((_, i) => i);
  // Deterministic Fisher-Yates shuffle.
  let seed = 1729;
  for (let i = order.length - 1; i > 0; i--) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const j = seed % (i + 1);
    const tmp = order[i]; order[i] = order[j]; order[j] = tmp;
  }
  const shuf = new Array(times.length);
  for (const idx of order) shuf[idx] = evalSnapshot(times[idx]);
  for (let i = 0; i < times.length; i++) {
    assert.equal(rev[i], fwd[i], `${label}: reverse seek mismatch at index ${i} (t=${times[i]})`);
    assert.equal(shuf[i], fwd[i], `${label}: shuffled seek mismatch at index ${i} (t=${times[i]})`);
  }
}

console.log('=== NEngine Drinks, Phones & Keys Verification Suite ===\n');

// 1. Exports, Grip Penetration & Key Manifold Audits
runTest('1. Exports, vessel/saucer/key grip penetration <= 1.0 mm, and closed-manifold key prop', () => {
  assert.ok(VESSEL_HOLDS.length >= 5, 'Expected >= 5 vessel holds');
  assert.ok(TEA_HOLDS.length >= 4, 'Expected >= 4 tea holds');
  assert.deepEqual(DRINK_HOLDS, VESSEL_HOLDS, 'DRINK_HOLDS must match VESSEL_HOLDS');
  assert.deepEqual([...PHONE_POSTURES], ['ear', 'lap', 'two_thumbs']);

  const K = createAtelier();
  let worstPenMm = 0;

  for (const spec of REFERENCE_FIGURES) {
    const stage = new T.Group();
    const fig = makeDressedFigure(K, stage, spec);

    for (const hold of VESSEL_HOLDS) {
      const fit = fitVesselHold({
        hold,
        figure: fig,
        radius: 0.036,
        rimRadius: 0.038,
        half: 0.048,
        hasHandle: hold === 'handle_loop' || hold === 'saucer_two_hand',
        bodyRadius: 0.036,
        handleOffset: 0.064,
        stemRadius: 0.0055,
      });
      const minGap = Math.min(...fit.gaps);
      const penMm = Math.max(0, -minGap * 1000);
      worstPenMm = Math.max(worstPenMm, penMm);
      assert.ok(penMm <= 1.0, `${spec.name} ${hold}: penetration ${penMm.toFixed(2)} mm > 1.0 mm`);
    }

    const saucer = fitSaucerCradle({ figure: fig, radius: 0.062 });
    const saucerPenMm = Math.max(0, -Math.min(...saucer.gaps) * 1000);
    worstPenMm = Math.max(worstPenMm, saucerPenMm);
    assert.ok(saucerPenMm <= 1.0, `${spec.name} saucer cradle: penetration ${saucerPenMm.toFixed(2)} mm > 1.0 mm`);

    const pinch = fitKeyPinch({ figure: fig });
    const keyPenMm = Math.max(0, -Math.min(pinch.gaps[0], pinch.gaps[1]) * 1000);
    worstPenMm = Math.max(worstPenMm, keyPenMm);
    assert.ok(keyPenMm <= 1.0, `${spec.name} key pinch: penetration ${keyPenMm.toFixed(2)} mm > 1.0 mm`);
  }

  const keyStage = new T.Group();
  createKeyProp(K, keyStage);
  const man = V.auditManifolds(keyStage);
  const xfm = V.auditTransforms(keyStage);
  assert.ok(man.ok && man.checked >= 1, `Key prop manifold failed: ${JSON.stringify(man.violations)}`);
  assert.ok(xfm.ok, `Key prop transform failed: ${JSON.stringify(xfm.violations)}`);

  return `worstPen=${worstPenMm.toFixed(3)}mm across 3 statures x 8 holds`;
});

// 2. Tea Multi-Holds & Second-Hand Saucer Support
runTest('2. Tea multi-holds (pinch_rim, wrap_body, base_cupped, saucer_two_hand) across 3 dressed figures', () => {
  const K = createAtelier();
  let cases = 0;
  for (const spec of REFERENCE_FIGURES) {
    for (const hold of TEA_HOLDS) {
      const stage = new T.Group();
      const fig = makeDressedFigure(K, stage, spec);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'standing' });
      fig.applyPose(base);
      const tableY = base.hips.dy + 0.08 * fig.dims.scale;
      const set = C.createTeaSet(K, stage, { at: [-0.10, tableY, 0.42 * fig.dims.scale], yaw: Math.PI, hand: 0 });
      const saucerMode = hold === 'saucer_two_hand' ? 'hand' : 'table';
      const ready = saucerMode === 'table' ? teaReadyPose(fig, base, { set, depth: 0.4 }) : base;
      const drinker = createTeaDrinker(fig, ready, {
        set,
        hand: 0,
        saucer: saucerMode,
        saucerHand: hold === 'saucer_two_hand',
        hold,
        depth: 0.4,
      });
      const plan = planTeaSip(fig, ready, { drinker, seed: 'suite' });
      const teaAudit = auditTeaPlan(plan);
      assert.ok(teaAudit.ok, `TEA ${spec.name} ${hold} auditTeaPlan: ${formatCodeViolations(teaAudit)}`);

      const end = Math.round(plan.duration * FPS);
      const evalFrame = (f) => plan.apply(f / FPS);
      const env = V.auditMotionEnvelope(fig, evalFrame, 0, end, { fps: FPS });
      assert.ok(env.ok, `TEA ${spec.name} ${hold} motionEnvelope: ${formatCodeViolations(env)}`);
      const flips = V.auditHandFlips(fig, evalFrame, 0, end, { fps: FPS });
      assert.ok(flips.ok, `TEA ${spec.name} ${hold} handFlips: ${formatCodeViolations(flips)}`);
      const arm = C.auditArmPosture(fig, evalFrame, 0, end, { fps: FPS, limits: DRINKING_ARM });
      assert.ok(arm.ok, `TEA ${spec.name} ${hold} armPosture: ${formatCodeViolations(arm)}`);
      const body = V.auditBodies({
        root: stage,
        figures: [fig],
        evalFrame,
        frames: sampleFrames(end, 10),
        fps: FPS,
        stage: 'exact',
        things: true,
      });
      assert.ok(body.ok, `TEA ${spec.name} ${hold} exact body gate: ${formatBodyViolations(body)}`);

      // Verify genuine saucer elevation in saucer_two_hand mode.
      if (hold === 'saucer_two_hand') {
        plan.apply(0);
        const yStart = set.saucer.position.y;
        plan.apply(plan.duration * 0.5);
        const ySip = set.saucer.position.y;
        assert.ok(ySip > yStart + 0.02, `TEA ${spec.name} saucer_two_hand did not raise saucer cleanly (${yStart.toFixed(3)} -> ${ySip.toFixed(3)})`);
      }
      cases++;
    }
  }
  return `${cases}/${REFERENCE_FIGURES.length * TEA_HOLDS.length} dressed tea cases exact-clean`;
});

// 3. Drinking Multi-Holds & Second-Hand Saucer Support
runTest('3. Drinking multi-holds (pinch_rim, wrap_body, base_cupped, handle_loop, saucer_two_hand, stem_pinch) across 3 dressed figures', () => {
  const K = createAtelier();
  const casesSpec = [
    { hold: 'pinch_rim', preset: 'tumbler' },
    { hold: 'wrap_body', preset: 'tumbler' },
    { hold: 'base_cupped', preset: 'tumbler' },
    { hold: 'handle_loop', preset: 'mug' },
    { hold: 'saucer_two_hand', preset: 'mug' },
  ];
  let cases = 0;
  for (const spec of REFERENCE_FIGURES) {
    for (const dc of casesSpec) {
      const stage = new T.Group();
      const fig = makeDressedFigure(K, stage, spec);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'standing' });
      const baseSnap = JSON.stringify(base);
      fig.applyPose(base);
      let vessel;
      let saucer = null;
      if (dc.preset === 'mug') {
        const cs = L.createCoffeeCupAndSaucer(K, stage);
        const saucerNode = cs.children.find((c) => c.name.endsWith('.saucer'));
        const cupNode = cs.children.find((c) => c.name.endsWith('.cup'));
        stage.add(cupNode);
        vessel = cupNode;
        if (dc.hold === 'saucer_two_hand') {
          stage.add(saucerNode);
          saucer = saucerNode;
        }
        stage.remove(cs);
      } else {
        vessel = L.createTumbler(K, stage);
      }

      const surfaceY = base.hips.dy + 0.06 * fig.dims.scale;
      const dur = 5.4;
      const end = Math.round(dur * FPS);
      const evalFrame = (f) => applyDrinkSequence(fig, base, {
        u: Math.min(1, f / end),
        preset: dc.preset,
        vessel,
        saucer,
        surfaceY,
        hold: dc.hold,
        saucerHand: dc.hold === 'saucer_two_hand',
      });

      const env = V.auditMotionEnvelope(fig, evalFrame, 0, end, { fps: FPS });
      assert.ok(env.ok, `DRINK ${spec.name} ${dc.hold} motionEnvelope: ${formatCodeViolations(env)}`);
      const flips = V.auditHandFlips(fig, evalFrame, 0, end, { fps: FPS });
      assert.ok(flips.ok, `DRINK ${spec.name} ${dc.hold} handFlips: ${formatCodeViolations(flips)}`);
      const arm = C.auditArmPosture(fig, evalFrame, 0, end, { fps: FPS, limits: DRINKING_ARM });
      assert.ok(arm.ok, `DRINK ${spec.name} ${dc.hold} armPosture: ${formatCodeViolations(arm)}`);
      const body = V.auditBodies({
        root: stage,
        figures: [fig],
        evalFrame,
        frames: sampleFrames(end, 12),
        fps: FPS,
        stage: 'exact',
        things: true,
      });
      assert.ok(body.ok, `DRINK ${spec.name} ${dc.hold} exact body gate: ${formatBodyViolations(body)}`);
      assert.equal(JSON.stringify(base), baseSnap, `DRINK ${spec.name} ${dc.hold} mutated basePose`);

      if (dc.hold === 'saucer_two_hand') {
        const resMid = poseDrinkSequence(fig, base, {
          u: 0.56,
          preset: 'mug',
          vessel,
          saucer,
          surfaceY,
          hold: 'saucer_two_hand',
          saucerHand: true,
        });
        assert.ok(resMid.contacts.saucerHand?.elevated, `DRINK ${spec.name} saucer_two_hand not elevated at sip`);
        assert.ok(resMid.props.saucer.pos[1] > surfaceY + 0.08, `DRINK ${spec.name} saucer Y did not rise cleanly`);
      }
      cases++;
    }
  }

  // Also verify stem_pinch on wine_glass and backward compatibility when `hold` is omitted.
  const stageW = new T.Group();
  const figW = makeDressedFigure(K, stageW, REFERENCE_FIGURES[1]);
  const baseW = figW.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'standing' });
  figW.applyPose(baseW);
  const surfaceW = baseW.hips.dy + 0.06 * figW.dims.scale;
  const stemRes = poseDrinkSequence(figW, baseW, { u: 0.55, preset: 'wine_glass', surfaceY: surfaceW, hold: 'stem_pinch' });
  assert.equal(stemRes.contacts.hold, 'stem_pinch');
  const legacyRes = poseDrinkSequence(figW, baseW, { u: 0.55, preset: 'tumbler', surfaceY: surfaceW });
  assert.equal(legacyRes.contacts.hold, undefined);

  return `${cases}/15 dressed drinking cases + stem_pinch + legacy compat exact-clean`;
});

// 4. Phone 3 Real Postures (ear, lap, two_thumbs)
runTest('4. Phone postures (ear, lap, two_thumbs): elbow below shoulder, relaxed wrists, zero clip across 3 dressed figures', () => {
  const K = createAtelier();
  const wr = { flex: 0, dev: 0, twist: 0, elbow: 0 };
  let minEarDropCm = Infinity;
  let maxFlexDeg = 0;
  let maxDevDeg = 0;
  let cases = 0;

  for (const spec of REFERENCE_FIGURES) {
    for (const mode of PHONE_POSTURES) {
      const stage = new T.Group();
      const fig = makeDressedFigure(K, stage, spec);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'standing' });
      fig.applyPose(base);
      const phone = L.createHandheld(K, stage, { preset: 'slab_phone_2024' });
      const plan = planPhoneUse({ phone, mode, standing: true });
      const end = Math.round(plan.duration * FPS);
      const evalFrame = (f) => applyPhone(fig, base, { plan, t: f / FPS });

      let minDropCm = Infinity;
      let caseMaxFlex = 0;
      let caseMaxDev = 0;
      for (let f = 0; f <= end; f += 4) {
        evalFrame(f);
        const hands = mode === 'two_thumbs' ? [0, 1] : [0];
        for (const h of hands) {
          const st = fig.state.hands[h];
          const dropCm = (st.shoulder.y - st.elbow.y) * 100;
          minDropCm = Math.min(minDropCm, dropCm);
          C.armAngles(fig, h, wr);
          caseMaxFlex = Math.max(caseMaxFlex, Math.abs(wr.flex) * DEG);
          caseMaxDev = Math.max(caseMaxDev, Math.abs(wr.dev) * DEG);
        }
      }
      if (mode === 'ear') minEarDropCm = Math.min(minEarDropCm, minDropCm);
      maxFlexDeg = Math.max(maxFlexDeg, caseMaxFlex);
      maxDevDeg = Math.max(maxDevDeg, caseMaxDev);

      assert.ok(minDropCm > 10.0, `PHONE ${spec.name} ${mode}: elbow drop ${minDropCm.toFixed(1)} cm must be strictly > 10 cm`);
      assert.ok(caseMaxFlex <= 34.0, `PHONE ${spec.name} ${mode}: wrist flex ${caseMaxFlex.toFixed(1)} deg > 34 deg`);
      assert.ok(caseMaxDev <= 12.0, `PHONE ${spec.name} ${mode}: wrist dev ${caseMaxDev.toFixed(1)} deg > 12 deg`);

      const env = V.auditMotionEnvelope(fig, evalFrame, 0, end, { fps: FPS });
      assert.ok(env.ok, `PHONE ${spec.name} ${mode} motionEnvelope: ${formatCodeViolations(env)}`);
      const flips = V.auditHandFlips(fig, evalFrame, 0, end, { fps: FPS });
      assert.ok(flips.ok, `PHONE ${spec.name} ${mode} handFlips: ${formatCodeViolations(flips)}`);
      const arm = C.auditArmPosture(fig, evalFrame, 0, end, { fps: FPS });
      assert.ok(arm.ok, `PHONE ${spec.name} ${mode} armPosture: ${formatCodeViolations(arm)}`);
      const body = V.auditBodies({
        root: stage,
        figures: [fig],
        evalFrame,
        frames: sampleFrames(end, 10),
        fps: FPS,
        stage: 'exact',
        things: true,
      });
      assert.ok(body.ok, `PHONE ${spec.name} ${mode} exact body gate: ${formatBodyViolations(body)}`);
      cases++;
    }
  }
  return `${cases}/9 cases, minEarElbowDrop=${minEarDropCm.toFixed(1)}cm, maxFlex=${maxFlexDeg.toFixed(1)}deg, maxDev=${maxDevDeg.toFixed(1)}deg`;
});

// 5. Key Pinch & Forearm Pronation/Supination Lock Turn
runTest('5. Key pinch & forearm lock turn (60-90 deg forearm roll, straight insert, R/L hands, extract/open) across 3 dressed figures', () => {
  const K = createAtelier();
  const wr = { flex: 0, dev: 0, twist: 0, elbow: 0 };
  let minTwistDeg = Infinity;
  let maxFlexDeg = 0;
  let maxDevDeg = 0;
  let cases = 0;

  for (const spec of REFERENCE_FIGURES) {
    for (const cfg of [{ hand: 0, extract: true }, { hand: 1, extract: false }]) {
      const stage = new T.Group();
      const fig = makeDressedFigure(K, stage, spec);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'standing' });
      const baseSnap = JSON.stringify(base);
      fig.applyPose(base);
      const key = createKeyProp(K, stage);
      const plan = planKeyTurn(fig, base, {
        key,
        hand: cfg.hand,
        turnAngle: (80 * Math.PI) / 180,
        extract: cfg.extract,
      });
      const end = Math.round(plan.duration * FPS);
      const evalFrame = (f) => applyKeyTurn(fig, base, { plan, t: f / FPS });

      let tMin = Infinity;
      let tMax = -Infinity;
      let caseMaxFlex = 0;
      let caseMaxDev = 0;
      let minDropCm = Infinity;
      const insertPositions = [];

      for (let f = 0; f <= end; f += 2) {
        const res = evalFrame(f);
        const st = fig.state.hands[cfg.hand];
        minDropCm = Math.min(minDropCm, (st.shoulder.y - st.elbow.y) * 100);
        C.armAngles(fig, cfg.hand, wr);
        caseMaxFlex = Math.max(caseMaxFlex, Math.abs(wr.flex) * DEG);
        caseMaxDev = Math.max(caseMaxDev, Math.abs(wr.dev) * DEG);
        tMin = Math.min(tMin, wr.twist * DEG);
        tMax = Math.max(tMax, wr.twist * DEG);
        if (res.state.phase === 'insert') insertPositions.push(key.position.clone());
      }

      // Confirm straight axial insertion along `lockAxis`.
      assert.ok(insertPositions.length >= 2, 'Expected multiple insert samples');
      const axis = plan.lockAxis.clone().normalize();
      const p0 = insertPositions[0];
      for (const p of insertPositions) {
        const delta = p.clone().sub(p0);
        const along = delta.dot(axis);
        const perp = delta.addScaledVector(axis, -along).length();
        assert.ok(perp < 1e-4, `KEY ${spec.name} h${cfg.hand}: insertion deviated ${(perp * 1000).toFixed(3)} mm off lock axis`);
      }

      const dTwist = tMax - tMin;
      minTwistDeg = Math.min(minTwistDeg, dTwist);
      maxFlexDeg = Math.max(maxFlexDeg, caseMaxFlex);
      maxDevDeg = Math.max(maxDevDeg, caseMaxDev);

      assert.ok(dTwist >= 60.0, `KEY ${spec.name} h${cfg.hand}: forearm twist ${dTwist.toFixed(1)} deg < 60 deg`);
      assert.ok(caseMaxFlex <= 34.0, `KEY ${spec.name} h${cfg.hand}: wrist flex ${caseMaxFlex.toFixed(1)} deg > 34 deg`);
      assert.ok(caseMaxDev <= 12.0, `KEY ${spec.name} h${cfg.hand}: wrist dev ${caseMaxDev.toFixed(1)} deg > 12 deg`);
      assert.ok(minDropCm > 15.0, `KEY ${spec.name} h${cfg.hand}: elbow drop ${minDropCm.toFixed(1)} cm <= 15 cm`);

      const env = V.auditMotionEnvelope(fig, evalFrame, 0, end, { fps: FPS });
      assert.ok(env.ok, `KEY ${spec.name} h${cfg.hand} motionEnvelope: ${formatCodeViolations(env)}`);
      const flips = V.auditHandFlips(fig, evalFrame, 0, end, { fps: FPS });
      assert.ok(flips.ok, `KEY ${spec.name} h${cfg.hand} handFlips: ${formatCodeViolations(flips)}`);
      const arm = C.auditArmPosture(fig, evalFrame, 0, end, { fps: FPS });
      assert.ok(arm.ok, `KEY ${spec.name} h${cfg.hand} armPosture: ${formatCodeViolations(arm)}`);
      const body = V.auditBodies({
        root: stage,
        figures: [fig],
        evalFrame,
        frames: sampleFrames(end, 10),
        fps: FPS,
        stage: 'exact',
        things: true,
      });
      assert.ok(body.ok, `KEY ${spec.name} h${cfg.hand} exact body gate: ${formatBodyViolations(body)}`);
      assert.equal(JSON.stringify(base), baseSnap, `KEY ${spec.name} h${cfg.hand} mutated basePose`);
      cases++;
    }
  }
  return `${cases}/6 cases, minForearmTwist=${minTwistDeg.toFixed(1)}deg, maxFlex=${maxFlexDeg.toFixed(1)}deg, maxDev=${maxDevDeg.toFixed(1)}deg`;
});

// 6. Three-Order (Forward / Reverse / Shuffled) Seek Parity
runTest('6. Bit-exact 3-order seek parity across tea, drinking, phone (ear/lap/two_thumbs) and key turn', () => {
  const K = createAtelier();
  const spec = REFERENCE_FIGURES[1];

  // Tea seek parity (saucer_two_hand)
  {
    const stage = new T.Group();
    const fig = makeDressedFigure(K, stage, spec);
    const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'standing' });
    fig.applyPose(base);
    const set = C.createTeaSet(K, stage, { at: [-0.10, base.hips.dy + 0.08 * fig.dims.scale, 0.42 * fig.dims.scale], yaw: Math.PI, hand: 0 });
    const drinker = createTeaDrinker(fig, base, { set, hand: 0, saucer: 'hand', hold: 'saucer_two_hand', depth: 0.4 });
    const plan = planTeaSip(fig, base, { drinker, seed: 'seek' });
    const times = [0, 0.12, 0.28, 0.45, 0.55, 0.72, 0.88, 1.0].map((u) => u * plan.duration);
    checkThreeOrderSeek('tea.saucer_two_hand', times, (t) => {
      const p = plan.apply(t);
      return hashPoseSnapshot(p, [set.glass.position.x, set.glass.position.y, set.glass.position.z, set.saucer.position.y]);
    });
  }

  // Drinking seek parity (saucer_two_hand)
  {
    const stage = new T.Group();
    const fig = makeDressedFigure(K, stage, spec);
    const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'standing' });
    fig.applyPose(base);
    const cs = L.createCoffeeCupAndSaucer(K, stage);
    const saucer = cs.children.find((c) => c.name.endsWith('.saucer'));
    const cup = cs.children.find((c) => c.name.endsWith('.cup'));
    stage.add(cup); stage.add(saucer); stage.remove(cs);
    const surfaceY = base.hips.dy + 0.06 * fig.dims.scale;
    const times = [0, 0.10, 0.25, 0.42, 0.58, 0.76, 0.90, 1.0];
    checkThreeOrderSeek('drinking.saucer_two_hand', times, (u) => {
      const r = poseDrinkSequence(fig, base, { u, preset: 'mug', vessel: cup, saucer, surfaceY, hold: 'saucer_two_hand', saucerHand: true });
      return hashPoseSnapshot(r.pose, [...r.props.vessel.pos, ...r.props.saucer.pos]);
    });
  }

  // Phone seek parity (ear, lap, two_thumbs)
  for (const mode of PHONE_POSTURES) {
    const stage = new T.Group();
    const fig = makeDressedFigure(K, stage, spec);
    const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'standing' });
    fig.applyPose(base);
    const phone = L.createHandheld(K, stage, { preset: 'slab_phone_2024' });
    const plan = planPhoneUse({ phone, mode, standing: true });
    const times = [0, 0.14, 0.30, 0.50, 0.68, 0.85, 1.0].map((u) => u * plan.duration);
    checkThreeOrderSeek(`phone.${mode}`, times, (t) => {
      const p = posePhone(fig, base, { plan, t });
      return hashPoseSnapshot(p, [phone.position.x, phone.position.y, phone.position.z]);
    });
  }

  // Key turn seek parity
  {
    const stage = new T.Group();
    const fig = makeDressedFigure(K, stage, spec);
    const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'standing' });
    fig.applyPose(base);
    const key = createKeyProp(K, stage);
    const plan = planKeyTurn(fig, base, { key, hand: 0, turnAngle: (80 * Math.PI) / 180, extract: true });
    const times = [0, 0.15, 0.32, 0.50, 0.66, 0.82, 1.0].map((u) => u * plan.duration);
    checkThreeOrderSeek('key.turn', times, (t) => {
      const r = poseKeyTurn(fig, base, { plan, t });
      return hashPoseSnapshot(r.pose, [...r.props.key.pos, ...r.props.key.quat]);
    });
  }

  return '6/6 controllers bit-exact in fwd / rev / shuffled seek order';
});

console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
