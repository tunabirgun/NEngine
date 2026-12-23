/**
 * NEngine Painted Sheets
 *
 * RGBA sheets painted in metres (origin top left, v downwards) by an exact non-zero winding fill and
 * pure functions of position. No canvas element and no system font is involved, so Node and WebGL
 * read identical texels.
 */

import { hash2 } from '../../core/math.js';

export const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
export const mix = (a, b, t) => a + (b - a) * t;
export const step = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
export const rgb = (c) => {
  if (Array.isArray(c)) return c;
  const n = parseInt(c.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
};
export const blend = (a, b, t) => { const p = rgb(a), q = rgb(b); return [mix(p[0], q[0], t), mix(p[1], q[1], t), mix(p[2], q[2], t)]; };
export const shade = (c, d) => { const p = rgb(c); return [p[0] + d, p[1] + d, p[2] + d]; };
export const hex = (c) => `#${rgb(c).map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;

/** Value noise in 0..1 on an integer lattice. */
export function noise(x, y, seed) {
  const i = Math.floor(x), j = Math.floor(y);
  const a = x - i, b = y - j, s = a * a * (3 - 2 * a), t = b * b * (3 - 2 * b);
  return mix(mix(hash2(i, j, seed), hash2(i + 1, j, seed), s), mix(hash2(i, j + 1, seed), hash2(i + 1, j + 1, seed), s), t);
}
export const fbm = (x, y, seed) => 0.53 * noise(x, y, seed) + 0.27 * noise(2.1 * x, 2.1 * y, seed + 7) + 0.2 * noise(4.3 * x, 4.3 * y, seed + 13);

/** Distance to the nearest wall between random cells of about unit size: a net of cracks. */
export function cells(x, y, seed) {
  const i = Math.floor(x), j = Math.floor(y); let a = 9, b = 9;
  for (let m = -1; m <= 1; m++) for (let n = -1; n <= 1; n++) { const d = Math.hypot(i + m + hash2(i + m, j + n, seed) - x, j + n + hash2(i + m, j + n, seed + 1) - y); if (d < a) { b = a; a = d; } else if (d < b) b = d; }
  return b - a;
}

/** Small seeded stream for layout choices. */
export function stream(seed) {
  let n = 0;
  const next = () => hash2(n++, seed, 9176);
  next.range = (a, b) => a + (b - a) * next();
  next.pick = (list) => list[Math.floor(next() * list.length) % list.length];
  return next;
}

export const rectPath = (x, y, w, h) => [[[x, y], [x + w, y], [x + w, y + h], [x, y + h]]];
export function roundRect(x, y, w, h, r, n = 5) {
  const out = [];
  for (const [cx, cy, a] of [[x + w - r, y + r, -90], [x + w - r, y + h - r, 0], [x + r, y + h - r, 90], [x + r, y + r, 180]])
    for (let i = 0; i <= n; i++) { const t = ((a + (90 * i) / n) * Math.PI) / 180; out.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]); }
  return [out];
}
export function ellipse(cx, cy, rx, ry = rx, n = 36, from = 0, to = Math.PI * 2) {
  const out = [];
  for (let i = 0; i < n; i++) { const t = from + ((to - from) * i) / (to - from >= 6.283 ? n : n - 1); out.push([cx + rx * Math.cos(t), cy + ry * Math.sin(t)]); }
  return [out];
}
/** Outline of a polyline with round joins, drawn as overlapping quads and discs. */
export function strokePath(points, width, closed = false) {
  const r = width / 2, out = [], n = points.length;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [ax, ay] = points[i], [bx, by] = points[(i + 1) % n];
    const l = Math.hypot(bx - ax, by - ay) || 1e-9, nx = (-(by - ay) / l) * r, ny = ((bx - ax) / l) * r;
    out.push([[ax + nx, ay + ny], [ax - nx, ay - ny], [bx - nx, by - ny], [bx + nx, by + ny]]);
  }
  for (const [x, y] of points) out.push(ellipse(x, y, r, r, 10)[0]);
  return out.map((c) => (area(c) < 0 ? c.reverse() : c));
}
export const area = (c) => c.reduce((s, [x, y], i) => { const [u, v] = c[(i + 1) % c.length]; return s + x * v - u * y; }, 0) / 2;
export const move = (contours, x, y, s = 1, turn = 0) => {
  const c = Math.cos(turn) * s, d = Math.sin(turn) * s;
  return contours.map((k) => k.map(([u, v]) => [x + u * c - v * d, y + u * d + v * c]));
};

const linear = (c) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
/** Relative luminance (WCAG 2.1) of 8-bit sRGB. */
export const luminance = (r, g, b) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
export const contrastRatio = (a, b) => { const p = luminance(...rgb(a)), q = luminance(...rgb(b)); return (Math.max(p, q) + 0.05) / (Math.min(p, q) + 0.05); };

export class Sheet {
  constructor(w, h, ppm) {
    this.w = w; this.h = h; this.ppm = ppm;
    this.W = Math.max(4, Math.round(w * ppm)); this.H = Math.max(4, Math.round(h * ppm));
    this.data = new Uint8ClampedArray(this.W * this.H * 4);
  }

  /** fn(u, v) returns [r, g, b, a?]. Replaces the pixel. */
  each(fn) {
    const { W, H, data } = this, su = this.w / W, sv = this.h / H;
    for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i += 4) {
      const c = fn((x + 0.5) * su, (y + 0.5) * sv);
      if (!c) continue;
      data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = c[3] === undefined ? 255 : c[3] * 255;
    }
    return this;
  }

  /** fn(u, v, colour) returns [r, g, b, a?] or nothing to leave the pixel; alpha (0..1) defaults to the old one. */
  adjust(fn) {
    const { W, H, data } = this, su = this.w / W, sv = this.h / H;
    for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i += 4) {
      const c = fn((x + 0.5) * su, (y + 0.5) * sv, [data[i], data[i + 1], data[i + 2], data[i + 3] / 255]);
      if (!c) continue;
      data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; if (c[3] !== undefined) data[i + 3] = c[3] * 255;
    }
    return this;
  }

  /**
   * Fills contours (non-zero winding, 4 sub-lines per pixel, exact horizontal coverage).
   * keep(u, v) in 0..1 thins the paint; mode 'cut' removes alpha instead of adding paint.
   */
  fill(contours, colour, { alpha = 1, keep = null, mode = 'over' } = {}) {
    const { W, H, data } = this, S = 4, kx = W / this.w, ky = (H / this.h) * S;
    const lines = new Map();
    for (const c of contours) for (let i = 0; i < c.length; i++) {
      const p = c[i], q = c[(i + 1) % c.length];
      let x0 = p[0] * kx, y0 = p[1] * ky, x1 = q[0] * kx, y1 = q[1] * ky, dir = 1;
      if (y0 === y1) continue;
      if (y0 > y1) { [x0, y0, x1, y1] = [x1, y1, x0, y0]; dir = -1; }
      const a = Math.max(0, Math.ceil(y0 - 0.5)), b = Math.min(H * S - 1, Math.ceil(y1 - 0.5) - 1), g = (x1 - x0) / (y1 - y0);
      for (let y = a; y <= b; y++) {
        let l = lines.get(y);
        if (!l) lines.set(y, (l = []));
        l.push([x0 + (y + 0.5 - y0) * g, dir]);
      }
    }
    const col = colour ? rgb(colour) : null, cov = new Float32Array(W);
    const flush = (y) => {
      for (let x = 0; x < W; x++) {
        let a = Math.min(1, cov[x]) * alpha;
        if (a <= 0.002) { cov[x] = 0; continue; }
        cov[x] = 0;
        if (keep) a *= keep(((x + 0.5) / W) * this.w, ((y + 0.5) / H) * this.h);
        if (a <= 0.002) continue;
        const i = (y * W + x) * 4, A = data[i + 3] / 255;
        if (mode === 'cut') { data[i + 3] = A * (1 - a) * 255; continue; }
        const o = a + A * (1 - a);
        for (let k = 0; k < 3; k++) data[i + k] = (col[k] * a + data[i + k] * A * (1 - a)) / o;
        data[i + 3] = o * 255;
      }
    };
    let row = -1;
    for (const y of [...lines.keys()].sort((p, q) => p - q)) {
      const r = (y / S) | 0;
      if (r !== row) { if (row >= 0) flush(row); row = r; }
      const l = lines.get(y).sort((p, q) => p[0] - q[0]);
      let wind = 0;
      for (let i = 0; i < l.length - 1; i++) {
        wind += l[i][1];
        if (!wind) continue;
        const a = Math.max(0, l[i][0]), b = Math.min(W, l[i + 1][0]);
        if (b <= a) continue;
        const xa = a | 0, xb = Math.min(W - 1, b | 0);
        if (xa === xb) cov[xa] += (b - a) / S;
        else { cov[xa] += (xa + 1 - a) / S; for (let x = xa + 1; x < xb; x++) cov[x] += 1 / S; cov[xb] += (b - xb) / S; }
      }
    }
    if (row >= 0) flush(row);
    return this;
  }

  /** Fills lettering and remembers where it stands, so that its contrast can be measured once the sheet is finished. */
  text(contours, colour, opts) { (this.marks ??= []).push(contours); return this.fill(contours, colour, opts); }

  /** Says where lettering stands that is laid, cut out or thinned and so not measured on the sheet. */
  stands(contours) { (this.places ??= []).push(contours); return this; }

  /** Box round all lettering of the sheet, `[u0, v0, u1, v1]` in metres; null without any. */
  lettered() {
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const k of [...(this.marks ?? []), ...(this.places ?? [])]) for (const c of k) for (const [u, v] of c) { b[0] = Math.min(b[0], u); b[1] = Math.min(b[1], v); b[2] = Math.max(b[2], u); b[3] = Math.max(b[3], v); }
    return b[2] > b[0] ? b : null;
  }

  /** Least distance from the remembered lettering to the edge of the sheet or to another line of it, metres; negative where it is cut off. */
  margin() {
    let m = Infinity;
    const lines = this.marks ?? [], near = (contours, u, v) => { let d = Infinity; for (const c of contours) for (let i = 0, j = c.length - 1; i < c.length; j = i++) { const [a, b] = c[j], x = c[i][0] - a, y = c[i][1] - b, t = clamp01(((u - a) * x + (v - b) * y) / (x * x + y * y || 1)); d = Math.min(d, Math.hypot(u - a - t * x, v - b - t * y)); } return d; };
    const box = lines.map((k) => { const b = [Infinity, Infinity, -Infinity, -Infinity]; for (const c of k) for (const [u, v] of c) { b[0] = Math.min(b[0], u); b[1] = Math.min(b[1], v); b[2] = Math.max(b[2], u); b[3] = Math.max(b[3], v); } return b; });
    const apart = ([a, b, c, d], u, v) => Math.hypot(Math.max(a - u, 0, u - c), Math.max(b - v, 0, v - d));
    lines.forEach((contours, i) => { for (const c of contours) for (const [u, v] of c) { m = Math.min(m, u, v, this.w - u, this.h - v); for (let j = 0; j < lines.length; j++) if (j !== i && apart(box[j], u, v) < m) m = Math.min(m, near(lines[j], u, v)); } });
    return Number.isFinite(m) ? m : null;
  }

  /** WCAG contrast of the remembered lettering against the ground around it, on the pixels as they are now; `null` without lettering. */
  contrast() {
    if (!this.marks) return null;
    let worst = Infinity;
    for (const contours of this.marks) {
      const m = new Sheet(this.w, this.h, this.ppm); m.fill(contours, '#FFFFFF');
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const c of contours) for (const [u, v] of c) { x0 = Math.min(x0, u); x1 = Math.max(x1, u); y0 = Math.min(y0, v); y1 = Math.max(y1, v); }
      if (!(x1 > x0)) continue;
      const kx = this.W / this.w, ky = this.H / this.h, a = Math.max(0, Math.floor(x0 * kx)), b = Math.min(this.W - 1, Math.ceil(x1 * kx)), c = Math.max(0, Math.floor(y0 * ky)), d = Math.min(this.H - 1, Math.ceil(y1 * ky)), sum = [0, 0], n = [0, 0];
      for (let y = c; y <= d; y++) for (let x = a; x <= b; x++) { const i = (y * this.W + x) * 4, cover = m.data[i + 3]; if (cover > 40 && cover < 215) continue; const k = cover >= 215 ? 1 : 0, f = this.data[i + 3] / 255; if (k === 0 && f < 0.5) continue; sum[k] += luminance(this.data[i], this.data[i + 1], this.data[i + 2]) * (k ? f : 1); n[k]++; }
      if (!n[1] || !n[0]) continue;
      const p = sum[0] / n[0], q = sum[1] / n[1]; worst = Math.min(worst, (Math.max(p, q) + 0.05) / (Math.min(p, q) + 0.05));
    }
    return Number.isFinite(worst) ? worst : null;
  }

  line(points, width, colour, opts) { return this.fill(strokePath(points, width), colour, opts); }

  // Ageing. Every one is a pure function of position and seed.

  /** Sun bleaching: colour drifts to a chalky tone, more towards the top. */
  bleach(amount, seed = 1, to = '#D8CFBD') {
    const t = rgb(to);
    return this.adjust((u, v, c) => {
      const a = amount * (0.72 + 0.4 * (1 - v / this.h)) * (0.75 + 0.5 * noise(u * 2.2, v * 2.2, seed));
      return [mix(c[0], t[0], a), mix(c[1], t[1], a), mix(c[2], t[2], a)];
    });
  }

  /** Soot and rain dirt: gathers at the foot and runs in thin vertical lines from the top. */
  dirt(amount, seed = 1, colour = '#3A322A') {
    const d = rgb(colour);
    return this.adjust((u, v, c) => {
      const run = step(0.62, 0.95, noise(u * 13, v * 0.7, seed)) * (1 - 0.6 * (v / this.h));
      const foot = step(0.55, 1, v / this.h) * (0.4 + 0.6 * noise(u * 5, v * 5, seed + 3));
      const a = clamp01(amount * (0.55 * run + 0.6 * foot + 0.25 * fbm(u * 6, v * 6, seed + 5)));
      return [mix(c[0], d[0], a), mix(c[1], d[1], a), mix(c[2], d[2], a)];
    });
  }

  /** Paint flaking to an undercoat, mostly from the edges. */
  flake(amount, under, seed = 1, size = 0.05) {
    const p = rgb(under);
    return this.adjust((u, v, c) => {
      const e = Math.min(u, this.w - u, v, this.h - v);
      const n = fbm(u / size, v / size, seed) + 0.34 * Math.exp(-e / 0.035);
      const a = step(1 - amount, 1 - amount + 0.05, n);
      const rim = step(1 - amount - 0.05, 1 - amount, n) * (1 - a) * 0.22;
      return a + rim > 0.01 ? [mix(c[0], p[0], a) * (1 - rim), mix(c[1], p[1], a) * (1 - rim), mix(c[2], p[2], a) * (1 - rim)] : null;
    });
  }

  /** Rust weeping below fixings at the given points. */
  rust(points, length = 0.12, seed = 1, strength = 0.8) {
    const c = rgb('#7A3E1E');
    return this.adjust((u, v, k) => {
      let a = 0;
      points.forEach(([x, y], i) => {
        const dv = v - y, w = 0.006 + 0.012 * noise(v * 30, i, seed);
        if (dv > -0.012 && dv < length) a = Math.max(a, Math.exp(-(((u - x) / w) ** 2)) * (1 - Math.max(0, dv) / length));
      });
      a *= strength;
      return a > 0.01 ? [mix(k[0], c[0], a), mix(k[1], c[1], a), mix(k[2], c[2], a)] : null;
    });
  }

  crack(points, width = 0.004, colour = '#1E1A17', seed = 1) {
    const r = stream(seed), out = [points[0]];
    for (let i = 1; i < points.length; i++) {
      const [ax, ay] = points[i - 1], [bx, by] = points[i], n = 5;
      for (let k = 1; k <= n; k++) out.push([mix(ax, bx, k / n) + (k < n ? r.range(-0.016, 0.016) : 0), mix(ay, by, k / n) + (k < n ? r.range(-0.016, 0.016) : 0)]);
    }
    return this.line(out, width, colour, { alpha: 0.85 });
  }
}
