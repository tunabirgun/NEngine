/**
 * NEngine Weather Elements: Rain, Snow, Leaves, Dust & Breath
 *
 * Each builder returns a group whose `api.update(t, conditions)` places every mark as a
 * closed form of time. Conditions share one shape: `{ wind, tones, ... }` with a field from
 * `createWindField` and light tones from `weather.tones`. The number drawn is a stylised
 * fraction of nature's; `info.drawnShare` states it.
 */

import * as T from '../core/three.js';
import { clamp, hash2 } from '../core/math.js';
import { createDriftRow, createDriftTable, createWindField, createWindSample } from '../kinematics/wind_field.js';
import {
  breathVisibility, dropConcentration, dropQuantile, dropSizeSlope, dustTransport, LEAF_FALL, rainFallSpeed, SNOW_TYPES, snowFallSpeed, streakLength,
} from '../kinematics/fallout.js';
import { groupSpeed } from '../kinematics/water_waves.js';
import { createMarkBatch, DEFAULT_TONES, lampLight } from './element_marks.js';
import { expose, seat, uid } from './common.js';

const TAU = Math.PI * 2;
const smooth = (a, b, x) => {
  const u = clamp((x - a) / (b - a));
  return u * u * (3 - 2 * u);
};
const STILL = createWindField({ speed: 0 });
const SPLASH_SECONDS = 0.62;

function area(o, fn) {
  const a = { minX: -4, maxX: 4, minZ: -3, maxZ: 3, ...(o || {}) };
  if (!(a.maxX > a.minX) || !(a.maxZ > a.minZ) || ![a.minX, a.maxX, a.minZ, a.maxZ].every(Number.isFinite)) {
    throw new RangeError(`${fn}: area needs finite minX < maxX and minZ < maxZ`);
  }
  return a;
}

/*
 * Falling marks carried by the wind across a set that repeats beyond its edges. One mark stands
 * for all its repeats; each repeat lands a whole width away, meets the air of its own path, and
 * is seen only while it crosses the set. Near an edge both the one leaving and the one coming in
 * are found, so nothing ever jumps from side to side.
 */
function createRepeats(minX, spanX, minZ, spanZ) {
  const m = [0, 0];
  const nx = [0, 0];
  const nz = [0, 0];
  const pick = (v, span, list) => {
    const n = -Math.floor(v / span);
    list[0] = n;
    // The repeat beyond the nearer edge may already have come in on a stronger gust.
    list[1] = v + n * span < 0.5 * span ? n + 1 : n - 1;
    return 2;
  };
  const found = {
    count: 0,
    x: [0, 0, 0, 0],
    z: [0, 0, 0, 0],
    /**
     * Places at time `a` of the mark that lands on (x1, z1) at time `b`, and of its repeats.
     * `alone` skips the repeats, for marks blown so far that the set is only a window on them:
     * the one mark then comes round again at the opposite edge.
     */
    find(row, x1, z1, a, b, alone = false) {
      found.count = 0;
      row.arriving(x1, z1, a, b, m);
      const x0 = x1 - m[0];
      const z0 = z1 - m[1];
      if (alone) {
        found.x[0] = x0 - spanX * Math.floor((x0 - minX) / spanX);
        found.z[0] = z0 - spanZ * Math.floor((z0 - minZ) / spanZ);
        found.count = 1;
        return found;
      }
      const cx = pick(x0 - minX, spanX, nx);
      const cz = pick(z0 - minZ, spanZ, nz);
      for (let i = 0; i < cx; i++) for (let k = 0; k < cz; k++) {
        let x = x0;
        let z = z0;
        if (nx[i] || nz[k]) {
          const lx = x1 + nx[i] * spanX;
          const lz = z1 + nz[k] * spanZ;
          row.arriving(lx, lz, a, b, m);
          x = lx - m[0];
          z = lz - m[1];
        }
        if (x <= minX || x >= minX + spanX || z <= minZ || z >= minZ + spanZ) continue;
        found.x[found.count] = x;
        found.z[found.count++] = z;
      }
      return found;
    },
  };
  return found;
}
// Room for the repeats that are seen while they cross the edges.
const withRepeats = (capacity) => Math.ceil(1.2 * capacity) + 2;

// Height of whatever a falling mark meets at (x, z): the highest listed surface, or ground.
function landingHeight(surfaces, x, z, ground) {
  let y = ground;
  for (let i = 0; i < surfaces.length; i++) {
    const s = surfaces[i];
    if (x < s.minX || x > s.maxX || z < s.minZ || z > s.maxZ) continue;
    const h = s.yEnd == null ? s.y : s.y + (s.yEnd - s.y) * (z - s.minZ) / (s.maxZ - s.minZ);
    if (h > y) y = h;
  }
  return y;
}

/**
 * Rain with splashes. Drop sizes follow the Marshall-Palmer distribution for the rate, each
 * falls at its own terminal speed, leans with the local wind, and smears over `exposure`.
 *
 *   area       ground rectangle that shows splashes; rain also falls in a margin around it
 *   surfaces   `[{ minX, maxX, minZ, maxZ, y }]` tops that catch rain and shelter what is below
 *              Optional yEnd gives the height at maxZ for an awning starting at y at minZ.
 *   puddles    `[{ x, z, rx, rz }]` ellipses where drops throw spreading rings
 *   capacity   drops at `maxRate` mm/h
 *   exposure   shutter time in seconds; the default 1/60 joins streaks end to end at 60 fps, so
 *              drops read as falling instead of blinking (1/120 is a 180 degree shutter)
 *
 * `api.update(t, { rate, wind, tones })`; `rate` in mm/h.
 */
export function createRainfall(K, parent, opts = {}) {
  const fn = 'createRainfall';
  const land = area(opts.area, fn);
  const { top = 6, groundY = 0, margin = 2.4, capacity = 1800, maxRate = 60, exposure = 1 / 60, seed = 1, surfaces = [], puddles = [], opacity = 0.62 } = opts;
  for (const s of surfaces) {
    if (s.yEnd != null && (!Number.isFinite(s.yEnd) || !Number.isFinite(s.y) || !(s.maxZ > s.minZ)))
      throw new RangeError('createRainfall: a sloped surface needs finite heights and a positive Z span');
  }
  if (!(top > groundY + 0.5)) throw new RangeError(`${fn}: top must be at least 0.5 m above groundY`);
  if (!(maxRate > 0) || !(exposure > 0 && exposure <= 0.1)) throw new RangeError(`${fn}: maxRate must be positive and exposure within (0, 0.1]`);
  const g = seat(K.dynamic(parent, uid('Rainfall', opts.name)), {});
  const streaks = createMarkBatch(g, { kind: 'streak', capacity: withRepeats(capacity), name: `${g.name}.drops`, minPixels: 0.62 });
  const rings = createMarkBatch(g, { kind: 'ring', capacity: Math.ceil(capacity * 0.7), name: `${g.name}.rings`, renderOrder: 9 });
  const spray = createMarkBatch(g, { kind: 'disc', capacity: Math.ceil(capacity * 0.8), name: `${g.name}.spray`, minPixels: 0.6 });

  const minX = land.minX - margin;
  const minZ = land.minZ - margin;
  const spanX = land.maxX - land.minX + 2 * margin;
  const spanZ = land.maxZ - land.minZ + 2 * margin;
  const size = new Float64Array(capacity);
  const fall = new Float64Array(capacity);
  const phase = new Float64Array(capacity);
  const keep = new Float64Array(capacity);
  const sMax = dropSizeSlope(maxRate);
  for (let i = 0; i < capacity; i++) {
    size[i] = dropQuantile((i + 0.5) / capacity, maxRate, 0.7, 5);
    fall[i] = rainFallSpeed(size[i]);
    phase[i] = hash2(i, 3, seed);
    keep[i] = hash2(i, 5, seed);
  }
  const ringSpeed = groupSpeed(TAU / 0.045);
  const bins = 7;
  const windX = new Float64Array(bins);
  const windZ = new Float64Array(bins);
  const w = createWindSample();
  const c = [0, 0, 0];
  const heading = [0, 0, 0];
  const reach = 0.5 * Math.hypot(spanX, spanZ);
  const cx = minX + spanX / 2;
  const cz = minZ + spanZ / 2;
  // Air each drop still has to cross, or has crossed since it passed the ground outside the set.
  const rows = new WeakMap();
  const slowest = rainFallSpeed(0.7);
  const places = createRepeats(minX, spanX, minZ, spanZ);
  const inPuddle = (x, z) => {
    for (let i = 0; i < puddles.length; i++) {
      const p = puddles[i];
      const dx = (x - p.x) / p.rx;
      const dz = (z - p.z) / p.rz;
      if (dx * dx + dz * dz < 0.86) return true;
    }
    return false;
  };

  function update(t, { rate = 0, wind = STILL, tones = DEFAULT_TONES } = {}) {
    if (!Number.isFinite(t) || !(rate >= 0)) throw new RangeError(`${fn}.update: t must be finite and rate >= 0`);
    streaks.begin();
    rings.begin();
    spray.begin();
    if (rate > 0.02) {
      const slope = dropSizeSlope(Math.min(rate, maxRate));
      wind.heading(t, heading);
      for (let b = 0; b < bins; b++) {
        const s = ((b / (bins - 1)) * 2 - 1) * reach;
        wind.sample(cx + heading[0] * s, 0.45 * top, cz + heading[2] * s, t, w);
        windX[b] = w.x;
        windZ[b] = w.z;
      }
      let row = rows.get(wind);
      if (!row) rows.set(wind, (row = createDriftRow(wind, { x: cx, z: cz, reach, count: bins, height: 0.45 * top, back: 3.5 / slowest, ahead: (top - groundY) / slowest + 0.3 })));
      row.load(t);
      // Drops lens a wide view of the sky, so they look a little brighter than the air behind.
      const base0 = 1.15 * (tones.zenith[0] + tones.horizon[0]);
      const base1 = 1.15 * (tones.zenith[1] + tones.horizon[1]);
      const base2 = 1.15 * (tones.zenith[2] + tones.horizon[2]);
      for (let i = 0; i < capacity; i++) {
        const d = size[i];
        const share = Math.exp((sMax - slope) * d);
        const on = smooth(-0.02, 0.02, share - keep[i]);
        if (on <= 0) continue;
        const v = fall[i];
        const period = (top - groundY) / v + SPLASH_SECONDS;
        const cycle = t / period + phase[i];
        const n = Math.floor(cycle);
        const y = top - v * (cycle - n) * period;
        const x1 = minX + spanX * hash2(i, n, seed + 11);
        const z1 = minZ + spanZ * hash2(i, n, seed + 29);
        const y1 = landingHeight(surfaces, x1, z1, groundY);
        const inside = y1 > groundY || (x1 >= land.minX && x1 <= land.maxX && z1 >= land.minZ && z1 <= land.maxZ);
        if (y > y1 || !inside) {
          const at = clamp((((x1 - cx) * heading[0] + (z1 - cz) * heading[2]) / reach) * 0.5 + 0.5) * (bins - 1.0001);
          const b = Math.floor(at);
          const u = at - b;
          const wx = windX[b] + (windX[b + 1] - windX[b]) * u;
          const wz = windZ[b] + (windZ[b + 1] - windZ[b]) * u;
          // The drop drifts with the air of every moment until it lands, so a gust speeds it up.
          places.find(row, x1, z1, t, t + (y - y1) / v);
          const half = 0.5 * streakLength(1, exposure);
          const seen = on * smooth(top, top - 0.7, y) * smooth(groundY - 3.2, groundY - 1.2, y);
          for (let q = 0; q < places.count; q++) {
            const x = places.x[q];
            const z = places.z[q];
            if (surfaces.length && y > groundY && y <= landingHeight(surfaces, x, z, groundY)) continue;
            const fade = seen * smooth(0, 0.5, Math.min(x - minX, minX + spanX - x, z - minZ, minZ + spanZ - z));
            c[0] = base0;
            c[1] = base1;
            c[2] = base2;
            lampLight(tones, x, y, z, 0.16, c);
            streaks.push(x, y + half * v, z, wx * half, -v * half, wz * half, 0.0017 * d ** 0.7, opacity * fade * (0.55 + 0.12 * d), 0, c[0], c[1], c[2]);
          }
          continue;
        }
        // Landed: a ring, and for bigger drops a few droplets thrown up around it.
        const age = (y1 - y) / v;
        const wet = y1 === groundY && inPuddle(x1, z1);
        const life = wet ? SPLASH_SECONDS : 0.24;
        if (age >= life) continue;
        const u = age / life;
        const radius = wet ? 0.012 + ringSpeed * age * 0.62 : (0.010 + 0.007 * d) * Math.sqrt(u);
        c[0] = base0;
        c[1] = base1;
        c[2] = base2;
        lampLight(tones, x1, y1 + 0.05, z1, 0.10, c);
        rings.push(x1, y1 + 0.004, z1, 0, 0, 0, Math.max(0.004, radius), on * (wet ? 0.36 : 0.30) * (1 - u) ** 1.4 * smooth(0, 0.12, u) * clamp(d / 1.6), wet ? 0.10 : 0.24, c[0], c[1], c[2]);
        if (d > 1.15) {
          for (let k = 0; k < 2; k++) {
            const az = TAU * hash2(i * 3 + k, n, seed + 41);
            const up = (0.55 + 0.35 * d * 0.5) * (0.7 + 0.6 * hash2(i * 3 + k, n, seed + 43));
            const out = 0.16 + 0.22 * hash2(i * 3 + k, n, seed + 47);
            const yy = y1 + up * age - 4.905 * age * age;
            if (yy < y1) continue;
            spray.push(x1 + Math.cos(az) * out * age, yy, z1 + Math.sin(az) * out * age, 0, 0, 0, 0.0028, on * 0.6 * (1 - u), 0.3, c[0], c[1], c[2]);
          }
        }
      }
    }
    streaks.commit();
    rings.commit();
    spray.commit();
    return g;
  }
  update(0, {});
  const volume = spanX * spanZ * (top - groundY);
  return expose(g, { update }, {}, {
    kind: 'rain', capacity, batches: { streaks, rings, spray }, fallSpeed: (i) => fall[i], dropSize: (i) => size[i],
    drawnShare: capacity / (dropConcentration(maxRate, 0.7, 5) * volume),
    budget: streaks.capacity + rings.capacity + spray.capacity,
  });
}

/**
 * Snowfall. Flakes fall at the measured speed for their type and size, sway, and ride the
 * wind along its integrated path.
 *
 * Optional surface(x, z, t) returns a height or -Infinity off the field. Flakes
 * disappear at first contact. Use a collisionStep shorter than the crossing time.
 *
 * `api.update(t, { intensity, wind, tones })` with `intensity` 0..1 of the capacity.
 */
export function createSnowfall(K, parent, opts = {}) {
  const fn = 'createSnowfall';
  const land = area(opts.area, fn);
  const { top = 6, groundY = 0, margin = 1.6, capacity = 900, type = 'aggregate', seed = 1, surfaces = [], opacity = 0.92 } = opts;
  const { surface = null, collisionStep = 1 / 24 } = opts;
  const law = SNOW_TYPES[type];
  if (!Object.hasOwn(SNOW_TYPES, type)) throw new RangeError(`${fn}: unknown type "${String(type)}" (expected ${Object.keys(SNOW_TYPES).join(', ')})`);
  if (![top, groundY, seed, margin].every(Number.isFinite) || !(top > groundY + 0.5) || margin < 0) {
    throw new RangeError(`${fn}: expected finite seed, nonnegative margin and top more than 0.5 m above groundY`);
  }
  if (!Number.isInteger(capacity) || capacity < 1) throw new RangeError(`${fn}: expected a positive integer capacity`);
  if (surface !== null && typeof surface !== 'function') throw new RangeError(`${fn}: expected surface(x, z, t)`);
  if (!Number.isFinite(collisionStep) || collisionStep <= 0 || !Number.isSafeInteger(Math.ceil((top - groundY) / collisionStep))) {
    throw new RangeError(`${fn}: expected a positive finite collisionStep`);
  }
  const g = seat(K.dynamic(parent, uid('Snowfall', opts.name)), {});
  const flakes = createMarkBatch(g, { kind: 'disc', capacity: withRepeats(capacity), name: `${g.name}.flakes`, minPixels: 0.8 });
  const minX = land.minX - margin;
  const minZ = land.minZ - margin;
  const spanX = land.maxX - land.minX + 2 * margin;
  const spanZ = land.maxZ - land.minZ + 2 * margin;
  const size = new Float64Array(capacity);
  const fall = new Float64Array(capacity);
  let slowest = Infinity;
  for (let i = 0; i < capacity; i++) {
    size[i] = law.size[0] + (law.size[1] - law.size[0]) * hash2(i, 3, seed) ** 1.6;
    fall[i] = snowFallSpeed(size[i], type) * (0.88 + 0.24 * hash2(i, 7, seed));
    slowest = Math.min(slowest, fall[i]);
  }
  const rest = 1.4;
  const longest = (top - groundY) / slowest;
  const rows = new WeakMap();
  const c = [0, 0, 0];
  const places = createRepeats(minX, spanX, minZ, spanZ);
  const drift = [0, 0];

  // Reconstruct this repeat's flight from emission, including the current
  // endpoint. A flake caught on a ledge cannot reappear downwind on a seek.
  function inFlight(table, i, t, age, x0, z0) {
    const start = t - age;
    const w = TAU * (0.35 + 0.4 * hash2(i, 13, seed));
    const phase = TAU * hash2(i, 17, seed);
    const sway = law.sway * (0.25 + 0.75 * hash2(i, 19, seed));
    table.between(start, t, drift);
    const x = x0 + drift[0] + sway * Math.sin(w * t + phase);
    const z = z0 + drift[1] + sway * Math.cos(0.83 * w * t + 1.7 * phase);
    const ox = Math.floor((x - minX) / spanX) * spanX;
    const oz = Math.floor((z - minZ) / spanZ) * spanZ;
    const steps = Math.ceil(age / collisionStep);
    for (let k = 0; k <= steps; k++) {
      const elapsed = k === steps ? age : k * collisionStep;
      const when = k === steps ? t : start + elapsed;
      table.between(start, when, drift);
      const px = x0 + drift[0] + sway * Math.sin(w * when + phase) - ox;
      const pz = z0 + drift[1] + sway * Math.cos(0.83 * w * when + 1.7 * phase) - oz;
      const h = surface(px, pz, when);
      if (!Number.isFinite(h) && h !== -Infinity) throw new RangeError(`${fn}: invalid surface height`);
      if (top - fall[i] * elapsed <= Math.max(h, landingHeight(surfaces, px, pz, groundY))) return false;
    }
    places.count = 1;
    places.x[0] = x - ox;
    places.z[0] = z - oz;
    return true;
  }

  function update(t, { intensity = 0, wind = STILL, tones = DEFAULT_TONES } = {}) {
    if (!Number.isFinite(t) || !Number.isFinite(intensity) || intensity < 0) throw new RangeError(`${fn}.update: t must be finite and intensity >= 0`);
    flakes.begin();
    if (intensity > 0.002) {
      let row = rows.get(wind);
      if (!row) {
        const centre = { x: minX + spanX / 2, z: minZ + spanZ / 2, height: 0.4 * top };
        row = surface ? createDriftTable(wind, { ...centre, back: longest, ahead: 0 })
          : createDriftRow(wind, { ...centre, reach: 0.5 * Math.hypot(spanX, spanZ), ahead: longest + 0.5, shift: longest });
        rows.set(wind, row);
      }
      row.load(t);
      const r = 0.62 * (tones.zenith[0] + tones.horizon[0]) + 0.35 * tones.sun[0];
      const gg = 0.62 * (tones.zenith[1] + tones.horizon[1]) + 0.35 * tones.sun[1];
      const b = 0.62 * (tones.zenith[2] + tones.horizon[2]) + 0.35 * tones.sun[2];
      for (let i = 0; i < capacity; i++) {
        const on = smooth(-0.02, 0.02, Math.min(1.03, intensity) - (i + 0.5) / capacity);
        if (on <= 0) continue;
        const v = fall[i];
        const period = (top - groundY) / v + rest;
        const cycle = t / period + hash2(i, 5, seed);
        const n = Math.floor(cycle);
        const since = (cycle - n) * period;
        const x1 = minX + spanX * hash2(i, n, seed + 11);
        const z1 = minZ + spanZ * hash2(i, n, seed + 29);
        const y1 = surface ? groundY : landingHeight(surfaces, x1, z1, groundY);
        const inside = y1 > groundY || (x1 >= land.minX && x1 <= land.maxX && z1 >= land.minZ && z1 <= land.maxZ);
        const landing = (top - y1) / v;
        let y = Math.max(y1, top - v * since);
        let seen = on * smooth(0, 0.8 / v, since);
        let sx = 0;
        let sz = 0;
        if (surface) {
          if (since >= landing || !inFlight(row, i, t, since, x1, z1)) continue;
        } else if (since < landing) {
          const down = t + landing - since;
          places.find(row, x1, z1, t, down, wind.mean(0.4 * top, down) * landing > 1.3 * Math.min(spanX, spanZ));
          const free = smooth(0, 0.5, y - y1) * law.sway;
          const f = 0.35 + 0.4 * hash2(i, 13, seed);
          const a = TAU * hash2(i, 17, seed);
          sx = free * Math.sin(TAU * f * t + a);
          sz = free * Math.cos(TAU * f * 0.83 * t + 1.7 * a);
        } else {
          places.count = 1;
          places.x[0] = x1;
          places.z[0] = z1;
          if (!inside) y = top - v * since;
          seen *= 1 - smooth(0, rest, since - landing);
        }
        for (let q = 0; q < places.count; q++) {
          const fade = seen * smooth(0, 0.5, Math.min(places.x[q] - minX, minX + spanX - places.x[q], places.z[q] - minZ, minZ + spanZ - places.z[q]));
          const x = places.x[q] + sx;
          const z = places.z[q] + sz;
          c[0] = r;
          c[1] = gg;
          c[2] = b;
          lampLight(tones, x, y, z, 0.20, c);
          flakes.push(x, y, z, 0, 0, 0, 0.0009 * size[i] + 0.0018, opacity * fade, 0.45, c[0], c[1], c[2]);
        }
      }
    }
    flakes.commit();
    return g;
  }
  update(0, {});
  return expose(g, { update }, {}, { kind: 'snow', type, capacity, batches: { flakes }, fallSpeed: (i) => fall[i], flakeSize: (i) => size[i], budget: flakes.capacity });
}

function leafGeometry(K, length) {
  // Folded lens with a short stalk: two curved halves meeting at a raised midrib.
  const steps = 7;
  const pos = [];
  const idx = [];
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const half = 0.30 * length * Math.sin(Math.PI * u ** 0.85) ** 0.9;
    const z = (u - 0.5) * length;
    const curl = 0.10 * length * (2 * u - 1) ** 2;
    pos.push(-half, curl + 0.22 * half, z, 0, curl, z, half, curl + 0.22 * half, z);
    if (i < steps) {
      const a = i * 3;
      idx.push(a, a + 3, a + 1, a + 1, a + 3, a + 4, a + 1, a + 4, a + 2, a + 2, a + 4, a + 5);
    }
  }
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  geometry.setAttribute('uv', new T.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
  geometry.setIndex(idx);
  geometry.computeVertexNormals();
  return geometry;
}

/**
 * Falling leaves: real folded shapes, lit and shadowed, that flutter side to side, ride the
 * wind, and settle flat for a while.
 *
 *   source   `{ x, y, z, radius }` crown they leave from
 * `api.update(t, { amount, wind })` with `amount` 0..1.
 */
export function createFallingLeaves(K, parent, opts = {}) {
  const fn = 'createFallingLeaves';
  const land = area(opts.area, fn);
  const { count = 28, groundY = 0, seed = 1, length = 0.075, colors = ['#B0743A', '#C79A4B', '#8C4F2C'], restSeconds = 6 } = opts;
  if (!Number.isInteger(count) || count < 1 || count > 256) throw new RangeError(`${fn}: count must be an integer in [1, 256]`);
  const source = { x: 0, y: 2.6, z: 0, radius: 0.9, ...(opts.source || {}) };
  const g = seat(K.dynamic(parent, uid('FallingLeaves', opts.name)), {});
  const material = K.mat('#FFFFFF', 0.82, 0, { unique: true });
  material.side = T.DoubleSide;
  material.name = 'fallingLeaf';
  const mesh = new T.InstancedMesh(leafGeometry(K, length), material, count);
  mesh.name = `${g.name}.leaves`;
  mesh.frustumCulled = false;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
  Object.assign(mesh.userData, { nxNoCollide: true, nxNoBake: true, nxOpen: 'leaf', nxShadowSet: true });
  const tint = new T.Color();
  for (let i = 0; i < count; i++) mesh.setColorAt(i, tint.set(colors[Math.floor(hash2(i, 3, seed) * colors.length) % colors.length]).multiplyScalar(0.86 + 0.28 * hash2(i, 5, seed)));
  g.add(mesh);
  const tables = new WeakMap();
  const moved = [0, 0];
  const p = new T.Vector3();
  const q = new T.Quaternion();
  const e = new T.Euler();
  const s = new T.Vector3();
  const m = new T.Matrix4();
  const longest = (source.y - groundY + 3) / LEAF_FALL.speed[0];

  function update(t, { amount = 1, wind = STILL } = {}) {
    if (!Number.isFinite(t)) throw new RangeError(`${fn}.update: t must be finite`);
    let table = tables.get(wind);
    if (!table) tables.set(wind, (table = createDriftTable(wind, { height: 0.5 * source.y, back: longest + restSeconds + 0.5, ahead: 0.5, x: source.x, z: source.z })));
    table.load(t);
    for (let i = 0; i < count; i++) {
      const v = LEAF_FALL.speed[0] + (LEAF_FALL.speed[1] - LEAF_FALL.speed[0]) * hash2(i, 7, seed);
      const a = TAU * hash2(i, 11, seed);
      const start = source.y * (0.86 + 0.22 * hash2(i, 13, seed));
      const drop = (start - groundY) / v;
      const period = drop + restSeconds + 5 * hash2(i, 17, seed);
      const cycle = t / period + hash2(i, 19, seed);
      const n = Math.floor(cycle);
      const since = (cycle - n) * period;
      const air = Math.min(since, drop);
      const born = t - since;
      const r = source.radius * Math.sqrt(hash2(i, n, seed + 23));
      const az = TAU * hash2(i, n, seed + 31);
      table.leaving(born, born + air, moved);
      // A leaf lags the wind: it only ever reaches about two thirds of the air's drift.
      let x = source.x + r * Math.cos(az) + 0.66 * moved[0];
      let z = source.z + r * Math.sin(az) + 0.66 * moved[1];
      const f = LEAF_FALL.flutter[0] + (LEAF_FALL.flutter[1] - LEAF_FALL.flutter[0]) * hash2(i, 29, seed);
      const settle = smooth(0, 0.35, start - v * air - groundY);
      const swing = Math.sin(TAU * f * since + a) * settle;
      x += 0.10 * swing * Math.cos(a);
      z += 0.10 * swing * Math.sin(a);
      const inside = x >= land.minX && x <= land.maxX && z >= land.minZ && z <= land.maxZ;
      const y = inside ? Math.max(groundY + 0.006, start - v * air - 0.03 * Math.abs(swing)) : start - v * since;
      const size = amount * smooth(0, 0.5, since) * (1 - smooth(period - 1.2, period - 0.1, since)) * (inside ? 1 : 1 - smooth(1, 3, groundY - y));
      e.set(settle * (0.5 + 0.7 * swing), a + 1.6 * f * air, settle * (0.9 * Math.cos(TAU * f * since + a)), 'YXZ');
      q.setFromEuler(e);
      m.compose(p.set(x, y, z), q, s.setScalar(Math.max(1e-4, size)));
      mesh.setMatrixAt(i, m);
    }
    mesh.instanceMatrix.needsUpdate = true;
    return g;
  }
  update(0, {});
  return expose(g, { update }, {}, { kind: 'leaves', capacity: count, budget: count, mesh });
}

/**
 * Dust or sand drifting over the ground in low streaks. Nothing moves below the wind that
 * lifts dust (Beaufort 4); above it transport grows with the cube of the wind. `heightAt`
 * lets the streaks follow uneven ground.
 */
export function createDustDrift(K, parent, opts = {}) {
  const fn = 'createDustDrift';
  const land = area(opts.area, fn);
  const { capacity = 36, groundY = 0, seed = 1, color = [0.62, 0.50, 0.36], opacity = 0.30, height = 0.10, heightAt = null } = opts;
  const g = seat(K.dynamic(parent, uid('DustDrift', opts.name)), {});
  const wisps = createMarkBatch(g, { kind: 'slick', capacity, name: `${g.name}.wisps`, renderOrder: 8 });
  const w = createWindSample();
  const heading = [0, 0, 0];
  const cx = (land.minX + land.maxX) / 2;
  const cz = (land.minZ + land.maxZ) / 2;

  function update(t, { wind = STILL, tones = DEFAULT_TONES, dryness = 1 } = {}) {
    wisps.begin();
    wind.heading(t, heading);
    const along = Math.abs(heading[0]) * (land.maxX - land.minX) + Math.abs(heading[2]) * (land.maxZ - land.minZ);
    const across = Math.abs(heading[2]) * (land.maxX - land.minX) + Math.abs(heading[0]) * (land.maxZ - land.minZ);
    const carry = Math.max(0.5, 0.55 * wind.mean(0.3, t));
    const light = 0.7 * (tones.zenith[1] + tones.horizon[1]) + 0.5 * tones.sun[1];
    for (let i = 0; i < capacity; i++) {
      const period = (along + 3) / carry;
      const cycle = t / period + hash2(i, 3, seed);
      const n = Math.floor(cycle);
      const u = cycle - n;
      const s = (u - 0.5) * (along + 3);
      const c = (hash2(i, n, seed + 7) - 0.5) * across;
      const x = cx + heading[0] * s - heading[2] * c;
      const z = cz + heading[2] * s + heading[0] * c;
      wind.sample(x, 10, z, t, w);
      const lift = dustTransport(w.speed) * dryness;
      if (lift <= 0) continue;
      const len = 0.5 + 0.9 * hash2(i, 13, seed);
      const inX = Math.min(x - land.minX, land.maxX - x);
      const inZ = Math.min(z - land.minZ, land.maxZ - z);
      let y = groundY;
      let ay = 0;
      let shelter = 1;
      if (heightAt) {
        const h0 = heightAt(x - heading[0] * len, z - heading[2] * len);
        const hMid = heightAt(x, z);
        const h1 = heightAt(x + heading[0] * len, z + heading[2] * len);
        y = Math.max(hMid, 0.5 * (h0 + h1));
        ay = clamp(0.5 * (h1 - h0), -0.35 * len, 0.35 * len);
        const lee = Math.max(0, (h0 - h1) / (2 * len));
        shelter = 1 - smooth(0.16, 0.45, lee);
      }
      const fade = shelter * smooth(0, 0.5, Math.min(inX, inZ)) * smooth(0, 0.12, u) * (1 - smooth(0.88, 1, u));
      wisps.push(x, y + 0.025 + height * hash2(i, 17, seed) * lift, z, heading[0] * len, ay, heading[2] * len, 0.07 + 0.10 * hash2(i, 19, seed), opacity * Math.sqrt(lift) * fade, 0, color[0] * light, color[1] * light, color[2] * light);
    }
    wisps.commit();
    return g;
  }
  update(0, {});
  return expose(g, { update }, {}, { kind: 'dust', capacity, batches: { wisps }, budget: capacity });
}

/**
 * Breath in cold air: one soft puff per exhalation that leaves the mouth, slows, and is
 * taken by the wind. `api.update(t, { origin, direction, temperature, wind, tones })`.
 */
export function createBreath(K, parent, opts = {}) {
  const { capacity = 12, seed = 1, period = 4.2, exhale = 1.3, opacity = 0.13 } = opts;
  const g = seat(K.dynamic(parent, uid('Breath', opts.name)), {});
  const puffs = createMarkBatch(g, { kind: 'puff', capacity, name: `${g.name}.puffs`, shade: [0.8, 0.82, 0.88] });
  const tables = new WeakMap();
  const moved = [0, 0];
  const life = 1.9;

  function update(t, { origin = [0, 1.6, 0], direction = [0, 0, 1], temperature = 20, wind = STILL, tones = DEFAULT_TONES } = {}) {
    puffs.begin();
    const seen = breathVisibility(temperature);
    if (seen > 0) {
      let table = tables.get(wind);
      if (!table) tables.set(wind, (table = createDriftTable(wind, { height: 1.6, back: life + 0.5, ahead: 0.5 })));
      table.load(t, origin[0], origin[2]);
      const per = capacity / 2;
      const now = Math.floor(t / period + hash2(1, 3, seed));
      for (let b = now; b >= now - 1; b--) {
        const begin = (b - hash2(1, 3, seed)) * period;
        for (let i = 0; i < per; i++) {
          const age = t - begin - (i / per) * exhale;
          if (age <= 0 || age >= life) continue;
          const u = age / life;
          table.leaving(t - age, t, moved);
          const push = 0.42 * (1 - Math.exp(-age / 0.45));
          const radius = 0.018 + 0.13 * Math.sqrt(u);
          const light = 0.8 + 0.5 * tones.sun[1];
          puffs.push(
            origin[0] + direction[0] * push + 0.8 * moved[0], origin[1] - 0.05 * push + 0.10 * age, origin[2] + direction[2] * push + 0.8 * moved[1],
            0, 0, 0, radius, seen * opacity * smooth(0, 0.12, u) * (1 - u) ** 1.6, 0,
            light * (tones.zenith[0] + tones.horizon[0]), light * (tones.zenith[1] + tones.horizon[1]), light * (tones.zenith[2] + tones.horizon[2]),
          );
        }
      }
    }
    puffs.commit();
    return g;
  }
  update(0, {});
  return expose(g, { update }, {}, { kind: 'breath', capacity, batches: { puffs }, budget: capacity });
}
