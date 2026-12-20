/**
 * NEngine Characters Barrel
 *
 * Exports sculptural architectural figures, tailored wool/linen garment swatches,
 * 2-mesh hand presets, the living idle engine, and seek-safe biomechanical motion
 * controllers wired to `NEngine/src/kinematics/`.
 */

export {
  RIG,
  GARMENT_SWATCHES,
  HAND_PRESETS,
  resolveHandShape,
  blendHandShape,
  createFigure,
  blendPose,
  clonePose,
} from './figures.js';

export {
  IDLE_PERSONALITIES,
  IDLE_PRESETS,
  resolveIdlePersona,
  evalIdleOscillator,
  evalIdleWindow,
  evalIdleEvents,
  evalDwellGaze,
  evalIdleAcknowledge,
  evalIdleProfile,
  idleEngine,
} from './idle_engine.js';

export {
  rootPoint,
  stagePointOf,
  setStageTransform,
  alignAnchorTo,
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
  chainMotionPhases,
  MOTION_CATALOG,
} from './motions.js';
