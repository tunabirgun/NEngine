/**
 * Measures a built object's mass, centre of mass and inertia from its own meshes and the
 * material registry, so the physical data can never drift away from the modelled geometry.
 *
 * `rules` come from a variant row's `body` field:
 *   - `mesh`     — by part name (`"Desk.3.pedestal"` matches `pedestal`), then
 *   - `material` — by atelier material name, `''` for unnamed materials, then
 *   - `fallback` — registry key for anything still unresolved.
 * A rule is `{ material, density, fill, mode, thickness }`. `solid` (default) integrates the
 * closed mesh, scaled by `fill` for hollow carcasses; `shell` lays `thickness` on its surface;
 * `skip` leaves out flames, liquids and purely graphic parts.
 */

import * as T from '../core/three.js';
import { convexHull2D } from '../validation/geometry.js';
import { composeBody, materialKeyOf, shellMeshPart, solidMeshPart } from './physical.js';

const NONE = Object.freeze({});
// Vertices this close to the lowest one carry the object, as in the prop base hull (m).
const SUPPORT_BAND = 0.006;

function partName(meshName, ownerName) {
  if (!meshName) return '';
  const tail = ownerName && meshName.startsWith(`${ownerName}.`) ? meshName.slice(ownerName.length + 1) : meshName;
  const dot = tail.indexOf('.');
  return dot < 0 ? tail : tail.slice(0, dot);
}

function meshTriangles(mesh, toOwner) {
  const pos = mesh.geometry.attributes.position;
  const index = mesh.geometry.index;
  const count = index ? index.count : pos.count;
  const out = new Float64Array(count * 3);
  const flip = toOwner.determinant() < 0;
  const p = new T.Vector3();
  for (let i = 0; i < count; i++) {
    // A mirrored transform turns the winding inside out; swap two corners to restore it.
    const k = flip ? i + (i % 3 === 1 ? 1 : i % 3 === 2 ? -1 : 0) : i;
    p.fromBufferAttribute(pos, index ? index.getX(k) : k).applyMatrix4(toOwner);
    out[i * 3] = p.x;
    out[i * 3 + 1] = p.y;
    out[i * 3 + 2] = p.z;
  }
  return out;
}

/** Visits every mesh owned by `root` itself, leaving out nested props, which carry their own mass. */
export function eachOwnMesh(root, visit) {
  const walk = (o) => {
    if (o !== root && o.userData.nx?.prop) return;
    if (o.isMesh && o.geometry?.attributes?.position) visit(o);
    for (const child of o.children) walk(child);
  };
  walk(root);
}

/**
 * Body of `root` in its own local frame, or of the subtree `under` it (a door leaf, a crank)
 * expressed in that same frame. Adds `bounds` over every collidable mesh, the `support` polygon `[[x, z]]` of
 * its lowest points, and `unresolved`, the materials that had no rule or registry key.
 */
export function measureBody(root, rules = NONE, { under = root, withNested = false } = {}) {
  root.updateWorldMatrix(true, true);
  const inverse = new T.Matrix4().copy(root.matrixWorld).invert();
  const local = new T.Matrix4();
  const byMesh = rules.mesh || NONE;
  const byMaterial = rules.material || NONE;
  const parts = [];
  const unresolved = [];
  const points = [];
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const add = (mesh) => {
    const materialName = mesh.material?.name || '';
    const rule = byMesh[partName(mesh.name, root.name)] || byMaterial[materialName] || NONE;
    const tris = meshTriangles(mesh, local.multiplyMatrices(inverse, mesh.matrixWorld));
    if (!mesh.userData.nxNoCollide) {
      points.push(tris);
      for (let i = 0; i < tris.length; i++) {
        const k = i % 3;
        if (tris[i] < min[k]) min[k] = tris[i];
        if (tris[i] > max[k]) max[k] = tris[i];
      }
    }
    if (rule.mode === 'skip' || (!rule.mode && mesh.userData.nxOpen)) return;
    let substance = rule.density ?? rule.material;
    if (substance === undefined) {
      substance = materialKeyOf(materialName) || rules.fallback;
      if (!materialKeyOf(materialName) && !unresolved.includes(materialName)) unresolved.push(materialName);
      if (!substance) return;
    }
    parts.push(rule.mode === 'shell' ? shellMeshPart(tris, substance, rule.thickness) : solidMeshPart(tris, substance, rule.fill ?? 1));
  };
  if (withNested) under.traverse((o) => { if (o.isMesh && o.geometry?.attributes?.position) add(o); });
  else eachOwnMesh(under, add);
  if (!parts.length) throw new RangeError(`measureBody: ${root.name || 'object'} has no mesh with a known material`);
  const floor = [];
  for (const tris of points) {
    for (let i = 0; i < tris.length; i += 3) if (tris[i + 1] <= min[1] + SUPPORT_BAND) floor.push([tris[i], tris[i + 2]]);
  }
  return {
    ...composeBody(parts),
    bounds: points.length ? { min, max } : null,
    support: floor.length ? convexHull2D(floor) : null,
    unresolved,
  };
}

/**
 * Fields to spread into `tagProp` or `tagFurniture`: `mass`, the full `body` and the variant row
 * it was measured against. Placement and edge margins keep reading the tag's own `com`; add
 * `com: 'measured'` in a new factory so they use the real centre of mass as well.
 */
export function bodySpec(root, variant) {
  const body = measureBody(root, variant.body);
  return { mass: body.mass, body, variant };
}
