/**
 * NEngine Scene Wind Field (Stateless, Zero-GC Sampling)
 *
 * One field for everything that answers to air. A mean wind with a logarithmic height
 * profile carries two kinds of variation past the scene at the wind's own speed, so a gust
 * reaches the upwind tree before the curtain, and the curtain before the smoke:
 *   - turbulence: eight sinusoids whose amplitudes follow a surface-layer spectrum with a
 *     -5/3 tail (Simiu form as given by SINTEF, SIMA wind spectra)
 *   - gust fronts: single smooth pulses, either authored or placed by seed
 *
 * Every value is a closed form of position, time, and seed. Resonant objects ask for
 * `respond`, the exact steady response of a damped oscillator to the same field, so a tree
 * sways at its own frequency and rings on after a gust without any stored state.
 *
 * Interface shared by all fields: `sample`, `respond`, `mean`, `heading`, `arrival`,
 * `fronts`, and the marker `isWindField`. Azimuths follow the engine: 0 is +Z, positive
 * toward +X. `toward` is the direction the air moves to.
 */

import { clamp } from './springs.js';

function hash2(x, y, seed = 1729) {
  let h = (x * 374761393 + y * 668265263 + seed * 1442695041) | 0;
  h = ((h ^ (h >>> 13)) * 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;
const KARMAN = 0.41;
const REFERENCE_HEIGHT = 10;

const force = (n, id, lo, hi, cue) => Object.freeze({ force: n, id, speed: 0.836 * n ** 1.5, range: Object.freeze([lo, hi]), cue });

/** Beaufort scale at 10 m in m/s; speed = 0.836 B^1.5. Cues are the scale's land signs. */
export const BEAUFORT = Object.freeze([
  force(0, 'calm', 0, 0.2, 'smoke rises vertically'),
  force(1, 'light_air', 0.3, 1.5, 'smoke drifts'),
  force(2, 'light_breeze', 1.6, 3.3, 'leaves rustle'),
  force(3, 'gentle_breeze', 3.4, 5.4, 'leaves and twigs in constant motion, light flags extend'),
  force(4, 'moderate_breeze', 5.5, 7.9, 'dust and loose paper lift, small branches move'),
  force(5, 'fresh_breeze', 8.0, 10.7, 'small trees sway'),
  force(6, 'strong_breeze', 10.8, 13.8, 'large branches move'),
  force(7, 'near_gale', 13.9, 17.1, 'whole trees move'),
  force(8, 'gale', 17.2, 20.7, 'twigs break'),
]);

/** Aerodynamic roughness length in metres. */
export const TERRAIN_ROUGHNESS = Object.freeze({
  open_sea: 0.0002, snow: 0.005, grass: 0.03, crops: 0.1, parkland: 0.5, suburb: 1.0,
});

function finite(v, label, fn, min = -Infinity, max = Infinity) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) {
    throw new RangeError(`${fn}: ${label} must be finite within [${min}, ${max}] (got ${String(v)})`);
  }
  return v;
}

/** Beaufort force of a 10 m wind speed. */
export function beaufortForce(speed) {
  finite(speed, 'speed', 'beaufortForce', 0);
  let n = 0;
  for (const b of BEAUFORT) if (speed >= b.range[0]) n = b.force;
  return n;
}

/** Mean speed at height `z` over the 10 m speed, neutral logarithmic profile. */
export function windProfile(z, roughness = TERRAIN_ROUGHNESS.grass) {
  const z0 = roughness;
  return Math.max(0, Math.log(Math.max(z, z0 * 1.02) / z0) / Math.log(REFERENCE_HEIGHT / z0));
}

/** Shape of n S(n) against reduced frequency f = n z / U; unit scale, -5/3 law at large f. */
export const gustSpectrumShape = (f) => (17 * f) / (1 + 9.5 * f) ** (5 / 3);

const COMPONENTS = 8;
const REDUCED_MIN = 0.02;
const REDUCED_MAX = 2.6;
const FRONT_CELL = 13;

// Unit pulse 0.5 (1 - cos(2 pi u)) on u in [0, 1].
const pulse = (u) => (u <= 0 || u >= 1 ? 0 : 0.5 - 0.5 * Math.cos(TAU * u));

// Response at time q of a unit-gain oscillator to the one-sided force 0.5 (1 - cos(w q)).
function raisedCosineResponse(q, w, wn, zeta) {
  if (q <= 0) return 0;
  const wd = wn * Math.sqrt(1 - zeta * zeta);
  const e = Math.exp(-zeta * wn * q);
  const c = Math.cos(wd * q);
  const s = Math.sin(wd * q);
  const step = 1 - e * (c + ((zeta * wn) / wd) * s);
  const r = w / wn;
  const den = (1 - r * r) ** 2 + (2 * zeta * r) ** 2;
  const a = (1 - r * r) / den;
  const b = (2 * zeta * r) / den;
  const forced = a * Math.cos(w * q) + b * Math.sin(w * q) - e * (a * c + ((zeta * wn * a + w * b) / wd) * s);
  return 0.5 * (step - forced);
}

/** Preallocated output for `field.sample`. */
export function createWindSample() {
  return { x: 0, y: 0, z: 0, speed: 0, along: 0, across: 0, gust: 0, front: 0 };
}

/**
 * Builds a steady-weather wind field.
 *
 *   speed        mean wind at 10 m in m/s, or `beaufort` 0..8
 *   toward       heading in degrees the air moves to (default 58, the library's old default)
 *   roughness    metres or a `TERRAIN_ROUGHNESS` key (default 'grass')
 *   gustiness    0 steady .. 1 natural .. 2 squally; scales turbulence and seeded fronts
 *   fronts       'seeded' (default) or a list `[{ at, strength, duration }]`: arrival time of
 *                the peak at the origin in seconds, peak rise as a share of the mean speed,
 *                and length in seconds
 *   seed
 */
export function createWindField(opts = {}) {
  const fn = 'createWindField';
  const o = opts || {};
  const speed = o.speed !== undefined ? finite(o.speed, 'speed', fn, 0, 40) : 0.836 * finite(o.beaufort ?? 2, 'beaufort', fn, 0, 8) ** 1.5;
  const toward = finite(o.toward ?? 58, 'toward', fn, -720, 720);
  const z0 = typeof o.roughness === 'string' ? TERRAIN_ROUGHNESS[o.roughness] : (o.roughness ?? TERRAIN_ROUGHNESS.grass);
  finite(z0, 'roughness', fn, 1e-5, 2);
  const gustiness = finite(o.gustiness ?? 1, 'gustiness', fn, 0, 2);
  const seed = finite(o.seed ?? 1, 'seed', fn) | 0;
  const authored = Array.isArray(o.fronts) ? o.fronts.map((f) => ({
    at: finite(f.at, 'front.at', fn),
    strength: finite(f.strength ?? 0.6, 'front.strength', fn, 0, 3),
    duration: finite(f.duration ?? 4, 'front.duration', fn, 0.4, 60),
  })) : null;
  if (o.fronts !== undefined && !authored && o.fronts !== 'seeded') throw new RangeError(`${fn}: fronts must be 'seeded' or a list`);

  const wx = Math.sin(toward * DEG);
  const wz = Math.cos(toward * DEG);
  // Surface-layer turbulence: sigma = 2.5 u*, so its intensity at 10 m is 1 / ln(10 / z0).
  const sigma = (gustiness * speed) / Math.log(REFERENCE_HEIGHT / z0);
  const carrier = Math.max(speed, 0.05);

  const omega = new Float64Array(COMPONENTS);
  const amp = new Float64Array(COMPONENTS);
  const phase = new Float64Array(COMPONENTS);
  const phaseV = new Float64Array(COMPONENTS);
  const slant = new Float64Array(COMPONENTS);
  let power = 0;
  for (let i = 0; i < COMPONENTS; i++) {
    const u = (i + 0.2 + 0.6 * hash2(i, 3, seed)) / COMPONENTS;
    const f = REDUCED_MIN * (REDUCED_MAX / REDUCED_MIN) ** u;
    omega[i] = (TAU * f * speed) / REFERENCE_HEIGHT;
    amp[i] = Math.sqrt(gustSpectrumShape(f));
    power += 0.5 * amp[i] * amp[i];
    phase[i] = TAU * hash2(i, 7, seed);
    phaseV[i] = TAU * hash2(i, 11, seed);
    slant[i] = 0.7 * (hash2(i, 13, seed) - 0.5);
  }
  for (let i = 0; i < COMPONENTS; i++) amp[i] *= sigma / Math.sqrt(power);

  const front = { at: 0, strength: 0, duration: 1 };
  // Fills `front` with the pulse of a seeded cell.
  function seeded(cell) {
    front.at = (cell + 0.25 + 0.5 * hash2(cell, 17, seed)) * FRONT_CELL;
    front.strength = gustiness * (0.35 + 0.4 * hash2(cell, 19, seed));
    front.duration = 3.2 + 2.4 * hash2(cell, 23, seed);
    return front;
  }

  // Sums `kernel(q, front)` over the fronts that matter at retarded time `q`.
  function overFronts(q, reach, wn, zeta) {
    let sum = 0;
    if (speed <= 0) return 0;
    const n0 = authored ? 0 : Math.floor((q - reach) / FRONT_CELL) - 1;
    const n1 = authored ? authored.length - 1 : Math.floor(q / FRONT_CELL) + 1;
    for (let n = n0; n <= n1; n++) {
      const f = authored ? authored[n] : seeded(n);
      const s = q - (f.at - 0.5 * f.duration);
      if (s <= 0 || s > f.duration + reach) continue;
      if (wn === 0) sum += f.strength * pulse(s / f.duration);
      else {
        const w = TAU / f.duration;
        sum += f.strength * (raisedCosineResponse(s, w, wn, zeta) - raisedCosineResponse(s - f.duration, w, wn, zeta));
      }
    }
    return sum;
  }

  const field = {
    isWindField: true,
    speed, toward, roughness: z0, gustiness, seed,
    /** Speed at which gusts and turbulence cross the scene. */
    frontSpeed: carrier,

    mean: (y) => speed * windProfile(y, z0),

    heading(_t, out = [0, 0, 0]) {
      out[0] = wx;
      out[1] = 0;
      out[2] = wz;
      return out;
    },

    /** Wind velocity at a point; `gust` is the fluctuation over the mean, `front` 0..1+. */
    sample(x, y, z, t, out = createWindSample()) {
      const s = x * wx + z * wz;
      const c = -x * wz + z * wx;
      const q = t - s / carrier;
      let u = 0;
      let v = 0;
      for (let i = 0; i < COMPONENTS; i++) {
        const a = omega[i] * q + (omega[i] / carrier) * slant[i] * c;
        u += amp[i] * Math.sin(a + phase[i]);
        v += amp[i] * Math.sin(1.13 * a + phaseV[i]);
      }
      const p = windProfile(y, z0);
      const near = Math.sqrt(p);
      const surge = overFronts(q, 0, 0, 0);
      const along = Math.max(0, speed * p * (1 + surge) + u * near);
      const across = 0.6 * v * near;
      out.along = along;
      out.across = across;
      out.x = along * wx - across * wz;
      out.y = 0;
      out.z = along * wz + across * wx;
      out.speed = Math.hypot(along, across);
      out.gust = speed * p > 1e-6 ? along / (speed * p) - 1 : 0;
      out.front = surge;
      return out;
    },

    /**
     * Velocity fluctuation along the wind in m/s as felt by an object that can only follow
     * it as a damped oscillator of natural frequency `f0` (Hz) and damping ratio `zeta`.
     */
    respond(x, y, z, t, f0, zeta = 0.08) {
      if (speed <= 0) return 0;
      const wn = TAU * Math.max(0.02, f0);
      const d = clamp(zeta, 0.005, 0.95);
      const s = x * wx + z * wz;
      const c = -x * wz + z * wx;
      const q = t - s / carrier;
      let sum = 0;
      for (let i = 0; i < COMPONENTS; i++) {
        const r = omega[i] / wn;
        const re = 1 - r * r;
        const im = 2 * d * r;
        const gain = 1 / Math.sqrt(re * re + im * im);
        const lag = Math.atan2(im, re);
        sum += amp[i] * gain * Math.sin(omega[i] * q + (omega[i] / carrier) * slant[i] * c + phase[i] - lag);
      }
      const p = windProfile(y, z0);
      const memory = Math.min(40, 5 / (d * wn));
      return sum * Math.sqrt(p) + speed * p * overFronts(q, memory, wn, d);
    },

    /** Time at which air that crosses the origin at `t` reaches a point. */
    arrival: (x, z, t = 0) => t + (x * wx + z * wz) / carrier,

    /** Gust fronts whose peak passes the origin in [t0, t1). */
    fronts(t0, t1) {
      const out = [];
      if (speed <= 0) return out;
      const push = (f) => {
        if (f.at >= t0 && f.at < t1 && f.strength > 0) {
          out.push({ time: f.at, onset: f.at - 0.5 * f.duration, duration: f.duration, strength: f.strength, peakSpeed: speed * (1 + f.strength) });
        }
      };
      if (authored) authored.forEach(push);
      else for (let n = Math.floor(t0 / FRONT_CELL) - 1; n <= Math.floor(t1 / FRONT_CELL) + 1; n++) push(seeded(n));
      return out.sort((a, b) => a.time - b.time);
    },
  };
  return Object.freeze(field);
}

/**
 * Joins fields along a timeline: `[{ at, glide, field }]`, each taking over from the one
 * before during `glide` seconds from `at`. Velocities blend, so no phase ever jumps.
 */
export function createWindTimeline(entries) {
  const fn = 'createWindTimeline';
  if (!Array.isArray(entries) || !entries.length || entries.some((e) => !e?.field?.isWindField)) {
    throw new RangeError(`${fn}: expected a non-empty list of { at, glide, field }`);
  }
  const list = entries.map((e, i) => ({
    at: finite(e.at ?? 0, 'at', fn), glide: finite(e.glide ?? 0, 'glide', fn, 0), field: e.field, order: i,
  })).sort((a, b) => a.at - b.at || a.order - b.order);
  if (list.length === 1) return list[0].field;

  const span = { a: list[0].field, b: list[0].field, w: 0 };
  function locate(t) {
    let i = 0;
    while (i + 1 < list.length && t >= list[i + 1].at) i++;
    const e = list[i];
    span.b = e.field;
    span.a = i > 0 ? list[i - 1].field : e.field;
    const u = e.glide > 0 && i > 0 ? clamp((t - e.at) / e.glide, 0, 1) : 1;
    span.w = u * u * u * (u * (u * 6 - 15) + 10);
    return span;
  }
  const other = createWindSample();
  const dir = [0, 0, 0];
  const mix = (a, b, w) => a + (b - a) * w;
  return Object.freeze({
    isWindField: true,
    entries: list,
    get speed() {
      return list[list.length - 1].field.speed;
    },
    get toward() {
      return list[list.length - 1].field.toward;
    },
    get roughness() {
      return list[list.length - 1].field.roughness;
    },
    get frontSpeed() {
      return list[list.length - 1].field.frontSpeed;
    },
    mean(y, t = 0) {
      const { a, b, w } = locate(t);
      return mix(a.mean(y, t), b.mean(y, t), w);
    },
    heading(t = 0, out = [0, 0, 0]) {
      const { a, b, w } = locate(t);
      a.heading(t, dir);
      const ax = dir[0] * a.speed * (1 - w);
      const az = dir[2] * a.speed * (1 - w);
      b.heading(t, dir);
      const x = ax + dir[0] * b.speed * w;
      const z = az + dir[2] * b.speed * w;
      const len = Math.hypot(x, z);
      out[0] = len > 1e-6 ? x / len : dir[0];
      out[1] = 0;
      out[2] = len > 1e-6 ? z / len : dir[2];
      return out;
    },
    sample(x, y, z, t, out = createWindSample()) {
      const { a, b, w } = locate(t);
      if (w >= 1 || a === b) return b.sample(x, y, z, t, out);
      a.sample(x, y, z, t, other);
      b.sample(x, y, z, t, out);
      for (const k of ['x', 'y', 'z', 'along', 'across', 'gust', 'front']) out[k] = mix(other[k], out[k], w);
      out.speed = Math.hypot(out.x, out.z);
      return out;
    },
    respond(x, y, z, t, f0, zeta) {
      const { a, b, w } = locate(t);
      if (w >= 1 || a === b) return b.respond(x, y, z, t, f0, zeta);
      return mix(a.respond(x, y, z, t, f0, zeta), b.respond(x, y, z, t, f0, zeta), w);
    },
    arrival(x, z, t = 0) {
      const { a, b, w } = locate(t);
      return (w < 0.5 ? a : b).arrival(x, z, t);
    },
    fronts(t0, t1) {
      const out = [];
      for (let i = 0; i < list.length; i++) {
        const from = i === 0 ? -Infinity : list[i].at;
        const to = i + 1 < list.length ? list[i + 1].at : Infinity;
        const lo = Math.max(t0, from);
        const hi = Math.min(t1, to);
        if (hi > lo) out.push(...list[i].field.fronts(lo, hi));
      }
      return out;
    },
  });
}

/**
 * Distance the air travels between two times, for anything carried by it. Air speed at a
 * fixed height is integrated on an absolute time grid with a three-point Gauss rule, and
 * looked up with a cubic that matches both distance and velocity. The grid never moves with
 * the frame, so a particle's path is the same whichever frame asks.
 *
 *   table.load(t, x, z)   prepares [t - back, t + ahead] for air passing the point (x, z)
 *   table.between(a, b, out)   writes the [x, z] displacement of the air passing that point
 *                              from time a to time b
 *   table.leaving(a, b, out)   the same for something that left the point at `a`
 *   table.arriving(a, b, out)  the same for something that gets there at `b`
 *
 * Gusts move at the wind's own speed, so whatever drifts keeps nearly in step with the gust
 * around it and meets the change of wind stretched out in time. The last two allow for that.
 */
export function createDriftTable(field, { height = 2.5, back = 0, ahead = 8, step = 0.25, x: x0 = 0, z: z0 = 0 } = {}) {
  const fn = 'createDriftTable';
  if (!field?.isWindField) throw new RangeError(`${fn}: expected a wind field`);
  finite(step, 'step', fn, 0.02, 2);
  const count = Math.ceil((back + ahead) / step) + 4;
  const px = new Float64Array(count);
  const pz = new Float64Array(count);
  const vx = new Float64Array(count);
  const vz = new Float64Array(count);
  const w = createWindSample();
  const G = Math.sqrt(0.6) * 0.5;
  let first = 0;
  let loaded = NaN;
  let atX = NaN;
  let atZ = NaN;
  let free = 0; // speed at which gusts travel
  let usual = 1; // share of it by which they outrun what drifts in the mean wind

  function load(t, x = x0, z = z0) {
    free = field.mean(REFERENCE_HEIGHT, t);
    usual = free > 1e-6 ? Math.max(0.05, 1 - field.mean(height, t) / free) : 1;
    const base = Math.floor((t - back) / step) - 1;
    if (base === loaded && x === atX && z === atZ) return table;
    loaded = base;
    atX = x;
    atZ = z;
    first = base;
    let sx = 0;
    let sz = 0;
    for (let i = 0; i < count; i++) {
      const t0 = (base + i) * step;
      field.sample(x, height, z, t0, w);
      px[i] = sx;
      pz[i] = sz;
      vx[i] = w.x;
      vz[i] = w.z;
      let ix = 0;
      let iz = 0;
      for (let k = -1; k <= 1; k++) {
        field.sample(x, height, z, t0 + step * (0.5 + k * G), w);
        const g = k === 0 ? 8 / 18 : 5 / 18;
        ix += g * w.x;
        iz += g * w.z;
      }
      sx += ix * step;
      sz += iz * step;
    }
    return table;
  }
  function hermite(p, v, t) {
    const f = clamp(t / step - first, 0, count - 1.000001);
    const i = Math.floor(f);
    const u = f - i;
    const u2 = u * u;
    const u3 = u2 * u;
    return (
      (2 * u3 - 3 * u2 + 1) * p[i] + (u3 - 2 * u2 + u) * step * v[i] + (3 * u2 - 2 * u3) * p[i + 1] + (u3 - u2) * step * v[i + 1]
    );
  }
  const table = {
    load,
    between(a, b, out) {
      out[0] = hermite(px, vx, b) - hermite(px, vx, a);
      out[1] = hermite(pz, vz, b) - hermite(pz, vz, a);
      return out;
    },
    leaving: (a, b, out) => ride(a, b - a, out),
    arriving(a, b, out) {
      ride(b, a - b, out);
      out[0] = -out[0];
      out[1] = -out[1];
      return out;
    },
  };
  // Drift over `span` seconds (either way) of what is at the table's place at time `at`. The
  // second pass uses the speed found by the first, which a gust raises above the mean.
  function ride(at, span, out) {
    let lag = usual;
    for (let pass = 0; pass < 2; pass++) {
      table.between(at, at + span * lag, out);
      out[0] /= lag;
      out[1] /= lag;
      if (pass || !(free > 1e-6) || Math.abs(span) < 1e-6) break;
      lag = clamp(1 - Math.hypot(out[0], out[1]) / Math.abs(span) / free, 0.12, 1);
    }
    return out;
  }
  return table;
}

/**
 * Drift of the air across a whole set: a row of drift tables along the wind, so a gust carries
 * the rain or snow it has reached and leaves the rest alone until it arrives. `shift` is the
 * longest time in seconds a gust may need between a table and the thing that reads it.
 *
 *   row.load(t)   prepares the row for the field's heading at `t`
 *   row.arriving(x, z, a, b, out)   drift `[x, z]` from time a to b of what reaches (x, z) at b
 */
export function createDriftRow(field, { x = 0, z = 0, reach = 5, count = 5, height = 2.5, back = 0, ahead = 8, step = 0.25, shift = 2.5 } = {}) {
  if (!Number.isInteger(count) || count < 2 || count > 16 || !(reach > 0)) throw new RangeError('createDriftRow: needs 2 to 16 tables and a positive reach');
  const tables = Array.from({ length: count }, () => createDriftTable(field, { height, back: back + shift, ahead: ahead + shift, step }));
  const gap = (2 * reach) / (count - 1);
  const h = [0, 0, 0];
  let pace = 0; // seconds a gust needs per metre
  const other = [0, 0];
  const row = {
    load(t) {
      field.heading(t, h);
      pace = 1 / Math.max(0.05, field.mean(REFERENCE_HEIGHT, t));
      for (let i = 0; i < count; i++) {
        const s = ((i / (count - 1)) * 2 - 1) * reach;
        tables[i].load(t, x + h[0] * s, z + h[2] * s);
      }
      return row;
    },
    arriving(px, pz, a, b, out) {
      const at = (((px - x) * h[0] + (pz - z) * h[2]) / reach + 1) * 0.5 * (count - 1);
      const i = clamp(Math.floor(at), 0, count - 2);
      const u = clamp(at - i, 0, 1);
      // Each neighbour is read at the moment the same air passes it, also from beyond the row.
      const early = clamp((at - i) * gap * pace, -shift, shift);
      const late = clamp((i + 1 - at) * gap * pace, -shift, shift);
      tables[i].arriving(a - early, b - early, out);
      tables[i + 1].arriving(a + late, b + late, other);
      out[0] += (other[0] - out[0]) * u;
      out[1] += (other[1] - out[1]) * u;
      return out;
    },
  };
  return row;
}

/**
 * Any wind input as `(x, y, z, t, out) => out` with `out` as `[x, y, z]` in m/s: takes a wind
 * field, a function of that form, or null. Objects that bend in moving air read it.
 */
export function airVelocity(wind) {
  if (!wind) return null;
  if (typeof wind === 'function') return wind;
  if (!wind.isWindField) throw new RangeError('airVelocity: expected a wind field or a function');
  const s = createWindSample();
  return (x, y, z, t, out) => {
    wind.sample(x, y, z, t, s);
    out[0] = s.x;
    out[1] = s.y;
    out[2] = s.z;
    return out;
  };
}

/**
 * Draught on a small flame for `evalFlicker`: how disturbed it burns, how far it leans, and
 * how close it is to going out. The lean compares the wind with the flame's own rise,
 * 1.9 Q^(1/5) m/s for Q in kW (McCaffrey scaling, unverified here). Without a `field`, `x` and
 * `z` are the air velocity itself in m/s.
 */
export function flameDraught(field, x, y, z, t, { heatReleaseKw = 0.08, shelter = 0, blowout = 3.2 } = {}, out = null) {
  const res = out || { draught: 0, leanX: 0, leanZ: 0, gutter: 0, speed: 0 };
  if (field) field.sample(x, y, z, t, _draught);
  else {
    _draught.x = x;
    _draught.z = z;
  }
  const open = 1 - clamp(shelter, 0, 1);
  const vx = _draught.x * open;
  const vz = _draught.z * open;
  const speed = Math.hypot(vx, vz);
  const rise = 1.9 * Math.max(1e-3, heatReleaseKw) ** 0.2;
  const rawTilt = Math.atan(speed / rise);
  const tilt = rawTilt <= 1 ? rawTilt : 1 + 0.25 * Math.tanh((rawTilt - 1) / 0.25);
  res.speed = speed;
  res.draught = Math.min(2, 1.6 * (speed / rise));
  // Mesh rotations: +x tips the flame toward +z, -z tips it toward +x.
  res.leanX = speed > 1e-9 ? (tilt * vz) / speed : 0;
  res.leanZ = speed > 1e-9 ? (-tilt * vx) / speed : 0;
  const g = clamp((speed - 0.45 * blowout) / (0.55 * blowout), 0, 1);
  res.gutter = g * g * (3 - 2 * g);
  return res;
}
const _draught = createWindSample();

/** Feeds a tagged emitter's flicker from the wind at its anchor. Call before `pool.update`. */
export function applyDraught(emitter, field, t, opts = undefined) {
  if (!emitter?.anchor?.isObject3D || !emitter.flicker) throw new RangeError('applyDraught: expected a tagged emitter');
  const e = emitter.anchor.matrixWorld.elements;
  const d = flameDraught(field, e[12], e[13], e[14], t, opts, _applied);
  emitter.flicker.draught = d.draught;
  emitter.flicker.windLeanX = d.leanX;
  emitter.flicker.windLeanZ = d.leanZ;
  emitter.flicker.gutter = d.gutter;
  return d;
}
const _applied = { draught: 0, leanX: 0, leanZ: 0, gutter: 0, speed: 0 };
