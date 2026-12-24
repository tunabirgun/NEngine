/**
 * NEngine Appearance Audit (Pure CPU)
 *
 * Nobody may appear, disappear, change or jump while the camera can see them. People and things come from outside
 * the picture or from behind something, and leave the same way; whatever is exchanged is exchanged out of sight.
 *
 * Every frame of a scene is posed and read, the join of a loop included. Only where an object or one of its parts
 * is switched, moved at one stroke or dressed anew are rays sent from the camera, so a minute of film takes seconds.
 *
 * The audit sees meshes, not pictures. A gap thinner than the spacing of its points stays unnoticed, and so does
 * what shows a hidden object by other means: its shadow on open ground, or a mirror.
 */

import * as T from '../core/three.js';
import { hash01 } from '../core/math.js';
import { CC_MATTE_FULL, CC_MATTE_TOP } from '../core/render_pipeline.js';
import { assertClothesDraped } from '../characters/clothing.js';
import { readAuditInput } from './audit_input.js';
import { createSight } from './sight.js';

export const APPEARANCE_LIMITS = Object.freeze({
  seenShare: { value: 0.02, from: 'E: share of the points of an object that may be in sight while it changes; one or two pixels of an elbow at the edge of a wall' },
  jumpShare: { value: 0.012, from: 'E: way within one frame as a share of the picture height, beyond the way in the frames beside it; a brisk walk in a wide shot makes 0.0015' },
  partShare: { value: 0.005, from: 'E: way of a part point within one frame as a share of the picture height, beyond the two steps before and after; honest demos stay at or below 0.0032 while a 15 cm jump in a wide shot makes 0.008' },
  opacityStep: { value: 0.004, from: 'E: change of opacity within one frame; people and things do not fade' },
  scaleStep: { value: 0.004, from: 'E: change of size within one frame, as a share' },
  covers: { value: 0.5, from: 'E: a thing less opaque than this hides nothing' },
});
const limit = (name) => APPEARANCE_LIMITS[name].value;

const MAX_LOOSE_PIECES = 2000;
const MAX_NONINDEXED_TRIS = 20000;
// Cloth weave maps vary by <= 17/255 across pixels; subtle pinstripes and painted patterns start above 24/255.
const PATTERN_RGB_SPAN = 24;
const VERTEX_COLOR_SPAN = 0.15;

const gcd = (a, b) => {
  let x = Math.abs(a), y = Math.abs(b);
  while (y) { const t = x % y; x = y; y = t; }
  return x;
};

const materialsOf = (mesh) => (Array.isArray(mesh.material) ? mesh.material : [mesh.material]);
const opacityOf = (m) => (m?.visible === false ? 0 : m?.transparent ? m.opacity ?? 1 : 1);
/** Average world scale from an already-updated matrixWorld (handles scale=0 where Matrix4.decompose breaks). */
function worldScaleOf(obj) {
  const e = obj.matrixWorld.elements;
  return (Math.hypot(e[0], e[1], e[2]) + Math.hypot(e[4], e[5], e[6]) + Math.hypot(e[8], e[9], e[10])) / 3;
}
/** Whether an object and all it hangs on are switched on, up to but without `top`. */
const shownUpTo = (o, top) => {
  for (let p = o; p && p !== top; p = p.parent) if (!p.visible) return false;
  return true;
};

/** Whether a mesh (or an ancestor up to `top`) is explicitly tagged as an animated sub-part or flame. */
const isAnimatedPart = (o, top) => {
  for (let p = o; p && p !== top; p = p.parent) {
    if (p.userData?.nxAnimated || p.userData?.nxOpen === 'flame') return true;
  }
  return Boolean(top?.userData?.nxAnimated || top?.userData?.nxOpen === 'flame');
};

function smoothstep(a, b, x) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/**
 * Maximum magnitude among four neighbour displacement vectors (s-2, s-1, s+1, s+2) within 60 deg of (dx, dy)
 * (cos > 0.5), blocking s-2 when s-1 turns round (dot < 0) and blocking s+2 when s+1 turns round (dot < 0).
 * Catches 1- and 2-frame glitches and 30 Hz strobes without penalising curved smooth motion or starts.
 */
function sameWayMax4(dx, dy, step, q0x, q0y, q1x, q1y, q2x, q2y, q3x, q3y) {
  let best = 0;
  const d1 = dx * q1x + dy * q1y;
  const m1 = Math.hypot(q1x, q1y);
  if (m1 > best && d1 > 0.5 * step * m1) best = m1;
  if (d1 >= 0) {
    const m0 = Math.hypot(q0x, q0y);
    if (m0 > best && dx * q0x + dy * q0y > 0.5 * step * m0) best = m0;
  }
  const d2 = dx * q2x + dy * q2y;
  const m2 = Math.hypot(q2x, q2y);
  if (m2 > best && d2 > 0.5 * step * m2) best = m2;
  if (d2 >= 0) {
    const m3 = Math.hypot(q3x, q3y);
    if (m3 > best && dx * q3x + dy * q3y > 0.5 * step * m3) best = m3;
  }
  return best;
}

const _roundAxisCache = new WeakMap();
/** Axis bounds and radius for a genuinely circular Y-axisymmetric lathe, cylinder or cone; null otherwise. */
function roundAxisOf(geo) {
  if (!geo) return null;
  const pos = geo.attributes?.position;
  const ver = pos?.version ?? 0;
  const count = pos?.count ?? 0;
  const cached = _roundAxisCache.get(geo);
  if (cached && cached.ver === ver && cached.count === count) return cached.result;
  const t = geo.type;
  let result = null;
  if ((t === 'LatheGeometry' || t === 'CylinderGeometry' || t === 'ConeGeometry') && count) {
    const p = geo.parameters ?? {};
    const fullTurn =
      t === 'LatheGeometry'
        ? (p.phiLength ?? 2 * Math.PI) >= 2 * Math.PI - 1e-4 && (p.segments ?? 0) >= 8
        : (p.thetaLength ?? 2 * Math.PI) >= 2 * Math.PI - 1e-4 && (p.radialSegments ?? 0) >= 8;
    if (fullTurn) {
      let yMin = Infinity;
      let yMax = -Infinity;
      let rMax = 0;
      const arr = pos.array;
      const stride = pos.itemSize;
      for (let i = 0; i < count; i++) {
        const o = i * stride;
        const x = arr[o], y = arr[o + 1], z = arr[o + 2];
        if (y < yMin) yMin = y;
        if (y > yMax) yMax = y;
        const r = Math.hypot(x, z);
        if (r > rMax) rMax = r;
      }
      const spanY = yMax - yMin;
      if (rMax > 1e-6 && spanY > 1e-6) {
        const rings = new Map();
        const rEps = 1e-5 * rMax;
        for (let i = 0; i < count; i++) {
          const o = i * stride;
          const x = arr[o], y = arr[o + 1], z = arr[o + 2];
          const r = Math.hypot(x, z);
          if (r <= rEps) continue;
          const key = Math.round(((y - yMin) / spanY) * 1e4);
          let ring = rings.get(key);
          if (!ring) {
            ring = { rLo: r, rHi: r, minX: x, maxX: x, minZ: z, maxZ: z };
            rings.set(key, ring);
          } else {
            if (r < ring.rLo) ring.rLo = r;
            if (r > ring.rHi) ring.rHi = r;
            if (x < ring.minX) ring.minX = x;
            if (x > ring.maxX) ring.maxX = x;
            if (z < ring.minZ) ring.minZ = z;
            if (z > ring.maxZ) ring.maxZ = z;
          }
        }
        let roundOk = rings.size > 0;
        const rTol = 0.02 * rMax;
        for (const ring of rings.values()) {
          if (
            ring.rHi - ring.rLo > rTol ||
            ring.maxX < 0.9 * ring.rHi ||
            ring.minX > -0.9 * ring.rHi ||
            ring.maxZ < 0.9 * ring.rHi ||
            ring.minZ > -0.9 * ring.rHi
          ) {
            roundOk = false;
            break;
          }
        }
        if (roundOk) {
          result = { yMin, yMid: 0.5 * (yMin + yMax), yMax, radius: rMax };
        }
      }
    }
  }
  _roundAxisCache.set(geo, { ver, count, result });
  return result;
}

const _texPatternCache = new WeakMap();
function textureHasPattern(tex) {
  if (!tex) return false;
  const ver = tex.version ?? 0;
  const cached = _texPatternCache.get(tex);
  if (cached && cached.ver === ver) return cached.patterned;
  const img = tex.image;
  const data = img?.data;
  if (!data || !data.length) {
    // External or canvas texture whose pixels are unavailable on CPU: opt out conservatively.
    _texPatternCache.set(tex, { ver, patterned: true });
    return true;
  }
  const w = img.width > 0 ? img.width : 0;
  const pixels = w > 0 && img.height > 0 ? w * img.height : Math.floor(data.length / 4);
  const channels = pixels > 0 ? Math.max(1, Math.round(data.length / pixels)) : 4;
  const scale = data instanceof Float32Array ? 255 : 1;
  let step = Math.max(1, Math.floor(pixels / 2048));
  while (w > 1 && step > 1 && gcd(step, w) > 1) step--;
  let minR = 255, maxR = 0, minG = 255, maxG = 0, minB = 255, maxB = 0;
  for (let p = 0; p < pixels; p += step) {
    const o = p * channels;
    const r = data[o] * scale;
    const g = (channels > 1 ? data[o + 1] : data[o]) * scale;
    const b = (channels > 2 ? data[o + 2] : data[o]) * scale;
    if (r < minR) minR = r; if (r > maxR) maxR = r;
    if (g < minG) minG = g; if (g > maxG) maxG = g;
    if (b < minB) minB = b; if (b > maxB) maxB = b;
  }
  const patterned = Math.max(maxR - minR, maxG - minG, maxB - minB) >= PATTERN_RGB_SPAN;
  _texPatternCache.set(tex, { ver, patterned });
  return patterned;
}

const _vcolPatternCache = new WeakMap();
function vertexColorHasPattern(geo) {
  const col = geo?.attributes?.color;
  if (!col?.count) return false;
  const ver = col.version ?? 0;
  const cached = _vcolPatternCache.get(geo);
  if (cached && cached.ver === ver) return cached.patterned;
  const arr = col.array;
  const stride = col.itemSize;
  let minR = Infinity, maxR = -Infinity, minG = Infinity, maxG = -Infinity, minB = Infinity, maxB = -Infinity;
  for (let i = 0; i < col.count; i++) {
    const o = i * stride;
    const r = arr[o], g = arr[o + 1], b = arr[o + 2];
    if (r < minR) minR = r; if (r > maxR) maxR = r;
    if (g < minG) minG = g; if (g > maxG) maxG = g;
    if (b < minB) minB = b; if (b > maxB) maxB = b;
  }
  const patterned = Math.max(maxR - minR, maxG - minG, maxB - minB) >= VERTEX_COLOR_SPAN;
  _vcolPatternCache.set(geo, { ver, patterned });
  return patterned;
}

function meshHasSurfacePattern(mesh) {
  if (mesh.userData?.nxPatterned) return true;
  const mats = materialsOf(mesh);
  if (mats.length > 1) return true;
  const mat = mats[0];
  if (!mat) return false;
  if (mat.userData?.nxPatterned) return true;
  if (
    textureHasPattern(mat.map) ||
    textureHasPattern(mat.emissiveMap) ||
    textureHasPattern(mat.alphaMap) ||
    textureHasPattern(mat.bumpMap) ||
    textureHasPattern(mat.normalMap) ||
    textureHasPattern(mat.roughnessMap) ||
    textureHasPattern(mat.metalnessMap)
  ) return true;
  if (mat.vertexColors && vertexColorHasPattern(mesh.geometry)) return true;
  return false;
}

function roundAxisForMesh(mesh) {
  const round = roundAxisOf(mesh.geometry);
  if (!round || meshHasSurfacePattern(mesh)) return null;
  const e = mesh.matrixWorld.elements;
  const sx = Math.hypot(e[0], e[1], e[2]);
  const sz = Math.hypot(e[8], e[9], e[10]);
  if (Math.abs(sx - sz) > 1e-3 * Math.max(sx, sz, 1e-9)) return null;
  return round;
}

const _roundToCam = { direction: new T.Vector3(), distance: 0 };
/** Writes 5 view-invariant points (axis min/mid/max and left/right drawn silhouette at mid) into `out` (15 floats). */
function writeRoundWorldPoints(mesh, round, view, out) {
  const e = mesh.matrixWorld.elements;
  const { yMin, yMid, yMax, radius } = round;
  const ax = e[4], ay = e[5], az = e[6];
  const tx = e[12], ty = e[13], tz = e[14];
  out[0] = ax * yMin + tx; out[1] = ay * yMin + ty; out[2] = az * yMin + tz;
  out[3] = ax * yMid + tx; out[4] = ay * yMid + ty; out[5] = az * yMid + tz;
  out[6] = ax * yMax + tx; out[7] = ay * yMax + ty; out[8] = az * yMax + tz;

  const aLen = Math.hypot(ax, ay, az) || 1;
  const ux = ax / aLen, uy = ay / aLen, uz = az / aLen;
  view.toCamera([out[3], out[4], out[5]], _roundToCam);
  const vd = _roundToCam.direction;
  let sx = uy * vd.z - uz * vd.y;
  let sy = uz * vd.x - ux * vd.z;
  let sz = ux * vd.y - uy * vd.x;
  let sLen = Math.hypot(sx, sy, sz);
  if (sLen < 1e-6) {
    // Looking straight down the cylinder axis: project camera right perpendicular to axis.
    const ce = view.camera.matrixWorld.elements;
    const dot = ce[0] * ux + ce[1] * uy + ce[2] * uz;
    sx = ce[0] - dot * ux;
    sy = ce[1] - dot * uy;
    sz = ce[2] - dot * uz;
    sLen = Math.hypot(sx, sy, sz) || 1;
  }
  const r = radius * Math.hypot(e[0], e[1], e[2]);
  const dx = (sx / sLen) * r;
  const dy = (sy / sLen) * r;
  const dz = (sz / sLen) * r;
  out[9] = out[3] + dx; out[10] = out[4] + dy; out[11] = out[5] + dz;
  out[12] = out[3] - dx; out[13] = out[4] - dy; out[14] = out[5] - dz;
}

const _componentCache = new WeakMap();
/** Splits an indexed or non-indexed geometry into connected pieces, returning `{ reps, unsplit }`. */
function analyzePieces(geo) {
  const pos = geo?.attributes?.position;
  const count = pos?.count ?? 0;
  if (!count) return { reps: null, unsplit: null };
  const idx = geo.index;
  const idxCount = idx ? idx.count : 0;
  const cached = _componentCache.get(geo);
  if (cached && cached.count === count && cached.idxCount === idxCount) return cached.result;

  let result;
  if (idx) {
    const parent = new Int32Array(count);
    for (let i = 0; i < count; i++) parent[i] = i;
    const find = (x) => {
      while (parent[x] !== x) {
        parent[x] = parent[parent[x]];
        x = parent[x];
      }
      return x;
    };
    const arr = idx.array;
    for (let i = 0; i + 2 < arr.length; i += 3) {
      const a = find(arr[i]);
      const b = find(arr[i + 1]);
      const c = find(arr[i + 2]);
      if (b !== a) parent[b] = a;
      if (c !== a) parent[c] = a;
    }
    const seen = new Uint8Array(count);
    const reps = [];
    for (let i = 0; i < count; i++) {
      const r = find(i);
      if (!seen[r]) {
        seen[r] = 1;
        reps.push(i);
      }
    }
    result =
      reps.length > MAX_LOOSE_PIECES
        ? { reps: null, unsplit: `${reps.length} loose pieces exceed split limit ${MAX_LOOSE_PIECES}` }
        : { reps: Int32Array.from(reps), unsplit: null };
  } else {
    const tris = Math.floor(count / 3);
    if (tris <= 0 || count % 3 !== 0) {
      result = { reps: null, unsplit: 'non-indexed geometry without whole triangles' };
    } else if (tris > MAX_NONINDEXED_TRIS) {
      result = { reps: null, unsplit: `${tris} non-indexed triangles exceed split limit ${MAX_NONINDEXED_TRIS}` };
    } else {
      const parent = new Int32Array(tris);
      for (let t = 0; t < tris; t++) parent[t] = t;
      const find = (x) => {
        while (parent[x] !== x) {
          parent[x] = parent[parent[x]];
          x = parent[x];
        }
        return x;
      };
      const arr = pos.array;
      const stride = pos.itemSize;
      const byPos = new Map();
      for (let t = 0; t < tris; t++) {
        let rootT = find(t);
        for (let k = 0; k < 3; k++) {
          const o = (3 * t + k) * stride;
          const key = `${Math.round(arr[o] * 1e5)},${Math.round(arr[o + 1] * 1e5)},${Math.round(arr[o + 2] * 1e5)}`;
          const prevT = byPos.get(key);
          if (prevT !== undefined) {
            const pr = find(prevT);
            if (pr !== rootT) {
              parent[pr] = rootT;
            }
          } else {
            byPos.set(key, t);
          }
        }
      }
      const seen = new Uint8Array(tris);
      const reps = [];
      for (let t = 0; t < tris; t++) {
        const r = find(t);
        if (!seen[r]) {
          seen[r] = 1;
          reps.push(3 * t);
        }
      }
      result =
        reps.length > MAX_LOOSE_PIECES
          ? { reps: null, unsplit: `${reps.length} loose pieces exceed split limit ${MAX_LOOSE_PIECES}` }
          : { reps: Int32Array.from(reps), unsplit: null };
    }
  }
  _componentCache.set(geo, { count, idxCount, result });
  return result;
}

function isLitterMesh(mesh, stopAt) {
  for (let q = mesh; q; q = q.parent) {
    if (q.userData?.info?.kind === 'litter' || q.userData?.nx?.kind === 'litter') return true;
    if (q === stopAt) break;
  }
  return false;
}

/** Vertex indices sampled on one mesh: one per connected piece when >1 piece, padded to 6 for 2..6 pieces, or 6 spread vertices. */
function partPicksOf(mesh, stopAt) {
  const count = mesh.geometry?.attributes?.position?.count ?? 0;
  if (!count) return { picks: new Int32Array(0), unsplit: null };
  const { reps, unsplit } = analyzePieces(mesh.geometry);
  if (unsplit) {
    const n = Math.min(count, 6);
    const picks = new Int32Array(n);
    for (let k = 0; k < n; k++) picks[k] = Math.floor(((k + 0.5) / n) * count);
    return { picks, unsplit };
  }
  if (reps && reps.length > 6) return { picks: reps, unsplit: null };
  if (reps && reps.length >= 2) {
    const out = Array.from(reps);
    const need = Math.min(count, 6);
    for (let k = 0; out.length < need && k < need; k++) {
      const idx = Math.floor(((k + 0.5) / need) * count);
      if (!out.includes(idx)) out.push(idx);
    }
    return { picks: Int32Array.from(out), unsplit: null };
  }
  const tagged = mesh.userData?.nx?.pieces ?? mesh.userData?.info?.pieces ?? 0;
  const n = tagged > 6 ? Math.min(count, tagged) : Math.min(count, 6);
  const picks = new Int32Array(n);
  for (let k = 0; k < n; k++) picks[k] = Math.floor(((k + 0.5) / n) * count);
  const litterMerged = isLitterMesh(mesh, stopAt) && reps && reps.length === 1 && count > 100
    ? 'litter mesh merged into 1 connected component'
    : null;
  return { picks, unsplit: litterMerged };
}

const meshLabel = (m) => m.name || m.parent?.name || 'mesh';

/** Reads one object: whether it is there, how it looks and where a fixed set of its points is. */
function createReader(object, points, root) {
  const a = new T.Vector3();
  const b = new T.Vector3();
  const c = new T.Vector3();
  let picks = null;
  /** Points spread evenly over the surfaces of the meshes, always the same ones for the same meshes. */
  function choose(meshes) {
    const list = [];
    let total = 0;
    for (const m of meshes) {
      const { index, attributes: { position } } = m.geometry;
      const n = index ? index.count : position.count;
      for (let i = 0; i + 2 < n; i += 3) {
        const t = [0, 1, 2].map((k) => (index ? index.getX(i + k) : i + k));
        a.fromBufferAttribute(position, t[0]).applyMatrix4(m.matrixWorld);
        b.fromBufferAttribute(position, t[1]).applyMatrix4(m.matrixWorld).sub(a);
        c.fromBufferAttribute(position, t[2]).applyMatrix4(m.matrixWorld).sub(a);
        const area = 0.5 * b.cross(c).length();
        if (!(area > 0)) continue;
        total += area;
        list.push([m, t, total]);
      }
    }
    const out = [];
    let k = 0;
    for (let n = 0; n < points && list.length; n++) {
      const goal = ((n + hash01(n, 1)) / points) * total;
      while (k < list.length - 1 && list[k][2] < goal) k++;
      const u = Math.sqrt(hash01(n, 2));
      const w = hash01(n, 3);
      out.push([list[k][0], list[k][1], [1 - u, u * (1 - w), u * w]]);
    }
    return out;
  }
  return () => {
    const meshes = [];
    object.traverse((o) => {
      if (o.isMesh && o.geometry?.attributes?.position?.count && !isAnimatedPart(o, object)) meshes.push(o);
    });
    let opacity = 0;
    const look = [];
    const partScales = new Map();
    for (const m of meshes) {
      const vis = shownUpTo(m, root);
      const mats = materialsOf(m);
      const o = vis ? Math.max(...mats.map(opacityOf)) : 0;
      opacity = Math.max(opacity, o);
      look.push(`${m.geometry.uuid}:${vis ? 1 : 0}:${mats.map((q) => `${q.uuid}/${q.color ? q.color.getHexString() : ''}/${q.map?.uuid ?? ''}`).join('+')}`);
      const mScale = worldScaleOf(m);
      const mVis = vis && o > limit('opacityStep');
      partScales.set(m, { vis: mVis, drawn: mVis && mScale > 1e-4, scale: mScale, opacity: o });
    }
    const scale = worldScaleOf(object);
    const there = shownUpTo(object, root) && opacity > limit('opacityStep') && scale > 1e-4 && meshes.length > 0;
    const key = meshes.map((m) => m.uuid).join();
    if (there && picks?.key !== key) picks = { key, list: choose(meshes) };
    const place = new Float32Array(there ? 3 * picks.list.length : 0);
    if (there) picks.list.forEach(([m, t, w], k) => {
      const { position } = m.geometry.attributes;
      a.fromBufferAttribute(position, t[0]).multiplyScalar(w[0]);
      a.addScaledVector(b.fromBufferAttribute(position, t[1]), w[1]).addScaledVector(b.fromBufferAttribute(position, t[2]), w[2]);
      a.applyMatrix4(m.matrixWorld).toArray(place, 3 * k);
    });
    return { there, opacity, scale, look: look.join('|'), place, meshes, partScales };
  };
}

/** Pixels of the points of a state, and the share of them inside the picture. */
function pictureOf(state, project, width, height) {
  const n = state.place.length / 3;
  const at = new Float32Array(2 * n);
  const p = [0, 0, 0];
  const pixel = [0, 0, 0];
  let inside = 0;
  for (let k = 0; k < n; k++) {
    p[0] = state.place[3 * k]; p[1] = state.place[3 * k + 1]; p[2] = state.place[3 * k + 2];
    project(p, pixel);
    const here = pixel[0] >= 0 && pixel[0] <= width && pixel[1] >= 0 && pixel[1] <= height && pixel[2] > -1 && pixel[2] < 1;
    at[2 * k] = pixel[0];
    at[2 * k + 1] = pixel[1];
    if (here) inside++;
    else if (pixel[2] <= -1 || pixel[2] >= 1) at[2 * k] = NaN;
  }
  return { at, inside: n ? inside / n : 0 };
}

function normalizeFramesInput({ frames, start = 0, end = null }) {
  if (typeof frames === 'number') {
    return { start: 0, end: frames, frames: null };
  }
  return { start, end, frames };
}

/** Measures how much of an object or part the camera sees at a frame, using the shared `createSight()`. */
function createVisibilityProbe({ root, camera, evalFrame, width, height, watch, points = 90, ignore = [], start = 0, end = null, frames = null, loop = true, director = null, name = 'auditAppearances' }) {
  assertClothesDraped([root, watch], name);
  const norm = normalizeFramesInput({ frames, start, end });
  const input = readAuditInput(
    { root, camera, width, height, evalFrame, ...norm, loop },
    { name, needs: ['root', 'camera', 'evalFrame', 'frames'], allowHiddenRoot: true },
  );
  const { view, pose } = input;
  const sight = createSight(root, view, { ignore, covers: limit('covers'), allowHiddenRoot: true, name });
  const readers = Object.fromEntries(Object.entries(watch).map(([k, o]) => [k, createReader(o, points, root)]));
  const from = new T.Vector3();
  const px = [0, 0, 0];
  const roundPts = new Float32Array(15);
  const counted = { rays: 0 };
  let posedFrame = null;

  function atFrame(frame) {
    if (posedFrame !== frame) {
      pose(frame);
      sight.refresh();
      posedFrame = frame;
    }
  }

  function hiddenByOverlay(py) {
    const st = director?.state;
    if (!st) return false;
    if (st.pureCard || (st.dip ?? 0) >= limit('covers')) return true;
    const matte = st.ccMatte ?? 0;
    if (matte > 0 && smoothstep(CC_MATTE_TOP, CC_MATTE_FULL, py / height) * matte >= limit('covers')) {
      return true;
    }
    return false;
  }

  function share(name, frame) {
    atFrame(frame);
    const state = readers[name]();
    if (!state.there) return 0;
    const { at } = pictureOf(state, view.project, width, height);
    const own = watch[name];
    const n = state.place.length / 3;
    let seen = 0;
    for (let k = 0; k < n; k++) {
      const py = at[2 * k + 1];
      if (!(at[2 * k] >= 0 && at[2 * k] <= width && py >= 0 && py <= height)) continue;
      if (hiddenByOverlay(py)) continue;
      from.set(state.place[3 * k], state.place[3 * k + 1], state.place[3 * k + 2]);
      counted.rays++;
      if (!sight.hidden(from, { but: own, near: 0.004 })) seen++;
    }
    return n ? seen / n : 0;
  }

  function partSeen(name, mesh, verts, frame, round = null) {
    atFrame(frame);
    if (!shownUpTo(mesh, root)) return 0;
    let tested = 0;
    let seen = 0;
    if (round) {
      writeRoundWorldPoints(mesh, round, view, roundPts);
      for (let k = 0; k < verts.length; k++) {
        const idx = verts[k];
        from.set(roundPts[3 * idx], roundPts[3 * idx + 1], roundPts[3 * idx + 2]);
        view.project([from.x, from.y, from.z], px);
        if (!(px[0] >= 0 && px[0] <= width && px[1] >= 0 && px[1] <= height && px[2] > -1 && px[2] < 1)) continue;
        if (hiddenByOverlay(px[1])) continue;
        tested++;
        counted.rays++;
        if (!sight.hidden(from, { but: mesh, near: 0.004 })) {
          seen++;
          break;
        }
      }
      return tested ? seen / tested : 0;
    }
    const pos = mesh.geometry?.attributes?.position;
    if (!pos) return 0;
    for (let k = 0; k < verts.length; k++) {
      const vi = verts[k];
      if (vi >= pos.count) continue;
      from.fromBufferAttribute(pos, vi).applyMatrix4(mesh.matrixWorld);
      view.project([from.x, from.y, from.z], px);
      if (!(px[0] >= 0 && px[0] <= width && px[1] >= 0 && px[1] <= height && px[2] > -1 && px[2] < 1)) continue;
      if (hiddenByOverlay(px[1])) continue;
      tested++;
      counted.rays++;
      if (!sight.hidden(from, { but: mesh, near: 0.004 })) {
        seen++;
        break;
      }
    }
    return tested ? seen / tested : 0;
  }

  return { input, view, pose, share, partSeen, readers, counted, resetFrame: () => { posedFrame = null; } };
}

function stepVecNeighbor(steps, stride, count, s, k, loop, out) {
  let idx;
  if (loop) {
    idx = ((((s % count) + count) % count) * stride + k) * 2;
  } else if (s >= 0 && s < count) {
    idx = (s * stride + k) * 2;
  } else {
    out[0] = 0; out[1] = 0;
    return;
  }
  out[0] = steps[idx];
  out[1] = steps[idx + 1];
}

/** 2D pixel displacement between two samples, falling back to signed 3D world metres * perMetre when crossing the near/far plane. */
function sampleStepVec(ax, ay, awx, awy, awz, bx, by, bwx, bwy, bwz, view, out) {
  const aValid = ax === ax;
  const bValid = bx === bx;
  if (aValid && bValid) {
    out[0] = bx - ax;
    out[1] = by - ay;
    return;
  }
  if (aValid === bValid) {
    out[0] = 0;
    out[1] = 0;
    return;
  }
  const ppm = view.project.perMetre(bValid ? [bwx, bwy, bwz] : [awx, awy, awz]);
  const dist = Math.hypot(bwx - awx, bwy - awy, bwz - awz) * ppm;
  // Positive when entering view across near/far plane, negative when leaving, so out-and-back glitches have opposite signs.
  out[0] = bValid ? dist : -dist;
  out[1] = 0;
}

/**
 * Checks a scene over `[0, frames)` (or `[start, end)` or an explicit `frames` list).
 *
 * `root` holds everything that is drawn, `camera` is a three.js camera or a shot `{ target, azimuth, elevation, halfHeight }`,
 * `evalFrame(frame)` poses the scene. `watch`: `{ name: Object3D }`, people, animals and things that come, go or
 * change. `loop`: the last frame is followed by the first. `points`: how many points stand for an object.
 * `ignore`: names or a predicate for objects that hide nothing. `parts`: check single meshes for jumps (`PART_JUMPS_IN_VIEW`,
 * default `true`). `mayBeAway`: names of watched objects that may stay outside the picture for the whole run.
 *
 * Returns `{ ok, violations, warnings, checked, events }`; `events` lists every change that was found, seen or not,
 * with the share of the object that was in sight, and `warnings` names any mesh that could not be split into loose
 * pieces. Any watched object that was never in the picture (unless listed in `mayBeAway`) fails with `NOTHING_CHECKED`.
 */
export function auditAppearances({
  root,
  camera,
  evalFrame,
  frames = null,
  start = 0,
  end = null,
  watch,
  width,
  height,
  loop = true,
  points = 90,
  ignore = [],
  parts = true,
  mayBeAway = [],
  director = null,
}) {
  const names = Object.keys(watch ?? {});
  if (!names.length) throw new RangeError('Expected at least one object to watch');
  if (!(width > 0) || !(height > 0)) throw new RangeError('Expected frames, width and height');
  const probe = createVisibilityProbe({ root, camera, evalFrame, width, height, watch, points, ignore, start, end, frames, loop, director });
  const frameList = probe.input.frames;
  const N = frameList.length;
  if (N < 2) throw new RangeError('Expected frames, width and height');
  const { view, pose, share, partSeen } = probe;

  const violations = [];
  const warnings = [];
  const events = [];
  const checked = { objects: names.length, frames: N, steps: 0, changes: 0, rays: 0, inPicture: 0 };
  const inPictureByName = new Int32Array(names.length);

  const was = names.map(() => null);
  const first = names.map(() => null);
  const ways = names.map(() => []);
  const doubts = [];
  const stepCount = loop ? N : N - 1;
  // Per-watched-object map of mesh -> track
  const partTracks = names.map(() => new Map());
  const roundPts = new Float32Array(15);
  const tmpPt = [0, 0, 0];
  const tmpPx = [0, 0, 0];
  const tmpVec = [0, 0];
  const n0 = [0, 0], n1 = [0, 0], n2 = [0, 0], n3 = [0, 0], n4 = [0, 0];
  const ROUND_INDICES = Int32Array.from([0, 1, 2, 3, 4]);

  function recordParts(i, t, state) {
    if (!parts) return;
    const tracks = partTracks[i];
    if (!state.there) {
      for (const tr of tracks.values()) {
        if (t === 0) tr.firstDrawn = false;
        tr.prevDrawn = false;
      }
      return;
    }
    const own = watch[names[i]];
    const active = state.meshes.length === tracks.size ? null : new Set(state.meshes);
    if (active) {
      for (const [m, tr] of tracks) {
        if (!active.has(m)) {
          if (t === 0) tr.firstDrawn = false;
          tr.prevDrawn = false;
        }
      }
    }
    for (let mi = 0; mi < state.meshes.length; mi++) {
      const m = state.meshes[mi];
      const info = state.partScales.get(m);
      let tr = tracks.get(m);
      if (!tr) {
        const round = roundAxisForMesh(m);
        let picks;
        if (round) {
          picks = ROUND_INDICES;
        } else {
          const split = partPicksOf(m, own);
          picks = split.picks;
          if (split.unsplit) {
            const part = meshLabel(m);
            warnings.push({
              code: 'PART_UNSPLIT',
              name: names[i],
              part,
              message: `${names[i]} (${part}) could not be split into individual pieces (${split.unsplit}); sampled ${picks.length} points instead`,
            });
          }
        }
        if (!picks.length) continue;
        const K = picks.length;
        tr = {
          round,
          picks,
          prevAt: new Float32Array(2 * K),
          prevW: new Float32Array(3 * K),
          firstAt: loop ? new Float32Array(2 * K) : null,
          firstW: loop ? new Float32Array(3 * K) : null,
          prevDrawn: false,
          firstDrawn: false,
          steps: new Float32Array(2 * stepCount * K),
        };
        tracks.set(m, tr);
      }
      const drawn = Boolean(info?.drawn);
      if (drawn) {
        const { round, picks, prevAt, prevW, firstAt, firstW, steps } = tr;
        const K = picks.length;
        const prevValid = t > 0 && tr.prevDrawn;
        const base = (t - 1) * K;
        if (round) {
          writeRoundWorldPoints(m, round, view, roundPts);
          for (let k = 0; k < K; k++) {
            const wx = roundPts[3 * k], wy = roundPts[3 * k + 1], wz = roundPts[3 * k + 2];
            tmpPt[0] = wx; tmpPt[1] = wy; tmpPt[2] = wz;
            view.project(tmpPt, tmpPx);
            const valid = tmpPx[2] > -1 && tmpPx[2] < 1;
            const x = valid ? tmpPx[0] : NaN;
            const y = valid ? tmpPx[1] : NaN;
            if (prevValid) {
              sampleStepVec(
                prevAt[2 * k], prevAt[2 * k + 1], prevW[3 * k], prevW[3 * k + 1], prevW[3 * k + 2],
                x, y, wx, wy, wz, view, tmpVec,
              );
              steps[(base + k) * 2] = tmpVec[0];
              steps[(base + k) * 2 + 1] = tmpVec[1];
            }
            prevAt[2 * k] = x; prevAt[2 * k + 1] = y;
            prevW[3 * k] = wx; prevW[3 * k + 1] = wy; prevW[3 * k + 2] = wz;
            if (t === 0 && firstAt) {
              firstAt[2 * k] = x; firstAt[2 * k + 1] = y;
              firstW[3 * k] = wx; firstW[3 * k + 1] = wy; firstW[3 * k + 2] = wz;
            }
          }
        } else {
          const pos = m.geometry.attributes.position;
          const arr = pos.array;
          const stride = pos.itemSize;
          const me = m.matrixWorld.elements;
          for (let k = 0; k < K; k++) {
            const o = picks[k] * stride;
            const lx = arr[o], ly = arr[o + 1], lz = arr[o + 2];
            const wx = me[0] * lx + me[4] * ly + me[8] * lz + me[12];
            const wy = me[1] * lx + me[5] * ly + me[9] * lz + me[13];
            const wz = me[2] * lx + me[6] * ly + me[10] * lz + me[14];
            tmpPt[0] = wx; tmpPt[1] = wy; tmpPt[2] = wz;
            view.project(tmpPt, tmpPx);
            const valid = tmpPx[2] > -1 && tmpPx[2] < 1;
            const x = valid ? tmpPx[0] : NaN;
            const y = valid ? tmpPx[1] : NaN;
            if (prevValid) {
              sampleStepVec(
                prevAt[2 * k], prevAt[2 * k + 1], prevW[3 * k], prevW[3 * k + 1], prevW[3 * k + 2],
                x, y, wx, wy, wz, view, tmpVec,
              );
              steps[(base + k) * 2] = tmpVec[0];
              steps[(base + k) * 2 + 1] = tmpVec[1];
            }
            prevAt[2 * k] = x; prevAt[2 * k + 1] = y;
            prevW[3 * k] = wx; prevW[3 * k + 1] = wy; prevW[3 * k + 2] = wz;
            if (t === 0 && firstAt) {
              firstAt[2 * k] = x; firstAt[2 * k + 1] = y;
              firstW[3 * k] = wx; firstW[3 * k + 1] = wy; firstW[3 * k + 2] = wz;
            }
          }
        }
      }
      if (t === 0) tr.firstDrawn = drawn;
      tr.prevDrawn = drawn;
    }
  }

  function compare(i, a, b, before, after) {
    checked.steps++;
    const doubt = (kind, value, extra = null) => doubts.push({ i, kind, before, after, value, ...extra });
    if (a.state.there !== b.state.there) {
      doubt(b.state.there ? 'APPEARS' : 'DISAPPEARS', 1);
      ways[i].push([0, 0]);
      return;
    }
    if (!b.state.there) { ways[i].push([0, 0]); return; }
    if (a.state.look !== b.state.look) doubt('CHANGES', 1);
    const rootFaded = Math.abs(a.state.opacity - b.state.opacity) > limit('opacityStep');
    if (rootFaded) doubt('FADES', Math.abs(a.state.opacity - b.state.opacity));
    const rootResized = Math.abs(a.state.scale / b.state.scale - 1) > limit('scaleStep');
    if (rootResized) doubt('RESIZES', Math.abs(a.state.scale / b.state.scale - 1));

    // Per-mesh visibility, opacity, add/remove and world scale: any drawn part that vanishes or resizes is caught and named.
    for (const [m, pb] of b.state.partScales) {
      const pa = a.state.partScales.get(m);
      if (!pa) {
        if (pb.drawn) doubt('APPEARS', 1, { mesh: m });
        continue;
      }
      if (pa.drawn !== pb.drawn) {
        doubt(pb.drawn ? 'APPEARS' : 'DISAPPEARS', pb.drawn ? pb.scale : pa.scale, { mesh: m });
      } else if (pb.drawn) {
        if (!rootResized && Math.abs(pa.scale / pb.scale - 1) > limit('scaleStep')) {
          doubt('RESIZES', Math.abs(pa.scale / pb.scale - 1), { mesh: m });
        }
        if (!rootFaded && Math.abs(pa.opacity - pb.opacity) > limit('opacityStep')) {
          doubt('FADES', Math.abs(pa.opacity - pb.opacity), { mesh: m });
        }
      }
    }
    for (const [m, pa] of a.state.partScales) {
      if (!b.state.partScales.has(m) && pa.drawn) doubt('DISAPPEARS', 1, { mesh: m });
    }

    // Componentwise median of all points: a fast hand or spinning rim does not flip the whole object's translation direction.
    let way = [0, 0];
    if (a.roundAt && b.roundAt) {
      const xs = [];
      const ys = [];
      for (let k = 0; k < 5; k++) {
        sampleStepVec(
          a.roundAt[2 * k], a.roundAt[2 * k + 1], a.roundW[3 * k], a.roundW[3 * k + 1], a.roundW[3 * k + 2],
          b.roundAt[2 * k], b.roundAt[2 * k + 1], b.roundW[3 * k], b.roundW[3 * k + 1], b.roundW[3 * k + 2],
          view, tmpVec,
        );
        xs.push(tmpVec[0]);
        ys.push(tmpVec[1]);
      }
      xs.sort((x, y) => x - y);
      ys.sort((x, y) => x - y);
      const mid = Math.floor(xs.length / 2);
      if (xs.length) way = [xs[mid], ys[mid]];
    } else if (a.at.length === b.at.length) {
      const xs = [];
      const ys = [];
      const aPl = a.state.place;
      const bPl = b.state.place;
      for (let k = 0, p = 0; k < a.at.length; k += 2, p += 3) {
        sampleStepVec(
          a.at[k], a.at[k + 1], aPl[p], aPl[p + 1], aPl[p + 2],
          b.at[k], b.at[k + 1], bPl[p], bPl[p + 1], bPl[p + 2],
          view, tmpVec,
        );
        xs.push(tmpVec[0]);
        ys.push(tmpVec[1]);
      }
      xs.sort((x, y) => x - y);
      ys.sort((x, y) => x - y);
      const mid = Math.floor(xs.length / 2);
      if (xs.length) way = [xs[mid], ys[mid]];
    }
    ways[i].push(way);
  }

  for (let t = 0; t < N; t++) {
    const f = frameList[t];
    pose(f);
    names.forEach((_, i) => {
      const state = probe.readers[names[i]]();
      const { at, inside } = state.there ? pictureOf(state, view.project, width, height) : { at: new Float32Array(0), inside: 0 };
      if (inside > 0) {
        checked.inPicture++;
        inPictureByName[i]++;
      }
      recordParts(i, t, state);
      let roundAt = null;
      let roundW = null;
      if (state.there && state.meshes.length === 1) {
        const round = roundAxisForMesh(state.meshes[0]);
        if (round) {
          roundW = new Float32Array(15);
          roundAt = new Float32Array(10);
          writeRoundWorldPoints(state.meshes[0], round, view, roundW);
          for (let k = 0; k < 5; k++) {
            tmpPt[0] = roundW[3 * k]; tmpPt[1] = roundW[3 * k + 1]; tmpPt[2] = roundW[3 * k + 2];
            view.project(tmpPt, tmpPx);
            const valid = tmpPx[2] > -1 && tmpPx[2] < 1;
            roundAt[2 * k] = valid ? tmpPx[0] : NaN;
            roundAt[2 * k + 1] = valid ? tmpPx[1] : NaN;
          }
        }
      }
      const now = { state, at, roundAt, roundW };
      if (was[i]) compare(i, was[i], now, frameList[t - 1], f);
      else first[i] = now;
      was[i] = now;
    });
  }
  if (loop) {
    names.forEach((_, i) => {
      compare(i, was[i], first[i], frameList[N - 1], frameList[0]);
      if (parts) {
        for (const tr of partTracks[i].values()) {
          if (!tr.prevDrawn || !tr.firstDrawn) continue;
          const K = tr.picks.length;
          const base = (N - 1) * K;
          for (let k = 0; k < K; k++) {
            sampleStepVec(
              tr.prevAt[2 * k], tr.prevAt[2 * k + 1], tr.prevW[3 * k], tr.prevW[3 * k + 1], tr.prevW[3 * k + 2],
              tr.firstAt[2 * k], tr.firstAt[2 * k + 1], tr.firstW[3 * k], tr.firstW[3 * k + 1], tr.firstW[3 * k + 2],
              view, tmpVec,
            );
            tr.steps[(base + k) * 2] = tmpVec[0];
            tr.steps[(base + k) * 2 + 1] = tmpVec[1];
          }
        }
      }
    });
  }

  // A jump is a single step or 2-step same-direction pair far beyond non-reversing outer neighbours.
  const jumpLim = limit('jumpShare') * height;
  ways.forEach((w, i) => {
    const n = w.length;
    const at = (q) => (loop ? w[((q % n) + n) % n] : w[q] ?? [0, 0]);
    for (let k = 0; k < n; k++) {
      const [dx, dy] = w[k];
      const way = Math.hypot(dx, dy);
      if (way <= jumpLim) continue;
      const [a0, a1] = at(k - 2), [b0, b1] = at(k - 1), [c0, c1] = at(k + 1), [d0, d1] = at(k + 2);
      let over = way - sameWayMax4(dx, dy, way, a0, a1, b0, b1, c0, c1, d0, d1);
      if (over <= jumpLim && (loop ? n >= 2 : k + 1 < n)) {
        const nextWay = Math.hypot(c0, c1);
        const pairStep = Math.min(way, nextWay);
        if (pairStep > jumpLim && dx * c0 + dy * c1 > 0.5 * way * nextWay) {
          const px = dx + c0, py = dy + c1, pLen = Math.hypot(px, py);
          const [e0, e1] = at(k + 3);
          const pairOver = pairStep - sameWayMax4(px, py, pLen, a0, a1, b0, b1, d0, d1, e0, e1);
          if (pairOver > over) over = pairOver;
        }
      }
      if (over > jumpLim) {
        doubts.push({ i, kind: 'JUMPS', before: frameList[k], after: frameList[(k + 1) % N], value: over });
      }
    }
  });

  // Per-mesh part jumps: any sampled point moving past `partShare * height` (single step or 2-step pair) beyond outer neighbours.
  if (parts) {
    const threshold = limit('partShare') * height;
    for (let i = 0; i < names.length; i++) {
      for (const [m, tr] of partTracks[i]) {
        const { picks, steps, round } = tr;
        const K = picks.length;
        for (let s = 0; s < stepCount; s++) {
          const base = s * K;
          let moved = null;
          let worstOver = 0;
          for (let k = 0; k < K; k++) {
            const idx = (base + k) * 2;
            const dx = steps[idx];
            const dy = steps[idx + 1];
            const step = Math.hypot(dx, dy);
            if (step <= threshold) continue;
            stepVecNeighbor(steps, K, stepCount, s - 2, k, loop, n0);
            stepVecNeighbor(steps, K, stepCount, s - 1, k, loop, n1);
            stepVecNeighbor(steps, K, stepCount, s + 1, k, loop, n2);
            stepVecNeighbor(steps, K, stepCount, s + 2, k, loop, n3);
            let over = step - sameWayMax4(dx, dy, step, n0[0], n0[1], n1[0], n1[1], n2[0], n2[1], n3[0], n3[1]);
            if (over <= threshold && (loop ? stepCount >= 2 : s + 1 < stepCount)) {
              const nextStep = Math.hypot(n2[0], n2[1]);
              const pairStep = Math.min(step, nextStep);
              if (pairStep > threshold && dx * n2[0] + dy * n2[1] > 0.5 * step * nextStep) {
                const px = dx + n2[0], py = dy + n2[1], pLen = Math.hypot(px, py);
                stepVecNeighbor(steps, K, stepCount, s + 3, k, loop, n4);
                const pairOver = pairStep - sameWayMax4(px, py, pLen, n0[0], n0[1], n1[0], n1[1], n3[0], n3[1], n4[0], n4[1]);
                if (pairOver > over) over = pairOver;
              }
            }
            if (over > threshold) {
              if (!moved) moved = [];
              moved.push(picks[k]);
              if (over > worstOver) worstOver = over;
            }
          }
          if (moved) {
            doubts.push({
              i,
              kind: 'PART_JUMPS',
              mesh: m,
              round,
              verts: moved,
              before: frameList[s],
              after: frameList[(s + 1) % N],
              value: worstOver,
            });
          }
        }
      }
    }
  }

  probe.resetFrame();
  const VERB = {
    APPEARS: 'appears',
    DISAPPEARS: 'disappears',
    CHANGES: 'changes its look',
    FADES: 'fades',
    RESIZES: 'changes its size',
    JUMPS: 'jumps',
    PART_JUMPS: 'jumps',
  };
  for (const d of doubts) {
    const name = names[d.i];
    if (d.mesh) {
      const part = meshLabel(d.mesh);
      const verts = d.verts ?? partPicksOf(d.mesh, watch[name]).picks;
      const seenBefore = d.kind === 'APPEARS' ? 0 : partSeen(name, d.mesh, verts, d.before, d.round ?? null);
      const seenAfter = seenBefore > 0 || d.kind === 'DISAPPEARS' ? 0 : partSeen(name, d.mesh, verts, d.after, d.round ?? null);
      const seen = Math.max(seenBefore, seenAfter);
      checked.changes++;
      events.push({ name, part, kind: d.kind, frame: d.after, seen });
      if (seen > 0) {
        violations.push({
          code: `${d.kind}_IN_VIEW`,
          name,
          part,
          frame: d.after,
          value: d.kind === 'PART_JUMPS' ? d.value / height : d.value,
          limit: d.kind === 'PART_JUMPS' ? limit('partShare') : d.kind === 'RESIZES' ? limit('scaleStep') : d.kind === 'FADES' ? limit('opacityStep') : 1e-4,
          message: `${name} (${part}) ${VERB[d.kind]} at frame ${d.after} while in sight`,
        });
      }
      continue;
    }
    const seen = Math.max(d.kind === 'APPEARS' ? 0 : share(name, d.before), d.kind === 'DISAPPEARS' ? 0 : share(name, d.after));
    checked.changes++;
    events.push({ name, kind: d.kind, frame: d.after, seen });
    if (seen > limit('seenShare')) {
      violations.push({
        code: `${d.kind}_IN_VIEW`,
        name,
        frame: d.after,
        value: seen,
        limit: limit('seenShare'),
        message: `${name} ${VERB[d.kind]} at frame ${d.after} while ${(100 * seen).toFixed(0)} percent of it is in sight`,
      });
    }
  }
  checked.rays = probe.counted.rays;

  const away = new Set(mayBeAway ?? []);
  for (let i = 0; i < names.length; i++) {
    if (inPictureByName[i] === 0 && !away.has(names[i])) {
      violations.push({
        code: 'NOTHING_CHECKED',
        name: names[i],
        frame: null,
        value: 0,
        limit: 1,
        message: `${names[i]} was never in the picture`,
      });
    }
  }
  return { ok: violations.length === 0, violations, warnings, checked, events };
}

/**
 * Stretches in which the camera sees nothing of an object, `[[from, to]]` in frames, both included: the times at
 * which it may be exchanged, moved or dressed anew. `every`: distance of the frames that are looked at.
 */
export function findHidden(options, name, { every = 6 } = {}) {
  if (!options.watch?.[name]) throw new RangeError(`Unknown object "${name}"`);
  const probe = createVisibilityProbe({ ...options, watch: { [name]: options.watch[name] }, name: 'findHidden' });
  const frameList = probe.input.frames;
  const out = [];
  let open = null;
  for (let i = 0; i < frameList.length; i += every) {
    const f = frameList[i];
    if (probe.share(name, f) === 0) open ??= f;
    else if (open != null) {
      out.push([open, frameList[i - every]]);
      open = null;
    }
  }
  if (open != null) out.push([open, frameList[frameList.length - 1]]);
  return out;
}
