#!/usr/bin/env node
/**
 * NEngine Solve Cache, Interactive Pipeline & Tier-2 Live Reload Test Suite
 *
 * Verifies:
 *   1. Deterministic content-addressed solve cache (`src/runtime/solve_cache.js`):
 *      key structure, LRU eviction, enable/disable, JSON export/import, and version guards.
 *   2. Planted-fault invalidation (`proveAudit`): changing ANY single figure dimension
 *      (height, build, hands), garment dimension (hem, flare, spare, cloth, buttons, lapels,
 *      apron, footwear recut), active seat, or input pose invalidates the key with zero stale fits.
 *   3. Bit-exact identical scene digests across cold cache, warm cache, disabled cache, and
 *      JSON-rehydrated cache on `talking_scene` and `backgammon_scene`, plus `comfortSpin` & `tryPoses`.
 *   4. `render_pipeline.js`: `setSize(width, height)` live resize without recreating the pipeline
 *      and `render(frame, { viewCamera })` free-orbit rendering while defaults stay bit-identical.
 *   5. `showcase/backgammon_scene.js`: `createStage` / `createMotion` split matches `createScene`
 *      bit-for-bit and completes Tier-2 hot motion swap within 150 ms.
 */

import assert from 'node:assert/strict';
import * as T from 'three';
import { core, characters as C, library as L } from '../src/index.js';
import { tryPoses } from '../src/characters/prop_choreography.js';
import {
  SOLVE_CACHE_VERSION,
  createSolveCache,
  getGlobalSolveCache,
  setGlobalSolveCache,
  clearSolveCache,
  setSolveCacheEnabled,
  exportSolveCacheJSON,
  importSolveCacheJSON,
  computeFigureSignature,
  computeGarmentSignature,
  hashSolveInput,
  formatSolveCacheKey,
} from '../src/runtime/solve_cache.js';
import { createRenderPipeline, createWordDigest } from '../src/core/render_pipeline.js';
import { proveAudit, withChecked } from '../src/validation/proof.js';
import { createScene as createTalkingScene } from '../showcase/talking_scene.js';
import {
  createStage as createBackgammonStage,
  createMotion as createBackgammonMotion,
  createScene as createBackgammonScene,
  BACKGAMMON_DEMO,
} from '../showcase/backgammon_scene.js';

let passed = 0;
function test(name, fn) {
  const note = fn();
  passed++;
  console.log(`  [PASS] ${name}${note ? `: ${note}` : ''}`);
}

const K = core.createAtelier(core.createTheme('night_study'));

function digestDirector(director, frames = [0, 30, 90, 150]) {
  const h = createWordDigest();
  const total = director.totalFrames;
  for (const raw of frames) {
    const f = Math.min(total - 1, raw);
    director.evaluate(f);
    director.scene.traverse((o) => {
      if (o.isMesh && o.geometry?.attributes?.position) {
        h.mixArray(o.geometry.attributes.position.array);
        h.mixArray(o.matrixWorld.elements);
      }
    });
  }
  return h.hex();
}

function makeDressedFigure(spec = {}, customTop = null, customApron = null) {
  const stage = new T.Group();
  const fig = C.createFigure(K, stage, {
    name: spec.name ?? 'Fig',
    height: spec.height ?? 1.72,
    build: spec.build ?? 1.0,
    coat: spec.coat ?? 'jacket',
    apron: customTop ? false : (spec.apron ?? false),
    upperBody: spec.upperBody ?? 'articulated',
    hands: spec.hands ?? 'articulated',
    armPosture: spec.armPosture ?? 'relaxed',
    garments: customTop ? 'panels' : (spec.garments ?? 'continuous'),
  });
  if (customTop) {
    const mat = K.mat('#6E5B6B', 0.9, 0);
    if (customTop.materialCloth) mat.userData.cloth = customTop.materialCloth;
    C.dressFigure(K, fig, {
      top: { material: mat, ...customTop },
      apron: customApron ? { material: K.mat('#D8CFC0', 0.9, 0), ...customApron } : null,
    });
  }
  if (spec.footwear) C.wearFootwear(K, fig, { kind: spec.footwear });
  return { stage, fig };
}

console.log('\n1. Solve cache core API, LRU, JSON round-trip & version guard');
test('createSolveCache key structure, LRU eviction, enable/disable, JSON import/export', () => {
  const c = createSolveCache({ maxEntries: 2 });
  const k1 = { solver: 'seatedLap', figureSig: 'f1', garmentSig: 'g1', inputHash: hashSolveInput([1, 0]) };
  const k2 = { solver: 'seatedLap', figureSig: 'f1', garmentSig: 'g1', inputHash: hashSolveInput([1, -0]) };
  // -0 must fold to +0
  assert.equal(formatSolveCacheKey(k1), formatSolveCacheKey(k2));

  assert.equal(c.get(k1), undefined);
  assert.equal(c.stats().misses, 1);
  c.set(k1, { v: 1 });
  assert.deepEqual(c.get(k2), { v: 1 });
  assert.equal(c.stats().hits, 1);

  const k3 = { solver: 'seatedLap', figureSig: 'f2', garmentSig: 'g1', inputHash: 'h3' };
  const k4 = { solver: 'seatedLap', figureSig: 'f3', garmentSig: 'g1', inputHash: 'h4' };
  c.set(k3, { v: 3 });
  // Touch k1 so k3 becomes LRU
  assert.deepEqual(c.get(k1), { v: 1 });
  c.set(k4, { v: 4 });
  assert.equal(c.has(k3), false, 'LRU entry evicted');
  assert.equal(c.has(k1), true);
  assert.equal(c.has(k4), true);

  const json = exportSolveCacheJSON(c);
  const c2 = createSolveCache({ maxEntries: 16 });
  const imp = importSolveCacheJSON(json, c2);
  assert.equal(imp.imported, 2);
  assert.deepEqual(c2.get(k1), { v: 1 });
  assert.deepEqual(c2.get(k4), { v: 4 });

  // Stale engine version must be rejected cleanly
  const stale = JSON.stringify({ version: 'nengine-solve-v0-stale', entries: c2.toJSON().entries });
  const c3 = createSolveCache();
  const staleRes = importSolveCacheJSON(stale, c3);
  assert.equal(staleRes.imported, 0);
  assert.equal(staleRes.skipped, 2);
  assert.equal(c3.stats().size, 0);

  // Disabled cache never returns hits or stores entries
  c2.setEnabled(false);
  assert.equal(c2.get(k1), undefined);
  assert.equal(c2.has(k1), false);
  assert.equal(c2.set(k3, { v: 3 }), false);
  c2.setEnabled(true);
  assert.deepEqual(c2.get(k1), { v: 1 });

  // Global swap guard
  const orig = getGlobalSolveCache();
  try {
    setGlobalSolveCache(c2);
    assert.equal(getGlobalSolveCache(), c2);
    assert.throws(() => setGlobalSolveCache({}), TypeError);
  } finally {
    setGlobalSolveCache(orig);
  }
  assert.throws(() => formatSolveCacheKey({ solver: '' }), TypeError);
  return `version=${SOLVE_CACHE_VERSION}`;
});

console.log('\n2. Planted-fault key invalidation (zero stale fits)');
test('every figure, garment, seat, and pose change invalidates the solve key', () => {
  const baseTop = { hem: -0.40, flare: 0.03, spare: 0.12, cloth: 'wool', buttons: K.mat('#222', 0.8, 0), lapels: K.mat('#333', 0.8, 0) };
  const base = makeDressedFigure({ height: 1.72, build: 1.00 }, baseTop);

  // Two independently built identical figures (even with different names) MUST share the exact same key!
  const twin = makeDressedFigure({ name: 'TwinOtherName', height: 1.72, build: 1.00 }, baseTop);
  const keyOf = (fig, pose = null, { seatRefHip = null } = {}) => formatSolveCacheKey({
    solver: 'seatedLap',
    figureSig: computeFigureSignature(fig, { seatRefHip }),
    garmentSig: computeGarmentSignature(fig),
    inputHash: hashSolveInput(pose ?? { seatHeight: 0.45, footForward: 0.36 }),
  });
  assert.equal(keyOf(base.fig), keyOf(twin.fig), 'identical figures with different names share cache key');

  const variants = [
    ['height +1 cm', makeDressedFigure({ height: 1.73, build: 1.00 }, baseTop).fig, null],
    ['build +0.04', makeDressedFigure({ height: 1.72, build: 1.04 }, baseTop).fig, null],
    ['mitt vs articulated hands', makeDressedFigure({ height: 1.72, build: 1.00, hands: 'mitt' }, baseTop).fig, null],
    ['garment hem -0.42', makeDressedFigure({ height: 1.72, build: 1.00 }, { ...baseTop, hem: -0.42 }).fig, null],
    ['garment flare +0.03', makeDressedFigure({ height: 1.72, build: 1.00 }, { ...baseTop, flare: 0.06 }).fig, null],
    ['garment spare +0.06', makeDressedFigure({ height: 1.72, build: 1.00 }, { ...baseTop, spare: 0.18 }).fig, null],
    ['garment cloth cotton', makeDressedFigure({ height: 1.72, build: 1.00 }, { ...baseTop, cloth: 'cotton' }).fig, null],
    ['garment buttons off', makeDressedFigure({ height: 1.72, build: 1.00 }, { ...baseTop, buttons: null }).fig, null],
    ['garment lapels off', makeDressedFigure({ height: 1.72, build: 1.00 }, { ...baseTop, lapels: null }).fig, null],
    ['bib apron added', makeDressedFigure({ height: 1.72, build: 1.00 }, baseTop, { hem: -0.36, bib: 0.37 }).fig, null],
    ['waist apron vs bib', makeDressedFigure({ height: 1.72, build: 1.00 }, baseTop, { hem: -0.36, bib: null }).fig, null],
    ['apron hem -0.42', makeDressedFigure({ height: 1.72, build: 1.00 }, baseTop, { hem: -0.42, bib: 0.37 }).fig, null],
    ['footwear workBoot recut', makeDressedFigure({ height: 1.72, build: 1.00, footwear: 'workBoot' }, baseTop).fig, null],
    ['panels vs continuous', makeDressedFigure({ height: 1.72, build: 1.00, garments: 'panels' }).fig, null],
    ['input seatHeight +5 mm', base.fig, { seatHeight: 0.455, footForward: 0.36 }],
    ['input footForward +1 cm', base.fig, { seatHeight: 0.45, footForward: 0.37 }],
  ];

  // Active seat change at canonical hip position must also invalidate
  const withSeatA = makeDressedFigure({ height: 1.72, build: 1.00 }, baseTop);
  const withSeatB = makeDressedFigure({ height: 1.72, build: 1.00 }, baseTop);
  const nodeA = new T.Group(), nodeB = new T.Group();
  withSeatA.stage.add(nodeA); withSeatB.stage.add(nodeB);
  withSeatA.fig.seats = new Map([[nodeA, { from: new T.Matrix4(), y: 0.45, halfW: 0.3, rear: -0.25, front: 0.25 }]]);
  withSeatB.fig.seats = new Map([[nodeB, { from: new T.Matrix4(), y: 0.48, halfW: 0.3, rear: -0.25, front: 0.25 }]]);
  const hipRef = [0, 0.54, 0];
  assert.notEqual(
    keyOf(withSeatA.fig, null, { seatRefHip: hipRef }),
    keyOf(withSeatB.fig, null, { seatRefHip: hipRef }),
    'changing seat height under canonical hip must invalidate key',
  );

  function auditKeys(makeKey) {
    const baseKey = makeKey(base.fig, null);
    const seen = new Set([baseKey]);
    const violations = [];
    for (const [label, fig, pose] of variants) {
      const k = makeKey(fig, pose);
      if (k === baseKey || seen.has(k)) {
        violations.push({ code: 'STALE_SOLVE_KEY', id: label, message: `variant "${label}" collided with another key` });
      }
      seen.add(k);
    }
    return withChecked({ ok: violations.length === 0, violations }, { variants: variants.length });
  }

  const proof = proveAudit(
    () => auditKeys((fig, pose) => keyOf(fig, pose)),
    [
      {
        name: 'omit-garment-sig',
        code: 'STALE_SOLVE_KEY',
        run: () => auditKeys((fig, pose) => formatSolveCacheKey({
          solver: 'seatedLap',
          figureSig: computeFigureSignature(fig),
          garmentSig: 'const',
          inputHash: hashSolveInput(pose ?? { seatHeight: 0.45, footForward: 0.36 }),
        })),
      },
      {
        name: 'omit-figure-sig',
        code: 'STALE_SOLVE_KEY',
        run: () => auditKeys((fig, pose) => formatSolveCacheKey({
          solver: 'seatedLap',
          figureSig: 'const',
          garmentSig: computeGarmentSignature(fig),
          inputHash: hashSolveInput(pose ?? { seatHeight: 0.45, footForward: 0.36 }),
        })),
      },
    ],
    { name: 'auditSolveCacheKeys' },
  );
  assert.ok(proof.ok, JSON.stringify(proof.violations));
  return `${variants.length} distinct variants + seat check + 2 planted faults caught`;
});

console.log('\n3. Bit-exact scene digests: cold vs warm vs disabled vs JSON-imported');
test('talking_scene & backgammon_scene produce identical digests across all cache modes', () => {
  const theme = core.resolveTheme('night_study');
  const opts = { theme, width: 1280, height: 720, fps: 60 };

  for (const [label, factory] of [['talking', createTalkingScene], ['backgammon', createBackgammonScene]]) {
    setSolveCacheEnabled(true);
    clearSolveCache();
    const sCold = factory(opts);
    const dCold = digestDirector(sCold.director);
    const afterCold = getGlobalSolveCache().stats();
    assert.ok(afterCold.size > 0, `${label}: cold build populated solve cache`);

    const sWarm = factory(opts);
    const dWarm = digestDirector(sWarm.director);
    const afterWarm = getGlobalSolveCache().stats();
    assert.ok(afterWarm.hits > afterCold.hits, `${label}: warm build hit solve cache (hits ${afterCold.hits} -> ${afterWarm.hits})`);
    assert.equal(dWarm, dCold, `${label}: warm digest must equal cold digest`);

    // JSON persistence round-trip
    const saved = exportSolveCacheJSON();
    clearSolveCache();
    const imp = importSolveCacheJSON(saved);
    assert.equal(imp.imported, afterWarm.size);
    const sJson = factory(opts);
    const dJson = digestDirector(sJson.director);
    assert.ok(getGlobalSolveCache().stats().hits > 0, `${label}: JSON-imported cache produced hits`);
    assert.equal(dJson, dCold, `${label}: JSON-imported digest must equal cold digest`);

    // Disabled cache
    setSolveCacheEnabled(false);
    const sOff = factory(opts);
    const dOff = digestDirector(sOff.director);
    setSolveCacheEnabled(true);
    assert.equal(dOff, dCold, `${label}: disabled-cache digest must equal cold digest`);
  }
  return 'cold === warm === json === disabled (talking & backgammon)';
});

console.log('\n4. comfortSpin & tryPoses solve cache + closure safety');
test('comfortSpin caches pure calls, invalidates on changes, and never caches opaque solved closures', () => {
  setSolveCacheEnabled(true);
  clearSolveCache();
  const { fig } = makeDressedFigure({ height: 1.72, coat: 'jacket' });
  const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  const sp = C.rootSpace(base, 0);
  const pt = sp.point(0.18, 1.05, 0.34);
  const spins = [-0.6, 0, 0.6];
  const make = (spin) => {
    const q = C.handQuat(sp.dir(0, -0.2, 1), sp.dir(Math.sin(spin), -Math.cos(spin), 0));
    return [{ ref: 'stage', pos: [pt.x, pt.y, pt.z], quat: [q.x, q.y, q.z, q.w], hold: 1, swivel: -0.3, carry: 0, roll: 0, floor: null }];
  };

  const r1 = C.comfortSpin(fig, base, 0, make, { spins, body: true });
  const st1 = getGlobalSolveCache().stats();
  const r2 = C.comfortSpin(fig, base, 0, make, { spins, body: true });
  const st2 = getGlobalSolveCache().stats();
  assert.ok(st2.hits > st1.hits, 'second pure comfortSpin hit solve cache');
  assert.deepEqual(r2, r1, 'cached comfortSpin matches bit-for-bit');

  // Changing target point invalidates
  const ptMoved = sp.point(0.24, 1.12, 0.38);
  const makeMoved = (spin) => {
    const q = C.handQuat(sp.dir(0, -0.2, 1), sp.dir(Math.sin(spin), -Math.cos(spin), 0));
    return [{ ref: 'stage', pos: [ptMoved.x, ptMoved.y, ptMoved.z], quat: [q.x, q.y, q.z, q.w], hold: 1, swivel: -0.3, carry: 0, roll: 0, floor: null }];
  };
  const rMoved = C.comfortSpin(fig, base, 0, makeMoved, { spins, body: true });
  assert.notEqual(rMoved.cost, r1.cost, 'moved target recomputes');

  // Opaque `solved` closure capturing mutable external bias MUST NOT return stale result
  let bias = 0;
  const rBias0 = C.comfortSpin(fig, base, 0, make, { spins, solved: () => bias });
  bias = 50;
  const rBias50 = C.comfortSpin(fig, base, 0, make, { spins, solved: () => bias });
  assert.ok(Math.abs((rBias50.cost - rBias0.cost) - 50) < 1e-9, 'opaque solved closure never serves stale fit');

  // Optional keyed tryPoses caching
  let calls = 0;
  const v1 = tryPoses(fig, () => ({ val: ++calls }), { solver: 'unitTryPoses', input: { tag: 'a' } });
  const v2 = tryPoses(fig, () => ({ val: ++calls }), { solver: 'unitTryPoses', input: { tag: 'a' } });
  const v3 = tryPoses(fig, () => ({ val: ++calls }), { solver: 'unitTryPoses', input: { tag: 'b' } });
  assert.deepEqual(v1, { val: 1 });
  assert.deepEqual(v2, { val: 1 });
  assert.deepEqual(v3, { val: 2 });
  return `hits=${st2.hits - st1.hits}, closure safe, keyed tryPoses ok`;
});

console.log('\n5. render_pipeline.js: setSize(width, height) & optional viewCamera');
test('setSize resizes renderer/targets in place and viewCamera renders without altering film camera', () => {
  const root = new T.Group();
  const box = new T.Mesh(new T.BoxGeometry(0.4, 0.4, 0.4), new T.MeshStandardMaterial());
  box.castShadow = true;
  root.add(box);
  const camSpec = { target: [0, 0.2, 0], azimuth: 30, elevation: 25, halfHeight: 1.0, distance: 8, near: 0.5, far: 25 };
  const director = core.createDirector({
    theme: 'night_study',
    width: 640,
    height: 360,
    fps: 60,
    worlds: [{ name: 'w', root, lighting: () => core.composeLighting('nightStudyWarmHearth'), update: () => {} }],
    segments: [{ world: 'w', start: 0, end: 10, shots: [{ type: 'hold', start: 0, end: 10, from: camSpec, to: camSpec }] }],
  });

  const renderedCameras = [];
  const sizes = [];
  const mockRenderer = {
    domElement: { width: 640, height: 360 },
    capabilities: { isWebGL2: true, maxSamples: 4 },
    shadowMap: { enabled: false, type: 0, autoUpdate: false, needsUpdate: false },
    info: { autoReset: false, render: { calls: 0, triangles: 0 }, programs: [], reset() { this.render.calls = 0; } },
    clippingPlanes: [],
    autoClear: true,
    setPixelRatio() {},
    setSize(w, h) { sizes.push([w, h]); this.domElement.width = w; this.domElement.height = h; },
    setOpaqueSort() {},
    setRenderTarget() {},
    setClearColor() {},
    clear() {},
    render(sc, cam) { if (sc === director.scene) renderedCameras.push(cam); this.info.render.calls++; },
    dispose() {},
  };

  const pipe = createRenderPipeline({ director, width: 640, height: 360, samples: 4, renderer: mockRenderer });
  assert.equal(pipe.info().width, 640);
  assert.equal(pipe.info().height, 360);

  // Default renderFrame uses director.camera
  pipe.renderFrame(0);
  assert.equal(renderedCameras.length, 4);
  assert.ok(renderedCameras.every((c) => c === director.camera), 'default renderFrame uses director.camera');
  const filmPosBefore = director.camera.position.clone();
  const filmProjBefore = Float64Array.from(director.camera.projectionMatrix.elements);

  // Resize in place without recreating pipeline
  const oldDepthTex = pipe.targets.rt.depthTexture;
  const resized = pipe.setSize(1280, 720);
  assert.deepEqual(resized, { width: 1280, height: 720 });
  assert.equal(pipe.info().width, 1280);
  assert.equal(pipe.info().height, 720);
  assert.equal(pipe.targets.rt.width, 1280);
  assert.equal(pipe.targets.rt.height, 720);
  assert.equal(pipe.targets.rt.depthTexture.image.width, 1280);
  assert.equal(pipe.targets.rt.depthTexture.image.height, 720);
  assert.notEqual(pipe.targets.rt.depthTexture, oldDepthTex, 'depthTexture cleanly reallocated');
  assert.equal(pipe.targets.sum.width, 1280);
  assert.equal(pipe.targets.sum.height, 720);
  assert.deepEqual(sizes.at(-1), [1280, 720]);
  assert.throws(() => pipe.setSize(0, 720), RangeError);
  assert.throws(() => pipe.setSize(1280, -1), RangeError);

  // Free-orbit viewCamera (orthographic and perspective) renders through same pipeline
  renderedCameras.length = 0;
  const orbitCam = new T.PerspectiveCamera(45, 1280 / 720, 0.2, 40);
  orbitCam.position.set(3, 2, 4);
  orbitCam.lookAt(0, 0.2, 0);
  pipe.render(0, { viewCamera: orbitCam });
  assert.equal(renderedCameras.length, 4);
  assert.ok(renderedCameras.every((c) => c === orbitCam), 'render(t, { viewCamera }) uses viewCamera');
  assert.equal(orbitCam.view?.enabled, false, 'viewCamera jitter offset cleared after passes');
  assert.deepEqual(director.camera.position.toArray(), filmPosBefore.toArray(), 'film camera position untouched');
  assert.deepEqual(Float64Array.from(director.camera.projectionMatrix.elements), filmProjBefore, 'film camera projection untouched');

  pipe.dispose();
  return '640x360 -> 1280x720 + viewCamera ok';
});

console.log('\n6. Tier-2 hot motion reload on showcase/backgammon_scene.js');
test('createStage + createMotion matches createScene bit-for-bit and hot-swaps <= 150 ms', () => {
  setSolveCacheEnabled(true);
  const full = createBackgammonScene({ width: 1280, height: 720, seed: 3, turns: 3 });
  const dFull = digestDirector(full.director, [0, 120, 360]);

  const stage = createBackgammonStage({ garments: 'continuous' });
  const m1 = createBackgammonMotion(stage, { width: 1280, height: 720, seed: 3, turns: 3 });
  const dSplit = digestDirector(m1.director, [0, 120, 360]);
  assert.equal(dSplit, dFull, 'createMotion(createStage()) must be bit-identical to createScene()');

  // Tier-2 hot swap: edited camera/loopPeriod keeping built stage objects
  const altView = { ...BACKGAMMON_DEMO.view, azimuth: -48, elevation: 38 };
  const t0 = performance.now();
  const m2 = createBackgammonMotion(stage, { width: 1280, height: 720, seed: 3, turns: 3, loopPeriod: 8, view: altView });
  m2.director.evaluate(120);
  const swapMs = performance.now() - t0;

  assert.equal(m2.root, stage.root, 'Tier-2 keeps built stage root');
  assert.equal(m2.players, stage.players, 'Tier-2 keeps built figures');
  assert.equal(m2.set, stage.set, 'Tier-2 keeps built backgammon set');
  assert.ok(swapMs <= 150, `Tier-2 motion swap took ${swapMs.toFixed(1)} ms (limit <= 150 ms)`);

  // Verify hot-swapped motion agrees bit-for-bit with a fresh full createScene with same edited motion
  const dSwap = digestDirector(m2.director, [0, 120, 360]);
  const freshAlt = createBackgammonScene({ width: 1280, height: 720, seed: 3, turns: 3, loopPeriod: 8, view: altView });
  const dFreshAlt = digestDirector(freshAlt.director, [0, 120, 360]);
  assert.equal(dSwap, dFreshAlt, 'Tier-2 hot-swapped scene matches fresh build bit-for-bit');
  return `Tier-2 motion swap + frame evaluate = ${swapMs.toFixed(1)} ms (<= 150 ms)`;
});

console.log(`\n[nengine:solve_cache] PASS (${passed} checks)\n`);
