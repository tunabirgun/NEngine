/**
 * Walls, screens and floors. A wall spans local X, stands on y = 0 and keeps its inner face on
 * z = 0. Openings use the shell format `{ id, kind, u, v, w, h, arch?, recessDepth? }` with `u`
 * along the wall from its centre and `v` the sill; `profile` names an arch from `ARCH_PROFILES`.
 * `beyond` (true, or a depth in metres) puts an unlit room behind an opening. Door leaves and
 * window sashes are separate parts that fit into those openings.
 */

import { KAMOI, TATAMI, TATAMI_ROOMS, tatamiLayout } from './rules.js';
import { archRing, bar, beam, block, blockOn, concat, freeSpans, loft, mapSoup, move, openingCurve, plate, profileX, scatter, slab, softBlock, turned, wallPieces } from './geometry.js';
import { archMaterial, begin, finish, oneOf, positive } from './parts.js';

const { sin, cos, min, max, round, PI } = Math;
const lerp = (a, b, t) => a + (b - a) * t;
const range = (n, f) => Array.from({ length: n }, (_, i) => f(i));

/** Completes openings: ids, square-head defaults, and the arch fields the border audit reads. */
export function normalizeOpenings(openings, name, thickness) {
  return openings.map((o, i) => {
    const op = { id: o.id ?? `${name}.opening.${i}`, kind: o.kind ?? 'window', recessDepth: o.kind === 'niche' ? thickness : 0, ...o, v: o.v ?? 0 };
    const curve = openingCurve(op);
    if (curve) {
      op.arch = true;
      op.rise = curve.rise;
      op.springY = op.v + op.h - curve.rise;
      // The audit tests a semicircle; a pointed or swelling head contains this one.
      op.archRadius = min(op.w / 2, curve.rise);
    }
    return op;
  });
}
const local = (openings) => openings.map((o) => ({ ...o, x: o.u, y: o.v }));

// Courses of blocks that stop at the openings, on a core set back by `relief`.
function courses(width, height, { course, block: length, relief, gap, openings, seed, wobble = 0, soft = 0.006, y0 = 0, back = 0.008, jitter = 0.24, ring = 0 }) {
  const n = max(1, round((height - y0) / course));
  const h = (height - y0) / n;
  const out = [];
  for (let j = 0; j < n; j++) {
    const a = y0 + j * h, b = a + h;
    for (const [s, e] of freeSpans(width, a, b, ring ? openings.map((o) => steppedBack(o, a, ring)) : openings, 0.004)) {
      const count = length ? max(1, round((e - s) / length)) : 1;
      const cuts = range(count + 1, (i) => (i === 0 ? s : i === count ? e : s + ((e - s) * (i + (j % 2 ? 0.25 : -0.25) + (scatter(seed, j, i) - 0.5) * jitter)) / count));
      for (let i = 0; i < count; i++) {
        const z = -wobble * scatter(seed + 7, j, i);
        if (cuts[i + 1] - cuts[i] > 0.05) out.push(softBlock(cuts[i] + gap / 2, cuts[i + 1] - gap / 2, a + gap / 2, b - gap / 2, -relief - back, z, soft));
      }
    }
  }
  return concat(...out);
}

// Width an arched head and its ring still take at height `y`, so courses step up beside it.
function steppedBack(o, y, ring) {
  const curve = openingCurve(o);
  if (!curve) return o;
  const spring = o.y + o.h - curve.rise;
  if (y <= spring) return { ...o, w: o.w + 2 * ring, h: o.h + ring };
  const outer = curve.offset(ring);
  const half = max(0, ...outer.filter(([, v]) => v >= y - spring - 1e-6).map(([u]) => Math.abs(u)));
  return { ...o, w: 2 * half + 0.01, h: o.h + ring };
}

// Dressed stone round an opening: an arch ring, or a lintel and sill.
function dressing(p, material, openings, thickness, w = 0.13, proud = 0.03) {
  const depth = thickness + proud * 2;
  const z = -thickness / 2;
  for (const o of openings) {
    const curve = openingCurve(o);
    if (curve) p.add(material, archRing(curve, w, depth, { x: o.x, y: o.y + o.h - curve.rise, z }), 'surround');
    else p.add(material, softBlock(o.x - o.w / 2 - w, o.x + o.w / 2 + w, o.y + o.h - 0.002, o.y + o.h + w * 1.5, -thickness - proud, proud, 0.012), 'lintel');
    if (o.y > 0.05) p.add(material, softBlock(o.x - o.w / 2 - w * 0.7, o.x + o.w / 2 + w * 0.7, o.y - 0.09, o.y + 0.002, -thickness - proud, proud * 1.9, 0.012), 'sill');
  }
}

// Wall body behind its facing. Shadow maps keep the faces turned from the light, so a second leaf
// inside the thickness is what stops the sun from grazing the joints on the room side.
function body(p, material, W, H, t, set, ops, label = 'core') {
  const half = (t - set) / 2;
  for (const z of [-set, -set - half]) wallPieces({ width: W, height: H, thickness: half, openings: ops }).forEach((s) => p.add(material, move(s, 0, 0, z), label));
}

// Heights of a strip `[x0, x1]` that no opening crosses.
function freeHeights(x0, x1, height, openings, margin = 0.002) {
  let runs = [[0, height]];
  for (const o of openings) {
    if (x1 <= o.x - o.w / 2 + 1e-6 || x0 >= o.x + o.w / 2 - 1e-6) continue;
    const a = o.y - margin, b = o.y + o.h + margin;
    runs = runs.flatMap(([s, e]) => [[s, min(e, a)], [max(s, b), e]].filter(([p, q]) => q - p > 0.03));
  }
  return runs;
}

const WALLS = {
  ashlar(p, W, H, t, ops, o) {
    body(p, o.stone, W, H, t, 0.022, ops);
    p.add(o.stone, courses(W, H, { course: o.course ?? 0.44, block: o.block ?? 1.05, relief: 0.022, gap: 0.014, openings: ops, seed: o.seed, ring: 0.13 }), 'blocks');
    dressing(p, o.stone, ops, t);
  },
  rammed_earth(p, W, H, t, ops, o) {
    body(p, o.stone, W, H, t, 0.03, ops);
    p.add(o.stone, courses(W, H, { course: o.course ?? 0.36, block: 0, relief: 0.03, gap: 0.004, openings: ops, seed: o.seed, wobble: 0.016, soft: 0.012 }), 'lifts');
    dressing(p, 'oak', ops.filter((q) => !openingCurve(q)), t, 0.16, 0.012);
  },
  mud_brick(p, W, H, t, ops, o) {
    const lean = (s) => mapSoup(s, ([x, y, z]) => [x, y, z * (1 + 0.55 * (1 - y / H))]);
    wallPieces({ width: W, height: H, thickness: t, openings: ops }).forEach((s) => p.add(o.stone, lean(s), 'wall'));
    p.add(o.stone, mapSoup(bar([-W / 2 + 0.002, 0, 0], [W / 2 - 0.002, 0, 0], 1, 18), ([x, y, z]) => [x, H + y * t * 0.42, -t / 2 + z * t * 0.5]), 'coping');
    if (o.toron !== false) {
      const n = max(2, round(W / 0.95));
      const poles = range(2, (j) => range(n, (i) => [-W / 2 + (W * (i + 0.5)) / n, H * (0.62 + 0.24 * j)])).flat()
        .filter(([x, y]) => ops.every((q) => x < q.x - q.w / 2 - 0.12 || x > q.x + q.w / 2 + 0.12 || y < q.y - 0.1 || y > q.y + q.h + 0.14));
      if (poles.length) p.add('oak', concat(...poles.map(([x, y]) => bar([x, y, -t * 0.8], [x, y - 0.012, 0.24], 0.042, 9, 0.036))), 'toron');
    }
    const flat = ops.filter((q) => !openingCurve(q));
    if (flat.length) p.add('oak', concat(...flat.map((q) => softBlock(q.x - q.w / 2 - 0.18, q.x + q.w / 2 + 0.18, q.y + q.h - 0.002, q.y + q.h + 0.13, -t * 1.05, 0.014, 0.014))), 'lintel');
  },
  half_timber(p, W, H, t, ops, o) {
    const s = o.size ?? 0.17;
    body(p, 'limewash', W, H, t, 0.03, ops, 'infill');
    const wood = [];
    const post = (x, y0, y1) => wood.push(softBlock(x - s / 2, x + s / 2, y0, y1, -t * 0.8, 0, 0.012));
    const rail = (x0, x1, y, h = s) => wood.push(softBlock(x0, x1, y, y + h, -t * 0.78, -0.004, 0.012));
    rail(-W / 2, W / 2, 0, s * 1.15);
    rail(-W / 2, W / 2, H - s * 1.15, s * 1.15);
    const edges = ops.flatMap((q) => [q.x - q.w / 2 - s / 2 - 0.002, q.x + q.w / 2 + s / 2 + 0.002]);
    const n = max(2, round(W / (o.bay ?? 1.05)));
    const even = range(n + 1, (i) => lerp(-W / 2 + s / 2, W / 2 - s / 2, i / n)).filter((x) => ops.every((q) => Math.abs(x - q.x) > q.w / 2 + s * 1.7));
    const xs = [...even, ...edges].sort((a, b) => a - b);
    xs.forEach((x) => post(x, 0.01, H - 0.01));
    for (const q of ops) {
      if (q.y > 0.05) rail(q.x - q.w / 2 - 0.01, q.x + q.w / 2 + 0.01, q.y - s);
      rail(q.x - q.w / 2 - 0.01, q.x + q.w / 2 + 0.01, q.y + q.h);
    }
    const mid = H * (o.rail ?? 0.52);
    xs.slice(0, -1).forEach((x, i) => {
      const a = x + s / 2, b = xs[i + 1] - s / 2;
      const inside = ops.some((q) => (a + b) / 2 > q.x - q.w / 2 && (a + b) / 2 < q.x + q.w / 2);
      if (inside || b - a < 0.25) return;
      rail(a - 0.01, b + 0.01, mid - s / 2);
      // Braces lean toward the middle of the wall, as the frame was stiffened.
      const k = (a + b) / 2 < 0 ? 1 : -1;
      const y0 = s, y1 = mid - s / 2;
      wood.push(beam([k > 0 ? a : b, y0 + 0.04, -t * 0.38], [k > 0 ? b : a, y1 - 0.02, -t * 0.38], t * 0.72, s * 0.86));
    });
    p.add(o.stone, concat(...wood), 'frame');
  },
  plaster_dado(p, W, H, t, ops, o) {
    body(p, o.stone, W, H, t, 0, ops, 'wall');
    const dado = o.dado ?? 0.92;
    const strip = (y0, y1, d) => freeSpans(W, y0, y1, ops, 0.05).map(([a, b]) => block(a, b, y0, y1, -0.004, d));
    p.add(o.panel ?? 'wainscot', concat(...strip(0.13, dado, 0.014)), 'dado');
    p.add('walnut', concat(...strip(0, 0.14, 0.022), ...strip(dado - 0.001, dado + 0.045, 0.032), ...strip(H - 0.1, H, 0.05)), 'rails');
  },
  panelled(p, W, H, t, ops, o) {
    const wood = o.stone;
    body(p, wood, W, H, t, 0.012, ops, 'wall');
    const dado = o.dado ?? 0.86, crown = 0.22;
    const frames = [], fields = [];
    for (const [y0, y1] of [[0.2, dado - 0.05], [dado + 0.13, H - crown - 0.09]]) {
      for (const [a, b] of freeSpans(W, y0, y1, ops, 0.12)) {
        const n = max(1, round((b - a) / (o.panelWidth ?? 0.78)));
        for (let i = 0; i < n; i++) {
          const x0 = lerp(a, b, i / n) + 0.055, x1 = lerp(a, b, (i + 1) / n) - 0.055;
          if (x1 - x0 < 0.16) continue;
          const r = (e) => [[x0 + e, y0 + e], [x1 - e, y0 + e], [x1 - e, y1 - e], [x0 + e, y1 - e]];
          frames.push(plate(r(0), 0.044, 0, [r(0.042)]));
          if (x1 - x0 > 0.26 && y1 - y0 > 0.3) fields.push(softBlock(x0 + 0.1, x1 - 0.1, y0 + 0.1, y1 - 0.1, -0.016, 0.01, 0.018));
        }
      }
    }
    p.add(o.trim ?? wood, concat(...frames), 'mouldings');
    if (fields.length) p.add(wood, concat(...fields), 'fields');
    const strip = (y0, y1, d) => freeSpans(W, y0, y1, ops, 0.05).map(([a, b]) => softBlock(a, b, y0, y1, -0.02, d, 0.012));
    p.add(wood, concat(...strip(0, 0.15, 0.035), ...strip(dado, dado + 0.07, 0.045), ...strip(H - crown, H - crown * 0.45, 0.05), ...strip(H - crown * 0.47, H, 0.12)), 'rails');
  },
  post_plaster(p, W, H, t, ops, o) {
    // Plaster set back between exposed posts, tied by a rail at the height of the door lintel.
    const s = o.size ?? 0.11, set = 0.032;
    body(p, o.stone, W, H, t, set, ops, 'plaster');
    const n = max(1, round(W / (o.bay ?? 2 * TATAMI.general.short)));
    const even = range(n + 1, (i) => lerp(-W / 2 + s / 2, W / 2 - s / 2, i / n)).filter((x) => ops.every((q) => Math.abs(x - q.x) > q.w / 2 + s));
    const jambs = ops.flatMap((q) => [q.x - q.w / 2 - s / 2 - 0.001, q.x + q.w / 2 + s / 2 + 0.001]).filter((x) => Math.abs(x) < W / 2 - s / 4);
    const wood = [...even, ...jambs].map((x) => softBlock(max(-W / 2, x - s / 2), min(W / 2, x + s / 2), 0, H, -t * 0.7, 0, 0.006));
    const rail = o.rail ?? KAMOI.height.value + KAMOI.thickness.value;
    for (const [a, b] of freeSpans(W, rail, rail + 0.1, ops)) wood.push(softBlock(a, b, rail, rail + 0.1, -t * 0.5, 0.012, 0.005));
    for (const q of ops) {
      wood.push(softBlock(q.x - q.w / 2 - 0.002, q.x + q.w / 2 + 0.002, q.y + q.h, q.y + q.h + 0.1, -t * 0.7, 0.004, 0.005));
      if (q.y > 0.02) wood.push(softBlock(q.x - q.w / 2 - 0.002, q.x + q.w / 2 + 0.002, max(0, q.y - 0.12), q.y, -t * 0.7, 0.006, 0.005));
    }
    wood.push(softBlock(-W / 2 + 0.001, W / 2 - 0.001, H - 0.06, H - 0.001, -t * 0.5, 0.02, 0.005));
    p.add(o.wood ?? 'cypress', concat(...wood), 'frame');
  },
  brick_pier(p, W, H, t, ops, o) {
    const pitch = o.pitch ?? 2.4, pw = o.pier ?? 0.46, set = 0.12;
    body(p, o.stone, W, H, t, set, ops, 'panel');
    const n = max(1, round(W / pitch));
    const free = (x) => ops.every((q) => Math.abs(x - q.x) > q.w / 2 + pw / 2 - 0.01);
    const xs = range(n + 1, (i) => lerp(-W / 2 + pw / 2, W / 2 - pw / 2, i / n)).filter(free);
    p.add(o.stone, concat(...xs.map((x) => block(x - pw / 2, x + pw / 2, 0, H - 0.36, -set - 0.02, 0))), 'piers');
    // Three oversailing courses close the panels under the wall head.
    p.add(o.stone, concat(...range(3, (i) => block(-W / 2 + 0.001 * i, W / 2 - 0.001 * i, H - 0.37 + 0.12 * i, H - (i < 2 ? 0.245 - 0.12 * i : 0), -set - 0.02, (-set * (2 - i)) / 3))), 'corbel');
    p.add('limestone', concat(...xs.map((x) => softBlock(x - pw / 2 - 0.03, x + pw / 2 + 0.03, 0, 0.3, -set, 0.03, 0.02))), 'plinth');
    dressing(p, 'limestone', ops.map((q) => q), t - set, 0.15, 0.02);
  },
  board_concrete(p, W, H, t, ops, o) {
    body(p, o.stone, W, H, t, 0.022, ops);
    p.add(o.stone, courses(W, H, { course: o.course ?? 0.17, block: 1.9, relief: 0.022, gap: 0.005, openings: ops, seed: o.seed, wobble: 0.013, soft: 0.003, jitter: 0.5 }), 'boards');
    const ties = [];
    for (let y = 0.6; y < H - 0.2; y += 1.2) for (let x = -W / 2 + 0.6; x < W / 2 - 0.2; x += 1.2) {
      if (ops.every((q) => Math.abs(x - q.x) > q.w / 2 + 0.1 || y < q.y - 0.1 || y > q.y + q.h + 0.1)) ties.push(bar([x, y, -0.02], [x, y, 0.002], 0.022, 12));
    }
    if (ties.length) p.add('recess', concat(...ties), 'ties');
  },
  iron_glass(p, W, H, t, ops, o) {
    const pitch = o.pitch ?? 2.44;
    const n = max(1, round(W / pitch)), bay = W / n;
    const sill = o.sill ?? 0.62, z = -t / 2, r = 0.062;
    const head = min(H - 0.34, H * 0.92);
    const iron = [], glass = [], bars = [];
    for (let i = 0; i <= n; i++) {
      const x = lerp(-W / 2 + r, W / 2 - r, i / n);
      if (ops.some((q) => Math.abs(q.x - x) < q.w / 2 + r)) continue;
      iron.push(move(turned([[r * 1.7, 0], [r * 1.7, sill * 0.55], [r * 1.25, sill * 0.62], [r, sill * 0.7], [r, H - 0.5], [r * 1.3, H - 0.46], [r * 1.02, H - 0.4], [r * 1.8, H - 0.3]], 14), x, 0, z));
    }
    iron.push(softBlock(-W / 2, W / 2, H - 0.3, H, z - 0.07, z + 0.07, 0.01), ...freeSpans(W, sill - 0.09, sill, ops).map(([a, b]) => softBlock(a + 0.002, b - 0.002, sill - 0.09, sill, z - 0.06, z + 0.06, 0.01)));
    for (let i = 0; i < n; i++) {
      const cx = -W / 2 + bay * (i + 0.5);
      const w = bay - 2 * r;
      const cut = ops.filter((q) => Math.abs(q.x - cx) < bay / 2 + q.w / 2 - 0.01);
      if (cut.length) {
        // A bay with an opening is glazed plainly around a cast frame.
        for (const q of cut) iron.push(...[-1, 1].map((k) => blockOn(q.x + k * (q.w / 2 + 0.03), max(0, q.y - 0.05), z, 0.059, min(q.h + 0.05, H - 0.3 - q.y) + min(0.05, q.y), 0.11)), blockOn(q.x, q.y + q.h + 0.001, z, q.w + 0.118, 0.06, 0.108));
        const [x0, x1] = [cx - w / 2, cx + w / 2];
        const edge = [...new Set([x0, x1, ...cut.flatMap((q) => [q.x - q.w / 2, q.x + q.w / 2]).filter((c) => c > x0 && c < x1)])].sort((a, b) => a - b);
        edge.slice(0, -1).forEach((c, j) => { for (const [a, b] of freeHeights(c, edge[j + 1], H - 0.3, cut)) p.add('nightGlass', block(c, edge[j + 1], max(a, 0.01), b, z - 0.004, z + 0.004), 'glass'); });
        continue;
      }
      const m = max(2, round(w / 0.62));
      const curve = openingCurve({ w: w / m, profile: 'round', segments: 14 });
      for (let k = 0; k < m; k++) {
        const x = cx - w / 2 + (w * (k + 0.5)) / m;
        iron.push(archRing(openingCurve({ w: w / m - 0.05, profile: 'round', segments: 14 }), 0.04, 0.06, { x, y: head - curve.rise - 0.05, z }));
        if (k) bars.push(blockOn(x - w / m / 2, sill - 0.01, z, 0.034, head - sill, 0.05));
      }
      for (let y = sill + 1.2; y < head - curve.rise - 0.2; y += 1.2) bars.push(blockOn(cx, y, z, w, 0.028, 0.04));
      p.add('nightGlass', blockOn(cx, sill, z, w, H - 0.3 - sill, 0.008), 'glass');
      glass.push(blockOn(cx, 0.03, z, w - 0.01, sill - 0.12, 0.05));
    }
    p.add(o.stone, concat(...iron), 'frame');
    if (bars.length) p.add(o.stone, concat(...bars), 'bars');
    if (glass.length) p.add('slate', concat(...glass), 'apron');
  },
  curtain_wall(p, W, H, t, ops, o) {
    const pitch = o.pitch ?? 1.25, n = max(1, round(W / pitch)), bay = W / n;
    const z = -t / 2, band = o.spandrel ?? 0.55;
    const metal = [];
    for (let i = 0; i <= n; i++) {
      const x = lerp(-W / 2 + 0.03, W / 2 - 0.03, i / n);
      for (const [a, b] of freeHeights(x - 0.028, x + 0.028, H, ops)) metal.push(block(x - 0.028, x + 0.028, a, b, z - 0.075, z + 0.075));
    }
    // Trimmers frame each opening where it interrupts the grid.
    for (const q of ops) for (const k of [-1, 1]) metal.push(blockOn(q.x + k * (q.w / 2 + 0.022), q.y, z, 0.043, min(q.h + 0.04, H - q.y), 0.14));
    for (const q of ops) metal.push(blockOn(q.x, q.y + q.h + 0.001, z, q.w - 0.002, 0.04, 0.138));
    for (const y of [0, H - band - 0.05, H - 0.06]) for (const [a, b] of freeSpans(W, y, y + 0.05, ops)) metal.push(block(a + 0.001, b - 0.001, y + 0.001, y + 0.055, z - 0.05, z + 0.05));
    p.add(o.stone, concat(...metal), 'mullions');
    for (let i = 0; i < n; i++) {
      const x = -W / 2 + bay * (i + 0.5);
      const [x0, x1] = [x - bay / 2 + 0.03, x + bay / 2 - 0.03];
      // Glass fills the bay in vertical strips that stop at any opening.
      const cuts = [...new Set([x0, x1, ...ops.flatMap((q) => [q.x - q.w / 2, q.x + q.w / 2]).filter((c) => c > x0 && c < x1)])].sort((a, b) => a - b);
      cuts.slice(0, -1).forEach((c, j) => { for (const [a, b] of freeHeights(c, cuts[j + 1], H - band - 0.05, ops)) if (cuts[j + 1] - c > 0.02) p.add('nightGlass', block(c, cuts[j + 1], max(a, 0.055), b, z - 0.006, z + 0.006), 'glass'); });
      p.add('slate', blockOn(x, H - band + 0.006, z, bay - 0.062, band - 0.068, 0.03), 'spandrel');
    }
  },
};

export const WALL_TYPES = Object.freeze({
  ashlar: { variant: 'wall.ashlar', material: 'limestone', thickness: 0.4 },
  rammed_earth: { variant: 'wall.rammed_earth', material: 'mudBrick', thickness: 0.45 },
  mud_brick: { variant: 'wall.mud_brick', material: 'mudBrick', thickness: 0.42 },
  half_timber: { variant: 'wall.half_timber', material: 'darkTimber', thickness: 0.2 },
  plaster_dado: { variant: 'wall.plaster_dado', material: 'plaster', thickness: 0.16 },
  post_plaster: { variant: 'wall.post_plaster', material: 'earthPlaster', thickness: 0.14 },
  panelled: { variant: 'wall.panelled', material: 'limewash', thickness: 0.18 },
  brick_pier: { variant: 'wall.brick_pier', material: 'brick', thickness: 0.46 },
  board_concrete: { variant: 'wall.board_concrete', material: 'concrete', thickness: 0.3 },
  iron_glass: { variant: 'wall.iron_glass', material: 'iron', thickness: 0.16 },
  curtain_wall: { variant: 'wall.curtain_wall', material: 'steel', thickness: 0.16 },
});

/** Wall of a given `type` (see `WALL_TYPES`) with `openings`; niches receive a back panel. */
export function createWallBay(K, parent, opts = {}) {
  const { type = 'ashlar', width = 3.6, height = 3, openings = [], seed = 1 } = opts;
  const spec = oneOf(WALL_TYPES, type, 'createWallBay', 'type');
  const t = opts.thickness ?? spec.thickness;
  positive('createWallBay', { width, height, thickness: t });
  const p = begin(K, parent, 'WallBay', opts);
  const tagged = normalizeOpenings(openings, p.name, t);
  const ops = local(tagged);
  WALLS[type](p, width, height, t, ops, { ...opts, stone: opts.material ?? spec.material, seed });
  for (const o of ops) if (o.kind === 'niche') {
    const x0 = o.x - o.w / 2, x1 = o.x + o.w / 2, y0 = o.y, y1 = o.y + o.h, deep = max(t, o.recessDepth);
    const back = opts.nicheMaterial ?? (deep > t + 0.02 ? spec.material : 'recess');
    p.add(back, block(x0 - 0.05, x1 + 0.05, y0 - 0.03, y1 + 0.05, -deep - 0.045, -deep - 0.002), 'nicheBack');
    // An alcove deeper than the wall needs its own cheeks, floor and soffit.
    if (deep > t + 0.02) p.add(back, concat(block(x0 - 0.05, x0, y0, y1, -deep, -t + 0.004), block(x1, x1 + 0.05, y0, y1, -deep, -t + 0.004), block(x0 - 0.05, x1 + 0.05, y1 + 0.001, y1 + 0.05, -deep, -t + 0.003)), 'nicheBox');
    if (deep > t + 0.02) p.add(opts.nicheFloor ?? 'oak', block(x0 - 0.049, x1 + 0.049, y0 - 0.05, y0 - 0.001, -deep, -t * 0.69), 'nicheFloor');
  }
  for (const o of ops) if (o.beyond) {
    // An unlit room behind the opening, so it reads as depth and not as a hole in the set.
    const x0 = o.x - o.w / 2 - 0.12, x1 = o.x + o.w / 2 + 0.12, y0 = max(0, o.y - 0.12), y1 = min(height - 0.02, o.y + o.h + 0.12), z1 = -t - 0.002, z0 = -t - (o.beyond === true ? 0.9 : o.beyond);
    p.add('night', concat(block(x0, x1, y0, y1, z0 - 0.05, z0), block(x0 - 0.05, x0 - 0.001, y0, y1, z0, z1), block(x1 + 0.001, x1 + 0.05, y0, y1, z0, z1), block(x0, x1, y1 + 0.001, y1 + 0.05, z0 + 0.001, z1), block(x0, x1, y0 - 0.05, y0, z0 + 0.001, z1)), 'beyond');
  }
  for (const o of ops) {
    const curve = openingCurve(o);
    if (curve) p.record({ kind: 'arch', profile: curve.profile, span: o.w, rise: curve.rise, points: curve.points, opts: Object.fromEntries(['rise', 'sharpness', 'lift'].filter((k) => o[k] !== undefined).map((k) => [k, o[k]])) });
  }
  return finish(p, spec.variant, { type, width, height, thickness: t, openings: tagged });
}

// ── Screens ──────────────────────────────────────────────────────────────────

function lattice(x0, x1, y0, y1, z, cols, rows, bar0, depth) {
  const out = [];
  for (let i = 1; i < cols; i++) out.push(blockOn(lerp(x0, x1, i / cols), y0, z, bar0, y1 - y0, depth));
  for (let j = 1; j < rows; j++) { const y = lerp(y0, y1, j / rows); out.push(block(x0, x1, y - bar0 / 2, y + bar0 / 2, z - depth * 0.46, z + depth * 0.46)); }
  return out;
}

/**
 * Partition bay of sliding panels on the mat module, or a turned lattice.
 *   `shoji`       paper on a light grid; `api.setGlow(level)` lights the paper from behind
 *   `fusuma`      opaque papered panels in lacquered frames
 *   `mashrabiya`  bobbin lattice, projecting by `project` metres on corbels
 * `open` slides the panels, 0 to 1, and is fixed at construction.
 */
export function createScreenBay(K, parent, opts = {}) {
  const { type = 'shoji', open = 0, module = 'general' } = opts;
  const p = begin(K, parent, 'ScreenBay', opts);
  if (type === 'mashrabiya') return mashrabiya(p, opts);
  if (type !== 'shoji' && type !== 'fusuma') throw new RangeError(`createScreenBay: unknown type "${type}" (expected one of: shoji, fusuma, mashrabiya)`);
  const half = TATAMI[module].short;
  const width = opts.width ?? half * 4;
  const height = opts.height ?? 2.42;
  const post = 0.115, t = 0.12;
  positive('createScreenBay', { width, height });
  const panels = opts.panels ?? max(2, 2 * round(width / half / 2));
  const head = opts.head ?? KAMOI.height.value, k = KAMOI.thickness.value;
  const inner = width - post;
  const pw = inner / panels + 0.012;
  const wood = opts.material ?? 'cypress';
  const x0 = -inner / 2;
  p.add(wood, concat(...(opts.posts === false ? [] : [-1, 1].map((s) => softBlock((s * width) / 2 - post / 2, (s * width) / 2 + post / 2, 0, height, -t, -0.004, 0.006))),
    block(x0, -x0, 0, 0.006, -t + 0.012, -0.014), block(x0, -x0, head, head + k, -t + 0.012, -0.014),
    softBlock(-width / 2 - 0.02, width / 2 + 0.02, head + k + 0.001, head + k + 0.1, -0.03, 0.008, 0.005),
    block(x0, -x0, height - 0.07, height, -t + 0.012, -0.014)), 'frame');
  const y2 = head + k + 0.1, y3 = height - 0.07;
  if (y3 - y2 > 0.12) {
    if (opts.transom === 'lattice') p.add(wood, concat(...lattice(x0, -x0, y2, y3, -t / 2, round(inner / 0.11), 2, 0.016, 0.03)), 'ranma');
    else p.add('limewash', block(x0 + 0.002, -x0 - 0.002, y2 - 0.002, y3 + 0.002, -t / 2 - 0.018, -t / 2 + 0.018), 'transom');
  }
  // Even panels run on the inner track; the middle pair, or the last panel, slides away.
  const glow = opts.glow ?? 0;
  const paper = type === 'shoji'
    ? K.mat(K.blend(K.palette.parchment, '#FFFFFF', 0.25), 0.92, 0, { name: 'shojiPaper', emissive: K.blend(K.palette.parchment, '#E9C98F', 0.3), emissiveIntensity: glow, unique: true })
    : archMaterial(K, opts.paper ?? 'limewash');
  const frame = [], grid = [], fields = [];
  const shift = (i) => (panels === 2 ? (i === 1 ? -open : 0) : i === panels / 2 - 1 ? -open : i === panels / 2 ? open : 0);
  const trackOf = (i) => ((panels === 2 ? i : i === panels / 2 - 1 || i === panels / 2 ? 1 : 0) ? -0.036 : -0.082);
  for (let i = 0; i < panels; i++) {
    const track = trackOf(i);
    const c = x0 + (inner * (i + 0.5)) / panels + shift(i) * (inner / panels - 0.03);
    const a = c - pw / 2, b = c + pw / 2, s = type === 'shoji' ? 0.034 : 0.022, d = 0.03;
    const y0 = 0.008, y1 = head - 0.002;
    const outer = [[a, y0], [b, y0], [b, y1], [a, y1]];
    const base = type === 'shoji' && opts.board !== 0 ? (opts.board ?? 0.3) : 0;
    frame.push(plate(outer, d, track, [[[a + s, y0 + s + base], [b - s, y0 + s + base], [b - s, y1 - s], [a + s, y1 - s]]]));
    if (type === 'shoji') grid.push(...lattice(a + s - 0.002, b - s + 0.002, y0 + s + base - 0.002, y1 - s + 0.002, track + 0.004, 3, round((head - base) / 0.24), 0.0085, 0.014));
    fields.push(blockOn(c, y0 + s + base - 0.004, track - (type === 'shoji' ? 0.0075 : 0), pw - 2 * s + 0.008, y1 - y0 - 2 * s - base + 0.008, type === 'shoji' ? 0.003 : 0.018));
  }
  p.add(type === 'fusuma' ? opts.lacquer ?? 'ebony' : wood, concat(...frame, ...grid), 'panels');
  p.add(paper, concat(...fields), 'paper').userData.nxNoShadow = type === 'shoji';
  if (type === 'fusuma') p.add('bronzeDark', concat(...range(panels, (i) => { const c = x0 + (inner * (i + 0.5)) / panels + shift(i) * (inner / panels - 0.03); const s = i % 2 ? -1 : 1; const f = trackOf(i) + 0.0165; return bar([c + s * (pw / 2 - 0.09), 0.9, f - 0.02], [c + s * (pw / 2 - 0.09), 0.9, f], 0.028, 16); })), 'pulls');
  const cell = inner / panels;
  const gap = open * (cell - 0.03) * (panels === 2 ? 1 : 2);
  const openings = [];
  if (gap > 0.05) openings.push({ id: `${p.name}.passage`, kind: 'doorway', u: panels === 2 ? inner / 2 - gap / 2 : 0, v: 0, w: gap, h: head, recessDepth: 0 });
  if (type === 'shoji') openings.push({ id: `${p.name}.paper`, kind: 'window', u: 0, v: 0.35, w: inner, h: head - 0.35, recessDepth: 0, translucent: true });
  const setGlow = (level) => { if (type === 'shoji') paper.emissiveIntensity = max(0, level); };
  return finish(p, `wall.${type}`, { type, width, height, thickness: t, panels, head, openings, module, passage: gap }, {}, { setGlow });
}

function mashrabiya(p, opts) {
  const { width = 1.6, height = 2.2, pitch = 0.1, project = 0.42 } = opts;
  positive('createScreenBay', { width, height, pitch });
  const wood = opts.material ?? 'walnut';
  const s = 0.07;
  const base = height * 0.22, head = height * 0.9;
  const frame = [], bobbins = [];
  // One lattice face along X at depth z, or along Z when turned.
  const face = (w, place) => {
    frame.push(place(plate([[-w / 2, base], [w / 2, base], [w / 2, head], [-w / 2, head]], s, 0, [[-1, 1].flatMap((k) => (k < 0 ? [[-w / 2 + s, base + s], [w / 2 - s, base + s]] : [[w / 2 - s, head - s], [-w / 2 + s, head - s]]))])));
    const mid = base + (head - base) * 0.66;
    frame.push(place(blockOn(0, mid, 0, w - s, s * 0.8, s * 0.86)));
    for (const [y0, y1, q] of [[base + s, mid, pitch], [mid + s * 0.8, head - s, pitch * 1.5]]) {
      const nx = max(2, round((w - 2 * s) / q)), ny = max(2, round((y1 - y0) / q));
      const X = (i) => lerp(-w / 2 + s, w / 2 - s, i / nx), Y = (j) => lerp(y0, y1, j / ny);
      for (let i = 1; i < nx; i++) bobbins.push(place(bar([X(i), y0 - 0.01, 0], [X(i), y1 + 0.01, 0], q * 0.09, 6)));
      for (let j = 1; j < ny; j++) bobbins.push(place(bar([-w / 2 + s - 0.01, Y(j), 0], [w / 2 - s + 0.01, Y(j), 0], q * 0.09, 6)));
      for (let i = 1; i < nx; i++) for (let j = 1; j < ny; j++) {
        const r = q * 0.27;
        bobbins.push(place(loft([[-r, r * 0.34], [0, r], [r, r * 0.34]].map(([dy, k]) => range(6, (a) => [X(i) + k * cos((PI / 3) * a), Y(j) + dy, k * sin((PI / 3) * a)])))));
      }
    }
  };
  face(width, (q) => move(q, 0, 0, project - s / 2));
  // The returns stop just short of the front so no two frames share an edge.
  if (project > 0.1) for (const k of [-1, 1]) face(project - 0.006, (q) => mapSoup(q, ([x, y, z]) => [k * (width / 2 - s / 2 - 0.002) + z, y, project / 2 - 0.003 + x]));
  const d = max(project, s);
  frame.push(softBlock(-width / 2 - 0.05, width / 2 + 0.05, head - 0.001, head + 0.12, 0, d + 0.06, 0.02), softBlock(-width / 2 - 0.03, width / 2 + 0.03, base - 0.1, base + 0.001, 0, d + 0.03, 0.02));
  frame.push(loft([[head + 0.119, 0, 0.1], [height, 0.16, 0.02]].map(([y, e]) => [[-width / 2 - 0.05 + e, y, 0], [width / 2 + 0.05 - e, y, 0], [width / 2 + 0.05 - e, y, d + 0.06 - e], [-width / 2 - 0.05 + e, y, d + 0.06 - e]])));
  if (project > 0.1) for (const k of [-1, 0, 1]) frame.push(profileX([[0, 0], [0.09, 0], [project * 0.42, base * 0.34], [project * 0.86, base - 0.099], [0, base - 0.099]], 0.1, (k * (width - 0.16)) / 2));
  p.add(wood, concat(...frame), 'frame');
  p.add(wood, concat(...bobbins), 'lattice', { crease: 0.9 });
  return finish(p, 'wall.mashrabiya', { type: 'mashrabiya', width, height, thickness: 0, project, openings: [{ id: `${p.name}.lattice`, kind: 'window', u: 0, v: base, w: width, h: head - base, recessDepth: 0, translucent: true }] });
}

// ── Floors ───────────────────────────────────────────────────────────────────

const clipTo = (poly, w, d) => {
  let out = poly;
  for (const [axis, sign, lim] of [[0, 1, w / 2], [0, -1, w / 2], [1, 1, d / 2], [1, -1, d / 2]]) {
    const next = [];
    out.forEach((a, i) => {
      const b = out[(i + 1) % out.length];
      const da = lim - sign * a[axis], db = lim - sign * b[axis];
      if (da >= 0) next.push(a);
      if (da * db < 0) { const t = da / (da - db); next.push([lerp(a[0], b[0], t), lerp(a[1], b[1], t)]); }
    });
    out = next;
    if (!out.length) return out;
  }
  return out;
};
const polyArea = (q) => Math.abs(q.reduce((s, a, i) => { const b = q[(i + 1) % q.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0) / 2);

const FLOORS = {
  flagstone(p, W, D, T, o) {
    const out = [];
    const rows = max(2, round(D / (o.size ?? 0.62)));
    const cuts = range(rows + 1, (j) => (j === 0 ? -D / 2 : j === rows ? D / 2 : -D / 2 + (D * (j + (scatter(o.seed, j) - 0.5) * 0.42)) / rows));
    for (let j = 0; j < rows; j++) {
      const n = max(2, round(W / ((o.size ?? 0.62) * (1.15 + 0.6 * scatter(o.seed, j, 5)))));
      const xs = range(n + 1, (i) => (i === 0 ? -W / 2 : i === n ? W / 2 : -W / 2 + (W * (i + (scatter(o.seed, j, i + 9) - 0.5) * 0.5)) / n));
      for (let i = 0; i < n; i++) out.push(softBlock(xs[i] + 0.006, xs[i + 1] - 0.006, -0.03, 0, cuts[j] + 0.006, cuts[j + 1] - 0.006, 0.007));
    }
    p.add(o.stone, concat(...out), 'flags');
  },
  mosaic(p, W, D, T, o) {
    const s = o.size ?? 0.15;
    const nx = max(8, 2 * round(W / s / 2)), nz = max(8, 2 * round(D / s / 2));
    const a = W / nx, b = D / nz;
    const tones = { statuary: [], slate: [], earthenware: [] };
    for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
      const e = min(i, j, nx - 1 - i, nz - 1 - j);
      const u = Math.abs(i + 0.5 - nx / 2), v = Math.abs(j + 0.5 - nz / 2);
      let tone = 'statuary';
      if (e === 1 || e === 4) tone = 'slate';
      else if (e === 2 || e === 3) tone = (floorMod(i + j + (e === 3 ? 2 : 0), 4) < 2) ? 'earthenware' : 'statuary';
      else if (e > 5) {
        const k = u + v;
        const R = min(nx, nz) / 2 - 7;
        tone = k < R * 0.4 ? 'earthenware' : k < R * 0.4 + 1 ? 'statuary' : k < R * 0.4 + 2 ? 'slate' : k > R && k < R + 1.01 ? 'slate' : 'statuary';
      }
      tones[tone].push(block(-W / 2 + a * i + 0.004, -W / 2 + a * (i + 1) - 0.004, -0.02, 0, -D / 2 + b * j + 0.004, -D / 2 + b * (j + 1) - 0.004));
    }
    for (const [m, list] of Object.entries(tones)) if (list.length) p.add(m, concat(...list), `tesserae.${m}`);
  },
  boards(p, W, D, T, o) {
    const n = max(2, round(D / (o.size ?? 0.17)));
    const out = [];
    for (let j = 0; j < n; j++) {
      const z0 = -D / 2 + (D * j) / n, z1 = z0 + D / n;
      const joint = W > 2.6 ? -W / 2 + W * (0.25 + 0.5 * scatter(o.seed, j, 3)) : null;
      for (const [a, b] of joint === null ? [[-W / 2, W / 2]] : [[-W / 2, joint], [joint, W / 2]]) out.push(softBlock(a + 0.0015, b - 0.0015, -0.03, 0, z0 + 0.0022, z1 - 0.0022, 0.003));
    }
    p.add(o.stone, concat(...out), 'boards');
  },
  tatami(p, W, D, T, o) {
    const { cols, rows, mats } = o.layout;
    const a = W / cols, b = D / rows, edge = 0.032;
    const straw = { tatami: [], tatamiTurned: [] }, cloth = [];
    for (const { c, r, w, h } of mats) {
      const x0 = -W / 2 + a * c + 0.0012, x1 = -W / 2 + a * (c + w) - 0.0012, z0 = -D / 2 + b * r + 0.0012, z1 = -D / 2 + b * (r + h) - 0.0012;
      const list = straw[w >= h ? 'tatami' : 'tatamiTurned'];
      if (w >= h) {
        list.push(block(x0, x1, -T + 0.002, 0, z0 + edge, z1 - edge));
        cloth.push(block(x0, x1, -T + 0.002, 0.0008, z0, z0 + edge - 0.0006), block(x0, x1, -T + 0.002, 0.0008, z1 - edge + 0.0006, z1));
      } else {
        list.push(block(x0 + edge, x1 - edge, -T + 0.002, 0, z0, z1));
        cloth.push(block(x0, x0 + edge - 0.0006, -T + 0.002, 0.0008, z0, z1), block(x1 - edge + 0.0006, x1, -T + 0.002, 0.0008, z0, z1));
      }
    }
    for (const [m, list] of Object.entries(straw)) if (list.length) p.add(m, concat(...list), `mats.${m}`);
    p.add(o.border ?? 'suit', concat(...cloth), 'borders');
    p.record({ kind: 'tatami', module: o.module, long: 2 * Math.max(a, b), short: Math.min(a, b), layout: o.layout });
  },
  herringbone(p, W, D, T, o) {
    const l = o.size ?? 0.24, w = l / 2, c = Math.SQRT1_2;
    const out = [];
    const reach = Math.ceil((W + D) / l) + 3;
    // Bricks two to one step diagonally: each course pairs a lying and a standing brick.
    const lay = (x, z, a, b) => {
      const g = 0.0045;
      const q = [[x + g, z + g], [x + a - g, z + g], [x + a - g, z + b - g], [x + g, z + b - g]].map(([u, v]) => [(u - v) * c, (u + v) * c]);
      const cut = clipTo(q, W - 0.004, D - 0.004);
      if (cut.length > 2 && polyArea(cut) > 2e-4) out.push(slab(cut, -0.03, 0));
    };
    for (let i = -reach; i <= reach; i++) for (let k = -reach; k <= reach; k++) {
      const x = i * w + k * 2 * w, z = i * w - k * 2 * w;
      lay(x, z, l, w);
      lay(x, z + w, w, l);
    }
    p.add(o.stone, concat(...out), 'bricks');
  },
  terrazzo(p, W, D, T, o) {
    const s = o.size ?? 1.2, nx = max(1, round(W / s)), nz = max(1, round(D / s));
    p.add(o.stone, concat(...range(nx * nz, (k) => { const i = k % nx, j = (k - i) / nx; return block(-W / 2 + (W * i) / nx + 0.004, -W / 2 + (W * (i + 1)) / nx - 0.004, -0.02, 0, -D / 2 + (D * j) / nz + 0.004, -D / 2 + (D * (j + 1)) / nz - 0.004); })), 'panels');
    const strips = [...range(nx - 1, (i) => blockOn(-W / 2 + (W * (i + 1)) / nx, -0.018, 0, 0.0065, 0.0184, D - 0.002)), ...range(nz - 1, (j) => blockOn(0, -0.018, -D / 2 + (D * (j + 1)) / nz, W - 0.002, 0.0182, 0.0065))];
    if (strips.length) p.add('brass', concat(...strips), 'strips');
  },
  raised_access(p, W, D, T, o) {
    const s = 0.61, nx = max(1, round(W / s)), nz = max(1, round(D / s));
    const tiles = [], vents = [];
    for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
      const x0 = -W / 2 + (W * i) / nx + 0.004, x1 = -W / 2 + (W * (i + 1)) / nx - 0.004, z0 = -D / 2 + (D * j) / nz + 0.004, z1 = -D / 2 + (D * (j + 1)) / nz - 0.004;
      tiles.push(softBlock(x0, x1, -0.032, 0, z0, z1, 0.003));
      if (scatter(o.seed, i, j) > 0.86) for (let k = 0; k < 6; k++) vents.push(block(x0 + 0.07, x1 - 0.07, -0.01, 0.0006, lerp(z0 + 0.07, z1 - 0.07, (k + 0.2) / 6), lerp(z0 + 0.07, z1 - 0.07, (k + 0.62) / 6)));
    }
    p.add(o.stone, concat(...tiles), 'tiles');
    if (vents.length) p.add('recess', concat(...vents), 'vents');
  },
  earth(p, W, D, T, o) {
    p.add(o.stone, softBlock(-W / 2, W / 2, -0.03, 0, -D / 2, D / 2, 0.008), 'surface');
    const out = [];
    for (let i = 0; i < round(W * D * 0.8); i++) {
      const x = (scatter(o.seed, i, 1) - 0.5) * (W - 0.4), z = (scatter(o.seed, i, 2) - 0.5) * (D - 0.4), r = 0.05 + 0.11 * scatter(o.seed, i, 3) ** 2;
      if (out.every((q) => Math.hypot(q[0] - x, q[1] - z) > q[2] + r + 0.03)) out.push([x, z, r]);
    }
    p.add('limestone', concat(...out.map(([x, z, r], i) => loft([[-0.02, 0.96], [0.0012, 1], [0.005, 0.8]].map(([y, k]) => range(9, (q) => { const a = (2 * PI * q) / 9; const d = r * k * (0.8 + 0.35 * scatter(o.seed, i, q + 20)); return [x + d * cos(a), y, z + d * 0.72 * sin(a)]; }))))), 'stones');
  },
  raked_gravel(p, W, D, T, o) {
    const n = max(4, round(D / 0.085)), k = 6;
    const line = range(n * k + 1, (i) => { const u = i / k; return [-D / 2 + (D * i) / (n * k), -0.007 + 0.0068 * cos(2 * PI * u)]; });
    p.add(o.stone, profileX([[-D / 2, -0.04], ...line, [D / 2, -0.04]], W), 'gravel', { crease: 1.2 });
  },
};

export const FLOOR_TYPES = Object.freeze({
  flagstone: { variant: 'floor.flagstone', material: 'limestone', thickness: 0.06 },
  mosaic: { variant: 'floor.mosaic', material: 'statuary', thickness: 0.05 },
  boards: { variant: 'floor.boards', material: 'oak', thickness: 0.05 },
  tatami: { variant: 'floor.tatami', material: 'tatami', thickness: 0.05 },
  herringbone: { variant: 'floor.brick_herringbone', material: 'brickPlain', thickness: 0.06 },
  terrazzo: { variant: 'floor.terrazzo', material: 'terrazzoPale', thickness: 0.05 },
  raised_access: { variant: 'floor.raised_access', material: 'plastic', thickness: 0.05 },
  earth: { variant: 'floor.compacted_earth', material: 'earth', thickness: 0.06 },
  raked_gravel: { variant: 'floor.raked_gravel', material: 'limewash', thickness: 0.06 },
});

/**
 * Floor finish with its walking surface on y = 0 and `thickness` below it. A `tatami` floor
 * takes `mats` (3 to 15) and a `module`; its size then follows unless `width` and `depth` are given.
 */
export function createFloorBay(K, parent, opts = {}) {
  const { type = 'flagstone', seed = 3 } = opts;
  const spec = oneOf(FLOOR_TYPES, type, 'createFloorBay', 'type');
  const o = { ...opts, stone: opts.material ?? spec.material, seed };
  let { width = 3.6, depth = 3.6 } = opts;
  if (type === 'tatami') {
    o.module = opts.module ?? 'general';
    const unit = TATAMI[o.module].short;
    const mats = opts.mats ?? matsFor(opts.width, opts.depth, unit) ?? 8;
    const [c, r] = TATAMI_ROOMS[mats];
    const flat = opts.layout ?? tatamiLayout(mats);
    // The search lays the longer side along X; turn the plan when the room runs along Z.
    const turn = opts.depth !== undefined && opts.width !== undefined && opts.depth > opts.width && c > r;
    o.layout = turn ? { cols: flat.rows, rows: flat.cols, mats: flat.mats.map((m) => ({ c: m.r, r: m.c, w: m.h, h: m.w })) } : flat;
    width = opts.width ?? o.layout.cols * unit;
    depth = opts.depth ?? o.layout.rows * unit;
    o.mats = mats;
  }
  const T = opts.thickness ?? spec.thickness;
  positive('createFloorBay', { width, depth, thickness: T });
  const p = begin(K, parent, 'FloorBay', opts);
  p.add('recess', block(-width / 2, width / 2, -T, -0.0125, -depth / 2, depth / 2), 'bed');
  FLOORS[type](p, width, depth, T, o);
  return finish(p, spec.variant, { type, width, depth, thickness: T, topY: 0, ...(o.mats ? { mats: o.mats, module: o.module } : {}) });
}

/** Mat count whose room matches `width` by `depth`, or null. */
export function matsFor(width, depth, unit = TATAMI.general.short) {
  if (!width || !depth) return null;
  const c = round(max(width, depth) / unit), r = round(min(width, depth) / unit);
  const hit = Object.entries(TATAMI_ROOMS).find(([, [a, b]]) => a === c && b === r);
  return hit ? Number(hit[0]) : null;
}

function floorMod(a, n) { return ((a % n) + n) % n; }
