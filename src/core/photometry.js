/**
 * NEngine Photometric Units & Scene-Referred Exposure (Pure CPU, Allocation-Free Scalars)
 *
 * SI photometry for the emitter shapes the engine uses, plus the one scalar that maps
 * illuminance in lux onto engine light units:
 *   - flux (lm), intensity (cd), illuminance (lx), and luminance (cd/m^2, "nits")
 *   - three.js conventions: point and spot intensity in cd, rectangular area lights in nits
 *   - exposure values from incident light, EV100 = log2(E / 2.5) for C = 250
 *
 * Every function is a pure scalar mapping. Nothing here changes an authored mood; callers
 * opt in by asking for a physical value.
 */

export const FULL_SPHERE = 4 * Math.PI;
export const FOOTCANDLE_LUX = 10.76391;
export const INCIDENT_CALIBRATION = 2.5;
// Linear level where the display shoulder begins; mirrors `SHOULDER_KNEE` without importing it.
export const EXPOSURE_KNEE = 0.62;
// Brightest diffuse reflectance expected to sit exactly on that knee.
export const REFERENCE_ALBEDO = 0.8;

export const EMITTER_SHAPES = Object.freeze(['point', 'flame', 'sphere', 'disc', 'rect', 'tube', 'cone']);

function positive(value, label, fn, allowZero = false) {
  if (typeof value !== 'number' || !Number.isFinite(value) || (allowZero ? value < 0 : value <= 0)) {
    throw new RangeError(`${fn}: ${label} must be a finite ${allowZero ? 'non-negative' : 'positive'} number (got ${String(value)})`);
  }
  return value;
}

/** Solid angle in steradians of a cone with the given half angle in radians. */
export function coneSolidAngle(halfAngle) {
  positive(halfAngle, 'halfAngle', 'coneSolidAngle');
  return 2 * Math.PI * (1 - Math.cos(Math.min(halfAngle, Math.PI)));
}

/**
 * Effective solid angle linking flux to peak intensity for one emitter shape.
 * Flat Lambertian faces give flux = pi * I; a side-emitting tube gives pi^2 * I.
 */
export function emitterSolidAngle(shape = 'point', halfAngle = undefined) {
  if (!EMITTER_SHAPES.includes(shape)) {
    throw new RangeError(`emitterSolidAngle: unknown shape "${String(shape)}" (expected ${EMITTER_SHAPES.join(', ')})`);
  }
  if (shape === 'disc' || shape === 'rect') return Math.PI;
  if (shape === 'tube') return Math.PI * Math.PI;
  if (shape === 'cone') return coneSolidAngle(halfAngle ?? 0.6);
  return FULL_SPHERE;
}

/** Luminous area in square metres: projected area for volumes, face area for flat emitters. */
export function emitterArea(shape, width, height = width) {
  positive(width, 'width', 'emitterArea');
  positive(height, 'height', 'emitterArea');
  if (shape === 'disc' || shape === 'sphere' || shape === 'flame' || shape === 'point' || shape === 'cone') {
    return (Math.PI / 4) * width * height;
  }
  return width * height;
}

export const lumensToCandela = (lumens, solidAngle = FULL_SPHERE) =>
  positive(lumens, 'lumens', 'lumensToCandela', true) / positive(solidAngle, 'solidAngle', 'lumensToCandela');

export const candelaToLumens = (candela, solidAngle = FULL_SPHERE) =>
  positive(candela, 'candela', 'candelaToLumens', true) * positive(solidAngle, 'solidAngle', 'candelaToLumens');

export const nitsToCandela = (nits, area) =>
  positive(nits, 'nits', 'nitsToCandela', true) * positive(area, 'area', 'nitsToCandela');

export const candelaToNits = (candela, area) =>
  positive(candela, 'candela', 'candelaToNits', true) / positive(area, 'area', 'candelaToNits');

/** Flux of a one-sided Lambertian face, pi * L * A. */
export const nitsToLumens = (nits, area) => Math.PI * nitsToCandela(nits, area);

/** Inverse of `nitsToLumens`: luminance a flat face needs to emit the given flux. */
export const lumensToNits = (lumens, area) =>
  positive(lumens, 'lumens', 'lumensToNits', true) / (Math.PI * positive(area, 'area', 'lumensToNits'));

/** Inverse-square illuminance, E = I cos(theta) / d^2. */
export function luxAtDistance(candela, distance, cosTheta = 1) {
  positive(candela, 'candela', 'luxAtDistance', true);
  positive(distance, 'distance', 'luxAtDistance');
  return (candela * Math.max(0, cosTheta)) / (distance * distance);
}

export function candelaForLux(lux, distance, cosTheta = 1) {
  positive(lux, 'lux', 'candelaForLux', true);
  positive(distance, 'distance', 'candelaForLux');
  positive(cosTheta, 'cosTheta', 'candelaForLux');
  return (lux * distance * distance) / cosTheta;
}

/**
 * Mean indirect illuminance from multiple diffuse reflections in a closed room
 * (integrating-sphere estimate): E = flux * rho / (A * (1 - rho)).
 */
export function interreflectedLux(lumens, surfaceArea, reflectance = 0.35) {
  positive(lumens, 'lumens', 'interreflectedLux', true);
  positive(surfaceArea, 'surfaceArea', 'interreflectedLux');
  if (!(reflectance >= 0 && reflectance < 1)) {
    throw new RangeError(`interreflectedLux: reflectance must be in [0, 1) (got ${String(reflectance)})`);
  }
  return (lumens * reflectance) / (surfaceArea * (1 - reflectance));
}

/** Width of the umbra-to-light transition, source size * receiver gap / occluder distance. */
export function penumbraWidth(sourceSize, occluderDistance, receiverGap) {
  positive(sourceSize, 'sourceSize', 'penumbraWidth', true);
  positive(occluderDistance, 'occluderDistance', 'penumbraWidth');
  positive(receiverGap, 'receiverGap', 'penumbraWidth', true);
  return (sourceSize * receiverGap) / occluderDistance;
}

export const luxToEv100 = (lux) => Math.log2(positive(lux, 'lux', 'luxToEv100') / INCIDENT_CALIBRATION);

export function ev100ToLux(ev) {
  if (!Number.isFinite(ev)) throw new RangeError(`ev100ToLux: ev must be finite (got ${String(ev)})`);
  return INCIDENT_CALIBRATION * 2 ** ev;
}

/**
 * Scene-referred exposure for `keyLux` of total light on a surface facing the key.
 *
 * `scale` converts lux (directional), candela (point, spot), or nits (area) into engine
 * intensity so a `REFERENCE_ALBEDO` surface facing the key lands on the display shoulder
 * knee. `biasStops` moves the whole scene: negative values keep night scenes dark.
 */
export function createExposure({ keyLux, biasStops = 0, knee = EXPOSURE_KNEE, albedo = REFERENCE_ALBEDO } = {}) {
  positive(keyLux, 'keyLux', 'createExposure');
  positive(knee, 'knee', 'createExposure');
  positive(albedo, 'albedo', 'createExposure');
  if (!Number.isFinite(biasStops)) throw new RangeError('createExposure: biasStops must be finite');
  const scale = ((Math.PI * knee) / (albedo * keyLux)) * 2 ** biasStops;
  return Object.freeze({
    keyLux,
    biasStops,
    knee,
    albedo,
    scale,
    ev100: luxToEv100(keyLux) - biasStops,
  });
}

/** Blends two exposures in stops so a fade from noon to candlelight is perceptually even. */
export function blendExposure(a, b, u) {
  const w = Math.min(1, Math.max(0, u));
  if (w <= 0) return a;
  if (w >= 1) return b;
  return createExposure({
    keyLux: a.keyLux ** (1 - w) * b.keyLux ** w,
    biasStops: a.biasStops + (b.biasStops - a.biasStops) * w,
    knee: a.knee + (b.knee - a.knee) * w,
    albedo: a.albedo + (b.albedo - a.albedo) * w,
  });
}
