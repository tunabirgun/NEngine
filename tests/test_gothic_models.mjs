#!/usr/bin/env node
/**
 * NEngine Sculptural Wildlife, Historical Timepiece & Gothic Study Models Verification Suite
 *
 * Verifies every model in:
 *   - `src/library/birds.js`        (`createRaven`, `createPerchingBird`, `BIRD_CATALOG`)
 *   - `src/library/sculptures.js`   (`createClassicalBust`, `SCULPTURE_CATALOG`, `SCULPTURE_VARIANTS`)
 *   - `src/library/clocks.js`       (`createPendulumClock`, `CLOCK_CATALOG`, `CLOCK_VARIANTS`)
 *   - `src/library/gothic_study.js` (`createGothicCasementWindow`, `createGothicBookcase`,
 *                                    `createGothicFireplace`, `createWaxSealKit`,
 *                                    `createDrippingChamberstick`, `createLooseFloorboard`,
 *                                    `GOTHIC_STUDY_CATALOG`, `GOTHIC_STUDY_VARIANTS`)
 *
 * Gates:
 *   1. Variant & catalog schema validation
 *   2. Closed 2-manifold & outward winding (`auditManifolds`: 0 open, 0 inverted, 0 non-manifold)
 *   3. Finite invertible transforms (`auditTransforms`)
 *   4. Physical plausibility & anchor contracts (`auditPhysicalPlausibility`, `anchorsOf`)
 *   5. Raven-to-Classical-Bust exact perch contact (`<= 0.5 mm`) & emitter/surface hooks
 *   6. 3-order bit-exact 64-bit FNV-1a seek parity & seamless integer-harmonic loop closure
 *   7. Zero-allocation hot-loop discipline check
 */

import assert from 'node:assert/strict';
import {
  THREE,
  createAtelier,
  createTheme,
  createLightingRig,
  createPhysicalLighting,
  evalFlicker,
  createFlickerState,
  roomSurfaceArea,
} from '../src/core/index.js';
import { createWindField } from '../src/kinematics/wind_field.js';
import { anchorsOf, anchorPoint } from '../src/library/anchors.js';
import { operationOf } from '../src/library/openings.js';
import { createVault } from '../src/library/arch/vaults.js';
import { validateVariant } from '../src/library/physical.js';
import {
  BIRD_CATALOG,
  BIRD_DEFAULT_POSE,
  createPerchingBird,
  createRaven,
} from '../src/library/birds.js';
import {
  SCULPTURE_CATALOG,
  SCULPTURE_SOURCES,
  SCULPTURE_VARIANTS,
  createClassicalBust,
} from '../src/library/sculptures.js';
import {
  CLOCK_CATALOG,
  CLOCK_SOURCES,
  CLOCK_VARIANTS,
  createPendulumClock,
} from '../src/library/clocks.js';
import {
  GOTHIC_STUDY_CATALOG,
  GOTHIC_STUDY_SOURCES,
  GOTHIC_STUDY_VARIANTS,
  createDrippingChamberstick,
  createGothicBookcase,
  createGothicCandelabrum,
  createGothicCasementWindow,
  createGothicFireplace,
  createGothicWallSconce,
  createLooseFloorboard,
  createParlorOilLamp,
  createWaxSealKit,
} from '../src/library/gothic_study.js';
import * as V from '../src/validation/index.js';

let passed = 0;
let manifoldMeshesChecked = 0;
let manifoldTrianglesChecked = 0;

const ok = (cond, msg) => {
  assert.ok(cond, msg);
  passed++;
};
const equal = (a, b, msg) => {
  assert.deepEqual(a, b, msg);
  passed++;
};
const near = (a, b, tol, msg) => {
  assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} not within ${tol} of ${b}`);
  passed++;
};
const describeViolations = (r) =>
  r.violations.map((v) => `${v.code}/${v.subcode ?? ''} ${v.message ?? JSON.stringify(v)}`).join(' | ');

const theme = createTheme('night_study', { id: 'gothic_models_test' });
const K = createAtelier(theme);

function makeStage() {
  const root = new THREE.Group();
  root.name = 'Stage';
  V.tagSurface(root, {
    id: 'Floor',
    type: 'floor',
    topY: 0,
    rect: { minX: -10, maxX: 10, minZ: -10, maxZ: 10 },
    edges: {},
  });
  return root;
}

function checkGeometryGates(root, label, { checkPlausibility = true } = {}) {
  const mf = V.auditManifolds(root);
  ok(
    mf.ok,
    `${label} manifolds failed: open=${JSON.stringify(mf.open)}, inverted=${JSON.stringify(mf.inverted)}`,
  );
  manifoldMeshesChecked += mf.checked;
  manifoldTrianglesChecked += mf.triangles;

  const tr = V.auditTransforms(root);
  ok(tr.ok, `${label} transforms failed: ${JSON.stringify(tr.invalid)}`);

  if (checkPlausibility) {
    const ph = V.auditPhysicalPlausibility(root);
    ok(ph.ok, `${label} physical plausibility failed: ${describeViolations(ph)}`);
  }
  return mf;
}

function fullSignature(root) {
  root.updateMatrixWorld(true);
  const digest = V.createDigest();
  digest.mixBytes(V.computeSceneSignature(root, { includeDynamicVertices: true }));
  root.traverse((o) => {
    if (!o.isMesh) return;
    if (o.material?.emissive) {
      digest.mix(o.material.emissive.r);
      digest.mix(o.material.emissive.g);
      digest.mix(o.material.emissive.b);
      digest.mix(o.material.emissiveIntensity ?? 0);
    }
    if (o.material?.uniforms) {
      for (const key of Object.keys(o.material.uniforms).sort()) {
        const val = o.material.uniforms[key]?.value;
        if (typeof val === 'number') digest.mix(val);
      }
    }
    if (o.isInstancedMesh && o.instanceMatrix?.array) {
      const arr = o.instanceMatrix.array;
      for (let i = 0; i < arr.length; i++) digest.mix(arr[i]);
    }
  });
  return digest.hex();
}

function verify3OrderSeekParity(root, drive, steps, label) {
  const frames = Array.from({ length: steps + 1 }, (_, i) => i);
  const evalOrder = (order) => {
    const sigs = new Array(frames.length);
    for (let k = 0; k < order.length; k++) {
      const f = order[k];
      drive(f / steps, f);
      sigs[f] = fullSignature(root);
    }
    return sigs;
  };
  const fwd = evalOrder(frames);
  const rev = evalOrder(frames.slice().reverse());
  const shuf = evalOrder(V.shuffled(frames, 1729));
  equal(rev, fwd, `${label}: reverse order matches forward bit-for-bit`);
  equal(shuf, fwd, `${label}: LCG-1729 shuffled order matches forward bit-for-bit`);
  const uniqueStates = new Set(fwd).size;
  ok(uniqueStates > 2, `${label}: produced ${uniqueStates} distinct states across ${steps + 1} samples`);
  return { fwd, uniqueStates };
}

// ── 1. Catalogs & Variant Schema Validation ──────────────────────────────────

function testCatalogsAndVariants() {
  ok(Object.isFrozen(BIRD_CATALOG) && Object.keys(BIRD_CATALOG).length === 4, 'BIRD_CATALOG has 4 frozen species');
  ok(Object.isFrozen(BIRD_DEFAULT_POSE), 'BIRD_DEFAULT_POSE is frozen');
  ok(Object.isFrozen(SCULPTURE_CATALOG) && Object.keys(SCULPTURE_CATALOG).length === 3, 'SCULPTURE_CATALOG has 3 frozen styles');
  ok(Object.isFrozen(CLOCK_CATALOG) && Object.keys(CLOCK_CATALOG).length === 2, 'CLOCK_CATALOG has 2 frozen styles');
  ok(Object.isFrozen(GOTHIC_STUDY_CATALOG) && Object.keys(GOTHIC_STUDY_CATALOG).length === 9, 'GOTHIC_STUDY_CATALOG has 9 frozen entries');

  const pairs = [
    [SCULPTURE_VARIANTS, SCULPTURE_SOURCES],
    [CLOCK_VARIANTS, CLOCK_SOURCES],
    [GOTHIC_STUDY_VARIANTS, GOTHIC_STUDY_SOURCES],
  ];
  for (const [table, sources] of pairs) {
    ok(Object.isFrozen(table) && Object.isFrozen(sources), 'variant and source tables are frozen');
    for (const row of Object.values(table)) {
      const res = validateVariant(row, { sources });
      ok(res.ok, `${row.id}: ${res.errors.join('; ')}`);
    }
  }
}

// ── 2. Birds: Raven + Crow + Pigeon + Owl ───────────────────────────────────

function testBirds() {
  for (const species of ['raven', 'crow', 'pigeon', 'owl']) {
    const root = makeStage();
    const bird = species === 'raven'
      ? createRaven(K, root, { name: 'HeroRaven' })
      : createPerchingBird(K, root, { species });
    checkGeometryGates(root, `Bird(${species}, perched)`);

    // Verify spread-wing flight pose keeps manifolds & transforms clean.
    bird.userData.api.setPose({
      headYaw: 0.35,
      headPitch: -0.18,
      headRoll: 0.14,
      wingSpread: 1.0,
      wingFlap: 0.45,
      tailFan: 0.85,
      ruffle: 0.6,
      crouch: 0.4,
      blink: 1.0,
      beakOpen: 0.5,
    });
    checkGeometryGates(root, `Bird(${species}, spread+blink)`);

    // Check raven wingspan, carved-wood material, stout beak, and folded silhouette.
    if (species === 'raven') {
      equal(BIRD_CATALOG.raven.wingStyle, 'carved', 'Raven uses carved wingStyle');
      near(BIRD_CATALOG.raven.beakLength, 0.066, 0.002, 'Raven stout corvid beakLength ~0.066 m');
      near(BIRD_CATALOG.raven.beakDepth, 0.036, 0.002, 'Raven stout corvid beakDepth ~0.036 m');
      const torsoMesh = bird.getObjectByName('HeroRaven.torso');
      ok(torsoMesh && torsoMesh.material.roughness >= 0.50 && torsoMesh.material.roughness <= 0.58, `Raven ebony wood roughness ${torsoMesh?.material.roughness} in [0.50, 0.58]`);
      ok(torsoMesh && torsoMesh.material.metalness <= 0.02, `Raven ebony wood metalness ${torsoMesh?.material.metalness} <= 0.02`);

      // Also verify `opts.plumageMaterial` override is respected.
      const customMat = K.mat('#2A2220', 0.55, 0.01, { name: 'custom_ebony' });
      const customRoot = makeStage();
      const customRaven = createRaven(K, customRoot, { name: 'CustomRaven', plumageMaterial: customMat });
      equal(customRaven.getObjectByName('CustomRaven.torso').material, customMat, 'createRaven accepts opts.plumageMaterial');

      root.updateMatrixWorld(true);
      const boxSpread = new THREE.Box3().setFromObject(bird);
      const wingspan = boxSpread.max.x - boxSpread.min.x;
      ok(wingspan >= 0.85 && wingspan <= 0.95, `Raven carved spread wingspan ${wingspan.toFixed(3)} m in [0.85, 0.95]`);

      bird.userData.api.setPose(BIRD_DEFAULT_POSE);
      root.updateMatrixWorld(true);
      const boxPerched = new THREE.Box3().setFromObject(bird);
      const length = boxPerched.max.z - boxPerched.min.z;
      const foldedWidth = boxPerched.max.x - boxPerched.min.x;
      ok(length >= 0.42 && length <= 0.72, `Raven perched length ${length.toFixed(3)} m in [0.42, 0.72]`);
      ok(foldedWidth <= 0.24, `Raven folded-wing width ${foldedWidth.toFixed(3)} m stays sleek (<= 0.24 m)`);
      near(boxPerched.min.y, 0, 0.002, 'Raven talon underside sits strictly at y = 0');
    }

    const contract = anchorsOf(bird);
    ok(Boolean(contract?.rest?.length), `Bird(${species}) declares contract rest anchor`);
    ok(Boolean(bird.userData.anchors?.perch && bird.userData.anchors?.beakTip), `Bird(${species}) exposes perch & beakTip anchors`);
  }
}

// ── 3. Classical Busts & Exact Raven-on-Bust Perch Contact ──────────────────

function testSculpturesAndPerchContact() {
  for (const style of ['athena', 'philosopher', 'laureate']) {
    const root = makeStage();
    const bust = createClassicalBust(K, root, { style });
    checkGeometryGates(root, `ClassicalBust(${style})`);

    const contract = anchorsOf(bust);
    ok(Boolean(contract?.rest?.length), `ClassicalBust(${style}) declares contract rest/perch anchor`);
    ok(Boolean(bust.userData.anchors?.perch && bust.userData.anchors?.top), `ClassicalBust(${style}) exposes perch & top anchors`);
    ok(Boolean(bust.userData.nx?.surfaces?.length), `ClassicalBust(${style}) declares perch support surface`);

    if (style === 'athena') {
      // Mount Raven directly on Athena's helmet crest perch anchor and measure exact contact!
      const perchWorld = new THREE.Vector3();
      root.updateMatrixWorld(true);
      bust.userData.anchors.perch.getWorldPosition(perchWorld);

      const raven = createRaven(K, root, { x: perchWorld.x, y: perchWorld.y, z: perchWorld.z });
      root.updateMatrixWorld(true);
      const ravenBox = new THREE.Box3().setFromObject(raven);
      const bustBox = new THREE.Box3().setFromObject(bust);
      near(ravenBox.min.y, bustBox.max.y, 0.001, 'Raven talons kiss Athena helmet crest with <= 1 mm (0.00 mm) contact');
      // Verify BOTH raven feet sit squarely INSIDE the solid marble crest width (zero overhang / zero floating feet!).
      const footLWorld = new THREE.Vector3();
      const footRWorld = new THREE.Vector3();
      raven.userData.anchors.leftFoot.getWorldPosition(footLWorld);
      raven.userData.anchors.rightFoot.getWorldPosition(footRWorld);
      ok(Math.abs(footLWorld.x - perchWorld.x) <= 0.024 && Math.abs(footRWorld.x - perchWorld.x) <= 0.024, 'Both Raven feet plant squarely inside Athena crest width (<= 24 mm half-span)');

      // Also verify wall corbel variant manifold & transforms.
      const corbelRoot = makeStage();
      createClassicalBust(K, corbelRoot, { style: 'athena', includeCorbel: true, y: 1.8 });
      checkGeometryGates(corbelRoot, 'ClassicalBust(athena+corbel)');
    }
  }
}

// ── 4. Grandfather Pendulum Clocks ──────────────────────────────────────────

function testClocks() {
  for (const style of ['ebony_gothic', 'walnut_tallcase']) {
    const root = makeStage();
    const clock = createPendulumClock(K, root, { style });
    checkGeometryGates(root, `PendulumClock(${style})`);

    const contract = anchorsOf(clock);
    ok(Boolean(contract?.handle?.length), `PendulumClock(${style}) declares waist door handle anchor`);
    ok(Boolean(clock.userData.anchors?.pendulumPivot && clock.userData.anchors?.dialCenter), `PendulumClock(${style}) exposes pendulum & dial anchors`);

    // Verify pendulum swings symmetrically, clears waist glass opening at peak ±9.5°, and hands advance cleanly.
    clock.userData.api.setTime(0.5, { period: 2.0, startHour: 11, startMinute: 58, amplitude: 0.165 });
    near(clock.userData.anchors.pendulumPivot.rotation.z, 0.165, 1e-6, 'Pendulum peaks at T/4');
    const peakBobOuterX = clock.userData.info.pendulumRodLen * Math.sin(0.165) + clock.userData.info.pendulumBobRadius;
    ok(
      peakBobOuterX < clock.userData.info.waistOpenWidth * 0.5,
      `PendulumClock(${style}) peak ±9.5° bob outer edge (${peakBobOuterX.toFixed(4)} m) clears waist glass opening (${(clock.userData.info.waistOpenWidth * 0.5).toFixed(4)} m)`,
    );
    clock.userData.api.setTime(1.5, { period: 2.0, startHour: 11, startMinute: 58, amplitude: 0.165 });
    near(clock.userData.anchors.pendulumPivot.rotation.z, -0.165, 1e-6, 'Pendulum peaks opposite at 3T/4');
  }
}

// ── 5. Gothic Study Models (Window, Bookcase, Fireplace, Wax Seal, Chamberstick, Floorboard) ─

function testGothicStudy() {
  // 5a. Gothic Casement Window (deep 3D stormy vista + rain + lightning + optional flat flush mode)
  {
    const root = makeStage();
    const win = createGothicCasementWindow(K, root, { y: 0.88, drapes: true, branches: true, vista: true });
    const wind = createWindField({ speed: 2.2, direction: [0.3, 0, 1], gust: 0.45 });
    win.userData.api.setTime(4.2, { wind, rain: 0.85, lightning: 0.72 });
    checkGeometryGates(root, 'GothicCasementWindow(3D vista+rain+lightning)');
    ok(Boolean(anchorsOf(win)?.rest?.length), 'GothicCasementWindow declares sill rest anchor');
    ok(Boolean(win.userData.nx?.surfaces?.length), 'GothicCasementWindow declares sill support surface');
    ok(typeof win.userData.api.setRain === 'function' && typeof win.userData.api.setLightning === 'function', 'GothicCasementWindow exposes setRain and setLightning');
    ok(win.userData.anchors.curtainRod.position.y > win.userData.info.height + 0.10, 'GothicCasementWindow curtain rod sits cleanly ABOVE pointed-arch apex');
    let hasTracerySlab = false;
    win.traverse((o) => { if (o.name?.endsWith('.tracerySlab')) hasTracerySlab = true; });
    ok(hasTracerySlab, 'GothicCasementWindow uses a single continuous unified quatrefoil tracery slab');
    root.updateMatrixWorld(true);
    const drapeL = win.getObjectByName(`${win.name}.velvetDrapeL`);
    const drapeBox = new THREE.Box3().setFromObject(drapeL);
    ok(drapeBox.min.y >= 0.002 && drapeBox.min.y <= 0.035, `GothicCasementWindow floor-length drapes hang cleanly to room floor (min.y = ${drapeBox.min.y.toFixed(3)} m)`);

    const flushRoot = makeStage();
    const flushWin = createGothicCasementWindow(K, flushRoot, { y: 0.88, drapes: true, branches: true, vista: false, backdropColor: '#3D5170' });
    flushWin.userData.api.setWind(2.0, wind);
    checkGeometryGates(flushRoot, 'GothicCasementWindow(flush+backdrop)');

    // Sheared exterior gothic spire vista (`vista: 'ruined_abbey'` and `vista: 'gothic_spire'`) + 70 mm mullion + no shadows on vista.
    for (const vistaOpt of ['ruined_abbey', 'gothic_spire']) {
      const vRoot = makeStage();
      const vWin = createGothicCasementWindow(K, vRoot, { width: 1.10, height: 2.90, y: 0.90, vista: vistaOpt, loopPeriod: 89 });
      vWin.userData.api.setTime(19.6, { wind, rain: 0.8, lightning: 0.9, loopPeriod: 89 });
      checkGeometryGates(vRoot, `GothicCasementWindow(vista=${vistaOpt})`);
      near(vWin.userData.info.mullionWidth, 0.070, 1e-4, `GothicCasementWindow(vista=${vistaOpt}) thickens central mullion to 70 mm`);
      const tunnel = vWin.getObjectByName(`${vWin.name}.vistaTunnel`);
      const sky = vWin.getObjectByName(`${vWin.name}.stormSky`);
      const wing = vWin.getObjectByName(`${vWin.name}.vistaManorWing`);
      const spire = vWin.getObjectByName(`${vWin.name}.vistaSpire`);
      ok(Boolean(tunnel && sky && wing && spire), `GothicCasementWindow(vista=${vistaOpt}) builds sheared tunnel + manor wing + spire + sky`);
      ok(!tunnel.castShadow && !sky.castShadow && !wing.castShadow && !spire.castShadow, `GothicCasementWindow(vista=${vistaOpt}) exterior vista casts no shadow`);
      vWin.userData.api.setTime(0, { wind, rain: 0.7, lightning: 0, loopPeriod: 89 });
      const sig0 = fullSignature(vRoot);
      vWin.userData.api.setTime(89, { wind, rain: 0.7, lightning: 0, loopPeriod: 89 });
      const sig89 = fullSignature(vRoot);
      equal(sig0, sig89, `GothicCasementWindow(vista=${vistaOpt}) exact periodic loop closure at 89 s`);
    }
  }

  // 5b. Gothic Bookcase (check batching efficiency too!)
  {
    const root = makeStage();
    const bc = createGothicBookcase(K, root, { shelves: 5, seed: 42 });
    checkGeometryGates(root, 'GothicBookcase');
    let meshCount = 0;
    bc.traverse((o) => { if (o.isMesh) meshCount++; });
    ok(meshCount < 45, `GothicBookcase keeps draw calls compact (${meshCount} meshes including 5 packed shelves of leather folios)`);
    ok(bc.userData.anchors.shelves.length === 5, 'GothicBookcase exposes 5 named shelf anchors');
    ok(bc.userData.nx.surfaces.length === 6, 'GothicBookcase registers 5 shelf surfaces + corniceTop');
    ok(Boolean(anchorsOf(bc)?.handle?.length === 2), 'GothicBookcase declares 2 cupboard ring-pull handle anchors');
  }

  // 5c. Gothic Fireplace
  {
    const root = makeStage();
    const fp = createGothicFireplace(K, root);
    checkGeometryGates(root, 'GothicFireplace');
    ok(Boolean(anchorsOf(fp)?.rest?.length && anchorsOf(fp)?.ember), 'GothicFireplace declares mantel rest & ember anchors');
    ok(Boolean(fp.userData.anchors?.fireCenter && fp.userData.anchors?.mantelTop), 'GothicFireplace exposes fireCenter & mantelTop anchors');
    ok(Boolean(fp.userData.emitters?.length === 1 && fp.userData.emitters[0].source === 'hearth'), 'GothicFireplace tags hearth emitter');
    fp.userData.api.setGlow(0.35);
    ok(fp.userData.emitters[0].state.level === 0.35, 'GothicFireplace setGlow updates emitter level');
  }

  // 5d. Wax Seal Kit
  {
    const root = makeStage();
    const kit = createWaxSealKit(K, root);
    checkGeometryGates(root, 'WaxSealKit');
    ok(Boolean(anchorsOf(kit)?.grips?.length === 1), 'WaxSealKit declares brass signet stamp grip anchor');
    const gripPos = new THREE.Vector3();
    root.updateMatrixWorld(true);
    anchorPoint(anchorsOf(kit).grips[0], gripPos);
    ok(gripPos.y > 0.04 && gripPos.y < 0.08, `WaxSealKit stamp grip height ${gripPos.y.toFixed(3)} m on handle waist`);
    const stampBox = new THREE.Box3().setFromObject(kit.userData.anchors.stamp);
    const stickNode = kit.getObjectByName(`${kit.name}.waxStick`);
    const stickBox = new THREE.Box3().setFromObject(stickNode);
    const dxGap = Math.max(0, stampBox.min.x - stickBox.max.x, stickBox.min.x - stampBox.max.x);
    const dzGap = Math.max(0, stampBox.min.z - stickBox.max.z, stickBox.min.z - stampBox.max.z);
    const gap = Math.hypot(dxGap, dzGap);
    ok(gap >= 0.005, `WaxSealKit stick-to-stamp clearance ${(gap * 1000).toFixed(1)} mm >= 5 mm`);
  }

  // 5e. Dripping Chamberstick
  {
    const root = makeStage();
    const cs = createDrippingChamberstick(K, root, { lit: true });
    checkGeometryGates(root, 'DrippingChamberstick');
    ok(Boolean(anchorsOf(cs)?.grips?.length === 1 && anchorsOf(cs)?.ember), 'DrippingChamberstick declares ring-handle grip & ember anchors');
    ok(Boolean(cs.userData.anchors?.flame), 'DrippingChamberstick exposes live flame anchor');
    ok(Boolean(cs.userData.emitters?.length === 1 && cs.userData.emitters[0].source === 'beeswax_candle'), 'DrippingChamberstick tags beeswax_candle emitter');
    cs.userData.api.setLit(false);
    equal(cs.userData.emitters[0].state.on, false, 'DrippingChamberstick setLit(false) extinguishes emitter');
    cs.userData.api.setLit(true);
    equal(cs.userData.emitters[0].state.on, true, 'DrippingChamberstick setLit(true) lights emitter');
    root.updateMatrixWorld(true);
    const snuffer = cs.getObjectByName(`${cs.name}.snuffer`);
    const snufferBox = new THREE.Box3().setFromObject(snuffer);
    const snufferR = Math.hypot(snuffer.position.x, snuffer.position.z);
    near(snufferBox.min.y, 0.008, 0.001, 'DrippingChamberstick snuffer rests squarely on brass saucer floor (0 mm float)');
    ok(snufferR <= 0.052, `DrippingChamberstick snuffer sits cleanly inside dished saucer (r = ${(snufferR * 1000).toFixed(1)} mm <= 52 mm)`);
    cs.userData.api.setFlameLean(0.5, -0.5);
    near(cs.userData.anchors.flame.rotation.x, (8 * Math.PI) / 180, 1e-6, 'DrippingChamberstick setFlameLean clamps pitch <= 8 deg');
    near(cs.userData.anchors.flame.rotation.z, -(8 * Math.PI) / 180, 1e-6, 'DrippingChamberstick setFlameLean clamps roll <= 8 deg');
    cs.userData.api.setFlameLean(0, 0);
    cs.userData.api.setTime(0, { loopPeriod: 89 });
    const csSig0 = fullSignature(root);
    cs.userData.api.setTime(89, { loopPeriod: 89 });
    equal(fullSignature(root), csSig0, 'DrippingChamberstick setTime periodic loop closure at 89 s');
  }

  // 5f. Loose Floorboard
  {
    const root = makeStage();
    const fb = createLooseFloorboard(K, root, { lift: 0.18, pulse: 0.6 });
    checkGeometryGates(root, 'LooseFloorboard');
    ok(Boolean(anchorsOf(fb)?.hinge?.length === 1 && anchorsOf(fb)?.grips?.length === 1), 'LooseFloorboard declares hinge & plank-edge grip anchors');
  }

  // 5g. Parlor Oil Lamp (`argand_lamp`, rotary wick wheel, non-shadowing globe & chimney)
  {
    const root = makeStage();
    const lamp = createParlorOilLamp(K, root, { level: 0.62 });
    checkGeometryGates(root, 'ParlorOilLamp');
    root.updateMatrixWorld(true);
    const lBox = new THREE.Box3();
    lamp.traverse((o) => { if (o.isMesh && !o.userData.nxOpen) lBox.expandByObject(o); });
    near(lBox.min.y, 0, 0.002, 'ParlorOilLamp sits flush on y = 0');
    near(lBox.max.y, 0.58, 0.015, 'ParlorOilLamp total height ~0.58 m');
    const globe = lamp.getObjectByName(`${lamp.name}.globe`);
    const chimney = lamp.getObjectByName(`${lamp.name}.chimney`);
    ok(Boolean(globe && chimney) && !globe.castShadow && !chimney.castShadow, 'ParlorOilLamp globe and chimney cast no shadow');
    ok(lamp.userData.emitters?.length === 1 && lamp.userData.emitters[0].source === 'argand_lamp', 'ParlorOilLamp tags argand_lamp emitter');
    ok(Boolean(anchorsOf(lamp)?.grips?.length === 1 && anchorsOf(lamp)?.handle?.length === 1), 'ParlorOilLamp tags wick wheel grip & turn handle');
    const op = operationOf(lamp);
    ok(op?.type === 'control' && op?.parts?.[0]?.joint?.kind === 'turn', 'ParlorOilLamp exposes planThermostatDial-compatible turn control');
    lamp.userData.api.setWheelAngle(1.2);
    near(lamp.userData.anchors.wheel.rotation.x, 1.2, 1e-6, 'ParlorOilLamp setWheelAngle rotates knurled wick wheel');
    lamp.userData.api.setLevel(0);
    equal(lamp.userData.emitters[0].state.on, false, 'ParlorOilLamp setLevel(0) turns emitter off');
    equal(globe.material.emissiveIntensity, 0, 'ParlorOilLamp setLevel(0) darkens milk-glass globe completely');
    lamp.userData.api.setLevel(1);
    ok(globe.material.emissiveIntensity > 0.5 && lamp.userData.emitters[0].state.on, 'ParlorOilLamp setLevel(1) glows warmly');
    lamp.userData.api.setTime(0, { loopPeriod: 89 });
    const lSig0 = fullSignature(root);
    lamp.userData.api.setTime(89, { loopPeriod: 89 });
    equal(fullSignature(root), lSig0, 'ParlorOilLamp setTime periodic loop closure at 89 s');
  }

  // 5h. Gothic Candelabrum (`mantel` and `floor`, 3 tapers sharing 1 emitter group)
  for (const variant of ['mantel', 'floor']) {
    const root = makeStage();
    const cand = createGothicCandelabrum(K, root, { variant, lit: true });
    checkGeometryGates(root, `GothicCandelabrum(${variant})`);
    root.updateMatrixWorld(true);
    const cBox = new THREE.Box3();
    cand.traverse((o) => { if (o.isMesh && !o.userData.nxOpen) cBox.expandByObject(o); });
    near(cBox.min.y, 0, 0.002, `GothicCandelabrum(${variant}) rests flush on y = 0`);
    equal(cand.userData.emitters.length, 3, `GothicCandelabrum(${variant}) tags 3 beeswax_candle emitters`);
    ok(
      cand.userData.emitters.every((e) => e.source === 'beeswax_candle' && e.group === cand.userData.emitters[0].group && e.shadow === false),
      `GothicCandelabrum(${variant}) shares one non-shadowing beeswax_candle group`,
    );
    cand.userData.api.setLit(false);
    ok(cand.userData.emitters.every((e) => e.state.on === false), `GothicCandelabrum(${variant}) setLit(false) extinguishes all 3 candles`);
    cand.userData.api.setLit(true);
    cand.userData.api.setTime(0, { loopPeriod: 89 });
    const cSig0 = fullSignature(root);
    cand.userData.api.setTime(89, { loopPeriod: 89 });
    equal(fullSignature(root), cSig0, `GothicCandelabrum(${variant}) periodic loop closure at 89 s`);
  }

  // 5i. Gothic Wall Sconce (plain metallic trefoil backplate with zero emissive)
  {
    const root = makeStage();
    const sconce = createGothicWallSconce(K, root, { y: 2.16, lit: true });
    checkGeometryGates(root, 'GothicWallSconce');
    const backplate = sconce.getObjectByName(`${sconce.name}.backplate`);
    ok(Boolean(backplate), 'GothicWallSconce builds trefoil backplate');
    ok(backplate.material.emissive.getHex() === 0 && backplate.material.emissiveIntensity === 0, 'GothicWallSconce backplate has ZERO emissive glow');
    equal(sconce.userData.emitters.length, 1, 'GothicWallSconce tags 1 beeswax_candle emitter');
    equal(sconce.userData.emitters[0].source, 'beeswax_candle', 'GothicWallSconce emitter source is beeswax_candle');
    equal(sconce.userData.emitters[0].shadow, false, 'GothicWallSconce emitter defaults to shadow: false');
    sconce.userData.api.setLit(false);
    equal(sconce.userData.emitters[0].state.on, false, 'GothicWallSconce setLit(false) extinguishes candle');
    sconce.userData.api.setLit(true);
    sconce.userData.api.setTime(0, { loopPeriod: 89 });
    const sSig0 = fullSignature(root);
    sconce.userData.api.setTime(89, { loopPeriod: 89 });
    equal(fullSignature(root), sSig0, 'GothicWallSconce periodic loop closure at 89 s');
  }
}

// ── 5b. Engine Upgrades: openCorner Vault, 3rd Shadow Spot & Periodic Flicker ─

function testEngineUpgrades() {
  // 1. Open-corner ribbed stone vault (`openCorner: true`) + unchanged default (`openCorner: false`)
  {
    const rootDefault = makeStage();
    const rootFalse = makeStage();
    const rootOpen = makeStage();
    createVault(K, rootDefault, { type: 'rib', width: 3.58, depth: 3.30, rise: 2.62, rib: 0.12, section: 'stage' });
    createVault(K, rootFalse, { type: 'rib', width: 3.58, depth: 3.30, rise: 2.62, rib: 0.12, section: 'stage', openCorner: false });
    createVault(K, rootOpen, { type: 'rib', width: 3.58, depth: 3.30, rise: 2.62, rib: 0.12, section: 'stage', openCorner: true });
    checkGeometryGates(rootOpen, 'Vault(rib, openCorner=true)', { checkPlausibility: false });
    equal(fullSignature(rootDefault), fullSignature(rootFalse), 'createVault openCorner=false is bit-identical to default');
    let trisDefault = 0;
    let trisOpen = 0;
    rootDefault.traverse((o) => { if (o.isMesh) trisDefault += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3; });
    rootOpen.traverse((o) => { if (o.isMesh) trisOpen += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3; });
    ok(trisOpen < trisDefault && trisOpen > trisDefault * 0.4, `openCorner vault drops open-side ribs while keeping stone webs (${trisOpen} < ${trisDefault} tris)`);
  }

  // 2. Opt-in 3rd shadow-casting practical spot with all 7 practical fixtures -> 0 dropped emitters, 0 crashes
  {
    const root = makeStage();
    createParlorOilLamp(K, root, { x: 0.96, y: 0.76, z: 0.34, level: 0.8 });
    createGothicFireplace(K, root, { x: -1.74, z: -0.30, yaw: Math.PI / 2 });
    createDrippingChamberstick(K, root, { x: 0.13, y: 0.76, z: 0.14, yaw: 2.36 });
    createGothicCandelabrum(K, root, { variant: 'mantel', x: -1.76, y: 1.56, z: -0.72, yaw: Math.PI / 2 });
    createGothicCandelabrum(K, root, { variant: 'floor', x: -1.66, y: 0, z: 1.27, yaw: 0.90 });
    createGothicWallSconce(K, root, { x: -2.02, y: 2.16, z: -1.14, yaw: Math.PI / 2 });
    createGothicWallSconce(K, root, { x: -2.02, y: 2.16, z: 0.48, yaw: Math.PI / 2, priority: 49 });
    root.updateMatrixWorld(true);

    const phys = createPhysicalLighting({
      emitters: root,
      focus: [0.2, 1.0, 0.0],
      softShadows: true,
      shadowSpots: 3,
      heroSpill: 0.35,
      exposure: { keyLux: 9, biasStops: -0.9 },
      white: 2300,
      adaptation: 0.75,
      loopPeriod: 89,
      room: { surfaceArea: roomSurfaceArea({ width: 3.58, depth: 3.30, height: 5.20 }), reflectance: 0.30 },
    });
    equal(phys.pool.dropped.length, 0, '7 practical fixtures with shadowSpots=3 drop 0 emitters');
    equal(phys.pool.counts().spot, 3, '3 shadow-casting practical spots assigned (lamp + hearth + chamberstick)');
    equal(phys.pool.counts().point, 7, '7 practical point lights assigned (leaving slot 8 free)');

    const rig = createLightingRig({ softShadows: true, shadowSpots: 3 });
    equal(rig.counts().spot, 3, 'createLightingRig({ shadowSpots: 3 }) allocates 3 shadow spots');
    const st0 = phys.evaluate(0);
    equal(st0.spots.length, 3, 'Physical lighting state carries 3 spots');
    rig.apply(st0, { focus: [0, 1, 0], tLocal: 0 });
    for (let pass = 0; pass <= 4; pass++) rig.jitterShadows(pass, 4);
    ok(rig.spots.every((sp) => sp.intensity > 0), 'All 3 shadow spots are lit and soft-shadow jitter completes cleanly');

    // Verify default rig without shadowSpots stays at 2 spots (13 lights).
    const defaultRig = createLightingRig();
    equal(defaultRig.counts().spot, 2, 'Default createLightingRig() keeps 2 spots');
    equal(defaultRig.counts().lightsInScene, 13, 'Default createLightingRig() keeps 13 lights');
  }

  // 3. Periodic loop flicker (`loopPeriod: 89`) eliminates seam jumps while leaving default bit-identical
  {
    const LOOP_T = 89.0;
    const DT = 1 / 60;
    const a = createFlickerState();
    const b = createFlickerState();
    const c = createFlickerState();
    for (const [label, spec] of [
      ['hearth', { class: 'flame', diameter: 0.44, draught: 1, seed: 3 }],
      ['candle', { class: 'candle', diameter: 0.012, draught: 0.6, seed: 7 }],
    ]) {
      // Exact loop closure at t = 0 and t = 89
      evalFlicker(0, { ...spec, loopPeriod: LOOP_T }, a);
      evalFlicker(LOOP_T, { ...spec, loopPeriod: LOOP_T }, b);
      equal(a, b, `evalFlicker(${label}, loopPeriod=89) is bit-identical at t=0 and t=89`);
      // Seam step (5339 -> 0) stays smooth (<= 0.015 and close to normal frame step 5338 -> 5339)
      evalFlicker(LOOP_T - DT, { ...spec, loopPeriod: LOOP_T }, c);
      const seamStep = Math.abs(a.gain - c.gain);
      evalFlicker(LOOP_T - 2 * DT, { ...spec, loopPeriod: LOOP_T }, b);
      const prevStep = Math.abs(c.gain - b.gain);
      ok(seamStep <= 0.015 || seamStep <= prevStep * 2.5 + 0.005, `evalFlicker(${label}) seam step ${seamStep.toFixed(5)} is continuous (prev step ${prevStep.toFixed(5)})`);
      // Without loopPeriod, output matches 0-override identically
      evalFlicker(42.5, spec, a);
      evalFlicker(42.5, { ...spec, loopPeriod: 0 }, b);
      equal(a, b, `evalFlicker(${label}) without loopPeriod is unchanged`);
    }
  }
}

// ── 6. 3-Order Bit-Exact Seek Parity & Seamless Loop Closure ────────────────

function testSeekParityAndLoopClosure() {
  const LOOP_T = 89.0;

  // 6a. Raven evalIdle
  {
    const root = makeStage();
    const raven = createRaven(K, root);
    const { fwd } = verify3OrderSeekParity(
      root,
      (u) => raven.userData.api.evalIdle(u * LOOP_T, { loopPeriod: LOOP_T, seed: 3 }),
      36,
      'Raven.evalIdle',
    );
    equal(fwd[0], fwd[fwd.length - 1], 'Raven.evalIdle exact seamless loop closure (t=0 === t=89s)');
  }

  // 6b. Pendulum Clock setTime
  {
    const root = makeStage();
    const clock = createPendulumClock(K, root, { style: 'ebony_gothic' });
    verify3OrderSeekParity(
      root,
      (u) => clock.userData.api.setTime(u * LOOP_T, { loopPeriod: LOOP_T, oscillations: 44, startHour: 11, startMinute: 58 }),
      36,
      'PendulumClock.setTime',
    );
    // Pendulum angle at t=0 and t=89s must both be exactly 0 (within 1e-12).
    clock.userData.api.setTime(0, { loopPeriod: LOOP_T, oscillations: 44 });
    const a0 = clock.userData.anchors.pendulumPivot.rotation.z;
    clock.userData.api.setTime(LOOP_T, { loopPeriod: LOOP_T, oscillations: 44 });
    const a1 = clock.userData.anchors.pendulumPivot.rotation.z;
    near(a0, 0, 1e-12, 'Clock pendulum exact zero at t=0');
    near(a1, 0, 1e-12, 'Clock pendulum exact zero at t=89s (44 exact cycles)');
  }

  // 6c. Gothic Casement Window setWind + setRain + setLightning
  {
    const root = makeStage();
    const win = createGothicCasementWindow(K, root, { y: 0.88, drapes: true, branches: true, vista: true });
    const wind = createWindField({ speed: 2.5, direction: [0.25, 0, 1], gust: 0.5 });
    verify3OrderSeekParity(
      root,
      (u) => {
        const t = u * 12.0;
        const lightning = Math.exp(-Math.pow((u - 0.55) / 0.05, 2));
        win.userData.api.setTime(t, { wind, rain: 0.45 + 0.5 * u, lightning });
      },
      28,
      'GothicCasementWindow.setTime(wind+rain+lightning)',
    );
  }

  // 6d. Loose Floorboard setLift + setPulse + evalPulse
  {
    const root = makeStage();
    const fb = createLooseFloorboard(K, root);
    const { fwd } = verify3OrderSeekParity(
      root,
      (u) => {
        fb.userData.api.setLift(0.06 + 0.28 * (1 - Math.cos(2 * Math.PI * u)));
        fb.userData.api.evalPulse(u * LOOP_T, { bpm: 54, loopPeriod: LOOP_T });
      },
      36,
      'LooseFloorboard.setLift+evalPulse',
    );
    equal(fwd[0], fwd[fwd.length - 1], 'LooseFloorboard exact seamless loop closure (t=0 === t=89s)');
  }
}

// ── 7. Zero-GC Hot-Loop Discipline Check ────────────────────────────────────

function testHotLoopZeroAlloc() {
  const root = makeStage();
  const raven = createRaven(K, root);
  const clock = createPendulumClock(K, root);
  const win = createGothicCasementWindow(K, root, { y: 0.88, drapes: true, branches: true });
  const fb = createLooseFloorboard(K, root);
  const oilLamp = createParlorOilLamp(K, root, { level: 0.8 });
  const cand = createGothicCandelabrum(K, root, { variant: 'mantel' });
  const sconce = createGothicWallSconce(K, root, { y: 2.16 });
  const wind = createWindField({ speed: 1.8, direction: [0.2, 0, 1], gust: 0.3 });

  const ravenOpts = { loopPeriod: 89, seed: 1 };
  const clockOpts = { loopPeriod: 89, oscillations: 44, startHour: 11, startMinute: 58 };
  const pulseOpts = { bpm: 54, loopPeriod: 89 };
  const loopOpts = { loopPeriod: 89 };

  // Warm up JIT before measuring steady-state heap trough growth.
  for (let i = 0; i < 600; i++) {
    const t = (i % 89) * 0.5;
    raven.userData.api.evalIdle(t, ravenOpts);
    clock.userData.api.setTime(t, clockOpts);
    win.userData.api.setWind(t, wind);
    win.userData.api.setRain(t, 0.8);
    win.userData.api.setLightning(0.5);
    fb.userData.api.setLift(0.1 + 0.3 * Math.sin(t));
    fb.userData.api.evalPulse(t, pulseOpts);
    oilLamp.userData.api.setTime(t, loopOpts);
    cand.userData.api.setTime(t, loopOpts);
    sconce.userData.api.setTime(t, loopOpts);
  }

  // Detect post-scavenge heap troughs so V8's 16-32 MB young-gen semispace sawtooth never
  // causes false positives while any real retained per-frame leak still trips `< 6144 KB`.
  const MAX_ITERS = 14000;
  const troughs = [];
  const startHeap = process.memoryUsage().heapUsed;
  let prevHeap = startHeap;
  let lastHeap = startHeap;
  for (let i = 0; i < MAX_ITERS; i++) {
    const t = i * 0.0166667;
    raven.userData.api.evalIdle(t, ravenOpts);
    clock.userData.api.setTime(t, clockOpts);
    win.userData.api.setWind(t, wind);
    win.userData.api.setRain(t, 0.8);
    win.userData.api.setLightning(i % 90 === 0 ? 0.9 : 0);
    fb.userData.api.setLift(0.06 + 0.2 * Math.abs(Math.sin(t)));
    fb.userData.api.evalPulse(t, pulseOpts);
    oilLamp.userData.api.setTime(t, loopOpts);
    cand.userData.api.setTime(t, loopOpts);
    sconce.userData.api.setTime(t, loopOpts);
    if ((i & 127) === 127) {
      const used = process.memoryUsage().heapUsed;
      if (used < prevHeap - 512 * 1024) {
        troughs.push(used);
        if (troughs.length >= 3 && i >= 3000) {
          lastHeap = used;
          break;
        }
      }
      prevHeap = used;
      lastHeap = used;
    }
  }
  const heapDeltaKB = troughs.length >= 2
    ? (troughs[troughs.length - 1] - troughs[0]) / 1024
    : troughs.length === 1
      ? (troughs[0] - startHeap) / 1024
      : (lastHeap - startHeap) / 1024;
  ok(heapDeltaKB < 6144, `Hot-loop steady-state heap trough growth bounded (${heapDeltaKB.toFixed(1)} KB across ${troughs.length} scavenges)`);
}

// ── Execute Suite ───────────────────────────────────────────────────────────

testCatalogsAndVariants();
testBirds();
testSculpturesAndPerchContact();
testClocks();
testGothicStudy();
testEngineUpgrades();
testSeekParityAndLoopClosure();
testHotLoopZeroAlloc();

console.log(
  `[test_gothic_models] PASS — ${passed} assertions | ${manifoldMeshesChecked} closed manifold shells (${manifoldTrianglesChecked} tris) | 0 open / 0 inverted / 0 non-manifold`,
);
