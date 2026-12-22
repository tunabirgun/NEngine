/**
 * NEngine Swept Solids
 *
 * One watertight tube along a curve with a section that changes along the way: cane crooks,
 * pipe stems, turned shafts and natural staffs. The tube is a single closed surface, so wood
 * grain and highlights run through a bend without a joint.
 */

import * as T from '../core/three.js';

const TAU = Math.PI * 2;
const smooth = (u) => u * u * (3 - 2 * u);

/** Points of a circular arc in the XY plane, from angle `a0` to `a1` (radians, +X toward +Y). */
export function arcPoints(cx, cy, r, a0, a1, steps = 12) {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const a = a0 + ((a1 - a0) * i) / steps;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a), 0];
  });
}

/**
 * Sweeps an elliptical section along `points` (`[x, y, z]` in metres).
 *
 *   radii    a number, `[[u, r], ...]` knots over arc length u in [0, 1], or a function of u.
 *            A radius may be `[a, b]`: `a` lies in the plane of the curve, `b` across it
 *   across   axis the `b` radius follows, default +Z (curves drawn in the XY plane)
 *   caps     `[start, end]`: 0 flat, 1 a hemisphere, values between flatten the dome
 *   straight keep the given points as corners instead of rounding a curve through them
 */
export function sweepTube(K, parent, material, { points, radii, across = [0, 0, 1], caps = [0, 0], sides = 18, segments = 0, straight = false }) {
  if (!Array.isArray(points) || points.length < 2) throw new RangeError('sweepTube: at least two points are required');
  const v = points.map((p) => new T.Vector3(p[0], p[1], p[2]));
  let curve;
  if (straight || v.length === 2) {
    curve = new T.CurvePath();
    for (let i = 1; i < v.length; i++) curve.add(new T.LineCurve3(v[i - 1], v[i]));
  } else {
    curve = new T.CatmullRomCurve3(v, false, 'centripetal');
  }
  const length = curve.getLength();
  const rings = segments || Math.max(8, points.length * 4);
  const radiusAt = (u) => {
    let r = radii;
    if (typeof radii === 'function') r = radii(u);
    else if (Array.isArray(radii) && Array.isArray(radii[0])) {
      let i = 1;
      while (i < radii.length - 1 && radii[i][0] < u) i++;
      const [u0, r0] = radii[i - 1], [u1, r1] = radii[i];
      const w = smooth(Math.min(1, Math.max(0, (u - u0) / Math.max(1e-9, u1 - u0))));
      const a = Array.isArray(r0) ? r0 : [r0, r0], b = Array.isArray(r1) ? r1 : [r1, r1];
      r = [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w];
    }
    return Array.isArray(r) ? r : [r, r];
  };

  // Frames carry the `across` axis along by parallel transport, so a bend adds no twist.
  const sections = [];
  const B = new T.Vector3(...across).normalize();
  for (let i = 0; i <= rings; i++) {
    const u = i / rings, at = curve.getPointAt(u), t = curve.getTangentAt(u).normalize();
    B.addScaledVector(t, -B.dot(t)).normalize();
    const [a, b] = radiusAt(u);
    sections.push({ at, t, n: new T.Vector3().crossVectors(B, t).normalize(), b: B.clone(), ra: a, rb: b, s: u * length });
  }
  const dome = (s, bulge, sign) => {
    if (!(bulge > 0)) return [];
    const depth = Math.min(s.ra, s.rb) * bulge, steps = 5;
    return Array.from({ length: steps - 1 }, (_, i) => {
      const a = ((i + 1) / steps) * (Math.PI / 2);
      return { ...s, at: s.at.clone().addScaledVector(s.t, sign * depth * Math.sin(a)), ra: s.ra * Math.cos(a), rb: s.rb * Math.cos(a), s: s.s + sign * depth * Math.sin(a) };
    });
  };
  const first = sections[0], last = sections[rings];
  const all = [...dome(first, caps[0], -1).reverse(), ...sections, ...dome(last, caps[1], 1)];
  const poles = [
    first.at.clone().addScaledVector(first.t, -Math.min(first.ra, first.rb) * caps[0]),
    last.at.clone().addScaledVector(last.t, Math.min(last.ra, last.rb) * caps[1]),
  ];

  const stride = sides + 1;
  const pos = [], uv = [], idx = [];
  for (const s of all) {
    for (let j = 0; j <= sides; j++) {
      const a = (j / sides) * TAU, c = Math.cos(a) * s.ra, d = Math.sin(a) * s.rb;
      pos.push(s.at.x + s.n.x * c + s.b.x * d, s.at.y + s.n.y * c + s.b.y * d, s.at.z + s.n.z * c + s.b.z * d);
      uv.push(s.s, (j / sides) * TAU * Math.max(s.ra, s.rb));
    }
  }
  for (let i = 0; i + 1 < all.length; i++) {
    for (let j = 0; j < sides; j++) {
      const a = i * stride + j, b = a + 1, c = a + stride, d = c + 1;
      idx.push(a, b, c, b, d, c);
    }
  }
  const tail = (all.length - 1) * stride;
  // A flat end gets its own rim, so the edge stays crisp.
  const close = (pole, ring, bulge, front) => {
    let base = ring;
    if (!(bulge > 0)) {
      base = pos.length / 3;
      for (let j = 0; j <= sides; j++) {
        const k = (ring + j) * 3;
        pos.push(pos[k], pos[k + 1], pos[k + 2]);
        uv.push(uv[(ring + j) * 2], uv[(ring + j) * 2 + 1]);
      }
    }
    const centre = pos.length / 3;
    pos.push(pole.x, pole.y, pole.z);
    uv.push(uv[ring * 2], 0);
    for (let j = 0; j < sides; j++) {
      if (front) idx.push(centre, base + j + 1, base + j);
      else idx.push(centre, base + j, base + j + 1);
    }
  };
  close(poles[0], 0, caps[0], true);
  close(poles[1], tail, caps[1], false);

  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  K.ensureOutward(geo);
  geo.computeVertexNormals();
  // Both copies of the seam share one normal.
  const nrm = geo.attributes.normal;
  for (let i = 0; i < all.length; i++) {
    const a = i * stride, b = a + sides;
    const x = nrm.getX(a) + nrm.getX(b), y = nrm.getY(a) + nrm.getY(b), z = nrm.getZ(a) + nrm.getZ(b), l = Math.hypot(x, y, z) || 1;
    nrm.setXYZ(a, x / l, y / l, z / l);
    nrm.setXYZ(b, x / l, y / l, z / l);
  }
  return K.solid(K.mesh(parent, geo, material));
}
