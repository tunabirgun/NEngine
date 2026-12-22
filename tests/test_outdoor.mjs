#!/usr/bin/env node
/**
 * NEngine Outdoor Scenery & Streetscape Catalog Verification Suite
 *
 * Verifies across a 3-condition sweep (['night_study', 0, 32],
 * ['archival_paper', Math.PI / 2, 64], ['night_study', -0.57, 96]):
 *   1. Deterministic DataTexture paving inlays & pattern/parameter distinctness
 *   2. Full 13-piece outdoor streetscape assembly: grounding, watertight closed
 *      2-manifolds (`auditManifolds`), finite transforms (`auditTransforms`), and
 *      22-gate spatial compliance (`auditSceneSpatial`) pre-batch, post-
 *      `createBatchedStaticGroup` (`mode === 'batched'`, `batchedMeshes < sourceMeshes`),
 *      and post-`bakeStaticGroup`
 *   3. Ergonomics & spatial integration: `pairChairToDesk`, `placePropSafely(..., { strict: true })`
 *      on bistro table & stone planter box, `createMotivatedLight` on streetlamp,
 *      zero `THREE.Light` instances in streetlamp, and `DOOR_SWING_BLOCKED` negative
 *      control on swinging iron fence gate
 *   4. 3-order Forward / Reverse / LCG-1729 Shuffled `auditSeekParity` across 24 frames
 *      driving fountain `setTime`, gate `setOpen`, mailbox `setFlap`, and lamp `setGlow`
 *   5. Defensive option & setter error guards with zero parent mutation on throw
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  THREE,
  createAtelier,
  createMotivatedLight,
  bakeStaticGroup,
  createBatchedStaticGroup,
} from '../src/core/index.js';
import {
  auditManifolds,
  auditTransforms,
  auditSceneSpatial,
  auditSeekParity,
  computeSceneSignature,
} from '../src/validation/index.js';
import {
  placePropSafely,
  pairChairToDesk,
  createStudyChair,
  createCoffeeCupAndSaucer,
  createPottedBotanical,
} from '../src/library/index.js';
import {
  OUTDOOR_CATALOG,
  createCobblestonePaving,
  createFlagstonePath,
  createStreetLamp,
  createParkBench,
  createStoneFountain,
  createIronFenceSection,
  createSidewalkBistroSet,
  createStreetBollard,
  createStonePlanterBox,
  createShopAwning,
  createVintageMailbox,
  createStreetSignpost,
  createCurbSection,
} from '../src/library/outdoor.js';

const close = (a, b, eps = 1e-5) =>
  assert.ok(Math.abs(a - b) < eps, `Expected ${a} to be within ${eps} of ${b}`);
// Exact vertex bounds. Before 0.187, three.js read a BatchedMesh's packed, untransformed
// vertices here; its instance-aware bounding box is what later versions use.
const bounds = (obj) => {
  obj.updateMatrixWorld(true);
  const box = new THREE.Box3();
  const batched = [];
  obj.traverse((o) => { if (o.isBatchedMesh) batched.push(o); });
  if (!batched.length) return box.setFromObject(obj, true);
  const own = new THREE.Box3();
  obj.traverse((o) => {
    if (!o.isMesh && !o.isLine && !o.isPoints) return;
    if (o.isBatchedMesh) {
      o.computeBoundingBox();
      box.union(own.copy(o.boundingBox).applyMatrix4(o.matrixWorld));
      return;
    }
    const position = o.geometry.getAttribute('position');
    const v = new THREE.Vector3();
    for (let i = 0; position && i < position.count; i++) box.expandByPoint((o.isMesh ? o.getVertexPosition(i, v) : v.fromBufferAttribute(position, i)).applyMatrix4(o.matrixWorld));
  });
  return box;
};
const inlayPixels = (obj) => obj.children[0].material.map.image.data;

const CONDITIONS = [
  ['night_study', 0, 32],
  ['archival_paper', Math.PI / 2, 64],
  ['night_study', -0.57, 96],
];

function buildStreetscape(K, { yaw, size, variantIdx }) {
  const root = new THREE.Group();
  root.name = `OutdoorStreetscape.${variantIdx}`;

  // Ground inlays (cobblestone street + flagstone promenade side by side)
  const cobble = createCobblestonePaving(K, root, {
    width: 16,
    depth: 12,
    x: 0,
    z: 0,
    pattern: variantIdx % 2 === 0 ? 'running' : 'fan',
    curbWidth: 0.25,
    gutterWidth: 0.3,
    curbEdge: 'minZ',
    wetness: variantIdx === 1 ? 0.1 : 0.45,
    seed: 17 + variantIdx,
    pixelWidth: size,
    pixelHeight: size,
  });
  const flagstone = createFlagstonePath(K, root, {
    width: 16,
    depth: 4,
    x: 0,
    z: -8.2,
    seed: 31 + variantIdx,
    moss: 0.3,
    wear: 0.4,
    pixelWidth: size,
    pixelHeight: size,
  });

  // 3. Street lamp (single/double x lantern/globe across sweep)
  const lampVariant = variantIdx === 1 ? 'double' : 'single';
  const lampStyle = variantIdx === 2 ? 'globe' : 'lantern';
  const lamp = createStreetLamp(K, root, {
    x: -5.4,
    z: -3.2,
    yaw,
    variant: lampVariant,
    style: lampStyle,
    height: 3.3 + variantIdx * 0.15,
  });

  // 4. Park bench (2 or 3 seats across sweep)
  const bench = createParkBench(K, root, {
    x: -2.4,
    z: -3.6,
    yaw,
    seats: variantIdx === 1 ? 2 : 3,
  });

  // 5. Stone fountain (octagonal or round across sweep)
  const fountain = createStoneFountain(K, root, {
    x: 0.0,
    z: 2.5,
    yaw,
    shape: variantIdx === 1 ? 'round' : 'octagonal',
    radius: 1.15,
    seed: 7 + variantIdx,
  });

  // 6. Iron fence sections (static bay + swinging gate bay)
  const fenceStatic = createIronFenceSection(K, root, {
    x: -4.6,
    z: 3.4,
    yaw,
    length: 2.2,
    gate: false,
  });
  const fenceGate = createIronFenceSection(K, root, {
    x: 4.4,
    z: 3.2,
    yaw,
    length: 2.4,
    gate: true,
    gateWidth: 1.0,
    maxAngleDeg: 95,
    open: 0,
  });

  // 7. Sidewalk bistro set with chairs + placed coffee cup
  const bistroChairs = variantIdx === 0 ? 2 : variantIdx === 1 ? 4 : 3;
  const bistro = createSidewalkBistroSet(K, root, {
    x: 3.2,
    z: -2.8,
    yaw,
    chairs: bistroChairs,
  });
  const cup = placePropSafely(createCoffeeCupAndSaucer(K, null), bistro, {
    u: 0.5,
    v: 0.5,
    yaw: 0.25,
    strict: true,
  });

  // 8. Street bollard (iron or stone)
  const bollard = createStreetBollard(K, root, {
    x: -6.2,
    z: 0.2,
    yaw,
    style: variantIdx === 1 ? 'stone' : 'iron',
    chainRings: variantIdx === 2,
  });

  // 9. Stone planter box + strictly placed potted botanical
  const planter = createStonePlanterBox(K, root, {
    x: 6.0,
    z: -2.4,
    yaw,
  });
  const plant = placePropSafely(
    createPottedBotanical(K, null, { kind: variantIdx === 1 ? 'fern' : 'olive', seed: 5 + variantIdx }),
    planter,
    { u: 0.5, v: 0.5, yaw: 0.3, strict: true },
  );

  // 10. Wall-mounted shop awning (elevated on facade plane, mounted: true)
  const awning = createShopAwning(K, root, {
    x: 0.4,
    y: 2.75,
    z: -5.2,
    yaw,
    stripes: 8 + variantIdx * 2,
  });

  // 11. Vintage freestanding pillar mailbox
  const mailbox = createVintageMailbox(K, root, {
    x: -3.4,
    z: 0.2,
    yaw,
    flap: 0,
  });

  // 12. Cast-iron directional street signpost
  const signpost = createStreetSignpost(K, root, {
    x: 6.0,
    z: 0.2,
    yaw,
    blades: 1 + ((variantIdx + 1) % 4),
  });

  // 13. Chamfered granite curb & gutter section
  const curb = createCurbSection(K, root, {
    x: 0.2,
    z: -1.8,
    yaw,
    length: 2.4,
    blocks: 3,
  });

  return {
    root,
    cobble,
    flagstone,
    lamp,
    bench,
    fountain,
    fenceStatic,
    fenceGate,
    bistro,
    cup,
    bollard,
    planter,
    plant,
    awning,
    mailbox,
    signpost,
    curb,
  };
}

export async function runOutdoorTests() {
  assert.equal(Object.keys(OUTDOOR_CATALOG).length, 13, 'OUTDOOR_CATALOG must expose all 13 factories');
  assert.ok(Object.isFrozen(OUTDOOR_CATALOG), 'OUTDOOR_CATALOG must be frozen');

  for (let variantIdx = 0; variantIdx < CONDITIONS.length; variantIdx++) {
    const [theme, yaw, size] = CONDITIONS[variantIdx];
    const K = createAtelier(theme);

    // ── 1. Paving DataTexture Determinism & Pattern Distinctness ─────────
    const runOpts = {
      width: 5,
      depth: 4,
      pattern: 'running',
      curbWidth: 0.24,
      gutterWidth: 0.28,
      curbEdge: 'minZ',
      wetness: 0.35,
      seed: 42,
      pixelWidth: size,
      pixelHeight: size + 4,
    };
    const cobbleA = createCobblestonePaving(K, null, runOpts);
    const cobbleB = createCobblestonePaving(K, null, runOpts);
    const cobbleFan = createCobblestonePaving(K, null, { ...runOpts, pattern: 'fan' });
    const cobbleDry = createCobblestonePaving(K, null, { ...runOpts, wetness: 0.0 });
    const cobbleColor = createCobblestonePaving(K, null, { ...runOpts, color: '#6E5A4C' });
    const flagA = createFlagstonePath(K, null, {
      width: 5,
      depth: 4,
      seed: 42,
      pixelWidth: size,
      pixelHeight: size + 4,
    });
    const flagB = createFlagstonePath(K, null, {
      width: 5,
      depth: 4,
      seed: 42,
      pixelWidth: size,
      pixelHeight: size + 4,
    });
    const flagMossless = createFlagstonePath(K, null, {
      width: 5,
      depth: 4,
      seed: 42,
      moss: 0,
      pixelWidth: size,
      pixelHeight: size + 4,
    });

    assert.equal(cobbleA.userData.nx.surfaces[0].type, 'floor');
    assert.equal(cobbleA.children[0].userData.nxOpen, 'inlay');
    assert.equal(flagA.userData.nx.surfaces[0].type, 'floor');
    assert.equal(flagA.children[0].userData.nxOpen, 'inlay');
    assert.equal(inlayPixels(cobbleA).length, 4 * size * (size + 4));
    assert.deepEqual(inlayPixels(cobbleA), inlayPixels(cobbleB), 'Cobblestone DataTexture must be deterministic');
    assert.notDeepEqual(inlayPixels(cobbleA), inlayPixels(cobbleFan), 'Running vs fan cobblestone patterns must differ');
    assert.notDeepEqual(inlayPixels(cobbleA), inlayPixels(cobbleDry), 'Wetness must alter cobblestone pixels');
    assert.notDeepEqual(inlayPixels(cobbleA), inlayPixels(cobbleColor), 'Color override must alter cobblestone pixels');
    assert.deepEqual(inlayPixels(flagA), inlayPixels(flagB), 'Flagstone DataTexture must be deterministic');
    assert.notDeepEqual(inlayPixels(flagA), inlayPixels(cobbleA), 'Flagstone path must differ from cobblestone');
    assert.notDeepEqual(inlayPixels(flagA), inlayPixels(flagMossless), 'Moss parameter must alter flagstone pixels');

    // ── 2. Full Streetscape Assembly, Grounding, Manifolds & Spatial ─────
    const sceneA = buildStreetscape(K, { yaw, size, variantIdx });
    const {
      root,
      lamp,
      bench,
      fountain,
      fenceStatic,
      fenceGate,
      bistro,
      cup,
      bollard,
      planter,
      plant,
      awning,
      mailbox,
      signpost,
      curb,
    } = sceneA;

    // Grounding check (min.y === 0) on every freestanding architectural solid
    for (const piece of [
      lamp,
      bench,
      fountain,
      fenceStatic,
      fenceGate,
      bistro,
      bollard,
      planter,
      mailbox,
      signpost,
      curb,
    ]) {
      const bb = bounds(piece);
      close(bb.min.y, 0, 1e-4);
      assert.ok(piece.userData.nx.furniture.solids.length > 0, `${piece.name} must tag furniture solids`);
    }

    // Wall-mounted shop awning check (mounted: true, rear plane z >= 0 in local space)
    assert.equal(awning.userData.nx.prop.mounted, true);
    const localAwning = createShopAwning(K, null, { stripes: 8 });
    const awningBB = bounds(localAwning);
    assert.ok(awningBB.min.z >= -1e-5, `ShopAwning must not protrude behind z = 0 (min.z=${awningBB.min.z})`);
    assert.ok(awningBB.max.z > 0.8, 'ShopAwning must project into +Z');

    // Park bench seat anchors & ergonomic metadata
    assert.equal(bench.userData.anchors.seatAnchors.length, bench.userData.info.seats);
    assert.ok(bench.userData.anchors.seatAnchor?.isObject3D);
    close(bench.userData.nx.furniture.seatY, 0.44);

    // StreetLamp practical metadata + ZERO THREE.Light instances + createMotivatedLight integration
    let lightCount = 0;
    lamp.traverse((o) => {
      if (o.isLight) lightCount++;
    });
    assert.equal(lightCount, 0, 'createStreetLamp must create ZERO THREE.Light instances');
    assert.equal(lamp.userData.practical.kelvin, 2700);
    assert.ok(lamp.userData.practical.lumens > 0);
    assert.ok(Array.isArray(lamp.userData.practical.pos) && lamp.userData.practical.pos.length === 3);
    assert.ok(lamp.userData.anchors.light?.isObject3D && lamp.userData.anchors.target?.isObject3D);

    root.updateMatrixWorld(true);
    const motivated = createMotivatedLight({
      from: lamp.userData.anchors.light,
      to: lamp.userData.anchors.target,
      ...lamp.userData.info.light,
    });
    const lampWorldLight = new THREE.Vector3();
    const lampWorldTarget = new THREE.Vector3();
    lamp.userData.anchors.light.getWorldPosition(lampWorldLight);
    lamp.userData.anchors.target.getWorldPosition(lampWorldTarget);
    close(motivated.spot.pos[0], lampWorldLight.x);
    close(motivated.spot.pos[1], lampWorldLight.y);
    close(motivated.spot.pos[2], lampWorldLight.z);
    close(motivated.spot.target[0], lampWorldTarget.x);
    close(motivated.spot.target[1], lampWorldTarget.y);
    close(motivated.spot.target[2], lampWorldTarget.z);
    close(motivated.point.pos[1], lampWorldLight.y);
    assert.ok(motivated.beam.radius > 0);

    // Verify nxNoBake is set ONLY on dynamic/animated child meshes across all outdoor pieces
    const noBakeNames = [];
    for (const piece of [
      lamp,
      bench,
      fountain,
      fenceStatic,
      fenceGate,
      bistro,
      bollard,
      planter,
      awning,
      mailbox,
      signpost,
      curb,
    ]) {
      piece.traverse((o) => {
        if (o === plant || o === cup) return;
        if (o.parent === plant || o.parent?.parent === plant || o.parent?.parent?.parent === plant) return;
        if (o.isMesh && o.userData.nxNoBake) noBakeNames.push(o.name);
      });
    }
    assert.ok(noBakeNames.length > 0, 'Dynamic animated meshes must carry nxNoBake = true');
    for (const nm of noBakeNames) {
      assert.ok(
        nm.includes('.mantle') ||
          nm.includes('.filament') ||
          nm.includes('.water') ||
          nm.includes('.gate') ||
          nm.includes('.stile') ||
          nm.includes('.latch') ||
          nm.includes('.handle') ||
          nm.includes('.flap'),
        `Unexpected static mesh marked nxNoBake: ${nm}`,
      );
    }

    // Verify fountain water mesh carries both nxNoBake and nxDynamicVertices
    let waterMesh = null;
    fountain.traverse((o) => {
      if (o.isMesh && o.userData.nxDynamicVertices) waterMesh = o;
    });
    assert.ok(waterMesh && waterMesh.userData.nxNoBake === true, 'Fountain water must carry nxNoBake & nxDynamicVertices');

    // Ergonomics: pairChairToDesk on bistro chairs & standalone StudyChair
    close(bistro.userData.info.topY, 0.74);
    close(bistro.userData.info.underApronY, 0.686);
    for (const chair of bistro.userData.anchors.chairs) {
      const clear = pairChairToDesk(chair, bistro);
      assert.ok(clear >= 0.22 - 1e-9, `Bistro chair knee clearance must be >= 0.22 m (got ${clear})`);
    }
    const extraChair = createStudyChair(K, null, { seatY: 0.45 });
    const extraClear = pairChairToDesk(extraChair, bistro);
    assert.ok(extraClear >= 0.22 - 1e-9);

    // Surface placements verified
    assert.equal(cup.userData.nx.prop.restOn, bistro.userData.info.surfaceId);
    close(bounds(cup).min.y, bistro.userData.info.topY, 1e-4);
    assert.equal(plant.userData.nx.prop.restOn, planter.userData.info.surfaceId);
    close(bounds(plant).min.y, planter.userData.info.soilY, 1e-4);

    // Pre-batch validation gates
    const preManifolds = auditManifolds(root);
    assert.ok(preManifolds.ok, `Pre-batch auditManifolds failed: ${JSON.stringify(preManifolds)}`);
    const preTransforms = auditTransforms(root);
    assert.ok(preTransforms.ok, `Pre-batch auditTransforms failed: ${JSON.stringify(preTransforms)}`);
    const preSpatial = auditSceneSpatial(root);
    assert.ok(preSpatial.ok, `Pre-batch auditSceneSpatial failed: ${JSON.stringify(preSpatial.violations)}`);

    // ── 3. Post-`createBatchedStaticGroup` (`BatchedMesh`) Audits ────────
    const beforeBatchBounds = bounds(root);
    const batchStats = createBatchedStaticGroup(root);
    assert.equal(batchStats.mode, 'batched', `Expected BatchedMesh mode, got ${batchStats.mode}`);
    assert.ok(
      batchStats.batchedMeshes < batchStats.sourceMeshes,
      `Expected batchedMeshes (${batchStats.batchedMeshes}) < sourceMeshes (${batchStats.sourceMeshes})`,
    );
    const afterBatchBounds = bounds(root);
    close(afterBatchBounds.min.distanceTo(beforeBatchBounds.min), 0, 1e-3);
    close(afterBatchBounds.max.distanceTo(beforeBatchBounds.max), 0, 1e-3);

    const postBatchManifolds = auditManifolds(root);
    assert.ok(postBatchManifolds.ok, `Post-BatchedMesh auditManifolds failed: ${JSON.stringify(postBatchManifolds)}`);
    const postBatchTransforms = auditTransforms(root);
    assert.ok(postBatchTransforms.ok, `Post-BatchedMesh auditTransforms failed: ${JSON.stringify(postBatchTransforms)}`);
    const postBatchSpatial = auditSceneSpatial(root);
    assert.ok(
      postBatchSpatial.ok,
      `Post-BatchedMesh auditSceneSpatial failed: ${JSON.stringify(postBatchSpatial.violations)}`,
    );

    // ── 4. 3-Order Forward / Reverse / LCG-1729 Shuffled Seek Parity (24 frames) ──
    const frames = Array.from({ length: 24 }, (_, i) => i);
    const seekDirector = (f) => {
      const u = f / (frames.length - 1);
      fountain.userData.api.setTime(f * 0.25);
      fenceGate.userData.api.setOpen(u);
      mailbox.userData.api.setFlap(Math.sin(Math.PI * u));
      lamp.userData.api.setGlow(0.2 + 1.4 * u);
      return computeSceneSignature(root);
    };
    const parity = auditSeekParity(seekDirector, frames, { seed: 1729 });
    assert.ok(parity.ok, `auditSeekParity failed: ${JSON.stringify(parity.mismatches)}`);
    assert.equal(parity.frames, 24);
    assert.equal(parity.distinct, 24, 'All 24 animated frames must yield distinct deterministic signatures');
    assert.ok(auditTransforms(root).ok, 'Transforms must stay invertible/non-singular after seek sweep');
    assert.ok(auditManifolds(root).ok, 'Fountain water & meshes must remain watertight manifolds after seek sweep');

    // Reset animations to rest and verify `bakeStaticGroup` on a fresh twin streetscape
    const sceneB = buildStreetscape(K, { yaw, size, variantIdx });
    const beforeBakeBounds = bounds(sceneB.root);
    const bakeStats = bakeStaticGroup(sceneB.root);
    assert.equal(bakeStats.mode, 'merged');
    assert.ok(
      bakeStats.bakedMeshes < bakeStats.sourceMeshes,
      `Expected bakedMeshes (${bakeStats.bakedMeshes}) < sourceMeshes (${bakeStats.sourceMeshes})`,
    );
    const afterBakeBounds = bounds(sceneB.root);
    close(afterBakeBounds.min.distanceTo(beforeBakeBounds.min), 0, 1e-3);
    close(afterBakeBounds.max.distanceTo(beforeBakeBounds.max), 0, 1e-3);
    assert.ok(auditManifolds(sceneB.root).ok, 'Post-bakeStaticGroup auditManifolds must pass');
    assert.ok(auditTransforms(sceneB.root).ok, 'Post-bakeStaticGroup auditTransforms must pass');
    assert.ok(auditSceneSpatial(sceneB.root).ok, 'Post-bakeStaticGroup auditSceneSpatial must pass');

    // ── 5. DOOR_SWING_BLOCKED Negative Control on Swinging Fence Gate ────
    const gateRoot = new THREE.Group();
    const gatedFence = createIronFenceSection(K, gateRoot, {
      x: 0,
      z: 0,
      yaw,
      length: 2.6,
      gate: true,
      gateWidth: 1.0,
      maxAngleDeg: 95,
    });
    // Place a bollard directly inside the +Z gate swing sector (rotated by yaw)
    const localBlockX = 0.05;
    const localBlockZ = 0.45;
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const blocker = createStreetBollard(K, gateRoot, {
      x: localBlockX * c + localBlockZ * s,
      z: -localBlockX * s + localBlockZ * c,
    });
    const blockedRes = auditSceneSpatial(gateRoot);
    assert.ok(!blockedRes.ok, 'Obstacle inside swinging fence gate sector must fail auditSceneSpatial');
    assert.ok(
      blockedRes.counts.DOOR_SWING_BLOCKED >= 1,
      `Expected DOOR_SWING_BLOCKED violation, got ${JSON.stringify(blockedRes.counts)}`,
    );

    // Move bollard clear of swing sector and confirm gate clears cleanly
    const clearX = 0.05;
    const clearZ = 1.65;
    blocker.position.set(clearX * c + clearZ * s, 0, -clearX * s + clearZ * c);
    const clearRes = auditSceneSpatial(gateRoot);
    assert.ok(clearRes.ok, `Cleared fence gate should pass auditSceneSpatial: ${JSON.stringify(clearRes.violations)}`);
    assert.equal(gatedFence.userData.info.gate, true);

    // ── 6. Defensive Option & Setter Error Guards (Zero Parent Mutation) ─
    const guardParent = new THREE.Group();
    const initialCount = guardParent.children.length;

    const invalidFactories = [
      () => createCobblestonePaving(K, guardParent, { width: 0 }),
      () => createCobblestonePaving(K, guardParent, { pattern: 'herringbone' }),
      () => createCobblestonePaving(K, guardParent, { wetness: 1.5 }),
      () => createCobblestonePaving(K, guardParent, { pixelWidth: Infinity }),
      () => createCobblestonePaving(K, guardParent, { curbWidth: 3.0, width: 4.0 }),
      () => createFlagstonePath(K, guardParent, { depth: -1 }),
      () => createFlagstonePath(K, guardParent, { moss: -0.1 }),
      () => createFlagstonePath(K, guardParent, { pixelHeight: 0 }),
      () => createFlagstonePath(K, guardParent, { color: 'not-a-hex' }),
      () => createStreetLamp(K, guardParent, { variant: 'triple' }),
      () => createStreetLamp(K, guardParent, { style: 'neon' }),
      () => createStreetLamp(K, guardParent, { height: 0.2 }),
      () => createStreetLamp(K, guardParent, { x: NaN }),
      () => createParkBench(K, guardParent, { seats: 4 }),
      () => createParkBench(K, guardParent, { seats: 1 }),
      () => createParkBench(K, guardParent, { width: 0.2 }),
      () => createStoneFountain(K, guardParent, { shape: 'triangle' }),
      () => createStoneFountain(K, guardParent, { radius: 0.1 }),
      () => createIronFenceSection(K, guardParent, { gate: 'yes' }),
      () => createIronFenceSection(K, guardParent, { gate: true, length: 1.0, gateWidth: 0.95 }),
      () => createIronFenceSection(K, guardParent, { open: 2, gate: true }),
      () => createSidewalkBistroSet(K, guardParent, { chairs: 5 }),
      () => createSidewalkBistroSet(K, guardParent, { chairs: -1 }),
      () => createSidewalkBistroSet(K, guardParent, { topY: 0.68, seatY: 0.50 }),
      () => createStreetBollard(K, guardParent, { style: 'wood' }),
      () => createStreetBollard(K, guardParent, { height: NaN }),
      () => createStonePlanterBox(K, guardParent, { wallThickness: 0.4, width: 0.6 }),
      () => createShopAwning(K, guardParent, { stripes: 1 }),
      () => createShopAwning(K, guardParent, { colors: 'red' }),
      () => createVintageMailbox(K, guardParent, { flap: 1.5 }),
      () => createStreetSignpost(K, guardParent, { blades: 0 }),
      () => createStreetSignpost(K, guardParent, { blades: 5 }),
      () => createStreetSignpost(K, guardParent, { blades: 2, bladeAngles: [0] }),
      () => createCurbSection(K, guardParent, { blocks: 0 }),
      () => createCurbSection(K, guardParent, { chamfer: 0.2, curbHeight: 0.12 }),
      () => createStreetLamp(K, guardParent, 'bad-opts'),
    ];

    for (const attempt of invalidFactories) {
      assert.throws(attempt, (err) => err instanceof RangeError || err instanceof TypeError);
    }
    assert.equal(
      guardParent.children.length,
      initialCount,
      'Parent must suffer ZERO child mutation when any factory rejects invalid options',
    );

    // Setter guards for finite validation & boundary clamping
    assert.throws(() => fountain.userData.api.setTime(NaN), RangeError);
    assert.throws(() => fountain.userData.api.setTime('0'), TypeError);
    assert.throws(() => fenceGate.userData.api.setOpen(Infinity), RangeError);
    assert.throws(() => fenceGate.userData.api.setOpen(null), TypeError);
    assert.throws(() => mailbox.userData.api.setFlap(NaN), RangeError);
    assert.throws(() => mailbox.userData.api.setFlap(undefined), TypeError);
    assert.throws(() => lamp.userData.api.setGlow(NaN), RangeError);
    assert.throws(() => lamp.userData.api.setGlow('bright'), TypeError);

    // Clamping + zero-glow non-singular matrix check
    fenceGate.userData.api.setOpen(-0.5);
    close(fenceGate.userData.anchors.gate.rotation.y, 0);
    fenceGate.userData.api.setOpen(1.5);
    close(fenceGate.userData.anchors.gate.rotation.y, -fenceGate.userData.info.maxAngle);
    mailbox.userData.api.setFlap(-0.5);
    close(mailbox.userData.anchors.flap.rotation.x, 0);
    mailbox.userData.api.setFlap(1.5);
    close(mailbox.userData.anchors.flap.rotation.x, -1.08);
    lamp.userData.api.setGlow(0);
    assert.ok(auditTransforms(root).ok, 'Zero glow & clamped poses must remain non-singular');

    // Edge variants: bistro with 0 & 1 chair, double-globe streetlamp
    const edgeRoot = new THREE.Group();
    const bistro0 = createSidewalkBistroSet(K, edgeRoot, { x: -2.0, chairs: 0 });
    const bistro1 = createSidewalkBistroSet(K, edgeRoot, { x: 0.0, chairs: 1 });
    const lampDG = createStreetLamp(K, edgeRoot, { x: 2.2, variant: 'double', style: 'globe', glow: 0 });
    assert.equal(bistro0.userData.anchors.chairs.length, 0);
    assert.equal(bistro1.userData.anchors.chairs.length, 1);
    assert.ok(lampDG.userData.anchors.lightLeft && lampDG.userData.anchors.lightRight);
    assert.ok(auditManifolds(edgeRoot).ok);
    assert.ok(auditTransforms(edgeRoot).ok);
    assert.ok(auditSceneSpatial(edgeRoot).ok);
  }

  console.log('Outdoor scenery catalog tests passed (13 factories x 3-condition sweep, BatchedMesh + bakeStaticGroup, 24-frame 3-order seek parity, spatial & error guards).');
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await runOutdoorTests();
}
