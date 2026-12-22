/**
 * NEngine Articulated Hand Mesh — One Seamless Carved Surface per Hand
 *
 * The rest surface is a single closed two-manifold: a palm tube whose distal rim splits
 * into four finger tubes that share their web vertices, with the thumb grown out of an
 * opening on the radial side. The palm form comes from a smooth union of round cones
 * sampled once per process; every hand then deforms shared rest data on the CPU.
 *
 * Each hinge rotates vertices about the joint centre by a share that rises smoothly along
 * the digit. Distance to the joint is preserved, so knuckles keep their volume and the
 * palmar side folds without opening a seam at any angle inside the range of motion.
 */

import * as T from '../core/three.js';
import { clamp, lerp, DEG } from '../core/math.js';
import {
  HAND_SKELETON as S,
  HAND_JOINT_COUNT,
  ABDUCTION_SIGN,
  createHandJoints,
  createHandFrame,
  fingerRay,
  fingertipPad,
  palmDistance,
  readHandShape,
  roundCone,
  smoothMin,
  solveHandFrame,
  thumbFrame,
} from './hand_model.js';

const COLS = 6; // dorsal columns per finger
const TOP = 4 * COLS;
const RIM = 2 * (TOP + 1) + 2; // palm ring vertices
const DIGIT = 2 * COLS + 4; // digit ring vertices
const ROWS = [-0.016, 0.000, 0.0105, 0.0205, 0.0305, 0.0405, 0.0500, 0.0570, 0.0645, 0.0715, 0.0780, 0.0840];
const HOLE = 2; // first palm row of the thumb opening
const SPAN = COLS / 2 + 1; // rows and columns covered by the opening
const smooth = (u) => { const t = clamp(u); return t * t * (3 - 2 * t); };

// ── Bind pose ────────────────────────────────────────────────────────────────

// The surface is carved with the fingers spread, which leaves room for a rounded web
// between them; closing the hand then folds that web instead of stretching it.
const BIND = [12, 0, 10, 15].map((a, f) => ABDUCTION_SIGN[f] * a * DEG);
const BIND_RAY = BIND.map((phi, f) => {
  const Q = fingerRay(f), c = Math.cos(phi), s = Math.sin(phi);
  return Float64Array.of(
    Q[0] * c - Q[6] * s, Q[1] * c - Q[7] * s, Q[2] * c - Q[8] * s, Q[3], Q[4], Q[5],
    Q[0] * s + Q[6] * c, Q[1] * s + Q[7] * c, Q[2] * s + Q[8] * c,
  );
});
const THUMB_RAY = thumbFrame(20 * DEG, 17 * DEG, new Float64Array(9)); // middle of its working range
// The thumb leaves the palm along a slanted cut, `CUT` radians off the finger direction.
const CUT = 7.5 * DEG;
const CUT_LEAN = (() => {
  const n = [Math.cos(CUT), 0, -Math.sin(CUT)], along = (k) => n[0] * THUMB_RAY[k] + n[1] * THUMB_RAY[k + 1] + n[2] * THUMB_RAY[k + 2];
  const l = Math.hypot(along(0), along(3));
  return [along(0) / l, along(3) / l];
})();
const lean = (D, c, s) => D.tilt * (CUT_LEAN[0] * c + CUT_LEAN[1] * s);
const DIGITS = [
  { o: S.thumb.cmc, R: THUMB_RAY, ...S.thumb, solid: 0.0350, tilt: 0.0080, ease: 0.22, pip: 0.0104, dip: 0.0104 },
  ...S.fingers.map((F, f) => ({
    o: F.mcp, R: BIND_RAY[f], lengths: F.lengths, width: F.width, depth: F.depth,
    solid: Math.min(0.0222, F.lengths[0] - 0.55 * F.lengths[1] - 0.0008), tilt: 0, ease: 0.6, pip: 0.55 * F.lengths[1], dip: 0.42 * F.lengths[1],
  })),
];
const toLocal = (D, p) => [0, 3, 6].map((k) => (p[0] - D.o[0]) * D.R[k] + (p[1] - D.o[1]) * D.R[k + 1] + (p[2] - D.o[2]) * D.R[k + 2]);
const toHand = (D, q) => [0, 1, 2].map((i) => D.o[i] + D.R[i] * q[0] + D.R[3 + i] * q[1] + D.R[6 + i] * q[2]);

// ── Carved form ──────────────────────────────────────────────────────────────

function profile(table, lengths, s) {
  if (s <= lengths[0]) return lerp(table[0], table[1], smooth(s / lengths[0]));
  if (s <= lengths[0] + lengths[1]) return lerp(table[1], table[2], smooth((s - lengths[0]) / lengths[1]));
  return lerp(table[2], table[3], (s - lengths[0] - lengths[1]) / lengths[2]);
}

// Distance to an elliptical digit whose section follows the width and depth profiles.
function digitField(D, q) {
  const s = Math.max(0, q[2]), a = profile(D.width, D.lengths, s), b = profile(D.depth, D.lengths, s);
  return (Math.hypot(q[0] / a, q[1] / b, Math.min(0, q[2]) / a) - 1) * Math.min(a, b);
}

// Distance beyond the MCP at which the web meets the radial and ulnar side of each finger.
const WEB = [[0.0120, 0.0170], [0.0160, 0.0160], [0.0172, 0.0140], [0.0160, 0.0095]];

const WEB_CONES = [0, 1, 2].map((f) => [
  ...toHand(DIGITS[f + 1], [0, -0.0008, WEB[f][1] - 0.0070]), 0.0050,
  ...toHand(DIGITS[f + 2], [0, -0.0008, WEB[f + 1][0] - 0.0070]), 0.0050,
]);
// Skin fold between the thumb and the index ray.
const THUMB_WEB = [...toHand(DIGITS[0], [0, 0, 0.0270]), 0.0066, 0.0225, -0.0036, 0.0640, 0.0066];

function palmField(p) {
  const palm = palmDistance(...p);
  if (p[2] < 0.056) return palm; // the finger roots cannot reach this far back
  let f = digitField(DIGITS[1], toLocal(DIGITS[1], p));
  for (let n = 2; n < 5; n++) f = smoothMin(f, digitField(DIGITS[n], toLocal(DIGITS[n], p)), 0.004);
  for (const w of WEB_CONES) f = smoothMin(f, roundCone(...p, w), 0.0095);
  return smoothMin(palm, f, 0.006);
}

const handField = (p) =>
  smoothMin(smoothMin(palmField(p), roundCone(...p, THUMB_WEB), 0.014), digitField(DIGITS[0], toLocal(DIGITS[0], p)), 0.010);

// Root vertices ease from the merged form into the exact digit section.
function rootField(D, p) {
  const q = toLocal(D, p), l = Math.hypot(q[0], q[1]) || 1, at = D.solid - lean(D, q[0] / l, q[1] / l), w = smooth((q[2] - at * D.ease) / (at * (0.97 - D.ease)));
  return w >= 1 ? digitField(D, q) : lerp(handField(p), digitField(D, q), w);
}

// First surface point from `from` toward `to`, or null when the ray passes through a gap.
function castTo(field, from, to) {
  const d = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
  const L = Math.hypot(...d);
  let t = 0;
  for (let n = 0; n < 80 && t < L; n++) {
    const p = [from[0] + (d[0] * t) / L, from[1] + (d[1] * t) / L, from[2] + (d[2] * t) / L];
    const f = field(p);
    if (f < 1e-6) return p;
    t += Math.max(f * 0.8, 2e-6);
  }
  return null;
}

const RING_COS = [], RING_SIN = [];
for (let n = 0; n < DIGIT; n++) {
  RING_COS.push(Math.cos((n * 2 * Math.PI) / DIGIT));
  RING_SIN.push(Math.sin((n * 2 * Math.PI) / DIGIT));
}
const wrap = (n, m) => ((n % m) + m) % m;

let REST = null;

/** Builds the shared rest surface, skin weights and both index buffers once per process. */
function restHand() {
  if (REST) return REST;
  const V = []; // { p, kind: 'palm' | 'root' | 'digit', digit, local }
  const add = (p, data) => V.push({ p, ...data }) - 1;
  const quads = [], tris = [];

  // Palm grid. Ring order: radial edge, dorsal columns, ulnar edge, palmar columns back.
  const onRay = (f, s, x) => toHand(DIGITS[f + 1], [x, 0, s]);
  const rim = [];
  for (let j = 0; j <= TOP; j++) {
    const f = Math.min(3, Math.floor(j / COLS)), c = j - COLS * f, w = S.fingers[f].width[0];
    if (c === 0 && f > 0) {
      const e = onRay(f - 1, WEB[f - 1][1], -w), g = onRay(f, WEB[f][0], w);
      rim.push(e.map((v, i) => (v + g[i]) / 2));
    } else {
      rim.push(onRay(f, lerp(WEB[f][0], WEB[f][1], c / COLS), w * Math.cos(((c + 1) * Math.PI) / (COLS + 2))));
    }
  }
  const lateral = rim.map((p) => ((p[0] - rim[TOP][0]) / (rim[0][0] - rim[TOP][0])) * 2 - 1);
  const rows = ROWS.length + 1, grid = [];
  for (let r = 0; r < rows; r++) {
    const last = r === rows - 1, t = last ? 1 : (ROWS[r] - ROWS[0]) / (0.0962 - ROWS[0]);
    const place = (j) => {
      if (last) return [rim[j][0], rim[j][2]];
      const z = lerp(ROWS[r], ROWS[0] + (rim[j][2] - ROWS[0]) * t, smooth(t * 1.15));
      const right = castTo(palmField, [0.09, -0.0015, z], [0, -0.0015, z]), left = castTo(palmField, [-0.09, -0.0015, z], [0, -0.0015, z]);
      const mid = (right[0] + left[0]) / 2, half = (right[0] - left[0]) / 2;
      const even = Math.sin(((TOP / 2 - j) / (TOP / 2)) * (Math.PI / 2) * 0.86) / Math.sin((Math.PI / 2) * 0.86);
      return [mid + half * 0.9 * lerp(even, lateral[j], smooth((t - 0.35) / 0.55)), z];
    };
    const face = (j, dir) => {
      const [x, z] = place(j), hit = castTo(palmField, [x, 0.05 * dir, z], [x, rim[j][1], z]);
      return add(hit || [x, rim[j][1] + 0.0012 * dir, z], { kind: 'palm' });
    };
    const edge = (sign, j) => {
      const z = place(j)[1], y = last ? rim[j][1] : -0.0015;
      return add(castTo(palmField, [0.09 * sign, y, z], [0, y, z]), { kind: 'palm' });
    };
    const ring = new Array(RIM);
    ring[0] = edge(1, 0);
    for (let j = 0; j <= TOP; j++) { ring[1 + j] = face(j, 1); ring[RIM - 1 - j] = face(j, -1); }
    ring[TOP + 2] = edge(-1, TOP);
    grid.push(ring);
  }
  const inHole = (r, n) => r >= HOLE && r < HOLE + SPAN && (n === 0 || n > RIM - SPAN);
  for (let r = 0; r < rows - 1; r++) {
    for (let n = 0; n < RIM; n++) {
      if (inHole(r, n)) continue;
      const n1 = (n + 1) % RIM;
      quads.push([grid[r][n], grid[r][n1], grid[r + 1][n1], grid[r + 1][n]]);
    }
  }
  const base = add([0, -0.001, ROWS[0] - 0.004], { kind: 'palm' });
  for (let n = 0; n < RIM; n++) tris.push([base, grid[0][(n + 1) % RIM], grid[0][n]]);

  // Digit tube: two easing rings above `first`, exact rings from `solid` on, a rounded tip.
  const tube = (first, digit) => {
    const D = DIGITS[digit], [l1, l2, l3] = D.lengths, end = l1 + l2 + l3, dome = l3 * 0.5;
    let prev = first;
    const join = (ring) => {
      for (let n = 0; n < DIGIT; n++) quads.push([prev[n], prev[(n + 1) % DIGIT], ring[(n + 1) % DIGIT], ring[n]]);
      prev = ring;
    };
    const point = (n, s, k, lift) => [k * profile(D.width, D.lengths, s) * RING_COS[n], k * profile(D.depth, D.lengths, s) * RING_SIN[n] + lift, s];
    const start = first.map((v) => toLocal(D, V[v].p));
    const mean = start.reduce((a, q) => a + q[2], 0) / DIGIT, free = Math.max(1, Math.round((D.solid - mean) / 0.0032));
    const back = (n) => lean(D, RING_COS[n], RING_SIN[n]);
    for (let k = 1; k < free; k++) {
      const u = k / free;
      join(start.map((q, n) => add(toHand(D, point(n, lerp(q[2], D.solid - back(n), u), 1, 0).map((v, i) => (i < 2 ? lerp(q[i], v, Math.min(1, u * 1.6)) : v))), { kind: 'root', digit })));
    }
    // A tilted digit keeps its rings slanted until the end of the first joint.
    const level = l1 + D.pip;
    const exact = (s, k, lift) => join(start.map((q, n) => {
      const local = point(n, s - back(n) * clamp((level - s) / (level - D.solid)), k, lift);
      return add(toHand(D, local), { kind: 'digit', digit, local });
    }));
    let at = D.solid;
    exact(at, 1, 0);
    const station = (s, gap) => { if (s - at > gap) { exact(s, 1, 0); at = s; } };
    if (D.tilt) for (const u of [0.19, 0.38, 0.57, 0.78, 1]) station(lerp(D.solid, level, u), 0);
    station((D.solid + l1 - D.pip) / 2, 0.0035);
    for (const k of [-1, -0.64, -0.32, 0, 0.32, 0.64, 1]) station(l1 + k * D.pip, 0.0012);
    for (const k of [-1, -0.5, 0, 0.5, 1]) station(l1 + l2 + k * D.dip, 0.0009);
    station(end - dome, 0.0025);
    for (const q of [0.36, 0.64, 0.84, 0.96]) exact(end - dome * (1 - q), Math.sqrt(1 - q ** 2.2), -0.0007 * q);
    const tip = [0, -0.0008, end], pole = add(toHand(D, tip), { kind: 'digit', digit, local: tip });
    for (let n = 0; n < DIGIT; n++) tris.push([prev[n], prev[(n + 1) % DIGIT], pole]);
  };

  // Fingers: the first ring reuses rim vertices, so neighbours share every web edge.
  const top = grid[rows - 1], web = [top[0]];
  for (let f = 1; f < 4; f++) {
    const t = V[top[1 + COLS * f]].p, b = V[top[RIM - 1 - COLS * f]].p;
    web.push(add(t.map((v, i) => (v + b[i]) / 2 + (i === 2 ? 0.001 : 0)), { kind: 'palm' }));
  }
  web.push(top[TOP + 2]);
  for (let f = 0; f < 4; f++) {
    const first = [web[f]];
    for (let c = 0; c <= COLS; c++) first.push(top[1 + COLS * f + c]);
    first.push(web[f + 1]);
    for (let c = COLS; c >= 0; c--) first.push(top[RIM - 1 - (COLS * f + c)]);
    tube(first, f + 1);
  }

  // Thumb: the border of the opening moves onto a slanted cut through the thumb root, then
  // turns to line up with the digit sections.
  const at = (r, n) => grid[HOLE + r][wrap(n, RIM)];
  const loop = [];
  for (let k = 0; k < SPAN; k++) loop.push(at(0, 1 - k));
  for (let k = 0; k < SPAN; k++) loop.push(at(k, 1 - SPAN));
  for (let k = 0; k < SPAN; k++) loop.push(at(SPAN, 1 - SPAN + k));
  for (let k = 0; k < SPAN; k++) loop.push(at(SPAN - k, 1));
  const cut = toHand(DIGITS[0], [0, 0, 0.0180]);
  const ringPoint = (angle) => {
    const u = Math.cos(angle), d = [Math.sin(CUT) * u, Math.sin(angle), Math.cos(CUT) * u];
    let lo = 0, hi = 0.004;
    const along = (t) => cut.map((v, i) => v + d[i] * t);
    while (handField(along(hi)) < 0 && hi < 0.05) { lo = hi; hi += 0.001; }
    for (let n = 0; n < 24; n++) { const t = (lo + hi) / 2; if (handField(along(t)) < 0) lo = t; else hi = t; }
    return along(hi);
  };
  const cutRing = RING_COS.map((_, n) => ringPoint((n * 2 * Math.PI) / DIGIT));
  const gap2 = (p, q) => (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2;
  // Best rotation and direction for laying `count` ring slots over the points of `ids`.
  const align = (ids, target) => {
    let best = null;
    for (const dir of [1, -1]) {
      for (let o = 0; o < DIGIT; o++) {
        let e = 0;
        for (let n = 0; n < DIGIT; n++) e += gap2(V[ids[n]].p, target[wrap(o + dir * n, DIGIT)]);
        if (!best || e < best.e) best = { e, slot: (n) => wrap(o + dir * n, DIGIT) };
      }
    }
    return best.slot;
  };
  const onCut = align(loop, cutRing);
  loop.forEach((v, n) => { V[v].p = cutRing[onCut(n)]; });
  const onDigit = align(loop, RING_COS.map((c, n) => toHand(DIGITS[0], [0.012 * c, 0.012 * RING_SIN[n], 0.0215])));
  const seat = new Array(DIGIT);
  loop.forEach((v, n) => { seat[onDigit(n)] = v; });
  tube(seat, 0);

  // Vertices inside the thumb opening are unused; drop them.
  for (const [a, b, c, d] of quads) tris.push([a, b, c], [a, c, d]);
  const used = new Map();
  for (const t of tris) for (const v of t) if (!used.has(v)) used.set(v, used.size);
  const verts = [...used.keys()].map((v) => V[v]);
  const index = tris.map((t) => t.map((v) => used.get(v)));
  const near = verts.map(() => new Set());
  for (const [a, b, c] of index) { near[a].add(b).add(c); near[b].add(a).add(c); near[c].add(a).add(b); }
  const links = near.map((s) => [...s]);
  const fixed = new Set([base, ...grid[0]].map((v) => used.get(v)));
  relax(verts, links, new Set([...fixed, ...loop.map((v) => used.get(v))]), 26);
  relax(verts, links, fixed, 8);
  REST = bindSkin(verts, index, skinWeights(verts, links, fixed));
  return REST;
}

// Tangential smoothing of palm and digit roots, projected back onto the carved form.
function relax(verts, links, fixed, passes) {
  const e = 2e-5, g = [0, 0, 0], q = [0, 0, 0];
  const free = verts.map((v, i) => i).filter((i) => verts[i].kind !== 'digit' && !fixed.has(i));
  const pull = (p, f, k) => {
    for (let i = 0; i < 3; i++) { q[0] = p[0]; q[1] = p[1]; q[2] = p[2]; q[i] += e; g[i] = (f(q) - k) / e; }
    return Math.hypot(...g) || 1;
  };
  for (let pass = 0; pass < passes; pass++) {
    const next = free.map((i) => {
      const v = verts[i], f = v.kind === 'root' ? (p) => rootField(DIGITS[v.digit], p) : handField;
      const d = [0, 0, 0];
      for (const k of links[i]) for (let a = 0; a < 3; a++) d[a] += (verts[k].p[a] - v.p[a]) / links[i].length;
      const l = pull(v.p, f, f(v.p));
      const n = (d[0] * g[0] + d[1] * g[1] + d[2] * g[2]) / (l * l);
      const p = v.p.map((x, a) => x + 0.5 * (d[a] - n * g[a]));
      const step = clamp(f(p) / l, -0.004, 0.004);
      return p.map((x, a) => x - (step * g[a]) / l);
    });
    free.forEach((i, n) => { verts[i].p = next[n]; });
  }
}

/**
 * Skin weights as harmonic fields over the surface: one per finger, one for the thumb and
 * one for the palm arch, held at the digits and at the still part of the palm.
 */
function skinWeights(verts, links, fixed) {
  const fields = [0, 1, 2, 3, 4, 5].map(() => new Float64Array(verts.length));
  const held = fields.map(() => new Uint8Array(verts.length));
  verts.forEach((v, i) => {
    const [x, , z] = v.p, hold = (k, w) => { held[k][i] = 1; fields[k][i] = w; };
    if (v.kind === 'digit') {
      for (let k = 0; k < 5; k++) hold(k, v.digit === k ? 1 : 0);
      hold(5, v.digit === 0 ? 0 : S.arch.share[v.digit - 1]);
      return;
    }
    const reach = Math.max(...DIGITS.slice(1).map((D) => { const q = toLocal(D, v.p); return Math.abs(q[0]) < 0.012 ? q[2] : -1; }));
    if (fixed.has(i) || reach < -0.014) for (let k = 1; k < 5; k++) hold(k, 0);
    if (fixed.has(i) || x < -0.006 || z > 0.071) hold(0, 0);
    if (fixed.has(i) || z < S.arch.z) hold(5, 0);
  });
  fields.forEach((w, k) => {
    const free = verts.map((v, i) => i).filter((i) => !held[k][i]);
    for (let pass = 0; pass < 260; pass++) {
      for (const i of free) {
        let sum = 0;
        for (const n of links[i]) sum += w[n];
        w[i] += 1.5 * (sum / links[i].length - w[i]);
      }
    }
    if (k < 5) for (const i of free) w[i] = smooth(w[i]);
  });
  return fields;
}

const rise = (s, z) => smooth((s + z) / (2 * z));

function bindSkin(verts, tris, W) {
  const rank = (v) => (v.kind === 'digit' ? 1 + v.digit : 0);
  const order = verts.map((v, i) => i).sort((a, b) => rank(verts[a]) - rank(verts[b]) || a - b);
  const slot = new Array(verts.length);
  order.forEach((v, i) => { slot[v] = i; });
  const palm = [], digits = [[], [], [], [], []];
  for (const old of order) {
    const v = verts[old];
    if (v.kind === 'digit') {
      const [x, y, s] = v.local, D = DIGITS[v.digit], [l1, l2] = D.lengths;
      digits[v.digit].push(x, y, s, rise(s - l1, D.pip), rise(s - l1 - l2, D.dip));
      continue;
    }
    const sum = W[1][old] + W[2][old] + W[3][old] + W[4][old];
    const along = toLocal(DIGITS[0], v.p)[2] - DIGITS[0].lengths[0];
    palm.push(...v.p, W[5][old], W[0][old], Math.min(1, sum), W[0][old] ** 2 * rise(along, DIGITS[0].pip));
    for (let f = 0; f < 4; f++) palm.push(...toLocal(DIGITS[f + 1], v.p), sum > 1e-6 ? W[f + 1][old] / sum : 0);
  }
  const right = new Uint16Array(tris.length * 3), left = new Uint16Array(tris.length * 3);
  let volume = 0;
  for (const [a, b, c] of tris) {
    const [A, B, C] = [verts[a].p, verts[b].p, verts[c].p];
    volume += A[0] * (B[1] * C[2] - B[2] * C[1]) + A[1] * (B[2] * C[0] - B[0] * C[2]) + A[2] * (B[0] * C[1] - B[1] * C[0]);
  }
  tris.forEach(([a, b, c], i) => {
    const t = volume > 0 ? [a, b, c] : [a, c, b];
    right.set([slot[t[0]], slot[t[1]], slot[t[2]]], i * 3);
    left.set([slot[t[0]], slot[t[2]], slot[t[1]]], i * 3);
  });
  return Object.freeze({
    count: verts.length,
    triangles: tris.length,
    palm: new Float64Array(palm),
    digits: digits.map((d) => new Float64Array(d)),
    right,
    left,
  });
}

const PALM_STRIDE = 23;
const DIGIT_STRIDE = 5;

// ── Deformation ──────────────────────────────────────────────────────────────

const _Rt = new Float64Array(9);
// Typed copies of the skeleton values read per vertex.
const ORIGIN = [S.thumb.cmc, ...S.fingers.map((d) => d.mcp)].map((p) => Float64Array.from(p));
const REACH = [S.thumb, ...S.fingers].map((d) => Float64Array.of(d.lengths[0], d.lengths[0] + d.lengths[1]));
const TURN = Float64Array.from(ABDUCTION_SIGN);
const SPLAY = Float64Array.from(BIND);
const SHARE = Float64Array.from(S.arch.share);
const _axis = new Float64Array(4);
const _arch = new Float64Array(8);

// Axis and angle of the thumb metacarpal relative to rest.
function thumbSwing(joints) {
  thumbFrame(joints[0], joints[1], _Rt);
  // Trace and skew part of Rt * bind^T, summed column by column.
  let trace = 0, x = 0, y = 0, z = 0;
  for (let k = 0; k < 9; k += 3) {
    const a = _Rt[k], b = _Rt[k + 1], c = _Rt[k + 2], p = THUMB_RAY[k], q = THUMB_RAY[k + 1], r = THUMB_RAY[k + 2];
    trace += a * p + b * q + c * r;
    x += c * q - b * r;
    y += a * r - c * p;
    z += b * p - a * q;
  }
  const angle = Math.acos(Math.max(-1, Math.min(1, (trace - 1) / 2)));
  const l = Math.sqrt(x * x + y * y + z * z);
  _axis[0] = l > 1e-9 ? x / l : 0;
  _axis[1] = l > 1e-9 ? y / l : 0;
  _axis[2] = l > 1e-9 ? z / l : 1;
  _axis[3] = l > 1e-9 ? angle : 0;
}

/** Writes deformed positions for `joints` into `arr`; `mirror` is 1 (right) or -1 (left). */
export function deformHand(rest, joints, arr, mirror) {
  let o = 0;
  thumbSwing(joints);
  const T0 = ORIGIN[0], thumbReach = REACH[0][0], kx = _axis[0], ky = _axis[1], kz = _axis[2];
  const A = S.arch, bend = joints[HAND_JOINT_COUNT - 1];
  for (let f = 0; f < 4; f++) {
    _arch[f * 2] = Math.cos(bend * SHARE[f]);
    _arch[f * 2 + 1] = Math.sin(bend * SHARE[f]);
  }

  const P = rest.palm;
  for (let i = 0; i < P.length; i += PALM_STRIDE) {
    const px = P[i], py = P[i + 1], pz = P[i + 2];
    let x = px, y = py, z = pz;
    const w = P[i + 5];
    for (let f = 0; w !== 0 && f < 4; f++) {
      const k = i + 7 + f * 4, near = P[k + 3];
      if (near === 0) continue;
      const F = ORIGIN[f + 1], R = BIND_RAY[f], J = 4 + f * 4;
      const t = w * joints[J], a = w * (TURN[f] * joints[J + 1] - SPLAY[f]);
      const st = Math.sin(t), ct = Math.cos(t), sa = Math.sin(a), ca = Math.cos(a);
      const qy = P[k + 1] * ct - P[k + 2] * st, qs = P[k + 1] * st + P[k + 2] * ct;
      const qx = P[k] * ca + qs * sa, qz = qs * ca - P[k] * sa;
      x += near * (F[0] + R[0] * qx + R[3] * qy + R[6] * qz - px);
      y += near * (F[1] + R[1] * qx + R[4] * qy + R[7] * qz - py);
      z += near * (F[2] + R[2] * qx + R[5] * qy + R[8] * qz - pz);
    }
    if (P[i + 3] !== 0 && bend !== 0) {
      const a = bend * P[i + 3], c = Math.cos(a), s = Math.sin(a), dy = y - A.y, dz = z - A.z;
      y = A.y + dy * c - dz * s;
      z = A.z + dy * s + dz * c;
    }
    if (P[i + 4] !== 0) {
      const a = _axis[3] * P[i + 4], c = Math.cos(a), s = Math.sin(a);
      let dx = px - T0[0], dy = py - T0[1], dz = pz - T0[2];
      if (P[i + 6] !== 0) {
        // Skin near the thumb MCP already takes part of that joint's bend.
        const R = THUMB_RAY, b = P[i + 6] * joints[2], sn = Math.sin(b), cs = Math.cos(b);
        const v = dx * R[3] + dy * R[4] + dz * R[5], u = dx * R[6] + dy * R[7] + dz * R[8] - thumbReach;
        const ev = v * (cs - 1) - u * sn, eu = v * sn + u * (cs - 1);
        const ex = R[3] * ev + R[6] * eu, ey = R[4] * ev + R[7] * eu, ez = R[5] * ev + R[8] * eu;
        dx += ex; dy += ey; dz += ez;
        x += ex; y += ey; z += ez;
      }
      const g = (kx * dx + ky * dy + kz * dz) * (1 - c);
      x += dx * (c - 1) + (ky * dz - kz * dy) * s + kx * g;
      y += dy * (c - 1) + (kz * dx - kx * dz) * s + ky * g;
      z += dz * (c - 1) + (kx * dy - ky * dx) * s + kz * g;
    }
    arr[o++] = mirror * x; arr[o++] = y; arr[o++] = z;
  }

  for (let d = 0; d < 5; d++) {
    const Q = rest.digits[d], thumb = d === 0, f = d - 1;
    const J = d * 4;
    const t1 = thumb ? 0 : joints[J], a1 = thumb ? 0 : TURN[f] * joints[J + 1] - SPLAY[f];
    const t2 = joints[J + 2], t3 = joints[J + 3];
    const O = ORIGIN[d], R = thumb ? _Rt : BIND_RAY[f];
    const j2 = REACH[d][0], j3 = REACH[d][1];
    const sn1 = Math.sin(t1), cs1 = Math.cos(t1), sb = Math.sin(a1), cb = Math.cos(a1);
    for (let i = 0; i < Q.length; i += DIGIT_STRIDE) {
      let x = Q[i], y = Q[i + 1], s = Q[i + 2];
      const w2 = Q[i + 3], w3 = Q[i + 4];
      if (w3 !== 0) {
        const a = w3 * t3, sn = Math.sin(a), cs = Math.cos(a), u = s - j3;
        s = j3 + y * sn + u * cs; y = y * cs - u * sn;
      }
      if (w2 !== 0) {
        const a = w2 * t2, sn = Math.sin(a), cs = Math.cos(a), u = s - j2;
        s = j2 + y * sn + u * cs; y = y * cs - u * sn;
      }
      if (!thumb) {
        const u = y * sn1 + s * cs1;
        y = y * cs1 - s * sn1;
        s = u * cb - x * sb; x = x * cb + u * sb;
      }
      let gx = O[0] + R[0] * x + R[3] * y + R[6] * s, gy = O[1] + R[1] * x + R[4] * y + R[7] * s, gz = O[2] + R[2] * x + R[5] * y + R[8] * s;
      if (!thumb && bend !== 0) {
        const c = _arch[f * 2], sn = _arch[f * 2 + 1], dy = gy - A.y, dz = gz - A.z;
        gy = A.y + dy * c - dz * sn;
        gz = A.z + dy * sn + dz * c;
      }
      arr[o++] = mirror * gx; arr[o++] = gy; arr[o++] = gz;
    }
  }
}

// Area-weighted vertex normals without temporary vectors.
function shadeHand(pos, idx, nor) {
  nor.fill(0);
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    nor[a] += nx; nor[a + 1] += ny; nor[a + 2] += nz;
    nor[b] += nx; nor[b + 1] += ny; nor[b + 2] += nz;
    nor[c] += nx; nor[c + 1] += ny; nor[c + 2] += nz;
  }
  for (let i = 0; i < nor.length; i += 3) {
    const l = Math.sqrt(nor[i] * nor[i] + nor[i + 1] * nor[i + 1] + nor[i + 2] * nor[i + 2]) || 1;
    nor[i] /= l; nor[i + 1] /= l; nor[i + 2] /= l;
  }
}

// ── Skin material ────────────────────────────────────────────────────────────

// The stage lights bias shadow lookups 20 mm along the surface normal, which crosses the
// gaps between fingers and lights the wrong side of them. The articulated skin looks its
// shadows up a little nearer the light instead: it receives the shadow of the body and the
// room, and leaves the modelling between the fingers to diffuse shading.
const SHADOW_LIFT = /* glsl */ `
vec3 handShadowLift( mat4 m ) {
  vec3 w = vec3( m[ 0 ][ 3 ], m[ 1 ][ 3 ], m[ 2 ][ 3 ] );
  vec3 z = vec3( m[ 0 ][ 2 ], m[ 1 ][ 2 ], m[ 2 ][ 2 ] );
  return - 0.07 * normalize( dot( w, w ) > 1e-12 ? w : z );
}
`;
const SHADOW_CHUNK = T.ShaderChunk.shadowmap_vertex
  .replace('shadowWorldNormal * directionalLightShadows[ i ].shadowNormalBias', 'handShadowLift( directionalShadowMatrix[ i ] )')
  .replace('shadowWorldNormal * spotLightShadows[ i ].shadowNormalBias', 'handShadowLift( spotLightMatrix[ i ] )');
const liftShadows = (shader) => {
  shader.vertexShader = shader.vertexShader
    .replace('#include <shadowmap_pars_vertex>', `#include <shadowmap_pars_vertex>${SHADOW_LIFT}`)
    .replace('#include <shadowmap_vertex>', SHADOW_CHUNK);
};
const SKINS = new WeakMap();

function skinMaterial(material) {
  let skin = SKINS.get(material);
  if (!skin) {
    skin = material.clone();
    skin.onBeforeCompile = liftShadows;
    SKINS.set(material, skin);
  }
  return skin;
}

/**
 * Builds one articulated hand under the wrist anchor `end`. Mirrors the mitt rig contract:
 * `root`, `mitt` (the skin mesh), `side`, `shape`, `curl` and `setShape(value)`, and adds
 * `contact`, `joints`, `frame` and the fingertip queries.
 */
export function buildArticulatedHand(K, end, material, side, name, resolve) {
  const rest = restHand();
  const root = K.anchor(end, `${name}.hand`);
  root.userData.nxDynamic = true;
  const geo = new T.BufferGeometry();
  const position = new T.Float32BufferAttribute(new Float32Array(rest.count * 3), 3);
  const normal = new T.Float32BufferAttribute(new Float32Array(rest.count * 3), 3);
  geo.setAttribute('position', position);
  geo.setAttribute('normal', normal);
  geo.setAttribute('uv', new T.Float32BufferAttribute(new Float32Array(rest.count * 2), 2));
  geo.setIndex(new T.BufferAttribute(side < 0 ? rest.right : rest.left, 1));
  geo.boundingSphere = new T.Sphere(new T.Vector3(0, -0.02, 0.07), 0.13);
  const skin = K.solid(K.mesh(root, geo, skinMaterial(material)));
  skin.name = `${name}.skin`;
  skin.userData.nxDynamicGeometry = true;
  skin.userData.nxNoBake = true;
  skin.frustumCulled = false;

  const joints = createHandJoints(), next = createHandJoints();
  const contact = [0, 0, 0];
  const frame = createHandFrame();
  const pad = [0, 0, 0];
  let posed = false;
  const rig = { root, mitt: skin, side, articulated: true, shape: null, curl: 0, joints, contact, frame };

  rig.setShape = (value) => {
    const p = resolve(value);
    rig.shape = p;
    rig.curl = p.curl;
    root.rotation.set(p.wristPitch, -side * p.wristYaw, 0);
    readHandShape(p, next, contact);
    contact[0] *= -side;
    let same = posed;
    for (let i = 0; same && i < HAND_JOINT_COUNT; i++) same = next[i] === joints[i];
    if (same) return;
    joints.set(next);
    posed = true;
    solveHandFrame(joints, frame);
    deformHand(rest, joints, position.array, -side);
    shadeHand(position.array, geo.index.array, normal.array);
    position.needsUpdate = true;
    normal.needsUpdate = true;
  };

  /** Fingertip pad of `digit` (0 thumb ... 4 little) in the hand root frame. */
  rig.padPoint = (digit, out) => {
    fingertipPad(frame, digit, pad);
    return out.set(-side * pad[0], pad[1], pad[2]);
  };

  rig.setShape('relaxed');
  return rig;
}

/** Vertex and triangle counts of the shared hand surface. */
export function handMeshStats() {
  const rest = restHand();
  return { vertices: rest.count, triangles: rest.triangles, meshes: 1 };
}
