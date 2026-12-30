import * as T from '../core/three.js';
import { graspCylinder, graspDistance, graspGap, graspSlab, graspSphere, gripProfile, gripFingerCount, gripScale } from '../characters/hand_grasp.js';
import { selectGrasp } from '../characters/grasp_types.js';
import { withChecked } from './proof.js';

const DIGITS = Object.freeze(['thumb', 'index', 'middle', 'ring', 'little']);

// Bring the live object into the evaluated hand. Reconstructing the object from
// the requested hand pose would make a detached wrist pass this check.
function localGrip(rig, anchor, profile, type) {
  anchor.node.updateWorldMatrix(true, false);
  rig.root.updateWorldMatrix(true, false);
  const m = rig.root.matrixWorld.clone().invert().multiply(anchor.node.matrixWorld);
  const s = m.getMaxScaleOnAxis();
  if (!(s > 0) || Math.abs(m.determinant() / (s * s * s) - 1) > 1e-5)
    throw new RangeError('Grip anchors require a uniform positive scale');
  const mirror = v => { v.x *= -rig.side; return v; };
  const dir = a => mirror(new T.Vector3().fromArray(a).transformDirection(m));
  const p = mirror(new T.Vector3().fromArray(anchor.origin).applyMatrix4(m));
  const radius = anchor.radius * s, length = anchor.length * s;
  const shaft = anchor.kind === 'ring' ? anchor.x : anchor.kind === 'crank' ? anchor.z : anchor.y;
  const y = dir(shaft), x = dir(anchor.x), z = dir(anchor.z);
  let object;
  if (type?.geometry === 'sphere' || profile === 'sphere') object = graspSphere({ center: p.toArray(), radius });
  else if (type && ['prism', 'sheet', 'key'].includes(type.geometry)) {
    const depth = (anchor.width ?? (type.geometry === 'sheet' ? 0.12 : type.id === 16 ? 0.04 : type.id === 24 ? 0.01 : 0.034)) * s;
    if (type.geometry === 'sheet') p.addScaledVector(z, -depth / 2);
    object = graspSlab({ center: p.toArray(), normal: x.toArray(), axis: z.toArray(),
      size: [depth, length, (anchor.thickness ?? 2 * anchor.radius) * s] });
  }
  else if (profile === 'pinch' || profile === 'chuck' || profile === 'book' || profile === 'lateral') {
    const depth = profile === 'book' ? 0.12 * s : profile === 'lateral' ? 0.04 * s : 2 * radius;
    if (profile === 'book') p.addScaledVector(z, -depth / 2);
    object = graspSlab({ center: p.toArray(), normal: x.toArray(), axis: z.toArray(), size: [depth, length, 2 * radius] });
  } else if (profile === 'palm' || profile === 'press') {
    object = graspSlab({ center: p.addScaledVector(z, -0.005 * s).toArray(), normal: z.toArray(), axis: x.toArray(),
      size: [2 * radius, length, 0.01 * s] });
  } else {
    let half = length / 2;
    if (type?.geometry === 'disk') half = (anchor.thickness ?? anchor.length) * s / 2;
    if (profile === 'tripod' || (type?.geometry === 'pen' && type.id !== 21)) {
      // The grip is near one end. Measure the shaft, including the segment
      // supported by the side of the middle finger behind the pinch.
      half = type ? Math.max(half, 0.04 * s) : 0.07 * s;
      p.addScaledVector(y, half - (type ? Math.min(0.034 * s, length / 2) : 0.03 * s));
    }
    object = graspCylinder({ center: p.toArray(), axis: y.toArray(), radius, half });
  }
  return { object, s, x, y, z, p };
}

/** Validate a loaded grip after applyPose. Report gaps in stage metres. */
export function auditObjectGrip({ figure, hand, anchor, profile }) {
  const rig = figure?.arms?.[hand]?.rig;
  if (!rig?.articulated || !anchor?.node || !(anchor.radius > 0 && anchor.length > 0))
    throw new TypeError('Expected an articulated hand and a dimensioned grip anchor');
  const scale = gripScale(anchor, figure);
  const handScale = figure.scale * (figure.dims.handScale ?? 1);
  const type = anchor.graspType != null || anchor.gripShape || anchor.task ? selectGrasp({ ...anchor, scale }) : null;
  profile = type?.name ?? profile ?? gripProfile(anchor, scale);
  const { object, y, p } = localGrip(rig, anchor, profile, type);
  const n = gripFingerCount(anchor, scale, profile);
  const violations = [], gaps = [], v = new T.Vector3();
  let thumbSide = 0;
  // The forward direction in the cross section is independent of wrist roll
  // and of the sign of the shaft axis, including a flipped left-hand hold.
  const forward = new T.Vector3(0, 0, 1).addScaledVector(y, -y.z).normalize();
  if (profile === 'sphere') {
    // A ball has no shaft. The little finger wraps around its side, so use
    // the bisector of the two outer fingers in the palm plane.
    const ray = d => new T.Vector3().fromArray(rig.frame.points, d * 12 + 3).sub(p).setY(0).normalize();
    forward.copy(ray(1)).add(ray(4)).normalize();
  }
  for (let d = 0; d < 5; d++) {
    const gap = graspGap(rig.frame, d, object) * handScale;
    const id = figure.name + '.' + (anchor.name || hand) + '.' + DIGITS[d];
    gaps.push(gap);
    const required = type ? type.active.includes(d) : profile === 'press' ? d === 1 : profile === 'palm' ? false :
      d <= n && (d !== 0 || (profile !== 'hook' && profile !== 'scissor'));
    if (!Number.isFinite(gap) || gap < -0.001 || (required && gap > 0.002)) {
      violations.push({ code: 'GRIP_CONTACT', id, measured: gap, required: [-0.001, required ? 0.002 : null],
        message: id + ' misses or penetrates the object' });
    }
    if (required && (profile === 'wrap' || profile === 'sphere' || (type && type.id <= 3))) {
      const side = v.fromArray(rig.frame.points, d * 12 + 3).sub(p).dot(forward) * (d ? 1 : -1) * handScale;
      if (!(side > 0)) violations.push({ code: 'GRIP_OPPOSITION', id, measured: side,
        required: 0, message: id + ' crosses to the wrong side of the object' });
    }
    if (required && object.kind === 'slab' && profile !== 'press' && profile !== 'palm' && d <= 1) {
      const b = rig.frame.balls, axis = v.fromArray(object.normal);
      let closest = Infinity, side = 0;
      for (let i = (d * 16 + rig.frame.form.from[d]) * 4; i < (d + 1) * 64; i += 4) {
        const a = (b[i] - p.x) * axis.x + (b[i + 1] - p.y) * axis.y + (b[i + 2] - p.z) * axis.z;
        const distance = graspDistance(object, b[i], b[i + 1], b[i + 2]) - b[i + 3];
        if (distance < closest) { closest = distance; side = a; }
      }
      if (d === 0) thumbSide = side;
      else if (!(side * thumbSide < 0)) violations.push({ code: 'GRIP_OPPOSITION', id,
        message: 'Thumb and index must contact opposite faces' });
    }
  }
  if (profile === 'palm' && Math.min(...gaps) > 0.002) violations.push({ code: 'GRIP_CONTACT',
    id: figure.name + '.' + hand, measured: Math.min(...gaps), required: 0.002, message: 'Open hand misses the support' });
  return withChecked({ violations, gaps, profile }, { hands: 1, digits: gaps.length }, { name: 'auditObjectGrip' });
}
