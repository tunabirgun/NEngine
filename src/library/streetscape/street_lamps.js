/**
 * NEngine Street Lamps by Period and Place (1:1 Metres)
 *
 * Oil, gas, arc, filament, discharge and LED lamps, from a stone lantern to a new head on an old arm.
 *
 *   const lamp = createPeriodStreetLamp(K, street, { variant: 'gas_post', height: 3.1 });
 *   lamp.userData.api.setLit(1);   // 0 by day, 1 at night; dims in between
 *
 * Posts stand on their origin. Wall lamps have their origin on the wall plane and reach along local +Z.
 * Strung lamps take `a` and `b`, points on two walls in the parent's frame. Every lamp declares its light
 * through the emitter contract with a source of its period and owns no `THREE.Light`; it is dark until lit.
 */

import * as T from '../../core/three.js';
import { createEmitterState, paintGlow, tagEmitter } from '../../core/emitter_tags.js';
import { resolveLightSource } from '../../core/light_sources.js';
import { uid, expose } from '../common.js';
import { bodySpec } from '../bodies.js';
import { defineVariants, designRow } from '../physical.js';
import { tagProp } from '../../validation/spatial_tags.js';
import { createSheetAtlas } from './atlas.js';
import { shade } from './raster.js';
import { surfaceMaterial } from './surfaces.js';
import { cableClip, cableTie, crimpLoop, gland, line, mountPoints, pulley, railKnot, screw, screwEye, turnbuckle, pullOf } from './fixings.js';

const OUT = [0, 0, 1];
const IRON = '#26292A';

/** Glazed lantern of `n` sides standing on y; `missing` leaves a pane out. The flame or lamp sits inside. */
function lantern(c, p, x, y, z, { s = 1, n = 6, colour = IRON, missing = -1, flat = false } = {}) {
  const { k } = c, g = k.anchor(p, 'lantern', x, y, z), h = 0.32 * s, r0 = 0.088 * s, r1 = 0.14 * s, turn = Math.PI / n, at = (i, r) => { const a = (i / n) * Math.PI * 2 + turn; return [r * Math.cos(a), r * Math.sin(a)]; };
  k.cyl(g, colour, 0, -0.015 * s, 0, r0 * 0.8, 0.03 * s, { segs: n, top: r0 * 1.14, metal: true }).rotation.y = n === 4 ? 0 : Math.PI / 2 - turn; k.cyl(g, colour, 0, -0.05 * s, 0, 0.013 * s, 0.06 * s, { segs: 6, metal: true });
  for (let i = 0; i < n; i++) {
    const [ax, az] = at(i, r0), [bx, bz] = at(i, r1), [cx, cz] = at(i + 1, r0), [dx, dz] = at(i + 1, r1);
    k.rod(g, colour, [ax, 0, az], [bx, h, bz], 0.0085 * s, { segs: 5 });
    if (i !== missing) c.glass(g, pane([[ax, 0.006, az], [cx, 0.006, cz], [dx, h - 0.006, dz], [bx, h - 0.006, bz]], 0.93));
  }
  k.cyl(g, colour, 0, h + 0.012 * s, 0, r1 * 1.3, 0.024 * s, { segs: n * 2, metal: true });
  if (!flat) { k.cyl(g, colour, 0, h + 0.08 * s, 0, r1 * 1.2, 0.112 * s, { segs: n * 2, top: 0.04 * s, metal: true }); k.lathe(g, colour, [[0, 0], [0.03 * s, 0.004], [0.036 * s, 0.04], [0.02 * s, 0.05], [0.026 * s, 0.075], [0, 0.1]], 0, h + 0.132 * s, 0, { segs: 10 }); }
  c.core(g, 0, h * 0.42, 0, 0.02 * s);
  return g;
}
function pane(q, inset) { // thin closed pane, drawn in from its frame
  const A = q.map(([x, y, z]) => [x * inset, y, z * inset]), B = A.map(([x, y, z]) => [x * 0.955, y, z * 0.955]), geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute([...A, ...B].flat(), 3)); geo.setAttribute('uv', new T.Float32BufferAttribute(new Array(16).fill(0.5), 2));
  geo.setIndex([0, 1, 2, 0, 2, 3, 5, 4, 7, 5, 7, 6, 0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0]);
  return geo;
}
const plateOnWall = (k, g, x, y, w, h, colour = IRON) => { k.box(g, colour, x, y, 0.006, w, h, 0.012, { metal: true }); for (const s of [-1, 1]) screw(k, g, { at: [x, y + s * h * 0.38, 0.012], normal: OUT, r: 0.009, depth: 0.05 }); };
const wiring = (k, g) => k.anchor(g, 'fixing.cable', 0, 0, 0);
function wallSupply(k, g, to, x = 0.09, y = 0.1, down = 0.5) { // cable from the wall along the arm into the lamp
  const s = gland(k, g, { at: [x, y - down, 0], normal: OUT, r: 0.005 }).attach;
  k.tube(wiring(k, g), '#1C1B1A', [s, [x, y - down + 0.05, 0.012], [x, y - down * 0.4, 0.006], [x, y - 0.04, 0.012], [x * 0.5, y, 0.05], ...to], 0.005, { segs: 5, steps: 34 });
  for (const t of [0.3, 0.7]) cableClip(k, g, { at: [x, y - down * t, 0], normal: OUT, along: [0, 1, 0], r: 0.005 });
}
const shaft = (H, foot = 0.13) => [[0, -0.02], [foot, -0.02], [foot, 0.1], [foot * 0.88, 0.13], [foot * 0.77, 0.42], [foot * 0.92, 0.46], [foot * 0.58, 0.52], [foot * 0.45, 0.6], [foot * 0.38, H * 0.55], [foot * 0.5, H * 0.555], [foot * 0.5, H * 0.575], [foot * 0.34, H * 0.585], [foot * 0.28, H - 0.08], [foot * 0.43, H - 0.06], [foot * 0.43, H - 0.03], [foot * 0.24, H], [0, H]];
const baseBolts = (k, g, r, y) => { for (let i = 0; i < 4; i++) { const a = Math.PI / 4 + (i * Math.PI) / 2; k.cyl(g, '#6F6A60', r * Math.cos(a), y, r * Math.sin(a), 0.014, 0.02, { segs: 6, metal: true }); } };

/** Line across a street with real anchors: eye, crimped loop, turnbuckle. Returns the line. */
function span(k, g, { a, b, sag, r }) {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], flat = Math.hypot(d[0], d[2]), n = [d[0] / flat, 0, d[2] / flat], m = n.map((v) => -v), up = pullOf(a, b, sag), back = pullOf(b, a, sag);
  const ends = [[a, n, up], [b, m, back]].map(([p, q, pull]) => { const f = k.anchor(g, 'plate', p[0], p[1], p[2], Math.atan2(q[0], q[2])); k.box(f, '#77756E', 0, 0, 0.004, 0.09, 0.13, 0.008, { metal: true }); for (const y of [-0.047, 0.047]) screw(k, f, { at: [0, y, 0.008], normal: OUT, r: 0.009, depth: 0.05 }); return screwEye(k, g, { at: p.map((v, i) => v + q[i] * 0.008), normal: q, pull, r, size: 0.02 }); });
  const tb = turnbuckle(k, g, { at: ends[1].attach, pull: back, size: 0.16 }), A = crimpLoop(k, g, { eye: ends[0], pull: up, r: r * 0.8 }), B = crimpLoop(k, g, { eye: { attach: tb.attach, axis: tb.axis, wire: tb.wire }, pull: back, r: r * 0.8 });
  return { ...line(k, g, A, B, { sag, r, tone: 'iron', steps: 30 }), d, flat, n };
}

const BUILD = {
  stone_lantern(c, g, { height: H }) { // foot, shaft, platform, fire box with four openings, roof, jewel
    const { k } = c, tone = '#8F897B', skin = surfaceMaterial('concrete', { tone, seed: 5, years: 60 }), st = k.face(0.6, 0.6, (s) => s.each((u, v) => { const q = skin(u, v), p = Math.sin(u * 91) * Math.sin(v * 87) > 0.86 ? -18 : 0; return [q[0] + p, q[1] + p, q[2] + p]; }), { ppm: 200 }), s = H / 1.9;
    const block = (y, h, r, top = r, segs = 6) => { const geo = new T.CylinderGeometry(top * s, r * s, h * s, segs), m = k.piece(g, geo, [[0, geo.attributes.position.count, st, false]], 'matte', 0, (y + h / 2) * s, 0); return m; };
    block(0, 0.14, 0.36, 0.33); block(0.14, 0.1, 0.24, 0.17); block(0.24, 0.72, 0.13, 0.125, 16); block(0.96, 0.08, 0.17, 0.28); block(1.04, 0.09, 0.31, 0.31);
    for (let i = 0; i < 6; i++) { const a = (i * Math.PI) / 3; k.box(g, tone, 0.2 * s * Math.sin(a), 1.27 * s, 0.2 * s * Math.cos(a), 0.09 * s, 0.28 * s, 0.09 * s).rotation.y = a; }
    for (let i = 0; i < 6; i++) { const a = ((i + 0.5) * Math.PI) / 3; const q = c.glass(g, new T.BoxGeometry(0.13 * s, 0.27 * s, 0.008 * s)); q.position.set(0.165 * s * Math.sin(a), 1.27 * s, 0.165 * s * Math.cos(a)); q.rotation.y = a; }
    block(1.41, 0.19, 0.45, 0.13); block(1.6, 0.06, 0.13, 0.15, 12); block(1.66, 0.13, 0.11, 0.1, 14); block(1.79, 0.11, 0.1, 0.012, 14); c.core(g, 0, 1.24 * s, 0, 0.018);
  },
  oil_strung(c, g, { a = [-3, 5, 0], b = [3, 5, 0], sag = 0.35 }) { // lantern let down on a rope over a pulley, rope tied off at a cleat
    const { k } = c, d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], flat = Math.hypot(d[0], d[2]), n = [d[0] / flat, 0, d[2] / flat], back = n.map((v) => -v), up = pullOf(a, b, sag), low = [b[0], b[1] - 2.6, b[2]];
    const e = screwEye(k, g, { at: a, normal: n, pull: up, r: 0.008, size: 0.026, tone: 'iron' }), w = pulley(k, g, { at: b, normal: back, pull: pullOf(b, a, sag), pull2: [0, -1, 0], r: 0.008, wheel: 0.05, reach: 0.11 });
    const ring = railKnot(k, g, { at: e.attach, axis: e.axis, radius: e.wire, pull: up, r: 0.008, turns: 1 }), rope = line(k, g, ring, { attach: w.attach }, { sag, r: 0.008, tone: 'hemp', steps: 34 });
    const bar = [w.attach2[0], low[1], w.attach2[2]]; k.rod(g, IRON, [b[0], low[1], b[2]], [bar[0] + back[0] * 0.05, bar[1], bar[2] + back[2] * 0.05], 0.011); k.box(g, IRON, b[0] + back[0] * 0.006, low[1], b[2] + back[2] * 0.006, 0.07, 0.12, 0.07, { metal: true });
    const tie = railKnot(k, g, { at: bar, axis: back, radius: 0.011, pull: [0, 1, 0], r: 0.008 }); line(k, g, tie, { attach: w.attach2 }, { sag: 0, r: 0.008, tone: 'hemp', steps: 12 });
    const m = rope.point(0.5), f = k.anchor(g, 'hung', m[0], m[1], m[2]); railKnot(k, f, { at: [0, 0, 0], axis: n, radius: 0.008, pull: [0, -1, 0], r: 0.006, turns: 2, tail: 0.05 }); k.rod(f, IRON, [0, -0.028, 0], [0, -0.14, 0], 0.006); lantern(c, f, 0, -0.72, 0, { s: 1.35, n: 4, colour: '#3A3A36' }); c.origin = f;
  },
  oil_bracket(c, g, { reach = 0.55 }) {
    const { k } = c; plateOnWall(k, g, 0, 0, 0.08, 0.32);
    k.tube(g, IRON, [[0, -0.1, 0.012], [0, 0.03, reach * 0.35], [0, 0.12, reach * 0.8], [0, 0.1, reach]], 0.012, { steps: 16 }); k.cyl(g, IRON, 0, 0.075, reach, 0.13, 0.012, { segs: 18, metal: true });
    k.lathe(g, '#4B4A45', [[0, 0.16], [0.03, 0.15], [0.05, 0.09], [0.16, 0.02], [0.155, 0.015], [0, 0.04]], 0, 0.28, reach, { segs: 18 }); for (const s of [-1, 1]) k.rod(g, IRON, [s * 0.12, 0.08, reach], [s * 0.13, 0.305, reach], 0.005);
    c.glass(g, lathe([[0, -0.1], [0.05, -0.09], [0.1, -0.02], [0.112, 0.07], [0.1, 0.16], [0.094, 0.16], [0.105, 0.07], [0.094, -0.015], [0.046, -0.083], [0, -0.092]], 20)).position.set(0, 0.1, reach); c.core(g, 0, 0.12, reach, 0.014);
  },
  gas_post(c, g, { height: H }) {
    const { k } = c, top = H - 0.62; k.lathe(g, '#23322D', shaft(top, 0.15), 0, 0, 0, { segs: 16 }); baseBolts(k, g, 0.19, 0.012); k.cyl(g, '#8F8B80', 0, 0.004, 0, 0.26, 0.012, { segs: 12 });
    k.rod(g, '#23322D', [-0.26, top - 0.22, 0], [0.26, top - 0.22, 0], 0.012); for (const s of [-1, 1]) k.cyl(g, '#23322D', s * 0.265, top - 0.22, 0, 0.018, 0.03, { segs: 8, metal: true }).rotation.z = Math.PI / 2; // rest for the lamplighter's ladder
    lantern(c, g, 0, top + 0.07, 0, { s: 1.3, n: 4, colour: '#23322D' });
  },
  gas_bracket(c, g, { reach = 0.5 }) {
    const { k } = c; plateOnWall(k, g, 0, 0.02, 0.075, 0.36);
    k.tube(g, IRON, [[0, -0.12, 0.012], [0, 0.06, reach * 0.3], [0, 0.17, reach * 0.7], [0, 0.13, reach]], 0.013, { steps: 16 }); k.tube(g, IRON, [[0, 0.15, 0.012], [0, 0.185, reach * 0.34], [0, 0.11, reach * 0.42], [0, 0.075, reach * 0.33]], 0.007, { steps: 12, segs: 6 });
    k.tube(wiring(k, g), '#7C6A3E', [[0.05, -0.6, -0.02], [0.05, -0.6, 0.02], [0.05, -0.3, 0.012], [0.045, 0.02, 0.014], [0.02, 0.12, reach * 0.35], [0.014, 0.19, reach * 0.72], [0, 0.14, reach]], 0.006, { segs: 6, steps: 34 }); // gas pipe
    k.rod(g, IRON, [0, 0.13, reach], [0, 0.03, reach], 0.007); lantern(c, g, 0, -0.44, reach, { s: 0.92 });
  },
  arc_mast(c, g, { height: H }) { // tall iron mast, crook, globe on a hoist
    const { k } = c; k.lathe(g, '#2B302F', shaft(H - 0.5, 0.17), 0, 0, 0, { segs: 16 }); baseBolts(k, g, 0.22, 0.012); k.cyl(g, '#8F8B80', 0, 0.004, 0, 0.3, 0.012, { segs: 12 });
    k.tube(g, '#2B302F', [[0, H - 0.52, 0], [0, H - 0.1, 0.04], [0, H + 0.12, 0.4], [0, H + 0.02, 0.86], [0, H - 0.12, 0.92]], 0.024, { steps: 22 }); k.tube(g, '#2B302F', [[0, H - 0.9, 0.03], [0, H - 0.5, 0.34], [0, H - 0.1, 0.62], [0, H + 0.03, 0.74]], 0.012, { steps: 14 });
    k.rod(g, '#2B302F', [0, H - 0.13, 0.92], [0, H - 0.3, 0.92], 0.01); k.lathe(g, '#3A3F3E', [[0, 0.36], [0.05, 0.35], [0.06, 0.1], [0.19, 0.03], [0.185, 0.02], [0, 0.04]], 0, H - 0.64, 0.92, { segs: 18 });
    c.glass(g, sphereGeo(0.17)).position.set(0, H - 0.76, 0.92); c.core(g, 0, H - 0.76, 0.92, 0.02);
  },
  dish_bracket(c, g, { reach = 0.8, colour = '#35564C' }) { // enamel dish on a swan neck
    const { k } = c; plateOnWall(k, g, 0, 0, 0.09, 0.28); k.tube(g, '#3A3C3B', [[0, -0.08, 0.012], [0, 0.1, reach * 0.2], [0, 0.3, reach * 0.55], [0, 0.26, reach * 0.92], [0, 0.12, reach]], 0.014, { steps: 20 });
    k.lathe(g, colour, [[0, 0.13], [0.04, 0.125], [0.05, 0.05], [0.2, -0.02], [0.24, -0.05], [0.235, -0.056], [0.045, 0.03], [0, 0.035]], 0, 0.03, reach, { segs: 24 }); c.bulb(g, 0, -0.03, reach, 0.042); wallSupply(k, g, [[0.02, 0.19, reach * 0.35], [0.016, 0.315, reach * 0.62], [0.014, 0.24, reach * 0.95], [0, 0.15, reach]]);
  },
  strung_disc(c, g, { a = [-3, 5, 0], b = [3, 5, 0], sag = 0.22, at = 0.5, r = 0.28, colour = '#8E9490' }) {
    const { k } = c, wire = 0.005, s = span(k, g, { a, b, sag, r: wire }), p = s.point(at), h = k.anchor(g, 'disc', p[0], p[1] - 0.05, p[2], Math.atan2(s.d[0], s.d[2])), w = 0.0045, side = [s.n[2], 0, -s.n[0]];
    const box = a.map((v, i) => v + side[i] * 0.16 + s.n[i] * 0.03 - (i === 1 ? 0.1 : 0)), q = k.anchor(g, 'junction', ...box, Math.atan2(s.n[0], s.n[2])); k.box(q, '#B9B6AA', 0, 0, 0, 0.1, 0.1, 0.06); for (const x of [-0.036, 0.036]) screw(k, q, { at: [x, x, 0.03], normal: OUT, r: 0.005, depth: 0.08 });
    const out = gland(k, g, { at: [box[0], box[1] + 0.05, box[2]], normal: [0, 1, 0], r: w }).attach, beside = (t) => { const v = s.point(t); v[1] -= wire + w; return v; }, n = Math.max(2, Math.round(s.flat * at * 2)), pts = [out, [out[0], out[1] + 0.03, out[2]]];
    for (let i = 0; i <= n; i++) { const t = 0.05 + ((at - 0.09) * i) / n; pts.push(beside(t)); cableTie(k, g, { at: s.point(t), axis: s.d, radius: wire, side: [0, -1, 0], r: w }); if (i < n) { const m = beside(t + (at - 0.09) / n / 2); m[1] -= 0.022; pts.push(m); } }
    pts.push([p[0] - s.n[0] * 0.1, p[1] - 0.035, p[2] - s.n[2] * 0.1], [p[0] - s.n[0] * 0.045, p[1] - 0.05, p[2] - s.n[2] * 0.045]); k.tube(wiring(k, g), '#1C1B1A', pts, w, { segs: 5, steps: pts.length * 4 });
    for (const z of [-0.026, 0.026]) k.box(h, '#77756E', 0, 0.035, z, 0.03, 0.05, 0.012, { metal: true }); k.box(h, IRON, 0, 0.004, 0, 0.055, 0.04, 0.085, { metal: true });
    k.lathe(h, colour, [[0, 0], [0.07, -0.004], [0.1, -0.035], [r * 0.82, -0.082], [r, -0.13], [r - 0.012, -0.136], [r * 0.8, -0.1], [0, -0.09]], 0, 0, 0, { segs: 26 }); c.glass(h, lathe([[0, -0.096], [r * 0.5, -0.101], [r * 0.42, -0.15], [0, -0.17]], 18)); c.core(h, 0, -0.13, 0, 0.012); c.origin = h; c.down = true;
  },
  concrete_post(c, g, { height: H, reach = 1.1 }) {
    const { k } = c, tone = '#A39E92', skin = surfaceMaterial('concrete', { tone, seed: 7, years: 45 }), f = k.face(0.7, 2, (s) => s.each((u, v) => skin(u, v)), { ppm: 120 }), geo = new T.CylinderGeometry(0.07, 0.13, H - 0.3, 8); k.piece(g, geo, [[0, geo.attributes.position.count, f, false]], 'matte', 0, (H - 0.3) / 2, 0); k.box(g, '#5E6162', 0, 0.75, 0.112, 0.09, 0.3, 0.014, { metal: true });
    k.tube(g, tone, [[0, H - 0.32, 0], [0, H - 0.02, 0.06], [0, H + 0.16, reach * 0.45], [0, H + 0.2, reach]], 0.05, { steps: 18, segs: 10, metal: false }); k.lathe(g, '#7D8283', [[0, 0.1], [0.05, 0.09], [0.13, 0.03], [0.14, 0], [0, 0]], 0, H + 0.12, reach + 0.04, { segs: 18 });
    c.glass(g, lathe([[0, 0], [0.12, 0], [0.13, -0.09], [0.08, -0.17], [0, -0.19]], 18)).position.set(0, H + 0.119, reach + 0.04); c.core(g, 0, H + 0.04, reach + 0.04, 0.02); c.down = true;
  },
  steel_cobra(c, g, { height: H, reach = 1.2, heads = 1, colour = '#8B9296' }) {
    const { k } = c; k.cyl(g, '#A19B8E', 0, 0.006, 0, 0.26, 0.02, { segs: 12 }); k.box(g, shade(colour, -18), 0, 0.023, 0, 0.28, 0.014, 0.28, { metal: true }); baseBolts(k, g, 0.16, 0.04);
    k.cyl(g, colour, 0, 0.63, 0, 0.085, 1.2, { segs: 12, top: 0.08, metal: true }); k.cyl(g, colour, 0, 1.23 + (H - 1.23) / 2, 0, 0.066, H - 1.23, { segs: 10, top: 0.04, metal: true }); k.box(g, shade(colour, -26), 0, 0.75, 0.081, 0.08, 0.32, 0.012, { metal: true });
    for (let i = 0; i < heads; i++) { const s = i ? -1 : 1; k.tube(g, colour, [[0, H - 0.02, 0], [0, H + 0.14, s * reach * 0.2], [0, H + 0.25, s * reach * 0.65], [0, H + 0.27, s * reach]], 0.026, { steps: 14 }); const q = k.anchor(g, 'head', 0, H + 0.265, s * (reach + 0.24)), m = k.lathe(q, shade(colour, 14), [[0, -0.28], [0.05, -0.25], [0.11, -0.02], [0.12, 0.14], [0.07, 0.3], [0, 0.32]], 0, 0, 0, { segs: 14 }); m.rotation.x = (s * Math.PI) / 2; m.scale.z = 0.5; const l = c.glass(q, lathe([[0, 0], [0.085, 0], [0.07, -0.05], [0, -0.07]], 14)); l.position.set(0, -0.04, s * 0.06); l.scale.z = 1.7; c.core(q, 0, -0.07, s * 0.06, 0.014); } c.down = true;
  },
  led_post(c, g, { height: H, reach = 0.5 }) {
    const { k } = c; k.cyl(g, '#9A968C', 0, 0.005, 0, 0.24, 0.016, { segs: 12 }); baseBolts(k, g, 0.15, 0.022); k.cyl(g, '#4A4E50', 0, H / 2, 0, 0.07, H, { segs: 14, top: 0.05, metal: true }); k.box(g, '#4A4E50', 0, H - 0.06, reach / 2, 0.05, 0.05, reach, { metal: true }); k.box(g, '#5B6062', 0, H - 0.05, reach + 0.24, 0.26, 0.05, 0.56, { metal: true });
    for (let i = 0; i < 6; i++) k.box(g, '#6B7072', 0, H - 0.012, reach + 0.07 + i * 0.07, 0.22, 0.026, 0.012, { metal: true }); const l = c.glass(g, new T.BoxGeometry(0.21, 0.008, 0.46)); l.position.set(0, H - 0.08, reach + 0.24); c.core(g, 0, H - 0.09, reach + 0.24, 0.006); c.down = true;
  },
  led_retrofit(c, g, { reach = 0.85, colour = '#5E5A50' }) { // new head clamped to an arm that carried another lamp
    const { k } = c; k.box(g, colour, 0, 0, 0.01, 0.12, 0.26, 0.018, { metal: true }); for (const [x, y] of [[-0.04, 0.1], [0.04, 0.1], [-0.04, -0.1]]) screw(k, g, { at: [x, y, 0.019], normal: OUT, r: 0.011, tone: 'iron', depth: 0.06 });
    k.tube(g, colour, [[0, -0.06, 0.012], [0, 0.1, reach * 0.25], [0, 0.26, reach * 0.62], [0, 0.27, reach]], 0.019, { steps: 14 }); k.box(g, '#9DA0A0', 0, 0.262, reach + 0.02, 0.07, 0.055, 0.1, { metal: true }); k.box(g, '#C3C5C2', 0, 0.255, reach + 0.21, 0.17, 0.034, 0.32, { metal: true });
    const l = c.glass(g, new T.BoxGeometry(0.13, 0.01, 0.25)); l.position.set(0, 0.234, reach + 0.21); c.core(g, 0, 0.225, reach + 0.21, 0.005); c.down = true; wallSupply(k, g, [[0.02, 0.13, reach * 0.4], [0.026, 0.22, reach * 0.72], [0.02, 0.24, reach]], 0.1, 0.04, 0.55); cableTie(k, g, { at: [0, 0.262, reach * 0.8], axis: [0, 0, 1], radius: 0.019, side: [1, -1, 0], r: 0.005 });
  },
};
const lathe = (pts, segs) => new T.LatheGeometry(pts.map(([x, y]) => new T.Vector2(x, y)), segs);
const sphereGeo = (r) => lathe(Array.from({ length: 13 }, (_, i) => { const a = -Math.PI / 2 + (i * Math.PI) / 12; return [i % 12 ? r * Math.cos(a) : 0, r * Math.sin(a)]; }), 24);

const M = (matte, metal, fill = 0.35) => ({ material: { 'sheet.matte': { material: matte }, 'sheet.metal': { material: metal, fill }, 'streetlamp.glass': { material: 'sodaGlass', fill: 0.25 }, 'streetlamp.core': { mode: 'skip' } }, fallback: metal });
// key: form, light source, lumens, height, period, places, style, materials, mass rules, label, note
const ROWS = {
  stone_lantern: ['stone', 'olive_oil_lamp', 20, 1.9, [1600, null], ['japanese'], 'japanese', ['granite', 'paper'], M('granite', 'steel'), 'Stone lantern with a six-sided fire box', 'Papered openings; lit with a small oil flame.'],
  oil_strung: ['strung', 'whale_oil_lamp', 60, null, [1745, 1840], ['french', 'belgian'], 'neoclassical', ['wroughtIron', 'sodaGlass'], M('pine', 'wroughtIron', 0.3), 'Oil lantern let down on a rope across the street', 'The rope runs over a pulley to a cleat, where the lamplighter unties it.'],
  oil_bracket: ['bracket', 'whale_oil_lamp', 20, null, [1720, 1830], ['english', 'american'], 'georgian', ['wroughtIron', 'sodaGlass'], M('pine', 'wroughtIron', 0.5), 'Glass-bowl oil lamp on a wall bracket', null],
  gas_post: ['post', 'gas_flame', 201, 3.1, [1814, 1920], ['english', 'european', 'american'], 'victorian', ['castIron', 'sodaGlass'], M('concrete', 'castIron', 0.3), 'Cast-iron gas post with a square lantern and ladder rest', 'Posts of 8 to 10 feet were usual in the surveyed English town.'],
  gas_bracket: ['bracket', 'gas_mantle', 700, null, [1890, 1950], ['european', 'levantine'], 'victorian', ['wroughtIron', 'sodaGlass'], M('pine', 'wroughtIron', 0.5), 'Six-sided gas lantern on a scrolled bracket', null],
  arc_mast: ['post', 'carbon_arc', null, 7.5, [1878, 1925], ['american', 'french', 'english'], 'industrial', ['castIron', 'sodaGlass'], M('concrete', 'castIron', 0.22), 'Open-arc globe on a tall iron mast', null],
  dish_bracket: ['bracket', 'tungsten', 800, null, [1908, 1965], ['american', 'european', 'levantine'], 'industrial', ['steel', 'sodaGlass'], M('pine', 'steel', 0.3), 'Enamel dish on a swan-neck wall arm', null],
  strung_disc: ['strung', 'tungsten', 1500, null, [1930, null], ['turkish', 'italian', 'european'], 'vernacular', ['steel', 'sodaGlass'], M('abs', 'steel', 0.45), 'Enamel disc on a tensioned wire across a lane', null],
  concrete_post: ['post', 'mercury', 6000, 6, [1950, 1990], ['british', 'east_european'], 'modernist', ['concrete', 'steel'], M('concrete', 'steel', 0.3), 'Precast concrete column with a mercury bowl', null],
  steel_cobra: ['post', 'sodium_high', 10000, 8, [1967, null], ['american', 'european', 'asian'], 'modern', ['steel', 'polycarbonate'], M('concrete', 'steel', 0.2), 'Galvanised column with a sodium head', null],
  led_post: ['post', 'led_cool', 6000, 5, [2009, null], ['european', 'asian', 'american'], 'contemporary', ['aluminium', 'polycarbonate'], M('concrete', 'aluminium', 0.25), 'Slim column with a flat LED head', null],
  led_retrofit: ['bracket', 'led_cool', 3500, null, [2009, null], ['turkish', 'european'], 'contemporary', ['steel', 'aluminium'], M('concrete', 'steel', 0.3), 'New LED head on an old wall arm', null],
};
// Default size [w, d, h] in metres and mass in kilograms, measured from the default geometry of each row.
const MEASURED = {
  stone_lantern: [0.779, 0.9, 1.9, 519],
  oil_strung: [6.054, 0.491, 2.719, 43.3],
  oil_bracket: [0.315, 0.748, 0.6, 15.7],
  gas_post: [0.56, 0.52, 3.258, 142],
  gas_bracket: [0.335, 0.705, 0.808, 26.5],
  arc_mast: [0.6, 1.41, 7.669, 221],
  dish_bracket: [0.48, 1.078, 0.736, 11.4],
  strung_disc: [6.084, 0.556, 0.529, 36.9],
  concrete_post: [0.276, 1.41, 6.247, 419],
  steel_cobra: [0.52, 2.02, 8.329, 157],
  led_post: [0.48, 1.26, 5.004, 50.1],
  led_retrofit: [0.197, 1.261, 0.815, 9.3],
};
const variantRow = (key, r, m) => designRow({ id: `streetlamp.${key}`, family: 'streetlamp', form: r[0], label: r[9], eraStart: r[4][0], eraEnd: r[4][1], culture: r[5], style: r[6], materials: r[7], factory: 'createPeriodStreetLamp', options: { variant: key }, body: r[8], size: m.slice(0, 3), kg: m[3], range: { w: [m[0] * 0.5, m[0] * 2.5], d: [m[1] * 0.5, m[1] * 2.5], h: [m[2] * 0.6, m[2] * 1.8] }, note: `${r[10] ? `${r[10]} ` : ''}A composite period form; dates are working assumptions within the years of its light source.` });
export const STREET_LAMP_VARIANTS = defineVariants(Object.keys(ROWS).filter((k) => MEASURED[k]).map((k) => variantRow(k, ROWS[k], MEASURED[k])));
export const STREET_LAMP_KEYS = Object.freeze(Object.keys(ROWS));
export const streetLampMatter = (key) => ROWS[key]?.[8] ?? null;

/**
 * Builds a street lamp. `height` for posts, `reach` for arms, `a`, `b` and `sag` for strung lamps, `missing`
 * for a lost pane, `lumens` and `source` to override the period's light, `atlas` to share a street's texture.
 * API: `setLit(u)`, 0 dark to 2. Anchors: `light`.
 */
export function createPeriodStreetLamp(K, parent, opts = {}) {
  const { variant = 'gas_post', atlas: shared = null, x = 0, y = 0, z = 0, yaw = 0, lit = 0, priority = 1, ...o } = opts;
  if (!Object.hasOwn(ROWS, variant)) throw new RangeError(`createPeriodStreetLamp: unknown variant "${variant}" (expected ${STREET_LAMP_KEYS.join(', ')})`);
  const [form, period, flux, tall] = ROWS[variant], source = o.source ?? period, src = resolveLightSource(source), name = uid('PeriodStreetLamp', opts.name), k = shared ?? createSheetAtlas(K, { width: 1024 });
  const height = o.height ?? tall;
  if (tall && !(height >= tall * 0.6 && height <= tall * 1.7)) throw new RangeError(`createPeriodStreetLamp: ${variant} stands ${(tall * 0.6).toFixed(1)} to ${(tall * 1.7).toFixed(1)} m high (got ${height})`);
  if (form === 'strung' && (o.a || o.b) && !(Math.hypot((o.b?.[0] ?? 0) - (o.a?.[0] ?? 0), (o.b?.[2] ?? 0) - (o.a?.[2] ?? 0)) > 1)) throw new RangeError(`createPeriodStreetLamp: ${variant} needs a and b more than 1 m apart`);
  const g = K.anchor(parent, name, x, y, z); g.rotation.y = yaw;
  const own = (label, tone) => { const m = K.mat(tone, 0.4, 0, { unique: true, name: label, emissive: '#000000', emissiveIntensity: 0 }); return m; };
  const paper = variant === 'stone_lantern', glass = own('streetlamp.glass', paper ? '#D9CFB4' : '#CBC6B5'), core = own('streetlamp.core', '#E9E4D4'), cores = [];
  const c = { k, origin: g, down: false,
    glass(p, geo) { K.ensureOutward(geo); if (!geo.attributes.normal) geo.computeVertexNormals(); const m = K.solid(K.mesh(p, geo, glass)); m.userData.nxNoBake = true; return m; },
    core(p, u, v, w, r) { cores.push([p, u, v, w]); const m = K.solid(K.mesh(p, sphereGeo(r), core, u, v, w)); m.userData.nxNoBake = true; return m; },
    bulb(p, u, v, w, r) { cores.push([p, u, v, w]); const m = K.solid(K.mesh(p, sphereGeo(r), glass, u, v, w)); m.userData.nxNoBake = true; return m; } };
  BUILD[variant](c, g, { ...o, height });
  const light = K.anchor(cores[0][0], `${name}.light`, cores[0][1], cores[0][2], cores[0][3]);
  // An authored look for rigs without photometry; the flux itself comes from the emitter.
  const tone = src.kelvin.value < 2300 ? '#FFB35C' : src.kelvin.value < 3300 ? '#FFD9A0' : '#E9F0F5';
  const show = (u) => { for (const [m, w] of [[glass, 0.55], [core, 1.6]]) { m.emissive.set(tone); m.emissiveIntensity = w * u; } };
  const state = createEmitterState(show, 0); state.on = lit > 0; state.level = lit;
  tagEmitter(g, { id: name, source, anchor: light, axis: [0, -1, 0], lumens: o.lumens ?? flux ?? src.lumens.value, priority, state, ...(c.down ? { beam: { angle: 1.25, penumbra: 0.8 } } : {}), look: { color: tone, intensity: Math.min(30, 2 + (o.lumens ?? flux ?? src.lumens.value) / 400), distance: 0, decay: 2 }, drive: (f, level, glow) => { if (glow) { paintGlow(glass, glow, f.gain * level * 0.3, 0.1); paintGlow(core, glow, f.gain * level, 0.4); } } });
  const row = STREET_LAMP_VARIANTS[`streetlamp.${variant}`];
  tagProp(g, { id: name, mounted: form !== 'post' && form !== 'stone', ...(row ? bodySpec(g, row) : {}) });
  const mounts = form === 'bracket' ? mountPoints(g).filter((m) => m.normal[2] > 0.99 && m.at[2] < 0.05).map((m) => ({ at: [m.at[0], m.at[1], 0], normal: [0, 0, 1] })) : form === 'strung' ? [[o.a ?? [-3, 5, 0], 1], [o.b ?? [3, 5, 0], -1]].map(([at, s]) => { const A = o.a ?? [-3, 5, 0], B = o.b ?? [3, 5, 0], f = Math.hypot(B[0] - A[0], B[2] - A[2]); return { at, normal: [(s * (B[0] - A[0])) / f, 0, (s * (B[2] - A[2])) / f] }; }) : [];
  g.userData.nx.streetlamp = { variant, mount: { post: 'standing', stone: 'standing', strung: 'strung', bracket: 'screwed' }[form], source, mounts, era: ROWS[variant][4] };
  if (!shared) k.finish(g);
  function setLit(u) { if (!(u >= 0 && u <= 2)) throw new RangeError(`setLit: level must lie within 0 and 2 (got ${u})`); state.level = u; state.on = u > 0; }
  return expose(g, { setLit }, { light }, { variant, height, source, lumens: o.lumens ?? flux ?? src.lumens.value });
}
