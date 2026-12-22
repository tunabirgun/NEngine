#!/usr/bin/env node
/**
 * NEngine Vessels, Chandeliers, Hanging Lights & Candle Holders Verification Suite
 *
 *   1. Variant rows: schema, citations, eras, cultures, frozen tables, routes and lazy subpaths
 *   2. Full catalog sweep across 3 conditions (21 vessels + stand, 16 hanging lights, 7 candle
 *      holders): physical plausibility, manifolds, transforms, spatial audit, and lighting audit
 *   3. Capacity from inner profile across 3 vessel sizes and 3 forms
 *   4. Liquid free surface: stays horizontal and conserves volume at 3 tilts, pours past brim,
 *      couples to slosh, and keeps 3-order seek parity
 *   5. Botanical stem arrangements: rim contact, shifted CoM/stability, wind input, and safe
 *      placement on tables, pedestals, and niches
 *   6. Compound pendulum physics: period at 3 lengths, multi-minute persistence on heavy metal
 *      chandeliers, faster decay on paper lanterns, disturbances, wind input, lowering, drops,
 *      ceiling/vault fitting, and 3-order seek parity
 *   7. Aggregated emitters & candle holders: 3 multi-candle chandeliers within fixed pool budget,
 *      lighting/extinguishing sequences, real candle burn shortening, ember anchor tracking,
 *      flame coupling, and burnout seek parity
 *   8. Synthetic negative controls for every gate (hand-damped chandelier, wrong period,
 *      electric light in medieval room, top-heavy arrangement, standless pointed amphora,
 *      bad source flux/kelvin, un-pooled light budget overflow)
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as NEngine from '../src/index.js';
import { THREE, createAtelier, createEmitterPool, createExposure, evalFlicker } from '../src/core/index.js';
import * as L from '../src/library/index.js';
import * as V from '../src/validation/index.js';

const DEG = Math.PI / 180;
const CONDITIONS = [
  { theme: 'night_study', yaw: 0, scale: 1.0 },
  { theme: 'archival_paper', yaw: Math.PI / 2, scale: 1.04 },
  { theme: 'night_study', yaw: -0.63, scale: 0.96 },
];

let passed = 0;
const ok = (value, message) => { assert.ok(value, message); passed++; };
const equal = (a, b, message) => { assert.deepEqual(a, b, message); passed++; };
const near = (a, b, tol, message) => {
  assert.ok(Math.abs(a - b) <= tol, `${message}: ${a} is not within ${tol} of ${b}`);
  passed++;
};
const throws = (fn, pattern, message) => { assert.throws(fn, pattern, message); passed++; };
const found = (report, code, subcode) =>
  report.violations.some((v) => v.code === code && (subcode === undefined || v.subcode === subcode));
const tell = (report) =>
  report.violations.map((v) => `${v.code}/${v.subcode ?? ''} ${v.message ?? JSON.stringify(v)}`).join(' | ');

function stage({ yaw = 0 } = {}) {
  const root = new THREE.Group();
  const spot = new THREE.Group();
  spot.position.set(0.6, 0, -0.4);
  spot.rotation.y = yaw;
  root.add(spot);
  V.tagSurface(root, { id: 'Floor', type: 'floor', topY: 0, rect: { minX: -8, maxX: 8, minZ: -8, maxZ: 8 }, edges: {} });
  return { root, spot };
}

function signature(root) {
  root.updateMatrixWorld(true);
  const digest = V.createDigest();
  digest.mixBytes(V.computeSceneSignature(root));
  root.traverse((o) => {
    digest.mix(o.visible ? 1 : 0);
    if (!o.isMesh) return;
    if (o.material?.emissive) {
      digest.mix(o.material.emissive.r);
      digest.mix(o.material.emissive.g);
      digest.mix(o.material.emissive.b);
      digest.mix(o.material.emissiveIntensity ?? 0);
    }
    digest.mix(Number.isFinite(o.geometry.drawRange.count) ? o.geometry.drawRange.count : -1);
  });
  return digest.hex();
}

function seekSafe(root, drive, steps, label) {
  const frames = Array.from({ length: steps + 1 }, (_, i) => i);
  const run = (order) => {
    const out = [];
    for (const i of order) {
      drive(i / steps, i);
      out[i] = signature(root);
    }
    return out;
  };
  const forward = run(frames);
  equal(run(frames.slice().reverse()), forward, `${label}: reverse matches forward`);
  equal(run(V.shuffled(frames, 1729)), forward, `${label}: shuffled matches forward`);
  return new Set(forward).size;
}

// ── 1. Variant rows, citations, routes & lazy subpaths ──────────────────────

async function testRowsAndRoutes() {
  ok(L.VESSEL_KEYS.length >= 16, `${L.VESSEL_KEYS.length} vessel variants (>= 16)`);
  ok(L.HANGING_LIGHT_KEYS.length >= 12, `${L.HANGING_LIGHT_KEYS.length} hanging light variants (>= 12)`);
  ok(L.CANDLE_HOLDER_KEYS.length >= 6, `${L.CANDLE_HOLDER_KEYS.length} candle holder variants (>= 6)`);

  const tables = [
    [L.VESSEL_VARIANTS, L.VESSEL_SOURCES],
    [L.HANGING_LIGHT_VARIANTS, L.LIGHT_FIXTURE_SOURCES],
    [L.CANDLE_HOLDER_VARIANTS, L.CANDLE_HOLDER_SOURCES],
  ];
  for (const [table, sources] of tables) {
    ok(Object.isFrozen(table) && Object.isFrozen(sources), 'variant and source tables are frozen');
    const rows = Object.values(table);
    for (const row of rows) {
      const res = L.validateVariant(row, { sources });
      assert.ok(res.ok, `${row.id}: ${res.errors.join('; ')}`);
      assert.ok(typeof L[row.factory] === 'function', `${row.id}: factory ${row.factory} is exported`);
      passed++;
    }
    for (const [key, citation] of Object.entries(sources)) {
      assert.ok(
        typeof citation === 'string' && citation.length > 15 && !/\/(Users|home|private|var)\/|https?:|file:|\.md\b/.test(citation),
        `${key}: clean citation`,
      );
      assert.ok(rows.some((r) => [...r.src, r.dims.src, r.mass.src].includes(key)), `${key} is cited by a row`);
      passed++;
    }
  }

  ok(Object.isFrozen(L.VESSEL_CATALOG) && Object.isFrozen(L.HANGING_LIGHT_CATALOG) && Object.isFrozen(L.CANDLE_HOLDER_CATALOG), 'catalog tables frozen');
  ok(NEngine.resolveCatalog('library/vessel/createVessel') === L.createVessel, 'vessel catalog route');
  ok(NEngine.resolveCatalog('library/hanging_light/createHangingLight') === L.createHangingLight, 'hanging light catalog route');
  ok(NEngine.resolveCatalog('library/candle_holder/createCandleHolder') === L.createCandleHolder, 'candle holder catalog route');
  const lazy = await NEngine.loadCatalogs(['library/vessels', 'library/hanging_lights']);
  ok(lazy['library/vessels'].VESSEL_VARIANTS === L.VESSEL_VARIANTS, 'lazy library/vessels subpath');
  ok(lazy['library/hanging_lights'].HANGING_LIGHT_VARIANTS === L.HANGING_LIGHT_VARIANTS, 'lazy library/hanging_lights subpath');

  const K = createAtelier();
  throws(() => L.createVessel(K, null, { variant: 'grail' }), RangeError, 'unknown vessel throws');
  throws(() => L.createHangingLight(K, null, { variant: 'neon_halo' }), RangeError, 'unknown hanging light throws');
  throws(() => L.createCandleHolder(K, null, { variant: 'menorah_99' }), RangeError, 'unknown candle holder throws');
}

// ── 2. Full 3-condition catalog sweep ───────────────────────────────────────

function testCatalogSweep() {
  for (const [ci, cond] of CONDITIONS.entries()) {
    const K = createAtelier(cond.theme);

    for (const key of L.VESSEL_KEYS) {
      const { root, spot } = stage(cond);
      const row = L.VESSEL_VARIANTS[`vessel.${key}`];
      const h = row.dims.h * cond.scale;
      const vessel = L.createVessel(K, spot, { variant: key, height: h, name: `V_${key}` });
      const phys = V.auditPhysicalPlausibility(root);
      assert.ok(phys.ok, `vessel ${key} cond ${ci}: ${tell(phys)}`);
      const man = V.auditManifolds(root);
      assert.ok(man.ok && man.checked > 0, `vessel ${key} manifolds`);
      assert.ok(V.auditTransforms(root).ok, `vessel ${key} transforms`);
      const spat = V.auditSceneSpatial(root, { requireFloor: true });
      assert.ok(spat.ok, `vessel ${key} spatial: ${tell(spat)}`);
      const anchors = L.anchorsOf(vessel);
      assert.ok(anchors?.vessel && anchors?.grips?.length >= 1, `vessel ${key} has vessel and grip anchors`);
      passed++;
    }

    for (const key of L.HANGING_LIGHT_KEYS) {
      const { root, spot } = stage(cond);
      const row = L.HANGING_LIGHT_VARIANTS[`chandelier.${key}`];
      const drop = Math.max(row.dims.h + 0.12, (key === 'led_ring' ? 1.3 : row.dims.h + 0.55) * cond.scale);
      const fixture = L.createHangingLight(K, spot, { variant: key, y: Math.max(3.6, drop + 1.2), drop, name: `H_${key}` });
      const era = row.eraEnd === null ? Math.max(row.eraStart, 2020) : Math.round((row.eraStart + row.eraEnd) / 2);
      const phys = V.auditPhysicalPlausibility(root);
      assert.ok(phys.ok, `hanging ${key} cond ${ci}: ${tell(phys)}`);
      const man = V.auditManifolds(root);
      assert.ok(man.ok && man.checked > 0, `hanging ${key} manifolds`);
      assert.ok(V.auditTransforms(root).ok, `hanging ${key} transforms`);
      const spat = V.auditSceneSpatial(root, { requireFloor: true });
      assert.ok(spat.ok, `hanging ${key} spatial: ${tell(spat)}`);
      const light = V.auditLighting({ root, year: era });
      assert.ok(light.ok, `hanging ${key} lighting (${era}): ${tell(light)}`);
      const susp = L.anchorsOf(fixture)?.suspension;
      assert.ok(susp && susp.length > 0 && susp.zeta > 0, `hanging ${key} suspension anchor`);
      passed++;
    }

    for (const key of L.CANDLE_HOLDER_KEYS) {
      const { root, spot } = stage(cond);
      const row = L.CANDLE_HOLDER_VARIANTS[`lamp.${key}`];
      const holder = L.createCandleHolder(K, spot, { variant: key, y: key === 'wall_sconce' ? 1.6 : 0, name: `C_${key}` });
      const era = row.eraEnd === null ? Math.max(row.eraStart, 1850) : Math.round((row.eraStart + row.eraEnd) / 2);
      const phys = V.auditPhysicalPlausibility(root);
      assert.ok(phys.ok, `holder ${key} cond ${ci}: ${tell(phys)}`);
      const man = V.auditManifolds(root);
      assert.ok(man.ok && man.checked > 0, `holder ${key} manifolds`);
      assert.ok(V.auditTransforms(root).ok, `holder ${key} transforms`);
      const spat = V.auditSceneSpatial(root, { requireFloor: true });
      assert.ok(spat.ok, `holder ${key} spatial: ${tell(spat)}`);
      const light = V.auditLighting({ root, year: era });
      assert.ok(light.ok, `holder ${key} lighting (${era}): ${tell(light)}`);
      const anchors = L.anchorsOf(holder);
      assert.ok(anchors?.ember && (key === 'wall_sconce' || anchors?.grips?.length >= 1), `holder ${key} anchors`);
      passed++;
    }
  }

  // Historical edge cases: Panathenaic ~11 deg tip, lidded Panathenaic, leaning pointed amphora, flat moon flask.
  const K = createAtelier('night_study');
  {
    const { root, spot } = stage();
    const pan = L.createVessel(K, spot, { variant: 'amphora_panathenaic', name: 'Pan' });
    const tipDeg = L.vesselStability(pan).angle / DEG;
    ok(tipDeg >= 10 && tipDeg <= 12.2, `Panathenaic amphora tips near 11 deg (${tipDeg.toFixed(2)} deg)`);

    const lidded = L.createVessel(K, spot, { variant: 'amphora_panathenaic', lid: true, x: 1.0, name: 'PanLid' });
    ok(V.auditManifolds(lidded).ok && new THREE.Box3().setFromObject(lidded).max.y > 0.84, 'lidded Panathenaic reaches ~0.86 m as closed manifold');

    const leaning = L.createVessel(K, spot, { variant: 'amphora_transport', rest: 'lean', x: 2.0, name: 'LeanAmp' });
    ok(leaning.userData.info.lean.wallZ < -0.1 && leaning.userData.info.lean.friction > 0.05 && leaning.userData.info.lean.friction < 0.35 && V.auditPhysicalPlausibility(leaning).ok, 'pointed amphora lean rest');

    const flask = L.createVessel(K, spot, { variant: 'moon_flask_qing', x: 3.0, name: 'Flask' });
    const flaskTip = L.tipAngle(flask.userData.nx.physics, flask.userData.info.baseHull, 0);
    ok(Math.abs(flaskTip.direction[1]) > Math.abs(flaskTip.direction[0]), 'flat moon flask tips front/back before sideways');
    ok(V.auditManifolds(root).ok, 'edge-case vessels are closed manifolds');
  }
}

// ── 3. Vessel capacity across 3 sizes ───────────────────────────────────────

function testCapacityAcrossSizes() {
  const K = createAtelier();
  const variants = ['meiping_yuan', 'krater_volute', 'cylinder_glass'];
  const scales = [0.75, 1.0, 1.3];
  for (const variant of variants) {
    const row = L.VESSEL_VARIANTS[`vessel.${variant}`];
    for (const s of scales) {
      const v = L.createVessel(K, null, { variant, height: row.dims.h * s, name: `Cap_${variant}_${s}` });
      const expected = row.capacity.value * s * s * s;
      const fromInfo = v.userData.info.capacity;
      const fromAnchor = L.anchorsOf(v).vessel.capacity;
      const fromProfile = L.liquidPart(v.userData.info.inner, 0).capacity;
      const fromSlices = L.sliceVessel(v.userData.info.inner).capacity;
      near(fromInfo / expected, 1, 0.03, `${variant} at ${s}x: info capacity vs scaled row`);
      near(fromAnchor / fromInfo, 1, 0.005, `${variant} at ${s}x: anchor capacity agrees`);
      near(fromProfile / fromInfo, 1, 0.005, `${variant} at ${s}x: liquidPart inner profile agrees`);
      ok(fromSlices <= fromInfo && fromSlices / fromInfo > 0.92, `${variant} at ${s}x: clearance-inset slice capacity`);
    }
  }
}

// ── 4. Liquid surface: level, volume conservation, spilling, slosh, parity ──

function testLiquidTiltAndVolume() {
  const K = createAtelier();
  const cases = [
    { variant: 'cylinder_glass', fill: 0.45, tilts: [10 * DEG, 22 * DEG, 34 * DEG] },
    { variant: 'meiping_yuan', fill: 0.72, tilts: [12 * DEG, 26 * DEG, 42 * DEG] },
    { variant: 'krater_volute', fill: 0.4, tilts: [8 * DEG, 18 * DEG, 28 * DEG] },
  ];
  const worldPt = new THREE.Vector3();

  for (const { variant, fill, tilts } of cases) {
    const root = new THREE.Group();
    const v = L.createVessel(K, root, { variant, content: { fill, fluid: 'water' }, name: `Liq_${variant}` });
    const baseCap = v.userData.api.liquidState().capacity;
    const targetVol = fill * baseCap;
    const brim = v.userData.info.pourAngle(fill);
    ok(brim > 0.15 && brim < 1.45, `${variant}: finite pourAngle (${(brim / DEG).toFixed(1)} deg)`);

    for (const tilt of tilts) {
      v.userData.api.setCarry(0, 0.2, 0, tilt, tilt * 0.35, 0.4);
      const st = v.userData.api.liquidState();
      if (tilt < brim - 0.04) {
        ok(!st.spilling && st.spilled < 1e-9, `${variant} at ${(tilt / DEG).toFixed(0)} deg does not spill`);
        near(st.volume / targetVol, 1, 0.005, `${variant} at ${(tilt / DEG).toFixed(0)} deg conserves volume`);
      } else {
        near((st.volume + st.spilled) / targetVol, 1, 0.005, `${variant} held + spilled conserves volume`);
      }
      // Verify the free-surface top vertices lie on a horizontal plane in world space.
      root.updateMatrixWorld(true);
      const mesh = v.userData.anchors.liquid;
      const pos = mesh.geometry.attributes.position;
      const stride = 17; // ROWS + 1
      let minY = Infinity;
      let maxY = -Infinity;
      for (let i = 0; i < 40; i++) {
        const idx = 2 + i * stride + 16;
        worldPt.fromBufferAttribute(pos, idx).applyMatrix4(mesh.matrixWorld);
        // Only wet surface points (above floor sliver) lie on the free surface plane.
        if (pos.getY(idx) > v.userData.info.floorY + 0.002) {
          minY = Math.min(minY, worldPt.y);
          maxY = Math.max(maxY, worldPt.y);
        }
      }
      ok(maxY - minY < 0.003, `${variant} at ${(tilt / DEG).toFixed(0)} deg free surface stays horizontal (spread ${((maxY - minY) * 1000).toFixed(2)} mm)`);
      ok(V.auditManifolds(mesh).ok, `${variant} liquid mesh stays closed manifold under tilt`);
    }

    // Past brim definitely spills.
    v.userData.api.setCarry(0, 0.3, 0, Math.min(1.44, brim + 0.15), 0, 0);
    const over = v.userData.api.liquidState();
    ok(over.spilling && over.spilled > 0 && over.volume < targetVol, `${variant} spills past pourAngle`);

    // Carrying slosh helper + zero-GC reusable out buffer.
    const sloshOut = [0, 0];
    const carryPath = (t, out) => { out.pos[0] = 0.25 * Math.sin(3.2 * t); out.pos[1] = 0.9; out.pos[2] = 0.1 * Math.cos(2.1 * t); return out; };
    v.userData.api.slosh(0.42, carryPath, sloshOut);
    ok(Number.isFinite(sloshOut[0]) && Number.isFinite(sloshOut[1]) && Math.hypot(sloshOut[0], sloshOut[1]) > 1e-4, `${variant} slosh reacts to carry acceleration`);
    v.userData.api.setCarry(0, 0.2, 0, 0.12, -0.05, 0);
    v.userData.api.setLiquid(fill, sloshOut[0], sloshOut[1]);

    // 3-order seek parity on tilt + slosh.
    const distinct = seekSafe(root, (u) => {
      const a = 0.05 + 0.45 * u;
      v.userData.api.slosh(u * 2, carryPath, sloshOut);
      v.userData.api.setCarry(0, 0.15, 0, a, -0.1 * u, 0.3 * u);
      v.userData.api.setLiquid(fill, sloshOut[0], sloshOut[1]);
    }, 10, `${variant} liquid seek parity`);
    ok(distinct > 5, `${variant} liquid really moves across steps`);
  }
}

// ── 5. Botanical stem arrangements & safe placement ─────────────────────────

function testArrangementsAndPlacement() {
  const K = createAtelier('night_study');
  const wind = (t, out) => { out[0] = 1.8 * Math.sin(1.7 * t); out[1] = 0; out[2] = 0.9 * Math.cos(1.1 * t); return out; };

  const recipes = [
    { variant: 'meiping_yuan', stems: [{ kind: 'olive', count: 3 }, { kind: 'lavender', count: 2 }] },
    { variant: 'krater_volute', stems: [{ kind: 'hydrangea', count: 2 }, { kind: 'rose', count: 3 }] },
    { variant: 'bottle_studio', stems: [{ kind: 'reed', count: 3 }, { kind: 'camellia', count: 1 }] },
  ];

  for (const { variant, stems } of recipes) {
    const { root, spot } = stage();
    const v = L.createVessel(K, spot, { variant, content: { fill: 0.45, fluid: 'water' }, name: `Arr_${variant}` });
    const before = L.vesselStability(v);
    const arr = L.arrangeStems(K, v, { stems, seed: 11, wind });
    const after = L.vesselStability(v);

    ok(arr.userData.info.mass > 0 && after.mass > before.mass, `${variant} arrangement adds real stem mass`);
    ok(after.com[1] > before.com[1], `${variant} arrangement shifts centre of mass upward`);
    ok(arr.userData.info.contacts.every((c) => c.touchY >= v.userData.info.floorY && c.exit[1] > v.userData.info.mouthY), `${variant} stems rest inside and exit over rim`);
    const phys = V.auditPhysicalPlausibility(root);
    ok(phys.ok, `${variant} arrangement passes physical plausibility (${tell(phys)})`);
    ok(V.auditManifolds(root).ok, `${variant} arrangement is closed outward manifold`);

    const distinct = seekSafe(root, (u) => arr.userData.api.setAir(u * 4), 8, `${variant} arrangement wind parity`);
    ok(distinct > 4, `${variant} stems sway cleanly under wind function`);
  }

  // Safe placement on furniture, pedestal, and enclosed bookcase niche.
  {
    const { root, spot } = stage();
    const table = L.createSeminarTable(K, spot, { name: 'Table', x: 0, z: 0 });
    const ped = L.createSpecimenPedestal(K, spot, { name: 'Ped', x: 2.0, z: 0 });
    const shelf = L.createBookcase(K, spot, { name: 'Bookcase', x: -2.2, z: 0 });

    const meiping = L.createVessel(K, null, { variant: 'meiping_yuan', name: 'OnTable' });
    L.placeVesselSafely(meiping, table, { u: 0.5, v: 0.5 });
    const iznik = L.createVessel(K, null, { variant: 'bottle_iznik', name: 'OnPed' });
    L.placeVesselSafely(iznik, ped, { u: 0.5, v: 0.5 });
    const bauhaus = L.createVessel(K, null, { variant: 'pot_bauhaus', name: 'InNiche' });
    L.placeVesselSafely(bauhaus, shelf, { u: 0.5, v: 0.5 });

    const spat = V.auditSceneSpatial(root, { requireFloor: true });
    ok(spat.ok, `placed vessels on table, pedestal, and bookcase pass spatial audit (${tell(spat)})`);

    // A tall amphora cannot fit inside a low bookcase bay or stand on a table in its floor stand.
    const tall = L.createVessel(K, null, { variant: 'amphora_panathenaic', name: 'TooTall' });
    throws(() => L.placeVesselSafely(tall, shelf, { u: 0.5, v: 0.5 }), /needs .* m but/, 'placeVesselSafely rejects vessel taller than niche');
    const pointed = L.createVessel(K, null, { variant: 'amphora_transport', name: 'Pointed' });
    throws(() => L.placeVesselSafely(pointed, table, { u: 0.5, v: 0.5 }), /stand or against a wall/, 'placeVesselSafely rejects pointed floor amphora on furniture');
  }
}

// ── 6. Pendulum physics, persistence, wind, lowering, drops & fitting ───────

function testPendulumAndFitting() {
  const K = createAtelier('night_study');

  // Compound-pendulum period matches theory at 3 distinct suspension lengths.
  for (const drop of [1.8, 2.8, 4.2]) {
    const { root, spot } = stage();
    const f = L.createHangingLight(K, spot, { variant: 'brass_ball', y: drop + 2.2, drop, name: `Pend_${drop}` });
    const plan = f.userData.api.planSwing({
      disturbances: [{ at: 0, kind: 'push', swing: 5 * DEG, duration: 0.15, toward: [1, 0] }],
      duration: 28,
    });
    const susp = L.anchorsOf(f).suspension;
    const expectedT = L.pendulumPeriod(susp.equivalentLength);
    near(plan.period / expectedT, 1, 0.01, `brass_ball at drop ${drop} m matches compound pendulum period`);

    // Audit live motion with `auditPendulumRate` starting after the push ends (t = 0.5 s).
    const rate = V.auditPendulumRate(root, {
      update: (t) => f.userData.api.poseSwing(plan, 0.5 + t),
      duration: 6 * expectedT,
    });
    ok(rate.ok, `brass_ball drop ${drop} m passes auditPendulumRate (${tell(rate)})`);
  }

  // Heavy metal chandeliers are nearly undamped and swing for minutes; paper lantern damps much faster.
  {
    const metal = L.createHangingLight(K, null, { variant: 'brass_ball', y: 4.5, drop: 3.0, name: 'MetalCh' });
    const iron = L.createHangingLight(K, null, { variant: 'iron_ring', y: 4.0, drop: 2.2, name: 'IronCh' });
    const paper = L.createHangingLight(K, null, { variant: 'paper_lantern', y: 3.5, drop: 1.8, name: 'PaperLt' });

    const zMetal = L.anchorsOf(metal).suspension.zeta;
    const zIron = L.anchorsOf(iron).suspension.zeta;
    const zPaper = L.anchorsOf(paper).suspension.zeta;
    ok(zMetal < 0.001 && zIron < 0.001, `heavy metal chandeliers barely damp (brass ${zMetal.toExponential(2)}, iron ${zIron.toExponential(2)})`);
    ok(zPaper > 5 * zMetal, `paper lantern damps far faster than heavy brass (${zPaper.toExponential(2)} vs ${zMetal.toExponential(2)})`);

    const push = [{ at: 0, kind: 'push', swing: 5 * DEG, duration: 0.12, toward: [1, 0] }];
    const pMetal = metal.userData.api.planSwing({ disturbances: push, duration: 15 });
    const pPaper = paper.userData.api.planSwing({ disturbances: push, duration: 15 });

    const maxPeakAround = (plan, centerT, span) => {
      const out = [0, 0];
      let best = 0;
      for (let t = centerT; t <= centerT + span; t += 0.04) {
        plan.sample(t, out);
        best = Math.max(best, Math.hypot(out[0], out[1]));
      }
      return best;
    };
    const m0 = maxPeakAround(pMetal, 1, 4);
    const m3min = maxPeakAround(pMetal, 180, 4);
    const l0 = maxPeakAround(pPaper, 1, 4);
    const l3min = maxPeakAround(pPaper, 180, 4);
    ok(m3min / m0 > 0.80, `pushed brass chandelier retains ${(100 * m3min / m0).toFixed(1)}% amplitude after 3 minutes`);
    ok(l3min / l0 < 0.35, `paper lantern decays to ${(100 * l3min / l0).toFixed(1)}% amplitude after 3 minutes`);
  }

  // Wind function input, door-slam gust, lowering chain, secondary crystal drops, and 3-order seek parity.
  {
    const { root, spot } = stage();
    const draught = (t, out) => { out[0] = 1.4 + 0.5 * Math.sin(0.9 * t); out[1] = 0; out[2] = 0.4; return out; };
    const crystal = L.createHangingLight(K, spot, { variant: 'cut_crystal', y: 4.5, drop: 2.6, lowering: 1.1, wind: draught, name: 'Crystal' });
    const plan = crystal.userData.api.planSwing({
      disturbances: [
        { at: 0.5, kind: 'push', swing: 4 * DEG, toward: [1, 0.2] },
        { at: 4.0, kind: 'gust', speed: 3.5, duration: 0.7, toward: [0, 1] },
      ],
      duration: 10,
    });
    ok(plan.peak > 3 * DEG && plan.peak < 0.35, `gust + push + wind produces realistic peak (${(plan.peak / DEG).toFixed(2)} deg)`);

    // Lowering chain moves fixture and updates link draw range; non-lowerable fixtures reject it.
    const yUp = crystal.userData.anchors.frame.position.y;
    crystal.userData.api.setLowered(1);
    const yDown = crystal.userData.anchors.frame.position.y;
    near(yUp - yDown, 1.1, 1e-6, 'setLowered(1) pays out 1.1 m of chain');
    crystal.userData.api.setLowered(0);
    throws(() => L.createHangingLight(K, null, { variant: 'gasolier', lowering: 0.5 }), /no lowering chain/, 'rigid gasolier rejects lowering');

    // Wind input passed at construction drives setTime(t) without extra args.
    const distinct = seekSafe(root, (u) => {
      const t = u * 8;
      crystal.userData.api.poseSwing(plan, t);
      crystal.userData.api.setLowered(0.5 * u);
      crystal.userData.api.setTime(t);
    }, 10, 'crystal chandelier swing + lower + wind seek parity');
    ok(distinct > 6, 'chandelier motion varies across frames');
  }

  // Air comes from the scene: a turned fixture, holder or vase leans the same way as a straight one.
  {
    const up = new THREE.Vector3();
    const toward = [0.6, 0.8];
    const wind = (t, out) => { out[0] = toward[0]; out[1] = 0; out[2] = toward[1]; return out; };
    const field = NEngine.kinematics.createWindField({ speed: 1.4, toward: Math.atan2(...toward) / DEG, gustiness: 0, fronts: [], roughness: 'open_sea' });
    for (const yaw of [0, Math.PI / 2, 2.4]) {
      const { spot } = stage({ yaw });
      const ring = L.createHangingLight(K, spot, { variant: 'iron_ring', y: 3.5, yaw: 0.3, wind, name: `Air_${yaw}` });
      const stick = L.createCandleHolder(K, spot, { variant: 'candlestick_baluster', yaw: -0.7, x: 1, wind: field, name: `AirStick_${yaw}` });
      for (const o of [ring, stick]) {
        o.userData.api.setTime(1);
        const e = o.userData.emitters[0];
        e.drive(evalFlicker(1, { ...e.flicker, draught: 0, modulation: 0 }), 1, null);
        o.updateMatrixWorld(true);
        up.set(0, 1, 0).transformDirection(o.userData.info.bank.flames[0].matrixWorld);
        near(Math.atan2(up.x, up.z), Math.atan2(...toward), 0.1, `${o.name} flames lean with the wind`);
        ok(Math.hypot(up.x, up.z) > 0.3, `${o.name} flames lean visibly`);
      }
      const lean = (options) => {
        const plan = ring.userData.api.planSwing(options);
        const from = new THREE.Vector3();
        const to = new THREE.Vector3();
        ring.userData.api.setSwing(0, 0);
        ring.userData.anchors.frame.getWorldPosition(from);
        ring.userData.api.poseSwing(plan, 1.0);
        ring.userData.anchors.frame.getWorldPosition(to);
        return to.sub(from);
      };
      const blown = lean({ wind: (t, out) => { out[0] = 6 * toward[0]; out[1] = 0; out[2] = 6 * toward[1]; return out; } });
      near(Math.atan2(blown.x, blown.z), Math.atan2(...toward), 0.02, `turned ${yaw.toFixed(1)} rad, a draught moves the ring downwind`);
      const pushed = lean({ wind: null, disturbances: [{ at: 0, kind: 'push', swing: 3 * DEG, toward }] });
      near(Math.atan2(pushed.x, pushed.z), Math.atan2(...toward), 0.02, `turned ${yaw.toFixed(1)} rad, a push swings the ring the way it goes`);
      const vase = L.createVessel(K, spot, { variant: 'meiping_yuan', x: -1, yaw: 0.9, name: `AirVase_${yaw}` });
      const stems = L.arrangeStems(K, vase, { stems: [{ kind: 'lavender', count: 4 }], seed: 5, wind: (t, out) => { out[0] = 3 * toward[0]; out[1] = 0; out[2] = 3 * toward[1]; return out; } });
      const tip = new THREE.Vector3();
      const mean = () => {
        const sum = new THREE.Vector3();
        stems.updateWorldMatrix(true, true);
        for (const s of stems.children) if (/\.stem\./.test(s.name)) sum.add(tip.set(0, 0.3, 0).applyMatrix4(s.matrixWorld));
        return sum;
      };
      const still = mean();
      const moved = new THREE.Vector3();
      for (let i = 0; i < 40; i++) { stems.userData.api.setAir(i * 0.37); moved.add(mean().sub(still)); }
      ok((moved.x * toward[0] + moved.z * toward[1]) / Math.hypot(moved.x, moved.z) > 0.9, `turned ${yaw.toFixed(1)} rad, stems bend downwind`);
    }
    // A strong draught nearly puts an open candle out, light and flame together; a shade shelters it.
    const open = L.createHangingLight(K, null, { variant: 'iron_ring', name: 'OpenFlame' });
    const shaded = L.createHangingLight(K, null, { variant: 'mosque_lamp', name: 'ShadedFlame' });
    const gain = (o, speed) => { o.userData.api.setTime(1, speed, 0); const f = o.userData.emitters[0].flicker; return evalFlicker(1, { ...f, modulation: 0 }).gain; };
    ok(gain(open, 3.4) < 0.4 * gain(open, 0) && gain(shaded, 3.4) > 0.8 * gain(shaded, 0), 'an open flame gutters, a sheltered one does not');
    near(gain(open, 0), 1, 0.12, 'and it recovers in still air');
  }

  // Fitting helpers: flat ceiling, curved vault, over walkway vs over table, wall clearance, too-low rejection.
  {
    const { root, spot } = stage();
    const flat = L.planHang({ variant: 'brass_ball', ceilingY: 4.2, over: 'walkway' });
    ok(flat.ok && flat.bottomY >= L.HEAD_CLEARANCE - 1e-6, `walkway clearance respected (${flat.bottomY.toFixed(2)} m)`);

    const vault = (x, z) => 4.6 - 0.15 * (x * x + z * z);
    const overTable = L.hangFixture(K, spot, { variant: 'leaded_bowl', ceilingY: vault, x: 0.5, z: -0.5, over: 'table', tableY: 0.74, walls: { minX: -2, maxX: 2, minZ: -2, maxZ: 2 }, name: 'VaultBowl' });
    near(overTable.userData.info.hang.bottomY, 0.74 + L.TABLE_CLEARANCE, 0.01, 'table hanging height keeps TABLE_CLEARANCE above tableY');
    ok(overTable.userData.info.hang.maxAngle <= 0.35 && overTable.userData.info.hang.maxAngle > 0, 'wall bounds constrain swing maxAngle');

    const tight = L.planHang({ variant: 'brass_ball', ceilingY: 2.5, over: 'walkway' });
    ok(!tight.ok && /needs/.test(tight.reason), 'planHang rejects low ceiling for tall brass chandelier');
    throws(() => L.hangFixture(K, root, { variant: 'brass_ball', ceilingY: 2.5, over: 'walkway' }), RangeError, 'hangFixture throws when ceiling too low');
  }
}

// ── 7. Emitter aggregation, pool budget, lighting sequences & candle burn ───

function testLightingAndCandleBurn() {
  const K = createAtelier('night_study');

  // Three multi-candle chandeliers (24 + 12 + 12 = 48 flames!) fit in just 3 pool slots.
  {
    const { root, spot } = stage();
    const c1 = L.createHangingLight(K, spot, { variant: 'brass_ball', x: -2.2, y: 4.5, drop: 2.5, name: 'Ch1' });
    const c2 = L.createHangingLight(K, spot, { variant: 'cut_crystal', x: 0, y: 4.5, drop: 2.6, name: 'Ch2' });
    const c3 = L.createHangingLight(K, spot, { variant: 'latten_branch', x: 2.2, y: 4.5, drop: 2.2, name: 'Ch3' });
    const totalFlames = c1.userData.info.sources + c2.userData.info.sources + c3.userData.info.sources;
    ok(totalFlames === 48, `3 chandeliers hold ${totalFlames} individual flames`);

    const exposure = createExposure({ keyLux: 32 });
    const pool = createEmitterPool(root, { mode: 'physical', exposure });
    const budget = V.auditLightBudget(pool);
    ok(budget.ok && pool.emitters.length === 3 && pool.counts().point === 3, `48 flames aggregated into ${pool.emitters.length} emitters using ${pool.counts().point} point slots`);

    const flux = V.auditFluxPlausibility(V.poolFluxRecords(pool, 1.5, exposure));
    ok(flux.ok, `aggregated pool flux matches declared lumens (${tell(flux)})`);

    const full = V.auditLighting({ root, pool, t: 1.5, exposure, year: 1765 });
    ok(full.ok, `3-chandelier 1765 room passes full lighting audit (${tell(full)})`);

    // Sequential lighting-up and dimming.
    c1.userData.api.setLit(0);
    near(c1.userData.emitters[0].state.level, 0, 1e-9, 'setLit(0) turns all candles off');
    c1.userData.api.setLit(0.5);
    near(c1.userData.emitters[0].state.level, 0.5, 0.05, 'setLit(0.5) lights half the candles');
    c1.userData.api.setLit(1);
    near(c1.userData.emitters[0].state.level, 1, 1e-9, 'setLit(1) lights all candles');
    c1.userData.api.setSource(0, 0);
    ok(c1.userData.emitters[0].state.level < 1 && c1.userData.emitters[0].state.level > 0.9, 'setSource extinguishes one candle');
    c1.userData.api.setLevel(1);
  }

  // The pooled light of a ring may not burn out the ring itself, and stays inverse-square beyond it.
  {
    const chunk = THREE.ShaderChunk.lights_pars_begin;
    ok(!L.nearLightGlsl('#include <lights_pars_begin>').includes('decayExponent ), 0.01 )') && L.nearLightGlsl('#include <lights_pars_begin>').length > chunk.length, 'near-light limit finds the falloff in this three.js version');
    const at = (d, spread) => 1 / Math.max(d * d, Math.max(0.01, spread * spread));
    for (const [variant, atLeast] of [['cut_crystal', 0.3], ['brass_ball', 0.3], ['iron_ring', 0.15]]) {
      const f = L.createHangingLight(K, null, { variant, name: `Near_${variant}` });
      const limited = [];
      f.traverse((o) => { if (o.isMesh && o.material.isMeshStandardMaterial) limited.push(o.material.userData.nxLightSpread ?? 0); });
      const spread = Math.min(...limited);
      ok(limited.length > 3 && spread >= atLeast, `${variant}: every lit part shares the ${spread.toFixed(2)} m limit`);
      ok(at(0.05, spread) < 0.3 * at(0.05, 0) && at(1.5, spread) === at(1.5, 0), `${variant}: stem is spared, the wall is not`);
      // The flames are still driven through the material the fixture draws with.
      const flame = f.userData.info.bank.flames[0].children[0].material;
      f.userData.emitters[0].drive(evalFlicker(0, { class: 'steady' }), 1, { color: [1, 0.5, 0.2], radiance: 3 });
      ok(flame.emissiveIntensity > 1.5 && f.userData.info.bank.materials.includes(flame), `${variant}: glow reaches the drawn flames`);
      // Flames are gold under a deep orange light, not pink, and no lamp tints them.
      const { r, g, b } = flame.emissive;
      ok(r > g && g > 1.7 * b && flame.color.getHex() === 0, `${variant}: flame colour ${[r, g, b].map((v) => v.toFixed(2))}`);
    }
    // Clear glass scatters little however close the lamp: its shader levels the body off.
    let cut = null;
    L.createHangingLight(K, null, { variant: 'cut_crystal', name: 'GlassNear' }).traverse((o) => { if (o.isMesh && o.material.isMeshPhysicalMaterial && o.material.transparent) cut = o.material; });
    const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader };
    cut.onBeforeCompile(shader);
    ok(['uRimAlpha', 'nxScatter', 'uLightSpread'].every((k) => shader.fragmentShader.includes(k)) && shader.uniforms.uLightSpread.value > 0.3, 'cut glass keeps its rim, levels its body, and shares the near-light limit');
    const single = L.createHangingLight(K, null, { variant: 'enamel_pendant', name: 'Near_single' });
    single.traverse((o) => { if (o.isMesh) assert.ok(!o.material.userData.nxLightSpread, 'a single lamp keeps its own falloff'); });
    const shared = createAtelier('night_study');
    const a = L.createHangingLight(shared, null, { variant: 'iron_ring', name: 'ShareA' });
    const b = L.createHangingLight(shared, null, { variant: 'iron_ring', name: 'ShareB' });
    const ironOf = (o) => { let m = null; o.traverse((q) => { if (q.isMesh && q.name.endsWith('.hoop')) m = q.material; }); return m; };
    ok(ironOf(a) && ironOf(a) === ironOf(b), 'two rings share one iron material');
  }

  // Switched electric startup sequences (incandescent warm-up and fluorescent starter strike).
  {
    ok(L.filamentStart(0) === 0 && L.filamentStart(0.09) > 0.6 && L.filamentStart(1) > 0.999, 'filamentStart rises smoothly');
    ok(L.tubeStart(0) === 0 && L.tubeStart(0.53) > 0.4 && L.tubeStart(0.8) < 0.1 && L.tubeStart(60) > 0.98, 'tubeStart strikes then warms to full');
  }

  // Real candle burn rate, shortening, ember anchor tracking, and seek parity across burnout.
  const burnTargets = [
    { kind: 'holder', variant: 'chamberstick_brass' },
    { kind: 'holder', variant: 'candelabrum_five' },
    { kind: 'holder', variant: 'torchere' },
    { kind: 'hanging', variant: 'iron_ring' },
  ];
  const pt0 = new THREE.Vector3();
  const pt1 = new THREE.Vector3();
  for (const target of burnTargets) {
    const { root, spot } = stage();
    const obj = target.kind === 'holder'
      ? L.createCandleHolder(K, spot, { variant: target.variant, name: `Burn_${target.variant}` })
      : L.createHangingLight(K, spot, { variant: target.variant, y: 3.5, name: `Burn_${target.variant}` });
    const rate = obj.userData.info.burnRate;
    const h0 = obj.userData.info.bank.wax.height;
    ok(rate > 1e-6 && rate < 5e-5, `${target.variant}: realistic burn rate ${(rate * 3600 * 1000).toFixed(1)} mm/hr`);

    const left0 = obj.userData.api.setBurn(0);
    root.updateMatrixWorld(true);
    obj.userData.api.sourcePoint(0, pt0);
    const emberAnchor = L.anchorsOf(obj)?.ember;
    const emberY0 = emberAnchor ? L.anchorPoint(emberAnchor, new THREE.Vector3()).y : null;

    const left2h = obj.userData.api.setBurn(7200);
    root.updateMatrixWorld(true);
    obj.userData.api.sourcePoint(0, pt1);
    near(left0 - left2h, rate * 7200, 1e-6, `${target.variant} shortens by rate * 7200 s`);
    near(pt0.y - pt1.y, rate * 7200, 1e-4, `${target.variant} flame descends with candle top`);
    if (emberAnchor) {
      const emberY1 = L.anchorPoint(emberAnchor, new THREE.Vector3()).y;
      near(emberY0 - emberY1, rate * 7200, 1e-4, `${target.variant} ember anchor tracks burning tip`);
    }

    // Burn all the way to stub -> extinguishes; seeking back to 0 restores lit flames!
    const distinct = seekSafe(root, (u) => {
      const secs = u * ((h0 / rate) * 1.2);
      obj.userData.api.setBurn(secs);
    }, 8, `${target.variant} candle burn seek parity across burnout`);
    ok(distinct >= 6, `${target.variant} burn stages are distinct and seek-safe`);

    // Verify flame height and light output are coupled.
    const pool = createEmitterPool(root, { mode: 'physical', exposure: createExposure({ keyLux: 10 }) });
    obj.userData.api.setBurn(0);
    obj.userData.api.setTime(0, 0.35, 0);
    const heights = [];
    const gains = [];
    const e = obj.userData.emitters[0];
    for (let i = 0; i < 180; i++) {
      const t = i / 60;
      obj.userData.api.setTime(t, 0.35, 0);
      pool.update(t);
      let meanH = 0;
      for (const fl of obj.userData.info.bank.flames) meanH += fl.scale.y;
      heights.push(meanH / obj.userData.info.bank.flames.length);
      gains.push(evalFlicker(t, e.flicker).gain);
    }
    const coupling = V.auditFlameCoupling({ id: target.variant, heights, gains });
    ok(coupling.ok, `${target.variant} flame height couples to pooled light (r=${coupling.metrics.correlation.toFixed(3)})`);
  }
}

// ── 8. Synthetic negative controls for every gate ───────────────────────────

function testNegativeControls() {
  const K = createAtelier('night_study');

  // 8a. Chandelier damped like a hand-carried lantern (zeta = 0.28) MUST FAIL pendulum check!
  {
    const { root, spot } = stage();
    const f = L.createHangingLight(K, spot, { variant: 'brass_ball', y: 4.5, drop: 2.8, name: 'BadDamp' });
    const badPlan = f.userData.api.planSwing({
      hookZeta: 0.28,
      disturbances: [{ at: 0, kind: 'push', swing: 8 * DEG, duration: 0.1, toward: [1, 0] }],
      duration: 24,
    });
    const rate = V.auditPendulumRate(root, {
      update: (t) => f.userData.api.poseSwing(badPlan, 0.3 + t),
      duration: 18,
    });
    ok(!rate.ok && found(rate, 'PENDULUM_RATE', 'DECAY'), `hand-damped chandelier (hookZeta=0.28) fails PENDULUM_RATE/DECAY (${tell(rate)})`);

    // Static declaration with hand-lantern zeta = 0.28 also fails PENDULUM_RATE/DAMPING.
    const susp = { ...L.anchorsOf(f).suspension, zeta: 0.28 };
    f.userData.nx.anchors = Object.freeze({ ...f.userData.nx.anchors, suspension: Object.freeze(susp) });
    const staticCheck = V.auditPendulumRate(root);
    ok(!staticCheck.ok && found(staticCheck, 'PENDULUM_RATE', 'DAMPING'), 'chandelier declaring zeta=0.28 fails PENDULUM_RATE/DAMPING');
  }

  // 8b. Wrong pendulum period (2 m chandelier swinging at 1 s period) MUST FAIL PENDULUM_RATE/PERIOD!
  {
    const { root, spot } = stage();
    const f = L.createHangingLight(K, spot, { variant: 'iron_ring', y: 4.0, drop: 2.4, name: 'FastSwing' });
    const badRate = V.auditPendulumRate(root, {
      update: (t) => f.userData.api.setSwing(0.08 * Math.cos(2 * Math.PI * t), 0),
      duration: 10,
    });
    ok(!badRate.ok && found(badRate, 'PENDULUM_RATE', 'PERIOD'), '1-second period on 2.4 m chandelier fails PENDULUM_RATE/PERIOD');
  }

  // 8c. Electric fixtures in a medieval room MUST FAIL era consistency!
  {
    const { root, spot } = stage();
    L.createHangingLight(K, spot, { variant: 'led_ring', y: 3.4, name: 'MedievalLED' });
    L.createHangingLight(K, spot, { variant: 'sputnik', x: 2.0, y: 3.4, name: 'MedievalSputnik' });
    const era = V.auditEraConsistency(root, { year: 1400 });
    ok(!era.ok && era.violations.filter((v) => v.code === 'ANACHRONISTIC_SOURCE').length === 2, 'LED ring and Sputnik in 1400 fail ANACHRONISTIC_SOURCE');
  }

  // 8d. Top-heavy arrangement MUST FAIL tipping stability naturally from real stem geometry!
  {
    const { root, spot } = stage();
    const slender = L.createVessel(K, spot, { variant: 'cylinder_glass', name: 'SlenderVase' });
    L.arrangeStems(K, slender, { stems: [{ kind: 'hydrangea', count: 6, length: 3.5, lean: 1.0 }], seed: 2 });
    const tip = V.auditTippingStability(root);
    ok(!tip.ok && found(tip, 'TIP_UNSTABLE', 'STATIC_ANGLE'), `top-heavy arrangement naturally fails TIP_UNSTABLE/STATIC_ANGLE (${tell(tip)})`);
  }

  // 8e. Pointed transport amphora with no stand (`rest: 'none'`) MUST FAIL tipping stability!
  {
    const { root, spot } = stage();
    L.createVessel(K, spot, { variant: 'amphora_transport', rest: 'none', name: 'BareAmphora' });
    const tip = V.auditTippingStability(root);
    ok(!tip.ok && found(tip, 'TIP_UNSTABLE', 'STATIC_ANGLE'), 'pointed amphora without stand fails TIP_UNSTABLE/STATIC_ANGLE');
  }

  // 8f. Bad flux and colour temperature MUST FAIL source range audit!
  {
    const { root, spot } = stage();
    const f = L.createHangingLight(K, spot, { variant: 'iron_ring', y: 3.6, name: 'BadCandle' });
    f.userData.emitters[0].lumens = 9000;
    f.userData.emitters[0].kelvin = 6500;
    const ranges = V.auditSourceRanges(root);
    ok(!ranges.ok && found(ranges, 'SOURCE_FLUX_RANGE') && found(ranges, 'COLOR_TEMPERATURE_RANGE'), 'out-of-range lumens and kelvin fail auditSourceRanges');
  }

  // 8g. Too many un-aggregated emitters MUST FAIL pool light budget!
  {
    const { root, spot } = stage();
    // 12 individual un-grouped emitters exceed the 8-point + 2-spot pool budget.
    for (let i = 0; i < 12; i++) {
      L.createCandleHolder(K, spot, { variant: 'candlestick_baluster', x: i * 0.4, name: `Solo_${i}` });
    }
    const pool = createEmitterPool(root, { mode: 'physical', exposure: createExposure({ keyLux: 20 }) });
    const budget = V.auditLightBudget(pool);
    ok(!budget.ok && found(budget, 'LIGHT_BUDGET_EXCEEDED'), '12 un-aggregated emitters exceed pool light budget');
  }
}

export async function runVesselsLightsTests() {
  passed = 0;
  await testRowsAndRoutes();
  testCatalogSweep();
  testCapacityAcrossSizes();
  testLiquidTiltAndVolume();
  testArrangementsAndPlacement();
  testPendulumAndFitting();
  testLightingAndCandleBurn();
  testNegativeControls();
  console.log(`Vessels, hanging lights and candle holders suite passed (${passed} checks, 3-condition sweep + negative controls).`);
  return passed;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await runVesselsLightsTests();
