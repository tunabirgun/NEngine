/**
 * NEngine Camera Line-of-Sight Helper (Pure CPU)
 *
 * Answers one question for every view-based audit: can the camera see this stage point?
 *
 * A mesh covers a point only when it is visible, matches the camera's layers, at least one material is
 * visible and at least `covers` (default 0.5) opaque, the hit face's material satisfies that opacity
 * rule and is not clipped by `clippingPlanes`, the mesh does not carry `userData.nxNoOcclude`, and it
 * stands between the point and `view.toCamera().distance`.
 * Rays travel from the point to the camera, so single-sided faces are tested as the camera draws them
 * (`FrontSide` as `BackSide`, `BackSide` as `FrontSide`, `DoubleSide` unchanged) and always restored.
 * For `InstancedMesh`, negative-determinant instances match WebGL culling (where `gl.frontFace` does
 * not flip per instance).
 */

import * as T from '../core/three.js';
import { isStageShown } from './audit_input.js';
import { assertClothesDraped } from '../characters/clothing.js';

const flipSide = (side) => (side === T.FrontSide ? T.BackSide : side === T.BackSide ? T.FrontSide : side);

/** Whether one material is drawn and opaque enough to hide what lies behind it. */
export function materialCovers(material, covers = 0.5) {
  if (!material || material.visible === false) return false;
  return material.transparent ? (material.opacity ?? 1) >= covers : true;
}

/** Whether a mesh can hide anything from the camera. */
export function meshCovers(mesh, covers = 0.5) {
  if (!mesh?.isMesh || mesh.userData?.nxNoOcclude) return false;
  const mat = mesh.material;
  if (!mat) return false;
  return Array.isArray(mat) ? mat.some((m) => materialCovers(m, covers)) : materialCovers(mat, covers);
}

/**
 * Recomputes boundingSphere and boundingBox whenever `position.version` has changed since the last
 * look, so meshes that deform their vertices in place (cloth, litter, bristles) never keep stale bounds.
 */
export function syncGeometryBounds(geometry) {
  const pos = geometry?.attributes?.position;
  if (!pos || !pos.count) return false;
  const ver = pos.version ?? 0;
  const prev = geometry.userData._nxBoundsVer;
  const changed = prev !== ver && (ver > 0 || prev !== undefined);
  if (!geometry.boundingSphere || changed) geometry.computeBoundingSphere();
  if (!geometry.boundingBox || changed) geometry.computeBoundingBox();
  geometry.userData._nxBoundsVer = ver;
  return true;
}

const _instMat = new T.Matrix4();

function syncInstanceState(mesh) {
  const count = mesh.count ?? 0;
  if (!(count > 0)) return null;
  const key = `${count}:${mesh.instanceMatrix?.version ?? 0}:${mesh.geometry?.attributes?.position?.version ?? 0}`;
  if (!mesh.boundingSphere || mesh.userData._nxInstBoundsKey !== key) {
    mesh.computeBoundingSphere();
    let hasPos = false;
    let hasNeg = false;
    let negMask = null;
    for (let i = 0; i < count; i++) {
      mesh.getMatrixAt(i, _instMat);
      if (_instMat.determinant() < 0) {
        if (!negMask) negMask = new Uint8Array(count);
        negMask[i] = 1;
        hasNeg = true;
      } else {
        hasPos = true;
      }
    }
    mesh.userData._nxInstBoundsKey = key;
    mesh.userData._nxInstDet = { hasPos, hasNeg, negMask };
  }
  return mesh.userData._nxInstDet;
}

/** Whether a world point is cut away by Three.js clipping planes (distance < 0 clips). */
function isPointClipped(point, planes, intersection = false) {
  if (!planes || !planes.length) return false;
  if (intersection) {
    for (let i = 0; i < planes.length; i++) if (planes[i].distanceToPoint(point) >= 0) return false;
    return true;
  }
  for (let i = 0; i < planes.length; i++) if (planes[i].distanceToPoint(point) < 0) return true;
  return false;
}

const within = (o, ancestor) => {
  for (let q = o; q; q = q.parent) if (q === ancestor) return true;
  return false;
};

function uniqueMaterials(material) {
  if (!Array.isArray(material)) return [material];
  const out = [];
  for (let i = 0; i < material.length; i++) {
    const m = material[i];
    if (m && !out.includes(m)) out.push(m);
  }
  return out;
}

/**
 * Builds a reusable camera sight tester for `root` and `view` (from `createView()` or anything with
 * `toCamera(point, out)`). Call `refresh()` after posing a frame, then `hidden(point, { but })` to get
 * the nearest covering mesh or `null`.
 */
export function createSight(
  root,
  view,
  { ignore = null, covers = 0.5, allowHiddenRoot = false, clippingPlanes = null, name = 'createSight' } = {},
) {
  if (!root || typeof root.traverseVisible !== 'function') throw new RangeError('createSight: root is required');
  if (!view || typeof view.toCamera !== 'function') throw new RangeError('createSight: view with toCamera() is required');
  if (!(covers >= 0 && covers <= 1)) throw new RangeError('createSight: covers must lie in [0, 1]');

  const ignoreFn = typeof ignore === 'function' ? ignore : null;
  const ignoreNames =
    ignoreFn || ignore == null
      ? null
      : new Set(Array.isArray(ignore) ? ignore : typeof ignore === 'string' ? [ignore] : ignore);
  const globalClips = Array.isArray(clippingPlanes) && clippingPlanes.length ? clippingPlanes : null;

  const occluders = [];
  const ray = new T.Raycaster();
  const origin = new T.Vector3();
  const hitPoint = new T.Vector3();
  const toCam = { direction: new T.Vector3(), distance: 0 };
  const hits = [];
  const savedSides = [];

  function visit(o) {
    if (!o.visible || o.userData?.nxNoOcclude) return;
    if (o.userData?.figure?.garments?.resting === true || o.userData?.nxGarments?.resting === true) {
      assertClothesDraped(o, name);
    }
    if (ignoreNames && o.name && ignoreNames.has(o.name)) return;
    if (ignoreFn && ignoreFn(o)) return;
    if (o.isMesh && meshCovers(o, covers) && syncGeometryBounds(o.geometry)) {
      let instInfo = null;
      if (o.isInstancedMesh) {
        instInfo = syncInstanceState(o);
        if (!instInfo) {
          const kids = o.children;
          for (let i = 0; i < kids.length; i++) visit(kids[i]);
          return;
        }
      }
      const box =
        o.isInstancedMesh || o.isBatchedMesh || !o.geometry.boundingBox
          ? null
          : new T.Box3().copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld).expandByScalar(1e-5);
      occluders.push({ mesh: o, mats: uniqueMaterials(o.material), box, instInfo });
    }
    const kids = o.children;
    for (let i = 0; i < kids.length; i++) visit(kids[i]);
  }

  function refresh() {
    occluders.length = 0;
    if (allowHiddenRoot) {
      const kids = root.children;
      for (let i = 0; i < kids.length; i++) visit(kids[i]);
    } else if (isStageShown(root)) {
      visit(root);
    }
    return occluders.length;
  }

  function hidden(point, { but = null, near = 1e-4 } = {}) {
    if (point.isVector3) origin.copy(point);
    else origin.set(point[0], point[1], point[2]);
    view.toCamera(origin, toCam);
    let bestDist = toCam.distance;
    if (!(bestDist > near)) return null;

    ray.set(origin, toCam.direction);
    ray.near = near;
    ray.far = bestDist;
    if (view.camera?.layers) ray.layers.mask = view.camera.layers.mask;

    const butFn = typeof but === 'function' ? but : null;
    const butList = !butFn && Array.isArray(but) ? but : null;
    const butObj = !butFn && !butList ? but : null;

    let bestMesh = null;
    const scanHits = (mesh, instFilter) => {
      for (let h = 0; h < hits.length; h++) {
        const hit = hits[h];
        if (hit.distance >= bestDist) break;
        if (instFilter && !instFilter(hit.instanceId)) continue;
        const faceMat = Array.isArray(mesh.material)
          ? mesh.material[hit.face?.materialIndex ?? 0]
          : mesh.material;
        if (!materialCovers(faceMat, covers)) continue;
        if (faceMat.clippingPlanes?.length && isPointClipped(hit.point, faceMat.clippingPlanes, Boolean(faceMat.clipIntersection))) continue;
        if (globalClips && isPointClipped(hit.point, globalClips, false)) continue;
        if (butFn && butFn(mesh, hit.distance)) continue;
        bestDist = hit.distance;
        ray.far = bestDist;
        bestMesh = mesh;
        break;
      }
    };

    for (let i = 0; i < occluders.length; i++) {
      const entry = occluders[i];
      const mesh = entry.mesh;
      if (butObj && within(mesh, butObj)) continue;
      if (butList && butList.some((b) => within(mesh, b))) continue;
      if (entry.box) {
        if (!ray.ray.intersectBox(entry.box, hitPoint)) continue;
        if (hitPoint.distanceToSquared(origin) > bestDist * bestDist) continue;
      }

      const mats = entry.mats;
      let anySingleSided = false;
      for (let k = 0; k < mats.length; k++) {
        savedSides[k] = mats[k].side;
        if (savedSides[k] !== T.DoubleSide) anySingleSided = true;
      }
      const inst = entry.instInfo;
      try {
        if (inst?.hasNeg && anySingleSided) {
          if (inst.hasPos) {
            for (let k = 0; k < mats.length; k++) mats[k].side = flipSide(savedSides[k]);
            hits.length = 0;
            ray.intersectObject(mesh, false, hits);
            scanHits(mesh, (id) => !inst.negMask[id]);
          }
          // Negative-determinant instances do not flip gl.frontFace in WebGLRenderer, so test unflipped sides.
          for (let k = 0; k < mats.length; k++) mats[k].side = savedSides[k];
          hits.length = 0;
          ray.intersectObject(mesh, false, hits);
          scanHits(mesh, (id) => Boolean(inst.negMask[id]));
        } else {
          for (let k = 0; k < mats.length; k++) mats[k].side = flipSide(savedSides[k]);
          hits.length = 0;
          ray.intersectObject(mesh, false, hits);
          scanHits(mesh, null);
        }
      } finally {
        for (let k = 0; k < mats.length; k++) mats[k].side = savedSides[k];
      }
    }
    return bestMesh;
  }

  return { refresh, hidden };
}
