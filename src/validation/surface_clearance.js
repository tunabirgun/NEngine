import { Box3, Vector3 } from '../core/three.js';
import { SpatialHash2D } from './geometry.js';
import { withChecked } from './proof.js';

// Keep vertex correspondence even when positions, morph weights or bones change in place.
function surface(mesh) {
  if (!mesh?.isMesh || mesh.isInstancedMesh || mesh.isBatchedMesh)
    throw new TypeError('Surface clearance needs individual triangle meshes');
  const geometry = mesh.geometry;
  const count = geometry.attributes.position?.count;
  const { start } = geometry.drawRange;
  const size = () => Math.min(geometry.drawRange.count, (geometry.index?.count ?? count) - start);
  const n = size();
  if (!count || !Number.isInteger(start) || start < 0 || !(n > 0) || n % 3)
    throw new RangeError('Surface clearance needs a nonempty triangle range');
  const index = i => geometry.index ? geometry.index.getX(start + i) : start + i;
  const ids = Array.from({ length: n }, (_, i) => index(i));
  if (ids.some(i => !Number.isInteger(i) || i < 0 || i >= count))
    throw new RangeError('Invalid surface vertex index');
  const vertices = new Map();
  for (const i of ids) if (!vertices.has(i)) vertices.set(i, [new Vector3(), new Vector3()]);
  const faces = [];
  for (let i = 0; i < n; i += 3) {
    const corners = ids.slice(i, i + 3).map(j => vertices.get(j));
    faces.push({ poses: [0, 1].map(k => corners.map(v => v[k])), box: new Box3() });
  }
  const box = new Box3();
  function sample(k, first) {
    if (mesh.geometry !== geometry || geometry.attributes.position?.count !== count ||
        geometry.drawRange.start !== start || size() !== n || ids.some((id, i) => index(i) !== id))
      throw new RangeError('Surface topology changed during the walk');
    mesh.updateWorldMatrix(true, false);
    if (mesh.isSkinnedMesh) {
      mesh.updateMatrixWorld(true);
      for (const bone of mesh.skeleton.bones) bone.updateWorldMatrix(true, false);
    }
    for (const [i, buffers] of vertices) {
      const v = mesh.getVertexPosition(i, buffers[k]).applyMatrix4(mesh.matrixWorld);
      if (!Number.isFinite(v.lengthSq())) throw new RangeError('Surface positions must be finite');
    }
    box.makeEmpty();
    for (const face of faces) {
      face.box.setFromPoints(face.poses[k]);
      if (!first) for (const p of face.poses[1 - k]) face.box.expandByPoint(p);
      box.union(face.box);
    }
  }
  return { faces, box, sample };
}

const vectors = () => [new Vector3(), new Vector3(), new Vector3()];

function gap(axis, a, b) {
  return Math.min(axis.dot(a[0]), axis.dot(a[1]), axis.dot(a[2])) -
    Math.max(axis.dot(b[0]), axis.dot(b[1]), axis.dot(b[2]));
}

// Time subdivision follows the inclusion principle of Wang et al. (2021),
// https://continuous-collision-detection.github.io/tight_inclusion/
// Here the bounds are on projected triangle separation. Each projected vertex
// difference is affine, so a common separating direction at both ends proves
// clearance for every vertex pair, and hence their convex combinations, throughout.
function intervalTest(maxSteps) {
  const a = vectors(), b = vectors(), ea = vectors(), eb = vectors();
  const axis = new Vector3(), delta = new Vector3();
  const levels = [];
  return function test(a0, b0, a1, b1, limit) {
    let steps = 0;
    function visit(leftA, leftB, rightA, rightB, lo, hi, depth) {
      const mid = (lo + hi) / 2;
      if (++steps > maxSteps || (hi > lo && (mid === lo || mid === hi))) return { lo, hi };
      const [ma, mb] = levels[depth] ??= [vectors(), vectors()];
      for (let i = 0; i < 3; i++) {
        ma[i].lerpVectors(leftA[i], rightA[i], 0.5);
        mb[i].lerpVectors(leftB[i], rightB[i], 0.5);
        // Work relative to a common origin when forming the candidate axes.
        a[i].subVectors(ma[i], ma[0]);
        b[i].subVectors(mb[i], ma[0]);
      }
      for (let i = 0; i < 3; i++) {
        ea[i].subVectors(a[(i + 1) % 3], a[i]);
        eb[i].subVectors(b[(i + 1) % 3], b[i]);
      }
      let distance = 0;
      function separates() {
        if (!axis.lengthSq()) return false;
        axis.normalize();
        let d = gap(axis, a, b);
        if (d < 0) d = gap(axis.negate(), a, b);
        distance = Math.max(distance, d);
        return d > limit && (lo === hi ||
          (gap(axis, leftA, leftB) > limit && gap(axis, rightA, rightB) > limit));
      }
      // Closest features are vertex-face, edge-edge or vertex-edge (including
      // endpoints). The last case also separates disjoint coplanar triangles.
      function vertexEdge(p, q, edge) {
        delta.subVectors(p, q);
        const t = Math.max(0, Math.min(1, delta.dot(edge) / (edge.lengthSq() || 1)));
        axis.copy(delta).addScaledVector(edge, -t);
        return separates();
      }
      for (const edges of [ea, eb]) {
        axis.crossVectors(edges[0], edges[1]);
        if (separates()) return null;
      }
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
        axis.crossVectors(ea[i], eb[j]);
        if (separates() || vertexEdge(a[i], b[j], eb[j]) || vertexEdge(b[j], a[i], ea[i])) return null;
      }
      if (distance <= limit) return { t: mid, distance };
      return visit(leftA, leftB, ma, mb, lo, mid, depth + 1) ??
        visit(ma, mb, rightA, rightB, mid, hi, depth + 1);
    }
    return visit(a0, b0, a1, b1, 0, a0 === a1 ? 0 : 1, 0);
  };
}

/**
 * Watch explicit { a, b, id?, clearance? } pairs in an already posed scene.
 * Call frame(f) once per sample in traversal order. Each step joins corresponding
 * world vertices linearly. Contact (including coplanar overlap) or a gap at or
 * below the requested clearance in metres fails. Enclosed volume is out of scope.
 * maxSteps bounds the subdivision work per triangle pair. A reported frame is
 * a witness to contact and does not necessarily mark the first time of impact.
 */
export function createSurfaceClearanceProbe(pairs, { clearance = 0, maxSteps = 1024 } = {}) {
  if (!Array.isArray(pairs)) throw new TypeError('Expected a list of surface pairs');
  if (!Number.isSafeInteger(maxSteps) || maxSteps < 1) throw new RangeError('Expected positive maxSteps');
  const surfaces = new Map();
  function read(mesh) {
    if (!surfaces.has(mesh)) surfaces.set(mesh, surface(mesh));
    return surfaces.get(mesh);
  }
  const checks = pairs.map(({ a, b, clearance: margin = clearance, id }, i) => {
    if (a === b) throw new TypeError('Surface pairs need distinct meshes');
    if (!Number.isFinite(margin) || margin < 0) throw new RangeError('Expected finite nonnegative clearance');
    return { a: read(a), b: read(b), margin, id: id ?? `pair-${i}`, hit: false };
  });
  const violations = [];
  const checked = { frames: 0, pairs: 0, triangles: 0 };
  const grid = new SpatialHash2D(), query = new Box3();
  const test = intervalTest(maxSteps);
  let previous;

  // Swept boxes and minimum separation follow IPC Toolkit's CCD broad phase.
  // https://ipctk.xyz/v1.4.0/tutorials/getting_started.html#continuous-collision-detection
  function check(pair, k, frame) {
    const { a, b, id, margin } = pair;
    const scale = Math.max(1, a.box.min.length(), a.box.max.length(), b.box.min.length(), b.box.max.length());
    // Allow for roundoff in interpolated coordinates and projected differences.
    const limit = margin + 64 * Number.EPSILON * scale;
    const sweep = previous !== undefined && !pair.hit;
    pair.hit = false;
    if (!query.copy(a.box).expandByScalar(limit).intersectsBox(b.box)) return;
    const span = Math.max(b.box.max.x - b.box.min.x, b.box.max.z - b.box.min.z);
    grid.clear(Math.max(0.001, span / Math.sqrt(b.faces.length), scale * Number.EPSILON * 64));
    for (let j = 0; j < b.faces.length; j++) {
      const { min, max } = b.faces[j].box;
      grid.insert(j, min.x, min.z, max.x, max.z);
    }
    const start = Math.min(previous ?? frame, frame), end = Math.max(previous ?? frame, frame);
    const s = previous < frame ? 1 - k : k;
    let finding;
    for (let i = 0; i < a.faces.length && !pair.hit; i++) {
      const face = a.faces[i], A = face.poses;
      query.copy(face.box).expandByScalar(limit).intersect(b.box);
      if (query.isEmpty()) continue;
      const { min, max } = query;
      grid.query(min.x, min.z, max.x, max.z, j => {
        // The hash order can depend on the preceding pose. Pick a stable
        // witness for a static overlap even when playing the walk backwards.
        if (pair.hit && j >= finding.triangles[1]) return;
        const other = b.faces[j], B = other.poses;
        if (!query.intersectsBox(other.box)) return;
        const hit = test(A[k], B[k], A[k], B[k], limit);
        if (hit) {
          finding = { code: 'SURFACE_OVERLAP', id, frame, triangles: [i, j], measured: hit.distance,
            required: margin, message: `${id} has insufficient surface clearance at frame ${frame}` };
          pair.hit = true;
          if (j === 0) return false;
          return;
        }
        if (!sweep || finding) return;
        const spanHit = test(A[s], B[s], A[1 - s], B[1 - s], limit);
        if (!spanHit) return;
        const at = t => start + t * (end - start);
        if (spanHit.t !== undefined) {
          finding = { code: 'SURFACE_PASS_THROUGH', id, frame: at(spanHit.t), triangles: [i, j],
            measured: spanHit.distance, required: margin, interval: [start, end],
            message: `${id} loses surface clearance between frames ${start} and ${end}` };
        } else {
          finding = { code: 'SURFACE_UNRESOLVED', id, frame: start, triangles: [i, j], required: margin,
            interval: [at(spanHit.lo), at(spanHit.hi)], message: `Could not establish clearance for ${id}` };
        }
      });
    }
    if (finding) violations.push(finding);
  }

  return {
    frame(f) {
      if (!Number.isFinite(f)) throw new RangeError('Expected a finite frame number');
      const k = checked.frames % 2;
      for (const item of surfaces.values()) {
        item.sample(k, previous === undefined);
        checked.triangles += item.faces.length;
      }
      for (const pair of checks) {
        check(pair, k, f);
        checked.pairs++;
        if (previous !== undefined) checked.intervals = (checked.intervals ?? 0) + 1;
      }
      checked.frames++;
      previous = f;
    },
    report() {
      const ordered = violations.slice().sort((a, b) => a.frame - b.frame);
      return withChecked({ violations: ordered }, checked, { name: 'createSurfaceClearanceProbe' });
    },
  };
}
