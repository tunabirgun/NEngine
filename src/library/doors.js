/**
 * NEngine Door Catalog — 14 operable doors from the fourteenth century to the present, with two
 * small relatives, a cabinet and a chest of drawers
 *
 * `createDoor(K, parent, { variant })` builds a leaf or pair in its frame, floor at y = 0, centred
 * on x = 0 with the wall's middle at z = 0. Leaves open toward +Z unless the type opens the other
 * way; `hinge: 'right'` mirrors a single leaf. Pass `opening` (see `fitOpening`) to size the door
 * to a hole in a wall. `userData.api` holds the setters: `setOpen(rad)` for every leaf,
 * `setLeaf(i, rad)`, `setHandle(rad)` from rest to `latch.release`, `setSlide(m)`,
 * `setTurn(rad)`. `userData.info.operation` tells a character how to work it (`openings.js`).
 */

import { tagSurface } from '../validation/spatial_tags.js';
import { hash01 } from '../core/math.js';
import { OPERATION_SOURCES } from '../kinematics/leaf_dynamics.js';
import { solidSpan } from './common.js';
import { closerFor, defineVariants, designRow } from './physical.js';
import {
  bar, barProfile, brightSteel, buttHinges, circlePath, clipPolygon, fieldedPanel, fuse, keyhole, knobHandle, leverHandle, moulding, openingPath,
  openingTop, plate, rectPath, ringHandle, starPath, strapHinge, tubePull,
} from './joinery.js';
import { UNDER, begin, bothFaces, finishOpening, hang, leafHandle, recommendedTimes, swingSetters } from './openings.js';

const PI = Math.PI;
const DEG = PI / 180;
const { sin, cos } = Math;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

const SWING = recommendedTimes('handleTurn', 'unlatchLag', 'swingOpen', 'pullOpen', 'handleReturn', 'passThrough', 'closeBrisk', 'closeTrailing', 'pushEntry', 'pullExit');
const KNOB = recommendedTimes('knobTurn', 'unlatchLag', 'swingOpen', 'pullOpen', 'handleReturn', 'passThrough', 'closeBrisk', 'closeTrailing', 'pushEntry', 'pullExit');
const CLOSER = recommendedTimes('handleTurn', 'unlatchLag', 'swingOpen', 'pullOpen', 'handleReturn', 'passThrough', 'closerSweep', 'pushEntry', 'pullExit');
const SLIDE = recommendedTimes('slideDoor');

// ── Shared construction ──────────────────────────────────────────────────────

/*
 * Clear opening and leaf size. A hole in a wall fixes the frame and the leaf follows; without
 * one the leaf's recorded size fixes the frame. `head` is the shape the leaf itself takes; a
 * round-headed hole over a square leaf keeps the arch for a lunette above a transom.
 */
function measure(ctx, { lining, gap = 0.003, leaves = 1, shapes = false, depth = 0.13, transom = 0.07 }) {
  const { row, opts, name } = ctx;
  const hole = opts.opening;
  let W;
  let H;
  let head = 'square';
  let lunette = null;
  if (hole) {
    W = hole.w;
    H = hole.h;
    if (hole.arch !== 'square') {
      if (shapes) head = hole.arch;
      else { lunette = { w: W, rise: W / 2 }; H = H - W / 2 + lining - transom; }
    }
  } else {
    if (shapes) head = opts.head ?? row.leaf.head ?? 'square';
    W = leaves * (opts.leafWidth ?? row.leaf.w) + (leaves + 1) * gap + 2 * lining;
    H = (opts.leafHeight ?? row.leaf.h) + UNDER + gap + lining;
  }
  const w = (W - 2 * lining - (leaves + 1) * gap) / leaves;
  const h = H - lining - gap - UNDER;
  const { fits } = row.leaf;
  for (const [v, range, what] of [[w, fits.w, 'wide'], [h, fits.h, 'high']]) {
    if (v < range[0] - 1e-6 || v > range[1] + 1e-6) throw new RangeError(`createDoor ${name}: ${row.id} would need a leaf ${v.toFixed(3)} m ${what}; it is made from ${range[0]} to ${range[1]} m`);
  }
  return { W, H, w, h, gap, lining, head, lunette, clear: W - 2 * lining, clearH: H - lining, depth: hole?.depth ?? opts.wallDepth ?? depth };
}

/** Lining, stop bead and architraves as mitred sections carried round the opening. */
function casing(ctx, size, { material, architrave = null, stop = null, front = true, back = true, profile = null }) {
  const { K, g, n } = ctx;
  const { clear, clearH, lining, head, depth } = size;
  const d = depth / 2;
  const path = openingPath(clear, clearH, head);
  n(moulding(K, g, material, path, profile || barProfile(0, lining, -d, d)), 'lining');
  if (stop) n(moulding(K, g, material, path, barProfile(-0.013, 0.013, stop[0], stop[1])), 'stop');
  if (architrave) {
    const { section, material: skin = material } = architrave;
    const reveal = architrave.reveal ?? 0.006;
    if (front) n(moulding(K, g, skin, path, section.map(([o, z]) => [o + reveal, d + z])), 'architrave');
    if (back) n(moulding(K, g, skin, path, section.map(([o, z]) => [o + reveal, -d - z])), 'architrave');
  }
  const wide = clear / 2;
  const edge = lining + (architrave ? Math.max(0, ...architrave.section.map((p) => p[0])) - lining + 0.006 : 0);
  // Collision boxes stop at the lining: a face architrave lies on the wall, not in it.
  const box = Math.max(lining, 0.02);
  const spring = head === 'square' ? clearH : clearH - clear / 2;
  return {
    edge,
    solids: [
      solidSpan('jambLeft', -wide - box, -wide, 0, spring, -d, d),
      solidSpan('jambRight', wide, wide + box, 0, spring, -d, d),
      ...(head === 'square' ? [solidSpan('head', -wide - box, wide + box, clearH, clearH + box, -d, d)] : []),
    ],
  };
}

// Glazed half circle above a square leaf in a round-headed hole.
function lunette(ctx, size, material) {
  if (!size.lunette) return;
  const { K, g, m, n } = ctx;
  const { w, rise } = size.lunette;
  const y = size.H - size.lining;
  const bars = [];
  const t = 0.05;
  const r = rise - 0.045;
  const arc = (q) => [...openingPath(2 * q, q, 'round', { y0: 0 }).slice(1, -1)];
  n(plate(K, g, material, rectPath(-w / 2, w / 2, 0, 0.07), -size.depth / 2, size.depth / 2, { y }), 'transom');
  n(moulding(K, g, material, arc(r), barProfile(0, rise - r, -t, t), { y: y + 0.07 }), 'lunetteFrame');
  n(plate(K, g, m.nightGlass, arc(r), -0.003, 0.003, { y: y + 0.07 }), 'glass');
  for (let i = 1; i < 6; i++) {
    const a = (PI * i) / 6;
    bars.push(bar(K, g, material, [0.13 * cos(a), y + 0.07 + 0.13 * sin(a)], [r * cos(a), y + 0.07 + r * sin(a)], 0.018, 0.03));
  }
  bars.push(plate(K, g, material, arc(0.14), -0.015, 0.015, { y: y + 0.07 }));
  fuse(K, g, bars, `${ctx.name}.lunetteBars`);
}

const handOf = (opts) => (opts.hinge === 'right' ? -1 : 1);

const jambPair = (ctx, size, spec) => [
  hang(ctx, 'left', { s: 1, x: -size.clear / 2 + size.gap, ...spec }),
  hang(ctx, 'right', { s: -1, x: size.clear / 2 - size.gap, ...spec }),
];

/** Stiles, rails and fielded panels. `rails` lists `[bottom, top]` from the foot up. */
function framedLeaf(ctx, leaf, { stile, rails, cols = 2, muntin = 0.09, material, panel = material, slope = 0.035, bead = 0.014, field = 0.42 }) {
  const { K, n } = ctx;
  const { b, w, h, t } = leaf;
  const inner = w - 2 * stile;
  for (const sx of [-1, 1]) n(K.boxOn(b, material, (sx * (w - stile)) / 2, 0, 0, stile, h, t), 'stile');
  for (const [a, c] of rails) n(K.boxOn(b, material, 0, a, 0, inner, c - a, t), 'rail');
  const cells = [];
  const beads = [];
  const rim = t * 0.24;
  for (let r = 0; r + 1 < rails.length; r++) {
    const [y0, y1] = [rails[r][1], rails[r + 1][0]];
    const count = Array.isArray(cols) ? cols[r] : cols;
    const cw = (inner - (count - 1) * muntin) / count;
    for (let c = 0; c < count; c++) {
      const x = -inner / 2 + cw / 2 + c * (cw + muntin);
      if (c) n(K.boxOn(b, material, x - cw / 2 - muntin / 2, y0, 0, muntin, y1 - y0, t), 'muntin');
      n(fieldedPanel(K, b, panel, x, (y0 + y1) / 2, 0, cw, y1 - y0, { rim, field: t * field, slope }), 'panel');
      if (bead) {
        for (const f of [1, -1]) {
          const section = [[0, t / 2], [-bead * 0.25, t / 2], [-bead * 0.8, rim + (t / 2 - rim) * 0.45], [-bead, rim], [0, rim]].map(([o, z]) => [o, z * f]);
          beads.push(moulding(K, b, material, rectPath(x - cw / 2, x + cw / 2, y0, y1), section, { closed: true }));
        }
      }
      cells.push({ x, y: (y0 + y1) / 2, w: cw, h: y1 - y0, row: r, col: c });
    }
  }
  if (beads.length) fuse(K, b, beads, `${ctx.name}.bead`);
  return cells;
}

const GEORGIAN = [[0, 0], [0, 0.012], [0.024, 0.012], [0.031, 0.019], [0.066, 0.021], [0.078, 0.03], [0.108, 0.034], [0.108, 0]];

function finishDoor(ctx, size, frame, leaves, { type, times, gazeY = 1.5, info = {}, max }) {
  const { clear, clearH } = size;
  const [first] = leaves;
  const active = leaves.find((l) => l.handles.length) || first;
  const grip = [active.x + active.s * (active.w - 0.07), 1, active.z];
  return finishOpening(ctx, {
    type, leaves, solids: frame.solids, times,
    api: swingSetters(leaves), gaze: [grip, [0, gazeY, 0]],
    info: { leafWidth: first.w, leafHeight: first.h, thickness: first.t, clearWidth: clear, clearHeight: clearH, maxAngle: max ?? first.max, ...info },
    anchors: { leaf: first.node, ...(leaves[1] ? { leafRight: leaves[1].node } : {}) },
  });
}

// ── Hinged leaves ────────────────────────────────────────────────────────────

function plankGreat(ctx) {
  const { K, m, g, name, n } = ctx;
  const size = measure(ctx, { lining: 0.11, shapes: true, depth: 0.18 });
  const d = size.depth / 2;
  const { w, h, head } = size;
  const path = openingPath(size.clear, size.clearH, head);
  n(moulding(K, g, m.ashlar, path, [[0, -d], [0.11, -d], [0.11, d], [0.045, d], [0, d - 0.045]], { block: true }), 'surround');
  const s = handOf(ctx.opts);
  const t = 0.056;
  const leaf = hang(ctx, 'leaf', { s, x: (-s * size.clear) / 2 + s * size.gap, z: d - 0.048, w, h, t, max: 95 * DEG });
  const { b } = leaf;
  const boards = Math.max(4, Math.round(w / 0.23));
  const bw = w / boards;
  const face = t / 2;
  for (let i = 0; i < boards; i++) {
    const [x0, x1] = [-w / 2 + i * bw + 0.0012, -w / 2 + (i + 1) * bw - 0.0012];
    const top = [];
    for (let k = 0; k <= 6; k++) { const x = x0 + ((x1 - x0) * k) / 6; top.push([x, openingTop(w, h, head, x)]); }
    n(plate(K, b, m.oak, [[x0, 0], ...top, [x1, 0]], face - 0.028, face, { bevel: 0.0045 }), 'plank');
  }
  const spring = head === 'square' ? h : h - w / 2;
  const rows = [0.3, Math.min(1.02, spring * 0.62), Math.min(spring - 0.1, h - 0.3)];
  for (const y of rows) n(plate(K, b, m.oak, rectPath(-w / 2 + 0.05, w / 2 - 0.05, y - 0.08, y + 0.08), -face, face - 0.028, { bevel: 0.009 }), 'ledge');
  for (const y of [rows[0], rows[2]]) n(strapHinge(K, b, m.castIron, `${name}.strap`, { x: (-s * w) / 2, y, z: face, face: 1, s, length: w * 0.82, h: 0.058 }), 'strap');
  const studs = [];
  for (let i = 0; i < boards; i++) for (const dy of [-0.045, 0.045]) if (s * (-w / 2 + (i + 0.5) * bw) < w / 2 - bw) studs.push(K.egg(b, m.castIron, -w / 2 + (i + 0.5) * bw, rows[1] + dy, face, 0.013, 0.013, 0.009, 8));
  fuse(K, b, studs, `${name}.stud`);
  const x = s * (w / 2 - 0.15);
  const y = 1.12;
  n(K.box(b, m.oak, s * (w / 2 - 0.17), y + 0.03, -face - 0.026, 0.27, 0.17, 0.052), 'stockLock');
  // Packing brings the lock case level with the ledge below it.
  n(K.box(b, m.oak, s * (w / 2 - 0.17), y + 0.0475, -face / 2, 0.25, 0.135, face + 0.002), 'stockLock');
  bothFaces(leaf, (f) => ringHandle(K, b, m.castIron, name, { x, y: f > 0 ? y : y + 0.05, z: f > 0 ? face : -face - 0.052, face: f, r: 0.052, tube: 0.0075, boss: 0.042 }), { motion: 'turn', turn: 45 * DEG, both: true, returnTorque: 0.4 });
  leaf.latch = { release: 38 * DEG, angle: 3 * DEG };
  const wide = size.clear / 2;
  const frame = { solids: [solidSpan('jambLeft', -wide - 0.11, -wide, 0, spring, -d, d), solidSpan('jambRight', wide, wide + 0.11, 0, spring, -d, d)] };
  return finishDoor(ctx, size, frame, [leaf], { type: 'hinged', times: SWING });
}

function sixPanel(ctx) {
  const { K, m, n, name, g } = ctx;
  const size = measure(ctx, { lining: 0.032, depth: 0.14 });
  const paint = K.swatch('ivory', { roughness: 0.62 });
  const t = 0.044;
  const d = size.depth / 2;
  const frame = casing(ctx, size, { material: paint, architrave: { section: GEORGIAN }, stop: [d - t - 0.03, d - t - 0.001] });
  lunette(ctx, size, paint);
  for (const sx of [-1, 1]) for (const f of [1, -1]) n(K.boxOn(g, paint, sx * (size.clear / 2 + 0.066), 0, f * (d + 0.02), 0.116, 0.19, 0.04), 'plinth');
  const s = handOf(ctx.opts);
  const leaf = hang(ctx, 'leaf', { s, x: (-s * size.clear) / 2 + s * size.gap, z: d, w: size.w, h: size.h, t, max: 100 * DEG });
  const { h, b, w } = leaf;
  const k = h / 1.981;
  framedLeaf(ctx, leaf, {
    stile: 0.108, muntin: 0.098, material: m.mahogany, slope: 0.036,
    rails: [[0, 0.225 * k], [0.79 * k, 0.985 * k], [1.575 * k, 1.68 * k], [h - 0.108, h]],
  });
  buttHinges(K, leaf.node, m.brass, name, [0.24, h / 2, h - 0.24], { z: 0.003 });
  bothFaces(leaf, (f, z) => knobHandle(K, b, m.brass, name, { x: s * (w / 2 - 0.055), y: 0.9 * k, z, face: f }), { motion: 'turn', turn: 85 * DEG, both: true, returnTorque: 0.35 });
  for (const f of [1, -1]) keyhole(K, b, m.brass, m.recess, name, { x: s * (w / 2 - 0.055), y: 0.9 * k - 0.078, z: (f * t) / 2, face: f });
  leaf.latch = { release: 60 * DEG, angle: 2.5 * DEG };
  return finishDoor(ctx, size, frame, [leaf], { type: 'hinged', times: KNOB });
}

function oakGrid(ctx) {
  const { K, m, name, n } = ctx;
  const size = measure(ctx, { lining: 0.095, depth: 0.12 });
  const d = size.depth / 2;
  const frame = casing(ctx, size, { material: m.oak, profile: [[0, -d], [0.095, -d], [0.095, d], [0.026, d], [0, d - 0.026]] });
  lunette(ctx, size, m.oak);
  const t = 0.034;
  const s = handOf(ctx.opts);
  const leaf = hang(ctx, 'leaf', { s, x: (-s * size.clear) / 2 + s * size.gap, z: d - 0.028, w: size.w, h: size.h, t, max: 100 * DEG });
  const { b, h, w } = leaf;
  const rows = 5;
  const rail = 0.066;
  const cell = (h - rail * (rows + 1) - 0.04) / rows;
  const rails = [[0, rail + 0.04]];
  for (let i = 1; i <= rows; i++) { const y = rails[i - 1][1] + cell; rails.push([y, y + rail]); }
  rails[rows][1] = h;
  framedLeaf(ctx, leaf, { stile: 0.068, muntin: 0.052, cols: 3, rails, material: m.oak, slope: 0.022, bead: 0.009, field: 0.4 });
  for (const y of [rails[1][0] + rail / 2, rails[4][0] + rail / 2]) n(strapHinge(K, b, m.castIron, `${name}.strap`, { x: (-s * w) / 2, y, z: t / 2, face: 1, s, length: 0.24, h: 0.04, t: 0.005 }), 'strap');
  const y = rails[2][1] + 0.012;
  bothFaces(leaf, (f, z) => ringHandle(K, b, m.castIron, name, { x: s * (w / 2 - 0.047), y, z, face: f, r: 0.034, tube: 0.005, boss: 0.024 }), { motion: 'turn', turn: 40 * DEG, both: true, returnTorque: 0.25 });
  leaf.latch = { release: 32 * DEG, angle: 3 * DEG };
  return finishDoor(ctx, size, frame, [leaf], { type: 'hinged', times: SWING });
}

// Panel outline with stepped shoulders under a flattened arch, clockwise.
function shoulderPath(x0, x1, y0, y1) {
  const a = (x1 - x0) * 0.13;
  const rise = (x1 - x0) * 0.24;
  const ys = y1 - rise - a * 0.6;
  const pts = [[x0, y0], [x0, ys], [x0 + a, ys], [x0 + a, ys + a * 0.6]];
  const cx = (x0 + x1) / 2;
  const rx = (x1 - x0) / 2 - a;
  for (let i = 1; i < 20; i++) pts.push([cx - rx * cos((PI * i) / 20), ys + a * 0.6 + rise * sin((PI * i) / 20)]);
  return [...pts, [x1 - a, ys + a * 0.6], [x1 - a, ys], [x1, ys], [x1, y0]];
}

// Fan of lobes springing from a point, the shell that crowns a Regence panel.
function shell(K, parent, material, x, y, z, r, lobes = 7) {
  const parts = [K.egg(parent, material, x, y, z, r * 0.24, r * 0.2, 0.011, 10)];
  for (let i = 0; i < lobes; i++) {
    const a = PI * (0.1 + (0.8 * i) / (lobes - 1));
    const o = K.egg(parent, material, x + cos(a) * r * 0.56, y + sin(a) * r * 0.56, z, r * 0.42, r * 0.13, 0.009, 10);
    o.rotation.z = a;
    parts.push(o);
  }
  return parts;
}

function salonPair(ctx) {
  const { K, m, g, name, n } = ctx;
  const size = measure(ctx, { lining: 0.036, leaves: 2, depth: 0.16 });
  const paint = K.swatch('ivory', { roughness: 0.58 });
  const t = 0.045;
  const d = size.depth / 2;
  const section = [[0, 0], [0, 0.014], [0.03, 0.014], [0.036, 0.026], [0.086, 0.03], [0.1, 0.046], [0.132, 0.05], [0.132, 0]];
  const frame = casing(ctx, size, { material: paint, architrave: { section }, stop: [d - t - 0.03, d - t - 0.001] });
  lunette(ctx, size, paint);
  const path = openingPath(size.clear, size.clearH);
  for (const f of [1, -1]) n(moulding(K, g, m.gold, path, [[0.034, d + 0.012], [0.046, d + 0.012], [0.046, d + 0.031], [0.04, d + 0.034], [0.034, d + 0.029]].map(([o, z]) => [o, z * f])), 'gilt');
  const leaves = jambPair(ctx, size, { z: d, w: size.w, h: size.h, t, max: 100 * DEG });
  for (const leaf of leaves) {
    const { b, w, h, s } = leaf;
    n(K.boxOn(b, paint, 0, 0, 0, w, h, t), 'slab');
    const k = h / 3.048;
    const inset = 0.082;
    const [x0, x1] = [-w / 2 + inset, w / 2 - inset];
    const outlines = [rectPath(x0, x1, 0.2 * k, 0.8 * k), rectPath(x0, x1, 0.9 * k, 1.12 * k), shoulderPath(x0, x1, 1.22 * k, h - 0.12)];
    const gilt = [];
    const relief = [];
    for (const f of [1, -1]) {
      const z = (f * t) / 2;
      for (const o of outlines) {
        relief.push(moulding(K, b, paint, o, [[0, 0], [0, 0.005], [-0.01, 0.016], [-0.026, 0.017], [-0.034, 0.006], [-0.036, 0]].map(([a, c]) => [a, z + f * c]), { closed: true }));
        gilt.push(moulding(K, b, m.gold, o, [[-0.038, 0], [-0.039, 0.009], [-0.045, 0.012], [-0.051, 0.009], [-0.052, 0]].map(([a, c]) => [a, z + f * c]), { closed: true }));
      }
      gilt.push(...shell(K, b, m.gold, 0, h - 0.32, z + f * 0.004, 0.11), ...shell(K, b, m.gold, 0, 0.98 * k, z + f * 0.004, 0.075));
      const foot = shell(K, b, m.gold, 0, 0.36 * k, z + f * 0.004, 0.085);
      gilt.push(...foot);
    }
    fuse(K, b, relief, `${name}.relief`);
    fuse(K, b, gilt, `${name}.gilt`);
    buttHinges(K, leaf.node, m.gold, name, [0.3, h * 0.38, h * 0.68, h - 0.3], { z: 0.003, r: 0.008, length: 0.13 });
    if (s > 0) {
      // The leading leaf carries the astragal that covers the joint, and the espagnolette.
      const ex = w / 2 - 0.043;
      n(K.boxOn(b, paint, w / 2, 0.004, t / 2 + 0.005, 0.042, h - 0.008, 0.01), 'astragal');
      n(K.cylOn(b, m.gold, ex, 0.05, -t / 2 - 0.016, 0.0075, h - 0.1, 12), 'espagnolette');
      const guides = [0.35, 0.8, 1.35, 1.9, 2.5].map((y) => K.box(b, m.gold, ex, y * k, -t / 2 - 0.011, 0.034, 0.03, 0.022));
      fuse(K, b, guides, `${name}.guide`);
      bothFaces(leaf, (f, z) => knobHandle(K, b, m.gold, name, { x: ex, y: 1.03 * k, z: f > 0 ? z : z - 0.022, face: f, r: 0.026, reach: 0.056 }), { motion: 'turn', turn: 90 * DEG, both: true, returnTorque: 0 });
      leaf.latch = { release: 80 * DEG, angle: 2 * DEG };
    } else {
      bothFaces(leaf, (f, z) => knobHandle(K, b, m.gold, name, { x: -w / 2 + 0.043, y: 1.03 * k, z, face: f, r: 0.026, reach: 0.056 }), { motion: 'fixed' });
    }
  }
  return finishDoor(ctx, size, frame, leaves, { type: 'double', times: KNOB, gazeY: 1.6 });
}

// Paired scrolls with lobed leaves on a stem: the arabesque at the engine's level of abstraction.
function arabesque(K, parent, material, x, y0, y1, half, z, pairs) {
  const parts = [K.pipe(parent, material, [[x, y0, z], [x, (y0 + y1) / 2, z], [x, y1, z]], 0.0095, 10)];
  const step = (y1 - y0) / (pairs + 0.4);
  for (let i = 0; i < pairs; i++) {
    const y = y0 + step * (i + 0.62);
    const shrink = i === pairs - 1 ? 0.78 : 1;
    const R = Math.min(half * 0.46, step * 0.5) * shrink;
    for (const sx of [-1, 1]) {
      const cx = x + sx * R * 1.08;
      const pts = [[x, y - step * 0.52, z]];
      for (let k = 0; k <= 12; k++) {
        const u = k / 12;
        const a = PI * 1.02 + u * PI * 1.75;
        const r = R * (1 - 0.68 * u);
        pts.push([cx - sx * -r * cos(a), y + r * sin(a) * -1, z]);
      }
      parts.push(K.pipe(parent, material, pts, 0.0078, 9, false, 44));
      for (const [ax, ay, turn, len] of [[0, 0, 0.7, 0.42], [0.14, 0.26, 2.3, 0.34], [0.74, 0.86, 0.9, 0.5], [0.8, -0.82, -0.8, 0.46], [-0.42, 0.98, 2.2, 0.34]]) {
        const leaf = K.egg(parent, material, cx + sx * R * ax, y + R * ay, z, R * len, R * len * 0.42, 0.012, 10);
        leaf.rotation.z = sx * turn;
        parts.push(leaf);
      }
    }
  }
  const bud = K.egg(parent, material, x, y1 + half * 0.05, z, half * 0.15, half * 0.26, 0.014, 12);
  return [...parts, bud];
}

function carvedLeaf(ctx) {
  const { K, m, name, n } = ctx;
  const size = measure(ctx, { lining: 0.07, depth: 0.13 });
  const d = size.depth / 2;
  const wood = m.walnut;
  const frame = casing(ctx, size, { material: wood, profile: [[0, -d], [0.07, -d], [0.07, d], [0.05, d], [0.044, d - 0.01], [0.02, d - 0.01], [0.014, d], [0, d]] });
  lunette(ctx, size, wood);
  const s = handOf(ctx.opts);
  const t = 0.064;
  const leaf = hang(ctx, 'leaf', { s, x: (-s * size.clear) / 2 + s * size.gap, z: d - 0.012, w: size.w, h: size.h, t, max: 100 * DEG });
  const { b, w, h } = leaf;
  const k = h / 2.083;
  const stile = 0.086;
  const rails = [[0, 0.1 * k], [0.5 * k, 0.585 * k], [1.6 * k, 1.685 * k], [h - 0.09, h]];
  const cells = framedLeaf(ctx, leaf, { stile, cols: 1, rails, material: wood, slope: 0.012, bead: 0.02, field: 0.3 });
  const z = t * 0.3;
  const relief = [];
  // Running lozenges along the frame.
  const face = t / 2;
  const run = [];
  const lozenge = (x, y, a) => run.push(plate(K, b, wood, [[x - a, y], [x, y + a * 1.35], [x + a, y], [x, y - a * 1.35]], face - 0.001, face + 0.006, { bevel: 0.0035 }));
  const count = Math.round(h / 0.074);
  for (let i = 0; i < count; i++) for (const sx of [-1, 1]) lozenge(sx * (w / 2 - stile / 2), (h * (i + 0.5)) / count, 0.021);
  for (const [a, c] of rails.slice(1, 3)) for (let i = -3; i <= 3; i++) lozenge((i * (w - 2 * stile)) / 7.4, (a + c) / 2, 0.021);
  fuse(K, b, run, `${name}.lozenge`);
  const [low, mid, top] = cells;
  // Middle field: a pointed niche filled with scrolls.
  const iw = mid.w - 0.09;
  const ih = mid.h - 0.08;
  const y0 = mid.y - ih / 2;
  relief.push(moulding(K, b, wood, openingPath(iw, ih, 'pointed', { y0 }), [[0, z], [0, z + 0.011], [0.01, z + 0.014], [0.02, z + 0.008], [0.022, z]]));
  relief.push(plate(K, b, wood, rectPath(-iw / 2 - 0.018, iw / 2 + 0.018, y0 - 0.018, y0), z - 0.002, z + 0.012));
  relief.push(...arabesque(K, b, wood, 0, y0 + 0.01, y0 + ih * 0.8, iw / 2, z + 0.003, 3));
  for (const sx of [-1, 1]) relief.push(plate(K, b, wood, starPath(sx * (iw / 2 - 0.02), mid.y + ih / 2 - 0.05, 0.042, 0.022, 8), z - 0.001, z + 0.01, { bevel: 0.004 }));
  // Upper field: a lobed cartouche.
  const cw = top.w - 0.1;
  const ch = top.h * 0.5;
  const lobed = [];
  for (let i = 0; i <= 12; i++) lobed.push([-cw / 2 + ch / 2 - (ch / 2) * sin((PI * i) / 12), top.y - (ch / 2) * cos((PI * i) / 12)]);
  for (let i = 0; i <= 12; i++) lobed.push([cw / 2 - ch / 2 + (ch / 2) * sin((PI * i) / 12), top.y + (ch / 2) * cos((PI * i) / 12)]);
  relief.push(moulding(K, b, wood, lobed, [[-0.01, z], [-0.008, z + 0.009], [0, z + 0.013], [0.008, z + 0.009], [0.01, z]], { closed: true }));
  for (let i = -3; i <= 3; i++) {
    const o = K.egg(b, wood, i * cw * 0.105, top.y + (i % 2 ? 0.012 : -0.006), z + 0.002, 0.036, 0.0145, 0.012, 10);
    o.rotation.z = i % 2 ? 0.8 : -0.5;
    relief.push(o);
  }
  // Lower field: eight-pointed star in a ring of petals.
  const R = Math.min(low.w, low.h) * 0.4;
  relief.push(plate(K, b, wood, starPath(0, low.y, R * 0.52, R * 0.34, 8), z - 0.001, z + 0.013, { bevel: 0.006 }));
  relief.push(moulding(K, b, wood, circlePath(0, low.y, R, 40), [[-0.009, z], [-0.006, z + 0.009], [0.004, z + 0.009], [0.008, z]], { closed: true }));
  for (let i = 0; i < 16; i++) {
    const a = (PI * (i + 0.5)) / 8;
    const o = K.egg(b, wood, R * 0.76 * cos(a), low.y + R * 0.76 * sin(a), z + 0.001, R * 0.2, R * 0.085, 0.009, 8);
    o.rotation.z = a;
    relief.push(o);
  }
  fuse(K, b, relief, `${name}.relief`);
  for (const y of [0.05, h - 0.05]) n(K.cyl(leaf.node, m.castIron, 0, y, -t / 2, 0.016, 0.09, 14), 'pin');
  const hx = s * (w / 2 - 0.047);
  bothFaces(leaf, (f) => ringHandle(K, b, m.bronzeDark, name, { x: hx, y: 1.13 * k, z: (f * t) / 2, face: f, r: 0.04, tube: 0.006, boss: 0.028 }), { motion: 'fixed' });
  return finishDoor(ctx, size, frame, [leaf], { type: 'hinged', times: recommendedTimes('swingOpen', 'pullOpen', 'passThrough', 'closeBrisk', 'closeTrailing') });
}

// Twelve-fold rosette of separate raised pieces; the ground shows between them as inlaid lines.
function rosette(K, parent, stars, petals, x, y, R, z, n = 12) {
  const dark = [plate(K, parent, stars, starPath(x, y, R * 0.36, R * 0.2, n), z, z + 0.005)];
  const warm = [];
  const half = PI / n;
  const at = (r, a) => [x + r * cos(a), y + r * sin(a)];
  for (let i = 0; i < n; i++) {
    const a = PI / 2 + (2 * i + 1) * half;
      warm.push(plate(K, parent, petals, [at(R * 0.255, a), at(R * 0.42, a + half * 0.74), at(R * 0.72, a + half * 0.6), at(R * 0.9, a), at(R * 0.72, a - half * 0.6), at(R * 0.42, a - half * 0.74)].reverse(), z, z + 0.0045));
    const c = PI / 2 + 2 * i * half;
    dark.push(plate(K, parent, stars, [at(R * 0.68, c), at(R * 0.86, c + half * 0.34), at(R * 0.985, c + half * 0.78), at(R * 0.985, c - half * 0.78), at(R * 0.86, c - half * 0.34)].reverse(), z, z + 0.004));
  }
  return { dark, warm };
}

function starPair(ctx) {
  const { K, m, name, n, g } = ctx;
  const size = measure(ctx, { lining: 0.075, leaves: 2, depth: 0.13 });
  const d = size.depth / 2;
  const frame = casing(ctx, size, { material: m.walnut, profile: [[0, -d], [0.075, -d], [0.075, d], [0.03, d], [0.022, d - 0.012], [0, d - 0.012]] });
  lunette(ctx, size, m.walnut);
  const ivory = K.swatch('ivory', { roughness: 0.42 });
  n(moulding(K, g, ivory, openingPath(size.clear, size.clearH), barProfile(0.046, 0.006, d - 0.004, d + 0.0025)), 'inlay');
  const t = 0.044;
  const leaves = jambPair(ctx, size, { z: d - 0.014, w: size.w, h: size.h, t, max: 100 * DEG });
  for (const leaf of leaves) {
    const { b, w, h, s } = leaf;
    const stile = 0.047;
    const iw = w - 2 * stile;
    const k = h / 1.962;
    const rails = [[0, 0.07 * k], [0.25 * k, 0.3 * k], [h - 0.3 * k, h - 0.25 * k], [h - 0.07 * k, h]];
    for (const sx of [-1, 1]) n(K.boxOn(b, m.walnut, (sx * (w - stile)) / 2, 0, 0, stile, h, t), 'stile');
    for (const [a, c] of rails) n(K.boxOn(b, m.walnut, 0, a, 0, iw, c - a, t), 'rail');
    const z = t / 2 - 0.011;
    n(K.boxOn(b, ivory, 0, rails[0][1], z - 0.003, iw, rails[3][0] - rails[0][1], 0.006), 'ground');
    n(K.boxOn(b, m.walnut, 0, rails[0][1], -t / 4 + 0.001, iw, rails[3][0] - rails[0][1], t / 2 - 0.006), 'backboard');
    const ebony = [];
    const wood = [];
    const [y0, y1] = [rails[1][1], rails[2][0]];
    const fields = Math.max(2, Math.round((y1 - y0) / iw));
    const fh = (y1 - y0) / fields;
    const R = Math.min(iw, fh) / 2.12;
    for (let i = 0; i < fields; i++) {
      const cy = y0 + fh * (i + 0.5);
      const { dark, warm } = rosette(K, b, m.ebony, m.mahogany, 0, cy, R, z);
      ebony.push(...dark);
      wood.push(...warm);
      wood.push(plate(K, b, m.mahogany, rectPath(-iw / 2 + 0.004, iw / 2 - 0.004, cy - fh / 2 + 0.003, cy + fh / 2 - 0.003), z, z + 0.0045, { holes: [circlePath(0, cy, R * 1.035, 24, PI / 24)] }));
    }
    for (const [a, c] of [[rails[0][1], rails[1][0]], [rails[2][1], rails[3][0]]]) {
      const cy = (a + c) / 2;
      const hh = (c - a) / 2 - 0.012;
      ebony.push(plate(K, b, m.ebony, rectPath(-iw / 2 + 0.01, iw / 2 - 0.01, cy - hh, cy + hh), z, z + 0.004, { holes: [starPath(0, cy, hh * 0.86, hh * 0.52, 8)] }));
      wood.push(plate(K, b, m.mahogany, starPath(0, cy, hh * 0.72, hh * 0.42, 8), z, z + 0.005));
    }
    fuse(K, b, ebony, `${name}.ebony`);
    fuse(K, b, wood, `${name}.marquetry`);
    if (s > 0) n(K.boxOn(b, m.walnut, w / 2, 0.003, t / 2 + 0.004, 0.03, h - 0.006, 0.008), 'astragal');
    for (const y of [0.03, h - 0.03]) n(K.cyl(leaf.node, m.bronzeDark, 0, y, -t / 2, 0.012, 0.05, 12), 'pin');
    bothFaces(leaf, (f, zf) => ringHandle(K, b, m.bronzeDark, name, { x: s * (w / 2 - 0.05), y: 1.0 * k, z: zf, face: f, r: 0.03, tube: 0.0045, boss: 0.023 }), { motion: 'fixed' });
  }
  return finishDoor(ctx, size, frame, leaves, { type: 'double', times: recommendedTimes('swingOpen', 'pullOpen', 'passThrough', 'closeBrisk', 'closeTrailing'), gazeY: 1.4 });
}

function swahiliPair(ctx) {
  const { K, m, g, name, n } = ctx;
  const size = measure(ctx, { lining: 0.175, leaves: 2, gap: 0.004, depth: 0.19 });
  const d = size.depth / 2;
  const { clear, W, H } = size;
  const wide = clear / 2;
  // Massive jambs and lintel: a sunk band between two raised borders, stepped in to the leaves.
  const sunk = 0.024;
  const section = [[0, -d], [0.175, -d], [0.175, d], [0.158, d], [0.15, d - sunk], [0.064, d - sunk], [0.056, d], [0.04, d], [0.03, d - 0.034], [0, d - 0.034]];
  n(moulding(K, g, m.walnut, openingPath(clear, size.clearH), section), 'surround');
  // Carving fills the band and stands back up to the borders, so raking light finds every edge.
  const carving = [];
  const bed = d - sunk;
  const lobe = (x, y, a, long, wide, high) => { const o = K.egg(g, m.walnut, x, y, bed + 0.002, long, wide, high, 8); o.rotation.z = a; carving.push(o); };
  const chain = 0.066;
  const links = Math.floor((size.clearH - 0.05) / chain);
  for (let i = 0; i < links; i++) for (const sx of [-1, 1]) {
    const [x, y] = [sx * (wide + 0.107), 0.05 + i * chain];
    carving.push(moulding(K, g, m.walnut, circlePath(x, y, 0.0335, 16), [[-0.0095, bed - 0.001], [-0.007, bed + 0.017], [0, bed + 0.0225], [0.007, bed + 0.017], [0.0095, bed - 0.001]], { closed: true }));
    lobe(x, y, 0, 0.0145, 0.0145, 0.021);
    for (const v of [-1, 1]) lobe(x + v * 0.034, y + chain / 2, PI / 2, 0.018, 0.0085, 0.017);
  }
  const ly = size.clearH + 0.107;
  const flower = (x, r, petals) => {
    for (let i = 0; i < petals; i++) { const a = (2 * PI * i) / petals; lobe(x + r * 0.58 * cos(a), ly + r * 0.58 * sin(a), a, r * 0.4, r * 0.19, 0.024); }
    lobe(x, ly, 0, r * 0.26, r * 0.26, 0.031);
  };
  flower(0, 0.041, 10);
  for (const u of [-1, 1]) {
    flower(u * (wide + 0.107), 0.041, 8);
    flower(u * wide * 0.56, 0.038, 8);
    // Lotus buds on a wave between the flowers.
    for (const [from, to] of [[0.055, wide * 0.56 - 0.052], [wide * 0.56 + 0.052, wide + 0.052]]) {
      const count = Math.max(1, Math.round((to - from) / 0.05));
      for (let i = 0; i < count; i++) {
        const x = u * (from + ((to - from) * (i + 0.5)) / count);
        const v = i % 2 ? 1 : -1;
        lobe(x, ly + v * 0.013, u * v * 0.75, 0.027, 0.011, 0.022);
        lobe(x + u * 0.012, ly - v * 0.02, -u * v * 0.5, 0.0145, 0.0075, 0.015);
      }
    }
  }
  fuse(K, g, carving, `${name}.carving`);
  n(K.boxOn(g, m.walnut, 0, 0, 0, clear, 0.055, 0.15), 'threshold');
  const t = 0.05;
  const y0 = 0.063;
  const h = size.h + UNDER - y0;
  // The leaves open inward, away from the street and the bosses.
  const leaves = jambPair(ctx, size, { z: d - 0.045 - t, w: size.w, h, t, max: 88 * DEG, toward: -1, y0 });
  for (const leaf of leaves) {
    const { b, w, s } = leaf;
    const boards = 3;
    for (let i = 0; i < boards; i++) n(plate(K, b, m.walnut, rectPath(-w / 2 + (i * w) / boards + 0.001, -w / 2 + ((i + 1) * w) / boards - 0.001, 0, h), -t / 2 + 0.014, t / 2, { bevel: 0.003 }), 'plank');
    for (const y of [0.2, h * 0.5, h - 0.2]) n(K.box(b, m.walnut, 0, y, -t / 2 + 0.007, w - 0.06, 0.11, 0.014), 'ledge');
    const bosses = [];
    const rows = 6;
    for (let r = 0; r < rows; r++) for (let c = 0; c < boards; c++) {
      const x = -w / 2 + ((c + 0.5) * w) / boards;
      const y = 0.16 + (r * (h - 0.32)) / (rows - 1);
      const o = K.lathe(b, m.brass, [[0, 0], [0.045, 0], [0.045, 0.004], [0.041, 0.008], [0.033, 0.009], [0.03, 0.02], [0.021, 0.034], [0.011, 0.058], [0.0045, 0.074], [0, 0.076]], x, y, t / 2, 20);
      o.rotation.x = PI / 2;
      bosses.push(o);
    }
    fuse(K, b, bosses, `${name}.boss`);
    if (s > 0) {
      // Carved centre post on the leading leaf.
      const [deep, half] = [0.052, 0.049];
      const post = [moulding(K, b, m.walnut, [[w / 2, 0.004], [w / 2, h - 0.004]], [[-half, t / 2 - 0.001], [half, t / 2 - 0.001], [half, t / 2 + deep - 0.008], [half - 0.008, t / 2 + deep], [half - 0.017, t / 2 + deep], [half - 0.022, t / 2 + deep - 0.022], [-half + 0.022, t / 2 + deep - 0.022], [-half + 0.017, t / 2 + deep], [-half + 0.008, t / 2 + deep], [-half, t / 2 + deep - 0.008]])];
      const pitch = 0.092;
      const steps = Math.floor((h - 0.06) / pitch);
      for (let i = 0; i < steps; i++) {
        const y = (h - (steps - 1) * pitch) / 2 + i * pitch;
        const z = t / 2 + deep - 0.023;
        post.push(plate(K, b, m.walnut, [[w / 2 - 0.0255, y], [w / 2, y + 0.041], [w / 2 + 0.0255, y], [w / 2, y - 0.041]], z, z + 0.021, { bevel: 0.0085 }));
        post.push(K.egg(b, m.walnut, w / 2, y, z + 0.021, 0.0085, 0.0085, 0.009, 10));
      }
      fuse(K, b, post, `${name}.post`);
      bothFaces(leaf, (f, zf) => ringHandle(K, b, m.castIron, name, { x: w / 2 - (f > 0 ? 0.1 : 0.05), y: 1.06, z: f > 0 ? zf : zf, face: f, r: 0.042, tube: 0.0065, boss: 0.028 }), { motion: 'fixed' });
    } else bothFaces(leaf, (f, zf) => ringHandle(K, b, m.castIron, name, { x: -w / 2 + (f > 0 ? 0.1 : 0.05), y: 1.06, z: zf, face: f, r: 0.042, tube: 0.0065, boss: 0.028 }), { motion: 'fixed' });
  }
  const frame = { solids: [solidSpan('jambLeft', -W / 2, -wide, 0, size.clearH, -d, d), solidSpan('jambRight', wide, W / 2, 0, size.clearH, -d, d), solidSpan('head', -W / 2, W / 2, size.clearH, H, -d, d)] };
  return finishDoor(ctx, size, frame, leaves, { type: 'double', times: recommendedTimes('swingOpen', 'pullOpen', 'passThrough', 'closeBrisk', 'closeTrailing') });
}

function bronzePair(ctx) {
  const { K, m, g, name, n } = ctx;
  const size = measure(ctx, { lining: 0.05, leaves: 2, gap: 0.004, depth: 0.2 });
  const d = size.depth / 2;
  const section = [[0, 0], [0, 0.012], [0.03, 0.012], [0.04, 0.03], [0.07, 0.036], [0.085, 0.052], [0.12, 0.056], [0.12, 0]];
  const frame = casing(ctx, size, { material: m.marble, architrave: { section }, back: false });
  lunette(ctx, size, m.bronzeDark);
  const t = 0.05;
  const leaves = jambPair(ctx, size, { z: d - 0.012, w: size.w, h: size.h, t, max: 90 * DEG });
  leaves.forEach((leaf, li) => {
    const { b, w, h, s } = leaf;
    const face = t / 2;
    n(K.boxOn(b, m.bronzeDark, 0, 0, 0, w, h, t), 'cast');
    const cols = 2;
    const rows = Math.max(4, Math.round(h / 0.62));
    const edge = 0.055;
    const cw = (w - 2 * edge) / cols;
    const ch = (h - 2 * edge) / rows;
    const grid = [];
    const half = [[-0.02, face - 0.001], [-0.017, face + 0.008], [-0.007, face + 0.016], [0.007, face + 0.016], [0.017, face + 0.008], [0.02, face - 0.001]];
    const line = (a, c) => grid.push(moulding(K, b, m.bronzeDark, [a, c], half));
    for (let c = 0; c <= cols; c++) line([-w / 2 + edge + c * cw, edge], [-w / 2 + edge + c * cw, h - edge]);
    for (let r = 0; r <= rows; r++) line([-w / 2 + edge, edge + r * ch], [w / 2 - edge, edge + r * ch]);
    for (let c = 0; c <= cols; c++) for (let r = 0; r <= rows; r++) grid.push(K.egg(b, m.bronzeDark, -w / 2 + edge + c * cw, edge + r * ch, face + 0.008, 0.03, 0.03, 0.019, 12));
    fuse(K, b, grid, `${name}.grid`);
    // One small scene to a panel: robed figures under an arch, a tree or a rosette.
    const relief = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const cx = -w / 2 + edge + (c + 0.5) * cw;
      const y0 = edge + r * ch + 0.055;
      const pick = hash01(`bronze.${li}`, r * 7 + c);
      const aw = cw * 0.68;
      const ah = ch - 0.11;
      relief.push(moulding(K, b, m.bronzeDark, openingPath(aw, ah, 'round', { y0 }), [[0, face - 0.001], [0, face + 0.006], [0.009, face + 0.008], [0.013, face - 0.001]], { x: cx }));
      const person = (x, tall, lean) => {
        const robe = K.lathe(b, m.bronzeDark, [[0, 0], [tall * 0.17, 0], [tall * 0.15, tall * 0.25], [tall * 0.1, tall * 0.55], [tall * 0.135, tall * 0.72], [tall * 0.05, tall * 0.83], [0, tall * 0.84]], x, y0 + 0.002, face - 0.004, 14);
        robe.scale.z = 0.55;
        robe.rotation.z = lean;
        relief.push(robe, K.egg(b, m.bronzeDark, x - lean * tall * 0.9, y0 + tall * 0.92, face + 0.005, tall * 0.07, tall * 0.085, 0.014, 10));
      };
      if (pick < 0.62) {
        const count = pick < 0.2 ? 1 : pick < 0.45 ? 2 : 3;
        for (let k = 0; k < count; k++) person(cx + (k - (count - 1) / 2) * aw * 0.29, ah * (count === 1 ? 0.7 : 0.6 - 0.05 * (k % 2)), (count === 1 ? 0 : k === 0 ? -0.05 : 0.05));
      } else if (pick < 0.82) {
        relief.push(K.rod(b, m.bronzeDark, [cx, y0, face], [cx, y0 + ah * 0.5, face], 0.009, 8));
        for (let k = 0; k < 7; k++) relief.push(K.egg(b, m.bronzeDark, cx + 0.052 * cos((k * PI) / 3) * (k < 6 ? 1 : 0), y0 + ah * 0.6 + 0.052 * sin((k * PI) / 3) * (k < 6 ? 1 : 0), face, 0.03, 0.03, 0.013, 8));
      } else {
        for (let k = 0; k < 8; k++) { const o = K.egg(b, m.bronzeDark, cx + 0.06 * cos((k * PI) / 4), y0 + ah * 0.48 + 0.06 * sin((k * PI) / 4), face, 0.044, 0.018, 0.013, 8); o.rotation.z = (k * PI) / 4; relief.push(o); }
        relief.push(K.egg(b, m.bronzeDark, cx, y0 + ah * 0.48, face, 0.026, 0.026, 0.018, 10));
      }
    }
    fuse(K, b, relief, `${name}.relief`);
    if (s > 0) n(K.boxOn(b, m.bronzeDark, w / 2, 0.004, face + 0.005, 0.05, h - 0.008, 0.01), 'astragal');
    for (const y of [0.04, h - 0.04]) n(K.cyl(leaf.node, m.bronzeDark, 0, y, -face, 0.024, 0.07, 16), 'pin');
    bothFaces(leaf, (f) => ringHandle(K, b, m.brass, name, { x: s * (w / 2 - edge - cw * 0.5 + 0.02), y: edge + 2 * ch + 0.028, z: f > 0 ? face + 0.0155 : -face, face: f, r: 0.062, tube: 0.0095, boss: 0.048 }), { motion: 'fixed' });
  });
  return finishDoor(ctx, size, frame, leaves, { type: 'double', times: recommendedTimes('passThrough'), gazeY: 1.7 });
}

function decoMetal(ctx) {
  const { K, m, g, name, n } = ctx;
  const size = measure(ctx, { lining: 0.034, depth: 0.14 });
  const d = size.depth / 2;
  const frame = casing(ctx, size, { material: m.bronzeDark });
  lunette(ctx, size, m.bronzeDark);
  // Three receding steps, taller at each one.
  const path = openingPath(size.clear, size.clearH);
  [[0.006, 0.036, 0.02], [0.042, 0.03, 0.036], [0.072, 0.026, 0.052]].forEach(([o, w, z], i) => n(moulding(K, g, i === 1 ? brightSteel(K) : m.bronzeDark, path, barProfile(o, w, d, d + z)), 'step'));
  const s = handOf(ctx.opts);
  const t = 0.045;
  const leaf = hang(ctx, 'leaf', { s, x: (-s * size.clear) / 2 + s * size.gap, z: d, w: size.w, h: size.h, t, max: 100 * DEG });
  const { b, w, h } = leaf;
  const face = t / 2;
  n(K.boxOn(b, m.bronzeDark, 0, 0, 0, w, h, t), 'slab');
  // Sunburst: tapering rays from a half disc at waist height, over a fluted base.
  const cy = h * 0.42;
  const field = [-w / 2 + 0.05, w / 2 - 0.05, cy + 0.002, h - 0.06];
  const rays = [];
  const count = 11;
  for (let i = 0; i < count; i++) {
    const a = (PI * (i + 0.5)) / count;
    const half = (PI / count) * (i % 2 ? 0.24 : 0.4);
    const p = (r, q) => [r * cos(q), cy + r * sin(q)];
    const ray = clipPolygon([p(0.15, a - half), p(4, a - half), p(4, a + half), p(0.15, a + half)], field);
    rays.push(plate(K, b, i % 2 ? brightSteel(K) : m.brass, ray, face, face + (i % 2 ? 0.005 : 0.008), { bevel: 0.002 }));
  }
  fuse(K, b, rays.filter((o) => o.material === m.brass), `${name}.ray`);
  fuse(K, b, rays.filter((o) => o.material === brightSteel(K)), `${name}.raySteel`);
  const half = (r) => openingPath(2 * r, r, 'round', { y0: cy }).slice(1, -1);
  n(plate(K, b, brightSteel(K), half(0.13), face, face + 0.01, { bevel: 0.002 }), 'sun');
  n(plate(K, b, m.brass, half(0.085), face + 0.01, face + 0.018, { bevel: 0.003 }), 'sun');
  n(K.box(b, m.brass, 0, cy - 0.014, face + 0.005, w - 0.1, 0.02, 0.01), 'horizon');
  const flutes = [];
  for (let i = 0; i < 13; i++) flutes.push(K.boxOn(b, m.bronzeDark, (i - 6) * ((w - 0.13) / 12.6), 0.16, face + 0.005, 0.03, cy - 0.22, 0.01));
  fuse(K, b, flutes, `${name}.flute`);
  n(K.boxOn(b, brightSteel(K), 0, 0.02, face + 0.002, w - 0.06, 0.1, 0.004), 'kick');
  for (const [o, q] of [[0.06, 0.012], [0.09, 0.008]]) n(moulding(K, b, brightSteel(K), rectPath(-w / 2 + o, w / 2 - o, 0.16, h - o), barProfile(-q, q, -face - 0.005, -face + 0.0005), { closed: true }), 'backLine');
  bothFaces(leaf, (f, z) => tubePull(K, b, brightSteel(K), name, { x: s * (w / 2 - 0.075), y: 1.06, z: z + f * (f > 0 ? 0.006 : 0), face: f, length: 0.3, r: 0.0135, reach: 0.06 }), { motion: 'fixed' });
  buttHinges(K, leaf.node, brightSteel(K), name, [0.22, h / 2, h - 0.22], { z: 0.003, r: 0.0075, length: 0.12 });
  return finishDoor(ctx, size, frame, [leaf], { type: 'hinged', times: recommendedTimes('swingOpen', 'pullOpen', 'passThrough', 'closeBrisk', 'closeTrailing', 'pushEntry', 'pullExit') });
}

/*
 * Surface closer with its two-part arm, on the side the leaf opens toward. The arm runs above the
 * leaf to a foot on the head of the frame; it is solved as a planar two-link chain from the
 * pinion on the leaf, a pure function of the opening angle.
 */
function surfaceCloser(ctx, leaf, headZ) {
  const { K, m, g, name, n } = ctx;
  const { s, b, w, h, t } = leaf;
  const y = h - 0.042;
  const at = -w / 2 + 0.19;
  n(K.roundedBox(b, brightSteel(K), s * at, y, t / 2 + 0.024, 0.23, 0.058, 0.046, { radius: 0.006 }), 'closerBody');
  const pin = { u: 0.19 + 0.02, v: 0.024 };
  const foot = { u: 0.21 + 0.115, v: headZ - leaf.z + 0.016 };
  const [L1, L2] = [0.235, 0.255];
  const top = leaf.y0 + h + 0.022;
  n(K.box(g, brightSteel(K), leaf.x + s * foot.u, top + 0.004, leaf.z + foot.v - 0.01, 0.062, 0.024, 0.012), 'closerFoot');
  n(K.box(g, brightSteel(K), leaf.x + s * foot.u, top + 0.013, leaf.z + foot.v - 0.003, 0.018, 0.005, 0.024), 'closerFoot');
  const main = K.dynamic(g, `${name}.closerArm`, 0, top, 0);
  const fore = K.dynamic(g, `${name}.closerFore`, 0, top + 0.009, 0);
  n(K.box(main, brightSteel(K), L1 / 2, 0, 0, L1 + 0.02, 0.007, 0.019), 'arm');
  n(K.cyl(main, brightSteel(K), 0, -0.014, 0, 0.0095, 0.036, 16), 'arm');
  n(K.cyl(main, brightSteel(K), L1, 0.004, 0, 0.0095, 0.016, 16), 'arm');
  n(K.cyl(fore, brightSteel(K), L2 / 2, 0, 0, 0.0055, L2, 12), 'fore').rotation.z = PI / 2;
  leaf.follow = (q) => {
    const c = cos(q);
    const e = sin(q);
    const pu = pin.u * c - pin.v * e;
    const pv = pin.u * e + pin.v * c;
    const du = foot.u - pu;
    const dv = foot.v - pv;
    const D = Math.min(Math.hypot(du, dv), L1 + L2 - 1e-6);
    const base = Math.atan2(dv, du);
    // The elbow stands out from the frame, on the side of the opening leaf's back.
    const bend = Math.acos(clamp((L1 * L1 + D * D - L2 * L2) / (2 * L1 * D), -1, 1));
    const a = base + bend;
    const eu = pu + L1 * cos(a);
    const ev = pv + L1 * sin(a);
    const f = Math.atan2(foot.v - ev, foot.u - eu);
    main.position.x = leaf.x + s * pu;
    main.position.z = leaf.z + pv;
    main.rotation.y = Math.atan2(-sin(a), s * cos(a));
    fore.position.x = leaf.x + s * eu;
    fore.position.z = leaf.z + ev;
    fore.rotation.y = Math.atan2(-sin(f), s * cos(f));
  };
  leaf.follow(0);
}

function flushLever(ctx) {
  const { K, m, name, n } = ctx;
  const size = measure(ctx, { lining: 0.045, depth: 0.13 });
  const d = size.depth / 2;
  const t = 0.044;
  const steel = K.swatch('charcoal', { roughness: 0.55 });
  const frame = casing(ctx, size, { material: steel, profile: [[0, -d], [0.045, -d], [0.045, d], [0, d], [0, d - t - 0.002], [-0.014, d - t - 0.002], [-0.014, -d + t + 0.002], [0, -d + t + 0.002]] });
  lunette(ctx, size, steel);
  const s = handOf(ctx.opts);
  const leaf = hang(ctx, 'leaf', { s, x: (-s * size.clear) / 2 + s * size.gap, z: d, w: size.w, h: size.h, t, max: 100 * DEG });
  const { b, w, h } = leaf;
  const skin = K.swatch(ctx.opts.finish || 'slate', { roughness: 0.52 });
  n(K.roundedBox(b, skin, 0, h / 2, 0, w, h, t, { radius: 0.003, segments: 2 }), 'slab');
  buttHinges(K, leaf.node, brightSteel(K), name, [0.2, h / 2, h - 0.2], { z: 0.003, r: 0.0065, length: 0.1 });
  const x = s * (w / 2 - 0.06);
  bothFaces(leaf, (f, z) => leverHandle(K, b, brightSteel(K), name, { x, y: 1.0, z, face: f, s }), { motion: 'turn', turn: 45 * DEG, returnTorque: 0.9 });
  for (const f of [1, -1]) {
    keyhole(K, b, brightSteel(K), m.recess, name, { x, y: 0.925, z: (f * t) / 2, face: f, r: 0.019 });
    n(K.boxOn(b, brightSteel(K), 0, 0.008, f * (t / 2 + 0.0007), w - 0.03, 0.22, 0.0014), 'kick');
  }
  leaf.latch = { release: 38 * DEG, angle: 2.5 * DEG };
  if (ctx.opts.closer !== false) {
    surfaceCloser(ctx, leaf, d);
    leaf.closer = { size: closerFor(Math.min(w, 1.6), 46)?.size ?? 4, latchAngle: 12 * DEG };
  }
  return finishDoor(ctx, size, frame, [leaf], { type: 'hinged', times: leaf.closer ? CLOSER : SWING });
}

function glassLeaf(ctx) {
  const { K, m, g, name, n } = ctx;
  // Patch fittings stand proud of the glass, so the leaf keeps a wider gap than a timber one.
  const size = measure(ctx, { lining: 0.03, gap: 0.009, depth: 0.1 });
  const d = size.depth / 2;
  const frame = casing(ctx, size, { material: brightSteel(K), profile: barProfile(0, 0.03, -d, d) });
  lunette(ctx, size, brightSteel(K));
  const s = handOf(ctx.opts);
  const t = 0.012;
  const leaf = hang(ctx, 'leaf', { s, x: (-s * size.clear) / 2 + s * size.gap, z: t / 2, w: size.w, h: size.h, t, max: 90 * DEG });
  const { b, w, h } = leaf;
  n(K.roundedBox(b, m.fresnelGlass, 0, h / 2, 0, w, h, t, { radius: 0.002, segments: 2 }), 'glass').userData.nxNoOcclude = true;
  // Polished edges catch the light and draw the leaf.
  const rim = K.swatch('ivory', { roughness: 0.25 });
  n(moulding(K, b, rim, rectPath(-w / 2, w / 2, 0, h), barProfile(-0.0025, 0.0026, -t / 2 - 0.0002, t / 2 + 0.0002), { closed: true }), 'edge');
  for (const y of [0.028, h - 0.028]) n(K.roundedBox(b, brightSteel(K), s * (-w / 2 + 0.085), y, 0, 0.17, 0.056, 0.026, { radius: 0.003 }), 'patch');
  n(K.box(g, brightSteel(K), (-s * size.clear) / 2 + s * 0.14, 0.0015, 0, 0.29, 0.003, 0.1), 'floorSpring');
  n(K.cylOn(g, brightSteel(K), leaf.node.position.x + s * 0.012, 0, t / 2, 0.009, 0.014, 16), 'floorSpring');
  bothFaces(leaf, (f, z) => tubePull(K, b, brightSteel(K), name, { x: s * (w / 2 - 0.08), y: 1.08, z, face: f, length: 0.62, r: 0.0145, reach: 0.052 }), { motion: 'fixed' });
  leaf.closer = { size: 3, latchAngle: 12 * DEG };
  return finishDoor(ctx, size, frame, [leaf], { type: 'hinged', times: recommendedTimes('swingOpen', 'pullOpen', 'passThrough', 'closerSweep', 'pushEntry', 'pullExit') });
}

// ── Sliding, revolving ───────────────────────────────────────────────────────

/** Paper screen: a slender frame, a lattice of laths on one side and paper on the other. */
export function shojiPanel(ctx, b, { w, h, t = 0.03, cols = 4, rows = 8, skirt = 0, material }) {
  const { K, name, n } = ctx;
  const stile = 0.032;
  n(moulding(K, b, material, rectPath(-w / 2, w / 2, 0, h), barProfile(-stile, stile, -t / 2, t / 2), { closed: true }), 'frame');
  const base = stile + skirt;
  if (skirt) {
    n(K.boxOn(b, material, 0, base - 0.012, 0, w - 2 * stile, 0.024, t * 0.9), 'waist');
    n(K.boxOn(b, material, 0, stile, 0, w - 2 * stile, skirt - 0.012, 0.007), 'skirt');
  }
  const y0 = base + (skirt ? 0.012 : 0);
  const laths = [];
  const [iw, ih] = [w - 2 * stile, h - stile - y0];
  for (let i = 1; i < cols; i++) laths.push(K.boxOn(b, material, -iw / 2 + (iw * i) / cols, y0, 0.0065, 0.0075, ih, 0.0115));
  for (let i = 1; i < rows; i++) laths.push(K.box(b, material, 0, y0 + (ih * i) / rows, 0.0055, iw, 0.0075, 0.0095));
  fuse(K, b, laths, `${name}.lath`);
  const paper = K.mat(K.palette.parchment, 0.92, 0, { name: 'shojiPaper', emissive: K.palette.parchment, emissiveIntensity: 0.16 });
  n(K.boxOn(b, paper, 0, y0, -0.0005, iw, ih, 0.0008), 'paper');
}

// Shallow round finger recess in a lath frame.
function fingerPull(ctx, b, x, y, z, face) {
  const { K, m, n } = ctx;
  const o = n(moulding(K, b, m.bronzeDark, circlePath(x, y, 0.017, 24), [[-0.004, z - face * 0.004], [-0.004, z + face * 0.0012], [0.005, z + face * 0.0022], [0.006, z - face * 0.004]], { closed: true }), 'recess');
  n(plate(K, b, m.bronzeDark, circlePath(x, y, 0.013, 20), z - face * 0.007, z - face * 0.0045), 'recess');
  return o;
}

const slidePull = (b, name, x, y, z, face, along) => ({
  anchor: { node: b, name, at: [x, y, z], y: [0, 1, 0], z: [0, 0, face], kind: 'pull', motion: 'fixed', arm: 0, min: null, max: null, radius: 0.012, length: 0.04, returnTorque: null, handPose: 'handle_grip' },
  note: { face, sign: 0 }, along,
});

function shojiPair(ctx) {
  const { K, m, g, n } = ctx;
  const size = measure(ctx, { lining: 0.05, leaves: 2, gap: 0, depth: 0.12 });
  const wood = m.pine;
  const d = size.depth / 2;
  const clear = size.clear;
  const path = openingPath(clear, size.clearH);
  n(moulding(K, g, wood, path, barProfile(0, 0.05, -d, d)), 'lining');
  lunette(ctx, size, wood);
  n(K.boxOn(g, wood, 0, 0, 0, clear, 0.012, size.depth), 'sill');
  for (const z of [-0.036, 0, 0.036]) n(K.boxOn(g, wood, 0, size.clearH - 0.02, z, clear, 0.02, 0.008), 'groove');
  const h = size.clearH - 0.018 - 0.013;
  const w = clear / 2 + 0.016;
  const travel = clear - w;
  const slides = [[-1, 0.018], [1, -0.018]].map(([sx, z], i) => {
    const node = K.dynamic(g, `${ctx.name}.panel.${i}`, sx * (clear / 2 - w / 2), 0.013, z);
    shojiPanel(ctx, node, { w, h, cols: 4, rows: 9, skirt: 0.28, material: wood });
    const px = sx * (-w / 2 + 0.016) * -1;
    const y = 0.86;
    const handles = [1, -1].map((f) => { fingerPull(ctx, node, px, y, (f * 0.03) / 2, f); return slidePull(node, `panel${i}.${f > 0 ? 'front' : 'back'}`, px, y, (f * 0.03) / 2, f); });
    return { id: `panel${i}`, node, home: node.position.x, x: node.position.x, y: 0.013, z, along: [-sx, 0, 0], min: 0, max: travel, handles, mu: 0.3, w, h, d: 0.03, sweep: false };
  });
  const setPanel = (i, v) => { const p = slides[i]; if (p) p.node.position.x = p.home + p.along[0] * clamp(v, 0, travel); };
  const setSlide = (i, v = 0) => setPanel(i, v);
  const setOpen = (v, second = 0) => { setPanel(0, v); setPanel(1, second); };
  const wide = clear / 2;
  return finishOpening(ctx, {
    type: 'sliding', slides, times: SLIDE, api: { setSlide, setOpen },
    solids: [solidSpan('jambLeft', -wide - 0.05, -wide, 0, size.clearH, -d, d), solidSpan('jambRight', wide, wide + 0.05, 0, size.clearH, -d, d), solidSpan('head', -wide - 0.05, wide + 0.05, size.clearH, size.H, -d, d)],
    gaze: [[0, 0.9, 0], [0, 1.4, 0]], info: { leafWidth: w, leafHeight: h, thickness: 0.03, clearWidth: travel, clearHeight: h, travel },
    anchors: { leaf: slides[0].node, leafRight: slides[1].node },
  });
}

function barnSlider(ctx) {
  const { K, m, g, name, n } = ctx;
  const { row, opts } = ctx;
  const hole = opts.opening;
  const over = 0.06;
  const w = hole ? hole.w + 2 * over : opts.leafWidth ?? row.leaf.w;
  const h = hole ? hole.h + over : opts.leafHeight ?? row.leaf.h;
  for (const [v, range, what] of [[w, row.leaf.fits.w, 'wide'], [h, row.leaf.fits.h, 'high']]) if (v < range[0] || v > range[1]) throw new RangeError(`createDoor ${name}: ${row.id} would need a leaf ${v.toFixed(3)} m ${what}; it is made from ${range[0]} to ${range[1]} m`);
  const clear = w - 2 * over;
  const depth = hole?.depth ?? 0.13;
  const d = depth / 2;
  const s = handOf(opts);
  const lining = 0.022;
  n(moulding(K, g, m.pine, openingPath(clear - 2 * lining, h - over - lining), barProfile(0, lining, -d, d)), 'lining');
  const t = 0.044;
  const wall = d + 0.022; // the leaf hangs clear of the wall face
  const node = K.dynamic(g, `${name}.leaf`, 0, 0.014, wall + t / 2);
  const boards = Math.round(w / 0.15);
  const bw = w / boards;
  for (let i = 0; i < boards; i++) n(plate(K, node, m.pine, rectPath(-w / 2 + i * bw + 0.001, -w / 2 + (i + 1) * bw - 0.001, 0, h), -t / 2, t / 2 - 0.02, { bevel: 0.003 }), 'plank');
  const z = t / 2 - 0.01;
  const rail = 0.13;
  n(moulding(K, node, m.pine, rectPath(-w / 2, w / 2, 0, h), barProfile(-0.11, 0.11, z - 0.01, z + 0.01), { closed: true }), 'brace');
  n(K.box(node, m.pine, 0, h / 2, z, w - 0.22, rail, 0.02), 'brace');
  for (const [a, c] of [[0.11, h / 2 - rail / 2], [h / 2 + rail / 2, h - 0.11]]) {
    // Diagonal braces run from the foot on the trailing side, cut to the corners.
    const [x0, x1] = [-s * (w / 2 - 0.11), s * (w / 2 - 0.11)];
    const e = 0.055 / cos(Math.atan2(c - a, Math.abs(x1 - x0)));
    n(plate(K, node, m.pine, [[x0, a], [x0, a + e * 1.6], [x1 - Math.sign(x1) * 0.0, c], [x1, c], [x1, c - e * 1.6], [x0, a]].filter((p, i, l) => i === 0 || p[0] !== l[i - 1][0] || p[1] !== l[i - 1][1]).slice(0, 5), z - 0.01, z + 0.009), 'brace');
  }
  // Flat track on stand-offs, two strap hangers with rolling wheels.
  const railY = h + 0.105;
  const railZ = wall + t / 2;
  const track = 2 * w + 0.06;
  const cx = (s * w) / 2;
  n(K.box(g, m.castIron, cx, railY, railZ, track, 0.042, 0.008), 'track');
  const posts = [];
  for (let i = 0; i < 5; i++) posts.push(K.rod(g, m.castIron, [cx - track / 2 + 0.08 + (i * (track - 0.16)) / 4, railY, d], [cx - track / 2 + 0.08 + (i * (track - 0.16)) / 4, railY, railZ + 0.012], 0.0115, 12));
  for (const e of [-1, 1]) posts.push(K.box(g, m.castIron, cx + (e * track) / 2 - e * 0.02, railY + 0.03, railZ, 0.03, 0.05, 0.03));
  fuse(K, g, posts, `${name}.standoff`);
  const wheels = [];
  const R = 0.046;
  for (const e of [-1, 1]) {
    const x = e * (w / 2 - 0.16);
    n(K.boxOn(node, m.castIron, x, h - 0.24, t / 2 + 0.003, 0.05, 0.42, 0.006), 'hanger');
    for (const y of [h - 0.19, h - 0.08]) n(K.egg(node, m.castIron, x, y, t / 2 + 0.006, 0.012, 0.012, 0.007, 10), 'bolt');
    const wheel = K.dynamic(node, `${name}.wheel`, x, railY - 0.014 + 0.021 + R, 0);
    n(K.cyl(wheel, m.castIron, 0, 0, 0, R, 0.018, 28), 'wheel').rotation.x = PI / 2;
    for (let i = 0; i < 4; i++) n(K.cyl(wheel, m.steel, 0.026 * cos((i * PI) / 2), 0.026 * sin((i * PI) / 2), 0, 0.006, 0.021, 10), 'hub').rotation.x = PI / 2;
    n(K.box(node, m.castIron, x, railY - 0.014 + 0.021 + R - 0.03, t / 2 + 0.003, 0.05, 0.12, 0.006), 'hanger');
    n(K.rod(node, m.castIron, [x, railY - 0.014 + 0.021 + R, 0], [x, railY - 0.014 + 0.021 + R, t / 2 + 0.012], 0.008, 12), 'axle');
    wheels.push(wheel);
  }
  const hx = -s * (w / 2 - 0.055);
  const front = tubePull(K, node, m.castIron, name, { x: hx, y: 1.0, z: t / 2, face: 1, length: 0.32, r: 0.011, reach: 0.046 });
  // The far side has a flush pull, set in so that it shows in the clear opening of the shut door.
  const fx = -s * (clear / 2 - lining - 0.036);
  fingerPull(ctx, node, fx, 1.0, -t / 2, -1);
  const handles = [
    leafHandle(front, { name: 'leaf.front', motion: 'fixed' }),
    slidePull(node, 'leaf.back', fx, 1.0, -t / 2, -1),
  ];
  // It stops while the flush pull is still in reach, or nobody could shut the door behind them.
  const travel = clear - 2 * lining - 0.072;
  const setSlide = (v) => {
    const x = clamp(v, 0, travel);
    node.position.x = s * x;
    for (let i = 0; i < wheels.length; i++) wheels[i].rotation.z = (-s * x) / R;
  };
  const setOpen = setSlide;
  return finishOpening(ctx, {
    type: 'sliding', times: SLIDE, api: { setSlide, setOpen },
    slides: [{ id: 'leaf', set: 'setSlide', node, x: 0, y: 0.014, z: wall + t / 2, along: [s, 0, 0], min: 0, max: travel, handles, mu: 0.02, w, h, d: t + 0.06 }],
    solids: [solidSpan('jambLeft', -clear / 2, -clear / 2 + lining, 0, h - over, -d, d), solidSpan('jambRight', clear / 2 - lining, clear / 2, 0, h - over, -d, d), solidSpan('track', cx - track / 2, cx + track / 2, railY - 0.03, railY + 0.03, d + 0.001, railZ + 0.01)],
    gaze: [[hx, 1, wall], [0, 1.5, 0]], info: { leafWidth: w, leafHeight: h, thickness: t, clearWidth: clear - 2 * lining, clearHeight: h - over - lining, travel }, anchors: { leaf: node },
  });
}

function revolving(ctx) {
  const { K, m, g, name, n } = ctx;
  const { opts, row } = ctx;
  const R = (opts.diameter ?? row.leaf.w * 2 + 0.16) / 2;
  const h = opts.leafHeight ?? row.leaf.h;
  const wings = opts.wings ?? 4;
  if (wings !== 3 && wings !== 4) throw new RangeError(`createDoor ${name}: a revolving door has 3 or 4 wings (got ${wings})`);
  const skin = m.bronzeDark;
  const arc = 62 * DEG; // half angle of each curved side wall
  const wallT = 0.05;
  const Ro = R + wallT;
  for (const sx of [0, 1]) {
    // `curvedArcSolid` measures from -X; the walls stand left and right of the way through.
    const t0 = -arc / 2 + sx * PI;
    const span = { cx: 0, cz: 0, t0, t1: t0 + arc, segs: 24 };
    n(K.curvedArcSolid(g, m.fresnelGlass, { ...span, rIn: R + 0.018, rOut: R + 0.03, yBot: 0.12, yTop: h }), 'curved').userData.nxNoOcclude = true;
    n(K.curvedArcSolid(g, skin, { ...span, rIn: R, rOut: Ro, yBot: 0.012, yTop: 0.12 }), 'drum');
    n(K.curvedArcSolid(g, skin, { ...span, rIn: R, rOut: Ro, yBot: h, yTop: h + 0.05 }), 'drum');
    for (const u of [0, 0.5, 1]) {
      const a = t0 + arc * u;
      n(K.boxOn(g, skin, -(R + wallT / 2) * cos(a), 0.012, (R + wallT / 2) * sin(a), 0.042, h - 0.012, wallT + 0.012), 'post').rotation.y = a;
    }
  }
  n(K.cylOn(g, m.terrazzo, 0, 0, 0, Ro + 0.03, 0.012, 64), 'mat');
  n(K.cylOn(g, skin, 0, h + 0.05, 0, Ro + 0.03, 0.32, 64), 'canopy');
  for (const y of [h + 0.08, h + 0.34]) n(K.lathe(g, m.brass, [[Ro + 0.028, y], [Ro + 0.038, y], [Ro + 0.038, y + 0.02], [Ro + 0.028, y + 0.02], [Ro + 0.028, y]], 0, 0, 0, 64), 'band');
  const rotor = K.dynamic(g, `${name}.rotor`, 0, 0, 0);
  n(K.cylOn(rotor, skin, 0, 0.014, 0, 0.034, h - 0.014, 20), 'shaft');
  n(K.cylOn(g, brightSteel(K), 0, 0.011, 0, 0.02, 0.012, 20), 'floorPivot');
  const handles = [];
  const x0 = 0.03;
  const x1 = R - 0.012;
  const ww = x1 - x0;
  for (let i = 0; i < wings; i++) {
    const wing = K.group(rotor);
    wing.rotation.y = (i * 2 * PI) / wings + PI / 4;
    wing.name = `${name}.wing`;
    const c = (x0 + x1) / 2;
    n(moulding(K, wing, skin, rectPath(x0, x1, 0.024, h - 0.012), barProfile(-0.052, 0.052, -0.021, 0.021), { closed: true }), 'wingFrame');
    n(K.boxOn(wing, skin, c, 0.076, 0, ww - 0.104, 0.16, 0.034), 'wingKick');
    n(K.boxOn(wing, m.fresnelGlass, c, 0.236, 0, ww - 0.104, h - 0.3, 0.008), 'glass').userData.nxNoOcclude = true;
    n(K.boxOn(wing, m.rubber, x1 + 0.004, 0.03, 0, 0.007, h - 0.05, 0.008), 'seal');
    // The walker follows the wing ahead, so the bar stands on its trailing face.
    const y = 1.04;
    const parts = [K.rod(wing, m.brass, [x0 + 0.07, y, 0.07], [x1 - 0.026, y, 0.07], 0.015, 16)];
    for (const x of [x0 + 0.1, x1 - 0.026]) parts.push(K.rod(wing, m.brass, [x, y, 0.018], [x, y, 0.071], 0.009, 10));
    fuse(K, wing, parts, `${name}.pushBar`);
    handles.push({ anchor: { node: wing, name: `wing${i}`, at: [x0 + ww * 0.7, y, 0.07], y: [1, 0, 0], z: [0, 0, 1], kind: 'bar', motion: 'push', arm: 0, min: null, max: null, radius: 0.015, length: ww - 0.12, returnTorque: null, handPose: 'handle_grip' }, note: { face: 1, sign: 0 } });
  }
  const setTurn = (q) => { rotor.rotation.y = q; };
  const setOpen = setTurn;
  const post = (sx) => solidSpan(sx < 0 ? 'drumLeft' : 'drumRight', sx * (Ro + 0.006), sx * R * cos(arc / 2), 0, h, -R * sin(arc / 2), R * sin(arc / 2));
  return finishOpening(ctx, {
    type: 'revolving', times: recommendedTimes('halfTurn', 'passThrough'), api: { setTurn, setOpen },
    rotor: { node: rotor, wings, radius: R, height: h, maxSpeed: 1.2, handles }, solids: [post(-1), post(1)],
    gaze: [[R * 0.4, 1.04, R], [0, 1.5, 0]], info: { diameter: 2 * R, leafWidth: ww, leafHeight: h, wings, clearWidth: 2 * R * cos(arc / 2 + PI / 5) }, anchors: { leaf: rotor },
  });
}

const BUILDERS = {
  'door.plank_great': plankGreat, 'door.oak_panelled': oakGrid, 'door.six_panel': sixPanel, 'door.salon_pair': salonPair,
  'door.carved_leaf': carvedLeaf, 'door.star_pair': starPair, 'door.swahili_pair': swahiliPair, 'door.bronze_pair': bronzePair,
  'door.deco_metal': decoMetal, 'door.flush_lever': flushLever, 'door.glass_leaf': glassLeaf, 'door.shoji_pair': shojiPair,
  'door.barn_slider': barnSlider, 'door.revolving': revolving,
};

/**
 * Door of the catalog, by `variant` id (`'door.six_panel'` or `'six_panel'`). Options: `name`,
 * `x`, `y`, `z`, `yaw`, `hinge` 'left' or 'right', `leafWidth`, `leafHeight`, `opening`,
 * `clearance: false` to leave out the swept volumes, and per type `head`, `finish`, `closer`,
 * `wings`, `diameter`.
 */
export function createDoor(K, parent, opts = {}) {
  const id = opts.variant ? (opts.variant.includes('.') ? opts.variant : `door.${opts.variant}`) : 'door.six_panel';
  const build = Object.prototype.hasOwnProperty.call(BUILDERS, id) ? BUILDERS[id] : null;
  if (!build) throw new RangeError(`createDoor: unknown variant "${opts.variant}" (expected one of ${Object.keys(BUILDERS).join(', ')})`);
  return build(begin(K, parent, opts, 'Door', DOOR_VARIANTS[id]));
}

// ── Small relatives ──────────────────────────────────────────────────────────

/** Two-door kitchen cabinet with a shelf behind; the doors open to 110 degrees on their own. */
export function createCabinetUnit(K, parent, opts = {}) {
  const ctx = begin(K, parent, opts, 'CabinetUnit', DOOR_VARIANTS['storage.cabinet_unit']);
  const { m, g, name, n } = ctx;
  const { width = 0.8, depth = 0.58, topY = 0.9 } = opts;
  const paint = K.swatch('taupe', { roughness: 0.6 });
  const side = 0.018;
  const top = topY - 0.03;
  n(K.boxOn(g, K.swatch('taupe', { roughness: 0.6, shaded: true }), 0, 0, -0.025, width - 0.02, 0.1, depth - 0.07), 'plinth');
  for (const sx of [-1, 1]) n(K.boxOn(g, paint, sx * (width / 2 - side / 2), 0.1, -0.011, side, top - 0.1, depth - 0.022), 'side');
  for (const y of [0.1, 0.49]) n(K.boxOn(g, m.pine, 0, y, -0.011, width - 2 * side, side, depth - 0.022), 'shelf');
  n(K.boxOn(g, m.pine, 0, 0.1 + side, -depth / 2 + 0.006, width - 2 * side, top - 0.1 - side, 0.008), 'back');
  n(K.boxOn(g, paint, 0, top - 0.03, depth / 2 - 0.05, width - 2 * side, 0.03, 0.06), 'rail');
  n(K.roundedSlab(g, m.oak, 0, top, 0.006, width + 0.02, 0.03, depth + 0.03, 0.006), 'top');
  const w = width / 2 - 0.003;
  const h = top - 0.106;
  const t = 0.02;
  const leaves = [1, -1].map((s) => {
    const leaf = hang(ctx, s > 0 ? 'left' : 'right', { s, x: -s * (width / 2 - 0.0015), z: depth / 2, w, h, t, max: 110 * DEG, y0: 0.103 });
    framedLeaf(ctx, leaf, { stile: 0.058, cols: 1, rails: [[0, 0.058], [h - 0.058, h]], material: paint, slope: 0.02, bead: 0.006, field: 0.3 });
    const built = knobHandle(K, leaf.b, m.brass, name, { x: s * (w / 2 - 0.029), y: h - 0.1, z: t / 2, face: 1, r: 0.0145, reach: 0.028 });
    leaf.handles.push(leafHandle(built, { name: `${leaf.id}.front`, motion: 'fixed' }));
    return leaf;
  });
  tagSurface(g, { id: `${name}.top`, type: 'counter', topY, rect: { minX: -width / 2, maxX: width / 2, minZ: -depth / 2, maxZ: depth / 2 }, edges: { maxZ: 'user_edge', minZ: opts.backEdge || 'free' } });
  const { setOpen, setLeaf } = swingSetters(leaves);
  return finishOpening(ctx, {
    type: 'double', kind: 'cabinet', leaves, times: recommendedTimes('cabinetDoor'), api: { setOpen, setLeaf },
    solids: [solidSpan('carcass', -width / 2 - 0.01, width / 2 + 0.01, 0, topY, -depth / 2 - 0.009, depth / 2 + 0.021)],
    gaze: [[0, h, depth / 2]], info: { width, depth, topY, leafWidth: w, leafHeight: h, thickness: t, maxAngle: 110 * DEG }, anchors: { leaf: leaves[0].node, leafRight: leaves[1].node },
  });
}

/** Chest of drawers with real drawer boxes on runners; each opens to four fifths of its length. */
export function createDrawerUnit(K, parent, opts = {}) {
  const ctx = begin(K, parent, opts, 'DrawerUnit', DOOR_VARIANTS['storage.drawer_unit']);
  const { m, g, name, n } = ctx;
  const { width = 0.76, depth = 0.46, topY = 0.86, drawers = 4 } = opts;
  if (!Number.isInteger(drawers) || drawers < 2 || drawers > 6) throw new RangeError(`createDrawerUnit ${name}: drawers must be a whole number from 2 to 6 (got ${drawers})`);
  const side = 0.02;
  const top = topY - 0.026;
  const foot = 0.09;
  for (const sx of [-1, 1]) n(K.boxOn(g, m.walnut, sx * (width / 2 - side / 2), 0, 0, side, top, depth), 'side');
  n(K.boxOn(g, m.walnut, 0, 0, depth / 2 - 0.02, width - 2 * side, foot, 0.022), 'plinth');
  n(K.boxOn(g, m.pine, 0, foot, -depth / 2 + 0.005, width - 2 * side, top - foot, 0.008), 'back');
  n(K.roundedSlab(g, m.walnut, 0, top, 0.004, width + 0.024, 0.026, depth + 0.026, 0.008), 'top');
  const gap = 0.004;
  const iw = width - 2 * side - 0.006;
  const fh = (top - foot - gap * (drawers + 1)) / drawers;
  const travel = (depth - 0.03) * 0.8;
  const slides = [];
  for (let i = 0; i < drawers; i++) {
    const y = foot + gap + i * (fh + gap);
    if (i) n(K.boxOn(g, m.pine, 0, y - gap, -0.01, width - 2 * side, gap * 0.8, depth - 0.05), 'dustboard');
    const node = K.dynamic(g, `${name}.drawer.${i}`, 0, y, depth / 2);
    const bh = fh - 0.034;
    const bd = depth - 0.036;
    n(K.roundedBox(node, m.walnut, 0, fh / 2, -0.009, iw, fh, 0.018, { radius: 0.003, segments: 2 }), 'front');
    for (const sx of [-1, 1]) n(K.boxOn(node, m.pine, sx * (iw / 2 - 0.007), 0.006, -0.018 - bd / 2, 0.01, bh, bd), 'box');
    n(K.boxOn(node, m.pine, 0, 0.006, -0.018 - bd + 0.005, iw - 0.026, bh, 0.01), 'box');
    n(K.boxOn(node, m.pine, 0, 0.008, -0.018 - bd / 2, iw - 0.026, 0.006, bd - 0.012), 'box');
    // Two swan-neck pulls; one hand takes the nearer, two hands a full drawer.
    const pulls = [];
    const handles = [];
    for (const sx of [-1, 1]) {
      const x = sx * iw * 0.27;
      for (const e of [-1, 1]) pulls.push(K.cyl(node, m.brass, x + e * 0.036, fh / 2 + 0.008, 0.006, 0.0075, 0.014, 12));
      for (const o of pulls.slice(-2)) o.rotation.x = PI / 2;
      pulls.push(K.pipe(node, m.brass, [[x - 0.036, fh / 2 + 0.008, 0.012], [x - 0.036, fh / 2 - 0.006, 0.021], [x - 0.02, fh / 2 - 0.015, 0.025], [x + 0.02, fh / 2 - 0.015, 0.025], [x + 0.036, fh / 2 - 0.006, 0.021], [x + 0.036, fh / 2 + 0.008, 0.012]], 0.0042, 9, false, 30));
      handles.push({ anchor: { node, name: `drawer${i}.${sx < 0 ? 'left' : 'right'}`, at: [x, fh / 2 - 0.015, 0.025], y: [1, 0, 0], z: [0, 0, 1], kind: 'pull', motion: 'pull', arm: 0, min: 0, max: travel, radius: 0.0042, length: 0.06, returnTorque: null, handPose: 'handle_grip' }, note: { face: 1, sign: 0 } });
    }
    fuse(K, node, pulls, `${name}.swanNeck`);
    slides.push({ id: `drawer${i}`, node, home: depth / 2, x: 0, y, z: depth / 2, along: [0, 0, 1], min: 0, max: travel, handles, mu: 0.3, w: iw, h: fh, d: 0.05 });
  }
  const setSlide = (i, v = 0) => { const s = slides[i]; if (s) s.node.position.z = s.home + clamp(v, 0, travel); };
  tagSurface(g, { id: `${name}.top`, type: 'counter', topY, rect: { minX: -width / 2, maxX: width / 2, minZ: -depth / 2, maxZ: depth / 2 }, edges: { minZ: opts.backEdge || 'free' } });
  return finishOpening(ctx, {
    type: 'drawer', kind: 'cabinet', slides, times: recommendedTimes('drawer'), api: { setSlide },
    solids: [solidSpan('carcass', -width / 2 - 0.012, width / 2 + 0.012, 0, topY, -depth / 2 - 0.009, depth / 2 + 0.017)],
    gaze: [[0, topY * 0.7, depth / 2]], info: { width, depth, topY, drawers, travel }, anchors: { drawers: slides.map((s) => s.node) },
  });
}

export const DOOR_CATALOG = Object.freeze({ createDoor, createCabinetUnit, createDrawerUnit });

/** Citations for the door rows beyond the shared registry. */
export const DOOR_SOURCES = Object.freeze({
  ...OPERATION_SOURCES,
  VAM84679: 'Victoria and Albert Museum, record O84679, oak door with iron strap hinges, England, about 1500-30 (81 kg)',
  VAM133856: 'Victoria and Albert Museum, record O133856, oak panelled door, England, 1600-25',
  VAM1304458: 'Victoria and Albert Museum, record O1304458, mahogany door and door case, London, 1733-40',
  MET207753: 'The Metropolitan Museum of Art, object 207753, pair of carved oak salon doors, France, about 1710',
  MET447633: 'The Metropolitan Museum of Art, object 447633, carved cypress door, Central Asia, late 15th century (57.6 kg)',
  MET444812: 'The Metropolitan Museum of Art, object 444812, pair of minbar doors, Cairo, about 1325-30 (36-54 kg)',
  MET930777: 'The Metropolitan Museum of Art, object 930777, carved door, Swahili coast, mid to late 19th century',
  VAM40946: 'Victoria and Albert Museum, record O40946, cast of bronze double doors, Italy, 12th century',
  VAM138142: 'Victoria and Albert Museum, records O138142 and O97292, lacquered lift panels and enamelled surround, London, 1922-28',
  HMDOOR: 'Door Closers USA, How much does a hollow metal door weigh (weight by gauge and core)',
  TANIHATA: 'Tanihata Co., Kumiko basic specifications (lath and frame sizes)',
  CSREVOLVE: 'The Construction Specifier, The ins and outs of revolving doors (diameters and wings)',
});

const leafSize = (w, t, h, basis, src, fits, mass = null, extra = {}) => ({ w, t, h, basis, src, fits, mass, ...extra });
const IVORY_OAK = { 'swatch.ivory': { material: 'oak' } };

/**
 * `dims` and `mass` describe the built object, frame included. `leaf` keeps the researched leaf:
 * its size, the sizes the type is made in (`fits`), and a recorded or published mass where one
 * exists, for a single leaf unless `massOf` says otherwise.
 */
export const DOOR_VARIANTS = defineVariants([
  designRow({
    id: 'door.plank_great', family: 'door', form: 'framed', label: 'Plank great door on strap hinges', factory: 'createDoor', options: { variant: 'door.plank_great' },
    eraStart: 1300, eraEnd: 1650, culture: ['english', 'european'], style: 'gothic', size: [1.676, 0.186, 2.441], kg: 375,
    range: { w: [1.1, 1.95], d: [0.15, 0.42], h: [1.95, 2.8] }, materials: ['oak', 'castIron', 'limestone'], src: ['VAM84679', 'DESIGN'],
    leaf: leafSize(1.45, 0.056, 2.32, 'rec', 'VAM84679', { w: [0.85, 1.7], h: [1.8, 2.6] }, { value: 81, basis: 'rec', src: 'VAM84679' }, { head: 'round' }),
  }),
  designRow({
    id: 'door.oak_panelled', family: 'door', form: 'framed', label: 'Joined oak door of small panels', factory: 'createDoor', options: { variant: 'door.oak_panelled' },
    eraStart: 1560, eraEnd: 1680, culture: ['english'], style: 'jacobean', size: [0.823, 0.122, 2.043], kg: 64.6,
    range: { w: [0.75, 1.3], d: [0.1, 0.4], h: [1.8, 3] }, materials: ['oak', 'castIron'], src: ['VAM133856', 'DESIGN'],
    leaf: leafSize(0.627, 0.034, 1.937, 'rec', 'VAM133856', { w: [0.55, 1], h: [1.6, 2.3] }),
  }),
  designRow({
    id: 'door.six_panel', family: 'door', form: 'framed', label: 'Six-panel mahogany door', factory: 'createDoor', options: { variant: 'door.six_panel' },
    eraStart: 1720, eraEnd: 1840, culture: ['british', 'american'], style: 'georgian', size: [1.016, 0.238, 2.106], kg: 58,
    range: { w: [0.85, 1.5], d: [0.14, 0.45], h: [1.95, 3.2] }, materials: ['mahogany', 'pine', 'brass'], src: ['VAM1304458', 'DESIGN'],
    leaf: leafSize(0.762, 0.044, 1.981, 'rec', 'VAM1304458', { w: [0.62, 1], h: [1.8, 2.5] }, { value: 27, basis: 'calc', src: 'VAM1304458' }),
    body: { material: { 'swatch.ivory': { material: 'pine' } } },
  }),
  designRow({
    id: 'door.salon_pair', family: 'door', form: 'framed', label: 'Tall gilded salon double doors', factory: 'createDoor', options: { variant: 'door.salon_pair' },
    eraStart: 1700, eraEnd: 1780, culture: ['french'], style: 'regence', size: [1.707, 0.266, 3.197], kg: 252,
    range: { w: [1.3, 2.2], d: [0.16, 0.45], h: [2.3, 4.1] }, materials: ['oak', 'poplar', 'brass'], src: ['MET207753', 'DESIGN'],
    leaf: leafSize(0.711, 0.045, 3.048, 'rec', 'MET207753', { w: [0.5, 0.95], h: [2.1, 3.6] }),
    body: { material: IVORY_OAK, mesh: { gilt: { material: 'poplar' } } },
  }),
  designRow({
    id: 'door.carved_leaf', family: 'door', form: 'framed', label: 'Carved cypress door in three fields', factory: 'createDoor', options: { variant: 'door.carved_leaf' },
    eraStart: 1400, eraEnd: 1600, culture: ['central_asian', 'timurid'], style: 'timurid', size: [0.927, 0.152, 2.164], kg: 68.4,
    range: { w: [0.8, 1.3], d: [0.12, 0.42], h: [1.9, 3.1] }, materials: ['cypress', 'bronze', 'castIron'], src: ['MET447633', 'DESIGN'],
    leaf: leafSize(0.781, 0.064, 2.083, 'rec', 'MET447633', { w: [0.62, 1], h: [1.75, 2.5] }, { value: 57.6, basis: 'rec', src: 'MET447633' }),
    body: { material: { walnut: { material: 'cypress' } } },
  }),
  designRow({
    id: 'door.star_pair', family: 'door', form: 'framed', label: 'Pair with twelve-fold star marquetry', factory: 'createDoor', options: { variant: 'door.star_pair' },
    eraStart: 1290, eraEnd: 1500, culture: ['egyptian', 'mamluk'], style: 'mamluk', size: [1.048, 0.146, 2.048], kg: 75.3,
    range: { w: [0.9, 1.7], d: [0.12, 0.42], h: [1.8, 3.1] }, materials: ['walnut', 'mahogany', 'ebony', 'ivory', 'bronze'], src: ['MET444812', 'DESIGN'],
    leaf: leafSize(0.4445, 0.044, 1.962, 'rec', 'MET444812', { w: [0.38, 0.7], h: [1.7, 2.5] }, { value: 45, basis: 'est', src: 'MET444812', massOf: 'pair' }),
    body: { material: { 'swatch.ivory': { material: 'ivory' } } },
  }),
  designRow({
    id: 'door.swahili_pair', family: 'door', form: 'framed', label: 'Bossed door with carved frame and centre post', factory: 'createDoor', options: { variant: 'door.swahili_pair' },
    eraStart: 1800, eraEnd: 1920, culture: ['swahili', 'east_african'], style: 'swahili', size: [1.56, 0.221, 2.371], kg: 240,
    range: { w: [1.3, 2], d: [0.15, 0.45], h: [2, 3] }, materials: ['teak', 'brass', 'castIron'], src: ['MET930777', 'DESIGN'],
    leaf: leafSize(0.599, 0.05, 2.184, 'est', 'MET930777', { w: [0.45, 0.8], h: [1.75, 2.6] }),
    body: { material: { walnut: { material: 'teak' } } },
  }),
  designRow({
    id: 'door.bronze_pair', family: 'door', form: 'bronze', label: 'Cast bronze doors with relief panels', factory: 'createDoor', options: { variant: 'door.bronze_pair' },
    eraStart: 1000, eraEnd: 1500, culture: ['italian', 'byzantine'], style: 'romanesque', size: [2.04, 0.256, 3.418], kg: 1260,
    range: { w: [1.5, 2.6], d: [0.15, 0.4], h: [2.4, 4.3] }, materials: ['bronze', 'brass', 'marble'], src: ['VAM40946', 'DESIGN'],
    leaf: leafSize(0.888, 0.05, 3.28, 'rec', 'VAM40946', { w: [0.6, 1.15], h: [2.2, 3.7] }),
    // A cast shell about 15 mm thick on ribs, not a solid slab.
    body: { mesh: { cast: { fill: 0.3 }, grid: { fill: 0.5 }, relief: { fill: 0.4 } } },
  }),
  designRow({
    id: 'door.deco_metal', family: 'door', form: 'framed', label: 'Sunburst metal door in a stepped surround', factory: 'createDoor', options: { variant: 'door.deco_metal' },
    eraStart: 1925, eraEnd: 1940, culture: ['british', 'american'], style: 'art_deco', size: [1.124, 0.219, 2.213], kg: 118,
    range: { w: [0.95, 1.5], d: [0.12, 0.42], h: [2, 3.1] }, materials: ['bronze', 'stainlessSteel', 'brass'], src: ['VAM138142', 'HMDOOR', 'DESIGN'],
    leaf: leafSize(0.914, 0.045, 2.1, 'est', 'VAM138142', { w: [0.7, 1.05], h: [1.9, 2.6] }),
    body: { mesh: { slab: { density: 560 }, flute: { fill: 0.1 }, ray: { fill: 0.3 }, raySteel: { fill: 0.3 }, lining: { fill: 0.14 }, step: { fill: 0.1 }, sun: { fill: 0.3 }, lunetteFrame: { fill: 0.1 }, transom: { fill: 0.05 } } },
  }),
  designRow({
    id: 'door.flush_lever', family: 'door', form: 'framed', label: 'Flush steel door with lever set and closer', factory: 'createDoor', options: { variant: 'door.flush_lever' },
    eraStart: 1960, eraEnd: null, culture: ['international'], style: 'modern', size: [1.01, 0.398, 2.088], kg: 82.1,
    range: { w: [0.75, 1.3], d: [0.12, 0.6], h: [1.95, 3] }, materials: ['steel', 'stainlessSteel'], src: ['HMDOOR', 'ADA404', 'DESIGN'],
    leaf: leafSize(0.914, 0.044, 2.032, 'spec', 'HMDOOR', { w: [0.62, 1.12], h: [1.85, 2.6] }, { value: 46, basis: 'calc', src: 'HMDOOR' }),
    body: {
      material: { 'swatch.charcoal': { material: 'steel', fill: 0.12 }, 'swatch.slate': { density: 520 }, 'swatch.taupe': { density: 520 }, 'swatch.umber': { density: 520 }, 'swatch.ivory': { density: 520 } },
      mesh: { closerBody: { fill: 0.55 } },
    },
  }),
  designRow({
    id: 'door.glass_leaf', family: 'door', form: 'framed', label: 'Frameless glass door with tube pulls', factory: 'createDoor', options: { variant: 'door.glass_leaf' },
    eraStart: 1955, eraEnd: null, culture: ['international'], style: 'modern', size: [0.978, 0.145, 2.147], kg: 94.6,
    range: { w: [0.75, 1.3], d: [0.09, 0.4], h: [1.95, 3] }, materials: ['sodaGlass', 'stainlessSteel'], src: ['MAKERS', 'DESIGN'],
    leaf: leafSize(0.9, 0.012, 2.1, 'spec', 'MAKERS', { w: [0.62, 1.15], h: [1.85, 2.6] }, { value: 57, basis: 'calc', src: 'MAKERS' }),
    body: { material: { 'swatch.ivory': { material: 'sodaGlass' } }, mesh: { lining: { fill: 0.25 }, pull: { fill: 0.3 }, lunetteFrame: { fill: 0.15 }, transom: { fill: 0.05 } } },
  }),
  designRow({
    id: 'door.shoji_pair', family: 'door', label: 'Sliding shoji pair', factory: 'createDoor', options: { variant: 'door.shoji_pair' },
    eraStart: 1400, eraEnd: null, culture: ['japanese'], style: 'shoin', size: [1.9, 0.12, 1.858], kg: 19.3,
    range: { w: [1.3, 2.4], d: [0.1, 0.42], h: [1.7, 2.7] }, materials: ['cedar', 'paper', 'bronze'], src: ['TANIHATA', 'DESIGN'],
    leaf: leafSize(0.9, 0.03, 1.8, 'est', 'TANIHATA', { w: [0.6, 1.1], h: [1.6, 2.2] }),
    body: { material: { pine: { material: 'cedar' }, shojiPaper: { material: 'paper', fill: 0.15 } } },
  }),
  designRow({
    id: 'door.barn_slider', family: 'door', label: 'Plank barn slider on a flat track', factory: 'createDoor', options: { variant: 'door.barn_slider' },
    eraStart: 1900, eraEnd: null, culture: ['american'], style: 'industrial', size: [2.2, 0.253, 2.348], kg: 46.5,
    range: { w: [1.6, 2.8], d: [0.2, 0.55], h: [2, 2.9] }, materials: ['pine', 'castIron', 'steel'], src: ['DESIGN'],
    leaf: leafSize(1.07, 0.044, 2.13, 'est', 'DESIGN', { w: [0.75, 1.4], h: [1.9, 2.6] }),
  }),
  designRow({
    id: 'door.revolving', family: 'door', form: 'revolving', label: 'Four-wing revolving door', factory: 'createDoor', options: { variant: 'door.revolving' },
    eraStart: 1900, eraEnd: null, culture: ['american', 'international'], style: 'metropolitan', size: [2.176, 2.176, 2.67], kg: 672,
    range: { w: [1.7, 3.1], d: [1.7, 3.1], h: [2.4, 3.2] }, materials: ['bronze', 'sodaGlass', 'brass', 'concrete', 'rubber'], src: ['CSREVOLVE', 'DESIGN'],
    leaf: leafSize(0.92, 0.042, 2.3, 'est', 'CSREVOLVE', { w: [0.7, 1.4], h: [2, 2.6] }),
    body: { mesh: { canopy: { density: 70 }, drum: { fill: 0.14 }, post: { fill: 0.14 }, wingFrame: { fill: 0.16 }, wingKick: { fill: 0.1 }, shaft: { fill: 0.3 }, band: { fill: 0.4 } } },
  }),
  designRow({
    id: 'storage.cabinet_unit', family: 'storage', label: 'Two-door base cabinet', factory: 'createCabinetUnit',
    eraStart: 1930, eraEnd: null, culture: ['european', 'american'], style: 'fitted_kitchen', size: [0.82, 0.617, 0.9], kg: 40.9,
    range: { w: [0.5, 1.3], d: [0.36, 0.75], h: [0.8, 1] }, anchors: ['hinge', 'handle'], materials: ['birch', 'pine', 'oak', 'brass'], src: ['NKBA', 'DESIGN'],
    leaf: leafSize(0.397, 0.02, 0.764, 'est', 'NKBA', { w: [0.24, 0.65], h: [0.6, 0.9] }),
    body: { material: { 'swatch.taupe': { material: 'birch' } }, mesh: { plinth: { material: 'birch', fill: 0.15 } } },
  }),
  designRow({
    id: 'storage.drawer_unit', family: 'storage', label: 'Chest of four drawers', factory: 'createDrawerUnit',
    eraStart: 1680, eraEnd: null, culture: ['british', 'european'], style: 'georgian', size: [0.784, 0.499, 0.86], kg: 31.9,
    range: { w: [0.5, 1.3], d: [0.36, 0.65], h: [0.6, 1.3] }, anchors: ['slider', 'handle'], materials: ['walnut', 'pine', 'brass'], src: ['DESIGN'],
    leaf: leafSize(0.714, 0.018, 0.182, 'est', 'DESIGN', { w: [0.4, 1.25], h: [0.1, 0.4] }),
  }),
], { sources: DOOR_SOURCES });
