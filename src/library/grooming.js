/**
 * NEngine Grooming
 *
 * Hair scissors of two halves on a pivot and a comb with a handle. `characters.planHaircut()` works with both.
 */

import * as T from '../core/three.js';
import { expose, gripAnchor, markDynamic, seat, uid } from './common.js';
import { tagAnchors } from './anchors.js';

/**
 * Hair scissors. Origin at the pivot, blades along +Z, the halves turn about Y. `length` over all in metres (default
 * 0.165). `api.open(angle)` sets the angle between the blades in radians, 0 closed. `info.rings` are the middles of
 * the rings for finger and thumb in the frame of their own half, `info.half(k, angle)` the turn of a half.
 */
export function createHairScissors(K, parent, opts = {}) {
  const { length = 0.165, ring = 0.0125 } = opts;
  if (!(length >= 0.12 && length <= 0.24)) throw new RangeError('createHairScissors: expected a length of 0.12 to 0.24 m');
  const g = markDynamic(seat(K.anchor(parent, uid('Scissors', opts.name)), opts));
  const { name } = g;
  const steel = opts.steelMat ?? K.mat('#C9CDD0', 0.28, 0.85);
  const blade = 0.42 * length;
  const back = length - blade - ring;
  const wire = 0.0024;
  const halves = [1, -1].map((s, k) => {
    const h = markDynamic(K.anchor(g, `${name}.half.${k}`));
    // Seen from above: the blade with its cutting edge on the middle line, the shank across to the other side.
    const edge = [[0, -0.004], [0, blade], [s * 0.0012, blade - 0.001], [s * 0.0052, 0.45 * blade], [s * 0.0062, 0.006], [s * 0.0045, -0.006], [-s * 0.0010, -0.4 * back], [-s * (0.0105 - 0.001), -back + ring * 0.75], [-s * (0.0105 + 0.0040), -back + ring * 0.75 + 0.002], [-s * 0.0065, -0.4 * back], [-s * 0.0030, -0.008]];
    const [y0, y1] = k ? [-0.0017, -0.0001] : [0.0001, 0.0017];
    const points = s > 0 ? [...edge].reverse() : edge;
    K.extrudePlan(h, steel, points, y0, y1).name = `${name}.half.${k}.blade`;
    const r = K.ring(h, steel, -s * (ring + 0.0035), 0, -back, ring + wire, wire, 22, 8);
    r.name = `${name}.half.${k}.ring`;
    return h;
  });
  K.cylOn(g, steel, 0, -0.0026, 0, 0.0028, 0.0052, 14).name = `${name}.pivot`;
  const turn = (k, angle) => (k ? -0.5 : 0.5) * angle;
  function open(angle) {
    if (!(angle >= 0 && angle < 1.2)) throw new RangeError('scissors: expected an angle of 0 to 1.2 rad');
    halves.forEach((h, k) => { h.rotation.y = turn(k, angle); });
  }
  open(0);
  return expose(g, { open }, {}, {
    kind: 'hair_scissors', length, blade, ring, wire, half: turn,
    rings: Object.freeze([1, -1].map((s) => Object.freeze([-s * (ring + 0.0035), 0, -back]))),
  });
}

/**
 * Comb with a round handle. Origin in the middle of the tips of the teeth, teeth along +Y, the row along X, the
 * handle towards -X. `row` is the length of the row of teeth, `teeth` their length in metres.
 */
export function createComb(K, parent, opts = {}) {
  const { row = 0.105, teeth = 0.020, handle = 0.085, pitch = 0.0034 } = opts;
  if (!(row > 0.04 && row < 0.2) || !(teeth > 0.008 && teeth < 0.05) || !(handle > 0.05)) throw new RangeError('createComb: expected a row of 4 to 20 cm, teeth of 8 to 50 mm and a handle over 5 cm');
  const g = markDynamic(seat(K.anchor(parent, uid('Comb', opts.name)), opts));
  const { name } = g;
  const mat = opts.combMat ?? K.mat('#D9B98A', 0.42, 0.03);
  const spine = 0.011;
  K.box(g, mat, 0, -teeth - spine / 2, 0, row, spine, 0.0036).name = `${name}.spine`;
  const n = Math.max(6, Math.round((row - 0.006) / pitch));
  const pos = [];
  const index = [];
  for (let i = 0; i < n; i++) {
    const x = -0.5 * (row - 0.003) + ((row - 0.003) * i) / (n - 1);
    const first = pos.length / 3;
    for (const [y, w, d] of [[-teeth - 0.001, 0.42 * pitch, 0.0014], [0, 0.10 * pitch, 0.0005]]) for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) pos.push(x + a * w * 0.5, y, b * d);
    for (let k = 0; k < 4; k++) { const m = (k + 1) % 4; index.push(first + k, first + 4 + k, first + m, first + m, first + 4 + k, first + 4 + m); }
    index.push(first, first + 1, first + 2, first, first + 2, first + 3, first + 4, first + 6, first + 5, first + 4, first + 7, first + 6);
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  geo.setIndex(index);
  const flat = geo.toNonIndexed();
  flat.computeVertexNormals();
  K.mesh(g, flat, mat).name = `${name}.teeth`;
  const radius = 0.0055;
  const y = -teeth - spine / 2;
  const rod = K.cyl(g, mat, -row / 2 - handle / 2 + 0.004, y, 0, radius, handle, 14);
  rod.rotation.z = Math.PI / 2;
  rod.name = `${name}.handle`;
  const at = -row / 2 - 0.58 * handle;
  tagAnchors(g, { grips: [{ name: 'handle', node: gripAnchor(K, g, `${name}.grip`, at, y, 0, 'power_16'), y: [1, 0, 0], z: [0, 0, 1], radius, length: 0.05, hands: 1, role: 'operate', handPose: 'power_16' }] });
  return expose(g, {}, {}, { kind: 'comb', row, teeth, spine, handle, grip: Object.freeze([at, y, 0]) });
}

export const GROOMING_CATALOG = Object.freeze({ createHairScissors, createComb });
