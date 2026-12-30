import assert from 'node:assert/strict'
import { THREE } from '../src/core/three.js'
import { tagProp } from '../src/validation/spatial_tags.js'
import { auditCollisions, createCollisionProbe, snapshotCollisionState } from '../src/validation/collision_gates.js'
import { proveAudit, withChecked } from '../src/validation/proof.js'

const code = 'SWEPT_TUNNELING_COLLISION'
const hits = report => report.violations.filter(v => v.code === code)

function box(parent, x, y, z) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(x, y, z))
  parent.add(mesh)
  return mesh
}

function sweep(root, move, options = {}) {
  const previous = snapshotCollisionState(root, [])
  move()
  return auditCollisions(root, { previous, figures: [], ...options })
}

function checkHit(report, expected, precision = 1e-6) {
  const found = hits(report)
  assert.equal(found.length, 1, JSON.stringify(report.violations))
  const [v] = found
  assert.deepEqual(v.ids, ['mover', 'target'])
  assert.ok(Math.abs(v.toi - expected) <= precision, `toi ${v.toi}, expected ${expected}`)
  assert.deepEqual(v.suggestedFix, { action: 'rerouteTrajectory', id: 'mover', avoid: 'target', toi: v.toi })
}

// Two thin, off-centre targets leave a channel through the middle of their
// combined OBB. A coarse box hit or sampling at the midpoint gets this wrong.
function channel({ scale, yaw, distance, dynamic }, z, options, configure) {
  const root = new THREE.Group()
  root.rotation.y = yaw
  root.scale.setScalar(scale)
  const b = new THREE.Group()
  root.add(b)
  for (const side of [-1, 1]) {
    const post = box(b, 0.001, 0.5, 0.125)
    post.position.set(-0.117, 0, side * 0.25)
  }
  tagProp(b, { id: 'target' })
  const a = box(root, 0.002, 0.125, 0.125)
  tagProp(a, { id: 'mover', held: !dynamic, dynamic })
  a.position.set(-distance, 0, z)
  configure?.(a, b)
  return sweep(root, () => { a.position.x = distance }, options)
}

const conditions = [
  { scale: 1, yaw: 0, distance: 1, dynamic: false },
  { scale: 0.59, yaw: 0.65, distance: 2, dynamic: true },
  { scale: 1.4, yaw: -0.37, distance: 28, dynamic: false },
]
for (const c of conditions) {
  const clean = () => {
    const report = channel(c, 0)
    return withChecked(report, { pairs: report.stats.sweptPropPairs })
  }
  const proof = proveAudit(clean, [
    { name: 'cross left post', code, run: () => channel(c, -0.25) },
    { name: 'cross right post', code, run: () => channel(c, 0.25) },
  ])
  assert.ok(proof.ok, JSON.stringify(proof))
  const report = channel(c, 0.25)
  checkHit(report, (c.distance - 0.117 - 0.0015) / (2 * c.distance))
  assert.deepEqual(hits(channel(c, 0.25)), hits(report))
  for (const z of [0.1249, 0.125, 0.12505]) assert.deepEqual(hits(channel(c, z)), [], `grazing at ${z}`)
}

// Both endpoints of the second path miss the first swept volume. Only
// simultaneous motion has a hit. A time-shifted crossing stays clear.
function orthogonal(delay, riding = false) {
  const root = new THREE.Group()
  const a = box(root, 0.1, 0.1, 0.1)
  const carrier = new THREE.Group()
  root.add(carrier)
  const b = box(carrier, 0.1, 0.1, 0.1)
  tagProp(a, { id: 'mover', dynamic: true })
  tagProp(b, { id: 'target', held: !riding })
  a.position.x = -1
  carrier.position.z = -1 - delay
  return sweep(root, () => { a.position.x = 1; carrier.position.z = 1 - delay })
}
checkHit(orthogonal(0), 0.45)
checkHit(orthogonal(0, true), 0.45)
assert.deepEqual(hits(orthogonal(0.35)), [])

function parallel(ax, bx, aEnd, bEnd, options) {
  const root = new THREE.Group()
  const a = box(root, 0.1, 0.1, 0.1)
  const b = box(root, 0.1, 0.1, 0.1)
  tagProp(a, { id: 'mover', held: true })
  tagProp(b, { id: 'target', dynamic: true })
  a.position.x = ax
  b.position.x = bx
  return sweep(root, () => { a.position.x = aEnd; b.position.x = bEnd }, options)
}
checkHit(parallel(-0.5, 0.5, 0.5, -0.5), 0.45)
assert.deepEqual(hits(parallel(-0.5, -0.25, 0.5, 0.75)), [])
assert.deepEqual(hits(parallel(-0.5, 0.5, 0.5, -0.5, { limits: { sweptMinDisplacement: 2 } })), [])
assert.deepEqual(hits(parallel(0.01, 0, 0.5, 0)), [])
assert.deepEqual(parallel(-0.5, 0, -0.01, 0).counts, { HELD_PROP_INTERSECTION: 1 })

// The rod reaches the target only along the arc, beyond both endpoint AABBs.
function rotate(y) {
  const root = new THREE.Group()
  const rod = box(root, 2, 0.125, 0.04)
  const b = new THREE.Group()
  root.add(b)
  for (const height of [0, 0.375]) box(b, 0.02, 0.125, 0.02).position.set(0.96, height, 0)
  tagProp(rod, { id: 'mover', held: true })
  tagProp(b, { id: 'target' })
  rod.position.y = y
  rod.rotation.y = -1
  return sweep(root, () => { rod.rotation.y = 1 })
}
const angle = Math.asin(0.02 / Math.hypot(0.95, 0.01)) + Math.atan2(0.01, 0.95)
checkHit(rotate(0), (1 - angle) / 2, 0.0003)
assert.deepEqual(hits(rotate(0.125)), []) // tangent to the lower component
assert.deepEqual(hits(rotate(0.18)), []) // clears both components inside the OBB

const base = conditions[0]
assert.deepEqual(hits(channel(base, 0.25, { contactExemptions: [['target', 'mover']] })), [])
assert.deepEqual(hits(channel(base, 0.25, {}, (_, b) => { b.userData.nx.prop.allowContactWith = ['mover'] })), [])
assert.deepEqual(hits(channel(base, 0.25, {}, (a) => { a.userData.nx.prop.stackParentId = 'target' })), [])
assert.deepEqual(hits(channel(base, 0.25, {}, (a, b) => { b.add(a) })), [])

// A reused snapshot across the halo boundary emits exactly one report.
{
  const root = new THREE.Group()
  const a = box(root, 0.1, 0.1, 0.1)
  const b = box(root, 0.1, 0.1, 0.1)
  tagProp(a, { id: 'mover', dynamic: true })
  tagProp(b, { id: 'target' })
  const probe = createCollisionProbe({ coreStart: 3, coreEnd: 6 })
  a.position.x = -1
  probe.sample(root, [], 2)
  a.position.x = 1
  probe.sample(root, [], 3)
  probe.sample(root, [], 4)
  probe.resetPrevious()
  a.position.x = -1
  probe.sample(root, [], 5)
  checkHit(probe.report(), 0.45)
  assert.equal(hits(probe.report())[0].frame, 3)
}

console.log('Swept prop pairs passed across three transforms, narrow crossings, grazing, relative motion, rotation, exemptions and halos.')
