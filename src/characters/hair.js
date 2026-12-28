/**
 * Hair, beards and headscarves for plain-headed figures.
 *
 * `dressHair()` replaces the simple hair of `createFigure()` with closed volumes grown from the skull: a scalp whose edge
 * follows the hairline, locks laid along the way the hair is combed, and single parts where the outline needs them
 * (fringe, waves, tail, plait, bun, scarf). Colour sits in the vertices, so each lock differs a little and grey comes
 * lock by lock. Equal options give equal geometry, and `hairFingerprint()` proves it.
 *
 *   const hair = dressHair(K, figure, { model: 'sidePart', color: '#4A3A2E', age: 58, face: 'moustache', seed: 7 });
 *
 * Loose lengths hang from the pose alone: they follow plumb as the head nods or tilts, trail a little as it turns and lie
 * on the back when the head leans back.
 */

import * as T from '../core/three.js';
import { clamp, createDigest, lerp, pi as PI, tau as TAU } from '../core/math.js';
import { steadyVertexColors } from '../core/steady_material.js';
import { RAD, V, createPartBuilder, hash, onSkull, smooth } from './hair_geometry.js';
import { FACE_HAIR, HAIRLINES, HAIR_STYLES, lineOf, partAt } from './hair_styles.js';

const { sin, cos, min, max, abs, floor, ceil, atan2, hypot, acos, tanh } = Math;

/** Names of every mesh and group that belongs to hair, beard or scarf. */
export const HAIR_NAME = /\.hair(\.|$)/;

/**
 * Typical `grey` and `density` at an age. Between 45 and 65 years 74% of people had grey hair, with a mean share of 27%
 * (Panhard et al., 2012, https://doi.org/10.1111/j.1365-2133.2012.11095.x), which sets the value at 55. Hair density fell
 * from 293 to 211 hairs per square centimetre between 35 and 70 years in women (Birch et al., 2001,
 * https://doi.org/10.1046/j.1365-2133.2001.04018.x). The other points are set by eye; people differ widely.
 */
export function hairAtAge(age) {
  if (!(age >= 0 && age <= 120)) throw new RangeError(`hairAtAge: age ${age} is outside 0..120`);
  return { grey: GREY(age), density: DENSITY(age) };
}
const GREY = (age) => (age < 55 ? 0.20 * clamp((age - 30) / 25, 0, 1) : lerp(0.20, 0.90, clamp((age - 55) / 33, 0, 1)));
const DENSITY = (age) => clamp(1 - (0.28 * (age - 35)) / 35, 0.62, 1);

// ── Colour ──────────────────────────────────────────────────────────────────

// Colours are mixed as the eye sees them; in linear light a little grey would already look white
const eye = (hex) => new T.Color(hex).convertLinearToSRGB();

/**
 * Tint of a lock by its number. `grey` is the share of grey hair, stronger at the temples; `roots` colours the first
 * two centimetres, `tips` the ends. With `fine` the strands come from `strandMap()` and the vertices only shade.
 */
function palette({ color, grey, greyTone, roots = null, tips = null, vary = 0.09, seed, fine = false }) {
  const base = eye(color);
  const silver = eye(greyTone);
  const root = roots && eye(roots);
  const tip = tips && eye(tips);
  const o = new T.Color();
  return (id, { along = 0.5, relief = 0.5, temple = 0 } = {}) => {
    o.copy(fine ? silver : base);
    if (!fine && grey > 0) {
      const g = clamp(grey * (1 + 0.7 * temple), 0, 1);
      o.lerp(silver, clamp(g + 3 * (hash(id, seed, 3) - 0.5) * g * (1 - g), 0, 1) * 0.94);
    }
    if (tip) o.lerp(tip, smooth(0.35, 0.95, along) * (0.55 + 0.45 * hash(id, seed, 5)));
    if (root) o.lerp(root, (1 - smooth(0.06, 0.20, along)) * 0.9);
    const k = (1 + (fine ? 0.4 : 1) * vary * 2 * (hash(id, seed, 7) - 0.5)) * lerp(0.70, 1.10, relief);
    o.convertSRGBToLinear();
    return [o.r * k, o.g * k, o.b * k];
  };
}

function dataTexture(data, n, options = {}) {
  const map = new T.DataTexture(data, n, n);
  return Object.assign(map, {
    colorSpace: T.SRGBColorSpace, magFilter: T.LinearFilter, minFilter: T.LinearMipmapLinearFilter, generateMipmaps: true, anisotropy: 8, needsUpdate: true, ...options,
  });
}

/**
 * Grey as it grows: single fine strands mixed into the dark hair along the way it is combed, a soft share on top and
 * more at the temples and sides. Seen from the crown and relative to the silver in the vertices.
 */
function strandMap({ color, grey, greyTone, seed, comb: { from, under = from, part = 0 } }) {
  const n = 512;
  const base = eye(color);
  const silver = eye(greyTone);
  const light = new T.Color(greyTone);
  const o = new T.Color();
  const data = new Uint8Array(n * n * 4);
  const [larger, smaller] = [from, under].map((d) => {
    const pole = V(...d).normalize();
    const X = V(0, 1, 0).addScaledVector(pole, -pole.y).normalize();
    return { pole, X, Y: V().crossVectors(pole, X) };
  });
  const q = V();
  const noise = (x, k) => {
    const i = floor(x);
    const f = x - i;
    return lerp(hash(i, seed, k), hash(i + 1, seed, k), f * f * (3 - 2 * f));
  };
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const dx = ((x + 0.5) / n - 0.5) / 0.215;
      const dz = ((y + 0.5) / n - 0.5) / 0.215;
      const t = min(PI, hypot(dx, dz));
      const phi = atan2(dx, dz);
      q.set(sin(t) * sin(phi), cos(t), sin(t) * cos(phi));
      const { pole, X, Y } = partAt(part)(q) * part > 0 ? smaller : larger;
      const far = acos(clamp(q.dot(pole), -1, 1));
      const a = atan2(q.dot(Y), q.dot(X));
      const bend = 0.05 * sin(5 * far + 2 * a);
      // Strands about 3 mm and 6 mm wide; each fades in and out along its length
      const s1 = noise((a + bend) * 34 + 200, 1);
      const s2 = noise((a + 0.6 * bend) * 17 + 400, 2);
      const run = noise(far * 4 + 40 * hash(floor((a + bend) * 34), seed, 5), 3);
      const side = smooth(0.80, 0.25, q.y) * smooth(155, 80, abs(phi) / RAD);
      const share = grey + (1 - grey) * (0.28 * side * smooth(0, 0.4, grey) - 0.62 * grey * (1 - side)) - 0.10 * grey * smooth(110, 175, abs(phi) / RAD);
      const g = clamp(share + 0.30 * (0.55 * s1 + 0.30 * s2 + 0.15 * run - 0.5) * smooth(0, 0.12, share), 0, 0.86);
      o.copy(base).lerp(silver, g).convertSRGBToLinear();
      o.setRGB(min(1, o.r / light.r), min(1, o.g / light.g), min(1, o.b / light.b)).convertLinearToSRGB();
      data.set([o.r * 255, o.g * 255, o.b * 255, 255], (y * n + x) * 4);
    }
  }
  return dataTexture(data, n);
}

const surface = (name, roughness, map = null) =>
  steadyVertexColors(Object.assign(new T.MeshStandardMaterial({ color: '#FFFFFF', map, vertexColors: true, roughness, metalness: 0 }), { name }));

const plain = new WeakMap();
/** One hair and one plain cloth material for each atelier. */
function plainMaterial(K, kind) {
  if (!plain.has(K)) plain.set(K, {});
  return (plain.get(K)[kind] ??= kind === 'hair' ? surface('hair', 0.70) : surface('headscarf', 0.92));
}

const MOTIFS = ['sprig', 'dot', 'stripe', 'plain'];
/** Printed cotton: a small motif on a plain ground and, with `border`, a line along the edge of the square. */
function scarfMaterial({ ground = '#7A8C92', print = '#D8CDB8', border = null, motif = 'sprig', strength = 0.62 }, seed) {
  if (!MOTIFS.includes(motif)) throw new RangeError(`dressHair: unknown scarf motif '${motif}'`);
  const n = 256;
  const cells = 19;
  const g = eye(ground);
  const p = eye(print);
  const e = eye(border ?? ground);
  const c = new T.Color();
  const data = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const u = (x / n) * cells;
      const v = (y / n) * cells;
      const row = floor(v);
      const su = motif === 'stripe' ? u : u + (row % 2) * 0.5;
      const col = floor(su);
      const dx = su - col - 0.5;
      const dy = v - row - 0.5;
      let w = 0;
      if (motif === 'sprig') w = smooth(0.05, -0.02, hypot(dx, dy) - 0.30 * (0.55 + 0.45 * cos(5 * (atan2(dy, dx) + hash(col, row, seed) * TAU))));
      if (motif === 'dot') w = smooth(0.24, 0.16, hypot(dx, dy));
      if (motif === 'stripe') w = smooth(0.30, 0.22, abs(dx));
      if (motif === 'plain') w = 0.25 * hash(floor(u * 9), floor(v * 9), 1);
      c.copy(g).lerp(p, w * strength);
      const rim = max(abs(x / n - 0.5), abs(y / n - 0.5));
      if (border) c.lerp(e, smooth(0.435, 0.445, rim) * smooth(0.475, 0.465, rim));
      data.set([c.r * 255, c.g * 255, c.b * 255, 255], (y * n + x) * 4);
    }
  }
  return surface('headscarf', 0.92, dataTexture(data, n, { wrapS: T.RepeatWrapping, wrapT: T.RepeatWrapping }));
}

// ── Fitting to the figure ───────────────────────────────────────────────────

/** Tells whether a point of the hair stands out of the hat above it, so that hair can stay under a hat. */
function hatLimit(figure) {
  if (!figure.hat) return null;
  figure.root.updateMatrixWorld(true);
  const inv = figure.head.matrixWorld.clone().invert();
  const shapes = [];
  figure.hat.traverse((o) => {
    if (!o.isMesh || !/\.(cap|crown)$/.test(o.name)) return;
    o.geometry.computeBoundingBox();
    const half = o.geometry.boundingBox.getSize(V()).multiplyScalar(0.5);
    const middle = o.geometry.boundingBox.getCenter(V());
    shapes.push({ half, middle, to: new T.Matrix4().multiplyMatrices(inv, o.matrixWorld).invert() });
  });
  const v = V();
  const within = (p, k) => shapes.some(({ half, middle, to }) => {
    v.copy(p).applyMatrix4(to).sub(middle);
    return hypot(v.x / half.x, v.y / half.y, v.z / half.z) < k;
  });
  return (p, q) => within(onSkull(q), 0.98) && !within(p, 0.95);
}

const TORSO = /\.(garment|torsoUpper|collar\w*|lapel\w*|coatFront\w*|apronStrap)$/;
const CELL = 0.015;
const [X0, Y0, NX, NY] = [-0.24, -0.02, 33, 28];

/**
 * Chest and back of the clothed figure as it stands now: for a grid over the thoracic frame, the foremost and the
 * hindmost point of its clothes. Returns `front(x, y)`, the foremost within 3 cm so that cloth on it lies smoothly, and
 * `back(x, y)`; where there is no cloth both give 0.
 */
function measureTorso(figure) {
  const fore = new Float32Array(NX * NY);
  const hind = new Float32Array(NX * NY);
  figure.root.updateMatrixWorld(true);
  const inv = figure.thoracic.matrixWorld.clone().invert();
  const m = new T.Matrix4();
  const [a, b, c] = [V(), V(), V()];
  figure.root.traverse((o) => {
    if (!o.isMesh || !o.visible || !TORSO.test(o.name)) return;
    const p = o.geometry.attributes.position;
    const index = o.geometry.index.array;
    m.multiplyMatrices(inv, o.matrixWorld);
    for (let t = 0; t < index.length; t += 3) {
      a.fromBufferAttribute(p, index[t]).applyMatrix4(m);
      b.fromBufferAttribute(p, index[t + 1]).applyMatrix4(m);
      c.fromBufferAttribute(p, index[t + 2]).applyMatrix4(m);
      const area = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
      if (abs(area) < 1e-12) continue;
      const i1 = min(NX - 1, floor((max(a.x, b.x, c.x) - X0) / CELL + 1e-4));
      const j1 = min(NY - 1, floor((max(a.y, b.y, c.y) - Y0) / CELL + 1e-4));
      for (let j = max(0, ceil((min(a.y, b.y, c.y) - Y0) / CELL - 1e-4)); j <= j1; j++) {
        for (let i = max(0, ceil((min(a.x, b.x, c.x) - X0) / CELL - 1e-4)); i <= i1; i++) {
          const x = X0 + i * CELL;
          const y = Y0 + j * CELL;
          const u = ((b.x - x) * (c.y - y) - (c.x - x) * (b.y - y)) / area;
          const v = ((c.x - x) * (a.y - y) - (a.x - x) * (c.y - y)) / area;
          if (u < -1e-3 || v < -1e-3 || u + v > 1.001) continue; // the edges belong to both sides
          const z = u * a.z + v * b.z + (1 - u - v) * c.z;
          fore[j * NX + i] = max(fore[j * NX + i], z);
          hind[j * NX + i] = min(hind[j * NX + i], z);
        }
      }
    }
  });
  const read = (grid) => (x, y) => {
    const u = (x - X0) / CELL;
    const v = (y - Y0) / CELL;
    if (!(u >= 0 && v >= 0 && u < NX - 1 && v < NY - 1)) return 0;
    const [i, j] = [floor(u), floor(v)];
    const k = j * NX + i;
    return lerp(lerp(grid[k], grid[k + 1], u - i), lerp(grid[k + NX], grid[k + NX + 1], u - i), v - j);
  };
  const wide = fore.map((z, k) => {
    for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) z = max(z, fore[k + j * NX + i] ?? 0);
    return z;
  });
  return { front: read(wide), back: read(hind) };
}

const _toBack = new T.Matrix4();
const _m = new T.Matrix4();
const _one = V(1, 1, 1);
const _v = V();
/** Matrix of a node in the frame of one of its ancestors, from the joints as they are set now. */
function matrixWithin(node, ancestor, out) {
  out.identity();
  for (let o = node; o && o !== ancestor; o = o.parent) out.premultiply(_m.compose(o.position, o.quaternion, _one));
  return out;
}

const STEP = 0.012;
const LEVELS = 40;
const GIVE_WAY = 0.09; // no more than this; hair pressed further has nowhere to go
/**
 * Lets hair or cloth come to lie on the back: where a bundle of points would sink into the clothes, all its points at
 * that height move backward together, so a lock keeps its thickness. Computed from the pose alone.
 */
function layOnBack(figure, mesh, bundles, torso) {
  const position = mesh.geometry.attributes.position;
  const rest = position.array.slice();
  const count = position.count;
  const names = [...new Set(bundles)];
  const row = Int32Array.from(bundles, (b) => names.indexOf(b) * (LEVELS + 2));
  const push = new Float32Array(names.length * (LEVELS + 2));
  const even = new Float32Array(push.length);
  // Only what hangs below the ears can reach the back
  const top = -0.030 - (mesh.parent === figure.head ? 0 : mesh.parent.position.y);
  let moved = false;
  mesh.userData.nxDynamicGeometry = mesh.userData.nxDynamicVertices = true;
  mesh.frustumCulled = false;
  function lay() {
    matrixWithin(mesh, figure.thoracic, _toBack);
    push.fill(0);
    let most = 0;
    for (let i = 0; i < count; i++) {
      const down = (top - rest[3 * i + 1]) / STEP;
      if (down <= 0) continue;
      _v.fromArray(rest, 3 * i).applyMatrix4(_toBack);
      if (_v.z > -0.02) continue; // hair in front of the shoulders cannot fall behind them
      const deep = _v.z - torso.back(_v.x, _v.y) + 0.003;
      if (deep <= 0 || torso.back(_v.x, _v.y) === 0) continue;
      const k = row[i] + 1 + min(LEVELS - 1, floor(down));
      push[k] = max(push[k], min(deep, GIVE_WAY));
      most = max(most, deep);
    }
    if (most <= 0 && !moved) return;
    moved = most > 0;
    // Each level takes the greatest push within two steps, then the mean of its neighbours: enough everywhere, and smooth
    for (let r = 0; r < names.length; r++) {
      const at = r * (LEVELS + 2);
      for (let k = 0; k < LEVELS + 2; k++) {
        let high = 0;
        for (let q = max(0, k - 2); q <= min(LEVELS + 1, k + 2); q++) high = max(high, push[at + q]);
        even[at + k] = high;
      }
      for (let k = 0; k < LEVELS + 2; k++) push[at + k] = (even[at + max(0, k - 1)] + even[at + k] + even[at + min(LEVELS + 1, k + 1)]) / 3;
    }
    _toBack.invert();
    _v.set(0, 0, -1).transformDirection(_toBack);
    for (let i = 0; i < count; i++) {
      const down = max(0, (top - rest[3 * i + 1]) / STEP + 0.5);
      const k = min(LEVELS, floor(down));
      const w = lerp(push[row[i] + k], push[row[i] + k + 1], min(1, down - k)) * smooth(0, 1.5, down);
      for (let c = 0; c < 3; c++) position.array[3 * i + c] = rest[3 * i + c] + w * _v.getComponent(c);
    }
    position.needsUpdate = true;
  }
  return { rest, lay };
}

const _tilt = new T.Quaternion();
const _turn = new T.Quaternion();
const _down = V();
const _fore = V();

/**
 * Hangs a group of loose hair from the head. Its turn comes from the present pose and from the phase of the air only,
 * so frames may be drawn in any order. `give` is the share of the way to plumb, `most` the largest angle in radians.
 */
function hangLoose(K, figure, at, { give = 0.35, most = 0.10, air = 0.016, turns = [5, 11] }, seed) {
  const group = K.dynamic(figure.head, `${figure.name}.hair.loose`, at.x, at.y, at.z);
  const soft = (v) => most * tanh((give * v) / most);
  let phase = 0;
  function hang() {
    _tilt.identity();
    for (let o = figure.head; o; o = o.parent) _tilt.premultiply(o.quaternion);
    _down.set(0, -1, 0).applyQuaternion(_tilt.invert());
    _turn.copy(figure.cervical.quaternion).multiply(figure.head.quaternion);
    _fore.set(0, 0, 1).applyQuaternion(_turn);
    const gust = air * (sin(turns[0] * phase + seed) + 0.5 * sin(turns[1] * phase + 2.1 * seed));
    group.rotation.set(soft(atan2(-_down.z, -_down.y)) + 0.4 * gust, -0.45 * soft(atan2(_fore.x, _fore.z)), soft(atan2(_down.x, -_down.y)) + gust);
  }
  return { group, hang, setPhase(value) { phase = value; } };
}

const hooked = new WeakSet();
/** Keeps the loose hair hanging after every `figure.applyPose()`. */
function followPose(figure) {
  if (hooked.has(figure)) return;
  hooked.add(figure);
  const applyPose = figure.applyPose;
  figure.applyPose = function applyPoseAndHang(pose) {
    const result = applyPose(pose);
    figure.hair?.settle();
    return result;
  };
}

/**
 * Where the strands of a cut run away from: a direction, and for parted hair a second one with the place of the parting,
 * for the smaller side. Grey is drawn strand by strand along them; curls turn grey one by one. Takes the cut's options.
 */
const WHORL = () => ({ from: [0.09, 0.86, -0.50] });
const PARTED = (usual) => ({ side = usual }) => (side ? { from: [0.95 * side, 0.62, 0.40], under: [0.42 * side, 0.95, 0.25], part: 0.30 * side } : { from: [0, 0.95, 0.20] });
const STRANDS_FROM = Object.freeze({
  crop: WHORL, fade: WHORL, fringe: WHORL, tousled: WHORL,
  sidePart: ({ side = 1 }) => ({ from: [0.96 * side, 0.55, 0.35], under: [0.60 * side, 0.95, 0.25], part: 0.42 * side }),
  thin: ({ side = 1 }) => ({ from: [0.95 * side, 0.60, 0.20] }),
  wavy: ({ side = 1 }) => ({ from: [0.45 * side, 0.72, 0.62] }),
  brushedBack: () => ({ from: [0, 0.42, 0.95] }), receding: () => ({ from: [0, 0.42, 0.95] }),
  crown: () => ({ from: [0, 0.75, 0.66] }),
  underCap: ({ curl }) => (curl ? null : { from: [0, 0.8, 0.6] }),
  bob: PARTED(1), shoulder: PARTED(-1), plait: PARTED(0), pinned: PARTED(0),
  ponytail: () => ({ from: [0, -0.35, 0.93] }), looseBun: () => ({ from: [0, -0.65, 0.74] }),
});

/**
 * Dresses the head of a figure. Put hat, glasses and clothes on first; a later call replaces the hair again.
 *
 * @param {object} K - Atelier instance
 * @param {object} figure - Result of `createFigure()`
 * @param {object} [spec]
 * @param {string} [spec.model] - A key of `HAIR_STYLES`, or 'none'. Its own options (`length`, `volume`, `side`, ...) go here too.
 * @param {string} [spec.color] - Natural colour; `roots` and `tips` colour the ends of dyed or bleached hair
 * @param {number} [spec.age] - Years; sets `grey` and `density` as `hairAtAge()` does, unless they are given
 * @param {number} [spec.grey] - Share of grey hair, 0 to 1, in the tone `greyTone`
 * @param {number} [spec.density] - 1 is full hair, down to 0.4 for thin hair with the skin showing through, up to 1.4
 * @param {string} [spec.face] - A key of `FACE_HAIR`, with `faceOptions`, `beard` (colour) and `beardGrey`
 * @param {object} [spec.scarf] - `{ ground, print, border, motif: 'sprig' | 'dot' | 'stripe' | 'plain' }`
 * @param {string} [spec.band] - Colour of a hair tie
 * @param {object} [spec.hang] - Loose hair: `{ give, most, air, turns }`
 * @returns {object} Also stored as `figure.hair`: `{ model, meshes, triangles, settle(), setAir(phase), restShape(mesh) }`.
 *   `setAir()` moves loose hair in a light breeze; a phase from 0 to 2 pi makes a loop.
 *   Measures drawn torso/garment geometry; call outside `restClothes()` so clothes match the pose.
 */
export function dressHair(K, figure, spec = {}) {
  const {
    model = 'crop', color = '#3A2E26', age = null, greyTone = '#C9C5BD', roots = null, tips = null, vary, face = null, faceOptions = {},
    beard = color, seed = 1, band = '#3B3030', scarf = {}, hang = {}, figure: _setting, ...own
  } = spec;
  if (model !== 'none' && !Object.hasOwn(HAIR_STYLES, model)) throw new RangeError(`dressHair: unknown model '${model}'`);
  if (face && !Object.hasOwn(FACE_HAIR, face)) throw new RangeError(`dressHair: unknown face hair '${face}'`);
  const usual = age === null ? { grey: 0, density: 1 } : hairAtAge(age);
  const { grey = usual.grey, density = usual.density, beardGrey = grey } = own;
  if (!(grey >= 0 && grey <= 1 && beardGrey >= 0 && beardGrey <= 1)) throw new RangeError('dressHair: grey is a share from 0 to 1');
  if (!(density >= 0.4 && density <= 1.4)) throw new RangeError(`dressHair: density ${density} is outside 0.4..1.4`);

  const old = [];
  figure.head.traverse((o) => { if (HAIR_NAME.test(o.name)) old.push(o); });
  for (const joint of [figure.cervical, figure.thoracic]) for (const o of joint.children) if (HAIR_NAME.test(o.name)) old.push(o);
  for (const o of old) o.parent?.remove(o);

  // Dyed roots and tips keep their own colour, so there the grey stays lock by lock
  const comb = grey > 0 && !roots && !tips ? STRANDS_FROM[model]?.(own) : null;
  const fine = Boolean(comb);
  const cloth = model.startsWith('scarf');
  const tint = palette({ color, grey, greyTone, roots, tips, vary, seed, fine });
  const skin = figure.head.children.find((o) => /\.skull$/.test(o.name))?.material.color.toArray() ?? [0.6, 0.4, 0.3];
  const glasses = figure.head.children.some((o) => /\.temple$/.test(o.name));
  const limit = hatLimit(figure);
  const torso = measureTorso(figure);
  // With glasses on, the side hair begins behind the end of their arms
  const behindGlasses = (line) => (glasses ? (phi) => max(line(phi), lerp(0.24, -1, smooth(93, 98, abs(phi)))) : line);
  const h = {
    head: createPartBuilder(), loose: createPartBuilder(), under: createPartBuilder(), face: createPartBuilder(), neck: createPartBuilder(), chest: createPartBuilder(),
    seed, skin, tint, behindGlasses,
    lengthTint: fine ? palette({ color, grey, greyTone, vary, seed }) : tint,
    beardTint: palette({ color: beard, grey: beardGrey, greyTone, vary, seed: seed + 3 }),
    band: new T.Color(band).toArray(),
    body: density === 1 ? 1 : density ** 0.6,
    /** What every scalp shares: the hairline on this head, colour, hat and density. */
    base: (line, lean = 0) => ({ line: behindGlasses(lineOf(HAIRLINES[line], lean)), tint, limit, seed, skin, density }),
    /** Cloth is a little darker along its hem. */
    print: (u, v) => (v > 0.93 ? [0.78, 0.78, 0.78] : [1, 1, 1]),
    chestFront: torso.front,
  };
  if (model !== 'none') HAIR_STYLES[model](h, own);
  if (face) FACE_HAIR[face](h, faceOptions);

  const meshes = [];
  const add = (part, parent, material, suffix) => {
    const m = part.triangles ? part.mesh(K, parent, material(), `${figure.name}.hair${suffix}`) : null;
    if (m) meshes.push(m);
    return m;
  };
  const hair = () => plainMaterial(K, 'hair');
  const printed = cloth ? scarfMaterial(scarf, seed) : null;
  let worn = printed ? () => printed : hair;
  if (fine) {
    h.head.unfold();
    const map = strandMap({ color, grey, greyTone, seed, comb });
    worn = () => surface('hairStrands', 0.70, map);
  }
  add(h.head, figure.head, worn, cloth ? '.scarf' : '');
  add(h.under, figure.head, hair, '.front');
  add(h.face, figure.head, hair, '.beard');
  add(h.neck, figure.cervical, worn, '.wrap');
  add(h.chest, figure.thoracic, worn, '.end');
  let loose = null;
  const resting = new Map(); // meshes that give way on the back, with their shape at rest
  if (h.loose.triangles) {
    const at = V(0, 0.030, -0.020);
    loose = hangLoose(K, figure, at, hang, seed);
    const lengths = add(h.loose, loose.group, cloth ? worn : hair, '.length');
    lengths.geometry.translate(-at.x, -at.y, -at.z);
    resting.set(lengths, layOnBack(figure, lengths, h.loose.bundles, torso));
  }
  if (cloth) resting.set(meshes[0], layOnBack(figure, meshes[0], h.head.bundles, torso));
  figure.hair = {
    model,
    meshes,
    triangles: meshes.reduce((n, m) => n + m.geometry.index.count / 3, 0),
    settle(pitch = 0, roll = 0) {
      loose?.hang();
      // Resolve the back contact at the final angle, including any walking swing.
      if (loose && (pitch || roll)) {
        loose.group.rotation.x += pitch;
        loose.group.rotation.z += roll;
      }
      for (const part of resting.values()) part.lay();
    },
    setAir(phase, pitch = 0, roll = 0) {
      loose?.setPhase(phase);
      this.settle(pitch, roll);
    },
    /** Points of a mesh before hair or cloth gave way anywhere. */
    restShape: (mesh) => resting.get(mesh)?.rest ?? mesh.geometry.attributes.position.array,
  };
  if (resting.size) followPose(figure);
  figure.hair.settle();
  return figure.hair;
}

/**
 * Fingerprint of the shape and colours of a dressed head, 16 hexadecimal digits. It does not depend on the pose or the
 * name of the figure, so a list of fingerprints from before and after a change shows which heads it touched.
 */
export function hairFingerprint(hair) {
  const digest = createDigest();
  for (const m of hair.meshes) {
    digest.mixBytes(m.name.slice(m.name.search(HAIR_NAME)));
    digest.mixArray(hair.restShape(m));
    for (const key of ['color', 'uv']) digest.mixArray(m.geometry.attributes[key].array);
    digest.mixArray(m.geometry.index.array);
    if (m.material.map) digest.mixArray(m.material.map.image.data, 61);
  }
  return digest.hex();
}

export { FACE_HAIR, HAIRLINES, HAIR_EXAMPLES, HAIR_STYLES } from './hair_styles.js';
