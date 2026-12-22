/**
 * NEngine Fire, Plume & Ember Physics (Closed Form)
 *
 * Flame height follows heat release and burner size (Heskestad), pulsing follows burner
 * size (`puffingFrequency`), and the smoke above obeys two regimes: a vertical plume whose
 * speed falls with height, and a bent-over plume that follows the two-thirds law
 * z = (3 F / (2 b^2 U))^(1/3) t^(2/3) with entrainment b = 0.6 (Briggs). The lower of the
 * two rises wins, blended smoothly, so one expression covers a still night and a gale.
 */

import { clamp } from './springs.js';

function hash2(x, y, seed = 1729) {
  let h = (x * 374761393 + y * 668265263 + seed * 1442695041) | 0;
  h = ((h ^ (h >>> 13)) * 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

const flameHeight = (heatReleaseKw, diameter) => Math.max(0, 0.235 * heatReleaseKw ** 0.4 - 1.02 * diameter);
const puffingFrequency = (diameter) => Math.min(12, 1.5 / Math.sqrt(diameter));

const TAU = Math.PI * 2;

const fire = (label, heatReleaseKw, diameter, basis) => Object.freeze({ label, heatReleaseKw, diameter, basis });

/** Heat release (kW) and burning diameter (m) of the fires the library builds. */
export const FIRE_TYPES = Object.freeze({
  candle: fire('Candle', 0.08, 0.012, 'compiled'),
  oil_lamp: fire('Oil lamp', 0.12, 0.02, 'design'),
  torch: fire('Torch', 9, 0.11, 'design'),
  brazier: fire('Brazier', 22, 0.30, 'design'),
  hearth: fire('Hearth', 32, 0.44, 'design'),
  bonfire: fire('Bonfire', 420, 1.0, 'design'),
});

/** Everything a fire of a given size implies, in SI units. */
export function fireState({ heatReleaseKw, diameter }) {
  if (!(heatReleaseKw > 0) || !(diameter > 0)) throw new RangeError('fireState: heatReleaseKw and diameter must be positive');
  return {
    heatReleaseKw,
    diameter,
    height: Math.max(0.6 * diameter, flameHeight(heatReleaseKw, diameter)),
    frequency: puffingFrequency(diameter),
    /** Gas speed in the flame, 1.9 Q^(1/5) m/s (McCaffrey scaling, unverified here). */
    riseSpeed: 1.9 * heatReleaseKw ** 0.2,
    buoyancy: buoyancyFlux(heatReleaseKw),
  };
}

/** Buoyancy flux F = g Q / (pi cp rho T) in m^4/s^3, for the convective 70 % of the heat. */
export const buoyancyFlux = (heatReleaseKw) => (9.81 * 0.7 * heatReleaseKw * 1000) / (Math.PI * 1005 * 1.2 * 293);

/** Lean of a flame from the vertical, in radians: wind against the flame's own rise. */
export function flameTilt(windSpeed, heatReleaseKw) {
  const a = Math.atan2(windSpeed, 1.9 * heatReleaseKw ** 0.2);
  return a <= 1 ? a : 1 + 0.25 * Math.tanh((a - 1) / 0.25);
}

// Vertical plume speed w = C Q^(1/3) z^(-1/3); C = 1.03 m/s (Heskestad, unverified here).
const PLUME_SPEED = 1.03;

/** Height in metres reached `age` seconds after leaving the fire, in a wind of `windSpeed`. */
export function plumeHeight(age, heatReleaseKw, windSpeed = 0) {
  if (!(age > 0)) return 0;
  const c = PLUME_SPEED * (0.7 * heatReleaseKw) ** (1 / 3);
  const still = ((4 / 3) * c * age) ** 0.75;
  if (windSpeed < 0.05) return still;
  const bent = ((3 * buoyancyFlux(heatReleaseKw)) / (2 * 0.36 * windSpeed)) ** (1 / 3) * age ** (2 / 3);
  return (still ** -4 + bent ** -4) ** -0.25;
}

/** Radius in metres of the plume where it has risen `z`: 0.12 z upright, 0.6 z bent over. */
export function plumeRadius(z, heatReleaseKw, windSpeed = 0, source = 0.05) {
  const c = PLUME_SPEED * (0.7 * heatReleaseKw) ** (1 / 3);
  const w = c * Math.max(0.05, z) ** (-1 / 3);
  const bent = windSpeed / (windSpeed + w);
  return source + (0.16 + 0.34 * bent) * z;
}

/** Temperature in kelvin of a glowing ember after `age` seconds of cooling. */
export const emberTemperature = (age, start = 1250, seconds = 1.1) => 600 + (start - 600) * Math.exp(-Math.max(0, age) / seconds);

/** Visible glow 0..1 of an ember: nothing is seen below about 800 K. */
export const emberGlow = (kelvin) => clamp((kelvin - 800) / 420, 0, 1) ** 1.5;

/**
 * Path of a light glowing fragment: thrown out with the pops, dragged toward the speed of
 * the air around it within `lag` seconds, then sinking at its own fall speed.
 */
export function emberPath(age, origin, launch, air, { lag = 0.28, fall = 0.9 } = {}, out = [0, 0, 0]) {
  const s = lag * (1 - Math.exp(-age / lag));
  out[0] = origin[0] + air[0] * (age - s) + launch[0] * s;
  out[1] = origin[1] + (air[1] - fall) * (age - s) + launch[1] * s;
  out[2] = origin[2] + air[2] * (age - s) + launch[2] * s;
  return out;
}

/**
 * Zero-GC visitor over the pops of a wood fire in [t0, t1): calls `visit(time, strength, sparks)`.
 * Shared by `firePops` and `createEmbers` so picture and exported cues always match.
 */
export function forEachFirePop(t0, t1, { heatReleaseKw = 32, moisture = 0.4, seed = 1 } = {}, visit) {
  const cell = 0.5;
  const chance = clamp(0.10 + 0.22 * moisture + 0.05 * Math.log10(1 + heatReleaseKw), 0, 0.6);
  for (let n = Math.floor(t0 / cell); n <= Math.floor(t1 / cell); n++) {
    if (hash2(n, 3, seed) >= chance) continue;
    const time = (n + 0.1 + 0.8 * hash2(n, 5, seed)) * cell;
    if (time < t0 || time >= t1) continue;
    const strength = 0.25 + 0.75 * hash2(n, 7, seed) ** 2;
    visit(time, strength, 1 + Math.floor(4 * strength));
  }
}

/**
 * Pops of a wood fire: a bounded list of `{ time, strength, sparks }` in [t0, t1). Damp wood
 * and bigger fires pop more. Each pop throws the embers drawn at that moment, so picture and
 * any later sound cue share one list.
 */
export function firePops(t0, t1, opts = {}) {
  const out = [];
  forEachFirePop(t0, t1, opts, (time, strength, sparks) => out.push({ time, strength, sparks }));
  return out;
}

/** Slow crackle level 0..1 of a wood fire at time `t`, without the single pops. */
export function crackleLevel(t, { heatReleaseKw = 32, moisture = 0.4, seed = 1 } = {}) {
  const base = clamp(0.12 + 0.16 * Math.log10(1 + heatReleaseKw), 0, 0.7) * (0.6 + 0.8 * moisture);
  return clamp(base * (1 + 0.25 * Math.sin(TAU * 0.11 * t + seed) + 0.15 * Math.sin(TAU * 0.29 * t + 2.1 * seed)), 0, 1);
}
