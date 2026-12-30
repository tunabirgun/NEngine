import { clamp, glide, lerp } from '../core/math.js';
import { sweepMooringLine } from './mooring_line.js';

// The eye is 2.4 m of line, sampled at 20 mm material intervals. The first
// and last rings meet under the serving where the standing part starts.
const half = 60, step = 0.02, gripMark = 8, tail = 48;
export const eyeRadius = 0.024, gripOffset = gripMark * step;
// At 110 mm the tube bears on the 3:4 flare. Allow 0.5 mm for the chord
// between rings on the inside of the bend.
export const bearingRadius = 0.137 - 0.006 * 0.75 + eyeRadius * 1.25 + 0.0005;

// Start each half with a straight section between the gloves, then a round
// shoulder and a tangent up to the splice. As the ferry takes up the slack,
// the straight section disappears and the arc bears against the post.
function outline(tension, spread) {
  const flat = 0.24 * (1 - tension);
  const radius = lerp(lerp(0.058, 0.122, spread), bearingRadius, tension);
  const length = half * step - flat;
  let lo = Math.PI / 2, hi = Math.PI;
  for (let i = 0; i < 22; i++) {
    const a = (lo + hi) / 2;
    const x = flat + radius * Math.sin(a) + (length - radius * a) * Math.cos(a);
    if (x > 0.016) lo = a;
    else hi = a;
  }
  const depth = radius * (1 - Math.cos(hi)) + (length - radius * hi) * Math.sin(hi);
  return { flat, radius, angle: hi, depth };
}

/** A soft spliced eye and its standing part. All inputs are in mesh-local metres. */
export function createMooringEye(K, parent) {
  const points = Array.from({ length: 2 * half + tail + 1 }, () => K.V());
  const { mesh, update: sweep } = sweepMooringLine(K, parent, eyeRadius, points);
  mesh.name = 'mooringEye';
  const splice = K.anchor(mesh, 'splice');
  const twine = K.mat('#627349', 0.9);
  K.lathe(splice, twine, [[0, -0.008], [0.044, -0.008], [0.043, 0.024],
    [0.029, 0.094], [0.027, 0.119], [0, 0.119]]);
  const binding = K.mat('#bdb375', 0.95);
  for (let i = 0; i < 4; i++) K.cyl(splice, binding, 0, i * 0.007, 0, 0.045, 0.004, 20);
  const grips = [-1, 1].map(side => ({
    node: mesh, name: side < 0 ? 'right' : 'left', origin: [], x: [], y: [], z: [],
    radius: eyeRadius, length: 0.15, handPose: 'handle_grip', closed: false,
  }));
  const up = K.V(0, 1, 0), tangent = K.V(), cross = K.V();

  function update({ center, turn, incline, bow, spread, climb, tension, open, lead, sag }) {
    const { flat, radius, angle, depth } = outline(tension, spread);
    // Integrate a changing slope along the two sides. Bending the eye into
    // a belly this way preserves arc length and the material marks at both fists.
    let previous = 0, y = 0, z = 0;
    for (let i = 0; i <= half; i++) {
      const s = i * step, a = clamp((s - flat) / radius, 0, angle);
      const run = s - flat - radius * a;
      const x = flat + radius * Math.sin(a) + run * Math.cos(a);
      const d = radius * (1 - Math.cos(a)) + run * Math.sin(a);
      const pitch = incline + bow * (1 - (d + previous) / depth) - climb * glide(0.19, 0.46, d);
      y -= (d - previous) * Math.sin(pitch);
      z += (d - previous) * Math.cos(pitch);
      previous = d;
      points[half - i].set(-x, y, z).applyQuaternion(turn).add(center);
      points[half + i].set(x, y, z).applyQuaternion(turn).add(center);
    }
    for (let i = 0; i < 2; i++) {
      const j = half + (i ? gripMark : -gripMark), grip = grips[i];
      points[j].toArray(grip.origin);
      tangent.subVectors(points[j + 1], points[j - 1]).normalize().toArray(grip.y);
      cross.crossVectors(tangent, up).normalize().toArray(grip.x);
      cross.cross(tangent).toArray(grip.z);
      grip.closed = open[i] === 0;
    }

    const end = 2 * half;
    splice.position.lerpVectors(points[0], points[end], 0.5);
    cross.subVectors(points[end], splice.position);
    for (let i = 1; i <= tail; i++) {
      const u = i / tail;
      const p = points[end + i].lerpVectors(splice.position, lead, u);
      p.y -= 4 * sag * u * (1 - u);
      // Merge the two legs gradually under the whipping.
      p.addScaledVector(cross, 1 - glide(0, 0.112, p.distanceTo(splice.position)));
    }
    tangent.subVectors(lead, splice.position);
    tangent.y -= 4 * sag;
    splice.quaternion.setFromUnitVectors(up, tangent.normalize());
    sweep();
  }
  return { mesh, points, grips, splice, update };
}
