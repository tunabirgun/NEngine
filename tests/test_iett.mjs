import assert from 'node:assert/strict';
import { createAtelier } from '../src/core/atelier.js';
import { Box3 } from '../src/core/three.js';
import { auditVehiclePhysics } from '../src/kinematics/vehicle_physics.js';
import { createIETTBus, IETT_BUSES, planBusTrip } from '../src/library/iett.js';
import { auditManifolds, auditSeekParity, auditTransforms, computeSceneSignature } from '../src/validation/physics_audit.js';

const K = createAtelier(), parent = K.group();
const close = (a, b, eps = 1e-7) => assert.ok(Math.abs(a - b) <= eps, a + ' differs from ' + b);
const pairs = { midibus: 2, solo: 3, articulated: 4 };
assert.deepEqual(Object.keys(IETT_BUSES).sort(), Object.keys(pairs).sort());
for (const opts of [{ variant: 'other' }, { x: NaN }, { yaw: Infinity }, { paint: 'yellow' }]) {
  assert.throws(() => createIETTBus(K, parent, opts));
}
assert.equal(parent.children.length, 0);
assert.throws(() => planBusTrip(parent), TypeError);

// Save the attachment loops in each coach's rest frame, then check the same
// vertices against those frames during turns with suspension roll.
function seamCheck({ front, rear, bellows }, spec) {
  if (!bellows) return;
  const position = bellows.geometry.attributes.position;
  const loops = [];
  for (let i = 0; i < position.count; i++) {
    const p = K.V().fromBufferAttribute(position, i);
    if (Math.abs(p.z) < 0.48) continue;
    assert.ok(Math.abs(p.z) < 0.5);
    const frame = p.z > 0 ? front : rear;
    p.z += spec.hingeZ;
    loops.push({ i, frame, p });
  }
  for (const end of [front, rear]) assert.ok(loops.filter(({ frame }) => frame === end).length >= 8);
  return () => {
    for (const { i, frame, p } of loops) {
      const actual = bellows.localToWorld(K.V().fromBufferAttribute(position, i));
      close(actual.distanceTo(frame.localToWorld(p.clone())), 0, 2e-6);
    }
    assert.ok(auditManifolds(bellows).ok);
  };
}

for (const spec of Object.values(IETT_BUSES)) {
  const { variant, wheelRadius, trackWidth, wheelbase, rearZ } = spec;
  const bus = createIETTBus(K, parent, { variant });
  const { anchors, api } = bus.userData;
  const { wheels, doors, hinge, suspension } = anchors;
  const articulated = variant === 'articulated';
  assert.equal(!!hinge, articulated);
  assert.equal(!!anchors.bellows, articulated);
  assert.equal(Object.keys(wheels).length, articulated ? 6 : 4);
  close(wheels.frontLeft.pivot.position.z - wheels.rearLeft.pivot.position.z, wheelbase);
  close(wheels.frontLeft.pivot.position.x - wheels.frontRight.pivot.position.x, trackWidth);
  assert.equal(doors.length, 2 * pairs[variant]);
  assert.ok(auditTransforms(bus).ok);
  const manifold = auditManifolds(bus);
  assert.ok(manifold.ok && manifold.checked, JSON.stringify(manifold));
  const checkSeams = seamCheck(anchors, spec);
  const closed = doors.map(leaf => leaf.position.clone());
  api.setDoors(1);
  for (const [i, leaf] of doors.entries()) assert.ok(leaf.position.distanceTo(closed[i]) > 0.15);
  const trip = planBusTrip(bus, { startX: 2, startZ: -3, startYaw: 0.21, curvature: 0.068, boarding: true });
  const audit = auditVehiclePhysics(trip);
  assert.ok(audit.ok, JSON.stringify(audit.violations.slice(0, 3)));
  const start = trip.apply(-1);
  close(start.x, 2);
  close(start.z, -3);
  close(start.yaw, 0.21);
  const lamp = bus.getObjectByName('brakeLamp').material;
  const dim = lamp.emissiveIntensity;
  const braking = trip.apply(trip.duration - 6.5);
  assert.ok(braking.accel < 0 && braking.pitch > 0 && lamp.emissiveIntensity > dim);
  const moving = trip.apply(6);
  close(suspension.rotation.z, moving.roll);
  close(anchors.steering.rotation.z, -18 * moving.steer);
  close(lamp.emissiveIntensity, dim);
  assert.ok(moving.speed > 0 && moving.roll > 0);
  for (const [i, leaf] of doors.entries()) assert.deepEqual(leaf.position, closed[i]);
  const before = computeSceneSignature(bus);
  const boarding = trip.duration - 1.6;
  assert.equal(trip.sample(boarding).doorOpen, 1);
  assert.equal(computeSceneSignature(bus), before);
  const open = trip.apply(boarding);
  assert.equal(open.speed, 0);
  for (const leaf of doors) close(Math.abs(leaf.rotation.y), Math.PI / 2);
  const end = trip.apply(trip.duration + 1);
  close(end.s, open.s);
  close(end.articulation, open.articulation);
  close(end.doorOpen, 0);
  for (const [i, leaf] of doors.entries()) assert.deepEqual(leaf.position, closed[i]);
  const parity = auditSeekParity(t => {
    assert.deepEqual(trip.apply(t), trip.sample(t));
    return computeSceneSignature(bus) + '/' + lamp.emissiveIntensity;
  }, [0, 4, 7, 10, 13, boarding - 1.3, boarding, trip.duration]);
  assert.ok(parity.ok, JSON.stringify(parity.mismatches));

  for (const k of [-0.08, 0, 0.08]) {
    const arc = planBusTrip(bus, { startX: 0, startZ: 0, startYaw: 0, curvature: () => k,
      segments: [{ duration: 8, fromSpeed: 4 }] });
    const t = 7, dt = 1 / 240;
    const state = arc.apply(t);
    close(state.yaw, state.s * k);
    close(state.x + rearZ * Math.sin(state.yaw), k ? (1 - Math.cos(state.yaw)) / k : 0, 1e-5);
    close(wheels.frontLeft.pivot.rotation.y, state.ackermann.left);
    close(wheels.frontRight.pivot.rotation.y, state.ackermann.right);
    if (articulated) {
      close(hinge.rotation.y, state.articulation);
      checkSeams();
      if (k) {
        assert.ok(k * state.articulation < 0);
        const center = K.V(1 / k, wheelRadius, rearZ);
        const axle = wheels.trailerLeft.pivot.getWorldPosition(K.V())
          .lerp(wheels.trailerRight.pivot.getWorldPosition(K.V()), 0.5);
        assert.ok(axle.distanceTo(center) < Math.abs(1 / k) - 0.3, 'trailer cuts inside the bend');
      } else close(state.articulation, 0);
    }
    // Measure contact travel and lateral scrub independently of the planner.
    for (const [key, { hub, pivot, tyre }] of Object.entries(wheels)) {
      close(hub.rotation.x, state.wheelRolls[key]);
      close(new Box3().setFromObject(tyre, true).min.y, 0, 0.0005);
      const forward = pivot.getWorldDirection(K.V());
      const a = arc.apply(t - dt), previous = pivot.getWorldPosition(K.V());
      const b = arc.apply(t + dt), delta = pivot.getWorldPosition(K.V()).sub(previous);
      const travel = (b.wheelRolls[key] - a.wheelRolls[key]) * wheelRadius;
      close(delta.distanceTo(forward.multiplyScalar(travel)), 0, 2e-6);
      arc.apply(t);
    }
  }
  if (articulated) {
    const exit = planBusTrip(bus, { startYaw: 0, curvature: s => s < 12 ? 0.085 : 0,
      segments: [{ duration: 9, fromSpeed: 4 }] });
    const turning = exit.apply(3.1);
    close(turning.steer, 0);
    assert.ok(turning.articulation < -0.4);
    close(exit.apply(9).articulation, 0, 0.002);
    assert.deepEqual(exit.apply(3.1), turning);
  }
  assert.throws(() => api.setArticulation(1), RangeError);
  assert.throws(() => api.setDoors(NaN), RangeError);
  assert.throws(() => trip.apply(NaN), RangeError);
  assert.throws(() => planBusTrip(bus, { curvature: () => NaN }), RangeError);
  assert.throws(() => planBusTrip(bus, { curvature: 1 }), RangeError);
  assert.throws(() => planBusTrip(bus, { boarding: true, segments: [{ duration: 1, fromSpeed: 2 }] }), RangeError);
  assert.throws(() => planBusTrip(bus, { segments: [{ duration: 1 }, { duration: 1, fromSpeed: 2 }] }), RangeError);
  console.log(variant, 'wheel contact, turning, stop, doors and seek replay passed');
}
