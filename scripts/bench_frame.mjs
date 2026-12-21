#!/usr/bin/env node
/**
 * NEngine Routing & Frame-Performance Benchmark
 *
 * Measures:
 *   1. Material interning hit rate & draw-call bucket reduction across repeated assets
 *   2. Zero-GC `blendPoseInto` vs allocating `blendPose` throughput
 *   3. Boundary-memoized `chainMotionPhases` blend-window call reduction & latency
 *   4. O(1) `resolveCatalog` routing latency across all exported catalogs
 *
 * Run: node NEngine/scripts/bench_frame.mjs
 */

import NEngine, {
  core,
  characters,
  library,
  resolveCatalog,
  listCatalogRoutes,
} from '../src/index.js';

const now = () => performance.now();

function benchMaterials() {
  const K = core.createAtelier('night_study');
  const root = new core.THREE.Group();
  const figs = [];
  for (let i = 0; i < 6; i++) {
    figs.push(characters.createFigure(K, root, { name: `Fig_${i}`, x: i * 1.1, z: 0 }));
  }
  const shelf = library.createBottleShelf(K, root, { name: 'BarShelf', x: 0, z: -2.0 });
  const baked = core.bakeStaticGroup(root);
  const stats = K.materialInterner.stats();
  let uniqueMats = new Set();
  root.traverse((o) => {
    if (o.isMesh && o.material) uniqueMats.add(o.material.uuid);
  });
  return {
    figures: figs.length,
    shelfCols: shelf.userData.info.columns,
    internHits: stats.hits,
    internMisses: stats.misses,
    hitRatePct: Number((stats.hitRate * 100).toFixed(1)),
    uniqueSceneMaterials: uniqueMats.size,
    bakedMeshes: baked.bakedMeshes,
    sourceMeshes: baked.sourceMeshes,
  };
}

function benchPoseBlending() {
  const K = core.createAtelier('night_study');
  const root = new core.THREE.Group();
  const fig = characters.createFigure(K, root, { name: 'BenchFig' });
  const a = fig.restPose({ x: 0, z: 0, yaw: 0.1 });
  const b = fig.restPose({ x: 0.8, z: 0.4, yaw: 1.2 });
  b.hands[0].quat = [0, 0.3826834, 0, 0.9238795];
  a.hands[0].quat = [0, 0, 0, 1];
  const out = characters.clonePose(a);

  const ITERS = 20000;
  // Warmup
  for (let i = 0; i < 1000; i++) {
    characters.blendPose(a, b, 0.5);
    characters.blendPoseInto(out, a, b, 0.5);
  }

  const t0 = now();
  for (let i = 0; i < ITERS; i++) characters.blendPose(a, b, (i & 63) / 63);
  const allocMs = now() - t0;

  const t1 = now();
  for (let i = 0; i < ITERS; i++) characters.blendPoseInto(out, a, b, (i & 63) / 63);
  const zeroGcMs = now() - t1;

  return {
    iters: ITERS,
    blendPoseMs: Number(allocMs.toFixed(2)),
    blendPoseIntoMs: Number(zeroGcMs.toFixed(2)),
    speedup: Number((allocMs / Math.max(0.01, zeroGcMs)).toFixed(2)),
  };
}

function benchChainMemoization() {
  const K = core.createAtelier('night_study');
  const root = new core.THREE.Group();
  const fig = characters.createFigure(K, root, { name: 'ChainFig' });
  const p0 = fig.restPose({ x: 0, z: 0, yaw: 0 });
  const p1 = fig.restPose({ x: 0.5, z: 0.2, yaw: 0.8 });

  let evalCalls = 0;
  const phaseA = {
    start: 0,
    end: 60,
    pose: (f) => {
      evalCalls++;
      return characters.poseIdle(fig, p0, 'attentive', f / 60);
    },
  };
  const phaseB = {
    start: 60,
    end: 120,
    pose: (f) => {
      evalCalls++;
      return characters.poseIdle(fig, p1, 'pensive', f / 60);
    },
  };

  const chained = characters.chainMotionPhases([phaseA, phaseB], { blend: 24, mode: 'inertialize', memoizeSeams: true });
  const t0 = now();
  for (let f = 60; f < 84; f++) chained(f);
  const blendWindowMs = now() - t0;

  return {
    blendFrames: 24,
    phasePoseEvaluations: evalCalls,
    unmemoizedBaseline: 24 * 5,
    reductionFactor: Number(((24 * 5) / evalCalls).toFixed(2)),
    cacheStats: chained.cacheStats,
    blendWindowMs: Number(blendWindowMs.toFixed(2)),
  };
}

function benchRouting() {
  const routes = listCatalogRoutes();
  const t0 = now();
  const ITERS = 10000;
  for (let i = 0; i < ITERS; i++) {
    resolveCatalog(routes[i % routes.length]);
  }
  const ms = now() - t0;
  return {
    totalRoutes: routes.length,
    lookups: ITERS,
    totalMs: Number(ms.toFixed(2)),
    nsPerLookup: Number(((ms * 1e6) / ITERS).toFixed(1)),
  };
}

const summary = {
  namespaces: Object.keys(NEngine),
  materials: benchMaterials(),
  poseBlending: benchPoseBlending(),
  chainMemoization: benchChainMemoization(),
  routing: benchRouting(),
};

console.log('=== NEngine Routing & Performance Benchmark ===');
console.log(JSON.stringify(summary, null, 2));
