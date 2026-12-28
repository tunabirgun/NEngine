/**
 * NEngine Visible Soft Surface Indentation & Viscoelastic Recovery
 *
 * Pure frame-safe deformation of soft objects (cushions, sofa/armchair seats and backs,
 * mattresses, pillows, poufs, floor cushions, bean bags) driven directly by physical material
 * properties in `softness.js`:
 *
 *   - `pressSoft(thing, contacts, timeOrOpts)` — Deforms soft surfaces and attached piping/seams
 *                                                as a pure function of time (zero state, zero GC)
 *   - `seatSinkOf(thing, opts)`                — Shared seat-sink depth (m) for both `pressSoft()`
 *                                                and seated-posture hip height (`giveUnder()`)
 *   - `prepareSoft(thing, opts)`               — Marks soft parts dynamic before `bakeStaticGroup()`
 *   - `softInfoOf(thing)`                      — Reports soft surfaces, materials, and triangle cost
 *   - `createPillow`, `createFloorCushion`, `createPouf`, `createBeanBag`, `createFeatherBed`
 *
 * Mechanics:
 *   - Depth from `giveUnder()` (working thickness `H` with smooth cubic stop `maxStrain * thickness`)
 *   - Lateral spread length from Pasternak/Kerr elastic foundation (`sqrt(G_cover * h / E*)`):
 *     stiff covers (leather, heavy weave) make a wide, gently sloped dent; loose down makes a
 *     narrow pocket
 *   - Gentle volume-displaced rim swell outside the dent shoulder + side-wall bulge; bottom face
 *     and rigid frame parts stay pinned at 0 shift
 *   - Lazy conformal Red-Green top-surface refinement (Bank, Sherman & Weiser 1983) on first press
 *     only, preserving watertight closed outward-wound manifolds (`rim === 0`) and 0 cost when
 *     untouched; an unpressed cushion always shows its own first geometry, pressed before or not
 *   - Pure viscoelastic recovery & remaining prints (`markStays`) via `depthLeft()`; zero
 *     cross-frame state, bit-identical in any frame order
 */

import * as T from '../core/three.js';
import { clamp } from '../core/math.js';
import { updateVertexNormals } from '../core/vertex_normals.js';
import { tagFurniture } from '../validation/spatial_tags.js';
import { anchorsOf, tagAnchors } from './anchors.js';
import { expose, seat as standAt, solidSpan, uid } from './common.js';
import { GRAVITY, materialKeyOf } from './physical.js';
import { cushion as buildCushion, evenly, filleted, loft as buildLoft, sweep as buildSweep } from './seating/forms.js';
import { RIGID_MODULUS, complianceOf, depthLeft, giveUnder, softnessOf } from './softness.js';

const PI = Math.PI;
const LN10 = Math.LN10;
const UP_VEC = [0, 1, 0];
const FRONT_VEC = [0, 0, 1];
const DEFAULT_SEAT_LOAD = 75 * GRAVITY * 0.8; // ~588.4 N carried by the seat for a 75 kg sitter
const DEFAULT_SEAT_AREA = 0.095;              // m^2 seated contact area (588 N at 6.2 kPa, PMC13612159)
const DEFAULT_RAMP = 0.35;                    // s smooth onset when load arrives
const RECOVERY_CUTOFF = 1e-4;                 // return bit-identically to rest below 0.01%
const SKIRT_PER_DEPTH = 1.3;                  // cloth cannot fold sharply: a deep dent needs a wide edge

/** Contact footprint presets (`rx` across, `rzBack` behind `at`, `rzFront` ahead of `at`, `area` m^2). */
export const SOFT_CONTACT_SHAPES = Object.freeze({
  buttock: Object.freeze({ rx: 0.235, rzBack: 0.17, rzFront: 0.37, area: 0.095, power: 4, core: 0.72, body: 'buttock' }),
  back: Object.freeze({ rx: 0.17, rzBack: 0.18, rzFront: 0.18, area: 0.095, power: 2, core: 0.45, body: 'buttock' }),
  hand: Object.freeze({ rx: 0.055, rzBack: 0.060, rzFront: 0.072, area: 0.012, power: 2, core: 0.45, body: 'palm' }),
  head: Object.freeze({ rx: 0.088, rzBack: 0.095, rzFront: 0.095, area: 0.026, power: 2, core: 0.45, body: 'thigh' }),
  elbow: Object.freeze({ rx: 0.042, rzBack: 0.050, rzFront: 0.050, area: 0.0066, power: 2, core: 0.45, body: 'elbow' }),
  knee: Object.freeze({ rx: 0.052, rzBack: 0.055, rzFront: 0.055, area: 0.0090, power: 2, core: 0.45, body: 'knee' }),
});

// Part-name patterns for automatic soft-surface discovery on catalog furniture.
const SOFT_PART_RE = /\.(cushion|mattress|pad|pillow|pouf|beanbag|floorCushion|bolster|quilt|quilting)$/i;
const SOFT_BACK_RE = /\.(back|quilting)$/i;
const SOFT_SEAT_RE = /\.(seat|body)$/i;
const FOLLOWER_PART_RE = /\.(piping|welt|seam|band|button)$/i;
const RIGID_PART_RE = /\.(leg|foot|rail|frame|deck|base|plinth|carcass|stile|ply|slat|tube|bar|column|spine|yoke|mount|inlay|cap|boss|stretcher|crest|splat|hoop|ring|apron|armRoll|backRoll|arm|facing|paw)$/i;

// Effective cover membrane stiffness G_cover (N/m) for Pasternak spread length `sqrt(G_cover * h / E*)`.
const COVER_MEMBRANE = Object.freeze({
  leather: 2400,    // taut hide bridges load into a wide, smooth basin
  upholstery: 900,  // woven upholstery fabric
  wool: 750,        // heavy wool cloth / velvet
  linen: 650,
  cotton: 600,
  velvet: 700,
  silk: 500,
  none: 85,         // loose ticking / bare soft fill (down pockets steeply)
});

// Module-scoped scratch buffers for zero-GC per-frame evaluation.
const _invMat = new T.Matrix4();
const _v0 = new T.Vector3();
const _v1 = new T.Vector3();
const _v2 = new T.Vector3();
const _dirLocal = new T.Vector3();
const _axisWorld = new T.Vector3();

// Per-thing and per-mesh state caches (never leaked onto geometry/userData, zero per-frame allocs).
const thingCache = new WeakMap();
const meshStates = new WeakMap();

// Scratch pool of prepared local-space contacts (resized only if a call exceeds capacity).
let _cCap = 16;
let _cX = new Float64Array(_cCap);
let _cY = new Float64Array(_cCap);
let _cZ = new Float64Array(_cCap);
let _cRx = new Float64Array(_cCap);
let _cRzB = new Float64Array(_cCap);
let _cRzF = new Float64Array(_cCap);
let _cCos = new Float64Array(_cCap);
let _cSin = new Float64Array(_cCap);
let _cDepth = new Float64Array(_cCap);
let _cSpread = new Float64Array(_cCap);
let _cSwell = new Float64Array(_cCap);
let _cBulge = new Float64Array(_cCap);
let _cPower = new Float64Array(_cCap);
let _cCore = new Float64Array(_cCap);
// Precomputed per-contact invariants (filled once per contact outside vertex loop).
let _cInvRx = new Float64Array(_cCap);
let _cInvRzB = new Float64Array(_cCap);
let _cInvRzF = new Float64Array(_cCap);
let _cQRim = new Float64Array(_cCap);
let _cInvRimSpan = new Float64Array(_cCap);
let _cQSwellIn = new Float64Array(_cCap);
let _cQSwellOut = new Float64Array(_cCap);
let _cInvSwellSpan = new Float64Array(_cCap);
let _cInvSwellOut = new Float64Array(_cCap);
let _cMin0 = new Float64Array(_cCap);
let _cMax0 = new Float64Array(_cCap);
let _cMin1 = new Float64Array(_cCap);
let _cMax1 = new Float64Array(_cCap);
let _uMin0 = 0, _uMax0 = 0, _uMin1 = 0, _uMax1 = 0;

function ensureContactScratch(n) {
  if (n <= _cCap) return;
  while (_cCap < n) _cCap *= 2;
  _cX = new Float64Array(_cCap);
  _cY = new Float64Array(_cCap);
  _cZ = new Float64Array(_cCap);
  _cRx = new Float64Array(_cCap);
  _cRzB = new Float64Array(_cCap);
  _cRzF = new Float64Array(_cCap);
  _cCos = new Float64Array(_cCap);
  _cSin = new Float64Array(_cCap);
  _cDepth = new Float64Array(_cCap);
  _cSpread = new Float64Array(_cCap);
  _cSwell = new Float64Array(_cCap);
  _cBulge = new Float64Array(_cCap);
  _cPower = new Float64Array(_cCap);
  _cCore = new Float64Array(_cCap);
  _cInvRx = new Float64Array(_cCap);
  _cInvRzB = new Float64Array(_cCap);
  _cInvRzF = new Float64Array(_cCap);
  _cQRim = new Float64Array(_cCap);
  _cInvRimSpan = new Float64Array(_cCap);
  _cQSwellIn = new Float64Array(_cCap);
  _cQSwellOut = new Float64Array(_cCap);
  _cInvSwellSpan = new Float64Array(_cCap);
  _cInvSwellOut = new Float64Array(_cCap);
  _cMin0 = new Float64Array(_cCap);
  _cMax0 = new Float64Array(_cCap);
  _cMin1 = new Float64Array(_cCap);
  _cMax1 = new Float64Array(_cCap);
}

const smooth5 = (u) => {
  const c = u <= 0 ? 0 : u >= 1 ? 1 : u;
  return c * c * c * (10 + c * (6 * c - 15));
};

const triCountOf = (geo) => {
  if (!geo?.attributes?.position) return 0;
  return geo.index ? Math.floor(geo.index.count / 3) : Math.floor(geo.attributes.position.count / 3);
};

function readField(field) {
  return typeof field === 'number' ? field : field && typeof field === 'object' ? field.value : null;
}

const _giveSpec = { force: 0, radius: 0.04, thickness: undefined };
const _depthContact = { depth: 0, t0: -Infinity, t1: Infinity, recovery: 0.1, markStays: 0 };

function rampWeight(time, since, ramp) {
  if (!Number.isFinite(since) || ramp <= 0) return 1;
  return smooth5((time - since) / ramp);
}

/** Pure time-dependent depth via `depthLeft()` (with optional smooth animation ramp and `markStays`). */
function contactDepthAt(fullDepth, t, since, until, ramp, hasExplicitRamp, recoveryS, markStays) {
  if (t < since || fullDepth <= 0) return 0;
  const rec = Math.max(0.05, recoveryS);
  const useSlowOnset = !hasExplicitRamp && rec > 1 && Number.isFinite(since);
  if (useSlowOnset) {
    _depthContact.depth = fullDepth;
    _depthContact.t0 = since;
    _depthContact.t1 = until;
    _depthContact.recovery = rec;
    _depthContact.markStays = markStays;
    const d = depthLeft(_depthContact, t);
    return markStays === 0 && t > until && d < fullDepth * RECOVERY_CUTOFF ? 0 : d;
  }
  if (t <= until) return fullDepth * rampWeight(t, since, ramp);
  const peak = fullDepth * rampWeight(until, since, ramp);
  if (peak <= 0) return 0;
  _depthContact.depth = peak;
  _depthContact.t0 = -Infinity;
  _depthContact.t1 = until;
  _depthContact.recovery = rec;
  _depthContact.markStays = markStays;
  const d = depthLeft(_depthContact, t);
  return markStays === 0 && d < fullDepth * RECOVERY_CUTOFF ? 0 : d;
}

/** Pasternak / Kerr lateral skirt length (m) and rim swell ratio from material, thickness and cover. */
function spreadAndSwell(rec, thickness, coverKey) {
  const E = readField(rec.modulus);
  const nu = readField(rec.poisson);
  const EStar = E / (1 - nu * nu);
  const G = coverKey && COVER_MEMBRANE[coverKey] != null ? COVER_MEMBRANE[coverKey] : COVER_MEMBRANE.none;
  // Characteristic length l = sqrt(G_cover * h / E*), bounded to sensible visual/physical limits.
  const rawSpread = Math.sqrt((G * thickness) / Math.max(200, EStar));
  const minSpread = coverKey === 'none' || !coverKey ? 0.022 : 0.045;
  const maxSpread = coverKey === 'leather'
    ? Math.max(0.18, 1.50 * thickness)
    : (!coverKey || coverKey === 'none')
      ? Math.max(0.06, 0.55 * thickness)
      : Math.max(0.11, 1.05 * thickness);
  const spread = clamp(rawSpread, minSpread, maxSpread);
  // Higher Poisson / stiffer cover displaces a stronger rim swell; airy down collapses more locally.
  const coverBoost = coverKey === 'leather' ? 0.03 : coverKey && coverKey !== 'none' ? 0.02 : 0;
  const swellRatio = clamp(0.08 + 0.16 * Math.max(0, nu) + coverBoost, 0.06, 0.22);
  const bulgeRatio = clamp(0.10 + 0.20 * Math.max(0, nu) + coverBoost, 0.08, 0.28);
  return { spread, swellRatio, bulgeRatio };
}

/** Infers soft fill material and cover material for a mesh/thing from `nxSoft` or catalog variant. */
function inferMaterials(thing, mesh, explicit) {
  if (explicit?.material) {
    const cover = explicit.cover !== undefined
      ? explicit.cover
      : (explicit.material === 'down' ? null : 'upholstery');
    return {
      material: explicit.material,
      cover,
      recovery: explicit.recovery ?? null,
      markStays: explicit.markStays ?? null,
    };
  }
  const variant = thing.userData?.nx?.physics?.variant ?? thing.userData?.nx?.furniture?.variant ?? null;
  const mats = Array.isArray(variant?.materials) ? variant.materials : [];
  const sink = anchorsOf(thing)?.seat?.sink ?? 0;
  const meshMatName = mesh.material?.name || '';
  const meshKey = materialKeyOf(meshMatName);

  let fill = null;
  if (mats.includes('down')) fill = 'down';
  else if (mats.includes('upholstery')) fill = 'upholstery';
  else if (mats.includes('polyurethaneFoam')) {
    fill = variant?.form === 'upholstered' || sink >= 0.025 || variant?.id === 'chair.club_armchair'
      ? 'upholstery'
      : 'polyurethaneFoam';
  } else if (mats.includes('wool') || mats.includes('velvet') || mats.includes('cotton') || mats.includes('silk') || mats.includes('felt')) {
    fill = 'wool';
  } else if (meshKey === 'polyurethaneFoam' || meshKey === 'upholstery' || meshKey === 'down' || meshKey === 'wool') {
    fill = meshKey;
  }

  let cover = null;
  if (fill && fill !== 'down') {
    if (meshMatName === 'velvet') cover = 'velvet';
    else if (meshMatName === 'leather') cover = 'leather';
    else if (meshMatName === 'woolTwill') cover = 'wool';
    else if (meshMatName === 'linen') cover = 'linen';
    else if (mats.includes('leather')) cover = 'leather';
    else if (mats.includes('velvet')) cover = 'velvet';
    else if (mats.includes('wool')) cover = 'wool';
    else if (mats.includes('linen')) cover = 'linen';
    else cover = 'upholstery';
  }
  return { material: fill, cover, recovery: null, markStays: null };
}

function isMeshSoftCandidate(thing, mesh) {
  if (!mesh.isMesh || !mesh.geometry?.attributes?.position) return false;
  if (mesh.userData?.nxNoCollide || mesh.userData?.nxAtmospheric) return false;
  if (mesh.userData?.nxSoft) return true;
  if (RIGID_PART_RE.test(mesh.name || '') || FOLLOWER_PART_RE.test(mesh.name || '')) return false;
  const variant = thing.userData?.nx?.physics?.variant ?? thing.userData?.nx?.furniture?.variant ?? null;
  const mats = Array.isArray(variant?.materials) ? variant.materials : [];
  const hasSoftFill = mats.some((m) => m === 'polyurethaneFoam' || m === 'upholstery' || m === 'down' || m === 'wool' || m === 'cotton' || m === 'silk' || m === 'velvet' || m === 'felt');
  if (!hasSoftFill) return false;
  const name = mesh.name || '';
  if (SOFT_PART_RE.test(name)) return true;
  if (SOFT_BACK_RE.test(name) && (variant?.form === 'upholstered' || variant?.id === 'chair.club_armchair')) return true;
  if (SOFT_SEAT_RE.test(name)) {
    // Include upholstered slip seats (`chippendale`) and all-foam `foam_wedge` (`body`), never bare wood seats.
    const matName = mesh.material?.name || '';
    if (matName && ['oak', 'walnut', 'mahogany', 'ebony', 'pine', 'beech', 'elm', 'ashWood', 'maple', 'birch', 'steel', 'chrome', 'castIron'].includes(matName)) return false;
    return true;
  }
  return false;
}

/** Determines local press axis index (`1` for `+Y` seat/pad/pillow, `2` for `+Z` upright back). */
function detectAxis(mesh, explicit) {
  if (explicit?.axis === 'z' || explicit?.axis === 2) return 2;
  if (explicit?.axis === 'y' || explicit?.axis === 1) return 1;
  mesh.geometry.computeBoundingBox();
  const bb = mesh.geometry.boundingBox;
  const sy = bb.max.y - bb.min.y;
  const sz = bb.max.z - bb.min.z;
  const name = mesh.name || '';
  // Upright back pads (`armchair.back`, `ottoman_divan` back cushions, `camelback_settee.back`) are thin in Z.
  if (sz < sy * 0.65 && (/back|cushion/i.test(name) && !/quilting/i.test(name))) return 2;
  return 1;
}

/**
 * Watertight conformal Red-Green refinement (Bank, Sherman & Weiser 1983) of ONLY the soft press
 * face (`allFaces = false`) or any long edge on a follower trim mesh (`allFaces = true`, e.g.
 * catalog piping tubes spanning 2 m without interior stations). Preserves exact outward winding,
 * UV seams, and 0 open edges.
 */
function refineSoftTopGeometry(geo, axis, maxEdge, maxTris = 4500, allFaces = false) {
  const posAttr = geo.attributes.position;
  const uvAttr = geo.attributes.uv;
  const origPos = posAttr.array;
  if (!geo.attributes.normal) updateVertexNormals(geo);
  const origUv = uvAttr ? uvAttr.array : null;
  const n0 = posAttr.count;

  let pos = Array.from(origPos);
  const nor = Array.from(geo.attributes.normal.array);
  let uv = origUv ? Array.from(origUv) : null;
  let idx = geo.index ? Array.from(geo.index.array) : Array.from({ length: n0 }, (_, i) => i);

  // Measure bounds along press axis once so the bottom face is strictly skipped.
  let aMin = Infinity, aMax = -Infinity;
  for (let i = axis; i < pos.length; i += 3) {
    if (pos[i] < aMin) aMin = pos[i];
    if (pos[i] > aMax) aMax = pos[i];
  }
  const h = Math.max(1e-4, aMax - aMin);
  const topCutoff = aMin + 0.18 * h;
  const maxEdge2 = maxEdge * maxEdge;

  const WELD = 1e5;
  const spatialKey = (vi) => `${Math.round(pos[3 * vi] * WELD)},${Math.round(pos[3 * vi + 1] * WELD)},${Math.round(pos[3 * vi + 2] * WELD)}`;
  const edgeLen2 = (u, v) => {
    const dx = pos[3 * u] - pos[3 * v];
    const dy = pos[3 * u + 1] - pos[3 * v + 1];
    const dz = pos[3 * u + 2] - pos[3 * v + 2];
    return dx * dx + dy * dy + dz * dz;
  };

  let refinedAny = false;
  for (let pass = 0; pass < 4; pass++) {
    if (idx.length / 3 >= maxTris) break;
    const vertCount = pos.length / 3;
    const weldMap = new Map();
    const weld = new Int32Array(vertCount);
    let nextW = 0;
    for (let i = 0; i < vertCount; i++) {
      const k = spatialKey(i);
      let id = weldMap.get(k);
      if (id === undefined) { id = nextW++; weldMap.set(k, id); }
      weld[i] = id;
    }

    const spatialEdgeKey = (wa, wb) => (wa < wb ? wa * 4194304 + wb : wb * 4194304 + wa);
    const markedSpatial = new Set();

    // Mark edges of upward-facing soft-top triangles (or all triangles on coarse follower piping) longer than `maxEdge`.
    for (let t = 0; t < idx.length; t += 3) {
      const a = idx[t], b = idx[t + 1], c = idx[t + 2];
      if (!allFaces) {
        const ca = (pos[3 * a + axis] + pos[3 * b + axis] + pos[3 * c + axis]) / 3;
        if (ca < topCutoff) continue;
        const ux = pos[3 * b] - pos[3 * a], uy = pos[3 * b + 1] - pos[3 * a + 1], uz = pos[3 * b + 2] - pos[3 * a + 2];
        const vx = pos[3 * c] - pos[3 * a], vy = pos[3 * c + 1] - pos[3 * a + 1], vz = pos[3 * c + 2] - pos[3 * a + 2];
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const len = Math.hypot(nx, ny, nz);
        if (len < 1e-12) continue;
        const nComp = axis === 1 ? ny / len : nz / len;
        // Skip the flat rigid bottom face (`nComp < -0.25`), while refining both the top face
        // and the upper side-wall/bevel apron so deep dents and front piping stay fold-free.
        if (nComp < -0.25) continue;
      }

      if (edgeLen2(a, b) > maxEdge2) markedSpatial.add(spatialEdgeKey(weld[a], weld[b]));
      if (edgeLen2(b, c) > maxEdge2) markedSpatial.add(spatialEdgeKey(weld[b], weld[c]));
      if (edgeLen2(c, a) > maxEdge2) markedSpatial.add(spatialEdgeKey(weld[c], weld[a]));
    }
    if (markedSpatial.size === 0) break;
    refinedAny = true;

    const midMap = new Map();
    const getMid = (u, v) => {
      const key = u < v ? u * 4194304 + v : v * 4194304 + u;
      let m = midMap.get(key);
      if (m !== undefined) return m;
      m = pos.length / 3;
      pos.push(
        0.5 * (pos[3 * u] + pos[3 * v]),
        0.5 * (pos[3 * u + 1] + pos[3 * v + 1]),
        0.5 * (pos[3 * u + 2] + pos[3 * v + 2]),
      );
      // Not normalised: the surface then shades exactly as the coarse one did.
      nor.push(
        0.5 * (nor[3 * u] + nor[3 * v]),
        0.5 * (nor[3 * u + 1] + nor[3 * v + 1]),
        0.5 * (nor[3 * u + 2] + nor[3 * v + 2]),
      );
      if (uv) uv.push(0.5 * (uv[2 * u] + uv[2 * v]), 0.5 * (uv[2 * u + 1] + uv[2 * v + 1]));
      midMap.set(key, m);
      return m;
    };

    const nextIdx = [];
    for (let t = 0; t < idx.length; t += 3) {
      const a = idx[t], b = idx[t + 1], c = idx[t + 2];
      const fAB = markedSpatial.has(spatialEdgeKey(weld[a], weld[b]));
      const fBC = markedSpatial.has(spatialEdgeKey(weld[b], weld[c]));
      const fCA = markedSpatial.has(spatialEdgeKey(weld[c], weld[a]));
      const count = (fAB ? 1 : 0) + (fBC ? 1 : 0) + (fCA ? 1 : 0);

      if (count === 0) {
        nextIdx.push(a, b, c);
      } else if (count === 3) {
        const mAB = getMid(a, b), mBC = getMid(b, c), mCA = getMid(c, a);
        nextIdx.push(a, mAB, mCA, mAB, b, mBC, mCA, mBC, c, mAB, mBC, mCA);
      } else if (count === 1) {
        // Rotate so marked edge is (p0, p1).
        let p0 = a, p1 = b, p2 = c;
        if (fBC) { p0 = b; p1 = c; p2 = a; }
        else if (fCA) { p0 = c; p1 = a; p2 = b; }
        const m = getMid(p0, p1);
        nextIdx.push(p0, m, p2, m, p1, p2);
      } else {
        // Rotate so UNMARKED edge is (p1, p2), marked edges are (p0, p1) and (p2, p0).
        let p0 = a, p1 = b, p2 = c;
        if (!fCA) { p0 = b; p1 = c; p2 = a; }
        else if (!fAB) { p0 = c; p1 = a; p2 = b; }
        const m01 = getMid(p0, p1), m20 = getMid(p2, p0);
        nextIdx.push(p0, m01, m20);
        if (edgeLen2(m01, p2) <= edgeLen2(p1, m20)) {
          nextIdx.push(m01, p1, p2, m01, p2, m20);
        } else {
          nextIdx.push(m01, p1, m20, m20, p1, p2);
        }
      }
    }
    idx = nextIdx;
  }

  if (!refinedAny) return null;

  const out = new T.BufferGeometry();
  out.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new T.Float32BufferAttribute(nor, 3));
  if (uv) out.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  const useU32 = pos.length / 3 > 65535;
  out.setIndex(useU32 ? new T.Uint32BufferAttribute(idx, 1) : new T.Uint16BufferAttribute(idx, 1));
  out.computeBoundingBox();
  out.computeBoundingSphere();
  return out;
}

/** Collects soft meshes and attached follower trim meshes (piping, welts, bands, buttons) for `thing`. */
function discoverTargets(thing) {
  let entry = thingCache.get(thing);
  if (entry) return entry;

  const softMeshes = [];
  const followerMeshes = [];
  const bakedMeshes = [];
  thing.updateWorldMatrix(true, true);

  thing.traverse((o) => {
    if (!o.isMesh || !o.geometry?.attributes?.position) return;
    if (o.userData?.nxBaked) { bakedMeshes.push(o); return; }
    if (isMeshSoftCandidate(thing, o)) {
      const explicit = o.userData?.nxSoft ?? thing.userData?.nxSoft ?? null;
      const matInfo = inferMaterials(thing, o, explicit);
      if (!matInfo.material) return;
      let rec;
      try { rec = softnessOf(matInfo.material); } catch { return; }
      if (readField(rec.modulus) >= RIGID_MODULUS) return;
      const axis = detectAxis(o, explicit);
      o.geometry.computeBoundingBox();
      const bb = o.geometry.boundingBox;
      const rawThick = axis === 1 ? (bb.max.y - bb.min.y) : (bb.max.z - bb.min.z);
      const seatY = anchorsOf(thing)?.seat?.height;
      const isAllFoamBlock = thing.userData?.nx?.physics?.variant?.id === 'sofa.foam_wedge';
      const thickness = explicit?.thickness ?? (isAllFoamBlock && seatY ? seatY : Math.max(0.01, rawThick));
      const { spread, swellRatio, bulgeRatio } = spreadAndSwell(rec, thickness, matInfo.cover);
      softMeshes.push({
        mesh: o,
        material: matInfo.material,
        rec,
        cover: matInfo.cover,
        recovery: matInfo.recovery ?? readField(rec.recovery) ?? 0.3,
        markStays: matInfo.markStays ?? rec.markStays ?? 0,
        maxStrain: readField(rec.maxStrain) ?? 0.65,
        spread,
        swellRatio,
        bulgeRatio,
        axis,
        restBox: bb.clone(),
        thickness,
        trianglesBefore: triCountOf(o.geometry),
        trianglesAfter: triCountOf(o.geometry),
        refined: false,
        followers: [],
      });
    } else if (FOLLOWER_PART_RE.test(o.name || '')) {
      followerMeshes.push(o);
    }
  });

  // Bind each follower mesh (piping, welt, band, button) to its nearest soft mesh.
  const fBox = new T.Box3();
  const sBox = new T.Box3();
  const fCenter = new T.Vector3();
  const sCenter = new T.Vector3();
  for (let i = 0; i < followerMeshes.length; i++) {
    const fm = followerMeshes[i];
    fBox.setFromObject(fm);
    fBox.getCenter(fCenter);
    let bestTarget = null;
    let bestDist = Infinity;
    for (let j = 0; j < softMeshes.length; j++) {
      const st = softMeshes[j];
      sBox.setFromObject(st.mesh);
      sBox.expandByScalar(0.06);
      if (!sBox.intersectsBox(fBox)) continue;
      sBox.getCenter(sCenter);
      const d = fCenter.distanceTo(sCenter);
      if (d < bestDist) { bestDist = d; bestTarget = st; }
    }
    if (bestTarget) bestTarget.followers.push(fm);
  }

  entry = { targets: softMeshes, bakedMeshes };
  thingCache.set(thing, entry);
  return entry;
}

/** Marks a soft mesh and its followers dynamic so static batching skips them. */
function markTargetDynamic(target) {
  const mark = (m) => {
    m.userData.nxDynamic = true;
    m.userData.nxDynamicGeometry = true;
    m.userData.nxNoBake = true;
    m.matrixAutoUpdate = true;
  };
  mark(target.mesh);
  for (let i = 0; i < target.followers.length; i++) mark(target.followers[i]);
}

/** What the recomputed normals of a geometry at rest lack to be the drawn ones (seams, soft corners). */
function normalOffsets(geo) {
  const attr = geo.attributes.normal;
  const drawn = new Float32Array(attr.array);
  updateVertexNormals(geo);
  const offsets = new Float32Array(drawn.length);
  for (let i = 0; i < drawn.length; i++) offsets[i] = drawn[i] - attr.array[i];
  attr.array.set(drawn);
  return offsets;
}

/** Normals of a pressed geometry, running without a jump into the drawn normals at rest. */
function updatePressedNormals(geo, offsets) {
  updateVertexNormals(geo);
  const n = geo.attributes.normal.array;
  for (let i = 0; i < n.length; i++) n[i] += offsets[i];
}

/**
 * Lazily initializes rest buffers and refines the soft top mesh on first press. The mesh keeps its first
 * geometry whenever nothing presses it (`keep = true`: shows the refined one at rest as well), so a frame
 * never depends on whether the cushion was pressed in a frame drawn before it.
 */
function ensureMeshState(target, maxEdgeOverride = null, keep = false) {
  const mesh = target.mesh;
  let state = meshStates.get(mesh);
  if (state) return state;

  markTargetDynamic(target);
  const axis = target.axis;
  mesh.geometry.computeBoundingBox();
  const bb = mesh.geometry.boundingBox;
  const span = Math.max(bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z);
  const maxEdge = maxEdgeOverride ?? (span < 0.65 ? 0.028 : 0.036);

  const firstGeo = mesh.geometry;
  const pressedGeo = refineSoftTopGeometry(firstGeo, axis, maxEdge, 4500, false) ?? firstGeo.clone();
  const restGeo = keep ? pressedGeo : firstGeo;
  if (keep) mesh.geometry = pressedGeo;
  target.refined = true;
  target.trianglesAfter = triCountOf(pressedGeo);

  const posAttr = pressedGeo.attributes.position;
  const restPos = new Float32Array(posAttr.array);
  const restNorm = new Float32Array(pressedGeo.attributes.normal.array);
  pressedGeo.computeBoundingBox();
  pressedGeo.computeBoundingSphere();
  const gBox = pressedGeo.boundingBox;
  const aMin = axis === 1 ? gBox.min.y : gBox.min.z;
  const aMax = axis === 1 ? gBox.max.y : gBox.max.z;
  const h = Math.max(1e-4, aMax - aMin);
  const cx = 0.5 * (gBox.min.x + gBox.max.x);
  const c2 = axis === 1 ? 0.5 * (gBox.min.z + gBox.max.z) : 0.5 * (gBox.min.y + gBox.max.y);
  const halfX = Math.max(1e-4, 0.5 * (gBox.max.x - gBox.min.x));
  const half2 = Math.max(1e-4, axis === 1 ? 0.5 * (gBox.max.z - gBox.min.z) : 0.5 * (gBox.max.y - gBox.min.y));

  // Normalize vertical strain against the nominal layer thickness (excluding top dome crown) so
  // the entire crowned top gets 1.0 depth while side walls compress with strictly linear Winkler
  // strain (slope 1.01 -> dy_new/dy = 1 - strain > 0 even at 88% down compression, zero collapse!).
  const hLinear = Math.max(1e-4, Math.min(h, target.thickness));
  const nVerts = posAttr.count;
  const topMask = new Float32Array(nVerts);
  const sideMask = new Float32Array(nVerts);
  for (let i = 0; i < nVerts; i++) {
    const o = 3 * i;
    const uFull = clamp((restPos[o + axis] - aMin) / h, 0, 1);
    const u = clamp((restPos[o + axis] - aMin) / hLinear, 0, 1);
    topMask[i] = uFull <= 0.055 ? 0 : clamp((u - 0.055) / 0.945, 0, 1);
    const rx = Math.abs(restPos[o] - cx) / halfX;
    const r2 = Math.abs(restPos[o + (axis === 1 ? 2 : 1)] - c2) / half2;
    const perim = smooth5((Math.max(rx, r2) - 0.55) / 0.45);
    sideMask[i] = uFull <= 0.055 ? 0 : perim * Math.sin(PI * ((uFull - 0.055) / 0.945));
  }

  // Precompute follower matrices and rest buffers once (zero GC per frame).
  mesh.updateWorldMatrix(true, false);
  const invHost = new T.Matrix4().copy(mesh.matrixWorld).invert();
  const followers = [];
  for (let i = 0; i < target.followers.length; i++) {
    const fm = target.followers[i];
    fm.updateWorldMatrix(true, false);
    // Lazily subdivide long straight piping/welt segments (> 55 mm) so seams bend smoothly into the dent.
    const fFirst = fm.geometry;
    const long = /\.(piping|welt|seam|band)$/i.test(fm.name || '');
    const fGeo = (long ? refineSoftTopGeometry(fFirst, axis, 0.055, 2500, true) : null) ?? fFirst.clone();
    if (!fGeo.attributes.normal) updateVertexNormals(fGeo);
    if (keep) fm.geometry = fGeo;
    const fToH = new T.Matrix4().multiplyMatrices(invHost, fm.matrixWorld);
    const hToF = new T.Matrix4().copy(fToH).invert();
    const fPos = new Float32Array(fGeo.attributes.position.array);
    const fNorm = new Float32Array(fGeo.attributes.normal.array);
    const fn = fGeo.attributes.position.count;
    const fRestInHost = new Float32Array(fn * 3);
    const fTopMask = new Float32Array(fn);
    const fSideMask = new Float32Array(fn);
    for (let k = 0; k < fn; k++) {
      const o = 3 * k;
      _v0.set(fPos[o], fPos[o + 1], fPos[o + 2]).applyMatrix4(fToH);
      fRestInHost[o] = _v0.x;
      fRestInHost[o + 1] = _v0.y;
      fRestInHost[o + 2] = _v0.z;
      const uFull = clamp((_v0.getComponent(axis) - aMin) / h, 0, 1);
      const u = clamp((_v0.getComponent(axis) - aMin) / hLinear, 0, 1);
      fTopMask[k] = uFull <= 0.055 ? 0 : clamp((u - 0.055) / 0.945, 0, 1);
      const rx = Math.abs(_v0.x - cx) / halfX;
      const r2 = Math.abs(_v0.getComponent(axis === 1 ? 2 : 1) - c2) / half2;
      fSideMask[k] = uFull <= 0.055 ? 0 : smooth5((Math.max(rx, r2) - 0.55) / 0.45) * Math.sin(PI * ((uFull - 0.055) / 0.945));
    }
    followers.push({
      mesh: fm,
      restGeo: keep ? fGeo : fFirst,
      pressedGeo: fGeo,
      restPos: fPos,
      restNorm: fNorm,
      normalOffsets: normalOffsets(fGeo),
      restInHost: fRestInHost,
      topMask: fTopMask,
      sideMask: fSideMask,
      hostToFollower: hToF.elements.slice(),
      isRest: true,
    });
  }

  state = {
    mesh,
    restGeo,
    pressedGeo,
    axis,
    aMin,
    aMax,
    h,
    restPos,
    restNorm,
    normalOffsets: normalOffsets(pressedGeo),
    topMask,
    sideMask,
    followers,
    isRest: true,
    bMin: new T.Vector3(),
    bMax: new T.Vector3(),
    lastCount: -1,
    lastSig: new Float64Array(16 * 14),
  };
  meshStates.set(mesh, state);
  return state;
}

/** Updates geometry boundingBox and boundingSphere in place with zero allocations. */
function updateBoundsInPlace(geo, bMin, bMax) {
  const arr = geo.attributes.position.array;
  let x0 = Infinity, y0 = Infinity, z0 = Infinity;
  let x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < arr.length; i += 3) {
    const x = arr[i], y = arr[i + 1], z = arr[i + 2];
    if (x < x0) x0 = x; if (y < y0) y0 = y; if (z < z0) z0 = z;
    if (x > x1) x1 = x; if (y > y1) y1 = y; if (z > z1) z1 = z;
  }
  bMin.set(x0, y0, z0);
  bMax.set(x1, y1, z1);
  if (!geo.boundingBox) geo.boundingBox = new T.Box3();
  geo.boundingBox.set(bMin, bMax);
  if (!geo.boundingSphere) geo.boundingSphere = new T.Sphere();
  const cx = 0.5 * (x0 + x1), cy = 0.5 * (y0 + y1), cz = 0.5 * (z0 + z1);
  geo.boundingSphere.center.set(cx, cy, cz);
  const dx = x1 - cx, dy = y1 - cy, dz = z1 - cz;
  geo.boundingSphere.radius = Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/** Shows the rest geometry again; one that is shared with the pressed state gets its rest values back. */
function restoreOne(part, bMin, bMax) {
  if (part.isRest) return;
  part.isRest = true;
  part.mesh.geometry = part.restGeo;
  if (part.restGeo !== part.pressedGeo) return;
  const { position, normal } = part.restGeo.attributes;
  position.array.set(part.restPos);
  normal.array.set(part.restNorm);
  position.needsUpdate = true;
  normal.needsUpdate = true;
  updateBoundsInPlace(part.restGeo, bMin, bMax);
}

/** Restores the exact rest picture of a cushion and its trim when no contacts are active. */
function restoreStateToRest(state) {
  state.lastCount = -1;
  if (state.isRest) return;
  restoreOne(state, state.bMin, state.bMax);
  for (let i = 0; i < state.followers.length; i++) restoreOne(state.followers[i], state.bMin, state.bMax);
}

/** Checks whether prepared contacts match the last applied state bit-for-bit (pure, order-independent). */
function sameContactSignature(state, nContacts) {
  if (state.isRest || state.lastCount !== nContacts) return false;
  const sig = state.lastSig;
  for (let c = 0; c < nContacts; c++) {
    const k = c * 14;
    if (
      sig[k] !== _cX[c] || sig[k + 1] !== _cY[c] || sig[k + 2] !== _cZ[c]
      || sig[k + 3] !== _cRx[c] || sig[k + 4] !== _cRzB[c] || sig[k + 5] !== _cRzF[c]
      || sig[k + 6] !== _cCos[c] || sig[k + 7] !== _cSin[c] || sig[k + 8] !== _cDepth[c]
      || sig[k + 9] !== _cSpread[c] || sig[k + 10] !== _cSwell[c] || sig[k + 11] !== _cBulge[c]
      || sig[k + 12] !== _cPower[c] || sig[k + 13] !== _cCore[c]
    ) return false;
  }
  return true;
}

function storeContactSignature(state, nContacts) {
  const need = nContacts * 14;
  if (state.lastSig.length < need) state.lastSig = new Float64Array(need);
  const sig = state.lastSig;
  for (let c = 0; c < nContacts; c++) {
    const k = c * 14;
    sig[k] = _cX[c]; sig[k + 1] = _cY[c]; sig[k + 2] = _cZ[c];
    sig[k + 3] = _cRx[c]; sig[k + 4] = _cRzB[c]; sig[k + 5] = _cRzF[c];
    sig[k + 6] = _cCos[c]; sig[k + 7] = _cSin[c]; sig[k + 8] = _cDepth[c];
    sig[k + 9] = _cSpread[c]; sig[k + 10] = _cSwell[c]; sig[k + 11] = _cBulge[c];
    sig[k + 12] = _cPower[c]; sig[k + 13] = _cCore[c];
  }
  state.lastCount = nContacts;
}

/** Precomputes per-contact invariants and bounding boxes once outside the vertex loop. */
function prepareContactInvariants(axis, nContacts) {
  let uMin0 = Infinity, uMax0 = -Infinity, uMin1 = Infinity, uMax1 = -Infinity;
  for (let c = 0; c < nContacts; c++) {
    const rxC = _cRx[c];
    const rzF = _cRzF[c];
    const rzB = _cRzB[c];
    const rAvg = 0.5 * (rzF + rzB);
    const aRef = Math.sqrt(rxC * (rAvg > 1e-4 ? rAvg : 1e-4));
    const lNorm = _cSpread[c] / (aRef > 1e-4 ? aRef : 1e-4);
    const qRim = 1.0 + lNorm;
    const qCore = _cCore[c];
    const qSwellIn = 0.82 * qRim;
    const qSwellOut = qRim + (1.15 * lNorm > 0.55 ? 1.15 * lNorm : 0.55);
    _cInvRx[c] = 1 / rxC;
    _cInvRzB[c] = 1 / rzB;
    _cInvRzF[c] = 1 / rzF;
    _cQRim[c] = qRim;
    _cInvRimSpan[c] = 1 / (qRim - qCore);
    _cQSwellIn[c] = qSwellIn;
    _cQSwellOut[c] = qSwellOut;
    _cInvSwellSpan[c] = 1 / (qSwellOut - qSwellIn);
    _cInvSwellOut[c] = 1 / qSwellOut;

    const qBound = qSwellOut + 0.65;
    const maxR = (rxC > rzF ? (rxC > rzB ? rxC : rzB) : (rzF > rzB ? rzF : rzB)) * qBound;
    const c0 = _cX[c];
    const c1 = axis === 1 ? _cZ[c] : _cY[c];
    const mn0 = c0 - maxR, mx0 = c0 + maxR, mn1 = c1 - maxR, mx1 = c1 + maxR;
    _cMin0[c] = mn0; _cMax0[c] = mx0; _cMin1[c] = mn1; _cMax1[c] = mx1;
    if (mn0 < uMin0) uMin0 = mn0;
    if (mx0 > uMax0) uMax0 = mx0;
    if (mn1 < uMin1) uMin1 = mn1;
    if (mx1 > uMax1) uMax1 = mx1;
  }
  _uMin0 = uMin0; _uMax0 = uMax0; _uMin1 = uMin1; _uMax1 = uMax1;
}

/**
 * Deforms a vertex buffer in place from rest coordinates in host space.
 * When `m` is null, writes directly in host space (`outArr`); when `m` is a 16-float
 * host-to-follower matrix, maps the displaced host point into follower-local space.
 * Zero per-vertex calls, zero HeapNumber boxing, zero allocations.
 */
function deformVertexBuffer(
  restHost, restOut, topMask, sideMask, outArr, nVerts, axis, floorVal, maxDipLimit, nContacts, m,
  uMin0, uMax0, uMin1, uMax1,
) {
  const denomRaw = maxDipLimit * 0.35;
  const invDenom = 1 / (denomRaw > 1e-5 ? denomRaw : 1e-5);
  const m0 = m ? m[0] : 0, m1 = m ? m[1] : 0, m2 = m ? m[2] : 0;
  const m4 = m ? m[4] : 0, m5 = m ? m[5] : 0, m6 = m ? m[6] : 0;
  const m8 = m ? m[8] : 0, m9 = m ? m[9] : 0, m10 = m ? m[10] : 0;
  const m12 = m ? m[12] : 0, m13 = m ? m[13] : 0, m14 = m ? m[14] : 0;

  let movedAny = false;
  for (let i = 0; i < nVerts; i++) {
    const o = 3 * i;
    const tw = topMask[i];
    const sw = sideMask[i];
    if (tw === 0 && sw === 0) {
      outArr[o] = restOut[o];
      outArr[o + 1] = restOut[o + 1];
      outArr[o + 2] = restOut[o + 2];
      continue;
    }
    const rx = restHost[o], ry = restHost[o + 1], rz = restHost[o + 2];
    const r1 = axis === 1 ? rz : ry;
    if (rx < uMin0 || rx > uMax0 || r1 < uMin1 || r1 > uMax1) {
      outArr[o] = restOut[o];
      outArr[o + 1] = restOut[o + 1];
      outArr[o + 2] = restOut[o + 2];
      continue;
    }

    let dipMax = 0;
    let swellMax = 0;
    let latMax = 0;
    let latA = 0;
    let latB = 0;

    for (let c = 0; c < nContacts; c++) {
      if (rx < _cMin0[c] || rx > _cMax0[c] || r1 < _cMin1[c] || r1 > _cMax1[c]) continue;
      const d0 = rx - _cX[c];
      const d1 = r1 - (axis === 1 ? _cZ[c] : _cY[c]);
      const cs = _cCos[c], sn = _cSin[c];
      const lx = d0 * cs - d1 * sn;
      const lz = d0 * sn + d1 * cs;
      const ux = (lx < 0 ? -lx : lx) * _cInvRx[c];
      const uz = (lz < 0 ? -lz : lz) * (lz >= 0 ? _cInvRzF[c] : _cInvRzB[c]);
      const ux2 = ux * ux, uz2 = uz * uz;
      const q = _cPower[c] > 2.5
        ? Math.sqrt(Math.sqrt(ux2 * ux2 + uz2 * uz2))
        : Math.sqrt(ux2 + uz2);

      const qRim = _cQRim[c];
      if (q < qRim) {
        const qCore = _cCore[c];
        let fDip;
        if (q <= qCore) {
          fDip = 1.0;
        } else {
          const u = 1.0 - (q - qCore) * _cInvRimSpan[c];
          fDip = u <= 0 ? 0 : u >= 1 ? 1 : u * u * u * (u * (u * 6 - 15) + 10);
        }
        const dHere = _cDepth[c] * fDip;
        if (dHere > dipMax) dipMax = dHere;
      }

      const qSwellIn = _cQSwellIn[c];
      const qSwellOut = _cQSwellOut[c];
      if (q > qSwellIn && q < qSwellOut) {
        const w = (q - qSwellIn) * _cInvSwellSpan[c];
        const omw = 1 - w;
        const sHere = _cSwell[c] * 16 * w * w * omw * omw;
        if (sHere > swellMax) swellMax = sHere;
      }

      if (sw > 0 && q < qSwellOut + 0.6) {
        const dist = Math.sqrt(d0 * d0 + d1 * d1);
        if (dist > 1e-5) {
          const u = 1.0 - (q > 0.6 ? q - 0.6 : 0) * _cInvSwellOut[c];
          const fall = u <= 0 ? 0 : u >= 1 ? 1 : u * u * u * (u * (u * 6 - 15) + 10);
          const bHere = _cBulge[c] * sw * fall;
          if (bHere > latMax) {
            latMax = bHere;
            const mag = bHere / dist;
            latA = d0 * mag;
            latB = d1 * mag;
          }
        }
      }
    }

    if (dipMax === 0 && swellMax === 0 && latMax === 0) {
      outArr[o] = restOut[o];
      outArr[o + 1] = restOut[o + 1];
      outArr[o + 2] = restOut[o + 2];
      continue;
    }

    movedAny = true;
    const clampedDip = dipMax > maxDipLimit ? maxDipLimit : dipMax;
    const rawScale = clampedDip > 0 ? 1 - clampedDip * invDenom : 1;
    const swellScale = rawScale > 0 ? rawScale : 0;
    const dn = (swellMax * swellScale - clampedDip) * tw;

    let nx, ny, nz;
    if (axis === 1) {
      nx = rx + latA;
      ny = ry + dn;
      if (ny < floorVal && ry > floorVal) ny = floorVal;
      nz = rz + latB;
    } else {
      nx = rx + latA;
      ny = ry + latB;
      nz = rz + dn;
      if (nz < floorVal && rz > floorVal) nz = floorVal;
    }

    if (m) {
      outArr[o] = m0 * nx + m4 * ny + m8 * nz + m12;
      outArr[o + 1] = m1 * nx + m5 * ny + m9 * nz + m13;
      outArr[o + 2] = m2 * nx + m6 * ny + m10 * nz + m14;
    } else {
      outArr[o] = nx;
      outArr[o + 1] = ny;
      outArr[o + 2] = nz;
    }
  }
  return movedAny;
}

/** Applies prepared local contacts to one cushion state and its follower trim meshes (zero GC). */
function applyStateDeformation(state, maxStrain, nContacts) {
  if (sameContactSignature(state, nContacts)) return;
  const axis = state.axis;
  const maxDipLimit = maxStrain * state.h;
  const floorVal = state.aMin + 0.002;
  prepareContactInvariants(axis, nContacts);
  const uMin0 = _uMin0, uMax0 = _uMax0, uMin1 = _uMin1, uMax1 = _uMax1;

  state.mesh.geometry = state.pressedGeo;
  const posAttr = state.pressedGeo.attributes.position;
  const movedHost = deformVertexBuffer(
    state.restPos, state.restPos, state.topMask, state.sideMask, posAttr.array, posAttr.count,
    axis, floorVal, maxDipLimit, nContacts, null, uMin0, uMax0, uMin1, uMax1,
  );
  if (!movedHost) {
    restoreStateToRest(state);
    return;
  }
  posAttr.needsUpdate = true;
  updatePressedNormals(state.pressedGeo, state.normalOffsets);
  updateBoundsInPlace(state.pressedGeo, state.bMin, state.bMax);
  state.isRest = false;
  storeContactSignature(state, nContacts);

  // Move attached piping, welts, bands, and buttons with the exact same displacement field.
  for (let fIdx = 0; fIdx < state.followers.length; fIdx++) {
    const f = state.followers[fIdx];
    f.mesh.geometry = f.pressedGeo;
    const fPosAttr = f.pressedGeo.attributes.position;
    const movedF = deformVertexBuffer(
      f.restInHost, f.restPos, f.topMask, f.sideMask, fPosAttr.array, fPosAttr.count,
      axis, floorVal, maxDipLimit, nContacts, f.hostToFollower, uMin0, uMax0, uMin1, uMax1,
    );
    if (!movedF) {
      restoreOne(f, state.bMin, state.bMax);
      continue;
    }
    fPosAttr.needsUpdate = true;
    updatePressedNormals(f.pressedGeo, f.normalOffsets);
    updateBoundsInPlace(f.pressedGeo, state.bMin, state.bMax);
    f.isRest = false;
  }
}

/** Validates contact array upfront so bad inputs fail cleanly with clear errors. */
function validateContacts(contacts, t) {
  if (!Array.isArray(contacts)) throw new TypeError('pressSoft: contacts must be an array');
  if (typeof t !== 'number' || !Number.isFinite(t)) throw new RangeError(`pressSoft: time t must be finite (got ${t})`);
  for (let i = 0; i < contacts.length; i++) {
    const c = contacts[i];
    if (!c || typeof c !== 'object') throw new TypeError(`pressSoft: contact[${i}] must be an object`);
    if (!c.at) throw new TypeError(`pressSoft: contact[${i}].at is required`);
    if (typeof c.load !== 'number' || !Number.isFinite(c.load) || c.load < 0) {
      throw new RangeError(`pressSoft: contact[${i}].load must be finite and non-negative (got ${c.load})`);
    }
    if (c.shape !== undefined && !Object.prototype.hasOwnProperty.call(SOFT_CONTACT_SHAPES, c.shape)) {
      throw new RangeError(`pressSoft: contact[${i}].shape "${c.shape}" is unknown`);
    }
    if (c.radius !== undefined && (typeof c.radius !== 'number' || !Number.isFinite(c.radius) || c.radius <= 0)) {
      throw new RangeError(`pressSoft: contact[${i}].radius must be finite and positive (got ${c.radius})`);
    }
    if (c.shape === undefined && c.radius === undefined) {
      throw new RangeError(`pressSoft: contact[${i}] needs radius or shape`);
    }
    const since = c.since ?? -Infinity;
    const until = c.until ?? Infinity;
    if (until < since) {
      throw new RangeError(`pressSoft: contact[${i}] until (${until}) must be >= since (${since})`);
    }
    if (c.markStays !== undefined && (typeof c.markStays !== 'number' || !Number.isFinite(c.markStays) || c.markStays < 0 || c.markStays > 1)) {
      throw new RangeError(`pressSoft: contact[${i}].markStays must lie in [0, 1] (got ${c.markStays})`);
    }
  }
}

// ── Public API ───────────────────────────────────────────────────────────────

/**
 * Marks soft cushions on `thing` as dynamic before `bakeStaticGroup()` so rigid frames and
 * untouched furniture stay statically baked while pressed cushions remain live.
 * Set `opts.refine = true` to pre-refine top surfaces immediately instead of lazily on first press.
 */
export function prepareSoft(thing, { refine = false, maxEdge = null } = {}) {
  if (!thing || typeof thing !== 'object') throw new TypeError('prepareSoft: expected a Three.js Object3D');
  const entry = discoverTargets(thing);
  for (let i = 0; i < entry.targets.length; i++) {
    markTargetDynamic(entry.targets[i]);
    if (refine) ensureMeshState(entry.targets[i], maxEdge, true);
  }
  return softInfoOf(thing);
}

/** Reports discovered soft surfaces, materials, refinement state, and triangle count cost. */
export function softInfoOf(thing) {
  if (!thing || typeof thing !== 'object') throw new TypeError('softInfoOf: expected a Three.js Object3D');
  const entry = discoverTargets(thing);
  let trianglesBefore = 0;
  let trianglesAfter = 0;
  let refined = false;
  const surfaces = entry.targets.map((tg) => {
    trianglesBefore += tg.trianglesBefore;
    trianglesAfter += tg.trianglesAfter;
    if (tg.refined) refined = true;
    return {
      name: tg.mesh.name,
      material: typeof tg.material === 'string' ? tg.material : (tg.material.group || 'custom'),
      cover: tg.cover,
      thickness: tg.thickness,
      recovery: tg.recovery,
      markStays: tg.markStays,
      axis: tg.axis === 1 ? 'y' : 'z',
      refined: tg.refined,
      trianglesBefore: tg.trianglesBefore,
      trianglesAfter: tg.trianglesAfter,
      trianglesAdded: tg.trianglesAfter - tg.trianglesBefore,
      followers: tg.followers.map((f) => f.name),
    };
  });
  return {
    soft: surfaces.length > 0,
    refined,
    trianglesBefore,
    trianglesAfter,
    trianglesAdded: trianglesAfter - trianglesBefore,
    surfaces,
  };
}

/**
 * Shared seat-sink depth (m) for a sitter on `thing` (or a plain `{ material, thickness }` spec).
 * Uses `giveUnder()` directly at `0.095 m^2` (588 N at 6.2 kPa, PMC13612159) so both `pressSoft()`
 * (drawn dent) and seat-posture solvers (`hipHeight`) agree on the exact same number. Rigid seats
 * return `0`.
 */
export function seatSinkOf(thing, {
  load = DEFAULT_SEAT_LOAD,
  area = DEFAULT_SEAT_AREA,
  radius = null,
  mass = null,
  scale = 1,
  material = null,
  thickness = null,
} = {}) {
  if (!thing || typeof thing !== 'object') throw new TypeError('seatSinkOf: expected a seat Object3D or soft spec');
  const effLoad = mass != null ? mass * GRAVITY * 0.8 : load;
  const effArea = area * scale * scale;
  if (effLoad <= 0) return 0;

  let mat = material;
  let h = thickness;
  if (!mat) {
    if (thing.isObject3D) {
      const entry = discoverTargets(thing);
      // Primary seat target: first horizontal (`axis === 1`) soft surface on the piece.
      const seatTarget = entry.targets.find((tg) => tg.axis === 1) ?? null;
      if (!seatTarget) return 0;
      mat = seatTarget.material;
      h = h ?? seatTarget.thickness;
    } else if (thing.material) {
      mat = thing.material;
      h = h ?? thing.thickness ?? null;
    } else {
      return 0;
    }
  }
  if (complianceOf(mat) === 0) return 0;
  const effRadius = radius != null ? radius * scale : Math.sqrt(effArea / PI);
  _giveSpec.force = effLoad;
  _giveSpec.radius = effRadius;
  _giveSpec.thickness = h ?? undefined;
  return giveUnder(mat, _giveSpec);
}

function wasStaticallyBaked(thing, entry) {
  if (entry.bakedMeshes.length > 0) return true;
  // `bakeStaticGroup(room)` removes source meshes from `thing` and attaches merged `nxBaked`
  // meshes onto a common ancestor with `nxSourceOwners` naming `thing`.
  for (let i = 0; i < entry.targets.length; i++) {
    if (!entry.targets[i].mesh.parent) return true;
  }
  let root = thing;
  while (root.parent) root = root.parent;
  let found = false;
  root.traverse((o) => {
    if (found || !o.isMesh || !o.userData?.nxBaked) return;
    const owners = o.userData.nxSourceOwners;
    if (Array.isArray(owners) && owners.includes(thing)) found = true;
  });
  return found;
}

function hasSoftVariant(thing) {
  if (thing.userData?.nxSoft) return true;
  const variant = thing.userData?.nx?.physics?.variant ?? thing.userData?.nx?.furniture?.variant ?? null;
  const mats = Array.isArray(variant?.materials) ? variant.materials : [];
  return mats.some((m) => m === 'polyurethaneFoam' || m === 'upholstery' || m === 'down' || m === 'wool');
}

/**
 * Presses soft surfaces of `thing` with `contacts` at time `t` (s). Pure function of `(contacts, t)`:
 * zero cross-frame memory, bit-identical in any frame order, zero work when nothing touches, and
 * zero heap allocation in steady-state per-frame calls when `opts.out` is supplied.
 *
 * `contacts`: `[{ at, radius?, shape?, load, since?, until?, ramp?, dir?, area?, yaw? }]`
 * `timeOrOpts`: number `t` (s) or `{ t, space, maxEdge, recovery, out }`
 */
export function pressSoft(thing, contacts, timeOrOpts = 0) {
  if (!thing || typeof thing !== 'object') throw new TypeError('pressSoft: expected a Three.js Object3D');
  const isOpts = timeOrOpts !== null && typeof timeOrOpts === 'object';
  const t = isOpts ? (timeOrOpts.t ?? 0) : timeOrOpts;
  const space = isOpts && timeOrOpts.space === 'local' ? 'local' : 'world';
  const maxEdge = isOpts ? (timeOrOpts.maxEdge ?? null) : null;
  const recOverride = isOpts ? (timeOrOpts.recovery ?? null) : null;
  const staysOverride = isOpts && timeOrOpts.markStays !== undefined ? timeOrOpts.markStays : null;
  const out = isOpts && timeOrOpts.out ? timeOrOpts.out : { active: false, depth: 0, meshesTouched: 0, trianglesAdded: 0 };

  validateContacts(contacts, t);

  const entry = discoverTargets(thing);
  let detached = entry.targets.length === 0;
  for (let i = 0; !detached && i < entry.targets.length; i++) {
    if (!entry.targets[i].mesh.parent) detached = true;
  }
  if (detached && hasSoftVariant(thing) && wasStaticallyBaked(thing, entry)) {
    throw new Error(`pressSoft: "${thing.name || 'thing'}" was statically baked; call prepareSoft(thing) before bakeStaticGroup()`);
  }
  if (entry.targets.length === 0) {
    out.active = false;
    out.depth = 0;
    out.meshesTouched = 0;
    out.trianglesAdded = 0;
    return out;
  }

  // Fast exit when no contacts are supplied: restore previously deformed targets to rest, or do nothing.
  if (contacts.length === 0) {
    let added = 0;
    for (let i = 0; i < entry.targets.length; i++) {
      const tg = entry.targets[i];
      added += tg.trianglesAfter - tg.trianglesBefore;
      const st = meshStates.get(tg.mesh);
      if (st && !st.isRest) restoreStateToRest(st);
    }
    out.active = false;
    out.depth = 0;
    out.meshesTouched = 0;
    out.trianglesAdded = added;
    return out;
  }

  if (space === 'world') thing.updateWorldMatrix(true, true);
  ensureContactScratch(contacts.length);

  let maxDepth = 0;
  let meshesTouched = 0;
  let trianglesAdded = 0;

  for (let i = 0; i < entry.targets.length; i++) {
    const tg = entry.targets[i];
    const recoveryS = recOverride ?? tg.recovery;
    const spread = tg.spread;
    const swellRatio = tg.swellRatio;
    const bulgeRatio = tg.bulgeRatio;
    const maxStrain = tg.maxStrain;

    // Transform world contacts into this mesh's local space.
    _invMat.copy(tg.mesh.matrixWorld).invert();
    // Outward press axis in world space (for filtering seat vs backrest contacts).
    const me = tg.mesh.matrixWorld.elements;
    if (tg.axis === 1) _axisWorld.set(me[4], me[5], me[6]).normalize();
    else _axisWorld.set(me[8], me[9], me[10]).normalize();

    const bb = tg.restBox;
    let activeCount = 0;

    for (let cIdx = 0; cIdx < contacts.length; cIdx++) {
      const c = contacts[cIdx];
      const since = c.since ?? -Infinity;
      const until = c.until ?? Infinity;
      const hasExplicitRamp = c.ramp !== undefined;
      const ramp = hasExplicitRamp ? c.ramp : DEFAULT_RAMP;
      const stays = c.markStays !== undefined ? c.markStays : (staysOverride !== null ? staysOverride : tg.markStays);
      if (t < since || c.load <= 0) continue;
      if (t > until && stays === 0 && Math.exp((-LN10 * (t - until)) / Math.max(0.05, recoveryS)) < RECOVERY_CUTOFF) continue;

      // Filter by press direction: default inward press is downward `[0, -1, 0]` except `'back'` (`[0, 0, -1]`).
      if (c.dir) {
        _dirLocal.set(c.dir[0], c.dir[1], c.dir[2]).normalize();
        // Press direction pushes AGAINST outward surface normal (`dot < -0.35`).
        if (_dirLocal.dot(_axisWorld) > -0.35) continue;
      } else if (c.shape === 'back') {
        // Back contact targets surfaces whose outward normal has a strong horizontal component.
        if (Math.abs(_axisWorld.y) > 0.72) continue;
      } else {
        // Seat/hand/head/elbow/knee contact defaults to upward-facing surfaces (`_axisWorld.y > 0.35`).
        if (_axisWorld.y < 0.35) continue;
      }

      if (Array.isArray(c.at)) _v0.set(c.at[0], c.at[1], c.at[2]);
      else _v0.set(c.at.x, c.at.y, c.at.z);
      if (space === 'world') _v0.applyMatrix4(_invMat);

      // Somebody beside a cushion and lower than its middle sits on what it lies on, as next to a pillow on a bed.
      const across = tg.axis === 1 ? 'z' : 'y';
      const up = tg.axis === 1 ? 'y' : 'z';
      const beside = _v0.x < bb.min.x || _v0.x > bb.max.x || _v0[across] < bb.min[across] || _v0[across] > bb.max[across];
      if (beside && _v0[up] < 0.5 * (bb.min[up] + bb.max[up])) continue;

      const preset = c.shape ? SOFT_CONTACT_SHAPES[c.shape] : null;
      const rx = c.radius ?? preset.rx;
      const rzBack = c.radius ?? preset.rzBack;
      const rzFront = c.radius ?? preset.rzFront;
      const area = c.area ?? (c.radius != null ? PI * c.radius * c.radius : preset.area);
      const pressRadius = c.radius != null && c.area == null ? c.radius : Math.sqrt(area / PI);

      let yaw = c.yaw ?? 0;
      if (space === 'world' && tg.axis === 1 && yaw !== 0) {
        const ie = _invMat.elements;
        const sx = Math.sin(yaw);
        const cz = Math.cos(yaw);
        const lx = ie[0] * sx + ie[8] * cz;
        const lz = ie[2] * sx + ie[10] * cz;
        if (lx * lx + lz * lz > 1e-8) yaw = Math.atan2(lx, lz);
      }

      // Skip cushions outside the contact's directional reach + spread margin (important for multi-cushion sofas!).
      _giveSpec.force = c.load;
      _giveSpec.radius = pressRadius;
      _giveSpec.thickness = tg.thickness;
      const fullDepth = giveUnder(tg.material, _giveSpec);
      const skirt = Math.max(spread, SKIRT_PER_DEPTH * fullDepth);
      const absCos = Math.abs(Math.cos(yaw));
      const absSin = Math.abs(Math.sin(yaw));
      const maxRz = rzFront > rzBack ? rzFront : rzBack;
      const reachX = absCos * rx + absSin * maxRz + skirt * 1.4;
      const reach2 = absSin * rx + absCos * maxRz + skirt * 1.4;
      const reachAxis = tg.thickness + 0.14;
      if (_v0.x < bb.min.x - reachX || _v0.x > bb.max.x + reachX) continue;
      if (tg.axis === 1) {
        if (_v0.z < bb.min.z - reach2 || _v0.z > bb.max.z + reach2) continue;
        if (_v0.y < bb.min.y - reachAxis || _v0.y > bb.max.y + reachAxis) continue;
      } else {
        if (_v0.y < bb.min.y - reach2 || _v0.y > bb.max.y + reach2) continue;
        if (_v0.z < bb.min.z - reachAxis || _v0.z > bb.max.z + reachAxis) continue;
      }

      const depth = contactDepthAt(fullDepth, t, since, until, ramp, hasExplicitRamp, recoveryS, stays);
      if (depth < 1e-6) continue;

      _cX[activeCount] = _v0.x;
      _cY[activeCount] = _v0.y;
      _cZ[activeCount] = _v0.z;
      _cRx[activeCount] = rx;
      _cRzB[activeCount] = rzBack;
      _cRzF[activeCount] = rzFront;
      _cCos[activeCount] = Math.cos(yaw);
      _cSin[activeCount] = Math.sin(yaw);
      _cDepth[activeCount] = depth;
      _cSpread[activeCount] = skirt;
      _cSwell[activeCount] = depth * swellRatio;
      _cBulge[activeCount] = depth * bulgeRatio;
      _cPower[activeCount] = c.radius != null ? 2 : (preset?.power ?? 2);
      _cCore[activeCount] = c.radius != null ? 0.45 : (preset?.core ?? 0.45);
      activeCount++;
      if (depth > maxDepth) maxDepth = depth;
    }

    if (activeCount === 0) {
      const existing = meshStates.get(tg.mesh);
      if (existing && !existing.isRest) restoreStateToRest(existing);
      trianglesAdded += tg.trianglesAfter - tg.trianglesBefore;
      continue;
    }

    const st = ensureMeshState(tg, maxEdge);
    applyStateDeformation(st, maxStrain, activeCount);
    if (!st.isRest) meshesTouched++;
    trianglesAdded += tg.trianglesAfter - tg.trianglesBefore;
  }

  out.active = meshesTouched > 0;
  out.depth = maxDepth;
  out.meshesTouched = meshesTouched;
  out.trianglesAdded = trianglesAdded;
  return out;
}

// ── Read-Only Soft Surface Queries (Zero-GC Hot Path) ────────────────────────

const REST_GRID_N = 17;
const restHeightGrids = new WeakMap();

/** True if `thing` carries at least one compliant soft surface (O(1) cached, zero allocations). */
export function isSoftThing(thing) {
  if (!thing || typeof thing !== 'object' || !thing.isObject3D) return false;
  return discoverTargets(thing).targets.length > 0;
}

/** Read-only list of discovered soft targets on `thing` (cached, zero allocations). */
export function softTargetsOf(thing) {
  if (!thing || typeof thing !== 'object' || !thing.isObject3D) return [];
  return discoverTargets(thing).targets;
}

/** Exact 2D vertical-ray triangle intersection returning Y at `(x, z)` or `-Infinity`. */
function triTopYAtXZ(ax, ay, az, bx, by, bz, cx, cy, cz, x, z) {
  const minX = ax < bx ? (ax < cx ? ax : cx) : (bx < cx ? bx : cx);
  if (x < minX - 1e-6) return -Infinity;
  const maxX = ax > bx ? (ax > cx ? ax : cx) : (bx > cx ? bx : cx);
  if (x > maxX + 1e-6) return -Infinity;
  const minZ = az < bz ? (az < cz ? az : cz) : (bz < cz ? bz : cz);
  if (z < minZ - 1e-6) return -Infinity;
  const maxZ = az > bz ? (az > cz ? az : cz) : (bz > cz ? bz : cz);
  if (z > maxZ + 1e-6) return -Infinity;
  const det = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
  if (Math.abs(det) < 1e-11) return -Infinity;
  const inv = 1 / det;
  const u = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) * inv;
  if (u < -1e-5 || u > 1 + 1e-5) return -Infinity;
  const v = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) * inv;
  if (v < -1e-5 || u + v > 1 + 1e-5) return -Infinity;
  return u * ay + v * by + (1 - u - v) * cy;
}

/** Builds a lazy 17x17 rest top-surface height grid for a horizontal (`axis === 1`) target once. */
function restGridOf(tg) {
  let grid = restHeightGrids.get(tg.mesh);
  if (grid) return grid;
  const bb = tg.restBox;
  const x0 = bb.min.x, x1 = bb.max.x, z0 = bb.min.z, z1 = bb.max.z;
  const dx = Math.max(1e-5, x1 - x0), dz = Math.max(1e-5, z1 - z0);
  const st = meshStates.get(tg.mesh);
  const geo = st ? st.restGeo : tg.mesh.geometry;
  const pos = st && st.restGeo === st.pressedGeo ? st.restPos : geo.attributes.position.array;
  const idx = geo.index ? geo.index.array : null;
  const nTri = idx ? Math.floor(idx.length / 3) : Math.floor(pos.length / 9);
  const data = new Float32Array(REST_GRID_N * REST_GRID_N).fill(-Infinity);

  for (let j = 0; j < REST_GRID_N; j++) {
    const gz = z0 + (j / (REST_GRID_N - 1)) * dz;
    for (let i = 0; i < REST_GRID_N; i++) {
      const gx = x0 + (i / (REST_GRID_N - 1)) * dx;
      let best = -Infinity;
      for (let t = 0; t < nTri; t++) {
        const ia = (idx ? idx[3 * t] : 3 * t) * 3;
        const ib = (idx ? idx[3 * t + 1] : 3 * t + 1) * 3;
        const ic = (idx ? idx[3 * t + 2] : 3 * t + 2) * 3;
        const y = triTopYAtXZ(
          pos[ia], pos[ia + 1], pos[ia + 2],
          pos[ib], pos[ib + 1], pos[ib + 2],
          pos[ic], pos[ic + 1], pos[ic + 2],
          gx, gz,
        );
        if (y > best) best = y;
      }
      data[j * REST_GRID_N + i] = best > -Infinity ? best : bb.max.y;
    }
  }
  grid = { x0, z0, invDx: (REST_GRID_N - 1) / dx, invDz: (REST_GRID_N - 1) / dz, data };
  restHeightGrids.set(tg.mesh, grid);
  return grid;
}

/** O(1) bilinear sample of unpressed top surface local Y on a horizontal soft target (zero GC). */
export function sampleSoftRestHeight(tg, localX, localZ) {
  if (!tg || tg.axis !== 1) return -Infinity;
  const g = restGridOf(tg);
  const u = clamp((localX - g.x0) * g.invDx, 0, REST_GRID_N - 1.0001);
  const v = clamp((localZ - g.z0) * g.invDz, 0, REST_GRID_N - 1.0001);
  const i = u | 0, j = v | 0;
  const fu = u - i, fv = v - j;
  const o = j * REST_GRID_N + i;
  const d = g.data;
  return (d[o] + (d[o + 1] - d[o]) * fu) * (1 - fv) + (d[o + REST_GRID_N] + (d[o + REST_GRID_N + 1] - d[o + REST_GRID_N]) * fu) * fv;
}

/**
 * Exact vertical ray-triangle sample of a soft piece's top surface world Y at `(worldX, worldZ)`.
 * Set `pressed = true` (default) to measure the live deformed mesh, or `false` for the rest mesh.
 */
export function sampleSoftSurfaceWorldY(thing, worldX, worldZ, { pressed = true, target = null } = {}) {
  if (!thing || !thing.isObject3D) return -Infinity;
  const entry = discoverTargets(thing);
  if (entry.targets.length === 0) return -Infinity;
  thing.updateWorldMatrix(true, true);

  let bestY = -Infinity;
  for (let ti = 0; ti < entry.targets.length; ti++) {
    const tg = entry.targets[ti];
    if (target && tg !== target) continue;
    if (tg.axis !== 1) continue;
    const me = tg.mesh.matrixWorld.elements;
    _axisWorld.set(me[4], me[5], me[6]).normalize();
    if (_axisWorld.y < 0.35) continue;

    _invMat.copy(tg.mesh.matrixWorld).invert();
    _v0.set(worldX, 0, worldZ).applyMatrix4(_invMat);
    const bb = tg.restBox;
    if (_v0.x < bb.min.x - 0.04 || _v0.x > bb.max.x + 0.04 || _v0.z < bb.min.z - 0.04 || _v0.z > bb.max.z + 0.04) continue;

    const st = meshStates.get(tg.mesh);
    const geo = pressed ? tg.mesh.geometry : (st ? st.restGeo : tg.mesh.geometry);
    const pos = !pressed && st && st.restGeo === st.pressedGeo ? st.restPos : geo.attributes.position.array;
    const idx = geo.index ? geo.index.array : null;
    const nTri = idx ? Math.floor(idx.length / 3) : Math.floor(pos.length / 9);
    const lx = _v0.x, lz = _v0.z;
    let localTop = -Infinity;
    for (let t = 0; t < nTri; t++) {
      const ia = (idx ? idx[3 * t] : 3 * t) * 3;
      const ib = (idx ? idx[3 * t + 1] : 3 * t + 1) * 3;
      const ic = (idx ? idx[3 * t + 2] : 3 * t + 2) * 3;
      const y = triTopYAtXZ(
        pos[ia], pos[ia + 1], pos[ia + 2],
        pos[ib], pos[ib + 1], pos[ib + 2],
        pos[ic], pos[ic + 1], pos[ic + 2],
        lx, lz,
      );
      if (y > localTop) localTop = y;
    }
    if (localTop > -Infinity) {
      _v1.set(lx, localTop, lz).applyMatrix4(tg.mesh.matrixWorld);
      if (_v1.y > bestY) bestY = _v1.y;
    }
  }
  return bestY;
}

// ── Reusable Soft Thing Factories (Closed Outward-Wound Manifolds) ───────────

function addEdgePiping(K, parent, mat, [w, h, d], yAt, radius, name, rTube = 0.005, zOffset = 0, inset = 0.004, crown = 0, belly = 0) {
  const hw = w / 2 - inset;
  const hd = d / 2 - inset;
  const raw = filleted(
    [[hw, yAt, hd + zOffset], [hw, yAt, -hd + zOffset], [-hw, yAt, -hd + zOffset], [-hw, yAt, hd + zOffset]],
    Math.max(0.01, radius * 0.75),
    { closed: true, steps: 6 },
  );
  const ring = evenly(raw, Math.max(48, Math.round((2 * (w + d)) / 0.035)), true);
  const halfX = w / 2;
  const halfZ = d / 2;
  for (let i = 0; i < ring.length; i++) {
    if (crown > 0) {
      const fx = Math.max(0, 1 - (ring[i][0] / halfX) ** 2);
      const fz = Math.max(0, 1 - ((ring[i][2] - zOffset) / halfZ) ** 2);
      ring[i][1] += crown * Math.sqrt(fx * fz);
    }
    if (belly > 0) {
      const ux = Math.min(1, Math.abs(ring[i][0]) / halfX);
      const uz = Math.min(1, Math.abs(ring[i][2] - zOffset) / halfZ);
      ring[i][0] += Math.sign(ring[i][0]) * belly * (ux ** 6);
      ring[i][2] += Math.sign(ring[i][2] - zOffset) * belly * (uz ** 6);
    }
  }
  const mesh = buildSweep(K, parent, mat, ring, { r: rTube, segments: 8, closed: true });
  mesh.name = name;
  return mesh;
}

function tagSoftSeat(K, g, name, { width, depth, height, sink, frontZ = depth / 2, material = 'upholstery', legless = false }) {
  const sit = K.anchor(g, `${name}.seatAnchor`, 0, height, 0);
  const place = K.anchor(g, `${name}.place.0`, 0, 0, 0);
  place.userData.info = { ahead: frontZ, rail: null };
  const placeSit = K.anchor(place, `${place.name}.seatAnchor`, 0, height, 0);
  const seatSpec = {
    node: sit, y: UP_VEC, z: FRONT_VEC, height, width, depth, sitters: 1, legless,
    pitch: 0, backPitch: 0, backHeight: null, armHeight: null, ...(sink > 0 ? { sink } : {}),
  };
  tagFurniture(g, {
    id: name,
    kind: 'chair',
    seatY: height,
    solids: [solidSpan('cushion', -width / 2, width / 2, 0, height, -depth / 2, depth / 2)],
  });
  tagAnchors(g, { seat: seatSpec });
  tagAnchors(place, { seat: { ...seatSpec, node: placeSit } });
  return expose(g, {}, { seat: sit, places: [place] }, {
    seatY: height, seatWidth: width, seatDepth: depth, seatFrontZ: frontZ, sitZ: 0,
    width, depth, height, material, scale: 1,
  });
}

/** Soft piped pillow (down by default) that yields naturally under a hand or head. */
export function createPillow(K, parent, opts = {}) {
  const {
    width = 0.52,
    depth = 0.38,
    height = 0.14,
    material = 'down',
    cover = null,
    recovery = null,
    markStays = null,
    swatch = 'parchment',
    pipingSwatch = 'ochre',
  } = opts;
  const name = uid('Pillow', opts.name);
  const g = standAt(K.anchor(parent, name), opts);
  const coverMat = K.m[swatch] || K.swatch(swatch, { roughness: 0.92 });
  const pipeMat = K.m[pipingSwatch] || K.swatch(pipingSwatch, { roughness: 0.88 });

  const padRadius = Math.min(height * 0.45, 0.055);
  const pad = buildCushion(K, g, coverMat, [0, 0, 0], [width, height, depth], {
    radius: padRadius,
    crown: height * 0.18,
    belly: 0.012,
    detail: 2,
  });
  pad.name = `${name}.pillow`;
  pad.userData.nxSoft = {
    material, cover, thickness: height,
    ...(recovery != null ? { recovery } : {}),
    ...(markStays != null ? { markStays } : {}),
  };
  g.userData.softness = material;
  addEdgePiping(K, g, pipeMat, [width, height, depth], height * 0.5, padRadius * 0.95, `${name}.piping`, 0.0055, 0, -0.001, 0, 0.012);

  return expose(g, {}, {}, { width, depth, height, material });
}

/** Piped floor cushion with seat anchor and configurable fill & cover material. */
export function createFloorCushion(K, parent, opts = {}) {
  const {
    width = 0.68,
    depth = 0.68,
    height = 0.12,
    material = 'upholstery',
    cover = 'wool',
    recovery = null,
    markStays = null,
    swatch = 'bookOxblood',
    pipingSwatch = 'ochre',
  } = opts;
  const name = uid('FloorCushion', opts.name);
  const g = standAt(K.anchor(parent, name), opts);
  const coverMat = K.m[swatch] || K.swatch(swatch, { roughness: 0.9 });
  const pipeMat = K.m[pipingSwatch] || K.swatch(pipingSwatch, { roughness: 0.86 });

  const pad = buildCushion(K, g, coverMat, [0, 0, 0], [width, height, depth], {
    radius: Math.min(height * 0.34, 0.036),
    crown: height * 0.12,
    belly: 0.008,
    detail: 2,
  });
  pad.name = `${name}.cushion`;
  pad.userData.nxSoft = {
    material, cover, thickness: height,
    ...(recovery != null ? { recovery } : {}),
    ...(markStays != null ? { markStays } : {}),
  };
  g.userData.softness = material;
  addEdgePiping(K, g, pipeMat, [width, height, depth], height - 0.008, 0.032, `${name}.piping`, 0.005);

  const sink = seatSinkOf({ material, thickness: height });
  return tagSoftSeat(K, g, name, { width, depth, height, sink, material, legless: true });
}

/** Round upholstered pouf with piped top rim and seat anchor. */
export function createPouf(K, parent, opts = {}) {
  const {
    radius = 0.28,
    height = 0.38,
    material = 'upholstery',
    cover = 'wool',
    recovery = null,
    markStays = null,
    swatch = 'bookOlive',
    pipingSwatch = 'ochre',
  } = opts;
  const name = uid('Pouf', opts.name);
  const g = standAt(K.anchor(parent, name), opts);
  const coverMat = K.m[swatch] || K.swatch(swatch, { roughness: 0.9 });
  const pipeMat = K.m[pipingSwatch] || K.swatch(pipingSwatch, { roughness: 0.86 });

  const body = buildLoft(K, g, coverMat, (u, v) => {
    const a = v * 2 * PI;
    // Smooth drum profile: flat base, gentle barrel swell, crowned top.
    let y, r;
    if (u < 0.08) {
      const k = u / 0.08;
      y = 0;
      r = radius * (0.04 + 0.88 * k);
    } else if (u <= 0.84) {
      const k = (u - 0.08) / 0.76;
      y = height * (0.02 + 0.92 * k);
      r = radius * (0.92 + 0.10 * Math.sin(PI * k));
    } else {
      const k = (u - 0.84) / 0.16;
      y = height * (0.94 + 0.06 * Math.sin((PI * k) / 2));
      r = radius * 0.92 * Math.cos((PI * k) / 2);
    }
    return [r * Math.cos(a), y, r * Math.sin(a)];
  }, { nu: 26, nv: 36 });
  body.name = `${name}.pouf`;
  body.userData.nxSoft = {
    material, cover, thickness: height * 0.55,
    ...(recovery != null ? { recovery } : {}),
    ...(markStays != null ? { markStays } : {}),
  };
  g.userData.softness = material;

  const rim = Array.from({ length: 36 }, (_, i) => {
    const a = (i / 36) * 2 * PI;
    return [radius * 0.92 * Math.cos(a), height * 0.94, radius * 0.92 * Math.sin(a)];
  });
  const pipe = buildSweep(K, g, pipeMat, rim, { r: 0.005, segments: 8, closed: true });
  pipe.name = `${name}.piping`;

  const sink = seatSinkOf({ material, thickness: height * 0.55 });
  return tagSoftSeat(K, g, name, { width: radius * 2, depth: radius * 2, height, sink, frontZ: radius, material });
}

/** Soft pear-shaped bean bag filled with compressible beads (`upholstery` softness, generous travel). */
export function createBeanBag(K, parent, opts = {}) {
  const {
    radius = 0.42,
    height = 0.48,
    material = 'down',
    cover = 'wool',
    recovery = 2.0,
    markStays = null,
    swatch = 'umber',
  } = opts;
  const name = uid('BeanBag', opts.name);
  const g = standAt(K.anchor(parent, name), opts);
  const coverMat = K.m[swatch] || K.swatch(swatch, { roughness: 0.92 });

  const sack = buildLoft(K, g, coverMat, (u, v) => {
    const a = v * 2 * PI;
    let y, r;
    if (u < 0.08) {
      y = 0;
      r = radius * (0.04 + 0.86 * (u / 0.08));
    } else if (u <= 0.82) {
      const k = (u - 0.08) / 0.74;
      y = height * (0.02 + 0.86 * k);
      r = radius * (0.90 + 0.14 * Math.sin(PI * Math.pow(k, 0.75)) - 0.18 * k * k);
    } else {
      const k = (u - 0.82) / 0.18;
      y = height * (0.88 + 0.12 * Math.sin((PI * k) / 2));
      r = radius * 0.72 * Math.cos((PI * k) / 2);
    }
    const slump = 1 + 0.04 * Math.cos(3 * a) * Math.sin(PI * u);
    return [r * slump * Math.cos(a), y, r * slump * Math.sin(a)];
  }, { nu: 28, nv: 40 });
  sack.name = `${name}.beanbag`;
  sack.userData.nxSoft = {
    material, cover, thickness: height * 0.60, recovery,
    ...(markStays != null ? { markStays } : {}),
  };
  g.userData.softness = material;

  const sink = seatSinkOf({ material, thickness: height * 0.60 });
  return tagSoftSeat(K, g, name, { width: radius * 1.8, depth: radius * 1.8, height: height * 0.96, sink, frontZ: radius * 0.9, material });
}

/**
 * Timber-framed feather bed with a plush goose-down mattress (`material: 'down'`), piped seam,
 * and optional down pillow; tagged with a seat anchor so a figure sits directly on the bed edge.
 */
export function createFeatherBed(K, parent, opts = {}) {
  const {
    width = 1.48,
    depth = 0.88,
    height = 0.54,
    mattressHeight = 0.16,
    material = 'down',
    cover = null,
    recovery = 1.5,
    markStays = null,
    wood = 'walnut',
    swatch = 'parchment',
    pipingSwatch = 'ochre',
    withPillow = true,
  } = opts;
  const name = uid('FeatherBed', opts.name);
  const g = standAt(K.anchor(parent, name), opts);
  const woodMat = K.m[wood] || K.m.walnut;
  const coverMat = K.m[swatch] || K.swatch(swatch, { roughness: 0.94 });
  const pipeMat = K.m[pipingSwatch] || K.swatch(pipingSwatch, { roughness: 0.88 });

  const deckTop = height - mattressHeight;
  const legH = Math.max(0.14, deckTop - 0.06);
  const hw = width / 2;
  const hd = depth / 2;

  // Rigid timber bedstead: four turned/rounded legs, perimeter rails, slatted deck, low headboard.
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      K.cylOn(g, woodMat, sx * (hw - 0.04), 0, sz * (hd - 0.04), 0.026, deckTop, 14, 0.032).name = `${name}.leg`;
    }
  }
  for (const sz of [-1, 1]) {
    K.roundedBox(g, woodMat, 0, legH + 0.03, sz * (hd - 0.025), width, 0.065, 0.04, { radius: 0.008 }).name = `${name}.rail`;
  }
  for (const sx of [-1, 1]) {
    K.roundedBox(g, woodMat, sx * (hw - 0.025), legH + 0.03, 0, 0.04, 0.065, depth - 0.06, { radius: 0.008 }).name = `${name}.rail`;
  }
  K.roundedBox(g, woodMat, 0, deckTop - 0.012, 0, width - 0.05, 0.024, depth - 0.05, { radius: 0.004 }).name = `${name}.deck`;
  // Low panelled timber headboard behind the bed (-Z).
  K.roundedBox(g, woodMat, 0, deckTop + 0.24, -hd + 0.02, width, 0.48, 0.036, { radius: 0.01 }).name = `${name}.frame`;

  // Plush goose-down feather mattress resting on `deckTop`.
  const mw = width - 0.06;
  const md = depth - 0.08;
  const crown = 0.018;
  const mattress = buildCushion(K, g, coverMat, [0, deckTop, 0.015], [mw, mattressHeight, md], {
    radius: 0.045,
    crown,
    belly: 0.014,
    detail: 2,
  });
  mattress.name = `${name}.mattress`;
  mattress.userData.nxSoft = {
    material, cover, thickness: mattressHeight, recovery,
    ...(markStays != null ? { markStays } : {}),
  };
  g.userData.softness = material;

  addEdgePiping(K, g, pipeMat, [mw, mattressHeight, md], deckTop + mattressHeight + 0.001, 0.04, `${name}.piping`, 0.006, 0.015, 0.022, crown);

  if (withPillow) {
    createPillow(K, g, {
      name: `${name}.headPillow`,
      x: -width * 0.26,
      y: height - 0.005,
      z: -hd + 0.22,
      width: 0.50,
      depth: 0.34,
      height: 0.13,
      material: 'down',
      swatch,
      pipingSwatch,
    });
  }

  const seatZ = 0.12;
  const fzAtSeat = Math.max(0, 1 - ((seatZ - 0.015) / (md / 2)) ** 2);
  const topY = height + crown * Math.sqrt(fzAtSeat);
  const sink = seatSinkOf({ material, thickness: mattressHeight });
  const sit = K.anchor(g, `${name}.seatAnchor`, 0, topY, seatZ);
  const place = K.anchor(g, `${name}.place.0`, 0, 0, seatZ);
  place.userData.info = { ahead: hd - seatZ, rail: null };
  const placeSit = K.anchor(place, `${place.name}.seatAnchor`, 0, topY, 0);
  const seatSpec = {
    node: sit, y: UP_VEC, z: FRONT_VEC, height: topY, width: mw, depth: md, sitters: 1, legless: false,
    pitch: 0, backPitch: 0, backHeight: null, armHeight: null, sink,
  };
  tagFurniture(g, {
    id: name,
    kind: 'chair',
    seatY: topY,
    solids: [
      solidSpan('base', -hw, hw, 0, deckTop, -hd, hd),
      solidSpan('mattress', -mw / 2, mw / 2, deckTop, topY, -md / 2 + 0.015, md / 2 + 0.015),
    ],
  });
  tagAnchors(g, { seat: seatSpec });
  tagAnchors(place, { seat: { ...seatSpec, node: placeSit } });
  return expose(g, {}, { seat: sit, places: [place] }, {
    seatY: topY, seatWidth: mw, seatDepth: md, seatFrontZ: hd, sitZ: 0.12,
    width, depth, height: topY, material, scale: 1,
  });
}
