/**
 * NEngine Staffs, Walking Sticks & Canes
 *
 * Seventeen sticks from a Middle Kingdom traveller's staff to a trekking pole, and a stand for
 * them. Every stick stands on its ferrule at the local origin with the shaft along +Y; the front
 * is +X, so bent handles run back toward -X and the palm sits a little behind the shaft.
 *
 * Two families of length: a support cane is sized to the wrist crease (Bradley & Hernandez 2011),
 * while surviving dress canes stand 0.2 to 0.4 m taller and carry no weight. `fitStickLength`
 * gives both, and every factory takes the result as `length`.
 */

import { tagFurniture, tagProp } from '../validation/spatial_tags.js';
import { expose, gripAnchor, seat, solidBox, uid } from './common.js';
import { bodySpec } from './bodies.js';
import { tagAnchors } from './anchors.js';
import { defineVariants, designRow, frictionBetween } from './physical.js';
import { arcPoints, sweepTube } from './sweep.js';

const PI = Math.PI;
const UP = [0, 1, 0];
const FRONT = [1, 0, 0];

export const STICK_SOURCES = Object.freeze({
  SWETNAM: 'Wikipedia contributors, Quarterstaff (Swetnam 1615 and later lengths)',
  KUMAR1995: 'Kumar, R. et al. (1995), Methods for estimating the proper length of a cane',
  TREKKING: 'Retail listings of adjustable trekking poles, not opened',
});

// Shares of stature on the figure rig: wrist crease with the arm hanging (`0.418`), handle-centre
// share (`0.402`) plus typical handle top radius (`0.011 m`) so the grip scales identically across
// heights and keeps the loaded elbow inside the clinical bend range, elbow height, and dress canes.
const WRIST_CREASE = 0.418;
const SUPPORT_CENTRE = 0.3975;
const HANDLE_TOP_PAD = 0.011;
const ELBOW = 0.6125;
export const DRESS_CANE_SPAN = Object.freeze([0.52, 0.67]);

/**
 * Stick length in metres for a figure (or a stature in metres).
 *
 *   support  sized by the wrist-crease rule so the loaded elbow flexes 15 to 30 degrees
 *   dress    a walking stick held out from the body, 0.55 of stature
 *   pole     hand at elbow height with the grip's top above it
 *   staff    as tall as the walker
 */
export function fitStickLength(figureOrHeight, use = 'support') {
  const height = typeof figureOrHeight === 'number' ? figureOrHeight : figureOrHeight?.dims?.height;
  if (!(height > 0)) throw new RangeError('fitStickLength: expected a figure or a stature in metres');
  if (use === 'support') {
    // Mitt hands seat the grip ~13 mm closer to the wrist than articulated hands, so they take a
    // slightly taller cane to keep the exact same loaded elbow angle.
    const mitt = Boolean(figureOrHeight?.arms?.[0]?.rig && !figureOrHeight.arms[0].rig.articulated);
    return (mitt ? SUPPORT_CENTRE + 0.005 : SUPPORT_CENTRE) * height + HANDLE_TOP_PAD;
  }
  if (use === 'dress') return 0.55 * height;
  if (use === 'pole') return ELBOW * height + 0.06;
  if (use === 'staff') return height;
  throw new RangeError(`fitStickLength: unknown use "${use}" (expected support, dress, pole or staff)`);
}

// ── Shared parts ─────────────────────────────────────────────────────────────

function metalFerrule(K, g, name, r, { material = K.m.brass, length = 0.03, spike = 0 } = {}) {
  const tip = Math.max(0.0042, r * 0.72);
  K.lathe(g, spike ? K.m.castIron : K.m.steel, spike ? [[0, 0], [0.0022, 0.004], [tip, spike], [0, spike]] : [[0, 0], [tip * 0.8, 0], [tip, 0.0012], [tip, 0.006], [0, 0.006]], 0, 0, 0, 20).name = `${name}.tip`;
  const y0 = spike || 0.005;
  K.lathe(g, material, [[0, y0], [r * 0.92, y0], [r * 1.06, y0 + 0.003], [r * 1.1, y0 + length], [r * 0.9, y0 + length + 0.0008], [0, y0 + length + 0.0008]], 0, 0, 0, 26).name = `${name}.ferrule`;
  return { radius: tip, substance: 'steel', top: y0 + length };
}

function rubberTip(K, g, name, r) {
  K.lathe(g, K.m.rubber, [[0, 0], [r * 1.42, 0], [r * 1.5, 0.002], [r * 1.3, 0.006], [r * 1.38, 0.0085], [r * 1.24, 0.0125], [r * 1.16, 0.04], [r * 1.02, 0.042], [0, 0.042]], 0, 0, 0, 28).name = `${name}.ferrule`;
  return { radius: r * 1.42, substance: 'rubber', top: 0.04 };
}

const shaftOf = (K, g, name, material, y0, y1, radii, extra = {}) => {
  const o = sweepTube(K, g, material, { points: [[0, y0, 0], [0, y1, 0]], radii, sides: 24, segments: 24, ...extra });
  o.name = `${name}.shaft`;
  return o;
};

const collar = (K, g, name, material, y, r, h) => {
  K.lathe(g, material, [[r * 0.8, y], [r * 1.1, y], [r * 1.16, y + h * 0.2], [r * 1.16, y + h * 0.8], [r * 1.1, y + h], [r * 0.8, y + h], [r * 0.8, y]], 0, 0, 0, 28).name = `${name}.collar`;
};

// Slow, irregular swelling of a natural stick, with low knots where branches were trimmed.
const naturalRadius = (r0, r1, knots, amount = 0.05) => (u) => {
  let r = r0 + (r1 - r0) * u;
  r *= 1 + amount * (0.6 * Math.sin(9.1 * u + 0.7) + 0.4 * Math.sin(21.7 * u + 2.1));
  for (let i = 0; i < knots.length; i++) r += 0.0026 * Math.exp(-(((u - knots[i]) / 0.012) ** 2));
  return r;
};

// ── Forms: each returns its frames and the substance of its tip ──────────────

const FORMS = {
  crook(K, g, name, h) {
    const wood = K.mat('#7A4B2B', 0.42, 0.01), r = 0.0112;
    const tip = rubberTip(K, g, name, r);
    // A broad hook with a level top, so the palm bears on a straight span.
    const a = 0.053, b = 0.05, cy = h - r - b, pts = [[0, 0.036, 0], [0, h * 0.4, 0], [0, cy - 0.05, 0]];
    for (let i = 0; i <= 20; i++) {
      const t = (i / 20) * PI, c = Math.cos(t), s = Math.sin(t), p = 2 / 2.7;
      pts.push([-a + a * Math.sign(c) * Math.abs(c) ** p, cy + b * Math.abs(s) ** p, 0]);
    }
    pts.push([-2 * a - 0.0005, cy - 0.024, 0]);
    sweepTube(K, g, wood, { points: pts, radii: [[0, r * 0.92], [0.5, r], [0.93, r * 1.04], [1, r * 0.98]], caps: [0, 0.85], sides: 24, segments: 150 }).name = `${name}.shaft`;
    collar(K, g, name, K.m.silver, cy - 0.075, r, 0.016);
    return { tip, shaftR: r, handle: { at: [-a, h - r, 0], radius: r * 1.03, length: 0.085, pose: 'cane_crook', kind: 'bar' }, hook: { at: [-a, h - 2 * r - 0.0005, 0], radius: a - r } };
  },
  derby(K, g, name, h) {
    const wood = K.m.ebony, dark = K.mat('#2E1D15', 0.3, 0.02), r = 0.0102, top = h - 0.0145;
    const tip = rubberTip(K, g, name, r);
    shaftOf(K, g, name, wood, 0.036, top - 0.004, [[0, r * 0.9], [1, r]]);
    collar(K, g, name, K.m.silver, top - 0.036, r, 0.014);
    sweepTube(K, g, dark, {
      points: [[0.037, top + 0.0065, 0], [0.0285, top - 0.0015, 0], [0.012, top - 0.002, 0], [-0.012, top + 0.0015, 0], [-0.042, top + 0.0005, 0], [-0.07, top - 0.006, 0], [-0.0905, top - 0.0165, 0]],
      radii: [[0, [0.0052, 0.0068]], [0.16, [0.0088, 0.0092]], [0.38, [0.0118, 0.0108]], [0.66, [0.0128, 0.0142]], [0.9, [0.0098, 0.0132]], [1, [0.0072, 0.0098]]], caps: [0.9, 0.7], sides: 26, segments: 60,
    }).name = `${name}.handle`;
    return { tip, shaftR: r, handle: { at: [-0.032, top + 0.001, 0], radius: 0.0128, length: 0.085, pose: 'cane_derby', kind: 'bar' } };
  },
  fritz(K, g, name, h) {
    const wood = K.m.walnut, r = 0.0105, top = h - 0.0125;
    const tip = rubberTip(K, g, name, r);
    shaftOf(K, g, name, wood, 0.036, top - 0.004, [[0, r * 0.9], [1, r]]);
    collar(K, g, name, K.m.brass, top - 0.034, r, 0.011);
    sweepTube(K, g, wood, {
      points: [[0.031, top - 0.0025, 0], [0.008, top, 0], [-0.03, top, 0], [-0.066, top - 0.0045, 0], [-0.0915, top - 0.0135, 0]],
      radii: [[0, [0.0098, 0.0086]], [0.3, [0.0122, 0.0102]], [0.65, [0.0112, 0.0118]], [1, [0.0076, 0.0108]]], caps: [0.5, 0.6], sides: 26, segments: 46,
    }).name = `${name}.handle`;
    return { tip, shaftR: r, handle: { at: [-0.03, top, 0], radius: 0.0118, length: 0.085, pose: 'cane_derby', kind: 'bar' } };
  },
  tee(K, g, name, h) {
    const wood = K.mat('#5E3A22', 0.4, 0.01), r = 0.0108, top = h - 0.0122;
    const tip = rubberTip(K, g, name, r);
    shaftOf(K, g, name, wood, 0.036, top - 0.004, [[0, r * 0.92], [1, r]]);
    collar(K, g, name, K.m.bronzeDark, top - 0.032, r, 0.01);
    sweepTube(K, g, K.m.oak, {
      points: [[0.056, top - 0.002, 0], [0.03, top, 0], [-0.03, top, 0], [-0.056, top - 0.002, 0]],
      radii: [[0, [0.0088, 0.0094]], [0.25, [0.0114, 0.0112]], [0.5, [0.0121, 0.0114]], [0.75, [0.0114, 0.0112]], [1, [0.0088, 0.0094]]], caps: [0.8, 0.8], sides: 26, segments: 40,
    }).name = `${name}.handle`;
    return { tip, shaftR: r, handle: { at: [-0.012, top, 0], radius: 0.0118, length: 0.085, pose: 'cane_derby', kind: 'bar' } };
  },
  // Dress canes: a turned head on a slim, tapering shaft.
  knob(K, g, name, h, row) {
    const o = row.build, r = o.shaft, tip = metalFerrule(K, g, name, r * 0.8, { length: o.ferrule });
    const wood = K.mat(o.color, 0.3, 0.01), head = o.head === 'gold' ? K.m.gold : o.head === 'ivory' ? K.mat('#D8CBB0', 0.34, 0) : o.head === 'silver' ? K.m.silver : K.mat('#4A2A18', 0.3, 0.02);
    const R = o.knob / 2, H = o.headH, y0 = h - H;
    shaftOf(K, g, name, wood, tip.top - 0.004, y0 + 0.004, [[0, r * 0.78], [1, r]]);
    if (o.nodes) for (const u of o.nodes) K.lathe(g, wood, [[r * 0.7, -0.0022], [r * (0.8 + 0.22 * u) * 1.02, -0.0022], [r * (0.8 + 0.22 * u) * 1.09, 0], [r * (0.8 + 0.22 * u) * 1.02, 0.0022], [r * 0.7, 0.0022], [r * 0.7, -0.0022]], 0, tip.top + u * (y0 - tip.top), 0, 22).name = `${name}.node`;
    collar(K, g, name, o.head === 'wood' ? K.m.copper : head, y0 - 0.0065, r, 0.0075);
    const neck = r * 1.1;
    K.lathe(g, head, o.round
      ? [[0, y0], [neck, y0], [neck * 0.98, y0 + H * 0.12], [R * 0.72, y0 + H * 0.24], [R * 0.95, y0 + H * 0.4], [R, y0 + H * 0.56], [R * 0.92, y0 + H * 0.76], [R * 0.66, y0 + H * 0.92], [R * 0.3, y0 + H * 0.99], [0, h]]
      : [[0, y0], [neck, y0], [neck * 1.02, y0 + H * 0.3], [neck * 1.16, y0 + H * 0.55], [R * 0.94, y0 + H * 0.8], [R, y0 + H * 0.88], [R * 0.94, y0 + H * 0.96], [R * 0.6, h - 0.0006], [0, h]], 0, 0, 0, 34).name = `${name}.head`;
    if (o.eyelets) {
      const hole = K.ring(g, head, 0, y0 - 0.055, 0, r * 1.06, 0.0014, 26, 8);
      hole.name = `${name}.eyelet`;
    }
    return { tip, shaftR: r, handle: { at: [0, h - (o.round ? H * 0.44 : R), 0], radius: R, length: 0.05, pose: 'power_25', kind: 'knob' } };
  },
  adjustable(K, g, name, h, row) {
    const tube = K.m.stainless, dark = K.m.rubber, r = 0.009, quad = Boolean(row.build.quad), top = h - 0.0135;
    let tip;
    if (quad) {
      const hub = 0.075;
      for (const [x, z] of [[0.088, 0.058], [0.088, -0.058], [-0.062, 0.058], [-0.062, -0.058]]) {
        sweepTube(K, g, tube, { points: [[0, hub, 0], [x * 0.45, hub - 0.004, z * 0.45], [x * 0.92, hub - 0.022, z * 0.92], [x, 0.034, z], [x, 0.012, z]], radii: 0.0062, sides: 14, segments: 26 }).name = `${name}.leg`;
        K.lathe(g, dark, [[0, 0], [0.0135, 0], [0.0142, 0.002], [0.0115, 0.008], [0.0098, 0.028], [0, 0.028]], x, 0, z, 20).name = `${name}.foot`;
      }
      K.lathe(g, dark, [[0, hub - 0.014], [0.0135, hub - 0.014], [0.0142, hub + 0.012], [0.0112, hub + 0.02], [0, hub + 0.02]], 0, 0, 0, 24).name = `${name}.hub`;
      tip = { radius: 0.0135, substance: 'rubber', top: hub + 0.01 };
    } else tip = rubberTip(K, g, name, r);
    shaftOf(K, g, name, tube, tip.top - 0.004, h * 0.52, r * 0.84);
    sweepTube(K, g, tube, { points: [[0, h * 0.5, 0], [0, top - 0.004, 0]], radii: r, sides: 24, segments: 6 }).name = `${name}.outer`;
    K.lathe(g, dark, [[r * 0.8, h * 0.5 - 0.006], [r * 1.3, h * 0.5 - 0.004], [r * 1.34, h * 0.5 + 0.012], [r * 1.04, h * 0.5 + 0.017], [r * 0.8, h * 0.5 + 0.017], [r * 0.8, h * 0.5 - 0.006]], 0, 0, 0, 24).name = `${name}.lock`;
    for (let i = 0; i < 6; i++) K.cyl(g, K.m.brass, r * 0.99, h * 0.55 + i * 0.024, 0, 0.0021, 0.0016, 10).rotation.z = PI / 2;
    sweepTube(K, g, dark, {
      points: [[0.03, top - 0.0015, 0], [0.008, top, 0], [-0.03, top + 0.0005, 0], [-0.066, top - 0.003, 0], [-0.088, top - 0.0095, 0]],
      radii: [[0, [0.0092, 0.0102]], [0.3, [0.0118, 0.0112]], [0.65, [0.0128, 0.0152]], [0.9, [0.0108, 0.0168]], [1, [0.0082, 0.0132]]], caps: [0.7, 0.7], sides: 26, segments: 46,
    }).name = `${name}.handle`;
    return { tip, shaftR: r, handle: { at: [-0.03, top, 0], radius: 0.0128, length: 0.085, pose: 'cane_derby', kind: 'bar' } };
  },
  // Long staffs, held on the shaft.
  quarterstaff(K, g, name, h) {
    const wood = K.mat('#A17B4F', 0.55, 0.01), r = 0.0155, tip = metalFerrule(K, g, name, r * 0.94, { material: K.m.castIron, length: 0.036 });
    shaftOf(K, g, name, wood, tip.top - 0.004, h - 0.03, [[0, r * 0.95], [0.5, r], [1, r * 0.95]]);
    K.lathe(g, K.m.castIron, [[0, h - 0.036], [r * 1.04, h - 0.036], [r * 1.02, h - 0.004], [r * 0.8, h], [0, h]], 0, 0, 0, 26).name = `${name}.cap`;
    return { tip, shaftR: r, staff: true };
  },
  shepherd(K, g, name, h) {
    const wood = K.mat('#6B4429', 0.6, 0.01), horn = K.mat('#B79A6B', 0.3, 0.01), r = 0.0135, tip = metalFerrule(K, g, name, r * 0.92, { length: 0.034 });
    const cy = h - 0.0605 - 0.0095, a = 0.052;
    shaftOf(K, g, name, wood, tip.top - 0.004, cy - 0.03, naturalRadius(r * 0.92, r, [0.22, 0.47, 0.71]), { segments: 90 });
    collar(K, g, name, K.m.brass, cy - 0.044, r, 0.012);
    const pts = [[0, cy - 0.036, 0], [0.001, cy - 0.008, 0], ...arcPoints(-a + 0.002, cy, a, 0, PI * 1.02, 18), [-2 * a - 0.004, cy - 0.028, 0], [-2 * a - 0.018, cy - 0.044, 0], [-2 * a - 0.032, cy - 0.044, 0]];
    pts.forEach((p, i) => { if (i >= 2 && i <= 20) p[1] = cy + (p[1] - cy) * 1.16; });
    sweepTube(K, g, horn, { points: pts, radii: [[0, 0.0132], [0.2, 0.0118], [0.6, 0.0098], [0.9, 0.0072], [1, 0.0058]], caps: [0.3, 0.9], sides: 22, segments: 110 }).name = `${name}.hook`;
    return { tip, shaftR: r, staff: true, hook: { at: [-a + 0.002, h - 0.0195, 0], radius: a - 0.012 } };
  },
  pilgrim(K, g, name, h) {
    const wood = K.mat('#80593A', 0.66, 0), r = 0.0142, tip = metalFerrule(K, g, name, r * 0.9, { material: K.m.castIron, length: 0.04, spike: 0.04 });
    shaftOf(K, g, name, wood, tip.top - 0.004, h - 0.035, naturalRadius(r * 0.94, r, [0.18, 0.52], 0.025), { segments: 80 });
    // The two turned knops of the bourdon.
    const knop = (y, R, H, part) => { K.lathe(g, wood, [[0, y - H / 2], [r * 1.02, y - H / 2], [r * 1.12, y - H * 0.34], [R * 0.86, y - H * 0.18], [R, y], [R * 0.86, y + H * 0.18], [r * 1.12, y + H * 0.34], [r * 1.02, y + H / 2], [0, y + H / 2]], 0, 0, 0, 30).name = `${name}.${part}`; };
    knop(h - 0.215, 0.025, 0.056, 'knop');
    K.lathe(g, wood, [[0, h - 0.062], [r * 1.02, h - 0.062], [r * 1.14, h - 0.054], [0.0235, h - 0.042], [0.027, h - 0.026], [0.0235, h - 0.009], [0.0125, h - 0.001], [0, h]], 0, 0, 0, 30).name = `${name}.pommel`;
    return { tip, shaftR: r, staff: true };
  },
  traveller(K, g, name, h) {
    const wood = K.mat('#8C6A45', 0.82, 0), r = 0.0135, tip = { radius: r * 0.8, substance: 'oak', top: 0 };
    const bend = (y) => 0.006 * Math.sin((y / h) * PI * 1.7 + 0.3) - 0.006 * Math.sin(0.3), fork = h * 0.905, x0 = bend(fork);
    const pts = Array.from({ length: 9 }, (_, i) => { const y = (fork * i) / 8; return [bend(y), y, 0]; });
    sweepTube(K, g, wood, { points: [...pts, [x0 + 0.014, h * 0.95, 0], [x0 + 0.03, h - 0.006, 0]], radii: (u) => naturalRadius(r * 0.84, r * 0.92, [0.2, 0.37, 0.64])(u) * (u > 0.9 ? 1 - 2.4 * (u - 0.9) : 1), caps: [0.25, 0.6], sides: 22, segments: 110 }).name = `${name}.shaft`;
    sweepTube(K, g, wood, { points: [[x0 - 0.001, fork - 0.02, 0], [x0 - 0.013, h * 0.94, 0], [x0 - 0.031, h - 0.018, 0]], radii: [[0, r * 0.72], [0.5, r * 0.68], [1, r * 0.52]], caps: [0.4, 0.6], sides: 18, segments: 24 }).name = `${name}.fork`;
    return { tip, shaftR: r * 0.92, staff: true };
  },
  crosier(K, g, name, h) {
    const gilt = K.m.gold, pale = K.mat('#CFC2A2', 0.42, 0.01), r = 0.0125, tip = metalFerrule(K, g, name, r * 0.92, { length: 0.05, spike: 0.03, material: gilt });
    const base = h - 0.395;
    shaftOf(K, g, name, K.mat('#4B2C1B', 0.4, 0.01), tip.top - 0.004, base + 0.004, [[0, r * 0.94], [1, r]]);
    for (const y of [base - 0.42, base - 0.86]) collar(K, g, name, gilt, y, r, 0.022);
    K.lathe(g, gilt, [[0, base], [r * 1.1, base], [r * 1.25, base + 0.012], [r * 1.05, base + 0.024], [0.022, base + 0.036], [0.031, base + 0.052], [0.022, base + 0.068], [r * 1.05, base + 0.08], [r * 1.2, base + 0.092], [0.0098, base + 0.104], [0, base + 0.104]], 0, 0, 0, 36).name = `${name}.knop`;
    for (let i = 0; i < 6; i++) { const a = (i / 6) * 2 * PI; K.egg(g, gilt, 0.0295 * Math.cos(a), base + 0.052, 0.0295 * Math.sin(a), 0.0072, 0.0085, 0.0072, 14).name = `${name}.boss`; }
    // Volute: the crook leaves the shaft, rises and winds inward.
    const cx = -0.052, cy = h - 0.0925, pts = [[0, base + 0.1, 0], [0.004, base + 0.15, 0], [0.012, cy - 0.055, 0]];
    for (let i = 0; i <= 44; i++) { const t = i / 44, a = -0.42 + t * PI * 3.35, R = 0.083 * (1 - 0.8 * t ** 0.9); pts.push([cx + R * Math.cos(a), cy + R * Math.sin(a), 0]); }
    sweepTube(K, g, pale, { points: pts, radii: [[0, 0.0098], [0.35, 0.0094], [0.75, 0.0068], [1, 0.004]], caps: [0.3, 1], sides: 22, segments: 190 }).name = `${name}.crook`;
    K.egg(g, gilt, cx - 0.002, cy, 0, 0.0135, 0.0135, 0.0105, 18).name = `${name}.flower`;
    for (let i = 0; i < 6; i++) { const a = -0.1 + i * 0.52, R = 0.0835 * (1 - 0.8 * ((a + 0.42) / (PI * 3.35)) ** 0.9) + 0.0105; const b = K.egg(g, gilt, cx + R * Math.cos(a), cy + R * Math.sin(a), 0, 0.0088, 0.0055, 0.0062, 14); b.rotation.z = a; b.name = `${name}.crocket`; }
    return { tip, shaftR: r, staff: true };
  },
  drop_crosier(K, g, name, h) {
    const gilt = K.m.gold, bronze = K.m.bronzeDark, r = 0.0135, tip = metalFerrule(K, g, name, r * 0.9, { length: 0.06, spike: 0.025, material: gilt });
    const a = 0.055, cy = h - 0.0145 - a;
    shaftOf(K, g, name, bronze, tip.top - 0.004, cy - 0.02, r);
    for (const y of [0.27, 0.5, 0.73]) K.lathe(g, gilt, [[r * 0.8, -0.022], [r * 1.12, -0.022], [r * 1.5, -0.01], [r * 1.62, 0], [r * 1.5, 0.01], [r * 1.12, 0.022], [r * 0.8, 0.022], [r * 0.8, -0.022]], 0, h * y, 0, 32).name = `${name}.knop`;
    sweepTube(K, g, bronze, { points: [[0, cy - 0.03, 0], ...arcPoints(-a, cy, a, 0, PI * 0.93, 16), [-2 * a - 0.0035, cy - 0.02, 0], [-2 * a - 0.0035, cy - 0.062, 0]], radii: [[0, [0.0135, 0.0125]], [0.5, [0.0145, 0.0115]], [1, [0.0145, 0.0135]]], caps: [0, 0.15], sides: 24, segments: 70 }).name = `${name}.crook`;
    K.lathe(g, gilt, [[0, -0.004], [0.0125, -0.004], [0.0165, 0], [0.0165, 0.007], [0.0125, 0.011], [0, 0.011]], -2 * a - 0.0035, cy - 0.066, 0, 26).name = `${name}.drop`;
    return { tip, shaftR: r, staff: true };
  },
  trekking(K, g, name, h) {
    const tube = K.mat('#3C4A4F', 0.36, 0.35), cork = K.mat('#A87B4E', 0.9, 0), dark = K.m.rubber;
    K.lathe(g, K.m.steel, [[0, 0], [0.0012, 0.0008], [0.0026, 0.006], [0.0038, 0.022], [0, 0.022]], 0, 0, 0, 16).name = `${name}.tip`;
    K.lathe(g, dark, [[0, 0.02], [0.0052, 0.02], [0.0072, 0.05], [0.0074, 0.062], [0, 0.062]], 0, 0, 0, 22).name = `${name}.ferrule`;
    K.lathe(g, dark, [[0.0068, 0.0635], [0.0245, 0.0625], [0.0265, 0.0645], [0.0245, 0.0665], [0.0068, 0.0685], [0.0068, 0.0635]], 0, 0, 0, 30).name = `${name}.basket`;
    shaftOf(K, g, name, tube, 0.058, h * 0.4, 0.0062);
    sweepTube(K, g, tube, { points: [[0, h * 0.385, 0], [0, h * 0.7, 0]], radii: 0.0072, sides: 20, segments: 6 }).name = `${name}.middle`;
    sweepTube(K, g, tube, { points: [[0, h * 0.685, 0], [0, h - 0.12, 0]], radii: 0.0082, sides: 20, segments: 6 }).name = `${name}.outer`;
    for (const y of [h * 0.385, h * 0.685]) K.lathe(g, dark, [[0.006, y - 0.006], [0.0102, y - 0.004], [0.0106, y + 0.016], [0.0086, y + 0.02], [0.006, y + 0.02], [0.006, y - 0.006]], 0, 0, 0, 22).name = `${name}.lock`;
    sweepTube(K, g, cork, { points: [[0, h - 0.128, 0], [0.0008, h - 0.09, 0], [0.0004, h - 0.05, 0], [0.003, h - 0.018, 0]], radii: [[0, 0.0118], [0.3, 0.0148], [0.6, 0.0136], [0.86, 0.0158], [1, 0.0142]], caps: [0.2, 0.2], sides: 24, segments: 30 }).name = `${name}.grip`;
    K.lathe(g, dark, [[0, h - 0.018], [0.0162, h - 0.018], [0.0176, h - 0.01], [0.014, h - 0.002], [0, h]], 0.003, 0, 0, 26).name = `${name}.pommel`;
    sweepTube(K, g, dark, { points: [[-0.012, h - 0.02, 0], [-0.04, h - 0.05, 0.004], [-0.05, h - 0.11, 0.006], [-0.036, h - 0.15, 0.002], [-0.024, h - 0.11, -0.004], [-0.011, h - 0.034, -0.002]], radii: [[0, [0.0009, 0.0068]], [1, [0.0009, 0.0068]]], caps: [0.5, 0.5], sides: 12, segments: 60 }).name = `${name}.strap`;
    return { tip: { radius: 0.0026, substance: 'steel', top: 0.06 }, shaftR: 0.0082, handle: { at: [0.0008, h - 0.075, 0], radius: 0.0145, length: 0.09, pose: 'power_16', kind: 'shaft' } };
  },
};

/**
 * Builds a stick of any `stick.*` row. `length` overrides the row's own (see `fitStickLength`).
 *
 * Grip frames: `handle` (where there is one), `balance` at the centre of mass for carrying, and
 * on staffs `high`, `mid` and `low` along the shaft. `anchors.tip` and `anchors.handle` are scene
 * nodes; `info.hook` gives the opening of a crook.
 */
export function createStick(K, parent, opts = {}) {
  const variant = opts.variant ?? 'cane_crook', row = STICK_VARIANTS[`stick.${variant}`];
  if (!row) throw new RangeError(`createStick: unknown variant "${variant}" (expected ${Object.keys(STICK_VARIANTS).filter((k) => k.startsWith('stick.')).map((k) => k.slice(6)).join(', ')})`);
  const h = opts.length ?? row.dims.h;
  if (!(h > 0.4 && h < 4)) throw new RangeError('createStick: length must lie between 0.4 and 4 m');
  const g = seat(K.anchor(parent, uid('Stick', opts.name)), opts), name = g.name;
  const f = FORMS[row.build.form](K, g, name, h, row);
  const spec = bodySpec(g, row), frames = [];
  const add = (label, at, { y, z, radius, length, pose, role = 'support', hands = 1 }) => {
    const node = gripAnchor(K, g, `${name}.${label}`, at[0], at[1], at[2], pose);
    frames.push({ name: label, node, y, z, radius, length, hands, role, handPose: pose });
    return node;
  };
  const r = f.shaftR, anchors = { tip: K.anchor(g, `${name}.tip`) };
  if (f.handle) {
    const H = f.handle, bar = H.kind !== 'shaft';
    // On a bar or knob the palm bears from above, thumb side forward; a pole is gripped like a rail.
    anchors.handle = add('handle', H.at, { y: bar ? FRONT : UP, z: bar ? UP : [-1, 0, 0], radius: H.radius, length: H.length, pose: H.pose });
  }
  const shaftPose = r > 0.013 ? 'power_16' : 'power_10', along = { y: UP, z: [-1, 0, 0], radius: r * 1.06, pose: shaftPose };
  const com = spec.body.com[1];
  anchors.balance = add('balance', [0, Math.min(com, h - 0.16), 0], { ...along, length: 0.1 });
  if (f.staff) {
    anchors.high = add('high', [0, h * 0.78, 0], { ...along, length: 0.1, role: 'support' });
    anchors.mid = add('mid', [0, h * 0.62, 0], { ...along, length: 0.1, role: 'support' });
    anchors.low = add('low', [0, h * 0.46, 0], { ...along, length: 0.1, role: 'steady' });
    anchors.handle = anchors.high;
  }
  const mu = frictionBetween(f.tip.substance, 'oak').muS.value;
  tagAnchors(g, { grips: frames, ferrule: { node: g, y: UP, z: FRONT, radius: f.tip.radius, mu } });
  tagProp(g, { id: name, held: opts.held ?? true, com: 'measured', ...spec });
  if (f.hook) anchors.hook = K.anchor(g, `${name}.hook`, ...f.hook.at);
  return expose(g, {}, anchors, {
    kind: 'stick', form: row.build.form, use: row.build.use, length: h, shaftRadius: r, tipRadius: f.tip.radius, mu,
    handleKind: f.handle?.kind ?? 'shaft', balance: com, hook: f.hook ? { at: f.hook.at.slice(), radius: f.hook.radius } : null,
  });
}

/**
 * Iron cane stand: drip tray, four posts and a ring top. `info.slots` lists where sticks stand:
 * `at` is the ferrule and `lean` the shaft direction, both in the stand's own frame.
 */
export function createCaneStand(K, parent, opts = {}) {
  const row = STICK_VARIANTS['stand.cane_stand'], g = seat(K.anchor(parent, uid('CaneStand', opts.name)), opts), name = g.name;
  const iron = K.m.castIron, { w, h } = row.dims, R = w / 2;
  K.lathe(g, iron, [[0, 0], [R, 0], [R, 0.014], [R * 0.93, 0.034], [R * 0.86, 0.034], [R * 0.82, 0.012], [0, 0.012]], 0, 0, 0, 40).name = `${name}.tray`;
  for (let i = 0; i < 4; i++) {
    const a = PI / 4 + (i * PI) / 2, x = Math.cos(a) * R * 0.88, z = Math.sin(a) * R * 0.88;
    K.rod(g, iron, [x, 0.03, z], [x, h - 0.02, z], 0.0062, 14).name = `${name}.post`;
    K.egg(g, K.m.brass, x, h - 0.006, z, 0.0115, 0.0125, 0.0115, 16).name = `${name}.finial`;
  }
  for (const [y, part] of [[h - 0.045, 'ringTop'], [h * 0.42, 'ringMid']]) K.ring(g, iron, 0, y, 0, R * 0.88, 0.0055, 40, 10).name = `${name}.${part}`;
  for (const yaw of [0, PI / 2]) {
    const bar = K.rod(g, iron, [-R * 0.88, h - 0.045, 0], [R * 0.88, h - 0.045, 0], 0.0038, 10), turn = K.anchor(g, `${name}.cross`);
    turn.add(bar);
    turn.rotation.y = yaw;
    bar.name = `${name}.bar`;
  }
  const slots = [0, 1, 2, 3].map((i) => {
    const a = (i * PI) / 2 + PI / 4, x = Math.cos(a) * R * 0.34, z = Math.sin(a) * R * 0.34, y1 = h - 0.045;
    // Leaning out until the shaft meets the ring.
    const dx = Math.cos(a) * R * 0.3, dz = Math.sin(a) * R * 0.3, n = Math.hypot(dx, y1, dz);
    return Object.freeze({ at: Object.freeze([x, 0.0125, z]), lean: Object.freeze([dx / n, y1 / n, dz / n]) });
  });
  tagFurniture(g, {
    id: name, kind: 'stand', solids: [solidBox('tray', 0, 0.017, 0, w, 0.034, w), solidBox('top', 0, h - 0.03, 0, w * 0.9, 0.06, w * 0.9)], com: 'measured', ...bodySpec(g, row),
  });
  return expose(g, {}, { rim: K.anchor(g, `${name}.rim`, 0, h - 0.045, R * 0.88) }, { slots: Object.freeze(slots), rimY: h - 0.045, radius: R });
}

// ── Variant rows ─────────────────────────────────────────────────────────────

function stickRow(id, label, form, use, dims, mass, extra) {
  const { shape = 'cane', loose = false, build = {}, era, status = 'original', ...rest } = extra;
  return {
    id: `stick.${id}`, family: 'stick', ...(loose ? {} : { form: shape }), label, factory: 'createStick', options: { variant: id }, build: { form, use, ...build },
    eraStart: era[0], eraEnd: era[1], status, dims, mass, ...rest,
  };
}
const size = (w, d, h, basis, src, range) => ({ w, d, h, basis, src, ...(range ? { range } : {}) });
const kg = (value, lo, hi, basis, src) => ({ value, lo, hi, basis, src });
const FITTED = { h: [0.6, 0.95] };

/** Variant rows of every stick and of the stand. */
export const STICK_VARIANTS = defineVariants([
  stickRow('cane_crook', 'Steam-bent crook cane', 'crook', 'support', size(0.134, 0.034, 0.72, 'assumed', 'ASSUMED', FITTED), kg(0.274, 0.16, 0.4, 'est', 'WOODDB'), {
    era: [1880, null], culture: ['british', 'european'], style: 'crook', status: 'reconstruction', materials: ['beech', 'silver', 'rubber'], src: ['BRADLEY2011', 'WOODDB'],
    body: { mesh: { shaft: { material: 'beech' }, collar: { material: 'silver', fill: 0.5 } }, fallback: 'rubber' }, note: 'Sized to the wrist crease of a 1.72 m figure. No measured record opened.',
  }),
  stickRow('cane_derby', 'Derby cane in ebonised wood', 'derby', 'support', size(0.139, 0.032, 0.72, 'assumed', 'ASSUMED', FITTED), kg(0.27, 0.16, 0.42, 'est', 'WOODDB'), {
    era: [1850, null], culture: ['british'], style: 'derby', status: 'reconstruction', materials: ['ebony', 'silver', 'rubber'], src: ['BRADLEY2011', 'WOODDB'],
    body: { mesh: { shaft: { material: 'ebony' }, handle: { material: 'ebony' }, collar: { material: 'silver', fill: 0.5 } }, fallback: 'rubber' }, note: 'No measured record opened.',
  }),
  stickRow('cane_fritz', 'Fritz cane with level handle', 'fritz', 'support', size(0.1345, 0.032, 0.72, 'assumed', 'ASSUMED', FITTED), kg(0.191, 0.12, 0.33, 'est', 'WOODDB'), {
    era: [1860, null], culture: ['german', 'austrian'], style: 'fritz', status: 'reconstruction', materials: ['walnut', 'brass', 'rubber'], src: ['BRADLEY2011', 'WOODDB'],
    body: { mesh: { shaft: { material: 'walnut' }, handle: { material: 'walnut' }, collar: { material: 'brass', fill: 0.5 } }, fallback: 'rubber' }, note: 'No measured record opened.',
  }),
  stickRow('cane_tee', 'T-handled cane', 'tee', 'support', size(0.127, 0.0325, 0.72, 'assumed', 'ASSUMED', FITTED), kg(0.193, 0.14, 0.36, 'est', 'WOODDB'), {
    era: [1700, null], culture: ['european', 'american'], style: 'tau_handle', status: 'reconstruction', materials: ['cherry', 'oak', 'bronze', 'rubber'], src: ['BRADLEY2011', 'WOODDB'],
    body: { mesh: { shaft: { material: 'cherry' }, handle: { material: 'oak' }, collar: { material: 'bronze', fill: 0.5 } }, fallback: 'rubber' }, note: 'No measured record opened.',
  }),
  stickRow('cane_malacca_knob', 'Elbow-high malacca with ivory knob', 'knob', 'dress', size(0.0285, 0.0285, 1.155, 'rec', 'VAM', { h: [0.85, 1.25] }), kg(0.2, 0.12, 0.34, 'est', 'WOODDB'), {
    era: [1700, 1800], culture: ['british'], style: 'georgian', materials: ['rattan', 'ivory', 'gold', 'brass'], src: ['VAM', 'WOODDB'],
    build: { knob: 0.028, headH: 0.038, shaft: 0.0093, ferrule: 0.05, color: '#8B5A2E', head: 'ivory', round: true, eyelets: true },
    body: { mesh: { shaft: { material: 'rattan' }, head: { material: 'ivory' }, collar: { material: 'brass', fill: 0.5 }, eyelet: { material: 'brass' }, ferrule: { material: 'brass', fill: 0.35 } }, fallback: 'steel' }, note: 'V&A 1319-1900, about 1760. A dress cane, not for weight.',
  }),
  stickRow('cane_gold_head', 'Malacca with chased gold head', 'knob', 'dress', size(0.0325, 0.0325, 0.903, 'rec', 'VAM', { h: [0.8, 1.2] }), kg(0.22, 0.12, 0.36, 'est', 'WOODDB'), {
    era: [1700, 1790], culture: ['german', 'british'], style: 'baroque', materials: ['rattan', 'gold', 'brass'], src: ['VAM', 'WOODDB'],
    build: { knob: 0.032, headH: 0.061, shaft: 0.0098, ferrule: 0.045, color: '#9A6432', head: 'gold', round: false, eyelets: true },
    body: { mesh: { shaft: { material: 'rattan' }, head: { material: 'brass', fill: 0.25 }, collar: { material: 'brass', fill: 0.4 }, eyelet: { material: 'brass' }, ferrule: { material: 'brass', fill: 0.35 } }, fallback: 'steel' }, note: 'V&A 848-1882. The head is a thin shell over a core.',
  }),
  stickRow('cane_physician', 'Physician\'s cane with wooden knob', 'knob', 'dress', size(0.0435, 0.0435, 0.92, 'rec', 'SMG', { h: [0.8, 1.2] }), kg(0.22, 0.15, 0.32, 'rec', 'SMG'), {
    era: [1800, 1910], culture: ['british', 'european'], style: 'physician', materials: ['rattan', 'walnut', 'copper'], src: ['SMG'],
    build: { knob: 0.043, headH: 0.05, shaft: 0.0098, ferrule: 0.04, color: '#6E4524', head: 'wood', round: true },
    body: { mesh: { shaft: { density: 680 }, head: { material: 'walnut' }, collar: { material: 'copper', fill: 0.7 }, ferrule: { material: 'brass', fill: 0.7 } }, fallback: 'steel' }, note: 'Science Museum Group A651610, 1850 to 1900.',
  }),
  stickRow('stick_slim', 'Slim promenade stick with silver head', 'knob', 'dress', size(0.0242, 0.0242, 0.906, 'rec', 'SMG', { h: [0.8, 1.2] }), kg(0.16, 0.1, 0.24, 'rec', 'SMG'), {
    era: [1830, 1935], culture: ['british', 'french', 'american'], style: 'promenade', materials: ['bamboo', 'silver', 'steel'], src: ['SMG', 'WOODDB'],
    build: { knob: 0.024, headH: 0.034, shaft: 0.0079, ferrule: 0.05, color: '#4A2B1A', head: 'silver', round: true, nodes: [0.12, 0.26, 0.39, 0.51, 0.62, 0.72, 0.81, 0.89] },
    body: { mesh: { shaft: { density: 740 }, node: { density: 740 }, head: { material: 'silver', fill: 0.32 }, collar: { material: 'silver', fill: 0.6 }, ferrule: { material: 'brass', fill: 0.45 } }, fallback: 'steel' }, note: 'Length and weight after Science Museum Group A661275.',
  }),
  stickRow('cane_adjustable', 'Adjustable aluminium cane', 'adjustable', 'support', size(0.128, 0.034, 0.8, 'rec', 'VAM', { h: [0.6, 1.01] }), kg(0.37, 0.24, 0.5, 'rec', 'VAM'), {
    era: [1960, null], culture: ['british', 'european', 'american'], style: 'medical', materials: ['aluminium', 'rubber', 'brass'], src: ['VAM', 'BRADLEY2011'],
    body: { mesh: { shaft: { material: 'aluminium', fill: 0.62 }, outer: { material: 'aluminium', fill: 0.68 }, handle: { material: 'rubber' } }, material: { stainless: { material: 'aluminium', fill: 0.35 } }, fallback: 'rubber' }, note: 'V&A T.82:1, 2-2026: 0.73 to 1.01 m, 0.432 kg.',
  }),
  stickRow('cane_quad', 'Quad-base support cane', 'adjustable', 'support', size(0.19, 0.1445, 0.8, 'assumed', 'ASSUMED', { h: [0.6, 1.01] }), kg(0.5, 0.36, 0.85, 'est', 'VAM'), {
    loose: true, build: { quad: true }, era: [1960, null], culture: ['american', 'european'], style: 'medical', status: 'reconstruction', materials: ['aluminium', 'steel', 'rubber', 'brass'], src: ['VAM', 'BRADLEY2011', 'ASSUMED'],
    body: { mesh: { shaft: { material: 'aluminium', fill: 0.3 }, outer: { material: 'aluminium', fill: 0.36 }, handle: { material: 'rubber' }, leg: { material: 'steel', fill: 0.42 } }, material: { stainless: { material: 'aluminium', fill: 0.3 } }, fallback: 'rubber' }, note: 'Shaft after the adjustable cane; the four-footed base is assumed.',
  }),
  stickRow('staff_traveller', 'Forked traveller\'s staff', 'traveller', 'staff', size(0.0835, 0.0285, 1.13, 'rec', 'MET', { w: [0.06, 0.11], h: [1, 1.25] }), kg(0.376, 0.25, 0.62, 'est', 'WOODDB'), {
    era: [-2124, -1504], culture: ['egyptian'], style: 'middle_kingdom', materials: ['oak'], src: ['MET', 'WOODDB'], body: { fallback: 'oak' }, note: 'Met 27.3.47, tamarisk, weighed here as oak. Only the length is recorded.',
  }),
  stickRow('staff_quarter', 'Ash quarterstaff with iron ferrules', 'quarterstaff', 'staff', size(0.0325, 0.0325, 2.25, 'rec', 'SWETNAM', { h: [1.8, 2.7] }), kg(1.19, 0.9, 1.75, 'calc', 'WOODDB'), {
    shape: 'staff', era: [1500, 1750], culture: ['english'], style: 'martial', materials: ['ashWood', 'castIron'], src: ['SWETNAM', 'WOODDB'],
    body: { mesh: { shaft: { material: 'ashWood' }, ferrule: { material: 'castIron', fill: 0.3 }, cap: { material: 'castIron', fill: 0.3 } }, fallback: 'steel' }, note: 'Diameter assumed at 31 mm.',
  }),
  stickRow('staff_shepherd', 'Shepherd\'s crook with horn head', 'shepherd', 'staff', size(0.1615, 0.0315, 1.4, 'assumed', 'ASSUMED', { h: [1.3, 1.65] }), kg(0.735, 0.38, 0.9, 'est', 'WOODDB'), {
    shape: 'staff', era: [1600, null], culture: ['british'], style: 'pastoral', status: 'reconstruction', materials: ['beech', 'bone', 'brass'], src: ['ASSUMED', 'WOODDB'],
    body: { mesh: { shaft: { material: 'beech' }, hook: { material: 'bone' }, collar: { material: 'brass', fill: 0.5 }, ferrule: { material: 'brass', fill: 0.3 } }, fallback: 'steel' }, note: 'No measured record opened. Hazel weighed as beech, horn as bone.',
  }),
  stickRow('staff_pilgrim', 'Pilgrim\'s bourdon with two knops', 'pilgrim', 'staff', size(0.054, 0.054, 1.68, 'assumed', 'ASSUMED', { h: [1.45, 1.95] }), kg(0.85, 0.5, 1.2, 'est', 'WOODDB'), {
    shape: 'staff', era: [1100, 1700], culture: ['french', 'spanish', 'european'], style: 'pilgrimage', status: 'reconstruction', materials: ['ashWood', 'wroughtIron'], src: ['ASSUMED', 'WOODDB'],
    body: { mesh: { ferrule: { material: 'wroughtIron', fill: 0.3 }, tip: { material: 'wroughtIron' } }, fallback: 'ashWood' }, note: 'Form after medieval images of pilgrims; no measured record opened.',
  }),
  stickRow('crosier_volute', 'Crosier with ivory volute', 'crosier', 'staff', size(0.1545, 0.067, 2.019, 'rec', 'MET', { w: [0.12, 0.2], h: [1.8, 2.15] }), kg(1.31, 0.95, 2.3, 'est', 'WOODDB'), {
    shape: 'crosier', era: [1200, 1600], culture: ['italian', 'french', 'german'], style: 'gothic', materials: ['walnut', 'ivory', 'copper', 'brass'], src: ['MET', 'VAM', 'WOODDB'],
    body: { mesh: { shaft: { material: 'walnut' }, crook: { material: 'ivory' }, knop: { material: 'copper', fill: 0.35 }, boss: { material: 'copper', fill: 0.35 }, collar: { material: 'brass', fill: 0.5 }, ferrule: { material: 'brass', fill: 0.35 }, crocket: { material: 'brass', fill: 0.3 }, flower: { material: 'brass', fill: 0.3 } }, fallback: 'steel' }, note: 'Length after Met 25.120.216; knop after V&A 7950-1862.',
  }),
  stickRow('crosier_drop', 'Drop-headed Irish crosier', 'drop_crosier', 'staff', size(0.159, 0.044, 1.181, 'rec', 'MET', { w: [0.12, 0.18] }), kg(1.55, 1, 2.4, 'est', 'ETBMETAL'), {
    shape: 'crosier', era: [1000, 1200], culture: ['irish'], style: 'insular', status: 'replica', materials: ['bronze', 'yew'], src: ['MET', 'ETBMETAL'],
    body: { mesh: { shaft: { density: 1500 }, crook: { density: 2100 }, knop: { material: 'bronze', fill: 0.35 }, drop: { material: 'bronze', fill: 0.5 }, ferrule: { material: 'bronze', fill: 0.35 } }, fallback: 'steel' }, note: 'Met 08.23.22, a replica of an 11th-century original. Bronze sheets over a wooden core.',
  }),
  stickRow('pole_trekking', 'Telescoping trekking pole', 'trekking', 'pole', size(0.079, 0.053, 1.12, 'assumed', 'TREKKING', { w: [0.06, 0.1], h: [0.95, 1.35] }), kg(0.206, 0.17, 0.33, 'est', 'TREKKING'), {
    era: [1974, null], culture: ['european', 'american', 'japanese'], style: 'outdoor', materials: ['aluminium', 'cork', 'rubber', 'steel'], src: ['TREKKING', 'NISTX'],
    body: { mesh: { shaft: { material: 'aluminium', fill: 0.4 }, middle: { material: 'aluminium', fill: 0.34 }, outer: { material: 'aluminium', fill: 0.3 }, grip: { material: 'cork' }, strap: { density: 400 } }, fallback: 'rubber' }, note: 'Size and weight from unopened retail listings; verify before use.',
  }),
  designRow({
    id: 'stand.cane_stand', family: 'stand', label: 'Cast-iron cane stand', factory: 'createCaneStand', eraStart: 1840, eraEnd: 1930, culture: ['british', 'french', 'european'], style: 'victorian',
    size: [0.27, 0.27, 0.56], kg: 8.65, materials: ['castIron', 'brass'], body: { mesh: { tray: { fill: 0.8 } }, fallback: 'castIron' }, note: 'Composite period form.',
  }),
], { sources: STICK_SOURCES });

export const STICK_CATALOG = Object.freeze({ createStick, createCaneStand });
