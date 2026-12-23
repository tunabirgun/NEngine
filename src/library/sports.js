/**
 * NEngine Sports
 *
 * A football of twelve dark and twenty light panels, so that its rolling can be seen. `characters.planBallPlay()`
 * plays with it.
 */

import * as T from '../core/three.js';
import { expose, markDynamic, seat, uid } from './common.js';

/**
 * Football. Origin at its centre. `radius` in metres: 0.11 is a full-size ball, 0.10 one for children of about ten.
 */
export function createFootball(K, parent, opts = {}) {
  const { radius = 0.11, colors = ['#EFEAE0', '#33302C'] } = opts;
  if (!(radius >= 0.05 && radius <= 0.16)) throw new RangeError('createFootball: expected a radius of 0.05 to 0.16 m');
  const g = markDynamic(seat(K.anchor(parent, uid('Football', opts.name)), { ...opts, y: opts.y ?? radius }));
  const { name } = g;
  K.egg(g, opts.lightMat ?? K.mat(colors[0], 0.55, 0.02), 0, 0, 0, radius, radius, radius, 32).name = `${name}.ball`;
  // The dark panels are caps over the corners of an icosahedron, a hair above the skin.
  const phi = (1 + Math.sqrt(5)) / 2;
  const corners = [];
  for (const a of [-1, 1]) for (const b of [-phi, phi]) corners.push([0, a, b], [a, b, 0], [b, 0, a]);
  const unit = corners.map((c) => new T.Vector3(...c).normalize());
  const pos = [];
  const index = [];
  const RINGS = 3;
  for (const axis of unit) {
    const near = unit.filter((u) => u !== axis && u.angleTo(axis) < 1.2);
    const x = near[0].clone().addScaledVector(axis, -near[0].dot(axis)).normalize();
    const y = new T.Vector3().crossVectors(axis, x);
    const first = pos.length / 3;
    const put = (tilt, turn, r) => { const v = axis.clone().multiplyScalar(Math.cos(tilt)).addScaledVector(x, Math.sin(tilt) * Math.cos(turn)).addScaledVector(y, Math.sin(tilt) * Math.sin(turn)).multiplyScalar(r); pos.push(v.x, v.y, v.z); };
    const outer = 1.0025 * radius;
    put(0, 0, outer);
    // Ten points round: corners and the middles of the straight sides.
    const size = (k) => (k % 2 ? 0.348 * Math.cos(Math.PI / 5) : 0.348);
    for (let ring = 1; ring <= RINGS; ring++) for (let k = 0; k < 10; k++) put((size(k) * ring) / RINGS, (k * Math.PI) / 5, outer);
    for (let k = 0; k < 10; k++) put(size(k), (k * Math.PI) / 5, 0.985 * radius);
    put(0, 0, 0.985 * radius);
    const last = first + 1 + 10 * (RINGS + 1);
    for (let k = 0; k < 10; k++) {
      const n = (k + 1) % 10;
      index.push(first, first + 1 + k, first + 1 + n);
      for (let ring = 0; ring < RINGS; ring++) {
        const [a, b] = [first + 1 + 10 * ring, first + 1 + 10 * (ring + 1)];
        index.push(a + k, b + k, b + n, a + k, b + n, a + n);
      }
      index.push(last, first + 1 + 10 * RINGS + n, first + 1 + 10 * RINGS + k);
    }
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  geo.setIndex(index);
  geo.computeVertexNormals();
  K.mesh(g, geo, opts.darkMat ?? K.mat(colors[1], 0.6, 0.02)).name = `${name}.panels`;
  return expose(g, {}, {}, { kind: 'football', radius });
}

export const SPORTS_CATALOG = Object.freeze({ createFootball });
