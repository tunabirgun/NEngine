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

export {
  getAuditWorkerCount,
  splitFrameChunks,
  auditSeekParityParallel,
  auditTimelineParallel,
} from './parallel_runner.js'
