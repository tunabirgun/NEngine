# SPDX-License-Identifier: MIT
# Translated from src/core/lighting.js. Do not edit.
"""NEngine Physical Lighting Barrel

Era source library, photometry, flicker, daylight, light colour, atmosphere, and the
emitter contract. Everything here is opt-in; authored moods and fixtures are unchanged.
"""
from .photometry import (FULL_SPHERE, FOOTCANDLE_LUX, EXPOSURE_KNEE, REFERENCE_ALBEDO, EMITTER_SHAPES, coneSolidAngle,
    emitterSolidAngle, emitterArea, lumensToCandela, candelaToLumens, nitsToCandela, candelaToNits, nitsToLumens,
    lumensToNits, luxAtDistance, candelaForLux, interreflectedLux, penumbraWidth, luxToEv100, ev100ToLux,
    createExposure, blendExposure)

from .light_sources import (VALUE_BASES, LIGHT_ERAS, LIGHT_SOURCE_REFERENCES, LIGHT_SOURCES, LIGHT_SOURCE_KEYS,
    resolveLightSource, isSourceAvailable, lightEraOf, listLightSources, sourcePhotometry)

from .flicker import (FLICKER_MODELS, FLICKER_CLASSES, puffingFrequency, flameHeight, createFlickerState, evalFlicker,
    flickerGain)

from .light_color import (linearLuminance, peakNormalize, chromaticityToLinear, whiteBalance, GELS, shiftKelvin,
    applyGel, mixLightColors, HOUSE_LIGHT_ENVELOPE, houseChromaLimit, constrainLightColor, isWithinHouseLook,
    LIGHT_SCHEMES, LIGHT_STRENGTHS, SCHEME_ROLES, chromaBudget, buildLightScheme, applyLightScheme, schemeRim)

from .daylight import (STARLIGHT_LUX, FULL_MOON_LUX, DAYLIGHT_PHASES, horizontalIlluminance, airMass, daylightPhase,
    evalSolarPosition, createDaylightState, evalDaylight, daylightMood, SKY_LAYERS, MOON_ANGULAR_DIAMETER,
    createSkyBackdrop)

from .atmosphere import (FOG_BANK_SLOTS, evalFogBanks, ATMOSPHERE_PRESETS, extinctionFromVisibility, fogTransmittance,
    createAtmosphereState, blendAtmosphere, physicalBeam)

from .emitter_tags import (EMITTER_FIELDS, validateEmitter, tagEmitter, createEmitterState, createEmissiveControl,
    paintGlow, setEmitterState, emitterLevel, collectEmitters, emitterNits)

from .emitters import (emitterColor, emitterCandela, createEmitterPool)

from .area_lights import (AREA_SLOTS_MAX)
from .window_light import (SHAFT_SLOTS_MAX, windowOpening, createWindowLight)

from .physical_lighting import (createPhysicalLighting, createLightFlag, createRoomLightFlags, illuminanceAt,
    roomSurfaceArea)

__all__ = ["FULL_SPHERE", "FOOTCANDLE_LUX", "EXPOSURE_KNEE", "REFERENCE_ALBEDO", "EMITTER_SHAPES", "coneSolidAngle",
    "emitterSolidAngle", "emitterArea", "lumensToCandela", "candelaToLumens", "nitsToCandela", "candelaToNits",
    "nitsToLumens", "lumensToNits", "luxAtDistance", "candelaForLux", "interreflectedLux", "penumbraWidth",
    "luxToEv100", "ev100ToLux", "createExposure", "blendExposure", "VALUE_BASES", "LIGHT_ERAS",
    "LIGHT_SOURCE_REFERENCES", "LIGHT_SOURCES", "LIGHT_SOURCE_KEYS", "resolveLightSource", "isSourceAvailable",
    "lightEraOf", "listLightSources", "sourcePhotometry", "FLICKER_MODELS", "FLICKER_CLASSES", "puffingFrequency",
    "flameHeight", "createFlickerState", "evalFlicker", "flickerGain", "linearLuminance", "peakNormalize",
    "chromaticityToLinear", "whiteBalance", "GELS", "shiftKelvin", "applyGel", "mixLightColors", "HOUSE_LIGHT_ENVELOPE",
    "houseChromaLimit", "constrainLightColor", "isWithinHouseLook", "LIGHT_SCHEMES", "LIGHT_STRENGTHS", "SCHEME_ROLES",
    "chromaBudget", "buildLightScheme", "applyLightScheme", "schemeRim", "STARLIGHT_LUX", "FULL_MOON_LUX",
    "DAYLIGHT_PHASES", "horizontalIlluminance", "airMass", "daylightPhase", "evalSolarPosition", "createDaylightState",
    "evalDaylight", "daylightMood", "SKY_LAYERS", "MOON_ANGULAR_DIAMETER", "createSkyBackdrop", "FOG_BANK_SLOTS",
    "evalFogBanks", "ATMOSPHERE_PRESETS", "extinctionFromVisibility", "fogTransmittance", "createAtmosphereState",
    "blendAtmosphere", "physicalBeam", "EMITTER_FIELDS", "validateEmitter", "tagEmitter", "createEmitterState",
    "createEmissiveControl", "paintGlow", "setEmitterState", "emitterLevel", "collectEmitters", "emitterNits",
    "emitterColor", "emitterCandela", "createEmitterPool", "AREA_SLOTS_MAX", "SHAFT_SLOTS_MAX", "windowOpening",
    "createWindowLight", "createPhysicalLighting", "createLightFlag", "createRoomLightFlags", "illuminanceAt",
    "roomSurfaceArea"]
