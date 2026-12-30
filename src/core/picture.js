/** Scene-linear controls. Everything here is JSON-safe for capture workers. */
import * as T from './three.js';
import { extinctionFromVisibility } from './atmosphere.js';

const presets = entries => Object.freeze(Object.fromEntries(Object.entries(entries).map(([key, spec]) => [
  key, Object.freeze(Object.fromEntries(Object.entries(spec).map(([k, v]) => [k, Array.isArray(v) ? Object.freeze(v) : v]))),
])));

export const COLOR_GRADES = presets({
  neutral: {},
  amber: { temperature: 0.32, contrast: 1.06, saturation: 0.94, highlights: [0.12, 0.04, -0.08] },
  dusk: { exposure: -0.25, temperature: -0.12, shadows: [-0.25, 0, 0.24], highlights: [0.22, 0.02, -0.12] },
  silver: { saturation: 0, contrast: 1.12, exposure: 0.08 },
});

export const SCATTERING_PRESETS = presets({
  daylight: { visibility: 6000, distanceScale: 18, rayleigh: 0.52 },
  dust: { visibility: 850, distanceScale: 6, rayleigh: 0.12, anisotropy: 0.68, sky: [0.67, 0.51, 0.36] },
  valley: { visibility: 140, distanceScale: 2, rayleigh: 0.18, scaleHeight: 2.2, sky: [0.52, 0.63, 0.76] },
});

export const OCCLUSION_PRESETS = presets({
  balanced: { radius: 0.35, strength: 0.85, contact: 0.45, bias: 0.001, quality: 'balanced' },
  fine: { radius: 0.22, strength: 1, contact: 0.35, bias: 0.0006, quality: 'fine' },
  broad: { radius: 0.85, strength: 0.75, contact: 0.55, bias: 0.002, quality: 'fine' },
});

function settings(name, table, fallback, input, defaults) {
  const options = input === true ? {} : typeof input === 'string' ? { preset: input } : input;
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new TypeError(name + ': expected preset or options');
  const selected = options.preset ?? fallback;
  if (typeof selected !== 'string' || !Object.hasOwn(table, selected)) throw new RangeError(name + ': unknown preset');
  const out = { ...defaults, ...table[selected] };
  for (const [key, value] of Object.entries(options)) {
    if (key === 'preset') continue;
    if (!Object.hasOwn(out, key)) throw new TypeError(name + ': unknown option ' + key);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function range(value, low, high, key) {
  if (!Number.isFinite(value) || value < low || value > high) throw new RangeError(key + ' must be between ' + low + ' and ' + high);
  return value;
}

function rgb(v, min, max, key) {
  if (!Array.isArray(v) || v.length !== 3) throw new TypeError(key + ' must be an RGB triple');
  return Object.freeze(Array.from(v, x => range(x, min, max, key)));
}

export function normalizeAmbientOcclusion(input) {
  if (input == null) return null;
  if (input === false) return Object.freeze({ ...OCCLUSION_PRESETS.balanced, strength: 0, contact: 0 });
  const o = settings('ambientOcclusion', OCCLUSION_PRESETS, 'balanced', input);
  range(o.radius, 0.001, 100, 'ambientOcclusion.radius');
  range(o.strength, 0, 4, 'ambientOcclusion.strength');
  range(o.contact, 0, 1.5, 'ambientOcclusion.contact');
  range(o.bias, 0, o.radius, 'ambientOcclusion.bias');
  if (!['balanced', 'fine'].includes(o.quality)) throw new RangeError('ambientOcclusion.quality must be balanced or fine');
  return Object.freeze(o);
}

export function normalizeColorGrade(input) {
  if (input == null || input === false) return null;
  const g = settings('colorGrade', COLOR_GRADES, 'neutral', input, {
    exposure: 0, contrast: 1, saturation: 1, temperature: 0, tint: 0,
    shadows: [0, 0, 0], highlights: [0, 0, 0],
  });
  range(g.exposure, -12, 12, 'colorGrade.exposure');
  range(g.contrast, 0.1, 3, 'colorGrade.contrast');
  range(g.saturation, 0, 3, 'colorGrade.saturation');
  for (const k of ['temperature', 'tint']) range(g[k], -1, 1, 'colorGrade.' + k);
  for (const k of ['shadows', 'highlights']) g[k] = rgb(g[k], -3, 3, 'colorGrade.' + k);
  return Object.freeze(g);
}

export function normalizeScattering(input) {
  if (input == null || input === false) return null;
  const a = settings('scattering', SCATTERING_PRESETS, 'daylight', input, {
    start: -2, baseY: 0, scaleHeight: 0, backgroundDistance: 0, anisotropy: 0.55,
    sky: [0.42, 0.57, 0.8], sunStrength: 0.20, sunDirection: null,
  });
  range(a.visibility, 0.1, 1e7, 'scattering.visibility');
  range(a.distanceScale, 0, 1e4, 'scattering.distanceScale');
  for (const k of ['baseY', 'start']) range(a[k], -1e6, 1e6, 'scattering.' + k);
  for (const k of ['scaleHeight', 'backgroundDistance']) range(a[k], 0, 1e6, 'scattering.' + k);
  range(a.anisotropy, -0.95, 0.95, 'scattering.anisotropy');
  range(a.rayleigh, 0, 1, 'scattering.rayleigh');
  range(a.sunStrength, 0, 100, 'scattering.sunStrength');
  a.sky = rgb(a.sky, 0, 100, 'scattering.sky');
  if (a.sunDirection != null) {
    a.sunDirection = rgb(a.sunDirection, -1e6, 1e6, 'scattering.sunDirection');
    if (Math.hypot(...a.sunDirection) < 1e-8) throw new RangeError('scattering.sunDirection must be nonzero');
  }
  return Object.freeze(a);
}

// Apply the grade after linear sample averaging, before the highlight
// shoulder, captions and overlays. Contrast is pivoted at 18% grey.
export function gradeUniforms(g) {
  const t = g.temperature * 0.55, m = g.tint * 0.35;
  return {
    uWhite: { value: new T.Vector3(2 ** (t + m), 2 ** -m, 2 ** (m - t)).multiplyScalar(2 ** g.exposure) },
    uGrade: { value: new T.Vector2(g.contrast, g.saturation) },
    uShadows: { value: new T.Vector3(...g.shadows) },
    uHighlights: { value: new T.Vector3(...g.highlights) },
  };
}

export const GRADE_GLSL = `
uniform vec3 uWhite, uShadows, uHighlights;
uniform vec2 uGrade;
vec3 gradePicture(vec3 c) {
  const vec3 luma = vec3(0.2126, 0.7152, 0.0722);
  c *= uWhite;
  float y = dot(c, luma);
  c *= exp2(mix(uShadows, uHighlights, smoothstep(0.04, 0.64, y)));
  y = dot(c, luma);
  c = max(vec3(0.0), mix(vec3(y), c, uGrade.y));
  return c * pow(max(1e-6, y / 0.18), uGrade.x - 1.0);
}
`;

// Extinction is specified at green. The molecular term follows wavelength^-4,
// the aerosol term is spectrally neutral. Sky radiance is diffuse fill.
export function scatteringUniforms(a) {
  const beta = extinctionFromVisibility(a.visibility);
  return {
    uViewToWorld: { value: new T.Matrix4() },
    uAirParams: { value: new T.Vector4(a.baseY, a.scaleHeight, a.distanceScale, a.backgroundDistance) },
    uAirStart: { value: 0 },
    uAirSky: { value: new T.Vector3(...a.sky) },
    uSunAxis: { value: new T.Vector3() },
    uSunRadiance: { value: new T.Vector3() },
    uRayleigh: { value: new T.Vector3(...[635, 545, 455].map(w => beta * a.rayleigh * (545 / w) ** 4)) },
    uMie: { value: new T.Vector2(beta * (1 - a.rayleigh), a.anisotropy) },
  };
}

export function updateScattering(u, a, camera, distance, key) {
  u.uViewToWorld.value.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
  u.uAirStart.value = Math.max(0, distance + a.start - camera.near);
  const dir = u.uSunAxis.value;
  if (a.sunDirection) dir.fromArray(a.sunDirection);
  else if (key) dir.setFromMatrixPosition(key.matrixWorld).sub(key.target.getWorldPosition(sunTarget));
  else dir.set(0, 1, 0);
  dir.normalize();
  const radiance = u.uSunRadiance.value;
  if (key) radiance.set(key.color.r, key.color.g, key.color.b).multiplyScalar(key.visible ? key.intensity : 0);
  else radiance.setScalar(1);
  radiance.multiplyScalar(a.sunStrength);
}
const sunTarget = new T.Vector3();

// Reconstruct the actual sample ray after camera jitter. The integral of
// exp(-max(h,0)/H) is split at the base plane to avoid overflow below it.
export const SCATTERING_GLSL = `
uniform mat4 uViewToWorld;
uniform vec4 uAirParams;
uniform float uAirStart;
uniform vec3 uAirSky, uSunAxis, uSunRadiance, uRayleigh;
uniform vec2 uMie;
vec3 airPoint(float d) {
  vec4 p = uViewToWorld * vec4(2.0 * v - 1.0, d, 1.0);
  return p.xyz / p.w;
}
float airDensity(float a, float b, float H) {
  if (H <= 0.0) return 1.0;
  float lo = min(a,b), hi = max(a,b);
  if (hi <= 0.0) return 1.0;
  float above = max(lo, 0.0);
  float q = (hi - above) / H;
  float average = exp(-above/H) * (q < 0.001 ? 1.0 - q * 0.5 : (1.0 - exp(-q)) / q);
  return lo >= 0.0 ? average : (average * hi - lo) / (hi - lo);
}
vec3 scatterLight(vec3 c, float depth) {
  vec3 start = airPoint(-1.0);
  vec3 ray = airPoint(2.0 * depth - 1.0) - start;
  float len = length(ray);
  if (len < 1e-6) return c;
  vec3 dir = ray / len;
  float span = depth >= 1.0 ? uAirParams.w : max(0.0, len - uAirStart);
  float y = start.y + dir.y * uAirStart - uAirParams.x;
  float path = span * uAirParams.z * airDensity(y, y + dir.y * span, uAirParams.y);
  if (path <= 0.0) return c;
  float mu = clamp(dot(dir, uSunAxis), -1.0, 1.0);
  float g = uMie.y;
  // Phase functions normalized to unit spherical mean.
  float molecular = 0.75 * (1.0 + mu * mu);
  float aerosol = (1.0 - g*g) / pow(max(1e-5, 1.0 + g*g - 2.0*g*mu), 1.5);
  vec3 extinction = uRayleigh + vec3(uMie.x);
  vec3 source = uAirSky + uSunRadiance * (uRayleigh*molecular + vec3(uMie.x*aerosol)) / extinction;
  return mix(source, c, exp(-extinction * path));
}
`;
