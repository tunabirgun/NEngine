/** Street furniture and a small travelling case. Dimensions are in metres. */
import { expose, seat, solidBox, uid } from './common.js';
import { tagAnchors } from './anchors.js';
import { bodySpec } from './bodies.js';
import { defineVariants, designRow } from './physical.js';
import { barProfile, moulding, plate, rectPath, starPath } from './joinery.js';
import { tagFurniture, tagProp, tagSurface } from '../validation/spatial_tags.js';

const SIGNS = [-1, 1];
const HALF_PI = Math.PI / 2;
const bevel = (radius) => ({ radius, segments: 1 });
const enamel = (K, opts) => opts.enamel ?? K.mat(K.blend(K.palette.recess, K.palette.blueShade, 0.16), 0.35, 0.31, { name: 'castIron' });

// Original designs for the gas-lit street setting. Masses are estimates from the
// default meshes, with hollow ironwork and a folded sheet over the soffit.
const setting = { eraStart: 1865, eraEnd: 1895, culture: ['british', 'western_european'], style: 'victorian' };
const ironwork = { castIron: { fill: 0.4 } };
export const STREET_SERVICE_VARIANTS = defineVariants([
  designRow({
    ...setting, id: 'roof.street_shelter', family: 'roof', label: 'Open street shelter',
    factory: 'createStreetShelter', size: [2.15, 1.731, 2.25], kg: 526,
    materials: ['castIron', 'oak', 'brass', 'bronze'],
    body: { material: ironwork, mesh: { roof: { mode: 'shell', thickness: 0.0018 } }, fallback: 'castIron' },
  }),
  designRow({
    ...setting, id: 'table.service_trolley', family: 'table', label: 'Two-tier service trolley',
    factory: 'createServiceTrolley', size: [1.166, 0.502, 0.985], kg: 36.7, anchors: ['grips', 'rest'],
    materials: ['walnut', 'castIron', 'brass', 'bronze', 'rubber'],
    body: { material: ironwork, fallback: 'walnut' },
  }),
  designRow({
    ...setting, id: 'decor.lidded_box', family: 'decor', label: 'Inlaid walnut case',
    factory: 'createLiddedBox', size: [0.20, 0.149, 0.065], kg: 0.56, anchors: ['grips'],
    materials: ['walnut', 'ebony', 'brass', 'bronze'], body: { fallback: 'walnut' },
  }),
]);

// Mitred horizontal moulding. The profile runs outward from the inside edge, then up.
function surround(K, g, mat, x, z, profile) {
  const rim = moulding(K, g, mat, rectPath(-x, x, -z, z), profile, { closed: true });
  rim.rotation.x = -HALF_PI;
  return rim;
}

function bracket(K, post, paint, metal, yaw) {
  const knee = K.anchor(post, 'knee', 0, 2.118, 0);
  knee.rotation.y = yaw;
  const arc = [];
  for (let i = 0; i <= 12; i++) {
    const a = i * HALF_PI / 12;
    arc.push([0.38 - 0.36 * Math.cos(a), -0.32 + 0.32 * Math.sin(a)]);
  }
  moulding(K, knee, paint, arc, barProfile(-0.012, 0.024, -0.012, 0.012)).name = 'archedBrace';
  K.ring(knee, paint, 0.089, -0.065, 0, 0.059, 0.008).rotation.x = 0;
  for (let i = 0; i < 3; i++) {
    const a = i * Math.PI / 3;
    const x = 0.054 * Math.cos(a), y = 0.054 * Math.sin(a);
    K.rod(knee, paint, [0.089 - x, -0.065 - y, 0], [0.089 + x, -0.065 + y, 0], 0.005);
  }
  K.egg(knee, metal, 0.089, -0.065, 0, 0.017, 0.017, 0.012);
}

/** Open iron shelter. rainRoof() reads a level, world-axis-aligned roof at setup time. */
export function createStreetShelter(K, parent, opts = {}) {
  const g = seat(K.anchor(parent, uid('StreetShelter', opts.name)), opts);
  const paint = enamel(K, opts), metal = opts.trim ?? K.m.brass, timber = opts.wood ?? K.m.oak;
  const width = 2.15, depth = 1.7, height = 2.25;
  const roof = K.boxOn(g, K.m.castIron, 0, height - 0.018, 0, width, 0.018, depth);
  roof.name = 'roof';
  const solids = [solidBox('roof', 0, 2.18, 0, width, 0.14, depth)];
  const pitch = 1.39 / 13;
  for (let i = 0; i < 13; i++) {
    const board = K.roundedBox(g, timber, 0, 2.217, (i - 6) * pitch, 1.85, 0.03, pitch - 0.001, bevel(0.002));
    K.applyAssemblyUVs(board, g, 1, { offset: [i * 0.37, 0, 0] });
    board.name = 'soffitBoard';
  }
  surround(K, g, paint, 0.925, 0.695, [
    [0, 2.116], [0.092, 2.116], [0.108, 2.128], [0.108, 2.143],
    [0.097, 2.148], [0.097, 2.189], [0.136, 2.211], [0.136, 2.232], [0, 2.232],
  ]).name = 'cornice';
  surround(K, g, metal, 1.02, 0.79, barProfile(0, 0.005, 2.177, 2.184)).name = 'fillet';
  for (const sx of SIGNS) for (const sz of SIGNS) {
    const x = sx * 0.965, z = sz * 0.735;
    const post = K.anchor(g, 'column', x, 0, z);
    K.roundedBox(post, paint, 0, 0.012, 0, 0.15, 0.024, 0.15, bevel(0.005));
    for (const u of SIGNS) for (const v of SIGNS) {
      K.cylOn(post, K.m.bronzeDark, u * 0.056, 0.024, v * 0.056, 0.009, 0.008, 6);
    }
    K.lathe(post, paint, [
      [0, 0.024], [0.069, 0.024], [0.069, 0.05], [0.055, 0.068], [0.05, 0.28],
      [0.057, 0.292], [0.057, 0.313], [0.039, 0.336], [0.031, 0.382],
      [0.025, 1.776], [0.039, 1.788], [0.039, 1.811], [0.031, 1.821],
      [0.031, 2.025], [0.052, 2.071], [0.062, 2.083], [0.062, 2.116], [0, 2.116],
    ], 0, 0, 0, 16).name = 'shaft';
    for (const [y, r] of [[0.304, 0.057], [1.799, 0.039], [2.087, 0.062]]) {
      K.ring(post, metal, 0, y, 0, r, 0.004, 16);
    }
    bracket(K, post, paint, metal, sx < 0 ? 0 : Math.PI);
    bracket(K, post, paint, metal, sz * HALF_PI);
    solids.push(solidBox('column', x, 1.058, z, 0.15, 2.116, 0.15));
    // Three conservative steps bound each arch above the clear aisle.
    for (const [reach, drop] of [[0.086, 0.333], [0.163, 0.192], [0.381, 0.101]]) {
      // The 12 mm half-profile extends above the knee's centreline into the cornice.
      const mid = 2.13 - drop / 2;
      solids.push(solidBox('kneeX', x - sx * reach / 2, mid, z, reach, drop, 0.024));
      solids.push(solidBox('kneeZ', x, mid, z - sz * reach / 2, 0.024, drop, reach));
    }
  }

  // The rear edge drains through a hopper, with straps back to the post.
  const pipe = K.anchor(g, 'downpipe', 0.965, 0, -0.816);
  K.cylOn(pipe, paint, 0, 2.056, 0, 0.025, 0.108, 12, 0.048);
  K.cylOn(pipe, paint, 0, 0.125, 0, 0.021, 1.931, 12);
  K.pipe(pipe, paint, [[0, 0.125, 0], [0, 0.095, 0], [0, 0.067, -0.014], [0, 0.046, -0.056]], 0.021, 12);
  for (const y of [0.41, 1.32, 2.056]) {
    K.box(pipe, paint, 0, y, 0.044, 0.018, 0.024, 0.063);
    K.cyl(pipe, K.m.bronzeDark, 0, y, 0, 0.026, 0.028, 12);
  }
  solids.push(solidBox('downpipe', 0.965, 1.091, -0.828, 0.096, 2.15, 0.136));
  tagFurniture(g, { id: g.name, kind: 'shelter', solids, com: 'measured',
    ...bodySpec(g, STREET_SERVICE_VARIANTS['roof.street_shelter']) });

  function rainRoof() {
    g.updateWorldMatrix(true, false);
    const e = g.matrixWorld.elements;
    if (Math.abs(e[1]) + Math.abs(e[4]) + Math.abs(e[6]) + Math.abs(e[9]) > 1e-8 ||
        e[5] <= 0 || Math.min(Math.abs(e[0]), Math.abs(e[2])) > 1e-8) {
      throw new RangeError('rainRoof requires a level, axis-aligned shelter');
    }
    const dx = (Math.abs(e[0]) * width + Math.abs(e[8]) * depth) / 2;
    const dz = (Math.abs(e[2]) * width + Math.abs(e[10]) * depth) / 2;
    return { minX: e[12] - dx, maxX: e[12] + dx, minZ: e[14] - dz, maxZ: e[14] + dz, y: e[13] + e[5] * height };
  }
  return expose(g, { rainRoof }, {}, { width, depth, height });
}

const RADIUS = 0.085;

function wheel(K, g, x, side, paint, metal) {
  const z = side * 0.205;
  const w = K.dynamic(g, 'wheel', x, RADIUS, z);
  K.lathe(w, K.m.rubber, [
    [0.072, -0.013], [0.081, -0.013], [RADIUS, -0.009], [RADIUS, 0.009],
    [0.081, 0.013], [0.072, 0.013], [0.072, -0.013],
  ], 0, 0, 0, 48).rotation.x = HALF_PI;
  K.ring(w, paint, 0, 0, 0, 0.068, 0.008, 32).rotation.x = 0;
  for (let j = 0; j < 8; j++) {
    const a = j * Math.PI / 4;
    K.rod(w, paint, [0, 0, 0], [0.066 * Math.cos(a), 0.066 * Math.sin(a), 0], 0.004, 8);
  }
  K.cyl(w, metal, 0, 0, 0, 0.017, 0.036, 16).rotation.x = HALF_PI;
  K.cyl(w, K.m.bronzeDark, 0, 0, side * 0.021, 0.01, 0.006, 6).rotation.x = HALF_PI;
  K.box(g, paint, x, 0.137, side * 0.178, 0.039, 0.14, 0.011).name = 'bearing';
  return w;
}

/** Two open decks. setTravel takes signed distance from the parked pose along local +X. */
export function createServiceTrolley(K, parent, opts = {}) {
  const g = seat(K.dynamic(parent, uid('ServiceTrolley', opts.name)), opts);
  const paint = enamel(K, opts), metal = opts.trim ?? K.m.brass, wood = opts.wood ?? K.m.walnut;
  const width = 0.84, depth = 0.50, topY = 0.84, lowerY = 0.23;
  const barX = -0.725, barY = 0.965;
  const wheels = [], solids = [];
  for (const [name, y] of [['top', topY], ['lower', lowerY]]) {
    K.roundedBox(g, wood, 0, y - 0.014, 0, width, 0.028, depth, bevel(0.004)).name = name;
    surround(K, g, metal, 0.419, 0.249, barProfile(0, 0.002, y - 0.021, y - 0.016));
    const apron = name === 'top' ? 0.071 : 0.048;
    surround(K, g, paint, 0.366, 0.21, [
      [0, y - apron], [0.016, y - apron], [0.016, y - 0.043], [0.031, y - 0.034],
      [0.031, y - 0.028], [0, y - 0.028],
    ]).name = 'apron';
    solids.push(solidBox(name, 0, y - 0.014, 0, width, 0.028, depth));
    for (const s of SIGNS) {
      solids.push(solidBox('apronX', 0, y - apron / 2, s * 0.226, 0.794, apron, 0.032));
      solids.push(solidBox('apronZ', s * 0.382, y - apron / 2, 0, 0.032, apron, 0.42));
    }
    tagSurface(g, {
      id: g.name + '.' + name, type: name === 'top' ? 'table' : 'shelf', topY: y,
      rect: name === 'top' ? { minX: -0.416, maxX: 0.416, minZ: -0.246, maxZ: 0.246 }
        : { minX: -0.333, maxX: 0.333, minZ: -0.224, maxZ: 0.224 },
    });
  }
  for (const sx of SIGNS) {
    const x = sx * 0.325;
    K.rod(g, paint, [x, RADIUS, -0.22], [x, RADIUS, 0.22], 0.008);
    solids.push(solidBox('axle', x, RADIUS, 0, 0.016, 0.016, 0.44));
    for (const sz of SIGNS) {
      const z = sz * 0.218;
      wheels.push(wheel(K, g, x, sz, paint, metal));
      solids.push(solidBox('wheel', x, 0.101, sz * 0.2, 2 * RADIUS, 0.202, 0.062));
      K.cylOn(g, paint, sx * 0.367, lowerY, z, 0.015, topY - lowerY - 0.028, 12);
      for (const y of [0.23, 0.751]) {
        K.cylOn(g, metal, sx * 0.367, y, z, 0.021, 0.024, 12);
        K.ring(g, metal, sx * 0.367, y < 0.5 ? y + 0.04 : y - 0.016, z, 0.015, 0.003, 12);
      }
      solids.push(solidBox('upright', sx * 0.367, 0.52, z, 0.042, 0.58, 0.042));
    }
  }
  for (const s of SIGNS) {
    const z = 0.224 * s;
    K.pipe(g, paint, [[-0.376, 0.786, z], [-0.441, 0.791, z], [-0.484, 0.81, z],
      [barX + 0.052, barY - 0.02, z], [barX, barY, z]], 0.013, 12);
    K.egg(g, metal, barX, barY, z, 0.02);
    solids.push(solidBox('stay', (barX - 0.02 - 0.376) / 2, 0.876, z, -barX + 0.02 - 0.376, 0.22, 0.04));
  }
  K.rod(g, wood, [barX, barY, -0.224], [barX, barY, 0.224], 0.016, 20).name = 'pushBar';
  solids.push(solidBox('pushBar', barX, barY, 0, 0.032, 0.032, 0.448));
  tagFurniture(g, { id: g.name, kind: 'trolley', solids, com: 'measured',
    ...bodySpec(g, STREET_SERVICE_VARIANTS['table.service_trolley']) });
  tagAnchors(g, {
    grips: [1, -1].map(s => ({
      name: s > 0 ? 'right' : 'left', at: [barX, barY, s * 0.145], y: [0, 0, -s],
      z: [Math.sin(0.28), Math.cos(0.28), 0],
      hands: 1, radius: 0.016, length: 0.114, handPose: 'handle_grip', role: 'operate',
    })),
    // The 4 mm roundover on each side cannot support the load.
    rest: { name: 'top', at: [0, topY, 0], y: [0, 1, 0], z: [0, 0, 1],
      width: width - 0.008, depth: depth - 0.008, kind: 'hand' },
  });
  const origin = g.position.clone(), forward = K.V(1, 0, 0).applyQuaternion(g.quaternion);
  function positionAt(metres, out) {
    if (!Number.isFinite(metres)) throw new RangeError('setTravel requires a finite distance');
    return out.copy(origin).addScaledVector(forward, metres);
  }
  function setTravel(metres) {
    positionAt(metres, g.position);
    for (let i = 0; i < wheels.length; i++) wheels[i].rotation.z = -metres / RADIUS;
  }
  setTravel(0);
  return expose(g, { setTravel, positionAt }, { wheels }, { width, depth, topY, lowerY, wheelRadius: RADIUS });
}

/** A hollow walnut case with a secured lid and two opposite handover grips. */
export function createLiddedBox(K, parent, opts = {}) {
  const g = seat(K.dynamic(parent, uid('LiddedBox', opts.name)), opts);
  const wood = opts.wood ?? K.m.walnut, metal = opts.trim ?? K.m.brass;
  const width = 0.20, depth = 0.14, height = 0.065;
  K.roundedBox(g, wood, 0, 0.003, 0, width, 0.006, depth, bevel(0.0015)).name = 'bottom';
  surround(K, g, wood, 0.092, 0.062, [
    [0, 0.006], [0.007, 0.006], [0.008, 0.007], [0.008, 0.046], [0.007, 0.047], [0, 0.047],
  ]).name = 'walls';
  surround(K, g, K.m.ebony, 0.092, 0.062, barProfile(0, 0.006, 0.047, 0.048)).name = 'lidSeam';
  const lid = K.roundedBox(g, wood, 0, 0.055, 0, width, 0.014, depth, bevel(0.002));
  K.applyAssemblyUVs(lid, g).name = 'lid';
  const star = starPath(0, 0, 0.022, 0.008, 8);
  const panel = plate(K, g, wood, rectPath(-0.085, 0.085, -0.055, 0.055), 0.062, height, { holes: [star] });
  panel.rotation.x = -HALF_PI;
  K.applyAssemblyUVs(panel, g);
  surround(K, g, metal, 0.085, 0.055, barProfile(0, 0.0016, 0.062, 0.063)).name = 'stringing';
  const inlay = plate(K, g, metal, star, 0.062, height);
  inlay.rotation.x = -HALF_PI;
  inlay.name = 'compassInlay';
  for (const s of SIGNS) {
    const x = s * 0.059;
    K.box(g, metal, x, 0.046, -0.0705, 0.026, 0.018, 0.001);
    K.cyl(g, metal, x, 0.0475, -0.072, 0.002, 0.027, 10).rotation.z = HALF_PI;
  }
  K.roundedBox(g, metal, 0, 0.043, 0.071, 0.026, 0.027, 0.002, bevel(0.0008)).name = 'hasp';
  K.egg(g, K.m.bronzeDark, 0, 0.037, 0.072, 0.006, 0.004, 0.003);
  tagProp(g, { id: g.name, held: opts.held, com: 'measured',
    ...bodySpec(g, STREET_SERVICE_VARIANTS['decor.lidded_box']) });
  tagAnchors(g, {
    grips: [1, -1].map(s => ({
      name: s > 0 ? 'foreEdge' : 'spineEdge', at: [s * width / 2, height / 2, 0],
      y: [0, 0, s], z: [s, 0, 0], radius: height / 2, length: depth,
      hands: 1, role: 'support', handPose: 'book_hold',
    })),
  });
  return expose(g, {}, {}, { width, depth, height, rigidBase: true });
}

export const STREET_SERVICE_CATALOG = Object.freeze({ createStreetShelter, createServiceTrolley, createLiddedBox });
