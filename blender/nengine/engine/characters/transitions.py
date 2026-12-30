# SPDX-License-Identifier: MIT
# Translated from src/characters/transitions.js. Do not edit.
"""NEngine Biomechanical Smooth Transitions & Body-Aware Seek-Safe Transition Graph

Features:
- Materialized White & Panjabi 3-bone spine distribution (zero 1-frame snap)
- Smooth one-sided `hand.floor` fade-in/out (zero elbow pop on frame 1)
- Full shortest-arc angle wrapping across every rotational DOF (zero +/-pi spin)
- Body-aware C2 raised & widened limb clearance mid-keys measured against
  `bodyOutlineOf()` / `armDepth()` (zero arm-through-trunk/thigh/arm clips)
- Automatic crossed-leg detection & raised-knee uncrossing before any rise
- Staggered low-work transitions (`crouch` / `kneel` <-> upright / seated)
- Foot-locking (ball-pivot for near-aligned feet) & alternating discrete
  `stance_transfer` stepping (`<= 2 mm` foot skate, `>= 0.12 s` double support)
- C2 cubic smooth-min pelvis height ceiling (zero planted sole lift, `<= 2 mm`)
- Cephalocaudal channel stagger (`head -> cervical -> thoracic -> lumbar/hips -> hands`)
- Pre-cut Anticipatory Postural Adjustment (APA) & contact-release prelude
- Analytical Bollo quintic & quaternion inertialization (`evalInertialTransition`)
- Lazy boundary memoization & Schenkman/Kralj `autoBridge` in `createTransitionGraph`
- Dynamic `clothSwing` (`garmentLag`) survival across every blend, inertialization & bridge
- Pure-CPU `measureTransitionSmoothness` validator
"""
import math
from ..js import (Error, Float64Array, JsTypeError, Map, Obj, RangeError, at, default, div, fields, freeze_data, get,
    has, irange, iround, is_finite, join, length, merge, nil, put, slice_of, sort, take, text, truthy, undefined)
from ..core import three as T
from ..core.math import (clamp, lerp, lerpAngle, wrapAngle, pi)
from ..kinematics.index import (evalQuinticInertialize, evalQuatInertialize, minJerk, evalSitToStand, evalStandToSit,
    distributeSpine)
from .figures import RIG, blendHandShape, blendFreeFootExtras, legJoints
from .pose_schema import createPoseBuffer, clonePoseInto, clonePoseFull, materializeSpineDistribution
from .cloth_swing import blendGarmentLag, inertializeGarmentLag
from .body_outline import bodyOutlineOf, armDepth
from .clothing import restClothes, handSpheresOf
from .arm_posture import ARM_POSTURE_LIMITS, readArmPosture
from ..validation.geometry import distSegmentSegmentSq
from .sitting import uncross as uncrossSittingPlan
from .sitting_legs import (buildFreeLeg, buildFootLeg, legAnglesOf, hipOf, evaluateTransitionClearance, normalizeSeat,
    effectiveHemOf, hasApronOf, legRadiusAt)

RAD2DEG = 180 / math.pi
DEG2RAD = math.pi / 180
EPS = 1e-9

# ── Motion Type Taxonomy & Transition Profiles ───────────────────────────────
MOTION_TYPES = freeze_data(Obj(IDLE_STAND="idle_stand", IDLE_SIT="idle_sit", WALK="walk", TURN="turn", REACH="reach",
    DRINK="drink", GESTURE="gesture", LEAN="lean", DESK_WORK="desk_work", INSTRUMENT="instrument", CARRY="carry",
    SIT_STAND="sit_stand", BOOK="book", DOOR="door", 
# Expanded canonical act taxonomy
STAND="stand", SIT="sit", SIT_CROSSED="sit_crossed", CROUCH="crouch", KNEEL="kneel", CLIMB="climb", HANDOVER="handover", HUG="hug", TALK="talk", CROSSED_ARMS="crossed_arms", BEHIND_BACK="behind_back"))

ACT_TYPES = freeze_data(["stand", "walk", "sit", "sit_crossed", "crouch", "kneel", "climb", "handover", "hug", "talk",
    "crossed_arms", "behind_back"])

DEFAULT_CHANNELS = freeze_data(Obj(head=freeze_data(Obj(duration=0.25, offset=0.00)),
    cervical=freeze_data(Obj(duration=0.30, offset=0.04)), thoracic=freeze_data(Obj(duration=0.45, offset=0.09)),
    lumbar=freeze_data(Obj(duration=0.55, offset=0.14)), hips=freeze_data(Obj(duration=0.55, offset=0.14)),
    hands=freeze_data(Obj(duration=0.50, offset=0.18)), feet=freeze_data(Obj(duration=0.52, offset=0.10))))

TRANSITION_PROFILES = freeze_data(Obj(default=freeze_data(Obj(name="default", mode="inertialize", duration=0.65,
    footStrategy="stance_transfer", stagger=True, apaDuration=0, apaShift=0, apaLean=0, contactReleaseDuration=0,
    contactRetract=0, autoBridge=False, bridgeDirection=None, bridgeDuration=0, doubleSupportMin=0.12, stepLift=0.05,
    nearAlignedThreshold=0.02, channels=DEFAULT_CHANNELS)), locomotion_start=freeze_data(Obj(name="locomotion_start",
    mode="inertialize", duration=0.58, footStrategy="stance_transfer", stagger=True, apaDuration=0.30, apaShift=0.024,
    apaLean=0.068, contactReleaseDuration=0, contactRetract=0, autoBridge=False, bridgeDirection=None, bridgeDuration=0,
    doubleSupportMin=0.12, stepLift=0.05, nearAlignedThreshold=0.02, channels=DEFAULT_CHANNELS)),
    locomotion_stop=freeze_data(Obj(name="locomotion_stop", mode="inertialize", duration=0.62,
    footStrategy="stance_transfer", stagger=True, apaDuration=0, apaShift=0, apaLean=0, contactReleaseDuration=0,
    contactRetract=0, autoBridge=False, bridgeDirection=None, bridgeDuration=0, doubleSupportMin=0.12, stepLift=0.05,
    nearAlignedThreshold=0.02, channels=DEFAULT_CHANNELS)), locomotion_turn=freeze_data(Obj(name="locomotion_turn",
    mode="inertialize", duration=0.55, footStrategy="stance_transfer", stagger=True, apaDuration=0, apaShift=0,
    apaLean=0, contactReleaseDuration=0, contactRetract=0, autoBridge=False, bridgeDirection=None, bridgeDuration=0,
    doubleSupportMin=0.12, stepLift=0.05, nearAlignedThreshold=0.02, channels=DEFAULT_CHANNELS)),
    sit_to_walk=freeze_data(Obj(name="sit_to_walk", mode="bridge", duration=0.55, footStrategy="stance_transfer",
    stagger=True, apaDuration=0.28, apaShift=0.022, apaLean=0.06, contactReleaseDuration=0, contactRetract=0,
    autoBridge=True, bridgeDirection="stand", bridgeDuration=1.80, doubleSupportMin=0.12, stepLift=0.05,
    nearAlignedThreshold=0.02, channels=DEFAULT_CHANNELS)), walk_to_sit=freeze_data(Obj(name="walk_to_sit",
    mode="bridge", duration=0.60, footStrategy="stance_transfer", stagger=True, apaDuration=0, apaShift=0, apaLean=0,
    contactReleaseDuration=0, contactRetract=0, autoBridge=True, bridgeDirection="sit", bridgeDuration=2.15,
    doubleSupportMin=0.12, stepLift=0.05, nearAlignedThreshold=0.02, channels=DEFAULT_CHANNELS)),
    upper_body=freeze_data(Obj(name="upper_body", mode="inertialize", duration=0.72, footStrategy="stance_transfer",
    stagger=True, apaDuration=0, apaShift=0, apaLean=0, contactReleaseDuration=0, contactRetract=0, autoBridge=False,
    bridgeDirection=None, bridgeDuration=0, doubleSupportMin=0.12, stepLift=0.05, nearAlignedThreshold=0.02,
    channels=DEFAULT_CHANNELS)), contact_release=freeze_data(Obj(name="contact_release", mode="inertialize",
    duration=0.72, footStrategy="stance_transfer", stagger=True, apaDuration=0, apaShift=0, apaLean=0,
    contactReleaseDuration=0.15, contactRetract=0.03, autoBridge=False, bridgeDirection=None, bridgeDuration=0,
    doubleSupportMin=0.12, stepLift=0.05, nearAlignedThreshold=0.02, channels=DEFAULT_CHANNELS)),
    contact_release_walk=freeze_data(Obj(name="contact_release_walk", mode="inertialize", duration=0.68,
    footStrategy="stance_transfer", stagger=True, apaDuration=0.28, apaShift=0.024, apaLean=0.065,
    contactReleaseDuration=0.15, contactRetract=0.03, autoBridge=False, bridgeDirection=None, bridgeDuration=0,
    doubleSupportMin=0.12, stepLift=0.05, nearAlignedThreshold=0.02, channels=DEFAULT_CHANNELS)),
    seated_upper=freeze_data(Obj(name="seated_upper", mode="inertialize", duration=0.65, footStrategy="pin",
    stagger=True, apaDuration=0, apaShift=0, apaLean=0, contactReleaseDuration=0, contactRetract=0, autoBridge=False,
    bridgeDirection=None, bridgeDuration=0, doubleSupportMin=0.12, stepLift=0.04, nearAlignedThreshold=0.02,
    channels=DEFAULT_CHANNELS)), 
# Body-aware act profiles
arms_wrap=freeze_data(Obj(name="arms_wrap", mode="blend", duration=2.15, footStrategy="stance_transfer", stagger=True,
    bodyClearance=True, apaDuration=0, apaShift=0, apaLean=0, contactReleaseDuration=0, contactRetract=0,
    autoBridge=False, bridgeDirection=None, bridgeDuration=0, doubleSupportMin=0.12, stepLift=0.05,
    nearAlignedThreshold=0.02, channels=DEFAULT_CHANNELS)), arms_wrap_walk=freeze_data(Obj(name="arms_wrap_walk",
    mode="inertialize", duration=2.05, footStrategy="stance_transfer", stagger=True, bodyClearance=True, apaDuration=0,
    apaShift=0, apaLean=0, contactReleaseDuration=0, contactRetract=0, autoBridge=False, bridgeDirection=None,
    bridgeDuration=0, doubleSupportMin=0.12, stepLift=0.05, nearAlignedThreshold=0.02,
    channels=DEFAULT_CHANNELS)), arms_fold=freeze_data(Obj(name="arms_fold", mode="blend", duration=2.05,
    footStrategy="stance_transfer", stagger=True, bodyClearance=True, apaDuration=0, apaShift=0, apaLean=0,
    contactReleaseDuration=0, contactRetract=0, autoBridge=False, bridgeDirection=None, bridgeDuration=0,
    doubleSupportMin=0.12, stepLift=0.05, nearAlignedThreshold=0.02,
    channels=DEFAULT_CHANNELS)), arms_fold_walk=freeze_data(Obj(name="arms_fold_walk", mode="inertialize",
    duration=1.75, footStrategy="stance_transfer", stagger=True, bodyClearance=True, apaDuration=0, apaShift=0,
    apaLean=0, contactReleaseDuration=0, contactRetract=0, autoBridge=False, bridgeDirection=None, bridgeDuration=0,
    doubleSupportMin=0.12, stepLift=0.05, nearAlignedThreshold=0.02,
    channels=DEFAULT_CHANNELS)), talk_upper=freeze_data(Obj(name="talk_upper", mode="blend", duration=0.95,
    footStrategy="stance_transfer", stagger=True, bodyClearance=True, apaDuration=0, apaShift=0, apaLean=0,
    contactReleaseDuration=0, contactRetract=0, autoBridge=False, bridgeDirection=None, bridgeDuration=0,
    doubleSupportMin=0.12, stepLift=0.05, nearAlignedThreshold=0.02,
    channels=DEFAULT_CHANNELS)), social_contact=freeze_data(Obj(name="social_contact", mode="blend", duration=1.25,
    footStrategy="stance_transfer", stagger=True, bodyClearance=True, apaDuration=0, apaShift=0, apaLean=0,
    contactReleaseDuration=0, contactRetract=0, autoBridge=False, bridgeDirection=None, bridgeDuration=0,
    doubleSupportMin=0.12, stepLift=0.05, nearAlignedThreshold=0.02,
    channels=DEFAULT_CHANNELS)), climb_enter=freeze_data(Obj(name="climb_enter", mode="inertialize", duration=0.95,
    footStrategy="stance_transfer", stagger=True, bodyClearance=True, apaDuration=0, apaShift=0, apaLean=0,
    contactReleaseDuration=0, contactRetract=0, autoBridge=False, bridgeDirection=None, bridgeDuration=0,
    doubleSupportMin=0.12, stepLift=0.06, nearAlignedThreshold=0.02,
    channels=DEFAULT_CHANNELS)), climb_exit=freeze_data(Obj(name="climb_exit", mode="inertialize", duration=0.95,
    footStrategy="stance_transfer", stagger=True, bodyClearance=True, apaDuration=0, apaShift=0, apaLean=0,
    contactReleaseDuration=0, contactRetract=0, autoBridge=False, bridgeDirection=None, bridgeDuration=0,
    doubleSupportMin=0.12, stepLift=0.06, nearAlignedThreshold=0.02,
    channels=DEFAULT_CHANNELS)), low_work_down=freeze_data(Obj(name="low_work_down", mode="low_work", duration=2.15,
    footStrategy="stance_transfer", stagger=False, bodyClearance=True, apaDuration=0, apaShift=0, apaLean=0,
    contactReleaseDuration=0, contactRetract=0, autoBridge=False, bridgeDirection=None, bridgeDuration=0,
    doubleSupportMin=0.12, stepLift=0.05, nearAlignedThreshold=0.02,
    channels=DEFAULT_CHANNELS)), low_work_up=freeze_data(Obj(name="low_work_up", mode="low_work", duration=2.15,
    footStrategy="stance_transfer", stagger=False, bodyClearance=True, apaDuration=0, apaShift=0, apaLean=0,
    contactReleaseDuration=0, contactRetract=0, autoBridge=False, bridgeDirection=None, bridgeDuration=0,
    doubleSupportMin=0.12, stepLift=0.05, nearAlignedThreshold=0.02,
    channels=DEFAULT_CHANNELS)), low_work_shift=freeze_data(Obj(name="low_work_shift", mode="low_work", duration=2.00,
    footStrategy="stance_transfer", stagger=False, bodyClearance=True, apaDuration=0, apaShift=0, apaLean=0,
    contactReleaseDuration=0, contactRetract=0, autoBridge=False, bridgeDirection=None, bridgeDuration=0,
    doubleSupportMin=0.12, stepLift=0.05, nearAlignedThreshold=0.02,
    channels=DEFAULT_CHANNELS)), sit_crossed_to_stand=freeze_data(Obj(name="sit_crossed_to_stand", mode="bridge",
    duration=0.65, footStrategy="stance_transfer", stagger=True, bodyClearance=True, autoUncross=True,
    uncrossDuration=1.50, uncrossPause=0.20, apaDuration=0, apaShift=0, apaLean=0, contactReleaseDuration=0,
    contactRetract=0, autoBridge=True, bridgeDirection="stand", bridgeDuration=3.10, doubleSupportMin=0.12,
    stepLift=0.05, nearAlignedThreshold=0.02,
    channels=DEFAULT_CHANNELS)), sit_to_sit_crossed=freeze_data(Obj(name="sit_to_sit_crossed", mode="bridge",
    duration=0.65, footStrategy="pin", stagger=True, bodyClearance=True, apaDuration=0, apaShift=0, apaLean=0,
    contactReleaseDuration=0, contactRetract=0, autoBridge=True, bridgeDirection="cross", bridgeDuration=1.75,
    doubleSupportMin=0.12, stepLift=0.04, nearAlignedThreshold=0.02,
    channels=DEFAULT_CHANNELS)), sit_crossed_to_sit=freeze_data(Obj(name="sit_crossed_to_sit", mode="bridge",
    duration=0.65, footStrategy="pin", stagger=True, bodyClearance=True, autoUncross=True, uncrossDuration=1.50,
    uncrossPause=0.0, apaDuration=0, apaShift=0, apaLean=0, contactReleaseDuration=0, contactRetract=0, autoBridge=True,
    bridgeDirection="uncross", bridgeDuration=1.50, doubleSupportMin=0.12, stepLift=0.04, nearAlignedThreshold=0.02,
    channels=DEFAULT_CHANNELS)), stand_to_sit_crossed=freeze_data(Obj(name="stand_to_sit_crossed", mode="bridge",
    duration=0.65, footStrategy="stance_transfer", stagger=True, bodyClearance=True, uncrossDuration=1.75,
    uncrossPause=0.20, apaDuration=0, apaShift=0, apaLean=0, contactReleaseDuration=0, contactRetract=0,
    autoBridge=True, bridgeDirection="sit_cross", bridgeDuration=2.40, doubleSupportMin=0.12, stepLift=0.05,
    nearAlignedThreshold=0.02, channels=DEFAULT_CHANNELS)), sit_to_low=freeze_data(Obj(name="sit_to_low", mode="bridge",
    duration=0.65, footStrategy="stance_transfer", stagger=True, bodyClearance=True, autoUncross=True,
    uncrossDuration=1.50, uncrossPause=0.18, apaDuration=0, apaShift=0, apaLean=0, contactReleaseDuration=0,
    contactRetract=0, autoBridge=True, bridgeDirection="sit_to_low", bridgeDuration=4.20, doubleSupportMin=0.12,
    stepLift=0.05, nearAlignedThreshold=0.02, channels=DEFAULT_CHANNELS)), low_to_sit=freeze_data(Obj(name="low_to_sit",
    mode="bridge", duration=0.65, footStrategy="stance_transfer", stagger=True, bodyClearance=True, apaDuration=0,
    apaShift=0, apaLean=0, contactReleaseDuration=0, contactRetract=0, autoBridge=True, bridgeDirection="low_to_sit",
    bridgeDuration=4.20, doubleSupportMin=0.12, stepLift=0.05, nearAlignedThreshold=0.02,
    channels=DEFAULT_CHANNELS)), low_to_sit_crossed=freeze_data(Obj(name="low_to_sit_crossed", mode="bridge",
    duration=0.65, footStrategy="stance_transfer", stagger=True, bodyClearance=True, uncrossDuration=1.75,
    uncrossPause=0.18, apaDuration=0, apaShift=0, apaLean=0, contactReleaseDuration=0, contactRetract=0,
    autoBridge=True, bridgeDirection="low_to_sit_cross", bridgeDuration=4.20, doubleSupportMin=0.12, stepLift=0.05,
    nearAlignedThreshold=0.02, channels=DEFAULT_CHANNELS))))

UPRIGHT_COMMON_ROW = Obj({"walk": "locomotion_start", "turn": "locomotion_turn", "stand": "talk_upper",
    "idle_stand": "upper_body", "sit": "walk_to_sit", "idle_sit": "walk_to_sit", "sit_crossed": "stand_to_sit_crossed",
    "desk_work": "walk_to_sit", "crouch": "low_work_down", "kneel": "low_work_down", "climb": "climb_enter",
    "handover": "social_contact", "hug": "social_contact", "talk": "talk_upper", "crossed_arms": "arms_fold",
    "behind_back": "arms_wrap", "reach": "upper_body", "drink": "upper_body", "gesture": "upper_body",
    "lean": "upper_body", "instrument": "upper_body", "book": "upper_body", "door": "upper_body", "carry": "upper_body",
    "*": "default"})

SEATED_EXIT_ROW = Obj({"walk": "sit_to_walk", "stand": "sit_to_walk", "idle_stand": "sit_to_walk",
    "turn": "sit_to_walk", "lean": "sit_to_walk", "climb": "sit_to_walk", "hug": "sit_to_walk",
    "handover": "sit_to_walk", "talk": "sit_to_walk", "crossed_arms": "sit_to_walk", "behind_back": "sit_to_walk",
    "crouch": "sit_to_low", "kneel": "sit_to_low", "sit": "seated_upper", "idle_sit": "seated_upper",
    "sit_crossed": "sit_to_sit_crossed", "desk_work": "seated_upper", "reach": "seated_upper", "drink": "seated_upper",
    "gesture": "seated_upper", "book": "seated_upper", "instrument": "seated_upper", "*": "seated_upper"})

SEATED_CROSSED_EXIT_ROW = Obj({"walk": "sit_crossed_to_stand", "stand": "sit_crossed_to_stand",
    "idle_stand": "sit_crossed_to_stand", "turn": "sit_crossed_to_stand", "lean": "sit_crossed_to_stand",
    "climb": "sit_crossed_to_stand", "hug": "sit_crossed_to_stand", "handover": "sit_crossed_to_stand",
    "talk": "sit_crossed_to_stand", "crossed_arms": "sit_crossed_to_stand", "behind_back": "sit_crossed_to_stand",
    "crouch": "sit_to_low", "kneel": "sit_to_low", "sit": "sit_crossed_to_sit", "idle_sit": "sit_crossed_to_sit",
    "sit_crossed": "seated_upper", "desk_work": "sit_crossed_to_sit", "reach": "seated_upper", "drink": "seated_upper",
    "gesture": "seated_upper", "book": "seated_upper", "instrument": "seated_upper", "*": "sit_crossed_to_stand"})

LOW_WORK_EXIT_ROW = Obj({"stand": "low_work_up", "idle_stand": "low_work_up", "walk": "low_work_up",
    "turn": "low_work_up", "climb": "low_work_up", "talk": "low_work_up", "hug": "low_work_up",
    "handover": "low_work_up", "crossed_arms": "low_work_up", "behind_back": "low_work_up", "crouch": "low_work_shift",
    "kneel": "low_work_shift", "sit": "low_to_sit", "idle_sit": "low_to_sit", "sit_crossed": "low_to_sit_crossed",
    "desk_work": "low_to_sit", "*": "low_work_up"})

MOTION_TRANSITION_MATRIX = freeze_data(Obj({"idle_stand": freeze_data(merge(UPRIGHT_COMMON_ROW)),
    "stand": freeze_data(merge(UPRIGHT_COMMON_ROW, stand="default", idle_stand="default")),
    "idle_sit": freeze_data(merge(SEATED_EXIT_ROW)), "sit": freeze_data(merge(SEATED_EXIT_ROW)),
    "sit_crossed": freeze_data(merge(SEATED_CROSSED_EXIT_ROW)), "desk_work": freeze_data(Obj({"walk": "sit_to_walk",
    "stand": "sit_to_walk", "idle_stand": "sit_to_walk", "crouch": "sit_to_low", "kneel": "sit_to_low",
    "sit_crossed": "sit_to_sit_crossed", "idle_sit": "contact_release", "sit": "contact_release",
    "reach": "seated_upper", "drink": "contact_release", "*": "contact_release"})),
    "walk": freeze_data(Obj({"idle_stand": "locomotion_stop", "stand": "locomotion_stop", "walk": "locomotion_start",
    "turn": "locomotion_turn", "idle_sit": "walk_to_sit", "sit": "walk_to_sit", "sit_crossed": "stand_to_sit_crossed",
    "desk_work": "walk_to_sit", "crouch": "low_work_down", "kneel": "low_work_down", "climb": "climb_enter",
    "handover": "social_contact", "hug": "social_contact", "talk": "talk_upper", "crossed_arms": "arms_fold",
    "behind_back": "arms_wrap", "lean": "locomotion_stop", "reach": "locomotion_stop", "gesture": "locomotion_stop",
    "door": "locomotion_stop", "*": "locomotion_stop"})), "turn": freeze_data(Obj({"walk": "locomotion_turn",
    "idle_stand": "locomotion_stop", "stand": "locomotion_stop", "idle_sit": "walk_to_sit", "sit": "walk_to_sit",
    "sit_crossed": "stand_to_sit_crossed", "crouch": "low_work_down", "kneel": "low_work_down", "climb": "climb_enter",
    "crossed_arms": "arms_fold", "behind_back": "arms_wrap", "*": "locomotion_stop"})),
    "crouch": freeze_data(merge(LOW_WORK_EXIT_ROW)), "kneel": freeze_data(merge(LOW_WORK_EXIT_ROW)),
    "climb": freeze_data(merge(UPRIGHT_COMMON_ROW, Obj({"stand": "climb_exit", "idle_stand": "climb_exit",
    "walk": "climb_exit", "talk": "climb_exit", "climb": "climb_enter", "*": "climb_exit"}))),
    "handover": freeze_data(merge(UPRIGHT_COMMON_ROW, Obj({"stand": "social_contact", "idle_stand": "social_contact",
    "walk": "locomotion_start", "talk": "social_contact", "hug": "social_contact", "handover": "social_contact",
    "*": "social_contact"}))), "hug": freeze_data(merge(UPRIGHT_COMMON_ROW, Obj({"stand": "social_contact",
    "idle_stand": "social_contact", "walk": "locomotion_start", "talk": "social_contact", "handover": "social_contact",
    "hug": "social_contact", "*": "social_contact"}))), "talk": freeze_data(merge(UPRIGHT_COMMON_ROW,
    Obj({"stand": "talk_upper", "idle_stand": "talk_upper", "walk": "locomotion_start", "talk": "talk_upper",
    "*": "talk_upper"}))), "crossed_arms": freeze_data(merge(UPRIGHT_COMMON_ROW, Obj({"stand": "arms_fold",
    "idle_stand": "arms_fold", "walk": "arms_fold_walk", "talk": "arms_fold", "hug": "arms_fold",
    "handover": "arms_fold", "climb": "arms_fold_walk", "crossed_arms": "arms_fold", "behind_back": "arms_wrap",
    "*": "arms_fold"}))), "behind_back": freeze_data(merge(UPRIGHT_COMMON_ROW, Obj({"stand": "arms_wrap",
    "idle_stand": "arms_wrap", "walk": "arms_wrap_walk", "talk": "arms_wrap", "hug": "arms_wrap",
    "handover": "arms_wrap", "climb": "arms_wrap_walk", "crossed_arms": "arms_wrap", "behind_back": "arms_wrap",
    "*": "arms_wrap"}))), "reach": freeze_data(Obj({"drink": "upper_body", "gesture": "upper_body",
    "lean": "upper_body", "idle_stand": "upper_body", "stand": "upper_body", "walk": "locomotion_start",
    "crouch": "low_work_down", "kneel": "low_work_down", "sit": "walk_to_sit", "sit_crossed": "stand_to_sit_crossed",
    "crossed_arms": "arms_fold", "behind_back": "arms_wrap", "*": "upper_body"})),
    "drink": freeze_data(Obj({"walk": "contact_release_walk", "idle_stand": "contact_release",
    "stand": "contact_release", "gesture": "contact_release", "lean": "contact_release", "idle_sit": "contact_release",
    "sit": "contact_release", "*": "contact_release"})), "instrument": freeze_data(Obj({"idle_stand": "contact_release",
    "stand": "contact_release", "walk": "contact_release_walk", "idle_sit": "contact_release", "sit": "contact_release",
    "gesture": "contact_release", "*": "contact_release"})), "gesture": freeze_data(Obj({"idle_stand": "upper_body",
    "stand": "upper_body", "lean": "upper_body", "walk": "locomotion_start", "drink": "upper_body",
    "reach": "upper_body", "crossed_arms": "arms_fold", "behind_back": "arms_wrap", "crouch": "low_work_down",
    "kneel": "low_work_down", "sit": "walk_to_sit", "sit_crossed": "stand_to_sit_crossed", "*": "upper_body"})),
    "lean": freeze_data(Obj({"idle_stand": "contact_release", "stand": "contact_release",
    "walk": "contact_release_walk", "gesture": "contact_release", "reach": "upper_body", "*": "contact_release"})),
    "book": freeze_data(Obj({"idle_stand": "contact_release", "stand": "contact_release", "idle_sit": "contact_release",
    "sit": "contact_release", "walk": "contact_release_walk", "*": "contact_release"})),
    "carry": freeze_data(Obj({"walk": "locomotion_start", "idle_stand": "locomotion_stop", "stand": "locomotion_stop",
    "*": "default"})), "*": freeze_data(Obj({"walk": "locomotion_start", "idle_sit": "walk_to_sit",
    "sit": "walk_to_sit", "sit_crossed": "stand_to_sit_crossed", "crouch": "low_work_down", "kneel": "low_work_down",
    "crossed_arms": "arms_fold", "behind_back": "arms_wrap", "*": "default"}))}))

def resolveTransitionProfile(fromType, toType, overrides=None):
    """Resolves the biomechanical transition profile for `(fromType, toType)` with optional
    caller overrides (deep-merging `channels`).
    """
    row = at(MOTION_TRANSITION_MATRIX, fromType) or MOTION_TRANSITION_MATRIX["*"]
    key = row and (at(row, toType) or row["*"]) or at(MOTION_TRANSITION_MATRIX["*"], toType) or "default"
    base = at(TRANSITION_PROFILES, key) or TRANSITION_PROFILES.default
    if not overrides:
        return merge(base, channels=Obj(head=merge(base.channels.head), cervical=merge(base.channels.cervical),
            thoracic=merge(base.channels.thoracic), lumbar=merge(base.channels.lumbar), hips=merge(base.channels.hips),
            hands=merge(base.channels.hands), feet=merge(base.channels.feet)))
    chIn = overrides.channels if truthy(overrides.channels) else Obj()
    def mergeCh(name):
        return merge(base.channels[name], at(chIn, name) or Obj())
    return merge(base, overrides, channels=Obj(head=mergeCh("head"), cervical=mergeCh("cervical"),
        thoracic=mergeCh("thoracic"), lumbar=mergeCh("lumbar"), hips=mergeCh("hips"), hands=mergeCh("hands"),
        feet=mergeCh("feet")))

# ── Mathematical & Biomechanical Primitives ──────────────────────────────────
def sminPoly(a, b, k):
    """C2 cubic polynomial smooth-min: strictly <= min(a, b) everywhere, and equals b
    identically whenever b <= a - k (zero perturbation away from the ceiling).
    """
    if not k > 1e-9:
        return a if a < b else b
    h = div(max(k - abs(a - b), 0), k)
    return min(a, b) - h * h * h * k * div(1, 6)

def normQuatArray(q, out=undefined):
    if out is undefined:
        out = [0, 0, 0, 1]
    x = at(q, 0) or 0
    y = at(q, 1) or 0
    z = at(q, 2) or 0
    w = default(at(q, 3), 1)
    len_ = math.hypot(x, y, z, w)
    if len_ > EPS:
        inv = 1 / len_
        put(out, 0, x * inv)
        put(out, 1, y * inv)
        put(out, 2, z * inv)
        put(out, 3, w * inv)
    else:
        put(out, 0, 0)
        put(out, 1, 0)
        put(out, 2, 0)
        put(out, 3, 1)
    return out

def slerpQuatArray(qa, qb, u, out=undefined):
    if out is undefined:
        out = [0, 0, 0, 1]
    a = normQuatArray(qa, [0, 0, 0, 1])
    b = normQuatArray(qb, [0, 0, 0, 1])
    dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]
    if dot < 0:
        dot = -dot
        b[0] = -b[0]
        b[1] = -b[1]
        b[2] = -b[2]
        b[3] = -b[3]
    if dot > 0.999995:
        put(out, 0, lerp(a[0], b[0], u))
        put(out, 1, lerp(a[1], b[1], u))
        put(out, 2, lerp(a[2], b[2], u))
        put(out, 3, lerp(a[3], b[3], u))
        return normQuatArray(out, out)
    theta = math.acos(clamp(dot, -1, 1))
    invSin = div(1, math.sin(theta))
    w0 = math.sin((1 - u) * theta) * invSin
    w1 = math.sin(u * theta) * invSin
    put(out, 0, w0 * a[0] + w1 * b[0])
    put(out, 1, w0 * a[1] + w1 * b[1])
    put(out, 2, w0 * a[2] + w1 * b[2])
    put(out, 3, w0 * a[3] + w1 * b[3])
    return normQuatArray(out, out)

def quatAngularVelocity(qPrev, qCur, dt, out=undefined):
    """Computes angular velocity vector w (rad/s) from finite difference qPrev -> qCur over dt."""
    if out is undefined:
        out = [0, 0, 0]
    if not qPrev or not qCur or not dt > 1e-9:
        put(out, 0, 0)
        put(out, 1, 0)
        put(out, 2, 0)
        return out
    a = normQuatArray(qPrev, [0, 0, 0, 1])
    b = normQuatArray(qCur, [0, 0, 0, 1])
    # dq = b * conj(a)
    dx = b[3] * -a[0] + b[0] * a[3] + b[1] * -a[2] - b[2] * -a[1]
    dy = b[3] * -a[1] - b[0] * -a[2] + b[1] * a[3] + b[2] * -a[0]
    dz = b[3] * -a[2] + b[0] * -a[1] - b[1] * -a[0] + b[2] * a[3]
    dw = b[3] * a[3] - b[0] * -a[0] - b[1] * -a[1] - b[2] * -a[2]
    if dw < 0:
        dx = -dx
        dy = -dy
        dz = -dz
        dw = -dw
    sinHalf = math.hypot(dx, dy, dz)
    if sinHalf < 1e-8:
        put(out, 0, 0)
        put(out, 1, 0)
        put(out, 2, 0)
        return out
    theta = 2 * math.atan2(sinHalf, dw)
    k = div(theta, dt * sinHalf)
    put(out, 0, dx * k)
    put(out, 1, dy * k)
    put(out, 2, dz * k)
    return out

def sameGripBinding(a, b):
    if not a or not b:
        return False
    return a.obj == b.obj and a.anchor == b.anchor and a.hand == b.hand

def evalChannelProgress(u, opts):
    """Computes cephalocaudal staggered progress values for all channels at linear u in [0, 1].
    Guarantees 0 at u = 0, 1 at u = 1, and strict cephalocaudal ordering
    (`head > cervical > thoracic > lumbar/hips` and `head > spine > hands`) in the interior.
    """
    uc = clamp(u, 0, 1)
    if get(opts, "stagger") is False:
        q = minJerk(uc)
        return Obj(head=q, cervical=q, thoracic=q, lumbar=q, spine=q, hips=q, hands=q, feet=q, root=q)
    ch = get(opts, "channels") or DEFAULT_CHANNELS
    h = ch.head or DEFAULT_CHANNELS.head
    c = ch.cervical or DEFAULT_CHANNELS.cervical
    t = ch.thoracic or DEFAULT_CHANNELS.thoracic
    l = ch.lumbar or DEFAULT_CHANNELS.lumbar
    hp = ch.hips or DEFAULT_CHANNELS.hips
    hd = ch.hands if truthy(ch.hands) else DEFAULT_CHANNELS.hands
    ft = ch.feet if truthy(ch.feet) else DEFAULT_CHANNELS.feet

    refSpan = max(1e-4, (h.offset if truthy(h.offset) else 0) + (h.duration or 0.25),
        (c.offset if truthy(c.offset) else 0) + (c.duration or 0.30), (t.offset if truthy(t.offset) else 0)
        + (t.duration or 0.45), (l.offset if truthy(l.offset) else 0) + (l.duration or 0.55),
        (hp.offset if truthy(hp.offset) else 0) + (hp.duration or 0.55), (hd.offset if truthy(hd.offset) else 0)
        + (hd.duration or 0.50), (ft.offset if truthy(ft.offset) else 0) + (ft.duration or 0.52))
    tau = uc * refSpan
    def evalCh(spec):
        off = spec.offset if truthy(spec.offset) else 0
        dur = max(1e-4, spec.duration or 0.25)
        return minJerk(clamp((tau - off) / dur, 0, 1))
    uHead = evalCh(h)
    uCerv = evalCh(c)
    uThor = evalCh(t)
    uLumb = evalCh(l)
    uHips = evalCh(hp)
    uHands = evalCh(hd)
    uFeet = evalCh(ft)
    uSpine = 0.42 * uLumb + 0.58 * uThor
    return Obj(head=uHead, cervical=uCerv, thoracic=uThor, lumbar=uLumb, spine=uSpine, hips=uHips, hands=uHands,
        feet=uFeet, root=minJerk(uc))

def legSpan(pose, i, s, ankleH, out):
    """Horizontal hip-to-ankle distance and ankle height of leg `i` of a pose, written into `out`."""
    r = pose.root
    h = pose.hips
    f = pose.feet[i]
    sn = math.sin(r.yaw or 0)
    cs = math.cos(r.yaw or 0)
    side = 1 if i else -1
    across = (h.dx or 0) + side * RIG.hipX * s
    hx = (r.x if truthy(r.x) else 0) + across * cs + (h.dz or 0) * sn
    hz = (r.z if truthy(r.z) else 0) - across * sn + (h.dz or 0) * cs
    toeExtra = 0.073 * s
    p = f.pitch or 0
    pivot = RIG.ball * s if p > 0 else -RIG.heel * s if p < 0 else 0
    forePitch = max(0, p - (f.toeBend or 0))
    along = pivot - pivot * math.cos(p) + ankleH * math.sin(p) + (toeExtra * (1 - math.cos(forePitch))
        if forePitch > 1e-6 else 0)
    up = ankleH * math.cos(p) + pivot * math.sin(p) + (toeExtra * math.sin(forePitch) if forePitch > 1e-6 else 0)
    ax = at(f.anklePos, 0) if truthy(f.anklePos) else f.pos[0] + math.sin(f.yaw or 0) * along
    az = at(f.anklePos, 2) if truthy(f.anklePos) else f.pos[2] + math.cos(f.yaw or 0) * along
    out.level = math.hypot(ax - hx, az - hz)
    out.ankleY = at(f.anklePos, 1) if truthy(f.anklePos) else f.pos[1] + up
    return out

_span = Obj(level=0, ankleY=0)

def applyPelvisReachCeiling(pose, scale, figure, envU=undefined, like=undefined):
    """Computes exact leg-reach ceiling for planted feet and smoothly clamps `pose.hips.dy`
    via C2 cubic smooth-min (`sminPoly`) so planted shoes NEVER lift off the floor
    (`soleErr <= 2 mm`) while preserving C1 boundary continuity (`kEff = k * sin(pi * envU)^2`).
    A leg may be as straight as it already is in `like`, the pose being blended in: a walking leg lands
    straighter than the standing margin allows, with the hip carried forward by the pelvis.
    """
    if envU is undefined:
        envU = 0.5
    if like is undefined:
        like = None
    s = max(0.1, scale)
    standing = (RIG.thigh + RIG.shin) * 0.994 * s if nil(got := get(get(figure, "dims"), "legStand")) else got
    ankleH = RIG.ankleY * s if nil(got_2 := get(get(figure, "dims"), "ankle")) else got_2
    h = pose.hips

    minMaxDy = math.inf
    anyPlanted = False
    for i in range(2):
        f = at(pose.feet, i)
        if not f:
            continue
        if f.planted:
            anyPlanted = True
        reach = standing
        if get(like, "feet", i):
            legSpan(like, i, s, ankleH, _span)
            rise = (like.root.y if truthy(like.root.y) else 0) + (like.hips.dy or 0) - _span.ankleY
            reach = max(reach, math.hypot(_span.level, rise))
        legSpan(pose, i, s, ankleH, _span)
        maxVert = math.sqrt(max(0.01 * s * s, reach * reach - _span.level * _span.level))
        maxDy = _span.ankleY - (pose.root.y if truthy(pose.root.y) else 0) + maxVert
        if maxDy < minMaxDy:
            minMaxDy = maxDy

    if not anyPlanted or not is_finite(minMaxDy):
        return
    kBase = 0.02 * s
    env = math.sin(pi * clamp(envU, 0, 1))
    kEff = kBase * env * env
    h.dy = sminPoly(minMaxDy, h.dy, kEff)

def solveTransitionFeet(outFeet, feetA, feetB, hipsA, u, opts, scale):
    """Computes foot positions, yaws, pitches, toeBends, planted flags, and rocker codes
    for a transition from `feetA` to `feetB` at linear progress `u in [0, 1]`, plus
    an optional lateral weight-shift bias `dxShift` toward the stance foot during single support.
    """
    s = max(0.1, scale)
    strategy = default(get(opts, "footStrategy"), "stance_transfer")
    nearTol = default(get(opts, "nearAlignedThreshold"), 0.02) * s
    stepLift = default(get(opts, "stepLift"), 0.05) * s
    dur = max(0.30, default(get(opts, "duration"), 0.65))
    dsMin = default(get(opts, "doubleSupportMin"), 0.12)
    ballZ = RIG.ball * s
    heelZ = RIG.heel * s

    gaps = [0, 0]
    needsStep = [False, False]

    for i in range(2):
        a = feetA[i]
        b = feetB[i]
        posGap = math.hypot(b.pos[0] - a.pos[0], b.pos[1] - a.pos[1], b.pos[2] - a.pos[2])
        dyaw = abs(wrapAngle((b.yaw or 0) - (a.yaw or 0)))
        bxA = a.pos[0] + math.sin(a.yaw or 0) * ballZ
        bzA = a.pos[2] + math.cos(a.yaw or 0) * ballZ
        bxB = b.pos[0] + math.sin(b.yaw or 0) * ballZ
        bzB = b.pos[2] + math.cos(b.yaw or 0) * ballZ
        hxA = a.pos[0] - math.sin(a.yaw or 0) * heelZ
        hzA = a.pos[2] - math.cos(a.yaw or 0) * heelZ
        hxB = b.pos[0] - math.sin(b.yaw or 0) * heelZ
        hzB = b.pos[2] - math.cos(b.yaw or 0) * heelZ
        ballGap = math.hypot(bxB - bxA, b.pos[1] - a.pos[1], bzB - bzA)
        heelGap = math.hypot(hxB - hxA, b.pos[1] - a.pos[1], hzB - hzA)
        minContactGap = min(posGap, ballGap)
        put(gaps, i, minContactGap)
        if strategy == "stance_transfer":
            put(needsStep, i, minContactGap >= nearTol or dyaw > 0.35 and max(ballGap, heelGap) >= nearTol)

    # Helper: near-aligned planted ball-pivot blend (0.000 mm sole translation when ball matches).
    def writePinnedFoot(i, uFoot):
        a = feetA[i]
        b = feetB[i]
        df = outFeet[i]
        aYaw = a.yaw or 0
        bYaw = b.yaw or 0
        yaw = lerpAngle(aYaw, bYaw, uFoot)
        bxA = a.pos[0] + math.sin(aYaw) * ballZ
        bzA = a.pos[2] + math.cos(aYaw) * ballZ
        bxB = b.pos[0] + math.sin(bYaw) * ballZ
        bzB = b.pos[2] + math.cos(bYaw) * ballZ
        bx = lerp(bxA, bxB, uFoot)
        bz = lerp(bzA, bzB, uFoot)
        put(df.pos, 0, bx - math.sin(yaw) * ballZ)
        put(df.pos, 1, lerp(a.pos[1], b.pos[1], uFoot))
        put(df.pos, 2, bz - math.cos(yaw) * ballZ)
        df.yaw = yaw
        df.pitch = lerpAngle(a.pitch or 0, b.pitch or 0, uFoot)
        df.toeBend = lerp(a.toeBend or 0, b.toeBend or 0, uFoot)
        df.planted = bool(a.planted and b.planted)
        df.rocker = 2 if df.planted else 0
        df.anklePos = None

    # Helper: copy exact static foot endpoint (strictly 0.000 mm drift while planted).
    def writeExactFoot(i, src):
        df = outFeet[i]
        put(df.pos, 0, src.pos[0])
        put(df.pos, 1, src.pos[1])
        put(df.pos, 2, src.pos[2])
        df.yaw = src.yaw or 0
        df.pitch = src.pitch or 0
        df.toeBend = src.toeBend or 0
        df.planted = bool(src.planted)
        df.rocker = src.rocker if src.rocker is not undefined else 2 if src.planted else 0
        df.anklePos = None

    # Helper: discrete swing arc on uStep in (0, 1) with vertical lift & trailing toeBend.
    def writeSwingFoot(i, uStep):
        a = feetA[i]
        b = feetB[i]
        df = outFeet[i]
        q = minJerk(uStep)
        arc = math.sin(pi * uStep)
        put(df.pos, 0, lerp(a.pos[0], b.pos[0], q))
        put(df.pos, 1, lerp(a.pos[1], b.pos[1], q) + stepLift * arc)
        put(df.pos, 2, lerp(a.pos[2], b.pos[2], q))
        df.yaw = lerpAngle(a.yaw or 0, b.yaw or 0, q)
        # Gentle trailing heel-lift on push-off transitioning into subtle dorsiflexion before strike.
        swingPitch = (0.16 * (1 - uStep) - 0.10 * uStep) * arc
        df.pitch = lerpAngle(a.pitch or 0, b.pitch or 0, q) + swingPitch
        trailToe = 0.24 * math.sin(pi * clamp(uStep * 1.35, 0, 1)) * (1 - uStep)
        df.toeBend = lerp(a.toeBend or 0, b.toeBend or 0, q) + trailToe
        df.planted = False
        df.rocker = 0
        df.anklePos = None

    if strategy == "free":
        uF = minJerk(u)
        for i in range(2):
            a = feetA[i]
            b = feetB[i]
            df = outFeet[i]
            put(df.pos, 0, lerp(a.pos[0], b.pos[0], uF))
            put(df.pos, 1, lerp(a.pos[1], b.pos[1], uF))
            put(df.pos, 2, lerp(a.pos[2], b.pos[2], uF))
            df.yaw = lerpAngle(a.yaw or 0, b.yaw or 0, uF)
            df.pitch = lerpAngle(a.pitch or 0, b.pitch or 0, uF)
            df.toeBend = lerp(a.toeBend or 0, b.toeBend or 0, uF)
            df.planted = bool(a.planted and b.planted and gaps[i] < 1e-4)
            df.rocker = 2 if df.planted else 0
            df.anklePos = None
        return 0

    if not at(needsStep, 0) and not at(needsStep, 1):
        # Raised-cosine ease has zero endpoint velocity and 19% lower peak angular velocity than
        # minJerk, keeping ball-pivot heel arc <= 2 mm even for tall 1.92 m figures.
        uF = 0.5 - 0.5 * math.cos(pi * clamp(u, 0, 1))
        writePinnedFoot(0, uF)
        writePinnedFoot(1, uF)
        return 0

    # Only one foot relocates: keep the other pinned throughout while the relocating foot steps cleanly.
    if at(needsStep, 0) != at(needsStep, 1):
        mover = 0 if at(needsStep, 0) else 1
        anchor = 1 - mover
        uF = minJerk(u)
        writePinnedFoot(anchor, uF)
        sStart = 0.10
        sEnd = 0.90
        if u <= sStart:
            writeExactFoot(mover, feetA[mover])
            return 0
        if u >= sEnd:
            writeExactFoot(mover, feetB[mover])
            return 0
        uStep = div(u - sStart, sEnd - sStart)
        writeSwingFoot(mover, uStep)
        anchorSide = 1 if anchor else -1
        return anchorSide * 0.020 * s * math.sin(pi * uStep)

    # Both feet relocate: alternating discrete stance-transfer stepping with >= 0.12 s double support.
    firstFoot = undefined
    if get(opts, "firstFoot") == 0 or get(opts, "firstFoot") == 1:
        firstFoot = opts.firstFoot
    else:
        hdx = get(hipsA, "dx") or 0
        if hdx > 1e-4:
            firstFoot = 0  # Weight on left (+X) -> unload right (0) first
        elif hdx < -1e-4:
            firstFoot = 1  # Weight on right (-X) -> unload left (1) first
        else:
            firstFoot = 1 if gaps[1] > gaps[0] + 1e-4 else 0
    secondFoot = 1 - firstFoot

    pad = 0.12
    dsFrac = clamp(dsMin / dur, 0.16, 0.30)
    stepSpan = (1 - 2 * pad - dsFrac) * 0.5
    s1Start = pad
    s1End = s1Start + stepSpan
    s2Start = s1End + dsFrac
    s2End = s2Start + stepSpan

    dxShift = 0
    amp = 0.010 * s

    if u <= s1Start:
        writeExactFoot(firstFoot, feetA[firstFoot])
        writeExactFoot(secondFoot, feetA[secondFoot])
        wPre = minJerk(u / s1Start)
        dxShift = (1 if secondFoot else -1) * amp * 0.75 * wPre
    elif u < s1End:
        uStep1 = div(u - s1Start, s1End - s1Start)
        writeSwingFoot(firstFoot, uStep1)
        writeExactFoot(secondFoot, feetA[secondFoot])  # Strictly pinned: 0.000 mm drift!
        dxShift = (1 if secondFoot else -1) * amp * (0.75 + 0.25 * math.sin(pi * uStep1))
    elif u <= s2Start:
        # Double-support overlap (>= 0.12 s): BOTH feet planted!
        writeExactFoot(firstFoot, feetB[firstFoot])
        writeExactFoot(secondFoot, feetA[secondFoot])
        uDS = (u - s1End) / max(1e-6, s2Start - s1End)
        shiftSide = lerp(1 if secondFoot else -1, 1 if firstFoot else -1, minJerk(uDS))
        dxShift = shiftSide * amp * 0.75
    elif u < s2End:
        uStep2 = div(u - s2Start, s2End - s2Start)
        writeExactFoot(firstFoot, feetB[firstFoot])  # Strictly pinned: 0.000 mm drift!
        writeSwingFoot(secondFoot, uStep2)
        dxShift = (1 if firstFoot else -1) * amp * (0.75 + 0.25 * math.sin(pi * uStep2))
    else:
        writeExactFoot(firstFoot, feetB[firstFoot])
        writeExactFoot(secondFoot, feetB[secondFoot])
        wPost = 1 - minJerk((u - s2End) / max(1e-6, 1 - s2End))
        dxShift = (1 if firstFoot else -1) * amp * 0.75 * wPost

    return dxShift

# ── C2 Body-Aware Limb Clearance Mid-Key Planner ─────────────────────────────
_bcV0 = T.Vector3()
_bcS0 = T.Vector3()
_bcE0 = T.Vector3()
_bcW0 = T.Vector3()
_bcS1 = T.Vector3()
_bcE1 = T.Vector3()
_bcW1 = T.Vector3()
_bcHead = T.Vector3()
_bcPosture = Obj()
_bcSpots0 = Float64Array(64 * 4)
_bcSpots1 = Float64Array(64 * 4)
_bcLeg0 = Obj(hip=[0, 0, 0], knee=[0, 0, 0], ankle=[0, 0, 0])
_bcLeg1 = Obj(hip=[0, 0, 0], knee=[0, 0, 0], ankle=[0, 0, 0])

CLEARANCE_SAMPLES = freeze_data([0.10, 0.20, 0.32, 0.44, 0.52, 0.64, 0.76, 0.86, 0.92])

def s5(u, *_):
    x = clamp(u, 0, 1)
    return x * x * x * (10 + x * (6 * x - 15))

def win5(u, t0, t1):
    if t1 <= t0 + 1e-9:
        return 1 if u >= t0 else 0
    return s5(div(u - t0, t1 - t0))

def bell5(u, t0=undefined, peak=undefined, t1=undefined):
    if t0 is undefined:
        t0 = 0
    if peak is undefined:
        peak = 0.5
    if t1 is undefined:
        t1 = 1
    if u <= t0 or u >= t1:
        return 0
    if u <= peak:
        return win5(u, t0, peak)
    return 1 - win5(u, peak, t1)

def plateauBell(u, ramp=undefined):
    """C2 flat-top plateau bell: 0 at u=0 & u=1 (with zero 1st & 2nd derivatives), 1 across [ramp, 1-ramp]."""
    if ramp is undefined:
        ramp = 0.26
    r = clamp(ramp, 0.08, 0.48)
    return win5(u, 0, r) * (1 - win5(u, 1 - r, 1))

def rootToLocal(root, pt, out):
    yaw = root.yaw or 0
    cs = math.cos(yaw)
    sn = math.sin(yaw)
    dx = pt[0] - (root.x if truthy(root.x) else 0)
    dz = pt[2] - (root.z if truthy(root.z) else 0)
    out[0] = dx * cs - dz * sn
    out[1] = pt[1] - (root.y if truthy(root.y) else 0)
    out[2] = dx * sn + dz * cs
    return out

def localToRoot(root, lx, ly, lz, out):
    yaw = root.yaw or 0
    cs = math.cos(yaw)
    sn = math.sin(yaw)
    out[0] = (root.x if truthy(root.x) else 0) + lx * cs + lz * sn
    out[1] = (root.y if truthy(root.y) else 0) + ly
    out[2] = (root.z if truthy(root.z) else 0) - lx * sn + lz * cs
    return out

def isCrossedLegsPose(figure, pose):
    """Returns true when `pose` represents a seated crossed-leg posture (`crossed_knee`,
    `ankle_on_knee`, `ankles_out`, `ankles_under`, `cross_legged`, or any lifted leg
    crossing the sagittal midline). Pure CPU, zero allocations.
    """
    if not get(pose, "feet") or length(pose.feet) < 2:
        return False
    s = max(0.1, default(get(get(figure, "dims"), "scale"), 1.0))
    f0 = pose.feet[0]
    f1 = pose.feet[1]
    r = pose.root if truthy(pose.root) else Obj(x=0, y=0, z=0, yaw=0)
    floorY = r.y if truthy(r.y) else 0

    # Only seated-height postures can have seated crossed legs (guards against mid-step walk frames)
    hipRest = default(get(get(figure, "dims"), "hipRest"), 0.93 * s)
    if default(get(pose.hips, "dy"), hipRest) > hipRest - 0.14 * s:
        return False

    free0 = bool(not f0.planted or truthy(f0.anklePos) or truthy(f0.knee) or truthy(f0.pos) and f0.pos[1] > floorY
        + 0.03 * s)
    free1 = bool(not f1.planted or truthy(f1.anklePos) or truthy(f1.knee) or truthy(f1.pos) and f1.pos[1] > floorY
        + 0.03 * s)
    cs = math.cos(r.yaw or 0)
    sn = math.sin(r.yaw or 0)
    def toLocX(pt):
        return (pt[0] - (r.x if truthy(r.x) else 0)) * cs - (pt[2] - (r.z if truthy(r.z) else 0)) * sn

    if (undefined if nil(got := get(figure, "legs")) else length(got)) >= 2:
        lj0 = legJoints(figure, pose, 0, _bcLeg0)
        lj1 = legJoints(figure, pose, 1, _bcLeg1)
        k0x = toLocX(lj0.knee)
        k1x = toLocX(lj1.knee)
        a0x = toLocX(lj0.ankle)
        a1x = toLocX(lj1.ankle)
        a0y = lj0.ankle[1] - floorY
        a1y = lj1.ankle[1] - floorY
        # Right leg (0) is -X, left leg (1) is +X. Ankles or knees crossing each other:
        if a0x > a1x - 0.03 * s:
            return True
        if k0x > k1x - 0.02 * s:
            return True
        # Lifted foot crossing midline or resting over opposite knee/thigh:
        if free0 and (a0x > -0.02 * s or a0y > 0.18 * s):
            return True
        if free1 and (a1x < 0.02 * s or a1y > 0.18 * s):
            return True

    p0x = toLocX(f0.pos)
    p1x = toLocX(f1.pos)
    if p0x > p1x - 0.03 * s:
        return True
    if free0 != free1 and abs((at(f0.pos, 1) or 0) - (at(f1.pos, 1) or 0)) > 0.08 * s:
        return True
    return False

def detectLimbCrossing(figure, poseA, poseB):
    """Classifies limb-crossing geometry between `poseA` and `poseB` in figure-local space:
    detects back-to-front torso wraps (`behind_back <-> crossed_arms/talk/stand/hug`),
    crossed-arm folding/unfolding, arm-to-arm crossing, low-work vertical sweeps, and
    seated crossed legs.
    """
    s = max(0.1, default(get(get(figure, "dims"), "scale"), 1.0))
    build = default(get(figure, "build"), 1.0)
    torsoHalfX = 0.155 * build * s
    torsoFrontZ = 0.115 * build * s
    torsoBackZ = -0.105 * build * s

    locA = [[0, 0, 0], [0, 0, 0]]
    locB = [[0, 0, 0], [0, 0, 0]]
    for i in range(2):
        rootToLocal(poseA.root, poseA.hands[i].pos, locA[i])
        rootToLocal(poseB.root, poseB.hands[i].pos, locB[i])

    hipDeltaY = abs((get(poseB.hips, "dy") or 0) - (get(poseA.hips, "dy") or 0)) / s
    lowWorkSweep = hipDeltaY >= 0.14
    legsCrossedA = isCrossedLegsPose(figure, poseA)
    legsCrossedB = isCrossedLegsPose(figure, poseB)

    arms = [None, None]
    anyArmFlag = False

    for i in range(2):
        side = 1 if i else -1
        ax = locA[i][0]
        ay = locA[i][1]
        az = locA[i][2]
        bx = locB[i][0]
        by = locB[i][1]
        bz = locB[i][2]
        backA = az < -0.04 * s and side * ax < torsoHalfX + 0.04 * s
        backB = bz < -0.04 * s and side * bx < torsoHalfX + 0.04 * s
        frontA = az > 0.02 * s
        frontB = bz > 0.02 * s

        direction = "none"
        if backA and not backB and (frontB or math.hypot(bx - ax, bz - az) > 0.12 * s):
            direction = "back_to_front"
        elif backB and not backA and (frontA or math.hypot(bx - ax, bz - az) > 0.12 * s):
            direction = "front_to_back"

        wrapsTorso = direction != "none"
        startsCrossed = side * ax < 0.015 * s and az > 0.02 * s
        endsCrossed = side * bx < 0.015 * s and bz > 0.02 * s
        crossesMidline = ax * bx < 0 or startsCrossed or endsCrossed

        # Check if the straight chord in (x, z) enters the torso cylinder
        chordNearTorso = False
        for k in range(1, 5 + 1):
            t = div(k, 6)
            mx = lerp(ax, bx, t)
            my = lerp(ay, by, t)
            mz = lerp(az, bz, t)
            hipY = lerp(get(poseA.hips, "dy") or 0.9 * s, get(poseB.hips, "dy") or 0.9 * s, t)
            if my > hipY - 0.35 * s and my < hipY + 0.56 * s:
                if abs(mx) < torsoHalfX + 0.045 * s and mz > torsoBackZ - 0.03 * s and mz < torsoFrontZ + 0.035 * s:
                    chordNearTorso = True
                    break

        if wrapsTorso or startsCrossed or endsCrossed or chordNearTorso:
            anyArmFlag = True
        put(arms, i, Obj(wrapsTorso=wrapsTorso, direction=direction, crossesMidline=crossesMidline,
            startsCrossed=startsCrossed, endsCrossed=endsCrossed, lowWorkSweep=lowWorkSweep,
            chordNearTorso=chordNearTorso, locA=locA[i], locB=locB[i]))

    # Detect whether arm 0 and arm 1 cross, are folded together in the lap, or pass close in front of the body
    distHandsA = math.hypot(locA[0][0] - locA[1][0], locA[0][1] - locA[1][1], locA[0][2] - locA[1][2])
    distHandsB = math.hypot(locB[0][0] - locB[1][0], locB[0][1] - locB[1][1], locB[0][2] - locB[1][2])
    foldedLapA = distHandsA < 0.16 * s and locA[0][2] > 0.04 * s and locA[1][2] > 0.04 * s
    foldedLapB = distHandsB < 0.16 * s and locB[0][2] > 0.04 * s and locB[1][2] > 0.04 * s
    crossedPairA = locA[0][0] > locA[1][0] - 0.06 * s and locA[0][2] > 0 and locA[1][2] > 0 or foldedLapA
    crossedPairB = locB[0][0] > locB[1][0] - 0.06 * s and locB[0][2] > 0 and locB[1][2] > 0 or foldedLapB
    armsNearMid = False
    for k in range(1, 5 + 1):
        t = div(k, 6)
        d = math.hypot(lerp(locA[0][0], locB[0][0], t) - lerp(locA[1][0], locB[1][0], t), lerp(locA[0][1], locB[0][1],
            t) - lerp(locA[1][1], locB[1][1], t), lerp(locA[0][2], locB[0][2], t) - lerp(locA[1][2], locB[1][2], t))
        if d < 0.14 * s:
            armsNearMid = True
            break
    armsCrossEachOther = bool(crossedPairA or crossedPairB or armsNearMid and (arms[0].crossesMidline
        or arms[1].crossesMidline))
    outerArmAtA = ((0 if locA[0][1] >= locA[1][1] else 1) if foldedLapA else 0 if locA[0][2] >= locA[1][2]
        else 1) if crossedPairA else -1
    outerArmAtB = ((0 if locB[0][1] >= locB[1][1] else 1) if foldedLapB else 0 if locB[0][2] >= locB[1][2]
        else 1) if crossedPairB else -1

    return Obj(any=anyArmFlag or armsCrossEachOther or lowWorkSweep or legsCrossedA or legsCrossedB, arms=arms,
        armsCrossEachOther=armsCrossEachOther, outerArmAtA=outerArmAtA, outerArmAtB=outerArmAtB,
        legsCrossedA=legsCrossedA, legsCrossedB=legsCrossedB, hipDeltaY=hipDeltaY)

def measureTorsoEnvelope(figure, outline):
    """Measures dressed side/front/back torso envelope once per figure outline and caches it."""
    if outline._transTorsoDims:
        return outline._transTorsoDims
    s = max(0.1, figure.dims.scale)
    hipY = figure.dims.hipRest
    parentMat = figure.root.parent.matrixWorld if figure.root.parent else None
    def probe(lx, ly, lz=undefined, r=undefined):
        if r is undefined:
            r = 0.003 * s
        if parentMat:
            _bcV0.set(lx, ly, lz).applyMatrix4(parentMat)
            return outline.depthXYZ(_bcV0.x, _bcV0.y, _bcV0.z, r)
        return outline.depthXYZ(lx, ly, lz, r)

    sideX = 0.165 * figure.build * s
    frontZ = 0.12 * figure.build * s
    backZ = -0.11 * figure.build * s

    saved = clonePoseFull(figure.pose) if figure.pose else None
    canon = figure.restPose(Obj(x=0, y=0, z=0, yaw=0))
    def fn(*_):
        nonlocal sideX, frontZ, backZ
        figure.applyPose(canon)
        outline.update(None, Obj(unpressed=True))
        for ly in [hipY - 0.06 * s, hipY + 0.04 * s, hipY + 0.16 * s, hipY + 0.28 * s]:
            for lz in [-0.04 * s, 0.02 * s, 0.08 * s]:
                x = 0.36 * s
                while x >= 0.11 * s:
                    if probe(x, ly, lz) > 0:
                        if x > sideX:
                            sideX = x
                        break
                    x -= 0.006 * s
            for lx in [-0.10 * s, 0, 0.10 * s]:
                z = 0.32 * s
                while z >= 0.07 * s:
                    if probe(lx, ly, z) > 0:
                        if z > frontZ:
                            frontZ = z
                        break
                    z -= 0.006 * s
                z = -0.32 * s
                while z <= -0.07 * s:
                    if probe(lx, ly, z) > 0:
                        if z < backZ:
                            backZ = z
                        break
                    z += 0.006 * s
        if saved:
            figure.applyPose(saved)
            figure.root.updateMatrixWorld(True)
    restClothes(figure, fn)

    dims = freeze_data(Obj(sideX=sideX, frontZ=frontZ, backZ=backZ))
    outline._transTorsoDims = dims
    return dims

NOOP_ARM_KEY = freeze_data(Obj(active=False, mode="direct", xRange=freeze_data([0, 1]), yRange=freeze_data([0, 1]),
    zRange=freeze_data([0, 1]), bumpWindow=freeze_data([0, 0.5, 1]), dx=0, dy=0, dz=0, dSwivel=0, relaxHold=0,
    midRoll=None))

NOOP_CLEARANCE_PLAN = freeze_data(Obj(active=False, arms=freeze_data([NOOP_ARM_KEY, NOOP_ARM_KEY]), crossing=None,
    worstBodyDepth=0, worstArmArmDepth=0, arcExtraLength=0))

def measureArmToArmDepth(figure, outline):
    """Measures signed penetration depth (m, >0 = overlapping) between arm 0 and arm 1."""
    s = figure.dims.scale
    a0 = figure.arms[0]
    a1 = figure.arms[1]
    a0.start.getWorldPosition(_bcS0)
    a0.joint.getWorldPosition(_bcE0)
    a0.end.getWorldPosition(_bcW0)
    a1.start.getWorldPosition(_bcS1)
    a1.joint.getWorldPosition(_bcE1)
    a1.end.getWorldPosition(_bcW1)

    rU0 = (at(outline.upperArmR[0], 1) or 0.052) * s
    rF0 = (at(outline.forearmR[0], 1) or 0.044) * s
    rU1 = (at(outline.upperArmR[1], 1) or 0.052) * s
    rF1 = (at(outline.forearmR[1], 1) or 0.044) * s

    def segDepth(p0, p1, q0, q1, radSum):
        d2 = distSegmentSegmentSq(p0.x, p0.y, p0.z, p1.x, p1.y, p1.z, q0.x, q0.y, q0.z, q1.x, q1.y, q1.z)
        return radSum - math.sqrt(max(0, d2))

    worst = -math.inf
    worst = max(worst, segDepth(_bcE0, _bcW0, _bcE1, _bcW1, rF0 + rF1))
    worst = max(worst, segDepth(_bcE0, _bcW0, _bcS1, _bcE1, rF0 + rU1))
    worst = max(worst, segDepth(_bcS0, _bcE0, _bcE1, _bcW1, rU0 + rF1))

    # Hand spheres against opposite forearm & hand spheres
    n0 = handSpheresOf(figure, 0, None, _bcSpots0, 0, s, 0.004)
    n1 = handSpheresOf(figure, 1, None, _bcSpots1, 0, s, 0.004)
    for i in irange(n0):
        o0 = i * 4
        x0 = _bcSpots0[o0]
        y0 = _bcSpots0[o0 + 1]
        z0 = _bcSpots0[o0 + 2]
        r0 = _bcSpots0[o0 + 3]
        dF1 = math.sqrt(max(0, distSegmentSegmentSq(x0, y0, z0, x0, y0, z0, _bcE1.x, _bcE1.y, _bcE1.z, _bcW1.x, _bcW1.y,
            _bcW1.z)))
        worst = max(worst, r0 + rF1 - dF1)
        for j in irange(n1):
            o1 = j * 4
            d = math.hypot(x0 - _bcSpots1[o1], y0 - _bcSpots1[o1 + 1], z0 - _bcSpots1[o1 + 2])
            worst = max(worst, r0 + _bcSpots1[o1 + 3] - d)
    for j in irange(n1):
        o1 = j * 4
        x1 = _bcSpots1[o1]
        y1 = _bcSpots1[o1 + 1]
        z1 = _bcSpots1[o1 + 2]
        r1 = _bcSpots1[o1 + 3]
        dF0 = math.sqrt(max(0, distSegmentSegmentSq(x1, y1, z1, x1, y1, z1, _bcE0.x, _bcE0.y, _bcE0.z, _bcW0.x, _bcW0.y,
            _bcW0.z)))
        worst = max(worst, r1 + rF0 - dF0)
    return worst

def measureArmToHeadDepth(figure, outline, i):
    """Measures signed penetration depth (m, >0 = overlapping) of arm `i` against the figure's head/neck."""
    s = figure.dims.scale
    arm = figure.arms[i]
    arm.joint.getWorldPosition(_bcE0)
    arm.end.getWorldPosition(_bcW0)
    figure.head.getWorldPosition(_bcHead)
    _bcHead.y += 0.08 * s
    rHead = 0.115 * s
    rF = (at(outline.forearmR[i], 2) or 0.040) * s
    dF = math.sqrt(max(0, distSegmentSegmentSq(_bcE0.x, _bcE0.y, _bcE0.z, _bcW0.x, _bcW0.y, _bcW0.z, _bcHead.x,
        _bcHead.y, _bcHead.z, _bcHead.x, _bcHead.y, _bcHead.z)))
    worst = rHead + rF - dF
    n = handSpheresOf(figure, i, None, _bcSpots0, 0, s, 0.004)
    for k in irange(n):
        o = k * 4
        d = math.hypot(_bcSpots0[o] - _bcHead.x, _bcSpots0[o + 1] - _bcHead.y, _bcSpots0[o + 2] - _bcHead.z)
        worst = max(worst, rHead + _bcSpots0[o + 3] - d)
    return worst

def evalArmWithClearanceKey(lax, lay, laz, lbx, lby, lbz, uArm, armKey, outLoc):
    """Evaluates a single arm's C2 body-aware clearance curve in root-local coordinates.
    Guarantees exact endpoint matching at `uArm = 0` and `uArm = 1` with zero velocity
    and zero acceleration at both endpoints (`win5` and `bell5`).
    """
    if not armKey or not truthy(armKey.active):
        outLoc[0] = lerp(lax, lbx, uArm)
        outLoc[1] = lerp(lay, lby, uArm)
        outLoc[2] = lerp(laz, lbz, uArm)
        return 0
    wx = win5(uArm, armKey.xRange[0], armKey.xRange[1])
    wy = win5(uArm, armKey.yRange[0], armKey.yRange[1])
    wz = win5(uArm, armKey.zRange[0], armKey.zRange[1])
    bump = plateauBell(uArm, armKey.plateauRamp) if armKey.plateauRamp else bell5(uArm, armKey.bumpWindow[0],
        armKey.bumpWindow[1], armKey.bumpWindow[2])
    outLoc[0] = lerp(lax, lbx, wx) + armKey.dx * bump
    outLoc[1] = lerp(lay, lby, wy) + armKey.dy * bump
    outLoc[2] = lerp(laz, lbz, wz) + armKey.dz * bump
    return bump

def clearanceCacheKey(poseA, poseB, opts):
    """Builds a fast deterministic cache key from endpoint poses (100% independent of evaluation order)."""
    def q(v, *_):
        return iround((v or 0) * 1000)
    lA0 = rootToLocal(poseA.root, poseA.hands[0].pos, [0, 0, 0])
    lA1 = rootToLocal(poseA.root, poseA.hands[1].pos, [0, 0, 0])
    lB0 = rootToLocal(poseB.root, poseB.hands[0].pos, [0, 0, 0])
    lB1 = rootToLocal(poseB.root, poseB.hands[1].pos, [0, 0, 0])
    return join([q(get(poseA.hips, "dy")), q(get(poseB.hips, "dy")), q(get(poseA.spine, "pitch")), q(get(poseB.spine,
        "pitch")), q(lA0[0]), q(lA0[1]), q(lA0[2]), q(poseA.hands[0].swivel), q(lA1[0]), q(lA1[1]), q(lA1[2]),
        q(poseA.hands[1].swivel), q(lB0[0]), q(lB0[1]), q(lB0[2]), q(poseB.hands[0].swivel), q(lB1[0]), q(lB1[1]),
        q(lB1[2]), q(poseB.hands[1].swivel), 0 if get(opts, "stagger") is False else 1, get(opts,
        "footStrategy") or "s"], ",")

def planBodyClearanceKey(figure, poseA, poseB, opts=undefined):
    """Plans body-aware C2 raised & widened clearance mid-keys for a transition `poseA -> poseB`,
    tested directly against `bodyOutlineOf(figure)` / `armDepth()`, arm-to-arm segment clearance,
    head clearance, and `readArmPosture()`.

    Returns a frozen no-op plan (`active: false`) whenever direct interpolation is already clean,
    so existing clean blends remain bit-identical.
    """
    if opts is undefined:
        opts = Obj()
    if not get(figure, "root") or not isinstance(figure.arms, list) or not get(poseA, "hands") or not get(poseB,
            "hands"):
        return NOOP_CLEARANCE_PLAN

    # Deterministic per-figure LRU cache when no custom evalBasePose is supplied
    useCache = not opts.evalBasePose and not opts.noCache
    cacheKey = None
    if useCache:
        if not figure._transitionClearanceCache:
            figure._transitionClearanceCache = Map()
        cacheKey = clearanceCacheKey(poseA, poseB, opts)
        hit = figure._transitionClearanceCache.get(cacheKey)
        if hit:
            return hit

    s = max(0.1, default(opts.scale if nil(got := get(figure.dims, "scale")) else got, 1.0))
    swSign = 1 if default(figure.standingSwivel, -0.72) > -0.5 else -1
    cross = detectLimbCrossing(figure, poseA, poseB)
    outline = bodyOutlineOf(figure)
    torso = measureTorsoEnvelope(figure, outline)
    probeBuf = createPoseBuffer()
    saved = clonePoseFull(figure.pose) if figure.pose else None

    # Build base body pose at sample u without clearance (for deterministic body-outline probing)
    evalBase = opts.evalBasePose or (lambda u=undefined, *_: blendPoseSmart(poseA, poseB, u, merge(opts, figure=figure,
        scale=s, bodyClearance=False, clearancePlan=NOOP_CLEARANCE_PLAN, out=probeBuf)))

    endBodyA = [0, 0]
    endBodyB = [0, 0]
    endHeadA = 0
    endHeadB = 0

    def evalCandidate(plan, *_):
        worstBody = -math.inf
        worstArm = -math.inf
        worstHead = -math.inf
        worstArmBody = [-math.inf, -math.inf]
        worstBodyExcess = [0, 0]
        worstHeadExcess = 0
        worstPosturePen = 0
        worstResidual = 0

        for si in range(len(CLEARANCE_SAMPLES)):
            u = CLEARANCE_SAMPLES[si]
            p = evalBase(u)
            w = evalChannelProgress(u, opts)
            uArm = u if opts.evalBasePose else w.hands
            applyClearanceToHands(p, poseA, poseB, uArm, plan, s)
            figure.applyPose(p)
            outline.update(None, Obj(unpressed=True))

            d0 = armDepth(figure, 0, Obj(outline=outline, includeHand=True, from06=True, signed=True, skipUpdate=True))
            d1 = armDepth(figure, 1, Obj(outline=outline, includeHand=True, from06=True, signed=True, skipUpdate=True))
            if d0 > worstArmBody[0]:
                put(worstArmBody, 0, d0)
            if d1 > worstArmBody[1]:
                put(worstArmBody, 1, d1)
            if d0 > worstBody:
                worstBody = d0
            if d1 > worstBody:
                worstBody = d1

            maxEnd0 = max(0, endBodyA[0], endBodyB[0])
            maxEnd1 = max(0, endBodyA[1], endBodyB[1])
            lim0 = maxEnd0 + 0.004 * s if maxEnd0 > 0.004 * s else -0.002 * s
            lim1 = maxEnd1 + 0.004 * s if maxEnd1 > 0.004 * s else -0.002 * s
            ex0 = max(0, d0 - lim0)
            ex1 = max(0, d1 - lim1)
            if ex0 > worstBodyExcess[0]:
                put(worstBodyExcess, 0, ex0)
            if ex1 > worstBodyExcess[1]:
                put(worstBodyExcess, 1, ex1)

            dAA = measureArmToArmDepth(figure, outline)
            if dAA > worstArm:
                worstArm = dAA

            dH0 = measureArmToHeadDepth(figure, outline, 0)
            dH1 = measureArmToHeadDepth(figure, outline, 1)
            dH = max(dH0, dH1)
            if dH > worstHead:
                worstHead = dH
            maxEndH = max(0, endHeadA, endHeadB)
            limH = maxEndH + 0.004 * s if maxEndH > 0.004 * s else -0.003 * s
            exH = max(0, dH - limH)
            if exH > worstHeadExcess:
                worstHeadExcess = exH

            for i in range(2):
                readArmPosture(figure, i, _bcPosture)
                overAbd = max(0, (_bcPosture.abduction or 0) - 46)
                overBeh = max(0, (_bcPosture.behind or 0) - (ARM_POSTURE_LIMITS.behind + 0.02))
                insideOut = 1 if _bcPosture.drawnIn > 0.44 and _bcPosture.goesOut > 0.24 else 0
                worstPosturePen = max(worstPosturePen, overAbd * 0.002 + overBeh * 0.5 + insideOut * 0.04)
                worstResidual = max(worstResidual, max(0, (get(get(get(figure.state, "hands"), i),
                    "residual") or 0) - 0.004))

        bodyPen = max(worstBodyExcess[0], worstBodyExcess[1])
        armPen = max(0, worstArm + 0.012 * s)
        headPen = worstHeadExcess
        clean = bodyPen <= 1e-6 and armPen <= 1e-6 and headPen <= 1e-6 and worstResidual <= 0.004
        cost = bodyPen * 2400 + armPen * 2800 + headPen * 2000 + worstPosturePen * 400 + worstResidual * 1200 + (plan.arcExtraLength
            or 0) * 6
        return Obj(clean=clean, cost=cost, worstBody=worstBody, worstArm=worstArm, worstHead=worstHead,
            worstArmBody=worstArmBody, worstBodyExcess=worstBodyExcess, worstPosturePen=worstPosturePen,
            worstResidual=worstResidual)

    result = NOOP_CLEARANCE_PLAN

    def fn(*_):
        nonlocal endHeadA, endHeadB, result
        # Measure endpoint baselines so naturally touching endpoints (e.g. cup at mouth) don't trigger false excursions
        figure.applyPose(poseA)
        outline.update(None, Obj(unpressed=True))
        for i in range(2):
            put(endBodyA, i, armDepth(figure, i, Obj(outline=outline, includeHand=True, from06=True, signed=True,
                skipUpdate=True)))
            endHeadA = max(endHeadA, measureArmToHeadDepth(figure, outline, i))
        figure.applyPose(poseB)
        outline.update(None, Obj(unpressed=True))
        for i in range(2):
            put(endBodyB, i, armDepth(figure, i, Obj(outline=outline, includeHand=True, from06=True, signed=True,
                skipUpdate=True)))
            endHeadB = max(endHeadB, measureArmToHeadDepth(figure, outline, i))

        # 1. Check unperturbed direct interpolation first (zero perturbation when already clean!)
        baseEval = evalCandidate(NOOP_CLEARANCE_PLAN)
        directClean = baseEval.worstBodyExcess[0] <= 0.003 * s and baseEval.worstBodyExcess[1] <= 0.003 * s and baseEval.worstArm <= 0.002 * s and baseEval.clean and not cross.arms[0].wrapsTorso and not cross.arms[1].wrapsTorso and not cross.armsCrossEachOther

        if directClean or baseEval.worstBodyExcess[0] <= 0.004 * s and baseEval.worstBodyExcess[1] <= 0.004 * s and baseEval.worstArm <= 0.002 * s and not cross.arms[0].wrapsTorso and not cross.arms[1].wrapsTorso and not cross.armsCrossEachOther:
            result = NOOP_CLEARANCE_PLAN
        else:
            # Build structured C2 candidate clearance mid-keys tailored to the detected geometry
            def makeArmKey(i, opts_2):
                outExtra, dy, dz, dSw, wrapMode, isOuter, staggerRole = fields(opts_2, outExtra=0.12, dy=0, dz=0, dSw=0,
                    wrapMode=None, isOuter=False, staggerRole="none")
                side = 1 if i else -1
                aInfo = cross.arms[i]
                ax = aInfo.locA[0]
                bx = aInfo.locB[0]
                midX = 0.5 * (ax + bx)
                wantSideX = side * (torso.sideX + outExtra * s)

                if wrapMode == "back_to_front":
                    # Sweep laterally outward around own hip/waist FIRST, move forward while clear, then cross in front
                    targetMidX = wantSideX
                    dx_2 = targetMidX - ax
                    xRange = [0.46, 1.0]
                    zRange = [0.16, 0.78]
                    bumpWindow = [0.0, 0.46, 1.0]
                    dzEff = dz
                    if aInfo.endsCrossed or staggerRole == "fold_outer" or staggerRole == "fold_inner":
                        if isOuter or staggerRole == "fold_outer":
                            xRange = [0.54, 1.0]
                            zRange = [0.18, 0.78]
                            bumpWindow = [0.0, 0.48, 0.97]
                            dzEff = max(dz, 0.085 * s)
                        else:
                            xRange = [0.40, 0.88]
                            zRange = [0.14, 0.68]
                            bumpWindow = [0.0, 0.38, 0.84]
                            dzEff = max(dz * 0.4, 0.02 * s)
                    return freeze_data(Obj(active=True, mode="wrap_around", xRange=freeze_data(xRange),
                        yRange=freeze_data([0.16, 0.96]), zRange=freeze_data(zRange),
                        bumpWindow=freeze_data(bumpWindow), dx=dx_2, dy=min(dy, 0.04 * s), dz=dzEff, dSwivel=0,
                        midSwivel=default(figure.standingSwivel, -0.08) + 0.34, relaxHold=0.70, midRoll=None))

                if wrapMode == "front_to_back":
                    # Exact mirror: unfold/widen outward in front FIRST, sweep backward while clear of coat, then clasp behind back
                    targetMidX = wantSideX
                    dx_2 = targetMidX - bx
                    xRange = [0.0, 0.54]
                    zRange = [0.22, 0.84]
                    bumpWindow = [0.0, 0.54, 1.0]
                    dzEff = dz
                    if aInfo.startsCrossed or staggerRole == "peel_outer" or staggerRole == "peel_inner":
                        if isOuter or staggerRole == "peel_outer":
                            xRange = [0.0, 0.46]
                            zRange = [0.22, 0.82]
                            bumpWindow = [0.06, 0.54, 1.0]
                            dzEff = max(dz, 0.08 * s)
                        else:
                            xRange = [0.12, 0.60]
                            zRange = [0.32, 0.86]
                            bumpWindow = [0.16, 0.62, 1.0]
                            dzEff = max(dz * 0.4, 0.02 * s)
                    return freeze_data(Obj(active=True, mode="wrap_around", xRange=freeze_data(xRange),
                        yRange=freeze_data([0.16, 0.96]), zRange=freeze_data(zRange),
                        bumpWindow=freeze_data(bumpWindow), dx=dx_2, dy=min(dy, 0.04 * s), dz=dzEff, dSwivel=0,
                        midSwivel=default(figure.standingSwivel, -0.08) + 0.34, relaxHold=0.70, midRoll=None))

                if staggerRole == "peel_outer" or staggerRole == "peel_inner":
                    outer = staggerRole == "peel_outer"
                    outPush = max(0, side * (wantSideX - midX))
                    return freeze_data(Obj(active=True, mode="uncross_fold", xRange=freeze_data([0.0,
                        0.76] if outer else [0.20, 1.0]), yRange=freeze_data([0.0, 0.80] if outer else [0.16, 1.0]),
                        zRange=freeze_data([0.0, 0.78] if outer else [0.18, 1.0]), bumpWindow=freeze_data([0.0, 0.36,
                        0.88] if outer else [0.14, 0.58, 1.0]), dx=side * outPush, dy=dy + 0.025 * s if outer else dy
                        - 0.015 * s, dz=max(dz, 0.09 * s) if outer else max(dz * 0.35, 0.02 * s), dSwivel=swSign * dSw,
                        relaxHold=0, midRoll=None))

                if staggerRole == "fold_outer" or staggerRole == "fold_inner":
                    outer = staggerRole == "fold_outer"
                    outPush = max(0, side * (wantSideX - midX))
                    return freeze_data(Obj(active=True, mode="uncross_fold", xRange=freeze_data([0.22,
                        1.0] if outer else [0.0, 0.78]), yRange=freeze_data([0.18, 1.0] if outer else [0.0, 0.82]),
                        zRange=freeze_data([0.14, 0.94] if outer else [0.0, 0.78]), bumpWindow=freeze_data([0.14, 0.58,
                        1.0] if outer else [0.0, 0.38, 0.88]), dx=side * outPush, dy=dy + 0.025 * s if outer else dy
                        - 0.015 * s, dz=max(dz, 0.09 * s) if outer else max(dz * 0.35, 0.02 * s), dSwivel=swSign * dSw,
                        relaxHold=0, midRoll=None))

                # General raised/widened arc clearance around thighs, knees, torso, or coat hem
                needOut = max(0, side * (wantSideX - midX))
                dx = side * max(needOut, outExtra * 0.65 * s)
                sepY = (0.056 * s if isOuter else 0.024 * s) if opts.noStaggerFold and cross.armsCrossEachOther else 0
                sepZ = (0.056 * s if isOuter else 0.016 * s) if opts.noStaggerFold and cross.armsCrossEachOther else 0
                return freeze_data(Obj(active=True, mode="arc", xRange=freeze_data([0, 1]), yRange=freeze_data([0, 1]),
                    zRange=freeze_data([0, 1]), bumpWindow=freeze_data([0, 0.5, 1]),
                    plateauRamp=default(opts.plateauRamp, 0.14) if opts.usePlateau else 0, dx=dx, dy=dy + sepY,
                    dz=dz + sepZ, dSwivel=swSign * dSw, relaxHold=0, midRoll=None))

            # Decide structural role for each arm
            def roleOf(i):
                a = cross.arms[i]
                if a.wrapsTorso:
                    role = "none"
                    isOuter = False
                    if a.direction == "back_to_front" and cross.outerArmAtB >= 0:
                        isOuter = cross.outerArmAtB == i
                        role = "fold_outer" if isOuter else "fold_inner"
                    elif a.direction == "front_to_back" and cross.outerArmAtA >= 0:
                        isOuter = cross.outerArmAtA == i
                        role = "peel_outer" if isOuter else "peel_inner"
                    return Obj(wrapMode=a.direction, isOuter=isOuter, staggerRole=role)
                if opts.noStaggerFold:
                    outerIdx = cross.outerArmAtA if cross.outerArmAtA >= 0 else cross.outerArmAtB
                    return Obj(wrapMode=None, isOuter=outerIdx == i, staggerRole="none")
                if cross.outerArmAtA >= 0 and cross.outerArmAtB < 0:
                    return Obj(wrapMode=None, isOuter=cross.outerArmAtA == i, staggerRole="peel_outer"
                        if cross.outerArmAtA == i else "peel_inner")
                if cross.outerArmAtB >= 0 and cross.outerArmAtA < 0:
                    return Obj(wrapMode=None, isOuter=cross.outerArmAtB == i, staggerRole="fold_outer"
                        if cross.outerArmAtB == i else "fold_inner")
                if cross.armsCrossEachOther:
                    outerIdx = cross.outerArmAtA if cross.outerArmAtA >= 0 else cross.outerArmAtB if cross.outerArmAtB >= 0 else 0
                    return Obj(wrapMode=None, isOuter=i == outerIdx, staggerRole="peel_outer" if i == outerIdx
                        else "peel_inner")
                return Obj(wrapMode=None, isOuter=False, staggerRole="none")

            r0 = roleOf(0)
            r1 = roleOf(1)
            needArm0 = baseEval.worstBodyExcess[0] > 0.002 * s or cross.arms[0].wrapsTorso or cross.armsCrossEachOther
            needArm1 = baseEval.worstBodyExcess[1] > 0.002 * s or cross.arms[1].wrapsTorso or cross.armsCrossEachOther

            # Escalating candidate grid ordered from most economical/natural to highest clearance
            candidates = [Obj(outExtra=0.12, dy=0.12 * s, dz=0.02 * s, dSw=0.22), Obj(outExtra=0.16, dy=0.16 * s,
                dz=0.04 * s, dSw=0.32), Obj(outExtra=0.20, dy=0.20 * s, dz=0.06 * s, dSw=0.42), Obj(outExtra=0.24,
                dy=0.24 * s, dz=0.08 * s, dSw=0.52), Obj(outExtra=0.28, dy=0.28 * s, dz=0.10 * s, dSw=0.60),
                Obj(outExtra=0.22, dy=0.18 * s, dz=-0.04 * s, dSw=0.45)] if opts.seatedLegSweep else [Obj(outExtra=0.09,
                dy=0.02 * s, dz=0.04 * s, dSw=0.14), Obj(outExtra=0.12, dy=0.04 * s, dz=0.06 * s, dSw=0.22),
                Obj(outExtra=0.14, dy=0.06 * s, dz=0.09 * s, dSw=0.28), Obj(outExtra=0.16, dy=0.03 * s, dz=0.11 * s,
                dSw=0.34), Obj(outExtra=0.18, dy=0.08 * s, dz=0.13 * s, dSw=0.40), Obj(outExtra=0.20, dy=0.12 * s,
                dz=0.15 * s, dSw=0.48), Obj(outExtra=0.22, dy=0.06 * s, dz=0.18 * s, dSw=0.56), Obj(outExtra=0.26,
                dy=0.14 * s, dz=0.20 * s, dSw=0.64), Obj(outExtra=0.30, dy=0.12 * s, dz=0.24 * s, dSw=0.72)]

            bestPlan = NOOP_CLEARANCE_PLAN
            bestEval = baseEval

            for ci in range(len(candidates)):
                c = candidates[ci]
                k0 = makeArmKey(0, merge(c, r0)) if needArm0 else NOOP_ARM_KEY
                k1 = makeArmKey(1, merge(c, r1)) if needArm1 else NOOP_ARM_KEY
                candPlan = freeze_data(Obj(active=k0.active if truthy(k0.active) else k1.active, arms=freeze_data([k0,
                    k1]), crossing=cross, worstBodyDepth=0, worstArmArmDepth=0, arcExtraLength=max(math.hypot(k0.dx,
                    k0.dy, k0.dz) if truthy(k0.active) else 0, math.hypot(k1.dx, k1.dy,
                    k1.dz) if truthy(k1.active) else 0)))
                ev = evalCandidate(candPlan)
                # Prefer clean candidates, then lowest cost + minimal unnecessary excursion
                totalScore = ev.cost + ci * 0.4
                bestScore = bestEval.cost
                if ev.clean and not bestEval.clean or ev.clean == bestEval.clean and totalScore < bestScore:
                    bestEval = ev
                    bestPlan = freeze_data(merge(candPlan, worstBodyDepth=ev.worstBody, worstArmArmDepth=ev.worstArm))
                if ev.clean:
                    break

            # If one arm still has residual body contact (e.g. heavy overcoat or low-work thigh), refine per-arm independently
            if not bestEval.clean:
                armsOut = [bestPlan.arms[0], bestPlan.arms[1]]
                for i in range(2):
                    if bestEval.worstArmBody[i] <= -0.002 * s and bestEval.worstArm <= -0.003 * s:
                        continue
                    rI = r0 if i == 0 else r1
                    for extra in [Obj(outExtra=0.24, dy=0.14 * s, dz=0.18 * s, dSw=0.55), Obj(outExtra=0.28,
                            dy=0.16 * s, dz=0.22 * s, dSw=0.65), Obj(outExtra=0.26, dy=-0.04 * s, dz=0.24 * s,
                            dSw=0.70), Obj(outExtra=0.30, dy=0.08 * s, dz=0.26 * s, dSw=0.78)]:
                        testArms = [armsOut[0], armsOut[1]]
                        put(testArms, i, makeArmKey(i, merge(extra, rI)))
                        testPlan = freeze_data(Obj(active=True, arms=freeze_data(testArms), crossing=cross,
                            worstBodyDepth=0, worstArmArmDepth=0, arcExtraLength=max(math.hypot(testArms[0].dx,
                            testArms[0].dy, testArms[0].dz) if truthy(testArms[0].active) else 0,
                            math.hypot(testArms[1].dx, testArms[1].dy, testArms[1].dz) if truthy(testArms[1].active)
                            else 0)))
                        ev = evalCandidate(testPlan)
                        if ev.clean and not bestEval.clean or ev.cost < bestEval.cost - 1e-4:
                            bestEval = ev
                            put(armsOut, i, testArms[i])
                            bestPlan = freeze_data(merge(testPlan, worstBodyDepth=ev.worstBody,
                                worstArmArmDepth=ev.worstArm))
                        if ev.clean:
                            break

            result = bestPlan

        if saved:
            figure.applyPose(saved)
            figure.root.updateMatrixWorld(True)
    restClothes(figure, fn)

    if useCache and cacheKey:
        if figure._transitionClearanceCache.size > 64:
            figure._transitionClearanceCache.clear()
        figure._transitionClearanceCache.set(cacheKey, result)
    return result

_locA = [0, 0, 0]
_locB = [0, 0, 0]
_locO = [0, 0, 0]

def applyClearanceToHands(out, poseA, poseB, uArm, plan, scale):
    """Applies a planned C2 body-clearance mid-key directly to `out.hands[0..1]` in root-local
    space, preserving exact endpoints at `uArm = 0` and `uArm = 1` and relaxing locked wrist
    quaternions smoothly mid-sweep during wide torso wrap-arounds to keep wrist angular rate low.
    """
    if not plan or not truthy(plan.active):
        return
    for i in range(2):
        key = at(plan.arms, i)
        if not key or not truthy(key.active):
            continue
        ha = poseA.hands[i]
        hb = poseB.hands[i]
        dh = out.hands[i]

        rootToLocal(poseA.root, ha.pos, _locA)
        rootToLocal(poseB.root, hb.pos, _locB)
        bump = evalArmWithClearanceKey(_locA[0], _locA[1], _locA[2], _locB[0], _locB[1], _locB[2], uArm, key, _locO)
        localToRoot(out.root, _locO[0], _locO[1], _locO[2], dh.pos)

        if not nil(key.midSwivel):
            swW = plateauBell(uArm, 0.20) if key.mode == "uncross_fold" else bump
            dh.swivel = lerp(lerp(default(ha.swivel, 0), default(hb.swivel, 0), uArm), key.midSwivel, swW)
        elif key.dSwivel:
            swW = plateauBell(uArm, 0.20) if key.mode == "uncross_fold" else bump
            dh.swivel = lerp(default(ha.swivel, 0), default(hb.swivel, 0), uArm) + key.dSwivel * swW
        # During wide torso wrap-arounds or uncross sweeps, gently relax locked wrist hold in the middle
        # so palms glide naturally alongside the coat without spiking wrist angular velocity.
        if key.relaxHold > 0 and dh.hold > 0:
            relaxW = bell5(uArm, 0.08, 0.50, 0.92)
            dh.hold = clamp(dh.hold * (1 - key.relaxHold * relaxW), 0, 1)
            if not nil(key.midRoll):
                dh.roll = lerpAngle(dh.roll, key.midRoll, key.relaxHold * relaxW)
        scale

# ── BlendPoseSmart ───────────────────────────────────────────────────────────
def blendPoseSmart(poseA, poseB, u, opts=undefined):
    """Biomechanically rigorous pose blend with:
    - Materialized White & Panjabi 3-bone `spineDistribution` (zero 1-frame snap)
    - Smooth one-sided `hand.floor` ramp (`lerp(b.floor - 0.25*s, b.floor, uArm)`)
    - Full shortest-arc angle wrapping on every rotational DOF
    - Body-aware C2 raised & widened limb clearance mid-keys (`planBodyClearanceKey`)
    - Foot-locking (ball-pivot) and alternating discrete `stance_transfer` stepping
    - C2 cubic smooth-min pelvis height ceiling (`soleErr <= 2 mm`)
    - Cephalocaudal channel stagger (`head -> cervical -> thoracic -> lumbar/hips -> hands`)
    """
    if opts is undefined:
        opts = Obj()
    out = opts.out or createPoseBuffer()
    uc = clamp(u, 0, 1)

    if uc <= 0:
        return clonePoseInto(out, poseA)
    if uc >= 1:
        return clonePoseInto(out, poseB)

    s = max(0.1, default(get(get(opts.figure, "dims"), "scale") if nil(opts.scale) else opts.scale, 1.0))
    w = evalChannelProgress(uc, opts)

    # Root
    out.root.x = lerp(poseA.root.x if truthy(poseA.root.x) else 0, poseB.root.x if truthy(poseB.root.x) else 0, w.root)
    out.root.y = lerp(poseA.root.y if truthy(poseA.root.y) else 0, poseB.root.y if truthy(poseB.root.y) else 0, w.root)
    out.root.z = lerp(poseA.root.z if truthy(poseA.root.z) else 0, poseB.root.z if truthy(poseB.root.z) else 0, w.root)
    out.root.yaw = lerpAngle(poseA.root.yaw or 0, poseB.root.yaw or 0, w.root)

    # Feet (near-aligned ball-pivot OR alternating discrete stance_transfer steps)
    dxStepShift = solveTransitionFeet(out.feet, poseA.feet, poseB.feet, poseA.hips, uc, opts, s)
    footPool = out._pool or None
    for i in range(2):
        fa = poseA.feet[i]
        fb = poseB.feet[i]
        fo = out.feet[i]
        if truthy(fa.anklePos) or truthy(fb.anklePos) or truthy(fa.knee) or truthy(fb.knee) or truthy(fa.quat) or truthy(fb.quat) or has(fo,
                "knee") or has(fo, "quat") or has(fo, "_ankleOff"):
            blendFreeFootExtras(fa, fb, poseA.root.yaw or 0, poseB.root.yaw or 0, i, w.feet, fo, footPool)

    # Hips
    out.hips.dx = lerp(poseA.hips.dx or 0, poseB.hips.dx or 0, w.hips) + dxStepShift
    out.hips.dy = lerp(poseA.hips.dy or 0, poseB.hips.dy or 0, w.hips)
    out.hips.dz = lerp(poseA.hips.dz or 0, poseB.hips.dz or 0, w.hips)
    out.hips.pitch = lerpAngle(poseA.hips.pitch or 0, poseB.hips.pitch or 0, w.hips)
    out.hips.yaw = lerpAngle(poseA.hips.yaw or 0, poseB.hips.yaw or 0, w.hips)
    out.hips.roll = lerpAngle(poseA.hips.roll or 0, poseB.hips.roll or 0, w.hips)

    # Smooth-min pelvis height ceiling so planted soles never lift off the floor
    if not opts.skipPelvisClamp:
        applyPelvisReachCeiling(out, s, opts.figure, uc)

    # Spine + Materialized 3-bone White & Panjabi spineDistribution (Fix 1)
    out.spine.pitch = lerpAngle(get(poseA.spine, "pitch") or 0, get(poseB.spine, "pitch") or 0, w.spine)
    out.spine.yaw = lerpAngle(get(poseA.spine, "yaw") or 0, get(poseB.spine, "yaw") or 0, w.spine)
    out.spine.roll = lerpAngle(get(poseA.spine, "roll") or 0, get(poseB.spine, "roll") or 0, w.spine)

    distA = materializeSpineDistribution(poseA)
    distB = materializeSpineDistribution(poseB)
    sd = out._pool.spineDistribution if out._pool else Obj(lumbar=Obj(pitch=0, yaw=0, roll=0), thoracic=Obj(pitch=0,
        yaw=0, roll=0), cervical=Obj(pitch=0, yaw=0, roll=0))
    sd.lumbar.pitch = lerpAngle(distA.lumbar.pitch, distB.lumbar.pitch, w.lumbar)
    sd.lumbar.yaw = lerpAngle(distA.lumbar.yaw, distB.lumbar.yaw, w.lumbar)
    sd.lumbar.roll = lerpAngle(distA.lumbar.roll, distB.lumbar.roll, w.lumbar)
    sd.thoracic.pitch = lerpAngle(distA.thoracic.pitch, distB.thoracic.pitch, w.thoracic)
    sd.thoracic.yaw = lerpAngle(distA.thoracic.yaw, distB.thoracic.yaw, w.thoracic)
    sd.thoracic.roll = lerpAngle(distA.thoracic.roll, distB.thoracic.roll, w.thoracic)
    sd.cervical.pitch = lerpAngle(distA.cervical.pitch, distB.cervical.pitch, w.cervical)
    sd.cervical.yaw = lerpAngle(distA.cervical.yaw, distB.cervical.yaw, w.cervical)
    sd.cervical.roll = lerpAngle(distA.cervical.roll, distB.cervical.roll, w.cervical)
    out.spineDistribution = sd

    # Head (leads cephalocaudally!)
    out.head.pitch = lerpAngle(get(poseA.head, "pitch") or 0, get(poseB.head, "pitch") or 0, w.head)
    out.head.yaw = lerpAngle(get(poseA.head, "yaw") or 0, get(poseB.head, "yaw") or 0, w.head)
    out.head.roll = lerpAngle(get(poseA.head, "roll") or 0, get(poseB.head, "roll") or 0, w.head)

    # Chest & shoulders
    out.chestLift = lerp(poseA.chestLift or 0, poseB.chestLift or 0, w.thoracic)
    out.shoulderBreath = lerp(poseA.shoulderBreath or 0, poseB.shoulderBreath or 0, w.thoracic)
    if poseA.shoulders or poseB.shoulders:
        shDst = out._pool.shoulders if out._pool else [Obj(elev=0, protract=0), Obj(elev=0, protract=0)]
        for i in range(2):
            sa = get(poseA.shoulders, i) or Obj(elev=0, protract=0)
            sb = get(poseB.shoulders, i) or Obj(elev=0, protract=0)
            shDst[i].elev = lerp(sa.elev or 0, sb.elev or 0, w.thoracic)
            shDst[i].protract = lerp(sa.protract or 0, sb.protract or 0, w.thoracic)
        out.shoulders = shDst
    else:
        out.shoulders = None

    # Garment lag (preserves full dynamic `clothSwing` channels across blends)
    out.garmentLag = blendGarmentLag(poseA.garmentLag, poseB.garmentLag, w.hips,
        out._pool.garmentLag if out._pool else None)

    # Hands (Fix 2: smooth one-sided hand.floor fade, Fix 3: wrapped roll, shortest-arc quat,
    # plus automatic body-aware C2 clearance mid-key whenever limbs would clip trunk/thighs/arms)
    uArm = w.hands
    clearancePlan = (planBodyClearanceKey(opts.figure, poseA, poseB, opts) if opts.bodyClearance is not False
        and opts.figure else NOOP_CLEARANCE_PLAN) if nil(opts.clearancePlan) else opts.clearancePlan

    activeGrips = []
    snA = math.sin(poseA.root.yaw or 0)
    csA = math.cos(poseA.root.yaw or 0)
    snB = math.sin(poseB.root.yaw or 0)
    csB = math.cos(poseB.root.yaw or 0)
    snO = math.sin(out.root.yaw or 0)
    csO = math.cos(out.root.yaw or 0)

    for i in range(2):
        ha = poseA.hands[i]
        hb = poseB.hands[i]
        dh = out.hands[i]

        dax = ha.pos[0] - (poseA.root.x if truthy(poseA.root.x) else 0)
        day = ha.pos[1] - (poseA.root.y if truthy(poseA.root.y) else 0)
        daz = ha.pos[2] - (poseA.root.z if truthy(poseA.root.z) else 0)
        lax = dax * csA - daz * snA
        laz = dax * snA + daz * csA

        dbx = hb.pos[0] - (poseB.root.x if truthy(poseB.root.x) else 0)
        dby = hb.pos[1] - (poseB.root.y if truthy(poseB.root.y) else 0)
        dbz = hb.pos[2] - (poseB.root.z if truthy(poseB.root.z) else 0)
        lbx = dbx * csB - dbz * snB
        lbz = dbx * snB + dbz * csB

        lx = lerp(lax, lbx, uArm)
        ly = lerp(day, dby, uArm)
        lz = lerp(laz, lbz, uArm)

        put(dh.pos, 0, (out.root.x if truthy(out.root.x) else 0) + lx * csO + lz * snO)
        put(dh.pos, 1, (out.root.y if truthy(out.root.y) else 0) + ly)
        put(dh.pos, 2, (out.root.z if truthy(out.root.z) else 0) - lx * snO + lz * csO)

        aLocked = bool(truthy(ha.quat) and default(ha.hold, 1) >= 0.95)
        bLocked = bool(truthy(hb.quat) and default(hb.hold, 1) >= 0.95)
        if truthy(ha.quat) and truthy(hb.quat):
            qBuf = out._pool.handQuat[i] if out._pool else [0, 0, 0, 1]
            dh.quat = slerpQuatArray(ha.quat, hb.quat, uArm, qBuf)
            dh.hold = lerp(default(ha.hold, 1), default(hb.hold, 1), uArm)
        elif truthy(ha.quat):
            qBuf = out._pool.handQuat[i] if out._pool else [0, 0, 0, 1]
            dh.quat = normQuatArray(ha.quat, qBuf)
            dh.hold = default(ha.hold, 1) * (1 - uArm)
        elif truthy(hb.quat):
            qBuf = out._pool.handQuat[i] if out._pool else [0, 0, 0, 1]
            dh.quat = normQuatArray(hb.quat, qBuf)
            dh.hold = default(hb.hold, 1) * uArm
        else:
            dh.quat = None
            dh.hold = 0

        dh.swivel = lerp(default(ha.swivel, 0), default(hb.swivel, 0), uArm)
        dh.elbowCarry = lerp(default(ha.elbowCarry, 0), default(hb.elbowCarry, 0), uArm)
        dh.elbowSpread = lerp(default(ha.elbowSpread, 0), default(hb.elbowSpread, 0), uArm)
        # Avoid double-rotation whip when one endpoint is 100% quat-locked and the other is roll-driven
        if aLocked and not truthy(hb.quat):
            dh.roll = hb.roll or 0
        elif not truthy(ha.quat) and bLocked:
            dh.roll = ha.roll or 0
        else:
            dh.roll = lerpAngle(ha.roll or 0, hb.roll or 0, uArm)

        # Fix 2: Smooth one-sided hand.floor fade-in / fade-out (only engage once arm clears hanging vertical)
        aF = ha.floor
        bF = hb.floor
        if nil(aF) and nil(bF):
            dh.floor = None
        elif not nil(aF) and not nil(bF):
            dh.floor = lerp(aF, bF, uArm)
        elif nil(aF) and not nil(bF):
            dh.floor = None if uArm < 0.35 else lerp(bF - 0.25 * s, bF, clamp((uArm - 0.35) / 0.65, 0, 1))
        else:
            dh.floor = None if uArm > 0.65 else lerp(aF, aF - 0.25 * s, clamp(uArm / 0.65, 0, 1))

        dh.shape = blendHandShape(ha.shape, hb.shape, uArm)

        if not nil(ha.softZone) and not nil(hb.softZone):
            dh.softZone = lerp(ha.softZone, hb.softZone, uArm)
        elif not nil(ha.softZone):
            dh.softZone = lerp(ha.softZone, 0.004 * (RIG.upperArm + RIG.forearm), uArm)
        elif not nil(hb.softZone):
            dh.softZone = lerp(0.004 * (RIG.upperArm + RIG.forearm), hb.softZone, uArm)
        else:
            dh.softZone = None

        # Preserve grip only when both endpoints hold the same prop, or right at endpoints
        if sameGripBinding(ha.grip, hb.grip):
            dh.grip = ha.grip
            activeGrips.append(ha.grip)
        elif ha.grip and uArm <= 0.02:
            dh.grip = ha.grip
            activeGrips.append(ha.grip)
        elif hb.grip and uArm >= 0.98:
            dh.grip = hb.grip
            activeGrips.append(hb.grip)
        else:
            dh.grip = None

    # Apply body-aware C2 raised/widened clearance mid-key (no-op when direct path is already clean)
    applyClearanceToHands(out, poseA, poseB, uArm, clearancePlan, s)

    out.wristLocked = bool(poseA.wristLocked and poseB.wristLocked and len(activeGrips) > 0)
    out.gripTargets = activeGrips if len(activeGrips) > 0 else None
    return out

# ── Pre-cut APA & Contact-Release Preludes ───────────────────────────────────
def applyPreCutPrelude(pose, t, tCut, opts, scale):
    s = max(0.1, scale)
    apaDur = get(opts, "apaDuration") or 0
    relDur = get(opts, "contactReleaseDuration") or 0
    maxPre = max(apaDur, relDur)
    if not maxPre > 0 or t > tCut + 1e-9 or t < tCut - maxPre:
        return clonePoseFull(pose)

    out = clonePoseFull(pose)

    # Contact-release prelude: fade hold 1 -> 0 over 0.15 s & retract hand 3 cm * s
    if relDur > 0 and t >= tCut - relDur:
        uRel = clamp((t - (tCut - relDur)) / relDur, 0, 1)
        wRel = minJerk(uRel)
        retract = default(opts.contactRetract, 0.03) * s * wRel
        yaw = out.root.yaw or 0
        bx = -math.sin(yaw)
        bz = -math.cos(yaw)
        releasedAny = False
        for i in range(2):
            h = out.hands[i]
            if h.hold and h.hold > 0 or not nil(h.grip) or not nil(h.floor):
                if h.hold:
                    h.hold = h.hold * (1 - wRel)
                h.pos[0] += bx * retract * 0.85
                h.pos[1] += retract * 0.45
                h.pos[2] += bz * retract * 0.85
                if wRel > 0.1:
                    h.grip = None
                releasedAny = True
        if releasedAny and wRel > 0.1:
            out.gripTargets = None
            out.wristLocked = False

    # Anticipatory Postural Adjustment (APA): shift hips.dx toward stance foot + forward trunk lean
    if apaDur > 0 and t >= tCut - apaDur:
        uApa = clamp((t - (tCut - apaDur)) / apaDur, 0, 1)
        wApa = minJerk(uApa)
        stanceSign = default(opts.apaStanceSign, 1)  # +1 = load left (+X) to free right foot (0)
        shift = default(opts.apaShift, 0.024) * s * wApa
        lean = default(opts.apaLean, 0.068) * wApa
        out.hips.dx = (out.hips.dx or 0) + stanceSign * shift
        yawApa = out.root.yaw or 0
        csApa = math.cos(yawApa)
        snApa = math.sin(yawApa)
        leanFwd = 0.24 * lean * s
        for i in range(2):
            h = out.hands[i]
            if not h.grip and not h.hold > 0.5:
                h.pos[0] += csApa * stanceSign * shift + snApa * leanFwd
                h.pos[2] -= snApa * stanceSign * shift - csApa * leanFwd
        sd = materializeSpineDistribution(out)
        out.spine.pitch = (out.spine.pitch or 0) + lean
        sd.lumbar.pitch += lean * 0.42
        sd.thoracic.pitch += lean * 0.58
        out.spineDistribution = sd
        if not opts.skipPelvisClamp:
            applyPelvisReachCeiling(out, s, opts.figure, uApa * 0.5)

    return out

# ── Analytical Bollo Quintic Inertialization (`evalInertialTransition`) ──────
def inertializeScalar(dstNow, srcCut, srcPrev, dstCut, dstNext, dt, dur, elapsed):
    x0 = (srcCut or 0) - (dstCut or 0)
    vSrc = div((srcCut or 0) - (srcPrev or 0), dt)
    vDst = div((dstNext or 0) - (dstCut or 0), dt)
    v0 = vSrc - vDst
    if abs(x0) < 1e-12 and abs(v0) < 1e-12:
        return dstNow or 0
    # Preserve pure C1 velocity decay when position matches exactly (x0 ~ 0, v0 != 0)
    # so Bollo's overshoot clamp (-5*x0/v0) does not collapse t1Eff to 0 on floating noise.
    if abs(x0) < 1e-9 and abs(v0) >= 1e-9:
        x0 = 0
    return (dstNow or 0) + evalQuinticInertialize(x0, v0, dur, elapsed)

def inertializeAngle(dstNow, srcCut, srcPrev, dstCut, dstNext, dt, dur, elapsed):
    x0 = wrapAngle((srcCut or 0) - (dstCut or 0))
    vSrc = div(wrapAngle((srcCut or 0) - (srcPrev or 0)), dt)
    vDst = div(wrapAngle((dstNext or 0) - (dstCut or 0)), dt)
    v0 = vSrc - vDst
    if abs(x0) < 1e-12 and abs(v0) < 1e-12:
        return dstNow or 0
    if abs(x0) < 1e-9 and abs(v0) >= 1e-9:
        x0 = 0
    return (dstNow or 0) + evalQuinticInertialize(x0, v0, dur, elapsed)

def evalInertialTransition(poseA_fn, poseB_fn, t, tCut, opts=undefined):
    """Stateless, seek-safe analytical Bollo quintic + axis-angle quaternion inertialization
    between two frame-pure pose evaluators `poseA_fn(t)` and `poseB_fn(t)` at cut time `tCut`.

    Guarantees:
    - Zero overshoot when `x0 * v0 < 0` (`t1_eff = min(dur, -5 * x0 / v0)`)
    - Exact C1 velocity continuity when `x0 = 0, v0 != 0`
    - Unit-norm axis-angle quaternion inertialization on `hands[i].quat`
    - Materialized `spineDistribution` & smooth one-sided `hand.floor` fade
    - Foot-locking & alternating discrete `stance_transfer` stepping for relocating feet
    """
    if opts is undefined:
        opts = Obj()
    s = max(0.1, default(get(get(opts.figure, "dims"), "scale") if nil(opts.scale) else opts.scale, 1.0))
    dt = max(1e-5, default(opts.dt, 1 / 60))
    baseDur = max(0.05, default(opts.duration, 0.60))

    # Per-channel inertialization durations (cephalocaudal ordering: head faster than torso/hands)
    ch = opts.channels if truthy(opts.channels) else None
    stagger = opts.stagger is not False
    durHead = min(baseDur, default(get(get(ch, "head"), "duration"), baseDur * 0.55)) if stagger else baseDur
    durCerv = min(baseDur, default(get(get(ch, "cervical"), "duration"), baseDur * 0.65)) if stagger else baseDur
    durThor = min(baseDur, default(get(get(ch, "thoracic"), "duration"), baseDur * 0.85)) if stagger else baseDur
    durLumb = min(baseDur, default(get(get(ch, "lumbar"), "duration"), baseDur)) if stagger else baseDur
    durHips = min(baseDur, default(get(get(ch, "hips"), "duration"), baseDur)) if stagger else baseDur
    durHands = (max(baseDur * 0.90, default(get(get(ch, "hands"), "duration"), baseDur)) if stagger
        else baseDur) if nil(opts.handDuration) else opts.handDuration
    durFeet = default(opts.footDuration, baseDur)
    maxDur = max(baseDur, durHead, durCerv, durThor, durLumb, durHips, durHands, durFeet)

    if t < tCut:
        return applyPreCutPrelude(poseA_fn(t), t, tCut, opts, s)

    elapsed = t - tCut
    if elapsed >= maxDur:
        return clonePoseInto(opts.out or createPoseBuffer(), poseB_fn(t))

    # Evaluate (or reuse lazily memoized) boundary poses at tCut — clone immediately so scratch-buffer poseB_fn never aliases
    bnd = opts.boundary
    srcCut = bnd.srcCut if bnd else applyPreCutPrelude(poseA_fn(tCut), tCut - 1e-6, tCut, opts, s)
    srcPrev = bnd.srcPrev if bnd else applyPreCutPrelude(poseA_fn(tCut - dt), tCut - dt, tCut, opts, s)
    dstCut = bnd.dstCut if bnd else clonePoseFull(poseB_fn(tCut))
    dstNext = bnd.dstNext if bnd else clonePoseFull(poseB_fn(tCut + dt))
    dstNow = poseB_fn(t)

    out = clonePoseInto(opts.out or createPoseBuffer(), dstNow)
    def sc(dv, a, ap, b, bn, d=undefined, *_):
        return inertializeScalar(dv, a, ap, b, bn, dt, d, elapsed)
    def an(dv, a, ap, b, bn, d=undefined):
        return inertializeAngle(dv, a, ap, b, bn, dt, d, elapsed)

    # Root
    out.root.x = sc(dstNow.root.x, srcCut.root.x, srcPrev.root.x, dstCut.root.x, dstNext.root.x, baseDur)
    out.root.y = sc(dstNow.root.y, srcCut.root.y, srcPrev.root.y, dstCut.root.y, dstNext.root.y, baseDur)
    out.root.z = sc(dstNow.root.z, srcCut.root.z, srcPrev.root.z, dstCut.root.z, dstNext.root.z, baseDur)
    out.root.yaw = an(dstNow.root.yaw, srcCut.root.yaw, srcPrev.root.yaw, dstCut.root.yaw, dstNext.root.yaw, baseDur)

    # Feet: near-aligned pinned ball-pivot OR alternating discrete stance_transfer steps
    footStrategy = default(opts.footStrategy, "stance_transfer")
    nearTol = default(opts.nearAlignedThreshold, 0.02) * s
    footNeedsDiscrete = False
    for i in range(2):
        sf = srcCut.feet[i]
        df = dstCut.feet[i]
        gap = math.hypot(sf.pos[0] - df.pos[0], sf.pos[1] - df.pos[1], sf.pos[2] - df.pos[2])
        if footStrategy == "stance_transfer" and gap >= nearTol:
            footNeedsDiscrete = True

    dxStepShift = 0
    if footNeedsDiscrete and elapsed < durFeet:
        uFeet = clamp(div(elapsed, durFeet), 0, 1)
        dxStepShift = solveTransitionFeet(out.feet, srcCut.feet, dstNow.feet, srcCut.hips, uFeet, merge(opts,
            duration=durFeet, footStrategy="stance_transfer"), s)
    else:
        ballZ = RIG.ball * s
        for i in range(2):
            sf = srcCut.feet[i]
            sfp = srcPrev.feet[i]
            df = dstCut.feet[i]
            dfn = dstNext.feet[i]
            nf = dstNow.feet[i]
            gap = math.hypot(sf.pos[0] - df.pos[0], sf.pos[1] - df.pos[1], sf.pos[2] - df.pos[2])

            yaw = an(nf.yaw, sf.yaw, sfp.yaw, df.yaw, dfn.yaw, durFeet)
            pitch = an(nf.pitch, sf.pitch, sfp.pitch, df.pitch, dfn.pitch, durFeet)
            toeBend = sc(nf.toeBend, sf.toeBend, sfp.toeBend, df.toeBend, dfn.toeBend, durFeet)

            if gap < nearTol and sf.planted and nf.planted:
                # Near-aligned planted foot: pivot cleanly about ball without dragging the sole!
                bxNow = nf.pos[0] + math.sin(nf.yaw or 0) * ballZ
                bzNow = nf.pos[2] + math.cos(nf.yaw or 0) * ballZ
                bxSrc = sf.pos[0] + math.sin(sf.yaw or 0) * ballZ
                bzSrc = sf.pos[2] + math.cos(sf.yaw or 0) * ballZ
                bxSrcP = sfp.pos[0] + math.sin(sfp.yaw or 0) * ballZ
                bzSrcP = sfp.pos[2] + math.cos(sfp.yaw or 0) * ballZ
                bxDst = df.pos[0] + math.sin(df.yaw or 0) * ballZ
                bzDst = df.pos[2] + math.cos(df.yaw or 0) * ballZ
                bxDstN = dfn.pos[0] + math.sin(dfn.yaw or 0) * ballZ
                bzDstN = dfn.pos[2] + math.cos(dfn.yaw or 0) * ballZ

                bx = sc(bxNow, bxSrc, bxSrcP, bxDst, bxDstN, durFeet)
                by = sc(nf.pos[1], sf.pos[1], sfp.pos[1], df.pos[1], dfn.pos[1], durFeet)
                bz = sc(bzNow, bzSrc, bzSrcP, bzDst, bzDstN, durFeet)
                put(out.feet[i].pos, 0, bx - math.sin(yaw) * ballZ)
                put(out.feet[i].pos, 1, by)
                put(out.feet[i].pos, 2, bz - math.cos(yaw) * ballZ)
                out.feet[i].planted = True
                out.feet[i].rocker = 2
            else:
                put(out.feet[i].pos, 0, sc(nf.pos[0], sf.pos[0], sfp.pos[0], df.pos[0], dfn.pos[0], durFeet))
                put(out.feet[i].pos, 1, sc(nf.pos[1], sf.pos[1], sfp.pos[1], df.pos[1], dfn.pos[1], durFeet))
                put(out.feet[i].pos, 2, sc(nf.pos[2], sf.pos[2], sfp.pos[2], df.pos[2], dfn.pos[2], durFeet))
                out.feet[i].planted = bool(nf.planted and gap < 1e-4)
                out.feet[i].rocker = default(nf.rocker, 2) if out.feet[i].planted else 0
            out.feet[i].yaw = yaw
            out.feet[i].pitch = pitch
            out.feet[i].toeBend = toeBend
            out.feet[i].anklePos = None

    # Hips
    out.hips.dx = sc(dstNow.hips.dx, srcCut.hips.dx, srcPrev.hips.dx, dstCut.hips.dx, dstNext.hips.dx,
        durHips) + dxStepShift
    out.hips.dy = sc(dstNow.hips.dy, srcCut.hips.dy, srcPrev.hips.dy, dstCut.hips.dy, dstNext.hips.dy, durHips)
    out.hips.dz = sc(dstNow.hips.dz, srcCut.hips.dz, srcPrev.hips.dz, dstCut.hips.dz, dstNext.hips.dz, durHips)
    out.hips.pitch = an(dstNow.hips.pitch, srcCut.hips.pitch, srcPrev.hips.pitch, dstCut.hips.pitch, dstNext.hips.pitch,
        durHips)
    out.hips.yaw = an(dstNow.hips.yaw, srcCut.hips.yaw, srcPrev.hips.yaw, dstCut.hips.yaw, dstNext.hips.yaw, durHips)
    out.hips.roll = an(dstNow.hips.roll, srcCut.hips.roll, srcPrev.hips.roll, dstCut.hips.roll, dstNext.hips.roll,
        durHips)

    if not opts.skipPelvisClamp:
        applyPelvisReachCeiling(out, s, opts.figure, clamp(elapsed / maxDur, 0, 1), dstNow)

    # Spine + Materialized 3-bone spineDistribution (Fix 1)
    dSrcCut = materializeSpineDistribution(srcCut)
    dSrcPrev = materializeSpineDistribution(srcPrev)
    dDstCut = materializeSpineDistribution(dstCut)
    dDstNext = materializeSpineDistribution(dstNext)
    dDstNow = materializeSpineDistribution(dstNow)

    sd = out._pool.spineDistribution if out._pool else Obj(lumbar=Obj(pitch=0, yaw=0, roll=0), thoracic=Obj(pitch=0,
        yaw=0, roll=0), cervical=Obj(pitch=0, yaw=0, roll=0))
    for ax in ["pitch", "yaw", "roll"]:
        out.spine[ax] = an(get(dstNow.spine, ax), get(srcCut.spine, ax), get(srcPrev.spine, ax), get(dstCut.spine, ax),
            get(dstNext.spine, ax), durThor)
        out.head[ax] = an(get(dstNow.head, ax), get(srcCut.head, ax), get(srcPrev.head, ax), get(dstCut.head, ax),
            get(dstNext.head, ax), durHead)
        sd.lumbar[ax] = an(dDstNow.lumbar[ax], dSrcCut.lumbar[ax], dSrcPrev.lumbar[ax], dDstCut.lumbar[ax],
            dDstNext.lumbar[ax], durLumb)
        sd.thoracic[ax] = an(dDstNow.thoracic[ax], dSrcCut.thoracic[ax], dSrcPrev.thoracic[ax], dDstCut.thoracic[ax],
            dDstNext.thoracic[ax], durThor)
        sd.cervical[ax] = an(dDstNow.cervical[ax], dSrcCut.cervical[ax], dSrcPrev.cervical[ax], dDstCut.cervical[ax],
            dDstNext.cervical[ax], durCerv)
    out.spineDistribution = sd

    out.chestLift = sc(dstNow.chestLift, srcCut.chestLift, srcPrev.chestLift, dstCut.chestLift, dstNext.chestLift,
        durThor)
    out.shoulderBreath = sc(dstNow.shoulderBreath, srcCut.shoulderBreath, srcPrev.shoulderBreath, dstCut.shoulderBreath,
        dstNext.shoulderBreath, durThor)

    if srcCut.shoulders or dstNow.shoulders:
        shDst = out._pool.shoulders if out._pool else [Obj(elev=0, protract=0), Obj(elev=0, protract=0)]
        for i in range(2):
            shDst[i].elev = sc(get(get(dstNow.shoulders, i), "elev"), get(get(srcCut.shoulders, i), "elev"),
                get(get(srcPrev.shoulders, i), "elev"), get(get(dstCut.shoulders, i), "elev"),
                get(get(dstNext.shoulders, i), "elev"), durThor)
            shDst[i].protract = sc(get(get(dstNow.shoulders, i), "protract"), get(get(srcCut.shoulders, i), "protract"),
                get(get(srcPrev.shoulders, i), "protract"), get(get(dstCut.shoulders, i), "protract"),
                get(get(dstNext.shoulders, i), "protract"), durThor)
        out.shoulders = shDst
    else:
        out.shoulders = None

    out.garmentLag = inertializeGarmentLag(dstNow.garmentLag, srcCut.garmentLag, srcPrev.garmentLag, dstCut.garmentLag,
        dstNext.garmentLag, sc, durHips, out._pool.garmentLag if out._pool else None)

    # Hands: quintic position/swivel/roll, axis-angle quaternion inertialization, smooth one-sided floor fade
    uArm = minJerk(clamp(div(elapsed, durHands), 0, 1))
    activeGrips = []
    wSrc = [0, 0, 0]
    wDst = [0, 0, 0]
    qOutObj = Obj(x=0, y=0, z=0, w=1)

    for i in range(2):
        sh = srcCut.hands[i]
        shp = srcPrev.hands[i]
        dhC = dstCut.hands[i]
        dhN = dstNext.hands[i]
        nh = dstNow.hands[i]
        oh = out.hands[i]

        put(oh.pos, 0, sc(nh.pos[0], sh.pos[0], shp.pos[0], dhC.pos[0], dhN.pos[0], durHands))
        put(oh.pos, 1, sc(nh.pos[1], sh.pos[1], shp.pos[1], dhC.pos[1], dhN.pos[1], durHands))
        put(oh.pos, 2, sc(nh.pos[2], sh.pos[2], shp.pos[2], dhC.pos[2], dhN.pos[2], durHands))
        oh.swivel = sc(nh.swivel, sh.swivel, shp.swivel, dhC.swivel, dhN.swivel, durHands)
        oh.elbowCarry = lerp(default(sh.elbowCarry, 0), default(nh.elbowCarry, 0), uArm)
        oh.elbowSpread = lerp(default(sh.elbowSpread, 0), default(nh.elbowSpread, 0), uArm)
        shLocked = bool(truthy(sh.quat) and default(sh.hold, 1) >= 0.95)
        nhLocked = bool(truthy(nh.quat) and default(nh.hold, 1) >= 0.95)
        if shLocked and not truthy(nh.quat):
            oh.roll = nh.roll or 0
        elif not truthy(sh.quat) and nhLocked:
            oh.roll = sh.roll or 0
        else:
            oh.roll = an(nh.roll, sh.roll, shp.roll, dhC.roll, dhN.roll, durHands)
        oh.shape = blendHandShape(sh.shape, nh.shape, uArm)

        # Axis-angle quaternion inertialization (`evalQuatInertialize`)
        if truthy(sh.quat) and truthy(dhC.quat) and truthy(nh.quat):
            quatAngularVelocity(shp.quat if truthy(shp.quat) else sh.quat, sh.quat, dt, wSrc)
            quatAngularVelocity(dhC.quat, dhN.quat if truthy(dhN.quat) else dhC.quat, dt, wDst)
            evalQuatInertialize(sh.quat, wSrc, dhC.quat, wDst, nh.quat, durHands, elapsed, qOutObj)
            qBuf = out._pool.handQuat[i] if out._pool else [0, 0, 0, 1]
            qBuf[0] = qOutObj.x
            qBuf[1] = qOutObj.y
            qBuf[2] = qOutObj.z
            qBuf[3] = qOutObj.w
            oh.quat = normQuatArray(qBuf, qBuf)
            oh.hold = clamp(sc(default(nh.hold, 1), default(sh.hold, 1), default(shp.hold, 1), default(dhC.hold, 1),
                default(dhN.hold, 1), durHands), 0, 1)
        elif truthy(sh.quat) and not truthy(nh.quat):
            qBuf = out._pool.handQuat[i] if out._pool else [0, 0, 0, 1]
            oh.quat = normQuatArray(sh.quat, qBuf)
            oh.hold = clamp(default(sh.hold, 1) * (1 - uArm), 0, 1)
        elif not truthy(sh.quat) and truthy(nh.quat):
            qBuf = out._pool.handQuat[i] if out._pool else [0, 0, 0, 1]
            oh.quat = normQuatArray(nh.quat, qBuf)
            oh.hold = clamp(default(nh.hold, 1) * uArm, 0, 1)
        else:
            oh.quat = None
            oh.hold = 0

        # Fix 2: Smooth one-sided hand.floor fade (clear hanging vertical before engaging floor constraint)
        aF = sh.floor
        bF = nh.floor
        if nil(aF) and nil(bF):
            oh.floor = None
        elif not nil(aF) and not nil(bF):
            oh.floor = sc(bF, aF, default(shp.floor, aF), default(dhC.floor, bF), default(dhN.floor, bF), durHands)
        elif nil(aF) and not nil(bF):
            oh.floor = None if uArm < 0.35 else lerp(bF - 0.25 * s, bF, clamp((uArm - 0.35) / 0.65, 0, 1))
        else:
            oh.floor = None if uArm > 0.65 else lerp(aF, aF - 0.25 * s, clamp(uArm / 0.65, 0, 1))

        if sameGripBinding(sh.grip, nh.grip):
            oh.grip = nh.grip
            activeGrips.append(nh.grip)
        elif nh.grip and uArm >= 0.98:
            oh.grip = nh.grip
            activeGrips.append(nh.grip)
        else:
            oh.grip = None

    # Optional body-aware clearance mid-key during inertialization (no-op when direct path is clean)
    if get(opts.clearancePlan, "active"):
        applyClearanceToHands(out, srcCut, dstNow, uArm, opts.clearancePlan, s)

    out.wristLocked = bool(srcCut.wristLocked and dstNow.wristLocked and len(activeGrips) > 0)
    out.gripTargets = activeGrips if len(activeGrips) > 0 else None
    return out

# ── Automatic Crossed-Leg Uncross & Cross Engine ─────────────────────────────
_ucQ0 = T.Quaternion()
_ucQ1 = T.Quaternion()
_ucUp = T.Vector3(0, 1, 0)
_ucPt = T.Vector3()

def clampFreeFootAboveFloor(figure, pose, floorY=None):
    """Prevents any free/hanging shoe (pointed toe or heel corner) from dipping below `floorY`
    during seated leg crossing or uncrossing. Pure CPU, zero allocations.
    """
    if not get(pose, "feet"):
        return pose
    s = max(0.1, default(get(get(figure, "dims"), "scale"), 1.0))
    fy = default(get(pose.root, "y") if nil(floorY) else floorY, 0)
    minClear = fy + 0.005 * s
    for i in range(2):
        f = at(pose.feet, i)
        if not f or f.planted and not truthy(f.anklePos):
            continue
        if not truthy(f.anklePos) or not truthy(f.quat):
            if f.pos[1] < minClear:
                put(f.pos, 1, minClear)
            continue
        _ucQ0.set(f.quat[0], f.quat[1], f.quat[2], f.quat[3]).normalize()
        minY = math.inf
        # Check sole heel, ball, and toe tip in stage coordinates
        for zLocal in [-RIG.heel * s, RIG.ball * s, RIG.toe * s]:
            _ucPt.set(0, -RIG.ankleY * s, zLocal).applyQuaternion(_ucQ0)
            y = f.anklePos[1] + _ucPt.y
            if y < minY:
                minY = y
        if minY < minClear:
            lift = minClear - minY
            f.anklePos[1] += lift
            f.pos[1] += lift
            if truthy(f.knee):
                f.knee[1] += lift * 0.45
    return pose

def poseToRigLeg(figure, pose, i, hipsRig):
    """Converts a stage pose's foot `i` into a rig-space leg record matching `sitting_legs.js`."""
    s = max(0.1, figure.dims.scale)
    invS = 1 / s
    side = 1 if i else -1
    hip = hipOf(hipsRig, side)
    f = pose.feet[i]
    rYaw = pose.root.yaw or 0
    if f.planted and not truthy(f.anklePos) and not truthy(f.knee):
        loc = rootToLocal(pose.root, f.pos, [0, 0, 0])
        leg = buildFootLeg(hip, side, Obj(x=loc[0] * invS, y=loc[1] * invS, z=loc[2] * invS,
            yaw=wrapAngle((f.yaw or 0) - rYaw) * RAD2DEG, lift=(f.pitch or 0) * RAD2DEG, knee=6))
        leg.supportY = loc[1] * invS
        return leg
    lj = legJoints(figure, pose, i)
    locLeg = Obj(hip=[v * invS for v in rootToLocal(pose.root, lj.hip, [0, 0, 0])],
        knee=[v * invS for v in rootToLocal(pose.root, lj.knee, [0, 0, 0])], ankle=[v * invS
        for v in rootToLocal(pose.root, lj.ankle, [0, 0, 0])])
    ang = legAnglesOf(locLeg, None, side)
    freeLeg = buildFreeLeg(hip, side, merge(ang, point=23))
    if truthy(f.quat):
        freeLeg.quat.fromArray(f.quat).premultiply(_ucQ0.setFromAxisAngle(_ucUp, -rYaw)).normalize()
    return freeLeg

def writeRigLegToFoot(foot, leg, root, s):
    """Converts a rig-space leg back into stage-space `pose.feet[i]`."""
    rYaw = root.yaw or 0
    if leg.planted:
        localToRoot(root, leg.pos[0] * s, leg.pos[1] * s, leg.pos[2] * s, foot.pos)
        foot.yaw = rYaw + (leg.yaw or 0)
        foot.pitch = leg.pitch or 0
        foot.toeBend = leg.toeBend or 0
        foot.planted = True
        foot.rocker = 2
        foot.anklePos = None
        foot.knee = None
        foot.quat = None
    else:
        aStage = localToRoot(root, leg.ankle[0] * s, leg.ankle[1] * s, leg.ankle[2] * s, [0, 0, 0])
        kStage = localToRoot(root, leg.knee[0] * s, leg.knee[1] * s, leg.knee[2] * s, [0, 0, 0])
        put(foot.pos, 0, aStage[0])
        put(foot.pos, 1, max((root.y if truthy(root.y) else 0) + 0.002, aStage[1] - RIG.ankleY * s))
        put(foot.pos, 2, aStage[2])
        foot.anklePos = aStage
        foot.knee = kStage
        _ucQ0.setFromAxisAngle(_ucUp, rYaw).multiply(leg.quat).normalize()
        foot.quat = [_ucQ0.x, _ucQ0.y, _ucQ0.z, _ucQ0.w]
        foot.yaw = rYaw + (leg.yaw or 0)
        foot.pitch = leg.pitch or 0
        foot.toeBend = 0
        foot.planted = False
        foot.rocker = 0

def evalRawLegPairCost(figure, legs):
    """Evaluates pairwise shin/thigh/shoe clearance between two rig-space legs (pure math fallback)."""
    fill = 0.94 + 0.06 * default(figure.build, 1)
    legCut = "natural" if figure.proportions == "natural" else None
    rThigh = legRadiusAt(0.45, fill, legCut)
    rShin = legRadiusAt(1.45, fill, legCut)
    dThigh = math.sqrt(max(0, distSegmentSegmentSq(legs[0].hip[0], legs[0].hip[1], legs[0].hip[2], legs[0].knee[0],
        legs[0].knee[1], legs[0].knee[2], legs[1].hip[0], legs[1].hip[1], legs[1].hip[2], legs[1].knee[0],
        legs[1].knee[1], legs[1].knee[2])))
    dShin = math.sqrt(max(0, distSegmentSegmentSq(legs[0].knee[0], legs[0].knee[1], legs[0].knee[2], legs[0].ankle[0],
        legs[0].ankle[1], legs[0].ankle[2], legs[1].knee[0], legs[1].knee[1], legs[1].knee[2], legs[1].ankle[0],
        legs[1].ankle[1], legs[1].ankle[2])))
    dCross0 = math.sqrt(max(0, distSegmentSegmentSq(legs[0].knee[0], legs[0].knee[1], legs[0].knee[2], legs[0].ankle[0],
        legs[0].ankle[1], legs[0].ankle[2], legs[1].hip[0], legs[1].hip[1], legs[1].hip[2], legs[1].knee[0],
        legs[1].knee[1], legs[1].knee[2])))
    dCross1 = math.sqrt(max(0, distSegmentSegmentSq(legs[1].knee[0], legs[1].knee[1], legs[1].knee[2], legs[1].ankle[0],
        legs[1].ankle[1], legs[1].ankle[2], legs[0].hip[0], legs[0].hip[1], legs[0].hip[2], legs[0].knee[0],
        legs[0].knee[1], legs[0].knee[2])))
    penThigh = max(0, rThigh * 1.75 - dThigh)
    penShin = max(0, rShin * 2.15 - dShin)
    penCross = max(0, (rThigh + rShin) * 0.98 - min(dCross0, dCross1))
    floorPen = max(0, 0.088 - min(legs[0].ankle[1], legs[1].ankle[1]))
    return penThigh * 120 + penShin * 250 + penCross * 220 + floorPen * 300

def buildFeetDownMatchPose(figure, sitAnchor, seat, activeIdx):
    """Constructs a guaranteed-clean seated `feet_down` pose matching `sitAnchor`'s seat height,
    pelvis fore-aft depth, root transform, and `garmentLag` (both feet planted flat on floor).
    """
    s = max(0.1, figure.dims.scale)
    floorY = default(sitAnchor.root.y if nil(got := get(seat, "floorY")) else got, 0)
    seatY = sitAnchor.hips.dy - figure.dims.seatDrop + floorY if nil(got_2 := get(seat, "y")) else got_2
    seatHeightLocal = max(0.20 * s, seatY - floorY)
    stanceIdx = 1 - activeIdx
    stFoot = sitAnchor.feet[stanceIdx]
    stLoc = rootToLocal(sitAnchor.root, stFoot.pos, [0, 0, 0])
    footFwd = clamp(stLoc[2] if stFoot.planted and stLoc[2] > 0.16 * s else 0.34 * s, 0.24 * s, 0.44 * s)

    fd = figure.restPose(Obj(x=sitAnchor.root.x, y=floorY, z=sitAnchor.root.z, yaw=sitAnchor.root.yaw or 0),
        Obj(posture="seated", seatHeight=seatHeightLocal, footForward=footFwd))
    dzShift = (sitAnchor.hips.dz or 0) - (fd.hips.dz or 0)
    fd.hips.dy = sitAnchor.hips.dy
    fd.hips.dz = sitAnchor.hips.dz or 0
    fd.hips.dx = 0
    fd.hips.pitch = sitAnchor.hips.pitch or 0
    fd.hips.yaw = 0
    fd.hips.roll = 0
    fd.spine = Obj(pitch=get(sitAnchor.spine, "pitch") or 0, yaw=0, roll=0)
    fd.spineDistribution = materializeSpineDistribution(fd)
    fd.head = Obj(pitch=get(sitAnchor.head, "pitch") or 0, yaw=0, roll=0)

    # Keep stance foot near its planted location (nudged slightly outward if tucked past midline)
    stSide = 1 if stanceIdx else -1
    actSide = 1 if activeIdx else -1
    stX = stSide * max(0.105 * s, min(0.16 * s, stSide * stLoc[0])) if stFoot.planted else stSide * 0.115 * s
    actX = actSide * max(0.115 * s, abs(stX))
    localToRoot(fd.root, stX, 0, footFwd, fd.feet[stanceIdx].pos)
    localToRoot(fd.root, actX, 0, footFwd, fd.feet[activeIdx].pos)
    fd.feet[stanceIdx].yaw = (fd.root.yaw or 0) + stSide * 0.06
    fd.feet[activeIdx].yaw = (fd.root.yaw or 0) + actSide * 0.06
    for i in range(2):
        fd.feet[i].pitch = 0
        fd.feet[i].toeBend = 0
        fd.feet[i].planted = True
        fd.feet[i].rocker = 2
        fd.feet[i].anklePos = None
        fd.feet[i].knee = None
        fd.feet[i].quat = None

    # Carry hands forward/back with the pelvis dz shift so hands stay flush on the clothed lap
    if abs(dzShift) > 1e-4:
        yaw = fd.root.yaw or 0
        sn = math.sin(yaw)
        cs = math.cos(yaw)
        for i in range(2):
            fd.hands[i].pos[0] += sn * dzShift
            fd.hands[i].pos[2] += cs * dzShift

    # Preserve dynamic garmentLag so cloth never drops to zero during uncrossing
    fd.garmentLag = blendGarmentLag(sitAnchor.garmentLag, sitAnchor.garmentLag, 0)
    return fd

def planUncrossLegs(figure, poseA, poseB, seat=undefined, opts=undefined):
    """Plans a raised/widened clearance trajectory to uncross (`mode: 'uncross'`) or cross
    (`mode: 'cross'`) seated legs with zero shin-through-shin clip, zero shoe-through-seat
    clip, and smooth body-clear hand movement.
    """
    if seat is undefined:
        seat = None
    if opts is undefined:
        opts = Obj()
    s = max(0.1, figure.dims.scale)
    invS = 1 / s
    isCross = opts.mode == "cross"
    crossedPose = poseB if isCross else poseA
    flatPose = poseA if isCross else poseB

    # Identify which leg is crossed / elevated (0 = right, 1 = left)
    lj0 = legJoints(figure, crossedPose, 0)
    lj1 = legJoints(figure, crossedPose, 1)
    r = crossedPose.root if truthy(crossedPose.root) else Obj(x=0, y=0, z=0, yaw=0)
    f0Free = not crossedPose.feet[0].planted or bool(truthy(crossedPose.feet[0].anklePos))
    f1Free = not crossedPose.feet[1].planted or bool(truthy(crossedPose.feet[1].anklePos))
    activeIdx = 0
    if f0Free and not f1Free:
        activeIdx = 0
    elif f1Free and not f0Free:
        activeIdx = 1
    elif lj0.ankle[1] > lj1.ankle[1] + 0.015 * s:
        activeIdx = 0
    elif lj1.ankle[1] > lj0.ankle[1] + 0.015 * s:
        activeIdx = 1
    else:
        a0x = rootToLocal(r, lj0.ankle, [0, 0, 0])[0]
        a1x = rootToLocal(r, lj1.ankle, [0, 0, 0])[0]
        activeIdx = 0 if a0x > -a1x else 1

    targetFlat = flatPose or buildFeetDownMatchPose(figure, crossedPose, seat, activeIdx)
    startPose = targetFlat if isCross else crossedPose
    endPose = crossedPose if isCross else targetFlat

    def hipsRigOf(p):
        return Obj(dx=(p.hips.dx or 0) * invS, dy=(p.hips.dy or 0) * invS, dz=(p.hips.dz or 0) * invS,
            pitch=p.hips.pitch or 0, yaw=p.hips.yaw or 0, roll=p.hips.roll or 0)

    hipsA = hipsRigOf(startPose)
    hipsB = hipsRigOf(endPose)
    legsA = [poseToRigLeg(figure, startPose, 0, hipsA), poseToRigLeg(figure, startPose, 1, hipsA)]
    legsB = [poseToRigLeg(figure, endPose, 0, hipsB), poseToRigLeg(figure, endPose, 1, hipsB)]
    angA = [legAnglesOf(legsA[0], None, -1), legAnglesOf(legsA[1], None, 1)]
    angB = [legAnglesOf(legsB[0], None, -1), legAnglesOf(legsB[1], None, 1)]
    qA = [legsA[0].quat.clone(), legsA[1].quat.clone()]
    qB = [legsB[0].quat.clone(), legsB[1].quat.clone()]

    stanceIdx = 1 - activeIdx
    stDist = math.hypot(legsA[stanceIdx].pos[0] - legsB[stanceIdx].pos[0], legsA[stanceIdx].pos[2]
        - legsB[stanceIdx].pos[2]) if legsA[stanceIdx].planted and legsB[stanceIdx].planted else 0
    stanceLift = min(0.032, 0.012 + stDist * 0.22) if stDist > 0.008 else 0

    normSeat = None
    if seat and (seat.piece or not nil(seat.top) or not nil(seat.y)):
        try:
            normSeat = normalizeSeat(figure, seat.piece or Obj(x=r.x if nil(seat.x) else seat.x,
                y=default(r.y if nil(seat.floorY) else seat.floorY, 0), z=r.z if nil(seat.z) else seat.z,
                yaw=default(r.yaw if nil(seat.yaw) else seat.yaw, 0), top=default(seat.y,
                0.45 * s) - default(r.y if nil(seat.floorY) else seat.floorY, 0), width=default(seat.width, 0.48),
                depth=default(seat.depth, 0.46)))
        except Error:
            normSeat = None

    def evalHipsAt(u):
        wp = win5(u, 0.14, 0.86)
        actSign = 1 if activeIdx else -1
        cw = bell5(u, 0.08, 0.44, 0.90)
        return Obj(dx=lerp(hipsA.dx, hipsB.dx, wp) - actSign * 0.006 * cw, dy=lerp(hipsA.dy, hipsB.dy,
            wp) + 0.0025 * bell5(u, 0.12, 0.48, 0.88), dz=lerp(hipsA.dz, hipsB.dz, wp), pitch=lerp(hipsA.pitch,
            hipsB.pitch, wp), yaw=lerpAngle(hipsA.yaw, hipsB.yaw, wp), roll=lerp(hipsA.roll, hipsB.roll,
            wp) + actSign * 0.014 * cw)

    isLongCoat = effectiveHemOf(figure) < -0.30 and not hasApronOf(figure)

    def evalLegsWithKey(hips, u, key):
        out = [None, None]
        actSign = 1 if activeIdx else -1
        stSign = 1 if stanceIdx else -1

        # 1. Stance leg
        stHip = hipOf(hips, stSign)
        if legsA[stanceIdx].planted and legsB[stanceIdx].planted:
            st0, st1 = take([0.06, 0.38] if isCross else [0.56, 0.88], 2)
            w = win5(u, st0, st1)
            lift = stanceLift * bell5(u, st0, 0.5 * (st0 + st1), st1) if stanceLift > 1e-4 else 0
            la = legsA[stanceIdx]
            lb = legsB[stanceIdx]
            leg = buildFootLeg(stHip, stSign, Obj(x=lerp(la.pos[0], lb.pos[0], w), y=lerp(la.pos[1], lb.pos[1],
                w) + lift, z=lerp(la.pos[2], lb.pos[2], w), yaw=lerpAngle(la.yaw, lb.yaw, w) * RAD2DEG,
                lift=lerp(la.pitch, lb.pitch, w) * RAD2DEG, knee=lerp(default(la.kneeDeg, 6), default(lb.kneeDeg, 6),
                w)))
            leg.planted = lift <= 0.0006
            put(out, stanceIdx, leg)
        else:
            w = win5(u, 0.14, 0.86)
            put(out, stanceIdx, buildFreeLeg(stHip, stSign, Obj(out=lerp(angA[stanceIdx].out, angB[stanceIdx].out, w),
                up=lerp(angA[stanceIdx].up, angB[stanceIdx].up, w), bend=lerp(angA[stanceIdx].bend,
                angB[stanceIdx].bend, w), turn=lerp(angA[stanceIdx].turn, angB[stanceIdx].turn, w), point=23)))

        # 2. Active leg: raised & widened clearance mid-key over the stance thigh/shin
        actHip = hipOf(hips, actSign)
        l0, l1 = take([0.16, 0.86] if isCross else [0.14, 0.84], 2)
        if u <= l0 and legsA[activeIdx].planted:
            la = legsA[activeIdx]
            put(out, activeIdx, buildFootLeg(actHip, actSign, Obj(x=la.pos[0], y=la.pos[1], z=la.pos[2],
                yaw=la.yaw * RAD2DEG, lift=la.pitch * RAD2DEG, knee=default(la.kneeDeg, 6))))
        elif u >= l1 and legsB[activeIdx].planted:
            lb = legsB[activeIdx]
            put(out, activeIdx, buildFootLeg(actHip, actSign, Obj(x=lb.pos[0], y=lb.pos[1], z=lb.pos[2],
                yaw=lb.yaw * RAD2DEG, lift=lb.pitch * RAD2DEG, knee=default(lb.kneeDeg, 6))))
        else:
            aA = angA[activeIdx]
            aB = angB[activeIdx]
            v = clamp(div(u - l0, l1 - l0), 0, 1)
            wUp = win5(v, 0.00, 0.48) if isCross else win5(v, 0.52, 1.00)
            wOut = win5(v, 0.22, 0.74) if isCross else win5(v, 0.24, 0.76)
            wBend = win5(v, 0.02, 0.70) if isCross else win5(v, 0.28, 0.96)
            wTurn = win5(v, 0.14, 0.80) if isCross else win5(v, 0.20, 0.86)
            bumpPeak = 0.48 if isCross else 0.42
            bump = bell5(v, 0.0, bumpPeak, 1.0)
            outBump = bell5(v, 0.0 if isCross else 0.20, 0.28 if isCross else 0.64, 0.68 if isCross else 1.0)

            maxUpDeg = min(28, max(aA.up, aB.up) + 14) if isLongCoat else min(36, max(aA.up, aB.up) + 20)
            curOut = clamp(lerp(aA.out, aB.out, wOut) + key.swingOut * outBump, -25, 56)
            curUp = clamp(lerp(aA.up, aB.up, wUp) + key.liftUp * bump, -38, maxUpDeg)
            minBendDeg = 64 if isLongCoat else 8
            curBend = clamp(lerp(aA.bend, aB.bend, wBend) + key.bendBump * bump, minBendDeg, 128)
            curTurn = clamp(lerp(aA.turn, aB.turn, wTurn), -84, 84)
            freeLeg = buildFreeLeg(actHip, actSign, Obj(out=curOut, up=curUp, bend=curBend, turn=curTurn, point=14))

            # Level the descending foot earlier so the pointed shoe tip clears y = 0 cleanly
            wIn = win5(v, 0.0, 0.24)
            wOutQ = win5(v, 0.38, 0.84) if legsB[activeIdx].planted else win5(v, 0.72, 1.0)
            _ucQ1.copy(qA[activeIdx]).slerp(freeLeg.quat, wIn).slerp(qB[activeIdx], wOutQ)
            freeLeg.quat.copy(_ucQ1)
            freeLeg.planted = False
            # Keep hanging ankle safely above floor while foot is angled so toe tip never dips below y = 0
            minAnkleY = lerp(0.125, RIG.ankleY + 0.004, win5(v, 0.55, 1.0)) if legsB[activeIdx].planted else 0.125
            if freeLeg.ankle[1] < minAnkleY:
                freeLeg.ankle[1] = minAnkleY
            put(out, activeIdx, freeLeg)
        return out

    # Search raised/widened leg clearance keys
    legCandidates = [Obj(liftUp=10, swingOut=12, bendBump=-8), Obj(liftUp=14, swingOut=16, bendBump=-12), Obj(liftUp=18,
        swingOut=20, bendBump=-14), Obj(liftUp=22, swingOut=24, bendBump=-16), Obj(liftUp=16, swingOut=24, bendBump=-4),
        Obj(liftUp=22, swingOut=28, bendBump=-8)]
    checkU = [0.20, 0.32, 0.44, 0.56, 0.68, 0.80]
    bestKey = legCandidates[1]
    bestCost = math.inf
    for ci in range(len(legCandidates)):
        k = legCandidates[ci]
        tot = ci * 0.08
        mx = 0
        for ui in range(len(checkU)):
            u = checkU[ui]
            h = evalHipsAt(u)
            ls = evalLegsWithKey(h, u, k)
            c = evaluateTransitionClearance(figure, ls, h, normSeat).cost if normSeat else evalRawLegPairCost(figure,
                ls)
            tot += c
            if c > mx:
                mx = c
        if tot < bestCost:
            bestCost = tot
            bestKey = k
        if mx < 1e-4:
            break

    def evalBaseWithoutHands(u, outBuf=None, *_):
        out = outBuf or createPoseBuffer()
        uc = clamp(u, 0, 1)
        if uc <= 0:
            return clonePoseInto(out, startPose)
        if uc >= 1:
            return clonePoseInto(out, endPose)

        w = minJerk(uc)
        out.root.x = lerp(startPose.root.x if truthy(startPose.root.x) else 0, endPose.root.x if truthy(endPose.root.x)
            else 0, w)
        out.root.y = lerp(startPose.root.y if truthy(startPose.root.y) else 0, endPose.root.y if truthy(endPose.root.y)
            else 0, w)
        out.root.z = lerp(startPose.root.z if truthy(startPose.root.z) else 0, endPose.root.z if truthy(endPose.root.z)
            else 0, w)
        out.root.yaw = lerpAngle(startPose.root.yaw or 0, endPose.root.yaw or 0, w)

        h = evalHipsAt(uc)
        out.hips.dx = h.dx * s
        out.hips.dy = h.dy * s
        out.hips.dz = h.dz * s
        out.hips.pitch = h.pitch
        out.hips.yaw = h.yaw
        out.hips.roll = h.roll

        legs = evalLegsWithKey(h, uc, bestKey)
        writeRigLegToFoot(out.feet[0], legs[0], out.root, s)
        writeRigLegToFoot(out.feet[1], legs[1], out.root, s)

        dA = materializeSpineDistribution(startPose)
        dB = materializeSpineDistribution(endPose)
        out.spine.pitch = lerpAngle(get(startPose.spine, "pitch") or 0, get(endPose.spine, "pitch") or 0, w)
        out.spine.yaw = lerpAngle(get(startPose.spine, "yaw") or 0, get(endPose.spine, "yaw") or 0, w)
        out.spine.roll = lerpAngle(get(startPose.spine, "roll") or 0, get(endPose.spine, "roll") or 0, w)
        sd = out._pool.spineDistribution if out._pool else Obj(lumbar=Obj(pitch=0, yaw=0, roll=0), thoracic=Obj(pitch=0,
            yaw=0, roll=0), cervical=Obj(pitch=0, yaw=0, roll=0))
        for seg in ["lumbar", "thoracic", "cervical"]:
            sd[seg].pitch = lerpAngle(dA[seg].pitch, dB[seg].pitch, w)
            sd[seg].yaw = lerpAngle(dA[seg].yaw, dB[seg].yaw, w)
            sd[seg].roll = lerpAngle(dA[seg].roll, dB[seg].roll, w)
        out.spineDistribution = sd

        out.head.pitch = lerpAngle(get(startPose.head, "pitch") or 0, get(endPose.head, "pitch") or 0, w)
        out.head.yaw = lerpAngle(get(startPose.head, "yaw") or 0, get(endPose.head, "yaw") or 0, w)
        out.head.roll = lerpAngle(get(startPose.head, "roll") or 0, get(endPose.head, "roll") or 0, w)
        out.chestLift = lerp(startPose.chestLift or 0, endPose.chestLift or 0, w)
        out.shoulderBreath = lerp(startPose.shoulderBreath or 0, endPose.shoulderBreath or 0, w)
        out.shoulders = None

        # Hands: clean base linear interpolation so `planBodyClearanceKey` computes exact clearance over the moving legs
        uH = minJerk(uc)
        yaw = out.root.yaw or 0
        cs = math.cos(yaw)
        sn = math.sin(yaw)
        for i in range(2):
            ha = startPose.hands[i]
            hb = endPose.hands[i]
            dh = out.hands[i]
            lA = rootToLocal(startPose.root, ha.pos, [0, 0, 0])
            lB = rootToLocal(endPose.root, hb.pos, [0, 0, 0])
            lx = lerp(lA[0], lB[0], uH)
            ly = lerp(lA[1], lB[1], uH)
            lz = lerp(lA[2], lB[2], uH)
            put(dh.pos, 0, out.root.x + lx * cs + lz * sn)
            put(dh.pos, 1, out.root.y + ly)
            put(dh.pos, 2, out.root.z - lx * sn + lz * cs)
            aLocked = bool(truthy(ha.quat) and default(ha.hold, 1) >= 0.95)
            bLocked = bool(truthy(hb.quat) and default(hb.hold, 1) >= 0.95)
            if truthy(ha.quat) and truthy(hb.quat):
                qBuf = out._pool.handQuat[i] if out._pool else [0, 0, 0, 1]
                dh.quat = slerpQuatArray(ha.quat, hb.quat, uH, qBuf)
                dh.hold = lerp(default(ha.hold, 1), default(hb.hold, 1), uH)
            elif truthy(ha.quat):
                qBuf = out._pool.handQuat[i] if out._pool else [0, 0, 0, 1]
                dh.quat = normQuatArray(ha.quat, qBuf)
                dh.hold = default(ha.hold, 1) * (1 - uH)
            elif truthy(hb.quat):
                qBuf = out._pool.handQuat[i] if out._pool else [0, 0, 0, 1]
                dh.quat = normQuatArray(hb.quat, qBuf)
                dh.hold = default(hb.hold, 1) * uH
            else:
                dh.quat = None
                dh.hold = 0
            dh.swivel = lerp(default(ha.swivel, 0), default(hb.swivel, 0), uH)
            dh.elbowCarry = lerp(default(ha.elbowCarry, 0), default(hb.elbowCarry, 0), uH)
            dh.elbowSpread = lerp(default(ha.elbowSpread, 0), default(hb.elbowSpread, 0), uH)
            dh.roll = hb.roll or 0 if aLocked and not truthy(hb.quat) else ha.roll or 0 if not truthy(ha.quat) and bLocked else lerpAngle(ha.roll
                or 0, hb.roll or 0, uH)
            dh.floor = None
            dh.shape = blendHandShape(ha.shape, hb.shape, uH)
            dh.softZone = None
            dh.grip = None

        out.garmentLag = blendGarmentLag(startPose.garmentLag, endPose.garmentLag, w,
            out._pool.garmentLag if out._pool else None)
        out.gripTargets = None
        out.wristLocked = False
        return out

    # Run exact body-aware arm clearance over the uncrossing trajectory so hands/forearms NEVER clip rising knees/shins!
    probeBuf = createPoseBuffer()
    def evalBasePose(u=undefined, *_):
        evalBaseWithoutHands(u, probeBuf)
        clampFreeFootAboveFloor(figure, probeBuf, default(get(startPose.root, "y"), 0))
        return probeBuf
    handClearance = planBodyClearanceKey(figure, startPose, endPose, Obj(evalBasePose=evalBasePose, stagger=False,
        seatedLegSweep=True, noCache=True))

    return Obj(figure=figure, mode="cross" if isCross else "uncross", activeIdx=activeIdx, startPose=startPose,
        endPose=endPose, feetDownPose=targetFlat, legKey=bestKey, handClearance=handClearance,
        evalBaseWithoutHands=evalBaseWithoutHands, scale=s)

def evalUncrossLegsPose(plan, u, out=None):
    """Evaluates a planned crossed-leg uncross / cross trajectory at progress `u in [0, 1]`."""
    uc = clamp(u, 0, 1)
    dst = out or createPoseBuffer()
    if uc <= 0:
        return clonePoseInto(dst, plan.startPose)
    if uc >= 1:
        return clonePoseInto(dst, plan.endPose)
    plan.evalBaseWithoutHands(uc, dst)
    clampFreeFootAboveFloor(plan.figure, dst, default(get(plan.startPose.root, "y"), 0))
    if get(plan.handClearance, "active"):
        applyClearanceToHands(dst, plan.startPose, plan.endPose, uc, plan.handClearance, plan.scale)
    return dst

# ── Staggered Low-Work Transition Engine (`crouch` / `kneel` <-> Upright) ────
def evalLowWorkTransitionPose(figure, poseA, poseB, u, opts=undefined):
    """Biomechanically staged transition for `crouch` / `kneel` <-> upright and `crouch` <-> `kneel`:
    - Descending (`upright -> crouch/kneel`): steps feet cleanly into the staggered stance FIRST
      while pelvis stays upright, THEN lowers pelvis with smooth rear heel lift (`pitch === toeBend`,
      pivoting cleanly about the ball so toes stay strictly on `y = 0`) and body-clear arms!
    - Ascending (`crouch/kneel -> upright`): lifts pelvis & rear knee smoothly FIRST while lowering
      the rear heel flat onto `y = 0` with arms widening clear of thighs, THEN steps feet aligned
      via `stance_transfer` and finishes body-clear arm placement!
    - Shift (`crouch <-> kneel`): rises through a gentle mid-height clearance key while repositioning
      feet cleanly without dragging the flexed knee or toes along the floor.
    """
    if opts is undefined:
        opts = Obj()
    out = opts.out or createPoseBuffer()
    uc = clamp(u, 0, 1)
    if uc <= 0:
        return clonePoseInto(out, poseA)
    if uc >= 1:
        return clonePoseInto(out, poseB)

    s = max(0.1, default(get(get(figure, "dims"), "scale") if nil(opts.scale) else opts.scale, 1.0))
    dyA = get(poseA.hips, "dy") or 0.9 * s
    dyB = get(poseB.hips, "dy") or 0.9 * s
    isDescend = dyA - dyB > 0.14 * s
    isAscend = dyB - dyA > 0.14 * s
    ballZ = RIG.ball * s

    # Build flat-foot version of a staggered low-work foot with exact C0 position match at the step/rock boundary
    def flattenFootAtBall(f):
        return Obj(pos=[f.pos[0], f.pos[1], f.pos[2]], yaw=f.yaw or 0, pitch=0, toeBend=0, planted=True, rocker=2,
            anklePos=None)

    # Write a foot rocking smoothly between flat (pitch = 0) and lifted-heel (pitch = toeBend = targetPitch) around ball
    def writeRockingFoot(dst, srcFoot, rockU):
        yaw = srcFoot.yaw or 0
        p = (srcFoot.pitch or 0) * rockU
        tb = (srcFoot.toeBend or 0) * rockU
        put(dst.pos, 0, srcFoot.pos[0])
        put(dst.pos, 1, srcFoot.pos[1])
        put(dst.pos, 2, srcFoot.pos[2])
        dst.yaw = yaw
        dst.pitch = p
        dst.toeBend = max(tb, p if p > 0 else 0)
        dst.planted = True
        dst.rocker = 3 if p > 0.02 else 2
        dst.anklePos = None

    def evalCore(uVal, dstBuf):
        dst = dstBuf or createPoseBuffer()
        # Smooth overlapping curves prevent leg reach-ceiling snaps & keep PELVIS_VERTICAL_ACCEL <= 6 m/s^2
        wRoot = win5(uVal, 0.04, 0.90) if isDescend else win5(uVal, 0.10, 0.96) if isAscend else minJerk(uVal)
        wDrop = win5(uVal, 0.02, 0.98) if isDescend else win5(uVal, 0.02, 0.98) if isAscend else minJerk(uVal)
        wHand = minJerk(uVal)

        dst.root.x = lerp(poseA.root.x if truthy(poseA.root.x) else 0, poseB.root.x if truthy(poseB.root.x) else 0,
            wRoot)
        dst.root.y = lerp(poseA.root.y if truthy(poseA.root.y) else 0, poseB.root.y if truthy(poseB.root.y) else 0,
            wRoot)
        dst.root.z = lerp(poseA.root.z if truthy(poseA.root.z) else 0, poseB.root.z if truthy(poseB.root.z) else 0,
            wRoot)
        dst.root.yaw = lerpAngle(poseA.root.yaw or 0, poseB.root.yaw or 0, wRoot)

        dxShift = 0
        stanceDip = 0
        if isDescend:
            flatB = [flattenFootAtBall(poseB.feet[0]), flattenFootAtBall(poseB.feet[1])]
            if uVal <= 0.48:
                uStep = clamp(uVal / 0.48, 0, 1)
                dxShift = solveTransitionFeet(dst.feet, poseA.feet, flatB, poseA.hips, uStep, merge(opts,
                    duration=max(0.70, default(opts.duration, 1.95) * 0.48), footStrategy="stance_transfer"),
                    s) * bell5(uStep, 0, 0.5, 1)
            else:
                rockU = win5(uVal, 0.48, 0.98)
                writeRockingFoot(dst.feet[0], poseB.feet[0], rockU)
                writeRockingFoot(dst.feet[1], poseB.feet[1], rockU)
            # Gentle knee-softening dip keeps pelvis strictly below leg-reach ceiling during wide kneel stance
            stanceDip = -0.075 * s * bell5(uVal, 0.0, 0.50, 1.0)
        elif isAscend:
            flatA = [flattenFootAtBall(poseA.feet[0]), flattenFootAtBall(poseA.feet[1])]
            if uVal <= 0.52:
                rockU = 1 - win5(uVal, 0.02, 0.50)
                writeRockingFoot(dst.feet[0], poseA.feet[0], rockU)
                writeRockingFoot(dst.feet[1], poseA.feet[1], rockU)
            else:
                uStep = clamp((uVal - 0.52) / 0.48, 0, 1)
                dxShift = solveTransitionFeet(dst.feet, flatA, poseB.feet, poseA.hips, uStep, merge(opts,
                    duration=max(0.75, default(opts.duration, 2.15) * 0.48), footStrategy="stance_transfer"),
                    s) * bell5(uStep, 0, 0.5, 1)
            stanceDip = -0.075 * s * bell5(uVal, 0.0, 0.50, 1.0)
        else:
            # Crouch <-> kneel: raise gently while smoothly shifting feet
            flatA = [flattenFootAtBall(poseA.feet[0]), flattenFootAtBall(poseA.feet[1])]
            flatB = [flattenFootAtBall(poseB.feet[0]), flattenFootAtBall(poseB.feet[1])]
            if uVal < 0.24:
                rockU = 1 - win5(uVal, 0.0, 0.24)
                writeRockingFoot(dst.feet[0], poseA.feet[0], rockU)
                writeRockingFoot(dst.feet[1], poseA.feet[1], rockU)
            elif uVal <= 0.76:
                uStep = clamp((uVal - 0.24) / 0.52, 0, 1)
                dxShift = solveTransitionFeet(dst.feet, flatA, flatB, poseA.hips, uStep, merge(opts, duration=max(0.70,
                    default(opts.duration, 1.85) * 0.52), footStrategy="stance_transfer"), s) * bell5(uStep, 0, 0.5, 1)
            else:
                rockU = win5(uVal, 0.76, 1.0)
                writeRockingFoot(dst.feet[0], poseB.feet[0], rockU)
                writeRockingFoot(dst.feet[1], poseB.feet[1], rockU)

        # Hips (gentle mid-height clearance bump during crouch <-> kneel shift)
        shiftLift = 0.14 * s * bell5(uVal, 0.0, 0.50, 1.0) if not isDescend and not isAscend else 0
        dst.hips.dx = lerp(poseA.hips.dx or 0, poseB.hips.dx or 0, wDrop) + dxShift
        dst.hips.dy = lerp(dyA, dyB, wDrop) + shiftLift + stanceDip
        dst.hips.dz = lerp(poseA.hips.dz or 0, poseB.hips.dz or 0, wDrop)
        dst.hips.pitch = lerpAngle(poseA.hips.pitch or 0, poseB.hips.pitch or 0, wDrop)
        dst.hips.yaw = lerpAngle(poseA.hips.yaw or 0, poseB.hips.yaw or 0, wDrop)
        dst.hips.roll = lerpAngle(poseA.hips.roll or 0, poseB.hips.roll or 0, wDrop)

        if not opts.skipPelvisClamp:
            applyPelvisReachCeiling(dst, s, figure, uVal)

        # Spine + materialized 3-bone spineDistribution
        dA = materializeSpineDistribution(poseA)
        dB = materializeSpineDistribution(poseB)
        dst.spine.pitch = lerpAngle(get(poseA.spine, "pitch") or 0, get(poseB.spine, "pitch") or 0, wDrop)
        dst.spine.yaw = lerpAngle(get(poseA.spine, "yaw") or 0, get(poseB.spine, "yaw") or 0, wDrop)
        dst.spine.roll = lerpAngle(get(poseA.spine, "roll") or 0, get(poseB.spine, "roll") or 0, wDrop)
        sd = dst._pool.spineDistribution if dst._pool else Obj(lumbar=Obj(pitch=0, yaw=0, roll=0), thoracic=Obj(pitch=0,
            yaw=0, roll=0), cervical=Obj(pitch=0, yaw=0, roll=0))
        for seg in ["lumbar", "thoracic", "cervical"]:
            sd[seg].pitch = lerpAngle(dA[seg].pitch, dB[seg].pitch, wDrop)
            sd[seg].yaw = lerpAngle(dA[seg].yaw, dB[seg].yaw, wDrop)
            sd[seg].roll = lerpAngle(dA[seg].roll, dB[seg].roll, wDrop)
        dst.spineDistribution = sd

        dst.head.pitch = lerpAngle(get(poseA.head, "pitch") or 0, get(poseB.head, "pitch") or 0, wRoot)
        dst.head.yaw = lerpAngle(get(poseA.head, "yaw") or 0, get(poseB.head, "yaw") or 0, wRoot)
        dst.head.roll = lerpAngle(get(poseA.head, "roll") or 0, get(poseB.head, "roll") or 0, wRoot)
        dst.chestLift = lerp(poseA.chestLift or 0, poseB.chestLift or 0, wDrop)
        dst.shoulderBreath = lerp(poseA.shoulderBreath or 0, poseB.shoulderBreath or 0, wDrop)
        dst.shoulders = None

        # Preserve dynamic clothSwing across low-work descent / rise
        dst.garmentLag = blendGarmentLag(poseA.garmentLag, poseB.garmentLag, wDrop,
            dst._pool.garmentLag if dst._pool else None)

        # Hands: base root-local blend (augmented by body-aware clearance mid-key below)
        for i in range(2):
            ha = poseA.hands[i]
            hb = poseB.hands[i]
            dh = dst.hands[i]
            lA = rootToLocal(poseA.root, ha.pos, [0, 0, 0])
            lB = rootToLocal(poseB.root, hb.pos, [0, 0, 0])
            localToRoot(dst.root, lerp(lA[0], lB[0], wHand), lerp(lA[1], lB[1], wHand), lerp(lA[2], lB[2], wHand),
                dh.pos)

            aLocked = bool(truthy(ha.quat) and default(ha.hold, 1) >= 0.95)
            bLocked = bool(truthy(hb.quat) and default(hb.hold, 1) >= 0.95)
            if truthy(ha.quat) and truthy(hb.quat):
                qBuf = dst._pool.handQuat[i] if dst._pool else [0, 0, 0, 1]
                dh.quat = slerpQuatArray(ha.quat, hb.quat, wHand, qBuf)
                dh.hold = lerp(default(ha.hold, 1), default(hb.hold, 1), wHand)
            elif truthy(ha.quat):
                qBuf = dst._pool.handQuat[i] if dst._pool else [0, 0, 0, 1]
                dh.quat = normQuatArray(ha.quat, qBuf)
                dh.hold = default(ha.hold, 1) * (1 - wHand)
            elif truthy(hb.quat):
                qBuf = dst._pool.handQuat[i] if dst._pool else [0, 0, 0, 1]
                dh.quat = normQuatArray(hb.quat, qBuf)
                dh.hold = default(hb.hold, 1) * wHand
            else:
                dh.quat = None
                dh.hold = 0
            dh.swivel = lerp(default(ha.swivel, 0), default(hb.swivel, 0), wHand)
            dh.elbowCarry = lerp(default(ha.elbowCarry, 0), default(hb.elbowCarry, 0), wHand)
            dh.elbowSpread = lerp(default(ha.elbowSpread, 0), default(hb.elbowSpread, 0), wHand)
            dh.roll = hb.roll or 0 if aLocked and not truthy(hb.quat) else ha.roll or 0 if not truthy(ha.quat) and bLocked else lerpAngle(ha.roll
                or 0, hb.roll or 0, wHand)
            dh.floor = None
            dh.shape = blendHandShape(ha.shape, hb.shape, wHand)
            dh.softZone = None
            dh.grip = None
        dst.wristLocked = False
        dst.gripTargets = None
        return dst

    clearance = opts.clearancePlan
    if not clearance and opts.bodyClearance is not False and figure:
        pBuf = createPoseBuffer()
        clearance = planBodyClearanceKey(figure, poseA, poseB, Obj(evalBasePose=lambda t=undefined, *_: evalCore(t,
            pBuf), stagger=False, usePlateau=True, noCache=True))

    evalCore(uc, out)
    if get(clearance, "active"):
        applyClearanceToHands(out, poseA, poseB, uc, clearance, s)
    return out

# ── Schenkman Sit-to-Stand / Kralj Stand-to-Sit Auto-Bridge ──────────────────
def maxFeetGap(poseA, poseB):
    g = 0
    for i in range(2):
        a = poseA.feet[i].pos
        b = poseB.feet[i].pos
        d = math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
        if d > g:
            g = d
    return g

def preserveDynamicGarmentLag(p, srcLag, dstLag, wLag):
    """Pure biomechanical bridge pose between a seated anchor pose and a standing/low-work anchor pose
    driven by Schenkman et al. (1990) `evalSitToStand` or Kralj et al. (1990) `evalStandToSit`,
    with automatic raised-knee uncrossing before any hip lift, body-aware arm clearance around the
    dressed torso/thighs, and full `garmentLag` preservation.
    """
    if not srcLag and not dstLag:
        return
    hasOwnSwing = p.garmentLag and (abs(p.garmentLag.hemZ or 0) > 1e-4 or abs(p.garmentLag.hemX or 0) > 1e-4
        or abs(p.garmentLag.midZ or 0) > 1e-4)
    if not hasOwnSwing:
        p.garmentLag = blendGarmentLag(srcLag, dstLag or srcLag, wLag)

def evalSitStandBridgePose(figure, seat, u, direction, sitAnchor, standAnchor, opts=undefined):
    if opts is undefined:
        opts = Obj()
    s = figure.dims.scale
    uc = clamp(u, 0, 1)

    # Direct seated cross / uncross bridges (`sit <-> sit_crossed`)
    if direction == "cross" or direction == "uncross":
        if direction == "uncross" and opts.sittingUncrossPlan:
            sp = opts.sittingUncrossPlan
            tLocal = sp.at + uc * sp.take
            p = clonePoseFull(sp.pose(tLocal))
            clampFreeFootAboveFloor(figure, p, default(get(sitAnchor.root, "y") if nil(got := get(seat,
                "floorY")) else got, 0))
            preserveDynamicGarmentLag(p, sitAnchor.garmentLag, standAnchor.garmentLag, uc)
            return p
        if direction == "cross" and opts.sittingCrossPlan:
            sp = opts.sittingCrossPlan
            tLocal = sp.at + (1 - uc) * sp.take
            p = clonePoseFull(sp.pose(tLocal))
            clampFreeFootAboveFloor(figure, p, default(get(sitAnchor.root, "y") if nil(got_2 := get(seat,
                "floorY")) else got_2, 0))
            preserveDynamicGarmentLag(p, standAnchor.garmentLag, sitAnchor.garmentLag, uc)
            return p
        ucPlan = opts.uncrossPlan or planUncrossLegs(figure, standAnchor if direction == "cross" else sitAnchor,
            sitAnchor if direction == "cross" else standAnchor, seat, Obj(mode=direction))
        return evalUncrossLegsPose(ucPlan, uc, opts.out or None)

    # Compound seated <-> low-work bridges (`sit / sit_crossed <-> crouch / kneel`)
    if direction == "sit_to_low" or direction == "low_to_sit" or direction == "low_to_sit_cross":
        floorY_2 = default(standAnchor.root.y if nil(got_3 := sitAnchor.root.y if nil(got_4 := get(seat,
            "floorY")) else got_4) else got_3, 0)
        seatYaw_2 = default(sitAnchor.root.yaw if nil(got_5 := get(seat, "yaw")) else got_5, 0)
        baseFeetPose = get(opts.uncrossPlan, "feetDownPose") or sitAnchor
        midX = 0.5 * (baseFeetPose.feet[0].pos[0] + baseFeetPose.feet[1].pos[0])
        midZ = 0.5 * (baseFeetPose.feet[0].pos[2] + baseFeetPose.feet[1].pos[2])
        def fn():
            cs = figure.restPose(Obj(x=midX, y=floorY_2, z=midZ, yaw=seatYaw_2))
            cs.garmentLag = blendGarmentLag(sitAnchor.garmentLag, standAnchor.garmentLag, 0.5)
            return cs
        midStand = opts.midStandPose or fn()
        if direction == "sit_to_low":
            split = 0.68 if opts.hasUncross else 0.54
            if uc <= split:
                return evalSitStandBridgePose(figure, seat, uc / split, "stand", sitAnchor, midStand, merge(opts,
                    bridgeDuration=default(opts.bridgeDuration, 2.80) * split))
            return evalLowWorkTransitionPose(figure, midStand, standAnchor, div(uc - split, 1 - split), Obj(scale=s,
                duration=max(0.85, default(opts.bridgeDuration, 2.80) * (1 - split)),
                clearancePlan=opts.lowClearancePlan or None))
        else:
            split = 0.36 if direction == "low_to_sit_cross" else 0.44
            if uc <= split:
                return evalLowWorkTransitionPose(figure, standAnchor, midStand, uc / split, Obj(scale=s,
                    duration=max(0.85, default(opts.bridgeDuration, 2.95) * split), clearancePlan=opts.lowClearancePlan
                    or None))
            return evalSitStandBridgePose(figure, seat, div(uc - split, 1 - split),
                "sit_cross" if direction == "low_to_sit_cross" else "sit", sitAnchor, midStand, merge(opts,
                bridgeDuration=default(opts.bridgeDuration, 2.95) * (1 - split)))

    # Compound stand -> sit_crossed: first sit flat via Kralj stand-to-sit, brief planted pause, then raise-cross!
    if direction == "sit_cross":
        uSitEnd = 0.54
        uPauseEnd = 0.60
        if opts.sittingCrossPlan:
            sp = opts.sittingCrossPlan
            feetDownPose_2 = opts.feetDownPose or sp.endPose
            if uc <= uSitEnd:
                fdWithLag = clonePoseFull(feetDownPose_2)
                preserveDynamicGarmentLag(fdWithLag, standAnchor.garmentLag, sitAnchor.garmentLag, 0.5)
                return evalSitStandBridgePose(figure, seat, uc / uSitEnd, "sit", fdWithLag, standAnchor, merge(opts,
                    autoUncross=False, uncrossPlan=None, sittingCrossPlan=None,
                    bridgeDuration=default(opts.bridgeDuration, 4.10) * uSitEnd))
            if uc <= uPauseEnd:
                p_2 = clonePoseFull(feetDownPose_2)
                preserveDynamicGarmentLag(p_2, standAnchor.garmentLag, sitAnchor.garmentLag, 0.5)
                return p_2
            uCross = div(uc - uPauseEnd, 1 - uPauseEnd)
            p = clonePoseFull(sp.pose(sp.at + (1 - uCross) * sp.take))
            clampFreeFootAboveFloor(figure, p, default(get(sitAnchor.root, "y") if nil(got_6 := get(seat,
                "floorY")) else got_6, 0))
            preserveDynamicGarmentLag(p, standAnchor.garmentLag, sitAnchor.garmentLag, 0.5 + 0.5 * uCross)
            return p
        crossPlan = opts.uncrossPlan or planUncrossLegs(figure, None, sitAnchor, seat, Obj(mode="cross"))
        feetDownPose = crossPlan.feetDownPose
        if uc <= uSitEnd:
            return evalSitStandBridgePose(figure, seat, uc / uSitEnd, "sit", feetDownPose, standAnchor, merge(opts,
                autoUncross=False, uncrossPlan=None, bridgeDuration=default(opts.bridgeDuration, 4.10) * uSitEnd))
        if uc <= uPauseEnd:
            return clonePoseFull(feetDownPose)
        return evalUncrossLegsPose(crossPlan, div(uc - uPauseEnd, 1 - uPauseEnd), opts.out or None)

    isStand = direction == "stand"
    if uc <= 0:
        return clonePoseFull(sitAnchor if isStand else standAnchor)
    if uc >= 1:
        return clonePoseFull(standAnchor if isStand else sitAnchor)

    # Automatic Uncross Before Any Rise: whenever starting from a crossed-leg pose,
    # ALWAYS uncross to both feet planted flat on floor + brief pause BEFORE hips lift!
    needsUncross = isStand and (opts.hasUncross or opts.autoUncross is not False and isCrossedLegsPose(figure,
        sitAnchor))
    if needsUncross:
        ucFrac = clamp(default(opts.uncrossFrac, 0.38), 0.25, 0.50)
        pauseFrac = clamp(default(opts.pauseFrac, 0.05), 0.03, 0.10)
        pauseEnd = ucFrac + pauseFrac

        if opts.sittingUncrossPlan:
            sp = opts.sittingUncrossPlan
            fdPose_2 = opts.feetDownPose or sp.endPose
            def preserveSeatedLag(p, wLag):
                srcLag = sitAnchor.garmentLag
                dstLag = standAnchor.garmentLag
                if not srcLag and not dstLag:
                    return
                hasOwnSwing = p.garmentLag and (abs(p.garmentLag.hemZ or 0) > 1e-4 or abs(p.garmentLag.hemX or 0) > 1e-4
                    or abs(p.garmentLag.midZ or 0) > 1e-4)
                if not hasOwnSwing:
                    p.garmentLag = blendGarmentLag(srcLag, dstLag or srcLag, wLag)
            if uc <= ucFrac:
                tLocal = sp.at + div(uc, ucFrac) * sp.take
                p = clonePoseFull(sp.pose(tLocal))
                clampFreeFootAboveFloor(figure, p, default(get(sitAnchor.root, "y") if nil(got_7 := get(seat,
                    "floorY")) else got_7, 0))
                preserveSeatedLag(p, 0.25 * div(uc, ucFrac))
                return p
            if uc <= pauseEnd:
                p = clonePoseFull(fdPose_2)
                preserveSeatedLag(p, 0.25 + 0.10 * ((uc - ucFrac) / max(1e-4, pauseEnd - ucFrac)))
                return p
            fdWithLag = clonePoseFull(fdPose_2)
            preserveSeatedLag(fdWithLag, 0.35)
            return evalSitStandBridgePose(figure, seat, div(uc - pauseEnd, 1 - pauseEnd), "stand", fdWithLag,
                standAnchor, merge(opts, hasUncross=False, autoUncross=False, sittingUncrossPlan=None, uncrossPlan=None,
                bridgeDuration=default(opts.bridgeDuration, 3.40) * (1 - pauseEnd)))

        ucPlan = opts.uncrossPlan or planUncrossLegs(figure, sitAnchor, None, seat, Obj(mode="uncross"))
        fdPose = ucPlan.feetDownPose
        if uc <= ucFrac:
            return evalUncrossLegsPose(ucPlan, div(uc, ucFrac), opts.out or None)
        if uc <= pauseEnd:
            return clonePoseFull(fdPose)
        return evalSitStandBridgePose(figure, seat, div(uc - pauseEnd, 1 - pauseEnd), "stand", fdPose, standAnchor,
            merge(opts, hasUncross=False, autoUncross=False, uncrossPlan=None,
            bridgeDuration=default(opts.bridgeDuration, 3.40) * (1 - pauseEnd)))

    floorY = default(sitAnchor.root.y if nil(got_8 := standAnchor.root.y if nil(got_9 := get(seat,
        "floorY")) else got_9) else got_8, 0)
    seatY = sitAnchor.hips.dy - figure.dims.seatDrop + floorY if nil(got_10 := get(seat, "y")) else got_10
    seatHeightLocal = max(0.20 * s, seatY - floorY)
    standY = standAnchor.hips.dy
    sitY = sitAnchor.hips.dy

    footGap = maxFeetGap(sitAnchor, standAnchor)
    nearTol = default(opts.nearAlignedThreshold, 0.02) * s
    standArmCross = detectLimbCrossing(figure, sitAnchor, standAnchor)
    standHasSpecialArms = standArmCross.arms[0].wrapsTorso or standArmCross.arms[1].wrapsTorso or standArmCross.arms[0].endsCrossed or standArmCross.arms[1].endsCrossed or standArmCross.arms[0].startsCrossed or standArmCross.arms[1].startsCrossed or standArmCross.armsCrossEachOther
    needsStepAlign = footGap >= nearTol or standHasSpecialArms

    # Build an upright standing pose centered directly over `sitAnchor`'s planted feet
    # so rising/descending happens with strictly pinned feet (`0.000 mm` skate), then any
    # offset or special arm wrap to `standAnchor` is covered cleanly while standing!
    midFootX = 0.5 * (sitAnchor.feet[0].pos[0] + sitAnchor.feet[1].pos[0])
    midFootZ = 0.5 * (sitAnchor.feet[0].pos[2] + sitAnchor.feet[1].pos[2])
    seatYaw = default(sitAnchor.root.yaw if nil(got_11 := get(seat, "yaw")) else got_11, 0)

    def evalPureTransferCore(uT, targetStand, dstBuf=None):
        startPose = sitAnchor if isStand else targetStand
        endPose = targetStand if isStand else sitAnchor
        # Smooth C2 Schenkman / Kralj vertical & forward curves (eliminates piecewise-linear ROOT_ACCEL spikes
        # while keeping authentic 35-40 deg forward trunk lean BEFORE hips lift on rising and 30-35 deg on sitting)
        liftW = win5(uT, 0.22, 0.94) if isStand else 1 - win5(uT, 0.06, 0.78)
        rootW = liftW
        handW = win5(uT, 0.08, 0.92) if isStand else win5(uT, 0.08, 0.92)
        out = clonePoseInto(dstBuf, startPose) if dstBuf else clonePoseFull(startPose)

        # Root moves smoothly from seat to above planted feet
        out.root.x = lerp(sitAnchor.root.x, targetStand.root.x, rootW)
        out.root.y = lerp(sitAnchor.root.y if truthy(sitAnchor.root.y) else 0, targetStand.root.y
            if truthy(targetStand.root.y) else 0, rootW)
        out.root.z = lerp(sitAnchor.root.z, targetStand.root.z, rootW)
        out.root.yaw = lerpAngle(sitAnchor.root.yaw or 0, targetStand.root.yaw or 0, rootW)

        # Pelvis height follows smooth C2 curve anchored to sitY & standY (with subtle cushion settle on sit-down)
        cushionDrop = 0.012 * s * bell5(uT, 0.72, 0.88, 1.0) if not isStand else 0
        out.hips.dx = lerp(sitAnchor.hips.dx or 0, targetStand.hips.dx or 0, rootW)
        out.hips.dy = lerp(sitY, standY, clamp(liftW, 0, 1)) - cushionDrop
        out.hips.dz = lerp(sitAnchor.hips.dz or 0, targetStand.hips.dz or 0, rootW)
        out.hips.pitch = lerpAngle(sitAnchor.hips.pitch or 0, targetStand.hips.pitch or 0, rootW)
        out.hips.yaw = lerpAngle(sitAnchor.hips.yaw or 0, targetStand.hips.yaw or 0, rootW)
        out.hips.roll = lerpAngle(sitAnchor.hips.roll or 0, targetStand.hips.roll or 0, rootW)

        # Spine & materialized 3-bone distribution carry Schenkman forward trunk lean (~37 deg) before seat-off
        distStart = materializeSpineDistribution(startPose)
        distEnd = materializeSpineDistribution(endPose)
        baseBlendW = minJerk(uT)
        baseSpinePitch = lerpAngle(get(startPose.spine, "pitch") or 0, get(endPose.spine, "pitch") or 0, baseBlendW)
        baseSpineYaw = lerpAngle(get(startPose.spine, "yaw") or 0, get(endPose.spine, "yaw") or 0, baseBlendW)
        baseSpineRoll = lerpAngle(get(startPose.spine, "roll") or 0, get(endPose.spine, "roll") or 0, baseBlendW)

        leanBell = bell5(uT, 0.0, 0.36, 0.96) if isStand else bell5(uT, 0.04, 0.62, 1.0)
        extraLean = (0.62 if isStand else 0.56) * leanBell
        out.spine.pitch = baseSpinePitch + extraLean
        out.spine.yaw = baseSpineYaw
        out.spine.roll = baseSpineRoll

        leanDist = distributeSpine(extraLean, 0, 0, Obj(gazeStabilize=0.55))
        sd = out._pool.spineDistribution if out._pool else Obj(lumbar=Obj(pitch=0, yaw=0, roll=0), thoracic=Obj(pitch=0,
            yaw=0, roll=0), cervical=Obj(pitch=0, yaw=0, roll=0))
        for seg in ["lumbar", "thoracic", "cervical"]:
            sd[seg].pitch = lerpAngle(distStart[seg].pitch, distEnd[seg].pitch, baseBlendW) + leanDist[seg].pitch
            sd[seg].yaw = lerpAngle(distStart[seg].yaw, distEnd[seg].yaw, baseBlendW) + leanDist[seg].yaw
            sd[seg].roll = lerpAngle(distStart[seg].roll, distEnd[seg].roll, baseBlendW) + leanDist[seg].roll
        out.spineDistribution = sd

        # Gaze counter-pitch keeps head level through forward trunk lean
        out.head.pitch = lerpAngle(get(startPose.head, "pitch") or 0, get(endPose.head, "pitch") or 0,
            baseBlendW) - 0.32 * extraLean
        out.head.yaw = lerpAngle(get(startPose.head, "yaw") or 0, get(endPose.head, "yaw") or 0, baseBlendW)
        out.head.roll = lerpAngle(get(startPose.head, "roll") or 0, get(endPose.head, "roll") or 0, baseBlendW)
        out.chestLift = lerp(startPose.chestLift or 0, endPose.chestLift or 0, baseBlendW)

        # Dynamic garmentLag smoothly preserved across sit-stand / stand-sit bridges
        out.garmentLag = blendGarmentLag(startPose.garmentLag, endPose.garmentLag, baseBlendW,
            out._pool.garmentLag if out._pool else None)

        # Feet: strictly pinned on floor (`0.000 mm` skate when aligned)
        solveTransitionFeet(out.feet, startPose.feet, endPose.feet, startPose.hips, baseBlendW, Obj(footStrategy="pin",
            nearAlignedThreshold=0.05), s)

        # Hands: smooth minimum-jerk travel (augmented by body-aware `transferClearance` below)
        snY = math.sin(out.root.yaw)
        csY = math.cos(out.root.yaw)
        useCustomClear = bool(get(opts.transferClearance, "active") or opts.skipDefaultArc)
        balanceFwd = 0 if useCustomClear else 0.045 * s * math.sin(pi * handW) * min(1, extraLean / 0.45)
        outArc = 0 if useCustomClear else (0.045 if figure.garments else 0.0) * s * math.sin(pi * handW)
        for i in range(2):
            ha = startPose.hands[i]
            hb = endPose.hands[i]
            dh = out.hands[i]
            side = 1 if i else -1
            put(dh.pos, 0, lerp(ha.pos[0], hb.pos[0], handW) + snY * balanceFwd + csY * (side * outArc))
            put(dh.pos, 1, lerp(ha.pos[1], hb.pos[1], handW) + (0 if useCustomClear else 0.025 * s * math.sin(pi
                * handW)))
            put(dh.pos, 2, lerp(ha.pos[2], hb.pos[2], handW) + csY * balanceFwd - snY * (side * outArc))
            dh.swivel = lerp(default(figure.standingSwivel if nil(ha.swivel) else ha.swivel, -0.58),
                default(figure.standingSwivel if nil(hb.swivel) else hb.swivel, -0.72), handW)
            dh.elbowCarry = lerp(default(ha.elbowCarry, 0), default(hb.elbowCarry, 0), handW)
            dh.elbowSpread = lerp(default(ha.elbowSpread, 0), default(hb.elbowSpread, 0), handW)
            aLocked = bool(truthy(ha.quat) and default(ha.hold, 1) >= 0.95)
            bLocked = bool(truthy(hb.quat) and default(hb.hold, 1) >= 0.95)
            if truthy(ha.quat) and truthy(hb.quat):
                qBuf = out._pool.handQuat[i] if out._pool else [0, 0, 0, 1]
                dh.quat = slerpQuatArray(ha.quat, hb.quat, handW, qBuf)
                dh.hold = lerp(default(ha.hold, 1), default(hb.hold, 1), handW)
            elif truthy(ha.quat):
                qBuf = out._pool.handQuat[i] if out._pool else [0, 0, 0, 1]
                dh.quat = normQuatArray(ha.quat, qBuf)
                dh.hold = default(ha.hold, 1) * (1 - handW)
            elif truthy(hb.quat):
                qBuf = out._pool.handQuat[i] if out._pool else [0, 0, 0, 1]
                dh.quat = normQuatArray(hb.quat, qBuf)
                dh.hold = default(hb.hold, 1) * handW
            else:
                dh.quat = None
                dh.hold = 0
            dh.roll = hb.roll or 0 if aLocked and not truthy(hb.quat) else ha.roll or 0 if not truthy(ha.quat) and bLocked else lerpAngle(ha.roll
                or 0, hb.roll or 0, handW)
            dh.shape = blendHandShape(ha.shape, hb.shape, handW)
            dh.grip = None
            aF = ha.floor
            bF = hb.floor
            if nil(aF) and nil(bF):
                dh.floor = None
            elif not nil(aF) and not nil(bF):
                dh.floor = lerp(aF, bF, handW)
            elif nil(aF) and not nil(bF):
                dh.floor = None if handW < 0.35 else lerp(bF - 0.25 * s, bF, clamp((handW - 0.35) / 0.65, 0, 1))
            else:
                dh.floor = None if handW > 0.65 else lerp(aF, aF - 0.25 * s, clamp(handW / 0.65, 0, 1))
        out.gripTargets = None
        out.wristLocked = False

        applyPelvisReachCeiling(out, s, figure, uT)
        return out

    def evalPureTransfer(uT, targetStand):
        startPose = sitAnchor if isStand else targetStand
        endPose = targetStand if isStand else sitAnchor
        out = evalPureTransferCore(uT, targetStand)
        if get(opts.transferClearance, "active"):
            applyClearanceToHands(out, startPose, endPose, uT, opts.transferClearance, s)
        return out

    if not needsStepAlign:
        return evalPureTransfer(uc, standAnchor)

    # Construct an upright standing-at-chair intermediate pose directly over `sitAnchor`'s feet
    def fn_2():
        cs = figure.restPose(Obj(x=midFootX, y=floorY, z=midFootZ, yaw=seatYaw))
        cs.feet = [Obj(pos=slice_of(sitAnchor.feet[i].pos), yaw=sitAnchor.feet[i].yaw, pitch=0, toeBend=0, planted=True,
            rocker=2, anklePos=None) for i in [0, 1]]
        cs.hips.dy = standY
        cs.garmentLag = blendGarmentLag(sitAnchor.garmentLag, standAnchor.garmentLag, 0.5)
        applyPelvisReachCeiling(cs, s, figure, 0)
        return cs
    chairStand = opts.chairStand or fn_2()

    if isStand:
        split = 0.54 if standHasSpecialArms else 0.74
        if uc <= split:
            return evalPureTransfer(uc / split, chairStand)
        return blendPoseSmart(chairStand, standAnchor, div(uc - split, 1 - split), Obj(figure=figure, scale=s,
            duration=max(0.55, default(opts.bridgeDuration, 1.80) * (1 - split)), footStrategy="stance_transfer",
            doubleSupportMin=default(opts.doubleSupportMin, 0.12), clearancePlan=opts.stepClearance or None))
    else:
        split = 0.42 if standHasSpecialArms else 0.34
        if uc <= split:
            return blendPoseSmart(standAnchor, chairStand, uc / split, Obj(figure=figure, scale=s, duration=max(0.55,
                default(opts.bridgeDuration, 2.15) * split), footStrategy="stance_transfer",
                doubleSupportMin=default(opts.doubleSupportMin, 0.12), clearancePlan=opts.stepClearance or None))
        return evalPureTransfer(div(uc - split, 1 - split), chairStand)

# ── Transition Graph (`createTransitionGraph`, `planTransition`, `poseTransition`) ─
def evalSegmentPose(seg, frame, fps=undefined):
    if callable(get(seg, "pose")):
        return seg.pose(frame)
    if callable(get(seg, "poseAtTime")):
        return seg.poseAtTime(div(frame, fps))
    raise JsTypeError(f"Transition segment \"{text(get(seg, "type") or "unknown")}\" requires a pose(frame) or poseAtTime(t) function")

def quatAngleDeg(qa, qb):
    if not qa or not qb:
        return 0
    a = normQuatArray(qa, [0, 0, 0, 1])
    b = normQuatArray(qb, [0, 0, 0, 1])
    dot = abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3])
    return 2 * math.acos(clamp(dot, 0, 1)) * RAD2DEG

def estimateArmDurationBoost(srcCut, dstCut, scale, baseDur, clearancePlan=None, stagger=True):
    s = max(0.1, scale)
    handFrac = 0.735 if stagger else 1.0
    maxDist = 0
    maxSpeedDur = 0
    maxRotDeg = 0
    for i in range(2):
        ha = srcCut.hands[i]
        hb = dstCut.hands[i]
        d = math.hypot(hb.pos[0] - ha.pos[0], hb.pos[1] - ha.pos[1], hb.pos[2] - ha.pos[2])
        ak = get(get(clearancePlan, "arms"), i)
        extraArc = math.hypot(ak.dx, ak.dy, ak.dz) * 1.45 if get(ak, "active") else 0
        effDist = d + extraArc
        if effDist > maxDist:
            maxDist = effDist
        if get(ak, "active"):
            spanX = max(0.38, ak.xRange[1] - ak.xRange[0])
            spanZ = max(0.38, ak.zRange[1] - ak.zRange[0])
            minSpan = min(spanX, spanZ) * handFrac
            # Keep peak wrist speed safely <= 1.65 m/s (comfortably under 2.6 m/s everyday limit at 1.88 m!)
            spDur = 1.875 * effDist / (1.65 * minSpan)
            if spDur > maxSpeedDur:
                maxSpeedDur = spDur
        qDeg = quatAngleDeg(ha.quat, hb.quat)
        rDeg = abs(wrapAngle((hb.roll or 0) - (ha.roll or 0))) * RAD2DEG
        maxRotDeg = max(maxRotDeg, qDeg, rDeg)
    # Heading turn rate floor (<= 185 deg/s with minJerk 1.875x peak factor)
    yawDeg = abs(wrapAngle((get(dstCut.root, "yaw") or 0) - (get(srcCut.root, "yaw") or 0))) * RAD2DEG
    yawDur = 1.875 * yawDeg / 165 if yawDeg > 10 else 0

    # Wrist angular rate floor (<= 450 deg/s target, safely below 810 deg/s limit!)
    rotDur = 1.875 * maxRotDeg / (420 * handFrac) if maxRotDeg > 35 else 0

    # Pelvis vertical speed floor (<= 0.45 m/s target so deep kneel PELVIS_VERTICAL_ACCEL <= 7 m/s^2)
    hipDy = abs((get(dstCut.hips, "dy") or 0) - (get(srcCut.hips, "dy") or 0))
    vertDur = 1.875 * hipDy / 0.44 if hipDy > 0.12 * s else 0

    norm = maxDist / s
    # Fitts's law duration floor so large arm swings (>= 0.45 m) stay strictly within arm/wrist rate limits
    fitts = 0.42 + norm * 1.15 if norm > 0.25 else 0
    return max(baseDur, fitts, maxSpeedDur, rotDur, yawDur, vertDur)

def createTransitionGraph(figure, segments, opts=undefined):
    """Multi-segment seek-safe biomechanical transition graph with:
    - Automatic motion-matrix profile resolution (`resolveTransitionProfile`)
    - Lazy boundary pose memoization per constant cut frame (4–5x speedup, bit-exact seek parity)
    - Body-aware C2 raised & widened limb clearance mid-keys (`planBodyClearanceKey`)
    - Automatic crossed-leg detection & raised-knee uncrossing before any rise
    - Staggered low-work (`crouch` / `kneel`) transitions
    - Pre-cut APA anticipation & contact-release prelude
    - Analytical Bollo quintic + quaternion inertialization (`evalInertialTransition`)
    - Optional `autoBridge: true` inserting Schenkman Sit-to-Stand / Kralj Stand-to-Sit transfers
    """
    if opts is undefined:
        opts = Obj()
    if not isinstance(segments, list) or len(segments) == 0:
        raise RangeError("createTransitionGraph requires at least one motion segment")
    fps = default(opts.fps, 60)
    autoBridgeGlobal = opts.autoBridge is not False
    scale = default(opts.scale if nil(got := get(get(figure, "dims"), "scale")) else got, 1.0)

    list_ = sort([merge(seg, index=idx, type=seg.type or "idle_stand") for idx, seg in enumerate(segments)], lambda a,
        b: a.start - b.start)

    for i in range(1, len(list_)):
        if abs(list_[i].start - at(list_, i - 1).end) > 1e-6:
            raise Error(f"createTransitionGraph: segments must be contiguous (seg {i - 1} ends at {text(at(list_, i - 1).end)}, seg {i} starts at {text(list_[i].start)})")

    startFrame = list_[0].start
    endFrame = list_[len(list_) - 1].end

    # Build seam descriptors between adjacent segments.
    seams = []
    for i in range(len(list_) - 1):
        segA = list_[i]
        segB = at(list_, i + 1)
        cut = segB.start
        overrides = merge(opts.profileOverrides or Obj(), segA.transitionOut or Obj(), segB.transition or Obj())
        profile = resolveTransitionProfile(segA.type, segB.type, overrides)

        seat = segA.seat or segB.seat or opts.seat or None
        customBridge = segB.bridgePoseFn or segA.bridgePoseFn or opts.bridgePoseFn or None
        isExplicitNewSeated = segA.type == "sit" or segA.type == "sit_crossed" or segB.type == "sit" or segB.type == "sit_crossed"
        wantsBridge = autoBridgeGlobal and (profile.autoBridge or overrides.autoBridge) and (not nil(seat)
            or callable(customBridge) or isExplicitNewSeated)

        lenA = segA.end - segA.start
        lenB = segB.end - segB.start

        bridge = None
        if wantsBridge and profile.bridgeDirection:
            dir = profile.bridgeDirection
            isRiseLike = dir == "stand" or dir == "sit_to_low" or dir == "uncross"
            isCrossedStart = segA.type == "sit_crossed" or bool(profile.autoUncross)
            extraUncross = (profile.uncrossDuration or 1.50) + (profile.uncrossPause or 0.20) if (dir == "stand"
                or dir == "sit_to_low") and segA.type == "sit_crossed" else (profile.uncrossDuration
                or 1.75) + (profile.uncrossPause or 0.20) if dir == "sit_cross" or dir == "low_to_sit_cross" else 0
            baseDur = (profile.bridgeDuration or (1.80 if dir == "stand" else 2.15)) + extraUncross
            nomFrames = max(24, iround(baseDur * fps))

            if isRiseLike:
                # Rise / uncross inside the tail of the seated segment so the figure is ready right at cut
                bFrames = min(nomFrames, max(12, math.floor(lenA * 0.88)))
                bStart = cut - bFrames
                bridge = Obj(direction=dir, start=bStart, end=cut, durationSec=div(bFrames, fps), seat=seat,
                    customBridge=customBridge, autoUncross=isCrossedStart, sittingPlan=segA.sittingPlan or None)
            else:
                # Sit / cross inside the head of the destination segment immediately after cut
                bFrames = min(nomFrames, max(12, math.floor(lenB * 0.88)))
                bEnd = cut + bFrames
                bridge = Obj(direction=dir, start=cut, end=bEnd, durationSec=div(bFrames, fps), seat=seat,
                    customBridge=customBridge, autoUncross=False, sittingPlan=segB.sittingPlan or None)

        baseDurFrames = max(4, iround(profile.duration * fps))
        maxBlendFrames = max(4, min(math.floor(lenB * 0.85), math.floor(lenA * 0.85)))
        blendFrames = min(baseDurFrames, maxBlendFrames)
        apaFrames = 0 if bridge else min(iround((profile.apaDuration or 0) * fps), math.floor(lenA * 0.35))
        releaseFrames = 0 if bridge else min(iround((profile.contactReleaseDuration or 0) * fps),
            math.floor(lenA * 0.25))

        seams.append(Obj(index=i, cut=cut, segA=segA, segB=segB, profile=profile, bridge=bridge,
            blendFrames=blendFrames, apaFrames=apaFrames, releaseFrames=releaseFrames,
            firstFoot=default(segA.firstFoot if nil(segB.firstFoot) else segB.firstFoot, None)))

    # Lazy boundary memoization per seam (pure functions of constant cut frames -> 100% seek-safe).
    boundaryCache = Map()

    def getBridgeAnchors(seam):
        key = f"bridge:{text(seam.index)}"
        cached = boundaryCache.get(key)
        if not cached:
            b = seam.bridge
            dir = b.direction
            isRiseLike = dir == "stand" or dir == "sit_to_low" or dir == "uncross"
            sitAnchor = undefined
            standAnchor = undefined
            if isRiseLike:
                sitAnchor = clonePoseFull(evalSegmentPose(seam.segA, b.start, fps))
                standAnchor = clonePoseFull(evalSegmentPose(seam.segB, seam.cut, fps))
            else:
                standAnchor = clonePoseFull(evalSegmentPose(seam.segA, seam.cut, fps))
                sitAnchor = clonePoseFull(evalSegmentPose(seam.segB, b.end, fps))

            # Infer virtual seat if none was explicitly provided
            effSeat = b.seat or Obj(x=sitAnchor.root.x, y=sitAnchor.hips.dy - figure.dims.seatDrop + (sitAnchor.root.y
                if truthy(sitAnchor.root.y) else 0), z=sitAnchor.root.z, yaw=sitAnchor.root.yaw or 0,
                floorY=sitAnchor.root.y if truthy(sitAnchor.root.y) else 0)

            # Detect crossed legs automatically even if segment was labelled 'sit' or 'idle_sit'!
            crossedAtStart = (dir == "stand" or dir == "sit_to_low" or dir == "uncross") and isCrossedLegsPose(figure,
                sitAnchor)
            crossedAtEnd = (dir == "sit_cross" or dir == "low_to_sit_cross"
                or dir == "cross") and isCrossedLegsPose(figure, sitAnchor)

            uncrossPlan = None
            sittingUncrossPlan = None
            sittingCrossPlan = None
            feetDownPose = sitAnchor

            if crossedAtStart:
                ucDur = min(default(seam.profile.uncrossDuration, 1.50), b.durationSec * 0.48)
                if b.sittingPlan and callable(get(b.sittingPlan, "pose")):
                    try:
                        tStartSec = div(b.start - seam.segA.start, fps)
                        sittingUncrossPlan = uncrossSittingPlan(b.sittingPlan, tStartSec, Obj(take=ucDur))
                        feetDownPose = clonePoseFull(sittingUncrossPlan.endPose)
                    except Error:
                        sittingUncrossPlan = None
                if not sittingUncrossPlan:
                    uncrossPlan = planUncrossLegs(figure, sitAnchor, standAnchor if dir == "uncross" else None, effSeat,
                        Obj(mode="uncross"))
                    feetDownPose = uncrossPlan.feetDownPose
            elif dir == "cross" or crossedAtEnd:
                ucDur = min(default(seam.profile.uncrossDuration, 1.65), b.durationSec * 0.44)
                if b.sittingPlan and callable(get(b.sittingPlan, "pose")):
                    try:
                        tEndSec = div(b.end - seam.segB.start, fps)
                        sittingCrossPlan = uncrossSittingPlan(b.sittingPlan, tEndSec, Obj(take=ucDur))
                        feetDownPose = clonePoseFull(sittingCrossPlan.endPose)
                    except Error:
                        sittingCrossPlan = None
                if not sittingCrossPlan:
                    uncrossPlan = planUncrossLegs(figure, standAnchor if dir == "cross" else None, sitAnchor, effSeat,
                        Obj(mode="cross"))
                    feetDownPose = uncrossPlan.feetDownPose

            # Pre-build chairStand & body-aware arm clearance once per bridge (O(1) per frame!)
            floorY = default(sitAnchor.root.y if nil(got := standAnchor.root.y if nil(effSeat.floorY)
                else effSeat.floorY) else got, 0)
            midFootX = 0.5 * (feetDownPose.feet[0].pos[0] + feetDownPose.feet[1].pos[0])
            midFootZ = 0.5 * (feetDownPose.feet[0].pos[2] + feetDownPose.feet[1].pos[2])
            seatYaw = default(feetDownPose.root.yaw if nil(effSeat.yaw) else effSeat.yaw, 0)
            chairStand = figure.restPose(Obj(x=midFootX, y=floorY, z=midFootZ, yaw=seatYaw))
            chairStand.feet = [Obj(pos=slice_of(feetDownPose.feet[idx].pos), yaw=feetDownPose.feet[idx].yaw, pitch=0,
                toeBend=0, planted=True, rocker=2, anklePos=None) for idx in [0, 1]]
            if dir == "stand" or dir == "sit" or dir == "sit_cross":
                chairStand.hips.dy = standAnchor.hips.dy
            # Give dressed chairStand a small lateral hand margin so step-off clears thighs & overcoat hems cleanly
            if figure.garments:
                csYaw = chairStand.root.yaw or 0
                csC = math.cos(csYaw)
                csS = math.sin(csYaw)
                padX = 0.042 * scale
                for hi in range(2):
                    sd = 1 if hi else -1
                    chairStand.hands[hi].pos[0] += sd * padX * csC
                    chairStand.hands[hi].pos[2] -= sd * padX * csS
            chairStand.garmentLag = blendGarmentLag(sitAnchor.garmentLag, standAnchor.garmentLag, 0.5)
            applyPelvisReachCeiling(chairStand, scale, figure, 0)

            # Plan body-aware arm clearance for both the sit-stand transfer AND any standing step/wrap phase at the chair
            stepClearance = None
            transferClearance = None
            if figure.garments and (dir == "stand" or dir == "sit" or dir == "sit_cross" or dir == "sit_to_low"
                    or dir == "low_to_sit" or dir == "low_to_sit_cross"):
                isRising = dir == "stand" or dir == "sit_to_low"
                if dir == "stand" or dir == "sit" or dir == "sit_cross":
                    stepClearance = planBodyClearanceKey(figure, chairStand if isRising else standAnchor,
                        standAnchor if isRising else chairStand, Obj(scale=scale, footStrategy="stance_transfer",
                        usePlateau=True, plateauRamp=0.34))
                tStartPose = feetDownPose if isRising else chairStand
                tEndPose = chairStand if isRising else feetDownPose
                transferClearance = planBodyClearanceKey(figure, tStartPose, tEndPose,
                    Obj(evalBasePose=lambda uT=undefined, *_: evalSitStandBridgePose(figure, effSeat, uT,
                    "stand" if isRising else "sit", feetDownPose, chairStand, Obj(autoUncross=False, hasUncross=False,
                    skipDefaultArc=True, transferClearance=NOOP_CLEARANCE_PLAN)), stagger=False, usePlateau=True,
                    plateauRamp=0.34, noStaggerFold=True, noCache=True))

            cached = Obj(sitAnchor=sitAnchor, standAnchor=standAnchor, effSeat=effSeat, hasUncross=crossedAtStart,
                uncrossPlan=uncrossPlan, sittingUncrossPlan=sittingUncrossPlan, sittingCrossPlan=sittingCrossPlan,
                feetDownPose=feetDownPose, chairStand=chairStand, stepClearance=stepClearance,
                transferClearance=transferClearance)
            boundaryCache.set(key, cached)
        return cached

    def evalSourceWithPrelude(seam, frame):
        raw = evalSegmentPose(seam.segA, frame, fps)
        tSec = div(frame, fps)
        tCutSec = div(seam.cut, fps)
        apaSec = div(seam.apaFrames, fps)
        relSec = div(seam.releaseFrames, fps)
        if not apaSec > 0 and not relSec > 0:
            return raw
        return applyPreCutPrelude(raw, tSec, tCutSec, Obj(figure=figure, scale=scale, apaDuration=apaSec,
            apaShift=seam.profile.apaShift, apaLean=seam.profile.apaLean, apaStanceSign=-1 if seam.firstFoot == 1
            else 1, contactReleaseDuration=relSec, contactRetract=seam.profile.contactRetract), scale)

    def getSeamBoundary(seam):
        key = f"seam:{text(seam.index)}"
        cached = boundaryCache.get(key)
        if not cached:
            cut = seam.cut
            prevF = max(seam.segA.start, cut - 1)
            nextF = min(seam.segB.end, cut + 1)
            srcCut = clonePoseFull(evalSourceWithPrelude(seam, cut))
            srcPrev = clonePoseFull(evalSourceWithPrelude(seam, prevF))
            dstCut = clonePoseFull(evalSegmentPose(seam.segB, cut, fps))
            dstNext = clonePoseFull(evalSegmentPose(seam.segB, nextF, fps))

            # Plan body-aware C2 clearance mid-key once per seam (lazy memoized -> 100% seek-safe & O(1)/frame!)
            wantsClear = opts.bodyClearance is not False and seam.profile.bodyClearance is not False
            mode = opts.mode or seam.profile.mode or "inertialize"
            clearancePlan = NOOP_CLEARANCE_PLAN
            if wantsClear and figure:
                if mode == "low_work":
                    pBuf = createPoseBuffer()
                    clearancePlan = planBodyClearanceKey(figure, srcCut, dstCut, Obj(evalBasePose=lambda u=undefined,
                        *_: evalLowWorkTransitionPose(figure, srcCut, dstCut, u, Obj(scale=scale,
                        duration=div(seam.blendFrames, fps), clearancePlan=NOOP_CLEARANCE_PLAN, out=pBuf)),
                        stagger=False, usePlateau=True, noCache=True))
                else:
                    clearancePlan = planBodyClearanceKey(figure, srcCut, dstCut, Obj(scale=scale,
                        channels=seam.profile.channels, stagger=seam.profile.stagger,
                        footStrategy=seam.profile.footStrategy, firstFoot=seam.firstFoot))

            # Adaptive Fitts's law + wrist-rate + yaw-rate duration floor so transitions stay strictly within limits
            maxSegSec = max(0.25, div((seam.segB.end - seam.segB.start) * 0.88, fps))
            baseSec = div(seam.blendFrames, fps)
            boostedHandSec = min(maxSegSec, estimateArmDurationBoost(srcCut, dstCut, scale, baseSec, clearancePlan,
                seam.profile.stagger is not False))
            effSec = max(baseSec, boostedHandSec)

            cached = Obj(srcCut=srcCut, srcPrev=srcPrev, dstCut=dstCut, dstNext=dstNext, clearancePlan=clearancePlan,
                effDurFrames=iround(effSec * fps), effDurSec=effSec, handDurSec=boostedHandSec)
            boundaryCache.set(key, cached)
        return cached

    def evalBridgeAt(seam, frame):
        b = seam.bridge
        u = clamp((frame - get(b, "start")) / max(1e-6, get(b, "end") - get(b, "start")), 0, 1)
        if callable(get(b, "customBridge")):
            return b.customBridge(u, get(b, "direction"), Obj(figure=figure, seat=get(b, "seat"), frame=frame, fps=fps))
        ba = getBridgeAnchors(seam)
        return evalSitStandBridgePose(figure, ba.effSeat, u, get(b, "direction"), ba.sitAnchor, ba.standAnchor,
            Obj(bridgeDuration=get(b, "durationSec"), doubleSupportMin=seam.profile.doubleSupportMin,
            nearAlignedThreshold=seam.profile.nearAlignedThreshold, autoUncross=get(b, "autoUncross"),
            hasUncross=ba.hasUncross, uncrossPlan=ba.uncrossPlan, sittingUncrossPlan=ba.sittingUncrossPlan,
            sittingCrossPlan=ba.sittingCrossPlan, feetDownPose=ba.feetDownPose, chairStand=ba.chairStand,
            stepClearance=ba.stepClearance, transferClearance=ba.transferClearance))

    def pose(frameRaw=undefined, *_):
        frame = clamp(frameRaw, startFrame, endFrame)

        # 1. Check active sit-stand / stand-sit / uncross bridges first (exact C0 joins at both ends)
        for i in range(len(seams)):
            seam = seams[i]
            if seam.bridge and frame >= seam.bridge.start and frame <= seam.bridge.end:
                return evalBridgeAt(seam, frame)

        # 2. Locate owning segment
        segIdx = len(list_) - 1
        for i in range(len(list_)):
            if frame < list_[i].end or i == len(list_) - 1:
                segIdx = i
                break

        # 3. Check incoming seam inertialization / smart blend / low-work transition (seam[segIdx - 1])
        if segIdx > 0:
            seam_2 = at(seams, segIdx - 1)
            if not seam_2.bridge:
                bnd = getSeamBoundary(seam_2)
                elapsedF = frame - seam_2.cut
                if elapsedF >= 0 and elapsedF < bnd.effDurFrames:
                    mode = opts.mode or seam_2.profile.mode or "inertialize"
                    u = elapsedF / max(1, bnd.effDurFrames)
                    if mode == "low_work":
                        return evalLowWorkTransitionPose(figure, bnd.srcCut, evalSegmentPose(seam_2.segB, frame, fps),
                            u, Obj(scale=scale, duration=bnd.effDurSec, footStrategy=seam_2.profile.footStrategy,
                            firstFoot=seam_2.firstFoot, stepLift=seam_2.profile.stepLift,
                            doubleSupportMin=seam_2.profile.doubleSupportMin,
                            nearAlignedThreshold=seam_2.profile.nearAlignedThreshold, clearancePlan=bnd.clearancePlan))
                    if mode == "blend":
                        return blendPoseSmart(bnd.srcCut, evalSegmentPose(seam_2.segB, frame, fps), u,
                            Obj(figure=figure, scale=scale, duration=bnd.effDurSec, channels=seam_2.profile.channels,
                            stagger=seam_2.profile.stagger, footStrategy=seam_2.profile.footStrategy,
                            firstFoot=seam_2.firstFoot, stepLift=seam_2.profile.stepLift,
                            doubleSupportMin=seam_2.profile.doubleSupportMin,
                            nearAlignedThreshold=seam_2.profile.nearAlignedThreshold, clearancePlan=bnd.clearancePlan))
                    return evalInertialTransition(lambda tSec: evalSourceWithPrelude(seam_2, tSec * fps),
                        lambda tSec: evalSegmentPose(seam_2.segB, tSec * fps), div(frame, fps), div(seam_2.cut, fps),
                        Obj(figure=figure, scale=scale, dt=div(1, fps), duration=bnd.effDurSec,
                        handDuration=bnd.handDurSec, footDuration=max(div(seam_2.blendFrames, fps), 0.55),
                        channels=seam_2.profile.channels, stagger=seam_2.profile.stagger,
                        footStrategy=seam_2.profile.footStrategy, firstFoot=seam_2.firstFoot,
                        stepLift=seam_2.profile.stepLift, doubleSupportMin=seam_2.profile.doubleSupportMin,
                        nearAlignedThreshold=seam_2.profile.nearAlignedThreshold, boundary=bnd,
                        clearancePlan=bnd.clearancePlan))

        # 4. Check outgoing seam pre-cut APA / contact-release prelude (seam[segIdx])
        if segIdx < len(seams):
            seam = seams[segIdx]
            maxPre = max(seam.apaFrames, seam.releaseFrames)
            if not seam.bridge and maxPre > 0 and frame >= seam.cut - maxPre and frame < seam.cut:
                return evalSourceWithPrelude(seam, frame)

        # 5. Pure interior segment pose
        return evalSegmentPose(list_[segIdx], frame, fps)

    return Obj(pose=pose, poseAtTime=lambda tSec, *_: pose(tSec * fps), apply=lambda frame,
        *_: figure.applyPose(pose(frame)), startFrame=startFrame, endFrame=endFrame, fps=fps, segments=list_,
        seams=seams, clearCache=lambda *_: boundaryCache.clear())

def planTransition(figure, segmentsOrSpec, opts=undefined):
    """Alias for `createTransitionGraph` — also accepts a 2-phase descriptor
    `{ from, to, startFrame, cutFrame, endFrame, fromType, toType, ... }`.
    """
    if opts is undefined:
        opts = Obj()
    if isinstance(segmentsOrSpec, list):
        return createTransitionGraph(figure, segmentsOrSpec, opts)
    s = segmentsOrSpec if truthy(segmentsOrSpec) else Obj()
    segs = [Obj(type=s.fromType or "idle_stand", start=default(s.startFrame, 0), end=default(s.cutFrame, 60),
        pose=s["from"], seat=s.fromSeat or s.seat or None), Obj(type=s.toType or "idle_stand", start=default(s.cutFrame,
        60), end=default(s.endFrame, 120), pose=s.to, seat=s.toSeat or s.seat or None, transition=s.transition or None)]
    return createTransitionGraph(figure, segs, opts)

def poseTransition(figure, poseA, poseB, u, opts=undefined):
    """Convenience single-frame transition blend alias delegating to `blendPoseSmart`."""
    if opts is undefined:
        opts = Obj()
    return blendPoseSmart(poseA, poseB, u, merge(Obj(figure=figure), opts))

# ── Pure-CPU Smoothness & Biomechanical Validator (`measureTransitionSmoothness`) ─
_mHeel = T.Vector3()
_mBall = T.Vector3()
_mToe = T.Vector3()
_mStageInv = T.Matrix4()

_ANKLE_Y = RIG.ankleY
_HEEL_Z = RIG.heel
_BALL_Z = RIG.ball
_TOE_REL_Z = RIG.toe - RIG.ball

DEFAULT_SMOOTHNESS_LIMITS = freeze_data(Obj(footSkateMm=2.0, soleErrMm=2.0, armDegPerFrame=4.0, elbowDipMm=4.0,
    angularSnapDegPerFrame=8.0))

def readLiveFootPoints(figure, i, foot, outHeel, outBall, outToe):
    leg = get(get(figure, "legs"), i)
    if leg and truthy(leg.end):
        parent = get(figure.root, "parent") or None
        outHeel.set(0, -_ANKLE_Y, -_HEEL_Z).applyMatrix4(leg.end.matrixWorld)
        outBall.set(0, -_ANKLE_Y, _BALL_Z).applyMatrix4(leg.end.matrixWorld)
        if leg.toePivot:
            outToe.set(0, 0, _TOE_REL_Z).applyMatrix4(leg.toePivot.matrixWorld)
        else:
            outToe.set(0, -_ANKLE_Y, _BALL_Z + _TOE_REL_Z).applyMatrix4(leg.end.matrixWorld)
        if parent:
            _mStageInv.copy(parent.matrixWorld).invert()
            outHeel.applyMatrix4(_mStageInv)
            outBall.applyMatrix4(_mStageInv)
            outToe.applyMatrix4(_mStageInv)
        soleY = foot.soleY if is_finite(get(foot, "soleY")) else min(outHeel.y, outBall.y, outToe.y)
        return Obj(live=True, soleY=soleY)
    if get(foot, "contact"):
        outHeel.set(foot.contact.x, foot.contact.y, foot.contact.z)
        outBall.copy(outHeel)
        outToe.copy(outHeel)
        return Obj(live=False, soleY=foot.soleY if is_finite(foot.soleY) else foot.contact.y)
    return Obj(live=False, soleY=math.nan)

def measureTransitionSmoothness(figure, evalFn, startFrame, endFrame, opts=undefined):
    """Pure-CPU smoothness evaluator measuring:
    - `peakAngularVelDegPerFrame`
    - `peakAngularJerkDegPerFrame3`
    - `footSkateMm`
    - `soleErrMm`
    - `armDegPerFrame`
    - `elbowDipMm`

    Flags exact violations with frame numbers:
    `FOOT_SKATE`, `FOOT_SOLE_LIFT`, `ARM_SPEED`, `ELBOW_BELOW_FLOOR`, `ANGULAR_SNAP`.
    """
    if opts is undefined:
        opts = Obj()
    limits = merge(DEFAULT_SMOOTHNESS_LIMITS, opts.limits or Obj())
    exclusiveEnd = bool(opts.exclusiveEnd)
    lastFrame = endFrame - 1 if exclusiveEnd else endFrame

    violations = []
    worst = Obj(peakAngularVelDegPerFrame=0, peakAngularJerkDegPerFrame3=0, footSkateMm=0, soleErrMm=0,
        armDegPerFrame=0, elbowDipMm=0)
    worstAt = Obj(angularVel=None, angularJerk=None, footSkate=None, soleErr=None, armDeg=None, elbowDip=None)

    # Track 16 Euler joint channels (root.yaw, hips[3], lumbar[3], thoracic[3], cervical[3], head[3])
    N_ANG = 16
    curAng = Float64Array(N_ANG)
    prevAng = Float64Array(N_ANG)
    prevVel = Float64Array(N_ANG)
    prevAcc = Float64Array(N_ANG)
    angSampleCount = 0

    # Track arm segment unit vectors + signed angular speed history for jerk
    prevArm = [Obj(has=False, ux=0, uy=0, uz=0, fx=0, fy=0, fz=0, prevDeg=0, prevAcc=0, count=0), Obj(has=False, ux=0,
        uy=0, uz=0, fx=0, fy=0, fz=0, prevDeg=0, prevAcc=0, count=0)]

    # Track foot planted state and contact landmarks
    prevFoot = [Obj(has=False, planted=False, pitch=0, x=0, y=0, z=0, hx=0, hy=0, hz=0, bx=0, by=0, bz=0),
        Obj(has=False, planted=False, pitch=0, x=0, y=0, z=0, hx=0, hy=0, hz=0, bx=0, by=0, bz=0)]

    framesEvaluated = 0

    frame = startFrame
    while frame <= lastFrame:
        maybePose = evalFn(frame)
        if maybePose:
            figure.applyPose(maybePose)
        pose = maybePose or figure.pose or None
        st = figure.state
        yaw = default(get(get(figure.root, "rotation"), "y") if nil(got := get(get(pose, "root"), "yaw")) else got, 0)
        cosY = math.cos(yaw)
        sinY = math.sin(yaw)

        # 1. Joint Euler angles directly from solved rig bones (catches spineDistribution snaps!)
        curAng[0] = figure.root.rotation.y
        curAng[1] = figure.hips.rotation.x
        curAng[2] = figure.hips.rotation.y
        curAng[3] = figure.hips.rotation.z
        curAng[4] = figure.lumbar.rotation.x
        curAng[5] = figure.lumbar.rotation.y
        curAng[6] = figure.lumbar.rotation.z
        curAng[7] = figure.thoracic.rotation.x
        curAng[8] = figure.thoracic.rotation.y
        curAng[9] = figure.thoracic.rotation.z
        curAng[10] = figure.cervical.rotation.x
        curAng[11] = figure.cervical.rotation.y
        curAng[12] = figure.cervical.rotation.z
        curAng[13] = figure.head.rotation.x
        curAng[14] = figure.head.rotation.y
        curAng[15] = figure.head.rotation.z

        if angSampleCount >= 1:
            framePeakVel = 0
            framePeakJerk = 0
            for c in range(N_ANG):
                vel = wrapAngle(curAng[c] - prevAng[c]) * RAD2DEG
                absVel = abs(vel)
                if absVel > framePeakVel:
                    framePeakVel = absVel
                if angSampleCount >= 2:
                    acc = vel - prevVel[c]
                    if angSampleCount >= 3:
                        jerk = abs(acc - prevAcc[c])
                        if jerk > framePeakJerk:
                            framePeakJerk = jerk
                    prevAcc[c] = acc
                prevVel[c] = vel
            if framePeakVel > worst.peakAngularVelDegPerFrame:
                worst.peakAngularVelDegPerFrame = framePeakVel
                worstAt.angularVel = frame
            if framePeakJerk > worst.peakAngularJerkDegPerFrame3:
                worst.peakAngularJerkDegPerFrame3 = framePeakJerk
                worstAt.angularJerk = frame
            if framePeakVel > limits.angularSnapDegPerFrame:
                violations.append(Obj(code="ANGULAR_SNAP", frame=frame, measured=framePeakVel,
                    limit=limits.angularSnapDegPerFrame))
        prevAng.set(curAng)
        angSampleCount += 1

        # 2. Feet: skate & planted sole lift
        for i in range(2):
            foot = get(get(st, "feet"), i)
            pf = prevFoot[i]
            if not foot or not truthy(foot.contact):
                continue
            liveFoot = readLiveFootPoints(figure, i, foot, _mHeel, _mBall, _mToe)
            pitch = foot.pitch if is_finite(foot.pitch) else 0

            if foot.planted and liveFoot.live and get(get(get(pose, "feet"), i), "pos") and is_finite(liveFoot.soleY):
                expectedY = pose.feet[i].pos[1]
                if is_finite(expectedY):
                    errMm = abs(liveFoot.soleY - expectedY) * 1000
                    if errMm > worst.soleErrMm:
                        worst.soleErrMm = errMm
                        worstAt.soleErr = frame
                    if errMm > limits.soleErrMm:
                        violations.append(Obj(code="FOOT_SOLE_LIFT", frame=frame, foot=i, measured=errMm,
                            limit=limits.soleErrMm))

            if pf.has and pf.planted and foot.planted:
                skateM = math.hypot(foot.contact.x - pf.x, foot.contact.y - pf.y, foot.contact.z - pf.z)
                if liveFoot.live:
                    heelSkate = math.hypot(_mHeel.x - pf.hx, _mHeel.y - pf.hy, _mHeel.z - pf.hz)
                    ballSkate = math.hypot(_mBall.x - pf.bx, _mBall.y - pf.by, _mBall.z - pf.bz)
                    if pitch < -1e-4 and pf.pitch < -1e-4:
                        skateM = max(skateM, heelSkate)
                    elif pitch > 1e-4 and pf.pitch > 1e-4:
                        skateM = max(skateM, ballSkate)
                    elif abs(pitch) <= 1e-4 and abs(pf.pitch) <= 1e-4:
                        skateM = max(skateM, heelSkate, ballSkate)
                skateMm = skateM * 1000
                if skateMm > worst.footSkateMm:
                    worst.footSkateMm = skateMm
                    worstAt.footSkate = frame
                if skateMm > limits.footSkateMm:
                    violations.append(Obj(code="FOOT_SKATE", frame=frame, foot=i, measured=skateMm,
                        limit=limits.footSkateMm))

            pf.has = True
            pf.planted = bool(foot.planted)
            pf.pitch = pitch
            pf.x = foot.contact.x
            pf.y = foot.contact.y
            pf.z = foot.contact.z
            pf.hx = _mHeel.x
            pf.hy = _mHeel.y
            pf.hz = _mHeel.z
            pf.bx = _mBall.x
            pf.by = _mBall.y
            pf.bz = _mBall.z

        # 3. Arms: angular speed in figure-local facing frame + elbow floor dip
        for i in range(2):
            hand = get(get(st, "hands"), i)
            if not hand or not hand.shoulder or not hand.elbow or not hand.wrist:
                continue

            dx = hand.elbow.x - hand.shoulder.x
            dy = hand.elbow.y - hand.shoulder.y
            dz = hand.elbow.z - hand.shoulder.z
            inv = 1 / (got_2 if truthy(got_2 := math.hypot(dx, dy, dz)) else 1)
            ux = (dx * cosY - dz * sinY) * inv
            uy = dy * inv
            uz = (dx * sinY + dz * cosY) * inv

            dx = hand.wrist.x - hand.elbow.x
            dy = hand.wrist.y - hand.elbow.y
            dz = hand.wrist.z - hand.elbow.z
            inv = 1 / (got_3 if truthy(got_3 := math.hypot(dx, dy, dz)) else 1)
            fx = (dx * cosY - dz * sinY) * inv
            fy = dy * inv
            fz = (dx * sinY + dz * cosY) * inv

            pa = prevArm[i]
            if pa.has:
                dotU = clamp(ux * pa.ux + uy * pa.uy + uz * pa.uz, -1, 1)
                dotF = clamp(fx * pa.fx + fy * pa.fy + fz * pa.fz, -1, 1)
                deg = max(math.acos(dotU), math.acos(dotF)) * RAD2DEG

                if deg > worst.armDegPerFrame:
                    worst.armDegPerFrame = deg
                    worstAt.armDeg = frame
                if deg > worst.peakAngularVelDegPerFrame:
                    worst.peakAngularVelDegPerFrame = deg
                    worstAt.angularVel = frame
                if pa.count >= 1:
                    acc = deg - pa.prevDeg
                    if pa.count >= 2:
                        jerk = abs(acc - pa.prevAcc)
                        if jerk > worst.peakAngularJerkDegPerFrame3:
                            worst.peakAngularJerkDegPerFrame3 = jerk
                            worstAt.angularJerk = frame
                    pa.prevAcc = acc
                pa.prevDeg = deg
                pa.count += 1

                if deg > limits.armDegPerFrame:
                    violations.append(Obj(code="ARM_SPEED", frame=frame, hand=i, measured=deg,
                        limit=limits.armDegPerFrame))
            pa.has = True
            pa.ux = ux
            pa.uy = uy
            pa.uz = uz
            pa.fx = fx
            pa.fy = fy
            pa.fz = fz

            elbowFloor = default(get(get(get(pose, "hands"), i), "floor") if nil(hand.elbowFloor) else hand.elbowFloor,
                None)
            if not nil(elbowFloor):
                dipMm = (elbowFloor - hand.elbow.y) * 1000
                if dipMm > worst.elbowDipMm:
                    worst.elbowDipMm = dipMm
                    worstAt.elbowDip = frame
                if dipMm > limits.elbowDipMm:
                    violations.append(Obj(code="ELBOW_BELOW_FLOOR", frame=frame, hand=i, measured=dipMm,
                        limit=limits.elbowDipMm))

        framesEvaluated += 1
        frame += 1

    return Obj(ok=len(violations) == 0, metrics=merge(worst, framesEvaluated=framesEvaluated, worstAt=worstAt),
        violations=violations)

