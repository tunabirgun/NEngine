#!/usr/bin/env node
/**
 * NEngine Material Softness, Levels & Contact Mechanics Verification Suite
 *
 *   1. Full 338-entry SI table & 94-material registry provenance, confirmed vs null props,
 *      fallbacks, aliases, zero Three.js dependency, and all four planted fault classes
 *      (swapped units, hand-typed levels, unknown sources, null read as 0)
 *   2. `giveUnder`, `yieldUnder`, `softnessLevel`, `bendLevel`, `bendingLength`, reference
 *      presses & borders, CSV hand-press depths within 5%, and 55/75/100 kg distinct depths
 *   3. `splitDepth` & `shareOfYield`: exact 20 mm / r = 60 mm pairs within 0.01 mm,
 *      symmetry, conservation (`a + b + left === depth`), monotonicity, hard-pair zero yield
 *   4. `markWidth`, `ovalOf` (Poisson 0.5 area conservation, Poisson 0 zero widening, foam
 *      0.2 < 3% widening), `lipHeight`, and `limitOf` for all 10 body parts (SOFTNESS.md part 3)
 *   5. `depthLeft`: 3-order shuffled-time bit parity, 10% left at `recovery`, `markStays = 1`
 *      permanent print, `markStays = 0.5` half print, slow-foam onset, deepest-wins overlap
 *   6. Zero-GC `out` reuse across per-frame functions & seating catalog `seat.sink` audit
 *   7. Refusals on bad arguments, unknown materials, and `null`-modulus flows/loose materials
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
  BEND_BORDERS_MM,
  BEND_LEVEL_NAMES,
  REFERENCE_PRESSES,
  RIGID_MODULUS,
  SOFTNESS_ALIASES,
  SOFTNESS_BORDERS_MM,
  SOFTNESS_LEVEL_NAMES,
  SOFTNESS_SOURCES,
  SOFTNESS_TABLE,
  bendLevel,
  bendingLength,
  complianceOf,
  depthLeft,
  giveUnder,
  limitOf,
  lipHeight,
  markWidth,
  ovalOf,
  shareOfYield,
  softnessLevel,
  softnessOf,
  splitDepth,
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

// ── 1. Table, registry, confirmed fields & planted faults ────────────────────

function testTableAndRegistry() {
  const tableSrc = fs.readFileSync(path.join(here, '../src/library/softness_table.js'), 'utf8');
  const modSrc = fs.readFileSync(path.join(here, '../src/library/softness.js'), 'utf8');
  ok(!/^\s*import\s/m.test(tableSrc), 'softness_table.js imports nothing, so a values file replaces it directly');
  ok(!/three/i.test(modSrc), 'softness.js has no Three.js dependency');

  const validation = validateSoftnessTable(SOFTNESS_TABLE, { ...SOURCES, ...SOFTNESS_SOURCES });
  equal(validation, { ok: true, errors: [] }, `full softness table validates cleanly: ${validation.errors.join('; ')}`);

  const allKeys = Object.keys(SOFTNESS_TABLE);
  ok(allKeys.length === 338, `full softness table has 338 entries (got ${allKeys.length})`);
  ok(Object.isFrozen(SOFTNESS_TABLE) && Object.isFrozen(SOFTNESS_TABLE.thigh.modulus), 'softness table is deep-frozen');

  // Every line: lo <= typical <= hi; strain in (0, 1]; Poisson < 0.5; valid basis & resolving source; no stored levels.
  let levelCount = 0;
  let bendCount = 0;
  for (const [key, row] of Object.entries(SOFTNESS_TABLE)) {
    ok(!('level' in row) && !('bendLevel' in row) && !('bend_level' in row), `${key} stores no hand-typed level`);
    if (row.modulus != null) {
      const E = row.modulus;
      ok(BASIS.includes(E.basis), `${key}.modulus basis "${E.basis}" valid`);
      ok(E.loadCase === null || LOAD_CASES.includes(E.loadCase), `${key}.modulus loadCase "${E.loadCase}" valid`);
      ok(resolveSource(E.src, SOFTNESS_SOURCES) !== null, `${key}.modulus src "${E.src}" resolves`);
      ok(E.lo > 0 && E.lo <= E.value && E.value <= E.hi, `${key}.modulus lo <= typical <= hi`);
      const lvl = softnessLevel(key);
      ok(Number.isInteger(lvl) && lvl >= 0 && lvl <= 5, `${key} softnessLevel in 0..5 (${lvl})`);
      levelCount++;
    }
    if (row.poisson != null) {
      const nu = row.poisson;
      ok(nu.lo >= 0 && nu.lo <= nu.value && nu.value <= nu.hi && nu.hi < 0.5, `${key}.poisson < 0.5`);
    }
    if (row.maxStrain != null) {
      const ms = row.maxStrain;
      ok(ms.lo > 0 && ms.lo <= ms.value && ms.value <= ms.hi && ms.hi <= 1, `${key}.maxStrain in (0, 1]`);
    }
    if (row.bendStiffness != null && row.areaMass != null) {
      const bl = bendLevel(key);
      ok(Number.isInteger(bl) && bl >= 0 && bl <= 4, `${key} bendLevel in 0..4 (${bl})`);
      bendCount++;
    } else {
      equal(bendLevel(key), null, `${key} without bending data returns null (not 0)`);
    }
  }
  equal(levelCount, 324, 'all 324 lines with modulus produce a softness level');
  equal(bendCount, 25, 'all 25 lines with bending data produce a bend level');

  // Required aliases and fallbacks.
  for (const [alias, target] of [['wood', 'oak'], ['stone', 'granite'], ['seatFoam', 'polyurethaneFoam'], ['woolCloth', 'wool']]) {
    equal(SOFTNESS_ALIASES[alias], target, `alias ${alias} -> ${target}`);
    equal(softnessOf(alias), SOFTNESS_TABLE[target], `softnessOf("${alias}") resolves to ${target}`);
  }
  for (const [fb, tgt] of [['rattan', 'bamboo'], ['briar', 'ebony'], ['alabaster', 'marble'], ['tallow', 'beeswax'], ['charcoal', 'balsa']]) {
    equal(softnessOf(fb), SOFTNESS_TABLE[tgt], `fallback ${fb} -> ${tgt}`);
  }

  // Confirmed values & est visibility in table and MATERIALS.
  equal(SOFTNESS_TABLE.upholstery.modulus.value, 8200, 'upholstery modulus is 8.2 kPa');
  equal(SOFTNESS_TABLE.upholstery.modulus.basis, 'est', 'upholstery stays visibly marked est');
  // Only the modulus was read on its source page: the four side values never claim more than an estimate.
  for (const [key, row] of [...Object.entries(SOFTNESS_TABLE), ...Object.entries(MATERIALS)]) {
    for (const f of ['poisson', 'layerThickness', 'maxStrain', 'recovery']) {
      if (row[f] != null) equal(row[f].basis, 'est', `${key}.${f} is marked as an estimate`);
    }
  }
  equal(SOFTNESS_TABLE.polyurethaneFoam.modulus.value, 11000, 'polyurethaneFoam modulus is 11 kPa');
  ok(BASIS.includes('judged'), 'BASIS includes judged for failureMode and soundFamily observations');

  const CONFIRMED_NUMERIC_FIELDS = ['strength', 'tensile', 'toughness', 'strainAtBreak', 'lossFactor', 'waterUptake', 'wetFriction', 'wetStrength', 'soakTime'];
  const ADDED_9 = new Set(['down', 'upholstery', 'thigh', 'buttock', 'calf', 'knee', 'shin', 'belly', 'palm']);
  let judgedMatCount = 0;
  let confirmedMatCount = 0;
  for (const [key, m] of Object.entries(MATERIALS)) {
    const t = SOFTNESS_TABLE[key];
    ok(Boolean(t), `SOFTNESS_TABLE contains MATERIALS.${key}`);
    equal(m.modulus?.value ?? null, t.modulus?.value ?? null, `MATERIALS.${key} modulus matches table`);
    equal(m.poisson?.value ?? null, t.poisson?.value ?? null, `MATERIALS.${key} poisson matches table`);
    // No sounds; dryTime unconfirmed -> both stay strictly null everywhere.
    ok(m.soundKeys === null && t.soundKeys === null, `${key}.soundKeys stays null (no sounds)`);
    ok(m.dryTime === null && t.dryTime === null, `${key}.dryTime stays null`);

    let hasAnyConfirmed = false;
    for (const f of CONFIRMED_NUMERIC_FIELDS) {
      equal(m[f]?.value ?? null, t[f]?.value ?? null, `MATERIALS.${key}.${f} matches table`);
      if (m[f] !== null) {
        hasAnyConfirmed = true;
        ok(['rec', 'spec', 'calc'].includes(m[f].basis), `MATERIALS.${key}.${f} is confirmed (${m[f].basis})`);
        const srcs = Array.isArray(m[f].src) ? m[f].src : [m[f].src];
        for (const sk of srcs) {
          const cit = resolveSource(sk, { ...SOURCES, ...SOFTNESS_SOURCES });
          ok(typeof cit === 'string' && /^https?:\/\//.test(cit), `MATERIALS.${key}.${f} source ${sk} resolves to a URL`);
        }
      } else {
        ok(m[f] === null && t[f] === null, `${key}.${f} stays strictly null when unknown (never 0 or undefined)`);
      }
    }
    if (hasAnyConfirmed) confirmedMatCount++;

    if (ADDED_9.has(key)) {
      ok(m.failureMode === null && m.soundFamily === null, `added key ${key} has null failureMode/soundFamily`);
      ok(t.failureMode === null && t.soundFamily === null, `table added key ${key} has null failureMode/soundFamily`);
    } else {
      ok(m.failureMode?.basis === 'judged' && typeof m.failureMode.value === 'string', `base key ${key} has judged failureMode`);
      ok(m.soundFamily?.basis === 'judged' && typeof m.soundFamily.value === 'string', `base key ${key} has judged soundFamily`);
      equal(m.failureMode, t.failureMode, `MATERIALS.${key}.failureMode matches table`);
      equal(m.soundFamily, t.soundFamily, `MATERIALS.${key}.soundFamily matches table`);
      judgedMatCount++;
    }
  }
  equal(judgedMatCount, 85, 'failureMode and soundFamily are judged on the exact 85 base MATERIALS keys');
  ok(confirmedMatCount >= 65, `at least 65 MATERIALS carry confirmed strength/damping/water values (got ${confirmedMatCount})`);

  // Non-base SOFTNESS_TABLE entries keep failureMode/soundFamily strictly null, and every confirmed number has a URL source.
  const baseMatSet = new Set(Object.keys(MATERIALS).filter((k) => !ADDED_9.has(k)));
  let judgedTableCount = 0;
  for (const [key, row] of Object.entries(SOFTNESS_TABLE)) {
    if (baseMatSet.has(key)) {
      if (row.failureMode !== null && row.soundFamily !== null) judgedTableCount++;
    } else {
      ok(row.failureMode === null && row.soundFamily === null, `non-base table key ${key} keeps failureMode/soundFamily null`);
    }
    for (const f of CONFIRMED_NUMERIC_FIELDS) {
      ok(row[f] === null || typeof row[f] === 'object', `${key}.${f} is null or sourced quantity (never bare 0)`);
      if (row[f] !== null) {
        ok(['rec', 'spec', 'calc'].includes(row[f].basis), `${key}.${f} basis is confirmed`);
        const srcs = Array.isArray(row[f].src) ? row[f].src : [row[f].src];
        for (const sk of srcs) {
          const cit = resolveSource(sk, SOFTNESS_SOURCES);
          ok(typeof cit === 'string' && /^https?:\/\//.test(cit), `${key}.${f} source ${sk} resolves to a URL`);
        }
      }
    }
  }
  equal(judgedTableCount, 85, 'exact 85 base keys carry judged observations in SOFTNESS_TABLE');

  // Order-of-magnitude checks (no slipped units: Pa vs MPa, Pa*m^0.5 vs MPa*m^0.5, share vs %).
  for (const sKey of ['steel', 'stainlessSteel']) {
    const v = MATERIALS[sKey].strength.value;
    ok(v >= 200e6 && v <= 2000e6, `${sKey} strength in [200, 2000] MPa (${v / 1e6} MPa)`);
  }
  for (const wKey of ['oak', 'walnut', 'beech', 'maple', 'birch', 'cherry', 'ashWood', 'elm', 'mahogany', 'teak', 'yew', 'poplar', 'pine', 'spruce', 'cedar', 'cypress']) {
    const v = MATERIALS[wKey].strength.value;
    ok(v >= 5e6 && v <= 150e6, `${wKey} strength in [5, 150] MPa (${v / 1e6} MPa)`);
  }
  ok(MATERIALS.ebony.strength.value > 150e6 && MATERIALS.ebony.strength.value < 170e6, 'Gaboon ebony MOR is 158.1 MPa');
  for (const pKey of ['paper', 'cardboard']) {
    const v = MATERIALS[pKey].strength.value;
    ok(v >= 5e6 && v <= 100e6, `${pKey} strength in [5, 100] MPa (${v / 1e6} MPa)`);
  }
  ok(MATERIALS.cork.strength.value < 1e6 && SOFTNESS_TABLE.siliconeGel.strength.value < 1e6, 'cork and ultra-soft gel strength below 1 MPa');
  ok(MATERIALS.polyurethaneFoam.strength === null && MATERIALS.rubberFoam.strength === null, 'unconfirmed foam strengths stay null');
  ok(MATERIALS.oak.toughness.value === 410000 && MATERIALS.steel.toughness.value === 50000000, 'toughness converted to Pa*m^0.5');
  ok(MATERIALS.polyethylene.waterUptake.value === 0.0001 && MATERIALS.meerschaum.waterUptake.value === 0.425, 'waterUptake converted from % to share');
  ok(MATERIALS.oak.wetStrength.value === 0.54 && MATERIALS.paper.wetStrength.value === 0.1, 'wetStrength stays dimensionless factor');
  ok(MATERIALS.oak.wetFriction.value === 0.53 && MATERIALS.concrete.wetFriction.value === 0.83, 'wetFriction stays dimensionless factor');
  ok(MATERIALS.linen.soakTime.value === 4.2 && MATERIALS.oak.soakTime === null, 'soakTime in seconds when confirmed, null when unknown');
  ok(MATERIALS.leadGlass.strength === null && MATERIALS.borosilicateGlass.strength === null, 'glasses with only sound_speed keep strength null');

  // Planted faults that MUST be caught:
  // 1. Swapped units (mm as m, GPa as Pa, MPa as Pa, MPa*m^0.5 as Pa*m^0.5, uN*m as N*m, g/m2 as kg/m2, % as share).
  ok(!validateSoftnessTable({ bad: { ...SOFTNESS_TABLE.thigh, layerThickness: { value: 45, lo: 45, hi: 45, basis: 'calc', src: 'ASSUMED' } } }).ok, 'planted fault: mm swapped for m in layerThickness');
  ok(!validateSoftnessTable({ bad: { ...SOFTNESS_TABLE.oak, modulus: { value: 12.2, lo: 10, hi: 13.7, loadCase: 'elastic', basis: 'rec', src: 'ASSUMED' } } }).ok, 'planted fault: GPa swapped for Pa in modulus');
  ok(!validateSoftnessTable({ bad: { ...SOFTNESS_TABLE.steel, strength: { value: 475, lo: 400, hi: 550, basis: 'calc', src: 'ASSUMED' } } }).ok, 'planted fault: MPa swapped for Pa in strength');
  ok(!validateSoftnessTable({ bad: { ...SOFTNESS_TABLE.oak, toughness: { value: 0.41, lo: 0.41, hi: 0.41, basis: 'rec', src: 'ASSUMED' } } }).ok, 'planted fault: MPa*m^0.5 swapped for Pa*m^0.5 in toughness');
  ok(!validateSoftnessTable({ bad: { ...SOFTNESS_TABLE.meerschaum, waterUptake: { value: 42.5, lo: 42.5, hi: 42.5, basis: 'calc', src: 'ASSUMED' } } }).ok, 'planted fault: % swapped for share in waterUptake');
  ok(!validateSoftnessTable({ bad: { ...SOFTNESS_TABLE.paper, bendStiffness: { value: 290, lo: 290, hi: 290, basis: 'calc', src: 'ASSUMED' } } }).ok, 'planted fault: uN*m swapped for N*m in bendStiffness');
  ok(!validateSoftnessTable({ bad: { ...SOFTNESS_TABLE.paper, areaMass: { value: 80, lo: 80, hi: 80, basis: 'calc', src: 'ASSUMED' } } }).ok, 'planted fault: g/m2 swapped for kg/m2 in areaMass');
  ok(!validateSoftnessTable({ bad: { ...SOFTNESS_TABLE.thigh, maxStrain: { value: 45, lo: 45, hi: 45, basis: 'calc', src: 'ASSUMED' } } }).ok, 'planted fault: % swapped for share in maxStrain');
  // 2. Hand-typed level stored in table.
  ok(!validateSoftnessTable({ bad: { ...SOFTNESS_TABLE.thigh, level: 4 } }).ok, 'planted fault: hand-typed level rejected');
  ok(!validateSoftnessTable({ bad: { ...SOFTNESS_TABLE.paper, bendLevel: 3 } }).ok, 'planted fault: hand-typed bendLevel rejected');
  // 3. Unknown source & invalid observation.
  ok(!validateSoftnessTable({ bad: { ...SOFTNESS_TABLE.thigh, modulus: { ...SOFTNESS_TABLE.thigh.modulus, src: 'NO_SUCH_SOURCE' } } }).ok, 'planted fault: unknown source rejected');
  ok(!validateSoftnessTable({ bad: { ...SOFTNESS_TABLE.oak, failureMode: { value: 'explodes', basis: 'judged', src: 'JUDGED' } } }).ok, 'planted fault: unknown failureMode rejected');
  ok(!validateSoftnessTable({ bad: { ...SOFTNESS_TABLE.oak, soundFamily: { value: 'clack', basis: 'rec', src: 'JUDGED' } } }).ok, 'planted fault: non-judged soundFamily rejected');
  // 4. Null read as 0.
  ok(!validateSoftnessTable({ bad: { ...SOFTNESS_TABLE.thigh, modulus: null } }).ok, 'planted fault: null modulus on solid row rejected');
  ok(!validateSoftnessTable({ bad: { ...SOFTNESS_TABLE.oak, waterUptake: 0 } }).ok, 'planted fault: missing waterUptake replaced by bare 0 rejected');
  throws(() => softnessOf('honey'), RangeError, 'planted fault: viscous null modulus throws instead of reading as 0');
  throws(() => softnessLevel('tobacco'), RangeError, 'planted fault: loose null modulus throws instead of returning level 0');
  equal(bendLevel('oak'), null, 'planted fault: missing bending stiffness returns null, never bend level 0');
}

// ── 2. Reference constants, levels, hand depths & 55/75/100 kg sitters ──────

function testLevelsAndGiveUnder() {
  equal(SOFTNESS_BORDERS_MM.length, 5, '5 softness borders for levels 0..5');
  equal(SOFTNESS_LEVEL_NAMES.length, 6, '6 softness level names');
  equal(BEND_BORDERS_MM, [15, 30, 60, 200], 'bend borders 15, 30, 60, 200 mm');
  equal(BEND_LEVEL_NAMES.length, 5, '5 bend level names');
  equal(REFERENCE_PRESSES.hand, { force: 50, radius: 0.040 }, 'hand reference press is 50 N on 40 mm radius');
  equal(REFERENCE_PRESSES.sit, { force: 588, radius: 0.174 }, 'sit reference press is 588 N on 174 mm radius');

  // Hand depth in mm (CSV rounding: 5 % tolerance).
  const handExpect = [
    ['thigh', 13, 4],
    ['buttock', 20, 4],
    ['belly', 21, 4],
    ['knee', 1.2, 2],
    ['palm', 0.67, 1],
    ['polyurethaneFoam', 32, 5],
    ['mattressMedium', 61, 5],
  ];
  for (const [name, expectedMm, expectedLevel] of handExpect) {
    const mm = giveUnder(name, REFERENCE_PRESSES.hand) * 1000;
    near(mm, expectedMm, expectedMm * 0.05, `hand depth of ${name} (${mm.toFixed(2)} mm vs ${expectedMm} mm)`);
    equal(softnessLevel(name), expectedLevel, `softnessLevel("${name}") === ${expectedLevel}`);
  }
  const oakMm = giveUnder('oak', REFERENCE_PRESSES.hand) * 1000;
  ok(oakMm >= 0 && oakMm < 0.1, `oak hand depth under 0.1 mm (${oakMm.toFixed(6)} mm)`);
  equal(softnessLevel('oak'), 0, 'oak is softness level 0 (hard)');

  // Spot checks on bending lengths & levels.
  equal(bendLevel('silkChiffon'), 0, 'silkChiffon flows (bend level 0)');
  equal(bendLevel('cotton'), 1, 'cotton falls in folds (bend level 1)');
  equal(bendLevel('paper'), 3, 'paper holds as a sheet (bend level 3)');
  equal(bendLevel('soleLeather'), 4, 'soleLeather is board (bend level 4)');
  equal(bendLevel('cardboard'), 4, 'cardboard is board (bend level 4)');
  ok(bendingLength('paper') * 1000 > 60 && bendingLength('paper') * 1000 < 90, 'paper bending length ~72 mm');

  // yieldUnder thin wrapper agrees identically with giveUnder (`area -> radius = sqrt(area / pi)`).
  const area = Math.PI * 0.174 * 0.174;
  near(
    yieldUnder('polyurethaneFoam', { load: 588, area }),
    giveUnder('polyurethaneFoam', { force: 588, radius: 0.174 }),
    1e-12,
    'yieldUnder matches giveUnder identically',
  );

  // 55, 75, and 100 kg on a seat give three strictly distinct depths (soft stop never flatlines!).
  for (const mat of ['polyurethaneFoam', 'upholstery', 'mattressMedium', 'down']) {
    const d55 = giveUnder(mat, { force: 55 * GRAVITY * 0.8, radius: 0.174 });
    const d75 = giveUnder(mat, { force: 75 * GRAVITY * 0.8, radius: 0.174 });
    const d100 = giveUnder(mat, { force: 100 * GRAVITY * 0.8, radius: 0.174 });
    ok(d55 < d75 && d75 < d100, `${mat}: 55/75/100 kg give 3 distinct depths (${(d55 * 1000).toFixed(2)} < ${(d75 * 1000).toFixed(2)} < ${(d100 * 1000).toFixed(2)} mm)`);
    ok(d75 - d55 > 1e-4 && d100 - d75 > 1e-4, `${mat}: 55/75/100 kg depths differ noticeably`);
  }

  // Null layer (solid half-space) and null maxStrain never clamp depth to 0.
  ok(giveUnder('clay', REFERENCE_PRESSES.hand) > 0.0002, 'clay with layerThickness=null yields cleanly (not 0)');
  ok(giveUnder('oak', REFERENCE_PRESSES.fall) > 0, 'oak with maxStrain=null yields finite elastic depth');
}

// ── 3. splitDepth & shareOfYield ─────────────────────────────────────────────

function testSplitDepthAndShare() {
  // Exact spec test cases: 20 mm overlap, radius 60 mm, tolerance 0.01 mm (1e-5 m).
  const cases = [
    ['thigh', 'thigh', 10.00, 10.00, 0.00],
    ['thigh', 'knee', 18.58, 1.42, 0.00],
    ['thigh', 'polyurethaneFoam', 5.62, 14.38, 0.00],
    ['calf', 'shin', 18.00, 1.75, 0.25],
  ];
  for (const [a, b, ea, eb, eLeft] of cases) {
    const r = splitDepth(a, b, { depth: 0.020, radius: 0.060 });
    near(r.a * 1000, ea, 0.01, `splitDepth(${a}, ${b}).a`);
    near(r.b * 1000, eb, 0.01, `splitDepth(${a}, ${b}).b`);
    near(r.left * 1000, eLeft, 0.01, `splitDepth(${a}, ${b}).left`);
    near(r.a + r.b + r.left, 0.020, 1e-12, `splitDepth(${a}, ${b}) sum equals depth`);

    // Swapping a and b swaps the result.
    const rev = splitDepth(b, a, { depth: 0.020, radius: 0.060 });
    near(rev.a, r.b, 1e-12, `splitDepth swap(${a}, ${b}): rev.a === r.b`);
    near(rev.b, r.a, 1e-12, `splitDepth swap(${a}, ${b}): rev.b === r.a`);
    near(rev.left, r.left, 1e-12, `splitDepth swap(${a}, ${b}): rev.left === r.left`);
  }

  // Monotonicity: more depth never gives less on either side.
  for (const [a, b] of [['thigh', 'knee'], ['calf', 'shin'], ['thigh', 'polyurethaneFoam'], ['buttock', 'upholstery']]) {
    let prevA = 0, prevB = 0;
    for (const dMm of [1, 3, 6, 10, 15, 20, 30, 50]) {
      const r = splitDepth(a, b, { depth: dMm / 1000, radius: 0.060 });
      near(r.a + r.b + r.left, dMm / 1000, 1e-12, `sum conserved for (${a}, ${b}) at ${dMm} mm`);
      ok(r.a >= prevA - 1e-12 && r.b >= prevB - 1e-12, `monotonicity for (${a}, ${b}) at ${dMm} mm`);
      prevA = r.a;
      prevB = r.b;
    }
  }

  // Two hard solids (>= 0.5 GPa): shareOfYield returns 0/0 and splitDepth puts all depth into `left`.
  for (const [x, y] of [['oak', 'steel'], ['wood', 'stone'], ['granite', 'marble'], ['steel', 'steel']]) {
    equal(shareOfYield(x, y), { a: 0, b: 0 }, `shareOfYield(${x}, ${y}) === 0 / 0`);
    equal(splitDepth(x, y, { depth: 0.010, radius: 0.060 }), { a: 0, b: 0, left: 0.010 }, `splitDepth(${x}, ${y}) puts all depth into left`);
  }

  // Soft on hard: soft takes everything up to its stop.
  const to = splitDepth('thigh', 'oak', { depth: 0.015, radius: 0.060 });
  near(to.a, 0.015, 1e-12, 'thigh on oak takes all 15 mm');
  equal(to.b, 0, 'oak takes 0 mm');
  equal(to.left, 0, '15 mm is within thigh 20.25 mm stop');

  // shareOfYield uses working thickness H and supports zero-GC `out`.
  const shOut = { a: -1, b: -1 };
  const shRet = shareOfYield('thigh', 'thigh', { out: shOut });
  ok(shRet === shOut && Math.abs(shOut.a - 0.5) < 1e-12 && Math.abs(shOut.b - 0.5) < 1e-12, 'shareOfYield zero-GC out reuse');
  const spOut = { a: -1, b: -1, left: -1 };
  const spRet = splitDepth('thigh', 'knee', { depth: 0.020, radius: 0.060, out: spOut });
  ok(spRet === spOut && spOut.a > 0.018 && spOut.b > 0.001, 'splitDepth zero-GC out reuse');
  ok(complianceOf('oak') === 0 && complianceOf('thigh') > 0 && RIGID_MODULUS === 5e8, 'complianceOf and RIGID_MODULUS');
}

// ── 4. markWidth, ovalOf, lipHeight & limitOf ────────────────────────────────

function testShapeAndLimits() {
  // ovalOf: Poisson 0.5 keeps area; Poisson 0 does not widen; foam at 0.2 widens under 3 % at q = 0.10.
  for (const q of [0.05, 0.10, 0.20, 0.35]) {
    const keep = ovalOf(q, { poisson: 0.5 });
    near(keep.inward, 1 - q, 1e-12, `ovalOf(${q}, nu=0.5).inward`);
    near(keep.across, 1 / (1 - q), 1e-12, `ovalOf(${q}, nu=0.5).across`);
    near(keep.inward * keep.across, 1, 1e-12, `ovalOf(${q}, nu=0.5) keeps area`);

    const noWiden = ovalOf(q, { poisson: 0 });
    near(noWiden.inward, 1 - q, 1e-12, `ovalOf(${q}, nu=0).inward`);
    near(noWiden.across, 1, 1e-12, `ovalOf(${q}, nu=0) does not widen`);
  }
  const foamOval = ovalOf(0.10, { poisson: 0.2 });
  ok(foamOval.across > 1 && foamOval.across < 1.03, `foam at Poisson 0.2 widens under 3 % (${((foamOval.across - 1) * 100).toFixed(2)} %)`);
  // Backward-compatible 2-arg call `ovalOf(q, out)` defaults to Poisson 0.5.
  const ovOut = { inward: 0, across: 0 };
  const ovRet = ovalOf(0.20, ovOut);
  ok(ovRet === ovOut && Math.abs(ovOut.inward - 0.8) < 1e-12 && Math.abs(ovOut.across - 1.25) < 1e-12, 'ovalOf legacy out reuse keeps area');

  // markWidth: closed-form, scales with depth and radius, capped at maxWidth.
  const wSmall = markWidth('thigh', 'thigh', { depth: 0.005, radiusA: 0.08, radiusB: 0.08 });
  const wLarge = markWidth('thigh', 'thigh', { depth: 0.015, radiusA: 0.08, radiusB: 0.08 });
  ok(wLarge > wSmall && wSmall > 0.02 && wLarge < 0.16, `markWidth grows with depth (${(wSmall * 1000).toFixed(1)} -> ${(wLarge * 1000).toFixed(1)} mm)`);
  const wCap = markWidth('thigh', 'oak', { depth: 0.020, radiusA: 0.08, maxWidth: 0.09 });
  near(wCap, 0.09, 1e-12, 'markWidth never exceeds narrower thing maxWidth');
  equal(markWidth('thigh', 'thigh', { depth: 0, radiusA: 0.08 }), 0, 'zero depth gives zero markWidth');

  // A plain record of numbers gives the same as the name; an own stop and a first-touch depth are honoured.
  const bare = { modulus: 14000, poisson: 0.49, layerThickness: 0.045, maxStrain: 0.45 };
  const press = { depth: 0.018, radius: 0.06 };
  equal(splitDepth(bare, 'knee', press), splitDepth('thigh', 'knee', press), 'splitDepth: plain record equals name');
  equal(limitOf(bare), limitOf('thigh'), 'limitOf: plain record equals name');
  near(splitDepth({ ...bare, stop: 0.004 }, 'oak', press).a, 0.004, 1e-12, 'splitDepth honours the stop of a record');
  near(splitDepth(bare, 'oak', { ...press, stopA: 0.006 }).left, 0.012, 1e-12, 'splitDepth honours stopA');
  const mark = { a: 0, a0: 0, hA: 0, hB: 0 };
  const roundLegs = { depth: 0.01, radiusA: 0.08, radiusB: 0.08, out: mark };
  near(markWidth(bare, 'thigh', roundLegs), 2 * mark.a, 1e-15, 'markWidth fills the half width');
  ok(mark.a > mark.a0 * 0.7 && mark.hA > 0 && mark.hA < 0.045 && mark.hA === mark.hB, 'markWidth fills the working thicknesses');
  equal(markWidth(bare, 'thigh', { ...roundLegs, depth: 0, minDepth: 0.002 }), 0, 'minDepth never widens an untouched mark');
  near(mark.a0, Math.sqrt(2 * 0.04 * 0.002), 1e-15, 'minDepth keeps the first guess finite');

  // lipHeight: scales with Poisson, zero for cork (nu = 0), capped at depth / 2.
  equal(lipHeight('cork', { depth: 0.010, radius: 0.040 }), 0, 'cork (nu = 0) has zero displaced lip');
  const lipFlesh = lipHeight('thigh', { depth: 0.015, radius: 0.050 });
  const lipFoam = lipHeight('polyurethaneFoam', { depth: 0.015, radius: 0.050 });
  ok(lipFlesh > lipFoam && lipFlesh <= 0.0075 + 1e-12 && lipFoam > 0, `flesh lip (${(lipFlesh * 1000).toFixed(2)} mm) > foam lip (${(lipFoam * 1000).toFixed(2)} mm) <= d/2`);

  // limitOf: matches SOFTNESS.md part 3 table for all 10 body parts.
  const bodyLimits = [
    ['thigh', 16.2, 20.25],
    ['buttock', 28.0, 35.0],
    ['calf', 14.4, 18.0],
    ['knee', 2.88, 3.6],
    ['shin', 1.4, 1.75],
    ['belly', 28.6, 35.75],
    ['chest', 9.0, 11.25],
    ['upperArm', 11.52, 14.4],
    ['forearm', 6.4, 8.0],
    ['palm', 2.88, 3.6],
  ];
  const limOut = { ordinary: 0, stop: 0 };
  for (const [part, ordMm, stopMm] of bodyLimits) {
    const ret = limitOf(part, { out: limOut });
    ok(ret === limOut, `limitOf("${part}") reuses out`);
    near(limOut.ordinary * 1000, ordMm, 0.05, `limitOf("${part}").ordinary`);
    near(limOut.stop * 1000, stopMm, 0.05, `limitOf("${part}").stop`);
  }
}

// ── 5. depthLeft time recovery, markStays & shuffled parity ──────────────────

function testDepthLeft() {
  const fast = { depth: 0.030, t0: 1.0, t1: 3.0, recovery: 0.5, markStays: 0 };
  equal(depthLeft(fast, 0.5), 0, 'before t0: depthLeft is 0');
  near(depthLeft(fast, 2.0), 0.030, 1e-12, 'during contact on fast foam: full depth');
  near(depthLeft(fast, 3.5), 0.003, 1e-12, 'after recovery (t1 + 0.5 s): exact 10 % left');

  // Slow memory foam (recovery = 8 s > 1 s) sinks in slowly and recovers slowly.
  const slow = { material: 'memoryFoam', depth: 0.035, t0: 0.0, t1: 4.0 };
  const midIn = depthLeft(slow, 2.0);
  ok(midIn > 0.010 && midIn < 0.025, `slow memory foam sinks in gradually (${(midIn * 1000).toFixed(1)} mm at 2 s)`);
  const peakAtEnd = depthLeft(slow, 4.0);
  near(depthLeft(slow, 12.0), peakAtEnd * 0.1, 1e-12, 'memory foam after recovery (8 s): exact 10 % of peak left');

  // markStays = 1 keeps all (clay / down); markStays = 0.5 keeps half (feltFirm).
  const clayMark = { material: 'clay', depth: 0.005, t0: 0.0, t1: 1.0 };
  near(depthLeft(clayMark, 1000.0), 0.005, 1e-12, 'markStays = 1 (clay) keeps 100 % permanently');
  const feltMark = { material: 'feltFirm', depth: 0.002, t0: 0.0, t1: 1.0 };
  near(depthLeft(feltMark, 1000.0), 0.001, 1e-9, 'markStays = 0.5 (feltFirm) keeps half');

  // Several marks on one place: deepest counts, never the sum.
  const multi = [
    { depth: 0.015, t0: 0, t1: 2, recovery: 0.5, markStays: 0 },
    { depth: 0.025, t0: 1, t1: 3, recovery: 0.5, markStays: 0 },
  ];
  near(depthLeft(multi, 1.5), 0.025, 1e-12, 'overlapping marks take the deepest (25 mm), not sum (40 mm)');

  // Bit-identical shuffled-time parity.
  const times = [0.0, 0.5, 1.0, 1.5, 2.0, 3.0, 3.1, 3.5, 4.0, 6.0, 12.0, 30.0];
  const ordered = times.map((t) => depthLeft(slow, t));
  const idxs = times.map((_, i) => i);
  let seed = 1729;
  for (let i = idxs.length - 1; i > 0; i--) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const j = seed % (i + 1);
    [idxs[i], idxs[j]] = [idxs[j], idxs[i]];
  }
  const shuffled = new Array(times.length);
  for (const i of idxs) shuffled[i] = depthLeft(slow, times[i]);
  equal(shuffled, ordered, 'depthLeft at shuffled times equals ordered run to the bit');
}

// ── 6. Seating catalog sink comparison (> 50 % diff audit) ───────────────────

function testSeatingCatalogComparison() {
  const K = createAtelier('night_study');
  const seatPress = REFERENCE_PRESSES.sit; // 588 N on r = 174 mm (6.2 kPa)

  // Hard wood / iron seats declare 0 mm sink, matching < 0.01 mm physics.
  for (const id of ['chair.glastonbury', 'chair.windsor_comb', 'chair.milking_stool', 'sofa.panelled_settle', 'sofa.church_pew']) {
    const obj = createSeating(K, null, id);
    equal(anchorsOf(obj)?.seat?.sink ?? 0, 0, `${id} catalog sink is 0`);
    ok(giveUnder('oak', seatPress) < 1e-4, `${id} oak depth is negligible`);
  }

  // Known catalog discrepancies (> 50% difference vs giveUnder):
  const diffsOverHalf = [];
  const checkSeat = (label, obj, mat, h) => {
    const cat = anchorsOf(obj)?.seat?.sink ?? 0;
    const phys = giveUnder(mat, { ...seatPress, thickness: h });
    const denom = Math.max(cat, phys, 1e-4);
    if (Math.abs(cat - phys) / denom > 0.5) {
      diffsOverHalf.push({ label, catMm: +(cat * 1000).toFixed(1), physMm: +(phys * 1000).toFixed(1) });
    }
  };
  checkSeat('furniture.armchair', createArmchair(K, null), 'upholstery', 0.12);
  checkSeat('chair.chippendale', createSeating(K, null, 'chair.chippendale'), 'wool', 0.03);
  checkSeat('sofa.roman_couch', createSeating(K, null, 'sofa.roman_couch'), 'wool', 0.062);
  checkSeat('chair.club_tub', createSeating(K, null, 'chair.club_tub'), 'upholstery', 0.145);
  checkSeat('sofa.chesterfield', createSeating(K, null, 'sofa.chesterfield'), 'upholstery', 0.14);
  checkSeat('sofa.foam_wedge', createSeating(K, null, 'sofa.foam_wedge'), 'polyurethaneFoam', 0.385);
  ok(diffsOverHalf.some((d) => d.label === 'furniture.armchair'), 'catalog diff audit flags furniture.armchair missing sink');
  ok(diffsOverHalf.some((d) => d.label === 'chair.chippendale'), 'catalog diff audit flags chair.chippendale missing sink');
  ok(diffsOverHalf.some((d) => d.label === 'sofa.roman_couch'), 'catalog diff audit flags sofa.roman_couch overstated sink');

  const study = createStudyChair(K, null);
  ok((anchorsOf(study).seat.sink ?? 0) === 0, 'createStudyChair solid leather pad over oak has sink = 0');
  ok(Object.keys(SEATING_VARIANTS).length > 30, 'seating catalog loaded');
}

// ── 7. Refusals ──────────────────────────────────────────────────────────────

function testRefusals() {
  throws(() => softnessOf('unobtainium'), RangeError, 'unknown material throws');
  throws(() => softnessOf('tobacco'), RangeError, 'loose null-modulus material throws');
  throws(() => softnessOf('honey'), RangeError, 'viscous null-modulus material throws');
  throws(() => softnessOf(null), RangeError, 'null material throws');
  throws(() => softnessOf(''), RangeError, 'empty material name throws');
  throws(() => softnessOf({ modulus: -100, poisson: 0.3 }), RangeError, 'negative modulus throws');
  throws(() => softnessOf({ modulus: 10000, poisson: 0.5 }), RangeError, 'Poisson ratio 0.5 in record throws');

  throws(() => giveUnder('polyurethaneFoam', { force: -10, radius: 0.04 }), RangeError, 'giveUnder refuses negative force');
  throws(() => giveUnder('polyurethaneFoam', { force: 50, radius: 0 }), RangeError, 'giveUnder refuses zero radius');
  throws(() => giveUnder('polyurethaneFoam', { force: 50, radius: 0.04, thickness: -0.01 }), RangeError, 'giveUnder refuses negative thickness');
  throws(() => yieldUnder('polyurethaneFoam', { load: 100 }), RangeError, 'yieldUnder refuses missing area and radius');
  throws(() => yieldUnder('polyurethaneFoam', { load: 100, area: 0.1, model: 'magic' }), RangeError, 'yieldUnder refuses unknown model');

  throws(() => splitDepth('thigh', 'knee', { depth: -0.01, radius: 0.06 }), RangeError, 'splitDepth refuses negative depth');
  throws(() => splitDepth('thigh', 'knee', { depth: 0.01, radius: 0 }), RangeError, 'splitDepth refuses zero radius');
  throws(() => markWidth('thigh', 'knee', { depth: 0.01 }), RangeError, 'markWidth refuses missing curvature radii');
  throws(() => lipHeight('thigh', { depth: -0.01, radius: 0.04 }), RangeError, 'lipHeight refuses negative depth');
  throws(() => depthLeft({ depth: 0.01, t0: 5, t1: 2 }, 3), RangeError, 'depthLeft refuses t1 < t0');
  throws(() => depthLeft({ depth: 0.01, t0: 0, t1: 1, markStays: 1.5 }, 2), RangeError, 'depthLeft refuses markStays > 1');
  throws(() => depthLeft({ depth: 0.01, t0: 0, t1: 1 }, NaN), RangeError, 'depthLeft refuses NaN time');
  throws(() => limitOf('oak'), RangeError, 'limitOf refuses bulk solid without layer/maxStrain');

  throws(() => ovalOf(-0.01), RangeError, 'ovalOf refuses negative share');
  throws(() => ovalOf(1), RangeError, 'ovalOf refuses share = 1');
  throws(() => ovalOf(0.1, { poisson: 0.6 }), RangeError, 'ovalOf refuses poisson > 0.5');
  throws(() => ovalOf(0.1, { poisson: -0.1 }), RangeError, 'ovalOf refuses negative poisson');
}

testTableAndRegistry();
testLevelsAndGiveUnder();
testSplitDepthAndShare();
testShapeAndLimits();
testDepthLeft();
testSeatingCatalogComparison();
testRefusals();

console.log(`PASS test_softness.mjs (${passed} checks)`);
