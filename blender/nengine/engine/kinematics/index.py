# SPDX-License-Identifier: MIT
# Translated from src/kinematics/index.js. Do not edit.
"""NEngine Kinematics & Secondary Dynamics — Public ESM Entry Point

Commercial-safe, closed-form, zero-GC, seek-safe human & object kinematics.
"""
from .motion_track import (createMotionTrack)

from .springs import (LN2, HOLDEN_HALFLIFE_K, EXACT_CRITICAL_HALFLIFE_K, clamp, minJerk, minJerkDeriv,
    springParamsFromHalfLife, springParamsFromFrequency, evalExactSpringCritical, evalExactSpringUnderdamped,
    evalExactSpringOverdamped, evalExactSpring, evalExactSpringRamp, evalEventSpring, evalQuinticInertialize,
    evalQuinticInertializeWithVel, evalCubicInertialize, evalQuatInertialize, deadBlend, deadBlendVec3, deadBlendQuat)

from .secondary import (evalCoupledPendulum, evalFollowThroughLag, evalBreathCycle)

from .ik_spine_foot import (SPINE_PITCH_WEIGHTS, SPINE_YAW_WEIGHTS, SPINE_ROLL_WEIGHTS, SPINE_PHASE_OFFSETS,
    LUMBAR_FACET_YAW_CAP, DEFAULT_FOOT_DIMS, evalSoftReachDist, solve2BoneSoftIK, distributeSpine, evalReverseFoot)

from .locomotion import (evalViaPointBasis, evalGaitPose, evalSitToStand, evalStandToSit, evalTurnWalkTurn,
    evalCurvedReach)

from .terrain_gait import (TERRAIN_GAIT, findRisers, planFootholds, settleShoe, createTerrainGait)
from .gait_cycle import (GAIT_TARGETS, ankleOffset, stanceMargin, pelvisExcursion, evalPelvisRise, createWalkGait)

from .tactile_dynamics import (SETTLE_PRESETS, evalSettleMotion, evalDoorSwing, evalLeverPull, evalConicalPageSchedule,
    evalConicalPagePoint, evalConicalPageCorner, evalCurlSteam, evalWindGust)

from .leaf_dynamics import (OPERATION_SOURCES, OPERATION_TIMES, LEAF_LIMITS, leafInertia, handForceFor, hingeFriction,
    leafState, evalLeaf, timeAtPosition, planLeafSwing, planSlide, planCloserSwing, planRelease, planRevolve,
    doorActionState, planDoorAction, evalDoorAction, pressState, planPress, evalPress, auditLeafMotion)

from .fluid_dynamics import (FLUID_PRESETS, BEVERAGE_PRESETS, VESSEL_PROFILES, vesselInnerRadiusAt,
    vesselVolumeAtHeight, vesselHeightForFill, evalFluidSlosh, evalPourStream, evalSpillPuddle)

from .biomech import (MOTION_SOURCES, MOTION_TIERS, PROVISIONAL_TIERS, MOTION_LIMITS, motionLimit, MIN_JERK_PEAK_SPEED,
    MIN_JERK_PEAK_ACCEL, minJerkAccel, minJerkPeaks, planMinJerkDuration, planJointDuration, fittsMovementTime,
    planReachDuration, planHeadTurnDuration, planSitStandDuration, WALK_PACES, planGait, planWalkDuration,
    planTurnDuration, evalPowerLawSpeed, framesForDuration)

from .wind_field import *
from .water_waves import *
from .sea_field import (createSeaField, SEA_PRESETS)
from .voyage import (planVoyage)
from .fallout import *
from .fire_plume import *

from .rail_physics import (RAIL_PHYSICS_VIOLATIONS, RAIL_PHYSICS_LIMITS, adhesionCoeff, davisDragN, curveSpeedLimit,
    solveBogieChord, planTrainMotion, evalTrainConsist, auditRailPhysics)

from .vehicle_physics import (G_ACCEL, VEHICLE_PHYSICS_DEFAULTS, VEHICLE_PHYSICS_CODES, ackermannAngles,
    buildMotionTable, planRoadVehicleMotion, planTwoWheelerMotion, planWatercraftMotion, planTramMotion,
    planHandcartMotion, planVehicleMotion, auditVehiclePhysics)

__all__ = ["createMotionTrack", "LN2", "HOLDEN_HALFLIFE_K", "EXACT_CRITICAL_HALFLIFE_K", "clamp", "minJerk",
    "minJerkDeriv", "springParamsFromHalfLife", "springParamsFromFrequency", "evalExactSpringCritical",
    "evalExactSpringUnderdamped", "evalExactSpringOverdamped", "evalExactSpring", "evalExactSpringRamp",
    "evalEventSpring", "evalQuinticInertialize", "evalQuinticInertializeWithVel", "evalCubicInertialize",
    "evalQuatInertialize", "deadBlend", "deadBlendVec3", "deadBlendQuat", "evalCoupledPendulum", "evalFollowThroughLag",
    "evalBreathCycle", "SPINE_PITCH_WEIGHTS", "SPINE_YAW_WEIGHTS", "SPINE_ROLL_WEIGHTS", "SPINE_PHASE_OFFSETS",
    "LUMBAR_FACET_YAW_CAP", "DEFAULT_FOOT_DIMS", "evalSoftReachDist", "solve2BoneSoftIK", "distributeSpine",
    "evalReverseFoot", "evalViaPointBasis", "evalGaitPose", "evalSitToStand", "evalStandToSit", "evalTurnWalkTurn",
    "evalCurvedReach", "TERRAIN_GAIT", "findRisers", "planFootholds", "settleShoe", "createTerrainGait", "GAIT_TARGETS",
    "ankleOffset", "stanceMargin", "pelvisExcursion", "evalPelvisRise", "createWalkGait", "SETTLE_PRESETS",
    "evalSettleMotion", "evalDoorSwing", "evalLeverPull", "evalConicalPageSchedule", "evalConicalPagePoint",
    "evalConicalPageCorner", "evalCurlSteam", "evalWindGust", "OPERATION_SOURCES", "OPERATION_TIMES", "LEAF_LIMITS",
    "leafInertia", "handForceFor", "hingeFriction", "leafState", "evalLeaf", "timeAtPosition", "planLeafSwing",
    "planSlide", "planCloserSwing", "planRelease", "planRevolve", "doorActionState", "planDoorAction", "evalDoorAction",
    "pressState", "planPress", "evalPress", "auditLeafMotion", "FLUID_PRESETS", "BEVERAGE_PRESETS", "VESSEL_PROFILES",
    "vesselInnerRadiusAt", "vesselVolumeAtHeight", "vesselHeightForFill", "evalFluidSlosh", "evalPourStream",
    "evalSpillPuddle", "MOTION_SOURCES", "MOTION_TIERS", "PROVISIONAL_TIERS", "MOTION_LIMITS", "motionLimit",
    "MIN_JERK_PEAK_SPEED", "MIN_JERK_PEAK_ACCEL", "minJerkAccel", "minJerkPeaks", "planMinJerkDuration",
    "planJointDuration", "fittsMovementTime", "planReachDuration", "planHeadTurnDuration", "planSitStandDuration",
    "WALK_PACES", "planGait", "planWalkDuration", "planTurnDuration", "evalPowerLawSpeed", "framesForDuration",
    "createSeaField", "SEA_PRESETS", "planVoyage", "RAIL_PHYSICS_VIOLATIONS", "RAIL_PHYSICS_LIMITS", "adhesionCoeff",
    "davisDragN", "curveSpeedLimit", "solveBogieChord", "planTrainMotion", "evalTrainConsist", "auditRailPhysics",
    "G_ACCEL", "VEHICLE_PHYSICS_DEFAULTS", "VEHICLE_PHYSICS_CODES", "ackermannAngles", "buildMotionTable",
    "planRoadVehicleMotion", "planTwoWheelerMotion", "planWatercraftMotion", "planTramMotion", "planHandcartMotion",
    "planVehicleMotion", "auditVehiclePhysics", "BEAUFORT", "TERRAIN_ROUGHNESS", "beaufortForce", "windProfile",
    "gustSpectrumShape", "createWindSample", "createWindField", "createWindTimeline", "createDriftTable",
    "createDriftRow", "airVelocity", "flameDraught", "applyDraught", "GRAVITY", "WATER_KINEMATIC_TENSION", "waveOmega",
    "phaseSpeed", "groupSpeed", "wavenumberFor", "breakingHeight", "windSea", "seaComponents", "evalSurface",
    "evalRing", "channelSpeed", "standingWavenumber", "jetSpeed", "ballistic", "flightTime", "breakupLength",
    "strandDiameter", "swash", "rainFallSpeed", "SNOW_TYPES", "snowFallSpeed", "LEAF_FALL", "RAIN_RATES",
    "MARSHALL_PALMER_N0", "dropSizeSlope", "dropConcentration", "dropQuantile", "slantAngle", "streakLength",
    "DUST_LIFT_SPEED", "dustTransport", "REPOSE_ANGLE", "breathVisibility", "FIRE_TYPES", "fireState", "buoyancyFlux",
    "flameTilt", "plumeHeight", "plumeRadius", "emberTemperature", "emberGlow", "emberPath", "forEachFirePop",
    "firePops", "crackleLevel"]
