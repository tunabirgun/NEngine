/**
 * NEngine Water Waves & Jets (Closed Form)
 *
 * Gravity-capillary waves obey w^2 = (g k + (s/rho) k^3) tanh(k h). Every surface in the
 * library takes its wave speeds from this one relation: ripples in a 45 mm basin, chop on a
 * pond, swell shoaling on a beach, and the standing waves of a river.
 */

import { clamp } from './springs.js';

function hash2(x, y, seed = 1729) {
  let h = (x * 374761393 + y * 668265263 + seed * 1442695041) | 0;
  h = ((h ^ (h >>> 13)) * 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

const TAU = Math.PI * 2;
export const GRAVITY = 9.81;
/** Surface tension over density of clean water, m^3/s^2. */
export const WATER_KINEMATIC_TENSION = 7.28e-5;

function finite(v, label, fn, min = -Infinity, max = Infinity) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) {
    throw new RangeError(`${fn}: ${label} must be finite within [${min}, ${max}] (got ${String(v)})`);
  }
  return v;
}

/** Angular frequency (rad/s) of a wave of wavenumber `k` (rad/m) on water of depth `h` m. */
export function waveOmega(k, h = Infinity) {
  finite(k, 'k', 'waveOmega', 0);
  const deep = GRAVITY * k + WATER_KINEMATIC_TENSION * k * k * k;
  return Math.sqrt(deep * (h === Infinity ? 1 : Math.tanh(k * h)));
}

/** Speed of a crest in m/s. */
export const phaseSpeed = (k, h = Infinity) => (k > 0 ? waveOmega(k, h) / k : Math.sqrt(GRAVITY * h));

/** Speed at which wave energy, and so the edge of a ring, travels, in m/s. */
export function groupSpeed(k, h = Infinity) {
  if (!(k > 0)) return Math.sqrt(GRAVITY * h);
  const w = waveOmega(k, h);
  const th = h === Infinity ? 1 : Math.tanh(k * h);
  const deep = GRAVITY * k + WATER_KINEMATIC_TENSION * k ** 3;
  const slope = (GRAVITY + 3 * WATER_KINEMATIC_TENSION * k * k) * th + (h === Infinity ? 0 : deep * h * (1 - th * th));
  return slope / (2 * w);
}

/** Wavenumber of a wave of angular frequency `omega` on depth `h`, by Newton steps. */
export function wavenumberFor(omega, h = Infinity) {
  finite(omega, 'omega', 'wavenumberFor', 0);
  if (omega === 0) return 0;
  let k = Math.max((omega * omega) / GRAVITY, h === Infinity ? 0 : omega / Math.sqrt(GRAVITY * h));
  for (let i = 0; i < 12; i++) {
    const w = waveOmega(k, h);
    const next = Math.max(1e-6, k - (w - omega) / groupSpeed(k, h));
    if (Math.abs(next - k) < 1e-9 * k) return next;
    k = next;
  }
  return k;
}

/** Steepest a wave can stand before it breaks: height over wavelength 0.142 tanh(k h). */
export const breakingHeight = (k, h = Infinity) => (0.142 * TAU * (h === Infinity ? 1 : Math.tanh(k * h))) / k;

/**
 * Significant height and mean wavelength in metres of a wind sea. The open-sea values fit
 * the developed-sea table (5.3 m/s: 0.27 m, 8.5 m; 10.3: 1.5, 33.8; 15.6: 4.1, 76.5).
 * `fetch` in metres shortens the sea with JONSWAP-type growth (exponents 0.5 and 0.33,
 * unverified here), so a pond in a gale carries chop rather than swell.
 */
export function windSea(speed, fetch = Infinity) {
  finite(speed, 'speed', 'windSea', 0, 40);
  if (speed < 0.3) return { height: 0, wavelength: 0 };
  const full = { height: 0.27 * (speed / 5.3) ** 2.52, wavelength: 8.5 * (speed / 5.3) ** 2.04 };
  if (fetch === Infinity) return full;
  finite(fetch, 'fetch', 'windSea', 1);
  const x = (GRAVITY * fetch) / (speed * speed);
  const height = ((0.0016 * speed * speed) / GRAVITY) * Math.sqrt(x);
  const omega = (TAU * 3.5 * GRAVITY) / speed / x ** 0.33;
  return { height: Math.min(full.height, height), wavelength: Math.min(full.wavelength, TAU / wavenumberFor(omega)) };
}

/**
 * Wave components for a drawn patch of sea: directions around the wind, wavelengths around
 * the mean, amplitudes that add up to the significant height. `patch` limits the longest
 * wave shown, since a wave longer than the stage only tilts it.
 */
export function seaComponents({ speed, fetch = Infinity, toward = 58, depth = Infinity, count = 8, patch = Infinity, swell = null, seed = 1 }) {
  const fn = 'seaComponents';
  if (!Number.isInteger(count) || count < 1 || count > 16) throw new RangeError(`${fn}: count must be an integer in [1, 16]`);
  const sea = windSea(speed, fetch);
  const out = [];
  const mean = Math.min(sea.wavelength, patch);
  const scale = sea.wavelength > 0 ? Math.min(1, mean / sea.wavelength) : 0;
  let power = 0;
  const waves = swell ? count - 1 : count;
  for (let i = 0; i < waves; i++) {
    const u = (i + 0.5) / waves;
    const wavelength = Math.max(0.05, mean * 1.35 * 0.13 ** u * (0.94 + 0.12 * hash2(i, 5, seed)));
    const k = TAU / wavelength;
    // Short waves spread further from the wind than long ones, to either side in turn, so that
    // crests cross and break up instead of lining up as ridges.
    const spread = (0.30 + 0.85 * u) * (0.45 + 0.55 * hash2(i, 9, seed)) * (i % 2 ? -1 : 1);
    const amplitude = wavelength ** 0.85;
    power += 0.5 * amplitude * amplitude;
    out.push({ k, omega: waveOmega(k, depth), amplitude, heading: toward * (Math.PI / 180) + spread, phase: TAU * hash2(i, 13, seed) });
  }
  // Significant height is four times the standard deviation of the surface.
  const gain = power > 0 ? (0.25 * sea.height * scale) / Math.sqrt(power) : 0;
  for (const c of out) c.amplitude = Math.min(c.amplitude * gain, 0.35 * breakingHeight(c.k, depth));
  if (swell) {
    const k = TAU / swell.wavelength;
    out.push({ k, omega: waveOmega(k, depth), amplitude: 0.5 * swell.height, heading: (swell.toward ?? toward) * (Math.PI / 180), phase: 0 });
  }
  return out;
}

/** Surface height in metres of a component list at (x, z, t). */
export function evalSurface(components, x, z, t) {
  let y = 0;
  for (const c of components) y += c.amplitude * Math.sin(c.k * (x * Math.sin(c.heading) + z * Math.cos(c.heading)) - c.omega * t + c.phase);
  return y;
}

/**
 * Ring thrown out by one drop: height at distance `r` metres, `dt` seconds after impact.
 * Crests run at the phase speed inside a packet that spreads at the group speed.
 */
export function evalRing(r, dt, { k = 34, depth = Infinity, amplitude = 1, damping = 0.92 } = {}) {
  if (!(dt > 0)) return 0;
  const front = groupSpeed(k, depth) * dt;
  const width = 0.06 + 0.05 * dt;
  const d = r - front;
  const birth = Math.min(1, dt / 0.09);
  const envelope = (birth * birth * (3 - 2 * birth) * Math.exp(-(d * d) / (2 * width * width)) * Math.exp(-damping * dt)) / (1 + 2.4 * r);
  return amplitude * envelope * Math.sin(k * r - waveOmega(k, depth) * dt);
}

/** Mean velocity in m/s of an open channel (Manning): hydraulic radius m, slope, roughness. */
export function channelSpeed(radius, slope, roughness = 0.035) {
  finite(radius, 'radius', 'channelSpeed', 0);
  finite(slope, 'slope', 'channelSpeed', 0, 1);
  finite(roughness, 'roughness', 'channelSpeed', 0.005, 0.3);
  return (radius ** (2 / 3) * Math.sqrt(slope)) / roughness;
}

/** Wavenumber of the wave that stands still against a stream, or 0 when none can. */
export function standingWavenumber(speed, depth) {
  if (!(speed > 0.232) || speed * speed >= GRAVITY * depth) return 0;
  let lo = 1e-3;
  let hi = 366;
  for (let i = 0; i < 60; i++) {
    const mid = Math.sqrt(lo * hi);
    if (phaseSpeed(mid, depth) > speed) lo = mid;
    else hi = mid;
  }
  return Math.sqrt(lo * hi);
}

/** Launch speed for a jet that rises `height` metres. */
export const jetSpeed = (height) => Math.sqrt(2 * GRAVITY * Math.max(0, height));

/** Point of a ballistic path `dt` seconds after launch, optionally pushed by wind drag. */
export function ballistic(origin, velocity, dt, out = [0, 0, 0], push = null) {
  out[0] = origin[0] + velocity[0] * dt + (push ? 0.5 * push[0] * dt * dt : 0);
  out[1] = origin[1] + velocity[1] * dt - 0.5 * GRAVITY * dt * dt;
  out[2] = origin[2] + velocity[2] * dt + (push ? 0.5 * push[2] * dt * dt : 0);
  return out;
}

/** Seconds a launch at `vy` from height `y0` needs to come down to `y1`; NaN if it never does. */
export function flightTime(vy, y0, y1) {
  const disc = vy * vy + 2 * GRAVITY * (y0 - y1);
  return disc < 0 ? NaN : (vy + Math.sqrt(disc)) / GRAVITY;
}

/**
 * Length in metres a round jet stays whole. Laminar capillary breakup gives about
 * 12 d sqrt(We); fountain nozzles are turbulent and break sooner, taken here as 35 % of
 * that (design value).
 */
export function breakupLength(diameter, speed) {
  const weber = (speed * speed * diameter) / WATER_KINEMATIC_TENSION;
  return 0.35 * 12 * diameter * Math.sqrt(weber);
}

/** Diameter of a falling strand of water that left with `d0` and `v0`, after `drop` metres. */
export const strandDiameter = (d0, v0, drop) => d0 * Math.sqrt(v0 / Math.sqrt(v0 * v0 + 2 * GRAVITY * Math.max(0, drop)));

/** Run-up of a small shore wave: fast uprush, slow backwash; `u` is the phase in cycles. */
export function swash(u) {
  const f = u - Math.floor(u);
  const rise = 0.36;
  const s = f < rise ? f / rise : 1 - (f - rise) / (1 - rise);
  return f < rise ? Math.sin((Math.PI / 2) * s) : clamp(s, 0, 1) ** 1.6;
}
