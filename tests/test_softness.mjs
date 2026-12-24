#!/usr/bin/env node
/**
 * NEngine Material Softness & Elasticity Verification Suite
 *
 *   1. Provisional table & registry provenance: valid basis, resolving citations, plausible bands,
 *      registry-table agreement, and negative controls on invalid rows
 *   2. Replaceable values table: custom tables work without changing module code
 *   3. `shareOfYield`: equal split on matching tissue, full yield on hard backing, realistic split
 *      on cushions and bony limbs, zero yield between hard solids, symmetry, and zero-GC `out` reuse
 *   4. `yieldUnder`: 75 kg sitter on foam, upholstery, down, wool and wood across three load/size
 *      conditions, Winkler & Hertz contact, densification limits (thigh 20%, calf 12%, knee/shin 6%)
 *   5. `ovalOf`: area-preserving cross-section flattening and zero-GC `out` reuse
 *   6. Seating catalog comparison against `seat.sink` (flagging missing and overstated catalog entries)
 *   7. Refusals: unknown materials, unresearched materials, invalid loads, geometries and shares
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAtelier } from '../src/core/index.js';
import { anchorsOf } from '../src/library/anchors.js';
import { createArmchair, createStudyChair } from '../src/library/furniture.js';
import {
  BASIS,
  GRAVITY,
  LOAD_CASES,
  MATERIALS,
  SOURCES,
  getMaterial,
  resolveSource,
} from '../src/library/physical.js';
import { SEATING_VARIANTS, createSeating } from '../src/library/seating.js';
import {
  DEFAULT_LAYER_THICKNESS,
  RIGID_MODULUS,
  SOFTNESS_SOURCES,
  SOFTNESS_TABLE,
  complianceOf,
  ovalOf,
  shareOfYield,
  softnessOf,
  validateSoftnessTable,
  yieldUnder,
} from '../src/library/softness.js';

const here = path.dirname(fileURLToPath(import.meta.url));

let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed++; };
const equal = (a, b, msg) => { assert.deepEqual(a, b, msg); passed++; };
const near = (a, b, tol, msg) => {
  assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} is not within ${tol} of ${b}`);
  passed++;
};
const throws = (fn, pattern, msg) => { assert.throws(fn, pattern, msg); passed++; };

// ── 1. Provenance, bands, and module hygiene ─────────────────────────────────

function testTableAndRegistry() {
  const tableSrc = fs.readFileSync(path.join(here, '../src/library/softness_table.js'), 'utf8');
  const modSrc = fs.readFileSync(path.join(here, '../src/library/softness.js'), 'utf8');
  ok(!/^\s*import\s/m.test(tableSrc), 'softness_table.js imports nothing, so a values file can replace it directly');
  ok(!/three/i.test(modSrc), 'softness.js has no Three.js rendering dependency');

  const modLines = modSrc.trim().split('\n').length;
  ok(modLines < 250, `softness.js stays under 250 lines (got ${modLines})`);

  const validation = validateSoftnessTable(SOFTNESS_TABLE, { ...SOURCES, ...SOFTNESS_SOURCES });
  equal(validation, { ok: true, errors: [] }, `softness table is valid: ${validation.errors.join('; ')}`);

  ok(Object.keys(SOFTNESS_TABLE).length >= 330, `full softness table loaded (${Object.keys(SOFTNESS_TABLE).length} entries)`);
  const expectedKeys = [
    'thigh', 'buttock', 'calf', 'knee', 'shin', 'belly', 'palm', 'elbow', 'forearm', 'upperArm', 'chest',
    'oak', 'granite', 'steel', 'polyurethaneFoam', 'memoryFoam', 'mattressMedium', 'down', 'upholstery', 'wool', 'leather',
  ];
  for (const key of expectedKeys) {
    ok(Object.prototype.hasOwnProperty.call(SOFTNESS_TABLE, key), `table contains "${key}"`);
  }
  for (const alias of ['wood', 'stone', 'seatFoam', 'woolCloth']) {
    ok(softnessOf(alias) !== null, `alias "${alias}" resolves cleanly`);
  }
  ok(Object.isFrozen(SOFTNESS_TABLE) && Object.isFrozen(SOFTNESS_TABLE.thigh.modulus), 'softness table is deep-frozen');

  // Every sourced field in SOFTNESS_TABLE resolves cleanly and obeys SI ranges.
  for (const [key, row] of Object.entries(SOFTNESS_TABLE)) {
    if (row.modulus !== null) {
      const E = row.modulus;
      ok(BASIS.includes(E.basis), `${key}.modulus has a known basis`);
      ok(E.loadCase === null || LOAD_CASES.includes(E.loadCase), `${key}.modulus has a known loadCase "${E.loadCase}"`);
      ok(resolveSource(E.src, SOFTNESS_SOURCES) !== null, `${key}.modulus source "${E.src}" resolves`);
      ok(E.lo > 0 && E.lo <= E.value && E.value <= E.hi, `${key}.modulus range is ordered and positive`);
    }
    if (row.poisson !== null) {
      const nu = row.poisson;
      ok(BASIS.includes(nu.basis) && resolveSource(nu.src, SOFTNESS_SOURCES) !== null, `${key}.poisson is sourced`);
      ok(nu.lo >= 0 && nu.lo <= nu.value && nu.value <= nu.hi && nu.hi < 0.5, `${key}.poisson lies in [0, 0.5)`);
    }
    if (row.layerThickness !== null) {
      const h = row.layerThickness;
      ok(BASIS.includes(h.basis) && resolveSource(h.src, SOFTNESS_SOURCES) !== null, `${key}.layerThickness is sourced`);
      ok(h.lo > 0 && h.lo <= h.value && h.value <= h.hi, `${key}.layerThickness range is ordered and positive`);
    }
    if (row.maxStrain !== null) {
      const ms = row.maxStrain;
      ok(BASIS.includes(ms.basis) && resolveSource(ms.src, SOFTNESS_SOURCES) !== null, `${key}.maxStrain is sourced`);
      ok(ms.lo > 0 && ms.lo <= ms.value && ms.value <= ms.hi && ms.hi <= 1, `${key}.maxStrain lies in (0, 1]`);
    }
  }

  // Confirmed bands across orders of magnitude (kPa to hundreds of GPa); est entries stay visibly tagged `est`.
  ok(SOFTNESS_TABLE.down.modulus.value >= 200 && SOFTNESS_TABLE.down.modulus.value <= 5e3, 'down is in the sub-kPa to low-kPa band');
  equal(SOFTNESS_TABLE.upholstery.modulus.basis, 'est', 'upholstery stays visibly marked est');
  for (const tissue of ['thigh', 'buttock', 'calf', 'knee', 'shin', 'belly', 'palm']) {
    const E = SOFTNESS_TABLE[tissue].modulus.value;
    ok(E >= 5e3 && E <= 1e5, `${tissue} modulus ${E} Pa lies in [5 kPa, 100 kPa]`);
    ok(SOFTNESS_TABLE[tissue].layerThickness.value >= 0.002 && SOFTNESS_TABLE[tissue].layerThickness.value <= 0.10, `${tissue} layer thickness is plausible`);
  }
  ok(SOFTNESS_TABLE.polyurethaneFoam.modulus.value >= 8e3 && SOFTNESS_TABLE.polyurethaneFoam.modulus.value <= 2e4, 'seat foam is in [8 kPa, 20 kPa]');
  ok(SOFTNESS_TABLE.upholstery.modulus.value >= 5e3 && SOFTNESS_TABLE.upholstery.modulus.value <= 1.5e4, 'upholstery is in [5 kPa, 15 kPa]');
  ok(SOFTNESS_TABLE.wool.modulus.value >= 5e3 && SOFTNESS_TABLE.wool.modulus.value <= 8e4, 'wool cloth lateral compression is in [5 kPa, 80 kPa]');
  ok(SOFTNESS_TABLE.leather.modulus.value >= 5e6 && SOFTNESS_TABLE.leather.modulus.value <= 2e8, 'leather is in [5 MPa, 200 MPa]');
  ok(SOFTNESS_TABLE.oak.modulus.value >= 5e9 && SOFTNESS_TABLE.oak.modulus.value <= 2e10, 'oak is in [5 GPa, 20 GPa]');
  ok(SOFTNESS_TABLE.granite.modulus.value >= 2e10 && SOFTNESS_TABLE.granite.modulus.value <= 1e11, 'granite is in [20 GPa, 100 GPa]');
  ok(SOFTNESS_TABLE.steel.modulus.value >= 1.8e11 && SOFTNESS_TABLE.steel.modulus.value <= 2.2e11, 'steel is in [180 GPa, 220 GPa]');

  // Every MATERIALS entry exposes FIELDS.md `now` fields, agrees with SOFTNESS_TABLE, and keeps unconfirmed fields null.
  for (const [key, m] of Object.entries(MATERIALS)) {
    ok('modulus' in m && 'poisson' in m && 'layerThickness' in m && 'maxStrain' in m && 'recovery' in m && 'markStays' in m && 'bendStiffness' in m && 'areaMass' in m, `MATERIALS.${key} exposes softness fields`);
    ok(m.toughness === null && m.waterUptake === null && m.soundFamily === null && m.soundKeys === null, `MATERIALS.${key} keeps unconfirmed toughness/sound/water null`);
    const t = SOFTNESS_TABLE[key];
    ok(Boolean(t), `SOFTNESS_TABLE contains MATERIALS key "${key}"`);
    equal(m.modulus?.value ?? null, t.modulus?.value ?? null, `MATERIALS.${key} modulus matches SOFTNESS_TABLE`);
    equal(m.poisson?.value ?? null, t.poisson?.value ?? null, `MATERIALS.${key} poisson matches SOFTNESS_TABLE`);
    equal(m.layerThickness?.value ?? null, t.layerThickness?.value ?? null, `MATERIALS.${key} layerThickness matches`);
    equal(m.maxStrain?.value ?? null, t.maxStrain?.value ?? null, `MATERIALS.${key} maxStrain matches`);
    if (m.strength !== null) ok(['rec', 'spec', 'calc'].includes(m.strength.basis), `MATERIALS.${key}.strength is confirmed`);
    if (m.lossFactor !== null) ok(['rec', 'spec', 'calc'].includes(m.lossFactor.basis), `MATERIALS.${key}.lossFactor is confirmed`);
  }
  // Fallback keys delegate cleanly (rattan -> bamboo, tallow -> beeswax).
  equal(softnessOf('rattan'), SOFTNESS_TABLE.bamboo, 'rattan fallback delegates to bamboo');
  equal(softnessOf('tallow'), SOFTNESS_TABLE.beeswax, 'tallow fallback delegates to beeswax');

  // Negative controls on validateSoftnessTable: planted faults must be caught.
  const badSrc = { sample: { ...SOFTNESS_TABLE.thigh, modulus: { ...SOFTNESS_TABLE.thigh.modulus, src: 'MISSING_CIT' } } };
  ok(!validateSoftnessTable(badSrc).ok, 'validateSoftnessTable catches an unresolved source key');
  const badLoad = { sample: { ...SOFTNESS_TABLE.thigh, modulus: { ...SOFTNESS_TABLE.thigh.modulus, loadCase: 'vibes' } } };
  ok(!validateSoftnessTable(badLoad).ok, 'validateSoftnessTable catches an unknown loadCase');
  const badNu = { sample: { ...SOFTNESS_TABLE.thigh, poisson: { value: 0.55, lo: 0.5, hi: 0.6, basis: 'assumed', src: 'ASSUMED' } } };
  ok(!validateSoftnessTable(badNu).ok, 'validateSoftnessTable catches Poisson >= 0.5');
  const badRange = { sample: { ...SOFTNESS_TABLE.thigh, modulus: { value: 500, lo: 1000, hi: 2000, basis: 'assumed', src: 'ASSUMED', loadCase: 'indentation' } } };
  ok(!validateSoftnessTable(badRange).ok, 'validateSoftnessTable catches value outside [lo, hi]');
  const badLevel = { sample: { ...SOFTNESS_TABLE.thigh, level: 4 } };
  ok(!validateSoftnessTable(badLevel).ok, 'validateSoftnessTable catches a hand-typed stored level');
  const badUnit = { sample: { ...SOFTNESS_TABLE.thigh, layerThickness: { value: 45, lo: 45, hi: 45, basis: 'calc', src: 'ASSUMED' } } };
  ok(!validateSoftnessTable(badUnit).ok, 'validateSoftnessTable catches swapped mm-for-m layerThickness');
  const badNull = { sample: { ...SOFTNESS_TABLE.thigh, modulus: null } };
  ok(!validateSoftnessTable(badNull).ok, 'validateSoftnessTable catches null modulus on solid row without fallback');
}

// ── 2. Replaceable table ─────────────────────────────────────────────────────

function testReplaceableTable() {
  const customTable = {
    softPad: {
      group: 'foam',
      modulus: { value: 20000, lo: 15000, hi: 25000, loadCase: 'compression', basis: 'spec', src: 'ASSUMED' },
      poisson: { value: 0.0, lo: 0.0, hi: 0.1, basis: 'assumed', src: 'ASSUMED' },
      layerThickness: { value: 0.10, lo: 0.08, hi: 0.12, basis: 'spec', src: 'ASSUMED' },
      maxStrain: { value: 0.60, lo: 0.55, hi: 0.65, basis: 'spec', src: 'ASSUMED' },
      recovery: null,
    },
    firmPad: {
      group: 'foam',
      modulus: { value: 60000, lo: 50000, hi: 70000, loadCase: 'compression', basis: 'spec', src: 'ASSUMED' },
      poisson: { value: 0.0, lo: 0.0, hi: 0.1, basis: 'assumed', src: 'ASSUMED' },
      layerThickness: { value: 0.10, lo: 0.08, hi: 0.12, basis: 'spec', src: 'ASSUMED' },
      maxStrain: { value: 0.60, lo: 0.55, hi: 0.65, basis: 'spec', src: 'ASSUMED' },
      recovery: null,
    },
  };
  equal(validateSoftnessTable(customTable), { ok: true, errors: [] }, 'custom replacement table validates cleanly');
  const split = shareOfYield('softPad', 'firmPad', { table: customTable });
  near(split.a, 0.75, 1e-12, '3x softer pad takes 3/4 of the yield');
  near(split.b, 0.25, 1e-12, '3x stiffer pad takes 1/4 of the yield');
  near(yieldUnder('softPad', { load: 400, area: 0.1, table: customTable }), 0.02, 1e-12, 'yieldUnder reads custom replacement table');
  ok(softnessOf('softPad', customTable) === customTable.softPad, 'softnessOf resolves from custom table');
}

// ── 3. shareOfYield ──────────────────────────────────────────────────────────

function testShareOfYield() {
  // Thigh on thigh shares equally.
  const tt = shareOfYield('thigh', 'thigh');
  near(tt.a, 0.5, 1e-12, 'thigh on thigh: a = 0.5');
  near(tt.b, 0.5, 1e-12, 'thigh on thigh: b = 0.5');

  // Thigh on wood (direct, registry oak, or family walnut) takes all the way itself.
  for (const hard of ['wood', 'oak', 'walnut', 'stone', 'granite', 'marble', 'steel']) {
    const sh = shareOfYield('thigh', hard);
    near(sh.a, 1, 1e-12, `thigh on ${hard}: thigh takes 1`);
    near(sh.b, 0, 1e-12, `thigh on ${hard}: ${hard} takes 0`);
    const rev = shareOfYield(hard, 'thigh');
    near(rev.a, 0, 1e-12, `${hard} on thigh: ${hard} takes 0`);
    near(rev.b, 1, 1e-12, `${hard} on thigh: thigh takes 1`);
  }

  // Two hard materials: nothing gives.
  for (const [x, y] of [['wood', 'wood'], ['oak', 'steel'], ['stone', 'steel'], ['granite', 'walnut']]) {
    const hh = shareOfYield(x, y);
    equal(hh, { a: 0, b: 0 }, `${x} on ${y}: neither gives`);
  }

  // Thigh on sofa upholstery and seat foam splits meaningfully.
  const tu = shareOfYield('thigh', 'upholstery');
  ok(tu.a > 0.05 && tu.a < 0.35 && tu.b > 0.65 && tu.b < 0.95, `thigh on upholstery splits (${tu.a.toFixed(3)} / ${tu.b.toFixed(3)})`);
  near(tu.a + tu.b, 1, 1e-12, 'thigh on upholstery shares sum to 1');

  const tf = shareOfYield('thigh', 'polyurethaneFoam');
  ok(tf.a > 0.10 && tf.a < 0.45 && tf.b > 0.55 && tf.b < 0.90, `thigh on seat foam splits (${tf.a.toFixed(3)} / ${tf.b.toFixed(3)})`);
  near(tf.a + tf.b, 1, 1e-12, 'thigh on seat foam shares sum to 1');

  // Thigh on bony knee/shin: soft thigh takes almost all the yield.
  const tk = shareOfYield('thigh', 'knee');
  const ts = shareOfYield('thigh', 'shin');
  ok(tk.a > 0.85 && tk.b < 0.15, `thigh on knee: thigh takes majority (${tk.a.toFixed(3)})`);
  ok(ts.a > 0.85 && ts.b < 0.15, `thigh on shin: thigh takes majority (${ts.a.toFixed(3)})`);

  // Symmetry and thickness scaling across three thickness conditions.
  for (const thicknessB of [0.04, 0.10, 0.20]) {
    const s1 = shareOfYield('thigh', 'polyurethaneFoam', { thicknessB });
    const s2 = shareOfYield('polyurethaneFoam', 'thigh', { thicknessA: thicknessB });
    near(s1.a, s2.b, 1e-12, `symmetry holds at thickness ${thicknessB}`);
    near(s1.b, s2.a, 1e-12, `reverse symmetry holds at thickness ${thicknessB}`);
  }
  const thin = shareOfYield('thigh', 'polyurethaneFoam', { thicknessB: 0.04 });
  const thick = shareOfYield('thigh', 'polyurethaneFoam', { thicknessB: 0.20 });
  ok(thick.b > thin.b, 'thicker foam cushion takes a larger share of the yield');

  // Zero-allocation out reuse.
  const out = { a: -1, b: -1 };
  const ret = shareOfYield('buttock', 'upholstery', { out });
  ok(ret === out && out.a > 0 && out.b > 0, 'shareOfYield writes into caller-supplied out without allocating');
  ok(complianceOf('oak') === 0 && complianceOf('thigh') > 0, 'complianceOf is zero for hard solids and positive for soft tissues');
  ok(RIGID_MODULUS > 1e8 && DEFAULT_LAYER_THICKNESS > 0, 'constants are exported and positive');
}

// ── 4. yieldUnder ────────────────────────────────────────────────────────────

function testYieldUnder() {
  // Three load/contact-area conditions (55 kg, 75 kg, 100 kg sitters).
  const sitters = [
    { kg: 55, area: 0.10 },
    { kg: 75, area: 0.12 },
    { kg: 100, area: 0.14 },
  ];
  for (const { kg, area } of sitters) {
    const load = kg * GRAVITY;
    const dWood = yieldUnder('oak', { load, area, thickness: 0.03 });
    const dWoolCloth = yieldUnder('wool', { load, area });
    const dWoolPad = yieldUnder('wool', { load, area, thickness: 0.04 });
    const dFoam = yieldUnder('polyurethaneFoam', { load, area, thickness: 0.10 });
    const dUph = yieldUnder('upholstery', { load, area, thickness: 0.12 });
    const dDown = yieldUnder('down', { load, area, thickness: 0.15 });

    ok(dWood >= 0 && dWood < 1e-5, `${kg} kg on wood barely moves (${(dWood * 1000).toFixed(6)} mm)`);
    ok(dWoolCloth > 0.00005 && dWoolCloth <= 0.001, `${kg} kg on thin wool cloth gives sub-mm (${(dWoolCloth * 1000).toFixed(2)} mm)`);
    ok(dWoolPad > 0.004 && dWoolPad <= 0.015, `${kg} kg on 40 mm wool pad gives 4-15 mm (${(dWoolPad * 1000).toFixed(1)} mm)`);
    ok(dFoam > 0.035 && dFoam <= 0.075, `${kg} kg on 100 mm seat foam sinks 35-75 mm (${(dFoam * 1000).toFixed(1)} mm)`);
    ok(dUph > 0.055 && dUph <= 0.095, `${kg} kg on 120 mm sofa upholstery sinks 55-95 mm (${(dUph * 1000).toFixed(1)} mm)`);
    ok(dDown > 0.100 && dDown <= 0.140, `${kg} kg on 150 mm down cushion sinks deeply and bottoms out (${(dDown * 1000).toFixed(1)} mm)`);
    ok(dWood < dWoolCloth && dWoolCloth < dFoam && dFoam < dUph && dUph < dDown, `${kg} kg ordering: wood < wool cloth < foam < upholstery < down`);
  }

  // Exact 75 kg sitter checks.
  const load75 = 75 * GRAVITY;
  const sinkFoam75 = yieldUnder('polyurethaneFoam', { load: load75, area: 0.12, thickness: 0.10 });
  const sinkUph75 = yieldUnder('upholstery', { load: load75, area: 0.12, thickness: 0.12 });
  const sinkWood75 = yieldUnder('wood', { load: load75, area: 0.12 });
  ok(sinkFoam75 > 0.040 && sinkFoam75 <= 0.075, `75 kg on 100 mm PU seat foam sinks ${(sinkFoam75 * 1000).toFixed(1)} mm`);
  ok(sinkUph75 > 0.060 && sinkUph75 <= 0.090, `75 kg on 120 mm upholstery sinks ${(sinkUph75 * 1000).toFixed(1)} mm`);
  ok(sinkWood75 < 1e-5, `75 kg on bulk wood sinks < 0.01 mm (${(sinkWood75 * 1000).toFixed(5)} mm)`);

  // Zero load gives zero deflection.
  equal(yieldUnder('polyurethaneFoam', { load: 0, area: 0.12 }), 0, 'zero load yields zero');

  // Linear elastic regime: doubling small load doubles deflection before densification.
  const d1 = yieldUnder('polyurethaneFoam', { load: 100, area: 0.12, thickness: 0.10 });
  const d2 = yieldUnder('polyurethaneFoam', { load: 200, area: 0.12, thickness: 0.10 });
  near(d2, 2 * d1, 1e-12, 'Winkler layer is linear below densification');

  // Physical stop limits from confirmed softness_levels.csv.
  for (const name of ['thigh', 'calf', 'knee', 'shin', 'polyurethaneFoam']) {
    const h = SOFTNESS_TABLE[name].layerThickness.value;
    const ms = SOFTNESS_TABLE[name].maxStrain.value;
    const capped = yieldUnder(name, { load: 50000, area: 0.02 });
    near(capped, ms * h, 1e-12, `${name} bottoms out strictly at ${(ms * 100).toFixed(0)}% of thickness`);
  }

  // Hertz contact mode: abdomen macro-indentation.
  const belly10 = yieldUnder('belly', { load: 2.64, radius: 0.010, model: 'hertz' });
  ok(belly10 > 0.008 && belly10 < 0.018, `Hertz belly indentation at 2.64 N is plausible (${(belly10 * 1000).toFixed(2)} mm)`);
  const h1 = yieldUnder('belly', { load: 0.5, radius: 0.010, model: 'hertz' });
  const h8 = yieldUnder('belly', { load: 4.0, radius: 0.010, model: 'hertz' });
  near(h8 / h1, 4, 1e-9, 'Hertz indentation scales as load^(2/3)');
  const kneeHertz = yieldUnder('knee', { load: 200, radius: 0.015, model: 'hertz' });
  near(kneeHertz, SOFTNESS_TABLE.knee.maxStrain.value * SOFTNESS_TABLE.knee.layerThickness.value, 1e-12, 'Hertz mode respects finite-layer stop');
}

// ── 5. ovalOf ────────────────────────────────────────────────────────────────

function testOvalOf() {
  const zero = ovalOf(0);
  equal(zero, { inward: 1, across: 1 }, 'zero press leaves a circle unchanged');

  for (const p of [0.06, 0.12, 0.20, 0.35, 0.50]) {
    const o = ovalOf(p);
    near(o.inward, 1 - p, 1e-12, `ovalOf(${p}).inward = 1 - p`);
    near(o.across, 1 / (1 - p), 1e-12, `ovalOf(${p}).across = 1 / (1 - p)`);
    near(o.inward * o.across, 1, 1e-12, `ovalOf(${p}) keeps cross-section area`);
  }

  // Zero-allocation out reuse.
  const out = { inward: 0, across: 0 };
  const ret = ovalOf(0.20, out);
  ok(ret === out && Math.abs(out.inward - 0.8) < 1e-12 && Math.abs(out.across - 1.25) < 1e-12, 'ovalOf writes into caller-supplied out');
}

// ── 6. Seating catalog sink comparison ───────────────────────────────────────

function testSeatingCatalogComparison() {
  const K = createAtelier('night_study');
  const seatLoad = 75 * GRAVITY * 0.8; // ~80% of 75 kg sitter carried by seat (rest on feet)
  const area = 0.12;

  // Hard wood / iron seats in the catalog declare 0 mm sink, matching physics (< 0.01 mm).
  for (const id of ['chair.glastonbury', 'chair.windsor_comb', 'chair.milking_stool', 'sofa.panelled_settle', 'sofa.church_pew']) {
    const obj = createSeating(K, null, id);
    const catSink = anchorsOf(obj)?.seat?.sink ?? 0;
    const physSink = yieldUnder('oak', { load: seatLoad, area, thickness: 0.03 });
    equal(catSink, 0, `${id} catalog sink is 0`);
    ok(physSink < 1e-4, `${id} physical sink is negligible`);
  }

  // Soft upholstered seats in the catalog: check believable pieces vs known catalog faults.
  const tub = createSeating(K, null, 'chair.club_tub');
  const tubCat = anchorsOf(tub).seat.sink;
  const tubPhys = yieldUnder('upholstery', { load: seatLoad, area, thickness: 0.145 });
  ok(tubCat > 0 && tubPhys > 0.03, `club_tub catalog sink ${(tubCat * 1000).toFixed(0)} mm vs physics ${(tubPhys * 1000).toFixed(1)} mm`);

  const wedge = createSeating(K, null, 'sofa.foam_wedge');
  const wedgeCat = anchorsOf(wedge).seat.sink;
  const wedgePhys = yieldUnder('polyurethaneFoam', { load: seatLoad, area, thickness: 0.385 });
  ok(wedgeCat > 0 && wedgePhys > 0.06, `foam_wedge catalog sink ${(wedgeCat * 1000).toFixed(0)} mm vs physics ${(wedgePhys * 1000).toFixed(1)} mm`);

  // Documented catalog mismatches proved against the built pieces:
  const armchair = createArmchair(K, null);
  const armchairCat = anchorsOf(armchair).seat.sink ?? 0;
  const armchairPhys = yieldUnder('upholstery', { load: seatLoad, area, thickness: 0.12 });
  ok(armchairCat === 0 && armchairPhys > 0.020, `catalog fault: createArmchair omits sink (0 vs ${(armchairPhys * 1000).toFixed(1)} mm)`);

  const roman = createSeating(K, null, 'sofa.roman_couch');
  const romanCat = anchorsOf(roman).seat.sink;
  const romanPhys = yieldUnder('wool', { load: seatLoad, area, thickness: 0.062 });
  ok(romanCat >= 0.029 && romanCat > 1.5 * romanPhys, `catalog fault: roman_couch overstates sink (${(romanCat * 1000).toFixed(0)} mm vs ${(romanPhys * 1000).toFixed(1)} mm)`);

  const chip = createSeating(K, null, 'chair.chippendale');
  const chipCat = anchorsOf(chip).seat.sink ?? 0;
  const chipPhys = yieldUnder('wool', { load: seatLoad, area, thickness: 0.03 });
  ok(chipCat === 0 && chipPhys > 0.003, `catalog fault: chippendale omits slip-seat sink (0 vs ${(chipPhys * 1000).toFixed(1)} mm)`);

  // 5) Study chair has a thin leather pad over oak; solid leather gives < 0.01 mm, matching sink = 0.
  const study = createStudyChair(K, null);
  ok((anchorsOf(study).seat.sink ?? 0) === 0, 'createStudyChair solid leather pad over oak has sink = 0');
  ok(Object.keys(SEATING_VARIANTS).length > 30, 'seating catalog loaded for comparison');
}

// ── 7. Refusals ──────────────────────────────────────────────────────────────

function testRefusals() {
  throws(() => softnessOf('unobtainium'), RangeError, 'unknown material throws');
  throws(() => softnessOf('tobacco'), RangeError, 'unresearched material without elasticity throws');
  throws(() => softnessOf(null), RangeError, 'null material throws');
  throws(() => softnessOf(''), RangeError, 'empty material name throws');
  throws(() => softnessOf({ modulus: -100, poisson: 0.3 }), RangeError, 'negative modulus throws');
  throws(() => softnessOf({ modulus: 10000, poisson: 0.5 }), RangeError, 'Poisson ratio 0.5 throws');
  throws(() => softnessOf({ modulus: 10000, poisson: -1.2 }), RangeError, 'Poisson ratio <= -1 throws');

  throws(() => shareOfYield('thigh', 'unobtainium'), RangeError, 'shareOfYield refuses unknown material');
  throws(() => shareOfYield('thigh', 'polyurethaneFoam', { thicknessA: 0 }), RangeError, 'shareOfYield refuses zero thickness');
  throws(() => shareOfYield('thigh', 'polyurethaneFoam', { thicknessB: -0.05 }), RangeError, 'shareOfYield refuses negative thickness');

  throws(() => yieldUnder('polyurethaneFoam', { load: -10, area: 0.1 }), RangeError, 'yieldUnder refuses negative load');
  throws(() => yieldUnder('polyurethaneFoam', { load: NaN, area: 0.1 }), RangeError, 'yieldUnder refuses NaN load');
  throws(() => yieldUnder('polyurethaneFoam', { load: 100 }), RangeError, 'yieldUnder refuses missing area and radius');
  throws(() => yieldUnder('polyurethaneFoam', { load: 100, area: 0 }), RangeError, 'yieldUnder refuses zero area');
  throws(() => yieldUnder('polyurethaneFoam', { load: 100, area: 0.1, thickness: -0.01 }), RangeError, 'yieldUnder refuses negative thickness');
  throws(() => yieldUnder('polyurethaneFoam', { load: 100, model: 'hertz' }), RangeError, 'yieldUnder Hertz refuses missing radius');
  throws(() => yieldUnder('polyurethaneFoam', { load: 100, area: 0.1, model: 'magic' }), RangeError, 'yieldUnder refuses unknown contact model');

  throws(() => ovalOf(-0.01), RangeError, 'ovalOf refuses negative share');
  throws(() => ovalOf(1), RangeError, 'ovalOf refuses share = 1');
  throws(() => ovalOf(1.2), RangeError, 'ovalOf refuses share > 1');
  throws(() => ovalOf(NaN), RangeError, 'ovalOf refuses NaN');
  throws(() => ovalOf(Infinity), RangeError, 'ovalOf refuses Infinity');
}

testTableAndRegistry();
testReplaceableTable();
testShareOfYield();
testYieldUnder();
testOvalOf();
testSeatingCatalogComparison();
testRefusals();

console.log(`PASS test_softness.mjs (${passed} checks)`);
