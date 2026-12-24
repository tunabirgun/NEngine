/**
 * NEngine Material Softness & Contact Yield (Pure Textbook Mechanics, Zero Rendering Dependency)
 *
 * SI units throughout: metres, newtons, pascals, dimensionless fractions.
 *
 *   - `softnessOf(material, table)`   — Resolves elasticity record from table, `MATERIALS`, or family
 *   - `complianceOf(material, h, t)`  — Normal Winkler compliance `h / E*` (`0` for hard solids)
 *   - `shareOfYield(a, b, opts)`      — Springs-in-series split of contact deflection (Popov 2010)
 *   - `yieldUnder(material, spec)`    — Winkler layer, Hertz sphere, or Boussinesq punch deflection
 *                                       bounded by densification / drawing strain limit (Johnson 1985)
 *   - `ovalOf(share, out)`            — Area-preserving cross-section flattening: `(1 - p)` inward,
 *                                       `1 / (1 - p)` across
 *   - `validateSoftnessTable(t, src)` — Provenance and range check for replacement values files
 *
 * Zero heap allocation in hot per-frame calls when `out` is supplied to `shareOfYield` and `ovalOf`
 * (`yieldUnder` and `complianceOf` return plain numbers).
 */

import { BASIS, LOAD_CASES, MATERIALS, materialKeyOf, resolveSource } from './physical.js';
import { SOFTNESS_ALIASES, SOFTNESS_SOURCES, SOFTNESS_TABLE } from './softness_table.js';

export { SOFTNESS_SOURCES, SOFTNESS_TABLE };

/** Solids at or above 0.5 GPa (wood, stone, steel, glass) are treated as rigid in soft contacts. */
export const RIGID_MODULUS = 5e8;

/** Fallback layer thickness (m) if a soft material has no declared `layerThickness` and none is passed. */
export const DEFAULT_LAYER_THICKNESS = 0.05;

const PI = Math.PI;
const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const FORBIDDEN_STORED_KEYS = Object.freeze(['level', 'levelLow', 'levelHigh', 'level_low', 'level_high', 'bendLevel', 'bend_level']);

function assertPositive(value, label, fn) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${fn}: ${label} must be finite and positive (got ${value})`);
  }
  return value;
}

function assertNonNegative(value, label, fn) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${fn}: ${label} must be finite and non-negative (got ${value})`);
  }
  return value;
}

const readNum = (field) => (typeof field === 'number' ? field : field && typeof field === 'object' ? field.value : null);

function assertRecord(rec, label, fn) {
  const E = readNum(rec.modulus);
  assertPositive(E, `${label} modulus`, fn);
  const nu = readNum(rec.poisson);
  if (typeof nu !== 'number' || !Number.isFinite(nu) || nu <= -1 || nu >= 0.5) {
    throw new RangeError(`${fn}: ${label} poisson must lie in (-1, 0.5) (got ${nu})`);
  }
  const h = readNum(rec.layerThickness);
  if (h !== null && h !== undefined) assertPositive(h, `${label} layerThickness`, fn);
  const ms = readNum(rec.maxStrain);
  if (ms !== null && ms !== undefined) {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0 || ms > 1) {
      throw new RangeError(`${fn}: ${label} maxStrain must lie in (0, 1] (got ${ms})`);
    }
  }
  return rec;
}

/**
 * Resolves a material name, alias, registry key, `fallback` chain, or inline elasticity object.
 * Throws `RangeError` when unknown or lacking elasticity data (`null` never silently reads as `0`).
 */
export function softnessOf(material, table = SOFTNESS_TABLE) {
  if (typeof material === 'string') {
    if (material.length === 0) throw new RangeError('softnessOf: material name must be non-empty');
    let name = material;
    for (let hop = 0; hop < 4; hop++) {
      let row = table && own(table, name) ? table[name] : null;
      if (!row && own(SOFTNESS_ALIASES, name)) {
        const aliased = SOFTNESS_ALIASES[name];
        row = table && own(table, aliased) ? table[aliased] : null;
      }
      if (!row) {
        const key = materialKeyOf(own(SOFTNESS_ALIASES, name) ? SOFTNESS_ALIASES[name] : name);
        if (key) {
          if (table && own(table, key)) row = table[key];
          else if (MATERIALS[key]) row = MATERIALS[key];
        }
      }
      if (!row) break;
      if (readNum(row.modulus) !== null) return assertRecord(row, material, 'softnessOf');
      if (row.fallback && typeof row.fallback === 'string') { name = row.fallback; continue; }
      throw new RangeError(`softnessOf: "${material}" has null modulus (state="${row.state ?? 'unknown'}")`);
    }
    throw new RangeError(`softnessOf: no elasticity data for material "${material}"`);
  }
  if (material && typeof material === 'object') {
    return assertRecord(material, 'material', 'softnessOf');
  }
  throw new RangeError(`softnessOf: material must be a name or elasticity record (got ${material})`);
}

// Plane-strain / Hertz reduced modulus E* = E / (1 - nu^2) (Johnson 1985, section 4.2).
function reducedModulus(rec) {
  const E = readNum(rec.modulus);
  const nu = readNum(rec.poisson);
  return E / (1 - nu * nu);
}

/**
 * Normal Winkler compliance `h / E*` (m/Pa) for a material; `0` for rigid solids (`E >= RIGID_MODULUS`).
 */
export function complianceOf(material, thickness = undefined, table = SOFTNESS_TABLE) {
  const rec = softnessOf(material, table);
  const E = readNum(rec.modulus);
  if (E >= RIGID_MODULUS) return 0;
  const h = thickness !== undefined
    ? assertPositive(thickness, 'thickness', 'complianceOf')
    : (readNum(rec.layerThickness) ?? DEFAULT_LAYER_THICKNESS);
  return h / reducedModulus(rec);
}

/**
 * Splits contact yield between two touching materials like two springs in series, in proportion to
 * normal compliance `h / E*` (Popov 2010). Two hard solids return `{ a: 0, b: 0 }`.
 * Pass `opts.out` to reuse a pre-allocated object with zero GC.
 */
export function shareOfYield(a, b, opts = null) {
  const table = opts?.table ?? SOFTNESS_TABLE;
  const out = opts?.out ?? { a: 0, b: 0 };
  const cA = complianceOf(a, opts?.thicknessA, table);
  const cB = complianceOf(b, opts?.thicknessB, table);
  const total = cA + cB;
  if (total === 0) {
    out.a = 0;
    out.b = 0;
    return out;
  }
  out.a = cA / total;
  out.b = cB / total;
  return out;
}

/**
 * Indentation depth (m) of `material` under normal force `load` (N):
 *   - Winkler layer (`delta = (load / area) * thickness / E*`) when a finite layer and `area` apply
 *   - Hertz sphere (`delta = (3 * load / (4 * E* * sqrt(radius)))^(2/3)`) when `radius` applies
 *   - Boussinesq rigid flat punch (`delta = load / (2 * sqrt(area / pi) * E*)`) on a thick solid
 *     half-space without a finite soft layer (Johnson 1985, sections 3.4, 4.2, 5.4)
 * Bounded by densification / drawing limit `maxStrain * thickness` when a layer thickness applies.
 */
export function yieldUnder(material, spec) {
  if (!spec || typeof spec !== 'object') {
    throw new RangeError('yieldUnder: options object with load and area or radius is required');
  }
  const table = spec.table ?? SOFTNESS_TABLE;
  const rec = softnessOf(material, table);
  const load = assertNonNegative(spec.load, 'load', 'yieldUnder');
  const model = spec.model ?? (spec.radius !== undefined && spec.area === undefined ? 'hertz' : 'winkler');
  if (model !== 'winkler' && model !== 'hertz') {
    throw new RangeError(`yieldUnder: unknown contact model "${model}" (expected "winkler" or "hertz")`);
  }
  const thickness = spec.thickness !== undefined
    ? assertPositive(spec.thickness, 'thickness', 'yieldUnder')
    : readNum(rec.layerThickness);

  if (model === 'hertz') {
    const radius = assertPositive(spec.radius, 'radius', 'yieldUnder');
    if (load === 0) return 0;
    const raw = Math.cbrt((3 * load) / (4 * reducedModulus(rec) * Math.sqrt(radius))) ** 2;
    const ms = readNum(rec.maxStrain);
    return thickness != null && ms != null ? Math.min(raw, ms * thickness) : raw;
  }

  const area = assertPositive(spec.area, 'area', 'yieldUnder');
  if (load === 0) return 0;
  const EStar = reducedModulus(rec);
  if (thickness == null) {
    // Elastic half-space under a circular patch of radius sqrt(area / pi) (Johnson 1985, eq. 3.43).
    return load / (2 * Math.sqrt(area / PI) * EStar);
  }
  const raw = (load / area) * (thickness / EStar);
  const ms = readNum(rec.maxStrain);
  return ms != null ? Math.min(raw, ms * thickness) : raw;
}

/**
 * Area-preserving cross-section flattening under inward compression fraction `share` in `[0, 1)`:
 * thinner by `1 - share` along the pressure axis, wider by `1 / (1 - share)` across (`inward * across === 1`).
 * Pass `out` to reuse a pre-allocated object with zero GC.
 */
export function ovalOf(share, out = null) {
  if (typeof share !== 'number' || !Number.isFinite(share) || share < 0 || share >= 1) {
    throw new RangeError(`ovalOf: share must lie in [0, 1) (got ${share})`);
  }
  const inward = 1 - share;
  const across = 1 / inward;
  if (out) {
    out.inward = inward;
    out.across = across;
    return out;
  }
  return { inward, across };
}

/** Validates a softness values table, its SI bounds, citations, and absence of stored levels. */
export function validateSoftnessTable(table, sources = SOFTNESS_SOURCES) {
  const errors = [];
  if (!table || typeof table !== 'object') return { ok: false, errors: ['table must be an object'] };
  const checkQ = (q, where, loMin, hiMax, strictHi = false) => {
    if (!q || typeof q !== 'object') { errors.push(`${where} must be a sourced quantity`); return; }
    if (!BASIS.includes(q.basis)) errors.push(`${where}.basis "${q.basis}" is unknown`);
    if (typeof q.src !== 'string' || resolveSource(q.src, sources) === null) errors.push(`${where}.src "${q.src}" does not resolve`);
    const okNums = [q.lo, q.value, q.hi].every((v) => typeof v === 'number' && Number.isFinite(v));
    if (!okNums || !(q.lo <= q.value && q.value <= q.hi)) errors.push(`${where} needs ordered finite lo <= value <= hi`);
    if (okNums && (q.lo < loMin || (strictHi ? q.hi >= hiMax : q.hi > hiMax))) errors.push(`${where} lies outside [${loMin}, ${hiMax}${strictHi ? ')' : ']'}`);
  };
  for (const [key, row] of Object.entries(table)) {
    if (!row || typeof row !== 'object') { errors.push(`${key} must be an object`); continue; }
    for (let k = 0; k < FORBIDDEN_STORED_KEYS.length; k++) {
      if (FORBIDDEN_STORED_KEYS[k] in row) errors.push(`${key} must not store hand-typed "${FORBIDDEN_STORED_KEYS[k]}"`);
    }
    const isFlowOrLoose = row.state === 'flows' || row.state === 'loose';
    if (row.fallback != null) {
      if (typeof row.fallback !== 'string' || !own(table, row.fallback)) errors.push(`${key}.fallback "${row.fallback}" does not exist`);
    } else if (row.modulus == null) {
      if (!isFlowOrLoose) errors.push(`${key}.modulus is null on solid row without fallback`);
    } else {
      checkQ(row.modulus, `${key}.modulus`, 50, 1e13);
      if (row.modulus.loadCase !== null && !LOAD_CASES.includes(row.modulus.loadCase)) {
        errors.push(`${key}.modulus.loadCase "${row.modulus.loadCase}" is unknown`);
      }
    }
    if (row.poisson != null) checkQ(row.poisson, `${key}.poisson`, -0.999, 0.5, true);
    else if (row.modulus != null) errors.push(`${key}.poisson is required when modulus is present`);
    if (row.layerThickness != null) checkQ(row.layerThickness, `${key}.layerThickness`, 1e-6, 2.0);
    if (row.maxStrain != null) checkQ(row.maxStrain, `${key}.maxStrain`, 1e-4, 1.0);
    if (row.recovery != null) checkQ(row.recovery, `${key}.recovery`, 1e-4, 1e6);
    if (row.markStays != null && (typeof row.markStays !== 'number' || !Number.isFinite(row.markStays) || row.markStays < 0 || row.markStays > 1)) {
      errors.push(`${key}.markStays must lie in [0, 1]`);
    }
    if (row.bendStiffness != null) checkQ(row.bendStiffness, `${key}.bendStiffness`, 1e-9, 100);
    if (row.areaMass != null) checkQ(row.areaMass, `${key}.areaMass`, 1e-4, 50);
    if (row.strength != null) checkQ(row.strength, `${key}.strength`, 1, 1e12);
    if (row.lossFactor != null) checkQ(row.lossFactor, `${key}.lossFactor`, 1e-6, 10);
  }
  return { ok: errors.length === 0, errors };
}
