/**
 * NEngine Ergonomic Furniture Catalog (14 Grounded Auto-Tagged Pieces)
 *
 * Every piece stands on local y = 0, declares its collision solids with `tagFurniture`,
 * and registers every support plane with `tagSurface` (exact `topY`, `underApronY`, and
 * edge classes). Desks and tables maintain `underApronY - seatY >= 0.22 m` against every
 * matching chair; `pairChairToDesk()` enforces this ergonomic invariant.
 * Sitters face local +Z on chairs; the user edge of a desk or bench is local +Z.
 */

import { tagSurface, tagFurniture, tagDoorSwing, tagEnclosure } from '../validation/spatial_tags.js';
import { clamp } from '../core/math.js';
import { uid, seat, solidBox, solidSpan, expose, gripAnchor } from './common.js';
import { bodySpec, measureBody } from './bodies.js';
import { tagAnchors } from './anchors.js';
import { defineVariants, designRow, inertiaAboutAxis } from './physical.js';

export const KNEE_CLEARANCE_MIN = 0.22;
const pi = Math.PI;

function pulls(K, parent, x, y, z, width = 0.09) {
  K.rod(parent, K.m.brass, [x - width / 2, y, z + 0.018], [x + width / 2, y, z + 0.018], 0.005, 8);
  for (const s of [-1, 1]) {
    K.rod(parent, K.m.brass, [x + s * width * 0.42, y, z], [x + s * width * 0.42, y, z + 0.018], 0.004, 8);
  }
}

/**
 * Twin-pedestal writing desk with kneehole, user-side drawer banks, and modesty panel.
 */
export function createExecutiveDesk(K, parent, opts = {}) {
  const { width = 1.6, depth = 0.8, topY = 0.76, backEdge = 'free' } = opts;
  const name = uid('ExecutiveDesk', opts.name);
  const { m } = K;
  const g = seat(K.anchor(parent, name), opts);
  const slab = 0.04;
  const apron = 0.04;
  const underApronY = topY - slab - apron;
  const pedW = 0.4;
  const pedD = depth - 0.1;
  const pedX = width / 2 - 0.03 - pedW / 2;
  const kneeW = width - 2 * (0.03 + pedW);

  K.roundedSlab(g, m.walnut, 0, topY - slab, 0, width, slab, depth, 0.014).name = `${name}.top`;
  K.roundedSlab(g, m.brass, 0, topY - slab + 0.008, 0, width + 0.003, 0.006, depth + 0.003, 0.015).name = `${name}.banding`;
  K.boxOn(g, m.walnut, 0, underApronY, depth / 2 - 0.06, kneeW, apron, 0.02).name = `${name}.apronFront`;
  K.boxOn(g, m.walnut, 0, underApronY, -depth / 2 + 0.05, width - 0.1, apron, 0.02).name = `${name}.apronBack`;
  K.box(g, m.oak, 0, 0.42, -depth / 2 + 0.085, kneeW + 0.002, 0.5, 0.018).name = `${name}.modesty`;

  const solids = [
    solidSpan('top', -width / 2, width / 2, underApronY, topY, -depth / 2, depth / 2),
    solidBox('modesty', 0, 0.42, -depth / 2 + 0.085, kneeW, 0.5, 0.018),
  ];

  for (const sx of [-1, 1]) {
    const x = sx * pedX;
    K.boxOn(g, m.suit, x, 0, 0, pedW - 0.03, 0.06, pedD - 0.03).name = `${name}.plinth`;
    K.boxOn(g, m.walnut, x, 0.06, 0, pedW, underApronY - 0.06, pedD).name = `${name}.pedestal`;
    for (let i = 0; i < 3; i++) {
      const y = 0.09 + i * 0.196;
      K.boxOn(g, m.oak, x, y, pedD / 2 + 0.006, pedW - 0.05, 0.176, 0.012).name = `${name}.drawer`;
      pulls(K, g, x, y + 0.088, pedD / 2 + 0.012);
    }
    solids.push(
      solidSpan(
        sx < 0 ? 'pedestalLeft' : 'pedestalRight',
        x - pedW / 2,
        x + pedW / 2,
        0,
        underApronY,
        -pedD / 2,
        pedD / 2 + 0.03,
      ),
    );
  }

  const surface = tagSurface(g, {
    id: `${name}.top`,
    type: 'desk',
    topY,
    underApronY,
    rect: { minX: -width / 2, maxX: width / 2, minZ: -depth / 2, maxZ: depth / 2 },
    edges: { maxZ: 'user_edge', minZ: backEdge, minX: 'free', maxX: 'free' },
  });
  tagFurniture(g, { id: name, kind: 'desk', solids, wallBacked: opts.wallBacked, ...bodySpec(g, FURNITURE_VARIANTS['table.executive_desk']) });
  tagAnchors(g, { rest: forearmRest(kneeW, topY, depth / 2) });
  return expose(
    g,
    {},
    { seatSpot: K.anchor(g, `${name}.seatSpot`, 0, 0, depth / 2 + 0.18) },
    { width, depth, topY, underApronY, kneeWidth: kneeW, surfaceId: surface.id },
  );
}

/**
 * Long seminar table on four turned legs with an H-stretcher; sitters use both long edges.
 */
export function createSeminarTable(K, parent, opts = {}) {
  const { width = 2.4, depth = 1.0, topY = 0.74 } = opts;
  const name = uid('SeminarTable', opts.name);
  const { m } = K;
  const g = seat(K.anchor(parent, name), opts);
  const slab = 0.036;
  const apron = 0.03;
  const underApronY = topY - slab - apron;
  const lx = width / 2 - 0.14;
  const lz = depth / 2 - 0.12;

  K.roundedSlab(g, m.oak, 0, topY - slab, 0, width, slab, depth, 0.03).name = `${name}.top`;
  const solids = [solidSpan('top', -width / 2, width / 2, underApronY, topY, -depth / 2, depth / 2)];

  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      K.lathe(
        g,
        m.walnut,
        [
          [0, 0],
          [0.03, 0],
          [0.034, 0.03],
          [0.026, 0.08],
          [0.04, 0.3],
          [0.034, underApronY - 0.09],
          [0.044, underApronY - 0.04],
          [0.044, underApronY + apron],
          [0, underApronY + apron],
        ],
        sx * lx,
        0,
        sz * lz,
        16,
      ).name = `${name}.leg`;
      solids.push(solidBox('leg', sx * lx, (underApronY + apron) / 2, sz * lz, 0.088, underApronY + apron, 0.088));
    }
    K.boxOn(g, m.walnut, sx * lx, underApronY, 0, 0.022, apron, 2 * lz - 0.088).name = `${name}.apronEnd`;
    K.box(g, m.walnut, sx * lx, 0.13, 0, 0.03, 0.04, 2 * lz - 0.07).name = `${name}.stretcherEnd`;
    solids.push(solidBox('stretcherEnd', sx * lx, 0.13, 0, 0.03, 0.04, 2 * lz - 0.07));
  }

  for (const sz of [-1, 1]) {
    K.boxOn(g, m.walnut, 0, underApronY, sz * lz, 2 * lx - 0.088, apron, 0.022).name = `${name}.apronLong`;
  }
  K.box(g, m.walnut, 0, 0.13, 0, 2 * lx - 0.03, 0.04, 0.03).name = `${name}.stretcher`;
  solids.push(solidBox('stretcher', 0, 0.13, 0, 2 * lx - 0.03, 0.04, 0.03));

  const surface = tagSurface(g, {
    id: `${name}.top`,
    type: 'table',
    topY,
    underApronY,
    rect: { minX: -width / 2, maxX: width / 2, minZ: -depth / 2, maxZ: depth / 2 },
    edges: { maxZ: 'user_edge', minZ: 'user_edge', minX: 'free', maxX: 'free' },
  });
  tagFurniture(g, { id: name, kind: 'table', solids, ...bodySpec(g, FURNITURE_VARIANTS['table.seminar']) });
  tagAnchors(g, { rest: [forearmRest(2 * lx, topY, depth / 2), forearmRest(2 * lx, topY, depth / 2, -1)] });
  return expose(g, {}, {}, { width, depth, topY, underApronY, surfaceId: surface.id });
}

/**
 * Standing-height drafting bench: trestle frame, hinged drawing board, and level front tool ledge.
 */
export function createDraftingBench(K, parent, opts = {}) {
  const { width = 1.5, depth = 0.8, topY = 0.92, tiltDeg = 18 } = opts;
  const name = uid('DraftingBench', opts.name);
  const { m } = K;
  const g = seat(K.anchor(parent, name), opts);
  const slab = 0.03;
  const apron = 0.04;
  const underApronY = topY - slab - apron;
  const hingeZ = 0.08;
  const boardLen = depth / 2 + hingeZ - 0.03;

  K.roundedSlab(g, m.oak, 0, topY - slab, 0, width, slab, depth, 0.01).name = `${name}.top`;
  const solids = [solidSpan('top', -width / 2, width / 2, underApronY, topY, -depth / 2, depth / 2)];

  for (const sx of [-1, 1]) {
    const x = sx * (width / 2 - 0.12);
    for (const sz of [-1, 1]) {
      K.boxOn(g, m.walnut, x, 0, sz * (depth / 2 - 0.09), 0.06, underApronY + apron, 0.06).name = `${name}.leg`;
      solids.push(solidBox('leg', x, (underApronY + apron) / 2, sz * (depth / 2 - 0.09), 0.06, underApronY + apron, 0.06));
    }
    K.box(g, m.walnut, x, 0.16, 0, 0.04, 0.05, depth - 0.24).name = `${name}.foot`;
    K.boxOn(g, m.walnut, x, underApronY, 0, 0.03, apron, depth - 0.24).name = `${name}.apronEnd`;
    solids.push(solidBox('foot', x, 0.16, 0, 0.04, 0.05, depth - 0.24));
  }
  K.box(g, m.walnut, 0, 0.16, -depth / 2 + 0.09, width - 0.3, 0.05, 0.03).name = `${name}.rail`;
  solids.push(solidBox('rail', 0, 0.16, -depth / 2 + 0.09, width - 0.3, 0.05, 0.03));

  const pivot = K.dynamic(g, `${name}.boardPivot`, 0, topY, hingeZ);
  K.boxOn(pivot, m.linen, 0, 0.004, -boardLen / 2, width - 0.1, 0.018, boardLen).name = `${name}.board`;
  K.boxOn(pivot, m.brass, 0, 0.022, -0.012, width - 0.1, 0.008, 0.02).name = `${name}.pencilStop`;
  const strut = K.dynamic(g, `${name}.strut`, 0, topY, hingeZ - boardLen * 0.78);
  K.boxOn(strut, m.brass, 0, 0, 0, 0.012, 1, 0.012).name = `${name}.strutBar`;

  function setTilt(deg) {
    const a = (deg * pi) / 180;
    pivot.rotation.x = a;
    strut.scale.y = Math.max(0.004, boardLen * 0.78 * Math.tan(a));
  }
  setTilt(tiltDeg);

  const rise = boardLen * Math.sin((tiltDeg * pi) / 180) + 0.03;
  solids.push(solidSpan('board', -width / 2 + 0.05, width / 2 - 0.05, topY, topY + rise, hingeZ - boardLen, hingeZ));

  const surface = tagSurface(g, {
    id: `${name}.ledge`,
    type: 'ledge',
    topY,
    underApronY,
    rect: { minX: -width / 2, maxX: width / 2, minZ: hingeZ + 0.02, maxZ: depth / 2 },
    edges: { maxZ: 'user_edge', minZ: 'bounded', minX: 'open_side', maxX: 'open_side' },
  });
  tagFurniture(g, { id: name, kind: 'bench', solids, ...bodySpec(g, FURNITURE_VARIANTS['table.drafting_bench']) });
  tagAnchors(g, { rest: forearmRest(width - 0.2, topY, depth / 2) });
  return expose(g, { setTilt }, { board: pivot }, { width, depth, topY, underApronY, surfaceId: surface.id });
}

/**
 * Heavy joiner's workbench: thick top, square legs, lower shelf, and user-side face vise.
 */
export function createWorkbench(K, parent, opts = {}) {
  const { width = 2.0, depth = 0.75, topY = 0.92, backEdge = 'free' } = opts;
  const name = uid('Workbench', opts.name);
  const { m } = K;
  const g = seat(K.anchor(parent, name), opts);
  const slab = 0.05;
  const apron = 0.025;
  const underApronY = topY - slab - apron;
  const lx = width / 2 - 0.14;
  const lz = depth / 2 - 0.09;
  const shelfY = 0.22;

  K.roundedSlab(g, m.oak, 0, topY - slab, 0, width, slab, depth, 0.008).name = `${name}.top`;
  const solids = [solidSpan('top', -width / 2, width / 2, underApronY, topY, -depth / 2, depth / 2)];

  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      K.boxOn(g, m.walnut, sx * lx, 0, sz * lz, 0.09, underApronY + apron, 0.09).name = `${name}.leg`;
      solids.push(solidBox('leg', sx * lx, (underApronY + apron) / 2, sz * lz, 0.09, underApronY + apron, 0.09));
    }
    K.boxOn(g, m.walnut, sx * lx, underApronY, 0, 0.03, apron, 2 * lz - 0.09).name = `${name}.apronEnd`;
  }
  for (const sz of [-1, 1]) {
    K.boxOn(g, m.walnut, 0, underApronY, sz * lz, 2 * lx - 0.09, apron, 0.03).name = `${name}.apronLong`;
  }
  K.boxOn(g, m.oak, 0, shelfY - 0.03, 0, 2 * lx - 0.09, 0.03, 2 * lz + 0.09).name = `${name}.shelf`;
  solids.push(solidBox('shelf', 0, shelfY - 0.015, 0, 2 * lx - 0.09, 0.03, 2 * lz + 0.09));

  const vx = -width / 2 + 0.36;
  K.box(g, m.walnut, vx, topY - 0.11, depth / 2 + 0.035, 0.26, 0.16, 0.05).name = `${name}.viseJaw`;
  K.rod(g, m.brass, [vx, topY - 0.13, depth / 2 - 0.06], [vx, topY - 0.13, depth / 2 + 0.12], 0.012, 12).name = `${name}.viseScrew`;
  K.rod(g, m.steel, [vx - 0.09, topY - 0.13, depth / 2 + 0.11], [vx + 0.09, topY - 0.13, depth / 2 + 0.11], 0.006, 8).name = `${name}.viseBar`;
  solids.push(solidSpan('vise', vx - 0.13, vx + 0.13, topY - 0.19, topY - 0.03, depth / 2, depth / 2 + 0.125));

  const surface = tagSurface(g, {
    id: `${name}.top`,
    type: 'bench',
    topY,
    underApronY,
    rect: { minX: -width / 2, maxX: width / 2, minZ: -depth / 2, maxZ: depth / 2 },
    edges: { maxZ: 'user_edge', minZ: backEdge, minX: 'free', maxX: 'free' },
  });
  const shelf = tagSurface(g, {
    id: `${name}.shelf`,
    type: 'shelf',
    topY: shelfY,
    rect: { minX: -lx + 0.045, maxX: lx - 0.045, minZ: -lz - 0.045, maxZ: lz + 0.045 },
    edges: { maxZ: 'free', minZ: 'free', minX: 'bounded', maxX: 'bounded' },
  });
  tagFurniture(g, { id: name, kind: 'bench', solids, wallBacked: opts.wallBacked, ...bodySpec(g, FURNITURE_VARIANTS['table.workbench']) });
  tagAnchors(g, { rest: forearmRest(width - 0.2, topY, depth / 2) });
  return expose(g, {}, {}, { width, depth, topY, underApronY, surfaceId: surface.id, shelfId: shelf.id, shelfY });
}

const UP = [0, 1, 0];
const FRONT = [0, 0, 1];

// Forearm rest along a user edge at local +Z, or at -Z when `side` is -1.
const forearmRest = (width, topY, edgeZ, side = 1) => ({
  kind: 'forearm', at: [0, topY, side * (edgeZ - 0.12)], y: UP, z: [0, 0, side], width, depth: 0.24,
});

const seatFrame = (node, height, fields) => ({
  node, y: UP, z: FRONT, height, sitters: 1, legless: false, pitch: 0, backPitch: 0, backHeight: null, armHeight: null, ...fields,
});

function chairTag(g, name, seatY, solids, info, variantId, anchors) {
  tagFurniture(g, { id: name, kind: 'chair', seatY, solids, ...bodySpec(g, FURNITURE_VARIANTS[variantId]) });
  tagAnchors(g, anchors);
  return expose(g, {}, {}, { seatY, ...info });
}

/**
 * Slat-back side chair with a leather seat pad.
 */
export function createStudyChair(K, parent, opts = {}) {
  const { seatY = 0.45 } = opts;
  const name = uid('StudyChair', opts.name);
  const { m } = K;
  const g = seat(K.anchor(parent, name), opts);
  const boardY = seatY - 0.05;

  K.roundedSlab(g, m.oak, 0, boardY, 0, 0.42, 0.03, 0.4, 0.03).name = `${name}.seat`;
  K.roundedSlab(g, m.leather, 0, boardY + 0.03, 0.005, 0.37, 0.02, 0.35, 0.04).name = `${name}.pad`;
  const solids = [solidSpan('seat', -0.21, 0.21, boardY, seatY, -0.2, 0.2)];

  for (const sx of [-1, 1]) {
    K.cylOn(g, m.walnut, sx * 0.17, 0, 0.16, 0.015, boardY, 12, 0.019).name = `${name}.legFront`;
    K.cylOn(g, m.walnut, sx * 0.17, 0, -0.17, 0.016, 0.9, 12, 0.017).name = `${name}.legBack`;
    solids.push(
      solidBox('legFront', sx * 0.17, boardY / 2, 0.16, 0.04, boardY, 0.04),
      solidBox('legBack', sx * 0.17, boardY / 2, -0.17, 0.04, boardY, 0.04),
    );
  }
  K.box(g, m.walnut, 0, 0.865, -0.17, 0.36, 0.07, 0.022).name = `${name}.topRail`;
  K.box(g, m.walnut, 0, 0.56, -0.17, 0.32, 0.035, 0.02).name = `${name}.lowRail`;
  for (const x of [-0.1, 0, 0.1]) {
    K.box(g, m.oak, x, 0.7, -0.17, 0.045, 0.25, 0.012).name = `${name}.slat`;
  }
  for (const sz of [-1, 1]) {
    K.box(g, m.walnut, 0, 0.2, sz * 0.165, 0.31, 0.022, 0.018).name = `${name}.rung`;
  }
  solids.push(solidSpan('back', -0.19, 0.19, seatY, 0.9, -0.19, -0.15));
  const sit = K.anchor(g, `${name}.seatAnchor`, 0, seatY, -0.01);
  return chairTag(g, name, seatY, solids, { depth: 0.4, width: 0.42 }, 'chair.study', {
    seat: seatFrame(sit, seatY, { width: 0.42, depth: 0.4, backHeight: 0.9 }),
  });
}

/**
 * Low leather club chair with rolled arms.
 */
export function createArmchair(K, parent, opts = {}) {
  const { seatY = 0.42 } = opts;
  const name = uid('Armchair', opts.name);
  const { m } = K;
  const g = seat(K.anchor(parent, name), opts);

  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      K.cylOn(g, m.walnut, sx * 0.28, 0, sz * 0.28, 0.022, 0.07, 10, 0.03).name = `${name}.foot`;
    }
  }
  K.boxOn(g, m.leather, 0, 0.07, 0, 0.72, 0.23, 0.72).name = `${name}.base`;
  K.roundedSlab(g, m.leather, 0, 0.3, 0.05, 0.5, seatY - 0.3, 0.56, 0.05).name = `${name}.cushion`;
  for (const sx of [-1, 1]) {
    K.boxOn(g, m.leather, sx * 0.305, 0.3, 0, 0.11, 0.26, 0.72).name = `${name}.arm`;
    const roll = K.cyl(g, m.leather, sx * 0.305, 0.57, 0, 0.062, 0.72, 14);
    roll.rotation.x = pi / 2;
    roll.name = `${name}.armRoll`;
  }
  K.boxOn(g, m.leather, 0, 0.3, -0.29, 0.5, 0.56, 0.14).name = `${name}.back`;
  const cap = K.cyl(g, m.leather, 0, 0.86, -0.29, 0.07, 0.5, 14);
  cap.rotation.z = pi / 2;
  cap.name = `${name}.backRoll`;

  const solids = [
    solidSpan('base', -0.36, 0.36, 0, 0.3, -0.36, 0.36),
    solidSpan('cushion', -0.25, 0.25, 0.3, seatY, -0.23, 0.33),
    solidSpan('armLeft', -0.36, -0.25, 0.3, 0.632, -0.36, 0.36),
    solidSpan('armRight', 0.25, 0.36, 0.3, 0.632, -0.36, 0.36),
    solidSpan('back', -0.25, 0.25, 0.3, 0.93, -0.36, -0.22),
  ];
  const sit = K.anchor(g, `${name}.seatAnchor`, 0, seatY, 0.02);
  return chairTag(g, name, seatY, solids, { depth: 0.72, width: 0.72 }, 'chair.club_armchair', {
    seat: seatFrame(sit, seatY, { width: 0.5, depth: 0.55, backHeight: 0.93, armHeight: 0.632 }),
    rest: [-1, 1].map((side) => ({ kind: 'elbow', at: [side * 0.305, 0.632, 0.08], y: UP, z: FRONT, width: 0.1, depth: 0.5 })),
  });
}

/**
 * Tall round lecture stool on four splayed legs with a brass foot ring.
 */
export function createLectureStool(K, parent, opts = {}) {
  const { seatY = 0.62 } = opts;
  const name = uid('LectureStool', opts.name);
  const { m } = K;
  const g = seat(K.anchor(parent, name), opts);

  K.lathe(
    g,
    m.oak,
    [
      [0, seatY - 0.036],
      [0.16, seatY - 0.036],
      [0.17, seatY - 0.02],
      [0.165, seatY - 0.004],
      [0.14, seatY],
      [0, seatY],
    ],
    0,
    0,
    0,
    24,
  ).name = `${name}.seat`;

  const solids = [solidSpan('seat', -0.17, 0.17, seatY - 0.036, seatY, -0.17, 0.17)];
  for (let i = 0; i < 4; i++) {
    const a = pi / 4 + (i * pi) / 2;
    const cx = Math.cos(a);
    const cz = Math.sin(a);
    K.rod(g, m.walnut, [cx * 0.21, 0.006, cz * 0.21], [cx * 0.1, seatY - 0.03, cz * 0.1], 0.016, 10).name = `${name}.leg`;
    K.cylOn(g, m.walnut, cx * 0.21, 0, cz * 0.21, 0.022, 0.008, 10).name = `${name}.pad`;
    solids.push(solidBox('leg', cx * 0.155, (seatY - 0.03) / 2, cz * 0.155, 0.15, seatY - 0.03, 0.15));
  }
  K.ring(g, m.brass, 0, 0.24, 0, 0.165, 0.008, 28).name = `${name}.footRing`;
  const sit = K.anchor(g, `${name}.seatAnchor`, 0, seatY, 0);
  return chairTag(g, name, seatY, solids, { depth: 0.34, width: 0.34, footRingY: 0.24 }, 'chair.lecture_stool', {
    seat: seatFrame(sit, seatY, { width: 0.33, depth: 0.33 }),
    rest: { kind: 'foot', at: [0, 0.248, 0.165], y: UP, z: FRONT, width: 0.2, depth: 0.016 },
  });
}

/**
 * Suspensor lounge chair: grounded induction base supporting a floating seat shell.
 */
export function createHoverChair(K, parent, opts = {}) {
  const { seatY = 0.44 } = opts;
  const name = uid('HoverChair', opts.name);
  const { m } = K;
  const g = seat(K.anchor(parent, name), opts);

  K.lathe(
    g,
    m.bronzeDark,
    [
      [0, 0],
      [0.3, 0],
      [0.31, 0.012],
      [0.27, 0.04],
      [0.12, 0.052],
      [0, 0.052],
    ],
    0,
    0,
    0,
    32,
  ).name = `${name}.base`;
  K.ring(g, m.ironGall, 0, 0.044, 0, 0.2, 0.006, 32).name = `${name}.coil`;

  const shell = K.dynamic(g, `${name}.shell`, 0, 0, 0);
  K.lathe(
    shell,
    m.slate,
    [
      [0, seatY - 0.2],
      [0.14, seatY - 0.19],
      [0.25, seatY - 0.13],
      [0.28, seatY - 0.06],
      [0, seatY - 0.06],
    ],
    0,
    0,
    0,
    28,
  ).name = `${name}.keel`;
  K.roundedSlab(shell, m.woolTwill, 0, seatY - 0.06, 0.02, 0.5, 0.06, 0.5, 0.09).name = `${name}.pan`;
  K.curvedPanel(shell, m.slate, {
    rxTop: 0.27,
    rzTop: 0.27,
    rxBot: 0.27,
    rzBot: 0.27,
    yTop: 0.5,
    yBot: -0.02,
    thetaStart: pi - 1.15,
    thetaEnd: pi + 1.15,
    thickness: 0.03,
    segsU: 18,
    segsV: 5,
    y: seatY,
  }).name = `${name}.back`;
  K.ring(shell, m.ironGall, 0, seatY - 0.16, 0, 0.2, 0.005, 32).name = `${name}.field`;
  const seatAnchor = K.anchor(shell, `${name}.seatAnchor`, 0, seatY, 0.02);

  function setHover(t) {
    shell.position.y = 0.006 * Math.sin(2 * pi * 0.21 * t);
  }

  const solids = [
    solidSpan('base', -0.31, 0.31, 0, 0.052, -0.31, 0.31),
    solidSpan('pan', -0.28, 0.28, seatY - 0.2, seatY, -0.28, 0.28),
    solidSpan('back', -0.285, 0.285, seatY, seatY + 0.5, -0.285, -0.1),
  ];
  chairTag(g, name, seatY, solids, { depth: 0.56, width: 0.56 }, 'chair.hover', {
    seat: seatFrame(seatAnchor, seatY, { width: 0.5, depth: 0.48, backHeight: seatY + 0.5 }),
  });
  return expose(g, { setHover }, { seat: seatAnchor, shell });
}

/**
 * Open bookcase. Each shelf is a tagged ledge with a free front lip, bounded sides, and rear panel.
 */
export function createBookcase(K, parent, opts = {}) {
  const { width = 1.0, height = 2.0, depth = 0.3, shelves = 5 } = opts;
  const name = uid('Bookcase', opts.name);
  const { m } = K;
  const g = seat(K.anchor(parent, name), opts);
  const side = 0.03;
  const board = 0.025;
  const plinth = 0.08;
  const backZ = -depth / 2 + 0.012;

  for (const sx of [-1, 1]) {
    K.boxOn(g, m.walnut, sx * (width / 2 - side / 2), 0, 0, side, height, depth).name = `${name}.side`;
  }
  K.boxOn(g, m.oak, 0, plinth, -depth / 2 + 0.006, width - 2 * side, height - plinth - board, 0.012).name = `${name}.back`;
  K.boxOn(g, m.suit, 0, 0, -0.01, width - 2 * side, plinth, depth - 0.04).name = `${name}.plinth`;
  K.boxOn(g, m.walnut, 0, height - board, 0, width - 2 * side, board, depth).name = `${name}.topBoard`;
  K.boxOn(g, m.walnut, 0, height, 0.015, width + 0.04, 0.05, depth + 0.03).name = `${name}.cornice`;

  const solids = [
    solidSpan('sideLeft', -width / 2, -width / 2 + side, 0, height, -depth / 2, depth / 2),
    solidSpan('sideRight', width / 2 - side, width / 2, 0, height, -depth / 2, depth / 2),
    solidSpan('back', -width / 2, width / 2, 0, height, -depth / 2, backZ),
    solidSpan('plinth', -width / 2, width / 2, 0, plinth, -depth / 2, depth / 2 - 0.03),
    solidSpan('cornice', -width / 2 - 0.02, width / 2 + 0.02, height - board, height + 0.05, -depth / 2, depth / 2 + 0.03),
  ];

  const pitch = (height - board - plinth - board) / shelves;
  const shelfIds = [];
  const shelfTops = [];
  for (let i = 0; i < shelves; i++) {
    const top = plinth + board + i * pitch;
    K.boxOn(g, m.walnut, 0, top - board, 0.003, width - 2 * side, board, depth - 0.006).name = `${name}.shelf.${i}`;
    solids.push(solidSpan(`shelf.${i}`, -width / 2 + side, width / 2 - side, top - board, top, -depth / 2, depth / 2));
    const tag = tagSurface(g, {
      id: `${name}.shelf.${i}`,
      type: 'shelf',
      topY: top,
      rect: { minX: -width / 2 + side, maxX: width / 2 - side, minZ: backZ, maxZ: depth / 2 },
      edges: { maxZ: 'free', minZ: 'wall_backed', minX: 'bounded', maxX: 'bounded' },
    });
    tagEnclosure(g, {
      id: `${name}.bay.${i}`,
      scope: 'compartment',
      rect: { minX: -width / 2 + side, maxX: width / 2 - side, minZ: backZ, maxZ: depth / 2 },
      edges: { minZ: 'solid', maxX: 'solid', maxZ: 'open', minX: 'solid' },
      minY: top,
      maxY: i < shelves - 1 ? top + pitch - board : height - board,
      surfaceIds: [tag.id],
    });
    shelfIds.push(tag.id);
    shelfTops.push(top);
  }
  tagFurniture(g, {
    id: name,
    kind: 'bookcase',
    cabinetry: true,
    solids,
    wallBacked: opts.wallBacked,
    ...bodySpec(g, FURNITURE_VARIANTS['storage.bookcase']),
  });
  return expose(
    g,
    {},
    {},
    { width, height, depth, shelfIds, shelfTops, shelfClear: pitch - board, shelfDepth: depth / 2 - backZ },
  );
}

/**
 * Museum vitrine: timber base cabinet under a brass-framed glass hood with a fully bounded deck.
 */
export function createVitrineCase(K, parent, opts = {}) {
  const { width = 0.9, depth = 0.5, deckY = 0.9, hood = 0.5 } = opts;
  const name = uid('VitrineCase', opts.name);
  const { m } = K;
  const g = seat(K.anchor(parent, name), opts);

  K.boxOn(g, m.suit, 0, 0, 0, width - 0.06, 0.05, depth - 0.06).name = `${name}.plinth`;
  K.boxOn(g, m.walnut, 0, 0.05, 0, width - 0.02, deckY - 0.08, depth - 0.02).name = `${name}.cabinet`;
  K.roundedSlab(g, m.walnut, 0, deckY - 0.03, 0, width, 0.03, depth, 0.01).name = `${name}.deck`;
  for (const sx of [-1, 1]) {
    K.boxOn(g, m.oak, sx * (width / 4 - 0.005), 0.1, depth / 2 - 0.006, width / 2 - 0.05, deckY - 0.2, 0.012).name = `${name}.door`;
  }

  const ix = width / 2 - 0.035;
  const iz = depth / 2 - 0.035;
  const glass = 0.006;
  for (const sx of [-1, 1]) {
    K.boxOn(g, m.clearGlass, sx * ix, deckY, 0, glass, hood, 2 * iz).name = `${name}.glassSide`;
    for (const sz of [-1, 1]) {
      K.rod(g, m.brass, [sx * ix, deckY, sz * iz], [sx * ix, deckY + hood, sz * iz], 0.006, 8).name = `${name}.post`;
    }
  }
  for (const sz of [-1, 1]) {
    K.boxOn(g, m.clearGlass, 0, deckY, sz * iz, 2 * ix, hood, glass).name = `${name}.glassFace`;
  }
  K.boxOn(g, m.clearGlass, 0, deckY + hood, 0, 2 * ix, glass, 2 * iz).name = `${name}.glassTop`;
  for (const sz of [-1, 1]) {
    K.rod(g, m.brass, [-ix, deckY + hood, sz * iz], [ix, deckY + hood, sz * iz], 0.006, 8).name = `${name}.rail`;
  }
  for (const sx of [-1, 1]) {
    K.rod(g, m.brass, [sx * ix, deckY + hood, -iz], [sx * ix, deckY + hood, iz], 0.006, 8).name = `${name}.rail`;
  }

  tagEnclosure(g, {
    id: `${name}.hood`,
    scope: 'compartment',
    rect: { minX: -ix + glass * 0.5, maxX: ix - glass * 0.5, minZ: -iz + glass * 0.5, maxZ: iz - glass * 0.5 },
    edges: { minZ: 'solid', maxX: 'solid', maxZ: 'solid', minX: 'solid' },
    minY: deckY,
    maxY: deckY + hood,
    surfaceIds: [`${name}.deck`],
  });
  const surface = tagSurface(g, {
    id: `${name}.deck`,
    type: 'pedestal',
    topY: deckY,
    rect: { minX: -ix + 0.01, maxX: ix - 0.01, minZ: -iz + 0.01, maxZ: iz - 0.01 },
    edges: { maxZ: 'bounded', minZ: 'bounded', minX: 'bounded', maxX: 'bounded' },
  });
  tagFurniture(g, {
    ...bodySpec(g, FURNITURE_VARIANTS['storage.vitrine']),
    id: name,
    kind: 'vitrine',
    cabinetry: true,
    wallBacked: opts.wallBacked,
    solids: [
      solidSpan('cabinet', -width / 2, width / 2, 0, deckY, -depth / 2, depth / 2),
      solidSpan('glassLeft', -ix - glass / 2, -ix + glass / 2, deckY, deckY + hood, -iz, iz),
      solidSpan('glassRight', ix - glass / 2, ix + glass / 2, deckY, deckY + hood, -iz, iz),
      solidSpan('glassBack', -ix, ix, deckY, deckY + hood, -iz - glass / 2, -iz + glass / 2),
      solidSpan('glassFront', -ix, ix, deckY, deckY + hood, iz - glass / 2, iz + glass / 2),
      solidSpan('glassTop', -ix, ix, deckY + hood, deckY + hood + glass, -iz, iz),
    ],
  });
  return expose(g, {}, {}, { width, depth, deckY, hood, surfaceId: surface.id });
}

/**
 * Three-drawer cabinet with sliding drawers and brass pulls.
 */
export function createDrawerCabinet(K, parent, opts = {}) {
  const { width = 0.9, depth = 0.48, topY = 0.85, backEdge = 'free' } = opts;
  const name = uid('DrawerCabinet', opts.name);
  const { m } = K;
  const g = seat(K.anchor(parent, name), opts);

  K.boxOn(g, m.suit, 0, 0, -0.01, width - 0.05, 0.07, depth - 0.05).name = `${name}.plinth`;
  K.boxOn(g, m.walnut, 0, 0.07, 0, width - 0.02, topY - 0.1, depth - 0.02).name = `${name}.carcass`;
  K.roundedSlab(g, m.walnut, 0, topY - 0.03, 0, width, 0.03, depth, 0.01).name = `${name}.top`;

  const drawers = [];
  const faceH = (topY - 0.14) / 3;
  for (let i = 0; i < 3; i++) {
    const y = 0.09 + i * (faceH + 0.006);
    const d = K.dynamic(g, `${name}.drawer.${i}`, 0, y, depth / 2 - 0.01);
    K.boxOn(d, m.oak, 0, 0, 0.007, width - 0.07, faceH, 0.014).name = `${name}.face`;
    K.boxOn(d, m.oak, 0, 0.012, -0.16, width - 0.11, faceH - 0.03, 0.31).name = `${name}.box`;
    pulls(K, d, 0, faceH / 2, 0.014, 0.12);
    gripAnchor(K, d, `${name}.pull.${i}`, 0, faceH / 2, 0.034);
    drawers.push(d);
  }

  function setDrawer(i, u) {
    const drawer = drawers[Math.round(i)];
    if (drawer) drawer.position.z = depth / 2 - 0.01 + 0.26 * clamp(u, 0, 1);
  }

  const surface = tagSurface(g, {
    id: `${name}.top`,
    type: 'counter',
    topY,
    rect: { minX: -width / 2, maxX: width / 2, minZ: -depth / 2, maxZ: depth / 2 },
    edges: { maxZ: 'free', minZ: backEdge, minX: 'free', maxX: 'free' },
  });
  tagFurniture(g, {
    ...bodySpec(g, FURNITURE_VARIANTS['storage.drawer_cabinet']),
    id: name,
    kind: 'cabinet',
    cabinetry: true,
    wallBacked: opts.wallBacked,
    solids: [solidSpan('carcass', -width / 2, width / 2, 0, topY, -depth / 2, depth / 2 + 0.03)],
  });
  const drawerMass = measureBody(g, FURNITURE_VARIANTS['storage.drawer_cabinet'].body, { under: drawers[0] }).mass;
  tagAnchors(g, {
    slider: drawers.map((d, i) => ({ name: `drawer.${i}`, at: d.position.toArray(), x: FRONT, y: UP, min: 0, max: 0.26, mass: drawerMass })),
    handle: drawers.map((d, i) => ({
      node: d, name: `drawer.${i}`, at: [0, faceH / 2, 0.034], y: [1, 0, 0], z: FRONT,
      kind: 'pull', motion: 'pull', arm: 0, min: 0, max: 0.26, radius: 0.012, length: 0.12,
    })),
  });
  return expose(g, { setDrawer }, { drawers }, { width, depth, topY, surfaceId: surface.id });
}

/**
 * Reading lectern: stepped plinth, octagonal post, sloped book rest, and level rear candle ledge.
 */
export function createLectern(K, parent, opts = {}) {
  const { ledgeY = 1.2, withBook = true } = opts;
  const name = uid('Lectern', opts.name);
  const { m } = K;
  const g = seat(K.anchor(parent, name), opts);

  K.boxOn(g, m.walnut, 0, 0, 0, 0.5, 0.06, 0.5).name = `${name}.plinth`;
  K.boxOn(g, m.walnut, 0, 0.06, 0, 0.36, 0.05, 0.36).name = `${name}.step`;
  K.cylOn(g, m.oak, 0, 0.11, 0, 0.06, ledgeY - 0.41, 8).name = `${name}.post`;
  K.boxOn(g, m.walnut, 0, ledgeY - 0.3, 0, 0.3, 0.1, 0.3).name = `${name}.capital`;
  K.boxOn(g, m.walnut, 0, ledgeY - 0.2, -0.13, 0.2, 0.17, 0.12).name = `${name}.neck`;
  K.boxOn(g, m.walnut, 0, ledgeY - 0.03, -0.17, 0.56, 0.03, 0.22).name = `${name}.ledge`;

  const rest = K.anchor(g, `${name}.rest`, 0, ledgeY - 0.03, -0.055);
  rest.rotation.x = 0.33;
  K.boxOn(rest, m.walnut, 0, 0, 0.2, 0.56, 0.026, 0.4).name = `${name}.slope`;
  K.boxOn(rest, m.brass, 0, 0.026, 0.385, 0.5, 0.022, 0.014).name = `${name}.lip`;
  if (withBook) {
    K.boxOn(rest, m.bookOxblood, 0, 0.026, 0.2, 0.46, 0.008, 0.3).name = `${name}.bookCover`;
    for (const sx of [-1, 1]) {
      K.boxOn(rest, m.ruledPaper, sx * 0.112, 0.034, 0.2, 0.216, 0.012, 0.28).name = `${name}.bookPage`;
    }
  }

  const surface = tagSurface(g, {
    id: `${name}.ledge`,
    type: 'ledge',
    topY: ledgeY,
    rect: { minX: -0.28, maxX: 0.28, minZ: -0.28, maxZ: -0.06 },
    edges: { maxZ: 'free', minZ: 'free', minX: 'open_side', maxX: 'open_side' },
  });
  tagFurniture(g, {
    ...bodySpec(g, FURNITURE_VARIANTS['stand.lectern']),
    id: name,
    kind: 'lectern',
    solids: [
      solidSpan('plinth', -0.25, 0.25, 0, 0.11, -0.25, 0.25),
      solidSpan('post', -0.06, 0.06, 0.11, ledgeY - 0.3, -0.06, 0.06),
      solidSpan('ledge', -0.28, 0.28, ledgeY - 0.03, ledgeY, -0.28, -0.06),
      solidSpan('neck', -0.1, 0.1, ledgeY - 0.2, ledgeY - 0.03, -0.19, -0.07),
      solidSpan('slope', -0.28, 0.28, ledgeY - 0.2, ledgeY + 0.03, -0.055, 0.34),
    ],
  });
  return expose(
    g,
    {},
    { rest, readerSpot: K.anchor(g, `${name}.readerSpot`, 0, 0, 0.62) },
    { ledgeY, surfaceId: surface.id },
  );
}

/**
 * Square architectural specimen pedestal.
 */
export function createSpecimenPedestal(K, parent, opts = {}) {
  const { width = 0.42, height = 1.0, material = 'ashlar' } = opts;
  const name = uid('SpecimenPedestal', opts.name);
  const { m } = K;
  const g = seat(K.anchor(parent, name), opts);

  K.boxOn(g, m.plinthSlab, 0, 0, 0, width + 0.06, 0.08, width + 0.06).name = `${name}.foot`;
  K.boxOn(g, m[material], 0, 0.08, 0, width - 0.06, height - 0.14, width - 0.06).name = `${name}.shaft`;
  K.roundedSlab(g, m[material], 0, height - 0.06, 0, width, 0.06, width, 0.008).name = `${name}.cap`;
  K.boxOn(g, m.plinthTrim, 0, 0.08, 0, width - 0.052, 0.006, width - 0.052).name = `${name}.trim`;

  const surface = tagSurface(g, {
    id: `${name}.cap`,
    type: 'pedestal',
    topY: height,
    rect: { minX: -width / 2, maxX: width / 2, minZ: -width / 2, maxZ: width / 2 },
  });
  tagFurniture(g, {
    ...bodySpec(g, FURNITURE_VARIANTS['stand.specimen_pedestal']),
    id: name,
    kind: 'pedestal',
    solids: [solidSpan('body', -width / 2 - 0.03, width / 2 + 0.03, 0, height, -width / 2 - 0.03, width / 2 + 0.03)],
  });
  return expose(g, {}, {}, { width, height, surfaceId: surface.id });
}

/**
 * Framed hinged door whose leaf swings toward local +Z about the hinge at local -X.
 * Supports normalised `setOpen(u)`, radian `setDoorAngle(rad)`, lever-handle pre-turn
 * via `setHandle(rad)`, and combined `setDoorState(doorAngle, handleAngle)` for
 * `evalDoorSwing()` integration.
 */
export function createHingedDoor(K, parent, opts = {}) {
  const { leafWidth = 0.86, leafHeight = 2.04, glazed = false, maxAngleDeg = 96 } = opts;
  const name = uid('HingedDoor', opts.name);
  const { m } = K;
  const g = seat(K.anchor(parent, name), opts);
  const jamb = 0.07;
  const frameD = 0.12;
  const max = (maxAngleDeg * pi) / 180;

  for (const sx of [-1, 1]) {
    K.boxOn(g, m.walnut, sx * (leafWidth / 2 + jamb / 2), 0, 0, jamb, leafHeight + 0.01, frameD).name = `${name}.jamb`;
  }
  K.boxOn(g, m.walnut, 0, leafHeight + 0.01, 0, leafWidth + 2 * jamb, 0.08, frameD).name = `${name}.header`;

  const pivot = K.dynamic(g, `${name}.leafPivot`, -leafWidth / 2, 0, 0);
  const lw = leafWidth - 0.008;
  if (glazed) {
    K.boxOn(pivot, m.walnut, lw / 2, 0.006, 0, lw, 0.9, 0.04).name = `${name}.leafLower`;
    for (const x of [0.05, lw - 0.05]) {
      K.boxOn(pivot, m.walnut, x, 0.906, 0, 0.1, leafHeight - 1.0, 0.04).name = `${name}.stile`;
    }
    K.boxOn(pivot, m.walnut, lw / 2, leafHeight - 0.094, 0, lw, 0.1, 0.04).name = `${name}.leafRail`;
    K.boxOn(pivot, m.nightGlass, lw / 2, 0.906, 0, lw - 0.2, leafHeight - 1.0, 0.008).name = `${name}.light`;
  } else {
    K.boxOn(pivot, m.walnut, lw / 2, 0.006, 0, lw, leafHeight - 0.006, 0.04).name = `${name}.leaf`;
    for (const [y, h] of [
      [0.16, 0.62],
      [0.92, 0.94],
    ]) {
      for (const sz of [-1, 1]) {
        K.boxOn(pivot, m.oak, lw / 2, y, sz * 0.023, lw - 0.24, h, 0.006).name = `${name}.panel`;
      }
    }
  }

  const grips = {};
  const leverPivots = [];
  for (const sz of [-1, 1]) {
    K.rod(pivot, m.brass, [lw - 0.07, 1.02, sz * 0.02], [lw - 0.07, 1.02, sz * 0.062], 0.009, 10).name = `${name}.spindle`;
    const leverPivot = K.dynamic(pivot, `${name}.leverPivot${sz > 0 ? 'Front' : 'Back'}`, lw - 0.07, 1.02, sz * 0.058);
    K.rod(leverPivot, m.brass, [0, 0, 0], [-0.12, 0, 0], 0.008, 10).name = `${name}.lever`;
    leverPivots.push(leverPivot);
    grips[sz > 0 ? 'handleFront' : 'handleBack'] = gripAnchor(
      K,
      leverPivot,
      `${name}${sz > 0 ? '.handleFront' : '.handleBack'}`,
      -0.06,
      0,
      0,
    );
  }

  function setOpen(u) {
    pivot.rotation.y = -max * clamp(u, 0, 1);
  }
  function setDoorAngle(angleRad) {
    pivot.rotation.y = -clamp(angleRad, 0, max + 0.08);
  }
  function setHandle(angleRad) {
    const a = clamp(angleRad, -0.9, 0.9);
    for (const lp of leverPivots) lp.rotation.z = a;
  }
  function setDoorState(doorAngleRad, handleAngleRad = 0) {
    setDoorAngle(doorAngleRad);
    setHandle(handleAngleRad);
  }

  tagDoorSwing(g, { id: `${name}.swing`, hinge: [-leafWidth / 2, 0], radius: leafWidth, fromAngle: 0, toAngle: max });
  tagFurniture(g, {
    ...bodySpec(g, FURNITURE_VARIANTS['door.hinged']),
    id: name,
    kind: 'door',
    corridorExempt: true,
    solids: [
      solidSpan('jambLeft', -leafWidth / 2 - jamb, -leafWidth / 2, 0, leafHeight, -frameD / 2, frameD / 2),
      solidSpan('jambRight', leafWidth / 2, leafWidth / 2 + jamb, 0, leafHeight, -frameD / 2, frameD / 2),
    ],
    allowContactWith: opts.allowContactWith,
  });
  const leafBody = measureBody(g, FURNITURE_VARIANTS['door.hinged'].body, { under: pivot });
  // Both levers sit on one spindle, so pressing down turns the back one the other way about its +Z.
  const lever = (node, side, name) => ({
    node, name, y: [-1, 0, 0], z: [0, 0, side], kind: 'lever', motion: 'turn', arm: 0.06,
    min: side > 0 ? 0 : -0.9, max: side > 0 ? 0.9 : 0,
    radius: 0.008, length: 0.12, returnTorque: null, handPose: 'handle_grip',
  });
  tagAnchors(g, {
    hinge: {
      at: [-leafWidth / 2, 0, 0], x: [1, 0, 0], y: UP, z: FRONT, min: 0, max, width: leafWidth,
      mass: leafBody.mass, inertia: inertiaAboutAxis(leafBody, [-leafWidth / 2, 0, 0], UP), closer: null,
    },
    handle: [lever(grips.handleFront, 1, 'front'), lever(grips.handleBack, -1, 'back')],
  });
  return expose(
    g,
    { setOpen, setDoorAngle, setHandle, setDoorState },
    { leaf: pivot, ...grips },
    { leafWidth, leafHeight, maxAngle: max },
  );
}

/**
 * Pairs a chair with a desk/table surface for the knee-clearance gate and throws
 * if `underApronY - seatY < KNEE_CLEARANCE_MIN` (0.22 m).
 */
export function pairChairToDesk(chair, desk, surfaceId = null) {
  const seatY = chair.userData.info?.seatY;
  const info = desk.userData.info || {};
  const surfaces = desk.userData.nx?.surfaces || [];
  const tag = surfaces.find((s) => s.id === (surfaceId || info.surfaceId)) || surfaces[0];
  if (!tag || tag.underApronY == null) {
    throw new Error('pairChairToDesk: desk has no apron datum');
  }
  const clear = tag.underApronY - seatY;
  if (clear < KNEE_CLEARANCE_MIN - 1e-9) {
    throw new Error(
      `pairChairToDesk: ${chair.name} under ${desk.name} leaves ${(clear * 1000).toFixed(0)} mm; ${KNEE_CLEARANCE_MIN * 1000} mm required`,
    );
  }
  chair.userData.nx.furniture.pairedSurfaceId = tag.id;
  return clear;
}

export const FURNITURE_CATALOG = Object.freeze({
  createExecutiveDesk,
  createSeminarTable,
  createDraftingBench,
  createWorkbench,
  createStudyChair,
  createArmchair,
  createLectureStool,
  createHoverChair,
  createBookcase,
  createVitrineCase,
  createDrawerCabinet,
  createLectern,
  createSpecimenPedestal,
  createHingedDoor,
});

/**
 * Variant rows of the furniture factories. `body` rules correct parts drawn as solid blocks
 * that are hollow in use: carcasses, plinths and upholstery take a fill or a bulk density.
 */
export const FURNITURE_VARIANTS = defineVariants([
  designRow({
    id: 'table.executive_desk', family: 'table', form: 'desk', label: 'Twin-pedestal writing desk',
    factory: 'createExecutiveDesk', eraStart: 1880, eraEnd: 1960, culture: ['british', 'american'], style: 'pedestal',
    size: [1.603, 0.803, 0.76], range: { w: [1.1, 2.6], d: [0.6, 1.2], h: [0.7, 0.82] }, kg: 84,
    materials: ['walnut', 'oak', 'brass'],
    body: { mesh: { banding: { fill: 0.011 }, plinth: { material: 'oak', fill: 0.25 }, pedestal: { fill: 0.18 } } },
  }),
  designRow({
    id: 'table.seminar', family: 'table', form: 'dining', label: 'Long seminar table',
    factory: 'createSeminarTable', eraStart: 1850, eraEnd: null, culture: ['european'], style: 'turned_leg',
    size: [2.4, 1, 0.74], range: { w: [1.2, 4.2], d: [0.7, 1.4], h: [0.7, 0.78] }, kg: 73,
    materials: ['oak', 'walnut'],
  }),
  designRow({
    id: 'table.drafting_bench', family: 'table', form: 'bench', label: 'Standing drafting bench',
    factory: 'createDraftingBench', eraStart: 1870, eraEnd: 1970, culture: ['european'], style: 'trestle',
    size: [1.5, 0.8, 1.08], range: { w: [1, 2.2], d: [0.6, 1], h: [0.85, 1.3] }, kg: 43,
    materials: ['oak', 'walnut', 'pine', 'brass'],
    body: { mesh: { board: { material: 'pine' } } },
  }),
  designRow({
    id: 'table.workbench', family: 'table', form: 'bench', label: 'Joiner\'s workbench',
    factory: 'createWorkbench', eraStart: 1700, eraEnd: null, culture: ['european'], style: 'joiner',
    size: [2, 0.87, 0.92], range: { w: [1.2, 3], d: [0.55, 1], h: [0.75, 1.05] }, kg: 97,
    materials: ['oak', 'walnut', 'brass', 'steel'],
  }),
  designRow({
    id: 'chair.study', family: 'chair', form: 'frame', label: 'Slat-back study chair',
    factory: 'createStudyChair', eraStart: 1830, eraEnd: null, culture: ['european', 'american'], style: 'slat_back',
    size: [0.42, 0.4, 0.9], kg: 8, seatY: 0.45, materials: ['oak', 'walnut', 'leather'],
  }),
  designRow({
    id: 'chair.club_armchair', family: 'chair', form: 'upholstered', label: 'Leather club armchair',
    factory: 'createArmchair', eraStart: 1890, eraEnd: null, culture: ['british', 'french'], style: 'club',
    size: [0.731, 0.72, 0.928], kg: 22, seatY: 0.42, materials: ['leather', 'walnut', 'polyurethaneFoam'],
    body: {
      mesh: {
        base: { density: 95 }, cushion: { density: 45 }, arm: { density: 95 }, armRoll: { density: 60 },
        back: { density: 95 }, backRoll: { density: 60 },
      },
    },
  }),
  designRow({
    id: 'chair.lecture_stool', family: 'chair', form: 'stool', label: 'Tall lecture stool',
    factory: 'createLectureStool', eraStart: 1880, eraEnd: null, culture: ['european', 'american'], style: 'laboratory',
    size: [0.346, 0.346, 0.62], kg: 3.8, seatY: 0.62, materials: ['oak', 'walnut', 'brass'],
    body: { mesh: { footRing: { fill: 0.35 } } },
  }),
  designRow({
    id: 'chair.hover', family: 'chair', form: 'upholstered', label: 'Suspensor lounge chair',
    factory: 'createHoverChair', eraStart: 2090, eraEnd: null, culture: ['speculative'], style: 'induction',
    status: 'speculative', size: [0.62, 0.62, 0.94], kg: 27, seatY: 0.44, materials: ['bronze', 'copper', 'abs', 'wool'],
    body: {
      mesh: {
        base: { density: 1600 }, coil: { material: 'copper' }, field: { material: 'copper' }, pan: { density: 60 },
        keel: { mode: 'shell', material: 'abs', thickness: 0.004 }, back: { density: 140 },
      },
    },
  }),
  designRow({
    id: 'storage.bookcase', family: 'storage', label: 'Open bookcase',
    factory: 'createBookcase', eraStart: 1780, eraEnd: null, culture: ['european'], style: 'panelled',
    size: [1.04, 0.33, 2.05], range: { w: [0.5, 2.2], d: [0.24, 0.5], h: [0.8, 2.7] }, kg: 73, materials: ['walnut', 'oak'],
    body: { mesh: { plinth: { material: 'oak', fill: 0.3 }, cornice: { fill: 0.5 } } },
  }),
  designRow({
    id: 'storage.vitrine', family: 'storage', label: 'Museum vitrine',
    factory: 'createVitrineCase', eraStart: 1850, eraEnd: null, culture: ['european'], style: 'museum',
    size: [0.9, 0.5, 1.406], range: { w: [0.5, 2], d: [0.35, 0.8], h: [1, 2.4] }, kg: 74, materials: ['walnut', 'oak', 'sodaGlass', 'brass'],
    body: { mesh: { plinth: { material: 'oak', fill: 0.25 }, cabinet: { fill: 0.14 } } },
  }),
  designRow({
    id: 'storage.drawer_cabinet', family: 'storage', label: 'Three-drawer cabinet',
    factory: 'createDrawerCabinet', eraStart: 1780, eraEnd: null, culture: ['european'], style: 'plain',
    size: [0.9, 0.507, 0.85], range: { w: [0.5, 1.6], d: [0.35, 0.65], h: [0.6, 1.1] }, kg: 63, anchors: ['slider', 'handle'], materials: ['walnut', 'oak', 'brass'],
    body: { mesh: { plinth: { material: 'oak', fill: 0.25 }, carcass: { fill: 0.13 }, box: { fill: 0.18 } } },
  }),
  designRow({
    id: 'stand.lectern', family: 'stand', form: 'frame', label: 'Reading lectern',
    factory: 'createLectern', eraStart: 1300, eraEnd: null, culture: ['european'], style: 'column',
    size: [0.56, 0.612, 1.2], range: { w: [0.5, 0.6], d: [0.5, 0.7], h: [0.95, 1.4] }, kg: 36, materials: ['walnut', 'oak', 'brass', 'cardboard', 'paper'],
  }),
  designRow({
    id: 'stand.specimen_pedestal', family: 'stand', form: 'stone', label: 'Stone specimen pedestal',
    factory: 'createSpecimenPedestal', eraStart: 1750, eraEnd: null, culture: ['european'], style: 'neoclassical',
    size: [0.48, 0.48, 1], range: { w: [0.3, 1], d: [0.3, 1], h: [0.4, 1.6] }, kg: 387, materials: ['limestone', 'brass'],
    body: { mesh: { trim: { material: 'brass', fill: 0.02 } }, fallback: 'limestone' },
  }),
  designRow({
    id: 'door.hinged', family: 'door', form: 'framed', label: 'Panelled hinged door in its frame',
    factory: 'createHingedDoor', eraStart: 1700, eraEnd: null, culture: ['european', 'american'], style: 'panelled',
    size: [1, 0.132, 2.13], range: { w: [0.75, 1.4], d: [0.1, 0.16], h: [1.9, 2.8] }, kg: 78, materials: ['walnut', 'oak', 'brass'],
  }),
]);
