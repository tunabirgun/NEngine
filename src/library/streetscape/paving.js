/**
 * NEngine Stone Paving
 *
 * Streets and pavements laid stone by stone, with repairs in other stones. Kerbs and gullies are in `kerbs.js`.
 *
 *   const street = createPaving(K, parent, {
 *     rect: [-1.5, 1.5, -3, 3], height: (x, z) => 0.1 * z, year: 1995,
 *     main: { stone: 'granite', lay: 'rows', age: 90 },
 *     gutter: { side: 'minX' },
 *     repairs: [{ cause: 'pipeTrench', at: [0, 1], turn: Math.PI / 2, age: 12, stone: 'greyBlock', lay: 'herringbone' }],
 *   });
 *
 * A repair is an event with a cause: `planPatch()` decides its outline, its edge and how far it has sunk, and this module
 * closes it with stones that keep their own size, direction and joints. Lengths are measured on the ground, along the
 * slope, so a sett on a hill is as long as one on the flat. The level of a repair and the hollow of a gutter are real
 * geometry; the normal map holds only the stones. Everything is a function of position and seed.
 */

import * as T from '../../core/three.js';
import { hash2 } from '../../core/math.js';
import { uid } from '../common.js';
import { LAYINGS, at } from './laying.js';
import { LEVEL_CHANGE_MAX, planPatch } from './patches.js';
import { clamp01, fbm, mix, noise, rgb, step } from './raster.js';
import { stoneSpec, stoneTint } from './stones.js';

const { floor, ceil, abs, min, max, hypot, sqrt, round, PI } = Math;
const MOSS = [92, 106, 58];
// ── The ground, measured along the slope ────────────────────────────────────

/** Tables between plan coordinates and distance walked, along x and along z. */
function measureGround([x0, x1, z0, z1], height) {
  const N = 256;
  const table = (a, b, y) => {
    const run = new Float64Array(N + 1);
    for (let i = 1; i <= N; i++) run[i] = run[i - 1] + hypot((b - a) / N, y(a + ((b - a) * i) / N) - y(a + ((b - a) * (i - 1)) / N));
    return {
      length: run[N],
      walked: (v) => {
        const t = min(N - 1e-9, max(0, ((v - a) / (b - a)) * N));
        return mix(run[floor(t)], run[floor(t) + 1], t - floor(t));
      },
      plan: (d) => {
        let [lo, hi] = [0, N];
        while (hi - lo > 1) {
          const m = (lo + hi) >> 1;
          if (run[m] <= d) lo = m;
          else hi = m;
        }
        return a + ((b - a) * (lo + (d - run[lo]) / (run[hi] - run[lo]))) / N;
      },
    };
  };
  return { u: table(x0, x1, (x) => height(x, (z0 + z1) / 2)), v: table(z0, z1, (z) => height((x0 + x1) / 2, z)) };
}

/** How stones look `age` years after they were laid: sharp and clean at first, then rounded, worn and mossy. */
function conditionOf(age) {
  const k = clamp01(age / 70);
  return {
    joint: mix(0.007, 0.014, k), round: mix(0.006, 0.02, k), depth: mix(0.005, 0.009, k), worn: mix(0.2, 1, k), moss: mix(0, 0.5, k ** 2),
    ragged: mix(0.002, 0.006, k), uneven: mix(0.0008, 0.0022, k), tilt: mix(0.012, 0.034, k), jointTone: [mix(138, 86, k), mix(130, 80, k), mix(114, 68, k)],
  };
}

const layingOf = (lay, seed) => {
  const [key, options] = Array.isArray(lay) ? lay : [lay, {}];
  if (!Object.hasOwn(LAYINGS, key)) throw new RangeError(`createPaving: unknown way of laying "${key}" (expected ${Object.keys(LAYINGS).join(', ')})`);
  const o = { seed, ...options };
  return { key, options: o, find: LAYINGS[key].make(o), size: LAYINGS[key].size(o), angle: o.angle ?? (key === 'herringbone' ? PI / 4 : 0) };
};

/** Exact distance in pixels from every pixel of a mask to the nearest one outside it. */
function depthOf(mask, W, H) {
  const n = max(W, H);
  const f = new Float64Array(n);
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  const out = new Float32Array(W * H);
  const line = (count, get, set) => {
    for (let q = 0; q < count; q++) f[q] = get(q);
    let k = 0;
    v[0] = 0;
    z[0] = -1e12;
    z[1] = 1e12;
    for (let q = 1; q < count; q++) {
      let s;
      do s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); while (s <= z[k] && --k > -1);
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = 1e12;
    }
    k = 0;
    for (let q = 0; q < count; q++) {
      while (z[k + 1] < q) k++;
      set(q, (q - v[k]) ** 2 + f[v[k]]);
    }
  };
  for (let x = 0; x < W; x++) line(H, (q) => (mask[q * W + x] ? 1e9 : 0), (q, d) => { out[q * W + x] = d; });
  const row = new Float32Array(W);
  for (let y = 0; y < H; y++) {
    line(W, (q) => out[y * W + q], (q, d) => { row[q] = d; });
    out.set(row, y * W);
  }
  for (let i = 0; i < out.length; i++) out[i] = out[i] >= 1e8 ? 1e3 : sqrt(out[i]);
  return out;
}

/** Lays all layers: for every pixel its stone and the distance to its edge. Later layers take out whole stones or cut them. */
function layOut(layers, U, V, ppm) {
  const W = round(U * ppm);
  const H = round(V * ppm);
  const id = new Int32Array(W * H).fill(-1);
  const e = new Float32Array(W * H);
  const stones = [];
  const X = (i) => ((i + 0.5) / W) * U;
  const Z = (j) => ((j + 0.5) / H) * V;
  layers.forEach((L, n) => {
    const seen = new Map();
    const first = stones.length;
    const { seed } = L;
    const put = (k) => {
      const key = at.i * 131071 + at.j;
      let s = seen.get(key);
      if (s === undefined) {
        s = stones.length;
        seen.set(key, s);
        const pick = hash2(at.i, at.j, seed + 23);
        stones.push({ layer: n, kind: L.stones[floor(pick * L.stones.length)], x: at.x, z: at.z, h1: hash2(at.i, at.j, seed + 21), h2: hash2(at.i, at.j, seed + 22), a: at.a, px: 0, packed: false });
      }
      id[k] = s;
      stones[s].px++;
    };
    if (n === 0) {
      for (let j = 0; j < H; j++) {
        for (let i = 0; i < W; i++) {
          L.lay.find(X(i), Z(j));
          put(j * W + i);
          e[j * W + i] = at.e;
        }
      }
    } else {
      const cut = L.edge === 'cut';
      const gone = cut ? null : Uint8Array.from(stones, (q) => (L.outline(q.x, q.z) > 0 ? 1 : 0));
      const inside = cut ? new Float32Array(W * H) : null;
      const mask = new Uint8Array(W * H);
      let any = false;
      for (let j = 0; j < H; j++) {
        for (let i = 0; i < W; i++) {
          const k = j * W + i;
          if (cut) inside[k] = L.outline(X(i), Z(j));
          mask[k] = cut ? (inside[k] > 0 ? 1 : 0) : gone[id[k]];
          any ||= mask[k] === 1;
        }
      }
      if (!any) throw new RangeError(`createPaving: ${L.cause} lies outside its paving`);
      const deep = depthOf(mask, W, H);
      for (let j = 0; j < H; j++) {
        for (let i = 0; i < W; i++) {
          const k = j * W + i;
          if (!mask[k]) {
            if (cut && -inside[k] < e[k]) e[k] = -inside[k];
            continue;
          }
          const d = cut ? inside[k] : (deep[k] - 0.5) / ppm + L.joint * 0.2;
          L.lay.find(X(i), Z(j));
          put(k);
          e[k] = min(at.e, d);
        }
      }
    }
    for (const { share, stone, seed: own = 5 } of L.odd) {
      stoneSpec(stone);
      for (let s = first; s < stones.length; s++) if (hash2(round(stones[s].x * 500), round(stones[s].z * 500), own) < share) stones[s].kind = stone;
    }
  });
  // A sliver is not worth cutting, and one left standing at a cut breaks out: such gaps are packed with mortar and chips
  const left = new Int32Array(stones.length);
  for (let k = 0; k < id.length; k++) left[id[k]]++;
  stones.forEach((q, s) => {
    q.whole = q.px === left[s] && (q.layer === 0 || left[s] / (q.a * ppm * ppm) > 0.93);
    q.packed = (q.layer > 0 || !q.whole) && left[s] / (q.a * ppm * ppm) < layers[q.layer].pack;
    q.px = left[s];
  });
  return { W, H, id, e, stones, X, Z };
}

/** Colour and relief of every pixel, then the normals of the relief. */
function paint(plan, layers, ppm, { damp, over }) {
  const { W, H, id, e, stones, X, Z } = plan;
  const px = 1 / ppm;
  const color = new Uint8Array(W * H * 4);
  const normal = new Uint8Array(W * H * 4);
  const h = new Float32Array(W * H);
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const k = j * W + i;
      const [x, z] = [X(i), Z(j)];
      const q = stones[id[k]];
      const L = layers[q.layer];
      const { grain } = stoneSpec(q.kind);
      const rough = ((noise(x * 42, z * 42, 17) - 0.5) + (noise(x * 110, z * 110, 19) - 0.5) * 0.5) * L.ragged;
      const d = e[k] - L.joint / 2 + rough;
      const body = q.packed ? 0 : step(-px * 0.75, px * 0.75, d);
      const t = clamp01(d / L.round);
      const [dx, dz] = [x - q.x, z - q.z];
      const crown = 0.003 * L.worn * (1 - min(1, (2 * (dx * dx + dz * dz)) / q.a));
      const lean = L.tilt * ((q.h1 - 0.5) * dx + (q.h2 - 0.5) * dz) * 2;
      const seat = L.uneven * (hash2(q.x * 997, q.z * 997, 31) - 0.5) * 2;
      const skin = (noise(x * 70, z * 70, 23) - 0.5) * grain * 2 + (noise(x * 24, z * 24, 25) - 0.5) * grain * 3 * L.worn;
      h[k] = body * (L.depth * (sqrt(1 - (1 - t) ** 2) - 1) + crown + lean + seat + skin) + (1 - body) * (-L.depth * 1.15 + (noise(x * 85, z * 85, 27) - 0.5) * 0.0016);
      const wet = damp(x, z);
      let c = body > 0 ? stoneTint(q, x, z, L.vary) : null;
      if (body < 1) { // sand and dirt in the joint, moss where it is old and damp
        const g = (noise(x * 120, z * 120, 41) - 0.5) * 20 + (q.packed ? 10 : 0);
        const m = clamp01(L.moss * 1.6 * step(0.36, 0.66, fbm(x * 1.5, z * 1.5, 43) + 0.3 * wet) * (0.55 + 0.75 * noise(x * 30, z * 30, 45)));
        const o = L.jointTone.map((v, n) => mix(v, MOSS[n], m) + g);
        c = c ? c.map((v, n) => mix(o[n], v, body)) : o;
      }
      const shade = (1 - 0.2 * Math.exp(-max(0, d) / (0.35 * L.round + 0.002)) * body)
        * (1 - 0.13 * step(0.45, 0.8, fbm(x * 0.9 + 7, z * 0.9, 51)) - 0.16 * wet * (0.5 + 0.5 * noise(x * 6, z * 6, 53))) * (0.97 + 0.06 * noise(x * 2.6, z * 2.6, 55));
      const p = over?.(x, z, { layer: q.layer, stone: q, edge: d, body });
      const o = ((H - 1 - j) * W + i) * 4;
      for (let n = 0; n < 3; n++) color[o + n] = min(255, max(0, p ? mix(c[n] * shade, p[n], p[3]) : c[n] * shade));
      color[o + 3] = 255;
    }
  }
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const nx = ((h[j * W + max(0, i - 1)] - h[j * W + min(W - 1, i + 1)]) * ppm) / 2;
      const ny = ((h[min(H - 1, j + 1) * W + i] - h[max(0, j - 1) * W + i]) * ppm) / 2;
      const m = 127.5 / sqrt(nx * nx + ny * ny + 1);
      const o = ((H - 1 - j) * W + i) * 4;
      normal[o] = 127.5 + nx * m;
      normal[o + 1] = 127.5 + ny * m;
      normal[o + 2] = 127.5 + m;
      normal[o + 3] = 255;
    }
  }
  return { color, normal };
}

function texture(data, W, H, colorSpace) {
  const t = new T.DataTexture(data, W, H, T.RGBAFormat);
  return Object.assign(t, { colorSpace, magFilter: T.LinearFilter, minFilter: T.LinearMipmapLinearFilter, generateMipmaps: true, anisotropy: 16, needsUpdate: true });
}

const listOf = (v) => (Array.isArray(v) ? v : [v]);

/**
 * Lays a street, a yard or a pavement.
 *
 * @param {object} K - Atelier instance
 * @param {object} parent
 * @param {object} o
 * @param {number[]} o.rect - `[x0, x1, z0, z1]` in plan, metres
 * @param {Function} [o.height] - `(x, z) => y` of the ground; should slope along x or z without sudden breaks
 * @param {object} o.main - `{ stone, lay, age, odd, vary }`: `stone` a key of the register or a list to pick from, `lay` a key
 *   of `LAYINGS` or `[key, options]`, `age` in years, `odd` single stones of another kind as `[{ share, stone }]`
 * @param {object[]} [o.repairs] - Oldest first: what `planPatch()` takes (`cause`, `at` in plan, `size`, `turn`, `age`) plus
 *   `stone`, `lay`, `odd`, and `level` for a measured step in metres
 * @param {object} [o.gutter] - `{ side: 'minX' | 'maxX' | 'minZ' | 'maxZ' | 'middleX' | 'middleZ', rows = 2, stone, depth = 0.016, age }`:
 *   a channel of long stones along the street, hollowed by `depth`
 * @param {object[]} [o.gullies] - `{ at, size }` of the openings left for `createGully()`
 * @param {number} [o.stepMax] - Largest step at the edge of a repair, m. The step a cause leads to is held to it; a
 *   `level` beyond it is refused.
 * @param {number} [o.year] - With `place`, the audit asks whether the stones belong there
 * @returns {object} Group with `userData.api.heightAt(x, z)`, the walked surface, and `userData.nxPaving`, the record for `auditPaving()`
 */
export function createPaving(K, parent, {
  name: given = null, rect, height = () => 0, main, repairs = [], gutter = null, gullies = [], stepMax = LEVEL_CHANGE_MAX, year = null, place = null,
  damp = null, over = null, ppm = 230, seed = 1, cell = 0.05, open = ['minX', 'maxX', 'minZ', 'maxZ'], roughness = 0.88,
}) {
  const name = uid('Paving', given);
  if (!(Array.isArray(rect) && rect.length === 4 && rect.every(Number.isFinite) && rect[1] > rect[0] && rect[3] > rect[2])) throw new RangeError('createPaving: rect must be [x0, x1, z0, z1]');
  if (!main?.stone) throw new TypeError('createPaving: main.stone is required');
  if (!(stepMax >= 0 && stepMax <= 0.05)) throw new RangeError(`createPaving: stepMax ${stepMax} is outside 0..0.05`);
  const [x0, x1, z0, z1] = rect;
  const ground = measureGround(rect, height);
  const [U, V] = [ground.u.length, ground.v.length];
  if (max(U, V) * ppm > 4096) throw new RangeError(`createPaving: ${max(U, V).toFixed(1)} m at ${ppm} px/m needs more than 4096 px; lower ppm or use two pavings`);

  const layer = (spec, n, more) => {
    const own = spec.seed ?? seed * 101 + n * 17;
    const stoneKeys = listOf(spec.stone);
    stoneKeys.forEach(stoneSpec);
    const age = spec.age ?? 40;
    return { ...conditionOf(age), pack: 0.2, vary: 1, odd: [], ...spec, age, seed: own, stones: stoneKeys, lay: layingOf(spec.lay ?? 'rows', own), ...more };
  };
  const layers = [layer(main, 0, { cause: null, why: null, level: 0, dish: 0, edge: null })];
  const middleOf = (x, z) => {
    const { x: a, z: b } = layers[0].lay.find(x, z);
    return [a, b];
  };
  if (gutter) {
    const { side = 'minX', rows = 2, depth = 0.016, stone = ['granite', 'warmGranite', 'granite', 'basalt'], age = main.age ?? 60, ...rest } = gutter;
    const along = /Z$/.test(side) ? 'x' : 'z';
    const across = along === 'x' ? V : U;
    const w = rest.width ?? 0.108;
    const wide = rows * w;
    const middle = side.startsWith('min') ? wide / 2 : side.startsWith('max') ? across - wide / 2 : across / 2;
    if (!['minX', 'maxX', 'minZ', 'maxZ', 'middleX', 'middleZ'].includes(side)) throw new RangeError(`createPaving: unknown gutter side "${side}"`);
    const lay = ['rows', { l: 0.26, w, vary: 0.45, rowVary: 0.06, angle: along === 'z' ? PI / 2 : 0, ox: along === 'z' ? middle + wide / 2 : 0, oz: along === 'z' ? 0 : middle - wide / 2, corner: 0.02 }];
    layers.push(layer({ stone, age, vary: 1.3, pack: 0.12, lay, ...rest }, 1, {
      cause: 'gutter', why: 'rows of long stones carry the rain along the street', level: 0, dish: depth, dishAt: wide / 2, edge: 'cut', outline: (x, z) => wide / 2 - abs((along === 'z' ? x : z) - middle),
    }));
  }
  const patches = repairs.map((r, i) => {
    const { stone, lay, odd, level = null, vary, ...event } = r;
    if (!stone) throw new TypeError(`createPaving: repair "${event.cause}" needs a stone`);
    if (event.at && !(event.at[0] >= x0 && event.at[0] <= x1 && event.at[1] >= z0 && event.at[1] <= z1)) throw new RangeError(`createPaving: ${event.cause} at ${event.at.join(', ')} lies outside its paving`);
    const p = planPatch({ kind: 'paving', w: U, h: V, seed: seed * 7 + 3, cell: middleOf }, { seed: seed * 101 + i * 17, ...event, stones: true, ...(event.at ? { at: [ground.u.walked(event.at[0]), ground.v.walked(event.at[1])] } : {}) });
    if (level !== null && abs(level) > stepMax) throw new RangeError(`createPaving: ${p.cause} asks for a step of ${(level * 1000).toFixed(1)} mm, the limit is ${(stepMax * 1000).toFixed(1)} mm`);
    p.heightStep = level ?? min(stepMax, max(-stepMax, p.heightStep));
    p.walkable = abs(p.heightStep) <= LEVEL_CHANGE_MAX;
    const cut = p.edge.kind === 'cut';
    // Slabs and tiles are not cut to a curve: for them the hole is squared first
    const [cs, sn] = [Math.cos(p.turn), Math.sin(p.turn)];
    const squared = (x, z) => {
      const [dx, dz] = [x - p.at[0], z - p.at[1]];
      return min(p.size[0] / 2 - abs(dx * cs + dz * sn), p.size[1] / 2 - abs(dz * cs - dx * sn));
    };
    const about = lay && Array.isArray(lay) && lay[0] === 'rings' ? ['rings', { x: p.at[0], z: p.at[1], ...lay[1] }] : lay;
    layers.push(layer({ stone, lay: about, odd: odd ?? [], vary: vary ?? 1, age: p.age, seed: p.seed }, layers.length, { cause: p.cause, why: p.why, level: p.heightStep, dish: 0, edge: p.edge.kind, outline: !cut ? p.outline : /^(slabs|offcuts)$/.test(listOf(lay)[0]) ? squared : p.inside }));
    return p;
  });

  const plan = layOut(layers, U, V, ppm);
  const wetness = damp ? (x, z) => damp(ground.u.plan(x), ground.v.plan(z)) : (x, z) => (layers[1]?.cause === 'gutter' ? step(-0.35, 0.05, layers[1].outline(x, z)) : 0);
  const painted = paint(plan, layers, ppm, { damp: wetness, over: over && ((x, z, info) => over(ground.u.plan(x), ground.v.plan(z), info)) });

  /**
   * Height over the bare ground at a place measured along it. A repair across the gutter keeps its hollow, as water has to
   * pass; round a gully the paving falls to the bottom of the gutter, where the grate lies.
   */
  const channel = layers[1]?.cause === 'gutter' ? layers[1] : null;
  const relief = (u, v) => {
    const hollow = channel ? -channel.dish * step(0, channel.dishAt, channel.outline(u, v)) : 0;
    for (let n = layers.length - 1; n > 0; n--) {
      const L = layers[n];
      if (L === channel) continue;
      const d = L.outline(u, v);
      if (d > 0) return mix(hollow, (L.cause === 'gully' ? -(channel?.dish ?? 0) : hollow) + L.level, step(0, 0.05, d));
    }
    return hollow;
  };
  const heightAt = (x, z) => height(x, z) + relief(ground.u.walked(x), ground.v.walked(z));

  // A grid fine enough for the steps, with lines on the edges of the openings
  const holes = gullies.map(({ at: [x, z], size = 0.3 }) => {
    const [a, b] = listOf(size).length === 2 ? size : [size, size];
    return [x - a / 2, x + a / 2, z - b / 2, z + b / 2];
  });
  const lines = (a, b, extra) => {
    const n = max(1, ceil((b - a) / cell));
    const all = [...Array.from({ length: n + 1 }, (_, i) => a + ((b - a) * i) / n), ...extra.filter((v) => v > a && v < b)].sort((p, q) => p - q);
    return all.filter((v, i) => i === 0 || v - all[i - 1] > 1e-6);
  };
  const xs = lines(x0, x1, holes.flatMap((q) => [q[0], q[1]]));
  const zs = lines(z0, z1, holes.flatMap((q) => [q[2], q[3]]));
  const positions = [];
  const normals = [];
  const uvs = [];
  const index = [];
  const E = 0.012;
  const n = new T.Vector3();
  for (const z of zs) {
    for (const x of xs) {
      positions.push(x, heightAt(x, z), z);
      n.set((heightAt(max(x0, x - E), z) - heightAt(min(x1, x + E), z)) / (min(x1, x + E) - max(x0, x - E)), 1, (heightAt(x, max(z0, z - E)) - heightAt(x, min(z1, z + E))) / (min(z1, z + E) - max(z0, z - E))).normalize();
      normals.push(n.x, n.y, n.z);
      uvs.push(ground.u.walked(x) / U, 1 - ground.v.walked(z) / V);
    }
  }
  for (let j = 0; j + 1 < zs.length; j++) {
    for (let i = 0; i + 1 < xs.length; i++) {
      const [mx, mz] = [(xs[i] + xs[i + 1]) / 2, (zs[j] + zs[j + 1]) / 2];
      if (holes.some(([a, b, c, d]) => mx > a && mx < b && mz > c && mz < d)) continue;
      const a = j * xs.length + i;
      const b = a + xs.length;
      index.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new T.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(index);
  const material = K.mat('#FFFFFF', roughness, 0.01, { map: texture(painted.color, plan.W, plan.H, T.SRGBColorSpace), normalMap: texture(painted.normal, plan.W, plan.H, T.NoColorSpace), unique: true, name: 'paving' });
  const group = K.anchor(parent, name);
  const mesh = K.mesh(group, geometry, material);
  mesh.name = `${name}.stones`;
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  Object.assign(mesh.userData, { nxOpen: 'sheet', nxNoBake: true, nxShadowSet: true, nxNoShadow: true });
  group.userData.api = { heightAt };
  group.userData.nxPatches = patches.map(({ inside, outline, fill, ...p }) => p);
  group.userData.nxPaving = {
    rect, year, place, stepMax, open, holes, ppm, W: plan.W, H: plan.H, id: plan.id, stones: plan.stones, size: [U, V], plan: (u, v) => [ground.u.plan(u), ground.v.plan(v)], heightAt,
    layers: layers.map(({ cause, why, stones, odd, lay, level, dish, edge, age, outline }) => ({ cause, why, stones: [...new Set([...stones, ...odd.map((q) => q.stone)])], lay: lay.key, stone: lay.size, angle: lay.angle, level, dish, edge, age, outline })),
  };
  return group;
}
