#!/usr/bin/env node
/**
 * NEngine Catalog Routing, Asset Interning & Optimization Test Suite
 *
 * Verifies:
 *   1. Deterministic O(1) catalog routing (`resolveCatalog`, `listCatalogRoutes`) with
 *      Levenshtein typo suggestions & path-traversal rejection
 *   2. Curated lazy ESM subpath loader (`loadCatalogs`) with promise deduplication
 *      and disallowed-path rejection
 *   3. `K.mat` canonical material interning: deduplicates identical static PBR materials,
 *      honors `opts.unique` & `opts.shared`, auto-protects animated transparent/emissive
 *      materials, and preserves bit-exact 3-order FNV-1a seek parity on showcase scenes
 *   4. Procedural `createGeometryInterner` & `createBoundaryMemoizer` determinism & eviction
 *   5. Zero-GC `blendPoseInto` exact bit parity vs `blendPose` & buffer reuse
 *   6. Boundary-memoized `chainMotionPhases`: >= 3x boundary call reduction inside blend
 *      windows and bit-identical 3-order Forward / Reverse / LCG-1729 Shuffled seek parity
 *   7. Package exports & `sideEffects: false` integrity check
 *
 * Run: node NEngine/tests/test_routing_opt.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import NEngine, {
  core,
  audio,
  characters,
  library,
  runtime,
  validation,
  resolveCatalog,
  listCatalogRoutes,
  loadCatalogs,
  createMaterialInterner,
  createGeometryInterner,
  createBoundaryMemoizer,
} from '../src/index.js';
import { createScene as createShowcaseScene } from '../showcase/showcase_scene.js';

export async function runRoutingOptTests() {
  let passed = 0;
  let failed = 0;
  const errors = [];

  const check = (cond, label, detail = '') => {
    if (cond) {
      passed++;
    } else {
      failed++;
      errors.push(`FAIL: ${label}${detail ? ` [${detail}]` : ''}`);
      console.error(`  [FAIL] ${label}${detail ? ` (${detail})` : ''}`);
    }
  };

  const assertThrows = (fn, ErrType, label) => {
    let ok = false;
    let detail = 'did not throw';
    try {
      fn();
    } catch (err) {
      ok = err instanceof ErrType;
      detail = `${err.constructor.name}: ${err.message}`;
    }
    check(ok, label, detail);
  };

  console.log('\n=== NEngine Routing, Interning & Frame-Optimization Suite ===');

  // ── 1. Deterministic Catalog Routing ────────────────────────────────────
  const allRoutes = listCatalogRoutes();
  check(allRoutes.length >= 60, 'listCatalogRoutes discovers all registered catalog entries', `count=${allRoutes.length}`);
  const sortedCopy = allRoutes.slice().sort();
  check(
    allRoutes.every((r, i) => r === sortedCopy[i]),
    'listCatalogRoutes returns deterministic lexicographically sorted routes',
  );
  const libRoutes = listCatalogRoutes('library');
  check(
    libRoutes.length > 0 && libRoutes.every((r) => r.startsWith('library/')),
    'listCatalogRoutes("library") filters strictly to library domain',
  );

  check(
    resolveCatalog('library/architecture/createStudyShell') === library.createStudyShell,
    'resolveCatalog resolves canonical library/architecture/createStudyShell',
  );
  check(
    resolveCatalog('furniture/createExecutiveDesk') === library.createExecutiveDesk,
    'resolveCatalog resolves unambiguous short catalog/item route',
  );
  check(
    resolveCatalog('library/furniture') === library.FURNITURE_CATALOG,
    'resolveCatalog resolves full catalog table route',
  );
  check(
    resolveCatalog('characters/motion/poseCupSip') === characters.poseCupSip,
    'resolveCatalog resolves character motion controller route',
  );

  // Closest-match typo suggestion & path-traversal rejection
  {
    let msg = '';
    try {
      resolveCatalog('library/furniture/createExecutiveDsk');
    } catch (err) {
      msg = err instanceof RangeError ? err.message : '';
    }
    check(
      msg.includes('did you mean') && msg.includes('createExecutiveDesk'),
      'resolveCatalog throws RangeError with Levenshtein closest-match suggestion',
      msg,
    );
  }
  assertThrows(() => resolveCatalog('../src/index.js'), RangeError, 'resolveCatalog rejects parent-dir traversal');
  assertThrows(() => resolveCatalog('/absolute/escape'), RangeError, 'resolveCatalog rejects leading slash');
  assertThrows(() => resolveCatalog('library\\furniture'), RangeError, 'resolveCatalog rejects backslash');
  assertThrows(() => resolveCatalog(''), TypeError, 'resolveCatalog rejects empty string');

  // Dynamic catalog discovery on synthetic namespace
  {
    const fakeFactory = () => 'ok';
    const customNs = { library: { SYNTHETIC_CATALOG: Object.freeze({ makeWidget: fakeFactory }) } };
    check(
      resolveCatalog('library/synthetic/makeWidget', customNs) === fakeFactory,
      'buildCatalogRegistry/resolveCatalog dynamically discovers any *_CATALOG table',
    );
  }

  // ── 2. Curated Lazy Subpath Loader (`loadCatalogs`) ─────────────────────
  {
    const [a, b] = await Promise.all([
      loadCatalogs(['./library', 'library/furniture']),
      loadCatalogs(['./library', 'library/furniture']),
    ]);
    check(
      a['./library'].createExecutiveDesk === library.createExecutiveDesk &&
        a['library/furniture'].createExecutiveDesk === library.createExecutiveDesk &&
        a['./library'] === b['./library'],
      'loadCatalogs resolves curated subpaths with concurrent promise deduplication',
    );
    const allListed = Object.keys(runtime.CATALOG_SUBPATHS);
    const loadedAll = await loadCatalogs(allListed);
    for (const [route, key, domain] of [
      ['characters/body_motion', 'sampleBodyMotion', characters],
      ['audio/camera', 'mixCameraAudio', audio],
      ['library/snow_cover', 'createSnowCover', library],
    ]) {
      check(typeof domain[key] === 'function' && loadedAll[route][key] === domain[key],
        `loadCatalogs resolves ${key} through ${route}`);
    }
    check(
      allListed.every((k) => Boolean(loadedAll[k]) && typeof loadedAll[k] === 'object'),
      'every subpath in CATALOG_SUBPATHS resolves to an existing ESM module',
      `subpaths=${allListed.length}`,
    );
    let rejectedTraversal = false;
    try {
      await loadCatalogs('../package.json');
    } catch (err) {
      rejectedTraversal = err instanceof RangeError;
    }
    check(rejectedTraversal, 'loadCatalogs rejects path-traversal / unlisted subpaths with RangeError');
  }

  // ── 3. Canonical `K.mat` Material Interning & Dynamic-Safety ────────────
  {
    const K = core.createAtelier('night_study');
    const m1 = K.mat('#6B3A2E', 0.84, 0.02);
    const m2 = K.mat('#6b3a2e', 0.84, 0.02);
    const mUnique = K.mat('#6B3A2E', 0.84, 0.02, { unique: true });
    const mVcol = K.mat('#6B3A2E', 0.84, 0.02, { vertexColors: true });
    check(m1 === m2, 'K.mat interns identical opaque PBR materials (case-insensitive hex)');
    check(mUnique !== m1, 'K.mat respects opts.unique: true opt-out');
    check(
      mVcol !== m1 && mVcol.vertexColors === true && m1.vertexColors === false,
      'K.mat bypasses sharing when options outside canonical key (e.g. vertexColors) are set',
    );

    // Dynamic transparent / emissive materials stay isolated by default unless opts.shared: true
    const e1 = K.mat('#E8B35A', 0.34, 0, { emissive: '#E8B35A', emissiveIntensity: 0.8 });
    const e2 = K.mat('#E8B35A', 0.34, 0, { emissive: '#E8B35A', emissiveIntensity: 0.8 });
    const t1 = K.mat('#D8E3EC', 0.3, 0, { transparent: true, opacity: 0.4, depthWrite: false });
    const t2 = K.mat('#D8E3EC', 0.3, 0, { transparent: true, opacity: 0.4, depthWrite: false });
    const s1 = K.mat('#D8E3EC', 0.3, 0, { transparent: true, opacity: 0.4, depthWrite: false, shared: true });
    const s2 = K.mat('#D8E3EC', 0.3, 0, { transparent: true, opacity: 0.4, depthWrite: false, shared: true });
    check(e1 !== e2 && t1 !== t2, 'K.mat auto-isolates dynamic emissive/transparent materials by default');
    check(s1 === s2, 'K.mat interns transparent/emissive materials when opts.shared: true');

    // Multi-figure + multi-prop scene achieves high interning hit rate & fewer unique materials
    const root = new core.THREE.Group();
    const beforeStats = K.materialInterner.stats();
    for (let i = 0; i < 6; i++) {
      characters.createFigure(K, root, { name: `InternFig_${i}`, x: i * 1.1, z: 0 });
    }
    library.createBottleShelf(K, root, { name: 'InternShelf', x: 0, z: -2.0 });
    const afterStats = K.materialInterner.stats();
    const deltaHits = afterStats.hits - beforeStats.hits;
    check(
      deltaHits >= 20 && afterStats.hitRate > 0.3,
      'K.mat interning deduplicates repeated figure & hospitality materials significantly',
      `deltaHits=${deltaHits}, hitRate=${(afterStats.hitRate * 100).toFixed(1)}%`,
    );

    // Direct interner API check
    const rawIntern = createMaterialInterner();
    let created = 0;
    const x1 = rawIntern.getOrCreate('#223344', 0.5, 0.1, {}, () => ({ id: ++created }));
    const x2 = rawIntern.getOrCreate('#223344', 0.5, 0.1, {}, () => ({ id: ++created }));
    check(x1 === x2 && created === 1 && rawIntern.stats().hits === 1, 'createMaterialInterner tracks hits & misses accurately');
  }

  // ── 4. Procedural Geometry Interner & Boundary Memoizer ─────────────────
  {
    const gIntern = createGeometryInterner({ maxEntries: 3 });
    let builds = 0;
    const kA = gIntern.keyOf('cyl', [0.04, 0.12, 16]);
    const g1 = gIntern.getOrCreate(kA, () => ({ id: ++builds }));
    const g2 = gIntern.getOrCreate(kA, () => ({ id: ++builds }));
    gIntern.getOrCreate(gIntern.keyOf('box', [1, 2, 3]), () => ({ id: ++builds }));
    gIntern.getOrCreate(gIntern.keyOf('box', [2, 2, 3]), () => ({ id: ++builds }));
    gIntern.getOrCreate(gIntern.keyOf('box', [3, 2, 3]), () => ({ id: ++builds }));
    check(
      g1 === g2 && gIntern.stats().hits === 1 && gIntern.size === 3,
      'createGeometryInterner caches deterministically and respects maxEntries cap',
    );

    const memo = createBoundaryMemoizer({ maxEntries: 4 });
    let evals = 0;
    const v1 = memo.getOrCompute('seam:1', () => ++evals);
    const v2 = memo.getOrCompute('seam:1', () => ++evals);
    check(v1 === 1 && v2 === 1 && memo.stats().hits === 1 && memo.stats().misses === 1, 'createBoundaryMemoizer caches seam computations');
  }

  // ── 5. Zero-GC `blendPoseInto` Exact Parity vs `blendPose` ──────────────
  {
    const K = core.createAtelier('night_study');
    const root = new core.THREE.Group();
    const fig = characters.createFigure(K, root, { name: 'BlendFig' });
    const a = fig.restPose({ x: -0.3, y: 0, z: 0.2, yaw: -0.5 });
    const b = fig.restPose({ x: 0.9, y: 0.05, z: -0.4, yaw: 2.9 });
    a.spine = { pitch: 0.12, yaw: -0.15, roll: 0.04 };
    b.spine = { pitch: -0.08, yaw: 0.22, roll: -0.06 };
    a.head = { pitch: 0.05, yaw: -0.3, roll: 0.02 };
    b.head = { pitch: -0.1, yaw: 0.4, roll: -0.05 };
    a.chestLift = 0.008;
    b.chestLift = 0.024;
    a.shoulderBreath = 0.002;
    b.shoulderBreath = 0.006;
    a.garmentLag = { trailPitch: 0.03, lateralWhip: -0.02 };
    b.garmentLag = { trailPitch: -0.04, lateralWhip: 0.05 };
    a.hands[0].quat = [0, 0, 0, 1];
    b.hands[0].quat = [0, 0.3826834, 0, 0.9238795];
    a.hands[0].floor = 0.72;
    b.hands[0].floor = 0.78;
    b.hands[1].quat = [0.258819, 0, 0, 0.9659258];
    b.hands[1].hold = 0.8;

    const out = characters.clonePose(a);
    const weights = [0, 0.15, 0.5, 0.85, 1];
    let maxDiff = 0;
    let sameRef = true;
    for (const w of weights) {
      const ref = characters.blendPose(a, b, w);
      const ret = characters.blendPoseInto(out, a, b, w);
      if (ret !== out) sameRef = false;
      maxDiff = Math.max(
        maxDiff,
        Math.abs(ret.root.x - ref.root.x),
        Math.abs(ret.root.y - ref.root.y),
        Math.abs(ret.root.z - ref.root.z),
        Math.abs(ret.root.yaw - ref.root.yaw),
        Math.abs(ret.spine.pitch - ref.spine.pitch),
        Math.abs(ret.spine.yaw - ref.spine.yaw),
        Math.abs(ret.head.yaw - ref.head.yaw),
        Math.abs(ret.chestLift - ref.chestLift),
        Math.abs(ret.shoulderBreath - ref.shoulderBreath),
        Math.abs((ret.garmentLag?.trailPitch ?? 0) - (ref.garmentLag?.trailPitch ?? 0)),
      );
      for (let i = 0; i < 2; i++) {
        for (let k = 0; k < 3; k++) {
          maxDiff = Math.max(
            maxDiff,
            Math.abs(ret.feet[i].pos[k] - ref.feet[i].pos[k]),
            Math.abs(ret.hands[i].pos[k] - ref.hands[i].pos[k]),
          );
        }
        maxDiff = Math.max(
          maxDiff,
          Math.abs(ret.hands[i].swivel - ref.hands[i].swivel),
          Math.abs(ret.hands[i].roll - ref.hands[i].roll),
          Math.abs((ret.hands[i].hold ?? 0) - (ref.hands[i].hold ?? 0)),
          Math.abs((ret.hands[i].floor ?? 0) - (ref.hands[i].floor ?? 0)),
        );
        if (ref.hands[i].quat && ret.hands[i].quat) {
          for (let k = 0; k < 4; k++) {
            maxDiff = Math.max(maxDiff, Math.abs(ret.hands[i].quat[k] - ref.hands[i].quat[k]));
          }
        }
      }
    }
    check(
      sameRef && maxDiff < 1e-12,
      'blendPoseInto reuses target buffer and matches blendPose to < 1e-12',
      `sameRef=${sameRef}, maxDiff=${maxDiff.toExponential(2)}`,
    );

    // Finger data: articulated and mixed mitt/articulated shapes blend bit for bit alike.
    a.hands[0].shape = characters.HAND_POSES.tripod;
    b.hands[0].shape = characters.HAND_POSES.fist;
    a.hands[1].shape = characters.HAND_PRESETS.cup_cradle;
    b.hands[1].shape = characters.HAND_POSES.splay;
    let exact = true;
    let pooled = null;
    let reused = true;
    for (const w of weights) {
      const ref = characters.blendPose(a, b, w);
      const ret = characters.blendPoseInto(out, a, b, w);
      for (let i = 0; i < 2; i++) {
        const p = ret.hands[i].shape;
        const q = ref.hands[i].shape;
        for (const key of ['joints', 'contact', 'grasp']) {
          if (!q[key] !== !p[key]) exact = false;
          else if (q[key]) for (let k = 0; k < q[key].length; k++) if (!Object.is(p[key][k], q[key][k])) exact = false;
        }
        for (const key of ['curl', 'cup', 'thumbAbduct', 'thumbOppose', 'wristPitch', 'wristYaw']) {
          if (!Object.is(p[key], q[key])) exact = false;
        }
      }
      if (w > 0 && w < 1) {
        if (pooled && pooled !== ret.hands[0].shape) reused = false;
        pooled = ret.hands[0].shape;
      }
    }
    check(exact && reused, 'blendPoseInto carries finger joints and contact with exact parity from a reused buffer');
  }

  // ── 6. Boundary-Memoized `chainMotionPhases` + 3-Order Seek Parity ──────
  {
    const K = core.createAtelier('night_study');
    const root = new core.THREE.Group();
    const fig = characters.createFigure(K, root, { name: 'MemoFig' });
    const pA = fig.restPose({ x: 0, z: 0, yaw: 0 });
    const pB = fig.restPose({ x: 0.4, z: 0.25, yaw: 0.6 });
    const pC = fig.restPose({ x: -0.2, z: 0.5, yaw: -0.4 });

    let evalCount = 0;
    const phases = [
      { start: 0, end: 60, pose: (f) => { evalCount++; return characters.poseIdle(fig, pA, 'attentive', f / 60); } },
      { start: 60, end: 120, pose: (f) => { evalCount++; return characters.poseIdle(fig, pB, 'pensive', f / 60); } },
      { start: 120, end: 180, pose: (f) => { evalCount++; return characters.poseIdle(fig, pC, 'composed', f / 60); } },
    ];
    const chained = characters.chainMotionPhases(phases, { blend: 24, mode: 'inertialize', memoizeSeams: true });

    // Evaluate all 24 frames of the first blend window (60..83)
    for (let f = 60; f < 84; f++) chained(f);
    // Unmemoized would call 24 * 5 = 120 times; memoized calls 4 boundary + 24 dstNow = 28 times (>4.2x fewer!)
    check(
      evalCount === 28 && chained.cacheStats.misses === 1 && chained.cacheStats.hits === 23,
      'chainMotionPhases({ memoizeSeams: true }) lazily memoizes constant boundary poses (120 -> 28 evals)',
      `evals=${evalCount}, stats=${JSON.stringify(chained.cacheStats)}`,
    );

    // Default memoizeSeams: false preserves exact seek parity even for scene-state-dependent phases
    let liveOffset = 0;
    const livePhases = [
      { start: 0, end: 60, pose: (f) => { const p = characters.clonePose(pA); p.root.x += liveOffset + f * 0.0001; return p; } },
      { start: 60, end: 120, pose: (f) => { const p = characters.clonePose(pB); p.root.x += liveOffset; return p; } },
    ];
    const unmemoized = characters.chainMotionPhases(livePhases, { blend: 24, mode: 'inertialize' });
    liveOffset = 0.05;
    const fwd = unmemoized(70).root.x;
    liveOffset = 0.25;
    unmemoized(65);
    liveOffset = 0.05;
    const rev = unmemoized(70).root.x;
    check(
      Math.abs(fwd - rev) < 1e-12 && unmemoized.cacheStats.hits === 0,
      'chainMotionPhases default (memoizeSeams: false) preserves exact seek parity on scene-dependent phases',
      `fwd=${fwd.toFixed(6)}, rev=${rev.toFixed(6)}`,
    );

    // Bit-exact 3-order Forward / Reverse / LCG-1729 Shuffled seek parity across both seams
    const frames = [];
    for (let f = 55; f < 150; f += 3) frames.push(f);
    const seekParity = validation.auditSeekParity(
      (f) => {
        fig.applyPose(chained(f));
        return root;
      },
      frames,
    );
    check(
      seekParity.ok && seekParity.mismatches.length === 0,
      'memoized chainMotionPhases maintains bit-exact 3-order FNV-1a seek parity',
      `digest=${seekParity.digest}`,
    );
  }

  // ── 7. Showcase Seek Parity with Interned `K.mat` & Package Exports ─────
  {
    const sc = createShowcaseScene({ bake: true, shadows: false });
    const seek = validation.auditSeekParity(
      (f) => {
        const st = sc.director.evaluate(f);
        return st.world.root;
      },
      [0, 120, 240, 500, 750, 900, 1200, 1500, 1800],
    );
    check(
      seek.ok && seek.mismatches.length === 0,
      'showcase_scene preserves bit-exact 3-order seek parity under K.mat interning',
      `digest=${seek.digest}`,
    );

    const pkgPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    check(pkg.sideEffects === false, 'package.json preserves sideEffects: false');
    let allExportsExist = true;
    const missing = [];
    for (const [k, rel] of Object.entries(pkg.exports || {})) {
      const target = path.resolve(path.dirname(pkgPath), rel);
      if (!fs.existsSync(target)) {
        allExportsExist = false;
        missing.push(`${k}->${rel}`);
      }
    }
    check(allExportsExist, 'all package.json exports map to existing files', missing.join(', '));
  }

  console.log(`Routing & Optimization Test Summary: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    throw new Error(`Routing & optimization suite failed (${failed} failures):\n${errors.join('\n')}`);
  }
  return { ok: true, passed, failed };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await runRoutingOptTests();
}
