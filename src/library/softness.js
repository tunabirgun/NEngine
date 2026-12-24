/**
 * NEngine Material Softness, Levels & Contact Mechanics (Pure Textbook Formulas)
 *
 * SI units throughout: metres, newtons, pascals, seconds, kg/m2, N m, dimensionless fractions.
 *
 *   - `softnessOf(material, table)`      — Resolves elasticity record (name, alias, `MATERIALS`, `fallback`)
 *   - `giveUnder(material, opts)`        — Indentation depth (m) with working thickness `H` and soft cubic stop
 *   - `yieldUnder(material, spec)`       — Thin wrapper over `giveUnder` (`area` -> `radius`)
 *   - `softnessLevel(material, opts)`    — Level 0..5 from firm hand press (50 N, r = 40 mm), computed never stored
 *   - `bendLevel(material, opts)`        — Bending level 0..4 from Peirce bending length `(B / (m g))^(1/3)`
 *   - `complianceOf(material, opts)`     — Working-thickness compliance `(1 - nu^2) H / E` (`0` for hard solids)
 *   - `shareOfYield(a, b, opts)`         — Springs-in-series dimensionless share (`{ a, b }`, `{ 0, 0 }` for hard)
 *   - `splitDepth(a, b, opts)`           — Two-stop overlap split `{ a, b, left }` (`left > 0` = crush fault)
 *   - `markWidth(a, b, opts)`            — Contact mark width `2 a` (m) from curvature, depth, and layer `H`
 *   - `ovalOf(share, optsOrOut)`         — Cross-section flattening with Poisson factor `beta = nu / (1 - nu)`
 *   - `lipHeight(material, opts)`        — Volume-displaced rim lip height beside a dent, capped at `depth / 2`
 *   - `depthLeft(contact, t, opts)`      — Pure time-dependent depth (slow onset, exponential return, `markStays`)
 *   - `limitOf(bodyPart, opts)`          — Body tissue press limits `{ ordinary: 0.8 S, stop: S }` in metres
 *   - `validateSoftnessTable(t, src)`    — Provenance, SI unit bounds, and planted-fault checker
 *
 * Every function takes a material name or a plain record `{ modulus, poisson, layerThickness, maxStrain }`
 * (numbers in SI units; an optional `stop` in metres replaces `maxStrain * layerThickness`).
 * Zero heap allocation in per-frame calls when `out` is supplied; zero iterative loops.
 */

import { BASIS, GRAVITY, LOAD_CASES, MATERIALS, materialKeyOf, resolveSource } from './physical.js';
import { SOFTNESS_ALIASES, SOFTNESS_SOURCES, SOFTNESS_TABLE } from './softness_table.js';

export { SOFTNESS_ALIASES, SOFTNESS_SOURCES, SOFTNESS_TABLE };

/** Solids at or above 0.5 GPa (wood, stone, steel, glass) are treated as rigid in soft contacts. */
export const RIGID_MODULUS = 5e8;

/** Hand-press depth borders (mm) for softness levels 0..5 (`0.1, 1, sqrt(10), 10, 10*sqrt(10)`). */
export const SOFTNESS_BORDERS_MM = Object.freeze([0.1, 1, 10 ** 0.5, 10, 10 ** 1.5]);
export const SOFTNESS_LEVEL_NAMES = Object.freeze(['hard', 'firm', 'tough', 'yielding', 'soft', 'very soft']);

/** Peirce bending-length borders (mm) for cloth/sheet bend levels 0..4. */
export const BEND_BORDERS_MM = Object.freeze([15, 30, 60, 200]);
export const BEND_LEVEL_NAMES = Object.freeze(['flows', 'falls in folds', 'stiff folds', 'holds as a sheet', 'board']);

/** Reference presses (`force` N, `radius` m) from SOFTNESS.md table 1. */
export const REFERENCE_PRESSES = Object.freeze({
  finger: Object.freeze({ force: 5, radius: 0.007 }),
  hand: Object.freeze({ force: 50, radius: 0.040 }),
  sit: Object.freeze({ force: 588, radius: 0.174 }),
  fall: Object.freeze({ force: 5600, radius: 0.100 }),
  foot: Object.freeze({ force: 735, radius: 0.055 }),
});

const PI = Math.PI;
const LN10 = Math.LN10;
const DEFAULT_CONTACT_RADIUS = 0.060;
const FORBIDDEN_STORED_KEYS = Object.freeze(['level', 'levelLow', 'levelHigh', 'level_low', 'level_high', 'bendLevel', 'bend_level']);
const _giveScratch = { force: 0, radius: 0.04, thickness: undefined, table: undefined };

const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const readNum = (field) => (typeof field === 'number' ? field : field && typeof field === 'object' ? field.value : null);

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

function lookupRaw(material, table = SOFTNESS_TABLE) {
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
      if (readNum(row.modulus) !== null) return row;
      if (row.fallback && typeof row.fallback === 'string') { name = row.fallback; continue; }
      return row;
    }
    throw new RangeError(`softnessOf: unknown material "${material}"`);
  }
  if (material && typeof material === 'object') return material;
  throw new RangeError(`softnessOf: material must be a name or elasticity record (got ${material})`);
}

/**
 * Resolves a material name, alias, registry key, `fallback` chain, or inline elasticity object.
 * Throws `RangeError` when unknown or lacking a numeric modulus (`null` never silently reads as `0`).
 */
export function softnessOf(material, table = SOFTNESS_TABLE) {
  const row = lookupRaw(material, table);
  if (readNum(row.modulus) === null) {
    const label = typeof material === 'string' ? `"${material}"` : 'material';
    throw new RangeError(`softnessOf: ${label} has null modulus (state="${row.state ?? 'unknown'}")`);
  }
  return assertRecord(row, typeof material === 'string' ? material : 'material', 'softnessOf');
}

/** Working thickness `H = 1 / (1/h + 2/(pi*a))`; for a bulk solid (`h == null`), `H = pi*a/2`. */
function workingThickness(layer, radius) {
  const invLayer = layer != null ? 1 / layer : 0;
  return 1 / (invLayer + 2 / (PI * radius));
}

function effectiveCompliance(rec, radius, thicknessOverride) {
  const E = readNum(rec.modulus);
  if (E >= RIGID_MODULUS) return 0;
  const nu = readNum(rec.poisson);
  const h = thicknessOverride !== undefined
    ? (thicknessOverride === null ? null : assertPositive(thicknessOverride, 'thickness', 'complianceOf'))
    : readNum(rec.layerThickness);
  return ((1 - nu * nu) * workingThickness(h, radius)) / E;
}

function stopOf(rec, thicknessOverride) {
  const E = readNum(rec.modulus);
  if (E >= RIGID_MODULUS) return 0;
  const h = thicknessOverride !== undefined
    ? (thicknessOverride === null ? null : assertPositive(thicknessOverride, 'thickness', 'splitDepth'))
    : readNum(rec.layerThickness);
  if (thicknessOverride === undefined && rec.stop != null) return assertPositive(rec.stop, 'stop', 'splitDepth');
  if (h == null) return Infinity;
  const ms = readNum(rec.maxStrain);
  return ms != null ? ms * h : h;
}

/**
 * Indentation depth (m) of a circular press (`force` N, `radius` m) using one working thickness
 * `H = 1 / (1/h + 2/(pi*a))` and smooth cubic stop `d = x / (1 + (x/S)^3)^(1/3)`.
 * Solids without a finite layer or stop return `x` directly. Zero allocation.
 */
export function giveUnder(material, spec) {
  if (!spec || typeof spec !== 'object') {
    throw new RangeError('giveUnder: options object with force and radius is required');
  }
  const table = spec.table ?? SOFTNESS_TABLE;
  const rec = softnessOf(material, table);
  const force = assertNonNegative(spec.force, 'force', 'giveUnder');
  const radius = assertPositive(spec.radius, 'radius', 'giveUnder');
  const h = spec.thickness !== undefined
    ? (spec.thickness === null ? null : assertPositive(spec.thickness, 'thickness', 'giveUnder'))
    : readNum(rec.layerThickness);
  if (force === 0) return 0;

  const E = readNum(rec.modulus);
  const nu = readNum(rec.poisson);
  const p = force / (PI * radius * radius);
  const H = workingThickness(h, radius);
  const x = (p * (1 - nu * nu) * H) / E;
  const ms = readNum(rec.maxStrain);
  if (h == null || ms == null) return x;
  const S = ms * h;
  const ratio = x / S;
  return x / Math.cbrt(1 + ratio * ratio * ratio);
}

/**
 * Backward-compatible thin wrapper over `giveUnder` (`area` converts to `radius = sqrt(area / pi)`).
 */
export function yieldUnder(material, spec) {
  if (!spec || typeof spec !== 'object') {
    throw new RangeError('yieldUnder: options object with load and area or radius is required');
  }
  if (spec.model !== undefined && spec.model !== 'winkler' && spec.model !== 'hertz') {
    throw new RangeError(`yieldUnder: unknown contact model "${spec.model}"`);
  }
  const force = spec.force !== undefined ? spec.force : spec.load;
  assertNonNegative(force, 'load', 'yieldUnder');
  let radius;
  if (spec.radius !== undefined) {
    radius = assertPositive(spec.radius, 'radius', 'yieldUnder');
  } else {
    const area = assertPositive(spec.area, 'area', 'yieldUnder');
    radius = Math.sqrt(area / PI);
  }
  _giveScratch.force = force;
  _giveScratch.radius = radius;
  _giveScratch.thickness = spec.thickness;
  _giveScratch.table = spec.table;
  return giveUnder(material, _giveScratch);
}

/** Softness level 0..5 computed from firm hand press (50 N, radius 40 mm); never stored. */
export function softnessLevel(material, opts = null) {
  _giveScratch.force = REFERENCE_PRESSES.hand.force;
  _giveScratch.radius = REFERENCE_PRESSES.hand.radius;
  _giveScratch.thickness = opts?.thickness;
  _giveScratch.table = opts?.table;
  const depthMm = giveUnder(material, _giveScratch) * 1000;
  let lvl = 0;
  for (let i = 0; i < SOFTNESS_BORDERS_MM.length; i++) {
    if (depthMm >= SOFTNESS_BORDERS_MM[i]) lvl++;
  }
  return lvl;
}

/** Peirce bending length `c = (B / (m g))^(1/3)` (m), or `null` when bending data is absent. */
export function bendingLength(material, opts = null) {
  const row = lookupRaw(material, opts?.table ?? SOFTNESS_TABLE);
  const B = readNum(row.bendStiffness);
  const m = readNum(row.areaMass);
  if (B == null || m == null) return null;
  assertPositive(B, 'bendStiffness', 'bendingLength');
  assertPositive(m, 'areaMass', 'bendingLength');
  return Math.cbrt(B / (m * GRAVITY));
}

/** Cloth/sheet bend level 0..4 computed from Peirce bending length, or `null` when absent. */
export function bendLevel(material, opts = null) {
  const c = bendingLength(material, opts);
  if (c === null) return null;
  const cMm = c * 1000;
  let lvl = 0;
  for (let i = 0; i < BEND_BORDERS_MM.length; i++) {
    if (cMm >= BEND_BORDERS_MM[i]) lvl++;
  }
  return lvl;
}

/**
 * Working-thickness compliance `(1 - nu^2) H / E` (m/Pa); `0` for rigid solids (`E >= RIGID_MODULUS`).
 * Second argument accepts numeric `thickness` (legacy) or `{ thickness, radius, table }`.
 */
export function complianceOf(material, thicknessOrOpts = undefined, tableArg = SOFTNESS_TABLE) {
  const isOpts = thicknessOrOpts !== null && typeof thicknessOrOpts === 'object';
  const table = isOpts ? (thicknessOrOpts.table ?? SOFTNESS_TABLE) : tableArg;
  const thickness = isOpts ? thicknessOrOpts.thickness : thicknessOrOpts;
  const radius = isOpts && thicknessOrOpts.radius !== undefined
    ? assertPositive(thicknessOrOpts.radius, 'radius', 'complianceOf')
    : DEFAULT_CONTACT_RADIUS;
  const rec = softnessOf(material, table);
  return effectiveCompliance(rec, radius, thickness);
}

/**
 * Plain springs-in-series dimensionless yield share `{ a, b }` using working thickness `H`.
 * Two solids at `>= RIGID_MODULUS` return `{ a: 0, b: 0 }`. Zero GC when `opts.out` is passed.
 */
export function shareOfYield(a, b, opts = null) {
  const table = opts?.table ?? SOFTNESS_TABLE;
  const radius = opts?.radius !== undefined ? assertPositive(opts.radius, 'radius', 'shareOfYield') : DEFAULT_CONTACT_RADIUS;
  const out = opts?.out ?? { a: 0, b: 0 };
  const cA = effectiveCompliance(softnessOf(a, table), radius, opts?.thicknessA);
  const cB = effectiveCompliance(softnessOf(b, table), radius, opts?.thicknessB);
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
 * Splits total overlap `depth` (m) between two touching materials with physical stops `SA`, `SB`.
 * Returns `{ a, b, left }` in metres (`a + b + left === depth`). `left > 0` means both sides hit
 * their stop (`LIMB_CRUSHED`). `opts.stopA`, `opts.stopB` (m) replace a stop, such as flesh plus cloth. Two rigid solids (`>= RIGID_MODULUS`) return `{ a: 0, b: 0, left: depth }`.
 * Zero GC when `opts.out` is supplied.
 */
export function splitDepth(a, b, opts) {
  if (!opts || typeof opts !== 'object') {
    throw new RangeError('splitDepth: options object with depth is required');
  }
  const depth = assertNonNegative(opts.depth, 'depth', 'splitDepth');
  const radius = opts.radius !== undefined ? assertPositive(opts.radius, 'radius', 'splitDepth') : DEFAULT_CONTACT_RADIUS;
  const table = opts.table ?? SOFTNESS_TABLE;
  const out = opts.out ?? { a: 0, b: 0, left: 0 };

  const recA = softnessOf(a, table);
  const recB = softnessOf(b, table);
  const cA = effectiveCompliance(recA, radius, opts.thicknessA);
  const cB = effectiveCompliance(recB, radius, opts.thicknessB);
  const total = cA + cB;
  if (total === 0 || depth === 0) {
    out.a = 0;
    out.b = 0;
    out.left = depth;
    return out;
  }
  const sA = opts.stopA ?? stopOf(recA, opts.thicknessA);
  const sB = opts.stopB ?? stopOf(recB, opts.thicknessB);
  let dA = Math.min((depth * cA) / total, sA);
  let dB = Math.min(depth - dA, sB);
  dA = Math.min(depth - dB, sA);
  const left = depth - dA - dB;
  out.a = dA;
  out.b = dB;
  out.left = left > 1e-15 ? left : 0;
  return out;
}

/**
 * Contact mark width `2 * a` (m) where half-width `a = sqrt(k * R * depth)`, `1/R = 1/R_A + 1/R_B`
 * (flat = Infinity), and `k = 1 + H/h` of the softer side evaluated once at `a0 = sqrt(2 * R * depth)`.
 * Never wider than `maxWidth` (width of the narrower thing). No loop, zero allocation.
 * `opts.minDepth` (m) keeps `a0` finite for a first touch; `opts.out` receives the half width `a`, the
 * first guess `a0`, and the working thicknesses `hA`, `hB` (the edge beside the mark fades over them).
 */
export function markWidth(a, b, opts) {
  if (!opts || typeof opts !== 'object') {
    throw new RangeError('markWidth: options object with depth and curvature radius is required');
  }
  const depth = assertNonNegative(opts.depth, 'depth', 'markWidth');
  const minDepth = assertNonNegative(opts.minDepth ?? 0, 'minDepth', 'markWidth');
  const out = opts.out ?? null;
  const guess = depth > minDepth ? depth : minDepth;
  if (guess === 0) {
    if (out) { out.a = 0; out.a0 = 0; out.hA = 0; out.hB = 0; }
    return 0;
  }
  const rA = opts.radiusA ?? Infinity;
  const rB = opts.radiusB ?? Infinity;
  const invR = (Number.isFinite(rA) ? 1 / assertPositive(rA, 'radiusA', 'markWidth') : 0)
    + (Number.isFinite(rB) ? 1 / assertPositive(rB, 'radiusB', 'markWidth') : 0);
  if (!(invR > 0)) {
    throw new RangeError('markWidth: at least one finite positive curvature radius (radiusA or radiusB) is required');
  }
  const R = 1 / invR;
  const a0 = Math.sqrt(2 * R * guess);
  const table = opts.table ?? SOFTNESS_TABLE;
  const recA = softnessOf(a, table);
  const recB = softnessOf(b, table);
  const layerA = opts.thicknessA !== undefined ? opts.thicknessA : readNum(recA.layerThickness);
  const layerB = opts.thicknessB !== undefined ? opts.thicknessB : readNum(recB.layerThickness);
  const useA = effectiveCompliance(recA, a0, opts.thicknessA) >= effectiveCompliance(recB, a0, opts.thicknessB);
  const softH = useA ? layerA : layerB;
  const hA = workingThickness(layerA, a0);
  const hB = workingThickness(layerB, a0);
  const k = softH != null ? 1 + (useA ? hA : hB) / softH : 1;
  let width = 2 * Math.sqrt(k * R * depth);
  if (opts.maxWidth !== undefined && Number.isFinite(opts.maxWidth)) {
    const cap = assertPositive(opts.maxWidth, 'maxWidth', 'markWidth');
    if (cap < width) width = cap;
  }
  if (out) { out.a = 0.5 * width; out.a0 = a0; out.hA = hA; out.hB = hB; }
  return width;
}

/**
 * Cross-section flattening under fractional thinning `share = depth / fullThickness` in `[0, 1)`:
 *   inward = 1 - share
 *   across = 1 + beta * (1 / (1 - share) - 1),   beta = nu / (1 - nu)
 * Poisson `0.5` keeps exact area (`inward * across === 1`); Poisson `0` does not widen (`across === 1`).
 * Accepts `(share, out)` or `(share, { poisson, out })`. Zero allocation when `out` is supplied.
 */
export function ovalOf(share, optsOrOut = null) {
  if (typeof share !== 'number' || !Number.isFinite(share) || share < 0 || share >= 1) {
    throw new RangeError(`ovalOf: share must lie in [0, 1) (got ${share})`);
  }
  let poisson = 0.5;
  let out = null;
  if (optsOrOut && typeof optsOrOut === 'object') {
    if ('poisson' in optsOrOut || 'out' in optsOrOut) {
      if (optsOrOut.poisson !== undefined) poisson = optsOrOut.poisson;
      out = optsOrOut.out ?? null;
    } else {
      out = optsOrOut;
    }
  }
  if (typeof poisson !== 'number' || !Number.isFinite(poisson) || poisson < 0 || poisson > 0.5) {
    throw new RangeError(`ovalOf: poisson must lie in [0, 0.5] (got ${poisson})`);
  }
  const beta = poisson / (1 - poisson);
  const inward = 1 - share;
  const across = 1 + beta * (1 / inward - 1);
  if (out) {
    out.inward = inward;
    out.across = across;
    return out;
  }
  return { inward, across };
}

/**
 * Mean displaced lip height (m) beside a dent of `depth` and `radius` in a large surface:
 *   lip = min(beta * depth * a^2 / ((a + H)^2 - a^2), depth / 2)
 */
export function lipHeight(material, opts) {
  if (!opts || typeof opts !== 'object') {
    throw new RangeError('lipHeight: options object with depth and radius is required');
  }
  const depth = assertNonNegative(opts.depth, 'depth', 'lipHeight');
  const radius = assertPositive(opts.radius, 'radius', 'lipHeight');
  if (depth === 0) return 0;
  const rec = softnessOf(material, opts.table ?? SOFTNESS_TABLE);
  const nu = readNum(rec.poisson);
  const beta = nu / (1 - nu);
  if (beta <= 0) return 0;
  const h = opts.thickness !== undefined
    ? (opts.thickness === null ? null : assertPositive(opts.thickness, 'thickness', 'lipHeight'))
    : readNum(rec.layerThickness);
  const H = workingThickness(h, radius);
  const ringArea = (radius + H) * (radius + H) - radius * radius;
  const raw = (beta * depth * radius * radius) / ringArea;
  return raw < depth * 0.5 ? raw : depth * 0.5;
}

function evalSingleDepthLeft(c, t, table) {
  if (!c || typeof c !== 'object') throw new RangeError('depthLeft: contact must be an object');
  const depth = assertNonNegative(c.depth, 'depth', 'depthLeft');
  const t0 = c.t0 ?? c.since ?? -Infinity;
  const t1 = c.t1 ?? c.until ?? Infinity;
  if (t1 < t0) throw new RangeError(`depthLeft: t1 (${t1}) must be >= t0 (${t0})`);
  if (depth === 0 || t < t0) return 0;

  const rec = c.material !== undefined && c.material !== null ? lookupRaw(c.material, table) : null;
  const rawRec = c.recovery !== undefined ? c.recovery : readNum(rec?.recovery);
  const recovery = rawRec != null ? assertPositive(rawRec, 'recovery', 'depthLeft') : 0.1;
  const rawStays = c.markStays !== undefined ? c.markStays : (rec?.markStays ?? 0);
  const stays = rawStays == null ? 0 : rawStays;
  if (typeof stays !== 'number' || !Number.isFinite(stays) || stays < 0 || stays > 1) {
    throw new RangeError(`depthLeft: markStays must lie in [0, 1] (got ${stays})`);
  }

  const slowOnset = recovery > 1 && Number.isFinite(t0);
  if (t <= t1) {
    return slowOnset ? depth * (1 - Math.exp((-LN10 * (t - t0)) / recovery)) : depth;
  }
  const peak = slowOnset ? depth * (1 - Math.exp((-LN10 * (t1 - t0)) / recovery)) : depth;
  if (stays >= 1) return peak;
  return peak * (stays + (1 - stays) * Math.exp((-LN10 * (t - t1)) / recovery));
}

/**
 * Pure time-dependent remaining depth (m) for one contact `{ depth, t0, t1, material?, recovery?,
 * markStays? }` or an array of marks on the same spot (deepest wins, never sum).
 * Slow materials (`recovery > 1 s`) ramp in exponentially; after `recovery` seconds past `t1`,
 * 10 % remains when `markStays === 0`, and 100 % remains when `markStays === 1`. Zero state, zero GC.
 */
export function depthLeft(contact, t, opts = null) {
  if (typeof t !== 'number' || !Number.isFinite(t)) {
    throw new RangeError(`depthLeft: time t must be finite (got ${t})`);
  }
  const table = opts?.table ?? SOFTNESS_TABLE;
  if (Array.isArray(contact)) {
    let best = 0;
    for (let i = 0; i < contact.length; i++) {
      const d = evalSingleDepthLeft(contact[i], t, table);
      if (d > best) best = d;
    }
    return best;
  }
  return evalSingleDepthLeft(contact, t, table);
}

/**
 * Body-part pressing limits `{ ordinary, stop }` in metres (`0.8 * S` and `S = maxStrain * layer`).
 * Zero GC when `opts.out` is passed.
 */
export function limitOf(bodyPart, opts = null) {
  const table = opts?.table ?? SOFTNESS_TABLE;
  const rec = softnessOf(bodyPart, table);
  const h = opts?.thickness !== undefined ? assertPositive(opts.thickness, 'thickness', 'limitOf') : readNum(rec.layerThickness);
  const ms = readNum(rec.maxStrain);
  if (h == null || ms == null) {
    throw new RangeError(`limitOf: "${bodyPart}" lacks layerThickness or maxStrain`);
  }
  const stop = ms * h;
  const ordinary = 0.8 * stop;
  if (opts?.out) {
    opts.out.ordinary = ordinary;
    opts.out.stop = stop;
    return opts.out;
  }
  return { ordinary, stop };
}

const STRENGTH_KINDS = Object.freeze(['tensile', 'compressive', 'bending']);
const FAILURE_MODES = Object.freeze([
  'bends', 'dents', 'tears', 'splinters', 'shatters', 'crumbles',
  'crushes', 'cuts_clean', 'bursts', 'stretches', 'does_not_break',
]);
const SOUND_FAMILIES_OBS = Object.freeze([
  'click', 'clack', 'ring', 'thud', 'crack', 'crunch',
  'crackle', 'rustle', 'squeak', 'slap', 'squelch', 'splash', 'silent',
]);

/** Validates a softness values table, its SI bounds, citations, and absence of stored levels. */
export function validateSoftnessTable(table, sources = SOFTNESS_SOURCES) {
  const errors = [];
  if (!table || typeof table !== 'object') return { ok: false, errors: ['table must be an object'] };
  const checkSrc = (src, where) => {
    const keys = Array.isArray(src) ? src : [src];
    if (keys.length === 0) { errors.push(`${where}.src must be non-empty`); return; }
    for (let i = 0; i < keys.length; i++) {
      if (typeof keys[i] !== 'string' || resolveSource(keys[i], sources) === null) {
        errors.push(`${where}.src "${keys[i]}" does not resolve`);
      }
    }
  };
  const checkQ = (q, where, loMin, hiMax, strictHi = false) => {
    if (!q || typeof q !== 'object') { errors.push(`${where} must be a sourced quantity`); return; }
    if (!BASIS.includes(q.basis)) errors.push(`${where}.basis "${q.basis}" is unknown`);
    checkSrc(q.src, where);
    const okNums = [q.lo, q.value, q.hi].every((v) => typeof v === 'number' && Number.isFinite(v));
    if (!okNums || !(q.lo <= q.value && q.value <= q.hi)) errors.push(`${where} needs ordered finite lo <= value <= hi`);
    if (okNums && (q.lo < loMin || (strictHi ? q.hi >= hiMax : q.hi > hiMax))) errors.push(`${where} lies outside [${loMin}, ${hiMax}${strictHi ? ')' : ']'}`);
  };
  const checkObs = (obs, where, allowed) => {
    if (!obs || typeof obs !== 'object') { errors.push(`${where} must be a judged observation object`); return; }
    if (obs.basis !== 'judged') errors.push(`${where}.basis must be "judged" (got "${obs.basis}")`);
    checkSrc(obs.src, where);
    if (typeof obs.value !== 'string' || !allowed.includes(obs.value)) errors.push(`${where}.value "${obs.value}" is unknown`);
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
    if (row.strength != null) checkQ(row.strength, `${key}.strength`, 1e4, 5e9);
    if (row.strengthKind != null && !STRENGTH_KINDS.includes(row.strengthKind)) {
      errors.push(`${key}.strengthKind "${row.strengthKind}" is unknown`);
    }
    if (row.tensile != null) checkQ(row.tensile, `${key}.tensile`, 1e4, 5e9);
    if (row.toughness != null) checkQ(row.toughness, `${key}.toughness`, 1e4, 2e8);
    if (row.strainAtBreak != null) checkQ(row.strainAtBreak, `${key}.strainAtBreak`, 1e-4, 25);
    if (row.failureMode != null) checkObs(row.failureMode, `${key}.failureMode`, FAILURE_MODES);
    if (row.lossFactor != null) checkQ(row.lossFactor, `${key}.lossFactor`, 1e-5, 1.0);
    if (row.soundFamily != null) checkObs(row.soundFamily, `${key}.soundFamily`, SOUND_FAMILIES_OBS);
    if (row.waterUptake != null) checkQ(row.waterUptake, `${key}.waterUptake`, 1e-5, 5.0);
    if (row.wetFriction != null) checkQ(row.wetFriction, `${key}.wetFriction`, 0.05, 3.0);
    if (row.wetStrength != null) checkQ(row.wetStrength, `${key}.wetStrength`, 0.05, 2.0);
    if (row.soakTime != null) checkQ(row.soakTime, `${key}.soakTime`, 0.1, 1e6);
    if (row.dryTime != null) checkQ(row.dryTime, `${key}.dryTime`, 0.1, 1e7);
  }
  return { ok: errors.length === 0, errors };
}
