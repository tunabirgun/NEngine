/**
 * NEngine Core Frame-Pure Math, Deterministic Hashing, FNV-1a Digests & OKLab Blending
 */

import {
  linearToOklab,
  oklabToLinear,
  hexToLinear,
  linearToSrgbChannel,
} from '../themes/index.js';

export const pi = Math.PI;
export const tau = Math.PI * 2;
export const sin = Math.sin;
export const cos = Math.cos;
export const DEG = Math.PI / 180;

export { linearToOklab, oklabToLinear, hexToLinear };

export function clamp(x, a = 0, b = 1) {
  return Math.max(a, Math.min(b, x));
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

// Smoothstep window.
export function ease(a, b, t) {
  const u = clamp((t - a) / (b - a));
  return u * u * (3 - 2 * u);
}

// Minimum-jerk step: zero velocity and acceleration at both ends.
export function glide(a, b, t) {
  const u = clamp((t - a) / (b - a));
  return u * u * u * (10 - 15 * u + 6 * u * u);
}

// Plateau: ramps over [a, a + r], holds, ramps down over [b - r, b].
export function held(a, b, r, t) {
  return glide(a, a + r, t) * (1 - glide(b - r, b, t));
}

// Raised-cosine ease, zero slope at both ends.
export function cosEase(u) {
  return 0.5 - 0.5 * Math.cos(pi * clamp(u));
}

// CSS cubic-bezier(x1, y1, x2, y2) evaluated at progress u.
export function cubicBezier(u, [x1, y1, x2, y2]) {
  const x = clamp(u);
  if (x <= 0 || x >= 1) return x;
  const bez = (t, p1, p2) => {
    const m = 1 - t;
    return 3 * m * m * t * p1 + 3 * m * t * t * p2 + t * t * t;
  };
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 40; i++) {
    const mid = 0.5 * (lo + hi);
    if (bez(mid, x1, x2) < x) lo = mid;
    else hi = mid;
  }
  return bez(0.5 * (lo + hi), y1, y2);
}

// Weighted editorial glide curve: cubic-bezier(0.45, 0, 0.15, 1).
export const WEIGHTED_GLIDE = Object.freeze([0.45, 0.0, 0.15, 1.0]);

export function weightedGlide(frame, start, duration, curve = WEIGHTED_GLIDE) {
  if (!(duration > 0)) return frame >= start ? 1 : 0;
  return cubicBezier((frame - start) / duration, curve);
}

export function wrapAngle(rad) {
  let x = (rad + pi) % tau;
  if (x < 0) x += tau;
  return x - pi;
}

export function lerpAngle(a, b, u) {
  return a + wrapAngle(b - a) * u;
}

// Deterministic integer lattice hash in [0, 1].
export function hash2(x, y, seed = 1729) {
  let h = (x * 374761393 + y * 668265263 + seed * 1442695041) | 0;
  h = ((h ^ (h >>> 13)) * 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

// Tileable smooth value noise on a freqX x freqY lattice, u and v in [0, 1].
export function smoothNoise2(u, v, freqX, freqY, seed = 1729) {
  const fx = u * freqX;
  const fy = v * freqY;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);
  const wx = (i) => ((i % freqX) + freqX) % freqX;
  const wy = (j) => ((j % freqY) + freqY) % freqY;
  const n00 = hash2(wx(x0), wy(y0), seed);
  const n10 = hash2(wx(x0 + 1), wy(y0), seed);
  const n01 = hash2(wx(x0), wy(y0 + 1), seed);
  const n11 = hash2(wx(x0 + 1), wy(y0 + 1), seed);
  return lerp(lerp(n00, n10, sx), lerp(n01, n11, sx), sy);
}

// Seed (string or number) plus salt to uint32.
export function hashSeed(seed, salt = 0) {
  let h = (2166136261 ^ (salt | 0)) >>> 0;
  const text = typeof seed === 'string' ? seed : String(Math.round((Number(seed) || 0) * 10007));
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  h = (h + 0x9e3779b9) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

export function hash01(seed, salt = 0) {
  return hashSeed(seed, salt) / 4294967296;
}

// Numerical Recipes LCG; seed 1729 drives deterministic shuffled seek verification.
export function lcg(seed = 1729) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

export function shuffled(items, seed = 1729) {
  const out = items.slice();
  const next = lcg(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

/**
 * Streaming 64-bit FNV-1a over the IEEE-754 bytes of every mixed float64
 * (offset basis 0xcbf29ce484222325, prime 0x100000001b3).
 *
 * The 64-bit state lives in two uint32 halves; -0 is folded onto +0 and
 * nothing else is rounded, so equal digests mean bit-identical state.
 */
export function createDigest() {
  let hi = 0xcbf29ce4;
  let lo = 0x84222325;
  const f64 = new Float64Array(1);
  const bytes = new Uint8Array(f64.buffer);

  const step = (byte) => {
    lo = (lo ^ byte) >>> 0;
    const t0 = (lo & 0xffff) * 0x1b3;
    const t1 = (lo >>> 16) * 0x1b3 + (t0 >>> 16);
    hi = (Math.imul(hi, 0x1b3) + (t1 >>> 16) + ((lo << 8) >>> 0)) >>> 0;
    lo = (((t1 & 0xffff) << 16) | (t0 & 0xffff)) >>> 0;
  };

  return {
    reset() {
      hi = 0xcbf29ce4;
      lo = 0x84222325;
    },
    mix(value) {
      f64[0] = value === 0 ? 0 : value;
      for (let i = 0; i < 8; i++) step(bytes[i]);
    },
    mixArray(arr, stride = 1) {
      for (let i = 0; i < arr.length; i += stride) {
        f64[0] = arr[i] === 0 ? 0 : arr[i];
        for (let b = 0; b < 8; b++) step(bytes[b]);
      }
    },
    mixBytes(text) {
      const s = String(text);
      for (let i = 0; i < s.length; i++) step(s.charCodeAt(i) & 0xff);
    },
    parts() {
      return [hi >>> 0, lo >>> 0];
    },
    hex() {
      return (hi >>> 0).toString(16).padStart(8, '0') + (lo >>> 0).toString(16).padStart(8, '0');
    },
  };
}

// Linear-RGB triples blended through OKLab so crossfades preserve perceived luminance and hue.
export function mixOklab(a, b, t) {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const A = linearToOklab(a);
  const B = linearToOklab(b);
  const out = oklabToLinear([
    lerp(A[0], B[0], t),
    lerp(A[1], B[1], t),
    lerp(A[2], B[2], t),
  ]);
  return [Math.max(0, out[0]), Math.max(0, out[1]), Math.max(0, out[2])];
}

export function linearToSrgb8(rgb) {
  return [
    Math.round(clamp(linearToSrgbChannel(rgb[0])) * 255),
    Math.round(clamp(linearToSrgbChannel(rgb[1])) * 255),
    Math.round(clamp(linearToSrgbChannel(rgb[2])) * 255),
  ];
}
