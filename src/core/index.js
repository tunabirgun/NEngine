/**
 * NEngine Core Barrel
 *
 * Exports the Three.js bridge, deterministic math/digest utilities, themeable
 * environment helpers, procedural PBR atelier & static batchers, orthographic
 * stage camera, fixed-slot lighting rig, Apple Silicon TBDR render pipeline &
 * backend adapters, GPU overlay composer, and seek-safe scene director.
 */

export {
  THREE,
  mergeGeometries,
  mergeVertices,
  toCreasedNormals,
  RoundedBoxGeometry,
} from './three.js';

export {
  pi,
  tau,
  sin,
  cos,
  DEG,
  clamp,
  lerp,
  ease,
  glide,
  held,
  cosEase,
  cubicBezier,
  WEIGHTED_GLIDE,
  weightedGlide,
  wrapAngle,
  lerpAngle,
  hash2,
  smoothNoise2,
  hashSeed,
  hash01,
  lcg,
  shuffled,
  createDigest,
  linearToOklab,
  oklabToLinear,
  mixOklab,
  hexToLinear,
  linearToSrgb8,
} from './math.js';

export {
  IS_NODE,
  FPS,
  GOP,
  FORMATS,
  CC_SAFE_Y_4K,
  CC_SAFE_RATIO,
  SAFE_ZONES,
  resolveTheme,
  nightStudyTheme,
  archivalPaperTheme,
  getTheme,
  createTheme,
} from './env.js';

export {
  UNIT_FIGURE_HEIGHT,
  createAtelier,
  applyBoxProjectedUVs,
  applyAssemblyUVs,
  signedVolume,
  flipWinding,
  ensureOutward,
  bakeStaticGroup,
  supportsMultiDrawBatching,
  createBatchedStaticGroup,
} from './atelier.js';

export { PBR_FINISHES, createPBRMaterial, createStudioEnvironment } from './pbr.js';
export {
  COLOR_GRADES, SCATTERING_PRESETS, OCCLUSION_PRESETS,
  normalizeAmbientOcclusion, normalizeColorGrade, normalizeScattering,
} from './picture.js';

export {
  CAMERA_NEAR,
  CAMERA_FAR,
  CAMERA_DISTANCE,
  createStageCamera,
  cameraBasis,
  applyCamSpec,
  lerpCamSpec,
  bridgeCamSpec,
  fitCameraToBounds,
  pointsOf,
  boundsOf,
  pixelsPerMetre,
  createProjector,
  createView,
} from './camera.js';

export {
  LIGHT_SLOTS,
  FX_SLOTS,
  SHADOW_MAP_SIZE,
  MOODS,
  createMotivatedLight,
  composeLighting,
  glideLighting,
  createLightingRig,
} from './lighting_rig.js';

export {
  kelvinToLinear,
  kelvinToHex,
  HUE_GRADE_PRESETS,
  EXTENDED_MOODS,
  gradeMoodByHue,
  createPracticalFixtureLight,
  assignPracticalSlots,
  createPendantLamp,
  createWallSconce,
  createFestoonStringLights,
  createFloorTorchiere,
  LIGHTING_FIXTURES_CATALOG,
} from './lighting_palettes.js';

export * from './lighting.js';
export * from './surface_weather.js';
export * from './weather.js';

export {
  SHOULDER_KNEE,
  SHOULDER_RANGE,
  SHOULDER_ASYMPTOTE,
  INK_CONTOUR,
  CONTACT_AO,
  MIRROR_SIZE,
  CC_MATTE_TOP,
  CC_MATTE_FULL,
  STREAM_MAGIC,
  STREAM_VERSION,
  highlightShoulder,
  maxDisplaySrgb8,
  jitterLattice,
  applyPsoMaterialSort,
  computeShadowStateHash,
  createWordDigest,
  warmUpShaders,
  FINISH_FRAGMENT,
  FINISH_ATMOSPHERE_FRAGMENT,
  DEFAULT_SURROUND_RADIUS,
  DEFAULT_SURROUND_STRENGTH,
  normalizeSurroundOption,
  normalizeShutterOption,
  shutterMoment,
  normalizeCleanContourOption,
  buildFinishFragment,
  DISPLAY_FRAGMENT,
  buildDisplayFragment,
  createRenderPipeline,
  BackendAdapter,
  MetalWebGL2Backend,
  ExternalStreamBackend,
  decodeStreamHeader,
} from './render_pipeline.js';

export {
  PART_CARD_FRAMES,
  MAX_DATELINES,
  STAGE_SLIDE_DIP_CLEARANCE_FRAMES,
  OVERLAY_BEATS,
  CARD_TYPES,
  KINETIC_MODES,
  buildInterludeEnvelopes,
  mergeDarkEnvelopes,
  evaluateDarkEnvelopes,
  validateStageSlideSeparation,
  validateCards,
  evaluateEditorialStageShift,
  evaluateStageVisibility,
  createOverlayComposer,
} from './overlay_composer.js';

export {
  SHOT_TYPES,
  MAX_STATIC_HOLD_SECONDS,
  MAX_DARK_FRAMES,
  CAMERA_TRANSITION_MODES,
  ROOM_CAM,
  shotAt,
  resolveShotTransition,
  evaluateShots,
  buildSegmentDipEnvelopes,
  validateChoreography,
  createDirector,
  computeSceneSignature,
} from './director.js';

export { hasSteadyVertexColors, steadyVertexColors } from './steady_material.js';

export { aimMirror, mirrorPane, mirrorSight, seenInMirror } from './mirror.js';
export { updateVertexNormals } from './vertex_normals.js';

export {
  pulseEnvelope,
  smoothWindow,
  heartbeatEnvelope,
  createLoopClock,
} from './loop_clock.js';

export {
  ROOM_LIGHTING_PRESETS,
  resolveRoomLightingPreset,
  createRoomLighting,
} from './room_lighting.js';
