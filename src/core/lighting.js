/**
 * NEngine Physical Lighting Barrel
 *
 * Era source library, photometry, flicker, daylight, light colour, atmosphere, and the
 * emitter contract. Everything here is opt-in; authored moods and fixtures are unchanged.
 */

export {
  FULL_SPHERE,
  FOOTCANDLE_LUX,
  EXPOSURE_KNEE,
  REFERENCE_ALBEDO,
  EMITTER_SHAPES,
  coneSolidAngle,
  emitterSolidAngle,
  emitterArea,
  lumensToCandela,
  candelaToLumens,
  nitsToCandela,
  candelaToNits,
  nitsToLumens,
  lumensToNits,
  luxAtDistance,
  candelaForLux,
  interreflectedLux,
  penumbraWidth,
  luxToEv100,
  ev100ToLux,
  createExposure,
  blendExposure,
} from './photometry.js';

export {
  VALUE_BASES,
  LIGHT_ERAS,
  LIGHT_SOURCE_REFERENCES,
  LIGHT_SOURCES,
  LIGHT_SOURCE_KEYS,
  resolveLightSource,
  isSourceAvailable,
  lightEraOf,
  listLightSources,
  sourcePhotometry,
} from './light_sources.js';

export {
  FLICKER_MODELS,
  FLICKER_CLASSES,
  puffingFrequency,
  flameHeight,
  createFlickerState,
  evalFlicker,
  flickerGain,
} from './flicker.js';

export {
  linearLuminance,
  peakNormalize,
  chromaticityToLinear,
  whiteBalance,
  GELS,
  shiftKelvin,
  applyGel,
  mixLightColors,
  HOUSE_LIGHT_ENVELOPE,
  houseChromaLimit,
  constrainLightColor,
  isWithinHouseLook,
  LIGHT_SCHEMES,
  LIGHT_STRENGTHS,
  SCHEME_ROLES,
  chromaBudget,
  buildLightScheme,
  applyLightScheme,
  schemeRim,
} from './light_color.js';

export {
  STARLIGHT_LUX,
  FULL_MOON_LUX,
  DAYLIGHT_PHASES,
  horizontalIlluminance,
  airMass,
  daylightPhase,
  evalSolarPosition,
  createDaylightState,
  evalDaylight,
  daylightMood,
  SKY_LAYERS,
  MOON_ANGULAR_DIAMETER,
  createSkyBackdrop,
} from './daylight.js';

export {
  FOG_BANK_SLOTS,
  evalFogBanks,
  ATMOSPHERE_PRESETS,
  extinctionFromVisibility,
  fogTransmittance,
  createAtmosphereState,
  blendAtmosphere,
  physicalBeam,
} from './atmosphere.js';

export {
  EMITTER_FIELDS,
  validateEmitter,
  tagEmitter,
  createEmitterState,
  createEmissiveControl,
  paintGlow,
  setEmitterState,
  emitterLevel,
  collectEmitters,
  emitterNits,
} from './emitter_tags.js';

export { emitterColor, emitterCandela, createEmitterPool } from './emitters.js';

export { AREA_SLOTS_MAX } from './area_lights.js';
export { SHAFT_SLOTS_MAX, windowOpening, createWindowLight } from './window_light.js';

export { createPhysicalLighting, createLightFlag, createRoomLightFlags, illuminanceAt, roomSurfaceArea } from './physical_lighting.js';
