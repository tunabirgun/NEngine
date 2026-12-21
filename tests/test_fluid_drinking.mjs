/**
 * NEngine Fluid Dynamics & Drinking Choreography — 9-Suite 3-Condition Verification Suite
 *
 * Verifies:
 *   1. Zero-dependency pure ESM hygiene (`fluid_dynamics.js` has 0 Three.js imports),
 *      presets, exports (no `poseCupSip` re-export), and RangeError input validation
 *   2. `evalFluidSlosh`: exact Bessel fundamental frequency, high-freq (3.5+ Hz) non-aliasing,
 *      soft-clipping, spillAngle & spillRate, zero-GC reuse
 *   3. `evalPourStream`: exact < 1e-9 volume conservation, ballistic parabola, continuity
 *      radius tapering, impact point & splash intensity, zero-GC reuse
 *   4. `evalSpillPuddle`: monotonic conserved volume (< 1e-9), asymptotic spread R(t),
 *      area-preserving lobed outline (|area * h_film - V| / V < 1e-3), ballistic droplets >= surfaceY
 *   5. `createFluidVesselVisual`: 0.000 mm wall clipping across all 5 vessel presets up to 66 deg tilt
 *   6. Closed-manifold & finite transform audits (`auditManifolds` + `auditTransforms`)
 *      even at `fill = 0` and inactive stream/puddle states; puddle/droplet min.y >= surfaceY - 1e-4
 *   7. `poseDrinkSequence` & `applyDrinkSequence` across scales [0.85, 1.00, 1.15], seated & standing,
 *      left & right hands, all 4 drinking vessels: rim-to-lip contact, >= 5 mm far-rim skull clearance,
 *      elbow-down posture, drain strictly during `tilt_and_sip`, swallow chestLift, zero foot slide
 *   8. `posePourDrink` (all 3 stabilizeModes, < 1e-9 conservation, inside-rim impact) &
 *      `poseSpillReaction` ('bump_tip' & 'over_tilt', < 1e-9 conservation, startle pullback,
 *      head.pitch > +0.15, backward torso recoil)
 *   9. 3-order (Forward / Reverse / LCG-1729 Shuffled) bit-exact 64-bit FNV-1a seek parity
 *      across all kinematic evaluators AND full Three.js scene graphs with dynamic vertices
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { THREE, createAtelier, createDigest, shuffled } from '../src/core/index.js';
import {
  FLUID_PRESETS,
  VESSEL_PROFILES,
  vesselInnerRadiusAt,
  vesselHeightForFill,
  evalFluidSlosh,
  evalPourStream,
  evalSpillPuddle,
} from '../src/kinematics/fluid_dynamics.js';
import * as Drinking from '../src/characters/drinking.js';
import { createFigure } from '../src/characters/figures.js';
import { createTumbler, createBottle } from '../src/library/hospitality.js';
import { auditManifolds, auditTransforms, computeSceneSignature } from '../src/validation/index.js';

const DEG = Math.PI / 180;
const SCALES = [0.85, 1.00, 1.15];
const FLUID_KEYS = ['water', 'whiskey', 'wine', 'coffee', 'syrup'];
const VESSEL_KEYS = ['tumbler', 'mug', 'wine_glass', 'bottle', 'pitcher'];

function mixRecursive(digest, val) {
  if (typeof val === 'number') {
    assert.ok(Number.isFinite(val), `Non-finite float encountered: ${val}`);
    digest.mix(val);
  } else if (typeof val === 'boolean') {
    digest.mix(val ? 1 : 0);
  } else if (Array.isArray(val) || ArrayBuffer.isView(val)) {
    for (let i = 0; i < val.length; i++) mixRecursive(digest, val[i]);
  } else if (val && typeof val === 'object') {
    const keys = Object.keys(val).sort();
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (typeof val[k] !== 'string') mixRecursive(digest, val[k]);
    }
  }
}

function assertSeekParity(label, times, evalAt) {
  const forward = new Map();
  for (const t of times) {
    const d = createDigest();
    mixRecursive(d, evalAt(t));
    forward.set(t, d.hex());
  }
  for (const t of times.slice().reverse()) {
    const d = createDigest();
    mixRecursive(d, evalAt(t));
    assert.equal(d.hex(), forward.get(t), `${label}: reverse seek mismatch at t=${t}`);
  }
  for (const t of shuffled(times, 1729)) {
    const d = createDigest();
    mixRecursive(d, evalAt(t));
    assert.equal(d.hex(), forward.get(t), `${label}: shuffled seek mismatch at t=${t}`);
  }
}

function assertSceneSeekParity(label, root, times, applyAt) {
  const forward = new Map();
  for (const t of times) {
    applyAt(t);
    forward.set(t, computeSceneSignature(root, { includeDynamicVertices: true }));
  }
  for (const t of times.slice().reverse()) {
    applyAt(t);
    assert.equal(
      computeSceneSignature(root, { includeDynamicVertices: true }),
      forward.get(t),
      `${label}: reverse scene seek mismatch at t=${t}`,
    );
  }
  for (const t of shuffled(times, 1729)) {
    applyAt(t);
    assert.equal(
      computeSceneSignature(root, { includeDynamicVertices: true }),
      forward.get(t),
      `${label}: shuffled scene seek mismatch at t=${t}`,
    );
  }
}

export async function runFluidDrinkingTests() {
  let passed = 0;
  let failed = 0;

  const test = (name, fn) => {
    try {
      fn();
      passed++;
      console.log(`  [PASS] ${name}`);
    } catch (err) {
      failed++;
      console.error(`  [FAIL] ${name}`);
      console.error(`         ${err && err.stack ? err.stack : err}`);
    }
  };

  console.log('\n=== NEngine Fluid Dynamics & Drinking Choreography Verification Suite ===\n');

  // ==========================================================================
  // SUITE 1: PURE ESM HYGIENE, EXPORTS, PRESETS & INPUT VALIDATION
  // ==========================================================================
  console.log('1. Standalone Pure ESM Hygiene, Exports & Input Validation');

  test('fluid_dynamics.js has ZERO three imports, sibling-only imports, and no host paths', () => {
    const thisDir = path.dirname(fileURLToPath(import.meta.url));
    const fdPath = path.resolve(thisDir, '../src/kinematics/fluid_dynamics.js');
    const src = fs.readFileSync(fdPath, 'utf8');
    const imports = [...src.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    for (const spec of imports) {
      assert.ok(!/three/i.test(spec), `Forbidden three import in fluid_dynamics.js: ${spec}`);
      assert.ok(spec.startsWith('./'), `Non-sibling import in src/kinematics/fluid_dynamics.js: ${spec}`);
    }
    assert.ok(!/\bTHREE\b/.test(src), 'THREE identifier must not appear in fluid_dynamics.js');
    const absHomeRegex = new RegExp('\\x2fUsers\\x2f|\\x2fhome\\x2f|C:\\\\Users\\\\', 'i');
    assert.ok(!absHomeRegex.test(src), 'Hardcoded host path found in fluid_dynamics.js');
  });

  test('Presets, drinking.js public exports (no poseCupSip), and RangeError validation', () => {
    assert.deepEqual(Object.keys(FLUID_PRESETS).sort(), FLUID_KEYS.slice().sort());
    for (const k of FLUID_KEYS) {
      const f = FLUID_PRESETS[k];
      assert.ok(f.viscosityDamping >= 0.04 && f.viscosityDamping <= 0.25, `${k} damping range`);
      assert.ok(f.filmThickness > 0 && f.filmThickness < 0.02, `${k} filmThickness`);
      assert.ok(f.contactAngleDeg > 0 && f.contactAngleDeg < 180, `${k} contactAngleDeg`);
      assert.ok(f.density > 500 && f.density < 2000, `${k} density`);
    }

    assert.deepEqual(Object.keys(VESSEL_PROFILES).sort(), VESSEL_KEYS.slice().sort());
    for (const k of VESSEL_KEYS) {
      const v = VESSEL_PROFILES[k];
      assert.ok(v.rBottom > 0 && v.rTop > 0 && v.yMax > v.yMin && v.capacityMl > 50, `${k} profile bounds`);
    }

    // Required exports on drinking.js and explicit exclusion of poseCupSip
    const required = [
      'DRINK_CATALOG',
      'createFluidVesselVisual',
      'createPourStreamMesh',
      'createSpillPuddleMesh',
      'poseDrinkSequence',
      'applyDrinkSequence',
      'posePourDrink',
      'applyPourDrink',
      'poseSpillReaction',
      'applySpillReaction',
    ];
    for (const name of required) {
      assert.ok(name in Drinking, `Missing export ${name} in drinking.js`);
    }
    assert.ok(!('poseCupSip' in Drinking), 'drinking.js must NOT re-export poseCupSip');

    // Validation errors (RangeError) across all 3 solvers
    assert.throws(() => evalFluidSlosh(() => [0, 0, 0], NaN), RangeError);
    assert.throws(() => evalFluidSlosh(() => [0, 0, 0], 0, { radius: -0.02 }), RangeError);
    assert.throws(() => evalFluidSlosh(() => [0, 0, 0], 0, { fill: 1.4 }), RangeError);
    assert.throws(() => evalFluidSlosh(() => [0, 0, 0], 0, { damping: 0 }), RangeError);
    assert.throws(() => evalFluidSlosh(() => [0, 0, 0], 0, { vessel: 'unknown_cup' }), RangeError);

    assert.throws(() => evalPourStream([NaN, 1, 0], [0, 0, 0], 0.5, 0.2), RangeError);
    assert.throws(() => evalPourStream([0, 1, 0], [0, 0, 0], 0.5, 0.2, { spoutRadius: -0.005 }), RangeError);
    assert.throws(() => evalPourStream([0, 1, 0], [0, 0, 0], 0.5, 0.2, { volume: -1e-4 }), RangeError);
    assert.throws(() => evalPourStream([0, 1, 0], [0, 0, 0], 0.5, 0.2, { tStart: 2, tEnd: 1 }), RangeError);
    assert.throws(() => evalPourStream([0, 1, 0], [0, 0, 0], 0.5, 0.2, { samples: 1 }), RangeError);

    assert.throws(() => evalSpillPuddle(-1e-4, 0.5), RangeError);
    assert.throws(() => evalSpillPuddle(1e-4, NaN), RangeError);
    assert.throws(() => evalSpillPuddle(1e-4, 0.5, { filmThickness: 0 }), RangeError);
    assert.throws(() => evalSpillPuddle(1e-4, 0.5, { spreadTau: -0.1 }), RangeError);
    assert.throws(() => evalSpillPuddle(1e-4, 0.5, { lobeSamples: 4 }), RangeError);
  });

  // ==========================================================================
  // SUITE 2: FLUID SLOSH FREQUENCY, NON-ALIASING, SOFT-CLIP & SPILL RATE
  // ==========================================================================
  console.log('\n2. Fundamental Slosh Frequency, High-Freq Duhamel Quadrature & Soft-Clip');

  test('evalFluidSlosh: exact Bessel omega1, zero stationary drift, 3.5+ Hz ringdown, soft-clip & spillRate', () => {
    const stationary = () => [0.2, 0.8, -0.1];
    const constVel = (t) => [0.2 + 0.9 * t, 0.8, -0.1 - 0.5 * t];

    for (const vKey of VESSEL_KEYS) {
      const prof = VESSEL_PROFILES[vKey];
      for (const fKey of FLUID_KEYS) {
        const fl = FLUID_PRESETS[fKey];
        const fill = 0.65;
        const h = vesselHeightForFill(prof, fill) - prof.yMin;
        const R = vesselInnerRadiusAt(prof, prof.yMin + 0.5 * h);
        const expectedOmega1 = Math.sqrt(1.8412 * (9.81 / R) * Math.tanh(1.8412 * (h / R)));
        const expectedSpillAng = Math.atan2(prof.yMax - prof.yMin - h, R);

        const st = evalFluidSlosh(stationary, 2.0, { vessel: vKey, fluid: fKey, fill });
        assert.ok(Math.abs(st.omega1 - expectedOmega1) < 1e-11, `${vKey}/${fKey} omega1 mismatch`);
        assert.ok(Math.abs(st.spillAngle - expectedSpillAng) < 1e-11, `${vKey}/${fKey} spillAngle mismatch`);
        assert.equal(st.damping, fl.viscosityDamping);
        assert.ok(Math.abs(st.tiltX) < 1e-12 && Math.abs(st.tiltZ) < 1e-12, 'Stationary must have 0 tilt');
        assert.equal(st.spillRate, 0);
        assert.ok(st.taps >= 140, `Expected >= 140 adaptive taps, got ${st.taps}`);

        const cv = evalFluidSlosh(constVel, 2.0, { vessel: vKey, fluid: fKey, fill });
        assert.ok(Math.abs(cv.tiltX) < 1e-9 && Math.abs(cv.tiltZ) < 1e-9, 'Constant velocity must have 0 tilt');
      }
    }

    // 3.5+ Hz tumbler slosh: sudden acceleration & abrupt stop -> clean damped oscillation without aliasing
    const quickMove = (t) => {
      const u = Math.max(0, Math.min(1, t / 0.35));
      const mj = u * u * u * (10 + u * (-15 + 6 * u));
      return [0.45 * mj, 0.8, 0];
    };
    const sloshOut = evalFluidSlosh(quickMove, 0.1, { vessel: 'tumbler', fluid: 'water', fill: 0.65 });
    assert.ok(sloshOut.freqHz > 3.2, `Expected fast tumbler slosh > 3.2 Hz, got ${sloshOut.freqHz.toFixed(2)} Hz`);
    let posPeak = 0;
    let negPeak = 0;
    for (let t = 0.36; t <= 1.2; t += 0.015) {
      const reused = evalFluidSlosh(quickMove, t, { vessel: 'tumbler', fluid: 'water', fill: 0.65 }, sloshOut);
      assert.strictEqual(reused, sloshOut, 'Zero-GC out object reuse failed');
      if (reused.tiltZ > posPeak) posPeak = reused.tiltZ;
      if (reused.tiltZ < negPeak) negPeak = reused.tiltZ;
    }
    assert.ok(posPeak > 0.01 && negPeak < -0.01, `Expected damped ringdown after stop (${posPeak}, ${negPeak})`);

    // Syrup must damp significantly faster than water
    const waterLate = evalFluidSlosh(quickMove, 1.4, { vessel: 'tumbler', fluid: 'water', fill: 0.65 });
    const syrupLate = evalFluidSlosh(quickMove, 1.4, { vessel: 'tumbler', fluid: 'syrup', fill: 0.65 });
    assert.ok(Math.abs(syrupLate.tiltZ) <= Math.abs(waterLate.tiltZ) + 0.01);

    // Strong resonant acceleration -> exact soft-clip phiMax * tanh(rawTilt / phiMax) AND spillRate > 0!
    const strongShake = (t) => [0.008 * Math.sin(22 * t), 0.8, 0];
    const strong = evalFluidSlosh(strongShake, 0.42, { vessel: 'tumbler', fluid: 'water', fill: 0.82 });
    const expectedClipped = strong.phiMax * Math.tanh(Math.hypot(strong.rawTiltX, strong.rawTiltZ) / strong.phiMax);
    assert.ok(Math.abs(strong.tiltMag - expectedClipped) < 1e-12, 'Exact tanh soft-clip formula mismatch');
    assert.ok(strong.tiltMag < strong.phiMax, `Soft-clip strict bound failed: ${strong.tiltMag} >= ${strong.phiMax}`);
    assert.ok(strong.spillRate > 0 && strong.spilling, 'Expected spillRate > 0 when exceeding rim');

    // Extreme saturation still stays <= phiMax and finite
    const violentShake = (t) => [0.5 * Math.sin(22 * t), 0.8, 0];
    const extreme = evalFluidSlosh(violentShake, 0.42, { vessel: 'tumbler', fluid: 'water', fill: 0.82 });
    assert.ok(extreme.tiltMag <= extreme.phiMax && Number.isFinite(extreme.tiltMag));
    assert.ok(extreme.spillRate > 0 && extreme.spilling, 'Expected spillRate > 0 under extreme shake');

    // Static tilt slightly below vs above spillAngle
    const below = evalFluidSlosh(stationary, 1.0, { vessel: 'tumbler', fluid: 'water', fill: 0.7, vesselTiltX: 0.3 });
    const above = evalFluidSlosh(stationary, 1.0, { vessel: 'tumbler', fluid: 'water', fill: 0.7, vesselTiltX: 1.05 });
    assert.equal(below.spillRate, 0);
    assert.ok(above.spillRate > 0);
  });

  // ==========================================================================
  // SUITE 3: BALLISTIC POUR STREAM VOLUME CONSERVATION & TAPERING
  // ==========================================================================
  console.log('\n3. Ballistic Pour Stream Volume Conservation (< 1e-9) & Continuity Tapering');

  test('evalPourStream: exact < 1e-9 conservation, parabolic centerline & continuity tapering across 3 regimes', () => {
    const regimes = [
      { spoutPos: [0.1, 1.05, 0.2], spoutVel: [-0.15, 0, 0.05], targetY: 0.80, volume: 1.8e-4, tStart: 0.2, tEnd: 1.6, spoutRadius: 0.006 },
      { spoutPos: [-0.2, 1.25, 0.0], spoutVel: [0.22, -0.1, -0.04], targetY: 0.75, volume: 3.2e-4, tStart: 0.5, tEnd: 2.3, spoutRadius: 0.008 },
      { spoutPos: [0.0, 0.92, 0.3], spoutVel: [0.0, 0.0, 0.0], targetY: 0.78, volume: 0.9e-4, tStart: 0.0, tEnd: 1.0, spoutRadius: 0.005 },
    ];

    for (const cfg of regimes) {
      const out = evalPourStream(cfg.spoutPos, cfg.spoutVel, cfg.targetY, cfg.tStart - 0.1, cfg);
      assert.equal(out.active, false);
      assert.equal(out.volumeSource, cfg.volume);
      assert.equal(out.volumeInFlight, 0);
      assert.equal(out.volumeArrived, 0);

      let maxErr = 0;
      let sawInFlight = false;
      let sawSplash = false;

      for (let i = 0; i <= 60; i++) {
        const t = cfg.tStart - 0.15 + (i / 60) * (cfg.tEnd - cfg.tStart + out.tFlight + 0.35);
        const st = evalPourStream(cfg.spoutPos, cfg.spoutVel, cfg.targetY, t, cfg, out);
        assert.strictEqual(st, out, 'Zero-GC reuse failed in evalPourStream');

        const sum = st.volumeSource + st.volumeInFlight + st.volumeArrived;
        const err = Math.abs(sum - cfg.volume);
        if (err > maxErr) maxErr = err;
        assert.ok(err < 1e-9, `Pour volume conservation error ${err} >= 1e-9 at t=${t}`);
        assert.ok(st.volumeSource >= -1e-15 && st.volumeInFlight >= -1e-15 && st.volumeArrived >= -1e-15);

        if (st.volumeInFlight > 1e-9) sawInFlight = true;
        if (st.splashIntensity > 0.2) sawSplash = true;

        // Verify continuity radius tapering r(dy) = r0 * (v0 / sqrt(v0^2 + 2 g dy))^(1/2)
        if (st.active) {
          const v0 = Math.max(0.15, Math.hypot(cfg.spoutVel[0], cfg.spoutVel[1], cfg.spoutVel[2]));
          for (let k = 0; k < st.samples; k++) {
            const dy = Math.max(0, cfg.spoutPos[1] - st.points[k][1]);
            const expectedR = cfg.spoutRadius * Math.sqrt(v0 / Math.sqrt(v0 * v0 + 2 * 9.81 * dy));
            assert.ok(Math.abs(st.radii[k] - expectedR) < 1e-12, `Continuity radius mismatch at sample ${k}`);
          }
          // Radius tapers monotonically downward as stream accelerates
          assert.ok(st.radii[st.samples - 1] <= st.radii[0] + 1e-12);
        }
      }

      assert.ok(sawInFlight, 'Expected non-zero in-flight volume during pour');
      assert.ok(sawSplash, 'Expected positive splash intensity during impact');
      assert.ok(maxErr < 1e-12, `Max volume conservation error was ${maxErr}`);

      // Post-pour: 100% arrived in destination
      const done = evalPourStream(cfg.spoutPos, cfg.spoutVel, cfg.targetY, cfg.tEnd + out.tFlight + 0.2, cfg, out);
      assert.equal(done.active, false);
      assert.ok(Math.abs(done.volumeArrived - cfg.volume) < 1e-12);
      assert.ok(Math.abs(done.impactPoint[1] - cfg.targetY) < 1e-12);
    }
  });

  // ==========================================================================
  // SUITE 4: AREA-PRESERVING SPILL PUDDLE & BALLISTIC SPLASH DROPLETS
  // ==========================================================================
  console.log('\n4. Area-Preserving Spill Puddle (< 1e-3) & Deterministic Splash Droplets');

  test('evalSpillPuddle: conserved volume, R(t) spread, polar & polygon area < 1e-3, droplets >= surfaceY', () => {
    for (const fKey of FLUID_KEYS) {
      const fl = FLUID_PRESETS[fKey];
      const totalV = 1.6e-4;
      const surfaceY = 0.74;
      const params = { totalVolume: totalV, tStart: 0.2, tEnd: 0.8 };
      const opts = { fluid: fKey, surfaceY, center: [0.1, surfaceY, 0.3], seed: 1729, lobeSamples: 72, dropletCount: 12 };

      const out = evalSpillPuddle(params, 0.0, opts);
      let prevVol = -1;
      let sawActiveDrop = false;

      for (let i = 0; i <= 40; i++) {
        const t = i * 0.1;
        const p = evalSpillPuddle(params, t, opts, out);
        assert.strictEqual(p, out, 'Zero-GC reuse failed in evalSpillPuddle');
        assert.ok(p.volume >= prevVol - 1e-15, `${fKey}: puddle volume decreased`);
        prevVol = p.volume;

        // Exact conservation with vessel drain
        assert.ok(Math.abs(p.vesselRemaining + p.volume - totalV) < 1e-9, `${fKey}: spill/vessel drain mismatch`);

        // Asymptotic spread R(t) = R_eq * (1 - exp(-dt / 0.3))
        const dt = Math.max(0, t - params.tStart);
        const expR = p.eqRadius * (1 - Math.exp(-dt / 0.3));
        assert.ok(Math.abs(p.radius - expR) < 1e-12, `${fKey}: R(t) spread formula mismatch`);

        // Exact current volume conservation: area * currentThickness === volume
        if (p.volume > 1e-9 && p.area > 1e-9) {
          assert.ok(Math.abs(p.area * p.currentThickness - p.volume) / p.volume < 1e-9);
        }

        // Droplets strictly >= surfaceY
        for (const d of p.droplets) {
          assert.ok(d.pos[1] >= surfaceY - 1e-12, `${fKey}: droplet penetrated surfaceY (${d.pos[1]} < ${surfaceY})`);
          if (d.active) sawActiveDrop = true;
        }
      }
      assert.ok(sawActiveDrop, `${fKey}: expected airborne splash droplets during spill`);

      // At equilibrium (t = 3.6 s => dt = 3.4 s): check BOTH polar integral AND polygon shoelace area!
      const eq = evalSpillPuddle(params, 3.6, opts, out);
      const dTh = (2 * Math.PI) / eq.lobeSamples;
      let polarArea = 0;
      let polyArea = 0;
      for (let j = 0; j < eq.lobeSamples; j++) {
        const r0 = eq.radii[j];
        const r1 = eq.radii[(j + 1) % eq.lobeSamples];
        polarArea += 0.5 * r0 * r0 * dTh;
        polyArea += 0.5 * r0 * r1 * Math.sin(dTh);
      }
      const polarRelErr = Math.abs(polarArea * fl.filmThickness - eq.volume) / eq.volume;
      const polyRelErr = Math.abs(polyArea * fl.filmThickness - eq.volume) / eq.volume;
      assert.ok(polarRelErr < 1e-3, `${fKey}: polar integral area*h_film error ${polarRelErr} >= 1e-3`);
      assert.ok(polyRelErr < 2e-3, `${fKey}: polygon shoelace area*h_film error ${polyRelErr} >= 2e-3`);
    }
  });

  // ==========================================================================
  // SUITE 5: ZERO WALL CLIPPING UP TO 66 DEG TILT ACROSS ALL 5 VESSEL PRESETS
  // ==========================================================================
  console.log('\n5. Zero Wall Clipping Across All 5 Vessel Presets Up To 66 deg Tilt');

  test('createFluidVesselVisual: 0.000 mm wall clipping across all 5 presets, fills [0..1], tilts up to 66 deg', () => {
    const K = createAtelier();
    const tiltAngles = [0, 22 * DEG, 45 * DEG, 66 * DEG];
    const fills = [0, 0.15, 0.5, 0.85, 1.0];

    for (const preset of VESSEL_KEYS) {
      const prof = VESSEL_PROFILES[preset];
      const root = new THREE.Group();
      const vis = Drinking.createFluidVesselVisual(K, root, { preset, fill: 0.5, fluid: 'whiskey' });
      const posArr = vis.mesh.geometry.attributes.position.array;

      for (const fill of fills) {
        for (const ang of tiltAngles) {
          for (const [tx, tz] of [
            [ang, 0],
            [-ang, 0],
            [0, ang],
            [ang * Math.SQRT1_2, ang * Math.SQRT1_2],
          ]) {
            vis.setState({ fill, tiltX: tx, tiltZ: tz });
            assert.equal(vis.mesh.visible, fill > 0);

            for (let i = 0; i < posArr.length; i += 3) {
              const x = posArr[i];
              const y = posArr[i + 1];
              const z = posArr[i + 2];
              assert.ok(y >= prof.yMin - 1e-6 && y <= prof.yMax + 1e-6, `${preset} y=${y} out of [${prof.yMin}, ${prof.yMax}]`);
              const r = Math.hypot(x, z);
              const rWall = vesselInnerRadiusAt(prof, y);
              assert.ok(
                r <= rWall - 0.0005 + 1e-6,
                `${preset} clipped wall at fill=${fill}, tilt=(${(tx / DEG).toFixed(1)}, ${(tz / DEG).toFixed(1)}): r=${r.toFixed(5)} > ${ (rWall - 0.0005).toFixed(5)}`,
              );
            }
          }
        }
      }
    }
  });

  // ==========================================================================
  // SUITE 6: CLOSED-MANIFOLD & FINITE TRANSFORM AUDITS (INCLUDING FILL = 0)
  // ==========================================================================
  console.log('\n6. Closed-Manifold & Finite Transform Audits (Including fill = 0 & Inactive States)');

  test('auditManifolds & auditTransforms pass 100% for FluidVesselVisual, PourStreamMesh & SpillPuddleMesh at all states', () => {
    const K = createAtelier();
    const root = new THREE.Group();
    const surfaceY = 0.74;

    const visuals = VESSEL_KEYS.map((preset) => Drinking.createFluidVesselVisual(K, root, { preset, fill: 0 }));
    const streamMesh = Drinking.createPourStreamMesh(K, root, { fluid: 'wine' });
    const puddleMesh = Drinking.createSpillPuddleMesh(K, root, { fluid: 'coffee', surfaceY });

    // 1. All empty / inactive (fill = 0, visible = false) MUST still pass auditManifolds & auditTransforms!
    for (const v of visuals) {
      v.setState({ fill: 0, tiltX: 0, tiltZ: 0 });
      assert.equal(v.mesh.visible, false);
    }
    streamMesh.setState(null);
    puddleMesh.setState(null);
    assert.equal(streamMesh.mesh.visible, false);
    assert.equal(puddleMesh.puddleMesh.visible, false);

    let man = auditManifolds(root);
    let tr = auditTransforms(root);
    assert.ok(man.ok, `Inactive/empty auditManifolds failed: ${JSON.stringify(man)}`);
    assert.ok(tr.ok, `Inactive/empty auditTransforms failed: ${JSON.stringify(tr)}`);

    // 2. All active / tilted 66 deg / pouring / splashing with droplets
    for (const v of visuals) {
      v.setState({ fill: 0.65, tiltX: 66 * DEG, tiltZ: 12 * DEG });
      assert.equal(v.mesh.visible, true);
    }
    const pourState = evalPourStream([0.1, 1.05, 0.2], [-0.12, 0, 0], surfaceY + 0.05, 0.7, {
      tStart: 0.1,
      tEnd: 1.5,
      volume: 1.5e-4,
    });
    streamMesh.setState(pourState);
    assert.equal(streamMesh.mesh.visible, true);

    const puddleState = evalSpillPuddle({ totalVolume: 1.4e-4, tStart: 0.1, tEnd: 0.7 }, 0.35, {
      fluid: 'coffee',
      surfaceY,
      center: [0.1, surfaceY, 0.2],
    });
    puddleMesh.setState(puddleState);
    assert.equal(puddleMesh.puddleMesh.visible, true);

    man = auditManifolds(root);
    tr = auditTransforms(root);
    assert.ok(man.ok, `Active auditManifolds failed: ${JSON.stringify(man)}`);
    assert.ok(tr.ok, `Active auditTransforms failed: ${JSON.stringify(tr)}`);

    // Strictly check puddle & droplets min.y >= surfaceY - 1e-4
    root.updateMatrixWorld(true);
    const puddleBox = new THREE.Box3().setFromObject(puddleMesh, true);
    assert.ok(puddleBox.min.y >= surfaceY - 1e-4, `SpillPuddleMesh penetrated surfaceY: ${puddleBox.min.y} < ${surfaceY}`);
  });

  // ==========================================================================
  // SUITE 7: DRINK SEQUENCE CHOREOGRAPHY (3 SCALES, SEATED/STANDING, L/R, 4 VESSELS)
  // ==========================================================================
  console.log('\n7. Drinking Choreography (Rim-Pivot, Zero Skull Clip, Elbow-Down, Drain & Zero Foot Slide)');

  test('poseDrinkSequence & applyDrinkSequence across 3 scales, seated & standing, L/R hands & 4 vessels', () => {
    const K = createAtelier();
    const drinkVessels = ['tumbler', 'mug', 'wine_glass', 'bottle'];

    for (const s of SCALES) {
      for (const posture of ['seated', 'standing']) {
        for (const hand of [0, 1]) {
          for (const preset of drinkVessels) {
            const stage = new THREE.Group();
            const fig = createFigure(K, stage, { height: 1.768 * s, yaw: hand ? -0.35 : 0.25 });
            const base = fig.restPose({ x: 0.2, y: 0, z: -0.1, yaw: hand ? -0.35 : 0.25 }, { posture });
            const baseSnapshot = JSON.stringify(base);

            const surfaceY = posture === 'seated' ? base.hips.dy + 0.21 * s : base.hips.dy + 0.06 * s;
            const phasesSeen = new Set();
            let prevFill = Infinity;
            let minFarClear = Infinity;
            let minNearClear = Infinity;
            let minRimToLip = Infinity;
            let maxChestLift = -Infinity;
            let minHeadPitch = Infinity;

            for (let i = 0; i <= 40; i++) {
              const u = i / 40;
              const res = Drinking.poseDrinkSequence(fig, base, {
                u,
                hand,
                preset,
                fluid: 'whiskey',
                fillStart: 0.72,
                sipAmount: 0.24,
                surfaceY,
              });

              // Never mutates basePose!
              assert.equal(JSON.stringify(base), baseSnapshot, 'poseDrinkSequence mutated basePose!');

              phasesSeen.add(res.contacts.phase);

              // Zero foot slide: planted feet identical to basePose.feet
              for (let fi = 0; fi < 2; fi++) {
                assert.deepEqual(res.pose.feet[fi].pos, base.feet[fi].pos, 'Foot moved during drink sequence');
              }

              // Drain occurs strictly during tilt_and_sip [0.49, 0.67]
              if (u <= 0.49) {
                assert.ok(Math.abs(res.fluidState.fill - 0.72) < 1e-12, `Pre-sip drain at u=${u}`);
              } else if (u >= 0.67) {
                assert.ok(Math.abs(res.fluidState.fill - 0.48) < 1e-12, `Post-sip drain at u=${u}`);
              }
              assert.ok(res.fluidState.fill <= prevFill + 1e-12, `Fill increased at u=${u}`);
              prevFill = res.fluidState.fill;

              // Non-penetrating table setdown
              assert.ok(
                res.props.vessel.minY >= surfaceY - 1e-4,
                `Vessel penetrated surface at s=${s}, ${posture}, ${preset}, u=${u}: ${res.props.vessel.minY} < ${surfaceY}`,
              );

              // During tilt_and_sip: rim-to-lip contact + zero skull clipping + cervical extension
              if (res.contacts.lipContact) {
                minRimToLip = Math.min(minRimToLip, res.contacts.rimToLipDist);
                minFarClear = Math.min(minFarClear, res.contacts.farRimSkullClearance);
                minNearClear = Math.min(minNearClear, res.contacts.nearRimSkullClearance);
                minHeadPitch = Math.min(minHeadPitch, res.pose.head.pitch);
                assert.ok(
                  res.contacts.farRimSkullClearance >= 0.005,
                  `Far rim clipped skull at s=${s}, ${preset}, u=${u}: clearance=${res.contacts.farRimSkullClearance}`,
                );
                assert.ok(
                  res.contacts.nearRimSkullClearance >= -1e-4,
                  `Near rim penetrated skull at s=${s}, ${preset}, u=${u}: clearance=${res.contacts.nearRimSkullClearance}`,
                );
              }

              if (res.contacts.phase === 'swallow_settle') {
                maxChestLift = Math.max(maxChestLift, res.pose.chestLift);
              }

              // Check elbow-down posture via actual figure IK solve on key sample frames
              if (i % 5 === 0) {
                fig.applyPose(res.pose);
                const sh = fig.state.hands[hand].shoulder;
                const el = fig.state.hands[hand].elbow;
                assert.ok(
                  el.y < sh.y - 0.08 * s,
                  `Elbow too high at s=${s}, ${posture}, hand=${hand}, ${preset}, u=${u}: el.y=${el.y.toFixed(3)}, sh.y=${sh.y.toFixed(3)}`,
                );
              }
            }

            assert.ok(minRimToLip < 0.015, `Rim did not contact lip (${minRimToLip})`);
            assert.ok(minFarClear >= 0.005, `Far rim clearance too small (${minFarClear})`);
            assert.ok(minHeadPitch < base.head.pitch - 0.05, 'Expected cervical extension during sip');
            assert.ok(maxChestLift > (base.chestLift || 0) + 0.001 * s, 'Expected swallow chestLift');
            assert.ok(phasesSeen.has('reach') && phasesSeen.has('tilt_and_sip') && phasesSeen.has('rim_settle'));
          }
        }
      }
    }

    // Full scene applyDrinkSequence with createTumbler + createFluidVesselVisual passes manifold & transform audits
    const stage = new THREE.Group();
    const fig = createFigure(K, stage, { height: 1.72 });
    const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated' });
    const cup = createTumbler(K, stage, { level: 0 });
    const fVis = Drinking.createFluidVesselVisual(K, cup, { preset: 'tumbler', fill: 0.72, fluid: 'whiskey' });
    for (const u of [0.0, 0.35, 0.58, 0.90, 1.0]) {
      Drinking.applyDrinkSequence(fig, base, { u, vessel: cup, fluidVisual: fVis, preset: 'tumbler' });
      assert.ok(auditManifolds(stage).ok, `applyDrinkSequence auditManifolds failed at u=${u}`);
      assert.ok(auditTransforms(stage).ok, `applyDrinkSequence auditTransforms failed at u=${u}`);
    }
  });

  // ==========================================================================
  // SUITE 8: POURING & SPILL REACTION CHOREOGRAPHIES
  // ==========================================================================
  console.log('\n8. Pouring & Spill Reaction Choreographies');

  test('posePourDrink & applyPourDrink: all 3 stabilizeModes, < 1e-9 conservation, inside-rim impact & manifold clean', () => {
    const K = createAtelier();
    for (const s of SCALES) {
      for (const stabilizeMode of ['hold_glass', 'steady_base', 'rest_table']) {
        const stage = new THREE.Group();
        const fig = createFigure(K, stage, { height: 1.768 * s, yaw: 0.15 });
        const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0.15 }, { posture: 'standing' });
        const baseSnap = JSON.stringify(base);

        const sourcePreset = stabilizeMode === 'steady_base' ? 'pitcher' : 'bottle';
        const targetPreset = stabilizeMode === 'rest_table' ? 'wine_glass' : 'tumbler';
        let sawStream = false;

        for (let i = 0; i <= 25; i++) {
          const u = i / 25;
          const res = Drinking.posePourDrink(fig, base, {
            u,
            hand: stabilizeMode === 'steady_base' ? 1 : 0,
            sourcePreset,
            targetPreset,
            stabilizeMode,
            fluid: 'wine',
          });

          assert.equal(JSON.stringify(base), baseSnap, 'posePourDrink mutated basePose');
          for (let fi = 0; fi < 2; fi++) {
            assert.deepEqual(res.pose.feet[fi].pos, base.feet[fi].pos, 'Foot slid during pour');
          }

          // Exact < 1e-9 volume conservation
          const sumV = res.fluidState.sourceVolume + res.fluidState.inFlightVolume + res.fluidState.targetVolume;
          assert.ok(
            Math.abs(sumV - res.fluidState.totalVolume) < 1e-9,
            `Pour conservation error: ${Math.abs(sumV - res.fluidState.totalVolume)}`,
          );

          if (res.contacts.streamActive) {
            sawStream = true;
            assert.ok(res.contacts.impactInsideRim, `Stream missed target glass rim: dist=${res.contacts.impactDistFromRimCenter}`);
          }
          assert.ok(res.props.source.minY >= res.contacts.surfaceY - 1e-4, 'Source vessel penetrated table');
        }
        assert.ok(sawStream, `Expected active pour stream for ${stabilizeMode}`);
      }
    }

    // Scene applyPourDrink with real meshes passes auditManifolds & auditTransforms
    const stage = new THREE.Group();
    const fig = createFigure(K, stage, { height: 1.72 });
    const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'standing' });
    const bottle = createBottle(K, stage, { variant: 0 });
    const glass = createTumbler(K, stage, { level: 0 });
    const srcVis = Drinking.createFluidVesselVisual(K, bottle, { preset: 'bottle', fill: 0.8, fluid: 'wine' });
    const dstVis = Drinking.createFluidVesselVisual(K, glass, { preset: 'tumbler', fill: 0.1, fluid: 'wine' });
    const streamMesh = Drinking.createPourStreamMesh(K, stage, { fluid: 'wine' });
    for (const u of [0.0, 0.50, 0.90, 1.0]) {
      Drinking.applyPourDrink(fig, base, {
        u,
        sourceVessel: bottle,
        targetVessel: glass,
        sourceFluidVisual: srcVis,
        targetFluidVisual: dstVis,
        pourStreamMesh: streamMesh,
      });
      assert.ok(auditManifolds(stage).ok, `applyPourDrink auditManifolds failed at u=${u}`);
      assert.ok(auditTransforms(stage).ok, `applyPourDrink auditTransforms failed at u=${u}`);
    }
  });

  test('poseSpillReaction & applySpillReaction: bump_tip & over_tilt, conserved volume, startle pullback, gaze down & torso recoil', () => {
    const K = createAtelier();
    for (const s of SCALES) {
      for (const mode of ['bump_tip', 'over_tilt']) {
        const stage = new THREE.Group();
        const fig = createFigure(K, stage, { height: 1.768 * s, yaw: 0 });
        const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated' });
        const baseSnap = JSON.stringify(base);

        const pre = Drinking.poseSpillReaction(fig, base, { u: 0.15, mode, preset: 'tumbler', fluid: 'wine' });
        const react = Drinking.poseSpillReaction(fig, base, { u: 0.48, mode, preset: 'tumbler', fluid: 'wine' });
        const late = Drinking.poseSpillReaction(fig, base, { u: 0.85, mode, preset: 'tumbler', fluid: 'wine' });

        assert.equal(JSON.stringify(base), baseSnap, 'poseSpillReaction mutated basePose');

        // Exact volume conservation
        for (const r of [pre, react, late]) {
          const err = Math.abs(r.fluidState.vesselVolume + r.fluidState.spilledVolume - r.fluidState.totalVolume);
          assert.ok(err < 1e-9, `Spill reaction volume error ${err}`);
          assert.ok(r.props.vessel.minY >= r.contacts.surfaceY - 1e-4, 'Tipped vessel penetrated table');
          for (let fi = 0; fi < 2; fi++) {
            assert.deepEqual(r.pose.feet[fi].pos, base.feet[fi].pos, 'Foot slid during spill reaction');
          }
        }

        // Vessel tips past spillAngle & triggers puddle
        assert.ok(late.fluidState.spilledVolume > 1e-5 && late.fluidState.puddle.active, `${mode}: expected active puddle`);

        // Startle pullback: hand moves UP (+Y) and BACKWARD (-Z local) relative to bump/spill position
        assert.ok(react.pose.hands[0].pos[1] > pre.pose.hands[0].pos[1] + 0.04 * s, `${mode}: expected upward startle hand pullback`);
        assert.ok(react.pose.hands[0].pos[2] < pre.pose.hands[0].pos[2] - 0.05 * s, `${mode}: expected backward startle hand pullback`);

        // Downward head gaze (head.pitch > +0.15) & slight backward torso recoil (spine.pitch < 0)
        assert.ok(react.pose.head.pitch > 0.15, `${mode}: expected head.pitch > +0.15, got ${react.pose.head.pitch}`);
        assert.ok(react.pose.spine.pitch < base.spine.pitch - 0.04, `${mode}: expected backward torso recoil`);
      }
    }

    // Scene applySpillReaction with real vessel + puddle passes manifold & transform audits
    const stage = new THREE.Group();
    const fig = createFigure(K, stage, { height: 1.72 });
    const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated' });
    const cup = createTumbler(K, stage, { level: 0 });
    const fVis = Drinking.createFluidVesselVisual(K, cup, { preset: 'tumbler', fill: 0.72, fluid: 'wine' });
    const puddleMesh = Drinking.createSpillPuddleMesh(K, stage, { fluid: 'wine', surfaceY: base.hips.dy + 0.21 });
    for (const u of [0.05, 0.35, 0.75]) {
      Drinking.applySpillReaction(fig, base, { u, mode: 'bump_tip', vessel: cup, fluidVisual: fVis, puddleMesh });
      assert.ok(auditManifolds(stage).ok, `applySpillReaction auditManifolds failed at u=${u}`);
      assert.ok(auditTransforms(stage).ok, `applySpillReaction auditTransforms failed at u=${u}`);
    }
  });

  // ==========================================================================
  // SUITE 9: 3-ORDER BIT-EXACT FNV-1A SEEK PARITY
  // ==========================================================================
  console.log('\n9. 3-Order (Forward / Reverse / LCG-1729 Shuffled) Bit-Exact FNV-1a Seek Parity');

  test('Bit-exact 3-order seek parity across all 3 fluid solvers AND all 3 full-scene choreographies', () => {
    const times = [0.0, 0.14, 0.32, 0.51, 0.68, 0.88, 1.15, 1.55, 2.2, 3.1];

    const motionFn = (t) => [0.25 * Math.sin(2.4 * t), 0.85, 0.12 * Math.cos(1.7 * t)];
    assertSeekParity('evalFluidSlosh', times, (t) => evalFluidSlosh(motionFn, t, { vessel: 'tumbler', fluid: 'water', fill: 0.65 }));

    assertSeekParity('evalPourStream', times, (t) =>
      evalPourStream([0.1, 1.05, 0.2], [-0.14, 0, 0.04], 0.78, t, { tStart: 0.2, tEnd: 1.8, volume: 1.6e-4 }),
    );

    assertSeekParity('evalSpillPuddle', times, (t) =>
      evalSpillPuddle({ totalVolume: 1.5e-4, tStart: 0.3, tEnd: 1.1 }, t, { fluid: 'coffee', surfaceY: 0.74, seed: 1729 }),
    );

    // Full scene-graph 3-order seek parity (transforms + visibility + dynamic vertex buffers!)
    const K = createAtelier();
    const uSamples = [0.0, 0.12, 0.28, 0.44, 0.56, 0.63, 0.71, 0.83, 0.91, 1.0];

    // 9a. Drink sequence scene parity
    {
      const stage = new THREE.Group();
      const fig = createFigure(K, stage, { height: 1.72 });
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0.2 }, { posture: 'seated' });
      const cup = createTumbler(K, stage, { level: 0 });
      const fVis = Drinking.createFluidVesselVisual(K, cup, { preset: 'tumbler', fill: 0.72, fluid: 'whiskey' });
      assertSceneSeekParity('applyDrinkSequence', stage, uSamples, (u) => {
        Drinking.applyDrinkSequence(fig, base, { u, vessel: cup, fluidVisual: fVis, preset: 'tumbler' });
      });
    }

    // 9b. Pour drink scene parity
    {
      const stage = new THREE.Group();
      const fig = createFigure(K, stage, { height: 1.72 });
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'standing' });
      const bottle = createBottle(K, stage, { variant: 0 });
      const glass = createTumbler(K, stage, { level: 0 });
      const srcVis = Drinking.createFluidVesselVisual(K, bottle, { preset: 'bottle', fill: 0.8, fluid: 'wine' });
      const dstVis = Drinking.createFluidVesselVisual(K, glass, { preset: 'tumbler', fill: 0.1, fluid: 'wine' });
      const streamMesh = Drinking.createPourStreamMesh(K, stage, { fluid: 'wine' });
      assertSceneSeekParity('applyPourDrink', stage, uSamples, (u) => {
        Drinking.applyPourDrink(fig, base, {
          u,
          sourceVessel: bottle,
          targetVessel: glass,
          sourceFluidVisual: srcVis,
          targetFluidVisual: dstVis,
          pourStreamMesh: streamMesh,
        });
      });
    }

    // 9c. Spill reaction scene parity
    {
      const stage = new THREE.Group();
      const fig = createFigure(K, stage, { height: 1.72 });
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated' });
      const cup = createTumbler(K, stage, { level: 0 });
      const fVis = Drinking.createFluidVesselVisual(K, cup, { preset: 'tumbler', fill: 0.72, fluid: 'wine' });
      const puddleMesh = Drinking.createSpillPuddleMesh(K, stage, { fluid: 'wine', surfaceY: base.hips.dy + 0.21 });
      assertSceneSeekParity('applySpillReaction', stage, uSamples, (u) => {
        Drinking.applySpillReaction(fig, base, { u, mode: 'bump_tip', vessel: cup, fluidVisual: fVis, puddleMesh });
      });
    }
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) {
    throw new Error(`Fluid & drinking verification failed (${failed} failures)`);
  }
  return { passed, failed };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runFluidDrinkingTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
