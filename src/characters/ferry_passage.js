import * as T from '../core/three.js';
import { clamp, glide, lerp, pi, wrapAngle } from '../core/math.js';
import { ankleOffset } from '../kinematics/gait_cycle.js';
import { RIG } from './figures.js';
import { poseIdle } from './motions.js';
import { rigidTransform } from './support_transfer.js';
import { planTerrainWalk } from './terrain_walk.js';

const V = (x, y, z) => new T.Vector3(x, y, z);
const up = V(0, 1, 0), right = V(1, 0, 0);
const shoe = { heel: RIG.heel, ball: RIG.ball, ankle: RIG.ankleY, toeTip: 0.073 };
const yawOf = m => Math.atan2(m.elements[8], m.elements[10]);
const turn = angle => new T.Quaternion().setFromAxisAngle(up, angle);

function frame(node) {
  node.updateWorldMatrix(true, false);
  if (!rigidTransform(node.matrixWorld)) throw new RangeError('Passage anchors must use unscaled metre coordinates');
  return node.matrixWorld.clone();
}

// Keep heels and toes on one surface at each end of the crossing. Choose
// the closest comfortable stride that clears both joints, in travel order.
function stepCount(length, joints, scale) {
  let best = Infinity, count;
  for (let n = Math.ceil(length / (0.65 * scale)); n <= Math.ceil(length / (0.37 * scale)); n++) {
    const stride = length / n;
    let cost = Math.abs(stride - 0.55 * scale);
    for (const joint of joints) {
      const lead = joint % stride;
      cost += 8 * (Math.max(0, 0.24 * scale - lead) + Math.max(0, 0.12 * scale - (stride - lead)));
    }
    if (cost < best) { best = cost; count = n + 1; }
  }
  return count;
}

// Read the walkable top once at planning time. The taxi's curved plating
// rises above its sill. The telescoping gangway and end ramps have raised ribs.
function probe(node, basis) {
  node.updateWorldMatrix(true, true);
  // Exclude moving gates, fittings and passengers already on the vessel.
  const meshes = node.userData.anchors?.deck ? node.children.filter(o => o.isMesh) : [node];
  const ray = new T.Raycaster(V(), V(0, -1, 0).transformDirection(basis), 0, 0.16);
  return (x, z) => {
    ray.ray.origin.set(x, 0.08, z).applyMatrix4(basis);
    const hit = ray.intersectObjects(meshes, true)[0];
    if (!hit) throw new RangeError('No walking surface under a planned ferry footstep');
    return 0.08 - hit.distance;
  };
}

function footholds(walk, ferry, deck, bridge, span, scale) {
  const deckTop = probe(ferry, deck);
  const tread = bridge && probe(bridge.node, bridge.basis);
  return walk.gait.holds.map(list => list.map(h => {
    const aboard = h.z >= span, crossing = !aboard && h.z > 0;
    const origin = V(h.x, h.y, h.z);
    const height = aboard ? deckTop(h.x, h.z - span) : 0;
    // At heel strike and toe-off the weight-bearing part changes. Sample
    // across the length of the shoe in the walking direction.
    const pads = [];
    if (crossing) {
      // The sculpted heel and curved toe end a few millimetres inside
      // the rig's rocker pivots (buildShoe in figures.js).
      for (let i = -24; i <= 93; i++) {
        const d = 0.002 * i * scale;
        // A strip may just catch the inside edge of a turned-out shoe.
        let surface = -Infinity;
        for (const across of [-0.03 * scale, 0, 0.03 * scale]) {
          const along = Math.cos(h.yaw) * d - Math.sin(h.yaw) * across;
          const u = clamp(h.z / span + along / bridge.length, 0.0001, 0.9999);
          surface = Math.max(surface, tread(h.x + across, u * bridge.size));
        }
        const toe = clamp((d / scale - RIG.ball - 0.048) / 0.02);
        const arch = d > 0 && d < 0.067 * scale ? 0.006 : 0;
        pads.push({ d, y: surface - scale * (arch + 0.005 * toe * toe) });
      }
    }
    const rotation = turn(h.yaw).multiply(new T.Quaternion().setFromAxisAngle(right, -h.tilt)).multiply(turn(-h.yaw));
    return { h, origin, rotation, aboard, crossing, height, pads };
  }));
}

// Change frames around the fixed foothold, preserving the gait's heel,
// ball and toe pivots. Blend the two frames only while this foot is free.
function placeFoot(foot, list, t, frames, span, scale) {
  let i = 0;
  while (i + 1 < list.length && list[i + 1].h.strike <= t) i++;
  const a = list[i], b = list[i + 1];
  const w = t > a.h.off ? glide(a.h.off, b.h.strike, t) : 0;
  function target({ h, origin, rotation, aboard, crossing, height, pads }) {
    const m = aboard ? frames.deck : crossing ? frames.bridge : frames.shore;
    const z = aboard ? h.z - span : crossing ? h.z / span * frames.length : h.z;
    if (crossing) {
      const pitch = foot.pitch - h.tilt, ball = RIG.ball * scale;
      const heel = -RIG.heel * scale, tip = RIG.toe * scale;
      const back = Math.sin(pitch), fore = Math.sin(pitch - foot.toeBend);
      const low = Math.max(heel * back, ball * back + (tip - ball) * Math.max(0, fore));
      for (const { d, y } of pads) {
        height = Math.max(height, y + Math.min(d, ball) * back + Math.max(0, d - ball) * fore - low);
      }
    }
    const q = new T.Quaternion().setFromRotationMatrix(m).multiply(rotation);
    const point = V(h.x, height, z).applyMatrix4(m), level = point.y;
    const ankle = V(...foot.anklePos).sub(origin).applyQuaternion(q).add(point);
    if (!foot.planted) {
      // Keep the sole reference continuous through toe-off and heel strike.
      const [forward, vertical] = ankleOffset(foot.pitch - h.tilt, foot.toeBend, shoe, []);
      const offset = V(0, vertical, forward).multiplyScalar(scale)
        .applyAxisAngle(right, h.tilt).applyAxisAngle(up, h.yaw).applyQuaternion(q);
      point.copy(ankle).sub(offset);
    }
    // The rounded sole turns up just short of the gait's 73 mm toe pivot.
    const toePitch = Math.max(0, foot.pitch - h.tilt - foot.toeBend);
    const toeLift = Math.min(0.003, 0.008 * scale * Math.sin(toePitch));
    ankle.addScaledVector(V(0, 1, 0).transformDirection(m), -toeLift);
    return { point, ankle, q, level };
  }
  const p = target(a);
  if (w > 0) {
    const next = target(b);
    p.point.lerp(next.point, w);
    p.ankle.lerp(next.ankle, w);
    p.q.slerp(next.q, w);
    // Lead with a higher swing over a moving lip. The correction dies
    // away with zero velocity at both contact times.
    if (a.crossing !== b.crossing || a.aboard !== b.aboard) {
      const step = (next.level - p.level) - (b.origin.y - a.origin.y);
      const lift = 4 * w * (1 - w) * (Math.abs(step) + 0.014);
      p.ankle.y += lift;
      p.point.y += lift;
    }
  }
  p.point.toArray(foot.pos);
  p.ankle.toArray(foot.anklePos);
  p.q.multiply(turn(foot.yaw)).multiply(new T.Quaternion().setFromAxisAngle(right, foot.pitch));
  foot.quat = p.q.toArray();
  const angles = new T.Euler().setFromQuaternion(p.q, 'YXZ');
  foot.yaw = angles.y;
  foot.pitch = angles.x;
  foot.roll = angles.z;
}

// When one foot is on the pier and the other rises with the boat, soften
// the knees enough to keep the lower ankle within the two-bone IK reach.
function settle(pose, scale) {
  const { root, hips, feet } = pose;
  const reach = (RIG.thigh + RIG.shin) * scale * 0.996;
  for (const [i, f] of feet.entries()) {
    const hip = V((i ? 1 : -1) * RIG.hipX * scale, 0, 0)
      .applyEuler(new T.Euler(hips.pitch, hips.yaw, hips.roll))
      .add(V(hips.dx, hips.dy, hips.dz)).applyAxisAngle(up, root.yaw);
    const [x, y, z] = f.anklePos;
    const horizontal = (root.x + hip.x - x) ** 2 + (root.z + hip.z - z) ** 2;
    root.y = Math.min(root.y, y + Math.sqrt(Math.max(0, reach * reach - horizontal)) - hip.y);
  }
}

/**
 * Walk between shore and the selected ferry landing. Times are seconds.
 * Berth the vessel before planning. For a side gangway, align the landing
 * with the pier's +Z axis. Without a pier, supply a level quay meeting the
 * sill or lowered ramp tip at its planning position. Update the vessel first
 * each frame and open the relevant gates or lower the ramp for the crossing.
 * Both pose(t) and apply(t) fit the gangway. Only apply(t) poses the figure.
 */
export function planFerryPassage(figure, ferry, {
  direction = 'board', pier = null, depart = 0, arrive, fps = 60, approach = 2.2,
  side = ferry?.userData?.anchors?.ramps ? 'bow' : 'starboard',
  inset = ferry?.userData?.info?.variant === 'denizTaksi' ? 1.1 : 2.2,
} = {}) {
  const anchors = ferry?.userData?.anchors, parent = figure?.root?.parent;
  const stage = parent && parent === ferry ? ferry.parent : parent;
  const end = Boolean(anchors?.ramps), ramp = anchors?.[side + 'Ramp'], tip = anchors?.[side + 'RampTip'];
  const landing = anchors?.[end ? side : side + 'Landing'];
  const quay = pier?.userData?.anchors;
  if (!stage || !figure.applyPose || !anchors?.deck || (!end && !anchors.starboardLanding))
    throw new TypeError('Expected a figure on a stage and a passenger ferry');
  if (pier !== null && (end || !quay?.gangwayHinge || !pier.userData.api?.setGangway))
    throw new TypeError('A ferry pier gangway requires a side landing');
  if (!(end ? ['bow', 'stern'] : ['port', 'starboard']).includes(side) ||
      !['board', 'disembark'].includes(direction)) throw new RangeError('Invalid ferry passage side or direction');
  const board = direction === 'board', scale = figure.dims.scale;
  const duration = arrive - depart;
  const maxInset = end ? Math.abs(landing.position.z) - Math.abs(anchors.deck.position.z) :
    Math.abs(landing.position.x - anchors.deck.position.x);
  if (![depart, arrive, fps, approach, inset, duration * fps].every(Number.isFinite) || duration * fps < 12 || fps <= 0 ||
      approach < 0.45 || (pier && approach > pier.userData.info.depth - 0.25) || inset < 0.45 || inset > maxInset)
    throw new RangeError('Expected valid shore and deck distances and at least 12 frames of walking');

  // In the gait frame, shore ends at z = 0 and the deck starts at z = span.
  const inward = { port: pi / 2, starboard: -pi / 2, bow: pi, stern: 0 }[side];
  const facing = new T.Matrix4().makeRotationY(inward);
  const deck = frame(landing).multiply(facing);
  const shore = pier ? frame(quay.deck) : deck.clone();
  const bearing = shore.clone().invert().multiply(deck);
  if (pier && (Math.abs(bearing.elements[12]) > 0.002 || Math.abs(yawOf(bearing)) > 0.02))
    throw new RangeError('Align the selected landing with the pier gangway');
  const span = end ? Math.abs(tip.position.z) : pier ? bearing.elements[14] : 0;
  const rise = pier ? bearing.elements[13] : 0;
  if (pier && (span < 0.45 || span > 4 || Math.abs(rise) > Math.min(1, 0.4 * span)))
    throw new RangeError('Gangway is out of reach or too steep to walk');
  if (end) shore.multiply(new T.Matrix4().makeTranslation(0, 0, -span));
  const fixedShore = frame(stage).invert().multiply(shore);
  const distance = approach + span + inset;
  if (distance / duration > 1.5) throw new RangeError('Allow enough time to cross at walking speed');
  const bridge = end ? { node: ramp, basis: frame(tip).multiply(facing), size: span, length: span } :
    pier ? { node: quay.gangwayHinge, basis: frame(quay.gangwayHinge),
      size: quay.gangwayTip.position.z, length: Math.hypot(span, rise) } : null;
  const waypoints = [[0, -approach], [0, span + inset]];
  if (!board) waypoints.reverse();
  const first = board ? approach : inset;
  const walk = planTerrainWalk(figure, {
    waypoints, fps, endFrame: duration * fps, lift: 1.25,
    ground: (_, z) => span ? rise * clamp(z / span) : 0,
    steps: stepCount(distance, span ? [first, first + span] : [first], scale),
  });
  const holds = footholds(walk, ferry, deck, bridge, span, scale);
  const gates = anchors.gates?.filter(g => Math.sign(g.position.x) === Math.sign(landing.position.x));
  const rails = pier?.getObjectByName('gangwayRails');

  function supports(t) {
    const local = frame(stage).invert();
    const deck = local.clone().multiply(frame(landing)).multiply(facing);
    const shore = pier ? local.clone().multiply(frame(quay.deck)) : fixedShore;
    const frames = { shore, deck };
    const walking = t >= depart && t <= arrive;
    if (end) {
      if (walking && Math.abs(ramp.rotation.x) > 1e-5) throw new RangeError('Lower the selected ferry ramp');
      frames.bridge = local.multiply(frame(tip)).multiply(facing);
      frames.length = span;
    } else {
      if (walking && (gates.some(g => Math.abs(g.rotation.y) < pi / 2 - 1e-5) ||
          quay?.gates.some(g => Math.abs(g.position.x) < 0.5))) throw new RangeError('Open the boarding gates');
      if (pier) {
        const offset = V().setFromMatrixPosition(deck).applyMatrix4(shore.clone().invert());
        const reach = Math.hypot(offset.x, offset.z), yaw = Math.atan2(offset.x, offset.z);
        const fits = reach >= 0.45 && reach <= 4 && Math.abs(offset.y) <= Math.min(1, 0.4 * reach) && Math.abs(yaw) < 0.2;
        if (!fits && walking) throw new RangeError('The ferry has moved outside the gangway berth');
        if (fits) {
          pier.userData.api.setGangway(reach, pier.userData.info.deckY + offset.y);
          // Small changes of bearing at the berth turn the bed and both rails together.
          quay.gangwayHinge.rotation.set(-Math.atan2(offset.y, reach), yaw, 0, 'YXZ');
          rails.rotation.y = yaw;
          frames.bridge = local.multiply(frame(quay.gangwayHinge));
          frames.length = quay.gangwayTip.position.z;
        }
      }
    }
    return frames;
  }

  function pose(t) {
    if (!Number.isFinite(t)) throw new RangeError('Expected finite time in seconds');
    const frames = supports(t);
    const age = clamp(t - depart, 0, duration);
    const moving = glide(0, 0.55, age) * glide(0, 0.65, duration - age);
    const p = poseIdle(figure, walk.pose(age * fps), 'standing_waiting', t, { amp: 0.7 - 0.6 * moving });
    const r = p.root, { x, y, z } = r;
    // A ship's ramp rides with the deck. On a pier only the outer end
    // moves, and the displacement grows with distance from the hinge.
    const step = clamp((frames.deck.elements[13] - frames.shore.elements[13]) * 4, -0.24, 0.24);
    const w = pier ? clamp(z / span) : glide(Math.max(-approach, step - 0.45), Math.min(inset, step + 0.45), z);
    const point = V(x, 0, z).applyMatrix4(frames.shore)
      .lerp(V(x, 0, z - span).applyMatrix4(frames.deck), w);
    const yaw = yawOf(frames.shore) + w * wrapAngle(yawOf(frames.deck) - yawOf(frames.shore));
    Object.assign(r, { x: point.x, y: point.y + y - rise * w, z: point.z, yaw: r.yaw + yaw });
    p.feet.forEach((f, i) => placeFoot(f, holds[i], age, frames, span, scale));
    settle(p, scale);
    for (const hand of p.hands) {
      V(...hand.pos).sub(V(x, y, z)).applyAxisAngle(up, yaw).add(V(r.x, r.y, r.z)).toArray(hand.pos);
    }
    p.head.pitch += 0.15 * moving * glide(-1.3, -0.2, z) * (1 - glide(span, span + 0.9, z));
    return p;
  }

  function apply(t) {
    const p = pose(t);
    if (figure.root.parent !== stage) stage.add(figure.root);
    return figure.applyPose(p);
  }
  return Object.freeze({ figure, ferry, pier, direction, side, depart, arrive, fps, distance, pose, apply });
}
