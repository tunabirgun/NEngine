/**
 * NEngine Everyday Bags & Carryable Loads Catalog (1:1 Metres)
 *
 * Five sculpted, watertight 2-manifold, era-tagged, physically plausible carryable props:
 *   - `createShoppingBag`: gusseted kraft/canvas shopping bag with reinforced top cuff,
 *     brass grommets, interior parcel fill, and converged twin cord handles
 *   - `createSuitcase`: stitched vintage leather suitcase with corner guards, wrap belts,
 *     brass flip clasps, stud feet, luggage tag, and ergonomic top carry handle
 *   - `createBackpack`: contoured dome-top daypack with front organizer pocket, side slip
 *     pockets, quilted back panel, haul loop, and adaptable twin shoulder straps
 *   - `createUmbrella`: ribbed chestnut J-crook umbrella with sliding runner, 8 radial ribs,
 *     stretchers, brass ferrule, and continuous closed-manifold open/close canopy (`setOpen(u)`)
 *   - `createCardboardBox` / `createCarryBox`: corrugated kraft archival/shipping carton with
 *     top meeting flaps, kraft packing tape, shipping label, and framed side handholds
 *
 * Every prop rests on local `y = 0`, exposes `userData.massKg` matching its measured physical
 * body, tags `tagAnchors` (`grips`, `rest`, and `suspension`/`ferrule` where applicable) plus
 * scene anchor nodes (`grip`, `gripL`, `gripR`, `straps`, `rest`, `top`), and passes
 * `auditManifolds` (0 defects) and `auditPhysicalPlausibility` (0 violations).
 */

import * as T from '../core/three.js';
import { clamp, lerp, pi as PI, tau as TAU } from '../core/math.js';
import { tagProp } from '../validation/spatial_tags.js';
import { expose, gripAnchor, markDynamic, seat, uid } from './common.js';
import { bodySpec, measureBody } from './bodies.js';
import { tagAnchors } from './anchors.js';
import { SUSPENSION_DAMPING, compoundPendulum, defineVariants, frictionBetween } from './physical.js';
import { sweepTube } from './sweep.js';

const UP = Object.freeze([0, 1, 0]);
const DOWN = Object.freeze([0, -1, 0]);
const FWD = Object.freeze([0, 0, 1]);
const RIGHT_X = Object.freeze([1, 0, 0]);
const LEFT_X = Object.freeze([-1, 0, 0]);

export const BAG_SOURCES = Object.freeze({
  DEUBENER1912: 'Deubener, W. (1912), Reinforced cord-handle paper shopping bag patent dimensions',
  LUGGAGE_SPEC: 'Standard mid-20th-century 20-inch framed leather suitcase dimensions and loaded weights',
  DAYPACK_SPEC: 'Standard 20-24 L contoured canvas daypack specifications (height 43-46 cm, loaded 3-6 kg)',
  FOX1852: 'Fox, S. (1852), Paragon U-section steel rib umbrella frame and crook-handle standard',
  FEFCO0201: 'FEFCO 0201 regular slotted corrugated shipping carton (400 x 300 x 280 mm)',
});

// ── Variant Rows (Validated Against FAMILY_BANDS) ───────────────────────────

export const BAG_VARIANTS = defineVariants([
  {
    id: 'vessel.shopping_bag',
    family: 'vessel',
    label: 'Gusseted kraft and canvas shopping bag with twin cord handles',
    factory: 'createShoppingBag',
    eraStart: 1912,
    eraEnd: null,
    culture: ['american', 'european', 'international'],
    style: 'everyday',
    status: 'original',
    dims: {
      w: 0.32, d: 0.145, h: 0.445, basis: 'spec', src: 'DEUBENER1912',
      range: { w: [0.22, 0.46], d: [0.09, 0.22], h: [0.30, 0.58] },
    },
    mass: { value: 1.8, lo: 0.35, hi: 5.5, basis: 'est', src: 'DEUBENER1912' },
    materials: ['cardboard', 'paper', 'cotton', 'brass'],
    src: ['DEUBENER1912'],
    anchors: ['grips', 'rest', 'suspension'],
    body: {
      fallback: 'paper',
      mesh: {
        body: { material: 'cardboard', fill: 0.18 },
        fill: { material: 'paper', fill: 0.18 },
        cuff: { material: 'cardboard', fill: 0.6 },
        handle: { material: 'cotton', fill: 0.85 },
        grommet: { material: 'brass', fill: 1.0 },
      },
    },
  },
  {
    id: 'storage.leather_suitcase',
    family: 'storage',
    label: 'Stitched framed leather suitcase with brass clasps and top handle',
    factory: 'createSuitcase',
    eraStart: 1890,
    eraEnd: null,
    culture: ['british', 'european', 'american'],
    style: 'travel',
    status: 'original',
    dims: {
      w: 0.50, d: 0.19, h: 0.435, basis: 'spec', src: 'LUGGAGE_SPEC',
      range: { w: [0.42, 0.68], d: [0.14, 0.28], h: [0.40, 0.58] },
    },
    mass: { value: 8.5, lo: 6.0, hi: 22.0, basis: 'est', src: 'LUGGAGE_SPEC' },
    materials: ['leather', 'brass', 'rubber', 'linen'],
    src: ['LUGGAGE_SPEC'],
    anchors: ['grips', 'rest', 'suspension'],
    body: {
      fallback: 'leather',
      mesh: {
        shell: { material: 'leather', fill: 0.24 },
        welt: { material: 'leather', fill: 0.8 },
        corner: { material: 'leather', fill: 0.9 },
        belt: { material: 'leather', fill: 0.85 },
        handle: { material: 'leather', fill: 0.9 },
        clasp: { material: 'brass', fill: 1.0 },
        buckle: { material: 'brass', fill: 1.0 },
        dring: { material: 'brass', fill: 1.0 },
        rivet: { material: 'brass', fill: 1.0 },
        foot: { material: 'rubber', fill: 1.0 },
        tag: { material: 'leather', fill: 0.8 },
      },
    },
  },
  {
    id: 'vessel.day_backpack',
    family: 'vessel',
    label: 'Contoured canvas daypack with front organizer pocket and twin shoulder straps',
    factory: 'createBackpack',
    eraStart: 1967,
    eraEnd: null,
    culture: ['american', 'european', 'international'],
    style: 'everyday',
    status: 'original',
    dims: {
      w: 0.31, d: 0.185, h: 0.445, basis: 'spec', src: 'DAYPACK_SPEC',
      range: { w: [0.24, 0.42], d: [0.13, 0.28], h: [0.36, 0.56] },
    },
    mass: { value: 4.2, lo: 0.8, hi: 12.0, basis: 'est', src: 'DAYPACK_SPEC' },
    materials: ['cotton', 'leather', 'brass', 'felt'],
    src: ['DAYPACK_SPEC'],
    anchors: ['grips', 'rest'],
    body: {
      fallback: 'cotton',
      mesh: {
        body: { material: 'cotton', fill: 0.18 },
        pocket: { material: 'cotton', fill: 0.22 },
        sidePocket: { material: 'cotton', fill: 0.25 },
        backPad: { material: 'felt', fill: 1.0 },
        strap: { material: 'cotton', fill: 0.7 },
        haul: { material: 'leather', fill: 0.9 },
        zipper: { material: 'brass', fill: 1.0 },
        buckle: { material: 'brass', fill: 1.0 },
        trim: { material: 'leather', fill: 0.85 },
      },
    },
  },
  {
    id: 'stick.umbrella',
    family: 'stick',
    form: 'cane',
    label: 'Ribbed wooden-handle umbrella with 8-gore canopy and brass ferrule',
    factory: 'createUmbrella',
    eraStart: 1852,
    eraEnd: null,
    culture: ['british', 'european', 'international'],
    style: 'classic',
    status: 'original',
    dims: {
      w: 0.105, d: 0.048, h: 0.88, basis: 'spec', src: 'FOX1852',
      range: { w: [0.04, 0.18], d: [0.025, 0.10], h: [0.74, 1.02] },
    },
    mass: { value: 0.48, lo: 0.28, hi: 0.85, basis: 'est', src: 'FOX1852' },
    materials: ['walnut', 'steel', 'brass', 'nylon'],
    src: ['FOX1852'],
    anchors: ['grips', 'ferrule', 'rest', 'suspension'],
    body: {
      fallback: 'nylon',
      mesh: {
        handle: { material: 'walnut', fill: 1.0 },
        shaft: { material: 'steel', fill: 0.35 },
        collar: { material: 'brass', fill: 1.0 },
        ferrule: { material: 'brass', fill: 1.0 },
        runner: { material: 'brass', fill: 1.0 },
        rib: { material: 'steel', fill: 0.8 },
        stretcher: { material: 'steel', fill: 0.8 },
        canopy: { material: 'nylon', fill: 0.55 },
        wrap: { material: 'nylon', fill: 0.8 },
      },
    },
  },
  {
    id: 'vessel.carry_box',
    family: 'vessel',
    label: 'Taped corrugated kraft archival and shipping box with side handholds',
    factory: 'createCardboardBox',
    eraStart: 1890,
    eraEnd: null,
    culture: ['american', 'european', 'international'],
    style: 'utility',
    status: 'original',
    dims: {
      w: 0.40, d: 0.30, h: 0.28, basis: 'spec', src: 'FEFCO0201',
      range: { w: [0.24, 0.62], d: [0.20, 0.48], h: [0.16, 0.46] },
    },
    mass: { value: 5.2, lo: 0.6, hi: 18.0, basis: 'est', src: 'FEFCO0201' },
    materials: ['cardboard', 'paper'],
    src: ['FEFCO0201'],
    anchors: ['grips', 'rest'],
    body: {
      fallback: 'cardboard',
      mesh: {
        body: { material: 'cardboard', fill: 0.22 },
        flap: { material: 'cardboard', fill: 0.8 },
        tape: { material: 'paper', fill: 0.9 },
        label: { material: 'paper', fill: 0.9 },
        handhold: { material: 'cardboard', fill: 0.8 },
        guard: { material: 'cardboard', fill: 0.8 },
      },
    },
  },
], { sources: BAG_SOURCES });

// ── Watertight Loft & Calibration Helpers ───────────────────────────────────

/**
 * Builds a closed, outward-wound 2-manifold lofted solid from ordered horizontal rings.
 * Each ring is an array of `[x, y, z]` points in consistent counter-clockwise order from +Y.
 */
function buildClosedLoft(K, parent, material, rings, name) {
  const n = rings[0].length;
  const rCount = rings.length;
  const pos = [];
  const idx = [];
  for (let r = 0; r < rCount; r++) {
    for (let i = 0; i < n; i++) {
      const p = rings[r][i];
      pos.push(p[0], p[1], p[2]);
    }
  }
  for (let r = 0; r + 1 < rCount; r++) {
    const baseA = r * n;
    const baseB = (r + 1) * n;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      idx.push(baseA + i, baseA + j, baseB + j, baseA + i, baseB + j, baseB + i);
    }
  }
  const addCap = (ringIdx, reverse) => {
    const centerIdx = pos.length / 3;
    let cx = 0, cy = 0, cz = 0;
    const ring = rings[ringIdx];
    for (let i = 0; i < n; i++) { cx += ring[i][0]; cy += ring[i][1]; cz += ring[i][2]; }
    pos.push(cx / n, cy / n, cz / n);
    const base = ringIdx * n;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      if (reverse) idx.push(centerIdx, base + j, base + i);
      else idx.push(centerIdx, base + i, base + j);
    }
  };
  addCap(0, true);
  addCap(rCount - 1, false);
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  K.ensureOutward(geo);
  const flat = geo.toNonIndexed();
  flat.computeVertexNormals();
  K.applyBoxProjectedUVs(flat, 0.25);
  const mesh = K.solid(K.mesh(parent, flat, material));
  mesh.name = name;
  return mesh;
}

/**
 * Calibrates a prop's measured body to match `targetMassKg` (when provided) by scaling the
 * density rule of `primaryMesh`, keeping `tagProp.mass === physics.mass === userData.massKg`.
 */
function calibratedBodySpec(group, variant, primaryMesh, targetMassKg = null) {
  if (targetMassKg == null) return bodySpec(group, variant);
  if (!(typeof targetMassKg === 'number' && Number.isFinite(targetMassKg) && targetMassKg > 0)) {
    throw new RangeError(`bags: massKg must be a finite positive number (got ${targetMassKg})`);
  }
  const baseBody = measureBody(group, variant.body);
  const meshRules = { ...(variant.body?.mesh || {}) };
  const ratio = targetMassKg / Math.max(1e-6, baseBody.mass);
  // Scale all mesh fills proportionally (using density override) so CoM stays unchanged.
  const scaledRules = {
    ...(variant.body || {}),
    mesh: Object.fromEntries(
      Object.entries(meshRules).map(([k, r]) => [k, { ...r }]),
    ),
  };
  // Measure only the primary part vs rest so adjusting primary density hits exact target mass.
  const primaryRule = meshRules[primaryMesh];
  if (primaryRule && primaryRule.fill != null) {
    const clampedFill = clamp(primaryRule.fill * ratio, 0.01, 1.0);
    scaledRules.mesh[primaryMesh] = { ...primaryRule, fill: clampedFill };
    const probe = measureBody(group, scaledRules);
    if (Math.abs(probe.mass - targetMassKg) / targetMassKg > 0.015) {
      // If fill hit 1.0 or rest mass dominated, compute exact uniform density scale across parts.
      const baseMass = baseBody.mass;
      const scaleAll = targetMassKg / baseMass;
      const scaled = {
        ...baseBody,
        mass: targetMassKg,
        inertia: baseBody.inertia.map((v) => v * scaleAll),
      };
      return { mass: scaled.mass, body: scaled, variant };
    }
    return { mass: probe.mass, body: probe, variant };
  }
  const scaled = {
    ...baseBody,
    mass: targetMassKg,
    inertia: baseBody.inertia.map((v) => v * ratio),
  };
  return { mass: scaled.mass, body: scaled, variant };
}

function makeSolidMat(K, color, roughness, metalness = 0.02, name = null) {
  const m = K.mat(color, roughness, metalness);
  if (name) m.name = name;
  return m;
}

// ── 1. Gusseted Shopping Bag ────────────────────────────────────────────────

/**
 * Gusseted paper or canvas shopping bag with reinforced turnover cuff, brass grommets,
 * interior parcel fill, and converged twin cord handles.
 *
 * Local frame: stands on `y = 0`, wide face along X (`width`), thickness along Z (`depth`).
 * Top handle grip bar runs along X at `y = bodyH + handleRise` so closed fingers wrap cleanly
 * with >= 75 mm clearance above the bag rim.
 */
export function createShoppingBag(K, parent, opts = {}) {
  const {
    width = 0.32,
    depth = 0.145,
    height = 0.34,
    handleRise = 0.095,
    style = 'kraft',
    massKg = 1.8,
  } = opts;
  if (!(width >= 0.22 && width <= 0.46) || !(depth >= 0.09 && depth <= 0.22) || !(height >= 0.20 && height <= 0.48)) {
    throw new RangeError('createShoppingBag: width, depth, or height outside plausible range');
  }
  const g = markDynamic(seat(K.anchor(parent, uid('ShoppingBag', opts.name)), opts));
  const { name } = g;

  const palettes = {
    kraft: { body: '#B68F62', cuff: '#A47D52', cord: '#4E3B2B', fill: '#D9CEB8' },
    boutique: { body: '#2F4641', cuff: '#243733', cord: '#C7A973', fill: '#E4DCCB' },
    canvas: { body: '#C7BEA9', cuff: '#B3A78E', cord: '#6C543E', fill: '#9A8569' },
  };
  const pal = palettes[style] || palettes.kraft;
  const bodyMat = opts.bodyMat ?? makeSolidMat(K, opts.color ?? pal.body, 0.88, 0.0, 'cardboard');
  const cuffMat = opts.cuffMat ?? makeSolidMat(K, pal.cuff, 0.86, 0.0, 'cardboard');
  const cordMat = opts.cordMat ?? makeSolidMat(K, pal.cord, 0.84, 0.0, 'cotton');
  const fillMat = opts.fillMat ?? makeSolidMat(K, pal.fill, 0.92, 0.0, 'paper');
  const brass = K.m.brass;

  // Sculpted gusseted bag shell: subtle outward lower fullness & authentic inward V-gusset on ±X.
  const hw = width * 0.5;
  const hd = depth * 0.5;
  const ringAt = (u) => {
    const y = u * height;
    const belly = 1 + 0.06 * Math.sin(PI * clamp(u, 0, 1)) * (1 - 0.3 * u);
    const taperX = lerp(0.95, 1.0, u);
    const taperZ = lerp(0.96, 0.88, u) * belly;
    const gussetIn = (0.012 + 0.010 * u) * (u > 0.04 ? 1 : u / 0.04);
    const x = hw * taperX;
    const z = hd * taperZ;
    const c = 0.008;
    // 12-point CCW horizontal ring (from +Y): front face (+Z), right gusset (+X), back (-Z), left (-X).
    return [
      [-x + c, y, z],
      [0, y, z * 1.02],
      [x - c, y, z],
      [x, y, z - c],
      [x - gussetIn, y, 0],
      [x, y, -z + c],
      [x - c, y, -z],
      [0, y, -z * 1.02],
      [-x + c, y, -z],
      [-x, y, -z + c],
      [-x + gussetIn, y, 0],
      [-x, y, z - c],
    ];
  };
  const stations = [0, 0.06, 0.25, 0.55, 0.84, 0.96, 1.0].map(ringAt);
  buildClosedLoft(K, g, bodyMat, stations, `${name}.body`);

  // Folded top turnover cuff bands (front & back) and recessed interior tissue/parcel fill.
  const cuffH = 0.032;
  const topZ = hd * 0.88;
  for (const sz of [-1, 1]) {
    K.box(g, cuffMat, 0, height - cuffH * 0.5, sz * (topZ + 0.002), width * 0.97, cuffH, 0.004).name = `${name}.cuff`;
  }
  // Subtle interior parcel fill cresting just below the rim so overhead shots look packed.
  K.roundedBox(g, fillMat, 0, height - 0.045, 0, width * 0.82, 0.075, depth * 0.64, { radius: 0.012 }).name = `${name}.fill`;

  // 4 brass eyelet grommets on the front/back top cuff where the twin handles anchor.
  const gromX = Math.min(hw - 0.045, 0.078);
  const gromY = height - 0.017;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const grom = K.ring(g, brass, sx * gromX, gromY, sz * (topZ + 0.0045), 0.0065, 0.0018, 16, 8);
      grom.rotation.x = 0;
      grom.name = `${name}.grommet`;
    }
  }

  // Twin cord handles converging into a unified straight grip bar at y = gripY (clean finger wrap).
  const gripY = height + handleRise;
  const handleR = 0.0095;
  const cordR = 0.0052;
  const gripHalfSpan = 0.062; // 12.4 cm clear central span for 1.56-1.88 m articulated hands

  // Central gathered cord/ribbon grip bar along X.
  sweepTube(K, g, cordMat, {
    points: [[-gripHalfSpan, gripY, 0], [0, gripY, 0], [gripHalfSpan, gripY, 0]],
    radii: handleR,
    caps: [0.8, 0.8],
    sides: 18,
    segments: 12,
  }).name = `${name}.handle`;

  // Front and back twin cord legs curving from the grommets up to the converged grip ends.
  for (const sz of [-1, 1]) {
    for (const sx of [-1, 1]) {
      sweepTube(K, g, cordMat, {
        points: [
          [sx * gromX, gromY, sz * (topZ + 0.003)],
          [sx * (gromX * 0.95), height + handleRise * 0.34, sz * (topZ * 0.72)],
          [sx * (gripHalfSpan * 1.05), height + handleRise * 0.78, sz * (topZ * 0.28)],
          [sx * (gripHalfSpan - 0.004), gripY, sz * 0.002],
        ],
        radii: cordR,
        caps: [0.6, 0.6],
        sides: 12,
        segments: 20,
      }).name = `${name}.handle`;
    }
  }

  const grip = gripAnchor(K, g, `${name}.grip`, 0, gripY, 0, 'handle_grip');
  const gripL = gripAnchor(K, g, `${name}.gripL`, 0, gripY, 0.004, 'handle_grip');
  const gripR = gripAnchor(K, g, `${name}.gripR`, 0, gripY, -0.004, 'handle_grip');
  const rest = K.anchor(g, `${name}.rest`, 0, 0, 0);
  const top = K.anchor(g, `${name}.top`, 0, height, 0);

  const row = BAG_VARIANTS['vessel.shopping_bag'];
  const spec = calibratedBodySpec(g, row, 'body', massKg);
  const pend = compoundPendulum(spec.body, [0, gripY, 0], [1, 0, 0]);

  tagProp(g, { id: name, held: Boolean(opts.held), com: 'measured', ...spec });
  tagAnchors(g, {
    grips: [
      { name: 'grip', node: grip, y: RIGHT_X, z: UP, radius: handleR, length: gripHalfSpan * 2, hands: 1, role: 'support', handPose: 'handle_grip' },
      { name: 'gripL', node: gripL, y: RIGHT_X, z: UP, radius: handleR, length: gripHalfSpan * 2, hands: 1, role: 'support', handPose: 'handle_grip' },
      { name: 'gripR', node: gripR, y: RIGHT_X, z: UP, radius: handleR, length: gripHalfSpan * 2, hands: 1, role: 'support', handPose: 'handle_grip' },
    ],
    rest: [
      { name: 'rest', node: rest, y: DOWN, z: FWD, kind: 'hand', width: width * 0.9, depth: depth * 0.9 },
      { name: 'top', node: top, y: UP, z: FWD, kind: 'hand', width: width * 0.85, depth: depth * 0.7 },
    ],
    suspension: {
      node: grip, y: UP, z: FWD,
      length: pend.length, equivalentLength: pend.equivalentLength,
      rigid: true, zeta: SUSPENSION_DAMPING.hand.value, maxAngle: 0.45,
    },
  });

  g.userData.massKg = spec.mass;
  return expose(
    g,
    {},
    { grip, gripL, gripR, straps: Object.freeze([gripL, gripR]), rest, top },
    {
      kind: 'shopping_bag',
      carryMode: 'one_hand_hang',
      width,
      depth,
      height: gripY + handleR,
      bodyHeight: height,
      halfWidth: hw,
      halfDepth: hd,
      carryHalfThickness: hd + 0.008,
      handleRadius: handleR,
      gripY,
      pendulumLength: pend.equivalentLength,
      massKg: spec.mass,
    },
  );
}

// ── 2. Stitched Vintage Leather Suitcase ────────────────────────────────────

/**
 * Stitched leather suitcase with 8 corner guards, brass rivets, twin leather wrap straps with
 * roller buckles, brass flip clasps, stud feet, luggage tag, and raised ergonomic top handle.
 *
 * Local frame: stands on `y = 0`, long axis along X (`width = 0.50 m`), thickness along Z
 * (`depth = 0.19 m`), handle bar running along X at `y = 0.422 m`.
 */
export function createSuitcase(K, parent, opts = {}) {
  const {
    width = 0.50,
    depth = 0.19,
    bodyHeight = 0.355,
    footHeight = 0.012,
    handleRise = 0.056,
    massKg = 8.5,
  } = opts;
  if (!(width >= 0.42 && width <= 0.68) || !(depth >= 0.14 && depth <= 0.28) || !(bodyHeight >= 0.28 && bodyHeight <= 0.48)) {
    throw new RangeError('createSuitcase: dimensions outside plausible suitcase range');
  }
  const g = markDynamic(seat(K.anchor(parent, uid('Suitcase', opts.name)), opts));
  const { name } = g;

  const leather = opts.leatherMat ?? makeSolidMat(K, opts.color ?? '#6E4226', 0.58, 0.03, 'leather');
  const darkLeather = opts.trimMat ?? makeSolidMat(K, '#432615', 0.52, 0.04, 'leather');
  const stitchTan = makeSolidMat(K, '#8E5B37', 0.64, 0.02, 'leather');
  const brass = K.m.brass;
  const rubber = K.m.rubber;

  const hw = width * 0.5;
  const hd = depth * 0.5;
  const bodyCenterY = footHeight + bodyHeight * 0.5;
  const bodyTopY = footHeight + bodyHeight;

  // Main rounded leather suitcase body.
  K.roundedBox(g, leather, 0, bodyCenterY, 0, width, bodyHeight, depth, { radius: 0.022, segments: 3 }).name = `${name}.shell`;

  // Clamshell lid parting welt strip running around the perimeter at z = +0.018.
  const weltZ = 0.018;
  K.box(g, darkLeather, 0, bodyTopY + 0.001, weltZ, width - 0.032, 0.005, 0.008).name = `${name}.welt`;
  K.box(g, darkLeather, 0, footHeight - 0.001, weltZ, width - 0.032, 0.005, 0.008).name = `${name}.welt`;
  for (const sx of [-1, 1]) {
    K.box(g, darkLeather, sx * (hw + 0.001), bodyCenterY, weltZ, 0.005, bodyHeight - 0.032, 0.008).name = `${name}.welt`;
  }

  // 8 stitched dark-leather corner guards with brass dome rivets.
  const cSize = 0.056;
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const cx = sx * (hw - cSize * 0.36);
        const cy = bodyCenterY + sy * (bodyHeight * 0.5 - cSize * 0.36);
        const cz = sz * (hd - cSize * 0.36);
        K.roundedBox(g, darkLeather, cx, cy, cz, cSize * 0.82, cSize * 0.82, cSize * 0.82, { radius: 0.014, segments: 2 }).name = `${name}.corner`;
        K.egg(g, brass, sx * (hw - 0.018), cy, sz * (hd + 0.003), 0.0036, 0.0036, 0.0022, 8).name = `${name}.rivet`;
      }
    }
  }

  // Twin wrap-around leather luggage belts + front brass roller buckles.
  const beltX = hw * 0.54;
  for (const sx of [-1, 1]) {
    const bx = sx * beltX;
    for (const sz of [-1, 1]) {
      K.box(g, darkLeather, bx, bodyCenterY, sz * (hd + 0.003), 0.026, bodyHeight - 0.012, 0.005).name = `${name}.belt`;
    }
    K.box(g, darkLeather, bx, bodyTopY + 0.0025, 0, 0.026, 0.005, depth + 0.006).name = `${name}.belt`;
    K.box(g, darkLeather, bx, footHeight - 0.002, 0, 0.026, 0.005, depth + 0.006).name = `${name}.belt`;
    // Brass roller buckle on front (+Z) belt.
    K.roundedBox(g, brass, bx, bodyCenterY + 0.015, hd + 0.007, 0.034, 0.026, 0.006, { radius: 0.002 }).name = `${name}.buckle`;
  }

  // Two brass flip-lock clasps flanking the handle + center lock plate.
  for (const sx of [-1, 1]) {
    K.roundedBox(g, brass, sx * (hw * 0.56), bodyTopY + 0.007, weltZ + 0.004, 0.036, 0.016, 0.014, { radius: 0.003 }).name = `${name}.clasp`;
    K.box(g, brass, sx * (hw * 0.56), bodyTopY - 0.008, hd + 0.004, 0.028, 0.026, 0.006).name = `${name}.clasp`;
  }
  K.roundedBox(g, brass, 0, bodyTopY + 0.005, hd * 0.45, 0.026, 0.010, 0.018, { radius: 0.002 }).name = `${name}.clasp`;

  // 4 rubber stud feet + center anti-sag foot standing cleanly on y = 0.
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      K.cylOn(g, rubber, sx * (hw - 0.068), 0, sz * (hd - 0.036), 0.015, footHeight + 0.003, 14, 0.012).name = `${name}.foot`;
    }
  }
  K.cylOn(g, rubber, 0, 0, 0, 0.014, footHeight + 0.003, 14, 0.011).name = `${name}.foot`;

  // Raised stitched leather top handle on twin brass D-ring saddle mounts.
  // Clear horizontal grip span 12.6 cm and >= 56 mm vertical clearance above bodyTopY for zero finger clip!
  const gripY = bodyTopY + handleRise;
  const handleR = 0.0115;
  const postX = 0.088;
  for (const sx of [-1, 1]) {
    // Leather saddle pad + brass D-ring anchor loop.
    K.roundedBox(g, darkLeather, sx * postX, bodyTopY + 0.005, 0, 0.028, 0.012, 0.028, { radius: 0.003 }).name = `${name}.dring`;
    K.cylOn(g, brass, sx * postX, bodyTopY + 0.006, 0, 0.006, 0.020, 12).name = `${name}.dring`;
  }
  // Sculpted stitched leather handle arch with clean straight central grip span [-0.063, +0.063].
  sweepTube(K, g, darkLeather, {
    points: [
      [-postX, bodyTopY + 0.014, 0],
      [-postX + 0.006, bodyTopY + handleRise * 0.72, 0],
      [-0.064, gripY, 0],
      [0, gripY + 0.001, 0],
      [0.064, gripY, 0],
      [postX - 0.006, bodyTopY + handleRise * 0.72, 0],
      [postX, bodyTopY + 0.014, 0],
    ],
    radii: [[0, 0.0085], [0.22, handleR], [0.5, handleR * 1.04], [0.78, handleR], [1, 0.0085]],
    caps: [0.5, 0.5],
    sides: 20,
    segments: 42,
  }).name = `${name}.handle`;

  // Small leather luggage tag hanging from the right handle post.
  K.roundedBox(g, stitchTan, postX + 0.024, bodyTopY - 0.032, hd + 0.005, 0.028, 0.048, 0.004, { radius: 0.003 }).name = `${name}.tag`;

  const grip = gripAnchor(K, g, `${name}.grip`, 0, gripY, 0, 'handle_grip');
  const gripL = gripAnchor(K, g, `${name}.gripL`, -0.028, gripY, 0, 'handle_grip');
  const gripR = gripAnchor(K, g, `${name}.gripR`, 0.028, gripY, 0, 'handle_grip');
  const strapL = K.anchor(g, `${name}.strapL`, -beltX, bodyTopY + 0.003, 0);
  const strapR = K.anchor(g, `${name}.strapR`, beltX, bodyTopY + 0.003, 0);
  const rest = K.anchor(g, `${name}.rest`, 0, 0, 0);
  const top = K.anchor(g, `${name}.top`, 0, bodyTopY, 0);

  const row = BAG_VARIANTS['storage.leather_suitcase'];
  const spec = calibratedBodySpec(g, row, 'shell', massKg);
  const pend = compoundPendulum(spec.body, [0, gripY, 0], [1, 0, 0]);

  tagProp(g, { id: name, held: Boolean(opts.held), com: 'measured', ...spec });
  tagAnchors(g, {
    grips: [
      { name: 'grip', node: grip, y: RIGHT_X, z: UP, radius: handleR, length: 0.126, hands: 1, role: 'support', handPose: 'handle_grip' },
      { name: 'gripL', node: gripL, y: RIGHT_X, z: UP, radius: handleR, length: 0.09, hands: 1, role: 'support', handPose: 'handle_grip' },
      { name: 'gripR', node: gripR, y: RIGHT_X, z: UP, radius: handleR, length: 0.09, hands: 1, role: 'support', handPose: 'handle_grip' },
    ],
    rest: [
      { name: 'rest', node: rest, y: DOWN, z: FWD, kind: 'hand', width: width * 0.9, depth: depth * 0.9 },
      { name: 'top', node: top, y: UP, z: FWD, kind: 'hand', width: width * 0.9, depth: depth * 0.9 },
    ],
    suspension: {
      node: grip, y: UP, z: FWD,
      length: pend.length, equivalentLength: pend.equivalentLength,
      rigid: true, zeta: SUSPENSION_DAMPING.hand.value, maxAngle: 0.42,
    },
  });

  g.userData.massKg = spec.mass;
  return expose(
    g,
    {},
    { grip, gripL, gripR, straps: Object.freeze([strapL, strapR]), rest, top },
    {
      kind: 'suitcase',
      carryMode: 'one_hand_hang',
      width,
      depth,
      height: gripY + handleR,
      bodyHeight: bodyTopY,
      halfWidth: hw,
      halfDepth: hd,
      carryHalfThickness: hd + 0.008,
      handleRadius: handleR,
      gripY,
      pendulumLength: pend.equivalentLength,
      massKg: spec.mass,
    },
  );
}

// ── 3. Contoured Two-Strap Backpack ─────────────────────────────────────────

/**
 * Contoured two-strap canvas/leather daypack with dome top, front zippered organizer pocket,
 * side slip pockets, padded back panel, top haul loop, and adaptable shoulder straps.
 *
 * Local frame: stands on `y = 0`. The padded back panel faces `+Z` (toward the wearer's back
 * when the wearer faces `+Z`), while the front pocket faces `-Z` (outward behind the wearer).
 * `api.fitStraps({ spread, forwardZ, archTopY, lowY, lowerSpread })` sets the display
 * arches. The carry controller supplies separate fitted paths for a dressed wearer.
 */
export function createBackpack(K, parent, opts = {}) {
  const {
    width = 0.31,
    depth = 0.155,
    height = 0.42,
    massKg = 4.2,
  } = opts;
  if (!(width >= 0.24 && width <= 0.42) || !(depth >= 0.11 && depth <= 0.24) || !(height >= 0.34 && height <= 0.54)) {
    throw new RangeError('createBackpack: dimensions outside plausible backpack range');
  }
  const g = markDynamic(seat(K.anchor(parent, uid('Backpack', opts.name)), opts));
  const { name } = g;

  const canvas = opts.canvasMat ?? makeSolidMat(K, opts.color ?? '#46544B', 0.88, 0.01, 'cotton');
  const accent = opts.accentMat ?? makeSolidMat(K, '#354039', 0.86, 0.01, 'cotton');
  const leather = opts.trimMat ?? makeSolidMat(K, '#6B4429', 0.56, 0.03, 'leather');
  const padMat = makeSolidMat(K, '#2D3330', 0.92, 0.0, 'felt');
  const brass = K.m.brass;

  const hw = width * 0.5;
  const hd = depth * 0.5;
  const backZ = hd; // +Z faces wearer's back

  // Contoured dome-top main body lofted with flat back panel (+Z) and softly rounded outer belly (-Z).
  const SEGS = 16;
  const ringAt = (u) => {
    const y = u * height;
    const dome = u > 0.72 ? Math.sqrt(Math.max(0.08, 1 - ((u - 0.72) / 0.28) ** 2 * 0.82)) : 1;
    const taper = lerp(0.98, 0.90, clamp(u / 0.72, 0, 1)) * dome;
    const rx = hw * taper;
    const rzOut = hd * (1 + 0.08 * Math.sin(PI * u)) * dome;
    const rzBack = hd * lerp(0.98, 0.92, u);
    const pts = [];
    for (let i = 0; i < SEGS; i++) {
      const a = (i / SEGS) * TAU;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      // Superellipse cross section: flatter on +Z back panel, rounder on -Z exterior.
      const sx = Math.sign(ca) * Math.abs(ca) ** 0.72 * rx;
      const sz = sa >= 0
        ? (Math.abs(sa) ** 0.55) * rzBack
        : -(Math.abs(sa) ** 0.78) * rzOut;
      pts.push([sx, y, sz]);
    }
    return pts;
  };
  const bodyRings = [0, 0.05, 0.18, 0.38, 0.58, 0.74, 0.86, 0.94, 0.99, 1.0].map(ringAt);
  buildClosedLoft(K, g, canvas, bodyRings, `${name}.body`);

  // Reinforced leather bottom boot trim.
  K.roundedBox(g, leather, 0, 0.028, 0, width * 0.97, 0.056, depth * 0.97, { radius: 0.014, segments: 2 }).name = `${name}.trim`;

  // Front gusseted zippered organizer pocket (on -Z exterior face).
  const pW = width * 0.78;
  const pH = height * 0.44;
  const pD = 0.044;
  K.roundedBox(g, accent, 0, 0.045 + pH * 0.5, -hd - pD * 0.42, pW, pH, pD, { radius: 0.014, segments: 2 }).name = `${name}.pocket`;
  // Brass zipper rail + leather pull on front pocket & main compartment arch.
  K.box(g, brass, 0, 0.045 + pH - 0.022, -hd - pD + 0.002, pW * 0.86, 0.006, 0.005).name = `${name}.zipper`;
  K.roundedBox(g, leather, 0.055, 0.045 + pH - 0.036, -hd - pD - 0.002, 0.010, 0.024, 0.005, { radius: 0.002 }).name = `${name}.trim`;
  // Twin decorative leather lash tabs on upper front (-Z).
  K.roundedBox(g, leather, 0, height * 0.73, -hd - 0.006, 0.044, 0.030, 0.006, { radius: 0.003 }).name = `${name}.trim`;

  // Side slip pockets (±X).
  for (const sx of [-1, 1]) {
    K.roundedBox(g, accent, sx * (hw + 0.006), 0.105, -0.008, 0.018, 0.145, depth * 0.64, { radius: 0.007, segments: 2 }).name = `${name}.sidePocket`;
  }

  // Quilted padded back panel cushions (on +Z back face).
  for (const sx of [-1, 1]) {
    K.roundedBox(g, padMat, sx * (hw * 0.46), height * 0.54, backZ + 0.005, width * 0.34, height * 0.62, 0.014, { radius: 0.006, segments: 2 }).name = `${name}.backPad`;
  }
  K.roundedBox(g, padMat, 0, height * 0.17, backZ + 0.005, width * 0.76, height * 0.22, 0.014, { radius: 0.006, segments: 2 }).name = `${name}.backPad`;

  // Top leather-wrapped haul handle loop.
  const haulY = height + 0.026;
  const haulR = 0.0075;
  sweepTube(K, g, leather, {
    points: [
      [-0.048, height - 0.012, backZ * 0.55],
      [-0.042, haulY, backZ * 0.55],
      [0, haulY + 0.004, backZ * 0.55],
      [0.042, haulY, backZ * 0.55],
      [0.048, height - 0.012, backZ * 0.55],
    ],
    radii: haulR,
    caps: [0.4, 0.4],
    sides: 14,
    segments: 24,
  }).name = `${name}.haul`;

  // Twin contoured padded shoulder straps with fixed-topology closed geometry so `fitStraps`
  // can morph them smoothly from resting (display) to worn around any stature/garment cut!
  const STRAP_RINGS = 40;
  const STRAP_SIDES = 10;
  const strapMeshes = [];
  const buckleMeshes = [];

  function writeStrapGeometry(geo, side, {
    spread = 0.086,
    forwardZ = 0.026,
    archTopY = height - 0.015,
    lowY = 0.075,
    lowerSpread = 0.102,
    chestY = height * 0.50,
    sideZ = null,
    sideSpread = null,
    paths = null,
  } = {}) {
    const pos = geo.attributes.position;
    const nrm = geo.attributes.normal;
    // Ergonomic S-curve: leaves upper back, arches strictly above shoulder/coat collar, runs down
    // strictly in front of chest, then wraps smoothly around outer waist strictly clear of ribcage!
    const sz = sideZ ?? (backZ + forwardZ * 0.45);
    const sx = sideSpread ?? lowerSpread;
    const ctrl = paths?.[side > 0 ? 1 : 0] ?? [
      new T.Vector3(side * Math.min(spread * 0.84, hw * 0.60), height - 0.016, backZ + 0.002),
      new T.Vector3(side * (spread * 0.96), archTopY - 0.002, backZ + forwardZ * 0.34),
      new T.Vector3(side * spread, archTopY + 0.002, backZ + forwardZ * 0.62),
      new T.Vector3(side * (spread * 1.04), archTopY - 0.036, backZ + forwardZ),
      new T.Vector3(side * (spread * 1.06), chestY, backZ + forwardZ * 1.04),
      new T.Vector3(side * sx, lowY + 0.032, backZ + forwardZ * 0.85),
      new T.Vector3(side * sx, lowY + 0.014, sz),
      new T.Vector3(side * (hw * 0.86), lowY, backZ + 0.004),
    ];
    const curve = new T.CatmullRomCurve3(ctrl, false, 'centripetal');
    const tang = new T.Vector3();
    const across = new T.Vector3();
    const outN = new T.Vector3();
    const pt = new T.Vector3();
    const baseSide = new T.Vector3(1, 0, 0);
    const frameAt = u => {
      curve.getPointAt(u, pt);
      curve.getTangentAt(u, tang).normalize();
      // A flat strap turns through a quarter twist below the adjuster.
      // It runs across the shoulder and stands upright under the arm.
      const t = paths ? clamp((u - 0.53) / 0.21, 0, 1) : 0;
      const twist = t * t * (3 - 2 * t) * PI * 0.5;
      baseSide.set(Math.cos(twist), side * Math.sin(twist), 0);
      across.copy(baseSide).addScaledVector(tang, -baseSide.dot(tang));
      if (across.lengthSq() < 1e-6) across.set(0, 0, 1);
      across.normalize();
      outN.crossVectors(tang, across).normalize();
    };

    let v = 0;
    for (let i = 0; i <= STRAP_RINGS; i++) {
      const u = i / STRAP_RINGS;
      frameAt(u);
      const halfW = lerp(0.017, 0.009, clamp((u - 0.55) / 0.45, 0, 1));
      const halfT = lerp(0.0048, 0.0028, clamp((u - 0.55) / 0.45, 0, 1));
      for (let j = 0; j < STRAP_SIDES; j++) {
        const a = (j / STRAP_SIDES) * TAU;
        const ca = Math.cos(a) * halfW;
        const sa = Math.sin(a) * halfT;
        pos.setXYZ(v, pt.x + across.x * ca + outN.x * sa, pt.y + across.y * ca + outN.y * sa, pt.z + across.z * ca + outN.z * sa);
        v++;
      }
    }
    curve.getPointAt(0, pt);
    pos.setXYZ(v++, pt.x, pt.y, pt.z);
    curve.getPointAt(1, pt);
    pos.setXYZ(v++, pt.x, pt.y, pt.z);
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    if (nrm) nrm.needsUpdate = true;
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    frameAt(0.52);
    const orientation = new T.Quaternion().setFromRotationMatrix(new T.Matrix4().makeBasis(across, tang.negate(), outN));
    return { pos: pt.clone(), orientation, buckle: pt.clone().addScaledVector(outN, 0.005), shoulder: curve.getPointAt(0.25) };
  }

  for (const side of [-1, 1]) {
    const vertCount = (STRAP_RINGS + 1) * STRAP_SIDES + 2;
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.Float32BufferAttribute(new Float32Array(vertCount * 3), 3));
    const idx = [];
    for (let i = 0; i < STRAP_RINGS; i++) {
      const a0 = i * STRAP_SIDES;
      const b0 = (i + 1) * STRAP_SIDES;
      for (let j = 0; j < STRAP_SIDES; j++) {
        const jn = (j + 1) % STRAP_SIDES;
        idx.push(a0 + j, b0 + j, b0 + jn, a0 + j, b0 + jn, a0 + jn);
      }
    }
    const cStart = (STRAP_RINGS + 1) * STRAP_SIDES;
    const cEnd = cStart + 1;
    const lastRing = STRAP_RINGS * STRAP_SIDES;
    for (let j = 0; j < STRAP_SIDES; j++) {
      const jn = (j + 1) % STRAP_SIDES;
      idx.push(cStart, j, jn);
      idx.push(cEnd, lastRing + jn, lastRing + j);
    }
    geo.setIndex(idx);
    const frame = writeStrapGeometry(geo, side);
    K.ensureOutward(geo);
    K.applyBoxProjectedUVs(geo, 0.25);
    const m = K.solid(K.mesh(g, geo, accent));
    m.name = `${name}.strap`;
    m.userData.nxDynamicGeometry = true;
    strapMeshes.push({ side, mesh: m, geo });

    const bMesh = K.roundedBox(g, brass, frame.buckle.x, frame.buckle.y, frame.buckle.z, 0.032, 0.018, 0.006, { radius: 0.002 });
    bMesh.quaternion.copy(frame.orientation);
    bMesh.name = `${name}.buckle`;
    buckleMeshes.push(bMesh);
  }

  function fitStraps(params = {}) {
    for (let i = 0; i < strapMeshes.length; i++) {
      const { side, geo } = strapMeshes[i];
      const frame = writeStrapGeometry(geo, side, params);
      buckleMeshes[i].position.copy(frame.buckle);
      buckleMeshes[i].quaternion.copy(frame.orientation);
      const grip = side > 0 ? gripL : gripR;
      grip.position.copy(frame.pos);
      grip.quaternion.copy(frame.orientation);
      (side > 0 ? strapL : strapR).position.copy(frame.shoulder);
    }
  }

  const grip = gripAnchor(K, g, `${name}.grip`, 0, haulY + 0.004, backZ * 0.55, 'handle_grip');
  const strapL = K.anchor(g, `${name}.strapL`, 0.092, height * 0.86, backZ + 0.025);
  const strapR = K.anchor(g, `${name}.strapR`, -0.092, height * 0.86, backZ + 0.025);
  const gripL = gripAnchor(K, g, `${name}.gripL`, 0.092, height * 0.62, backZ + 0.028, 'handle_grip');
  const gripR = gripAnchor(K, g, `${name}.gripR`, -0.092, height * 0.62, backZ + 0.028, 'handle_grip');
  const rest = K.anchor(g, `${name}.rest`, 0, 0, 0);
  const backAnchor = K.anchor(g, `${name}.back`, 0, height * 0.50, backZ);
  const top = K.anchor(g, `${name}.top`, 0, height, 0);

  const row = BAG_VARIANTS['vessel.day_backpack'];
  const spec = calibratedBodySpec(g, row, 'body', massKg);

  tagProp(g, { id: name, held: Boolean(opts.held), com: 'measured', ...spec });
  tagAnchors(g, {
    grips: [
      { name: 'grip', node: grip, y: RIGHT_X, z: UP, radius: haulR, length: 0.088, hands: 1, role: 'support', handPose: 'handle_grip' },
      { name: 'gripL', node: gripL, y: UP, z: FWD, radius: 0.016, length: 0.12, hands: 1, role: 'steady', handPose: 'handle_grip' },
      { name: 'gripR', node: gripR, y: UP, z: FWD, radius: 0.016, length: 0.12, hands: 1, role: 'steady', handPose: 'handle_grip' },
    ],
    rest: [
      { name: 'rest', node: rest, y: DOWN, z: FWD, kind: 'hand', width: width * 0.9, depth: depth * 0.9 },
      { name: 'back', node: backAnchor, y: FWD, z: UP, kind: 'back', width: width * 0.85, depth: height * 0.78 },
      { name: 'top', node: top, y: UP, z: FWD, kind: 'hand', width: width * 0.7, depth: depth * 0.7 },
    ],
  });

  g.userData.massKg = spec.mass;
  return expose(
    g,
    { fitStraps },
    { grip, gripL, gripR, straps: Object.freeze([strapL, strapR]), rest, back: backAnchor, top },
    {
      kind: 'backpack',
      carryMode: 'backpack',
      width,
      depth,
      height: haulY + haulR,
      bodyHeight: height,
      halfWidth: hw,
      halfDepth: hd,
      backZ: backZ + 0.012,
      handleRadius: haulR,
      massKg: spec.mass,
    },
  );
}

// ── 4. Ribbed Wooden-Handle Umbrella (Closed / Open State) ──────────────────

/**
 * Classic 8-ribbed umbrella with carved chestnut J-crook handle, brass collar and ferrule,
 * sliding runner, 8 articulated steel ribs and stretchers, and a continuous closed-manifold
 * double-walled 8-gore canopy morphed smoothly via `api.setOpen(u)` (`0` = furled closed,
 * `1` = full overhead dome, 0.50 m radius).
 *
 * Local frame: handle bottom at `y = 0`, straight shaft rising along `+Y` to ferrule at `y = 0.88 m`.
 */
export function createUmbrella(K, parent, opts = {}) {
  const {
    length = 0.88,
    canopyRadius = 0.50,
    open = 0,
    massKg = 0.48,
  } = opts;
  if (!(length >= 0.74 && length <= 1.02) || !(canopyRadius >= 0.36 && canopyRadius <= 0.65)) {
    throw new RangeError('createUmbrella: length or canopyRadius outside plausible umbrella range');
  }
  const g = markDynamic(seat(K.anchor(parent, uid('Umbrella', opts.name)), opts));
  const { name } = g;

  const wood = opts.woodMat ?? makeSolidMat(K, '#6A3D20', 0.40, 0.02, 'walnut');
  const canopyMat = opts.canopyMat ?? makeSolidMat(K, opts.color ?? '#223344', 0.72, 0.02, 'nylon');
  const steel = K.m.steel;
  const brass = K.m.brass;

  const handleR = 0.011;
  const shaftR = 0.0055;
  const crookR = 0.056;
  const crookH = 0.052;
  const straightTopY = 0.225;
  const notchY = length - 0.048;

  // Carved chestnut J-crook handle with a crisp flat bottom grip span so closed articulated
  // fingers wrap cleanly around the horizontal bar with <= 0.5 mm overlap across all statures!
  const flatHalf = 0.036;
  const cornerR = crookR - flatHalf; // 0.020 m corner radius
  const handlePts = [
    [-2 * crookR, handleR + crookH + 0.014, 0],
    [-2 * crookR, handleR + cornerR, 0],
    [-2 * crookR + cornerR * 0.29, handleR + cornerR * 0.29, 0],
    [-crookR - flatHalf, handleR, 0],
    [-crookR, handleR, 0],
    [-crookR + flatHalf, handleR, 0],
    [-cornerR * 0.29, handleR + cornerR * 0.29, 0],
    [0, handleR + cornerR, 0],
    [0, handleR + crookH, 0],
    [0, straightTopY, 0],
  ];
  sweepTube(K, g, wood, {
    points: handlePts,
    radii: [[0, handleR * 0.90], [0.45, handleR], [0.88, handleR * 1.03], [1, handleR * 0.92]],
    caps: [0.85, 0.3],
    sides: 20,
    segments: 88,
  }).name = `${name}.handle`;

  // Brass collar above handle & central slim shaft up to top notch + brass ferrule tip at y = length.
  K.lathe(g, brass, [
    [shaftR * 0.8, straightTopY - 0.004], [handleR * 1.04, straightTopY - 0.004],
    [handleR * 1.08, straightTopY + 0.008], [shaftR * 1.25, straightTopY + 0.020],
    [shaftR * 0.8, straightTopY + 0.020], [shaftR * 0.8, straightTopY - 0.004],
  ], 0, 0, 0, 22).name = `${name}.collar`;
  K.cylOn(g, steel, 0, straightTopY + 0.012, 0, shaftR, notchY - straightTopY - 0.004, 14).name = `${name}.shaft`;
  // Top crown notch + brass finial ferrule tip reaching exactly y = length.
  K.lathe(g, brass, [
    [0, notchY - 0.006], [0.012, notchY - 0.006], [0.013, notchY + 0.004],
    [0.0065, notchY + 0.012], [0.0048, length - 0.004], [0.0024, length], [0, length],
  ], 0, 0, 0, 20).name = `${name}.ferrule`;

  // Sliding brass runner ring.
  const runner = K.lathe(g, brass, [
    [shaftR * 1.08, -0.012], [0.0115, -0.012], [0.0125, -0.006],
    [0.0125, 0.008], [0.0105, 0.014], [shaftR * 1.08, 0.014], [shaftR * 1.08, -0.012],
  ], 0, 0.30, 0, 20);
  runner.name = `${name}.runner`;

  // 8 radial ribs and 8 stretcher struts (closed cylinders oriented dynamically in setOpen).
  const RIBS = 8;
  const ribLen = 0.545;
  const ribMeshes = [];
  const stretcherMeshes = [];
  for (let i = 0; i < RIBS; i++) {
    const rMesh = K.cyl(g, steel, 0, 0.55, 0, 0.0020, 1.0, 8);
    rMesh.name = `${name}.rib`;
    ribMeshes.push(rMesh);
    const sMesh = K.cyl(g, steel, 0, 0.45, 0, 0.0016, 1.0, 8);
    sMesh.name = `${name}.stretcher`;
    stretcherMeshes.push(sMesh);
  }

  // Fixed-topology watertight double-walled 8-gore scalloped canopy shell!
  // Topology: outer dome (center + RINGS_C rings of N_CIRC verts) + inner dome (same) joined at rim!
  const SUB_GORE = 4; // 4 angular subdivisions per gore -> 32 around
  const N_CIRC = RIBS * SUB_GORE;
  const RINGS_C = 7;
  const sideVerts = 1 + RINGS_C * N_CIRC;
  const totalVerts = sideVerts * 2;
  const canopyGeo = new T.BufferGeometry();
  canopyGeo.setAttribute('position', new T.Float32BufferAttribute(new Float32Array(totalVerts * 3), 3));
  const cIdx = [];
  // Outer cap & rings (outward normal +Y / +radial)
  for (let j = 0; j < N_CIRC; j++) {
    const jn = (j + 1) % N_CIRC;
    cIdx.push(0, 1 + jn, 1 + j);
  }
  for (let r = 0; r + 1 < RINGS_C; r++) {
    const a0 = 1 + r * N_CIRC;
    const b0 = 1 + (r + 1) * N_CIRC;
    for (let j = 0; j < N_CIRC; j++) {
      const jn = (j + 1) % N_CIRC;
      cIdx.push(a0 + j, a0 + jn, b0 + jn, a0 + j, b0 + jn, b0 + j);
    }
  }
  // Inner cap & rings (reversed winding, normal -Y / -radial)
  const inOff = sideVerts;
  for (let j = 0; j < N_CIRC; j++) {
    const jn = (j + 1) % N_CIRC;
    cIdx.push(inOff, inOff + 1 + j, inOff + 1 + jn);
  }
  for (let r = 0; r + 1 < RINGS_C; r++) {
    const a0 = inOff + 1 + r * N_CIRC;
    const b0 = inOff + 1 + (r + 1) * N_CIRC;
    for (let j = 0; j < N_CIRC; j++) {
      const jn = (j + 1) % N_CIRC;
      cIdx.push(a0 + j, b0 + jn, a0 + jn, a0 + j, b0 + j, b0 + jn);
    }
  }
  // Stitch outer rim to inner rim so the shell is 100% closed 2-manifold!
  const outRim = 1 + (RINGS_C - 1) * N_CIRC;
  const inRim = inOff + 1 + (RINGS_C - 1) * N_CIRC;
  for (let j = 0; j < N_CIRC; j++) {
    const jn = (j + 1) % N_CIRC;
    cIdx.push(outRim + j, outRim + jn, inRim + jn, outRim + j, inRim + jn, inRim + j);
  }
  canopyGeo.setIndex(cIdx);
  const canopyMesh = K.solid(K.mesh(g, canopyGeo, canopyMat));
  canopyMesh.name = `${name}.canopy`;
  canopyMesh.userData.nxDynamicGeometry = true;

  // Scratch vectors for zero-GC `setOpen(u)`.
  const _a = new T.Vector3();
  const _b = new T.Vector3();
  const _d = new T.Vector3();
  const _yUp = new T.Vector3(0, 1, 0);
  let openState = 0;

  function placeStrut(mesh, p0, p1) {
    _d.subVectors(p1, p0);
    const len = Math.max(0.01, _d.length());
    mesh.position.addVectors(p0, p1).multiplyScalar(0.5);
    mesh.scale.set(1, len, 1);
    mesh.quaternion.setFromUnitVectors(_yUp, _d.divideScalar(len));
  }

  /**
   * Frame-pure continuous canopy deployment (`u = 0` neatly furled, `u = 1` open dome).
   */
  function setOpen(u) {
    const w = clamp(Number(u) || 0, 0, 1);
    openState = w;
    // Runner slides from y = 0.30 m (closed) up to y = notchY - 0.105 m (open).
    const runnerY = lerp(0.30, notchY - 0.105, w);
    runner.position.y = runnerY;

    const rimR = lerp(0.021, canopyRadius, w);
    const dropH = lerp(ribLen, 0.185, w);
    const thick = 0.0024;
    const pos = canopyGeo.attributes.position;

    // Apex outer & inner vertices.
    pos.setXYZ(0, 0, notchY + 0.002, 0);
    pos.setXYZ(inOff, 0, notchY - 0.0015, 0);

    for (let r = 0; r < RINGS_C; r++) {
      const f = (r + 1) / RINGS_C;
      // Smooth umbrella dome profile when open, gently tapered furled pleats when closed.
      const radBase = lerp(0.011 + 0.011 * f, canopyRadius * Math.sin(f * PI * 0.5), w);
      const yBase = notchY - lerp(f * ribLen, dropH * (1 - Math.cos(f * PI * 0.5)), w);
      for (let j = 0; j < N_CIRC; j++) {
        const ang = (j / N_CIRC) * TAU;
        const gorePhase = (j % SUB_GORE) / SUB_GORE;
        // Scalloped tension curve between ribs (ribs sit at gorePhase === 0).
        const sag = Math.sin(PI * gorePhase);
        const pleat = (1 - w) * 0.0032 * Math.cos(gorePhase * TAU);
        const rOut = Math.max(0.009, radBase * (1 - w * 0.032 * sag * f) + pleat);
        const yOut = yBase + w * 0.012 * sag * f * f;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const outIdx = 1 + r * N_CIRC + j;
        pos.setXYZ(outIdx, rOut * ca, yOut, rOut * sa);

        // Inner wall offset smoothly downward/inward by `thick` so outer & inner never self-intersect.
        const rIn = Math.max(0.0068, rOut - thick * (1 - 0.45 * w));
        const yIn = yOut - thick * (0.45 + 0.55 * w);
        pos.setXYZ(inOff + outIdx, rIn * ca, yIn, rIn * sa);
      }
    }
    pos.needsUpdate = true;
    canopyGeo.computeVertexNormals();
    if (canopyGeo.attributes.position.count > 0 && !canopyGeo.attributes.uv) {
      K.applyBoxProjectedUVs(canopyGeo, 0.35);
    }

    // Orient 8 ribs from notch to scalloped rib tips & 8 stretchers from runner to mid-rib.
    for (let i = 0; i < RIBS; i++) {
      const ang = (i / RIBS) * TAU;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const tipR = Math.max(0.012, rimR - 0.004);
      const tipY = notchY - dropH - 0.004;
      _a.set(0.009 * ca, notchY - 0.004, 0.009 * sa);
      _b.set(tipR * ca, tipY, tipR * sa);
      placeStrut(ribMeshes[i], _a, _b);

      const midR = lerp(0.010, canopyRadius * 0.48, w);
      const midY = notchY - lerp(ribLen * 0.48, dropH * 0.34, w) - 0.004;
      _a.set(0.010 * ca, runnerY, 0.010 * sa);
      _b.set(midR * ca, midY, midR * sa);
      placeStrut(stretcherMeshes[i], _a, _b);
    }
    return openState;
  }

  // Initialize closed (u = 0) first for exact baseline plausibility measurement, then honor opts.open.
  setOpen(0);
  K.ensureOutward(canopyGeo);
  K.applyBoxProjectedUVs(canopyGeo, 0.35);

  const grip = gripAnchor(K, g, `${name}.grip`, 0, 0.145, 0, 'handle_grip');
  const gripL = gripAnchor(K, g, `${name}.gripL`, -crookR, handleR, 0, 'handle_grip');
  const gripR = gripAnchor(K, g, `${name}.gripR`, 0, 0.46, 0, 'handle_grip');
  const ferruleNode = K.anchor(g, `${name}.ferrule`, 0, length, 0);
  const rest = K.anchor(g, `${name}.rest`, -crookR, 0, 0);
  const top = K.anchor(g, `${name}.top`, 0, length, 0);

  const row = BAG_VARIANTS['stick.umbrella'];
  const spec = calibratedBodySpec(g, row, 'canopy', massKg);
  const pend = compoundPendulum(spec.body, [-crookR, handleR, 0], [1, 0, 0]);
  const mu = frictionBetween('brass', 'oak').muS.value;

  tagProp(g, { id: name, held: opts.held ?? true, com: 'measured', ...spec });
  tagAnchors(g, {
    grips: [
      { name: 'grip', node: grip, y: UP, z: FWD, radius: handleR, length: 0.11, hands: 1, role: 'support', handPose: 'handle_grip' },
      { name: 'gripL', node: gripL, y: RIGHT_X, z: DOWN, radius: handleR, length: 0.075, hands: 1, role: 'support', handPose: 'handle_grip' },
      { name: 'gripR', node: gripR, y: UP, z: FWD, radius: 0.018, length: 0.10, hands: 1, role: 'steady', handPose: 'handle_grip' },
    ],
    ferrule: { node: ferruleNode, y: DOWN, z: FWD, radius: 0.005, mu },
    rest: [
      { name: 'rest', node: rest, y: DOWN, z: FWD, kind: 'hand', width: 0.08, depth: 0.04 },
      { name: 'top', node: top, y: UP, z: FWD, kind: 'hand', width: 0.02, depth: 0.02 },
    ],
    suspension: {
      node: gripL, y: DOWN, z: FWD,
      length: pend.length, equivalentLength: pend.equivalentLength,
      rigid: true, zeta: SUSPENSION_DAMPING.hand.value, maxAngle: 0.45,
    },
  });

  if (open > 0) setOpen(open);

  g.userData.massKg = spec.mass;
  return expose(
    g,
    { setOpen, getOpen: () => openState },
    { grip, gripL, gripR, crook: gripL, shaft: gripR, straps: Object.freeze([]), rest, top, ferrule: ferruleNode },
    {
      kind: 'umbrella',
      carryMode: open > 0.5 ? 'overhead_umbrella' : 'one_hand_hang',
      length,
      canopyRadius,
      handleRadius: handleR,
      carryHalfThickness: 0.032,
      pendulumLength: pend.equivalentLength,
      massKg: spec.mass,
    },
  );
}

// ── 5. Taped Archival / Shipping Cardboard Box ──────────────────────────────

/**
 * Corrugated kraft shipping/archival carton with double top meeting flaps, kraft packing tape,
 * front shipping label, bottom edge guards, and framed side handholds (`gripL`, `gripR`).
 *
 * Local frame: stands on `y = 0`, width along X (`0.40 m`), depth along Z (`0.30 m`),
 * height along Y (`0.28 m`). When carried in front of a walker facing `+Z`, `+X` meets the
 * left hand (`gripL`) and `-X` meets the right hand (`gripR`).
 */
export function createCardboardBox(K, parent, opts = {}) {
  const {
    width = 0.40,
    depth = 0.30,
    height = 0.28,
    massKg = 5.2,
  } = opts;
  if (!(width >= 0.24 && width <= 0.62) || !(depth >= 0.20 && depth <= 0.48) || !(height >= 0.16 && height <= 0.46)) {
    throw new RangeError('createCardboardBox: dimensions outside plausible carry box range');
  }
  const g = markDynamic(seat(K.anchor(parent, uid('CarryBox', opts.name)), opts));
  const { name } = g;

  const kraft = opts.boxMat ?? makeSolidMat(K, opts.color ?? '#B28A5B', 0.90, 0.0, 'cardboard');
  const kraftDark = makeSolidMat(K, '#8E6A42', 0.92, 0.0, 'cardboard');
  const tapeMat = opts.tapeMat ?? makeSolidMat(K, '#C8A575', 0.46, 0.02, 'paper');
  const labelMat = makeSolidMat(K, '#E8E0CE', 0.85, 0.0, 'paper');
  const inkMat = makeSolidMat(K, '#2D2A26', 0.82, 0.0, 'paper');

  const hw = width * 0.5;
  const hd = depth * 0.5;

  // Main corrugated carton carcass.
  K.roundedBox(g, kraft, 0, height * 0.5, 0, width, height, depth, { radius: 0.005, segments: 2 }).name = `${name}.body`;

  // Top meeting flaps (left & right raised kraft panels separated by 3 mm center seam).
  const flapW = hw - 0.003;
  for (const sx of [-1, 1]) {
    K.box(g, kraft, sx * (flapW * 0.5 + 0.0015), height + 0.0015, 0, flapW - 0.002, 0.003, depth - 0.004).name = `${name}.flap`;
  }

  // Kraft packing tape sealing the top seam and wrapping 4.5 cm down front (+Z) & back (-Z).
  const tapeW = 0.048;
  K.box(g, tapeMat, 0, height + 0.0036, 0, tapeW, 0.0018, depth + 0.003).name = `${name}.tape`;
  for (const sz of [-1, 1]) {
    K.box(g, tapeMat, 0, height - 0.022, sz * (hd + 0.0012), tapeW, 0.048, 0.0018).name = `${name}.tape`;
  }

  // Front shipping / archival label plate (+Z) with crisp printed header & barcode stripes.
  const lblX = hw * 0.36;
  const lblY = height * 0.64;
  K.box(g, labelMat, lblX, lblY, hd + 0.0014, 0.105, 0.072, 0.0018).name = `${name}.label`;
  K.box(g, inkMat, lblX, lblY + 0.022, hd + 0.0024, 0.088, 0.007, 0.0012).name = `${name}.label`;
  K.box(g, inkMat, lblX - 0.008, lblY + 0.006, hd + 0.0024, 0.072, 0.004, 0.0012).name = `${name}.label`;
  for (let i = 0; i < 6; i++) {
    K.box(g, inkMat, lblX - 0.032 + i * 0.012, lblY - 0.017, hd + 0.0024, 0.004 + (i % 2) * 0.002, 0.018, 0.0012).name = `${name}.label`;
  }

  // Reinforced side handhold frames on ±X (watertight solid recessed backing + top grip lip).
  const holdY = height * 0.56;
  const holdSpan = 0.095;
  for (const sx of [-1, 1]) {
    const faceX = sx * (hw + 0.0012);
    // Dark recessed handhold slot plate + corrugated perimeter frame.
    K.box(g, kraftDark, faceX, holdY, 0, 0.0024, 0.026, holdSpan).name = `${name}.handhold`;
    K.roundedBox(g, kraft, sx * (hw + 0.0022), holdY + 0.017, 0, 0.0045, 0.008, holdSpan + 0.016, { radius: 0.0015 }).name = `${name}.handhold`;
    K.roundedBox(g, kraft, sx * (hw + 0.0022), holdY - 0.017, 0, 0.0045, 0.008, holdSpan + 0.016, { radius: 0.0015 }).name = `${name}.handhold`;
  }

  // Subtle kraft bottom corner edge guards.
  for (const sx of [-1, 1]) {
    K.box(g, kraftDark, sx * (hw - 0.001), 0.012, 0, 0.004, 0.022, depth - 0.008).name = `${name}.guard`;
  }

  // Side grips: +X is left hand (`gripL`), -X is right hand (`gripR`), palms press gently inward.
  const gripL = gripAnchor(K, g, `${name}.gripL`, hw, holdY, 0, 'book_hold');
  const gripR = gripAnchor(K, g, `${name}.gripR`, -hw, holdY, 0, 'book_hold');
  const grip = gripAnchor(K, g, `${name}.grip`, 0, height, 0, 'rest_flat');
  const rest = K.anchor(g, `${name}.rest`, 0, 0, 0);
  const top = K.anchor(g, `${name}.top`, 0, height, 0);

  const row = BAG_VARIANTS['vessel.carry_box'];
  const spec = calibratedBodySpec(g, row, 'body', massKg);

  tagProp(g, { id: name, held: Boolean(opts.held), com: 'measured', ...spec });
  tagAnchors(g, {
    grips: [
      { name: 'gripL', node: gripL, y: FWD, z: RIGHT_X, radius: 0.012, length: holdSpan, hands: 2, role: 'support', handPose: 'book_hold' },
      { name: 'gripR', node: gripR, y: FWD, z: LEFT_X, radius: 0.012, length: holdSpan, hands: 2, role: 'support', handPose: 'book_hold' },
      { name: 'grip', node: grip, y: RIGHT_X, z: UP, radius: 0.016, length: 0.14, hands: 2, role: 'steady', handPose: 'rest_flat' },
    ],
    rest: [
      { name: 'rest', node: rest, y: DOWN, z: FWD, kind: 'hand', width: width * 0.95, depth: depth * 0.95 },
      { name: 'top', node: top, y: UP, z: FWD, kind: 'hand', width: width * 0.95, depth: depth * 0.95 },
    ],
  });

  g.userData.massKg = spec.mass;
  return expose(
    g,
    {},
    { grip, gripL, gripR, straps: Object.freeze([]), rest, top },
    {
      kind: 'carry_box',
      carryMode: 'two_hand_front',
      width,
      depth,
      height,
      halfWidth: hw,
      halfDepth: hd,
      holdY,
      handleRadius: 0.012,
      massKg: spec.mass,
    },
  );
}

/** Alias of `createCardboardBox` for ergonomic callers. */
export const createCarryBox = createCardboardBox;

// ── Catalog Barrel ──────────────────────────────────────────────────────────

export const BAG_CATALOG = Object.freeze({
  createShoppingBag,
  createSuitcase,
  createBackpack,
  createUmbrella,
  createCardboardBox,
  createCarryBox,
});
