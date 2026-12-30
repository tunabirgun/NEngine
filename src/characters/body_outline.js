/**
 * NEngine Dressed Body Outline, Lap Contact & Smooth Arm Clearance (Pure CPU)
 *
 * Measures a figure's drawn trunk, coat, skirt, apron, and clothed legs directly on its posed
 * meshes via `solid_depth.js` BVHs (reusing `body_map.js` visibility rules and `clothing.js`
 * width/hand tables) so `outline.depth(point, radius)` agrees with `createSolid()` across
 * standing, bent, and seated postures with zero per-frame allocations.
 */

import * as T from '../core/three.js';
import { clamp, lerp } from '../core/math.js';
import { isShown } from '../validation/body_map.js';
import { createSolid, depthAtXYZ, outerWallIndex } from '../validation/solid_depth.js';
import { RIG, HAND_PRESETS, clonePose, legJoints } from './figures.js';
import { SLEEVE, tubeWidthAt, handSpheresOf, restClothes } from './clothing.js';
import { createHandPose } from './hand_model.js';
import { ARM_POSTURE_LIMITS, readArmPosture } from './arm_posture.js';
import {
  computeFigureSignature,
  computeGarmentSignature,
  createHasher,
  getGlobalSolveCache,
  hashSolveInput,
  mixActiveSeats,
} from '../runtime/solve_cache.js';

const _stack = new Int32Array(256);
const _closest = new Float64Array(3);
const [_v0, _v1, _v2, _v3, _v4, _v5, _armS, _armE, _armW] = Array.from({ length: 9 }, () => new T.Vector3());
const _q0 = new T.Quaternion(), _q1 = new T.Quaternion();
const _m0 = new T.Matrix4(), _invParent = new T.Matrix4();
const _eZXY = new T.Euler(0, 0, 0, 'ZXY'), _fwdZ = new T.Vector3(0, 0, 1);
const _legBuf = { hip: [0, 0, 0], knee: [0, 0, 0], ankle: [0, 0, 0] };
const _rawApply = new WeakMap();
/** Registers `createFigure`'s internal `applyPose` so planning probes never trip external spies. */
export const registerApplyPose = (figure, fn) => { _rawApply.set(figure, fn); };
export const applyRaw = (figure, pose) => (_rawApply.get(figure) || figure.applyPose)(pose);

// ── Exact BVH exterior distance & vertical lap raycast on `solid_depth.js` solids ──

function closestPointOnTri(p, a, b, c, x, y, z) {
  const ax = p[a], ay = p[a + 1], az = p[a + 2], bx = p[b], by = p[b + 1], bz = p[b + 2], cx = p[c], cy = p[c + 1], cz = p[c + 2];
  const abx = bx - ax, aby = by - ay, abz = bz - az, acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = x - ax, apy = y - ay, apz = z - az, d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) { _closest[0] = ax; _closest[1] = ay; _closest[2] = az; return; }
  const bpx = x - bx, bpy = y - by, bpz = z - bz, d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) { _closest[0] = bx; _closest[1] = by; _closest[2] = bz; return; }
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3 || 1); _closest[0] = ax + v * abx; _closest[1] = ay + v * aby; _closest[2] = az + v * abz; return; }
  const cpx = x - cx, cpy = y - cy, cpz = z - cz, d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) { _closest[0] = cx; _closest[1] = cy; _closest[2] = cz; return; }
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6 || 1); _closest[0] = ax + w * acx; _closest[1] = ay + w * acy; _closest[2] = az + w * acz; return; }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / (d4 - d3 + (d5 - d6) || 1); _closest[0] = bx + w * (cx - bx); _closest[1] = by + w * (cy - by); _closest[2] = bz + w * (cz - bz); return; }
  const den = 1 / (va + vb + vc || 1), v = vb * den, w = vc * den;
  _closest[0] = ax + abx * v + acx * w; _closest[1] = ay + aby * v + acy * w; _closest[2] = az + abz * v + acz * w;
}

function boxDistSq(bb, node, x, y, z) {
  const o = 6 * node;
  const dx = x < bb[o] ? bb[o] - x : x > bb[o + 3] ? x - bb[o + 3] : 0;
  const dy = y < bb[o + 1] ? bb[o + 1] - y : y > bb[o + 4] ? y - bb[o + 4] : 0;
  const dz = z < bb[o + 2] ? bb[o + 2] - z : z > bb[o + 5] ? z - bb[o + 5] : 0;
  return dx * dx + dy * dy + dz * dz;
}

/** Squared Euclidean distance from `(x, y, z)` to nearest real (non-cap) triangle of `solid`. Zero GC. */
function nearestDistSqBVH(solid, x, y, z, bestD2) {
  if (!solid.nt) return bestD2;
  if (!solid.loaded) solid.load();
  if (solid.fit < 0) solid.refit();
  const { bb, na, nb, nr, order, tri, p, cap } = solid;
  let top = 0;
  _stack[top++] = 0;
  while (top > 0) {
    const node = _stack[--top];
    if (boxDistSq(bb, node, x, y, z) >= bestD2) continue;
    const right = nr[node];
    if (right < 0) {
      for (let i = na[node], end = nb[node]; i < end; i++) {
        const t = order[i];
        if (cap[t]) continue;
        closestPointOnTri(p, 3 * tri[3 * t], 3 * tri[3 * t + 1], 3 * tri[3 * t + 2], x, y, z);
        const dx = _closest[0] - x, dy = _closest[1] - y, dz = _closest[2] - z, d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < bestD2) bestD2 = d2;
      }
      continue;
    }
    const left = node + 1, dl = boxDistSq(bb, left, x, y, z), dr = boxDistSq(bb, right, x, y, z);
    if (dl < dr) { if (dr < bestD2) _stack[top++] = right; if (dl < bestD2) _stack[top++] = left; }
    else { if (dl < bestD2) _stack[top++] = left; if (dr < bestD2) _stack[top++] = right; }
  }
  return bestD2;
}

/** Highest upward-facing real triangle hit straight below `(x, yTop, z)` across `solids`. Zero GC. */
function rayDownSolids(solids, x, yTop, z, outHit) {
  let bestY = -Infinity, bnx = 0, bny = 1, bnz = 0;
  for (let si = 0; si < solids.length; si++) {
    const solid = solids[si];
    if (!solid.nt) continue;
    if (!solid.loaded) solid.load();
    if (solid.fit < 0) solid.refit();
    const b = solid.box;
    if (x < b[0] - 1e-4 || x > b[3] + 1e-4 || z < b[2] - 1e-4 || z > b[5] + 1e-4 || b[4] <= bestY) continue;
    const { bb, na, nb, nr, order, tri, p, cap, fn, sign } = solid;
    let top = 0;
    _stack[top++] = 0;
    while (top > 0) {
      const node = _stack[--top], o = 6 * node;
      if (x < bb[o] - 1e-5 || x > bb[o + 3] + 1e-5 || z < bb[o + 2] - 1e-5 || z > bb[o + 5] + 1e-5 || bb[o + 4] <= bestY) continue;
      const right = nr[node];
      if (right >= 0) { _stack[top++] = right; _stack[top++] = node + 1; continue; }
      for (let i = na[node], end = nb[node]; i < end; i++) {
        const t = order[i];
        if (cap[t]) continue;
        const ny = fn[3 * t + 1] * sign;
        if (ny < 0.15) continue;
        const ia = 3 * tri[3 * t], ib = 3 * tri[3 * t + 1], ic = 3 * tri[3 * t + 2];
        const ax = p[ia], ay = p[ia + 1], az = p[ia + 2], bx = p[ib], by = p[ib + 1], bz = p[ib + 2], cx = p[ic], cy = p[ic + 1], cz = p[ic + 2];
        const d1 = (x - bx) * (az - bz) - (ax - bx) * (z - bz), d2 = (x - cx) * (bz - cz) - (bx - cx) * (z - cz), d3 = (x - ax) * (cz - az) - (cx - ax) * (z - az);
        if ((d1 < -1e-6 || d2 < -1e-6 || d3 < -1e-6) && (d1 > 1e-6 || d2 > 1e-6 || d3 > 1e-6)) continue;
        const den = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
        if (Math.abs(den) < 1e-12) continue;
        const w0 = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / den, w1 = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / den;
        const y = w0 * ay + w1 * by + (1 - w0 - w1) * cy;
        if (y <= yTop && y > bestY) { bestY = y; bnx = fn[3 * t] * sign; bny = ny; bnz = fn[3 * t + 2] * sign; }
      }
    }
  }
  if (!Number.isFinite(bestY)) return false;
  outHit.y = bestY; outHit.nx = bnx; outHit.ny = bny; outHit.nz = bnz;
  return true;
}

// ── Outline creation & caching ───────────────────────────────────────────────

function clothSignature(figure) {
  let sig = `${figure.garments ? 'c' : 'p'}|${figure.build.toFixed(4)}|${figure.scale.toFixed(4)}`;
  if (figure.garments?.parts) for (const m of figure.garments.parts) sig += `:${m.name}:${m.visible ? 1 : 0}`;
  else if (figure.panels) for (const k of Object.keys(figure.panels)) if (figure.panels[k]) sig += `:${k}:${figure.panels[k].visible ? 1 : 0}`;
  return sig;
}

function collectBodySolids(figure) {
  const clothParts = figure.garments?.parts ?? [];
  const hasCloth = clothParts.length > 0;
  const prefix = figure.name ?? '';
  const solids = [], lapSolids = [], taken = new Set();

  // Split one-piece trouser tubes identically to `body_map.js` (80 mm clear of knee bend) so seated
  // knees match `createSolid()` to 0.000 mm.
  if (hasCloth) {
    const trousers = clothParts.filter((m) => /\.trouser$/.test(m.name));
    let ti = 0;
    for (const limb of figure.limbs) {
      if (limb.arm || limb.a.visible) continue;
      const m = trousers[ti++];
      if (!m || !isShown(m)) continue;
      taken.add(m);
      const uv = m.geometry.attributes.uv, outer = outerWallIndex(m.geometry);
      const upper = [], bend = [], lower = [];
      for (let t = 0; t < outer.length; t += 3) {
        const a = outer[t], b = outer[t + 1], c = outer[t + 2], y = Math.max(uv.getY(a), uv.getY(b), uv.getY(c));
        if (y > -limb.l1 + 0.080) upper.push(a, b, c);
        else if (y <= -limb.l1 - 0.080) lower.push(a, b, c);
        else bend.push(a, b, c);
      }
      if (upper.length) { const s = createSolid(m, { index: upper, space: 10, tag: 'thigh' }); s._cloth = true; solids.push(s); lapSolids.push(s); }
      if (bend.length) { const s = createSolid(m, { index: bend, space: 10, tag: 'bend' }); s._cloth = true; solids.push(s); lapSolids.push(s); }
      if (lower.length) { const s = createSolid(m, { index: lower, space: 10, tag: 'shin' }); s._cloth = true; solids.push(s); lapSolids.push(s); }
    }
  }
  for (const limb of figure.limbs) {
    if (limb.arm) continue;
    for (const m of [limb.a, limb.b, limb.shoulder, limb.joint]) {
      taken.add(m);
      if (isShown(m)) { const s = createSolid(m, { space: 10, tag: m.name || 'leg' }); solids.push(s); lapSolids.push(s); }
    }
  }
  figure.root.traverse((o) => {
    if (!o.isMesh || taken.has(o) || !isShown(o)) return;
    const q = prefix && o.name.startsWith(prefix) ? o.name.slice(prefix.length) : o.name;
    if (/\.garment$/.test(q)) {
      const s = createSolid(o, { outerOnly: true, space: 10, tag: q }); s._cloth = true; solids.push(s); lapSolids.push(s);
    } else if (/\.apron$/.test(q)) {
      const s = createSolid(o, { space: 10, tag: q }); s._cloth = true; solids.push(s); lapSolids.push(s);
    } else if (/\.(lapelCloth|apronTie|apronStrap)$/.test(q)) {
      const s = createSolid(o, { open: true, space: 10, tag: q }); s._cloth = true; solids.push(s);
    } else if (!hasCloth && /\.(torsoLower|torsoUpper|pelvis)$/.test(q)) {
      solids.push(createSolid(o, { space: 10, tag: q }));
    } else if (!hasCloth && /\.(tail|coatFront|apron)\w*Mesh$/.test(q)) {
      const s = createSolid(o, { closeRims: false, open: true, space: 10, tag: q }); solids.push(s); lapSolids.push(s);
    }
  });
  return { solids, lapSolids };
}

/**
 * Measures `figure`'s drawn body, clothes, and legs into exact `solid_depth.js` BVH solids so
 * `outline.depth(point, radius)` agrees with `createSolid()` across standing, bent, and seated
 * postures with zero per-frame allocation.
 */
export function createBodyOutline(figure) {
  if (!figure?.root || !Array.isArray(figure.arms)) throw new TypeError('createBodyOutline: expected a figure from createFigure()');
  const sig = clothSignature(figure);
  figure.root.updateMatrixWorld(true);
  const { solids, lapSolids } = collectBodySolids(figure);
  const hasCloth = Boolean(figure.garments?.parts?.length);

  const upperArmR = [0, 1].map((i) => hasCloth && !figure.arms[i].a.visible
    ? [tubeWidthAt(SLEEVE, 0.55), tubeWidthAt(SLEEVE, 0.80), tubeWidthAt(SLEEVE, 1.0)]
    : [figure.arms[i].a.geometry?.boundingBox?.max?.x || 0.052, (figure.arms[i].a.geometry?.boundingBox?.max?.x || 0.052) * 0.96, 0.048]);
  const forearmR = [0, 1].map((i) => hasCloth && !figure.arms[i].b.visible
    ? [tubeWidthAt(SLEEVE, 1.25), tubeWidthAt(SLEEVE, 1.50), tubeWidthAt(SLEEVE, 1.75), tubeWidthAt(SLEEVE, 2.0)]
    : [figure.arms[i].b.geometry?.boundingBox?.max?.x || 0.044, (figure.arms[i].b.geometry?.boundingBox?.max?.x || 0.044) * 0.93, (figure.arms[i].b.geometry?.boundingBox?.max?.x || 0.044) * 0.86, 0.036]);

  function loadAndRefit(clothDirty = false) {
    figure.root.updateMatrixWorld(true);
    for (let i = 0; i < solids.length; i++) { if (clothDirty && solids[i]._cloth) solids[i].version = -1; solids[i].load(); solids[i].refit(); }
  }
  loadAndRefit(true);

  let pendingUnpressed = false;
  let bodyCacheCtx = null;

  function computeUnpressedBodyCtx() {
    figure.root.updateMatrixWorld(true);
    const h = createHasher();
    h.mixArray(figure.body.matrixWorld.elements);
    h.mixArray(figure.hips.matrixWorld.elements);
    h.mixArray(figure.lumbar.matrixWorld.elements);
    h.mixArray(figure.thoracic.matrixWorld.elements);
    for (let i = 0; i < 2; i++) {
      const leg = figure.legs[i];
      _v0.setFromMatrixPosition(leg.start.matrixWorld); h.mixNum(_v0.x); h.mixNum(_v0.y); h.mixNum(_v0.z);
      _v0.setFromMatrixPosition(leg.joint.matrixWorld); h.mixNum(_v0.x); h.mixNum(_v0.y); h.mixNum(_v0.z);
      _v0.setFromMatrixPosition(leg.end.matrixWorld); h.mixNum(_v0.x); h.mixNum(_v0.y); h.mixNum(_v0.z);
    }
    const lag = figure.pose?.garmentLag;
    h.mixNum(lag?.trailPitch || 0);
    h.mixNum(lag?.lateralWhip || 0);
    _v0.setFromMatrixPosition(figure.hips.matrixWorld);
    mixActiveSeats(h, figure, [_v0.x, _v0.y, _v0.z]);
    return {
      figureSig: computeFigureSignature(figure),
      garmentSig: computeGarmentSignature(figure),
      bodyHash: h.hex(),
    };
  }

  function flushUnpressed() {
    if (!pendingUnpressed) return;
    pendingUnpressed = false;
    const dirty = Boolean(figure.garments?.drapeBody);
    if (dirty) figure.garments.drapeBody();
    loadAndRefit(dirty);
  }

  function update(pose = null, { unpressed = false, cacheArm = true } = {}) {
    if (!pose) {
      if (unpressed && figure.garments?.resting === true && getGlobalSolveCache().isEnabled()) {
        // Hand-inclusive probes use every finger sphere and never read the arm-only cache.
        if (!cacheArm) figure.root.updateMatrixWorld(true);
        bodyCacheCtx = cacheArm ? computeUnpressedBodyCtx() : null;
        pendingUnpressed = true;
        return outline;
      }
      pendingUnpressed = false;
      bodyCacheCtx = null;
      const dirty = Boolean(unpressed && figure.garments?.drapeBody);
      if (dirty) figure.garments.drapeBody();
      loadAndRefit(dirty);
      return outline;
    }
    pendingUnpressed = false;
    bodyCacheCtx = null;
    const saved = figure.pose;
    restClothes(figure, () => {
      applyRaw(figure, pose);
      const dirty = Boolean(figure.garments?.drapeBody);
      if (dirty) figure.garments.drapeBody();
      loadAndRefit(dirty);
      if (saved) applyRaw(figure, saved);
    });
    return outline;
  }

  /** Signed depth in metres of world `(x, y, z)` expanded by `radius` metres (>0 inside, <0 outside). Zero GC. */
  function depthXYZ(x, y, z, radius = 0, incumbent = -Infinity) {
    if (pendingUnpressed) flushUnpressed();
    let maxIn = 0, minD2 = Infinity;
    for (let i = 0; i < solids.length; i++) {
      const s = solids[i];
      if (!s.open) { const d = depthAtXYZ(s, x, y, z); if (d > maxIn) maxIn = d; }
    }
    if (maxIn > 0) return maxIn + radius;
    // Outside all solids, a sphere can beat the current maximum only if a
    // surface is closer than radius - incumbent. Interior tests above stay exact.
    if (radius <= incumbent) return incumbent;
    const bound = (radius - incumbent + 1e-12) ** 2;
    minD2 = bound;
    for (let i = 0; i < solids.length; i++) minD2 = nearestDistSqBVH(solids[i], x, y, z, minD2);
    if (minD2 === bound && bound < Infinity) return incumbent;
    return (minD2 < Infinity ? -Math.sqrt(minD2) : -1) + radius;
  }

  function depth(point, radius = 0) {
    return Array.isArray(point) ? depthXYZ(point[0], point[1], point[2], radius) : depthXYZ(point.x, point.y, point.z, radius);
  }

  const outline = {
    figure, signature: sig, solids, lapSolids, upperArmR, forearmR, update, depth, depthXYZ,
    rayDownLap: (x, yTop, z, hit) => { if (pendingUnpressed) flushUnpressed(); return rayDownSolids(lapSolids, x, yTop, z, hit); },
    _flushUnpressed: flushUnpressed,
    get _bodyCacheCtx() { return bodyCacheCtx; },
  };
  figure._bodyOutline = outline;
  return outline;
}

export function bodyOutlineOf(figure) {
  const sig = clothSignature(figure);
  return figure._bodyOutline && figure._bodyOutline.signature === sig ? figure._bodyOutline : createBodyOutline(figure);
}

// ── Arm depth & smooth arm clearance ─────────────────────────────────────────

const MAX_SPOTS = 64;
const _spots = new Float64Array(MAX_SPOTS * 4);

function sampleArmSpots(figure, outline, hand, includeHand, from06 = false) {
  const s = figure.dims.scale, arm = figure.arms[hand];
  arm.start.getWorldPosition(_armS); arm.joint.getWorldPosition(_armE); arm.end.getWorldPosition(_armW);
  let n = 0;
  const push = (x, y, z, r) => { const o = n++ * 4; _spots[o] = x; _spots[o + 1] = y; _spots[o + 2] = z; _spots[o + 3] = r; };
  const startT = from06 ? 0.60 : Math.max(0.45, 0.145 / arm.l1), upR = outline.upperArmR[hand], loR = outline.forearmR[hand];
  for (let i = 0; i < 4; i++) {
    const t = lerp(startT, 1.0, i / 3), ri = i === 0 ? upR[0] : i === 1 ? lerp(upR[0], upR[1], 0.5) : i === 2 ? upR[1] : upR[2];
    push(_armS.x + (_armE.x - _armS.x) * t, _armS.y + (_armE.y - _armS.y) * t, _armS.z + (_armE.z - _armS.z) * t, ri * s);
  }
  for (let i = 0; i < 4; i++) {
    const t = (i + 1) * 0.25;
    push(_armE.x + (_armW.x - _armE.x) * t, _armE.y + (_armW.y - _armE.y) * t, _armE.z + (_armW.z - _armE.z) * t, loR[i] * s);
  }
  return includeHand ? handSpheresOf(figure, hand, null, _spots, n, s, 0.004) : n;
}

export function armDepth(figure, hand, { outline = null, includeHand = false, signed = false, from06 = true, skipUpdate = false } = {}) {
  if (hand !== 0 && hand !== 1) throw new RangeError(`armDepth: hand must be 0 or 1 (got ${hand})`);
  const out = outline || bodyOutlineOf(figure);
  if (!skipUpdate) out.update(null);
  const ctx = skipUpdate && !includeHand ? out._bodyCacheCtx : null;
  const cache = ctx ? getGlobalSolveCache() : null;
  let cacheKeyParts = null;
  if (ctx && cache.isEnabled()) {
    const arm = figure.arms[hand];
    arm.start.getWorldPosition(_armS); arm.joint.getWorldPosition(_armE); arm.end.getWorldPosition(_armW);
    const h = createHasher();
    h.mixStr(ctx.bodyHash);
    h.mixNum(hand); h.mixBool(Boolean(from06)); h.mixBool(Boolean(signed));
    h.mixNum(_armS.x); h.mixNum(_armS.y); h.mixNum(_armS.z);
    h.mixNum(_armE.x); h.mixNum(_armE.y); h.mixNum(_armE.z);
    h.mixNum(_armW.x); h.mixNum(_armW.y); h.mixNum(_armW.z);
    cacheKeyParts = { solver: 'armDepth', figureSig: ctx.figureSig, garmentSig: ctx.garmentSig, inputHash: h.hex() };
    const hit = cache.get(cacheKeyParts, { ephemeral: true });
    if (hit !== undefined) return hit;
  }
  if (out._flushUnpressed) out._flushUnpressed();
  const n = sampleArmSpots(figure, out, hand, includeHand, from06);
  let worst = -Infinity;
  for (let i = 0; i < n; i++) {
    const o = i * 4, d = out.depthXYZ(_spots[o], _spots[o + 1], _spots[o + 2], _spots[o + 3], worst);
    if (d > worst) worst = d;
  }
  const result = signed ? worst : Math.max(0, worst);
  if (cacheKeyParts) cache.set(cacheKeyParts, result, { ephemeral: true });
  return result;
}

function assertFinitePose(pose, caller) {
  if (!pose || typeof pose !== 'object') throw new TypeError(`${caller}: expected a pose object`);
  const chk = (v, label) => { if (v != null && (typeof v !== 'number' || !Number.isFinite(v))) throw new RangeError(`${caller}: non-finite ${label} (${v})`); };
  if (pose.root) for (const k of ['x', 'y', 'z', 'yaw']) chk(pose.root[k], `root.${k}`);
  if (pose.hips) for (const k of ['dx', 'dy', 'dz', 'pitch', 'yaw', 'roll']) chk(pose.hips[k], `hips.${k}`);
  if (pose.spine) for (const k of ['pitch', 'yaw', 'roll']) chk(pose.spine[k], `spine.${k}`);
  if (pose.head) for (const k of ['pitch', 'yaw', 'roll']) chk(pose.head[k], `head.${k}`);
  if (Array.isArray(pose.hands)) {
    for (let i = 0; i < pose.hands.length; i++) {
      const h = pose.hands[i];
      if (!h) continue;
      if (h.pos) for (let c = 0; c < 3; c++) chk(h.pos[c], `hands[${i}].pos[${c}]`);
      if (h.quat) for (let c = 0; c < 4; c++) chk(h.quat[c], `hands[${i}].quat[${c}]`);
      chk(h.swivel, `hands[${i}].swivel`); chk(h.roll, `hands[${i}].roll`);
    }
  }
}

const _res = new Float64Array(MAX_SPOTS + 4), _r0 = new Float64Array(MAX_SPOTS + 4), _jac = new Float64Array((MAX_SPOTS + 4) * 4);
const _matA = Array.from({ length: 4 }, () => new Float64Array(5)), _dx = new Float64Array(4), _posture = {};
const softplus = (x, k) => (x <= -k ? 0 : x >= k ? x : ((x + k) * (x + k)) / (4 * k));

/**
 * Smoothly moves hand and elbow of `pose` until each listed arm clears `figure`'s dressed body
 * outline by `gap` metres (default `4 mm`). Arms >= 2 cm clear stay bit-identical. Refuses `NaN`.
 */
export function clearArms(figure, pose, { hands = [0, 1], hold = [false, false], gap = 0.004, outline = null, rounds = 8, swivelWeight = 0.02, posWeights = null, maxAbduction = 42, includeHand = true } = {}) {
  assertFinitePose(pose, 'clearArms');
  for (const hi of hands) if (hi !== 0 && hi !== 1) throw new RangeError(`clearArms: hand must be 0 or 1 (got ${hi})`);
  const out = outline || bodyOutlineOf(figure), savedPose = figure.pose, s = figure.dims.scale;
  const yaw = pose.root?.yaw || 0, cs = Math.cos(yaw), sn = Math.sin(yaw);
  const STEP = [0.02, 0.002 * s, 0.002 * s, 0.002 * s], WEIGHT = [swivelWeight, posWeights?.[0] ?? 0.05, posWeights?.[1] ?? 0.08, posWeights?.[2] ?? 0.05];

  const evalArm = (i) => {
    applyRaw(figure, pose); figure.root.updateMatrixWorld(true);
    const n = sampleArmSpots(figure, out, i, includeHand, false);
    let maxSigned = -Infinity;
    for (let k = 0; k < n; k++) {
      const o = k * 4, d = out.depthXYZ(_spots[o], _spots[o + 1], _spots[o + 2], _spots[o + 3]);
      if (d > maxSigned) maxSigned = d;
      _res[k] = softplus(d + gap, 0.004);
    }
    readArmPosture(figure, i, _posture);
    _res[n] = softplus((_posture.abduction - maxAbduction) * 0.006, 0.004);
    _res[n + 1] = softplus((_posture.behind - ARM_POSTURE_LIMITS.behind) * 0.5, 0.005);
    _res[n + 2] = _posture.raised < ARM_POSTURE_LIMITS.raised ? softplus((_posture.level - ARM_POSTURE_LIMITS.level) * 0.5, 0.005) : 0;
    _res[n + 3] = softplus(figure.state.hands[i].residual - 0.001, 0.002) * 2;
    return { n: n + 4, maxSigned };
  };

  restClothes(figure, () => {
    applyRaw(figure, pose);
    out.update(null, { unpressed: true });
    for (let hi = 0; hi < hands.length; hi++) {
      const i = hands[hi], h = pose.hands[i];
      if (!h) continue;
      const side = i ? 1 : -1, p0x = h.pos[0], p0y = h.pos[1], p0z = h.pos[2], w0 = h.swivel || 0;
      if (evalArm(i).maxSigned <= -0.02) continue;
      const nx = hold[i] ? 1 : 4, x = [0, 0, 0, 0];
      const put = () => {
        h.swivel = w0 + x[0];
        if (nx > 1) { const lx = side * x[1]; h.pos[0] = p0x + lx * cs + x[3] * sn; h.pos[1] = p0y + x[2]; h.pos[2] = p0z - lx * sn + x[3] * cs; }
        return evalArm(i).n;
      };
      for (let it = 0; it < rounds; it++) {
        const n = put();
        for (let j = 0; j < n; j++) _r0[j] = _res[j];
        for (let k = 0; k < nx; k++) { x[k] += STEP[k]; put(); const inv = 1 / STEP[k]; for (let j = 0; j < n; j++) _jac[4 * j + k] = (_res[j] - _r0[j]) * inv; x[k] -= STEP[k]; }
        for (let a = 0; a < nx; a++) {
          for (let b = 0; b < nx; b++) { let sum = 0; for (let j = 0; j < n; j++) sum += _jac[4 * j + a] * _jac[4 * j + b]; _matA[a][b] = sum; }
          const w2 = WEIGHT[a] * WEIGHT[a];
          _matA[a][a] += w2 + (a ? 1e-3 : 1e-5);
          let rhs = -w2 * x[a];
          for (let j = 0; j < n; j++) rhs -= _jac[4 * j + a] * _r0[j];
          _matA[a][nx] = rhs;
        }
        for (let a = 0; a < nx; a++) {
          let piv = a;
          for (let b = a + 1; b < nx; b++) if (Math.abs(_matA[b][a]) > Math.abs(_matA[piv][a])) piv = b;
          if (piv !== a) { const tmp = _matA[a]; _matA[a] = _matA[piv]; _matA[piv] = tmp; }
          if (Math.abs(_matA[a][a]) < 1e-12) continue;
          for (let b = a + 1; b < nx; b++) { const f = _matA[b][a] / _matA[a][a]; for (let c = a; c <= nx; c++) _matA[b][c] -= f * _matA[a][c]; }
        }
        for (let a = nx - 1; a >= 0; a--) {
          let q = _matA[a][nx]; for (let c = a + 1; c < nx; c++) q -= _matA[a][c] * _dx[c];
          _dx[a] = Math.abs(_matA[a][a]) > 1e-12 ? q / _matA[a][a] : 0;
        }
        for (let k = 0; k < nx; k++) x[k] += clamp(_dx[k], -(k ? 0.03 * s : 0.35), k ? 0.03 * s : 0.35);
      }
      put();
    }
    if (savedPose) { applyRaw(figure, savedPose); figure.root.updateMatrixWorld(true); }
  });
  return pose;
}

// ── Relaxed hanging & seated lap hand shapes ─────────────────────────────────

let _hangArticShape = null;

export function hangingHandShape(figure) {
  if (!figure.hands?.[0]?.articulated) return HAND_PRESETS.relaxed;
  return _hangArticShape || (_hangArticShape = createHandPose({
    thumb: [10, 12, 14, 18], index: [14, 25, 8, 0], middle: [17, 26, 10, 0], ring: [20, 26, 12, 0], little: [24, 26, 12, 0], arch: 6, contact: [0, -0.02, 0.062],
  }));
}
export const lapHandShape = () => HAND_PRESETS.rest_flat;

// ── Exact seated lap placement (0–6 mm palm AND fingers on every one-piece figure) ──

const _lapHit = { y: 0, nx: 0, ny: 1, nz: 0 };

function measureHandLapMetrics(figure, out, hand, res) {
  const rig = figure.hands[hand], solids = out.lapSolids;
  let minAll = Infinity, minPalm = Infinity, minIdx = Infinity, minMid = Infinity, minOut = Infinity, minThm = Infinity;
  const probeMesh = (mesh, classify) => {
    const pos = mesh?.geometry?.attributes?.position;
    if (!pos) return;
    const mat = mesh.matrixWorld, step = pos.count > 450 ? 2 : 1;
    for (let i = 0; i < pos.count; i += step) {
      const lx = pos.getX(i), ly = pos.getY(i), lz = pos.getZ(i);
      _v0.set(lx, ly, lz).applyMatrix4(mat);
      let dIn = 0;
      for (let si = 0; si < solids.length; si++) if (!solids[si].open) { const d = depthAtXYZ(solids[si], _v0.x, _v0.y, _v0.z); if (d > dIn) dIn = d; }
      let signed;
      if (dIn > 0) signed = -dIn;
      else { let d2 = Infinity; for (let si = 0; si < solids.length; si++) d2 = nearestDistSqBVH(solids[si], _v0.x, _v0.y, _v0.z, d2); signed = d2 < Infinity ? Math.sqrt(d2) : 1; }
      if (signed < minAll) minAll = signed;
      const cls = classify(lx, ly, lz);
      if (cls === 0) { if (signed < minPalm) minPalm = signed; }
      else if (cls === 1) { if (signed < minIdx) minIdx = signed; }
      else if (cls === 2) { if (signed < minMid) minMid = signed; }
      else if (cls === 3) { if (signed < minOut) minOut = signed; }
      else if (cls === 4) { if (signed < minThm) minThm = signed; }
    }
  };
  if (rig.articulated) {
    // On articulated hands `rig.mitt` is the seamless skin mesh (`*.R.skin` / `*.L.skin`).
    // `mirror = -rig.side`: thumb > +0.024, index [+0.010..+0.036], middle [-0.012..+0.010], ring/little < -0.012.
    const mirror = -rig.side;
    probeMesh(rig.mitt, (lx, _ly, lz) => {
      const mx = lx * mirror;
      if (lz < 0.078) return mx > 0.026 ? 4 : 0; // 4 = thumb, 0 = palm
      if (mx > 0.010) return 1; // index
      if (mx > -0.010) return 2; // middle
      return 3; // ring / little
    });
  } else {
    const thigh = figure.legs[hand]?.a, fill = 0.94 + 0.06 * figure.build;
    if (thigh) _m0.copy(thigh.matrixWorld).invert().multiply(rig.mitt.matrixWorld);
    probeMesh(rig.mitt, () => 0);
    if (thigh && rig.mitt?.geometry?.attributes?.position) {
      const pos = rig.mitt.geometry.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        _v0.fromBufferAttribute(pos, i).applyMatrix4(_m0);
        const g = Math.hypot(_v0.x, _v0.z) - 0.088 * fill * (1.04 - 0.08 * (_v0.y + 0.14) / 0.28);
        if (g < minAll) minAll = g;
        if (g < minPalm) minPalm = g;
      }
    }
    if (rig.thumb) rig.thumb.traverse((o) => { if (o.isMesh) probeMesh(o, () => 4); });
    // Include mitt wrist cuff sphere (`arm.end` child mesh) in `minAll` so cuff never dips into the lap.
    const cuff = figure.arms[hand].end.children.find((c) => c.isMesh && c.visible);
    if (cuff) probeMesh(cuff, () => 5);
  }
  res.all = minAll; res.palm = minPalm; res.idx = minIdx; res.mid = minMid; res.outD = minOut; res.thm = minThm;
  return res;
}

function thighFrame(figure, pose, hand, orig, dir, lat, norm) {
  const lj = legJoints(figure, pose, hand, _legBuf), side = hand ? 1 : -1;
  orig.set(lj.hip[0], lj.hip[1], lj.hip[2]);
  dir.set(lj.knee[0] - lj.hip[0], lj.knee[1] - lj.hip[1], lj.knee[2] - lj.hip[2]);
  const len = dir.length();
  if (len > 1e-5) dir.divideScalar(len); else dir.set(0, 0, 1);
  lat.set(side * dir.z, 0, -side * dir.x);
  if (lat.lengthSq() > 1e-6) lat.normalize(); else lat.set(side, 0, 0);
  norm.crossVectors(side > 0 ? dir : lat, side > 0 ? lat : dir).normalize();
  return len;
}

function solveOneLapHand(figure, out, pose, hand, along, latExtra = 0) {
  const s = figure.dims.scale, side = hand ? 1 : -1, h = pose.hands[hand];
  const hip = _v1, dir = _v3, outDir = _v4, thighLen = thighFrame(figure, pose, hand, hip, dir, outDir, _v2);
  // On steep high seats (e.g. bar stools where thighs slope steeply down), stay on the upper lap above the seat rim.
  const seatY = pose.hips.dy - figure.dims.seatDrop;
  if (dir.y < -0.35 && thighLen > 1e-5) {
    const maxAlong = (seatY + 0.055 * s - (hip.y + 0.075 * s)) / (dir.y * thighLen);
    if (maxAlong < along) along = clamp(maxAlong, 0.28, along);
  }
  const px = hip.x + dir.x * (along * thighLen) + outDir.x * ((0.012 + latExtra) * s);
  const py = hip.y + dir.y * (along * thighLen);
  const pz = hip.z + dir.z * (along * thighLen) + outDir.z * ((0.012 + latExtra) * s);
  const yTop = py + 0.35 * s;
  const parentMat = figure.root.parent ? figure.root.parent.matrixWorld : null;
  if (parentMat) _invParent.copy(parentMat).invert();
  const rayStageY = (sx, sy, sz, fallback) => {
    let wx = sx, wy = sy, wz = sz;
    if (parentMat) { _v0.set(sx, sy, sz).applyMatrix4(parentMat); wx = _v0.x; wy = _v0.y; wz = _v0.z; }
    if (!out.rayDownLap(wx, wy, wz, _lapHit)) return fallback;
    if (!parentMat) return _lapHit.y;
    return _v0.set(wx, _lapHit.y, wz).applyMatrix4(_invParent).y;
  };

  const hitC = rayStageY(px, yTop, pz, py + 0.095 * s);
  const dF = 0.055 * s, dO = 0.028 * s;
  const hitFwd = rayStageY(px + dir.x * dF, yTop, pz + dir.z * dF, hitC);
  const hitBck = rayStageY(px - dir.x * (0.025 * s), yTop, pz - dir.z * (0.025 * s), hitC);
  const hitOut = rayStageY(px + outDir.x * dO, yTop, pz + outDir.z * dO, hitC);
  const hitIn = rayStageY(px - outDir.x * dO, yTop, pz - outDir.z * dO, hitC);

  const tFwd = _v5.set(dir.x * (dF + 0.025 * s), hitFwd - hitBck, dir.z * (dF + 0.025 * s)).normalize();
  const tOut = new T.Vector3(outDir.x * (2 * dO), hitOut - hitIn, outDir.z * (2 * dO)).normalize();
  const lapN = new T.Vector3().crossVectors(side > 0 ? tFwd : tOut, side > 0 ? tOut : tFwd).normalize();
  if (lapN.y < 0) lapN.negate();
  if (lapN.y < 0.85) { lapN.y = 0.85; lapN.normalize(); }

  const fBase = tFwd.clone().addScaledVector(tOut, -0.26);
  fBase.addScaledVector(lapN, -fBase.dot(lapN)).normalize();

  const baseShape = lapHandShape(figure);
  h.quat = null; h.hold = 0; h.shape = baseShape; h.roll = 0;
  h.pos = [px + lapN.x * (0.015 * s), hitC + lapN.y * (0.015 * s), pz + lapN.z * (0.015 * s)];
  applyRaw(figure, pose); figure.root.updateMatrixWorld(true);
  const fFore = _armW.subVectors(figure.arms[hand].end.position, figure.arms[hand].joint.position);
  fFore.addScaledVector(lapN, -fFore.dot(lapN));
  if (fFore.lengthSq() > 1e-6) {
    fFore.normalize();
    if (fFore.dot(tFwd) > 0.35) fBase.copy(fFore).lerp(tFwd, 0.15).normalize();
    fBase.addScaledVector(lapN, -fBase.dot(lapN)).normalize();
  }
  const metrics = { all: 0, palm: 0, idx: 0, mid: 0, outD: 0, thm: 0 };
  const setFrame = (pitchAdd, rollAdd, lift) => {
    const nCur = lapN.clone(), fCur = fBase.clone();
    const x0 = new T.Vector3().crossVectors(nCur, fCur).normalize();
    if (pitchAdd) { _q0.setFromAxisAngle(x0, pitchAdd); nCur.applyQuaternion(_q0); fCur.applyQuaternion(_q0); }
    if (rollAdd) { _q0.setFromAxisAngle(fCur, -side * rollAdd); nCur.applyQuaternion(_q0); }
    _q1.setFromRotationMatrix(_m0.makeBasis(new T.Vector3().crossVectors(nCur, fCur).normalize(), nCur, fCur));
    h.quat = null; h.hold = 0; h._lapQ = _q1.toArray();
    h.pos = [px + lapN.x * lift, hitC + lapN.y * lift, pz + lapN.z * lift];
    for (let p = 0; p < 2; p++) {
      applyRaw(figure, pose);
      _armS.subVectors(figure.arms[hand].end.position, figure.arms[hand].joint.position);
      if (_armS.lengthSq() > 1e-8) _armS.normalize(); else _armS.set(0, 0, 1);
      _q0.setFromUnitVectors(_fwdZ, _armS).invert().multiply(_q1);
      _eZXY.setFromQuaternion(_q0, 'ZXY');
      h.roll = clamp(side * _eZXY.z, -1.65, 1.65);
      h.shape = { ...baseShape, wristPitch: clamp(_eZXY.x, -1.05, 1.15), wristYaw: clamp(-side * _eZXY.y, -0.42, 0.42) };
    }
  };

  const isMitt = !figure.hands[hand]?.articulated;
  const targetGap = (isMitt ? 0.0007 : 0.0004) * Math.min(1.1, s);
  const settle = (pitchAdd, rollAdd) => {
    let lo = -0.015 * s, hi = 0.045 * s;
    for (let it = 0; it < 10; it++) {
      const mid = 0.5 * (lo + hi);
      setFrame(pitchAdd, rollAdd, mid);
      applyRaw(figure, pose); figure.root.updateMatrixWorld(true);
      measureHandLapMetrics(figure, out, hand, metrics);
      if (metrics.all < targetGap) lo = mid; else hi = mid;
    }
    setFrame(pitchAdd, rollAdd, hi);
    applyRaw(figure, pose); figure.root.updateMatrixWorld(true);
    measureHandLapMetrics(figure, out, hand, metrics);
  };

  // Mitt wrist cuff sits below the palm heel; pitch gently downward so the wrist clears the lap while palm and thumb touch.
  let pitchAdd = isMitt ? 0.24 : 0, rollAdd = 0;
  settle(pitchAdd, rollAdd);
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    if (isMitt) {
      if (Number.isFinite(metrics.palm) && metrics.palm > 0.0028) { pitchAdd = clamp(pitchAdd + 0.07, 0.16, 0.42); changed = true; }
      if (Number.isFinite(metrics.thm) && Number.isFinite(metrics.palm) && Math.abs(metrics.thm - metrics.palm) > 0.0012) { rollAdd = clamp(rollAdd - Math.atan2(metrics.thm - metrics.palm, 0.042 * s) * 0.85, -0.40, 0.26); changed = true; }
    } else {
      const fingFront = 0.5 * (metrics.idx + metrics.mid);
      if (Number.isFinite(fingFront) && Number.isFinite(metrics.palm) && Math.abs(fingFront - metrics.palm) > 0.0012) { pitchAdd = clamp(pitchAdd + Math.atan2(fingFront - metrics.palm, 0.068 * s) * 0.80, -0.36, 0.34); changed = true; }
      if (Number.isFinite(metrics.outD) && Number.isFinite(metrics.idx) && Math.abs(metrics.outD - metrics.idx) > 0.0012) { rollAdd = clamp(rollAdd + Math.atan2(metrics.outD - metrics.idx, 0.055 * s) * 0.75, -0.36, 0.36); changed = true; }
    }
    if (!changed) break;
    settle(pitchAdd, rollAdd);
  }
}

function solveCanonicalSeatedLap(figure, canonPose, along = 0.625) {
  const baseShape = lapHandShape(figure);
  const cache = getGlobalSolveCache();
  let cacheKeyParts = null;
  if (cache.isEnabled()) {
    const parentMat = figure.root.parent ? figure.root.parent.matrixWorld : null;
    _v0.set(canonPose.hips.dx || 0, canonPose.hips.dy, canonPose.hips.dz || 0);
    if (parentMat) _v0.applyMatrix4(parentMat);
    const figureSig = computeFigureSignature(figure, { seatRefHip: [_v0.x, _v0.y, _v0.z] });
    const garmentSig = computeGarmentSignature(figure);
    const inputHash = hashSolveInput({
      along,
      hips: canonPose.hips,
      spine: canonPose.spine,
      head: canonPose.head,
      chestLift: canonPose.chestLift || 0,
      shoulderBreath: canonPose.shoulderBreath || 0,
      spineDistribution: canonPose.spineDistribution || null,
      garmentLag: canonPose.garmentLag || null,
      feet: canonPose.feet,
      hands: canonPose.hands.map((h) => ({
        swivel: h.swivel ?? 0,
        roll: h.roll ?? 0,
        floor: h.floor ?? null,
        softZone: h.softZone ?? null,
        elbowCarry: h.elbowCarry ?? 0,
        elbowSpread: h.elbowSpread ?? 0,
      })),
    });
    cacheKeyParts = { solver: 'seatedLap', figureSig, garmentSig, inputHash };
    const hit = cache.get(cacheKeyParts);
    if (hit) {
      return hit.map((e) => ({
        pos: e.pos.slice(),
        uAlong: e.uAlong,
        latOff: e.latOff,
        normOff: e.normOff,
        qRel: e.qRel.slice(),
        swivel: e.swivel,
        roll: e.roll,
        wp: e.wp,
        wy: e.wy,
        baseShape,
      }));
    }
  }
  const out = bodyOutlineOf(figure), saved = figure.pose, work = clonePose(canonPose);
  restClothes(figure, () => {
    applyRaw(figure, work);
    out.update(null, { unpressed: true });
    for (let i = 0; i < 2; i++) solveOneLapHand(figure, out, work, i, along);
    const sw0 = [work.hands[0].swivel, work.hands[1].swivel];
    clearArms(figure, work, { hold: [true, true], outline: out, includeHand: false, gap: -0.015, rounds: 10, swivelWeight: 0.008, maxAbduction: 38 });
    // Re-settle hand wrist angles whenever elbow swivel shifted (or nudge slightly outward on wide overcoats).
    for (let i = 0; i < 2; i++) {
      applyRaw(figure, work);
      if (armDepth(figure, i, { outline: out, includeHand: false, from06: false, skipUpdate: true }) > 0.018 * figure.dims.scale) {
        solveOneLapHand(figure, out, work, i, along + 0.04, 0.016);
        clearArms(figure, work, { hands: [i], hold: [true, true], outline: out, includeHand: false, gap: -0.010, rounds: 10, swivelWeight: 0.008, maxAbduction: 40 });
        solveOneLapHand(figure, out, work, i, along + 0.04, 0.016);
      } else if (Math.abs(work.hands[i].swivel - sw0[i]) > 0.015) {
        solveOneLapHand(figure, out, work, i, along);
      }
    }
    if (saved) { applyRaw(figure, saved); figure.root.updateMatrixWorld(true); }
  });
  const result = work.hands.map((h, i) => {
    const len = thighFrame(figure, work, i, _v1, _v2, _v3, _v4);
    const dx = h.pos[0] - _v1.x, dy = h.pos[1] - _v1.y, dz = h.pos[2] - _v1.z;
    const uAlong = len > 1e-5 ? (dx * _v2.x + dy * _v2.y + dz * _v2.z) / len : along;
    _q0.setFromRotationMatrix(_m0.makeBasis(_v5.crossVectors(_v4, _v2).normalize(), _v4, _v2)).invert();
    if (h._lapQ) _q0.multiply(_q1.fromArray(h._lapQ));
    return {
      pos: h.pos.slice(), uAlong, latOff: dx * _v3.x + dy * _v3.y + dz * _v3.z, normOff: dx * _v4.x + dy * _v4.y + dz * _v4.z,
      qRel: _q0.toArray(), swivel: h.swivel, roll: h.roll, wp: h.shape.wristPitch || 0, wy: h.shape.wristYaw || 0, baseShape,
    };
  });
  if (cacheKeyParts) {
    cache.set(cacheKeyParts, result.map(({ baseShape: _b, ...rest }) => ({ ...rest, pos: rest.pos.slice(), qRel: rest.qRel.slice() })));
  }
  return result;
}

function writeRootLocalHand(dst, src, root) {
  const yaw = root.yaw || 0, cs = Math.cos(yaw), sn = Math.sin(yaw);
  dst.pos[0] = root.x + src.pos[0] * cs + src.pos[2] * sn;
  dst.pos[1] = (root.y || 0) + src.pos[1];
  dst.pos[2] = root.z - src.pos[0] * sn + src.pos[2] * cs;
  dst.quat = null; dst.hold = 0; dst.swivel = src.swivel; dst.roll = src.roll;
  dst.shape = { ...src.baseShape, wristPitch: src.wp, wristYaw: src.wy };
}

/**
 * Adjusts `figure.restPose()` hands for one-piece continuous figures (standing natural hang,
 * seated flush 0–6 mm on the clothed lap). Figures with `garments: 'panels'` stay untouched.
 */
export function adjustRestHands(figure, pose, { posture = 'standing', seatHeight = 0.45, footForward = null } = {}) {
  if (!figure.garments) return pose;
  const out = bodyOutlineOf(figure), s = figure.dims.scale, r = pose.root, sn = Math.sin(r.yaw || 0), cs = Math.cos(r.yaw || 0);

  if (posture !== 'seated') {
    let cached = out._standRest;
    if (!cached) {
      const hipY = figure.dims.hipRest, hangShape = hangingHandShape(figure), baseSwivel = figure.standingSwivel ?? -0.72;
      const cache = getGlobalSolveCache();
      let standKeyParts = null;
      if (cache.isEnabled()) {
        const figureSig = computeFigureSignature(figure);
        const garmentSig = computeGarmentSignature(figure);
        const inputHash = hashSolveInput({ hipY, baseSwivel, articulated: Boolean(figure.hands?.[0]?.articulated) });
        standKeyParts = { solver: 'standingRest', figureSig, garmentSig, inputHash };
        const hit = cache.get(standKeyParts);
        if (hit) cached = hit.map((e) => ({ ...e, shape: hangShape }));
      }
      if (!cached) {
        const local = clonePose(pose);
        local.root = { x: 0, y: 0, z: 0, yaw: 0 };
        local.hips = { dx: 0, dy: hipY, dz: 0, pitch: 0, yaw: 0, roll: 0 };
        for (let i = 0; i < 2; i++) { const side = i ? 1 : -1; local.feet[i].pos = [side * RIG.stance * s, 0, 0]; local.feet[i].yaw = side * 0.09; }
        const yHand = hipY - 0.252 * s, zHand = 0.064 * s, savedPose = figure.pose;
        const parentMat = figure.root.parent ? figure.root.parent.matrixWorld : null;

        restClothes(figure, () => {
          applyRaw(figure, local);
          out.update(null, { unpressed: true });
          // Scan outward-to-inward so thin 5 mm open/shell garments (aprons, skirts) are never skipped.
          let edgeX = 0.10 * s;
          for (let x = 0.34 * s; x >= 0.10 * s; x -= 0.003 * s) {
            let wx = -x, wy = yHand, wz = zHand;
            if (parentMat) { _v0.set(wx, wy, wz).applyMatrix4(parentMat); wx = _v0.x; wy = _v0.y; wz = _v0.z; }
            if (out.depthXYZ(wx, wy, wz, 0.004 * s) > 0) { edgeX = Math.max(0.10 * s, x - 0.004 * s); break; }
          }
          const hasApron = Boolean(figure.garments?.parts?.some((m) => /\.apron$/.test(m.name)));
          const maxDeg = figure.build > 1.04 || (!hasApron && edgeX > 0.195 * s) ? 11.5 : 8.0;
          const rawStart = Math.max(edgeX + 0.024 * s, 0.192 * figure.build * s);
          // An apron hangs free at its sides, 10 mm further out than the trunk under it.
          const xStart = hasApron ? Math.min(rawStart, 0.217 * s) : rawStart, depthBudget = Math.min(0.0272 * s, 0.0272);
          const hangRoll = hasApron ? -1.46 : -1.32;
          let bestX = xStart, bestSw = baseSwivel, bestCost = Infinity, keptBase = false;
          const evalCand = (xCand, swCand, step) => {
            local.hands[0].pos = [-xCand, yHand, zHand]; local.hands[0].roll = hangRoll; local.hands[0].swivel = swCand; local.hands[0].shape = hangShape;
            applyRaw(figure, local); figure.root.updateMatrixWorld(true);
            readArmPosture(figure, 0, _posture);
            const dPen = armDepth(figure, 0, { outline: out, includeHand: true, from06: false, skipUpdate: true });
            const shX = -figure.arms[0].start.position.x * s, elX = -figure.arms[0].joint.position.x * s, wrX = -figure.arms[0].end.position.x * s, idealElX = shX + 0.55 * (wrX - shX);
            const overDeg = Math.max(0, _posture.abduction - maxDeg), overDepth = Math.max(0, dPen - depthBudget), overBeh = Math.max(0, _posture.behind - (ARM_POSTURE_LIMITS.behind - 0.03));
            const elbowBad = Math.max(0, elX - wrX - 0.015 * s) + Math.max(0, shX - elX - 0.015 * s);
            const cost = overDepth * 900 + overDeg * 14 + overBeh * 60 + step * 0.40 + Math.abs(elX - idealElX) * 4 + elbowBad * 85 + Math.abs(swCand - baseSwivel) * 18;
            if (cost < bestCost) { bestCost = cost; bestX = xCand; bestSw = swCand; }
            return overDepth <= 1e-5 && overDeg <= 1e-5 && overBeh <= 1e-5 && elbowBad <= 1e-5;
          };

          // Keep the figure's natural standingSwivel whenever a small outward step hangs cleanly without elbow protrusion.
          for (let step = 0; step <= 14; step++) {
            if (evalCand(xStart + step * 0.002 * s, baseSwivel, step)) { keptBase = true; break; }
          }
          if (!keptBase) {
            for (let step = 0; step <= 14; step++) {
              let cleanHere = false;
              for (let k = -10; k <= 6; k++) if (k !== 0 && evalCand(xStart + step * 0.002 * s, baseSwivel + k * 0.05, step)) cleanHere = true;
              if (cleanHere && step >= 1) break;
            }
          }
          cached = [-1, 1].map((side) => ({ lx: side * bestX, ly: yHand, lz: zHand, swivel: bestSw, roll: hangRoll, shape: hangShape }));
          if (savedPose) { applyRaw(figure, savedPose); figure.root.updateMatrixWorld(true); }
        });
        if (standKeyParts) cache.set(standKeyParts, cached.map(({ shape: _s, ...rest }) => rest));
      }
      out._standRest = cached;
    }
    for (let i = 0; i < 2; i++) {
      const c = cached[i], h = pose.hands[i];
      h.pos[0] = r.x + c.lx * cs + c.lz * sn; h.pos[1] = (r.y || 0) + c.ly; h.pos[2] = r.z - c.lx * sn + c.lz * cs;
      h.swivel = c.swivel; h.roll = c.roll; h.shape = c.shape;
    }
    return pose;
  }

  const key = `${seatHeight.toFixed(4)}|${footForward == null ? 'd' : footForward.toFixed(4)}`;
  if (!out._seatRest) out._seatRest = new Map();
  let cached = out._seatRest.get(key);
  if (!cached) {
    const local = clonePose(pose), hipY = seatHeight + figure.dims.seatDrop, ff = footForward ?? 0.36 * s;
    local.root = { x: 0, y: 0, z: 0, yaw: 0 }; local.hips = { dx: 0, dy: hipY, dz: 0, pitch: 0, yaw: 0, roll: 0 };
    for (let i = 0; i < 2; i++) { const side = i ? 1 : -1; local.feet[i].pos = [side * 0.112 * s, 0, ff]; local.feet[i].yaw = side * 0.06; }
    cached = solveCanonicalSeatedLap(figure, local, 0.625);
    if (out._seatRest.size > 16) out._seatRest.clear();
    out._seatRest.set(key, cached);
  }
  for (let i = 0; i < 2; i++) writeRootLocalHand(pose.hands[i], cached[i], r);
  return pose;
}

export function applySeatedLapHands(figure, base, pose, free, shift, personaSide) {
  if (!figure.garments || (!free[0] && !free[1])) return false;
  const out = bodyOutlineOf(figure), r = base.root, yaw = r.yaw || 0, cs = Math.cos(yaw), sn = Math.sin(yaw);
  const toLocal = (p) => { const dx = p[0] - r.x, dz = p[2] - r.z; return [dx * cs - dz * sn, p[1] - (r.y || 0), dx * sn + dz * cs]; };
  const key = [base.hips.dy.toFixed(4), (base.hips.dx || 0).toFixed(4), (base.hips.dz || 0).toFixed(4), toLocal(base.feet[0].pos).map((v) => v.toFixed(4)).join(','), toLocal(base.feet[1].pos).map((v) => v.toFixed(4)).join(',')].join('|');
  if (!out._seatIdle) out._seatIdle = new Map();
  let cached = out._seatIdle.get(key);
  if (!cached) {
    const canon = clonePose(base);
    canon.root = { x: 0, y: 0, z: 0, yaw: 0 };
    for (let i = 0; i < 2; i++) {
      canon.feet[i].pos = toLocal(base.feet[i].pos); canon.feet[i].yaw = (base.feet[i].yaw || 0) - yaw;
      if (base.feet[i].anklePos) canon.feet[i].anklePos = toLocal(base.feet[i].anklePos);
      canon.hands[i].pos = toLocal(base.hands[i].pos); canon.hands[i].quat = null; canon.hands[i].grip = null; canon.hands[i].hold = 0;
    }
    cached = solveCanonicalSeatedLap(figure, canon, 0.625);
    if (out._seatIdle.size > 16) out._seatIdle.clear();
    out._seatIdle.set(key, cached);
  }
  const s = figure.dims.scale;
  for (let i = 0; i < 2; i++) {
    if (!free[i]) continue;
    const m = cached[i], len = thighFrame(figure, pose, i, _v1, _v2, _v3, _v4);
    const du = 0.016 * shift + 0.014 * (i ? 1 : -1) * personaSide, u = m.uAlong + du;
    const nOff = m.normOff - 0.024 * du * s, h = pose.hands[i];
    h.pos[0] = _v1.x + _v2.x * (u * len) + _v3.x * m.latOff + _v4.x * nOff;
    h.pos[1] = _v1.y + _v2.y * (u * len) + _v3.y * m.latOff + _v4.y * nOff;
    h.pos[2] = _v1.z + _v2.z * (u * len) + _v3.z * m.latOff + _v4.z * nOff;
    _q0.setFromRotationMatrix(_m0.makeBasis(_v5.crossVectors(_v4, _v2).normalize(), _v4, _v2)).multiply(_q1.fromArray(m.qRel));
    h.quat = _q0.toArray(); h.hold = 1; h.swivel = m.swivel; h.roll = 0; h.shape = m.baseShape;
  }
  return true;
}

// ── Smooth coat-skimming walk & turn-walk-turn hand clearance (one-piece only) ──

const c2Ramp = (x, e) => (x <= 0 ? 0 : x >= e ? x - 0.5 * e : e * (x / e) ** 3 * (1 - 0.5 * (x / e)));
const ENVELOPE_W = [0.60, 0.82, 0.95, 1.0, 0.95, 0.82, 0.60];

function measureWalkPushAtCurrentOutline(figure, out, pose, outPush, { gap = -0.016, ramp = 0.010 } = {}) {
  const s = figure.dims.scale, yaw = pose.root?.yaw || 0, cs = Math.cos(yaw), sn = Math.sin(yaw);
  const hasApron = Boolean(figure.garments?.parts?.some((m) => /\.apron$/.test(m.name)));
  const useGap = hasApron ? (gap > -0.010 ? 0.024 : -0.008) : gap;
  const effGap = useGap < 0 ? -Math.min(-useGap * s, -useGap) : useGap * s;
  for (let i = 0; i < 2; i++) {
    const h = pose.hands[i];
    if (!h || h.hold || h.grip || h.quat) { outPush[i] = 0; continue; }
    const side = i ? 1 : -1, ox = side * cs, oz = -side * sn;
    const x0 = h.pos[0], z0 = h.pos[2], sw0 = h.swivel || 0;
    let totalPush = 0;
    for (let pass = 0; pass < 3; pass++) {
      if (pass > 0) {
        h.pos[0] = x0 + ox * totalPush; h.pos[2] = z0 + oz * totalPush; h.swivel = sw0 + (0.22 * totalPush) / s;
        applyRaw(figure, pose); figure.root.updateMatrixWorld(true);
      }
      const maxD = armDepth(figure, i, { outline: out, includeHand: true, from06: false, signed: true, skipUpdate: true });
      const push = c2Ramp(maxD + effGap, ramp * s);
      if (push <= 1e-6) break;
      totalPush += Math.min(push, 0.09 * s);
    }
    h.pos[0] = x0; h.pos[2] = z0; h.swivel = sw0;
    if (totalPush > 0) { applyRaw(figure, pose); figure.root.updateMatrixWorld(true); }
    outPush[i] = totalPush;
  }
  return outPush;
}

export function applyHandClearPush(figure, pose, pushR, pushL) {
  const s = figure.dims.scale, yaw = pose.root?.yaw || 0, cs = Math.cos(yaw), sn = Math.sin(yaw);
  for (let i = 0; i < 2; i++) {
    const push = i ? pushL : pushR, h = pose.hands[i];
    if (!(push > 1e-7) || !h || h.hold || h.grip || h.quat) continue;
    const side = i ? 1 : -1;
    h.pos[0] += side * cs * push; h.pos[2] -= side * sn * push; h.swivel = (h.swivel || 0) + (0.22 * push) / s;
  }
  return pose;
}

export function planSmoothHandClearance(figure, evalRaw, tStart, tEnd, { step = 2, gap = -0.016, ramp = 0.010 } = {}) {
  if (!figure.garments) return { apply: (pose) => pose };
  const out = bodyOutlineOf(figure), span = Math.max(0, tEnd - tStart), n = Math.max(2, Math.ceil(span / step) + 1), dt = span > 1e-9 ? span / (n - 1) : 1;
  const ch = [new Float64Array(n), new Float64Array(n)], tmp = new Float64Array(n), buf = [0, 0], saved = figure.pose;

  restClothes(figure, () => {
    for (let k = 0; k < n; k++) {
      const p = evalRaw(tStart + k * dt);
      applyRaw(figure, p); out.update(null, { unpressed: true, cacheArm: false });
      measureWalkPushAtCurrentOutline(figure, out, p, buf, { gap, ramp });
      ch[0][k] = buf[0]; ch[1][k] = buf[1];
    }
    if (saved) { applyRaw(figure, saved); figure.root.updateMatrixWorld(true); }
  });

  for (let i = 0; i < 2; i++) {
    const arr = ch[i];
    if (!arr.some((v) => v > 1e-6)) continue;
    for (let k = 0; k < n; k++) {
      let mx = arr[k];
      for (let d = -3; d <= 3; d++) mx = Math.max(mx, arr[clamp(k + d, 0, n - 1)] * ENVELOPE_W[d + 3]);
      tmp[k] = mx;
    }
    arr.set(tmp);
    for (let pass = 0; pass < 6; pass++) {
      tmp[0] = arr[0]; tmp[n - 1] = arr[n - 1];
      for (let k = 1; k < n - 1; k++) tmp[k] = 0.25 * arr[k - 1] + 0.5 * arr[k] + 0.25 * arr[k + 1];
      arr.set(tmp);
    }
  }

  const evalArr = (arr, t) => {
    if (span <= 1e-9) return arr[0];
    const u = clamp((t - tStart) / dt, 0, n - 1), i1 = Math.min(n - 2, Math.floor(u)), f = u - i1, f2 = f * f, f3 = f2 * f;
    const p0 = arr[Math.max(0, i1 - 1)], p1 = arr[i1], p2 = arr[Math.min(n - 1, i1 + 1)], p3 = arr[Math.min(n - 1, i1 + 2)];
    return Math.max(0, 0.5 * (2 * p1 + (-p0 + p2) * f + (2 * p0 - 5 * p1 + 4 * p2 - p3) * f2 + (-p0 + 3 * p1 - 3 * p2 + p3) * f3));
  };
  return { apply: (pose, t, scale = 1) => applyHandClearPush(figure, pose, evalArr(ch[0], t) * scale, evalArr(ch[1], t) * scale) };
}

export function cachedTurnWalkClearance(figure, config, evalRaw, pose, t, tEnd) {
  if (!figure.garments) return pose;
  const out = bodyOutlineOf(figure);
  const key = JSON.stringify([config.startPos, config.endPos, config.startYaw, config.endYaw, config.walkSpeed ?? 1.25, config.floorY ?? 0]);
  if (!out._twtPlans) out._twtPlans = new Map();
  let plan = out._twtPlans.get(key);
  if (!plan) {
    plan = planSmoothHandClearance(figure, evalRaw, 0, tEnd, { step: 2 / 60, gap: -0.002 });
    if (out._twtPlans.size > 16) out._twtPlans.clear();
    out._twtPlans.set(key, plan);
  }
  return plan.apply(pose, t);
}
