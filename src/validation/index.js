/**
 * NEngine Validation Engine Barrel
 *
 * Pure-CPU, zero-GC, Apple Silicon P-core parallelized 22-gate spatial placement,
 * anti-overlap, watertight manifold, biomechanical motion, and 3-order seek parity
 * validation suite.
 */

export {
  convexHull2D,
  polygonArea,
  polygonCentroid,
  ensureCCW,
  pointInConvex,
  distPointSegment,
  distPointPolygon,
  convexGap,
  inwardDistance,
  OBB_STRIDE,
  packOBB,
  obbWorldAABB,
  obbFromBox,
  obbCorners,
  satOBBScalar,
  satOBB,
  SpatialHash2D,
  triBoxOverlap,
  triangleAABBIntersect,
  createTriangleBoxProbe,
  triTriIntersect,
  countTriangleIntersections,
  rayTriangle,
  buildTriBVH,
  raycastTriBVHAnyHit,
  manifoldReport,
  signedVolumeOf,
  signedVolume,
  flipWinding,
  ensureOutward,
  rasterTriangles,
  maskCount,
  maskOverlap,
  dilateMask,
  trisInsideBoxThinSafe,
  pointInClosedMeshWinding,
  distSegmentSegmentSq,
  distSegmentOBBSq,
  raycastOBB,
} from './geometry.js'

export {
  EDGE_CLASSES,
  BORDER_EDGE_CLASSES,
  SURFACE_TYPES,
  localTriangles,
  tagSurface,
  tagProp,
  refreshPropGeometry,
  tagFurniture,
  tagWall,
  tagBorder,
  tagEnclosure,
  tagExclusionZone,
  tagWalkCorridor,
  tagDoorSwing,
  tagFocalTarget,
  tagHead,
  collectTags,
  localComOf,
} from './spatial_tags.js'

export {
  EDGE_LIMIT_DEFAULTS,
  EDGE_TARGETS,
  EDGE_PRESETS,
  EDGE_SUBCODES,
  resolveEdgeLimits,
  edgeRequirements,
  extractSurfaceCorners,
  prepareSurfaceEdges,
  isMatrixUpright,
  auditPropEdges,
  auditStackAncestorEdges,
  auditFurnitureFloorEdges,
  auditEdgeLimits,
} from './edge_limits.js'

export {
  VIOLATION_CODES,
  LIMITS,
  TARGETS,
  auditSceneSpatial,
  auditFrameSpatial,
  auditWorld,
  snapshotResting,
  resolveSurface,
  placePropSafely,
  stackProp,
} from './spatial_audit.js'

export {
  BORDER_VIOLATION_CODES,
  BORDER_LIMITS,
  pointInPolygon2D,
  polygonSignedDistance2D,
  pointInWallOpening,
  extractFigureVolumes,
  auditPhysicalBorders,
} from './physical_borders.js'

export {
  PHYSICS_LIMITS,
  lcg,
  shuffled,
  createDigest,
  parseDigestHex,
  formatDigestPair,
  computeSceneSignature,
  auditManifolds,
  auditTransforms,
  createMotionProbe,
  measureGripSlip,
  auditNoCrabWalk,
  auditNoFloatingIdleHands,
  createBiomechanicalProbe,
  auditSeekParity,
  auditTemporalFlicker,
  auditConveyorContinuity,
} from './physics_audit.js'

export * from './element_audit.js'
export * from './streetscape_audit.js'
export * from './paving_audit.js'

export {
  LIGHTING_VIOLATION_CODES,
  LIGHTING_LIMITS,
  LIGHTING_SETTINGS,
  auditFluxPlausibility,
  poolFluxRecords,
  auditSourceRanges,
  analyzeFlickerSignal,
  auditFlicker,
  auditFlameCoupling,
  auditIlluminance,
  auditEraConsistency,
  auditShadowCacheStability,
  auditLightBudget,
  schemeSignature,
  signatureExposure,
  schemeDistance,
  auditLightSchemes,
  auditLighting,
} from './lighting_audit.js'

export {
  getAuditWorkerCount,
  splitFrameChunks,
  auditSeekParityParallel,
  auditTimelineParallel,
} from './parallel_runner.js'

export {
  COLLISION_VIOLATION_CODES,
  HARD_COLLISION_LIMITS,
  STRICT_COLLISION_LIMITS,
  DEFAULT_COLLISION_LIMITS,
  resolveCollisionLimits,
  FIG_CAP_STRIDE,
  FIG_CAP_COUNT,
  FIG_CAP_NAMES,
  isSupportingSolid,
  auditCollisions,
  snapshotCollisionState,
  createCollisionProbe,
} from './collision_gates.js'

export {
  PHYSICAL_VIOLATION_CODES,
  PHYSICAL_LIMITS,
  auditDimensionPlausibility,
  auditMassPlausibility,
  auditTippingStability,
  auditCenterOfMassContract,
  measureSwing,
  auditPendulumRate,
  auditAnchorContract,
  auditPhysicalPlausibility,
} from './physical_plausibility.js'

export {
  MOTION_TRACK_LAYOUT,
  CLOTH_INTEGRITY_CODES,
  CLOTH_INTEGRITY_LIMITS,
  createMotionEnvelopeProbe,
  auditMotionTrack,
  auditMotionEnvelope,
  auditClothIntegrity,
  fitMotionDuration,
} from './motion_envelope.js'

export { TALK_LIMITS, recordTalk, auditTalk, auditDarts } from './talk_audit.js'

export { LIFE_LIMITS, auditLife } from './life_audit.js'

export { APPEARANCE_LIMITS, auditAppearances, findHidden } from './appearance_audit.js'
export {
  SIGHT_CROSSING_LIMITS,
  FRAMING_LIMITS,
  SILHOUETTE_LIMITS,
  crossingParts,
  auditSightCrossings,
  auditSubjectsInFrame,
  auditSilhouetteSeparation,
} from './sight_crossing_audit.js'

export { PROOF_VIOLATION_CODES, withChecked, proveAudit } from './proof.js'
export { readAuditInput } from './audit_input.js'

export { materialCovers, meshCovers, syncGeometryBounds, createSight } from './sight.js'

export {
  CONTINUITY_VIOLATION_CODES,
  HAND_FLIP_LIMITS,
  LAYER_END_SHARE,
  auditHandFlips,
  auditLayerEnds,
  poseOffsets,
} from './motion_continuity.js'

export { GAIT_LIMITS, expectedExcursion, auditGaitPosture } from './gait_posture.js'

export {
  HAND_CONTACT_TOLERANCE,
  auditHandRange,
  auditHandRates,
  auditHandSelfOverlap,
  auditHandObjectContact,
} from './hand_audit.js'

export {
  INTERACTION_CODES,
  INTERACTION_LIMITS,
  leafBoxes,
  frameBoxes,
  auditInteraction,
} from './interaction_audit.js'

export {
  CONNECTION_VIOLATION_CODES,
  CONNECTION_TOLERANCE,
  tagLine,
  collectLines,
  auditLooseParts,
  auditConnections,
} from './connection_audit.js'

export {
  OVERLAP_VIOLATION_CODES,
  OVERLAP_TOLERANCE,
  overlapDepth,
  auditOverlaps,
  auditMovingParts,
} from './overlap_audit.js'

export { HANDLE_VIOLATION_CODES, HAND_ROOM, GRIP_REACH, handRoom, auditHandleAccess } from './handle_access.js'

export {
  HAIR_VIOLATION_CODES,
  HAIR_LIMITS,
  FACE_AREA,
  auditHair,
  formatHairAudit,
  auditVertexColors,
} from './hair_audit.js'
export * from './sign_audit.js'
export * from './mirror_audit.js'
export { FOOTWEAR_VIOLATION_CODES, FOOTWEAR_LIMITS, auditFootwear, auditWornFootwear } from './footwear_audit.js'
export { fingerprintScene, diffFingerprints } from './scene_fingerprint.js'
export { readLandings } from './landings.js'
export { createSolid } from './solid_depth.js'
export { BODY_CONTACTS, bodyPartsOf } from './body_map.js'
export {
  BODY_VIOLATION_CODES,
  REST_HAND_LIMITS,
  HELD_BALANCE_LIMITS,
  auditBodies,
  bodiesGate,
  auditRestingHands,
  auditHeldBalance,
} from './body_gate.js'
export { auditScene, SCENE_GATES } from './scene_gates.js'
export { SUPPORT_TRANSFER_LIMITS, auditSupportTransfers, auditTrolleyGrip, auditTrolleyRoute, supportTransferGate } from './support_transfers.js';
export { auditObjectGrip } from './object_grips.js';
export { auditStrapClearance } from './strap_clearance.js';
export { createSurfaceClearanceProbe } from './surface_clearance.js';
export { surfaceClearanceGate } from './scene_gates.js';
export { SITTING_LIMITS, SITTING_VIOLATION_CODES, measureSeatedHandGaps, auditSitting } from './sitting_audit.js';
export {
  FIT_AXES,
  FIT_VIOLATION_CODES,
  STATURE_HEIGHTS,
  SEAT_VARIANTS,
  generateCoveringPairs,
  verifyPairCoverage,
  evaluateCombination,
  auditFitTable,
} from './fit_table.js';
