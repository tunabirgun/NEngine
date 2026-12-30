/**
 * NEngine Fixed-Slot Physically-Motivated Chiaroscuro Lighting Rig & Volumetric FX
 *
 * Constant 13-slot light pool allocated once at startup:
 *   1 Hemisphere + 2 Directional + 8 Point + 2 Shadow-Casting Spot
 * Unused slots remain bound at `intensity = 0` so zero Metal PSO / WebGL2
 * shader recompilations occur across room or mood transitions.
 *
 * Includes texel-snapped camera-tracking 4096x4096 key shadows + dual 2048x2048
 * shadow-casting practical spotlights, high-contrast chiaroscuro mood presets
 * with inverse-square (`decay = 2.0`) practical falloff (clamped cleanly under
 * the 243 sRGB display shoulder), and physically-motivated depth-tested
 * volumetric light shafts with source-aperture glow, inverse-distance path
 * attenuation, soft cylindrical view-angle scattering, and configurable taper.
 */

import * as T from './three.js';
import { clamp, lerp, mixOklab, hexToLinear, DEG } from './math.js';
import { createAreaLightPool } from './area_lights.js';
import { blendAtmosphere, FOG_BANK_SLOTS } from './atmosphere.js';
import { applyShaft, blendShaft, createShaftPool } from './window_light.js';
import { centeredDisk, orientShadowCamera, shadowOptions, snapShadowTarget } from './shadow_mapping.js';

export const LIGHT_SLOTS = Object.freeze({ hemi: 1, dir: 2, point: 8, spot: 2 });
export const SPOT_SLOTS_MAX = 3;
export const FX_SLOTS = Object.freeze({ beams: 6, ribbons: 6 });
export const SHADOW_MAP_SIZE = 4096;

const lin = (hex) => hexToLinear(hex);

const direction = (azimuth, elevation) => {
  const az = azimuth * DEG;
  const el = elevation * DEG;
  return [Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)];
};

const mood = (label, hemi, key, fill, practical, air = {}) =>
  Object.freeze({
    label,
    hemi: Object.freeze({ sky: lin(hemi[0]), ground: lin(hemi[1]), intensity: hemi[2] }),
    key: Object.freeze({ color: lin(key[0]), intensity: key[1], dir: direction(key[2], key[3]) }),
    fill: Object.freeze({ color: lin(fill[0]), intensity: fill[1], dir: direction(fill[2], fill[3]) }),
    practical: Object.freeze({
      color: lin(practical[0]),
      intensity: practical[1],
      distance: practical[2],
      decay: practical[3] ?? 2.0,
    }),
    air: Object.freeze({ beam: air.beam ?? 0.08, ribbon: air.ribbon ?? 0.22 }),
  });

const _clinicalGlass = mood(
  'Clinical Fresnel Glass',
  ['#A8B9C7', '#293038', 0.46],
  ['#E8F1F8', 1.74, -24, 58],
  ['#9BC0DC', 0.56, 138, 24],
  ['#D6E5F2', 5.2, 3.9, 2.0],
  { beam: 0.088, ribbon: 0.22 },
);

const _gaslitArchive = mood(
  'Gaslit Archive',
  ['#A69072', '#221B14', 0.36],
  ['#ECC680', 1.58, -48, 44],
  ['#83A7C4', 0.48, 118, 24],
  ['#EBC47E', 7.6, 4.3, 2.0],
  { beam: 0.102, ribbon: 0.28 },
);

const _sandstoneDais = mood(
  'Sandstone Dais',
  ['#D2C3A8', '#3E352B', 0.52],
  ['#FAE5BF', 2.15, -28, 38],
  ['#9DBCD6', 0.54, 148, 30],
  ['#F2D29A', 5.6, 4.1, 2.0],
  { beam: 0.085, ribbon: 0.22 },
);

// Nocturnal outdoor courtyard: restrained moonlit ambient bounce so directional
// moonlight shadows, pedestal spot pool, and warm inverse-square lantern glow
// carve unmistakable chiaroscuro depth while keeping sRGB <= 243 via shoulder.
const _twilightGrove = mood(
  'Twilight Grove',
  ['#95AFC6', '#2A2724', 0.46],
  ['#D8E9F8', 2.06, 52, 46],
  ['#9FC4E2', 0.58, -112, 24],
  ['#EEA362', 7.2, 4.0, 2.0],
  { beam: 0.098, ribbon: 0.26 },
);

/**
 * Named architectural and outdoor lighting mood presets.
 * Tuple layout:
 *   hemi:      [skyHex, groundHex, intensity]
 *   key/fill:  [colorHex, intensity, azimuthDeg, elevationDeg]
 *   practical: [colorHex, intensity, distance, decay = 2.0]
 */
export const MOODS = Object.freeze({
  nightStudyWarmHearth: mood(
    'Night Study Warm Hearth',
    ['#B8A890', '#26201A', 0.40],
    ['#F0D6AB', 1.68, -38, 48],
    ['#90B6D4', 0.48, 124, 24],
    ['#EBC48A', 6.8, 3.8, 2.0],
    { beam: 0.092, ribbon: 0.26 },
  ),
  lectureHall: mood(
    'Stone Lecture Hall',
    ['#BEB6A6', '#28231E', 0.44],
    ['#F4E2BE', 1.76, -62, 46],
    ['#94B2CC', 0.48, 92, 28],
    ['#E8CE9E', 5.6, 4.1, 2.0],
    { beam: 0.096, ribbon: 0.24 },
  ),
  clinicalGlass: _clinicalGlass,
  clinicalFresnelGlassCage: _clinicalGlass,
  gaslitArchive: _gaslitArchive,
  gaslitVictorianArchive: _gaslitArchive,
  sandstoneDais: _sandstoneDais,
  desertSandstoneDais: _sandstoneDais,
  twilightGrove: _twilightGrove,
  archivalDaylight: mood(
    'Archival Daylight',
    ['#EFE8DB', '#9E9382', 0.95],
    ['#FFF5E4', 1.75, -35, 54],
    ['#A8BACE', 0.42, 130, 26],
    ['#ECD6AE', 4.4, 4.2, 2.0],
    { beam: 0.065, ribbon: 0.16 },
  ),
});

const KEY_SHADOW_RADIUS = 3.0;
const KEY_SHADOW_INTENSITY = 0.82;
const SPOT_SHADOW_RADIUS = 3.2;
// The filter is a fixed five-tap disk; wider kernels show its pattern instead of a penumbra.
const SHADOW_RADIUS_MAX = 4;
// Rigs with `softShadows` spread the kernel over the antialiasing passes and can go wider.
const SOFT_RADIUS_MAX = 14;
const SHADOW_NORMAL_BIAS = 0.02;
// Share of a soft kernel covered inside one pass, and by the offsets between passes.
const SOFT_TAP_SHARE = 0.42;
const SOFT_RING_SHARE = 0.80;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const KEY_SHADOW_DEFAULT = Object.freeze({ intensity: KEY_SHADOW_INTENSITY, angularSize: 0.0175 });

const OFF_POINT = Object.freeze({
  color: [0, 0, 0],
  intensity: 0,
  pos: [0, 2, 0],
  distance: 3,
  decay: 2.0,
});

const OFF_SPOT = Object.freeze({
  color: [0, 0, 0],
  intensity: 0,
  pos: [0, 3, 0],
  target: [0, 0, 0],
  distance: 6,
  angle: 0.5,
  penumbra: 0.6,
  decay: 2.0,
});

const _tmpWorldPos = new T.Vector3();

const point3 = (v, fallback) => {
  if (!v) return fallback;
  if (v.isObject3D) {
    v.getWorldPosition(_tmpWorldPos);
    return [_tmpWorldPos.x, _tmpWorldPos.y, _tmpWorldPos.z];
  }
  if (v.isVector3) return [v.x, v.y, v.z];
  return [v[0], v[1], v[2]];
};

const colour = (v) => (typeof v === 'string' ? lin(v) : v);

/**
 * Pure helper returning a synchronized `{ spot, point, beam }` descriptor
 * anchored to one exact physical source (`from`) and target (`to`), tying
 * fixture glow, directional shadow-casting spotlight, and volumetric light
 * path cleanly to the same 3D emitter.
 */
export function createMotivatedLight({
  from = [0, 3, 0],
  to = [0, 0, 0],
  color = '#E6C493',
  intensity = 12,
  distance = undefined,
  angle = 0.46,
  penumbra = 0.78,
  beamRadius = undefined,
  beamTopRadius = 0.18,
  beamAlpha = 0.9,
  pointIntensity = undefined,
  pointDistance = undefined,
  decay = 2.0,
} = {}) {
  const src = point3(from, [0, 3, 0]);
  const dst = point3(to, [0, 0, 0]);
  const span = Math.hypot(dst[0] - src[0], dst[1] - src[1], dst[2] - src[2]);
  const resolvedDistance = distance ?? Math.max(2.5, span * 1.45);
  const resolvedBeamRadius =
    beamRadius ?? clamp(span * Math.tan(clamp(angle, 0.08, 1.35)) * 0.72, 0.22, 1.6);
  const resolvedTopRadius = clamp(beamTopRadius, 0.02, Math.max(0.02, resolvedBeamRadius * 1.5));
  const resolvedPointIntensity = pointIntensity ?? intensity * 0.26;
  const resolvedPointDistance = pointDistance ?? clamp(resolvedDistance * 0.65, 1.8, 5.5);
  const resolvedColor = Array.isArray(color) ? [color[0], color[1], color[2]] : color;

  return {
    spot: {
      pos: [src[0], src[1], src[2]],
      target: [dst[0], dst[1], dst[2]],
      color: resolvedColor,
      intensity,
      distance: resolvedDistance,
      angle,
      penumbra,
      decay,
    },
    point: {
      pos: [src[0], src[1], src[2]],
      color: resolvedColor,
      intensity: resolvedPointIntensity,
      distance: resolvedPointDistance,
      decay,
    },
    beam: {
      from: [src[0], src[1], src[2]],
      to: [dst[0], dst[1], dst[2]],
      radius: resolvedBeamRadius,
      topRadius: resolvedTopRadius,
      alpha: beamAlpha,
      color: resolvedColor,
    },
  };
}

/**
 * Composes a full 13-slot lighting and FX state from a mood preset and world
 * practical anchors. Call after the active world has positioned its props.
 */
export function composeLighting(moodName, extras = {}) {
  const base = typeof moodName === 'string' ? MOODS[moodName] : moodName;
  if (!base) throw new RangeError(`composeLighting: unknown mood "${String(moodName)}"`);

  const motivated = extras.motivated || [];
  const rawPoints = [...(extras.points || []), ...motivated.map((m) => m?.point).filter(Boolean)];
  const rawSpots = [...(extras.spots || []), ...motivated.map((m) => m?.spot).filter(Boolean)];
  const rawBeams = [...(extras.beams || []), ...motivated.map((m) => m?.beam).filter(Boolean)];

  const points = rawPoints.map((p) => ({
    color: colour(p.color) || base.practical.color,
    intensity: p.intensity ?? base.practical.intensity,
    pos: point3(p.anchor || p.pos, OFF_POINT.pos),
    distance: p.distance ?? base.practical.distance,
    decay: p.decay ?? base.practical.decay,
  }));

  const spots = rawSpots.map((s) => ({
    color: colour(s.color) || base.practical.color,
    intensity: s.intensity ?? 8,
    pos: point3(s.anchor || s.pos, OFF_SPOT.pos),
    target: point3(s.target, OFF_SPOT.target),
    distance: s.distance ?? 6,
    angle: s.angle ?? 0.5,
    penumbra: s.penumbra ?? 0.6,
    decay: s.decay ?? 2.0,
    ...(s.shadowRadius === undefined ? {} : { shadowRadius: s.shadowRadius }),
  }));

  const spotCap = extras.shadowSpots ?? extras.maxSpots ?? Math.max(LIGHT_SLOTS.spot, Math.min(SPOT_SLOTS_MAX, spots.length));
  if (!Number.isInteger(spotCap) || spotCap < 0 || spotCap > SPOT_SLOTS_MAX) {
    throw new RangeError(`composeLighting: shadowSpots must be an integer in [0, ${SPOT_SLOTS_MAX}]`);
  }
  if (points.length > LIGHT_SLOTS.point || spots.length > spotCap) {
    throw new RangeError(
      `composeLighting: at most ${LIGHT_SLOTS.point} point and ${spotCap} spot lights fit the fixed pool`,
    );
  }
  while (points.length < LIGHT_SLOTS.point) points.push(OFF_POINT);
  while (spots.length < spotCap) spots.push(OFF_SPOT);

  const beams = rawBeams.slice(0, FX_SLOTS.beams).map((b) => {
    const radius = b.radius ?? 1;
    const topRadius = b.topRadius ?? (b.topRatio ?? 0.18) * radius;
    return {
      from: point3(b.from, [0, 3, 0]),
      to: point3(b.to, [0, 0, 0]),
      radius,
      topRadius,
      alpha: (b.alpha ?? 1) * base.air.beam,
      color: colour(b.color) || base.practical.color,
    };
  });

  const ribbons = (extras.ribbons || []).slice(0, FX_SLOTS.ribbons).map((r, i) => ({
    origin: point3(r.anchor || r.origin, [0, 0, 0]),
    height: r.height ?? 0.32,
    width: r.width ?? 0.022,
    alpha: (r.alpha ?? 1) * base.air.ribbon,
    seed: r.seed ?? i,
  }));

  // Opt-in channels appear only when asked for, so authored states keep their exact shape.
  const keyShadow = extras.keyShadow ?? base.keyShadow;
  const optional = {};
  if (extras.areas) optional.areas = extras.areas;
  if (keyShadow) optional.keyShadow = keyShadow;
  if (extras.atmosphere) optional.atmosphere = extras.atmosphere;
  if (extras.shafts) optional.shafts = extras.shafts;

  return {
    mood: base.label,
    hemi: { ...base.hemi, ...(extras.hemi || {}) },
    dirs: [
      { ...base.key, ...(extras.key || {}) },
      { ...base.fill, ...(extras.fill || {}) },
    ],
    points,
    spots,
    beams,
    ribbons,
    shadowSpan: extras.shadowSpan ?? 7,
    ...optional,
  };
}

/**
 * Perceptually crossfades two lighting states through OKLab. Inactive lights
 * fade in place rather than drifting across the room.
 */
export function glideLighting(a, b, u) {
  const w = clamp(u);
  if (w <= 0) return a;
  if (w >= 1) return b;
  const v3 = (p, q) => [lerp(p[0], q[0], w), lerp(p[1], q[1], w), lerp(p[2], q[2], w)];
  const place = (p, q, key) => (p.intensity <= 0 ? q[key] : q.intensity <= 0 ? p[key] : v3(p[key], q[key]));
  const tint = (p, q) => (p.intensity <= 0 ? q.color : q.intensity <= 0 ? p.color : mixOklab(p.color, q.color, w));
  const dir = (p, q) => {
    const d = v3(p.dir, q.dir);
    const len = Math.hypot(d[0], d[1], d[2]) || 1;
    return [d[0] / len, d[1] / len, d[2] / len];
  };
  const pair = (list, other, off, fn) =>
    Array.from({ length: Math.max(list.length, other.length) }, (_, i) =>
      fn(
        list[i] || { ...off, ...(other[i] || {}), intensity: 0, alpha: 0 },
        other[i] || { ...off, ...(list[i] || {}), intensity: 0, alpha: 0 },
      ),
    );

  const optional = {};
  if (a.areas || b.areas) {
    const dark = (q) => ({ ...q, intensity: 0 });
    const p = a.areas || [];
    const q = b.areas || [];
    optional.areas = Array.from({ length: Math.max(p.length, q.length) }, (_, i) => {
      const from = p[i] || dark(q[i]);
      const to = q[i] || dark(p[i]);
      return {
        color: tint(from, to),
        intensity: lerp(from.intensity, to.intensity, w),
        pos: place(from, to, 'pos'),
        target: place(from, to, 'target'),
        width: from.intensity <= 0 ? to.width : to.intensity <= 0 ? from.width : lerp(from.width, to.width, w),
        height: from.intensity <= 0 ? to.height : to.intensity <= 0 ? from.height : lerp(from.height, to.height, w),
      };
    });
  }
  if (a.keyShadow || b.keyShadow) {
    const p = a.keyShadow || KEY_SHADOW_DEFAULT;
    const q = b.keyShadow || KEY_SHADOW_DEFAULT;
    optional.keyShadow = {
      intensity: lerp(p.intensity, q.intensity, w),
      angularSize: lerp(p.angularSize, q.angularSize, w),
    };
  }
  if (a.shafts || b.shafts) {
    const p = a.shafts || [];
    const q = b.shafts || [];
    optional.shafts = Array.from({ length: Math.max(p.length, q.length) }, (_, i) => blendShaft(p[i], q[i], w));
  }
  if (a.atmosphere || b.atmosphere) optional.atmosphere = blendAtmosphere(a.atmosphere, b.atmosphere, w);

  return {
    mood: w < 0.5 ? a.mood : b.mood,
    hemi: {
      sky: mixOklab(a.hemi.sky, b.hemi.sky, w),
      ground: mixOklab(a.hemi.ground, b.hemi.ground, w),
      intensity: lerp(a.hemi.intensity, b.hemi.intensity, w),
    },
    dirs: a.dirs.map((p, i) => ({
      color: mixOklab(p.color, b.dirs[i].color, w),
      intensity: lerp(p.intensity, b.dirs[i].intensity, w),
      dir: dir(p, b.dirs[i]),
    })),
    points: a.points.map((p, i) => {
      const q = b.points[i];
      return {
        color: tint(p, q),
        intensity: lerp(p.intensity, q.intensity, w),
        pos: place(p, q, 'pos'),
        distance: lerp(p.distance, q.distance, w),
        decay: lerp(p.decay, q.decay, w),
      };
    }),
    spots: Array.from({ length: Math.max(a.spots.length, b.spots.length) }, (_, i) => {
      const p = a.spots[i] || OFF_SPOT;
      const q = b.spots[i] || OFF_SPOT;
      return {
        color: tint(p, q),
        intensity: lerp(p.intensity, q.intensity, w),
        pos: place(p, q, 'pos'),
        target: place(p, q, 'target'),
        distance: lerp(p.distance, q.distance, w),
        angle: lerp(p.angle, q.angle, w),
        penumbra: lerp(p.penumbra, q.penumbra, w),
        decay: lerp(p.decay, q.decay, w),
        ...(p.shadowRadius === undefined && q.shadowRadius === undefined
          ? {}
          : { shadowRadius: lerp(p.shadowRadius ?? SPOT_SHADOW_RADIUS, q.shadowRadius ?? SPOT_SHADOW_RADIUS, w) }),
      };
    }),
    beams: pair(
      a.beams,
      b.beams,
      { from: [0, 3, 0], to: [0, 0, 0], radius: 1, topRadius: 0.18, color: [0, 0, 0] },
      (p, q) => ({
        from: v3(p.from, q.from),
        to: v3(p.to, q.to),
        radius: lerp(p.radius, q.radius, w),
        topRadius: lerp(p.topRadius ?? 0.18 * p.radius, q.topRadius ?? 0.18 * q.radius, w),
        alpha: lerp(p.alpha || 0, q.alpha || 0, w),
        color:
          (p.alpha || 0) <= 0
            ? q.color
            : (q.alpha || 0) <= 0
              ? p.color
              : mixOklab(p.color, q.color, w),
      }),
    ),
    ribbons: pair(
      a.ribbons,
      b.ribbons,
      { origin: [0, 0, 0], height: 0.3, width: 0.02, seed: 0 },
      (p, q) => ({
        origin: (p.alpha || 0) <= 0 ? q.origin : p.origin,
        height: lerp(p.height, q.height, w),
        width: lerp(p.width, q.width, w),
        alpha: lerp(p.alpha || 0, q.alpha || 0, w),
        seed: (p.alpha || 0) <= 0 ? q.seed : p.seed,
      }),
    ),
    shadowSpan: lerp(a.shadowSpan, b.shadowSpan, w),
    ...optional,
  };
}

// Taper-aware volumetric light-path vertex shader (for beams) & standard FX vertex shader (for ribbons).
const fxVertex = (smoke) => `
varying vec2 v;
varying float edge;
varying vec3 world;
${smoke ? '' : 'uniform float uTopRatio;'}
void main() {
  ${
    smoke
      ? `vec3 pos = position;
  vec3 nLocal = normal;`
      : `float r = mix(1.0, uTopRatio, uv.y);
  vec3 pos = vec3(position.x * r, position.y, position.z * r);
  vec3 nLocal = normalize(vec3(normal.x, 1.0 - uTopRatio, normal.z));`
  }
  vec4 worldPos = modelMatrix * vec4(pos, 1.0);
  world = worldPos.xyz;
  v = uv;
  vec4 mvPos = viewMatrix * worldPos;
  vec3 viewDir = projectionMatrix[3][3] > 0.5 ? vec3(0.0, 0.0, 1.0) : normalize(-mvPos.xyz);
  edge = abs(dot(normalize(normalMatrix * nLocal), viewDir));
  gl_Position = projectionMatrix * mvPos;
}`;

// Depth-tested atmospheric scattering shader: source-aperture glow + inverse-distance
// path attenuation + soft cylindrical view-angle falloff + subtle Rayleigh-Mie dust drift.
const fxFragment = (smoke) => `
varying vec2 v;
varying float edge;
varying vec3 world;
uniform float time, alpha, uInvSamples, uDepthSpan;
uniform sampler2D depthMap;
uniform vec3 tint;
uniform vec2 size;
void main() {
  float z = texture2D(depthMap, gl_FragCoord.xy / size).x;
  // Depth-tested against scene geometry only; background canvas remains clean.
  if (gl_FragCoord.z > z || z >= 1.0) discard;
  ${
    smoke
      ? `float softSide = smoothstep(0.0, 0.35, v.x) * (1.0 - smoothstep(0.65, 1.0, v.x));
  float softRise = smoothstep(0.0, 0.14, v.y) * pow(max(0.0, 1.0 - v.y), 1.45);
  float fade = softSide * softRise;
  vec3 q = world * vec3(5.0, 6.0, 4.0) + vec3(6.0, -16.0, 8.0) * time;
  float noise = sin(q.x + sin(q.z)) * cos(q.y + 0.67 * cos(q.x)) + 0.32 * sin(q.x + q.z + 1.75 * q.y);
  gl_FragColor = vec4(tint, fade * alpha * (1.0 + 0.22 * noise) * uInvSamples);`
      : `float softDepth = smoothstep(0.0, 1.0, clamp(uDepthSpan * (z - gl_FragCoord.z) / 0.85, 0.0, 1.0));
  float softEdge = pow(smoothstep(0.08, 0.96, edge), 2.35);
  float sourceEntry = smoothstep(1.0, 0.94, v.y);
  float invDist = pow(clamp(v.y, 0.0, 1.0), 1.35);
  float targetFade = smoothstep(0.0, 0.16, v.y);
  float fade = softDepth * softEdge * sourceEntry * invDist * targetFade;
  vec3 q = world * vec3(3.4, 4.2, 3.0) + vec3(1.8, -4.5, 2.2) * time;
  float dustA = sin(q.x + 0.7 * sin(q.z * 1.15)) * cos(q.y + 0.65 * cos(q.x * 0.9));
  float dustB = sin(q.x * 1.9 - q.z * 1.4 + 1.65 * q.y);
  float noise = 0.68 * dustA + 0.32 * dustB;
  gl_FragColor = vec4(tint, fade * alpha * (1.0 + 0.14 * noise) * uInvSamples);`
  }
}`;

/**
 * Creates the fixed-slot 13-light rig and depth-tested FX layer.
 * Add `rig.group` to the main scene once; `rig.fx.scene` is rendered additively
 * by the render pipeline against the resolved depth texture.
 *
 * Opt-in, fixed for the life of the rig: `areaLights` adds up to four unshadowed
 * rectangular lights driven by `state.areas`, and `atmosphere: true` lets the pipeline
 * apply `state.atmosphere`; `atmosphere: { banks: 1..4 }` also reserves fog banks. `shafts` adds up to two window shafts driven by `state.shafts`.
 * `softShadows: true` gives each antialiasing pass its own shadow-kernel offset, which
 * averages out the filter's per-pixel pattern and allows wide penumbrae from large, close
 * sources. `shadowMapSize` sets the square key resolution. Optional `shadowMapping` fields:
 *   spotMapSize (2048), keyBias / spotBias in normalized depth, keyNormalBias /
 *   spotNormalBias in metres (overrides automatic soft bias), softness (1, zero
 *   for sharp edges), contactGap (1.2 m reference gap for angular key shadows).
 *   stable (false) aligns the light-space grid and centres multi-pass filtering.
 */
export function createLightingRig({
  shadows = true,
  shadowMapSize = SHADOW_MAP_SIZE,
  shadowMapping,
  areaLights = 0,
  atmosphere = false,
  shafts = 0,
  softShadows = false,
  shadowSpots = LIGHT_SLOTS.spot,
} = {}) {
  const mapping = shadowOptions(shadowMapSize, shadowMapping);
  if (!Number.isInteger(shadowSpots) || shadowSpots < 0 || shadowSpots > SPOT_SLOTS_MAX) {
    throw new RangeError(`createLightingRig: shadowSpots must be an integer in [0, ${SPOT_SLOTS_MAX}]`);
  }
  const group = new T.Group();
  group.name = 'LightingRig';

  const hemi = new T.HemisphereLight(0xffffff, 0x444444, 0.3);
  const dirs = [new T.DirectionalLight(0xffffff, 0.3), new T.DirectionalLight(0xffffff, 0.2)];
  const points = Array.from({ length: LIGHT_SLOTS.point }, () => new T.PointLight(0xffffff, 0, 3, 2.0));
  const spots = Array.from({ length: shadowSpots }, () => new T.SpotLight(0xffffff, 0, 6, 0.5, 0.6, 2.0));

  hemi.name = 'hemi';
  dirs.forEach((l, i) => {
    l.name = `dir.${i}`;
    group.add(l, l.target);
  });
  points.forEach((l, i) => {
    l.name = `point.${i}`;
  });
  spots.forEach((l, i) => {
    l.name = `spot.${i}`;
    group.add(l.target);
  });
  group.add(hemi, ...points, ...spots);
  const areas = createAreaLightPool(areaLights);
  if (areas.length) group.add(...areas);

  // Constant shadow flags for zero mid-render PSO recompiles: key dir + BOTH practical spots.
  const key = dirs[0];
  key.castShadow = shadows;
  key.shadow.mapSize.set(shadowMapSize, shadowMapSize);
  key.shadow.bias = mapping.keyBias;
  key.shadow.normalBias = mapping.keyNormalBias ?? 0.022;
  key.shadow.radius = KEY_SHADOW_RADIUS;
  key.shadow.intensity = KEY_SHADOW_INTENSITY;
  key.shadow.camera.near = 0.1;
  key.shadow.camera.far = 48;

  for (const sp of spots) {
    sp.castShadow = shadows;
    sp.shadow.mapSize.set(mapping.spotMapSize, mapping.spotMapSize);
    sp.shadow.bias = mapping.spotBias;
    sp.shadow.normalBias = mapping.spotNormalBias ?? SHADOW_NORMAL_BIAS;
    sp.shadow.radius = SPOT_SHADOW_RADIUS;
    sp.shadow.intensity = 0.85;
    sp.shadow.camera.near = 0.15;
  }

  const fxScene = new T.Scene();
  const uniformsShared = {
    depthMap: { value: null },
    size: { value: new T.Vector2(1, 1) },
    uInvSamples: { value: 1 },
    uDepthSpan: { value: 59.9 },
  };

  const fxMaterial = (smoke) =>
    new T.ShaderMaterial({
      depthWrite: false,
      depthTest: false,
      transparent: true,
      side: smoke ? T.DoubleSide : T.FrontSide,
      blending: T.AdditiveBlending,
      uniforms: {
        alpha: { value: 0 },
        time: { value: 0 },
        tint: { value: new T.Color(0, 0, 0) },
        ...(smoke ? {} : { uTopRatio: { value: 0.18 } }),
        ...uniformsShared,
      },
      vertexShader: fxVertex(smoke),
      fragmentShader: fxFragment(smoke),
    });

  const beams = Array.from({ length: FX_SLOTS.beams }, (_, i) => {
    const mesh = new T.Mesh(new T.CylinderGeometry(1, 1, 1, 48, 16, true), fxMaterial(false));
    mesh.name = `beam.${i}`;
    mesh.frustumCulled = false;
    fxScene.add(mesh);
    return mesh;
  });

  const RIBBON_SEGS = 24;
  const ribbons = Array.from({ length: FX_SLOTS.ribbons }, (_, i) => {
    const mesh = new T.Mesh(new T.PlaneGeometry(1, 1, 1, RIBBON_SEGS), fxMaterial(true));
    mesh.name = `ribbon.${i}`;
    mesh.frustumCulled = false;
    fxScene.add(mesh);
    return mesh;
  });

  const shaftPool = createShaftPool(shafts, uniformsShared);
  if (shaftPool.length) fxScene.add(...shaftPool);

  const up = new T.Vector3(0, 1, 0);
  const a = new T.Vector3();
  const b = new T.Vector3();
  const d = new T.Vector3();
  const x = new T.Vector3();
  const y = new T.Vector3();
  let current = null;

  function apply(state, { focus = [0, 1, 0], tLocal = 0 } = {}) {
    current = state;
    hemi.color.setRGB(...state.hemi.sky);
    hemi.groundColor.setRGB(...state.hemi.ground);
    hemi.intensity = state.hemi.intensity;

    // Texel-snapped camera-tracking shadow frustum eliminates edge shimmer during pans.
    const span = state.shadowSpan;
    if (!Number.isFinite(span) || span <= 0) throw new RangeError('shadowSpan must be finite and positive');
    const texel = (2 * span) / key.shadow.mapSize.x;

    dirs.forEach((light, i) => {
      const s = state.dirs[i];
      light.color.setRGB(...s.color);
      light.intensity = s.intensity;
      d.set(...s.dir).normalize();
      a.set(...focus);
      if (i === 0) {
        const cam = light.shadow.camera;
        if (mapping.stable) {
          orientShadowCamera(cam, d);
          snapShadowTarget(a, cam, d, texel, x);
        } else {
          x.crossVectors(Math.abs(d.y) > 0.99 ? b.set(1, 0, 0) : up, d).normalize();
          y.crossVectors(d, x);
          const fx = a.dot(x);
          const fy = a.dot(y);
          a.addScaledVector(x, Math.round(fx / texel) * texel - fx).addScaledVector(
            y,
            Math.round(fy / texel) * texel - fy,
          );
        }
        cam.left = -span;
        cam.right = span;
        cam.top = span;
        cam.bottom = -span;
        // Keep large objects inside the directional shadow volume on long shots.
        cam.far = Math.max(48, 2.5 * span + 4);
        cam.updateProjectionMatrix();
      }
      light.target.position.copy(a);
      light.position.copy(a).addScaledVector(d, i === 0 ? Math.max(22, 1.25 * span) : 22);
    });

    // Approximate half the penumbra at a representative receiver gap, in texels.
    const ks = state.keyShadow;
    const keyRadius = ks
      ? (0.5 * mapping.contactGap * (ks.angularSize ?? KEY_SHADOW_DEFAULT.angularSize)) / texel
      : KEY_SHADOW_RADIUS;
    key.shadow.intensity = ks?.intensity ?? KEY_SHADOW_INTENSITY;
    setFilter(0, keyRadius, texel, mapping.keyNormalBias);

    for (let i = 0; i < areas.length; i++) {
      const light = areas[i];
      const s = state.areas ? state.areas[i] : null;
      if (!s || !(s.intensity > 0)) {
        light.intensity = 0;
        continue;
      }
      light.color.setRGB(s.color[0], s.color[1], s.color[2]);
      light.intensity = s.intensity;
      light.width = s.width;
      light.height = s.height;
      light.position.set(s.pos[0], s.pos[1], s.pos[2]);
      light.lookAt(s.target[0], s.target[1], s.target[2]);
    }

    points.forEach((light, i) => {
      const s = state.points[i];
      light.color.setRGB(...s.color);
      light.intensity = s.intensity;
      light.distance = s.distance;
      light.decay = s.decay;
      light.position.set(...s.pos);
    });

    spots.forEach((light, i) => {
      const s = state.spots[i] || OFF_SPOT;
      light.color.setRGB(...s.color);
      light.intensity = s.intensity;
      light.distance = s.distance;
      light.decay = s.decay;
      light.angle = s.angle;
      light.penumbra = s.penumbra;
      light.position.set(...s.pos);
      light.target.position.set(...s.target);
      if (mapping.stable) {
        orientShadowCamera(light.shadow.camera, d.subVectors(light.position, light.target.position).normalize());
      }
      const spotTexel = softShadows
        ? (2 * light.position.distanceTo(light.target.position) * Math.tan(light.angle)) / light.shadow.mapSize.x
        : 0;
      setFilter(i + 1, s.shadowRadius ?? SPOT_SHADOW_RADIUS, spotTexel, mapping.spotNormalBias);
    });

    for (let i = 0; i < shaftPool.length; i++) applyShaft(shaftPool[i], state.shafts ? state.shafts[i] : null);

    beams.forEach((mesh, i) => {
      const s = state.beams[i];
      const u = mesh.material.uniforms;
      mesh.visible = Boolean(s && s.alpha > 1e-5);
      u.alpha.value = s ? s.alpha : 0;
      u.time.value = 0.06 * tLocal;
      if (!mesh.visible) return;
      a.set(...s.from);
      b.set(...s.to);
      d.subVectors(a, b);
      const len = d.length();
      if (len < 1e-5) {
        mesh.visible = false;
        u.alpha.value = 0;
        return;
      }
      const radius = Math.max(1e-4, s.radius);
      const topRadius = s.topRadius ?? 0.18 * radius;
      u.uTopRatio.value = clamp(topRadius / radius, 0.02, 2.0);
      u.tint.value.setRGB(...s.color);
      mesh.position.lerpVectors(b, a, 0.5);
      mesh.scale.set(radius, len, radius);
      mesh.quaternion.setFromUnitVectors(up, d.normalize());
    });

    ribbons.forEach((mesh, i) => {
      const s = state.ribbons[i];
      const u = mesh.material.uniforms;
      const pos = mesh.geometry.attributes.position;
      mesh.visible = Boolean(s && s.alpha > 1e-5);
      u.alpha.value = s ? s.alpha : 0;
      u.time.value = 0.05 * tLocal;
      if (!mesh.visible) return;
      u.tint.value.setRGB(0.9, 0.886, 0.855);
      for (let k = 0; k <= RIBBON_SEGS; k++) {
        const rise = 1 - k / RIBBON_SEGS;
        const drift =
          rise *
          (0.028 * Math.sin(6.5 * rise - 0.92 * tLocal + s.seed * 1.7) +
            0.016 * Math.cos(11 * rise - 1.47 * tLocal + s.seed * 2.9));
        const half = s.width * (0.28 + 1.05 * rise);
        for (let side = 0; side <= 1; side++) {
          const dx = drift + (2 * side - 1) * half;
          pos.setXYZ(2 * k + side, s.origin[0] + dx, s.origin[1] + s.height * rise, s.origin[2] - dx * 0.5);
        }
      }
      pos.needsUpdate = true;
    });

    group.updateMatrixWorld(true);
    fxScene.updateMatrixWorld(true);
    return state;
  }

  const shadowLights = [key, ...spots];
  const softRadius = new Array(shadowLights.length).fill(0);
  function setFilter(i, wanted, texel, normalBias) {
    const shadow = shadowLights[i].shadow;
    const min = i === 0 ? mapping.contactGap > 0 : softShadows;
    const width = Math.max(min ? 1 : 0, wanted) * mapping.softness;
    if (!softShadows) {
      shadow.radius = Math.min(width, SHADOW_RADIUS_MAX);
      return;
    }
    // Wide kernels need a proportional normal offset on grazing surfaces.
    const wide = Math.min(width, SOFT_RADIUS_MAX);
    shadow.radius = SOFT_TAP_SHARE * wide;
    shadow.normalBias = normalBias ?? clamp(0.7 * wide * texel, SHADOW_NORMAL_BIAS, 0.05);
    softRadius[i] = (SOFT_RING_SHARE * wide) / shadow.mapSize.x;
  }

  const softBase = Array.from({ length: shadowLights.length }, () => new T.Matrix4());
  const hasSoftBase = new Array(shadowLights.length).fill(false);
  const syncedByHook = new Array(shadowLights.length).fill(false);
  let jitterPass = 0;
  let jitterCount = 1;
  let jitterApplied = false;
  let disk;

  function applyShadowJitter(i, matrix, pass, count) {
    if (pass <= 0 || pass >= count || softRadius[i] === 0) return;
    let du, dv;
    if (mapping.stable) {
      if (disk?.length !== 2 * count) disk = centeredDisk(count, GOLDEN_ANGLE);
      du = softRadius[i] * disk[2 * pass];
      dv = softRadius[i] * disk[2 * pass + 1];
    } else {
      const r = softRadius[i] * Math.sqrt(pass / (count - 1));
      du = r * Math.cos(pass * GOLDEN_ANGLE);
      dv = r * Math.sin(pass * GOLDEN_ANGLE);
    }
    const e = matrix.elements;
    for (let c = 0; c < 16; c += 4) {
      e[c] += du * e[c + 3];
      e[c + 1] += dv * e[c + 3];
    }
  }

  // Keep soft-shadow lookup jitter active even when a pass redraws the shadow map
  // (e.g. moving frames under shutter motion blur or `shadowCaching: false`):
  // Three.js calls `shadow.updateMatrices()` before rendering the depth map (which
  // uses `shadow.camera`, not `shadow.matrix`) and before `setupLights()` binds
  // `shadow.matrix` for the main scene lookup.
  if (softShadows) {
    for (let i = 0; i < shadowLights.length; i++) {
      const shadow = shadowLights[i].shadow;
      if (!shadow || typeof shadow.updateMatrices !== 'function') continue;
      const origUpdate = shadow.updateMatrices.bind(shadow);
      shadow.updateMatrices = (light, cam) => {
        origUpdate(light, cam);
        softBase[i].copy(shadow.matrix);
        hasSoftBase[i] = true;
        syncedByHook[i] = true;
        if (shadowLights[i].intensity > 0 && jitterPass > 0 && jitterPass < jitterCount) {
          applyShadowJitter(i, shadow.matrix, jitterPass, jitterCount);
          jitterApplied = true;
        }
      };
    }
  }

  /**
   * Shifts every shadow lookup for antialiasing pass `pass` of `count`; pass 0 is centred
   * because it may redraw the maps. Pass `{ rebase: true }` (or `{ ifUnrebased: true }`
   * after a shadow redraw on renderers that do not invoke `shadow.updateMatrices`) to
   * refresh `softBase`. Call with `pass === count` to restore the base matrices.
   */
  function jitterShadows(pass, count, { rebase = false, ifUnrebased = false } = {}) {
    if (!softShadows) return;
    if (ifUnrebased) {
      for (let i = 0; i < shadowLights.length; i++) {
        const { shadow, intensity } = shadowLights[i];
        if (shadow && intensity > 0 && !syncedByHook[i]) {
          softBase[i].copy(shadow.matrix);
          hasSoftBase[i] = true;
        }
        syncedByHook[i] = false;
      }
      return;
    }
    jitterPass = pass > 0 && pass < count ? pass : 0;
    jitterCount = count;
    if (pass === 0 && !rebase) {
      if (jitterApplied) {
        for (let i = 0; i < shadowLights.length; i++) {
          const { shadow, intensity } = shadowLights[i];
          if (!shadow || !(intensity > 0) || !hasSoftBase[i]) continue;
          shadow.matrix.copy(softBase[i]);
        }
        jitterApplied = false;
      }
      syncedByHook.fill(false);
      return;
    }
    for (let i = 0; i < shadowLights.length; i++) {
      const { shadow, intensity } = shadowLights[i];
      if (!shadow || !(intensity > 0)) continue;
      if (rebase || !hasSoftBase[i] || (pass === 1 && !syncedByHook[i])) {
        softBase[i].copy(shadow.matrix);
        hasSoftBase[i] = true;
      }
      shadow.matrix.copy(softBase[i]);
      if (jitterPass > 0) applyShadowJitter(i, shadow.matrix, jitterPass, jitterCount);
      syncedByHook[i] = false;
    }
    jitterApplied = jitterPass > 0;
  }

  function bindDepth(depthTexture, width, height, samples, depthSpan) {
    uniformsShared.depthMap.value = depthTexture;
    uniformsShared.size.value.set(width, height);
    uniformsShared.uInvSamples.value = 1 / samples;
    uniformsShared.uDepthSpan.value = depthSpan;
  }

  function updateDepthSpan(depthSpan) {
    uniformsShared.uDepthSpan.value = depthSpan;
  }

  function mixProjection(digest, shadow) {
    const cam = shadow.camera;
    digest.mix(shadow.mapSize.x);
    digest.mix(shadow.mapSize.y);
    digest.mix(cam.up.x);
    digest.mix(cam.up.y);
    digest.mix(cam.up.z);
    digest.mix(cam.zoom);
    digest.mix(cam.near);
  }

  function mixShadowInto(digest) {
    const cam = key.shadow.camera;
    // A depth map depends on pose and frustum, never on brightness or colour. Hashing only
    // whether a light is lit lets flames flicker without redrawing shadow maps.
    digest.mix(key.castShadow ? 1 : 0);
    digest.mix(key.intensity > 0 ? 1 : 0);
    digest.mix(key.position.x);
    digest.mix(key.position.y);
    digest.mix(key.position.z);
    digest.mix(key.target.position.x);
    digest.mix(key.target.position.y);
    digest.mix(key.target.position.z);
    digest.mix(cam.left);
    digest.mix(cam.right);
    digest.mix(cam.top);
    digest.mix(cam.bottom);
    mixProjection(digest, key.shadow);
    digest.mix(cam.far);

    for (const sp of spots) {
      digest.mix(sp.castShadow ? 1 : 0);
      digest.mix(sp.intensity > 0 ? 1 : 0);
      if (sp.intensity > 0) {
        digest.mix(sp.position.x);
        digest.mix(sp.position.y);
        digest.mix(sp.position.z);
        digest.mix(sp.target.position.x);
        digest.mix(sp.target.position.y);
        digest.mix(sp.target.position.z);
        digest.mix(sp.angle);
        digest.mix(sp.distance);
        mixProjection(digest, sp.shadow);
        digest.mix(sp.shadow.focus);
        digest.mix(sp.shadow.aspect ?? 1);
        if (!sp.distance) digest.mix(sp.shadow.camera.far);
      }
    }
  }

  function mixInto(digest) {
    digest.mix(hemi.intensity);
    for (const c of [hemi.color, hemi.groundColor]) {
      digest.mix(c.r);
      digest.mix(c.g);
      digest.mix(c.b);
    }
    for (const light of [...dirs, ...points, ...spots]) {
      digest.mix(light.intensity);
      digest.mix(light.color.r);
      digest.mix(light.color.g);
      digest.mix(light.color.b);
      digest.mix(light.position.x);
      digest.mix(light.position.y);
      digest.mix(light.position.z);
      if (light.target) {
        digest.mix(light.target.position.x);
        digest.mix(light.target.position.y);
        digest.mix(light.target.position.z);
      }
      if (light.isSpotLight) {
        digest.mix(light.angle);
        digest.mix(light.penumbra);
      }
      if (light.distance !== undefined) digest.mix(light.distance);
    }
    for (const light of areas) {
      digest.mix(light.intensity);
      if (!(light.intensity > 0)) continue;
      digest.mix(light.color.r);
      digest.mix(light.color.g);
      digest.mix(light.color.b);
      digest.mix(light.width);
      digest.mix(light.height);
      digest.mixArray(light.matrixWorld.elements);
    }
    if (current?.keyShadow) {
      digest.mix(key.shadow.intensity);
      digest.mix(key.shadow.radius);
    }
    if (shadowMapping || shadowMapSize !== SHADOW_MAP_SIZE) {
      for (const { shadow } of shadowLights) {
        digest.mix(shadow.mapSize.x);
        digest.mix(shadow.bias);
        digest.mix(shadow.normalBias);
        digest.mix(shadow.radius);
      }
      digest.mix(mapping.stable ? 1 : 0);
      digest.mix(softShadows ? 1 : 0);
    }
    for (const mesh of shaftPool) {
      const u = mesh.material.uniforms;
      digest.mix(u.uAlpha.value);
      if (!mesh.visible) continue;
      for (const v of [u.uOrigin.value, u.uDir.value]) digest.mixArray([v.x, v.y, v.z]);
      digest.mix(u.uReach.value);
    }
    if (current?.atmosphere) {
      const air = current.atmosphere;
      digest.mixArray(air.extinction);
      digest.mixArray(air.airlight);
      digest.mix(air.scaleHeight);
      digest.mix(air.distanceScale);
      if (air.banks) for (const b of air.banks) {
        digest.mixArray(b.pos);
        digest.mix(b.density);
      }
    }
    for (const mesh of [...beams, ...ribbons]) {
      digest.mix(mesh.visible ? 1 : 0);
      digest.mix(mesh.material.uniforms.alpha.value);
      digest.mix(mesh.material.uniforms.time.value);
      if (!mesh.visible) continue;
      const tint = mesh.material.uniforms.tint.value;
      digest.mix(tint.r);
      digest.mix(tint.g);
      digest.mix(tint.b);
      if (mesh.material.uniforms.uTopRatio) {
        digest.mix(mesh.material.uniforms.uTopRatio.value);
      }
      for (const v of mesh.matrixWorld.elements) digest.mix(v);
      const arr = mesh.geometry.attributes.position.array;
      if (mesh.name.startsWith('ribbon')) {
        for (let k = 0; k < arr.length; k += 3) digest.mix(arr[k]);
      }
    }
  }

  return {
    group,
    hemi,
    dirs,
    points,
    spots,
    areas,
    hasAtmosphere: Boolean(atmosphere),
    fogBanks: Math.max(0, Math.min(FOG_BANK_SLOTS, Math.round(atmosphere?.banks ?? 0))),
    softShadows: Boolean(softShadows),
    jitterShadows,
    key,
    fx: { scene: fxScene, beams, ribbons, shafts: shaftPool },
    apply,
    bindDepth,
    updateDepthSpan,
    mixShadowInto,
    mixInto,
    glide: glideLighting,
    get state() {
      return current;
    },
    counts: () => ({
      hemi: 1,
      dir: dirs.length,
      point: points.length,
      spot: spots.length,
      ...(areas.length ? { area: areas.length } : {}),
      lightsInScene: 1 + dirs.length + points.length + spots.length + areas.length,
    }),
  };
}
