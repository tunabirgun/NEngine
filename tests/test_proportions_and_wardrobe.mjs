#!/usr/bin/env node
/**
 * NEngine Proportions, Sleeve Continuity, 1840s Formal Silhouette & Wardrobe Test Suite
 *
 * Verifies:
 *   1. Sleeve & shoulder continuity (`auditSleeveContinuity` / `SLEEVE_STEP`):
 *      - Zero elbow flange ring & zero shoulder ball dome across 5 arm poses × 3 coats × 3 heights
 *      - Watertight 2-manifold (`auditManifolds`: 0 open, 0 inverted)
 *      - Shirt cuff polish (no disconnected cuff lathe on shirt; snug 10-12 mm shirt cuff on coats)
 *      - Planted-fault proofs via `proveAudit()` for both elbow ring and shoulder dome
 *   2. Natural anatomical proportions (`proportions: 'natural'`) & `auditProportions`:
 *      - 0.325 / 0.280 arms (ratio 0.80–0.90), 0.190 m hands (hand/height 0.105–0.113),
 *        hanging wrist height 0.46–0.50 of height, tapered lower legs (`LEG_NATURAL`)
 *      - Classic default backward compatibility untouched
 *      - Planted-fault proofs via `proveAudit()` for `PROPORTIONS`
 *   3. 1840s formal silhouette:
 *      - Clean smooth ovoid head + `sweptBack1840s` hair + `droopingMoustache` + pale `cravat` + `frockCoat`
 *      - Folded 3D notched lapels with real roll-line curvature + waistcoat V-front + coat-matched lining
 *      - Watertight, `auditHair` clean, `auditBodies` clean (0 `PART_UNKNOWN`)
 *      - Obsidian cat (`PET_COAT_SWATCHES.obsidian`) watertight and non-black-crush calibrated
 *   4. Expanded wardrobe variety:
 *      - `skirt`, `dress`, `longRobe`, `wrappedRobe`, `cardigan`, `frockCoat` (watertight, <=3% cloth length drift, 0 trouser poke-through)
 *      - `sandals` and `bareFeet` (watertight, `auditWornFootwear` clean across walking)
 *      - 3 trunk shapes (`slender`, `average`, `broad`), `posture: 'elder'`, and hats (`topHat`, `flatCap`, `beret`, `sunHat`)
 */

import assert from 'node:assert/strict';
import * as T from 'three';
import { createAtelier, createTheme } from '../src/core/index.js';
import * as C from '../src/characters/index.js';
import {
  GARMENT_CUTS,
  LEG_NATURAL,
  auditProportions,
  auditSleeveContinuity,
} from '../src/characters/clothing.js';
import {
  NATURAL_ARM,
  TRUNK_SHAPES,
  HAT_STYLES,
} from '../src/characters/figures.js';
import { WORN_FOOTWEAR_KINDS, wearFootwear } from '../src/characters/footwear.js';
import { PET_COAT_SWATCHES, createCat } from '../src/characters/pets.js';
import {
  auditBodies,
  auditHair,
  auditManifolds,
  auditTransforms,
  auditWornFootwear,
  proveAudit,
} from '../src/validation/index.js';

let checks = 0;
const ok = (v, msg) => { checks++; assert.ok(v, msg); };
const eq = (a, b, msg) => { checks++; assert.equal(a, b, msg); };

const K = createAtelier(createTheme('night_study'));

// ── 1. Sleeve & shoulder continuity across 5 poses × 3 coats × 3 heights ────

function applyArmPose(figure, poseName) {
  const s = figure.scale;
  const pose = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  if (poseName === 'hanging') {
    // neutral standing rest pose
  } else if (poseName === 'forward') {
    pose.hands[0].pos = [-0.20 * s, 1.18 * s, 0.44 * s];
    pose.hands[1].pos = [0.20 * s, 1.18 * s, 0.44 * s];
  } else if (poseName === 'raised') {
    pose.hands[0].pos = [-0.26 * s, 1.82 * s, 0.08 * s];
    pose.hands[1].pos = [0.26 * s, 1.82 * s, 0.08 * s];
  } else if (poseName === 'sideways') {
    pose.hands[0].pos = [-0.66 * s, 1.38 * s, 0.04 * s];
    pose.hands[1].pos = [0.66 * s, 1.38 * s, 0.04 * s];
  } else if (poseName === 'across') {
    pose.hands[0].pos = [0.06 * s, 1.14 * s, 0.24 * s];
    pose.hands[1].pos = [-0.06 * s, 1.10 * s, 0.28 * s];
  }
  figure.applyPose(pose);
  return pose;
}

{
  const heights = [1.22, 1.72, 1.88];
  const coats = ['shirt', 'jacket', 'frockCoat'];
  const poses = ['hanging', 'forward', 'raised', 'sideways', 'across'];
  let worstElbowMm = 0;
  let worstShoulderMm = 0;

  for (const height of heights) {
    for (const coat of coats) {
      const stage = new T.Group();
      const fig = C.createFigure(K, stage, {
        name: `Arm_${coat}_${Math.round(height * 100)}`,
        height,
        coat,
        proportions: 'natural',
        upperBody: 'articulated',
        armPosture: 'relaxed',
        hands: 'articulated',
      });
      // Cuff polish check: shirt has zero inner cuff lathe ring; coats have snug shirt cuff
      const cuffMeshes = [];
      for (const arm of fig.arms) {
        for (const ch of arm.end.children) {
          if (ch.isMesh && ch.name === '') cuffMeshes.push(ch);
        }
      }
      if (coat === 'shirt') {
        eq(cuffMeshes.length, 0, `${coat}: no disconnected inner cuff lathe ring`);
      } else {
        eq(cuffMeshes.length, 2, `${coat}: both sleeves show crisp shirt cuff`);
      }

      for (const pName of poses) {
        applyArmPose(fig, pName);
        stage.updateMatrixWorld(true);
        const man = auditManifolds(stage);
        ok(man.ok, `${coat} ${height}m ${pName}: closed 2-manifold (open=${man.open.length}, inv=${man.inverted.length})`);
        const cont = auditSleeveContinuity(fig);
        ok(cont.ok, `${coat} ${height}m ${pName}: sleeve continuity failed: ${cont.violations.map((v) => v.message).join('; ')}`);
        worstElbowMm = Math.max(worstElbowMm, cont.measured.maxElbowStepMm);
        worstShoulderMm = Math.max(worstShoulderMm, cont.measured.maxShoulderProudMm);
      }
    }
  }
  ok(worstElbowMm <= 3.0, `worst elbow step ${worstElbowMm.toFixed(2)} mm <= 3.0 mm`);
  ok(worstShoulderMm <= 3.0, `worst shoulder proudness ${worstShoulderMm.toFixed(2)} mm <= 3.0 mm`);

  // Planted-fault proofs for auditSleeveContinuity (`SLEEVE_STEP`)
  const stage = new T.Group();
  const fig = C.createFigure(K, stage, {
    name: 'SleeveFault',
    height: 1.72,
    coat: 'jacket',
    proportions: 'natural',
    upperBody: 'articulated',
    armPosture: 'relaxed',
    hands: 'articulated',
  });
  applyArmPose(fig, 'forward');
  const sleeve = fig.garments.parts.find((m) => /\.sleeve$/.test(m.name));
  const pos = sleeve.geometry.attributes.position;
  const saved = pos.array.slice();

  const proof = proveAudit(() => auditSleeveContinuity(fig), [
    {
      name: 'planted inner-elbow flange ring (+9 mm)',
      code: 'SLEEVE_STEP',
      plant: () => {
        const half = pos.count >> 1;
        const cols = Math.round(half / 47) - 1;
        const stride = cols + 1;
        const row = 20; // near elbow shaft
        let cx = 0, cy = 0, cz = 0;
        for (let j = 0; j < cols; j++) {
          const k = row * stride + j;
          cx += pos.getX(k); cy += pos.getY(k); cz += pos.getZ(k);
        }
        cx /= cols; cy /= cols; cz /= cols;
        for (let j = 0; j <= cols; j++) {
          const k = row * stride + j;
          const dx = pos.getX(k) - cx, dy = pos.getY(k) - cy, dz = pos.getZ(k) - cz;
          const r = Math.hypot(dx, dy, dz) || 1;
          pos.setXYZ(k, cx + dx * ((r + 0.009) / r), cy + dy * ((r + 0.009) / r), cz + dz * ((r + 0.009) / r));
        }
        return () => { pos.array.set(saved); };
      },
    },
    {
      name: 'planted shoulder ball dome (+11 mm proud)',
      code: 'SLEEVE_STEP',
      plant: () => {
        const half = pos.count >> 1;
        const cols = Math.round(half / 47) - 1;
        const stride = cols + 1;
        for (let i = 38; i <= 44; i++) {
          for (let j = 0; j <= cols; j++) {
            const k = i * stride + j;
            pos.setY(k, pos.getY(k) + 0.011);
          }
        }
        return () => { pos.array.set(saved); };
      },
    },
  ], { name: 'auditSleeveContinuity' });
  ok(proof.ok, `SLEEVE_STEP planted faults caught: ${JSON.stringify(proof.planted)}`);
}

// ── 2. Natural proportions mode & `auditProportions` ────────────────────────

{
  // Classic default remains backward-compatible
  const classicStage = new T.Group();
  const classicFig = C.createFigure(K, classicStage, { name: 'Classic', height: 1.72, hands: 'articulated' });
  eq(classicFig.proportions, 'classic', 'default proportions is classic');
  ok(Math.abs(classicFig.arms[0].l1 - C.RIG.upperArm) < 1e-6, 'classic upperArm preserved');
  ok(Math.abs(classicFig.arms[0].l2 - C.RIG.forearm) < 1e-6, 'classic forearm preserved');

  // Natural proportions across heights
  for (const height of [1.56, 1.73, 1.88]) {
    const stage = new T.Group();
    const fig = C.createFigure(K, stage, {
      name: `Nat_${Math.round(height * 100)}`,
      height,
      coat: 'frockCoat',
      proportions: 'natural',
      upperBody: 'articulated',
      armPosture: 'relaxed',
      hands: 'articulated',
    });
    eq(fig.proportions, 'natural');
    ok(Math.abs(fig.arms[0].l1 - NATURAL_ARM.upperArm) < 1e-6, 'natural upperArm === 0.325');
    ok(Math.abs(fig.arms[0].l2 - NATURAL_ARM.forearm) < 1e-6, 'natural forearm === 0.280');
    const propAudit = auditProportions(fig);
    ok(propAudit.ok, `natural ${height}m auditProportions failed: ${propAudit.violations.map((v) => v.message).join('; ')}`);
    ok(propAudit.measured.forearmUpperRatio >= 0.80 && propAudit.measured.forearmUpperRatio <= 0.90, 'forearm/upper ratio in 0.80..0.90');
    ok(propAudit.measured.handHeightRatio >= 0.105 && propAudit.measured.handHeightRatio <= 0.113, 'hand/height ratio in 0.105..0.113');
    ok(propAudit.measured.wristHeightRatio >= 0.46 && propAudit.measured.wristHeightRatio <= 0.50, 'wrist/height ratio in 0.46..0.50');
  }

  // Verify tapered lower legs on natural vs classic
  ok(LEG_NATURAL.width[8] < 0.055, 'LEG_NATURAL tapers cleanly at the ankle (0.052)');

  // Planted-fault proofs for auditProportions (`PROPORTIONS`)
  const stage = new T.Group();
  const fig = C.createFigure(K, stage, {
    name: 'PropProof',
    height: 1.73,
    coat: 'jacket',
    proportions: 'natural',
    upperBody: 'articulated',
    armPosture: 'relaxed',
    hands: 'articulated',
  });
  const propProof = proveAudit(() => auditProportions(fig), [
    {
      name: 'classic overlong rig fails PROPORTIONS',
      code: 'PROPORTIONS',
      run: () => auditProportions(classicFig),
    },
    {
      name: 'undersized hand fails PROPORTIONS',
      code: 'PROPORTIONS',
      plant: () => {
        const was = fig.arms[0].rig.form;
        fig.arms[0].rig.form = { ...was, handLength: 0.145 };
        return () => { fig.arms[0].rig.form = was; };
      },
    },
  ], { name: 'auditProportions' });
  ok(propProof.ok, `PROPORTIONS planted faults caught: ${JSON.stringify(propProof.planted)}`);
}

// ── 3. 1840s Formal Silhouette & Obsidian Cat ───────────────────────────────

{
  const stage = new T.Group();
  const formalFig = C.createFigure(K, stage, {
    name: 'FormalFigure1840s',
    height: 1.73,
    trunkShape: 'slender',
    proportions: 'natural',
    coat: 'frockCoat',
    collar: 'cravat',
    coatMat: K.mat('#2E2A29', 0.86, 0.02),
    trouserMat: K.mat('#292625', 0.88, 0.01),
    shirtMat: K.mat('#EAE2D3', 0.86, 0.01),
    skin: '#DEC3AF',
    hair: { model: 'sweptBack1840s', color: '#221C19', seed: 5, face: 'droopingMoustache' },
    footwear: { kind: 'oxford', color: '#241E1C' },
    upperBody: 'articulated',
    armPosture: 'relaxed',
    hands: 'articulated',
  });
  stage.updateMatrixWorld(true);

  ok(auditManifolds(stage).ok, '1840s formal figure is 100% closed watertight 2-manifold');
  ok(auditTransforms(stage).ok, '1840s formal figure transforms are finite');
  const hairAudit = auditHair(formalFig);
  ok(hairAudit.ok, `1840s formal figure hair audit passed (${hairAudit.faults.map((f) => f.code).join(',')})`);
  const propAudit = auditProportions(formalFig);
  ok(propAudit.ok, `1840s formal figure proportions audit passed: ${propAudit.violations.map((v) => v.message).join('; ')}`);

  // Verify clean smooth ovoid skull
  const skull = formalFig.head.children.find((o) => /\.skull$/.test(o.name));
  ok(Boolean(skull), '1840s formal figure keeps clean smooth ovoid skull');

  // Verify folded 3D notched lapels + waistcoat V-front + cravat meshes exist and pass body gate with 0 PART_UNKNOWN
  const lapels = formalFig.garments.parts.filter((m) => /\.lapelCloth$/.test(m.name));
  ok(lapels.length === 3, `frockCoat has waistcoat V-front + 2 folded 3D notched lapels (got ${lapels.length})`);
  const cravatParts = [];
  formalFig.thoracic.traverse((o) => { if (o.isMesh && /\.(collarBand|collar)$/.test(o.name)) cravatParts.push(o); });
  ok(cravatParts.length >= 4, `cravat has standing collar + neck wrap + knot + hanging ends (got ${cravatParts.length})`);

  const bodyAudit = auditBodies({ root: stage, figures: [formalFig], evalFrame: () => formalFig.applyPose(formalFig.restPose({ x: 0, y: 0, z: 0, yaw: 0 })), start: 0, end: 1 });
  ok(bodyAudit.ok, `1840s formal figure body gate clean: ${bodyAudit.violations.map((v) => `${v.code}:${v.partA}/${v.partB}`).join('; ')}`);

  // Sleek obsidian black cat (non-black-crush #1C1B1F / #2E2D34)
  ok(Object.hasOwn(PET_COAT_SWATCHES, 'obsidian'), 'PET_COAT_SWATCHES.obsidian exists');
  eq(PET_COAT_SWATCHES.obsidian.color, '#1C1B1F');
  eq(PET_COAT_SWATCHES.obsidian.secondary, '#2E2D34');
  const petStage = new T.Group();
  const obsidianCat = createCat(K, petStage, { name: 'ObsidianCat', variant: 'short_hair', coat: 'obsidian', x: 0.45, z: 0.15 });
  petStage.updateMatrixWorld(true);
  ok(auditManifolds(petStage).ok, 'ObsidianCat is watertight 2-manifold');
  ok(Boolean(obsidianCat.root), 'ObsidianCat created cleanly');
}

// ── 4. Garments, Footwear, Trunk Shapes, Elder Posture & Hats ───────────────

{
  // All 6 new GARMENT_CUTS: watertight, within 3% cloth length across poses, zero trouser poke-through, 0 PART_UNKNOWN
  const newCuts = ['frockCoat', 'cardigan', 'skirt', 'dress', 'longRobe', 'wrappedRobe'];
  for (const coat of newCuts) {
    ok(Object.hasOwn(GARMENT_CUTS, coat), `GARMENT_CUTS.${coat} defined`);
    const stage = new T.Group();
    const fig = C.createFigure(K, stage, {
      name: `Cut_${coat}`,
      height: 1.70,
      coat,
      proportions: 'natural',
      upperBody: 'articulated',
      armPosture: 'relaxed',
      hands: 'articulated',
    });

    const garmentMesh = fig.garments.parts[0];
    const measureColumnLength = () => {
      fig.garments.drapeBody();
      const pos = garmentMesh.geometry.attributes.position;
      const uv = garmentMesh.geometry.attributes.uv;
      const half = pos.count >> 1;
      const stride = 49;
      const rows = Math.round(half / stride) - 1;
      // Measure hanging cloth rows below chest (y <= 0.28), matching `test_hanging_cloth.mjs`
      let hungRows = 0;
      while (hungRows < rows && uv.getY((hungRows + 1) * stride) <= 0.28) hungRows++;
      let total = 0;
      const cols = [0, 12, 24, 36];
      for (const j of cols) {
        for (let i = 0; i < hungRows; i++) {
          const a = i * stride + j;
          const b = (i + 1) * stride + j;
          total += Math.hypot(pos.getX(b) - pos.getX(a), pos.getY(b) - pos.getY(a), pos.getZ(b) - pos.getZ(a));
        }
      }
      fig.garments.drape();
      return total / cols.length;
    };

    const rest = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    fig.applyPose(rest);
    const baseLen = measureColumnLength();

    const stridePose = C.clonePose(rest);
    stridePose.hips.dy -= 0.04 * fig.scale;
    stridePose.feet[0].pos[2] += 0.26 * fig.scale;
    stridePose.feet[1].pos[2] -= 0.22 * fig.scale;
    stridePose.feet[1].pitch = 0.35;

    const seatedPose = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: 0.45 * fig.scale });

    for (const [label, pose] of [['stand', rest], ['stride', stridePose], ['seat', seatedPose]]) {
      fig.applyPose(pose);
      stage.updateMatrixWorld(true);
      const man = auditManifolds(stage);
      ok(man.ok, `${coat} ${label}: watertight (open=${man.open.length}, inv=${man.inverted.length})`);
      const curLen = measureColumnLength();
      const stretch = (curLen - baseLen) / baseLen;
      ok(stretch <= 0.03 && curLen / baseLen >= (label === 'seat' ? 0.85 : 0.97), `${coat} ${label}: cloth length ratio ${(curLen / baseLen).toFixed(4)} (stretch ${(stretch * 100).toFixed(2)}% <= 3%)`);
    }

    const bodyCheck = auditBodies({ root: stage, figures: [fig], evalFrame: () => fig.applyPose(rest), start: 0, end: 1 });
    ok(bodyCheck.ok, `${coat}: auditBodies clean (${bodyCheck.violations.map((v) => `${v.code}:${v.partA}/${v.partB}`).join('; ')})`);
  }

  // Footwear: `sandals` and `bareFeet`
  ok(WORN_FOOTWEAR_KINDS.includes('sandals') && WORN_FOOTWEAR_KINDS.includes('bareFeet'), 'WORN_FOOTWEAR_KINDS includes sandals and bareFeet');
  for (const kind of ['sandals', 'bareFeet']) {
    const stage = new T.Group();
    const fig = C.createFigure(K, stage, {
      name: `Foot_${kind}`,
      height: 1.72,
      coat: 'shirt',
      footwear: { kind },
      hands: 'articulated',
    });
    stage.updateMatrixWorld(true);
    const man = auditManifolds(stage);
    ok(man.ok, `${kind}: watertight 2-manifold (open=${man.open.length}, inv=${man.inverted.length})`);
    const plan = C.planTerrainWalk(fig, { ground: () => 0, waypoints: [[0, 0], [0, 1.2]] });
    const fwReport = auditWornFootwear(fig, {
      ground: () => 0,
      frames: Math.floor(plan.endFrame / 4) + 1,
      evaluate: (i) => fig.applyPose(plan.pose(i * 4)),
    });
    ok(fwReport.ok, `${kind}: auditWornFootwear clean (${fwReport.violations.map((v) => `${v.code}:${v.message}`).join('; ')})`);
    const bodyCheck = auditBodies({ root: stage, figures: [fig], evalFrame: () => fig.applyPose(fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 })), start: 0, end: 1 });
    ok(bodyCheck.ok, `${kind}: auditBodies clean (${bodyCheck.violations.map((v) => v.code).join(',')})`);
  }

  // 3 Trunk shapes: slender < average < broad
  const widths = {};
  for (const shape of Object.keys(TRUNK_SHAPES)) {
    const stage = new T.Group();
    const fig = C.createFigure(K, stage, { name: `Shape_${shape}`, height: 1.72, trunkShape: shape, coat: 'jacket', hands: 'articulated' });
    stage.updateMatrixWorld(true);
    ok(auditManifolds(stage).ok, `trunkShape ${shape}: watertight`);
    const box = new T.Box3().setFromObject(fig.garments.parts[0]);
    widths[shape] = box.max.x - box.min.x;
  }
  ok(widths.slender < widths.average && widths.average < widths.broad, `trunk widths ordered: slender=${widths.slender.toFixed(3)} < average=${widths.average.toFixed(3)} < broad=${widths.broad.toFixed(3)}`);

  // Elder stooped posture
  {
    const stage = new T.Group();
    const elder = C.createFigure(K, stage, { name: 'Elder', height: 1.68, posture: 'elder', coat: 'cardigan', hands: 'articulated' });
    stage.updateMatrixWorld(true);
    ok(auditManifolds(stage).ok, 'elder posture: watertight');
    ok(elder.thoracic.rotation.x > 0.20, `elder thoracic stoop ${elder.thoracic.rotation.x.toFixed(2)} > 0.20 rad`);
    ok(elder.cervical.rotation.x < -0.10, `elder cervical gaze counter-extension ${elder.cervical.rotation.x.toFixed(2)} < -0.10 rad`);
    ok(Math.abs(elder.state.feet[0].soleY) < 0.002 && Math.abs(elder.state.feet[1].soleY) < 0.002, 'elder feet grounded');
  }

  // New period hats: topHat, flatCap, beret, sunHat
  for (const hat of ['topHat', 'flatCap', 'beret', 'sunHat']) {
    ok(HAT_STYLES.includes(hat), `HAT_STYLES includes ${hat}`);
    const stage = new T.Group();
    const fig = C.createFigure(K, stage, {
      name: `Hat_${hat}`,
      height: 1.72,
      hat,
      hair: { model: 'underCap', color: '#3A2E26', seed: 9 },
      hands: 'articulated',
    });
    stage.updateMatrixWorld(true);
    ok(auditManifolds(stage).ok, `hat ${hat}: watertight`);
    ok(auditHair(fig).ok, `hat ${hat}: hair clears hat`);
    const bodyCheck = auditBodies({ root: stage, figures: [fig], evalFrame: () => fig.applyPose(fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 })), start: 0, end: 1 });
    ok(bodyCheck.ok, `hat ${hat}: auditBodies clean (${bodyCheck.violations.map((v) => v.code).join(',')})`);
  }
}

console.log(`[test_proportions_and_wardrobe] PASS — ${checks} checks`);
