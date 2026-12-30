/**
 * NEngine Weather Director: One Description, Consistent Conditions Everywhere
 *
 * A timeline of plain weather descriptions becomes one frame-pure state: the wind field,
 * rain and snow rates, fog, cloud, daylight, lightning, and how wet, snowy, or dusty the
 * ground has become. Every element reads the same state, so rain slant, smoke lean, cloud
 * motion, and tree sway cannot disagree, and clouds are never clear while it pours.
 *
 * Slow quantities that depend on history (wetness, puddles, snow depth, cloud travel) are
 * integrated once, at creation, on a fixed grid. Any frame then reads the same value in any
 * order.
 *
 * `exportWeatherTrack` writes a plain, frame-indexed list for other tools, such as a sound
 * pipeline: wind and rain levels, gust arrivals, thunder times, and fire crackle. The engine
 * itself makes no sound.
 */

import * as T from './three.js';
import { clamp, hash2 } from './math.js';
import { evalSolarPosition } from './daylight.js';
import { linearLuminance, peakNormalize } from './light_color.js';
import { beaufortForce, createWindField, createWindSample, createWindTimeline } from '../kinematics/wind_field.js';
import { dustTransport } from '../kinematics/fallout.js';
import { crackleLevel, firePops } from '../kinematics/fire_plume.js';

export const SPEED_OF_SOUND = 343;
export const WEATHER_TRACK_SCHEMA = 'nengine.weather-track/1';

const smooth = (a, b, x) => {
  const u = clamp((x - a) / (b - a));
  return u * u * (3 - 2 * u);
};

/**
 * Fields of a weather description, with their defaults.
 *
 *   wind        mean speed at 10 m, m/s          toward      heading the air moves to, degrees
 *   gustiness   0 steady .. 1 natural .. 2        roughness   metres or a terrain key
 *   fronts      'seeded' or `[{ at, strength, duration }]`
 *   rain        rate, mm/h                        snow        0..1, 1 is about 5 cm of depth per hour
 *   snowType    'aggregate' | 'dendrite' | 'graupel'
 *   visibility  metres, Infinity when clear       fogBanks    0..1 drifting ground fog
 *   temperature degrees C                         cloud       0 clear .. 1 overcast
 *   storm       lightning flashes per minute
 */
export const WEATHER_FIELDS = Object.freeze({
  wind: 2, toward: 58, gustiness: 1, roughness: 'grass', fronts: 'seeded', rain: 0, snow: 0, snowType: 'aggregate',
  visibility: Infinity, fogBanks: 0, temperature: 15, cloud: 0.2, storm: 0,
});

const preset = (label, o) => Object.freeze({ label, ...o });
export const WEATHER_PRESETS = Object.freeze({
  clear: preset('Clear', { wind: 1.5, cloud: 0.05 }),
  fair: preset('Fair', { wind: 3, cloud: 0.3 }),
  breezy: preset('Breezy', { wind: 7, cloud: 0.35 }),
  overcast: preset('Overcast', { wind: 3, cloud: 1 }),
  drizzle: preset('Drizzle', { wind: 2, rain: 0.6, cloud: 1, visibility: 5000, temperature: 11 }),
  steady_rain: preset('Steady rain', { wind: 4, rain: 6, cloud: 1, visibility: 3500, temperature: 12 }),
  downpour: preset('Downpour', { wind: 7, gustiness: 1.3, rain: 45, cloud: 1, visibility: 1200, temperature: 16 }),
  thunderstorm: preset('Thunderstorm', { wind: 9, gustiness: 1.5, rain: 30, cloud: 1, visibility: 1800, temperature: 18, storm: 8 }),
  light_snow: preset('Light snow', { wind: 1.4, snow: 0.35, snowType: 'dendrite', cloud: 1, visibility: 2500, temperature: -2 }),
  snowfall: preset('Snowfall', { wind: 2.4, snow: 1, cloud: 1, visibility: 900, temperature: -3 }),
  dawn_fog: preset('Dawn fog', { wind: 0.7, gustiness: 0.6, visibility: 260, fogBanks: 1, cloud: 0.15, temperature: 5 }),
  dust_wind: preset('Dust wind', { wind: 10, gustiness: 1.2, cloud: 0.15, visibility: 6000, temperature: 28, roughness: 0.01 }),
});

function describe(entry, previous, fn) {
  const base = entry.preset === undefined ? previous : WEATHER_PRESETS[entry.preset];
  if (!base) throw new RangeError(`${fn}: unknown preset "${String(entry.preset)}" (expected ${Object.keys(WEATHER_PRESETS).join(', ')})`);
  const s = { ...WEATHER_FIELDS, ...(entry.preset === undefined ? previous : {}), ...base };
  for (const k of Object.keys(entry)) {
    if (k === 'at' || k === 'glide' || k === 'preset') continue;
    if (!Object.hasOwn(WEATHER_FIELDS, k)) throw new RangeError(`${fn}: unknown field "${k}" (expected ${Object.keys(WEATHER_FIELDS).join(', ')})`);
    s[k] = entry[k];
  }
  delete s.label;
  const range = (k, lo, hi) => {
    if (typeof s[k] !== 'number' || Number.isNaN(s[k]) || s[k] < lo || s[k] > hi) throw new RangeError(`${fn}: ${k} must be within [${lo}, ${hi}] (got ${String(s[k])})`);
  };
  range('wind', 0, 40);
  range('toward', -720, 720);
  range('gustiness', 0, 2);
  range('rain', 0, 200);
  range('snow', 0, 1);
  range('visibility', 10, Infinity);
  range('fogBanks', 0, 1);
  range('temperature', -40, 50);
  range('cloud', 0, 1);
  range('storm', 0, 30);
  if (s.snow > 0 && s.temperature > 3) throw new RangeError(`${fn}: snow needs a temperature of 3 degrees C or less (got ${s.temperature})`);
  if (s.rain > 0 && s.temperature < -1) throw new RangeError(`${fn}: rain needs a temperature of -1 degrees C or more (got ${s.temperature})`);
  // Precipitation implies a closed cloud deck; the description cannot contradict itself.
  s.cloud = Math.max(s.cloud, smooth(0.05, 1.2, s.rain), smooth(0.02, 0.3, s.snow), s.storm > 0 ? 1 : 0);
  return s;
}

export function createWeatherState() {
  return {
    t: 0, windSpeed: 0, windToward: 0, beaufort: 0, rain: 0, snow: 0, snowType: 'aggregate', visibility: Infinity, fogBanks: 0, temperature: 15, cloud: 0, storm: 0,
    wetness: 0, puddles: 0, snowDepth: 0, dust: 0, hour: 12, sunElevation: 45, sunAzimuth: 0, flash: 0, flashAzimuth: 0,
  };
}

const STEP = 0.5;

/**
 * Builds the weather for a scene.
 *
 *   timeline   `[{ at, glide, preset, ...fields }]` in seconds; or one description
 *   site       `{ latitude, dayOfYear, hour, hoursPerSecond, northAzimuth }` drives the sun,
 *              or fixed `{ sunElevation, sunAzimuth, moonElevation, moonAzimuth, moonPhase }`
 *   duration   seconds covered by the slow quantities (default 120)
 *   pace       how much faster than nature the ground wets, dries, and gathers snow
 *              (default 20, a stated stylisation; 1 is real time)
 *   start      `{ wetness, puddles, snowDepth }` at t = 0; by default the ground already
 *              matches the first entry
 *   strikes    authored lightning `[{ t, distance, azimuth, strokes, seed }]`, replacing the
 *              seeded ones
 */
export function createWeather(opts = {}) {
  const fn = 'createWeather';
  const { timeline = null, site = {}, duration = 120, pace = 20, start = null, strikes = null, seed = 1 } = opts;
  if (!(duration > 0 && duration <= 7200)) throw new RangeError(`${fn}: duration must be within (0, 7200] seconds`);
  if (!(pace > 0)) throw new RangeError(`${fn}: pace must be positive`);
  const raw = Array.isArray(timeline) ? timeline : [timeline || {}];
  if (!raw.length) throw new RangeError(`${fn}: timeline must not be empty`);
  const list = [];
  raw.map((e, order) => ({ e, order })).sort((a, b) => (a.e.at ?? 0) - (b.e.at ?? 0) || a.order - b.order).forEach(({ e }, i) => {
    const at = i === 0 ? Math.min(0, e.at ?? 0) : e.at;
    if (!Number.isFinite(at) || !((e.glide ?? 0) >= 0)) throw new RangeError(`${fn}: each entry needs a finite at and glide >= 0`);
    list.push({ at, glide: e.glide ?? (i === 0 ? 0 : 6), state: describe(e, list.length ? list[list.length - 1].state : WEATHER_FIELDS, fn) });
  });
  const fields = list.map(({ at, glide, state }, i) => ({
    at, glide, field: createWindField({ speed: state.wind, toward: state.toward, gustiness: state.gustiness, roughness: state.roughness, fronts: state.fronts, seed: seed + 31 * i }),
  }));
  const wind = createWindTimeline(fields);

  const NUMERIC = ['rain', 'snow', 'fogBanks', 'temperature', 'cloud', 'storm'];
  const span = { a: null, b: null, w: 1 };
  function locate(t) {
    let i = 0;
    while (i + 1 < list.length && t >= list[i + 1].at) i++;
    span.b = list[i].state;
    span.a = i > 0 ? list[i - 1].state : span.b;
    span.w = i > 0 && list[i].glide > 0 ? smooth(0, 1, (t - list[i].at) / list[i].glide) : 1;
    return span;
  }
  const mixNumber = (key, t) => {
    const { a, b, w } = locate(t);
    return a[key] + (b[key] - a[key]) * w;
  };

  // ── Slow quantities on a fixed grid ─────────────────────────────────────────
  const count = Math.ceil(duration / STEP) + 2;
  const wet = new Float64Array(count);
  const pool = new Float64Array(count);
  const deep = new Float64Array(count);
  const driftX = new Float64Array(count);
  const driftZ = new Float64Array(count);
  const first = list[0].state;
  wet[0] = start?.wetness ?? smooth(0.05, 1.5, first.rain);
  pool[0] = start?.puddles ?? smooth(0.5, 6, first.rain);
  deep[0] = start?.snowDepth ?? 0;
  const dir = [0, 0, 0];
  // About 0.3 mm of water wets a paved surface; it dries in roughly an hour of breeze.
  const dryingRate = (t, warm) => (0.7 + 0.18 * wind.mean(2, t)) * clamp((warm + 5) / 25, 0.15, 1.6);
  const dampen = (value, dt, rain, drying) =>
    clamp(value + dt * ((rain / 0.3) * (1 - value) - (rain > 0.05 ? 0 : drying)));
  for (let i = 1; i < count; i++) {
    const t = (i - 0.5) * STEP;
    const rain = mixNumber('rain', t);
    const warm = mixNumber('temperature', t);
    const dt = (STEP * pace) / 3600;
    const drying = dryingRate(t, warm);
    wet[i] = dampen(wet[i - 1], dt, rain, drying);
    pool[i] = clamp(pool[i - 1] + dt * (wet[i] > 0.6 ? (rain / 3.2) * (1 - pool[i - 1]) : 0) - dt * (rain > 0.3 ? 0 : 0.35 * drying));
    const melt = Math.max(0, warm - 0.5) * 0.004;
    deep[i] = Math.max(0, deep[i - 1] + dt * (0.05 * mixNumber('snow', t) - melt - 0.01 * rain * (warm > 0 ? 1 : 0)));
    wind.heading(t, dir);
    const aloft = 1.6 * wind.mean(10, t);
    driftX[i] = driftX[i - 1] + STEP * aloft * dir[0];
    driftZ[i] = driftZ[i - 1] + STEP * aloft * dir[2];
  }
  const read = (table, t) => {
    const f = clamp(t / STEP, 0, count - 1.000001);
    const i = Math.floor(f);
    const u = f - i;
    // Catmull-Rom keeps slow changes smooth between grid points.
    const p0 = table[Math.max(0, i - 1)];
    const p1 = table[i];
    const p2 = table[i + 1];
    const p3 = table[Math.min(count - 1, i + 2)];
    return p1 + 0.5 * u * (p2 - p0 + u * (2 * p0 - 5 * p1 + 4 * p2 - p3 + u * (3 * (p1 - p2) + p3 - p0)));
  };

  // ── Lightning ───────────────────────────────────────────────────────────────
  // Up to 12 flashes a minute fall in 5 s cells. Busier storms need shorter cells, and then only
  // single strokes, so that no second ever holds more than three flashes.
  const busiest = Math.max(...list.map((e) => e.state.storm));
  const CELL = busiest > 12 ? 48 / busiest : 5;
  const bolts = strikes
    ? strikes.map((s, i) => createStrike({ seed: seed + 101 * i, ...s }))
    : seededStrikes();
  function seededStrikes() {
    const out = [];
    for (let n = 0; n * CELL < duration; n++) {
      const chance = (mixNumber('storm', (n + 0.5) * CELL) / 60) * CELL;
      if (hash2(n, 3, seed) >= chance) continue;
      out.push(createStrike({ t: (n + 0.15 + 0.5 * hash2(n, 5, seed)) * CELL, distance: 600 + 5200 * hash2(n, 7, seed) ** 1.4, azimuth: 360 * hash2(n, 11, seed) - 180, ...(busiest > 12 ? { strokes: 1 } : {}), seed: seed * 53 + n }));
    }
    return out;
  }

  const solar = { elevation: 0, azimuth: 0, declination: 0 };
  function at(t, out = createWeatherState()) {
    if (!Number.isFinite(t)) throw new RangeError(`${fn}.at: t must be finite`);
    out.t = t;
    for (const k of NUMERIC) out[k] = mixNumber(k, t);
    const { a, b, w } = locate(t);
    // Visibility blends as extinction, so thin fog clears evenly.
    const beta = (v) => (v === Infinity ? 0 : 1 / v);
    const mixed = beta(a.visibility) + (beta(b.visibility) - beta(a.visibility)) * w;
    out.visibility = mixed > 0 ? 1 / mixed : Infinity;
    out.snowType = (w < 0.5 ? a : b).snowType;
    out.windSpeed = wind.mean(10, t);
    wind.heading(t, dir);
    out.windToward = (Math.atan2(dir[0], dir[2]) * 180) / Math.PI;
    out.beaufort = beaufortForce(out.windSpeed);
    out.wetness = clamp(read(wet, t));
    out.puddles = clamp(read(pool, t));
    out.snowDepth = Math.max(0, read(deep, t));
    out.dust = dustTransport(out.windSpeed) * (1 - out.wetness);
    out.hour = (((site.hour ?? 12) + (site.hoursPerSecond ?? 0) * t) % 24 + 24) % 24;
    if (site.sunElevation !== undefined) {
      out.sunElevation = site.sunElevation;
      out.sunAzimuth = site.sunAzimuth ?? 0;
    } else {
      evalSolarPosition({ latitude: site.latitude ?? 45, dayOfYear: site.dayOfYear ?? 100, solarHour: out.hour, northAzimuth: site.northAzimuth ?? 180 }, solar);
      out.sunElevation = solar.elevation;
      out.sunAzimuth = solar.azimuth;
    }
    out.flash = 0;
    for (const s of bolts) {
      const f = evalFlash(t, s);
      if (f > out.flash) {
        out.flash = f;
        out.flashAzimuth = s.azimuth;
      }
    }
    return out;
  }

  const scratch = createWeatherState();
  return Object.freeze({
    isWeather: true,
    wind,
    timeline: list,
    strikes: bolts,
    duration,
    pace,
    seed,
    at,
    /** Bake one moving object's rain exposure (0..1) into a seekable wetness curve. */
    wetnessAlong(exposure, initial = 0) {
      if (typeof exposure !== 'function' || !(Number.isFinite(initial) && initial >= 0 && initial <= 1))
        throw new RangeError('wetnessAlong: expected an exposure function and initial wetness in [0, 1]');
      // A small load can cross the strip between awnings in less than one weather step.
      const n = Math.ceil(duration * 60), step = duration / n;
      const values = new Float64Array(n + 1);
      values[0] = initial;
      for (let i = 1; i <= n; i++) {
        const t = (i - 0.5) * step;
        const open = exposure(t);
        if (!Number.isFinite(open) || open < 0 || open > 1) throw new RangeError('wetnessAlong: exposure must be in [0, 1]');
        values[i] = dampen(values[i - 1], step * pace / 3600, open * mixNumber('rain', t), dryingRate(t, mixNumber('temperature', t)));
      }
      return t => {
        if (!Number.isFinite(t)) throw new RangeError('wetnessAlong: expected finite time');
        const f = clamp(t / step, 0, n), i = Math.min(n - 1, Math.floor(f));
        return values[i] + (f - i) * (values[i + 1] - values[i]);
      };
    },
    /** Options for `evalDaylight` at time `t`. */
    daylight(t) {
      at(t, scratch);
      return {
        sunElevation: scratch.sunElevation, sunAzimuth: scratch.sunAzimuth, cloud: scratch.cloud, clarity: 1 - scratch.cloud,
        moonElevation: site.moonElevation ?? -90, moonAzimuth: site.moonAzimuth ?? scratch.sunAzimuth + 180, moonPhase: site.moonPhase ?? 1, nightBlue: site.nightBlue ?? 0.8,
      };
    },
    /**
     * Cloud offset for the sky backdrop: travel of the air aloft over the cloud base height,
     * so low scud races and high cloud creeps.
     */
    cloudDrift(t, { base = 900 } = {}, out = [0, 0]) {
      out[0] = (-1.9 * read(driftX, t)) / base;
      out[1] = (-1.9 * read(driftZ, t)) / base;
      return out;
    },
  });
}

// ── Lightning Flash ─────────────────────────────────────────────────────────

/**
 * One cloud-to-ground flash: a few return strokes down the same channel. Real strokes last
 * under 0.1 ms and follow 40 to 50 ms apart, faster than frames can show, so each gets one
 * full frame, a short decay, and at least 90 ms before the next. No more than three strokes
 * are drawn, which keeps any one second within the three-flash limit of WCAG 2.3.1.
 */
export function createStrike({ t, distance = 2000, azimuth = 180, strokes = undefined, seed = 1 }) {
  const fn = 'createStrike';
  if (!Number.isFinite(t) || !(distance > 0) || !Number.isFinite(azimuth)) throw new RangeError(`${fn}: t, distance, and azimuth must be finite, distance positive`);
  const n = strokes ?? 1 + Math.floor(3 * hash2(seed, 3, 17));
  if (!Number.isInteger(n) || n < 1 || n > 3) throw new RangeError(`${fn}: strokes must be 1, 2, or 3 (got ${String(n)})`);
  const list = [];
  let at = 0;
  for (let i = 0; i < n; i++) {
    list.push({ at, strength: i === 0 ? 1 : 0.55 + 0.35 * hash2(seed, 5 + i, 17) });
    at += 0.09 + 0.07 * hash2(seed, 11 + i, 17);
  }
  return Object.freeze({ t, distance, azimuth, seed, strokes: Object.freeze(list), thunderAt: t + distance / SPEED_OF_SOUND });
}

/** Brightness 0..1 of a strike at time `t`: full for a frame, then gone within four. */
export function evalFlash(t, strike) {
  let level = 0;
  for (const s of strike.strokes) {
    const q = t - strike.t - s.at;
    if (q < 0 || q > 0.4) continue;
    level = Math.max(level, s.strength * (q < 1 / 60 ? 1 : Math.exp(-(q - 1 / 60) / 0.028)));
  }
  return level * Math.min(1, 1500 / strike.distance + 0.35);
}

/**
 * Lights a composed state with a flash. The bolt takes the shadow-casting key while it is
 * the brighter of the two and lifts the sky with it; without a flash the state is returned
 * untouched. `peak` is the key intensity of the nearest stroke in engine units.
 */
export function flashLighting(state, flash, { azimuth = 180, elevation = 32, peak = 5, color = [0.80, 0.88, 1.0] } = {}) {
  if (!(flash > 0.004)) return state;
  const az = (azimuth * Math.PI) / 180;
  const el = (elevation * Math.PI) / 180;
  const bolt = { color: [...color], intensity: peak * flash, dir: [Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)] };
  const key = state.dirs[0];
  const dirs = bolt.intensity * linearLuminance(bolt.color) > key.intensity * linearLuminance(key.color) ? [bolt, key] : [key, bolt];
  const lift = 0.22 * peak * flash;
  const base = state.hemi.intensity;
  const total = base + lift;
  return {
    ...state,
    dirs,
    hemi: {
      ...state.hemi,
      sky: state.hemi.sky.map((v, c) => (v * base + color[c] * lift) / total),
      ground: state.hemi.ground.map((v, c) => (v * base + 0.25 * color[c] * lift) / total),
      intensity: total,
    },
    ...(dirs[0] === bolt ? { keyShadow: { intensity: 0.92, angularSize: 0.01 } } : {}),
  };
}

/**
 * Lightning channel as a thin branching ribbon. Put it far behind the set and call
 * `api.update(flash)`; it is only visible while a stroke is lit.
 */
export function createLightningBolt(parent, { height = 9, seed = 1, width = 0.035, branches = 5, name = 'LightningBolt' } = {}) {
  if (!(height > 0) || !Number.isInteger(branches) || branches < 0 || branches > 16) throw new RangeError('createLightningBolt: height must be positive, branches an integer in [0, 16]');
  const positions = [];
  const index = [];
  // Midpoint displacement: each halving moves the point sideways by a share of the length.
  function channel(from, to, depth, salt) {
    let points = [from, to];
    let push = 0.17 * Math.hypot(to[0] - from[0], to[1] - from[1]);
    for (let d = 0; d < depth; d++) {
      const next = [points[0]];
      for (let i = 0; i + 1 < points.length; i++) {
        const a = points[i];
        const b = points[i + 1];
        const side = (hash2(i, d, seed * 7 + salt) - 0.5) * 2 * push;
        next.push([(a[0] + b[0]) / 2 + side, (a[1] + b[1]) / 2 + side * 0.18], b);
      }
      points = next;
      push *= 0.52;
    }
    return points;
  }
  function ribbon(points, w0, w1) {
    const start = positions.length / 3;
    points.forEach((p, i) => {
      const a = points[Math.max(0, i - 1)];
      const b = points[Math.min(points.length - 1, i + 1)];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const w = 0.5 * (w0 + (w1 - w0) * (i / (points.length - 1)));
      const nx = (-(b[1] - a[1]) / len) * w;
      const ny = ((b[0] - a[0]) / len) * w;
      positions.push(p[0] + nx, p[1] + ny, 0, p[0] - nx, p[1] - ny, 0);
      if (i > 0) {
        const k = start + i * 2;
        index.push(k - 2, k - 1, k, k, k - 1, k + 1);
      }
    });
  }
  const lean = (hash2(1, 1, seed) - 0.5) * 0.35 * height;
  const main = channel([lean, height], [0, 0], 6, 0);
  ribbon(main, width, width * 0.7);
  for (let i = 0; i < branches; i++) {
    const at = main[Math.floor((0.12 + 0.6 * hash2(i, 3, seed)) * (main.length - 1))];
    const side = hash2(i, 5, seed) < 0.5 ? -1 : 1;
    const len = height * (0.10 + 0.20 * hash2(i, 7, seed));
    ribbon(channel(at, [at[0] + side * len * 0.75, at[1] - len], 4, 11 + i), width * 0.5, width * 0.08);
  }
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
  geometry.setIndex(index);
  const material = new T.MeshBasicMaterial({ color: '#FFFFFF', side: T.DoubleSide, transparent: true, depthWrite: false });
  material.name = 'lightningBolt';
  const mesh = new T.Mesh(geometry, material);
  mesh.name = name;
  mesh.visible = false;
  mesh.frustumCulled = false;
  Object.assign(mesh.userData, { nxNoShadow: true, nxShadowSet: true, nxNoCollide: true, nxNoBake: true, nxAtmospheric: true, nxOpen: 'bolt' });
  if (parent) parent.add(mesh);
  mesh.userData.api = {
    update(flash) {
      mesh.visible = flash > 0.05;
      material.opacity = clamp(0.25 + flash);
      material.color.setRGB(1.6 * clamp(0.5 + flash), 1.75 * clamp(0.5 + flash), 2.0 * clamp(0.5 + flash));
    },
  };
  mesh.userData.info = { height, branches };
  return mesh;
}

// ── Shared Light Tones ──────────────────────────────────────────────────────

/**
 * Sky, sun, and lamp light in engine units for marks, water, and wet floors.
 *
 *   sky        state from `evalDaylight`; exposure from `createExposure`
 *   tone       `(color, role) => color`, usually `lighting.tone`
 *   lamps      `[{ pos, color, power }]`, power in engine candela
 *   gain       same scrim factor as the sky backdrop
 */
export function weatherTones(sky, { exposure, tone = (c) => c, lamps = [], gain = 1, flash = 0 } = {}, out = null) {
  if (!Array.isArray(sky?.sunDir) || !(exposure?.scale > 0)) throw new RangeError('weatherTones: expected a sky from evalDaylight and an exposure from createExposure');
  const res = out || { zenith: [0, 0, 0], horizon: [0, 0, 0], sun: [0, 0, 0], sunDir: [0, 1, 0], lamps: [] };
  const put = (to, raw, nits, role) => {
    const c = tone(peakNormalize(raw), role);
    const k = (nits * exposure.scale * gain) / Math.max(1e-6, linearLuminance(c));
    for (let i = 0; i < 3; i++) to[i] = c[i] * k + flash * [0.55, 0.62, 0.75][i];
  };
  put(res.zenith, sky.zenithColor, sky.zenithNits, 'fill');
  put(res.horizon, [0, 1, 2].map((i) => sky.horizonColor[i] + sky.antiHorizonColor[i]), 0.5 * (sky.horizonNits + sky.antiHorizonNits), 'fill');
  const day = sky.sunLux >= sky.moonLux;
  const lux = day ? sky.sunLux : sky.moonLux;
  put(res.sun, day ? sky.sunColor : sky.moonColor, lux / Math.PI, 'key');
  for (let i = 0; i < 3; i++) res.sunDir[i] = (day ? sky.sunDir : sky.moonDir)[i];
  res.lamps = lamps;
  return res;
}

// ── Exported Track ──────────────────────────────────────────────────────────

/**
 * Plain, JSON-safe weather track for frames [start, end).
 *
 *   {
 *     schema, fps, start, end, every, seed,
 *     states: [{ frame, windSpeed, windLocal, windToward, beaufort, rain, snow, visibility,
 *                temperature, cloud, wetness, flash, fires: [crackle, ...] }],   // every `every` frames
 *     events: [{ frame, time, type, ... }]                                       // sorted by frame
 *   }
 *
 * Event types and their extra fields:
 *   gust       duration, strength (rise over the mean), peakSpeed (m/s); time is the arrival
 *              of the peak at `listener`
 *   lightning  distance (m), azimuth (deg), strokes
 *   thunder    distance (m), delay (s after the flash), rumble (s); time is when it is heard
 *   fire_pop   fire (index), strength 0..1
 *   rain_start, rain_stop   rate (mm/h) once settled
 */
export function exportWeatherTrack(weather, { fps = 60, start = 0, end = 600, every = 6, listener = [0, 1.6, 0], fires = [] } = {}) {
  const fn = 'exportWeatherTrack';
  if (!weather?.isWeather) throw new RangeError(`${fn}: expected a weather from createWeather`);
  if (!Number.isInteger(start) || !Number.isInteger(end) || !(end > start) || !(fps > 0) || !Number.isInteger(every) || every < 1) throw new RangeError(`${fn}: start, end, and every must be integers with end > start and fps positive`);
  const r = (v, d = 3) => (Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);
  const s = createWeatherState();
  const w = createWindSample();
  const states = [];
  const events = [];
  const add = (time, type, extra) => {
    const frame = Math.round(time * fps);
    if (frame >= start && frame < end) events.push({ frame, time: r(time), type, ...extra });
  };
  let raining = null;
  for (let f = start; f < end; f++) {
    const t = f / fps;
    weather.at(t, s);
    const now = s.rain > 0.05;
    if (raining === null) raining = now;
    else if (now !== raining) {
      raining = now;
      add(t, now ? 'rain_start' : 'rain_stop', { rate: r(weather.timeline.filter((e) => e.at <= t).at(-1).state.rain, 2) });
    }
    if ((f - start) % every) continue;
    weather.wind.sample(listener[0], listener[1], listener[2], t, w);
    states.push({
      frame: f, windSpeed: r(s.windSpeed), windLocal: r(w.speed), windToward: r(s.windToward, 1), beaufort: s.beaufort, rain: r(s.rain), snow: r(s.snow), visibility: r(s.visibility, 0),
      temperature: r(s.temperature, 1), cloud: r(s.cloud), wetness: r(s.wetness), flash: r(s.flash), fires: fires.map((o) => r(crackleLevel(t, o))),
    });
  }
  const t0 = start / fps;
  const t1 = end / fps;
  // Each gust crosses the set at the speed of the wind that carries it.
  const spans = weather.wind.entries ?? [{ at: -Infinity, field: weather.wind }];
  spans.forEach(({ at, field }, i) => {
    const from = i === 0 ? -Infinity : at;
    const to = i + 1 < spans.length ? spans[i + 1].at : Infinity;
    const late = field.arrival(listener[0], listener[2], 0);
    const lo = Math.max(t0, from) - late;
    const hi = Math.min(t1, to) - late;
    if (hi > lo) for (const g of field.fronts(lo, hi)) add(g.time + late, 'gust', { duration: r(g.duration), strength: r(g.strength), peakSpeed: r(g.peakSpeed) });
  });
  for (const b of weather.strikes) {
    add(b.t, 'lightning', { distance: r(b.distance, 0), azimuth: r(b.azimuth, 1), strokes: b.strokes.length });
    add(b.thunderAt, 'thunder', { distance: r(b.distance, 0), delay: r(b.distance / SPEED_OF_SOUND), rumble: r(1.5 + Math.min(6, b.distance / 900), 1) });
  }
  fires.forEach((o, i) => {
    for (const p of firePops(t0, t1, o)) add(p.time, 'fire_pop', { fire: i, strength: r(p.strength) });
  });
  events.sort((a, b) => a.frame - b.frame || (a.type < b.type ? -1 : a.type > b.type ? 1 : 0));
  return { schema: WEATHER_TRACK_SCHEMA, fps, start, end, every, seed: weather.seed, states, events };
}
