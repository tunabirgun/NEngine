/**
 * Bit-identical indexed vertex normals on plain Float32Array buffers.
 *
 * Matches `THREE.BufferGeometry.prototype.computeVertexNormals()` on every
 * Float32 bit for indexed Float32Array positions without per-corner Vector3
 * allocations or attribute accessor calls. Each face cross product is added
 * straight into the Float32Array normal buffer so per-triangle float32
 * rounding matches Three.js; any other geometry layout delegates to Three.js.
 */

import * as T from './three.js';

/**
 * Recomputes smooth vertex normals in place on `geometry`, matching Three.js
 * `geometry.computeVertexNormals()` bit-for-bit.
 *
 * @param {import('three').BufferGeometry} geometry
 * @returns {import('three').BufferGeometry}
 */
export function updateVertexNormals(geometry) {
  const posAttr = geometry?.getAttribute?.('position');
  if (!posAttr) return geometry;

  const index = geometry.index;
  if (
    !index ||
    index.isInterleavedBufferAttribute ||
    index.itemSize !== 1 ||
    index.normalized ||
    index.count % 3 !== 0 ||
    posAttr.isInterleavedBufferAttribute ||
    posAttr.itemSize !== 3 ||
    posAttr.normalized ||
    !(posAttr.array instanceof Float32Array)
  ) {
    geometry.computeVertexNormals();
    return geometry;
  }

  let normalAttr = geometry.getAttribute('normal');
  if (normalAttr === undefined || normalAttr.count !== posAttr.count) {
    normalAttr = new T.BufferAttribute(new Float32Array(posAttr.count * 3), 3);
    geometry.setAttribute('normal', normalAttr);
  } else if (
    normalAttr.isInterleavedBufferAttribute ||
    normalAttr.itemSize !== 3 ||
    normalAttr.normalized ||
    !(normalAttr.array instanceof Float32Array)
  ) {
    geometry.computeVertexNormals();
    return geometry;
  }

  const p = posAttr.array;
  const n = normalAttr.array;
  const idx = index.array;
  const vertLen = posAttr.count * 3;
  const idxLen = index.count;

  n.fill(0, 0, vertLen);

  for (let k = 0; k < idxLen; k += 3) {
    const iA = idx[k] * 3;
    const iB = idx[k + 1] * 3;
    const iC = idx[k + 2] * 3;

    const bx = p[iB];
    const by = p[iB + 1];
    const bz = p[iB + 2];

    const cbx = p[iC] - bx;
    const cby = p[iC + 1] - by;
    const cbz = p[iC + 2] - bz;

    const abx = p[iA] - bx;
    const aby = p[iA + 1] - by;
    const abz = p[iA + 2] - bz;

    const nx = cby * abz - cbz * aby;
    const ny = cbz * abx - cbx * abz;
    const nz = cbx * aby - cby * abx;

    // Each addition writes straight to the Float32Array, matching the
    // float32 rounding of Three.js `normalAttribute.setXYZ` per face.
    n[iA] += nx;
    n[iA + 1] += ny;
    n[iA + 2] += nz;

    n[iB] += nx;
    n[iB + 1] += ny;
    n[iB + 2] += nz;

    n[iC] += nx;
    n[iC + 1] += ny;
    n[iC + 2] += nz;
  }

  for (let i = 0; i < vertLen; i += 3) {
    const x = n[i];
    const y = n[i + 1];
    const z = n[i + 2];
    const inv = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
    n[i] = x * inv;
    n[i + 1] = y * inv;
    n[i + 2] = z * inv;
  }

  normalAttr.needsUpdate = true;
  return geometry;
}
