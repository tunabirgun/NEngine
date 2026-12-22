/**
 * NEngine Road Details
 *
 * Crossings, covers, stains, kerbs and guiding strips. Pieces take a frame from `atlas.ground()`,
 * whose local x and y lie on the surface and z is its normal.
 */

import { hash2 } from '../../core/math.js';
import { rgb, mix, step, noise, fbm, clamp01, ellipse, rectPath, stream, shade } from './raster.js';
import { surfaceMaterial as material } from './surfaces.js';
import { applyPatches as patch } from './patches.js';

/**
 * Zebra crossing. Bars run along u (the way traffic moves) and repeat along v.
 * first: { age, bar, gap, from } the older paint; then repairs (cuts through it); second: { u0, u1, shift, age } the part
 * painted again, shifted so that old and new bars miss each other. On setts paint leaves the joints and crowns first.
 */
export function crossingPaint(surface, { u0 = 0, u1 = surface.w, v0 = 0, bars = 3, bar = 0.27, gap = 0.21, wear = 0.6, tone = '#D8D4C6', seed = 1, only = null, skew = 0 }) {
  const m = material(surface.kind, surface.options), c = rgb(tone), stone = m.key ? m : null;
  return (u, v, k) => {
    if (only && !only(u, v)) return null;
    const wob = 0.008 * (noise(u * 5, v * 3, seed) - 0.5), q = v - v0 - skew * (u - u0) + wob, i = Math.floor(q / (bar + gap)), t = q - i * (bar + gap);
    if (i < 0 || i >= bars) return null;
    const e = Math.min(t, bar - t, u - u0 + 0.03 * (hash2(i, 3, seed) - 0.5), u1 - u + 0.03 * (hash2(i, 4, seed) - 0.5));
    if (e < -0.004) return null;
    let keep = step(-0.004, 0.004, e);
    const track = Math.exp(-(((v - surface.h * 0.34) / 0.2) ** 2)) * 0.35, lost = wear * (0.62 + track) + 0.1 * Math.exp(-e / 0.02);
    let n = 0.5 * fbm(u * 4.6, v * 4.6, seed + 1) + 0.5 * noise(u * 42, v * 42, seed + 2);
    if (stone) { const [a, b] = stone.key(u, v), j = stone(u, v); n = 0.42 * hash2(a, b, seed + 3) + 0.36 * noise(u * 30, v * 30, seed + 2) + 0.22 * fbm(u * 3, v * 3, seed + 1); if (j[0] < 112) keep *= 1 - 0.8 * clamp01(wear + 0.25); }
    keep *= 1 - step(1 - lost - 0.05, 1 - lost + 0.05, n) * 0.93;
    if (keep < 0.02) return null;
    const g = (noise(u * 60, v * 60, seed + 5) - 0.5) * 10 - 34 * wear * noise(u * 3, v * 3, seed + 6);
    const a = keep * 0.94;
    return [mix(k[0], c[0] + g, a), mix(k[1], c[1] + g, a), mix(k[2], c[2] + g * 0.9, a), Math.max(k[3], a)];
  };
}

/** A stretch of road with an old crossing, a later cut through it and a part painted again. */
export function createCrossing(kit, frame, surface, { first = {}, cuts = [], second = null, after = null, ...o } = {}) {
  let painted = null;
  const seed = surface.seed ?? 1;
  const paintFirst = crossingPaint(surface, { wear: 0.62, seed: seed + 41, ...first });
  const wash = (u, v, c) => { const k = surface.wash ? surface.wash(u, v, c) ?? c : c; return paintFirst(u, v, k) ?? k; };
  const finish = (s, list) => {
    if (second) { const p = crossingPaint(surface, { ...first, wear: 0.16, tone: '#E9E6DB', seed: seed + 67, ...second }); s.adjust((u, v, c) => (second.over ? p(u, v, c) : list.some((k) => k.inside(u, v) > 0) || (second.u0 ?? 0) > 0 || second.u1 ? p(u, v, c) : null)); }
    after?.(s, list);
  };
  painted = patch(kit, frame, { ...surface, wash }, cuts, { base: true, after: finish, name: 'crossing', ...o });
  return painted;
}

const iron = '#4B4643';
/** Cast covers in generic patterns: 'rings', 'waffle', 'slots' (round), 'grate', 'plate' (square). No lettering, no body's mark. */
export function createCover(kit, frame, { kind = 'waffle', size = 0.6, x = 0, y = 0, seed = 1, turn = 0, tone = iron } = {}) {
  const round = kind === 'rings' || kind === 'waffle' || kind === 'slots', g = kit.anchor(frame, `cover.${kind}`, x, y, 0), h = size / 2;
  g.rotation.z = turn;
  const face = kit.face(size, size, (s) => {
    const c = rgb(tone);
    s.each((u, v) => {
      const p = u - h, q = v - h, r = Math.hypot(p, q) / h, a = Math.atan2(q, p);
      let k = -26;
      if (kind === 'grate') k = Math.abs(q) > h * 0.84 || Math.abs(p) > h * 0.84 ? 4 : (((p + q) / 0.075) % 1 + 1) % 1 < 0.5 ? -50 : 12;
      else if (kind === 'plate') k = Math.min(h - Math.abs(p), h - Math.abs(q)) < 0.025 ? -14 : (((p + q) / 0.05) % 1 + 1) % 1 < 0.55 && (((p - q) / 0.05) % 1 + 1) % 1 < 0.55 ? 14 : -20;
      else if (r > 0.9) k = r > 0.94 ? 6 : -40;
      else if (kind === 'rings') k = r < 0.17 ? 8 : ((r * 7) % 1 < 0.55 && ((a / Math.PI) * (4 + 3 * Math.floor(r * 7)) + 9) % 1 < 0.72 ? 15 : -24);
      else if (kind === 'slots') k = r > 0.68 && r < 0.84 ? (((a / Math.PI) * 5 + 5) % 1 < 0.5 ? -56 : 2) : ((p / 0.034) % 1 + 1) % 1 < 0.6 && ((q / 0.034) % 1 + 1) % 1 < 0.6 ? 13 : -18;
      else k = r < 0.2 ? 6 : ((r * 5) % 1 < 0.7 && ((a / Math.PI) * 9 + 9) % 1 < 0.78 ? (((p / 0.03) % 1 + 1) % 1 < 0.25 ? -4 : 14) : -26);
      const w = 9 * (noise(u * 20, v * 20, seed) - 0.5), rust = 0.45 * step(0.45, 0.75, fbm(u * 5, v * 5, seed + 1));
      return [mix(c[0] + k + w, 118, rust * 0.5), mix(c[1] + k + w, 84, rust * 0.5), mix(c[2] + k + w, 62, rust * 0.5)];
    });
  }, { ppm: 260 });
  if (round) {
    const geo = new kit.T.CylinderGeometry(h, h, 0.012, 32), side = 66;
    geo.rotateX(Math.PI / 2);
    const m = kit.piece(g, geo, [[0, side, kit.swatch(shade(tone, -20)), true], [side, geo.attributes.position.count - side, face, false]], 'metal', 0, 0, 0.004);
    const uv = geo.attributes.uv, p = geo.attributes.position; for (let i = side; i < p.count; i++) uv.setXY(i, 0.5 + p.getX(i) / size, 0.5 + p.getY(i) / size);
    return m;
  }
  return kit.box(g, shade(tone, -20), 0, 0, 0.004, size, size, 0.012, { metal: true, faces: { pz: face } });
}

/** Thin marks on the ground: 'oil' drip patch, 'puddle' tide mark, 'chalk' goal and lines, 'leak' run from a pipe. */
export function createStain(kit, frame, { kind = 'oil', w = 0.6, h = 0.5, x = 0, y = 0, seed = 1, strength = 0.6 } = {}) {
  const T = { oil: [34, 31, 30], puddle: [58, 56, 52], leak: [70, 62, 50], chalk: [226, 222, 208] }[kind];
  return kit.decal(frame, w, h, (s) => s.each((u, v) => {
    const p = (u / w) * 2 - 1, q = (v / h) * 2 - 1, r = Math.hypot(p, q) + 0.5 * (fbm(u * 5, v * 5, seed) - 0.5);
    let a = 0;
    if (kind === 'oil') a = step(0.8, 0.25, r) * 0.7 + step(0.6, 0.72, noise(u * 16, v * 16, seed + 1)) * step(1, 0.5, r) * 0.5;
    if (kind === 'puddle') a = 0.34 * step(0.84, 0.7, r) + 0.5 * Math.exp(-(((r - 0.78) / 0.04) ** 2));
    if (kind === 'leak') a = step(1, 0, Math.abs(p) * (1.6 - 0.6 * (v / h)) + 0.35 * noise(u * 8, v * 3, seed)) * (1 - (v / h) * 0.6);
    return [...T, clamp01(a * strength)];
  }), { x, y, lift: 0.0045, ppm: 150 });
}

/** One kerb course along local x, made of stones of different material. stones: [{ l, kind: 'stone'|'concrete'|'brick'|'cement', paint, drop, chip }]. */
export function createMendedKerb(kit, frame, stones, { x = 0, y = 0, d = 0.16, h = 0.13, seed = 1, gap = 0.012 } = {}) {
  let u = x; const steps = [];
  stones.forEach((s, i) => {
    const tone = { stone: '#A6A294', concrete: '#B7B3A8', brick: '#8E4B36', cement: '#9A958A', dark: '#77766F' }[s.kind ?? 'stone'];
    const m = material(s.kind === 'brick' ? 'brickOnEdge' : 'concrete', { seed: seed + i, years: 20, ...(s.kind === 'brick' ? {} : { tone: shade(tone, (hash2(i, 2, seed) - 0.5) * 16) }) }), paint = s.paint && rgb(s.paint);
    const skin = (W, H) => kit.face(W, H, (q) => q.each((a, b) => { const c = m(a, b), k = paint ? step(s.wear ?? 0.5, (s.wear ?? 0.5) + 0.08, 1 - fbm(a * 9, b * 9, seed + i) * 0.9) * 0.92 : 0, e = -20 * Math.exp(-Math.min(a, W - a) / 0.012); return paint ? [mix(c[0], paint[0], k) + e, mix(c[1], paint[1], k) + e, mix(c[2], paint[2], k) + e] : [c[0] + e, c[1] + e, c[2] + e]; }), { ppm: 200 });
    const L = s.l - gap, H = h - (s.drop ?? 0) + (s.rise ?? 0);
    const b = kit.box(frame, tone, u + s.l / 2, y, H / 2, L, d, H, { faces: { pz: skin(L, d), ny: skin(L, H), py: skin(L, H) } });
    if (s.turn) b.rotation.z = s.turn;
    if (s.chip) kit.box(frame, '#6E6A60', u + s.l * s.chip, y - d / 2 + 0.012, H - 0.018, 0.09, 0.04, 0.042).rotation.x = 0.5;
    steps.push({ from: u, to: u + s.l, kind: s.kind ?? 'stone', top: H });
    u += s.l;
  });
  return steps;
}

/** Yellow guiding strip of 0.3 m tiles with some lost to cement or odd tiles. */
export function createTactileStrip(kit, frame, { n = 7, x = 0, y = 0, missing = [2], odd = [5], bars = true, seed = 1, turn = 0 } = {}) {
  const w = n * 0.3, t = material('tactile', { seed, bars }), hole = material('concrete', { years: 25, seed: seed + 2 }), other = material('slabs', { seed: seed + 4, tone: '#B0A898' }), g = kit.anchor(frame, 'tactile', x, y, 0);
  g.rotation.z = turn;
  kit.decal(g, w, 0.3, (s) => s.each((u, v) => {
    const i = Math.floor(u / 0.3), chip = noise(u * 11, v * 11, seed + 5) > 0.8;
    if (missing.includes(i)) return hole(u, v).map((c) => c - 14 - 20 * Math.exp(-Math.min(u - i * 0.3, (i + 1) * 0.3 - u, v, 0.3 - v) / 0.02));
    if (odd.includes(i)) return other(u, v);
    return chip ? hole(u, v) : t(u, v).map((c) => c - 24 * fbm(u * 3, v * 3, seed));
  }), { lift: 0.004, ppm: 210 });
  return g;
}
