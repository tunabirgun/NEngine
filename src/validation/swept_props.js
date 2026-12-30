/**
 * Continuous prop/solid and prop/prop tests. IPC Toolkit separates swept candidates from primitive
 * tests. Tight Inclusion motivates bounding a time interval before refining it.
 * For translation we can clip the interval analytically using moving separating
 * axes (Eberly, Dynamic Collision Detection using Oriented Bounding Boxes).
 * Rotation uses bounded subdivision and exact triangle witnesses.
 * https://github.com/ipc-sim/ipc-toolkit
 * https://github.com/Continuous-Collision-Detection/Tight-Inclusion
 * https://www.geometrictools.com/Documentation/DynamicCollisionDetection.pdf
 */

import { THREE } from '../core/three.js'
import { buildTriBVH, OBB_STRIDE, packOBB, satOBBScalar, triTriIntersect } from './geometry.js'

const motions = new WeakMap()
const trees = new WeakMap()

function treeFor(tris) {
  let tree = trees.get(tris)
  if (!tree) {
    tree = buildTriBVH({ attributes: { position: new THREE.BufferAttribute(tris, 3) } })
    trees.set(tris, tree)
  }
  return tree
}

function newMotion() {
  return {
    p0: new THREE.Vector3(), p1: new THREE.Vector3(), p: new THREE.Vector3(),
    s0: new THREE.Vector3(), s1: new THREE.Vector3(), s: new THREE.Vector3(),
    q0: new THREE.Quaternion(), q1: new THREE.Quaternion(), q: new THREE.Quaternion(),
    matrix: new THREE.Matrix4(), box: new Float64Array(OBB_STRIDE),
    tri: new Float64Array(9), bounds: new Float64Array(6), normal: new THREE.Vector3(),
    rates: new Float64Array(3), previous: { _tris: null, _triBuffer: null },
  }
}

// World-space origin travels linearly. Bound the extra speed of every
// point under shortest-arc rotation and linear scale change about that origin.
function prepareMotion(key, current, before, bounds) {
  let m = motions.get(key)
  if (!m) {
    m = newMotion()
    motions.set(key, m)
  }
  const e = current.elements, f = before.elements
  const tag = bounds.tag
  m.localMinX = tag ? tag.localMinX : bounds.localMin[0]
  m.localMinY = tag ? tag.localMinY : bounds.localMin[1]
  m.localMinZ = tag ? tag.localMinZ : bounds.localMin[2]
  m.localMaxX = tag ? tag.localMaxX : bounds.localMax[0]
  m.localMaxY = tag ? tag.localMaxY : bounds.localMax[1]
  m.localMaxZ = tag ? tag.localMaxZ : bounds.localMax[2]
  m.before = before
  m.current = current
  m.dx = e[12] - f[12]
  m.dy = e[13] - f[13]
  m.dz = e[14] - f[14]
  m.turn = 0
  for (let i = 0; i < 12; i++) {
    if (e[i] === f[i]) continue
    const x = Math.max(Math.abs(m.localMinX), Math.abs(m.localMaxX))
    const y = Math.max(Math.abs(m.localMinY), Math.abs(m.localMaxY))
    const z = Math.max(Math.abs(m.localMinZ), Math.abs(m.localMaxZ))
    before.decompose(m.p0, m.q0, m.s0)
    current.decompose(m.p1, m.q1, m.s1)
    const radius = Math.max(Math.hypot(x * m.s0.x, y * m.s0.y, z * m.s0.z),
      Math.hypot(x * m.s1.x, y * m.s1.y, z * m.s1.z))
    m.turn = radius * m.q0.angleTo(m.q1) +
      Math.hypot(x * (m.s0.x - m.s1.x), y * (m.s0.y - m.s1.y), z * (m.s0.z - m.s1.z))
    break
  }
  // Equal rows under pure rotation identify an invariant projection (e.g.
  // height through a yaw). Keep that bound tight on sliding surfaces.
  const rigid = m.turn && m.s0.equals(m.s1)
  for (let k = 0; k < 3; k++) {
    m.rates[k] = rigid && e[k] === f[k] && e[k + 4] === f[k + 4] && e[k + 8] === f[k + 8] ? 0 : m.turn
  }
  m.minX = bounds.minX - Math.max(0, m.dx) - m.rates[0]
  m.minY = bounds.minY - Math.max(0, m.dy) - m.rates[1]
  m.minZ = bounds.minZ - Math.max(0, m.dz) - m.rates[2]
  m.maxX = bounds.maxX - Math.min(0, m.dx) + m.rates[0]
  m.maxY = bounds.maxY - Math.min(0, m.dy) + m.rates[1]
  m.maxZ = bounds.maxZ - Math.min(0, m.dz) + m.rates[2]
  return m
}

export function prepareSolidSweep(solid, current, before) {
  // Each tagged solid owns a distinct, stable local box, even on a shared owner.
  return prepareMotion(solid.localMin, current, before, solid)
}

export function preparePropSweep(prop, before) {
  const m = prepareMotion(prop.obj, prop.obj.matrixWorld, before, prop)
  const previous = m.previous
  previous.obj = prop.obj
  previous.tag = prop.tag
  previous.e = before.elements
  previous._triBuffer = previous._tris ?? previous._triBuffer
  previous._tris = null
  previous._shellRanges = undefined
  return m
}

function pose(m, t) {
  if (m.turn) {
    m.matrix.compose(m.p.lerpVectors(m.p0, m.p1, t), m.q.slerpQuaternions(m.q0, m.q1, t),
      m.s.lerpVectors(m.s0, m.s1, t))
  } else {
    const e = m.matrix.copy(m.before).elements
    e[12] += t * m.dx
    e[13] += t * m.dy
    e[14] += t * m.dz
  }
}

function box(m, e) {
  return packOBB(m.localMinX, m.localMinY, m.localMinZ, m.localMaxX, m.localMaxY, m.localMaxZ, e, m.box)
}

// Project a local BVH node onto the three world axes at the interval midpoint.
function nodeBounds(m, offset) {
  const b = m.tree.nodesF32, e = m.matrix.elements
  for (let k = 0; k < 3; k++) {
    const x0 = e[k] * b[offset], x1 = e[k] * b[offset + 3]
    const y0 = e[k + 4] * b[offset + 1], y1 = e[k + 4] * b[offset + 4]
    const z0 = e[k + 8] * b[offset + 2], z1 = e[k + 8] * b[offset + 5]
    m.bounds[k] = e[k + 12] + Math.min(x0, x1) + Math.min(y0, y1) + Math.min(z0, z1)
    m.bounds[k + 3] = e[k + 12] + Math.max(x0, x1) + Math.max(y0, y1) + Math.max(z0, z1)
  }
}

function triangle(m, offset) {
  const src = m.tree.tris, e = m.matrix.elements, out = m.tri
  for (let k = 0; k < 9; k += 3) {
    const x = src[offset + k], y = src[offset + k + 1], z = src[offset + k + 2]
    out[k] = e[0] * x + e[4] * y + e[8] * z + e[12]
    out[k + 1] = e[1] * x + e[5] * y + e[9] * z + e[13]
    out[k + 2] = e[2] * x + e[6] * y + e[10] * z + e[14]
  }
}

// Scratch for one synchronous pair query. Recursive calls pass interval
// endpoints by value and refresh the poses before reading them again.
const velocity = new Float64Array(3)
const rates = new Float64Array(3)
let lo, hi, mid, pad, best, slack, turn, tolerance

function clip(low, high, speed) {
  if (low > high) return false
  if (Math.abs(speed) < 1e-15) return low <= 0 && high >= 0
  const t0 = mid + low / speed, t1 = mid + high / speed
  lo = Math.max(lo, Math.min(t0, t1))
  hi = Math.min(hi, Math.max(t0, t1))
  return lo < hi
}

function projectedRadius(b, x, y, z) {
  return Math.abs(x * b[3] + y * b[4] + z * b[5]) * b[12] +
    Math.abs(x * b[6] + y * b[7] + z * b[8]) * b[13] +
    Math.abs(x * b[9] + y * b[10] + z * b[11]) * b[14]
}

// Exact time window for translation on one separating axis. Bound motion
// from rotation and scale separately, tightening it at each subdivision.
function boxAxis(a, b, x, y, z) {
  const length = Math.hypot(x, y, z)
  if (length < 1e-9) return true
  x /= length; y /= length; z /= length
  const distance = x * (b[0] - a[0]) + y * (b[1] - a[1]) + z * (b[2] - a[2])
  const speed = x * velocity[0] + y * velocity[1] + z * velocity[2]
  const rate = Math.abs(x) * rates[0] + Math.abs(y) * rates[1] + Math.abs(z) * rates[2]
  const radius = projectedRadius(a, x, y, z) + projectedRadius(b, x, y, z) + pad * rate - slack
  return clip(distance - radius, distance + radius, speed)
}

function visitBoxes(a, b, start, end) {
  lo = start
  hi = end
  mid = 0.5 * (lo + hi)
  pad = 0.5 * (hi - lo)
  pose(a, mid)
  pose(b, mid)
  const A = box(a, a.matrix.elements), B = box(b, b.matrix.elements)
  for (let i = 3; i <= 9; i += 3) {
    if (!boxAxis(A, B, A[i], A[i + 1], A[i + 2]) ||
        !boxAxis(A, B, B[i], B[i + 1], B[i + 2])) return Infinity
  }
  for (let i = 3; i <= 9; i += 3) for (let j = 3; j <= 9; j += 3) {
    if (!boxAxis(A, B, A[i + 1] * B[j + 2] - A[i + 2] * B[j + 1],
      A[i + 2] * B[j] - A[i] * B[j + 2], A[i] * B[j + 1] - A[i + 1] * B[j])) return Infinity
  }
  if (!turn) return lo
  const left = lo, right = hi, t = 0.5 * (left + right)
  pose(a, t)
  pose(b, t)
  const hit = satOBBScalar(box(a, a.matrix.elements), 0, box(b, b.matrix.elements), 0) > slack
  if (right - left <= tolerance) return hit ? t : Infinity
  const first = visitBoxes(a, b, left, t)
  if (first !== Infinity) return first
  return hit ? t : visitBoxes(a, b, t, right)
}

function preparePair(a, b, limits, resolution) {
  velocity[0] = a.dx - b.dx
  velocity[1] = a.dy - b.dy
  velocity[2] = a.dz - b.dz
  for (let k = 0; k < 3; k++) rates[k] = a.rates[k] + b.rates[k]
  turn = a.turn + b.turn
  // Resolve rotational travel to a fraction of contact slack. Bound time
  // resolution between 1e-6 and 1e-4 of a frame even at extreme scales.
  tolerance = turn ? Math.max(1e-6, Math.min(1e-4, resolution / turn / 2 ** (limits.sweptBisectSteps | 0))) : 0
}

export function solidSweepTOI(a, b, limits) {
  preparePair(a, b, limits, limits.heldIntersectionSlack)
  slack = 1e-9
  // Interpolating the origin of a tipping load can move a corner slightly
  // below its support. Allow that sagitta only for sustained contact.
  if (turn && Math.abs(satOBBScalar(box(a, a.before.elements), 0, box(b, b.before.elements), 0)) <= 1e-6 &&
      Math.abs(satOBBScalar(box(a, a.current.elements), 0, box(b, b.current.elements), 0)) <= 1e-6) {
    slack = Math.min(limits.heldIntersectionSlack, 0.25 * Math.min(b.box[12], b.box[13], b.box[14]))
  }
  return visitBoxes(a, b, 0, 1)
}

function axis(a, b, x, y, z) {
  const len = Math.sqrt(x * x + y * y + z * z)
  if (len < 1e-18) return true
  x /= len; y /= len; z /= len
  const a0 = x * a[0] + y * a[1] + z * a[2]
  const a1 = x * a[3] + y * a[4] + z * a[5]
  const a2 = x * a[6] + y * a[7] + z * a[8]
  const b0 = x * b[0] + y * b[1] + z * b[2]
  const b1 = x * b[3] + y * b[4] + z * b[5]
  const b2 = x * b[6] + y * b[7] + z * b[8]
  const low = Math.min(b0, b1, b2) - Math.max(a0, a1, a2)
  const high = Math.max(b0, b1, b2) - Math.min(a0, a1, a2)
  const speed = x * velocity[0] + y * velocity[1] + z * velocity[2]
  // Edge-only sliding on a component inside a much larger bounding box.
  const fixed = Math.abs(x) * rates[0] + Math.abs(y) * rates[1] + Math.abs(z) * rates[2] < 1e-12
  if (fixed && Math.abs(speed) < 1e-12) {
    const margin = Math.min(slack, (high - low) * 0.125)
    return low < -margin && high > margin
  }
  return clip(low - pad, high + pad, speed)
}

function edgeAxis(a, b, u, i, v, j) {
  const k = (i + 3) % 9, l = (j + 3) % 9
  const x = u[k] - u[i], y = u[k + 1] - u[i + 1], z = u[k + 2] - u[i + 2]
  const r = v[l] - v[j], s = v[l + 1] - v[j + 1], t = v[l + 2] - v[j + 2]
  return axis(a, b, y * t - z * s, z * r - x * t, x * s - y * r)
}

function faceNormal(t, out) {
  const x = t[3] - t[0], y = t[4] - t[1], z = t[5] - t[2]
  const r = t[6] - t[0], s = t[7] - t[1], u = t[8] - t[2]
  return out.set(y * u - z * s, z * r - x * u, x * s - y * r).normalize()
}

// Equal cross sections can pass through with only coplanar face crossings
// and sliding edges. Require nonzero normal speed and positive in-plane area.
function crossingFaces(a, b, n) {
  const speed = n.x * velocity[0] + n.y * velocity[1] + n.z * velocity[2]
  if (Math.abs(speed) < 1e-12) return
  const t = mid + ((b[0] - a[0]) * n.x + (b[1] - a[1]) * n.y + (b[2] - a[2]) * n.z) / speed
  if (t <= 0 || t >= 1 || t < lo || t > hi) return
  pad = -slack
  for (let k = 0; k < 2; k++) {
    const p = k ? a : b
    for (let i = 0; i < 9; i += 3) {
      const j = (i + 3) % 9
      const x = p[j] - p[i], y = p[j + 1] - p[i + 1], z = p[j + 2] - p[i + 2]
      if (!axis(a, b, n.y * z - n.z * y, n.z * x - n.x * z, n.x * y - n.y * x) || t < lo || t > hi) return
    }
  }
  best = Math.min(best, t)
}

function visit(a, i, b, j, start, end) {
  if (start >= best) return
  lo = start
  hi = Math.min(end, best)
  mid = (lo + hi) * 0.5
  pad = turn * (hi - lo) * 0.5 + 1e-10
  pose(a, mid)
  pose(b, mid)
  if (i >= 0) {
    nodeBounds(a, i)
    nodeBounds(b, j)
    for (let k = 0; k < 3; k++) {
      const extra = rates[k] * (mid - start) + 1e-10
      if (!clip(b.bounds[k] - a.bounds[k + 3] - extra, b.bounds[k + 3] - a.bounds[k] + extra, velocity[k])) return
    }
    const left = lo, right = hi
    const ai = a.tree.nodesI32[i + 6], aj = a.tree.nodesI32[i + 7]
    const bi = b.tree.nodesI32[j + 6], bj = b.tree.nodesI32[j + 7]
    if (ai >= 0) {
      visit(a, ai * 8, b, j, left, right)
      visit(a, aj * 8, b, j, left, right)
    } else if (bi >= 0) {
      visit(a, i, b, bi * 8, left, right)
      visit(a, i, b, bj * 8, left, right)
    } else {
      for (let u = 0; u < aj; u++) for (let v = 0; v < bj; v++) {
        visit(a, ai - u, b, bi - v, left, right)
      }
    }
    return
  }

  // Leaf indices are bitwise complements of triangle indices. Intersect
  // time windows on both face normals and all nine edge cross products.
  triangle(a, ~i * 9)
  triangle(b, ~j * 9)
  const A = a.tri, B = b.tri
  const na = faceNormal(A, a.normal), nb = faceNormal(B, b.normal)
  if (!na.lengthSq() || !nb.lengthSq()) return
  if (!turn && Math.abs(na.dot(nb)) > 1 - 1e-14) {
    crossingFaces(A, B, na)
    return
  }
  if (!axis(A, B, na.x, na.y, na.z) || !axis(A, B, nb.x, nb.y, nb.z)) return
  for (let u = 0; u < 9; u += 3) for (let v = 0; v < 9; v += 3) {
    if (!edgeAxis(A, B, A, u, B, v)) return
  }
  const left = lo, right = hi, witness = (lo + hi) * 0.5
  pose(a, witness)
  pose(b, witness)
  triangle(a, ~i * 9)
  triangle(b, ~j * 9)
  const hit = triTriIntersect(A, 0, B, 0, 1e-9) &&
    satOBBScalar(box(a, a.matrix.elements), 0, box(b, b.matrix.elements), 0) > slack
  if (!turn) {
    // A triangle pair touching at t=0 must not discard later crossings
    // through the opposite side of the same object.
    if (hit && left > 0) best = Math.min(best, left)
    return
  }
  if (hit) best = Math.min(best, witness)
  if (right - left <= tolerance) return
  visit(a, i, b, j, left, witness)
  if (!hit) visit(a, i, b, j, witness, right)
}

export function propSweepTOI(p, q, limits, intersects, previouslyHeld) {
  const a = p.sweep, b = q.sweep
  const A = box(a, p.e), B = box(b, q.e)
  // Limit contact slack to a quarter of the thinnest box dimension.
  slack = Math.min(limits.propIntersectionDepth,
    0.5 * Math.min(A[12], A[13], A[14], B[12], B[13], B[14]))
  if (a.maxX <= b.minX + slack || b.maxX <= a.minX + slack ||
      a.maxY <= b.minY + slack || b.maxY <= a.minY + slack ||
      a.maxZ <= b.minZ + slack || b.maxZ <= a.minZ + slack) return Infinity
  // Only skip a pair already caught by the held endpoint test. A shallow
  // overlap at the far edge of a panel can follow a full crossing.
  if ((p.tag.held || q.tag.held) && satOBBScalar(A, 0, B, 0) > limits.heldIntersectionSlack &&
      intersects(p, q)) return Infinity
  if (previouslyHeld &&
      satOBBScalar(box(a, a.before.elements), 0, box(b, b.before.elements), 0) > limits.heldIntersectionSlack &&
      intersects(a.previous, b.previous)) return Infinity

  a.tree = treeFor(p.tag.tris)
  b.tree = treeFor(q.tag.tris)
  preparePair(a, b, limits, slack)
  best = Infinity
  visit(a, 0, b, 0, 0, 1)
  return best
}
