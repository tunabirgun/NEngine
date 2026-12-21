/**
 * NEngine Architectural Room Shells & Sculptural Botanical Catalog (1:1 Metres)
 *
 * Each room shell stands on a chamfered dark-trimmed floating plinth, shows two interior
 * section-cut walls (camera looks in from +X / +Z), tags its floor and ledges for spatial
 * auditing, and reports bounding extents for safe-zone framing.
 *
 * `createSculpturalTree` builds tapering buttressed timber trunks with forked primary &
 * secondary branches and asymmetric multi-lobed architectural foliage clusters animated by
 * Zioma/Sousa 3-tier irrational-ratio length-preserving wind gusts (`evalWindGust`).
 */

import { tagSurface, tagWall, tagFurniture, tagEnclosure } from '../validation/spatial_tags.js';
import { hash01 } from '../core/math.js';
import { evalWindGust } from '../kinematics/index.js';
import { uid, seat, expose, solidSpan } from './common.js';
import { createHingedDoor } from './furniture.js';

const pi = Math.PI;
const tau = Math.PI * 2;
const sin = Math.sin;
const cos = Math.cos;
export const BASE_DROP = 0.38;

// Floating base, floor slab, and floor/wall tags shared by every shell.
function foundation(
  K,
  g,
  name,
  { width, depth, height = null, floorMat, wallT = 0, backWall = true, leftWall = true, backOpenings = [], leftOpenings = [] },
) {
  const { m } = K;
  const x0 = -width / 2 - (leftWall ? wallT : 0);
  const x1 = width / 2;
  const z0 = -depth / 2 - (backWall ? wallT : 0);
  const z1 = depth / 2;
  const w = x1 - x0;
  const d = z1 - z0;
  const cx = (x0 + x1) / 2;
  const cz = (z0 + z1) / 2;

  K.boxOn(g, m.plinthSlab, cx, -BASE_DROP, cz, w - 0.036, 0.018, d - 0.036).name = `${name}.baseLip`;
  K.boxOn(g, m.plinthSlab, cx, -BASE_DROP + 0.018, cz, w, 0.202, d).name = `${name}.baseBody`;
  K.boxOn(g, m.plinthTrim, cx, -BASE_DROP + 0.024, cz, w + 0.004, 0.006, d + 0.004).name = `${name}.baseTrim`;
  K.boxOn(g, floorMat, cx, -0.16, cz, w, 0.16, d).name = `${name}.floor`;

  const floor = tagSurface(g, {
    id: `${name}.floor`,
    type: 'floor',
    topY: 0,
    rect: { minX: -width / 2, maxX: width / 2, minZ: -depth / 2, maxZ: depth / 2 },
    edges: {
      minZ: backWall ? 'wall_backed' : 'free',
      minX: leftWall ? 'wall_backed' : 'free',
      maxZ: 'free',
      maxX: 'free',
    },
  });
  const walls = {};
  const yMax = Number.isFinite(height) ? height : Infinity;
  if (backWall) {
    walls.back = tagWall(g, {
      id: `${name}.backWall`,
      point: [0, 0, -depth / 2],
      normal: [0, 0, 1],
      mode: wallT > 0 ? 'slab' : 'halfspace',
      thickness: wallT,
      uMin: -width / 2 - (leftWall ? wallT : 0),
      uMax: width / 2,
      yMin: 0,
      yMax,
      openings: backOpenings,
    }).id;
  }
  if (leftWall) {
    walls.left = tagWall(g, {
      id: `${name}.leftWall`,
      point: [-width / 2, 0, 0],
      normal: [1, 0, 0],
      mode: wallT > 0 ? 'slab' : 'halfspace',
      thickness: wallT,
      uMin: -depth / 2,
      uMax: depth / 2,
      yMin: 0,
      yMax,
      openings: leftOpenings,
    }).id;
  }
  return { x0, x1, z0, z1, floorId: floor.id, walls };
}

function backWall(K, g, name, material, { width, depth, height, wallT, openings = [] }) {
  const o = K.wallPanel(g, material, {
    width: width + wallT,
    height,
    thickness: wallT,
    openings: openings.map((op) => ({ ...op, x: op.x + wallT / 2 })),
    x: -wallT / 2,
    y: 0,
    z: -depth / 2 - wallT,
  });
  o.name = `${name}.backWall`;
  K.boxOn(g, K.m.suit, -wallT / 2, height, -depth / 2 - wallT / 2, width + wallT + 0.004, 0.02, wallT + 0.004).name = `${name}.backCap`;
  K.boxOn(g, K.m.suit, width / 2 + 0.008, 0, -depth / 2 - wallT / 2, 0.016, height, wallT + 0.004).name = `${name}.backCut`;
  return o;
}

function leftWall(K, g, name, material, { width, depth, height, wallT, openings = [] }) {
  const o = K.wallPanel(g, material, {
    width: depth,
    height,
    thickness: wallT,
    openings: openings.map((op) => ({ ...op, x: -op.z })),
    x: -width / 2 - wallT,
    y: 0,
    z: 0,
    yaw: pi / 2,
  });
  o.name = `${name}.leftWall`;
  K.boxOn(g, K.m.suit, -width / 2 - wallT / 2, height, 0, wallT + 0.004, 0.02, depth + 0.004).name = `${name}.leftCap`;
  K.boxOn(g, K.m.suit, -width / 2 - wallT / 2, 0, depth / 2 + 0.008, wallT + 0.004, height, 0.016).name = `${name}.leftCut`;
  return o;
}

function leftWindow(K, g, name, { width, wallT, z, sill, w, h, arch = false, cols = 2, rows = 3 }) {
  const { m } = K;
  const x = -width / 2 - wallT / 2;
  const top = sill + h;
  const rise = arch ? w / 2 : 0;

  K.boxOn(g, m.nightGlass, x, sill, z, 0.008, h - rise, w).name = `${name}.glass`;
  K.boxOn(g, m.walnut, x + wallT / 2 - 0.01, sill - 0.036, z, 0.06 + wallT, 0.04, w + 0.12).name = `${name}.sill`;
  for (const s of [-1, 1]) {
    K.boxOn(g, m.walnut, x, sill, z + s * (w / 2 - 0.02), 0.05, h - rise, 0.04).name = `${name}.jamb`;
  }
  if (!arch) K.boxOn(g, m.walnut, x, top - 0.04, z, 0.05, 0.04, w).name = `${name}.head`;
  for (let i = 1; i < cols; i++) {
    K.boxOn(g, m.walnut, x, sill, z - w / 2 + (w * i) / cols, 0.03, h - rise, 0.022).name = `${name}.mullion`;
  }
  for (let j = 1; j < rows; j++) {
    K.boxOn(g, m.walnut, x, sill + ((h - rise) * j) / rows - 0.011, z, 0.03, 0.022, w - 0.08).name = `${name}.transom`;
  }
  if (arch) {
    const pts = [];
    for (let i = 0; i <= 10; i++) {
      pts.push([x, top - rise + sin((i / 10) * pi) * (rise - 0.02), z - cos((i / 10) * pi) * (w / 2 - 0.02)]);
    }
    K.pipe(g, m.walnut, pts, 0.02, 8, false, 24).name = `${name}.archHead`;
  }
}

function skirting(K, g, name, { width, depth, height, back = true, left = true, crown = true }) {
  const { m } = K;
  if (back) {
    K.boxOn(g, m.walnut, 0, 0, -depth / 2 + 0.009, width, 0.12, 0.018).name = `${name}.baseboardBack`;
    if (crown) K.boxOn(g, m.walnut, 0, height - 0.08, -depth / 2 + 0.035, width, 0.08, 0.07).name = `${name}.crownBack`;
  }
  if (left) {
    K.boxOn(g, m.walnut, -width / 2 + 0.009, 0, 0.009, 0.018, 0.12, depth - 0.018).name = `${name}.baseboardLeft`;
    if (crown) K.boxOn(g, m.walnut, -width / 2 + 0.035, height - 0.08, 0.035, 0.07, 0.08, depth - 0.07).name = `${name}.crownLeft`;
  }
}

function finish(g, base, info, api = {}, anchors = {}) {
  const { height } = info;
  return expose(g, api, anchors, {
    ...info,
    floorId: base.floorId,
    walls: base.walls,
    bounds: [base.x0, -BASE_DROP, base.z0, base.x1, height + 0.03, base.z1],
  });
}

/**
 * Wainscoted study room shell: arched back-wall alcove, tall mullioned window, hardwood floor.
 */
export function createStudyShell(K, parent, opts = {}) {
  const { width = 5.4, depth = 4.4, height = 2.9 } = opts;
  const name = uid('StudyShell', opts.name);
  const { m } = K;
  const wallT = 0.16;
  const g = seat(K.anchor(parent, name), opts);
  const niche = { x: opts.nicheX ?? 1.25, y: 1.06, w: 0.92, h: 1.3, arch: true };
  const win = { z: opts.windowZ ?? 0.2, sill: 0.98, w: 1.16, h: 1.66 };
  const base = foundation(K, g, name, {
    width,
    depth,
    height,
    floorMat: m.floorboard,
    wallT,
    backOpenings: [{ id: `${name}.niche`, kind: 'niche', u: niche.x, v: niche.y, w: niche.w, h: niche.h, arch: true, recessDepth: wallT }],
    leftOpenings: [{ id: `${name}.window`, kind: 'window', u: -win.z, v: win.sill, w: win.w, h: win.h, recessDepth: 0 }],
  });
  tagEnclosure(g, {
    id: `${name}.enclosure`,
    scope: 'room',
    rect: { minX: -width / 2, maxX: width / 2, minZ: -depth / 2, maxZ: depth / 2 },
    edges: { minZ: 'solid', maxX: 'open', maxZ: 'open', minX: 'solid' },
    minY: 0,
    maxY: height,
    pockets: [{
      id: `${name}.niche`,
      rect: { minX: niche.x - niche.w / 2, maxX: niche.x + niche.w / 2, minZ: -depth / 2 - wallT, maxZ: -depth / 2 },
      minY: niche.y,
      maxY: niche.y + niche.h,
      arch: { axis: 'x', center: niche.x, radius: niche.w / 2, springY: niche.y + niche.h - niche.w / 2 },
    }],
  });

  backWall(K, g, name, m.plaster, {
    width,
    depth,
    height,
    wallT,
    openings: [{ ...niche, y: niche.y - 0.004, h: niche.h + 0.004 }],
  });
  leftWall(K, g, name, m.plaster, { width, depth, height, wallT, openings: [{ z: win.z, y: win.sill, w: win.w, h: win.h }] });
  leftWindow(K, g, `${name}.window`, { width, wallT, ...win });

  K.boxOn(g, m.recess, niche.x, niche.y - 0.02, -depth / 2 - wallT - 0.02, niche.w + 0.12, niche.h + 0.08, 0.04).name = `${name}.nicheBack`;
  K.boxOn(g, m.walnut, niche.x, niche.y - 0.03, -depth / 2 - wallT / 2 + 0.01, niche.w + 0.08, 0.03, wallT + 0.06).name = `${name}.nicheSill`;
  tagSurface(g, {
    id: `${name}.niche`,
    type: 'ledge',
    topY: niche.y,
    rect: { minX: niche.x - niche.w / 2, maxX: niche.x + niche.w / 2, minZ: -depth / 2 - wallT, maxZ: -depth / 2 + 0.04 },
    edges: { maxZ: 'free', minZ: 'wall_backed', minX: 'bounded', maxX: 'bounded' },
  });

  K.boxOn(g, m.wainscot, 0, 0.12, -depth / 2 + 0.007, width, 0.83, 0.014).name = `${name}.wainscotBack`;
  K.boxOn(g, m.walnut, 0, 0.95, -depth / 2 + 0.014, width, 0.03, 0.028).name = `${name}.dadoBack`;
  K.boxOn(g, m.wainscot, -width / 2 + 0.007, 0.12, 0.007, 0.014, 0.83, depth - 0.014).name = `${name}.wainscotLeft`;
  K.boxOn(g, m.walnut, -width / 2 + 0.014, 0.95, 0.014, 0.028, 0.03, depth - 0.028).name = `${name}.dadoLeft`;
  skirting(K, g, name, { width, depth, height });

  return finish(
    g,
    base,
    { width, depth, height, wallT, niche, window: win, nicheId: `${name}.niche` },
    {},
    {
      nicheLight: K.anchor(g, `${name}.nicheLight`, niche.x, niche.y + niche.h - 0.25, -depth / 2 - 0.03),
      windowLight: K.anchor(g, `${name}.windowLight`, -width / 2 - 0.5, win.sill + win.h * 0.6, win.z),
    },
  );
}

/**
 * Tiered lecture hall: quarter-circle timber tiers, recessed brass-framed blackboard,
 * arched clerestory windows, and raised demonstration dais.
 */
export function createLectureHallShell(K, parent, opts = {}) {
  const { width = 8.0, depth = 6.4, height = 3.5 } = opts;
  const name = uid('LectureHallShell', opts.name);
  const { m } = K;
  const wallT = 0.2;
  const g = seat(K.anchor(parent, name), opts);
  const board = { x: 1.3, y: 1.0, w: 3.2, h: 1.44 };
  const clerestory = [-1.7, 0.1, 1.9].map((z) => ({ z, y: 2.1, w: 0.78, h: 1.0, arch: true }));
  const base = foundation(K, g, name, {
    width,
    depth,
    height,
    floorMat: m.floorboard,
    wallT,
    backOpenings: [{ id: `${name}.board`, kind: 'niche', u: board.x, v: board.y, w: board.w, h: board.h, recessDepth: wallT }],
    leftOpenings: clerestory.map((c, i) => ({ id: `${name}.clerestory.${i}`, kind: 'window', u: -c.z, v: c.y, w: c.w, h: c.h, arch: true, recessDepth: 0 })),
  });
  tagEnclosure(g, {
    id: `${name}.enclosure`,
    scope: 'room',
    rect: { minX: -width / 2, maxX: width / 2, minZ: -depth / 2, maxZ: depth / 2 },
    edges: { minZ: 'solid', maxX: 'open', maxZ: 'open', minX: 'solid' },
    minY: 0,
    maxY: height,
  });

  backWall(K, g, name, m.plaster, { width, depth, height, wallT, openings: [board] });
  leftWall(K, g, name, m.plaster, { width, depth, height, wallT, openings: clerestory });
  clerestory.forEach((c, i) => {
    leftWindow(K, g, `${name}.clerestory.${i}`, { width, wallT, z: c.z, sill: c.y, w: c.w, h: c.h, arch: true, cols: 2, rows: 2 });
  });

  const bz = -depth / 2 - wallT;
  K.boxOn(g, m.slateBoard, board.x, board.y - 0.02, bz - 0.02, board.w + 0.1, board.h + 0.06, 0.04).name = `${name}.blackboard`;
  for (const sy of [0, 1]) {
    K.rod(g, m.brass, [board.x - board.w / 2, board.y + sy * board.h, bz + 0.03], [board.x + board.w / 2, board.y + sy * board.h, bz + 0.03], 0.012, 8).name = `${name}.boardFrame`;
  }
  for (const sx of [-1, 1]) {
    K.rod(g, m.brass, [board.x + sx * board.w / 2, board.y, bz + 0.03], [board.x + sx * board.w / 2, board.y + board.h, bz + 0.03], 0.012, 8).name = `${name}.boardFrame`;
  }
  K.boxOn(g, m.walnut, board.x, board.y - 0.035, -depth / 2 + 0.03, board.w, 0.03, 0.1).name = `${name}.chalkRail`;

  const dais = { x0: board.x - 2.3, x1: Math.min(width / 2, board.x + 2.3), z0: -depth / 2, z1: -depth / 2 + 1.7, y: 0.16 };
  K.boxOn(g, m.oak, (dais.x0 + dais.x1) / 2, 0, (dais.z0 + dais.z1) / 2, dais.x1 - dais.x0, dais.y, dais.z1 - dais.z0).name = `${name}.dais`;
  K.boxOn(g, m.brass, (dais.x0 + dais.x1) / 2, dais.y - 0.012, dais.z1 + 0.003, dais.x1 - dais.x0, 0.012, 0.006).name = `${name}.daisNosing`;
  tagSurface(g, {
    id: `${name}.dais`,
    type: 'floor',
    topY: dais.y,
    rect: { minX: dais.x0, maxX: dais.x1, minZ: dais.z0, maxZ: dais.z1 },
    edges: { minZ: 'wall_backed', maxZ: 'free', minX: 'free', maxX: 'free' },
  });

  const centre = [board.x - 0.4, -depth / 2 + 1.2];
  const tiers = [];
  for (let i = 0; i < 3; i++) {
    const rIn = 2.5 + i * 0.82;
    const rOut = rIn + 0.82;
    const y = 0.18 * (i + 1);
    K.curvedArcSolid(g, m.oak, { cx: centre[0], cz: centre[1], rIn, rOut, yBot: 0, yTop: y, t0: 0.16, t1: pi / 2 - 0.1, segs: 40 }).name = `${name}.tier.${i}`;
    const nose = [];
    for (let k = 0; k <= 16; k++) {
      const t = 0.16 + (pi / 2 - 0.26) * (k / 16);
      nose.push([centre[0] - (rIn + 0.012) * cos(t), y - 0.006, centre[1] + (rIn + 0.012) * sin(t)]);
    }
    K.pipe(g, m.brass, nose, 0.008, 6, false, 40).name = `${name}.tierNosing`;
    tiers.push({ rIn, rOut, y });
  }
  skirting(K, g, name, { width, depth, height, back: false });

  const seatAt = (tier, t) => {
    const row = tiers[Math.max(0, Math.min(tiers.length - 1, Math.round(tier)))];
    const r = (row.rIn + row.rOut) / 2;
    return [centre[0] - r * cos(t), row.y, centre[1] + r * sin(t)];
  };

  tagFurniture(g, {
    id: `${name}.tiers`,
    kind: 'tiers',
    corridorExempt: true,
    grounded: false,
    solids: [solidSpan('tierBlock', centre[0] - 4.96, centre[0] - 2.5, 0, 0.18, centre[1] + 0.4, centre[1] + 2.0)],
  });
  return finish(
    g,
    base,
    { width, depth, height, wallT, board, dais, tiers, tierCentre: centre, daisId: `${name}.dais` },
    { seatAt },
    {
      boardLight: K.anchor(g, `${name}.boardLight`, board.x, board.y + board.h + 0.5, -depth / 2 + 0.9),
      lecternSpot: K.anchor(g, `${name}.lecternSpot`, board.x - 1.5, dais.y, -depth / 2 + 1.1),
    },
  );
}

/**
 * Clinical glass corridor: terrazzo floor, steel mullions, Fresnel-ribbed glass, and hinged glazed door.
 */
export function createGlassCorridorShell(K, parent, opts = {}) {
  const { width = 8.4, depth = 3.4, height = 2.9, doorZ = 0.5 } = opts;
  const name = uid('GlassCorridorShell', opts.name);
  const { m } = K;
  const wallT = 0.14;
  const g = seat(K.anchor(parent, name), opts);
  const doorW = 0.86;
  const doorH = 2.04;
  const base = foundation(K, g, name, {
    width,
    depth,
    height,
    floorMat: m.terrazzo,
    wallT,
    leftOpenings: [{ id: `${name}.door`, kind: 'doorway', u: -doorZ, v: 0, w: doorW + 0.14, h: doorH + 0.09 }],
  });
  tagEnclosure(g, {
    id: `${name}.enclosure`,
    scope: 'room',
    rect: { minX: -width / 2, maxX: width / 2, minZ: -depth / 2, maxZ: depth / 2 },
    edges: { minZ: 'solid', maxX: 'open', maxZ: 'open', minX: 'solid' },
    minY: 0,
    maxY: height,
    pockets: [{
      id: `${name}.door`,
      rect: { minX: -width / 2 - wallT, maxX: -width / 2, minZ: doorZ - (doorW + 0.14) / 2, maxZ: doorZ + (doorW + 0.14) / 2 },
      minY: 0,
      maxY: doorH + 0.09,
    }],
  });

  leftWall(K, g, name, m.plaster, { width, depth, height, wallT, openings: [{ z: doorZ, y: 0, w: doorW + 0.14, h: doorH + 0.09 }] });

  const zc = -depth / 2 - wallT / 2;
  const bays = 6;
  const bay = width / bays;
  K.boxOn(g, m.steel, 0, 0, zc, width, 0.1, wallT).name = `${name}.sillRail`;
  K.boxOn(g, m.steel, 0, height - 0.12, zc, width, 0.12, wallT).name = `${name}.headRail`;
  K.boxOn(g, m.suit, -wallT / 2, height, zc, width + wallT + 0.004, 0.02, wallT + 0.004).name = `${name}.backCap`;
  for (let i = 0; i <= bays; i++) {
    K.boxOn(g, m.steel, -width / 2 + i * bay, 0.1, zc, 0.06, height - 0.22, 0.1).name = `${name}.mullion`;
  }
  for (let i = 0; i < bays; i++) {
    const x = -width / 2 + (i + 0.5) * bay;
    const fresnel = i === 2 || i === 3;
    K.boxOn(g, fresnel ? m.fresnelGlass : m.nightGlass, x, 0.1, zc, bay - 0.06, height - 0.22, 0.01).name = `${name}.pane`;
    if (fresnel) {
      for (let k = 0; k < 9; k++) {
        K.boxOn(g, m.fresnelGlass, x, 0.42 + k * 0.24, zc + 0.012, bay - 0.1, 0.03, 0.014).name = `${name}.fresnelRib`;
      }
    }
  }

  const door = createHingedDoor(K, g, {
    name: `${name}.door`,
    x: -width / 2 - wallT / 2,
    z: doorZ,
    yaw: pi / 2,
    leafWidth: doorW,
    leafHeight: doorH,
    glazed: true,
  });
  K.boxOn(g, m.steel, -width / 2 + 0.03, 0, 0.03, 0.02, 0.1, depth - 0.06).name = `${name}.kickLeft`;

  return finish(
    g,
    base,
    { width, depth, height, wallT, doorId: door.name },
    { setDoor: door.userData.api.setOpen },
    {
      door,
      cageLight: K.anchor(g, `${name}.cageLight`, 0, height - 0.2, -depth / 2 + 0.5),
      doorSpot: K.anchor(g, `${name}.doorSpot`, -width / 2 + 0.75, 0, doorZ),
    },
  );
}

/**
 * Vaulted brick archive: recessed display niches, portcullis archway, quarter-vault ribs, and stone tiles.
 */
export function createVaultedArchiveShell(K, parent, opts = {}) {
  const { width = 6.6, depth = 4.6, height = 3.1 } = opts;
  const name = uid('VaultedArchiveShell', opts.name);
  const { m } = K;
  const wallT = 0.3;
  const g = seat(K.anchor(parent, name), opts);
  const niches = [-1.9, 0, 1.9].map((x) => ({ x, y: 1.0, w: 0.72, h: 1.05, arch: true }));
  const gate = { z: 0.4, y: 0, w: 1.5, h: 2.45, arch: true };
  const base = foundation(K, g, name, {
    width,
    depth,
    height: Math.max(height, 3.12),
    floorMat: m.tile,
    wallT,
    backOpenings: niches.map((n, i) => ({ id: `${name}.niche.${i}`, kind: 'niche', u: n.x, v: n.y, w: n.w, h: n.h, arch: true, recessDepth: wallT })),
    leftOpenings: [{ id: `${name}.gate`, kind: 'doorway', u: -gate.z, v: gate.y, w: gate.w, h: gate.h, arch: true }],
  });
  tagEnclosure(g, {
    id: `${name}.enclosure`,
    scope: 'room',
    rect: { minX: -width / 2, maxX: width / 2, minZ: -depth / 2, maxZ: depth / 2 },
    edges: { minZ: 'solid', maxX: 'open', maxZ: 'open', minX: 'solid' },
    minY: 0,
    maxY: Math.max(height, 3.12),
    pockets: [
      ...niches.map((n, i) => ({
        id: `${name}.niche.${i}`,
        rect: { minX: n.x - n.w / 2, maxX: n.x + n.w / 2, minZ: -depth / 2 - wallT, maxZ: -depth / 2 },
        minY: n.y,
        maxY: n.y + n.h,
        arch: { axis: 'x', center: n.x, radius: n.w / 2, springY: n.y + n.h - n.w / 2 },
      })),
      {
        id: `${name}.gate`,
        rect: { minX: -width / 2 - wallT, maxX: -width / 2, minZ: gate.z - gate.w / 2, maxZ: gate.z + gate.w / 2 },
        minY: 0,
        maxY: gate.h,
      },
    ],
  });

  backWall(K, g, name, m.brick, {
    width,
    depth,
    height,
    wallT,
    openings: niches.map((n) => ({ ...n, y: n.y - 0.004, h: n.h + 0.004 })),
  });
  leftWall(K, g, name, m.brick, { width, depth, height, wallT, openings: [gate] });

  const nicheIds = niches.map((n, i) => {
    K.boxOn(g, m.recess, n.x, n.y - 0.02, -depth / 2 - wallT - 0.02, n.w + 0.12, n.h + 0.08, 0.04).name = `${name}.nicheBack`;
    K.boxOn(g, m.ashlar, n.x, n.y - 0.05, -depth / 2 - wallT / 2 + 0.015, n.w + 0.1, 0.05, wallT + 0.07).name = `${name}.nicheSill`;
    return tagSurface(g, {
      id: `${name}.niche.${i}`,
      type: 'ledge',
      topY: n.y,
      rect: { minX: n.x - n.w / 2, maxX: n.x + n.w / 2, minZ: -depth / 2 - wallT, maxZ: -depth / 2 + 0.05 },
      edges: { maxZ: 'free', minZ: 'wall_backed', minX: 'bounded', maxX: 'bounded' },
    }).id;
  });

  const grille = K.dynamic(g, `${name}.portcullis`, -width / 2 - wallT / 2, 0, gate.z);
  for (let i = 0; i < 6; i++) {
    K.rod(grille, m.castIron, [0, 0.02, -gate.w / 2 + 0.125 + i * 0.25], [0, gate.h - 0.1, -gate.w / 2 + 0.125 + i * 0.25], 0.016, 6).name = `${name}.bar`;
  }
  for (let j = 0; j < 4; j++) {
    K.boxOn(grille, m.castIron, 0, 0.3 + j * 0.56, 0, 0.02, 0.04, gate.w - 0.08).name = `${name}.strap`;
  }
  function setPortcullis(u) {
    grille.position.y = 1.9 * Math.max(0, Math.min(1, u));
  }

  for (const x of [-2.2, 0, 2.2]) {
    const pts = [];
    for (let k = 0; k <= 10; k++) {
      const a = (k / 10) * (pi / 2);
      pts.push([x, 2.0 + 1.0 * sin(a), -depth / 2 + 0.06 + 1.3 * (1 - cos(a))]);
    }
    K.pipe(g, m.ashlar, pts, 0.06, 8, false, 30).name = `${name}.rib`;
    K.boxOn(g, m.ashlar, x, 1.86, -depth / 2 + 0.05, 0.2, 0.14, 0.1).name = `${name}.corbel`;
  }
  K.box(g, m.ashlar, 0, 3.0, -depth / 2 + 1.36, width - 0.3, 0.1, 0.12).name = `${name}.ridge`;

  return finish(
    g,
    base,
    { width, depth, height: Math.max(height, 3.12), wallT, niches, gate, nicheIds },
    { setPortcullis },
    {
      portcullis: grille,
      gasLight: K.anchor(g, `${name}.gasLight`, -0.9, 2.2, -depth / 2 + 0.3),
    },
  );
}

/**
 * Stepped sandstone dais under fluted columns, lintel, and recessed rear balcony threshold.
 */
export function createSandstoneDaisShell(K, parent, opts = {}) {
  const { width = 7.4, depth = 5.4, height = 3.5 } = opts;
  const name = uid('SandstoneDaisShell', opts.name);
  const { m } = K;
  const g = seat(K.anchor(parent, name), opts);
  const base = foundation(K, g, name, { width, depth, floorMat: m.sandstone, backWall: false, leftWall: false });
  tagEnclosure(g, {
    id: `${name}.enclosure`,
    scope: 'room',
    rect: { minX: -width / 2, maxX: width / 2, minZ: -depth / 2, maxZ: depth / 2 },
    edges: { minZ: 'open', maxX: 'open', maxZ: 'open', minX: 'open' },
    minY: 0,
    maxY: null,
  });
  const steps = [];
  const rise = 0.18;

  for (let i = 0; i < 3; i++) {
    const inset = 0.5 + i * 0.42;
    const x0 = -width / 2 + inset;
    const x1 = width / 2 - inset;
    const z0 = -depth / 2 + 0.2;
    const z1 = depth / 2 - inset;
    K.boxOn(g, m.sandstone, (x0 + x1) / 2, i * rise, (z0 + z1) / 2, x1 - x0, rise, z1 - z0).name = `${name}.step.${i}`;
    tagSurface(g, {
      id: `${name}.step.${i}`,
      type: 'floor',
      topY: (i + 1) * rise,
      rect: { minX: x0, maxX: x1, minZ: z0, maxZ: z1 },
    });
    steps.push({ x0, x1, z0, z1, y: (i + 1) * rise });
  }

  const top = steps[2];
  const colY = top.y;
  const colH = height - colY - 0.36;
  const columns = [];
  for (const x of [-2.0, -0.7, 0.7, 2.0]) {
    const z = top.z0 + 0.45;
    K.boxOn(g, m.sandstone, x, colY, z, 0.5, 0.1, 0.5).name = `${name}.plinthBlock`;
    K.cylOn(g, m.sandstone, x, colY + 0.1, z, 0.2, colH - 0.24, 16, 0.17).name = `${name}.shaft`;
    for (let k = 0; k < 16; k++) {
      const a = (k + 0.5) * ((2 * pi) / 16);
      K.rod(
        g,
        m.sandstone,
        [x + cos(a) * 0.196, colY + 0.14, z + sin(a) * 0.196],
        [x + cos(a) * 0.168, colY + colH - 0.18, z + sin(a) * 0.168],
        0.014,
        5,
      ).name = `${name}.flute`;
    }
    K.lathe(
      g,
      m.sandstone,
      [
        [0, colY + colH - 0.14],
        [0.17, colY + colH - 0.14],
        [0.2, colY + colH - 0.1],
        [0.27, colY + colH - 0.04],
        [0.27, colY + colH],
        [0, colY + colH],
      ],
      x,
      0,
      z,
      16,
    ).name = `${name}.capital`;
    columns.push([x, z]);
  }
  K.boxOn(g, m.sandstone, 0, colY + colH, top.z0 + 0.45, 5.0, 0.3, 0.6).name = `${name}.lintel`;
  K.boxOn(g, m.plinthTrim, 0, colY + colH + 0.3, top.z0 + 0.45, 5.08, 0.06, 0.68).name = `${name}.cornice`;

  const bz = -depth / 2 + 0.1;
  K.boxOn(g, m.sandstone, 0, 0, bz - 0.4, 2.4, top.y, 0.8).name = `${name}.balcony`;
  for (const sx of [-1, 1]) {
    K.boxOn(g, m.sandstone, sx * 1.12, top.y, bz - 0.4, 0.16, 0.9, 0.8).name = `${name}.balconyCheek`;
  }
  K.boxOn(g, m.sandstone, 0, top.y, bz - 0.74, 2.08, 0.9, 0.12).name = `${name}.balustrade`;
  K.boxOn(g, m.plinthTrim, 0, top.y + 0.9, bz - 0.4, 2.44, 0.04, 0.84).name = `${name}.balconyCoping`;

  tagFurniture(g, {
    id: `${name}.colonnade`,
    kind: 'colonnade',
    corridorExempt: false,
    grounded: false,
    solids: columns.map(([x, z], i) => solidSpan(`column.${i}`, x - 0.25, x + 0.25, colY, colY + colH, z - 0.25, z + 0.25)),
  });
  const b = { x0: base.x0, z0: bz - 0.82, x1: base.x1, z1: base.z1 };
  return expose(
    g,
    {},
    {
      sunLight: K.anchor(g, `${name}.sunLight`, 2.6, 3.2, 2.4),
      thresholdSpot: K.anchor(g, `${name}.threshold`, 0, top.y, top.z0 + 1.2),
    },
    {
      width,
      depth,
      height,
      floorId: base.floorId,
      walls: {},
      steps,
      topId: `${name}.step.2`,
      topY: top.y,
      columns,
      bounds: [b.x0, -BASE_DROP, b.z0, b.x1, colY + colH + 0.38, b.z1],
    },
  );
}

/**
 * Architectural sculptural tree: chamfered ashlar planter curb, buttressed tapering bark
 * trunk, forked primary and secondary timber branches, and asymmetric multi-lobed canopy
 * foliage clusters animated by Zioma/Sousa 3-tier length-preserving wind gusts (`evalWindGust`).
 */
export function createSculpturalTree(K, parent, opts = {}) {
  const { height = 3.0, spread = 0.95, seed = 1, planter = true } = opts;
  const name = uid('SculpturalTree', opts.name);
  const { m } = K;
  const g = seat(K.anchor(parent, name), opts);

  // Subtle tonal foliage pair so lower shade shelves separate visually from upper crown lobes.
  const foliageDeep = m.foliage.clone();
  foliageDeep.color.set('#BFC6BA');
  foliageDeep.name = 'foliageDeep';
  const foliageLit = m.foliage.clone();
  foliageLit.color.set('#E6ECE0');
  foliageLit.name = 'foliageLit';

  const baseY = planter ? 0.14 : 0;
  if (planter) {
    K.lathe(
      g,
      m.ashlar,
      [
        [0, 0],
        [0.36, 0],
        [0.37, 0.04],
        [0.35, 0.11],
        [0.31, 0.15],
        [0.27, 0.15],
        [0.26, 0.12],
        [0, 0.12],
      ],
      0,
      0,
      0,
      24,
    ).name = `${name}.planter`;
    K.cylOn(g, m.recess, 0, 0.115, 0, 0.255, 0.025, 20).name = `${name}.soil`;
  }

  // Sculpted tapering trunk with buttressed root flare up to the primary crown fork.
  const forkY = baseY + height * 0.46;
  const trunkTopY = baseY + height * 0.62;
  const leanX = (hash01(seed, 11) - 0.5) * 0.07 * spread;
  const leanZ = (hash01(seed, 17) - 0.5) * 0.07 * spread;
  K.lathe(
    g,
    m.bark,
    [
      [0, baseY],
      [0.148, baseY],
      [0.126, baseY + height * 0.06],
      [0.102, baseY + height * 0.18],
      [0.088, baseY + height * 0.34],
      [0.082, forkY],
      [0.064, trunkTopY - 0.04],
      [0.042, trunkTopY],
      [0, trunkTopY + 0.015],
    ],
    0,
    0,
    0,
    14,
  ).name = `${name}.trunk`;

  // Primary forked timber boughs fanning outward at golden-angle azimuths.
  const crown = K.dynamic(g, `${name}.crown`, 0, 0, 0);
  const clusters = [];
  const azBase = hash01(seed, 29) * tau;
  const primarySpecs = [
    { az: azBase, y0: 0.44, reach: 0.54, y1: 0.67, r: 0.042, lobeRx: 0.44, lobeRy: 0.21, lobeRz: 0.39, deep: true },
    { az: azBase + 2.15, y0: 0.47, reach: 0.48, y1: 0.72, r: 0.038, lobeRx: 0.41, lobeRy: 0.20, lobeRz: 0.36, deep: true },
    { az: azBase + 4.18, y0: 0.50, reach: 0.46, y1: 0.76, r: 0.036, lobeRx: 0.38, lobeRy: 0.20, lobeRz: 0.35, deep: false },
    { az: azBase + 5.45, y0: 0.54, reach: 0.34, y1: 0.84, r: 0.032, lobeRx: 0.36, lobeRy: 0.21, lobeRz: 0.33, deep: false },
  ];

  primarySpecs.forEach((b, i) => {
    const ca = cos(b.az);
    const sa = sin(b.az);
    const yStart = baseY + height * b.y0;
    const tipX = leanX + ca * spread * b.reach;
    const tipY = baseY + height * b.y1;
    const tipZ = leanZ + sa * spread * b.reach;
    const midX = tipX * 0.52;
    const midY = yStart + (tipY - yStart) * 0.42;
    const midZ = tipZ * 0.52;

    // Closed curved timber branch from trunk fork out into the canopy.
    K.pipe(
      g,
      m.bark,
      [
        [ca * 0.035, yStart, sa * 0.035],
        [midX, midY, midZ],
        [tipX * 0.92, tipY - 0.04, tipZ * 0.92],
      ],
      b.r,
      8,
      false,
      14,
    ).name = `${name}.branch.${i}`;

    // Secondary forked sub-branch splitting laterally for architectural silhouette richness.
    const subAz = b.az + (i % 2 === 0 ? 0.62 : -0.62);
    const subReach = b.reach * 0.72;
    const subX = leanX + cos(subAz) * spread * subReach;
    const subY = baseY + height * (b.y1 + 0.07);
    const subZ = leanZ + sin(subAz) * spread * subReach;
    K.pipe(
      g,
      m.bark,
      [
        [midX, midY, midZ],
        [(midX + subX) * 0.54, (midY + subY) * 0.52, (midZ + subZ) * 0.54],
        [subX * 0.94, subY - 0.03, subZ * 0.94],
      ],
      b.r * 0.62,
      7,
      false,
      10,
    ).name = `${name}.subBranch.${i}`;

    // Primary sculpted oblate foliage pad + satellite lobe (asymmetric layered architectural crown).
    const pad = K.dynamic(crown, `${name}.foliagePad.${i}`, tipX, tipY, tipZ);
    const mainMat = b.deep ? foliageDeep : foliageLit;
    const padMain = K.egg(pad, mainMat, 0, 0, 0, spread * b.lobeRx, spread * b.lobeRy, spread * b.lobeRz, 16);
    padMain.rotation.set((hash01(seed, 41 + i) - 0.5) * 0.18, b.az, (hash01(seed, 53 + i) - 0.5) * 0.16);
    padMain.name = `${name}.leafPad.${i}`;

    const wing = K.egg(
      pad,
      b.deep ? m.foliage : foliageLit,
      ca * spread * 0.22,
      spread * 0.075,
      sa * spread * 0.22,
      spread * b.lobeRx * 0.64,
      spread * b.lobeRy * 0.72,
      spread * b.lobeRz * 0.62,
      14,
    );
    wing.name = `${name}.leafWing.${i}`;

    clusters.push({
      node: pad,
      home: [tipX, tipY, tipZ],
      tier: i,
      seed: seed * 11 + i * 3.7,
    });

    // Secondary sub-branch foliage tuft.
    const tuft = K.dynamic(crown, `${name}.foliageTuft.${i}`, subX, subY, subZ);
    const tuftEgg = K.egg(
      tuft,
      i % 2 ? foliageLit : m.foliage,
      0,
      0,
      0,
      spread * b.lobeRx * 0.72,
      spread * b.lobeRy * 0.76,
      spread * b.lobeRz * 0.70,
      14,
    );
    tuftEgg.rotation.set(0.08 * (i - 1.5), subAz, -0.06);
    tuftEgg.name = `${name}.leafTuft.${i}`;

    clusters.push({
      node: tuft,
      home: [subX, subY, subZ],
      tier: i + 0.5,
      seed: seed * 17 + i * 5.3 + 2.1,
    });
  });

  // Off-center sculpted crown apex resting on a central upper leader branch.
  const apexX = leanX + cos(azBase + 1.05) * spread * 0.12;
  const apexY = baseY + height * 0.90;
  const apexZ = leanZ + sin(azBase + 1.05) * spread * 0.12;
  K.pipe(
    g,
    m.bark,
    [
      [0, trunkTopY - 0.08, 0],
      [apexX * 0.5, baseY + height * 0.74, apexZ * 0.5],
      [apexX, apexY - 0.06, apexZ],
    ],
    0.028,
    7,
    false,
    10,
  ).name = `${name}.leaderBranch`;

  const apex = K.dynamic(crown, `${name}.foliageApex`, apexX, apexY, apexZ);
  K.egg(apex, foliageLit, 0, 0, 0, spread * 0.42, spread * 0.22, spread * 0.38, 16).name = `${name}.apexMain`;
  K.egg(
    apex,
    m.foliage,
    -cos(azBase + 1.05) * spread * 0.16,
    -spread * 0.04,
    -sin(azBase + 1.05) * spread * 0.16,
    spread * 0.30,
    spread * 0.17,
    spread * 0.28,
    14,
  ).name = `${name}.apexCounter`;
  clusters.push({
    node: apex,
    home: [apexX, apexY, apexZ],
    tier: 4,
    seed: seed * 23 + 9.1,
  });

  const maxH = baseY + height;
  const _gustOut = {
    gustEnvelope: 0,
    trunkDeflection: 0,
    branchDeflection: 0,
    leafFlutter: 0,
    frequencies: [0, 0, 0],
    rawDisplacement: [0, 0, 0],
    localPosition: [0, 0, 0],
    displacement: [0, 0, 0],
    preservedLength: 0,
  };
  const _worldAnchor = [opts.x || 0, opts.y || 0, opts.z || 0];

  /**
   * Frame-pure Zioma/Sousa 3-tier irrational-ratio length-preserving wind gust sway.
   */
  function setWind(t, strength = 1, windDir = [0.85, 0, 0.52]) {
    _worldAnchor[0] = g.position.x;
    _worldAnchor[1] = g.position.y;
    _worldAnchor[2] = g.position.z;
    const s = Math.max(0, strength);
    const dir = Array.isArray(windDir) && windDir.length >= 3 ? windDir : [0.85, 0, 0.52];
    for (let i = 0; i < clusters.length; i++) {
      const cl = clusters[i];
      evalWindGust(
        _worldAnchor,
        t,
        {
          localPos: cl.home,
          maxHeight: maxH,
          windDir: dir,
          trunkAmp: 0.085 * s,
          branchAmp: 0.036 * s,
          leafAmp: 0.016 * s,
          seed: cl.seed,
        },
        _gustOut,
      );
      cl.node.position.set(_gustOut.localPosition[0], _gustOut.localPosition[1], _gustOut.localPosition[2]);
      const tilt = (_gustOut.branchDeflection + _gustOut.leafFlutter) * 0.55;
      cl.node.rotation.set(tilt * dir[2], 0, -tilt * dir[0]);
    }
  }
  setWind(0, 1);

  const solid = solidSpan(
    name,
    (opts.x || 0) - 0.36,
    (opts.x || 0) + 0.36,
    opts.y || 0,
    (opts.y || 0) + height * 0.62,
    (opts.z || 0) - 0.36,
    (opts.z || 0) + 0.36,
  );

  return expose(g, { setWind }, { crown }, { height, spread, seed, clusters: clusters.length, solid });
}

/**
 * Twilight grove: stepped stone courtyard and terrace behind a low parapet, flat-arched
 * footbridge over a dark channel, and sculptural branching trees driven by `evalWindGust()`.
 */
export function createTwilightGroveShell(K, parent, opts = {}) {
  const { width = 8.2, depth = 6.0 } = opts;
  const name = uid('TwilightGroveShell', opts.name);
  const { m } = K;
  const g = seat(K.anchor(parent, name), opts);
  const base = foundation(K, g, name, { width, depth, floorMat: m.wetSlate, backWall: false, leftWall: false });
  tagEnclosure(g, {
    id: `${name}.enclosure`,
    scope: 'room',
    rect: { minX: -width / 2, maxX: width / 2, minZ: -depth / 2, maxZ: depth / 2 },
    edges: { minZ: 'open', maxX: 'open', maxZ: 'open', minX: 'open' },
    minY: 0,
    maxY: null,
  });

  const terrace = { x0: -width / 2 + 0.3, x1: width / 2 - 0.3, z0: -depth / 2 + 0.3, z1: -depth / 2 + 2.3, y: 0.3 };
  K.boxOn(g, m.ashlar, (terrace.x0 + terrace.x1) / 2, 0, (terrace.z0 + terrace.z1) / 2, terrace.x1 - terrace.x0, terrace.y, terrace.z1 - terrace.z0).name = `${name}.terrace`;
  K.boxOn(g, m.ashlar, 0.4, 0, terrace.z1 + 0.16, 2.2, 0.15, 0.32).name = `${name}.step`;
  tagSurface(g, {
    id: `${name}.terrace`,
    type: 'floor',
    topY: terrace.y,
    rect: { minX: terrace.x0, maxX: terrace.x1, minZ: terrace.z0, maxZ: terrace.z1 },
  });
  tagSurface(g, {
    id: `${name}.step`,
    type: 'floor',
    topY: 0.15,
    rect: { minX: -0.7, maxX: 1.5, minZ: terrace.z1, maxZ: terrace.z1 + 0.32 },
  });

  K.boxOn(g, m.ashlar, 0, terrace.y, -depth / 2 + 0.15, width - 0.2, 0.62, 0.3).name = `${name}.parapetBack`;
  K.boxOn(g, m.plinthTrim, 0, terrace.y + 0.62, -depth / 2 + 0.15, width - 0.14, 0.05, 0.36).name = `${name}.copingBack`;
  K.boxOn(g, m.ashlar, -width / 2 + 0.15, 0, 0.3, 0.3, 0.62, depth - 1.0).name = `${name}.parapetLeft`;
  K.boxOn(g, m.plinthTrim, -width / 2 + 0.15, 0.62, 0.3, 0.36, 0.05, depth - 0.94).name = `${name}.copingLeft`;

  const channel = { x: 2.3, w: 0.7 };
  K.boxOn(g, m.night, channel.x, 0, (terrace.z1 + depth / 2) / 2 + 0.16, channel.w, 0.004, depth / 2 - terrace.z1 - 0.34).name = `${name}.channel`;
  const bridgeZ = 1.4;
  const span = channel.w + 0.5;
  const arch = new K.T.Shape();
  arch.moveTo(-span / 2, 0);
  arch.lineTo(-span / 2, 0.1);
  arch.quadraticCurveTo(0, 0.24, span / 2, 0.1);
  arch.lineTo(span / 2, 0);
  arch.lineTo(span / 2 - 0.16, 0);
  arch.quadraticCurveTo(0, 0.14, -span / 2 + 0.16, 0);
  arch.closePath();
  K.carve(g, m.ashlar, arch, 0.9, 0, channel.x, 0.004, bridgeZ - 0.45).name = `${name}.bridge`;
  for (const sz of [-1, 1]) {
    K.pipe(
      g,
      m.bronzeDark,
      [
        [channel.x - span / 2, 0.5, bridgeZ + sz * 0.42],
        [channel.x, 0.66, bridgeZ + sz * 0.42],
        [channel.x + span / 2, 0.5, bridgeZ + sz * 0.42],
      ],
      0.014,
      8,
    ).name = `${name}.bridgeRail`;
    for (const sx of [-1, 1]) {
      K.rod(g, m.bronzeDark, [channel.x + sx * span / 2, 0.1, bridgeZ + sz * 0.42], [channel.x + sx * span / 2, 0.5, bridgeZ + sz * 0.42], 0.012, 6).name = `${name}.bridgePost`;
    }
  }

  const trees = [
    createSculpturalTree(K, g, { name: `${name}.tree.0`, x: -2.9, y: terrace.y, z: -1.75, height: 3.05, spread: 1.05, seed: 1 }),
    createSculpturalTree(K, g, { name: `${name}.tree.1`, x: -0.9, y: terrace.y, z: -2.0, height: 2.65, spread: 0.86, seed: 2 }),
    createSculpturalTree(K, g, { name: `${name}.tree.2`, x: 3.2, y: terrace.y, z: -1.9, height: 2.9, spread: 0.96, seed: 3 }),
  ];

  function setWind(t, strength = 1, windDir = [0.85, 0, 0.52]) {
    for (let i = 0; i < trees.length; i++) {
      trees[i].userData.api.setWind(t, strength, windDir);
    }
  }
  setWind(0, 1);

  tagFurniture(g, {
    id: `${name}.grove`,
    kind: 'grove',
    grounded: false,
    solids: [
      ...trees.map((tr) => tr.userData.info.solid),
      solidSpan('parapetBack', -width / 2 + 0.1, width / 2 - 0.1, terrace.y, terrace.y + 0.67, -depth / 2, -depth / 2 + 0.3),
      solidSpan('parapetLeft', -width / 2, -width / 2 + 0.3, 0, 0.67, -depth / 2 + 0.8, depth / 2 - 0.2),
    ],
  });
  return expose(
    g,
    { setWind },
    {
      lanternSpot: K.anchor(g, `${name}.lanternSpot`, -0.4, 0, 1.3),
      moonLight: K.anchor(g, `${name}.moonLight`, -3.0, 4.2, 1.0),
      trees,
    },
    {
      width,
      depth,
      height: 3.6,
      floorId: base.floorId,
      walls: {},
      terrace,
      terraceId: `${name}.terrace`,
      channel,
      bridgeZ,
      bounds: [base.x0, -BASE_DROP, base.z0, base.x1, 3.75, base.z1],
    },
  );
}

export const ARCHITECTURE_CATALOG = Object.freeze({
  createStudyShell,
  createLectureHallShell,
  createGlassCorridorShell,
  createVaultedArchiveShell,
  createSandstoneDaisShell,
  createTwilightGroveShell,
});
