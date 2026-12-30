/**
 * NEngine Kinematics & Secondary Dynamics — Public ESM Entry Point
 *
 * Commercial-safe, closed-form, zero-GC, seek-safe human & object kinematics.
 */

export { createMotionTrack } from './motion_track.js';

export {
  LN2,
  HOLDEN_HALFLIFE_K,
  EXACT_CRITICAL_HALFLIFE_K,
  clamp,
  minJerk,
  minJerkDeriv,
  springParamsFromHalfLife,
  springParamsFromFrequency,
  evalExactSpringCritical,
  evalExactSpringUnderdamped,
  evalExactSpringOverdamped,
  evalExactSpring,
  evalExactSpringRamp,
  evalEventSpring,
  evalQuinticInertialize,
  evalQuinticInertializeWithVel,
  evalCubicInertialize,
  evalQuatInertialize,
  deadBlend,
  deadBlendVec3,
  deadBlendQuat,
} from './springs.js';

export {
  evalCoupledPendulum,
  evalFollowThroughLag,
  evalBreathCycle,
} from './secondary.js';

export {
  SPINE_PITCH_WEIGHTS,
  SPINE_YAW_WEIGHTS,
  SPINE_ROLL_WEIGHTS,
  SPINE_PHASE_OFFSETS,
  LUMBAR_FACET_YAW_CAP,
  DEFAULT_FOOT_DIMS,
  evalSoftReachDist,
  solve2BoneSoftIK,
  distributeSpine,
  evalReverseFoot,
} from './ik_spine_foot.js';

export {
  evalViaPointBasis,
  evalGaitPose,
  evalSitToStand,
  evalStandToSit,
  evalTurnWalkTurn,
  evalCurvedReach,
} from './locomotion.js';

export { TERRAIN_GAIT, findRisers, planFootholds, settleShoe, createTerrainGait } from './terrain_gait.js';
export { GAIT_TARGETS, ankleOffset, stanceMargin, pelvisExcursion, evalPelvisRise, createWalkGait } from './gait_cycle.js';

export {
  SETTLE_PRESETS,
  evalSettleMotion,
  evalDoorSwing,
  evalLeverPull,
  evalConicalPageSchedule,
  evalConicalPagePoint,
  evalConicalPageCorner,
  evalCurlSteam,
  evalWindGust,
} from './tactile_dynamics.js';

export {
  OPERATION_SOURCES,
  OPERATION_TIMES,
  LEAF_LIMITS,
  leafInertia,
  handForceFor,
  hingeFriction,
  leafState,
  evalLeaf,
  timeAtPosition,
  planLeafSwing,
  planSlide,
  planCloserSwing,
  planRelease,
  planRevolve,
  doorActionState,
  planDoorAction,
  evalDoorAction,
  pressState,
  planPress,
  evalPress,
  auditLeafMotion,
} from './leaf_dynamics.js';

export {
  FLUID_PRESETS,
  BEVERAGE_PRESETS,
  VESSEL_PROFILES,
  vesselInnerRadiusAt,
  vesselVolumeAtHeight,
  vesselHeightForFill,
  evalFluidSlosh,
  evalPourStream,
  evalSpillPuddle,
} from './fluid_dynamics.js';

export {
  MOTION_SOURCES,
  MOTION_TIERS,
  PROVISIONAL_TIERS,
  MOTION_LIMITS,
  motionLimit,
  MIN_JERK_PEAK_SPEED,
  MIN_JERK_PEAK_ACCEL,
  minJerkAccel,
  minJerkPeaks,
  planMinJerkDuration,
  planJointDuration,
  fittsMovementTime,
  planReachDuration,
  planHeadTurnDuration,
  planSitStandDuration,
  WALK_PACES,
  planGait,
  planWalkDuration,
  planTurnDuration,
  evalPowerLawSpeed,
  framesForDuration,
} from './biomech.js';

export * from './wind_field.js';
export * from './water_waves.js';
export { createSeaField, SEA_PRESETS } from './sea_field.js';
export { planVoyage } from './voyage.js';
export * from './fallout.js';
export * from './fire_plume.js';

export {
  RAIL_PHYSICS_VIOLATIONS,
  RAIL_PHYSICS_LIMITS,
  adhesionCoeff,
  davisDragN,
  curveSpeedLimit,
  solveBogieChord,
  planTrainMotion,
  evalTrainConsist,
  auditRailPhysics,
} from './rail_physics.js';

export {
  G_ACCEL,
  VEHICLE_PHYSICS_DEFAULTS,
  VEHICLE_PHYSICS_CODES,
  ackermannAngles,
  buildMotionTable,
  planRoadVehicleMotion,
  planTwoWheelerMotion,
  planWatercraftMotion,
  planTramMotion,
  planHandcartMotion,
  planVehicleMotion,
  auditVehiclePhysics,
} from './vehicle_physics.js';
