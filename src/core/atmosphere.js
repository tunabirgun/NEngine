/**
 * NEngine Fog, Aerial Perspective & Physically Scaled Light Shafts (Opt-In)
 *
 * Extinction follows Koschmieder: beta = 3.912 / V for visibility V at 2 percent contrast.
 * Thin haze scatters blue more strongly; fog is grey. A stage a few metres deep shows no
 * real haze, so `distanceScale` stretches the optical path. It is a stated stylisation:
 * 1 is physical, larger values read as a deeper scene.
 *
 * The camera is orthographic, so the view direction, and with it the scattering phase, is
 * constant over the frame and folds into one airlight colour.
 */

import { clamp, DEG, hash2, lerp } from './math.js';
import { linearLuminance, peakNormalize } from './light_color.js';

export const KOSCHMIEDER = 3.912;
export const FOG_VISIBILITY_LIMIT = 1000;

export const ATMOSPHERE_PRESETS = Object.freeze({
  clear: Object.freeze({ visibility: 40000, scaleHeight: 0, distanceScale: 1, basis: 'compiled' }),
  haze: Object.freeze({ visibility: 8000, scaleHeight: 0, distanceScale: 60, basis: 'design' }),
  mist: Object.freeze({ visibility: 1500, scaleHeight: 6, distanceScale: 12, basis: 'design' }),
  fog: Object.freeze({ visibility: 160, scaleHeight: 4, distanceScale: 1.5, basis: 'design' }),
  dense_fog: Object.freeze({ visibility: 50, scaleHeight: 5, distanceScale: 1, basis: 'design' }),
});

/** Extinction coefficient per metre at 550 nm for a meteorological visibility in metres. */
export function extinctionFromVisibility(visibility) {
  if (typeof visibility !== 'number' || !Number.isFinite(visibility) || visibility <= 0) {
    throw new RangeError(`extinctionFromVisibility: visibility must be a positive number of metres (got ${String(visibility)})`);
  }
  return KOSCHMIEDER / visibility;
}

/** Transmittance over `distance` metres at the given visibility. */
export const fogTransmittance = (visibility, distance) =>
  Math.exp(-extinctionFromVisibility(visibility) * Math.max(0, distance));

/** Henyey-Greenstein phase function per steradian. */
export function phaseHG(cosTheta, g = 0.75) {
  return (1 - g * g) / (4 * Math.PI * (1 + g * g - 2 * g * cosTheta) ** 1.5);
}

/**
 * Builds the `atmosphere` entry of a lighting state.
 *
 *   preset or visibility (m), scaleHeight (m, 0 = uniform), distanceScale
 *   start            metres past the focus plane where the optical path begins
 *   backgroundDistance   optical path applied to the backdrop; 0 leaves the sky untouched
 *   daylight, exposure   light the air; or pass `airlight` (linear RGB radiance) directly
 *   viewAzimuth, viewElevation   camera angles in degrees, for forward scattering
 *   tone             colour mapping shared with the lights (`lighting.tone`)
 *   banks            drifting fog banks from `evalFogBanks`, for rigs created with
 *                    `atmosphere: { banks: n }`
 */
export function createAtmosphereState(opts = {}) {
  const fn = 'createAtmosphereState';
  const preset = opts.preset === undefined ? ATMOSPHERE_PRESETS.haze : ATMOSPHERE_PRESETS[opts.preset];
  if (!preset) {
    throw new RangeError(`${fn}: unknown preset "${String(opts.preset)}" (expected ${Object.keys(ATMOSPHERE_PRESETS).join(', ')})`);
  }
  const {
    visibility = preset.visibility,
    scaleHeight = preset.scaleHeight,
    distanceScale = preset.distanceScale,
    baseY = 0,
    start = -2,
    backgroundDistance = visibility < FOG_VISIBILITY_LIMIT ? 120 : 0,
    daylight = null,
    exposure = null,
    airlight = null,
    viewAzimuth = 0,
    tone = (c) => c,
    viewElevation = 0,
    anisotropy = 0.72,
    banks = null,
  } = opts;
  const beta = extinctionFromVisibility(visibility);
  if (!(scaleHeight >= 0) || !(distanceScale > 0) || !(backgroundDistance >= 0) || !Number.isFinite(start)) {
    throw new RangeError(`${fn}: scaleHeight and backgroundDistance must be >= 0, distanceScale > 0, start finite`);
  }
  // Angstrom exponent: grey droplets in fog, about 1.3 for clear-air aerosol.
  const alpha = 1.3 * clamp((Math.log10(visibility) - 3) / 1.2);
  const extinction = [635, 545, 455].map((l) => beta * (545 / l) ** alpha);

  let air = airlight ? [airlight[0], airlight[1], airlight[2]] : [0, 0, 0];
  if (!airlight && daylight) {
    if (!exposure) throw new RangeError(`${fn}: exposure is required when daylight drives the airlight`);
    const el = viewElevation * DEG;
    const az = viewAzimuth * DEG;
    // Direction light travels to reach the camera, against the sun's travel direction.
    const toCamera = [Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)];
    const forward = -(toCamera[0] * daylight.sunDir[0] + toCamera[1] * daylight.sunDir[1] + toCamera[2] * daylight.sunDir[2]);
    const sun = daylight.sunLux * phaseHG(forward, anisotropy);
    const dome = (0.55 * daylight.skyLux) / Math.PI + (0.12 * daylight.totalLux) / Math.PI;
    const sunTone = tone(daylight.sunColor);
    const skyTone = tone(daylight.skyColor);
    const sy = linearLuminance(sunTone);
    const ky = linearLuminance(skyTone);
    air = [0, 1, 2].map((c) => exposure.scale * ((sun * sunTone[c]) / sy + (dome * skyTone[c]) / ky));
  }
  return {
    extinction,
    airlight: air,
    scaleHeight,
    baseY,
    start,
    distanceScale,
    backgroundDistance,
    ...(banks ? { banks } : {}),
  };
}

/** Crossfades two atmosphere states; a missing side fades its extinction to zero. */
export function blendAtmosphere(a, b, u) {
  const w = clamp(u);
  if (!a && !b) return null;
  const from = a || { ...b, extinction: [0, 0, 0] };
  const to = b || { ...a, extinction: [0, 0, 0] };
  const v3 = (p, q) => [lerp(p[0], q[0], w), lerp(p[1], q[1], w), lerp(p[2], q[2], w)];
  return {
    extinction: v3(from.extinction, to.extinction),
    airlight: v3(from.airlight, to.airlight),
    scaleHeight: lerp(from.scaleHeight, to.scaleHeight, w),
    baseY: lerp(from.baseY, to.baseY, w),
    start: lerp(from.start, to.start, w),
    distanceScale: lerp(from.distanceScale, to.distanceScale, w),
    backgroundDistance: lerp(from.backgroundDistance, to.backgroundDistance, w),
    ...(from.banks || to.banks ? { banks: blendBanks(from.banks || [], to.banks || [], w) } : {}),
  };
}

function blendBanks(a, b, w) {
  return Array.from({ length: Math.max(a.length, b.length) }, (_, i) => {
    const p = a[i] || { ...b[i], density: 0 };
    const q = b[i] || { ...a[i], density: 0 };
    const v3 = (k) => [0, 1, 2].map((c) => lerp(p[k][c], q[k][c], w));
    return { pos: v3('pos'), size: v3('size'), density: lerp(p.density, q.density, w) };
  });
}

export const FOG_BANK_SLOTS = 4;

/**
 * Slow banks of ground fog carried by the wind: soft ellipsoids a few metres long that cross
 * `area` (`{ minX, maxX, minZ, maxZ }`), fading in and out beyond its edges. `density` is the
 * optical depth per metre at a bank's heart. Writes into `out` and returns it.
 */
export function evalFogBanks(t, { wind, area, count = 3, density = 0.5, height = 0.55, length = 2.6, baseY = 0, seed = 1 }, out = []) {
  if (!wind?.isWindField) throw new RangeError('evalFogBanks: wind must be a wind field');
  if (!Number.isInteger(count) || count < 1 || count > FOG_BANK_SLOTS) throw new RangeError(`evalFogBanks: count must be an integer in [1, ${FOG_BANK_SLOTS}]`);
  wind.heading(t, _heading);
  const [hx, , hz] = _heading;
  const cx = 0.5 * (area.minX + area.maxX);
  const cz = 0.5 * (area.minZ + area.maxZ);
  const along = Math.abs(hx) * (area.maxX - area.minX) + Math.abs(hz) * (area.maxZ - area.minZ);
  const across = Math.abs(hz) * (area.maxX - area.minX) + Math.abs(hx) * (area.maxZ - area.minZ);
  // Banks creep even in still air: cold air drains slowly.
  const speed = Math.max(0.12, wind.mean(1, t));
  const span = along + 4 * length;
  for (let i = 0; i < count; i++) {
    const bank = out[i] || (out[i] = { pos: [0, 0, 0], size: [1, 1, 1], density: 0 });
    const q = (speed * t) / span + (i + 0.35 * hash2(i, 3, seed)) / count;
    const n = Math.floor(q);
    const u = q - n;
    const s = (u - 0.5) * span;
    const c = (hash2(i, n, seed + 5) - 0.5) * across * 0.8;
    const size = 0.75 + 0.5 * hash2(i, n, seed + 7);
    bank.pos[0] = cx + hx * s - hz * c;
    bank.pos[1] = baseY + 0.25 * height;
    bank.pos[2] = cz + hz * s + hx * c;
    bank.size[0] = length * size * (0.65 + 0.35 * Math.abs(hx));
    bank.size[1] = height * (0.8 + 0.4 * hash2(i, n, seed + 11));
    bank.size[2] = length * size * (0.65 + 0.35 * Math.abs(hz));
    const edge = clamp(Math.min(u, 1 - u) / 0.18);
    bank.density = density * edge * edge * (3 - 2 * edge);
  }
  out.length = count;
  return out;
}
const _heading = [0, 0, 0];

/**
 * Light-path beam whose strength follows the air it crosses, for the existing beam slots.
 *
 * In-scattered luminance across a shaft of `radius` is E * beta * p(theta) * path. The
 * result is expressed as the `alpha` of a `composeLighting` beam, so it still passes
 * through the mood's `air.beam` factor (`airBeam`, 0.085 for daylight moods).
 */
export function physicalBeam({
  from, to, radius, lux, exposure, visibility = 400, color = [1, 1, 1],
  topRadius = undefined, scatterAngle = 1.2, airBeam = 0.085, maxAlpha = 3,
}) {
  const fn = 'physicalBeam';
  if (!Array.isArray(from) || !Array.isArray(to)) throw new RangeError(`${fn}: from and to must be positions`);
  if (!(radius > 0) || !(lux >= 0) || !(exposure?.scale > 0) || !(airBeam > 0)) {
    throw new RangeError(`${fn}: radius, exposure, and airBeam must be positive and lux non-negative`);
  }
  const beta = extinctionFromVisibility(visibility);
  const luminance = lux * exposure.scale * beta * phaseHG(Math.cos(scatterAngle)) * 2 * radius;
  return {
    from,
    to,
    radius,
    topRadius: topRadius ?? radius,
    color: peakNormalize(color),
    alpha: Math.min(maxAlpha, luminance / airBeam),
  };
}

/** GLSL for the finish pass; compiled only when the rig opts in (`NX_ATMOSPHERE`). */
export const ATMOSPHERE_UNIFORMS_GLSL = `
uniform vec3 uFogBeta, uFogAir, uFogRow;
uniform vec4 uFogShape;
uniform float uFogScale, uFogSky;
vec3 applyAtmosphere(vec3 c, float viewDepth, float ndcY, float background) {
  float path = max(0.0, viewDepth - uFogShape.x) * uFogScale;
  if (uFogShape.z > 0.0) {
    // Exponential height falloff integrated along the constant view direction.
    float y = uFogRow.x + uFogRow.y * ndcY + uFogRow.z * viewDepth - uFogShape.y;
    float q = -uFogRow.z / uFogShape.z;
    float len = max(0.0, viewDepth - uFogShape.x);
    float seg = abs(q) * len < 1e-3 ? len : (1.0 - exp(-q * len)) / q;
    path = exp(-max(y, 0.0) / uFogShape.z) * max(0.0, seg) * uFogScale;
  }
  path = mix(path, uFogSky, background);
  vec3 t = exp(-uFogBeta * path);
  return c * t + uFogAir * (1.0 - t);
}`;

/**
 * GLSL for fog banks, compiled only for rigs with bank slots. Each bank is a Gaussian
 * ellipsoid; its optical depth along the view ray up to the visible surface has a closed
 * form, so banks wrap correctly around everything standing in them.
 */
export const fogBankGlsl = (count) => `
uniform vec3 uRayOrigin, uRayX, uRayY, uRayDir;
uniform vec4 uBankPos[${count}];
uniform vec3 uBankSize[${count}];
float bankErf(float x) {
  float a = 0.147, x2 = x * x;
  return sign(x) * sqrt(1.0 - exp(-x2 * (1.2732395 + a * x2) / (1.0 + a * x2)));
}
vec3 applyBanks(vec3 c, float depth, vec2 ndc) {
  vec3 o = uRayOrigin + uRayX * ndc.x + uRayY * ndc.y;
  float tau = 0.0;
  for (int i = 0; i < ${count}; i++) {
    if (uBankPos[i].w <= 0.0) continue;
    vec3 a = (o - uBankPos[i].xyz) / uBankSize[i];
    vec3 d = uRayDir / uBankSize[i];
    float A = dot(d, d), B = dot(a, d), C = dot(a, a);
    float root = sqrt(A);
    tau += uBankPos[i].w * exp(B * B / A - C) * (0.8862269 / root) * (bankErf(root * depth + B / root) - bankErf(B / root));
  }
  float t = exp(-max(0.0, tau));
  return c * t + uFogAir * (1.0 - t);
}`;
