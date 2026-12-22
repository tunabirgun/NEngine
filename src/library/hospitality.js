/** Hospitality furniture and hand props, in metres. Position each at its supporting plane. */
import { tagEnclosure, tagFurniture, tagProp, tagSurface } from '../validation/spatial_tags.js';
import { expose, gripAnchor, markDynamic, seat, solidBox, uid } from './common.js';
import { bodySpec } from './bodies.js';
import { tagAnchors } from './anchors.js';
import { defineVariants, designRow } from './physical.js';
import { createEmissiveControl, createEmitterState, tagEmitter } from '../core/emitter_tags.js';

function prop(K, parent, prefix, opts) {
  return seat(K.anchor(parent, uid(prefix, opts.name)), opts);
}

const heights = [0.259, 0.318, 0.236, 0.285, 0.314, 0.210, 0.246];
const radii = [0.042, 0.036, 0.049, 0.043, 0.036];
const shoulders = [0.59, 0.68, 0.62, 0.51];

function bottleMaterials(K) {
  const glass = ['#69371C', '#374936', '#775125', '#863B25', '#334440', '#926338', '#493129']
    .map((color) => K.mat(color, 0.36, 0.07, { emissive: color, emissiveIntensity: 0.12 }));
  const labels = ['#C1A173', '#945548', '#D0B98E', '#A9844D', '#725D41', '#6B7A68']
    .map((color) => K.mat(color, 0.83));
  return { glass, labels };
}

/** Select a closed round or square bottle with a nonnegative integer variant. */
export function createBottle(K, parent, opts = {}) {
  const { variant = 0, trim = K.m.brass, materials = bottleMaterials(K) } = opts;
  if (!Number.isSafeInteger(variant) || variant < 0) throw new RangeError('Invalid bottle variant');
  const bottle = prop(K, parent, 'Bottle', opts);
  const h = heights[variant % heights.length];
  const r = radii[variant % radii.length];
  const shoulder = shoulders[variant % shoulders.length] * h;
  const body = materials.glass[variant % materials.glass.length];
  const label = materials.labels[variant % materials.labels.length];
  const square = variant % 5 === 2;
  if (square) {
    K.roundedBox(bottle, body, 0, shoulder / 2, 0, r * 1.84, shoulder, r * 1.63, { radius: 0.012 });
    K.lathe(bottle, body, [
      [0, shoulder - 0.013], [r * 0.79, shoulder - 0.01], [0.017, shoulder + 0.025],
      [0.015, h], [0, h],
    ], 0, 0, 0, 14);
    K.box(bottle, label, 0, shoulder * 0.51, r * 0.816, r * 1.50, shoulder * 0.55, 0.002);
  } else {
    K.lathe(bottle, body, [
      [0, 0], [r * 0.88, 0], [r, 0.012], [r, shoulder - 0.016], [r * 0.92, shoulder],
      [0.018, h * 0.802], [0.014, h - 0.014], [0.018, h], [0, h],
    ], 0, 0, 0, 18);
    K.cyl(bottle, label, 0, shoulder * 0.50, 0, r + 0.0009, shoulder * 0.44, 18);
  }
  K.cyl(bottle, variant % 2 ? trim : materials.labels[1], 0, h - 0.005, 0, 0.018, 0.021, 14);
  if (variant % 3 === 1) K.cyl(bottle, materials.labels[2], 0, h * 0.855, 0, 0.017, 0.018, 14);
  const grip = gripAnchor(K, bottle, bottle.name + '.grip', 0, shoulder * 0.55, 0, 'handle_grip');
  const mouth = K.anchor(bottle, bottle.name + '.mouth', 0, h, 0);
  tagProp(bottle, { id: bottle.name, shelfRow: opts.shelfRow, held: opts.held,
    ...bodySpec(bottle, HOSPITALITY_VARIANTS['vessel.spirit_bottle']) });
  tagAnchors(bottle, { grips: { node: grip, y: [0, 1, 0], z: [0, 0, 1], radius: r, length: 0.09, hands: 1,
    role: 'support', handPose: 'handle_grip' } });
  return expose(bottle, {}, { grip, mouth }, { variant, square, height: h + 0.0055 });
}

/** A shallow bowl with a spiralling layer of nuts or olives. */
export function createSnackDish(K, parent, opts = {}) {
  const { kind = 'nuts', radius = 0.081, bowl = K.m.clay } = opts;
  if (kind !== 'nuts' && kind !== 'olives') throw new RangeError('Expected nuts or olives');
  if (!Number.isFinite(radius) || radius <= 0) throw new RangeError('Expected a positive dish radius');
  const dish = prop(K, parent, 'SnackDish', opts);
  const scale = radius / 0.081;
  const food = kind === 'olives' ? [K.m.bookOlive] : [K.m.walnut, K.m.clay, K.m.oak];
  K.lathe(dish, bowl, [
    [0, 0], [0.05, 0], [0.081, 0.039], [0.081, 0.052], [0.073, 0.052], [0.045, 0.012], [0, 0.012],
  ], 0, 0, 0, 22).scale.setScalar(scale);
  dish.children[dish.children.length - 1].name = dish.name + '.bowl';
  for (let i = 0; i < 13; i++) {
    const angle = i * 2.4;
    const distance = 0.015 * Math.sqrt(i);
    const item = K.egg(dish, food[i % food.length], scale * distance * Math.cos(angle),
      scale * (0.050 - 0.25 * distance), scale * distance * Math.sin(angle),
      0.016 * scale, 0.011 * scale, 0.012 * scale);
    item.rotation.y = angle;
    item.name = dish.name + '.food';
  }
  tagProp(dish, { id: dish.name, shelfRow: opts.shelfRow, ...bodySpec(dish, HOSPITALITY_VARIANTS['vessel.snack_dish']) });
  return expose(dish, {}, {}, { radius, kind });
}

/**
 * Wall-mounted bottle cabinet. The local origin is centred under the first board.
 * Each pitch sets the distance to the next board. Pass snack slots as
 * {row, index, kind} and reserve openings with skip({row, index, x, y, z}).
 */
export function createBottleShelf(K, parent, opts = {}) {
  const { columns = 21, pitches = [0.50, 0.47, 0.42], snacks = [], skip, wood = K.m.oak,
    trim = K.m.brass, mirror = K.mat('#665241', 0.30, 0.46) } = opts;
  const board = 0.049;
  if (!Number.isSafeInteger(columns) || columns < 1) throw new RangeError('Invalid column count');
  if (!Array.isArray(pitches) || !pitches.length ||
      pitches.some((pitch) => !Number.isFinite(pitch) || pitch < 0.38)) {
    throw new RangeError('Shelf pitches must allow room for the tallest bottle');
  }
  const dishes = new Map();
  for (const { row, index, kind } of snacks) {
    if (!Number.isInteger(row) || row < 0 || row >= pitches.length ||
        !Number.isInteger(index) || index < 0 || index >= columns ||
        !['olives', 'nuts'].includes(kind) || dishes.has(row * columns + index)) {
      throw new RangeError('Invalid snack slot');
    }
    dishes.set(row * columns + index, kind);
  }
  const cabinet = prop(K, parent, 'BottleShelf', opts);
  const width = columns * 0.15 + 0.17;
  const height = board + pitches.reduce((a, b) => a + b, 0);
  const half = width / 2;
  const materials = opts.materials ?? bottleMaterials(K);
  const shelfIds = [], shelfTops = [];
  K.box(cabinet, wood, 0, height / 2, -0.145, width + 0.05, height, 0.145).name = cabinet.name + '.back';
  K.box(cabinet, mirror, 0, height / 2, -0.069, width - 0.05, height - 0.06, 0.027).name = cabinet.name + '.mirror';
  const solids = [solidBox('back', 0, height / 2, -0.1365, width + 0.05, height, 0.162)];
  for (const side of [-1, 1]) {
    const x = side * (half - 0.02);
    K.box(cabinet, trim, x, height / 2, 0.025, 0.046, height, 0.08).name = cabinet.name + '.post';
    solids.push(solidBox('post.' + side, x, height / 2, 0.025, 0.046, height, 0.08));
  }
  let bottom = 0;
  for (let row = 0; row <= pitches.length; row++) {
    const top = bottom + board;
    K.box(cabinet, wood, 0, bottom + board / 2, 0, width, board, 0.15).name = cabinet.name + '.board';
    solids.push(solidBox('board.' + row, 0, bottom + board / 2, 0, width, board, 0.15));
    if (row === pitches.length) break;
    K.box(cabinet, trim, 0, top, 0.079, width - 0.01, 0.015, 0.013).name = cabinet.name + '.lip';
    const id = cabinet.name + '.shelf.' + row;
    tagSurface(cabinet, { id, type: 'shelf', topY: top,
      rect: { minX: -half + 0.043, maxX: half - 0.043, minZ: -0.0555, maxZ: 0.075 },
      edges: { minZ: 'wall_backed', maxZ: 'bounded', minX: 'bounded', maxX: 'bounded' } });
    tagEnclosure(cabinet, {
      id: cabinet.name + '.bay.' + row,
      scope: 'compartment',
      rect: { minX: -half + 0.043, maxX: half - 0.043, minZ: -0.0555, maxZ: 0.075 },
      edges: { minZ: 'solid', maxZ: 'open', minX: 'solid', maxX: 'solid' },
      minY: top,
      maxY: bottom + pitches[row],
      surfaceIds: [id],
    });
    shelfIds.push(id);
    shelfTops.push(top);
    for (let index = 0; index < columns; index++) {
      const variant = row * 13 + index;
      const x = (index - (columns - 1) / 2) * 0.15 - 0.013 + 0.014 * Math.sin(7 * variant);
      const z = 0.012 + 0.002 * Math.cos(variant * 2.73);
      if (skip?.({ row, index, x, y: top, z })) continue;
      const slot = { name: id + '.slot.' + index, x, y: top, z, shelfRow: id };
      const kind = dishes.get(row * columns + index);
      if (kind) createSnackDish(K, cabinet, { ...slot, kind, radius: 0.058 });
      else createBottle(K, cabinet, { ...slot, variant, materials, trim });
    }
    bottom += pitches[row];
  }
  tagFurniture(cabinet, { id: cabinet.name, kind: 'shelf', cabinetry: true, grounded: false, solids,
    ...bodySpec(cabinet, HOSPITALITY_VARIANTS['storage.bottle_shelf']) });
  return expose(cabinet, {}, {}, { width, height, shelfIds, shelfTops, columns });
}

/** Low glass with an optional adjustable fill, a rim anchor, and a grip. */
export function createTumbler(K, parent, opts = {}) {
  const { glass = K.mat('#C1A886', 0.18, 0.18, { transparent: true, opacity: 0.55, depthWrite: false }),
    drink = K.mat('#9F5728', 0.29, 0.10), level = 0.5 } = opts;
  const cup = prop(K, parent, 'Tumbler', opts);
  K.lathe(cup, glass, [[0, 0], [0.035, 0], [0.044, 0.084], [0.039, 0.084], [0.031, 0.012], [0, 0.012]], 0, 0, 0, 18);
  const liquid = K.cyl(cup, drink, 0, 0.03, 0, 0.027, 0.036, 18, 0.034);
  markDynamic(liquid);
  liquid.name = cup.name + '.liquid';
  cup.userData.liquid = liquid;
  function setLevel(value) {
    if (!Number.isFinite(value)) throw new TypeError('Expected a finite fill level');
    const fill = Math.max(0, Math.min(1, value));
    liquid.visible = fill > 0;
    liquid.scale.y = Math.max(0.001, fill * 2);
    liquid.position.y = 0.012 + 0.036 * fill;
    liquid.scale.x = liquid.scale.z = (0.030 + 0.008 * fill) / 0.034;
  }
  setLevel(level);
  const grip = gripAnchor(K, cup, cup.name + '.grip', 0, 0.042, 0, 'cup_cradle');
  const rim = K.anchor(cup, cup.name + '.rim', 0, 0.084, 0);
  tagProp(cup, { id: cup.name, held: opts.held, ...bodySpec(cup, HOSPITALITY_VARIANTS['vessel.tumbler']) });
  tagAnchors(cup, {
    grips: { node: grip, y: [0, 1, 0], z: [0, 0, 1], radius: 0.04, length: 0.07, hands: 1, role: 'support', handPose: 'cup_cradle' },
    vessel: { node: rim, y: [0, 1, 0], z: [0, 0, 1], radius: 0.039, depth: 0.072, capacity: Math.PI * 0.072 * 0.0353 ** 2 },
  });
  return expose(cup, { setLevel }, { grip, rim });
}

/** Ashtray without contents, so small props may be positioned or animated independently. */
export function createAshtray(K, parent, opts = {}) {
  const { shape = 'round' } = opts;
  if (!['round', 'square', 'triangle'].includes(shape)) throw new RangeError('Unknown ashtray shape');
  const tray = prop(K, parent, 'Ashtray', opts);
  const material = opts.material ?? K.m.bronzeDark;
  if (shape === 'round') {
    K.lathe(tray, material, [[0, 0], [0.054, 0], [0.061, 0.009], [0.061, 0.023],
      [0.053, 0.023], [0.042, 0.011], [0, 0.011]]);
  } else if (shape === 'square') {
    K.box(tray, material, 0, 0.008, 0, 0.119, 0.016, 0.114);
    for (const side of [-1, 1]) {
      K.box(tray, material, 0.051 * side, 0.019, 0, 0.016, 0.022, 0.111);
      for (const sign of [-1, 1]) K.box(tray, material, 0.033 * sign, 0.019, 0.05 * side, 0.034, 0.022, 0.014);
    }
  } else {
    K.lathe(tray, material, [[0, 0], [0.066, 0], [0.068, 0.015], [0.068, 0.025],
      [0.057, 0.025], [0.055, 0.016], [0, 0.016]], 0, 0, 0, 3);
  }
  tagProp(tray, { id: tray.name, ...bodySpec(tray, HOSPITALITY_VARIANTS['smoking.ashtray']) });
  return expose(tray, {}, {}, { shape });
}

/** Use the light anchor and descriptor with a scene's lighting rig. */
export function createShadedTableLamp(K, parent, opts = {}) {
  const { trim = K.m.brass, iron = K.m.castIron, bulb = K.m.gasGlow,
    shade = K.mat('#956846', 0.69, 0, { emissive: '#EDA353', emissiveIntensity: 0.49 }) } = opts;
  const lamp = prop(K, parent, 'ShadedTableLamp', opts);
  K.cyl(lamp, trim, 0, 0.011, 0, 0.047, 0.022, 16);
  K.cyl(lamp, iron, 0, 0.061, 0, 0.012, 0.094, 16);
  const cover = K.lathe(lamp, shade, [[0.071, 0], [0.046, 0.080], [0.041, 0.080], [0.066, 0], [0.071, 0]], 0, 0.090, 0, 18);
  K.ring(lamp, trim, 0, 0.091, 0, 0.070, 0.0038);
  const globe = K.cyl(lamp, bulb, 0, 0.115, 0, 0.024, 0.039, 12, 0.018);
  const light = K.anchor(lamp, lamp.name + '.light', 0, 0.17, 0);
  tagProp(lamp, { id: lamp.name, ...bodySpec(lamp, HOSPITALITY_VARIANTS['lamp.shaded_table']) });
  const look = { color: '#FFB775', intensity: 1.14, distance: 2.45, decay: 1.5 };
  const body = createEmissiveControl(cover, globe);
  const filament = createEmissiveControl(globe);
  tagEmitter(lamp, { source: 'tungsten', anchor: light, lumens: 220, look, state: createEmitterState(body.dim), drive: filament.drive });
  return expose(lamp, {}, { light }, { light: look });
}

/** Variant rows of the hospitality factories. Bottles are weighed full, tumblers empty. */
export const HOSPITALITY_VARIANTS = defineVariants([
  designRow({
    id: 'vessel.spirit_bottle', family: 'vessel', form: 'filled', label: 'Closed spirit bottle',
    factory: 'createBottle', eraStart: 1880, eraEnd: null, culture: ['european', 'american'], style: 'back_bar',
    size: [0.084, 0.084, 0.264], range: { w: [0.07, 0.1], d: [0.07, 0.1], h: [0.2, 0.33] }, kg: 1.2, materials: ['sodaGlass', 'paper', 'brass'],
    // The label cylinders overlap the body, so the bulk density is set below that of glass and liquid.
    body: { material: { '': { density: 880 }, brass: { fill: 0.15 } }, fallback: 'cork' },
  }),
  designRow({
    id: 'vessel.snack_dish', family: 'vessel', form: 'cup', label: 'Shallow snack dish',
    factory: 'createSnackDish', anchors: [], eraStart: 1900, eraEnd: null, culture: ['european'], style: 'plain',
    size: [0.162, 0.162, 0.061], range: { w: [0.1, 0.2], d: [0.1, 0.2], h: [0.035, 0.08] }, kg: 0.77, materials: ['earthenware'],
    body: { mesh: { food: { density: 950 } }, fallback: 'earthenware' },
  }),
  designRow({
    id: 'storage.bottle_shelf', family: 'storage', label: 'Mirrored back-bar shelf',
    factory: 'createBottleShelf', eraStart: 1880, eraEnd: null, culture: ['american', 'european'], style: 'back_bar',
    size: [3.37, 0.303, 1.439], range: { w: [0.3, 4], d: [0.28, 0.32], h: [0.4, 2.8] }, kg: 215, materials: ['oak', 'sodaGlass', 'brass'],
    body: { mesh: { back: { fill: 0.15 }, mirror: { material: 'sodaGlass', fill: 0.18 }, post: { fill: 0.1 }, lip: { fill: 0.3 } }, fallback: 'oak' },
  }),
  designRow({
    id: 'vessel.tumbler', family: 'vessel', form: 'cup', label: 'Low glass tumbler',
    factory: 'createTumbler', eraStart: 1850, eraEnd: null, culture: ['european', 'american'], style: 'rocks',
    size: [0.088, 0.088, 0.084], kg: 0.33, materials: ['sodaGlass'],
    body: { mesh: { liquid: { mode: 'skip' } }, fallback: 'sodaGlass' },
  }),
  designRow({
    id: 'smoking.ashtray', family: 'smoking', form: 'ashtray', label: 'Cast bronze ashtray',
    factory: 'createAshtray', eraStart: 1900, eraEnd: 1990, culture: ['european', 'american'], style: 'plain',
    size: [0.122, 0.122, 0.023], range: { w: [0.1, 0.14], d: [0.1, 0.14], h: [0.02, 0.035] }, kg: 1.45, materials: ['bronze'],
    body: { fallback: 'bronze' },
  }),
  designRow({
    id: 'lamp.shaded_table', family: 'lamp', form: 'table', label: 'Small shaded table lamp',
    factory: 'createShadedTableLamp', eraStart: 1910, eraEnd: null, culture: ['european', 'american'], style: 'cafe',
    size: [0.148, 0.148, 0.17], kg: 1.85, materials: ['brass', 'castIron', 'parchment', 'sodaGlass'],
    body: { material: { gasGlow: { mode: 'shell', material: 'sodaGlass', thickness: 0.001 } }, fallback: 'parchment' },
  }),
]);
