# SPDX-License-Identifier: MIT
# Translated from src/characters/index.js. Do not edit.
"""NEngine Characters Barrel

Exports sculptural architectural figures, tailored wool/linen garment swatches,
2-mesh hand presets, opt-in articulated hands, the living idle engine, and seek-safe biomechanical motion
controllers wired to `NEngine/src/kinematics/`.
"""
from .standing import (poseStandingIdle)

from .ferry_passage import (planFerryPassage)
from .ferry_seating import (planFerrySeat)
from .ferry_lines import (planFerryLines)
from .ferry_cast import (planFerryCast)
from .ferry_hitch import (planFerryHitch)
from .ferry_dispatch import (planFerryDispatch)

from .motion_timing import (MOTION_TIMING, motionDuration, planHandoffFrames, motionPhase)

from .figures import (RIG, NATURAL_ARM, TRUNK_SHAPES, FIGURE_POSTURES, HAT_STYLES, GARMENT_SWATCHES, HAND_PRESETS,
    resolveHandShape, blendHandShape, reachHandShape, createFigure, legJoints, blendPose, blendPoseInto, clonePose)

from .clothing import (GARMENT_CUTS, LEG_NATURAL, PROPORTION_LIMITS, PROPORTION_VIOLATION_CODES, dressFigure,
    restClothes, assertClothesDraped, pressOf, auditSleeveContinuity, auditProportions)

from .body_outline import (createBodyOutline, armDepth, clearArms)

from .footwear import (HEEL_ROOM, WORN_LAST, WORN_FOOTWEAR_KINDS, wearFootwear)

from .hair import (FACE_HAIR, HAIRLINES, HAIR_EXAMPLES, HAIR_NAME, HAIR_STYLES, dressHair, hairAtAge, hairFingerprint)

from .head_surface import (createHeadSurface, keepHandOffHead, layHandOnHead)

from .tea_liquid import (TEA_ABSORPTION, clearTea, teaLight, teaPath, thinGlass)

from .pets import (PET_GAITS, PET_COAT_SWATCHES, PET_SPECIES, createPet, createCat, createDog, clonePetPose,
    blendPetPose, extractPetCapsules, evalQuadrupedGait, posePetIdle, planPetWalk, applyPetWalk, posePetSit,
    posePetCurlSleep, posePetStretch, posePetEat, posePetReaction, poseHumanPetInteraction, PET_CATALOG)

from .idle_engine import (IDLE_PERSONALITIES, IDLE_PRESETS, EXTENDED_IDLE_PRESETS, ALL_IDLE_PRESETS, resolveIdlePersona,
    evalIdleOscillator, evalIdleWindow, createReactionTrack, createExchange, evalIdleEvents, evalDwellGaze,
    evalIdleAcknowledge, evalIdleProfile, idleEngine)

from .seated import (poseSeatedIdle)

from .talking import (TALK_TIMING, TALK_PROFILES, TALK_SHAPES, talkScale, timeSyllables, createTalk)

from .daily_life import (SMALL_ACTIONS, planLife, lifeTable)

from .sweeping import (SWEEP_LIMITS, planStrokes, planSweep, auditSweep)

from .seat_postures import (LOUNGE_STYLES, FLOOR_STYLES, seatContextOf, poseSettleBack, applySettleBack,
    poseSitAndSettle, applySitAndSettle, poseLounge, applyLounge, poseChaiseRecline, applyChaiseRecline, poseFloorSeat,
    applyFloorSeat, poseBarStool, applyBarStool, poseRocking, applyRocking, poseBenchShare, applyBenchShare,
    poseBenchShift, applyBenchShift, posePostureIdle, applyPostureIdle, auditSeatContact, SEAT_POSTURE_CATALOG)
from .seat_fit import (fitSeat, seatProfile, seatSink)
from .sitting import (HAND_RESTS, SITTING_OCCASIONS, SITTING_WAYS, SITTING_CHANGE_TIMING, planSitting, seatRoom,
    waysFor, uncross)
from .sitting_legs import (LEG_WAYS, normalizeSeat, solveSittingLegs)

from .motions import (rootPoint, stagePointOf, setStageTransform, alignAnchorTo, createGripBinding, withIdle, poseIdle,
    evalCosCruise, buildWalkCurve, planWalk, applyWalk, applyWalkCurve, planTurnWalkTurn, poseTurnWalkTurn,
    applyTurnWalkTurn, planStairClimb, applyStairClimb, seatSpecOf, poseSitStand, poseChairTransfer, poseStepTurn,
    applySitStand, poseStandToSit, applyStandToSit, poseDeskWrite, applyDeskWrite, poseTypeHover, applyTypeHover,
    poseReachAndGrasp, applyReachAndGrasp, planContactHandoff, carryPoint, poseCarry, posePlaceProp, applyPlaceProp,
    poseCupSip, applyCupSip, poseBookTurn, applyBookTurn, poseLeverPull, applyLeverPull, poseDoorAction,
    applyDoorAction, poseSilentDialogue, applySilentDialogue, poseTurnHeadGaze, applyTurnHeadGaze, poseInspectObject,
    applyInspectObject, posePonderChin, applyPonderChin, poseGestureExplain, applyGestureExplain, poseLeanRail,
    applyLeanRail, poseOpenCloseBook, applyOpenCloseBook, planPaceLoop, applyPaceLoop, chainMotionPhases,
    MOTION_CATALOG)

from .drinking import (DRINK_HOLDS, createFluidVesselVisual, createPourStreamMesh, createSpillPuddleMesh,
    poseDrinkSequence, applyDrinkSequence, posePourDrink, applyPourDrink, posePourSequence, applyPourSequence,
    poseSpillReaction, applySpillReaction, DRINK_CATALOG)

from .pose_schema import (LEGACY_SPINE_WEIGHTS, POSE_SCALAR_PATHS, POSE_ANGLE_PATHS, POSE_DISCRETE_PATHS,
    createPoseBuffer, clonePoseInto, clonePoseFull, materializeSpineDistribution)

from .transitions import (ACT_TYPES, MOTION_TYPES, TRANSITION_PROFILES, MOTION_TRANSITION_MATRIX,
    resolveTransitionProfile, isCrossedLegsPose, detectLimbCrossing, planBodyClearanceKey, planUncrossLegs,
    evalUncrossLegsPose, blendPoseSmart, evalInertialTransition, createTransitionGraph, planTransition, poseTransition,
    measureTransitionSmoothness)

from .musicians import (createMusicScoreTrack, fitPianoBench, fitDrumThrone, posePianoPlay, applyPianoPlay,
    poseGuitarPlay, applyGuitarPlay, poseUprightBassPlay, applyUprightBassPlay, poseDrumPlay, applyDrumPlay,
    poseHornPlay, applyHornPlay, poseBowedPlay, applyBowedPlay, MUSICIAN_CATALOG)

from .gestures import (EMOTIONAL_GESTURES, INTERACTION_GESTURES, GESTURE_HAND_SHAPES, poseEmotionalGesture,
    poseSurprise, poseAnger, poseRhetoric, poseLaugh, poseGriefSigh, poseShrug, poseBeckon, poseDismiss, poseHug,
    poseKiss, poseRestHeadOnInstrument, poseGlassToast, applyGlassToast, poseComfortPat, GESTURE_CATALOG)

from .hand_model import (HAND_JOINT_COUNT, HAND_DIGITS, HAND_JOINTS, HAND_JOINT_LIMITS, HAND_RATE_LIMITS,
    HAND_RATE_CHANNELS, HAND_FORM, HAND_LENGTH, NATURAL_HAND_LENGTH, NATURAL_HAND_SCALE, HAND_DIP_COUPLING,
    HAND_ENSLAVING, createHandPose, createHandShapeBuffer, handShapeFromJoints, fingerJoint, clampHandJoints,
    blendHandJoints, addFingerMotion, handForm, girthOfBuild, clearThumb)

from .hand_poses import (HAND_POSES, HAND_POSE_NAMES)
from .grasp_types import (GRASP_TYPES, graspType, selectGrasp)
from .grasp_fit import (fitGraspType)
from .grip_interaction import (planGripInteraction)

from .hand_mesh import (handMeshStats)

from .hand_grasp import (GRASP_CLEARANCE, graspCylinder, graspSphere, graspSlab, graspDistance, fitGrasp,
    fitCylinderGrasp, fitWrapGrasp, gripProfile, fitSphereGrasp, fitPinchGrasp, fitTripodGrasp, fitScissorGrasp,
    createGraspBuffer, fitGraspInto, fitCylinderGraspInto, fitSphereGraspInto, fitPinchGraspInto, fitTripodGraspInto,
    fitScissorGraspInto, placeGrasp, VESSEL_HOLDS, fitVesselHoldInto, fitVesselHold, fitSaucerCradle, fitKeyPinchInto,
    fitKeyPinch, createKeyProp, planKeyTurn, poseKeyTurn, applyKeyTurn)

from .hand_motion import (planHandTransition, gripAperture, createReachGrasp, createFingerPress, createThumbSwipe,
    createIndexPoint, createFingerCount, createGripDrift)

from .prop_choreography import (MOUTH, SKULL, BOWL_HOLDS, WRIST_RANGE, createBodyFrames, evalBodyFrames, skullClearance,
    createHold, stemGap, baseKey, handQuat, rootSpace, poseKey, placeKey, mouthPlacement, mouthKey, armAngles,
    wristStrain, comfortSpin, easiestKey, leanToReach, reachFan, pickUp, copyPose, createScore, chainPlans,
    definePropController)

from .smoking import (SMOKING_REFERENCES, SMOKING_TIMING, SMOKING_CADENCE, placeOf, createSmoker, notchPlace,
    planTakeArticle, poseTakeArticle, applyTakeArticle, planCutCigar, poseCutCigar, applyCutCigar, planLightMatch,
    poseLightMatch, applyLightMatch, planLightLighter, poseLightLighter, applyLightLighter, planPuff, posePuff,
    applyPuff, planSmokeRest, poseSmokeRest, applySmokeRest, planAshTap, poseAshTap, applyAshTap, planRestArticle,
    poseRestArticle, applyRestArticle, planStubOut, poseStubOut, applyStubOut, planPipeFill, posePipeFill,
    applyPipeFill, planPipeInMouth, posePipeInMouth, applyPipeInMouth, planPipeGesture, posePipeGesture,
    applyPipeGesture, planPipeKnock, posePipeKnock, applyPipeKnock, planSmokingSession, auditSmokingCadence,
    createSmokingEffects, SMOKING_MOTION_CATALOG)

from .tea_glass import (TEA_CAPACITY, TEA_GLASS, TEA_SAUCER, TEA_SPOON, createTeaSet, teaGlassRadius, teaGlassDistance,
    teaSaucerTop, teaSaucerUnder, teaVolumeAt, teaLevelFor, teaTiltFor)

from .tea import (TEA_TIMING, TEA_LIMITS, TEA_HOLDS, createTeaDrinker, teaReadyPose, planTeaSip, poseTeaSip,
    applyTeaSip, planTeaRest, poseTeaRest, applyTeaRest, planTeaStir, poseTeaStir, applyTeaStir, planTeaSession,
    auditTeaPlan)

from .terrain_walk import (TERRAIN_LIMITS, groundOf, flightGround, railHand, measureHandrailContact, planTerrainWalk,
    groundStandPose, applyTerrainWalk, auditTerrainWalk)
from .foot_steps import (FOOT_STEP_LIMITS, planFootSteps, planTurnInPlace, auditFootSteps)

from .arm_posture import (ARM_POSTURE_LIMITS, readArmPosture, auditArmPosture)

from .stick_handling import (STICK_REFERENCES, STICK_LIMITS, STICK_GAITS, holdStick, standingPlace, restingPlace,
    planCaneStand, poseCaneStand, applyCaneStand, planStaffLean, poseStaffLean, applyStaffLean, planStickFetch,
    poseStickFetch, applyStickFetch, planHookCane, poseHookCane, applyHookCane, planTuckStick, poseTuckStick,
    applyTuckStick, planStickTap, poseStickTap, applyStickTap, planStickPoint, poseStickPoint, applyStickPoint,
    planShiftGrip, poseShiftGrip, applyShiftGrip, planCaneSitStand, poseCaneSitStand, applyCaneSitStand, planStickWalk,
    poseStickWalk, applyStickWalk, stickLegGap, auditStickWalk, STICK_MOTION_CATALOG)

from .desk_activities import (ACTIVITY_HAND_POSES, planHandwriting, poseHandwrite, applyHandwrite,
    WRITING_ACTIVITY_CATALOG, planTyping, poseTyping, applyTyping, TYPING_ACTIVITY_CATALOG, planPhoneUse, posePhone,
    applyPhone, planTabletUse, poseTablet, applyTablet, PHONE_ACTIVITY_CATALOG, planReading, poseRead, applyRead,
    READING_ACTIVITY_CATALOG, planMouseUse, poseMouse, applyMouse, planTrackpad, poseTrackpad, applyTrackpad,
    planPressControl, posePressControl, applyPressControl, POINTING_ACTIVITY_CATALOG, DESK_ACTIVITY_CATALOG)
from .phone import (PHONE_POSTURES)
from .interaction import (PLAN_RATE, planInteraction, interactionState, applyInteraction, contactPoint, createScript,
    walkPhase, stance, stageFrameOf, handleFrame, leafFrame, fixedFrame)

from .interaction_grips import (gripFor, palmOn, fingerOn, pinchOn, pinchAt, slideGrip)
from .door_geometry import (hingedPart, bodyRoom)

from .door_actions import (planDoorPassage, planDoorClose, planDoorPeek, planDoorHold, planDoorKnock, planDoubleDoors,
    planSlidingPassage, planRevolvingPassage, planCupboardFetch)

from .window_actions import (planSashWindow, planCasementWindow, planShutters, planShojiWindow, planHatchVent,
    planCurtainDraw)

from .press_actions import (planSwitchFlick, planButtonPress, planDoorbell, planThermostatDial)

from .disc_grasp import (fitDiscGrasp)
from .backgammon import (BACKGAMMON_START, BACKGAMMON_TIMES, BACKGAMMON_LIMITS, legalPlays, playBackgammon,
    replayBackgammon, planBackgammon, auditBackgammon)
from .ball_play import (BALL_PHYSICS, BALL_TIMES, BALL_PLAY_LIMITS, planPass, planBallPlay, auditBallPlay)
from .scissors_grasp import (fitScissorsGrasp)
from .haircut import (HAIRCUT_LIMITS, planCutStrokes, planHaircut, auditHaircut)
from .pass_grips import (gripFrom, passRoles)
from .handover import (HANDOVER_LIMITS, planHandover, auditHandover)

from .walk_manner import (WALK_MANNER_LIMITS, DEFAULT_WALK_MANNER, resolveWalkManner, walkMannerPace)

from .handshake import (HANDSHAKE_DEFAULTS, HANDSHAKE_SHAPES, planHandshake, poseHandshake, applyHandshake)

from .cloth_swing import (CLOTH_SWING_FABRICS, resolveClothFabric, samplePelvisMotion, clothSwing,
    registerGarmentSwingSpec, figureClothSpec, clothSwingForFigure, isClothSwing, createGarmentLagBuffer,
    copyGarmentLag, blendGarmentLag, inertializeGarmentLag)

from .seat_softness import (figureMassOf, isSoftSeat, seatContactsOf, pressSeat, pressBed, armrestSurfaceAt,
    groundSeatedHands, measureSeatContact)

from .seat_visit import (SEAT_VISIT_PHASES, SEAT_VISIT_DEFAULTS, planSeatVisit, applySeatVisit)

from .arms_at_rest import (ARMS_AT_REST_STYLES, planArmsAtRest, poseArmsAtRest, applyArmsAtRest)

from .low_work import (LOW_WORK_STYLES, planCrouch, poseCrouch, planKneel, poseKneel, planFloorPickup, poseFloorPickup,
    applyLowWork)

from .dustpan_work import (DUSTPAN_MODES, DUSTPAN_LIMITS, createHandDustpan, createHandBrush, createWasteBin,
    planDustpanSweep, poseDustpanSweep, applyDustpanSweep, auditDustpanSweep)

from .carrying import (CARRY_MODES, CARRY_LIMITS, planCarry, poseCarry as poseBagCarry, applyCarry, planLiftAndCarry,
    poseCarryLevelCup, applyCarryLevelCup)

from .vehicle_use import (VEHICLE_ERGO, seatCoachman, planVehicleBoard, planVehicleExit, planVehicleOperate,
    planVehicleScenario, VEHICLE_USE_EXAMPLES)

from .jog import (JOG_DEFAULTS, JOG_ENVELOPE_LIMITS, planJog, poseJog, applyJog, measureJogFlight)

from .body_motion import (sampleBodyMotion)
from .support_transfer import (planSupportTransfer)
from .quay_cats import (createQuayCats)
from .trolley_push import (planTrolleyPush)

__all__ = ["poseStandingIdle", "planFerryPassage", "planFerrySeat", "planFerryLines", "planFerryCast", "planFerryHitch",
    "planFerryDispatch", "MOTION_TIMING", "motionDuration", "planHandoffFrames", "motionPhase", "RIG", "NATURAL_ARM",
    "TRUNK_SHAPES", "FIGURE_POSTURES", "HAT_STYLES", "GARMENT_SWATCHES", "HAND_PRESETS", "resolveHandShape",
    "blendHandShape", "reachHandShape", "createFigure", "legJoints", "blendPose", "blendPoseInto", "clonePose",
    "GARMENT_CUTS", "LEG_NATURAL", "PROPORTION_LIMITS", "PROPORTION_VIOLATION_CODES", "dressFigure", "restClothes",
    "assertClothesDraped", "pressOf", "auditSleeveContinuity", "auditProportions", "createBodyOutline", "armDepth",
    "clearArms", "HEEL_ROOM", "WORN_LAST", "WORN_FOOTWEAR_KINDS", "wearFootwear", "FACE_HAIR", "HAIRLINES",
    "HAIR_EXAMPLES", "HAIR_NAME", "HAIR_STYLES", "dressHair", "hairAtAge", "hairFingerprint", "createHeadSurface",
    "keepHandOffHead", "layHandOnHead", "TEA_ABSORPTION", "clearTea", "teaLight", "teaPath", "thinGlass", "PET_GAITS",
    "PET_COAT_SWATCHES", "PET_SPECIES", "createPet", "createCat", "createDog", "clonePetPose", "blendPetPose",
    "extractPetCapsules", "evalQuadrupedGait", "posePetIdle", "planPetWalk", "applyPetWalk", "posePetSit",
    "posePetCurlSleep", "posePetStretch", "posePetEat", "posePetReaction", "poseHumanPetInteraction", "PET_CATALOG",
    "IDLE_PERSONALITIES", "IDLE_PRESETS", "EXTENDED_IDLE_PRESETS", "ALL_IDLE_PRESETS", "resolveIdlePersona",
    "evalIdleOscillator", "evalIdleWindow", "createReactionTrack", "createExchange", "evalIdleEvents", "evalDwellGaze",
    "evalIdleAcknowledge", "evalIdleProfile", "idleEngine", "poseSeatedIdle", "TALK_TIMING", "TALK_PROFILES",
    "TALK_SHAPES", "talkScale", "timeSyllables", "createTalk", "SMALL_ACTIONS", "planLife", "lifeTable", "SWEEP_LIMITS",
    "planStrokes", "planSweep", "auditSweep", "LOUNGE_STYLES", "FLOOR_STYLES", "seatContextOf", "poseSettleBack",
    "applySettleBack", "poseSitAndSettle", "applySitAndSettle", "poseLounge", "applyLounge", "poseChaiseRecline",
    "applyChaiseRecline", "poseFloorSeat", "applyFloorSeat", "poseBarStool", "applyBarStool", "poseRocking",
    "applyRocking", "poseBenchShare", "applyBenchShare", "poseBenchShift", "applyBenchShift", "posePostureIdle",
    "applyPostureIdle", "auditSeatContact", "SEAT_POSTURE_CATALOG", "fitSeat", "seatProfile", "seatSink", "HAND_RESTS",
    "SITTING_OCCASIONS", "SITTING_WAYS", "SITTING_CHANGE_TIMING", "planSitting", "seatRoom", "waysFor", "uncross",
    "LEG_WAYS", "normalizeSeat", "solveSittingLegs", "rootPoint", "stagePointOf", "setStageTransform", "alignAnchorTo",
    "createGripBinding", "withIdle", "poseIdle", "evalCosCruise", "buildWalkCurve", "planWalk", "applyWalk",
    "applyWalkCurve", "planTurnWalkTurn", "poseTurnWalkTurn", "applyTurnWalkTurn", "planStairClimb", "applyStairClimb",
    "seatSpecOf", "poseSitStand", "poseChairTransfer", "poseStepTurn", "applySitStand", "poseStandToSit",
    "applyStandToSit", "poseDeskWrite", "applyDeskWrite", "poseTypeHover", "applyTypeHover", "poseReachAndGrasp",
    "applyReachAndGrasp", "planContactHandoff", "carryPoint", "poseCarry", "posePlaceProp", "applyPlaceProp",
    "poseCupSip", "applyCupSip", "poseBookTurn", "applyBookTurn", "poseLeverPull", "applyLeverPull", "poseDoorAction",
    "applyDoorAction", "poseSilentDialogue", "applySilentDialogue", "poseTurnHeadGaze", "applyTurnHeadGaze",
    "poseInspectObject", "applyInspectObject", "posePonderChin", "applyPonderChin", "poseGestureExplain",
    "applyGestureExplain", "poseLeanRail", "applyLeanRail", "poseOpenCloseBook", "applyOpenCloseBook", "planPaceLoop",
    "applyPaceLoop", "chainMotionPhases", "MOTION_CATALOG", "DRINK_HOLDS", "createFluidVesselVisual",
    "createPourStreamMesh", "createSpillPuddleMesh", "poseDrinkSequence", "applyDrinkSequence", "posePourDrink",
    "applyPourDrink", "posePourSequence", "applyPourSequence", "poseSpillReaction", "applySpillReaction",
    "DRINK_CATALOG", "LEGACY_SPINE_WEIGHTS", "POSE_SCALAR_PATHS", "POSE_ANGLE_PATHS", "POSE_DISCRETE_PATHS",
    "createPoseBuffer", "clonePoseInto", "clonePoseFull", "materializeSpineDistribution", "ACT_TYPES", "MOTION_TYPES",
    "TRANSITION_PROFILES", "MOTION_TRANSITION_MATRIX", "resolveTransitionProfile", "isCrossedLegsPose",
    "detectLimbCrossing", "planBodyClearanceKey", "planUncrossLegs", "evalUncrossLegsPose", "blendPoseSmart",
    "evalInertialTransition", "createTransitionGraph", "planTransition", "poseTransition",
    "measureTransitionSmoothness", "createMusicScoreTrack", "fitPianoBench", "fitDrumThrone", "posePianoPlay",
    "applyPianoPlay", "poseGuitarPlay", "applyGuitarPlay", "poseUprightBassPlay", "applyUprightBassPlay",
    "poseDrumPlay", "applyDrumPlay", "poseHornPlay", "applyHornPlay", "poseBowedPlay", "applyBowedPlay",
    "MUSICIAN_CATALOG", "EMOTIONAL_GESTURES", "INTERACTION_GESTURES", "GESTURE_HAND_SHAPES", "poseEmotionalGesture",
    "poseSurprise", "poseAnger", "poseRhetoric", "poseLaugh", "poseGriefSigh", "poseShrug", "poseBeckon", "poseDismiss",
    "poseHug", "poseKiss", "poseRestHeadOnInstrument", "poseGlassToast", "applyGlassToast", "poseComfortPat",
    "GESTURE_CATALOG", "HAND_JOINT_COUNT", "HAND_DIGITS", "HAND_JOINTS", "HAND_JOINT_LIMITS", "HAND_RATE_LIMITS",
    "HAND_RATE_CHANNELS", "HAND_FORM", "HAND_LENGTH", "NATURAL_HAND_LENGTH", "NATURAL_HAND_SCALE", "HAND_DIP_COUPLING",
    "HAND_ENSLAVING", "createHandPose", "createHandShapeBuffer", "handShapeFromJoints", "fingerJoint",
    "clampHandJoints", "blendHandJoints", "addFingerMotion", "handForm", "girthOfBuild", "clearThumb", "HAND_POSES",
    "HAND_POSE_NAMES", "GRASP_TYPES", "graspType", "selectGrasp", "fitGraspType", "planGripInteraction",
    "handMeshStats", "GRASP_CLEARANCE", "graspCylinder", "graspSphere", "graspSlab", "graspDistance", "fitGrasp",
    "fitCylinderGrasp", "fitWrapGrasp", "gripProfile", "fitSphereGrasp", "fitPinchGrasp", "fitTripodGrasp",
    "fitScissorGrasp", "createGraspBuffer", "fitGraspInto", "fitCylinderGraspInto", "fitSphereGraspInto",
    "fitPinchGraspInto", "fitTripodGraspInto", "fitScissorGraspInto", "placeGrasp", "VESSEL_HOLDS", "fitVesselHoldInto",
    "fitVesselHold", "fitSaucerCradle", "fitKeyPinchInto", "fitKeyPinch", "createKeyProp", "planKeyTurn", "poseKeyTurn",
    "applyKeyTurn", "planHandTransition", "gripAperture", "createReachGrasp", "createFingerPress", "createThumbSwipe",
    "createIndexPoint", "createFingerCount", "createGripDrift", "MOUTH", "SKULL", "BOWL_HOLDS", "WRIST_RANGE",
    "createBodyFrames", "evalBodyFrames", "skullClearance", "createHold", "stemGap", "baseKey", "handQuat", "rootSpace",
    "poseKey", "placeKey", "mouthPlacement", "mouthKey", "armAngles", "wristStrain", "comfortSpin", "easiestKey",
    "leanToReach", "reachFan", "pickUp", "copyPose", "createScore", "chainPlans", "definePropController",
    "SMOKING_REFERENCES", "SMOKING_TIMING", "SMOKING_CADENCE", "placeOf", "createSmoker", "notchPlace",
    "planTakeArticle", "poseTakeArticle", "applyTakeArticle", "planCutCigar", "poseCutCigar", "applyCutCigar",
    "planLightMatch", "poseLightMatch", "applyLightMatch", "planLightLighter", "poseLightLighter", "applyLightLighter",
    "planPuff", "posePuff", "applyPuff", "planSmokeRest", "poseSmokeRest", "applySmokeRest", "planAshTap", "poseAshTap",
    "applyAshTap", "planRestArticle", "poseRestArticle", "applyRestArticle", "planStubOut", "poseStubOut",
    "applyStubOut", "planPipeFill", "posePipeFill", "applyPipeFill", "planPipeInMouth", "posePipeInMouth",
    "applyPipeInMouth", "planPipeGesture", "posePipeGesture", "applyPipeGesture", "planPipeKnock", "posePipeKnock",
    "applyPipeKnock", "planSmokingSession", "auditSmokingCadence", "createSmokingEffects", "SMOKING_MOTION_CATALOG",
    "TEA_CAPACITY", "TEA_GLASS", "TEA_SAUCER", "TEA_SPOON", "createTeaSet", "teaGlassRadius", "teaGlassDistance",
    "teaSaucerTop", "teaSaucerUnder", "teaVolumeAt", "teaLevelFor", "teaTiltFor", "TEA_TIMING", "TEA_LIMITS",
    "TEA_HOLDS", "createTeaDrinker", "teaReadyPose", "planTeaSip", "poseTeaSip", "applyTeaSip", "planTeaRest",
    "poseTeaRest", "applyTeaRest", "planTeaStir", "poseTeaStir", "applyTeaStir", "planTeaSession", "auditTeaPlan",
    "TERRAIN_LIMITS", "groundOf", "flightGround", "railHand", "measureHandrailContact", "planTerrainWalk",
    "groundStandPose", "applyTerrainWalk", "auditTerrainWalk", "FOOT_STEP_LIMITS", "planFootSteps", "planTurnInPlace",
    "auditFootSteps", "ARM_POSTURE_LIMITS", "readArmPosture", "auditArmPosture", "STICK_REFERENCES", "STICK_LIMITS",
    "STICK_GAITS", "holdStick", "standingPlace", "restingPlace", "planCaneStand", "poseCaneStand", "applyCaneStand",
    "planStaffLean", "poseStaffLean", "applyStaffLean", "planStickFetch", "poseStickFetch", "applyStickFetch",
    "planHookCane", "poseHookCane", "applyHookCane", "planTuckStick", "poseTuckStick", "applyTuckStick", "planStickTap",
    "poseStickTap", "applyStickTap", "planStickPoint", "poseStickPoint", "applyStickPoint", "planShiftGrip",
    "poseShiftGrip", "applyShiftGrip", "planCaneSitStand", "poseCaneSitStand", "applyCaneSitStand", "planStickWalk",
    "poseStickWalk", "applyStickWalk", "stickLegGap", "auditStickWalk", "STICK_MOTION_CATALOG", "ACTIVITY_HAND_POSES",
    "planHandwriting", "poseHandwrite", "applyHandwrite", "WRITING_ACTIVITY_CATALOG", "planTyping", "poseTyping",
    "applyTyping", "TYPING_ACTIVITY_CATALOG", "planPhoneUse", "posePhone", "applyPhone", "planTabletUse", "poseTablet",
    "applyTablet", "PHONE_ACTIVITY_CATALOG", "planReading", "poseRead", "applyRead", "READING_ACTIVITY_CATALOG",
    "planMouseUse", "poseMouse", "applyMouse", "planTrackpad", "poseTrackpad", "applyTrackpad", "planPressControl",
    "posePressControl", "applyPressControl", "POINTING_ACTIVITY_CATALOG", "DESK_ACTIVITY_CATALOG", "PHONE_POSTURES",
    "PLAN_RATE", "planInteraction", "interactionState", "applyInteraction", "contactPoint", "createScript", "walkPhase",
    "stance", "stageFrameOf", "handleFrame", "leafFrame", "fixedFrame", "gripFor", "palmOn", "fingerOn", "pinchOn",
    "pinchAt", "slideGrip", "hingedPart", "bodyRoom", "planDoorPassage", "planDoorClose", "planDoorPeek",
    "planDoorHold", "planDoorKnock", "planDoubleDoors", "planSlidingPassage", "planRevolvingPassage",
    "planCupboardFetch", "planSashWindow", "planCasementWindow", "planShutters", "planShojiWindow", "planHatchVent",
    "planCurtainDraw", "planSwitchFlick", "planButtonPress", "planDoorbell", "planThermostatDial", "fitDiscGrasp",
    "BACKGAMMON_START", "BACKGAMMON_TIMES", "BACKGAMMON_LIMITS", "legalPlays", "playBackgammon", "replayBackgammon",
    "planBackgammon", "auditBackgammon", "BALL_PHYSICS", "BALL_TIMES", "BALL_PLAY_LIMITS", "planPass", "planBallPlay",
    "auditBallPlay", "fitScissorsGrasp", "HAIRCUT_LIMITS", "planCutStrokes", "planHaircut", "auditHaircut", "gripFrom",
    "passRoles", "HANDOVER_LIMITS", "planHandover", "auditHandover", "WALK_MANNER_LIMITS", "DEFAULT_WALK_MANNER",
    "resolveWalkManner", "walkMannerPace", "HANDSHAKE_DEFAULTS", "HANDSHAKE_SHAPES", "planHandshake", "poseHandshake",
    "applyHandshake", "CLOTH_SWING_FABRICS", "resolveClothFabric", "samplePelvisMotion", "clothSwing",
    "registerGarmentSwingSpec", "figureClothSpec", "clothSwingForFigure", "isClothSwing", "createGarmentLagBuffer",
    "copyGarmentLag", "blendGarmentLag", "inertializeGarmentLag", "figureMassOf", "isSoftSeat", "seatContactsOf",
    "pressSeat", "pressBed", "armrestSurfaceAt", "groundSeatedHands", "measureSeatContact", "SEAT_VISIT_PHASES",
    "SEAT_VISIT_DEFAULTS", "planSeatVisit", "applySeatVisit", "ARMS_AT_REST_STYLES", "planArmsAtRest", "poseArmsAtRest",
    "applyArmsAtRest", "LOW_WORK_STYLES", "planCrouch", "poseCrouch", "planKneel", "poseKneel", "planFloorPickup",
    "poseFloorPickup", "applyLowWork", "DUSTPAN_MODES", "DUSTPAN_LIMITS", "createHandDustpan", "createHandBrush",
    "createWasteBin", "planDustpanSweep", "poseDustpanSweep", "applyDustpanSweep", "auditDustpanSweep", "CARRY_MODES",
    "CARRY_LIMITS", "planCarry", "poseBagCarry", "applyCarry", "planLiftAndCarry", "poseCarryLevelCup",
    "applyCarryLevelCup", "VEHICLE_ERGO", "seatCoachman", "planVehicleBoard", "planVehicleExit", "planVehicleOperate",
    "planVehicleScenario", "VEHICLE_USE_EXAMPLES", "JOG_DEFAULTS", "JOG_ENVELOPE_LIMITS", "planJog", "poseJog",
    "applyJog", "measureJogFlight", "sampleBodyMotion", "planSupportTransfer", "createQuayCats", "planTrolleyPush"]
