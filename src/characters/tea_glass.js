/**
 * NEngine Tea Glass — the waisted glass, its saucer, spoon and sugar, and the tea inside
 *
 * The tea is a closed mesh cut by a level plane whatever the glass does: its height follows from
 * the volume and the tilt, so a sip needs a small tilt from a full glass and a large one from a
 * nearly empty one. `teaTiltFor(volume)` gives that tilt, `teaVolumeAt` and `teaLevelFor` the rest.
 * It is clear, coloured by the depth of tea in the line of sight (`tea_liquid.js`), so the glass is a thin
 * film and not a refracting body: that would show only what is drawn in the solid pass, without the tea.
 *
 * Proportions were read off an openly licensed close-up (Turkish tea 2015, Wikimedia Commons,
 * CC BY-SA 4.0): rim width 0.72 of the height, waist 0.76 and belly 0.90 of the rim. The height of
 * 80 mm is an assumed common size. SI units; the origin of every piece is on its resting plane.
 */

import * as T from '../core/three.js';
import { clamp, lerp } from '../core/math.js';
import { expose, gripAnchor, uid } from '../library/common.js';
import { tagAnchors } from '../library/anchors.js';
import { clearTea, teaLight, thinGlass } from './tea_liquid.js';

const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);

// Outer wall `[radius, y]`, foot to rim.
const OUTLINE = Object.freeze([[0.0205, 0], [0.0222, 0.004], [0.0252, 0.012], [0.0260, 0.021], [0.0236, 0.034], [0.0218, 0.046], [0.0228, 0.058], [0.0256, 0.070], [0.0288, 0.080]]);
const WALL = 0.0014, FLOOR = 0.0075, STEPS = 40;

/** Measures of the glass in metres; the belly below `belly` is too hot to hold. */
export const TEA_GLASS = Object.freeze({
  height: 0.080, rimRadius: 0.0288, floor: FLOOR, belly: 0.040,
  /** Height of the three-finger hold and the outer radius there. */
  gripY: 0.0665, gripRadius: 0.0246,
});
export const TEA_SAUCER = Object.freeze({ radius: 0.056, well: 0.0045, rimY: 0.0135, holdRadius: 0.049 });
const DISH = [[0.0252, 0.0045], [0.034, 0.0062], [0.0515, 0.0141], [0.056, 0.0147]];
/** Height of the upper face of the saucer at `radius` from its axis; `-Infinity` past the rim. */
export function teaSaucerTop(radius) {
  if (radius > DISH[3][0]) return -Infinity;
  for (let i = 1; i < 4; i++) if (radius < DISH[i][0]) return lerp(DISH[i - 1][1], DISH[i][1], clamp((radius - DISH[i - 1][0]) / (DISH[i][0] - DISH[i - 1][0])));
  return DISH[3][1];
}
const UNDER = [[0.026, 0], [0.034, 0.0022], [0.052, 0.0108], [0.056, 0.0135]];
/** Height of the underside of the saucer at `radius`; `Infinity` past the rim. */
export function teaSaucerUnder(radius) {
  if (radius > UNDER[3][0]) return Infinity;
  if (radius <= UNDER[0][0]) return 0;
  for (let i = 1; i < 4; i++) if (radius < UNDER[i][0]) return lerp(UNDER[i - 1][1], UNDER[i][1], (radius - UNDER[i - 1][0]) / (UNDER[i][0] - UNDER[i - 1][0]));
  return UNDER[3][1];
}
export const TEA_SPOON = Object.freeze({ length: 0.112, bowl: 0.0095, shaft: 0.0016, hold: 0.094 });

// Wall sampled evenly in height through a Catmull-Rom curve, for fast lookup.
const TABLE = (() => {
  const out = new Float64Array(STEPS + 1), P = OUTLINE;
  for (let i = 0; i <= STEPS; i++) {
    const y = (TEA_GLASS.height * i) / STEPS;
    let k = 0;
    while (k < P.length - 2 && y > P[k + 1][1]) k++;
    const a = P[Math.max(0, k - 1)], b = P[k], c = P[k + 1], d = P[Math.min(P.length - 1, k + 2)];
    const h = c[1] - b[1], u = (y - b[1]) / h;
    const m0 = ((c[0] - a[0]) / Math.max(1e-6, c[1] - a[1])) * h, m1 = ((d[0] - b[0]) / Math.max(1e-6, d[1] - b[1])) * h;
    const u2 = u * u, u3 = u2 * u;
    out[i] = (2 * u3 - 3 * u2 + 1) * b[0] + (u3 - 2 * u2 + u) * m0 + (3 * u2 - 2 * u3) * c[0] + (u3 - u2) * m1;
  }
  return out;
})();

/** Outer radius of the glass at height `y`. */
export function teaGlassRadius(y) {
  const x = clamp(y / TEA_GLASS.height) * STEPS, i = Math.min(STEPS - 1, Math.floor(x));
  return TABLE[i] + (TABLE[i + 1] - TABLE[i]) * (x - i);
}
const innerRadius = (y) => teaGlassRadius(y) - WALL;

/** Signed distance from a point of the glass frame to its outer surface; negative inside. */
export function teaGlassDistance(x, y, z) {
  const rad = Math.hypot(x, z), H = TEA_GLASS.height;
  let best = Infinity;
  for (let i = 0; i < STEPS; i++) {
    const r0 = TABLE[i], r1 = TABLE[i + 1], y0 = (H * i) / STEPS, dy = H / STEPS, dr = r1 - r0;
    const u = clamp(((rad - r0) * dr + (y - y0) * dy) / (dr * dr + dy * dy)), d = Math.hypot(rad - r0 - dr * u, y - y0 - dy * u);
    if (d < best) best = d;
  }
  if (y >= 0 && y <= H && rad < teaGlassRadius(y)) return -best;
  // Over the open mouth or under the foot the nearest wall is a ring or the foot disc.
  return y < 0 && rad < TABLE[0] ? -y : best;
}

// ── Tea volume, level and tilt ───────────────────────────────────────────────

const SLICES = 44;

/** Volume in cubic metres under a level plane that crosses the axis at `level`, glass tilted by `tilt`. */
export function teaVolumeAt(level, tilt = 0) {
  const top = TEA_GLASS.height - 0.0005, dy = (top - FLOOR) / SLICES, slope = Math.tan(Math.min(1.54, Math.abs(tilt)));
  let sum = 0;
  for (let i = 0; i < SLICES; i++) {
    const y = FLOOR + (i + 0.5) * dy, R = innerRadius(y);
    if (slope < 1e-4) { if (y < level) sum += Math.PI * R * R; continue; }
    const t = (y - level) / slope;
    if (t <= -R) sum += Math.PI * R * R;
    else if (t < R) sum += R * R * Math.acos(t / R) - t * Math.sqrt(R * R - t * t);
  }
  return sum * dy;
}

/** Height at which the tea surface crosses the axis for a volume and a tilt; the inverse of `teaVolumeAt`. */
export function teaLevelFor(volume, tilt = 0) {
  const slope = Math.tan(Math.min(1.54, Math.abs(tilt)));
  let lo = FLOOR - 0.03 * slope, hi = TEA_GLASS.height + 0.03 * slope;
  for (let k = 0; k < 30; k++) {
    const mid = (lo + hi) / 2;
    if (teaVolumeAt(mid, tilt) < volume) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Brim-full volume of the upright glass, in cubic metres. */
export const TEA_CAPACITY = teaVolumeAt(TEA_GLASS.height, 0);

const TILTS = (() => {
  // Volume left when the surface just touches the lip, against tilt.
  const out = new Float64Array(61), R = TEA_GLASS.rimRadius - WALL;
  for (let i = 0; i <= 60; i++) { const a = (i / 60) * 1.52; out[i] = teaVolumeAt(TEA_GLASS.height - R * Math.tan(a), a); }
  return out;
})();

/** Tilt in radians at which the tea of `volume` cubic metres reaches the lip. */
export function teaTiltFor(volume) {
  let i = 0;
  while (i < 59 && TILTS[i + 1] > volume) i++;
  const u = clamp((TILTS[i] - volume) / Math.max(1e-12, TILTS[i] - TILTS[i + 1]));
  return ((i + u) / 60) * 1.52;
}

// ── Objects ──────────────────────────────────────────────────────────────────

const RINGS = 9, AROUND = 32;

function createTea(K, glass, name, glow) {
  const rows = RINGS + 1, count = AROUND * rows + 2, pos = new Float32Array(count * 3), index = [], foot = count - 2, cap = count - 1;
  for (let j = 0; j < RINGS; j++) for (let i = 0; i < AROUND; i++) {
    const a = j * AROUND + i, b = j * AROUND + ((i + 1) % AROUND), c = a + AROUND, d = b + AROUND;
    index.push(a, c, b, b, c, d);
  }
  for (let i = 0; i < AROUND; i++) { const n = (i + 1) % AROUND, up = RINGS * AROUND; index.push(foot, i, n, cap, up + n, up + i); }
  const geo = new T.BufferGeometry(), attr = new T.BufferAttribute(pos, 3), normals = new T.BufferAttribute(new Float32Array(count * 3), 3);
  geo.setAttribute('position', attr);
  geo.setAttribute('normal', normals);
  geo.setAttribute('uv', new T.BufferAttribute(new Float32Array(count * 2), 2));
  geo.setIndex(index);
  const mesh = new T.Mesh(geo);
  mesh.name = `${name}.tea`;
  Object.assign(mesh.userData, { nxSolid: true, nxNoBake: true, nxDynamic: true, nxDynamicGeometry: true, nxDynamicVertices: true, nxNoCollide: true });
  mesh.frustumCulled = false;
  const liquid = clearTea(mesh, { wall: innerRadius, floor: FLOOR, high: TEA_GLASS.height, glow });
  glass.add(mesh);
  const cosA = Float64Array.from({ length: AROUND }, (_, i) => Math.cos((2 * Math.PI * i) / AROUND)), sinA = Float64Array.from({ length: AROUND }, (_, i) => Math.sin((2 * Math.PI * i) / AROUND));
  const up = V(), turn = new T.Quaternion(), state = { volume: 0, tilt: 0, level: 0, highest: 0 };

  /** Fills the glass to `volume` cubic metres; `orientation` is the glass quaternion in a frame whose +Y is up. */
  function setTea(volume, orientation = null) {
    if (orientation) up.set(0, 1, 0).applyQuaternion(turn.copy(orientation).invert()); else up.set(0, 1, 0);
    const flat = Math.hypot(up.x, up.z), tilt = Math.atan2(flat, up.y), slope = Math.tan(Math.min(1.54, tilt));
    const ex = flat > 1e-6 ? -up.x / flat : 1, ez = flat > 1e-6 ? -up.z / flat : 0, level = teaLevelFor(volume, tilt), brim = TEA_GLASS.height - 0.0004;
    // Where the surface would stand at the lowest side of the lip; past the lip it spills.
    const highest = volume > 0 ? level + innerRadius(TEA_GLASS.height) * slope : 0;
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < AROUND; i++) {
      const along = (cosA[i] * ex + sinA[i] * ez) * slope;
      let lo = FLOOR, hi = brim;
      if (hi - level - innerRadius(hi) * along > 0) {
        for (let k = 0; k < 18; k++) { const y = (lo + hi) / 2; if (y - level - innerRadius(y) * along > 0) hi = y; else lo = y; }
      } else lo = brim;
      const edge = Math.max(FLOOR + 1e-5, lo);
      for (let j = 0; j < rows; j++) {
        const y = FLOOR + ((edge - FLOOR) * j) / RINGS, R = innerRadius(y) - 0.0003, o = (j * AROUND + i) * 3;
        pos[o] = R * cosA[i]; pos[o + 1] = y; pos[o + 2] = R * sinA[i];
      }
      const R = innerRadius(edge) - 0.0003;
      cx += R * cosA[i]; cy += edge; cz += R * sinA[i];
    }
    pos[foot * 3] = 0; pos[foot * 3 + 1] = FLOOR; pos[foot * 3 + 2] = 0;
    pos[cap * 3] = cx / AROUND; pos[cap * 3 + 1] = cy / AROUND; pos[cap * 3 + 2] = cz / AROUND;
    attr.needsUpdate = true;
    geo.computeVertexNormals();
    liquid.setSurface(level, up);
    mesh.visible = volume > 2e-7;
    state.volume = volume; state.tilt = tilt; state.level = level; state.highest = highest;
    return state;
  }
  return { mesh, setTea, state, liquid };
}

const seatAt = (o, at) => { if (at) o.position.set(at[0], at[1], at[2]); return o; };

/**
 * Tea service for one: `{ glass, saucer, spoon, dish, cubes, place }`. Every piece is a separate child of
 * `parent`, so hands can take them apart; `place(x, y, z, yaw)` lays the service out on a surface
 * at `y`. `fill` is the share of the brim-full volume, `sugar` the number of cubes in the dish.
 * `glow` is the light standing in the glass, 1 in sun and about 0.6 in shade; `sun`, a direction toward it,
 * adds the warm patch that the tea throws on the saucer.
 * `hand` is the drinking hand of the guest, 0 right or 1 left; +Z of the service faces the guest.
 */
export function createTeaSet(K, parent, { name = null, fill = 0.84, sugar = 2, at = [0, 0, 0], yaw = 0, hand = 0, glow = 0.8, sun = null } = {}) {
  if (!(fill >= 0 && fill <= 0.95)) throw new RangeError('createTeaSet: fill must be between 0 and 0.95');
  if (!(Number.isInteger(sugar) && sugar >= 0 && sugar <= 2)) throw new RangeError('createTeaSet: sugar must be 0, 1 or 2');
  const id = uid('TeaSet', name), G = TEA_GLASS, S = TEA_SAUCER;

  const glass = K.dynamic(parent, `${id}.glass`);
  const outer = Array.from({ length: 33 }, (_, i) => [teaGlassRadius((G.height * i) / 32), (G.height * i) / 32]);
  const inner = Array.from({ length: 29 }, (_, i) => { const y = G.height - ((G.height - FLOOR) * i) / 28; return [innerRadius(y), y]; });
  const body = K.turnHollow(glass, thinGlass(K), [[0, 0], ...outer], [...inner, [0, FLOOR]], 0, 0, 0, 40);
  body.name = `${id}.glass.body`;
  body.userData.nxNoOcclude = true;
  K.ring(glass, K.mat('#EEF5F3', 0.08, 0.02, { name: 'glassEdge', transparent: true, opacity: 0.5, depthWrite: false }), 0, G.height - 0.0006, 0, G.rimRadius - 0.0007, 0.0008, 36, 6).name = `${id}.glass.rim`;
  // Thick clear foot: an edge of light round its base and where the tea stands on it
  for (const [y, r, t, opacity] of [[0.0011, TABLE[0] - 0.0002, 0.0008, 0.5], [FLOOR - 0.0012, teaGlassRadius(FLOOR - 0.0012) - 0.0004, 0.0005, 0.22]]) {
    K.ring(glass, K.mat('#EEF5F3', 0.08, 0.02, { name: 'glassEdge', transparent: true, opacity, depthWrite: false }), 0, y, 0, r, t, 36, 6).name = `${id}.glass.foot`;
  }
  const tea = createTea(K, glass, `${id}.glass`, glow);
  tea.setTea(fill * TEA_CAPACITY);
  tagAnchors(glass, {
    grips: { node: gripAnchor(K, glass, `${id}.glass.grip`, 0, G.gripY, 0, 'chuck'), y: [0, 1, 0], z: [1, 0, 0], radius: G.gripRadius, length: 0.012, hands: 1, role: 'operate', handPose: 'chuck', name: 'rim' },
    mouthpiece: { at: [0, G.height, -G.rimRadius], y: [0, 1, 0], z: [0, 0, -1], radius: G.rimRadius },
    vessel: { at: [0, G.height, 0], y: [0, 1, 0], z: [0, 0, 1], radius: G.rimRadius - WALL, depth: G.height - FLOOR, capacity: TEA_CAPACITY },
  });
  expose(glass, { setTea: tea.setTea }, {}, { kind: 'tea_glass', rimY: G.height, rimRadius: G.rimRadius, bodyRadius: 0.026, volume: fill * TEA_CAPACITY, tea: tea.state });

  const saucer = K.dynamic(parent, `${id}.saucer`);
  K.lathe(saucer, K.m.porcelain, [[0, 0], [0.026, 0], [0.034, 0.0022], [0.052, 0.0108], [S.radius, S.rimY], [S.radius, S.rimY + 0.0012], [0.0515, S.rimY + 0.0006], [0.034, 0.0062], [0.0252, S.well], [0, S.well]], 0, 0, 0, 40).name = `${id}.saucer.body`;
  const band = K.lathe(saucer, K.m.redLacquer ?? K.mat('#A33125', 0.4, 0, { name: 'saucerBand' }), [[0.0455, 0.0112], [0.0505, 0.0136], [0.0505, 0.0142], [0.0455, 0.0118], [0.0455, 0.0112]], 0, 0, 0, 40);
  band.name = `${id}.saucer.band`;
  tagAnchors(saucer, {
    grips: { node: gripAnchor(K, saucer, `${id}.saucer.grip`, S.holdRadius, 0.0125, 0, 'book_hold'), y: [0, 1, 0], z: [1, 0, 0], radius: 0.0022, length: 0.03, hands: 1, role: 'support', handPose: 'book_hold', name: 'edge' },
  });
  expose(saucer, {}, {}, { kind: 'saucer', well: S.well, radius: S.radius });

  if (sun) teaLight(K, saucer, { sun, top: teaSaucerTop, foot: 0.0225, reach: 0.050, name: `${id}.saucer.light` });

  // The spoon lies along its own +Y: bowl at the origin, end of the handle at `length`.
  const spoon = K.dynamic(parent, `${id}.spoon`), P = TEA_SPOON;
  K.lathe(spoon, K.m.silver, [[0, 0.010], [0.0012, 0.0105], [0.00115, 0.04], [P.shaft, 0.085], [0.0021, 0.106], [0.0012, P.length], [0, P.length]], 0, 0, 0, 14).name = `${id}.spoon.handle`;
  K.egg(spoon, K.m.silver, 0, 0, 0, 0.0082, 0.0125, 0.0026).name = `${id}.spoon.bowl`;
  tagAnchors(spoon, { grips: { node: gripAnchor(K, spoon, `${id}.spoon.grip`, 0, P.hold, 0, 'pinch'), y: [0, 1, 0], z: [0, 0, 1], radius: 0.0019, length: 0.02, hands: 1, role: 'operate', handPose: 'pinch', name: 'handle' } });
  expose(spoon, {}, {}, { kind: 'tea_spoon', length: P.length });

  // Sugar comes in a small footed dish of its own beside the saucer.
  const dish = K.dynamic(parent, `${id}.dish`);
  K.lathe(dish, K.m.porcelain, [[0, 0], [0.018, 0], [0.0185, 0.002], [0.0135, 0.006], [0.0145, 0.011], [0.030, 0.0185], [0.0325, 0.0225], [0.0315, 0.0228], [0.029, 0.0205], [0.018, 0.0165], [0, 0.0165]], 0, 0, 0, 36).name = `${id}.dish.body`;
  expose(dish, {}, {}, { kind: 'sugar_dish', radius: 0.0325, well: 0.0165 });
  dish.visible = sugar > 0;
  const cubes = Array.from({ length: sugar }, (_, i) => {
    const c = K.dynamic(parent, `${id}.sugar.${i}`);
    K.boxOn(c, K.mat('#EFEAE0', 0.92, 0, { name: 'sugar' }), 0, 0, 0, 0.015, 0.015, 0.010).name = `${id}.sugar.${i}.body`;
    tagAnchors(c, { grips: { node: gripAnchor(K, c, `${id}.sugar.${i}.grip`, 0, 0.0115, 0, 'pinch'), y: [1, 0, 0], z: [0, 0, 1], radius: 0.005, length: 0.014, hands: 1, role: 'operate', handPose: 'pinch' } });
    return expose(c, {}, {}, { kind: 'sugar_cube', size: 0.015 });
  });

  /** Places of every piece for a service standing at `(x, y, z)`; +Z of the service faces the guest. */
  function layout(x, y, z, turn = 0) {
    const own = hand ? -1 : 1;
    const q = new T.Quaternion().setFromAxisAngle(V(0, 1, 0), turn), put = (lx, ly, lz, local = null) =>
      Object.freeze({ position: V(lx, ly, lz).applyQuaternion(q).add(V(x, y, z)), quaternion: local ? q.clone().multiply(local) : q.clone() });
    // The sugar dish stands on the side of the drinking hand, the spoon lies on the other.
    // The spoon rests across the slope of the saucer beside the foot of the glass.
    const lie = new T.Quaternion().setFromEuler(new T.Euler(Math.PI / 2 - 0.075, 0, 0, 'YXZ')).premultiply(new T.Quaternion().setFromAxisAngle(V(0, 1, 0), -0.2 * own));
    return Object.freeze({
      saucer: put(0, 0, 0), glass: put(0, S.well, 0), spoon: put(-0.0355 * own, 0.0125, -0.030, lie),
      dish: put(0.116 * own, 0, 0.012),
      cubes: Object.freeze([[0.002, 0.0085, 0.15], [-0.003, -0.0065, -0.2]].map(([dx, dz, a]) => put(0.116 * own + dx * own, 0.0165, 0.012 + dz, new T.Quaternion().setFromAxisAngle(V(0, 1, 0), a * own)))),
    });
  }
  const set = { id, glass, saucer, spoon, dish, cubes, layout, home: null, place };
  function place(x, y, z, turn = 0) {
    const L = layout(x, y, z, turn);
    for (const [o, p] of [[saucer, L.saucer], [glass, L.glass], [spoon, L.spoon], [dish, L.dish], ...cubes.map((c, i) => [c, L.cubes[i]])]) {
      seatAt(o, [p.position.x, p.position.y, p.position.z]).quaternion.copy(p.quaternion);
    }
    set.home = L;
    return set;
  }
  return place(at[0], at[1], at[2], yaw);
}
