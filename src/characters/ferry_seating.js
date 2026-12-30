import * as T from '../core/three.js';
import { clamp, glide, held } from '../core/math.js';
import { blendGarmentLag } from './cloth_swing.js';
import { blendPose } from './figures.js';
import { poseIdle, poseSitStand, poseStandToSit } from './motions.js';
import { seatHipYRig } from './sitting_legs.js';
import { rigidTransform } from './support_transfer.js';

// Both builders bake the fixed fittings into direct children. Leave moving
// machinery and any passengers already aboard out of the support probes.
function measureBench(ferry, anchor) {
  anchor.updateWorldMatrix(true, false);
  if (!rigidTransform(anchor.matrixWorld) || !rigidTransform(anchor.matrix) ||
      Math.abs(anchor.matrix.elements[5] - 1) > 1e-6)
    throw new RangeError('Expected a level bench in a rigid ferry frame');
  const meshes = ferry.children.filter(o => o.isMesh);
  for (const mesh of meshes) mesh.updateWorldMatrix(false, false);
  const toFerry = ferry.matrixWorld.clone().invert();
  const ray = new T.Raycaster();
  function probe(origin, direction, far) {
    ray.set(origin.applyMatrix4(ferry.matrixWorld), direction.transformDirection(ferry.matrixWorld));
    ray.far = far;
    const hit = ray.intersectObjects(meshes, false)[0];
    if (!hit) throw new RangeError('Missing ferry bench or supporting deck');
    const matrix = new T.Matrix4();
    if (hit.instanceId != null) hit.object.getMatrixAt(hit.instanceId, matrix);
    matrix.premultiply(hit.object.matrixWorld).premultiply(toFerry);
    return { hit, matrix, point: hit.point.applyMatrix4(toFerry) };
  }
  const at = (y, z) => new T.Vector3(0, y, z).applyMatrix4(anchor.matrix);
  const down = () => new T.Vector3(0, -1, 0);
  const forward = new T.Vector3(0, 0, 1).transformDirection(anchor.matrix);
  // The centre line is a gap between slats. Read the front slat and check
  // that the lowest back board is behind the passenger.
  const { hit, matrix, point } = probe(at(.06, .17), down(), .08);
  const back = probe(at(.11, 0), forward.clone().negate(), .32);
  matrix.premultiply(anchor.matrix.clone().invert());
  const vertices = hit.object.geometry.attributes.position;
  const corners = [hit.face.a, hit.face.b, hit.face.c].map(i =>
    new T.Vector3().fromBufferAttribute(vertices, i).applyMatrix4(matrix));
  const front = Math.max(...corners.map(v => v.z));
  const halfW = Math.min(...corners.map(v => Math.abs(v.x)));
  if (corners.some(v => Math.abs(v.y) > .002) || halfW < .3 ||
      front < .2 || front > .26 || back.hit.distance < .15)
    throw new RangeError('Seat anchor does not match the ferry bench');

  function deck(x, z) {
    const support = probe(new T.Vector3(x, point.y, z), down(), .55);
    const normal = support.hit.face.normal.clone().transformDirection(support.matrix);
    if (support.hit.distance < .35 || normal.y < .98)
      throw new RangeError('Expected clear deck in front of the ferry bench');
    return { point: support.point, normal };
  }
  // A flat height map bridges the gaps so the clothing solver can press the
  // trousers against the boards. Extend the sample past the cloth turn at the lip.
  const edge = front + .02;
  const rest = {
    from: new T.Matrix4().makeTranslation(0, point.y - anchor.position.y, 0),
    halfW, rear: -front, front, y: 0, topMax: .005,
    box: [-halfW, -.16, -front, halfW, 0, front],
    topGrid: new Float32Array(4), nx: 2, topNZ: 2, cell: 2 * edge, x0: -edge, topZ0: -edge,
  };
  return { top: point.y, forward, deck, rest };
}

/** Sit, ride and stand at one ferry bench. Times are absolute seconds.
 * seat is an index into ferry.userData.anchors.seats or the anchor itself.
 * pose(t) is ferry-local. apply(t) also parents the figure to the moving ferry.
 */
export function planFerrySeat(figure, ferry, {
  seat = 0, sitAt = 0, sitDuration = 1.7, riseAt = 6, riseDuration = 1.6,
} = {}) {
  if (!figure?.root?.isObject3D || !figure.dims || typeof figure.applyPose !== 'function' ||
      typeof figure.restPose !== 'function') throw new TypeError('Expected a figure from createFigure()');
  const seats = ferry?.userData?.anchors?.seats;
  if (!ferry?.isObject3D || !Array.isArray(seats) ||
      !['pasabahce', 'barisManco', 'kucuksu'].includes(ferry.userData.info?.variant))
    throw new TypeError('Expected a passenger ferry with benches');
  const seatIndex = Number.isInteger(seat) ? seat : seats.indexOf(seat);
  const anchor = seats[seatIndex];
  if (!anchor?.isObject3D || anchor.parent !== ferry)
    throw new RangeError('Expected a seat belonging to this ferry');
  for (let node = ferry; node; node = node.parent) {
    if (node === figure.root) throw new RangeError('The passenger cannot carry the ferry');
  }
  const seatedAt = sitAt + sitDuration, end = riseAt + riseDuration;
  if (![sitAt, sitDuration, seatedAt, riseAt, riseDuration, end].every(Number.isFinite) ||
      !(sitAt < seatedAt && seatedAt <= riseAt && riseAt < end))
    throw new RangeError('Expected positive sit and rise durations with no overlap');

  const { top, forward, deck, rest } = measureBench(ferry, anchor);
  const localFrame = anchor.matrix.clone();
  const { scale, ankle, seatDrop, legReach, hipRest } = figure.dims;
  const yaw = Math.atan2(forward.x, forward.z);
  const footForward = Math.max(.32, .36 * scale);
  const stand = anchor.position.clone().addScaledVector(forward, footForward);
  const floorY = deck(stand.x, stand.z).point.y;
  // Convert the measured rigid seat contact to the transfer solver's hip datum.
  const hipY = seatHipYRig(figure, { top: top - floorY }) * scale;
  if (!(hipY < hipRest && Math.hypot(footForward, hipY - ankle) < legReach))
    throw new RangeError('Passenger cannot reach the deck from this bench');
  const spec = { x: anchor.position.x, y: floorY + hipY - seatDrop, z: anchor.position.z, yaw, floorY };
  const transfer = { seat: spec, footForward };
  const seated = poseSitStand(figure, { ...transfer, u: 0 });
  seated.garmentLag = null;
  const upright = poseSitStand(figure, { ...transfer, u: 1 });
  const tuck = footForward - upright.hips.dz;
  const standing = figure.restPose({ x: stand.x, y: floorY, z: stand.z, yaw }, { posture: 'standing' });
  // The promenade has camber. Align each ankle and sole to its own deck plane.
  const feet = seated.feet.map(foot => {
    const { point, normal } = deck(foot.pos[0], foot.pos[2]);
    const up = new T.Vector3(0, 1, 0);
    const rotation = new T.Quaternion().setFromUnitVectors(up, normal)
      .multiply(new T.Quaternion().setFromAxisAngle(up, foot.yaw));
    return { pos: point.toArray(), anklePos: point.addScaledVector(normal, ankle).toArray(), quat: rotation.toArray() };
  });

  function pose(t) {
    if (!Number.isFinite(t)) throw new RangeError('Expected finite ferry seat time');
    let p;
    if (t > seatedAt && t < riseAt) {
      const idle = poseIdle(figure, seated, 'seated_window_gaze', t - seatedAt,
        { seed: seatIndex, amp: .55, wristLock: true });
      p = blendPose(seated, idle, held(seatedAt, riseAt, .85, t));
    } else {
      const rising = t >= riseAt;
      const u = clamp(rising ? (t - riseAt) / (end - riseAt) : (t - sitAt) / (seatedAt - sitAt));
      p = (rising ? poseSitStand : poseStandToSit)(figure, { ...transfer, u });
      // Hard wood does not compress. Finish over the original planted stance.
      p.hips.dy = Math.max(p.hips.dy, hipY);
      if (rising) p.hips.dz += tuck * glide(.35, .85, u);
      // Carry the figure's own hanging reach into and out of the lap pose.
      const hang = glide(.5, .95, (p.hips.dy - hipY) / (hipRest - hipY));
      for (const [i, hand] of p.hands.entries()) {
        for (let j = 0; j < 3; j++)
          hand.pos[j] += hang * (standing.hands[i].pos[j] - upright.hands[i].pos[j]);
      }
      p.garmentLag = blendGarmentLag(null, p.garmentLag, held(0, 1, .25, u));
    }
    for (const [i, foot] of p.feet.entries()) {
      foot.pos = feet[i].pos.slice();
      foot.anklePos = feet[i].anklePos.slice();
      foot.quat = feet[i].quat.slice();
    }
    return p;
  }

  function apply(t) {
    anchor.updateWorldMatrix(true, false);
    if (anchor.parent !== ferry || seats[seatIndex] !== anchor || !anchor.matrix.equals(localFrame) ||
        !rigidTransform(anchor.matrixWorld)) throw new RangeError('Ferry bench has moved relative to its deck');
    const p = pose(t);
    if (figure.root.parent !== ferry) ferry.add(figure.root);
    if (figure.garments) (figure.seats ??= new Map()).set(anchor, rest);
    return figure.applyPose(p);
  }
  return Object.freeze({ figure, ferry, seatIndex, anchor, yaw, standPoint: [stand.x, floorY, stand.z],
    sitAt, seatedAt, riseAt, end, pose, apply });
}
