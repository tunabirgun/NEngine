/**
 * NEngine Ridged Letters
 *
 * Letters with a ridge along the middle of every limb, as cut into stone, carved in wood or laid in gold
 * behind glass. The face of a ridged limb falls from the ridge to the nearest outline, so each point takes
 * its light from the direction of that outline: straight limbs get two flat facets with mitred corners,
 * bows turn smoothly. Works for every outline face and so for every letter a face has.
 */

import { rgb, mix, clamp01, area } from './raster.js';

/** Shaded, plain and lit gold, from dark to bright. */
export const GOLD = Object.freeze(['#8F6424', '#BD8A36', '#DDAE50', '#F0CB74', '#FBE8AE']);

const inside = (contours, x, y) => {
  let wind = 0;
  for (const c of contours) for (let i = 0, j = c.length - 1; i < c.length; j = i++) {
    const [ax, ay] = c[j], [bx, by] = c[i];
    if (ay <= y === by <= y) continue;
    if (ax + ((bx - ax) * (y - ay)) / (by - ay) > x) wind += by > ay ? 1 : -1;
  }
  return wind !== 0;
};

/** Edges of a glyph as [ax, ay, dx, dy, length squared, nx, ny]; n points out of the letter. Edges that lie inside the letter are left out. */
export function ridgeEdges(contours) {
  const out = [], reach = Math.sqrt(contours.reduce((s, c) => s + Math.abs(area(c)), 0)) * 0.004;
  for (const c of contours) for (let i = 0, j = c.length - 1; i < c.length; j = i++) {
    const [ax, ay] = c[j], [bx, by] = c[i], dx = bx - ax, dy = by - ay, l = Math.hypot(dx, dy);
    if (l < 1e-7) continue;
    let nx = dy / l, ny = -dx / l;
    const mx = (ax + bx) / 2, my = (ay + by) / 2, p = inside(contours, mx + nx * reach, my + ny * reach), q = inside(contours, mx - nx * reach, my - ny * reach);
    if (p === q) continue;
    if (p) { nx = -nx; ny = -ny; }
    out.push([ax, ay, dx, dy, l * l, nx, ny]);
  }
  return out;
}

/** Outward direction and distance of the outline nearest to (x, y). */
export function ridgeAt(edges, x, y) {
  let best = Infinity, nx = 0, ny = 0;
  for (const [ax, ay, dx, dy, ll, ex, ey] of edges) {
    const t = clamp01(((x - ax) * dx + (y - ay) * dy) / ll), d = (x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2, open = (x - ax) * ex + (y - ay) * ey <= 0;
    if (open && d < best) { best = d; nx = ex; ny = ey; }
  }
  return { distance: Math.sqrt(best), normal: [nx, ny] };
}

/**
 * Paints a line from `setText` or `fitText` with its baseline at (u, v).
 *
 *   tones  colours from the shaded to the lit facet (default `GOLD`)
 *   sun    where the light comes from on the sheet, [u, v] with v downwards (default upper left)
 *   keep   (u, v) => 0..1 thins the paint, as in `Sheet.fill`
 */
export function paintRidged(sheet, line, u, v, { tones = GOLD, sun = [-0.55, -0.84], keep = null } = {}) {
  const ramp = tones.map(rgb), l = Math.hypot(...sun), S = [sun[0] / l, sun[1] / l], shine = (k) => { const q = clamp01((k + 1) / 2) * (ramp.length - 1), i = Math.min(ramp.length - 2, Math.floor(q)), t = q - i; return [0, 1, 2].map((c) => mix(ramp[i][c], ramp[i + 1][c], t)); };
  sheet.text(line.contours.map((c) => c.map(([x, y]) => [x + u, y + v])), ramp[ramp.length >> 1], { keep });
  const ku = sheet.w / sheet.W, kv = sheet.h / sheet.H;
  for (const g of line.glyphs) {
    const C = g.contours.map((c) => c.map(([x, y]) => [x + u, y + v])), E = ridgeEdges(C), P = C.flat();
    const lo = [0, 1].map((k) => Math.min(...P.map((p) => p[k]))), hi = [0, 1].map((k) => Math.max(...P.map((p) => p[k])));
    for (let y = Math.max(0, Math.floor(lo[1] / kv)); y <= Math.min(sheet.H - 1, Math.ceil(hi[1] / kv)); y++) for (let x = Math.max(0, Math.floor(lo[0] / ku)); x <= Math.min(sheet.W - 1, Math.ceil(hi[0] / ku)); x++) {
      let n = 0; const sum = [0, 0, 0];
      for (const [a, b] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) {
        const px = (x + a) * ku, py = (y + b) * kv;
        if (!inside(C, px, py)) continue;
        const { normal } = ridgeAt(E, px, py), c = shine(normal[0] * S[0] + normal[1] * S[1]);
        for (let k = 0; k < 3; k++) sum[k] += c[k];
        n++;
      }
      if (!n) continue;
      const i = (y * sheet.W + x) * 4, w = (n / 4) * (keep ? keep((x + 0.5) * ku, (y + 0.5) * kv) : 1);
      for (let k = 0; k < 3; k++) sheet.data[i + k] = mix(sheet.data[i + k], sum[k] / n, w);
    }
  }
  return line;
}
