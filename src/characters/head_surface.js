/**
 * The dressed head as a surface: skull with hair, beard, scarf, hat and glasses, measured once in the head's own frame.
 *
 * A hand laid on a bare skull sinks into the hair on it. `createHeadSurface()` measures the outermost point in every
 * direction from the middle of the head and evens it out, so that a palm can lie on it without falling between two
 * locks. `layHandOnHead()` writes a resting hand into a pose, `keepHandOffHead()` moves a hand that passes too close.
 *
 *   dressHair(K, figure, { model: 'wavy' });
 *   const surface = createHeadSurface(figure); // after hair, hat and glasses are on
 *   layHandOnHead(figure, surface, pose, 0, { phi: -100, y: 0.05, turn: 60 });
 *   figure.applyPose(pose);
 */

import * as T from '../core/three.js';
import { DEG, clamp, pi as PI } from '../core/math.js';
import { armAngles, wristStrain } from './prop_choreography.js';

// 1.5 degrees round the head and from pole to pole
const COLS = 240;
const ROWS = 120;
const SPREAD = 3;
const PARTS = /\.(skull|cap|crown|band|peak|brim|temple|lensFrame|bridge)$|\.hair(\.(front|scarf|beard|length))?$/;
const HAND_SKIN = [/\.R\.(skin|mitt|thumbMesh)$/, /\.L\.(skin|mitt|thumbMesh)$/];
const FAR = 0.26; // beyond this radius, in head units, no hand can touch the head

function cellOf(x, y, z) {
  const r = Math.hypot(x, y, z) || 1e-9;
  const u = Math.floor(((Math.atan2(x, z) / PI + 1) / 2) * COLS) % COLS;
  const v = Math.min(ROWS - 1, Math.floor((Math.acos(clamp(y / r, -1, 1)) / PI) * ROWS));
  return v * COLS + u;
}

/** Raises `outside` to the triangles of one mesh in every direction they cover. */
function raise(outside, geometry, matrix) {
  const p = geometry.attributes.position;
  const index = geometry.index?.array;
  const count = (index ? index.length : p.count) / 3;
  const v = [new T.Vector3(), new T.Vector3(), new T.Vector3()];
  const q = new T.Vector3();
  for (let t = 0; t < count; t++) {
    for (let k = 0; k < 3; k++) v[k].fromBufferAttribute(p, index ? index[3 * t + k] : 3 * t + k).applyMatrix4(matrix);
    const size = Math.max(v[0].distanceTo(v[1]), v[1].distanceTo(v[2]), v[2].distanceTo(v[0]));
    const n = Math.max(1, Math.ceil(size / 0.0018));
    for (let i = 0; i <= n; i++) {
      for (let j = 0; j <= n - i; j++) {
        q.copy(v[0]).multiplyScalar((n - i - j) / n).addScaledVector(v[1], i / n).addScaledVector(v[2], j / n);
        const c = cellOf(q.x, q.y, q.z);
        outside[c] = Math.max(outside[c], q.length());
      }
    }
  }
}

/** The greatest or the mean value within `n` cells of every cell; near the poles a step round the head is shorter. */
function around(source, n, mean) {
  const out = new Float32Array(source.length);
  for (let v = 0; v < ROWS; v++) {
    const wide = Math.min(COLS / 4, Math.round(n / Math.max(0.08, Math.sin((PI * (v + 0.5)) / ROWS))));
    const step = Math.max(1, Math.floor(wide / n));
    for (let u = 0; u < COLS; u++) {
      let value = 0;
      let weights = 0;
      for (let dv = -n; dv <= n; dv++) {
        const row = clamp(v + dv, 0, ROWS - 1) * COLS;
        for (let du = -wide; du <= wide; du += step) {
          const r = source[row + ((u + du + COLS) % COLS)];
          const w = Math.exp(-2 * ((dv / n) ** 2 + (du / wide) ** 2));
          value = mean ? value + r * w : Math.max(value, r);
          weights += w;
        }
      }
      out[v * COLS + u] = mean ? value / weights : value;
    }
  }
  return out;
}

/**
 * Measures the dressed head of a figure. Call it again when hair, hat or glasses change.
 *
 * @returns {{ radius: Function, at: Function, clearance: Function }}
 *   `radius(x, y, z)`: distance of the outside from the middle of the head in that direction, in head units.
 *   `at(phi, y, point, normal)`: point and outward normal at `phi` degrees round the head (0 the face, positive to the
 *   figure's left, +X) and about `y` metres over its middle, both in the head frame.
 *   `clearance(hand, deepest)`: smallest distance in metres from the skin of hand 0 (right) or 1 (left) to the outside as
 *   the figure stands now, negative inside; `Infinity` when the hand is far away.
 */
export function createHeadSurface(figure) {
  figure.root.updateMatrixWorld(true);
  const toHead = new T.Matrix4().copy(figure.head.matrixWorld).invert();
  const m = new T.Matrix4();
  const outside = new Float32Array(COLS * ROWS);
  let parts = 0;
  figure.head.traverse((o) => {
    if (!o.isMesh || !o.visible || !PARTS.test(o.name)) return;
    raise(outside, o.geometry, m.multiplyMatrices(toHead, o.matrixWorld));
    parts++;
  });
  if (!parts) throw new Error(`createHeadSurface: ${figure.name} has no head to measure`);
  const even = around(around(outside, SPREAD, false), SPREAD + 1, true);
  const skins = [[], []];
  figure.root.traverse((o) => { if (o.isMesh) for (const i of [0, 1]) if (HAND_SKIN[i].test(o.name)) skins[i].push(o); });

  function radius(x, y, z) {
    const r = Math.hypot(x, y, z) || 1e-9;
    const fu = ((Math.atan2(x, z) / PI + 1) / 2) * COLS - 0.5;
    const fv = clamp((Math.acos(clamp(y / r, -1, 1)) / PI) * ROWS - 0.5, 0, ROWS - 1.001);
    const u = Math.floor(fu);
    const v = Math.floor(fv);
    const [a, b] = [fu - u, fv - v];
    const [i, j] = [(u + COLS) % COLS, (u + 1 + COLS) % COLS];
    const row = v * COLS;
    return (even[row + i] * (1 - a) + even[row + j] * a) * (1 - b) + (even[row + COLS + i] * (1 - a) + even[row + COLS + j] * a) * b;
  }

  const [d, t1, t2, e1, e2, p] = Array.from({ length: 6 }, () => new T.Vector3());
  const spot = (out, a, b) => {
    out.copy(d).addScaledVector(t1, a).addScaledVector(t2, b).normalize();
    return out.multiplyScalar(radius(out.x, out.y, out.z));
  };
  function at(phi, y, point, normal = null) {
    const rise = Math.asin(clamp(y / 0.125, -0.98, 0.98));
    d.set(Math.sin(phi * DEG) * Math.cos(rise), Math.sin(rise), Math.cos(phi * DEG) * Math.cos(rise));
    if (normal) {
      t1.set(d.z, 0, -d.x).normalize();
      t2.crossVectors(d, t1).normalize();
      e1.copy(spot(p, 0.06, 0)).sub(spot(e2, -0.06, 0));
      e2.copy(spot(p, 0, 0.06)).sub(spot(normal, 0, -0.06));
      normal.crossVectors(e1, e2).normalize();
      if (normal.dot(d) < 0) normal.negate();
    }
    return point.copy(d).multiplyScalar(radius(d.x, d.y, d.z));
  }

  function clearance(hand, deepest = null) {
    toHead.copy(figure.head.matrixWorld).invert();
    let gap = Infinity;
    for (const skin of skins[hand]) {
      const q = skin.geometry.attributes.position;
      m.multiplyMatrices(toHead, skin.matrixWorld);
      for (let k = 0; k < q.count; k++) {
        p.fromBufferAttribute(q, k).applyMatrix4(m);
        const r = p.length();
        if (r > FAR) continue;
        const g = r - radius(p.x, p.y, p.z);
        if (g < gap) {
          gap = g;
          deepest?.copy(p);
        }
      }
    }
    return gap * figure.scale;
  }
  return { radius, at, clearance };
}

const [_n, _p, _u, _a, _f, _x, _deep, _spot] = Array.from({ length: 8 }, () => new T.Vector3());
const _q = new T.Quaternion();
const _basis = new T.Matrix4();
const _head = new T.Matrix4();
const _angles = { flex: 0, dev: 0, twist: 0, elbow: 0 };
const SWIVELS = Object.freeze([-1.15, -0.92, -0.72, -0.45, -0.2, 0.05, 0.3]);
const TURNS = Object.freeze([-120, -90, -60, -30, 0, 30, 60, 90, 120]);

/** Head frame in the frame of the pose, which is the parent of the figure. */
function headInStage(figure) {
  figure.root.updateMatrixWorld(true);
  _head.copy(figure.head.matrixWorld);
  if (figure.root.parent) _head.premultiply(_basis.copy(figure.root.parent.matrixWorld).invert());
  return _head;
}

/** Clearance of a hand once the pose is on the figure. */
function measure(figure, surface, pose, hand) {
  figure.applyPose(pose);
  figure.root.updateMatrixWorld(true);
  return surface.clearance(hand, _deep);
}

/** Moves a hand along `_n` until its skin is `gap` from the head. */
function settleOn(figure, surface, pose, hand, gap) {
  const h = pose.hands[hand];
  const [x, y, z] = h.pos;
  const left = (out) => {
    h.pos[0] = x + out * _n.x;
    h.pos[1] = y + out * _n.y;
    h.pos[2] = z + out * _n.z;
    return Math.min(measure(figure, surface, pose, hand), 0.1) - gap;
  };
  // A place inside and one outside, then halve the way between them: the clearance of a whole hand has corners
  let inside = 0;
  let outside = 0;
  let now = left(0);
  if (now > 0) for (let k = 0; k < 10 && now > 0; k++) [outside, inside, now] = [inside, inside - now - 0.001, left(inside - now - 0.001)];
  else for (let k = 0; k < 10 && now <= 0; k++) [inside, outside, now] = [outside, outside - now + 0.001, left(outside - now + 0.001)];
  for (let k = 0; k < 7; k++) {
    const middle = (inside + outside) / 2;
    if (left(middle) > 0) outside = middle;
    else inside = middle;
  }
  return left(outside) + gap;
}

/**
 * Lays a hand on the dressed head: palm to the surface, fingers along it, skin `gap` metres off. Writes position, turn,
 * shape and elbow of that hand into `pose` and leaves the figure in it. Move there with a blend of two poses and
 * `keepHandOffHead()` on the way.
 *
 * @param {object} figure
 * @param {object} surface - Result of `createHeadSurface(figure)`
 * @param {object} pose - Changed in place; its `hands[hand].pos` must be an array of its own
 * @param {number} hand - 0 right, 1 left
 * @param {object} spot
 * @param {number} spot.phi - Degrees round the head from the face, positive to the figure's left
 * @param {number} spot.y - Metres over the middle of the head
 * @param {number} [spot.turn] - Where the fingers point on the surface: 0 up, 90 to the back, negative across the face
 * @param {number} [spot.swivel] - Turn of the elbow. Without `turn` or `swivel` the one easiest for the wrist is sought:
 *   do that once while planning and pass the results on for every frame
 * @param {number} [spot.reach] - How far out along the fingers the contact lies from the grip point
 * @returns {{ gap: number, strain: number, turn: number, swivel: number }} `strain` is that of `wristStrain()`: above 1
 *   the wrist is bent further than people can, and a cuff would gape. A `gap` well above the wish means the arm does not
 *   reach.
 */
export function layHandOnHead(figure, surface, pose, hand, { phi, y, turn = null, swivel = null, reach = 0.055, gap = 0.0005, shape = null }) {
  const h = pose.hands[hand];
  const side = hand ? 1 : -1;
  const s = figure.scale;
  figure.applyPose(pose);
  const head = headInStage(figure);
  surface.at(phi, y, _spot, _n);
  _spot.applyMatrix4(head);
  _n.transformDirection(head);
  _u.set(0, 1, 0).transformDirection(head);
  _u.addScaledVector(_n, -_u.dot(_n)).normalize();
  _a.crossVectors(_u, _n).multiplyScalar(side);
  h.quat = [0, 0, 0, 1];
  h.hold = 1;
  if (shape) h.shape = shape;
  const place = (angle, elbow) => {
    _f.copy(_u).multiplyScalar(Math.cos(angle * DEG)).addScaledVector(_a, Math.sin(angle * DEG)).normalize();
    _x.crossVectors(_n, _f); // back of the hand outwards, fingers along _f
    _q.setFromRotationMatrix(_basis.makeBasis(_x, _n, _f)).toArray(h.quat);
    _p.copy(_spot).addScaledVector(_f, -reach * s).addScaledVector(_n, 0.012 * s).toArray(h.pos);
    h.swivel = elbow;
  };
  if (turn === null || swivel === null) {
    let best = Infinity;
    let choice = null;
    for (const angle of turn === null ? TURNS : [turn]) {
      for (const elbow of swivel === null ? SWIVELS : [swivel]) {
        place(angle, elbow);
        figure.applyPose(pose);
        const st = figure.state.hands[hand];
        // An elbow far above the shoulder reads as effort, and an arm that does not reach is no rest at all
        const cost = wristStrain(armAngles(figure, hand, _angles)) + 4 * Math.max(0, (st.elbow.y - st.shoulder.y) / s - 0.10) + (st.residual / 0.004) ** 2;
        if (cost < best) [best, choice] = [cost, [angle, elbow]];
      }
    }
    [turn, swivel] = choice;
  }
  place(turn, swivel);
  const left = settleOn(figure, surface, pose, hand, gap);
  return { gap: left, strain: wristStrain(armAngles(figure, hand, _angles)), turn, swivel };
}

/**
 * Moves a hand outward until its skin is at least `gap` metres off the dressed head; a hand further away stays where it
 * is. For hands on their way to the head or past it. Returns the clearance reached.
 */
export function keepHandOffHead(figure, surface, pose, hand, gap = 0.002) {
  const h = pose.hands[hand];
  let left = measure(figure, surface, pose, hand);
  for (let k = 0; k < 12 && left < gap; k++) {
    _n.copy(_deep).normalize().transformDirection(headInStage(figure));
    for (let c = 0; c < 3; c++) h.pos[c] += (1.05 * (gap - left) + 1e-4) * _n.getComponent(c);
    left = measure(figure, surface, pose, hand);
  }
  return left;
}
