# SPDX-License-Identifier: MIT
# Translated from src/index.js. Do not edit.
"""NEngine — Unified Top-Level ESM Entry Point

Exports all nine subsystems as clean namespaces (`themes`, `runtime`, `core`,
`kinematics`, `characters`, `library`, `validation`, `capture`, `audio`) alongside
primary high-level entry factories for ergonomic quickstarts.
"""
from .js import Obj, freeze_data, undefined
from .themes import index as themes
from .runtime import index as runtime
from .core import index as core
from .kinematics import index as kinematics
from .characters import index as characters
from .library import index as library
from .validation import index as validation
from .capture import index as capture
from .audio import index as audio
from .studio import index as studio

# High-level top-level convenience exports.
from .themes.index import (nightStudyTheme, archivalPaperTheme, getTheme, createTheme)

from .runtime.index import (createScratchPool, loadCatalogs, createMaterialInterner, createGeometryInterner,
    createBoundaryMemoizer)

from .core.index import (createAtelier, createStageCamera, createLightingRig, createMotivatedLight,
    createOverlayComposer, createDirector, createLoopClock, ROOM_LIGHTING_PRESETS, createRoomLighting)

from .studio.index import (STUDIO_DOCUMENT_VERSION, createEmptyDocument, validateStudioDocument, applyDocument)

from .characters.index import (createFigure, HAND_PRESETS, HAND_POSES, createHandPose, fitGrasp, planHandTransition,
    createReachGrasp, IDLE_PRESETS, evalIdleProfile, MOTION_CATALOG, SMOKING_MOTION_CATALOG, STICK_MOTION_CATALOG,
    DESK_ACTIVITY_CATALOG, SEAT_POSTURE_CATALOG, ACTIVITY_HAND_POSES, planHandwriting, poseHandwrite, applyHandwrite,
    planTyping, poseTyping, applyTyping, planPhoneUse, posePhone, applyPhone, planTabletUse, poseTablet, applyTablet,
    planReading, poseRead, applyRead, planMouseUse, poseMouse, applyMouse, planTrackpad, poseTrackpad, applyTrackpad,
    planPressControl, posePressControl, applyPressControl, motionDuration, planInteraction, interactionState,
    applyInteraction, contactPoint, planDoorPassage, planDoorClose, planDoorPeek, planDoorHold, planDoorKnock,
    planDoubleDoors, planSlidingPassage, planRevolvingPassage, planCupboardFetch, planSashWindow, planCasementWindow,
    planShutters, planShojiWindow, planHatchVent, planCurtainDraw, planSwitchFlick, planButtonPress, planDoorbell,
    planThermostatDial)

from .kinematics.index import (MOTION_LIMITS, MOTION_TIERS, planReachDuration, planHeadTurnDuration,
    planSitStandDuration, planGait, planWalkDuration)

from .library.index import (ARCHITECTURE_CATALOG, FURNITURE_CATALOG, PROP_CATALOG, INSTRUMENT_CATALOG, ORGANICS_CATALOG,
    MECHANISMS_CATALOG, DOOR_CATALOG, WINDOW_CATALOG, WALL_CONTROL_CATALOG, fitOpening, planOperation, driveOperation,
    guideOperation, guideState, createGlassLight, createDrape, SEATING_CATALOG, ARCH_KIT_CATALOG, ARCH_SHELL_CATALOG,
    INDOOR_SETTINGS_CATALOG, INDOOR_SETTINGS_META, INDOOR_SETTINGS_KEYS, createIndoorSetting, queryIndoorSettings,
    auditSettingEra, VESSEL_CATALOG, HANGING_LIGHT_CATALOG, CANDLE_HOLDER_CATALOG, SMOKING_CATALOG, SMOKE_CATALOG,
    STICK_CATALOG, createSmokingArticle, createStick, fitStickLength, TERRAIN_CATALOG, OUTDOOR_SETTINGS_CATALOG,
    OUTDOOR_SETTING_SPECS, OUTDOOR_SETTING_KEYS, CURTAIN_STYLES, composeShell, auditArchitecture, auditTerrain,
    createOutdoorSetting, auditOutdoorSetting, auditOutdoorSettingEra, createCurtain, createWindowInteriorBay,
    createSculpturalTree, createSeating, createVessel, arrangeStems, placeVesselSafely, createHangingLight,
    createCandleHolder, hangFixture, createScreenLight, adaptScreenExposure, screenEmitterOf, pairChairToDesk,
    pairSeating, placePropSafely, stackProp, MATERIALS, frictionBetween, measureBody, bodySpec, validateVariant,
    defineVariants, queryVariants, tagAnchors, anchorsOf)

from .validation.index import (EDGE_PRESETS, auditEdgeLimits, auditSceneSpatial, auditFrameSpatial, auditWorld,
    BORDER_VIOLATION_CODES, auditPhysicalBorders, auditManifolds, auditTransforms, auditSeekParity,
    auditTemporalFlicker, auditConveyorContinuity, COLLISION_VIOLATION_CODES, HARD_COLLISION_LIMITS,
    STRICT_COLLISION_LIMITS, resolveCollisionLimits, auditCollisions, snapshotCollisionState, createCollisionProbe,
    auditPhysicalPlausibility, createMotionEnvelopeProbe, auditMotionTrack, auditMotionEnvelope, auditGaitPosture,
    fitMotionDuration, auditHandRange, auditHandRates, auditHandSelfOverlap, auditHandObjectContact, INTERACTION_CODES,
    INTERACTION_LIMITS, auditInteraction, readLandings)

from .capture.index import (captureSharded, planShards)

from .audio.index import (SOUND_CATALOG, VOICE_CATALOG, SOUND_LEVELS, querySounds, queryVoices, planPlacement,
    soundsForSetting, cuesFromWeather, cuesFromWalk, cuesFromLandings, auditClip, auditMix)

NEngine = freeze_data(Obj(
# @__PURE__
themes=themes, runtime=runtime, core=core, kinematics=kinematics, characters=characters, library=library, validation=validation, capture=capture, audio=audio, studio=studio))

# Lazy zero-side-effect catalog registry compatible with `"sideEffects": false` tree-shaking.
_rootRegistry = None

def rootRegistry():
    global _rootRegistry
    if not _rootRegistry:
        _rootRegistry = runtime.buildCatalogRegistry(NEngine)
    return _rootRegistry

def resolveCatalog(route, namespaces=undefined):
    if namespaces is undefined:
        namespaces = None
    return runtime.resolveCatalog(route, namespaces) if namespaces else rootRegistry().resolve(route)

def listCatalogRoutes(filter=undefined, namespaces=undefined):
    if filter is undefined:
        filter = None
    if namespaces is undefined:
        namespaces = None
    return runtime.listCatalogRoutes(filter, namespaces) if namespaces else rootRegistry().list(filter)

default_export = NEngine

__all__ = ["themes", "runtime", "core", "kinematics", "characters", "library", "validation", "capture", "audio",
    "studio", "nightStudyTheme", "archivalPaperTheme", "getTheme", "createTheme", "createScratchPool", "loadCatalogs",
    "createMaterialInterner", "createGeometryInterner", "createBoundaryMemoizer", "createAtelier", "createStageCamera",
    "createLightingRig", "createMotivatedLight", "createOverlayComposer", "createDirector", "createLoopClock",
    "ROOM_LIGHTING_PRESETS", "createRoomLighting", "STUDIO_DOCUMENT_VERSION", "createEmptyDocument",
    "validateStudioDocument", "applyDocument", "createFigure", "HAND_PRESETS", "HAND_POSES", "createHandPose",
    "fitGrasp", "planHandTransition", "createReachGrasp", "IDLE_PRESETS", "evalIdleProfile", "MOTION_CATALOG",
    "SMOKING_MOTION_CATALOG", "STICK_MOTION_CATALOG", "DESK_ACTIVITY_CATALOG", "SEAT_POSTURE_CATALOG",
    "ACTIVITY_HAND_POSES", "planHandwriting", "poseHandwrite", "applyHandwrite", "planTyping", "poseTyping",
    "applyTyping", "planPhoneUse", "posePhone", "applyPhone", "planTabletUse", "poseTablet", "applyTablet",
    "planReading", "poseRead", "applyRead", "planMouseUse", "poseMouse", "applyMouse", "planTrackpad", "poseTrackpad",
    "applyTrackpad", "planPressControl", "posePressControl", "applyPressControl", "motionDuration", "planInteraction",
    "interactionState", "applyInteraction", "contactPoint", "planDoorPassage", "planDoorClose", "planDoorPeek",
    "planDoorHold", "planDoorKnock", "planDoubleDoors", "planSlidingPassage", "planRevolvingPassage",
    "planCupboardFetch", "planSashWindow", "planCasementWindow", "planShutters", "planShojiWindow", "planHatchVent",
    "planCurtainDraw", "planSwitchFlick", "planButtonPress", "planDoorbell", "planThermostatDial", "MOTION_LIMITS",
    "MOTION_TIERS", "planReachDuration", "planHeadTurnDuration", "planSitStandDuration", "planGait", "planWalkDuration",
    "ARCHITECTURE_CATALOG", "FURNITURE_CATALOG", "PROP_CATALOG", "INSTRUMENT_CATALOG", "ORGANICS_CATALOG",
    "MECHANISMS_CATALOG", "DOOR_CATALOG", "WINDOW_CATALOG", "WALL_CONTROL_CATALOG", "fitOpening", "planOperation",
    "driveOperation", "guideOperation", "guideState", "createGlassLight", "createDrape", "SEATING_CATALOG",
    "ARCH_KIT_CATALOG", "ARCH_SHELL_CATALOG", "INDOOR_SETTINGS_CATALOG", "INDOOR_SETTINGS_META", "INDOOR_SETTINGS_KEYS",
    "createIndoorSetting", "queryIndoorSettings", "auditSettingEra", "VESSEL_CATALOG", "HANGING_LIGHT_CATALOG",
    "CANDLE_HOLDER_CATALOG", "SMOKING_CATALOG", "SMOKE_CATALOG", "STICK_CATALOG", "createSmokingArticle", "createStick",
    "fitStickLength", "TERRAIN_CATALOG", "OUTDOOR_SETTINGS_CATALOG", "OUTDOOR_SETTING_SPECS", "OUTDOOR_SETTING_KEYS",
    "CURTAIN_STYLES", "composeShell", "auditArchitecture", "auditTerrain", "createOutdoorSetting",
    "auditOutdoorSetting", "auditOutdoorSettingEra", "createCurtain", "createWindowInteriorBay", "createSculpturalTree",
    "createSeating", "createVessel", "arrangeStems", "placeVesselSafely", "createHangingLight", "createCandleHolder",
    "hangFixture", "createScreenLight", "adaptScreenExposure", "screenEmitterOf", "pairChairToDesk", "pairSeating",
    "placePropSafely", "stackProp", "MATERIALS", "frictionBetween", "measureBody", "bodySpec", "validateVariant",
    "defineVariants", "queryVariants", "tagAnchors", "anchorsOf", "EDGE_PRESETS", "auditEdgeLimits",
    "auditSceneSpatial", "auditFrameSpatial", "auditWorld", "BORDER_VIOLATION_CODES", "auditPhysicalBorders",
    "auditManifolds", "auditTransforms", "auditSeekParity", "auditTemporalFlicker", "auditConveyorContinuity",
    "COLLISION_VIOLATION_CODES", "HARD_COLLISION_LIMITS", "STRICT_COLLISION_LIMITS", "resolveCollisionLimits",
    "auditCollisions", "snapshotCollisionState", "createCollisionProbe", "auditPhysicalPlausibility",
    "createMotionEnvelopeProbe", "auditMotionTrack", "auditMotionEnvelope", "auditGaitPosture", "fitMotionDuration",
    "auditHandRange", "auditHandRates", "auditHandSelfOverlap", "auditHandObjectContact", "INTERACTION_CODES",
    "INTERACTION_LIMITS", "auditInteraction", "readLandings", "captureSharded", "planShards", "SOUND_CATALOG",
    "VOICE_CATALOG", "SOUND_LEVELS", "querySounds", "queryVoices", "planPlacement", "soundsForSetting",
    "cuesFromWeather", "cuesFromWalk", "cuesFromLandings", "auditClip", "auditMix", "NEngine", "resolveCatalog",
    "listCatalogRoutes"]


# SPDX-License-Identifier: MIT
from .runtime.index import probeHardware, recommendSchedule
from .core.index import createRenderPipeline
__all__ += ["probeHardware", "recommendSchedule", "createRenderPipeline"]
