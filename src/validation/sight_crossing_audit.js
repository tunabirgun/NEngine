/**
 * NEngine Line-of-Sight Crossing Audit (Pure CPU)
 *
 * Detects hands, sleeves and tools of different people that overlap in the camera picture for a
 * quarter of a second or longer while staying physically apart in 3D, so they read as touching or
 * grabbing even though 3D collision checks report zero overlap.
 *
 * Two-pass design:
 *   Pass 1 (every frame): coarse 2D AABB broadphase, lazy triangle projection with near-plane
 *     clipping, and 64x64 min/max depth buffers over shared windows; zero 3D mesh distances or
 *     scene raycasts.
 *   Pass 2 (only lasting stretches >= seconds): applies whole-stretch `allow` (1-frame tolerance),
 *     then poses every third hit plus the nearest-depth hit (plus adjacent handover boundary frames
 *     for dynamic `owner(frame)` tools) to drop whole stretches within `near` in 3D via exact
 *     dual-tree `buildTriBVH` traversal, hidden by a third-party occluder (boxes + BVH before
 *     `createSight`), or beyond perspective `depthRatio` on all visible frames.
 *
 * This check sees drawn meshes, not shaded pixels; it does not promise that no viewer will ever
 * notice a crossing that passes.
 */

import * as T from '../core/three.js';
import { readAuditInput } from './audit_input.js';
import { createSight } from './sight.js';
import { buildTriBVH, distSegmentSegmentSq, rayTriangle, triTriIntersect } from './geometry.js';
import { withChecked } from './proof.js';

/** V: seen in a finished film or demos. E: own estimate. */
export const SIGHT_CROSSING_LIMITS = Object.freeze({
  share: Object.freeze({
    value: 0.10,
    from: 'V: share of the smaller part drawn area that overlaps; catches a hand over a broom head in a finished film without grazing edges',
  }),
  span: Object.freeze({
    value: 3,
    from: 'V: pixels wide and high in the finished picture, not scaled with picture height (a hand is about 19 pixels wide in a wide shot)',
  }),
  seconds: Object.freeze({
    value: 0.25,
    from: 'V: s; catches crossings seen by a viewer (0.27 s and longer) while dropping passes of 0.10 to 0.15 s',
  }),
  gap: Object.freeze({
    value: 2,
    from: 'E: frames bridged across brief raster flicker within one crossing',
  }),
  near: Object.freeze({
    value: 0.08,
    from: 'V: m in space; drops a real handover or close work as a whole (goods came to 0.06 m in a finished film, scissors to 0.03 m near a sleeve in the haircut demo)',
  }),
  depthRatio: Object.freeze({
    value: 2.2,
    from: 'E: far depth over near depth for a perspective camera; above this, size tells the two parts apart',
  }),
  grid: Object.freeze({
    value: 64,
    from: 'E: depth buffer cells per side over the shared window',
  }),
});

const limitOf = (overrides, name) => {
  const ov = overrides?.[name];
  if (ov != null) return typeof ov === 'object' ? ov.value : ov;
  return SIGHT_CROSSING_LIMITS[name].value;
};

// Reusable scratch state for zero-GC inner loops
const _mvMat = new T.Matrix4();
const _invMat = new T.Matrix4();
const _matAB = new T.Matrix4();
const _identMat = new T.Matrix4();
const _rayPoint = new T.Vector3();
const _toCam = { direction: new T.Vector3(), distance: 0 };
const _rayStack = new Int32Array(128);
const _leafTrisA = new Float32Array(72); // up to 8 triangles (buildTriBVH leafSize <= 8)
const _clipOut = new Float32Array(18); // up to 2 clipped triangles (6 vertices * 3)
let _vScreen = new Float32Array(3072);
let _vCam = new Float32Array(3072);

// Reusable binary min-heap for best-first dual-tree BVH distance traversal
let _heapCap = 256;
let _heapA = new Int32Array(_heapCap);
let _heapB = new Int32Array(_heapCap);
let _heapD = new Float64Array(_heapCap);

// Caches keyed by part / geometry (never mutating Three.js's own boundingBox for clipped sleeves)
const _partMeshClips = new WeakMap();
const _clipCache = new WeakMap();
const _bvhCache = new WeakMap();
let _filtTrisA = new Float32Array(256 * 9);
let _filtTrisB = new Float32Array(256 * 9);

function isFigureLike(x) {
  return Boolean(x && typeof x === 'object' && typeof x.applyPose === 'function');
}

function normalizeFiguresArg(raw) {
  if (raw == null) return {};
  if (isFigureLike(raw)) return { [raw.name || 'figure']: raw };
  if (Array.isArray(raw)) {
    const out = {};
    for (let i = 0; i < raw.length; i++) {
      const f = raw[i];
      if (!f || typeof f !== 'object') throw new RangeError('crossingParts: every entry in figures must be a figure');
      const key = f.name || 'figure';
      if (Object.prototype.hasOwnProperty.call(out, key)) {
        throw new RangeError(`crossingParts: two figures share the name "${key}"`);
      }
      out[key] = f;
    }
    return out;
  }
  if (typeof raw === 'object') return raw;
  throw new RangeError('crossingParts: figures must be a figure, a list of figures, or a { name: figure } map');
}

/**
 * Collects the parts checked for visual crossings: per person two hands and two sleeves (from the
 * middle of the upper arm to the hand: the clipped one-piece sleeve mesh when dressed in continuous
 * cloth, otherwise the lower half of the upper arm, elbow and forearm), plus tools. A tool without
 * an owner (`owner == null`) is compared with everybody; `owner` may be a function of the frame
 * number for an object handed over.
 */
export function crossingParts(figures, tools = []) {
  const map = normalizeFiguresArg(figures);
  const parts = [];
  for (const [owner, fig] of Object.entries(map)) {
    if (!fig || !Array.isArray(fig.arms) || fig.arms.length < 2) {
      throw new RangeError(`crossingParts: figure "${owner}" has no arms`);
    }
    const sleeves = (fig.garments?.parts ?? []).filter((m) => m?.name?.endsWith('.sleeve'));
    for (let i = 0; i < 2; i++) {
      const side = i === 0 ? 'R' : 'L';
      const arm = fig.arms[i];
      if (arm?.rig?.root) {
        parts.push({ id: `${owner}.hand${side}`, owner, kind: 'hand', objects: [arm.rig.root] });
      }
      const sleeveObjs = [];
      let meshClips = null;
      if (sleeves.length === 2) {
        sleeveObjs.push(sleeves[i]);
        // Continuous `.sleeve` stores arc-length y = -t from shoulder (0) to wrist (-l1 - l2) in uv.y;
        // count only from middle of upper arm (-0.5 * l1) to hand, matching simple figures.
        if (Number.isFinite(arm?.l1) && arm.l1 > 0) {
          meshClips = new Map([[sleeves[i], { axis: 'uvY', max: -0.5 * arm.l1 }]]);
        }
      } else {
        if (arm?.b) sleeveObjs.push(arm.b);
        if (arm?.joint) sleeveObjs.push(arm.joint);
        if (arm?.a) {
          sleeveObjs.push(arm.a);
          // Simple upper arm spans local y = -0.5 (shoulder) to +0.5 (elbow); keep lower half (y >= 0)
          // so both garment styles count a sleeve from the middle of the upper arm to the hand.
          meshClips = new Map([[arm.a, { axis: 'posY', min: -1e-4 }]]);
        }
      }
      if (sleeveObjs.length) {
        const entry = { id: `${owner}.sleeve${side}`, owner, kind: 'sleeve', objects: sleeveObjs };
        if (meshClips) _partMeshClips.set(entry, meshClips);
        parts.push(entry);
      }
    }
  }
  if (tools) {
    for (let i = 0; i < tools.length; i++) {
      const tool = tools[i];
      const objects = [].concat(tool?.objects ?? tool?.object ?? []).filter(Boolean);
      if (!objects.length) throw new RangeError('crossingParts: each tool needs an object');
      const id = tool.name ?? tool.id ?? objects[0]?.name;
      if (!id) throw new RangeError('crossingParts: each tool needs a name');
      parts.push({
        id,
        owner: tool.owner ?? null,
        kind: tool.kind ?? 'tool',
        objects,
      });
    }
  }
  return parts;
}

/**
 * Builds and caches the filtered/clipped triangle subset (mid-upper-arm to hand) of a sleeve or
 * upper-arm mesh. For continuous `.sleeve` (`axis: 'uvY'`), filters outer-shell triangles by `uv.y`;
 * for simple-figure `arm.a` (`axis: 'posY'`), clips triangles cleanly against local plane `y >= min`
 * so sparse lathe rings (e.g. y = -0.10 to +0.458) still cover the exact lower half of the upper arm.
 */
function getMeshClip(geometry, spec) {
  if (!spec) return null;
  const pos = geometry.attributes.position;
  if (!pos || !pos.count) return null;
  const idx = geometry.index;
  const n = idx ? idx.count : pos.count;
  const isUv = spec.axis === 'uvY';
  const attr = isUv ? geometry.attributes.uv : pos;
  if (!attr) return null;
  const attrVer = attr.version ?? 0;
  const keyVal = isUv ? spec.max : spec.min;
  let cached = _clipCache.get(geometry);
  if (cached && cached.axis === spec.axis && cached.keyVal === keyVal && cached.attrVer === attrVer && cached.n === n) {
    return cached;
  }

  const idxArr = idx ? idx.array : null;

  if (!isUv) {
    // Exact half-space clip against local y >= keyVal (returns synthetic static vertex array `clipPos`)
    const outPos = [];
    const pushTri = (ax, ay, az, bx, by, bz, cx, cy, cz) => {
      outPos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    };
    for (let i = 0; i + 2 < n; i += 3) {
      const i0 = idxArr ? idxArr[i] : i;
      const i1 = idxArr ? idxArr[i + 1] : i + 1;
      const i2 = idxArr ? idxArr[i + 2] : i + 2;
      const ax = pos.getX(i0), ay = pos.getY(i0), az = pos.getZ(i0);
      const bx = pos.getX(i1), by = pos.getY(i1), bz = pos.getZ(i1);
      const cx = pos.getX(i2), cy = pos.getY(i2), cz = pos.getZ(i2);
      const inA = ay >= keyVal ? 1 : 0;
      const inB = by >= keyVal ? 1 : 0;
      const inC = cy >= keyVal ? 1 : 0;
      const nIn = inA + inB + inC;
      if (nIn === 0) continue;
      if (nIn === 3) {
        pushTri(ax, ay, az, bx, by, bz, cx, cy, cz);
      } else if (nIn === 1) {
        let p0x, p0y, p0z, p1x, p1y, p1z, p2x, p2y, p2z;
        if (inA) { p0x = ax; p0y = ay; p0z = az; p1x = bx; p1y = by; p1z = bz; p2x = cx; p2y = cy; p2z = cz; }
        else if (inB) { p0x = bx; p0y = by; p0z = bz; p1x = cx; p1y = cy; p1z = cz; p2x = ax; p2y = ay; p2z = az; }
        else { p0x = cx; p0y = cy; p0z = cz; p1x = ax; p1y = ay; p1z = az; p2x = bx; p2y = by; p2z = bz; }
        const t1 = (keyVal - p0y) / (p1y - p0y);
        const t2 = (keyVal - p0y) / (p2y - p0y);
        pushTri(
          p0x, p0y, p0z,
          p0x + (p1x - p0x) * t1, keyVal, p0z + (p1z - p0z) * t1,
          p0x + (p2x - p0x) * t2, keyVal, p0z + (p2z - p0z) * t2,
        );
      } else {
        let p0x, p0y, p0z, p1x, p1y, p1z, p2x, p2y, p2z;
        if (!inA) { p0x = ax; p0y = ay; p0z = az; p1x = bx; p1y = by; p1z = bz; p2x = cx; p2y = cy; p2z = cz; }
        else if (!inB) { p0x = bx; p0y = by; p0z = bz; p1x = cx; p1y = cy; p1z = cz; p2x = ax; p2y = ay; p2z = az; }
        else { p0x = cx; p0y = cy; p0z = cz; p1x = ax; p1y = ay; p1z = az; p2x = bx; p2y = by; p2z = bz; }
        const t1 = (keyVal - p0y) / (p1y - p0y);
        const t2 = (keyVal - p0y) / (p2y - p0y);
        const q1x = p0x + (p1x - p0x) * t1, q1z = p0z + (p1z - p0z) * t1;
        const q2x = p0x + (p2x - p0x) * t2, q2z = p0z + (p2z - p0z) * t2;
        pushTri(p1x, p1y, p1z, p2x, p2y, p2z, q1x, keyVal, q1z);
        pushTri(p2x, p2y, p2z, q2x, keyVal, q2z, q1x, keyVal, q1z);
      }
    }
    const posArr = Float32Array.from(outPos);
    const vCount = (posArr.length / 3) | 0;
    const indices = new Uint32Array(vCount);
    const verts = new Int32Array(vCount);
    for (let i = 0; i < vCount; i++) { indices[i] = i; verts[i] = i; }
    const clipPosAttr = new T.BufferAttribute(posArr, 3);
    const box = new T.Box3();
    for (let i = 0; i < posArr.length; i += 3) {
      const x = posArr[i], y = posArr[i + 1], z = posArr[i + 2];
      if (x < box.min.x) box.min.x = x; if (x > box.max.x) box.max.x = x;
      if (y < box.min.y) box.min.y = y; if (y > box.max.y) box.max.y = y;
      if (z < box.min.z) box.min.z = z; if (z > box.max.z) box.max.z = z;
    }
    cached = {
      axis: spec.axis,
      keyVal,
      attrVer,
      n,
      clipPos: clipPosAttr,
      indices,
      indexAttr: new T.BufferAttribute(indices, 1),
      verts,
      box,
      boxVer: attrVer,
      bvh: null,
      bvhVer: -1,
    };
    _clipCache.set(geometry, cached);
    return cached;
  }

  const kept = [];
  const used = new Uint8Array(pos.count);
  // Double-walled cloth meshes (e.g. continuous `.sleeve`) duplicate the outer shell's UVs verbatim in
  // the second half of the vertex buffer for an inner shell 2 mm inside; keep only the outer shell.
  let outerLimit = pos.count;
  if ((pos.count & 1) === 0 && pos.count >= 64) {
    const half = pos.count >> 1;
    let uvTwin = true;
    for (let k = 0; k < half; k += 17) {
      if (attr.getX(k) !== attr.getX(k + half) || attr.getY(k) !== attr.getY(k + half)) {
        uvTwin = false;
        break;
      }
    }
    if (uvTwin) outerLimit = half;
  }
  for (let i = 0; i + 2 < n; i += 3) {
    const i0 = idxArr ? idxArr[i] : i;
    const i1 = idxArr ? idxArr[i + 1] : i + 1;
    const i2 = idxArr ? idxArr[i + 2] : i + 2;
    if (i0 >= outerLimit || i1 >= outerLimit || i2 >= outerLimit) continue;
    if (attr.getY(i0) + attr.getY(i1) + attr.getY(i2) <= 3 * keyVal) {
      kept.push(i0, i1, i2);
      used[i0] = 1;
      used[i1] = 1;
      used[i2] = 1;
    }
  }
  const indices = pos.count <= 65535 ? Uint16Array.from(kept) : Uint32Array.from(kept);
  const vList = [];
  for (let i = 0; i < used.length; i++) if (used[i]) vList.push(i);
  cached = {
    axis: spec.axis,
    keyVal,
    attrVer,
    n,
    clipPos: null,
    indices,
    indexAttr: new T.BufferAttribute(indices, 1),
    verts: Int32Array.from(vList),
    box: new T.Box3(),
    boxVer: -1,
    bvh: null,
    bvhVer: -1,
  };
  _clipCache.set(geometry, cached);
  return cached;
}

function ancestorsVisible(o) {
  for (let p = o; p; p = p.parent) if (!p.visible) return false;
  return true;
}

/** Crossing parts are checked whenever drawn (even if `nxNoOcclude` or translucent like glass). */
function isDrawnPartMesh(mesh) {
  const mat = mesh.material;
  if (!mat) return false;
  if (Array.isArray(mat)) {
    for (let i = 0; i < mat.length; i++) {
      const m = mat[i];
      if (m && m.visible !== false && (!m.transparent || (m.opacity ?? 1) > 0.05)) return true;
    }
    return false;
  }
  return mat.visible !== false && (!mat.transparent || (mat.opacity ?? 1) > 0.05);
}

/** Occluder opacity rule matching `createSight` (`covers = 0.5`). */
function isOccluderMesh(mesh) {
  if (mesh.userData?.nxNoOcclude) return false;
  const mat = mesh.material;
  if (!mat) return false;
  if (Array.isArray(mat)) {
    for (let i = 0; i < mat.length; i++) {
      const m = mat[i];
      if (m && m.visible !== false && (!m.transparent || (m.opacity ?? 1) >= 0.5)) return true;
    }
    return false;
  }
  return mat.visible !== false && (!mat.transparent || (mat.opacity ?? 1) >= 0.5);
}

function collectPartMeshesInto(obj, out, dedupe) {
  if (!obj.visible) return;
  if (obj.isMesh && obj.geometry?.attributes?.position?.count && isDrawnPartMesh(obj)) {
    if (!dedupe || !out.includes(obj)) out.push(obj);
  }
  const kids = obj.children;
  for (let i = 0; i < kids.length; i++) collectPartMeshesInto(kids[i], out, dedupe);
}

function refreshPartMeshes(state) {
  const out = state.meshes;
  out.length = 0;
  state.geomReady = false;
  if (state.wBvhs) state.wBvhs.length = 0;
  const objs = state.part.objects;
  const dedupe = objs.length > 1;
  for (let i = 0; i < objs.length; i++) {
    const o = objs[i];
    if (o && ancestorsVisible(o)) collectPartMeshesInto(o, out, dedupe);
  }
  return out.length;
}

function refreshLocalBox(geometry, clip = null) {
  const pos = clip?.clipPos ?? geometry.attributes.position;
  const ver = geometry.attributes.position.version ?? 0;
  if (clip) {
    if (clip.clipPos) return clip.verts.length ? clip.box : null;
    if (clip.boxVer !== ver) {
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      const verts = clip.verts;
      const pArr = !pos.isInterleavedBufferAttribute && pos.itemSize === 3 ? pos.array : null;
      for (let k = 0; k < verts.length; k++) {
        const vi = verts[k];
        let x, y, z;
        if (pArr) {
          const o = vi * 3;
          x = pArr[o]; y = pArr[o + 1]; z = pArr[o + 2];
        } else {
          x = pos.getX(vi); y = pos.getY(vi); z = pos.getZ(vi);
        }
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
      clip.box.min.set(minX, minY, minZ);
      clip.box.max.set(maxX, maxY, maxZ);
      clip.boxVer = ver;
    }
    return clip.verts.length ? clip.box : null;
  }
  if (!geometry.boundingBox || (ver > 0 && geometry.userData._nxScBoxVer !== ver)) {
    if (!pos.isInterleavedBufferAttribute && pos.itemSize === 3) {
      const arr = pos.array;
      const n = pos.count * 3;
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (let i = 0; i < n; i += 3) {
        const x = arr[i], y = arr[i + 1], z = arr[i + 2];
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
      if (!geometry.boundingBox) geometry.boundingBox = new T.Box3();
      geometry.boundingBox.min.set(minX, minY, minZ);
      geometry.boundingBox.max.set(maxX, maxY, maxZ);
    } else {
      geometry.computeBoundingBox();
    }
    geometry.userData._nxScBoxVer = ver;
  }
  return geometry.boundingBox;
}

/** Coarse screen-space AABB from each mesh's refreshed local bounding box. */
function coarseProject(state, camera, width, height) {
  state.inPic = false;
  state.fineDone = false;
  state.fine = false;
  state.tileDone = false;
  state.areaPx2 = -1;
  if (!refreshPartMeshes(state)) return false;

  const near = camera.near ?? 0.05;
  const far = camera.far ?? 1000;
  const ortho = Boolean(camera.isOrthographicCamera);
  const viewMat = camera.matrixWorldInverse;
  const pe = camera.projectionMatrix.elements;
  const p0 = pe[0], p1 = pe[1], p3 = pe[3];
  const p4 = pe[4], p5 = pe[5], p7 = pe[7];
  const p8 = pe[8], p9 = pe[9], p11 = pe[11];
  const p12 = pe[12], p13 = pe[13], p15 = pe[15];
  const halfW = width * 0.5;
  const halfH = height * 0.5;
  const orthoSimple = ortho && p1 === 0 && p4 === 0 && p8 === 0 && p9 === 0;
  const oxScale = p0 * halfW;
  const oxOff = (p12 + 1) * halfW;
  const oyScale = -p5 * halfH;
  const oyOff = (1 - p13) * halfH;

  let sx0 = Infinity, sy0 = Infinity, sx1 = -Infinity, sy1 = -Infinity;
  let anyFront = false;
  let anyBehindNear = false;

  const meshes = state.meshes;
  const meshClips = state.meshClips;
  for (let mi = 0; mi < meshes.length; mi++) {
    const m = meshes[mi];
    const clip = meshClips ? getMeshClip(m.geometry, meshClips.get(m)) : null;
    const box = refreshLocalBox(m.geometry, clip);
    if (!box) continue;
    _mvMat.multiplyMatrices(viewMat, m.matrixWorld);
    const e = _mvMat.elements;
    const minX = box.min.x, minY = box.min.y, minZ = box.min.z;
    const maxX = box.max.x, maxY = box.max.y, maxZ = box.max.z;

    if (orthoSimple) {
      const mx = (minX + maxX) * 0.5, my = (minY + maxY) * 0.5, mz = (minZ + maxZ) * 0.5;
      const hx = (maxX - minX) * 0.5, hy = (maxY - minY) * 0.5, hz = (maxZ - minZ) * 0.5;
      const dMid = -(e[2] * mx + e[6] * my + e[10] * mz + e[14]);
      const dHalf = Math.abs(e[2]) * hx + Math.abs(e[6]) * hy + Math.abs(e[10]) * hz;
      if (dMid + dHalf <= near || dMid - dHalf >= far) continue;
      if (dMid - dHalf <= near) anyBehindNear = true;
      anyFront = true;
      const cxMid = e[0] * mx + e[4] * my + e[8] * mz + e[12];
      const cxHalf = Math.abs(e[0]) * hx + Math.abs(e[4]) * hy + Math.abs(e[8]) * hz;
      const cyMid = e[1] * mx + e[5] * my + e[9] * mz + e[13];
      const cyHalf = Math.abs(e[1]) * hx + Math.abs(e[5]) * hy + Math.abs(e[9]) * hz;
      const px0 = (cxMid - cxHalf) * oxScale + oxOff;
      const px1 = (cxMid + cxHalf) * oxScale + oxOff;
      const pyA = (cyMid - cyHalf) * oyScale + oyOff;
      const pyB = (cyMid + cyHalf) * oyScale + oyOff;
      const loX = px0 < px1 ? px0 : px1;
      const hiX = px0 < px1 ? px1 : px0;
      const loY = pyA < pyB ? pyA : pyB;
      const hiY = pyA < pyB ? pyB : pyA;
      if (loX < sx0) sx0 = loX;
      if (hiX > sx1) sx1 = hiX;
      if (loY < sy0) sy0 = loY;
      if (hiY > sy1) sy1 = hiY;
      continue;
    }

    for (let c = 0; c < 8; c++) {
      const lx = c & 1 ? maxX : minX;
      const ly = c & 2 ? maxY : minY;
      const lz = c & 4 ? maxZ : minZ;
      const cx = e[0] * lx + e[4] * ly + e[8] * lz + e[12];
      const cy = e[1] * lx + e[5] * ly + e[9] * lz + e[13];
      const cz = e[2] * lx + e[6] * ly + e[10] * lz + e[14];
      const depth = -cz;
      if (depth <= near) { anyBehindNear = true; continue; }
      if (depth >= far) continue;
      anyFront = true;
      const clipX = p0 * cx + p4 * cy + p8 * cz + p12;
      const clipY = p1 * cx + p5 * cy + p9 * cz + p13;
      const clipW = p3 * cx + p7 * cy + p11 * cz + p15;
      const invW = Math.abs(clipW) > 1e-9 ? 1 / clipW : 1;
      const px = (clipX * invW + 1) * halfW;
      const py = (1 - clipY * invW) * halfH;
      if (px < sx0) sx0 = px;
      if (px > sx1) sx1 = px;
      if (py < sy0) sy0 = py;
      if (py > sy1) sy1 = py;
    }
  }

  if (!anyFront) return false;
  if (anyBehindNear) {
    // Part straddles the near plane: expand coarse bounds so fine projection clips it accurately
    sx0 = Math.min(sx0, 0);
    sy0 = Math.min(sy0, 0);
    sx1 = Math.max(sx1, width);
    sy1 = Math.max(sy1, height);
  }
  if (sx1 <= 0 || sx0 >= width || sy1 <= 0 || sy0 >= height) return false;

  state.inPic = true;
  state.anyBehindNear = anyBehindNear;
  state.cx0 = sx0;
  state.cy0 = sy0;
  state.cx1 = sx1;
  state.cy1 = sy1;
  return true;
}

/** Clips one camera-space triangle against `depth = -cz >= zClip`; returns 0, 1 or 2 triangles in `_clipOut`. */
function clipTriNear(ax, ay, az, bx, by, bz, cx, cy, cz, zClip) {
  const da = -az - zClip;
  const db = -bz - zClip;
  const dc = -cz - zClip;
  const inA = da >= 0 ? 1 : 0;
  const inB = db >= 0 ? 1 : 0;
  const inC = dc >= 0 ? 1 : 0;
  const nIn = inA + inB + inC;
  if (nIn === 0) return 0;

  if (nIn === 1) {
    // Rotate so `p0` is inside and `p1, p2` are behind near
    let p0x, p0y, p0z, p1x, p1y, p1z, p2x, p2y, p2z;
    if (inA) {
      p0x = ax; p0y = ay; p0z = az; p1x = bx; p1y = by; p1z = bz; p2x = cx; p2y = cy; p2z = cz;
    } else if (inB) {
      p0x = bx; p0y = by; p0z = bz; p1x = cx; p1y = cy; p1z = cz; p2x = ax; p2y = ay; p2z = az;
    } else {
      p0x = cx; p0y = cy; p0z = cz; p1x = ax; p1y = ay; p1z = az; p2x = bx; p2y = by; p2z = bz;
    }
    const t1 = (-zClip - p0z) / (p1z - p0z);
    const t2 = (-zClip - p0z) / (p2z - p0z);
    _clipOut[0] = p0x; _clipOut[1] = p0y; _clipOut[2] = p0z;
    _clipOut[3] = p0x + (p1x - p0x) * t1; _clipOut[4] = p0y + (p1y - p0y) * t1; _clipOut[5] = -zClip;
    _clipOut[6] = p0x + (p2x - p0x) * t2; _clipOut[7] = p0y + (p2y - p0y) * t2; _clipOut[8] = -zClip;
    return 1;
  }

  // nIn === 2: rotate so `p0` is behind near and `p1, p2` are inside
  let p0x, p0y, p0z, p1x, p1y, p1z, p2x, p2y, p2z;
  if (!inA) {
    p0x = ax; p0y = ay; p0z = az; p1x = bx; p1y = by; p1z = bz; p2x = cx; p2y = cy; p2z = cz;
  } else if (!inB) {
    p0x = bx; p0y = by; p0z = bz; p1x = cx; p1y = cy; p1z = cz; p2x = ax; p2y = ay; p2z = az;
  } else {
    p0x = cx; p0y = cy; p0z = cz; p1x = ax; p1y = ay; p1z = az; p2x = bx; p2y = by; p2z = bz;
  }
  const t1 = (-zClip - p0z) / (p1z - p0z);
  const t2 = (-zClip - p0z) / (p2z - p0z);
  const q1x = p0x + (p1x - p0x) * t1, q1y = p0y + (p1y - p0y) * t1;
  const q2x = p0x + (p2x - p0x) * t2, q2y = p0y + (p2y - p0y) * t2;
  _clipOut[0] = p1x; _clipOut[1] = p1y; _clipOut[2] = p1z;
  _clipOut[3] = p2x; _clipOut[4] = p2y; _clipOut[5] = p2z;
  _clipOut[6] = q1x; _clipOut[7] = q1y; _clipOut[8] = -zClip;
  _clipOut[9] = p2x; _clipOut[10] = p2y; _clipOut[11] = p2z;
  _clipOut[12] = q2x; _clipOut[13] = q2y; _clipOut[14] = -zClip;
  _clipOut[15] = q1x; _clipOut[16] = q1y; _clipOut[17] = -zClip;
  return 2;
}

/**
 * Lazily projects all triangles of a part once per frame, clipping triangles that straddle `near`.
 * Pass 1 culls backfaces on single-sided positive-det meshes (`includeBack = false`) to halve triangle
 * counts; Pass 2 surface-gap measurement requests `includeBack = true` so `zMaxBuf` sees back faces.
 */
function projectFine(state, camera, width, height, includeBack = false) {
  if (state.fineDone && (!includeBack || state.fineHasBack)) return state.fine;
  state.fineDone = true;
  state.fineHasBack = includeBack;

  const meshes = state.meshes;
  const meshClips = state.meshClips;
  let triTotal = 0;
  for (let mi = 0; mi < meshes.length; mi++) {
    const m = meshes[mi];
    const g = m.geometry;
    const clip = meshClips ? getMeshClip(g, meshClips.get(m)) : null;
    triTotal += clip ? ((clip.indices.length / 3) | 0) : (((g.index ? g.index.count : g.attributes.position.count) / 3) | 0);
  }
  if (!triTotal) { state.fine = false; return false; }

  const ensureScreen = (need) => {
    if (state.screen.length < need) {
      const next = new Float32Array(Math.max(need, state.screen.length * 2));
      next.set(state.screen);
      state.screen = next;
    }
    return state.screen;
  };
  let screen = ensureScreen(triTotal * 9);

  const near = camera.near ?? 0.05;
  const zClip = near + 1e-4;
  const far = camera.far ?? 1000;
  const viewMat = camera.matrixWorldInverse;
  const pe = camera.projectionMatrix.elements;
  const p0 = pe[0], p1 = pe[1], p3 = pe[3];
  const p4 = pe[4], p5 = pe[5], p7 = pe[7];
  const p8 = pe[8], p9 = pe[9], p11 = pe[11];
  const p12 = pe[12], p13 = pe[13], p15 = pe[15];
  const halfW = width * 0.5;
  const halfH = height * 0.5;
  const orthoSimple = Boolean(camera.isOrthographicCamera) && p1 === 0 && p4 === 0 && p8 === 0 && p9 === 0;
  const oxScale = p0 * halfW;
  const oxOff = (p12 + 1) * halfW;
  const oyScale = -p5 * halfH;
  const oyOff = (1 - p13) * halfH;

  let count = 0;
  let sx0 = Infinity, sy0 = Infinity, sx1 = -Infinity, sy1 = -Infinity;

  const pushCamTri = (ax, ay, az, bx, by, bz, cx, cy, cz) => {
    screen = ensureScreen((count + 1) * 9);
    const off = count * 9;
    const pts = [ax, ay, az, bx, by, bz, cx, cy, cz];
    for (let k = 0; k < 3; k++) {
      const vx = pts[k * 3], vy = pts[k * 3 + 1], vz = pts[k * 3 + 2];
      const clipX = p0 * vx + p4 * vy + p8 * vz + p12;
      const clipY = p1 * vx + p5 * vy + p9 * vz + p13;
      const clipW = p3 * vx + p7 * vy + p11 * vz + p15;
      const invW = Math.abs(clipW) > 1e-9 ? 1 / clipW : 1;
      const px = (clipX * invW + 1) * halfW;
      const py = (1 - clipY * invW) * halfH;
      screen[off + k * 3] = px;
      screen[off + k * 3 + 1] = py;
      screen[off + k * 3 + 2] = -vz;
      if (px < sx0) sx0 = px; if (px > sx1) sx1 = px;
      if (py < sy0) sy0 = py; if (py > sy1) sy1 = py;
    }
    count++;
  };

  for (let mi = 0; mi < meshes.length; mi++) {
    const m = meshes[mi];
    const g = m.geometry;
    const clip = meshClips ? getMeshClip(g, meshClips.get(m)) : null;
    const pos = clip?.clipPos ?? g.attributes.position;
    const vCount = pos.count;
    if (_vScreen.length < vCount * 3) _vScreen = new Float32Array(vCount * 3);
    if (_vCam.length < vCount * 3) _vCam = new Float32Array(vCount * 3);

    // Backface cull single-sided positive-det meshes when `includeBack` is false (Y-down screen: FrontSide => area < 0)
    let cullMode = 0;
    if (!includeBack && m.material && !Array.isArray(m.material)) {
      const side = m.material.side;
      if (side !== T.DoubleSide && m.matrixWorld.determinant() > 0) {
        cullMode = side === T.FrontSide ? 1 : 2;
      }
    }

    _mvMat.multiplyMatrices(viewMat, m.matrixWorld);
    const e = _mvMat.elements;
    const e0 = e[0], e1 = e[1], e2 = e[2];
    const e4 = e[4], e5 = e[5], e6 = e[6];
    const e8 = e[8], e9 = e[9], e10 = e[10];
    const e12 = e[12], e13 = e[13], e14 = e[14];
    const pArr = !pos.isInterleavedBufferAttribute && pos.itemSize === 3 ? pos.array : null;

    const verts = clip ? clip.verts : null;
    const loopLen = verts ? verts.length : vCount;
    for (let k = 0; k < loopLen; k++) {
      const vi = verts ? verts[k] : k;
      let lx, ly, lz;
      if (pArr) {
        const po = vi * 3;
        lx = pArr[po]; ly = pArr[po + 1]; lz = pArr[po + 2];
      } else {
        lx = pos.getX(vi); ly = pos.getY(vi); lz = pos.getZ(vi);
      }
      const cx = e0 * lx + e4 * ly + e8 * lz + e12;
      const cy = e1 * lx + e5 * ly + e9 * lz + e13;
      const cz = e2 * lx + e6 * ly + e10 * lz + e14;
      const vo = vi * 3;
      _vCam[vo] = cx; _vCam[vo + 1] = cy; _vCam[vo + 2] = cz;
      const depth = -cz;
      if (depth <= near) { _vScreen[vo + 2] = -1; continue; }
      if (depth >= far) { _vScreen[vo + 2] = -2; continue; }
      if (orthoSimple) {
        _vScreen[vo] = cx * oxScale + oxOff;
        _vScreen[vo + 1] = cy * oyScale + oyOff;
      } else {
        const clipX = p0 * cx + p4 * cy + p8 * cz + p12;
        const clipY = p1 * cx + p5 * cy + p9 * cz + p13;
        const clipW = p3 * cx + p7 * cy + p11 * cz + p15;
        const invW = Math.abs(clipW) > 1e-9 ? 1 / clipW : 1;
        _vScreen[vo] = (clipX * invW + 1) * halfW;
        _vScreen[vo + 1] = (1 - clipY * invW) * halfH;
      }
      _vScreen[vo + 2] = depth;
    }

    const idxArr = clip ? clip.indices : (g.index ? g.index.array : null);
    const n = clip ? clip.indices.length : (g.index ? g.index.count : vCount);
    for (let i = 0; i + 2 < n; i += 3) {
      const o0 = (idxArr ? idxArr[i] : i) * 3;
      const o1 = (idxArr ? idxArr[i + 1] : i + 1) * 3;
      const o2 = (idxArr ? idxArr[i + 2] : i + 2) * 3;
      const d0 = _vScreen[o0 + 2];
      const d1 = _vScreen[o1 + 2];
      const d2 = _vScreen[o2 + 2];
      if (d0 === -2 || d1 === -2 || d2 === -2) continue;

      if (d0 > 0 && d1 > 0 && d2 > 0) {
        const x0 = _vScreen[o0], y0 = _vScreen[o0 + 1];
        const x1 = _vScreen[o1], y1 = _vScreen[o1 + 1];
        const x2 = _vScreen[o2], y2 = _vScreen[o2 + 1];
        if (cullMode !== 0) {
          const area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
          if (cullMode === 1 ? area >= -1e-7 : area <= 1e-7) continue;
        }
        const off = count * 9;
        if (off + 9 > screen.length) screen = ensureScreen(off + 9);
        screen[off] = x0; screen[off + 1] = y0; screen[off + 2] = d0;
        screen[off + 3] = x1; screen[off + 4] = y1; screen[off + 5] = d1;
        screen[off + 6] = x2; screen[off + 7] = y2; screen[off + 8] = d2;
        if (x0 < sx0) sx0 = x0; if (x0 > sx1) sx1 = x0;
        if (y0 < sy0) sy0 = y0; if (y0 > sy1) sy1 = y0;
        if (x1 < sx0) sx0 = x1; if (x1 > sx1) sx1 = x1;
        if (y1 < sy0) sy0 = y1; if (y1 > sy1) sy1 = y1;
        if (x2 < sx0) sx0 = x2; if (x2 > sx1) sx1 = x2;
        if (y2 < sy0) sy0 = y2; if (y2 > sy1) sy1 = y2;
        count++;
      } else if (d0 > 0 || d1 > 0 || d2 > 0) {
        const nt = clipTriNear(
          _vCam[o0], _vCam[o0 + 1], _vCam[o0 + 2],
          _vCam[o1], _vCam[o1 + 1], _vCam[o1 + 2],
          _vCam[o2], _vCam[o2 + 1], _vCam[o2 + 2],
          zClip,
        );
        for (let t = 0; t < nt; t++) {
          const co = t * 9;
          pushCamTri(
            _clipOut[co], _clipOut[co + 1], _clipOut[co + 2],
            _clipOut[co + 3], _clipOut[co + 4], _clipOut[co + 5],
            _clipOut[co + 6], _clipOut[co + 7], _clipOut[co + 8],
          );
        }
      }
    }
  }

  state.triCount = count;
  state.sx0 = sx0;
  state.sy0 = sy0;
  state.sx1 = sx1;
  state.sy1 = sy1;
  state.fine = count > 0;
  return state.fine;
}

/**
 * Rasterizes projected triangles into a `wCells x hCells` depth buffer over `[x0, y0, x1, y1]`.
 * Depth is metres along the line of sight; perspective cameras interpolate `1 / depth`.
 * When `zMaxBuf` is provided, tracks both nearest (`zMinBuf`) and farthest (`zMaxBuf`) surfaces
 * per cell so surface-to-surface sight-line gaps exclude the front object's thickness.
 */
function rasterDepth(state, x0, y0, x1, y1, wCells, hCells, perspective, zMinBuf, zMaxBuf = null) {
  const totalCells = wCells * hCells;
  zMinBuf.fill(Infinity, 0, totalCells);
  if (zMaxBuf) zMaxBuf.fill(-Infinity, 0, totalCells);
  const w = x1 - x0;
  const h = y1 - y0;
  if (!(w > 0 && h > 0)) return 0;
  const invCw = wCells / w;
  const invCh = hCells / h;
  const s = state.screen;
  const n = state.triCount * 9;
  const maxXCell = wCells - 1;
  const maxYCell = hCells - 1;
  let covered = 0;

  for (let i = 0; i < n; i += 9) {
    const sx0 = s[i], sx1 = s[i + 3], sx2 = s[i + 6];
    if ((sx0 < x0 && sx1 < x0 && sx2 < x0) || (sx0 > x1 && sx1 > x1 && sx2 > x1)) continue;
    const sy0 = s[i + 1], sy1 = s[i + 4], sy2 = s[i + 7];
    if ((sy0 < y0 && sy1 < y0 && sy2 < y0) || (sy0 > y1 && sy1 > y1 && sy2 > y1)) continue;

    const ax = (sx0 - x0) * invCw;
    const ay = (sy0 - y0) * invCh;
    const ad = s[i + 2];
    const bx = (sx1 - x0) * invCw;
    const by = (sy1 - y0) * invCh;
    const bd = s[i + 5];
    const cx = (sx2 - x0) * invCw;
    const cy = (sy2 - y0) * invCh;
    const cd = s[i + 8];

    const minX = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 0.5));
    const maxX = Math.min(maxXCell, Math.floor(Math.max(ax, bx, cx) - 0.5));
    if (minX > maxX) continue;
    const minY = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5));
    const maxY = Math.min(maxYCell, Math.floor(Math.max(ay, by, cy) - 0.5));
    if (minY > maxY) continue;

    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (area > -1e-9 && area < 1e-9) continue;
    const invArea = 1 / area;

    if (minX === maxX && minY === maxY) {
      const px = minX + 0.5;
      const py = minY + 0.5;
      const w0 = ((cx - bx) * (py - by) - (cy - by) * (px - bx)) * invArea;
      if (w0 < -1e-9) continue;
      const w1 = ((ax - cx) * (py - cy) - (ay - cy) * (px - cx)) * invArea;
      if (w1 < -1e-9) continue;
      const w2 = 1 - w0 - w1;
      if (w2 < -1e-9) continue;
      const d = perspective ? 1 / (w0 / ad + w1 / bd + w2 / cd) : (w0 * ad + w1 * bd + w2 * cd);
      const idx = minY * wCells + minX;
      if (zMinBuf[idx] === Infinity) covered++;
      if (d < zMinBuf[idx]) zMinBuf[idx] = d;
      if (zMaxBuf && d > zMaxBuf[idx]) zMaxBuf[idx] = d;
      continue;
    }

    const ia = perspective ? 1 / ad : ad;
    const ib = perspective ? 1 / bd : bd;
    const ic = perspective ? 1 / cd : cd;

    const dw0x = -(cy - by) * invArea;
    const dw0y = (cx - bx) * invArea;
    const dw1x = -(ay - cy) * invArea;
    const dw1y = (ax - cx) * invArea;
    const dw2x = -(by - ay) * invArea;
    const dw2y = (bx - ax) * invArea;

    const px0 = minX + 0.5;
    const py0 = minY + 0.5;
    let w0Row = ((cx - bx) * (py0 - by) - (cy - by) * (px0 - bx)) * invArea;
    let w1Row = ((ax - cx) * (py0 - cy) - (ay - cy) * (px0 - cx)) * invArea;
    let w2Row = ((bx - ax) * (py0 - ay) - (by - ay) * (px0 - ax)) * invArea;

    for (let gy = minY; gy <= maxY; gy++) {
      let w0 = w0Row;
      let w1 = w1Row;
      let w2 = w2Row;
      const row = gy * wCells;
      for (let gx = minX; gx <= maxX; gx++) {
        if (w0 >= -1e-9 && w1 >= -1e-9 && w2 >= -1e-9) {
          const interp = w0 * ia + w1 * ib + w2 * ic;
          const d = perspective ? 1 / interp : interp;
          const idx = row + gx;
          if (zMinBuf[idx] === Infinity) covered++;
          if (d < zMinBuf[idx]) zMinBuf[idx] = d;
          if (zMaxBuf && d > zMaxBuf[idx]) zMaxBuf[idx] = d;
        }
        w0 += dw0x;
        w1 += dw1x;
        w2 += dw2x;
      }
      w0Row += dw0y;
      w1Row += dw1y;
      w2Row += dw2y;
    }
  }
  return covered;
}

/** Rasterizes a part ONCE per frame into a rectangular pixel-fitted min-depth tile and computes `areaPx2`. */
function ensurePartTile(state, width, height, grid, perspective) {
  if (state.tileDone) return state.areaPx2 > 0;
  state.tileDone = true;
  const x0 = Math.max(0, state.sx0);
  const y0 = Math.max(0, state.sy0);
  const x1 = Math.min(width, state.sx1);
  const y1 = Math.min(height, state.sy1);
  state.tileX0 = x0;
  state.tileY0 = y0;
  state.tileX1 = x1;
  state.tileY1 = y1;
  if (!(x1 > x0 && y1 > y0)) {
    state.areaPx2 = 0;
    return false;
  }
  const tw = Math.min(grid, Math.max(16, Math.ceil(x1 - x0)));
  const th = Math.min(grid, Math.max(16, Math.ceil(y1 - y0)));
  state.tileW = tw;
  state.tileH = th;
  const n = tw * th;
  if (!state.tileMin || state.tileMin.length < n) {
    state.tileMin = new Float32Array(n);
  }
  const cnt = rasterDepth(state, x0, y0, x1, y1, tw, th, perspective, state.tileMin, null);
  state.areaPx2 = cnt * ((x1 - x0) / tw) * ((y1 - y0) / th);
  return cnt > 0;
}

/** Fast check whether any occupied cell of `state`'s cached tile (padded by 1 cell) meets `[ix0, iy0, ix1, iy1]`. */
function tileOverlapsWindow(state, ix0, iy0, ix1, iy1) {
  const bw = state.tileX1 - state.tileX0;
  const bh = state.tileY1 - state.tileY0;
  if (!(bw > 0 && bh > 0)) return false;
  const tw = state.tileW, th = state.tileH;
  const c0 = Math.max(0, Math.floor(((ix0 - state.tileX0) / bw) * tw) - 1);
  const c1 = Math.min(tw - 1, Math.floor(((ix1 - state.tileX0) / bw) * tw) + 1);
  const r0 = Math.max(0, Math.floor(((iy0 - state.tileY0) / bh) * th) - 1);
  const r1 = Math.min(th - 1, Math.floor(((iy1 - state.tileY0) / bh) * th) + 1);
  const tMin = state.tileMin;
  for (let r = r0; r <= r1; r++) {
    const off = r * tw;
    for (let c = c0; c <= c1; c++) {
      if (tMin[off + c] !== Infinity) return true;
    }
  }
  return false;
}

function canReusePartTile(state, iw, ih, minSpan) {
  const bw = state.tileX1 - state.tileX0;
  const bh = state.tileY1 - state.tileY0;
  const okX = bw <= 2.0 * iw || (iw >= minSpan && bw <= 2.0 * state.tileW);
  const okY = bh <= 2.0 * ih || (ih >= minSpan && bh <= 2.0 * state.tileH);
  return okX && okY;
}

/** Checks whether a part's meshes, transforms, vertex data and camera match the cached tile. */
function partTileStillValid(state, camMatEl) {
  if (!state.cacheValid || state.meshes.length !== state.cacheMeshCount) return false;
  const ce = state.cacheCam;
  for (let i = 0; i < 16; i++) if (ce[i] !== camMatEl[i]) return false;
  const meshes = state.meshes;
  const cMeshes = state.cacheMeshes;
  const cMats = state.cacheMats;
  const cVers = state.cacheVers;
  for (let mi = 0; mi < meshes.length; mi++) {
    const m = meshes[mi];
    if (m !== cMeshes[mi]) return false;
    const e = m.matrixWorld.elements;
    const off = mi * 16;
    for (let k = 0; k < 16; k++) if (cMats[off + k] !== e[k]) return false;
    const ver = m.geometry.attributes.position.version ?? 0;
    if (ver !== cVers[mi]) {
      // Single-mesh cloth parts can bump `position.version` even when that limb stayed still;
      // verify exact vertex bit-equality before discarding the cached tile.
      if (meshes.length !== 1 || !state.cacheVerts) return false;
      const g = m.geometry;
      const clip = state.meshClips ? getMeshClip(g, state.meshClips.get(m)) : null;
      const pos = clip?.clipPos ?? g.attributes.position;
      if (pos.isInterleavedBufferAttribute || pos.itemSize !== 3) return false;
      const pArr = pos.array;
      const cv = state.cacheVerts;
      const verts = clip ? clip.verts : null;
      if (verts) {
        if (cv.length !== verts.length * 3) return false;
        for (let k = 0; k < verts.length; k++) {
          const po = verts[k] * 3;
          const co = k * 3;
          if (cv[co] !== pArr[po] || cv[co + 1] !== pArr[po + 1] || cv[co + 2] !== pArr[po + 2]) {
            state.movedStreak = (state.movedStreak ?? 0) + 1;
            return false;
          }
        }
      } else {
        const len = pos.count * 3;
        if (cv.length !== len) return false;
        for (let k = 0; k < len; k++) {
          if (cv[k] !== pArr[k]) {
            state.movedStreak = (state.movedStreak ?? 0) + 1;
            return false;
          }
        }
      }
      cVers[mi] = ver;
    }
  }
  state.movedStreak = 0;
  return true;
}

function savePartTileCache(state, camMatEl) {
  const meshes = state.meshes;
  const n = meshes.length;
  if (!state.cacheCam) state.cacheCam = new Float64Array(16);
  for (let i = 0; i < 16; i++) state.cacheCam[i] = camMatEl[i];
  if (!state.cacheMeshes || state.cacheMeshes.length < n) {
    state.cacheMeshes = new Array(n);
    state.cacheVers = new Int32Array(n);
    state.cacheMats = new Float64Array(n * 16);
  }
  state.cacheMeshCount = n;
  for (let mi = 0; mi < n; mi++) {
    const m = meshes[mi];
    state.cacheMeshes[mi] = m;
    state.cacheVers[mi] = m.geometry.attributes.position.version ?? 0;
    const e = m.matrixWorld.elements;
    const off = mi * 16;
    for (let k = 0; k < 16; k++) state.cacheMats[off + k] = e[k];
  }
  if (n === 1 && state.cacheVers[0] > 0 && ((state.movedStreak ?? 0) < 2 || ((state.movedStreak ?? 0) & 15) === 0)) {
    const m = meshes[0];
    const g = m.geometry;
    const clip = state.meshClips ? getMeshClip(g, state.meshClips.get(m)) : null;
    const pos = clip?.clipPos ?? g.attributes.position;
    if (!pos.isInterleavedBufferAttribute && pos.itemSize === 3) {
      const pArr = pos.array;
      const verts = clip ? clip.verts : null;
      const need = (verts ? verts.length : pos.count) * 3;
      if (!state.cacheVerts || state.cacheVerts.length !== need) state.cacheVerts = new Float32Array(need);
      const cv = state.cacheVerts;
      if (verts) {
        for (let k = 0; k < verts.length; k++) {
          const po = verts[k] * 3;
          const co = k * 3;
          cv[co] = pArr[po]; cv[co + 1] = pArr[po + 1]; cv[co + 2] = pArr[po + 2];
        }
      } else {
        cv.set(pArr.subarray(0, need));
      }
    } else {
      state.cacheVerts = null;
    }
  } else {
    state.cacheVerts = null;
  }
  state.cacheAreaPx2 = state.areaPx2;
  state.cacheGen = (state.cacheGen ?? 0) + 1;
  state.cacheValid = true;
}

/** Monomorphic hot-path rasterizer for dense FrontSide indexed meshes (zero branch bloat inside V8 loop). */
function rasterDenseIndexedFront(vs, idxArr, n, tw, th, zMinBuf, perspective) {
  const maxXCell = tw - 1;
  const maxYCell = th - 1;
  let covered = 0;
  if (!perspective) {
    for (let i = 0; i + 2 < n; i += 3) {
      const o0 = idxArr[i] * 3;
      const o1 = idxArr[i + 1] * 3;
      const o2 = idxArr[i + 2] * 3;
      const ax = vs[o0], bx = vs[o1], cx = vs[o2];
      const ay = vs[o0 + 1], by = vs[o1 + 1], cy = vs[o2 + 1];
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (area >= -1e-9) continue;

      const loX = ax < bx ? (ax < cx ? ax : cx) : (bx < cx ? bx : cx);
      if (loX > maxXCell) continue;
      const hiX = ax > bx ? (ax > cx ? ax : cx) : (bx > cx ? bx : cx);
      if (hiX < 0) continue;
      const minX = loX <= 0 ? 0 : Math.ceil(loX);
      const maxX = hiX >= maxXCell ? maxXCell : Math.floor(hiX);
      if (minX > maxX) continue;

      const loY = ay < by ? (ay < cy ? ay : cy) : (by < cy ? by : cy);
      if (loY > maxYCell) continue;
      const hiY = ay > by ? (ay > cy ? ay : cy) : (by > cy ? by : cy);
      if (hiY < 0) continue;
      const minY = loY <= 0 ? 0 : Math.ceil(loY);
      const maxY = hiY >= maxYCell ? maxYCell : Math.floor(hiY);
      if (minY > maxY) continue;

      const ad = vs[o0 + 2], bd = vs[o1 + 2], cd = vs[o2 + 2];
      if (minX === maxX && minY === maxY) {
        const d = ad < bd ? (ad < cd ? ad : cd) : (bd < cd ? bd : cd);
        const idx = minY * tw + minX;
        if (zMinBuf[idx] === Infinity) covered++;
        if (d < zMinBuf[idx]) zMinBuf[idx] = d;
        continue;
      }

      const invArea = 1 / area;
      const dw0x = -(cy - by) * invArea, dw0y = (cx - bx) * invArea;
      const dw1x = -(ay - cy) * invArea, dw1y = (ax - cx) * invArea;
      const dw2x = -(by - ay) * invArea, dw2y = (bx - ax) * invArea;
      let w0Row = ((cx - bx) * (minY - by) - (cy - by) * (minX - bx)) * invArea;
      let w1Row = ((ax - cx) * (minY - cy) - (ay - cy) * (minX - cx)) * invArea;
      let w2Row = ((bx - ax) * (minY - ay) - (by - ay) * (minX - ax)) * invArea;

      for (let gy = minY; gy <= maxY; gy++) {
        let w0 = w0Row, w1 = w1Row, w2 = w2Row;
        const row = gy * tw;
        for (let gx = minX; gx <= maxX; gx++) {
          if (w0 >= -1e-9 && w1 >= -1e-9 && w2 >= -1e-9) {
            const d = w0 * ad + w1 * bd + w2 * cd;
            const idx = row + gx;
            if (zMinBuf[idx] === Infinity) covered++;
            if (d < zMinBuf[idx]) zMinBuf[idx] = d;
          }
          w0 += dw0x; w1 += dw1x; w2 += dw2x;
        }
        w0Row += dw0y; w1Row += dw1y; w2Row += dw2y;
      }
    }
    return covered;
  }

  for (let i = 0; i + 2 < n; i += 3) {
    const o0 = idxArr[i] * 3;
    const o1 = idxArr[i + 1] * 3;
    const o2 = idxArr[i + 2] * 3;
    const ax = vs[o0], bx = vs[o1], cx = vs[o2];
    const ay = vs[o0 + 1], by = vs[o1 + 1], cy = vs[o2 + 1];
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (area >= -1e-9) continue;

    const loX = ax < bx ? (ax < cx ? ax : cx) : (bx < cx ? bx : cx);
    if (loX > maxXCell) continue;
    const hiX = ax > bx ? (ax > cx ? ax : cx) : (bx > cx ? bx : cx);
    if (hiX < 0) continue;
    const minX = loX <= 0 ? 0 : Math.ceil(loX);
    const maxX = hiX >= maxXCell ? maxXCell : Math.floor(hiX);
    if (minX > maxX) continue;

    const loY = ay < by ? (ay < cy ? ay : cy) : (by < cy ? by : cy);
    if (loY > maxYCell) continue;
    const hiY = ay > by ? (ay > cy ? ay : cy) : (by > cy ? by : cy);
    if (hiY < 0) continue;
    const minY = loY <= 0 ? 0 : Math.ceil(loY);
    const maxY = hiY >= maxYCell ? maxYCell : Math.floor(hiY);
    if (minY > maxY) continue;

    const ad = vs[o0 + 2], bd = vs[o1 + 2], cd = vs[o2 + 2];
    if (minX === maxX && minY === maxY) {
      const d = ad < bd ? (ad < cd ? ad : cd) : (bd < cd ? bd : cd);
      const idx = minY * tw + minX;
      if (zMinBuf[idx] === Infinity) covered++;
      if (d < zMinBuf[idx]) zMinBuf[idx] = d;
      continue;
    }

    const invArea = 1 / area;
    const ia = 1 / ad, ib = 1 / bd, ic = 1 / cd;
    const dw0x = -(cy - by) * invArea, dw0y = (cx - bx) * invArea;
    const dw1x = -(ay - cy) * invArea, dw1y = (ax - cx) * invArea;
    const dw2x = -(by - ay) * invArea, dw2y = (bx - ax) * invArea;
    let w0Row = ((cx - bx) * (minY - by) - (cy - by) * (minX - bx)) * invArea;
    let w1Row = ((ax - cx) * (minY - cy) - (ay - cy) * (minX - cx)) * invArea;
    let w2Row = ((bx - ax) * (minY - ay) - (by - ay) * (minX - ax)) * invArea;

    for (let gy = minY; gy <= maxY; gy++) {
      let w0 = w0Row, w1 = w1Row, w2 = w2Row;
      const row = gy * tw;
      for (let gx = minX; gx <= maxX; gx++) {
        if (w0 >= -1e-9 && w1 >= -1e-9 && w2 >= -1e-9) {
          const d = 1 / (w0 * ia + w1 * ib + w2 * ic);
          const idx = row + gx;
          if (zMinBuf[idx] === Infinity) covered++;
          if (d < zMinBuf[idx]) zMinBuf[idx] = d;
        }
        w0 += dw0x; w1 += dw1x; w2 += dw2x;
      }
      w0Row += dw0y; w1Row += dw1y; w2Row += dw2y;
    }
  }
  return covered;
}

/**
 * Fused Pass-1 projection + direct min-depth tile rasterizer (zero `state.screen` copy).
 * Supports both single-mesh parts (hands/sleeves/tools) and multi-mesh parts (articulated hands).
 * Falls back to `projectFine` + `ensurePartTile` only when any vertex is behind `camera.near`.
 */
function ensurePartTileFast(state, camera, camMatEl, width, height, grid, perspective) {
  if (state.tileDone) return state.areaPx2 > 0;
  if (partTileStillValid(state, camMatEl)) {
    state.tileDone = true;
    state.fineDone = false;
    state.fine = state.cacheAreaPx2 > 0;
    state.areaPx2 = state.cacheAreaPx2;
    return state.areaPx2 > 0;
  }
  const meshes = state.meshes;
  if (state.anyBehindNear || meshes.length === 0) {
    if (!projectFine(state, camera, width, height, false)) {
      state.tileDone = true;
      state.areaPx2 = 0;
      return false;
    }
    const ok = ensurePartTile(state, width, height, grid, perspective);
    if (ok) savePartTileCache(state, camMatEl);
    return ok;
  }

  state.tileDone = true;
  state.fineDone = false;
  const multi = meshes.length > 1;
  const near = camera.near ?? 0.05;
  const far = camera.far ?? 1000;
  const pe = camera.projectionMatrix.elements;
  const p0 = pe[0], p1 = pe[1], p3 = pe[3];
  const p4 = pe[4], p5 = pe[5], p7 = pe[7];
  const p8 = pe[8], p9 = pe[9], p11 = pe[11];
  const p12 = pe[12], p13 = pe[13], p15 = pe[15];
  const halfW = width * 0.5;
  const halfH = height * 0.5;
  const orthoSimple = !perspective && p1 === 0 && p4 === 0 && p8 === 0 && p9 === 0;
  const oxScale = p0 * halfW, oxOff = (p12 + 1) * halfW;
  const oyScale = -p5 * halfH, oyOff = (1 - p13) * halfH;

  let x0 = 0, y0 = 0, x1 = 0, y1 = 0;
  let tw = 0, th = 0, invCw = 0, invCh = 0, xOff = 0, yOff = 0;
  let zMinBuf = null;
  let covered = 0;
  let sx0 = Infinity, sy0 = Infinity, sx1 = -Infinity, sy1 = -Infinity;

  if (multi) {
    x0 = Math.max(0, state.cx0);
    y0 = Math.max(0, state.cy0);
    x1 = Math.min(width, state.cx1);
    y1 = Math.min(height, state.cy1);
    state.tileX0 = x0; state.tileY0 = y0; state.tileX1 = x1; state.tileY1 = y1;
    if (!(x1 > x0 && y1 > y0)) {
      state.areaPx2 = 0; state.fine = false; return false;
    }
    tw = Math.min(grid, Math.max(16, Math.ceil(x1 - x0)));
    th = Math.min(grid, Math.max(16, Math.ceil(y1 - y0)));
    state.tileW = tw; state.tileH = th;
    const totalCells = tw * th;
    if (!state.tileMin || state.tileMin.length < totalCells) state.tileMin = new Float32Array(totalCells);
    zMinBuf = state.tileMin;
    zMinBuf.fill(Infinity, 0, totalCells);
    invCw = tw / (x1 - x0);
    invCh = th / (y1 - y0);
    xOff = x0 * invCw + 0.5;
    yOff = y0 * invCh + 0.5;
  }

  for (let mi = 0; mi < meshes.length; mi++) {
    const m = meshes[mi];
    const g = m.geometry;
    const clip = state.meshClips ? getMeshClip(g, state.meshClips.get(m)) : null;
    const pos = clip?.clipPos ?? g.attributes.position;
    const vCount = pos.count;
    if (!vCount) continue;
    if (_vScreen.length < vCount * 3) _vScreen = new Float32Array(vCount * 3);

    let cullMode = 0;
    if (m.material && !Array.isArray(m.material)) {
      const side = m.material.side;
      if (side !== T.DoubleSide && m.matrixWorld.determinant() > 0) {
        cullMode = side === T.FrontSide ? 1 : 2;
      }
    }

    _mvMat.multiplyMatrices(camera.matrixWorldInverse, m.matrixWorld);
    const e = _mvMat.elements;
    const e0 = e[0], e1 = e[1], e2 = e[2];
    const e4 = e[4], e5 = e[5], e6 = e[6];
    const e8 = e[8], e9 = e[9], e10 = e[10];
    const e12 = e[12], e13 = e[13], e14 = e[14];
    const pArr = !pos.isInterleavedBufferAttribute && pos.itemSize === 3 ? pos.array : null;
    const verts = clip ? clip.verts : null;
    const loopLen = verts ? verts.length : vCount;

    let anyClip = false;
    let anyFar = false;
    if (orthoSimple && pArr) {
      const m0 = e0 * oxScale, m4 = e4 * oxScale, m8 = e8 * oxScale, m12 = e12 * oxScale + oxOff;
      const m1 = e1 * oyScale, m5 = e5 * oyScale, m9 = e9 * oyScale, m13 = e13 * oyScale + oyOff;
      if (!multi) {
        if (verts) {
          for (let k = 0; k < loopLen; k++) {
            const po = verts[k] * 3;
            const lx = pArr[po], ly = pArr[po + 1], lz = pArr[po + 2];
            const depth = -(e2 * lx + e6 * ly + e10 * lz + e14);
            if (depth <= near) { anyClip = true; break; }
            if (depth >= far) { anyFar = true; _vScreen[po + 2] = -2; continue; }
            const px = m0 * lx + m4 * ly + m8 * lz + m12;
            const py = m1 * lx + m5 * ly + m9 * lz + m13;
            if (px < sx0) sx0 = px; if (px > sx1) sx1 = px;
            if (py < sy0) sy0 = py; if (py > sy1) sy1 = py;
            _vScreen[po] = px; _vScreen[po + 1] = py; _vScreen[po + 2] = depth;
          }
        } else {
          for (let vi = 0; vi < vCount; vi++) {
            const po = vi * 3;
            const lx = pArr[po], ly = pArr[po + 1], lz = pArr[po + 2];
            const depth = -(e2 * lx + e6 * ly + e10 * lz + e14);
            if (depth <= near) { anyClip = true; break; }
            if (depth >= far) { anyFar = true; _vScreen[po + 2] = -2; continue; }
            const px = m0 * lx + m4 * ly + m8 * lz + m12;
            const py = m1 * lx + m5 * ly + m9 * lz + m13;
            if (px < sx0) sx0 = px; if (px > sx1) sx1 = px;
            if (py < sy0) sy0 = py; if (py > sy1) sy1 = py;
            _vScreen[po] = px; _vScreen[po + 1] = py; _vScreen[po + 2] = depth;
          }
        }
      } else {
        for (let k = 0; k < loopLen; k++) {
          const po = (verts ? verts[k] : k) * 3;
          const lx = pArr[po], ly = pArr[po + 1], lz = pArr[po + 2];
          const depth = -(e2 * lx + e6 * ly + e10 * lz + e14);
          if (depth <= near) { anyClip = true; break; }
          if (depth >= far) { anyFar = true; _vScreen[po + 2] = -2; continue; }
          const px = m0 * lx + m4 * ly + m8 * lz + m12;
          const py = m1 * lx + m5 * ly + m9 * lz + m13;
          if (px < sx0) sx0 = px; if (px > sx1) sx1 = px;
          if (py < sy0) sy0 = py; if (py > sy1) sy1 = py;
          _vScreen[po] = px * invCw - xOff;
          _vScreen[po + 1] = py * invCh - yOff;
          _vScreen[po + 2] = depth;
        }
      }
    } else {
      for (let k = 0; k < loopLen; k++) {
        const vi = verts ? verts[k] : k;
        let lx, ly, lz;
        if (pArr) {
          const po = vi * 3;
          lx = pArr[po]; ly = pArr[po + 1]; lz = pArr[po + 2];
        } else {
          lx = pos.getX(vi); ly = pos.getY(vi); lz = pos.getZ(vi);
        }
        const cx = e0 * lx + e4 * ly + e8 * lz + e12;
        const cy = e1 * lx + e5 * ly + e9 * lz + e13;
        const cz = e2 * lx + e6 * ly + e10 * lz + e14;
        const depth = -cz;
        const vo = vi * 3;
        if (depth <= near) { anyClip = true; break; }
        if (depth >= far) { anyFar = true; _vScreen[vo + 2] = -2; continue; }
        let px, py;
        if (orthoSimple) {
          px = cx * oxScale + oxOff;
          py = cy * oyScale + oyOff;
        } else {
          const clipX = p0 * cx + p4 * cy + p8 * cz + p12;
          const clipY = p1 * cx + p5 * cy + p9 * cz + p13;
          const clipW = p3 * cx + p7 * cy + p11 * cz + p15;
          const invW = Math.abs(clipW) > 1e-9 ? 1 / clipW : 1;
          px = (clipX * invW + 1) * halfW;
          py = (1 - clipY * invW) * halfH;
        }
        if (px < sx0) sx0 = px; if (px > sx1) sx1 = px;
        if (py < sy0) sy0 = py; if (py > sy1) sy1 = py;
        _vScreen[vo] = multi ? px * invCw - xOff : px;
        _vScreen[vo + 1] = multi ? py * invCh - yOff : py;
        _vScreen[vo + 2] = depth;
      }
    }

    if (anyClip) {
      state.tileDone = false;
      if (!projectFine(state, camera, width, height, false)) {
        state.tileDone = true;
        state.areaPx2 = 0;
        return false;
      }
      const ok = ensurePartTile(state, width, height, grid, perspective);
      if (ok) savePartTileCache(state, camMatEl);
      return ok;
    }

    if (!multi) {
      x0 = Math.max(0, sx0); y0 = Math.max(0, sy0);
      x1 = Math.min(width, sx1); y1 = Math.min(height, sy1);
      state.tileX0 = x0; state.tileY0 = y0; state.tileX1 = x1; state.tileY1 = y1;
      if (!(x1 > x0 && y1 > y0)) {
        state.areaPx2 = 0; state.fine = false; return false;
      }
      tw = Math.min(grid, Math.max(16, Math.ceil(x1 - x0)));
      th = Math.min(grid, Math.max(16, Math.ceil(y1 - y0)));
      state.tileW = tw; state.tileH = th;
      const totalCells = tw * th;
      if (!state.tileMin || state.tileMin.length < totalCells) state.tileMin = new Float32Array(totalCells);
      zMinBuf = state.tileMin;
      zMinBuf.fill(Infinity, 0, totalCells);
      invCw = tw / (x1 - x0);
      invCh = th / (y1 - y0);
      xOff = x0 * invCw + 0.5;
      yOff = y0 * invCh + 0.5;
      if (verts) {
        for (let k = 0; k < loopLen; k++) {
          const po = verts[k] * 3;
          if (_vScreen[po + 2] > 0) {
            _vScreen[po] = _vScreen[po] * invCw - xOff;
            _vScreen[po + 1] = _vScreen[po + 1] * invCh - yOff;
          }
        }
      } else {
        for (let vi = 0; vi < vCount; vi++) {
          const po = vi * 3;
          if (_vScreen[po + 2] > 0) {
            _vScreen[po] = _vScreen[po] * invCw - xOff;
            _vScreen[po + 1] = _vScreen[po + 1] * invCh - yOff;
          }
        }
      }
    }

    const idxArr = clip ? clip.indices : (g.index ? g.index.array : null);
    const n = clip ? clip.indices.length : (g.index ? g.index.count : vCount);
    const vs = _vScreen;
    if (idxArr && !anyFar && cullMode === 1 && n >= 1500) {
      covered += rasterDenseIndexedFront(vs, idxArr, n, tw, th, zMinBuf, perspective);
      continue;
    }

    const maxXCell = tw - 1;
    const maxYCell = th - 1;
    const denseMicro = multi || n >= 1500;

    for (let i = 0; i + 2 < n; i += 3) {
      const o0 = (idxArr ? idxArr[i] : i) * 3;
      const o1 = (idxArr ? idxArr[i + 1] : i + 1) * 3;
      const o2 = (idxArr ? idxArr[i + 2] : i + 2) * 3;
      const ad = vs[o0 + 2], bd = vs[o1 + 2], cd = vs[o2 + 2];
      if (ad <= 0 || bd <= 0 || cd <= 0) continue;

      const ax = vs[o0], bx = vs[o1], cx = vs[o2];
      const loX = ax < bx ? (ax < cx ? ax : cx) : (bx < cx ? bx : cx);
      if (loX > maxXCell) continue;
      const hiX = ax > bx ? (ax > cx ? ax : cx) : (bx > cx ? bx : cx);
      if (hiX < 0) continue;
      const minX = loX <= 0 ? 0 : Math.ceil(loX);
      const maxX = hiX >= maxXCell ? maxXCell : Math.floor(hiX);
      if (minX > maxX) continue;

      const ay = vs[o0 + 1], by = vs[o1 + 1], cy = vs[o2 + 1];
      const loY = ay < by ? (ay < cy ? ay : cy) : (by < cy ? by : cy);
      if (loY > maxYCell) continue;
      const hiY = ay > by ? (ay > cy ? ay : cy) : (by > cy ? by : cy);
      if (hiY < 0) continue;
      const minY = loY <= 0 ? 0 : Math.ceil(loY);
      const maxY = hiY >= maxYCell ? maxYCell : Math.floor(hiY);
      if (minY > maxY) continue;

      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (cullMode !== 0) {
        if (cullMode === 1 ? area >= -1e-9 : area <= 1e-9) continue;
      } else if (area > -1e-9 && area < 1e-9) {
        continue;
      }

      if (minX === maxX && minY === maxY) {
        let d;
        if (denseMicro) {
          d = ad < bd ? (ad < cd ? ad : cd) : (bd < cd ? bd : cd);
        } else {
          const invArea = 1 / area;
          const w0 = ((cx - bx) * (minY - by) - (cy - by) * (minX - bx)) * invArea;
          if (w0 < -1e-9) continue;
          const w1 = ((ax - cx) * (minY - cy) - (ay - cy) * (minX - cx)) * invArea;
          if (w1 < -1e-9) continue;
          const w2 = 1 - w0 - w1;
          if (w2 < -1e-9) continue;
          d = perspective ? 1 / (w0 / ad + w1 / bd + w2 / cd) : (w0 * ad + w1 * bd + w2 * cd);
        }
        const idx = minY * tw + minX;
        if (zMinBuf[idx] === Infinity) covered++;
        if (d < zMinBuf[idx]) zMinBuf[idx] = d;
        continue;
      }
      const invArea = 1 / area;

      const ia = perspective ? 1 / ad : ad;
      const ib = perspective ? 1 / bd : bd;
      const ic = perspective ? 1 / cd : cd;
      const dw0x = -(cy - by) * invArea, dw0y = (cx - bx) * invArea;
      const dw1x = -(ay - cy) * invArea, dw1y = (ax - cx) * invArea;
      const dw2x = -(by - ay) * invArea, dw2y = (bx - ax) * invArea;
      let w0Row = ((cx - bx) * (minY - by) - (cy - by) * (minX - bx)) * invArea;
      let w1Row = ((ax - cx) * (minY - cy) - (ay - cy) * (minX - cx)) * invArea;
      let w2Row = ((bx - ax) * (minY - ay) - (by - ay) * (minX - ax)) * invArea;

      for (let gy = minY; gy <= maxY; gy++) {
        let w0 = w0Row, w1 = w1Row, w2 = w2Row;
        const row = gy * tw;
        for (let gx = minX; gx <= maxX; gx++) {
          if (w0 >= -1e-9 && w1 >= -1e-9 && w2 >= -1e-9) {
            const interp = w0 * ia + w1 * ib + w2 * ic;
            const d = perspective ? 1 / interp : interp;
            const idx = row + gx;
            if (zMinBuf[idx] === Infinity) covered++;
            if (d < zMinBuf[idx]) zMinBuf[idx] = d;
          }
          w0 += dw0x; w1 += dw1x; w2 += dw2x;
        }
        w0Row += dw0y; w1Row += dw1y; w2Row += dw2y;
      }
    }
  }

  state.sx0 = sx0; state.sy0 = sy0; state.sx1 = sx1; state.sy1 = sy1;
  state.areaPx2 = covered > 0 ? covered * ((x1 - x0) / tw) * ((y1 - y0) / th) : 0;
  state.fine = covered > 0;
  if (state.fine) savePartTileCache(state, camMatEl);
  return state.fine;
}

/** Fills `zMinOut` (`wCells x hCells`) over `[ix0, iy0, ix1, iy1]` from cached tile or exact `rasterDepth`. */
function fillWindowMinDepth(state, camera, ix0, iy0, ix1, iy1, width, height, grid, wCells, hCells, minSpan, perspective, zMinOut) {
  if (!state.tileDone && !ensurePartTile(state, width, height, grid, perspective)) return 0;
  if (!(state.areaPx2 > 0) || !tileOverlapsWindow(state, ix0, iy0, ix1, iy1)) return 0;
  if (canReusePartTile(state, ix1 - ix0, iy1 - iy0, minSpan)) {
    const tMin = state.tileMin;
    const tw = state.tileW, th = state.tileH;
    const bw = state.tileX1 - state.tileX0;
    const bh = state.tileY1 - state.tileY0;
    const cellW = (ix1 - ix0) / wCells;
    const cellH = (iy1 - iy0) / hCells;
    const scaleX = tw / bw;
    const scaleY = th / bh;
    const offX = (ix0 + 0.5 * cellW - state.tileX0) * scaleX;
    const stepX = cellW * scaleX;
    const offY = (iy0 + 0.5 * cellH - state.tileY0) * scaleY;
    const stepY = cellH * scaleY;
    const maxC = tw - 1, maxR = th - 1;
    let covered = 0;
    for (let gy = 0; gy < hCells; gy++) {
      let ty = (offY + gy * stepY) | 0;
      if (ty < 0) ty = 0; else if (ty > maxR) ty = maxR;
      const srcRow = ty * tw;
      const dstRow = gy * wCells;
      for (let gx = 0; gx < wCells; gx++) {
        let tx = (offX + gx * stepX) | 0;
        if (tx < 0) tx = 0; else if (tx > maxC) tx = maxC;
        const dMin = tMin[srcRow + tx];
        zMinOut[dstRow + gx] = dMin;
        if (dMin !== Infinity) covered++;
      }
    }
    return covered;
  }
  if (!projectFine(state, camera, width, height, false)) return 0;
  return rasterDepth(state, ix0, iy0, ix1, iy1, wCells, hCells, perspective, zMinOut, null);
}

/** Exact 3D world point on camera ray through pixel `(px, py)` at camera-space depth `depth`. */
function unprojectPixelToWorld(px, py, depth, camera, width, height, out) {
  const nx = (px / width) * 2 - 1;
  const ny = 1 - (py / height) * 2;
  const pe = camera.projectionMatrix.elements;
  let cx;
  let cy;
  if (camera.isOrthographicCamera) {
    cx = (nx - pe[12]) / pe[0];
    cy = (ny - pe[13]) / pe[5];
  } else {
    cx = ((nx + pe[8]) * depth) / pe[0];
    cy = ((ny + pe[9]) * depth) / pe[5];
  }
  return out.set(cx, cy, -depth).applyMatrix4(camera.matrixWorld);
}

// ---------------------------------------------------------------------------
// Pass 2: Exact Dual-Tree `buildTriBVH` Surface-to-Surface Distance
// ---------------------------------------------------------------------------

function getCachedLocalBVH(geometry, clip = null) {
  const pos = clip?.clipPos ?? geometry.attributes.position;
  const ver = geometry.attributes.position.version ?? 0;
  if (clip) {
    if (clip.bvh && clip.bvhVer === ver) return clip.bvh;
    clip.bvh = buildTriBVH({ attributes: { position: pos }, index: clip.indexAttr });
    clip.bvhVer = ver;
    return clip.bvh;
  }
  const cached = _bvhCache.get(geometry);
  if (cached && cached.version === ver && cached.count === pos.count) return cached.bvh;
  const bvh = buildTriBVH(geometry);
  _bvhCache.set(geometry, { version: ver, count: pos.count, bvh });
  return bvh;
}

/** Returns uniform squared scale when `matrixWorld` is a uniform similarity transform, else 0. */
function uniformScaleSq(matrixWorld) {
  const e = matrixWorld.elements;
  const s0 = e[0] * e[0] + e[1] * e[1] + e[2] * e[2];
  if (!(s0 > 1e-12)) return 0;
  const s1 = e[4] * e[4] + e[5] * e[5] + e[6] * e[6];
  const s2 = e[8] * e[8] + e[9] * e[9] + e[10] * e[10];
  const tol = 1e-4 * s0;
  if (Math.abs(s1 - s0) > tol || Math.abs(s2 - s0) > tol) return 0;
  const d01 = e[0] * e[4] + e[1] * e[5] + e[2] * e[6];
  const d02 = e[0] * e[8] + e[1] * e[9] + e[2] * e[10];
  const d12 = e[4] * e[8] + e[5] * e[9] + e[6] * e[10];
  if (Math.abs(d01) > tol || Math.abs(d02) > tol || Math.abs(d12) > tol) return 0;
  return s0;
}

function buildWorldBVH(mesh, clip = null) {
  const pos = clip?.clipPos ?? mesh.geometry.attributes.position;
  const n = pos.count;
  const worldArr = new Float32Array(n * 3);
  const e = mesh.matrixWorld.elements;
  const e0 = e[0], e1 = e[1], e2 = e[2];
  const e4 = e[4], e5 = e[5], e6 = e[6];
  const e8 = e[8], e9 = e[9], e10 = e[10];
  const e12 = e[12], e13 = e[13], e14 = e[14];
  const pArr = !pos.isInterleavedBufferAttribute && pos.itemSize === 3 ? pos.array : null;
  for (let i = 0; i < n; i++) {
    let x, y, z;
    if (pArr) {
      const o = i * 3;
      x = pArr[o]; y = pArr[o + 1]; z = pArr[o + 2];
    } else {
      x = pos.getX(i); y = pos.getY(i); z = pos.getZ(i);
    }
    const o = i * 3;
    worldArr[o] = e0 * x + e4 * y + e8 * z + e12;
    worldArr[o + 1] = e1 * x + e5 * y + e9 * z + e13;
    worldArr[o + 2] = e2 * x + e6 * y + e10 * z + e14;
  }
  return buildTriBVH({
    attributes: { position: new T.BufferAttribute(worldArr, 3) },
    index: clip ? clip.indexAttr : mesh.geometry.index,
  });
}

function boxBoxGapSq(a, b) {
  const dx = Math.max(0, a.min.x - b.max.x, b.min.x - a.max.x);
  const dy = Math.max(0, a.min.y - b.max.y, b.min.y - a.max.y);
  const dz = Math.max(0, a.min.z - b.max.z, b.min.z - a.max.z);
  return dx * dx + dy * dy + dz * dz;
}

/** Exact scalar squared distance from point `(px,py,pz)` to triangle `(ax,ay,az)-(bx,by,bz)-(cx,cy,cz)`. */
function ptTriDistSq(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz) {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const dx = apx - v * abx, dy = apy - v * aby, dz = apz - v * abz;
    return dx * dx + dy * dy + dz * dz;
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const dx = apx - w * acx, dy = apy - w * acy, dz = apz - w * acz;
    return dx * dx + dy * dy + dz * dz;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    const dx = bpx - w * (cx - bx), dy = bpy - w * (cy - by), dz = bpz - w * (cz - bz);
    return dx * dx + dy * dy + dz * dz;
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const dx = apx - v * abx - w * acx;
  const dy = apy - v * aby - w * acy;
  const dz = apz - v * abz - w * acz;
  return dx * dx + dy * dy + dz * dz;
}

/** Exact squared distance between two 3D triangles `A[ia..ia+8]` and `B[ib..ib+8]` (0 if intersecting). */
function triTriDistSq(A, ia, B, ib, bestSq, pruneSq = bestSq) {
  // Fast triangle AABB pre-check against pruneSq
  const ax0 = Math.min(A[ia], A[ia + 3], A[ia + 6]);
  const ax1 = Math.max(A[ia], A[ia + 3], A[ia + 6]);
  const bx0 = Math.min(B[ib], B[ib + 3], B[ib + 6]);
  const bx1 = Math.max(B[ib], B[ib + 3], B[ib + 6]);
  const gx = Math.max(0, ax0 - bx1, bx0 - ax1);
  if (gx * gx >= pruneSq) return bestSq;

  const ay0 = Math.min(A[ia + 1], A[ia + 4], A[ia + 7]);
  const ay1 = Math.max(A[ia + 1], A[ia + 4], A[ia + 7]);
  const by0 = Math.min(B[ib + 1], B[ib + 4], B[ib + 7]);
  const by1 = Math.max(B[ib + 1], B[ib + 4], B[ib + 7]);
  const gy = Math.max(0, ay0 - by1, by0 - ay1);
  if (gx * gx + gy * gy >= pruneSq) return bestSq;

  const az0 = Math.min(A[ia + 2], A[ia + 5], A[ia + 8]);
  const az1 = Math.max(A[ia + 2], A[ia + 5], A[ia + 8]);
  const bz0 = Math.min(B[ib + 2], B[ib + 5], B[ib + 8]);
  const bz1 = Math.max(B[ib + 2], B[ib + 5], B[ib + 8]);
  const gz = Math.max(0, az0 - bz1, bz0 - az1);
  const triBoxGapSq = gx * gx + gy * gy + gz * gz;
  if (triBoxGapSq >= pruneSq) return bestSq;

  if (triBoxGapSq === 0 && triTriIntersect(A, ia, B, ib)) return 0;

  let dSq = bestSq;
  let minVertSq = Infinity;
  const a0x = A[ia], a0y = A[ia + 1], a0z = A[ia + 2];
  const a1x = A[ia + 3], a1y = A[ia + 4], a1z = A[ia + 5];
  const a2x = A[ia + 6], a2y = A[ia + 7], a2z = A[ia + 8];
  const b0x = B[ib], b0y = B[ib + 1], b0z = B[ib + 2];
  const b1x = B[ib + 3], b1y = B[ib + 4], b1z = B[ib + 5];
  const b2x = B[ib + 6], b2y = B[ib + 7], b2z = B[ib + 8];

  // 3 vertices of A to triangle B
  let c = ptTriDistSq(a0x, a0y, a0z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z);
  if (c < minVertSq) minVertSq = c;
  if (c < dSq) dSq = c;
  c = ptTriDistSq(a1x, a1y, a1z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z);
  if (c < minVertSq) minVertSq = c;
  if (c < dSq) dSq = c;
  c = ptTriDistSq(a2x, a2y, a2z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z);
  if (c < minVertSq) minVertSq = c;
  if (c < dSq) dSq = c;

  // 3 vertices of B to triangle A
  c = ptTriDistSq(b0x, b0y, b0z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z);
  if (c < minVertSq) minVertSq = c;
  if (c < dSq) dSq = c;
  c = ptTriDistSq(b1x, b1y, b1z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z);
  if (c < minVertSq) minVertSq = c;
  if (c < dSq) dSq = c;
  c = ptTriDistSq(b2x, b2y, b2z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z);
  if (c < minVertSq) minVertSq = c;
  if (c < dSq) dSq = c;
  if (dSq <= 1e-12) return dSq;

  // Exact orthogonal optimality bound for interior edge-edge closest points:
  // if closest points (p, q) are interior to edges eA, eB, then (p-q) is perpendicular to both,
  // so minVertSq <= d^2 + 0.25 * min(maxEA, maxEB) => d^2 >= minVertSq - 0.25 * min(maxEA, maxEB).
  const eA0 = (A[ia + 3] - A[ia]) ** 2 + (A[ia + 4] - A[ia + 1]) ** 2 + (A[ia + 5] - A[ia + 2]) ** 2;
  const eA1 = (A[ia + 6] - A[ia + 3]) ** 2 + (A[ia + 7] - A[ia + 4]) ** 2 + (A[ia + 8] - A[ia + 5]) ** 2;
  const eA2 = (A[ia] - A[ia + 6]) ** 2 + (A[ia + 1] - A[ia + 7]) ** 2 + (A[ia + 2] - A[ia + 8]) ** 2;
  const maxEA = eA0 > eA1 ? (eA0 > eA2 ? eA0 : eA2) : (eA1 > eA2 ? eA1 : eA2);
  const eB0 = (B[ib + 3] - B[ib]) ** 2 + (B[ib + 4] - B[ib + 1]) ** 2 + (B[ib + 5] - B[ib + 2]) ** 2;
  const eB1 = (B[ib + 6] - B[ib + 3]) ** 2 + (B[ib + 7] - B[ib + 4]) ** 2 + (B[ib + 8] - B[ib + 5]) ** 2;
  const eB2 = (B[ib] - B[ib + 6]) ** 2 + (B[ib + 1] - B[ib + 7]) ** 2 + (B[ib + 2] - B[ib + 8]) ** 2;
  const maxEB = eB0 > eB1 ? (eB0 > eB2 ? eB0 : eB2) : (eB1 > eB2 ? eB1 : eB2);
  const cutSq = dSq < pruneSq ? dSq : pruneSq;
  if (minVertSq - 0.25 * (maxEA < maxEB ? maxEA : maxEB) >= cutSq) return dSq;

  // 9 edge-to-edge pairs
  for (let ea = 0; ea < 3; ea++) {
    const a0 = ia + ea * 3;
    const a1 = ia + ((ea + 1) % 3) * 3;
    const p0x = A[a0], p0y = A[a0 + 1], p0z = A[a0 + 2];
    const p1x = A[a1], p1y = A[a1 + 1], p1z = A[a1 + 2];
    for (let eb = 0; eb < 3; eb++) {
      const b0 = ib + eb * 3;
      const b1 = ib + ((eb + 1) % 3) * 3;
      const c = distSegmentSegmentSq(
        p0x, p0y, p0z, p1x, p1y, p1z,
        B[b0], B[b0 + 1], B[b0 + 2], B[b1], B[b1 + 1], B[b1 + 2],
      );
      if (c < dSq) dSq = c;
    }
  }
  return dSq;
}

/** Lower-bound squared gap between `bvhA` node (transformed by `e` into B's space) and `bvhB` node. */
function transformedNodeGapSq(fA, offA, fB, offB, e, s0, s1, s2, orthoCols) {
  const mx = (fA[offA] + fA[offA + 3]) * 0.5;
  const my = (fA[offA + 1] + fA[offA + 4]) * 0.5;
  const mz = (fA[offA + 2] + fA[offA + 5]) * 0.5;
  const hx = (fA[offA + 3] - fA[offA]) * 0.5;
  const hy = (fA[offA + 4] - fA[offA + 1]) * 0.5;
  const hz = (fA[offA + 5] - fA[offA + 2]) * 0.5;

  const cx = e[0] * mx + e[4] * my + e[8] * mz + e[12];
  const cy = e[1] * mx + e[5] * my + e[9] * mz + e[13];
  const cz = e[2] * mx + e[6] * my + e[10] * mz + e[14];
  const ex = Math.abs(e[0]) * hx + Math.abs(e[4]) * hy + Math.abs(e[8]) * hz;
  const ey = Math.abs(e[1]) * hx + Math.abs(e[5]) * hy + Math.abs(e[9]) * hz;
  const ez = Math.abs(e[2]) * hx + Math.abs(e[6]) * hy + Math.abs(e[10]) * hz;

  const dx = Math.max(0, (cx - ex) - fB[offB + 3], fB[offB] - (cx + ex));
  const dy = Math.max(0, (cy - ey) - fB[offB + 4], fB[offB + 1] - (cy + ey));
  const dz = Math.max(0, (cz - ez) - fB[offB + 5], fB[offB + 2] - (cz + ez));
  const aabbSq = dx * dx + dy * dy + dz * dz;

  // Rotation-invariant bounding-sphere lower bound (exact for all orthogonal-column TRS transforms)
  if (orthoCols) {
    const mbx = (fB[offB] + fB[offB + 3]) * 0.5;
    const mby = (fB[offB + 1] + fB[offB + 4]) * 0.5;
    const mbz = (fB[offB + 2] + fB[offB + 5]) * 0.5;
    const hbx = (fB[offB + 3] - fB[offB]) * 0.5;
    const hby = (fB[offB + 4] - fB[offB + 1]) * 0.5;
    const hbz = (fB[offB + 5] - fB[offB + 2]) * 0.5;
    const cDist = Math.hypot(cx - mbx, cy - mby, cz - mbz);
    const rSum = Math.sqrt(s0 * hx * hx + s1 * hy * hy + s2 * hz * hz) + Math.sqrt(hbx * hbx + hby * hby + hbz * hbz);
    if (cDist > rSum) {
      const spSq = (cDist - rSum) * (cDist - rSum);
      if (spSq > aabbSq) return spSq;
    }
  }
  return aabbSq;
}

function nodeExtentSq(f, off, s0 = 1, s1 = 1, s2 = 1) {
  const dx = f[off + 3] - f[off];
  const dy = f[off + 4] - f[off + 1];
  const dz = f[off + 5] - f[off + 2];
  return dx * dx * s0 + dy * dy * s1 + dz * dz * s2;
}

/**
 * Best-first exact triangle-to-triangle squared distance between two BVHs (`bvhA` transformed by `matAB`).
 * When `eps > 0`, stops once the remaining lower bound is within `eps` of `sqrt(bestSq)`.
 */
function dualBvhDistSq(bvhA, bvhB, matAB, bestSq, stopSq, eps = 0) {
  const fA = bvhA.nodesF32, iA = bvhA.nodesI32, trisA = bvhA.tris;
  const fB = bvhB.nodesF32, iB = bvhB.nodesI32, trisB = bvhB.tris;
  const e = matAB.elements;
  const e0 = e[0], e1 = e[1], e2 = e[2];
  const e4 = e[4], e5 = e[5], e6 = e[6];
  const e8 = e[8], e9 = e[9], e10 = e[10];
  const e12 = e[12], e13 = e[13], e14 = e[14];
  const s0 = e0 * e0 + e1 * e1 + e2 * e2;
  const s1 = e4 * e4 + e5 * e5 + e6 * e6;
  const s2 = e8 * e8 + e9 * e9 + e10 * e10;
  const tolOrtho = 1e-4 * Math.max(s0, s1, s2, 1e-12);
  const orthoCols =
    Math.abs(e0 * e4 + e1 * e5 + e2 * e6) <= tolOrtho
    && Math.abs(e0 * e8 + e1 * e9 + e2 * e10) <= tolOrtho
    && Math.abs(e4 * e8 + e5 * e9 + e6 * e10) <= tolOrtho;

  const updatePrune = (bSq) => {
    if (!(eps > 0) || !Number.isFinite(bSq)) return bSq;
    const b = Math.sqrt(bSq) - eps;
    return b > 0 ? b * b : 0;
  };
  let pruneSq = updatePrune(bestSq);

  const rootGap = transformedNodeGapSq(fA, 0, fB, 0, e, s0, s1, s2, orthoCols);
  if (rootGap >= pruneSq) return bestSq;

  const evalLeafPair = (offA, offB) => {
    const startA = ~iA[offA + 6], countA = iA[offA + 7];
    const startB = ~iB[offB + 6], countB = iB[offB + 7];
    for (let t = 0; t < countA; t++) {
      const src = (startA + t) * 9;
      const dst = t * 9;
      for (let k = 0; k < 9; k += 3) {
        const x = trisA[src + k], y = trisA[src + k + 1], z = trisA[src + k + 2];
        _leafTrisA[dst + k] = e0 * x + e4 * y + e8 * z + e12;
        _leafTrisA[dst + k + 1] = e1 * x + e5 * y + e9 * z + e13;
        _leafTrisA[dst + k + 2] = e2 * x + e6 * y + e10 * z + e14;
      }
    }
    for (let ta = 0; ta < countA; ta++) {
      const oa = ta * 9;
      for (let tb = 0; tb < countB; tb++) {
        const tdSq = triTriDistSq(_leafTrisA, oa, trisB, (startB + tb) * 9, bestSq, pruneSq);
        if (tdSq < bestSq) {
          bestSq = tdSq;
          pruneSq = updatePrune(bestSq);
          if (bestSq < stopSq || bestSq <= 1e-12) return true;
        }
      }
    }
    return false;
  };

  // Greedy descent to one close leaf pair to seed a tight upper bound before heap traversal
  let gA = 0, gB = 0;
  while (true) {
    const oA = gA * 8, oB = gB * 8;
    const mA = iA[oA + 6], mB = iB[oB + 6];
    if (mA < 0 && mB < 0) break;
    if (mB < 0 || (mA >= 0 && nodeExtentSq(fA, oA, s0, s1, s2) >= nodeExtentSq(fB, oB))) {
      const c1 = mA, c2 = iA[oA + 7];
      gA = transformedNodeGapSq(fA, c1 * 8, fB, oB, e, s0, s1, s2, orthoCols) <= transformedNodeGapSq(fA, c2 * 8, fB, oB, e, s0, s1, s2, orthoCols) ? c1 : c2;
    } else {
      const c1 = mB, c2 = iB[oB + 7];
      gB = transformedNodeGapSq(fA, oA, fB, c1 * 8, e, s0, s1, s2, orthoCols) <= transformedNodeGapSq(fA, oA, fB, c2 * 8, e, s0, s1, s2, orthoCols) ? c1 : c2;
    }
  }
  if (evalLeafPair(gA * 8, gB * 8)) return bestSq;
  if (rootGap >= pruneSq) return bestSq;

  let hLen = 0;
  const pushHeap = (a, b, d) => {
    if (hLen >= _heapCap) {
      _heapCap *= 2;
      const nA = new Int32Array(_heapCap); nA.set(_heapA); _heapA = nA;
      const nB = new Int32Array(_heapCap); nB.set(_heapB); _heapB = nB;
      const nD = new Float64Array(_heapCap); nD.set(_heapD); _heapD = nD;
    }
    let idx = hLen++;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (_heapD[parent] <= d) break;
      _heapA[idx] = _heapA[parent];
      _heapB[idx] = _heapB[parent];
      _heapD[idx] = _heapD[parent];
      idx = parent;
    }
    _heapA[idx] = a;
    _heapB[idx] = b;
    _heapD[idx] = d;
  };

  pushHeap(0, 0, rootGap);

  while (hLen > 0) {
    const dGap = _heapD[0];
    if (dGap >= pruneSq) break;
    const nA = _heapA[0];
    const nB = _heapB[0];
    hLen--;
    if (hLen > 0) {
      const lastA = _heapA[hLen], lastB = _heapB[hLen], lastD = _heapD[hLen];
      let idx = 0;
      while (true) {
        const l = idx * 2 + 1;
        if (l >= hLen) break;
        const r = l + 1;
        const sm = r < hLen && _heapD[r] < _heapD[l] ? r : l;
        if (lastD <= _heapD[sm]) break;
        _heapA[idx] = _heapA[sm];
        _heapB[idx] = _heapB[sm];
        _heapD[idx] = _heapD[sm];
        idx = sm;
      }
      _heapA[idx] = lastA;
      _heapB[idx] = lastB;
      _heapD[idx] = lastD;
    }

    const offA = nA * 8;
    const offB = nB * 8;
    const metaA = iA[offA + 6];
    const metaB = iB[offB + 6];

    if (metaA < 0 && metaB < 0) {
      if (nA === gA && nB === gB) continue;
      if (evalLeafPair(offA, offB)) return bestSq;
    } else if (metaB < 0 || (metaA >= 0 && nodeExtentSq(fA, offA, s0, s1, s2) >= nodeExtentSq(fB, offB))) {
      const c1 = metaA;
      const c2 = iA[offA + 7];
      const g1 = transformedNodeGapSq(fA, c1 * 8, fB, offB, e, s0, s1, s2, orthoCols);
      if (g1 < pruneSq) pushHeap(c1, nB, g1);
      const g2 = transformedNodeGapSq(fA, c2 * 8, fB, offB, e, s0, s1, s2, orthoCols);
      if (g2 < pruneSq) pushHeap(c2, nB, g2);
    } else {
      const c1 = metaB;
      const c2 = iB[offB + 7];
      const g1 = transformedNodeGapSq(fA, offA, fB, c1 * 8, e, s0, s1, s2, orthoCols);
      if (g1 < pruneSq) pushHeap(nA, c1, g1);
      const g2 = transformedNodeGapSq(fA, offA, fB, c2 * 8, e, s0, s1, s2, orthoCols);
      if (g2 < pruneSq) pushHeap(nA, c2, g2);
    }
  }
  return bestSq;
}

function ensureFrameGeom(state) {
  if (state.geomReady) return;
  state.geomReady = true;
  const meshes = state.meshes;
  const meshClips = state.meshClips;
  const n = meshes.length;
  if (!state.clips) {
    state.clips = [];
    state.wBoxes = [];
    state.uScales = [];
    state.wBvhs = [];
    state.wVerts = [];
  }
  state.clips.length = n;
  state.wBoxes.length = n;
  state.uScales.length = n;
  state.wBvhs.length = n;
  state.wVerts.length = n;
  for (let i = 0; i < n; i++) {
    const m = meshes[i];
    const clip = meshClips ? getMeshClip(m.geometry, meshClips.get(m)) : null;
    state.clips[i] = clip;
    state.wBoxes[i] = worldBoxOfMesh(m, clip);
    state.uScales[i] = uniformScaleSq(m.matrixWorld);
    state.wBvhs[i] = null;
    state.wVerts[i] = null;
  }
}

function ensureWorldVerts(state, i) {
  let out = state.wVerts[i];
  if (out) return out;
  const m = state.meshes[i];
  const clip = state.clips[i];
  const pos = clip?.clipPos ?? m.geometry.attributes.position;
  const vCount = pos.count;
  out = new Float32Array(vCount * 3);
  const e = m.matrixWorld.elements;
  const e0 = e[0], e1 = e[1], e2 = e[2];
  const e4 = e[4], e5 = e[5], e6 = e[6];
  const e8 = e[8], e9 = e[9], e10 = e[10];
  const e12 = e[12], e13 = e[13], e14 = e[14];
  const pArr = !pos.isInterleavedBufferAttribute && pos.itemSize === 3 ? pos.array : null;
  const verts = clip ? clip.verts : null;
  const len = verts ? verts.length : vCount;
  for (let k = 0; k < len; k++) {
    const vi = verts ? verts[k] : k;
    let x, y, z;
    if (pArr) {
      const o = vi * 3;
      x = pArr[o]; y = pArr[o + 1]; z = pArr[o + 2];
    } else {
      x = pos.getX(vi); y = pos.getY(vi); z = pos.getZ(vi);
    }
    const o = vi * 3;
    out[o] = e0 * x + e4 * y + e8 * z + e12;
    out[o + 1] = e1 * x + e5 * y + e9 * z + e13;
    out[o + 2] = e2 * x + e6 * y + e10 * z + e14;
  }
  state.wVerts[i] = out;
  return out;
}

/**
 * Exact world-AABB-culled surface-to-surface distance for deforming meshes (`pos.version > 0`)
 * without rebuilding a full BVH every frame. Provably within `eps` of exact triangle-to-triangle distance.
 */
function deformingMeshDistSq(sa, i, sb, j, bestSq, stopSq, eps) {
  const mA = sa.meshes[i], clipA = sa.clips[i], boxA = sa.wBoxes[i];
  const mB = sb.meshes[j], clipB = sb.clips[j], boxB = sb.wBoxes[j];
  const wA = ensureWorldVerts(sa, i);
  const wB = ensureWorldVerts(sb, j);
  const vertsA = clipA ? clipA.verts : null;
  const vertsB = clipB ? clipB.verts : null;
  const lenA = vertsA ? vertsA.length : mA.geometry.attributes.position.count;
  const lenB = vertsB ? vertsB.length : mB.geometry.attributes.position.count;
  if (!lenA || !lenB) return bestSq;

  const nearestVert = (wArr, verts, len, qx, qy, qz) => {
    let minD = Infinity, bestVi = 0;
    for (let k = 0; k < len; k++) {
      const vi = verts ? verts[k] : k;
      const o = vi * 3;
      const dx = wArr[o] - qx, dy = wArr[o + 1] - qy, dz = wArr[o + 2] - qz;
      const d = dx * dx + dy * dy + dz * dz;
      if (d < minD) { minD = d; bestVi = vi; }
    }
    return { vi: bestVi, dSq: minD };
  };

  // Two-step alternating vertex seed to establish a tight exact upper bound in microseconds
  let qx = (boxB.min.x + boxB.max.x) * 0.5;
  let qy = (boxB.min.y + boxB.max.y) * 0.5;
  let qz = (boxB.min.z + boxB.max.z) * 0.5;
  let rA = nearestVert(wA, vertsA, lenA, qx, qy, qz);
  let oA = rA.vi * 3;
  let rB = nearestVert(wB, vertsB, lenB, wA[oA], wA[oA + 1], wA[oA + 2]);
  if (rB.dSq < bestSq) bestSq = rB.dSq;
  let oB = rB.vi * 3;
  rA = nearestVert(wA, vertsA, lenA, wB[oB], wB[oB + 1], wB[oB + 2]);
  if (rA.dSq < bestSq) bestSq = rA.dSq;
  oA = rA.vi * 3;
  rB = nearestVert(wB, vertsB, lenB, wA[oA], wA[oA + 1], wA[oA + 2]);
  if (rB.dSq < bestSq) bestSq = rB.dSq;
  if (bestSq < stopSq || bestSq <= 1e-12) return bestSq;

  const updatePrune = (bSq) => {
    if (!(eps > 0) || !Number.isFinite(bSq)) return bSq;
    const b = Math.sqrt(bSq) - eps;
    return b > 0 ? b * b : 0;
  };
  let pruneSq = updatePrune(bestSq);
  if (boxBoxGapSq(boxA, boxB) >= pruneSq) return bestSq;

  // Exact triangle AABB cull of A against B's world box
  const idxA = clipA ? clipA.indices : (mA.geometry.index ? mA.geometry.index.array : null);
  const nIdxA = clipA ? clipA.indices.length : (mA.geometry.index ? mA.geometry.index.count : mA.geometry.attributes.position.count);
  const bMinX = boxB.min.x, bMinY = boxB.min.y, bMinZ = boxB.min.z;
  const bMaxX = boxB.max.x, bMaxY = boxB.max.y, bMaxZ = boxB.max.z;
  let fAx0 = Infinity, fAy0 = Infinity, fAz0 = Infinity;
  let fAx1 = -Infinity, fAy1 = -Infinity, fAz1 = -Infinity;
  let nA = 0;

  for (let t = 0; t + 2 < nIdxA; t += 3) {
    const p0 = (idxA ? idxA[t] : t) * 3;
    const p1 = (idxA ? idxA[t + 1] : t + 1) * 3;
    const p2 = (idxA ? idxA[t + 2] : t + 2) * 3;
    const x0 = wA[p0], y0 = wA[p0 + 1], z0 = wA[p0 + 2];
    const x1 = wA[p1], y1 = wA[p1 + 1], z1 = wA[p1 + 2];
    const x2 = wA[p2], y2 = wA[p2 + 1], z2 = wA[p2 + 2];
    const tx0 = x0 < x1 ? (x0 < x2 ? x0 : x2) : (x1 < x2 ? x1 : x2);
    const tx1 = x0 > x1 ? (x0 > x2 ? x0 : x2) : (x1 > x2 ? x1 : x2);
    const gx = tx0 > bMaxX ? tx0 - bMaxX : (bMinX > tx1 ? bMinX - tx1 : 0);
    if (gx * gx >= pruneSq) continue;
    const ty0 = y0 < y1 ? (y0 < y2 ? y0 : y2) : (y1 < y2 ? y1 : y2);
    const ty1 = y0 > y1 ? (y0 > y2 ? y0 : y2) : (y1 > y2 ? y1 : y2);
    const gy = ty0 > bMaxY ? ty0 - bMaxY : (bMinY > ty1 ? bMinY - ty1 : 0);
    if (gx * gx + gy * gy >= pruneSq) continue;
    const tz0 = z0 < z1 ? (z0 < z2 ? z0 : z2) : (z1 < z2 ? z1 : z2);
    const tz1 = z0 > z1 ? (z0 > z2 ? z0 : z2) : (z1 > z2 ? z1 : z2);
    const gz = tz0 > bMaxZ ? tz0 - bMaxZ : (bMinZ > tz1 ? bMinZ - tz1 : 0);
    if (gx * gx + gy * gy + gz * gz >= pruneSq) continue;

    if ((nA + 1) * 9 > _filtTrisA.length) {
      const next = new Float32Array(_filtTrisA.length * 2);
      next.set(_filtTrisA);
      _filtTrisA = next;
    }
    const dst = nA * 9;
    _filtTrisA[dst] = x0; _filtTrisA[dst + 1] = y0; _filtTrisA[dst + 2] = z0;
    _filtTrisA[dst + 3] = x1; _filtTrisA[dst + 4] = y1; _filtTrisA[dst + 5] = z1;
    _filtTrisA[dst + 6] = x2; _filtTrisA[dst + 7] = y2; _filtTrisA[dst + 8] = z2;
    nA++;
    if (tx0 < fAx0) fAx0 = tx0; if (tx1 > fAx1) fAx1 = tx1;
    if (ty0 < fAy0) fAy0 = ty0; if (ty1 > fAy1) fAy1 = ty1;
    if (tz0 < fAz0) fAz0 = tz0; if (tz1 > fAz1) fAz1 = tz1;
  }
  if (!nA) return bestSq;

  // Exact triangle AABB cull of B against filtered A's tight world box
  const idxB = clipB ? clipB.indices : (mB.geometry.index ? mB.geometry.index.array : null);
  const nIdxB = clipB ? clipB.indices.length : (mB.geometry.index ? mB.geometry.index.count : mB.geometry.attributes.position.count);
  let nB = 0;

  for (let t = 0; t + 2 < nIdxB; t += 3) {
    const p0 = (idxB ? idxB[t] : t) * 3;
    const p1 = (idxB ? idxB[t + 1] : t + 1) * 3;
    const p2 = (idxB ? idxB[t + 2] : t + 2) * 3;
    const x0 = wB[p0], y0 = wB[p0 + 1], z0 = wB[p0 + 2];
    const x1 = wB[p1], y1 = wB[p1 + 1], z1 = wB[p1 + 2];
    const x2 = wB[p2], y2 = wB[p2 + 1], z2 = wB[p2 + 2];
    const tx0 = x0 < x1 ? (x0 < x2 ? x0 : x2) : (x1 < x2 ? x1 : x2);
    const tx1 = x0 > x1 ? (x0 > x2 ? x0 : x2) : (x1 > x2 ? x1 : x2);
    const gx = tx0 > fAx1 ? tx0 - fAx1 : (fAx0 > tx1 ? fAx0 - tx1 : 0);
    if (gx * gx >= pruneSq) continue;
    const ty0 = y0 < y1 ? (y0 < y2 ? y0 : y2) : (y1 < y2 ? y1 : y2);
    const ty1 = y0 > y1 ? (y0 > y2 ? y0 : y2) : (y1 > y2 ? y1 : y2);
    const gy = ty0 > fAy1 ? ty0 - fAy1 : (fAy0 > ty1 ? fAy0 - ty1 : 0);
    if (gx * gx + gy * gy >= pruneSq) continue;
    const tz0 = z0 < z1 ? (z0 < z2 ? z0 : z2) : (z1 < z2 ? z1 : z2);
    const tz1 = z0 > z1 ? (z0 > z2 ? z0 : z2) : (z1 > z2 ? z1 : z2);
    const gz = tz0 > fAz1 ? tz0 - fAz1 : (fAz0 > tz1 ? fAz0 - tz1 : 0);
    if (gx * gx + gy * gy + gz * gz >= pruneSq) continue;

    if ((nB + 1) * 9 > _filtTrisB.length) {
      const next = new Float32Array(_filtTrisB.length * 2);
      next.set(_filtTrisB);
      _filtTrisB = next;
    }
    const dst = nB * 9;
    _filtTrisB[dst] = x0; _filtTrisB[dst + 1] = y0; _filtTrisB[dst + 2] = z0;
    _filtTrisB[dst + 3] = x1; _filtTrisB[dst + 4] = y1; _filtTrisB[dst + 5] = z1;
    _filtTrisB[dst + 6] = x2; _filtTrisB[dst + 7] = y2; _filtTrisB[dst + 8] = z2;
    nB++;
  }
  if (!nB) return bestSq;

  if (nA * nB <= 192) {
    for (let ta = 0; ta < nA; ta++) {
      const oa = ta * 9;
      for (let tb = 0; tb < nB; tb++) {
        const tdSq = triTriDistSq(_filtTrisA, oa, _filtTrisB, tb * 9, bestSq, pruneSq);
        if (tdSq < bestSq) {
          bestSq = tdSq;
          pruneSq = updatePrune(bestSq);
          if (bestSq < stopSq || bestSq <= 1e-12) return bestSq;
        }
      }
    }
    return bestSq;
  }

  // Reuse per-version cached local BVHs when many candidate triangles survive AABB culling
  const sA = sa.uScales[i], sB = sb.uScales[j];
  if (sB > 0) {
    const bvhA = getCachedLocalBVH(mA.geometry, clipA);
    const bvhB = getCachedLocalBVH(mB.geometry, clipB);
    if (bvhA && bvhB) {
      _invMat.copy(mB.matrixWorld).invert();
      _matAB.multiplyMatrices(_invMat, mA.matrixWorld);
      const invSB = 1 / sB;
      const epsLocal = eps > 0 ? eps * Math.sqrt(invSB) : 0;
      return dualBvhDistSq(bvhA, bvhB, _matAB, bestSq * invSB, stopSq * invSB, epsLocal) * sB;
    }
  } else if (sA > 0) {
    const bvhA = getCachedLocalBVH(mA.geometry, clipA);
    const bvhB = getCachedLocalBVH(mB.geometry, clipB);
    if (bvhA && bvhB) {
      _invMat.copy(mA.matrixWorld).invert();
      _matAB.multiplyMatrices(_invMat, mB.matrixWorld);
      const invSA = 1 / sA;
      const epsLocal = eps > 0 ? eps * Math.sqrt(invSA) : 0;
      return dualBvhDistSq(bvhB, bvhA, _matAB, bestSq * invSA, stopSq * invSA, epsLocal) * sA;
    }
  }

  const subA = buildTriBVH({ attributes: { position: new T.BufferAttribute(_filtTrisA.subarray(0, nA * 9), 3) }, index: null }, 8);
  const subB = buildTriBVH({ attributes: { position: new T.BufferAttribute(_filtTrisB.subarray(0, nB * 9), 3) }, index: null }, 8);
  if (!subA || !subB) return bestSq;
  return dualBvhDistSq(subA, subB, _identMat, bestSq, stopSq, eps);
}

function isStaticGeo(geometry, verMap, deformedSet = null) {
  if (deformedSet && deformedSet.has(geometry)) return false;
  const ver = geometry.attributes.position.version ?? 0;
  if (ver === 0) return true;
  if (deformedSet) return true;
  const prev = verMap.get(geometry);
  if (prev === ver) return true;
  verMap.set(geometry, ver);
  return false;
}

function getMaxEdgeLocal(geometry, clip = null) {
  const pos = clip?.clipPos ?? geometry.attributes.position;
  if (!pos || !pos.count) return Infinity;
  const ver = pos.version ?? 0;
  if (clip) {
    if (clip.maxEdge != null && (clip.clipPos || clip.maxEdgeVer === ver)) return clip.maxEdge;
  } else if (geometry.userData._nxMaxEdge != null && (ver === 0 || geometry.userData._nxMaxEdgeVer === ver)) {
    return geometry.userData._nxMaxEdge;
  }
  const idxArr = clip ? clip.indices : (geometry.index ? geometry.index.array : null);
  const n = clip ? clip.indices.length : (geometry.index ? geometry.index.count : pos.count);
  const pArr = !pos.isInterleavedBufferAttribute && pos.itemSize === 3 ? pos.array : null;
  let maxSq = 0;
  for (let i = 0; i + 2 < n; i += 3) {
    const i0 = idxArr ? idxArr[i] : i;
    const i1 = idxArr ? idxArr[i + 1] : i + 1;
    const i2 = idxArr ? idxArr[i + 2] : i + 2;
    let x0, y0, z0, x1, y1, z1, x2, y2, z2;
    if (pArr) {
      const o0 = i0 * 3, o1 = i1 * 3, o2 = i2 * 3;
      x0 = pArr[o0]; y0 = pArr[o0 + 1]; z0 = pArr[o0 + 2];
      x1 = pArr[o1]; y1 = pArr[o1 + 1]; z1 = pArr[o1 + 2];
      x2 = pArr[o2]; y2 = pArr[o2 + 1]; z2 = pArr[o2 + 2];
    } else {
      x0 = pos.getX(i0); y0 = pos.getY(i0); z0 = pos.getZ(i0);
      x1 = pos.getX(i1); y1 = pos.getY(i1); z1 = pos.getZ(i1);
      x2 = pos.getX(i2); y2 = pos.getY(i2); z2 = pos.getZ(i2);
    }
    const d0 = (x1 - x0) ** 2 + (y1 - y0) ** 2 + (z1 - z0) ** 2;
    const d1 = (x2 - x1) ** 2 + (y2 - y1) ** 2 + (z2 - z1) ** 2;
    const d2 = (x0 - x2) ** 2 + (y0 - y2) ** 2 + (z0 - z2) ** 2;
    const m = d0 > d1 ? (d0 > d2 ? d0 : d2) : (d1 > d2 ? d1 : d2);
    if (m > maxSq) maxSq = m;
  }
  const res = Math.sqrt(maxSq);
  if (clip) {
    clip.maxEdge = res;
    clip.maxEdgeVer = ver;
  } else {
    geometry.userData._nxMaxEdge = res;
    geometry.userData._nxMaxEdgeVer = ver;
  }
  return res;
}

function maxAxisScale(matrixWorld) {
  const e = matrixWorld.elements;
  const s0 = e[0] * e[0] + e[1] * e[1] + e[2] * e[2];
  const s1 = e[4] * e[4] + e[5] * e[5] + e[6] * e[6];
  const s2 = e[8] * e[8] + e[9] * e[9] + e[10] * e[10];
  return Math.sqrt(s0 > s1 ? (s0 > s2 ? s0 : s2) : (s1 > s2 ? s1 : s2));
}

/**
 * Exact global vertex-to-vertex squared distance (zero BVH builds).
 * By orthogonal optimality on every triangle face/edge, when `(L_A + L_B)^2 <= 0.012 * boxGap`,
 * global vertex-to-vertex distance is provably within `<= 3 mm` of exact surface-to-surface distance.
 */
function exactVertexDistSq(sa, i, sb, j, bestSq) {
  const mA = sa.meshes[i], clipA = sa.clips[i], boxA = sa.wBoxes[i];
  const mB = sb.meshes[j], clipB = sb.clips[j], boxB = sb.wBoxes[j];
  const wA = ensureWorldVerts(sa, i);
  const wB = ensureWorldVerts(sb, j);
  const vA = clipA ? clipA.verts : null;
  const vB = clipB ? clipB.verts : null;
  const lenA = vA ? vA.length : ((wA.length / 3) | 0);
  const lenB = vB ? vB.length : ((wB.length / 3) | 0);
  if (!lenA || !lenB) return bestSq;

  // 2-step alternating vertex seed
  let refX = (boxB.min.x + boxB.max.x) * 0.5;
  let refY = (boxB.min.y + boxB.max.y) * 0.5;
  let refZ = (boxB.min.z + boxB.max.z) * 0.5;
  let ax = 0, ay = 0, az = 0, bx = 0, by = 0, bz = 0;
  for (let step = 0; step < 2; step++) {
    let minD = Infinity;
    for (let k = 0; k < lenA; k++) {
      const o = (vA ? vA[k] : k) * 3;
      const dx = wA[o] - refX, dy = wA[o + 1] - refY, dz = wA[o + 2] - refZ;
      const d = dx * dx + dy * dy + dz * dz;
      if (d < minD) { minD = d; ax = wA[o]; ay = wA[o + 1]; az = wA[o + 2]; }
    }
    minD = Infinity;
    for (let k = 0; k < lenB; k++) {
      const o = (vB ? vB[k] : k) * 3;
      const dx = wB[o] - ax, dy = wB[o + 1] - ay, dz = wB[o + 2] - az;
      const d = dx * dx + dy * dy + dz * dz;
      if (d < minD) { minD = d; bx = wB[o]; by = wB[o + 1]; bz = wB[o + 2]; }
    }
    if (minD < bestSq) bestSq = minD;
    refX = bx; refY = by; refZ = bz;
  }

  // Filter A vertices against boxB
  const bx0 = boxB.min.x, by0 = boxB.min.y, bz0 = boxB.min.z;
  const bx1 = boxB.max.x, by1 = boxB.max.y, bz1 = boxB.max.z;
  let nA = 0;
  let fAx0 = Infinity, fAy0 = Infinity, fAz0 = Infinity;
  let fAx1 = -Infinity, fAy1 = -Infinity, fAz1 = -Infinity;
  for (let k = 0; k < lenA; k++) {
    const o = (vA ? vA[k] : k) * 3;
    const x = wA[o], y = wA[o + 1], z = wA[o + 2];
    const gx = x < bx0 ? bx0 - x : (x > bx1 ? x - bx1 : 0);
    if (gx * gx >= bestSq) continue;
    const gy = y < by0 ? by0 - y : (y > by1 ? y - by1 : 0);
    if (gx * gx + gy * gy >= bestSq) continue;
    const gz = z < bz0 ? bz0 - z : (z > bz1 ? z - bz1 : 0);
    if (gx * gx + gy * gy + gz * gz >= bestSq) continue;
    if ((nA + 1) * 3 > _filtTrisA.length) {
      const next = new Float32Array(_filtTrisA.length * 2);
      next.set(_filtTrisA);
      _filtTrisA = next;
    }
    const dst = nA * 3;
    _filtTrisA[dst] = x; _filtTrisA[dst + 1] = y; _filtTrisA[dst + 2] = z;
    if (x < fAx0) fAx0 = x; if (x > fAx1) fAx1 = x;
    if (y < fAy0) fAy0 = y; if (y > fAy1) fAy1 = y;
    if (z < fAz0) fAz0 = z; if (z > fAz1) fAz1 = z;
    nA++;
  }
  if (!nA) return bestSq;

  // Filter B vertices against tight AABB of surviving A vertices
  let nB = 0;
  for (let k = 0; k < lenB; k++) {
    const o = (vB ? vB[k] : k) * 3;
    const x = wB[o], y = wB[o + 1], z = wB[o + 2];
    const gx = x < fAx0 ? fAx0 - x : (x > fAx1 ? x - fAx1 : 0);
    if (gx * gx >= bestSq) continue;
    const gy = y < fAy0 ? fAy0 - y : (y > fAy1 ? y - fAy1 : 0);
    if (gx * gx + gy * gy >= bestSq) continue;
    const gz = z < fAz0 ? fAz0 - z : (z > fAz1 ? z - fAz1 : 0);
    if (gx * gx + gy * gy + gz * gz >= bestSq) continue;
    if ((nB + 1) * 3 > _filtTrisB.length) {
      const next = new Float32Array(_filtTrisB.length * 2);
      next.set(_filtTrisB);
      _filtTrisB = next;
    }
    const dst = nB * 3;
    _filtTrisB[dst] = x; _filtTrisB[dst + 1] = y; _filtTrisB[dst + 2] = z;
    nB++;
  }
  if (!nB) return bestSq;

  const fA = _filtTrisA, fB = _filtTrisB;
  const endA = nA * 3, endB = nB * 3;
  for (let oa = 0; oa < endA; oa += 3) {
    const x0 = fA[oa], y0 = fA[oa + 1], z0 = fA[oa + 2];
    for (let ob = 0; ob < endB; ob += 3) {
      const dx = x0 - fB[ob], dy = y0 - fB[ob + 1], dz = z0 - fB[ob + 2];
      const d = dx * dx + dy * dy + dz * dz;
      if (d < bestSq) bestSq = d;
    }
  }
  return bestSq;
}

function meshMeshDistSq(sa, i, sb, j, bestSq, stopSq, eps, verMap, deformedSet, gapSq = 0) {
  const mA = sa.meshes[i], clipA = sa.clips[i], sA = sa.uScales[i];
  const mB = sb.meshes[j], clipB = sb.clips[j], sB = sb.uScales[j];
  // When both meshes have fine triangles far apart, exact global vertex distance is provably <= 3 mm
  // from exact surface distance with zero BVH builds (skipped whenever triangles are large or close).
  if (stopSq === 0 && eps >= 0.003 && gapSq > 0.04) {
    const lA = getMaxEdgeLocal(mA.geometry, clipA) * maxAxisScale(mA.matrixWorld);
    const lB = getMaxEdgeLocal(mB.geometry, clipB) * maxAxisScale(mB.matrixWorld);
    const lSum = lA + lB;
    if (lSum * lSum <= 0.012 * Math.sqrt(gapSq)) {
      return exactVertexDistSq(sa, i, sb, j, bestSq);
    }
  }
  const staticA = isStaticGeo(mA.geometry, verMap, deformedSet);
  const staticB = isStaticGeo(mB.geometry, verMap, deformedSet);
  // In Stage 2a (`stopSq > 0`), avoid BVH builds on deforming meshes via fast AABB-culled scan;
  // in exact distance post-pass (`stopSq === 0`), go straight to per-version cached local BVHs when uniform.
  if ((!staticA || !staticB) && (stopSq > 0 || (sA === 0 && sB === 0))) {
    return deformingMeshDistSq(sa, i, sb, j, bestSq, stopSq, eps);
  }
  if (sB > 0) {
    const bvhA = getCachedLocalBVH(mA.geometry, clipA);
    const bvhB = getCachedLocalBVH(mB.geometry, clipB);
    if (!bvhA || !bvhB) return bestSq;
    _invMat.copy(mB.matrixWorld).invert();
    _matAB.multiplyMatrices(_invMat, mA.matrixWorld);
    const invSB = 1 / sB;
    const epsLocal = eps > 0 ? eps * Math.sqrt(invSB) : 0;
    return dualBvhDistSq(bvhA, bvhB, _matAB, bestSq * invSB, stopSq * invSB, epsLocal) * sB;
  }
  if (sA > 0) {
    const bvhA = getCachedLocalBVH(mA.geometry, clipA);
    const bvhB = getCachedLocalBVH(mB.geometry, clipB);
    if (!bvhA || !bvhB) return bestSq;
    _invMat.copy(mA.matrixWorld).invert();
    _matAB.multiplyMatrices(_invMat, mB.matrixWorld);
    const invSA = 1 / sA;
    const epsLocal = eps > 0 ? eps * Math.sqrt(invSA) : 0;
    return dualBvhDistSq(bvhB, bvhA, _matAB, bestSq * invSA, stopSq * invSA, epsLocal) * sA;
  }
  let wA = sa.wBvhs[i];
  if (!wA) { wA = buildWorldBVH(mA, clipA); sa.wBvhs[i] = wA; }
  let wB = sb.wBvhs[j];
  if (!wB) { wB = buildWorldBVH(mB, clipB); sb.wBvhs[j] = wB; }
  if (!wA || !wB) return bestSq;
  return dualBvhDistSq(wA, wB, _identMat, bestSq, stopSq, eps);
}

function worldBoxOfMesh(mesh, clip = null) {
  const local = refreshLocalBox(mesh.geometry, clip);
  if (!local) return null;
  return new T.Box3().copy(local).applyMatrix4(mesh.matrixWorld);
}

/** Fast world-AABB gap lower bound between parts `sa` and `sb`. */
function partBoxGapSq(sa, sb) {
  ensureFrameGeom(sa);
  ensureFrameGeom(sb);
  const boxesA = sa.wBoxes;
  const boxesB = sb.wBoxes;
  let minSq = Infinity;
  for (let i = 0; i < boxesA.length; i++) {
    const ba = boxesA[i];
    if (!ba) continue;
    for (let j = 0; j < boxesB.length; j++) {
      const bb = boxesB[j];
      if (!bb) continue;
      const g = boxBoxGapSq(ba, bb);
      if (g < minSq) minSq = g;
    }
  }
  return minSq;
}

/**
 * Exact 3D surface-to-surface distance between parts `sa` and `sb` via dual-tree `buildTriBVH`
 * (or exact world-AABB-culled distance for deforming meshes).
 */
function partSurfaceDistance3D(sa, sb, capDist, stopDist, eps, verMap, deformedSet = null) {
  ensureFrameGeom(sa);
  ensureFrameGeom(sb);
  const boxesA = sa.wBoxes;
  const boxesB = sb.wBoxes;

  let bestSq = Number.isFinite(capDist) ? capDist * capDist : Infinity;
  const stopSq = stopDist * stopDist;
  const pairs = [];
  for (let i = 0; i < boxesA.length; i++) {
    if (!boxesA[i]) continue;
    for (let j = 0; j < boxesB.length; j++) {
      if (!boxesB[j]) continue;
      const gapSq = boxBoxGapSq(boxesA[i], boxesB[j]);
      if (gapSq < bestSq) pairs.push([i, j, gapSq]);
    }
  }
  pairs.sort((a, b) => a[2] - b[2]);

  for (let k = 0; k < pairs.length; k++) {
    const [i, j, gapSq] = pairs[k];
    const cut = eps > 0 && Number.isFinite(bestSq) ? Math.max(0, Math.sqrt(bestSq) - eps) : Math.sqrt(bestSq);
    if (gapSq >= cut * cut) break;
    const dSq = meshMeshDistSq(sa, i, sb, j, bestSq, stopSq, eps, verMap, deformedSet, gapSq);
    if (dSq < bestSq) {
      bestSq = dSq;
      if (bestSq < stopSq || bestSq <= 1e-12) return Math.sqrt(bestSq);
    }
  }
  return Math.sqrt(bestSq);
}

// ---------------------------------------------------------------------------
// Pass 2: Boxes + BVH pre-filtering before `createSight` (fast crowd occlusion)
// ---------------------------------------------------------------------------

/** Single-material BVH raycast testing faces as drawn (matching `createSight` side culling). */
function bvhRayHitsAsDrawn(mesh, origin, dir, nearDist, farDist) {
  const bvh = getCachedLocalBVH(mesh.geometry, null);
  if (!bvh) return false;
  const mat = mesh.material;
  const side = mat.side;
  const detSign = side === T.DoubleSide ? 0 : (mesh.matrixWorld.determinant() < 0 ? -1 : 1);

  _invMat.copy(mesh.matrixWorld).invert();
  const ie = _invMat.elements;
  const ox = ie[0] * origin.x + ie[4] * origin.y + ie[8] * origin.z + ie[12];
  const oy = ie[1] * origin.x + ie[5] * origin.y + ie[9] * origin.z + ie[13];
  const oz = ie[2] * origin.x + ie[6] * origin.y + ie[10] * origin.z + ie[14];
  const dx = ie[0] * dir.x + ie[4] * dir.y + ie[8] * dir.z;
  const dy = ie[1] * dir.x + ie[5] * dir.y + ie[9] * dir.z;
  const dz = ie[2] * dir.x + ie[6] * dir.y + ie[10] * dir.z;

  const f32 = bvh.nodesF32;
  const i32 = bvh.nodesI32;
  const tris = bvh.tris;
  const invX = Math.abs(dx) > 1e-18 ? 1 / dx : (dx < 0 ? -1e18 : 1e18);
  const invY = Math.abs(dy) > 1e-18 ? 1 / dy : (dy < 0 ? -1e18 : 1e18);
  const invZ = Math.abs(dz) > 1e-18 ? 1 / dz : (dz < 0 ? -1e18 : 1e18);

  let sp = 0;
  _rayStack[sp++] = 0;
  while (sp > 0) {
    const off = _rayStack[--sp] * 8;
    let t1 = (f32[off] - ox) * invX;
    let t2 = (f32[off + 3] - ox) * invX;
    let tNear = t1 < t2 ? t1 : t2;
    let tFar = t1 > t2 ? t1 : t2;

    t1 = (f32[off + 1] - oy) * invY;
    t2 = (f32[off + 4] - oy) * invY;
    const tyNear = t1 < t2 ? t1 : t2;
    const tyFar = t1 > t2 ? t1 : t2;
    if (tyNear > tNear) tNear = tyNear;
    if (tyFar < tFar) tFar = tyFar;

    t1 = (f32[off + 2] - oz) * invZ;
    t2 = (f32[off + 5] - oz) * invZ;
    const tzNear = t1 < t2 ? t1 : t2;
    const tzFar = t1 > t2 ? t1 : t2;
    if (tzNear > tNear) tNear = tzNear;
    if (tzFar < tFar) tFar = tzFar;

    if (tFar < tNear || tFar < nearDist || tNear > farDist) continue;

    const meta0 = i32[off + 6];
    if (meta0 < 0) {
      const start = ~meta0;
      const count = i32[off + 7];
      for (let k = 0; k < count; k++) {
        const to = (start + k) * 9;
        const t = rayTriangle(ox, oy, oz, dx, dy, dz, tris, to);
        if (t > nearDist && t < farDist) {
          if (side === T.DoubleSide) return true;
          // Outward face normal dot ray-to-camera > 0 means drawn from camera's side (`FrontSide`)
          const e1x = tris[to + 3] - tris[to], e1y = tris[to + 4] - tris[to + 1], e1z = tris[to + 5] - tris[to + 2];
          const e2x = tris[to + 6] - tris[to], e2y = tris[to + 7] - tris[to + 1], e2z = tris[to + 8] - tris[to + 2];
          const nx = e1y * e2z - e1z * e2y;
          const ny = e1z * e2x - e1x * e2z;
          const nz = e1x * e2y - e1y * e2x;
          const dot = detSign * (nx * dx + ny * dy + nz * dz);
          if (side === T.FrontSide ? dot > 0 : dot < 0) return true;
        }
      }
    } else if (sp + 2 <= _rayStack.length) {
      _rayStack[sp++] = i32[off + 7];
      _rayStack[sp++] = meta0;
    }
  }
  return false;
}

/** Builds a tiny reusable 64-chunk linear AABB skip table for deforming meshes (30x faster than BVH). */
function getChunkBoxes(g, pos, idxArr, n) {
  const ver = pos.version ?? 0;
  let info = g.userData._nxChunkSkip;
  if (info && info.ver === ver && info.n === n) return info;
  const tris = (n / 3) | 0;
  const chunks = Math.min(64, Math.max(4, (tris / 48) | 0));
  const trisPer = Math.ceil(tris / chunks);
  if (!info || info.boxes.length < chunks * 6) {
    info = { ver: -1, n: 0, chunks: 0, trisPer: 0, boxes: new Float32Array(chunks * 6) };
    g.userData._nxChunkSkip = info;
  }
  const boxes = info.boxes;
  const pArr = !pos.isInterleavedBufferAttribute && pos.itemSize === 3 ? pos.array : null;
  let actual = 0;
  for (let c = 0; c < chunks; c++) {
    const start = c * trisPer * 3;
    if (start >= n) break;
    const end = Math.min(n, start + trisPer * 3);
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    if (pArr && idxArr) {
      for (let i = start; i < end; i++) {
        const o = idxArr[i] * 3;
        const x = pArr[o], y = pArr[o + 1], z = pArr[o + 2];
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
    } else if (pArr) {
      for (let i = start; i < end; i++) {
        const o = i * 3;
        const x = pArr[o], y = pArr[o + 1], z = pArr[o + 2];
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
    } else {
      for (let i = start; i < end; i++) {
        const vi = idxArr ? idxArr[i] : i;
        const x = pos.getX(vi), y = pos.getY(vi), z = pos.getZ(vi);
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
    }
    const bo = actual * 6;
    boxes[bo] = minX; boxes[bo + 1] = minY; boxes[bo + 2] = minZ;
    boxes[bo + 3] = maxX; boxes[bo + 4] = maxY; boxes[bo + 5] = maxZ;
    actual++;
  }
  info.ver = ver;
  info.n = n;
  info.chunks = actual;
  info.trisPer = trisPer;
  return info;
}

/** Zero-BVH direct raycast for deforming or small positive-det meshes (with 16-chunk AABB skip for large cloth). */
function rayMeshAsDrawn(mesh, origin, dir, nearDist, farDist) {
  const g = mesh.geometry;
  const pos = g.attributes.position;
  if (!pos || !pos.count) return false;
  const box = g.boundingBox;

  _invMat.copy(mesh.matrixWorld).invert();
  const ie = _invMat.elements;
  const ox = ie[0] * origin.x + ie[4] * origin.y + ie[8] * origin.z + ie[12];
  const oy = ie[1] * origin.x + ie[5] * origin.y + ie[9] * origin.z + ie[13];
  const oz = ie[2] * origin.x + ie[6] * origin.y + ie[10] * origin.z + ie[14];
  const dx = ie[0] * dir.x + ie[4] * dir.y + ie[8] * dir.z;
  const dy = ie[1] * dir.x + ie[5] * dir.y + ie[9] * dir.z;
  const dz = ie[2] * dir.x + ie[6] * dir.y + ie[10] * dir.z;
  const invX = Math.abs(dx) > 1e-18 ? 1 / dx : (dx < 0 ? -1e18 : 1e18);
  const invY = Math.abs(dy) > 1e-18 ? 1 / dy : (dy < 0 ? -1e18 : 1e18);
  const invZ = Math.abs(dz) > 1e-18 ? 1 / dz : (dz < 0 ? -1e18 : 1e18);

  if (box) {
    let t1 = (box.min.x - ox) * invX, t2 = (box.max.x - ox) * invX;
    let tNear = t1 < t2 ? t1 : t2, tFar = t1 > t2 ? t1 : t2;
    t1 = (box.min.y - oy) * invY; t2 = (box.max.y - oy) * invY;
    const tyNear = t1 < t2 ? t1 : t2, tyFar = t1 > t2 ? t1 : t2;
    if (tyNear > tNear) tNear = tyNear;
    if (tyFar < tFar) tFar = tyFar;
    t1 = (box.min.z - oz) * invZ; t2 = (box.max.z - oz) * invZ;
    const tzNear = t1 < t2 ? t1 : t2, tzFar = t1 > t2 ? t1 : t2;
    if (tzNear > tNear) tNear = tzNear;
    if (tzFar < tFar) tFar = tzFar;
    if (tFar < tNear || tFar < nearDist || tNear > farDist) return false;
  }

  const side = mesh.material.side;
  const checkFront = side === T.FrontSide;
  const checkBack = side === T.BackSide;
  const pArr = !pos.isInterleavedBufferAttribute && pos.itemSize === 3 ? pos.array : null;
  const idx = g.index;
  const idxArr = idx ? idx.array : null;
  const n = idx ? idx.count : pos.count;

  const scanRange = (start, end) => {
    for (let i = start; i + 2 < end; i += 3) {
      const i0 = idxArr ? idxArr[i] : i;
      const i1 = idxArr ? idxArr[i + 1] : i + 1;
      const i2 = idxArr ? idxArr[i + 2] : i + 2;
      let x0, y0, z0, x1, y1, z1, x2, y2, z2;
      if (pArr) {
        const o0 = i0 * 3, o1 = i1 * 3, o2 = i2 * 3;
        x0 = pArr[o0]; y0 = pArr[o0 + 1]; z0 = pArr[o0 + 2];
        x1 = pArr[o1]; y1 = pArr[o1 + 1]; z1 = pArr[o1 + 2];
        x2 = pArr[o2]; y2 = pArr[o2 + 1]; z2 = pArr[o2 + 2];
      } else {
        x0 = pos.getX(i0); y0 = pos.getY(i0); z0 = pos.getZ(i0);
        x1 = pos.getX(i1); y1 = pos.getY(i1); z1 = pos.getZ(i1);
        x2 = pos.getX(i2); y2 = pos.getY(i2); z2 = pos.getZ(i2);
      }
      const e1x = x1 - x0, e1y = y1 - y0, e1z = z1 - z0;
      const e2x = x2 - x0, e2y = y2 - y0, e2z = z2 - z0;
      const px = dy * e2z - dz * e2y;
      const py = dz * e2x - dx * e2z;
      const pz = dx * e2y - dy * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (det > -1e-12 && det < 1e-12) continue;
      // det = -(n . d): FrontSide (drawn facing camera) requires n . d > 0 => det < 0
      if (checkFront ? det >= 0 : (checkBack ? det <= 0 : false)) continue;
      const inv = 1 / det;
      const tx = ox - x0, ty = oy - y0, tz = oz - z0;
      const u = (tx * px + ty * py + tz * pz) * inv;
      if (u < 0 || u > 1) continue;
      const qx = ty * e1z - tz * e1y;
      const qy = tz * e1x - tx * e1z;
      const qz = tx * e1y - ty * e1x;
      const v = (dx * qx + dy * qy + dz * qz) * inv;
      if (v < 0 || u + v > 1) continue;
      const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
      if (t > nearDist && t < farDist) return true;
    }
    return false;
  };

  if (n >= 1536) {
    const info = getChunkBoxes(g, pos, idxArr, n);
    const boxes = info.boxes;
    const step = info.trisPer * 3;
    for (let c = 0; c < info.chunks; c++) {
      const bo = c * 6;
      let t1 = (boxes[bo] - ox) * invX, t2 = (boxes[bo + 3] - ox) * invX;
      let tNear = t1 < t2 ? t1 : t2, tFar = t1 > t2 ? t1 : t2;
      t1 = (boxes[bo + 1] - oy) * invY; t2 = (boxes[bo + 4] - oy) * invY;
      const tyNear = t1 < t2 ? t1 : t2, tyFar = t1 > t2 ? t1 : t2;
      if (tyNear > tNear) tNear = tyNear;
      if (tyFar < tFar) tFar = tyFar;
      t1 = (boxes[bo + 2] - oz) * invZ; t2 = (boxes[bo + 5] - oz) * invZ;
      const tzNear = t1 < t2 ? t1 : t2, tzFar = t1 > t2 ? t1 : t2;
      if (tzNear > tNear) tNear = tzNear;
      if (tzFar < tFar) tFar = tzFar;
      if (tFar < tNear || tFar < nearDist || tNear > farDist) continue;
      const start = c * step;
      if (scanRange(start, Math.min(n, start + step))) return true;
    }
    return false;
  }

  return scanRange(0, n);
}

/** Projects every potential occluder mesh in `root` to its 2D screen box + min depth once per Pass-2 frame. */
function buildFrameOccluderBoxes(root, camera, width, height, ignorePred, out) {
  out.length = 0;
  const near = camera.near ?? 0.05;
  const far = camera.far ?? 1000;
  const ortho = Boolean(camera.isOrthographicCamera);
  const viewMat = camera.matrixWorldInverse;
  const pe = camera.projectionMatrix.elements;
  const p0 = pe[0], p1 = pe[1], p3 = pe[3];
  const p4 = pe[4], p5 = pe[5], p7 = pe[7];
  const p8 = pe[8], p9 = pe[9], p11 = pe[11];
  const p12 = pe[12], p13 = pe[13], p15 = pe[15];
  const halfW = width * 0.5;
  const halfH = height * 0.5;
  const orthoSimple = ortho && p1 === 0 && p4 === 0 && p8 === 0 && p9 === 0;
  const oxScale = p0 * halfW;
  const oxOff = (p12 + 1) * halfW;
  const oyScale = -p5 * halfH;
  const oyOff = (1 - p13) * halfH;
  const layerMask = camera.layers ? camera.layers.mask : 1;

  function visit(o) {
    if (!o.visible || o.userData?.nxNoOcclude) return;
    if (ignorePred && ignorePred(o)) return;
    if (o.isMesh && (o.layers.mask & layerMask) !== 0 && isOccluderMesh(o)) {
      const g = o.geometry;
      const pos = g?.attributes?.position;
      if (pos?.count) {
        const triCount = ((g.index ? g.index.count : pos.count) / 3) | 0;
        const mat = o.material;
        const directSafe =
          !o.isInstancedMesh
          && !o.isBatchedMesh
          && !o.isSkinnedMesh
          && !Array.isArray(mat)
          && !mat.clippingPlanes?.length
          && o.matrixWorld.determinant() > 0;
        // Static large meshes (`version === 0`) share a cached local BVH; deforming meshes use chunk-skipped direct rays (0 BVH builds)
        const mode = !directSafe ? 2 : (triCount >= 200 && (pos.version ?? 0) === 0 ? 1 : 0);

        if (o.isInstancedMesh || o.isBatchedMesh) {
          out.push({ mesh: o, unbounded: true, mode: 2, triCount, x0: 0, y0: 0, x1: width, y1: height, minD: near });
        } else {
          const box = refreshLocalBox(g, null);
          if (box) {
            _mvMat.multiplyMatrices(viewMat, o.matrixWorld);
            const e = _mvMat.elements;
            const minX = box.min.x, minY = box.min.y, minZ = box.min.z;
            const maxX = box.max.x, maxY = box.max.y, maxZ = box.max.z;
            let sx0 = Infinity, sy0 = Infinity, sx1 = -Infinity, sy1 = -Infinity;
            let minD = Infinity;
            let anyFront = false;
            let anyBehind = false;

            if (orthoSimple) {
              const mx = (minX + maxX) * 0.5, my = (minY + maxY) * 0.5, mz = (minZ + maxZ) * 0.5;
              const hx = (maxX - minX) * 0.5, hy = (maxY - minY) * 0.5, hz = (maxZ - minZ) * 0.5;
              const dMid = -(e[2] * mx + e[6] * my + e[10] * mz + e[14]);
              const dHalf = Math.abs(e[2]) * hx + Math.abs(e[6]) * hy + Math.abs(e[10]) * hz;
              if (dMid + dHalf > near && dMid - dHalf < far) {
                anyFront = true;
                minD = Math.max(near, dMid - dHalf);
                const cxMid = e[0] * mx + e[4] * my + e[8] * mz + e[12];
                const cxHalf = Math.abs(e[0]) * hx + Math.abs(e[4]) * hy + Math.abs(e[8]) * hz;
                const cyMid = e[1] * mx + e[5] * my + e[9] * mz + e[13];
                const cyHalf = Math.abs(e[1]) * hx + Math.abs(e[5]) * hy + Math.abs(e[9]) * hz;
                const px0 = (cxMid - cxHalf) * oxScale + oxOff;
                const px1 = (cxMid + cxHalf) * oxScale + oxOff;
                const pyA = (cyMid - cyHalf) * oyScale + oyOff;
                const pyB = (cyMid + cyHalf) * oyScale + oyOff;
                sx0 = px0 < px1 ? px0 : px1;
                sx1 = px0 < px1 ? px1 : px0;
                sy0 = pyA < pyB ? pyA : pyB;
                sy1 = pyA < pyB ? pyB : pyA;
              }
            } else {
              for (let c = 0; c < 8; c++) {
                const lx = c & 1 ? maxX : minX;
                const ly = c & 2 ? maxY : minY;
                const lz = c & 4 ? maxZ : minZ;
                const cx = e[0] * lx + e[4] * ly + e[8] * lz + e[12];
                const cy = e[1] * lx + e[5] * ly + e[9] * lz + e[13];
                const cz = e[2] * lx + e[6] * ly + e[10] * lz + e[14];
                const d = -cz;
                if (d <= near) { anyBehind = true; continue; }
                if (d >= far) continue;
                anyFront = true;
                if (d < minD) minD = d;
                const clipX = p0 * cx + p4 * cy + p8 * cz + p12;
                const clipY = p1 * cx + p5 * cy + p9 * cz + p13;
                const clipW = p3 * cx + p7 * cy + p11 * cz + p15;
                const invW = Math.abs(clipW) > 1e-9 ? 1 / clipW : 1;
                const px = (clipX * invW + 1) * halfW;
                const py = (1 - clipY * invW) * halfH;
                if (px < sx0) sx0 = px; if (px > sx1) sx1 = px;
                if (py < sy0) sy0 = py; if (py > sy1) sy1 = py;
              }
              if (anyFront && anyBehind) {
                sx0 = 0; sy0 = 0; sx1 = width; sy1 = height; minD = near;
              }
            }
            if (anyFront && sx1 >= 0 && sx0 <= width && sy1 >= 0 && sy0 <= height) {
              out.push({ mesh: o, unbounded: false, mode, triCount, x0: sx0 - 1, y0: sy0 - 1, x1: sx1 + 1, y1: sy1 + 1, minD });
            }
          }
        }
      }
    }
    const kids = o.children;
    for (let i = 0; i < kids.length; i++) visit(kids[i]);
  }
  visit(root);
  if (out.length > 1) out.sort((a, b) => a.minD - b.minD);
  return out;
}

// ---------------------------------------------------------------------------
// Input validation, Owner, Allow & Stretch helpers
// ---------------------------------------------------------------------------

function parseLimits(overrides) {
  if (overrides != null && (typeof overrides !== 'object' || Array.isArray(overrides))) {
    throw new RangeError('auditSightCrossings: limits must be an object');
  }
  const share = limitOf(overrides, 'share');
  const span = limitOf(overrides, 'span');
  const seconds = limitOf(overrides, 'seconds');
  const gap = limitOf(overrides, 'gap');
  const near = limitOf(overrides, 'near');
  const depthRatio = limitOf(overrides, 'depthRatio');
  const grid = limitOf(overrides, 'grid');

  if (!Number.isInteger(grid) || grid < 1) throw new RangeError('auditSightCrossings: limits.grid must be an integer >= 1');
  if (!(Number.isFinite(share) && share > 0 && share <= 1)) throw new RangeError('auditSightCrossings: limits.share must lie in (0, 1]');
  if (!(Number.isFinite(span) && span >= 0)) throw new RangeError('auditSightCrossings: limits.span must be finite and >= 0');
  if (!(Number.isFinite(seconds) && seconds > 0)) throw new RangeError('auditSightCrossings: limits.seconds must be finite and > 0');
  if (!Number.isInteger(gap) || gap < 0) throw new RangeError('auditSightCrossings: limits.gap must be an integer >= 0');
  if (!(Number.isFinite(near) && near >= 0)) throw new RangeError('auditSightCrossings: limits.near must be finite and >= 0');
  if (!(Number.isFinite(depthRatio) && depthRatio > 1)) throw new RangeError('auditSightCrossings: limits.depthRatio must be finite and > 1');

  return { share, span, seconds, gap, near, depthRatio, grid };
}

function validateFramesContiguous(frameList) {
  if (!Number.isInteger(frameList[0])) {
    throw new RangeError('auditSightCrossings: frames must be consecutive integers (step 1)');
  }
  for (let i = 1; i < frameList.length; i++) {
    if (frameList[i] !== frameList[i - 1] + 1) {
      throw new RangeError('auditSightCrossings: frames must be consecutive integers (step 1); Pass 1 checks every frame');
    }
  }
}

function parseIgnore(ignore) {
  if (ignore == null) return null;
  if (typeof ignore === 'function') return ignore;
  if (typeof ignore === 'string') {
    if (!ignore.length) throw new RangeError('auditSightCrossings: ignore name must be non-empty');
    return (o) => o.name === ignore;
  }
  if (Array.isArray(ignore) || ignore instanceof Set) {
    const names = new Set();
    for (const item of ignore) {
      if (typeof item !== 'string' || !item.length) {
        throw new RangeError('auditSightCrossings: ignore must be a name, a list of names, or a function');
      }
      names.add(item);
    }
    return (o) => Boolean(o.name && names.has(o.name));
  }
  throw new RangeError('auditSightCrossings: ignore must be a name, a list of names, or a function');
}

const ownerAt = (part, frame) => (typeof part.owner === 'function' ? part.owner(frame) : part.owner);

function sameOwner(oa, ob) {
  if (!oa || !ob) return false;
  if (Array.isArray(oa)) {
    return Array.isArray(ob) ? oa.some((x) => ob.includes(x)) : oa.includes(ob);
  }
  if (Array.isArray(ob)) return ob.includes(oa);
  return oa === ob;
}

function matchesRuleSide(target, partId, owner) {
  if (target === partId) return true;
  if (!owner) return false;
  if (Array.isArray(owner)) return owner.includes(target);
  return target === owner;
}

function isAllowedAt(allow, a, b, oa, ob, t, tol) {
  for (let i = 0; i < allow.length; i++) {
    const rule = allow[i];
    if (!rule) continue;
    const fwd = matchesRuleSide(rule.a, a.id, oa) && matchesRuleSide(rule.b, b.id, ob);
    const rev = matchesRuleSide(rule.a, b.id, ob) && matchesRuleSide(rule.b, a.id, oa);
    if (!fwd && !rev) continue;
    if (rule.from != null && t < rule.from - tol) continue;
    if (rule.until != null && t > rule.until + tol) continue;
    return true;
  }
  return false;
}

function buildStretches(hits, gapFrames, loop, frameCount) {
  if (!hits.length) return [];
  const runs = [];
  for (let i = 0; i < hits.length; i++) {
    const h = hits[i];
    const cur = runs.length ? runs[runs.length - 1] : null;
    if (cur && h.k - cur[cur.length - 1].k <= gapFrames + 1) cur.push(h);
    else runs.push([h]);
  }
  if (loop && runs.length > 1) {
    const firstK = runs[0][0].k;
    const lastRun = runs[runs.length - 1];
    const lastK = lastRun[lastRun.length - 1].k;
    if (firstK + frameCount - lastK <= gapFrames + 1) {
      runs[0] = [...lastRun, ...runs[0]];
      runs.pop();
    }
  }
  return runs;
}

function stretchFrameSpan(run, frameCount) {
  if (run.length <= 1) return run.length;
  const firstK = run[0].k;
  const lastK = run[run.length - 1].k;
  return lastK >= firstK ? lastK - firstK + 1 : lastK + frameCount - firstK + 1;
}

function collectMeshesUnderInto(objs, set) {
  for (let i = 0; i < objs.length; i++) {
    const root = objs[i];
    if (!root) continue;
    const stack = [root];
    while (stack.length) {
      const o = stack.pop();
      if (o.isMesh) set.add(o);
      const kids = o.children;
      for (let k = 0; k < kids.length; k++) stack.push(kids[k]);
    }
  }
}

/** Collects adjacent handover `sameOwner` boundary frame indices for a dynamic-owner stretch. */
function dynamicBoundaryNearKs(pa, pb, run, gapFrames, loop, frameList, fps) {
  const frameCount = frameList.length;
  const out = [];
  const seen = new Set();
  const maxDualWalk = Math.ceil(0.5 * fps);

  const probeSide = (edgeK, dir) => {
    let startK = -1;
    for (let step = 1; step <= gapFrames + 1; step++) {
      const k = loop ? (edgeK + dir * step + frameCount) % frameCount : edgeK + dir * step;
      if (k < 0 || k >= frameCount) break;
      const oa = ownerAt(pa, frameList[k]);
      const ob = ownerAt(pb, frameList[k]);
      if (sameOwner(oa, ob)) {
        startK = k;
        break;
      }
    }
    if (startK < 0) return;

    // Sample the ownership-change boundary and any contiguous shared-hold frames
    for (let d = 0; d <= maxDualWalk; d++) {
      const k = loop ? (startK + dir * d + frameCount) % frameCount : startK + dir * d;
      if (k < 0 || k >= frameCount) break;
      const oa = ownerAt(pa, frameList[k]);
      const ob = ownerAt(pb, frameList[k]);
      if (!sameOwner(oa, ob)) break;
      const dualHold = (Array.isArray(oa) && oa.length > 1) || (Array.isArray(ob) && ob.length > 1);
      if (d === 0 || (d <= 6 && d % 3 === 0) || (dualHold && d % 3 === 0)) {
        if (!seen.has(k)) {
          seen.add(k);
          out.push(k);
        }
      }
      if (!dualHold && d >= 6) break;
    }
  };

  probeSide(run[run.length - 1].k, 1);
  probeSide(run[0].k, -1);
  return out;
}

// ---------------------------------------------------------------------------
// Main Audit Entry Point
// ---------------------------------------------------------------------------

/**
 * Finds hands, sleeves and tools of different owners that overlap along the camera's line of sight
 * for at least `seconds` while remaining at least `near` apart in 3D.
 */
export function auditSightCrossings({
  root,
  figures,
  camera,
  width,
  height,
  evalFrame,
  start = 0,
  end = null,
  frames = null,
  fps = 60,
  loop = false,
  tools = [],
  allow = [],
  ignore = null,
  limits = {},
} = {}) {
  const input = readAuditInput(
    { root, figures, camera, width, height, evalFrame, start, end, frames, fps, loop },
    { name: 'auditSightCrossings', needs: ['root', 'figures', 'camera', 'evalFrame', 'frames'] },
  );

  const L = parseLimits(limits);
  const frameList = input.frames;
  validateFramesContiguous(frameList);
  const ignorePred = parseIgnore(ignore);

  const minShare = L.share;
  const minSpan = L.span;
  const minSeconds = L.seconds;
  const gapFrames = L.gap;
  const nearLimit = L.near;
  const maxDepthRatio = L.depthRatio;
  const grid = L.grid;

  const parts = crossingParts(input.figures, tools);
  const states = parts.map((part) => ({
    part,
    meshClips: _partMeshClips.get(part) ?? null,
    meshes: [],
    inPic: false,
    cx0: 0,
    cy0: 0,
    cx1: 0,
    cy1: 0,
    fineDone: false,
    fine: false,
    tileDone: false,
    tileX0: 0,
    tileY0: 0,
    tileX1: 0,
    tileY1: 0,
    tileMin: null,
    screen: new Float32Array(0),
    triCount: 0,
    sx0: 0,
    sy0: 0,
    sx1: 0,
    sy1: 0,
    areaPx2: -1,
  }));

  const pairDefs = [];
  for (let i = 0; i < parts.length; i++) {
    const a = parts[i];
    const dynA = typeof a.owner === 'function';
    for (let j = i + 1; j < parts.length; j++) {
      const b = parts[j];
      const dynB = typeof b.owner === 'function';
      if (!dynA && !dynB && sameOwner(a.owner, b.owner)) continue;
      pairDefs.push({ i, j, dynamic: dynA || dynB });
    }
  }

  const frameCount = frameList.length;
  const view = input.view;
  const cam = view.camera;
  const W = view.width;
  const H = view.height;

  const zMinA = new Float32Array(grid * grid);
  const zMaxA = new Float32Array(grid * grid);
  const zMinB = new Float32Array(grid * grid);

  const checked = {
    figures: Object.keys(input.figures).length,
    parts: parts.length,
    pairs: pairDefs.length,
    frames: frameCount,
    inPicture: 0,
  };
  const dropped = { short: 0, near: 0, hidden: 0, far: 0, allowed: 0 };
  const allowedList = [];

  const hitsByPair = new Map();
  const prevPairGenA = new Int32Array(pairDefs.length);
  const prevPairGenB = new Int32Array(pairDefs.length);
  const prevPairHit = new Array(pairDefs.length);
  const geoInitVer = new WeakMap();
  const deformedGeos = new Set();
  const camPV = new T.Matrix4();

  // ── Pass 1: every frame (2D broadphase + fused min-depth tiles only) ──────
  for (let k = 0; k < frameCount; k++) {
    const f = frameList[k];
    input.pose(f);
    const perspective = !cam.isOrthographicCamera;
    const pe = cam.projectionMatrix.elements;
    const p0 = pe[0], p5 = pe[5], p8 = pe[8], p9 = pe[9];
    camPV.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    const camPVEl = camPV.elements;

    for (let pi = 0; pi < states.length; pi++) {
      const st = states[pi];
      if (coarseProject(st, cam, W, H)) checked.inPicture++;
      // Track which part geometries deform across frames so Pass 2 caches BVHs only on static ones
      const ms = st.meshes;
      for (let mi = 0; mi < ms.length; mi++) {
        const g = ms[mi].geometry;
        const v = g.attributes.position.version ?? 0;
        const prev = geoInitVer.get(g);
        if (prev === undefined) geoInitVer.set(g, v);
        else if (prev !== v) deformedGeos.add(g);
      }
    }

    for (let pd = 0; pd < pairDefs.length; pd++) {
      const def = pairDefs[pd];
      const sa = states[def.i];
      const sb = states[def.j];
      if (!sa.inPic || !sb.inPic) continue;

      const oa = def.dynamic ? ownerAt(sa.part, f) : sa.part.owner;
      const ob = def.dynamic ? ownerAt(sb.part, f) : sb.part.owner;
      if (def.dynamic && sameOwner(oa, ob)) continue;

      // Coarse 2D overlap broadphase
      if (Math.min(W, sa.cx1, sb.cx1) - Math.max(0, sa.cx0, sb.cx0) < minSpan) continue;
      if (Math.min(H, sa.cy1, sb.cy1) - Math.max(0, sa.cy0, sb.cy0) < minSpan) continue;

      if (!ensurePartTileFast(sa, cam, camPVEl, W, H, grid, perspective)) continue;
      if (!ensurePartTileFast(sb, cam, camPVEl, W, H, grid, perspective)) continue;

      const gA = sa.cacheGen ?? 0;
      const gB = sb.cacheGen ?? 0;
      if (gA > 0 && gB > 0 && prevPairGenA[pd] === gA && prevPairGenB[pd] === gB) {
        const cached = prevPairHit[pd];
        if (cached) {
          let list = hitsByPair.get(pd);
          if (!list) { list = []; hitsByPair.set(pd, list); }
          list.push({
            k, f,
            share: cached.share,
            minDepthGap: cached.minDepthGap,
            minRayDist: cached.minRayDist,
            meanRatio: cached.meanRatio,
            aFront: cached.aFront,
            shared: cached.shared,
            oa, ob,
          });
        }
        continue;
      }

      prevPairGenA[pd] = gA;
      prevPairGenB[pd] = gB;
      prevPairHit[pd] = null;

      const ix0 = Math.max(0, sa.sx0, sb.sx0);
      const iy0 = Math.max(0, sa.sy0, sb.sy0);
      const ix1 = Math.min(W, sa.sx1, sb.sx1);
      const iy1 = Math.min(H, sa.sy1, sb.sy1);
      const iw = ix1 - ix0;
      const ih = iy1 - iy0;
      if (iw < minSpan || ih < minSpan) continue;

      if (!tileOverlapsWindow(sa, ix0, iy0, ix1, iy1) || !tileOverlapsWindow(sb, ix0, iy0, ix1, iy1)) continue;

      const reuseA = canReusePartTile(sa, iw, ih, minSpan);
      const reuseB = canReusePartTile(sb, iw, ih, minSpan);
      const cmpW = reuseA && reuseB ? Math.min(grid, Math.max(16, Math.ceil(iw))) : grid;
      const cmpH = reuseA && reuseB ? Math.min(grid, Math.max(16, Math.ceil(ih))) : grid;
      const cellW = iw / cmpW;
      const cellH = ih / cmpH;

      let shared = 0;
      let ox0 = cmpW, oy0 = cmpH, ox1 = -1, oy1 = -1;
      let minDepthGap = Infinity;
      let minRayDist = Infinity;
      let sumRatio = 0;
      let aFront = 0;

      if (reuseA && reuseB) {
        // Direct tile-to-tile overlap check with zero intermediate buffer copy
        const tMinA = sa.tileMin, twA = sa.tileW, thA = sa.tileH;
        const scaleXA = twA / (sa.tileX1 - sa.tileX0), scaleYA = thA / (sa.tileY1 - sa.tileY0);
        const offXA = (ix0 + 0.5 * cellW - sa.tileX0) * scaleXA, stepXA = cellW * scaleXA;
        const offYA = (iy0 + 0.5 * cellH - sa.tileY0) * scaleYA, stepYA = cellH * scaleYA;
        const maxCA = twA - 1, maxRA = thA - 1;

        const tMinB = sb.tileMin, twB = sb.tileW, thB = sb.tileH;
        const scaleXB = twB / (sb.tileX1 - sb.tileX0), scaleYB = thB / (sb.tileY1 - sb.tileY0);
        const offXB = (ix0 + 0.5 * cellW - sb.tileX0) * scaleXB, stepXB = cellW * scaleXB;
        const offYB = (iy0 + 0.5 * cellH - sb.tileY0) * scaleYB, stepYB = cellH * scaleYB;
        const maxCB = twB - 1, maxRB = thB - 1;

        for (let gy = 0; gy < cmpH; gy++) {
          let tyA = (offYA + gy * stepYA) | 0;
          if (tyA < 0) tyA = 0; else if (tyA > maxRA) tyA = maxRA;
          let tyB = (offYB + gy * stepYB) | 0;
          if (tyB < 0) tyB = 0; else if (tyB > maxRB) tyB = maxRB;
          const rowA = tyA * twA, rowB = tyB * twB;
          const ny = perspective ? 1 - ((iy0 + (gy + 0.5) * cellH) / H) * 2 : 0;
          const ry = perspective ? (ny + p9) / p5 : 0;
          for (let gx = 0; gx < cmpW; gx++) {
            let txA = (offXA + gx * stepXA) | 0;
            if (txA < 0) txA = 0; else if (txA > maxCA) txA = maxCA;
            const za = tMinA[rowA + txA];
            if (za === Infinity) continue;
            let txB = (offXB + gx * stepXB) | 0;
            if (txB < 0) txB = 0; else if (txB > maxCB) txB = maxCB;
            const zb = tMinB[rowB + txB];
            if (zb === Infinity) continue;
            shared++;
            if (gx < ox0) ox0 = gx;
            if (gx > ox1) ox1 = gx;
            if (gy < oy0) oy0 = gy;
            if (gy > oy1) oy1 = gy;
            const aIsFront = za < zb;
            if (aIsFront) aFront++;
            const dNear = aIsFront ? za : zb;
            const dFar = aIsFront ? zb : za;
            const gapZ = dFar - dNear;
            if (gapZ < minDepthGap) minDepthGap = gapZ;
            let rayDist = gapZ;
            if (perspective) {
              const nx = ((ix0 + (gx + 0.5) * cellW) / W) * 2 - 1;
              const rx = (nx + p8) / p0;
              rayDist = gapZ * Math.hypot(1, rx, ry);
            }
            if (rayDist < minRayDist) minRayDist = rayDist;
            sumRatio += dFar / Math.max(1e-4, dNear);
          }
        }
      } else {
        if (!fillWindowMinDepth(sa, cam, ix0, iy0, ix1, iy1, W, H, grid, cmpW, cmpH, minSpan, perspective, zMinA)) continue;
        if (!fillWindowMinDepth(sb, cam, ix0, iy0, ix1, iy1, W, H, grid, cmpW, cmpH, minSpan, perspective, zMinB)) continue;
        for (let gy = 0; gy < cmpH; gy++) {
          const row = gy * cmpW;
          const ny = perspective ? 1 - ((iy0 + (gy + 0.5) * cellH) / H) * 2 : 0;
          const ry = perspective ? (ny + p9) / p5 : 0;
          for (let gx = 0; gx < cmpW; gx++) {
            const idx = row + gx;
            const za = zMinA[idx];
            const zb = zMinB[idx];
            if (za === Infinity || zb === Infinity) continue;
            shared++;
            if (gx < ox0) ox0 = gx;
            if (gx > ox1) ox1 = gx;
            if (gy < oy0) oy0 = gy;
            if (gy > oy1) oy1 = gy;
            const aIsFront = za < zb;
            if (aIsFront) aFront++;
            const dNear = aIsFront ? za : zb;
            const dFar = aIsFront ? zb : za;
            const gapZ = dFar - dNear;
            if (gapZ < minDepthGap) minDepthGap = gapZ;
            let rayDist = gapZ;
            if (perspective) {
              const nx = ((ix0 + (gx + 0.5) * cellW) / W) * 2 - 1;
              const rx = (nx + p8) / p0;
              rayDist = gapZ * Math.hypot(1, rx, ry);
            }
            if (rayDist < minRayDist) minRayDist = rayDist;
            sumRatio += dFar / Math.max(1e-4, dNear);
          }
        }
      }
      if (!shared) continue;

      const spanW = (ox1 - ox0 + 1) * cellW;
      const spanH = (oy1 - oy0 + 1) * cellH;
      if (spanW < minSpan || spanH < minSpan) continue;

      const areaA = sa.areaPx2;
      const areaB = sb.areaPx2;
      const minArea = Math.min(areaA, areaB);
      const overlapPx2 = shared * cellW * cellH;
      const share = Math.min(1, overlapPx2 / Math.max(1e-6, minArea));
      if (share < minShare) continue;

      const hitRec = {
        k,
        f,
        share,
        minDepthGap,
        minRayDist,
        meanRatio: sumRatio / shared,
        aFront,
        shared,
        oa,
        ob,
      };
      prevPairHit[pd] = hitRec;
      let list = hitsByPair.get(pd);
      if (!list) {
        list = [];
        hitsByPair.set(pd, list);
      }
      list.push(hitRec);
    }
  }

  // ── Build stretches first, filter short, apply whole-stretch `allow` ──────
  const allowTol = 1 / input.fps + 1e-9;
  const candidates = [];
  for (const [pd, hits] of hitsByPair.entries()) {
    const def = pairDefs[pd];
    const pa = states[def.i].part;
    const pb = states[def.j].part;
    const runs = buildStretches(hits, gapFrames, input.loop, frameCount);

    for (let r = 0; r < runs.length; r++) {
      const run = runs[r];
      const spanFrames = stretchFrameSpan(run, frameCount);
      if (spanFrames / input.fps < minSeconds - 1e-9) {
        dropped.short++;
        continue;
      }

      // A stretch is allowed only when `allow` covers every hit (with 1-frame tolerance), and is always listed
      if (allow?.length && run.every((h) => isAllowedAt(allow, pa, pb, h.oa, h.ob, h.f / input.fps, allowTol))) {
        dropped.allowed++;
        let peak = run[0];
        let minGap = run[0].minDepthGap;
        for (let i = 1; i < run.length; i++) {
          if (run[i].share > peak.share) peak = run[i];
          if (run[i].minDepthGap < minGap) minGap = run[i].minDepthGap;
        }
        const aInFront = peak.aFront >= peak.shared * 0.5;
        const id = aInFront ? pa.id : pb.id;
        const other = aInFront ? pb.id : pa.id;
        const seconds = spanFrames / input.fps;
        allowedList.push({
          code: 'SIGHT_CROSSING',
          id,
          with: other,
          frame: run[0].f,
          until: run[run.length - 1].f,
          seconds: +seconds.toFixed(3),
          share: +peak.share.toFixed(3),
          gap: +minGap.toFixed(3),
          message: `${id} crosses in front of ${other} for ${seconds.toFixed(2)} s (frames ${run[0].f}-${run[run.length - 1].f}, allowed)`,
        });
        continue;
      }

      // Select every third frame (aligned to k % 3 === 0 so stretches share Pass-2 poses) plus the nearest-depth hit
      let nearestIdx = 0;
      for (let i = 1; i < run.length; i++) {
        if (run[i].minDepthGap < run[nearestIdx].minDepthGap) nearestIdx = i;
      }
      const pickSet = new Set([nearestIdx]);
      for (let i = 0; i < run.length; i++) {
        if (run[i].k % 3 === 0) pickSet.add(i);
      }
      if (pickSet.size === 1 && run.length > 1) pickSet.add(0);
      const sampleHits = [...pickSet].map((idx) => run[idx]);

      // Non-overlapping surface gap along one ray < nearLimit guarantees true 3D distance < nearLimit
      let earlyNear = false;
      for (let i = 0; i < sampleHits.length; i++) {
        if (sampleHits[i].minRayDist < nearLimit) {
          earlyNear = true;
          break;
        }
      }
      if (earlyNear) {
        dropped.near++;
        continue;
      }

      const nearOnlyKs = def.dynamic
        ? dynamicBoundaryNearKs(pa, pb, run, gapFrames, input.loop, frameList, input.fps)
        : [];

      candidates.push({
        def,
        run,
        spanFrames,
        sampleHits,
        nearOnlyKs,
        nearestK: run[nearestIdx].k,
        nearDrop: false,
        anyQualifying: false,
        allFar: true,
        minDist3D: Infinity,
        minSurfGap: Infinity,
        boxGapByK: new Map(),
        measuredKs: new Set(),
      });
    }
  }

  // ── Pass 2: verify lasting stretches (near BVH, occlusion boxes+BVH+createSight, perspective ratio) ─
  if (candidates.length > 0) {
    const distVerMap = new WeakMap();
    let hotSightMeshes = null;
    const sightIgnore = (o) => {
      if (ignorePred && ignorePred(o)) return true;
      if (hotSightMeshes && o.isMesh && !hotSightMeshes.has(o)) return true;
      return false;
    };
    const sight = createSight(root, view, { ignore: sightIgnore });

    const measureSurfGap = (sa, sb, hit, camPVEl, perspective) => {
      const aFront = hit.aFront >= hit.shared * 0.5;
      const sFront = aFront ? sa : sb;
      const sBack = aFront ? sb : sa;
      if (!projectFine(sFront, cam, W, H, true)) return Infinity;
      if (!ensurePartTileFast(sBack, cam, camPVEl, W, H, grid, perspective)) return Infinity;
      const ix0 = Math.max(0, sFront.sx0, sBack.sx0);
      const iy0 = Math.max(0, sFront.sy0, sBack.sy0);
      const ix1 = Math.min(W, sFront.sx1, sBack.sx1);
      const iy1 = Math.min(H, sFront.sy1, sBack.sy1);
      if (!(ix1 > ix0 && iy1 > iy0)) return Infinity;
      const gW = Math.min(grid, Math.max(24, Math.ceil(ix1 - ix0)));
      const gH = Math.min(grid, Math.max(24, Math.ceil(iy1 - iy0)));
      if (!rasterDepth(sFront, ix0, iy0, ix1, iy1, gW, gH, perspective, zMinA, zMaxA)) return Infinity;
      if (!fillWindowMinDepth(sBack, cam, ix0, iy0, ix1, iy1, W, H, grid, gW, gH, minSpan, perspective, zMinB)) return Infinity;
      let minGap = Infinity;
      const total = gW * gH;
      for (let i = 0; i < total; i++) {
        const zf = zMinA[i], zb = zMinB[i];
        if (zf === Infinity || zb === Infinity) continue;
        const raw = zb - zMaxA[i];
        const g = raw > 0 ? raw : 0;
        if (g < minGap) minGap = g;
      }
      return minGap;
    };

    const nearestKs = new Set();
    const otherKs = new Set();
    const byFrame = new Map();
    const addJob = (k, cand, hit, isPriority) => {
      if (isPriority) nearestKs.add(k);
      else otherKs.add(k);
      let list = byFrame.get(k);
      if (!list) {
        list = [];
        byFrame.set(k, list);
      }
      list.push([cand, hit]);
    };

    for (let ci = 0; ci < candidates.length; ci++) {
      const cand = candidates[ci];
      // Check dynamic handover boundary frames first so real handover grips drop immediately
      for (let ni = 0; ni < cand.nearOnlyKs.length; ni++) {
        addJob(cand.nearOnlyKs[ni], cand, null, true);
      }
      for (let si = 0; si < cand.sampleHits.length; si++) {
        const hit = cand.sampleHits[si];
        // Prioritize shared k%3===0 frames and close-gap nearestKs so crowd stretches resolve together
        const prio = (hit.k % 3 === 0) || (hit.k === cand.nearestK && hit.minDepthGap < 0.25);
        addJob(hit.k, cand, hit, prio);
      }
    }

    const orderedKs = [
      ...[...nearestKs].sort((a, b) => a - b),
      ...[...otherKs].filter((k) => !nearestKs.has(k)).sort((a, b) => a - b),
    ];

    const occlBoxes = [];
    const sampleCells = [];

    const sameOwnerPartsObjects = (oa, ob, frame) => {
      const objs = [];
      for (let pi = 0; pi < parts.length; pi++) {
        const p = parts[pi];
        const po = ownerAt(p, frame);
        if (!po) continue;
        if ((oa && sameOwner(po, oa)) || (ob && sameOwner(po, ob))) {
          for (let oi = 0; oi < p.objects.length; oi++) {
            const o = p.objects[oi];
            if (o && !objs.includes(o)) objs.push(o);
          }
        }
      }
      return objs;
    };

    for (let oi = 0; oi < orderedKs.length; oi++) {
      const k = orderedKs[oi];
      const jobs = byFrame.get(k);
      let anyLive = false;
      for (let j = 0; j < jobs.length; j++) {
        if (!jobs[j][0].nearDrop) { anyLive = true; break; }
      }
      if (!anyLive) continue;

      const f = frameList[k];
      input.pose(f);
      const perspective = !cam.isOrthographicCamera;
      camPV.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      const camPVEl = camPV.elements;
      const refreshedParts = new Set();

      const ensurePart = (pi) => {
        if (refreshedParts.has(pi)) return states[pi];
        refreshedParts.add(pi);
        coarseProject(states[pi], cam, W, H);
        return states[pi];
      };

      // Stage 2a: exact BVH `near` check for every live job on frame `k`
      const needOccl = [];
      for (let j = 0; j < jobs.length; j++) {
        const [cand, hit] = jobs[j];
        if (cand.nearDrop) continue;

        const sa = ensurePart(cand.def.i);
        const sb = ensurePart(cand.def.j);
        if (!sa.meshes.length || !sb.meshes.length) continue;

        const bGapSq = partBoxGapSq(sa, sb);
        if (hit) cand.boxGapByK.set(k, bGapSq);
        if (bGapSq < nearLimit * nearLimit) {
          const nearDist = partSurfaceDistance3D(sa, sb, nearLimit, nearLimit, 0, distVerMap, deformedGeos);
          if (nearDist < nearLimit) {
            cand.minDist3D = nearDist;
            cand.nearDrop = true;
            continue;
          }
        }
        // Boundary near-only job (dynamic handover check): never affects occlusion/far/distance
        if (!hit) continue;

        const isFar = perspective && hit.meanRatio > maxDepthRatio;
        if (!isFar) cand.allFar = false;

        if (!isFar && !cand.anyQualifying) {
          needOccl.push([cand, hit, sa, sb]);
        }
      }

      // Stage 2b: boxes + direct/BVH rays before `createSight` ONLY for non-far, not-yet-visible stretches
      if (needOccl.length > 0) {
        const ownerMeshCache = new Map();
        const getButMeshes = (sa, sb, hit) => {
          const key = `${sa.part.id}|${sb.part.id}`;
          let entry = ownerMeshCache.get(key);
          if (entry) return entry;
          const objs = [...sa.part.objects, ...sb.part.objects];
          const extra = sameOwnerPartsObjects(hit.oa, hit.ob, f);
          for (let ei = 0; ei < extra.length; ei++) {
            if (!objs.includes(extra[ei])) objs.push(extra[ei]);
          }
          const meshSet = new Set();
          collectMeshesUnderInto(objs, meshSet);
          entry = { objs, meshSet };
          ownerMeshCache.set(key, entry);
          return entry;
        };

        // Fast temporal check: if a stretch's previous blocking mesh still hides every sample point
        // on this frame, skip rebuilding scene occluder boxes for it completely (100% exact).
        const layerMask = cam.layers ? cam.layers.mask : 1;
        const validBlockerCache = new Map();
        const isStillValidBlocker = (mesh) => {
          let ok = validBlockerCache.get(mesh);
          if (ok !== undefined) return ok;
          ok = false;
          if (
            mesh?.isMesh
            && (mesh.layers.mask & layerMask) !== 0
            && isOccluderMesh(mesh)
            && !mesh.isInstancedMesh
            && !mesh.isBatchedMesh
            && !mesh.isSkinnedMesh
            && !Array.isArray(mesh.material)
            && !mesh.material.clippingPlanes?.length
            && mesh.matrixWorld.determinant() > 0
          ) {
            let cur = mesh;
            let inRoot = false;
            let vis = true;
            while (cur) {
              if (!cur.visible || cur.userData?.nxNoOcclude || (ignorePred && ignorePred(cur))) {
                vis = false;
                break;
              }
              if (cur === root) { inRoot = true; break; }
              cur = cur.parent;
            }
            if (vis && inRoot && refreshLocalBox(mesh.geometry, null)) ok = true;
          }
          validBlockerCache.set(mesh, ok);
          return ok;
        };

        let occlBoxesBuilt = false;
        const deferredSight = [];
        const frameHot = new Set();

        for (let ni = 0; ni < needOccl.length; ni++) {
          const [cand, hit, sa, sb] = needOccl[ni];
          if (cand.anyQualifying) continue;
          if (!ensurePartTileFast(sa, cam, camPVEl, W, H, grid, perspective)) continue;
          if (!ensurePartTileFast(sb, cam, camPVEl, W, H, grid, perspective)) continue;

          const ix0 = Math.max(0, sa.sx0, sb.sx0);
          const iy0 = Math.max(0, sa.sy0, sb.sy0);
          const ix1 = Math.min(W, sa.sx1, sb.sx1);
          const iy1 = Math.min(H, sa.sy1, sb.sy1);
          const iw = ix1 - ix0, ih = iy1 - iy0;
          if (!(iw > 0 && ih > 0)) continue;
          const gW = Math.min(grid, Math.max(16, Math.ceil(iw)));
          const gH = Math.min(grid, Math.max(16, Math.ceil(ih)));
          if (!fillWindowMinDepth(sa, cam, ix0, iy0, ix1, iy1, W, H, grid, gW, gH, minSpan, perspective, zMinA)) continue;
          if (!fillWindowMinDepth(sb, cam, ix0, iy0, ix1, iy1, W, H, grid, gW, gH, minSpan, perspective, zMinB)) continue;

          const cellW = iw / gW;
          const cellH = ih / gH;
          sampleCells.length = 0;
          for (let gy = 0; gy < gH; gy++) {
            const row = gy * gW;
            for (let gx = 0; gx < gW; gx++) {
              const za = zMinA[row + gx];
              const zb = zMinB[row + gx];
              if (za === Infinity || zb === Infinity) continue;
              // Test from the back part's front surface so a wall in front OR between hides the crossing
              sampleCells.push(gx, gy, za > zb ? za : zb);
            }
          }
          const total = sampleCells.length / 3;
          if (!total) continue;

          const { objs: butObjs, meshSet: butMeshes } = getButMeshes(sa, sb, hit);
          const picks = Math.min(5, total);

          const lastB = cand.lastBlocker;
          if (lastB && !butMeshes.has(lastB) && isStillValidBlocker(lastB)) {
            const g = lastB.geometry;
            const triC = ((g.index ? g.index.count : g.attributes.position.count) / 3) | 0;
            const useBvh = triC >= 200 && (g.attributes.position.version ?? 0) === 0;
            let allHit = true;
            for (let s = 0; s < picks; s++) {
              const idx = Math.floor(((s + 0.5) / picks) * total) * 3;
              const px = ix0 + (sampleCells[idx] + 0.5) * cellW;
              const py = iy0 + (sampleCells[idx + 1] + 0.5) * cellH;
              const zBack = sampleCells[idx + 2];
              unprojectPixelToWorld(px, py, zBack, cam, W, H, _rayPoint);
              view.toCamera(_rayPoint, _toCam);
              if (!(_toCam.distance > 0.002)) { allHit = false; break; }
              const hitB = useBvh
                ? bvhRayHitsAsDrawn(lastB, _rayPoint, _toCam.direction, 0.002, _toCam.distance)
                : rayMeshAsDrawn(lastB, _rayPoint, _toCam.direction, 0.002, _toCam.distance);
              if (!hitB) { allHit = false; break; }
            }
            if (allHit) continue;
          }

          if (!occlBoxesBuilt) {
            buildFrameOccluderBoxes(root, cam, W, H, ignorePred, occlBoxes);
            occlBoxesBuilt = true;
          }

          const sightPoints = [];
          let visibleFound = false;

          for (let s = 0; s < picks; s++) {
            const idx = Math.floor(((s + 0.5) / picks) * total) * 3;
            const px = ix0 + (sampleCells[idx] + 0.5) * cellW;
            const py = iy0 + (sampleCells[idx + 1] + 0.5) * cellH;
            const zBack = sampleCells[idx + 2];

            // 1. 2D screen box + depth pre-filter (preserves minD ascending order, promoting prior blocker first)
            const fastMatches = [];
            const sightMatches = [];
            let priorOb = null;
            for (let oi2 = 0; oi2 < occlBoxes.length; oi2++) {
              const ob = occlBoxes[oi2];
              if (butMeshes.has(ob.mesh)) continue;
              if (!ob.unbounded) {
                if (px < ob.x0 || px > ob.x1 || py < ob.y0 || py > ob.y1) continue;
                if (ob.minD >= zBack - 0.002) continue;
              }
              if (ob.mode === 2) {
                sightMatches.push(ob.mesh);
              } else if (ob.mesh === lastB) {
                priorOb = ob;
              } else {
                fastMatches.push(ob);
              }
            }

            if (!priorOb && fastMatches.length === 0 && sightMatches.length === 0) {
              visibleFound = true;
              break;
            }

            // 2. Fast local-box + direct/BVH ray checks before `createSight` (lazy BVH promotion on hot cloth)
            unprojectPixelToWorld(px, py, zBack, cam, W, H, _rayPoint);
            view.toCamera(_rayPoint, _toCam);
            if (!(_toCam.distance > 0.002)) {
              visibleFound = true;
              break;
            }

            const testFast = (ob) => (
              ob.mode === 1
                ? bvhRayHitsAsDrawn(ob.mesh, _rayPoint, _toCam.direction, 0.002, _toCam.distance)
                : rayMeshAsDrawn(ob.mesh, _rayPoint, _toCam.direction, 0.002, _toCam.distance)
            );

            let blocked = false;
            if (priorOb && testFast(priorOb)) {
              blocked = true;
            }
            if (!blocked) {
              for (let fi = 0; fi < fastMatches.length; fi++) {
                const ob = fastMatches[fi];
                if (testFast(ob)) {
                  cand.lastBlocker = ob.mesh;
                  blocked = true;
                  break;
                }
              }
            }
            if (blocked) continue;

            if (sightMatches.length === 0) {
              visibleFound = true;
              break;
            }

            for (let si2 = 0; si2 < sightMatches.length; si2++) frameHot.add(sightMatches[si2]);
            sightPoints.push({ point: _rayPoint.clone(), butObjs, matches: sightMatches });
          }

          if (visibleFound) {
            cand.anyQualifying = true;
          } else if (sightPoints.length > 0) {
            deferredSight.push([cand, sightPoints]);
          }
        }

        if (deferredSight.length > 0 && frameHot.size > 0) {
          hotSightMeshes = frameHot;
          sight.refresh();
          hotSightMeshes = null;
          for (let di = 0; di < deferredSight.length; di++) {
            const [cand, sightPoints] = deferredSight[di];
            if (cand.anyQualifying) continue;
            for (let pi = 0; pi < sightPoints.length; pi++) {
              const sp = sightPoints[pi];
              // Pass `but` function rejecting same-owner meshes and meshes whose 2D box missed this ray
              const matchSet = sp.matches.length < frameHot.size ? new Set(sp.matches) : null;
              const hitMesh = sight.hidden(sp.point, {
                but: (mesh) => (matchSet && !matchSet.has(mesh)) || sp.butObjs.some((b) => isWithin(mesh, b)),
                near: 0.002,
              });
              if (!hitMesh) {
                cand.anyQualifying = true;
                break;
              }
            }
          }
        }
      }

      // Stage 2c: measure surface gap on `nearestK` (or first visible frame) right away to avoid re-posing later
      for (let j = 0; j < jobs.length; j++) {
        const [cand, hit] = jobs[j];
        if (!hit || cand.nearDrop || !cand.anyQualifying) continue;
        if (k === cand.nearestK || cand.minSurfGap === Infinity) {
          const sa = ensurePart(cand.def.i);
          const sb = ensurePart(cand.def.j);
          if (sa.meshes.length && sb.meshes.length) {
            const sg = measureSurfGap(sa, sb, hit, camPVEl, perspective);
            if (sg < cand.minSurfGap) cand.minSurfGap = sg;
          }
        }
      }
    }

    // Post-pass: now that `boxGapByK` is known for all sample frames, measure exact distance on ONLY the
    // single closest-box frame per survivor (and a second frame only if another frame's box beats dBest - 3.5 mm).
    for (let pass = 0; pass < 2; pass++) {
      const missingByFrame = new Map();
      for (let ci = 0; ci < candidates.length; ci++) {
        const cand = candidates[ci];
        if (cand.nearDrop || !cand.anyQualifying) continue;
        const cutSq = Number.isFinite(cand.minDist3D) ? Math.max(0, cand.minDist3D - 0.0035) ** 2 : Infinity;
        let bestHit = null;
        let bestGap = Infinity;
        for (let si = 0; si < cand.sampleHits.length; si++) {
          const hit = cand.sampleHits[si];
          if (cand.measuredKs.has(hit.k)) continue;
          const bGapSq = cand.boxGapByK.get(hit.k) ?? 0;
          if (bGapSq < cutSq && bGapSq < bestGap) {
            bestGap = bGapSq;
            bestHit = hit;
          }
        }
        if (!bestHit) continue;
        let list = missingByFrame.get(bestHit.k);
        if (!list) {
          list = [];
          missingByFrame.set(bestHit.k, list);
        }
        list.push([cand, bestHit]);
      }
      if (missingByFrame.size === 0) break;
      const ks = [...missingByFrame.keys()].sort((a, b) => a - b);
      for (let ki = 0; ki < ks.length; ki++) {
        const k = ks[ki];
        input.pose(frameList[k]);
        const perspective = !cam.isOrthographicCamera;
        camPV.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
        const camPVEl = camPV.elements;
        const jobs = missingByFrame.get(k);
        const refreshed = new Set();
        for (let j = 0; j < jobs.length; j++) {
          const [cand, hit] = jobs[j];
          cand.measuredKs.add(k);
          if (!refreshed.has(cand.def.i)) { refreshed.add(cand.def.i); coarseProject(states[cand.def.i], cam, W, H); }
          if (!refreshed.has(cand.def.j)) { refreshed.add(cand.def.j); coarseProject(states[cand.def.j], cam, W, H); }
          const sa = states[cand.def.i], sb = states[cand.def.j];
          if (!sa.meshes.length || !sb.meshes.length) continue;
          const pKey = pairPoseKey(sa, sb);
          const bGapSq = cand.boxGapByK.get(k) ?? partBoxGapSq(sa, sb);
          if (pKey !== cand.lastDistKey && (cand.minDist3D === Infinity || bGapSq < Math.max(0, cand.minDist3D - 0.0045) ** 2)) {
            const cap = Math.min(cand.minDist3D, Number.isFinite(hit.minRayDist) ? hit.minRayDist + 1e-4 : Infinity);
            const exact = partSurfaceDistance3D(sa, sb, cap, 0, 0.0045, distVerMap, deformedGeos);
            if (exact < cand.minDist3D) cand.minDist3D = exact;
            cand.lastDistKey = pKey;
          }
          if (cand.minSurfGap === Infinity) {
            const sg = measureSurfGap(sa, sb, hit, camPVEl, perspective);
            if (sg < cand.minSurfGap) cand.minSurfGap = sg;
          }
        }
      }
    }
  }

  const violations = [];
  const warnings = [];
  const perspective = !cam.isOrthographicCamera;

  for (let ci = 0; ci < candidates.length; ci++) {
    const cand = candidates[ci];
    if (cand.nearDrop) {
      dropped.near++;
      continue;
    }
    if (!cand.anyQualifying) {
      if (perspective && cand.allFar) dropped.far++;
      else dropped.hidden++;
      continue;
    }

    const pa = states[cand.def.i].part;
    const pb = states[cand.def.j].part;
    const run = cand.run;
    let peak = run[0];
    let minGap = run[0].minDepthGap;
    for (let i = 1; i < run.length; i++) {
      if (run[i].share > peak.share) peak = run[i];
      if (run[i].minDepthGap < minGap) minGap = run[i].minDepthGap;
    }
    if (Number.isFinite(cand.minSurfGap) && cand.minSurfGap < minGap) minGap = cand.minSurfGap;
    const aInFront = peak.aFront >= peak.shared * 0.5;
    const id = aInFront ? pa.id : pb.id;
    const other = aInFront ? pb.id : pa.id;
    const seconds = cand.spanFrames / input.fps;
    const dist = Number.isFinite(cand.minDist3D) ? cand.minDist3D : minGap;

    const entry = {
      code: 'SIGHT_CROSSING',
      id,
      with: other,
      frame: run[0].f,
      until: run[run.length - 1].f,
      seconds: +seconds.toFixed(3),
      share: +peak.share.toFixed(3),
      gap: +minGap.toFixed(3),
      distance: +dist.toFixed(3),
      message: `${id} crosses in front of ${other} for ${seconds.toFixed(2)} s (frames ${run[0].f}-${run[run.length - 1].f}, ${(100 * peak.share).toFixed(0)}% overlap, ${minGap.toFixed(2)} m along sight line, ${dist.toFixed(2)} m apart)`,
    };

    if (pa.kind === 'sleeve' && pb.kind === 'sleeve') warnings.push(entry);
    else violations.push(entry);
  }

  return withChecked(
    {
      ok: violations.length === 0,
      violations,
      warnings,
      allowed: allowedList,
      dropped,
    },
    checked,
    { name: 'auditSightCrossings' },
  );
}

function isWithin(o, ancestor) {
  for (let q = o; q; q = q.parent) if (q === ancestor) return true;
  return false;
}

function pairPoseKey(sa, sb) {
  let out = '';
  for (let p = 0; p < 2; p++) {
    const ms = p === 0 ? sa.meshes : sb.meshes;
    for (let i = 0; i < ms.length; i++) {
      const m = ms[i];
      const e = m.matrixWorld.elements;
      out += `${m.geometry.attributes.position.version ?? 0}:${e[0].toFixed(4)},${e[1].toFixed(4)},${e[2].toFixed(4)},${e[4].toFixed(4)},${e[5].toFixed(4)},${e[6].toFixed(4)},${e[8].toFixed(4)},${e[9].toFixed(4)},${e[10].toFixed(4)},${e[12].toFixed(4)},${e[13].toFixed(4)},${e[14].toFixed(4)};`;
    }
    out += '|';
  }
  return out;
}

// ── Subject Framing Audit (`SUBJECT_OUT_OF_FRAME`) ───────────────────────────

export const FRAMING_LIMITS = Object.freeze({
  margin: 0.03,
  maxOutsideShare: 0.15,
});

const _pvMat = new T.Matrix4();
const _tmpBox = new T.Box3();

function readVec3(v) {
  if (Array.isArray(v) && v.length >= 3 && typeof v[0] === 'number' && typeof v[1] === 'number' && typeof v[2] === 'number') {
    return [v[0], v[1], v[2]];
  }
  if (v && typeof v === 'object' && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)) {
    return [v.x, v.y, v.z];
  }
  return null;
}

function normalizeSubjectEntries(subjects, includeSecondary) {
  if (!subjects) return [];
  const rawList = [];
  if (Array.isArray(subjects)) {
    for (let i = 0; i < subjects.length; i++) {
      const s = subjects[i];
      if (!s) continue;
      if (s.isObject3D) rawList.push({ name: s.name || `subject.${i}`, object: s, primary: true });
      else if (s.isBox3 || (s.min && s.max && !s.object && !s.box)) rawList.push({ name: `subject.${i}`, box: s, primary: true });
      else rawList.push({ name: s.name || s.id || s.object?.name || `subject.${i}`, ...s });
    }
  } else if (subjects.isObject3D) {
    rawList.push({ name: subjects.name || 'subject', object: subjects, primary: true });
  } else if (typeof subjects === 'object') {
    for (const [name, val] of Object.entries(subjects)) {
      if (!val) continue;
      if (val.isObject3D) rawList.push({ name, object: val, primary: true });
      else if (val.isBox3 || (val.min && val.max && !val.object && !val.box)) rawList.push({ name, box: val, primary: true });
      else rawList.push({ name: val.name || name, ...val });
    }
  }
  return rawList.filter((s) => includeSecondary || s.primary !== false);
}

function subjectWorldAABB(entry) {
  const rawBox = entry.box ?? (entry.min && entry.max ? entry : null);
  if (rawBox) {
    const mn = readVec3(rawBox.min);
    const mx = readVec3(rawBox.max);
    if (mn && mx) return [mn[0], mn[1], mn[2], mx[0], mx[1], mx[2]];
  }
  const obj = entry.object ?? entry.mesh ?? (entry.root?.isObject3D ? entry.root : null);
  if (obj?.isObject3D) {
    obj.updateMatrixWorld(true);
    _tmpBox.setFromObject(obj);
    if (!_tmpBox.isEmpty()) {
      return [_tmpBox.min.x, _tmpBox.min.y, _tmpBox.min.z, _tmpBox.max.x, _tmpBox.max.y, _tmpBox.max.z];
    }
  }
  return null;
}

/** Projects the 8 world AABB corners through `camera.projectionMatrix * camera.matrixWorldInverse` into NDC `[-1, 1]`. */
function projectBoxToNDC(aabb, pvEl) {
  const [minX, minY, minZ, maxX, maxY, maxZ] = aabb;
  let ndcMinX = Infinity, ndcMaxX = -Infinity;
  let ndcMinY = Infinity, ndcMaxY = -Infinity;
  let ndcMinZ = Infinity, ndcMaxZ = -Infinity;
  let behindCount = 0;
  for (let c = 0; c < 8; c++) {
    const x = c & 1 ? maxX : minX;
    const y = c & 2 ? maxY : minY;
    const z = c & 4 ? maxZ : minZ;
    const cx = pvEl[0] * x + pvEl[4] * y + pvEl[8] * z + pvEl[12];
    const cy = pvEl[1] * x + pvEl[5] * y + pvEl[9] * z + pvEl[13];
    const cz = pvEl[2] * x + pvEl[6] * y + pvEl[10] * z + pvEl[14];
    const cw = pvEl[3] * x + pvEl[7] * y + pvEl[11] * z + pvEl[15];
    if (cw <= 1e-7) {
      behindCount++;
      continue;
    }
    const invW = 1 / cw;
    const nx = cx * invW;
    const ny = cy * invW;
    const nz = cz * invW;
    if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz)) {
      behindCount++;
      continue;
    }
    if (nx < ndcMinX) ndcMinX = nx;
    if (nx > ndcMaxX) ndcMaxX = nx;
    if (ny < ndcMinY) ndcMinY = ny;
    if (ny > ndcMaxY) ndcMaxY = ny;
    if (nz < ndcMinZ) ndcMinZ = nz;
    if (nz > ndcMaxZ) ndcMaxZ = nz;
  }
  return { ndcMinX, ndcMaxX, ndcMinY, ndcMaxY, ndcMinZ, ndcMaxZ, behindCount };
}

/**
 * Audits that every named primary focal subject stays inside the camera frame (`SUBJECT_OUT_OF_FRAME`).
 *
 * Projects each subject's 8 world AABB corners through `camera.projectionMatrix * camera.matrixWorldInverse`
 * into NDC `[-1, 1]` and flags `SUBJECT_OUT_OF_FRAME` when clipped past the frame margin (default
 * `0.03` NDC) or when more than `maxOutsideShare` (default `15%`) of its projected bounds lies outside
 * the frame.
 *
 * @param {object} camera - Three.js `Camera` (`PerspectiveCamera` or `OrthographicCamera`)
 * @param {Array|object} subjects - Named primary focal subjects (Object3Ds, `{ name, object|box, primary? }[]`, or `{ name: object|box }` map)
 * @param {object} [opts] - Optional `{ margin, maxOutsideShare, checkDepth, includeSecondary, evalFrame, start, end, frames }`
 */
export function auditSubjectsInFrame(camera, subjects, opts = {}) {
  const fn = 'auditSubjectsInFrame';
  if (!camera?.projectionMatrix || !camera?.matrixWorldInverse) {
    throw new TypeError(`${fn}: camera with projectionMatrix and matrixWorldInverse is required`);
  }
  const margin = opts.margin ?? FRAMING_LIMITS.margin;
  const maxOutsideShare = opts.maxOutsideShare ?? FRAMING_LIMITS.maxOutsideShare;
  const checkDepth = opts.checkDepth !== false;
  const includeSecondary = Boolean(opts.includeSecondary);

  const list = normalizeSubjectEntries(subjects, includeSecondary);
  const evalFrame = typeof opts.evalFrame === 'function' ? opts.evalFrame : null;
  let frameList;
  if (Array.isArray(opts.frames)) frameList = opts.frames.slice();
  else if (evalFrame && Number.isFinite(opts.end) && opts.end > (opts.start ?? 0)) {
    const st = opts.start ?? 0;
    frameList = Array.from({ length: opts.end - st }, (_, i) => st + i);
  } else {
    frameList = [0];
  }

  if (!list.length || !frameList.length) {
    return withChecked(
      { ok: true, violations: [], subjects: [] },
      { subjects: 0, frames: frameList.length },
      { name: fn },
    );
  }

  const worstByName = new Map();
  const details = [];
  let checkedCount = 0;

  for (let fi = 0; fi < frameList.length; fi++) {
    const frame = frameList[fi];
    if (evalFrame) evalFrame(frame);
    if (typeof camera.updateMatrixWorld === 'function') camera.updateMatrixWorld(true);
    if (camera.matrixWorldInverse && camera.matrixWorld) {
      camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
    }
    _pvMat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const pvEl = _pvMat.elements;

    for (let si = 0; si < list.length; si++) {
      const entry = list[si];
      const aabb = subjectWorldAABB(entry);
      if (!aabb) continue;
      checkedCount++;

      const sMargin = entry.margin ?? margin;
      const sMaxOut = entry.maxOutsideShare ?? maxOutsideShare;
      const proj = projectBoxToNDC(aabb, pvEl);
      const safeLo = -1 + sMargin;
      const safeHi = 1 - sMargin;

      const clippedEdges = [];
      let overshoot = 0;
      let outsideShare = 0;

      if (proj.behindCount === 8) {
        clippedEdges.push('near');
        overshoot = 2;
        outsideShare = 1;
      } else {
        if (proj.behindCount > 0 && checkDepth) clippedEdges.push('near');
        const overL = Math.max(0, safeLo - proj.ndcMinX);
        const overR = Math.max(0, proj.ndcMaxX - safeHi);
        const overB = Math.max(0, safeLo - proj.ndcMinY);
        const overT = Math.max(0, proj.ndcMaxY - safeHi);
        if (overL > 0) clippedEdges.push('left');
        if (overR > 0) clippedEdges.push('right');
        if (overB > 0) clippedEdges.push('bottom');
        if (overT > 0) clippedEdges.push('top');
        overshoot = Math.max(overL, overR, overB, overT);

        if (checkDepth) {
          if (proj.ndcMinZ < -1) { clippedEdges.push('near'); overshoot = Math.max(overshoot, -1 - proj.ndcMinZ); }
          if (proj.ndcMaxZ > 1) { clippedEdges.push('far'); overshoot = Math.max(overshoot, proj.ndcMaxZ - 1); }
        }

        const totalW = Math.max(0, proj.ndcMaxX - proj.ndcMinX);
        const totalH = Math.max(0, proj.ndcMaxY - proj.ndcMinY);
        const inW = Math.max(0, Math.min(1, proj.ndcMaxX) - Math.max(-1, proj.ndcMinX));
        const inH = Math.max(0, Math.min(1, proj.ndcMaxY) - Math.max(-1, proj.ndcMinY));
        if (totalW * totalH > 1e-12) {
          outsideShare = 1 - (inW * inH) / (totalW * totalH);
        } else {
          const inside = proj.ndcMinX >= -1 && proj.ndcMaxX <= 1 && proj.ndcMinY >= -1 && proj.ndcMaxY <= 1;
          outsideShare = inside ? 0 : 1;
        }
        if (proj.behindCount > 0) outsideShare = Math.max(outsideShare, proj.behindCount / 8);
      }

      const info = {
        name: entry.name,
        frame,
        ndc: {
          minX: Number.isFinite(proj.ndcMinX) ? +proj.ndcMinX.toFixed(4) : null,
          maxX: Number.isFinite(proj.ndcMaxX) ? +proj.ndcMaxX.toFixed(4) : null,
          minY: Number.isFinite(proj.ndcMinY) ? +proj.ndcMinY.toFixed(4) : null,
          maxY: Number.isFinite(proj.ndcMaxY) ? +proj.ndcMaxY.toFixed(4) : null,
          minZ: Number.isFinite(proj.ndcMinZ) ? +proj.ndcMinZ.toFixed(4) : null,
          maxZ: Number.isFinite(proj.ndcMaxZ) ? +proj.ndcMaxZ.toFixed(4) : null,
        },
        overshoot: +overshoot.toFixed(4),
        outsideShare: +outsideShare.toFixed(4),
        clippedEdges: [...new Set(clippedEdges)],
      };
      if (fi === 0) details.push(info);

      const failed = overshoot > 0 || outsideShare > sMaxOut || (checkDepth && proj.behindCount > 0);
      if (failed) {
        const severity = Math.max(overshoot, outsideShare);
        const prev = worstByName.get(entry.name);
        if (!prev || severity > prev._severity) {
          worstByName.set(entry.name, {
            _severity: severity,
            code: 'SUBJECT_OUT_OF_FRAME',
            id: entry.name,
            frame,
            ndc: info.ndc,
            overshoot: info.overshoot,
            outsideShare: info.outsideShare,
            clippedEdges: info.clippedEdges,
            measured: info.outsideShare > sMaxOut ? info.outsideShare : info.overshoot,
            limit: info.outsideShare > sMaxOut ? sMaxOut : sMargin,
            message: `${entry.name}: clipped out of frame on ${info.clippedEdges.join(', ') || 'border'} (${(info.outsideShare * 100).toFixed(1)}% outside, NDC overshoot ${info.overshoot.toFixed(3)}, margin ${sMargin})`,
            suggestedFix: { action: 'reframeSubject', id: entry.name, clippedEdges: info.clippedEdges },
          });
        }
      }
    }
  }

  const violations = [...worstByName.values()].map(({ _severity, ...v }) => v);
  return withChecked(
    { ok: violations.length === 0, violations, subjects: details },
    { subjects: checkedCount, frames: frameList.length },
    { name: fn },
  );
}

// ── Silhouette Contrast Audit (`SILHOUETTE_LOST`) ────────────────────────────

export const SILHOUETTE_LIMITS = Object.freeze({
  minLumaDiff: 0.035,
  maxLostShare: 0.60,
  darkThreshold: 0.45,
  ringWidth: 4,
  innerDepth: 3,
});

function pixelLuma(buf, width, x, y) {
  const o = (y * width + x) * 4;
  return (0.2126 * buf[o] + 0.7152 * buf[o + 1] + 0.0722 * buf[o + 2]) / 255;
}

function isMaskArray(x, totalPixels) {
  return Boolean(x && (ArrayBuffer.isView(x) || Array.isArray(x)) && x.length >= totalPixels && typeof x[0] === 'number');
}

function projectRegionFrom3D(entry, width, height) {
  const cam = entry.camera;
  if (!cam?.projectionMatrix || !cam?.matrixWorldInverse) return null;
  const aabb = subjectWorldAABB(entry);
  if (!aabb) return null;
  if (typeof cam.updateMatrixWorld === 'function') cam.updateMatrixWorld(true);
  if (cam.matrixWorld) cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
  _pvMat.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
  const proj = projectBoxToNDC(aabb, _pvMat.elements);
  if (proj.behindCount === 8) return null;
  const x0 = Math.round(((proj.ndcMinX + 1) * 0.5) * width);
  const x1 = Math.round(((proj.ndcMaxX + 1) * 0.5) * width);
  const y0 = Math.round(((1 - proj.ndcMaxY) * 0.5) * height);
  const y1 = Math.round(((1 - proj.ndcMinY) * 0.5) * height);
  return { x0, y0, x1, y1 };
}

function parseBoxRegion(r, width, height) {
  if (!r || typeof r !== 'object') return null;
  if (r.camera && (r.object || r.box || (r.min && r.max))) return projectRegionFrom3D(r, width, height);
  if (Number.isFinite(r.x0) && Number.isFinite(r.y0) && Number.isFinite(r.x1) && Number.isFinite(r.y1)) {
    return { x0: Math.round(r.x0), y0: Math.round(r.y0), x1: Math.round(r.x1), y1: Math.round(r.y1) };
  }
  if (Number.isFinite(r.minX) && Number.isFinite(r.minY) && Number.isFinite(r.maxX) && Number.isFinite(r.maxY)) {
    return { x0: Math.round(r.minX), y0: Math.round(r.minY), x1: Math.round(r.maxX), y1: Math.round(r.maxY) };
  }
  if (Number.isFinite(r.x) && Number.isFinite(r.y) && Number.isFinite(r.width) && Number.isFinite(r.height)) {
    return {
      x0: Math.round(r.x),
      y0: Math.round(r.y),
      x1: Math.round(r.x + r.width - 1),
      y1: Math.round(r.y + r.height - 1),
    };
  }
  return null;
}

function normalizeSilhouetteRegions(maskOrRegions, width, height) {
  const totalPixels = width * height;
  if (!maskOrRegions) return [];
  if (isMaskArray(maskOrRegions, totalPixels)) {
    return [{ name: 'subject', mask: maskOrRegions, box: null }];
  }
  const list = [];
  const push = (name, item) => {
    if (!item) return;
    if (isMaskArray(item, totalPixels)) {
      list.push({ name, mask: item, box: null });
      return;
    }
    if (typeof item === 'object') {
      const id = item.name || item.id || name;
      if (isMaskArray(item.mask, totalPixels)) {
        list.push({ name: id, mask: item.mask, box: null, opts: item });
        return;
      }
      const box = parseBoxRegion(item, width, height);
      if (box) list.push({ name: id, mask: null, box, opts: item });
    }
  };
  if (Array.isArray(maskOrRegions)) {
    for (let i = 0; i < maskOrRegions.length; i++) push(`subject.${i}`, maskOrRegions[i]);
  } else if (typeof maskOrRegions === 'object') {
    if (maskOrRegions.mask || parseBoxRegion(maskOrRegions, width, height)) {
      push(maskOrRegions.name || 'subject', maskOrRegions);
    } else {
      for (const [k, v] of Object.entries(maskOrRegions)) push(k, v);
    }
  }
  return list;
}

function measureMaskSilhouette(buf, width, height, mask, minLumaDiff, ringWidth, innerDepth) {
  let perimeterPixels = 0;
  let lostPixels = 0;
  let sumDiff = 0;
  let sumFg = 0;
  let sumBg = 0;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (!(mask[row + x] > 0)) continue;
      const outL = x > 0 && !(mask[row + x - 1] > 0);
      const outR = x + 1 < width && !(mask[row + x + 1] > 0);
      const outU = y > 0 && !(mask[row - width + x] > 0);
      const outD = y + 1 < height && !(mask[row + width + x] > 0);
      if (!outL && !outR && !outU && !outD) continue;

      // Local outward normal from 3x3 neighborhood of outside pixels.
      let nx = 0, ny = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= height) continue;
        const r2 = yy * width;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= width) continue;
          if (!(mask[r2 + xx] > 0)) { nx += dx; ny += dy; }
        }
      }
      const nl = Math.hypot(nx, ny);
      if (nl < 1e-6) continue;
      nx /= nl; ny /= nl;

      let fgSum = 0, fgN = 0;
      for (let s = 0; s < innerDepth; s++) {
        const sx = Math.round(x - nx * s);
        const sy = Math.round(y - ny * s);
        if (sx < 0 || sx >= width || sy < 0 || sy >= height) break;
        if (mask[sy * width + sx] > 0) {
          fgSum += pixelLuma(buf, width, sx, sy);
          fgN++;
        }
      }
      let bgSum = 0, bgN = 0;
      for (let s = 1; s <= ringWidth; s++) {
        const sx = Math.round(x + nx * s);
        const sy = Math.round(y + ny * s);
        if (sx < 0 || sx >= width || sy < 0 || sy >= height) break;
        if (!(mask[sy * width + sx] > 0)) {
          bgSum += pixelLuma(buf, width, sx, sy);
          bgN++;
        }
      }
      if (!fgN || !bgN) continue;
      const fgL = fgSum / fgN;
      const bgL = bgSum / bgN;
      const diff = Math.abs(fgL - bgL);
      perimeterPixels++;
      sumDiff += diff;
      sumFg += fgL;
      sumBg += bgL;
      if (diff < minLumaDiff) lostPixels++;
    }
  }
  return { perimeterPixels, lostPixels, sumDiff, sumFg, sumBg };
}

function measureBoxSilhouette(buf, width, height, box, minLumaDiff, ringWidth, innerDepth) {
  const x0 = Math.max(0, Math.min(width - 1, box.x0));
  const y0 = Math.max(0, Math.min(height - 1, box.y0));
  const x1 = Math.max(0, Math.min(width - 1, box.x1));
  const y1 = Math.max(0, Math.min(height - 1, box.y1));
  if (x1 < x0 || y1 < y0) return { perimeterPixels: 0, lostPixels: 0, sumDiff: 0, sumFg: 0, sumBg: 0 };

  let perimeterPixels = 0;
  let lostPixels = 0;
  let sumDiff = 0;
  let sumFg = 0;
  let sumBg = 0;

  const sampleEdgePixel = (px, py, nx, ny) => {
    let fgSum = 0, fgN = 0;
    for (let s = 0; s < innerDepth; s++) {
      const sx = px - nx * s;
      const sy = py - ny * s;
      if (sx < x0 || sx > x1 || sy < y0 || sy > y1) break;
      fgSum += pixelLuma(buf, width, sx, sy);
      fgN++;
    }
    let bgSum = 0, bgN = 0;
    for (let s = 1; s <= ringWidth; s++) {
      const sx = px + nx * s;
      const sy = py + ny * s;
      if (sx < 0 || sx >= width || sy < 0 || sy >= height) break;
      bgSum += pixelLuma(buf, width, sx, sy);
      bgN++;
    }
    if (!fgN || !bgN) return;
    const fgL = fgSum / fgN;
    const bgL = bgSum / bgN;
    const diff = Math.abs(fgL - bgL);
    perimeterPixels++;
    sumDiff += diff;
    sumFg += fgL;
    sumBg += bgL;
    if (diff < minLumaDiff) lostPixels++;
  };

  for (let x = x0; x <= x1; x++) {
    sampleEdgePixel(x, y0, 0, -1);
    if (y1 > y0) sampleEdgePixel(x, y1, 0, 1);
  }
  for (let y = y0 + 1; y < y1; y++) {
    sampleEdgePixel(x0, y, -1, 0);
    if (x1 > x0) sampleEdgePixel(x1, y, 1, 0);
  }

  return { perimeterPixels, lostPixels, sumDiff, sumFg, sumBg };
}

/**
 * Audits foreground-to-background silhouette luminance contrast (`SILHOUETTE_LOST`) on an RGBA pixel buffer.
 *
 * Samples each subject's perimeter (from a binary/alpha pixel mask or a screen-space bounding box)
 * against its immediate outward background ring. Flags `SILHOUETTE_LOST` when the luminance
 * difference is `< minLumaDiff` (default `0.035`, ~9/255 sRGB) over `> maxLostShare` (default `60%`)
 * of the subject's perimeter.
 *
 * @param {Uint8Array|Uint8ClampedArray|number[]} rgbaBuffer - Flat RGBA pixel buffer (`width * height * 4` bytes)
 * @param {number} width - Image width in pixels
 * @param {number} height - Image height in pixels
 * @param {Uint8Array|Array|object} maskOrRegions - Pixel mask (`width * height`), region `{ x, y, width, height }` / `{ x0, y0, x1, y1 }`, array of regions, or `{ name: regionOrMask }` map
 * @param {object} [opts] - Optional `{ minLumaDiff, maxLostShare, ringWidth, innerDepth, darkOnly, darkThreshold, limits }`
 */
export function auditSilhouetteSeparation(rgbaBuffer, width, height, maskOrRegions, opts = {}) {
  const fn = 'auditSilhouetteSeparation';
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new RangeError(`${fn}: width and height must be positive integers`);
  }
  if (!rgbaBuffer || rgbaBuffer.length < width * height * 4) {
    throw new RangeError(`${fn}: rgbaBuffer must hold at least width * height * 4 bytes`);
  }
  const lim = { ...SILHOUETTE_LIMITS, ...opts.limits };
  if (opts.minLumaDiff != null) lim.minLumaDiff = opts.minLumaDiff;
  if (opts.maxLostShare != null) lim.maxLostShare = opts.maxLostShare;
  if (opts.ringWidth != null) lim.ringWidth = opts.ringWidth;
  if (opts.innerDepth != null) lim.innerDepth = opts.innerDepth;
  if (opts.darkThreshold != null) lim.darkThreshold = opts.darkThreshold;
  const darkOnly = Boolean(opts.darkOnly);

  const regions = normalizeSilhouetteRegions(maskOrRegions, width, height);
  if (!regions.length) {
    return withChecked(
      { ok: true, violations: [], subjects: [] },
      { subjects: 0, perimeterPixels: 0 },
      { name: fn },
    );
  }

  const violations = [];
  const details = [];
  let checkedSubjects = 0;
  let totalPerimeter = 0;

  for (let i = 0; i < regions.length; i++) {
    const reg = regions[i];
    const minLumaDiff = reg.opts?.minLumaDiff ?? lim.minLumaDiff;
    const maxLostShare = reg.opts?.maxLostShare ?? lim.maxLostShare;
    const ringWidth = Math.max(1, Math.round(reg.opts?.ringWidth ?? lim.ringWidth));
    const innerDepth = Math.max(1, Math.round(reg.opts?.innerDepth ?? lim.innerDepth));

    const m = reg.mask
      ? measureMaskSilhouette(rgbaBuffer, width, height, reg.mask, minLumaDiff, ringWidth, innerDepth)
      : measureBoxSilhouette(rgbaBuffer, width, height, reg.box, minLumaDiff, ringWidth, innerDepth);

    if (m.perimeterPixels <= 0) continue;
    checkedSubjects++;
    totalPerimeter += m.perimeterPixels;

    const lostShare = m.lostPixels / m.perimeterPixels;
    const meanLumaDiff = m.sumDiff / m.perimeterPixels;
    const subjectLuma = m.sumFg / m.perimeterPixels;
    const backgroundLuma = m.sumBg / m.perimeterPixels;

    const info = {
      name: reg.name,
      perimeterPixels: m.perimeterPixels,
      lostPixels: m.lostPixels,
      lostShare: +lostShare.toFixed(4),
      meanLumaDiff: +meanLumaDiff.toFixed(4),
      subjectLuma: +subjectLuma.toFixed(4),
      backgroundLuma: +backgroundLuma.toFixed(4),
    };
    details.push(info);

    const eligible = !darkOnly || subjectLuma <= lim.darkThreshold;
    if (eligible && lostShare > maxLostShare) {
      violations.push({
        code: 'SILHOUETTE_LOST',
        id: reg.name,
        lostShare: info.lostShare,
        maxLostShare,
        meanLumaDiff: info.meanLumaDiff,
        minLumaDiff,
        subjectLuma: info.subjectLuma,
        backgroundLuma: info.backgroundLuma,
        perimeterPixels: m.perimeterPixels,
        measured: info.lostShare,
        limit: maxLostShare,
        unit: 'ratio',
        message: `${reg.name}: silhouette lost over ${(lostShare * 100).toFixed(1)}% of perimeter (mean luma diff ${meanLumaDiff.toFixed(4)} < ${minLumaDiff}, limit ${(maxLostShare * 100).toFixed(0)}%)`,
        suggestedFix: { action: 'increaseRimOrBackgroundContrast', id: reg.name, minLumaDiff },
      });
    }
  }

  return withChecked(
    { ok: violations.length === 0, violations, subjects: details },
    { subjects: checkedSubjects, perimeterPixels: totalPerimeter },
    { name: fn },
  );
}
