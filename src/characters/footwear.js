/**
 * Shoes and boots on a figure.
 *
 * `wearFootwear()` replaces the plain shoes of `createFigure()` with one of `FOOTWEAR_KINDS`. The shoe is one closed
 * surface, so it bends instead of turning on a hinge: at the ball of the foot with the toes, and a boot follows the shin
 * at the ankle. Both come from the pose alone, so any order of frames gives the same shoe.
 *
 *   wearFootwear(K, figure, { kind: 'derby', color: '#5A3420' });
 *   createFigure(K, stage, { footwear: { kind: 'chelsea', color: '#1E1B1A' } });
 *
 * The ankle of a figure is 96 mm above the ground at 1.77 m body height. A heel can lift the foot by `HEEL_ROOM` below
 * it, so higher heels are worn at that height; the same shoe as a prop (`createFootwear()`) keeps its full heel.
 */

import * as T from '../core/three.js';
import { clamp } from '../core/math.js';
import { LAST_LENGTH, footwearGeometry, footwearKind, footwearMaterials } from '../library/footwear.js';
import { RIG } from './figures.js';

/** Length of the last on a foot and the place of its heel behind the ankle, in rig units. */
export const WORN_LAST = Object.freeze({ length: 0.243, heel: -0.052 });
/** Highest heel a figure can wear, in rig units. */
export const HEEL_ROOM = 0.040;
// A figure rolls over the tip of a flat toe, so a worn toe is lifted less than one on a shelf
const TOE_SPRING = 0.0025;

const SCALE = WORN_LAST.length / LAST_LENGTH;
const ANKLE = Object.freeze({ half: Object.freeze([0.036, 0.040]), rise: 0.024 });
// A boot that is worn over the trousers is wide enough for them, and they lie close to the leg inside it
const OVER_TROUSERS = Object.freeze({ girth: 1.32 });
// Under them it is lower and close to the leg, and the bow is tucked in
const UNDER_TROUSERS = Object.freeze({ height: 0.110, girth: 0.94 });
const DEFAULT_SHOE = /\.(ankleCap|midSole|shoeVamp|bootShaft|foreSole|toeCap)$/;

const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * t * (10 + t * (6 * t - 15));
};

/**
 * Keeps a mesh bent. Every point knows how far it goes with the toes and how far with the shin; points that do neither
 * are never touched. `ankle`: heights between which the shin takes over, or null for a part that ends below it.
 */
function createBend(mesh, ankle) {
  const position = mesh.geometry.attributes.position;
  const normal = mesh.geometry.attributes.normal;
  const [p0, n0] = [position.array.slice(), normal.array.slice()];
  const all = ankle ? new Float32Array(position.count) : null; // for audits: what belongs into the trousers
  const moving = [];
  const toe = [];
  const shin = [];
  for (let i = 0; i < position.count; i++) {
    const y = p0[3 * i + 1];
    // Leather high above the sole creases over a longer way than the sole itself
    const reach = 0.6 * clamp(y + RIG.ankleY, 0, 0.06);
    const a = smooth(-0.018 - reach, 0.004 + reach, p0[3 * i + 2] - RIG.ball);
    const b = ankle ? smooth(ankle[0], ankle[1], y) : 0;
    if (all) all[i] = b;
    if (a <= 0 && b <= 0) continue;
    moving.push(i);
    toe.push(a);
    shin.push(b);
  }
  const [points, toeShare, shinShare] = [Uint32Array.from(moving), Float32Array.from(toe), Float32Array.from(shin)];

  if (all) mesh.geometry.userData.nxShinShare = all;

  /** `up`: angle of the toes; `axis` and `lean`: turn that brings the upright of the foot onto the shin. */
  return (up, ax, az, lean) => {
    const [p, n] = [position.array, normal.array];
    for (let m = 0; m < points.length; m++) {
      const k = 3 * points[m];
      let [x, y, z, nx, ny, nz] = [p0[k], p0[k + 1], p0[k + 2], n0[k], n0[k + 1], n0[k + 2]];
      if (toeShare[m] > 0 && up !== 0) {
        const c = Math.cos(up * toeShare[m]);
        const s = Math.sin(up * toeShare[m]);
        const [h, f] = [y + RIG.ankleY, z - RIG.ball];
        y = h * c + f * s - RIG.ankleY;
        z = f * c - h * s + RIG.ball;
        [ny, nz] = [ny * c + nz * s, nz * c - ny * s];
      }
      if (shinShare[m] > 0 && lean !== 0) {
        // Turn about the level axis (ax, 0, az) through the ankle
        const c = Math.cos(lean * shinShare[m]);
        const s = Math.sin(lean * shinShare[m]);
        const q = (1 - c) * (ax * x + az * z);
        [x, y, z] = [x * c - az * y * s + ax * q, y * c + (az * x - ax * z) * s, z * c + ax * y * s + az * q];
        const r = (1 - c) * (ax * nx + az * nz);
        [nx, ny, nz] = [nx * c - az * ny * s + ax * r, ny * c + (az * nx - ax * nz) * s, nz * c + ax * ny * s + az * r];
      }
      p[k] = x; p[k + 1] = y; p[k + 2] = z;
      n[k] = nx; n[k + 1] = ny; n[k + 2] = nz;
    }
    position.needsUpdate = true;
    normal.needsUpdate = true;
    mesh.geometry.computeBoundingSphere();
    mesh.geometry.boundingBox = null;
  };
}

/** Width of a one-piece trouser leg inside a high boot, as `clothing.js` measures it: 0..1 thigh, 1..2 shin. */
function legCutFor(top) {
  const at = (height) => 2 - height / RIG.shin;
  return Object.freeze({
    at: Float64Array.of(0, 0.20, 0.45, 0.80, 1, at(top + 0.090), at(top + 0.045), at(top + 0.004), at(top - 0.050), at(0.030), 2),
    width: Float64Array.of(0.0820, 0.0890, 0.0900, 0.0800, 0.0735, 0.0715, 0.0610, 0.0440, 0.0380, 0.0230, 0.0180),
  });
}

/** Trouser leg that narrows into a high boot and ends inside it; `top` is the height of the boot above the ankle. */
function tuckTrousers(K, figure, leg, top) {
  const r = 0.074 * (0.94 + 0.06 * figure.build);
  const at = (height) => 0.5 - height / RIG.shin;
  const lathe = K.lathe(figure.body, leg.b.material, [[0, -0.5], [r * 0.86, -0.494], [r * 0.98, -0.34], [r * 0.90, at(top + 0.065)], [0.052, at(top + 0.022)], [0.043, at(top - 0.004)], [0.040, at(top - 0.050)], [0, at(top - 0.054)]], 0, 0, 0, 16);
  leg.b.geometry = lathe.geometry;
  lathe.removeFromParent();
}

/**
 * Puts shoes on a figure and keeps them bent after every `figure.applyPose()`.
 *
 * @param {object} K - Atelier instance
 * @param {object} figure - Result of `createFigure()`
 * @param {object} spec
 * @param {string} spec.kind - One of `FOOTWEAR_KINDS`
 * @param {string} [spec.color] - Leather or cloth of the shoe
 * @param {string} [spec.trim] - Laces and stripes
 * @param {string} [spec.sock] - Colour of what shows between shoe and trousers; without it, that of the trousers
 * @param {number} [spec.segments] - Points round the shoe, see `footwearGeometry()`
 * @param {object} [spec.materials] - Replaces the result of `footwearMaterials()`
 * @returns {object} Also stored as `figure.footwear`: `{ kind, heel, height, over, legCut, meshes }`, lengths in rig units; `over` is true for
 *   boots worn over the trousers, `legCut` the width of a trouser leg in them, `meshes` those of the right and the left foot
 */
export function wearFootwear(K, figure, { kind, color, trim = null, sock = null, segments = 72, materials = null } = {}) {
  const k = footwearKind(kind);
  if (figure.footwear) throw new Error(`wearFootwear: ${figure.name} already wears ${figure.footwear.kind}`);
  const heel = Math.min(k.heel, HEEL_ROOM / SCALE);
  const over = (k.shaft?.[0] ?? 0) > 0.20;
  const measures = { heel, spring: Math.min(k.spring, TOE_SPRING) };
  if (over) measures.shaft = [k.shaft[0], k.shaft[1] * OVER_TROUSERS.girth, k.shaft[2] * OVER_TROUSERS.girth];
  else if (k.shaft) Object.assign(measures, { bow: false, tab: false, shaft: [Math.min(k.shaft[0], UNDER_TROUSERS.height), k.shaft[1] * UNDER_TROUSERS.girth, k.shaft[2] * UNDER_TROUSERS.girth] });
  const foot = k.shaft ? null : { ankle: [0, RIG.ankleY / SCALE, -WORN_LAST.heel / SCALE], half: ANKLE.half.map((h) => h / SCALE), rise: ANKLE.rise / SCALE };
  const m = materials ?? footwearMaterials(K, { kind, ...(color ? { color } : {}), trim });
  const cloth = sock ? K.mat(sock, 0.95, 0, { name: 'sock' }) : figure.legs[0].b.material;

  let height = 0;
  const feet = figure.legs.map((leg) => {
    const old = [];
    leg.end.traverse((o) => { if (o.isMesh && DEFAULT_SHOE.test(o.name)) old.push(o); });
    for (const o of old) o.removeFromParent();
    const side = leg.side > 0 ? 'left' : 'right';
    const made = footwearGeometry({ kind, side, length: WORN_LAST.length, measures, segments, foot });
    height = made.height;
    if (over) tuckTrousers(K, figure, leg, made.height - RIG.ankleY);
    const bends = [];
    const meshes = [];
    for (const [role, geometry] of Object.entries(made.parts)) {
      if (role === 'lining' && !over) continue; // out of sight inside the trousers
      geometry.translate(0, -RIG.ankleY, WORN_LAST.heel);
      const mesh = K.solid(K.mesh(leg.end, geometry, role === 'sock' ? cloth : m[role]));
      mesh.name = `${figure.name}.${side === 'left' ? 'L' : 'R'}.shoe.${role}`;
      Object.assign(mesh.userData, { nxDynamicGeometry: true, nxDynamicVertices: true, nxNoBake: true, nxFootwear: side });
      bends.push(createBend(mesh, k.shaft ? [-0.028, 0.032] : role === 'sock' ? [-0.012, 0.012] : null));
      meshes.push(mesh);
    }
    return { leg, bends, meshes, up: NaN, ax: 0, az: 0, lean: NaN };
  });

  const shin = new T.Vector3();
  const back = new T.Quaternion();
  function bend() {
    for (let i = 0; i < feet.length; i++) {
      const f = feet[i];
      const up = -f.leg.toePivot.rotation.x;
      shin.subVectors(f.leg.mid, f.leg.end.position).applyQuaternion(back.copy(f.leg.end.quaternion).invert()).normalize();
      const level = Math.hypot(shin.x, shin.z);
      const lean = level > 1e-6 ? Math.atan2(level, shin.y) : 0;
      const [ax, az] = lean ? [shin.z / level, -shin.x / level] : [1, 0];
      if (up === f.up && lean === f.lean && ax === f.ax && az === f.az) continue;
      Object.assign(f, { up, ax, az, lean });
      for (let j = 0; j < f.bends.length; j++) f.bends[j](up, ax, az, lean);
    }
  }
  const applyPose = figure.applyPose;
  figure.applyPose = function applyPoseAndBendShoes(pose) {
    const result = applyPose(pose);
    bend();
    return result;
  };
  bend();
  const legCut = over ? legCutFor(height - RIG.ankleY) : null;
  if (legCut) figure.garments?.recutLegs(legCut);
  figure.footwear = Object.freeze({ kind, heel: heel * SCALE, height, over, legCut, meshes: Object.freeze(feet.map((f) => Object.freeze(f.meshes))) });
  return figure.footwear;
}
