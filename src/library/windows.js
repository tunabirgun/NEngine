/**
 * NEngine Window Catalog — 14 windows, screens and coverings from the thirteenth century on
 *
 * `createWindow(K, parent, { variant })` builds a window in its frame with the foot of the opening
 * at y = 0, so place it at sill height; `info.sill` suggests one. The room lies on +Z, outdoors on
 * -Z. Pass `opening` (see `fitOpening`) to size it to a hole in a wall, or `width` and `height`.
 * Moving types expose `setOpen`, `setLeaf(i, rad)` or `setSlide(i, m)` and an operating record in
 * `userData.info.operation`; the lancet, rose, oriel, jali and picture window are fixed.
 */

import { hash01 } from '../core/math.js';
import { OPERATION_SOURCES } from '../kinematics/leaf_dynamics.js';
import { solidSpan } from './common.js';
import { defineVariants, designRow } from './physical.js';
import {
  bar, barProfile, buttHinges, circlePath, clipLine, clipPolygon, fuse, knobHandle, leverHandle, moulding, openingPath,
  drape, loft, plate, rectPath, ringHandle, starPath,
} from './joinery.js';
import { begin, bothFaces, finishOpening, hang, leafHandle, recommendedTimes, swingSetters } from './openings.js';
import { shojiPanel } from './doors.js';

const PI = Math.PI;
const DEG = PI / 180;
const { sin, cos } = Math;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const FIXED = Object.freeze({});

// ── Shared construction ──────────────────────────────────────────────────────

function measure(ctx, { arches = false, depth = 0.12 } = {}) {
  const { row, opts, name } = ctx;
  const hole = opts.opening;
  const W = hole?.w ?? opts.width ?? row.light.w;
  const H = hole?.h ?? opts.height ?? row.light.h;
  let head = hole ? hole.arch : opts.head ?? row.light.head ?? 'square';
  if (head !== 'square' && !arches) {
    if (hole) throw new RangeError(`createWindow ${name}: ${row.id} is not made with an arched head; use ${ARCHED.join(', ')}`);
    head = 'square';
  }
  const { fits } = row.light;
  for (const [v, range, what] of [[W, fits.w, 'wide'], [H, fits.h, 'high']]) {
    if (v < range[0] - 1e-6 || v > range[1] + 1e-6) throw new RangeError(`createWindow ${name}: ${row.id} would be ${v.toFixed(3)} m ${what}; it is made from ${range[0]} to ${range[1]} m`);
  }
  return { W, H, head, depth: hole?.depth ?? opts.wallDepth ?? depth };
}

const boxed = (W, H, t, d) => [
  solidSpan('jambLeft', -W / 2, -W / 2 + t, 0, H, -d / 2, d / 2), solidSpan('jambRight', W / 2 - t, W / 2, 0, H, -d / 2, d / 2),
  solidSpan('sill', -W / 2, W / 2, 0, t, -d / 2, d / 2), solidSpan('head', -W / 2, W / 2, H - t, H, -d / 2, d / 2),
];

function pane(ctx, parent, points, { material = ctx.m.fresnelGlass, z = 0, t = 0.004, part = 'glass', y = 0 } = {}) {
  const o = ctx.n(plate(ctx.K, parent, material, points, z - t / 2, z + t / 2, { y }), part);
  o.userData.nxNoOcclude = true;
  return o;
}

/*
 * Interior sill board. It fills the reveal between frame and wall face and only then spreads into
 * horns, so it never cuts the masonry beside the opening.
 */
function stool(ctx, material, size, front, { t = 0.026, out = 0.055, horn = 0.04 } = {}) {
  const { K, g, n } = ctx;
  const { W, depth } = size;
  const face = Math.max(front, depth / 2);
  const w = W / 2;
  const plan = [[-w, front - 0.004], [w, front - 0.004], [w, face], [w + horn, face], [w + horn, face + out], [-w - horn, face + out], [-w - horn, face], [-w, face]];
  return n(K.extrudePlan(g, material, plan, 0, t), 'stool');
}

// Leaded lights: lozenge or square quarries in a rectangle, as crossing strips of came.
function quarries(ctx, parent, rect, { dx = 0.11, dy = 0.15, square = false, z = 0, w = 0.0065, d = 0.009 }) {
  const { K, m, name } = ctx;
  const [x0, x1, y0, y1] = rect;
  const cames = [];
  const add = (p, dir) => { const seg = clipLine(p, dir, rect); if (seg) cames.push(bar(K, parent, m.castIron, seg[0], seg[1], w, d, z)); };
  const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
  if (square) {
    const nx = Math.max(1, Math.round((x1 - x0) / dx));
    const ny = Math.max(1, Math.round((y1 - y0) / dy));
    for (let i = 1; i < nx; i++) add([x0 + ((x1 - x0) * i) / nx, cy], [0, 1]);
    for (let i = 1; i < ny; i++) add([cx, y0 + ((y1 - y0) * i) / ny], [1, 0]);
  } else {
    const nx = Math.max(2, Math.round((x1 - x0) / dx));
    const px = (x1 - x0) / nx;
    const py = (y1 - y0) / Math.max(2, Math.round((y1 - y0) / dy));
    const span = Math.ceil((x1 - x0) / px + (y1 - y0) / py) + 1;
    for (let i = -span; i <= span; i++) for (const s of [1, -1]) add([x0 + (i + 0.5) * px, y0], [px * s, py]);
  }
  return cames.length ? fuse(K, parent, cames, `${name}.came`) : null;
}

/** Coloured pot metal: lets light through and holds its hue against a dark room. */
function stained(K, name, color, glow = 0.3) {
  return K.mat(color, 0.35, 0, { name, transparent: true, opacity: 0.86, emissive: color, emissiveIntensity: glow });
}
const palette = (K) => ({
  blue: stained(K, 'glassBlue', K.palette.blueShade, 0.34),
  ruby: stained(K, 'glassRuby', '#7E2C26', 0.42),
  gold: stained(K, 'glassGold', K.palette.brass, 0.26),
  pale: stained(K, 'glassPale', K.palette.ash, 0.2),
  sea: stained(K, 'glassSea', K.blend(K.palette.blueShade, '#4F6B4A', 0.6), 0.3),
});

const room = (H) => [[0, H * 0.55, 0], [0, H * 0.6, -2]];

function finishWindow(ctx, size, spec) {
  const { opts, row } = ctx;
  return finishOpening(ctx, {
    kind: 'window', grounded: false, type: spec.type || 'fixed', times: spec.times || FIXED, api: spec.api || {},
    leaves: spec.leaves, slides: spec.slides, solids: spec.solids || boxed(size.W, size.H, 0.05, Math.min(size.depth, 0.16)),
    gaze: room(size.H), info: { width: size.W, height: size.H, sill: opts.opening?.sill ?? row.light.sill, ...spec.info }, anchors: spec.anchors || {},
  });
}

// ── Stone and leaded lights ──────────────────────────────────────────────────

function lancet(ctx) {
  const { K, m, g, name, n } = ctx;
  const size = measure(ctx, { arches: true, depth: 0.2 });
  const { W, H, head } = size;
  const d = size.depth / 2;
  const stone = 0.075;
  const w = W - 2 * stone;
  const h = H - 2 * stone;
  const path = openingPath(w, h, head, { y0: stone });
  // Splayed reveals narrow toward the glass from both sides.
  const splay = [[0, -0.028], [0.075, -d], [0.0752, -d], [0.0752, d], [0.075, d], [0, 0.028]];
  n(moulding(K, g, m.sandstone, path, splay, { block: true }), 'surround');
  n(plate(K, g, m.sandstone, rectPath(-W / 2, W / 2, 0, stone), -d, d), 'sill');
  const C = palette(K);
  const border = 0.034;
  const inner = moulding(K, g, C.ruby, path, barProfile(-border, border - 0.002, -0.002, 0.002));
  inner.userData.nxNoOcclude = true;
  n(inner, 'glass');
  const iw = w - 2 * border;
  const field = openingPath(iw, h - border, head, { y0: stone });
  const r = iw * 0.4;
  const spring = stone + h - (head === 'square' ? 0 : (w * (head === 'pointed' ? Math.sqrt(3) : 1)) / 2);
  const count = Math.max(1, Math.floor((spring - stone) / (r * 2.45)));
  const step = (spring - stone) / count;
  const centres = Array.from({ length: count }, (_, i) => stone + step * (i + 0.5));
  if (head !== 'square') centres.push(spring + iw * 0.2);
  const discs = centres.map((y, i) => ({ y, r: head !== 'square' && i === count ? r * 0.62 : r }));
  n(plate(K, g, C.blue, field, -0.002, 0.002, { holes: discs.map((q) => circlePath(0, q.y, q.r, 28)) }), 'glass');
  const cames = [moulding(K, g, m.castIron, path, barProfile(-border - 0.003, 0.006, -0.005, 0.005))];
  for (const [i, q] of discs.entries()) {
    const cx = 0;
    n(moulding(K, g, C.gold, circlePath(cx, q.y, q.r, 28), barProfile(-q.r * 0.17, q.r * 0.17, -0.002, 0.002), { closed: true }), 'glass');
    // Quatrefoil in the medallion, ground in the second colour.
    const foil = [];
    const R = q.r * 0.8;
    for (let k = 0; k < 48; k++) { const a = PI / 2 - (2 * PI * k) / 48; const s = 0.6 + 0.36 * Math.abs(cos(2 * a)); foil.push([cx + R * s * cos(a), q.y + R * s * sin(a)]); }
    n(plate(K, g, i % 2 ? C.ruby : C.sea, circlePath(cx, q.y, q.r * 0.83, 28), -0.002, 0.002, { holes: [foil] }), 'glass');
    n(plate(K, g, C.pale, foil, -0.002, 0.002, { holes: [starPath(cx, q.y, R * 0.42, R * 0.2, 4)] }), 'glass');
    n(plate(K, g, C.ruby, starPath(cx, q.y, R * 0.42, R * 0.2, 4), -0.002, 0.002), 'glass');
    for (const [ring, e] of [[q.r, 0.0035], [q.r * 0.83, 0.0028]]) cames.push(moulding(K, g, m.castIron, circlePath(cx, q.y, ring, 28), barProfile(-e, 2 * e, -0.0052, 0.0052), { closed: true }));
    cames.push(moulding(K, g, m.castIron, foil, barProfile(-0.0025, 0.005, -0.0048, 0.0048), { closed: true }));
  }
  fuse(K, g, cames, `${name}.came`);
  // Saddle bars let into the stone carry the panels.
  for (let i = 0; i <= count; i++) { const y = stone + step * i; if (i && y < spring + 0.01) n(K.rod(g, m.castIron, [-w / 2 - 0.012, y, 0.013], [w / 2 + 0.012, y, 0.013], 0.006, 8), 'saddle'); }
  for (const u of [-0.5, 0.5]) for (const y of centres.slice(0, count)) for (const v of [-1, 1]) {
    const o = plate(K, g, C.gold, starPath(u * iw * 0.82, y + (v * step) / 2 * 0.92, 0.026, 0.026 * 0.62, 4), 0.0021, 0.0045);
    n(o, 'glass');
  }
  return finishWindow(ctx, size, {});
}

function rose(ctx) {
  const { K, m, g, name, n } = ctx;
  const { row, opts } = ctx;
  const D = opts.opening ? Math.min(opts.opening.w, opts.opening.h) : opts.diameter ?? row.light.w;
  const size = { W: D, H: D, depth: opts.opening?.depth ?? 0.3 };
  const { fits } = row.light;
  if (D < fits.w[0] || D > fits.w[1]) throw new RangeError(`createWindow ${name}: ${row.id} is made from ${fits.w[0]} to ${fits.w[1]} m across (got ${D})`);
  const R = D / 2;
  const k = R / 1.3;
  const petals = 12;
  const C = palette(K);
  const d = size.depth / 2;
  const rim = 0.16 * k;
  n(moulding(K, g, m.sandstone, circlePath(0, R, R - rim, 72), [[0, -0.05], [rim * 0.55, -d], [rim, -d], [rim, d], [rim * 0.72, d], [rim * 0.6, d * 0.72], [rim * 0.4, d * 0.72], [rim * 0.24, d * 0.45], [0, 0.05]], { closed: true, block: true }), 'rim');
  const at = (r, a) => [r * cos(a), R + r * sin(a)];
  const bar2 = 0.022 * k; // half width of a tracery bar
  const Ro = R - rim;
  const holes = [];
  const eye = Ro * 0.17;
  const foil = Array.from({ length: 48 }, (_, i) => { const a = (2 * PI * i) / 48; return at(eye * (0.78 + 0.2 * Math.abs(cos(3 * a))), a); });
  holes.push({ path: foil, glass: C.gold });
  const half = PI / petals;
  const ringR = Ro * 0.79;
  const small = ringR * sin(half) - bar2;
  for (let i = 0; i < petals; i++) {
    const a = PI / 2 + 2 * half * i;
    // Petal: straight sides along the spokes, a round head, a pointed foot.
    const foot = Ro * 0.235;
    const neck = Ro * 0.5;
    const across = (r) => r * sin(half) - bar2;
    const local = [[foot, 0]];
    for (const r of [Ro * 0.3, neck]) local.push([r, across(r)]);
    const hr = across(neck);
    for (let q = 1; q < 12; q++) { const b = PI / 2 - (PI * q) / 12; local.push([neck + hr * 1.05 * cos(b), hr * sin(b)]); }
    for (const r of [neck, Ro * 0.3]) local.push([r, -across(r)]);
    holes.push({ path: local.map(([u, v]) => [u * cos(a) - v * sin(a), R + u * sin(a) + v * cos(a)]), glass: i % 2 ? C.ruby : C.blue });
    const c = a + half;
    const cusp = Array.from({ length: 40 }, (_, q) => { const b = (2 * PI * q) / 40; const s = small * (0.76 + 0.24 * Math.abs(cos(2 * b))); const [x, y] = at(ringR, c); return [x + s * cos(b + c), y + s * sin(b + c)]; });
    holes.push({ path: cusp, glass: i % 2 ? C.blue : C.sea });
    // Triangles left between the petals and the ring of quatrefoils.
    const spandrel = [at(Ro * 0.965, a - half * 0.36), at(Ro * 0.965, a), at(Ro * 0.965, a + half * 0.36), at(Ro * 0.86, a)];
    holes.push({ path: spandrel, glass: C.gold });
  }
  n(plate(K, g, m.sandstone, circlePath(0, R, Ro + 0.004, 72), -0.045 * k, 0.045 * k, { holes: holes.map((h) => h.path), bevel: 0.014 * k }), 'tracery');
  const cames = [];
  const disc = (x, y, r, glass, z) => { pane(ctx, g, circlePath(x, y, r, 24), { material: glass, t: 0.002, z }); cames.push(moulding(K, g, m.castIron, circlePath(x, y, r, 24), barProfile(-0.004 * k, 0.008 * k, -0.006, 0.006), { closed: true })); };
  for (const h of holes) pane(ctx, g, h.path, { material: h.glass, t: 0.004 });
  for (let i = 0; i < petals; i++) {
    const a = PI / 2 + 2 * half * i;
    const [px, py] = at(Ro * 0.5, a);
    disc(px, py, Ro * 0.062, i % 2 ? C.gold : C.pale, 0.0035);
    const [qx, qy] = at(ringR, a + half);
    disc(qx, qy, small * 0.4, i % 2 ? C.gold : C.ruby, 0.0035);
    for (let j = 0; j < 4; j++) { const b = a + half + PI / 4 + (PI * j) / 2; cames.push(bar(K, g, m.castIron, [qx + small * 0.42 * cos(b), qy + small * 0.42 * sin(b)], [qx + small * 0.78 * cos(b), qy + small * 0.78 * sin(b)], 0.006 * k, 0.01)); }
    for (const [r0, r1] of [[0.27, 0.435], [0.565, 0.6]]) { const [p, q] = [at(Ro * r0, a), at(Ro * r1, a)]; cames.push(bar(K, g, m.castIron, p, q, 0.006 * k, 0.01)); }
  }
  disc(0, R, eye * 0.42, C.ruby, 0.0035);
  fuse(K, g, cames, `${name}.came`);
  const rolls = [];
  for (let i = 0; i < petals; i++) {
    const a = PI / 2 + half + 2 * half * i;
    // Colonnette: moulded base toward the eye, bell capital toward the ring.
    const [p, q] = [at(Ro * 0.235, a), at(Ro * 0.575, a)];
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const v = 0.015 * k;
    const shaft = K.lathe(g, m.sandstone, [[0, 0], [v * 1.75, 0], [v * 1.75, len * 0.03], [v * 1.2, len * 0.055], [v, len * 0.085], [v * 0.94, len * 0.84], [v * 1.2, len * 0.85], [v * 1.05, len * 0.87], [v * 1.7, len * 0.95], [v * 1.95, len * 0.955], [v * 1.95, len], [0, len]], p[0], p[1], 0.047 * k, 14);
    shaft.rotation.z = a - PI / 2;
    rolls.push(shaft);
  }
  rolls.push(moulding(K, g, m.sandstone, circlePath(0, R, Ro * 0.205, 40), [[-0.018 * k, 0.04 * k], [-0.012 * k, 0.066 * k], [0.012 * k, 0.066 * k], [0.018 * k, 0.04 * k]], { closed: true }));
  fuse(K, g, rolls, `${name}.shaft`);
  return finishWindow(ctx, size, { solids: [solidSpan('rim', -R, R, 0, 2 * R, -d, d)], info: { diameter: D } });
}

function jali(ctx) {
  const { K, m, g, name, n } = ctx;
  const size = measure(ctx, { depth: 0.07 });
  const { W, H } = size;
  const d = 0.035;
  const edge = Math.min(W, H) * 0.085;
  const [iw, ih] = [W - 2 * edge, H - 2 * edge];
  // Trihexagonal net: hexagons and triangles left between three families of straight bars.
  const across = Math.max(3, Math.round(iw / 0.14));
  const a = iw / across / 2; // edge of the net
  const wide = a * 0.118; // half width of a bar
  const row = a * Math.sqrt(3);
  const rows = Math.max(2, Math.round(ih / row));
  const fit = ih / (rows * row);
  const rect = [-iw / 2 + 0.003, iw / 2 - 0.003, edge + 0.003, H - edge - 0.003];
  const holes = [];
  const keep = (cx, cy, r, count, turn) => {
    const cell = Array.from({ length: count }, (_, i) => [cx + r * cos(turn - (2 * PI * i) / count), cy + r * sin(turn - (2 * PI * i) / count) * fit]);
    const cut = clipPolygon(cell, rect);
    // Slivers at the border are left solid, as a carver would leave them.
    let area = 0;
    let girth = 0;
    cut.forEach((p, i) => { const q = cut[(i + 1) % cut.length]; area += (p[0] * q[1] - q[0] * p[1]) / 2; girth += Math.hypot(q[0] - p[0], q[1] - p[1]); });
    if (cut.length < 3 || (2 * Math.abs(area)) / girth < 0.0075) return;
    // The triangulator drops exactly collinear corners, which would leave the net open; a tenth
    // of a millimetre of hand carving keeps every corner.
    const k = holes.length * 8;
    holes.push(cut.map(([x, y], i) => [x + (hash01('jali.x', k + i) - 0.5) * 2e-4, y + (hash01('jali.y', k + i) - 0.5) * 2e-4]));
  };
  for (let j = -1; j <= rows + 1; j++) for (let i = -across - 1; i <= across + 1; i++) {
    const cx = (i + (j % 2 ? 0.5 : 0)) * 2 * a;
    const cy = edge + j * row * fit;
    keep(cx, cy, a - (wide * 2) / Math.sqrt(3), 6, 0);
    const tri = a / Math.sqrt(3) - 2 * wide;
    keep(cx + a, cy + (row / 3) * fit * 1, tri, 3, -PI / 2);
    keep(cx + a, cy - (row / 3) * fit * 1, tri, 3, PI / 2);
  }
  n(plate(K, g, m.marble, rectPath(-W / 2, W / 2, 0, H), -d + 0.008, d - 0.008, { holes, bevel: 0.004 }), 'screen');
  n(moulding(K, g, m.marble, rectPath(-iw / 2, iw / 2, edge, H - edge), [[0.002, -d], [edge, -d], [edge, d], [0.012, d], [0.002, d - 0.012]], { closed: true, block: true }), 'border');
  return finishWindow(ctx, { ...size, depth: 0.07 }, { solids: [solidSpan('screen', -W / 2, W / 2, 0, H, -d, d)] });
}

// ── Timber frames ────────────────────────────────────────────────────────────

const OAK_FRAME = (t, d) => [[0, -d], [t, -d], [t, d], [0.018, d], [0, d - 0.018]];

function mullioned(ctx) {
  const { K, m, g, name, n } = ctx;
  const size = measure(ctx, { depth: 0.13 });
  const { W, H } = size;
  const d = Math.min(size.depth, 0.15) / 2;
  const f = 0.07;
  const lights = Math.max(2, Math.round((W - f) / 0.62));
  const mull = 0.06;
  const cw = (W - 2 * f - (lights - 1) * mull) / lights;
  n(moulding(K, g, m.oak, rectPath(-W / 2 + f, W / 2 - f, f, H - f), OAK_FRAME(f, d), { closed: true }), 'frame');
  for (let i = 1; i < lights; i++) {
    const x = -W / 2 + f + i * cw + (i - 0.5) * mull;
    n(plate(K, g, m.oak, [[x - mull / 2, f], [x - mull / 2, H - f], [x + mull / 2, H - f], [x + mull / 2, f]], -d, d, { bevel: 0.016 }), 'mullion');
  }
  stool(ctx, m.oak, size, d);
  // The outer lights are casements; any between them are fixed.
  const leaves = [];
  const t = 0.03;
  const glaze = (b, w, h) => {
    n(moulding(K, b, m.castIron, rectPath(-w / 2 + 0.014, w / 2 - 0.014, 0.014, h - 0.014), barProfile(0, 0.014, -t / 2, t / 2), { closed: true }), 'casement');
    const rect = [-w / 2 + 0.014, w / 2 - 0.014, 0.014, h - 0.014];
    pane(ctx, b, rectPath(...rect));
    quarries(ctx, b, rect, { dx: 0.095, dy: 0.13 });
  };
  for (let i = 0; i < lights; i++) {
    const x0 = -W / 2 + f + i * (cw + mull);
    const h = H - 2 * f - 0.006;
    if (i > 0 && i < lights - 1) { glaze(K.group(g, x0 + cw / 2, f + 0.003, 0), cw - 0.004, h); continue; }
    const s = i === 0 ? 1 : -1;
    const leaf = hang(ctx, i === 0 ? 'left' : 'right', { s, x: s > 0 ? x0 + 0.003 : x0 + cw - 0.003, z: d - 0.006, w: cw - 0.006, h, t, max: 110 * DEG, y0: f + 0.003 });
    glaze(leaf.b, leaf.w, h);
    buttHinges(K, leaf.node, m.castIron, name, [0.13, h - 0.13], { z: 0.002, r: 0.007, length: 0.06 });
    const y = h * 0.46;
    const built = leverHandle(K, leaf.b, m.castIron, name, { x: s * (leaf.w / 2 - 0.012), y, z: t / 2, face: 1, s, length: 0.075, reach: 0.034 });
    leaf.handles.push(leafHandle(built, { name: `${leaf.id}.front`, motion: 'turn', turn: 90 * DEG, sign: s, returnTorque: 0 }));
    leaf.latch = { release: 80 * DEG, angle: 3 * DEG };
    leaves.push(leaf);
  }
  return finishWindow(ctx, size, { type: 'casement', leaves, api: swingSetters(leaves), times: recommendedTimes('casementLatch', 'casementSwing'), anchors: { leaf: leaves[0].node, leafRight: leaves[1].node } });
}

function sashWindow(ctx) {
  const { K, g, name, n, m } = ctx;
  const { glazing } = ctx.row.light;
  const size = measure(ctx, { depth: 0.16 });
  const { W, H } = size;
  const paint = K.swatch('ivory', { roughness: 0.6 });
  const d = Math.min(size.depth, 0.2) / 2;
  const f = 0.055;
  n(moulding(K, g, paint, openingPath(W - 2 * f, H - f, 'square', { y0: 0 }), [[0, -d], [f, -d], [f, d], [0, d], [0, 0.052], [-0.012, 0.052], [-0.012, 0.043], [0, 0.043], [0, 0.0045], [-0.009, 0.0045], [-0.009, -0.0045], [0, -0.0045], [0, -0.043], [-0.012, -0.043], [-0.012, -0.056], [0, -0.056]]), 'box');
  n(plate(K, g, paint, rectPath(-W / 2, W / 2, 0, 0.04), -d - 0.035, 0.05), 'sill');
  stool(ctx, paint, size, d, { t: 0.034 });
  const t = 0.037;
  const stile = 0.046;
  const meet = 0.034;
  const w = W - 2 * f - 0.004;
  const clear = H - f - 0.04;
  const h = (clear + meet) / 2;
  const travel = h - meet - 0.05;
  const build = (id, y, z, lower) => {
    const node = K.dynamic(g, `${name}.${id}`, 0, y, z);
    const [foot, top] = lower ? [0.078, meet] : [meet, 0.05];
    for (const sx of [-1, 1]) n(K.boxOn(node, paint, sx * (w - stile) / 2, 0, 0, stile, h, t), 'stile');
    n(K.boxOn(node, paint, 0, 0, 0, w - 2 * stile, foot, t), 'rail');
    n(K.boxOn(node, paint, 0, h - top, 0, w - 2 * stile, top, t), 'rail');
    const rect = [-w / 2 + stile, w / 2 - stile, foot, h - top];
    pane(ctx, node, rectPath(...rect), { t: 0.003 });
    const bars = [];
    const { cols, rows, bar: bw } = glazing;
    // Glazing bars: a flat fillet with an ovolo standing on it, toward the room.
    const section = (p, q) => bars.push(moulding(K, node, paint, [p, q], [[-bw / 2, -t / 2 + 0.004], [bw / 2, -t / 2 + 0.004], [bw / 2, 0.004], [bw * 0.16, t / 2 - 0.002], [-bw * 0.16, t / 2 - 0.002], [-bw / 2, 0.004]]));
    for (let i = 1; i < cols; i++) { const x = rect[0] + ((rect[1] - rect[0]) * i) / cols; section([x, rect[2]], [x, rect[3]]); }
    for (let i = 1; i < rows; i++) { const yy = rect[2] + ((rect[3] - rect[2]) * i) / rows; section([rect[0], yy], [rect[1], yy]); }
    if (bars.length) fuse(K, node, bars, `${name}.glazingBar`);
    if (glazing.horns && !lower) for (const sx of [-1, 1]) n(plate(K, node, paint, [[sx * w / 2, 0], [sx * (w / 2 - stile), 0], [sx * (w / 2 - stile), -0.018], [sx * (w / 2 - stile * 0.62), -0.03], [sx * (w / 2 - stile * 0.55), -0.052], [sx * (w / 2 - stile * 0.2), -0.07], [sx * w / 2, -0.07]], -t / 2 + 0.002, t / 2 - 0.002), 'horn');
    return node;
  };
  const front = 0.0245;
  const upper = build('upper', 0.04 + clear - h, -front, false);
  const lower = build('lower', 0.04, front, true);
  // Two hooks on the bottom rail: one hand each.
  const handles = [];
  const lifts = [];
  for (const sx of [-1, 1]) {
    const x = sx * w * 0.24;
    lifts.push(K.box(lower, m.brass, x, 0.038, t / 2 + 0.0015, 0.05, 0.036, 0.003), K.box(lower, m.brass, x, 0.024, t / 2 + 0.014, 0.044, 0.005, 0.024), K.box(lower, m.brass, x, 0.03, t / 2 + 0.0275, 0.044, 0.016, 0.004));
    handles.push({ anchor: { node: lower, name: `lower.${sx < 0 ? 'left' : 'right'}`, at: [x, 0.0215, t / 2 + 0.018], y: [1, 0, 0], z: [0, 0, 1], kind: 'pull', motion: 'fixed', arm: 0, min: null, max: null, radius: 0.006, length: 0.044, returnTorque: null, handPose: 'handle_grip' }, note: { face: 1, sign: 0 } });
  }
  fuse(K, lower, lifts, `${name}.lift`);
  const catchParts = [K.cyl(lower, m.brass, 0, h + 0.006, 0, 0.017, 0.012, 16), K.box(lower, m.brass, 0.02, h + 0.015, -0.01, 0.055, 0.006, 0.013), K.egg(lower, m.brass, 0.05, h + 0.015, -0.01, 0.008, 0.008, 0.008, 10)];
  fuse(K, lower, catchParts, `${name}.fastener`);
  const slides = [
    { id: 'lower', node: lower, home: 0.04, y: 0.04, z: front, along: [0, 1, 0], min: 0, max: travel, handles, balanced: true, friction: 45, w, h, d: t, sweep: false },
    { id: 'upper', node: upper, home: 0.04 + clear - h, y: 0.04 + clear - h, z: -front, along: [0, -1, 0], min: 0, max: travel, handles: [], balanced: true, friction: 45, w, h, d: t, sweep: false },
  ];
  const setSlide = (i, v = 0) => { const s = slides[i]; if (s) s.node.position.y = s.home + s.along[1] * clamp(v, 0, travel); };
  const setOpen = (v, second = 0) => { setSlide(0, v); setSlide(1, second); };
  return finishWindow(ctx, size, { type: 'sash', slides, api: { setSlide, setOpen }, times: recommendedTimes('sashLift'), info: { travel, bars: glazing }, anchors: { lower, upper } });
}

function oriel(ctx) {
  const { K, m, g, n } = ctx;
  const size = measure(ctx, { depth: 0.14 });
  const { W, H } = size;
  const D = ctx.opts.projection ?? 0.48;
  const f = 0.062;
  const cant = Math.min(D, W * 0.26);
  // Plan of the bay, springing from the outer face of the wall.
  const wall = -size.depth / 2;
  const [xo, xi] = [W / 2 - f / 2, W / 2 - f / 2 - cant * 0.72];
  const plan = [[-xo, wall - f / 2], [-xi, wall - D], [xi, wall - D], [xo, wall - f / 2]];
  const grow = (e, back = wall - 0.001) => [[-xo - e, back], [-xi - e * 0.55, wall - D - e], [xi + e * 0.55, wall - D - e], [xo + e, back]];
  const y0 = 0.05;
  const y1 = H - 0.05;
  n(K.extrudePlan(g, m.oak, grow(0.05), 0, y0), 'sill');
  n(K.extrudePlan(g, m.oak, grow(0.05), y1, H), 'cornice');
  n(moulding(K, g, m.oak, rectPath(-W / 2 + 0.03, W / 2 - 0.03, 0.03, H - 0.03), barProfile(0, 0.03, wall - 0.001, Math.min(-wall, 0.06)), { closed: true }), 'lining');
  if (-wall > 0.06) stool(ctx, m.oak, size, 0.06);
  const shrink = (u, y) => {
    // Walks the outline back toward the wall: 0 at the bay, 1 where it dies into the masonry.
    const back = wall - 0.002;
    return { y, points: grow(0.03, back).map(([x, z]) => [x * (1 - 0.34 * u), z + (back - 0.03 - z) * u]) };
  };
  const cove = [];
  for (let i = 0; i <= 6; i++) cove.push(shrink(sin((PI / 2) * (i / 6)) ** 1.4 * 0.96, -0.02 - 0.3 * (1 - cos((PI / 2) * (i / 6)))));
  n(loft(K, g, m.oak, [{ y: 0, points: cove[0].points }, ...cove]), 'corbel');
  const eave = (e, y) => ({ y, points: grow(e, wall - 0.002) });
  n(loft(K, g, m.slateBoard, [eave(0.075, H), eave(0.09, H + 0.012), eave(0.09, H + 0.034), shrink(0.02, H + 0.05), shrink(0.95, H + 0.27), shrink(0.95, H + 0.282)]), 'roof');
  for (const [x, z] of plan) n(K.cylOn(g, m.oak, x, y0, z, f * 0.6, y1 - y0, 8), 'post');
  const faces = [[plan[0], plan[1], 1], [plan[1], plan[2], Math.max(2, Math.round((plan[2][0] - plan[1][0]) / 0.38))], [plan[2], plan[3], 1]];
  for (const [a, b, lights] of faces) {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) - f * 0.9;
    const face = K.group(g, (a[0] + b[0]) / 2, y0, (a[1] + b[1]) / 2);
    face.rotation.y = -Math.atan2(b[1] - a[1], b[0] - a[0]);
    const h = y1 - y0;
    const split = h * 0.66;
    n(moulding(K, face, m.oak, rectPath(-len / 2 + 0.028, len / 2 - 0.028, 0.03, h - 0.03), barProfile(0, 0.028, -0.032, 0.032), { closed: true }), 'frame');
    n(K.box(face, m.oak, 0, split, 0, len - 0.056, 0.042, 0.056), 'transom');
    const cw = (len - 0.056) / lights;
    for (let i = 1; i < lights; i++) n(K.boxOn(face, m.oak, -len / 2 + 0.028 + i * cw, 0.03, 0, 0.04, h - 0.06, 0.06), 'mullion');
    for (let i = 0; i < lights; i++) for (const [lo, hi] of [[0.03, split - 0.021], [split + 0.021, h - 0.03]]) {
      const x0 = -len / 2 + 0.028 + i * cw + (i ? 0.02 : 0);
      const x1 = -len / 2 + 0.028 + (i + 1) * cw - (i < lights - 1 ? 0.02 : 0);
      const rect = [x0, x1, lo, hi];
      pane(ctx, face, rectPath(...rect));
      quarries(ctx, face, rect, lo < split * 0.5 ? { dx: 0.075, dy: 0.105 } : { square: true, dx: 0.08, dy: 0.1 });
    }
  }
  return finishWindow(ctx, size, { solids: [solidSpan('bay', -W / 2 - 0.02, W / 2 + 0.02, 0, H, wall - D - 0.06, wall - 0.003), solidSpan('lining', -W / 2, W / 2, 0, 0.03, wall, -wall)], info: { projection: D } });
}

function clerestory(ctx) {
  const { K, m, g, name, n } = ctx;
  const size = measure(ctx, { arches: true, depth: 0.12 });
  const { W, H, head } = size;
  const d = Math.min(size.depth, 0.14) / 2;
  const f = 0.05;
  const paint = m.oak;
  const path = openingPath(W - 2 * f, H - 2 * f, head, { y0: f });
  n(moulding(K, g, paint, path, OAK_FRAME(f, d)), 'frame');
  n(plate(K, g, paint, rectPath(-W / 2, W / 2, 0, f), -d, d + 0.015), 'frame');
  const spring = head === 'square' ? H * 0.68 : H - W / 2;
  const w = W - 2 * f;
  n(K.box(g, paint, 0, spring, 0, w, 0.042, 2 * d - 0.024), 'transom');
  // Fixed fan or light above, hopper below.
  const top = openingPath(w, H - f - spring - 0.021, head, { y0: spring + 0.021, rise: head === 'square' ? 0 : Math.min(H - f - spring - 0.021, w / 2) - 1e-4 });
  pane(ctx, g, top);
  const bars = [];
  if (head !== 'square') {
    const hub = 0.11 * (w / 0.8);
    const cy = spring + 0.021;
    for (let i = 1; i < 5; i++) {
      const a = (PI * i) / 5;
      const r = Math.min(w / 2, (H - f - cy) / Math.max(0.2, sin(a)));
      bars.push(bar(K, g, paint, [hub * cos(a), cy + hub * sin(a)], [r * 0.995 * cos(a), cy + r * 0.975 * sin(a)], 0.017, 0.03));
    }
    bars.push(moulding(K, g, paint, openingPath(2 * hub, hub, 'round', { y0: cy, rise: hub - 1e-4, segs: 16 }).slice(1, -1), barProfile(-0.009, 0.018, -0.0152, 0.0152)));
  } else for (const u of [-1 / 6, 1 / 6]) bars.push(K.boxOn(g, paint, u * w, spring + 0.021, 0, 0.017, H - f - spring - 0.021, 0.03));
  fuse(K, g, bars, `${name}.glazingBar`);
  const h = spring - 0.021 - f - 0.006;
  const t = 0.036;
  const leaf = hang(ctx, 'hopper', { x: 0, y: f + 0.003, z: d - 0.02, w: w - 0.006, h, t, max: 35 * DEG, axis: 'sill' });
  const { b } = leaf;
  const s = 0.04;
  n(moulding(K, b, paint, rectPath(-leaf.w / 2 + s, leaf.w / 2 - s, s, h - s), [[0, -t / 2], [s, -t / 2], [s, t / 2], [0.008, t / 2], [0, t / 2 - 0.008]], { closed: true }), 'sash');
  pane(ctx, b, rectPath(-leaf.w / 2 + s, leaf.w / 2 - s, s, h - s));
  const cols = Math.max(2, Math.round(leaf.w / 0.3));
  const sashBars = [];
  for (let i = 1; i < cols; i++) sashBars.push(K.boxOn(b, paint, -leaf.w / 2 + s + ((leaf.w - 2 * s) * i) / cols, s, 0, 0.017, h - 2 * s, 0.028));
  if (sashBars.length) fuse(K, b, sashBars, `${name}.glazingBar`);
  // Out of arm's reach: the ring takes the hook of a window pole.
  const built = ringHandle(K, b, m.brass, name, { x: 0, y: h - s / 2, z: t / 2, face: 1, r: 0.022, tube: 0.004, boss: 0.017 });
  leaf.handles.push(leafHandle(built, { name: 'hopper.front', motion: 'fixed' }));
  return finishWindow(ctx, size, { type: 'casement', leaves: [leaf], api: swingSetters([leaf]), times: recommendedTimes('casementSwing'), info: { pole: true }, anchors: { leaf: leaf.node } });
}

function picture(ctx) {
  const { K, m, g, n } = ctx;
  const size = measure(ctx, { depth: 0.12 });
  const { W, H } = size;
  const d = Math.min(size.depth, 0.14) / 2;
  const f = 0.055;
  n(moulding(K, g, m.walnut, rectPath(-W / 2 + f, W / 2 - f, f, H - f), [[0, -0.012], [0.012, -0.012], [0.012, -d], [f, -d], [f, d], [0.004, d], [0, d - 0.004]], { closed: true }), 'frame');
  pane(ctx, g, rectPath(-W / 2 + f, W / 2 - f, f, H - f), { t: 0.006, z: -0.016, material: m.nightGlass });
  n(moulding(K, g, m.stainless, rectPath(-W / 2 + f, W / 2 - f, f, H - f), barProfile(-0.008, 0.008, -0.011, -0.004), { closed: true }), 'bead');
  stool(ctx, m.walnut, size, d, { t: 0.03, out: 0.1, horn: 0.05 });
  return finishWindow(ctx, size, {});
}

function curtainWall(ctx) {
  const { K, m, g, name, n } = ctx;
  const size = measure(ctx, { depth: 0.16 });
  const { W, H } = size;
  const bays = Math.max(2, Math.round(W / 1.2));
  const bay = W / bays;
  const metal = m.steel;
  const mull = 0.052;
  const [spandrel, vent] = [H * 0.27, H * 0.78];
  for (let i = 0; i <= bays; i++) {
    const x = clamp(-W / 2 + i * bay, -W / 2 + mull / 2, W / 2 - mull / 2);
    n(K.boxOn(g, metal, x, 0, 0.012, mull, H, 0.13), 'mullion');
    n(K.boxOn(g, metal, x, 0, -0.068, mull * 0.8, H, 0.022), 'cap');
  }
  const leaves = [];
  for (let i = 0; i < bays; i++) {
    const x0 = i === 0 ? -W / 2 + mull : -W / 2 + i * bay + mull / 2;
    const x1 = i === bays - 1 ? W / 2 - mull : -W / 2 + (i + 1) * bay - mull / 2;
    const c = (x0 + x1) / 2;
    const w = x1 - x0;
    for (const y of [0.025, spandrel, vent, H - 0.025]) n(K.box(g, metal, c, y, 0.002, w, 0.05, 0.11), 'transom');
    n(K.boxOn(g, K.swatch('slate', { roughness: 0.4, shaded: true }), c, 0.05, -0.045, w, spandrel - 0.075, 0.024), 'spandrel');
    pane(ctx, g, rectPath(x0, x1, spandrel + 0.025, vent - 0.025), { t: 0.008, z: -0.045 });
    if (i !== Math.floor(bays / 2)) { pane(ctx, g, rectPath(x0, x1, vent + 0.025, H - 0.05), { t: 0.008, z: -0.045 }); continue; }
    // One top-hung vent, opening outward.
    const h = H - 0.05 - vent - 0.025 - 0.006;
    const t = 0.04;
    const leaf = hang(ctx, 'vent', { x: c, y: H - 0.053, z: -0.06, w: w - 0.006, h, t, max: 25 * DEG, toward: -1, axis: 'head' });
    n(moulding(K, leaf.b, metal, rectPath(-leaf.w / 2 + 0.036, leaf.w / 2 - 0.036, 0.036, h - 0.036), barProfile(0, 0.036, -t / 2, t / 2), { closed: true }), 'sash');
    pane(ctx, leaf.b, rectPath(-leaf.w / 2 + 0.036, leaf.w / 2 - 0.036, 0.036, h - 0.036), { t: 0.008 });
    const built = leverHandle(K, leaf.b, m.stainless, name, { x: 0.05, y: 0.032, z: t / 2, face: 1, s: 1, length: 0.1, reach: 0.038 });
    leaf.handles.push(leafHandle(built, { name: 'vent.back', motion: 'turn', turn: 90 * DEG, sign: 1, returnTorque: 0 }));
    leaf.latch = { release: 80 * DEG, angle: 2 * DEG };
    leaves.push(leaf);
  }
  return finishWindow(ctx, size, {
    type: 'casement', leaves, api: swingSetters(leaves), times: recommendedTimes('casementLatch', 'casementSwing'),
    solids: [solidSpan('wall', -W / 2, W / 2, 0, H, -0.08, 0.078)], info: { bays }, anchors: { leaf: leaves[0].node },
  });
}

// ── Screens and coverings ────────────────────────────────────────────────────

function shojiWindow(ctx) {
  const { K, m, g, name, n } = ctx;
  const size = measure(ctx, { depth: 0.12 });
  const { W, H } = size;
  const d = Math.min(size.depth, 0.14) / 2;
  const f = 0.045;
  const wood = m.pine;
  n(moulding(K, g, wood, rectPath(-W / 2 + f, W / 2 - f, f, H - f), barProfile(0, f, -d, d), { closed: true }), 'frame');
  const clear = W - 2 * f;
  for (const z of [-0.032, 0, 0.032]) for (const y of [f, H - f - 0.012]) n(K.boxOn(g, wood, 0, y, z, clear, 0.012, 0.007), 'groove');
  const h = H - 2 * f - 0.008;
  const w = clear / 2 + 0.014;
  const travel = clear - w;
  const slides = [[-1, 0.016], [1, -0.016]].map(([sx, z], i) => {
    const node = K.dynamic(g, `${name}.panel.${i}`, sx * (clear / 2 - w / 2), f + 0.004, z);
    shojiPanel(ctx, node, { w, h, t: 0.024, cols: 3, rows: Math.max(4, Math.round(h / 0.13)), material: wood });
    const px = sx * (w / 2 - 0.016);
    const y = h * 0.42;
    n(moulding(K, node, m.bronzeDark, circlePath(px, y, 0.0115, 20), [[-0.004, 0.009], [-0.004, 0.0128], [0.004, 0.0136], [0.0045, 0.009]], { closed: true }), 'recess');
    const handles = [{ anchor: { node, name: `panel${i}.front`, at: [px, y, 0.012], y: [0, 1, 0], z: [0, 0, 1], kind: 'pull', motion: 'fixed', arm: 0, min: null, max: null, radius: 0.012, length: 0.03, returnTorque: null, handPose: 'handle_grip' }, note: { face: 1, sign: 0 } }];
    return { id: `panel${i}`, node, home: node.position.x, x: node.position.x, y: f + 0.004, z, along: [-sx, 0, 0], min: 0, max: travel, handles, mu: 0.3, w, h, d: 0.024, sweep: false };
  });
  const setSlide = (i, v = 0) => { const p = slides[i]; if (p) p.node.position.x = p.home + p.along[0] * clamp(v, 0, travel); };
  const setOpen = (v, second = 0) => { setSlide(0, v); setSlide(1, second); };
  return finishWindow(ctx, size, { type: 'sliding', slides, api: { setSlide, setOpen }, times: recommendedTimes('slideDoor'), info: { travel }, anchors: { leaf: slides[0].node, leafRight: slides[1].node } });
}

// Turned lattice: rods both ways with a bead at every crossing and a spindle between.
function turnery(ctx, parent, w, y0, y1, pitch, z = 0) {
  const { K, m, name } = ctx;
  const nx = Math.max(2, Math.round(w / pitch));
  const ny = Math.max(2, Math.round((y1 - y0) / pitch));
  const [px, py] = [w / nx, (y1 - y0) / ny];
  const parts = [];
  for (let i = 0; i < nx; i++) parts.push(K.cylOn(parent, m.walnut, -w / 2 + (i + 0.5) * px, y0 - 0.004, z, pitch * 0.115, y1 - y0 + 0.008, 7));
  for (let j = 0; j < ny; j++) parts.push(K.rod(parent, m.walnut, [-w / 2 - 0.004, y0 + (j + 0.5) * py, z], [w / 2 + 0.004, y0 + (j + 0.5) * py, z], pitch * 0.115, 7));
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) parts.push(K.egg(parent, m.walnut, -w / 2 + (i + 0.5) * px, y0 + (j + 0.5) * py, z, pitch * 0.27, pitch * 0.27, pitch * 0.27, 8));
  return fuse(K, parent, parts, `${name}.turnery`);
}

function mashrabiya(ctx) {
  const { K, m, g, name, n } = ctx;
  const size = measure(ctx, { depth: 0.1 });
  const { W, H } = size;
  const D = ctx.opts.projection ?? 0.33;
  const wood = m.walnut;
  const post = 0.042;
  const wall = -size.depth / 2;
  const back = wall - D;
  const levels = [H * 0.24, H * 0.72];
  for (const x of [-1, 1]) for (const z of [back + post / 2, wall - post / 2]) n(K.boxOn(g, wood, x * (W / 2 - post / 2), 0, z, post, H, post), 'post');
  n(moulding(K, g, wood, rectPath(-W / 2 + post, W / 2 - post, 0.03, H - 0.03), barProfile(0, post, wall - 0.001, -wall), { closed: true }), 'lining');
  // Head, foot and rails go round the three outer sides.
  const ring = (y0, y1, e, part) => n(K.extrudePlan(g, wood, [[-W / 2 - e, back - e], [W / 2 + e, back - e], [W / 2 + e, wall - 0.002], [-W / 2 - e, wall - 0.002]], y0, y1), part);
  ring(0, 0.032, 0.012, 'foot');
  ring(-0.04, 0, -0.03, 'corbel');
  ring(-0.08, -0.04, -0.09, 'corbel');
  ring(H - 0.035, H, 0.014, 'head');
  ring(H, H + 0.03, 0.045, 'cornice');
  ring(H + 0.03, H + 0.05, 0.02, 'cornice');
  const crest = [];
  const teeth = Math.round(W / 0.075);
  for (let i = 0; i < teeth; i++) crest.push(plate(K, g, wood, openingPath(0.05, 0.075, 'pointed', { y0: 0, segs: 10 }), back - 0.044, back - 0.028, { x: -W / 2 + ((i + 0.5) * W) / teeth, y: H + 0.028 }));
  fuse(K, g, crest, `${name}.crest`);
  const sides = [[0, back + post / 2, W - 2 * post, 0], [-(W / 2 - post / 2), (back + wall) / 2, D - 2 * post, PI / 2], [W / 2 - post / 2, (back + wall) / 2, D - 2 * post, PI / 2]];
  const hatchW = Math.min(0.34, (W - 2 * post) * 0.46);
  let leaf = null;
  for (const [i, [x, z, w, yaw]] of sides.entries()) {
    const f = K.group(g, x, 0, z);
    f.rotation.y = yaw;
    for (const y of levels) n(K.box(f, wood, 0, y, 0, w, 0.03, 0.034), 'rail');
    // Foot: solid panels under small arches.
    const arches = Math.max(1, Math.round(w / 0.17));
    n(K.boxOn(f, wood, 0, 0.032, 0, w, levels[0] - 0.047, 0.012), 'apron');
    for (let k = 0; k < arches; k++) n(moulding(K, f, wood, openingPath((w / arches) * 0.7, levels[0] - 0.1, 'pointed', { y0: 0.055, segs: 12 }), barProfile(0, 0.012, -0.012, 0.012), { x: -w / 2 + ((k + 0.5) * w) / arches }), 'arch');
    // Middle: fine turnery. A coarser net above lets in air.
    if (i > 0) turnery(ctx, f, w, levels[0] + 0.015, levels[1] - 0.015, 0.042);
    else {
      const sidesW = (w - hatchW) / 2 - 0.022;
      for (const sx of [-1, 1]) {
        const sub = K.group(f, sx * (hatchW / 2 + 0.022 + sidesW / 2), 0, 0);
        turnery(ctx, sub, sidesW, levels[0] + 0.015, levels[1] - 0.015, 0.042);
        n(K.boxOn(f, wood, sx * (hatchW / 2 + 0.011), levels[0] + 0.015, 0, 0.022, levels[1] - levels[0] - 0.03, 0.034), 'rail');
      }
      const h = levels[1] - levels[0] - 0.036;
      const t = 0.028;
      leaf = hang(ctx, 'hatch', { x: 0, y: levels[1] - 0.018, z: z - 0.018, w: hatchW - 0.006, h, t, max: 70 * DEG, toward: -1, axis: 'head' });
      n(moulding(K, leaf.b, wood, rectPath(-leaf.w / 2 + 0.03, leaf.w / 2 - 0.03, 0.03, h - 0.03), barProfile(0, 0.03, -t / 2, t / 2), { closed: true }), 'hatchFrame');
      turnery(ctx, leaf.b, leaf.w - 0.06, 0.03, h - 0.03, 0.036);
      const built = knobHandle(K, leaf.b, m.bronzeDark, name, { x: 0, y: 0.015, z: t / 2, face: 1, r: 0.011, reach: 0.024 });
      leaf.handles.push(leafHandle(built, { name: 'hatch.back', motion: 'fixed' }));
    }
    turnery(ctx, f, w, levels[1] + 0.015, H - 0.035, 0.066);
  }
  return finishWindow(ctx, size, {
    type: 'casement', leaves: [leaf], api: swingSetters([leaf]), times: recommendedTimes('cabinetDoor'), info: { projection: D }, anchors: { leaf: leaf.node },
    solids: [solidSpan('box', -W / 2, W / 2, -0.08, H + 0.05, back - 0.05, wall - 0.003), solidSpan('lining', -W / 2, W / 2, 0, 0.03, wall, -wall)],
  });
}

function shutters(ctx) {
  const { K, m, g, name, n } = ctx;
  const size = measure(ctx, { depth: 0.1 });
  const { W, H } = size;
  const paint = K.swatch(ctx.opts.finish || 'slate', { roughness: 0.66 });
  const d = Math.min(size.depth, 0.12) / 2;
  const f = 0.03;
  n(moulding(K, g, m.oak, rectPath(-W / 2 + f, W / 2 - f, f, H - f), barProfile(0, f, -d, d), { closed: true }), 'lining');
  const t = 0.034;
  const w = (W - 2 * f - 0.009) / 2;
  const h = H - 2 * f - 0.008;
  const leaves = [1, -1].map((s) => {
    const leaf = hang(ctx, s > 0 ? 'left' : 'right', { s, x: -s * (W / 2 - f - 0.003), z: d, w, h, t, max: 172 * DEG, y0: f + 0.004 });
    const { b } = leaf;
    const stile = 0.052;
    const rails = [[0, 0.09], [h * 0.46, h * 0.46 + 0.062], [h - 0.062, h]];
    for (const sx of [-1, 1]) n(K.boxOn(b, paint, sx * (w - stile) / 2, 0, 0, stile, h, t), 'stile');
    for (const [y0, y1] of rails) n(K.boxOn(b, paint, 0, y0, 0, w - 2 * stile, y1 - y0, t), 'rail');
    const slats = [];
    for (let r = 0; r < 2; r++) {
      const [y0, y1] = [rails[r][1], rails[r + 1][0]];
      const count = Math.round((y1 - y0) / 0.036);
      for (let i = 0; i < count; i++) {
        const o = K.box(b, paint, 0, y0 + ((i + 0.5) * (y1 - y0)) / count, 0, w - 2 * stile + 0.004, 0.0075, 0.043);
        o.rotation.x = 42 * DEG;
        slats.push(o);
      }
    }
    fuse(K, b, slats, `${name}.louvre`);
    for (const y of [0.16, h - 0.16]) {
      n(K.box(b, m.castIron, -s * (w / 2 - 0.075), y, t / 2 + 0.002, 0.15, 0.024, 0.004), 'strap');
      n(K.cyl(leaf.node, m.castIron, 0, y, 0.003, 0.0085, 0.05, 12), 'pintle');
    }
    if (s > 0) n(K.boxOn(b, paint, w / 2, 0.002, -t / 2 - 0.004, 0.026, h - 0.004, 0.008), 'astragal');
    bothFaces(leaf, (face, z) => ringHandle(K, b, m.castIron, name, { x: s * (w / 2 - 0.026), y: h * 0.46 + 0.045, z: z - (face < 0 && s > 0 ? 0.008 : 0), face, r: 0.018, tube: 0.0034, boss: 0.013 }), { motion: 'fixed' });
    return leaf;
  });
  return finishWindow(ctx, size, { type: 'shutters', leaves, api: swingSetters(leaves), times: recommendedTimes('casementSwing'), info: { maxAngle: 172 * DEG }, anchors: { leaf: leaves[0].node, leafRight: leaves[1].node } });
}

function drapes(ctx) {
  const { K, m, g, name, n } = ctx;
  const size = measure(ctx, { depth: 0.12 });
  const { W, H } = size;
  const out = ctx.opts.opening ? size.depth / 2 + 0.075 : 0;
  const over = ctx.opts.opening ? 0.16 : 0;
  const span = W + 2 * over;
  const railY = H + (ctx.opts.opening ? 0.12 : -0.03);
  const drop = ctx.opts.drop ?? Math.min(railY - 0.02, ctx.opts.opening ? railY + (ctx.opts.opening.sill ?? 0) - 0.02 : railY - 0.02);
  n(K.rod(g, m.brass, [-span / 2 - 0.07, railY, out], [span / 2 + 0.07, railY, out], 0.013, 16), 'rail');
  for (const sx of [-1, 1]) {
    n(K.egg(g, m.brass, sx * (span / 2 + 0.09), railY, out, 0.028, 0.026, 0.026, 16), 'finial');
    if (ctx.opts.opening) n(K.rod(g, m.brass, [sx * (span / 2 + 0.03), railY, size.depth / 2], [sx * (span / 2 + 0.03), railY, out], 0.009, 10), 'bracket');
  }
  const w = span / 2;
  const folds = Math.max(4, Math.round(w / 0.125));
  const rings = 8;
  const travel = w * 0.8;
  const cloth = m[ctx.opts.cloth] || m.linen;
  const top = railY - 0.034;
  const slides = [];
  const halves = [1, -1].map((s, i) => {
    // The half hangs from its outer end; drawing it packs the folds tighter and deeper.
    const node = K.dynamic(g, `${name}.half.${i}`, -s * w, top, out);
    n(drape(K, node, cloth, { w, drop, s, folds, depth: 0.044, seed: i * 2.1 }), 'cloth');
    const own = [];
    for (let r = 0; r < rings; r++) {
      const hook = K.dynamic(g, `${name}.ring.${i}`, 0, railY, out);
      const o = n(K.ring(hook, m.brass, 0, 0, 0, 0.02, 0.0024, 20, 6), 'ring');
      o.rotation.set(0, PI / 2, 0);
      own.push(hook);
    }
    const edge = K.dynamic(g, `${name}.edge.${i}`, 0, 0, out);
    return { node, own, edge, s };
  });
  const setSlide = (i, v = 0) => {
    const half = halves[i];
    if (!half) return;
    const q = clamp(v, 0, travel);
    const k = (w - q) / w;
    half.node.scale.x = k;
    half.node.scale.z = 1 + 0.6 * (q / travel);
    half.edge.position.x = -half.s * q;
    for (let r = 0; r < rings; r++) half.own[r].position.x = -half.s * w + half.s * w * k * ((r + 0.5) / rings);
  };
  const setOpen = (v) => { setSlide(0, v); setSlide(1, v); };
  setOpen(0);
  halves.forEach((half, i) => {
    const y = Math.min(railY - 0.35, (ctx.opts.opening ? 1.35 - (ctx.opts.opening.sill ?? 0) : 1.35));
    slides.push({
      id: i ? 'right' : 'left', node: half.node, x: 0, y: top, z: out, along: [-half.s, 0, 0], min: 0, max: travel, mu: 0.25, w, h: drop, d: 0.1, sweep: false,
      handles: [{ anchor: { node: half.edge, name: i ? 'right.edge' : 'left.edge', at: [-half.s * 0.012, y, 0], y: [0, 1, 0], z: [0, 0, 1], kind: 'pull', motion: 'fixed', arm: 0, min: null, max: null, radius: 0.03, length: 0.1, returnTorque: null, handPose: 'handle_grip' }, note: { face: 1, sign: 0 } }],
    });
  });
  setOpen(0);
  return finishWindow(ctx, size, {
    type: 'curtain', slides, api: { setSlide, setOpen }, times: recommendedTimes('curtainSweep'), info: { travel, drop }, anchors: { left: halves[0].node, right: halves[1].node },
    solids: [solidSpan('rail', -span / 2 - 0.1, span / 2 + 0.1, railY - 0.03, railY + 0.03, out - 0.03, out + 0.03)],
  });
}

const BUILDERS = {
  'window.lancet': lancet, 'window.rose': rose, 'window.mullioned_casement': mullioned, 'window.oriel': oriel, 'window.jali': jali,
  'window.georgian_sash': sashWindow, 'window.victorian_sash': sashWindow, 'window.mashrabiya': mashrabiya, 'window.clerestory': clerestory,
  'window.shoji_screen': shojiWindow, 'window.shutters': shutters, 'window.picture': picture, 'window.curtain_wall': curtainWall, 'window.curtain': drapes,
};
const ARCHED = Object.freeze(['window.lancet', 'window.clerestory']);

/**
 * Window of the catalog, by `variant` id (`'window.georgian_sash'` or `'georgian_sash'`).
 * Options: `name`, `x`, `y`, `z`, `yaw`, `width`, `height`, `opening`, `head` for the two types
 * with arched heads, `diameter` for the rose, `projection` for bays, `finish`, `cloth`, `drop`,
 * `clearance: false` to leave out the swept volumes.
 */
export function createWindow(K, parent, opts = {}) {
  const id = opts.variant ? (opts.variant.includes('.') ? opts.variant : `window.${opts.variant}`) : 'window.georgian_sash';
  const build = Object.prototype.hasOwnProperty.call(BUILDERS, id) ? BUILDERS[id] : null;
  if (!build) throw new RangeError(`createWindow: unknown variant "${opts.variant}" (expected one of ${Object.keys(BUILDERS).join(', ')})`);
  return build(begin(K, parent, opts, 'Window', WINDOW_VARIANTS[id]));
}

export const WINDOW_CATALOG = Object.freeze({ createWindow });

/** Citations for the window rows beyond the shared registry. */
export const WINDOW_SOURCES = Object.freeze({
  ...OPERATION_SOURCES,
  VAM7321: 'Victoria and Albert Museum, record O7321, leaded stained glass panel, England, about 1220-70 (7.0 kg framed)',
  NDROSE: 'Friends of Notre-Dame de Paris, Rose windows (diameters of the transept roses, about 1260)',
  VAM1247653: 'Victoria and Albert Museum, record O1247653, leaded oak casement, France, 1575-1625',
  MET1457: 'The Metropolitan Museum of Art, object 1457, leaded casement, New England, 1600-1700',
  VAM39115: 'Victoria and Albert Museum, record O39115, oak house front with oriel, London, 1600',
  VAM8165: 'Victoria and Albert Museum, record O8165, stained glass oriel, England, about 1895',
  HULL: 'Hull City Council, The conservation and renewal of timber windows (glazing bar widths by date)',
  MET445978: 'The Metropolitan Museum of Art, object 445978, projecting mashrabiya, Egypt, 18th-19th century',
  MET445979: 'The Metropolitan Museum of Art, object 445979, mashrabiya screen, Egypt, 18th century',
  MET453241: 'The Metropolitan Museum of Art, object 453241, pierced marble jali, India, early 17th century (96.6 kg)',
  AAMA101: 'AAMA/NWWDA 101/I.S. 2-97 (1997), Voluntary specifications for windows (operating force)',
  TANIHATA: 'Tanihata Co., Kumiko basic specifications (lath and frame sizes)',
});

const lightSize = (w, h, basis, src, sill, fits, extra = {}) => ({ w, h, basis, src, sill, fits, ...extra });
const STAINED = { glassBlue: { material: 'sodaGlass' }, glassRuby: { material: 'sodaGlass' }, glassGold: { material: 'sodaGlass' }, glassPale: { material: 'sodaGlass' }, glassSea: { material: 'sodaGlass' }, sandstone: { material: 'sandstone' } };
// Cames are H-sections and iron casements slim angles, both drawn as full bars.
const LEAD = { came: { material: 'lead', fill: 0.35 }, casement: { material: 'wroughtIron', fill: 0.45 } };

/**
 * `dims` and `mass` describe the built object with its frame. `light` keeps the researched
 * opening: its size, the usual sill height and the sizes the type is made in.
 */
export const WINDOW_VARIANTS = defineVariants([
  designRow({
    id: 'window.lancet', family: 'window', form: 'stone', label: 'Lancet with stained medallions', factory: 'createWindow', options: { variant: 'window.lancet' },
    eraStart: 1180, eraEnd: 1300, culture: ['english', 'french'], style: 'early_gothic', size: [0.62, 0.2, 1.914], kg: 116,
    range: { w: [0.4, 1.3], d: [0.12, 0.45], h: [0.9, 4] }, materials: ['sandstone', 'sodaGlass', 'lead', 'castIron'], src: ['VAM7321', 'DESIGN'],
    light: lightSize(0.62, 1.9, 'est', 'VAM7321', 1.1, { w: [0.45, 1.2], h: [0.95, 3.8] }, { head: 'pointed' }), body: { material: STAINED, mesh: LEAD },
  }),
  designRow({
    id: 'window.rose', family: 'window', form: 'stone', label: 'Rose window of twelve petals', factory: 'createWindow', options: { variant: 'window.rose' },
    eraStart: 1200, eraEnd: 1500, culture: ['french', 'european'], style: 'rayonnant', status: 'reconstruction', size: [2.6, 0.3, 2.6], kg: 985,
    range: { w: [1.4, 13], d: [0.15, 0.8], h: [1.4, 13] }, materials: ['sandstone', 'sodaGlass'], src: ['NDROSE', 'DESIGN'],
    note: 'Built at room scale; the transept roses it follows are almost 13 m across.',
    light: lightSize(2.6, 2.6, 'est', 'NDROSE', 2.2, { w: [1.4, 13], h: [1.4, 13] }), body: { material: STAINED, mesh: LEAD },
  }),
  designRow({
    id: 'window.mullioned_casement', family: 'window', form: 'casement', label: 'Mullioned oak window with leaded casements', factory: 'createWindow', options: { variant: 'window.mullioned_casement' },
    eraStart: 1550, eraEnd: 1700, culture: ['english', 'french', 'american'], style: 'vernacular', size: [1.4, 0.185, 1.07], kg: 59.6,
    range: { w: [0.9, 1.6], d: [0.09, 0.34], h: [0.7, 1.9] }, materials: ['oak', 'wroughtIron', 'sodaGlass', 'lead'], src: ['VAM1247653', 'MET1457', 'DESIGN'],
    light: lightSize(1.32, 1.07, 'est', 'VAM1247653', 0.95, { w: [0.9, 1.5], h: [0.7, 1.8] }), body: { mesh: LEAD },
  }),
  designRow({
    id: 'window.oriel', family: 'window', form: 'glazed', label: 'Canted oak oriel', factory: 'createWindow', options: { variant: 'window.oriel' },
    eraStart: 1500, eraEnd: 1900, culture: ['english'], style: 'tudor', size: [1.818, 0.765, 2.252], kg: 217, status: 'reconstruction',
    range: { w: [1.2, 2.9], d: [0.35, 1.1], h: [1.5, 3.2] }, form: null, materials: ['oak', 'slateStone', 'sodaGlass', 'lead'], src: ['VAM39115', 'VAM8165', 'DESIGN'],
    light: lightSize(1.7, 1.65, 'est', 'VAM8165', 0.8, { w: [1.1, 2.6], h: [1.1, 2.4] }), body: { mesh: { ...LEAD, roof: { material: 'pine', fill: 0.8 }, corbel: { fill: 0.6 } } },
  }),
  designRow({
    id: 'window.jali', family: 'window', form: 'stone', label: 'Pierced marble screen', factory: 'createWindow', options: { variant: 'window.jali' },
    eraStart: 1560, eraEnd: 1750, culture: ['indian', 'mughal'], style: 'mughal', size: [0.673, 0.07, 1.23], kg: 99.5,
    range: { w: [0.45, 1.4], d: [0.05, 0.1], h: [0.6, 2.2] }, materials: ['marble'], src: ['MET453241', 'DESIGN'],
    light: lightSize(0.673, 1.23, 'rec', 'MET453241', 0.9, { w: [0.45, 1.3], h: [0.6, 2.1] }, { mass: { value: 96.6, basis: 'rec', src: 'MET453241' } }),
  }),
  designRow({
    id: 'window.georgian_sash', family: 'window', form: 'sash', label: 'Six-over-six sash', factory: 'createWindow', options: { variant: 'window.georgian_sash' },
    eraStart: 1700, eraEnd: 1840, culture: ['british', 'american'], style: 'georgian', size: [1.08, 0.25, 1.75], kg: 34,
    range: { w: [0.8, 1.5], d: [0.15, 0.34], h: [1.1, 2.6] }, materials: ['pine', 'sodaGlass', 'brass'], src: ['HULL', 'AAMA101', 'DESIGN'],
    light: lightSize(1, 1.75, 'est', 'HULL', 0.75, { w: [0.75, 1.4], h: [1.1, 2.5] }, { glazing: { cols: 3, rows: 2, bar: 0.022, horns: false } }), body: { material: { 'swatch.ivory': { material: 'pine' } } },
  }),
  designRow({
    id: 'window.victorian_sash', family: 'window', form: 'sash', label: 'Two-over-two sash with horns', factory: 'createWindow', options: { variant: 'window.victorian_sash' },
    eraStart: 1840, eraEnd: 1910, culture: ['british', 'american'], style: 'victorian', size: [1.08, 0.25, 1.9], kg: 35.6,
    range: { w: [0.8, 1.5], d: [0.15, 0.34], h: [1.1, 2.6] }, materials: ['pine', 'sodaGlass', 'brass'], src: ['HULL', 'AAMA101', 'DESIGN'],
    light: lightSize(1, 1.9, 'est', 'HULL', 0.6, { w: [0.75, 1.4], h: [1.1, 2.5] }, { glazing: { cols: 2, rows: 1, bar: 0.024, horns: true } }), body: { material: { 'swatch.ivory': { material: 'pine' } } },
  }),
  designRow({
    id: 'window.mashrabiya', family: 'window', form: 'lattice', label: 'Projecting mashrabiya with a hatch', factory: 'createWindow', options: { variant: 'window.mashrabiya' },
    eraStart: 1500, eraEnd: 1900, culture: ['egyptian', 'ottoman'], style: 'cairene', size: [0.877, 0.475, 1.402], kg: 63.8,
    range: { w: [0.6, 1.8], d: [0.3, 0.6], h: [0.9, 2.4] }, materials: ['beech', 'bronze'], src: ['MET445978', 'MET445979', 'DESIGN'],
    light: lightSize(0.787, 1.219, 'rec', 'MET445978', 0.9, { w: [0.6, 1.6], h: [0.9, 2.2] }), body: { material: { walnut: { material: 'beech' } } },
  }),
  designRow({
    id: 'window.clerestory', family: 'window', form: 'glazed', label: 'Clerestory light with a hopper', factory: 'createWindow', options: { variant: 'window.clerestory' },
    eraStart: 1860, eraEnd: 1940, culture: ['british', 'american', 'european'], style: 'institutional', size: [0.9, 0.135, 1.2], kg: 28.3,
    range: { w: [0.5, 1.8], d: [0.09, 0.3], h: [0.7, 2.2] }, materials: ['oak', 'sodaGlass', 'brass'], src: ['DESIGN'],
    light: lightSize(0.9, 1.2, 'est', 'DESIGN', 2.2, { w: [0.55, 1.7], h: [0.75, 2.1] }, { head: 'round' }),
  }),
  designRow({
    id: 'window.shoji_screen', family: 'window', label: 'Sliding shoji window', factory: 'createWindow', options: { variant: 'window.shoji_screen' },
    eraStart: 1400, eraEnd: null, culture: ['japanese'], style: 'sukiya', size: [1.6, 0.12, 1.05], kg: 12.5,
    range: { w: [0.9, 2.6], d: [0.08, 0.3], h: [0.6, 1.8] }, materials: ['cedar', 'paper', 'bronze'], src: ['TANIHATA', 'DESIGN'],
    light: lightSize(1.6, 1.05, 'est', 'TANIHATA', 0.45, { w: [0.9, 2.5], h: [0.6, 1.7] }), body: { material: { pine: { material: 'cedar' }, shojiPaper: { material: 'paper', fill: 0.15 } } },
  }),
  designRow({
    id: 'window.shutters', family: 'window', form: 'casement', label: 'Pair of louvred shutters', factory: 'createWindow', options: { variant: 'window.shutters' },
    eraStart: 1750, eraEnd: null, culture: ['french', 'italian', 'mediterranean'], style: 'louvred', size: [1, 0.13, 1.4], kg: 19.7,
    range: { w: [0.6, 1.5], d: [0.08, 0.32], h: [0.7, 2.5] }, materials: ['pine', 'oak', 'castIron'], src: ['DESIGN'],
    light: lightSize(1, 1.4, 'est', 'DESIGN', 0.9, { w: [0.6, 1.5], h: [0.7, 2.4] }), body: { material: { 'swatch.slate': { material: 'pine' }, 'swatch.umber': { material: 'pine' }, 'swatch.ivory': { material: 'pine' }, 'swatch.accent': { material: 'pine' } } },
  }),
  designRow({
    id: 'window.picture', family: 'window', form: 'glazed', label: 'Picture window', factory: 'createWindow', options: { variant: 'window.picture' },
    eraStart: 1935, eraEnd: null, culture: ['american', 'international'], style: 'mid_century', size: [2.5, 0.22, 1.5], kg: 83.9,
    range: { w: [1, 4], d: [0.1, 0.32], h: [0.9, 2.8] }, materials: ['walnut', 'sodaGlass', 'stainlessSteel'], src: ['DESIGN'],
    light: lightSize(2.4, 1.5, 'est', 'DESIGN', 0.7, { w: [1, 3.8], h: [0.9, 2.7] }),
  }),
  designRow({
    id: 'window.curtain_wall', family: 'window', form: 'glazed', label: 'Curtain-wall bays with a vent', factory: 'createWindow', options: { variant: 'window.curtain_wall' },
    eraStart: 1950, eraEnd: null, culture: ['american', 'international'], style: 'international', size: [3.6, 0.156, 3], kg: 240,
    range: { w: [2, 6], d: [0.14, 0.3], h: [2.2, 4.5] }, materials: ['aluminium', 'sodaGlass', 'steel'], src: ['DESIGN'],
    light: lightSize(3.6, 3, 'est', 'DESIGN', 0, { w: [2, 6], h: [2.2, 4.5] }),
    body: { material: { steel: { material: 'aluminium', fill: 0.22 }, 'swatch.slate': { material: 'aluminium', fill: 0.3 } } },
  }),
  designRow({
    id: 'window.curtain', family: 'window', label: 'Pair of curtains on a brass rail', factory: 'createWindow', options: { variant: 'window.curtain' },
    eraStart: 1800, eraEnd: null, culture: ['european', 'american'], style: 'domestic', size: [1.935, 0.119, 2.21], kg: 5.9,
    range: { w: [1, 4.4], d: [0.05, 0.4], h: [0.9, 3.4] }, materials: ['linen', 'brass'], src: ['DESIGN'],
    light: lightSize(1.7, 2.2, 'est', 'DESIGN', 0, { w: [0.7, 3.6], h: [0.8, 3.2] }), body: { mesh: { cloth: { material: 'linen', fill: 0.45 }, rail: { fill: 0.3 } } },
  }),
], { sources: WINDOW_SOURCES });
