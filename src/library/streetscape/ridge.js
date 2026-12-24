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
const SUBS = Object.freeze([[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]);

/** Where outlines cross height `y` as [x, winding] pairs; inside at (x, y) is a non-zero sum beyond x. */
function crossings(contours, y) {
  const out = [];
  for (const c of contours) for (let i = 0, j = c.length - 1; i < c.length; j = i++) {
    const [ax, ay] = c[j], [bx, by] = c[i];
    if (ay <= y !== by <= y) out.push(ax + ((bx - ax) * (y - ay)) / (by - ay), by > ay ? 1 : -1);
  }
  return out;
}
const within = (row, x) => { let w = 0; for (let i = 0; i < row.length; i += 2) if (row[i] > x) w += row[i + 1]; return w !== 0; };

/** Edges of a glyph as [ax, ay, dx, dy, length squared, nx, ny]; n points out of the letter. Edges that lie inside the letter are left out. */
export function ridgeEdges(contours) {
  const out = [], reach = Math.sqrt(contours.reduce((s, c) => s + Math.abs(area(c)), 0)) * 0.004;
  for (const c of contours) for (let i = 0, j = c.length - 1; i < c.length; j = i++) {
    const [ax, ay] = c[j], [bx, by] = c[i], dx = bx - ax, dy = by - ay, l = Math.hypot(dx, dy);
    if (l < 1e-7) continue;
    let nx = dy / l, ny = -dx / l;
    const mx = (ax + bx) / 2, my = (ay + by) / 2, p = within(crossings(contours, my + ny * reach), mx + nx * reach), q = within(crossings(contours, my - ny * reach), mx - nx * reach);
    if (p === q) continue;
    out.push(p ? [ax, ay, dx, dy, l * l, -nx, -ny] : [ax, ay, dx, dy, l * l, nx, ny]);
  }
  return out;
}

/** Outward direction and distance of the outline nearest to (x, y). */
export function ridgeAt(edges, x, y, out = null) {
  let best = Infinity, nx = 0, ny = 0;
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i], ax = x - e[0], ay = y - e[1], s = ax * e[5] + ay * e[6];
    if (!(s <= 0) || s * s > best * 1.000001) continue; // unit normal => dist^2 >= s^2; tiny slack prevents ULP misses
    const t = clamp01((ax * e[2] + ay * e[3]) / e[4]), d = (ax - t * e[2]) ** 2 + (ay - t * e[3]) ** 2;
    if (d < best) { best = d; nx = e[5]; ny = e[6]; }
  }
  return out ? ((out[0] = nx), (out[1] = ny), out) : { distance: Math.sqrt(best), normal: [nx, ny] };
}

/** Paints a line from `setText` or `fitText` with its baseline at (u, v) (`tones`, `sun`, `keep`). */
export function paintRidged(sheet, line, u, v, { tones = GOLD, sun = [-0.55, -0.84], keep = null } = {}) {
  const ramp = tones.map(rgb), last = ramp.length - 1, l = Math.hypot(...sun), sx = sun[0] / l, sy = sun[1] / l;
  sheet.text(line.contours.map((c) => c.map(([x, y]) => [x + u, y + v])), ramp[ramp.length >> 1], { keep });
  const ku = sheet.w / sheet.W, kv = sheet.h / sheet.H, nrm = [0, 0], sum = [0, 0, 0];
  for (const g of line.glyphs) {
    const C = g.contours.map((c) => c.map(([x, y]) => [x + u, y + v])), E = ridgeEdges(C), P = C.flat();
    const x0 = Math.max(0, Math.floor(Math.min(...P.map((p) => p[0])) / ku)), x1 = Math.min(sheet.W - 1, Math.ceil(Math.max(...P.map((p) => p[0])) / ku));
    for (let y = Math.max(0, Math.floor(Math.min(...P.map((p) => p[1])) / kv)), y1 = Math.min(sheet.H - 1, Math.ceil(Math.max(...P.map((p) => p[1])) / kv)); y <= y1; y++) {
      const r0 = crossings(C, (y + 0.25) * kv), r1 = crossings(C, (y + 0.75) * kv);
      if (!r0.length && !r1.length) continue;
      for (let x = x0; x <= x1; x++) {
        let n = 0; sum[0] = sum[1] = sum[2] = 0;
        for (let s = 0; s < 4; s++) {
          const px = (x + SUBS[s][0]) * ku;
          if (!within(s < 2 ? r0 : r1, px)) continue;
          ridgeAt(E, px, (y + SUBS[s][1]) * kv, nrm);
          const q = clamp01((nrm[0] * sx + nrm[1] * sy + 1) / 2) * last, idx = Math.min(last - 1, Math.floor(q)), t = q - idx, rA = ramp[idx], rB = ramp[idx + 1];
          sum[0] += mix(rA[0], rB[0], t); sum[1] += mix(rA[1], rB[1], t); sum[2] += mix(rA[2], rB[2], t); n++;
        }
        if (n) { const i = (y * sheet.W + x) * 4, w = (n / 4) * (keep ? keep((x + 0.5) * ku, (y + 0.5) * kv) : 1); for (let k = 0; k < 3; k++) sheet.data[i + k] = mix(sheet.data[i + k], sum[k] / n, w); }
      }
    }
  }
  return line;
}
