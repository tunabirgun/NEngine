/**
 * NEngine Analytic Sun, Sky, Twilight & Moon Model (Frame-Pure, Zero-GC Evaluation)
 *
 * Illuminance: log-interpolated horizontal illuminance by solar elevation (Schlyter,
 * Radiometry and photometry in astronomy), split into a direct beam and a diffuse sky with
 * Kasten & Young (1989) air mass and band optical depths.
 *
 * Colour: spherical single scattering of Rayleigh, aerosol, and ozone layers with the
 * coefficients of Hillaire (2020), rescaled to three broad display bands. Ozone keeps the
 * twilight zenith blue. The scattering integral runs once into a small table on first use;
 * per-frame evaluation is table interpolation only.
 *
 * Moonlight reaches 0.05 to 0.3 lx at full phase (Kyba, Mohar & Posch 2017) and is no bluer
 * than sunlight. The blue night look is a perceptual convention, applied only through the
 * explicit `nightBlue` control.
 *
 * Azimuths follow the engine: 0 looks from +Z, positive toward +X. Elevations are degrees.
 */

import * as T from './three.js';
import { clamp, DEG } from './math.js';
import { kelvinToLinear } from './lighting_palettes.js';
import { linearLuminance, peakNormalize } from './light_color.js';
import { createExposure, luxToEv100 } from './photometry.js';

const TAU = Math.PI * 2;

// [solar elevation deg, log10 horizontal lux]
const ILLUMINANCE_ANCHORS = Object.freeze([
  -18, -3.19, -15, -2.69, -12, -2.09, -9, -0.93, -7.5, -0.21, -6, 0.53, -4.5, 1.25, -3, 1.9, -1.5, 2.45, 0, 2.88,
  1.5, 3.2, 3, 3.43, 6, 3.75, 10, 4.05, 15, 4.28, 20, 4.44, 30, 4.67, 45, 4.89, 60, 5.01, 90, 5.11,
]);

export const STARLIGHT_LUX = 0.002;
export const FULL_MOON_LUX = 0.27;
export const EXTRATERRESTRIAL_LUX = 133000;

export const DAYLIGHT_PHASES = Object.freeze([
  Object.freeze({ id: 'night', above: -90 }),
  Object.freeze({ id: 'astronomical_twilight', above: -18 }),
  Object.freeze({ id: 'nautical_twilight', above: -12 }),
  Object.freeze({ id: 'blue_hour', above: -8 }),
  Object.freeze({ id: 'civil_twilight', above: -4 }),
  Object.freeze({ id: 'golden_hour', above: 0 }),
  Object.freeze({ id: 'low_sun', above: 12 }),
  Object.freeze({ id: 'day', above: 25 }),
]);

function finite(v, label, fn, min = -Infinity, max = Infinity) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) {
    throw new RangeError(`${fn}: ${label} must be finite within [${min}, ${max}] (got ${String(v)})`);
  }
  return v;
}

/** Clear-sky horizontal illuminance in lux for a solar elevation in degrees. */
export function horizontalIlluminance(elevation) {
  finite(elevation, 'elevation', 'horizontalIlluminance', -90, 90);
  const a = ILLUMINANCE_ANCHORS;
  if (elevation <= a[0]) return 10 ** a[1];
  for (let i = 2; i < a.length; i += 2) {
    if (elevation <= a[i]) {
      const u = (elevation - a[i - 2]) / (a[i] - a[i - 2]);
      return 10 ** (a[i - 1] + (a[i + 1] - a[i - 1]) * u);
    }
  }
  return 10 ** a[a.length - 1];
}

/** Relative optical air mass toward an elevation in degrees (Kasten & Young 1989). */
export function airMass(elevation) {
  const h = Math.max(-1, elevation);
  return 1 / (Math.sin(h * DEG) + 0.50572 * (h + 6.07995) ** -1.6364);
}

export function daylightPhase(elevation) {
  let id = DAYLIGHT_PHASES[0].id;
  for (const p of DAYLIGHT_PHASES) if (elevation >= p.above) id = p.id;
  return id;
}

/**
 * Solar position from latitude (deg), day of year, and local solar hour (0..24).
 * `northAzimuth` is the engine azimuth of geographic north; the default 180 puts north at
 * -Z, east at +X, and south at the stage front.
 */
export function evalSolarPosition({ latitude, dayOfYear, solarHour, northAzimuth = 180 }, out = null) {
  const fn = 'evalSolarPosition';
  finite(latitude, 'latitude', fn, -90, 90);
  finite(dayOfYear, 'dayOfYear', fn, 1, 366);
  finite(solarHour, 'solarHour', fn, 0, 24);
  finite(northAzimuth, 'northAzimuth', fn, -360, 360);
  const res = out || { elevation: 0, azimuth: 0, declination: 0 };
  const dec = 23.44 * Math.sin((TAU * (284 + dayOfYear)) / 365) * DEG;
  const lat = latitude * DEG;
  const ha = (solarHour - 12) * 15 * DEG;
  const sinEl = Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(ha);
  const el = Math.asin(clamp(sinEl, -1, 1));
  const east = -Math.cos(dec) * Math.sin(ha);
  const north = Math.cos(lat) * Math.sin(dec) - Math.sin(lat) * Math.cos(dec) * Math.cos(ha);
  const compass = Math.atan2(east, north) / DEG;
  res.elevation = el / DEG;
  res.azimuth = ((northAzimuth - compass + 540) % 360) - 180;
  res.declination = dec / DEG;
  return res;
}

// ── Scattering Table ────────────────────────────────────────────────────────

const R_GROUND = 6360;
const R_TOP = 6460;
// Display bands centred near 635, 545, and 455 nm, per kilometre at sea level.
const BANDS = [635, 545, 455];
const BETA_R = BANDS.map((l) => 13.558e-3 * (550 / l) ** 4);
const AEROSOL = BANDS.map((l) => (0.11 * (550 / l) ** 1.3) / 1.2);
const BETA_M_SCATTER = 3.996e-3;
const BETA_M_EXTINCT = 8.396e-3;
const BETA_OZONE = [2.2e-3, 1.5e-3, 0.15e-3];
const MULTIPLE_SCATTER = 0.35;
const AMBIENT_SCATTER = 0.22;

const NODES = [-8, -7, -6, -5, -4, -3, -2, -1, 0, 1, 2, 3.5, 5, 7, 9, 12, 16, 20, 26, 34, 45, 60, 75, 90];
const FIELDS = 5; // beam, zenith, sunward horizon, opposite horizon, hemisphere mean
let _table = null;

const _od = [0, 0, 0];
const _sunOd = [0, 0, 0];

function addDensity(out, r, dt) {
  const h = Math.max(0, r - R_GROUND);
  out[0] += Math.exp(-h / 8) * dt;
  out[1] += Math.exp(-h / 1.2) * dt;
  out[2] += Math.max(0, 1 - Math.abs(h - 25) / 15) * dt;
}

const opticalDepth = (od, c) => BETA_R[c] * od[0] + (BETA_M_EXTINCT + AEROSOL[c]) * od[1] + BETA_OZONE[c] * od[2];

// Column densities toward the sun; returns false inside the planet's shadow.
function sunColumn(x, y, z, sy, sz) {
  const b = y * sy + z * sz;
  const r2 = x * x + y * y + z * z;
  if (b < 0 && b * b - (r2 - R_GROUND * R_GROUND) > 0) return false;
  const len = -b + Math.sqrt(b * b - (r2 - R_TOP * R_TOP));
  _sunOd[0] = _sunOd[1] = _sunOd[2] = 0;
  for (let i = 0; i < 12; i++) {
    const t0 = (i / 12) ** 2 * len;
    const t1 = ((i + 1) / 12) ** 2 * len;
    const t = 0.5 * (t0 + t1);
    addDensity(_sunOd, Math.hypot(x, y + sy * t, z + sz * t), t1 - t0);
  }
  return true;
}

// Single scattering plus an isotropic multiple-scattering share; the sun lies in the YZ plane.
function scatter(vx, vy, vz, sy, sz, out, base) {
  const oy = R_GROUND + 0.2;
  const b = oy * vy;
  const len = -b + Math.sqrt(b * b - (oy * oy - R_TOP * R_TOP));
  const mu = vy * sy + vz * sz;
  const g = 0.8;
  const pR = (3 / (16 * Math.PI)) * (1 + mu * mu);
  const pM = ((3 / (8 * Math.PI)) * (1 - g * g) * (1 + mu * mu)) / ((2 + g * g) * (1 + g * g - 2 * g * mu) ** 1.5);
  const iso = MULTIPLE_SCATTER / (4 * Math.PI);
  let r0 = 0;
  let r1 = 0;
  let r2 = 0;
  _od[0] = _od[1] = _od[2] = 0;
  for (let i = 0; i < 32; i++) {
    const t0 = (i / 32) ** 2 * len;
    const t1 = ((i + 1) / 32) ** 2 * len;
    const t = 0.5 * (t0 + t1);
    const dt = t1 - t0;
    const x = vx * t;
    const y = oy + vy * t;
    const z = vz * t;
    const r = Math.hypot(x, y, z);
    addDensity(_od, r, dt * 0.5);
    if (sunColumn(x, y, z, sy, sz)) {
      const h = Math.max(0, r - R_GROUND);
      const dR = Math.exp(-h / 8);
      const dM = Math.exp(-h / 1.2);
      for (let c = 0; c < 3; c++) {
        const tr = Math.exp(-opticalDepth(_od, c) - opticalDepth(_sunOd, c));
        const s = BETA_R[c] * dR * (pR + iso) + (BETA_M_SCATTER + 0.9 * AEROSOL[c]) * dM * (pM + iso);
        const v = dt * tr * s;
        if (c === 0) r0 += v;
        else if (c === 1) r1 += v;
        else r2 += v;
      }
    }
    addDensity(_od, r, dt * 0.5);
  }
  out[base] = r0;
  out[base + 1] = r1;
  out[base + 2] = r2;
}

function table() {
  if (_table) return _table;
  const sun = kelvinToLinear(5900);
  const data = new Float64Array(NODES.length * FIELDS * 3);
  const tmp = [0, 0, 0];
  NODES.forEach((el, n) => {
    const sy = Math.sin(el * DEG);
    const sz = Math.cos(el * DEG);
    const at = n * FIELDS * 3;
    const mass = airMass(Math.max(0, el));
    for (let c = 0; c < 3; c++) {
      const od = BETA_R[c] * 8 + (BETA_M_EXTINCT + AEROSOL[c]) * 1.2 + BETA_OZONE[c] * 15;
      data[at + c] = Math.exp(-od * mass);
    }
    scatter(0, 1, 0, sy, sz, data, at + 3);
    scatter(0, Math.sin(3 * DEG), Math.cos(3 * DEG), sy, sz, data, at + 6);
    // The anti-solar horizon falls into shadow first; look slightly higher there.
    scatter(0, Math.sin(8 * DEG), -Math.cos(8 * DEG), sy, sz, data, at + 9);
    let wSum = 0;
    for (const e of [10, 30, 50, 75]) {
      // Sunward, anti-solar, and side directions; the side counts twice by symmetry.
      for (const [ax, az, weight] of [[0, 1, 1], [0, -1, 1], [1, 0, 2], [0.7071, 0.7071, 2], [0.7071, -0.7071, 2]]) {
        scatter(ax * Math.cos(e * DEG), Math.sin(e * DEG), az * Math.cos(e * DEG), sy, sz, tmp, 0);
        const w = weight * Math.sin(e * DEG) * Math.cos(e * DEG);
        wSum += w;
        for (let c = 0; c < 3; c++) data[at + 12 + c] += tmp[c] * w;
      }
    }
    for (let c = 0; c < 3; c++) data[at + 12 + c] /= wSum;
    for (let f = 0; f < FIELDS; f++) for (let c = 0; c < 3; c++) data[at + f * 3 + c] *= sun[c];
  });
  _table = data;
  return data;
}

// Interpolates one table field in log space into `out` (linear RGB, unnormalised).
function lookup(field, elevation, out) {
  const data = table();
  const e = clamp(elevation, NODES[0], NODES[NODES.length - 1]);
  let i = 1;
  while (i < NODES.length - 1 && e > NODES[i]) i++;
  const u = (e - NODES[i - 1]) / (NODES[i] - NODES[i - 1]);
  const a = (i - 1) * FIELDS * 3 + field * 3;
  const b = i * FIELDS * 3 + field * 3;
  for (let c = 0; c < 3; c++) {
    const x = Math.log(Math.max(1e-14, data[a + c]));
    const y = Math.log(Math.max(1e-14, data[b + c]));
    out[c] = Math.exp(x + (y - x) * u);
  }
  return out;
}

const NIGHT_SKY = Object.freeze([0.55, 0.72, 1.0]);
const OVERCAST = Object.freeze([0.93, 0.97, 1.0]);
const MOON_TINT = Object.freeze(kelvinToLinear(4900));
// Clear air without aerosol: band scattering strengths, reddened a little by the return path.
const CLEAN_ZENITH = Object.freeze([0.24, 0.50, 1.0]);
const CLEAN_HORIZON = Object.freeze([0.62, 0.80, 1.0]);
const BLUE_NIGHT = Object.freeze([0.50, 0.70, 1.0]);

function setDirection(out, azimuth, elevation) {
  const el = elevation * DEG;
  const az = azimuth * DEG;
  out[0] = Math.cos(el) * Math.sin(az);
  out[1] = Math.sin(el);
  out[2] = Math.cos(el) * Math.cos(az);
  return out;
}

function toPeak(c) {
  const p = Math.max(c[0], c[1], c[2], 1e-12);
  c[0] /= p;
  c[1] /= p;
  c[2] /= p;
  return c;
}

const blendInto = (out, target, w) => {
  for (let c = 0; c < 3; c++) out[c] += (target[c] - out[c]) * w;
  return out;
};

const smooth = (a, b, x) => {
  const u = clamp((x - a) / (b - a));
  return u * u * (3 - 2 * u);
};

export function createDaylightState() {
  return {
    phase: 'day', sunElevation: 0, sunAzimuth: 0, sunDir: [0, 1, 0], moonDir: [0, 1, 0],
    sunLux: 0, sunHorizontalLux: 0, skyLux: 0, moonLux: 0, moonHorizontalLux: 0, totalLux: 0, ev100: 0,
    sunColor: [1, 1, 1], skyColor: [1, 1, 1], zenithColor: [1, 1, 1], horizonColor: [1, 1, 1],
    antiHorizonColor: [1, 1, 1], moonColor: [1, 1, 1],
    zenithNits: 0, horizonNits: 0, antiHorizonNits: 0, cloud: 0, moonElevation: -90, moonPhase: 1, moonWaxing: true,
  };
}

/**
 * Evaluates natural light into `out`.
 *
 *   sunElevation, sunAzimuth       degrees
 *   cloud                          0 clear .. 1 overcast (sun disc fully hidden)
 *   moonElevation, moonAzimuth     degrees; moonPhase is the lit fraction 0..1 and
 *                                  moonWaxing the lit side
 *   nightBlue                      0 physical .. 1 full blue-night convention
 *   clarity                        0 average hazy air (default) .. 1 clean mountain air: the
 *                                  sky away from the sun turns a deeper blue, its luminance
 *                                  stays the same
 *
 * `sunLux` and `moonLux` are measured facing the source; `*HorizontalLux`, `skyLux`, and
 * `totalLux` on the ground. `*Nits` are sky luminances in cd/m^2. Colours have peak 1.
 */
export function evalDaylight(opts, out = null) {
  const fn = 'evalDaylight';
  const o = opts || {};
  const el = finite(o.sunElevation ?? 45, 'sunElevation', fn, -90, 90);
  const az = finite(o.sunAzimuth ?? 0, 'sunAzimuth', fn, -720, 720);
  const cloud = finite(o.cloud ?? 0, 'cloud', fn, 0, 1);
  const moonEl = finite(o.moonElevation ?? -90, 'moonElevation', fn, -90, 90);
  const moonAz = finite(o.moonAzimuth ?? az + 180, 'moonAzimuth', fn, -1080, 1080);
  const moonPhase = finite(o.moonPhase ?? 1, 'moonPhase', fn, 0, 1);
  const nightBlue = finite(o.nightBlue ?? 0, 'nightBlue', fn, 0, 1);
  const clarity = finite(o.clarity ?? 0, 'clarity', fn, 0, 1);
  const s = out || createDaylightState();

  s.sunElevation = el;
  s.sunAzimuth = az;
  s.cloud = cloud;
  s.moonElevation = moonEl;
  s.moonPhase = moonPhase;
  s.moonWaxing = o.moonWaxing !== false;
  s.phase = daylightPhase(el);
  setDirection(s.sunDir, az, el);
  setDirection(s.moonDir, moonAz, moonEl);

  // Direct beam from the band transmittances; the sky takes the rest of the measured total.
  const clearTotal = el <= -18 ? 0 : horizontalIlluminance(el);
  lookup(0, Math.max(0, el), s.sunColor);
  const disc = smooth(-0.8, 0.6, el);
  const beam = EXTRATERRESTRIAL_LUX * linearLuminance(s.sunColor) * disc;
  const sinEl = Math.max(0, s.sunDir[1]);
  const direct = Math.min(beam * sinEl, 0.92 * clearTotal);
  toPeak(s.sunColor);
  const open = (1 - cloud) ** 1.5;
  s.sunHorizontalLux = direct * open;
  s.sunLux = sinEl > 1e-3 ? (direct / sinEl) * open : beam * open;
  // Overcast skies pass roughly a sixth of the clear total and spread it over the dome.
  s.skyLux = (clearTotal - direct) * (1 - cloud) + 0.16 * clearTotal * cloud;

  // Moon: full-phase illuminance scaled by phase and by extinction relative to the zenith.
  const moonUp = smooth(-0.8, 1.5, moonEl);
  const phaseGain = moonPhase ** 2.2;
  const moonAir = Math.exp(-0.21 * (airMass(Math.max(0, moonEl)) - 1));
  s.moonLux = FULL_MOON_LUX * phaseGain * moonAir * moonUp * open;
  s.moonHorizontalLux = s.moonLux * Math.max(0, s.moonDir[1]);
  const night = STARLIGHT_LUX * (1 - 0.7 * cloud) + 0.12 * s.moonHorizontalLux;
  s.skyLux += night;
  s.totalLux = s.sunHorizontalLux + s.skyLux + s.moonHorizontalLux;
  s.ev100 = luxToEv100(s.totalLux);

  // Sky colours and luminances, normalised so the dome integrates to `skyLux`.
  const colorEl = Math.max(NODES[0], el);
  lookup(1, colorEl, s.zenithColor);
  lookup(2, colorEl, s.horizonColor);
  lookup(3, colorEl, s.antiHorizonColor);
  lookup(4, colorEl, s.skyColor);
  const mean = Math.max(1e-14, linearLuminance(s.skyColor));
  // Repeated scattering never leaves a part of the dome black, not even inside the
  // planet's shadow; every direction keeps a share of the hemisphere mean.
  for (const c of [s.zenithColor, s.horizonColor, s.antiHorizonColor]) {
    for (let q = 0; q < 3; q++) c[q] += AMBIENT_SCATTER * s.skyColor[q];
  }
  const meanNits = s.skyLux / Math.PI;
  const flat = 1 - (1 - cloud) ** 2;
  const dark = clamp(night / s.skyLux);
  // The solar aureole is far brighter than the band around it; cap what a wide area shows.
  const level = (c, cap) => {
    const relative = Math.min(cap, linearLuminance(c) / mean);
    return meanNits * (relative + (1 - relative) * Math.max(flat, dark));
  };
  // A CIE overcast dome is three times brighter overhead than at the horizon.
  s.zenithNits = level(s.zenithColor, 1.6) * (1 + 0.29 * flat);
  s.horizonNits = level(s.horizonColor, 4.5) * (1 - 0.57 * flat);
  s.antiHorizonNits = level(s.antiHorizonColor, 3) * (1 - 0.57 * flat);

  for (const c of [s.zenithColor, s.horizonColor, s.antiHorizonColor, s.skyColor]) {
    toPeak(c);
    // Three broad bands overstate green between warm and cool light; real skies pass
    // through peach and neutral instead.
    c[1] = Math.min(c[1], 0.515 * (c[0] + c[2]));
    if (clarity > 0) {
      const target = c === s.antiHorizonColor || c === s.horizonColor ? CLEAN_HORIZON : CLEAN_ZENITH;
      const share = c === s.horizonColor ? 0.35 * smooth(8, 35, el) : c === s.antiHorizonColor ? 0.8 * smooth(2, 25, el) : c === s.skyColor ? 0.65 : 0.85;
      blendInto(c, target, clarity * share);
    }
    blendInto(c, NIGHT_SKY, dark);
    blendInto(c, OVERCAST, flat);
    toPeak(c);
  }
  s.moonColor[0] = MOON_TINT[0];
  s.moonColor[1] = MOON_TINT[1];
  s.moonColor[2] = MOON_TINT[2];
  if (nightBlue > 0) {
    // The convention only applies where vision is mesopic or darker.
    const mesopic = nightBlue * (1 - smooth(-0.5, 1.5, Math.log10(Math.max(1e-6, s.totalLux))));
    toPeak(blendInto(s.moonColor, BLUE_NIGHT, mesopic));
    toPeak(blendInto(s.skyColor, BLUE_NIGHT, 0.5 * mesopic));
  }
  return s;
}

// ── Mood Bridge ─────────────────────────────────────────────────────────────

const mulLux = (color, lux, scale) => {
  // Peak-1 colour with intensity carrying the photometric luminance.
  const y = Math.max(1e-6, linearLuminance(color));
  return (lux * scale) / y;
};

/**
 * Turns a daylight state into a `composeLighting`-compatible mood plus the key-shadow
 * settings that match it. The brighter of sun, twilight glow, and moon takes the
 * shadow-casting key slot; the other fills. Shadow strength falls to zero where the two are
 * equal, so a time-lapse can swap them without a visible step.
 *
 *   exposure        from `createExposure`; default anchors to a surface facing the key,
 *                   direct light plus the ambient it also receives
 *   daylightFactor  share of outdoor light reaching an interior as ambient (1 outdoors,
 *                   about 0.02 in a windowed room)
 *   groundAlbedo    reflectance of the surroundings feeding the lower hemisphere
 *   practical       `{ color, intensity, distance }` default for un-described points
 */
export function daylightMood(state, opts = {}) {
  const fn = 'daylightMood';
  if (!state || !Array.isArray(state.sunDir)) throw new RangeError(`${fn}: expected a state from evalDaylight`);
  const { daylightFactor = 1, groundAlbedo = 0.2, label = `Daylight ${state.phase}`, practical = null } = opts;
  finite(daylightFactor, 'daylightFactor', fn, 0, 1);
  finite(groundAlbedo, 'groundAlbedo', fn, 0, 1);

  // Below the horizon the bright western sky still models form; treat it as a soft, low key.
  const glow = smooth(3, -2, state.sunElevation) * (1 - state.cloud);
  const glowLux = 0.55 * state.skyLux * glow;
  const sunSide = state.sunLux + glowLux;
  const sunEl = Math.max(state.sunElevation, 3 + 19 * glow);
  const sunDir = setDirection([0, 0, 0], state.sunAzimuth, sunEl);
  const sunColor = [0, 0, 0];
  const wGlow = sunSide > 0 ? glowLux / sunSide : 0;
  const warmth = 0.12 + 0.38 * smooth(-7, 0, state.sunElevation);
  for (let c = 0; c < 3; c++) {
    sunColor[c] = state.sunColor[c] * (1 - wGlow) + (warmth * state.horizonColor[c] + (1 - warmth) * state.zenithColor[c]) * wGlow;
  }
  // Overcast: a broad overhead key keeps some modelling without a sun.
  const domeLux = 0.5 * state.skyLux * state.cloud;
  const domeShare = domeLux / Math.max(1e-9, sunSide + domeLux);
  blendInto(sunColor, state.skyColor, domeShare);
  const keyA = {
    color: toPeak(sunColor),
    lux: sunSide + domeLux,
    dir: domeShare > 0 ? setDirection(sunDir, state.sunAzimuth, sunEl + (68 - Math.min(68, sunEl)) * domeShare) : sunDir,
    soft: Math.max(wGlow, domeShare),
  };
  const keyB = { color: [...state.moonColor], lux: state.moonLux, dir: [...state.moonDir], soft: 0 };
  const swap = keyB.lux > keyA.lux;
  const key = swap ? keyB : keyA;
  const other = swap ? keyA : keyB;
  const dominance = key.lux / Math.max(1e-9, key.lux + other.lux);

  const skyAmbient = Math.max(0, state.skyLux - glowLux * 0.6 - domeLux * 0.6) * daylightFactor;
  const exposure = opts.exposure || createExposure({ keyLux: Math.max(key.lux + 0.6 * skyAmbient, 1e-3) });
  const k = exposure.scale;
  const bounce = state.totalLux * groundAlbedo * daylightFactor;
  // Upward faces see mostly the zenith half of the dome, which stays cool at low sun.
  const domeColor = peakNormalize(state.skyColor.map((v, c) => 0.4 * v + 0.6 * state.zenithColor[c]));
  const skyPart = mulLux(domeColor, skyAmbient * 0.8, k);
  // The hemisphere light shares one intensity, so the ground colour carries the ratio.
  const groundRatio = skyAmbient > 0 ? clamp(bounce / (skyAmbient * 0.8), 0, 1.6) : 0;
  const direct = clamp(state.sunHorizontalLux / Math.max(1e-9, state.totalLux));
  const groundTone = peakNormalize(state.skyColor.map((v, c) => v + (state.sunColor[c] - v) * direct));
  const fillFromSky = 0.2 * skyAmbient;
  const useOther = other.lux * other.dir[1] > fillFromSky;
  const fillDir = useOther ? other.dir : setDirection([0, 0, 0], state.sunAzimuth + 155, 32);

  return {
    label,
    hemi: {
      sky: domeColor,
      ground: groundTone.map((v) => v * groundRatio * 0.6),
      intensity: skyPart,
    },
    key: { color: key.color, intensity: mulLux(key.color, key.lux, k), dir: key.dir },
    fill: useOther
      ? { color: other.color, intensity: mulLux(other.color, other.lux, k), dir: fillDir }
      : { color: [...domeColor], intensity: mulLux(domeColor, fillFromSky, k), dir: fillDir },
    practical: practical
      ? { decay: 2, distance: 0, ...practical }
      : { color: [1, 0.72, 0.42], intensity: 0, distance: 0, decay: 2 },
    air: { beam: 0.085, ribbon: 0.22 },
    keyShadow: {
      intensity: clamp(0.94 * smooth(0.5, 0.85, dominance) * (1 - 0.72 * key.soft), 0, 1),
      // Solar and lunar discs are about 0.53 degrees; soft keys use the widest stable filter.
      angularSize: 0.0093 + 0.16 * key.soft,
    },
    exposure,
  };
}

// ── Screen-Space Sky Backdrop ───────────────────────────────────────────────

const BACKDROP_VERTEX = `
varying vec2 vNdc;
void main() {
  vNdc = position.xy;
  gl_Position = vec4(position.xy, 1.0, 1.0);
}`;

const BACKDROP_FRAGMENT = `
precision highp float;
varying vec2 vNdc;
uniform vec3 uZenith, uHorizon, uAntiHorizon, uGround, uSunDir, uSunGlow;
uniform vec3 uRight, uUp, uForward;
uniform vec2 uTanHalf;
uniform float uHorizonY, uGlowPower, uDither;
// Sunset orange and zenith blue mix through neutral in OKLab, not through green.
vec3 toLab(vec3 c) {
  vec3 l = pow(max(vec3(
    dot(c, vec3(0.4122214708, 0.5363325363, 0.0514459929)),
    dot(c, vec3(0.2119034982, 0.6806995451, 0.1073969566)),
    dot(c, vec3(0.0883024619, 0.2817188376, 0.6299787005))), vec3(0.0)), vec3(1.0 / 3.0));
  return vec3(
    dot(l, vec3(0.2104542553, 0.7936177850, -0.0040720468)),
    dot(l, vec3(1.9779984951, -2.4285922050, 0.4505937099)),
    dot(l, vec3(0.0259040371, 0.7827717662, -0.8086757660)));
}
vec3 fromLab(vec3 c) {
  vec3 l = vec3(
    c.x + 0.3963377774 * c.y + 0.2158037573 * c.z,
    c.x - 0.1055613458 * c.y - 0.0638541728 * c.z,
    c.x - 0.0894841775 * c.y - 1.2914855480 * c.z);
  l = l * l * l;
  return vec3(
    dot(l, vec3(4.0767416621, -3.3077115913, 0.2309699292)),
    dot(l, vec3(-1.2684380046, 2.6097574011, -0.3413193965)),
    dot(l, vec3(-0.0041960863, -0.7034186147, 1.7076147010)));
}
void main() {
  // The stage camera is orthographic, so rays come from a virtual lens, not the projection.
  vec3 flat3 = normalize(vec3(uForward.x, 0.0, uForward.z) + vec3(0.0, 1e-5, 0.0));
  float tanEl = (vNdc.y - uHorizonY) * uTanHalf.y;
  vec3 dir = normalize(flat3 + uRight * vNdc.x * uTanHalf.x + vec3(0.0, tanEl, 0.0));
  float up = max(0.0, dir.y);
  float side = 0.5 + 0.5 * dot(normalize(vec3(dir.x, 0.0, dir.z)), normalize(vec3(uSunDir.x, 0.0, uSunDir.z) + vec3(0.0, 0.0, 1e-5)));
  vec3 rim = mix(toLab(uAntiHorizon), toLab(uHorizon), side * side);
  vec3 sky = max(fromLab(mix(rim, toLab(uZenith), 1.0 - exp(-3.4 * up))), vec3(0.0));
  float mu = max(0.0, dot(dir, uSunDir));
  sky += uSunGlow * pow(mu, uGlowPower);
  // Below the virtual horizon the haze sinks into the ground tone.
  float below = smoothstep(0.0, 0.30, -tanEl);
  vec3 c = mix(sky, uGround, below);
  float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
  c *= 1.0 + n * uDither;
  gl_FragColor = vec4(max(c, vec3(0.0)), 1.0);
}`;

// Opt-in layers, spliced into the backdrop shader once at creation. Every pattern is a fixed
// function of view direction, so nothing swims, twinkles, or depends on frame order.
const LAYER_UNIFORMS = `
uniform vec3 uHaloColor, uDiscColor, uMoonDir, uMoonColor, uMoonLit, uCloudLit, uCloudShade;
uniform vec4 uMoonShape;
uniform vec3 uCloudShape;
uniform vec2 uCloudDrift;
uniform float uStars, uGradient, uPixel;
float cellHash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float softField(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(cellHash(i), cellHash(i + vec2(1.0, 0.0)), f.x), mix(cellHash(i + vec2(0.0, 1.0)), cellHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
// Position on the virtual lens, in tangent units; discs drawn here stay round everywhere.
vec2 onLens(vec3 d, vec3 ahead) {
  return vec2(dot(d, uRight), d.y) / max(1e-4, dot(d, ahead));
}
// Stars sit on an equal-area direction grid, at most one per cell, few of them bright.
float starField(vec3 d, vec2 lens, vec3 ahead) {
  float rows = 46.0;
  float sum = 0.0;
  float row0 = floor((d.y * 0.5 + 0.5) * rows);
  float turn = atan(d.x, d.z) / 6.2831853 + 0.5;
  for (int j = -1; j <= 1; j++) {
    float row = row0 + float(j);
    float y0 = (row + 0.5) / rows * 2.0 - 1.0;
    float cols = max(4.0, floor(2.0 * rows * sqrt(max(0.01, 1.0 - y0 * y0))));
    for (int i = -1; i <= 1; i++) {
      float col = mod(floor(turn * cols) + float(i), cols);
      float pick = cellHash(vec2(col, row) + 7.0);
      if (pick > 0.42) continue;
      float y = (row + 0.15 + 0.7 * cellHash(vec2(col, row) + 31.0)) / rows * 2.0 - 1.0;
      float az = ((col + 0.15 + 0.7 * cellHash(vec2(col, row) + 57.0)) / cols - 0.5) * 6.2831853;
      vec3 s = vec3(sqrt(max(0.0, 1.0 - y * y)) * sin(az), y, sqrt(max(0.0, 1.0 - y * y)) * cos(az));
      // Counts grow about threefold per magnitude; keep the sky sparse and the range wide.
      float power = 0.16 + 0.84 * pow(1.0 - pick / 0.42, 3.2);
      float seen = smoothstep(0.0, 0.22, power - (1.0 - uStars) * 0.95) * uStars;
      float r = length(lens - onLens(s, ahead)) / (uPixel * (0.72 + 0.75 * power));
      sum += seen * power * exp(-r * r);
    }
  }
  return sum;
}`;

const LAYER_BODY = `
  // Extra depth of tone from a pale horizon to a deep zenith.
  sky *= mix(1.0, mix(1.16, 0.66, smoothstep(0.0, 0.62, up)), uGradient);
  // Broad warm light around a low sun, wider along the horizon than above it.
  vec3 toSun = vec3(uSunDir.x, 0.0, uSunDir.z) + vec3(0.0, 0.0, 1e-5);
  float across = 1.0 - max(0.0, dot(normalize(vec3(dir.x, 0.0, dir.z)), normalize(toSun)));
  float above = max(0.0, dir.y - max(0.0, uSunDir.y));
  float below0 = max(0.0, uSunDir.y - dir.y);
  sky += uHaloColor * exp(-across * 9.0 - above * 5.5 - below0 * 3.0);
  vec2 lens = vec2(vNdc.x * uTanHalf.x, tanEl);
  float separation = dot(uSunDir, flat3) > 0.05 ? length(lens - onLens(uSunDir, flat3)) : 1.0;
  sky = mix(sky, max(sky, uDiscColor), 1.0 - smoothstep(0.00463 - 0.5 * uPixel, 0.00463 + 0.5 * uPixel, separation));
  float veil = 0.0;
  vec3 deck = vec3(0.0);
  if (uCloudShape.x > 0.0) {
    // One flat layer seen from below, stretched along the horizon by perspective.
    vec2 p = dir.xz / (max(0.0, dir.y) + 0.30) * uCloudShape.y + uCloudDrift;
    float n = 0.56 * softField(p) + 0.28 * softField(p * 2.1 + 17.0) + 0.16 * softField(p * 4.3 + 41.0);
    float body = 0.86 * smoothstep(1.0 - uCloudShape.x - 0.16, 1.0 - uCloudShape.x + 0.24, n);
    // Light comes from the sun's side: compare the field a step toward it.
    vec2 q = p + 0.35 * normalize(vec2(uSunDir.x, uSunDir.z) + vec2(1e-5, 0.0));
    float n2 = 0.56 * softField(q) + 0.28 * softField(q * 2.1 + 17.0) + 0.16 * softField(q * 4.3 + 41.0);
    float lit = clamp(0.55 + 2.2 * (n - n2), 0.0, 1.0);
    deck = mix(uCloudShade, uCloudLit, lit);
    veil = body * smoothstep(-0.01, 0.10, dir.y);
  }
  if (uStars > 0.0) sky += vec3(0.92, 0.96, 1.0) * starField(dir, lens, flat3) * smoothstep(0.02, 0.22, dir.y) * (1.0 - veil);
  if (uMoonShape.x > 0.0) {
    // The disc always spans the same angle; phase only moves the terminator across it.
    vec2 m = dot(uMoonDir, flat3) > 0.05 ? (lens - onLens(uMoonDir, flat3)) / uMoonShape.x : vec2(1e3);
    float r = length(m);
    float aa = uPixel / uMoonShape.x;
    float inside = (1.0 - smoothstep(1.0 - 0.5 * aa, 1.0 + 0.5 * aa, r));
    float limb = sqrt(max(0.0, 1.0 - m.y * m.y));
    float day = smoothstep(-0.10 - aa, 0.10 + aa, m.x * uMoonShape.z + limb * uMoonShape.y);
    float face = 0.90 + 0.10 * softField(m * 2.6 + 9.0);
    sky += uMoonColor * uMoonShape.w * exp(-r * 0.32) * (1.0 - inside) * (1.0 - 0.6 * veil);
    sky = mix(sky, uMoonLit * mix(0.045, face, day), inside * (1.0 - 0.85 * veil));
  }
  sky = mix(sky, deck, veil);`;

export const SKY_LAYERS = Object.freeze(['gradient', 'glow', 'moon', 'stars', 'clouds']);
export const MOON_ANGULAR_DIAMETER = 0.518;
const CLOUD_SCALE = 1.9;

const LAYERED_FRAGMENT = BACKDROP_FRAGMENT
  .replace('void main() {', `${LAYER_UNIFORMS}\nvoid main() {`)
  .replace('1.0 - exp(-3.4 * up)', '1.0 - exp(-(3.4 + 4.2 * uGradient) * up)')
  .replace('  // Below the virtual horizon', `${LAYER_BODY}\n  // Below the virtual horizon`);

/**
 * Full-screen sky behind the stage. An orthographic camera sees every pixel along the same
 * direction, so a sky dome would render as one flat colour; this backdrop assigns each
 * pixel a direction from a virtual lens instead. It writes no depth, draws first, casts
 * nothing, and adds no light.
 *
 * `api.setDaylight(state, { exposure, gain, tone, ground })` loads a daylight state; `gain`
 * scales backdrop luminance only, like a scrim, and `tone` maps each sky colour (pass
 * `lighting.tone` so the sky shares the camera balance and house envelope). `horizon` is the horizon height in
 * normalised screen units (-1 bottom .. 1 top); `fov` is the virtual vertical lens angle.
 *
 * `layers` opts into any of `SKY_LAYERS` (or `true` for all): a deeper horizon-to-zenith
 * `gradient`, a sun `glow` near the horizon with the sun's disc, a `moon` disc of constant
 * angular size, `stars` that fade in through twilight, and one soft layer of `clouds`. They
 * compile once; without them the shader is the plain gradient.
 *
 * With layers, `setDaylight` also takes `clouds` (cover 0..1, default from the state),
 * `drift` (cloud offset as a number or `[x, z]`, a pure function of time if animated; see
 * `weather.cloudDrift`), and `starGain`.
 * `hold` maps the brightest part of the sky to that display level and compresses the rest
 * below it, so a window pane keeps its tones in a room exposed for the interior.
 */
export function createSkyBackdrop(K, parent, opts = {}) {
  const fn = 'createSkyBackdrop';
  const horizon = finite(opts.horizon ?? -0.12, 'horizon', fn, -3, 3);
  const fov = finite(opts.fov ?? 48, 'fov', fn, 5, 140);
  const chosen = opts.layers === true ? SKY_LAYERS : opts.layers || [];
  if (!Array.isArray(chosen) || chosen.some((l) => !SKY_LAYERS.includes(l))) {
    throw new RangeError(`${fn}: layers must be true or a list of ${SKY_LAYERS.join(', ')}`);
  }
  const has = Object.fromEntries(SKY_LAYERS.map((l) => [l, chosen.includes(l)]));
  const layered = chosen.length > 0;
  const material = new T.ShaderMaterial({
    uniforms: {
      uZenith: { value: new T.Color(0, 0, 0) },
      uHorizon: { value: new T.Color(0, 0, 0) },
      uAntiHorizon: { value: new T.Color(0, 0, 0) },
      uGround: { value: new T.Color(K.palette.canvas ?? K.theme.palette.ground) },
      uSunDir: { value: new T.Vector3(0, 1, 0) },
      uSunGlow: { value: new T.Color(0, 0, 0) },
      uRight: { value: new T.Vector3(1, 0, 0) },
      uUp: { value: new T.Vector3(0, 1, 0) },
      uForward: { value: new T.Vector3(0, 0, -1) },
      uTanHalf: { value: new T.Vector2(1, 1) },
      uHorizonY: { value: horizon },
      uGlowPower: { value: 24 },
      uDither: { value: 0.012 },
      ...(layered
        ? {
            uHaloColor: { value: new T.Color(0, 0, 0) }, uDiscColor: { value: new T.Color(0, 0, 0) },
            uMoonDir: { value: new T.Vector3(0, 1, 0) }, uMoonColor: { value: new T.Color(0, 0, 0) }, uMoonLit: { value: new T.Color(0, 0, 0) },
            // Angular radius, terminator cosine, lit side, halo share.
            uMoonShape: { value: new T.Vector4(0, 1, 1, 0) },
            // Cover, scale.
            uCloudShape: { value: new T.Vector3(0, CLOUD_SCALE, 0) },
            uCloudDrift: { value: new T.Vector2(0, 0) },
            uCloudLit: { value: new T.Color(0, 0, 0) }, uCloudShade: { value: new T.Color(0, 0, 0) },
            uStars: { value: 0 }, uGradient: { value: has.gradient ? 1 : 0 }, uPixel: { value: 0.001 },
          }
        : {}),
    },
    vertexShader: BACKDROP_VERTEX,
    fragmentShader: layered ? LAYERED_FRAGMENT : BACKDROP_FRAGMENT,
    depthTest: false,
    depthWrite: false,
  });
  material.name = 'skyBackdrop';
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  geometry.setAttribute('uv', new T.Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2));
  const mesh = new T.Mesh(geometry, material);
  mesh.name = opts.name ?? 'SkyBackdrop';
  mesh.frustumCulled = false;
  mesh.renderOrder = -10000;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  Object.assign(mesh.userData, { nxNoShadow: true, nxShadowSet: true, nxNoCollide: true, nxNoBake: true, nxAtmospheric: true, nxOpen: 'screen' });
  const u = material.uniforms;
  const tan = Math.tan((fov * DEG) / 2);
  const groundTone = u.uGround.value.clone();

  mesh.onBeforeRender = (_renderer, _scene, camera) => {
    camera.matrixWorld.extractBasis(u.uRight.value, u.uUp.value, u.uForward.value);
    u.uForward.value.negate();
    const aspect = camera.isOrthographicCamera
      ? Math.abs((camera.right - camera.left) / Math.max(1e-6, camera.top - camera.bottom))
      : camera.aspect;
    u.uTanHalf.value.set(tan * aspect, tan);
    // One screen pixel at a 1080-line frame, so stars and disc edges keep their drawn size.
    if (layered) u.uPixel.value = (2 * tan) / 1080;
  };

  const identity = (c) => c;
  function setDaylight(state, { exposure, gain = 1, tone = identity, ground = null, hold = null, clouds = null, drift = 0, starGain = 1 } = {}) {
    if (!state || !Array.isArray(state.sunDir)) throw new RangeError(`${fn}.setDaylight: expected a state from evalDaylight`);
    const k = (exposure ? exposure.scale : createExposure({ keyLux: Math.max(1e-3, state.totalLux) }).scale) * gain;
    const glow = (1 - state.cloud) * smooth(-9, 1, state.sunElevation);
    const top = Math.max(state.zenithNits, state.horizonNits * (1 + 0.4 * glow), state.antiHorizonNits, 1e-9) * k;
    if (hold !== null) finite(hold, 'hold', `${fn}.setDaylight`, 0.05, 1);
    // Tones keep their order; ratios shrink to the power that a held highlight leaves room for.
    const expose = (nits) => (hold === null ? nits * k : top > hold ? hold * ((nits * k) / top) ** 0.7 : nits * k);
    const put = (uniform, raw, nits, role = 'fill') => {
      const color = tone(raw, role);
      const y = expose(nits) / Math.max(1e-6, linearLuminance(color));
      uniform.value.setRGB(color[0] * y, color[1] * y, color[2] * y);
    };
    put(u.uZenith, state.zenithColor, state.zenithNits);
    put(u.uHorizon, state.horizonColor, state.horizonNits);
    put(u.uAntiHorizon, state.antiHorizonColor, state.antiHorizonNits);
    u.uSunDir.value.set(state.sunDir[0], state.sunDir[1], state.sunDir[2]);
    put(u.uSunGlow, state.sunElevation > 0 ? state.sunColor : state.horizonColor, state.horizonNits * 0.55 * glow, 'key');
    if (layered) setLayers(state, put, { clouds, drift, starGain, glow });
    if (ground) u.uGround.value.setRGB(ground[0], ground[1], ground[2]);
    else {
      // The void below the horizon keeps the theme ground, lifted slightly by the sky.
      const lift = 0.10 * expose(state.zenithNits);
      u.uGround.value.setRGB(
        groundTone.r + lift * state.skyColor[0],
        groundTone.g + lift * state.skyColor[1],
        groundTone.b + lift * state.skyColor[2],
      );
    }
    return mesh;
  }

  function setLayers(state, put, { clouds, drift, starGain, glow }) {
    const el = state.sunElevation;
    const low = smooth(-7, 2, el) * (1 - smooth(14, 34, el)) * (1 - state.cloud);
    put(u.uHaloColor, el > 0 ? state.sunColor : state.horizonColor, has.glow ? state.horizonNits * 0.8 * low : 0, 'key');
    put(u.uDiscColor, state.sunColor, has.glow && el > -0.3 ? state.horizonNits * 6 * (1 - state.cloud) ** 2 : 0, 'key');

    // Stars of the first magnitude show near -6 degrees, the faint ones after nautical dusk.
    const dark = smooth(-5, -14, el) * (1 - state.cloud) * (1 - 0.35 * clamp(state.moonLux / FULL_MOON_LUX));
    u.uStars.value = has.stars ? clamp(dark * starGain) : 0;

    const up = has.moon ? smooth(-0.6, 0.4, state.moonElevation) : 0;
    const day = smooth(-6, 4, el);
    u.uMoonDir.value.set(state.moonDir[0], state.moonDir[1], state.moonDir[2]);
    const illuminated = state.moonPhase;
    u.uMoonShape.value.set(up > 0 ? 0.5 * MOON_ANGULAR_DIAMETER * DEG : 0, 2 * illuminated - 1, state.moonWaxing ? 1 : -1, 0.05 * illuminated * (1 - day) * (1 - 0.8 * state.cloud));
    // The disc is a sunlit surface: near white at night, fading into the sky by day.
    const face = tone0(state.moonColor);
    const shown = up * (1 - state.cloud) ** 2 * (0.84 - 0.5 * day);
    u.uMoonLit.value.setRGB(0.55 * shown + 0.45 * shown * face[0], 0.55 * shown + 0.45 * shown * face[1], 0.55 * shown + 0.45 * shown * face[2]);
    u.uMoonColor.value.setRGB(face[0] * up, face[1] * up, face[2] * up);

    const cover = has.clouds ? finite(clouds ?? 0.30 + 0.5 * state.cloud, 'clouds', `${fn}.setDaylight`, 0, 1) : 0;
    u.uCloudShape.value.set(cover, CLOUD_SCALE, 0);
    if (Array.isArray(drift)) u.uCloudDrift.value.set(finite(drift[0], 'drift', `${fn}.setDaylight`), finite(drift[1], 'drift', `${fn}.setDaylight`));
    else u.uCloudDrift.value.set(finite(drift, 'drift', `${fn}.setDaylight`), 0.31 * drift);
    if (cover > 0) {
      const flat = state.cloud;
      const sunlit = 1 + 0.9 * glow * (1 - flat);
      // By day clouds outshine the blue; once the sun is down they turn into dark shapes that
      // only keep some of the horizon's afterglow on their sunward side.
      const day2 = smooth(-3, 5, el);
      const base = state.zenithNits * (1 - 0.35 * (1 - flat)) + 0.35 * (1 - flat) * 0.5 * (state.horizonNits + state.antiHorizonNits);
      const warm = el > 0 ? state.sunColor : state.horizonColor;
      const litTone = mixTones(warm, state.skyColor, clamp(0.40 + 0.35 * (1 - day2) + 0.6 * flat));
      put(u.uCloudLit, litTone, base * (0.80 + (sunlit - 0.80) * day2 + 0.12 * flat), 'ambient');
      put(u.uCloudShade, state.skyColor, base * (0.52 + 0.32 * day2 - 0.10 * flat), 'ambient');
    }
  }
  const mixed = [0, 0, 0];
  const mixTones = (a, b, w) => {
    for (let c = 0; c < 3; c++) mixed[c] = a[c] + (b[c] - a[c]) * w;
    return mixed;
  };
  const tone0 = (c) => c;

  function setHorizon(y) {
    u.uHorizonY.value = finite(y, 'horizon', `${fn}.setHorizon`, -3, 3);
  }

  if (parent) parent.add(mesh);
  mesh.userData.api = { setDaylight, setHorizon };
  mesh.userData.info = { fov, horizon, layers: [...chosen] };
  return mesh;
}
