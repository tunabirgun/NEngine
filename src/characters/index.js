/**
 * NEngine Characters Barrel
 *
 * Exports sculptural architectural figures, tailored wool/linen garment swatches,
 * 2-mesh hand presets, opt-in articulated hands, the living idle engine, and seek-safe biomechanical motion
 * controllers wired to `NEngine/src/kinematics/`.
 */

export { poseStandingIdle } from './standing.js';

export { MOTION_TIMING, motionDuration, planHandoffFrames, motionPhase } from './motion_timing.js';

export {
  RIG,
  GARMENT_SWATCHES,
  HAND_PRESETS,
  resolveHandShape,
  blendHandShape,
  reachHandShape,
  createFigure,
  blendPose,
  blendPoseInto,
  clonePose,
} from './figures.js';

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
  createFluidVesselVisual,
  createPourStreamMesh,
  createSpillPuddleMesh,
  poseDrinkSequence,
  applyDrinkSequence,
  posePourDrink,
  applyPourDrink,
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
  MOTION_TYPES,
  TRANSITION_PROFILES,
  MOTION_TRANSITION_MATRIX,
  resolveTransitionProfile,
  blendPoseSmart,
  evalInertialTransition,
  createTransitionGraph,
  planTransition,
  poseTransition,
  measureTransitionSmoothness,
} from './transitions.js';

export {
  createMusicScoreTrack,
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

export { handMeshStats } from './hand_mesh.js';

export {
  GRASP_CLEARANCE,
  graspCylinder,
  graspSphere,
  graspSlab,
  graspDistance,
  fitGrasp,
  fitCylinderGrasp,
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
