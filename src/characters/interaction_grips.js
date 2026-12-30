/**
 * NEngine Interaction Grips — which hand shape meets which handle, and where it touches
 *
 * `gripFor` reads a contract handle and returns `{ frame, shape, grip }` for `planInteraction`.
 * Shapes are fitted to the real radius of the handle and work on both hands: the articulated hand
 * uses the joints and `contact`, the mitt its own parameters and `grasp`.
 */

import * as T from '../core/three.js';
import { clamp } from '../core/math.js';
import { anchorsOf } from '../library/anchors.js';
import { RIG } from './figures.js';
import { fitCylinderGrasp, fitWrapGrasp, fitPinchGrasp, fitSphereGrasp } from './hand_grasp.js';
import { createHandFrame, createHandPose, solveHandFrame } from './hand_model.js';
import { HAND_POSES } from './hand_poses.js';
import { handleFrame, handlePlace } from './interaction.js';

const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const UP = Object.freeze([0, 1, 0]);

// Tip of the mitt for a curl, from the centreline its mesh is bent along.
function mittTip(curl) {
  let y = 0;
  let z = 0;
  const n = 48;
  for (let i = 1; i <= n; i++) {
    const u = clamp(((i - 0.5) / n - 0.42) / 0.58);
    const a = curl * u * u * u * (10 + u * (-15 + 6 * u));
    y -= (Math.sin(a) * RIG.handLength) / n;
    z += (Math.cos(a) * RIG.handLength) / n;
  }
  return [y, z];
}

/** Rise of a pressing finger toward its button: the soft side of the tip meets it. */
const FINGER_RISE = 0.34;

const pressing = (() => {
  const base = HAND_POSES.point;
  const frame = solveHandFrame(Float64Array.from(base.joints), createHandFrame());
  const tip = 1 * 12 + 9;
  const dir = (1 * 3 + 2) * 3;
  const r = 0.0056;
  const soft = [0, -Math.sin(FINGER_RISE), Math.cos(FINGER_RISE)];
  const contact = [0, 1, 2].map((i) => frame.points[tip + i] - frame.dirs[dir + i] * r + soft[i] * r);
  const curl = 0.16;
  const [y, z] = mittTip(curl);
  return Object.freeze({ ...base, curl, cup: 0.18, thumbAbduct: 0.12, thumbOppose: 0.3, contact: Object.freeze(contact), grasp: Object.freeze([0, y + 0.002, z]) });
})();

const open = createHandPose({
  thumb: [-8, 2, 4, 8], index: [-19, 7, 4, 5], middle: [-18, 7, 4, 0], ring: [-18, 7, 4, 3], little: [-17, 7, 4, 7], arch: 2,
  contact: [0, -0.0152, 0.088], grasp: [0, -0.0105, 0.124],
});

const FIST = createHandPose({ thumb: [18, 34.2, 30, 40.7], index: [72, 104, 70], middle: [80, 104, 70], ring: [86, 98, 70], little: [88, 90, 58.9], arch: 16, contact: [0.004, 0.0065, 0.0935], grasp: [0, -0.004, 0.092] });

/** Shapes beyond the pose library: an open hand that pushes, a finger that presses, a fist that knocks. */
export const CONTACT_SHAPES = Object.freeze({ push: Object.freeze({ ...open, curl: 0.06, cup: 0.06, thumbAbduct: 0.35, thumbOppose: 0.05 }), press: pressing, knock: FIST });

const SMALL_KNOB = 0.022; // m, radius that two fingers hold rather than the hand
const cache = new Map();
const fitted = (key, make) => { if (!cache.has(key)) cache.set(key, make()); return cache.get(key); };

const formKey = (figure) => {
  const form = figure?.arms?.[0]?.rig?.form;
  return form ? `${form.girth.toFixed(3)}:${form.taper.toFixed(3)}` : 'default';
};

/** Bar held across the fingers; thin wires and bails are hooked rather than wrapped. */
export const barShape = (radius, scale, figure = null) => fitted(
  `bar/${radius.toFixed(4)}/${scale.toFixed(4)}/${formKey(figure)}`,
  // Approach a moving lever with the thumb clear of the folding index.
  () => fitWrapGrasp(radius, { scale, form: figure?.arms?.[0]?.rig?.form,
    seat: 0.073, thumbSeed: [0, 10, 0, 22] }).shape,
);
/** Knob in the fingers of the whole hand. */
export const knobShape = (radius, scale, figure = null) => fitted(
  `knob/${radius.toFixed(4)}/${scale.toFixed(4)}/${formKey(figure)}`,
  () => fitSphereGrasp({ radius, scale, form: figure?.arms?.[0]?.rig?.form }).shape,
);
/** Pinch on a dial rim, curtain edge, or thin pull: `shape`, and the axes `grip` it was fitted along. */
const pinchFit = (thickness, scale, figure = null) => fitted(
  `pinch/${thickness.toFixed(4)}/${scale.toFixed(4)}/${formKey(figure)}`,
  () => fitPinchGrasp({ thickness: clamp(thickness, 0.004, 0.045), scale, form: figure?.arms?.[0]?.rig?.form }),
);

/** Thumb and forefinger on something small, coming at it along `frame.out`. */
export function pinchAt(figure, frame, thickness) {
  const { shape, grip } = pinchFit(thickness, figure.scale, figure);
  return { frame, shape, grip: { kind: 'pinch', fit: grip } };
}

/** Direction toward the middle of the body for a hand that works against `out`. */
export function medialOf(out, side) {
  return V().crossVectors(V(...UP), V().copy(out).negate()).multiplyScalar(side ? -1 : 1).normalize();
}

/**
 * Hold on handle `index` of an object: levers and rings from above, upright bars with the thumb
 * up, knobs with the palm behind them. `palm` overrides the way the palm faces, `shift` moves the
 * hand along the bar.
 */
export function gripFor(figure, object, index, side, { palm = null, shift = 0, follow = undefined, turns = 0 } = {}) {
  const { out, frame } = handlePlace(figure, object, index);
  const at = handleFrame(object, index, { shift });
  if (frame.kind === 'knob' && frame.radius < SMALL_KNOB) return pinchAt(figure, at, 2 * frame.radius);
  if (frame.kind === 'knob') return { frame: at, shape: knobShape(frame.radius, figure.scale, figure), grip: { kind: 'knob', follow: follow ?? 0.6, roll: turns } };
  const upright = Math.abs(V(...at.along).transformDirection(frame.node.matrixWorld).y) > 0.7;
  const scale = figure.scale * (figure.dims.handScale ?? 1);
  // A ring is drawn by the crooks of the fingers. Leave clearance for its
  // curve and let the thumb close on the fingers outside the loop.
  const shape = frame.kind === 'ring'
    ? fitted(`ring/${frame.radius}/${scale}/${formKey(figure)}`, () =>
      fitCylinderGrasp({ radius: Math.max(0.0058, frame.radius), tilt: 0, scale, form: figure.arms[0].rig.form }).shape)
    : barShape(frame.radius, scale, figure);
  return {
    frame: at, shape,
    grip: { kind: 'bar', follow, palm: palm ?? (upright ? medialOf(out, side).toArray() : [0, -1, 0]) },
  };
}

/** Pinch on a rim, edge or fabric fold. */
export const pinchOn = (figure, frame, thickness = 0.016, extra = {}) => ({
  frame, shape: pinchFit(thickness, figure.scale, figure).shape, grip: { kind: 'edge', thumb: 1, ...extra },
});

/** Open hand on a surface. */
export const palmOn = (frame, extra = {}) => ({ frame, shape: CONTACT_SHAPES.push, grip: { kind: 'palm', pitch: 0.38, ...extra } });
/** Index finger, or the end of the mitt, on a surface. */
export const fingerOn = (frame, extra = {}) => ({ frame, shape: CONTACT_SHAPES.press, grip: { kind: 'finger', rise: FINGER_RISE, follow: 0.5, ...extra } });

/** Hold on the pull of a sliding panel: fingertips in a recessed one, a grip on a bar that stands off. */
export const slideGrip = (figure, object, index, side) => (
  anchorsOf(object).handle[index].kind === 'bar'
    ? gripFor(figure, object, index, side, { follow: 0 })
    : fingerOn(handleFrame(object, index), { rise: 0.16, follow: 0.3 })
);
