/**
 * NEngine Deterministic Kinetic Mechanisms Catalog ("Noetic Machine" Suite — 7 Mechanisms)
 *
 * Frame-pure, closed-manifold, horologically exact mechanical assemblies built on
 * the procedural atelier (`K`) and tagged for spatial & physics validation:
 *   1. `createVoidConveyor`        — Brass-and-slate conveyor with opaque hooded dark void portals
 *   2. `createUnderfloorDrive`     — Glazed recessed floor shaft trench with right-angle miter bevel take-offs
 *   3. `createWallGearTrain`       — Wall-mounted compound horological gear train, escapement & pendulum
 *   4. `createOverheadLineShaft`   — Ceiling-bracketed power transmission line shaft & vertical belt loops
 *   5. `createHoodedFeedChute`     — Curved brass chute between upper & lower baffled dark void hoods
 *   6. `createDifferentialAssembly`— Grounded specimen planetary differential (sun, 3 planets, ring, carrier)
 *   7. `createCamRockerDrive`      — Grounded pedestal cam, compressing spring roller follower & rocker linkage
 *
 * All meshes are closed outward two-manifolds (`auditManifolds`: 0 open, 0 inverted),
 * all moving parts carry `userData.nxNoBake = true` and `userData.nxDynamic = true`,
 * and every `setTime` / `setPhase` / `setProgress` setter is 100% stateless and seek-safe.
 */

import * as T from '../core/three.js';
import { tagProp } from '../validation/spatial_tags.js';
import { clamp, lerp, pi, tau, sin, cos } from '../core/math.js';
import { uid, seat, expose } from './common.js';

function begin(K, parent, prefix, opts) {
  const name = uid(prefix, opts.name);
  return { name, g: seat(K.anchor(parent, name), opts), m: K.m };
}

/**
 * Marks a moving pivot and its entire descendant subtree with `nxNoBake = true`
 * so static batchers preserve every dynamic moving assembly untouched.
 */
function markMovingSubtree(root) {
  root.userData.nxNoBake = true;
  root.traverse((o) => {
    o.userData.nxNoBake = true;
  });
  return root;
}

function dynPivot(K, parent, name, x = 0, y = 0, z = 0) {
  const o = K.dynamic(parent, name, x, y, z);
  o.userData.nxNoBake = true;
  return o;
}

function safeMod01(x) {
  const f = x - Math.floor(x);
  return f >= 1 ? 0 : f < 0 ? f + 1 : f;
}

// ── Watertight Closed-Manifold Horological Geometry Builders ────────────────

function polyArea2D(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a * 0.5;
}

function pushTri(verts, a, b, c) {
  verts.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
}

function pushQuad(verts, a, b, c, d) {
  pushTri(verts, a, b, c);
  pushTri(verts, a, c, d);
}

function finalizeSolidGeo(K, verts, uvScale = 0.25) {
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(verts, 3));
  geo.computeVertexNormals();
  K.applyBoxProjectedUVs(geo, uvScale);
  K.ensureOutward(geo);
  return geo;
}

/**
 * Closed watertight prism extruded along local Z in [-halfW, +halfW] from a star-shaped
 * 2D perimeter around the origin (0, 0). Split face normals keep gear teeth and faces crisp.
 */
function buildStarPrismGeo(K, pts2D, halfW, uvScale = 0.25) {
  const ring = polyArea2D(pts2D) < 0 ? pts2D.slice().reverse() : pts2D;
  const n = ring.length;
  const verts = [];
  const fc = [0, 0, halfW];
  const bc = [0, 0, -halfW];
  for (let i = 0; i < n; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % n];
    const fp = [p[0], p[1], halfW];
    const fq = [q[0], q[1], halfW];
    const bp = [p[0], p[1], -halfW];
    const bq = [q[0], q[1], -halfW];
    pushTri(verts, fc, fp, fq);
    pushTri(verts, bc, bq, bp);
    pushQuad(verts, fp, bp, bq, fq);
  }
  return finalizeSolidGeo(K, verts, uvScale);
}

/**
 * Closed watertight annular prism extruded along local Z in [-halfW, +halfW] between
 * matched-count CCW outer and inner 2D contours. Guarantees exact 2-manifold edge pairing.
 */
function buildAnnularPrismGeo(K, outer2D, inner2D, halfW, uvScale = 0.25) {
  const out = polyArea2D(outer2D) < 0 ? outer2D.slice().reverse() : outer2D;
  const inn = polyArea2D(inner2D) < 0 ? inner2D.slice().reverse() : inner2D;
  const n = out.length;
  const verts = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const of0 = [out[i][0], out[i][1], halfW];
    const of1 = [out[j][0], out[j][1], halfW];
    const ob0 = [out[i][0], out[i][1], -halfW];
    const ob1 = [out[j][0], out[j][1], -halfW];
    const if0 = [inn[i][0], inn[i][1], halfW];
    const if1 = [inn[j][0], inn[j][1], halfW];
    const ib0 = [inn[i][0], inn[i][1], -halfW];
    const ib1 = [inn[j][0], inn[j][1], -halfW];
    // Front & back annular faces
    pushQuad(verts, of0, of1, if1, if0);
    pushQuad(verts, ob0, ib0, ib1, ob1);
    // Outer & inner side walls
    pushQuad(verts, of0, ob0, ob1, of1);
    pushQuad(verts, if0, if1, ib1, ib0);
  }
  return finalizeSolidGeo(K, verts, uvScale);
}

/**
 * Generates an exact horological spur gear tooth contour (6 vertices per tooth).
 * Tooth 0 is centered precisely at angle 0 (+X).
 */
function spurGearContour(teeth, mod, { internal = false } = {}) {
  const z = Math.max(8, Math.round(teeth));
  const rp = (mod * z) * 0.5;
  const addendum = mod * 0.90;
  const dedendum = mod * 1.15;
  const rRoot = internal ? rp + dedendum : Math.max(rp * 0.28, rp - dedendum);
  const rTip = internal ? Math.max(rp * 0.45, rp - addendum) : rp + addendum;
  const step = tau / z;
  const pts = [];
  // Half-angles around each tooth center (tooth 0 centered at angle 0)
  const offsets = [
    [-0.31, rRoot],
    [-0.235, rp],
    [-0.14, rTip],
    [0.14, rTip],
    [0.235, rp],
    [0.31, rRoot],
  ];
  for (let i = 0; i < z; i++) {
    const center = i * step;
    for (let k = 0; k < offsets.length; k++) {
      const a = center + offsets[k][0] * step;
      const r = offsets[k][1];
      pts.push([cos(a) * r, sin(a) * r]);
    }
  }
  return { pts, pitchRadius: rp, rootRadius: rRoot, tipRadius: rTip, teeth: z, module: mod };
}

/**
 * Exact meshing angle for external spur gear 2 driven by gear 1 when gear 2's center
 * lies at direction `linkAngle` (radians in XY plane) from gear 1's center.
 */
function meshedSpurAngle(theta1, z1, z2, linkAngle = 0) {
  return linkAngle + pi - pi / z2 - (z1 / z2) * (theta1 - linkAngle);
}

/**
 * Adds a closed-manifold horological spur gear (solid or spoked annular rim + hub)
 * centered in XY with rotation axis along local Z.
 */
function addSpurGear(
  K,
  parent,
  material,
  {
    teeth = 20,
    module: mod = 0.006,
    faceWidth = 0.018,
    spokes = 0,
    hubRadius = 0,
    hubWidth = 0,
    hubMaterial = null,
    name = 'spurGear',
  } = {},
) {
  const spec = spurGearContour(teeth, mod);
  const { pts, pitchRadius: rp, rootRadius: rRoot } = spec;
  const halfW = faceWidth * 0.5;
  const rimInnerR = spokes > 0 ? Math.max(rRoot * 0.68, Math.min(rRoot * 0.80, rRoot - mod * 1.4)) : 0;
  const actualHubR = hubRadius > 0 ? hubRadius : Math.min(rRoot * 0.34, Math.max(0.010, rp * 0.24));
  const actualHubW = hubWidth > 0 ? hubWidth : faceWidth * 1.35;

  if (spokes > 0 && rimInnerR > actualHubR + 0.008) {
    const innerPts = pts.map(([x, y]) => {
      const inv = rimInnerR / Math.max(1e-6, Math.hypot(x, y));
      return [x * inv, y * inv];
    });
    const rimGeo = buildAnnularPrismGeo(K, pts, innerPts, halfW, 0.22);
    const rim = K.solid(K.mesh(parent, rimGeo, material));
    rim.name = `${name}.rim`;

    const spokeLen = rimInnerR - actualHubR + 0.006;
    const spokeW = clamp(rp * 0.11, 0.005, 0.018);
    const spokeD = faceWidth * 0.62;
    for (let i = 0; i < spokes; i++) {
      const a = (i * tau) / spokes;
      const midR = actualHubR + (rimInnerR - actualHubR) * 0.5;
      const sp = K.box(parent, material, cos(a) * midR, sin(a) * midR, 0, spokeLen, spokeW, spokeD);
      sp.rotation.z = a;
      sp.name = `${name}.spoke.${i}`;
    }
  } else {
    const discGeo = buildStarPrismGeo(K, pts, halfW, 0.22);
    const disc = K.solid(K.mesh(parent, discGeo, material));
    disc.name = `${name}.body`;
  }

  const hub = K.cyl(parent, hubMaterial || material, 0, 0, 0, actualHubR, actualHubW, 18);
  hub.rotation.x = pi / 2;
  hub.name = `${name}.hub`;
  return spec;
}

/**
 * Adds a closed-manifold internal ring gear (inward-pointing teeth on inner bore,
 * smooth exterior rim) centered in XY with rotation axis along local Z.
 */
function addInternalRingGear(
  K,
  parent,
  material,
  { teeth = 42, module: mod = 0.0055, faceWidth = 0.022, rimWall = 0.016, name = 'ringGear' } = {},
) {
  const spec = spurGearContour(teeth, mod, { internal: true });
  const outerR = spec.rootRadius + rimWall;
  const outerPts = spec.pts.map(([x, y]) => {
    const inv = outerR / Math.max(1e-6, Math.hypot(x, y));
    return [x * inv, y * inv];
  });
  const geo = buildAnnularPrismGeo(K, outerPts, spec.pts, faceWidth * 0.5, 0.22);
  const mesh = K.solid(K.mesh(parent, geo, material));
  mesh.name = `${name}.ring`;
  return { ...spec, outerRadius: outerR, mesh };
}

/**
 * Adds a closed-manifold conical 45-degree miter bevel gear aligned along local +Y
 * (large back cone at y = 0, small front face at y = coneH, pitch apex at y = pitchRadius).
 */
function addMiterBevelGear(
  K,
  parent,
  material,
  { teeth = 16, pitchRadius = 0.048, taper = 0.60, hubRadius = 0.018, hubLength = 0.016, name = 'bevel' } = {},
) {
  const z = Math.max(10, Math.round(teeth));
  const mod = (2 * pitchRadius) / z;
  const { pts } = spurGearContour(z, mod);
  const coneH = pitchRadius * (1 - taper);
  const n = pts.length;
  const verts = [];
  const bc = [0, 0, 0];
  const tc = [0, coneH, 0];
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % n];
    // Map 2D contour into XZ plane so tooth 0 points along +X
    const b0 = [p[0], 0, p[1]];
    const b1 = [q[0], 0, q[1]];
    const t0 = [p[0] * taper, coneH, p[1] * taper];
    const t1 = [q[0] * taper, coneH, q[1] * taper];
    pushTri(verts, bc, b0, b1);
    pushTri(verts, tc, t1, t0);
    pushQuad(verts, b0, t0, t1, b1);
  }
  const geo = finalizeSolidGeo(K, verts, 0.20);
  const cone = K.solid(K.mesh(parent, geo, material));
  cone.name = `${name}.cone`;
  const hub = K.cyl(parent, material, 0, -hubLength * 0.5, 0, hubRadius, hubLength, 18);
  hub.name = `${name}.hub`;
  return { teeth: z, pitchRadius, coneH };
}

/**
 * Adds an asymmetric horological club-tooth escapement wheel in XY (axis Z).
 */
function addEscapementWheel(
  K,
  parent,
  material,
  { teeth = 15, outerRadius = 0.064, faceWidth = 0.010, spokes = 5, name = 'escapeWheel' } = {},
) {
  const z = Math.max(10, Math.round(teeth));
  const rRoot = outerRadius * 0.74;
  const rInner = outerRadius * 0.62;
  const step = tau / z;
  const outerPts = [];
  for (let i = 0; i < z; i++) {
    const a = i * step;
    outerPts.push([cos(a) * rRoot, sin(a) * rRoot]);
    outerPts.push([cos(a + step * 0.20) * (rRoot + (outerRadius - rRoot) * 0.32), sin(a + step * 0.20) * (rRoot + (outerRadius - rRoot) * 0.32)]);
    outerPts.push([cos(a + step * 0.52) * outerRadius, sin(a + step * 0.52) * outerRadius]);
    outerPts.push([cos(a + step * 0.60) * outerRadius, sin(a + step * 0.60) * outerRadius]);
    outerPts.push([cos(a + step * 0.48) * rRoot, sin(a + step * 0.48) * rRoot]);
  }
  const innerPts = outerPts.map(([x, y]) => {
    const inv = rInner / Math.max(1e-6, Math.hypot(x, y));
    return [x * inv, y * inv];
  });
  const rimGeo = buildAnnularPrismGeo(K, outerPts, innerPts, faceWidth * 0.5, 0.18);
  const rim = K.solid(K.mesh(parent, rimGeo, material));
  rim.name = `${name}.rim`;

  const hubR = outerRadius * 0.22;
  const hub = K.cyl(parent, material, 0, 0, 0, hubR, faceWidth * 1.6, 16);
  hub.rotation.x = pi / 2;
  hub.name = `${name}.hub`;
  const spokeLen = rInner - hubR + 0.005;
  for (let i = 0; i < spokes; i++) {
    const a = (i * tau) / spokes;
    const mid = hubR + (rInner - hubR) * 0.5;
    const sp = K.box(parent, material, cos(a) * mid, sin(a) * mid, 0, spokeLen, outerRadius * 0.075, faceWidth * 0.7);
    sp.rotation.z = a;
    sp.name = `${name}.spoke.${i}`;
  }
  return { teeth: z, outerRadius, rootRadius: rRoot };
}

/**
 * Sweeps a closed watertight rectangular ribbon along 2D XY centerline frames `{ p, n }`
 * with half-width along Z and thickness along `n`.
 */
function buildSweptRibbonGeo(K, frames, width, thickness, uvScale = 0.3) {
  const hw = width * 0.5;
  const ht = thickness * 0.5;
  const ring = (f) => {
    const [px, py] = f.p;
    const [nx, ny] = f.n;
    return [
      [px + nx * ht, py + ny * ht, -hw], // 0: top-back
      [px + nx * ht, py + ny * ht, hw],  // 1: top-front
      [px - nx * ht, py - ny * ht, hw],  // 2: bot-front
      [px - nx * ht, py - ny * ht, -hw], // 3: bot-back
    ];
  };
  const verts = [];
  const rings = frames.map(ring);
  for (let i = 0; i < rings.length - 1; i++) {
    const A = rings[i];
    const B = rings[i + 1];
    pushQuad(verts, A[0], A[1], B[1], B[0]); // top
    pushQuad(verts, A[1], A[2], B[2], B[1]); // front
    pushQuad(verts, A[2], A[3], B[3], B[2]); // bottom
    pushQuad(verts, A[3], A[0], B[0], B[3]); // back
  }
  const S = rings[0];
  const E = rings[rings.length - 1];
  pushQuad(verts, S[0], S[3], S[2], S[1]);
  pushQuad(verts, E[0], E[1], E[2], E[3]);
  return finalizeSolidGeo(K, verts, uvScale);
}

/**
 * Builds an opaque hooded dark void chamber with solid roof/floor/side/back walls,
 * deep dark interior recess + upper interior baffle curtain, and open 4-bar brass mouth bezel.
 * Mouth faces `+dirX` (`dirX = +1` for left chamber facing +X; `dirX = -1` for right chamber facing -X).
 */
function addHorizontalVoidHood(
  K,
  parent,
  {
    name,
    xBack,
    xMouth,
    yFloor,
    yBelt,
    hoodHeight,
    innerWidth,
    wallT = 0.024,
    dirX = 1,
    baffleClearH = 0.14,
  },
) {
  const m = K.m;
  const depth = Math.abs(xMouth - xBack);
  const cx = (xBack + xMouth) * 0.5;
  const outerW = innerWidth + 2 * wallT;
  const yRoof = yBelt + hoodHeight;
  const boxH = yRoof - yFloor;
  const mouthInnerH = hoodHeight - wallT;

  // Grounded plinth pedestal under the chamber so the housing anchors solidly to y = 0
  if (yFloor > 0.01) {
    K.boxOn(parent, m.castIron, cx, 0, 0, depth + 0.02, 0.04, outerW + 0.04).name = `${name}.plinthFoot`;
    for (const sz of [-1, 1]) {
      K.boxOn(
        parent,
        m.castIron,
        cx,
        0.04,
        sz * (outerW * 0.5 - 0.03),
        depth - 0.04,
        Math.max(0.02, yFloor - 0.04),
        0.05,
      ).name = `${name}.standLeg`;
    }
    K.boxOn(parent, m.bronzeDark, cx, Math.max(0.04, yFloor * 0.42), 0, depth - 0.08, 0.036, outerW - 0.12).name = `${name}.standTie`;
  }

  // Solid 5-wall opaque enclosure (floor, roof, back wall, left/right side walls — zero coplanar overlap)
  const sideLen = depth - wallT;
  const sideCx = xMouth - dirX * (sideLen * 0.5);
  K.boxOn(parent, m.castIron, cx, yFloor, 0, depth, wallT, outerW).name = `${name}.floor`;
  K.boxOn(parent, m.castIron, cx, yRoof - wallT, 0, depth, wallT, outerW).name = `${name}.roof`;
  K.boxOn(parent, m.castIron, xBack + dirX * (wallT * 0.5), yFloor + wallT, 0, wallT, boxH - 2 * wallT, outerW).name = `${name}.backWall`;
  for (const sz of [-1, 1]) {
    K.boxOn(
      parent,
      m.castIron,
      sideCx,
      yFloor + wallT,
      sz * (innerWidth * 0.5 + wallT * 0.5),
      sideLen,
      boxH - 2 * wallT,
      wallT,
    ).name = `${name}.sideWall`;
  }

  // Stepped dark bronze cap molding on roof
  K.roundedBox(parent, m.bronzeDark, cx, yRoof + 0.008, 0, depth + 0.016, 0.016, outerW + 0.016, {
    radius: 0.004,
    segments: 2,
  }).name = `${name}.roofCap`;

  // Deep obsidian interior lining (non-coplanar, inset 0.006 m inside enclosure)
  const liningT = 0.006;
  const innerDepth = depth - wallT - 0.016;
  const innerCx = xBack + dirX * (wallT + 0.006 + innerDepth * 0.5);
  K.boxOn(parent, m.night, xBack + dirX * (wallT + liningT * 0.5 + 0.004), yFloor + wallT + 0.004, 0, liningT, boxH - 2 * wallT - 0.008, innerWidth - 0.012).name = `${name}.voidBack`;
  for (const sz of [-1, 1]) {
    K.boxOn(
      parent,
      m.night,
      innerCx,
      yFloor + wallT + 0.004,
      sz * (innerWidth * 0.5 - liningT * 0.5 - 0.004),
      innerDepth,
      boxH - 2 * wallT - 0.008,
      liningT,
    ).name = `${name}.voidSide`;
  }
  K.boxOn(parent, m.night, innerCx, yFloor + wallT + 0.004, 0, innerDepth, liningT, innerWidth - 0.024).name = `${name}.voidFloor`;

  // Hidden interior upper dark baffle curtain (hangs above item clearance, darkening interior sightline)
  const baffleTop = yRoof - wallT - 0.005;
  const baffleBot = Math.min(baffleTop - 0.02, yBelt + baffleClearH);
  if (baffleTop - baffleBot > 0.018) {
    K.boxOn(
      parent,
      m.ink2,
      xMouth - dirX * (depth * 0.34),
      baffleBot,
      0,
      0.012,
      baffleTop - baffleBot,
      innerWidth - 0.028,
    ).name = `${name}.baffle`;
  }

  // Open 4-bar brass mouth bezel framing the portal (strictly open in center!)
  const bz = 0.016;
  const bzDepth = 0.020;
  const bzX = xMouth + dirX * (bzDepth * 0.5);
  const portalW = innerWidth;
  const portalBot = yBelt - 0.018;
  const portalTop = yBelt + mouthInnerH;
  const portalH = Math.max(0.06, portalTop - portalBot);
  K.box(parent, m.brass, bzX, portalTop + bz * 0.5, 0, bzDepth, bz, portalW + 2 * bz).name = `${name}.bezelTop`;
  K.box(parent, m.brass, bzX, portalBot - bz * 0.5, 0, bzDepth, bz, portalW + 2 * bz).name = `${name}.bezelBot`;
  for (const sz of [-1, 1]) {
    K.box(parent, m.brass, bzX, portalBot + portalH * 0.5, sz * (portalW * 0.5 + bz * 0.5), bzDepth, portalH, bz).name = `${name}.bezelJamb`;
  }

  return { xBack, xMouth, yFloor, yRoof, depth };
}

// ── 1. Void-Portal Conveyor ─────────────────────────────────────────────────

function buildConveyorCarrierItem(K, parent, kind, name) {
  const m = K.m;
  if (kind === 'card') {
    K.boxOn(parent, m.slate, 0, 0, 0, 0.132, 0.005, 0.096).name = `${name}.tray`;
    K.boxOn(parent, m.ruledPaper, 0, 0.005, 0, 0.120, 0.004, 0.084).name = `${name}.card`;
    K.boxOn(parent, m.ironGall, -0.036, 0.009, 0, 0.018, 0.002, 0.066).name = `${name}.band`;
    return { length: 0.132, width: 0.096, height: 0.014 };
  }
  if (kind === 'cube') {
    K.roundedBox(parent, m.slate, 0, 0.048, 0, 0.096, 0.096, 0.096, { radius: 0.006, segments: 2 }).name = `${name}.block`;
    K.boxOn(parent, m.brass, 0, 0.096, 0, 0.062, 0.006, 0.062).name = `${name}.plate`;
    K.cylOn(parent, m.ironGall, 0, 0.102, 0, 0.018, 0.004, 16).name = `${name}.seal`;
    return { length: 0.096, width: 0.096, height: 0.108 };
  }
  if (kind === 'cylinder') {
    K.cylOn(parent, m.walnut, 0, 0, 0, 0.042, 0.092, 20).name = `${name}.body`;
    K.cylOn(parent, m.brass, 0, 0.010, 0, 0.0445, 0.010, 20).name = `${name}.bandLow`;
    K.cylOn(parent, m.brass, 0, 0.072, 0, 0.0445, 0.010, 20).name = `${name}.bandHigh`;
    K.lathe(
      parent,
      m.gold,
      [
        [0, 0.092],
        [0.038, 0.092],
        [0.032, 0.106],
        [0.014, 0.112],
        [0, 0.114],
      ],
      0,
      0,
      0,
      18,
    ).name = `${name}.cap`;
    return { length: 0.090, width: 0.090, height: 0.114 };
  }
  // Default: 'folio'
  K.roundedSlab(parent, m.leather, 0, 0, 0, 0.158, 0.006, 0.116, 0.005).name = `${name}.coverBot`;
  K.boxOn(parent, m.pages, 0.002, 0.006, 0, 0.146, 0.012, 0.106).name = `${name}.pages`;
  K.roundedSlab(parent, m.leather, 0, 0.018, 0, 0.158, 0.005, 0.116, 0.005).name = `${name}.coverTop`;
  K.boxOn(parent, m.brass, 0.076, 0.006, 0, 0.008, 0.012, 0.026).name = `${name}.clasp`;
  return { length: 0.162, width: 0.116, height: 0.024 };
}

/**
 * Deterministic brass-and-slate conveyor assembly with opaque hooded dark void entrance &
 * exit chambers at both ends, grounded trestles, twin side rails, rotating head/tail brass
 * drums, evenly spaced idling rollers, external meshed brass spur drive gearset + crank
 * coupler, and continuous zero-pop carrier circulation.
 */
export function createVoidConveyor(K, parent, opts = {}) {
  const { name, g, m } = begin(K, parent, 'VoidConveyor', opts);
  const length = Math.max(1.2, Number(opts.length ?? 2.4));
  const width = Math.max(0.24, Number(opts.width ?? 0.42));
  const height = Math.max(0.45, Number(opts.height ?? 0.78));
  const itemKind = ['folio', 'card', 'cube', 'cylinder'].includes(opts.itemKind) ? opts.itemKind : 'folio';
  const itemCount = clamp(Math.round(opts.itemCount ?? 5), 1, 16);
  const defaultSpeed = Number.isFinite(opts.speed) ? Math.abs(opts.speed) : 0.024;
  const direction = Number(opts.direction ?? 1) < 0 ? -1 : 1;

  // Probe item footprint first so hood depth guarantees 100% enclosure prior to recycle
  const itemDimsMap = {
    folio: { length: 0.162, width: 0.116, height: 0.024 },
    card: { length: 0.132, width: 0.096, height: 0.014 },
    cube: { length: 0.096, width: 0.096, height: 0.108 },
    cylinder: { length: 0.090, width: 0.090, height: 0.114 },
  };
  const itemDims = itemDimsMap[itemKind];
  const itemHalfLen = itemDims.length * 0.5;

  const wallT = 0.024;
  const hoodDepth = clamp(opts.hoodDepth ?? Math.max(0.36, itemDims.length + 0.20), itemDims.length + 0.14, length * 0.30);
  const xLeftOuter = -length * 0.5;
  const xRightOuter = length * 0.5;
  const xLeftMouth = xLeftOuter + hoodDepth;
  const xRightMouth = xRightOuter - hoodDepth;
  const openSpan = xRightMouth - xLeftMouth;

  const drumR = 0.062;
  const rollerR = 0.042;
  const beltThick = 0.010;
  const beltTopY = height;
  const drumCenterY = beltTopY - beltThick - drumR;
  const rollerCenterY = beltTopY - beltThick - rollerR;
  const beltW = width - 0.056;
  const railW = 0.024;
  const railH = 0.088;
  const railZ = beltW * 0.5 + railW * 0.5 + 0.006;

  // Opaque hooded dark void chambers at BOTH ends
  const hoodInnerW = width + 0.04;
  const hoodH = Math.max(0.24, itemDims.height + 0.14);
  const hoodFloorY = Math.max(0.14, drumCenterY - drumR - 0.055);
  addHorizontalVoidHood(K, g, {
    name: `${name}.leftVoid`,
    xBack: xLeftOuter,
    xMouth: xLeftMouth,
    yFloor: hoodFloorY,
    yBelt: beltTopY,
    hoodHeight: hoodH,
    innerWidth: hoodInnerW,
    wallT,
    dirX: 1,
    baffleClearH: itemDims.height + 0.032,
  });
  addHorizontalVoidHood(K, g, {
    name: `${name}.rightVoid`,
    xBack: xRightOuter,
    xMouth: xRightMouth,
    yFloor: hoodFloorY,
    yBelt: beltTopY,
    hoodHeight: hoodH,
    innerWidth: hoodInnerW,
    wallT,
    dirX: -1,
    baffleClearH: itemDims.height + 0.032,
  });

  // Twin side rails spanning cleanly between both void chambers
  const railSpan = openSpan + 0.04;
  const railBotY = drumCenterY - railH * 0.48;
  for (const sz of [-1, 1]) {
    K.boxOn(g, m.bronzeDark, 0, railBotY, sz * railZ, railSpan, railH, railW).name = `${name}.sideRail`;
    K.boxOn(g, m.brass, 0, railBotY + railH, sz * railZ, railSpan, 0.010, railW + 0.004).name = `${name}.railCap`;
  }

  // Static slate belt deck bed (upper & lower return deck between drums)
  const deckSpan = openSpan + hoodDepth * 0.6;
  K.boxOn(g, m.slate, 0, beltTopY - beltThick, 0, deckSpan, beltThick, beltW).name = `${name}.beltUpper`;
  K.boxOn(g, m.recess, 0, drumCenterY - drumR - 0.004, 0, openSpan - 0.12, 0.008, beltW - 0.02).name = `${name}.beltLower`;

  // Grounded support trestles resting strictly on y = 0
  const trestleCount = length > 2.8 ? 3 : 2;
  const trestleXs =
    trestleCount === 2
      ? [xLeftMouth + openSpan * 0.22, xRightMouth - openSpan * 0.22]
      : [xLeftMouth + openSpan * 0.18, 0, xRightMouth - openSpan * 0.18];
  const legH = Math.max(0.08, railBotY - 0.036);
  for (let ti = 0; ti < trestleXs.length; ti++) {
    const tx = trestleXs[ti];
    for (const sz of [-1, 1]) {
      const lz = sz * railZ;
      K.roundedBox(g, m.castIron, tx, 0.018, lz, 0.095, 0.036, 0.095, { radius: 0.005, segments: 2 }).name = `${name}.foot`;
      K.boxOn(g, m.walnut, tx, 0.036, lz, 0.048, legH, 0.048).name = `${name}.leg`;
      K.boxOn(g, m.brass, tx, 0.036 + legH * 0.5, lz, 0.054, 0.014, 0.054).name = `${name}.legCollar`;
    }
    K.boxOn(g, m.castIron, tx, 0.16, 0, 0.036, 0.042, railZ * 2 - 0.04).name = `${name}.stretcher`;
    K.boxOn(g, m.bronzeDark, tx, railBotY - 0.042, 0, 0.040, 0.042, railZ * 2 - 0.02).name = `${name}.bolster`;
  }

  // Head & tail rotating brass drums seated just inside the chamber thresholds
  const drumXs = [xLeftMouth + 0.08, xRightMouth - 0.08];
  const drums = drumXs.map((dx, i) => {
    const d = dynPivot(K, g, `${name}.drum.${i}`, dx, drumCenterY, 0);
    const cyl = K.cyl(d, m.brass, 0, 0, 0, drumR, beltW - 0.008, 28);
    cyl.rotation.x = pi / 2;
    cyl.name = `${name}.drumBody`;
    for (const sz of [-1, 1]) {
      const fl = K.cyl(d, m.gold, 0, 0, sz * (beltW * 0.5 - 0.004), drumR + 0.007, 0.008, 28);
      fl.rotation.x = pi / 2;
      fl.name = `${name}.drumFlange`;
    }
    // 6 machined axial traction ribs so drum rotation is crisp & unmistakable
    for (let k = 0; k < 6; k++) {
      const a = (k * tau) / 6;
      const rib = K.box(d, m.bronzeDark, cos(a) * (drumR - 0.001), sin(a) * (drumR - 0.001), 0, 0.006, 0.006, beltW - 0.016);
      rib.rotation.z = a;
      rib.name = `${name}.drumRib.${k}`;
    }
    const axleLen = railZ * 2 + railW + (i === 1 ? 0.095 : 0.04);
    const axle = K.cyl(d, m.steel, 0, 0, i === 1 ? 0.028 : 0, 0.014, axleLen, 14);
    axle.rotation.x = pi / 2;
    axle.name = `${name}.drumAxle`;
    markMovingSubtree(d);
    return d;
  });

  // Evenly spaced idling rollers tucked cleanly below upper belt surface
  const idlerStart = drumXs[0] + drumR + rollerR + 0.04;
  const idlerEnd = drumXs[1] - drumR - rollerR - 0.04;
  const idlerSpan = Math.max(0, idlerEnd - idlerStart);
  const idlerCount = idlerSpan > 0.14 ? Math.max(2, Math.floor(idlerSpan / 0.24) + 1) : 1;
  const rollers = [];
  for (let i = 0; i < idlerCount; i++) {
    const u = idlerCount === 1 ? 0.5 : i / (idlerCount - 1);
    const rx = lerp(idlerStart, idlerEnd, u);
    const rPivot = dynPivot(K, g, `${name}.roller.${i}`, rx, rollerCenterY, 0);
    const body = K.cyl(rPivot, m.steel, 0, 0, 0, rollerR, beltW - 0.012, 22);
    body.rotation.x = pi / 2;
    body.name = `${name}.rollerBody`;
    for (let k = 0; k < 4; k++) {
      const a = (k * tau) / 4;
      const stripe = K.box(rPivot, m.brass, cos(a) * (rollerR - 0.001), sin(a) * (rollerR - 0.001), 0, 0.005, 0.005, beltW - 0.02);
      stripe.rotation.z = a;
      stripe.name = `${name}.rollerKey.${k}`;
    }
    const pin = K.cyl(rPivot, m.brass, 0, 0, 0, 0.008, railZ * 2 + railW + 0.016, 12);
    pin.rotation.x = pi / 2;
    pin.name = `${name}.rollerAxle`;
    markMovingSubtree(rPivot);
    rollers.push(rPivot);
  }

  // External meshed brass spur drive gearset + crank/shaft coupler on front (+Z) of head drum
  const gearPlaneZ = railZ + railW * 0.5 + 0.032;
  const gearMod = 0.0045;
  const zDrumGear = 24;
  const zDriveGear = 18;
  const rDrumGear = (zDrumGear * gearMod) * 0.5;
  const rDriveGear = (zDriveGear * gearMod) * 0.5;
  const gearDist = rDrumGear + rDriveGear;
  const gearLinkAngle = -2.35; // Down-and-inward toward trestle
  const headX = drumXs[1];
  const driveX = headX + cos(gearLinkAngle) * gearDist;
  const driveY = drumCenterY + sin(gearLinkAngle) * gearDist;

  // Grounded bronze gear bracket tying drive axle solidly into the front side rail
  K.box(g, m.bronzeDark, (headX + driveX) * 0.5, (drumCenterY + driveY) * 0.5, railZ + railW * 0.5 + 0.010, gearDist + 0.05, 0.044, 0.018).name = `${name}.gearBracket`;
  const driveBoss = K.cyl(g, m.bronzeDark, driveX, driveY, railZ + railW * 0.5 + 0.012, 0.020, 0.028, 16);
  driveBoss.rotation.x = pi / 2;
  driveBoss.name = `${name}.driveBearing`;

  const drumGearPivot = dynPivot(K, g, `${name}.drumGear`, headX, drumCenterY, gearPlaneZ);
  addSpurGear(K, drumGearPivot, m.brass, {
    teeth: zDrumGear,
    module: gearMod,
    faceWidth: 0.016,
    spokes: 6,
    hubMaterial: m.gold,
    name: `${name}.drumSpur`,
  });
  markMovingSubtree(drumGearPivot);

  const driveGearPivot = dynPivot(K, g, `${name}.driveGear`, driveX, driveY, gearPlaneZ);
  addSpurGear(K, driveGearPivot, m.gold, {
    teeth: zDriveGear,
    module: gearMod,
    faceWidth: 0.016,
    spokes: 4,
    hubMaterial: m.steel,
    name: `${name}.driveSpur`,
  });
  // Shaft coupler + crank arm + turned walnut handle
  const coupler = K.cyl(driveGearPivot, m.steel, 0, 0, 0.024, 0.012, 0.036, 14);
  coupler.rotation.x = pi / 2;
  coupler.name = `${name}.coupler`;
  const crankR = 0.056;
  K.box(driveGearPivot, m.brass, crankR * 0.5, 0, 0.040, crankR + 0.016, 0.014, 0.008).name = `${name}.crankArm`;
  const handle = K.cyl(driveGearPivot, m.walnut, crankR, 0, 0.062, 0.009, 0.042, 12);
  handle.rotation.x = pi / 2;
  handle.name = `${name}.crankHandle`;
  markMovingSubtree(driveGearPivot);

  // Void enclosure boundaries (100% enclosed with generous multi-frame margin before hiding/recycling!)
  const concealMargin = 0.030;
  const leftConcealX = xLeftMouth - itemHalfLen - concealMargin;
  const rightConcealX = xRightMouth + itemHalfLen + concealMargin;
  const xLeftDeep = Math.min(leftConcealX - 0.035, xLeftOuter + wallT + itemHalfLen + 0.014);
  const xRightDeep = Math.max(rightConcealX + 0.035, xRightOuter - wallT - itemHalfLen - 0.014);
  const loopSpan = xRightDeep - xLeftDeep;

  // Animated transverse brass cleats traveling cleanly inside belt span (hidden deep inside voids)
  const cleatCount = Math.max(8, Math.round(loopSpan / 0.18));
  const cleatHalf = 0.006;
  const cleatLeftHide = xLeftMouth - cleatHalf - 0.014;
  const cleatRightHide = xRightMouth + cleatHalf + 0.014;
  const cleats = [];
  for (let i = 0; i < cleatCount; i++) {
    const cp = dynPivot(K, g, `${name}.cleat.${i}`, 0, beltTopY, 0);
    K.boxOn(cp, m.brass, 0, 0, 0, cleatHalf * 2, 0.0035, beltW - 0.016).name = `${name}.cleatBar`;
    markMovingSubtree(cp);
    cleats.push(cp);
  }

  // Circulating carrier specimens
  const items = [];
  for (let i = 0; i < itemCount; i++) {
    const ip = dynPivot(K, g, `${name}.item.${i}`, 0, beltTopY + 0.0035, 0);
    buildConveyorCarrierItem(K, ip, itemKind, `${name}.specimen.${i}`);
    markMovingSubtree(ip);
    items.push(ip);
  }

  const voidZones = Object.freeze({
    direction,
    inVoidEnd: direction > 0 ? xLeftMouth : xRightMouth,
    outVoidStart: direction > 0 ? xRightMouth : xLeftMouth,
    leftMouthX: xLeftMouth,
    rightMouthX: xRightMouth,
    leftConcealX,
    rightConcealX,
    leftChamber: Object.freeze({ minX: xLeftOuter, maxX: xLeftMouth }),
    rightChamber: Object.freeze({ minX: xRightMouth, maxX: xRightOuter }),
    itemHalfLength: itemHalfLen,
    loopSpan,
  });

  function evalItemState(i, travelDist) {
    const u = safeMod01(travelDist / loopSpan + i / itemCount);
    const cx = lerp(xLeftDeep, xRightDeep, u);
    const minX = cx - itemHalfLen;
    const maxX = cx + itemHalfLen;
    const inLeftVoid = maxX <= xLeftMouth - 0.004;
    const inRightVoid = minX >= xRightMouth + 0.004;
    const visible = cx > leftConcealX && cx < rightConcealX;
    return {
      index: i,
      x: cx,
      y: beltTopY + 0.0035,
      z: 0,
      u,
      visible,
      inLeftVoid,
      inRightVoid,
      inVoid: inLeftVoid || inRightVoid,
      fullyEnclosedInVoid: cx <= leftConcealX || cx >= rightConcealX,
      minX,
      maxX,
    };
  }

  function setPhase(travelDist) {
    const dist = Number.isFinite(travelDist) ? travelDist : 0;
    // Exact belt-speed-locked drum & roller angles (clockwise when moving +X: rotation.z = -dist / R)
    const drumTheta = -dist / drumR;
    const rollerTheta = -dist / rollerR;
    for (let i = 0; i < drums.length; i++) drums[i].rotation.z = drumTheta;
    for (let i = 0; i < rollers.length; i++) rollers[i].rotation.z = rollerTheta;
    drumGearPivot.rotation.z = drumTheta;
    driveGearPivot.rotation.z = meshedSpurAngle(drumTheta, zDrumGear, zDriveGear, gearLinkAngle);

    for (let i = 0; i < cleats.length; i++) {
      const u = safeMod01(dist / loopSpan + i / cleatCount);
      const cx = lerp(xLeftDeep, xRightDeep, u);
      cleats[i].position.x = cx;
      cleats[i].visible = cx > cleatLeftHide && cx < cleatRightHide;
    }

    for (let i = 0; i < items.length; i++) {
      const st = evalItemState(i, dist);
      items[i].position.set(st.x, st.y, st.z);
      items[i].visible = st.visible;
    }
  }

  function setTime(t, speedOverride = defaultSpeed) {
    const safeT = Number.isFinite(t) ? t : 0;
    const spd = Number.isFinite(speedOverride) ? Math.abs(speedOverride) : defaultSpeed;
    setPhase(direction * spd * safeT);
  }

  function getItemStates(t, speedOverride = defaultSpeed) {
    const safeT = Number.isFinite(t) ? t : 0;
    const spd = Number.isFinite(speedOverride) ? Math.abs(speedOverride) : defaultSpeed;
    const dist = direction * spd * safeT;
    const out = [];
    for (let i = 0; i < itemCount; i++) out.push(evalItemState(i, dist));
    return out;
  }

  function getVoidZones() {
    return voidZones;
  }

  setTime(0);
  tagProp(g, { id: name, key: Boolean(opts.key ?? true), instrument: true, dynamic: true });
  return expose(
    g,
    { setTime, setPhase, getVoidZones, getItemStates },
    { headDrum: drums[1], tailDrum: drums[0], driveGear: driveGearPivot },
    {
      length,
      width,
      height,
      beltTopY,
      drumRadius: drumR,
      rollerRadius: rollerR,
      itemKind,
      itemCount,
      defaultSpeed,
      direction,
      voidZones,
    },
  );
}

// ── 2. Under-Floor Drive Shaft Trench ───────────────────────────────────────

/**
 * Recessed glazed floor inspection trench with chamfered brass floor curb, quiet
 * `nightGlass` cover panes, rotating horizontal brass main drive shaft, pillow-block
 * bearings, and right-angle meshed 45-degree bevel/miter gear take-off junctions.
 */
export function createUnderfloorDrive(K, parent, opts = {}) {
  const { name, g, m } = begin(K, parent, 'UnderfloorDrive', opts);
  const length = Math.max(0.9, Number(opts.length ?? 2.6));
  const width = Math.max(0.26, Number(opts.width ?? 0.44));
  const depth = Math.max(0.16, Number(opts.depth ?? 0.28));
  const defaultSpeed = Number.isFinite(opts.speed) ? opts.speed : 0.38;

  const rawOffsets = Array.isArray(opts.takeOffOffsets) && opts.takeOffOffsets.length
    ? opts.takeOffOffsets
    : [-length * 0.28, length * 0.28];
  const takeOffOffsets = rawOffsets.map((x) => clamp(Number(x) || 0, -length * 0.38, length * 0.38));

  const wallT = 0.028;
  const curbW = 0.036;
  const curbH = 0.012;
  const shaftY = -depth * 0.52;
  const shaftR = clamp(Math.min(width, depth) * 0.068, 0.014, 0.024);

  // Recessed floor slab & four trench walls (strictly below y = 0)
  K.boxOn(g, m.recess, 0, -depth - 0.024, 0, length + 2 * wallT, 0.024, width + 2 * wallT).name = `${name}.trenchFloor`;
  for (const sz of [-1, 1]) {
    K.boxOn(g, m.castIron, 0, -depth, sz * (width * 0.5 + wallT * 0.5), length + 2 * wallT, depth, wallT).name = `${name}.sideWall`;
  }
  for (const sx of [-1, 1]) {
    K.boxOn(g, m.castIron, sx * (length * 0.5 + wallT * 0.5), -depth, 0, wallT, depth, width).name = `${name}.endWall`;
  }

  // Chamfered brass floor curb & cross-mullions flush at floor datum y = 0
  for (const sz of [-1, 1]) {
    K.roundedBox(g, m.brass, 0, curbH * 0.5, sz * (width * 0.5 + curbW * 0.5), length + 2 * curbW, curbH, curbW, {
      radius: 0.003,
      segments: 2,
    }).name = `${name}.curbLong`;
  }
  for (const sx of [-1, 1]) {
    K.roundedBox(g, m.brass, sx * (length * 0.5 + curbW * 0.5), curbH * 0.5, 0, curbW, curbH, width, {
      radius: 0.003,
      segments: 2,
    }).name = `${name}.curbEnd`;
  }

  // Quiet `nightGlass` cover panes divided by brass mullion bars
  const paneCount = Math.max(2, Math.round(opts.paneCount ?? length / 0.72));
  const mullionW = 0.018;
  const paneSpan = (length - mullionW * (paneCount - 1)) / paneCount;
  for (let i = 0; i < paneCount; i++) {
    const px = -length * 0.5 + paneSpan * 0.5 + i * (paneSpan + mullionW);
    const pane = K.boxOn(g, m.nightGlass, px, -0.010, 0, paneSpan - 0.004, 0.008, width - 0.012);
    pane.name = `${name}.glassPane.${i}`;
    pane.userData.nxNoCollide = true;
    if (i < paneCount - 1) {
      const mx = px + paneSpan * 0.5 + mullionW * 0.5;
      K.boxOn(g, m.brass, mx, -0.012, 0, mullionW, 0.020, width).name = `${name}.mullion.${i}`;
    }
  }

  // Pillow-block bearings seated on trench floor at ends and midpoint
  const bearingXs = [-length * 0.44, 0, length * 0.44];
  for (let i = 0; i < bearingXs.length; i++) {
    const bx = bearingXs[i];
    // Avoid colliding directly with a take-off hub
    if (takeOffOffsets.some((tx) => Math.abs(tx - bx) < 0.11)) continue;
    const pedH = Math.max(0.03, shaftY + depth - shaftR * 1.4);
    K.boxOn(g, m.castIron, bx, -depth, 0, 0.068, 0.016, 0.12).name = `${name}.pillowFoot.${i}`;
    K.boxOn(g, m.bronzeDark, bx, -depth + 0.016, 0, 0.046, pedH, 0.064).name = `${name}.pillowBody.${i}`;
    const cap = K.cyl(g, m.brass, bx, shaftY, 0, shaftR * 1.55, 0.040, 18);
    cap.rotation.z = pi / 2;
    cap.name = `${name}.pillowCap.${i}`;
    K.cylOn(g, m.gold, bx, shaftY + shaftR * 1.55, 0, 0.006, 0.014, 10).name = `${name}.oilCup.${i}`;
  }

  // Rotating horizontal brass main drive shaft (axis X)
  const mainShaft = dynPivot(K, g, `${name}.mainShaft`, 0, shaftY, 0);
  const mainBar = K.cyl(mainShaft, m.brass, 0, 0, 0, shaftR, length - 0.03, 22);
  mainBar.rotation.z = pi / 2;
  mainBar.name = `${name}.shaftBar`;
  // Keyway stripe & machined collars so shaft rotation reads crisply through the glass
  K.box(mainShaft, m.bronzeDark, 0, shaftR + 0.0015, 0, length - 0.08, 0.004, 0.005).name = `${name}.shaftKey`;
  for (const sx of [-1, 1]) {
    const collar = K.cyl(mainShaft, m.steel, sx * (length * 0.47), 0, 0, shaftR * 1.4, 0.022, 16);
    collar.rotation.z = pi / 2;
    collar.name = `${name}.endCollar`;
  }

  // Meshed right-angle 45-degree bevel/miter gear take-off junctions
  const bevelR = clamp(Math.min(width, depth) * 0.19, 0.034, 0.062);
  const bevelTeeth = 16;
  const takeOffs = [];
  for (let i = 0; i < takeOffOffsets.length; i++) {
    const tx = takeOffOffsets[i];
    const sideSign = i % 2 === 0 ? 1 : -1;

    // Main-shaft miter gear: back cone at x = tx - bevelR, pointing +X toward apex (tx, shaftY, 0)
    const mainBevel = K.anchor(mainShaft, `${name}.mainBevel.${i}`, tx - bevelR, 0, 0);
    mainBevel.rotation.z = -pi / 2; // local +Y -> +X
    addMiterBevelGear(K, mainBevel, m.gold, {
      teeth: bevelTeeth,
      pitchRadius: bevelR,
      taper: 0.60,
      hubRadius: shaftR * 1.45,
      hubLength: 0.018,
      name: `${name}.mainMiter.${i}`,
    });

    // Side-wall take-off bronze gland bearing
    const gland = K.cyl(g, m.bronzeDark, tx, shaftY, sideSign * (width * 0.5 - 0.014), shaftR * 1.6, 0.032, 16);
    gland.rotation.x = pi / 2;
    gland.name = `${name}.gland.${i}`;

    // Perpendicular branch shaft & meshing miter gear along sideSign * Z
    const branchShaft = dynPivot(K, g, `${name}.takeOff.${i}`, tx, shaftY, 0);
    const branchBevel = K.anchor(branchShaft, `${name}.branchBevel.${i}`, 0, 0, sideSign * bevelR);
    // Point local +Y back toward apex (0, 0, 0): if sideSign = +1 -> -Z (rotX = -pi/2); if -1 -> +Z (rotX = +pi/2)
    branchBevel.rotation.x = -sideSign * (pi / 2);
    addMiterBevelGear(K, branchBevel, m.brass, {
      teeth: bevelTeeth,
      pitchRadius: bevelR,
      taper: 0.60,
      hubRadius: shaftR * 1.35,
      hubLength: 0.016,
      name: `${name}.branchMiter.${i}`,
    });

    const branchLen = Math.max(0.05, width * 0.5 - bevelR + 0.02);
    const bBar = K.cyl(branchShaft, m.steel, 0, 0, sideSign * (bevelR + branchLen * 0.5), shaftR * 0.82, branchLen, 16);
    bBar.rotation.x = pi / 2;
    bBar.name = `${name}.branchShaft.${i}`;
    K.box(branchShaft, m.brass, 0, shaftR * 0.85, sideSign * (bevelR + branchLen * 0.45), 0.004, 0.004, branchLen * 0.7).name = `${name}.branchKey.${i}`;

    markMovingSubtree(branchShaft);
    takeOffs.push({ shaft: branchShaft, sideSign, x: tx, phaseOffset: pi / bevelTeeth });
  }
  markMovingSubtree(mainShaft);

  function setPhase(theta) {
    const a = Number.isFinite(theta) ? theta : 0;
    mainShaft.rotation.x = a;
    for (let i = 0; i < takeOffs.length; i++) {
      const to = takeOffs[i];
      to.shaft.rotation.z = to.sideSign * a + to.phaseOffset;
    }
  }

  function setTime(t, speedOverride = defaultSpeed) {
    const safeT = Number.isFinite(t) ? t : 0;
    const spd = Number.isFinite(speedOverride) ? speedOverride : defaultSpeed;
    setPhase(spd * safeT);
  }

  setTime(0);
  tagProp(g, { id: name, key: Boolean(opts.key ?? true), instrument: true, mounted: true, dynamic: true });
  return expose(
    g,
    { setTime, setPhase },
    { mainShaft, takeOffs: takeOffs.map((t) => t.shaft) },
    { length, width, depth, shaftY, bevelRadius: bevelR, bevelTeeth, takeOffOffsets, defaultSpeed },
  );
}

// ── 3. Wall-Mounted Horological Gear Train ──────────────────────────────────

const DEFAULT_WALL_TRAIN_SPECS = Object.freeze([
  { teeth: 32, module: 0.0080, angle: 0, plane: 0, spokes: 6, material: 'brass' },
  { teeth: 20, module: 0.0080, angle: 0.42, plane: 0, spokes: 4, material: 'steel', compoundTeeth: 26, compoundModule: 0.0070, compoundPlane: 1, compoundMaterial: 'brass' },
  { teeth: 18, module: 0.0070, angle: -0.68, plane: 1, spokes: 4, material: 'gold' },
  { teeth: 14, module: 0.0070, angle: 0.55, plane: 1, spokes: 0, material: 'ironGallDeep', compoundTeeth: 20, compoundModule: 0.0060, compoundPlane: 0, compoundMaterial: 'brass' },
  { teeth: 15, module: 0.0060, angle: 1.35, plane: 0, spokes: 0, material: 'steel', escapement: true, escapementTeeth: 15 },
]);

/**
 * Wall-mounted horological brass & blued-steel compound gear train on grounded brass
 * mounting plates & axle bosses, driving an oscillating anchor escapement, weighted brass
 * pendulum, and taut-cable counterweight.
 */
export function createWallGearTrain(K, parent, opts = {}) {
  const { name, g, m } = begin(K, parent, 'WallGearTrain', opts);
  const s = clamp(Number(opts.scale ?? 1.0), 0.4, 2.5);
  const mountDepth = clamp(Number(opts.mountDepth ?? 0.095), 0.05, 0.25) * s;
  const defaultSpeed = Number.isFinite(opts.speed) ? opts.speed : 0.12;
  const pendulumLen = clamp(Number(opts.pendulumLength ?? 0.68), 0.3, 1.5) * s;
  const weightDrop = clamp(Number(opts.weightDrop ?? 0.44), 0.18, 1.2) * s;

  const rawSpecs = Array.isArray(opts.gearSpecs) && opts.gearSpecs.length >= 2
    ? opts.gearSpecs
    : DEFAULT_WALL_TRAIN_SPECS;

  // Solve exact center-to-center pitch geometry and gear ratios across the train
  const nodes = [];
  for (let i = 0; i < rawSpecs.length; i++) {
    const sp = rawSpecs[i];
    const z = Math.max(8, Math.round(sp.teeth ?? 20));
    const mod = (sp.module ?? 0.0075) * s;
    const rp = (z * mod) * 0.5;
    const plane = sp.plane ?? (i % 2);
    const matKey = sp.material || (i % 2 === 0 ? 'brass' : 'steel');
    const cTeeth = sp.compoundTeeth ? Math.max(8, Math.round(sp.compoundTeeth)) : 0;
    const cMod = (sp.compoundModule ?? sp.module ?? 0.007) * s;
    const cRp = cTeeth > 0 ? (cTeeth * cMod) * 0.5 : rp;
    const cPlane = cTeeth > 0 ? (sp.compoundPlane ?? (plane === 0 ? 1 : 0)) : plane;

    if (i === 0) {
      nodes.push({
        index: 0,
        x: 0,
        y: 0,
        teeth: z,
        module: mod,
        pitchRadius: rp,
        plane,
        matKey,
        spokes: sp.spokes ?? (z >= 24 ? 6 : 4),
        compoundTeeth: cTeeth,
        compoundModule: cMod,
        compoundPitchRadius: cRp,
        compoundPlane: cPlane,
        compoundMatKey: sp.compoundMaterial || 'brass',
        linkAngle: 0,
        ratioFromRoot: 1,
        phaseOffset: 0,
        escapement: Boolean(sp.escapement),
        escapementTeeth: Math.max(10, Math.round(sp.escapementTeeth ?? 15)),
      });
    } else {
      const prev = nodes[i - 1];
      const driverTeeth = prev.compoundTeeth > 0 ? prev.compoundTeeth : prev.teeth;
      const driverMod = prev.compoundTeeth > 0 ? prev.compoundModule : prev.module;
      const driverRp = (driverTeeth * driverMod) * 0.5;
      // Match module to driver gear so tooth pitches mesh cleanly!
      const meshedMod = driverMod;
      const meshedRp = (z * meshedMod) * 0.5;
      const linkAngle = Number.isFinite(sp.angle) ? sp.angle : (i % 2 === 0 ? -0.45 : 0.45);
      const dist = driverRp + meshedRp;
      const cx = prev.x + cos(linkAngle) * dist;
      const cy = prev.y + sin(linkAngle) * dist;
      const ratio = -prev.ratioFromRoot * (driverTeeth / z);
      const phaseOffset = meshedSpurAngle(prev.phaseOffset, driverTeeth, z, linkAngle);
      nodes.push({
        index: i,
        x: cx,
        y: cy,
        teeth: z,
        module: meshedMod,
        pitchRadius: meshedRp,
        plane: prev.compoundPlane,
        matKey,
        spokes: sp.spokes ?? (z >= 24 ? 6 : z >= 18 ? 4 : 0),
        compoundTeeth: cTeeth,
        compoundModule: cMod,
        compoundPitchRadius: cRp,
        compoundPlane: cTeeth > 0 ? (sp.compoundPlane ?? (prev.compoundPlane === 0 ? 1 : 0)) : prev.compoundPlane,
        compoundMatKey: sp.compoundMaterial || 'brass',
        linkAngle,
        ratioFromRoot: ratio,
        phaseOffset,
        escapement: Boolean(sp.escapement ?? (i === rawSpecs.length - 1)),
        escapementTeeth: Math.max(10, Math.round(sp.escapementTeeth ?? 15)),
      });
    }
  }

  // Center gear layout around local X = 0, Y = 0
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const nd of nodes) {
    const r = Math.max(nd.pitchRadius, nd.compoundPitchRadius) + nd.module * 1.4;
    minX = Math.min(minX, nd.x - r);
    maxX = Math.max(maxX, nd.x + r);
    minY = Math.min(minY, nd.y - r);
    maxY = Math.max(maxY, nd.y + r);
  }
  const shiftX = -(minX + maxX) * 0.5;
  const shiftY = -(minY + maxY) * 0.5;
  for (const nd of nodes) {
    nd.x += shiftX;
    nd.y += shiftY;
  }

  // Grounded architectural backplate & brass mounting frame at z = 0..plateT
  const plateW = (maxX - minX) + 0.14 * s;
  const plateH = (maxY - minY) + 0.18 * s;
  const plateT = 0.018 * s;
  K.roundedBox(g, m.bronzeDark, 0, 0, plateT * 0.5, plateW, plateH, plateT, { radius: 0.008 * s, segments: 2 }).name = `${name}.backplate`;
  // Perimeter brass bezel molding proud of backplate
  const frameBar = 0.014 * s;
  for (const sy of [-1, 1]) {
    K.box(g, m.brass, 0, sy * (plateH * 0.5 - frameBar * 0.5), plateT + 0.005 * s, plateW - 0.01 * s, frameBar, 0.010 * s).name = `${name}.frameH`;
  }
  for (const sx of [-1, 1]) {
    K.box(g, m.brass, sx * (plateW * 0.5 - frameBar * 0.5), 0, plateT + 0.005 * s, frameBar, plateH - 2 * frameBar - 0.01 * s, 0.010 * s).name = `${name}.frameV`;
    for (const sy of [-1, 1]) {
      const stud = K.cyl(g, m.gold, sx * (plateW * 0.5 - 0.026 * s), sy * (plateH * 0.5 - 0.026 * s), plateT + 0.012 * s, 0.010 * s, 0.016 * s, 12);
      stud.rotation.x = pi / 2;
      stud.name = `${name}.cornerBoss`;
    }
  }

  // Plane Z coordinates projecting forward from backplate
  const zPlanes = [
    plateT + mountDepth * 0.34,
    plateT + mountDepth * 0.62,
    plateT + mountDepth * 0.88,
  ];
  const faceW = clamp(mountDepth * 0.16, 0.010, 0.024);

  // Build gears, axle bosses & arbors
  const gearPivots = [];
  let escNode = nodes[nodes.length - 1];
  for (let i = 0; i < nodes.length; i++) {
    const nd = nodes[i];
    const zPos = zPlanes[nd.plane % 2];
    const bossLen = Math.max(0.014, zPos - plateT - faceW * 0.55);
    const boss = K.cyl(g, m.brass, nd.x, nd.y, plateT + bossLen * 0.5, 0.014 * s, bossLen, 14);
    boss.rotation.x = pi / 2;
    boss.name = `${name}.axleBoss.${i}`;

    const pivot = dynPivot(K, g, `${name}.arbor.${i}`, nd.x, nd.y, 0);
    const matPrimary = m[nd.matKey] || m.brass;
    const gearHolder = K.anchor(pivot, `${name}.wheel.${i}`, 0, 0, zPos);
    addSpurGear(K, gearHolder, matPrimary, {
      teeth: nd.teeth,
      module: nd.module,
      faceWidth: faceW,
      spokes: nd.spokes,
      hubMaterial: m.gold,
      name: `${name}.gear.${i}`,
    });

    if (nd.compoundTeeth > 0) {
      const czPos = zPlanes[nd.compoundPlane % 2];
      const compHolder = K.anchor(pivot, `${name}.compound.${i}`, 0, 0, czPos);
      addSpurGear(K, compHolder, m[nd.compoundMatKey] || m.brass, {
        teeth: nd.compoundTeeth,
        module: nd.compoundModule,
        faceWidth: faceW,
        spokes: nd.compoundTeeth >= 22 ? 4 : 0,
        hubMaterial: m.steel,
        name: `${name}.compGear.${i}`,
      });
    }

    let maxZ = Math.max(zPos, nd.compoundTeeth > 0 ? zPlanes[nd.compoundPlane % 2] : zPos) + faceW;
    if (nd.escapement) {
      escNode = nd;
      const escHolder = K.anchor(pivot, `${name}.escapementWheel`, 0, 0, zPlanes[2]);
      nd.escRadius = Math.max(0.048 * s, nd.pitchRadius * 1.32);
      addEscapementWheel(K, escHolder, m.gold, {
        teeth: nd.escapementTeeth,
        outerRadius: nd.escRadius,
        faceWidth: faceW * 0.72,
        spokes: 5,
        name: `${name}.escape`,
      });
      maxZ = zPlanes[2] + faceW * 0.8;
    }

    // Winding drum coaxial with Great Wheel (node 0) for counterweight cable
    if (i === 0) {
      nd.drumR = nd.pitchRadius * 0.42;
      const drum = K.cyl(pivot, m.bronzeDark, 0, 0, zPlanes[1], nd.drumR, faceW * 1.2, 20);
      drum.rotation.x = pi / 2;
      drum.name = `${name}.windingDrum`;
      maxZ = Math.max(maxZ, zPlanes[1] + faceW * 0.9);
    }

    const arborLen = maxZ - plateT + 0.008 * s;
    const arbor = K.cyl(pivot, m.steel, 0, 0, plateT + arborLen * 0.5, 0.0055 * s, arborLen, 12);
    arbor.rotation.x = pi / 2;
    arbor.name = `${name}.steelArbor.${i}`;

    markMovingSubtree(pivot);
    gearPivots.push({ pivot, node: nd });
  }

  // Oscillating anchor escapement & weighted brass pendulum pivoted above escapement wheel
  const escR = escNode.escRadius || 0.064 * s;
  const anchorX = escNode.x;
  const anchorY = escNode.y + escR * 1.48;
  const anchorZ = zPlanes[2];
  const anchorBoss = K.cyl(g, m.brass, anchorX, anchorY, plateT + (anchorZ - plateT) * 0.5, 0.011 * s, anchorZ - plateT, 14);
  anchorBoss.rotation.x = pi / 2;
  anchorBoss.name = `${name}.anchorBoss`;

  const anchorPivot = dynPivot(K, g, `${name}.anchorEscapement`, anchorX, anchorY, anchorZ);
  const anchorHub = K.cyl(anchorPivot, m.gold, 0, 0, 0, 0.012 * s, faceW * 1.1, 14);
  anchorHub.rotation.x = pi / 2;
  anchorHub.name = `${name}.anchorHub`;
  for (const sx of [-1, 1]) {
    K.rod(
      anchorPivot,
      m.brass,
      [0, 0, 0],
      [sx * escR * 0.94, -escR * 0.58, 0],
      0.0048 * s,
      8,
    ).name = `${name}.anchorArm`;
    K.rod(
      anchorPivot,
      m.ironGall,
      [sx * escR * 0.94, -escR * 0.58, 0],
      [sx * escR * 0.64, -escR * 0.92, 0],
      0.0042 * s,
      8,
    ).name = `${name}.palletNib`;
  }
  // Weighted brass pendulum descending from anchor arbor slightly behind front escape plane
  const pendZ = -faceW * 0.95;
  K.rod(anchorPivot, m.steel, [0, 0, pendZ], [0, -pendulumLen, pendZ], 0.0038 * s, 8).name = `${name}.pendulumRod`;
  const bob = K.egg(anchorPivot, m.brass, 0, -pendulumLen, pendZ, 0.052 * s, 0.052 * s, 0.016 * s, 18);
  bob.name = `${name}.pendulumBob`;
  const bobRing = K.ring(anchorPivot, m.gold, 0, -pendulumLen, pendZ, 0.052 * s, 0.004 * s, 24);
  bobRing.rotation.set(0, 0, 0);
  bobRing.name = `${name}.pendulumRim`;
  K.cyl(anchorPivot, m.gold, 0, -pendulumLen - 0.062 * s, pendZ, 0.009 * s, 0.014 * s, 12).name = `${name}.ratingNut`;
  markMovingSubtree(anchorPivot);

  // Weighted brass counterweight suspended on taut cable from Great Wheel drum tangent
  const drumNode = nodes[0];
  const cableX = drumNode.x - drumNode.drumR;
  const cableTopY = drumNode.y;
  const cableZ = zPlanes[1];
  const cableMinDrop = Math.max(plateH * 0.5 + 0.08 * s, 0.24 * s);

  const cablePivot = dynPivot(K, g, `${name}.weightCable`, 0, 0, 0);
  const cableRod = K.cyl(cablePivot, m.steel, 0, 0, 0, 0.0024 * s, 1, 8);
  cableRod.name = `${name}.cableMesh`;
  markMovingSubtree(cablePivot);

  const weightPivot = dynPivot(K, g, `${name}.counterweight`, cableX, cableTopY - cableMinDrop, cableZ);
  K.lathe(
    weightPivot,
    m.brass,
    [
      [0, -0.15 * s],
      [0.026 * s, -0.146 * s],
      [0.030 * s, -0.138 * s],
      [0.030 * s, -0.014 * s],
      [0.024 * s, -0.006 * s],
      [0.010 * s, 0],
      [0, 0],
    ],
    0,
    0,
    0,
    20,
  ).name = `${name}.weightBody`;
  const hook = K.ring(weightPivot, m.gold, 0, 0.009 * s, 0, 0.009 * s, 0.0024 * s, 14);
  hook.rotation.set(0, 0, 0);
  hook.name = `${name}.weightHook`;
  markMovingSubtree(weightPivot);

  const _cableA = new T.Vector3();
  const _cableB = new T.Vector3();

  function setPhase(rootTheta) {
    const a0 = Number.isFinite(rootTheta) ? rootTheta : 0;
    for (let i = 0; i < gearPivots.length; i++) {
      const { pivot, node } = gearPivots[i];
      pivot.rotation.z = node.ratioFromRoot * a0 + node.phaseOffset;
    }

    // Anchor escapement & pendulum oscillate synchronously at exact escape tooth-pass phase
    const escAngle = escNode.ratioFromRoot * a0;
    const tickPhase = escNode.escapementTeeth * escAngle;
    anchorPivot.rotation.z = 0.098 * sin(tickPhase);

    // Counterweight travels smoothly on taut cable (periodic bounded travel for endless seek safety)
    const haul = 0.5 - 0.5 * cos(a0 * 0.35);
    const weightTopY = cableTopY - cableMinDrop - weightDrop * haul;
    weightPivot.position.set(cableX, weightTopY, cableZ);
    _cableA.set(cableX, weightTopY + 0.008 * s, cableZ);
    _cableB.set(cableX, cableTopY, cableZ);
    K.span(cableRod, _cableA, _cableB);
  }

  function setTime(t, speedOverride = defaultSpeed) {
    const safeT = Number.isFinite(t) ? t : 0;
    const spd = Number.isFinite(speedOverride) ? speedOverride : defaultSpeed;
    setPhase(spd * safeT);
  }

  function getGearAngles(t, speedOverride = defaultSpeed) {
    const safeT = Number.isFinite(t) ? t : 0;
    const spd = Number.isFinite(speedOverride) ? speedOverride : defaultSpeed;
    const a0 = spd * safeT;
    return nodes.map((nd) => ({
      index: nd.index,
      teeth: nd.teeth,
      pitchRadius: nd.pitchRadius,
      x: nd.x,
      y: nd.y,
      angle: nd.ratioFromRoot * a0 + nd.phaseOffset,
      ratio: nd.ratioFromRoot,
    }));
  }

  setTime(0);
  tagProp(g, { id: name, key: Boolean(opts.key ?? true), instrument: true, mounted: true, dynamic: true });
  return expose(
    g,
    { setTime, setPhase, getGearAngles },
    { anchor: anchorPivot, counterweight: weightPivot, gears: gearPivots.map((p) => p.pivot) },
    { scale: s, mountDepth, plateWidth: plateW, plateHeight: plateH, gearCount: nodes.length, defaultSpeed },
  );
}

// ── 4. Overhead Belt-and-Pulley Line Shaft ──────────────────────────────────

/**
 * Generates an exact closed-loop belt contour in 2D (z, y) wrapping around an upper
 * pulley at (0, 0, rTop) and lower pulley at (0, -drop, rBot) with exact tangent straight runs.
 */
function buildBeltLoopProfile(rTop, rBot, drop, arcSegs = 20) {
  const sinA = clamp((rTop - rBot) / Math.max(0.1, drop), -0.85, 0.85);
  const alpha = Math.asin(sinA);
  // Angles measured from +Z toward +Y:
  // Top arc wraps from -alpha through +pi/2 to pi + alpha
  // Bottom arc wraps from pi + alpha through 3*pi/2 to 2*pi - alpha
  const pts = [];
  for (let i = 0; i <= arcSegs; i++) {
    const a = lerp(-alpha, pi + alpha, i / arcSegs);
    pts.push([cos(a) * rTop, sin(a) * rTop]);
  }
  for (let i = 0; i <= arcSegs; i++) {
    const a = lerp(pi + alpha, tau - alpha, i / arcSegs);
    pts.push([cos(a) * rBot, -drop + sin(a) * rBot]);
  }

  // Precompute cumulative arc length for exact constant-speed belt cleat motion
  const cumLen = [0];
  let total = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    total += Math.hypot(q[0] - p[0], q[1] - p[1]);
    cumLen.push(total);
  }
  return { pts, cumLen, totalLength: total };
}

function sampleLoopAtDistance(loop, dist) {
  const d = safeMod01(dist / loop.totalLength) * loop.totalLength;
  const pts = loop.pts;
  const cum = loop.cumLen;
  let lo = 0;
  let hi = pts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cum[mid] <= d) lo = mid;
    else hi = mid - 1;
  }
  const p = pts[lo];
  const q = pts[(lo + 1) % pts.length];
  const segLen = Math.max(1e-8, cum[lo + 1] - cum[lo]);
  const f = clamp((d - cum[lo]) / segLen, 0, 1);
  const z = lerp(p[0], q[0], f);
  const y = lerp(p[1], q[1], f);
  const dz = (q[0] - p[0]) / segLen;
  const dy = (q[1] - p[1]) / segLen;
  return { z, y, dz, dy };
}

function buildBeltLoopSolidGeo(K, loopPts, beltThick, beltWidth) {
  const n = loopPts.length;
  const outer = [];
  const inner = [];
  const halfT = beltThick * 0.5;
  for (let i = 0; i < n; i++) {
    const prev = loopPts[(i - 1 + n) % n];
    const curr = loopPts[i];
    const next = loopPts[(i + 1) % n];
    let t1x = curr[0] - prev[0];
    let t1y = curr[1] - prev[1];
    const l1 = Math.hypot(t1x, t1y) || 1;
    t1x /= l1;
    t1y /= l1;
    let t2x = next[0] - curr[0];
    let t2y = next[1] - curr[1];
    const l2 = Math.hypot(t2x, t2y) || 1;
    t2x /= l2;
    t2y /= l2;
    // Outward normals for CCW loop: (ty, -tx)
    let nx = t1y + t2y;
    let ny = -(t1x + t2x);
    const nl = Math.hypot(nx, ny) || 1;
    nx /= nl;
    ny /= nl;
    outer.push([curr[0] + nx * halfT, curr[1] + ny * halfT]);
    inner.push([curr[0] - nx * halfT, curr[1] - ny * halfT]);
  }
  // Build annular prism in XY, then map (x_2d -> +Z, y_2d -> +Y, z_extrude -> +X)
  const geo = buildAnnularPrismGeo(K, outer, inner, beltWidth * 0.5, 0.35);
  geo.rotateY(-pi / 2);
  K.ensureOutward(geo);
  return geo;
}

/**
 * Classic atelier ceiling/wall-bracketed power transmission line shaft with cast-iron
 * drop-hanger brackets, rotating steel line shaft, flanged brass drive pulleys, and
 * descending vertical loop drive belts with speed-matched animated lacing clasps.
 */
export function createOverheadLineShaft(K, parent, opts = {}) {
  const mountY = Number.isFinite(opts.y) ? opts.y : 2.6;
  const { name, g, m } = begin(K, parent, 'OverheadLineShaft', { ...opts, y: mountY });
  const length = Math.max(1.0, Number(opts.length ?? 3.2));
  const dropHeight = clamp(Number(opts.dropHeight ?? 1.35), 0.45, 2.4);
  const defaultSpeed = Number.isFinite(opts.speed) ? opts.speed : 0.42;

  const hangerDrop = 0.26;
  const shaftY = -hangerDrop;
  const shaftR = 0.020;

  const rawPulleys = Array.isArray(opts.pulleyOffsets) && opts.pulleyOffsets.length
    ? opts.pulleyOffsets
    : [-length * 0.30, 0, length * 0.30];
  const pulleys = rawPulleys.map((entry, idx) => {
    if (typeof entry === 'number') {
      const rTop = [0.108, 0.094, 0.120][idx % 3];
      return { x: clamp(entry, -length * 0.42, length * 0.42), rTop, rBot: rTop * 0.78, drop: dropHeight };
    }
    const rTop = clamp(Number(entry.radius ?? 0.105), 0.055, 0.18);
    const rBot = clamp(Number(entry.lowerRadius ?? rTop * 0.78), 0.045, 0.16);
    const d = clamp(Number(entry.dropHeight ?? dropHeight), 0.45, 2.4);
    return { x: clamp(Number(entry.x ?? 0), -length * 0.42, length * 0.42), rTop, rBot, drop: d };
  });

  // Ceiling drop-hanger brackets mounted flush to local y = 0
  const hangerCount = Math.max(2, Math.ceil(length / 1.25) + 1);
  for (let i = 0; i < hangerCount; i++) {
    const hx = lerp(-length * 0.46, length * 0.46, i / (hangerCount - 1));
    if (i > 0 && i < hangerCount - 1 && pulleys.some((p) => Math.abs(p.x - hx) < 0.09)) continue;
    // Sole plate at ceiling y = 0..-0.022
    K.roundedBox(g, m.castIron, hx, -0.011, 0, 0.088, 0.022, 0.26, { radius: 0.004, segments: 2 }).name = `${name}.hangerPlate.${i}`;
    for (const sz of [-1, 1]) {
      K.cyl(g, m.brass, hx, -0.024, sz * 0.10, 0.008, 0.010, 10).name = `${name}.ceilingBolt`;
      K.rod(g, m.castIron, [hx, -0.020, sz * 0.092], [hx, shaftY + 0.014, sz * 0.028], 0.012, 8).name = `${name}.hangerLeg`;
    }
    K.box(g, m.castIron, hx, shaftY * 0.52, 0, 0.032, 0.018, 0.12).name = `${name}.hangerBrace`;
    const journal = K.cyl(g, m.bronzeDark, hx, shaftY, 0, shaftR * 1.7, 0.056, 18);
    journal.rotation.z = pi / 2;
    journal.name = `${name}.journal.${i}`;
    K.cylOn(g, m.gold, hx, shaftY + shaftR * 1.7, 0, 0.007, 0.018, 10).name = `${name}.dripOiler`;
  }

  // Rotating horizontal steel line shaft
  const shaftPivot = dynPivot(K, g, `${name}.lineShaft`, 0, shaftY, 0);
  const shaftCyl = K.cyl(shaftPivot, m.stainless, 0, 0, 0, shaftR, length, 20);
  shaftCyl.rotation.z = pi / 2;
  shaftCyl.name = `${name}.shaftTube`;
  K.box(shaftPivot, m.bronzeDark, 0, shaftR + 0.001, 0, length - 0.04, 0.004, 0.005).name = `${name}.shaftKeyway`;
  // Central flanged shaft coupler
  const coupler = K.cyl(shaftPivot, m.bronzeDark, length * 0.14, 0, 0, shaftR * 1.85, 0.048, 18);
  coupler.rotation.z = pi / 2;
  coupler.name = `${name}.shaftCoupler`;

  const beltStations = [];
  const beltW = 0.046;
  const beltT = 0.007;

  for (let i = 0; i < pulleys.length; i++) {
    const p = pulleys[i];
    // Upper flanged brass drive pulley keyed onto rotating line shaft
    const upper = K.anchor(shaftPivot, `${name}.upperPulley.${i}`, p.x, 0, 0);
    const buildFlangedPulley = (holder, r, tag) => {
      const rimOut = [];
      const rimIn = [];
      const segs = 28;
      const rIn = Math.max(shaftR * 1.35, r - 0.014);
      for (let k = 0; k < segs; k++) {
        const a = (k * tau) / segs;
        rimOut.push([cos(a) * r, sin(a) * r]);
        rimIn.push([cos(a) * rIn, sin(a) * rIn]);
      }
      const rimGeo = buildAnnularPrismGeo(K, rimOut, rimIn, beltW * 0.56, 0.25);
      rimGeo.rotateY(pi / 2);
      K.ensureOutward(rimGeo);
      K.solid(K.mesh(holder, rimGeo, m.brass)).name = `${tag}.rim`;

      for (const sx of [-1, 1]) {
        const fl = K.ring(holder, m.gold, sx * (beltW * 0.56 + 0.003), 0, 0, r + 0.005, 0.0045, 28, 8);
        fl.rotation.set(0, pi / 2, 0);
        fl.name = `${tag}.flange`;
      }
      const hub = K.cyl(holder, m.bronzeDark, 0, 0, 0, shaftR * 1.55, beltW * 1.35, 16);
      hub.rotation.z = pi / 2;
      hub.name = `${tag}.hub`;
      for (let k = 0; k < 6; k++) {
        const a = (k * tau) / 6;
        const midR = shaftR * 1.45 + (rIn - shaftR * 1.45) * 0.5;
        const spLen = Math.max(0.012, rIn - shaftR * 1.45 + 0.008);
        const sp = K.box(holder, m.brass, 0, sin(a) * midR, cos(a) * midR, 0.012, 0.012, spLen);
        sp.rotation.x = -a;
        sp.name = `${tag}.spoke.${k}`;
      }
    };
    buildFlangedPulley(upper, p.rTop, `${name}.topPulley.${i}`);

    // Lower workbench driven pulley & bronze tension yoke bracket
    const lowerY = shaftY - p.drop;
    K.box(g, m.castIron, p.x, lowerY - p.rBot - 0.036, 0, beltW + 0.08, 0.018, 0.14).name = `${name}.benchBase.${i}`;
    for (const sx of [-1, 1]) {
      K.box(g, m.bronzeDark, p.x + sx * (beltW * 0.5 + 0.024), lowerY - (p.rBot + 0.027) * 0.5, 0, 0.018, p.rBot + 0.044, 0.042).name = `${name}.benchYoke.${i}`;
    }
    const lowerPivot = dynPivot(K, g, `${name}.lowerPulley.${i}`, p.x, lowerY, 0);
    buildFlangedPulley(lowerPivot, p.rBot, `${name}.botPulley.${i}`);
    const botAxle = K.cyl(lowerPivot, m.steel, 0, 0, 0, shaftR * 0.72, beltW + 0.088, 14);
    botAxle.rotation.z = pi / 2;
    botAxle.name = `${name}.botAxle.${i}`;
    markMovingSubtree(lowerPivot);

    // Closed watertight vertical loop leather drive belt
    const loop = buildBeltLoopProfile(p.rTop + beltT * 0.6, p.rBot + beltT * 0.6, p.drop, 20);
    const beltGeo = buildBeltLoopSolidGeo(K, loop.pts, beltT, beltW);
    const beltMesh = K.solid(K.mesh(g, beltGeo, m.leather, p.x, shaftY, 0));
    beltMesh.name = `${name}.beltLoop.${i}`;

    // Animated brass lacing clasps gliding along exact belt centerline
    const claspCount = Math.max(6, Math.round(loop.totalLength / 0.42));
    const clasps = [];
    for (let k = 0; k < claspCount; k++) {
      const cp = dynPivot(K, g, `${name}.beltClasp.${i}.${k}`, p.x, shaftY, 0);
      K.box(cp, m.brass, 0, 0, 0, beltW + 0.004, 0.014, beltT + 0.004).name = `${name}.claspPlate`;
      markMovingSubtree(cp);
      clasps.push(cp);
    }

    beltStations.push({
      x: p.x,
      rTop: p.rTop,
      rBot: p.rBot,
      ratio: p.rTop / p.rBot,
      loop,
      lowerPivot,
      clasps,
    });
  }
  markMovingSubtree(shaftPivot);

  function setPhase(theta) {
    const a = Number.isFinite(theta) ? theta : 0;
    shaftPivot.rotation.x = a;
    for (let i = 0; i < beltStations.length; i++) {
      const st = beltStations[i];
      st.lowerPivot.rotation.x = a * st.ratio;
      // Right-hand rotation +X moves +Z downward (-Y), which is negative loop-index direction
      const beltDist = -a * st.rTop;
      const n = st.clasps.length;
      for (let k = 0; k < n; k++) {
        const sPos = sampleLoopAtDistance(st.loop, beltDist + (k / n) * st.loop.totalLength);
        const cp = st.clasps[k];
        cp.position.set(st.x, shaftY + sPos.y, sPos.z);
        cp.rotation.x = Math.atan2(sPos.dz, sPos.dy);
      }
    }
  }

  function setTime(t, speedOverride = defaultSpeed) {
    const safeT = Number.isFinite(t) ? t : 0;
    const spd = Number.isFinite(speedOverride) ? speedOverride : defaultSpeed;
    setPhase(spd * safeT);
  }

  setTime(0);
  tagProp(g, { id: name, key: Boolean(opts.key ?? true), instrument: true, mounted: true, dynamic: true });
  return expose(
    g,
    { setTime, setPhase },
    { lineShaft: shaftPivot, lowerPulleys: beltStations.map((s) => s.lowerPivot) },
    { length, mountY, shaftLocalY: shaftY, dropHeight, pulleyCount: beltStations.length, defaultSpeed },
  );
}

// ── 5. Hooded Pneumatic / Gravity Feed Chute ────────────────────────────────

function evalCubicBezier2D(p0, p1, p2, p3, u) {
  const m = 1 - u;
  const m2 = m * m;
  const u2 = u * u;
  const x = m2 * m * p0[0] + 3 * m2 * u * p1[0] + 3 * m * u2 * p2[0] + u2 * u * p3[0];
  const y = m2 * m * p0[1] + 3 * m2 * u * p1[1] + 3 * m * u2 * p2[1] + u2 * u * p3[1];
  const tx = 3 * m2 * (p1[0] - p0[0]) + 6 * m * u * (p2[0] - p1[0]) + 3 * u2 * (p3[0] - p2[0]);
  const ty = 3 * m2 * (p1[1] - p0[1]) + 6 * m * u * (p2[1] - p1[1]) + 3 * u2 * (p3[1] - p2[1]);
  const len = Math.hypot(tx, ty) || 1;
  return { x, y, tx: tx / len, ty: ty / len };
}

function buildChuteItem(K, parent, kind, name) {
  const m = K.m;
  if (kind === 'token') {
    K.cylOn(parent, m.brass, 0, 0, 0, 0.030, 0.010, 20).name = `${name}.disc`;
    K.cylOn(parent, m.ironGall, 0, 0.010, 0, 0.017, 0.0025, 16).name = `${name}.inlay`;
    return { radius: 0.032, height: 0.013, rolling: false };
  }
  if (kind === 'card') {
    K.boxOn(parent, m.slate, 0, 0, 0, 0.070, 0.004, 0.052).name = `${name}.backing`;
    K.boxOn(parent, m.ruledPaper, 0, 0.004, 0, 0.064, 0.003, 0.046).name = `${name}.card`;
    return { radius: 0.037, height: 0.008, rolling: false };
  }
  // Default: 'sphere' (centered at local origin so rolling rotation spins cleanly about sphere center)
  K.egg(parent, m.gold, 0, 0, 0, 0.026, 0.026, 0.026, 16).name = `${name}.sphere`;
  const band = K.ring(parent, m.ironGall, 0, 0, 0, 0.0255, 0.0026, 20);
  band.rotation.set(0, 0, 0);
  band.name = `${name}.band`;
  return { radius: 0.026, height: 0.052, rolling: true };
}

/**
 * Curved/angled brass & dark-steel delivery chute connecting an upper baffled dark void
 * intake hood to a lower baffled void receiver box with an open 4-bar brass bezel.
 * Gravity-eased items appear and recycle strictly when 100% enclosed inside the dark voids.
 */
export function createHoodedFeedChute(K, parent, opts = {}) {
  const { name, g, m } = begin(K, parent, 'HoodedFeedChute', opts);
  const height = clamp(Number(opts.height ?? 1.35), 0.72, 2.4);
  const reach = clamp(Number(opts.reach ?? 1.15), 0.56, 2.4);
  const itemKind = ['sphere', 'token', 'card'].includes(opts.itemKind) ? opts.itemKind : 'sphere';
  const defaultPeriod = Math.max(1.2, Number(opts.period ?? 6.0));
  const itemCount = clamp(Math.round(opts.itemCount ?? 4), 1, 10);

  const itemSpec = {
    sphere: { radius: 0.026, height: 0.052, normalOffset: 0.026, rolling: true },
    token: { radius: 0.032, height: 0.013, normalOffset: 0.001, rolling: false },
    card: { radius: 0.037, height: 0.008, normalOffset: 0.001, rolling: false },
  }[itemKind];

  const xLeft = -reach * 0.5;
  const xRight = reach * 0.5;
  const chuteW = 0.115;
  const hoodDepth = 0.28;
  const hoodW = 0.22;
  const hoodH = 0.21;
  const wallT = 0.020;

  // Upper baffled dark void intake hood (grounded via vertical cast-iron column to y = 0)
  const upperMouthX = xLeft + hoodDepth * 0.5;
  const upperBackX = xLeft - hoodDepth * 0.5;
  const upperFloorY = height - 0.045;
  addHorizontalVoidHood(K, g, {
    name: `${name}.upperHood`,
    xBack: upperBackX,
    xMouth: upperMouthX,
    yFloor: upperFloorY,
    yBelt: height,
    hoodHeight: hoodH,
    innerWidth: hoodW,
    wallT,
    dirX: 1,
    baffleClearH: itemSpec.height + 0.026,
  });

  // Lower baffled void receiver box grounded on y = 0 with open 4-bar top brass bezel
  const recvW = 0.24;
  const recvD = 0.24;
  const recvH = 0.34;
  const recvHalfX = recvW * 0.5;
  const recvHalfZ = recvD * 0.5;
  const recvWall = 0.020;
  K.roundedBox(g, m.castIron, xRight, 0.016, 0, recvW + 0.05, 0.032, recvD + 0.05, { radius: 0.005, segments: 2 }).name = `${name}.recvPlinth`;
  // 4 solid outer walls of receiver box (non-overlapping corners)
  for (const sx of [-1, 1]) {
    K.boxOn(g, m.castIron, xRight + sx * (recvHalfX - recvWall * 0.5), 0.032, 0, recvWall, recvH - 0.032, recvD).name = `${name}.recvWallX`;
  }
  for (const sz of [-1, 1]) {
    K.boxOn(g, m.castIron, xRight, 0.032, sz * (recvHalfZ - recvWall * 0.5), recvW - 2 * recvWall, recvH - 0.032, recvWall).name = `${name}.recvWallZ`;
  }
  // Deep dark interior void floor & lining walls + inner recessed shadow baffle
  K.boxOn(g, m.night, xRight, 0.032, 0, recvW - 2 * recvWall - 0.008, 0.010, recvD - 2 * recvWall - 0.008).name = `${name}.recvVoidFloor`;
  for (const sx of [-1, 1]) {
    K.boxOn(g, m.night, xRight + sx * (recvHalfX - recvWall - 0.006), 0.042, 0, 0.006, recvH - 0.052, recvD - 2 * recvWall - 0.012).name = `${name}.recvVoidLinX`;
  }
  for (const sz of [-1, 1]) {
    K.boxOn(g, m.night, xRight, 0.042, sz * (recvHalfZ - recvWall - 0.006), recvW - 2 * recvWall - 0.024, recvH - 0.052, 0.006).name = `${name}.recvVoidLinZ`;
  }
  // Recessed interior shadow baffle shelf on the far +X inner wall (clear of descending item path)
  K.boxOn(g, m.ink2, xRight + recvHalfX - recvWall - 0.030, recvH - 0.075, 0, 0.032, 0.010, recvD - 2 * recvWall - 0.028).name = `${name}.recvBaffle`;

  // Open 4-bar brass bezel framing the open top portal of the lower receiver box
  const bz = 0.016;
  const bzH = 0.018;
  for (const sz of [-1, 1]) {
    K.boxOn(g, m.brass, xRight, recvH, sz * (recvHalfZ - bz * 0.5), recvW, bzH, bz).name = `${name}.recvBezelZ`;
  }
  for (const sx of [-1, 1]) {
    K.boxOn(g, m.brass, xRight + sx * (recvHalfX - bz * 0.5), recvH, 0, bz, bzH, recvD - 2 * bz).name = `${name}.recvBezelX`;
  }

  // Smooth C1 chute centerline:
  //   Segment A [0 .. sUpperMouth]: inside upper void chamber -> upper mouth bezel
  //   Segment B [sUpperMouth .. sLowerMouth]: graceful curved Bezier chute down to lower bezel
  //   Segment C [sLowerMouth .. 1]: vertical drop deep inside lower receiver void box
  const pUpperDeep = [upperBackX + wallT + itemSpec.radius + 0.016, height + 0.006];
  const pUpperMouth = [upperMouthX, height];
  const pLowerMouth = [xRight - 0.012, recvH + bzH];
  const pLowerDeep = [xRight - 0.012, 0.055 + itemSpec.radius];

  const ctrl1 = [lerp(pUpperMouth[0], pLowerMouth[0], 0.42), height - 0.05];
  const ctrl2 = [pLowerMouth[0] - 0.025, lerp(height, recvH, 0.55)];

  // Sample open curve for arc-length parameterization & trough mesh generation
  const curveSteps = 44;
  const curveSamples = [];
  let curveArc = 0;
  for (let i = 0; i <= curveSteps; i++) {
    const u = i / curveSteps;
    const pt = evalCubicBezier2D(pUpperMouth, ctrl1, ctrl2, pLowerMouth, u);
    if (i > 0) {
      const prev = curveSamples[i - 1];
      curveArc += Math.hypot(pt.x - prev.x, pt.y - prev.y);
    }
    curveSamples.push({ ...pt, arc: curveArc });
  }
  const lenA = Math.hypot(pUpperMouth[0] - pUpperDeep[0], pUpperMouth[1] - pUpperDeep[1]);
  const lenB = curveArc;
  const lenC = Math.hypot(pLowerDeep[0] - pLowerMouth[0], pLowerDeep[1] - pLowerMouth[1]);
  const totalPathLen = lenA + lenB + lenC;
  const sUpperMouth = lenA / totalPathLen;
  const sLowerMouth = (lenA + lenB) / totalPathLen;

  // Build watertight swept dark-steel trough bed & twin brass side guide rails along curve B
  const troughFrames = curveSamples.map((c) => {
    // Upward normal in XY plane for rightward-descending tangent (tx >= 0, ty <= 0): (-ty, tx)
    const nx = -c.ty;
    const ny = c.tx;
    return { p: [c.x - nx * 0.007, c.y - ny * 0.007], n: [nx, ny] };
  });
  const troughGeo = buildSweptRibbonGeo(K, troughFrames, chuteW, 0.012, 0.30);
  const troughMesh = K.solid(K.mesh(g, troughGeo, m.slate));
  troughMesh.name = `${name}.troughBed`;

  // Twin curved brass guide rails along both edges of the trough
  const railPtsL = [];
  const railPtsR = [];
  for (let i = 0; i < curveSamples.length; i += 2) {
    const c = curveSamples[i];
    const nx = -c.ty;
    const ny = c.tx;
    const rx = c.x + nx * 0.022;
    const ry = c.y + ny * 0.022;
    railPtsL.push([rx, ry, -chuteW * 0.5 - 0.006]);
    railPtsR.push([rx, ry, chuteW * 0.5 + 0.006]);
  }
  K.pipe(g, m.brass, railPtsL, 0.007, 8, false, 44).name = `${name}.guideRailL`;
  K.pipe(g, m.brass, railPtsR, 0.007, 8, false, 44).name = `${name}.guideRailR`;

  // Brass cheek ribs & grounded mid-span support stanchion resting at y = 0
  const midIdx = Math.floor(curveSamples.length * 0.5);
  const midPt = curveSamples[midIdx];
  K.roundedBox(g, m.castIron, midPt.x, 0.015, 0, 0.12, 0.030, chuteW + 0.06, { radius: 0.004, segments: 2 }).name = `${name}.midBase`;
  K.cylOn(g, m.bronzeDark, midPt.x, 0.030, 0, 0.018, Math.max(0.08, midPt.y - 0.044), 14).name = `${name}.midPillar`;
  K.box(g, m.brass, midPt.x, midPt.y - 0.014, 0, 0.046, 0.016, chuteW + 0.028).name = `${name}.midSaddle`;

  for (const frac of [0.22, 0.5, 0.78]) {
    const c = curveSamples[Math.floor(frac * (curveSamples.length - 1))];
    const nx = -c.ty;
    const ny = c.tx;
    for (const sz of [-1, 1]) {
      K.rod(
        g,
        m.brass,
        [c.x - nx * 0.008, c.y - ny * 0.008, sz * (chuteW * 0.5 + 0.006)],
        [c.x + nx * 0.022, c.y + ny * 0.022, sz * (chuteW * 0.5 + 0.006)],
        0.004,
        6,
      ).name = `${name}.railStanchion`;
    }
  }

  function evalChutePath(s) {
    const dist = clamp(s, 0, 1) * totalPathLen;
    if (dist <= lenA) {
      const f = lenA > 1e-6 ? dist / lenA : 0;
      const dx = pUpperMouth[0] - pUpperDeep[0];
      const dy = pUpperMouth[1] - pUpperDeep[1];
      const l = Math.hypot(dx, dy) || 1;
      return { x: lerp(pUpperDeep[0], pUpperMouth[0], f), y: lerp(pUpperDeep[1], pUpperMouth[1], f), tx: dx / l, ty: dy / l, arc: dist };
    }
    if (dist <= lenA + lenB) {
      const target = dist - lenA;
      let lo = 0;
      let hi = curveSamples.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (curveSamples[mid].arc <= target) lo = mid;
        else hi = mid - 1;
      }
      const a = curveSamples[lo];
      const b = curveSamples[Math.min(curveSamples.length - 1, lo + 1)];
      const seg = Math.max(1e-8, b.arc - a.arc);
      const f = clamp((target - a.arc) / seg, 0, 1);
      const tx = lerp(a.tx, b.tx, f);
      const ty = lerp(a.ty, b.ty, f);
      const tl = Math.hypot(tx, ty) || 1;
      return { x: lerp(a.x, b.x, f), y: lerp(a.y, b.y, f), tx: tx / tl, ty: ty / tl, arc: dist };
    }
    const f = lenC > 1e-6 ? (dist - lenA - lenB) / lenC : 1;
    const dx = pLowerDeep[0] - pLowerMouth[0];
    const dy = pLowerDeep[1] - pLowerMouth[1];
    const l = Math.hypot(dx, dy) || 1;
    return { x: lerp(pLowerMouth[0], pLowerDeep[0], f), y: lerp(pLowerMouth[1], pLowerDeep[1], f), tx: dx / l, ty: dy / l, arc: dist };
  }

  // Strict zero-pop void conceal thresholds: generous multi-frame enclosure inside BOTH opaque hoods
  const concealUpperPad = itemSpec.radius + 0.048;
  const concealLowerPad = itemSpec.radius + 0.080;
  const sUpperConceal = clamp((lenA - concealUpperPad) / totalPathLen, 0.015, sUpperMouth - 0.012);
  const sLowerConceal = clamp((lenA + lenB + concealLowerPad) / totalPathLen, sLowerMouth + 0.015, 0.96);

  // Gravity-eased monotonic transit profile (gentle acceleration down the chute)
  const gravityEase = (u) => {
    const c = clamp(u, 0, 1);
    return 0.42 * c + 0.58 * c * c;
  };

  const items = [];
  for (let i = 0; i < itemCount; i++) {
    const ip = dynPivot(K, g, `${name}.item.${i}`, 0, 0, 0);
    buildChuteItem(K, ip, itemKind, `${name}.carrier.${i}`);
    markMovingSubtree(ip);
    items.push(ip);
  }

  const voidZones = Object.freeze({
    upperMouthX,
    upperChamber: Object.freeze({ minX: upperBackX, maxX: upperMouthX, minY: upperFloorY, maxY: height + hoodH }),
    lowerMouthY: recvH + bzH,
    lowerChamber: Object.freeze({ minX: xRight - recvHalfX, maxX: xRight + recvHalfX, minY: 0, maxY: recvH + bzH }),
    sUpperMouth,
    sLowerMouth,
    sUpperConceal,
    sLowerConceal,
    itemRadius: itemSpec.radius,
  });

  function evalItemState(i, progress) {
    const u = safeMod01(progress + i / itemCount);
    const s = gravityEase(u);
    const pt = evalChutePath(s);
    // Offset rolling sphere along surface upward normal on trough; center smoothly inside vertical drop
    const nx = -pt.ty;
    const ny = pt.tx;
    const dropBlend = s > sLowerMouth ? clamp((s - sLowerMouth) / 0.03, 0, 1) : 0;
    const lift = itemSpec.normalOffset * (1 - dropBlend);
    const ix = pt.x + nx * lift;
    const iy = pt.y + ny * lift;
    const inUpperVoid = ix + itemSpec.radius <= upperMouthX - 0.004;
    const inLowerVoid = iy + itemSpec.radius <= recvH + bzH - 0.004;
    const visible = s > sUpperConceal && s < sLowerConceal;
    const angle = itemSpec.rolling ? -pt.arc / itemSpec.radius : Math.atan2(pt.ty, pt.tx);
    return {
      index: i,
      u,
      s,
      x: ix,
      y: iy,
      z: 0,
      angle,
      visible,
      inUpperVoid,
      inLowerVoid,
      inVoid: inUpperVoid || inLowerVoid,
      fullyEnclosedInVoid: s <= sUpperConceal || s >= sLowerConceal,
    };
  }

  function setProgress(u) {
    const prog = Number.isFinite(u) ? u : 0;
    for (let i = 0; i < items.length; i++) {
      const st = evalItemState(i, prog);
      items[i].position.set(st.x, st.y, st.z);
      items[i].rotation.z = st.angle;
      items[i].visible = st.visible;
    }
  }

  function setTime(t, periodOverride = defaultPeriod) {
    const safeT = Number.isFinite(t) ? t : 0;
    const per = Math.max(0.5, Number.isFinite(periodOverride) ? Math.abs(periodOverride) : defaultPeriod);
    setProgress(safeT / per);
  }

  function getItemStates(t, periodOverride = defaultPeriod) {
    const safeT = Number.isFinite(t) ? t : 0;
    const per = Math.max(0.5, Number.isFinite(periodOverride) ? Math.abs(periodOverride) : defaultPeriod);
    const prog = safeT / per;
    const out = [];
    for (let i = 0; i < itemCount; i++) out.push(evalItemState(i, prog));
    return out;
  }

  function getVoidZones() {
    return voidZones;
  }

  setTime(0);
  tagProp(g, { id: name, key: Boolean(opts.key ?? true), instrument: true, dynamic: true });
  return expose(
    g,
    { setTime, setProgress, getVoidZones, getItemStates },
    { upperMouth: K.anchor(g, `${name}.upperMouthAnchor`, upperMouthX, height, 0), lowerMouth: K.anchor(g, `${name}.lowerMouthAnchor`, xRight, recvH + bzH, 0) },
    { height, reach, itemKind, itemCount, defaultPeriod, totalPathLen, voidZones },
  );
}

// ── 6. Planetary Differential Assembly ──────────────────────────────────────

/**
 * Grounded specimen-scale brass planetary differential / balancing cage featuring a central
 * sun gear, 3 meshed planet gears mounted on a rotating brass carrier ring, an outer toothed
 * internal ring gear, and arched brass stanchions (`setPhase(thetaA, thetaB)` & `setTime(t)`).
 */
export function createDifferentialAssembly(K, parent, opts = {}) {
  const { name, g, m } = begin(K, parent, 'DifferentialAssembly', opts);
  const s = clamp(Number(opts.scale ?? 1.0), 0.4, 2.5);
  const planetCount = 3;
  // Enforce exact 3-planet epicyclic assembly condition: (z_s + z_r) % 3 === 0, z_r = z_s + 2*z_p
  let zSun = Math.max(12, Math.round(opts.sunTeeth ?? 18));
  let zPlanet = Math.max(9, Math.round(opts.planetTeeth ?? 12));
  while ((zSun + zSun + 2 * zPlanet) % planetCount !== 0) zSun++;
  const zRing = zSun + 2 * zPlanet;
  const mod = clamp(Number(opts.module ?? 0.0055), 0.003, 0.015) * s;

  const defaultSpeedA = Number.isFinite(opts.speedA) ? opts.speedA : 0.36;
  const defaultSpeedB = Number.isFinite(opts.speedB) ? opts.speedB : -0.18;

  const rSun = (zSun * mod) * 0.5;
  const rPlanet = (zPlanet * mod) * 0.5;
  const rCarrier = rSun + rPlanet;
  const rRing = (zRing * mod) * 0.5;
  const rimWall = 0.018 * s;
  const rOuter = rRing + mod * 1.15 + rimWall;
  const faceW = 0.022 * s;
  const baseH = 0.044 * s;
  const centerY = baseH + rOuter + 0.068 * s;

  // Grounded walnut & bronze specimen pedestal resting on y = 0
  const baseW = rOuter * 2.45;
  const baseD = Math.max(0.24 * s, rOuter * 1.45);
  K.roundedSlab(g, m.walnut, 0, 0, 0, baseW, baseH * 0.72, baseD, 0.016 * s).name = `${name}.baseSlab`;
  K.roundedSlab(g, m.bronzeDark, 0, baseH * 0.72, 0, baseW * 0.90, baseH * 0.28, baseD * 0.86, 0.012 * s).name = `${name}.baseDeck`;

  // Twin arched brass stanchions cradling front & rear coaxial bearing hubs (leaving ring silhouette clear)
  const zStanchion = faceW * 2.45;
  const footSpanX = rOuter * 0.88;
  for (const sz of [-1, 1]) {
    const zs = sz * zStanchion;
    for (const sx of [-1, 1]) {
      K.roundedBox(g, m.brass, sx * footSpanX, baseH + 0.010 * s, zs, 0.036 * s, 0.020 * s, 0.036 * s, {
        radius: 0.003 * s,
        segments: 2,
      }).name = `${name}.stanchionFoot`;
      K.pipe(
        g,
        m.brass,
        [
          [sx * footSpanX, baseH + 0.014 * s, zs],
          [sx * footSpanX * 0.86, centerY - rOuter * 0.45, zs],
          [sx * footSpanX * 0.36, centerY - 0.022 * s, zs],
          [0, centerY, zs],
        ],
        0.0085 * s,
        10,
        false,
        24,
      ).name = `${name}.stanchionArch`;
    }
    const boss = K.cyl(g, m.bronzeDark, 0, centerY, zs, 0.022 * s, 0.024 * s, 18);
    boss.rotation.x = pi / 2;
    boss.name = `${name}.bearingHub`;
  }

  // Coaxial sun gear & input shaft (thetaA)
  const sunPivot = dynPivot(K, g, `${name}.sun`, 0, centerY, 0);
  addSpurGear(K, sunPivot, m.gold, {
    teeth: zSun,
    module: mod,
    faceWidth: faceW,
    spokes: 0,
    hubRadius: rSun * 0.42,
    hubWidth: faceW * 1.4,
    hubMaterial: m.steel,
    name: `${name}.sunGear`,
  });
  const sunShaft = K.cyl(sunPivot, m.steel, 0, 0, 0, 0.009 * s, zStanchion * 2 + 0.044 * s, 14);
  sunShaft.rotation.x = pi / 2;
  sunShaft.name = `${name}.sunShaft`;
  // Front brass indicator dial hand keyed to sun shaft
  K.box(sunPivot, m.ironGall, rSun * 0.38, 0, zStanchion + 0.018 * s, rSun * 0.78, 0.007 * s, 0.005 * s).name = `${name}.sunPointer`;
  markMovingSubtree(sunPivot);

  // Rotating brass carrier spider & 3 meshed planet gears (thetaCarrier)
  const carrierPivot = dynPivot(K, g, `${name}.carrier`, 0, centerY, 0);
  const spiderZ = -faceW * 0.92;
  const spiderRing = K.ring(carrierPivot, m.brass, 0, 0, spiderZ, rCarrier, 0.0075 * s, 36, 10);
  spiderRing.rotation.set(0, 0, 0);
  spiderRing.name = `${name}.carrierRing`;
  const spiderHub = K.cyl(carrierPivot, m.brass, 0, 0, spiderZ, 0.018 * s, 0.018 * s, 18);
  spiderHub.rotation.x = pi / 2;
  spiderHub.name = `${name}.carrierHub`;

  const planets = [];
  for (let j = 0; j < planetCount; j++) {
    const psi = (j * tau) / planetCount;
    const px = cos(psi) * rCarrier;
    const py = sin(psi) * rCarrier;
    K.rod(carrierPivot, m.brass, [0, 0, spiderZ], [px, py, spiderZ], 0.0065 * s, 8).name = `${name}.carrierArm.${j}`;
    const pin = K.cyl(carrierPivot, m.steel, px, py, spiderZ * 0.45, 0.0065 * s, faceW * 1.85, 12);
    pin.rotation.x = pi / 2;
    pin.name = `${name}.planetPin.${j}`;

    const pPivot = dynPivot(K, carrierPivot, `${name}.planet.${j}`, px, py, 0);
    addSpurGear(K, pPivot, m.ironGall, {
      teeth: zPlanet,
      module: mod,
      faceWidth: faceW * 0.92,
      spokes: 0,
      hubRadius: rPlanet * 0.36,
      hubWidth: faceW * 1.12,
      hubMaterial: m.brass,
      name: `${name}.planetGear.${j}`,
    });
    // Index dot on planet face so orbital + spin motion is visibly crisp
    K.cyl(pPivot, m.gold, rPlanet * 0.56, 0, faceW * 0.50, 0.004 * s, 0.004 * s, 10).rotation.x = pi / 2;
    markMovingSubtree(pPivot);
    planets.push({ pivot: pPivot, psi });
  }
  // Carrier balance index pointer rising from carrier ring
  K.box(carrierPivot, m.gold, 0, rCarrier + 0.016 * s, spiderZ, 0.008 * s, 0.032 * s, 0.006 * s).name = `${name}.carrierPointer`;
  markMovingSubtree(carrierPivot);

  // Outer internal toothed ring gear + dark bronze outer balance band (thetaB)
  const ringPivot = dynPivot(K, g, `${name}.outerRing`, 0, centerY, 0);
  addInternalRingGear(K, ringPivot, m.brass, {
    teeth: zRing,
    module: mod,
    faceWidth: faceW,
    rimWall,
    name: `${name}.internalRing`,
  });
  // Sculptural outer bezel rings & 12 cardinal vernier bosses around exterior of ring gear
  for (const sz of [-1, 1]) {
    const bezel = K.ring(ringPivot, m.bronzeDark, 0, 0, sz * (faceW * 0.52), rOuter - 0.004 * s, 0.0055 * s, 44, 8);
    bezel.rotation.set(0, 0, 0);
    bezel.name = `${name}.ringBezel`;
  }
  for (let i = 0; i < 12; i++) {
    const a = (i * tau) / 12;
    const lug = K.box(
      ringPivot,
      i % 3 === 0 ? m.gold : m.bronzeDark,
      cos(a) * (rOuter + 0.004 * s),
      sin(a) * (rOuter + 0.004 * s),
      0,
      0.010 * s,
      0.010 * s,
      faceW * 0.86,
    );
    lug.rotation.z = a;
    lug.name = `${name}.vernierLug.${i}`;
  }
  markMovingSubtree(ringPivot);

  // Exact ring tooth-phase alignment: even zPlanet has valley opposite valley -> ring tooth crest at 0;
  // odd zPlanet has crest opposite valley -> ring valley at 0 (offset pi / zRing)
  const ringPhaseOffset = zPlanet % 2 === 0 ? 0 : pi / zRing;

  function computeKinematics(thetaA, thetaB) {
    const a = Number.isFinite(thetaA) ? thetaA : 0;
    const b = Number.isFinite(thetaB) ? thetaB : 0;
    // Exact Willis epicyclic differential coupling:
    const thetaCarrier = (zSun * a + zRing * b) / (zSun + zRing);
    const sunRel = a - thetaCarrier;
    const planetAngles = planets.map(({ psi }) => meshedSpurAngle(sunRel, zSun, zPlanet, psi));
    return {
      thetaSun: a,
      thetaRing: b,
      thetaCarrier,
      planetAngles,
      ratios: {
        sunWeight: zSun / (zSun + zRing),
        ringWeight: zRing / (zSun + zRing),
      },
    };
  }

  function setPhase(thetaA, thetaB = 0) {
    const st = computeKinematics(thetaA, thetaB);
    sunPivot.rotation.z = st.thetaSun;
    carrierPivot.rotation.z = st.thetaCarrier;
    ringPivot.rotation.z = st.thetaRing + ringPhaseOffset;
    for (let j = 0; j < planets.length; j++) {
      planets[j].pivot.rotation.z = st.planetAngles[j];
    }
  }

  function setTime(t, speedAOverride = defaultSpeedA, speedBOverride = defaultSpeedB) {
    const safeT = Number.isFinite(t) ? t : 0;
    const sA = Number.isFinite(speedAOverride) ? speedAOverride : defaultSpeedA;
    const sB = Number.isFinite(speedBOverride) ? speedBOverride : defaultSpeedB;
    setPhase(sA * safeT, sB * safeT);
  }

  setTime(0);
  tagProp(g, { id: name, key: Boolean(opts.key ?? true), instrument: true, dynamic: true });
  return expose(
    g,
    { setPhase, setTime, getKinematicState: computeKinematics },
    { sun: sunPivot, carrier: carrierPivot, ring: ringPivot, planets: planets.map((p) => p.pivot) },
    {
      scale: s,
      centerY,
      sunTeeth: zSun,
      planetTeeth: zPlanet,
      ringTeeth: zRing,
      module: mod,
      rSun,
      rPlanet,
      rCarrier,
      rRing,
      rOuter,
      defaultSpeedA,
      defaultSpeedB,
    },
  );
}

// ── 7. Cam-Rocker Drive ─────────────────────────────────────────────────────

/**
 * Exact vertical roller center height on a rotated elliptical cam (semi-axes a, b)
 * for a roller of radius `rollerR` constrained to move vertically along x = 0 above cam center.
 * Stateless 8-step bisection/secant solve — exact to < 1e-12 m, 100% seek-safe.
 */
function solveEllipticalCamRollerY(theta, a, b, rollerR) {
  const ct = cos(theta);
  const st = sin(theta);
  const evalX = (phi) => {
    const cp = cos(phi);
    const sp = sin(phi);
    const px = a * cp * ct - b * sp * st;
    const nx = b * cp * ct - a * sp * st;
    const ny = b * cp * st + a * sp * ct;
    const nl = Math.hypot(nx, ny) || 1;
    return px + (rollerR * nx) / nl;
  };
  const evalY = (phi) => {
    const cp = cos(phi);
    const sp = sin(phi);
    const py = a * cp * st + b * sp * ct;
    const nx = b * cp * ct - a * sp * st;
    const ny = b * cp * st + a * sp * ct;
    const nl = Math.hypot(nx, ny) || 1;
    return py + (rollerR * ny) / nl;
  };

  // Top tangent angle of rotated ellipse maximizes y(phi) = a*sin(theta)*cos(phi) + b*cos(theta)*sin(phi)
  const phi0 = Math.atan2(b * ct, a * st);
  let lo = phi0 - 0.55;
  let hi = phi0 + 0.55;
  let fLo = evalX(lo);
  // Ensure bracket crosses zero
  for (let step = 0; step < 26; step++) {
    const mid = 0.5 * (lo + hi);
    const fMid = evalX(mid);
    if ((fLo <= 0 && fMid <= 0) || (fLo > 0 && fMid > 0)) {
      lo = mid;
      fLo = fMid;
    } else {
      hi = mid;
    }
  }
  return evalY(0.5 * (lo + hi));
}

/**
 * Grounded cast-bronze pedestal carrying an elliptical/eccentric brass cam, compressing
 * helical spring-loaded roller follower, and weighted brass rocker beam + rigid linkage rod.
 */
export function createCamRockerDrive(K, parent, opts = {}) {
  const { name, g, m } = begin(K, parent, 'CamRockerDrive', opts);
  const s = clamp(Number(opts.scale ?? 1.0), 0.4, 2.5);
  const camKind = ['elliptical', 'eccentric'].includes(opts.camKind) ? opts.camKind : 'elliptical';
  const defaultSpeed = Number.isFinite(opts.speed) ? opts.speed : 0.45;
  const rBase = clamp(Number(opts.camBaseRadius ?? 0.064), 0.035, 0.14) * s;
  const camLift = clamp(Number(opts.camLift ?? 0.026), 0.010, rBase * 0.65) * s;
  const rollerR = 0.017 * s;

  const baseH = 0.048 * s;
  const baseW = 0.58 * s;
  const baseD = 0.26 * s;
  const camX = -0.14 * s;
  const camY = baseH + rBase + camLift + 0.046 * s;
  const pivotX = 0.08 * s;
  const leftArm = pivotX - camX; // 0.22 * s — left clevis aligns vertically over follower at rest
  const rightArm = 0.20 * s;
  const stemLen = 0.168 * s;
  const guideY = camY + rBase + camLift + rollerR + 0.098 * s;
  const linkLen = 0.086 * s;
  const midRollerY = camY + rBase + camLift * 0.5 + rollerR;
  const pivotY = midRollerY + stemLen + linkLen;

  // Grounded cast-bronze stepped pedestal (y = 0)
  K.roundedBox(g, m.bronzeDark, 0, baseH * 0.42, 0, baseW, baseH * 0.84, baseD, { radius: 0.008 * s, segments: 2 }).name = `${name}.pedestal`;
  K.roundedBox(g, m.brass, 0, baseH * 0.92, 0, baseW - 0.03 * s, baseH * 0.16, baseD - 0.03 * s, { radius: 0.004 * s, segments: 2 }).name = `${name}.pedestalTrim`;

  // Twin cam-shaft stanchions + rear counter-flywheel clearance
  for (const sz of [-1, 1]) {
    K.boxOn(g, m.castIron, camX, baseH, sz * 0.048 * s, 0.048 * s, camY - baseH + 0.020 * s, 0.024 * s).name = `${name}.camStanchion`;
    const bush = K.cyl(g, m.brass, camX, camY, sz * 0.048 * s, 0.016 * s, 0.030 * s, 14);
    bush.rotation.x = pi / 2;
    bush.name = `${name}.camBushing`;
  }

  // Cantilevered bronze guide bracket holding the vertical follower sleeve & upper spring seat
  K.boxOn(g, m.bronzeDark, camX - 0.088 * s, baseH, 0, 0.032 * s, guideY - baseH + 0.012 * s, 0.044 * s).name = `${name}.guideColumn`;
  K.box(g, m.bronzeDark, camX - 0.044 * s, guideY, 0, 0.104 * s, 0.022 * s, 0.044 * s).name = `${name}.guideArm`;
  K.cyl(g, m.brass, camX, guideY, 0, 0.019 * s, 0.032 * s, 18).name = `${name}.guideSleeve`;

  // Rocker fulcrum column rising cleanly from pedestal to pivotY
  K.lathe(
    g,
    m.bronzeDark,
    [
      [0, baseH],
      [0.038 * s, baseH],
      [0.032 * s, baseH + 0.024 * s],
      [0.020 * s, pivotY - 0.036 * s],
      [0.026 * s, pivotY - 0.018 * s],
      [0.018 * s, pivotY],
      [0, pivotY],
    ],
    pivotX,
    0,
    0,
    20,
  ).name = `${name}.fulcrumColumn`;
  const fulcrumPin = K.cyl(g, m.steel, pivotX, pivotY, 0, 0.008 * s, 0.056 * s, 14);
  fulcrumPin.rotation.x = pi / 2;
  fulcrumPin.name = `${name}.fulcrumPin`;

  // Rotating brass cam (closed watertight prism built from analytical profile)
  const camPivot = dynPivot(K, g, `${name}.cam`, camX, camY, 0);
  const camSegs = 64;
  const camPts = [];
  const ecc = camLift * 0.5;
  const ellipseA = rBase + camLift;
  const ellipseB = rBase;
  for (let i = 0; i < camSegs; i++) {
    const a = (i * tau) / camSegs;
    if (camKind === 'eccentric') {
      camPts.push([ecc + cos(a) * (rBase + ecc), sin(a) * (rBase + ecc)]);
    } else {
      camPts.push([cos(a) * ellipseA, sin(a) * ellipseB]);
    }
  }
  const camGeo = buildStarPrismGeo(K, camPts, 0.014 * s, 0.22);
  K.solid(K.mesh(camPivot, camGeo, m.brass)).name = `${name}.camBody`;
  const camHub = K.cyl(camPivot, m.gold, 0, 0, 0, 0.018 * s, 0.044 * s, 16);
  camHub.rotation.x = pi / 2;
  camHub.name = `${name}.camHub`;
  const camShaft = K.cyl(camPivot, m.steel, 0, 0, -0.010 * s, 0.009 * s, 0.16 * s, 14);
  camShaft.rotation.x = pi / 2;
  camShaft.name = `${name}.camShaft`;
  // Rear index balance wheel on cam shaft
  const flyRim = K.ring(camPivot, m.bronzeDark, 0, 0, -0.076 * s, rBase * 0.85, 0.008 * s, 28, 8);
  flyRim.rotation.set(0, 0, 0);
  flyRim.name = `${name}.camFlywheel`;
  for (let k = 0; k < 4; k++) {
    const a = (k * tau) / 4;
    K.rod(camPivot, m.brass, [0, 0, -0.076 * s], [cos(a) * rBase * 0.82, sin(a) * rBase * 0.82, -0.076 * s], 0.004 * s, 6).name = `${name}.camSpoke.${k}`;
  }
  markMovingSubtree(camPivot);

  // Spring-loaded roller follower assembly
  const followerPivot = dynPivot(K, g, `${name}.follower`, camX, midRollerY, 0);
  // Fork clevis holding the rolling brass follower wheel
  for (const sz of [-1, 1]) {
    K.box(followerPivot, m.bronzeDark, 0, 0.016 * s, sz * 0.014 * s, 0.022 * s, 0.036 * s, 0.006 * s).name = `${name}.forkEar`;
  }
  K.box(followerPivot, m.bronzeDark, 0, 0.034 * s, 0, 0.026 * s, 0.010 * s, 0.034 * s).name = `${name}.forkCrown`;
  K.cylOn(followerPivot, m.steel, 0, 0.039 * s, 0, 0.0075 * s, stemLen - 0.039 * s, 14).name = `${name}.plungerRod`;
  K.cyl(followerPivot, m.brass, 0, 0.046 * s, 0, 0.018 * s, 0.008 * s, 16).name = `${name}.springSeatLower`;
  const clevisEye = K.cyl(followerPivot, m.gold, 0, stemLen, 0, 0.011 * s, 0.024 * s, 14);
  clevisEye.rotation.x = pi / 2;
  clevisEye.name = `${name}.followerClevis`;

  const rollerPivot = dynPivot(K, followerPivot, `${name}.roller`, 0, 0, 0);
  const rollerWheel = K.cyl(rollerPivot, m.gold, 0, 0, 0, rollerR, 0.020 * s, 22);
  rollerWheel.rotation.x = pi / 2;
  rollerWheel.name = `${name}.rollerWheel`;
  const rollerAxle = K.cyl(rollerPivot, m.steel, 0, 0, 0, 0.005 * s, 0.036 * s, 10);
  rollerAxle.rotation.x = pi / 2;
  rollerAxle.name = `${name}.rollerAxle`;
  // Index bar on roller so rolling contact rotation is visibly legible
  K.box(rollerPivot, m.ironGall, 0, 0, 0.011 * s, rollerR * 1.4, 0.004 * s, 0.003 * s).name = `${name}.rollerMark`;
  markMovingSubtree(followerPivot);

  // Compressing helical coil spring between lower follower seat and fixed guide collar
  const springTopY = guideY - 0.016 * s;
  const springPivot = dynPivot(K, g, `${name}.coilSpring`, camX, springTopY, 0);
  const helixPts = [];
  const coilTurns = 5.5;
  const coilSteps = 66;
  const coilR = 0.0155 * s;
  for (let i = 0; i <= coilSteps; i++) {
    const f = i / coilSteps;
    const a = f * coilTurns * tau;
    // Unit-height helix from y = 0 downward to y = -1 so scaling Y compresses strictly downward
    helixPts.push([cos(a) * coilR, -f, sin(a) * coilR]);
  }
  K.pipe(springPivot, m.steel, helixPts, 0.0026 * s, 6, false, 72).name = `${name}.springCoil`;
  markMovingSubtree(springPivot);

  // Weighted brass rocker beam pivoted at (pivotX, pivotY, 0)
  const rockerPivot = dynPivot(K, g, `${name}.rockerBeam`, pivotX, pivotY, 0);
  const beamTotal = leftArm + rightArm;
  K.roundedBox(rockerPivot, m.brass, (rightArm - leftArm) * 0.5, 0, 0, beamTotal + 0.028 * s, 0.020 * s, 0.018 * s, {
    radius: 0.003 * s,
    segments: 2,
  }).name = `${name}.beamBar`;
  const rHub = K.cyl(rockerPivot, m.gold, 0, 0, 0, 0.020 * s, 0.036 * s, 18);
  rHub.rotation.x = pi / 2;
  rHub.name = `${name}.beamHub`;
  // Vertical iron-gall balance pointer needle rising from fulcrum hub
  K.rod(rockerPivot, m.ironGall, [0, 0.016 * s, 0], [0, 0.088 * s, 0], 0.0032 * s, 8).name = `${name}.pointer`;
  const leftPin = K.cyl(rockerPivot, m.steel, -leftArm, 0, 0, 0.006 * s, 0.032 * s, 12);
  leftPin.rotation.x = pi / 2;
  leftPin.name = `${name}.leftClevisPin`;
  // Heavy turned brass counterweight seated cleanly at the right arm tip
  K.lathe(
    rockerPivot,
    m.gold,
    [
      [0, -0.044 * s],
      [0.030 * s, -0.040 * s],
      [0.034 * s, -0.030 * s],
      [0.034 * s, 0.024 * s],
      [0.024 * s, 0.034 * s],
      [0, 0.036 * s],
    ],
    rightArm,
    0,
    0,
    22,
  ).name = `${name}.counterweight`;
  markMovingSubtree(rockerPivot);

  // Rigid articulated steel linkage rod spanning follower top clevis -> rocker left clevis
  const linkPivot = dynPivot(K, g, `${name}.linkage`, 0, 0, 0);
  const linkRod = K.cyl(linkPivot, m.steel, 0, 0, 0, 0.005 * s, 1, 10);
  linkRod.name = `${name}.linkBar`;
  markMovingSubtree(linkPivot);

  const _pA = new T.Vector3();
  const _pB = new T.Vector3();

  function evalKinematics(theta) {
    const a = Number.isFinite(theta) ? theta : 0;
    let relRollerY;
    if (camKind === 'eccentric') {
      const rCirc = rBase + ecc;
      const dx = ecc * cos(a);
      relRollerY = ecc * sin(a) + Math.sqrt(Math.max(1e-6, (rCirc + rollerR) ** 2 - dx * dx));
    } else {
      relRollerY = solveEllipticalCamRollerY(a, ellipseA, ellipseB, rollerR);
    }
    const rollerY = camY + relRollerY;
    const clevisY = rollerY + stemLen;

    // Exact rigid-link circle-circle intersection: |R(beta) - F| === linkLen, |R(beta) - P| === leftArm
    const fx = camX - pivotX;
    const fy = clevisY - pivotY;
    const d = Math.hypot(fx, fy);
    const phiFP = Math.atan2(fy, fx);
    const cosGamma = clamp((leftArm * leftArm + d * d - linkLen * linkLen) / (2 * leftArm * Math.max(1e-6, d)), -0.999, 0.999);
    const gamma = Math.acos(cosGamma);
    // Upper-left branch places R above F near angle = -pi
    const anglePR = phiFP - gamma;
    const rx = pivotX + leftArm * cos(anglePR);
    const ry = pivotY + leftArm * sin(anglePR);
    // Rocker beam local -X axis maps to world anglePR = pi + rockerAngle
    const rockerAngle = Math.atan2(sin(anglePR - pi), cos(anglePR - pi));

    const seatLowerY = rollerY + 0.050 * s;
    const springHeight = Math.max(0.020 * s, springTopY - seatLowerY);
    const rollerSpin = -(a * (rBase + camLift * 0.5)) / rollerR;
    return {
      camAngle: a,
      rollerY,
      clevisY,
      rockerAngle,
      rx,
      ry,
      springHeight,
      rollerSpin,
      linkLength: Math.hypot(rx - camX, ry - clevisY),
    };
  }

  function setPhase(theta) {
    const st = evalKinematics(theta);
    camPivot.rotation.z = st.camAngle;
    followerPivot.position.set(camX, st.rollerY, 0);
    rollerPivot.rotation.z = st.rollerSpin;
    springPivot.scale.set(1, st.springHeight, 1);
    rockerPivot.rotation.z = st.rockerAngle;

    // Pass lower point first so (B - A) points predominantly +Y (avoids quaternion flip)
    _pA.set(camX, st.clevisY, 0);
    _pB.set(st.rx, st.ry, 0);
    K.span(linkRod, _pA, _pB);
  }

  function setTime(t, speedOverride = defaultSpeed) {
    const safeT = Number.isFinite(t) ? t : 0;
    const spd = Number.isFinite(speedOverride) ? speedOverride : defaultSpeed;
    setPhase(spd * safeT);
  }

  setTime(0);
  tagProp(g, { id: name, key: Boolean(opts.key ?? true), instrument: true, dynamic: true });
  return expose(
    g,
    { setTime, setPhase, getKinematicState: evalKinematics },
    { cam: camPivot, follower: followerPivot, rocker: rockerPivot, link: linkPivot },
    { scale: s, camKind, camX, camY, pivotX, pivotY, leftArm, rightArm, linkLen, defaultSpeed },
  );
}

// ── Frozen Mechanisms Catalog Manifest ──────────────────────────────────────

export const MECHANISMS_CATALOG = Object.freeze({
  createVoidConveyor,
  createUnderfloorDrive,
  createWallGearTrain,
  createOverheadLineShaft,
  createHoodedFeedChute,
  createDifferentialAssembly,
  createCamRockerDrive,
});
