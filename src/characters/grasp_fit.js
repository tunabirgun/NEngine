/** Plan-time fitting of the single-hand GRASP types. No history is kept by the solver. */
import { DEG } from '../core/math.js';
import { HAND_FORM, clampHandJoints, createHandFrame, digitGap, handShapeFromJoints, palmGap, solveHandFrame } from './hand_model.js';
import { fitCylinderGrasp, fitPinchGrasp, fitScissorGrasp, fitSphereGrasp, fitTripodGrasp,
  graspCylinder, graspGap, graspSphere, GRASP_CLEARANCE } from './hand_grasp.js';
import { fitDiscGrasp, leastSquares } from './disc_grasp.js';
import { graspType, selectGrasp } from './grasp_types.js';

const unit = a => { const n = Math.hypot(...a); return a.map(v => v / n); };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const add = (a, b, k) => a.map((v, i) => v + b[i] * k);
const dimension = n => {
  if (!Number.isFinite(n) || n <= 0) throw new RangeError('Grasp dimensions must be finite and positive');
  return n;
};

function seedFor(profile, spec, scale, form) {
  const { id, geometry } = profile;
  const flat = geometry === 'prism' || geometry === 'sheet' || geometry === 'key';
  const radius = dimension(spec.radius ?? (spec.diameter ?? profile.aperture) / 2);
  const length = dimension(spec.length ?? profile.length);
  const thickness = dimension(spec.thickness ?? (flat ? radius * 2 : length));
  const width = dimension(spec.width ?? (geometry === 'sheet' ? 0.12 : geometry === 'key' ? 0.04 : id === 24 ? 0.01 : 0.034));
  const opts = { form, scale, radius, half: length / 2 };
  let seed, object;
  if (geometry === 'disk' && id === 24) {
    if (radius / scale > 0.006 && thickness / scale > 0.001 && thickness / scale < 0.04) {
      const coin = fitDiscGrasp({ radius: radius / scale, thickness: thickness / scale });
      seed = { ...coin, grip: Object.freeze({ along: coin.object.axis, palm: Object.freeze(coin.toPalm) }) };
    } else {
      seed = fitPinchGrasp({ ...opts, thickness: 2 * radius, size: [2 * radius, thickness] });
      object = graspCylinder({ center: seed.object.center, axis: seed.grip.along, radius: radius / scale, half: thickness / (2 * scale) });
    }
  } else if (flat) {
    const style = id === 16 ? 'lateral' : [9, 24].includes(id) ? 'precision' : id === 8 ? 'chuck' : 'book';
    const edge = geometry === 'sheet';
    seed = fitPinchGrasp({ ...opts, thickness, style, size: [width, length], edge,
      offset: edge ? Math.max(0, width / 2 - (id === 30 ? 0.046 : id === 18 ? 0.032 : 0.019)) : 0 });
  } else if (id === 21) {
    seed = fitPinchGrasp({ ...opts, thickness: radius * 2, size: [0.025, length], style: 'chuck' });
    object = graspCylinder({ center: seed.object.center, axis: seed.grip.along, radius: radius / scale, half: length / (2 * scale) });
  } else if (geometry === 'pen') {
    seed = fitTripodGrasp({ ...opts, half: Math.max(length / 2, 0.04), tip: spec.tip ?? Math.min(0.034, length / 2) });
  } else if (id === 23) seed = fitScissorGrasp(opts);
  else if (id === 29) {
    seed = fitPinchGrasp({ ...opts, thickness: 2 * radius, style: 'lateral', size: [0.03, length] });
    object = graspCylinder({ center: seed.object.center, axis: seed.grip.along, radius: radius / scale, half: length / (2 * scale) });
  } else if (geometry === 'sphere' || geometry === 'disk') {
    if (profile.kind === 'precision' && id !== 12 && id !== 13) {
      const style = id === 33 ? 'precision' : 'chuck';
      seed = fitPinchGrasp({ ...opts, thickness: Math.min(0.052 * scale, radius * 2), style });
    } else {
      seed = fitSphereGrasp({ ...opts, seat: id === 12 || id === 13 ? 0.099 : id === 28 ? 0.089 : id === 26 ? 0.085 : 0.079 });
    }
    const center = seed.object.center;
    object = geometry === 'sphere' ? graspSphere({ center, radius: radius / scale })
      : graspCylinder({ center, axis: [0, 1, 0], radius: radius / scale, half: thickness / (2 * scale) });
  } else {
    const hook = id === 15 || id === 4;
    seed = fitCylinderGrasp({ ...opts, tilt: id === 5 ? 14 : id === 17 ? -12 : 0,
      thumb: hook ? 'rest' : 'wrap', thumbSeed: hook ? [8, 18, 4, 10] : radius / scale < 0.019 ? [0, 10, 0, 22] : undefined,
      seat: id === 5 ? 0.082 : id === 31 ? 0.093 : undefined, across: id === 31 ? 0.019 : 0 });
  }
  const q = Float64Array.from(seed.shape.joints);
  const set = (d, a, b, c, spread) => {
    if (d === 0) q.set([a * DEG, b * DEG, c * DEG, spread * DEG]);
    else q.set([a * DEG, spread * DEG, b * DEG, c * DEG], d * 4);
  };
  // Free fingers follow their neighbours without being recruited as contacts.
  if ([7, 14, 26, 27, 28, 31, 33].includes(id)) {
    for (let d = 2; d <= 4; d++) if (!profile.active.includes(d))
      set(d, id === 31 ? 10 : 38 + 4 * d, id === 31 ? 16 : 56 + 3 * d, id === 31 ? 10 : 40, 4);
  }
  if (id === 4) set(0, 0, 13, 3, 5);
  if (id === 5) set(0, 0, 16, 10, 14);
  if (id === 15) set(0, 4, 13, 6, 12);
  if (id === 17) set(1, 8, 9, 6, 9);
  if (id === 18 || id === 22 || id === 30) {
    for (let d = 1; d <= 4; d++) set(d, id === 30 ? 36 : 23, id === 22 ? 6 : 18, id === 22 ? 4 : 10, id === 22 ? 0 : d === 4 ? 6 : 2);
  }
  if (id === 19) for (let d = 1; d <= 4; d++) set(d, 31, 56, 44, 2);
  if (id === 21) { set(1, 24, 31, 18, 3); set(3, 56, 44, 29, 1); }
  if (id === 25) set(0, 15, 7, 20, 19);
  if (id === 32) { set(1, 13, 18, 9, 5); set(0, 7, 11, 14, 12); }
  if (id === 33) set(1, 25, 22, 11, 1);
  return { seed, q: clampHandJoints(q), object: object || seed.object };
}

// Solve for the joint angles and for the object's seat together. Keep free
// digits out of the solid, preserve the chosen posture, respect joint limits,
// and penalise contact on a proximal segment for a fingertip hold.
function settle(profile, q, shape, form) {
  const frame = createHandFrame(form);
  const center = shape.center.slice(), object = { ...shape, center };
  const active = profile.active;
  const seed = [...q, ...center], v = seed.slice();
  function residual(x) {
    for (let j = 0; j < 21; j++) q[j] = x[j];
    clampHandJoints(q);
    for (let i = 0; i < 3; i++) center[i] = x[21 + i];
    solveHandFrame(q, frame);
    const e = [];
    for (let j = 0; j < 21; j++) {
      e.push((x[j] - seed[j]) * (j === 20 ? 6 : 1.4), (x[j] - q[j]) * 22);
    }
    for (let i = 21; i < 24; i++) e.push((x[i] - seed[i]) * 170);
    for (let d = 0; d < 5; d++) {
      const gap = graspGap(frame, d, object);
      const loaded = active.includes(d);
      e.push(3200 * Math.min(0, gap - 0.00015));
      if (loaded) {
        e.push(1600 * (gap - GRASP_CLEARANCE));
        if (profile.opposition === 'pad' && profile.id !== 22)
          e.push(260 * Math.max(0, graspGap(frame, d, object, 2) - 0.00065));
      } else e.push(380 * Math.min(0, gap - 0.002));
      for (let i = 0; i < d; i++) e.push(3300 * Math.min(0, digitGap(frame, d, i) - 0.0001));
      e.push(3300 * Math.min(0, palmGap(frame, d, q) - 0.0001));
      if (d) e.push(1.25 * (q[d * 4 + 3] - 0.66 * q[d * 4 + 2]));
    }
    return e;
  }
  leastSquares(residual, v, 48);
  residual(v);
  const gaps = Object.freeze([0, 1, 2, 3, 4].map(d => graspGap(frame, d, object)));
  return { object: Object.freeze({ ...object, center: Object.freeze(center) }), gaps };
}

/** Fit once per object, then place the returned fit on its live anchor each frame. */
export function fitGraspType(type, spec = {}) {
  const scale = dimension(spec.scale ?? ((spec.figure?.scale ?? 1) * (spec.figure?.dims?.handScale ?? 1)));
  const profile = type == null ? selectGrasp({ ...spec, scale }) : graspType(type);
  const form = spec.form ?? spec.figure?.arms?.[0]?.rig?.form ?? HAND_FORM;
  const { seed, q, object: original } = seedFor(profile, spec, scale, form);
  const { object, gaps } = settle(profile, q, original, form);
  const contact = add(object.center, add(seed.shape.contact, seed.object.center, -1), 1);
  const shape = handShapeFromJoints(q, contact, spec);
  let grip = seed.grip;
  if (object.kind === 'cylinder' && original !== seed.object) {
    const along = object.axis;
    const tangent = Math.abs(along[1]) < 0.9 ? [0, 1, 0] : [0, 0, -1];
    grip = Object.freeze({ along, palm: Object.freeze(unit(cross(along, cross(tangent, along)))) });
  }
  return Object.freeze({ profile, shape, object, gaps, grip });
}
