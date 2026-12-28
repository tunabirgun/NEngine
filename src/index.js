/**
 * NEngine — Unified Top-Level ESM Entry Point
 *
 * Exports all nine subsystems as clean namespaces (`themes`, `runtime`, `core`,
 * `kinematics`, `characters`, `library`, `validation`, `capture`, `audio`) alongside
 * primary high-level entry factories for ergonomic quickstarts.
 */

import * as themes from './themes/index.js';
import * as runtime from './runtime/index.js';
import * as core from './core/index.js';
import * as kinematics from './kinematics/index.js';
import * as characters from './characters/index.js';
import * as library from './library/index.js';
import * as validation from './validation/index.js';
import * as capture from './capture/index.js';
import * as audio from './audio/index.js';
import * as studio from './studio/index.js';

export {
  themes,
  runtime,
  core,
  kinematics,
  characters,
  library,
  validation,
  capture,
  audio,
  studio,
};

// High-level top-level convenience exports.
export {
  nightStudyTheme,
  archivalPaperTheme,
  getTheme,
  createTheme,
} from './themes/index.js';

export {
  probeHardware,
  recommendSchedule,
  createScratchPool,
  loadCatalogs,
  createMaterialInterner,
  createGeometryInterner,
  createBoundaryMemoizer,
} from './runtime/index.js';

export {
  createAtelier,
  createStageCamera,
  createLightingRig,
  createMotivatedLight,
  createRenderPipeline,
  createOverlayComposer,
  createDirector,
  createLoopClock,
  ROOM_LIGHTING_PRESETS,
  createRoomLighting,
} from './core/index.js';

export {
  STUDIO_DOCUMENT_VERSION,
  createEmptyDocument,
  validateStudioDocument,
  loadStudioDocument,
  saveStudioDocument,
  applyDocument,
} from './studio/index.js';

export {
  createFigure,
  HAND_PRESETS,
  HAND_POSES,
  createHandPose,
  fitGrasp,
  planHandTransition,
  createReachGrasp,
  IDLE_PRESETS,
  evalIdleProfile,
  MOTION_CATALOG,
  SMOKING_MOTION_CATALOG,
  STICK_MOTION_CATALOG,
  DESK_ACTIVITY_CATALOG,
  SEAT_POSTURE_CATALOG,
  ACTIVITY_HAND_POSES,
  planHandwriting,
  poseHandwrite,
  applyHandwrite,
  planTyping,
  poseTyping,
  applyTyping,
  planPhoneUse,
  posePhone,
  applyPhone,
  planTabletUse,
  poseTablet,
  applyTablet,
  planReading,
  poseRead,
  applyRead,
  planMouseUse,
  poseMouse,
  applyMouse,
  planTrackpad,
  poseTrackpad,
  applyTrackpad,
  planPressControl,
  posePressControl,
  applyPressControl,
  motionDuration,
  planInteraction,
  interactionState,
  applyInteraction,
  contactPoint,
  planDoorPassage,
  planDoorClose,
  planDoorPeek,
  planDoorHold,
  planDoorKnock,
  planDoubleDoors,
  planSlidingPassage,
  planRevolvingPassage,
  planCupboardFetch,
  planSashWindow,
  planCasementWindow,
  planShutters,
  planShojiWindow,
  planHatchVent,
  planCurtainDraw,
  planSwitchFlick,
  planButtonPress,
  planDoorbell,
  planThermostatDial,
} from './characters/index.js';

export {
  MOTION_LIMITS,
  MOTION_TIERS,
  planReachDuration,
  planHeadTurnDuration,
  planSitStandDuration,
  planGait,
  planWalkDuration,
} from './kinematics/index.js';

export {
  ARCHITECTURE_CATALOG,
  FURNITURE_CATALOG,
  PROP_CATALOG,
  INSTRUMENT_CATALOG,
  ORGANICS_CATALOG,
  MECHANISMS_CATALOG,
  DOOR_CATALOG,
  WINDOW_CATALOG,
  WALL_CONTROL_CATALOG,
  fitOpening,
  planOperation,
  driveOperation,
  guideOperation,
  guideState,
  createGlassLight,
  createDrape,
  SEATING_CATALOG,
  ARCH_KIT_CATALOG,
  ARCH_SHELL_CATALOG,
  INDOOR_SETTINGS_CATALOG,
  INDOOR_SETTINGS_META,
  INDOOR_SETTINGS_KEYS,
  createIndoorSetting,
  queryIndoorSettings,
  auditSettingEra,
  VESSEL_CATALOG,
  HANGING_LIGHT_CATALOG,
  CANDLE_HOLDER_CATALOG,
  SMOKING_CATALOG,
  SMOKE_CATALOG,
  STICK_CATALOG,
  createSmokingArticle,
  createStick,
  fitStickLength,
  TERRAIN_CATALOG,
  OUTDOOR_SETTINGS_CATALOG,
  OUTDOOR_SETTING_SPECS,
  OUTDOOR_SETTING_KEYS,
  CURTAIN_STYLES,
  composeShell,
  auditArchitecture,
  auditTerrain,
  createOutdoorSetting,
  auditOutdoorSetting,
  auditOutdoorSettingEra,
  createCurtain,
  createWindowInteriorBay,
  createSculpturalTree,
  createSeating,
  createVessel,
  arrangeStems,
  placeVesselSafely,
  createHangingLight,
  createCandleHolder,
  hangFixture,
  createScreenLight,
  adaptScreenExposure,
  screenEmitterOf,
  pairChairToDesk,
  pairSeating,
  placePropSafely,
  stackProp,
  MATERIALS,
  frictionBetween,
  measureBody,
  bodySpec,
  validateVariant,
  defineVariants,
  queryVariants,
  tagAnchors,
  anchorsOf,
} from './library/index.js';

export {
  EDGE_PRESETS,
  auditEdgeLimits,
  auditSceneSpatial,
  auditFrameSpatial,
  auditWorld,
  BORDER_VIOLATION_CODES,
  auditPhysicalBorders,
  auditManifolds,
  auditTransforms,
  auditSeekParity,
  auditSeekParityParallel,
  auditTimelineParallel,
  auditTemporalFlicker,
  auditConveyorContinuity,
  COLLISION_VIOLATION_CODES,
  HARD_COLLISION_LIMITS,
  STRICT_COLLISION_LIMITS,
  resolveCollisionLimits,
  auditCollisions,
  snapshotCollisionState,
  createCollisionProbe,
  auditPhysicalPlausibility,
  createMotionEnvelopeProbe,
  auditMotionTrack,
  auditMotionEnvelope,
  auditGaitPosture,
  fitMotionDuration,
  auditHandRange,
  auditHandRates,
  auditHandSelfOverlap,
  auditHandObjectContact,
  INTERACTION_CODES,
  INTERACTION_LIMITS,
  auditInteraction,
  readLandings,
} from './validation/index.js';

export { captureSharded, planShards } from './capture/index.js';

export {
  SOUND_CATALOG,
  VOICE_CATALOG,
  SOUND_LEVELS,
  querySounds,
  queryVoices,
  planPlacement,
  soundsForSetting,
  cuesFromWeather,
  cuesFromWalk,
  cuesFromLandings,
  auditClip,
  auditMix,
  createAudioClient,
} from './audio/index.js';

export const NEngine = /* @__PURE__ */ Object.freeze({
  themes,
  runtime,
  core,
  kinematics,
  characters,
  library,
  validation,
  capture,
  audio,
  studio,
});

// Lazy zero-side-effect catalog registry compatible with `"sideEffects": false` tree-shaking.
let _rootRegistry = null;
function rootRegistry() {
  if (!_rootRegistry) _rootRegistry = runtime.buildCatalogRegistry(NEngine);
  return _rootRegistry;
}

export function resolveCatalog(route, namespaces = null) {
  return namespaces ? runtime.resolveCatalog(route, namespaces) : rootRegistry().resolve(route);
}

export function listCatalogRoutes(filter = null, namespaces = null) {
  return namespaces ? runtime.listCatalogRoutes(filter, namespaces) : rootRegistry().list(filter);
}

export default NEngine;
