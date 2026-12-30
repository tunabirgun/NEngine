# SPDX-License-Identifier: MIT
# Translated from src/core/index.js. Do not edit.
"""NEngine Core Barrel

Exports the Three.js bridge, deterministic math/digest utilities, themeable
environment helpers, procedural PBR atelier & static batchers, orthographic
stage camera, fixed-slot lighting rig, Apple Silicon TBDR render pipeline &
backend adapters, GPU overlay composer, and seek-safe scene director.
"""
from .three import (THREE, mergeGeometries, mergeVertices, toCreasedNormals, RoundedBoxGeometry)

from .math import (pi, tau, sin, cos, DEG, clamp, lerp, ease, glide, held, cosEase, cubicBezier, WEIGHTED_GLIDE,
    weightedGlide, wrapAngle, lerpAngle, hash2, smoothNoise2, hashSeed, hash01, lcg, shuffled, createDigest,
    linearToOklab, oklabToLinear, mixOklab, hexToLinear, linearToSrgb8)

from .env import (FPS, GOP, FORMATS, CC_SAFE_Y_4K, CC_SAFE_RATIO, SAFE_ZONES, resolveTheme, nightStudyTheme, getTheme,
    createTheme)

from .atelier import (UNIT_FIGURE_HEIGHT, createAtelier, applyBoxProjectedUVs, applyAssemblyUVs, signedVolume,
    flipWinding, ensureOutward, bakeStaticGroup, supportsMultiDrawBatching, createBatchedStaticGroup)

from .pbr import (PBR_FINISHES, createPBRMaterial, createStudioEnvironment)
from .picture import (COLOR_GRADES, SCATTERING_PRESETS, OCCLUSION_PRESETS, normalizeAmbientOcclusion,
    normalizeColorGrade, normalizeScattering)

from .camera import (CAMERA_NEAR, CAMERA_FAR, CAMERA_DISTANCE, createStageCamera, cameraBasis, applyCamSpec,
    lerpCamSpec, bridgeCamSpec, fitCameraToBounds, pointsOf, boundsOf, pixelsPerMetre, createProjector, createView)

from .lighting_rig import (LIGHT_SLOTS, FX_SLOTS, SHADOW_MAP_SIZE, MOODS, createMotivatedLight, composeLighting,
    glideLighting, createLightingRig)

from .lighting_palettes import (kelvinToLinear, kelvinToHex, HUE_GRADE_PRESETS, EXTENDED_MOODS, gradeMoodByHue,
    createPracticalFixtureLight, assignPracticalSlots, createPendantLamp, createWallSconce, createFestoonStringLights,
    createFloorTorchiere, LIGHTING_FIXTURES_CATALOG)

from .lighting import *
from .surface_weather import *
from .weather import *

from .render_pipeline import (SHOULDER_KNEE, SHOULDER_RANGE, SHOULDER_ASYMPTOTE, INK_CONTOUR, CONTACT_AO, CC_MATTE_TOP,
    CC_MATTE_FULL, highlightShoulder, maxDisplaySrgb8, jitterLattice, computeShadowStateHash, createWordDigest,
    FINISH_FRAGMENT, FINISH_ATMOSPHERE_FRAGMENT, DEFAULT_SURROUND_RADIUS, DEFAULT_SURROUND_STRENGTH,
    normalizeSurroundOption, normalizeShutterOption, shutterMoment, normalizeCleanContourOption)

from .overlay_composer import (PART_CARD_FRAMES, MAX_DATELINES, STAGE_SLIDE_DIP_CLEARANCE_FRAMES, OVERLAY_BEATS,
    CARD_TYPES, KINETIC_MODES, buildInterludeEnvelopes, mergeDarkEnvelopes, evaluateDarkEnvelopes,
    validateStageSlideSeparation, validateCards, evaluateEditorialStageShift, evaluateStageVisibility,
    createOverlayComposer)

from .director import (SHOT_TYPES, MAX_STATIC_HOLD_SECONDS, MAX_DARK_FRAMES, CAMERA_TRANSITION_MODES, ROOM_CAM, shotAt,
    resolveShotTransition, evaluateShots, buildSegmentDipEnvelopes, validateChoreography, createDirector,
    computeSceneSignature)

from .steady_material import (hasSteadyVertexColors, steadyVertexColors)

from .mirror import (aimMirror, mirrorPane, mirrorSight, seenInMirror)
from .vertex_normals import (updateVertexNormals)

from .loop_clock import (pulseEnvelope, smoothWindow, heartbeatEnvelope, createLoopClock)

from .room_lighting import (ROOM_LIGHTING_PRESETS, resolveRoomLightingPreset, createRoomLighting)

__all__ = ["THREE", "mergeGeometries", "mergeVertices", "toCreasedNormals", "RoundedBoxGeometry", "pi", "tau", "sin",
    "cos", "DEG", "clamp", "lerp", "ease", "glide", "held", "cosEase", "cubicBezier", "WEIGHTED_GLIDE", "weightedGlide",
    "wrapAngle", "lerpAngle", "hash2", "smoothNoise2", "hashSeed", "hash01", "lcg", "shuffled", "createDigest",
    "linearToOklab", "oklabToLinear", "mixOklab", "hexToLinear", "linearToSrgb8", "FPS", "GOP", "FORMATS",
    "CC_SAFE_Y_4K", "CC_SAFE_RATIO", "SAFE_ZONES", "resolveTheme", "nightStudyTheme", "getTheme", "createTheme",
    "UNIT_FIGURE_HEIGHT", "createAtelier", "applyBoxProjectedUVs", "applyAssemblyUVs", "signedVolume", "flipWinding",
    "ensureOutward", "bakeStaticGroup", "supportsMultiDrawBatching", "createBatchedStaticGroup", "PBR_FINISHES",
    "createPBRMaterial", "createStudioEnvironment", "COLOR_GRADES", "SCATTERING_PRESETS", "OCCLUSION_PRESETS",
    "normalizeAmbientOcclusion", "normalizeColorGrade", "normalizeScattering", "CAMERA_NEAR", "CAMERA_FAR",
    "CAMERA_DISTANCE", "createStageCamera", "cameraBasis", "applyCamSpec", "lerpCamSpec", "bridgeCamSpec",
    "fitCameraToBounds", "pointsOf", "boundsOf", "pixelsPerMetre", "createProjector", "createView", "LIGHT_SLOTS",
    "FX_SLOTS", "SHADOW_MAP_SIZE", "MOODS", "createMotivatedLight", "composeLighting", "glideLighting",
    "createLightingRig", "kelvinToLinear", "kelvinToHex", "HUE_GRADE_PRESETS", "EXTENDED_MOODS", "gradeMoodByHue",
    "createPracticalFixtureLight", "assignPracticalSlots", "createPendantLamp", "createWallSconce",
    "createFestoonStringLights", "createFloorTorchiere", "LIGHTING_FIXTURES_CATALOG", "SHOULDER_KNEE", "SHOULDER_RANGE",
    "SHOULDER_ASYMPTOTE", "INK_CONTOUR", "CONTACT_AO", "CC_MATTE_TOP", "CC_MATTE_FULL", "highlightShoulder",
    "maxDisplaySrgb8", "jitterLattice", "computeShadowStateHash", "createWordDigest", "FINISH_FRAGMENT",
    "FINISH_ATMOSPHERE_FRAGMENT", "DEFAULT_SURROUND_RADIUS", "DEFAULT_SURROUND_STRENGTH", "normalizeSurroundOption",
    "normalizeShutterOption", "shutterMoment", "normalizeCleanContourOption", "PART_CARD_FRAMES", "MAX_DATELINES",
    "STAGE_SLIDE_DIP_CLEARANCE_FRAMES", "OVERLAY_BEATS", "CARD_TYPES", "KINETIC_MODES", "buildInterludeEnvelopes",
    "mergeDarkEnvelopes", "evaluateDarkEnvelopes", "validateStageSlideSeparation", "validateCards",
    "evaluateEditorialStageShift", "evaluateStageVisibility", "createOverlayComposer", "SHOT_TYPES",
    "MAX_STATIC_HOLD_SECONDS", "MAX_DARK_FRAMES", "CAMERA_TRANSITION_MODES", "ROOM_CAM", "shotAt",
    "resolveShotTransition", "evaluateShots", "buildSegmentDipEnvelopes", "validateChoreography", "createDirector",
    "computeSceneSignature", "hasSteadyVertexColors", "steadyVertexColors", "aimMirror", "mirrorPane", "mirrorSight",
    "seenInMirror", "updateVertexNormals", "pulseEnvelope", "smoothWindow", "heartbeatEnvelope", "createLoopClock",
    "ROOM_LIGHTING_PRESETS", "resolveRoomLightingPreset", "createRoomLighting", "FULL_SPHERE", "FOOTCANDLE_LUX",
    "EXPOSURE_KNEE", "REFERENCE_ALBEDO", "EMITTER_SHAPES", "coneSolidAngle", "emitterSolidAngle", "emitterArea",
    "lumensToCandela", "candelaToLumens", "nitsToCandela", "candelaToNits", "nitsToLumens", "lumensToNits",
    "luxAtDistance", "candelaForLux", "interreflectedLux", "penumbraWidth", "luxToEv100", "ev100ToLux",
    "createExposure", "blendExposure", "VALUE_BASES", "LIGHT_ERAS", "LIGHT_SOURCE_REFERENCES", "LIGHT_SOURCES",
    "LIGHT_SOURCE_KEYS", "resolveLightSource", "isSourceAvailable", "lightEraOf", "listLightSources",
    "sourcePhotometry", "FLICKER_MODELS", "FLICKER_CLASSES", "puffingFrequency", "flameHeight", "createFlickerState",
    "evalFlicker", "flickerGain", "linearLuminance", "peakNormalize", "chromaticityToLinear", "whiteBalance", "GELS",
    "shiftKelvin", "applyGel", "mixLightColors", "HOUSE_LIGHT_ENVELOPE", "houseChromaLimit", "constrainLightColor",
    "isWithinHouseLook", "LIGHT_SCHEMES", "LIGHT_STRENGTHS", "SCHEME_ROLES", "chromaBudget", "buildLightScheme",
    "applyLightScheme", "schemeRim", "STARLIGHT_LUX", "FULL_MOON_LUX", "DAYLIGHT_PHASES", "horizontalIlluminance",
    "airMass", "daylightPhase", "evalSolarPosition", "createDaylightState", "evalDaylight", "daylightMood",
    "SKY_LAYERS", "MOON_ANGULAR_DIAMETER", "createSkyBackdrop", "FOG_BANK_SLOTS", "evalFogBanks", "ATMOSPHERE_PRESETS",
    "extinctionFromVisibility", "fogTransmittance", "createAtmosphereState", "blendAtmosphere", "physicalBeam",
    "EMITTER_FIELDS", "validateEmitter", "tagEmitter", "createEmitterState", "createEmissiveControl", "paintGlow",
    "setEmitterState", "emitterLevel", "collectEmitters", "emitterNits", "emitterColor", "emitterCandela",
    "createEmitterPool", "AREA_SLOTS_MAX", "SHAFT_SLOTS_MAX", "windowOpening", "createWindowLight",
    "createPhysicalLighting", "createLightFlag", "createRoomLightFlags", "illuminanceAt", "roomSurfaceArea",
    "PUDDLE_SLOTS", "WET_LAMP_SLOTS", "SHELTER_SLOTS", "createSurfaceWeather", "wetAlbedoFactor", "SPEED_OF_SOUND",
    "WEATHER_TRACK_SCHEMA", "WEATHER_FIELDS", "WEATHER_PRESETS", "createWeatherState", "createWeather", "createStrike",
    "evalFlash", "flashLighting", "createLightningBolt", "weatherTones", "exportWeatherTrack"]


# SPDX-License-Identifier: MIT
def createRenderPipeline(options=None, **settings):
    """Configure Blender output for an active scene, with optional per-take dimensions."""
    from ...capture import RenderPipeline
    return RenderPipeline(options, **settings)


__all__ += ["createRenderPipeline"]
