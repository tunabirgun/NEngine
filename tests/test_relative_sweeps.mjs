import assert from 'node:assert/strict'
import { THREE } from '../src/core/three.js'
import { tagFurniture, tagProp } from '../src/validation/spatial_tags.js'
import { auditCollisions, snapshotCollisionState } from '../src/validation/collision_gates.js'

const code = 'SWEPT_TUNNELING_COLLISION'
const hits = report => report.violations.filter(v => v.code === code)

function crossing(report, expected) {
  const found = hits(report)
  assert.equal(found.length, 1, JSON.stringify(report.violations))
  assert.deepEqual(found[0].ids, ['load', 'panel'])
  assert.ok(found[0].toi > 0 && found[0].toi < 1)
  if (expected != null) assert.ok(Math.abs(found[0].toi - expected) < 0.001, String(found[0].toi))
}

function scene({ furniture = true, held = true, dynamic = false, yaw = 0 } = {}) {
  const root = new THREE.Group()
  const load = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1))
  const panel = new THREE.Mesh(new THREE.BoxGeometry(0.01, 0.6, 0.6))
  root.rotation.y = yaw
  root.add(load, panel)
  tagProp(load, { id: 'load', held, dynamic })
  if (furniture) {
    tagFurniture(panel, {
      id: 'panel', solids: [{ name: 'glass', min: [-0.005, -0.3, -0.3], max: [0.005, 0.3, 0.3] }],
    })
  } else tagProp(panel, { id: 'panel' })
  return { root, load, panel }
}

// The resting endpoint must survive snapshot reuse and a change of owner.
for (const held of [false, true]) {
  const { root, load } = scene({ held })
  const previous = snapshotCollisionState(root, [])
  load.position.x = -1
  snapshotCollisionState(root, [], previous)
  load.userData.nx.prop.held = !held
  load.position.x = 1
  crossing(auditCollisions(root, { previous }), 0.4725)
}

// Prop overlap can fall between the continuous and held endpoint tolerances.
for (const depth of [0.0005, 0.001]) {
  for (const reverse of [false, true]) {
    const { root, load } = scene({ furniture: false })
    load.position.x = reverse ? 0.055 - depth : -1
    const previous = snapshotCollisionState(root, [])
    load.position.x = reverse ? -1 : 0.055 - depth
    const report = auditCollisions(root, { previous })
    crossing(report)
    assert.equal(report.violations.length, 1)
  }
}
{
  const { root, load } = scene({ furniture: false })
  load.position.x = -1
  const previous = snapshotCollisionState(root, [])
  load.position.x = 0.053
  assert.deepEqual(auditCollisions(root, { previous }).counts, { HELD_PROP_INTERSECTION: 1 })
  load.userData.nx.prop.held = false
  crossing(auditCollisions(root, { previous }))
}

for (const yaw of [0, 0.73]) {
  const { root, load, panel } = scene({ yaw })
  panel.position.x = -2
  const previous = snapshotCollisionState(root, [])
  panel.position.x = 2
  crossing(auditCollisions(root, { previous }), 0.48625)
  const exempt = auditCollisions(root, { previous, contactExemptions: [['panel', 'load']] })
  assert.deepEqual(hits(exempt), [])

  // Their world trajectories overlap, but the solid is always 200 mm ahead.
  panel.position.x = 0.2
  snapshotCollisionState(root, [], previous)
  load.position.x = -1
  panel.position.x = -0.8
  assert.deepEqual(auditCollisions(root, { previous }).violations, [])
}

// A tolerated sub-millimetre overlap stays constant on a translating deck.
{
  const root = new THREE.Group()
  const deck = new THREE.Group()
  const load = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.065, 0.14))
  root.add(deck, load)
  load.position.y = 0.032
  tagProp(load, { id: 'load', held: true })
  tagFurniture(deck, {
    id: 'deck', solids: [{ name: 'top', min: [-0.3, -0.04, -0.3], max: [0.3, 0, 0.3] }],
  })
  const previous = snapshotCollisionState(root, [])
  deck.position.x = load.position.x = 0.05
  assert.deepEqual(auditCollisions(root, { previous }).violations, [])
}

// Only the arc of the moving panel reaches the load.
for (const x of [0.25, 0.4]) {
  const { root, load, panel } = scene({ dynamic: true, held: false })
  load.position.x = x
  panel.rotation.y = 0.65
  const previous = snapshotCollisionState(root, [])
  panel.rotation.y = Math.PI - 0.65
  const report = auditCollisions(root, { previous })
  if (x === 0.25) crossing(report)
  else assert.deepEqual(report.violations, [])
}

console.log('PASS pickup, release, shallow endpoints and relative panel motion')
