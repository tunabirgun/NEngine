import * as T from '../core/three.js';
import { rigidTransform, SUPPORT_TRANSFER_LIMITS as L } from '../characters/support_transfer.js';
import { anchorPose, anchorsOf } from '../library/anchors.js';
import { graspCylinder, graspGap } from '../characters/hand_grasp.js';
import { GRAVITY } from '../library/physical.js';
import { isStageShown, readAuditInput } from './audit_input.js';
import { withChecked } from './proof.js';
import { localComOf } from './spatial_tags.js';
import { OBB_STRIDE, packOBB, satOBBScalar } from './geometry.js';

export { L as SUPPORT_TRANSFER_LIMITS };

/** Inspect the evaluated hands. Each thumb curls round the near side of the rail,
 * the other four fingers round the far side. Check the actual phalanges against
 * the cylinder in hand coordinates, independently of the requested IK target.
 */
export function auditTrolleyGrip({ figure, trolley }) {
  const grips = anchorsOf(trolley)?.grips;
  if (grips?.length !== 2 || !figure?.arms?.every(arm => arm.rig?.articulated))
    throw new TypeError('A two-handed trolley grip requires articulated hands and two rail anchors');
  const violations = [], checked = { hands: 0, digits: 0 };
  const relative = new T.Matrix4(), v = new T.Vector3();
  trolley.updateWorldMatrix(true, false);
  if (!rigidTransform(trolley.matrixWorld)) throw new RangeError('Expected a rigid trolley');
  for (let i = 0; i < 2; i++) {
    const { rig } = figure.arms[i], grip = grips[i];
    rig.root.updateWorldMatrix(true, false);
    relative.copy(rig.root.matrixWorld).invert().multiply(trolley.matrixWorld);
    const scale = relative.getMaxScaleOnAxis();
    const center = v.fromArray(grip.origin).applyMatrix4(relative).toArray();
    const axis = v.fromArray(grip.y).transformDirection(relative).toArray();
    // Both hands use the same right-handed digit geometry, mirrored at the skin.
    center[0] *= -rig.side;
    axis[0] *= -rig.side;
    const rail = graspCylinder({ center, axis, radius: grip.radius * scale, half: grip.length * scale / 2 });
    relative.invert();
    checked.hands++;
    for (let d = 0; d < 5; d++) {
      const gap = graspGap(rig.frame, d, rail) / scale;
      const id = figure.name + '.' + grip.name + '.' + ['thumb', 'index', 'middle', 'ring', 'little'][d];
      if (!Number.isFinite(gap) || gap < -0.001 || gap > 0.002) {
        violations.push({ code: 'TROLLEY_CONTACT', id, measured: gap, required: [-0.001, 0.002],
          message: id + ' misses or passes through the bar' });
      }
      // Compare middle joints. The tips can meet underneath without swapping sides.
      v.fromArray(rig.frame.points, d * 12 + 3);
      v.x *= -rig.side;
      const side = (v.applyMatrix4(relative).x - grip.origin[0]) * (d === 0 ? -1 : 1);
      if (!(side >= grip.radius)) violations.push({ code: 'TROLLEY_OPPOSITION', id, measured: side,
        required: grip.radius, message: id + ' is on the wrong side of the bar' });
      checked.digits++;
    }
  }
  return withChecked({ violations }, checked, { name: 'auditTrolleyGrip' });
}

/** For fixed obstacles, the sweep of a box moving along its own +X is one longer box. */
export function auditTrolleyRoute({ trolley, distance }, obstacles) {
  if (!Number.isFinite(distance) || distance <= 0 || !Array.isArray(obstacles))
    throw new RangeError('Expected a forward push and a list of tagged obstacles');
  const stage = trolley.parent;
  stage.updateWorldMatrix(true, false);
  const start = trolley.userData.api.positionAt(0, new T.Vector3());
  const route = new T.Matrix4().compose(start, trolley.quaternion, trolley.scale).premultiply(stage.matrixWorld);
  if (!rigidTransform(route)) throw new RangeError('Expected a rigid trolley stage');
  const a = new Float64Array(OBB_STRIDE), b = new Float64Array(OBB_STRIDE);
  const violations = [];
  let pairs = 0;
  for (const obstacle of obstacles) {
    const solids = obstacle?.userData?.nx?.furniture?.solids;
    if (!solids?.length || obstacle === trolley) throw new TypeError('Expected a separate obstacle with solid boxes');
    obstacle.updateWorldMatrix(true, false);
    if (!rigidTransform(obstacle.matrixWorld)) throw new RangeError('Expected a rigid obstacle');
    for (const part of trolley.userData.nx.furniture.solids) {
      packOBB(...part.min, part.max[0] + distance, part.max[1], part.max[2], route.elements, a);
      for (const solid of solids) {
        packOBB(...solid.min, ...solid.max, obstacle.matrixWorld.elements, b);
        const depth = satOBBScalar(a, 0, b, 0);
        pairs++;
        if (depth > 1e-6) violations.push({ code: 'TROLLEY_BLOCKED', id: obstacle.name, measured: depth,
          message: `${part.name} crosses ${obstacle.name}.${solid.name} on the push route` });
      }
    }
  }
  return withChecked({ violations }, { obstacles: obstacles.length, pairs }, { name: 'auditTrolleyRoute' });
}
const V = () => new T.Vector3(), Q = () => new T.Quaternion();
const shiftXZ = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

function within(object, ancestor) {
  for (let p = object; p; p = p.parent) if (p === ancestor) return true;
  return false;
}

// Read the evaluated scene independently. Never invoke the plan or trust a hand ownership flag.
function observe(plan, index, root, fps, checked, violations) {
  const { prop, support, anchor, settle, depart, arrive, lift, footprint, x, z, yaw, mu } = plan;
  const { width, depth, bottom, comHeight } = footprint;
  const id = prop.name || `transfer[${index}]`;
  const deck = V(), deckQ = Q(), inverse = Q(), parked = V(), parkedQ = Q();
  const world = V(), worldQ = Q(), lastWorld = V(), lastWorldQ = Q(), scale = V();
  const local = V(), localQ = Q(), last = V(), lastQ = Q(), midpoint = V(), halfway = Q();
  const reference = V(), referenceQ = Q(), corner = V();
  const expected = V().set(x, -bottom, z), expectedQ = Q().setFromAxisAngle(V().set(0, 1, 0), yaw);
  const com = V(), previous = V(), older = V(), force = V(), previousQ = Q();
  const tag = prop.userData.nx?.prop;
  const [comX, , comZ] = tag ? localComOf(tag) : [0, 0, 0];
  let contactFrames = 0, firstPark = 0, lastPark = 0, travel = 0, edges = 0;
  let haveLast = false, haveContact = false, moved = false;

  function fail(code, frame, measured, required, message) {
    violations.push({ code, id, frame, measured, required, message });
  }

  function footprintAt(frame, pos, rot, seated) {
    let low = Infinity, high = -Infinity, excess = -Infinity;
    for (let i = 0; i < 4; i++) {
      corner.set((i & 1 ? 1 : -1) * width / 2, bottom, (i & 2 ? 1 : -1) * depth / 2)
        .applyQuaternion(rot).add(pos);
      low = Math.min(low, corner.y);
      high = Math.max(high, corner.y);
      excess = Math.max(excess, Math.abs(corner.x) - anchor.width / 2, Math.abs(corner.z) - anchor.depth / 2);
    }
    if (low < -L.penetration) fail('SUPPORT_PENETRATION', frame, -low, L.penetration, 'Base crosses the support plane');
    if (!seated) return;
    if (excess > 1e-8) fail('SUPPORT_EDGE', frame, excess, 0, 'Base extends beyond the support');
    if (high > L.gap) fail('SUPPORT_GAP', frame, high, L.gap, 'Base lost contact with the support');
    if (low > L.gap && frame / fps < lift) fail('SUPPORT_EARLY_RELEASE', frame, low, L.gap, 'Entire load lifted before pickup');
  }

  // Force per unit mass needed at the preceding sample, in the load's axes. The reaction
  // must lie inside the friction cone and its line of action must meet the base.
  function stability(frame) {
    com.set(comX, bottom + comHeight, comZ).applyQuaternion(worldQ).add(world);
    if (contactFrames >= 3) {
      force.copy(com).addScaledVector(previous, -2).add(older).multiplyScalar(fps * fps);
      force.y += GRAVITY;
      force.applyQuaternion(inverse.copy(previousQ).invert());
      checked.accelerations++;
      const lateral = Math.hypot(force.x, force.z);
      if (force.y <= 0) {
        fail('SUPPORT_UNLOADED', frame - 1, force.y, 0, 'Support cannot pull the load down');
      } else {
        if (lateral > mu * force.y + 1e-8) fail('SUPPORT_SLIP', frame - 1, lateral, mu * force.y, 'Required acceleration exceeds static friction');
        const px = comX - comHeight * force.x / force.y, pz = comZ - comHeight * force.z / force.y;
        const ratio = 2 * Math.max(Math.abs(px) / width, Math.abs(pz) / depth);
        if (ratio > 1 + 1e-8) fail('SUPPORT_TIP', frame - 1, ratio, 1, 'Required centre of pressure lies outside the base');
      }
    }
    older.copy(previous);
    previous.copy(com);
    previousQ.copy(worldQ);
  }

  function frame(f) {
    const t = f / fps;
    if ((f + 1) / fps < settle || (f - 1) / fps > lift) return;
    if (!within(prop, root) || !within(support, root) || !within(anchor.node, support) ||
        !isStageShown(prop) || !isStageShown(anchor.node)) {
      throw new RangeError(`${id} or its support is missing or hidden at frame ${f}`);
    }
    if (!rigidTransform(prop.matrixWorld) || !rigidTransform(anchor.node.matrixWorld)) {
      throw new RangeError(`${id} needs finite rigid transforms at frame ${f}`);
    }
    anchorPose(anchor, deck, deckQ);
    prop.matrixWorld.decompose(world, worldQ, scale);
    inverse.copy(deckQ).invert();
    local.copy(world).sub(deck).applyQuaternion(inverse);
    localQ.multiplyQuaternions(inverse, worldQ);
    const seated = t >= settle && t <= lift;
    if (haveLast) {
      const speed = world.distanceTo(lastWorld) * fps, spin = worldQ.angleTo(lastWorldQ) * fps;
      if (speed > L.speed) fail('SUPPORT_JUMP', f, speed, L.speed, 'Load position changes too quickly');
      if (spin > L.spin) fail('SUPPORT_SPIN', f, spin, L.spin, 'Load orientation changes too quickly');
      // Sample the interpolated relative pose as well as the endpoints of each step.
      midpoint.lerpVectors(last, local, 0.5);
      halfway.slerpQuaternions(lastQ, localQ, 0.5);
      footprintAt(f - 0.5, midpoint, halfway, seated && haveContact);
      checked.midpoints++;
      if (seated !== haveContact) edges++;
    }
    footprintAt(f, local, localQ, seated);
    if (seated) {
      checked.contacts++;
      contactFrames++;
      if (contactFrames === 1) {
        reference.copy(local);
        referenceQ.copy(localQ);
        const error = shiftXZ(local, expected), turn = localQ.angleTo(expectedQ);
        if (error > L.drift) fail('SUPPORT_PLACEMENT', f, error, L.drift, 'Load missed its intended rest position');
        if (turn > L.angle) fail('SUPPORT_ORIENTATION', f, turn, L.angle, 'Load missed its intended rest orientation');
      }
      const drift = shiftXZ(local, reference), turn = localQ.angleTo(referenceQ);
      if (drift > L.drift) fail('SUPPORT_DRIFT', f, drift, L.drift, 'Load moved from the settled position');
      if (turn > L.angle) fail('SUPPORT_ROTATION', f, turn, L.angle, 'Load rotated from the settled orientation');
      if (t <= depart || t >= arrive) {
        const start = t <= depart ? firstPark++ === 0 : lastPark++ === 0;
        if (start) {
          parked.copy(deck);
          parkedQ.copy(deckQ);
        }
        const shift = deck.distanceTo(parked), rotation = deckQ.angleTo(parkedQ);
        if (shift > L.parked) fail('SUPPORT_MOVING', f, shift, L.parked, 'Support moved during transfer');
        if (rotation > L.parkedAngle) fail('SUPPORT_TURNING', f, rotation, L.parkedAngle, 'Support turned during transfer');
        checked.parked++;
      } else {
        travel++;
        if (deck.distanceTo(parked) > L.parked || deckQ.angleTo(parkedQ) > L.parkedAngle) moved = true;
      }
      stability(f);
    }
    lastWorld.copy(world);
    lastWorldQ.copy(worldQ);
    last.copy(local);
    lastQ.copy(localQ);
    haveLast = true;
    haveContact = seated;
  }

  function finish() {
    if (firstPark < 2 || lastPark < 2 || travel < 1 || edges !== 2) {
      fail('INCOMPLETE_RUN', null, edges, 2, 'Sample both transfers, two frames per park and the travel interval');
    } else if (!moved) {
      fail('SUPPORT_STATIONARY', null, 0, 1, 'Support never left its parked pose during travel');
    }
  }
  return { frame, finish };
}

function watch({ root, fps, frames, evalFrame, supportTransfers }) {
  if (!Array.isArray(supportTransfers) || !supportTransfers.length) throw new RangeError('Expected a non-empty supportTransfers list');
  if (!evalFrame || !Number.isFinite(fps) || frames.some((f, i) => i && f !== frames[i - 1] + 1)) {
    throw new RangeError('Support transfers need evalFrame, finite fps and consecutive frames');
  }
  const violations = [];
  const checked = { transfers: supportTransfers.length, contacts: 0, parked: 0, midpoints: 0, accelerations: 0 };
  const readers = supportTransfers.map((plan, i) => observe(plan, i, root, fps, checked, violations));
  return {
    frame(f) {
      for (let i = 0; i < readers.length; i++) readers[i].frame(f);
    },
    report() {
      for (const reader of readers) reader.finish();
      return withChecked({ violations }, checked, { name: 'auditSupportTransfers' });
    },
  };
}

export const supportTransferGate = Object.freeze({
  name: 'supportTransfers', reads: 'cloth',
  applies: (input) => input.supportTransfers != null || 'no support transfers declared',
  watch,
});

export function auditSupportTransfers(input) {
  const parsed = readAuditInput(input, { name: 'auditSupportTransfers', needs: ['root', 'evalFrame', 'frames'] });
  const reader = watch({ ...parsed, supportTransfers: input.supportTransfers });
  for (const f of parsed.frames) {
    parsed.pose(f);
    reader.frame(f);
  }
  return reader.report();
}
