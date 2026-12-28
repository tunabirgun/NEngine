/**
 * NEngine Restrained Chiaroscuro & Architectural Room Lighting Presets
 * (`src/core/room_lighting.js`)
 *
 * Encodes restrained, atmospheric "just enough" chiaroscuro room lighting
 * recipes compatible with NEngine's fixed 13-slot `createLightingRig`:
 *   - Strictly display-shoulder safe (`maxSrgbChannel <= 243`, linear <= 0.892)
 *   - Pure `#000000` outer background option for floating dioramas
 *   - Deterministic motivated practical slot assignment via `assignPracticalSlots`
 *   - Planckian blackbody color temperatures via `kelvinToLinear`
 *   - Zero per-frame heap allocations inside `apply(t, mod)` and bit-exact
 *     Forward / Reverse / Shuffled seek parity
 */

import { clamp, DEG, hexToLinear, linearToSrgb8 } from './math.js';
import { LIGHT_SLOTS, FX_SLOTS } from './lighting_rig.js';
import { assignPracticalSlots, kelvinToLinear } from './lighting_palettes.js';

const TAU = Math.PI * 2;
// Max linear channel whose 8-bit sRGB encoding is strictly <= 243 (0.892 -> 242).
const SHOULDER_MAX_LINEAR = 0.892;

function deepFreeze(obj) {
  if (obj && typeof obj === 'object' && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const v of Object.values(obj)) deepFreeze(v);
  }
  return obj;
}

function clampLinearShoulder(rgb, maxChannel = SHOULDER_MAX_LINEAR) {
  const r = Math.max(0, rgb[0]);
  const g = Math.max(0, rgb[1]);
  const b = Math.max(0, rgb[2]);
  const peak = Math.max(r, g, b);
  if (peak > maxChannel && peak > 1e-8) {
    const s = maxChannel / peak;
    return [r * s, g * s, b * s];
  }
  return [clamp(r, 0, maxChannel), clamp(g, 0, maxChannel), clamp(b, 0, maxChannel)];
}

function kelvinShoulder(kelvin, scale = 1.0) {
  const raw = kelvinToLinear(kelvin);
  return clampLinearShoulder([raw[0] * scale, raw[1] * scale, raw[2] * scale], SHOULDER_MAX_LINEAR);
}

function hexShoulder(hex) {
  return clampLinearShoulder(hexToLinear(hex), SHOULDER_MAX_LINEAR);
}

function dirFromAngles(azimuthDeg, elevationDeg) {
  const az = azimuthDeg * DEG;
  const el = elevationDeg * DEG;
  const cEl = Math.cos(el);
  return [cEl * Math.sin(az), Math.sin(el), cEl * Math.cos(az)];
}

function maxSrgbOfColors(colors) {
  let peak = 0;
  for (let i = 0; i < colors.length; i++) {
    const s = linearToSrgb8(colors[i]);
    if (s[0] > peak) peak = s[0];
    if (s[1] > peak) peak = s[1];
    if (s[2] > peak) peak = s[2];
  }
  return peak;
}

function buildPreset({
  id,
  label,
  description,
  background,
  pureBlackBackground = true,
  hemiSkyHex,
  hemiGroundHex,
  hemiIntensity,
  keyKelvin,
  keyScale = 0.88,
  keyIntensity,
  keyAzimuth,
  keyElevation,
  keyShadowIntensity = 0.84,
  keyAngularSize = 0.018,
  fillKelvin,
  fillScale = 0.78,
  fillIntensity,
  fillAzimuth,
  fillElevation,
  practicalKelvin,
  practicalScale = 0.88,
  practicalIntensity,
  practicalDistance = 3.6,
  candleKelvin = 1900,
  candleIntensity = 5.4,
  candleFlickerAmp = 0.14,
  emberKelvin = 1650,
  emberIntensity = 3.2,
  emberPulseAmp = 0.24,
  lightningKelvin = 9500,
  lightningPeakIntensity = 3.6,
  lightningAzimuth = null,
  lightningElevation = 34,
  beam = 0.088,
  ribbon = 0.22,
  shadowSpan = 6.5,
}) {
  const hemiSky = hexShoulder(hemiSkyHex);
  const hemiGround = hexShoulder(hemiGroundHex);
  const keyColor = kelvinShoulder(keyKelvin, keyScale);
  const fillColor = kelvinShoulder(fillKelvin, fillScale);
  const practicalColor = kelvinShoulder(practicalKelvin, practicalScale);
  const candleColor = kelvinShoulder(candleKelvin, 0.88);
  const emberColor = kelvinShoulder(emberKelvin, 0.86);
  const lightningColor = kelvinShoulder(lightningKelvin, 0.89);

  const lAz = lightningAzimuth ?? keyAzimuth;
  const maxSrgbChannel = maxSrgbOfColors([
    hemiSky,
    hemiGround,
    keyColor,
    fillColor,
    practicalColor,
    candleColor,
    emberColor,
    lightningColor,
  ]);

  return deepFreeze({
    id,
    label,
    description,
    background,
    pureBlackBackground,
    maxSrgbChannel,
    hemi: {
      sky: hemiSky,
      ground: hemiGround,
      intensity: hemiIntensity,
    },
    key: {
      kelvin: keyKelvin,
      color: keyColor,
      intensity: keyIntensity,
      azimuth: keyAzimuth,
      elevation: keyElevation,
      dir: dirFromAngles(keyAzimuth, keyElevation),
    },
    fill: {
      kelvin: fillKelvin,
      color: fillColor,
      intensity: fillIntensity,
      azimuth: fillAzimuth,
      elevation: fillElevation,
      dir: dirFromAngles(fillAzimuth, fillElevation),
    },
    keyShadow: {
      intensity: keyShadowIntensity,
      angularSize: keyAngularSize,
    },
    practical: {
      kelvin: practicalKelvin,
      color: practicalColor,
      intensity: practicalIntensity,
      distance: practicalDistance,
      decay: 2.0,
    },
    candle: {
      kelvin: candleKelvin,
      color: candleColor,
      intensity: candleIntensity,
      distance: 3.0,
      decay: 2.0,
      flickerAmp: candleFlickerAmp,
    },
    ember: {
      kelvin: emberKelvin,
      color: emberColor,
      intensity: emberIntensity,
      distance: 2.6,
      decay: 2.0,
      pulseAmp: emberPulseAmp,
    },
    lightning: {
      kelvin: lightningKelvin,
      color: lightningColor,
      peakIntensity: lightningPeakIntensity,
      azimuth: lAz,
      elevation: lightningElevation,
      dir: dirFromAngles(lAz, lightningElevation),
    },
    air: { beam, ribbon },
    shadowSpan,
  });
}

/**
 * Five restrained chiaroscuro & architectural room lighting presets.
 * Every color channel stays strictly within the sRGB <= 243 display shoulder.
 */
export const ROOM_LIGHTING_PRESETS = Object.freeze({
  gothic_twilight: buildPreset({
    id: 'gothic_twilight',
    label: 'Gothic Twilight',
    description: 'Deep blue-hour window moonlight balanced against restrained warm desk candle pools.',
    background: '#000000',
    pureBlackBackground: true,
    hemiSkyHex: '#6F89A8',
    hemiGroundHex: '#181410',
    hemiIntensity: 0.28,
    keyKelvin: 7800,
    keyScale: 0.85,
    keyIntensity: 1.38,
    keyAzimuth: -48,
    keyElevation: 32,
    keyShadowIntensity: 0.88,
    keyAngularSize: 0.016,
    fillKelvin: 4800,
    fillScale: 0.72,
    fillIntensity: 0.26,
    fillAzimuth: 132,
    fillElevation: 20,
    practicalKelvin: 2100,
    practicalIntensity: 6.2,
    practicalDistance: 3.4,
    candleKelvin: 1900,
    candleIntensity: 5.4,
    emberKelvin: 1600,
    emberIntensity: 3.2,
    lightningKelvin: 9800,
    lightningPeakIntensity: 3.8,
    beam: 0.095,
    ribbon: 0.26,
    shadowSpan: 6.2,
  }),

  candlelight_study: buildPreset({
    id: 'candlelight_study',
    label: 'Candlelight Study',
    description: 'Intimate chiaroscuro study driven by low warm practicals and quiet deep shadow.',
    background: '#000000',
    pureBlackBackground: true,
    hemiSkyHex: '#7A5E44',
    hemiGroundHex: '#140F0B',
    hemiIntensity: 0.20,
    keyKelvin: 2350,
    keyScale: 0.86,
    keyIntensity: 1.08,
    keyAzimuth: -36,
    keyElevation: 38,
    keyShadowIntensity: 0.86,
    keyAngularSize: 0.022,
    fillKelvin: 6200,
    fillScale: 0.68,
    fillIntensity: 0.20,
    fillAzimuth: 140,
    fillElevation: 18,
    practicalKelvin: 1950,
    practicalIntensity: 6.8,
    practicalDistance: 3.2,
    candleKelvin: 1850,
    candleIntensity: 6.0,
    candleFlickerAmp: 0.16,
    emberKelvin: 1550,
    emberIntensity: 3.6,
    lightningKelvin: 9200,
    lightningPeakIntensity: 3.0,
    beam: 0.092,
    ribbon: 0.28,
    shadowSpan: 5.8,
  }),

  storm_night: buildPreset({
    id: 'storm_night',
    label: 'Storm Night',
    description: 'Low nocturnal slate ambience ready for sheet-lightning window surges and warm hearth refuge.',
    background: '#000000',
    pureBlackBackground: true,
    hemiSkyHex: '#556B85',
    hemiGroundHex: '#121216',
    hemiIntensity: 0.22,
    keyKelvin: 8600,
    keyScale: 0.84,
    keyIntensity: 1.12,
    keyAzimuth: -58,
    keyElevation: 26,
    keyShadowIntensity: 0.90,
    keyAngularSize: 0.014,
    fillKelvin: 5400,
    fillScale: 0.66,
    fillIntensity: 0.22,
    fillAzimuth: 120,
    fillElevation: 22,
    practicalKelvin: 2050,
    practicalIntensity: 6.6,
    practicalDistance: 3.4,
    candleKelvin: 1900,
    candleIntensity: 5.6,
    candleFlickerAmp: 0.18,
    emberKelvin: 1600,
    emberIntensity: 3.8,
    emberPulseAmp: 0.28,
    lightningKelvin: 10500,
    lightningPeakIntensity: 4.4,
    lightningAzimuth: -54,
    lightningElevation: 30,
    beam: 0.104,
    ribbon: 0.28,
    shadowSpan: 6.4,
  }),

  golden_afternoon: buildPreset({
    id: 'golden_afternoon',
    label: 'Golden Afternoon',
    description: 'Low raking late-day sun carving crisp mullions and warm floor bounce across stone and timber.',
    background: '#14110E',
    pureBlackBackground: false,
    hemiSkyHex: '#C7A983',
    hemiGroundHex: '#2F241B',
    hemiIntensity: 0.44,
    keyKelvin: 3500,
    keyScale: 0.88,
    keyIntensity: 1.92,
    keyAzimuth: -64,
    keyElevation: 21,
    keyShadowIntensity: 0.82,
    keyAngularSize: 0.017,
    fillKelvin: 7200,
    fillScale: 0.78,
    fillIntensity: 0.44,
    fillAzimuth: 116,
    fillElevation: 28,
    practicalKelvin: 2400,
    practicalIntensity: 4.8,
    practicalDistance: 3.8,
    candleKelvin: 1950,
    candleIntensity: 3.6,
    candleFlickerAmp: 0.10,
    emberKelvin: 1700,
    emberIntensity: 2.4,
    lightningKelvin: 8800,
    lightningPeakIntensity: 2.6,
    beam: 0.098,
    ribbon: 0.22,
    shadowSpan: 7.2,
  }),

  archival_daylight: buildPreset({
    id: 'archival_daylight',
    label: 'Archival Daylight',
    description: 'Clean north-window museum clarity with gentle shadow modeling and zero specular clipping.',
    background: '#1C1813',
    pureBlackBackground: false,
    hemiSkyHex: '#D6D0C4',
    hemiGroundHex: '#6F685E',
    hemiIntensity: 0.78,
    keyKelvin: 5600,
    keyScale: 0.88,
    keyIntensity: 1.62,
    keyAzimuth: -34,
    keyElevation: 52,
    keyShadowIntensity: 0.74,
    keyAngularSize: 0.020,
    fillKelvin: 6800,
    fillScale: 0.82,
    fillIntensity: 0.48,
    fillAzimuth: 136,
    fillElevation: 30,
    practicalKelvin: 2700,
    practicalIntensity: 3.8,
    practicalDistance: 4.0,
    candleKelvin: 2000,
    candleIntensity: 2.8,
    candleFlickerAmp: 0.08,
    emberKelvin: 1750,
    emberIntensity: 1.8,
    lightningKelvin: 9000,
    lightningPeakIntensity: 2.2,
    beam: 0.062,
    ribbon: 0.15,
    shadowSpan: 7.5,
  }),
});

export function resolveRoomLightingPreset(presetOrName) {
  if (typeof presetOrName === 'string') {
    if (Object.hasOwn(ROOM_LIGHTING_PRESETS, presetOrName)) {
      return ROOM_LIGHTING_PRESETS[presetOrName];
    }
    throw new RangeError(
      `createRoomLighting: unknown preset "${presetOrName}" (expected one of: ${Object.keys(ROOM_LIGHTING_PRESETS).join(', ')})`,
    );
  }
  if (presetOrName && typeof presetOrName === 'object' && presetOrName.hemi && presetOrName.key && presetOrName.fill) {
    return presetOrName;
  }
  throw new RangeError('createRoomLighting: presetName must be a valid preset key or preset object');
}

function makeMutableColor(src) {
  return [src[0], src[1], src[2]];
}

function makeMutableVec3(src) {
  return [src[0], src[1], src[2]];
}

/**
 * Evaluates a zero-allocation deterministic harmonic wave that stays strictly
 * loop-closed when `loopPeriod > 0` (snapping frequency to an integer cycle count).
 */
function harmonicWave(t, hz, phaseRad, loopPeriod) {
  if (loopPeriod > 0) {
    const k = Math.max(1, Math.round(hz * loopPeriod));
    const m = t % loopPeriod;
    const tw = m < 0 ? m + loopPeriod : m;
    const u = tw / loopPeriod;
    return Math.sin(TAU * k * u + phaseRad);
  }
  return Math.sin(TAU * hz * t + phaseRad);
}

/**
 * Creates a zero-allocation chiaroscuro room lighting controller wired to
 * NEngine's 13-slot `createLightingRig` and deterministic `assignPracticalSlots`.
 *
 * `rig` may be a `createLightingRig()` instance or `null` (when used inside a
 * `director` world's `lighting(ctx)` callback).
 */
export function createRoomLighting(rig, presetName = 'gothic_twilight', opts = {}) {
  const preset = resolveRoomLightingPreset(presetName);
  const o = opts || {};
  const exposure = o.exposure ?? 1.0;
  if (typeof exposure !== 'number' || !Number.isFinite(exposure) || exposure < 0) {
    throw new RangeError(`createRoomLighting: exposure must be finite and >= 0 (got ${String(exposure)})`);
  }
  const loopPeriod = o.loopPeriod ?? 0;
  if (typeof loopPeriod !== 'number' || !Number.isFinite(loopPeriod) || loopPeriod < 0) {
    throw new RangeError(`createRoomLighting: loopPeriod must be finite and >= 0 (got ${String(loopPeriod)})`);
  }

  const defaultFocus = Array.isArray(o.focus) && o.focus.length >= 3
    ? [o.focus[0], o.focus[1], o.focus[2]]
    : [0, 1, 0];
  const shadowSpan = o.shadowSpan ?? preset.shadowSpan;
  const background = o.pureBlackBackground === true
    ? '#000000'
    : o.pureBlackBackground === false
      ? (o.background ?? preset.background)
      : (o.background ?? preset.background);

  // Assign motivated practicals ONCE deterministically onto the fixed 8-point / 2-spot pool.
  const rawPracticals = Array.isArray(o.practicals) ? o.practicals : [];
  const normalizedPracticals = rawPracticals.map((entry, idx) => {
    if (entry && entry.userData?.practical) return entry;
    const kind = entry?.kind || 'practical';
    const role = kind === 'candle' ? preset.candle : kind === 'ember' ? preset.ember : preset.practical;
    const color = entry?.kelvin !== undefined
      ? kelvinShoulder(entry.kelvin, 0.88)
      : Array.isArray(entry?.color)
        ? clampLinearShoulder(entry.color)
        : typeof entry?.color === 'string'
          ? hexShoulder(entry.color)
          : role.color;
    const basePoint = entry?.point || (entry?.pos && !entry?.target
      ? {
          pos: entry.pos,
          color,
          intensity: entry.intensity ?? role.intensity,
          distance: entry.distance ?? role.distance,
          decay: 2.0,
        }
      : null);
    const baseSpot = entry?.spot || (entry?.pos && entry?.target
      ? {
          pos: entry.pos,
          target: entry.target,
          color,
          intensity: entry.intensity ?? role.intensity * 1.4,
          distance: entry.distance ?? Math.max(4, role.distance * 1.4),
          angle: entry.angle ?? 0.52,
          penumbra: entry.penumbra ?? 0.72,
          decay: 2.0,
        }
      : null);
    return {
      id: String(entry?.id ?? `room_practical.${idx}`),
      priority: entry?.priority ?? (kind === 'candle' ? 10 : kind === 'ember' ? 5 : 0),
      kind,
      point: basePoint,
      spot: baseSpot,
      beam: entry?.beam ?? null,
    };
  });

  const assigned = assignPracticalSlots(normalizedPracticals);

  // Track which point/spot slots respond to candleFlicker vs emberPulse without allocating per frame.
  const kindById = new Map();
  for (let i = 0; i < normalizedPracticals.length; i++) {
    const p = normalizedPracticals[i];
    const id = p.userData?.practical?.id || p.id || p.name;
    kindById.set(String(id), p.kind || p.userData?.roomKind || 'practical');
  }

  // Pre-allocate full fixed-slot lighting state once so `apply()` performs ZERO allocations.
  const points = new Array(LIGHT_SLOTS.point);
  const pointBaseIntensity = new Float64Array(LIGHT_SLOTS.point);
  const pointKindCode = new Uint8Array(LIGHT_SLOTS.point); // 0 = off/static, 1 = candle, 2 = ember, 3 = general
  for (let i = 0; i < LIGHT_SLOTS.point; i++) {
    const src = assigned.points[i];
    if (src) {
      const col = clampLinearShoulder(typeof src.color === 'string' ? hexToLinear(src.color) : src.color);
      points[i] = {
        color: makeMutableColor(col),
        intensity: src.intensity * exposure,
        pos: makeMutableVec3(src.pos),
        distance: src.distance,
        decay: 2.0,
      };
      pointBaseIntensity[i] = src.intensity * exposure;
      const id = assigned.assignedIds[i];
      const kind = kindById.get(id);
      pointKindCode[i] = kind === 'candle' ? 1 : kind === 'ember' ? 2 : 3;
    } else {
      points[i] = {
        color: [0, 0, 0],
        intensity: 0,
        pos: [0, 2, 0],
        distance: 3,
        decay: 2.0,
      };
      pointBaseIntensity[i] = 0;
      pointKindCode[i] = 0;
    }
  }

  const spots = new Array(LIGHT_SLOTS.spot);
  const spotBaseIntensity = new Float64Array(LIGHT_SLOTS.spot);
  for (let i = 0; i < LIGHT_SLOTS.spot; i++) {
    const src = assigned.spots[i];
    if (src) {
      const col = clampLinearShoulder(typeof src.color === 'string' ? hexToLinear(src.color) : src.color);
      spots[i] = {
        color: makeMutableColor(col),
        intensity: src.intensity * exposure,
        pos: makeMutableVec3(src.pos),
        target: makeMutableVec3(src.target),
        distance: src.distance,
        angle: src.angle,
        penumbra: src.penumbra,
        decay: 2.0,
      };
      spotBaseIntensity[i] = src.intensity * exposure;
    } else {
      spots[i] = {
        color: [0, 0, 0],
        intensity: 0,
        pos: [0, 3, 0],
        target: [0, 0, 0],
        distance: 6,
        angle: 0.5,
        penumbra: 0.6,
        decay: 2.0,
      };
      spotBaseIntensity[i] = 0;
    }
  }

  const beams = assigned.beams.slice(0, FX_SLOTS.beams).map((b) => ({
    from: makeMutableVec3(b.from),
    to: makeMutableVec3(b.to),
    radius: b.radius ?? 0.65,
    topRadius: b.topRadius ?? 0.14,
    alpha: (b.alpha ?? 1) * preset.air.beam,
    color: makeMutableColor(clampLinearShoulder(typeof b.color === 'string' ? hexToLinear(b.color) : b.color)),
  }));

  const ribbons = [];

  const state = {
    mood: preset.label,
    hemi: {
      sky: makeMutableColor(preset.hemi.sky),
      ground: makeMutableColor(preset.hemi.ground),
      intensity: preset.hemi.intensity * exposure,
    },
    dirs: [
      {
        color: makeMutableColor(preset.key.color),
        intensity: preset.key.intensity * exposure,
        dir: makeMutableVec3(preset.key.dir),
      },
      {
        color: makeMutableColor(preset.fill.color),
        intensity: preset.fill.intensity * exposure,
        dir: makeMutableVec3(preset.fill.dir),
      },
    ],
    points,
    spots,
    beams,
    ribbons,
    keyShadow: {
      intensity: preset.keyShadow.intensity,
      angularSize: preset.keyShadow.angularSize,
    },
    shadowSpan,
  };

  // Pre-allocated rig apply options object for zero per-frame allocations.
  const applyOpts = { focus: defaultFocus, tLocal: 0 };
  const hasExplicitCandle = pointKindCode.includes(1);
  const hasExplicitEmber = pointKindCode.includes(2);

  /**
   * Frame-pure, zero-allocation lighting evaluation.
   *
   * Modulators:
   *   - `lightning`     (0..1): storm-flash surge blending key/hemi toward crisp storm blue
   *   - `candleFlicker` (0..1): integer-harmonic warm flicker on candle practicals
   *   - `emberPulse`    (0..1): slow breathing hearth ember oscillation
   *   - `moonDrift`     (number): gentle azimuth/elevation drift (in degrees, or -1..1 scaled)
   */
  function apply(t = 0, mod = null) {
    const timeSec = Number.isFinite(t) ? t : 0;
    const lightning = mod && Number.isFinite(mod.lightning) ? clamp(mod.lightning, 0, 1) : 0;
    const candleFlicker = mod && Number.isFinite(mod.candleFlicker) ? clamp(mod.candleFlicker, 0, 2) : 0;
    const emberPulse = mod && Number.isFinite(mod.emberPulse) ? clamp(mod.emberPulse, 0, 2) : 0;
    const moonDrift = mod && Number.isFinite(mod.moonDrift) ? mod.moonDrift : 0;

    // 1. Key direction with optional deterministic moon drift.
    const keyDir = state.dirs[0].dir;
    if (moonDrift !== 0) {
      const azDrift = moonDrift * 8.0 * harmonicWave(timeSec, 0.04, 0.0, loopPeriod);
      const elDrift = moonDrift * 2.5 * harmonicWave(timeSec, 0.04, 1.5707963267948966, loopPeriod);
      const az = (preset.key.azimuth + azDrift) * DEG;
      const el = clamp(preset.key.elevation + elDrift, 5, 85) * DEG;
      const cEl = Math.cos(el);
      keyDir[0] = cEl * Math.sin(az);
      keyDir[1] = Math.sin(el);
      keyDir[2] = cEl * Math.cos(az);
    } else {
      keyDir[0] = preset.key.dir[0];
      keyDir[1] = preset.key.dir[1];
      keyDir[2] = preset.key.dir[2];
    }

    // 2. Key & hemisphere colors/intensities with lightning flash blend (strictly <= SHOULDER_MAX_LINEAR).
    const keyCol = state.dirs[0].color;
    const hemiSky = state.hemi.sky;
    const hemiGnd = state.hemi.ground;
    if (lightning > 0) {
      const lCol = preset.lightning.color;
      const lDir = preset.lightning.dir;
      const blend = lightning * 0.85;
      const omt = 1 - blend;
      keyCol[0] = clamp(preset.key.color[0] * omt + lCol[0] * blend, 0, SHOULDER_MAX_LINEAR);
      keyCol[1] = clamp(preset.key.color[1] * omt + lCol[1] * blend, 0, SHOULDER_MAX_LINEAR);
      keyCol[2] = clamp(preset.key.color[2] * omt + lCol[2] * blend, 0, SHOULDER_MAX_LINEAR);

      const hBlend = lightning * 0.55;
      const hOmt = 1 - hBlend;
      hemiSky[0] = clamp(preset.hemi.sky[0] * hOmt + lCol[0] * hBlend, 0, SHOULDER_MAX_LINEAR);
      hemiSky[1] = clamp(preset.hemi.sky[1] * hOmt + lCol[1] * hBlend, 0, SHOULDER_MAX_LINEAR);
      hemiSky[2] = clamp(preset.hemi.sky[2] * hOmt + lCol[2] * hBlend, 0, SHOULDER_MAX_LINEAR);

      // Blend key direction slightly toward lightning window direction and re-normalize in place.
      const dx = keyDir[0] * omt + lDir[0] * blend;
      const dy = keyDir[1] * omt + lDir[1] * blend;
      const dz = keyDir[2] * omt + lDir[2] * blend;
      const invLen = 1 / (Math.hypot(dx, dy, dz) || 1);
      keyDir[0] = dx * invLen;
      keyDir[1] = dy * invLen;
      keyDir[2] = dz * invLen;

      state.dirs[0].intensity = (preset.key.intensity + preset.lightning.peakIntensity * lightning) * exposure;
      state.hemi.intensity = (preset.hemi.intensity + 0.42 * lightning) * exposure;
    } else {
      keyCol[0] = preset.key.color[0];
      keyCol[1] = preset.key.color[1];
      keyCol[2] = preset.key.color[2];
      hemiSky[0] = preset.hemi.sky[0];
      hemiSky[1] = preset.hemi.sky[1];
      hemiSky[2] = preset.hemi.sky[2];
      state.dirs[0].intensity = preset.key.intensity * exposure;
      state.hemi.intensity = preset.hemi.intensity * exposure;
    }

    hemiGnd[0] = preset.hemi.ground[0];
    hemiGnd[1] = preset.hemi.ground[1];
    hemiGnd[2] = preset.hemi.ground[2];
    state.dirs[1].intensity = preset.fill.intensity * exposure;

    // 3. Practical point lights: integer-harmonic candle flicker & ember breathing.
    for (let i = 0; i < LIGHT_SLOTS.point; i++) {
      const baseI = pointBaseIntensity[i];
      if (baseI <= 0) {
        points[i].intensity = 0;
        continue;
      }
      const code = pointKindCode[i];
      let gain = 1.0;
      if (candleFlicker > 0 && (code === 1 || (!hasExplicitCandle && code === 3))) {
        const w1 = harmonicWave(timeSec, 2.5, i * 1.31, loopPeriod);
        const w2 = harmonicWave(timeSec, 5.0, i * 2.17 + 0.7, loopPeriod);
        const w3 = harmonicWave(timeSec, 0.5, i * 0.89 + 1.1, loopPeriod);
        gain += candleFlicker * preset.candle.flickerAmp * (0.55 * w1 + 0.25 * w2 + 0.20 * w3);
      }
      if (emberPulse > 0 && (code === 2 || (!hasExplicitEmber && code === 3 && i === 0))) {
        const e1 = harmonicWave(timeSec, 0.35, i * 1.73, loopPeriod);
        const e2 = harmonicWave(timeSec, 0.70, i * 0.61 + 0.9, loopPeriod);
        gain += emberPulse * preset.ember.pulseAmp * (0.72 * e1 + 0.28 * e2);
      }
      points[i].intensity = Math.max(0, baseI * gain);
    }

    // 4. Spot lights retain stable base intensity (or subtle candle flicker if modulated).
    for (let i = 0; i < LIGHT_SLOTS.spot; i++) {
      const baseI = spotBaseIntensity[i];
      if (baseI <= 0) {
        spots[i].intensity = 0;
        continue;
      }
      if (candleFlicker > 0) {
        const w = harmonicWave(timeSec, 2.5, i * 1.9 + 0.4, loopPeriod);
        spots[i].intensity = Math.max(0, baseI * (1 + candleFlicker * preset.candle.flickerAmp * 0.5 * w));
      } else {
        spots[i].intensity = baseI;
      }
    }

    if (rig && (!mod || mod.applyToRig !== false)) {
      applyOpts.focus = (mod && mod.focus) ? mod.focus : defaultFocus;
      if (loopPeriod > 0) {
        const m = timeSec % loopPeriod;
        const tw = m < 0 ? m + loopPeriod : m;
        applyOpts.tLocal = tw === 0 || tw === loopPeriod ? 0 : tw;
      } else {
        applyOpts.tLocal = timeSec;
      }
      rig.apply(state, applyOpts);
    }
    return state;
  }

  return Object.freeze({
    preset,
    background,
    state,
    assignedPracticals: assigned,
    apply,
    lighting: (ctx) => apply(ctx?.tLocal ?? 0, ctx),
  });
}

export default createRoomLighting;
