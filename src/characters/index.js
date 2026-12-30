/**
 * NEngine Characters Barrel
 *
 * Exports sculptural architectural figures, tailored wool/linen garment swatches,
 * 2-mesh hand presets, opt-in articulated hands, the living idle engine, and seek-safe biomechanical motion
 * controllers wired to `NEngine/src/kinematics/`.
 */

export { poseStandingIdle } from './standing.js';

export { planFerryPassage } from './ferry_passage.js';
export { planFerrySeat } from './ferry_seating.js';
export { planFerryLines } from './ferry_lines.js';
export { planFerryCast } from './ferry_cast.js';
export { planFerryHitch } from './ferry_hitch.js';
export { planFerryDispatch } from './ferry_dispatch.js';

export { MOTION_TIMING, motionDuration, planHandoffFrames, motionPhase } from './motion_timing.js';

export {
  RIG,
  NATURAL_ARM,
  TRUNK_SHAPES,
  FIGURE_POSTURES,
  HAT_STYLES,
  GARMENT_SWATCHES,
  HAND_PRESETS,
  resolveHandShape,
  blendHandShape,
  reachHandShape,
  createFigure,
  legJoints,
  blendPose,
  blendPoseInto,
  clonePose,
} from './figures.js';

export {
  GARMENT_CUTS,
  LEG_NATURAL,
  PROPORTION_LIMITS,
  PROPORTION_VIOLATION_CODES,
  dressFigure,
  restClothes,
  assertClothesDraped,
  pressOf,
  auditSleeveContinuity,
  auditProportions,
} from './clothing.js';

export { createBodyOutline, armDepth, clearArms } from './body_outline.js';

export { HEEL_ROOM, WORN_LAST, WORN_FOOTWEAR_KINDS, wearFootwear } from './footwear.js';

export { FACE_HAIR, HAIRLINES, HAIR_EXAMPLES, HAIR_NAME, HAIR_STYLES, dressHair, hairAtAge, hairFingerprint } from './hair.js';

export { createHeadSurface, keepHandOffHead, layHandOnHead } from './head_surface.js';

export { TEA_ABSORPTION, clearTea, teaLight, teaPath, thinGlass } from './tea_liquid.js';

export {
  PET_GAITS,
  PET_COAT_SWATCHES,
  PET_SPECIES,
  createPet,
  createCat,
  createDog,
  clonePetPose,
  blendPetPose,
  extractPetCapsules,
  evalQuadrupedGait,
  posePetIdle,
  planPetWalk,
  applyPetWalk,
  posePetSit,
  posePetCurlSleep,
  posePetStretch,
  posePetEat,
  posePetReaction,
  poseHumanPetInteraction,
  PET_CATALOG,
} from './pets.js';

export {
  IDLE_PERSONALITIES,
  IDLE_PRESETS,
  EXTENDED_IDLE_PRESETS,
  ALL_IDLE_PRESETS,
  resolveIdlePersona,
  evalIdleOscillator,
  evalIdleWindow,
  createReactionTrack,
  createExchange,
  evalIdleEvents,
  evalDwellGaze,
  evalIdleAcknowledge,
  evalIdleProfile,
  idleEngine,
} from './idle_engine.js';

export { poseSeatedIdle } from './seated.js';

export { TALK_TIMING, TALK_PROFILES, TALK_SHAPES, talkScale, timeSyllables, createTalk } from './talking.js';

export { SMALL_ACTIONS, planLife, lifeTable } from './daily_life.js';

export { SWEEP_LIMITS, planStrokes, planSweep, auditSweep } from './sweeping.js';

export {
  LOUNGE_STYLES,
  FLOOR_STYLES,
  seatContextOf,
  poseSettleBack,
  applySettleBack,
  poseSitAndSettle,
  applySitAndSettle,
  poseLounge,
  applyLounge,
  poseChaiseRecline,
  applyChaiseRecline,
  poseFloorSeat,
  applyFloorSeat,
  poseBarStool,
  applyBarStool,
  poseRocking,
  applyRocking,
  poseBenchShare,
  applyBenchShare,
  poseBenchShift,
  applyBenchShift,
  posePostureIdle,
  applyPostureIdle,
  auditSeatContact,
  SEAT_POSTURE_CATALOG,
} from './seat_postures.js';
export { fitSeat, seatProfile, seatSink } from './seat_fit.js';
export {
  HAND_RESTS,
  SITTING_OCCASIONS,
  SITTING_WAYS,
  SITTING_CHANGE_TIMING,
  planSitting,
  seatRoom,
  waysFor,
  uncross,
} from './sitting.js';
export { LEG_WAYS, normalizeSeat, solveSittingLegs } from './sitting_legs.js';

export {
  rootPoint,
  stagePointOf,
  setStageTransform,
  alignAnchorTo,
  createGripBinding,
  withIdle,
  poseIdle,
  evalCosCruise,
  buildWalkCurve,
  planWalk,
  applyWalk,
  applyWalkCurve,
  planTurnWalkTurn,
  poseTurnWalkTurn,
  applyTurnWalkTurn,
  planStairClimb,
  applyStairClimb,
  seatSpecOf,
  poseSitStand,
  poseChairTransfer,
  poseStepTurn,
  applySitStand,
  poseStandToSit,
  applyStandToSit,
  poseDeskWrite,
  applyDeskWrite,
  poseTypeHover,
  applyTypeHover,
  poseReachAndGrasp,
  applyReachAndGrasp,
  planContactHandoff,
  carryPoint,
  poseCarry,
  posePlaceProp,
  applyPlaceProp,
  poseCupSip,
  applyCupSip,
  poseBookTurn,
  applyBookTurn,
  poseLeverPull,
  applyLeverPull,
  poseDoorAction,
  applyDoorAction,
  poseSilentDialogue,
  applySilentDialogue,
  poseTurnHeadGaze,
  applyTurnHeadGaze,
  poseInspectObject,
  applyInspectObject,
  posePonderChin,
  applyPonderChin,
  poseGestureExplain,
  applyGestureExplain,
  poseLeanRail,
  applyLeanRail,
  poseOpenCloseBook,
  applyOpenCloseBook,
  planPaceLoop,
  applyPaceLoop,
  chainMotionPhases,
  MOTION_CATALOG,
} from './motions.js';

export {
  DRINK_HOLDS,
  createFluidVesselVisual,
  createPourStreamMesh,
  createSpillPuddleMesh,
  poseDrinkSequence,
  applyDrinkSequence,
  posePourDrink,
  applyPourDrink,
  posePourSequence,
  applyPourSequence,
  poseSpillReaction,
  applySpillReaction,
  DRINK_CATALOG,
} from './drinking.js';

export {
  LEGACY_SPINE_WEIGHTS,
  POSE_SCALAR_PATHS,
  POSE_ANGLE_PATHS,
  POSE_DISCRETE_PATHS,
  createPoseBuffer,
  clonePoseInto,
  clonePoseFull,
  materializeSpineDistribution,
} from './pose_schema.js';

export {
  ACT_TYPES,
  MOTION_TYPES,
  TRANSITION_PROFILES,
  MOTION_TRANSITION_MATRIX,
  resolveTransitionProfile,
  isCrossedLegsPose,
  detectLimbCrossing,
  planBodyClearanceKey,
  planUncrossLegs,
  evalUncrossLegsPose,
  blendPoseSmart,
  evalInertialTransition,
  createTransitionGraph,
  planTransition,
  poseTransition,
  measureTransitionSmoothness,
} from './transitions.js';

export {
  createMusicScoreTrack,
  fitPianoBench,
  fitDrumThrone,
  posePianoPlay,
  applyPianoPlay,
  poseGuitarPlay,
  applyGuitarPlay,
  poseUprightBassPlay,
  applyUprightBassPlay,
  poseDrumPlay,
  applyDrumPlay,
  poseHornPlay,
  applyHornPlay,
  poseBowedPlay,
  applyBowedPlay,
  MUSICIAN_CATALOG,
} from './musicians.js';

export {
  EMOTIONAL_GESTURES,
  INTERACTION_GESTURES,
  GESTURE_HAND_SHAPES,
  poseEmotionalGesture,
  poseSurprise,
  poseAnger,
  poseRhetoric,
  poseLaugh,
  poseGriefSigh,
  poseShrug,
  poseBeckon,
  poseDismiss,
  poseHug,
  poseKiss,
  poseRestHeadOnInstrument,
  poseGlassToast,
  applyGlassToast,
  poseComfortPat,
  GESTURE_CATALOG,
} from './gestures.js';

export {
  HAND_JOINT_COUNT,
  HAND_DIGITS,
  HAND_JOINTS,
  HAND_JOINT_LIMITS,
  HAND_RATE_LIMITS,
  HAND_RATE_CHANNELS,
  HAND_FORM,
  HAND_LENGTH,
  NATURAL_HAND_LENGTH,
  NATURAL_HAND_SCALE,
  HAND_DIP_COUPLING,
  HAND_ENSLAVING,
  createHandPose,
  createHandShapeBuffer,
  handShapeFromJoints,
  fingerJoint,
  clampHandJoints,
  blendHandJoints,
  addFingerMotion,
  handForm,
  girthOfBuild,
  clearThumb,
} from './hand_model.js';

export { HAND_POSES, HAND_POSE_NAMES } from './hand_poses.js';
export { GRASP_TYPES, graspType, selectGrasp } from './grasp_types.js';
export { fitGraspType } from './grasp_fit.js';
export { planGripInteraction } from './grip_interaction.js';

export { handMeshStats } from './hand_mesh.js';

export {
  GRASP_CLEARANCE,
  graspCylinder,
  graspSphere,
  graspSlab,
  graspDistance,
  fitGrasp,
  fitCylinderGrasp,
  fitWrapGrasp,
  gripProfile,
  fitSphereGrasp,
  fitPinchGrasp,
  fitTripodGrasp,
  fitScissorGrasp,
  createGraspBuffer,
  fitGraspInto,
  fitCylinderGraspInto,
  fitSphereGraspInto,
  fitPinchGraspInto,
  fitTripodGraspInto,
  fitScissorGraspInto,
  placeGrasp,
  VESSEL_HOLDS,
  fitVesselHoldInto,
  fitVesselHold,
  fitSaucerCradle,
  fitKeyPinchInto,
  fitKeyPinch,
  createKeyProp,
  planKeyTurn,
  poseKeyTurn,
  applyKeyTurn,
} from './hand_grasp.js';

export {
  planHandTransition,
  gripAperture,
  createReachGrasp,
  createFingerPress,
  createThumbSwipe,
  createIndexPoint,
  createFingerCount,
  createGripDrift,
} from './hand_motion.js';

export {
  MOUTH,
  SKULL,
  BOWL_HOLDS,
  WRIST_RANGE,
  createBodyFrames,
  evalBodyFrames,
  skullClearance,
  createHold,
  stemGap,
  baseKey,
  handQuat,
  rootSpace,
  poseKey,
  placeKey,
  mouthPlacement,
  mouthKey,
  armAngles,
  wristStrain,
  comfortSpin,
  easiestKey,
  leanToReach,
  reachFan,
  pickUp,
  copyPose,
  createScore,
  chainPlans,
  definePropController,
} from './prop_choreography.js';

export {
  SMOKING_REFERENCES,
  SMOKING_TIMING,
  SMOKING_CADENCE,
  placeOf,
  createSmoker,
  notchPlace,
  planTakeArticle,
  poseTakeArticle,
  applyTakeArticle,
  planCutCigar,
  poseCutCigar,
  applyCutCigar,
  planLightMatch,
  poseLightMatch,
  applyLightMatch,
  planLightLighter,
  poseLightLighter,
  applyLightLighter,
  planPuff,
  posePuff,
  applyPuff,
  planSmokeRest,
  poseSmokeRest,
  applySmokeRest,
  planAshTap,
  poseAshTap,
  applyAshTap,
  planRestArticle,
  poseRestArticle,
  applyRestArticle,
  planStubOut,
  poseStubOut,
  applyStubOut,
  planPipeFill,
  posePipeFill,
  applyPipeFill,
  planPipeInMouth,
  posePipeInMouth,
  applyPipeInMouth,
  planPipeGesture,
  posePipeGesture,
  applyPipeGesture,
  planPipeKnock,
  posePipeKnock,
  applyPipeKnock,
  planSmokingSession,
  auditSmokingCadence,
  createSmokingEffects,
  SMOKING_MOTION_CATALOG,
} from './smoking.js';

export {
  TEA_CAPACITY,
  TEA_GLASS,
  TEA_SAUCER,
  TEA_SPOON,
  createTeaSet,
  teaGlassRadius,
  teaGlassDistance,
  teaSaucerTop,
  teaSaucerUnder,
  teaVolumeAt,
  teaLevelFor,
  teaTiltFor,
} from './tea_glass.js';

export {
  TEA_TIMING,
  TEA_LIMITS,
  TEA_HOLDS,
  createTeaDrinker,
  teaReadyPose,
  planTeaSip,
  poseTeaSip,
  applyTeaSip,
  planTeaRest,
  poseTeaRest,
  applyTeaRest,
  planTeaStir,
  poseTeaStir,
  applyTeaStir,
  planTeaSession,
  auditTeaPlan,
} from './tea.js';

export {
  TERRAIN_LIMITS,
  groundOf,
  flightGround,
  railHand,
  measureHandrailContact,
  planTerrainWalk,
  groundStandPose,
  applyTerrainWalk,
  auditTerrainWalk,
} from './terrain_walk.js';
export { FOOT_STEP_LIMITS, planFootSteps, planTurnInPlace, auditFootSteps } from './foot_steps.js';

export { ARM_POSTURE_LIMITS, readArmPosture, auditArmPosture } from './arm_posture.js';

export {
  STICK_REFERENCES,
  STICK_LIMITS,
  STICK_GAITS,
  holdStick,
  standingPlace,
  restingPlace,
  planCaneStand,
  poseCaneStand,
  applyCaneStand,
  planStaffLean,
  poseStaffLean,
  applyStaffLean,
  planStickFetch,
  poseStickFetch,
  applyStickFetch,
  planHookCane,
  poseHookCane,
  applyHookCane,
  planTuckStick,
  poseTuckStick,
  applyTuckStick,
  planStickTap,
  poseStickTap,
  applyStickTap,
  planStickPoint,
  poseStickPoint,
  applyStickPoint,
  planShiftGrip,
  poseShiftGrip,
  applyShiftGrip,
  planCaneSitStand,
  poseCaneSitStand,
  applyCaneSitStand,
  planStickWalk,
  poseStickWalk,
  applyStickWalk,
  stickLegGap,
  auditStickWalk,
  STICK_MOTION_CATALOG,
} from './stick_handling.js';

export {
  ACTIVITY_HAND_POSES,
  planHandwriting,
  poseHandwrite,
  applyHandwrite,
  WRITING_ACTIVITY_CATALOG,
  planTyping,
  poseTyping,
  applyTyping,
  TYPING_ACTIVITY_CATALOG,
  planPhoneUse,
  posePhone,
  applyPhone,
  planTabletUse,
  poseTablet,
  applyTablet,
  PHONE_ACTIVITY_CATALOG,
  planReading,
  poseRead,
  applyRead,
  READING_ACTIVITY_CATALOG,
  planMouseUse,
  poseMouse,
  applyMouse,
  planTrackpad,
  poseTrackpad,
  applyTrackpad,
  planPressControl,
  posePressControl,
  applyPressControl,
  POINTING_ACTIVITY_CATALOG,
  DESK_ACTIVITY_CATALOG,
} from './desk_activities.js';
export { PHONE_POSTURES } from './phone.js';
export {
  PLAN_RATE,
  planInteraction,
  interactionState,
  applyInteraction,
  contactPoint,
  createScript,
  walkPhase,
  stance,
  stageFrameOf,
  handleFrame,
  leafFrame,
  fixedFrame,
} from './interaction.js';

export { gripFor, palmOn, fingerOn, pinchOn, pinchAt, slideGrip } from './interaction_grips.js';
export { hingedPart, bodyRoom } from './door_geometry.js';

export {
  planDoorPassage,
  planDoorClose,
  planDoorPeek,
  planDoorHold,
  planDoorKnock,
  planDoubleDoors,
  planSlidingPassage,
  planRevolvingPassage,
  planCupboardFetch,
} from './door_actions.js';

export {
  planSashWindow,
  planCasementWindow,
  planShutters,
  planShojiWindow,
  planHatchVent,
  planCurtainDraw,
} from './window_actions.js';

export { planSwitchFlick, planButtonPress, planDoorbell, planThermostatDial } from './press_actions.js';

export { fitDiscGrasp } from './disc_grasp.js';
export { BACKGAMMON_START, BACKGAMMON_TIMES, BACKGAMMON_LIMITS, legalPlays, playBackgammon, replayBackgammon, planBackgammon, auditBackgammon } from './backgammon.js';
export { BALL_PHYSICS, BALL_TIMES, BALL_PLAY_LIMITS, planPass, planBallPlay, auditBallPlay } from './ball_play.js';
export { fitScissorsGrasp } from './scissors_grasp.js';
export { HAIRCUT_LIMITS, planCutStrokes, planHaircut, auditHaircut } from './haircut.js';
export { gripFrom, passRoles } from './pass_grips.js';
export { HANDOVER_LIMITS, planHandover, auditHandover } from './handover.js';

export {
  WALK_MANNER_LIMITS,
  DEFAULT_WALK_MANNER,
  resolveWalkManner,
  walkMannerPace,
} from './walk_manner.js';

export {
  HANDSHAKE_DEFAULTS,
  HANDSHAKE_SHAPES,
  planHandshake,
  poseHandshake,
  applyHandshake,
} from './handshake.js';

export {
  CLOTH_SWING_FABRICS,
  resolveClothFabric,
  samplePelvisMotion,
  clothSwing,
  registerGarmentSwingSpec,
  figureClothSpec,
  clothSwingForFigure,
  isClothSwing,
  createGarmentLagBuffer,
  copyGarmentLag,
  blendGarmentLag,
  inertializeGarmentLag,
} from './cloth_swing.js';

export {
  figureMassOf,
  isSoftSeat,
  seatContactsOf,
  pressSeat,
  pressBed,
  armrestSurfaceAt,
  groundSeatedHands,
  measureSeatContact,
} from './seat_softness.js';

export {
  SEAT_VISIT_PHASES,
  SEAT_VISIT_DEFAULTS,
  planSeatVisit,
  applySeatVisit,
} from './seat_visit.js';

export {
  ARMS_AT_REST_STYLES,
  planArmsAtRest,
  poseArmsAtRest,
  applyArmsAtRest,
} from './arms_at_rest.js';

export {
  LOW_WORK_STYLES,
  planCrouch,
  poseCrouch,
  planKneel,
  poseKneel,
  planFloorPickup,
  poseFloorPickup,
  applyLowWork,
} from './low_work.js';

export {
  DUSTPAN_MODES,
  DUSTPAN_LIMITS,
  createHandDustpan,
  createHandBrush,
  createWasteBin,
  planDustpanSweep,
  poseDustpanSweep,
  applyDustpanSweep,
  auditDustpanSweep,
} from './dustpan_work.js';

export {
  CARRY_MODES,
  CARRY_LIMITS,
  planCarry,
  poseCarry as poseBagCarry,
  applyCarry,
  planLiftAndCarry,
  poseCarryLevelCup,
  applyCarryLevelCup,
} from './carrying.js';

export {
  VEHICLE_ERGO,
  seatCoachman,
  planVehicleBoard,
  planVehicleExit,
  planVehicleOperate,
  planVehicleScenario,
  VEHICLE_USE_EXAMPLES,
} from './vehicle_use.js';

export {
  JOG_DEFAULTS,
  JOG_ENVELOPE_LIMITS,
  planJog,
  poseJog,
  applyJog,
  measureJogFlight,
} from './jog.js';

export { sampleBodyMotion } from './body_motion.js';
export { planSupportTransfer } from './support_transfer.js';
export { createQuayCats } from './quay_cats.js';
export { planTrolleyPush } from './trolley_push.js';
