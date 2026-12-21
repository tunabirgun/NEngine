#!/usr/bin/env node
/**
 * NEngine Extended Botanical Catalog & Physical Kelvin / OKLCH Lighting Suite
 *
 * Verifies:
 *   1. 3-condition matrix across varied themes, yaws, hueLevels, kelvins, variants,
 *      styles, and vessels for all 6 botanical plants and all 4 lighting fixtures:
 *      - `auditManifolds`, `auditTransforms`, `auditSceneSpatial` pre- AND post-`bakeStaticGroup`
 *      - Neutral achromatic 64x64 foliage DataTexture (216 +/- 18, WeakMap-cached)
 *      - `placePropSafely(..., { strict: true })` readiness for `createWindowPlanterBox`
 *      - Zero `THREE.Light` instances inside lighting fixtures
 *      - Live in-place `setHueLevel`, `setDimmer`, `setKelvin` updates
 *   2. OKLCH hue continuity sweep (-180..+180 deg in 15 deg steps):
 *      - Exact wrap parity (-180 === +180), OKLab step deltaE < 0.08,
 *        atelier chroma caps (<= 0.13 foliage, <= 0.17 blooms), linear RGB in [0, 1]
 *   3. Smooth physical Planckian Kelvin sweep (1200K..15000K & 1800K..10000K):
 *      - Strictly monotonic B/R ratio and zero green discontinuity across 6600K
 *   4. All 10 `EXTENDED_MOODS`, all 7 `HUE_GRADE_PRESETS`, `gradeMoodByHue`,
 *      `assignPracticalSlots` (static priority desc + stable id asc), and
 *      `createPracticalFixtureLight` feeding `composeLighting` / `glideLighting`
 *      -> `createLightingRig().apply(state)` (`counts().lightsInScene === 13`)
 *   5. True `cosh` festoon catenary endpoint & midpoint sag accuracy (< 1e-3)
 *   6. 3-order Forward / Reverse / LCG-1729 Shuffled bit-exact FNV-1a seek parity
 *   7. Strict `RangeError` input guards with zero parent mutation
 */

import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import * as T from '../src/core/three.js';
import { createAtelier } from '../src/core/atelier.js';
import { composeLighting, glideLighting, createLightingRig, MOODS } from '../src/core/lighting_rig.js';
import { linearToSrgb8, shuffled } from '../src/core/math.js';
import { linearToOklab, oklabToOklch } from '../src/themes/index.js';
import {
  BOTANICAL_EXTENDED_CATALOG,
  FOLIAGE_HUE_LEVELS,
  SEASON_HUE_ALIASES,
  resolvePlantPalette,
  getNeutralFoliageTexture,
  createClimbingVine,
  createWindowPlanterBox,
  createHedgeRow,
  createFloweringShrub,
  createMonsteraPlanter,
  createIndoorPalm,
} from '../src/library/botanical_extended.js';
import {
  LIGHTING_FIXTURES_CATALOG,
  HUE_GRADE_PRESETS,
  EXTENDED_MOODS,
  kelvinToLinear,
  kelvinToHex,
  gradeMoodByHue,
  assignPracticalSlots,
  createPracticalFixtureLight,
  createPendantLamp,
  createWallSconce,
  createFestoonStringLights,
  createFloorTorchiere,
} from '../src/core/lighting_palettes.js';
import { placePropSafely } from '../src/library/placement.js';
import { tagSurface } from '../src/validation/spatial_tags.js';
import {
  auditManifolds,
  auditTransforms,
  auditSceneSpatial,
  computeSceneSignature,
} from '../src/validation/index.js';

const close = (a, b, eps = 1e-5, label = '') =>
  assert.ok(Math.abs(a - b) <= eps, `${label ? `${label}: ` : ''}${a} differs from ${b} (|d|=${Math.abs(a - b)})`);

function assertDeepFrozen(obj, label = 'object') {
  assert.ok(Object.isFrozen(obj), `${label} must be frozen`);
  for (const [k, v] of Object.entries(obj)) {
    if (v && typeof v === 'object') {
      assertDeepFrozen(v, `${label}.${k}`);
    }
  }
}

function assertMoodValid(mood, label) {
  assertDeepFrozen(mood, label);
  assert.equal(typeof mood.label, 'string', `${label}: label`);
  assert.equal(mood.practical.decay, 2.0, `${label}: practical.decay === 2.0`);

  for (const dirKey of ['key', 'fill']) {
    const d = mood[dirKey].dir;
    const len = Math.hypot(d[0], d[1], d[2]);
    close(len, 1.0, 1e-6, `${label}.${dirKey}.dir unit length`);
  }

  const colors = [
    ['hemi.sky', mood.hemi.sky],
    ['hemi.ground', mood.hemi.ground],
    ['key.color', mood.key.color],
    ['fill.color', mood.fill.color],
    ['practical.color', mood.practical.color],
  ];
  for (const [ck, rgb] of colors) {
    assert.equal(rgb.length, 3, `${label}.${ck} length`);
    for (let i = 0; i < 3; i++) {
      assert.ok(Number.isFinite(rgb[i]) && rgb[i] >= 0 && rgb[i] <= 1, `${label}.${ck}[${i}] in [0, 1] (got ${rgb[i]})`);
    }
    const srgb8 = linearToSrgb8(rgb);
    for (let i = 0; i < 3; i++) {
      assert.ok(srgb8[i] <= 243, `${label}.${ck}[${i}] sRGB <= 243 (got ${srgb8[i]})`);
    }
  }
}

function countThreeLights(root) {
  let count = 0;
  root.traverse((o) => {
    if (o.isLight) count++;
  });
  return count;
}

function createTestFloorAndSill(K, parent) {
  const room = K.anchor(parent, 'TestStage');
  K.boxOn(room, K.m.ashlar, 0, -0.05, 0, 14, 0.05, 10).name = 'TestStage.floor';
  tagSurface(room, {
    id: 'TestStage.floor',
    type: 'floor',
    topY: 0,
    rect: { minX: -7, maxX: 7, minZ: -5, maxZ: 5 },
  });

  // Wide masonry window sill ledge at y = 0.85 for strict placePropSafely testing
  const sill = K.anchor(room, 'TestSill', -3.6, 0, 2.8);
  K.boxOn(sill, K.m.ashlar, 0, 0, 0, 1.4, 0.85, 0.56).name = 'TestSill.pedestal';
  tagSurface(sill, {
    id: 'TestSill.ledge',
    type: 'ledge',
    topY: 0.85,
    rect: { minX: -0.7, maxX: 0.7, minZ: -0.28, maxZ: 0.28 },
    edges: { minZ: 'wall_backed', maxX: 'free', maxZ: 'free', minX: 'free' },
  });
  return { room, sill };
}

export async function runBotanicalLightingTests() {
  // ── 0. Catalog Manifest Exports ────────────────────────────────────────────
  assert.equal(Object.keys(BOTANICAL_EXTENDED_CATALOG).length, 6);
  assert.ok(Object.isFrozen(BOTANICAL_EXTENDED_CATALOG));
  assert.equal(Object.keys(LIGHTING_FIXTURES_CATALOG).length, 4);
  assert.ok(Object.isFrozen(LIGHTING_FIXTURES_CATALOG));
  assert.equal(Object.keys(FOLIAGE_HUE_LEVELS).length, 8);
  assert.ok(Object.isFrozen(FOLIAGE_HUE_LEVELS));
  assert.equal(Object.keys(SEASON_HUE_ALIASES).length, 6);
  assert.ok(Object.isFrozen(SEASON_HUE_ALIASES));
  assert.equal(Object.keys(EXTENDED_MOODS).length, 10);
  assert.ok(Object.isFrozen(EXTENDED_MOODS));
  assert.equal(Object.keys(HUE_GRADE_PRESETS).length, 7);
  assert.ok(Object.isFrozen(HUE_GRADE_PRESETS));

  // ── 1. Neutral Achromatic Micro-Noise Texture Verification ─────────────────
  {
    const K1 = createAtelier('night_study');
    const K2 = createAtelier('archival_paper');
    const tex1a = getNeutralFoliageTexture(K1);
    const tex1b = getNeutralFoliageTexture(K1);
    const tex2 = getNeutralFoliageTexture(K2);
    assert.strictEqual(tex1a, tex1b, 'WeakMap cache returns identical DataTexture per atelier K');
    assert.notStrictEqual(tex1a, tex2, 'Distinct ateliers get independent cached textures');
    assert.ok(tex1a.isDataTexture);
    assert.equal(tex1a.image.width, 64);
    assert.equal(tex1a.image.height, 64);
    const d = tex1a.image.data;
    assert.equal(d.length, 64 * 64 * 4);
    let minV = 255;
    let maxV = 0;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) {
      assert.equal(d[i], d[i + 1], 'strictly achromatic R === G');
      assert.equal(d[i + 1], d[i + 2], 'strictly achromatic G === B');
      assert.equal(d[i + 3], 255, 'opaque alpha');
      if (d[i] < minV) minV = d[i];
      if (d[i] > maxV) maxV = d[i];
      sum += d[i];
    }
    const mean = sum / (64 * 64);
    assert.ok(minV >= 198 && maxV <= 234, `neutral micro-noise strictly within 216 +/- 18 (got [${minV}, ${maxV}])`);
    assert.ok(Math.abs(mean - 216) < 4, `neutral micro-noise centered near 216 (got ${mean.toFixed(2)})`);
    assert.deepEqual(tex1a.image.data, tex2.image.data, 'neutral foliage texture is deterministic across ateliers');
  }

  // ── 2. OKLCH Hue Continuity Sweep (-180..+180 deg in 15 deg steps) ─────────
  {
    const K = createAtelier('night_study');
    for (const [season, targetKey] of Object.entries(SEASON_HUE_ALIASES)) {
      const pSeason = resolvePlantPalette(K, { season });
      const pLevel = resolvePlantPalette(K, { hueLevel: targetKey });
      assert.equal(pSeason.hueLevel, targetKey);
      assert.equal(pSeason.foliageMid, pLevel.foliageMid);
    }

    for (const hueLevel of Object.keys(FOLIAGE_HUE_LEVELS)) {
      const steps = [];
      for (let deg = -180; deg <= 180; deg += 15) {
        const pal = resolvePlantPalette(K, { hueLevel, hueShiftDeg: deg });
        steps.push({ deg, pal });

        // Check linear RGB strictly in [0, 1] and chroma caps
        for (const role of ['foliageDeep', 'foliageMid', 'foliageLit']) {
          const lin = pal.linear[role];
          for (let c = 0; c < 3; c++) {
            assert.ok(Number.isFinite(lin[c]) && lin[c] >= 0 && lin[c] <= 1, `${hueLevel}.${role}[${c}] in [0,1]`);
          }
          const [, C] = oklabToOklch(linearToOklab(lin));
          assert.ok(C <= 0.13 + 1e-5, `${hueLevel}.${role} foliage chroma <= 0.13 (got ${C.toFixed(5)})`);
        }
        for (const role of ['bloom', 'bloomLit']) {
          const lin = pal.linear[role];
          for (let c = 0; c < 3; c++) {
            assert.ok(Number.isFinite(lin[c]) && lin[c] >= 0 && lin[c] <= 1, `${hueLevel}.${role}[${c}] in [0,1]`);
          }
          const [, C] = oklabToOklch(linearToOklab(lin));
          assert.ok(C <= 0.17 + 1e-5, `${hueLevel}.${role} bloom chroma <= 0.17 (got ${C.toFixed(5)})`);
        }
      }

      // Wrap parity: -180 === +180
      const neg180 = steps[0].pal;
      const pos180 = steps[steps.length - 1].pal;
      assert.equal(neg180.foliageDeep, pos180.foliageDeep, `${hueLevel}: -180 === +180 deep`);
      assert.equal(neg180.foliageMid, pos180.foliageMid, `${hueLevel}: -180 === +180 mid`);
      assert.equal(neg180.foliageLit, pos180.foliageLit, `${hueLevel}: -180 === +180 lit`);
      assert.equal(neg180.bloom, pos180.bloom, `${hueLevel}: -180 === +180 bloom`);
      assert.deepEqual(neg180.linear.foliageMid, pos180.linear.foliageMid, `${hueLevel}: linear -180 === +180`);

      // Consecutive 15-deg OKLab step deltaE < 0.08
      for (let i = 1; i < steps.length; i++) {
        for (const role of ['foliageDeep', 'foliageMid', 'foliageLit', 'bloom']) {
          const labA = linearToOklab(steps[i - 1].pal.linear[role]);
          const labB = linearToOklab(steps[i].pal.linear[role]);
          const dE = Math.hypot(labB[0] - labA[0], labB[1] - labA[1], labB[2] - labA[2]);
          assert.ok(
            dE < 0.08,
            `${hueLevel}.${role} OKLab step ${steps[i - 1].deg}->${steps[i].deg} dE=${dE.toFixed(5)} >= 0.08`,
          );
        }
      }
    }
  }

  // ── 3. Smooth Physical Kelvin Sweep & 6600K Continuity ─────────────────────
  {
    let prevBR = -Infinity;
    for (let k = 1200; k <= 15000; k += 200) {
      const rgb = kelvinToLinear(k);
      for (let c = 0; c < 3; c++) {
        assert.ok(Number.isFinite(rgb[c]) && rgb[c] >= 0 && rgb[c] <= 1, `kelvinToLinear(${k})[${c}] in [0,1]`);
      }
      const br = rgb[2] / Math.max(1e-8, rgb[0]);
      assert.ok(br > prevBR, `B/R strictly monotonic at ${k}K (${br.toFixed(6)} <= ${prevBR.toFixed(6)})`);
      prevBR = br;
      assert.match(kelvinToHex(k), /^#[0-9A-F]{6}$/);
    }

    // Fine sweep across 6600K (6400K..6800K in 50K steps) verifying zero green discontinuity
    const fineG = [];
    for (let k = 6400; k <= 6800; k += 50) {
      fineG.push({ k, rgb: kelvinToLinear(k) });
    }
    for (let i = 1; i < fineG.length; i++) {
      const dG = Math.abs(fineG[i].rgb[1] - fineG[i - 1].rgb[1]);
      assert.ok(dG < 0.015, `smooth G across 6600K (${fineG[i - 1].k}->${fineG[i].k}: dG=${dG.toFixed(6)})`);
    }
    for (let i = 1; i < fineG.length - 1; i++) {
      const d2G = Math.abs(fineG[i + 1].rgb[1] - 2 * fineG[i].rgb[1] + fineG[i - 1].rgb[1]);
      assert.ok(d2G < 0.012, `zero green kink near ${fineG[i].k}K (|d2G|=${d2G.toFixed(6)})`);
    }
  }

  // ── 4. Extended Moods, Hue Grade Presets, Slot Assignment & 13-Slot Rig ────
  {
    const rig = createLightingRig({ shadows: false });
    assert.equal(rig.counts().lightsInScene, 13);

    // Validate all 10 EXTENDED_MOODS directly with composeLighting & rig.apply
    const moodNames = Object.keys(EXTENDED_MOODS);
    for (const mName of moodNames) {
      const m = EXTENDED_MOODS[mName];
      assertMoodValid(m, `EXTENDED_MOODS.${mName}`);
      const composed = composeLighting(m);
      rig.apply(composed, { focus: [0, 1, 0], tLocal: 1.25 });
      assert.equal(rig.counts().lightsInScene, 13);
    }

    // Validate all 7 HUE_GRADE_PRESETS + custom gradeMoodByHue + glideLighting
    const gradedList = [];
    for (const preset of Object.keys(HUE_GRADE_PRESETS)) {
      const graded = gradeMoodByHue('goldenHourAmber', { preset });
      assertMoodValid(graded, `gradeMoodByHue(goldenHourAmber, ${preset})`);
      gradedList.push(graded);
    }
    const gradedFromCore = gradeMoodByHue('nightStudyWarmHearth', {
      hueShiftDeg: 35,
      chromaScale: 1.15,
      lightnessScale: 0.95,
      warmthKelvin: 3400,
      contrast: 1.12,
    });
    assertMoodValid(gradedFromCore, 'gradeMoodByHue(nightStudyWarmHearth, custom)');

    const stA = composeLighting(EXTENDED_MOODS.goldenHourAmber);
    const stB = composeLighting(gradedList[2]);
    const stMid = glideLighting(stA, stB, 0.5);
    rig.apply(stMid, { focus: [0, 1.2, 0], tLocal: 2.0 });
    assert.equal(rig.counts().lightsInScene, 13);

    // Deterministic assignPracticalSlots: static priority desc, then stable id asc
    const rawPool = [];
    for (let i = 0; i < 12; i++) {
      rawPool.push({
        id: `lamp_${String(11 - i).padStart(2, '0')}`,
        priority: i % 4 === 0 ? 20 : i % 3 === 0 ? 10 : 10,
        point: { pos: [i, 2, 0], color: [0.8, 0.6, 0.4], intensity: 4, distance: 4, decay: 2.0 },
        spot:
          i % 3 === 0
            ? {
                pos: [i, 2.5, 0],
                target: [i, 0, 0],
                color: [0.8, 0.6, 0.4],
                intensity: 7,
                distance: 5,
                angle: 0.5,
                penumbra: 0.7,
                decay: 2.0,
              }
            : null,
      });
    }
    const assignedA = assignPracticalSlots(rawPool, { maxPoints: 8, maxSpots: 2 });
    const assignedB = assignPracticalSlots(shuffled(rawPool, 1729), { maxPoints: 8, maxSpots: 2 });
    assert.equal(assignedA.points.length, 8);
    assert.equal(assignedA.spots.length, 2);
    assert.deepEqual(assignedA.assignedIds, assignedB.assignedIds, 'slot assignment is permutation-invariant');
    assert.deepEqual(assignedA.droppedIds, assignedB.droppedIds);
    // Highest priority (20) items come first in lexicographic id order: lamp_03, lamp_07, lamp_11
    assert.deepEqual(assignedA.assignedIds.slice(0, 3), ['lamp_03', 'lamp_07', 'lamp_11']);

    const composedSlots = composeLighting(EXTENDED_MOODS.warmNoirJazz, assignedA);
    rig.apply(composedSlots, { focus: [0, 1, 0], tLocal: 0.5 });
    assert.equal(rig.counts().lightsInScene, 13);
  }

  // ── 5. 3-Condition Matrix: All 6 Plants + All 4 Fixtures Pre/Post Bake ─────
  const matrix = [
    {
      theme: 'night_study',
      yaw: 0,
      hueLevel: 'autumn_crimson',
      kelvin: 2400,
      shrubVariant: 'lavender',
      shrubPotted: false,
      planterMat: 'timber',
      pendantStyle: 'brass_dome',
      torchiereFinish: 'brass',
      vessel: 'ceramic',
      palmVariant: 'parlor',
    },
    {
      theme: 'archival_paper',
      yaw: Math.PI / 2,
      hueLevel: 'moonlit_silver',
      kelvin: 6500,
      shrubVariant: 'hydrangea',
      shrubPotted: true,
      planterMat: 'zinc',
      pendantStyle: 'industrial',
      torchiereFinish: 'bronze',
      vessel: 'brass',
      palmVariant: 'fan',
    },
    {
      theme: 'night_study',
      yaw: -0.63,
      hueLevel: 'autumn_ochre',
      kelvin: 3200,
      shrubVariant: 'rose',
      shrubPotted: false,
      planterMat: 'stone',
      pendantStyle: 'atelier_bell',
      torchiereFinish: 'castIron',
      vessel: 'stone',
      palmVariant: 'parlor',
    },
  ];

  for (const cond of matrix) {
    const K = createAtelier(cond.theme);
    const root = new T.Group();
    const { sill } = createTestFloorAndSill(K, root);

    // 6 Botanical models
    const vine = createClimbingVine(K, root, {
      x: -5.2,
      y: 0.15,
      z: -3.2,
      yaw: cond.yaw,
      hueLevel: cond.hueLevel,
      seed: 3,
    });
    assert.equal(vine.userData.nx.prop.mounted, true);

    const box = createWindowPlanterBox(K, null, {
      material: cond.planterMat,
      hueLevel: cond.hueLevel,
      width: 0.62,
      depth: 0.20,
      height: 0.18,
      seed: 5,
    });
    const boxBoundsLocal = new T.Box3().setFromObject(box, true);
    close(boxBoundsLocal.min.y, 0, 1e-4, 'WindowPlanterBox grounded at y=0');
    // Verify strict placePropSafely compatibility on the sill ledge
    placePropSafely(box, sill, { u: 0.5, v: 0.5, strict: true });
    assert.equal(box.userData.placement.clamped, false);

    const hedge = createHedgeRow(K, root, {
      x: 0.0,
      y: 0,
      z: -3.4,
      yaw: cond.yaw,
      length: 1.9,
      height: 0.95,
      depth: 0.52,
      hueLevel: cond.hueLevel,
      seed: 7,
    });
    assert.ok(hedge.userData.nx.furniture.solids.length > 0, 'HedgeRow tagged as furniture barrier');
    close(new T.Box3().setFromObject(hedge, true).min.y, 0, 1e-4, 'HedgeRow grounded');

    const shrub = createFloweringShrub(K, root, {
      x: -2.2,
      y: 0,
      z: -1.1,
      yaw: cond.yaw,
      variant: cond.shrubVariant,
      potted: cond.shrubPotted,
      vessel: cond.vessel,
      hueLevel: cond.hueLevel,
      bloomHueShiftDeg: 18,
      seed: 11,
    });
    close(new T.Box3().setFromObject(shrub, true).min.y, 0, 1e-4, 'FloweringShrub grounded');

    const monstera = createMonsteraPlanter(K, root, {
      x: 1.4,
      y: 0,
      z: -0.9,
      yaw: cond.yaw,
      vessel: cond.vessel,
      hueLevel: cond.hueLevel,
      seed: 13,
    });
    close(new T.Box3().setFromObject(monstera, true).min.y, 0, 1e-4, 'MonsteraPlanter grounded');

    const palm = createIndoorPalm(K, root, {
      x: 3.4,
      y: 0,
      z: -0.9,
      yaw: cond.yaw,
      vessel: cond.vessel,
      variant: cond.palmVariant,
      hueLevel: cond.hueLevel,
      seed: 17,
    });
    close(new T.Box3().setFromObject(palm, true).min.y, 0, 1e-4, 'IndoorPalm grounded');

    // 4 Motivated Lighting Fixtures (ZERO THREE.Light instances!)
    const pendant = createPendantLamp(K, root, {
      x: -0.4,
      y: 2.9,
      z: 0.8,
      yaw: cond.yaw,
      style: cond.pendantStyle,
      kelvin: cond.kelvin,
      priority: 12,
    });
    assert.equal(pendant.userData.nx.prop.mounted, true);

    const sconce = createWallSconce(K, root, {
      x: 2.6,
      y: 1.75,
      z: -3.9,
      yaw: cond.yaw,
      kelvin: cond.kelvin,
      priority: 9,
    });
    assert.equal(sconce.userData.nx.prop.mounted, true);

    const festoon = createFestoonStringLights(K, root, {
      from: [-2.2, 2.55, 2.4],
      to: [2.2, 2.55, 2.4],
      sag: 0.38,
      count: 7,
      kelvin: cond.kelvin,
      priority: 7,
    });
    assert.equal(festoon.userData.nx.prop.mounted, true);
    assert.equal(festoon.userData.info.practicalCount, 1);

    const torchiere = createFloorTorchiere(K, root, {
      x: 4.9,
      y: 0,
      z: 1.4,
      yaw: cond.yaw,
      finish: cond.torchiereFinish,
      kelvin: cond.kelvin,
      priority: 10,
    });
    assert.ok(torchiere.userData.nx.furniture.solids.length > 0, 'FloorTorchiere tagged as furniture');
    close(new T.Box3().setFromObject(torchiere, true).min.y, 0, 1e-4, 'FloorTorchiere grounded');

    // Confirm ZERO THREE.Light instances inside entire scene graph
    assert.equal(countThreeLights(root), 0, 'Fixtures must create ZERO THREE.Light instances');

    // Exercise live in-place setHueLevel on all 6 plants
    const allPlants = [vine, box, hedge, shrub, monstera, palm];
    for (const pl of allPlants) {
      let sampleLeafMesh = null;
      pl.traverse((o) => {
        if (!sampleLeafMesh && o.isMesh && o.material?.name?.includes('fol')) {
          sampleLeafMesh = o;
        }
      });
      assert.ok(sampleLeafMesh, `${pl.name}: has foliage mesh`);
      const matBefore = sampleLeafMesh.material;
      const hexBefore = matBefore.color.getHex();
      pl.userData.api.setHueLevel({ hueLevel: 'tropical_emerald', hueShiftDeg: 45 });
      assert.strictEqual(sampleLeafMesh.material, matBefore, `${pl.name}: setHueLevel mutates material in place`);
      assert.notEqual(sampleLeafMesh.material.color.getHex(), hexBefore, `${pl.name}: foliage color updated`);
    }

    // Exercise live setDimmer, setKelvin, setHueLevel & bridge into 13-slot LightingRig
    const allFixtures = [pendant, sconce, festoon, torchiere];
    const rig = createLightingRig({ shadows: false });
    for (const fx of allFixtures) {
      fx.userData.api.setDimmer(0.65);
      close(fx.userData.practical.dimmer, 0.65, 1e-6);
      fx.userData.api.setKelvin(4200);
      assert.equal(fx.userData.practical.kelvin, 4200);
      fx.userData.api.setHueLevel({ preset: 'warm_amber' });
    }
    const fixtureLights = allFixtures.map((fx) => createPracticalFixtureLight(fx));
    const slots = assignPracticalSlots(fixtureLights);
    const state = composeLighting(EXTENDED_MOODS.blueHourDusk, slots);
    rig.apply(state, { focus: [0, 1.1, 0], tLocal: 0.8 });
    assert.equal(rig.counts().lightsInScene, 13);

    // Also verify composeLighting(..., { motivated: [...] }) direct path
    const motivatedState = composeLighting(EXTENDED_MOODS.emeraldConservatory, {
      motivated: [createPracticalFixtureLight(pendant), createPracticalFixtureLight(torchiere)],
    });
    rig.apply(motivatedState, { focus: [0, 1.1, 0], tLocal: 0.8 });
    assert.equal(rig.counts().lightsInScene, 13);

    // Pre-bake audits: manifolds, transforms, spatial
    const preMan = auditManifolds(root);
    const preTr = auditTransforms(root);
    const preSp = auditSceneSpatial(root);
    assert.ok(preMan.ok, `pre-bake manifolds (${cond.theme}): open=${preMan.open.length} inv=${preMan.inverted.length}`);
    assert.ok(preTr.ok, `pre-bake transforms (${cond.theme}): invalid=${preTr.invalid.length}`);
    assert.ok(preSp.ok, `pre-bake spatial (${cond.theme}): ${JSON.stringify(preSp.violations)}`);

    // Static batching + post-bake audits
    K.bakeStaticGroup(root);
    const postMan = auditManifolds(root);
    const postTr = auditTransforms(root);
    const postSp = auditSceneSpatial(root);
    assert.ok(postMan.ok, `post-bake manifolds (${cond.theme}): open=${postMan.open.length} inv=${postMan.inverted.length}`);
    assert.ok(postTr.ok, `post-bake transforms (${cond.theme}): invalid=${postTr.invalid.length}`);
    assert.ok(postSp.ok, `post-bake spatial (${cond.theme}): ${JSON.stringify(postSp.violations)}`);
  }

  // Also test the 4th shrub variant (`camellia`) explicitly for manifolds/transforms
  {
    const K = createAtelier('night_study');
    const root = new T.Group();
    createFloweringShrub(K, root, { variant: 'camellia', potted: true, vessel: 'ceramic', hueLevel: 'dusk_slate' });
    assert.ok(auditManifolds(root).ok, 'camellia shrub closed manifold');
    assert.ok(auditTransforms(root).ok, 'camellia shrub finite transforms');
  }

  // ── 6. True Cosh Festoon Catenary Endpoint & Midpoint Sag Accuracy ─────────
  {
    const K = createAtelier('night_study');
    const cases = [
      { from: [-2.0, 2.8, 0.5], to: [2.0, 2.8, 0.5], sag: 0.42, count: 9 },
      { from: [-1.4, 2.2, -1.2], to: [1.8, 2.75, 1.6], sag: 0.55, count: 6 },
      { from: [0, 3.0, -1.5], to: [0, 3.0, 1.5], sag: 0.28, count: 2 },
    ];
    for (const c of cases) {
      const root = new T.Group();
      const f = createFestoonStringLights(K, root, c);
      root.updateMatrixWorld(true);
      const pFrom = new T.Vector3();
      const pTo = new T.Vector3();
      const pMid = new T.Vector3();
      f.userData.anchors.from.getWorldPosition(pFrom);
      f.userData.anchors.to.getWorldPosition(pTo);
      f.userData.anchors.midpoint.getWorldPosition(pMid);

      const errFrom = Math.hypot(pFrom.x - c.from[0], pFrom.y - c.from[1], pFrom.z - c.from[2]);
      const errTo = Math.hypot(pTo.x - c.to[0], pTo.y - c.to[1], pTo.z - c.to[2]);
      const expectedMidX = 0.5 * (c.from[0] + c.to[0]);
      const expectedMidY = 0.5 * (c.from[1] + c.to[1]) - c.sag;
      const expectedMidZ = 0.5 * (c.from[2] + c.to[2]);
      const errMid = Math.hypot(pMid.x - expectedMidX, pMid.y - expectedMidY, pMid.z - expectedMidZ);

      assert.ok(errFrom < 1e-3, `catenary from endpoint error ${errFrom} >= 1e-3`);
      assert.ok(errTo < 1e-3, `catenary to endpoint error ${errTo} >= 1e-3`);
      assert.ok(errMid < 1e-3, `catenary midpoint sag error ${errMid} >= 1e-3`);
      assert.equal(f.userData.anchors.bulbs.length, c.count);
      assert.equal(f.userData.info.practicalCount, 1);

      // Verify endpoints stay pinned even under strong wind sway
      f.userData.api.setWind(1.7, 1.5);
      root.updateMatrixWorld(true);
      const pFromW = new T.Vector3();
      const pToW = new T.Vector3();
      f.userData.anchors.from.getWorldPosition(pFromW);
      f.userData.anchors.to.getWorldPosition(pToW);
      assert.ok(pFromW.distanceTo(pFrom) < 1e-6, 'festoon from endpoint stays pinned in wind');
      assert.ok(pToW.distanceTo(pTo) < 1e-6, 'festoon to endpoint stays pinned in wind');
    }
  }

  // ── 7. 3-Order Forward / Reverse / LCG-1729 Shuffled Seek Parity ───────────
  {
    const K = createAtelier('night_study');
    const root = new T.Group();
    const vine = createClimbingVine(K, root, { x: -3, y: 0.2, z: -2, hueLevel: 'autumn_crimson' });
    const box = createWindowPlanterBox(K, root, { x: -1.5, y: 0, z: -1, hueLevel: 'spring_sage' });
    const hedge = createHedgeRow(K, root, { x: 0, y: 0, z: -3, hueLevel: 'deep_evergreen' });
    const shrub = createFloweringShrub(K, root, { x: 1.5, y: 0, z: -1, variant: 'hydrangea' });
    const monstera = createMonsteraPlanter(K, root, { x: 3.0, y: 0, z: -1, vessel: 'ceramic' });
    const palm = createIndoorPalm(K, root, { x: 4.5, y: 0, z: -1, vessel: 'brass', variant: 'fan' });
    const festoon = createFestoonStringLights(K, root, { from: [-2, 2.5, 1], to: [2, 2.5, 1], sag: 0.35, count: 6 });

    const animated = [vine, box, hedge, shrub, monstera, palm, festoon];
    const times = Array.from({ length: 16 }, (_, i) => i * 0.37);

    const evaluateAt = (t) => {
      const strength = 0.6 + 0.8 * Math.abs(Math.sin(t * 0.9));
      const windDir = [Math.cos(t * 0.3), 0, Math.sin(t * 0.3)];
      for (const item of animated) {
        item.userData.api.setWind(t, strength, windDir);
      }
      festoon.userData.api.setDimmer(0.5 + 0.5 * Math.cos(t));
      return computeSceneSignature(root);
    };

    const fwd = new Map();
    for (const t of times) fwd.set(t, evaluateAt(t));

    const rev = new Map();
    for (const t of times.slice().reverse()) rev.set(t, evaluateAt(t));

    const shuf = new Map();
    for (const t of shuffled(times, 1729)) shuf.set(t, evaluateAt(t));

    for (const t of times) {
      assert.equal(rev.get(t), fwd.get(t), `Reverse seek parity mismatch at t=${t}`);
      assert.equal(shuf.get(t), fwd.get(t), `LCG-1729 shuffled seek parity mismatch at t=${t}`);
    }
  }

  // ── 8. Strict RangeError Guards (Zero Parent Mutation) ─────────────────────
  {
    const K = createAtelier('night_study');
    const parent = new T.Group();
    const guard = (fn, label) => {
      const before = parent.children.length;
      assert.throws(fn, RangeError, `expected RangeError for ${label}`);
      assert.equal(parent.children.length, before, `zero parent mutation on failed ${label}`);
    };

    // Palette & Kelvin & Mood guards
    guard(() => resolvePlantPalette(K, { hueLevel: 'neon_magenta' }), 'unknown hueLevel');
    guard(() => resolvePlantPalette(K, { season: 'monsoon' }), 'unknown season');
    guard(() => resolvePlantPalette(K, { hueShiftDeg: 181 }), 'hueShiftDeg > 180');
    guard(() => resolvePlantPalette(K, { hueShiftDeg: -181 }), 'hueShiftDeg < -180');
    guard(() => resolvePlantPalette(K, { hueShiftDeg: NaN }), 'hueShiftDeg NaN');
    guard(() => resolvePlantPalette(K, { chromaScale: -0.1 }), 'negative chromaScale');
    guard(() => kelvinToLinear(999), 'kelvin < 1000');
    guard(() => kelvinToLinear(25001), 'kelvin > 25000');
    guard(() => kelvinToLinear(NaN), 'kelvin NaN');
    guard(() => kelvinToLinear(Infinity), 'kelvin Infinity');
    guard(() => gradeMoodByHue('nonexistentMood'), 'unknown mood');
    guard(() => gradeMoodByHue('goldenHourAmber', { preset: 'bad_preset' }), 'unknown grade preset');
    guard(() => gradeMoodByHue('goldenHourAmber', { hueShiftDeg: 200 }), 'grade hueShiftDeg > 180');
    guard(() => gradeMoodByHue('goldenHourAmber', { warmthKelvin: 500 }), 'grade warmthKelvin < 1000');
    guard(() => assignPracticalSlots('not-an-array'), 'assignPracticalSlots non-array');
    guard(() => assignPracticalSlots([], { maxPoints: 9 }), 'assignPracticalSlots maxPoints > 8');
    guard(() => assignPracticalSlots([], { maxSpots: 3 }), 'assignPracticalSlots maxSpots > 2');
    guard(() => createPracticalFixtureLight({}), 'createPracticalFixtureLight without practical');

    // Botanical factory guards (zero parent mutation!)
    guard(() => createClimbingVine(K, parent, { width: 0 }), 'vine width=0');
    guard(() => createClimbingVine(K, parent, { hueLevel: 'invalid' }), 'vine bad hueLevel');
    guard(() => createWindowPlanterBox(K, parent, { material: 'plastic' }), 'planter bad material');
    guard(() => createWindowPlanterBox(K, parent, { width: NaN }), 'planter width=NaN');
    guard(() => createHedgeRow(K, parent, { length: 0.1 }), 'hedge too short');
    guard(() => createFloweringShrub(K, parent, { variant: 'cactus' }), 'shrub bad variant');
    guard(() => createFloweringShrub(K, parent, { vessel: 'glass' }), 'shrub bad vessel');
    guard(() => createMonsteraPlanter(K, parent, { vessel: 'wood' }), 'monstera bad vessel');
    guard(() => createMonsteraPlanter(K, parent, { leafCount: 1 }), 'monstera leafCount=1');
    guard(() => createIndoorPalm(K, parent, { variant: 'coconut' }), 'palm bad variant');
    guard(() => createIndoorPalm(K, parent, { height: Infinity }), 'palm height=Infinity');

    // Lighting fixture factory guards (zero parent mutation!)
    guard(() => createPendantLamp(K, parent, { style: 'chandelier' }), 'pendant bad style');
    guard(() => createPendantLamp(K, parent, { kelvin: 500 }), 'pendant low kelvin');
    guard(() => createPendantLamp(K, parent, { dimmer: -0.5 }), 'pendant negative dimmer');
    guard(() => createWallSconce(K, parent, { scale: 0 }), 'sconce scale=0');
    guard(() => createFestoonStringLights(K, parent, { count: 1 }), 'festoon count < 2');
    guard(() => createFestoonStringLights(K, parent, { sag: 0 }), 'festoon sag=0');
    guard(() => createFestoonStringLights(K, parent, { from: [0, 2, 0], to: [0, 2, 0] }), 'festoon zero span');
    guard(() => createFloorTorchiere(K, parent, { finish: 'plastic' }), 'torchiere bad finish');
    guard(() => createFloorTorchiere(K, parent, { height: 0.2 }), 'torchiere height too small');

    // Setter guards on live instances
    const liveLamp = createPendantLamp(K, parent, {});
    assert.throws(() => liveLamp.userData.api.setDimmer(-0.1), RangeError);
    assert.throws(() => liveLamp.userData.api.setDimmer(NaN), RangeError);
    assert.throws(() => liveLamp.userData.api.setKelvin(900), RangeError);
    assert.throws(() => liveLamp.userData.api.setKelvin(30000), RangeError);
    assert.throws(() => liveLamp.userData.api.setHueLevel({ hueShiftDeg: 999 }), RangeError);

    const livePlant = createMonsteraPlanter(K, parent, {});
    assert.throws(() => livePlant.userData.api.setHueLevel({ hueLevel: 'bogus' }), RangeError);
    assert.throws(() => livePlant.userData.api.setWind(NaN), RangeError);
    assert.throws(() => livePlant.userData.api.setWind(0, -1), RangeError);
  }

  console.log('Botanical extended catalog & physical Kelvin/OKLCH lighting tests passed (100%).');
  return { ok: true };
}

const isMain =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  await runBotanicalLightingTests();
}
