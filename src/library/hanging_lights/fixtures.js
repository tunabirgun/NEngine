/**
 * Forms of the hung fixtures. Each spec is drawn in its own frame: the top of the suspension ring
 * is at `y = 0`, everything hangs below it and touches what carries it, `+Z` is the front. Sizes follow the cited objects; sections of
 * bars and castings are chosen so that the modelled metal and glass weigh what the object weighs.
 *
 * Fields: `hang` (`chain`, `rod`, `cord`, `wires`) and its `bar` radius, `drop` typical distance
 * from ceiling to lowest point, `drag` coefficient times frontal area (m^2, assumed), `medium`
 * for the damping envelope, `bank` options of the light sources, and `build(c)`.
 */

import * as T from '../../core/three.js';
import { beadGeometry, finish, glass, patchGeometry, placed, revolveGeometry, smoothProfile, sweepGeometry, turnedGeometry } from '../vessels/forms.js';

const PI = Math.PI;
const TAU = PI * 2;

const ringPoints = (r, y, n = 24, cx = 0, cz = 0) => Array.from({ length: n }, (_, i) => [cx + r * Math.sin((i / n) * TAU), y, cz + r * Math.cos((i / n) * TAU)]);
// Flat hoop: `tall` metres high, `deep` metres across the band.
const hoop = (K, r, y, tall, deep, { n = 28, cx = 0, cz = 0, radial = 8 } = {}) => sweepGeometry(K, ringPoints(r, y, n, cx, cz), { width: tall, thick: deep, side: [0, 1, 0], closed: true, tubular: n * 2, radial });
const bar = (K, a, b, r, radial = 8) => sweepGeometry(K, [a, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], b], { width: r * 2, radial, tubular: 4 });
// Arm in the meridian plane from `[radius, y]` points, tapering outward.
const arm = (K, points, r0, r1 = r0, opts = {}) => sweepGeometry(K, points.map(([r, y]) => [0, y, r]), { width: (u) => 2 * (r0 + (r1 - r0) * u), side: [1, 0, 0], radial: 10, tubular: points.length * 6, ...opts });
const circle = (n, r, y, phase = 0) => Array.from({ length: n }, (_, i) => ({ x: r * Math.sin(phase + (i / n) * TAU), y, z: r * Math.cos(phase + (i / n) * TAU), turn: phase + (i / n) * TAU }));

// Upright ring that a chain link passes through, its top at `y = 0` unless `top` says otherwise.
// `c.hang` tells the chain where the wire of the ring runs.
function eye(c, part, material, r, wire, top = 0) {
  const y = top - r - wire / 2;
  c.add(part, material, hoop(c.K, r, 0, wire, wire, { n: 18 }), placed(0, y, 0, PI / 2, 0, 0));
  c.hang = { y: y + r, wire: wire / 2 };
}
// Point `[radius, y]` of an arm drawn from `points`, where it crosses a radius on its way out.
function onArm(points, radius) {
  const curve = new T.CatmullRomCurve3(points.map(([r, y]) => new T.Vector3(0, y, r)));
  let best = null;
  for (let i = 0; i <= 200; i++) { const p = curve.getPoint(i / 200); if (!best || Math.abs(p.z - radius) < Math.abs(best.z - radius)) best = p; }
  return [best.z, best.y];
}

// Closed thin shell of revolution from an open outer line, `t` metres thick.
function shell(K, points, t, segs = 48) {
  const outer = smoothProfile(points, 0.012);
  const inner = outer.map((p, i) => {
    const a = outer[Math.max(0, i - 1)];
    const b = outer[Math.min(outer.length - 1, i + 1)];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [Math.max(1e-4, p[0] - ((b[1] - a[1]) / len) * t), p[1] + ((b[0] - a[0]) / len) * t, 0, 0];
  }).reverse();
  const fix = (p, c) => [p[0], p[1], p[0], c];
  return revolveGeometry(K, [...outer.map((p, i) => fix(p, i === 0 || i === outer.length - 1 ? 1 : p[3])), ...inner.map((p, i) => fix(p, i === 0 || i === inner.length - 1 ? 1 : 0))], { segs });
}

// Drip pan with a candle socket; the pan's underside sits at y = 0 and the candle at `cup`.
const pan = (K, r, { cup = 0.026, bore = 0.0125 } = {}) => turnedGeometry(K, [[0, -0.006], [0.006, -0.006], [0.007, 0], [r * 0.7, 0.002], [r, 0.009], [r * 0.98, 0.0105], [r * 0.6, 0.0055], [0.011, 0.006], [0.0095, 0.012], [bore * 1.25, cup * 0.8], [bore * 1.3, cup + 0.008], [bore * 1.02, cup + 0.008], [bore * 1.01, cup], [0, cup]], 20);
export const PAN_CUP = 0.026;

// Six-sided pear drop hanging from its narrow end.
const cutDrop = (K, h, r) => revolveGeometry(K, [[0, 0], [r * 0.25, 0, r * 0.25, 1], [r, -h * 0.62, r, 1], [0, -h]], { segs: 6 });

// Vertical glow profile for translucent shades, bright where the lamp is near.
function glowMap(stops) {
  const n = 64;
  const data = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const v = i / (n - 1);
    let k = 1;
    while (k < stops.length - 1 && v > stops[k][0]) k++;
    const [a, b] = [stops[k - 1], stops[k]];
    const u = Math.min(1, Math.max(0, (v - a[0]) / (b[0] - a[0])));
    const s = u * u * (3 - 2 * u);
    data.fill(Math.round(255 * (a[1] + (b[1] - a[1]) * s)), i * 4, i * 4 + 3);
    data[i * 4 + 3] = 255;
  }
  const map = new T.DataTexture(data, 1, n, T.RGBAFormat);
  map.magFilter = map.minFilter = T.LinearFilter;
  map.colorSpace = T.SRGBColorSpace;
  map.needsUpdate = true;
  return map;
}

// Restates the V coordinate of a form as its height share, for `glowMap`.
function heightUv(geo) {
  geo.computeBoundingBox();
  const { min, max } = geo.boundingBox;
  const p = geo.attributes.position;
  const uv = geo.attributes.uv;
  for (let i = 0; i < p.count; i++) uv.setY(i, (p.getY(i) - min.y) / (max.y - min.y));
  return geo;
}

/** Translucent lit material of one fixture; `rest` is its glow in the authored look. */
function shade(c, name, color, glow, { rest = 0.5, stops = [[0, 0.6], [0.5, 1], [1, 0.6]], roughness = 0.7 } = {}) {
  const m = new T.MeshStandardMaterial({ color: c.K.blend(color, c.K.palette.ash, 0.06), roughness, metalness: 0, emissive: new T.Color(glow), emissiveIntensity: rest, emissiveMap: glowMap(stops) });
  m.name = `${c.name}.${name}`;
  c.panels.push({ material: m, rest });
  return m;
}

export const FIXTURES = {
  polycandelon: {
    H: 0.355, hang: 'chain', bar: 0.0022, link: 0.026, drop: 1.6, drag: 0.02, medium: 'metal', travel: true,
    bank: { kind: 'oil', source: 'olive_oil_lamp', flameScale: 0.95 },
    build(c) {
      const { K } = c;
      const m = finish(K, 'copper_dark');
      const y = -0.24;
      const n = 8;
      c.add('plate', m, hoop(K, 0.028, y, 0.0045, 0.0085, { n: 14 }));
      c.add('plate', m, hoop(K, 0.0785, y, 0.0045, 0.006, { n: 28 }));
      c.around('plate', m, hoop(K, 0.0245, y, 0.0045, 0.0065, { n: 14, cz: 0.1045 }), n);
      c.around('plate', m, sweepGeometry(K, [[0, y, 0.03], [0, y, 0.055], [0, y, 0.081]], { width: 0.0045, thick: 0.0075, side: [0, 1, 0], radial: 8 }), n);
      // Small crosses between the lamp rings.
      const cross = sweepGeometry(K, [[-0.011, y, 0.114], [0, y, 0.1145], [0.011, y, 0.114]], { width: 0.0045, thick: 0.006, side: [0, 1, 0], radial: 8 });
      c.around('plate', m, cross, n, null, PI / n);
      c.around('plate', m, sweepGeometry(K, [[0, y, 0.08], [0, y, 0.1], [0, y, 0.126]], { width: 0.0045, thick: 0.006, side: [0, 1, 0], radial: 8 }), n, null, PI / n);
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * TAU + PI / 8;
        const at = (u) => [0.0785 * (1 - u) * Math.sin(a), y + 0.18 * u, 0.0785 * (1 - u) * Math.cos(a)];
        c.add('stay', m, bar(K, at(0), at(0.94), 0.0016));
        for (const u of [0.33, 0.66]) c.add('stay', m, beadGeometry(0.0095, 0.0095, 0.0022, 14), placed(...at(u), 0, a, 0));
      }
      c.add('stay', m, turnedGeometry(K, [[0, -0.075], [0.006, -0.072], [0.0085, -0.062], [0.004, -0.052], [0.0025, -0.03], [0.0025, -0.014], [0, -0.014]], 12));
      eye(c, 'stay', m, 0.0075, 0.003);
      const cupLine = [[0.004, -0.078, null, 1], [0.007, -0.074], [0.0125, -0.045], [0.0185, -0.012], [0.0245, 0.008], [0.0262, 0.02]];
      c.around('lamp', glass(K, { name: 'lamp_green', tint: '#B9CDB2', body: 0.16, rim: 0.85 }), shell(K, cupLine, 0.0014, 20), n, placed(0, y, 0.1045));
      const oil = K.mat('#A8893C', 0.12, 0, { transparent: true, opacity: 0.75, depthWrite: false, name: 'liquid.oil' });
      c.around('oil', oil, turnedGeometry(K, [[0, -0.07], [0.0055, -0.069], [0.011, -0.043], [0.0165, -0.013], [0, -0.013]], 16), n, placed(0, y, 0.1045));
      return circle(n, 0.1045, y - 0.011);
    },
  },

  iron_ring: {
    H: 0.974, hang: 'chain', bar: 0.0042, link: 0.05, drop: 2.2, drag: 0.06, medium: 'metal', travel: true,
    bank: { kind: 'candle', source: 'beeswax_candle', candle: { radius: 0.0115, height: 0.17 } },
    build(c) {
      const { K } = c;
      const m = finish(K, 'black_iron');
      const y = -0.915;
      c.add('hoop', m, sweepGeometry(K, ringPoints(0.196, y, 36), { width: 0.036, thick: 0.0088, side: [0, 1, 0], closed: true, tubular: 72, radial: 8 }));
      c.add('hoop', m, hoop(K, 0.196, y + 0.02, 0.0065, 0.013, { n: 36 }));
      c.add('hoop', m, hoop(K, 0.196, y - 0.02, 0.0065, 0.013, { n: 36 }));
      // Three uprights lean in to a collar below the ring, as on the Gothic hangers.
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * TAU + PI / 6;
        const p = (r, h) => [r * Math.sin(a), h, r * Math.cos(a)];
        c.add('rod', m, sweepGeometry(K, [p(0.196, y - 0.022), p(0.19, -0.7), p(0.168, -0.42), p(0.105, -0.2), p(0.022, -0.085)], { width: 0.0195, thick: 0.0155, tubular: 30, radial: 8, side: [Math.cos(a), 0, -Math.sin(a)] }));
        c.add('rod', m, beadGeometry(0.0155, 0.011, 0.0155, 10), placed(...p(0.1885, -0.66)));
      }
      c.add('collar', m, turnedGeometry(K, [[0, -0.115], [0.013, -0.112], [0.031, -0.092], [0.034, -0.082], [0.02, -0.068], [0.011, -0.05], [0.0085, -0.032], [0, -0.03]], 20));
      eye(c, 'collar', m, 0.016, 0.007);
      // Cresting: plain pointed leaves standing on the hoop.
      const leaf = sweepGeometry(K, [[0, 0, 0], [0, 0.018, 0.0015], [0, 0.036, 0.004], [0, 0.056, 0.001]], { width: (u) => 0.004 + 0.021 * Math.sin(PI * Math.min(1, u * 1.02)) ** 1.4, thick: 0.0042, side: [1, 0, 0], radial: 8 });
      c.around('crest', m, leaf, 12, placed(0, y + 0.02, 0.196), PI / 12);
      c.around('bracket', m, sweepGeometry(K, [[0, y - 0.014, 0.196], [0, y - 0.03, 0.212], [0, y - 0.01, 0.2205], [0, y + 0.012, 0.2205]], { width: 0.0088, radial: 8 }), 6);
      c.around('pan', m, pan(K, 0.0275, { cup: 0.018, bore: 0.0115 }), 6, placed(0, y + 0.014, 0.2205));
      c.around('crest', m, beadGeometry(0.0075, 0.014, 0.0075, 8), 6, placed(0, y - 0.045, 0.2115));
      return circle(6, 0.2205, y + 0.032);
    },
  },

  cross_beam: {
    H: 0.62, hang: 'chain', bar: 0.0045, link: 0.055, drop: 1.9, drag: 0.09, medium: 'metal', travel: true,
    bank: { kind: 'candle', source: 'tallow_candle', candle: { radius: 0.0125, height: 0.15, wax: 'tallow' } },
    build(c) {
      const { K } = c;
      const iron = finish(K, 'black_iron');
      const y = -0.56;
      c.add('beam', K.m.oak, c.block(1.12, 0.074, 0.082), placed(0, y, 0));
      for (const s of [1, -1]) c.add('beam', K.m.oak, c.block(0.519, 0.074, 0.082), placed(0, y, s * 0.3005, 0, PI / 2, 0));
      // Cross lashed by an iron strap, with an eye on each arm.
      c.add('strap', iron, c.block(0.2, 0.006, 0.05), placed(0, y + 0.04, 0));
      c.add('strap', iron, c.block(0.05, 0.006, 0.2), placed(0, y + 0.0405, 0));
      c.add('strap', iron, c.block(0.2, 0.006, 0.05), placed(0, y - 0.04, 0));
      const stay = bar(K, [0, y + 0.043, 0.363], [0, -0.03, 0.024], 0.0042);
      c.around('stay', iron, stay, 4, null, 0);
      c.around('strap', iron, c.block(0.04, 0.09, 0.092), 4, placed(0, y, 0.36));
      // The four stays are welded to a flat ring, and the ring to the eye.
      c.add('stay', iron, hoop(K, 0.024, -0.028, 0.0085, 0.0085, { n: 16 }));
      eye(c, 'stay', iron, 0.0215, 0.0075);
      const cup = pan(K, 0.034, { cup: 0.02, bore: 0.0128 });
      c.around('pan', iron, cup, 4, placed(0, y + 0.041, 0.51));
      c.around('pan', iron, cup, 4, placed(0, y + 0.041, 0.16));
      return [...circle(4, 0.51, y + 0.061), ...circle(4, 0.16, y + 0.061)];
    },
  },

  latten_branch: {
    H: 0.981, hang: 'chain', bar: 0.004, link: 0.045, drop: 2.1, drag: 0.14, medium: 'metal', travel: true,
    bank: { kind: 'candle', source: 'beeswax_candle', candle: { radius: 0.011, height: 0.15 } },
    build(c) {
      const { K } = c;
      const m = finish(K, 'latten');
      eye(c, 'stem', m, 0.017, 0.0075);
      // Standing angel of the finial, reduced to robe, head and two folded wings.
      c.add('stem', m, turnedGeometry(K, [[0, -0.032], [0.007, -0.034], [0.0085, -0.045], [0.016, -0.052], [0.0185, -0.066], [0.0155, -0.08], [0.0105, -0.088], [0.022, -0.1], [0.0265, -0.118], [0.0245, -0.16], [0.029, -0.205], [0.0355, -0.246], [0.0385, -0.252], [0.0385, -0.262], [0, -0.262]], 24));
      for (const s of [1, -1]) c.add('stem', m, sweepGeometry(K, [[s * 0.016, -0.1, -0.012], [s * 0.042, -0.112, -0.024], [s * 0.044, -0.16, -0.028], [s * 0.026, -0.222, -0.024]], { width: (u) => 0.012 + 0.022 * Math.sin(PI * u), thick: 0.007, side: [1, 0, 0], radial: 8 }));
      c.add('stem', m, turnedGeometry(K, [[0, -0.26], [0.03, -0.262], [0.034, -0.275], [0.024, -0.288], [0.0215, -0.32], [0.026, -0.335], [0.0235, -0.352], [0.0215, -0.395], [0.034, -0.412], [0.044, -0.428], [0.044, -0.452], [0.03, -0.466], [0.0235, -0.48], [0.022, -0.55], [0.0285, -0.566], [0.026, -0.584], [0.044, -0.604], [0.0735, -0.62], [0.078, -0.634], [0.0735, -0.65], [0.056, -0.676], [0.04, -0.712], [0.033, -0.75], [0.028, -0.8], [0.034, -0.818], [0.026, -0.842], [0.013, -0.868], [0.0085, -0.89], [0, -0.894]], 32));
      c.add('stem', m, hoop(K, 0.0375, 0, 0.0085, 0.0085, { n: 20 }), placed(0, -0.9345, 0, PI / 2, 0, 0));
      const tiers = [[6, 0.375, -0.585, -0.635, 0.0052], [6, 0.2, -0.388, -0.44, 0.0044]];
      const points = [];
      tiers.forEach(([n, r, top, hub, thick], k) => {
        const phase = k ? PI / 6 : 0;
        const low = hub - 0.075 * (r / 0.375);
        const line = [[0.03, hub], [r * 0.32, hub + 0.008], [r * 0.56, low + 0.012], [r * 0.82, low + 0.006], [r * 1.0, low + 0.04], [r, top - 0.004]];
        c.around('branch', m, arm(K, line, thick * 1.15, thick * 0.9, { tubular: 28 }), n, null, phase);
        // Leaf cusps along the branch.
        for (const [u, a] of [[0.34, 0.2], [0.56, PI], [0.8, PI], [0.9, 0.4]]) {
          const [reach, v] = onArm(line, r * u);
          c.around('branch', m, sweepGeometry(K, [[0, 0, 0], [0, 0.012, 0.002], [0, 0.026, 0]], { width: (q) => 0.003 + 0.012 * Math.sin(PI * q), thick: 0.0036, side: [0, 0, 1], radial: 6, tubular: 6 }), n, placed(0, v, reach, a, 0, 0), phase);
        }
        c.around('pan', m, pan(K, k ? 0.034 : 0.043), n, placed(0, top, r), phase);
        points.push(...circle(n, r, top + PAN_CUP, phase));
      });
      return points;
    },
  },

  brass_ball: {
    H: 1.28, hang: 'chain', bar: 0.0055, link: 0.06, drop: 3.0, drag: 0.35, medium: 'metal', travel: true,
    bank: { kind: 'candle', source: 'beeswax_candle', candle: { radius: 0.012, height: 0.18 } },
    build(c) {
      const { K } = c;
      const m = finish(K, 'latten');
      eye(c, 'stem', m, 0.028, 0.0125);
      c.add('stem', m, turnedGeometry(K, [[0, -0.05], [0.014, -0.052], [0.017, -0.07], [0.036, -0.088], [0.041, -0.112], [0.028, -0.138], [0.0185, -0.158], [0.0165, -0.21], [0.026, -0.226], [0.05, -0.262], [0.0585, -0.304], [0.05, -0.345], [0.03, -0.376], [0.022, -0.392], [0.03, -0.408], [0.07, -0.424], [0.074, -0.446], [0.07, -0.462], [0.034, -0.474], [0.0245, -0.496], [0.0285, -0.55], [0.049, -0.596], [0.054, -0.628], [0.039, -0.662], [0.03, -0.676], [0.088, -0.694], [0.094, -0.722], [0.088, -0.744], [0.042, -0.76], [0.03, -0.782], [0.027, -0.812], [0.046, -0.83], [0.05, -0.846], [0.036, -0.862], [0, -0.864]], 40));
      c.add('globe', m, turnedGeometry(K, [[0, -0.857], [0.044, -0.8615], [0.0935, -0.888], [0.1305, -0.93], [0.149, -0.979], [0.1525, -1.012], [0.149, -1.045], [0.1305, -1.094], [0.0935, -1.136], [0.044, -1.1625], [0, -1.167]], 48, 0.01));
      c.add('stem', m, turnedGeometry(K, [[0, -1.158], [0.034, -1.162], [0.0385, -1.176], [0.021, -1.19], [0.0195, -1.2], [0.0275, -1.216], [0.0225, -1.236], [0.0085, -1.256], [0.0095, -1.266], [0.0055, -1.278], [0, -1.28]], 24));
      const points = [];
      const tier = (n, r, top, hub, dip, thick, phase) => {
        // Swooping S from the hub, with the small counter-scroll of the Low Countries type.
        const line = [[0.07, hub], [r * 0.2, hub + 0.062], [r * 0.34, hub + 0.05], [r * 0.47, hub - 0.03], [r * 0.64, dip], [r * 0.84, dip + 0.004], [r * 0.985, dip + 0.055], [r, top - 0.004]];
        c.around('branch', m, arm(K, line, thick, thick * 0.78, { tubular: 36 }), n, null, phase);
        const curl = Array.from({ length: 9 }, (_, i) => { const a = (i / 8) * 1.55 * PI; const q = 0.034 * (1 - 0.055 * i); return [r * 0.3 + q * Math.sin(a) + 0.012, -q * Math.cos(a)]; });
        // The scroll springs from the underside of the arm.
        const crest = curl.reduce((a, b) => (b[1] > a[1] ? b : a));
        const lift = onArm(line, crest[0])[1] - thick * 0.9 - crest[1];
        for (const p of curl) p[1] += lift;
        c.around('branch', m, arm(K, curl, thick * 0.62, thick * 0.4, { tubular: 26 }), n, null, phase);
        c.around('pan', m, pan(K, 0.052, { cup: 0.032, bore: 0.0125 }), n, placed(0, top, r), phase);
        points.push(...circle(n, r, top + 0.032, phase));
      };
      tier(12, 0.598, -0.7, -0.722, -0.852, 0.0088, 0);
      tier(12, 0.4, -0.4, -0.446, -0.548, 0.0074, PI / 12);
      return points;
    },
  },

  cut_crystal: {
    H: 1.62, hang: 'chain', bar: 0.005, link: 0.05, drop: 2.9, drag: 0.6, medium: 'glass', travel: true,
    bank: { kind: 'candle', source: 'beeswax_candle', candle: { radius: 0.0115, height: 0.17 } },
    build(c) {
      const { K } = c;
      const clear = glass(K, { name: 'cut_stem', tint: '#EEF1EE', body: 0.2, rim: 0.9, cut: true, roughness: 0.05 });
      const smooth = glass(K, { name: 'cut_arm', tint: '#EEF1EE', body: 0.22, rim: 0.92, roughness: 0.05 });
      const metal = finish(K, 'silver_plate');
      c.add('rod', metal, turnedGeometry(K, [[0, -0.032], [0.011, -0.032], [0.011, -1.4], [0, -1.4]], 14, 0.4));
      eye(c, 'rod', metal, 0.02, 0.009);
      // Canopy, baluster, receiver bowl and pendant ball: twelve-sided cut glass.
      const cut = (pts, segs = 12) => revolveGeometry(K, [[0, pts[0][1]], ...pts.map((p) => [...p, null, 1]), [0, pts[pts.length - 1][1]]], { segs });
      c.add('stem', clear, cut([[0.03, -0.1], [0.09, -0.112], [0.155, -0.15], [0.168, -0.162], [0.15, -0.163], [0.085, -0.135], [0.03, -0.128]]));
      c.add('stem', clear, cut([[0.02, -0.2], [0.046, -0.225], [0.056, -0.27], [0.04, -0.315], [0.02, -0.34]]));
      c.add('stem', clear, cut([[0.022, -0.355], [0.05, -0.4], [0.079, -0.49], [0.083, -0.56], [0.062, -0.64], [0.03, -0.69]]));
      c.add('stem', clear, cut([[0.024, -0.705], [0.052, -0.735], [0.055, -0.765], [0.026, -0.79]]));
      c.add('stem', clear, cut([[0.05, -0.93], [0.118, -0.95], [0.168, -0.99], [0.158, -1.02], [0.1, -1.075], [0.04, -1.1]]));
      c.add('stem', clear, cut([[0.02, -1.13], [0.048, -1.165], [0.064, -1.22], [0.048, -1.275], [0.018, -1.31]]));
      c.add('rod', metal, turnedGeometry(K, [[0, -0.795], [0.05, -0.8], [0.056, -0.83], [0.05, -0.86], [0.03, -0.872], [0.05, -0.888], [0.056, -0.91], [0.05, -0.93], [0, -0.934]], 24));
      const points = [];
      const sites = [];
      const tier = (n, r, top, hub, dip, thick, phase) => {
        c.around('arm', smooth, arm(K, [[0.045, hub], [r * 0.24, hub + 0.012], [r * 0.44, dip + 0.012], [r * 0.68, dip], [r * 0.9, dip + 0.05], [r, top - 0.006]], thick, thick * 0.8, { radial: 8, tubular: 30 }), n, null, phase);
        c.around('pan', smooth, turnedGeometry(K, [[0, -0.01], [0.012, -0.01], [0.018, 0.004], [0.05, 0.004], [0.062, 0.013], [0.061, 0.017], [0.03, 0.011], [0.013, 0.012], [0.0165, 0.036], [0.0125, 0.044], [0.0123, 0.032], [0, 0.032]], 20), n, placed(0, top, r), phase);
        points.push(...circle(n, r, top + 0.032, phase));
        for (const p of circle(n, r, top + 0.008, phase)) sites.push(p);
      };
      tier(8, 0.67, -0.92, -0.905, -1.09, 0.0125, 0);
      tier(4, 0.36, -0.7, -0.83, -0.8, 0.0105, PI / 8);
      // Hanging drops: one swinging group per level, each drop on its own ring.
      const drop = cutDrop(K, 0.075, 0.0105);
      const levels = [
        { y: -0.914, depth: 0.914, at: sites.slice(0, 8).flatMap((p) => circle(6, 0.056, 0).map((q) => [p.x + q.x, 0, p.z + q.z])) },
        { y: -0.694, depth: 0.694, at: sites.slice(8).flatMap((p) => circle(6, 0.056, 0).map((q) => [p.x + q.x, 0, p.z + q.z])) },
        { y: -0.163, depth: 0.163, at: circle(12, 0.158, 0).map((q) => [q.x, 0, q.z]) },
        { y: -1.02, depth: 1.02, at: circle(12, 0.155, 0, PI / 12).map((q) => [q.x, 0, q.z]) },
      ];
      for (const l of levels) c.drops({ ...l, length: 0.075, geometry: drop, material: clear });
      c.add('pear', clear, cutDrop(K, 0.13, 0.026), placed(0, -1.325, 0, 0, 0, 0, [1.3, 1.6, 1.3]));
      // Swags of beads threaded on wire from the canopy to the lower arms.
      const bead = beadGeometry(0.0078, 0.0078, 0.0078, 6);
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * TAU;
        const at = (u) => { const r = 0.16 + (0.67 - 0.16) * u; return [r * Math.sin(a), -0.158 + (-0.905 + 0.158) * u - 0.15 * Math.sin(PI * u), r * Math.cos(a)]; };
        c.add('thread', metal, sweepGeometry(K, Array.from({ length: 13 }, (_, k) => at(k / 12)), { width: 0.0018, radial: 5, tubular: 38 }));
        for (let k = 1; k < 19; k++) c.add('swag', clear, bead, placed(...at(k / 19), 0, a, 0));
      }
      return points;
    },
  },

  mosque_lamp: {
    H: 0.768, hang: 'chain', bar: 0.0026, link: 0.032, drop: 1.9, drag: 0.03, medium: 'glass', travel: true,
    bank: { kind: 'oil', source: 'olive_oil_lamp', lumens: 24, flameScale: 1.15 },
    build(c) {
      const { K } = c;
      const top = -0.45;
      const line = [[0.056, -0.318, null, 1], [0.0615, -0.312], [0.056, -0.302], [0.037, -0.28], [0.031, -0.262], [0.036, -0.25], [0.066, -0.236], [0.099, -0.213], [0.112, -0.186], [0.1065, -0.16], [0.08, -0.132], [0.0605, -0.116], [0.0575, -0.106], [0.066, -0.085], [0.086, -0.04], [0.1045, 0]].map(([r, y, z, k]) => [r, y + top, z, k]);
      const body = shade(c, 'glass', '#C2AE84', '#FFC27A', { rest: 0.34, stops: [[0, 0.12], [0.3, 0.55], [0.62, 1], [0.85, 0.7], [1, 0.5]], roughness: 0.3 });
      c.add('glass', body, heightUv(shell(K, line, 0.0035, 56)));
      c.add('glass', body, turnedGeometry(K, [[0, top - 0.268], [0.03, top - 0.266], [0.03, top - 0.258], [0, top - 0.256]], 24));
      // Enamel in broad bands: opaque cobalt and gilt over translucent honey glass.
      const dense = smoothProfile(line, 0.006);
      const blue = finish(K, 'cobalt');
      const gold = shade(c, 'gilding', '#B98F4A', '#E0A95A', { rest: 0.22, stops: [[0, 1], [1, 1]], roughness: 0.4 });
      const raise = (v) => (typeof v === 'function' ? (u) => v(u) + top : v + top);
      const band = (mat, lo, hi, opts = {}) => c.add('enamel', mat, patchGeometry(K, dense, { lower: raise(lo), upper: raise(hi), lift: 0.0005, sink: 0.0008, ...opts }));
      band(blue, -0.082, -0.014);
      band(gold, -0.0125, -0.007);
      band(gold, -0.091, -0.086);
      band(gold, -0.23, -0.225);
      for (let i = 0; i < 6; i++) {
        const mid = (i / 6) * TAU;
        const half = 0.3;
        band(blue, (u) => -0.186 - 0.027 * Math.sqrt(Math.max(0, 1 - (2 * u - 1) ** 2)), (u) => -0.186 + 0.027 * Math.sqrt(Math.max(0.002, 1 - (2 * u - 1) ** 2)), { from: mid - half, to: mid + half, across: 20 });
        band(gold, (u) => -0.048 - 0.02 * Math.sqrt(Math.max(0, 1 - (2 * u - 1) ** 2)), (u) => -0.048 + 0.02 * Math.sqrt(Math.max(0.002, 1 - (2 * u - 1) ** 2)), { from: mid - 0.24, to: mid + 0.24, across: 18, lift: 0.0011 });
        const loop = sweepGeometry(K, [[0, -0.148, 0.092], [0, -0.15, 0.11], [0, -0.17, 0.1185], [0, -0.19, 0.108]].map(([x, y, z]) => [x, y + top, z]), { width: 0.0075, radial: 8 });
        c.add('loop', gold, loop, placed(0, 0, 0, 0, mid + PI / 6, 0));
      }
      const chain = finish(K, 'latten');
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * TAU + PI / 6;
        c.add('stay', chain, bar(K, [0.112 * Math.sin(a), top - 0.156, 0.112 * Math.cos(a)], [0.012 * Math.sin(a), -0.04, 0.012 * Math.cos(a)], 0.0018));
      }
      c.add('stay', chain, turnedGeometry(K, [[0, -0.054], [0.015, -0.05], [0.0235, -0.036], [0.017, -0.026], [0.006, -0.02], [0, -0.019]], 18));
      eye(c, 'stay', chain, 0.0095, 0.004);
      // Oil vessel held inside at the neck.
      c.add('oil', finish(K, 'copper_dark'), turnedGeometry(K, [[0, top - 0.168], [0.012, top - 0.166], [0.0165, top - 0.15], [0.0165, top - 0.142], [0.012, top - 0.142], [0.011, top - 0.148], [0, top - 0.148]], 16));
      // Three wires carry it from the lip of the lamp, down through the neck.
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * TAU;
        c.add('stay', chain, sweepGeometry(K, [[0.0155, -0.146], [0.047, -0.108], [0.072, -0.05], [0.1025, -0.002]].map(([r, y]) => [r * Math.sin(a), y + top, r * Math.cos(a)]), { width: 0.0018, radial: 6, tubular: 18 }));
      }
      return [{ x: 0, y: top - 0.142, z: 0 }];
    },
  },

  gasolier: {
    H: 0.87, hang: 'rod', bar: 0.0085, drop: 1.45, drag: 0.12, medium: 'metal', rigid: true,
    bank: { kind: 'gas', source: 'gas_flame', lumens: 150 },
    build(c) {
      const { K } = c;
      const m = finish(K, 'latten');
      const dark = finish(K, 'bronze_paint');
      c.add('stem', m, turnedGeometry(K, [[0, 0], [0.0095, 0], [0.0095, -0.12], [0.02, -0.132], [0.024, -0.15], [0.014, -0.17], [0.0105, -0.19], [0.0105, -0.31], [0.024, -0.326], [0.0385, -0.352], [0.058, -0.4], [0.06, -0.44], [0.044, -0.478], [0.026, -0.498], [0.034, -0.51], [0.06, -0.522], [0.066, -0.55], [0.06, -0.578], [0.036, -0.594], [0.022, -0.618], [0.03, -0.65], [0.036, -0.69], [0.027, -0.735], [0.014, -0.77], [0.019, -0.795], [0.0145, -0.825], [0.006, -0.85], [0, -0.87]], 36));
      c.add('collar', dark, turnedGeometry(K, [[0, -0.404], [0.0595, -0.404], [0.0625, -0.42], [0.0595, -0.436], [0, -0.436]], 36));
      const r = 0.352;
      const n = 5;
      const tip = -0.468;
      c.around('branch', m, arm(K, [[0.055, -0.55], [r * 0.34, -0.522], [r * 0.52, -0.56], [r * 0.72, -0.618], [r * 0.93, -0.604], [r, -0.56], [r, tip - 0.02]], 0.0082, 0.0072, { tubular: 34 }), n);
      const curl = Array.from({ length: 10 }, (_, i) => { const a = 0.5 * PI + (i / 9) * 1.6 * PI; const q = 0.036 * (1 - 0.06 * i); return [r * 0.56 + q * Math.cos(a), -0.527 + q * Math.sin(a)]; });
      c.around('branch', m, arm(K, curl, 0.0045, 0.003, { tubular: 26 }), n);
      // Burner: gallery, tap key and tip.
      c.around('burner', dark, turnedGeometry(K, [[0, tip - 0.07], [0.012, tip - 0.068], [0.015, tip - 0.056], [0.009, tip - 0.044], [0.03, tip - 0.036], [0.036, tip - 0.028], [0.03, tip - 0.027], [0.008, tip - 0.024], [0.0052, tip - 0.012], [0.0052, tip], [0, tip]], 20), n, placed(0, 0, r));
      c.around('tap', m, beadGeometry(0.013, 0.007, 0.0028, 10), n, placed(0, tip - 0.09, r + 0.016));
      c.around('tap', m, bar(K, [0, tip - 0.09, r], [0, tip - 0.09, r + 0.012], 0.0028), n);
      const globe = shade(c, 'globe', '#E2DCCD', '#FFD9A0', { rest: 0.34, stops: [[0, 0.35], [0.45, 1], [0.8, 0.5], [1, 0.25]], roughness: 0.45 });
      globe.transparent = true;
      globe.opacity = 0.5;
      globe.depthWrite = false;
      c.around('globe', globe, heightUv(shell(K, [[0.031, tip - 0.029, null, 1], [0.05, tip - 0.012], [0.0725, tip + 0.03], [0.0755, tip + 0.062], [0.066, tip + 0.098], [0.0505, tip + 0.122], [0.049, tip + 0.132], [0.054, tip + 0.14]], 0.0022, 32)), n, placed(0, 0, r));
      c.frames.handle = circle(n, r + 0.02, tip - 0.09).map((p, i) => ({ name: `tap${i + 1}`, at: [p.x, p.y, p.z], y: [Math.cos(p.turn), 0, -Math.sin(p.turn)], z: [Math.sin(p.turn), 0, Math.cos(p.turn)], kind: 'knob', motion: 'turn', arm: 0, min: 0, max: PI / 2, radius: 0.013, length: 0.014, handPose: 'writing_pinch' }));
      return circle(n, r, tip + 0.001);
    },
  },

  leaded_bowl: {
    H: 0.486, hang: 'chain', bar: 0.0032, link: 0.034, drop: 1.15, drag: 0.1, medium: 'glass',
    bank: { kind: 'bulb', source: 'carbon_filament', emit: [{ share: 0.45, axis: [0, 1, 0], beam: { angle: 1.2, penumbra: 1 } }, { share: 0.55 }] },
    build(c) {
      const { K } = c;
      const m = finish(K, 'bronze_paint');
      const rim = -0.262;
      const line = [[0.012, -0.476, null, 1], [0.07, -0.469], [0.142, -0.443], [0.203, -0.396], [0.242, -0.336], [0.2565, -0.284], [0.258, rim]];
      const stops = [[0, 0.85], [0.35, 1], [0.7, 0.72], [1, 0.42]];
      const amber = shade(c, 'opal', '#C9A870', '#F0B060', { rest: 0.5, stops });
      const green = shade(c, 'leaf', '#7E8F58', '#A9B45A', { rest: 0.36, stops: [[0, 1], [1, 1]] });
      const rose = shade(c, 'petal', '#A8604A', '#E07A48', { rest: 0.4, stops: [[0, 1], [1, 1]] });
      c.add('glass', amber, heightUv(shell(K, line, 0.0035, 64)));
      const dense = smoothProfile(line, 0.006);
      const n = 8;
      for (let i = 0; i < n; i++) {
        const mid = (i / n) * TAU;
        const field = (mat, lo, hi, half, across = 18) => c.add('glass', mat, patchGeometry(K, dense, { from: mid - half, to: mid + half, lower: lo, upper: hi, lift: 0.0007, sink: 0.001, across }));
        const arch = (u) => Math.pow(Math.max(0.0001, Math.sin(PI * u)), 0.7);
        field(green, (u) => -0.372 - 0.052 * arch(u), (u) => -0.372 + 0.044 * arch(u), 0.17);
        field(rose, (u) => -0.302 - 0.028 * arch(u), (u) => -0.302 + 0.026 * arch(u), 0.15);
        // Lead cames follow the ribs and frame each panel.
        const rib = dense.filter((_, k) => k % 2 === 0).map(([r, y]) => [(r + 0.0012) * Math.sin(mid + PI / n), y, (r + 0.0012) * Math.cos(mid + PI / n)]);
        c.add('came', m, sweepGeometry(K, rib, { width: 0.0045, thick: 0.0028, side: [Math.cos(mid + PI / n), 0, -Math.sin(mid + PI / n)], radial: 6, tubular: 28 }));
      }
      for (const y of [-0.334, -0.434]) {
        let r = 0;
        for (const p of dense) if (Math.abs(p[1] - y) < 0.005) r = p[0];
        c.add('came', m, hoop(K, r + 0.0012, y, 0.0045, 0.003, { n: 40, radial: 6 }));
      }
      c.add('came', m, hoop(K, 0.2575, rim + 0.001, 0.014, 0.0065, { n: 40 }));
      c.add('came', m, turnedGeometry(K, [[0, -0.486], [0.008, -0.484], [0.0135, -0.476], [0.02, -0.4665], [0, -0.46]], 16));
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * TAU + PI / 4;
        c.add('stay', m, bar(K, [0.2575 * Math.sin(a), rim, 0.2575 * Math.cos(a)], [0.03 * Math.sin(a), -0.042, 0.03 * Math.cos(a)], 0.0024));
      }
      c.add('stay', m, turnedGeometry(K, [[0, -0.105], [0.014, -0.1], [0.02, -0.08], [0.036, -0.046], [0.038, -0.034], [0.016, -0.028], [0.0075, -0.024], [0, -0.023]], 24));
      eye(c, 'stay', m, 0.0125, 0.005);
      c.add('stay', m, bar(K, [0, -0.1, 0], [0, -0.2, 0], 0.0055));
      c.around('stay', m, arm(K, [[0.002, -0.198], [0.03, -0.214], [0.05, -0.236], [0.056, -0.262]], 0.0055, 0.0055), 3);
      return circle(3, 0.057, -0.292);
    },
    bulbShape: (K) => { const g = turnedGeometry(K, [[0, -0.034], [0.012, -0.032], [0.0215, -0.018], [0.0235, 0], [0.018, 0.018], [0.0125, 0.03], [0, 0.03]], 18); return g; },
  },

  deco_tiers: {
    H: 0.4, hang: 'rod', bar: 0.006, drop: 0.95, drag: 0.08, medium: 'glass', rigid: true,
    bank: { kind: 'bulb', source: 'tungsten', lumens: 415 },
    build(c) {
      const { K } = c;
      const m = finish(K, 'white_metal');
      const chrome = K.m.chrome;
      const frost = shade(c, 'frosted', '#D9D3C4', '#FFDCA8', { rest: 0.56, stops: [[0, 0.62], [0.4, 1], [0.8, 0.86], [1, 0.5]] });
      // Stepped octagonal drums, each an open-ended prism, with chromed fins at the corners.
      const steps = [[0.205, -0.115, -0.185], [0.158, -0.185, -0.265], [0.108, -0.265, -0.335], [0.056, -0.335, -0.385]];
      const drum = (r, y1, y0) => revolveGeometry(K, [[0, y0], [r - 0.006, y0, r - 0.006, 1], [r, y0 + 0.006, r, 1], [r, y1, r, 1], [r - 0.004, y1, r - 0.004, 1], [r - 0.004, y0 + 0.004, r - 0.004, 1], [0, y0 + 0.004]], { segs: 8 });
      for (const [r, y1, y0] of steps) {
        const geo = drum(r, y1, y0).toNonIndexed();
        geo.computeVertexNormals();
        const p = geo.attributes.position;
        for (let i = 0; i < p.count; i++) geo.attributes.uv.setXY(i, 0.5, (p.getY(i) + 0.385) / 0.27);
        c.add('glass', frost, geo);
      }
      c.add('cap', chrome, turnedGeometry(K, [[0, -0.108], [0.212, -0.108, null, 1], [0.212, -0.116, null, 1], [0.203, -0.12], [0, -0.12]], 8));
      c.add('cap', chrome, turnedGeometry(K, [[0, 0], [0.014, 0], [0.014, -0.03], [0.05, -0.048, null, 1], [0.05, -0.066, null, 1], [0.092, -0.082, null, 1], [0.092, -0.096, null, 1], [0.13, -0.11], [0, -0.111]], 32));
      c.add('cap', chrome, turnedGeometry(K, [[0, -0.376], [0.03, -0.379], [0.024, -0.389], [0.01, -0.394], [0, -0.4]], 16));
      for (const [r, y1, y0] of steps) c.around('fin', chrome, c.block(0.005, y1 - y0 + 0.006, 0.011), 8, placed(0, (y1 + y0) / 2, r + 0.001), 0);
      return circle(2, 0.05, -0.19);
    },
    bulbShape: (K) => beadGeometry(0.026, 0.032, 0.026, 14),
  },

  layered_leaf: {
    H: 0.6, hang: 'cord', bar: 0.0035, drop: 1.2, drag: 0.3, medium: 'metal',
    bank: { kind: 'bulb', source: 'tungsten', lumens: 2400, emit: [{ share: 0.72, axis: [0, -1, 0], beam: { angle: 1.15, penumbra: 1 } }, { share: 0.28 }] },
    build(c) {
      const { K } = c;
      const copper = shade(c, 'leaf', '#9A6342', '#FFB970', { rest: 0.22, stops: [[0, 0.28], [0.42, 0.95], [0.78, 0.72], [1, 0.18]], roughness: 0.36 });
      copper.metalness = 0.58;
      const steel = finish(K, 'enamel_white');
      c.add('frame', steel, turnedGeometry(K, [[0, 0], [0.012, 0], [0.018, -0.02], [0.046, -0.075], [0.082, -0.1], [0.082, -0.108], [0.04, -0.108], [0, -0.1]], 28));
      // Rows of overlapping leaves on a globe; each is a flared strip lit from inside.
      const rows = [[0.12, 0.33, -0.118, -0.142, 12], [0.165, 0.415, -0.142, -0.194, 12], [0.19, 0.42, -0.178, -0.258, 12], [0.192, 0.402, -0.222, -0.322, 12], [0.18, 0.36, -0.27, -0.386, 12], [0.155, 0.3, -0.322, -0.446, 12], [0.122, 0.234, -0.374, -0.5, 9], [0.084, 0.162, -0.424, -0.548, 8], [0.046, 0.09, -0.47, -0.59, 6]];
      // Where the ribs and hoops take hold: just under the upper edge of each row's leaves.
      const hold = [];
      rows.forEach(([r0, r1, y1, y0, n], k) => {
        const line = smoothProfile([[r1, y0], [r0 + (r1 - r0) * 0.55, y0 + (y1 - y0) * 0.62], [r0, y1]], 0.02);
        hold.push(line.reduce((a, b) => (Math.abs(b[1] - y1 + 0.0024) < Math.abs(a[1] - y1 + 0.0024) ? b : a)));
        const half = (PI / n) * 0.93;
        const leaf = patchGeometry(K, line, { from: -half, to: half, lower: (u) => y0 + (y1 - y0) * (0.1 * (2 * u - 1) ** 2), upper: y1 - 0.0005, lift: 0.0007, sink: 0.0007, across: 8, along: 6 });
        c.around('leaf', copper, leaf, n, null, (k % 2) * (PI / n));
      });
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * TAU;
        const p = hold.map(([r, y]) => [r * Math.sin(a), y, r * Math.cos(a)]);
        c.add('frame', steel, sweepGeometry(K, p, { width: 0.006, radial: 6, tubular: 24 }));
        c.add('frame', steel, bar(K, [0.078 * Math.sin(a), -0.104, 0.078 * Math.cos(a)], p[0], 0.0026, 6));
      }
      // Every row is riveted to a hoop of its own, and the hoops to the six ribs.
      for (const [r, y] of hold) c.add('frame', steel, hoop(K, r, y, 0.0034, 0.0044, { n: 24, radial: 6 }));
      // Lamp holder on a tube from the canopy.
      c.add('frame', steel, turnedGeometry(K, [[0, -0.1], [0.006, -0.1], [0.006, -0.19], [0.019, -0.194], [0.02, -0.226], [0, -0.228]], 16));
      return [{ x: 0, y: -0.27, z: 0 }];
    },
    bulbShape: (K) => beadGeometry(0.045, 0.055, 0.045, 16),
  },

  sputnik: {
    H: 0.55, hang: 'rod', bar: 0.0075, drop: 1.3, drag: 0.09, medium: 'metal', rigid: true,
    bank: { kind: 'bulb', source: 'tungsten', lumens: 400 },
    build(c) {
      const { K } = c;
      const m = finish(K, 'gilt');
      const crystal = glass(K, { name: 'cut_star', tint: '#F2F3EE', body: 0.3, rim: 0.95, cut: true, roughness: 0.04 });
      const y = -0.275;
      c.add('core', m, beadGeometry(0.075, 0.075, 0.075, 36), placed(0, y, 0));
      c.add('core', m, turnedGeometry(K, [[0, 0], [0.012, 0], [0.012, y + 0.09], [0.026, y + 0.074], [0, y + 0.06]], 20));
      const points = [];
      const up = new T.Vector3(0, 1, 0);
      const q = new T.Quaternion();
      const e = new T.Euler();
      const stars = [];
      // Even spread of rays over the sphere, clear of the stem; every so many end in a lamp.
      const rays = [];
      for (let i = 0; i < 44; i++) {
        const h = 1 - (2 * (i + 0.5)) / 44;
        const s = Math.sqrt(1 - h * h);
        if (h < 0.93) rays.push(new T.Vector3(s * Math.sin(i * 2.399963), h, s * Math.cos(i * 2.399963)));
      }
      const lamps = 16;
      rays.forEach((d, j) => {
        const isLamp = Math.floor(((j + 1) * lamps) / rays.length) > Math.floor((j * lamps) / rays.length);
        const reach = 1 / Math.hypot(Math.hypot(d.x, d.z) / (isLamp ? 0.462 : 0.484), d.y / (isLamp ? 0.232 : 0.245));
        const end = d.clone().multiplyScalar(reach);
        c.add('ray', m, bar(K, [d.x * 0.06, y + d.y * 0.06, d.z * 0.06], [end.x, y + end.y, end.z], 0.0032, 8));
        e.setFromQuaternion(q.setFromUnitVectors(up, d));
        if (isLamp) {
          c.add('ray', m, turnedGeometry(K, [[0, -0.03], [0.007, -0.03], [0.0125, -0.02], [0.0125, 0.004], [0, 0.004]], 14), placed(end.x, y + end.y, end.z, e.x, e.y, e.z));
          points.push({ x: end.x + d.x * 0.0235, y: y + end.y + d.y * 0.0235, z: end.z + d.z * 0.0235, rx: e.x, ry: e.y, rz: e.z });
        } else {
          stars.push([end, e.x, e.y, e.z]);
        }
      });
      const petal = cutDrop(K, 0.045, 0.0105);
      for (const [end, rx, ry, rz] of stars) {
        const host = placed(end.x, y + end.y, end.z, rx, ry, rz);
        c.add('star', m, beadGeometry(0.0105, 0.0105, 0.0105, 10), host);
        for (let k = 0; k < 6; k++) c.add('star', crystal, petal, host.clone().multiply(placed(0, 0.002, 0, 0, (k / 6) * TAU, 0)).multiply(placed(0, 0, 0, PI * 0.62, 0, 0)));
      }
      return points;
    },
    bulbShape: (K) => turnedGeometry(K, [[0, -0.022], [0.0105, -0.021], [0.0165, -0.008], [0.0165, 0.004], [0.0105, 0.018], [0, 0.0225]], 14),
  },

  paper_lantern: {
    H: 0.72, hang: 'cord', bar: 0.003, drop: 1.3, drag: 0.21, medium: 'paper',
    bank: { kind: 'bulb', source: 'tungsten', lumens: 800, emit: [{ share: 1, shape: 'sphere', size: [0.75, 0.72] }] },
    build(c) {
      const { K } = c;
      const m = finish(K, 'black_iron');
      const washi = shade(c, 'washi', '#D8CFBB', '#FFE0B0', { rest: 0.62, stops: [[0, 0.5], [0.28, 0.82], [0.52, 1], [0.75, 0.85], [1, 0.45]], roughness: 0.92 });
      // Paper pasted over a spiral of split bamboo: shallow scallops between the turns.
      const turns = 26;
      const line = [];
      const cy = -0.36;
      for (let i = 0; i <= turns * 4; i++) {
        const u = i / (turns * 4);
        const a = -PI / 2 + 0.3 + u * (PI - 0.6);
        const sag = 0.0022 * Math.sin(PI * ((i % 4) / 4));
        line.push([(0.375 - sag) * Math.cos(a), cy + (0.36 / Math.sin(PI / 2 - 0.3)) * 0.985 * Math.sin(a) * 0.985, 0, 0]);
      }
      const inner = line.map(([r, y]) => [r - 0.0009, y, 0, 0]).reverse();
      const path = [...line, ...inner].map((p, i) => [p[0], p[1], p[0], i === 0 || i === line.length - 1 || i === line.length || i === 2 * line.length - 1 ? 1 : 0]);
      c.add('paper', washi, heightUv(revolveGeometry(K, path, { segs: 72 })));
      for (const [y, r] of [[line[0][1], line[0][0]], [line[line.length - 1][1], line[line.length - 1][0]]]) c.add('wire', m, hoop(K, r, y, 0.004, 0.004, { n: 28 }));
      const top = line[line.length - 1];
      c.add('wire', m, bar(K, [-top[0], top[1], 0], [top[0], top[1], 0], 0.0022));
      c.add('wire', m, bar(K, [0, top[1], 0], [0, 0, 0], 0.003));
      c.add('wire', m, turnedGeometry(K, [[0, top[1] - 0.1], [0.0142, top[1] - 0.098], [0.0148, top[1] - 0.03], [0.006, top[1] - 0.004], [0, top[1]]], 16));
      for (const s of [1, -1]) c.add('wire', m, sweepGeometry(K, [[s * top[0], top[1], 0], [s * 0.05, top[1] - 0.2, 0], [s * 0.05, line[0][1] + 0.2, 0], [s * line[0][0], line[0][1], 0]], { width: 0.0035, radial: 6 }));
      return [{ x: 0, y: top[1] - 0.14, z: 0 }];
    },
    bulbShape: (K) => beadGeometry(0.03, 0.045, 0.03, 14),
  },

  enamel_pendant: {
    H: 0.33, hang: 'chain', bar: 0.0028, link: 0.032, drop: 1.3, drag: 0.06, medium: 'metal',
    bank: { kind: 'bulb', source: 'tungsten', lumens: 1380, emit: [{ share: 1, axis: [0, -1, 0], beam: { angle: 1.13, penumbra: 0.35 } }] },
    build(c) {
      const { K } = c;
      const green = finish(K, 'enamel_green');
      const white = shade(c, 'reflector', '#D8D5CB', '#FFE2B8', { rest: 0.4, stops: [[0, 0.5], [0.6, 0.85], [1, 1]], roughness: 0.42 });
      const line = [[0.204, -0.318, null, 1], [0.2035, -0.31], [0.192, -0.292], [0.168, -0.262], [0.128, -0.226], [0.078, -0.198], [0.05, -0.178], [0.047, -0.15], [0.044, -0.13, null, 1]];
      c.add('dome', green, shell(K, line, 0.0014, 56));
      c.add('lining', white, heightUv(shell(K, [[0.2005, -0.3165, null, 1], [0.1895, -0.293], [0.1655, -0.2635], [0.126, -0.2285], [0.076, -0.2005], [0.048, -0.181]], 0.0006, 56)));
      c.add('dome', green, hoop(K, 0.2035, -0.3185, 0.0055, 0.0055, { n: 48 }));
      c.add('fitting', finish(K, 'black_iron'), turnedGeometry(K, [[0, -0.05], [0.013, -0.05], [0.017, -0.064], [0.034, -0.082], [0.045, -0.104], [0.0455, -0.134], [0.03, -0.14], [0, -0.14]], 24));
      c.add('fitting', finish(K, 'black_iron'), hoop(K, 0.0165, -0.036, 0.0052, 0.0052, { n: 16 }), placed(0, -0.036, 0, PI / 2, 0, 0).multiply(placed(0, 0.036, 0)));
      c.hang = { y: -0.0195, wire: 0.0026 };
      c.add('fitting', K.m.porcelain, turnedGeometry(K, [[0, -0.138], [0.019, -0.138], [0.02, -0.178], [0.016, -0.19], [0, -0.19]], 18));
      return [{ x: 0, y: -0.24, z: 0 }];
    },
    bulbShape: (K) => turnedGeometry(K, [[0, -0.046], [0.018, -0.042], [0.031, -0.024], [0.0335, -0.006], [0.028, 0.014], [0.0165, 0.034], [0.0135, 0.052], [0, 0.052]], 20),
  },

  batten: {
    H: 0.2, hang: 'wires', bar: 0.0018, drop: 0.6, drag: 0.12, medium: 'metal',
    bank: { kind: 'bulb', source: 'fluorescent', lumens: 2800, emit: [{ share: 1, axis: [0, -1, 0], shape: 'tube', size: [1.2, 0.026] }] },
    build(c) {
      const { K } = c;
      const m = finish(K, 'enamel_white');
      const y = -0.13;
      c.add('spine', m, c.block(1.37, 0.05, 0.062), placed(0, y, 0));
      // Angled reflector wings and moulded lamp holders.
      const wing = new T.Shape([new T.Vector2(0.03, 0.022), new T.Vector2(0.098, -0.012), new T.Vector2(0.0985, -0.0135), new T.Vector2(0.029, 0.0195)]);
      const geo = new T.ExtrudeGeometry(wing, { depth: 1.33, bevelEnabled: false });
      geo.translate(0, 0, -0.665);
      geo.rotateY(PI / 2);
      c.add('wing', m, geo, placed(0, y - 0.012, 0));
      c.add('wing', m, geo, placed(0, y - 0.012, 0, 0, PI, 0));
      for (const s of [1, -1]) {
        c.add('holder', m, c.block(0.022, 0.056, 0.036), placed(s * 0.622, y - 0.046, 0));
        c.add('holder', K.m.steel, turnedGeometry(K, [[0, -0.007], [0.0132, -0.007], [0.0132, 0.007], [0, 0.007]], 16), placed(s * 0.604, y - 0.062, 0, 0, 0, PI / 2));
      }
      c.hooks = [[0.45, y + 0.025, 0], [-0.45, y + 0.025, 0]];
      return [{ x: 0, y: y - 0.062, z: 0 }];
    },
    bulbShape: (K) => { const g = turnedGeometry(K, [[0, -0.598], [0.013, -0.598, null, 1], [0.013, 0.598, null, 1], [0, 0.598]], 18, 0.3); g.rotateZ(PI / 2); return g; },
  },

  led_ring: {
    H: 0.08, hang: 'wires', bar: 0.0009, drop: 1.5, drag: 0.04, medium: 'cord',
    bank: { kind: 'panel', source: 'led_warm', lumens: 4900, kelvin: 3000, count: 60, emit: [{ share: 1, axis: [0, -1, 0], shape: 'disc', size: [0.86, 0.86] }] },
    build(c) {
      const { K } = c;
      const m = finish(K, 'white_metal');
      const strip = shade(c, 'diffuser', '#E8E4DA', '#FFE9C8', { rest: 1.1, stops: [[0, 1], [1, 1]] });
      const box = (r0, r1, y0, y1, segs = 96) => revolveGeometry(K, [[r1, y0], [r1, y1], [r0, y1], [r0, y0]].map((p) => [p[0], p[1], p[0], 1]), { segs });
      c.add('ring', m, box(0.412, 0.45, -0.072, 0));
      c.add('diffuser', strip, box(0.4145, 0.4475, -0.08, -0.0715));
      c.hooks = [0, 1, 2].map((i) => [0.431 * Math.sin((i / 3) * TAU), 0, 0.431 * Math.cos((i / 3) * TAU)]);
      return [{ x: 0, y: -0.082, z: 0 }];
    },
  },
};
