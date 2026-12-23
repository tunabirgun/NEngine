/**
 * NEngine Paving Audit (Pure CPU)
 *
 *   auditPaving(root)     stones as long as ordered when measured on the drawn ground, repairs that differ from the paving
 *                         round them and have a cause, steps within the limit, stones of the right years and place, and rain
 *                         that finds a way out
 *   auditKerbs(root)      kerbstones that follow each other without gap or overlap and stand on the road at their height
 *   auditGullies(root)    grates that no wheel or heel falls into, level with the paving and over its opening
 *
 * Reports are `{ ok, checked, violations: [{ code, id, message, measured, required }] }`. `checked` counts what was measured;
 * an audit that finds nothing to measure fails.
 */

import * as T from '../core/three.js';
import { GRATE_OPENING_MAX } from '../library/streetscape/kerbs.js';
import { LAYINGS } from '../library/streetscape/laying.js';
import { stoneBelongs, stoneSpec } from '../library/streetscape/stones.js';

export const PAVING_VIOLATION_CODES = Object.freeze([
  'NOTHING_TESTED', 'STRETCHED', 'SAME_AS_AROUND', 'NO_CAUSE', 'STEP', 'STONE_ERA', 'STONE_PLACE', 'PUDDLE',
  'KERB_GAP', 'KERB_LENGTH', 'KERB_HEIGHT', 'GRATE_OPENING', 'GRATE_LEVEL', 'GRATE_MISSED',
]);
export const PAVING_LIMITS = Object.freeze({
  stretch: 0.025, // share by which the stones of a layer may cover more or less ground than they were made for
  puddle: 0.004, // depth of water that may stay, m
  puddleArea: 0.03, // of at least this area, m2
  kerbGap: 0.015,
  kerbHeight: 0.004,
  grateLevel: 0.006,
});

const { abs, max, min, sqrt } = Math;
const report = () => ({ ok: true, checked: {}, violations: [] });
function add(r, code, id, message, measured = null, required = null) {
  r.ok = false;
  r.violations.push({ code, id, message, measured, required });
}
const count = (r, key, n = 1) => { r.checked[key] = (r.checked[key] ?? 0) + n; };
function finish(r, ...keys) {
  for (const key of keys) {
    r.checked[key] ??= 0;
    if (r.checked[key] === 0) add(r, 'NOTHING_TESTED', key, `nothing to measure: ${key}`, 0, 1);
  }
  return r;
}
const each = (root, key, visit) => root.traverse((o) => { if (o.userData[key]) visit(o, o.userData[key]); });
const median = (list) => list.sort((a, b) => a - b)[Math.floor((list.length - 1) / 2)];

/** Point on the drawn mesh for a place in the texture: a second way to the ground, independent of the one it was laid by. */
function surfaceOf(mesh) {
  const { position, uv } = mesh.geometry.attributes;
  const index = mesh.geometry.index.array;
  const cells = new Map();
  const N = 96;
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [index[t], index[t + 1], index[t + 2]];
    const us = [uv.getX(a), uv.getX(b), uv.getX(c)];
    const vs = [uv.getY(a), uv.getY(b), uv.getY(c)];
    for (let i = Math.floor(min(...us) * N); i <= Math.floor(max(...us) * N); i++) {
      for (let j = Math.floor(min(...vs) * N); j <= Math.floor(max(...vs) * N); j++) {
        const key = i * 1000 + j;
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push(t);
      }
    }
  }
  return (u, v, out) => {
    for (const t of cells.get(Math.floor(u * N) * 1000 + Math.floor(v * N)) ?? []) {
      const [a, b, c] = [index[t], index[t + 1], index[t + 2]];
      const [x0, y0, x1, y1, x2, y2] = [uv.getX(a), uv.getY(a), uv.getX(b), uv.getY(b), uv.getX(c), uv.getY(c)];
      const det = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
      const p = ((u - x0) * (y2 - y0) - (x2 - x0) * (v - y0)) / det;
      const q = ((x1 - x0) * (v - y0) - (u - x0) * (y1 - y0)) / det;
      if (p < -1e-6 || q < -1e-6 || p + q > 1 + 1e-6) continue;
      const w = 1 - p - q;
      out.set(0, 0, 0);
      for (const [k, s] of [[a, w], [b, p], [c, q]]) out.add(new T.Vector3().fromBufferAttribute(position, k).multiplyScalar(s));
      return out.applyMatrix4(mesh.matrixWorld);
    }
    return null;
  };
}

/**
 * Every whole stone on the drawn ground: its length and width in metres, from the second moments of its picture, and the
 * share `stretch` of the ground it covers against its own size.
 */
export function measureStones(paving) {
  const p = paving.userData.nxPaving;
  if (!p) throw new TypeError('measureStones: expected the result of createPaving()');
  const mesh = paving.children.find((o) => o.isMesh);
  paving.updateMatrixWorld(true);
  const { W, H, id, stones } = p;
  const m = stones.map(() => new Float64Array(6));
  const rim = new Uint8Array(stones.length);
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const s = id[j * W + i];
      const [x, y] = [i + 0.5, j + 0.5];
      const q = m[s];
      q[0]++;
      q[1] += x;
      q[2] += y;
      q[3] += x * x;
      q[4] += y * y;
      q[5] += x * y;
      if (!i || !j || i === W - 1 || j === H - 1) rim[s] = 1;
    }
  }
  const at = surfaceOf(mesh);
  const [a, b, c] = [new T.Vector3(), new T.Vector3(), new T.Vector3()];
  const out = [];
  stones.forEach((q, s) => {
    const [n, sx, sy, sxx, syy, sxy] = m[s];
    if (n < 24 || rim[s] || q.packed || !q.whole) return;
    const [cx, cy] = [sx / n, sy / n];
    const [xx, yy, xy] = [sxx / n - cx * cx, syy / n - cy * cy, sxy / n - cx * cy];
    const root = sqrt(((xx - yy) / 2) ** 2 + xy * xy);
    const turn = 0.5 * Math.atan2(2 * xy, xx - yy);
    // A rectangle of length l has the second moment l^2 / 12 along itself
    const sizes = [[sqrt(12 * ((xx + yy) / 2 + root)), turn], [sqrt(12 * max(1e-9, (xx + yy) / 2 - root)), turn + Math.PI / 2]].map(([l, angle]) => {
      const [dx, dy] = [(Math.cos(angle) * l) / 2, (Math.sin(angle) * l) / 2];
      const p0 = at((cx - dx) / W, 1 - (cy - dy) / H, a);
      const p1 = at((cx + dx) / W, 1 - (cy + dy) / H, b);
      return p0 && p1 ? a.distanceTo(b) : null;
    });
    if (sizes.includes(null)) return;
    // How much ground one pixel covers here
    const E = 4;
    const here = at((cx - E) / W, 1 - (cy - E) / H, a) && at((cx + E) / W, 1 - (cy - E) / H, b) && at((cx - E) / W, 1 - (cy + E) / H, c);
    if (here) out.push({ layer: q.layer, kind: q.kind, length: sizes[0], width: sizes[1], stretch: (n * b.sub(a).cross(c.sub(a)).length()) / (4 * E * E) / q.a });
  });
  return out;
}

/** Depth of the water that stays on a paving once the rain has run off, on a grid: it leaves by the gullies and the open sides. */
export function standingWater(paving, { step = 0.04 } = {}) {
  const { rect: [x0, x1, z0, z1], holes, open, heightAt } = paving.userData.nxPaving;
  const [nx, nz] = [Math.round((x1 - x0) / step), Math.round((z1 - z0) / step)];
  const [dx, dz] = [(x1 - x0) / nx, (z1 - z0) / nz];
  const n = nx * nz;
  const h = new Float64Array(n);
  const level = new Float64Array(n).fill(Infinity);
  const heap = []; // cells by the height of the water, lowest first
  const push = (k) => {
    let i = heap.push(k) - 1;
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (level[heap[up]] <= level[heap[i]]) break;
      [heap[up], heap[i]] = [heap[i], heap[up]];
      i = up;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= heap.length) break;
        if (c + 1 < heap.length && level[heap[c + 1]] < level[heap[c]]) c++;
        if (level[heap[i]] <= level[heap[c]]) break;
        [heap[i], heap[c]] = [heap[c], heap[i]];
        i = c;
      }
    }
    return top;
  };
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      const [x, z] = [x0 + (i + 0.5) * dx, z0 + (j + 0.5) * dz];
      h[k] = heightAt(x, z);
      const drains = holes.some(([a, b, c, d]) => x > a && x < b && z > c && z < d)
        || (i === 0 && open.includes('minX')) || (i === nx - 1 && open.includes('maxX')) || (j === 0 && open.includes('minZ')) || (j === nz - 1 && open.includes('maxZ'));
      if (drains) {
        level[k] = h[k];
        push(k);
      }
    }
  }
  const done = new Uint8Array(n);
  while (heap.length) {
    const k = pop();
    if (done[k]) continue;
    done[k] = 1;
    const [i, j] = [k % nx, Math.floor(k / nx)];
    for (const [a, b] of [[i - 1, j], [i + 1, j], [i, j - 1], [i, j + 1]]) {
      if (a < 0 || b < 0 || a >= nx || b >= nz) continue;
      const q = b * nx + a;
      const l = max(h[q], level[k]);
      if (l < level[q]) {
        level[q] = l;
        push(q);
      }
    }
  }
  let deepest = 0;
  let wet = 0;
  let where = null;
  for (let k = 0; k < n; k++) {
    const d = level[k] - h[k];
    if (d > PAVING_LIMITS.puddle) wet += dx * dz;
    if (d > deepest) [deepest, where] = [d, [x0 + ((k % nx) + 0.5) * dx, z0 + (Math.floor(k / nx) + 0.5) * dz]];
  }
  return { cells: n, deepest, area: wet, at: where };
}

export function auditPaving(root, { limits = {} } = {}) {
  const L = { ...PAVING_LIMITS, ...limits };
  const r = report();
  each(root, 'nxPaving', (o, p) => {
    const id = o.name;
    // 1. Stones measured on the ground
    const stones = measureStones(o);
    count(r, 'stones', stones.length);
    p.layers.forEach((layer, n) => {
      const mine = stones.filter((s) => s.layer === n);
      if (mine.length < 12 || layer.lay === 'offcuts' || layer.lay === 'rings') return;
      const share = median(mine.map((s) => s.stretch));
      if (abs(share - 1) > L.stretch) add(r, 'STRETCHED', id, `${id}: stones of ${layer.cause ?? 'the main paving'} cover ${(share * 100).toFixed(1)}% of the ground they were made for`, share, 1);
    });
    // 2. Repairs
    p.layers.slice(1).forEach((layer) => {
      count(r, 'repairs');
      if (!layer.cause || !layer.why) add(r, 'NO_CAUSE', id, `${id}: a repair has no cause`);
      const main = p.layers[0];
      const alike = layer.stones.length === main.stones.length && layer.stones.every((s) => main.stones.includes(s));
      const turn = abs(((((layer.angle - main.angle) % (Math.PI / 2)) + Math.PI * 0.75) % (Math.PI / 2)) - Math.PI / 4);
      const sized = layer.stone.every((v, k) => abs(v / main.stone[k] - 1) < 0.12);
      if (alike && layer.lay === main.lay && sized && turn < 0.12) add(r, 'SAME_AS_AROUND', id, `${id}: ${layer.cause} was closed with the same stones in the same bond and direction as the paving round it`);
      if (abs(layer.level) > p.stepMax + 1e-9) add(r, 'STEP', id, `${id}: ${layer.cause} changes the level by ${(layer.level * 1000).toFixed(1)} mm`, abs(layer.level), p.stepMax);
    });
    // 3. Period and place
    for (const layer of p.layers) {
      for (const key of layer.stones) {
        count(r, 'period');
        const { inTime, inPlace } = stoneBelongs(key, { year: p.year, place: p.place });
        if (!inTime) add(r, 'STONE_ERA', id, `${id}: ${stoneSpec(key).label} belongs to ${stoneSpec(key).era[0]} to ${stoneSpec(key).era[1] ?? 'today'}`, p.year, stoneSpec(key).era);
        if (!inPlace) add(r, 'STONE_PLACE', id, `${id}: ${stoneSpec(key).label} was used in ${stoneSpec(key).places.join(', ')}`, p.place, stoneSpec(key).places);
      }
      if (p.year !== null && p.year < LAYINGS[layer.lay].from) add(r, 'STONE_ERA', id, `${id}: ${layer.lay} is known from ${LAYINGS[layer.lay].from}`, p.year, LAYINGS[layer.lay].from);
    }
    // 4. Rain
    const water = standingWater(o);
    count(r, 'water', water.cells);
    if (water.deepest > L.puddle && water.area > L.puddleArea) add(r, 'PUDDLE', id, `${id}: ${(water.deepest * 1000).toFixed(0)} mm of water stay on ${water.area.toFixed(2)} m2 near ${water.at.map((v) => v.toFixed(2)).join(', ')}`, water.deepest, L.puddle);
  });
  return finish(r, 'stones', 'repairs', 'period', 'water');
}

export function auditKerbs(root, { limits = {} } = {}) {
  const L = { ...PAVING_LIMITS, ...limits };
  const r = report();
  const v = new T.Vector3();
  root.updateMatrixWorld(true);
  each(root, 'nxKerb', (o, k) => {
    k.stones.forEach((s, i) => {
      count(r, 'kerbstones');
      const next = k.stones[i + 1];
      if (next && (next.from - s.to > L.kerbGap || next.from - s.to < -1e-6)) add(r, 'KERB_GAP', o.name, `${o.name}: ${((next.from - s.to) * 1000).toFixed(0)} mm between stone ${i} and the next`, next.from - s.to, L.kerbGap);
      if (s.length > k.lengths[1] * 1.35 || s.length < min(0.2, k.lengths[0] * 0.5)) add(r, 'KERB_LENGTH', o.name, `${o.name}: stone ${i} is ${s.length.toFixed(2)} m long`, s.length, k.lengths);
      for (const [n, at] of [s.from, s.to].entries()) {
        const over = s.top[n] - k.road(at);
        if (abs(over - s.over[n]) > L.kerbHeight) add(r, 'KERB_HEIGHT', o.name, `${o.name}: stone ${i} stands ${(over * 1000).toFixed(0)} mm over the road instead of ${(s.over[n] * 1000).toFixed(0)}`, over, s.over[n]);
      }
    });
    if (k.stones.length && (k.stones[0].from > 1e-6 || k.plan - k.stones.at(-1).to > 1e-6)) add(r, 'KERB_GAP', o.name, `${o.name}: the kerb does not reach its end`, k.plan - k.stones.at(-1).to, 0);
    // The drawn stones against the road, from the vertices themselves
    // wherever they were merged: all that is drawn inside the line of the kerb
    const back = o.matrixWorld.clone().invert();
    const highest = new Map();
    root.traverse((m) => {
      if (!m.isMesh) return;
      const p = m.geometry.attributes.position;
      const to = back.clone().multiply(m.matrixWorld);
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i).applyMatrix4(to);
        if (v.x < 0 || v.x > k.plan || abs(v.z) > k.width / 2 - 0.004) continue;
        const n = k.stones.findIndex((s) => v.x >= s.from && v.x <= s.to);
        if (n < 0) continue;
        count(r, 'kerb points');
        highest.set(n, max(highest.get(n) ?? -Infinity, v.y - k.road(v.x)));
      }
    });
    for (const [n, top] of highest) {
      const want = max(...k.stones[n].over);
      if (abs(top - want) > L.kerbHeight + 0.002) add(r, 'KERB_HEIGHT', o.name, `${o.name}: stone ${n} is drawn ${(top * 1000).toFixed(0)} mm over the road instead of ${(want * 1000).toFixed(0)}`, top, want);
    }
  });
  return finish(r, 'kerbstones', 'kerb points');
}

export function auditGullies(root, { limits = {} } = {}) {
  const L = { ...PAVING_LIMITS, ...limits };
  const r = report();
  const pavings = [];
  each(root, 'nxPaving', (o, p) => pavings.push(p));
  each(root, 'nxGully', (o, g) => {
    count(r, 'grates');
    if (g.slot > GRATE_OPENING_MAX + 1e-9) add(r, 'GRATE_OPENING', o.name, `${o.name}: slots of ${(g.slot * 1000).toFixed(1)} mm`, g.slot, GRATE_OPENING_MAX);
    if (g.slotsAcross === g.travel) add(r, 'GRATE_OPENING', o.name, `${o.name}: the slots lie along the way people pass`);
    const [x, z] = g.at;
    const under = pavings.find((p) => x > p.rect[0] && x < p.rect[1] && z > p.rect[2] && z < p.rect[3]);
    if (!under) { add(r, 'GRATE_MISSED', o.name, `${o.name} lies in no paving`); return; }
    const hole = under.holes.find(([a, b, c, d]) => x > a && x < b && z > c && z < d);
    if (!hole || abs(hole[1] - hole[0] - g.size[0]) > 0.012 || abs(hole[3] - hole[2] - g.size[1]) > 0.012) { add(r, 'GRATE_MISSED', o.name, `${o.name}: the paving has no opening of its size`); return; }
    // Level with the paving along its four sides, on the slope of the ground
    for (const [a, b] of [[hole[0], z], [hole[1], z], [x, hole[2]], [x, hole[3]]]) {
      const plane = g.top + (g.slope[0] * (a - x)) + (g.slope[1] * (b - z));
      const off = plane - under.heightAt(a, b);
      if (off > 0.002 || off < -L.grateLevel) add(r, 'GRATE_LEVEL', o.name, `${o.name} stands ${(off * 1000).toFixed(1)} mm ${off > 0 ? 'over' : 'under'} the paving at ${a.toFixed(2)}, ${b.toFixed(2)}`, off, L.grateLevel);
    }
  });
  return finish(r, 'grates');
}
