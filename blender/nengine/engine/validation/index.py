# SPDX-License-Identifier: MIT
# Translated from src/validation/index.js. Do not edit.
"""NEngine Validation Engine Barrel

Pure-CPU, zero-GC, Apple Silicon P-core parallelized 22-gate spatial placement,
anti-overlap, watertight manifold, biomechanical motion, and 3-order seek parity
validation suite.
"""
from .geometry import (convexHull2D, polygonArea, polygonCentroid, ensureCCW, pointInConvex, distPointSegment,
    distPointPolygon, convexGap, inwardDistance, OBB_STRIDE, packOBB, obbWorldAABB, obbFromBox, obbCorners,
    satOBBScalar, satOBB, SpatialHash2D, triBoxOverlap, triangleAABBIntersect, createTriangleBoxProbe, triTriIntersect,
    countTriangleIntersections, rayTriangle, buildTriBVH, raycastTriBVHAnyHit, manifoldReport, signedVolumeOf,
    signedVolume, flipWinding, ensureOutward, rasterTriangles, maskCount, maskOverlap, dilateMask,
    trisInsideBoxThinSafe, pointInClosedMeshWinding, distSegmentSegmentSq, distSegmentOBBSq, raycastOBB)

from .spatial_tags import (EDGE_CLASSES, BORDER_EDGE_CLASSES, SURFACE_TYPES, localTriangles, tagSurface, tagProp,
    refreshPropGeometry, tagFurniture, tagWall, tagBorder, tagEnclosure, tagExclusionZone, tagWalkCorridor,
    tagDoorSwing, tagFocalTarget, tagHead, collectTags, localComOf)

from .edge_limits import (EDGE_LIMIT_DEFAULTS, EDGE_TARGETS, EDGE_PRESETS, EDGE_SUBCODES, resolveEdgeLimits,
    edgeRequirements, extractSurfaceCorners, prepareSurfaceEdges, isMatrixUpright, auditPropEdges,
    auditStackAncestorEdges, auditFurnitureFloorEdges, auditEdgeLimits)

from .spatial_audit import (VIOLATION_CODES, LIMITS, TARGETS, auditSceneSpatial, auditFrameSpatial, auditWorld,
    snapshotResting, resolveSurface, placePropSafely, stackProp)

from .physical_borders import (BORDER_VIOLATION_CODES, BORDER_LIMITS, pointInPolygon2D, polygonSignedDistance2D,
    pointInWallOpening, extractFigureVolumes, auditPhysicalBorders)

from .physics_audit import (PHYSICS_LIMITS, lcg, shuffled, createDigest, parseDigestHex, formatDigestPair,
    computeSceneSignature, auditManifolds, auditTransforms, createMotionProbe, measureGripSlip, auditNoCrabWalk,
    auditNoFloatingIdleHands, createBiomechanicalProbe, auditSeekParity, auditTemporalFlicker, auditConveyorContinuity)

from .element_audit import *
from .streetscape_audit import *
from .paving_audit import *

from .lighting_audit import (LIGHTING_VIOLATION_CODES, LIGHTING_LIMITS, LIGHTING_SETTINGS, auditFluxPlausibility,
    poolFluxRecords, auditSourceRanges, analyzeFlickerSignal, auditFlicker, auditFlameCoupling, auditIlluminance,
    auditEraConsistency, auditShadowCacheStability, auditLightBudget, schemeSignature, signatureExposure,
    schemeDistance, auditLightSchemes, auditLighting)

from .parallel_runner import (splitFrameChunks)

from .collision_gates import (COLLISION_VIOLATION_CODES, HARD_COLLISION_LIMITS, STRICT_COLLISION_LIMITS,
    DEFAULT_COLLISION_LIMITS, resolveCollisionLimits, FIG_CAP_STRIDE, FIG_CAP_COUNT, FIG_CAP_NAMES, isSupportingSolid,
    auditCollisions, snapshotCollisionState, createCollisionProbe)

from .physical_plausibility import (PHYSICAL_VIOLATION_CODES, PHYSICAL_LIMITS, auditDimensionPlausibility,
    auditMassPlausibility, auditTippingStability, auditCenterOfMassContract, measureSwing, auditPendulumRate,
    auditAnchorContract, auditPhysicalPlausibility)

from .motion_envelope import (MOTION_TRACK_LAYOUT, CLOTH_INTEGRITY_CODES, CLOTH_INTEGRITY_LIMITS,
    createMotionEnvelopeProbe, auditMotionTrack, auditMotionEnvelope, auditClothIntegrity, fitMotionDuration)

from .talk_audit import (TALK_LIMITS, recordTalk, auditTalk, auditDarts)

from .life_audit import (LIFE_LIMITS, auditLife)

from .appearance_audit import (APPEARANCE_LIMITS, auditAppearances, findHidden)
from .sight_crossing_audit import (SIGHT_CROSSING_LIMITS, FRAMING_LIMITS, SILHOUETTE_LIMITS, crossingParts,
    auditSightCrossings, auditSubjectsInFrame, auditSilhouetteSeparation)

from .proof import (PROOF_VIOLATION_CODES, withChecked, proveAudit)
from .audit_input import (readAuditInput)

from .sight import (materialCovers, meshCovers, syncGeometryBounds, createSight)

from .motion_continuity import (CONTINUITY_VIOLATION_CODES, HAND_FLIP_LIMITS, LAYER_END_SHARE, auditHandFlips,
    auditLayerEnds, poseOffsets)

from .gait_posture import (GAIT_LIMITS, expectedExcursion, auditGaitPosture)

from .hand_audit import (HAND_CONTACT_TOLERANCE, auditHandRange, auditHandRates, auditHandSelfOverlap,
    auditHandObjectContact)

from .interaction_audit import (INTERACTION_CODES, INTERACTION_LIMITS, leafBoxes, frameBoxes, auditInteraction)

from .connection_audit import (CONNECTION_VIOLATION_CODES, CONNECTION_TOLERANCE, tagLine, collectLines, auditLooseParts,
    auditConnections)

from .overlap_audit import (OVERLAP_VIOLATION_CODES, OVERLAP_TOLERANCE, overlapDepth, auditOverlaps, auditMovingParts)

from .handle_access import (HANDLE_VIOLATION_CODES, HAND_ROOM, GRIP_REACH, handRoom, auditHandleAccess)

from .hair_audit import (HAIR_VIOLATION_CODES, HAIR_LIMITS, FACE_AREA, auditHair, formatHairAudit, auditVertexColors)
from .sign_audit import *
from .mirror_audit import *
from .footwear_audit import (FOOTWEAR_VIOLATION_CODES, FOOTWEAR_LIMITS, auditFootwear, auditWornFootwear)
from .scene_fingerprint import (fingerprintScene, diffFingerprints)
from .landings import (readLandings)
from .solid_depth import (createSolid)
from .body_map import (BODY_CONTACTS, bodyPartsOf)
from .body_gate import (BODY_VIOLATION_CODES, REST_HAND_LIMITS, HELD_BALANCE_LIMITS, auditBodies, bodiesGate,
    auditRestingHands, auditHeldBalance)
from .scene_gates import (auditScene, SCENE_GATES)
from .support_transfers import (SUPPORT_TRANSFER_LIMITS, auditSupportTransfers, auditTrolleyGrip, auditTrolleyRoute,
    supportTransferGate)
from .object_grips import (auditObjectGrip)
from .strap_clearance import (auditStrapClearance)
from .surface_clearance import (createSurfaceClearanceProbe)
from .scene_gates import (surfaceClearanceGate)
from .sitting_audit import (SITTING_LIMITS, SITTING_VIOLATION_CODES, measureSeatedHandGaps, auditSitting)
from .fit_table import (FIT_AXES, FIT_VIOLATION_CODES, STATURE_HEIGHTS, SEAT_VARIANTS, generateCoveringPairs,
    verifyPairCoverage, evaluateCombination, auditFitTable)

__all__ = ["convexHull2D", "polygonArea", "polygonCentroid", "ensureCCW", "pointInConvex", "distPointSegment",
    "distPointPolygon", "convexGap", "inwardDistance", "OBB_STRIDE", "packOBB", "obbWorldAABB", "obbFromBox",
    "obbCorners", "satOBBScalar", "satOBB", "SpatialHash2D", "triBoxOverlap", "triangleAABBIntersect",
    "createTriangleBoxProbe", "triTriIntersect", "countTriangleIntersections", "rayTriangle", "buildTriBVH",
    "raycastTriBVHAnyHit", "manifoldReport", "signedVolumeOf", "signedVolume", "flipWinding", "ensureOutward",
    "rasterTriangles", "maskCount", "maskOverlap", "dilateMask", "trisInsideBoxThinSafe", "pointInClosedMeshWinding",
    "distSegmentSegmentSq", "distSegmentOBBSq", "raycastOBB", "EDGE_CLASSES", "BORDER_EDGE_CLASSES", "SURFACE_TYPES",
    "localTriangles", "tagSurface", "tagProp", "refreshPropGeometry", "tagFurniture", "tagWall", "tagBorder",
    "tagEnclosure", "tagExclusionZone", "tagWalkCorridor", "tagDoorSwing", "tagFocalTarget", "tagHead", "collectTags",
    "localComOf", "EDGE_LIMIT_DEFAULTS", "EDGE_TARGETS", "EDGE_PRESETS", "EDGE_SUBCODES", "resolveEdgeLimits",
    "edgeRequirements", "extractSurfaceCorners", "prepareSurfaceEdges", "isMatrixUpright", "auditPropEdges",
    "auditStackAncestorEdges", "auditFurnitureFloorEdges", "auditEdgeLimits", "VIOLATION_CODES", "LIMITS", "TARGETS",
    "auditSceneSpatial", "auditFrameSpatial", "auditWorld", "snapshotResting", "resolveSurface", "placePropSafely",
    "stackProp", "BORDER_VIOLATION_CODES", "BORDER_LIMITS", "pointInPolygon2D", "polygonSignedDistance2D",
    "pointInWallOpening", "extractFigureVolumes", "auditPhysicalBorders", "PHYSICS_LIMITS", "lcg", "shuffled",
    "createDigest", "parseDigestHex", "formatDigestPair", "computeSceneSignature", "auditManifolds", "auditTransforms",
    "createMotionProbe", "measureGripSlip", "auditNoCrabWalk", "auditNoFloatingIdleHands", "createBiomechanicalProbe",
    "auditSeekParity", "auditTemporalFlicker", "auditConveyorContinuity", "LIGHTING_VIOLATION_CODES", "LIGHTING_LIMITS",
    "LIGHTING_SETTINGS", "auditFluxPlausibility", "poolFluxRecords", "auditSourceRanges", "analyzeFlickerSignal",
    "auditFlicker", "auditFlameCoupling", "auditIlluminance", "auditEraConsistency", "auditShadowCacheStability",
    "auditLightBudget", "schemeSignature", "signatureExposure", "schemeDistance", "auditLightSchemes", "auditLighting",
    "splitFrameChunks", "COLLISION_VIOLATION_CODES", "HARD_COLLISION_LIMITS", "STRICT_COLLISION_LIMITS",
    "DEFAULT_COLLISION_LIMITS", "resolveCollisionLimits", "FIG_CAP_STRIDE", "FIG_CAP_COUNT", "FIG_CAP_NAMES",
    "isSupportingSolid", "auditCollisions", "snapshotCollisionState", "createCollisionProbe",
    "PHYSICAL_VIOLATION_CODES", "PHYSICAL_LIMITS", "auditDimensionPlausibility", "auditMassPlausibility",
    "auditTippingStability", "auditCenterOfMassContract", "measureSwing", "auditPendulumRate", "auditAnchorContract",
    "auditPhysicalPlausibility", "MOTION_TRACK_LAYOUT", "CLOTH_INTEGRITY_CODES", "CLOTH_INTEGRITY_LIMITS",
    "createMotionEnvelopeProbe", "auditMotionTrack", "auditMotionEnvelope", "auditClothIntegrity", "fitMotionDuration",
    "TALK_LIMITS", "recordTalk", "auditTalk", "auditDarts", "LIFE_LIMITS", "auditLife", "APPEARANCE_LIMITS",
    "auditAppearances", "findHidden", "SIGHT_CROSSING_LIMITS", "FRAMING_LIMITS", "SILHOUETTE_LIMITS", "crossingParts",
    "auditSightCrossings", "auditSubjectsInFrame", "auditSilhouetteSeparation", "PROOF_VIOLATION_CODES", "withChecked",
    "proveAudit", "readAuditInput", "materialCovers", "meshCovers", "syncGeometryBounds", "createSight",
    "CONTINUITY_VIOLATION_CODES", "HAND_FLIP_LIMITS", "LAYER_END_SHARE", "auditHandFlips", "auditLayerEnds",
    "poseOffsets", "GAIT_LIMITS", "expectedExcursion", "auditGaitPosture", "HAND_CONTACT_TOLERANCE", "auditHandRange",
    "auditHandRates", "auditHandSelfOverlap", "auditHandObjectContact", "INTERACTION_CODES", "INTERACTION_LIMITS",
    "leafBoxes", "frameBoxes", "auditInteraction", "CONNECTION_VIOLATION_CODES", "CONNECTION_TOLERANCE", "tagLine",
    "collectLines", "auditLooseParts", "auditConnections", "OVERLAP_VIOLATION_CODES", "OVERLAP_TOLERANCE",
    "overlapDepth", "auditOverlaps", "auditMovingParts", "HANDLE_VIOLATION_CODES", "HAND_ROOM", "GRIP_REACH",
    "handRoom", "auditHandleAccess", "HAIR_VIOLATION_CODES", "HAIR_LIMITS", "FACE_AREA", "auditHair", "formatHairAudit",
    "auditVertexColors", "FOOTWEAR_VIOLATION_CODES", "FOOTWEAR_LIMITS", "auditFootwear", "auditWornFootwear",
    "fingerprintScene", "diffFingerprints", "readLandings", "createSolid", "BODY_CONTACTS", "bodyPartsOf",
    "BODY_VIOLATION_CODES", "REST_HAND_LIMITS", "HELD_BALANCE_LIMITS", "auditBodies", "bodiesGate", "auditRestingHands",
    "auditHeldBalance", "auditScene", "SCENE_GATES", "SUPPORT_TRANSFER_LIMITS", "auditSupportTransfers",
    "auditTrolleyGrip", "auditTrolleyRoute", "supportTransferGate", "auditObjectGrip", "auditStrapClearance",
    "createSurfaceClearanceProbe", "surfaceClearanceGate", "SITTING_LIMITS", "SITTING_VIOLATION_CODES",
    "measureSeatedHandGaps", "auditSitting", "FIT_AXES", "FIT_VIOLATION_CODES", "STATURE_HEIGHTS", "SEAT_VARIANTS",
    "generateCoveringPairs", "verifyPairCoverage", "evaluateCombination", "auditFitTable", "ELEMENT_VIOLATION_CODES",
    "ELEMENT_LIMITS", "auditFallSpeed", "measureFallSpeeds", "auditWaveDispersion", "auditRippleSpeed",
    "measureAdvection", "auditGustAdvection", "auditWindCoherence", "auditFire", "auditPlumeRise",
    "auditParticleBudget", "auditParticleShimmer", "auditWeatherLighting", "auditRepose", "auditFlashSafety",
    "SIGN_MARGIN_MIN", "SIGN_CONTRAST_MIN", "auditSignLegibility", "auditMounting", "auditLineEnds",
    "auditWalkableRepairs", "auditStreetEra", "auditClearance", "auditStreetscape", "PAVING_VIOLATION_CODES",
    "PAVING_LIMITS", "measureStones", "standingWater", "auditPaving", "auditKerbs", "auditGullies", "BRUSH_LETTERS",
    "auditBrushLettering", "auditSignsSeen", "MIRROR_VIOLATION_CODES", "MIRROR_LIMITS", "auditMirrors"]


# SPDX-License-Identifier: MIT
from ...resources import getAuditWorkerCount
__all__ += ["getAuditWorkerCount"]
