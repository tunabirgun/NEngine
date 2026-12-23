/**
 * NEngine Sign Crafts
 *
 * Builders for signs made by hand or cut from film: brushed tin, domed enamel, ridged gold on glass, film
 * panels, shaped boards on an iron arm, city plates, price boards, window lettering and felt-pen cards. Same
 * contract as the bodies in `sign_bodies.js`: `(atlas, parent, options)` returns a group whose origin is the
 * centre of the sign on the wall plane, facing local +Z. `createSign` is the public entry.
 *
 * Lettering is a list of lines, each stretched to the width of its field as a sign painter does:
 *
 *   { text, hand | face, size, ink, shade, shadeBy, edge, arch, rise, flat, align }
 *
 *   hand     a painter's hand or 'script' (`brush_lettering.js`); face: an outline face instead
 *   size     height relative to the other lines of the field
 *   shade    colour of a block shade; shadeBy: [right, down] in capital heights; shadeFrom: ground left between them, 0..1
 *   edge     colour of a contour round the letters
 *   flat     an even coat without the marks of the bristles, as with a stencil or film
 */

import { rgb, mix, shade, step, noise, fbm, rectPath, roundRect, ellipse, strokePath, move, area, contrastRatio } from './raster.js';
import { fitText } from './lettering.js';
import { strokeLine, strokeContours, strokeReach, sweepShade, brushStrokes } from './brush_lettering.js';
import { paintRidged, GOLD } from './ridge.js';
import { weatherSheet, weatherOf } from './weathering.js';
import { drawPicture } from './sign_pictures.js';
import { frame, screws } from './sign_bodies.js';
import { chain, screwEye, wireNail } from './fixings.js';

const { max, min, sin, cos, exp, hypot, sign, PI } = Math;
/** Pixels per metre of a painted face, kept to what one 2048 px sheet holds. */
const fine = (w, ppm = 560) => min(ppm, 2030 / w);
/** Letters are squeezed to this share of their natural width at most; beyond it the line gets lower. */
const SQUEEZE = 0.7;

/** Even coat with the faint marks of a wide brush drawn lengthways. */
function coat(s, colour, seed, amp = 5) { const c = rgb(colour); s.each((u, v) => { const n = (noise(u * 2.2, v * 85, seed) - 0.5) * amp + (fbm(u * 5, v * 6, seed + 2) - 0.5) * amp; return [c[0] + n, c[1] + n, c[2] + n]; }); }

/** Edge line, with corners cut in by quarter circles as on painted tin where `notch` is above 0. */
export function edgeLine(s, colour, { inset = 0.018, width = 0.008, notch = 0.03, keep = null } = {}) {
  const a = inset, b = s.w - inset, c = s.h - inset, corner = (cx, cy, from) => Array.from({ length: 7 }, (_, i) => { const t = from - (i / 6) * (PI / 2); return [cx + notch * cos(t), cy + notch * sin(t)]; });
  const p = notch ? [...corner(a, a, PI / 2), ...corner(b, a, PI), ...corner(b, c, -PI / 2), ...corner(a, c, 0)] : [[a, a], [b, a], [b, c], [a, c]];
  s.line([...p, p[0]], width, colour, { keep });
}

/** One line of the list above, set at capital height `cap` and ready to paint. */
function setLine(l, cap, width, seed) {
  if (l.face) {
    const t = fitText(l.face, l.text, width, { cap, limit: SQUEEZE, tracking: l.tracking ?? 0.04, slant: l.slant }), k = l.fill === false ? 1 : min(1.25, width / t.width), c = t.contours.map((q) => q.map(([x, y]) => [x * k, y]));
    const ys = c.flat().map((p) => p[1]), at = (u, v) => move(c, u, v);
    return { width: t.width * k, cap: t.cap, reach: [min(...ys), max(...ys)], paint: (s, u, v, ink) => { if (l.shade) s.fill(at(u + t.cap * (l.shadeBy?.[0] ?? -0.07), v + t.cap * (l.shadeBy?.[1] ?? 0.07)), l.shade); s.text(at(u, v), ink); } };
  }
  const { text, size, ink: _i, shade: tone, shadeBy = [-0.075, 0.075], shadeFrom = 0, edge, arch = 0, rise = 0, flat, align, face, fill = true, ...own } = l;
  const o = { hand: 'square', seed, ...own }, k = strokeLine(text, { ...o, cap }).width, low = cap * min(1, width / (SQUEEZE * k)), t = strokeLine(text, { ...o, cap: low, width, fill, arch: arch * low, rise: rise * low }), grow = edge ? low * 0.045 : 0;
  return {
    width: t.width, cap: low, reach: strokeReach(t, grow),
    paint(s, u, v, ink) {
      if (tone) sweepShade(s, t, u, v, tone, { dx: shadeBy[0] * low, dy: shadeBy[1] * low, from: shadeFrom, grow });
      if (edge) s.fill(strokeContours(t, u, v, grow), edge);
      brushStrokes(s, t, u, v, ink, { grain: flat ? 0 : 1, seed: seed + 3, lanes: low > 0.1 ? 6 : 3 });
    },
  };
}

/** Fills a field [u, v, w, h] of the sheet with lines, their whole ink inside it. */
export function paintLines(s, lines, [u, v, w, h], { ink = '#1F2F3A', gap = 0.12, align = 'middle', seed = 1 } = {}) {
  const weight = lines.map((l) => l.size ?? 1), one = lines.map((l, i) => { const q = setLine(l, 1, Infinity, seed + 7 * i); return q.reach[1] - q.reach[0]; });
  const room = h / (one.reduce((a, r, i) => a + r * weight[i], 0) + gap * weight.slice(1).reduce((a, q) => a + q, 0));
  const set = lines.map((l, i) => setLine(l, room * weight[i], w, seed + 7 * i)), used = set.reduce((a, t) => a + t.reach[1] - t.reach[0], 0), space = (h - used) / (lines.length + 1);
  let y = v;
  set.forEach((t, i) => {
    const a = lines[i].align ?? align;
    y += lines.length === 1 ? space : min(space * 1.6, (h - used) / max(1, lines.length - 1));
    if (i === 0 && lines.length > 1) y = v + max(0, (h - used - min(space * 1.6, (h - used) / (lines.length - 1)) * (lines.length - 1)) / 2);
    t.paint(s, a === 'left' ? u : u + (w - t.width) / 2, y - t.reach[0], lines[i].ink ?? ink);
    y += t.reach[1] - t.reach[0];
  });
  return set;
}

const wearOf = (o) => o.wear ?? { bleach: o.age ?? 0.4, flake: o.age ?? 0.4, dirt: o.age ?? 0.4, rust: o.age ?? 0.4 };
const nailsOf = (w, h, inset = 0.022, mids = 0) => { const p = [[inset, inset], [w - inset, inset], [inset, h - inset], [w - inset, h - inset]]; for (let i = 1; i <= mids; i++) p.push([(w * i) / (mids + 1), inset], [(w * i) / (mids + 1), h - inset]); return p; };
const toWall = (pts, w, h) => pts.map(([u, v]) => [u - w / 2, h / 2 - v]);

/** Sheet metal nailed on two laths. */
function tin(kit, g, w, h, face, { edge, nails, lath = '#6E5540', depth = 0.024, lost }) {
  for (const y of [-1, 1]) kit.box(g, lath, 0, y * (h / 2 - 0.026), (depth - 0.008) / 2, w - 0.012, 0.044, depth - 0.008);
  kit.box(g, edge, 0, 0, depth - 0.004, w, h, 0.008, { faces: { pz: face } });
  screws(kit, g, toWall(nails, w, h), depth, 0.0065, 'iron', lost);
}

/**
 * Tin painted on the spot with a flat brush: a picture, the name in `lines` and a second column in `side`, which
 * starts at `split`. `arrow`: the colour of a first field whose end points into the second.
 */
export function brushedTin(kit, parent, o) {
  const { w = 1.9, h = 0.38, ground = '#E3E6D3', accent = '#2F6E45', lines, side = null, split = side ? 0.7 : 1, picture = null, arrow = null, seed = 3 } = o, g = frame(kit, parent, 'brushedTin', o), nails = nailsOf(w, h, 0.02, w > 1.2 ? 2 : 0);
  const face = kit.face(w, h, (s) => {
    const m = h * 0.17, x = w * split, tip = h * 0.28;
    coat(s, ground, seed);
    if (arrow) { const f = (d) => [[[0, 0], [x + d, 0], [x + tip + d, h / 2], [x + d, h], [0, h]]]; s.fill(f(h * 0.085), accent); s.fill(f(0), arrow, { keep: (u, v) => 0.94 + 0.06 * noise(u * 3, v * 60, seed) }); }
    edgeLine(s, accent, arrow ? { inset: 0.005, width: 0.009, notch: 0 } : { inset: 0.02, width: 0.011, notch: min(0.034, h * 0.09) });
    const size = picture ? h * (o.pictureSize ?? 0.78) : 0, left = m * 0.9 + (size ? size + m * 0.4 : 0);
    if (picture) drawPicture(s, picture, m * 0.9 + size / 2, h * 0.5, size, o.pictureColours);
    paintLines(s, lines, [left, m, x - left - (side ? m * 0.45 : m * 1.1), h - 2 * m], { ink: o.ink ?? '#B32A20', seed });
    if (side) { const a = x + (arrow ? tip + h * 0.12 : m * 0.45); paintLines(s, side, [a, m, w - a - m * 0.75, h - 2 * m], { ink: accent, seed: seed + 40 }); }
    weatherSheet(s, weatherOf(wearOf(o)), { seed, nails, side: o.sunSide });
  }, { ppm: fine(w) });
  tin(kit, g, w, h, face, { edge: o.edge ?? shade(ground, -60), nails, depth: 0.028, lost: o.lostScrew });
  return g;
}

/** Domed enamel plate with a rolled rim: letters laid on with a stencil, a lighter line inside the rim, chips at the screws. */
export function domedEnamel(kit, parent, o) {
  const { w = 0.76, h = 0.33, rise = 0.012, ground = '#1B3C86', ink = '#F6F2E6', rim = ink, lines, seed = 5 } = o, g = frame(kit, parent, 'domedEnamel', o), nails = nailsOf(w, h, 0.02), z = 0.006, NX = 14, NY = 8;
  const face = kit.face(w, h, (s) => {
    const c = rgb(ground), e = wearOf(o), m = min(0.05, h * 0.16);
    s.each((u, v) => { const n = 3 * (fbm(u * 5, v * 5, seed) - 0.5) + 9 * exp(-(((v - h * 0.15 - 0.02 * u) / (h * 0.09)) ** 2)); return [c[0] + n, c[1] + n, c[2] + n]; });
    edgeLine(s, rim, { inset: 0, width: 0.016, notch: 0 }); edgeLine(s, rim, { inset: 0.0225, width: 0.0045, notch: 0.022 });
    paintLines(s, lines.map((l) => ({ flat: true, dance: 0, ...l })), [m * 1.2, m, w - 2.4 * m, h - 2 * m], { ink, seed });
    weatherSheet(s, [['runs', e.dirt * 0.6], ['chips', e.flake], ['breaks', e.flake * 0.8], ['threads', e.rust]], { seed, nails, metal: '#2B2A2E', rim: '#5E3B2C', primer: '#3A3B45', keepOff: [m, m, w - 2 * m, h - 2 * m] });
  }, { ppm: fine(w, 640) });
  const geo = new kit.T.BoxGeometry(w, h, 0.004, NX, NY, 1), p = geo.attributes.position, lift = (x, y) => rise * (1 - ((2 * x) / w) ** 6) * (1 - ((2 * y) / h) ** 6);
  for (let i = 0; i < p.count; i++) p.setZ(i, p.getZ(i) + lift(p.getX(i), p.getY(i)));
  geo.computeVertexNormals();
  let first = 0; const ranges = [];
  for (const [a, b, front] of [[1, NY], [1, NY], [NX, 1], [NX, 1], [NX, NY, true], [NX, NY]]) { const n = (a + 1) * (b + 1); ranges.push([first, n, front ? face : kit.swatch(rim), !front]); first += n; }
  kit.piece(g, geo, ranges, 'matte', 0, 0, z);
  kit.box(g, rim, 0, 0, z / 2, w * 0.94, h * 0.9, z);
  screws(kit, g, toWall(nails, w, h), z + 0.002 + lift(w / 2 - 0.02, h / 2 - 0.02), 0.0085, 'zinc', o.lostScrew);
  return g;
}

/** Glass painted from behind, with ridged gold letters over a coloured shade, in a narrow metal frame. */
export function ridgedGlass(kit, parent, o) {
  const { w = 1.24, h = 0.35, ground = '#11141A', gold = GOLD, shadeInk = '#7A2019', text, sub = null, seed = 5 } = o, g = frame(kit, parent, 'ridgedGlass', o), line = gold[1], frameTone = o.accent ?? '#8C6A34';
  const face = kit.face(w - 0.03, h - 0.03, (s) => {
    const c = rgb(ground), W = s.w, H = s.h;
    s.each((u, v) => { const n = 3 * (fbm(u * 3, v * 3, seed) - 0.5), k = 10 * exp(-(((u - 0.55 * v - W / 2) / 0.1) ** 2)); return [c[0] + n + k, c[1] + n + k, c[2] + n + k * 1.15]; });
    edgeLine(s, line, { inset: 0.02, width: 0.0055, notch: 0.026 }); edgeLine(s, line, { inset: 0.03, width: 0.002, notch: 0.026 });
    const most = W - 0.17, set = (cap) => fitText(o.face, text, most, { cap, tracking: o.tracking ?? 0.09, limit: SQUEEZE }), ink = (t) => { const y = t.contours.flat().map((p) => p[1]); return [min(...y), max(...y)]; };
    const top = 0.05, foot = sub ? H - 0.05 - h * 0.15 : H - 0.05;
    let t = set(o.cap ?? h * 0.55), r = ink(t);
    if (r[1] - r[0] > foot - top) { t = set((t.cap * (foot - top)) / (r[1] - r[0])); r = ink(t); }
    const u = (W - t.width) / 2, v = (top + foot - r[0] - r[1]) / 2, d = t.cap * 0.04;
    s.fill(move(t.contours, u + d, v + d), shadeInk);
    paintRidged(s, t, u, v, { tones: gold, keep: (a, b) => 0.93 + 0.07 * noise(a * 60, b * 60, seed) });
    if (sub) {
      const q = strokeLine(sub, { hand: 'wide', cap: h * 0.095, W: 0.6, s: 0.17, dance: 0, gap: 0.42, width: most * 0.8 }), x = (W - q.width) / 2, y = H - 0.047;
      brushStrokes(s, q, x, y, gold[3], { grain: 0 });
      for (const k of [-1, 1]) { const from = W / 2 + k * (q.width / 2 + 0.03), to = W / 2 + k * min(W / 2 - 0.07, q.width / 2 + 0.15); if ((to - from) * k > 0.02) s.line([[from, y - q.cap / 2], [to, y - q.cap / 2]], 0.003, line); }
    }
    const e = wearOf(o); weatherSheet(s, [['specks', e.flake], ['runs', e.dirt * 0.5]], { seed, under: shade(ground, 14) });
  }, { ppm: fine(w, 640) });
  kit.box(g, ground, 0, 0, 0.018, w - 0.03, h - 0.03, 0.02, { faces: { pz: face }, metal: true });
  for (const q of [-1, 1]) { kit.box(g, frameTone, 0, q * (h / 2 - 0.011), 0.018, w, 0.022, 0.036, { metal: true }); kit.box(g, frameTone, q * (w / 2 - 0.011), 0, 0.018, 0.022, h - 0.044, 0.036, { metal: true }); }
  screws(kit, g, toWall(nailsOf(w, h, 0.011, 1), w, h), 0.036, 0.006, 'brass', o.lostScrew);
  return g;
}

/** Aluminium panel with letters cut from film by machine, on two fields of film that meet at a slant. */
export function filmPanel(kit, parent, o) {
  const { w = 1.95, h = 0.24, ground = '#F0BE1E', second = '#C4241D', ink = '#1B1B1D', lines, side, split = 0.63, picture = null, seed = 51 } = o, g = frame(kit, parent, 'filmPanel', o), alu = '#B4B5B0';
  const face = kit.face(w, h, (s) => {
    const c = rgb(ground), x = side ? w * split : w, lean = h * 0.25, m = h * 0.2, size = picture ? h * 1.15 : 0, left = m * 0.8 + (size ? size + m * 0.6 : 0);
    s.each((u, v) => { const n = 4 * (fbm(u * 3, v * 5, seed) - 0.5); return [c[0] + n, c[1] + n, c[2] + n]; });
    if (side) for (const [a, b, tone] of [[0.02, 0.032, ink], [0.04, w, second]]) s.fill([[[x + a, 0], [min(w, x + b), 0], [min(w, x + b - (b < w ? lean : 0)), h], [x + a - lean, h]]], tone);
    if (picture) drawPicture(s, picture, m * 0.8 + size / 2, h / 2, size, o.pictureColours);
    const cut = (l, i) => (l.hand ? { flat: true, dance: 0, ...l } : { face: i ? 'grotesque' : 'italic', ...l });
    paintLines(s, lines.map(cut), [left, m, x - left - lean - 0.01, h - 2 * m], { ink, seed });
    if (side) paintLines(s, side.map((l) => cut(l, 1)), [x + 0.075, m, w - x - 0.075 - m * 0.8, h - 2 * m], { ink: '#F6F1E2', seed: seed + 9 });
    const e = wearOf(o); weatherSheet(s, [['lifting', e.flake], ['runs', e.dirt], ['sun', e.bleach]], { seed, under: '#CECCC4', side: o.sunSide });
  }, { ppm: fine(w) });
  kit.box(g, '#A7A8A3', 0, 0, 0.008, w, h, 0.012, { faces: { pz: face } });
  for (const q of [-1, 1]) kit.box(g, alu, 0, q * (h / 2 - 0.004), 0.013, w, 0.008, 0.022, { metal: true });
  screws(kit, g, toWall(nailsOf(w, h, 0.017, 1), w, h), 0.014, 0.0045, 'zinc', o.lostScrew);
  return g;
}

const arcOf = (cx, cy, rx, ry, from, to, n) => Array.from({ length: n + 1 }, (_, i) => { const t = from + ((to - from) * i) / n; return [cx + rx * cos(t), cy + ry * sin(t)]; });
/** Outlines of boards in a w x h box, v downwards; `field` is the part that takes lettering, `[u, v, w, h]` in shares. */
export const BOARD_SHAPES = Object.freeze({
  shield: { outline: (w, h) => [[0, 0], [w, 0], ...arcOf(w / 2, h * 0.68, w / 2, h * 0.32, 0, PI, 18), ], field: [0.1, 0.1, 0.8, 0.52], picture: [0.5, 0.79, 0.3] },
  disc: { outline: (w, h) => arcOf(w / 2, h / 2, w / 2, h / 2, 0, 2 * PI, 40).slice(0, -1), field: [0.17, 0.27, 0.66, 0.46], picture: [0.5, 0.5, 0.74] },
  arch: { outline: (w, h) => [[w, h], [0, h], ...arcOf(w / 2, h * 0.34, w / 2, h * 0.34, PI, 2 * PI, 18)], field: [0.1, 0.55, 0.8, 0.36], picture: [0.5, 0.33, 0.46] },
  tongue: { outline: (w, h) => [[0, 0], [w * 0.86, 0], [w, h / 2], [w * 0.86, h], [0, h]], field: [0.09, 0.15, 0.74, 0.7], picture: [0.5, 0.5, 0.6] },
});

/**
 * Board of any outline on an iron arm, painted on both sides and hung from two chains.
 * shape: a key of `BOARD_SHAPES` or `{ outline: (w, h) => [[u, v], ...], field, picture }`, convex or not.
 */
export function shapedBlade(kit, parent, o) {
  const { w = 0.7, h = 0.56, shape = 'shield', ground = '#F2EBD8', accent = '#1C3A5E', lines = [], picture = null, reach = 0.1, thick = 0.026, seed = 24 } = o, g = frame(kit, parent, 'shapedBlade', o), { T } = kit;
  const form = typeof shape === 'string' ? BOARD_SHAPES[shape] : shape;
  if (!form?.outline) throw new RangeError(`shapedBlade: unknown shape "${shape}" (expected ${Object.keys(BOARD_SHAPES).join(', ')} or { outline, field, picture })`);
  const ring = form.outline(w, h), edgeOf = area(ring) < 0 ? [...ring].reverse() : ring, out = reach + w / 2, top = h / 2 + 0.05;
  const topAt = (u) => { let v = Infinity; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [a, b] = ring[j], [c, d] = ring[i]; if (a <= u === c <= u) continue; v = min(v, b + ((d - b) * (u - a)) / (c - a)); } return v; };
  const even = ring.every(([u, v]) => ring.some(([x, y]) => hypot(w - u - x, v - y) < 1e-6 * w)); // the back of a board shows its outline mirrored
  const side = (turned) => kit.face(w, h, (s) => {
    const at = (u) => (turned ? w - u : u), inner = edgeOf.map(([q, v]) => [at(q), v]).map(([u, v]) => [w / 2 + (u - w / 2) * (1 - 0.05 / w), h / 2 + (v - h / 2) * (1 - 0.05 / h)]), [f, b, c, d] = form.field ?? [0.12, 0.12, 0.76, 0.76], a = turned ? 1 - f - c : f;
    coat(s, ground, seed); s.line([...inner, inner[0]], 0.011, accent);
    if (picture) { const [x, y, k] = lines.length ? form.picture ?? [0.5, 0.8, 0.28] : [0.5, 0.5, 0.74]; drawPicture(s, picture, at(w * x), h * y, min(w, h) * k, o.pictureColours); }
    if (lines.length) paintLines(s, lines, [a * w, b * h, c * w, d * h], { ink: o.ink ?? '#B32A20', seed });
    weatherSheet(s, weatherOf(wearOf(o)), { seed, nails: [0.25, 0.75].map((k) => [at(w * k), topAt(w * k) + 0.02]), side: o.sunSide });
  }, { ppm: fine(w) });
  const front = side(false), back = even ? front : side(true);
  const geo = new T.ExtrudeGeometry(new T.Shape(edgeOf.map(([u, v]) => new T.Vector2(w / 2 - u, h / 2 - v))), { depth: thick, bevelEnabled: false });
  geo.translate(0, 0, -thick / 2); geo.rotateY(PI / 2); // now seen along +X
  const p = geo.attributes.position, n = geo.attributes.normal, uv = geo.attributes.uv, [caps, sides] = geo.groups;
  for (let i = caps.start; i < caps.start + caps.count; i++) uv.setXY(i, 0.5 - (sign(n.getX(i)) * p.getZ(i)) / w, 0.5 + p.getY(i) / h);
  const half = caps.count / 2, first = n.getX(caps.start) < 0 ? [front, back] : [back, front]; // the two caps follow each other
  kit.piece(g, geo, [[caps.start, half, first[0], false], [caps.start + half, half, first[1], false], [sides.start, sides.count, kit.swatch(o.edge ?? shade(accent, 14)), true]], 'matte', 0, 0, out);
  const iron = '#2B2A28';
  kit.rod(g, iron, [0, top, 0], [0, top, out + w / 2 - 0.02], 0.011);
  kit.tube(g, iron, [[0, top - 0.24, 0.01], [0, top - 0.19, reach * 0.55], [0, top - 0.03, reach + 0.07]], 0.007);
  kit.box(g, iron, 0, top - 0.1, 0.006, 0.05, 0.34, 0.012, { metal: true }); screws(kit, g, [[0, top + 0.045], [0, top - 0.245]], 0.012, 0.01);
  for (const k of [-0.25, 0.25]) { // a clamp on the upper edge, a chain from the arm
    const z = k * w, y = h / 2 - topAt(w / 2 + z);
    kit.box(g, iron, 0, y + 0.004, out + z, thick + 0.012, 0.03, 0.022, { metal: true }); chain(kit, g, { from: [0, top - 0.008, out + z], to: [0, y + 0.016, out + z], r: 0.0032, link: 0.026, tone: 'iron' });
  }
  return g;
}

/**
 * Street plate of a city standard: name, kind of street and house numbers with an arrow, over a white line and a
 * band in the colour of the district. numbers: [from, to] or null; arrow: 'left' | 'right'; foot: { text, over, ground }.
 */
export function districtPlate(kit, parent, o) {
  const { w = 0.5, h = 0.22, text, sub = null, numbers = null, arrow = 'right', foot = null, ground = '#A21E36', ink = '#F5F1E8', seed = 1 } = o, g = frame(kit, parent, 'districtPlate', o), nails = nailsOf(w, h, 0.013);
  const face = kit.face(w, h, (s) => {
    const m = 0.029, set = (t, cap, tracking, room = w - 2 * m) => fitText('plate', t, room, { cap, tracking, limit: SQUEEZE }), base = foot ? h * 0.735 : h, low = base - h * 0.1, e = wearOf(o);
    coat(s, ground, seed, 4);
    if (foot) {
      s.fill(rectPath(0, base, w, h - base), ink); s.fill(rectPath(0, h * 0.825, w, h * 0.175), foot.ground ?? '#4FB0AE');
      if (foot.over) s.fill(move(set(foot.over, h * 0.05, 0.12).contours, m, h * 0.802), ground);
      if (foot.text) s.text(move(set(foot.text, h * 0.09, 0.1).contours, m, h * 0.957), foot.ink ?? ink);
    }
    let right = w - m;
    if (numbers) {
      const cap = h * 0.145, b = set(numbers[1], cap, 0), a = set(numbers[0], cap, 0), ub = right - b.width, ua = ub - 0.062 - a.width, x0 = ua + a.width + 0.007, x1 = ub - 0.007, y = low - cap / 2, d = arrow === 'right' ? 1 : -1, tip = d > 0 ? x1 : x0;
      s.text(move(b.contours, ub, low), ink); s.text(move(a.contours, ua, low), ink);
      s.fill([...strokePath([[x0, y], [x1, y]], 0.004), ...strokePath([[tip - d * 0.013, y - 0.01], [tip, y], [tip - d * 0.013, y + 0.01]], 0.004)], ink);
      right = ua - 0.02;
    }
    const k = sub ? set(sub, h * 0.145, 0.05, right - m) : null, t = set(text, h * 0.315, 0.02), ys = t.contours.flat().map((p) => p[1]), above = 0.024, under = (k ? low + min(...k.contours.flat().map((p) => p[1])) : numbers ? low - h * 0.145 : base) - 0.009;
    const q = min(1, (under - above) / (max(...ys) - min(...ys))), v = under - max(...ys) * q;
    s.text(t.contours.map((c) => c.map(([x, y]) => [m + x * q, v + y * q])), ink);
    if (k) s.text(move(k.contours, m, low), ink);
    weatherSheet(s, [['sun', e.bleach], ['runs', e.dirt * 0.7], ['chips', e.flake * 0.7]], { seed, nails, metal: '#8E8C86', rim: '#B9B5AA' });
  }, { ppm: 760 });
  kit.box(g, shade(ground, -44), 0, 0, 0.005, w, h, 0.008, { faces: { pz: face } });
  screws(kit, g, toWall(nails, w, h), 0.009, 0.0055, 'zinc', o.lostScrew);
  return g;
}

/** Pressed house number: a line inside the rim. */
export function houseNumber(kit, parent, o) {
  const { w = 0.19, h = 0.14, text, ground = '#A21E36', ink = '#F5F1E8', seed = 2 } = o, g = frame(kit, parent, 'houseNumber', o), nails = nailsOf(w, h, 0.011);
  const face = kit.face(w, h, (s) => {
    const p = roundRect(0.021, 0.021, w - 0.042, h - 0.042, 0.018)[0], t = fitText(o.face, text, w - 0.075, { cap: h * 0.46, limit: SQUEEZE }), e = wearOf(o);
    coat(s, ground, seed, 4); s.line([...p, p[0]], 0.0042, ink); s.text(move(t.contours, (w - t.width) / 2, h / 2 + t.cap / 2), ink);
    weatherSheet(s, [['sun', e.bleach], ['runs', e.dirt * 0.7], ['chips', e.flake * 0.7]], { seed, nails, metal: '#8E8C86', rim: '#B9B5AA' });
  }, { ppm: 760 });
  kit.box(g, shade(ground, -44), 0, 0, 0.004, w, h, 0.007, { faces: { pz: face } });
  screws(kit, g, toWall(nails, w, h), 0.0075, 0.005, 'zinc', o.lostScrew);
  return g;
}

/** Prices in the owner's own hand on a painted board in a wooden frame, dots between word and price. rows: [[word, price], ...] */
export function handPrices(kit, parent, o) {
  const { w = 0.54, h = 0.46, rows, rowHand = 'homemade', ground = '#24473A', ink = '#F1E8CF', accent = '#E7B648', seed = 31 } = o, g = frame(kit, parent, 'handPrices', o), fw = w - 0.05, fh = h - 0.05, m = 0.03;
  const face = kit.face(fw, fh, (s) => {
    const pitch = (fh - 2 * m) / rows.length, e = wearOf(o);
    coat(s, ground, seed, 8);
    rows.forEach(([a, b], i) => {
      const cap = min(pitch * 0.58, 0.075), p = strokeLine(b, { hand: rowHand, cap: cap * 1.05, s: 0.17, seed: seed + i }), t = strokeLine(a, { hand: rowHand, cap, s: 0.15, width: fw - p.width - 0.1, seed: seed + 7 * i, rise: 0.004 }), r = strokeReach(t), v = m + pitch * (i + 0.5) - (r[0] + r[1]) / 2;
      brushStrokes(s, t, m, v, ink, { seed: i, lanes: 3 }); brushStrokes(s, p, fw - m - p.width, v, accent, { seed: i + 5, lanes: 3 });
      const from = m + t.width + 0.016, to = fw - p.width - m - 0.014;
      if (to - from > 0.04) for (let u = from; u < to; u += 0.016) s.fill(ellipse(u, v - 0.004, 0.0028), ink, { alpha: 0.7 });
    });
    weatherSheet(s, [['runs', e.dirt], ['specks', e.flake * 0.4]], { seed, under: shade(ground, 26) });
    s.adjust((u, v, c) => { const a = 0.2 * step(0.55, 0.8, fbm(u * 7, v * 12, seed + 3)); return [mix(c[0], 200, a), mix(c[1], 200, a), mix(c[2], 186, a)]; }); // wiped with a cloth
  }, { ppm: fine(w, 640) });
  kit.box(g, ground, 0, 0, 0.011, fw, fh, 0.016, { faces: { pz: face } });
  for (const q of [-1, 1]) { kit.box(g, '#6A4A30', 0, q * (h / 2 - 0.0125), 0.014, w, 0.025, 0.028); kit.box(g, '#624329', q * (w / 2 - 0.0125), 0, 0.014, 0.025, h - 0.05, 0.028); }
  screws(kit, g, [[-w / 2 + 0.0125, 0], [w / 2 - 0.0125, 0]], 0.028, 0.006, 'iron', o.lostScrew);
  return g;
}

/** Lettering brushed on a window; origin on the glass. An `edge` helps where the room behind is restless. behind: what is seen through the pane, for the contrast. */
export function windowBrush(kit, parent, o) {
  const { w = 0.8, h = 0.34, lines, ink = '#F2EBD8', behind = '#2A2F31', seed = 27 } = o, g = frame(kit, parent, 'windowBrush', o);
  for (const l of lines) kit.owner?.note(contrastRatio(l.ink ?? ink, l.edge ?? behind));
  kit.decal(g, w, h, (s) => {
    paintLines(s, lines.map((l) => ({ flat: true, ...l })), [0.02, 0.02, w - 0.04, h - 0.04], { ink, seed });
    const a = 0.8 * wearOf(o).flake; // rubbed away by years of cleaning
    s.adjust((u, v, c) => [c[0], c[1], c[2], c[3] * (1 - a * step(0.52, 0.66, fbm(u * 24, v * 24, seed)))]);
  }, { ppm: 640, lift: 0.0005 });
  return g;
}

/** Card written with a felt pen and held by two strips of tape. */
export function feltCard(kit, parent, o) {
  const { w = 0.24, h = 0.17, lines, ground = '#EFE6CF', ink = '#1F3F86', tape = '#D8CBA2', seed = 6 } = o, g = frame(kit, parent, 'feltCard', o), t = 0.0024;
  const face = kit.face(w, h, (s) => {
    const e = wearOf(o);
    coat(s, ground, seed, 4); paintLines(s, lines.map((l) => ({ hand: 'homemade', s: 0.13, flat: true, fill: false, ...l })), [0.02, 0.024, w - 0.04, h - 0.044], { ink, seed });
    weatherSheet(s, [['sun', e.bleach * 0.6], ['runs', e.dirt * 0.4]], { seed });
  }, { ppm: 900 });
  kit.box(g, shade(ground, -26), 0, 0, t / 2, w, h, t, { faces: { pz: face } });
  for (const q of [-1, 1]) kit.box(g, tape, q * (w / 2 - 0.012), h / 2 - 0.004, t + 0.0004, 0.05, 0.018, 0.0012).rotation.z = q * 0.6;
  return g;
}

/** Old metal tray used as a sign, hung by a wire from a nail. */
export function traySign(kit, parent, o) {
  const { w = 0.46, lines, ground = '#8F5430', ink = '#F6ECD2', seed = 33 } = o, r = w / 2, g = frame(kit, parent, 'traySign', o), { T } = kit;
  const face = kit.face(w, w, (s) => {
    const c = rgb(ground);
    s.each((u, v) => { const q = hypot(u - r, v - r), turned = 7 * sin(q * 190) * step(0.55, 0.7, q / r) + 12 * (noise(u * 60, v * 60, seed) - 0.5), light = 26 * exp(-(((u + v - w * 0.7) / 0.12) ** 2)), dull = 30 * step(0.45, 0.7, fbm(u * 6, v * 6, seed)); return [c[0] + turned + light - dull, c[1] + turned + light * 0.8 - dull * 0.6, c[2] + turned + light * 0.5 - dull * 0.3]; });
    for (let i = 0; i < 28; i++) { const a = (i / 28) * 2 * PI; s.fill(move([[[0, -0.012], [0.007, 0], [0, 0.012], [-0.007, 0]]], r + cos(a) * r * 0.86, r + sin(a) * r * 0.86, 1, a + PI / 2), shade(ground, -50), { alpha: 0.7 }); }
    paintLines(s, lines.map((l) => ({ hand: 'homemade', s: 0.17, ...l })), [w * 0.2, w * 0.27, w * 0.6, w * 0.46], { ink, seed });
  }, { ppm: fine(w, 640) });
  const disc = new T.CylinderGeometry(r - 0.012, r - 0.03, 0.012, 40); disc.rotateX(PI / 2);
  const p = disc.attributes.position, uv = disc.attributes.uv, side = 41 * 2, cap = 40 * 2 + 1;
  for (let i = side; i < p.count; i++) uv.setXY(i, 0.5 + p.getX(i) / w, 0.5 + p.getY(i) / w);
  kit.piece(g, disc, [[0, side, kit.swatch(shade(ground, -58)), true], [side, 2 * cap, face, false]], 'metal', 0, 0, 0.014);
  kit.flat(g, new T.TorusGeometry(r - 0.008, 0.008, 8, 44), shade(ground, -30), { metal: true, z: 0.02 }).name = 'tray.rim';
  const nail = wireNail(kit, g, { at: [0, r + 0.05, 0], normal: [0, 0, 1], pull: [0, -1, 0.2] }), eye = screwEye(kit, g, { at: [0, r - 0.002, 0.02], normal: [0, 1, 0], pull: [0, 1, -0.2], tone: 'brass' });
  kit.tube(g, '#8C8C88', [nail.attach, eye.attach], 0.0018, { segs: 6, steps: 6 });
  return g;
}

export const CRAFT_BODIES = Object.freeze({ brushedTin, domedEnamel, ridgedGlass, filmPanel, shapedBlade, districtPlate, houseNumber, handPrices, windowBrush, feltCard, traySign });
