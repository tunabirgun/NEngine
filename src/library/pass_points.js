/**
 * NEngine Universal Prop Pass Points
 *
 * Table-driven resolver that computes natural giver and receiver grip pairs (`passPointsOf`)
 * for small handheld props directly from their geometry and metadata, without mutating
 * individual prop builders. Covers six real-life passing patterns:
 *   - `rim_base`:      glasses and small vessels (lower body exposes upper rim for taker)
 *   - `neck_body`:     bottles, tall vessels, stems and table lamps (lower body & upper neck)
 *   - `handle_base`:   handled cups, saucers and lanterns (supportive base/saucer & rim/handle)
 *   - `opposite_edges`: books, tablets, boxes, loaves, trays, cases and benchtop objects
 *   - `ring_blade`:    scissors and shears (ring handle & closed blade spine)
 *   - `rod_shaft`:     pens, sticks, cigars, combs and remotes (two separated shaft holds)
 *   - `hang_palm`:     tiny pocket items and keys (pinch/bow hang into cupped open palm)
 *
 * Intangible effects (e.g. vapor plumes) and wall-mounted controls are explicitly refused with
 * a human-readable reason.
 */

import * as T from '../core/three.js';
import { anchorsOf, tagAnchors } from './anchors.js';

const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const _p = V();
const _mOwn = new T.Matrix4();
const _mLocal = new T.Matrix4();

const unit = (v) => {
  const n = Math.hypot(v[0], v[1], v[2]);
  return n > 1e-9 ? [v[0] / n, v[1] / n, v[2] / n] : [0, 1, 0];
};
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/** Builds a frozen interaction grip frame compatible with `anchorsOf(prop).grips`. */
function makeGripFrame(prop, { name, at, y, z, radius, length, role = 'support', handPose = 'book_hold', hands = 1 }) {
  const ay = unit(y);
  const az = unit(z);
  const ax = unit(cross(ay, az));
  const azOrtho = unit(cross(ax, ay));
  return Object.freeze({
    node: prop,
    origin: Object.freeze([at[0], at[1], at[2]]),
    x: Object.freeze(ax),
    y: Object.freeze(ay),
    z: Object.freeze(azOrtho),
    radius: Math.max(0.0008, radius),
    length: Math.max(0.008, length),
    hands,
    role,
    handPose,
    name,
  });
}

/** Local axis-aligned bounds of `prop` in its own unscaled, unrotated coordinate frame. */
export function localBoundsOf(prop) {
  const box = new T.Box3(), part = new T.Box3();
  // Accumulate child matrices without including the prop or its stage. Transforming
  // a world AABB back into local space would inflate it on a rotated stage.
  function visit(node, matrix) {
    if (node.geometry) {
      const source = node.boundingBox !== undefined ? node : node.geometry;
      if (!source.boundingBox) source.computeBoundingBox();
      box.union(part.copy(source.boundingBox).applyMatrix4(matrix));
    }
    for (const child of node.children) {
      if (child.matrixAutoUpdate) child.updateMatrix();
      visit(child, new T.Matrix4().multiplyMatrices(matrix, child.matrix));
    }
  }
  visit(prop, new T.Matrix4());
  return box;
}

/** Measures the radial girth of `prop` around `(cx, cz)` within `band` metres of height `y`. */
function radialGirthAt(prop, cx, y, cz, band = 0.025, fallback = 0.024) {
  let maxR = 0;
  prop.updateWorldMatrix(true, true);
  _mOwn.copy(prop.matrixWorld).invert();
  prop.traverse((o) => {
    const attr = o.isMesh && o.geometry?.attributes?.position;
    if (!attr) return;
    _mLocal.multiplyMatrices(_mOwn, o.matrixWorld);
    for (let i = 0; i < attr.count; i++) {
      _p.fromBufferAttribute(attr, i).applyMatrix4(_mLocal);
      if (Math.abs(_p.y - y) <= band) {
        const r = Math.hypot(_p.x - cx, _p.z - cz);
        if (r > maxR) maxR = r;
      }
    }
  });
  return maxR > 0.004 && maxR < 0.16 ? maxR : fallback;
}

/** Checks whether `prop` or any child declares liquid / open-flame spillable metadata. */
function detectSpillable(prop) {
  let yes = false;
  prop.traverse((o) => {
    const info = o.userData?.info;
    const anc = anchorsOf(o);
    if (
      info?.tea ||
      info?.cupId ||
      info?.kind === 'tea_glass' ||
      info?.kind === 'saucer' ||
      info?.kind === 'lantern' ||
      /lantern|candle|coffee|saucer|tea_glass|tumbler|inkwell|mug|cup/i.test(o.name || '') ||
      (anc?.vessel && !/pipe/i.test(o.name || '')) ||
      (info?.capacity > 0 && info?.mouthRadius > 0.015)
    ) {
      yes = true;
    }
  });
  return yes;
}

/** Collects a compact descriptor of `prop` used by `PASS_POINT_RULES`. */
function inspectProp(prop) {
  const name = prop.name || '';
  const info = prop.userData?.info || {};
  const kind = String(info.kind || prop.userData?.nx?.kind || '');
  const anchors = anchorsOf(prop);
  const existingGrips = anchors?.grips ?? [];
  const box = localBoundsOf(prop);
  const size = box.isEmpty() ? V(0, 0, 0) : box.getSize(V());
  const center = box.isEmpty() ? V(0, 0, 0) : box.getCenter(V());
  const dims = [size.x, size.y, size.z].sort((a, b) => a - b);
  const minDim = dims[0], midDim = dims[1], maxDim = dims[2];
  const horizMax = Math.max(size.x, size.z);
  const horizMin = Math.min(size.x, size.z);
  const horizRound = horizMax > 1e-4 && horizMin / horizMax > 0.78;
  const spillable = detectSpillable(prop);
  let mounted = Boolean(info.mounted || info.mountY != null || prop.userData?.nx?.mounted);
  if (!mounted && /WallControl/i.test(name)) mounted = true;
  let hasMesh = false;
  prop.traverse((o) => { if (o.isMesh && o.geometry?.attributes?.position?.count > 0) hasMesh = true; });
  return {
    prop, name, info, kind, anchors, existingGrips, box, size, center,
    minDim, midDim, maxDim, horizMax, horizMin, horizRound, spillable, mounted, hasMesh,
  };
}

// ── Pattern builders ────────────────────────────────────────────────────────

/** Two opposite rim grips on a shallow dish, saucer, tray, or cup-with-saucer. */
function buildDishRim(ctx, { twoHanded = false, names = ['saucer', 'rim'], rimFraction = 0.88 } = {}) {
  const { prop, box, center, size } = ctx;
  const rimR = Math.max(0.025, 0.5 * Math.min(size.x, size.z) * rimFraction);
  const rimY = box.min.y + Math.min(0.022, Math.max(0.008, size.y * 0.42));
  const rad = Math.max(0.002, Math.min(0.012, (rimY - box.min.y) * 0.5));
  return {
    pattern: twoHanded ? 'handle_base' : 'rim_base',
    twoHanded,
    grips: Object.freeze([
      makeGripFrame(prop, { name: names[0], at: [center.x + rimR, rimY, center.z], y: [0, 1, 0], z: [1, 0, 0], radius: rad, length: 0.032, handPose: 'book_hold' }),
      makeGripFrame(prop, { name: names[1], at: [center.x - rimR, rimY, center.z], y: [0, 1, 0], z: [-1, 0, 0], radius: rad, length: 0.032, handPose: 'book_hold' }),
    ]),
  };
}

/** Vertical cylinder with lower body grip (giver exposes upper half) and upper rim/neck grip. */
function buildRimBase(ctx, { twoHanded = false, lowFrac = 0.32, highFrac = 0.78, names = ['body', 'rim'], poseLow = 'cup_cradle', poseHigh = 'cup_cradle' } = {}) {
  const { prop, box, center, size } = ctx;
  const yLow = box.min.y + size.y * lowFrac;
  const yHigh = box.min.y + size.y * highFrac;
  const fb = Math.min(0.075, 0.5 * Math.min(size.x, size.z));
  const rLow = Math.min(0.075, radialGirthAt(prop, center.x, yLow, center.z, Math.max(0.022, size.y * 0.16), fb));
  const rHigh = Math.min(0.075, radialGirthAt(prop, center.x, yHigh, center.z, Math.max(0.022, size.y * 0.16), fb));
  return {
    pattern: 'rim_base',
    twoHanded,
    grips: Object.freeze([
      makeGripFrame(prop, { name: names[0], at: [center.x, yLow, center.z], y: [0, 1, 0], z: [0, 0, 1], radius: rLow, length: Math.max(0.025, size.y * 0.32), handPose: poseLow }),
      makeGripFrame(prop, { name: names[1], at: [center.x, yHigh, center.z], y: [0, 1, 0], z: [0, 0, -1], radius: rHigh, length: Math.max(0.025, size.y * 0.30), handPose: poseHigh }),
    ]),
  };
}

/** Bottle, candlestick, or lamp: lower body/base grip + upper neck/stem grip. */
function buildNeckBody(ctx, { lowFrac = 0.35, highFrac = 0.86, names = ['body', 'neck'] } = {}) {
  const { prop, box, center, size } = ctx;
  const yBody = box.min.y + size.y * lowFrac;
  const yNeck = box.min.y + size.y * highFrac;
  const fbBody = Math.min(0.075, 0.5 * Math.min(size.x, size.z));
  const rBody = Math.min(0.075, radialGirthAt(prop, center.x, yBody, center.z, Math.max(0.026, size.y * 0.16), fbBody));
  const rNeck = Math.min(0.075, radialGirthAt(prop, center.x, yNeck, center.z, Math.max(0.026, size.y * 0.16), Math.min(0.024, fbBody)));
  return {
    pattern: 'neck_body',
    twoHanded: false,
    grips: Object.freeze([
      makeGripFrame(prop, { name: names[0], at: [center.x, yBody, center.z], y: [0, 1, 0], z: [0, 0, 1], radius: rBody, length: Math.max(0.05, size.y * 0.28), handPose: 'handle_grip' }),
      makeGripFrame(prop, { name: names[1], at: [center.x, yNeck, center.z], y: [0, 1, 0], z: [0, 0, -1], radius: rNeck, length: Math.max(0.045, size.y * 0.20), handPose: 'handle_grip' }),
    ]),
  };
}

/** Flat slab, book, box, loaf, or benchtop object held by two opposite long edges so fingers reach the CoM. */
function buildOppositeEdges(ctx, { names = ['rightEdge', 'leftEdge'], axis = 'auto', baseLift = null } = {}) {
  const { prop, box, center, size } = ctx;
  // Grip across the SHORTER horizontal width (holding the two LONG edges) when width is graspable (>= 5.5 cm),
  // so four fingers extend past the center of gravity instead of dangling on a narrow short end.
  const useZ = axis === 'z' || (axis === 'auto' && size.x > size.z * 1.12 && size.z >= 0.055 && size.z <= 0.36);
  const halfSpan = (useZ ? size.z : size.x) * 0.5;
  const alongLen = Math.max(0.04, Math.min(0.28, useZ ? size.x : size.z));
  // For taller boxes/appliances, grip the lower-mid base rim so fingers cradle comfortably underneath.
  const effH = baseLift != null ? baseLift : Math.min(size.y, 0.058);
  const gripY = box.min.y + effH * 0.5;
  const rad = Math.max(0.002, Math.min(0.026, effH * 0.5));
  const p1 = useZ ? [center.x, gripY, center.z + halfSpan] : [center.x + halfSpan, gripY, center.z];
  const p2 = useZ ? [center.x, gripY, center.z - halfSpan] : [center.x - halfSpan, gripY, center.z];
  const y1 = useZ ? [1, 0, 0] : [0, 0, 1];
  const z1 = useZ ? [0, 0, 1] : [1, 0, 0];
  const y2 = useZ ? [-1, 0, 0] : [0, 0, -1];
  const z2 = useZ ? [0, 0, -1] : [-1, 0, 0];
  return {
    pattern: 'opposite_edges',
    twoHanded: false,
    grips: Object.freeze([
      makeGripFrame(prop, { name: names[0], at: p1, y: y1, z: z1, radius: rad, length: alongLen, handPose: 'book_hold' }),
      makeGripFrame(prop, { name: names[1], at: p2, y: y2, z: z2, radius: rad, length: alongLen, handPose: 'book_hold' }),
    ]),
  };
}

/** Scissors or shear-like flat tool: ring end vs closed blade spine end. */
function buildRingBlade(ctx) {
  const { prop, box, center, size } = ctx;
  const alongZ = size.z >= size.x;
  const half = 0.5 * (alongZ ? size.z : size.x);
  const rad = Math.max(0.002, Math.min(0.012, size.y * 0.5));
  const len = Math.max(0.025, alongZ ? size.x : size.z);
  const pRing = alongZ ? [center.x, center.y, box.min.z + half * 0.12] : [box.min.x + half * 0.12, center.y, center.z];
  const pBlade = alongZ ? [center.x, center.y, box.max.z - half * 0.12] : [box.max.x - half * 0.12, center.y, center.z];
  return {
    pattern: 'ring_blade',
    twoHanded: false,
    grips: Object.freeze([
      makeGripFrame(prop, { name: 'ring', at: pRing, y: alongZ ? [-1, 0, 0] : [0, 0, -1], z: alongZ ? [0, 0, -1] : [-1, 0, 0], radius: rad, length: len, handPose: 'book_hold' }),
      makeGripFrame(prop, { name: 'blade', at: pBlade, y: alongZ ? [1, 0, 0] : [0, 0, 1], z: alongZ ? [0, 0, 1] : [1, 0, 0], radius: rad, length: len, handPose: 'book_hold' }),
    ]),
  };
}

/** Slender elongated rod (pen, cigar, drumstick, comb, remote, tuning fork) along its long axis. */
function buildRodShaft(ctx, { names = ['handle', 'shaft'] } = {}) {
  const { prop, box, center, size } = ctx;
  // Determine dominant axis (0: X, 1: Y, 2: Z).
  const dom = size.y >= size.x && size.y >= size.z ? 1 : size.z >= size.x ? 2 : 0;
  const len = dom === 0 ? size.x : dom === 1 ? size.y : size.z;
  const thickness = Math.max(0.003, dom === 0 ? Math.min(size.y, size.z) : dom === 1 ? Math.min(size.x, size.z) : Math.min(size.x, size.y));
  const rad = Math.min(0.024, Math.max(0.003, thickness * 0.5));
  if (dom === 1) {
    // Vertical rod: two separated cylindrical holds along +Y.
    const y0 = box.min.y + len * 0.28;
    const y1 = box.min.y + len * 0.72;
    return {
      pattern: 'rod_shaft',
      twoHanded: false,
      grips: Object.freeze([
        makeGripFrame(prop, { name: names[0], at: [center.x, y0, center.z], y: [0, 1, 0], z: [0, 0, 1], radius: rad, length: len * 0.30, handPose: 'handle_grip' }),
        makeGripFrame(prop, { name: names[1], at: [center.x, y1, center.z], y: [0, 1, 0], z: [0, 0, -1], radius: rad, length: len * 0.30, handPose: 'handle_grip' }),
      ]),
    };
  }
  // Horizontal rod (along X or Z): two separated shaft holds along the rod's axis.
  const alongZ = dom === 2;
  const minA = alongZ ? box.min.z : box.min.x;
  const a0 = minA + len * 0.28;
  const a1 = minA + len * 0.72;
  const p0 = alongZ ? [center.x, center.y, a0] : [a0, center.y, center.z];
  const p1 = alongZ ? [center.x, center.y, a1] : [a1, center.y, center.z];
  const shaftAxis = alongZ ? [0, 0, 1] : [1, 0, 0];
  return {
    pattern: 'rod_shaft',
    twoHanded: false,
    grips: Object.freeze([
      makeGripFrame(prop, { name: names[0], at: p0, y: shaftAxis, z: [0, 1, 0], radius: rad, length: Math.max(0.03, len * 0.24), handPose: 'handle_grip' }),
      makeGripFrame(prop, { name: names[1], at: p1, y: shaftAxis, z: [0, -1, 0], radius: rad, length: Math.max(0.03, len * 0.24), handPose: 'handle_grip' }),
    ]),
  };
}

/** Tiny pocket item / keys / watch / match / lighter: pinched at top/bow and lowered into an open palm. */
function buildHangPalm(ctx, { names = ['hang', 'palm'] } = {}) {
  const { prop, box, center, size } = ctx;
  // Choose the longest axis `e` and thinnest axis `n` so the item hangs lengthwise and lies flat in the palm.
  const axes = [
    { idx: 0, len: size.x, vec: [1, 0, 0] },
    { idx: 1, len: size.y, vec: [0, 1, 0] },
    { idx: 2, len: size.z, vec: [0, 0, 1] },
  ].sort((a, b) => b.len - a.len);
  const eAxis = axes[0]; // longest
  const aAxis = axes[1]; // middle width
  const nAxis = axes[2]; // thinnest
  const e = eAxis.vec;
  let a = aAxis.vec;
  // Ensure right-handed frame with z = e, y = a.
  const nCheck = cross(a, e);
  if (Math.hypot(...nCheck) < 0.5) a = nAxis.vec;
  const halfE = eAxis.len * 0.5;
  const halfN = Math.max(0.0012, nAxis.len * 0.5);
  const pTop = [center.x + e[0] * halfE, center.y + e[1] * halfE, center.z + e[2] * halfE];
  const pBot = [center.x - e[0] * halfE, center.y - e[1] * halfE, center.z - e[2] * halfE];
  return {
    pattern: 'hang_palm',
    twoHanded: false,
    grips: Object.freeze([
      makeGripFrame(prop, { name: names[0], at: pTop, y: a, z: e, radius: halfN, length: Math.max(0.012, aAxis.len), handPose: 'pinch' }),
      makeGripFrame(prop, { name: names[1], at: pBot, y: [-a[0], -a[1], -a[2]], z: [-e[0], -e[1], -e[2]], radius: halfN, length: Math.max(0.012, aAxis.len), handPose: 'pinch' }),
    ]),
  };
}

/**
 * Ordered table of universal pass-point rules. First matching rule supplies the two-grip descriptor.
 * Each rule declares `{ id, pattern, match(ctx), build(ctx) }`.
 */
export const PASS_POINT_RULES = Object.freeze([
  // ── Explicit refusals (intangible / fixed / non-solid) ────────────────────
  Object.freeze({
    id: 'refuse_intangible',
    pattern: 'unpassable',
    match: (c) => !c.hasMesh || c.box.isEmpty() || c.maxDim < 0.004 || /VaporPlume|SmokePlume|SmokeCloud|Flame|DustMote|Sunbeam/i.test(c.name) || (c.minDim < 0.0002 && c.existingGrips.length === 0),
    build: (c) => ({ passable: false, pattern: 'unpassable', twoHanded: false, reason: `${c.name || 'prop'} is not a solid graspable object` }),
  }),
  Object.freeze({
    id: 'refuse_mounted',
    pattern: 'unpassable',
    match: (c) => c.mounted,
    build: (c) => ({ passable: false, pattern: 'unpassable', twoHanded: false, reason: `${c.name || 'prop'} is wall-mounted and cannot be handed over` }),
  }),

  // ── Tea, coffee cup with saucer, and fragile open-top cups ────────────────
  Object.freeze({
    id: 'coffee_cup_and_saucer',
    pattern: 'handle_base',
    match: (c) => Boolean(c.info.cupId) || /CoffeeSaucer|CoffeeCup|TeaCupAndSaucer/i.test(c.name),
    build: (c) => buildDishRim(c, { twoHanded: true, names: ['saucer', 'rim'], rimFraction: 0.90 }),
  }),
  Object.freeze({
    id: 'tea_saucer',
    pattern: 'handle_base',
    match: (c) => c.kind === 'saucer',
    build: (c) => buildDishRim(c, { twoHanded: true, names: ['saucer', 'rim'], rimFraction: 0.88 }),
  }),
  Object.freeze({
    id: 'tea_glass',
    pattern: 'rim_base',
    match: (c) => c.kind === 'tea_glass' || Boolean(c.info.tea),
    build: (c) => buildRimBase(c, { twoHanded: true, lowFrac: 0.34, highFrac: 0.82, names: ['body', 'rim'], poseLow: 'cup_cradle', poseHigh: 'cup_cradle' }),
  }),

  // ── Scissors & shears (ring and closed blade) ─────────────────────────────
  Object.freeze({
    id: 'scissors_ring_blade',
    pattern: 'ring_blade',
    match: (c) => c.kind === 'hair_scissors' || /Scissor|Shear/i.test(c.name),
    build: (c) => buildRingBlade(c),
  }),

  // ── Tiny pocket items, keys, pocket watch (hang into open palm) ───────────
  Object.freeze({
    id: 'pocket_hang_palm',
    pattern: 'hang_palm',
    match: (c) => !c.spillable && c.maxDim <= 0.13 && (
      /Key|PocketWatch|Match|FlintLighter|CigarCutter|CigaretteCase|InscribedClay|PipeTamper/i.test(c.name) ||
      c.kind === 'match' || c.kind === 'lighter' || c.kind === 'cutter' || c.kind === 'cigarette' ||
      (c.maxDim <= 0.12 && c.minDim <= 0.036 && !/Ashtray|Dish|Bowl|Plate/i.test(c.name))
    ),
    build: (c) => buildHangPalm(c, { names: ['hang', 'palm'] }),
  }),

  // ── Lanterns & candle holders (upright body / neck) ───────────────────────
  Object.freeze({
    id: 'ember_lantern',
    pattern: 'handle_base',
    match: (c) => /EmberLantern|Lantern/i.test(c.name),
    build: (c) => buildNeckBody(c, { lowFrac: 0.28, highFrac: 0.72, names: ['body', 'handle'] }),
  }),
  Object.freeze({
    id: 'tallow_candle_dish',
    pattern: 'handle_base',
    match: (c) => /TallowCandle/i.test(c.name),
    build: (c) => buildRimBase(c, { twoHanded: false, lowFrac: 0.25, highFrac: 0.65, names: ['base', 'stem'] }),
  }),

  // ── Bottles, candle holders, table lamps (neck and body) ──────────────────
  Object.freeze({
    id: 'bottle_neck_body',
    pattern: 'neck_body',
    match: (c) => /Bottle/i.test(c.name) || (c.horizRound && c.size.y >= 0.14 && c.size.y > c.horizMax * 1.6 && c.horizMax <= 0.14),
    build: (c) => buildNeckBody(c, { lowFrac: 0.34, highFrac: 0.87, names: ['body', 'neck'] }),
  }),
  Object.freeze({
    id: 'shaded_lamp_stem',
    pattern: 'neck_body',
    match: (c) => /ShadedTableLamp|CandleHolder/i.test(c.name),
    build: (c) => buildNeckBody(c, { lowFrac: 0.25, highFrac: 0.62, names: ['base', 'stem'] }),
  }),

  // ── Bare glasses, tumblers, inkwells (rim and base) ───────────────────────
  Object.freeze({
    id: 'bare_glass_rim_base',
    pattern: 'rim_base',
    match: (c) => /Tumbler|Inkwell|Glass|Mug|Cup/i.test(c.name) || (Boolean(c.anchors?.vessel) && c.horizRound && c.size.y >= 0.04 && c.size.y <= 0.18),
    build: (c) => buildRimBase(c, { twoHanded: false, lowFrac: 0.30, highFrac: 0.76, names: ['body', 'rim'] }),
  }),

  // ── Shallow dishes, bowls, ashtrays (rim edges) ───────────────────────────
  Object.freeze({
    id: 'shallow_dish_rim',
    pattern: 'rim_base',
    match: (c) => /Ashtray|SnackDish|Dish|Plate|Bowl|Saucer|Tray/i.test(c.name) || (c.horizRound && c.horizMax >= 0.08 && c.horizMax <= 0.22 && c.size.y <= c.horizMax * 0.45 && !/Newspaper|Footwear|Book|Tablet|Box|Laptop|Register|Typewriter|Phone/i.test(c.name)),
    build: (c) => buildDishRim(c, { twoHanded: false, names: ['rimRight', 'rimLeft'], rimFraction: 0.88 }),
  }),

  // ── Slender rods (pens, cigars, drumsticks, combs, remotes, tuning forks) ─
  Object.freeze({
    id: 'slender_rod_shaft',
    pattern: 'rod_shaft',
    match: (c) => /Pen|WritingInstrument|Cigar(?!Box|Cutter)|Drumstick|Comb|RemoteControl|TuningFork/i.test(c.name) || (c.maxDim >= 0.12 && c.midDim <= 0.055 && c.maxDim / Math.max(0.004, c.midDim) >= 2.6),
    build: (c) => buildRodShaft(c, { names: ['handle', 'shaft'] }),
  }),

  // ── Bread loaves & soft foods (two opposite sides, comfortable low grip) ──
  Object.freeze({
    id: 'bread_loaf_edges',
    pattern: 'opposite_edges',
    match: (c) => /Bread|Loaf|Baguette|Roll/i.test(c.name) || c.kind === 'bread',
    build: (c) => buildOppositeEdges(c, { names: ['rightEnd', 'leftEnd'], axis: 'auto', baseLift: Math.min(c.size.y, 0.055) }),
  }),

  // ── Books, tablets, boxes, laptops, footwear, balls, benchtop equipment ───
  Object.freeze({
    id: 'flat_or_box_opposite_edges',
    pattern: 'opposite_edges',
    match: (c) => c.maxDim <= 0.48,
    build: (c) => buildOppositeEdges(c, {
      names: /Book/i.test(c.name) ? ['foreEdge', 'spineEdge'] : ['rightSide', 'leftSide'],
      axis: 'auto',
      baseLift: c.size.y > 0.10 ? Math.min(0.056, c.size.y * 0.35) : Math.min(c.size.y, 0.056),
    }),
  }),
]);

/**
 * Resolves a natural giver + receiver grip pair for `prop`.
 *
 * When `prop` already declares >= 2 distinct grip anchors in `anchorsOf(prop).grips` and `force`
 * is false, returns those existing grips while still reporting `twoHanded` and `spillable` hints.
 * Otherwise evaluates `PASS_POINT_RULES` in order to synthesize two physically grounded grip
 * frames without modifying `prop`.
 */
export function passPointsOf(prop, { force = false } = {}) {
  if (!prop?.isObject3D) {
    return Object.freeze({ passable: false, pattern: 'unpassable', twoHanded: false, spillable: false, grips: Object.freeze([]), reason: 'prop must be a Three.js Object3D' });
  }
  const ctx = inspectProp(prop);
  const teaOrCupSaucer = Boolean(ctx.info.cupId || ctx.info.tea || ctx.kind === 'tea_glass' || ctx.kind === 'saucer' || /CoffeeSaucer|TeaCupAndSaucer/i.test(ctx.name));

  if (!force && ctx.existingGrips.length >= 2) {
    // Verify the existing grips are not coincident on the same side.
    const list = [...ctx.existingGrips];
    // For multi-grip books, handhelds, or vessels, prefer an opposite-edge or body+neck pair for indices 0/1 when present.
    const spineIdx = list.findIndex((g) => g.name === 'spine' && g.handPose === 'book_hold');
    const foreIdx = list.findIndex((g) => g.name === 'foreEdge' && g.handPose === 'book_hold');
    const leftIdx = list.findIndex((g) => g.name === 'left' && g.handPose === 'book_hold');
    const rightIdx = list.findIndex((g) => g.name === 'right' && g.handPose === 'book_hold');
    const neckIdx = list.findIndex((g) => g.name === 'neck');
    if (spineIdx >= 0 && foreIdx >= 0) {
      const a = list[spineIdx], b = list[foreIdx];
      list.splice(0, list.length, a, b, ...list.filter((x) => x !== a && x !== b));
    } else if (leftIdx >= 0 && rightIdx >= 0 && (leftIdx > 1 || rightIdx > 1)) {
      const a = list[leftIdx], b = list[rightIdx];
      list.splice(0, list.length, a, b, ...list.filter((x) => x !== a && x !== b));
    } else if (neckIdx >= 2) {
      const n = list[neckIdx];
      list.splice(neckIdx, 1);
      list.splice(1, 0, n);
    }
    const posOf = (g) => {
      const p = V(...g.origin);
      for (let o = g.node; o && o !== prop; o = o.parent) p.applyQuaternion(o.quaternion).add(o.position);
      return p;
    };
    const isDistinct = (a, b) => !(posOf(a).distanceTo(posOf(b)) < 0.015 && V(...a.z).dot(V(...b.z)) > 0.5);
    let pairFound = isDistinct(list[0], list[1]);
    if (!pairFound) {
      for (let i = 2; i < list.length; i++) {
        if (isDistinct(list[0], list[i])) {
          const d = list[i]; list.splice(i, 1); list.splice(1, 0, d);
          pairFound = true;
          break;
        }
      }
    }
    if (pairFound) {
      return Object.freeze({
        passable: true,
        pattern: 'declared',
        twoHanded: teaOrCupSaucer,
        spillable: ctx.spillable,
        grips: Object.freeze(list),
        reason: null,
      });
    }
  }

  for (const rule of PASS_POINT_RULES) {
    if (!rule.match(ctx)) continue;
    const res = rule.build(ctx);
    if (res.passable === false) {
      return Object.freeze({
        passable: false,
        pattern: res.pattern || 'unpassable',
        twoHanded: false,
        spillable: ctx.spillable,
        grips: Object.freeze([]),
        reason: res.reason || `${ctx.name || 'prop'} cannot be handed over`,
      });
    }
    return Object.freeze({
      passable: true,
      pattern: res.pattern,
      twoHanded: Boolean(res.twoHanded || teaOrCupSaucer),
      spillable: ctx.spillable,
      grips: res.grips,
      reason: null,
    });
  }

  return Object.freeze({
    passable: false,
    pattern: 'unpassable',
    twoHanded: false,
    spillable: ctx.spillable,
    grips: Object.freeze([]),
    reason: `${ctx.name || 'prop'} exceeds handheld size (${(ctx.maxDim * 100).toFixed(0)} cm) and declares fewer than two grips`,
  });
}

/** True when `prop` has or resolves a valid two-grip handover pair. */
export const isPassableProp = (prop, opts = {}) => passPointsOf(prop, opts).passable;

/**
 * Convenience helper that attaches the resolved pass-point grips to `prop` via `tagAnchors`.
 * Throws a `RangeError` with the refusal reason if `prop` is unpassable.
 */
export function attachPassPoints(prop, opts = {}) {
  const info = passPointsOf(prop, opts);
  if (!info.passable) throw new RangeError(`attachPassPoints: ${info.reason}`);
  if (info.pattern !== 'declared') {
    const existing = anchorsOf(prop)?.grips ?? [];
    const existingNames = new Set(existing.map((g) => g.name).filter(Boolean));
    const toAdd = info.grips
      .filter((g) => !existingNames.has(g.name))
      .map((g) => ({
        node: g.node,
        at: [...g.origin],
        y: [...g.y],
        z: [...g.z],
        radius: g.radius,
        length: g.length,
        hands: g.hands,
        role: g.role,
        handPose: g.handPose,
        name: g.name,
      }));
    if (toAdd.length) tagAnchors(prop, { grips: toAdd });
  }
  return info;
}
