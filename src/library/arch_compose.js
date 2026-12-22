/**
 * NEngine Shell Composer: rooms and precincts from the architectural kit
 *
 * `composeShell(K, parent, spec, opts)` reads one plain object and returns the kind of shell the
 * hand-built rooms return: a tagged group with a floor, walls, openings, surfaces and anchors.
 *
 * ## Grid
 *
 * `grid: { x: [...], z: [...], storeys: [...] }` lists bay widths left to right (X), bay depths
 * back to front (Z) and storey heights, times `module` (default 1 m, storeys excepted). The plan
 * is centred on the origin; the shell floor is y = 0. Unequal bays make aisles and walks.
 * `cell [i, k]` is the i-th bay from the left and the k-th from the back; `node [i, k]` is a
 * crossing of grid lines, from `[0, 0]` at the back left to `[nx, nz]` at the front right.
 *
 * ## Spec
 *
 *   setting   `{ era: [from, to], year, culture, style, space }`. `year` is the moment the shell
 *             stands for and defaults to the middle of the era. Every part must have existed in
 *             it; name a variant in `allow` to admit a deliberate anachronism.
 *   floor     options of `createFloorBay`, or a list of them with `cells: [i0, k0, i1, k1]`.
 *             The first entry owns `info.floorId`. `null` leaves the ground bare.
 *   wells     cells whose ground lies lower: `[{ cells, y, floor }]`, for gardens and courts
 *   walls     `{ back, left, right, front }`, each options of `createWallBay` plus `height`,
 *             `on` and `openings`. An opening names its `bay`, or `u` metres along the wall:
 *             `{ kind: 'window', bay: 1, sill: 1, w: 0.8, h: 1.6, profile: 'lancet' }`
 *   parts     `[{ part, id, ...place, ...options }]`, built in order. `part` is a factory name
 *             without `create` (`column`, `vault`, `screenBay`). One placement of
 *               `nodes: 'all' | [[i, k], ...]`     one part per crossing, inset by `inset`
 *               `cell: [i, k]`, `cells: [i0, k0, i1, k1]` or `'each'`   fitted to the bay
 *               `line: { axis: 'x', at: k, from, to }`   along a grid line, facing +Z; `axis: 'z'`
 *                                                  runs along line `at: i` and faces +X
 *               `at: { x, z, yaw }`                metres
 *             plus `y`, `storey: n`, or `on: id` to stand on an earlier part.
 *   base      `{ drop }`, depth of the floating plinth; `false` for none
 *   cutaway   `'stage'` (default) leaves out the right and front walls and asks sectioned parts
 *             for their stage cut; `'none'` builds everything
 *   walk      `[[x, z], ...]`, a clear path tagged as a walking corridor at `walkY`
 *   lights    extra light entries, see below
 *
 * ## Shell
 *
 * `shell.userData.info` holds
 *   width, depth, height, wallT, bounds      as in the other shells
 *   floorId, walls { back, left, ... }       ids of the tagged floor and wall planes
 *   backOpenings, leftOpenings, rightOpenings, frontOpenings
 *       `{ id, kind, u, v, w, h, arch?, recessDepth, profile?, springY? }`: `u` along the wall
 *       from its middle, to the right as seen from inside, `v` the sill above the shell floor.
 *       A window in a wall 0.3 m or thicker is recessed to mid-depth and tagged as a ledge.
 *       Walls the cutaway removed still list theirs.
 *   grid { x, z, storeys }                   line positions and storey levels in metres
 *   parts [{ id, part, variant, x, y, z, yaw, width?, depth? }]
 *   surfaces [{ id, y, rect }]               every walkable or usable plane
 *   lightEntries [{ id, kind, position, direction, width, height }]
 *       `window`, `oculus`, `screen` or `open_side`; `direction` points into the space
 *   flags [{ name, x, y, z, width, depth, height }]
 *       boxes for `createLightFlag`, closing the sides the cutaway opened against the sun
 *   setting { eraStart, eraEnd, year, culture, style, space, variants }
 *       pass `year` to `auditLighting` or `auditEraConsistency`
 *   walkPath, walkY
 *
 * `shell.userData.anchors` holds `openings` (id to a node on the inner wall face at the sill,
 * +Z into the room, where a door or window is seated), `lights` (id to a node at each light
 * entry), `windowLight` and `oculusLight` for the first of each, and `parts` (id to group).
 * `shell.userData.api` gathers part setters such as `setGlow`.
 */

import { tagBorder, tagEnclosure, tagFurniture, tagSurface, tagWall, tagWalkCorridor } from '../validation/spatial_tags.js';
import { BASE_DROP } from './architecture.js';
import { uid, seat, expose, solidSpan } from './common.js';
import { ARCH_KIT_CATALOG, WALL_TYPES } from './arch_kit.js';
import { ARCH_KIT_VARIANTS } from './arch/variants.js';
import { INTERCOLUMNIATION, TATAMI, eraIntersection, erasOverlap } from './arch/rules.js';
import { normalizeOpenings } from './arch/enclosure.js';
import { oneOf, seen } from './arch/parts.js';

const PI = Math.PI;
const { min, max, round, cos, sin } = Math;

const SIDES = Object.freeze({
  back: { yaw: 0, normal: [0, 0, 1], axis: 'x' },
  left: { yaw: PI / 2, normal: [1, 0, 0], axis: 'z' },
  right: { yaw: -PI / 2, normal: [-1, 0, 0], axis: 'z' },
  front: { yaw: PI, normal: [0, 0, -1], axis: 'x' },
});
const LEDGE_WALL = 0.3;
const SECTIONED = Object.freeze(['vault', 'dome', 'roof', 'joistCeiling', 'coveredWalk', 'engawa']);

// How each part takes its size from the bay, line or storey it is placed on.
const FIT = Object.freeze({
  column: ({ storey }) => ({ height: storey }),
  colonnade: ({ bays, pitch, storey }) => ({ count: bays + 1, spacing: { axial: pitch }, height: storey }),
  arcade: ({ bays, pitch }) => ({ bays, pitch }),
  coveredWalk: ({ bays, pitch }) => ({ bays, pitch }),
  entablature: ({ length, pitch }) => ({ length, pitch }),
  balustrade: ({ length }) => ({ length }),
  beam: ({ length }) => ({ length }),
  engawa: ({ length, width, depth }) => ({ width: length ?? width, ...(depth ? { depth } : {}) }),
  truss: ({ length, width }) => ({ span: length ?? width }),
  wallBay: ({ length, storey }) => ({ width: length, height: storey }),
  screenBay: ({ length, storey }) => ({ width: length, height: storey }),
  dome: ({ width, depth }) => ({ side: min(width, depth) }),
  muqarnas: ({ width }) => ({ width }),
});
const fitCell = ({ width, depth }) => ({ width, depth });

const cumulative = (list, centred) => {
  const total = list.reduce((s, v) => s + v, 0);
  const out = [centred ? -total / 2 : 0];
  for (const v of list) out.push(out[out.length - 1] + v);
  return out;
};
const factoryOf = (part) => {
  const name = `create${part[0].toUpperCase()}${part.slice(1)}`;
  return oneOf(ARCH_KIT_CATALOG, name, 'composeShell', `part "${part}" as`);
};
const quarter = (yaw) => ((round(yaw / (PI / 2)) % 4) + 4) % 4;
// Axis-aligned extent of a box after a quarter turn about its own origin.
const turnRect = ({ minX, maxX, minZ, maxZ }, x, z, yaw) => {
  const c = cos(yaw), s = sin(yaw);
  const xs = [], zs = [];
  for (const a of [minX, maxX]) for (const b of [minZ, maxZ]) { xs.push(x + c * a + s * b); zs.push(z + c * b - s * a); }
  return { minX: min(...xs), maxX: max(...xs), minZ: min(...zs), maxZ: max(...zs) };
};

/** Plan of a spec before anything is built: grid lines in metres and the overall size. */
export function planGrid(spec) {
  const m = spec.module ?? 1;
  const { x = [4], z = [4], storeys = [3] } = spec.grid ?? {};
  for (const [name, list] of [['x', x], ['z', z], ['storeys', storeys]]) {
    if (!Array.isArray(list) || !list.length || !list.every((v) => Number.isFinite(v) && v > 0)) throw new RangeError(`composeShell: grid.${name} must list positive sizes`);
  }
  const X = cumulative(x.map((v) => v * m), true), Z = cumulative(z.map((v) => v * m), true), S = cumulative(storeys, false);
  return { x: X, z: Z, storeys: S, width: X[X.length - 1] - X[0], depth: Z[Z.length - 1] - Z[0], height: S[S.length - 1] };
}

/**
 * Era record of a shell from its declared setting and the variants it uses. Throws when a part
 * and the era never share a year, or when a part did not exist in the stated `year`.
 */
export function resolveSetting(setting = {}, variants = [], allow = []) {
  const used = [...new Set(variants)].sort();
  const rows = used.filter((id) => !allow.includes(id)).map((id) => ARCH_KIT_VARIANTS[id]);
  const common = eraIntersection(rows.map((r) => [r.eraStart, r.eraEnd]));
  const era = setting.era ?? common;
  if (!era) throw new RangeError(`resolveSetting: the parts never coexisted (${rows.map((r) => `${r.id} ${r.eraStart} to ${r.eraEnd ?? 'now'}`).join('; ')})`);
  const end = era[1] ?? 2030;
  const mid = common && erasOverlap(era, common) ? eraIntersection([era, common]) : era;
  const year = setting.year ?? round((max(mid[0], -9000) + (mid[1] ?? end)) / 2);
  const clash = rows.filter((r) => !erasOverlap([r.eraStart, r.eraEnd], era) || year < r.eraStart || (r.eraEnd !== null && year > r.eraEnd));
  if (clash.length) throw new RangeError(`resolveSetting: ${clash.map((r) => `${r.id} (${r.eraStart} to ${r.eraEnd ?? 'now'})`).join(', ')} cannot stand in ${year}`);
  if (year < era[0] || year > end) throw new RangeError(`resolveSetting: year ${year} lies outside the era ${era[0]} to ${era[1] ?? 'now'}`);
  return Object.freeze({
    eraStart: era[0], eraEnd: era[1] ?? null, year,
    culture: Object.freeze([].concat(setting.culture ?? 'generic')), style: setting.style ?? 'generic', space: setting.space ?? 'indoor', variants: Object.freeze(used),
  });
}

/** Parts under a shell that do not belong to its year, as `{ ok, violations }`. */
export function auditShellEra(shell) {
  const { setting, allow = [] } = shell.userData.info;
  const violations = [];
  shell.traverse((o) => {
    const own = o.userData.info?.variant;
    if (!own || allow.includes(own)) return;
    const row = ARCH_KIT_VARIANTS[own];
    if (!row) return;
    if (setting.year >= row.eraStart && (row.eraEnd === null || setting.year <= row.eraEnd)) return;
    violations.push({ code: 'ERA_MISMATCH', id: o.name, variant: own, year: setting.year, years: [row.eraStart, row.eraEnd], message: `${o.name}: ${row.label} (${row.eraStart} to ${row.eraEnd ?? 'now'}) cannot stand in ${setting.year}`, suggestedFix: { action: 'replacePart', id: o.name } });
  });
  return { ok: violations.length === 0, violations };
}

/** Builds the shell described by `spec`. See the module header for both formats. */
export function composeShell(K, parent, spec, opts = {}) {
  const grid = planGrid(spec);
  const { width: W, depth: D } = grid;
  const x0 = grid.x[0], x1 = grid.x[grid.x.length - 1], z0 = grid.z[0], z1 = grid.z[grid.z.length - 1];
  const name = uid(spec.prefix ?? 'Shell', opts.name ?? spec.name);
  const cutaway = opts.cutaway ?? spec.cutaway ?? 'stage';
  if (cutaway !== 'stage' && cutaway !== 'none') throw new RangeError("composeShell: cutaway must be 'stage' or 'none'");
  const g = seat(K.anchor(parent, name), opts);
  const { m } = K;
  const variants = [];
  const surfaces = [], solids = [], parts = [], lightEntries = [], pockets = [];
  const openAnchors = {}, lightAnchors = {}, partGroups = {}, setters = {};
  const tops = {};
  const cellRect = ([i0, k0, i1 = i0, k1 = k0]) => {
    if (![i0, k0, i1, k1].every(Number.isInteger) || i0 < 0 || k0 < 0 || i1 >= grid.x.length - 1 || k1 >= grid.z.length - 1 || i1 < i0 || k1 < k0) throw new RangeError(`composeShell: cells [${[i0, k0, i1, k1]}] leave the grid`);
    return { minX: grid.x[i0], maxX: grid.x[i1 + 1], minZ: grid.z[k0], maxZ: grid.z[k1 + 1] };
  };
  const surface = (id, y, rect, edges, type = 'floor') => { tagSurface(g, { id, type, topY: y, rect, edges }); surfaces.push({ id, y, rect, type }); return id; };

  // ── Ground: a floating plinth, the floor finishes on it, and any lower wells ──
  const drop = spec.base === false ? 0 : spec.base?.drop ?? BASE_DROP;
  const wells = spec.wells ?? [];
  const low = min(0, ...wells.map((w) => w.y));
  if (drop && low < 0 && drop < -low + 0.1) throw new RangeError('composeShell: base.drop must reach at least 0.1 m under the lowest well');
  const walls = Object.fromEntries(Object.entries(spec.walls ?? {}).filter(([, w]) => w));
  for (const side of Object.keys(walls)) oneOf(SIDES, side, 'composeShell', 'wall');
  const built = (side) => Boolean(walls[side]) && (cutaway === 'none' || side === 'back' || side === 'left');
  const thick = (side) => (built(side) ? walls[side].thickness ?? WALL_TYPES[walls[side].type ?? 'ashlar'].thickness : 0);
  const bx0 = x0 - thick('left'), bx1 = x1 + thick('right'), bz0 = z0 - thick('back'), bz1 = z1 + thick('front');
  const floors = (Array.isArray(spec.floor) ? spec.floor : spec.floor === null ? [] : [spec.floor ?? { type: 'flagstone' }]);
  if (drop) {
    const cx = (bx0 + bx1) / 2, cz = (bz0 + bz1) / 2, w = bx1 - bx0, d = bz1 - bz0;
    const top = low < 0 ? low - 0.06 : -0.1;
    K.boxOn(g, m.plinthSlab, cx, -drop, cz, w - 0.036, 0.018, d - 0.036).name = `${name}.baseLip`;
    K.boxOn(g, m.plinthSlab, cx, -drop + 0.018, cz, w, top + drop - 0.018, d).name = `${name}.baseBody`;
    K.boxOn(g, m.plinthTrim, cx, -drop + 0.024, cz, w + 0.004, 0.006, d + 0.004).name = `${name}.baseTrim`;
  }
  const grow = (r) => ({ minX: r.minX <= x0 + 1e-6 ? bx0 : r.minX, maxX: r.maxX >= x1 - 1e-6 ? bx1 : r.maxX, minZ: r.minZ <= z0 + 1e-6 ? bz0 : r.minZ, maxZ: r.maxZ >= z1 - 1e-6 ? bz1 : r.maxZ });
  const lay = (entry, y, id) => {
    const { cells = [0, 0, grid.x.length - 2, grid.z.length - 2], ...o } = entry;
    const r = cellRect(cells);
    const f = ARCH_KIT_CATALOG.createFloorBay(K, g, { ...o, width: r.maxX - r.minX, depth: r.maxZ - r.minZ, x: (r.minX + r.maxX) / 2, z: (r.minZ + r.maxZ) / 2, y, name: `${name}.${id}` });
    variants.push(f.userData.info.variant);
    const t = f.userData.info.thickness;
    const e = grow(r);
    const bottom = y === 0 && low < 0 ? low - 0.06 : y - (y === 0 ? 0.1 : 0.06);
    if (y - t - bottom > 0.002) K.boxOn(g, m.plinthSlab, (e.minX + e.maxX) / 2, bottom, (e.minZ + e.maxZ) / 2, e.maxX - e.minX, y - t - bottom, e.maxZ - e.minZ).name = `${name}.${id}.bed`;
    // Under a wall the finish gives way to a plain margin.
    if (e.minX < r.minX || e.maxX > r.maxX || e.minZ < r.minZ || e.maxZ > r.maxZ) {
      const plan = [[e.minX, e.minZ], [e.maxX, e.minZ], [e.maxX, e.maxZ], [e.minX, e.maxZ]];
      const out = [[max(e.minX, r.minX), e.minZ, max(0, r.minZ - e.minZ), 'z'], [e.minX, e.minZ, max(0, r.minX - e.minX), 'x'], [r.maxX, e.minZ, max(0, e.maxX - r.maxX), 'x'], [max(e.minX, r.minX), r.maxZ, max(0, e.maxZ - r.maxZ), 'z']];
      for (const [px, pz, size, axis] of out) {
        if (size < 1e-6 || plan.length !== 4) continue;
        const w = axis === 'z' ? r.maxX - r.minX : size, d = axis === 'z' ? size : e.maxZ - e.minZ;
        K.boxOn(g, m.plinthSlab, px + w / 2, y - t, pz + d / 2, w, t, d).name = `${name}.${id}.margin`;
      }
    }
    const side = (at, wall) => (at && built(wall) ? 'wall_backed' : 'free');
    const sid = surface(`${name}.${id}`, y, r, { minZ: side(r.minZ <= z0 + 1e-6, 'back'), minX: side(r.minX <= x0 + 1e-6, 'left'), maxZ: side(r.maxZ >= z1 - 1e-6, 'front'), maxX: side(r.maxX >= x1 - 1e-6, 'right') });
    parts.push({ id, part: 'floorBay', variant: f.userData.info.variant, x: (r.minX + r.maxX) / 2, y, z: (r.minZ + r.maxZ) / 2, yaw: 0, width: r.maxX - r.minX, depth: r.maxZ - r.minZ });
    partGroups[id] = f;
    return sid;
  };
  const floorId = floors.map((f, i) => lay(f, 0, i ? `floor.${i}` : 'floor'))[0] ?? surface(`${name}.floor`, 0, cellRect([0, 0, grid.x.length - 2, grid.z.length - 2]));
  wells.forEach((w, i) => lay({ type: 'earth', ...(w.floor ?? {}), cells: w.cells }, w.y, `well.${i}`));

  // ── Parts ──
  const levelOf = (e) => {
    if (e.on !== undefined) return oneOf(tops, e.on, 'composeShell', 'support') + (e.y ?? 0);
    return (e.storey ? grid.storeys[e.storey] : 0) + (e.y ?? 0);
  };
  const occupy = (id, info, part, x, y, z, yaw) => {
    const put = (r, y0, y1, tag) => { const q = turnRect(r, x, z, yaw); solids.push(solidSpan(`${id}.${tag}`, q.minX, q.maxX, y0, y1, q.minZ, q.maxZ)); };
    const top = y + (info.springY ?? info.height ?? 2);
    if (part === 'column') { const h = info.footprint / 2; put({ minX: -h, maxX: h, minZ: -h, maxZ: h }, y, y + info.height, 'shaft'); }
    if (info.positions) {
      const h = (info.footprint ?? 0.3) / 2;
      const zs = part === 'arcade' ? max(h, info.depth / 2) : h;
      const lift = info.topY && part === 'portico' ? info.topY : 0;
      const zc = part === 'coveredWalk' ? info.depth / 2 : 0;
      info.positions.forEach(([a, b], i) => put({ minX: a - h, maxX: a + h, minZ: b + zc - zs, maxZ: b + zc + zs }, y + lift, top, `support.${i}`));
    }
    if (info.dwarf) put({ minX: -info.width / 2, maxX: info.width / 2, minZ: info.depth / 2 - 0.2, maxZ: info.depth / 2 + 0.2 }, y, y + info.dwarf, 'dwarf');
    if (part === 'balustrade') put({ minX: -info.length / 2, maxX: info.length / 2, minZ: -0.08, maxZ: 0.08 }, y, y + info.height, 'rail');
  };
  const enter = (id, kind, position, direction, w, h, node) => {
    lightEntries.push({ id, kind, position: position.map((v) => round(v * 1e6) / 1e6), direction, width: w, height: h });
    lightAnchors[id] = node ?? K.anchor(g, `${id}.light`, ...position);
  };
  const place = (entry, id, box) => {
    const { part, nodes, cell, cells, line, at, y: _y, on, storey, inset, tag, ...o } = entry;
    const make = factoryOf(part);
    const y = levelOf(entry);
    const fitted = (FIT[part] ?? fitCell)({ ...box, storey: (grid.storeys[(storey ?? 0) + 1] ?? grid.height) - (on === undefined ? grid.storeys[storey ?? 0] : y) });
    const own = Object.fromEntries(Object.entries(fitted).filter(([k, v]) => v !== undefined && o[k] === undefined && !(k === 'height' && o.diameter !== undefined && part !== 'screenBay' && part !== 'wallBay')));
    const section = SECTIONED.includes(part) && o.section === undefined && cutaway === 'stage' ? { section: 'stage' } : {};
    if (o.section !== undefined) seen(o.section, 'composeShell');
    const yaw = box.yaw + (o.yaw ?? 0);
    const obj = make(K, g, { ...own, ...section, ...o, name: `${name}.${id}`, x: box.x, y, z: box.z, yaw });
    const info = obj.userData.info;
    obj.traverse((c) => { if (c.userData.info?.variant) variants.push(c.userData.info.variant); });
    parts.push({ id, part, variant: info.variant, x: box.x, y, z: box.z, yaw, ...(info.width ? { width: info.width } : {}), ...(info.depth ? { depth: info.depth } : {}) });
    partGroups[id] = obj;
    tops[id] = y + (info.topY ?? info.height ?? 0);
    occupy(id, info, part, box.x, y, box.z, yaw);
    (info.treads ?? []).forEach((t, i) => surface(`${name}.${id}.${i}`, y + t.y, turnRect(t, box.x, box.z, yaw)));
    for (const [k, fn] of Object.entries(obj.userData.api ?? {})) (setters[k] ??= []).push(fn);
    if (obj.userData.anchors?.oculus) enter(`${name}.${id}.oculus`, 'oculus', [box.x, y + info.oculusY, box.z], [0, -1, 0], 2 * info.oculusRadius, 2 * info.oculusRadius);
    if ((part === 'wallBay' || part === 'screenBay') && info.thickness > 0) partition(id, info, box, y, yaw);
    return obj;
  };
  // A wall or screen inside the plan stops figures and props except at its passages.
  const partition = (id, info, box, y, yaw) => {
    const n = [sin(yaw), cos(yaw)], u = [cos(yaw), -sin(yaw)];
    const c = [box.x - n[0] * info.thickness / 2, box.z - n[1] * info.thickness / 2];
    const h = info.width / 2;
    tagBorder(g, {
      id: `${name}.${id}`, kind: 'segment', a: [c[0] - u[0] * h, c[1] - u[1] * h], b: [c[0] + u[0] * h, c[1] + u[1] * h], thickness: info.thickness, yMin: y, yMax: y + info.height,
      openings: info.openings.filter((q) => q.kind === 'doorway').map((q) => ({ ...q, u: q.u + h, v: q.v + y })),
    });
    for (const q of info.openings) seatOpening(q, [box.x + u[0] * q.u, y + q.v, box.z + u[1] * q.u], [n[0], 0, n[1]], yaw, info.thickness);
  };
  const seatOpening = (q, p, n, yaw, t) => {
    const node = K.anchor(g, `${q.id}.seat`, ...p);
    node.rotation.y = yaw;
    openAnchors[q.id] = node;
    if (q.kind === 'window') enter(q.id, q.translucent ? 'screen' : 'window', [p[0] - n[0] * (t + 0.35), p[1] + q.h * 0.55, p[2] - n[2] * (t + 0.35)], n, q.w, q.h);
  };
  (spec.parts ?? []).forEach((entry, n) => {
    if (!entry.part) throw new RangeError(`composeShell: parts[${n}] has no part`);
    const id = entry.id ?? `${entry.part}.${n}`;
    if (entry.nodes) {
      const all = grid.x.flatMap((_, i) => grid.z.map((__, k) => [i, k]));
      const list = entry.nodes === 'all' ? all : entry.nodes;
      const e = entry.inset ?? 0;
      list.forEach(([i, k], q) => {
        if (grid.x[i] === undefined || grid.z[k] === undefined) throw new RangeError(`composeShell: node [${i}, ${k}] leaves the grid`);
        const pull = (v, a, b) => (v <= a + 1e-6 ? v + e : v >= b - 1e-6 ? v - e : v);
        place(entry, list.length > 1 ? `${id}.${q}` : id, { x: pull(grid.x[i], x0, x1), z: pull(grid.z[k], z0, z1), yaw: 0 });
        tops[id] = tops[list.length > 1 ? `${id}.${q}` : id];
      });
    } else if (entry.line) {
      const { axis, at: index, from = 0, to = (axis === 'x' ? grid.x : grid.z).length - 1, offset = 0 } = entry.line;
      const run = axis === 'x' ? grid.x : grid.z, cross = axis === 'x' ? grid.z : grid.x;
      if (run[from] === undefined || run[to] === undefined || cross[index] === undefined || to <= from) throw new RangeError(`composeShell: line ${JSON.stringify(entry.line)} leaves the grid`);
      const length = run[to] - run[from], mid = (run[from] + run[to]) / 2;
      const pos = axis === 'x' ? { x: mid, z: cross[index] + offset, yaw: 0 } : { x: cross[index] + offset, z: mid, yaw: PI / 2 };
      place(entry, id, { ...pos, length, bays: to - from, pitch: length / (to - from) });
    } else if (entry.cell || entry.cells) {
      const list = entry.cell === 'each' || entry.cells === 'each' ? grid.x.slice(1).flatMap((_, i) => grid.z.slice(1).map((__, k) => [i, k])) : [entry.cells ?? entry.cell];
      const e = entry.inset ?? 0;
      list.forEach((c, q) => {
        const r = cellRect(c);
        const [a0, a1, b0, b1] = [r.minX <= x0 + 1e-6 ? r.minX + e : r.minX, r.maxX >= x1 - 1e-6 ? r.maxX - e : r.maxX, r.minZ <= z0 + 1e-6 ? r.minZ + e : r.minZ, r.maxZ >= z1 - 1e-6 ? r.maxZ - e : r.maxZ];
        place(entry, list.length > 1 ? `${id}.${q}` : id, { x: (a0 + a1) / 2, z: (b0 + b1) / 2, yaw: 0, width: a1 - a0, depth: b1 - b0 });
      });
    } else place(entry, id, { x: entry.at?.x ?? 0, z: entry.at?.z ?? 0, yaw: entry.at?.yaw ?? 0 });
  });

  // ── Walls ──
  const openings = { back: [], left: [], right: [], front: [] };
  const wallIds = {};
  let wallTop = 0;
  for (const [side, w] of Object.entries(walls)) {
    const { yaw, normal, axis } = SIDES[side];
    const { openings: list = [], on, cap = true, ...o } = w;
    const run = axis === 'x' ? grid.x : grid.z;
    const length = axis === 'x' ? W : D;
    const y = on === undefined ? w.y ?? 0 : oneOf(tops, on, 'composeShell', 'support');
    const type = w.type ?? 'ashlar';
    const t = w.thickness ?? oneOf(WALL_TYPES, type, 'composeShell', 'wall type').thickness;
    const height = w.height ?? grid.height - y;
    // Bays count from the back or the left; `u` always runs to the right as seen from inside.
    const sense = side === 'back' || side === 'right' ? 1 : -1;
    const raw = list.map(({ bay, sill, ...q }, i) => {
      if (bay === undefined && q.u === undefined) throw new RangeError(`composeShell: ${side} opening ${i} needs a bay or u`);
      if (bay !== undefined && run[bay + 1] === undefined) throw new RangeError(`composeShell: ${side} opening ${i} names bay ${bay}, which does not exist`);
      const u = bay === undefined ? q.u : sense * (run[bay] + run[bay + 1]) / 2 + (q.u ?? 0);
      const v = q.v ?? sill ?? 0;
      // In a thick wall the sash sits at mid-depth, which leaves a usable ledge on the room side.
      const reveal = (q.kind ?? 'window') === 'window' && v > 0.3 && t >= LEDGE_WALL ? { recessDepth: t / 2 } : {};
      return { ...reveal, ...q, u, v, id: q.id ? `${name}.${q.id}` : `${name}.${side}.${i}` };
    });
    const local = normalizeOpenings(raw, `${name}.${side}`, t);
    const shift = (q) => ({ ...q, v: q.v + y, ...(q.springY !== undefined ? { springY: q.springY + y } : {}) });
    openings[side] = local.map(shift);
    if (!built(side)) continue;
    const at = { back: [0, z0], front: [0, z1], left: [x0, 0], right: [x1, 0] }[side];
    const obj = ARCH_KIT_CATALOG.createWallBay(K, g, { ...o, type, width: length, height, thickness: t, openings: local, x: at[0], y, z: at[1], yaw, name: `${name}.${side}Wall` });
    variants.push(obj.userData.info.variant);
    partGroups[`${side}Wall`] = obj;
    parts.push({ id: `${side}Wall`, part: 'wallBay', variant: obj.userData.info.variant, x: at[0], y, z: at[1], yaw, width: length, depth: t });
    wallTop = max(wallTop, y + height);
    const corner = side === 'back' ? thick('left') : 0;
    wallIds[side] = tagWall(g, { id: `${name}.${side}Wall`, point: [at[0], 0, at[1]], normal, mode: 'slab', thickness: t, uMin: -length / 2 - corner, uMax: length / 2, yMin: min(0, y), yMax: y + height, openings: openings[side] }).id;
    const nx = normal[0], nz = normal[2];
    const ux = normal[2], uz = -normal[0];
    for (const q of openings[side]) {
      const p = [at[0] + ux * q.u, q.v, at[1] + uz * q.u];
      seatOpening(q, p, normal, yaw, t);
      const deep = q.kind === 'window' ? q.recessDepth || 0 : max(t, q.recessDepth || 0);
      const r = turnRect({ minX: -q.w / 2, maxX: q.w / 2, minZ: -deep, maxZ: 0 }, p[0], p[2], yaw);
      if (deep > 0) pockets.push({ id: q.id, rect: r, minY: q.v, maxY: q.v + q.h, ...(q.arch ? { arch: { axis: axis === 'x' ? 'x' : 'z', center: axis === 'x' ? p[0] : p[2], radius: q.archRadius, springY: q.springY } } : {}) });
      if (q.kind === 'niche' || (q.kind === 'window' && deep > 0)) {
        const free = quarter(yaw) === 0 ? 'maxZ' : quarter(yaw) === 1 ? 'maxX' : quarter(yaw) === 2 ? 'minZ' : 'minX';
        const rear = { maxZ: 'minZ', maxX: 'minX', minZ: 'maxZ', minX: 'maxX' }[free];
        const edges = { minX: 'bounded', maxX: 'bounded', minZ: 'bounded', maxZ: 'bounded', [free]: 'free', [rear]: q.kind === 'niche' ? 'wall_backed' : 'bounded' };
        surface(q.id, q.v, r, edges, 'ledge');
      }
    }
    if (y > 0) {
      // A wall that starts on a platform still needs its footing down to the ground.
      const n0 = -nx * t / 2, n1 = -nz * t / 2, long = length - 0.002;
      K.boxOn(g, obj.children.find((o2) => o2.isMesh).material, at[0] + n0, 0, at[1] + n1, axis === 'x' ? long : t, y, axis === 'x' ? t : long).name = `${name}.${side}Footing`;
    }
    if (side === 'back' && thick('left')) {
      // Close the corner where the two walls meet outside the plan.
      const c = thick('left');
      K.boxOn(g, obj.children.find((o2) => o2.isMesh).material, x0 - c / 2, 0, z0 - t / 2, c, y + height, t).name = `${name}.corner`;
    }
    if (cap) {
      const e = 0.004, capY = y + height;
      const len = length + (side === 'back' ? thick('left') : 0), mid = side === 'back' ? -thick('left') / 2 : 0;
      const cx = at[0] + ux * mid - nx * t / 2, cz = at[1] + uz * mid - nz * t / 2;
      K.boxOn(g, m.suit, cx, capY, cz, axis === 'x' ? len + e : t + e, 0.02, axis === 'x' ? t + e : len + e).name = `${name}.${side}Cap`;
      const end = side === 'back' ? [x1 + 0.008, z0 - t / 2, 0.016, t + e] : side === 'left' ? [x0 - t / 2, z1 + 0.008, t + e, 0.016] : null;
      if (end && cutaway === 'stage') K.boxOn(g, m.suit, end[0], 0, end[1], end[2], y + height, end[3]).name = `${name}.${side}Cut`;
    }
  }

  // ── Tags, light entries and the era ──
  const outdoor = spec.setting?.space === 'outdoor';
  const height = max(grid.height, wallTop, ...Object.values(tops), 0);
  tagEnclosure(g, {
    id: `${name}.enclosure`, scope: 'room', rect: { minX: x0, maxX: x1, minZ: z0, maxZ: z1 },
    edges: Object.fromEntries([['minZ', 'back'], ['maxX', 'right'], ['maxZ', 'front'], ['minX', 'left']].map(([edge, side]) => [edge, built(side) ? 'solid' : 'open'])),
    minY: low, maxY: outdoor ? null : height, pockets,
  });
  if (solids.length) tagFurniture(g, { id: `${name}.structure`, kind: 'structure', corridorExempt: false, grounded: false, solids });
  for (const [side, q] of [['left', [x0, 0]], ['right', [x1, 0]], ['front', [0, z1]], ['back', [0, z0]]]) {
    if (walls[side]) continue;
    const n = SIDES[side].normal;
    enter(`${name}.${side}Side`, 'open_side', [q[0] - n[0] * 0.5, height * 0.6, q[1] - n[2] * 0.5], n, n[2] ? W : D, height);
  }
  for (const [i, e] of (spec.lights ?? []).entries()) enter(`${name}.${e.id ?? `light.${i}`}`, e.kind ?? 'window', e.position, e.direction, e.width, e.height);
  if (spec.walk) tagWalkCorridor(g, { id: `${name}.walk`, path: spec.walk, floorY: spec.walkY ?? 0 });

  const flags = [];
  if (cutaway === 'stage' && !outdoor) {
    const y0 = low, h = height - low;
    flags.push({ name: `${name}.flagTop`, x: (bx0 + bx1) / 2, y: height + 0.1, z: (bz0 + bz1) / 2, width: bx1 - bx0 + 0.5, depth: bz1 - bz0 + 0.5, height: 0.05 });
    if (walls.right) flags.push({ name: `${name}.flagRight`, x: bx1 + 0.06, y: y0, z: (bz0 + bz1) / 2, width: 0.05, depth: bz1 - bz0 + 0.2, height: h });
    if (walls.front) flags.push({ name: `${name}.flagFront`, x: (bx0 + bx1) / 2, y: y0, z: bz1 + 0.06, width: bx1 - bx0 + 0.2, depth: 0.05, height: h });
  }
  const allow = spec.allow ?? [];
  const setting = resolveSetting(spec.setting, variants, allow);
  g.updateMatrixWorld(true);
  const box = new K.T.Box3();
  const inverse = new K.T.Matrix4().copy(g.matrixWorld).invert();
  const part = new K.T.Box3();
  const local = new K.T.Matrix4();
  g.traverse((o) => {
    if (!o.isMesh) return;
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
    box.union(part.copy(o.geometry.boundingBox).applyMatrix4(local.multiplyMatrices(inverse, o.matrixWorld)));
  });
  const first = (kind) => lightEntries.find((e) => e.kind === kind);
  const api = Object.fromEntries(Object.entries(setters).map(([k, list]) => [k, (...args) => { for (const fn of list) fn(...args); }]));
  const pickLight = (...kinds) => { for (const k of kinds) { const e = first(k); if (e) return lightAnchors[e.id]; } return null; };
  return expose(g, api, {
    openings: openAnchors, lights: lightAnchors, parts: partGroups, windowLight: pickLight('window', 'screen', 'open_side'), oculusLight: pickLight('oculus'),
  }, {
    width: W, depth: D, height, wallT: max(thick('back'), thick('left')), floorId, walls: wallIds,
    backOpenings: openings.back, leftOpenings: openings.left, rightOpenings: openings.right, frontOpenings: openings.front,
    grid: { x: grid.x, z: grid.z, storeys: grid.storeys }, parts, surfaces, lightEntries, flags, setting, allow, cutaway,
    walkPath: spec.walk ?? null, walkY: spec.walkY ?? 0, bounds: [box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z],
  });
}

// ── Worked examples ──────────────────────────────────────────────────────────

/**
 * Doric stoa bay: a crepidoma, a diastyle row and entablature on one diameter, a rear ashlar
 * wall with a doorway, and lean-to rafters. The colonnade faces the camera, so the shade behind
 * it is seen between the columns. Rules: Vitruvius III.3 and IV.3.
 */
export function doricStoaSpec({ bays = 3, diameter: D = 0.54, spacing = 'diastyle' } = {}) {
  const pitch = D * (1 + INTERCOLUMNIATION[spacing].gap.value);
  const column = 7 * D;
  const top = 3 * 0.2325;
  const eave = top + column + 1.59 * D;
  const end = 0.66 * D;
  const half = (bays * pitch) / 2 + end;
  return {
    prefix: 'DoricStoa',
    setting: { era: [-330, -30], year: -150, culture: ['greek'], style: 'doric', space: 'outdoor' },
    // Narrow end bays carry the outer columns clear of the cut.
    grid: { x: [end, ...Array(bays).fill(pitch), end], z: [3.5, 1.7], storeys: [eave] },
    floor: { type: 'flagstone', size: 0.8, seed: 5 },
    parts: [
      { part: 'stylobate', id: 'steps', cells: [0, 0, bays + 1, 0], steps: 3, faces: 'front', going: 0.46 },
      { part: 'colonnade', id: 'columns', order: 'doric', diameter: D, height: column, line: { axis: 'x', at: 1, from: 1, to: bays + 1, offset: -0.62 * D }, on: 'steps', carries: 'stone' },
      { part: 'entablature', id: 'entablature', style: 'doric', diameter: D, pitch, line: { axis: 'x', at: 1, offset: -0.62 * D }, on: 'columns', ends: 'flush' },
      { part: 'roof', id: 'roof', type: 'lean_to', cells: [0, 0, bays + 1, 0], pitch: 0.24, eave: 0.1, on: 'entablature' },
    ],
    walls: {
      back: { type: 'ashlar', on: 'steps', height: column + 1.59 * D + 3.5 * Math.tan(0.24), course: 0.52, block: 1.3, openings: [{ id: 'door', kind: 'doorway', bay: 2, w: 1.05, h: 2.5, beyond: true }] },
      left: { type: 'ashlar', height: eave, course: 0.52, block: 1.3 },
    },
    base: { drop: 0.34 },
    walkY: top,
    walk: [[half - 0.9, -1.45], [-half + 0.95, -1.45]],
  };
}

/**
 * Rib-vaulted Gothic bay: four clustered piers, a quadripartite vault cut open toward the
 * camera, lancets grouped in the back wall, and a pointed doorway beside a lancet on the left.
 */
export function gothicBaySpec({ width = 4.8, depth = 4.2, pier = 3.1 } = {}) {
  const w = width - 0.36, d = depth - 0.36;
  const crown = Math.hypot(w, d) / 2;
  const wall = pier + crown + 0.18;
  return {
    prefix: 'GothicBay',
    setting: { era: [1190, 1300], year: 1240, culture: ['western_european'], style: 'gothic', space: 'indoor' },
    grid: { x: [width], z: [depth], storeys: [pier] },
    floor: { type: 'flagstone', size: 0.7, seed: 11 },
    parts: [
      { part: 'column', id: 'pier', order: 'gothic', nodes: 'all', inset: 0.3, diameter: 0.56, height: pier },
      { part: 'vault', id: 'vault', type: 'rib', cell: [0, 0], inset: 0.18, y: pier, rib: 0.17 },
    ],
    walls: {
      back: {
        type: 'ashlar', height: wall, thickness: 0.46, course: 0.46, block: 1.1,
        openings: [-1, 0, 1].map((i) => ({ id: `lancet.${i + 1}`, kind: 'window', bay: 0, u: i * 0.98, sill: 1.75, w: 0.56, h: i ? 2.7 : 3.3, profile: 'lancet' })),
      },
      left: {
        type: 'ashlar', height: wall, thickness: 0.46, course: 0.46, block: 1.1,
        openings: [{ id: 'door', kind: 'doorway', u: -0.75, w: 1.05, h: 2.55, profile: 'equilateral' }, { id: 'lancet.left', kind: 'window', u: 0.95, sill: 1.75, w: 0.56, h: 2.7, profile: 'lancet' }],
      },
      right: { type: 'ashlar', height: wall, thickness: 0.46 },
      front: { type: 'ashlar', height: wall, thickness: 0.46 },
    },
    walk: [[width / 2 - 1.05, depth / 2 - 1.15], [-width / 2 + 1.25, depth / 2 - 1.35]],
  };
}

/**
 * Eight-mat room with its veranda, all on the mat module: shoji slid open to the engawa on the
 * left, an alcove in the back wall, and raked gravel below the open corner.
 */
export function tatamiRoomSpec({ module = 'general', open = 0.86 } = {}) {
  const half = TATAMI[module].short;
  const ground = -0.42;
  return {
    prefix: 'TatamiRoom',
    setting: { era: [1580, 1868], year: 1700, culture: ['japanese'], style: 'shoin', space: 'indoor' },
    module: half,
    grid: { x: [1.15, 4], z: [4, 1.15], storeys: [2.42] },
    floor: { type: 'tatami', module, mats: 8, cells: [1, 0, 1, 0] },
    wells: [
      { cells: [0, 0, 0, 1], y: ground, floor: { type: 'raked_gravel' } },
      { cells: [1, 1, 1, 1], y: ground, floor: { type: 'raked_gravel' } },
    ],
    base: { drop: 0.6 },
    parts: [
      { part: 'screenBay', id: 'shoji', type: 'shoji', line: { axis: 'z', at: 1, from: 0, to: 1 }, open, transom: 'lattice' },
      { part: 'engawa', id: 'sideWalk', line: { axis: 'z', at: 1, from: 0, to: 1, offset: -0.12 - half / 2 }, yaw: PI, depth: half, deckY: -ground - 0.02, height: 2.1, y: ground, eaves: false },
      { part: 'engawa', id: 'frontWalk', line: { axis: 'x', at: 1, from: 1, to: 2, offset: half / 2 + 0.004 }, depth: half, deckY: -ground - 0.02, y: ground, posts: false },
      { part: 'dais', id: 'stone', material: 'limestone', width: 0.72, depth: 0.32, height: 0.2, at: { x: 1.3, z: half * 2.575 - 0.17 }, y: ground },
      { part: 'joistCeiling', id: 'ceiling', cells: [1, 0, 1, 0], y: 2.42, joist: 0.045, spacing: 0.455, beams: 0, material: 'cypress' },
    ],
    walls: {
      back: {
        type: 'post_plaster', height: 2.42,
        openings: [{ id: 'alcove', kind: 'niche', bay: 1, u: 0.6, v: 0.12, w: 1.7, h: 1.94, recessDepth: 0.46 }],
      },
    },
    walk: [[1.75, 0.6], [0.05, 0.35]],
  };
}

export const createDoricStoaShell = (K, parent, opts = {}) => composeShell(K, parent, doricStoaSpec(opts), opts);
export const createGothicBayShell = (K, parent, opts = {}) => composeShell(K, parent, gothicBaySpec(opts), opts);
export const createTatamiRoomShell = (K, parent, opts = {}) => composeShell(K, parent, tatamiRoomSpec(opts), opts);

/** The worked examples as factories; full period catalogs build on `composeShell`. */
export const ARCH_SHELL_CATALOG = Object.freeze({ createDoricStoaShell, createGothicBayShell, createTatamiRoomShell });
