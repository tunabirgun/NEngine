/**
 * NEngine Sign Bodies
 *
 * One builder per way of making a sign. Each takes `(atlas, parent, options)` and returns a group whose
 * origin is the centre of the sign on the wall plane, facing local +Z (standing things have their
 * origin on the ground). `createSign` in `signs.js` is the public entry; it adds period, culture,
 * ageing and audits.
 *
 * Options: x, y, z, yaw, w, h, text, sub, face, subFace, mark, ink, ground, accent, cap, weight, tilt,
 * seed, and single histories (fade, rain, dents, lostScrew, paintedOut, shadowOf, touchUps, glue, moss,
 * missing, slipped).
 */

import { rgb, mix, blend, shade, step, noise, fbm, clamp01, rectPath, roundRect, ellipse, move, stream, contrastRatio } from './raster.js';
import { setText, fitText } from './lettering.js';
import { drawEmblem } from './emblems.js';
import { screw, screwEye, gland, cableClip, line, chain, wireNail } from './fixings.js';
import { surfaceMaterial as material } from './surfaces.js';
import { hash2 } from '../../core/math.js';

const OUT = [0, 0, 1];
/** Screws through the face at the given points; a board thicker than its plug still reaches the wall. */
export const screws = (kit, g, points, z, r = 0.009, tone = 'zinc', lost = -1) => points.forEach(([x, y], i) => i !== lost && screw(kit, g, { at: [x, y, z], normal: OUT, r, tone, depth: z + 0.028 }));
/** Individual histories, so that no two signs age the same way. fade: { side: 'left'|'right', amount }; dents: [[u, v, r]]; rain: strength of runs from the top edge; paintedOut: { u, v, w, h, text, tone } an old line covered with a near-match. */
function history(s, o) {
  const k = (o.seed ?? 1) + 71;
  if (o.paintedOut) { const p = o.paintedOut, t = fitText('grotesque', p.text, p.w * 0.94, { cap: p.h * 0.62 }); s.fill(rectPath(p.u, p.v, p.w, p.h), p.tone, { keep: (u, v) => 0.9 + 0.1 * noise(u * 5, v * 60, k) }); s.fill(move(t.contours, p.u + p.w * 0.03, p.v + p.h * 0.81), o.ink ?? '#2A2A2A', { alpha: 0.2 }); }
  if (o.fade) s.adjust((u, v, c) => { const q = o.fade.side === 'left' ? 1 - u / s.w : u / s.w, a = o.fade.amount * step(0.25, 0.95, q + 0.12 * (noise(u * 2, v * 3, k) - 0.5)); return [mix(c[0], 214, a), mix(c[1], 204, a), mix(c[2], 184, a)]; });
  if (o.rain) s.adjust((u, v, c) => { const a = o.rain * step(0.6, 0.86, noise(u * 17, v * 0.5, k + 2)) * Math.exp(-v / (s.h * 0.75)); return a > 0.01 ? [mix(c[0], 62, a), mix(c[1], 54, a), mix(c[2], 45, a)] : null; });
  if (o.shadowOf) { const [u0, v0, w0, h0] = o.shadowOf; s.adjust((u, v, c) => { const e = Math.min(u - u0, u0 + w0 - u, v - v0, v0 + h0 - v); if (e < -0.012) return null; const a = 0.3 * step(-0.004, 0.004, e), d = 0.35 * Math.exp(-((e / 0.006) ** 2)); return [mix(c[0] * (1 - d), Math.min(255, c[0] * 1.35 + 14), a), mix(c[1] * (1 - d), Math.min(255, c[1] * 1.35 + 12), a), mix(c[2] * (1 - d), Math.min(255, c[2] * 1.3 + 8), a)]; }); } // where something hung for years the colour stayed fresh
  for (const [u0, v0, w0, h0, tone] of o.touchUps ?? []) { const t = rgb(tone); s.adjust((u, v, c) => { const e = Math.min(u - u0, u0 + w0 - u, v - v0, v0 + h0 - v) + 0.012 * (noise(u * 26, v * 60, k + 5) - 0.5), a = step(-0.002, 0.004, e) * (0.86 + 0.14 * noise(u * 9, v * 70, k + 6)); return a > 0.01 ? [mix(c[0], t[0], a), mix(c[1], t[1], a), mix(c[2], t[2], a)] : null; }); } // brushed over in a near match
  if (o.moss) s.adjust((u, v, c) => { const a = o.moss * step(0.5, 0.78, fbm(u * 9, v * 9, k + 8) + 0.5 * (v / s.h) - 0.18); return a > 0.01 ? [mix(c[0], 84, a), mix(c[1], 96, a), mix(c[2], 58, a)] : null; });
  if (o.glue) for (const [u0, v0, w0, h0] of o.glue) s.adjust((u, v, c) => { const e = Math.min(u - u0, u0 + w0 - u, v - v0, v0 + h0 - v); if (e < 0) return null; const a = 0.75 * step(0.44, 0.56, 0.7 * noise(u * 40, v * 40, k + 9) + 0.5 * Math.exp(-e / 0.01)); return [mix(c[0], 205, a), mix(c[1], 196, a), mix(c[2], 176, a)]; }); // torn sticker backs
  for (const [u0, v0, r] of o.dents ?? []) s.adjust((u, v, c) => { const p = (u - u0) / r, q = (v - v0) / (r * 0.7), d = Math.hypot(p, q); if (d > 1.15) return null; const e = Math.exp(-(((d - 0.82) / 0.2) ** 2)) * (q > 0 ? 34 : -46) + 10 * (d < 0.6 ? -q : 0); return [c[0] + e, c[1] + e, c[2] + e]; });
}
/** Supply cable: out of a gland in the sign, along the wall under two saddles, into the wall through a second gland. */
function supply(kit, g, from, down = 0.5, side = 0.06) {
  const a = gland(kit, g, { at: from, normal: [0, 1, 0], r: 0.006 }).attach, x = from[0] + side, y = from[1];
  kit.tube(kit.anchor(g, 'fixing.cable', 0, 0, 0), '#1E1D1C', [a, [a[0] + side * 0.3, a[1] + 0.05, a[2] * 0.8], [x, a[1] + 0.05, 0.02], [x, y + 0.1 + down * 0.4, 0.007], [x, y + 0.12 + down, 0.007], [x, y + 0.14 + down, -0.02]], 0.006, { segs: 6, steps: 26 });
  for (const k of [0.35, 0.85]) cableClip(kit, g, { at: [x, y + 0.12 + down * k, 0], normal: OUT, along: [0, 1, 0], r: 0.006 });
}

const place = (contours, u, v) => move(contours, u, v);
export const frame = (kit, parent, type, o) => {
  const g = kit.anchor(parent, o.name ?? `sign.${type}`, o.x ?? 0, o.y ?? 0, o.z ?? 0, o.yaw ?? 0);
  if (o.tilt) g.rotateZ(o.tilt);
  g.userData.sign = { type, face: o.face, text: o.text };
  return g;
};
const paintGround = (s, colour, seed, amp = 9) => { const c = rgb(colour); s.each((u, v) => { const n = (fbm(u * 5, v * 9, seed) - 0.5) * amp; return [c[0] + n, c[1] + n, c[2] + n]; }); };

/** Ink of a set line above and below its baseline, accents and cedillas included. */
const reach = (t, extra = 0) => { let lo = 0, hi = 0; for (const c of t.contours) for (const p of c) { lo = Math.min(lo, p[1]); hi = Math.max(hi, p[1]); } return [lo - extra, hi + extra]; };

/** Title, optional second line and mark, centred in a box of the sheet. Returns the title's metrics. */
function compose(s, o, { x = 0, y = 0, w = s.w, h = s.h, pad = 0.06, keep = null, clear = Math.min(0.03, h * 0.09) } = {}) {
  const ink = o.ink, second = o.accent ?? ink, sub = o.sub;
  const m = o.mark ? h * (o.markSize ?? 0.74) : 0, room = w - 2 * pad - (m ? m + pad * 0.7 : 0);
  const cap0 = o.cap ?? h * (sub ? 0.4 : 0.52);
  const set = (cap) => fitText(o.face, o.text, room, { cap, tracking: o.tracking ?? 0.02, slant: o.slant, wobble: o.wobble ?? 0, arch: o.arch, skip: o.skip, seed: o.seed });
  const q = sub ? fitText(o.subFace ?? 'geometric', sub, room * 0.96, { cap: o.subCap ?? h * 0.15, tracking: 0.07, seed: o.seed }) : null, subBase = y + h * (o.subBaseline ?? 0.85);
  // Dots, accents and cedillas need room too: the whole ink stays between the lines of the board.
  const over = y + clear, under = q && subBase > y + h * 0.6 ? subBase + reach(q)[0] - h * 0.03 : y + h - clear, brush = (k) => reach(k, k.cap * (o.weight ?? 0) * 0.5);
  let t = set(cap0), ink01 = brush(t);
  if (ink01[1] - ink01[0] > under - over) { t = set((t.cap * (under - over)) / (ink01[1] - ink01[0])); ink01 = brush(t); }
  const used = t.width + (m ? m + pad * 0.7 : 0), left = o.align === 'left' ? x + pad : x + (w - used) / 2;
  const tx = left + (m && o.markSide !== 'right' ? m + pad * 0.7 : 0);
  const base = Math.max(over - ink01[0], Math.min(under - ink01[1], y + (sub ? h * (o.baseline ?? 0.565) : h / 2 + t.cap / 2)));
  if (o.shadowInk) s.fill(place(t.contours, tx + t.cap * 0.055, base + t.cap * 0.055), o.shadowInk, { keep });
  if (o.outlineInk) for (const g of t.glyphs) for (const c of g.contours) s.line(place([[...c, c[0]]], tx, base)[0], t.cap * 0.09, o.outlineInk, { keep });
  if (o.weight) for (const c of t.contours) s.line(place([[...c, c[0]]], tx, base)[0], t.cap * o.weight, ink, { keep }); // a loaded brush
  s.text(place(t.contours, tx, base), ink, { keep });
  if (m) drawEmblem(s, o.mark, o.markSide === 'right' ? left + t.width + pad * 0.7 + m / 2 : left + m / 2, y + h * (o.markAt ?? 0.5), m, { a: o.markInk ?? second, b: o.markSecond ?? ink, c: o.markGround ?? o.ground }, { keep });
  if (sub) {
    s.text(place(q.contours, tx + (o.align === 'left' ? 0 : (t.width - q.width) / 2), subBase), o.subInk ?? second, { keep });
  }
  return { left: tx, base, ...t };
}

const age = (s, o, { under = '#8C8577', flake = 0.5, bleach = 0.5, dirt = 0.5 } = {}) => {
  const a = o.age ?? 0.4, k = o.seed ?? 1, e = o.wear ?? { bleach: a, flake: a, dirt: a };
  if (bleach) s.bleach(e.bleach * bleach * 0.62, k + 11);
  if (flake && e.flake > 0.08) s.flake(clamp01(e.flake * flake * 0.72), under, k + 23);
  if (dirt) s.dirt(e.dirt * dirt, k + 31);
  history(s, o);
};

/** Tin sheet painted by hand: uneven capitals, folded edge, rust under the nails. */
export function tinSign(kit, parent, o) {
  const { w = 1.6, h = 0.42, ground = '#2F6B62' } = o, g = frame(kit, parent, 'tin', o), seed = o.seed ?? 1;
  const nails = [[0.05, 0.05], [w - 0.05, 0.05], [0.05, h - 0.05], [w - 0.05, h - 0.05], [w / 2, 0.04]];
  const face = kit.face(w, h, (s) => {
    paintGround(s, ground, seed, 12);
    s.line([[0.035, 0.035], [w - 0.035, 0.035], [w - 0.035, h - 0.035], [0.035, h - 0.035], [0.035, 0.035]], 0.012, o.accent ?? '#E0B75A', { keep: (u, v) => 0.6 + 0.4 * noise(u * 14, v * 14, seed) });
    compose(s, { face: 'hand', wobble: 0.8, ink: '#F0E6CF', accent: '#E0B75A', ...o, ground }, { pad: 0.1, clear: 0.05 });
    age(s, o, { under: '#7B5138', flake: 0.75 });
    s.rust(nails, 0.16, seed + 3, o.wear ? Math.min(0.95, 2 * o.wear.rust) : 0.95);
    for (const [u, v] of nails) s.fill(ellipse(u, v, 0.009), '#3B2A20');
  });
  kit.box(g, shade(ground, -30), 0, 0, 0.018, w, h, 0.02, { faces: { pz: face } });
  for (const sx of [-1, 1]) kit.box(g, '#5A4636', sx * w * 0.36, 0, 0.004, 0.04, h * 0.86, 0.012);
  screws(kit, g, nails.map(([u, v]) => [u - w / 2, h / 2 - v]), 0.028, 0.008, 'iron', o.lostScrew);
  return g;
}

/** Painted timber fascia with slab capitals between two gold lines . */
export function timberFascia(kit, parent, o) {
  const { w = 2, h = 0.42, ground = '#1D2428' } = o, g = frame(kit, parent, 'timberFascia', o), seed = o.seed ?? 1;
  const face = kit.face(w, h, (s) => {
    const c = rgb(ground);
    s.each((u, v) => { const n = (noise(u * 3, v * 70, seed) - 0.5) * 11; const j = Math.abs(v - h * 0.5) < 0.003 ? -10 : 0; return [c[0] + n + j, c[1] + n + j, c[2] + n + j]; });
    const line = o.accent ?? '#C79B4B';
    for (const v of [0.045, h - 0.045]) s.line([[0.06, v], [w - 0.06, v]], 0.009, line);
    for (const u of [0.05, w - 0.05]) s.line(ellipse(u, h / 2, 0.022, h / 2 - 0.05, 14, u < 1 ? Math.PI / 2 : -Math.PI / 2, u < 1 ? Math.PI * 1.5 : Math.PI / 2)[0], 0.009, line);
    compose(s, { face: 'slabnarrow', ink: '#D9B36A', shadowInk: shade(ground, -18), ...o, ground }, { pad: 0.12, clear: 0.062 });
    age(s, o, { under: '#6E5B48', flake: 0.5, bleach: 0.3 });
  });
  kit.box(g, ground, 0, 0, 0.03, w, h, 0.05, { faces: { pz: face } });
  kit.box(g, shade(ground, 16), 0, h / 2 + 0.022, 0.058, w + 0.07, 0.045, 0.11);
  kit.box(g, shade(ground, 9), 0, -h / 2 - 0.012, 0.04, w + 0.03, 0.026, 0.075);
  if (o.angles === false) screws(kit, g, [[-w * 0.42, 0], [w * 0.42, 0]], 0.055, 0.009, 'iron', o.lostScrew); // no room below: bolted through the face
  else for (const s of [-1, 1]) { const x = s * w * 0.34, y = -h / 2 - 0.028; kit.box(g, '#2B2A28', x, y, 0.035, 0.035, 0.007, 0.07, { metal: true }); kit.box(g, '#2B2A28', x, y - 0.045, 0.004, 0.035, 0.09, 0.008, { metal: true }); screws(kit, g, [[x, y - 0.06]], 0.008, 0.007); } // iron angles under the board
  return g;
}

/** Letters sawn from wood on a board. A lost letter leaves its unfaded print and nail holes. */
export function woodLetters(kit, parent, o) {
  const { w = 2, h = 0.42, ground = '#6A4A33', ink = '#D8B678', missing = [], replaced = null } = o;
  const g = frame(kit, parent, 'woodLetters', o), seed = o.seed ?? 1;
  const t = fitText(o.face ?? 'geometric', o.text, w - 0.2, { cap: o.cap ?? h * 0.56, tracking: 0.08, seed }), x0 = -t.width / 2, y0 = -t.cap / 2;
  const face = kit.face(w, h, (s) => {
    const c = rgb(ground);
    s.each((u, v) => { const n = (noise(u * 2.2, v * 60, seed) - 0.5) * 26 + (noise(u * 1.3, v * 9, seed + 2) - 0.5) * 12, j = v % 0.14 < 0.005 ? -26 : 0; return [c[0] + n + j, c[1] + n * 0.85 + j, c[2] + n * 0.7 + j]; });
    age(s, o, { flake: 0, bleach: 0.6, dirt: 0.7 });
    s.stands(place(t.contours, w / 2 + x0, h / 2 - y0));
    for (const q of t.glyphs) if (missing.includes(q.index)) {
      s.fill(place(q.contours, w / 2 + x0, h / 2 - y0), shade(ground, -22), { alpha: 0.85 });
      const u = w / 2 + x0 + q.x + t.cap * 0.3; for (const v of [0.4, 0.6]) s.fill(ellipse(u, h * v, 0.008), '#1C1410');
    }
  });
  kit.owner?.note(contrastRatio(ink, ground));
  kit.box(g, shade(ground, -14), 0, 0, 0.02, w, h, 0.035, { faces: { pz: face } });
  screws(kit, g, [-1, 1].flatMap((a) => [-1, 1].map((b) => [a * (w / 2 - 0.05), b * (h / 2 - 0.05)])), 0.0375, 0.01, 'iron', o.lostScrew);
  for (const q of t.glyphs) {
    if (missing.includes(q.index)) continue;
    const odd = replaced?.index === q.index, tone = blend(ink, '#8E7A5E', (o.age ?? 0.4) * 0.5 * noise(q.index, 3, seed) + 0.05);
    const m = kit.cutOut(g, odd ? replaced.ink : tone, q.contours, 0.022, { x: x0, y: y0, z: 0.0385 });
    if (o.slipped === q.index) { const a = -0.11, px = x0 + q.x + t.cap * 0.3, py = -y0; m.rotation.z = a; m.position.x = px - (px - x0) * Math.cos(a) + (py - y0) * Math.sin(a); m.position.y = py - (px - x0) * Math.sin(a) - (py - y0) * Math.cos(a) - 0.012; } // hangs from its upper nail
  }
  return g;
}

/** Cast or cut metal letters standing off a strip. */
export function metalLetters(kit, parent, o) {
  const { w = 2, h = 0.36, ground = '#33383A', ink = '#B9BAB4', missing = [] } = o;
  const g = frame(kit, parent, 'metalLetters', o), seed = o.seed ?? 1;
  const t = fitText(o.face ?? 'geometric', o.text, w - 0.16, { cap: o.cap ?? h * 0.56, tracking: 0.12, seed }), x0 = -t.width / 2, y0 = -t.cap / 2;
  const face = kit.face(w, h, (s) => {
    paintGround(s, ground, seed, 7);
    for (const u of [w / 3, (2 * w) / 3]) s.line([[u, 0], [u, h]], 0.004, shade(ground, -26));
    age(s, o, { flake: 0, bleach: 0.5, dirt: 0.8 });
    s.stands(place(t.contours, w / 2 + x0, h / 2 - y0));
    for (const q of t.glyphs) {
      const U = w / 2 + x0 + q.x, base = h / 2 - y0;
      if (missing.includes(q.index)) { s.fill(place(q.contours, w / 2 + x0, base), shade(ground, -20), { alpha: 0.75 }); for (const v of [0.25, 0.75]) s.fill(ellipse(U + t.cap * 0.32, base - t.cap * v, 0.009), '#17120F'); }
      s.rust([[U + t.cap * 0.18, base], [U + t.cap * 0.5, base]], 0.09, seed + q.index, Math.min(1, 1.2 * (o.age ?? 0.4)) * 0.6);
    }
  });
  kit.owner?.note(contrastRatio(ink, ground));
  kit.box(g, ground, 0, 0, 0.02, w, h, 0.034, { faces: { pz: face } });
  screws(kit, g, [-1, 1].flatMap((a) => [-1, 1].map((b) => [a * (w / 2 - 0.035), b * (h / 2 - 0.035)])), 0.037, 0.008, 'zinc', o.lostScrew);
  for (const q of t.glyphs) if (!missing.includes(q.index)) {
    for (const v of [0.12, 0.88]) kit.rod(g, '#6E6F6C', [x0 + q.x + t.cap * 0.16, y0 + t.cap * v, 0.03], [x0 + q.x + t.cap * 0.16, y0 + t.cap * v, 0.054], 0.006, { segs: 6 }); // studs carry the letter
    const m = kit.cutOut(g, ink, q.contours, 0.03, { metal: true, x: x0, y: y0, z: 0.05 });
    if (o.slipped === q.index) { const a = 0.1, px = x0 + q.x + t.cap * 0.16, py = y0 + t.cap * 0.88; m.rotation.z = a; m.position.x = px - (px - x0) * Math.cos(a) + (py - y0) * Math.sin(a); m.position.y = py - (px - x0) * Math.sin(a) - (py - y0) * Math.cos(a); } // turned about the stud that still holds
  }
  return g;
}

/** Aluminium light box with a faded acrylic panel, tube shadows and a crack; one end may be a later, whiter panel. */
export function lightBox(kit, parent, o) {
  const { w = 2, h = 0.5, d = 0.16, ground = '#E9DDB8' } = o, g = frame(kit, parent, 'lightBox', o), seed = o.seed ?? 1;
  const face = kit.face(w, h, (s) => {
    const c = rgb(ground), fresh = o.newPanel ? w * o.newPanel : Infinity;
    s.each((u, v) => {
      const tube = 7 * Math.cos(((v / h) * 2 - 0.5) * Math.PI * 2), soft = (fbm(u * 2, v * 3, seed) - 0.5) * 10, k = u > fresh ? [240, 236, 224] : c;
      return [k[0] + tube * 0.6 + soft, k[1] + tube * 0.5 + soft, k[2] + tube * 0.2 + soft];
    });
    if (o.band) s.fill(rectPath(0, h * 0.68, w, h * 0.32), o.band);
    compose(s, { face: 'geometric', ink: '#B5382B', accent: '#2C5A86', subInk: o.band ? '#F3ECDA' : undefined, baseline: 0.54, subBaseline: 0.895, ...o, ground });
    s.bleach((o.age ?? 0.6) * 0.62, seed + 1, '#E6D9BC');
    for (let k = 1; k < 3; k++) s.line([[(w * k) / 3, 0], [(w * k) / 3, h]], 0.005, '#8F8468', { alpha: 0.8 });
    if (o.cracked) { s.crack([[w * 0.79, 0], [w * 0.83, h * 0.42], [w * 0.77, h]], 0.006, '#3A3128', seed); s.fill([[[w * 0.79, 0], [w * 0.86, 0], [w * 0.83, h * 0.3]]], '#2C2822'); }
    s.dirt((o.age ?? 0.6) * 0.55, seed + 9);
    history(s, o);
  });
  const alu = '#8E8F88';
  kit.box(g, '#5B5B55', 0, 0, d / 2, w - 0.02, h - 0.02, d - 0.012, { faces: { pz: face } });
  for (const s of [-1, 1]) { kit.box(g, alu, 0, s * (h / 2), d / 2, w + 0.03, 0.032, d + 0.006, { metal: true }); kit.box(g, alu, s * (w / 2), 0, d / 2, 0.03, h, d + 0.004, { metal: true }); }
  for (const s of [-1, 1]) { kit.box(g, '#4B4A45', s * w * 0.38, -h / 2 - 0.02, d * 0.5, 0.04, 0.008, d, { metal: true }); kit.box(g, '#4B4A45', s * w * 0.38, -h / 2 - 0.07, 0.004, 0.04, 0.1, 0.008, { metal: true }); screws(kit, g, [[s * w * 0.38, -h / 2 - 0.09]], 0.008); }
  if (o.stays !== false) for (const s of [-1, 1]) { // stay rods between an eye on the box and an eye in the wall
    const x = s * w * 0.3, lo = [x, h / 2 + 0.012, d - 0.03], hi = [x, h / 2 + 0.34, 0], dir = [0, hi[1] - lo[1], -lo[2]];
    const a = screwEye(kit, g, { at: lo, normal: [0, 1, 0], pull: dir }), b = screwEye(kit, g, { at: hi, normal: OUT, pull: dir.map((v) => -v) });
    if (s > 0 && o.wired) line(kit, g, a, b, { sag: 0.004, r: 0.002, tone: 'zinc', segs: 5 }); else kit.rod(g, '#4B4A45', a.attach, b.attach, 0.006);
  }
  if (o.cable !== false) supply(kit, g, [w / 2 - 0.14, h / 2 + 0.015, d * 0.5]);
  return g;
}

/** Printed vinyl laced over a steel frame: hard gradient, big italic, creases, eyelets, a loose corner. */
export function vinylBanner(kit, parent, o) {
  const { w = 2, h = 0.5, ground = '#C23A2C' } = o, g = frame(kit, parent, 'vinyl', o), seed = o.seed ?? 1;
  const face = kit.face(w, h, (s) => {
    const a = rgb(ground), b = rgb(o.ground2 ?? shade(ground, 38));
    s.each((u, v) => { const t = v / h, k = 7 * Math.sin(u * 21 + 7 * v + 5 * noise(u * 3, v * 2, seed)) * Math.exp(-Math.min(v, h - v) / 0.05); return [mix(a[0], b[0], t) + k, mix(a[1], b[1], t) + k, mix(a[2], b[2], t) + k]; });
    if (o.band) s.fill(rectPath(0, h * 0.68, w, h * 0.32), o.band);
    compose(s, { face: 'italic', ink: '#FFF6E2', accent: '#FFF6E2', outlineInk: o.outline, baseline: 0.55, subBaseline: 0.875, ...o, ground });
    s.bleach((o.age ?? 0.3) * 0.5, seed);
    for (let u = 0.04; u < w; u += (w - 0.08) / 8) for (const v of [0.028, h - 0.028]) { s.fill(ellipse(u, v, 0.012), '#8E8D86'); s.fill(ellipse(u, v, 0.006), '#1B1815'); }
    s.dirt((o.age ?? 0.3) * 0.4, seed + 4);
    history(s, o);
  });
  for (const s of [-1, 1]) { kit.box(g, '#6D6C66', 0, s * (h / 2 + 0.02), 0.03, w + 0.08, 0.028, 0.028, { metal: true }); kit.box(g, '#6D6C66', s * (w / 2 + 0.025), 0, 0.03, 0.028, h + 0.06, 0.028, { metal: true }); }
  const geo = new kit.T.BoxGeometry(w, h, 0.008, 8, 4, 1), p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) { const u = p.getX(i) / w + 0.5, v = p.getY(i) / h + 0.5; p.setZ(i, p.getZ(i) - 0.012 * Math.sin(Math.PI * u) * Math.sin(Math.PI * v) + (o.loose ? 0.07 * Math.max(0, u + v - 1.55) : 0)); }
  geo.computeVertexNormals();
  for (const s of [-1, 1]) for (const y of [-1, 1]) { kit.box(g, '#6D6C66', s * w * 0.4, y * (h / 2 + 0.045), 0.012, 0.035, 0.06, 0.024, { metal: true }); screws(kit, g, [[s * w * 0.4, y * (h / 2 + 0.058)]], 0.024); }
  for (let i = 0; i <= 8; i++) for (const s of [-1, 1]) { // cord from each eyelet round the frame tube
    const x = -w / 2 + 0.04 + (i * (w - 0.08)) / 8, y = s * (h / 2 - 0.028), e = s * (h / 2 + 0.036);
    if (o.loose && s > 0 && i === 8) { kit.tube(g, '#E4DFD0', [[x, e - 0.016, 0.046], [x + 0.004, e - 0.05, 0.052], [x - 0.006, e - 0.13, 0.05]], 0.003, { segs: 5, steps: 10, metal: false }); continue; }
    kit.tube(g, '#E4DFD0', [[x, y, 0.05], [x, y, 0.058], [x + 0.006, (y + e) / 2, 0.056], [x + 0.008, e, 0.032], [x + 0.004, e - s * 0.004, 0.014], [x, y + s * 0.02, 0.03], [x, y, 0.05]], 0.0028, { segs: 4, steps: 16, metal: false });
  }
  let first = 0; const ranges = [];
  for (const [a, b, id] of [[4, 1], [4, 1], [8, 1], [8, 1], [8, 4, 'f'], [8, 4]]) { const n = (a + 1) * (b + 1); ranges.push([first, n, id ? face : kit.swatch(shade(ground, -40)), !id]); first += n; }
  kit.piece(g, geo, ranges, 'matte', 0, 0, 0.05);
  return g;
}

/** Double-sided sign on a bracket, square to the wall. */
export function bladeSign(kit, parent, o) {
  const { w = 0.6, h = 0.6, ground = '#7A2B26', round = false, reach = 0.12 } = o, g = frame(kit, parent, 'blade', o), seed = o.seed ?? 1;
  const face = kit.face(w, h, (s) => {
    const c = rgb(ground), corner = rgb(o.rim ?? '#D9C08A');
    s.each(() => corner);
    const inset = 0.022;
    s.fill(round ? ellipse(w / 2, h / 2, w / 2 - inset, h / 2 - inset, 40) : rectPath(inset, inset, w - 2 * inset, h - 2 * inset), c);
    const m = o.mark ? h * (o.markSize ?? 0.5) : 0;
    if (m) drawEmblem(s, o.mark, w / 2, h * (o.markAt ?? (o.text ? 0.37 : 0.5)), m, { a: o.ink ?? '#F1E3BF', b: o.accent ?? '#D9A441', c: ground });
    if (o.text) { const t = fitText(o.face ?? 'condensed', o.text, w - 0.12, { cap: o.cap ?? h * (m ? 0.17 : 0.3), seed }); s.text(place(t.contours, (w - t.width) / 2, h * (o.baseline ?? (m ? 0.86 : 0.5)) + (m || o.baseline ? 0 : t.cap / 2)), o.ink ?? '#F1E3BF'); }
    if (o.sub) { const q = fitText(o.subFace ?? o.face ?? 'condensed', o.sub, w - 0.12, { cap: o.subCap ?? h * 0.12, tracking: 0.04, seed }); s.fill(place(q.contours, (w - q.width) / 2, h * 0.88), o.accent ?? '#D9A441'); }
    age(s, o, { under: '#5C4638', flake: 0.6 });
  });
  const out = reach + w / 2;
  if (round) {
    const geo = new kit.T.CylinderGeometry(w / 2, w / 2, 0.036, 28); geo.rotateZ(Math.PI / 2);
    const side = (28 + 1) * 2, cap = 28 * 2 + 1; // side rows, then centre points and rim of each cap
    const m = kit.piece(g, geo, [[0, side, kit.swatch(shade(ground, -30)), true], [side, 2 * cap, face, false]], 'matte', 0, 0, out);
    m.userData.disc = true;
    const uv = geo.attributes.uv, p = geo.attributes.position;
    for (let i = side; i < p.count; i++) uv.setXY(i, 0.5 - (Math.sign(geo.attributes.normal.getX(i)) * p.getZ(i)) / w, 0.5 + p.getY(i) / h);
  } else kit.box(g, shade(ground, -30), 0, 0, out, 0.036, h, w, { faces: { px: face, nx: face } });
  const iron = '#2B2A28', top = h / 2 + 0.05;
  kit.rod(g, iron, [0, top, 0], [0, top, out + w / 2 - 0.03], 0.011);
  kit.tube(g, iron, [[0, top - 0.24, 0.01], [0, top - 0.19, reach * 0.55], [0, top - 0.03, reach + 0.07]], 0.007);
  kit.box(g, iron, 0, top - 0.1, 0.006, 0.05, 0.34, 0.012, { metal: true });
  screws(kit, g, [[0, top + 0.045], [0, top - 0.245]], 0.012, 0.01);
  const drop = round ? [out - w * 0.16, out + w * 0.16] : [out - w * 0.3, out + w * 0.3], rim = (z) => (round ? Math.sqrt((h / 2) ** 2 - (z - out) ** 2) : h / 2);
  for (const z of drop) { kit.box(g, iron, 0, rim(z) + 0.004, z, 0.044, 0.03, 0.022, { metal: true }); chain(kit, g, { from: [0, top - 0.008, z], to: [0, rim(z) + 0.016, z], r: 0.0032, link: 0.026, tone: 'iron' }); } // clamp on the board, links on the arm
  return g;
}

/** Tall narrow strip beside a door with the word running down it. */
export function verticalStrip(kit, parent, o) {
  const { w = 0.32, h = 1.6, ground = '#A8322A' } = o, g = frame(kit, parent, 'verticalStrip', o), seed = o.seed ?? 1;
  const face = kit.face(w, h, (s) => {
    paintGround(s, ground, seed, 8);
    s.line([[0.022, 0.022], [w - 0.022, 0.022], [w - 0.022, h - 0.022], [0.022, h - 0.022], [0.022, 0.022]], 0.01, o.accent ?? '#F0DDA6');
    const L = [...o.text], pitch = (h - 0.14) / L.length, cap = Math.min(pitch * 0.74, w * 0.72);
    L.forEach((ch, i) => { const t = setText(o.face ?? 'grotesque', ch, { cap, squeeze: Math.min(1, (w * 0.74) / setText(o.face ?? 'grotesque', ch, { cap }).width) }); s.text(place(t.contours, (w - t.width) / 2, 0.07 + pitch * (i + 0.5) + cap / 2), o.ink ?? '#FBF1D8'); });
    age(s, o, { under: '#77706A', flake: 0.55, bleach: 0.7 });
  });
  kit.box(g, shade(ground, -34), 0, 0, 0.022, w, h, 0.034, { faces: { pz: face } });
  screws(kit, g, [[0, h / 2 - 0.035], [0, -h / 2 + 0.035]], 0.039, 0.009);
  return g;
}

/** Engraved plate, four screws. */
export function brassPlate(kit, parent, o) {
  const { w = 0.46, h = 0.3, ground = '#B08F4C' } = o, g = frame(kit, parent, 'brassPlate', o), seed = o.seed ?? 1;
  const face = kit.face(w, h, (s) => {
    const c = rgb(ground);
    s.each((u, v) => { const n = (noise(u * 160, v * 4, seed) - 0.5) * 12, e = Math.min(u, w - u, v, h - v), k = -26 * Math.exp(-e / 0.022) * (0.5 + noise(u * 20, v * 20, seed + 1)); return [c[0] + n + k, c[1] + n + k * 0.9, c[2] + n + k * 0.5]; });
    compose(s, { face: 'roman', ink: '#2E2417', accent: '#2E2417', subFace: 'roman', ...o, ground }, { pad: 0.05 });
    s.line([[0.018, 0.018], [w - 0.018, 0.018], [w - 0.018, h - 0.018], [0.018, h - 0.018], [0.018, 0.018]], 0.004, '#4A3B22');
  }, { ppm: 480 });
  kit.box(g, shade(ground, -30), 0, 0, 0.008, w, h, 0.012, { metal: true, faces: { pz: face } });
  screws(kit, g, [-1, 1].flatMap((a) => [-1, 1].map((b) => [a * (w / 2 - 0.03), b * (h / 2 - 0.03)])), 0.014, 0.007, 'brass', o.lostScrew);
  return g;
}

/** Lettering on the inside of a pane: brush script with a drop shade, or stacked block lines. Origin at its centre, on the glass. */
export function glassLettering(kit, parent, o) {
  const { w = 1, h = 0.6, lines, ink = '#E8C667', behind = '#2A2F31' } = o, g = frame(kit, parent, 'glass', o), seed = o.seed ?? 1;
  for (const r of lines ?? [{ ink }]) kit.owner?.note(contrastRatio(r.ink ?? ink, behind)); // read against the dark behind the pane
  kit.decal(g, w, h, (s) => {
    const keep = (u, v) => 1 - (o.age ?? 0.3) * step(0.56, 0.7, fbm(u * 22, v * 22, seed));
    const rows = lines ?? [{ text: o.text, face: o.face ?? 'script', cap: h * 0.42 }], total = rows.reduce((a, r) => a + r.cap * 1.5, 0) - rows[rows.length - 1].cap * 0.5;
    let v = (h - total) / 2;
    for (const r of rows) {
      const t = fitText(r.face ?? 'script', r.text, w * 0.96, { cap: r.cap, arch: r.arch ?? 0, tracking: r.tracking ?? 0.01, seed });
      v += t.cap;
      if (r.shade !== false) s.fill(place(t.contours, (w - t.width) / 2 + t.cap * 0.05, v + t.cap * 0.05), '#231A14', { alpha: 0.8, keep });
      s.stands(place(t.contours, (w - t.width) / 2, v)).fill(place(t.contours, (w - t.width) / 2, v), r.ink ?? ink, { keep });
      if (r.rule) s.line([[w * 0.2, v + r.cap * 0.28], [w * 0.8, v + r.cap * 0.22]], 0.011, r.ink ?? ink, { keep });
      v += r.cap * 0.5;
    }
  }, { ppm: 320, lift: 0.004 });
  return g;
}

/** Glass tube sign, unlit: dull tube over its own shadow, blacked-out joins, transformer box. One length may be out. */
export function neonSign(kit, parent, o) {
  const { w = 0.9, h = 0.5, ground = '#1B1D20', tube = '#D7C4B8' } = o, g = frame(kit, parent, 'neon', o), seed = o.seed ?? 1;
  kit.owner?.note(contrastRatio(tube, ground));
  const face = kit.face(w, h, (s) => {
    paintGround(s, ground, seed, 5);
    const t = fitText(o.face ?? 'geometric', o.text, w - 0.16, { cap: o.cap ?? h * 0.42, tracking: 0.12, seed });
    s.stands(place(t.contours, (w - t.width) / 2, h * 0.5 + t.cap / 2));
    const runs = t.glyphs.flatMap((q) => place(q.contours, (w - t.width) / 2, h * 0.5 + t.cap / 2).map((c) => ({ c: [...c, c[0]], dead: q.index === o.dead })));
    runs.push({ c: [...roundRect(0.045, 0.045, w - 0.09, h - 0.09, 0.07)[0]].concat([[w - 0.115, 0.045]]), frame: true });
    for (const r of runs) s.line(r.c.map(([a, b]) => [a + 0.008, b + 0.012]), 0.012, '#0B0B0C', { alpha: 0.8 });
    for (const r of runs) { const c = r.frame ? o.frameTube ?? '#A9B7B4' : tube; s.line(r.c, 0.015, r.dead ? '#5A5250' : c); s.line(r.c.map(([a, b]) => [a - 0.002, b - 0.002]), 0.005, r.dead ? '#6E6664' : shade(c, 26)); }
    s.dirt((o.age ?? 0.5) * 0.5, seed);
    history(s, o);
  }, { ppm: 420 });
  kit.box(g, '#17181A', 0, 0, 0.03, w, h, 0.045, { faces: { pz: face } });
  kit.box(g, '#4C4B47', w / 2 - 0.12, h / 2 + 0.044, 0.046, 0.16, 0.09, 0.09, { metal: true });
  screws(kit, g, [-1, 1].flatMap((a) => [-1, 1].map((b) => [a * (w / 2 - 0.022), b * (h / 2 - 0.022)])), 0.0525, 0.008);
  supply(kit, g, [w / 2 - 0.1, h / 2 + 0.088, 0.05], 0.3, 0.1);
  return g;
}

/** Slate with chalk prices, standing on the pavement or hung. rows: [[item, price], ...]. */
export function chalkBoard(kit, parent, o) {
  const { w = 0.56, h = 0.84, rows = [], standing = true } = o, g = frame(kit, parent, 'chalk', o), seed = o.seed ?? 1;
  const face = kit.face(w, h, (s) => {
    s.each((u, v) => { const n = 16 * step(0.45, 0.8, fbm(u * 5, v * 3 + u * 2, seed)) + (noise(u * 90, v * 90, seed) - 0.5) * 5; return [38 + n, 43 + n, 41 + n]; });
    const dust = (u, v) => 0.62 + 0.38 * noise(u * 130, v * 130, seed + 2), W = w - 0.12;
    const t = fitText('casual', o.text, W, { cap: 0.09, wobble: 0.4, seed });
    s.text(place(t.contours, (w - t.width) / 2, 0.16), o.accent ?? '#E9C46A', { keep: dust });
    s.line([[0.08, 0.195], [w - 0.09, 0.19]], 0.007, '#DAD6CB', { keep: dust });
    const pitch = Math.min(0.13, (h - 0.27) / Math.max(1, rows.length));
    rows.forEach(([a, b, struck], i) => {
      const v = 0.21 + pitch * (i + 0.8), cap = pitch * 0.56, p = setText('casual', b, { cap, wobble: 0.4, seed: seed + i }), q = fitText('casual', a, W - p.width - 0.03, { cap, wobble: 0.5, seed: seed + 9 * i });
      s.fill(place(q.contours, 0.06, v), '#E4E0D5', { keep: dust }); s.fill(place(p.contours, w - 0.06 - p.width, v), '#E4E0D5', { keep: dust });
      if (struck) s.line([[w - 0.07 - p.width, v - cap * 0.4], [w - 0.05, v - cap * 0.55]], 0.008, '#C9685C', { keep: dust });
    });
  }, { ppm: 380 });
  const b = kit.anchor(g, 'chalk.board', 0, standing ? 0.06 + h / 2 : 0, standing ? 0.14 : 0.015); // standing boards have their origin on the ground
  if (standing) b.rotation.x = -0.16;
  kit.box(b, '#2A2E2C', 0, 0, 0, w, h, 0.016, { faces: { pz: face } });
  for (const s of [-1, 1]) { kit.box(b, '#7C5A3B', s * (w / 2 + 0.008), -0.02, 0, 0.036, h + (standing ? 0.12 : 0.04), 0.03); kit.box(b, '#7C5A3B', 0, s * (h / 2 + 0.006), 0.001, w, 0.036, 0.028); }
  if (standing) chain(kit, g, { from: [0, 0.3, 0.075], to: [0, 0.27, -0.1], r: 0.0024 });
  if (standing) kit.rod(g, '#6B4C32', [-(w / 2 - 0.03), 0.27, -0.1], [w / 2 - 0.03, 0.27, -0.1], 0.01, { metal: false, segs: 6 }); // rail between the back legs, chain stops them sliding
  else screws(kit, g, [[-w * 0.4, h / 2 + 0.006], [w * 0.4, h / 2 + 0.006]], 0.028);
  if (standing) for (const s of [-1, 1]) kit.rod(g, '#6B4C32', [s * (w / 2 - 0.03), 0.012, -0.16], [s * (w / 2 - 0.03), h * 0.95, 0.055], 0.014, { metal: false, segs: 6 });
  return g;
}

/** Sheet of paper held with tape, corners lifting. */
export function paperNotice(kit, parent, o) {
  const { w = 0.3, h = 0.42, lines = [], ground = '#E6DFCB' } = o, g = frame(kit, parent, 'paper', o), seed = o.seed ?? 1;
  kit.decal(g, w + 0.04, h + 0.04, (s) => {
    const c = rgb(ground), r = stream(seed), tear = r.range(0.02, 0.05);
    s.fill([[[0.02, 0.02], [w + 0.02, 0.02], [w + 0.02, h + 0.02 - tear * 1.6], [w + 0.02 - tear, h + 0.02], [0.02, h + 0.02]]], c);
    for (const k of [0.34, 0.67]) s.line([[0.02, h * k], [w + 0.02, h * k + 0.004]], 0.004, shade(c, -22), { alpha: 0.7 });
    let v = 0.02 + h * 0.1;
    for (const l of lines) { const t = fitText(l.face ?? 'hand', l.text, w * 0.88, { cap: l.cap, wobble: l.wobble ?? 0.5, seed }); v += t.cap; s.text(place(t.contours, 0.02 + (w - t.width) / 2, v), l.ink ?? '#28303E'); v += l.cap * 0.55; }
    s.adjust((u, v2, k) => (k[3] > 0.1 ? [k[0] - 10 * noise(u * 7, v2 * 7, seed), k[1] - 12 * noise(u * 7, v2 * 7, seed), k[2] - 22 * noise(u * 7, v2 * 7, seed), k[3]] : null));
    for (const [u, t] of [[0.05, 0.5], [w - 0.01, -0.5]]) s.fill(move(rectPath(-0.045, -0.016, 0.09, 0.032), u, 0.03, 1, t), '#CDB98A', { alpha: 0.78 });
  }, { ppm: 460, lift: 0.005 });
  return g;
}

/** Fascia painted over an older sign that shows through, or a small new board fixed on a larger old one. */
export function layeredSign(kit, parent, o) {
  const { w = 2.1, h = 0.46, ground = '#C9BFA6', old, fresh } = o, g = frame(kit, parent, 'layered', { ...o, face: fresh?.face, text: fresh?.text }), seed = o.seed ?? 1;
  const face = kit.face(w, h, (s) => {
    const c = rgb(ground), under = rgb(old.ground);
    const thin = (u, v) => { // the new coat was brushed on lengthways and has worn along the strokes and the edges
      const k = 0.55 * noise(u * 1.6, v * 34, seed) + 0.45 * fbm(u * 6, v * 11, seed + 2) + 0.3 * Math.exp(-Math.min(v, h - v, u, w - u) / 0.03);
      return 0.22 + 0.78 * step(0.55, 0.68, k);
    };
    s.each((u, v) => { const n = (fbm(u * 8, v * 8, seed + 1) - 0.5) * 10, k = 0.7 * (thin(u, v) - 0.22); return [mix(c[0], under[0], k) + n, mix(c[1], under[1], k) + n, mix(c[2], under[2], k) + n]; });
    const t = fitText(old.face, old.text, w - 0.16, { cap: h * 0.6, tracking: 0.05, seed });
    s.fill(place(t.contours, (w - t.width) / 2, h / 2 + t.cap / 2), old.ink, { keep: (u, v) => 0.3 + 0.6 * thin(u, v) });
    s.dirt(0.35, seed + 5); s.rust([[0.08, 0.05], [w - 0.09, 0.05], [w * 0.55, 0.04]], 0.2, seed, 0.7); history(s, o);
  });
  kit.box(g, shade(ground, -34), 0, 0, 0.02, w, h, 0.034, { faces: { pz: face } });
  screws(kit, g, [-1, 1].flatMap((a) => [-1, 1].map((b) => [a * (w / 2 - 0.05), b * (h / 2 - 0.045)])), 0.037, 0.01, 'iron');
  if (o.wired) { const a = wireNail(kit, g, { at: [-w / 2 + 0.16, h / 2 + 0.13, 0], normal: OUT, pull: [0, -1, 0.1] }), b = screwEye(kit, g, { at: [-w / 2 + 0.16, h / 2 - 0.02, 0.037], normal: OUT, pull: [0, 1, 0] }); line(kit, g, a, b, { sag: 0, r: 0.0018, tone: 'zinc', segs: 5 }); } // the corner that came away is hung on a nail
  if (fresh) (fresh.type === 'tin' ? tinSign : vinylPlate)(kit, g, { age: 0.12, ...fresh, x: fresh.x ?? 0, y: fresh.y ?? 0, z: 0.038 });
  return g;
}

/** Flat printed plastic board, the cheapest new sign. */
export function vinylPlate(kit, parent, o) {
  const { w = 1.2, h = 0.34, ground = '#F1EDE2' } = o, g = frame(kit, parent, 'plate', o), seed = o.seed ?? 1;
  const face = kit.face(w, h, (s) => { paintGround(s, ground, seed, 4); if (o.stripe) s.fill(rectPath(0, h * 0.86, w, h * 0.14), o.stripe); compose(s, { face: 'grotesque', ink: '#1F4F86', accent: '#C0392B', baseline: 0.5, subBaseline: 0.76, ...o, ground }); age(s, o, { flake: 0, dirt: 0.6 }); });
  kit.box(g, shade(ground, -40), 0, 0, 0.007, w, h, 0.012, { faces: { pz: face } });
  for (const a of [-1, 1]) for (const b of [-1, 1]) screws(kit, g, [[a * (w / 2 - 0.028), b * (h / 2 - 0.028)]], 0.013, 0.008);
  return g;
}

/** Advertisement painted straight on a wall and mostly gone. Origin on the wall plane. */
export function wallAdvert(kit, parent, o) {
  const { w = 2, h = 1.4, ground = '#C9A44E', lines, mark } = o, g = frame(kit, parent, 'wallAdvert', { ...o, text: lines.map((l) => l.text).join(' '), face: lines[0].face }), seed = o.seed ?? 1;
  kit.decal(g, w, h, (s) => {
    const keep = (u, v) => {
      const e = Math.min(u, w - u, v, h - v), course = Math.abs(((v / 0.075) % 1) - 0.5) > 0.43 ? 0.55 : 1, L = o.left ?? (o.wear ? mix(1, 0.44, o.wear.flake) : 0.5); // brick joints telegraph through
      const n = 0.62 * fbm(u * 2.1, v * 2.1, seed) + 0.23 * noise(u * 14, v * 14, seed + 1) + 0.15 * noise(u * 46, v * 46, seed + 2) + 0.2 * (u / w) - 0.1 + 0.16 * Math.exp(-e / 0.05);
      return course * (1 - step(L - 0.012, L + 0.012, n)) * (0.92 - 0.5 * step(L - 0.16, L, n)); // chips off in flakes, thin before it goes
    };
    s.fill(rectPath(0, 0, w, h), ground, { keep, alpha: 0.85 });
    s.line([[0.08, 0.08], [w - 0.08, 0.08], [w - 0.08, h - 0.08], [0.08, h - 0.08], [0.08, 0.08]], 0.03, lines[0].ink, { keep });
    const tall = lines.reduce((q, l, i) => q + l.cap + (i < lines.length - 1 ? l.gap ?? l.cap * 0.45 : 0), 0);
    let v = Math.max(h * 0.12, (mark ? h * 0.12 : (h - tall) / 2)); // centred, unless a mark shares the panel
    for (const l of lines) { const t = fitText(l.face, l.text, w - 0.34, { cap: l.cap, tracking: 0.03, seed }); v += t.cap; s.text(place(t.contours, l.align === 'left' ? 0.17 : (w - t.width) / 2, v), l.ink, { keep }); v += l.gap ?? l.cap * 0.45; }
    if (mark) drawEmblem(s, mark.kind, mark.u, mark.v, mark.size, { a: mark.ink, b: mark.ink, c: ground }, { keep });
  }, { ppm: 170, lift: o.lift ?? 0.004 });
  return g;
}

/** Street name plate: `bands` of colour from the top, one rim, name and kind of street. Colours follow the town, never a town's emblem. */
export function streetPlate(kit, parent, o) {
  const { w = 0.62, h = 0.27, text, sub = '', ground = '#24467C', ink = '#F1EEE3', rim = ink, foot = null, enamel = true } = o, g = frame(kit, parent, 'streetPlate', { face: 'plate', ...o }), seed = o.seed ?? 1;
  const face = kit.face(w, h, (s) => {
    paintGround(s, ground, seed, 5);
    if (foot) { s.fill(rectPath(0, h * 0.74, w, h), foot); s.fill(rectPath(0, h * 0.715, w, h * 0.03), ink); }
    else if (rim) s.line([[0.018, 0.018], [w - 0.018, 0.018], [w - 0.018, h - 0.018], [0.018, h - 0.018], [0.018, 0.018]], 0.007, rim);
    const top = foot ? 0.014 : 0.03, field = foot ? h * 0.715 - 0.014 : h - 0.03, gap = h * 0.05; // lines are stacked by their ink, so a cedilla never meets the line below
    const lay = (f) => { const t = fitText(o.face ?? 'plate', text, w - 0.1, { cap: h * (sub ? 0.34 : 0.42) * f, tracking: 0.04 }), k = sub ? fitText(o.subFace ?? o.face ?? 'plate', sub, w - 0.1, { cap: h * 0.18 * f, tracking: 0.06 }) : null, rows = (k ? (o.kindFirst ? [k, t] : [t, k]) : [t]).map((q) => ({ q, r: reach(q) })); return { rows, tall: rows.reduce((n, { r }) => n + r[1] - r[0], (rows.length - 1) * gap) }; };
    let set = lay(1); if (set.tall > field - top) set = lay((field - top - gap) / (set.tall - gap) * 0.99);
    if (set.rows.length === 1) { const { q, r } = set.rows[0]; s.text(place(q.contours, (w - q.width) / 2, Math.max(top - r[0], Math.min(field - r[1], (top + field + q.cap) / 2))), ink); }
    else { const spare = (field - top - set.tall) / 3; let v = top + spare; for (const { q, r } of set.rows) { s.text(place(q.contours, (w - q.width) / 2, v - r[0]), ink); v += r[1] - r[0] + gap + spare; } }
    age(s, { age: 0.3, ...o }, { flake: 0, bleach: enamel ? 0.2 : 0.6 });
    if (enamel) { const r = stream(seed); for (let i = 0; i < Math.round(6 * (o.age ?? 0.3)); i++) { const u = r.pick([0.02, w - 0.03, r.range(0.1, w - 0.1)]), v = r.pick([0.025, h - 0.03]), q = r.range(0.01, 0.024); s.fill(ellipse(u, v, q * 1.3, q, 9), '#6B3A24'); s.fill(ellipse(u, v, q * 0.8, q * 0.6, 9), '#241D1A'); } s.rust([[0.03, 0.03], [w - 0.03, 0.03]], 0.14, seed, 0.9 * (o.age ?? 0.3)); }
  }, { ppm: 460 });
  kit.box(g, shade(ground, -30), 0, 0, 0.006, w, h, 0.01, { faces: { pz: face } });
  screws(kit, g, [-1, 1].flatMap((a) => [-1, 1].map((b) => [a * (w / 2 - 0.018), b * (h / 2 - 0.02)])), 0.011, 0.007, 'zinc', o.lostScrew);
  return g;
}

/** Text for a cloth valance. Parent it to the awning's own valance group so that it moves with the cloth. */
export function valanceText(kit, parent, o) {
  const { w = 2, h = 0.16 } = o, g = frame(kit, parent, 'valance', o);
  kit.decal(g, w, h, (s) => {
    const t = fitText(o.face ?? 'grotesque', o.text, w * 0.94, { cap: o.cap ?? h * 0.58, tracking: o.tracking ?? 0.12, seed: o.seed });
    if (o.ground) s.fill(rectPath(0, 0, w, h), o.ground, { keep: (u, v) => 0.94 - 0.1 * noise(u * 6, v * 12, 3) });
    s.text(place(t.contours, (w - t.width) / 2, h / 2 + t.cap / 2), o.ink ?? '#F2E9D6', { keep: (u, v) => 1 - (o.age ?? 0.4) * 0.8 * step(0.5, 0.72, fbm(u * 16, v * 16, 7)) });
  }, { lift: o.lift ?? 0.004, ppm: 300 });
  return g;
}

/** Slice of log or plank with a burnt or painted word, as sold and hung by the craft shops. */
export function plankSign(kit, parent, o) {
  const { w = 0.7, h = 0.24, ground = '#A9835A' } = o, g = frame(kit, parent, 'plank', o), seed = o.seed ?? 1;
  const face = kit.face(w, h, (s) => {
    const c = rgb(ground);
    s.each((u, v) => { const n = (noise(u * 3 + 0.6 * v, v * 34, seed) - 0.5) * 34, e = 40 * Math.exp(-Math.min(v, h - v) / 0.012); return [c[0] + n - e, c[1] + n * 0.9 - e, c[2] + n * 0.7 - e]; });
    compose(s, { face: 'roman', ink: '#2B1B12', accent: '#2B1B12', ...o, ground }, { pad: 0.05 });
    s.crack([[0, h * 0.62], [w * 0.16, h * 0.55]], 0.006, '#22150E', seed);
  });
  kit.box(g, shade(ground, -46), 0, 0, 0.02, w, h, 0.03, { faces: { pz: face } });
  const nail = [0, h / 2 + 0.17, 0]; // cord from two eyes in the top edge, over a nail and knotted
  { const f = kit.anchor(g, 'fixing.nail', 0, 0, 0); f.userData.nxFixing = { at: nail, normal: [0, 0, 1] }; kit.rod(f, '#2B2A28', [0, nail[1], -0.03], [0, nail[1], 0.034], 0.0045); kit.rod(f, '#2B2A28', [0, nail[1], 0.032], [0, nail[1], 0.036], 0.011); }
  const ends = [-1, 1].map((s) => screwEye(kit, g, { at: [s * w * 0.36, h / 2, 0.02], normal: [0, 1, 0], pull: [-s * w * 0.36, 0.15, 0], tone: 'iron' }).attach), top = nail[1] + 0.0085;
  kit.tube(g, '#A08A62', [ends[0], [-0.02, top - 0.012, 0.02], [0, top, 0.02], [0.02, top - 0.012, 0.02], ends[1]], 0.004, { segs: 6, steps: 30, metal: false });
  for (const e of ends) kit.tube(g, '#A08A62', [[e[0], e[1] + 0.006, e[2] - 0.007], [e[0] + 0.007, e[1] + 0.003, e[2]], [e[0], e[1] - 0.002, e[2] + 0.007], [e[0] - 0.007, e[1] + 0.004, e[2]], [e[0], e[1] + 0.01, e[2] - 0.004]], 0.004, { segs: 6, steps: 14, metal: false });
  return g;
}

/** Plain cross-shaped light box on an arm; unlit, no institution's emblem. Square to the wall. */
export function crossBox(kit, parent, o) {
  const { size = 0.62, ground = '#2E7A56', reach = 0.14 } = o, g = frame(kit, parent, 'crossBox', o), T = kit.T, a = size / 2, b = size * 0.17, d = 0.12, c = reach + a, seed = o.seed ?? 1;
  const pts = [[-b, a], [b, a], [b, b], [a, b], [a, -b], [b, -b], [b, -a], [-b, -a], [-b, -b], [-a, -b], [-a, b], [-b, b]];
  const face = kit.face(size, size, (s) => { const k = rgb(ground), in2 = (u, v) => { const p = Math.abs(u - a), q = Math.abs(v - a); return Math.max(Math.min(a - p, b - q), Math.min(b - p, a - q)); }; s.each((u, v) => { const e = in2(u, v), n = 6 * Math.cos(u * 60) + (fbm(u * 5, v * 5, seed) - 0.5) * 14, r = e > 0.028 && e < 0.044 ? 62 : 0; return [k[0] + n + r, k[1] + n + r, k[2] + n + r]; }); age(s, { age: 0.5, ...o }, { flake: 0, bleach: 0.7 }); });
  const geo = new T.ExtrudeGeometry(new T.Shape(pts.map(([p, q]) => new T.Vector2(p, q))), { depth: d, bevelEnabled: false }); geo.translate(0, 0, -d / 2); geo.rotateY(Math.PI / 2);
  kit.K.ensureOutward(geo);
  const p = geo.attributes.position, n = geo.attributes.normal, uv = geo.attributes.uv; let sides = 0; while (Math.abs(n.getX(sides)) > 0.5) sides++;
  for (let i = 0; i < p.count; i++) uv.setXY(i, 0.5 - (Math.sign(n.getX(i)) * p.getZ(i)) / size, 0.5 + p.getY(i) / size);
  kit.piece(g, geo, [[0, sides, face, false], [sides, p.count - sides, kit.swatch('#8E8F88'), true]], 'matte', 0, 0, c);
  kit.box(g, '#4B4A45', 0, 0, 0.005, 0.09, 0.24, 0.01, { metal: true }); screws(kit, g, [[0, 0.095], [0, -0.095]], 0.01, 0.009);
  for (const y of [0.05, -0.05]) kit.rod(g, '#4B4A45', [0, y, 0.008], [0, y, reach + 0.004], 0.011);
  return g;
}

/** Striped barber's pole in a glass-ended case. */
export function barberPole(kit, parent, o) {
  const { h = 0.72, r = 0.07, colours = ['#B4342E', '#E6E0D0', '#2C5A8C'] } = o, g = frame(kit, parent, 'barberPole', o), T = kit.T, reach = o.reach ?? 0.15, C = 2 * Math.PI * r;
  const face = kit.face(C, h, (s) => { const k = colours.map(rgb); s.each((u, v) => { const t = ((u / C + (v / h) * 2.2) % 1 + 1) % 1, i = t < 0.2 ? 0 : t < 0.5 ? 1 : t < 0.7 ? 2 : 1, n = (noise(u * 30, v * 30, 3) - 0.5) * 8; return k[i].map((c) => c + n); }); age(s, { age: 0.35, ...o }, { flake: 0.2 }); });
  const geo = new T.CylinderGeometry(r, r, h, 24); kit.piece(g, geo, [[0, 50, face, false], [50, geo.attributes.position.count - 50, kit.swatch('#C9C2B0'), true]], 'matte', 0, 0, reach);
  for (const s of [-1, 1]) { kit.lathe(g, '#9EA09C', s > 0 ? [[0, 0], [r * 1.25, 0], [r * 1.25, 0.03], [r * 0.9, 0.07], [r * 0.3, 0.1], [0, 0.105]] : [[0, 0], [r * 1.25, 0], [r * 1.25, -0.03], [r * 0.8, -0.055], [0, -0.06]], 0, (s * h) / 2, reach, { segs: 16 }); kit.box(g, '#6E6D68', 0, s * h * 0.42, 0.005, 0.07, 0.08, 0.01, { metal: true }); screw(kit, g, { at: [0, s * h * 0.42 + 0.02, 0.01], normal: OUT, r: 0.007 }); kit.rod(g, '#6E6D68', [0, s * h * 0.42 - 0.01, 0.008], [0, s * h * 0.42 - 0.01, reach - r + 0.003], 0.009); }
  return g;
}

/** Vitreous enamel trade plate: domed, thick rim colour, chips down to black iron with rust halos. */
export function enamelPlate(kit, parent, o) {
  const { w = 0.62, h = 0.42, ground = '#1F4C7A', oval = false } = o, g = frame(kit, parent, 'enamelPlate', o), seed = o.seed ?? 1, r = stream(seed);
  const face = kit.face(w, h, (s) => {
    const rim = rgb(o.accent ?? '#E9E3D2'), k = rgb(ground), shapeOf = (q) => (oval ? ellipse(w / 2, h / 2, w / 2 - q, h / 2 - q, 48) : roundRect(q, q, w - 2 * q, h - 2 * q, 0.04));
    s.each(() => shade(ground, -26)); s.fill(shapeOf(0), rim); s.fill(shapeOf(0.02), k);
    compose(s, { ink: o.accent ?? '#E9E3D2', face: 'grotesque', ...o, ground }, { pad: oval ? w * 0.16 : 0.06 });
    s.adjust((u, v, c) => { const d = 13 * (1 - ((2 * v) / h - 0.5) ** 2); return [c[0] + d, c[1] + d, c[2] + d]; });
    for (let i = 0; i < Math.round(11 * (o.age ?? 0.5)); i++) { const t = r() * Math.PI * 2, on = r() < 0.7 ? 0.48 : r.range(0.41, 0.46), u = w / 2 + Math.cos(t) * w * on, v = h / 2 + Math.sin(t) * h * on, q = r.range(0.012, 0.03) * (on === 0.48 ? 1 : 0.6); /* struck at the rim and the screws */ s.fill(move(ellipse(0, 0, q * 1.5, q * 1.2, 11), u, v, 1, t), '#7A4325', { alpha: 0.75 }); s.fill(move(ellipse(0, 0, q, q * 0.8, 9), u, v, 1, t), '#241D1A'); s.fill(move(ellipse(0, 0, q * 0.4, q * 0.3, 7), u + q * 0.3, v, 1, 0), '#5E3420'); }
    s.dirt((o.age ?? 0.5) * 0.3, seed);
  }, { ppm: 420 });
  if (oval) { const geo = new kit.T.CylinderGeometry(0.5, 0.5, 0.014, 40); geo.rotateX(Math.PI / 2); geo.scale(w, h, 1); const side = 82, m = kit.piece(g, geo, [[0, side, kit.swatch(shade(ground, -40)), true], [side, geo.attributes.position.count - side, face, false]], 'matte', 0, 0, 0.008); const p = m.geometry.attributes.position, uv = m.geometry.attributes.uv; for (let i = side; i < p.count; i++) uv.setXY(i, 0.5 + p.getX(i) / w, 0.5 + p.getY(i) / h); }
  else kit.box(g, shade(ground, -40), 0, 0, 0.008, w, h, 0.014, { faces: { pz: face } });
  screws(kit, g, oval ? [[0, h / 2 - 0.03], [0, -h / 2 + 0.03]] : [-1, 1].flatMap((a) => [-1, 1].map((b) => [a * (w / 2 - 0.028), b * (h / 2 - 0.028)])), 0.0155, 0.008, 'brass', o.lostScrew);
  return g;
}

/** Letters laid in small square tiles, set into a wall; some tiles gone, some replaced. */
export function tileLettering(kit, parent, o) {
  const { w = 1.7, h = 0.44, tile = 0.022, ground = '#DAD3C0', ink = '#23517A', border = '#A8432F' } = o, g = frame(kit, parent, 'tileLettering', o), seed = o.seed ?? 1;
  kit.owner?.note(contrastRatio(ink, ground));
  const face = kit.face(w, h, (s) => {
    const t = fitText(o.face ?? 'slabnarrow', o.text, w - 0.22, { cap: o.cap ?? h * 0.5, tracking: 0.1 }), ref = new s.constructor(w, h, 1 / tile); ref.each(() => [0, 0, 0]); ref.fill(place(t.contours, (w - t.width) / 2, h / 2 + t.cap / 2), '#ffffff');
    s.stands(place(t.contours, (w - t.width) / 2, h / 2 + t.cap / 2));
    const G = rgb(ground), I = rgb(ink), B = rgb(border), cem = material('cement', { seed, years: 25 });
    s.each((u, v) => {
      const i = Math.floor(u / tile), j = Math.floor(v / tile), x = u - i * tile, y = v - j * tile, on = ref.data[(Math.min(ref.H - 1, j) * ref.W + Math.min(ref.W - 1, i)) * 4] > 120, e = Math.min(i, j, Math.ceil(w / tile) - 1 - i, Math.ceil(h / tile) - 1 - j), lost = fbm(i * 0.21, j * 0.21, seed) > 0.8 - 0.22 * (o.age ?? 0.4), odd = hash2(i, j, seed + 2) < 0.02, q = (hash2(i, j, seed) - 0.5) * 24;
      if (lost || Math.min(x, y, tile - x, tile - y) < 0.0016) { const c = cem(u, v), d = lost ? -14 : -38; return [c[0] + d, c[1] + d, c[2] + d]; }
      const c = odd ? [122, 132, 104] : e === 1 ? B : on ? I : G; return [c[0] + q, c[1] + q, c[2] + q];
    });
    s.dirt((o.age ?? 0.4) * 0.5, seed);
  }, { ppm: 330 });
  kit.box(g, '#8B8578', 0, 0, 0.009, w, h, 0.016, { faces: { pz: face } });
  return g;
}

/** Slatted crate end with a stencilled word; origin at the bottom centre, standing or stacked. */
export function crateBoard(kit, parent, o) {
  const { w = 0.56, h = 0.3, d = 0.38, slats = 3, ground = '#C6A87A', ink = '#12211A' } = o, g = frame(kit, parent, 'crate', o), seed = o.seed ?? 1, sh = (h - 0.012 * (slats - 1)) / slats;
  const face = kit.face(w, h, (s) => { const c = rgb(ground); s.each((u, v) => { const i = Math.floor(v / (sh + 0.012)), n = (noise(u * 3 + i * 7, v * 60, seed) - 0.5) * 34 + (hash2(i, 1, seed) - 0.5) * 22; return [c[0] + n, c[1] + n * 0.9, c[2] + n * 0.7]; }); const t = fitText('stencil', o.text, w - 0.1, { cap: o.cap ?? sh * 0.68, tracking: 0.05 }), low = h - sh / 2 /* the word sits on one slat, clear of the gaps */, k = { keep: (u, v) => 0.92 - 0.55 * step(0.5, 0.7, noise(u * 60, v * 60, seed)) }; if (o.mark) drawEmblem(s, o.mark, w * 0.5, sh * 1.5 + 0.012, sh * 1.25, { a: ink, b: ink, c: ground }, k); s.text(place(t.contours, (w - t.width) / 2, (o.mark || slats % 2 === 0 ? low : h / 2) + t.cap / 2), ink, k); });
  for (const f of [1, -1]) for (let i = 0; i < slats; i++) { const y = h - sh / 2 - i * (sh + 0.012), r = { ...face }; const b = kit.box(g, shade(ground, -12), 0, y, f * (d / 2 - 0.006), w, sh, 0.012, { faces: f > 0 ? { pz: face } : {} }); if (f > 0) { const uv = b.geometry.attributes.uv; for (let q = 16; q < 20; q++) uv.setY(q, 1 - (i * (sh + 0.012) + (1 - uv.getY(q)) * sh) / h); } void r; }
  for (const s of [-1, 1]) { for (let i = 0; i < 2; i++) kit.box(g, shade(ground, -20), s * (w / 2 - 0.006), h * (0.3 + 0.42 * i), 0, 0.012, h * 0.26, d - 0.026); for (const f of [-1, 1]) kit.box(g, shade(ground, -30), s * (w / 2 - 0.026), h / 2, f * (d / 2 - 0.026), 0.026, h, 0.026); }
  kit.box(g, shade(ground, -34), 0, 0.006, 0, w - 0.03, 0.01, d - 0.03);
  return g;
}

/** Cut vinyl on a pane in several styles and colours at once, one line lifting at the end. lines as in glassLettering. */
export function vinylWindow(kit, parent, o) {
  const { w = 1.1, h = 1.0, lines, behind = '#2A2F31' } = o, g = frame(kit, parent, 'vinylWindow', o), seed = o.seed ?? 1;
  for (const l of lines) kit.owner?.note(contrastRatio(l.ink, behind));
  kit.decal(g, w, h, (s) => {
    let v = 0.03;
    for (const [i, l] of lines.entries()) {
      const t = fitText(l.face, l.text, w * (l.width ?? 0.94), { cap: l.cap, arch: l.arch ?? 0, tracking: l.tracking ?? 0.02, slant: l.slant ?? 0 }); v += t.cap + (l.arch ?? 0);
      const u = l.align === 'left' ? 0.03 : (w - t.width) / 2, lost = (a, b) => (i === (o.peeling ?? -1) && a > u + t.width * 0.8 ? 1 - step(0.4, 0.55, noise(a * 24, b * 24, seed)) : 1);
      if (l.edge) for (const c of t.contours) s.line(place([[...c, c[0]]], u, v)[0], t.cap * 0.1, l.edge, { keep: lost });
      s.stands(place(t.contours, u, v)).fill(place(t.contours, u, v), l.ink, { keep: lost }); if (l.bar) s.fill(rectPath(0.03, v + l.cap * 0.22, w - 0.06, 0.014), l.ink);
      v += l.gap ?? l.cap * 0.5;
    }
    if (o.mark) drawEmblem(s, o.mark.kind, o.mark.u, o.mark.v, o.mark.size, { a: o.mark.ink, b: o.mark.ink, c: [30, 36, 38] });
    if (o.sun) s.adjust((u, q, c) => (c[3] > 0.02 ? [mix(c[0], 206, o.sun * (q / h)), mix(c[1], 200, o.sun * (q / h)), mix(c[2], 188, o.sun * (q / h)), c[3]] : null));
  }, { ppm: 330, lift: 0.004 });
  return g;
}

/** Rolled-down shutter with the shop painted across its slats, box above, guides, padlocks. Origin at the bottom centre. */
export function paintedShutter(kit, parent, o) {
  const { w = 1.6, h = 2.1, slat = 0.085, ground = '#7F8886' } = o, g = frame(kit, parent, 'shutter', o), seed = o.seed ?? 1, T = kit.T;
  const n = Math.round(h / slat), S = h / n, face = kit.face(w, h, (s) => {
    const c = rgb(ground); s.each((u, v) => { const y = (v / S) % 1, k = 16 * Math.sin(y * Math.PI) - 18 * step(0.9, 1, y) + (noise(u * 2, Math.floor(v / S) * 3.1, seed) - 0.5) * 12; return [c[0] + k, c[1] + k, c[2] + k]; });
    const keep = (u, v) => (((v / S) % 1) > 0.9 ? 0.25 : 1) * (1 - 0.75 * step(0.55, 0.72, fbm(u * 6, v * 6, seed + 2)));
    const t = fitText(o.face ?? 'script', o.text, w - 0.24, { cap: o.cap ?? 0.34 }), v0 = o.at ?? h * 0.42, q = o.sub ? fitText(o.subFace ?? 'condensed', o.sub, w - 0.3, { cap: o.subCap ?? 0.12, tracking: 0.06 }) : null, v1 = q ? v0 + Math.max(t.cap * 0.42, reach(t)[1]) + 0.035 - reach(q)[0] : 0; // the second line starts below the tails of the first
    if (o.panel) { const top = v0 - t.cap * 1.4; s.fill(roundRect(0.07, top, w - 0.14, Math.max(t.cap * 2.2, q ? v1 + reach(q)[1] + 0.05 - top : 0), 0.05), o.panel, { keep }); }
    s.fill(place(t.contours, (w - t.width) / 2 + 0.014, v0 + 0.014), '#2A2A28', { keep }); s.text(place(t.contours, (w - t.width) / 2, v0), o.ink ?? '#E8D9A8', { keep });
    if (q) { s.text(place(q.contours, (w - q.width) / 2, v1), o.accent ?? '#E6E1D2', { keep }); }
    s.dirt((o.age ?? 0.5) * 0.7, seed); s.rust([[0.05, h * 0.9], [w - 0.06, h * 0.82], [w * 0.4, h * 0.95]], 0.12, seed, 0.6);
  }, { ppm: 200 });
  const geo = new T.BoxGeometry(w, h, 0.02), m = kit.piece(g, geo, [[0, 4, kit.swatch(shade(ground, -30)), true], [4, 12, kit.swatch(shade(ground, -30)), true], [16, 4, face, false], [20, 4, kit.swatch(shade(ground, -30)), true]], 'matte', 0, h / 2, 0.03); void m;
  for (const s of [-1, 1]) kit.box(g, shade(ground, -24), s * (w / 2 + 0.018), h / 2, 0.035, 0.05, h, 0.06, { metal: true });
  kit.box(g, shade(ground, -8), 0, h + 0.1, 0.09, w + 0.09, 0.2, 0.17, { metal: true }); kit.box(g, shade(ground, -34), 0, 0.03, 0.034, w - 0.02, 0.06, 0.036, { metal: true });
  for (const s of [-1, 1]) { kit.box(g, '#8C7A45', s * w * 0.3, 0.035, 0.066, 0.05, 0.045, 0.022, { metal: true }); kit.tube(g, '#A9ABA6', [[s * w * 0.3 - 0.014, 0.055, 0.066], [s * w * 0.3 - 0.014, 0.078, 0.062], [s * w * 0.3, 0.09, 0.058], [s * w * 0.3 + 0.014, 0.078, 0.062], [s * w * 0.3 + 0.014, 0.055, 0.066]], 0.004, { segs: 5, steps: 12 }); }
  return g;
}

/** Board with slots and loose number cards for prices that change every day. rows: [[item, digits], ...]. */
export function priceBoard(kit, parent, o) {
  const { w = 0.72, h = 0.9, rows = [], ground = '#1F4A3A' } = o, g = frame(kit, parent, 'priceBoard', o), seed = o.seed ?? 1, r = stream(seed), pitch = (h - 0.24) / Math.max(1, rows.length);
  const face = kit.face(w, h, (s) => { paintGround(s, ground, seed, 8); s.fill(rectPath(0, 0, w, 0.16), o.band ?? '#C9A03C'); const t = fitText(o.face ?? 'condensed', o.text, w - 0.1, { cap: 0.09, tracking: 0.06 }); s.text(place(t.contours, (w - t.width) / 2, 0.125), o.ink ?? '#23271F'); rows.forEach(([a], i) => { const v = 0.2 + pitch * (i + 0.62), q = fitText('hand', a, w * 0.56, { cap: pitch * 0.4, wobble: 0.5, seed: seed + i }); s.fill(place(q.contours, 0.05, v), '#EDE6D2'); s.line([[0.04, 0.2 + pitch * (i + 0.94)], [w - 0.04, 0.2 + pitch * (i + 0.94)]], 0.006, shade(ground, 30)); }); age(s, { age: 0.35, ...o }, { flake: 0.4 }); });
  kit.box(g, shade(ground, -26), 0, 0, 0.014, w, h, 0.02, { faces: { pz: face } });
  rows.forEach(([, digits], i) => [...digits].forEach((ch, k, all) => { const cw = 0.066, x = w / 2 - 0.05 - (all.length - k - 0.5) * (cw + 0.006), y = h / 2 - 0.2 - pitch * (i + 0.5), card = kit.face(cw, pitch * 0.72, (s) => { s.each(() => (o.oddCard === i && k === 0 ? [214, 188, 92] : [226, 220, 204])); const t = setText('condensed', ch, { cap: pitch * 0.5 }); s.text(place(t.contours, (cw - t.width) / 2, pitch * 0.61), k === 0 && o.oddCard === i ? '#22303E' : '#9C2B25'); }), b = kit.box(g, '#CFC8B6', x, y, 0.0275, cw, pitch * 0.72, 0.005, { faces: { pz: card } }); b.rotation.z = r.range(-0.05, 0.05); }));
  rows.forEach((_, i) => kit.box(g, '#8E8F88', w / 2 - 0.16, h / 2 - 0.2 - pitch * (i + 0.5) - pitch * 0.35, 0.029, 0.26, 0.012, 0.012, { metal: true }));
  for (const s of [-1, 1]) { const top = [s * w * 0.4, h / 2, 0.014], e = screwEye(kit, g, { at: top, normal: [0, 1, 0], pull: [0, 1, 0] }), k = screwEye(kit, g, { at: [s * w * 0.4, h / 2 + 0.16, 0], normal: OUT, pull: [0, -1, 0] }); chain(kit, g, { from: e.attach, to: k.attach }); }
  return g;
}

/** Years of small stickers on a door or shutter: torn, bleached, overlapping. Words are generic trades, no names or numbers. */
export function stickerLayers(kit, parent, o) {
  const { w = 0.7, h = 0.9, count = 14, words = ['LOCKS', 'REMOVALS', 'PLUMBER', 'CARPETS', 'TO LET', 'REPAIRS', 'KEYS', 'WINDOWS'] } = o, g = frame(kit, parent, 'stickers', { ...o, face: 'condensed', text: '' }), r = stream(o.seed ?? 1);
  const tones = [['#E9E4D4', '#A8261F'], ['#E0B93A', '#22303E'], ['#2C5A8C', '#EEE8D8'], ['#B4342E', '#F3E9CF'], ['#E9E4D4', '#23517A'], ['#4C7A4E', '#F0EAD8']];
  kit.decal(g, w, h, (s) => {
    for (let i = 0; i < count; i++) {
      const cw = r.range(0.13, 0.24), ch = cw * r.range(0.32, 0.6), u = r.range(0.02, w - cw - 0.02), v = r.range(0.02, h - ch - 0.02), turn = r.range(-0.12, 0.12), [bg, ink] = r.pick(tones), torn = r() < 0.4, cx = u + cw / 2, cy = v + ch / 2, fade = r.range(0, 0.5), seed = i * 31 + (o.seed ?? 1), W = r.pick(words);
      const keep = torn ? (a, b) => 1 - step(0.47, 0.5, noise(a * 13, b * 13, seed) * 0.6 + 0.4 * noise(a * 41, b * 41, seed + 1)) : null, old = (c) => { const k = rgb(c); return [mix(k[0], 208, fade), mix(k[1], 202, fade), mix(k[2], 188, fade)]; };
      if (torn) s.fill(move(rectPath(-cw / 2, -ch / 2, cw, ch), cx, cy, 1, turn), '#CFC8B8', { keep: (a, b) => 0.5 * noise(a * 50, b * 50, seed + 3) });
      s.fill(move(rectPath(-cw / 2, -ch / 2, cw, ch), cx, cy, 1, turn), old(bg), { keep }); const t = fitText(i % 3 ? 'condensed' : 'grotesque', W, cw * 0.86, { cap: ch * 0.42 }); s.fill(move(place(t.contours, -t.width / 2, t.cap / 2), cx, cy, 1, turn), old(ink), { keep });
    }
  }, { ppm: 420, lift: o.lift ?? 0.003 });
  return g;
}

/** Stone over an old door with cut letters or a date, worn soft, whitewash left in the cuts. */
export function lintelInscription(kit, parent, o) {
  const { w = 1.3, h = 0.32, d = 0.09, ground = '#BCB29B' } = o, g = frame(kit, parent, 'lintel', o), seed = o.seed ?? 1;
  const face = kit.face(w, h, (s) => {
    const st = material('concrete', { seed, tone: ground, years: 60 }); s.each((u, v) => { const c = st(u, v), p = noise(u * 34, v * 34, seed) > 0.86 ? -22 : 0, e = -20 * Math.exp(-Math.min(u, w - u, v, h - v) / 0.02); return [c[0] + p + e, c[1] + p + e, c[2] + p + e]; });
    const t = fitText(o.face ?? 'roman', o.text, w - 0.3, { cap: o.cap ?? h * 0.44, tracking: 0.16 }), u = (w - t.width) / 2, v = h / 2 + t.cap / 2, keep = (a, b) => 0.97 - 0.35 * step(0.6, 0.78, fbm(a * 7, b * 7, seed + 3));
    s.fill(place(t.contours, u + 0.003, v + 0.004), shade(ground, 34), { keep }); s.text(place(t.contours, u, v), shade(ground, -124), { keep }); s.fill(place(t.contours, u - 0.001, v + 0.001), '#D8D2C2', { keep: (a, b) => 0.6 * step(0.74, 0.8, noise(a * 26, b * 26, seed + 6)) });
    for (const x of [0.09, w - 0.09]) drawEmblem(s, o.mark ?? 'wheat', x, h / 2, h * 0.5, { a: shade(ground, -48), b: shade(ground, -48), c: ground }, { keep });
    s.crack([[w * 0.68, 0], [w * 0.7, h * 0.5], [w * 0.66, h]], 0.005, '#3C352C', seed); s.dirt(0.5, seed + 2);
  });
  kit.box(g, shade(ground, -14), 0, 0, d / 2, w, h, d, { faces: { pz: face } }); kit.box(g, shade(ground, 6), 0, h / 2 + 0.028, d / 2 + 0.015, w + 0.1, 0.055, d + 0.03);
  return g;
}

/** Painted glazed tiles, each a picture of its own part: a name in a frame of leaves, as street and house names in Iberia. */
export function glazedTiles(kit, parent, o) {
  const { cols = 5, rows = 2, tile = 0.14, ground = '#E9E6DA', ink = '#23477C', accent = '#C79A34' } = o, w = cols * tile, h = rows * tile, g = frame(kit, parent, 'glazedTiles', o), seed = o.seed ?? 1;
  const face = kit.face(w, h, (s) => {
    const k = rgb(ground); s.each((u, v) => { const n = (fbm(u * 9, v * 9, seed) - 0.5) * 12 + (hash2(Math.floor(u / tile), Math.floor(v / tile), seed) - 0.5) * 12; return [k[0] + n, k[1] + n, k[2] + n + 3]; });
    const wash = { keep: (u, v) => 0.72 + 0.28 * noise(u * 40, v * 40, seed) }, e = 0.032;
    for (const q of [e, e + 0.014]) s.line([[q, q], [w - q, q], [w - q, h - q], [q, h - q], [q, q]], 0.005, q > e ? accent : ink, wash);
    for (let i = 0; i * 0.07 < w - 0.12; i++) for (const y of [e / 2, h - e / 2]) s.fill(move(ellipse(0, 0, 0.018, 0.007, 10), 0.07 + i * 0.07, y, 1, i % 2 ? 0.5 : -0.5), ink, wash);
    compose(s, { face: 'roman', weight: 0.03, ...o, ink, accent: ink, ground }, { pad: 0.075, keep: wash.keep });
    s.adjust((u, v, c) => { const x = u - Math.floor(u / tile) * tile, y = v - Math.floor(v / tile) * tile, d = Math.min(x, y, tile - x, tile - y), i = Math.floor(u / tile), j = Math.floor(v / tile); if (d < 0.0018) return [118, 110, 96]; if (hash2(i, j, seed + 4) < 0.12 * (o.age ?? 0.3) + 0.02 && noise(u * 30, v * 30, seed) > 0.62 && d < 0.03) return [186, 168, 136]; return null; });
    s.dirt((o.age ?? 0.3) * 0.25, seed);
  }, { ppm: 460 });
  kit.box(g, '#8B8578', 0, 0, 0.007, w, h, 0.012, { faces: { pz: face } });
  return g;
}

/** Upright lacquered or bare board with the name running down it, hung from two hooks under an eave. */
export function hangingBoard(kit, parent, o) {
  const { w = 0.42, h = 1.3, ground = '#4A3526', ink = '#E4D5AE' } = o, g = frame(kit, parent, 'hangingBoard', o), seed = o.seed ?? 1, L = [...o.text];
  const face = kit.face(w, h, (s) => {
    const c = rgb(ground); s.each((u, v) => { const n = (noise(u * 46, v * 1.6, seed) - 0.5) * 24; return [c[0] + n, c[1] + n * 0.85, c[2] + n * 0.7]; });
    const pitch = (h - 0.2) / L.length, cap = Math.min(pitch * 0.72, w * 0.62); L.forEach((ch, i) => { const t = setText(o.face ?? 'roman', ch, { cap }); s.text(place(t.contours, (w - t.width) / 2, 0.1 + pitch * (i + 0.5) + cap / 2), ink); });
    age(s, o, { flake: 0.25, bleach: 0.5 });
  });
  kit.box(g, shade(ground, -14), 0, 0, 0.055, w, h, 0.034, { faces: { pz: face } }); kit.box(g, shade(ground, -26), 0, h / 2 + 0.018, 0.06, w + 0.1, 0.036, 0.09);
  for (const s of [-1, 1]) { const b = screwEye(kit, g, { at: [s * w * 0.32, h / 2 + 0.036, 0.055], normal: [0, 1, 0], pull: [0, 1, 0] }), a = screwEye(kit, g, { at: [s * w * 0.32, h / 2 + 0.2, 0], normal: OUT, pull: [0, -1, 0.6], size: 0.02 }); chain(kit, g, { from: b.attach, to: a.attach }); }
  return g;
}

export const SIGN_BODIES = Object.freeze({
  tinSign, timberFascia, woodLetters, metalLetters, lightBox, vinylBanner, bladeSign, verticalStrip, brassPlate, glassLettering, neonSign, chalkBoard, paperNotice, layeredSign,
  vinylPlate, wallAdvert, streetPlate, valanceText, plankSign, crossBox, barberPole, enamelPlate, tileLettering, crateBoard, vinylWindow, paintedShutter, priceBoard, stickerLayers, lintelInscription, glazedTiles, hangingBoard,
});
