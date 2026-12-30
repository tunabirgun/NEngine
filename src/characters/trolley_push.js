import * as T from '../core/three.js';
import { clamp, glide } from '../core/math.js';
import { anchorsOf } from '../library/anchors.js';
import { fitCylinderGrasp, placeGrasp } from './hand_grasp.js';
import { evalCosCruise, planWalk } from './motions.js';
import { rigidTransform } from './support_transfer.js';

/** Push in a straight line on level ground, beginning and ending with articulated hands on the bar.
 * The trolley's construction pose is the origin of travel. Times are in seconds.
 */
export function planTrolleyPush(figure, trolley, { distance, depart, arrive, fps = 60 } = {}) {
  const api = trolley?.userData?.api;
  if (!api?.positionAt || !api.setTravel || !figure?.root?.parent || figure.root.parent !== trolley.parent)
    throw new TypeError('Expected a figure and service trolley on the same stage');
  if (figure.arms?.length !== 2 || !figure.arms.every(arm => arm.rig?.articulated))
    throw new TypeError("A trolley push requires a figure with hands: 'articulated'");
  if (![distance, depart, arrive, fps].every(Number.isFinite) || distance <= 0 || fps <= 0 ||
      (arrive - depart) * fps < 12 || distance / (arrive - depart) > 1.5)
    throw new RangeError('Expected forward travel of at least 12 frames at walking speed');
  trolley.updateMatrix();
  if (!rigidTransform(trolley.matrix) || Math.abs(trolley.matrix.elements[5] - 1) > 1e-6)
    throw new RangeError('The trolley must be upright and unscaled');
  const duration = arrive - depart, cruise = 0.25;
  const frames = anchorsOf(trolley).grips;
  const grips = frames.map(g => new T.Vector3(...g.origin).applyQuaternion(trolley.quaternion));
  // Fit both hands to the rail once. Only the position changes on a straight push.
  trolley.updateWorldMatrix(true, false);
  const fit = fitCylinderGrasp({ radius: frames[0].radius, tilt: 0, figure });
  const holds = frames.map((frame, hand) => placeGrasp({}, fit, frame, figure, { hand }));
  const offset = new T.Vector3(-0.42 * figure.scale, 0, 0).applyQuaternion(trolley.quaternion);
  offset.addScaledVector(grips[0], 0.5).addScaledVector(grips[1], 0.5);
  offset.y = 0;
  const waypoints = [0, distance].map(d => api.positionAt(d, new T.Vector3()).add(offset).toArray());
  const walk = planWalk(figure, { waypoints, startFrame: 0, endFrame: duration * fps, fps, exactPath: true, cruise });
  const travel = t => distance * evalCosCruise((t - depart) / duration, cruise);
  function apply(t) {
    if (!Number.isFinite(t)) throw new RangeError('Expected finite time');
    api.setTravel(travel(t));
    const step = walk.pose(clamp((t - depart) * fps, 0, walk.endFrame));
    // Lean into the first push, straighten to brake, then look back to the load.
    // Keep the fingers planted while the shoulders breathe and the elbows flex.
    const moving = glide(depart - 0.24, depart + duration * 0.15, t) *
      (1 - glide(arrive - duration * 0.2, arrive, t));
    const launch = glide(depart - 0.36, depart + 0.04, t) * (1 - glide(depart + 0.04, depart + duration * 0.32, t));
    const brake = glide(arrive - duration * 0.24, arrive - duration * 0.04, t) *
      (1 - glide(arrive - duration * 0.04, arrive + 0.45, t));
    const idle = 1 - moving;
    step.spine.pitch += 0.05 + 0.04 * moving + 0.045 * launch - 0.035 * brake + idle * 0.009 * Math.sin(1.7 * t);
    step.chestLift += 0.0014 * Math.sin(1.7 * t + 0.5);
    step.hips.dx += idle * 0.008 * Math.sin(1.25 * t);
    step.head.pitch += idle * (0.17 + 0.046 * Math.sin(1.3 * t));
    step.head.yaw += idle * 0.095 * Math.sin(1.14 * t + 0.4);
    for (let i = 0; i < 2; i++) {
      const hand = step.hands[i], a = grips[i];
      hand.pos[0] = trolley.position.x + a.x;
      hand.pos[1] = trolley.position.y + a.y;
      hand.pos[2] = trolley.position.z + a.z;
      hand.shape = holds[i].shape;
      hand.quat = holds[i].quat;
      hand.hold = 1;
      hand.swivel = 0.08;
    }
    return figure.applyPose(step);
  }
  return Object.freeze({ figure, trolley, distance, depart, arrive, fps, travel, apply });
}
