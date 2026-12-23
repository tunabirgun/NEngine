/**
 * NEngine Patched Surfaces
 *
 * A repair is an event with a cause. `planPatch(surface, event)` decides what a mason would have done
 * and returns outline, edge, height step, colour and wear; `applyPatches` paints one or several
 * generations of repair over each other, oldest first. Lengths in metres, ages in years.
 */

import { clamp01, mix, step, noise, fbm, cells, stream, hex } from './raster.js';
import { surfaceMaterial as material } from './surfaces.js';

/** Largest change in level that needs no ramp, m: 1/2 inch, ADA Standards (2010) 303.3; above 1/4 inch its edge must be bevelled. */
export const LEVEL_CHANGE_MAX = 0.0127;

// shape: outline of the hole. edge: how it ends. h: height step when fresh -> after 20 years (positive stands proud).
const causes = {
  // streets and pavements
  pipeTrench: { why: 'a water, gas or sewer pipe was dug up and the slot refilled', shape: 'band', edge: 'cut', w: 0.45, h: [0.008, -0.012], material: 'asphalt' },
  cableSlot: { why: 'a narrow slot for a cable', shape: 'band', edge: 'cut', w: 0.18, h: [0.004, -0.006], material: 'concrete' },
  manhole: { why: 'the cover was raised to the new road level and boxed in', shape: 'rect', edge: 'formed', w: 1.0, l: 1.0, h: [0.006, 0.004], material: 'concrete' },
  reset: { why: 'setts sank, were lifted and laid again as far as the money went', shape: 'lobed', edge: 'unit', w: 1.4, l: 1.1, h: [0.004, -0.006], material: 'cubes' },
  pothole: { why: 'loose setts were lost and the hole was filled from a barrow', shape: 'dab', edge: 'smear', w: 0.7, l: 0.5, h: [0.014, 0.004], material: 'asphalt' },
  overlay: { why: 'the old patch sank, so a second one was thrown on top', shape: 'dab', edge: 'smear', w: 0.8, l: 0.5, h: [0.012, 0.006], material: 'asphalt' },
  root: { why: 'a root lifted the paving; it was cut out and cemented', shape: 'lobed', edge: 'smear', w: 0.8, l: 0.7, h: [0.02, 0.03], material: 'concrete' },
  pole: { why: 'a pole was set or moved', shape: 'round', edge: 'smear', w: 0.5, l: 0.5, h: [0.01, 0.008], material: 'concrete' },
  gully: { why: 'a drain was set and the paving cut and made up round it', shape: 'rect', edge: 'cut', w: 0.62, l: 0.62, h: [0, -0.003], material: 'cubes' },
  brokenEdge: { why: 'a lorry mounted the kerb and broke the edge', shape: 'lobed', edge: 'unit', w: 1.1, l: 0.8, h: [0.004, -0.004], material: 'cubes' },
  doorway: { why: 'the paving was made up to a new threshold', shape: 'rect', edge: 'smear', w: 1.0, l: 0.35, h: [0.01, 0.008], material: 'concrete' },
  // walls
  closedOpening: { why: 'the window or door was no longer wanted', shape: 'arched', edge: 'formed', w: 0.8, l: 1.3, h: [-0.01, -0.01], material: 'hollowBlock' },
  pipeCollar: { why: 'a new pipe was put through and the hole stopped with cement', shape: 'round', edge: 'smear', w: 0.32, l: 0.36, h: [0.012, 0.012], material: 'cement' },
  chase: { why: 'a pipe or cable was let into the wall', shape: 'band', edge: 'smear', w: 0.13, h: [0.006, 0.006], material: 'cement' },
  damp: { why: 'the foot of the wall rotted and was rendered in cement', shape: 'foot', edge: 'smear', w: 2, l: 0.7, h: [0.012, 0.012], material: 'cement' },
  fallen: { why: 'render let go of the brick and nobody has mended it', shape: 'lobed', edge: 'broken', w: 0.9, l: 0.7, h: [-0.018, -0.018], material: 'thinBrick' },
  replaster: { why: 'a fallen piece was rendered again, close to the colour', shape: 'dab', edge: 'smear', w: 0.9, l: 0.7, h: [0.006, 0.006], material: 'render' },
  corner: { why: 'the corner was struck by a lorry or cracked and was rebuilt', shape: 'toothed', edge: 'unit', w: 0.6, l: 1.6, h: [0, 0], material: 'redBrick' },
};
export const PATCH_CAUSES = Object.freeze(Object.keys(causes));

/** Adds a cause: `{ why, shape, edge, w, l, h: [new, after 20 years], material }`. */
export function registerCause(key, spec) {
  if (Object.hasOwn(causes, key)) throw new RangeError(`registerCause: "${key}" exists already`);
  if (typeof spec?.why !== 'string' || !['band', 'rect', 'lobed', 'dab', 'round', 'arched', 'foot', 'toothed'].includes(spec.shape) || !Object.hasOwn(EDGE, spec.edge) || !Array.isArray(spec.h)) throw new RangeError(`registerCause: "${key}" needs why, shape, edge and h`);
  causes[key] = spec;
  return key;
}

const EDGE = Object.freeze({ cut: 0.006, formed: 0.01, unit: 0.016, smear: 0.05, broken: 0.03 });

/**
 * surface: { kind, w, h, seed, options } - the sheet being mended, origin top left, v down.
 * event: { cause, age, material, at: [u, v] (centre), size: [w, l], turn (radians), options, seed, wear }.
 * With `stones: true` the hole is closed in stone by `createPaving()`: nothing is smeared or poured, so its edge is cut or
 * follows whole stones (`surface.cell`), and the result has no fill of its own.
 * Returns { cause, why, material, age, at, size, turn, edge: { kind, width }, heightStep, colour, wear, walkable, inside(u, v), at_(u, v) }.
 */
export function planPatch(surface, event) {
  const C = Object.hasOwn(causes, event.cause) ? causes[event.cause] : null;
  if (!C) throw new RangeError(`planPatch: unknown cause "${event.cause}" (expected ${Object.keys(causes).join(', ')})`);
  const seed = event.seed ?? (surface.seed ?? 1) * 31 + 7, r = stream(seed), age = event.age ?? 10, old = clamp01(age / 20);
  const laid = event.stones === true, kind = laid ? 'stones' : event.material ?? C.material, fill = laid ? null : material(kind, { seed: seed + 3, years: age, ...event.options });
  const [w, l] = event.size ?? [C.w * r.range(0.85, 1.2), (C.l ?? Math.hypot(surface.w, surface.h) * 1.1) * r.range(0.85, 1.2)];
  const [cu, cv] = event.at ?? [surface.w * r.range(0.3, 0.7), surface.h * r.range(0.3, 0.7)];
  const turn = event.turn ?? (C.shape === 'rect' ? r.range(-0.06, 0.06) : 0), cos = Math.cos(turn), sin = Math.sin(turn), edge = event.edge ?? (laid ? (C.edge === 'cut' || C.edge === 'formed' ? 'cut' : 'unit') : C.edge);
  const lobes = Array.from({ length: 4 }, () => r.range(-0.17, 0.17)), wear = event.wear ?? clamp01(0.15 + 0.75 * old);
  const sides = Array.from({ length: 6 }, (_, i) => ({ a: (i + r.range(-0.24, 0.24)) * (Math.PI / 3) + (i % 3 ? 0 : 0), d: r.range(0.42, 0.56), bow: r.range(-0.05, 0.1) }));
  const ragged = { cut: 0.008, formed: 0.006, unit: 0, smear: kind === 'asphalt' ? 0.045 : 0.014, broken: 0.07 }[edge];
  const raw = (u, v) => { // signed distance to the outline, positive inside
    const x = (u - cu) * cos + (v - cv) * sin, y = (v - cv) * cos - (u - cu) * sin;
    if (C.shape === 'band') return w / 2 - Math.abs(x + (event.bend ?? 0.02) * Math.sin(y * 1.7 + seed));
    if (C.shape === 'rect') return Math.min(w / 2 - Math.abs(x), l / 2 - Math.abs(y));
    if (C.shape === 'arched') { const rise = event.rise ?? 0.12, top = -l / 2 + rise * Math.min(1, ((2 * x) / w) ** 2); return Math.min(w / 2 - Math.abs(x), l / 2 - y, y - top); }
    if (C.shape === 'foot') return y + l / 2 - 0.16 * fbm(u * 1.6, 3, seed);
    if (C.shape === 'toothed') return w / 2 - Math.abs(x) - 0.12 * (Math.floor((v + 9) / 0.154) % 2);
    if (C.shape === 'dab' && kind !== 'asphalt') { // trowelled: five or six sweeps of the float, each leaving a straight or slightly bowed side and a corner; one side always ran along a board
      let k = l * (0.5 + 0.02 * lobes[0]) - y * (lobes[1] > 0 ? 1 : -1) - 0.03 * x;
      for (const e of sides) { const c = Math.cos(e.a), s = Math.sin(e.a), along = (y / l) * c - (x / w) * s; k = Math.min(k, (e.d + e.bow * along * along * 4 - (x / w) * c - (y / l) * s) * Math.min(w, l)); }
      return k;
    }
    if (C.shape === 'dab') { // shovelled and tamped: spread with a float or a shovel: a leaning, uneven rectangle with worn corners
      const p = (x + lobes[0] * 0.8 * y) / (w * (1 + lobes[1] * (y / l))), q = (y + lobes[2] * 0.7 * x) / (l * (1 + lobes[3] * (x / w)));
      return (0.5 - (Math.abs(p) ** 3.2 + Math.abs(q) ** 3.2) ** (1 / 3.2) + 0.13 * (fbm(x * 3.1, y * 3.1, seed) - 0.5)) * Math.min(w, l);
    }
    const t = Math.atan2(y / l, x / w), k = 1 + lobes[0] * Math.sin(t + lobes[1] * 9) + lobes[2] * Math.sin(2 * t + 1) + lobes[3] * Math.sin(3 * t) + (C.shape === 'round' ? 0 : 0.26 * (fbm(1.6 + Math.cos(t), 1.6 + Math.sin(t), seed) - 0.5));
    return (k / 2 - Math.hypot(x / w, y / l)) * Math.min(w, l);
  };
  const cell = edge === 'unit' ? surface.cell ?? (event.edgeOf === 'fill' ? fill : material(surface.kind, surface.options)).cell : null;
  const inside = (u, v) => { if (cell) { const [a, b] = cell(u, v); return raw(a, b) > 0 ? 0.05 : -0.05; } return raw(u, v) + ragged * 2 * (fbm(u * 7, v * 7, seed + 9) - 0.5); };
  const heightStep = event.heightStep ?? mix(C.h[0], C.h[1], old);
  return { cause: event.cause, why: C.why, material: kind, age, at: [cu, cv], size: [w, l], turn, edge: { kind: edge, width: EDGE[edge] }, heightStep, colour: laid ? null : hex(fill(cu + 0.031, cv + 0.027)), wear, walkable: Math.abs(heightStep) <= LEVEL_CHANGE_MAX, inside, outline: raw, fill, seed };
}

/** Paints one repair over whatever is already on the sheet. */
export function paintPatch(sheet, y, { u0 = 0, v0 = 0 } = {}) {
  const soft = 0.004, ground = ['asphalt', 'concrete'].includes(y.material), { wear, seed } = y;
  sheet.adjust((su, sv, c) => {
    const u = su + u0, v = sv + v0, d = y.inside(u, v);
    if (d < -0.07) return null;
    let a = step(-soft, soft, d), k;
    if (y.edge.kind === 'smear') a = Math.max(a, 0.5 * step(-0.028, -0.004, d) * step(0.6, 0.7, noise(u * 21, v * 21, seed + 1))); // a little slop over the neighbours
    if (ground && wear > 0.55) a *= 1 - step(1.12 - 0.42 * wear, 1.17 - 0.42 * wear, fbm(u * 4.2, v * 4.2, seed + 2) + 0.3 * Math.exp(-Math.max(0, d) / 0.05)); // bites out of an old patch
    let lit = 0;
    if (y.edge.kind === 'cut' || y.edge.kind === 'formed') lit = -58 * Math.exp(-((d / 0.011) ** 2));
    if (y.edge.kind === 'cut' && y.material === 'asphalt') lit -= 26 * Math.exp(-(((d - 0.01) / 0.028) ** 2)) * noise(u * 12, v * 12, seed + 3); // bitumen run along the joint
    if (y.edge.kind === 'broken') { lit = -64 * step(0.05, 0, d) * step(-0.004, 0.004, d); if (d < 0 && d > -0.016) return [c[0] + 26, c[1] + 24, c[2] + 20, c[3]]; } // thickness of the render: shadow inside, pale lip outside
    if (d > 0) lit -= 13 * Math.exp(-d / 0.05); // dirt gathers against the edge
    if (a <= 0.003) return lit < -2 && c[3] > 0.02 ? [c[0] + lit * 0.6, c[1] + lit * 0.6, c[2] + lit * 0.6, c[3]] : null;
    k = y.fill(u, v);
    if (ground && wear > 0.3) { // map cracks
      const bent = 0.35 * noise(u * 9, v * 9, seed + 4), q = cells(u * 3.4 + bent, v * 3.4 - bent, seed + 5), z = step(0.42, 0.62, fbm(u * 1.7, v * 1.7, seed + 6));
      lit -= 40 * step(0.05, 0.012, q) * z * clamp01(wear * 1.3 - 0.2);
    }
    const o = a + c[3] * (1 - a);
    return [0, 1, 2].map((i) => ((k[i] + lit) * a + c[i] * c[3] * (1 - a)) / o).concat(o);
  });
}

/**
 * Lays repairs on a ground or wall frame (local x to the right, y up the surface, z out of it).
 * events run oldest first. Returns the results, so height steps can be read and stated.
 * base: true also paints the surface itself (a whole relaid panel); otherwise only the repairs show.
 */
export function applyPatches(kit, parent, surface, events, { x = 0, y = 0, ppm = 190, base = false, after = null, lift = 0.003, name = 'patches' } = {}) {
  const list = events.map((e, i) => planPatch(surface, { seed: (surface.seed ?? 1) * 101 + i * 17, ...e })), g = kit.anchor(parent, name, x, y, 0);
  const proud = Math.max(0, ...list.map((k) => Math.min(k.heightStep, 0.012)));
  const paint = (s) => {
    if (base) { const m = material(surface.kind, surface.options); s.each((u, v) => m(u, v)); if (surface.wash) s.adjust((u, v, c) => surface.wash(u, v, c)); }
    for (const k of list) paintPatch(s, k);
    after?.(s, list);
  };
  if (base) kit.piece(g, new kit.T.PlaneGeometry(surface.w, surface.h), [[0, 4, kit.face(surface.w, surface.h, paint, { ppm }), false]], 'matte', 0, 0, lift, false);
  else kit.decal(g, surface.w, surface.h, paint, { ppm, lift: lift + proud * 0.5 });
  g.userData.nxPatches = list.map(({ inside, outline, fill, ...k }) => k);
  return list;
}
