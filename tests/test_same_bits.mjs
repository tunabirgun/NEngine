#!/usr/bin/env node
/**
 * NEngine Same-Bits Verification Suite (`updateVertexNormals`, `createWordDigest`)
 *
 * Verifies with `Object.is` on every Float32 normal and through `proveAudit()` planted faults:
 *   1. `updateVertexNormals()` matches `THREE.BufferGeometry.prototype.computeVertexNormals()`
 *      bit-for-bit across every cloth part of dressed figures over 60 poses, plus non-indexed,
 *      Float64Array, and InterleavedBufferAttribute fallback geometries.
 *   2. `clothing.js` `drape()` computes cloth normals via `updateVertexNormals()` without
 *      invoking Three's per-corner `computeVertexNormals()` on indexed Float32 cloth.
 *   3. `createWordDigest()` flips on every single bit of 1000 numbers (64,000 bit flips) across
 *      both independent 32-bit lanes, folds -0 onto +0, and detects swapped numbers.
 *   4. `computeShadowStateHash()` uses `createWordDigest()` by default, accepts custom digests,
 *      detects scene/light changes, and stays stable under brightness-only light changes.
 */

import assert from 'node:assert/strict';
import * as T from 'three';
import { createAtelier, createTheme, createLightingRig, composeLighting, createDigest, lcg } from '../src/core/index.js';
import { createWordDigest, computeShadowStateHash } from '../src/core/render_pipeline.js';
import { updateVertexNormals } from '../src/core/vertex_normals.js';
import * as C from '../src/characters/index.js';
import { proveAudit, withChecked } from '../src/validation/proof.js';
import { createScene as createTalkingScene } from '../showcase/talking_scene.js';

let checks = 0;
const ok = (cond, msg) => {
  checks++;
  assert.ok(cond, msg);
};

// ---------------------------------------------------------------------------
// 1. Vertex normals audit (Object.is on every Float32 number + fallback layouts)
// ---------------------------------------------------------------------------

function makeFallbackGeometries() {
  const nonIndexed = new T.BoxGeometry(0.4, 0.7, 0.3, 2, 2, 2).toNonIndexed();
  nonIndexed.deleteAttribute('normal');

  // True non-Float32 Float64 positions so skipping the Float32Array check is caught.
  const f64Src = new T.SphereGeometry(0.35, 10, 8);
  const f64Raw = Float64Array.from(f64Src.attributes.position.array);
  for (let i = 0; i < f64Raw.length; i++) f64Raw[i] += (i % 7) * 1e-11;
  const f64Geo = new T.BufferGeometry();
  f64Geo.setAttribute('position', new T.BufferAttribute(f64Raw, 3));
  f64Geo.setIndex(f64Src.getIndex().clone());

  const src = new T.CylinderGeometry(0.15, 0.22, 0.6, 12, 3);
  const count = src.attributes.position.count;
  const interleaved = new Float32Array(count * 5);
  const p = src.attributes.position.array;
  for (let i = 0; i < count; i++) {
    interleaved[i * 5 + 0] = p[i * 3 + 0];
    interleaved[i * 5 + 1] = p[i * 3 + 1];
    interleaved[i * 5 + 2] = p[i * 3 + 2];
    interleaved[i * 5 + 3] = i * 0.01;
    interleaved[i * 5 + 4] = i * 0.02;
  }
  const ib = new T.InterleavedBuffer(interleaved, 5);
  const interleavedGeo = new T.BufferGeometry();
  interleavedGeo.setAttribute('position', new T.InterleavedBufferAttribute(ib, 3, 0));
  interleavedGeo.setIndex(src.getIndex().clone());

  // Malformed index attributes that must delegate to Three.js (itemSize !== 1, normalized, count % 3 !== 0)
  const idxItem2 = new T.BufferGeometry();
  idxItem2.setAttribute('position', new T.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]), 3));
  idxItem2.setIndex(new T.BufferAttribute(new Uint16Array([0, 99, 1, 99, 2, 99]), 2));

  const idxNorm = new T.BufferGeometry();
  idxNorm.setAttribute('position', new T.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3));
  idxNorm.setIndex(new T.BufferAttribute(new Uint16Array([0, 1, 2]), 1, true));

  const idxNotMult3 = new T.BufferGeometry();
  idxNotMult3.setAttribute('position', new T.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]), 3));
  idxNotMult3.setIndex(new T.BufferAttribute(new Uint16Array([0, 1, 2, 1, 3, 2, 0]), 1));

  return [
    { name: 'non-indexed', geo: nonIndexed },
    { name: 'float64-position', geo: f64Geo },
    { name: 'interleaved-position', geo: interleavedGeo },
    { name: 'index-itemSize-2', geo: idxItem2 },
    { name: 'index-normalized', geo: idxNorm },
    { name: 'index-not-mult-3', geo: idxNotMult3 },
  ];
}

function makeDegenerateIndexedGeometry() {
  // Valid indexed Float32Array mesh with a zero-area triangle and an unreferenced vertex
  // so dropping `|| 1` in the normalizer produces NaN and fails Object.is immediately.
  const geo = new T.BufferGeometry();
  geo.setAttribute(
    'position',
    new T.BufferAttribute(
      new Float32Array([
        0, 0, 0,
        1, 0, 0,
        0, 1, 0,
        0.5, 0.5, 0.5, // unreferenced vertex -> zero normal
        2, 0, 0,       // collinear with (0,0,0) and (1,0,0) -> zero-area triangle
      ]),
      3,
    ),
  );
  geo.setIndex(new T.BufferAttribute(new Uint16Array([0, 1, 2, 0, 1, 4]), 1));
  return geo;
}

function compareNormals(geo, updater) {
  geo.computeVertexNormals();
  const ref = Float32Array.from(geo.attributes.normal.array);
  const refVersion = geo.attributes.normal.version;

  // Fill with non-zero sentinel values so skipping the geometry cannot pass by accident.
  const nAttr = geo.attributes.normal;
  for (let i = 0; i < nAttr.array.length; i++) nAttr.array[i] = 13.5;

  updater(geo);

  const gotAttr = geo.attributes.normal;
  const got = gotAttr.array;
  let diffs = 0;
  let firstDiff = null;
  for (let i = 0; i < ref.length; i++) {
    if (!Object.is(ref[i], got[i])) {
      diffs++;
      if (!firstDiff) firstDiff = { index: i, expected: ref[i], actual: got[i] };
    }
  }
  const versionUpdated = gotAttr.version > refVersion;
  return { compared: ref.length, diffs, firstDiff, versionUpdated };
}

function buildDressedClothParts() {
  const K = createAtelier(createTheme('night_study'));
  const stage = new T.Group();
  const figure = C.createFigure(K, stage, {
    name: 'ClothSubject',
    height: 1.76,
    build: 1.04,
    coat: 'overcoat',
    apron: true,
    upperBody: 'articulated',
    hands: 'articulated',
    armPosture: 'relaxed',
    garments: 'continuous',
  });
  return { stage, figure };
}

function poseVariant(figure, idx) {
  const s = figure.scale;
  const t = idx / 59;
  const phase = idx * 0.43;
  if (idx % 6 === 0) {
    const p = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: (0.42 + 0.04 * Math.sin(phase)) * s });
    p.spine.pitch += 0.12 * Math.sin(phase);
    p.hands[0].pos[1] += 0.14 * Math.abs(Math.sin(phase)) * s;
    p.hands[1].pos[2] += 0.12 * Math.cos(phase) * s;
    return p;
  }
  const p = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  const stride = Math.sin(phase);
  p.hips.dy -= (0.02 + 0.04 * Math.abs(stride)) * s;
  p.hips.pitch = 0.25 * Math.max(0, Math.cos(phase));
  p.spine.pitch = 0.35 * Math.max(0, Math.sin(phase * 0.7));
  p.spine.yaw = 0.22 * Math.cos(phase * 0.5);
  p.feet[0].pos[2] += 0.28 * stride * s;
  p.feet[1].pos[2] -= 0.26 * stride * s;
  p.feet[1].pos[1] += 0.12 * Math.max(0, -stride) * s;
  p.hands[0].pos = [(-0.24 - 0.10 * t) * s, (0.78 + 0.45 * Math.abs(Math.sin(phase))) * s, (0.12 + 0.25 * Math.cos(phase)) * s];
  p.hands[1].pos = [(0.22 + 0.12 * Math.cos(phase)) * s, (0.85 + 0.35 * Math.abs(Math.cos(phase))) * s, (0.14 + 0.22 * Math.sin(phase)) * s];
  p.garmentLag = { trailPitch: 0.18 * stride, lateralWhip: 0.10 * Math.cos(phase) };
  return p;
}

const talking = createTalkingScene({ width: 1080, height: 1440 });
const talkingClothMeshes = [];
talking.director.scene.traverse((o) => {
  if (o.isMesh && o.userData?.nxGarment) talkingClothMeshes.push(o);
});
ok(talkingClothMeshes.length >= 12, `talking scene has dressed cloth parts (found ${talkingClothMeshes.length})`);

const { figure: soloFigure } = buildDressedClothParts();
const soloParts = soloFigure.garments.parts;
ok(soloParts.length >= 8, `overcoat+apron figure has garment, sleeves, trousers, lapels & apron parts (found ${soloParts.length})`);

// Pre-capture 60 poses of cloth geometries from talking_scene (3 dressed figures) + solo figure
// so planted fault checks replay fast without repeating cloth simulation 4 times.
const clothSnapshots = [];
for (let f = 0; f < 60; f++) {
  talking.director.evaluate(f * 12);
  for (const mesh of talkingClothMeshes) {
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.BufferAttribute(Float32Array.from(mesh.geometry.attributes.position.array), 3));
    g.setIndex(mesh.geometry.index.clone());
    clothSnapshots.push({ name: `${mesh.name}@f${f * 12}`, geo: g });
  }
  if (f < 15) {
    soloFigure.applyPose(poseVariant(soloFigure, f * 4));
    for (const mesh of soloParts) {
      const g = new T.BufferGeometry();
      g.setAttribute('position', new T.BufferAttribute(Float32Array.from(mesh.geometry.attributes.position.array), 3));
      g.setIndex(mesh.geometry.index.clone());
      clothSnapshots.push({ name: `${mesh.name}@p${f}`, geo: g });
    }
  }
}

function auditVertexNormals(updater) {
  const violations = [];
  let clothNumbers = 0;
  let fallbackNumbers = 0;
  let clothParts = 0;

  for (const snap of clothSnapshots) {
    const r = compareNormals(snap.geo, updater);
    clothParts++;
    clothNumbers += r.compared;
    if (r.diffs > 0) {
      violations.push({
        code: 'NORMAL_BIT_MISMATCH',
        id: snap.name,
        diffs: r.diffs,
        firstDiff: r.firstDiff,
        message: `${snap.name}: ${r.diffs}/${r.compared} normal components differed under Object.is`,
      });
      if (violations.length >= 8) break;
    } else if (!r.versionUpdated) {
      violations.push({
        code: 'NORMAL_VERSION_STALE',
        id: snap.name,
        message: `${snap.name}: normal attribute version was not incremented`,
      });
    }
  }

  // Zero-area triangle + unreferenced vertex (exercises fast-path `|| 1` guard)
  {
    const r = compareNormals(makeDegenerateIndexedGeometry(), updater);
    clothParts++;
    clothNumbers += r.compared;
    if (r.diffs > 0) {
      violations.push({
        code: 'NORMAL_BIT_MISMATCH',
        id: 'degenerate-indexed',
        diffs: r.diffs,
        firstDiff: r.firstDiff,
        message: `degenerate-indexed: ${r.diffs}/${r.compared} normal components differed under Object.is`,
      });
    }
  }

  for (const fb of makeFallbackGeometries()) {
    const r = compareNormals(fb.geo, updater);
    fallbackNumbers += r.compared;
    if (r.diffs > 0) {
      violations.push({
        code: 'FALLBACK_NORMAL_MISMATCH',
        id: fb.name,
        diffs: r.diffs,
        firstDiff: r.firstDiff,
        message: `${fb.name}: ${r.diffs}/${r.compared} fallback normal components differed`,
      });
    }
  }

  return withChecked(
    { ok: violations.length === 0, violations },
    { clothParts, clothNumbers, fallbackNumbers },
    { name: 'auditVertexNormals' },
  );
}

// Planted fault 1: two corners swapped in cross product
function faultySwappedCorners(geometry) {
  const posAttr = geometry?.getAttribute?.('position');
  if (!posAttr) return geometry;
  const index = geometry.index;
  if (!index || !(posAttr.array instanceof Float32Array) || posAttr.isInterleavedBufferAttribute) {
    geometry.computeVertexNormals();
    return geometry;
  }
  let normalAttr = geometry.getAttribute('normal');
  if (!normalAttr || normalAttr.count !== posAttr.count) {
    normalAttr = new T.BufferAttribute(new Float32Array(posAttr.count * 3), 3);
    geometry.setAttribute('normal', normalAttr);
  }
  const p = posAttr.array;
  const n = normalAttr.array;
  const idx = index.array;
  n.fill(0, 0, posAttr.count * 3);
  for (let k = 0; k < index.count; k += 3) {
    const iA = idx[k] * 3;
    const iB = idx[k + 2] * 3; // swapped B and C
    const iC = idx[k + 1] * 3;
    const bx = p[iB], by = p[iB + 1], bz = p[iB + 2];
    const cbx = p[iC] - bx, cby = p[iC + 1] - by, cbz = p[iC + 2] - bz;
    const abx = p[iA] - bx, aby = p[iA + 1] - by, abz = p[iA + 2] - bz;
    const nx = cby * abz - cbz * aby;
    const ny = cbz * abx - cbx * abz;
    const nz = cbx * aby - cby * abx;
    n[iA] += nx; n[iA + 1] += ny; n[iA + 2] += nz;
    n[iB] += nx; n[iB + 1] += ny; n[iB + 2] += nz;
    n[iC] += nx; n[iC + 1] += ny; n[iC + 2] += nz;
  }
  for (let i = 0; i < posAttr.count * 3; i += 3) {
    const x = n[i], y = n[i + 1], z = n[i + 2];
    const inv = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
    n[i] = x * inv; n[i + 1] = y * inv; n[i + 2] = z * inv;
  }
  normalAttr.needsUpdate = true;
  return geometry;
}

// Planted fault 2: accumulation kept in double precision (Float64Array) instead of immediate Float32Array stores
function faultyDoublePrecisionAdd(geometry) {
  const posAttr = geometry?.getAttribute?.('position');
  if (!posAttr) return geometry;
  const index = geometry.index;
  if (!index || !(posAttr.array instanceof Float32Array) || posAttr.isInterleavedBufferAttribute) {
    geometry.computeVertexNormals();
    return geometry;
  }
  let normalAttr = geometry.getAttribute('normal');
  if (!normalAttr || normalAttr.count !== posAttr.count) {
    normalAttr = new T.BufferAttribute(new Float32Array(posAttr.count * 3), 3);
    geometry.setAttribute('normal', normalAttr);
  }
  const p = posAttr.array;
  const n = normalAttr.array;
  const acc = new Float64Array(posAttr.count * 3);
  const idx = index.array;
  for (let k = 0; k < index.count; k += 3) {
    const iA = idx[k] * 3;
    const iB = idx[k + 1] * 3;
    const iC = idx[k + 2] * 3;
    const bx = p[iB], by = p[iB + 1], bz = p[iB + 2];
    const cbx = p[iC] - bx, cby = p[iC + 1] - by, cbz = p[iC + 2] - bz;
    const abx = p[iA] - bx, aby = p[iA + 1] - by, abz = p[iA + 2] - bz;
    const nx = cby * abz - cbz * aby;
    const ny = cbz * abx - cbx * abz;
    const nz = cbx * aby - cby * abx;
    acc[iA] += nx; acc[iA + 1] += ny; acc[iA + 2] += nz;
    acc[iB] += nx; acc[iB + 1] += ny; acc[iB + 2] += nz;
    acc[iC] += nx; acc[iC + 1] += ny; acc[iC + 2] += nz;
  }
  for (let i = 0; i < posAttr.count * 3; i += 3) {
    const x = acc[i], y = acc[i + 1], z = acc[i + 2];
    const inv = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
    n[i] = x * inv; n[i + 1] = y * inv; n[i + 2] = z * inv;
  }
  normalAttr.needsUpdate = true;
  return geometry;
}

// Planted fault 3: skips non-indexed geometries instead of delegating to Three.js
function faultySkipNonIndexed(geometry) {
  if (!geometry?.index) return geometry;
  return updateVertexNormals(geometry);
}

const normalProof = proveAudit(
  () => auditVertexNormals(updateVertexNormals),
  [
    { name: 'swapped-corners', code: 'NORMAL_BIT_MISMATCH', run: () => auditVertexNormals(faultySwappedCorners) },
    { name: 'double-precision-add', code: 'NORMAL_BIT_MISMATCH', run: () => auditVertexNormals(faultyDoublePrecisionAdd) },
    { name: 'non-indexed-skipped', code: 'FALLBACK_NORMAL_MISMATCH', run: () => auditVertexNormals(faultySkipNonIndexed) },
  ],
  { name: 'auditVertexNormals' },
);
ok(normalProof.ok, `vertex normals proof failed: ${JSON.stringify(normalProof.violations)}`);
ok(normalProof.checked.clothNumbers > 5_000_000, `checked > 5M cloth normal numbers (got ${normalProof.checked.clothNumbers})`);

// Verify clothing.js drape() actually calls updateVertexNormals rather than THREE.BufferGeometry.prototype.computeVertexNormals
{
  const proto = T.BufferGeometry.prototype;
  const orig = proto.computeVertexNormals;
  let threeCalls = 0;
  proto.computeVertexNormals = function countedComputeVertexNormals() {
    threeCalls++;
    return orig.call(this);
  };
  try {
    soloFigure.applyPose(poseVariant(soloFigure, 17));
  } finally {
    proto.computeVertexNormals = orig;
  }
  ok(threeCalls === 0, `clothing.js drape() must not call BufferGeometry.prototype.computeVertexNormals (called ${threeCalls} times)`);

  // Every fallback geometry (including float64, non-indexed, interleaved, and malformed index)
  // MUST delegate to Three's BufferGeometry.prototype.computeVertexNormals().
  for (const fb of makeFallbackGeometries()) {
    let calls = 0;
    proto.computeVertexNormals = function countedFallback() {
      calls++;
      return orig.call(this);
    };
    try {
      updateVertexNormals(fb.geo);
    } finally {
      proto.computeVertexNormals = orig;
    }
    ok(calls === 1, `fallback ${fb.name} must delegate to Three computeVertexNormals (called ${calls} times)`);
  }

  // Verify the normals currently on soloFigure's cloth parts are still bit-identical to Three's computeVertexNormals
  // (accounting for seam/crook post-passes on ring parts by testing updateVertexNormals directly on current positions)
  for (const part of soloParts) {
    const g = part.geometry;
    const copy = new T.BufferGeometry();
    copy.setAttribute('position', new T.BufferAttribute(Float32Array.from(g.attributes.position.array), 3));
    copy.setIndex(g.index.clone());
    const r = compareNormals(copy, updateVertexNormals);
    ok(r.diffs === 0, `draped ${part.name}: 0 bit diffs vs Three.js`);
  }
}

// ---------------------------------------------------------------------------
// 2. Word digest audit (64,000 single-bit flips, -0 === +0, swapped numbers)
// ---------------------------------------------------------------------------

function generate1000Numbers() {
  const rand = lcg(20261223);
  const out = new Float64Array(1000);
  for (let i = 0; i < out.length; i++) {
    const sign = rand() < 0.5 ? -1 : 1;
    const exp = Math.floor(rand() * 20) - 10;
    const mant = 0.5 + rand() * 1.5;
    out[i] = sign * mant * (2 ** exp);
  }
  return out;
}

const TEST_NUMBERS = generate1000Numbers();

function auditWordDigest(makeDigest) {
  const violations = [];
  let bitFlips = 0;
  let swaps = 0;
  let zeroChecks = 0;

  // 2a. Every single bit of 1000 numbers flipped must change the digest (and both independent lanes)
  const f64 = new Float64Array(1);
  const u32 = new Uint32Array(f64.buffer);
  const d = makeDigest();

  for (let i = 0; i < TEST_NUMBERS.length; i++) {
    const val = TEST_NUMBERS[i];
    d.reset();
    d.mix(val);
    const baseHex = d.hex();
    const baseParts = d.parts();

    for (let bit = 0; bit < 64; bit++) {
      f64[0] = val;
      if (bit < 32) u32[0] ^= (1 << bit) >>> 0;
      else u32[1] ^= (1 << (bit - 32)) >>> 0;
      const flipped = f64[0];

      d.reset();
      d.mix(flipped);
      const nextHex = d.hex();
      const nextParts = d.parts();
      bitFlips++;

      if (nextHex === baseHex) {
        violations.push({
          code: 'DIGEST_BIT_FLIP_MISSED',
          id: `num[${i}]:bit${bit}`,
          message: `flipping bit ${bit} of number #${i} (${val}) did not change digest`,
        });
        break;
      }
      if (nextParts[0] === baseParts[0] || nextParts[1] === baseParts[1]) {
        violations.push({
          code: 'DIGEST_LANE_STUCK',
          id: `num[${i}]:bit${bit}`,
          message: `flipping bit ${bit} of number #${i} left one independent lane unchanged`,
        });
        break;
      }
    }
    if (violations.length >= 6) break;
  }

  // 2b. -0 equals +0 in mix() and mixArray()
  const dPos = makeDigest();
  const dNeg = makeDigest();
  dPos.mix(1.25); dPos.mix(0); dPos.mix(-3.5);
  dNeg.mix(1.25); dNeg.mix(-0); dNeg.mix(-3.5);
  zeroChecks++;
  if (dPos.hex() !== dNeg.hex()) {
    violations.push({ code: 'DIGEST_SIGNED_ZERO', id: 'mix', message: 'mix(-0) differed from mix(+0)' });
  }

  dPos.reset(); dPos.mixArray(Float32Array.of(0.5, 0, -2.25));
  dNeg.reset(); dNeg.mixArray(Float32Array.of(0.5, -0, -2.25));
  zeroChecks++;
  if (dPos.hex() !== dNeg.hex()) {
    violations.push({ code: 'DIGEST_SIGNED_ZERO', id: 'mixArray:f32', message: 'mixArray(-0) differed from mixArray(+0)' });
  }

  dPos.reset(); dPos.mixArray([0, 1, 2]);
  dNeg.reset(); dNeg.mixArray([-0, 1, 2]);
  zeroChecks++;
  if (dPos.hex() !== dNeg.hex()) {
    violations.push({ code: 'DIGEST_SIGNED_ZERO', id: 'mixArray:plain', message: 'plain mixArray(-0) differed from +0' });
  }

  // 2c. Two swapped distinct numbers must change the digest
  for (let i = 0; i < 500; i++) {
    const x = TEST_NUMBERS[i];
    const y = TEST_NUMBERS[i + 500];
    if (x === y) continue;
    dPos.reset(); dPos.mix(x); dPos.mix(y);
    dNeg.reset(); dNeg.mix(y); dNeg.mix(x);
    swaps++;
    if (dPos.hex() === dNeg.hex()) {
      violations.push({ code: 'DIGEST_SWAP_COLLISION', id: `pair[${i}]`, message: `swapping (${x}, ${y}) did not change digest` });
      break;
    }
  }

  // 2d. mixArray matches repeated mix; mixBytes distinguishes distinct strings
  dPos.reset(); dPos.mixArray([1.5, -2.5, 3.25, 0]);
  dNeg.reset(); dNeg.mix(1.5); dNeg.mix(-2.5); dNeg.mix(3.25); dNeg.mix(0);
  if (dPos.hex() !== dNeg.hex()) {
    violations.push({ code: 'DIGEST_ARRAY_MISMATCH', id: 'mixArray', message: 'mixArray disagreed with repeated mix' });
  }
  dPos.reset(); dPos.mixBytes('world_a');
  dNeg.reset(); dNeg.mixBytes('world_b');
  if (dPos.hex() === dNeg.hex()) {
    violations.push({ code: 'DIGEST_BYTES_COLLISION', id: 'mixBytes', message: 'mixBytes failed to distinguish strings' });
  }
  dPos.reset(); dPos.mixBytes('ab'); dPos.mixBytes('c');
  dNeg.reset(); dNeg.mixBytes('a'); dNeg.mixBytes('bc');
  if (dPos.hex() === dNeg.hex()) {
    violations.push({
      code: 'DIGEST_BYTES_BOUNDARY',
      id: 'mixBytes:boundary',
      message: "mixBytes('ab')+'c' collided with mixBytes('a')+'bc' (missing length mix)",
    });
  }

  return withChecked(
    { ok: violations.length === 0, violations },
    { bitFlips, swaps, zeroChecks },
    { name: 'auditWordDigest' },
  );
}

// Planted digest faults
function faultyFloat32Digest() {
  const inner = createWordDigest();
  return {
    reset: () => inner.reset(),
    mix: (v) => inner.mix(Math.fround(v)),
    mixArray: (arr, s = 1) => { for (let i = 0; i < arr.length; i += s) inner.mix(Math.fround(arr[i])); },
    mixBytes: (t) => inner.mixBytes(t),
    parts: () => inner.parts(),
    hex: () => inner.hex(),
  };
}

function faultySignedZeroDigest() {
  let a = 0x9e3779b9 | 0;
  let b = 0x85ebca6b | 0;
  const f64 = new Float64Array(1);
  const u32 = new Uint32Array(f64.buffer);
  const step = (w) => {
    a = Math.imul(a ^ w, 0x01000193); a ^= a >>> 15;
    b = Math.imul(b ^ w, 0x5bd1e995); b ^= b >>> 13;
  };
  return {
    reset() { a = 0x9e3779b9 | 0; b = 0x85ebca6b | 0; },
    mix(v) { f64[0] = v; step(u32[0]); step(u32[1]); }, // misses -0 folding
    mixArray(arr, s = 1) { for (let i = 0; i < arr.length; i += s) { f64[0] = arr[i]; step(u32[0]); step(u32[1]); } },
    mixBytes(t) { const str = String(t); for (let i = 0; i < str.length; i++) step(str.charCodeAt(i) & 0xff); },
    parts: () => [a >>> 0, b >>> 0],
    hex: () => (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0'),
  };
}

function faultyCommutativeDigest() {
  let a = 0x9e3779b9 | 0;
  let b = 0x85ebca6b | 0;
  const f64 = new Float64Array(1);
  const u32 = new Uint32Array(f64.buffer);
  const mixVal = (v) => {
    f64[0] = v === 0 ? 0 : v;
    const h1 = Math.imul(u32[0] ^ Math.imul(u32[1], 0x9e3779b1), 0x01000193);
    const h2 = Math.imul(u32[1] ^ Math.imul(u32[0], 0x85ebca77), 0x5bd1e995);
    a = (a ^ h1) | 0; // commutative XOR: misses swapped numbers
    b = (b + h2) | 0; // commutative add: misses swapped numbers
  };
  return {
    reset() { a = 0x9e3779b9 | 0; b = 0x85ebca6b | 0; },
    mix: mixVal,
    mixArray(arr, s = 1) { for (let i = 0; i < arr.length; i += s) mixVal(arr[i]); },
    mixBytes(t) { const str = String(t); for (let i = 0; i < str.length; i++) mixVal(str.charCodeAt(i) + i * 256); },
    parts: () => [a >>> 0, b >>> 0],
    hex: () => (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0'),
  };
}

const digestProof = proveAudit(
  () => auditWordDigest(createWordDigest),
  [
    { name: 'float32-truncation', code: 'DIGEST_BIT_FLIP_MISSED', run: () => auditWordDigest(faultyFloat32Digest) },
    { name: 'signed-zero-unfolded', code: 'DIGEST_SIGNED_ZERO', run: () => auditWordDigest(faultySignedZeroDigest) },
    { name: 'commutative-mix', code: 'DIGEST_SWAP_COLLISION', run: () => auditWordDigest(faultyCommutativeDigest) },
  ],
  { name: 'auditWordDigest' },
);
ok(digestProof.ok, `word digest proof failed: ${JSON.stringify(digestProof.violations)}`);
ok(digestProof.checked.bitFlips === 64000, `checked all 64,000 bit flips (got ${digestProof.checked.bitFlips})`);

// ---------------------------------------------------------------------------
// 3. computeShadowStateHash() defaults to createWordDigest() & tracks state
// ---------------------------------------------------------------------------
{
  const scene = new T.Scene();
  const rig = createLightingRig(scene, createTheme('night_study'));
  const box = new T.Mesh(new T.BoxGeometry(0.5, 0.5, 0.5), new T.MeshStandardMaterial());
  box.castShadow = true;
  scene.add(box);

  const moodA = composeLighting('nightStudyWarmHearth');
  rig.apply(moodA, { focus: [0, 0.5, 0], tLocal: 0 });
  scene.updateMatrixWorld(true);

  const hDefault = computeShadowStateHash(scene, rig, 'stage');
  const hWord = computeShadowStateHash(scene, rig, 'stage', createWordDigest());
  const hByte = computeShadowStateHash(scene, rig, 'stage', createDigest());
  ok(hDefault === hWord, 'computeShadowStateHash() uses createWordDigest() by default');
  ok(hDefault !== hByte, 'default shadow hash uses word digest rather than byte FNV-1a');
  ok(hDefault.length === 16, `word digest hex is 16 hex chars (got ${hDefault.length})`);

  // Brightness-only change keeps hash identical
  const moodBright = composeLighting('nightStudyWarmHearth', { key: { intensity: moodA.dirs[0].intensity * 1.4 } });
  rig.apply(moodBright, { focus: [0, 0.5, 0], tLocal: 1 });
  scene.updateMatrixWorld(true);
  const hBright = computeShadowStateHash(scene, rig, 'stage');
  ok(hBright === hDefault, 'shadow hash stays identical when only key intensity changes');

  // Moving shadow caster changes hash
  box.position.x += 0.001;
  scene.updateMatrixWorld(true);
  const hMoved = computeShadowStateHash(scene, rig, 'stage');
  ok(hMoved !== hDefault, 'shadow hash changes when a shadow caster moves');

  // Moving back restores identical hash
  box.position.x -= 0.001;
  scene.updateMatrixWorld(true);
  ok(computeShadowStateHash(scene, rig, 'stage') === hDefault, 'shadow hash restores exact value on return');
}

console.log(
  `[nengine:same_bits] PASS (${checks} checks; normals: ${normalProof.checked.clothNumbers.toLocaleString('en-US')} cloth + ` +
  `${normalProof.checked.fallbackNumbers.toLocaleString('en-US')} fallback floats, 0 diffs; ` +
  `digest: ${digestProof.checked.bitFlips.toLocaleString('en-US')} bit flips, ${digestProof.checked.swaps} swaps, 3+3 planted faults caught)`,
);
