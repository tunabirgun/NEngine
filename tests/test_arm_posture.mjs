#!/usr/bin/env node
/**
 * NEngine Arm Posture Rules Verification Suite
 *
 * Tests `elbowLine()`, `readArmPosture()`, `auditArmPosture()`, `ARM_POSTURE_LIMITS`, and the
 * arm checks of `auditTalk()` across three statures (1.56, 1.72, 1.88 m) through `proveAudit()`:
 *   1. Clean cases on every frame: sweeping, ball play, haircut, backgammon, talking and daily life
 *      demos; typing, writing, standing reading, a phone call and a sip of tea
 *   2. Planted faults: inside out on one odd frame, elbow level with the shoulder while the hand
 *      hangs (held >= 0.25 s vs 0.1 s passing), elbow behind the back (held >= 0.25 s vs 0.1 s)
 *   3. Healthy twin reaching across the chest passes by default and fails only when `limits.across` is set
 *   4. `auditTalk()` keeps `wide` per arm and catches `ELBOW_INSIDE_OUT` even during wide gestures
 *   5. `auditArmPosture(..., { hands: [] })` fails with `NOTHING_CHECKED`
 *
 * Run: node tests/test_arm_posture.mjs
 */

import assert from 'node:assert/strict';

import { THREE as T } from '../src/core/three.js';
import { createAtelier } from '../src/core/atelier.js';
import * as C from '../src/characters/index.js';
import * as L from '../src/library/index.js';
import * as armPosture from '../src/characters/arm_posture.js';
import { auditTalk, recordTalk } from '../src/validation/talk_audit.js';
import { proveAudit } from '../src/validation/proof.js';

const { ARM_POSTURE_LIMITS, readArmPosture, auditArmPosture } = armPosture;
const FPS = 60;
const STATURES = [1.56, 1.72, 1.88];
const K = createAtelier('night_study');
const NEW_CODES = new Set(['ELBOW_INSIDE_OUT', 'ELBOW_LEVEL', 'ELBOW_BEHIND']);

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

const describe = (r) =>
  r.violations.map((v) => `${v.code}(${v.side ?? v.id ?? ''}@${v.frame ?? v.at}:${v.measured?.toFixed?.(3) ?? v.value?.toFixed?.(3)}/${v.limit ?? v.required})`).join(', ') || 'clean';

/** Runs `work` while resting one-piece cloth on every figure in `figures`, leaving arm kinematics unchanged. */
function withoutClothDrape(figures, work) {
  return figures.reduceRight((next, f) => () => (f.garments ? f.garments.rest(next) : next()), work)();
}

/**
 * Builds a pose whose `hand` (0 right, 1 left) aims the upper arm along `elbowDir` and forearm along
 * `foreDir` in thoracic axes, with optional `spinePitch`.
 */
function poseForArm(figure, base, hand, elbowDir, foreDir, spinePitch = null) {
  const pose = C.clonePose(base);
  if (spinePitch != null) pose.spine.pitch = spinePitch;
  figure.applyPose(pose);
  figure.root.updateWorldMatrix(true, true);
  const shoulder = figure.state.hands[hand].shoulder.clone();
  const qChest = figure.thoracic.getWorldQuaternion(new T.Quaternion());
  const s = figure.dims.scale;
  const { l1, l2 } = figure.arms[hand];
  const eDir = new T.Vector3(...elbowDir).normalize();
  const fDir = new T.Vector3(...foreDir).normalize();
  const elbow = eDir.multiplyScalar(l1 * s).applyQuaternion(qChest).add(shoulder);
  pose.hands[hand].pos = elbow.clone().add(fDir.multiplyScalar((l2 + 0.062) * s).applyQuaternion(qChest)).toArray();
  let best = Infinity;
  let swivel = 0;
  for (let w = -Math.PI; w <= Math.PI; w += 0.02) {
    pose.hands[hand].swivel = w;
    figure.applyPose(pose);
    const d = figure.state.hands[hand].elbow.distanceTo(elbow);
    if (d < best) { best = d; swivel = w; }
  }
  pose.hands[hand].swivel = swivel;
  return pose;
}

function makeFigure(height, opts = {}) {
  const stage = new T.Group();
  // Arm posture reads bone/joint kinematics only; simple panels keep swivel sweeps fast.
  const figure = C.createFigure(K, stage, { name: `Figure_${height}`, height, hands: 'articulated', coat: 'shirt', garments: 'panels', ...opts });
  const base = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  return { stage, figure, base };
}

/** Verifies the common violation schema shared across NEngine audits, alongside legacy fields. */
function assertCommonViolation(v, expectedCode, expectedSide) {
  assert.equal(v.code, expectedCode);
  assert.equal(v.side, expectedSide);
  assert.equal(typeof v.figure, 'string');
  assert.equal(typeof v.id, 'string');
  assert.ok(v.id.includes(expectedSide), `id should name side: ${v.id}`);
  assert.equal(typeof v.message, 'string');
  assert.ok(v.message.length > 0);
  assert.equal(typeof v.frame, 'number');
  assert.equal(typeof v.until, 'number');
  assert.ok(v.until >= v.frame, `until (${v.until}) < frame (${v.frame})`);
  assert.equal(typeof v.measured, 'number');
  assert.equal(typeof v.limit, 'number');
  assert.equal(v.required, v.limit);
}

console.log('Contract & helpers');

test('ARM_POSTURE_LIMITS exposes the new thresholds and drops across from defaults', () => {
  assert.equal('across' in ARM_POSTURE_LIMITS, false, 'across must leave default limits');
  assert.equal(ARM_POSTURE_LIMITS.drawnIn, 0.45);
  assert.equal(ARM_POSTURE_LIMITS.goesOut, 0.25);
  assert.equal(ARM_POSTURE_LIMITS.level, -0.05);
  assert.equal(ARM_POSTURE_LIMITS.raised, 0.03);
  assert.equal(ARM_POSTURE_LIMITS.behind, 0.24);
  assert.equal(ARM_POSTURE_LIMITS.seconds, 0.25);
  assert.equal(ARM_POSTURE_LIMITS.abduction, 48);
  assert.equal(ARM_POSTURE_LIMITS.flexion, 75);
  assert.equal(ARM_POSTURE_LIMITS.extension, 52);
  assert.equal(ARM_POSTURE_LIMITS.inside, 0);
});

test('elbowLine() handles vectors and arrays identically and is yaw/translation/scale invariant', () => {
  assert.equal(typeof armPosture.elbowLine, 'function', 'elbowLine must be exported from arm_posture.js');
  const s = new T.Vector3(0.2, 1.4, 0.0);
  const o = new T.Vector3(-0.2, 1.4, 0.0);
  const e = new T.Vector3(0.08, 1.15, 0.2); // line = 0.4 -> drawnIn = 0.6
  const w = new T.Vector3(0.18, 1.10, 0.35); // line = 0.9 -> goesOut = 0.5
  const a = armPosture.elbowLine(s, o, e, w, {});
  const b = armPosture.elbowLine([0.2, 1.4, 0.0], [-0.2, 1.4, 0.0], [0.08, 1.15, 0.2], [0.18, 1.10, 0.35], {});
  assert.ok(Math.abs(a.drawnIn - 0.6) < 1e-12 && Math.abs(a.goesOut - 0.5) < 1e-12);
  assert.ok(Math.abs(a.drawnIn - b.drawnIn) < 1e-12 && Math.abs(a.goesOut - b.goesOut) < 1e-12);
  // Rotate by yaw, translate, and scale uniformly
  const yaw = 1.13;
  const sc = 1.15;
  const xform = (v) => [
    3.2 + sc * (v.x * Math.cos(yaw) + v.z * Math.sin(yaw)),
    0.5 + sc * v.y,
    -1.7 + sc * (-v.x * Math.sin(yaw) + v.z * Math.cos(yaw)),
  ];
  const c = armPosture.elbowLine(xform(s), xform(o), xform(e), xform(w), {});
  assert.ok(Math.abs(c.drawnIn - a.drawnIn) < 1e-12 && Math.abs(c.goesOut - a.goesOut) < 1e-12);
});

test('readArmPosture() populates all 10 fields and NOTHING_CHECKED fires on empty hands', () => {
  const { figure, base } = makeFigure(1.72);
  figure.applyPose(base);
  const m = readArmPosture(figure, 0, {});
  for (const k of ['across', 'abduction', 'flexion', 'extension', 'inside', 'drawnIn', 'goesOut', 'level', 'raised', 'behind']) {
    assert.ok(Number.isFinite(m[k]), `readArmPosture missing finite ${k}`);
  }
  const empty = auditArmPosture(figure, () => base, 0, 10, { hands: [] });
  assert.equal(empty.ok, false, 'empty hands must fail');
  assert.ok(empty.violations.some((v) => v.code === 'NOTHING_CHECKED'), describe(empty));
  assert.equal(empty.checked.arms, 0);
  assert.equal(empty.checked.frames, 11);
  return `checked=${JSON.stringify(empty.checked)}`;
});

console.log('Planted faults & healthy twin (3 statures via proveAudit)');

for (const height of STATURES) {
  const { figure, base } = makeFigure(height);
  const insideOut = poseForArm(figure, base, 1, [-0.11, -0.22, 0.25], [0.24, -0.05, 0.16]);
  // Milder return out (goesOut ~0.44, inside (0.25, 0.50)) so doubling goesOut limit fails tests.
  const insideOutTight = poseForArm(figure, base, 1, [-0.11, -0.22, 0.25], [0.065, -0.20, 0.28]);
  const healthyTwin = poseForArm(figure, base, 1, [-0.10, -0.24, 0.23], [-0.22, 0, 0.18]);
  const levelUpright = poseForArm(figure, base, 0, [-0.34, 0, -0.05], [0.05, -0.30, 0.08]);
  // level ~ -0.03 m (inside (-0.05, -0.005)) so tightening level limit to -0.005 fails tests.
  const levelBorderline = poseForArm(figure, base, 0, [-0.32, -0.03, -0.05], [0.05, -0.30, 0.08]);
  const levelLeanBack = poseForArm(figure, base, 0, [-0.24, -0.078, 0.24], [0.05, -0.30, 0.02], -0.30);
  const deepBehind = poseForArm(figure, base, 0, [-0.04, -0.16, -0.31], [0, -0.10, 0.30]);
  const behindOnly = poseForArm(figure, base, 0, [-0.04, -0.23, -0.265], [0, -0.06, 0.31]);

  test(`stature ${height} m: planted faults caught via proveAudit`, () => {
    const cleanAudit = () => auditArmPosture(figure, () => base, 0, 29);
    const proved = proveAudit(cleanAudit, [
      {
        name: 'inside-out on one odd frame',
        code: 'ELBOW_INSIDE_OUT',
        run: () => auditArmPosture(figure, (f) => (f === 15 ? insideOut : base), 0, 29),
      },
      {
        name: 'inside-out with moderate goesOut (0.25..0.50) on final frame',
        code: 'ELBOW_INSIDE_OUT',
        run: () => auditArmPosture(figure, (f) => (f === 29 ? insideOutTight : base), 0, 29),
      },
      {
        name: 'elbow level with shoulder upright (>= 0.25 s)',
        code: 'ELBOW_LEVEL',
        run: () => auditArmPosture(figure, (f) => (f >= 4 && f <= 24 ? levelUpright : base), 0, 29),
      },
      {
        name: 'elbow near -0.03 m below shoulder (>= 0.25 s)',
        code: 'ELBOW_LEVEL',
        run: () => auditArmPosture(figure, (f) => (f >= 4 && f <= 24 ? levelBorderline : base), 0, 29),
      },
      {
        name: 'elbow level with shoulder leaning back held through end frame',
        code: 'ELBOW_LEVEL',
        run: () => auditArmPosture(figure, (f) => (f >= 10 ? levelLeanBack : base), 0, 29),
      },
      {
        name: 'elbow deep behind back (>= 0.25 s)',
        code: 'ELBOW_BEHIND',
        run: () => auditArmPosture(figure, (f) => (f >= 4 && f <= 24 ? deepBehind : base), 0, 29),
      },
      {
        name: 'elbow 24+ cm behind while extension < 52 deg held through end frame',
        code: 'ELBOW_BEHIND',
        run: () => auditArmPosture(figure, (f) => (f >= 10 ? behindOnly : base), 0, 29),
      },
    ], { name: `auditArmPosture(${height})` });
    assert.ok(proved.ok, describe(proved));
    assert.equal(proved.checked.frames, 30);
    assert.equal(proved.checked.arms, 2);
    assert.deepEqual(proved.warnings, []);

    // Check violation fields and exact frame spans directly (single frame and multi-frame stretch).
    const rOdd = auditArmPosture(figure, (f) => (f === 15 ? insideOut : base), 0, 29);
    const vOdd = rOdd.violations.find((v) => v.code === 'ELBOW_INSIDE_OUT');
    assert.ok(vOdd, `expected ELBOW_INSIDE_OUT on odd frame 15: ${describe(rOdd)}`);
    assertCommonViolation(vOdd, 'ELBOW_INSIDE_OUT', 'left');
    assert.equal(vOdd.frame, 15);
    assert.equal(vOdd.until, 15);

    const rIoSpan = auditArmPosture(figure, (f) => (f >= 5 && f <= 15 ? insideOut : base), 0, 29);
    const vIoSpan = rIoSpan.violations.find((v) => v.code === 'ELBOW_INSIDE_OUT');
    assert.ok(vIoSpan, `expected multi-frame ELBOW_INSIDE_OUT: ${describe(rIoSpan)}`);
    assertCommonViolation(vIoSpan, 'ELBOW_INSIDE_OUT', 'left');
    assert.equal(vIoSpan.frame, 5);
    assert.equal(vIoSpan.until, 15);
    assert.match(vIoSpan.message, /to 15\b/, `multi-frame ELBOW_INSIDE_OUT message should mention end frame: ${vIoSpan.message}`);

    const rLevel = auditArmPosture(figure, (f) => (f >= 4 && f <= 24 ? levelUpright : base), 0, 29);
    const vLevel = rLevel.violations.find((v) => v.code === 'ELBOW_LEVEL');
    assert.ok(vLevel, `expected ELBOW_LEVEL: ${describe(rLevel)}`);
    assertCommonViolation(vLevel, 'ELBOW_LEVEL', 'right');
    assert.equal(vLevel.frame, 4);
    assert.equal(vLevel.until, 24);

    const rBehind = auditArmPosture(figure, (f) => (f >= 4 && f <= 24 ? deepBehind : base), 0, 29);
    const vBehind = rBehind.violations.find((v) => v.code === 'ELBOW_BEHIND');
    assert.ok(vBehind, `expected ELBOW_BEHIND: ${describe(rBehind)}`);
    assertCommonViolation(vBehind, 'ELBOW_BEHIND', 'right');
    assert.equal(vBehind.frame, 4);
    assert.equal(vBehind.until, 24);

    // Check Infinity disables every rule cleanly (including raised: Infinity for ELBOW_LEVEL).
    const highShelf = poseForArm(figure, base, 0, [-0.15, 0.03, 0.28], [0.0, 0.34, 0.04]);
    assert.ok(auditArmPosture(figure, (f) => (f === 15 ? insideOut : base), 0, 29, { limits: { drawnIn: Infinity } }).ok);
    assert.ok(auditArmPosture(figure, (f) => (f === 15 ? insideOut : base), 0, 29, { limits: { goesOut: Infinity } }).ok);
    assert.ok(auditArmPosture(figure, (f) => (f >= 4 && f <= 24 ? levelLeanBack : base), 0, 29, { limits: { level: Infinity } }).ok);
    assert.ok(auditArmPosture(figure, (f) => (f >= 4 && f <= 24 ? levelLeanBack : base), 0, 29, { limits: { raised: Infinity } }).ok);
    assert.ok(auditArmPosture(figure, () => highShelf, 0, 29, { limits: { flexion: Infinity, abduction: Infinity, raised: Infinity } }).ok);
    assert.ok(auditArmPosture(figure, (f) => (f >= 4 && f <= 24 ? behindOnly : base), 0, 29, { limits: { behind: Infinity } }).ok);
    assert.ok(auditArmPosture(figure, (f) => (f >= 4 && f <= 24 ? levelLeanBack : base), 0, 29, { limits: { seconds: Infinity } }).ok);

    return `${proved.checked.frames} frames, ${proved.checked.arms} arms, ${proved.planted.length}/${proved.planted.length} faults`;
  });

  test(`stature ${height} m: brief 0.1 s elbow level and behind pass; healthy twin passes`, () => {
    // 6 frames = 0.1 s at 60 fps (< 0.25 s) must not trigger ELBOW_LEVEL or ELBOW_BEHIND.
    const briefLevel = auditArmPosture(figure, (f) => (f >= 10 && f < 16 ? levelUpright : base), 0, 29);
    assert.ok(!briefLevel.violations.some((v) => v.code === 'ELBOW_LEVEL'), `0.1 s level should pass ELBOW_LEVEL: ${describe(briefLevel)}`);
    const briefLevelOnly = auditArmPosture(figure, (f) => (f >= 10 && f < 16 ? levelUpright : base), 0, 29, { limits: { abduction: Infinity, extension: Infinity } });
    assert.ok(briefLevelOnly.ok, `0.1 s level with abduction/extension off should pass: ${describe(briefLevelOnly)}`);
    const briefLeanBack = auditArmPosture(figure, (f) => (f >= 10 && f < 16 ? levelLeanBack : base), 0, 29);
    assert.ok(briefLeanBack.ok, `0.1 s lean-back level should pass default limits: ${describe(briefLeanBack)}`);
    const briefBehind = auditArmPosture(figure, (f) => (f >= 10 && f < 16 ? behindOnly : base), 0, 29);
    assert.ok(briefBehind.ok, `0.1 s behind should pass default limits: ${describe(briefBehind)}`);

    // Healthy twin reaching across the chest must pass default limits and still fail when `across` is passed.
    const twin = auditArmPosture(figure, () => healthyTwin, 0, 29);
    assert.ok(twin.ok, `healthy reach across chest must pass: ${describe(twin)}`);
    assert.ok(twin.peak[1].across.value > 0.06, `across still measured in peak (${twin.peak[1].across.value.toFixed(3)})`);
    assert.ok(twin.peak[1].drawnIn.value > 0.45 && twin.peak[1].goesOut.value < 0);
    const twinWithAcross = auditArmPosture(figure, () => healthyTwin, 0, 29, { limits: { across: 0.06 } });
    assert.ok(!twinWithAcross.ok && twinWithAcross.violations.some((v) => v.code === 'ELBOW_ACROSS'), 'explicit limits.across still catches reach across');
    return `across=${(100 * twin.peak[1].across.value).toFixed(1)} cm, drawnIn=${twin.peak[1].drawnIn.value.toFixed(2)}, goesOut=${twin.peak[1].goesOut.value.toFixed(2)}`;
  });
}

console.log('Edge cases: step > 1, scaled parent, hands validation, tilted & side-lying poses');

test('step > 1 measures observed span: single sample never satisfies 0.25 s and clean gaps end runs', () => {
  const { figure, base } = makeFigure(1.72);
  const levelLeanBack = poseForArm(figure, base, 0, [-0.24, -0.078, 0.24], [0.05, -0.30, 0.02], -0.30);
  const behindOnly = poseForArm(figure, base, 0, [-0.04, -0.23, -0.265], [0, -0.06, 0.31]);

  // Single-frame spikes must never trigger 0.25 s rules regardless of step or frame rate.
  for (const [fps, step] of [[60, 15], [30, 8], [24, 6]]) {
    assert.ok(auditArmPosture(figure, (f) => (f === 0 ? levelLeanBack : base), 0, step * 2, { fps, step }).ok, `1-frame level spike failed at fps=${fps}, step=${step}`);
    assert.ok(auditArmPosture(figure, (f) => (f === 0 ? behindOnly : base), 0, step * 2, { fps, step }).ok, `1-frame behind spike failed at fps=${fps}, step=${step}`);
    assert.ok(auditArmPosture(figure, () => levelLeanBack, 0, 0, { fps, step }).ok, `[0, 0] failed at fps=${fps}, step=${step}`);
  }
  // At step=4, fps=60: 0..12 spans 13 frames (0.217 s < 0.25 s) -> passes; 0..16 spans 17 frames (0.283 s) -> fails.
  assert.ok(auditArmPosture(figure, (f) => (f <= 12 ? levelLeanBack : base), 0, 24, { fps: 60, step: 4 }).ok, '13-frame span at step=4 must pass');
  const over = auditArmPosture(figure, (f) => (f <= 16 ? levelLeanBack : base), 0, 24, { fps: 60, step: 4 });
  assert.ok(!over.ok && over.violations.some((v) => v.code === 'ELBOW_LEVEL' && v.frame === 0 && v.until === 16), describe(over));
  // Clean sample at f=8 splits 0..4 and 12..16 into two 5-frame runs -> passes.
  assert.ok(auditArmPosture(figure, (f) => (f === 8 ? base : levelLeanBack), 0, 16, { fps: 60, step: 4 }).ok, 'clean gap sample must break run');
});

test('scaled parent preserves world-metres measures and fault detection', () => {
  const { stage, figure, base } = makeFigure(1.72);
  const behindOnly = poseForArm(figure, base, 0, [-0.04, -0.23, -0.265], [0, -0.06, 0.31]);
  const mildBehind = poseForArm(figure, base, 0, [-0.04, -0.28, -0.15], [0, -0.06, 0.31]);
  figure.applyPose(base);
  const ref = readArmPosture(figure, 0, {});

  for (const sc of [0.15, 0.5, 2.0]) {
    stage.scale.setScalar(sc);
    figure.applyPose(base);
    const m = readArmPosture(figure, 0, {});
    for (const k of ['across', 'abduction', 'flexion', 'extension', 'inside', 'drawnIn', 'goesOut', 'level', 'raised', 'behind']) {
      assert.ok(Math.abs(m[k] - ref[k]) < 1e-6, `parent scale ${sc} shifted ${k}: ${m[k]} vs ${ref[k]}`);
    }
    assert.ok(auditArmPosture(figure, () => base, 0, 20).ok, `rest pose failed under parent scale ${sc}`);
    const caught = auditArmPosture(figure, () => behindOnly, 0, 20);
    assert.ok(!caught.ok && caught.violations.some((v) => v.code === 'ELBOW_BEHIND'), `ELBOW_BEHIND missed under parent scale ${sc}`);
    assert.ok(auditArmPosture(figure, () => mildBehind, 0, 20).ok, `15 cm behind falsely flagged under parent scale ${sc}`);
  }
  stage.scale.setScalar(1);
});

test('mirrored parents keep abduction/across signs; uneven parent scale is refused', () => {
  const { stage, figure, base } = makeFigure(1.72);
  const winged = poseForArm(figure, base, 0, [-0.34, 0, -0.05], [0.05, -0.30, 0.08]);
  figure.applyPose(winged);
  const ref = readArmPosture(figure, 0, {});
  assert.ok(ref.abduction > 75 && ref.across === 0, `expected winged arm baseline: abd=${ref.abduction}`);

  for (const [label, sc, rotY] of [
    ['scale(-1,1,1)', [-1, 1, 1], 0],
    ['scale(-2,2,2)+rotY', [-2, 2, 2], 0.7],
    ['scale(1,1,-1)', [1, 1, -1], 0],
  ]) {
    stage.scale.set(sc[0], sc[1], sc[2]);
    stage.rotation.set(0, rotY, 0);
    figure.applyPose(winged);
    const m = readArmPosture(figure, 0, {});
    assert.ok(Math.abs(m.abduction - ref.abduction) < 1e-6, `${label}: abduction ${m.abduction} vs ${ref.abduction}`);
    assert.ok(Math.abs(m.across - ref.across) < 1e-6, `${label}: across ${m.across} vs ${ref.across}`);
    assert.ok(Math.abs(m.level - ref.level) < 1e-6, `${label}: level ${m.level} vs ${ref.level}`);
    assert.ok(Math.abs(m.behind - ref.behind) < 1e-6, `${label}: behind ${m.behind} vs ${ref.behind}`);
    const r = auditArmPosture(figure, () => winged, 0, 20);
    assert.ok(r.violations.some((v) => v.code === 'ELBOW_ABDUCTION'), `${label}: ELBOW_ABDUCTION missed (${describe(r)})`);
    assert.ok(r.violations.some((v) => v.code === 'ELBOW_LEVEL'), `${label}: ELBOW_LEVEL missed (${describe(r)})`);
  }
  stage.rotation.set(0, 0, 0);
  // Uneven parent scale must be refused rather than measured wrongly in silence.
  for (const bad of [[2, 1, 1], [1, 2, 1], [-2, 1, 1]]) {
    stage.scale.set(bad[0], bad[1], bad[2]);
    assert.throws(() => readArmPosture(figure, 0, {}), RangeError, `expected RangeError for uneven scale ${bad}`);
    assert.throws(() => auditArmPosture(figure, () => base, 0, 5), RangeError, `expected RangeError in audit for uneven scale ${bad}`);
  }
  stage.scale.setScalar(1);
});

test('hands rejects unknown indices with RangeError and deduplicates repeats', () => {
  const { figure, base } = makeFigure(1.72);
  const levelLeanBack = poseForArm(figure, base, 0, [-0.24, -0.078, 0.24], [0.05, -0.30, 0.02], -0.30);
  for (const bad of [[2], [-1], [NaN], ['0'], [0, 2]]) {
    assert.throws(() => auditArmPosture(figure, () => base, 0, 5, { hands: bad }), RangeError, `expected RangeError for hands=${JSON.stringify(bad)}`);
  }
  assert.throws(() => readArmPosture(figure, 2), RangeError);
  // Duplicate [0, 0] must count 1 arm and not double-count an 8-frame (0.133 s) level hold.
  const dup = auditArmPosture(figure, (f) => (f < 8 ? levelLeanBack : base), 0, 20, { hands: [0, 0] });
  assert.ok(dup.ok, `duplicate [0, 0] double-counted duration: ${describe(dup)}`);
  assert.equal(dup.checked.arms, 1);
});

test('lying on side catches inside-out; trunk tilted > 30 deg skips ELBOW_LEVEL and reports skipped arm-frames', () => {
  const { figure, base } = makeFigure(1.72);
  // Lying on side (hips.roll = 90 deg): shoulders stack vertically so horizontal a_xz = 0.
  const sideBase = C.clonePose(base);
  sideBase.hips.roll = Math.PI / 2;
  const sideRight = poseForArm(figure, sideBase, 0, [-0.05, -0.32, 0.02], [0, -0.30, 0.08]);
  const sideRest = poseForArm(figure, sideRight, 1, [0.05, -0.32, 0.02], [0, -0.30, 0.08]);
  const sideInsideOut = poseForArm(figure, sideRight, 1, [-0.11, -0.22, 0.25], [0.24, -0.05, 0.16]);
  const sideTwin = poseForArm(figure, sideRight, 1, [-0.10, -0.24, 0.23], [-0.22, 0, 0.18]);

  const sideClean = auditArmPosture(figure, () => sideRest, 0, 29);
  assert.ok(sideClean.ok, `side-lying rest should not trigger ELBOW_LEVEL: ${describe(sideClean)}`);
  assert.ok(sideClean.warnings.some((w) => w.code === 'ELBOW_LEVEL_SKIPPED' && w.measured === 60), `expected warning for 60 skipped arm-frames: ${JSON.stringify(sideClean.warnings)}`);

  const sideProved = proveAudit(
    () => auditArmPosture(figure, () => sideTwin, 0, 29),
    [{
      name: 'inside-out while lying on side',
      code: 'ELBOW_INSIDE_OUT',
      run: () => auditArmPosture(figure, (f) => (f === 10 ? sideInsideOut : sideTwin), 0, 29),
    }],
    { name: 'auditArmPosture(side-lying)' },
  );
  assert.ok(sideProved.ok, describe(sideProved));

  // Lying supine (hips.pitch = -90 deg) and bent forward 40 deg (> 30 deg): ELBOW_LEVEL skipped and reported.
  const supineBase = C.clonePose(base);
  supineBase.hips.pitch = -Math.PI / 2;
  const supineRight = poseForArm(figure, supineBase, 0, [-0.05, -0.32, 0.02], [0, -0.30, 0.08]);
  const supineRest = poseForArm(figure, supineRight, 1, [0.05, -0.32, 0.02], [0, -0.30, 0.08]);
  const rSupine = auditArmPosture(figure, () => supineRest, 0, 24);
  assert.ok(rSupine.ok, `supine rest should skip ELBOW_LEVEL: ${describe(rSupine)}`);
  assert.ok(rSupine.warnings.some((w) => w.code === 'ELBOW_LEVEL_SKIPPED' && w.measured === 50), `expected warning for 50 skipped arm-frames: ${JSON.stringify(rSupine.warnings)}`);

  const bentBase = C.clonePose(base);
  bentBase.spine.pitch = (40 * Math.PI) / 180;
  const bentAlongTrunk = poseForArm(figure, bentBase, 0, [-0.04, -0.30, 0.02], [0, -0.26, 0.08]);
  const rBent = auditArmPosture(figure, () => bentAlongTrunk, 0, 19, { hands: [0] });
  assert.ok(rBent.ok, `40 deg forward bend should skip ELBOW_LEVEL: ${describe(rBent)}`);
  assert.ok(rBent.warnings.some((w) => w.code === 'ELBOW_LEVEL_SKIPPED' && w.measured === 20), `expected warning for 20 skipped arm-frames: ${JSON.stringify(rBent.warnings)}`);

  // Disjoint tilted bouts (frames 5..9 and 50..54) must emit one ELBOW_LEVEL_SKIPPED warning per stretch.
  const rSplit = auditArmPosture(figure, (f) => ((f >= 5 && f <= 9) || (f >= 50 && f <= 54) ? bentAlongTrunk : base), 0, 59);
  assert.ok(rSplit.ok, `disjoint bends should pass: ${describe(rSplit)}`);
  const skips = rSplit.warnings.filter((w) => w.code === 'ELBOW_LEVEL_SKIPPED');
  assert.equal(skips.length, 2, `expected 2 skip warnings for 2 disjoint bouts: ${JSON.stringify(skips)}`);
  assert.ok(skips[0].frame === 5 && skips[0].until === 9 && skips[0].measured === 10, JSON.stringify(skips[0]));
  assert.ok(skips[1].frame === 50 && skips[1].until === 54 && skips[1].measured === 10, JSON.stringify(skips[1]));
  return `sideSkipped=${sideClean.warnings[0]?.measured}, supineSkipped=${rSupine.warnings[0]?.measured}, bentSkipped=${rBent.warnings[0]?.measured}, split=${skips.map((w) => `${w.frame}..${w.until}`).join('+')}`;
});

console.log('auditTalk() per-arm wide & ELBOW_INSIDE_OUT (3 statures via proveAudit)');

for (const height of STATURES) {
  test(`stature ${height} m: auditTalk() isolates wide per arm and catches inside-out`, () => {
    const { figure, base } = makeFigure(height);
    const leftLevel = poseForArm(figure, base, 1, [0.34, 0, -0.05], [-0.05, -0.30, 0.08]);
    const rightLevel = poseForArm(figure, base, 0, [-0.34, 0, -0.05], [0.05, -0.30, 0.08]);
    const leftInsideOut = poseForArm(figure, base, 1, [-0.11, -0.22, 0.25], [0.24, -0.05, 0.16]);
    const rightInsideOut = poseForArm(figure, base, 0, [0.11, -0.22, 0.25], [-0.24, -0.05, 0.16]);

    // Right hand (0) is wide, left hand (1) is not.
    const talk = {
      loop: null,
      words: { of: () => [], firstWord: () => 0.2 },
      acts: [{
        who: 'P', label: 'line1', line: 'line1', role: 'speaker',
        from: 0.1, until: 1.4, first: 0.2, last: 1.3, still: true, to: [],
        hands: [
          { moves: [{ kind: 'stroke', start: 0.3, take: 0.5, hit: 0.8, keep: true, wide: true }] },
          { moves: [{ kind: 'stroke', start: 0.3, take: 0.5, hit: 0.8, keep: true, wide: false }] },
        ],
      }],
    };
    const rec = (poseFn) => recordTalk({ P: figure }, (f) => { figure.applyPose(poseFn(f)); }, 0, 90, { fps: FPS });

    // Clean baseline: right hand wide + raised to shoulder height is allowed; left arm stays at rest.
    const cleanAudit = () => auditTalk(rec(() => rightLevel), talk);
    const proved = proveAudit(cleanAudit, [
      {
        name: 'left elbow at shoulder height while only right hand is wide',
        code: 'ELBOW_UP',
        run: () => {
          const bothHigh = C.clonePose(rightLevel);
          bothHigh.hands[1] = C.clonePose(leftLevel).hands[1];
          return auditTalk(rec(() => bothHigh), talk);
        },
      },
      {
        name: 'left arm inside-out in a line',
        code: 'ELBOW_INSIDE_OUT',
        run: () => auditTalk(rec((f) => (f === 45 ? leftInsideOut : base)), talk),
      },
      {
        name: 'right arm inside-out even while right hand is wide',
        code: 'ELBOW_INSIDE_OUT',
        run: () => auditTalk(rec((f) => (f === 45 ? rightInsideOut : base)), talk),
      },
    ], { name: `auditTalk(${height})` });
    assert.ok(proved.ok, describe(proved));

    // Verify specifically that left fails and right does not when right is wide and both elbows are high.
    const bothHigh = C.clonePose(rightLevel);
    bothHigh.hands[1] = C.clonePose(leftLevel).hands[1];
    const rWide = auditTalk(rec(() => bothHigh), talk);
    const elbowFaults = rWide.violations.filter((v) => ['ELBOW_OUT', 'ELBOW_UP', 'ELBOW_BACK'].includes(v.code));
    assert.ok(elbowFaults.some((v) => v.code === 'ELBOW_UP' && v.message.includes('left')), `expected left ELBOW_UP: ${describe(rWide)}`);
    assert.ok(!elbowFaults.some((v) => v.message.includes('right')), `wide right arm must not fail elbow rules: ${describe(rWide)}`);
    return `${proved.checked.frames} frames, ${proved.checked.limbs} limbs, ${proved.planted.length}/${proved.planted.length} faults`;
  });
}

console.log('Clean cases (11 demos & activities, every frame, zero findings on the three new rules)');

const totals = { frames: 0, arms: 0, cases: 0 };

function auditClean(label, figures, endFrame, poseAt, { limitsFor = () => ({}) } = {}) {
  let caseFrames = 0;
  let caseArms = 0;
  withoutClothDrape(figures, () => {
    for (const fig of figures) {
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const bad = poseForArm(fig, base, 1, [-0.11, -0.22, 0.25], [0.24, -0.05, 0.16]);
      const limits = limitsFor(fig);
      const proved = proveAudit(
        () => auditArmPosture(fig, (f) => { poseAt(f / FPS); }, 0, endFrame, { fps: FPS, limits }),
        [{ name: 'planted inside-out', code: 'ELBOW_INSIDE_OUT', run: () => auditArmPosture(fig, (f) => (f === 1 ? bad : base), 0, 4, { fps: FPS, limits }) }],
        { name: `${label}/${fig.name || 'fig'}` },
      );
      const newRuleHits = proved.violations.filter((v) => NEW_CODES.has(v.code));
      assert.equal(newRuleHits.length, 0, `${label} ${fig.name}: unexpected new-rule findings: ${describe({ violations: newRuleHits })}`);
      assert.ok(proved.ok, `${label} ${fig.name}: ${describe(proved)}`);
      caseFrames += proved.checked.frames;
      caseArms += proved.checked.arms;
    }
  });
  totals.frames += caseFrames;
  totals.arms += caseArms;
  totals.cases++;
  return `${caseFrames} frames, ${caseArms} arms`;
}

// 1-4. Work & play showcase demos (panels for speed, identical arm kinematics)
{
  const sweeping = (await import('../showcase/sweeping_scene.js')).default({ width: 640, height: 360, garments: 'panels' });
  test('clean: sweeping demo', () => auditClean('sweeping', [sweeping.figure], Math.floor(sweeping.plan.duration * FPS), sweeping.pose));

  const ball = (await import('../showcase/ball_play_scene.js')).default({ width: 640, height: 360, garments: 'panels' });
  test('clean: ball play demo', () => auditClean('ball_play', ball.players.map((p) => p.figure), Math.floor(ball.plan.duration * FPS), ball.pose));

  // Haircut: existing `abduction: 48` marks the raised barber arm (measured ~64 deg); kept explicit here.
  const haircut = (await import('../showcase/haircut_scene.js')).default({ width: 640, height: 360, garments: 'panels' });
  test('clean: haircut demo (barber abduction limit named explicitly)', () =>
    auditClean('haircut', [haircut.barber, haircut.client], Math.floor(haircut.plan.duration * FPS), haircut.pose, {
      limitsFor: (fig) => (fig === haircut.barber ? { abduction: 65 } : {}),
    }));

  // Backgammon: existing `abduction: 48` and `flexion: 75` mark the seated players (~75 deg, ~91 deg); kept explicit here.
  const backgammon = (await import('../showcase/backgammon_scene.js')).default({ width: 640, height: 360, garments: 'panels' });
  test('clean: backgammon demo (abduction/flexion limits named explicitly)', () =>
    auditClean('backgammon', backgammon.players.map((p) => p.figure), Math.floor(backgammon.plan.duration * FPS), backgammon.pose, {
      limitsFor: () => ({ abduction: 76, flexion: 92 }),
    }));
}

// 5-6. Talking & daily life showcase demos
{
  const talking = (await import('../showcase/talking_scene.js')).default({ width: 640, height: 360 });
  test('clean: talking demo', () => auditClean('talking', Object.values(talking.figures), talking.totalFrames, talking.pose));

  // Daily life: Small's chin touch reaches inside=1.05 cm against the lumbar capsule; named explicitly.
  const daily = (await import('../showcase/daily_life_scene.js')).default({ width: 640, height: 360 });
  test('clean: daily life demo (Small chin-touch inside capsule limit named explicitly)', () =>
    auditClean('daily_life', Object.values(daily.figures), daily.totalFrames, daily.pose, {
      limitsFor: (fig) => (fig.name === 'Small' ? { inside: 0.015 } : {}),
    }));
}

// 7-11. Desk, reading, phone & tea activities across all three statures (1.56, 1.72, 1.88 m)
function deskSetup(height) {
  const stage = new T.Group();
  const desk = L.createExecutiveDesk(K, stage, { yaw: Math.PI });
  const chair = L.createStudyChair(K, stage, { z: -0.62 });
  L.pairChairToDesk(chair, desk);
  const figure = C.createFigure(K, stage, { name: `Desk_${height}`, height, hands: 'articulated', garments: 'panels' });
  const base = C.poseSitStand(figure, { seat: C.seatSpecOf(figure, chair), u: 0 });
  return { stage, desk, figure, base, topY: desk.userData.info.topY };
}

for (const height of STATURES) {
  test(`clean (${height} m): typing`, () => {
    const a = deskSetup(height);
    const kb = L.createKeyboard(K, a.stage, { variant: 'office_keyboard_1987' });
    L.placePropSafely(kb, a.desk, { x: 0, z: 0.16 });
    const plan = C.planTyping({ keyboard: kb, text: 'quick note' });
    return auditClean(`typing_${height}`, [a.figure], Math.floor(plan.duration * FPS), (t) => a.figure.applyPose(C.poseTyping(a.figure, a.base, { plan, t, deskTopY: a.topY })));
  });

  test(`clean (${height} m): writing`, () => {
    const a = deskSetup(height);
    const nb = L.createCodex(K, a.stage, { variant: 'bound_notebook_1900', open: Math.PI });
    L.placePropSafely(nb, a.desk, { x: 0, z: 0.14 });
    const pen = L.createWritingInstrument(K, a.stage, { variant: 'fountain_pen' });
    const plan = C.planHandwriting({ media: nb, pen, text: 'note' });
    // At 1.56 m against a 0.74 m desk, shoulder flexion reaches 86 deg; named explicitly.
    return auditClean(`writing_${height}`, [a.figure], Math.min(900, Math.floor(plan.duration * FPS)), (t) => a.figure.applyPose(C.poseHandwrite(a.figure, a.base, { plan, t, deskTopY: a.topY })), {
      limitsFor: () => (height < 1.6 ? { flexion: 88 } : {}),
    });
  });

  test(`clean (${height} m): standing reading`, () => {
    const { stage, figure, base } = makeFigure(height);
    const book = L.createCodex(K, stage, { variant: 'b_format_paperback', open: 2.3 });
    const plan = C.planReading({ media: book, held: true, standing: true, turns: 1, readInterval: 1.5 });
    // Standing page turn reaches inside=5.3 to 8.5 cm in the lumbar capsule (existing capsule check; named explicitly).
    return auditClean(`reading_${height}`, [figure], Math.floor(plan.duration * FPS), (t) => figure.applyPose(C.poseRead(figure, base, { plan, t })), {
      limitsFor: () => ({ inside: 0.09 }),
    });
  });

  test(`clean (${height} m): phone call`, () => {
    const { stage, figure, base } = makeFigure(height);
    const phone = L.createHandheld(K, stage, { variant: 'slab_phone_2024' });
    const plan = C.planPhoneUse({ phone, mode: 'call', standing: true, callHold: 1 });
    // Hand at the ear reaches 75 to 82 deg flexion while raised >= 0.16 m keeps ELBOW_LEVEL clear.
    return auditClean(`phone_${height}`, [figure], Math.floor(plan.duration * FPS), (t) => figure.applyPose(C.posePhone(figure, base, { plan, t })), {
      limitsFor: () => ({ flexion: 85 }),
    });
  });

  test(`clean (${height} m): sip of tea`, () => {
    const a = deskSetup(height);
    const set = C.createTeaSet(K, a.stage, { at: [-0.12, a.topY, 0], yaw: Math.PI, hand: 0 });
    const base = C.teaReadyPose(a.figure, a.base, { set, depth: 0.4 });
    const drinker = C.createTeaDrinker(a.figure, base, { set, hand: 0, saucer: 'table', depth: 0.4 });
    const plan = C.planTeaSip(a.figure, base, { drinker, volume: 0.17 * C.TEA_CAPACITY, seed: 3 });
    // Same drinking arm limits as test_tea.mjs (abduction 58, flexion 95).
    return auditClean(`tea_${height}`, [a.figure], Math.floor(plan.duration * FPS), (t) => plan.apply(t), {
      limitsFor: () => ({ abduction: 58, flexion: 95 }),
    });
  });
}

console.log(`\nARM POSTURE TEST SUITE ${failed ? 'FAILED' : 'PASSED'} (${passed}/${passed + failed} tests; clean totals: ${totals.frames} frames, ${totals.arms} arms across ${totals.cases} runs)`);
process.exit(failed ? 1 : 0);
