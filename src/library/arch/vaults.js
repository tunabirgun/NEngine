/**
 * Vaults and domes. The springing line lies on y = 0, so a vault is placed at the height of its
 * supports. `section: 'stage'` drops the webs that face the stage camera and keeps the ribs.
 */

import { archCurve } from './rules.js';
import { archRing, blockOn, concat, loft, mapSoup, move, shell, slab, softBlock, sweep, turnY, turned, wallPieces } from './geometry.js';
import { begin, finish, positive, seen } from './parts.js';

const PI = Math.PI;
const TAU = 2 * PI;
const { sin, cos, abs, min, max, round, hypot, sqrt } = Math;
const lerp = (a, b, t) => a + (b - a) * t;
const range = (n, f) => Array.from({ length: n }, (_, i) => f(i));

// Azimuths kept by a stage section: the half turned away from the camera quarter (+X, +Z).
const FAR = [PI * 0.72, PI * 1.78];
const facing = (x, z) => x + z > 1e-6;

// Moulded rib: a flat back let into the web, a keeled roll toward the room.
const ribSection = (w, h) => [[-w / 2, h * 0.22], [w / 2, h * 0.22], [w / 2, -h * 0.2], [w * 0.3, -h * 0.42], [w * 0.24, -h * 0.66], [0, -h * 0.78], [-w * 0.24, -h * 0.66], [-w * 0.3, -h * 0.42], [-w / 2, -h * 0.2]];

/** Pointed curve over `span` that reaches exactly `rise`; round when the rise is half the span. */
function curveTo(span, rise, segments = 24) {
  const h = span / 2;
  if (rise < h - 1e-6) return archCurve('segmental', span, { rise, segments });
  if (rise < h + 1e-6) return archCurve('round', span, { segments });
  const sharpness = (h * h + rise * rise) / (4 * h * h);
  return archCurve(sharpness < 1 ? 'drop' : 'lancet', span, { sharpness, segments });
}

const SIDES = { back: [0, -1], left: [-1, 0], front: [0, 1], right: [1, 0] };

// Web of one cell, ruled between a wall arch and the diagonal above it.
function web(side, w, d, wall, diag, t) {
  const [sx, sz] = SIDES[side];
  const alongX = sx === 0;
  const L = hypot(w, d);
  const n = wall.points.length - 1;
  const at = (u, v) => {
    const i = round(u * n);
    const [a, y] = wall.points[i];
    const [s, yd] = diag[i];
    const p = alongX ? [a, y, (sz * d) / 2] : [(sx * w) / 2, y, a];
    const q = alongX ? [(s / L) * w, yd, (sz * abs(s) * d) / L] : [(sx * abs(s) * w) / L, yd, (s / L) * d];
    return [lerp(p[0], q[0], v), lerp(p[1], q[1], v), lerp(p[2], q[2], v)];
  };
  return shell(n, 5, at, (u, v) => {
    const p = at(u, v);
    const [a, b] = wall.normals[round(u * n)];
    return alongX ? [p[0] + a * t, p[1] + b * t, p[2]] : [p[0], p[1] + b * t, p[2] + a * t];
  });
}

export const VAULT_VARIANT = Object.freeze({ barrel: 'vault.barrel', groin: 'vault.groin', rib: 'vault.rib_bay', fan: 'vault.fan_bay' });

/**
 * Vault over one bay, `width` along X by `depth` along Z.
 *   `barrel`  runs along `axis`, banded every `bands` metres (0 for none)
 *   `groin`   two crossing barrels
 *   `rib`     quadripartite: round diagonals, pointed wall arches rising to the same crown
 *   `fan`     four conoids meeting a flat panel
 */
export function createVault(K, parent, opts = {}) {
  const { type = 'rib', width: w = 4, depth: d = 3.6, thickness: t = 0.14, section = 'full', openCorner = false } = opts;
  if (!Object.prototype.hasOwnProperty.call(VAULT_VARIANT, type)) throw new RangeError(`createVault: unknown type "${type}" (expected one of: ${Object.keys(VAULT_VARIANT).join(', ')})`);
  positive('createVault', { width: w, depth: d, thickness: t });
  const cut = seen(section, 'createVault');
  const p = begin(K, parent, 'Vault', opts);
  const stone = opts.material ?? 'limestone';
  const skin = opts.webMaterial ?? 'limewash';
  const sides = cut ? ['back', 'left'] : Object.keys(SIDES);
  let rise = 0;
  let height = 0;

  if (type === 'barrel') {
    const { axis = 'x', profile = 'round', bands = 2 } = opts;
    const span = axis === 'x' ? d : w, length = axis === 'x' ? w : d;
    const curve = archCurve(profile, span, { rise: opts.rise, segments: 32 });
    const n = curve.points.length - 1;
    const keep = cut ? round(n * 0.6) : n;
    const lay = ([a, y, l]) => (axis === 'x' ? [l, y, a] : [a, y, l]);
    const out = curve.offset(t);
    p.add(skin, shell(keep, 1, (u, v) => lay([...curve.points[round(u * keep)], (v - 0.5) * length]), (u, v) => lay([...out[round(u * keep)], (v - 0.5) * length])), 'shell');
    const g = 0.07;
    if (bands) {
      const inner = archCurve(profile, span - 2 * g, { rise: opts.rise, segments: 32 });
      const count = max(2, round(length / bands) + 1);
      p.add(stone, concat(...range(count, (i) => {
        const z = lerp(-length / 2 + 0.16, length / 2 - 0.16, i / (count - 1));
        const ring = archRing(inner, g + t * 0.6, 0.3, { z });
        return axis === 'x' ? mapSoup(ring, ([a, b, c]) => [c, b, a]) : ring;
      })), 'bands');
    }
    for (const s of cut ? [-1] : [-1, 1]) {
      const b = softBlock(-0.05, 0.12, -0.16, 0.03, -length / 2, length / 2, 0.02);
      const laid = mapSoup(b, ([a, y, l]) => lay([s * (span / 2 - a), y, l]));
      p.add(stone, laid, 'impost');
    }
    rise = curve.rise;
    height = rise + t;
    p.record({ kind: 'arch', profile, span, rise, points: curve.points, opts: opts.rise ? { rise: opts.rise } : {} });
  } else if (type === 'fan') {
    const { ribs = 7 } = opts;
    const R = min(w, d) / 2, r0 = 0.1;
    rise = opts.rise ?? R * 0.92;
    const radius = (k) => r0 + (R - r0) * (1 - sqrt(max(0, 1 - k ** 2.1)));
    const corners = [[-1, -1], [1, -1], [-1, 1], [1, 1]].filter(([, b]) => !cut || b < 0);
    for (const [sx, sz] of corners) {
      const cx = (sx * w) / 2, cz = (sz * d) / 2;
      // The conoid fills a quarter turn that opens toward the middle of the bay.
      const dir = (u) => { const a = (PI / 2) * u; return [-sx * cos(a), -sz * sin(a)]; };
      const ks = range(13, (i) => sin((PI / 2) * (i / 12)));
      p.add(stone, loft(ks.map((k) => [[cx, rise * k, cz], ...range(17, (i) => { const [a, b] = dir(i / 16); return [cx + a * radius(k), rise * k, cz + b * radius(k)]; })])), 'conoid');
      const lines = range(ribs, (i) => {
        const [a, b] = dir(i / (ribs - 1));
        return sweep(ks.map((q) => q * 0.998).map((k) => [cx + a * (radius(k) + 0.004), rise * k, cz + b * (radius(k) + 0.004)]), [[-0.024, 0.002], [0.024, 0.002], [0.02, -0.03], [0, -0.05], [-0.02, -0.03]], [-b, 0, a], { toward: [cx + a * R * 2, 0, cz + b * R * 2] });
      });
      const hoops = [0.62, 0.9].map((k) => sweep(range(15, (i) => { const [a, b] = dir(i / 14); return [cx + a * (radius(k) + 0.012), rise * k, cz + b * (radius(k) + 0.012)]; }), [[-0.022, -0.022], [0.022, -0.022], [0.022, 0.022], [-0.022, 0.022]], [0, 1, 0]));
      p.add(stone, concat(...lines, ...hoops), 'ribs');
    }
    p.add(stone, cut ? blockOn(0, rise - 0.002, -d / 2 + d * 0.06, w, t, d * 0.12) : blockOn(0, rise - 0.002, 0, w, t, d), 'panel');
    if (!cut) p.add(stone, turned([[0.03, rise - 0.34], [0.14, rise - 0.26], [0.1, rise - 0.16], [0.24, rise - 0.08], [0.3, rise + 0.01]], 24), 'boss');
    height = rise + t;
  } else {
    const L = hypot(w, d);
    const ribbed = type === 'rib';
    rise = opts.rise ?? (ribbed ? L / 2 : max(w, d) / 2);
    const make = (span) => (ribbed ? curveTo(span, rise) : archCurve('round', span, { segments: 24 }));
    const stretch = (c, span) => (ribbed ? c : { ...c, points: c.points.map(([a, y]) => [a, (y * rise) / (span / 2)]) });
    const arches = { back: stretch(make(w), w), left: stretch(make(d), d) };
    arches.front = arches.back;
    arches.right = arches.left;
    const diagonal = ribbed ? make(L).points : null;
    for (const s of sides) {
      const wall = arches[s];
      const spanS = SIDES[s][0] === 0 ? w : d;
      // A groin lies at the height of the wall arch, so its web is ruled level.
      p.add(skin, web(s, w, d, wall, diagonal ?? wall.points.map(([a, y]) => [(a / spanS) * L, y]), t), `web.${s}`);
    }
    if (!ribbed) {
      // Broad flat bands mark the bay where the cut has taken the webs away.
      const band = [[-0.14, -0.05], [0.14, -0.05], [0.14, t * 0.55], [-0.14, t * 0.55]];
      for (const [s, [sx, sz]] of Object.entries(SIDES)) p.add(stone, sweep(arches[s].points.map(([a, y]) => (sx === 0 ? [a, y, sz * (d / 2 - 0.13)] : [sx * (w / 2 - 0.13), y, a])), band, [abs(sz) ? 0 : 1, 0, abs(sz) ? 1 : 0], { toward: [0, -0.01, 0] }), 'band');
    }
    if (ribbed) {
      const rib = opts.rib ?? 0.17;
      const wallRib = ribSection(rib * 1.25, rib * 1.35), diagRib = ribSection(rib, rib * 1.35);
      const ribSides = openCorner ? ['back', 'left'] : Object.keys(SIDES);
      for (const s of ribSides) {
        const [sx, sz] = SIDES[s];
        const path = arches[s].points.map(([a, y]) => (sx === 0 ? [a, y, (sz * d) / 2] : [(sx * w) / 2, y, a]));
        p.add(stone, sweep(path, wallRib, [abs(sz) ? 0 : 1, 0, abs(sz) ? 1 : 0], { toward: [(sx * w) / 2, -0.01, (sz * d) / 2] }), 'wallRib');
      }
      for (const s of [-1, 1]) {
        const pts = openCorner && s === 1 ? diagonal.filter(([a]) => a <= 1e-6) : diagonal;
        const path = pts.map(([a, y]) => [(a / L) * w, y, (s * a * d) / L]);
        p.add(stone, sweep(path, diagRib, [-s * d, 0, w], { toward: [0, -0.01, 0] }), 'diagonalRib');
      }
      p.add(stone, turned([[0.05, rise - rib * 1.9], [rib * 0.95, rise - rib * 1.6], [rib * 1.15, rise - rib * 0.8], [rib * 0.9, rise + 0.02]], 24), 'boss');
      p.record({ kind: 'arch', profile: arches.back.profile, span: w, rise: arches.back.rise, points: arches.back.points, opts: ['drop', 'lancet'].includes(arches.back.profile) ? { sharpness: (w * w / 4 + rise * rise) / (w * w) } : {} });
    }
    height = rise + t;
  }
  return finish(p, VAULT_VARIANT[type], { type, width: w, depth: d, rise, height, crownY: rise, thickness: t, section }, { crown: K.anchor(p.g, `${p.name}.crown`, 0, rise - 0.3, 0) });
}

// ── Domes ────────────────────────────────────────────────────────────────────

const sphere = (r, y, a, phi) => [r * cos(phi) * cos(a), y + r * sin(phi), r * cos(phi) * sin(a)];

// Shell of revolution between two elevations, whole or cut to the far side.
function domeShell(r, t, y, phi0, phi1, arc, nu, nv) {
  const [a0, a1] = arc ?? [0, TAU];
  const f = (rad) => (u, v) => sphere(rad, y, lerp(a0, a1, u), lerp(phi0, phi1, v));
  return shell(nu, nv, f(r), f(r + t), { wrap: !arc });
}
// Moulded ring of rectangular section on radius `r`.
const hoop = (r0, r1, y0, y1, arc, n = 64) => {
  const [a0, a1] = arc ?? [0, TAU];
  const f = (r) => (u, v) => { const a = lerp(a0, a1, u); return [r * cos(a), lerp(y0, y1, v), r * sin(a)]; };
  return shell(n, 1, f(r0), f(r1), { wrap: !arc });
};

// Dome over a ring at `y`, on an optional drum of `windows` arched lights.
function drumAndDome(p, stone, skin, { r, t, y, arc, drum, windows }) {
  const kept = (a) => !arc || (a > arc[0] && a < arc[1]);
  p.add(stone, hoop(r - 0.09, r + t + 0.06, y - 0.02, y + 0.1, arc), 'cornice');
  let at = y + 0.1;
  if (drum > 0) {
    const step = TAU / windows;
    const w = step * (r + t / 2) * 0.46;
    const ring = [];
    for (let i = 0; i < windows; i++) {
      const a = (i + 0.5) * step;
      if (!kept(a)) continue;
      const full = 2 * (r + t) * Math.tan(step / 2);
      for (const s of wallPieces({ width: full, height: drum, thickness: t, openings: [{ x: 0, y: drum * 0.16, w, h: drum * 0.72, arch: true, segments: 10 }] })) ring.push(move(turnY(move(s, 0, at - 0.004, -r), -a - PI / 2), 0));
    }
    ring.forEach((s) => p.add(skin, s, 'drum'));
    at += drum - 0.01;
    p.add(stone, hoop(r - 0.05, r + t + 0.05, at - 0.01, at + 0.07, arc), 'ring');
    at += 0.06;
  }
  p.add(skin, domeShell(r, t, at, 0, PI / 2, arc, arc ? 40 : 64, 16), 'dome');
  return at + r + t;
}

export const DOME_VARIANT = Object.freeze({ pendentive: 'vault.pendentive_dome', squinch: 'vault.squinch_dome', coffered: 'vault.coffered_dome' });

/**
 * Dome over a square bay of `side`, or a coffered rotunda of that diameter.
 *   `pendentive`  spherical triangles between four round arches, then a drum with `windows`
 *   `squinch`     corner hoods turn the square into an octagon
 *   `coffered`    `rings` of `coffers` under an open eye of `oculus` times the diameter
 */
export function createDome(K, parent, opts = {}) {
  const { type = 'pendentive', side = 4, thickness: t = 0.16, section = 'full' } = opts;
  if (!Object.prototype.hasOwnProperty.call(DOME_VARIANT, type)) throw new RangeError(`createDome: unknown type "${type}" (expected one of: ${Object.keys(DOME_VARIANT).join(', ')})`);
  positive('createDome', { side, thickness: t });
  const cut = seen(section, 'createDome');
  const arc = cut ? FAR : null;
  const p = begin(K, parent, 'Dome', opts);
  const r = side / 2;
  const stone = opts.material ?? 'limestone';
  const skin = opts.webMaterial ?? (type === 'coffered' ? 'concrete' : 'limewash');
  const anchors = {};
  const info = { type, side, radius: r, section };

  if (type === 'pendentive') {
    const { drum = side * 0.16, windows = 20 } = opts;
    const R = r * Math.SQRT2;
    for (let q = 0; q < 4; q++) {
      const mid = PI / 4 + (PI / 2) * q;
      if (cut && q === 0) continue;
      const f = (rad) => (u, v) => {
        const y = v * r;
        const rho = sqrt(R * R - y * y);
        const open = PI / 4 - Math.acos(min(1, r / rho));
        const a = mid + (u - 0.5) * 2 * open;
        const k = rad / R;
        return [rho * cos(a) * k, y * k, rho * sin(a) * k];
      };
      p.add(skin, shell(16, 12, f(R), f(R + t)), 'pendentive');
    }
    const curve = archCurve('round', side, { segments: 32 });
    for (const [s, [sx, sz]] of Object.entries(SIDES)) {
      const ring = archRing(archCurve('round', side - 0.12, { segments: 32 }), t + 0.1, 0.34, { count: 0 });
      p.add(stone, sx === 0 ? move(ring, 0, 0, sz * (r + 0.1)) : move(turnY(ring, PI / 2), sx * (r + 0.1)), `arch.${s}`);
    }
    info.height = drumAndDome(p, stone, skin, { r, t, y: r, arc, drum, windows });
    info.drumY = r + 0.1;
    p.record({ kind: 'arch', profile: 'round', span: side, rise: curve.rise, points: curve.points, opts: {} });
  } else if (type === 'squinch') {
    const { drum = 0, windows = 16 } = opts;
    const a = side / (1 + Math.SQRT2);
    const zone = a / 2 + 0.24;
    for (let k = 0; k < 8; k++) {
      const yaw = (PI / 4) * k;
      const nx = -sin(yaw), nz = -cos(yaw);
      if (cut && facing(nx, nz)) continue;
      const lay = (s) => turnY(move(s, 0, 0, -r), yaw);
      const corner = k % 2 === 1;
      const openings = corner ? [{ x: 0, y: 0, w: a - 0.1, h: a / 2 - 0.05, arch: true, segments: 20 }] : [];
      wallPieces({ width: a, height: zone, thickness: t, openings }).forEach((s) => p.add(skin, lay(s), 'octagon'));
      if (!corner) continue;
      // Hood: a cone from the corner of the square to the arch across it, in receding orders.
      const deep = r * (Math.SQRT2 - 1);
      const c = archCurve('round', a - 0.1, { segments: 20 });
      const n = c.points.length - 1;
      const hood = (off) => (u, v) => { const [x, y] = c.points[round(u * n)]; const [mx, my] = c.normals[round(u * n)]; return [(x + mx * off) * v, (y + my * off) * v + (1 - v) * off * 0.5, -deep * (1 - v) - (1 - v) * off * 0.6 - 0.001]; };
      p.add(skin, lay(shell(n, 6, hood(0), hood(t))), 'squinch');
      // The square corner outside the hood, so the conical back never shows.
      const n1 = [-Math.SQRT1_2, -Math.SQRT1_2], c0 = [0, -deep];
      const leg = (sx) => [[(sx * a) / 2, 0], [(sx * a) / 2 - sx * n1[0] * t, n1[1] * t], [0, -deep - t * Math.SQRT2], c0];
      for (const sx of [-1, 1]) p.add(skin, lay(slab(sx < 0 ? leg(-1) : leg(1), 0, zone - 0.001)), 'corner');
      p.add(skin, lay(slab([[-a / 2, -t], [a / 2, -t], [0, -deep + 0.02]], zone - 0.1, zone - 0.004)), 'cornerTop');
      for (const [v, w] of [[1, 0.09], [0.66, 0.07], [0.36, 0.05]]) {
        const inner = archCurve('round', (a - 0.1) * v - 0.02, { segments: 20 });
        p.add(stone, lay(archRing(inner, w + 0.01, 0.1, { z: -deep * (1 - v) + (v === 1 ? 0.02 : 0) })), 'order');
      }
    }
    info.height = drumAndDome(p, stone, skin, { r, t, y: zone, arc, drum, windows });
  } else {
    const { rings = 5, coffers = 28, oculus = 0.21 } = opts;
    const top = Math.acos(oculus);
    const field = top * 0.74, foot = 0.06;
    const deep = opts.recess ?? r * 0.065;
    p.add(skin, domeShell(r + deep, t, 0, 0, top, arc, arc ? 48 : 84, 18), 'shell');
    const [a0, a1] = arc ?? [0, TAU];
    const step = TAU / coffers;
    const patch = (r0, b0, b1, f0, f1, nu, nv) => { const f = (rad) => (u, v) => sphere(rad, 0, lerp(b0, b1, u), lerp(f0, f1, v)); return shell(nu, nv, f(r0), f(r + deep + 0.012)); };
    const level = (y) => foot + (field - foot) * (1 - (1 - y / rings) ** 1.25);
    // Two orders of ribs give each coffer its stepped sinking.
    for (const [k, meridian, parallel] of [[0, 0.2, 0.024], [0.5, 0.38, 0.05]]) {
      const lines = [];
      const n0 = Math.ceil(a0 / step - 1e-6), n1 = Math.floor(a1 / step + 1e-6);
      for (let i = n0; i <= (arc ? n1 : n1 - 1); i++) lines.push(patch(r + deep * k, max(a0, i * step - (step * meridian) / 2), min(arc ? a1 : 1e9, i * step + (step * meridian) / 2), foot * 0.5, field, 1, 14));
      p.add(skin, concat(...lines), 'meridians');
      for (let j = 0; j <= rings; j++) {
        const f = level(j);
        const band = [max(0, f - parallel), j === rings ? top : f + parallel];
        const g = (rad) => (u, v) => sphere(rad, 0, lerp(a0, a1, u), lerp(band[0], band[1], v));
        p.add(skin, shell(arc ? 48 : 84, j === rings ? 5 : 1, g(r + deep * k + (j === rings ? 0.003 : 0)), g(r + deep + 0.014), { wrap: !arc }), 'parallel');
      }
    }
    const er = r * oculus, ey = r * sin(top);
    p.add(opts.rimMaterial ?? 'bronzeDark', hoop(er - 0.035, er + 0.05, ey - 0.02, ey + deep + t + 0.03, arc, 40), 'rim');
    p.add(stone, hoop(r - 0.1, r + deep + t + 0.08, -0.16, 0.02, arc, 84), 'cornice');
    anchors.oculus = K.anchor(p.g, `${p.name}.oculus`, 0, ey, 0);
    Object.assign(info, { height: r + deep + t, oculusRadius: er, oculusY: ey, coffers, rings });
  }
  return finish(p, DOME_VARIANT[type], info, anchors);
}

/**
 * Muqarnas hood reduced to its corbelled order: `tiers` of small concave cells, each row half a
 * cell out of step with the last and leaning further over the space. `arc` is `half` (a portal
 * hood facing +Z), `quarter` (a corner) or `full` (a dome).
 */
export function createMuqarnas(K, parent, opts = {}) {
  const { width = 2.4, tiers = 5, cells = 9, arc = 'half' } = opts;
  positive('createMuqarnas', { width, tiers, cells });
  const span = { half: [PI, TAU], quarter: [PI, PI * 1.5], full: [0, TAU] }[arc];
  if (!span) throw new RangeError(`createMuqarnas: unknown arc "${arc}" (expected one of: half, quarter, full)`);
  const p = begin(K, parent, 'Muqarnas', opts);
  const R = width / 2, H = opts.rise ?? width * 0.62;
  const back = R * 1.18 + 0.1;
  const radius = (i) => R * cos((min(tiers, i) / tiers) * PI * 0.47);
  const level = (i) => H * (i / tiers) ** 0.94;
  for (let i = 0; i < tiers; i++) {
    const n = max(3, round(cells * (arc === 'full' ? 2 : arc === 'half' ? 1 : 0.5) * (1 - 0.55 * (i / tiers) ** 1.6)));
    const shift = i % 2 ? 0.5 : 0;
    const per = 8, nu = n * per;
    const r0 = radius(i), r1 = radius(i + 1);
    const y0 = level(i), y1 = level(i + 1);
    const pitch = ((span[1] - span[0]) * r0) / n;
    const front = (u, v) => {
      const a = lerp(span[0], span[1], u);
      const s = abs(sin(PI * (u * n + shift)));
      const lean = v ** 2.4;
      const rho = max(0.02, lerp(r0 - 0.02, r1, lean) + pitch * 0.42 * s ** 0.7 * (1 - lean) ** 0.6);
      return [rho * cos(a), lerp(y0, y1, v) + (i ? 0.001 : 0), rho * sin(a)];
    };
    const rear = (u, v) => { const a = lerp(span[0], span[1], u); return [back * cos(a), lerp(y0, y1, v) + (i ? 0.001 : 0), back * sin(a)]; };
    p.add(opts.material ?? 'limewash', shell(nu, 9, front, rear, { wrap: arc === 'full' }), 'tier', { crease: 0.5 });
  }
  return finish(p, 'vault.muqarnas', { width, height: H, tiers, cells, arc, radius: R });
}
