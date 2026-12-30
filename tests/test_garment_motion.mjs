import assert from 'node:assert/strict';
import * as core from '../src/core/index.js';
import * as C from '../src/characters/index.js';
import * as M from '../src/kinematics/index.js';
import { auditManifolds } from '../src/validation/physics_audit.js';
import { auditSleeveContinuity, restClothes, SLEEVE } from '../src/characters/clothing.js';

const K = core.createAtelier();
const field = (speed, fronts = []) => M.createWindField({ speed, toward: 90, gustiness: 0, fronts });
const crosswind = field(3.5), calm = field(0);
const still = () => ({ x: 0, y: 1, z: 0, yaw: 0 });
const gust = field(2, [{ at: 1, strength: 1, duration: 0.55 }]);
const swing = t => C.clothSwing(still, { wind: gust, fabric: 'overcoat' }, t);
const steady = swing(0);
assert.ok(swing(1.3).hemX > swing(1).hemX && swing(1).hemX > steady.hemX, 'hem follows the front with a delay');
assert.ok(swing(1.7).hemX < steady.hemX, 'hem rebounds after the gust');
assert.deepEqual(swing(6), steady);
assert.throws(() => C.clothSwing(still, { wind: {} }), /WindField/);
const rotated = C.clothSwing(() => ({ ...still(), yaw: Math.PI / 2 }), { wind: crosswind });
assert.ok(rotated.hemZ > 0 && Math.abs(rotated.hemX) < 1e-10, 'world wind projected into the garment');
const drift = t => ({ ...still(), x: crosswind.mean(1) * t });
assert.ok(Math.abs(C.clothSwing(drift, { wind: crosswind }, 2).hemX) < 1e-9, 'no drag when travelling with the air');
assert.deepEqual(C.clothSwing(drift, { wind: calm }, 1), C.clothSwing(drift, null, 1));

const sleeveOf = f => f.garments.parts.find(m => m.name.endsWith('.sleeve')).geometry.attributes;
// Compare the actual sleeve ring centre with the arm axis. Omit the duplicate seam vertex.
function drop(f) {
  const { shoulder, joint } = f.arms[0];
  const { position, uv } = sleeveOf(f);
  const axis = K.V().subVectors(joint.position, shoulder.position);
  const center = K.V(), v = K.V();
  let row = 0;
  while (-uv.getY(23 * row) > 0.55 * axis.length()) row++;
  for (let i = 0; i < 22; i++) center.add(v.fromBufferAttribute(position, 23 * row + i));
  center.divideScalar(22);
  return shoulder.position.y - axis.normalize().y * uv.getY(23 * row) - center.y;
}

const stats = [];
for (const [height, coat, build, proportions] of [
  [1.56, 'shirt', 0.96, 'classic'], [1.72, 'jacket', 1, 'natural'],
  [1.88, 'overcoat', 1.06, 'classic'], [1.68, 'dress', 1, 'natural'],
]) {
  const stage = K.group();
  const f = C.createFigure(K, stage, { height, coat, build, proportions, hands: 'articulated' });
  const base = f.restPose({ x: 0, z: 0 });
  f.applyPose(base);
  const hanging = drop(f);
  base.hands[0].pos = [-0.80 * f.scale, 1.4 * f.scale, 0];
  f.applyPose(base);
  const raised = drop(f);
  assert.ok(raised > 0.0015 && raised > hanging + 0.001, coat + ' horizontal sleeve settles below the arm');
  assert.ok(auditSleeveContinuity(f).ok && auditManifolds(stage).ok, coat);
  const body = f.garments.parts[0].geometry.attributes.position;
  const snapshot = wind => {
    f.garments.wind = wind;
    const lag = C.clothSwingForFigure(f, still, 1);
    f.applyPose({ ...base, garmentLag: lag });
    return body.array.slice();
  };
  const rest = snapshot(null), blown = snapshot(crosswind);
  assert.deepEqual(snapshot(calm), rest);
  let dx = 0;
  for (let j = 0; j < 48; j++) dx += blown[3 * j] - rest[3 * j];
  assert.ok(dx / 48 > 0.003, coat + ' hem moves downwind');
  assert.deepEqual(snapshot(crosswind), blown);
  assert.deepEqual(snapshot(null), rest);
  const walk = C.planWalk(f, { waypoints: [[0, 0, 0], [0, 0, 2]], startFrame: 0, endFrame: 120, fps: 60 });
  const stillAir = walk.pose(50);
  f.garments.wind = crosswind;
  const windy = walk.pose(50);
  assert.ok(windy.garmentLag.hemX > stillAir.garmentLag.hemX);
  assert.deepEqual(windy.feet, stillAir.feet);
  f.applyPose(windy);
  const sleeve = sleeveOf(f), drawn = sleeve.position.array.slice(), normals = sleeve.normal.array.slice();
  for (const k of [113, 7, 84, 0, 50]) f.applyPose(walk.pose(k));
  assert.deepEqual(sleeve.position.array, drawn);
  assert.deepEqual(sleeve.normal.array, normals);
  stats.push([coat, (raised * f.scale * 1000).toFixed(2), (dx * f.scale * 1000 / 48).toFixed(2)]);
}

// Same sleeve cut and joints, different cloth. Only the compressed elbow
// should gather differently. The rigid cuff and the cap stay in place.
const coats = ['jacket', 'overcoat'].map(coat => C.createFigure(K, K.group(), { coat, hands: 'articulated' }));
const pose = coats[0].restPose({ x: 0, z: 0 });
pose.hands[0].pos = [-0.2, 1.15, 0.36];
for (const f of coats) f.applyPose(pose);
const [a, b] = coats.map(sleeveOf);
const arm = coats[0].arms[0], elbow = arm.joint.position.distanceTo(arm.shoulder.position);
let creased = 0;
for (let i = 0; i < a.position.count / 2; i++) {
  const gap = K.V().fromBufferAttribute(a.position, i).distanceTo(K.V().fromBufferAttribute(b.position, i));
  if (Math.abs(a.uv.getY(i) + elbow) > 3 * SLEEVE.round) assert.ok(gap < 1e-7);
  else if (gap > 0.001) creased++;
}
assert.ok(creased > 2, 'the compressed elbow responds to fabric bending stiffness');

const wearer = coats[0], final = wearer.restPose({ x: 0, z: 0 });
const fresh = sleeveOf(wearer).position;
const before = fresh.array.slice();
let calls = 0;
final.carryProp = { refit() {
  calls++;
  assert.ok(!wearer.garments.resting);
  assert.notDeepEqual(fresh.array, before);
} };
restClothes(wearer, () => {
  restClothes(wearer, () => wearer.applyPose(final));
  assert.equal(calls, 0);
});
assert.equal(calls, 1, 'refit once after the outermost drape');
console.log('PASS garment motion. Sleeve drop and crosswind hem displacement in mm', stats);
