#!/usr/bin/env node
/**
 * NEngine Missing Quality Gates Verification Suite
 *
 * Proves all 6 new quality-gate fault codes through `proveAudit()`:
 *   1. `CLOTH_STRETCH` & `CLOTH_JERK` (`auditClothIntegrity` + `auditMotionEnvelope(..., { cloth: true })`)
 *   2. `REST_HAND_FLOAT` (`auditRestingHands` — armrest, hug back, shoulder pat, chin, forearm isolation)
 *   3. `HELD_UNBALANCED` (`auditHeldBalance` — book cantilever, short pinch, missed thumb, balanced holds)
 *   4. `SUBJECT_OUT_OF_FRAME` (`auditSubjectsInFrame` — orthographic & perspective room framing)
 *   5. `SILHOUETTE_LOST` (`auditSilhouetteSeparation` — dark-on-dark pixel masks & screen-space bboxes)
 *
 * Run: node tests/test_missing_gates.mjs
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as T from 'three';

import { createAtelier, createTheme } from '../src/core/index.js';
import { applyCamSpec, createStageCamera } from '../src/core/camera.js';
import { clonePose, createFigure } from '../src/characters/figures.js';
import {
  CLOTH_INTEGRITY_CODES,
  CLOTH_INTEGRITY_LIMITS,
  auditClothIntegrity as auditClothFromEnvelope,
  auditMotionEnvelope,
} from '../src/validation/motion_envelope.js';
import { auditClothIntegrity } from '../src/validation/motion_continuity.js';
import {
  HELD_BALANCE_LIMITS,
  REST_HAND_LIMITS,
  auditHeldBalance,
  auditRestingHands,
} from '../src/validation/body_gate.js';
import {
  FRAMING_LIMITS,
  SILHOUETTE_LIMITS,
  auditSilhouetteSeparation,
  auditSubjectsInFrame,
} from '../src/validation/sight_crossing_audit.js';
import { proveAudit } from '../src/validation/proof.js';

const K = createAtelier(createTheme('night_study'));
const results = [];
let checks = 0;

function recordProof(gate, code, report) {
  checks++;
  const foundAll = report.planted.every((p) => p.found);
  const summary = report.violations.map((v) => `${v.code}: ${v.message}`).join(' | ');
  assert.equal(report.ok, true, `${gate} (${code}) proveAudit failed: ${summary}`);
  assert.equal(foundAll, true, `${gate} (${code}) missed planted fault`);
  results.push({
    gate,
    code,
    healthyViolations: 0,
    plantedCount: report.planted.length,
    plantedCaught: report.planted.filter((p) => p.found).length,
    status: 'PASS',
  });
}

function ok(cond, msg) {
  checks++;
  assert.ok(cond, msg);
}

// ── 1. CLOTH_STRETCH & CLOTH_JERK ────────────────────────────────────────────

function testClothIntegrity() {
  ok(auditClothIntegrity === auditClothFromEnvelope, 'auditClothIntegrity exported identically from motion_continuity and motion_envelope');
  assert.deepEqual([...CLOTH_INTEGRITY_CODES], ['CLOTH_STRETCH', 'CLOTH_JERK']);
  ok(CLOTH_INTEGRITY_LIMITS.linkStrain === 0.03 && CLOTH_INTEGRITY_LIMITS.badShare === 0.05 && CLOTH_INTEGRITY_LIMITS.maxLinkError === 0.12 && CLOTH_INTEGRITY_LIMITS.maxVertexJerk === 0.035, 'cloth integrity default thresholds match spec');

  // 1A. Analytical cloth sheet: rigid pendulum swing (healthy) vs planted bulk stretch, single-link stretch, and vertex jerk.
  const geo = new T.PlaneGeometry(0.6, 0.8, 12, 16);
  // Shift so top edge sits at y = 0 and hem hangs at y = -0.8
  geo.translate(0, -0.4, 0);
  const restPos = Float32Array.from(geo.attributes.position.array);
  const mesh = new T.Mesh(geo, K.mat('#554840', 0.9, 0));
  mesh.name = 'DrapeSheet';
  const times = Array.from({ length: 24 }, (_, i) => i / 60);

  const runSheet = ({ bulkStretch = 0, singleStretch = 0, jerkMm = 0 } = {}) => {
    const pos = mesh.geometry.attributes.position;
    pos.array.set(restPos);
    pos.needsUpdate = true;
    return auditClothIntegrity(mesh, (t, idx) => {
      // Smooth rigid pendulum rotation about top edge (y = 0): preserves all edge lengths exactly.
      const angle = 0.14 * Math.sin(2 * Math.PI * 1.2 * t);
      const cs = Math.cos(angle);
      const sn = Math.sin(angle);
      for (let v = 0; v < pos.count; v++) {
        const o = v * 3;
        const rx = restPos[o];
        let ry = restPos[o + 1];
        const rz = restPos[o + 2];
        if (bulkStretch > 0 && idx === 12 && ry < -0.5) {
          ry = -0.5 + (ry + 0.5) * (1 + bulkStretch);
        }
        let yRot = ry * cs - rz * sn;
        let zRot = ry * sn + rz * cs;
        if (singleStretch > 0 && idx === 12 && v === pos.count - 1) {
          yRot -= singleStretch;
        }
        if (jerkMm > 0 && idx === 12 && ry < -0.75) {
          zRot += jerkMm / 1000;
        }
        pos.setXYZ(v, rx, yRot, zRot);
      }
      pos.needsUpdate = true;
    }, times);
  };

  const sheetStretchProof = proveAudit(() => runSheet(), [
    { name: 'bulk hem stretch >5% links beyond 3%', code: 'CLOTH_STRETCH', run: () => runSheet({ bulkStretch: 0.07 }) },
    { name: 'single link tear >12% error', code: 'CLOTH_STRETCH', run: () => runSheet({ singleStretch: 0.015 }) },
  ], { name: 'auditClothIntegrity.sheet.stretch' });
  recordProof('auditClothIntegrity (sheet)', 'CLOTH_STRETCH', sheetStretchProof);

  const sheetJerkProof = proveAudit(() => runSheet(), [
    { name: 'hem vertex jumps 50 mm in 1/60 s', code: 'CLOTH_JERK', run: () => runSheet({ jerkMm: 50 }) },
  ], { name: 'auditClothIntegrity.sheet.jerk' });
  recordProof('auditClothIntegrity (sheet)', 'CLOTH_JERK', sheetJerkProof);

  // 1B. Real dressed NEngine figure (overcoat) via auditClothIntegrity & auditMotionEnvelope(..., { cloth: true }).
  const stage = new T.Group();
  const figure = createFigure(K, stage, {
    name: 'Ada',
    height: 1.72,
    coat: 'overcoat',
    garments: 'continuous',
    hands: 'articulated',
    upperBody: 'articulated',
  });
  const base = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  figure.applyPose(base);
  const garmentMesh = figure.garments.parts.find((p) => p.name.endsWith('.garment'));
  ok(Boolean(garmentMesh), 'dressed overcoat figure exposes continuous .garment mesh');

  const figTimes = Array.from({ length: 16 }, (_, i) => i / 60);
  const evalGentle = ({ stretch = false, jerk = false } = {}) => (t, idx) => {
    const p = clonePose(base);
    p.spine.yaw = 0.04 * Math.sin(2 * Math.PI * 0.5 * t);
    figure.applyPose(p);
    if ((stretch || jerk) && idx === 8) {
      const pos = garmentMesh.geometry.attributes.position;
      const half = pos.count >> 1;
      // Row 0 is the coat hem on outer wall [0..48]
      for (let v = 0; v < 49 && v < half; v++) {
        if (stretch) pos.setY(v, pos.getY(v) - 0.10);
        if (jerk) pos.setZ(v, pos.getZ(v) + 0.065);
      }
      pos.needsUpdate = true;
    }
  };

  const figClothProof = proveAudit(
    () => auditClothIntegrity(figure, evalGentle(), figTimes, { restFromFirst: true }),
    [
      { name: 'overcoat hem stretched 100 mm', code: 'CLOTH_STRETCH', run: () => auditClothIntegrity(figure, evalGentle({ stretch: true }), figTimes, { restFromFirst: true }) },
      { name: 'overcoat hem snapped 65 mm in one frame', code: 'CLOTH_JERK', run: () => auditClothIntegrity(figure, evalGentle({ jerk: true }), figTimes, { restFromFirst: true }) },
    ],
    { name: 'auditClothIntegrity.figure' },
  );
  recordProof('auditClothIntegrity (figure)', 'CLOTH_STRETCH + CLOTH_JERK', figClothProof);

  // Seamless hook in auditMotionEnvelope({ cloth: true })
  const envClothProof = proveAudit(
    () => auditMotionEnvelope(figure, (f) => evalGentle()(f / 60, Math.round(f)), 0, 15, { fps: 60, cloth: { restFromFirst: true } }),
    [
      {
        name: 'auditMotionEnvelope cloth hook catches stretch',
        code: 'CLOTH_STRETCH',
        run: () => auditMotionEnvelope(figure, (f) => evalGentle({ stretch: true })(f / 60, Math.round(f)), 0, 15, { fps: 60, cloth: { restFromFirst: true } }),
      },
      {
        name: 'auditMotionEnvelope cloth hook catches jerk',
        code: 'CLOTH_JERK',
        run: () => auditMotionEnvelope(figure, (f) => evalGentle({ jerk: true })(f / 60, Math.round(f)), 0, 15, { fps: 60, cloth: { restFromFirst: true } }),
      },
    ],
    { name: 'auditMotionEnvelope.clothHook' },
  );
  recordProof('auditMotionEnvelope (cloth hook)', 'CLOTH_STRETCH + CLOTH_JERK', envClothProof);

  // Guardrail: empty cloth input triggers NOTHING_CHECKED
  const emptyCloth = auditClothIntegrity([], () => {}, [0, 1 / 60]);
  ok(!emptyCloth.ok && emptyCloth.violations.some((v) => v.code === 'NOTHING_CHECKED'), 'empty cloth input fails with NOTHING_CHECKED');
}

// ── 2. REST_HAND_FLOAT ───────────────────────────────────────────────────────

function worldVertexBox(obj) {
  obj.updateMatrixWorld(true);
  const box = new T.Box3();
  const v = new T.Vector3();
  obj.traverse((o) => {
    if (!o.isMesh || !o.visible || !o.geometry?.attributes?.position) return;
    const pos = o.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
      box.expandByPoint(v);
    }
  });
  return box;
}

function testRestingHands() {
  ok(REST_HAND_LIMITS.default === 0.008 && REST_HAND_LIMITS.hug_back === 0.006 && REST_HAND_LIMITS.shoulder_pat === 0.004 && REST_HAND_LIMITS.chin === 0.004, 'resting hand default limits match spec');

  // 2A. Armrest rest (> 8 mm) + forearm isolation check
  const stage = new T.Group();
  const fig = createFigure(K, stage, {
    name: 'Sitter',
    height: 1.72,
    coat: 'jacket',
    hands: 'articulated',
    upperBody: 'articulated',
  });
  const seated = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: 0.45 });
  seated.hands[0].pos = [-0.27, 0.72, 0.24];
  seated.hands[0].shape = 'palm_open';
  fig.applyPose(seated);
  stage.updateMatrixWorld(true);

  // Measure live deformed hand vertices so we place the armrest top flush beneath the resting hand.
  const handBox = worldVertexBox(fig.arms[0].rig.root);
  const handCenter = handBox.getCenter(new T.Vector3());
  const armTopY = handBox.min.y - 0.001; // 1 mm clearance -> healthy
  const armrest = new T.Mesh(new T.BoxGeometry(0.20, 0.04, 0.36), K.mat('#6E4E34', 0.8, 0));
  armrest.name = 'Armrest';
  armrest.position.set(handCenter.x, armTopY - 0.02, handCenter.z);
  stage.add(armrest);

  // Also add a forearm pad touching the forearm directly — proves touching forearm cannot mask floating hand!
  const elbowPos = fig.state.hands[0].elbow.clone();
  const wristPos = fig.state.hands[0].wrist.clone();
  const foreMid = elbowPos.clone().lerp(wristPos, 0.5);
  const forearmPad = new T.Mesh(new T.BoxGeometry(0.08, 0.04, 0.08), K.mat('#6E4E34', 0.8, 0));
  forearmPad.name = 'ForearmBar';
  forearmPad.position.set(foreMid.x, foreMid.y - 0.04, foreMid.z);
  stage.add(forearmPad);

  const restArmrestProof = proveAudit(
    () => auditRestingHands(fig, armrest, { hands: [0], kind: 'armrest' }),
    [
      {
        name: 'hand floating 18 mm above armrest',
        code: 'REST_HAND_FLOAT',
        plant: () => {
          armrest.position.y -= 0.018;
          return () => { armrest.position.y += 0.018; };
        },
      },
      {
        name: 'hand floating 18 mm even while forearm rests on forearm bar',
        code: 'REST_HAND_FLOAT',
        run: () => {
          armrest.position.y -= 0.018;
          try {
            return auditRestingHands(fig, [armrest, forearmPad], { hands: [0], kind: 'armrest' });
          } finally {
            armrest.position.y += 0.018;
          }
        },
      },
    ],
    { name: 'auditRestingHands.armrest' },
  );
  recordProof('auditRestingHands (armrest)', 'REST_HAND_FLOAT', restArmrestProof);

  // 2B. Partner hug back (> 6 mm) and shoulder pat (> 4 mm) + chin (> 4 mm)
  const pairStage = new T.Group();
  const actor = createFigure(K, pairStage, { name: 'Actor', height: 1.72, coat: 'shirt', hands: 'articulated', upperBody: 'articulated' });
  const partner = createFigure(K, pairStage, { name: 'Partner', height: 1.72, coat: 'shirt', hands: 'articulated', upperBody: 'articulated' });
  const aPose = actor.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  const pPose = partner.restPose({ x: 0, y: 0, z: 0.48, yaw: Math.PI });
  // Place actor's right hand touching partner's torso surface
  aPose.hands[0].pos = [-0.08, 1.18, 0.36];
  actor.applyPose(aPose);
  partner.applyPose(pPose);
  pairStage.updateMatrixWorld(true);

  // Calibrate exact flush offset using a virtual back surface aligned to the actor's hand
  const partnerBack = new T.Mesh(new T.BoxGeometry(0.32, 0.44, 0.14), K.mat('#404550', 0.85, 0));
  partnerBack.name = 'PartnerBack';
  const aHandBox = worldVertexBox(actor.arms[0].rig.root);
  const aHandCenter = aHandBox.getCenter(new T.Vector3());
  partnerBack.position.set(aHandCenter.x, aHandCenter.y, aHandBox.max.z + 0.071); // 1 mm gap
  pairStage.add(partnerBack);

  const hugProof = proveAudit(
    () => auditRestingHands(actor, null, { targets: [{ figure: actor, hand: 0, kind: 'hug_back', surface: partnerBack }] }),
    [
      {
        name: 'hug hand hovers 7.5 mm off partner back (> 6 mm limit)',
        code: 'REST_HAND_FLOAT',
        plant: () => {
          partnerBack.position.z += 0.0075;
          return () => { partnerBack.position.z -= 0.0075; };
        },
      },
    ],
    { name: 'auditRestingHands.hug_back' },
  );
  recordProof('auditRestingHands (hug_back 6mm)', 'REST_HAND_FLOAT', hugProof);

  const patProof = proveAudit(
    () => auditRestingHands(actor, null, { targets: [{ figure: actor, hand: 0, kind: 'shoulder_pat', surface: partnerBack }] }),
    [
      {
        name: 'shoulder pat hand hovers 5.5 mm off shoulder (> 4 mm limit)',
        code: 'REST_HAND_FLOAT',
        plant: () => {
          partnerBack.position.z += 0.0055;
          return () => { partnerBack.position.z -= 0.0055; };
        },
      },
    ],
    { name: 'auditRestingHands.shoulder_pat' },
  );
  recordProof('auditRestingHands (shoulder_pat 4mm)', 'REST_HAND_FLOAT', patProof);

  // 2C. Chin rest (> 4 mm) targeting own head automatically (`kind: 'chin'`)
  const chinStage = new T.Group();
  const thinker = createFigure(K, chinStage, { name: 'Thinker', height: 1.72, coat: 'shirt', hands: 'articulated', upperBody: 'articulated' });
  const tBase = thinker.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  thinker.applyPose(tBase);
  chinStage.updateMatrixWorld(true);
  const headBox = worldVertexBox(thinker.head);
  const chinPose = clonePose(tBase);
  // Bring right hand up to touch lower chin
  chinPose.hands[0].pos = [0.0, headBox.min.y - 0.01, headBox.max.z - 0.01];
  thinker.applyPose(chinPose);
  chinStage.updateMatrixWorld(true);
  const chinProbe = auditRestingHands(thinker, null, { hands: [0], kind: 'chin' });
  // Pull hand inward by measured gap so healthy twin sits cleanly within 4 mm of jaw
  if (chinProbe.measured[0].gap > 0.002) {
    chinPose.hands[0].pos[2] -= (chinProbe.measured[0].gap + 0.004);
    chinPose.hands[0].pos[1] += 0.02;
    thinker.applyPose(chinPose);
    chinStage.updateMatrixWorld(true);
  }
  const chinProof = proveAudit(
    () => auditRestingHands(thinker, null, { hands: [0], kind: 'chin' }),
    [
      {
        name: 'pondering hand floats 25 mm in front of jaw (> 4 mm limit)',
        code: 'REST_HAND_FLOAT',
        plant: () => {
          const away = clonePose(chinPose);
          away.hands[0].pos[2] += 0.04;
          thinker.applyPose(away);
          return () => { thinker.applyPose(chinPose); };
        },
      },
    ],
    { name: 'auditRestingHands.chin' },
  );
  recordProof('auditRestingHands (chin 4mm)', 'REST_HAND_FLOAT', chinProof);

  // Multi-frame stationary gating: moving hand does not trigger, stationary floating hand does.
  const movingRep = auditRestingHands(fig, armrest, {
    hands: [0],
    kind: 'armrest',
    frames: [0, 1, 2, 3, 4],
    fps: 60,
    evalFrame: (f) => {
      const p = clonePose(seated);
      // Moves rapidly upward at 0.6 m/s (10 mm/frame) well above stationarySpeed (0.04 m/s)
      p.hands[0].pos = [-0.27, 0.72 + f * 0.01, 0.24];
      return p;
    },
  });
  ok(movingRep.ok, 'rapidly moving hand above armrest is skipped by stationary filter');

  // Guardrail: no targets produces NOTHING_CHECKED
  const emptyRest = auditRestingHands(fig, null);
  ok(!emptyRest.ok && emptyRest.violations.some((v) => v.code === 'NOTHING_CHECKED'), 'resting hands with no targets fails with NOTHING_CHECKED');
}

// ── 3. HELD_UNBALANCED ───────────────────────────────────────────────────────

function testHeldBalance() {
  ok(HELD_BALANCE_LIMITS.minPinchSpanRatio === 0.35 && HELD_BALANCE_LIMITS.supportMargin === 0.015, 'held balance default limits match spec');

  // Heavy hardcover book: 240 mm long (X) × 30 mm thick (Y) × 170 mm wide (Z), centered at origin.
  const bookBox = { min: [-0.12, -0.015, -0.085], max: [0.12, 0.015, 0.085], name: 'HardcoverFolio' };

  // Healthy twin 1: held along the 240 mm long edge with 4 fingers underneath reaching past CoG (0, 0)
  const balancedLongEdge = {
    id: 'Giver',
    fingers: [
      [-0.045, -0.015, -0.04],
      [-0.015, -0.015, 0.025],
      [0.015, -0.015, 0.028],
      [0.045, -0.015, 0.015],
    ],
    palm: [[-0.02, -0.015, -0.075], [0.02, -0.015, -0.075]],
    thumb: [[-0.01, 0.015, -0.035]],
    digitsTouching: 5,
  };

  // Planted fault 1: classic cantilever defect — 18% of one short edge, CoG 77 mm past fingertips, no thumb on top
  const cantileverShortEnd = {
    id: 'Giver',
    fingers: [
      [-0.118, -0.015, -0.03],
      [-0.077, -0.015, -0.01],
      [-0.077, -0.015, 0.015],
      [-0.118, -0.015, 0.03],
    ],
    digitsTouching: 4,
  };

  // Planted fault 2: weak pinch spanning only 20% (< 35%) of 240 mm balance span
  const weakPinch = {
    id: 'Giver',
    fingers: [[-0.12, -0.015, -0.025], [-0.072, -0.015, 0.025], [-0.12, -0.015, 0.025]],
    thumb: [[-0.08, 0.015, 0.0]],
    digitsTouching: 4,
  };

  // Planted fault 3: thumb missed target
  const missedThumb = { ...balancedLongEdge, thumbMissed: true };

  const bookProof = proveAudit(
    () => auditHeldBalance(balancedLongEdge, bookBox),
    [
      { name: 'book held by 18% of short end with CoG 77 mm past fingertips', code: 'HELD_UNBALANCED', run: () => auditHeldBalance(cantileverShortEnd, bookBox) },
      { name: 'opposing thumb pinch spanning only 20% (< 35%) of balance span', code: 'HELD_UNBALANCED', run: () => auditHeldBalance(weakPinch, bookBox) },
      { name: 'missed thumb target reported on grip', code: 'HELD_UNBALANCED', run: () => auditHeldBalance(missedThumb, bookBox) },
    ],
    { name: 'auditHeldBalance.book' },
  );
  recordProof('auditHeldBalance (book cantilever)', 'HELD_UNBALANCED', bookProof);

  // Healthy twin 2: opposing thumb + fingers spanning 46% (>= 35%) of balance span
  const strongPinch = {
    id: 'Carrier',
    fingers: [[-0.12, -0.015, -0.03], [-0.01, -0.015, 0.03], [-0.12, -0.015, 0.03]],
    thumb: [[-0.02, 0.015, 0.0]],
    digitsTouching: 5,
  };
  const strongRep = auditHeldBalance(strongPinch, bookBox);
  ok(strongRep.ok && strongRep.metrics.spanRatio >= 0.35 && strongRep.metrics.hasOpposingPinch, `strong opposing pinch passes (spanRatio=${strongRep.metrics.spanRatio})`);

  // Healthy twin 3: two-handed hold supporting opposite ends
  const twoHands = {
    id: 'Reader',
    fingers: [[-0.11, -0.015, -0.02], [-0.08, -0.015, 0.02]],
    secondHand: [[0.11, -0.015, -0.02], [0.08, -0.015, 0.02]],
  };
  ok(auditHeldBalance(twoHands, bookBox).ok, 'two-handed hold across CoM passes');

  // Real NEngine figure holding a Three.js book mesh on a palm-up open hand
  const stage = new T.Group();
  const fig = createFigure(K, stage, { name: 'Holder', height: 1.72, coat: 'shirt', hands: 'articulated', upperBody: 'articulated' });
  const pose = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  pose.hands[0].pos = [-0.22, 1.05, 0.32];
  pose.hands[0].roll = Math.PI;
  pose.hands[0].shape = 'palm_open';
  fig.applyPose(pose);
  stage.updateMatrixWorld(true);
  const hBox = worldVertexBox(fig.arms[0].rig.root);
  const hCenter = hBox.getCenter(new T.Vector3());
  const bookMesh = new T.Mesh(new T.BoxGeometry(0.24, 0.03, 0.17), K.mat('#623426', 0.85, 0));
  bookMesh.name = 'FolioMesh';
  bookMesh.position.set(hCenter.x, hBox.max.y + 0.014, hCenter.z);
  stage.add(bookMesh);

  const figBookProof = proveAudit(
    () => auditHeldBalance({ figure: fig, hand: 0 }, bookMesh),
    [
      {
        name: 'book mesh cantilevered 105 mm past figure hand',
        code: 'HELD_UNBALANCED',
        plant: () => {
          bookMesh.position.x += 0.105;
          return () => { bookMesh.position.x -= 0.105; };
        },
      },
    ],
    { name: 'auditHeldBalance.figureMesh' },
  );
  recordProof('auditHeldBalance (figure + mesh)', 'HELD_UNBALANCED', figBookProof);

  // Guardrail: missing prop triggers NOTHING_CHECKED
  const emptyProp = auditHeldBalance(balancedLongEdge, null);
  ok(!emptyProp.ok && emptyProp.violations.some((v) => v.code === 'NOTHING_CHECKED'), 'missing prop fails with NOTHING_CHECKED');
}

// ── 4. SUBJECT_OUT_OF_FRAME ──────────────────────────────────────────────────

function testSubjectsInFrame() {
  ok(FRAMING_LIMITS.margin === 0.03 && FRAMING_LIMITS.maxOutsideShare === 0.15, 'framing default limits match spec');

  // 4A. Orthographic stage camera (azimuth 39 deg, elevation 30 deg, halfHeight 2.65, 16:9)
  const orthoCam = createStageCamera();
  applyCamSpec(orthoCam, { azimuth: 39, elevation: 30, target: [0, 0.9, 0], halfHeight: 2.65 }, 16 / 9);
  orthoCam.updateMatrixWorld(true);

  const makeBoxObj = (name, x, y, z, w, h, d) => {
    const m = new T.Mesh(new T.BoxGeometry(w, h, d), K.mat('#777066', 0.8, 0));
    m.name = name;
    m.position.set(x, y, z);
    return m;
  };

  // Compact well-framed room layout: every focal object sits cleanly inside [-0.97, 0.97] NDC.
  const room = new T.Group();
  const desk = makeBoxObj('Desk', 0.1, 0.38, -0.35, 1.1, 0.76, 0.6);
  const bookcase = makeBoxObj('Bookcase', -1.0, 1.0, -1.1, 0.8, 1.9, 0.35);
  const clock = makeBoxObj('Clock', -0.25, 1.05, -1.1, 0.42, 2.0, 0.32);
  const armchair = makeBoxObj('Armchair', -0.95, 0.48, 0.2, 0.72, 0.92, 0.72);
  const hearth = makeBoxObj('Hearth', -1.45, 0.7, -0.5, 0.35, 1.35, 1.0);
  const bust = makeBoxObj('Bust', -1.0, 2.05, -1.1, 0.25, 0.32, 0.25);
  room.add(desk, bookcase, clock, armchair, hearth, bust);
  room.updateMatrixWorld(true);

  const subjects = [
    { name: 'Desk', object: desk },
    { name: 'Bookcase', object: bookcase },
    { name: 'Clock', object: clock },
    { name: 'Armchair', object: armchair },
    { name: 'Hearth', object: hearth },
    { name: 'Bust', object: bust },
    { name: 'OffstageDoor', box: { min: [5.5, 0, -1], max: [6.5, 2.1, -0.9] }, primary: false },
  ];

  const orthoProof = proveAudit(
    () => auditSubjectsInFrame(orthoCam, subjects),
    [
      {
        name: 'wide room layout clips hearth & bust past left/right NDC edges',
        code: 'SUBJECT_OUT_OF_FRAME',
        plant: () => {
          const oldHx = hearth.position.x;
          const oldBx = bust.position.x;
          hearth.position.x = -5.4;
          bust.position.x = 5.2;
          return () => { hearth.position.x = oldHx; bust.position.x = oldBx; };
        },
      },
      {
        name: 'focal object grazes frame border inside 0.03 NDC margin',
        code: 'SUBJECT_OUT_OF_FRAME',
        run: () => {
          // Compute world position right at NDC x = 0.985 (inside [-1,1] but past 0.03 margin)
          const invPV = new T.Matrix4().multiplyMatrices(orthoCam.projectionMatrix, orthoCam.matrixWorldInverse).invert();
          const p = new T.Vector3(0.985, 0.0, 0.0).applyMatrix4(invPV);
          const edgeObj = makeBoxObj('EdgeProp', p.x, p.y, p.z, 0.02, 0.02, 0.02);
          return auditSubjectsInFrame(orthoCam, [...subjects, { name: 'EdgeProp', object: edgeObj }]);
        },
      },
    ],
    { name: 'auditSubjectsInFrame.ortho' },
  );
  recordProof('auditSubjectsInFrame (ortho)', 'SUBJECT_OUT_OF_FRAME', orthoProof);

  // 4B. Perspective camera
  const perspCam = new T.PerspectiveCamera(45, 16 / 9, 0.1, 50);
  perspCam.position.set(0, 1.4, 4.5);
  perspCam.lookAt(0, 1.0, 0);
  perspCam.updateMatrixWorld(true);
  perspCam.updateProjectionMatrix();

  const focal = makeBoxObj('HeroFigure', 0, 0.9, 0, 0.5, 1.7, 0.4);
  const perspProof = proveAudit(
    () => auditSubjectsInFrame(perspCam, { HeroFigure: focal }),
    [
      {
        name: 'subject shifted past right frustum boundary',
        code: 'SUBJECT_OUT_OF_FRAME',
        plant: () => {
          focal.position.x = 4.2;
          return () => { focal.position.x = 0; };
        },
      },
      {
        name: 'subject placed behind perspective camera',
        code: 'SUBJECT_OUT_OF_FRAME',
        plant: () => {
          focal.position.z = 7.0;
          return () => { focal.position.z = 0; };
        },
      },
    ],
    { name: 'auditSubjectsInFrame.perspective' },
  );
  recordProof('auditSubjectsInFrame (persp)', 'SUBJECT_OUT_OF_FRAME', perspProof);

  // Guardrail: empty subjects triggers NOTHING_CHECKED
  const emptyFrame = auditSubjectsInFrame(orthoCam, []);
  ok(!emptyFrame.ok && emptyFrame.violations.some((v) => v.code === 'NOTHING_CHECKED'), 'empty subjects fails with NOTHING_CHECKED');
}

// ── 5. SILHOUETTE_LOST ───────────────────────────────────────────────────────

function paintRGBA(width, height, bgRGB, drawFn) {
  const buf = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    buf[o] = bgRGB[0];
    buf[o + 1] = bgRGB[1];
    buf[o + 2] = bgRGB[2];
    buf[o + 3] = 255;
  }
  drawFn?.(buf);
  return buf;
}

function testSilhouetteSeparation() {
  ok(SILHOUETTE_LIMITS.minLumaDiff === 0.035 && SILHOUETTE_LIMITS.maxLostShare === 0.60, 'silhouette default limits match spec');

  const W = 96;
  const H = 96;
  // Circular dark subject mask centered at (48, 48), radius 20
  const mask = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if ((x - 48) ** 2 + (y - 48) ** 2 <= 20 * 20) mask[y * W + x] = 1;
    }
  }

  const renderMasked = (fgRGB, bgRGB, rimShare = 0) => paintRGBA(W, H, bgRGB, (buf) => {
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const idx = y * W + x;
        if (!mask[idx]) continue;
        const o = idx * 4;
        buf[o] = fgRGB[0];
        buf[o + 1] = fgRGB[1];
        buf[o + 2] = fgRGB[2];
      }
    }
    if (rimShare > 0) {
      // Brighten a background arc covering `rimShare` of the circle angle around the subject.
      const maxAngle = rimShare * 2 * Math.PI;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const idx = y * W + x;
          if (mask[idx]) continue;
          const r = Math.hypot(x - 48, y - 48);
          if (r > 28) continue;
          const ang = (Math.atan2(y - 48, x - 48) + 2 * Math.PI) % (2 * Math.PI);
          if (ang <= maxAngle) {
            const o = idx * 4;
            buf[o] = 95; buf[o + 1] = 92; buf[o + 2] = 98;
          }
        }
      }
    }
  });

  // 5A. Pixel mask silhouette audit
  const healthyMaskBuf = renderMasked([26, 24, 24], [64, 60, 58]); // diff ~0.145 >= 0.035
  const meltedMaskBuf = renderMasked([26, 24, 24], [30, 28, 28]); // diff ~0.016 < 0.035 over 100%
  const weakRimMaskBuf = renderMasked([26, 24, 24], [30, 28, 28], 0.25); // 75% melted > 60%
  const halfRimMaskBuf = renderMasked([26, 24, 24], [30, 28, 28], 0.50); // 50% melted <= 60%

  const maskProof = proveAudit(
    () => auditSilhouetteSeparation(healthyMaskBuf, W, H, { DarkCoat: mask }),
    [
      {
        name: 'dark coat melts into unlit charcoal wall (diff ~0.016 over 100% perimeter)',
        code: 'SILHOUETTE_LOST',
        run: () => auditSilhouetteSeparation(meltedMaskBuf, W, H, { DarkCoat: mask }),
      },
      {
        name: 'weak rim light leaves 75% of dark coat perimeter lost (> 60% limit)',
        code: 'SILHOUETTE_LOST',
        run: () => auditSilhouetteSeparation(weakRimMaskBuf, W, H, { DarkCoat: mask }),
      },
    ],
    { name: 'auditSilhouetteSeparation.mask' },
  );
  recordProof('auditSilhouetteSeparation (mask)', 'SILHOUETTE_LOST', maskProof);
  ok(auditSilhouetteSeparation(halfRimMaskBuf, W, H, { DarkCoat: mask }).ok, '50% rim separation stays under 60% lost limit');

  // 5B. Screen-space bounding box silhouette audit
  const boxRegion = { name: 'ObsidianBird', x: 30, y: 26, width: 34, height: 42 };
  const paintBox = (fgRGB, bgRGB) => paintRGBA(W, H, bgRGB, (buf) => {
    for (let y = boxRegion.y; y < boxRegion.y + boxRegion.height; y++) {
      for (let x = boxRegion.x; x < boxRegion.x + boxRegion.width; x++) {
        const o = (y * W + x) * 4;
        buf[o] = fgRGB[0];
        buf[o + 1] = fgRGB[1];
        buf[o + 2] = fgRGB[2];
      }
    }
  });

  const healthyBoxBuf = paintBox([18, 18, 20], [54, 52, 58]); // diff ~0.135
  const meltedBoxBuf = paintBox([18, 18, 20], [22, 22, 24]); // diff ~0.016

  const boxProof = proveAudit(
    () => auditSilhouetteSeparation(healthyBoxBuf, W, H, [boxRegion]),
    [
      {
        name: 'dark silhouette box melts into near-black backdrop',
        code: 'SILHOUETTE_LOST',
        run: () => auditSilhouetteSeparation(meltedBoxBuf, W, H, [boxRegion]),
      },
    ],
    { name: 'auditSilhouetteSeparation.bbox' },
  );
  recordProof('auditSilhouetteSeparation (bbox)', 'SILHOUETTE_LOST', boxProof);

  // Guardrail: empty regions triggers NOTHING_CHECKED
  const emptySil = auditSilhouetteSeparation(healthyBoxBuf, W, H, []);
  ok(!emptySil.ok && emptySil.violations.some((v) => v.code === 'NOTHING_CHECKED'), 'empty regions fails with NOTHING_CHECKED');
}

export function runMissingGatesTests() {
  testClothIntegrity();
  testRestingHands();
  testHeldBalance();
  testSubjectsInFrame();
  testSilhouetteSeparation();

  console.log('\nMissing Quality Gates — proveAudit() Summary:');
  for (const r of results) {
    console.log(`  [${r.status}] ${r.gate} | ${r.code} | healthy=${r.healthyViolations} violations | planted=${r.plantedCaught}/${r.plantedCount} caught`);
  }
  console.log(`\nAll missing quality gates passed (${checks} checks, ${results.length} proveAudit suites).`);
  return checks;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) runMissingGatesTests();
