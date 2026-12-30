/**
 * NEngine Procedural Material Atelier, Watertight Geometry & Static Batching
 *
 * Resolves palettes purely from `../themes/index.js` (`nightStudyTheme`,
 * `archivalPaperTheme`, or a custom validated theme object).
 *
 * Units: 1:1 metres, Y-up, right-handed, figures face local +Z.
 * All procedural DataTextures are deterministic pure functions of texel
 * coordinates, yielding bit-identical buffers in Node.js and WebGL2.
 */

import * as T from './three.js';
import { clamp, lerp, ease, hash2, smoothNoise2, pi, tau, sin, cos } from './math.js';
import { resolveTheme } from './env.js';
import { resolveSwatch } from '../themes/index.js';
import { createMaterialInterner } from '../runtime/routing_opt.js';
import { createPBRMaterial, PBR_FINISHES } from './pbr.js';
import { CRAFTED_SURFACES } from './crafted_surfaces.js';

export const UNIT_FIGURE_HEIGHT = 1.72;

function hexRGB(hex) {
  const n = parseInt(String(hex).replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const mix3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const add3 = (c, d) => [c[0] + d, c[1] + d, c[2] + d];

/**
 * Projects world/local-space box UVs onto every vertex/triangle of a
 * BufferGeometry using its dominant orthogonal axis so wood grain, ashlar
 * masonry, brick courses, and stairs maintain true 1:1 texel density with
 * zero texture stretching across resized beams or bevels.
 *
 * Projection rules:
 *   |ny| >= max(|nx|, |nz|) -> (u, v) = (x / sx, z / sz)
 *   |nx| >= |nz|            -> (u, v) = (z / sz, y / sy)
 *   otherwise               -> (u, v) = (x / sx, y / sy)
 *
 * @param {THREE.BufferGeometry} geo
 * @param {number|[number,number]|[number,number,number]} worldScale
 * @param {{ offset?: [number,number,number], flipV?: boolean }} [options]
 * @returns {THREE.BufferGeometry}
 */
export function applyBoxProjectedUVs(geo, worldScale = 1.0, options = {}) {
  const pos = geo?.attributes?.position;
  if (!pos) return geo;

  let sx = 1.0;
  let sy = 1.0;
  let sz = 1.0;
  if (Array.isArray(worldScale)) {
    sx = worldScale[0] || 1.0;
    sy = worldScale[1] ?? sx;
    sz = worldScale[2] ?? sx;
  } else if (typeof worldScale === 'number' && Number.isFinite(worldScale) && worldScale > 0) {
    sx = sy = sz = worldScale;
  }

  const [ox, oy, oz] = options.offset ?? [0, 0, 0];
  const vSign = options.flipV ? -1 : 1;

  let uv = geo.attributes.uv;
  if (!uv || uv.count !== pos.count) {
    uv = new T.Float32BufferAttribute(new Float32Array(pos.count * 2), 2);
    geo.setAttribute('uv', uv);
  }

  const project = (i, nx, ny, nz) => {
    const ax = Math.abs(nx);
    const ay = Math.abs(ny);
    const az = Math.abs(nz);
    const x = pos.getX(i) + ox;
    const y = pos.getY(i) + oy;
    const z = pos.getZ(i) + oz;
    if (ay >= ax && ay >= az) {
      uv.setXY(i, x / sx, (z / sz) * vSign);
    } else if (ax >= az) {
      uv.setXY(i, z / sz, (y / sy) * vSign);
    } else {
      uv.setXY(i, x / sx, (y / sy) * vSign);
    }
  };

  if (!geo.index) {
    // Non-indexed mesh: exact per-triangle face normal projection (zero shared-corner bleeding).
    for (let i = 0; i + 2 < pos.count; i += 3) {
      const x0 = pos.getX(i), y0 = pos.getY(i), z0 = pos.getZ(i);
      const x1 = pos.getX(i + 1), y1 = pos.getY(i + 1), z1 = pos.getZ(i + 1);
      const x2 = pos.getX(i + 2), y2 = pos.getY(i + 2), z2 = pos.getZ(i + 2);
      const e1x = x1 - x0, e1y = y1 - y0, e1z = z1 - z0;
      const e2x = x2 - x0, e2y = y2 - y0, e2z = z2 - z0;
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;
      project(i, nx, ny, nz);
      project(i + 1, nx, ny, nz);
      project(i + 2, nx, ny, nz);
    }
  } else {
    // Indexed mesh: use split vertex normals when present, preserving closed-manifold indexing.
    if (!geo.attributes.normal) geo.computeVertexNormals();
    const nrm = geo.attributes.normal;
    for (let i = 0; i < pos.count; i++) {
      project(i, nrm.getX(i), nrm.getY(i), nrm.getZ(i));
    }
  }

  uv.needsUpdate = true;
  return geo;
}

/** Bake UVs in a common metric frame. Other instances keep their original geometry. */
export function applyAssemblyUVs(mesh, frame, scale = 1, options = {}) {
  if (!mesh?.isMesh || mesh.isInstancedMesh || !mesh.geometry?.attributes.position || !frame?.isObject3D)
    throw new TypeError('applyAssemblyUVs needs a mesh and an Object3D frame');
  const sizes = Array.isArray(scale) ? scale : [scale, scale, scale];
  if (sizes.length !== 3 || !sizes.every(v => Number.isFinite(v) && v > 0))
    throw new RangeError('Expected a positive texture size or three positive axis sizes');
  frame.updateWorldMatrix(true, false);
  mesh.updateWorldMatrix(true, false);
  const relative = new T.Matrix4().copy(frame.matrixWorld).invert().multiply(mesh.matrixWorld);
  const det = relative.determinant();
  if (!Number.isFinite(det) || det === 0) throw new RangeError('Cannot project a singular transform');
  const geometry = mesh.geometry.clone();
  const projected = new T.BufferGeometry();
  projected.setAttribute('position', geometry.attributes.position.clone());
  if (geometry.index) {
    projected.setIndex(geometry.index);
    if (geometry.attributes.normal) projected.setAttribute('normal', geometry.attributes.normal.clone());
  }
  projected.applyMatrix4(relative);
  applyBoxProjectedUVs(projected, scale, options);
  geometry.setAttribute('uv', projected.attributes.uv);
  // A tangent derived from the previous UVs would rotate normal-map highlights.
  if (geometry.attributes.tangent) geometry.deleteAttribute('tangent');
  mesh.geometry = geometry;
  return mesh;
}

export function signedVolume(geo) {
  const pos = geo.attributes.position;
  const idx = geo.index;
  const count = idx ? idx.count : pos.count;
  let vol = 0;
  for (let i = 0; i < count; i += 3) {
    const a = idx ? idx.getX(i) : i;
    const b = idx ? idx.getX(i + 1) : i + 1;
    const c = idx ? idx.getX(i + 2) : i + 2;
    const ax = pos.getX(a), ay = pos.getY(a), az = pos.getZ(a);
    const bx = pos.getX(b), by = pos.getY(b), bz = pos.getZ(b);
    const cx = pos.getX(c), cy = pos.getY(c), cz = pos.getZ(c);
    vol +=
      (ax * (by * cz - bz * cy) +
        ay * (bz * cx - bx * cz) +
        az * (bx * cy - by * cx)) /
      6;
  }
  return vol;
}

export function flipWinding(geo) {
  if (geo.index) {
    const arr = geo.index.array;
    for (let i = 0; i < arr.length; i += 3) {
      const t = arr[i + 1];
      arr[i + 1] = arr[i + 2];
      arr[i + 2] = t;
    }
    geo.index.needsUpdate = true;
  } else {
    for (const attr of Object.values(geo.attributes)) {
      const n = attr.itemSize;
      const a = attr.array;
      for (let i = 0; i < attr.count; i += 3) {
        for (let k = 0; k < n; k++) {
          const t = a[(i + 1) * n + k];
          a[(i + 1) * n + k] = a[(i + 2) * n + k];
          a[(i + 2) * n + k] = t;
        }
      }
      attr.needsUpdate = true;
    }
  }
  return geo;
}

export function ensureOutward(geo) {
  const flipped = signedVolume(geo) < 0;
  if (flipped) flipWinding(geo);
  const normal = geo.attributes.normal;
  if (!normal) {
    geo.computeVertexNormals();
  } else if (flipped) {
    for (let i = 0; i < normal.array.length; i++) normal.array[i] = -normal.array[i];
    normal.needsUpdate = true;
  }
  return geo;
}

function normalizeGeometryForBatch(src) {
  const geo = new T.BufferGeometry();
  const count = src.attributes.position.count;
  geo.setAttribute('position', src.attributes.position.clone());
  geo.setAttribute(
    'normal',
    (src.attributes.normal ?? new T.Float32BufferAttribute(new Float32Array(count * 3), 3)).clone(),
  );
  geo.setAttribute(
    'uv',
    (src.attributes.uv ?? new T.Float32BufferAttribute(new Float32Array(count * 2), 2)).clone(),
  );
  if (src.index) {
    geo.setIndex(src.index.clone());
  } else {
    const idxArr = count > 65535 ? new Uint32Array(count) : new Uint16Array(count);
    for (let i = 0; i < count; i++) idxArr[i] = i;
    geo.setIndex(new T.BufferAttribute(idxArr, 1));
  }
  if (!src.attributes.normal) geo.computeVertexNormals();
  return geo;
}

function box3ToPlain(bb) {
  if (!bb) return null;
  return {
    min: [bb.min.x, bb.min.y, bb.min.z],
    max: [bb.max.x, bb.max.y, bb.max.z],
  };
}

function isDescendantOrSelf(obj, ancestor) {
  for (let p = obj; p; p = p.parent) {
    if (p === ancestor) return true;
  }
  return false;
}

function extractSourceOwnership(mesh) {
  let owner = null;
  let ownerId = null;
  let ownerKind = null;
  const tagIds = [];
  const ancestorNames = [];
  const seenTags = new Set();

  const pushTag = (id) => {
    if (id && !seenTags.has(id)) {
      seenTags.add(id);
      tagIds.push(id);
    }
  };

  for (let p = mesh; p; p = p.parent) {
    if (p.name) ancestorNames.push(p.name);
    const nx = p.userData?.nx;
    if (nx?.focal?.id) pushTag(nx.focal.id);
    if (nx?.head?.id) pushTag(nx.head.id);
    if (nx?.prop?.id) {
      owner = p;
      ownerId = nx.prop.id;
      ownerKind = 'prop';
      pushTag(ownerId);
      break;
    }
    if (nx?.furniture?.id) {
      owner = p;
      ownerId = nx.furniture.id;
      ownerKind = 'furniture';
      pushTag(ownerId);
      break;
    }
    if (p.userData?.nxFigure) {
      owner = p;
      ownerId = p.name || 'figure';
      ownerKind = 'figure';
      pushTag(ownerId);
      break;
    }
    if (Array.isArray(nx?.surfaces)) {
      for (let i = 0; i < nx.surfaces.length; i++) pushTag(nx.surfaces[i]?.id);
    }
  }

  return {
    sourceName: mesh.name || '',
    owner,
    ownerId,
    ownerKind,
    tagId: ownerId,
    tagIds,
    ancestorNames,
    noOcclude: Boolean(mesh.userData?.nxNoOcclude),
    noFrame: Boolean(mesh.userData?.nxNoFrame),
    noCollide: Boolean(mesh.userData?.nxNoCollide),
  };
}

function summarizeBucketOwnership(ownershipList, root, sourceSet) {
  const owners = [];
  const seenOwners = new Set();
  const tagIds = [];
  const seenTags = new Set();
  let hasUnowned = false;

  const pushTag = (id) => {
    if (id && !seenTags.has(id)) {
      seenTags.add(id);
      tagIds.push(id);
    }
  };

  for (let i = 0; i < ownershipList.length; i++) {
    const info = ownershipList[i];
    if (info.owner) {
      if (!seenOwners.has(info.owner)) {
        seenOwners.add(info.owner);
        owners.push(info.owner);
      }
      for (let j = 0; j < info.tagIds.length; j++) pushTag(info.tagIds[j]);
    } else {
      hasUnowned = true;
      if (!seenOwners.has(null)) {
        seenOwners.add(null);
        owners.push(null);
      }
      if (info.tagIds.length > 0) {
        for (let j = 0; j < info.tagIds.length; j++) pushTag(info.tagIds[j]);
      } else {
        pushTag(info.sourceName || '__unowned__');
      }
    }
  }

  const singleOwner = !hasUnowned && owners.length === 1 ? owners[0] : null;
  const attachTarget =
    singleOwner && !sourceSet.has(singleOwner) && isDescendantOrSelf(singleOwner, root)
      ? singleOwner
      : root;

  return {
    owners,
    tagIds,
    hasUnowned,
    singleOwner,
    attachTarget,
  };
}

function collectBatchCandidates(root) {
  root.updateMatrixWorld(true);
  const buckets = new Map();
  const sources = [];
  const rigid = [];
  const visit = (o) => {
    if (o !== root && o.userData.nxDynamic) {
      rigid.push(o);
      return;
    }
    if (o.isMesh && !o.isBatchedMesh && !o.isInstancedMesh && !o.userData.nxNoBake && !o.userData.nxBaked) {
      const mat = o.material;
      if (mat && !Array.isArray(mat) && o.geometry?.attributes?.position) {
        const key = `${mat.uuid}|${o.castShadow ? 1 : 0}${o.receiveShadow ? 1 : 0}${o.userData.nxNoOcclude ? 1 : 0}${o.userData.nxNoFrame ? 1 : 0}`;
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push(o);
        sources.push(o);
      }
    }
    for (const child of [...o.children]) visit(child);
  };
  visit(root);
  return { buckets, sources, rigid };
}

function copySemanticUserData(src, dst) {
  for (const [k, v] of Object.entries(src || {})) {
    if (k === 'nxSolid' || k === 'nxBaked' || k === 'nxBatched' || k === 'nxNoBake') continue;
    dst[k] = v;
  }
}

function replaceSourcesWithStubs(sources) {
  const stubMap = new Map();
  for (const o of sources) {
    const parent = o.parent;
    if (!parent) continue;
    const keepStub = Boolean(o.children.length || o.userData?.nx || o.userData?.nxFigure);
    if (keepStub) {
      const stub = new T.Group();
      stub.name = o.name;
      stub.position.copy(o.position);
      stub.quaternion.copy(o.quaternion);
      stub.scale.copy(o.scale);
      copySemanticUserData(o.userData, stub.userData);
      for (const child of [...o.children]) stub.add(child);
      parent.add(stub);
      stubMap.set(o, stub);
    }
    parent.remove(o);
    o.geometry.dispose();
  }
  return stubMap;
}

function remapReplacedOwners(meshes, stubMap) {
  if (!stubMap || stubMap.size === 0) return;
  const resolveOwner = (o) => (o && stubMap.has(o) ? stubMap.get(o) : o);
  for (let i = 0; i < meshes.length; i++) {
    const m = meshes[i];
    if (Array.isArray(m.userData.nxSourceOwners)) {
      m.userData.nxSourceOwners = m.userData.nxSourceOwners.map(resolveOwner);
    }
    if (m.userData.nxSingleOwner) {
      m.userData.nxSingleOwner = resolveOwner(m.userData.nxSingleOwner);
    }
    for (const list of [
      m.userData.nxSourcePieces,
      m.userData.nxBatchInstances,
      m.geometry?.userData?.nxShells,
    ]) {
      if (!Array.isArray(list)) continue;
      for (let j = 0; j < list.length; j++) {
        if (list[j]?.owner) list[j].owner = resolveOwner(list[j].owner);
      }
    }
  }
}

/**
 * Tier-1 Static Batcher: merges static meshes per `(material, castShadow,
 * receiveShadow, nxNoOcclude, nxNoFrame)` into merged `THREE.Mesh` objects,
 * preserving child/semantic anchor stubs, single-owner parenting, and
 * owner-aware `userData.nxSourceOwners` / `userData.nxSourceTagIds` /
 * `geometry.userData.nxShells` metadata so closed-manifold and spatial audits
 * accurately resolve every individual source solid.
 */
export function bakeStaticGroup(root, { recursive = true } = {}) {
  const { buckets, sources, rigid } = collectBatchCandidates(root);
  const sourceSet = new Set(sources);
  const created = [];
  let merged = 0;

  for (const list of buckets.values()) {
    const ownershipList = list.map((o) => extractSourceOwnership(o));
    const summary = summarizeBucketOwnership(ownershipList, root, sourceSet);
    const targetInverse = new T.Matrix4().copy(summary.attachTarget.matrixWorld).invert();

    const parts = [];
    const shells = [];
    let indexCursor = 0;
    let vertexCursor = 0;

    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      const ownership = ownershipList[i];
      const geo = normalizeGeometryForBatch(o.geometry);
      geo.computeBoundingBox();
      const localBounds = box3ToPlain(geo.boundingBox);

      const local = new T.Matrix4().multiplyMatrices(targetInverse, o.matrixWorld);
      geo.applyMatrix4(local);
      if (local.determinant() < 0) {
        // applyMatrix4 already transforms normals by the inverse-transpose normal matrix
        // (preserving outward orientation under reflection); only triangle winding flips.
        flipWinding(geo);
      }
      geo.computeBoundingBox();
      const bounds = box3ToPlain(geo.boundingBox);
      const vertexCount = geo.attributes.position.count;
      const indexCount = geo.index.count;

      shells.push({
        index: i,
        name: ownership.sourceName,
        start: indexCursor,
        count: indexCount,
        vertexStart: vertexCursor,
        vertexCount,
        solid: Boolean(o.userData.nxSolid),
        open: o.userData.nxOpen || null,
        owner: ownership.owner,
        ownerId: ownership.ownerId,
        ownerKind: ownership.ownerKind,
        tagId: ownership.tagId,
        tagIds: ownership.tagIds,
        ancestorNames: ownership.ancestorNames,
        noOcclude: ownership.noOcclude,
        noFrame: ownership.noFrame,
        noCollide: ownership.noCollide,
        localBounds,
        bounds,
        matrix: local.clone(),
        matrixElements: Array.from(local.elements),
      });
      indexCursor += indexCount;
      vertexCursor += vertexCount;
      parts.push(geo);
    }

    const geometry = parts.length === 1 ? parts[0] : T.mergeGeometries(parts, false);
    if (!geometry) throw new Error('bakeStaticGroup: mergeGeometries failed');
    geometry.userData.nxShells = shells;
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();

    const first = list[0];
    const out = new T.Mesh(geometry, first.material);
    out.castShadow = first.castShadow;
    out.receiveShadow = first.receiveShadow;
    out.userData.nxBaked = true;
    out.userData.nxSourceOwners = summary.owners;
    out.userData.nxSourceTagIds = summary.tagIds;
    out.userData.nxSingleOwner = summary.singleOwner;
    out.userData.nxHasUnownedSources = summary.hasUnowned;
    out.userData.nxSourcePieces = shells;
    if (first.userData.nxNoOcclude) out.userData.nxNoOcclude = true;
    if (first.userData.nxNoFrame) out.userData.nxNoFrame = true;
    out.name = `baked.${first.material.name || 'material'}`;
    summary.attachTarget.add(out);
    created.push(out);
    merged++;
  }

  const stubMap = replaceSourcesWithStubs(sources);
  remapReplacedOwners(created, stubMap);
  root.updateMatrixWorld(true);

  const total = { mode: 'merged', sourceMeshes: sources.length, bakedMeshes: merged };
  if (recursive) {
    for (const body of rigid) {
      const inner = bakeStaticGroup(body, { recursive });
      total.sourceMeshes += inner.sourceMeshes;
      total.bakedMeshes += inner.bakedMeshes;
    }
  }
  return total;
}

/**
 * Checks whether `THREE.BatchedMesh` + `WEBGL_multi_draw` are available.
 * When `renderer` is omitted (headless CPU scene construction), availability
 * depends solely on `THREE.BatchedMesh` being present.
 */
export function supportsMultiDrawBatching(renderer = null) {
  if (typeof T.BatchedMesh !== 'function') return false;
  if (!renderer) return true;
  const gl = renderer.getContext?.();
  if (!gl || typeof gl.getExtension !== 'function') return false;
  return Boolean(gl.getExtension('WEBGL_multi_draw'));
}

/**
 * Tier-2 Apple Silicon Multi-Draw Static Batcher (`THREE.BatchedMesh` via
 * `WEBGL_multi_draw`, with graceful `bakeStaticGroup` / `mergeGeometries`
 * fallback whenever `WEBGL_multi_draw` or `THREE.BatchedMesh` is absent).
 *
 * Groups static meshes per `(material, castShadow, receiveShadow, nxNoOcclude,
 * nxNoFrame)` into a single multi-draw `THREE.BatchedMesh` with per-object
 * frustum culling and per-instance visibility/matrix handles, preserving
 * owner-aware `userData.nxSourceOwners`, `userData.nxSourceTagIds`,
 * `userData.nxBatchInstances`, and `geometry.userData.nxShells` metadata.
 */
export function createBatchedStaticGroup(
  root,
  {
    renderer = null,
    recursive = true,
    perObjectFrustumCulled = true,
    sortObjects = false,
    forceMerge = false,
  } = {},
) {
  if (forceMerge || !supportsMultiDrawBatching(renderer)) {
    const fallback = bakeStaticGroup(root, { recursive });
    return { ...fallback, mode: 'merged_fallback', batchedMeshes: 0, instances: 0 };
  }

  const { buckets, sources, rigid } = collectBatchCandidates(root);
  const sourceSet = new Set(sources);
  const identity = new T.Matrix4();
  const created = [];
  let batchedMeshes = 0;
  let totalInstances = 0;

  try {
    for (const list of buckets.values()) {
      const ownershipList = list.map((o) => extractSourceOwnership(o));
      const summary = summarizeBucketOwnership(ownershipList, root, sourceSet);
      const targetInverse = new T.Matrix4().copy(summary.attachTarget.matrixWorld).invert();

      const prepared = [];
      let totalVerts = 0;
      let totalIndices = 0;

      for (let i = 0; i < list.length; i++) {
        const o = list[i];
        const ownership = ownershipList[i];
        const geo = normalizeGeometryForBatch(o.geometry);
        const local = new T.Matrix4().multiplyMatrices(targetInverse, o.matrixWorld);
        let instMatrix = local;
        if (local.determinant() < 0) {
          // Bake mirrored transforms into geometry so front-face winding stays outward.
          // applyMatrix4 already transforms normals via the inverse-transpose normal matrix.
          geo.applyMatrix4(local);
          flipWinding(geo);
          instMatrix = identity;
        }
        geo.computeBoundingBox();
        geo.computeBoundingSphere();
        const localBounds = box3ToPlain(geo.boundingBox);
        const instBB = geo.boundingBox ? geo.boundingBox.clone().applyMatrix4(instMatrix) : null;
        const bounds = box3ToPlain(instBB);

        totalVerts += geo.attributes.position.count;
        totalIndices += geo.index.count;
        prepared.push({
          source: o,
          ownership,
          geo,
          matrix: instMatrix,
          localBounds,
          bounds,
          solid: Boolean(o.userData.nxSolid),
          open: o.userData.nxOpen || null,
        });
      }

      const first = list[0];
      const batch = new T.BatchedMesh(
        Math.max(1, prepared.length),
        Math.max(1, totalVerts),
        Math.max(1, totalIndices),
        first.material,
      );
      batch.castShadow = first.castShadow;
      batch.receiveShadow = first.receiveShadow;
      batch.perObjectFrustumCulled = perObjectFrustumCulled;
      batch.sortObjects = sortObjects;
      batch.userData.nxBaked = true;
      batch.userData.nxBatched = true;
      batch.userData.nxSourceOwners = summary.owners;
      batch.userData.nxSourceTagIds = summary.tagIds;
      batch.userData.nxSingleOwner = summary.singleOwner;
      batch.userData.nxHasUnownedSources = summary.hasUnowned;
      if (first.userData.nxNoOcclude) batch.userData.nxNoOcclude = true;
      if (first.userData.nxNoFrame) batch.userData.nxNoFrame = true;
      batch.name = `batched.${first.material.name || 'material'}`;

      const instances = [];
      const shells = [];
      let indexCursor = 0;
      let vertexCursor = 0;

      for (const item of prepared) {
        const geometryId = batch.addGeometry(item.geo);
        const instanceId = batch.addInstance(geometryId);
        batch.setMatrixAt(instanceId, item.matrix);
        const range =
          typeof batch.getGeometryRangeAt === 'function'
            ? batch.getGeometryRangeAt(geometryId)
            : null;
        const start = range ? range.start : indexCursor;
        const count = range ? range.count : item.geo.index.count;
        const vertexStart = range ? range.vertexStart : vertexCursor;
        const vertexCount = range ? range.vertexCount : item.geo.attributes.position.count;
        const matrixClone = item.matrix.clone();
        const matrixElements = Array.from(matrixClone.elements);

        const record = {
          name: item.ownership.sourceName,
          geometryId,
          instanceId,
          start,
          count,
          vertexStart,
          vertexCount,
          solid: item.solid,
          open: item.open,
          owner: item.ownership.owner,
          ownerId: item.ownership.ownerId,
          ownerKind: item.ownership.ownerKind,
          tagId: item.ownership.tagId,
          tagIds: item.ownership.tagIds,
          ancestorNames: item.ownership.ancestorNames,
          noOcclude: item.ownership.noOcclude,
          noFrame: item.ownership.noFrame,
          noCollide: item.ownership.noCollide,
          localBounds: item.localBounds,
          bounds: item.bounds,
          matrix: matrixClone,
          matrixElements,
        };
        instances.push(record);
        shells.push(record);
        indexCursor += item.geo.index.count;
        vertexCursor += item.geo.attributes.position.count;
        item.geo.dispose();
        totalInstances++;
      }

      batch.computeBoundingBox();
      batch.computeBoundingSphere();
      batch.userData.nxBatchInstances = instances;
      batch.geometry.userData.nxShells = shells;
      summary.attachTarget.add(batch);
      created.push(batch);
      batchedMeshes++;
    }
  } catch {
    for (const b of created) {
      b.parent?.remove(b);
      b.dispose?.();
    }
    // Graceful fallback to standard mergeGeometries if a runtime lacks full BatchedMesh support.
    const fallback = bakeStaticGroup(root, { recursive });
    return { ...fallback, mode: 'merged_fallback', batchedMeshes: 0, instances: 0 };
  }

  const stubMap = replaceSourcesWithStubs(sources);
  remapReplacedOwners(created, stubMap);
  root.updateMatrixWorld(true);

  const total = {
    mode: 'batched',
    sourceMeshes: sources.length,
    bakedMeshes: batchedMeshes,
    batchedMeshes,
    instances: totalInstances,
  };

  if (recursive) {
    for (const body of rigid) {
      const inner = createBatchedStaticGroup(body, {
        renderer,
        recursive,
        perObjectFrustumCulled,
        sortObjects,
        forceMerge,
      });
      total.sourceMeshes += inner.sourceMeshes;
      total.bakedMeshes += inner.bakedMeshes;
      total.batchedMeshes += inner.batchedMeshes;
      total.instances += inner.instances;
    }
  }

  return total;
}

// Metre-scaled deterministic DataTexture builder (bit-identical in Node.js and WebGL2).
function dataTexture(w, h, fill, { tile = [1, 1], srgb = true, clampEdge = false } = {}) {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b, a = 255] = fill(x, y, w, h);
      const i = (y * w + x) * 4;
      data[i] = clamp(Math.round(r), 0, 255);
      data[i + 1] = clamp(Math.round(g), 0, 255);
      data[i + 2] = clamp(Math.round(b), 0, 255);
      data[i + 3] = clamp(Math.round(a), 0, 255);
    }
  }
  const tex = new T.DataTexture(data, w, h, T.RGBAFormat);
  tex.wrapS = tex.wrapT = clampEdge ? T.ClampToEdgeWrapping : T.RepeatWrapping;
  tex.repeat.set(1 / tile[0], 1 / tile[1]);
  tex.magFilter = T.LinearFilter;
  tex.minFilter = T.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  if (srgb) tex.colorSpace = T.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

const grain = (x, y, seed, amp) => (hash2(x, y, seed) - 0.5) * amp;

function woodGrain(seed, plankW = 0, contrast = 1) {
  return (x, y, w, h) => {
    const u = x / w;
    const v = y / h;
    const fibre = (smoothNoise2(u, v, 3, 56, seed) - 0.5) * 22 * contrast;
    const figure = (smoothNoise2(u + 0.11 * sin(tau * v), v, 2, 9, seed + 7) - 0.5) * 12 * contrast;
    let d = fibre + figure + grain(x, y, seed + 13, 3);
    if (plankW > 0) {
      const lane = Math.floor(v * plankW);
      const lv = (v * plankW) % 1;
      const shifted = (u + hash2(lane, 3, seed + 31) * 0.7) % 1;
      d += (hash2(lane, 0, seed + 19) - 0.5) * 9;
      if (lv < 0.035 || shifted < 0.006) d -= 20;
    }
    return d;
  };
}

function wood(base, ...pattern) {
  const sample = woodGrain(...pattern);
  return (x, y, w, h) => add3(base, sample(x, y, w, h));
}

function woodRelief(...pattern) {
  const sample = woodGrain(...pattern);
  return (x, y, w, h) => clamp(0.55 + sample(x, y, w, h) / 48);
}

const BONDS = {
  ashlar: [2, 4, 0.5, 0.012, 0.024],
  brick: [2, 8, 0.5, 0.022, 0.07],
  tile: [2, 2, 0, 0.012, 0.012],
};

function bondAt(u, v, [cols, rows, bond, jointU, jointV]) {
  const row = Math.floor(v * rows);
  const lv = (v * rows) % 1;
  const su = (u * cols + (row % 2) * bond) % cols;
  const lu = su % 1;
  const mortar = lv < jointV || lv > 1 - jointV || lu < jointU || lu > 1 - jointU;
  return { row, col: Math.floor(su), mortar };
}

const copperPatina = (u, v) => ease(0.62, 0.86, smoothNoise2(u, v, 4, 4, 283));

function buildTextures(P, pbr) {
  const coal = hexRGB(P.coal);
  const ash = hexRGB(P.ash);
  const ember = hexRGB(P.ember);
  const recess = hexRGB(P.recess);
  const brass = hexRGB(P.brass);
  const parchment = hexRGB(P.parchment);
  const blue = hexRGB(P.blue);

  function masonry(base, joint, seed, layout, tone = 9) {
    const [cols, rows] = layout;
    return (x, y, w, h) => {
      const u = x / w;
      const v = y / h;
      const { col, row, mortar } = bondAt(u, v, layout);
      const g = grain(x, y, seed + 5, 5);
      if (mortar) {
        return add3(joint, g * 0.5);
      }
      const block = (hash2(col, row, seed) - 0.5) * tone;
      const mottle = (smoothNoise2(u, v, cols * 3, rows * 3, seed + 3) - 0.5) * 8;
      return add3(base, block + mottle + g);
    };
  }

  const oakBase = mix3(coal, ember, 0.2);
  const walnutBase = mix3(recess, ember, 0.17);
  const stoneBase = mix3(coal, ash, 0.36);
  const sandBase = mix3(mix3(ash, ember, 0.26), coal, 0.22);

  return {
    oak: dataTexture(128, 128, wood(oakBase, 101), { tile: [0.9, 0.45] }),
    walnut: dataTexture(128, 128, wood(walnutBase, 127), { tile: [0.9, 0.45] }),
    floorboard: dataTexture(128, 128, wood(mix3(oakBase, recess, 0.34), 149, 4, 0.8), { tile: [1.8, 0.52] }),
    wainscot: dataTexture(
      128,
      128,
      (x, y, w, h) => {
        const u = x / w;
        const v = y / h;
        const lu = (u * 2) % 1;
        const base = add3(
          [59, 43, 33],
          (smoothNoise2(u, v, 40, 3, 163) - 0.5) * 9 + grain(x, y, 167, 3),
        );
        const stile = lu < 0.085 || lu > 0.915;
        const bevel = (lu > 0.085 && lu < 0.11) || (lu > 0.89 && lu < 0.915);
        return add3(base, stile ? 6 : bevel ? -12 : 0);
      },
      { tile: [0.6, 0.6] },
    ),
    ashlar: dataTexture(128, 128, masonry(stoneBase, [52, 47, 42], 181, BONDS.ashlar), {
      tile: [1.2, 1.2],
    }),
    brick: dataTexture(128, 128, masonry([98, 64, 50], [64, 58, 52], 193, BONDS.brick, 13), {
      tile: [0.46, 0.6],
    }),
    tile: dataTexture(128, 128, masonry(mix3(coal, ash, 0.22), [44, 40, 36], 211, BONDS.tile, 6), {
      tile: [0.9, 0.9],
    }),
    sandstone: dataTexture(
      128,
      128,
      (x, y, w, h) => {
        const u = x / w;
        const v = y / h;
        const strata = (smoothNoise2(u, v, 2, 22, 223) - 0.5) * 16;
        const pit = hash2(x >> 1, y >> 1, 227) > 0.975 ? -14 : 0;
        return add3(sandBase, strata + pit + grain(x, y, 229, 5));
      },
      { tile: [1.4, 1.4] },
    ),
    terrazzo: dataTexture(
      128,
      128,
      (x, y, w, h) => {
        const u = x / w;
        const v = y / h;
        const lu = (u * 2) % 1;
        const lv = (v * 2) % 1;
        const g = grain(x, y, 239, 2.5);
        if (lu < 0.007 || lu > 0.993 || lv < 0.007 || lv > 0.993) return add3([38, 34, 30], g * 0.4);
        const alt = (Math.floor(u * 2) + Math.floor(v * 2)) % 2 ? 5 : 0;
        const chip = hash2(x >> 1, y >> 1, 241);
        const d =
          (smoothNoise2(u, v, 16, 16, 251) - 0.5) * 3.5 +
          (chip > 0.965 ? 11 : chip < 0.03 ? -7 : 0);
        return add3([52 + alt, 47 + alt, 42 + alt], d + g);
      },
      { tile: [0.6, 0.6] },
    ),
    plaster: dataTexture(
      128,
      128,
      (x, y, w, h) => {
        const u = x / w;
        const v = y / h;
        return add3(mix3(coal, ash, 0.3), (smoothNoise2(u, v, 7, 7, 257) - 0.5) * 9 + grain(x, y, 263, 3));
      },
      { tile: [1.6, 1.6] },
    ),
    brushedSteel: dataTexture(
      128,
      64,
      (x, y) => {
        const b = 150 + (hash2(x >> 3, y, 269) - 0.5) * 14 + grain(x, y, 271, 5);
        return [b, b - 2, b - 5];
      },
      { tile: [0.5, 0.25] },
    ),
    brass: dataTexture(
      64,
      64,
      (x, y, w, h) => {
        const u = x / w;
        const v = y / h;
        return add3(
          brass,
          (smoothNoise2(u, v, 5, 5, 277) - 0.5) * 14 + (hash2(x >> 2, y, 281) - 0.5) * 6,
        );
      },
      { tile: [0.3, 0.3] },
    ),
    copper: dataTexture(
      64,
      64,
      (x, y, w, h) => {
        const u = x / w;
        const v = y / h;
        const patina = copperPatina(u, v);
        if (pbr) return add3(mix3([241, 183, 153], [74, 104, 96], patina), grain(x, y, 293, 6));
        return add3(mix3(mix3(recess, ember, 0.42), [74, 104, 96], patina * 0.3), grain(x, y, 293, 6));
      },
      { tile: [0.3, 0.3] },
    ),
    woolTwill: dataTexture(
      64,
      64,
      (x, y) => add3([74, 70, 65], ((x + y) % 4 < 2 ? 4 : -4) + grain(x, y, 307, 8)),
      { tile: [0.05, 0.05] },
    ),
    linen: dataTexture(
      64,
      64,
      (x, y) => {
        const weave = (x % 2 ? 3 : -3) + (y % 2 ? 2 : -2);
        return add3([168, 160, 146], weave + grain(x, y, 311, 7));
      },
      { tile: [0.04, 0.04] },
    ),
    ruledPaper: dataTexture(
      128,
      128,
      (x, y, w, h) => {
        const v = y / h;
        const u = x / w;
        const line = (v * 16) % 1 < 0.07 && u > 0.06 && u < 0.94;
        return add3(parchment, (hash2(x >> 1, y >> 1, 313) - 0.5) * 4.5 - (line ? 17 : 0));
      },
      { tile: [0.21, 0.297], clampEdge: false },
    ),
    leather: dataTexture(
      64,
      64,
      (x, y, w, h) => {
        const cell = smoothNoise2(x / w, y / h, 18, 18, 317);
        return add3([78, 44, 34], (cell - 0.5) * 16 + grain(x, y, 331, 5));
      },
      { tile: [0.12, 0.12] },
    ),
    bark: dataTexture(
      64,
      128,
      (x, y, w, h) => {
        const ridge = (smoothNoise2(x / w, y / h, 14, 3, 337) - 0.5) * 26;
        return add3([58, 49, 41], ridge + grain(x, y, 347, 6));
      },
      { tile: [0.5, 1.0] },
    ),
    slateBoard: dataTexture(
      128,
      128,
      (x, y, w, h) => {
        const smear = (smoothNoise2(x / w, y / h, 3, 5, 349) - 0.5) * 9;
        return add3([35, 38, 37], smear + grain(x, y, 353, 3));
      },
      { tile: [1.5, 1.0] },
    ),
    wetSlate: dataTexture(
      128,
      128,
      (x, y, w, h) => {
        const u = x / w;
        const v = y / h;
        const wet = ease(
          0.44,
          0.7,
          0.6 * smoothNoise2(u, v, 4, 4, 359) + 0.4 * smoothNoise2(u, v, 11, 11, 367),
        );
        return add3(mix3([62, 64, 66], mix3([62, 64, 66], blue, 0.12), wet), -wet * 10 + grain(x, y, 373, 5));
      },
      { tile: [1.6, 1.6] },
    ),
    wetSlateRough: dataTexture(
      128,
      128,
      (x, y, w, h) => {
        const u = x / w;
        const v = y / h;
        const wet = ease(
          0.44,
          0.7,
          0.6 * smoothNoise2(u, v, 4, 4, 359) + 0.4 * smoothNoise2(u, v, 11, 11, 367),
        );
        const r = clamp(lerp(0.66, 0.4, wet) + grain(x, y, 379, 0.03), 0.34, 0.72) * 255;
        return [pbr ? wet * 255 : r, r, r];
      },
      { tile: [1.6, 1.6], srgb: false },
    ),
    nightGlass: dataTexture(
      128,
      128,
      (x, y, w, h) => {
        const u = x / (w - 1);
        const v = y / (h - 1);
        const border = 1 - ease(0, 0.065, Math.min(u, 1 - u, v, 1 - v));
        const mist = border * (0.35 + 0.65 * smoothNoise2(u, v, 32, 32, 383));
        return [142 + mist * 38, 162 + mist * 34, 180 + mist * 28, clamp(0.1 + mist * 0.24) * 255];
      },
      { clampEdge: true },
    ),
    foliage: dataTexture(
      64,
      64,
      (x, y, w, h) => {
        const clump = (smoothNoise2(x / w, y / h, 9, 9, 389) - 0.5) * 20;
        return add3([66, 78, 62], clump + grain(x, y, 397, 6));
      },
      { tile: [0.5, 0.5] },
    ),
  };
}

// Extended timber and stone, one texture per call; every base colour leans on the theme palette
// just enough to sit in the scene while the species stays recognisable.
const STOCK_TEXTURES = Object.freeze({
  mahogany: (P) =>
    dataTexture(128, 128, wood(mix3([106, 54, 38], hexRGB(P.recess), 0.14), 401), { tile: [0.9, 0.45] }),
  ebony: (P) =>
    dataTexture(128, 128, wood(mix3([34, 28, 25], hexRGB(P.recess), 0.08), 409, 0, 0.45), { tile: [0.9, 0.45] }),
  pine: (P) =>
    dataTexture(128, 128, wood(mix3([182, 146, 100], hexRGB(P.ash), 0.22), 419, 0, 0.85), { tile: [0.9, 0.3] }),
  // The culm runs along u: straight fibre with one dark node ring per 0.3 m tile.
  bamboo: (P) => {
    const base = mix3([192, 160, 108], hexRGB(P.ash), 0.18);
    const fibre = wood(base, 431, 0, 0.55);
    return dataTexture(
      128,
      64,
      (x, y, w, h) => {
        const u = x / w;
        const node = u < 0.018 ? -46 : u < 0.05 ? 12 : 0;
        return add3(fibre(x, y, w, h), node);
      },
      { tile: [0.3, 0.12] },
    );
  },
  marble: (P) => {
    const base = mix3([222, 218, 210], hexRGB(P.ash), 0.2);
    const vein = mix3([128, 126, 126], hexRGB(P.coal), 0.25);
    return dataTexture(
      128,
      128,
      (x, y, w, h) => {
        const u = x / w;
        const v = y / h;
        // Two folded waves of whole-number frequency, bent by noise, tile without a seam.
        const bend = 2.6 * (smoothNoise2(u, v, 3, 3, 433) - 0.5) + 1.1 * (smoothNoise2(u, v, 10, 10, 439) - 0.5);
        const main = 1 - Math.abs(sin(pi * (u + 2 * v) + bend));
        const fine = 1 - Math.abs(sin(pi * (2 * u - v) - 1.2 * bend + 1));
        const strength = ease(0.72, 1, main) * smoothNoise2(u, v, 4, 4, 443) + 0.35 * ease(0.93, 1, fine);
        const cloud = (smoothNoise2(u, v, 6, 6, 449) - 0.5) * 10;
        return add3(mix3(base, vein, clamp(strength, 0, 1)), cloud + grain(x, y, 457, 2));
      },
      { tile: [0.8, 0.8] },
    );
  },
});

// Relief in metres over one UV tile. Reuse the albedo's grain, joints and weave.
const RELIEF = {
  oak: [0.0015, woodRelief(101)],
  walnut: [0.001, woodRelief(127)],
  floorboard: [0.003, woodRelief(149, 4, 0.8)],
  mahogany: [0.0008, woodRelief(401)],
  ebony: [0.0006, woodRelief(409, 0, 0.45)],
  pine: [0.0014, woodRelief(419, 0, 0.85)],
  stainless: [0.00018, (x, y) => hash2(x >> 3, y, 269)],
  brass: [0.00025, (x, y) => hash2(x >> 2, y, 281)],
  woolTwill: [0.00032, (x, y) => (x + y) % 4 < 2 ? 0.84 : 0.16],
  linen: [0.00019, (x, y) => 0.5 + 0.45 * sin((x + y) * pi / 2) * (x % 2 ? 1 : -1)],
  leather: [0.0007, (x, y, w, h) => smoothNoise2(x / w, y / h, 18, 18, 317)],
};

// Centred derivatives wrap around the tile. Account for non-square texels.
function reliefNormals(height, w, h, tile) {
  return dataTexture(w, h, (x, y) => {
    const dx = height[y * w + (x + w - 1) % w] - height[y * w + (x + 1) % w];
    const dy = height[((y + h - 1) % h) * w + x] - height[((y + 1) % h) * w + x];
    const nx = dx * w / (2 * tile[0]), ny = dy * h / (2 * tile[1]);
    const scale = 127.5 / Math.sqrt(nx * nx + ny * ny + 1);
    return [127.5 + nx * scale, 127.5 + ny * scale, 127.5 + scale];
  }, { tile, srgb: false });
}

function craftedMaps(name, palette) {
  const { tile, pixels: [w, h], sample, accent } = CRAFTED_SURFACES[name];
  const color = hexRGB(PBR_FINISHES[name].color);
  const tint = hexRGB(palette.coal);
  const base = mix3(color, tint, name === 'flutedGlass' ? 0.04 : 0.12);
  const second = accent && mix3(hexRGB(accent), tint, 0.12);
  const height = new Float32Array(w * h);
  const channels = new Float32Array(w * h * 3);
  // Use one periodic field for pigment, relief, and optical channels.
  const map = dataTexture(w, h, (x, y) => {
    const point = sample((x + 0.5) / w, (y + 0.5) / h);
    const i = y * w + x;
    height[i] = point.relief * 0.001;
    channels[i * 3] = point.ao ?? 1;
    channels[i * 3 + 1] = point.rough;
    channels[i * 3 + 2] = point.metal ?? 0;
    const pigment = second ? mix3(base, second, point.accent) : base;
    const speckle = name === 'flutedGlass' ? 0 : grain(x, y, 883, 4);
    return add3(pigment, point.tone + speckle);
  }, { tile });
  const packed = dataTexture(w, h, (x, y) => {
    const k = 3 * (y * w + x);
    return [255 * channels[k], 255 * channels[k + 1], 255 * channels[k + 2]];
  }, { tile, srgb: false });
  return { map, normalMap: reliefNormals(height, w, h, tile), ormMap: packed };
}

// Slots stay assignable so scenes can substitute their own map or material before first use.
function lazySlot(target, key, make, enumerable = false) {
  const settle = value => Object.defineProperty(target, key, {
    value, enumerable: true, configurable: true, writable: true,
  });
  Object.defineProperty(target, key, {
    configurable: true, enumerable, get: () => settle(make())[key], set: settle,
  });
}

function finishMaps(name, map, tex) {
  const { width: w, height: h } = map.image;
  const tile = [1 / map.repeat.x, 1 / map.repeat.y];
  const data = fill => dataTexture(w, h, fill, { tile, srgb: false });
  const { roughness, metalness } = PBR_FINISHES[name];
  if (name === 'wetSlate') return { roughnessMap: tex.wetSlateRough, clearcoatMap: tex.wetSlateRough };
  if (name === 'copper') {
    // Oxide is rougher than the conductor below it and reflects as a dielectric.
    tex.copperORM = data((x, y) => {
      const oxide = copperPatina(x / w, y / h);
      return [255, 255 * lerp(roughness, 0.78, oxide), 255 * (1 - oxide)];
    });
    return { roughnessMap: tex.copperORM, metalnessMap: tex.copperORM };
  }
  const bond = BONDS[name];
  if (!bond && !RELIEF[name]) return {};
  const [depth, sample] = bond ? [name === 'tile' ? 0.002 : 0.006] : RELIEF[name];
  const height = new Float32Array(w * h);
  const packed = data((x, y) => {
    const joint = bond && bondAt(x / w, y / h, bond).mortar;
    const level = bond ? (joint ? 0 : 0.9 + grain(x, y, 463, 0.16)) : sample(x, y, w, h);
    height[y * w + x] = level * depth;
    const r = joint ? 0.94 : roughness + (0.5 - level) * 0.16;
    return [joint ? 0 : 255, 255 * r, 255 * metalness];
  });
  const normal = reliefNormals(height, w, h, tile);
  tex[`${name}Normal`] = normal;
  tex[`${name}ORM`] = packed;
  const maps = { normalMap: normal, roughnessMap: packed };
  if (bond) {
    maps.aoMap = packed;
    maps.aoMapIntensity = 0.25;
  }
  if (name === 'tile') maps.clearcoatMap = packed;
  return maps;
}

/**
 * Creates a theme-driven PBR material and watertight geometry atelier.
 *
 * @param {string|object} [themeOrId] - Registered theme id (`'night_study'`,
 *   `'archival_paper'`) or a validated theme object from `../themes/index.js`.
 * @param {{ pbr?: boolean }} [options] - Use physical finishes on catalogue materials.
 */
export function createAtelier(themeOrId = undefined, { pbr = false } = {}) {
  if (typeof pbr !== 'boolean') throw new TypeError('Expected a boolean pbr option');
  const theme = resolveTheme(themeOrId);
  const pal = theme.palette;
  const accents = theme.accents || {};

  const P = Object.freeze({
    canvas: pal.ground,
    raised: pal.surfaceRaised,
    recess: pal.recess,
    coal: pal.shaded,
    ash: pal.lit,
    ink: pal.ink,
    peak: pal.peak,
    blue: pal.accent,
    blueShade: pal.accentShade,
    ember: accents.ember?.lit ?? theme.swatches?.ember?.lit ?? '#D98A4E',
    brass: accents.brass?.lit ?? theme.swatches?.brass?.lit ?? '#C4A46B',
    parchment: accents.parchment?.lit ?? theme.swatches?.parchment?.lit ?? '#CFC7B8',
    aoTarget: pal.contactAo ?? '#090807',
  });

  const tex = buildTextures(P, pbr);
  const materialInterner = createMaterialInterner();
  const blend = (a, b, t) => new T.Color(a).lerp(new T.Color(b), t);
  const mat = (color, roughness = 0.68, metalness = 0.02, opts = {}) =>
    materialInterner.getOrCreate(color, roughness, metalness, opts, () => {
      const cleanOpts =
        opts && (Object.prototype.hasOwnProperty.call(opts, 'unique') || Object.prototype.hasOwnProperty.call(opts, 'shared'))
          ? (() => {
              const { unique: _u, shared: _s, ...rest } = opts;
              return rest;
            })()
          : opts;
      return new T.MeshStandardMaterial({ color, roughness, metalness, ...cleanOpts });
    });
  const mapped = (map, roughness, metalness = 0.02, opts = {}) =>
    mat('#FFFFFF', roughness, metalness, { map, ...opts });
  const solidFinish = (name, ...legacy) => pbr ? createPBRMaterial(name) : mat(...legacy);
  const mappedFinish = (name, roughness, metalness, opts, map = tex[name]) =>
    pbr ? createPBRMaterial(name, { map, ...finishMaps(name, map, tex) }) : mapped(map, roughness, metalness, opts);

  // Strict theme swatch lookup — throws RangeError on unknown swatch keys.
  const swatch = (name, { roughness = 0.74, metalness = 0.02, shaded = false, opts = {} } = {}) => {
    const pair = resolveSwatch(theme, name);
    const matName = `swatch.${name}${shaded ? '.shaded' : ''}`;
    const out = mat(shaded ? pair.shaded : pair.lit, roughness, metalness, { name: matName, ...opts });
    if (!out.name) out.name = matName;
    return out;
  };

  const m = {
    // Neutral ladder & primary accent
    coal: mat(P.coal, 0.74),
    ash: mat(P.ash, 0.66, 0.03),
    ink: mat(P.ink, 0.62),
    night: mat(P.canvas, 0.5, 0.04),
    suit: mat(P.raised, 0.78),
    recess: mat(P.recess, 0.6),
    slate: mat(blend(P.coal, P.blueShade, 0.18), 0.72, 0.04),
    ironGall: mat(P.blue, 0.55, 0.04),
    ironGallDeep: mat(P.blueShade, 0.6, 0.04),
    // Timber
    oak: mappedFinish('oak', 0.56),
    walnut: mappedFinish('walnut', 0.5, 0.03),
    floorboard: mappedFinish('floorboard', 0.58),
    wainscot: mapped(tex.wainscot, 0.5, 0.03),
    bark: mapped(tex.bark, 0.9, 0),
    // Masonry & floors
    ashlar: mappedFinish('ashlar', 0.86, 0),
    brick: mappedFinish('brick', 0.88, 0),
    tile: mappedFinish('tile', 0.62, 0.02),
    sandstone: mapped(tex.sandstone, 0.9, 0),
    terrazzo: mapped(tex.terrazzo, 0.48, 0.04),
    plaster: mapped(tex.plaster, 0.92, 0),
    slateBoard: mapped(tex.slateBoard, 0.86, 0),
    wetSlate: mappedFinish('wetSlate', 1.0, 0.02, { roughnessMap: tex.wetSlateRough }),
    plinthSlab: mat(P.raised, 0.72, 0.04),
    plinthTrim: mat(blend(P.coal, P.ash, 0.12), 0.44, 0.48),
    // Metals
    steel: solidFinish('steel', '#9B958B', 0.4, 0.6),
    stainless: mappedFinish('stainless', 0.42, 0.64, { color: '#C8C2B8' }, tex.brushedSteel),
    chrome: solidFinish('chrome', '#B4AFA5', 0.3, 0.78),
    bronzeDark: solidFinish('bronzeDark', '#5A4938', 0.36, 0.72),
    brass: mappedFinish('brass', 0.36, 0.58),
    gold: solidFinish('gold', P.brass, 0.32, 0.62, { emissive: P.brass, emissiveIntensity: 0.05 }),
    copper: mappedFinish('copper', 0.36, 0.48),
    castIron: solidFinish('castIron', '#232528', 0.54, 0.46),
    // Cloth, paper, leather, ceramic, botanical
    woolTwill: mappedFinish('woolTwill', 0.88),
    linen: mappedFinish('linen', 0.86, 0),
    paper: mat(P.parchment, 0.8, 0),
    ruledPaper: mapped(tex.ruledPaper, 0.82, 0),
    leather: mappedFinish('leather', 0.6, 0.03),
    bookOxblood: mat('#6B3A2E', 0.84),
    bookSlate: mat(blend(P.coal, P.blueShade, 0.42), 0.84),
    bookOlive: mat('#4D4A36', 0.84),
    pages: mat('#CFC3AA', 0.84, 0),
    porcelain: solidFinish('porcelain', '#D9D4CA', 0.3, 0.03),
    velvet: solidFinish('velvet', '#3A2326', 0.92, 0),
    foliage: mapped(tex.foliage, 0.94, 0),
    clay: mat('#8A6A52', 0.9, 0),
    wax: mat('#CDBE9E', 0.5, 0),
    // Emitters remain restrained; the display highlight shoulder caps output <= 243 sRGB.
    ember: mat(P.ember, 0.4, 0, { emissive: P.ember, emissiveIntensity: 0.85 }),
    amber: mat(P.ember, 0.36, 0.12, { emissive: P.ember, emissiveIntensity: 0.42 }),
    lampGlass: mat('#5C7A5E', 0.34, 0.05, { emissive: '#6E8B63', emissiveIntensity: 0.3 }),
    gasGlow: mat('#E8D2A0', 0.4, 0, { emissive: '#DDB877', emissiveIntensity: 0.7 }),
    // Optically quiet glazing (depthWrite disabled so interior geometry stays visible).
    nightGlass: mat('#D8E3EC', 0.96, 0.0, { transparent: true, opacity: 0.045, depthWrite: false }),
    nightGlassFrost: mat('#FFFFFF', 0.96, 0.0, {
      transparent: true,
      opacity: 0.6,
      depthWrite: false,
      map: tex.nightGlass,
    }),
    fresnelGlass: mat('#BFD3E2', 0.3, 0.1, { transparent: true, opacity: 0.12, depthWrite: false }),
    clearGlass: mat('#D6D2CA', 0.2, 0.16, { transparent: true, opacity: 0.3, depthWrite: false }),
    mirror: mat(blend(P.recess, P.blue, 0.14), 0.24, 0.54),
    ink2: mat('#1A1716', 0.24, 0.08),
    coffee: mat('#1A0F09', 0.2, 0.06),
  };
  for (const [name, material] of Object.entries(m)) material.name = name;

  const timber = (name, roughness, metalness = 0.02) => {
    tex[name] = STOCK_TEXTURES[name](P);
    return mappedFinish(name, roughness, metalness, { name });
  };
  // Refracting solid glass. `transparent` keeps it out of the shadow pass; opacity stays 1 because
  // transmission carries the see-through. Tag meshes `nxNoOcclude` where sight must pass.
  const pane = (name, color, ior, transmission) =>
    new T.MeshPhysicalMaterial({
      name, color, roughness: 0.03, metalness: 0, ior, transmission, thickness: 0.004, transparent: true,
    });
  // Extended stock is built on first use, so a scene that never asks for it pays nothing.
  const stock = {
    mahogany: () => timber('mahogany', 0.42, 0.03),
    ebony: () => timber('ebony', 0.3, 0.03),
    pine: () => timber('pine', 0.62),
    bamboo: () => timber('bamboo', 0.46),
    marble: () => timber('marble', 0.3),
    silver: () => solidFinish('silver', '#CBC8C1', 0.24, 0.8, { name: 'silver' }),
    rubber: () => mat(blend(P.recess, '#1F1E1D', 0.6), 0.88, 0, { name: 'rubber' }),
    plastic: () => mat(blend(P.ash, P.coal, 0.3), 0.5, 0, { name: 'plastic' }),
    plasticGloss: () => mat(blend(P.recess, P.coal, 0.35), 0.28, 0, { name: 'plasticGloss' }),
    opticalGlass: () => pane('opticalGlass', '#F3F6F4', 1.52, 0.92),
    crystalGlass: () => pane('crystalGlass', '#FAFAF8', 1.62, 0.89),
  };
  for (const [name, build] of Object.entries(stock)) lazySlot(m, name, build, true);

  // Keep the original stock enumeration cheap, including for scenes that clone it.
  // Reading a crafted texture directly must work before the material is requested.
  for (const name of Object.keys(CRAFTED_SURFACES)) {
    let maps;
    const getMaps = () => maps ??= craftedMaps(name, P);
    lazySlot(tex, name, () => getMaps().map);
    lazySlot(tex, name + 'Normal', () => getMaps().normalMap);
    lazySlot(tex, name + 'ORM', () => getMaps().ormMap);
    lazySlot(m, name, () => {
      const map = tex[name], normalMap = tex[name + 'Normal'], ormMap = tex[name + 'ORM'];
      if (pbr) return createPBRMaterial(name, {
        map, normalMap, ormMap, aoMapIntensity: 0.28,
        ...(name === 'zellige' ? { clearcoatMap: ormMap } : {}),
      });
      return mapped(map, 1, 1, {
        name, normalMap, roughnessMap: ormMap, metalnessMap: ormMap, aoMap: ormMap, aoMapIntensity: 0.28,
        ...(name === 'flutedGlass' ? { transparent: true, opacity: 0.33, depthWrite: false } : {}),
      });
    });
  }

  const V = (...x) => new T.Vector3(...x);
  function place(p, o, x = 0, y = 0, z = 0) {
    if (p) p.add(o);
    o.position.set(x, y, z);
    return o;
  }
  function group(p, x = 0, y = 0, z = 0) {
    return place(p, new T.Group(), x, y, z);
  }
  function anchor(p, name, x = 0, y = 0, z = 0) {
    const o = group(p, x, y, z);
    o.name = name;
    return o;
  }
  function dynamic(p, name, x = 0, y = 0, z = 0) {
    const o = anchor(p, name, x, y, z);
    o.userData.nxDynamic = true;
    return o;
  }
  function mesh(p, geo, material, x = 0, y = 0, z = 0) {
    return place(p, new T.Mesh(geo, material), x, y, z);
  }
  function solid(o) {
    o.userData.nxSolid = true;
    return o;
  }

  function boxGeometry(w, h, d) {
    const geo = new T.BoxGeometry(w, h, d);
    const uv = geo.attributes.uv;
    const faces = [
      [d, h],
      [d, h],
      [w, d],
      [w, d],
      [w, h],
      [w, h],
    ];
    for (let f = 0; f < 6; f++) {
      const [a, b] = faces[f];
      for (let k = 0; k < 4; k++) {
        const i = f * 4 + k;
        const u = uv.getX(i) * a;
        const v = uv.getY(i) * b;
        if (a >= b) uv.setXY(i, u, v);
        else uv.setXY(i, v, u);
      }
    }
    return geo;
  }

  function box(p, material, x, y, z, w, h = w, d = w) {
    return solid(mesh(p, boxGeometry(w, h, d), material, x, y, z));
  }

  function boxOn(p, material, x, yBot, z, w, h, d) {
    return box(p, material, x, yBot + h / 2, z, w, h, d);
  }

  // Beveled closed solid box with world-scale box-projected UVs (zero stretched wood/stone).
  function roundedBox(p, material, x, y, z, w, h = w, d = w, { radius = 0.006, segments = 3, uvScale = 1.0 } = {}) {
    const maxR = Math.min(w, h, d) * 0.45;
    const r = Math.min(radius, maxR);
    const geo =
      T.RoundedBoxGeometry && r > 1e-5
        ? new T.RoundedBoxGeometry(w, h, d, segments, r)
        : boxGeometry(w, h, d);
    applyBoxProjectedUVs(geo, uvScale);
    ensureOutward(geo);
    return solid(mesh(p, geo, material, x, y, z));
  }

  function cyl(p, material, x, y, z, r, l, segs = 20, rTop = r) {
    const geo = new T.CylinderGeometry(rTop, r, l, segs);
    const uv = geo.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getY(i) * l, uv.getX(i) * tau * r);
    return solid(mesh(p, geo, material, x, y, z));
  }

  function cylOn(p, material, x, yBot, z, r, l, segs = 20, rTop = r) {
    return cyl(p, material, x, yBot + l / 2, z, r, l, segs, rTop);
  }

  function egg(p, material, x, y, z, a, b = a, c = a, detail = 14) {
    const geo = new T.SphereGeometry(1, detail, Math.max(6, Math.round(detail * 0.7)));
    geo.scale(a, b, c);
    return solid(mesh(p, geo, material, x, y, z));
  }

  function span(o, a, b) {
    o.position.lerpVectors(a, b, 0.5);
    o.scale.y = Math.max(1e-5, a.distanceTo(b));
    o.quaternion.setFromUnitVectors(V(0, 1, 0), b.clone().sub(a).normalize());
    return o;
  }

  function rod(p, material, a, b, r = 0.012, segs = 10) {
    const va = V(...a);
    const vb = V(...b);
    const o = cyl(p, material, 0, 0, 0, r, va.distanceTo(vb), segs);
    o.position.lerpVectors(va, vb, 0.5);
    o.quaternion.setFromUnitVectors(V(0, 1, 0), vb.sub(va).normalize());
    return o;
  }

  // Watertight tube along a Catmull-Rom curve with flat fan caps.
  function pipe(p, material, points, r = 0.01, radialSegs = 8, closed = false, tubularSegs = 0) {
    const curve = new T.CatmullRomCurve3(
      points.map((a) => V(...a)),
      closed,
    );
    const segs = tubularSegs || Math.max(8, points.length * 5);
    const geo = new T.TubeGeometry(curve, segs, r, radialSegs, closed);
    if (!closed) {
      const pos = Array.from(geo.attributes.position.array);
      const nrm = Array.from(geo.attributes.normal.array);
      const uv = Array.from(geo.attributes.uv.array);
      const idx = Array.from(geo.index.array);
      const stride = radialSegs + 1;
      for (const [ringIdx, pt] of [
        [0, curve.getPointAt(0)],
        [segs, curve.getPointAt(1)],
      ]) {
        const centre = pos.length / 3;
        const tan = curve.getTangentAt(ringIdx === 0 ? 0 : 1).multiplyScalar(ringIdx === 0 ? -1 : 1);
        pos.push(pt.x, pt.y, pt.z);
        nrm.push(tan.x, tan.y, tan.z);
        uv.push(0.5, 0.5);
        for (let j = 0; j < radialSegs; j++) {
          const a = ringIdx * stride + j;
          const b = ringIdx * stride + j + 1;
          if (ringIdx === 0) idx.push(centre, a, b);
          else idx.push(centre, b, a);
        }
      }
      geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
      geo.setAttribute('normal', new T.Float32BufferAttribute(nrm, 3));
      geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
      geo.setIndex(idx);
    }
    ensureOutward(geo);
    return solid(mesh(p, geo, material));
  }

  // Closed lathe: profile either closes on the revolution axis or returns to its first point.
  function lathe(p, material, profile, x = 0, y = 0, z = 0, segs = 28) {
    const pts = profile.map(([r, py]) => new T.Vector2(Math.max(0, r), py));
    const first = pts[0];
    const last = pts[pts.length - 1];
    const onAxis = first.x < 1e-6 && last.x < 1e-6;
    const loop = first.distanceTo(last) < 1e-6;
    if (!onAxis && !loop) {
      throw new RangeError('lathe profile must close on the axis or on itself');
    }
    const geo = new T.LatheGeometry(pts, segs);
    ensureOutward(geo);
    return solid(mesh(p, geo, material, x, y, z));
  }

  function turnHollow(p, material, outer, inner, x = 0, y = 0, z = 0, segs = 28) {
    return lathe(p, material, [...outer, ...inner], x, y, z, segs);
  }

  function ring(p, material, x, y, z, r, t = 0.006, segs = 24, tubeSegs = 8) {
    const o = solid(mesh(p, new T.TorusGeometry(r, t, tubeSegs, segs), material, x, y, z));
    o.rotation.x = pi / 2;
    return o;
  }

  function carve(p, material, shape, depth, bevel = 0.003, x = 0, y = 0, z = 0) {
    const geo = new T.ExtrudeGeometry(
      shape,
      bevel > 0
        ? { depth, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 14 }
        : { depth, bevelEnabled: false, curveSegments: 14 },
    );
    applyBoxProjectedUVs(geo, 1.0);
    ensureOutward(geo);
    return solid(mesh(p, geo, material, x, y, z));
  }

  function extrudePlan(p, material, xzPoints, yBot, yTop, holes = []) {
    const toPath = (pts, Ctor) => {
      const s = new Ctor();
      s.moveTo(pts[0][0], -pts[0][1]);
      for (let i = 1; i < pts.length; i++) s.lineTo(pts[i][0], -pts[i][1]);
      s.closePath();
      return s;
    };
    const area = (pts) => {
      let a = 0;
      for (let i = 0; i < pts.length; i++) {
        const pt = pts[i];
        const q = pts[(i + 1) % pts.length];
        a += pt[0] * q[1] - q[0] * pt[1];
      }
      return a;
    };
    const shape = toPath(xzPoints, T.Shape);
    const outer = Math.sign(area(xzPoints));
    for (const hole of holes) {
      shape.holes.push(
        toPath(Math.sign(area(hole)) === outer ? hole.slice().reverse() : hole, T.Path),
      );
    }
    const geo = new T.ExtrudeGeometry(shape, {
      depth: yTop - yBot,
      bevelEnabled: false,
      curveSegments: 12,
    });
    geo.rotateX(-pi / 2);
    applyBoxProjectedUVs(geo, 1.0);
    ensureOutward(geo);
    return solid(mesh(p, geo, material, 0, yBot, 0));
  }

  function roundedSlab(p, material, x, yBot, z, width, height, depth, radius = 0.02) {
    const hw = width / 2;
    const hd = depth / 2;
    const r = Math.min(radius, hw * 0.9, hd * 0.9);
    const s = new T.Shape();
    s.moveTo(-hw + r, -hd);
    s.lineTo(hw - r, -hd);
    s.quadraticCurveTo(hw, -hd, hw, -hd + r);
    s.lineTo(hw, hd - r);
    s.quadraticCurveTo(hw, hd, hw - r, hd);
    s.lineTo(-hw + r, hd);
    s.quadraticCurveTo(-hw, hd, -hw, hd - r);
    s.lineTo(-hw, -hd + r);
    s.quadraticCurveTo(-hw, -hd, -hw + r, -hd);
    const geo = new T.ExtrudeGeometry(s, { depth: height, bevelEnabled: false, curveSegments: 8 });
    geo.rotateX(-pi / 2);
    const pos = geo.attributes.position;
    const uv = geo.attributes.uv;
    const long = width >= depth;
    for (let i = 0; i < pos.count; i++) {
      const a = long ? pos.getX(i) : pos.getZ(i);
      const b = long ? pos.getZ(i) : pos.getX(i);
      uv.setXY(i, a, b + pos.getY(i));
    }
    ensureOutward(geo);
    return solid(mesh(p, geo, material, x, yBot, z));
  }

  function wallPanel(
    p,
    material,
    { width, height, thickness, openings = [], x = 0, y = 0, z = 0, yaw = 0 },
  ) {
    const wall = group(p, x, y, z);
    wall.rotation.y = yaw;
    const piece = (pts) => {
      const shape = new T.Shape();
      shape.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) shape.lineTo(pts[i][0], pts[i][1]);
      shape.closePath();
      const geo = new T.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false });
      applyBoxProjectedUVs(geo, 1.0);
      ensureOutward(geo);
      return solid(mesh(wall, geo, material));
    };
    const rect = (x0, x1, y0, y1) => {
      if (x1 - x0 > 1e-6 && y1 - y0 > 1e-6) {
        piece([
          [x0, y0],
          [x1, y0],
          [x1, y1],
          [x0, y1],
        ]);
      }
    };
    const sorted = openings.slice().sort((a, b) => a.x - b.x);
    let cursor = -width / 2;
    for (const o of sorted) {
      const x0 = o.x - o.w / 2;
      const x1 = o.x + o.w / 2;
      const top = Math.min(height, o.y + o.h);
      if (x0 < cursor - 1e-6 || x1 > width / 2 + 1e-6) {
        throw new RangeError('wallPanel: openings overlap or exceed wall width');
      }
      rect(cursor, x0, 0, height);
      rect(x0, x1, 0, o.y);
      if (o.arch) {
        const r = o.w / 2;
        const spring = top - r;
        if (top > height - 1e-6) {
          throw new RangeError('wallPanel: an arched opening must stop below wall height');
        }
        const arc = [];
        for (let i = 1; i < 20; i++) {
          arc.push([o.x - r * Math.cos((i / 20) * pi), spring + r * Math.sin((i / 20) * pi)]);
        }
        piece([[x0, spring], ...arc, [x1, spring], [x1, height], [x0, height]]);
      } else {
        rect(x0, x1, top, height);
      }
      cursor = x1;
    }
    rect(cursor, width / 2, 0, height);
    return wall;
  }

  function curvedArcSolid(
    p,
    material,
    { cx = 0, cz = 0, rIn, rOut, yBot = 0, yTop, t0 = 0, t1 = pi / 2, segs = 48 },
  ) {
    const verts = [];
    const uvs = [];
    const idx = [];
    const pt = (r, t) => [cx - r * cos(t), cz + r * sin(t)];
    const quad = (a, b, c, d) => {
      const base = verts.length / 3;
      verts.push(...a, ...b, ...c, ...d);
      uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    };
    for (let i = 0; i < segs; i++) {
      const a0 = lerp(t0, t1, i / segs);
      const a1 = lerp(t0, t1, (i + 1) / segs);
      const [ox0, oz0] = pt(rOut, a0);
      const [ox1, oz1] = pt(rOut, a1);
      const [ix0, iz0] = pt(rIn, a0);
      const [ix1, iz1] = pt(rIn, a1);
      quad([ox0, yBot, oz0], [ox1, yBot, oz1], [ox1, yTop, oz1], [ox0, yTop, oz0]);
      quad([ix1, yBot, iz1], [ix0, yBot, iz0], [ix0, yTop, iz0], [ix1, yTop, iz1]);
      quad([ox0, yTop, oz0], [ox1, yTop, oz1], [ix1, yTop, iz1], [ix0, yTop, iz0]);
      quad([ix0, yBot, iz0], [ix1, yBot, iz1], [ox1, yBot, oz1], [ox0, yBot, oz0]);
    }
    const [oxS, ozS] = pt(rOut, t0);
    const [ixS, izS] = pt(rIn, t0);
    const [oxE, ozE] = pt(rOut, t1);
    const [ixE, izE] = pt(rIn, t1);
    quad([ixS, yBot, izS], [oxS, yBot, ozS], [oxS, yTop, ozS], [ixS, yTop, izS]);
    quad([oxE, yBot, ozE], [ixE, yBot, izE], [ixE, yTop, izE], [oxE, yTop, ozE]);
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.Float32BufferAttribute(verts, 3));
    geo.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
    geo.setIndex(idx);
    ensureOutward(geo);
    return solid(mesh(p, geo, material));
  }

  function curvedPanel(
    p,
    material,
    {
      rxTop = 0.16,
      rzTop = 0.12,
      rxBot = 0.17,
      rzBot = 0.13,
      yTop = 0,
      yBot = -0.2,
      thetaStart = -0.7,
      thetaEnd = 0.7,
      thickness = 0.005,
      segsU = 12,
      segsV = 6,
      x = 0,
      y = 0,
      z = 0,
    } = {},
  ) {
    const verts = [];
    const uvs = [];
    const idx = [];
    const cols = segsU + 1;
    function grid(offset) {
      const base = verts.length / 3;
      for (let iv = 0; iv <= segsV; iv++) {
        const v = iv / segsV;
        const rx = lerp(rxTop, rxBot, v) + offset;
        const rz = lerp(rzTop, rzBot, v) + offset;
        for (let iu = 0; iu <= segsU; iu++) {
          const th = lerp(thetaStart, thetaEnd, iu / segsU);
          verts.push(sin(th) * rx, lerp(yTop, yBot, v), cos(th) * rz);
          uvs.push(iu / segsU, v);
        }
      }
      return base;
    }
    const outer = grid(thickness / 2);
    const inner = grid(-thickness / 2);
    for (let iv = 0; iv < segsV; iv++) {
      for (let iu = 0; iu < segsU; iu++) {
        const a = iv * cols + iu;
        const b = (iv + 1) * cols + iu;
        const c = b + 1;
        const d = a + 1;
        idx.push(outer + a, outer + b, outer + c, outer + a, outer + c, outer + d);
        idx.push(inner + a, inner + c, inner + b, inner + a, inner + d, inner + c);
      }
    }
    for (let iu = 0; iu < segsU; iu++) {
      const t0 = iu;
      const t1 = iu + 1;
      const b0 = segsV * cols + iu;
      const b1 = b0 + 1;
      idx.push(outer + t0, outer + t1, inner + t1, outer + t0, inner + t1, inner + t0);
      idx.push(outer + b0, inner + b1, outer + b1, outer + b0, inner + b0, inner + b1);
    }
    for (let iv = 0; iv < segsV; iv++) {
      const l0 = iv * cols;
      const l1 = (iv + 1) * cols;
      const r0 = l0 + segsU;
      const r1 = l1 + segsU;
      idx.push(outer + l0, inner + l1, outer + l1, outer + l0, inner + l0, inner + l1);
      idx.push(outer + r0, outer + r1, inner + r1, outer + r0, inner + r1, inner + r0);
    }
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.Float32BufferAttribute(verts, 3));
    geo.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
    geo.setIndex(idx);
    ensureOutward(geo);
    return solid(mesh(p, geo, material, x, y, z));
  }

  function sheet(p, material, w, h, x = 0, y = 0, z = 0) {
    const o = mesh(p, new T.PlaneGeometry(w, h), material, x, y, z);
    o.userData.nxOpen = 'sheet';
    return o;
  }

  function applyShadowDefaults(root) {
    root.traverse((o) => {
      if (!o.isMesh || o.userData.nxShadowSet) return;
      const opaque = !o.material?.transparent;
      o.castShadow = opaque && !o.userData.nxNoShadow;
      o.receiveShadow = opaque;
    });
    return root;
  }

  return {
    T,
    theme,
    palette: P,
    tex,
    m,
    V,
    mat,
    mapped,
    swatch,
    materialInterner,
    blend,
    hexRGB,
    place,
    group,
    anchor,
    dynamic,
    mesh,
    solid,
    box,
    boxOn,
    roundedBox,
    cyl,
    cylOn,
    egg,
    span,
    rod,
    pipe,
    lathe,
    turn: lathe,
    turnHollow,
    ring,
    carve,
    extrudePlan,
    roundedSlab,
    wallPanel,
    curvedArcSolid,
    curvedPanel,
    sheet,
    signedVolume,
    flipWinding,
    ensureOutward,
    applyBoxProjectedUVs,
    applyAssemblyUVs,
    bakeStaticGroup,
    createBatchedStaticGroup,
    applyShadowDefaults,
  };
}
