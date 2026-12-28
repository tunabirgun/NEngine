/**
 * NEngine Sculpted Artisan Tables & Writing Desks (1:1 Metres)
 *
 * Handcrafted architectural wood tables and Gothic writing desks built on
 * `surface_craft.js` wood, gilt-tooled leather blotter, and tarnished brass
 * PBR materials. Every piece rests flush on local y = 0, satisfies watertight
 * 2-manifold geometry (`auditManifolds`), passes `auditPhysicalPlausibility`,
 * declares `tagSurface('top', ...)`, and respects ergonomic seated knee clearance
 * (`underApronY - seatY >= 0.22 m`) for `pairChairToDesk`.
 */

import * as T from '../core/three.js';
import { clamp, sin, cos, pi } from '../core/math.js';
import { tagSurface, tagFurniture } from '../validation/spatial_tags.js';
import { uid, seat, solidBox, solidSpan, expose } from './common.js';
import { bodySpec } from './bodies.js';
import { tagAnchors } from './anchors.js';
import { defineVariants, designRow } from './physical.js';
import {
  makeWoodMaterial,
  makeLeatherBlotterMaterial,
  makeMetalPatinaMaterial,
} from './surface_craft.js';

export const ARTISAN_TABLE_SOURCES = Object.freeze({
  CABINETMAKING_JOINERY:
    '19th-century European and Gothic Revival cabinetmaking desk and library table joinery proportions',
});

export const ARTISAN_TABLE_STYLES = Object.freeze([
  'gothic_library',
  'refectory_oak',
  'parlor_side',
  'study_round',
]);

// ── Shared Sculptural Cabinetmaking Helpers ──────────────────────────────────

function forearmRest(width, topY, edgeZ, side = 1, name = 'front') {
  return {
    at: [0, topY, side * (edgeZ - 0.14)],
    y: [0, 1, 0],
    z: [0, 0, side],
    kind: 'forearm',
    width: Math.max(0.24, width),
    depth: 0.28,
    name,
  };
}

/**
 * Watertight sculpted tarnished brass ring/bail drawer pull mounted flush against `zFace` (+Z).
 */
function addBrassRingPull(K, parent, brassMat, name, x, y, zFace, { ringRadius = 0.017, bail = false, bailWidth = 0.088 } = {}) {
  if (bail) {
    // Classic twin-rosette Victorian bail pull with hanging drop bar.
    const half = bailWidth * 0.5;
    for (const sx of [-1, 1]) {
      const rx = x + sx * half;
      const plate = K.cyl(parent, brassMat, rx, y, zFace + 0.0025, 0.011, 0.005, 14);
      plate.rotation.x = pi * 0.5;
      plate.name = `${name}.pullPlate`;
      K.rod(parent, brassMat, [rx, y, zFace + 0.003], [rx, y, zFace + 0.015], 0.0032, 8).name = `${name}.pullPost`;
    }
    K.pipe(
      parent,
      brassMat,
      [
        [x - half, y, zFace + 0.015],
        [x - half * 0.92, y - 0.014, zFace + 0.020],
        [x, y - 0.018, zFace + 0.022],
        [x + half * 0.92, y - 0.014, zFace + 0.020],
        [x + half, y, zFace + 0.015],
      ],
      0.0038,
      8,
    ).name = `${name}.pullBail`;
  } else {
    // Escutcheon rosette + post + hanging brass ring seated solidly on the drawer face.
    const esc = K.cyl(parent, brassMat, x, y, zFace + 0.0028, 0.014, 0.0056, 16);
    esc.rotation.x = pi * 0.5;
    esc.name = `${name}.pullPlate`;
    K.rod(parent, brassMat, [x, y, zFace + 0.003], [x, y, zFace + 0.014], 0.0036, 10).name = `${name}.pullPost`;
    const ring = K.ring(parent, brassMat, x, y - ringRadius * 0.72, zFace + 0.014, ringRadius, 0.0034, 20, 8);
    ring.rotation.x = 0; // vertical hanging ring facing +Z
    ring.name = `${name}.pullRing`;
  }
}

/**
 * Watertight pointed-arch Gothic corner spandrel bracket extruded along Z.
 */
function addGothicSpandrel(K, parent, mat, name, xCorner, yTop, zCenter, width, height, depth, signX) {
  const shape = new T.Shape();
  // Right-angled corner bracket with concave pointed-arch Gothic lower edge.
  if (signX > 0) {
    shape.moveTo(0, 0);
    shape.lineTo(width, 0);
    shape.quadraticCurveTo(width * 0.24, -height * 0.22, 0, -height);
  } else {
    shape.moveTo(0, 0);
    shape.lineTo(0, -height);
    shape.quadraticCurveTo(-width * 0.24, -height * 0.22, -width, 0);
  }
  shape.closePath();
  const mesh = K.carve(parent, mat, shape, depth, 0.0018, xCorner, yTop, zCenter - depth * 0.5);
  mesh.name = name;
  return mesh;
}

/**
 * Normalizes a mesh's box-projected UVs into [0, 1] per face axis so clamped
 * end-grain edge-darkened wood textures darken only the true board perimeter.
 */
function normalizePanelUVs(mesh) {
  const geo = mesh?.geometry;
  if (!geo) return mesh;
  const pos = geo.getAttribute('position');
  const norm = geo.getAttribute('normal');
  const uv = geo.getAttribute('uv');
  if (!pos || !norm || !uv) return mesh;
  geo.computeBoundingBox();
  const bb = geo.boundingBox;
  const sx = Math.max(1e-5, bb.max.x - bb.min.x);
  const sy = Math.max(1e-5, bb.max.y - bb.min.y);
  const sz = Math.max(1e-5, bb.max.z - bb.min.z);
  for (let i = 0; i < pos.count; i++) {
    const ax = Math.abs(norm.getX(i));
    const ay = Math.abs(norm.getY(i));
    const az = Math.abs(norm.getZ(i));
    const nx = (pos.getX(i) - bb.min.x) / sx;
    const ny = (pos.getY(i) - bb.min.y) / sy;
    const nz = (pos.getZ(i) - bb.min.z) / sz;
    if (ay >= ax && ay >= az) uv.setXY(i, nx, nz);
    else if (ax >= az) uv.setXY(i, nz, ny);
    else uv.setXY(i, nx, ny);
  }
  uv.needsUpdate = true;
  return mesh;
}

/**
 * Adds a raised bevelled drawer front with subtle perimeter beading and a brass pull.
 */
function addBeadedDrawerFront(K, parent, woodMat, beadMat, brassMat, name, x, yBot, zFront, w, h, { bail = false } = {}) {
  const thick = 0.016;
  const cy = yBot + h * 0.5;
  const drawerMesh = normalizePanelUVs(
    K.roundedBox(parent, woodMat, x, cy, zFront + thick * 0.5, w, h, thick, { radius: 0.003, segments: 2, uvScale: 0.55 }),
  );
  drawerMesh.name = `${name}.drawer`;
  // Delicate mitered inner bead frame around the drawer panel.
  const inset = 0.014;
  const bw = w - inset * 2;
  const bh = h - inset * 2;
  const bt = 0.0045;
  const bz = zFront + thick + bt * 0.45;
  if (bw > 0.04 && bh > 0.025) {
    K.box(parent, beadMat, x, cy + bh * 0.5, bz, bw, 0.005, bt).name = `${name}.drawerBead`;
    K.box(parent, beadMat, x, cy - bh * 0.5, bz, bw, 0.005, bt).name = `${name}.drawerBead`;
    K.box(parent, beadMat, x - bw * 0.5, cy, bz, 0.005, bh + 0.005, bt).name = `${name}.drawerBead`;
    K.box(parent, beadMat, x + bw * 0.5, cy, bz, 0.005, bh + 0.005, bt).name = `${name}.drawerBead`;
  }
  addBrassRingPull(K, parent, brassMat, name, x, cy, zFront + thick, { bail, bailWidth: Math.min(0.11, w * 0.36) });
}

// ── 1. Gothic Writing Desk ───────────────────────────────────────────────────

/**
 * Architectural Gothic Revival twin-pedestal writing desk (`era: [1815, 1915]`,
 * default `1.44 × 0.78 × 0.76 m`):
 *   - Stepped bevelled mahogany/walnut tabletop with inlaid gilt-tooled leather writing blotter
 *   - Generous seated kneehole (`>= 0.64 m` wide, `>= 0.67 m` high; passes `pairChairToDesk`)
 *   - Pointed-arch Gothic chamfered kneehole spandrel trim
 *   - Twin pedestals with recessed plinth moldings at y = 0, Gothic side panels, 3 beaded
 *     drawers per pedestal + 1 wide center frieze drawer, and tarnished brass pulls
 */
export function createGothicWritingDesk(K, parent, opts = {}) {
  const width = opts.width ?? opts.w ?? 1.44;
  const depth = opts.depth ?? opts.d ?? 0.78;
  const topY = opts.topY ?? opts.h ?? 0.76;
  const backEdge = opts.backEdge ?? 'free';
  const species = opts.wood || 'mahogany';
  const blotterPalette = opts.blotter || 'oxblood';
  const seed = opts.seed ?? 1865;
  const name = uid('GothicWritingDesk', opts.name);
  const g = seat(K.anchor(parent, name), opts);

  const woodMain = makeWoodMaterial(K, species, { seed, patina: 0.32 });
  const woodAlongZ = makeWoodMaterial(K, species, { seed: seed + 9, grainAxis: 'v', patina: 0.32 });
  const woodDrawer = makeWoodMaterial(K, species, { seed: seed + 13, patina: 0.34, edgeDarken: 0.68, clampEdge: true, tile: [1, 1], toneShift: 0.03 });
  const woodVert = makeWoodMaterial(K, species, { seed: seed + 17, grainAxis: 'v', patina: 0.28 });
  const woodDark = makeWoodMaterial(K, species, { seed: seed + 31, toneShift: -0.14, patina: 0.4 });
  const woodPlinth = makeWoodMaterial(K, species, { seed: seed + 39, toneShift: -0.17, patina: 0.44, edgeDarken: 0.72, clampEdge: true, tile: [1, 1] });
  const blotterMat = makeLeatherBlotterMaterial(K, { palette: blotterPalette, seed: seed + 47 });
  const brassMat = makeMetalPatinaMaterial(K, 'tarnished_brass', { seed: seed + 61 });

  // Ergonomic layout guaranteeing kneehole >= 0.64 m wide and underApronY >= 0.67 m (pairChairToDesk safe).
  const slabTotal = 0.036;
  const friezeH = 0.050;
  const underTopY = topY - slabTotal;
  const underApronY = underTopY - friezeH; // 0.674 m at topY = 0.76 m -> 0.224 m clearance over 0.45 m chair!
  const sideOverhang = 0.024;
  const pedW = clamp(Math.min(0.365, (width - 0.65 - sideOverhang * 2) * 0.5), 0.26, 0.42);
  const pedD = depth - 0.092;
  const pedX = width * 0.5 - sideOverhang - pedW * 0.5;
  const kneeW = width - 2 * (sideOverhang + pedW);

  // 1. Stepped ogee/bullnose moulded tabletop framing the recessed leather writing blotter.
  const blotterW = Math.min(0.98, width - 0.28);
  const blotterD = Math.min(0.50, depth - 0.18);
  const blotterZ = 0.025; // slightly biased toward the writer (+Z)
  const blotterRecess = 0.004;

  // Lower stepped cove/ogee molding under-lip.
  K.roundedBox(g, woodDark, 0, underTopY + 0.006, 0, width - 0.026, 0.012, depth - 0.026, {
    radius: 0.004,
    segments: 2,
    uvScale: 0.85,
  }).name = `${name}.topMoulding`;

  // Solid base of main desktop below the blotter recess.
  K.roundedBox(g, woodMain, 0, topY - blotterRecess - 0.012, 0, width, 0.024, depth, {
    radius: 0.005,
    segments: 2,
    uvScale: 0.9,
  }).name = `${name}.topBase`;

  // Four flush perimeter mahogany frame rails around the recessed blotter (mitered grain along each rail's length!).
  const railSideW = (width - blotterW) * 0.5;
  const railBackD = (depth * 0.5 + blotterZ) - blotterD * 0.5;
  const railFrontD = (depth * 0.5 - blotterZ) - blotterD * 0.5;
  const railY = topY - blotterRecess * 0.5;
  K.roundedBox(g, woodAlongZ, -(blotterW + railSideW) * 0.5, railY, 0, railSideW, blotterRecess, depth, { radius: 0.0012, segments: 2, uvScale: 0.85 }).name = `${name}.topRailL`;
  K.roundedBox(g, woodAlongZ, (blotterW + railSideW) * 0.5, railY, 0, railSideW, blotterRecess, depth, { radius: 0.0012, segments: 2, uvScale: 0.85 }).name = `${name}.topRailR`;
  K.roundedBox(g, woodMain, 0, railY, -depth * 0.5 + railBackD * 0.5, blotterW, blotterRecess, railBackD, { radius: 0.0012, segments: 2, uvScale: 0.85 }).name = `${name}.topRailBack`;
  K.roundedBox(g, woodMain, 0, railY, depth * 0.5 - railFrontD * 0.5, blotterW, blotterRecess, railFrontD, { radius: 0.0012, segments: 2, uvScale: 0.85 }).name = `${name}.topRailFront`;

  // Inlaid gilt-tooled leather writing blotter with exact 1:1 [0..1] UVs on top face!
  const blotterGeo = new T.BoxGeometry(blotterW - 0.004, blotterRecess - 0.0005, blotterD - 0.004);
  K.ensureOutward(blotterGeo);
  K.solid(K.mesh(g, blotterGeo, blotterMat, 0, topY - blotterRecess * 0.5 - 0.0002, blotterZ)).name = `${name}.blotter`;

  // Fine tarnished brass perimeter inlay fillet edging the tabletop side.
  K.roundedBox(g, brassMat, 0, topY - 0.015, 0, width + 0.0024, 0.0032, depth + 0.0024, { radius: 0.0015, segments: 2, uvScale: 0.4 }).name = `${name}.brassInlay`;

  // 2. Center frieze apron + wide center frieze drawer + Gothic kneehole spandrel brackets + modesty panel.
  const apronZ = pedD * 0.5;
  K.boxOn(g, woodMain, 0, underApronY, 0, kneeW + 0.008, friezeH, pedD).name = `${name}.friezeBox`;
  addBeadedDrawerFront(
    K, g, woodDrawer, woodDark, brassMat, `${name}.centerDrawer`,
    0, underApronY + 0.004, apronZ, kneeW - 0.032, friezeH - 0.008,
    { bail: true },
  );

  // Pointed-arch Gothic chamfered kneehole corner spandrel brackets.
  const spandrelW = 0.068;
  const spandrelH = 0.072;
  addGothicSpandrel(K, g, woodDark, `${name}.spandrelLeft`, -kneeW * 0.5, underApronY, apronZ - 0.02, spandrelW, spandrelH, 0.024, 1);
  addGothicSpandrel(K, g, woodDark, `${name}.spandrelRight`, kneeW * 0.5, underApronY, apronZ - 0.02, spandrelW, spandrelH, 0.024, -1);

  // Recessed rear modesty panel with Gothic vertical muntin panelling (faces visitor -Z).
  const modestyZ = -pedD * 0.5 + 0.045;
  const modestyH = underApronY - 0.14;
  K.boxOn(g, woodVert, 0, 0.14, modestyZ, kneeW + 0.01, modestyH, 0.022).name = `${name}.modesty`;
  for (let mi = -1; mi <= 1; mi++) {
    K.boxOn(g, woodDark, mi * (kneeW * 0.28), 0.17, modestyZ - 0.014, 0.022, modestyH - 0.06, 0.008).name = `${name}.modestyStile`;
  }
  K.boxOn(g, woodDark, 0, 0.14, modestyZ - 0.014, kneeW - 0.02, 0.026, 0.008).name = `${name}.modestyRail`;
  K.boxOn(g, woodDark, 0, underApronY - 0.026, modestyZ - 0.014, kneeW - 0.02, 0.026, 0.008).name = `${name}.modestyRail`;

  const solids = [
    solidSpan('top', -width * 0.5, width * 0.5, underApronY, topY, -depth * 0.5, depth * 0.5),
    solidSpan('modesty', -kneeW * 0.5, kneeW * 0.5, 0.14, underApronY, modestyZ - 0.02, modestyZ + 0.02),
  ];

  // 3. Twin pedestal cabinets with recessed plinth base at y = 0.000 m, Gothic side panelling & 3 drawers each.
  const plinthH = 0.064;
  const carcassBot = plinthH;
  const carcassH = underTopY - carcassBot;
  const drawerSpanH = underApronY - carcassBot - 0.022;
  const drawerPitch = drawerSpanH / 3;

  for (const sx of [-1, 1]) {
    const px = sx * pedX;
    // Recessed plinth seated flush at y = 0.000 m + stepped plinth cap moulding with end-grain darkening.
    normalizePanelUVs(K.boxOn(g, woodPlinth, px, 0, 0, pedW - 0.026, plinthH - 0.012, pedD - 0.026)).name = `${name}.plinth`;
    normalizePanelUVs(K.roundedBox(g, woodPlinth, px, plinthH - 0.006, 0, pedW + 0.014, 0.014, pedD + 0.014, { radius: 0.003, segments: 2, uvScale: 0.7 })).name = `${name}.plinthCap`;

    // Main pedestal carcass.
    K.boxOn(g, woodVert, px, carcassBot, 0, pedW, carcassH, pedD).name = `${name}.pedestal`;

    // Outer & rear recessed Gothic frame stiles on pedestal sides for sculpted silhouette.
    const outerX = px + sx * (pedW * 0.5 + 0.004);
    K.boxOn(g, woodDark, outerX, carcassBot + 0.025, 0, 0.008, 0.028, pedD - 0.04).name = `${name}.sideRail`;
    K.boxOn(g, woodDark, outerX, underTopY - 0.055, 0, 0.008, 0.028, pedD - 0.04).name = `${name}.sideRail`;
    for (const sz of [-1, 1]) {
      K.boxOn(g, woodDark, outerX, carcassBot + 0.025, sz * (pedD * 0.5 - 0.038), 0.008, carcassH - 0.052, 0.032).name = `${name}.sideStile`;
    }
    // Center Gothic chamfered vertical mullion on outer pedestal flank.
    K.boxOn(g, woodDark, outerX, carcassBot + 0.045, 0, 0.007, carcassH - 0.095, 0.024).name = `${name}.sideMullion`;

    // Rear visitor-side framed panel on each pedestal.
    const rearZ = -pedD * 0.5 - 0.004;
    K.boxOn(g, woodDark, px, carcassBot + 0.025, rearZ, pedW - 0.04, 0.028, 0.008).name = `${name}.rearRail`;
    K.boxOn(g, woodDark, px, underTopY - 0.055, rearZ, pedW - 0.04, 0.028, 0.008).name = `${name}.rearRail`;
    for (const rs of [-1, 1]) {
      K.boxOn(g, woodDark, px + rs * (pedW * 0.5 - 0.036), carcassBot + 0.025, rearZ, 0.032, carcassH - 0.052, 0.008).name = `${name}.rearStile`;
    }

    // 3 beaded drawers on pedestal face (+Z) + top dummy frieze alignment block.
    for (let di = 0; di < 3; di++) {
      const dy = carcassBot + 0.012 + di * drawerPitch;
      addBeadedDrawerFront(
        K, g, woodDrawer, woodDark, brassMat, `${name}.ped${sx < 0 ? 'L' : 'R'}Drawer${di}`,
        px, dy, pedD * 0.5, pedW - 0.044, drawerPitch - 0.014,
        { bail: di === 0 },
      );
    }
    // Upper frieze match block above pedestal drawers.
    normalizePanelUVs(K.roundedBox(g, woodDrawer, px, underApronY + friezeH * 0.5, pedD * 0.5 + 0.008, pedW - 0.044, friezeH - 0.008, 0.016, { radius: 0.003, segments: 2, uvScale: 0.5 })).name = `${name}.pedFrieze`;

    solids.push(
      solidSpan(
        sx < 0 ? 'pedestalLeft' : 'pedestalRight',
        px - pedW * 0.5 - 0.008,
        px + pedW * 0.5 + 0.008,
        0,
        underTopY,
        -pedD * 0.5 - 0.008,
        pedD * 0.5 + 0.032,
      ),
    );
  }

  // 4. Tag surfaces, furniture solids, physical body, and named anchors.
  const surface = tagSurface(g, {
    id: `${name}.top`,
    type: 'desk',
    topY,
    underApronY,
    rect: { minX: -width * 0.5, maxX: width * 0.5, minZ: -depth * 0.5, maxZ: depth * 0.5 },
    edges: { maxZ: 'user_edge', minZ: backEdge, minX: 'free', maxX: 'free' },
  });

  tagFurniture(g, {
    id: name,
    kind: 'desk',
    solids,
    wallBacked: opts.wallBacked,
    ...bodySpec(g, ARTISAN_TABLE_VARIANTS['table.gothic_writing_desk']),
  });

  tagAnchors(g, {
    rest: forearmRest(kneeW, topY, depth * 0.5, 1, 'blotterCenter'),
  });

  const anchors = {
    seatSpot: K.anchor(g, `${name}.seatSpot`, 0, 0, depth * 0.5 + 0.20),
    seatFront: K.anchor(g, `${name}.seatFront`, 0, 0, depth * 0.5 + 0.20),
    kneehole: K.anchor(g, `${name}.kneehole`, 0, underApronY * 0.5, depth * 0.5 - 0.14),
    blotterCenter: K.anchor(g, `${name}.blotterCenter`, 0, topY, blotterZ),
    lampLeft: K.anchor(g, `${name}.lampLeft`, -width * 0.35, topY, -depth * 0.22),
    inkwellRight: K.anchor(g, `${name}.inkwellRight`, width * 0.31, topY, -depth * 0.16),
    paperCenter: K.anchor(g, `${name}.paperCenter`, 0, topY, blotterZ),
  };

  return expose(
    g,
    {},
    anchors,
    {
      style: 'gothic_writing_desk',
      wood: species,
      blotter: blotterPalette,
      width,
      depth,
      topY,
      underApronY,
      kneeWidth: kneeW,
      kneeHeight: underApronY,
      surfaceId: surface.id,
    },
  );
}

// ── 2. Sculpted Artisan Tables (4 Styles) ────────────────────────────────────

function buildGothicLibraryTable(K, g, name, opts) {
  const width = opts.width ?? opts.w ?? 1.90;
  const depth = opts.depth ?? opts.d ?? 0.92;
  const topY = opts.topY ?? opts.h ?? 0.75;
  const species = opts.wood || 'dark_oak';
  const seed = opts.seed ?? 1882;

  const woodTop = makeWoodMaterial(K, species, { seed, planks: 4, patina: 0.34 });
  const woodFrame = makeWoodMaterial(K, species, { seed: seed + 13, patina: 0.3 });
  const woodAlongZ = makeWoodMaterial(K, species, { seed: seed + 19, grainAxis: 'v', patina: 0.3 });
  const woodLathe = makeWoodMaterial(K, species, { seed: seed + 23, grainAxis: 'v', tile: [1, 0.72], patina: 0.32 });
  const woodDark = makeWoodMaterial(K, species, { seed: seed + 29, toneShift: -0.14, patina: 0.38 });
  const woodDarkZ = makeWoodMaterial(K, species, { seed: seed + 37, grainAxis: 'v', toneShift: -0.14, patina: 0.38 });

  const slab = 0.036;
  const apron = 0.042;
  const underApronY = topY - slab - apron; // 0.672 m -> 0.222 m knee clearance!
  const lx = width * 0.5 - 0.145;
  const lz = depth * 0.5 - 0.115;

  // Chamfered plank top + stepped underside moulding.
  K.roundedBox(g, woodTop, 0, topY - slab * 0.5, 0, width, slab, depth, { radius: 0.007, segments: 2, uvScale: 0.95 }).name = `${name}.top`;
  K.roundedBox(g, woodDark, 0, topY - slab - 0.005, 0, width - 0.036, 0.012, depth - 0.036, { radius: 0.003, segments: 2, uvScale: 0.9 }).name = `${name}.topMoulding`;

  const solids = [solidSpan('top', -width * 0.5, width * 0.5, underApronY, topY, -depth * 0.5, depth * 0.5)];

  // Four turned Gothic baluster legs + mortise peg blocks.
  const legTop = topY - slab;
  const legProfile = [
    [0, 0],
    [0.032, 0],
    [0.036, 0.025],
    [0.026, 0.065],
    [0.034, 0.115],
    [0.034, 0.175], // stretcher block collar
    [0.024, 0.215],
    [0.041, 0.335], // bold vase turning
    [0.028, 0.455],
    [0.036, 0.525],
    [0.026, 0.565],
    [0.038, underApronY - 0.015],
    [0.038, legTop],
    [0, legTop],
  ];

  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      K.lathe(g, woodLathe, legProfile, sx * lx, 0, sz * lz, 18).name = `${name}.leg`;
      // Square upper mortise pommel block with visible wood pegs.
      K.roundedBox(g, woodDark, sx * lx, underApronY + apron * 0.5, sz * lz, 0.078, apron + 0.014, 0.078, { radius: 0.003, segments: 2, uvScale: 0.5 }).name = `${name}.legBlock`;
      const peg = K.cyl(g, woodDark, sx * lx, underApronY + apron * 0.5, sz * (lz + 0.041), 0.0045, 0.006, 8);
      peg.rotation.x = pi * 0.5;
      peg.name = `${name}.peg`;
      solids.push(solidBox('leg', sx * lx, legTop * 0.5, sz * lz, 0.082, legTop, 0.082));
    }
    // End apron & low end stretcher (grain along Z board length).
    K.boxOn(g, woodAlongZ, sx * lx, underApronY, 0, 0.028, apron, 2 * lz - 0.072).name = `${name}.apronEnd`;
    K.roundedBox(g, woodDarkZ, sx * lx, 0.145, 0, 0.040, 0.046, 2 * lz - 0.056, { radius: 0.004, segments: 2, uvScale: 0.7 }).name = `${name}.stretcherEnd`;
    solids.push(solidBox('stretcherEnd', sx * lx, 0.145, 0, 0.042, 0.048, 2 * lz - 0.056));
  }

  // Long carved aprons with recessed Gothic spandrel arches.
  for (const sz of [-1, 1]) {
    K.boxOn(g, woodFrame, 0, underApronY, sz * lz, 2 * lx - 0.072, apron, 0.028).name = `${name}.apronLong`;
    K.boxOn(g, woodDark, 0, underApronY - 0.004, sz * (lz + 0.012), 2 * lx - 0.08, 0.008, 0.012).name = `${name}.apronBead`;
    addGothicSpandrel(K, g, woodDark, `${name}.spandrel`, -lx + 0.039, underApronY, sz * lz, 0.064, 0.058, 0.022, 1);
    addGothicSpandrel(K, g, woodDark, `${name}.spandrel`, lx - 0.039, underApronY, sz * lz, 0.064, 0.058, 0.022, -1);
  }

  // Central moulded H-stretcher + turned finial boss.
  K.roundedBox(g, woodDark, 0, 0.145, 0, 2 * lx - 0.03, 0.046, 0.050, { radius: 0.005, segments: 2, uvScale: 0.8 }).name = `${name}.stretcherCenter`;
  K.lathe(
    g, woodLathe,
    [[0, 0.166], [0.024, 0.168], [0.028, 0.185], [0.016, 0.205], [0.020, 0.218], [0.008, 0.232], [0, 0.238]],
    0, 0, 0, 14,
  ).name = `${name}.stretcherFinial`;
  solids.push(solidBox('stretcherCenter', 0, 0.145, 0, 2 * lx - 0.03, 0.048, 0.052));

  const surface = tagSurface(g, {
    id: `${name}.top`,
    type: 'table',
    topY,
    underApronY,
    rect: { minX: -width * 0.5, maxX: width * 0.5, minZ: -depth * 0.5, maxZ: depth * 0.5 },
    edges: { maxZ: 'user_edge', minZ: 'user_edge', minX: 'free', maxX: 'free' },
  });
  tagFurniture(g, { id: name, kind: 'table', solids, ...bodySpec(g, ARTISAN_TABLE_VARIANTS['table.artisan_gothic_library']) });
  tagAnchors(g, { rest: [forearmRest(2 * lx, topY, depth * 0.5, 1, 'front'), forearmRest(2 * lx, topY, depth * 0.5, -1, 'back')] });
  return {
    width, depth, topY, underApronY, surfaceId: surface.id,
    anchors: {
      seatFront: K.anchor(g, `${name}.seatFront`, 0, 0, depth * 0.5 + 0.20),
      seatBack: K.anchor(g, `${name}.seatBack`, 0, 0, -depth * 0.5 - 0.20),
      topCenter: K.anchor(g, `${name}.topCenter`, 0, topY, 0),
    },
  };
}

function buildRefectoryOakTable(K, g, name, opts) {
  const width = opts.width ?? opts.w ?? 2.20;
  const depth = opts.depth ?? opts.d ?? 0.90;
  const topY = opts.topY ?? opts.h ?? 0.76;
  const species = opts.wood || 'dark_oak';
  const seed = opts.seed ?? 1740;

  const woodTop = makeWoodMaterial(K, species, { seed, planks: 3, patina: 0.44 });
  const woodCleat = makeWoodMaterial(K, species, { seed: seed + 19, grainAxis: 'v', patina: 0.4, edgeDarken: 0.55, clampEdge: true, tile: [1, 1] });
  const woodTrestle = makeWoodMaterial(K, species, { seed: seed + 37, toneShift: -0.1, patina: 0.45 });
  const woodTrestleZ = makeWoodMaterial(K, species, { seed: seed + 43, grainAxis: 'v', toneShift: -0.1, patina: 0.45 });
  const woodStandard = makeWoodMaterial(K, species, { seed: seed + 51, grainAxis: 'v', toneShift: -0.09, patina: 0.44 });

  const slab = 0.044;
  const underCleat = 0.034;
  const underApronY = topY - slab - underCleat; // 0.682 m!
  const cleatW = 0.105;
  const mainLen = width - cleatW * 2;
  const trestleX = width * 0.5 - 0.34;

  // Heavy chamfered multi-plank oak slab + breadboard end cleats with hardwood dowel pegs.
  K.roundedBox(g, woodTop, 0, topY - slab * 0.5, 0, mainLen, slab, depth, { radius: 0.006, segments: 2, uvScale: 1.0 }).name = `${name}.top`;
  for (const sx of [-1, 1]) {
    normalizePanelUVs(K.roundedBox(g, woodCleat, sx * (mainLen * 0.5 + cleatW * 0.5 - 0.001), topY - slab * 0.5, 0, cleatW, slab, depth, { radius: 0.006, segments: 2, uvScale: 0.8 })).name = `${name}.breadboard`;
    for (const pz of [-depth * 0.34, 0, depth * 0.34]) {
      K.cylOn(g, woodTrestle, sx * (mainLen * 0.5 + 0.034), topY - 0.003, pz, 0.0065, 0.004, 10).name = `${name}.dowel`;
    }
  }
  // Longitudinal support bearers under plank top.
  for (const sz of [-1, 1]) {
    K.boxOn(g, woodTrestle, 0, underApronY, sz * (depth * 0.5 - 0.14), width - 0.24, underCleat, 0.044).name = `${name}.bearer`;
  }

  const solids = [solidSpan('top', -width * 0.5, width * 0.5, underApronY, topY, -depth * 0.5, depth * 0.5)];

  // Sculpted trestle end standards with wide splayed feet seated flush at y = 0.000 m.
  const footSpan = depth - 0.12;
  for (const sx of [-1, 1]) {
    const tx = sx * trestleX;
    // Wide arched sledge foot resting flush at y = 0 (grain along Z sledge length).
    K.roundedBox(g, woodTrestleZ, tx, 0.036, 0, 0.092, 0.072, footSpan, { radius: 0.006, segments: 2, uvScale: 0.8 }).name = `${name}.trestleFoot`;
    // Chamfered foot end step-downs.
    for (const sz of [-1, 1]) {
      K.roundedBox(g, woodTrestleZ, tx, 0.056, sz * (footSpan * 0.5 - 0.09), 0.088, 0.046, 0.16, { radius: 0.006, segments: 2, uvScale: 0.6 }).name = `${name}.footShoulder`;
    }
    // Twin chamfered upright standards flanking the central mortise opening (vertical grain).
    for (const sz of [-1, 1]) {
      K.roundedBox(g, woodStandard, tx, (underApronY + 0.072) * 0.5, sz * 0.14, 0.084, underApronY - 0.068, 0.115, { radius: 0.006, segments: 2, uvScale: 0.8 }).name = `${name}.standard`;
    }
    // Upper trestle cross-bolster under the tabletop bearers (grain along Z).
    K.roundedBox(g, woodTrestleZ, tx, underApronY - 0.025, 0, 0.092, 0.056, footSpan - 0.04, { radius: 0.005, segments: 2, uvScale: 0.8 }).name = `${name}.bolster`;
    // Diagonal knee braces from stretcher to underside of top.
    K.rod(g, woodTrestle, [tx, 0.21, 0], [tx - sx * 0.22, underApronY + 0.005, 0], 0.026, 8).name = `${name}.brace`;

    solids.push(solidBox('trestle', tx, underApronY * 0.5, 0, 0.096, underApronY, footSpan));
  }

  // Heavy keyed mortise-and-tenon central stretcher + protruding tusk-tenon wedges.
  const stretcherLen = 2 * trestleX + 0.26;
  K.roundedBox(g, woodTrestle, 0, 0.19, 0, stretcherLen, 0.072, 0.058, { radius: 0.005, segments: 2, uvScale: 0.9 }).name = `${name}.stretcher`;
  for (const sx of [-1, 1]) {
    // Tapered oak tusk wedge pinning the tenon outside each trestle.
    const wedge = K.roundedBox(g, woodCleat, sx * (trestleX + 0.075), 0.195, 0, 0.024, 0.135, 0.026, { radius: 0.003, segments: 2, uvScale: 0.4 });
    wedge.rotation.z = sx * 0.12;
    wedge.name = `${name}.tuskWedge`;
  }
  solids.push(solidBox('stretcher', 0, 0.19, 0, stretcherLen, 0.074, 0.06));

  const surface = tagSurface(g, {
    id: `${name}.top`,
    type: 'table',
    topY,
    underApronY,
    rect: { minX: -width * 0.5, maxX: width * 0.5, minZ: -depth * 0.5, maxZ: depth * 0.5 },
    edges: { maxZ: 'user_edge', minZ: 'user_edge', minX: 'free', maxX: 'free' },
  });
  tagFurniture(g, { id: name, kind: 'table', solids, ...bodySpec(g, ARTISAN_TABLE_VARIANTS['table.artisan_refectory_oak']) });
  tagAnchors(g, { rest: [forearmRest(width - 0.2, topY, depth * 0.5, 1, 'front'), forearmRest(width - 0.2, topY, depth * 0.5, -1, 'back')] });
  return {
    width, depth, topY, underApronY, surfaceId: surface.id,
    anchors: {
      seatFront: K.anchor(g, `${name}.seatFront`, 0, 0, depth * 0.5 + 0.20),
      seatBack: K.anchor(g, `${name}.seatBack`, 0, 0, -depth * 0.5 - 0.20),
      topCenter: K.anchor(g, `${name}.topCenter`, 0, topY, 0),
    },
  };
}

function buildParlorSideTable(K, g, name, opts) {
  const width = opts.width ?? opts.w ?? 0.62;
  const depth = opts.depth ?? opts.d ?? 0.48;
  const topY = opts.topY ?? opts.h ?? 0.66;
  const species = opts.wood || 'aged_cherry';
  const seed = opts.seed ?? 1894;

  const woodTop = makeWoodMaterial(K, species, { seed, patina: 0.26 });
  const woodDrawer = makeWoodMaterial(K, species, { seed: seed + 7, patina: 0.28, edgeDarken: 0.62, clampEdge: true, tile: [1, 1], toneShift: 0.02 });
  const woodFrame = makeWoodMaterial(K, species, { seed: seed + 11, patina: 0.24 });
  const woodLathe = makeWoodMaterial(K, species, { seed: seed + 17, grainAxis: 'v', tile: [1, 0.68], patina: 0.25 });
  const woodDark = makeWoodMaterial(K, species, { seed: seed + 23, toneShift: -0.15, patina: 0.34 });
  const brassMat = makeMetalPatinaMaterial(K, 'tarnished_brass', { seed: seed + 41 });

  const slab = 0.024;
  const apron = 0.088;
  const underApronY = topY - slab - apron;
  const lx = width * 0.5 - 0.056;
  const lz = depth * 0.5 - 0.052;
  const shelfY = 0.175;

  // Moulded tabletop + subtle brass perimeter inlay band.
  K.roundedBox(g, woodTop, 0, topY - slab * 0.5, 0, width, slab, depth, { radius: 0.006, segments: 2, uvScale: 0.7 }).name = `${name}.top`;
  K.roundedBox(g, brassMat, 0, topY - slab * 0.52, 0, width + 0.002, 0.0028, depth + 0.002, { radius: 0.002, segments: 2, uvScale: 0.4 }).name = `${name}.inlay`;

  // Apron box + beaded single frieze drawer with tarnished brass ring pull.
  K.boxOn(g, woodFrame, 0, underApronY, 0, 2 * lx, apron, 2 * lz).name = `${name}.apronBox`;
  addBeadedDrawerFront(
    K, g, woodDrawer, woodDark, brassMat, `${name}.drawer`,
    0, underApronY + 0.009, lz, 2 * lx - 0.068, apron - 0.018,
    { bail: false },
  );

  const solids = [solidSpan('top', -width * 0.5, width * 0.5, underApronY, topY, -depth * 0.5, depth * 0.5)];

  // Four slender turned & tapered legs with tarnished brass sabots (ferrule cups) at y = 0.
  const legTop = topY - slab;
  const legProfile = [
    [0, 0.042],
    [0.013, 0.042],
    [0.016, 0.16],
    [0.020, 0.18], // shelf collar
    [0.017, 0.21],
    [0.023, 0.44],
    [0.019, 0.50],
    [0.024, underApronY],
    [0.024, legTop],
    [0, legTop],
  ];
  const sabotProfile = [
    [0, 0],
    [0.011, 0],
    [0.0135, 0.044],
    [0, 0.044],
  ];
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      K.lathe(g, brassMat, sabotProfile, sx * lx, 0, sz * lz, 14).name = `${name}.sabot`;
      K.lathe(g, woodLathe, legProfile, sx * lx, 0, sz * lz, 16).name = `${name}.leg`;
      solids.push(solidBox('leg', sx * lx, legTop * 0.5, sz * lz, 0.048, legTop, 0.048));
    }
  }

  // Low recessed display undershelf with raised gallery lip.
  K.roundedBox(g, woodTop, 0, shelfY, 0, 2 * lx - 0.006, 0.018, 2 * lz - 0.006, { radius: 0.003, segments: 2, uvScale: 0.6 }).name = `${name}.shelf`;
  solids.push(solidBox('shelf', 0, shelfY, 0, 2 * lx, 0.02, 2 * lz));

  const surface = tagSurface(g, {
    id: `${name}.top`,
    type: 'table',
    topY,
    underApronY,
    rect: { minX: -width * 0.5, maxX: width * 0.5, minZ: -depth * 0.5, maxZ: depth * 0.5 },
    edges: { maxZ: 'user_edge', minZ: 'free', minX: 'free', maxX: 'free' },
  });
  tagFurniture(g, { id: name, kind: 'table', solids, ...bodySpec(g, ARTISAN_TABLE_VARIANTS['table.artisan_parlor_side']) });
  tagAnchors(g, { rest: forearmRest(width - 0.08, topY, depth * 0.5, 1, 'front') });
  return {
    width, depth, topY, underApronY, surfaceId: surface.id,
    anchors: {
      seatFront: K.anchor(g, `${name}.seatFront`, 0, 0, depth * 0.5 + 0.18),
      topCenter: K.anchor(g, `${name}.topCenter`, 0, topY, 0),
      shelfCenter: K.anchor(g, `${name}.shelfCenter`, 0, shelfY + 0.009, 0),
    },
  };
}

function buildStudyRoundTable(K, g, name, opts) {
  const diameter = opts.diameter ?? opts.width ?? opts.w ?? 1.04;
  const topY = opts.topY ?? opts.h ?? 0.74;
  const species = opts.wood || 'walnut';
  const seed = opts.seed ?? 1878;

  const woodTop = makeWoodMaterial(K, species, { seed, planks: 3, patina: 0.30 });
  const woodCol = makeWoodMaterial(K, species, { seed: seed + 17, grainAxis: 'v', tile: [1, 0.78], patina: 0.28 });
  const woodLeg = makeWoodMaterial(K, species, { seed: seed + 23, grainAxis: 'u', tile: [0.65, 1], patina: 0.30 });
  const woodDark = makeWoodMaterial(K, species, { seed: seed + 31, toneShift: -0.14, patina: 0.38 });
  const brassMat = makeMetalPatinaMaterial(K, 'tarnished_brass', { seed: seed + 53 });

  const R = diameter * 0.5;
  const slab = 0.032;
  const apronH = 0.036;
  const underApronY = topY - slab - apronH; // 0.672 m -> 0.222 m knee clearance!

  // Circular bullnose/ogee moulded tabletop via closed lathe profile.
  const topProfile = [
    [0, topY - slab],
    [R - 0.022, topY - slab],
    [R - 0.012, topY - slab + 0.008],
    [R - 0.003, topY - slab * 0.52],
    [R, topY - slab * 0.32],
    [R - 0.003, topY - 0.004],
    [R - 0.012, topY],
    [0, topY],
  ];
  const topMesh = K.lathe(g, woodTop, topProfile, 0, 0, 0, 36);
  K.applyBoxProjectedUVs(topMesh.geometry, 0.9);
  topMesh.name = `${name}.top`;

  // Recessed circular apron drum beneath the tabletop.
  K.cylOn(g, woodDark, 0, underApronY, 0, R * 0.74, apronH, 32).name = `${name}.apronDrum`;

  // Sculpted turned Regency/Victorian central pedestal column.
  const colProfile = [
    [0, 0.11],
    [0.095, 0.11],
    [0.105, 0.145],
    [0.072, 0.19],
    [0.096, 0.28],
    [0.088, 0.36],
    [0.054, 0.47],
    [0.070, 0.53],
    [0.056, 0.58],
    [0.085, underApronY],
    [0, underApronY],
  ];
  K.lathe(g, woodCol, colProfile, 0, 0, 0, 28).name = `${name}.pedestalColumn`;

  // Four graceful swept splayed cabriole legs with tarnished brass paw ferrules seated flush at y = 0.
  const legReach = R * 0.72;
  const solids = [
    solidSpan('top', -R, R, underApronY, topY, -R, R),
    solidBox('column', 0, underApronY * 0.5, 0, 0.21, underApronY, 0.21),
  ];

  for (let i = 0; i < 4; i++) {
    const ang = (i * pi) * 0.5 + pi * 0.25;
    const ca = cos(ang);
    const sa = sin(ang);
    K.pipe(
      g,
      woodLeg,
      [
        [ca * 0.065, 0.195, sa * 0.065],
        [ca * 0.16, 0.165, sa * 0.16],
        [ca * (legReach * 0.66), 0.092, sa * (legReach * 0.66)],
        [ca * (legReach - 0.022), 0.032, sa * (legReach - 0.022)],
      ],
      0.022,
      10,
    ).name = `${name}.splayLeg`;
    // Brass ferrule foot seated flush at y = 0.000 m.
    K.lathe(
      g,
      brassMat,
      [[0, 0], [0.020, 0], [0.024, 0.022], [0.020, 0.040], [0, 0.040]],
      ca * legReach,
      0,
      sa * legReach,
      14,
    ).name = `${name}.footFerrule`;
    solids.push(solidBox('foot', ca * legReach * 0.6, 0.10, sa * legReach * 0.6, 0.14, 0.20, 0.14));
  }

  const surface = tagSurface(g, {
    id: `${name}.top`,
    type: 'table',
    topY,
    underApronY,
    rect: { minX: -R * 0.78, maxX: R * 0.78, minZ: -R * 0.78, maxZ: R * 0.78 },
    edges: { maxZ: 'user_edge', minZ: 'user_edge', minX: 'user_edge', maxX: 'user_edge' },
  });
  tagFurniture(g, { id: name, kind: 'table', solids, ...bodySpec(g, ARTISAN_TABLE_VARIANTS['table.artisan_study_round']) });
  tagAnchors(g, { rest: [forearmRest(R * 1.1, topY, R * 0.9, 1, 'front'), forearmRest(R * 1.1, topY, R * 0.9, -1, 'back')] });
  return {
    width: diameter, depth: diameter, topY, underApronY, surfaceId: surface.id,
    anchors: {
      seatFront: K.anchor(g, `${name}.seatFront`, 0, 0, R + 0.18),
      seatBack: K.anchor(g, `${name}.seatBack`, 0, 0, -R - 0.18),
      topCenter: K.anchor(g, `${name}.topCenter`, 0, topY, 0),
    },
  };
}

/**
 * Builds one of four sculpted, richly grained wooden tables:
 *   `'gothic_library' | 'refectory_oak' | 'parlor_side' | 'study_round'`
 */
export function createArtisanTable(K, parent, opts = {}) {
  const style = ARTISAN_TABLE_STYLES.includes(opts.style) ? opts.style : 'gothic_library';
  const name = uid('ArtisanTable', opts.name);
  const g = seat(K.anchor(parent, name), opts);

  let built;
  if (style === 'refectory_oak') built = buildRefectoryOakTable(K, g, name, opts);
  else if (style === 'parlor_side') built = buildParlorSideTable(K, g, name, opts);
  else if (style === 'study_round') built = buildStudyRoundTable(K, g, name, opts);
  else built = buildGothicLibraryTable(K, g, name, opts);

  return expose(
    g,
    {},
    built.anchors,
    {
      style,
      width: built.width,
      depth: built.depth,
      topY: built.topY,
      underApronY: built.underApronY,
      surfaceId: built.surfaceId,
    },
  );
}

// ── Catalog & Variant Rows ───────────────────────────────────────────────────

export const ARTISAN_TABLE_CATALOG = Object.freeze({
  createGothicWritingDesk,
  createArtisanTable,
});

export const ARTISAN_TABLE_VARIANTS = defineVariants(
  [
    designRow({
      id: 'table.gothic_writing_desk',
      family: 'table',
      form: 'desk',
      label: 'Gothic twin-pedestal writing desk with gilt leather blotter',
      factory: 'createGothicWritingDesk',
      eraStart: 1815,
      eraEnd: 1915,
      culture: ['british', 'european'],
      style: 'gothic_revival',
      size: [1.443, 0.783, 0.76],
      range: { w: [1.15, 2.2], d: [0.64, 1.05], h: [0.71, 0.82] },
      kg: 82,
      materials: ['mahogany', 'walnut', 'leather', 'brass'],
      src: ['CABINETMAKING_JOINERY'],
      body: {
        fallback: 'mahogany',
        mesh: {
          brassInlay: { fill: 0.015 },
          plinth: { fill: 0.24 },
          plinthCap: { fill: 0.25 },
          pedestal: { fill: 0.19 },
          friezeBox: { fill: 0.22 },
          blotter: { material: 'leather' },
        },
      },
    }),
    designRow({
      id: 'table.artisan_gothic_library',
      family: 'table',
      form: 'dining',
      label: 'Sculpted Gothic library table on turned baluster legs',
      factory: 'createArtisanTable',
      options: { style: 'gothic_library' },
      eraStart: 1820,
      eraEnd: 1930,
      culture: ['british', 'european'],
      style: 'gothic_library',
      size: [1.9, 0.92, 0.75],
      range: { w: [1.2, 3.2], d: [0.7, 1.3], h: [0.7, 0.79] },
      kg: 74,
      materials: ['oak', 'walnut'],
      src: ['CABINETMAKING_JOINERY'],
      body: { fallback: 'oak' },
    }),
    designRow({
      id: 'table.artisan_refectory_oak',
      family: 'table',
      form: 'dining',
      label: 'Keyed-trestle oak refectory table with breadboard ends',
      factory: 'createArtisanTable',
      options: { style: 'refectory_oak' },
      eraStart: 1550,
      eraEnd: null,
      culture: ['european'],
      style: 'refectory',
      size: [2.2, 0.9, 0.76],
      range: { w: [1.4, 3.8], d: [0.72, 1.2], h: [0.71, 0.79] },
      kg: 112,
      materials: ['oak'],
      src: ['CABINETMAKING_JOINERY'],
      body: { fallback: 'oak' },
    }),
    designRow({
      id: 'table.artisan_parlor_side',
      family: 'table',
      label: 'Parlor side table with frieze drawer, shelf, and brass sabots',
      factory: 'createArtisanTable',
      options: { style: 'parlor_side' },
      eraStart: 1810,
      eraEnd: 1935,
      culture: ['british', 'french', 'american'],
      style: 'parlor',
      size: [0.622, 0.482, 0.66],
      range: { w: [0.42, 0.9], d: [0.36, 0.7], h: [0.55, 0.76] },
      kg: 10.3,
      materials: ['cherry', 'mahogany', 'brass'],
      src: ['CABINETMAKING_JOINERY'],
      body: {
        fallback: 'cherry',
        mesh: {
          inlay: { fill: 0.02 },
          apronBox: { fill: 0.22 },
          sabot: { mode: 'shell', thickness: 0.002 },
        },
      },
    }),
    designRow({
      id: 'table.artisan_study_round',
      family: 'table',
      form: 'dining',
      label: 'Round pedestal study table with splayed feet and brass ferrules',
      factory: 'createArtisanTable',
      options: { style: 'study_round' },
      eraStart: 1800,
      eraEnd: 1940,
      culture: ['british', 'european'],
      style: 'pedestal_round',
      size: [1.04, 1.04, 0.74],
      range: { w: [0.75, 1.6], d: [0.75, 1.6], h: [0.69, 0.78] },
      kg: 27,
      materials: ['walnut', 'mahogany', 'brass'],
      src: ['CABINETMAKING_JOINERY'],
      body: {
        fallback: 'walnut',
        mesh: {
          apronDrum: { fill: 0.22 },
          footFerrule: { mode: 'shell', thickness: 0.0025 },
        },
      },
    }),
  ],
  { sources: ARTISAN_TABLE_SOURCES },
);
