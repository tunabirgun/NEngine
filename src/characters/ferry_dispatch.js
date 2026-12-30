import * as T from '../core/three.js';
import { glide } from '../core/math.js';
import { tagAnchors } from '../library/anchors.js';
import { resolveHandShape } from './figures.js';
import {
  comfortSpin, createHold, createScore, mouthKey, placeKey, poseKey, rootSpace,
} from './prop_choreography.js';

function handheld(K, stage) {
  const radio = K.dynamic(stage, 'MarineRadio');
  const charcoal = K.mat('#243039', .56), rubber = K.mat('#181E23', .83);
  const lamp = K.mat('#D65035', .25, .01, { unique: true, emissive: '#F43A1C', emissiveIntensity: 0 });
  K.roundedBox(radio, charcoal, 0, .009, 0, .052, .154, .047, { radius: .019, segments: 5 });
  K.roundedBox(radio, rubber, 0, -.059, 0, .053, .026, .048, { radius: .009 });
  K.cyl(radio, rubber, -.014, .094, 0, .008, .027, 14);
  K.cyl(radio, rubber, -.014, .171, 0, .0046, .137, 14, .0031);
  K.cyl(radio, charcoal, .011, .092, 0, .008, .02, 16);
  K.roundedBox(radio, rubber, -.026, .034, 0, .007, .029, .017);
  for (let i = 0; i < 6; i++) K.box(radio, rubber, 0, .04 + .005*i, -.0234, .032, .002, .002);
  const led = K.egg(radio, lamp, .015, .071, -.021, .0035, .0035, .0027);
  const mic = K.anchor(radio, 'Microphone', 0, .056, -.024);
  tagAnchors(radio, { grips: { node: radio, y: [0,1,0], z: [-1,0,0], radius: .026, length: .103,
    role: 'operate', hands: 1, handPose: 'handle_grip' } });
  return { radio, mic, led };
}

// TRT Haber, İstanbul Boğazı'nın emekçileri, 00:59 and 01:37–01:45.
// The radio goes in front of the mouth. The free arm opens low toward the
// boarding lane after the exchange, then returns to the worker's side.
export function planFerryDispatch(K, figure, { x = 0, y = 0, z = 0, yaw = 0, hand = 0 } = {}) {
  const stage = figure?.root?.parent;
  if (!stage || !figure.arms?.every(a => a.rig?.articulated)) throw new TypeError('Expected an articulated deck worker');
  if (![x,y,z,yaw].every(Number.isFinite) || ![0,1].includes(hand)) throw new RangeError('Bad dispatch pose');
  const { radio, mic, led } = handheld(K, stage);
  const base = figure.restPose({ x, y, z, yaw }, { posture: 'standing' });
  const s = figure.scale, side = hand ? 1 : -1;
  const space = rootSpace(base, hand), free = rootSpace(base, 1-hand);
  const grip = createHold(figure, hand, radio);
  const yawQ = new T.Quaternion().setFromAxisAngle(K.V(0,1,0), yaw);
  const tilt = (pitch, roll) => new T.Quaternion().setFromEuler(new T.Euler(pitch, 0, roll * side, 'YXZ'));
  const speak = tilt(-.17, .11);
  const target = K.V(side * .079*s, -.071*s, .101*s + .093).sub(mic.position.clone().applyQuaternion(speak));
  const keys = spin => {
    grip.setSpin(spin);
    return [
      placeKey(grip, space.point(.261*s, .982*s, .223*s), tilt(1.14, .086).premultiply(yawQ)),
      mouthKey(grip, { position: target, quaternion: speak }),
    ];
  };
  const best = comfortSpin(figure, base, hand, keys, {
    spins: Array.from({ length: 20 }, (_, i) => i * Math.PI/10), body: true,
  });
  const [ready, call] = keys(best.spin).map(k => ({ ...k, swivel: best.swivel }));
  const from = [null,null];
  from[hand] = ready;
  const score = createScore(figure, base, { from });
  const rest = score.keyOf(1-hand);
  score.prop(radio, 0, { hold: grip });
  score.move(hand, call, { at: .48, duration: 1.04, ahead: .105, out: .047 });
  score.wait(hand, 1.79);
  score.move(hand, ready, { duration: 1.13, ahead: .092, out: .063 });
  const guide = poseKey(free.point(.595*s, 1.024*s, .255*s), free.dir(.91,-.36,.28), free.dir(-.31,-.13,.88),
    { shape: resolveHandShape('relaxed'), swivel: .33 });
  score.move(1-hand, guide, { at: 4.31, duration: .81, ahead: .077 });
  score.wait(1-hand, .92);
  score.move(1-hand, rest, { duration: .88, ahead: .047 });
  score.body('head.yaw', .18*side, .05, .83);
  score.body('head.yaw', .04*side, 1.05, 1.58);
  score.body('head.pitch', .088, .68, 1.57);
  score.body('head.pitch', 0, 3.06, 3.72);
  score.body('head.yaw', -.46*side, 3.62, 4.71);
  score.body('spine.yaw', -.143*side, 3.99, 5.08);
  score.body('hips.dx', -.031*side*s, 4.06, 5.12);
  score.body('hips.dx', 0, 5.91, 6.94);
  score.body('head.yaw', 0, 5.79, 6.71);
  score.body('spine.yaw', 0, 6.01, 6.95);
  score.mark('transmit', 1.63, 1.51);
  score.mark('directPassengers', 4.31, 2.61);
  score.drive(radio, t => {
    led.material.emissiveIntensity = 2.8 * (glide(1.57,1.63,t) - glide(3.14,3.22,t));
  });
  const plan = score.finish('ferryDispatch', { duration: 7.25 });
  const check = t => {
    if (!Number.isFinite(t)) throw new RangeError('Expected finite time');
    return t;
  };
  return { radio, mic, led, duration: plan.duration, events: plan.events,
    pose: t => plan.at(check(t)), apply: t => plan.apply(check(t)) };
}
