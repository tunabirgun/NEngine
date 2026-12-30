import assert from 'node:assert/strict';
import { createAtelier } from '../src/core/atelier.js';
import { Box3, Raycaster } from '../src/core/three.js';
import { auditVehiclePhysics } from '../src/kinematics/vehicle_physics.js';
import { auditManifolds, auditSeekParity, auditTransforms, computeSceneSignature } from '../src/validation/physics_audit.js';
import { createRoadTransport, ROAD_TRANSPORT, planRoadTrip } from '../src/library/road_transport.js';

const K = createAtelier();
const close = (a, b, error = 1e-7) => assert.ok(Math.abs(a - b) <= error, a + ' differs from ' + b);
const parent = K.group();
for (const opts of [{ variant: 'other' }, { x: NaN }, { yaw: Infinity }, { paint: 'yellow' }]) {
  assert.throws(() => createRoadTransport(K, parent, opts));
}
assert.equal(parent.children.length, 0);

for (const spec of Object.values(ROAD_TRANSPORT)) {
  const { variant, wheelbase, wheelRadius, trackWidth } = spec;
  const vehicle = createRoadTransport(K, parent, { variant });
  const { wheels, suspension, steering, door } = vehicle.userData.anchors;
  const bounds = new Box3().setFromObject(vehicle, true);
  close(bounds.min.y, 0);
  close(bounds.max.z - bounds.min.z, spec.length, 0.002);
  close(bounds.max.y, spec.height, variant === 'istanbul_taxi' ? 0.16 : 0.05);
  const skin = new Box3();
  vehicle.traverse(o => { if (o.name === 'bodyPanel') skin.expandByObject(o, true); });
  close(skin.max.x - skin.min.x, spec.width, 0.018);
  // Catch mechanical parts poking up through a falling bonnet, and inside
  // fittings showing through the outside of the curved door panel.
  const hit = (p, dir) => new Raycaster(K.V(...p), K.V(...dir)).intersectObject(vehicle, true)[0];
  for (const x of [-.29, 0, .29]) for (const d of [.145,.23,.42]) {
    assert.equal(hit([x, 4, spec.length/2 - d], [0,-1,0]).object.name, 'bonnet', variant);
  }
  const bus = variant === 'dolmus';
  for (const dz of [-.15,0,.15]) for (const dy of [-.021,0,.021]) {
    assert.equal(hit([-2, (bus ? 1.002 : .657) + dy, (bus ? .06 : .39)+dz], [1,0,0]).object.name, 'bodyPanel', variant);
  }
  const nose = x => hit([x, bus ? .558 : .431, 4], [0,0,-1]).point.z;
  assert.ok(nose(0) > Math.max(nose(.59), nose(-.59)) + .029, 'curved nose');
  close(wheels.frontLeft.pivot.position.z - wheels.rearLeft.pivot.position.z, wheelbase);
  close(wheels.frontLeft.pivot.position.x - wheels.frontRight.pivot.position.x, trackWidth);
  const manifold = auditManifolds(vehicle);
  assert.ok(manifold.ok && manifold.checked > 0, JSON.stringify(manifold));
  assert.ok(auditTransforms(vehicle).ok);

  const trip = planRoadTrip(vehicle, { startX: -1, startZ: 2, startYaw: 0.21, curvature: 0.068, boarding: true });
  const audit = auditVehiclePhysics(trip);
  assert.ok(audit.ok, JSON.stringify(audit.violations.slice(0, 3)));
  const start = trip.apply(-1);
  const brake = vehicle.getObjectByName('brakeLamp').material;
  const dim = brake.emissiveIntensity;
  close(start.x, -1);
  close(start.z, 2);
  close(start.speed, 0);
  const closed = door.position.clone();
  const braking = trip.apply(trip.duration - 5.7);
  assert.ok(braking.accel < 0 && braking.pitch > 0 && brake.emissiveIntensity > dim);
  trip.apply(0);
  close(brake.emissiveIntensity, dim);
  const before = computeSceneSignature(vehicle);
  const openTime = trip.duration - 1.6;
  assert.equal(trip.sample(openTime).doorOpen, 1);
  assert.equal(computeSceneSignature(vehicle), before, 'sample must be pure');
  const turn = trip.apply(5.2);
  assert.ok(turn.speed > 0 && turn.roll > 0 && turn.ackermann.left > turn.ackermann.right);
  close(steering.rotation.z, -15 * turn.steer);
  close(suspension.rotation.z, turn.roll);
  close(wheels.frontLeft.pivot.rotation.y, turn.ackermann.left);
  close(wheels.frontRight.pivot.rotation.y, turn.ackermann.right);
  for (const [key, { tyre, hub }] of Object.entries(wheels)) {
    close(hub.rotation.x, turn.wheelRolls[key]);
    close(new Box3().setFromObject(tyre, true).min.y, 0, 0.0005);
  }
  const board = trip.apply(openTime);
  assert.equal(board.speed, 0);
  if (variant === 'dolmus') {
    assert.ok(door.position.x < closed.x - 0.125 && door.position.z < closed.z - 1.2);
  } else assert.ok(door.rotation.y > 1);
  const stop = trip.apply(trip.duration + 2);
  close(stop.s, board.s);
  close(stop.x, board.x);
  close(stop.z, board.z);
  close(stop.doorOpen, 0);
  close(stop.pitch, 0);
  close(door.rotation.y, 0);
  assert.deepEqual(door.position, closed);
  const times = [0, 1, 3, 5.2, 7.5, 8.2, openTime - 1.2, openTime, trip.duration];
  const parity = auditSeekParity(t => {
    const sample = trip.apply(t);
    assert.deepEqual(sample, trip.sample(t));
    return computeSceneSignature(vehicle) + '/' + brake.emissiveIntensity;
  }, times);
  assert.ok(parity.ok, JSON.stringify(parity.mismatches));

  // At constant curvature every contact patch traces its own circle.
  for (const k of [-0.09, 0, 0.09]) {
    const arc = planRoadTrip(vehicle, { startX: 0, startZ: 0, startYaw: 0, curvature: () => k,
      segments: [{ duration: 3, fromSpeed: 4 }] });
    const state = arc.apply(2.5);
    close(state.s, 10);
    close(state.yaw, state.s * k);
    close(state.wheelRoll * wheelRadius, state.s);
    const rearX = state.x + spec.rearZ * Math.sin(state.yaw);
    const rearZ = state.z + spec.rearZ * Math.cos(state.yaw);
    close(rearX, k ? (1 - Math.cos(state.yaw)) / k : 0, 0.00001);
    close(rearZ, spec.rearZ + (k ? Math.sin(state.yaw) / k : 10), 0.00001);
    for (const [key, { pivot, hub }] of Object.entries(wheels)) {
      const { x, z } = pivot.position;
      const dz = z - spec.rearZ;
      close(pivot.rotation.y, Math.atan2(k * dz, 1 - k * x));
      close(hub.rotation.x * wheelRadius, state.s * Math.hypot(1 - k * x, k * dz));
      const pos = pivot.getWorldPosition(K.V());
      arc.apply(2.501);
      close(pos.distanceTo(pivot.getWorldPosition(K.V())), Math.abs(hub.rotation.x - state.wheelRolls[key]) * wheelRadius, 0.000001);
      arc.apply(2.5);
    }
  }
  const parked = planRoadTrip(vehicle, { cruiseSpeed: 0, boarding: true });
  close(parked.sample(parked.duration).s, 0);
  assert.throws(() => trip.apply(NaN), RangeError);
  assert.throws(() => planRoadTrip(vehicle, { curvature: () => NaN }), RangeError);
  assert.throws(() => planRoadTrip(vehicle, { boarding: true, segments: [{ duration: 1, fromSpeed: 2 }] }), RangeError);
  assert.throws(() => planRoadTrip(vehicle, { segments: [{ duration: 1 }, { duration: 1, fromSpeed: 2 }] }), RangeError);
  console.log(variant, manifold.checked, 'closed meshes, steering, wheel paths, trip replay and boarding passed');
}
