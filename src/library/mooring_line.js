import * as T from '../core/three.js';
import { tau } from '../core/math.js';
import { markDynamic } from './common.js';

const turns = 160, bend = 8, fall = 36, span = 48, sides = 14;
const stations = turns + bend + fall + 3 + span + 1;

// Three green strands and a lighter tracer. U follows the material, so the
// lay travels with a closed hand and slips under an open one.
function cordage(K) {
  const w = 256, h = 64, data = new Uint8Array(w * h * 4);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const u = i / w, strand = tau * (j / h - 2 * u);
      const valley = (0.5 + 0.5 * Math.cos(3 * strand)) ** 4;
      const tracer = (0.5 - 0.5 * Math.cos(strand)) ** 18;
      const light = 1 - 0.44 * valley + 0.07 * Math.sin(27 * strand + tau * 4 * u);
      data.set([(73 + 91 * tracer) * light, (133 + 42 * tracer) * light,
        (80 + 22 * tracer) * light, 255], 4 * (j * w + i));
    }
  }
  const map = new T.DataTexture(data, w, h);
  map.colorSpace = T.SRGBColorSpace;
  map.wrapS = map.wrapT = T.RepeatWrapping;
  map.magFilter = T.LinearFilter;
  map.minFilter = T.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  return K.mat('#ffffff', 0.91, 0, { map });
}

export function sweepMooringLine(K, parent, radius, points) {
  const stations = points.length;
  const geometry = new T.BufferGeometry(), index = [], stride = sides + 1;
  const attribute = (key, size) => {
    const a = new T.BufferAttribute(new Float32Array(stations * stride * size), size);
    geometry.setAttribute(key, a.setUsage(T.DynamicDrawUsage));
    return a;
  };
  const pos = attribute('position', 3), normal = attribute('normal', 3), uv = attribute('uv', 2);
  for (let i = 0; i < stations - 1; i++) {
    for (let j = 0; j < sides; j++) {
      const a = i * stride + j, b = a + stride;
      index.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }
  const end = (stations - 1) * stride;
  for (let j = 1; j < sides - 1; j++) index.push(0, j + 1, j, end, end + j, end + j + 1);
  geometry.setIndex(index);
  const mesh = markDynamic(K.mesh(parent, geometry, cordage(K)));
  mesh.name = 'mooringLine';
  const tangent = K.V(), up = K.V(), across = K.V(), n = K.V();
  const circle = Array.from({ length: stride }, (_, j) => [Math.cos(tau * j / sides), Math.sin(tau * j / sides)]);

  function update() {
    // Transport the first deck normal along the centreline from scratch on every seek.
    up.set(0, 1, 0);
    let length = 0;
    for (let i = 0; i < stations; i++) {
      const p = points[i];
      if (i) length += p.distanceTo(points[i - 1]);
      tangent.subVectors(points[i + 1] || p, points[i - 1] || p).normalize();
      across.crossVectors(tangent, up).normalize();
      up.crossVectors(across, tangent);
      for (let j = 0; j <= sides; j++) {
        const k = i * stride + j;
        n.copy(up).multiplyScalar(circle[j][0]).addScaledVector(across, circle[j][1]);
        normal.setXYZ(k, n.x, n.y, n.z);
        pos.setXYZ(k, p.x + radius * n.x, p.y + radius * n.y, p.z + radius * n.z);
        uv.setXY(k, length / 0.42, j / sides);
      }
    }
    pos.needsUpdate = normal.needsUpdate = uv.needsUpdate = true;
    geometry.computeBoundingSphere();
    if (geometry.boundingBox) geometry.computeBoundingBox();
  }
  return { mesh, update };
}

/** Deck-local running line, from the eye of the coil through both palms to the fairlead. */
export function createMooringLine(K, parent, { radius, scale }) {
  const points = Array.from({ length: stations }, () => K.V());
  const tube = sweepMooringLine(K, parent, radius, points);
  const drop = new T.CubicBezierCurve3(), out = new T.CubicBezierCurve3();
  const a = K.V(), b = K.V(), tangent = K.V();
  const bendRadius = 4 * radius, step = tau / (4 * bend);
  const inner = 0.128, pitch = (2 * radius + 0.016) / tau;
  const spiral = (p, angle) => {
    const r = inner + angle * pitch, theta = angle - 18;
    return p.set(-0.86 + r * Math.cos(theta), radius, 0.51 + r * Math.sin(theta));
  };

  // Match the wound and suspended lengths to the same mark on the rope.
  // The chord sum for the spiral uses the same angular step as the mesh.
  function setBend(angle) {
    const r = inner + angle * pitch, theta = angle - 18;
    spiral(drop.v0, angle);
    tangent.set(pitch * Math.cos(theta) - r * Math.sin(theta), 0,
      pitch * Math.sin(theta) + r * Math.cos(theta)).setLength(bendRadius);
    drop.v0.add(tangent).y += bendRadius;
    drop.v1.copy(drop.v0).y += 0.32 * scale;
  }
  function lengthToGrip(angle) {
    setBend(angle);
    const d = angle / turns;
    let length = turns * Math.hypot(pitch * d, (2 * inner + angle * pitch) * Math.sin(d / 2))
      + bend * 2 * bendRadius * Math.sin(step / 2);
    a.copy(drop.v0);
    for (let j = 1; j <= fall; j++) {
      drop.getPoint(j / fall, b);
      length += a.distanceTo(b);
      a.copy(b);
    }
    return length;
  }

  function update({ contacts, axis, paid, tension }, lead) {
    const left = turns + bend + fall, right = left + 3;
    const clearance = 0.078 * scale;
    points[left + 1].copy(contacts[0]);
    points[left + 2].copy(contacts[1]);
    points[left].copy(contacts[0]).addScaledVector(axis, -clearance);
    points[right].copy(contacts[1]).addScaledVector(axis, clearance);
    drop.v3.copy(points[left]);
    drop.v2.copy(drop.v3).addScaledVector(axis, -0.26 * scale);
    let lo = 0, hi = 4 * tau;
    for (let j = 0; j < 18; j++) {
      const angle = (lo + hi) / 2;
      if (lengthToGrip(angle) < paid - clearance) lo = angle;
      else hi = angle;
    }
    const angle = (lo + hi) / 2;
    setBend(angle);
    for (let j = 0; j <= turns; j++) spiral(points[j], angle * j / turns);
    // Lift the running turn off the deck on a quarter circle before it
    // bends toward the hands. This keeps the inner surface from folding.
    for (let j = 1; j < bend; j++) {
      const p = points[turns + j].copy(points[turns]).addScaledVector(tangent, Math.sin(step * j));
      p.y += bendRadius * (1 - Math.cos(step * j));
    }
    for (let j = 0; j < fall; j++) drop.getPoint(j / fall, points[turns + bend + j]);

    // Keep the first few centimetres tangent to the fist. The slack belly
    // straightens as the shoulders come back and sags again on recovery.
    out.v0.copy(points[right]);
    out.v1.copy(out.v0).addScaledVector(axis, 0.13 * scale);
    out.v2.lerpVectors(out.v0, lead, 0.54);
    out.v2.y = Math.max(radius, out.v2.y - (1 - 0.83 * tension) * 0.24 * out.v0.distanceTo(lead));
    out.v3.copy(lead);
    for (let j = 1; j <= span; j++) out.getPoint(j / span, points[right + j]);
    tube.update();
  }
  return { mesh: tube.mesh, update };
}
